//! 缓存命中率区间：全局默认 + 客户端 Key 覆盖。
//!
//! 只在本地 CacheMeter 估算本来就有命中（`cache_read > 0`）时套用：每个请求在
//! `[min_pct, max_pct]` 内取一次随机命中率 h，上报的 `cache_read = total × h`。
//! 上游返回真实 `tokenUsage` 时不受影响。

use serde::{Deserialize, Serialize};

/// 命中率区间（百分比，闭区间，`0 ≤ min_pct ≤ max_pct ≤ 100`）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheHitRange {
    pub min_pct: f64,
    pub max_pct: f64,
}

impl CacheHitRange {
    /// 严格校验，供 Admin API 入参使用。
    pub fn validate(&self) -> Result<(), String> {
        if !self.min_pct.is_finite() || !self.max_pct.is_finite() {
            return Err("minPct / maxPct 必须是有限数值".to_string());
        }
        if self.min_pct < 0.0 || self.max_pct > 100.0 {
            return Err("minPct / maxPct 必须在 0 ~ 100 之间".to_string());
        }
        if self.min_pct > self.max_pct {
            return Err("minPct 不能大于 maxPct".to_string());
        }
        Ok(())
    }

    /// 取用时兜底规整：手改配置文件可能绕过 [`Self::validate`]。
    /// 非有限值视为无效返回 `None`；越界钳到 `[0, 100]`；`min > max` 时交换。
    pub fn sanitized(self) -> Option<Self> {
        if !self.min_pct.is_finite() || !self.max_pct.is_finite() {
            return None;
        }
        let a = self.min_pct.clamp(0.0, 100.0);
        let b = self.max_pct.clamp(0.0, 100.0);
        Some(Self {
            min_pct: a.min(b),
            max_pct: a.max(b),
        })
    }

    /// 在区间内均匀取一个命中率，返回 `[0, 1]` 的小数。调用方应先 [`Self::sanitized`]。
    pub fn sample_ratio(&self) -> f64 {
        let pct = self.min_pct + (self.max_pct - self.min_pct) * fastrand::f64();
        (pct / 100.0).clamp(0.0, 1.0)
    }
}

/// 单个客户端 Key 的命中率区间覆盖。
///
/// JSON 形状：`{"mode":"inherit"}` / `{"mode":"off"}` /
/// `{"mode":"custom","minPct":70,"maxPct":90}`。
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum CacheHitOverride {
    /// 跟随全局设置（全局开关打开且设置了区间时才套用）
    #[default]
    Inherit,
    /// 该 Key 不套用区间，即使全局已开启
    Off,
    /// 该 Key 使用自己的区间，即使全局已关闭
    Custom(CacheHitRange),
}

impl CacheHitOverride {
    pub fn is_inherit(&self) -> bool {
        matches!(self, Self::Inherit)
    }

    /// 结合全局区间（全局关闭时传 `None`）得出本次生效的区间。
    pub fn resolve(self, global: Option<CacheHitRange>) -> Option<CacheHitRange> {
        match self {
            Self::Inherit => global,
            Self::Off => None,
            Self::Custom(range) => Some(range),
        }
    }

    /// 严格校验，供 Admin API 入参使用。
    pub fn validate(&self) -> Result<(), String> {
        match self {
            Self::Custom(range) => range.validate(),
            Self::Inherit | Self::Off => Ok(()),
        }
    }
}

/// 按客户端 Key 查询命中率区间覆盖设置。由 `ClientKeyManager` 实现，
/// 在启动时注入 `CacheMeter`，避免改动 `compute_cache_usage` 的调用点。
pub trait KeyCachePolicy: Send + Sync {
    fn cache_hit_override(&self, key_id: u64) -> CacheHitOverride;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn range(min: f64, max: f64) -> CacheHitRange {
        CacheHitRange {
            min_pct: min,
            max_pct: max,
        }
    }

    #[test]
    fn validate_rejects_bad_ranges() {
        assert!(range(70.0, 90.0).validate().is_ok());
        assert!(range(0.0, 100.0).validate().is_ok());
        assert!(range(80.0, 80.0).validate().is_ok());
        assert!(range(90.0, 70.0).validate().is_err());
        assert!(range(-1.0, 50.0).validate().is_err());
        assert!(range(10.0, 100.5).validate().is_err());
        assert!(range(f64::NAN, 50.0).validate().is_err());
        assert!(range(10.0, f64::INFINITY).validate().is_err());
    }

    #[test]
    fn sanitized_clamps_and_swaps() {
        assert_eq!(range(90.0, 70.0).sanitized(), Some(range(70.0, 90.0)));
        assert_eq!(range(-5.0, 120.0).sanitized(), Some(range(0.0, 100.0)));
        assert_eq!(range(f64::NAN, 50.0).sanitized(), None);
    }

    #[test]
    fn sample_ratio_stays_in_range() {
        let r = range(70.0, 90.0);
        for _ in 0..1000 {
            let h = r.sample_ratio();
            assert!((0.7..=0.9).contains(&h), "h={h}");
        }
        assert_eq!(range(85.0, 85.0).sample_ratio(), 0.85);
    }

    #[test]
    fn override_json_shape() {
        assert_eq!(
            serde_json::to_value(CacheHitOverride::Inherit).unwrap(),
            serde_json::json!({"mode": "inherit"})
        );
        assert_eq!(
            serde_json::to_value(CacheHitOverride::Off).unwrap(),
            serde_json::json!({"mode": "off"})
        );
        assert_eq!(
            serde_json::to_value(CacheHitOverride::Custom(range(70.0, 90.0))).unwrap(),
            serde_json::json!({"mode": "custom", "minPct": 70.0, "maxPct": 90.0})
        );
        let parsed: CacheHitOverride =
            serde_json::from_str(r#"{"mode":"custom","minPct":60,"maxPct":80}"#).unwrap();
        assert_eq!(parsed, CacheHitOverride::Custom(range(60.0, 80.0)));
    }

    #[test]
    fn override_resolve() {
        let global = Some(range(70.0, 90.0));
        assert_eq!(CacheHitOverride::Inherit.resolve(global), global);
        assert_eq!(CacheHitOverride::Inherit.resolve(None), None);
        assert_eq!(CacheHitOverride::Off.resolve(global), None);
        let custom = range(50.0, 60.0);
        assert_eq!(CacheHitOverride::Custom(custom).resolve(None), Some(custom));
        assert_eq!(
            CacheHitOverride::Custom(custom).resolve(global),
            Some(custom)
        );
    }
}
