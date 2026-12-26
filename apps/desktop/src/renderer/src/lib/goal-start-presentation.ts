import { goalText } from './goal-text'
import type { DemandDispatch, GoalStartObservation } from '@agentmux/demand'
import type { DemandRecord } from './global-demand-board'

export type GoalStartRow = {
  start: DemandDispatch
  observation?: GoalStartObservation
  state: 'review' | 'continuation' | 'working' | 'unknown' | 'requested' | 'rejected'
  next: string
  issue?: string
}

/** A Goal result has no implicit worker association. Original Start and Core input stay distinct. */
export function goalStartRows(goal: Pick<DemandRecord, 'dispatches' | 'startObservations' | 'delegationObservationIssue'>): GoalStartRow[] {
  const observed = new Map(goal.startObservations?.map(item => [item.operationId, item]))
  return (goal.dispatches ?? []).filter(start => start.execution === 'finite').map(start => {
    const observation = observed.get(start.operationId)
    const issue = goal.delegationObservationIssue ?? observation?.unknown ?? observation?.input.reason
    const row = { start, ...(observation ? { observation } : {}), ...(issue ? { issue } : {}) }
    if (start.stage === 'requested' || start.stage === 'rejected') return { ...row, state: start.stage, next: start.stage === 'requested'
      ? goalText('Task saved before input preparation · Continue the original request', '任务已保存，尚未准备输入。请继续原请求') : goalText('Task request rejected · Review before preparing a current task', '任务请求被拒绝，请核对后再准备新任务') }
    const run = observation?.originalRun?.runId === start.runId ? observation.originalRun : undefined
    if (observation?.goalResult?.changedSinceStart === true)
      return { ...row, state: 'review', next: goalText('Goal results need review · Start association unknown', '目标成果待核验，尚未确认是否来自这次任务') }
    if (run?.state === 'exited' || run?.state === 'interrupted')
      return { ...row, state: 'continuation', next: run.state === 'exited' ? goalText('Agent ended · Check Goal results or continue', '执行人已退出，请核对目标成果或继续') : goalText('Interrupted · Continue the original Agent', '执行已中断，请恢复原执行人') }
    if (run?.state === 'running' && observation?.input.state === 'confirmed')
      return { ...row, state: 'working', next: goalText('Original Start received · Awaiting Goal results', '已收到原任务，等待提交成果') }
    return { ...row, state: 'unknown', next: 'target' in start && start.receipt?.kind === 'core-input'
      ? goalText('Original input receipt retained · Current execution unconfirmed', '已保留原输入回执，当前执行情况未确认') : goalText('Task start unconfirmed · Check original input', '尚未确认任务是否启动，请核对原输入') }
  })
}

export function goalStartNextStep(goal: Parameters<typeof goalStartRows>[0]): string | null {
  return goalStartNextRow(goal)?.next ?? null
}

/** The same priority as the visible next step, keeping the row state for reading projections. */
export function goalStartNextRow(goal: Parameters<typeof goalStartRows>[0]): GoalStartRow | null {
  const rows = goalStartRows(goal)
  for (const state of ['review', 'continuation', 'requested', 'unknown', 'working', 'rejected'] as const) {
    const row = rows.find(item => item.state === state)
    if (row) return row
  }
  return null
}
