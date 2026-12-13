import type { AgentMuxGoalDiscussionReceipt } from '@agentmux/core/control'
import { parseGoalVerificationTarget, type GoalVerificationTarget } from '@agentmux/demand/discussion'

export type GoalVerificationReceipt = Exclude<AgentMuxGoalDiscussionReceipt, { route: 'supervisor' }>
export type GoalVerificationOptions = {
  verificationTarget?: GoalVerificationTarget
  onVerification?: (receipt: GoalVerificationReceipt) => void
}
export type RequestGoalVerification = (target?: GoalVerificationTarget) => Promise<GoalVerificationReceipt | undefined> | void

/** A retained human request, not a second source of delivery or plan facts. */
export type GoalDiscussionTaskMode = Exclude<import('@agentmux/demand').GoalDiscussionMode, 'open'>
export type GoalDiscussionRequest = {
  goalId: string
  mode: GoalDiscussionTaskMode
  requestId: string
  executorId?: string
  initialExecutorId?: string
  verificationTarget?: GoalVerificationTarget
  expectedCloseoutBasis?: string
}
export const goalDiscussionRequestKey = (goalId: string, mode: GoalDiscussionTaskMode): string => JSON.stringify([goalId, mode])

/** Keep unreadable references in their original persistence owner; never replace one with a new send. */
export function originalGoalDiscussionRequest(value: unknown, goalId: string, mode: GoalDiscussionTaskMode): GoalDiscussionRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The original discussion request is unconfirmed. Its saved reference and Agent are retained.')
  const request = value as GoalDiscussionRequest
  if (request.goalId !== goalId || request.mode !== mode || typeof request.requestId !== 'string' || !request.requestId.trim() ||
      mode === 'closeout' && (typeof request.expectedCloseoutBasis !== 'string' || !request.expectedCloseoutBasis.trim()) ||
      request.executorId !== undefined && (typeof request.executorId !== 'string' || !request.executorId.trim()) ||
      request.initialExecutorId !== undefined && (request.executorId !== undefined || typeof request.initialExecutorId !== 'string' || !request.initialExecutorId.trim()))
    throw new Error('The original discussion request identity is unconfirmed. Keep its saved reference and inspect the original discussion.')
  if (request.verificationTarget !== undefined) {
    if (mode !== 'grounding' || request.executorId !== undefined || request.initialExecutorId !== undefined) throw new Error('The original verification target is unconfirmed.')
    return { ...request, verificationTarget: parseGoalVerificationTarget(request.verificationTarget) }
  }
  return request
}
