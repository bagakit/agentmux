import { parseGoalReviewRequest, parseGoalReviewReceipt, type GoalReviewRequest, type GoalReviewReceipt } from './goal-review-request.js'
export { workflowVerdict } from './goal-review-request.js'
import { deriveObjectId, isObjectId } from '@agentmux/identity'
import { parseGoalAgentReference } from './goal-agent-reference.js'
import { parseDemandPatrols, parseDemandPatrolReportInput, type DemandPatrol, type DemandPatrolReportInput, type DemandPatrolBinding } from '@agentmux/demand/goal-patrol'
import { parseGoalPatrolObservations, type GoalPatrolObservation } from './goal-patrol-observations.js'
import { type GoalDelegationMethod } from './goal-delegation-methods.js'
export { GOAL_DELEGATION_METHODS, isGoalDelegationMethod, type GoalDelegationMethod } from './goal-delegation-methods.js'
import { validateAgentPromptInputKey } from './agent-prompt-condition.js'
import { parseDemandDispatch, parseDemandDispatches, runBoundDemandDispatch, type DemandDispatch, type GoalStartObservation } from '@agentmux/demand/dispatch'
import { parseFileReadParams, type FileReadParams } from './public-rpc-files.js'
import { parseDemandDelegationIntent, parseDemandDelegations, parseDemandDelegationReportInput, parseDemandDelegationCollectionInput, parseGoalCloseoutContext, parseGoalPlanPredecessors, sameGoalPlanPredecessors, validateDemandDelegationReport } from '@agentmux/demand/delegations'
import { parseGoalResult } from '@agentmux/demand/goal-grounding'
import { parseAlignment, parseGoalDecisionRequests, parseGrounding, type GoalDecisionRequest } from '@agentmux/demand/goals'
import { GOAL_PLAN_UNKNOWN_REASONS, matchesGoalPlanReviewInput, parseGoalPlanAssignment, type GoalPlanAssignment, parseGoalPlan, parseGoalPlanReviewInput, parseGoalPlanRevisionInput, type GoalPlan, type GoalPlanReviewInput, type GoalPlanRevisionInput, type GoalPlanState } from '@agentmux/demand/goal-plan'
import { parseOwnerGoalPlanState } from './goal-plan-state.js'
import type { DemandDelegation, DemandDelegationIntent, DemandDelegationReportInput, DemandDelegationCollectionInput, GoalCloseoutContext } from '@agentmux/demand/delegations'
import type { DemandGrounding } from '@agentmux/demand/goals'
import { parseRpcNativeResult } from './rpc-native-codec.js'
import { validateAgentMuxMessageEnvelope } from './agent-message-envelope.js'
import type { AgentMuxRun } from './types.js'
import type { DurableAgentMuxMessage } from './agent-global-message-queue.js'
import type { DispatchObservation } from './agent-handoff.js'
import { AgentMuxError } from './errors.js'
import { parseAgentStopInspection, parseAgentStopReceipt, type AgentMuxAgentStopInspection } from './agent-stop-receipt.js'
import { parseGoalAddress, formatGoalTicketLink, type AmuxGoalAddress } from './sharing.js'
import { demandExecutionReferences, parseDemandProgressInput, parseDemandProgressUpdates, type DemandProgress, type DemandProgressInput } from '@agentmux/demand/responsibility'
import { parseGoalResponsibility, type GoalResponsibilityObservation } from './goal-responsibility.js'
import type { AgentMuxRpcCallContext } from './public-rpc-service.js'
import type { AgentMuxRpcResult } from './public-rpc.js'
import { goalReportApplication, readGoalDelegationSource, readGoalReportApplication, sameGoalDelegationReport } from './goal-delegation-source.js'
export { isGoalReportCandidate, formatGoalDelegationReportMessage, goalDelegationApplication, goalReportApplication, readGoalDelegationSource, readGoalReportApplication, sameGoalDelegationReport, assertGoalSourceReport } from './goal-delegation-source.js'
export type { GoalDelegationSourceData } from './goal-delegation-source.js'

type GoalPlanTarget = { goalId: string; expectedOwner?: Pick<import('./sharing.js').AmuxGoalAddress, 'runtimeId' | 'namespace'> }
export type GoalActivePlanQuery = { hostId?: string; goalId?: string; view: 'claimable' | 'manage'; expectedOwner?: import('@agentmux/demand/goal-plan').GoalPlanOwner }
export type GoalActivePlanResult = {
  owner: import('@agentmux/demand/goal-plan').GoalPlanOwner
  view: GoalActivePlanQuery['view']
  goals: (Omit<import('@agentmux/demand').GoalActivePlan, 'role' | 'nodes'> & {
    nodes: (Omit<import('@agentmux/demand').GoalActiveNode, 'claim'> & { claimToken?: string })[]
  })[]
}
export type GoalPlanDiscovery = { view: GoalActivePlanQuery['view']; configurationIssue?: { code: string; message: string }; sources: (
  { hostId: string; result: GoalActivePlanResult } | { hostId: string; issue: { code: string; message: string } }
)[] }

export function parseGoalDiscoveryQuery(value: unknown): Pick<GoalActivePlanQuery, 'view'> {
  const { view } = record(value, ['view'])
  if (view !== 'claimable' && view !== 'manage')
    throw new AgentMuxError('Choose claimable or managed active work.', 'INVALID_CONTROL_REQUEST')
  return { view }
}

export function parseGoalPlanDiscovery(value: unknown, input: unknown): GoalPlanDiscovery {
  const query = parseGoalDiscoveryQuery(input)
  const p = record(value, ['view', 'sources', 'configurationIssue'])
  const parseIssue = (value: unknown) => {
    const issue = record(value, ['code', 'message'])
    return { code: id(issue.code), message: id(issue.message) }
  }
  const invalid = (): never => { throw new AgentMuxError('Ticket discovery did not confirm each original source.', 'CONTROL_PROTOCOL_ERROR') }
  if (p.view !== query.view || !Array.isArray(p.sources) || !p.sources.length) return invalid()
  const seen = new Set<string>()
  const sources = p.sources.map(value => {
    const source = record(value, ['hostId', 'result', 'issue'])
    const hostId = id(source.hostId)
    if (seen.has(hostId) || (source.result === undefined) === (source.issue === undefined)) return invalid()
    seen.add(hostId)
    if (source.result !== undefined) return { hostId, result: parseGoalActivePlanResult(source.result, query) }
    return { hostId, issue: parseIssue(source.issue) }
  })
  if (!seen.has('local')) return invalid()
  return { ...query, sources, ...(p.configurationIssue === undefined ? {} : { configurationIssue: parseIssue(p.configurationIssue) }) }
}

type GoalPlanNodeWrite = GoalPlanTarget & { nodeId: string; operationId: string }
export type GoalCloseout = { goalId: string; attempt: string; agentSessionId: string; runId: string; operationId: string; inspect?: true }
type GoalCloseoutObservation = { observations?: GoalCloseoutContext; observationIssue?: string }
export type GoalCloseoutResult = GoalCloseout & (
  | { state: 'retained'; reason: 'handoff' | 'other-work' | 'draft' | 'pending' | 'unknown' }
  | ({ state: 'stopped'; receipt: import('./agent-stop-receipt.js').AgentMuxAgentStopReceipt } & GoalCloseoutObservation)
  | ({ state: 'observed'; stop: AgentMuxAgentStopInspection; error?: { code: string; message: string } } & GoalCloseoutObservation)
  | ({ state: 'unknown'; error: { code: string; message: string } } & GoalCloseoutObservation)
)

