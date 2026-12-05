import { goalScopeReview } from './goal-grounding.js'
import type { Demand, DemandStatus } from './demand-types.js'
import { pendingGoalDecision, alignmentConfirmationIssue, parseAlignment, parseGroundingProposal, type DemandAlignment, type DemandGroundingProposal } from './goals.js'
import { delegationWorkerHostId, goalAllowsDelegation } from './delegations.js'
import { projectGoalPlan, type GoalPlanExecutor, type GoalPlanNodeProjection, type GoalPlanUnknownReason } from './goal-plan.js'
import { demandExecutionReferences, parseDemandExecutionReference, parseDemandProgressInput, sameDemandExecution,
  demandExecutionKey, demandProgressBusinessCurrent, demandResponsibilityScope, latestDemandProgress, type DemandExecutionReference, type DemandProgressInput } from './responsibility.js'

export type DemandPatrolTarget = { agentSessionId: string; hostId: string; runId: string; providerId: string; workspacePath: string; runtimeId?: string }
export type DemandPatrolBinding = Pick<DemandPatrolTarget, 'agentSessionId' | 'hostId' | 'runId'>
export const matchesDemandPatrolBinding = (target: DemandPatrolTarget | undefined, expected: DemandPatrolBinding): boolean =>
  target?.hostId === expected.hostId && target.agentSessionId === expected.agentSessionId && target.runId === expected.runId
export type GoalConfirmationRecipient = Pick<DemandPatrolTarget, 'agentSessionId' | 'hostId'>
type DemandPatrolPurpose = 'plan' | 'confirmation' | 'advance' | 'decision'
export type DemandPatrolAttempt = { operationId: string; actionOperationId: string; intentId: string; target: DemandPatrolTarget; agentMuxNote: string;
  preparedAt: number; attemptedAt?: number; supersededAt?: number; inputEpoch?: string }
export type DemandPatrolReportInput = { operationId: string; summary: string; grounding?: DemandGroundingProposal;
  progress: DemandProgressInput[]; status?: Exclude<DemandStatus, 'done' | 'cancelled'>;
  nextOwner: { kind: 'agent' | 'human' | 'external' | 'unassigned'; agentSessionId: string | null; action: string } }
export type DemandPatrolReport = DemandPatrolReportInput & { authorAgentSessionId: string; reportingRunId: string;
  reportedAt: number; applied: boolean; reason: string }
export type DemandPatrol = { purpose?: DemandPatrolPurpose; planRevision?: number; recipientHostId?: string; requestOperationIds?: string[]; operationId: string; expectedScope: string; executions: DemandExecutionReference[]; alignment?: DemandAlignment;
  supervisorAgentSessionId: string | null; context: string; requestedBy: { kind: 'agent' | 'user' | 'device'; id: string };
  requestedAt: number; attempts: DemandPatrolAttempt[]; report?: DemandPatrolReport }
export type DemandPatrolPreparation = Omit<DemandPatrol, 'requestedAt' | 'attempts' | 'report' | 'alignment' | 'purpose'> & {
  purpose?: 'plan' | 'advance'; attempt?: Omit<DemandPatrolAttempt, 'preparedAt' | 'attemptedAt' | 'supersededAt'>
  expectedSupervisor?: DemandPatrolBinding; assignAtUpdatedAt?: number; coalesceWith?: string
}

export function demandPatrolByRequest(patrols: readonly DemandPatrol[] | undefined, operationId: string) {
  return patrols?.find(patrol => patrol.operationId === operationId || patrol.requestOperationIds?.includes(operationId))
}

export function pendingDemandPatrol(goal: Demand, purpose: DemandPatrol['purpose'], expectedScope: string) {
  const patrols = goal.patrols ?? []
  for (let index = patrols.length - 1; index >= 0; index--) {
    const patrol = patrols[index]!
    if (patrol.purpose === purpose && patrol.expectedScope === expectedScope &&
        !patrol.report && !completedGoalPlanRequest(goal, patrol)) return patrol
  }
}

