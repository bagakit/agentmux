import { goalLanguage, goalText } from '../lib/goal-text'
import { useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { DemandProjection } from '../lib/global-demand-board'

const RECENT = 6
function activityLabel(kind: string) {
  switch (kind) {
    case 'goal-confirmed': return goalText(kind, '目标已确认')
    case 'results-accepted': return goalText(kind, '成果已验收')
    case 'closure': return goalText(kind, '结案')
    case 'progress': return goalText(kind, '进展')
    case 'name-change': return goalText(kind, '更名')
    default: return kind
  }
}

/** Original recorded decisions are evidence, never inferred motives from activity prose. */
export function GoalActivity({ demand }: { demand: Pick<DemandProjection, 'id' | 'activities' | 'decisions'> }) {
  const [all, setAll] = useState(false)
  const timeline = [
    ...(demand.activities ?? []).map(activity => ({ key: `activity:${activity.id}`, at: activity.createdAt,
      label: activity.kind, text: activity.message, actorId: activity.actorId, decision: undefined })),
    ...(demand.decisions ?? []).map(decision => ({ key: `decision:${decision.id}`, at: decision.createdAt,
      label: goalText('Decision', '决定'), text: decision.decision, actorId: decision.actorId, decision }))
  ].sort((left, right) => right.at - left.at)
  if (!timeline.length) return null
  const shown = all ? timeline : timeline.slice(0, RECENT)
  return <details className="goals-activity goal-history" key={demand.id} aria-label={goalText('Goal activity', '目标动态')}>
    <summary className="goals-section-heading">{goalLanguage() === 'zh' ? '历史记录' : 'Activity history'}<span className="goals-caption">{timeline.length}</span></summary>
    <ol className="goals-activity__timeline">
      {shown.map(entry => <li className="goals-activity__row" key={entry.key} data-goal-activity-kind={entry.decision ? 'decision' : entry.label}>
        <div className="goals-activity__content"><b>{entry.decision ? entry.label : activityLabel(entry.label)}</b>{entry.actorId ? <span className="goals-activity__actor"> · {entry.actorId}</span> : null}
          <time dateTime={new Date(entry.at).toISOString()}>{new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(entry.at)}</time>
          <p>{entry.text}</p>
          {entry.decision ? <details className="goals-activity__decision" data-decision-id={entry.decision.id}>
            <summary>{goalText('Decision details', '决定详情')}</summary>
            <dl><dt>{goalText('Question', '问题')}</dt><dd>{entry.decision.question || goalText('Not recorded', '未记录')}</dd>
              <dt>{goalText('Rationale', '理由')}</dt><dd>{entry.decision.rationale || goalText('Not recorded', '未记录')}</dd>
              <dt>{goalText('Recorded actor', '记录人')}</dt><dd>{entry.decision.actorId || goalText('Unknown', '未知')}</dd></dl>
          </details> : null}
        </div>
      </li>)}
    </ol>
    {timeline.length > RECENT ? <Button type="button" className="goals-activity__more" aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? goalText('Show recent only', '仅显示最近记录') : goalText(`Show ${timeline.length - RECENT} earlier`, `查看更早的 ${timeline.length - RECENT} 条记录`)}</Button> : null}
  </details>
}