/** Goal owns business intent and reports; this port never owns a message queue. */
export type GoalDelegationParamsMap = {
  'goal.delegation.prepare': { goalId: string; intent: DemandDelegationIntent; materials?: FileReadParams[] }
  'goal.delegation.bind': { goalId: string; intent: DemandDelegationIntent }
  'goal.delegate': { goalId: string; intent: DemandDelegationIntent; materials?: FileReadParams[] }
  'goal.report': { goalId: string; operationId: string; sourceMessageId?: string; report: DemandDelegationReportInput }
  'goal.collect': { goalId: string; operationId: string; collection: DemandDelegationCollectionInput }
  'goal.closeout': GoalCloseout
  'goal.delegations': { goalId: string }
  'goal.progress': { goalId: string; progress: DemandProgressInput }
  'goal.patrol': { goalId: string; operationId: string; expectedSupervisor?: DemandPatrolBinding; assignAtUpdatedAt?: number }
  'goal.patrol.continue': { goalId: string; patrolOperationId: string; operationId: string; expectedRunId: string }
  'goal.patrol.report': { goalId: string; patrolOperationId: string; report: DemandPatrolReportInput }
  'goal.plan': GoalPlanTarget & { hostId?: string }
  'goal.plan.active': GoalActivePlanQuery
  'goal.plan.dispatch': GoalPlanNodeWrite & { expectedRevision: number; workflowLoopId: string; heldInput?: string }
  'goal.plan.assignment': GoalPlanNodeWrite & { expectedRevision: number; assignment: GoalPlanAssignment }
  'goal.plan.claim': GoalPlanNodeWrite & { hostId?: string; claimToken: string }
  'goal.plan.revise': GoalPlanTarget & { revision: GoalPlanRevisionInput }
  'goal.plan.review-request': GoalReviewRequest
  'goal.plan.review': { goalId: string; review: GoalPlanReviewInput }
}
export function goalDispatchSource(input: GoalDelegationParamsMap['goal.plan.dispatch']): string {
  return deriveObjectId('goal-workflow-dispatch', JSON.stringify([input.goalId, input.nodeId, input.expectedRevision, input.workflowLoopId, input.operationId,
    ...(input.heldInput === undefined ? [] : [input.heldInput])]))
}

type GoalReviewInputObservation = { state: 'prepared' | 'confirmed' | 'unknown'; reason: string }
export type GoalDelegationObservation = { operationId: string; communication?: DispatchObservation & { hostId: string }; workerRun?: Pick<AgentMuxRun, 'runId' | 'state'>; unknown?: string; recoverableReport?: DemandDelegationReportInput; attention?: GoalReviewInputObservation; workflowReview?: GoalReviewInputObservation }
type GoalDelegationState = {
  status: import('@agentmux/demand').DemandStatus
  supervisorSessionId: import('@agentmux/demand/relations').DemandAgentReference | null
  alignment?: import('@agentmux/demand').DemandAlignment
  /** The latest question only. An empty array explicitly clears a previous observation. */
  decisionRequests?: GoalDecisionRequest[]
}
/** `planState` is the Goal owner's derivation of `plan`; a reader keeps the owner's rules and checks only that it describes this plan and these delegations. */
export type GoalDelegationResult = { goalId: string; goalUpdatedAt: number; delegations: DemandDelegation[]; address?: AmuxGoalAddress; ticketLinks?: string[]; plan?: GoalPlan; planState?: GoalPlanState; planStateIssue?: string; passRecorded?: true; grounding?: DemandGrounding; resultScope?: import('@agentmux/demand/goal-grounding').GoalResultScope; diskDurability: 'confirmed'; observations?: GoalDelegationObservation[]; dispatches?: DemandDispatch[]; startObservations?: GoalStartObservation[]; progressUpdates?: DemandProgress[]; responsibility?: GoalResponsibilityObservation; patrols?: DemandPatrol[]; patrolObservations?: GoalPatrolObservation[]; goalState?: GoalDelegationState; notificationSettlement?: { messageId: string; operationId: string } & ({ state: 'confirmed' } | { state: 'unconfirmed'; issue: string }) }
/** The worker submits a message at its own Core; it does not attest an update to the owner Goal. */
export type GoalReportSubmissionResult = { kind: 'report-submission'; goalId: string; delegationOperationId: string;
  sourceMessageId: string; submission: AgentMuxRpcResult<'agent.send'> }
