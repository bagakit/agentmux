import { goalText } from '../lib/goal-text'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { goalLoopSummary, type GoalLoopSummary, type ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import '../styles/goal-loop.css'

export const GoalLoopIcon = semanticIconComponent('object.automation-continuous')
export const goalLoopStateLabel: Record<GoalLoopSummary['state'], string> = {
  get running() { return goalText('Active', '进行中') },
  get waiting() { return goalText('Waiting', '等待中') },
  get paused() { return goalText('Paused', '已暂停') }
}

function loopLabel(summary: GoalLoopSummary) {
  return summary.pauseReason === 'source-changed' ? goalText('Paused', '已暂停') : goalLoopStateLabel[summary.state]
}

export function GoalLoopMark({ summary, compact = false }: { summary: GoalLoopSummary; compact?: boolean }) {
  const label = `${goalText('Loop', '持续推进')} · ${loopLabel(summary)}`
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
    <summary><span className="goal-loop-mark"><GoalLoopIcon size={15} aria-hidden="true" />{title || goalText('Goal ', '目标 ') + source.goalId}</span>
      <span className="automation-state" data-state={loop.status}>{loopLabel(summary)}</span>
      <small className="automation-progress__cadence">{goalText(`Every ${loop.intervalMs / 60_000} min`, `每 ${loop.intervalMs / 60_000} 分钟`)}</small>
    </summary>
    <div className="continuous-progress-control__detail-body">
      {loop.lastDecision ? <p className="continuous-progress-control__help">{loop.lastDecision}</p> : null}
      <details className="continuous-progress-control__details">
        <summary>{goalText('AMUX protocol', 'AMUX 协议')}</summary>
        <pre className="continuous-progress-control__prompt goal-loop-protocol">{renderAmuxProtocol('goal-task', 'loop', { goal: source.goalId, revision: String(source.alignmentRevision) })}</pre>
      </details>
      {loop.goalInstruction ? <div><small>{goalText('Additional instruction', '补充说明')}</small><p className="continuous-progress-control__prompt">{loop.goalInstruction}</p></div> : null}
      <button type="button" className="automation-button goal-loop-open" onClick={() => void api.ui.openObjectLink(goalUrl).catch(error => useAppStore.getState().reportError(error))}>{goalText('Open Goal', '打开目标')}</button>
    </div>
  </details>
}
