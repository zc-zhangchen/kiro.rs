import { cn } from '@/lib/utils'
import type { CredentialPoolMetrics } from '@/types/api'

interface CredentialPoolMetricsBarProps {
  metrics?: CredentialPoolMetrics
  loading?: boolean
  onToggleLoadBalancing?: () => void
  togglingLoadBalancing?: boolean
}

function formatCredits(value: number, maxFractionDigits = 2): string {
  if (!Number.isFinite(value)) return '0'
  return value.toLocaleString('zh-CN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxFractionDigits,
  })
}

function formatBurnRate(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value >= 100) return value.toFixed(2)
  if (value >= 1) return value.toFixed(3)
  return value.toFixed(4)
}

function formatEstimatedHours(hours: number | null): string {
  if (hours == null || !Number.isFinite(hours) || hours < 0) return '—'
  if (hours === 0) return '0 分钟'
  if (hours < 1 / 60) return '< 1 分钟'
  if (hours < 1) return `${Math.round(hours * 60)} 分钟`
  if (hours < 48) return `${hours.toFixed(1)} 小时`
  if (hours < 24 * 365) return `${(hours / 24).toFixed(1)} 天`
  return '> 1 年'
}

function MetricCard({
  label,
  value,
  valueClassName,
  sub,
  title,
  onClick,
  disabled,
}: {
  label: string
  value: string
  valueClassName?: string
  sub?: React.ReactNode
  title?: string
  onClick?: () => void
  disabled?: boolean
}) {
  const interactive = Boolean(onClick)
  const content = (
    <>
      <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
      <div
        className={cn(
          'console-num mt-1 truncate text-xl font-semibold tracking-tight tabular-nums leading-tight sm:text-2xl',
          valueClassName,
        )}
      >
        {value}
      </div>
      {sub && (
        <div className="mt-1.5 text-[11px] leading-snug text-muted-foreground/90 tabular-nums">
          {sub}
        </div>
      )}
    </>
  )

  if (interactive) {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        title={title}
        className={cn(
          'flex min-w-0 flex-col justify-between rounded-xl border border-border/70 bg-card px-3.5 py-3 text-left transition-colors',
          'hover:border-primary/40 hover:bg-accent/30 disabled:opacity-60 cursor-pointer',
        )}
      >
        {content}
      </button>
    )
  }

  return (
    <div
      title={title}
      className="flex min-w-0 flex-col justify-between rounded-xl border border-border/70 bg-card px-3.5 py-3"
    >
      {content}
    </div>
  )
}