export type GoalReportResult = GoalDelegationResult | GoalReportSubmissionResult
export type GoalDelegationResultMap = { [M in GoalDelegationMethod]: M extends 'goal.plan.review-request' ? GoalReviewReceipt : M extends 'goal.plan.active' ? GoalActivePlanResult : M extends 'goal.report' ? GoalReportResult : M extends 'goal.closeout' ? GoalCloseoutResult : GoalDelegationResult }
/** Supplied after transport/Core caller admission, never from an editable business payload. */
export type GoalDelegationAuthority = { actor: { kind: 'agent' | 'user' | 'device'; id: string }; hostId?: string; runId?: string; runtimeId?: string
  /** Receiver-verified return aliases for the same signer and live owner instance. */
  verifiedHostIds?: readonly string[]
}
export interface GoalDelegationsOwner {
  /** Assemble the initial configured handles, independent of any remote connection. */
  preparePlanSources?(): Promise<string | undefined>
  call<M extends GoalDelegationMethod>(method: M, input: GoalDelegationParamsMap[M], context: AgentMuxRpcCallContext,
    authority: GoalDelegationAuthority): Promise<GoalDelegationResultMap[M]>
}
function record(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key)))
    throw new AgentMuxError('The original Goal delegation object is invalid.', 'INVALID_CONTROL_REQUEST')
  return value as Record<string, unknown>
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new AgentMuxError('An exact Goal delegation identity is required.', 'INVALID_CONTROL_REQUEST')
  return value
}
export function parseGoalDelegationParams<M extends GoalDelegationMethod>(method: M, value: unknown): GoalDelegationParamsMap[M] {
  if (method === 'goal.plan.review-request') return parseGoalReviewRequest(value) as GoalDelegationParamsMap[M]
  if (method === 'goal.closeout') {
    const p = record(value, ['goalId', 'attempt', 'agentSessionId', 'runId', 'operationId', 'inspect'])
    if (p.inspect !== undefined && p.inspect !== true) throw new AgentMuxError('Closeout inspect must be true when supplied.', 'INVALID_CONTROL_REQUEST')
    return { goalId: id(p.goalId), attempt: id(p.attempt), agentSessionId: id(p.agentSessionId), runId: id(p.runId), operationId: id(p.operationId),
      ...(p.inspect ? { inspect: true } : {}) } as GoalDelegationParamsMap[M]
  }
  if (method === 'goal.plan.active') {
    const p = record(value, ['goalId', 'view', 'expectedOwner', 'hostId'])
    const goalId = p.goalId === undefined ? undefined : id(p.goalId)
    const { view } = parseGoalDiscoveryQuery({ view: p.view })
    const owner = p.expectedOwner === undefined ? undefined : record(p.expectedOwner, ['runtimeId', 'namespace'])
    return { ...(p.hostId === undefined ? {} : { hostId: id(p.hostId) }), ...(goalId ? { goalId } : {}), view,
      ...(owner ? { expectedOwner: { runtimeId: id(owner.runtimeId), namespace: id(owner.namespace) } } : {}) } as GoalDelegationParamsMap[M]
  }
  if (method === 'goal.patrol' || method === 'goal.patrol.continue' || method === 'goal.patrol.report') {
    const p = record(value, method === 'goal.patrol' ? ['goalId', 'operationId', 'expectedSupervisor', 'assignAtUpdatedAt'] : method === 'goal.patrol.continue' ? ['goalId', 'patrolOperationId', 'operationId', 'expectedRunId'] : ['goalId', 'patrolOperationId', 'report'])
    const expected = p.expectedSupervisor === undefined ? undefined : record(p.expectedSupervisor, ['hostId', 'agentSessionId', 'runId'])
    const assignedAt = p.assignAtUpdatedAt
    if (assignedAt !== undefined && (!expected || typeof assignedAt !== 'number' || !Number.isSafeInteger(assignedAt) || assignedAt < 0))
      throw new AgentMuxError('Assignment needs the exact Goal version and Supervisor Host, Session and Run.', 'INVALID_CONTROL_REQUEST')
    return { goalId: id(p.goalId), ...(method === 'goal.patrol.report' ? { patrolOperationId: id(p.patrolOperationId), report: parseDemandPatrolReportInput(p.report) }
      : { operationId: id(p.operationId), ...(method === 'goal.patrol.continue' ? { patrolOperationId: id(p.patrolOperationId), expectedRunId: id(p.expectedRunId) } : {}),
        ...(expected ? { expectedSupervisor: { hostId: id(expected.hostId), agentSessionId: id(expected.agentSessionId), runId: id(expected.runId) } } : {}),
        ...(assignedAt === undefined ? {} : { assignAtUpdatedAt: assignedAt }) }) } as GoalDelegationParamsMap[M]
  }
  if (method === 'goal.plan' || method === 'goal.plan.assignment' || method === 'goal.plan.claim' || method === 'goal.plan.revise' || method === 'goal.plan.dispatch') {
    const keys = ['goalId', 'expectedOwner']
    if (method === 'goal.plan' || method === 'goal.plan.claim') keys.push('hostId')
    if (method === 'goal.plan.dispatch') keys.push('expectedRevision', 'workflowLoopId', 'heldInput')
    if (method === 'goal.plan.assignment' || method === 'goal.plan.claim' || method === 'goal.plan.dispatch') keys.push('nodeId', 'operationId')
    if (method === 'goal.plan.revise') keys.push('revision')
    if (method === 'goal.plan.assignment') keys.push('expectedRevision', 'assignment')
    if (method === 'goal.plan.claim') keys.push('claimToken')
    const p = record(value, keys)
    const target: GoalDelegationParamsMap['goal.plan'] = { goalId: id(p.goalId) }
    if (p.hostId !== undefined) {
      target.hostId = id(p.hostId)
      if (target.hostId !== 'local' && !p.expectedOwner)
        throw new AgentMuxError('Use the original Runtime and namespace from goal plan discover for this remote Ticket.', 'INVALID_CONTROL_REQUEST')
    }
    if (p.expectedOwner !== undefined) {
      const owner = record(p.expectedOwner, ['runtimeId', 'namespace'])
      target.expectedOwner = { runtimeId: id(owner.runtimeId), namespace: id(owner.namespace) }
    }
    if (method === 'goal.plan') return target as GoalDelegationParamsMap[M]
    if (method === 'goal.plan.revise') {
      try {
        return { ...target, revision: parseGoalPlanRevisionInput(p.revision) } as GoalDelegationParamsMap[M]
      } catch (error) {
        throw new AgentMuxError(error instanceof Error ? error.message : String(error), 'INVALID_CONTROL_REQUEST')
      }
    }
    const node = { ...target, nodeId: id(p.nodeId), operationId: id(p.operationId) }
    if (method === 'goal.plan.claim') return { ...node, claimToken: id(p.claimToken) } as GoalDelegationParamsMap[M]
    if (typeof p.expectedRevision !== 'number' || !Number.isSafeInteger(p.expectedRevision) || p.expectedRevision < 1)
      throw new AgentMuxError('Read the original saved plan and supply its positive revision.', 'INVALID_CONTROL_REQUEST')
    if (method === 'goal.plan.dispatch') return { ...node, expectedRevision: p.expectedRevision, workflowLoopId: id(p.workflowLoopId),
      ...(p.heldInput === undefined ? {} : { heldInput: id(p.heldInput) }) } as GoalDelegationParamsMap[M]
    try {
      return { ...node, expectedRevision: p.expectedRevision, assignment: parseGoalPlanAssignment(p.assignment) } as GoalDelegationParamsMap[M]
    } catch (error) {
      throw new AgentMuxError(error instanceof Error ? error.message : String(error), 'INVALID_CONTROL_REQUEST')
    }
  }
  if (method === 'goal.plan.review') {
    const p = record(value, ['goalId', 'review'])
    try {
      return { goalId: id(p.goalId), review: parseGoalPlanReviewInput(p.review) } as GoalDelegationParamsMap[M]
    } catch (error) {
      if (error instanceof AgentMuxError) throw error
      throw new AgentMuxError(error instanceof Error ? error.message : String(error), 'INVALID_CONTROL_REQUEST')
    }
  }
  const prepares = method === 'goal.delegation.prepare' || method === 'goal.delegate' || method === 'goal.delegation.bind'
  const p = record(value, prepares ? method === 'goal.delegation.bind' ? ['goalId', 'intent'] : ['goalId', 'intent', 'materials'] : method === 'goal.report' ? ['goalId', 'operationId', 'sourceMessageId', 'report'] : method === 'goal.collect' ? ['goalId', 'operationId', 'collection'] : method === 'goal.progress' ? ['goalId', 'progress'] : ['goalId'])
  return { goalId: id(p.goalId), ...(prepares ? { intent: parseDemandDelegationIntent(p.intent),
    ...(p.materials === undefined ? {} : { materials: Array.isArray(p.materials) ? p.materials.map(parseFileReadParams) : (() => { throw new AgentMuxError('Original materials must be exact File requests.', 'INVALID_CONTROL_REQUEST') })() }) }
    : method === 'goal.progress' ? { progress: parseDemandProgressInput(p.progress) }
    : method === 'goal.report' ? { operationId: id(p.operationId), report: parseDemandDelegationReportInput(p.report), ...(p.sourceMessageId === undefined ? {} : { sourceMessageId: id(p.sourceMessageId) }) }
    : method === 'goal.collect' ? { operationId: id(p.operationId), collection: parseDemandDelegationCollectionInput(p.collection) } : {}) } as GoalDelegationParamsMap[M]
}
export function parseGoalDelegationRpcResult<M extends GoalDelegationMethod>(method: M, value: unknown, input: GoalDelegationParamsMap[M]): GoalDelegationResultMap[M] {
  if (method === 'goal.plan.review-request') return parseGoalReviewReceipt(value, input as GoalReviewRequest) as GoalDelegationResultMap[M]
  if (method === 'goal.closeout') {
    const request = input as GoalCloseout
    const p = record(value, [...Object.keys(request), 'state', 'reason', 'receipt', 'observations', 'observationIssue', 'stop', 'error'])
    const invalid = () => { throw new AgentMuxError('The original worker closeout result is unconfirmed.', 'CONTROL_PROTOCOL_ERROR') }
    if (Object.entries(request).some(([key, expected]) => p[key] !== expected)) return invalid()
    if (p.state === 'retained' && !request.inspect && p.receipt === undefined && p.stop === undefined && p.observations === undefined && p.observationIssue === undefined && p.error === undefined &&
        ['handoff', 'other-work', 'draft', 'pending', 'unknown'].includes(String(p.reason)))
      return { ...request, state: p.state, reason: p.reason } as GoalDelegationResultMap[M]
    let observation: GoalCloseoutObservation = {}
    try {
      if (p.observations !== undefined) observation = { observations: parseGoalCloseoutContext(p.observations) }
      if (p.observationIssue !== undefined) {
        if (typeof p.observationIssue !== 'string' || !p.observationIssue.trim()) return invalid()
        observation.observationIssue = p.observationIssue
      }
    } catch { return invalid() }
    const error = p.error === undefined ? undefined : record(p.error, ['code', 'message'])
    if (error && (typeof error.code !== 'string' || typeof error.message !== 'string')) return invalid()
    if (p.state === 'observed' && p.receipt === undefined && p.reason === undefined) {
      const stop = parseAgentStopInspection(p.stop, { agentSessionId: request.agentSessionId, expectedRun: { runId: request.runId }, operationId: request.operationId })
      return { ...request, state: p.state, ...observation, stop, ...(error ? { error } : {}) } as GoalDelegationResultMap[M]
    }
    if (p.state === 'unknown' && error && p.stop === undefined && p.receipt === undefined && p.reason === undefined)
      return { ...request, state: p.state, ...observation, error } as GoalDelegationResultMap[M]
    if (p.state !== 'stopped' || request.inspect || p.reason !== undefined || p.stop !== undefined || error) return invalid()
    const receipt = parseAgentStopReceipt(p.receipt, observation.observationIssue ? { agentSessionId: request.agentSessionId } : request)
    if (receipt.expectedRun.runId !== request.runId || observation.observations && receipt.operationId !== request.operationId) return invalid()
    return { ...request, state: p.state, receipt, ...observation } as GoalDelegationResultMap[M]
  }
  if (method === 'goal.plan.active') return parseGoalActivePlanResult(value, input as GoalActivePlanQuery) as GoalDelegationResultMap[M]
  const request = input as GoalDelegationParamsMap['goal.report']
  if (method === 'goal.report' && value && typeof value === 'object' && Reflect.get(value, 'kind') === 'report-submission') {
    const p = record(value, ['kind', 'goalId', 'delegationOperationId', 'sourceMessageId', 'submission'])
    if (request.sourceMessageId === undefined || p.goalId !== request.goalId || p.delegationOperationId !== request.operationId || p.sourceMessageId !== request.sourceMessageId)
      throw new AgentMuxError('The report submission belongs to another original source.', 'CONTROL_PROTOCOL_ERROR')
    // Goal requests carry structured data. The underlying send still binds the
    // frozen envelope bytes, including a previously persisted display format.
    const envelope = validateAgentMuxMessageEnvelope(p.submission && typeof p.submission === 'object' ? Reflect.get(p.submission, 'envelope') : undefined)
    const submission = parseRpcNativeResult('agent.send', p.submission, { target: { kind: 'reply', sourceMessageId: request.sourceMessageId },
      operationId: request.report.operationId, messageId: request.report.replyMessageId, text: envelope.body }) as unknown as AgentMuxRpcResult<'agent.send'>
    if (!submission.provenance || submission.transport?.state !== 'outbox' ||
        envelope.sender.kind !== 'agent-session' || envelope.senderSessionId !== request.report.authorAgentSessionId ||
        !sameGoalDelegationReport(readGoalReportApplication(submission, request.goalId, request.operationId), request.report))
      throw new AgentMuxError('The original message receipt differs from this worker report. No Goal update was attested.', 'CONTROL_PROTOCOL_ERROR')
    return { kind: 'report-submission', goalId: request.goalId, delegationOperationId: request.operationId,
      sourceMessageId: request.sourceMessageId, submission } as GoalDelegationResultMap[M]
  }
  const result = parseGoalDelegationResult(value, input as { goalId: string })
  if (method === 'goal.plan.dispatch') {
    const dispatch = input as GoalDelegationParamsMap['goal.plan.dispatch']
    const saved = result.delegations.find(entry => entry.operationId === dispatch.operationId)
    if (!saved?.linkedAt || saved.planNodeId !== dispatch.nodeId || saved.workflowLoopId !== dispatch.workflowLoopId ||
        saved.sourceMessageId !== goalDispatchSource(dispatch))
      throw new AgentMuxError('The original Ticket dispatch is unconfirmed. Inspect this operation before continuing.', 'CONTROL_PROTOCOL_ERROR')
  }
  if (result.notificationSettlement) {
    const collection = method === 'goal.collect' ? (input as GoalDelegationParamsMap['goal.collect']).collection : undefined
    if (!collection || result.notificationSettlement.operationId !== collection.operationId || result.notificationSettlement.messageId !== collection.replyMessageId)
      throw new AgentMuxError('The notification settlement differs from the original collection.', 'CONTROL_PROTOCOL_ERROR')
  }
  if (method === 'goal.report' && request.sourceMessageId !== undefined) {
    const saved = result.delegations.find(entry => entry.operationId === request.operationId)
    if (!saved?.report || saved.sourceMessageId !== request.sourceMessageId ||
        !sameGoalDelegationReport(saved.report, request.report))
      throw new AgentMuxError('The saved report does not confirm this original delegation and source message.', 'CONTROL_PROTOCOL_ERROR')
  }
  if (result.passRecorded) {
    const review = method === 'goal.plan.review' ? (input as GoalDelegationParamsMap['goal.plan.review']).review : undefined
    const saved = review && result.plan?.reviews.find(entry => entry.operationId === review.operationId)
    if (!review || !saved?.completion || saved.completion.record.scope.goalId !== result.goalId ||
        !matchesGoalPlanReviewInput(saved, review)) delete result.passRecorded
  }
  if ('expectedOwner' in input && input.expectedOwner &&
      (result.address?.runtimeId !== input.expectedOwner.runtimeId || result.address.namespace !== input.expectedOwner.namespace))
    throw new AgentMuxError('The saved plan belongs to another Goal owner. Read it at the original Runtime and store.', 'CONTROL_PROTOCOL_ERROR')
  if (method === 'goal.plan.revise') {
    const { revision } = input as GoalDelegationParamsMap['goal.plan.revise']
    if (revision.retire) {
      const saved = result.plan?.history[revision.expectedRevision]
      const cancelled = new Set(result.plan?.nodes.filter(node => node.cancelled).map(node => node.id))
      if (saved?.operationId !== revision.operationId || saved.retiredFor?.submissionId !== revision.retire.submissionId ||
          saved.retiredFor.workRound !== revision.retire.workRound ||
          JSON.stringify(saved.changedNodes) !== JSON.stringify(revision.retire.nodeIds) ||
          JSON.stringify(saved.explanation) !== JSON.stringify(parseGoalPlanRevisionInput(revision).explanation) ||
          revision.retire.nodeIds.some(id => !cancelled.has(id)))
        throw new AgentMuxError('Read the original scope decision and retired Tickets before continuing.', 'CONTROL_PROTOCOL_ERROR')
    }
    if (revision.recheck) {
      const expected = parseGoalPlanRevisionInput(revision)
      const saved = result.plan?.history[revision.expectedRevision]
      if (saved?.operationId !== revision.operationId || !saved.recheck ||
          JSON.stringify(saved.recheck.target) !== JSON.stringify(expected.recheck) ||
          JSON.stringify(saved.explanation) !== JSON.stringify(expected.explanation))
        throw new AgentMuxError('Read the original Ticket recheck receipt at this Goal owner before continuing.', 'CONTROL_PROTOCOL_ERROR')
    }
    if (revision.appendNodes) {
      const saved = result.plan?.history.find(entry => entry.operationId === revision.operationId)
      const issuedDrafts = new Set(saved?.createdTickets?.flatMap(proof => proof.record.kind === 'issued' ? [proof.record.draftId] : []))
      if (issuedDrafts.size !== revision.appendNodes.length || revision.appendNodes.some(node => !issuedDrafts.has(node.id)))
        throw new AgentMuxError('The saved plan did not confirm the original Ticket append. Read its plan history.', 'CONTROL_PROTOCOL_ERROR')
    }
  }
  if (method === 'goal.plan.assignment' || method === 'goal.plan.claim') {
    const { plan } = result
    const write = input as GoalDelegationParamsMap['goal.plan.assignment' | 'goal.plan.claim']
    const requested = 'assignment' in write ? write.assignment : { kind: 'claim' as const }
    const saved = 'claimToken' in write ? plan?.history.find(item => item.operationId === write.operationId && item.claim?.token === write.claimToken)
      : plan?.history[write.expectedRevision]
    const action = saved?.change?.assignment
    if (!plan || !saved || saved.operationId !== write.operationId || saved.change?.nodeId !== write.nodeId ||
        action?.kind !== requested.kind || (action.kind === 'assign' && requested.kind === 'assign' &&
          (action.executor.hostId !== requested.executor.hostId || action.executor.agentSessionId !== requested.executor.agentSessionId)) ||
        (action.kind === 'claim' && (saved.author.kind !== 'agent' || !saved.author.hostId || !saved.author.runtimeId)))
      throw new AgentMuxError('The saved plan did not confirm this original node operation. Read its plan history.', 'CONTROL_PROTOCOL_ERROR')
    if (saved.revision === plan.revision) {
      const node = plan.nodes.find(node => node.id === write.nodeId)
      const executor = action.kind === 'claim' ? { hostId: saved.author.hostId, agentSessionId: saved.author.id }
        : action.kind === 'assign' ? action.executor : null
      if (!node || Boolean(node.claimOpen) !== (action.kind === 'open') ||
          (executor ? node.executor?.hostId !== executor.hostId || node.executor?.agentSessionId !== executor.agentSessionId : node.executor !== null))
        throw new AgentMuxError('The saved node differs from its original assignment receipt. Read the current plan.', 'CONTROL_PROTOCOL_ERROR')
    }
  }
  return result as GoalDelegationResultMap[M]
}
function parseGoalActivePlanResult(value: unknown, input: GoalActivePlanQuery): GoalActivePlanResult {
  const invalid = () => { throw new AgentMuxError('The active Goal receipt did not confirm the exact requested scope and nodes.', 'CONTROL_PROTOCOL_ERROR') }
  const p = record(value, ['owner', 'view', 'goals']), coordinates = record(p.owner, ['runtimeId', 'namespace'])
  const owner = { runtimeId: id(coordinates.runtimeId), namespace: id(coordinates.namespace) }
  if (p.view !== input.view || input.expectedOwner && (owner.runtimeId !== input.expectedOwner.runtimeId || owner.namespace !== input.expectedOwner.namespace) ||
      !Array.isArray(p.goals)) return invalid()
  const goalIds = new Set<string>()
  const goals = p.goals.map((value): GoalActivePlanResult['goals'][number] => {
    const summary = record(value, ['goalId', 'goalUpdatedAt', 'title', 'projectId', 'projectName', 'done', 'total', 'resultState', 'nodes'])
    const { done, total, resultState } = summary
    if (typeof done !== 'number' || typeof total !== 'number' || !Number.isSafeInteger(done) || !Number.isSafeInteger(total) ||
        done < 0 || done > total || !Array.isArray(summary.nodes) || summary.nodes.length > total - done ||
        (resultState === undefined ? !summary.nodes.length : input.view !== 'manage' || done !== total)) return invalid()
    if (resultState !== undefined &&
          (resultState !== 'verify-scope' && resultState !== 'awaiting-acceptance' && resultState !== 'awaiting-report' && resultState !== 'awaiting-decision' && resultState !== 'awaiting-evidence' &&
            resultState !== 'mote-verifying' && resultState !== 'handoff-unconfirmed')) return invalid()
    const goalId = id(summary.goalId), goalUpdatedAt = summary.goalUpdatedAt
    if (goalIds.has(goalId) || input.goalId !== undefined && goalId !== input.goalId ||
        typeof goalUpdatedAt !== 'number' || !Number.isSafeInteger(goalUpdatedAt) || goalUpdatedAt < 1) return invalid()
    goalIds.add(goalId)
    const nodeIds = new Set<string>()
    const nodes = summary.nodes.map(value => {
      const node = record(value, ['nodeId', 'title', 'state', 'attemptOperationId', 'unknown', 'predecessors', 'claimToken', 'executor', 'next'])
      const executor = node.executor === undefined ? undefined : record(node.executor, ['hostId', 'agentSessionId'])
      const next = node.next as import('@agentmux/demand').GoalActiveNode['next']
      const nodeId = id(node.nodeId)
      if (nodeIds.has(nodeId) || !['ready', 'working', 'review', 'changes', 'unknown'].includes(String(node.state)) ||
          !['review-scope', 'claim', 'assign', 'dispatch', 'collect', 'inspect-review', 'review', 'rework', 'observe', 'wait', 'reconcile'].includes(next) ||
          (input.view === 'claimable' && (next !== 'claim' || executor !== undefined)) ||
          (input.view === 'claimable' ? node.state !== 'ready' || !isObjectId(node.claimToken) : node.claimToken !== undefined) ||
          !Array.isArray(node.unknown) || node.unknown.some(reason => !GOAL_PLAN_UNKNOWN_REASONS.includes(reason)) ||
          typeof node.title !== 'string' || !node.title.trim())
        return invalid()
      nodeIds.add(nodeId)
      return {
        nodeId, next, ...(executor ? { executor: { hostId: id(executor.hostId), agentSessionId: id(executor.agentSessionId) } } : {}),
        title: node.title, state: node.state as import('@agentmux/demand').GoalActiveNode['state'], unknown: node.unknown as import('@agentmux/demand').GoalActiveNode['unknown'],
        predecessors: node.predecessors === null ? null : parseGoalPlanPredecessors(node.predecessors),
        ...(node.attemptOperationId === undefined ? {} : { attemptOperationId: id(node.attemptOperationId) }),
        ...(typeof node.claimToken === 'string' ? { claimToken: node.claimToken } : {})
      }
    })
    return { goalId, goalUpdatedAt, title: id(summary.title), done, total, nodes,
      projectId: summary.projectId === null ? null : id(summary.projectId), projectName: summary.projectName === null ? null : id(summary.projectName),
      ...(resultState ? { resultState } : {}) }
  })
  return { owner, view: input.view, goals }
}

