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
  concurrencyModeOf,
  describeConcurrencySetting,
  formatConcurrencyUsage,
  isConcurrencyFull,
  parseConcurrencyInput,
  type ConcurrencyMode,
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
  const initialMode = concurrencyModeOf(credential.maxConcurrency)
  const [mode, setMode] = useState<ConcurrencyMode>(initialMode)
  const [value, setValue] = useState(
    initialMode === 'custom'
      ? String(credential.maxConcurrency)
      : String(credential.effectiveMaxConcurrency ?? globalConfig?.limit ?? 5),
  )

  const globalLabel = globalConfig
    ? globalConfig.enabled
      ? `${globalConfig.limit}`
      : '不限制'
    : '…'

  const save = () => {
    const parsed = parseConcurrencyInput(mode, value)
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
        <div className="space-y-3 py-1">
          <Select
            value={mode}
            onValueChange={(next) =>
              setMode(next === 'custom' || next === 'unlimited' ? next : 'inherit')
            }
            disabled={setMaxConcurrency.isPending}
          >
            <SelectTrigger aria-label="并发上限来源">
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
          {mode === 'custom' && (
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={1}
                max={MAX_CONCURRENCY}
                step={1}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') save()
                }}
                className="w-28"
                aria-label="并发上限"
                autoFocus
              />
              <span className="text-xs text-muted-foreground">个请求</span>
            </div>
          )}
          <p className="text-[11px] text-muted-foreground">
            全局默认值在「系统设置 · 调度策略 · 单账号并发」中修改。单独设置在全局关闭时也生效；
            正在进行的请求不受影响，新上限从下一次调度开始生效。
          </p>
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
