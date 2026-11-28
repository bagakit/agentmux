import { isGoalDeliveryHash, parseDemandDelegationReportInput, type DemandDelegationReportInput } from '@agentmux/demand/delegations'
import { matchesGoalPlanReviewInput, parseGoalPlanReview, parseGoalPlanReviewInput, type GoalPlanOwner,
  type GoalPlanReview, type GoalPlanReviewInput } from '@agentmux/demand/goal-plan'
import type { DemandCriterion } from '@agentmux/demand/goals'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

type Reference = {
  expectedOwner: GoalPlanOwner
  goalId: string
  nodeId: string
  delegationOperationId: string
  deliveryHash: string
  operationId: string
}
export type GoalReviewRequest = Reference & {
  hostId?: string
  review?: Pick<GoalPlanReviewInput, 'verdict' | 'check' | 'note'>
}
export type GoalReviewReceipt = Reference & {
  reviewer: { runtimeId: string; agentSessionId: string; runId: string }
  outcome: string
  check: string
  criteria: DemandCriterion[]
  report: DemandDelegationReportInput
  authorRuntimeId: string
  review?: GoalPlanReview
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('Missing original review field.')
  return value
}

const keys = ['expectedOwner', 'goalId', 'nodeId', 'delegationOperationId', 'deliveryHash', 'operationId', 'review']
function reference(data: Record<string, unknown>): Reference {
  const owner = rpcRecord(data.expectedOwner, ['runtimeId', 'namespace'])
  if (!isGoalDeliveryHash(data.deliveryHash)) throw new Error('Supply the exact delivery hash from the original review request.')
  return { expectedOwner: { runtimeId: text(owner.runtimeId), namespace: text(owner.namespace) }, goalId: text(data.goalId),
    nodeId: text(data.nodeId), delegationOperationId: text(data.delegationOperationId),
    deliveryHash: data.deliveryHash, operationId: text(data.operationId) }
}

export function workflowVerdict(input: Reference, review: NonNullable<GoalReviewRequest['review']>): GoalPlanReviewInput {
  return parseGoalPlanReviewInput({ ...review, operationId: input.operationId + '-verdict', nodeId: input.nodeId,
    delegationOperationId: input.delegationOperationId, deliveryHash: input.deliveryHash })
}

export function parseGoalReviewRequest(value: unknown): GoalReviewRequest {
  try {
    const data = rpcRecord(value, [...keys, 'hostId'])
    const request: GoalReviewRequest = reference(data)
    if (data.hostId !== undefined) request.hostId = text(data.hostId)
    if (data.review !== undefined) {
      const raw = rpcRecord(data.review, ['verdict', 'check', 'note'])
      if (typeof raw.note !== 'string') throw new Error('Supply a review note.')
      const { verdict, check, note } = workflowVerdict(request, raw as NonNullable<GoalReviewRequest['review']>)
      if (!check.command.trim() || !check.result.trim() || !check.evidence.length)
        throw new Error('Record your actual command, result and evidence for this workflow review.')
      request.review = { verdict, check, note }
    }
    return request
  } catch (error) {
    throw new AgentMuxError(error instanceof Error ? error.message : String(error), 'INVALID_CONTROL_REQUEST')
  }
}

export function parseGoalReviewReceipt(value: unknown, request: GoalReviewRequest): GoalReviewReceipt {
  try {
    const p = rpcRecord(value, [...keys, 'reviewer', 'outcome', 'check', 'criteria', 'report', 'authorRuntimeId'])
    const ref = reference(p)
    if (ref.expectedOwner.runtimeId !== request.expectedOwner.runtimeId || ref.expectedOwner.namespace !== request.expectedOwner.namespace ||
        ref.goalId !== request.goalId || ref.nodeId !== request.nodeId || ref.delegationOperationId !== request.delegationOperationId ||
        ref.deliveryHash !== request.deliveryHash || ref.operationId !== request.operationId)
      throw new Error('Review target changed.')
    const r = rpcRecord(p.reviewer, ['runtimeId', 'agentSessionId', 'runId'])
    const reviewer = { runtimeId: text(r.runtimeId), agentSessionId: text(r.agentSessionId), runId: text(r.runId) }
    const authorRuntimeId = text(p.authorRuntimeId), report = parseDemandDelegationReportInput(p.report)
    if (authorRuntimeId === reviewer.runtimeId && report.authorAgentSessionId === reviewer.agentSessionId)
      throw new Error('The executor cannot review its own work.')
    if (!Array.isArray(p.criteria) || !p.criteria.length) throw new Error('Original criteria missing.')
    const criteria = p.criteria.map(value => {
      const criterion = rpcRecord(value, ['id', 'text'])
      return { id: text(criterion.id), text: text(criterion.text) }
    })
    const review = p.review === undefined ? undefined : parseGoalPlanReview(p.review)
    const scope = review?.completion?.record.scope
    if (review && (review.operationId !== ref.operationId + '-verdict' || review.nodeId !== ref.nodeId ||
        review.deliveryHash !== ref.deliveryHash || review.delegationOperationId !== ref.delegationOperationId ||
        review.reviewer.kind !== 'agent' || review.reviewer.id !== reviewer.agentSessionId || review.reviewer.runtimeId !== reviewer.runtimeId ||
        review.verdict === 'pass' && (scope?.runtimeId !== ref.expectedOwner.runtimeId || scope.namespace !== ref.expectedOwner.namespace || scope.goalId !== ref.goalId)) ||
        request.review && (!review || !matchesGoalPlanReviewInput(review, workflowVerdict(ref, request.review))))
      throw new Error('Review receipt mismatch.')
    return { ...ref, reviewer, outcome: text(p.outcome), check: text(p.check), criteria, authorRuntimeId, report, ...(review ? { review } : {}) }
  } catch {
    throw new AgentMuxError('The original delivery or verdict receipt is unconfirmed. Read the same review request without a verdict.', 'CONTROL_PROTOCOL_ERROR')
  }
}
