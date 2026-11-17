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

    /// 在闭区间 `[min_pct, max_pct]` 内均匀取一个命中率，返回 `[0, 1]` 的小数。
    /// 调用方应先 [`Self::sanitized`]。
    pub fn sample_ratio(&self) -> f64 {
        // fastrand::f64() 是 [0, 1) 半开区间，取不到 max；改用含两端的整数步长。
        const STEPS: u32 = 1_000_000;
        self.ratio_at(f64::from(fastrand::u32(0..=STEPS)) / f64::from(STEPS))
    }

    /// 区间内位置 `t ∈ [0, 1]` 对应的命中率（`[0, 1]` 小数）。
    fn ratio_at(&self, t: f64) -> f64 {
        let pct = self.min_pct + (self.max_pct - self.min_pct) * t;
        (pct / 100.0).clamp(0.0, 1.0)
    }
}

/// 区间的部分更新：只改提供的边界，未提供的沿用当前值。由服务端合并，
/// 避免客户端拿着过期的另一边界整体覆盖。
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheHitRangePatch {
    #[serde(default)]
    pub min_pct: Option<f64>,
    #[serde(default)]
    pub max_pct: Option<f64>,
}

impl CacheHitRangePatch {
    /// 合并到当前区间并校验。当前没有区间时必须同时提供两个边界。
    pub fn merge(self, current: Option<CacheHitRange>) -> Result<CacheHitRange, String> {
        let min_pct = self.min_pct.or(current.map(|r| r.min_pct));
        let max_pct = self.max_pct.or(current.map(|r| r.max_pct));
        let (Some(min_pct), Some(max_pct)) = (min_pct, max_pct) else {
            return Err("尚未设置区间时需同时提供 minPct 和 maxPct".to_string());
        };
        let range = CacheHitRange { min_pct, max_pct };
        range.validate()?;
        Ok(range)
    }
}

impl From<CacheHitRange> for CacheHitRangePatch {
    fn from(range: CacheHitRange) -> Self {
        Self {
            min_pct: Some(range.min_pct),
            max_pct: Some(range.max_pct),
        }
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
    fn ratio_at_covers_both_ends() {
        let r = range(70.0, 90.0);
        assert_eq!(r.ratio_at(0.0), 0.7);
        assert_eq!(r.ratio_at(1.0), 0.9, "闭区间：max 本身可取到");
        assert_eq!(range(0.0, 100.0).ratio_at(1.0), 1.0);
    }

    #[test]
    fn patch_merges_with_current_range() {
        let current = Some(range(70.0, 90.0));
        let only_min = CacheHitRangePatch {
            min_pct: Some(60.0),
            max_pct: None,
        };
        let only_max = CacheHitRangePatch {
            min_pct: None,
            max_pct: Some(95.0),
        };
        assert_eq!(only_min.merge(current), Ok(range(60.0, 90.0)));
        assert_eq!(only_max.merge(current), Ok(range(70.0, 95.0)));
        assert_eq!(
            CacheHitRangePatch::default().merge(current),
            Ok(range(70.0, 90.0))
        );
        // 当前没有区间：必须两个边界都给
        assert!(only_min.merge(None).is_err());
        assert_eq!(
            CacheHitRangePatch::from(range(50.0, 60.0)).merge(None),
            Ok(range(50.0, 60.0))
        );
        // 合并后的区间仍要校验
        let too_high = CacheHitRangePatch {
            min_pct: Some(95.0),
            max_pct: None,
        };
        assert!(too_high.merge(current).is_err());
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