function obj(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) throw new Error('Patrol has invalid or unknown fields')
  return value as Record<string, unknown>
}
function text(value: unknown): string { if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('Patrol requires an exact nonempty value'); return value }
function time(value: unknown): number { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error('Patrol time is invalid'); return value }
export function parseGoalConfirmationRecipient(value: unknown): GoalConfirmationRecipient {
  const p = obj(value, ['agentSessionId', 'hostId'])
  return { agentSessionId: text(p.agentSessionId), hostId: text(p.hostId) }
}
export function parseDemandPatrolTarget(value: unknown): DemandPatrolTarget {
  const p = obj(value, ['agentSessionId', 'hostId', 'runId', 'providerId', 'workspacePath', 'runtimeId'])
  return { agentSessionId: text(p.agentSessionId), hostId: text(p.hostId), runId: text(p.runId), providerId: text(p.providerId), workspacePath: text(p.workspacePath),
    ...(p.runtimeId === undefined ? {} : { runtimeId: text(p.runtimeId) }) }
}
export function parseDemandPatrolAttempt(value: unknown): DemandPatrolAttempt {
  const p = obj(value, ['operationId', 'actionOperationId', 'intentId', 'target', 'agentMuxNote', 'preparedAt', 'attemptedAt', 'supersededAt', 'inputEpoch'])
  return { operationId: text(p.operationId), actionOperationId: text(p.actionOperationId), intentId: text(p.intentId), target: parseDemandPatrolTarget(p.target), agentMuxNote: text(p.agentMuxNote),
    preparedAt: time(p.preparedAt), ...(p.attemptedAt === undefined ? {} : { attemptedAt: time(p.attemptedAt) }), ...(p.supersededAt === undefined ? {} : { supersededAt: time(p.supersededAt) }),
    ...(p.inputEpoch === undefined ? {} : { inputEpoch: text(p.inputEpoch) }) }
}
export function parseDemandPatrolReportInput(value: unknown): DemandPatrolReportInput {
  const p = obj(value, ['operationId', 'summary', 'grounding', 'progress', 'status', 'nextOwner'])
  if (!Array.isArray(p.progress)) throw new Error('Patrol progress must name original executions')
  const next = obj(p.nextOwner, ['kind', 'agentSessionId', 'action'])
  if (!['agent', 'human', 'external', 'unassigned'].includes(String(next.kind)) || (next.kind === 'agent') !== (next.agentSessionId !== null)) throw new Error('Patrol next responsibility is invalid')
  if (p.status !== undefined && !['backlog', 'todo', 'in_progress', 'in_review', 'blocked'].includes(String(p.status))) throw new Error('Patrol cannot accept or close a human Goal')
  const progress = p.progress.map(parseDemandProgressInput)
  if (new Set(progress.map(update => update.operationId)).size !== progress.length) throw new Error('Duplicate patrol progress operation')
  return { operationId: text(p.operationId), summary: text(p.summary), ...(p.grounding === undefined ? {} : { grounding: parseGroundingProposal(p.grounding) }), progress,
    ...(p.status === undefined ? {} : { status: p.status as NonNullable<DemandPatrolReportInput['status']> }),
    nextOwner: { kind: next.kind as DemandPatrolReportInput['nextOwner']['kind'], agentSessionId: next.agentSessionId === null ? null : text(next.agentSessionId), action: text(next.action) } }
}
export function parseDemandPatrols(value: unknown): DemandPatrol[] {
  if (!Array.isArray(value)) throw new Error('Goal patrols must be an array')
  const seen = new Set<string>()
  return value.map(value => {
    const p = obj(value, ['purpose', 'planRevision', 'recipientHostId', 'requestOperationIds', 'operationId', 'expectedScope', 'executions', 'alignment', 'supervisorAgentSessionId', 'context', 'requestedBy', 'requestedAt', 'attempts', 'report'])
    if (!Array.isArray(p.executions) || !Array.isArray(p.attempts)) throw new Error('Patrol requires its frozen executions and input attempts')
    if (p.purpose !== undefined && p.purpose !== 'plan' && p.purpose !== 'confirmation' && p.purpose !== 'advance' && p.purpose !== 'decision' || p.planRevision !== undefined && (!Number.isSafeInteger(p.planRevision) || Number(p.planRevision) < 0 || p.purpose !== 'plan')) throw new Error('Goal request purpose or plan revision is invalid')
    if (p.purpose === 'plan' && (p.planRevision === undefined || p.report !== undefined || p.executions.length)) throw new Error('Planning retains its original plan revision and has no inspection executions or report')
    const alignment = p.alignment === undefined ? undefined : parseAlignment(p.alignment)
    const supervisor = p.supervisorAgentSessionId === null ? null : text(p.supervisorAgentSessionId)
    const recipientHostId = p.purpose === 'confirmation' || p.purpose === 'advance' || p.purpose === 'decision' ? text(p.recipientHostId) : undefined
    if (recipientHostId ? !supervisor || (p.purpose === 'decision' ? !!alignment : !alignment?.confirmedAt) || p.report !== undefined || p.executions.length
      : p.recipientHostId !== undefined) throw new Error('The Goal notice requires its original recipient and the correct scope for its purpose')
    const requestOperationIds = p.requestOperationIds === undefined ? undefined : (() => {
      if (!Array.isArray(p.requestOperationIds) || recipientHostId) throw new Error('Patrol request aliases must be original operation IDs')
      return p.requestOperationIds.map(text)
    })()
    const requested = obj(p.requestedBy, ['kind', 'id'])
    if (requested.kind !== 'agent' && requested.kind !== 'user' && requested.kind !== 'device') throw new Error('Patrol requester is invalid')
    if ((p.purpose === 'confirmation' || p.purpose === 'decision') && requested.kind === 'agent') throw new Error('This Goal notice requires its original person or device')
    const operationId = text(p.operationId)
    for (const requestId of [operationId, ...requestOperationIds ?? []]) {
      if (seen.has(requestId)) throw new Error('Duplicate original patrol request')
      seen.add(requestId)
    }
    const report = p.report === undefined ? undefined : (() => {
      const r = obj(p.report, ['operationId', 'summary', 'grounding', 'progress', 'status', 'nextOwner', 'authorAgentSessionId', 'reportingRunId', 'reportedAt', 'applied', 'reason'])
      if (typeof r.applied !== 'boolean') throw new Error('Patrol report application is invalid')
      const { authorAgentSessionId, reportingRunId, reportedAt, applied, reason, ...input } = r
      return { ...parseDemandPatrolReportInput(input), authorAgentSessionId: text(authorAgentSessionId), reportingRunId: text(reportingRunId), reportedAt: time(reportedAt), applied, reason: text(reason) }
    })()
    const attempts = p.attempts.map(parseDemandPatrolAttempt)
    if (new Set(attempts.map(a => a.operationId)).size !== attempts.length || attempts.slice(0, -1).some(a => !a.supersededAt || a.attemptedAt)) throw new Error('Patrol input history is invalid')
    if (recipientHostId && attempts.some(entry => entry.target.hostId !== recipientHostId || entry.target.agentSessionId !== supervisor || p.purpose === 'decision' && !entry.target.runtimeId) ||
        p.purpose === 'advance' && (attempts.length !== 1 || !attempts[0]!.target.runtimeId || attempts[0]!.supersededAt))
      throw new Error('The Goal notice input must use its original recipient')
    return { ...(p.purpose === 'plan' ? { purpose: 'plan' as const, planRevision: p.planRevision as number }
      : recipientHostId ? { purpose: p.purpose === 'decision' ? 'decision' as const : p.purpose === 'advance' ? 'advance' as const : 'confirmation' as const, recipientHostId } : {}), operationId, expectedScope: text(p.expectedScope),
      ...(requestOperationIds ? { requestOperationIds } : {}),
      executions: p.executions.map(parseDemandExecutionReference), ...(alignment ? { alignment } : {}),
      supervisorAgentSessionId: supervisor, context: text(p.context),
      requestedBy: { kind: requested.kind as DemandPatrol['requestedBy']['kind'], id: text(requested.id) }, requestedAt: time(p.requestedAt), attempts, ...(report ? { report } : {}) }
  })
}
export function assertPatrolExecutions(goal: Pick<Demand, 'dispatches' | 'delegations'>, patrol: Pick<DemandPatrol, 'executions'>, allowEmpty: boolean): void {
  const refs = demandExecutionReferences(goal)
  if ((!patrol.executions.length && (!allowEmpty || refs.length > 0)) || patrol.executions.some(ref => !refs.some(original => sameDemandExecution(original, ref))) ||
    new Set(patrol.executions.map(ref => JSON.stringify([ref.kind, ref.operationId]))).size !== patrol.executions.length) throw new Error('Patrol must retain original executions from this Goal')
}

