import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { goalLoopSummary, type GoalLoopSummary, type ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import '../styles/goal-loop.css'

export const GoalLoopIcon = semanticIconComponent('object.automation-continuous')
export const goalLoopStateLabel: Record<GoalLoopSummary['state'], string> = { running: 'Active', waiting: 'Waiting', paused: 'Paused' }

function loopLabel(summary: GoalLoopSummary) {
  return summary.pauseReason === 'source-changed' ? 'Paused' : goalLoopStateLabel[summary.state]
}

export function GoalLoopMark({ summary, compact = false }: { summary: GoalLoopSummary; compact?: boolean }) {
  const label = `Loop · ${loopLabel(summary)}`
  return <span className={`goal-loop-mark${compact ? ' goal-loop-mark--compact' : ''}`} data-goal-loop-state={summary.state} title={label}>
    <GoalLoopIcon size={compact ? 13 : 14} aria-hidden="true" />
    <span className={compact ? 'goals-visually-hidden' : undefined}>{label}</span>
  </span>
}

export function GoalAutomationCard({ loop }: { loop: ContinuousProgressLoop }) {
  const source = loop.taskSource, summary = goalLoopSummary(loop)
  const goalId = source?.kind === 'goal' ? source.goalId : undefined
  const title = useAppStore(state => goalId === undefined ? undefined : state.demands[goalId]?.title)
  if (source?.kind !== 'goal' || !summary) return null
  const goalUrl = 'amux://goal/' + encodeURIComponent(source.goalId)
  return <details className="continuous-progress-control__details" data-goal-automation={loop.loopId}>
    <summary><span className="goal-loop-mark"><GoalLoopIcon size={15} aria-hidden="true" />{title || 'Goal ' + source.goalId}</span>
      <span className="automation-state" data-state={loop.status}>{loopLabel(summary)}</span>
      <small className="automation-progress__cadence">Every {loop.intervalMs / 60_000} min</small>
    </summary>
    <div className="continuous-progress-control__detail-body">
      {loop.lastDecision ? <p className="continuous-progress-control__help">{loop.lastDecision}</p> : null}
      <details className="continuous-progress-control__details">
        <summary>AMUX protocol</summary>
        <pre className="continuous-progress-control__prompt goal-loop-protocol">{renderAmuxProtocol('goal-task', 'loop', { goal: source.goalId, revision: String(source.alignmentRevision) })}</pre>
      </details>
      {loop.goalInstruction ? <div><small>Additional instruction</small><p className="continuous-progress-control__prompt">{loop.goalInstruction}</p></div> : null}
      <button type="button" className="automation-button goal-loop-open" onClick={() => void api.ui.openObjectLink(goalUrl).catch(error => useAppStore.getState().reportError(error))}>Open Goal</button>
    </div>
  </details>
}
