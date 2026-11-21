import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { GOAL_FRESHNESS_LABELS, type GoalFreshness } from '../lib/goal-freshness'

const ClockIcon = semanticIconComponent('object.schedule')
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const exactDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const clockTime = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })

function FreshnessTime({ at, format = fullDate }: { at: number; format?: Intl.DateTimeFormat }) {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return <span>Time unavailable</span>
  return <time dateTime={date.toISOString()} title={format === exactDate ? undefined : exactDate.format(date)}>{format.format(date)}</time>
}

function GoalDates({ freshness, exact = false }: { freshness: GoalFreshness; exact?: boolean }) {
  const { lifetime, basis, stage } = freshness
  if (!lifetime) return <>
    <ClockIcon size={13} aria-hidden="true" /><strong>{GOAL_FRESHNESS_LABELS[stage]}</strong>
    <span className="goals-visually-hidden"> Created </span><FreshnessTime at={basis.at} format={exact ? exactDate : fullDate} />
  </>
  const { createdAt, endedAt } = lifetime
  const start = new Date(createdAt), end = endedAt === undefined ? null : new Date(endedAt)
  const sameYear = end !== null && start.getFullYear() === end.getFullYear()
  const sameDay = sameYear && start.getMonth() === end?.getMonth() && start.getDate() === end?.getDate()
  return <>
    <ClockIcon size={13} aria-hidden="true" />
    <span className="goal-freshness-range">
      <span className="goals-visually-hidden">Created </span><FreshnessTime at={createdAt} format={exact || sameDay ? exactDate : sameYear ? shortDate : fullDate} />
      <span className="goal-freshness-range__arrow" aria-hidden="true">→</span>
      {endedAt === undefined ? <span>End unrecorded</span> : <>
        <span className="goals-visually-hidden">{basis.kind === 'closed' ? ' Closed ' : ' Ended '}</span>
        <FreshnessTime at={endedAt} format={sameDay ? clockTime : exact ? exactDate : fullDate} />
      </>}
    </span>
  </>
}

export function GoalFreshnessStamp({ freshness, id }: { freshness: GoalFreshness; id: string }) {
  return <span id={id} className="goal-freshness-stamp"><GoalDates freshness={freshness} /></span>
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