type GoalPatrolFacts = Parameters<typeof demandResponsibilityScope>[0] & Pick<Demand, 'assigneeSessionIds' | 'sessionIds' | 'decisionRequests'>

/** Planning depends on its original proposal and manager. */
export function demandPatrolScope(goal: GoalPatrolFacts, purpose?: DemandPatrolPurpose): string {
  if (purpose === 'decision') {
    const request = goal.decisionRequests?.at(-1), answer = request?.resolution
    if (!request || answer?.kind !== 'answer' || answer.supersededAt !== undefined) return ''
    return JSON.stringify([goal.id, goal.supervisorSessionId, request.id, request.basis, request.askedBy.hostId,
      request.askedBy.runtimeId, answer.operationId, answer.optionId])
  }
  if (purpose === 'advance') return goalAdvancement(goal)?.scope ?? ''
  if (purpose === 'confirmation') return JSON.stringify([goal.id, goal.supervisorSessionId, goal.alignment?.revision, goal.alignment?.confirmedAt,
    ...(goal.workRound ? [goal.workRound] : [])])
  return purpose === 'plan' ? JSON.stringify({ purpose: 'plan', goalId: goal.id, supervisor: goal.supervisorSessionId,
    alignmentRevision: goal.alignment?.revision ?? null, planRevision: goal.plan?.revision ?? 0,
    ...(goal.workRound ? { workRound: goal.workRound } : {}) }) : demandResponsibilityScope(goal)
}

