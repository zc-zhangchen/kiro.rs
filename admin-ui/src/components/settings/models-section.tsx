import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Cpu, Bot, Sparkles, Wrench, Plus, Trash2, Save, Loader2, AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import {
  SettingGroup,
  SettingSwitch,
  SettingNumber,
  useFieldSaver,
} from '@/components/console/setting-row'
import {
  useCustomModels,
  useSetCustomModels,
  useCurrentCredentialModels,
  useCacheMeteringConfig,
  useSetCacheMeteringConfig,
  useSessionAffinityConfig,
  useSetSessionAffinityConfig,
} from '@/hooks/use-credentials'
import { reportSaveError } from '@/components/settings/report-error'
import { extractErrorMessage, cn, parseError } from '@/lib/utils'
import type { CacheHitRange, CustomModelItem, AvailableModelItem } from '@/types/api'
import { ToolCompatibilitySetting } from '@/components/settings/tool-compatibility-setting'
import { DEFAULT_CACHE_HIT_RANGE, buildRangeBoundPatch } from '@/lib/cache-hit'
import type { CacheMeteringConfigPatch } from '@/api/credentials'

// ──── 厂商定义 ────────────────────────────────────────────────────────────

type VendorKey = 'anthropic' | 'openai' | 'kiro' | 'custom'

const VENDORS: { key: VendorKey; label: string; icon: React.ReactNode }[] = [
  { key: 'anthropic', label: 'Anthropic', icon: <Bot className="h-3.5 w-3.5" /> },
  { key: 'openai', label: 'OpenAI', icon: <Sparkles className="h-3.5 w-3.5" /> },
  { key: 'kiro', label: 'Kiro', icon: <Cpu className="h-3.5 w-3.5" /> },
  { key: 'custom', label: '自定义', icon: <Wrench className="h-3.5 w-3.5" /> },
]

/** 客户端推断模型厂商（与后端 infer_model_owner 保持一致） */
function vendorFor(modelId: string): VendorKey {
  const id = modelId.toLowerCase()
  if (id.startsWith('claude-')) return 'anthropic'
  if (id.startsWith('gpt-') || id.startsWith('chatgpt-') || id.startsWith('o1-') || id.startsWith('o3-') || id.startsWith('o4-')) return 'openai'
  return 'kiro'
}

/** 空自定义模型模板 */
function emptyModel(): CustomModelItem {
  return {
    id: '',
    backendId: '',
    displayName: undefined,
    contextWindow: undefined,
    maxTokens: undefined,
    supportsReasoning: false,
    ownedBy: undefined,
  }
}

// ──── 模型显示行（上游只读） ──────────────────────────────────────────────

function UpstreamModelRow({ model }: { model: AvailableModelItem }) {
  return (
    <div className="rounded-md border border-border/60 px-3 py-2.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">
            {model.modelName || model.modelId}
          </div>
          {model.modelName && model.modelName !== model.modelId && (
            <div className="mt-0.5 break-all font-mono text-[11px] text-muted-foreground">
              {model.modelId}
            </div>
          )}
          {model.description && (
            <div className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              {model.description}
            </div>
          )}
        </div>
        {(model.maxInputTokens != null || model.maxOutputTokens != null) && (
          <div className="flex shrink-0 flex-wrap gap-1 self-start text-[11px] tabular-nums text-muted-foreground">
            {model.maxInputTokens != null && <span>输入 {model.maxInputTokens.toLocaleString()}</span>}
            {model.maxOutputTokens != null && <span>输出 {model.maxOutputTokens.toLocaleString()}</span>}
          </div>
        )}
      </div>
    </div>
  )
}

// ──── 主组件 ──────────────────────────────────────────────────────────────

