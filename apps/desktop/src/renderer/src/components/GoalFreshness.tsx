import { GOAL_FRESHNESS_LABELS, type GoalFreshness } from '../lib/goal-freshness'

const basisLabels = { created: 'Created', 'last-saved': 'Last saved', closed: 'Closed', ended: 'Ended' } as const
const shortDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const exactDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function FreshnessTime({ at, exact = false }: { at: number; exact?: boolean }) {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return <span>Time unavailable</span>
  return <time dateTime={date.toISOString()} title={exact ? undefined : exactDate.format(date)}>{(exact ? exactDate : shortDate).format(date)}</time>
}

export function GoalFreshnessStamp({ freshness, id }: { freshness: GoalFreshness; id: string }) {
  const { basis, stage } = freshness
  return <span id={id} className="goal-freshness-stamp">
    {basis.kind === 'created' ? <><strong>{GOAL_FRESHNESS_LABELS[stage]}</strong>{' '}</> : null}
    <span>{basisLabels[basis.kind]} <FreshnessTime at={basis.at} /></span>
  </span>
}

export function GoalFreshnessBanner({ freshness, muted }: { freshness: GoalFreshness; muted?: boolean }) {
  const { basis, stage, threshold } = freshness
  const thresholdLabel = threshold.stage === 'history' ? 'History' : GOAL_FRESHNESS_LABELS[threshold.stage]
  return <section className="goal-freshness-banner" data-goal-freshness={stage} data-goal-age-muted={muted || undefined} aria-label="Goal freshness">
    <div className="goal-freshness-banner__stage"><span>Freshness</span><strong>{basis.kind !== 'created' && stage !== 'history' ? 'Retained' : GOAL_FRESHNESS_LABELS[stage]}</strong></div>
    <dl>
      <div><dt>{basisLabels[basis.kind]}</dt><dd><FreshnessTime at={basis.at} exact /></dd></div>
      <div><dt>{thresholdLabel} {threshold.reached ? 'since' : 'on'}</dt><dd><FreshnessTime at={threshold.at} exact /></dd></div>
    </dl>
  </section>
}