export function goalAdvancementAuthority(goal: GoalPatrolFacts) {
  const { plan, alignment, supervisorSessionId } = goal
  if (goal.status !== 'in_progress' || !plan || alignment?.confirmedAt == null || alignmentConfirmationIssue(alignment) ||
      typeof supervisorSessionId !== 'string') return
  const confirmer = alignment.confirmedBy
  const notice = currentGoalConfirmationNotice(goal)
  const continuation = notice?.supervisorAgentSessionId === supervisorSessionId && notice.expectedScope === demandPatrolScope(goal, 'confirmation')
    ? notice : undefined
  const author = confirmer?.kind === 'agent' ? confirmer.id === supervisorSessionId ? confirmer : undefined
    : confirmer && continuation?.requestedBy.kind === confirmer.kind && continuation.requestedBy.id === confirmer.id ? confirmer : undefined
  const hostId = author?.kind === 'agent' ? author.hostId : continuation?.recipientHostId
  return author && hostId ? { author, hostId, supervisorSessionId, plan, alignment } : undefined
}

type TicketProgressIndex = ReturnType<typeof latestDemandProgress>
type DeliveryStep = { delegationOperationId: string; deliveryHash: string }
export type GoalTicketStep =
  | { kind: 'review-scope'; submissionId: string }
  | { kind: 'assign' } | { kind: 'claim' } | { kind: 'rework' } | { kind: 'observe' }
  | { kind: 'dispatch'; executor: GoalPlanExecutor; predecessors: NonNullable<GoalPlanNodeProjection['predecessors']> }
  | (DeliveryStep & { kind: 'collect'; replyMessageId: string })
  | (DeliveryStep & { kind: 'review' })
  | (DeliveryStep & { kind: 'inspect-review'; workflowReviewOperationId: string })
  | { kind: 'reconcile'; reasons: (GoalPlanUnknownReason | 'delivery')[] }
  | { kind: 'wait'; phase: 'waiting-external' | 'blocked' | 'handed-off'; operationId: string }

function ticketProgress(delegation: GoalPlanNodeProjection['delegation'], latest: TicketProgressIndex) {
  return delegation && latest.get(demandExecutionKey({ kind: 'delegation', operationId: delegation.operationId,
    hostId: delegationWorkerHostId(delegation), agentSessionId: delegation.workerAgentSessionId, runId: delegation.workerRunId }))
}