export function ModelsSection() {
  const [vendor, setVendor] = useState<VendorKey>('anthropic')

  // Prompt Cache 计量模拟开关
  const { data: cacheMetering, isLoading: cacheLoading } = useCacheMeteringConfig()
  const { mutate: mutateCacheMetering } = useSetCacheMeteringConfig()
  // 保存成功但未能写回 config.json 时（只改计量开关的应急路径）提示重启后会丢失
  const saveCacheMetering = useCallback(
    (
      vars: CacheMeteringConfigPatch,
      opts: { onSuccess?: () => void; onError?: (err: unknown) => void },
    ) =>
      mutateCacheMetering(vars, {
        onError: opts.onError,
        onSuccess: (data) => {
          if (data.persistWarning) toast.warning(data.persistWarning)
          opts.onSuccess?.()
        },
      }),
    [mutateCacheMetering],
  )
  const cacheSaver = useFieldSaver(saveCacheMetering, reportSaveError)
  const cacheMeteringEnabled = cacheMetering?.enabled ?? true
  const hitRangeEnabled = cacheMetering?.hitRangeEnabled ?? false
  const hitRange = cacheMetering?.hitRange ?? null
  // 开着但没区间（手改配置）时用默认值展示，首次提交带上两个边界
  const shownRange = hitRange ?? DEFAULT_CACHE_HIT_RANGE
  // 只提交改动的边界，由服务端合并，避免拿着过期的另一边界整体覆盖
  const saveRangeBound = (field: string, bound: keyof CacheHitRange, next: number) =>
    cacheSaver.save(field, { hitRange: buildRangeBoundPatch(hitRange, bound, next) })

  // 会话粘性路由
  const { data: affinity, isLoading: affinityLoading } = useSessionAffinityConfig()
  const { mutate: mutateAffinity } = useSetSessionAffinityConfig()
  const affinitySaver = useFieldSaver(mutateAffinity, reportSaveError)
  const affinityEnabled = affinity?.enabled ?? true
  const affinityTtlSecs = affinity?.ttlSecs ?? 3600
  const affinityTotal = (affinity?.hits ?? 0) + (affinity?.misses ?? 0)
  const affinityHitPct =
    affinityTotal > 0 ? ((affinity!.hits / affinityTotal) * 100).toFixed(1) : null

  // 上游模型
  const upstreamQuery = useCurrentCredentialModels(vendor !== 'custom')

  // 自定义模型
  const { data: customData, isLoading: customLoading } = useCustomModels()
  const { mutate: saveCustom, isPending: customSaving } = useSetCustomModels()

  const [drafts, setDrafts] = useState<CustomModelItem[]>([])
  const [dirty, setDirty] = useState(false)

  // 同步自定义模型草稿
  useEffect(() => {
    if (!customData?.models) return
    setDrafts(customData.models.map((m) => ({ ...m })))
    setDirty(false)
  }, [customData?.models])

  // 按厂商分组上游模型
  const vendorGroups = useMemo(() => {
    const groups: Record<Exclude<VendorKey, 'custom'>, AvailableModelItem[]> = {
      anthropic: [],
      openai: [],
      kiro: [],
    }
    for (const m of upstreamQuery.data?.models ?? []) {
      const v = vendorFor(m.modelId)
      if (v !== 'custom') groups[v].push(m)
    }
    return groups
  }, [upstreamQuery.data])

  const upstreamModels = vendor !== 'custom' ? vendorGroups[vendor] ?? [] : []
  const upstreamError = upstreamQuery.error

  // ── 自定义模型编辑 ────────────────────────────────────────────────────

  const markDirty = () => setDirty(true)

  const updateField = <K extends keyof CustomModelItem>(
    index: number,
    field: K,
    value: CustomModelItem[K],
  ) => {
    setDrafts((prev) => {
      const next = [...prev]
      next[index] = { ...next[index], [field]: value }
      return next
    })
    markDirty()
  }

  const addRow = () => {
    setDrafts((prev) => [...prev, emptyModel()])
    markDirty()
  }

  const removeRow = (index: number) => {
    setDrafts((prev) => prev.filter((_, i) => i !== index))
    markDirty()
  }

  const apply = () => {
    for (let i = 0; i < drafts.length; i++) {
      const m = drafts[i]
      if (!m.id.trim()) {
        toast.error(`第 ${i + 1} 条模型的 id 不能为空`)
        return
      }
      if (!m.backendId.trim()) {
        toast.error(`第 ${i + 1} 条模型（${m.id || '未命名'}）的 backendId 不能为空`)
        return
      }
    }
    const clean = drafts.map((m) => ({
      ...m,
      displayName: m.displayName?.trim() || undefined,
      ownedBy: m.ownedBy?.trim() || undefined,
      contextWindow: m.contextWindow ?? undefined,
      maxTokens: m.maxTokens ?? undefined,
    }))
    saveCustom(
      { models: clean },
      {
        onSuccess: () => {
          setDirty(false)
          toast.success(`已保存 ${clean.length} 条自定义模型`)
        },
        onError: (err) => {
          toast.error('保存失败：' + extractErrorMessage(err))
        },
      },
    )
  }

  const customCount = drafts.length

  return (
    <div className="space-y-6">
      <ToolCompatibilitySetting />
      <SettingGroup
        title="Prompt Cache 提示词缓存"
        description="控制向客户端返回的用量中是否包含 Anthropic 格式的缓存计量"
      >
        <SettingSwitch
          label="模拟 prompt cache 计量"
          hint={
            cacheMeteringEnabled
              ? '按客户端声明的 cache_control 断点估算缓存读取与创建，如实上报命中量；终端客户端（如 Claude Code、Cursor）可正常识别缓存命中'
              : '输入 Token 全额计入 input tokens，缓存两项恒为 0；彻底关闭缓存计量模拟'
          }
          checked={cacheMeteringEnabled}
          onChange={(next) => cacheSaver.save('cacheMetering', { enabled: next })}
          pending={cacheSaver.isSaving('cacheMetering')}
          saved={cacheSaver.isSaved('cacheMetering')}
          disabled={cacheLoading}
        />
        <SettingSwitch
          label="缓存命中率区间"
          hint={
            hitRangeEnabled && !hitRange
              ? '已开启但尚未设置区间，当前不生效；在下方设置最小 / 最大命中率后生效。'
              : hitRangeEnabled && hitRange
              ? `本地估算有命中的请求，上报的 cache_read 占比改为在 ${hitRange.minPct}% ~ ${hitRange.maxPct}% 内随机取值（每个请求取一次），NewAPI 按该值计缓存读取费用（Claude 默认 0.1x）。首轮、无断点、已过期的请求和上游返回的真实用量不受影响；需开启上方计量模拟。用量统计、Key 累计值记录的也是调整后的值。客户端 Key 页可按 Key 覆盖。`
              : '关闭时如实上报本地估算的命中量。客户端 Key 设为「自定义区间」时，仍按该 Key 自己的区间生效。'
          }
          checked={hitRangeEnabled}
          onChange={(next) =>
            cacheSaver.save(
              'hitRangeEnabled',
              next && !hitRange
                ? { hitRangeEnabled: true, hitRange: DEFAULT_CACHE_HIT_RANGE }
                : { hitRangeEnabled: next },
            )
          }
          pending={cacheSaver.isSaving('hitRangeEnabled')}
          saved={cacheSaver.isSaved('hitRangeEnabled')}
          disabled={cacheLoading}
        />
        {hitRangeEnabled && (
          <>
            <SettingNumber
              label="最小命中率"
              hint="区间下限，不能大于最大命中率（由服务端按最新值校验）。"
              value={shownRange.minPct}
              min={0}
              max={100}
              unit="%"
              presets={[50, 60, 70].filter((p) => p <= shownRange.maxPct)}
              onCommit={(next) => saveRangeBound('hitRangeMin', 'minPct', next)}
              pending={cacheSaver.isSaving('hitRangeMin')}
              saved={cacheSaver.isSaved('hitRangeMin')}
              disabled={cacheLoading}
            />
            <SettingNumber
              label="最大命中率"
              hint="区间上限，不能小于最小命中率；两者相等时每次取固定值。"
              value={shownRange.maxPct}
              min={0}
              max={100}
              unit="%"
              presets={[80, 90, 95].filter((p) => p >= shownRange.minPct)}
              onCommit={(next) => saveRangeBound('hitRangeMax', 'maxPct', next)}
              pending={cacheSaver.isSaving('hitRangeMax')}
              saved={cacheSaver.isSaved('hitRangeMax')}
              disabled={cacheLoading}
            />
          </>
        )}
      </SettingGroup>

      <SettingGroup
        title="会话粘性路由"
        description="开启后同一会话的后续轮次优先沿用上一轮成功的账号；该账号不可用时才回落到负载均衡。上游 prompt cache 按 profile 隔离：账号同属一个 profile 时换号不丢缓存（凭据页顶部有标记），跨 profile 部署时粘性才真正保住缓存。"
      >
        <SettingSwitch
          label="同一会话优先沿用上一轮账号"
          hint={
            affinityEnabled
              ? affinityHitPct != null
                ? `运行以来粘性命中率 ${affinityHitPct}%（命中 ${affinity!.hits} / 未命中 ${affinity!.misses}），当前有效绑定 ${affinity!.activeBindings} 个会话。请求日志里可按「仅换号」筛出未沿用的轮次。`
                : '尚无统计。粘性优先于 priority 模式的「高优先级恢复后立即回切」；会话在有效期内不会主动迁回高优先级账号。'
              : '每轮独立按负载均衡选号；多账号下同一会话大概率在账号间跳转，上游缓存难以复用。'
          }
          checked={affinityEnabled}
          onChange={(next) => affinitySaver.save('affinityEnabled', { enabled: next })}
          pending={affinitySaver.isSaving('affinityEnabled')}
          saved={affinitySaver.isSaved('affinityEnabled')}
          disabled={affinityLoading}
        />
        {affinityEnabled && (
          <SettingNumber
            label="绑定有效期"
            hint="会话与账号绑定的保留时长，每次成功请求都会续期。与上游缓存 TTL 量级对齐即可，过长会让长会话一直占着某个账号。"
            value={affinityTtlSecs}
            min={1}
            max={1440}
            unit="分钟"
            toDisplay={(v) => Math.round(v / 60)}
            fromDisplay={(v) => v * 60}
            presets={[5, 60, 240]}
            onCommit={(next) => affinitySaver.save('affinityTtl', { ttlSecs: next })}
            pending={affinitySaver.isSaving('affinityTtl')}
            saved={affinitySaver.isSaved('affinityTtl')}
            disabled={affinityLoading}
          />
        )}
      </SettingGroup>

      <SettingGroup
        title="可用模型"
        description="按厂商查看上游可用模型，或自定义模型别名与元数据。"
      >
        {/* 厂商 Tab */}
        <nav className="mb-3 flex flex-wrap gap-0.5" aria-label="模型厂商">
          {VENDORS.map((v) => (
            <button
              key={v.key}
              type="button"
              onClick={() => setVendor(v.key)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
                vendor === v.key
                  ? 'bg-primary/12 font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              )}
            >
              {v.icon}
              {v.label}
              {v.key !== 'custom' && vendorGroups[v.key] && (
                <span className="ml-0.5 text-[11px] text-muted-foreground">
                  {vendorGroups[v.key].length}
                </span>
              )}
            </button>
          ))}
        </nav>

        {/* ── 上游模型 Tab ────────────────────────────────────────────── */}
        {vendor !== 'custom' && (
          <div className="min-h-[120px]">
            {upstreamQuery.isLoading && !upstreamQuery.data && (
              <div className="flex items-center justify-center py-10 text-muted-foreground">
                <Loader2 className="h-6 w-6 animate-spin" />
                <span className="ml-2 text-sm">正在查询上游模型…</span>
              </div>
            )}

            {upstreamError && <UpstreamError error={upstreamError} />}

            {!upstreamQuery.isLoading && upstreamModels.length === 0 && (
              <p className="py-10 text-center text-sm text-muted-foreground">
                {vendor === 'anthropic' ? '暂无 Anthropic 模型'
                  : vendor === 'openai' ? '暂无 OpenAI 模型'
                  : '暂无 Kiro 模型'}
              </p>
            )}

            {upstreamModels.length > 0 && (
              <div className="space-y-2">
                {upstreamModels.map((m) => (
                  <UpstreamModelRow key={m.modelId} model={m} />
                ))}
              </div>
            )}
          </div>
        )}

        {/* ── 自定义模型 Tab ───────────────────────────────────────────── */}
        {vendor === 'custom' && (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                {customCount > 0 ? `${customCount} 条自定义模型` : '暂无自定义模型'}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={addRow}
                  disabled={customSaving}
                >
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  添加模型
                </Button>
                <Button
                  size="sm"
                  onClick={apply}
                  disabled={customLoading || customSaving || !dirty}
                >
                  <Save className="mr-1 h-3.5 w-3.5" />
                  {customSaving ? '保存中…' : '应用'}
                </Button>
              </div>
            </div>

            {customCount === 0 && !customLoading && (
              <p className="py-6 text-center text-[13px] text-muted-foreground">
                点击「添加模型」创建第一条映射
              </p>
            )}

            {customCount > 0 && (
              <div className="hidden overflow-x-auto md:block">
                <div className="mb-1 grid min-w-[52rem] grid-cols-[1fr_1fr_80px_70px_90px_1fr_100px_36px] gap-1.5 px-1 text-[11px] font-medium text-muted-foreground">
                  <span>id</span>
                  <span>backendId</span>
                  <span>窗口</span>
                  <span>tokens</span>
                  <span>Reasoning</span>
                  <span>displayName</span>
                  <span>ownedBy</span>
                  <span />
                </div>

                <div className="space-y-1">
                  {drafts.map((m, i) => (
                    <div
                      key={i}
                      className="grid min-w-[52rem] grid-cols-[1fr_1fr_80px_70px_90px_1fr_100px_36px] items-center gap-1.5 rounded-md border border-border/60 px-2 py-1.5"
                    >
                      <Input
                        value={m.id}
                        onChange={(e) => updateField(i, 'id', e.target.value)}
                        placeholder="my-gpt"
                        disabled={customSaving}
                        spellCheck={false}
                        className="h-7 text-[12.5px]"
                      />
                      <Input
                        value={m.backendId}
                        onChange={(e) => updateField(i, 'backendId', e.target.value)}
                        placeholder="gpt-5.7"
                        disabled={customSaving}
                        spellCheck={false}
                        className="h-7 text-[12.5px]"
                      />
                      <Input
                        type="number"
                        value={m.contextWindow ?? ''}
                        onChange={(e) => {
                          const v = e.target.value
                          updateField(i, 'contextWindow', v === '' ? undefined : Number(v))
                        }}
                        placeholder="200000"
                        disabled={customSaving}
                        className="h-7 text-[12.5px] [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                      />
                      <Input
                        type="number"
                        value={m.maxTokens ?? ''}
                        onChange={(e) => {
                          const v = e.target.value
                          updateField(i, 'maxTokens', v === '' ? undefined : Number(v))
                        }}
                        placeholder="64000"
                        disabled={customSaving}
                        className="h-7 text-[12.5px] [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                      />
                      <div className="flex justify-center">
                        <Switch
                          checked={m.supportsReasoning ?? false}
                          onCheckedChange={(checked) =>
                            updateField(i, 'supportsReasoning', checked)
                          }
                          disabled={customSaving}
                          aria-label={`第 ${i + 1} 条模型 reasoning`}
                        />
                      </div>
                      <Input
                        value={m.displayName ?? ''}
                        onChange={(e) =>
                          updateField(i, 'displayName', e.target.value || undefined)
                        }
                        placeholder="同 id"
                        disabled={customSaving}
                        spellCheck={false}
                        className="h-7 text-[12.5px]"
                      />
                      <Input
                        value={m.ownedBy ?? ''}
                        onChange={(e) =>
                          updateField(i, 'ownedBy', e.target.value || undefined)
                        }
                        placeholder="custom"
                        disabled={customSaving}
                        spellCheck={false}
                        className="h-7 text-[12.5px]"
                      />
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => removeRow(i)}
                        disabled={customSaving}
                        title="删除此行"
                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {customCount > 0 && (
              <div className="space-y-2 md:hidden">
                {drafts.map((m, i) => (
                  <div
                    key={`mobile-${i}`}
                    className="space-y-3 rounded-md border border-border/60 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-muted-foreground">
                        模型 {i + 1}
                      </span>
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => removeRow(i)}
                        disabled={customSaving}
                        title="删除此行"
                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <label className="min-w-0 space-y-1">
                        <span className="text-[11px] font-medium text-muted-foreground">id</span>
                        <Input
                          value={m.id}
                          onChange={(e) => updateField(i, 'id', e.target.value)}
                          placeholder="my-gpt"
                          disabled={customSaving}
                          spellCheck={false}
                          className="h-8 text-[12.5px]"
                        />
                      </label>
                      <label className="min-w-0 space-y-1">
                        <span className="text-[11px] font-medium text-muted-foreground">backendId</span>
                        <Input
                          value={m.backendId}
                          onChange={(e) => updateField(i, 'backendId', e.target.value)}
                          placeholder="gpt-5.7"
                          disabled={customSaving}
                          spellCheck={false}
                          className="h-8 text-[12.5px]"
                        />
                      </label>
                      <label className="min-w-0 space-y-1">
                        <span className="text-[11px] font-medium text-muted-foreground">上下文窗口</span>
                        <Input
                          type="number"
                          value={m.contextWindow ?? ''}
                          onChange={(e) => {
                            const v = e.target.value
                            updateField(i, 'contextWindow', v === '' ? undefined : Number(v))
                          }}
                          placeholder="200000"
                          disabled={customSaving}
                          className="h-8 text-[12.5px] [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                        />
                      </label>
                      <label className="min-w-0 space-y-1">
                        <span className="text-[11px] font-medium text-muted-foreground">最大 tokens</span>
                        <Input
                          type="number"
                          value={m.maxTokens ?? ''}
                          onChange={(e) => {
                            const v = e.target.value
                            updateField(i, 'maxTokens', v === '' ? undefined : Number(v))
                          }}
                          placeholder="64000"
                          disabled={customSaving}
                          className="h-8 text-[12.5px] [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                        />
                      </label>
                      <label className="min-w-0 space-y-1">
                        <span className="text-[11px] font-medium text-muted-foreground">displayName</span>
                        <Input
                          value={m.displayName ?? ''}
                          onChange={(e) =>
                            updateField(i, 'displayName', e.target.value || undefined)
                          }
                          placeholder="同 id"
                          disabled={customSaving}
                          spellCheck={false}
                          className="h-8 text-[12.5px]"
                        />
                      </label>
                      <label className="min-w-0 space-y-1">
                        <span className="text-[11px] font-medium text-muted-foreground">ownedBy</span>
                        <Input
                          value={m.ownedBy ?? ''}
                          onChange={(e) =>
                            updateField(i, 'ownedBy', e.target.value || undefined)
                          }
                          placeholder="custom"
                          disabled={customSaving}
                          spellCheck={false}
                          className="h-8 text-[12.5px]"
                        />
                      </label>
                    </div>

                    <div className="flex items-center justify-between rounded-md bg-muted/40 px-2.5 py-2">
                      <span className="text-xs text-muted-foreground">支持 Reasoning</span>
                      <Switch
                        checked={m.supportsReasoning ?? false}
                        onCheckedChange={(checked) =>
                          updateField(i, 'supportsReasoning', checked)
                        }
                        disabled={customSaving}
                        aria-label={`第 ${i + 1} 条模型 reasoning`}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </SettingGroup>
    </div>
  )
}

// ──── 错误展示 ──────────────────────────────────────────────────────────────

function UpstreamError({ error }: { error: unknown }) {
  const parsed = parseError(error)
  return (
    <div className="space-y-2 py-8 text-center">
      <div className="flex items-center justify-center gap-2 font-medium text-destructive">
        <AlertCircle className="h-5 w-5" />
        <span>{parsed.title}</span>
      </div>
      {parsed.detail && (
        <div className="px-4 text-sm text-muted-foreground">{parsed.detail}</div>
      )}
    </div>
  )
}
