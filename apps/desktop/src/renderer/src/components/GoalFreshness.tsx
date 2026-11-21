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

function freshnessTooltip(freshness: GoalFreshness): string {
  const format = (at: number) => {
    const date = new Date(at)
    return Number.isFinite(date.getTime()) ? exactDate.format(date) : 'Time unavailable'
  }
  if (!freshness.lifetime) return `${GOAL_FRESHNESS_LABELS[freshness.stage]} · Created ${format(freshness.basis.at)}`
  const { createdAt, endedAt } = freshness.lifetime
  const endVerb = freshness.basis.kind === 'closed' ? 'Closed' : 'Ended'
  return endedAt === undefined ? `Created ${format(createdAt)} · End unrecorded` : `Created ${format(createdAt)} → ${endVerb} ${format(endedAt)}`
}

function FreshnessTime({ at, format = fullDate }: { at: number; format?: Intl.DateTimeFormat }) {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return <span>Time unavailable</span>
  return <time dateTime={date.toISOString()} title={format === exactDate ? undefined : exactDate.format(date)}>{format.format(date)}</time>
}

function GoalDates({ freshness, exact = false, compact = false }: { freshness: GoalFreshness; exact?: boolean; compact?: boolean }) {
  const { lifetime, basis, stage } = freshness
  if (!lifetime) return <>
    <ClockIcon size={compact ? 11 : 12} aria-hidden="true" />
    <strong className={compact ? 'goals-visually-hidden' : undefined}>{GOAL_FRESHNESS_LABELS[stage]}</strong>
    <span className="goals-visually-hidden"> Created </span>
    <FreshnessTime at={basis.at} format={exact ? exactDate : compact ? compactDateFormat(basis.at) : regularDateFormat(basis.at)} />
  </>
  const { createdAt, endedAt } = lifetime
  const start = new Date(createdAt), end = endedAt === undefined ? null : new Date(endedAt)
  const sameYear = end !== null && start.getFullYear() === end.getFullYear()
  const sameDay = sameYear && start.getMonth() === end?.getMonth() && start.getDate() === end?.getDate()
  return <>
    <ClockIcon size={compact ? 11 : 12} aria-hidden="true" />
    <span className="goal-freshness-range">
      <span className="goals-visually-hidden">Created </span>
      <FreshnessTime at={createdAt} format={exact || sameDay ? exactDate : compact ? compactDateFormat(createdAt) : sameYear ? shortDate : fullDate} />
      <span className="goal-freshness-range__arrow" aria-hidden="true">→</span>
      {endedAt === undefined ? <span>{compact ? '?' : 'End unrecorded'}</span> : <>
        <span className="goals-visually-hidden">{basis.kind === 'closed' ? ' Closed ' : ' Ended '}</span>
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
  const thresholdLabel = threshold.stage === 'history' ? 'History' : GOAL_FRESHNESS_LABELS[threshold.stage]
  return <details className="goal-freshness-banner" data-goal-freshness={stage} data-goal-age-muted={Boolean(muted || lifetime) || undefined}
    aria-label={lifetime ? 'Goal dates and history' : 'Goal freshness and dates'}>
    <summary>
      <GoalDates freshness={freshness} exact />
    </summary>
    <dl>
      {lifetime && basis.at !== lifetime.endedAt ? <div><dt>{basis.kind === 'last-saved' ? 'Last saved' : 'Original history date'}</dt><dd><FreshnessTime at={basis.at} format={exactDate} /></dd></div> : null}
      <div><dt>{thresholdLabel} {threshold.reached ? 'since' : 'on'}</dt><dd><FreshnessTime at={threshold.at} format={exactDate} /></dd></div>
    </dl>
  </details>
}
