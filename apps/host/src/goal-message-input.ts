import { isDeepStrictEqual } from 'node:util'
import { agentPromptNotApplied, type AgentInputSelector, type AgentInputSubmissionReceipt,
  type AgentPromptSubmissionRecord, type GoalParticipationConfirm } from '@agentmux/core'
import { parseAgentInputSubmissionReceipt } from '@agentmux/core/agent-input-receipt'
import { originalInputDeliveryConfirmed } from '@agentmux/core/input-receipt-projection'

type OriginalMessage = Pick<GoalParticipationConfirm, 'operationId' | 'agentSessionId' | 'expectedRun'>
type InspectMessage = (selector: Extract<AgentInputSelector, { kind: 'message-control' }>) => Promise<AgentInputSubmissionReceipt | null | undefined>

export async function readGoalMessageInput(input: OriginalMessage, messageId: string, first: AgentPromptSubmissionRecord | null,
  inspect: InspectMessage): Promise<AgentPromptSubmissionRecord | null> {
  const { operationId, agentSessionId, expectedRun } = input
  const key = { kind: 'message' as const, agentSessionId, expectedRun, messageId }
  const claim = first?.admission
  if (first?.agentSessionId !== agentSessionId || first.run.runId !== expectedRun.runId || claim?.submissionId !== messageId ||
      !isDeepStrictEqual(claim.inputKey, key) || claim.intent?.run.runId !== expectedRun.runId) return null
  if (claim.acknowledged) return first
  if (!agentPromptNotApplied({ run: first.run, promptCompletionAdmission: claim,
    ...(first.terminalPromptSubmission ? { terminalPromptSubmission: first.terminalPromptSubmission } : {}) })) return null

  const receipt = await inspect({ kind: 'message-control', originalControlOperationId: operationId })
  if (!receipt || receipt.originalControlOperationId !== operationId || !isDeepStrictEqual(receipt.key, key) ||
      !originalInputDeliveryConfirmed(receipt)) return null
  const { admission: delivered, control } = parseAgentInputSubmissionReceipt(receipt)
  const attemptId = control.retry?.attemptId
  if (!attemptId || !isDeepStrictEqual(control.deliveryKey, { ...key, attemptId }) ||
      delivered?.admission?.intent?.run.runId !== expectedRun.runId) return null
  return delivered
}
