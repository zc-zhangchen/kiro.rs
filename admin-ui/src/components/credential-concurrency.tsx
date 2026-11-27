import { useState } from 'react'
import { toast } from 'sonner'
import { Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useAccountConcurrencyLimitConfig, useSetMaxConcurrency } from '@/hooks/use-credentials'
import {
  MAX_CONCURRENCY,
  concurrencyDraftOf,
  describeConcurrencySetting,
  formatConcurrencyUsage,
  isConcurrencyFull,
  parseConcurrencyInput,
  type ConcurrencyDraft,
} from '@/lib/concurrency'
import { cn, extractErrorMessage } from '@/lib/utils'
import type { CredentialStatusItem } from '@/types/api'

/**
 * 凭据并发：显示「当前 / 上限」，点击编辑该凭据的并发上限（跟随全局 / 单独设置 / 不限制）。
 * 卡片与列表两种布局共用，样式由调用方通过 `className` 传入。
 */
export function CredentialConcurrency({
  credential,
  liveInFlight,
  className,
  disabled,
}: {
  credential: CredentialStatusItem
  /** 活跃度 5 秒轮询带回的实时进行中请求数；缺省时退回凭据列表里的快照（30 秒刷新） */
  liveInFlight?: number
  className?: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const inFlight = liveInFlight ?? credential.inFlight
  const full = isConcurrencyFull(inFlight, credential.effectiveMaxConcurrency)

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled}
        className={cn(
          'inline-flex items-center gap-1 whitespace-nowrap rounded tabular-nums transition-colors hover:text-primary',
          full && 'text-amber-600 dark:text-amber-400',
          className,
        )}
        title={`当前进行中请求数 / 并发上限${
          liveInFlight != null ? '（每 5 秒刷新）' : ''
        } · ${describeConcurrencySetting(
          credential.maxConcurrency,
          credential.effectiveMaxConcurrency,
        )} · 点击编辑`}
      >
        {formatConcurrencyUsage(inFlight, credential.effectiveMaxConcurrency)}
        <Pencil className="size-2.5 shrink-0 text-muted-foreground" />
      </button>
      {open && (
        <ConcurrencyDialog
          credential={credential}
          inFlight={inFlight ?? 0}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

/** 切到「单独设置」时输入框的预填值（拿不到生效上限和全局值时） */
const DEFAULT_SUGGESTED_CONCURRENCY = 5

/**
 * 「并发上限」表单字段：来源下拉（跟随全局 / 单独设置 / 不限制）+ 单独设置时的数值输入。
 * 卡片快捷编辑、编辑凭据、添加凭据三处共用，保证文案、取值与校验一致。
 */
export function ConcurrencyLimitFields({
  idPrefix,
  draft,
  onChange,
  onSubmit,
  disabled,
  showHint = true,
}: {
  idPrefix: string
  draft: ConcurrencyDraft
  onChange: (next: ConcurrencyDraft) => void
  /** 数值输入框回车时调用（独立对话框用来直接保存；嵌在表单里时不传，交给表单提交） */
  onSubmit?: () => void
  disabled?: boolean
  showHint?: boolean
}) {
  const { data: globalConfig } = useAccountConcurrencyLimitConfig()
  const globalLabel = globalConfig
    ? globalConfig.enabled
      ? `${globalConfig.limit}`
      : '不限制'
    : '…'

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={draft.mode}
          onValueChange={(next) =>
            onChange({
              ...draft,
              mode: next === 'custom' || next === 'unlimited' ? next : 'inherit',
            })
          }
          disabled={disabled}
        >
          <SelectTrigger id={`${idPrefix}-mode`} aria-label="并发上限来源" className="min-w-44 flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="inherit">跟随全局（{globalLabel}）</SelectItem>
              <SelectItem value="custom">单独设置</SelectItem>
              <SelectItem value="unlimited">不限制</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        {draft.mode === 'custom' && (
          <div className="flex items-center gap-2">
            <Input
              id={`${idPrefix}-value`}
              type="number"
              min={1}
              max={MAX_CONCURRENCY}
              step={1}
              inputMode="numeric"
              value={draft.value}
              onChange={(event) => onChange({ ...draft, value: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && onSubmit) {
                  event.preventDefault()
                  onSubmit()
                }
              }}
              className="w-24"
              aria-label="并发上限"
              disabled={disabled}
            />
            <span className="whitespace-nowrap text-xs text-muted-foreground">个请求</span>
          </div>
        )}
      </div>
      {showHint && (
        <p className="text-xs text-muted-foreground">
          同时进行中的请求数达到上限时，该凭据暂时跳过并切到其它可用凭据。全局默认值在
          「系统设置 · 调度策略 · 单账号并发」中修改；单独设置在全局关闭时也生效。
        </p>
      )}
    </div>
  )
}

function ConcurrencyDialog({
  credential,
  inFlight,
  onClose,
}: {
  credential: CredentialStatusItem
  inFlight: number
  onClose: () => void
}) {
  const { data: globalConfig } = useAccountConcurrencyLimitConfig()
  const setMaxConcurrency = useSetMaxConcurrency()
  const [draft, setDraft] = useState<ConcurrencyDraft>(() =>
    concurrencyDraftOf(
      credential.maxConcurrency,
      credential.effectiveMaxConcurrency ?? globalConfig?.limit ?? DEFAULT_SUGGESTED_CONCURRENCY,
    ),
  )

  const save = () => {
    const parsed = parseConcurrencyInput(draft.mode, draft.value)
    if (!parsed.ok) {
      toast.error(parsed.error)
      return
    }
    setMaxConcurrency.mutate(
      { id: credential.id, maxConcurrency: parsed.value },
      {
        onSuccess: (res) => {
          // 未写回凭据文件（单凭据格式或未指定凭据文件）：只在当前进程生效，提示重启后失效
          if (res.persisted === false) toast.warning(res.message)
          else toast.success('并发上限已更新')
          onClose()
        },
        onError: (err) => toast.error('保存失败：' + extractErrorMessage(err)),
      },
    )
  }

  return (
    <Dialog open onOpenChange={(next) => !next && !setMaxConcurrency.isPending && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>并发上限 · 凭据 #{credential.id}</DialogTitle>
          <DialogDescription>
            同时进行中的请求数达到上限时，该凭据暂时跳过，请求切到其它可用凭据。当前进行中{' '}
            {inFlight} 个。
          </DialogDescription>
        </DialogHeader>
        <div className="py-1">
          <ConcurrencyLimitFields
            idPrefix={`credential-${credential.id}-concurrency`}
            draft={draft}
            onChange={setDraft}
            onSubmit={save}
            disabled={setMaxConcurrency.isPending}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={setMaxConcurrency.isPending}>
            取消
          </Button>
          <Button onClick={save} disabled={setMaxConcurrency.isPending}>
            {setMaxConcurrency.isPending ? '保存中…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