export function CredentialPoolMetricsBar({
  metrics,
  loading = false,
  onToggleLoadBalancing,
  togglingLoadBalancing = false,
}: CredentialPoolMetricsBarProps) {
  if (!metrics && loading) {
    return (
      <div className="mb-4 grid grid-cols-2 gap-2.5 md:grid-cols-4 xl:grid-cols-7">
        {Array.from({ length: 7 }).map((_, i) => (
          <div
            key={i}
            className="h-[92px] animate-pulse rounded-xl border border-border/60 bg-card/70 px-3.5 py-3"
          />
        ))}
      </div>
    )
  }

  if (!metrics) return null

  const knownBalanceCount = metrics.balanceFreshCount + metrics.balanceStaleCount
  const hasIncompleteBalance =
    metrics.balanceStaleCount > 0 || metrics.balanceUnknownCount > 0
  const balanceQualityNote =
    metrics.balanceUnknownCount > 0 && metrics.balanceStaleCount > 0
      ? '仅估算（含上次及未知余额）'
      : metrics.balanceUnknownCount > 0
        ? '仅估算（部分余额未知）'
        : metrics.balanceStaleCount > 0
          ? '仅估算（含上次余额）'
          : '仅估算（5 分钟平滑速率）'

  const disabledCount = Math.max(0, metrics.totalCredentials - metrics.enabledCredentials)
  const unavailableEnabledCount = Math.max(
    0,
    metrics.enabledCredentials - metrics.availableCredentials,
  )
  const isBalanced = metrics.loadBalancingMode === 'balanced'

  return (
    <div className="mb-4 grid grid-cols-2 gap-2.5 md:grid-cols-4 xl:grid-cols-7">
      <MetricCard
        label="凭据总数"
        value={metrics.totalCredentials.toLocaleString('zh-CN')}
        sub={
          <span>
            启用 {metrics.enabledCredentials} / 禁用 {disabledCount}
          </span>
        }
      />

      <MetricCard
        label="可用凭据"
        value={metrics.availableCredentials.toLocaleString('zh-CN')}
        valueClassName={
          metrics.availableCredentials > 0
            ? 'text-emerald-600 dark:text-emerald-400'
            : 'text-amber-600 dark:text-amber-400'
        }
        sub={
          unavailableEnabledCount > 0 ? (
            <span>另有 {unavailableEnabledCount} 个冷却 / 超额</span>
          ) : (
            <span>全部启用凭据均可调度</span>
          )
        }
      />

      <MetricCard
        label="剩余积分"
        value={knownBalanceCount > 0 ? formatCredits(metrics.remainingCredits, 1) : '—'}
        title="汇总所有启用凭据的剩余积分（含 5 分钟内新鲜缓存与上次历史缓存，负余额按 0 计）"
        sub={
          <span>
            新鲜 {metrics.balanceFreshCount} / 上次 {metrics.balanceStaleCount} / 未知{' '}
            {metrics.balanceUnknownCount}
          </span>
        }
      />

      <MetricCard
        label="推测剩余可用时间"
        value={formatEstimatedHours(metrics.estimatedRemainingHours)}
        valueClassName={
          metrics.estimatedRemainingHours != null && metrics.estimatedRemainingHours < 2
            ? 'text-amber-600 dark:text-amber-400'
            : undefined
        }
        title={
          metrics.burnRateCreditsPerMin > 0
            ? `${balanceQualityNote}；当前消耗速率 ${formatBurnRate(metrics.burnRateCreditsPerMin)} 积分/分钟；启用 ${metrics.enabledCredentials} / 已知 ${knownBalanceCount} / 上次 ${metrics.balanceStaleCount} / 未知 ${metrics.balanceUnknownCount}`
            : '近 5 分钟启用凭据无积分消耗或尚无余额缓存，暂无法估算续航时间'
        }
        sub={
          metrics.burnRateCreditsPerMin > 0 ? (
            <span className="line-clamp-2">
              {hasIncompleteBalance ? `${balanceQualityNote}；` : ''}
              {formatBurnRate(metrics.burnRateCreditsPerMin)} 积分/分钟；已知 {knownBalanceCount}/
              {metrics.enabledCredentials}
            </span>
          ) : (
            <span>近 5 分钟无消耗 · 已知 {knownBalanceCount}/{metrics.enabledCredentials}</span>
          )
        }
      />

      <MetricCard
        label="今日已消耗积分"
        value={formatCredits(metrics.todayConsumedCredits, 2)}
        title={`今日（服务端本地 0 点起）全部凭据累计消耗 ${formatCredits(metrics.todayConsumedCredits, 4)} 积分；启用凭据近 1 分钟消耗 ${formatCredits(metrics.enabledRecent1mCredits, 4)} 积分`}
        sub={
          <span>
            全部凭据 · 启用近 1 分钟 {formatCredits(metrics.enabledRecent1mCredits, 2)}
          </span>
        }
      />

      <MetricCard
        label="可用凭据总 RPM"
        value={metrics.availableRpm.toLocaleString('zh-CN')}
        title="当前可调度凭据最近 60 秒完成请求总数（每 5 秒刷新）"
        sub={
          <span>
            成功 {metrics.availableRpmSuccess.toLocaleString('zh-CN')} / 失败{' '}
            <span
              className={cn(
                metrics.availableRpmErrors > 0 && 'font-medium text-destructive',
              )}
            >
              {metrics.availableRpmErrors.toLocaleString('zh-CN')}
            </span>
          </span>
        }
      />

      <MetricCard
        label="调度模式"
        value={isBalanced ? '均衡负载' : '按优先级'}
        valueClassName="text-lg sm:text-xl"
        onClick={onToggleLoadBalancing}
        disabled={togglingLoadBalancing}
        title="点击快速切换负载均衡 / 优先级调度模式"
        sub={
          <span>
            {isBalanced
              ? '按权重与并发比例分发 · 点击切换'
              : metrics.invertPriority
                ? '优先级反转（大数优先） · 点击切换'
                : '小数优先（0 最先） · 点击切换'}
          </span>
        }
      />
    </div>
  )
}