/** Describe the next step on this attempt. Each caller retains its own input and delegation authority. */
export function goalTicketStep(goal: Pick<Demand, 'alignment' | 'supervisorSessionId'>,
  { state, node, delegation, predecessors, unknown }: GoalPlanNodeProjection, latest: TicketProgressIndex,
  scope?: ReturnType<typeof goalScopeReview>): GoalTicketStep | undefined {
  if (scope?.nodeIds.has(node.id)) return { kind: 'review-scope', submissionId: scope.submissionId }
  if (state === 'done' || state === 'cancelled' || state === 'waiting') return
  if (state === 'unknown') return { kind: 'reconcile', reasons: unknown }
  if (state === 'ready') {
    if (node.claimOpen) return { kind: 'claim' }
    if (!node.executor) return { kind: 'assign' }
    return predecessors ? { kind: 'dispatch', executor: node.executor, predecessors } : { kind: 'reconcile', reasons: ['predecessors'] }
  }
  const update = ticketProgress(delegation, latest)
  if (update?.managerVerified && (!delegation?.report || update.recordedAt >= delegation.report.submittedAt) && demandProgressBusinessCurrent(goal, update) &&
      (update.phase === 'waiting-external' || update.phase === 'blocked' || update.phase === 'handed-off'))
    return { kind: 'wait', phase: update.phase, operationId: update.operationId }
  if (state === 'working') return { kind: 'observe' }
  if (state === 'changes') return { kind: 'rework' }
  if (!delegation?.report?.delivery) return { kind: 'reconcile', reasons: ['delivery'] }
  const delivery = { delegationOperationId: delegation.operationId, deliveryHash: delegation.report.delivery.hash }
  if (!delegation.collection) return { kind: 'collect', ...delivery, replyMessageId: delegation.report.replyMessageId }
  const request = delegation.collection.workflowReview
  return request ? { kind: 'inspect-review', ...delivery, workflowReviewOperationId: request.operationId } : { kind: 'review', ...delivery }
}

type GoalAdvanceAction = { nodeId: string; kind: 'review-scope' | 'assign' | 'dispatch' | 'rework' | 'collect' | 'review'; basis: string | readonly unknown[]; attempt: string | null }
/** The original business work which can use a Supervisor input window. Acknowledgements are not progress. */
export function goalAdvancement(goal: GoalPatrolFacts) {
  const authority = goalAdvancementAuthority(goal)
  if (!authority) return
  const { author, hostId, supervisorSessionId, plan, alignment } = authority
  const latest = latestDemandProgress(goal)
  const definitionOperations = new Map<string, string>()
  for (const entry of plan.history) for (const id of entry.changedNodes ?? []) definitionOperations.set(id, entry.operationId)
  const current = projectGoalPlan(plan, goal.delegations ?? [], alignment.criteria, undefined, alignment.revision)
  const supervisor = { hostId, agentSessionId: supervisorSessionId }
  const scope = goalScopeReview(goal, current)
  const pending = pendingGoalDecision(goal)
  const actions = current.nodes.flatMap<GoalAdvanceAction>(item => {
    const { node, delegation, predecessors } = item
    const step = goalTicketStep(goal, item, latest, scope)
    if (step?.kind === 'collect' || step?.kind === 'review' || step?.kind === 'inspect-review') {
      if (step.kind === 'collect' && delegation?.attention) return [] // The earlier delivery reminder retains its original responsibility.
      return [{ nodeId: node.id, kind: step.kind === 'collect' ? 'collect' : 'review', basis: step.deliveryHash,
        attempt: step.delegationOperationId }]
    }
    // A human choice pauses automatic prompts for new work. Keep existing deliveries flowing.
    if (pending) return []
    if (step?.kind === 'review-scope') return [{ nodeId: node.id, kind: step.kind, basis: step.submissionId, attempt: null }]
    if (step?.kind === 'rework' || step?.kind === 'dispatch' || step?.kind === 'assign') {
      const worker = node.executor ?? (delegation
        ? { hostId: delegationWorkerHostId(delegation), agentSessionId: delegation.workerAgentSessionId }
        : null)
      if (worker && !goalAllowsDelegation(goal, supervisor, worker)) return []
      return [{ nodeId: node.id, kind: step.kind,
        basis: [definitionOperations.get(node.id) ?? null, node.executor, predecessors?.map(item => item.completionHash ?? null), ticketProgress(delegation, latest)?.operationId ?? null],
        attempt: delegation?.operationId ?? null }]
    }
    return []
  })
  // Finish existing deliveries before dispatching new work. Preserve plan order in the deduplication basis.
  const first = actions.find(action => action.kind === 'collect') ?? actions.find(action => action.kind === 'review') ??
    actions.find(action => action.kind === 'rework') ?? actions.find(action => action.kind === 'review-scope') ?? actions[0]
  if (!first) return
  return { supervisorSessionId, hostId, author, first, actions, planRevision: plan.revision, alignmentRevision: alignment.revision,
    scope: JSON.stringify([goal.id, goal.workRound ?? 0, alignment.revision, alignment.confirmedAt, supervisorSessionId,
      hostId, author, actions]) }
}
export type GoalAdvancement = NonNullable<ReturnType<typeof goalAdvancement>>