export function parseGoalDelegationResult(value: unknown, input: { goalId: string }): GoalDelegationResult {
  const p = record(value, ['goalId', 'goalUpdatedAt', 'delegations', 'address', 'ticketLinks', 'plan', 'planState', 'planStateIssue', 'passRecorded', 'grounding', 'resultScope', 'diskDurability', 'observations', 'dispatches', 'startObservations', 'progressUpdates', 'responsibility', 'patrols', 'patrolObservations', 'goalState', 'notificationSettlement'])
  if (p.goalId !== input.goalId || p.diskDurability !== 'confirmed' || typeof p.goalUpdatedAt !== 'number' || !Number.isSafeInteger(p.goalUpdatedAt) || p.goalUpdatedAt <= 0) throw new AgentMuxError('The Goal delegation read belongs to another object or is unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
  const goalState = p.goalState === undefined ? undefined : (() => {
    const state = record(p.goalState, ['status', 'supervisorSessionId', 'alignment', 'decisionRequests'])
    if (!['backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'].includes(String(state.status))) throw new AgentMuxError('Invalid original Goal business state.', 'CONTROL_PROTOCOL_ERROR')
    let decisionRequests: GoalDecisionRequest[] | undefined
    if (state.decisionRequests !== undefined) {
      if (!Array.isArray(state.decisionRequests) || state.decisionRequests.length > 1)
        throw new AgentMuxError('The Goal summary can include only its latest question.', 'CONTROL_PROTOCOL_ERROR')
      try { decisionRequests = parseGoalDecisionRequests(state.decisionRequests) }
      catch (error) {
        throw new AgentMuxError(error instanceof Error ? error.message : 'Invalid Goal decision summary.', 'CONTROL_PROTOCOL_ERROR')
      }
    }
    return { status: state.status as GoalDelegationState['status'],
      supervisorSessionId: state.supervisorSessionId === null ? null : parseGoalAgentReference(state.supervisorSessionId, 'CONTROL_PROTOCOL_ERROR'),
      ...(state.alignment === undefined ? {} : { alignment: parseAlignment(state.alignment) }),
      ...(decisionRequests === undefined ? {} : { decisionRequests }) }
  })()
  const patrols = p.patrols === undefined ? undefined : parseDemandPatrols(p.patrols)
  const patrolObservations = p.patrolObservations === undefined ? undefined : parseGoalPatrolObservations(p.patrolObservations, (patrols ?? []).map(p => p.operationId))
  const delegations = parseDemandDelegations(p.delegations)
  const plan = p.plan === undefined ? undefined : (() => { try { return parseGoalPlan(p.plan, { goalId: input.goalId, delegations }) } catch (error) { throw new AgentMuxError(error instanceof Error ? error.message : String(error), 'CONTROL_PROTOCOL_ERROR') } })()
  let address: AmuxGoalAddress | undefined, ticketLinks: string[] | undefined
  if (p.address !== undefined || p.ticketLinks !== undefined) {
    try {
      const parsed = parseGoalAddress(p.address, input.goalId)
      if (!plan || !Array.isArray(p.ticketLinks) || p.ticketLinks.length !== plan.nodes.length ||
          p.ticketLinks.some((link, index) => link !== formatGoalTicketLink(input.goalId, parsed, plan.nodes[index]!.id)))
        throw new Error('Ticket links do not match their original Goal and node identity.')
      address = parsed
      ticketLinks = p.ticketLinks as string[]
    } catch (error) {
      throw new AgentMuxError(error instanceof Error ? error.message : String(error), 'CONTROL_PROTOCOL_ERROR')
    }
  }
  const planStateRead = parseOwnerGoalPlanState(p.planState, plan, delegations, p.planStateIssue)
  const dispatches = p.dispatches === undefined ? undefined : parseDemandDispatches(p.dispatches, id(p.goalId))
  const startObservations = p.startObservations === undefined ? undefined : parseGoalStartObservations(p.startObservations, dispatches ?? [], p.grounding)
  const progressUpdates = p.progressUpdates === undefined ? undefined : parseDemandProgressUpdates(p.progressUpdates)
  const responsibility = p.responsibility === undefined ? undefined : parseGoalResponsibility(p.responsibility, demandExecutionReferences({ ...(dispatches ? { dispatches } : {}), delegations }))
  const observations = p.observations === undefined ? undefined : (() => {
    if (!Array.isArray(p.observations)) throw new AgentMuxError('Delegation observations must refer to original intents.', 'CONTROL_PROTOCOL_ERROR')
    const seen = new Set<string>()
    return p.observations.map(value => {
      const item = record(value, ['operationId', 'communication', 'workerRun', 'unknown', 'recoverableReport', 'attention', 'workflowReview'])
      const operationId = id(item.operationId), delegation = delegations.find(d => d.operationId === operationId)
      if (!delegation || seen.has(operationId)) throw new AgentMuxError('An observation refers to another or duplicate delegation.', 'CONTROL_PROTOCOL_ERROR')
      seen.add(operationId)
      let workerRun: GoalDelegationObservation['workerRun']
      if (item.workerRun !== undefined) {
        const run = record(item.workerRun, ['runId', 'state'])
        if (run.runId !== delegation.workerRunId || !['running', 'exited', 'interrupted'].includes(String(run.state))) throw new AgentMuxError('Worker observation is not the original Run.', 'CONTROL_PROTOCOL_ERROR')
        workerRun = { runId: run.runId as string, state: run.state as AgentMuxRun['state'] }
      }
      const communication = item.communication === undefined ? undefined : parseRpcNativeResult('message.dispatch.read', item.communication,
        { sourceMessageId: delegation.sourceMessageId, hostId: delegation.hostId }) as unknown as DispatchObservation & { hostId: string }
      if (communication) assertGoalDelegationSource(delegation, communication.source, input.goalId)
      const recoverableReport = item.recoverableReport === undefined ? undefined : parseDemandDelegationReportInput(item.recoverableReport)
      if (recoverableReport) {
        const reply = communication?.replies.find(message => message.envelope.messageId === recoverableReport.replyMessageId)
        if (!communication || !reply ||
          !sameGoalDelegationReport(readGoalDelegationWireReport(input.goalId, delegation, reply, communication.source), recoverableReport))
          throw new AgentMuxError('Recovered report differs from its actual original worker reply.', 'CONTROL_PROTOCOL_ERROR')
      }
      const attention = item.attention === undefined ? undefined : (() => {
        const a = record(item.attention, ['state', 'reason'])
        if (!delegation.attention || !['prepared', 'confirmed', 'unknown'].includes(String(a.state)))
          throw new AgentMuxError('Attention observation lacks its original reminder reference.', 'CONTROL_PROTOCOL_ERROR')
        return { state: a.state as 'prepared' | 'confirmed' | 'unknown', reason: id(a.reason) }
      })()
      const workflowReview = item.workflowReview === undefined ? undefined : (() => {
        const review = record(item.workflowReview, ['state', 'reason'])
        if (!delegation.collection?.workflowReview || !['prepared', 'confirmed', 'unknown'].includes(String(review.state)))
          throw new AgentMuxError('Workflow review observation lacks its original collected delivery reference.', 'CONTROL_PROTOCOL_ERROR')
        return { state: review.state as GoalReviewInputObservation['state'], reason: id(review.reason) }
      })()
      return { operationId, ...(attention ? { attention } : {}), ...(workflowReview ? { workflowReview } : {}), ...(recoverableReport ? { recoverableReport } : {}), ...(communication ? { communication } : {}), ...(workerRun ? { workerRun } : {}),
        ...(item.unknown === undefined ? {} : { unknown: id(item.unknown) }) }
    })
  })()
  const notificationSettlement: GoalDelegationResult['notificationSettlement'] = p.notificationSettlement === undefined ? undefined : (() => {
    const result = record(p.notificationSettlement, ['operationId', 'messageId', 'state', 'issue'])
    const operationId = id(result.operationId), messageId = id(result.messageId)
    if (delegations.some(entry => entry.collection?.operationId === operationId && entry.collection.replyMessageId === messageId)) {
      if (result.state === 'confirmed' && result.issue === undefined) return { operationId, messageId, state: 'confirmed' }
      if (result.state === 'unconfirmed') return { operationId, messageId, state: 'unconfirmed', issue: id(result.issue) }
    }
    throw new AgentMuxError('The notification settlement lacks its original Goal collection.', 'CONTROL_PROTOCOL_ERROR')
  })()
  return { goalId: input.goalId, goalUpdatedAt: p.goalUpdatedAt as number, delegations, ...(address && ticketLinks ? { address, ticketLinks } : {}), ...(plan ? { plan } : {}), ...planStateRead, diskDurability: 'confirmed',
    ...(notificationSettlement ? { notificationSettlement } : {}),
    ...(p.passRecorded === true ? { passRecorded: true } : {}),
    ...(dispatches ? { dispatches } : {}), ...(startObservations ? { startObservations } : {}),
    ...(goalState ? { goalState } : {}), ...(patrols ? { patrols } : {}), ...(patrolObservations ? { patrolObservations } : {}),
    ...(progressUpdates ? { progressUpdates } : {}), ...(responsibility ? { responsibility } : {}),
    ...parseGoalResult(p.grounding, p.resultScope), ...(observations === undefined ? {} : { observations }) }
}

export function assertGoalDelegationSource(saved: DemandDelegationIntent & Partial<Pick<DemandDelegation, 'capturedCriteria' | 'runtimeIdentity' | 'predecessors'>>, message: DurableAgentMuxMessage, goalId?: string): void {
  const envelope = message.envelope
  if (envelope.operationId !== saved.operationId || envelope.messageId !== saved.sourceMessageId ||
    envelope.sender.kind !== 'agent-session' || envelope.sender.agentSessionId !== saved.ownerAgentSessionId || envelope.senderSessionId !== saved.ownerAgentSessionId || envelope.senderRunId !== saved.ownerRunId ||
    envelope.recipient.kind !== 'agent-session' || envelope.recipient.agentSessionId !== saved.workerAgentSessionId || envelope.recipientSessionId !== saved.workerAgentSessionId || envelope.recipientRunId !== saved.workerRunId ||
    envelope.threadId !== saved.threadId || envelope.replyTo !== null || envelope.body !== saved.text)
    throw new AgentMuxError('The original Core source differs from the frozen Goal intent. The Agent remains available.', 'CONTROL_REQUEST_CONFLICT')
  if (saved.runtimeIdentity && (!message.provenance || envelope.senderRuntimeId !== saved.runtimeIdentity.ownerRuntimeId ||
      envelope.recipientRuntimeId !== saved.runtimeIdentity.workerRuntimeId || message.provenance.source.runtimeId !== saved.runtimeIdentity.ownerRuntimeId ||
      message.provenance.target.runtimeId !== saved.runtimeIdentity.workerRuntimeId))
    throw new AgentMuxError('The original Core source Runtime identities differ from this linked delegation.', 'CONTROL_REQUEST_CONFLICT')
  if (saved.predecessors?.length && !envelope.application)
    throw new AgentMuxError('The original Core source has no receipt for this delegation’s predecessors.', 'CONTROL_REQUEST_CONFLICT')
  if (envelope.application) {
    const source = readGoalDelegationSource(message)
    if ((saved.predecessors?.length || source.predecessors?.length) && saved.predecessors !== undefined &&
        !sameGoalPlanPredecessors(saved.predecessors, source.predecessors))
      throw new AgentMuxError('The original Core source names different predecessor receipts.', 'CONTROL_REQUEST_CONFLICT')
    if (source.delegationOperationId !== saved.operationId || goalId !== undefined && source.goalId !== goalId ||
        source.alignmentRevision !== saved.alignmentRevision || source.planNodeId !== saved.planNodeId ||
        source.criteria.length !== saved.criterionIds.length || source.criteria.some(criterion => !saved.criterionIds.includes(criterion.id)) ||
        saved.capturedCriteria && saved.capturedCriteria.some((criterion, index) => criterion.id !== source.criteria[index]?.id || criterion.text !== source.criteria[index]?.text))
      throw new AgentMuxError('The signed Goal application differs from the frozen delegation standards.', 'CONTROL_REQUEST_CONFLICT')
  }
}
/** For unsigned local replies the Host reads these from the original Core, never from wire text. */
export type GoalDelegationReplyRuns = { workerSourceRuns?: readonly string[]; ownerSourceRuns?: readonly string[] }
function assertGoalDelegationReply(saved: DemandDelegation, report: DemandDelegationReportInput, message: DurableAgentMuxMessage, source?: DurableAgentMuxMessage, runs?: GoalDelegationReplyRuns): void {
  const envelope = message.envelope
  // Signed peers admit successors at their signing Core. A local business owner
  // supplies its Core read here; a wire reader only checks the owner's returned structure.
  const signed = Boolean(message.provenance && (saved.runtimeIdentity || source?.provenance))
  const retainedLocal = message.notification?.state === 'inbox-only' && message.provenance !== undefined &&
    message.provenance.source.runtimeId === message.provenance.target.runtimeId && envelope.recipientRunId === saved.ownerRunId
  const successor = (actual: string | null, original: string, chain?: readonly string[]) => actual === original ||
    Boolean(actual && chain && chain.indexOf(actual) >= 0 && chain.indexOf(original) > chain.indexOf(actual))
  if (envelope.operationId !== report.operationId || envelope.messageId !== report.replyMessageId || envelope.sender.kind !== 'agent-session' ||
    envelope.sender.agentSessionId !== saved.workerAgentSessionId || envelope.senderSessionId !== saved.workerAgentSessionId ||
    envelope.recipient.kind !== 'agent-session' || envelope.recipient.agentSessionId !== saved.ownerAgentSessionId || envelope.recipientSessionId !== saved.ownerAgentSessionId ||
    !signed && runs !== undefined && (!successor(envelope.senderRunId, saved.workerRunId, runs.workerSourceRuns) || !successor(envelope.recipientRunId, saved.ownerRunId, runs.ownerSourceRuns)) ||
    envelope.replyTo !== saved.sourceMessageId || envelope.threadId !== saved.threadId ||
    saved.runtimeIdentity && (!message.provenance || envelope.senderRuntimeId !== saved.runtimeIdentity.workerRuntimeId || envelope.recipientRuntimeId !== saved.runtimeIdentity.ownerRuntimeId) ||
    source && ((!retainedLocal || source.envelope.recipientRuntimeId !== undefined) && envelope.senderRuntimeId !== source.envelope.recipientRuntimeId ||
      (!retainedLocal || source.envelope.senderRuntimeId !== undefined) && envelope.recipientRuntimeId !== source.envelope.senderRuntimeId ||
      source.provenance && !message.provenance))
    throw new AgentMuxError('The actual worker reply differs from this original report. No result was collected or accepted.', 'CONTROL_REQUEST_CONFLICT')
}
export function readGoalDelegationWireReport(goalId: string, saved: DemandDelegation, reply: DurableAgentMuxMessage, source?: DurableAgentMuxMessage, runs?: GoalDelegationReplyRuns): DemandDelegationReportInput {
  const report = reply.envelope.application ? readGoalReportApplication(reply, goalId, saved.operationId) : (() => {
    if (reply.provenance) throw new AgentMuxError('A signed remote report requires its explicit Goal application.', 'CONTROL_PROTOCOL_ERROR')
    let payload: unknown
    try { payload = JSON.parse(reply.envelope.body) } catch { throw new AgentMuxError('The original reply has no structured Goal report. Inspect its evidence in the original Agent.', 'CONTROL_PROTOCOL_ERROR') }
    const p = record(payload, ['schema', 'goalId', 'delegationOperationId', 'report'])
    if (p.schema !== 'agentmux.goal-report.v1' || p.goalId !== goalId || p.delegationOperationId !== saved.operationId)
      throw new AgentMuxError('The structured report refers to another original Goal or delegation.', 'CONTROL_PROTOCOL_ERROR')
    const original = parseDemandDelegationReportInput(p.report)
    // Older local reports had only this exact canonical codec. Do not turn
    // another textual representation or a failed application into a report.
    const application = goalReportApplication(goalId, saved.operationId, original)
    if (reply.envelope.body !== JSON.stringify({ schema: application.schema, ...application.data as object }))
      throw new AgentMuxError('The retained Goal report does not match its original encoding.', 'CONTROL_PROTOCOL_ERROR')
    return original
  })()
  validateDemandDelegationReport(saved, report)
  assertGoalDelegationReply(saved, report, reply, source, runs)
  return report
}

export function parseGoalStartObservations(value: unknown, starts: readonly DemandDispatch[], grounding: unknown): GoalStartObservation[] {
  if (!Array.isArray(value)) throw new AgentMuxError('Original Start observations must be an array.', 'CONTROL_PROTOCOL_ERROR')
  const seen = new Set<string>()
  return value.map(raw => {
    const item = record(raw, ['operationId', 'input', 'originalRun', 'goalResult', 'responsibility', 'supervisor', 'attention', 'unknown'])
    const operationId = id(item.operationId), start = starts.find(entry => entry.operationId === operationId)
    if (!start || start.execution !== 'finite' || seen.has(operationId)) throw new AgentMuxError('An observation does not belong to this original finite Start.', 'CONTROL_PROTOCOL_ERROR')
    seen.add(operationId)
    const input = record(item.input, ['state', 'reason', 'retainedReceipt', 'proof'])
    if (!['confirmed', 'unknown'].includes(String(input.state))) throw new AgentMuxError('Start input state is invalid.', 'CONTROL_PROTOCOL_ERROR')
    if (!runBoundDemandDispatch(start)) {
      if (input.state !== 'unknown' || input.retainedReceipt !== undefined || input.proof !== undefined ||
          item.originalRun !== undefined || item.goalResult !== undefined || item.supervisor !== undefined || item.attention !== undefined || item.responsibility !== 'observation-unknown')
        throw new AgentMuxError('A business request without a prepared Run cannot prove Runtime input or execution.', 'CONTROL_PROTOCOL_ERROR')
      return { operationId, input: { state: 'unknown' as const, ...(input.reason === undefined ? {} : { reason: id(input.reason) }) },
        responsibility: 'observation-unknown' as const, ...(item.unknown === undefined ? {} : { unknown: id(item.unknown) }) }
    }
    if (input.retainedReceipt !== undefined) {
      if ('target' in start) {
        if (!start.receipt) throw new AgentMuxError('The original qualified Start has no retained input receipt.', 'CONTROL_PROTOCOL_ERROR')
        const retained = parseDemandDispatch({ ...start, receipt: input.retainedReceipt }).receipt
        if (JSON.stringify(retained) !== JSON.stringify(start.receipt)) throw new AgentMuxError('The retained receipt does not belong to this original qualified Start.', 'CONTROL_PROTOCOL_ERROR')
      } else {
        const receipt = record(input.retainedReceipt, ['kind', 'itemId', 'createdAt'])
        if (!start.receipt || receipt.kind !== start.receipt.kind || receipt.itemId !== start.receipt.itemId || receipt.createdAt !== start.receipt.createdAt)
          throw new AgentMuxError('The retained receipt does not belong to this original Start.', 'CONTROL_PROTOCOL_ERROR')
      }
    }
    const proof = input.proof === undefined ? undefined : (() => {
      if ('target' in start) throw new AgentMuxError('A legacy Core proof cannot stand for this Source-qualified original input.', 'CONTROL_PROTOCOL_ERROR')
      const value = record(input.proof, ['kind', 'agentSessionId', 'runId', 'operationId', 'acknowledged', 'prompt', 'inputKey'])
      const key = validateAgentPromptInputKey(value.inputKey)
      if (value.kind !== 'core-prompt' || value.agentSessionId !== start.agentSessionId || value.runId !== start.runId ||
        value.operationId !== start.operationId || value.acknowledged !== true || value.prompt !== start.prompt || key.kind !== 'prompt' ||
        key.agentSessionId !== start.agentSessionId || key.expectedRun.runId !== start.runId || key.submissionId !== start.operationId)
        throw new AgentMuxError('The actual Core input proof is not this original Start.', 'CONTROL_PROTOCOL_ERROR')
      return { kind: 'core-prompt' as const, agentSessionId: start.agentSessionId, runId: start.runId, operationId: start.operationId,
        acknowledged: true as const, prompt: start.prompt, inputKey: key }
    })()
    if ((input.state === 'confirmed') !== Boolean(proof)) throw new AgentMuxError('Confirmed Start input requires its original Core proof.', 'CONTROL_PROTOCOL_ERROR')
    const originalRun = item.originalRun === undefined ? undefined : (() => {
      const run = record(item.originalRun, ['runId', 'state'])
      if (run.runId !== start.runId || !['running', 'exited', 'interrupted'].includes(String(run.state))) throw new AgentMuxError('The observed Run is not this original Start.', 'CONTROL_PROTOCOL_ERROR')
      return { runId: start.runId, state: run.state as 'running' | 'exited' | 'interrupted' }
    })()
    const goalResult = item.goalResult === undefined ? undefined : (() => {
      const result = record(item.goalResult, ['grounding', 'association', 'basis', 'changedSinceStart'])
      const actual = parseGrounding(result.grounding), retained = parseGrounding(grounding)
      if (result.association !== 'unknown' || result.basis !== (start.resultBasis ? 'captured' : 'unknown') ||
        result.changedSinceStart !== (start.resultBasis ? retained.submissionId !== start.resultBasis.groundingSubmissionId : null) ||
        JSON.stringify(actual) !== JSON.stringify(retained)) throw new AgentMuxError('Goal-level results cannot become a worker report or another result.', 'CONTROL_PROTOCOL_ERROR')
      return { grounding: actual, association: 'unknown' as const, basis: result.basis as 'captured' | 'unknown', changedSinceStart: result.changedSinceStart as boolean | null }
    })()
    if (!['working', 'original-worker-continuation', 'goal-result-review', 'observation-unknown'].includes(String(item.responsibility)))
      throw new AgentMuxError('Original Start responsibility is invalid.', 'CONTROL_PROTOCOL_ERROR')
    if (item.responsibility === 'working' && (originalRun?.state !== 'running' || input.state !== 'confirmed') ||
      item.responsibility === 'original-worker-continuation' && originalRun?.state !== 'exited' && originalRun?.state !== 'interrupted' ||
      item.responsibility === 'goal-result-review' && (!goalResult || goalResult.changedSinceStart !== true))
      throw new AgentMuxError('Start responsibility contradicts its original facts.', 'CONTROL_PROTOCOL_ERROR')
    const supervisor = item.supervisor === undefined ? undefined : (() => {
      const target = record(item.supervisor, ['agentSessionId', 'hostId', 'runId']), attention = start.attention
      if ('target' in start || !attention || target.agentSessionId !== attention.supervisorAgentSessionId || target.hostId !== start.hostId || target.runId !== attention.supervisorRunId)
        throw new AgentMuxError('The Start notice belongs to another Supervisor input.', 'CONTROL_PROTOCOL_ERROR')
      return { agentSessionId: id(target.agentSessionId), hostId: id(target.hostId), runId: id(target.runId) }
    })()
    const attention = item.attention === undefined ? undefined : (() => {
      const notice = record(item.attention, ['state', 'reason'])
      if (!start.attention || !supervisor || !['prepared', 'confirmed', 'unknown'].includes(String(notice.state))) throw new AgentMuxError('Start notice has no original reference.', 'CONTROL_PROTOCOL_ERROR')
      return { state: notice.state as 'prepared' | 'confirmed' | 'unknown', reason: id(notice.reason) }
    })()
    return { operationId, input: { state: input.state as 'confirmed' | 'unknown', ...(input.reason === undefined ? {} : { reason: id(input.reason) }),
      ...(input.retainedReceipt === undefined ? {} : { retainedReceipt: start.receipt! }), ...(proof ? { proof } : {}) }, responsibility: item.responsibility as GoalStartObservation['responsibility'],
      ...(originalRun ? { originalRun } : {}), ...(goalResult ? { goalResult } : {}), ...(supervisor ? { supervisor } : {}), ...(attention ? { attention } : {}),
      ...(item.unknown === undefined ? {} : { unknown: id(item.unknown) }) }
  })
}
