import { AgentMuxError, sessionSemanticResumeSourceRuns } from '@agentmux/core'
import { assertGoalSourceReport, formatGoalDelegationReportMessage, goalReportApplication, readGoalDelegationSource, readGoalReportApplication, sameGoalDelegationReport,
  type GoalDelegationAuthority, type GoalDelegationParamsMap, type GoalReportSubmissionResult } from '@agentmux/core/goal-delegation'
import type { AgentMuxRpcCallContext, DurableAgentMuxMessage } from '@agentmux/core'
import type { GoalDelegationCorePort } from './goal-delegation-owner.js'
import type { GoalRuntimePort } from './goal-runtime.js'

/** The worker's own inbox and outbox are sufficient. This path never reads or writes a Goal store. */
export async function submitGoalSourceReport(core: GoalDelegationCorePort, runtime: Pick<GoalRuntimePort, 'agentCreation'>, request: GoalDelegationParamsMap['goal.report'],
  source: DurableAgentMuxMessage, context: AgentMuxRpcCallContext, authority: GoalDelegationAuthority): Promise<GoalReportSubmissionResult> {
  if (authority.actor.kind !== 'agent' || !authority.hostId || !authority.runId || !request.sourceMessageId)
    throw new AgentMuxError('A source report requires its authenticated original worker and current Run.', 'CONTROL_PERMISSION_DENIED')
  const envelope = source.envelope, data = readGoalDelegationSource(source)
  const sourceRuns = envelope.recipientRunId === authority.runId ? [authority.runId] : await (async () => {
    const worker = await runtime.agentCreation(authority.hostId!, authority.actor.id)
    return worker.kind === 'agent' && worker.run.runId === authority.runId ? sessionSemanticResumeSourceRuns(worker) : []
  })()
  // A same-SID outbox at another Runtime is not this worker's received source.
  if (!source.provenance || authority.runtimeId !== envelope.recipientRuntimeId || source.transport?.state !== 'received' || source.deliveryMode === 'outbox' ||
      envelope.recipient.kind !== 'agent-session' || envelope.recipientSessionId !== authority.actor.id || envelope.recipient.agentSessionId !== authority.actor.id ||
      !sourceRuns.includes(envelope.recipientRunId!) ||
      envelope.sender.kind !== 'agent-session' || envelope.senderSessionId !== envelope.sender.agentSessionId ||
      envelope.senderRuntimeId !== source.provenance.source.runtimeId || envelope.recipientRuntimeId !== source.provenance.target.runtimeId ||
      envelope.messageId !== request.sourceMessageId || envelope.operationId !== data.delegationOperationId || envelope.replyTo !== null ||
      data.goalId !== request.goalId || data.delegationOperationId !== request.operationId || request.report.authorAgentSessionId !== authority.actor.id)
    throw new AgentMuxError('The original received source, worker, Run or Goal does not match this report. Original messages and healthy input remain available.', 'CONTROL_PERMISSION_DENIED')
  assertGoalSourceReport(data, request.report)
  const hostId = authority.hostId
  const retained = (await core.call(hostId, 'message.read', { hostId, operationId: request.report.operationId }, context)).message
  if (retained && !sameGoalDelegationReport(readGoalReportApplication(retained, data.goalId, data.delegationOperationId), request.report))
    throw new AgentMuxError('The original worker report is frozen. Read it before continuing.', 'CONTROL_REQUEST_CONFLICT')
  context.signal?.throwIfAborted(); await context.assertCurrent?.()
  const submission = await core.call(hostId, 'agent.send', { target: { kind: 'reply', sourceMessageId: envelope.messageId },
    operationId: request.report.operationId, messageId: request.report.replyMessageId,
    text: retained?.envelope.body ?? formatGoalDelegationReportMessage(data.goalId, data.delegationOperationId, request.report, data.ticketLink),
    application: retained?.envelope.application ?? goalReportApplication(data.goalId, data.delegationOperationId, request.report) }, context)
  const reply = submission.envelope
  if (reply.senderRuntimeId !== envelope.recipientRuntimeId || reply.recipientRuntimeId !== envelope.senderRuntimeId ||
      reply.senderSessionId !== envelope.recipientSessionId || !sourceRuns.includes(reply.senderRunId!) ||
      reply.recipientSessionId !== envelope.senderSessionId || reply.recipientRunId !== envelope.senderRunId ||
      reply.threadId !== envelope.threadId || !submission.provenance)
    throw new AgentMuxError('The original report submission receipt does not match its signed source. Inspect this same outbox operation; no Goal update was attested.', 'CONTROL_PROTOCOL_ERROR')
  return { kind: 'report-submission', goalId: data.goalId, delegationOperationId: data.delegationOperationId,
    sourceMessageId: envelope.messageId, submission }
}
