import { goalText } from './goal-text'
import type { DemandRecord } from './global-demand-board'
import { goalPlanAttemptState } from '@agentmux/demand/goal-plan'

export type GoalDelegationRow = {
  delegation: NonNullable<DemandRecord['delegations']>[number]
  state: 'report' | 'collected' | 'accepted' | 'changes' | 'exited' | 'question' | 'working' | 'unknown'
  next: string
  issue?: string
  replyMessageId?: string
  report?: import('@agentmux/demand').DemandDelegationReportInput
  attention?: NonNullable<DemandRecord['delegationObservations']>[number]['attention']
  workflowReview?: NonNullable<DemandRecord['delegationObservations']>[number]['workflowReview']
  previousAttempt?: true
  closedTicket?: 'done' | 'cancelled'
}

export function isHistoricalGoalDelegation(row: GoalDelegationRow): boolean {
  return Boolean(row.previousAttempt || row.closedTicket)
}

/** Reading projection only; no display label authorizes input, recovery or acceptance. */
export function goalDelegationRows(goal: Pick<DemandRecord, 'delegations' | 'delegationObservations' | 'delegationObservationIssue' | 'grounding' | 'planState'>): GoalDelegationRow[] {
  const observations = new Map(goal.delegationObservations?.map(item => [item.operationId, item]))
  const planNodes = new Map(goal.planState?.nodes.map(item => [item.id, item]))
  return (goal.delegations ?? []).map(delegation => {
    const observation = observations.get(delegation.operationId)
    const report = delegation.report ?? observation?.recoverableReport
    const issue = goal.delegationObservationIssue ?? observation?.unknown ?? (!report && !delegation.linkedAt
      ? goalText('The original dispatch association is unconfirmed. The task and Agent are retained.', '尚未确认原任务的派发关系，已保留任务和执行人。')
      : observation && !observation.communication && !report ? goalText('Original communication has not been observed; report availability is unknown.', '尚未读取原会话，暂时无法确认是否有报告。') : undefined)
    const planNode = delegation.planNodeId ? planNodes.get(delegation.planNodeId) : undefined
    const ticketState = goalPlanAttemptState(planNode, delegation.operationId)
    const original = { delegation, ...(issue ? { issue } : {}), ...(report ? { report } : {}),
      ...(ticketState === 'previous' ? { previousAttempt: true as const } : {}),
      ...(ticketState === 'done' || ticketState === 'cancelled' ? { closedTicket: ticketState } : {}),
      ...(observation?.attention ? { attention: observation.attention } : {}),
      ...(observation?.workflowReview ? { workflowReview: observation.workflowReview } : {}) }
    if (ticketState === 'changes') return { ...original, state: 'changes', next: goalText('Changes requested · Agent to revise', '已要求修改，等待执行人更新'), ...(report ? { replyMessageId: report.replyMessageId } : {}) }
    if (delegation.collection) {
      if (ticketState === 'unknown') return { ...original, state: 'unknown', next: goalText('Ticket state unconfirmed', '工单状态未确认'), replyMessageId: delegation.collection.replyMessageId }
      const accepted = goal.grounding?.acceptedAt != null && goal.grounding.submissionId === delegation.collection.groundingSubmissionId
      const review = observation?.workflowReview?.state
      const next = ticketState === 'review' && delegation.collection.workflowReviewIssue ? goalText('Collected · Manual review needed', '报告已收取，需人工审核')
        : review === 'confirmed' ? goalText('Collected · Awaiting independent verdict', '报告已收取，等待独立审核结论')
        : review === 'prepared' ? goalText('Collected · Reviewer input pending', '报告已收取，待发送审核请求') : review === 'unknown' ? goalText('Collected · Reviewer input unconfirmed', '报告已收取，尚未确认审核请求是否送达')
          : delegation.planNodeId ? goalText('Collected · Independent review needed', '报告已收取，需独立审核') : goalText('Collected · Awaiting your review', '报告已收取，请审核')
      return { ...original, state: accepted ? 'accepted' : 'collected', next: accepted ? goalText('Result accepted', '成果已验收') : next,
        replyMessageId: delegation.collection.replyMessageId }
    }
    if (report) return { ...original, state: 'report', next: delegation.planNodeId ? goalText('Report ready · Supervisor to collect', '报告已就绪，待负责人收取') : goalText('Report ready to collect', '报告可收取'), replyMessageId: report.replyMessageId }
    if (!delegation.linkedAt) return { ...original, state: 'unknown', next: goalText('Delegation observation unknown', '委派状态未确认') }
    const ownerReplies = (observation?.communication?.replies ?? []).filter(reply =>
      reply.envelope.sender.kind === 'agent-session' && reply.envelope.sender.agentSessionId === delegation.ownerAgentSessionId &&
      reply.envelope.senderSessionId === delegation.ownerAgentSessionId && reply.envelope.recipientSessionId === delegation.workerAgentSessionId &&
      (!delegation.runtimeIdentity || reply.envelope.senderRuntimeId === delegation.runtimeIdentity.ownerRuntimeId &&
        reply.envelope.recipientRuntimeId === delegation.runtimeIdentity.workerRuntimeId) &&
      reply.envelope.threadId === delegation.threadId)
    const replies = new Set(ownerReplies.filter(reply => reply.deliveryMode !== 'outbox' || reply.peerInbox !== undefined).map(reply => reply.envelope.replyTo))
    const preparedReplies = new Set(ownerReplies.filter(reply => reply.deliveryMode === 'outbox' && reply.peerInbox === undefined).map(reply => reply.envelope.replyTo))
    const questions = observation?.communication?.dispatch.originAwaits
      ? [...observation.communication.dispatch.events].reverse().filter(event => event.kind === 'question' || event.kind === 'escalation') : []
    const awaiting = questions.find(event => !replies.has(event.replyMessageId)) ?? questions[0]
    if (observation?.workerRun?.runId === delegation.workerRunId && observation.workerRun.state === 'exited')
      return !observation.communication || issue
        ? { ...original, state: 'unknown', next: goalText('Agent ended · Check report or continue', '执行人已退出，请核对报告或继续') }
        : { ...original, state: 'exited', next: goalText('No report · Continue the original Agent', '尚无报告，请恢复原执行人') }
    if (observation?.workerRun?.runId === delegation.workerRunId && observation.workerRun.state === 'interrupted')
      return { ...original, state: 'question', next: goalText('Interrupted · Continue the original Agent', '执行已中断，请恢复原执行人') }
    if (awaiting) {
      const answered = replies.has(awaiting.replyMessageId)
      if (!answered && preparedReplies.has(awaiting.replyMessageId)) return { ...original, state: 'question',
        next: goalText('Reply prepared · Delivery unconfirmed', '回复已准备好，尚未确认送达'), replyMessageId: awaiting.replyMessageId }
      return { ...original, state: answered && awaiting.kind === 'question' ? 'working' : 'question',
        next: answered ? awaiting.kind === 'question' ? goalText('Task owner replied · Awaiting worker', '任务负责人已回复，等待执行人处理') : goalText('Follow-up sent · Blocker needs verification', '已发送跟进消息，请核验阻碍是否解除')
          : awaiting.kind === 'question' ? goalText('Question needs a reply', '有问题待回复') : delegation.planNodeId ? goalText('Blocked · Supervisor to follow up', '任务受阻，待负责人跟进') : goalText('Blocked · Needs follow-up', '任务受阻，需跟进'), replyMessageId: awaiting.replyMessageId }
    }
    if (!observation?.communication || issue || !observation.workerRun || observation.workerRun.runId !== delegation.workerRunId)
      return { ...original, state: 'unknown', next: goalText('Delegation observation unknown', '委派状态未确认') }
    return { ...original, state: 'working', next: delegation.planNodeId ? goalText('Dispatched · Awaiting worker report', '任务已派发，等待执行人提交报告') : goalText('Working · No result report', '执行中，尚无成果报告') }
  })
}

/** Pending owner responsibilities precede general Goal proposal text. */
export function goalDelegationNextStep(goal: Parameters<typeof goalDelegationRows>[0]): string | null {
  return goalDelegationNextRow(goal)?.next ?? null
}

/** The same priority as the visible next step, keeping the row state for reading projections. */
export function goalDelegationNextRow(goal: Parameters<typeof goalDelegationRows>[0]): GoalDelegationRow | null {
  const rows = goalDelegationRows(goal).filter(row => !isHistoricalGoalDelegation(row))
  for (const state of ['report', 'question', 'exited', 'collected', 'changes', 'unknown', 'working'] as const) {
    const row = rows.find(item => item.state === state)
    if (row) return row
  }
  return null
}
