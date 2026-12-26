import { goalText } from '../lib/goal-text'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { GOAL_FRESHNESS_LABELS, type GoalFreshness } from '../lib/goal-freshness'

const ClockIcon = semanticIconComponent('object.schedule')
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const compactSameYearDate = new Intl.DateTimeFormat(undefined, { month: '2-digit', day: '2-digit' })
const compactOtherYearDate = new Intl.DateTimeFormat(undefined, { year: '2-digit', month: '2-digit', day: '2-digit' })
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const exactDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const clockTime = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })

function isCurrentYear(at: number): boolean {
  const date = new Date(at)
  return Number.isFinite(date.getTime()) && date.getFullYear() === new Date().getFullYear()
}

function regularDateFormat(at: number): Intl.DateTimeFormat {
  return isCurrentYear(at) ? shortDate : fullDate
}

function compactDateFormat(at: number): Intl.DateTimeFormat {
  return isCurrentYear(at) ? compactSameYearDate : compactOtherYearDate
}

function freshnessLabel(stage: GoalFreshness['stage']) {
  return goalText(GOAL_FRESHNESS_LABELS[stage], { fresh: '新建不久', aging: '已创建一段时间', stale: '创建已久', history: '已归档' }[stage])
}

function freshnessTooltip(freshness: GoalFreshness): string {
  const format = (at: number) => {
    const date = new Date(at)
    return Number.isFinite(date.getTime()) ? exactDate.format(date) : goalText('Time unavailable', '时间未知')
  }
  if (!freshness.lifetime) return `${freshnessLabel(freshness.stage)} · ${goalText('Created', '创建于')} ${format(freshness.basis.at)}`
  const { createdAt, endedAt } = freshness.lifetime
  const endVerb = freshness.basis.kind === 'closed' ? goalText('Closed', '已关闭') : goalText('Ended', '已结束')
  const start = `${goalText('Created', '创建于')} ${format(createdAt)}`
  return endedAt === undefined ? `${start} · ${goalText('End unrecorded', '未记录结束时间')}` : `${start} → ${endVerb} ${format(endedAt)}`
}

function FreshnessTime({ at, format = fullDate }: { at: number; format?: Intl.DateTimeFormat }) {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return <span>{goalText('Time unavailable', '时间未知')}</span>
  return <time dateTime={date.toISOString()} title={format === exactDate ? undefined : exactDate.format(date)}>{format.format(date)}</time>
}

function GoalDates({ freshness, exact = false, compact = false }: { freshness: GoalFreshness; exact?: boolean; compact?: boolean }) {
  const { lifetime, basis, stage } = freshness
  if (!lifetime) return <>
    <ClockIcon size={compact ? 11 : 12} aria-hidden="true" />
    <strong className={compact ? 'goals-visually-hidden' : undefined}>{freshnessLabel(stage)}</strong>
    <span className="goals-visually-hidden"> {goalText('Created', '创建于')} </span>
    <FreshnessTime at={basis.at} format={exact ? exactDate : compact ? compactDateFormat(basis.at) : regularDateFormat(basis.at)} />
  </>
  const { createdAt, endedAt } = lifetime
  const start = new Date(createdAt), end = endedAt === undefined ? null : new Date(endedAt)
  const sameYear = end !== null && start.getFullYear() === end.getFullYear()
  const sameDay = sameYear && start.getMonth() === end?.getMonth() && start.getDate() === end?.getDate()
  return <>
    <ClockIcon size={compact ? 11 : 12} aria-hidden="true" />
    <span className="goal-freshness-range">
      <span className="goals-visually-hidden">{goalText('Created', '创建于')} </span>
      <FreshnessTime at={createdAt} format={exact || sameDay ? exactDate : compact ? compactDateFormat(createdAt) : sameYear ? shortDate : fullDate} />
      <span className="goal-freshness-range__arrow" aria-hidden="true">→</span>
      {endedAt === undefined ? <span>{compact ? '?' : goalText('End unrecorded', '未记录结束时间')}</span> : <>
        <span className="goals-visually-hidden">{basis.kind === 'closed' ? goalText(' Closed ', ' 关闭于 ') : goalText(' Ended ', ' 结束于 ')}</span>
        <FreshnessTime at={endedAt} format={sameDay ? clockTime : exact ? exactDate : compact ? compactDateFormat(endedAt) : regularDateFormat(endedAt)} />
      </>}
    </span>
  </>
}

export function GoalFreshnessStamp({ freshness, id, compact = false }: { freshness: GoalFreshness; id: string; compact?: boolean }) {
  return <span id={id} className={`goal-freshness-stamp${compact ? ' goal-freshness-stamp--compact' : ''}`} title={compact ? freshnessTooltip(freshness) : undefined}><GoalDates freshness={freshness} compact={compact} /></span>
}

export function GoalFreshnessBanner({ freshness, muted }: { freshness: GoalFreshness; muted?: boolean }) {
  const { basis, lifetime, stage, threshold } = freshness
  const thresholdLabel = threshold.stage === 'history' ? goalText('History', '历史记录') : freshnessLabel(threshold.stage)
  return <details className="goal-freshness-banner" data-goal-freshness={stage} data-goal-age-muted={Boolean(muted || lifetime) || undefined}
    aria-label={lifetime ? goalText('Goal dates and history', '目标日期与历史') : goalText('Goal freshness and dates', '目标时效与日期')}>
    <summary>
      <GoalDates freshness={freshness} exact />
    </summary>
    <dl>
      {lifetime && basis.at !== lifetime.endedAt ? <div><dt>{basis.kind === 'last-saved' ? goalText('Last saved', '上次保存') : goalText('Original history date', '原始归档日期')}</dt><dd><FreshnessTime at={basis.at} format={exactDate} /></dd></div> : null}
      <div><dt>{thresholdLabel} {threshold.reached ? goalText('since', '起始时间') : goalText('on', '预计时间')}</dt><dd><FreshnessTime at={threshold.at} format={exactDate} /></dd></div>
    </dl>
  </details>
}