export function goalAdvanceActionContext(scope: GoalAdvancement, action: GoalAdvanceAction): string {
  return JSON.stringify({ planRevision: scope.planRevision, nodeId: action.nodeId, attempt: action.attempt, action: action.kind })
}

function advanceReportAttempt(context: string): string | undefined {
  try {
    const action = JSON.parse(context)
    if (action?.action === 'collect' && typeof action.attempt === 'string') return action.attempt
  } catch { /* Older context is only valid for its exact frozen scope. */ }
}

export function sameGoalAdvanceReport(left: string, right: string): boolean {
  const reportAttempt = advanceReportAttempt(left)
  return reportAttempt !== undefined && reportAttempt === advanceReportAttempt(right)
}

export function goalAdvanceIsCurrent(scope: GoalAdvancement | undefined, patrol: DemandPatrol, target: GoalConfirmationRecipient): boolean {
  if (!scope || target.hostId !== scope.hostId || target.agentSessionId !== scope.supervisorSessionId) return false
  if (scope.scope === patrol.expectedScope) return true
  const originalReport = advanceReportAttempt(patrol.context)
  return originalReport !== undefined && scope.actions.some(action => action.kind === 'collect' && action.attempt === originalReport)
}

function advanceReminderKey(scope: string, context: string, target: GoalConfirmationRecipient): string {
  // Report reminder identity survives changes to independent Tickets in the same Goal.
  const originalReport = advanceReportAttempt(context)
  if (originalReport) return JSON.stringify([target.hostId, target.agentSessionId, originalReport])
  try {
    const group = JSON.parse(scope)
    if (Array.isArray(group) && Array.isArray(group.at(-1)))
      return JSON.stringify([...group.slice(0, -1), group.at(-1).filter((item: GoalAdvanceAction) => item?.kind !== 'collect')])
  } catch { /* Retained unstructured contexts only name the original group. */ }
  return scope
}

export function goalAdvanceAttemptedReminders(patrols: Demand['patrols']): ReadonlySet<string> {
  return new Set((patrols ?? []).flatMap(patrol => {
    const attempt = patrol.attempts[0]
    return patrol.purpose === 'advance' && attempt?.attemptedAt !== undefined
      ? [advanceReminderKey(patrol.expectedScope, patrol.context, attempt.target)] : []
  }))
}

export function goalAdvanceReminderAttempted(attempted: ReadonlySet<string>, scope: string, context: string, target: GoalConfirmationRecipient): boolean {
  return attempted.has(advanceReminderKey(scope, context, target))
}

export function currentGoalConfirmationNotice(goal: Pick<Demand, 'patrols' | 'alignment'>): DemandPatrol | undefined {
  const { alignment } = goal
  return alignment?.confirmedAt == null ? undefined : goal.patrols?.find(item => item.purpose === 'confirmation' &&
    item.alignment?.revision === alignment.revision && item.alignment.confirmedAt === alignment.confirmedAt)
}
export function completedGoalPlanRequest(goal: Demand, request: DemandPatrol): number | null {
  return request.purpose === 'plan' && goal.plan && goal.plan.revision > request.planRevision! ? goal.plan.revision : null
}
