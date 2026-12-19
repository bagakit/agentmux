/** Both mobile Goal readers use the same words for the original owner facts. */
import type { DemandAgentReference } from '@agentmux/demand/relations'
import { goalConclusion, goalReviewFacts, pendingGoalDecision } from '@agentmux/demand/goals'
import type { AgentMuxRpcGoal } from '@agentmux/core'
import { compactReferenceId } from '@agentmux/client-ui/display-name'
/** Compact labels are never sent back as object identity. */
export const mobileGoalReferenceLabel = (reference: DemandAgentReference): string => typeof reference === 'string' ? reference
  : `${compactReferenceId(reference.execution.agentSessionId)} @ ${compactReferenceId(reference.execution.runtimeId)}`
export const mobileGoalStatus = { backlog: '待整理', todo: '待开始', in_progress: '进行中', in_review: '待检查', blocked: '受阻', done: '已完成', cancelled: '已取消' }
export const mobileGoalClosedUnverified = '已结案，仍有未核实结果'
const reviewLabels = {
  'awaiting-decision': '待你决定', 'verify-scope': '待核对整体目标',
  'mote-verifying': '已交给 Mote 核验', 'handoff-unconfirmed': '交给 Mote 的请求待确认',
  'awaiting-report': '待出结果报告', 'awaiting-evidence': '结果待核验', 'awaiting-acceptance': '结果待接受', accepted: '结果已接受' }
type ReviewGoal = Pick<AgentMuxRpcGoal, 'alignment' | 'grounding' | 'status' | 'closures' | 'resultScope' | 'closeoutHandoff' | 'decisionRequests'>
export function mobileGoalResult(goal: ReviewGoal): string {
  const conclusion = goalConclusion(goal)
  if (conclusion.kind === 'closed') return '已结案'
  if (conclusion.kind === 'accepted-open') return '结果已接受，Goal 仍开放'
  if (conclusion.kind === 'marked-done') return '已标记完成，结果待核验'
  if (conclusion.kind === 'finished-unverified') return mobileGoalClosedUnverified
  if (conclusion.kind === 'finished-with-gaps') return '已验收完成，保留差距'
  if (conclusion.closed) return mobileGoalStatus[goal.status]
  const { step, planReview } = goalReviewFacts(goal)
  const result = step === 'awaiting-decision' ? planReview : step
  return result ? reviewLabels[result] : mobileGoalStatus[goal.status]
}
export function mobileGoalDecisionState(operationId?: string, checked?: string) {
  const retry = operationId !== undefined && operationId === checked
  return { retry, heading: retry ? '可重试提交' : operationId ? '决定待核对' : reviewLabels['awaiting-decision'] }
}
export function goalQuestionKey(namespace: string | undefined, decisionId: string) {
  return JSON.stringify([namespace, decisionId])
}
export function mobileGoalQuestion(goal: ReviewGoal & Pick<AgentMuxRpcGoal, 'id' | 'address'>,
  submissions?: ReadonlyMap<string, { goalId: string; operationId: string }>, checked?: string): string | undefined {
  const request = pendingGoalDecision(goal)
  if (!request) return
  const intent = submissions?.get(goalQuestionKey(goal.address?.namespace, request.id))
  const { heading } = mobileGoalDecisionState(intent?.goalId === goal.id ? intent.operationId : undefined, checked)
  return `${heading} · ${request.question}`
}
export function mobileGoalConclusion(goal: ReviewGoal & Pick<AgentMuxRpcGoal, 'id'>): string {
  const question = mobileGoalQuestion(goal)
  const result = mobileGoalResult(goal)
  return question ? `${question}（在 Goals 中查看选项） · ${result}` : result
}
export const mobileGoalOutcome = { met: 'Agent 报告已达成', gap: '仍有差距', unknown: '结果未知' }

/** The report and its provenance must refer to the same version in both readers. */
export function mobileGoalReport(goal: ReviewGoal) {
  const { grounding, alignment } = goal
  const { ready, ticketOnly, step } = goalReviewFacts(goal)
  const tickets = new Set(ticketOnly)
  const status = !grounding ? '尚未提交验收成果'
    : grounding.alignmentRevision !== alignment?.revision ? grounding.acceptedAt === null ? '旧版报告' : '旧报告曾通过验收'
    : grounding.unknownDecision ? mobileGoalClosedUnverified
    : grounding.acceptedAt !== null ? '已验收'
    : goalConclusion(goal).closed ? '结果未验收'
    : alignment.confirmedAt === null ? '目标待确认'
    : step === 'verify-scope' || step === 'mote-verifying' || step === 'handoff-unconfirmed' ? reviewLabels[step]
    : ready ? '结果可供验收' : '结果待核验'
  return { status, outcome: (check: NonNullable<typeof grounding>['checks'][number]) =>
    tickets.has(check.criterionId) ? '仅有工单证据' : mobileGoalOutcome[check.outcome] }
}
