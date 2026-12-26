import { goalText } from '../lib/goal-text'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { GoalPlanNodeState, GoalPlanRevisionRecord, GoalPlanUnknownReason } from '@agentmux/demand/goal-plan'

export type GoalPlanNodePresentation = {
  state: GoalPlanNodeState | null
  unknown: GoalPlanUnknownReason[]
  wholeGoal?: { conclusion: string; assignees: number }
}

/** One distinct glyph per node state, so a node still reads without its color. */
const STATE_ICON_NAMES = {
  waiting: 'status.queued', ready: 'action.start', working: 'status.working', review: 'action.review-source',
  changes: 'status.gap', done: 'status.completed', cancelled: 'status.disabled', unknown: 'status.unknown'
} as const satisfies Record<GoalPlanNodeState, string>
const STATE_ICONS = Object.fromEntries(Object.entries(STATE_ICON_NAMES).map(([state, name]) => [state, semanticIconComponent(name)])) as
  Record<GoalPlanNodeState, ReturnType<typeof semanticIconComponent>>
const GOAL_PLAN_STATE_LABELS: Record<Exclude<GoalPlanNodeState, 'unknown'>, string> = {
  get waiting() { return goalText('Waiting on dependencies', '等待依赖完成') },
  get ready() { return goalText('Ready to start', '可开始') },
  get working() { return goalText('In progress', '进行中') },
  get review() { return goalText('Awaiting review', '待核验') },
  get changes() { return goalText('Changes requested', '需修改') },
  get done() { return goalText('Done', '已完成') },
  get cancelled() { return goalText('Cancelled', '已取消') }
}
const UNKNOWN_LABELS: Record<GoalPlanUnknownReason, string> = {
  get criteria() { return goalText('Criteria need review', '需核对标准') },
  get 'dispatch-link'() { return goalText('Delivery unconfirmed', '送达待确认') },
  get predecessors() { return goalText('Predecessor evidence changed', '前置节点的证据已变更') },
  get 'completion-proof'() { return goalText('Signed completion unavailable', '无法获取签名完成凭证') }
}

const ThemeObjectGoalIcon = semanticIconComponent('object.goal')

/** An unknown node names every reason it needs reconciliation; other states read as themselves. */
export function goalPlanStateLabel(item: GoalPlanNodePresentation): string {
  if (item.wholeGoal) return item.wholeGoal.conclusion
  return item.state === null ? goalText('State unavailable', '无法获取状态') : item.state === 'unknown' ? item.unknown.map(reason => UNKNOWN_LABELS[reason]).join(' · ') : GOAL_PLAN_STATE_LABELS[item.state]
}

export function GoalPlanMark({ item }: { item: Pick<GoalPlanNodePresentation, 'state' | 'wholeGoal'> }) {
  const Icon = item.wholeGoal ? ThemeObjectGoalIcon : STATE_ICONS[item.state ?? 'unknown']
  return <span className="goal-plan-node__mark" data-goal-plan-state={item.wholeGoal ? 'goal' : item.state ?? 'unavailable'} aria-hidden="true"><Icon size={12} strokeWidth={1.8} animation="none" /></span>
}

export function goalPlanRevisionPresentation({ change, explanation }: Pick<GoalPlanRevisionRecord, 'change' | 'explanation'>): { label: string; note?: string } {
  const assignment = change?.assignment
  if (!assignment) return explanation ? { label: goalText('Plan revised', '计划已修订'), note: explanation.reason } : { label: goalText('Plan revised', '计划已修订') }
  if (assignment.kind === 'assign') return { label: goalText('Executor assigned', '已指派执行人'), note: `${assignment.executor.agentSessionId} · ${assignment.executor.hostId}` }
  if (assignment.kind === 'claim') return { label: goalText('Ticket claimed', '工单已认领') }
  return { label: assignment.kind === 'open' ? goalText('Claims opened', '已开放认领') : goalText('Claims closed', '已关闭认领') }
}
