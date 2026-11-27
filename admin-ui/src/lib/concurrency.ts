/** 单凭据并发上限的显示与输入解析（与后端 `max_concurrency` 语义一致）。 */

/** 与后端 `MAX_CONCURRENCY_LIMIT` 保持一致 */
export const MAX_CONCURRENCY = 10000

/** 编辑模式：跟随全局（字段缺省）/ 单独设置（正整数）/ 不限制（0） */
export type ConcurrencyMode = 'inherit' | 'custom' | 'unlimited'

export function concurrencyModeOf(maxConcurrency: number | null | undefined): ConcurrencyMode {
  if (maxConcurrency == null) return 'inherit'
  return maxConcurrency === 0 ? 'unlimited' : 'custom'
}

/** 表单草稿：来源模式 + 自定义输入框里的文本 */
export interface ConcurrencyDraft {
  mode: ConcurrencyMode
  value: string
}

/**
 * 由凭据当前设置得到表单初始值。自定义时输入框回填该值；其它模式下预填
 * `suggested`（通常是当前生效上限或全局默认值），切到「单独设置」时不用从零输入。
 */
export function concurrencyDraftOf(
  maxConcurrency: number | null | undefined,
  suggested: number,
): ConcurrencyDraft {
  const mode = concurrencyModeOf(maxConcurrency)
  return { mode, value: String(mode === 'custom' ? maxConcurrency : suggested) }
}

/** 卡片上的「当前 / 上限」，不限制时显示「不限」 */
export function formatConcurrencyUsage(
  inFlight: number | null | undefined,
  effectiveMax: number | null | undefined,
): string {
  return `${inFlight ?? 0} / ${effectiveMax ?? '不限'}`
}

/** 当前进行中的请求是否已占满上限 */
export function isConcurrencyFull(
  inFlight: number | null | undefined,
  effectiveMax: number | null | undefined,
): boolean {
  return effectiveMax != null && (inFlight ?? 0) >= effectiveMax
}

/** 设置来源说明，用于悬停提示 */
export function describeConcurrencySetting(
  maxConcurrency: number | null | undefined,
  effectiveMax: number | null | undefined,
): string {
  switch (concurrencyModeOf(maxConcurrency)) {
    case 'inherit':
      return effectiveMax != null ? `跟随全局（${effectiveMax}）` : '跟随全局（不限制）'
    case 'unlimited':
      return '单独设置：不限制'
    case 'custom':
      return `单独设置：${maxConcurrency}`
  }
}

/**
 * 批量导入里的 `maxConcurrency`：只透传非负整数（0 = 不限制）；缺省、字符串、小数、负数
 * 一律按「跟随全局」处理（返回 undefined）。上限范围由服务端校验，超出时该行导入失败。
 */
export function normalizeImportMaxConcurrency(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

export type ConcurrencyParseResult =
  | { ok: true; value: number | null }
  | { ok: false; error: string }

/** 编辑对话框提交值：跟随全局 → null，不限制 → 0，单独设置 → 1~MAX_CONCURRENCY 的整数 */
export function parseConcurrencyInput(mode: ConcurrencyMode, raw: string): ConcurrencyParseResult {
  if (mode === 'inherit') return { ok: true, value: null }
  if (mode === 'unlimited') return { ok: true, value: 0 }
  const text = raw.trim()
  if (text === '') return { ok: false, error: '请填写并发上限' }
  const value = Number(text)
  if (!Number.isInteger(value) || value < 1 || value > MAX_CONCURRENCY) {
    return { ok: false, error: `并发上限需为 1 ~ ${MAX_CONCURRENCY} 的整数` }
  }
  return { ok: true, value }
}
