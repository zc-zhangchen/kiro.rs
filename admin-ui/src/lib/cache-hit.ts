import type { CacheHitOverride } from '@/types/api'

export type CacheHitMode = CacheHitOverride['mode']

export type CacheHitParseResult =
  | { ok: true; value: CacheHitOverride }
  | { ok: false; error: string }

/** 新开启全局区间且从未设置过时使用的默认区间 */
export const DEFAULT_CACHE_HIT_RANGE = { minPct: 70, maxPct: 90 }

/**
 * 把 Key 对话框里的模式 + 两个输入框解析成提交给后端的 cacheHit。
 * 规则与后端校验一致：有限数值、0 ≤ min ≤ max ≤ 100。
 */
export function parseCacheHitInput(
  mode: CacheHitMode,
  minRaw: string,
  maxRaw: string,
): CacheHitParseResult {
  if (mode === 'off') return { ok: true, value: { mode: 'off' } }
  if (mode === 'inherit') return { ok: true, value: { mode: 'inherit' } }
  const minText = minRaw.trim()
  const maxText = maxRaw.trim()
  if (minText === '' || maxText === '') {
    return { ok: false, error: '请填写命中率区间的最小值和最大值' }
  }
  const minPct = Number(minText)
  const maxPct = Number(maxText)
  if (!Number.isFinite(minPct) || !Number.isFinite(maxPct)) {
    return { ok: false, error: '命中率必须是数字' }
  }
  if (minPct < 0 || maxPct > 100) {
    return { ok: false, error: '命中率区间必须在 0 ~ 100 之间' }
  }
  if (minPct > maxPct) {
    return { ok: false, error: '最小命中率不能大于最大命中率' }
  }
  return { ok: true, value: { mode: 'custom', minPct, maxPct } }
}

function formatPct(n: number): string {
  return String(Number(n.toFixed(2)))
}

/** 列表里的简短标签；跟随全局（或老后端未返回）时返回 null，不显示。 */
export function describeCacheHitOverride(value: CacheHitOverride | undefined): string | null {
  if (!value || value.mode === 'inherit') return null
  if (value.mode === 'off') return '命中率区间关闭'
  return `命中率 ${formatPct(value.minPct)}~${formatPct(value.maxPct)}%`
}
