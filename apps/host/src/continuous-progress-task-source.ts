import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import type { Demand } from '@agentmux/demand/types'
import { goalCloseoutHandoff } from '@agentmux/demand/discussion'
import { currentGoalGrounding, goalResultScope, goalScopeReview, goalPlanNeedsResult } from '@agentmux/demand/goal-grounding'
import { goalReviewFacts, goalWorkEnded, isDemandEvidenceReference, pendingGoalDecision } from '@agentmux/demand/goals'
import { createHash } from 'node:crypto'
import { goalTicketStep, type GoalTicketStep } from '@agentmux/demand/goal-patrol'
import type { GoalResponsibilityObservation } from '@agentmux/core/goal-responsibility'
import { currentGoalWorkStatus, demandResponsibilityScope, hasUnresolvedIndependentGoalWork, latestDemandProgress } from '@agentmux/demand/responsibility'
import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import type { ContinuousProgressTaskSource } from '@agentmux/core'
import { delegationWorkerHostId, goalAllowsDelegation } from '@agentmux/demand/delegations'
import { projectGoalPlan, type GoalPlanProjection } from '@agentmux/demand/goal-plan'

const execute = promisify(execFile)
export function validateContinuousProgressTaskSource(value: unknown): asserts value is ContinuousProgressTaskSource {
  if (!value || typeof value !== 'object') throw new Error('Choose an exact task source root, Feature ID and public script.')
  const source = value as ContinuousProgressTaskSource
  if (source.kind === 'goal') {
    if (Object.keys(source).some(key => !['kind', 'goalId', 'alignmentRevision', 'workRound'].includes(key)) || !source.goalId?.trim() || !Number.isSafeInteger(source.alignmentRevision) || source.alignmentRevision < 1 || source.workRound !== undefined && (!Number.isSafeInteger(source.workRound) || source.workRound < 0)) throw new Error('Choose an exact Goal and confirmed alignment revision.')
    return
  }
  if (!['root', 'ownerId', 'readerPath'].every(key => typeof source[key as keyof typeof source] === 'string' && String(source[key as keyof typeof source]).trim()) ||
      !isAbsolute(source.root) || !isAbsolute(source.readerPath)) throw new Error('Task source root and public script must be explicit absolute paths; Feature ID must be nonempty.')
}

/** Read one explicit public owner receipt. The Tracker validates canonical state and computes its frontier. */
export async function readContinuousProgressTaskSource(source: ContinuousProgressTaskSource, signal: AbortSignal, readGoal?: GoalProgressReader): Promise<GoalProgressDecision> {
  validateContinuousProgressTaskSource(source)
  if (source.kind === 'goal') {
    if (!readGoal) throw new Error('The original Goal owner is unavailable; manual input remains available.')
    const goal = await readGoal(source.goalId)
    signal.throwIfAborted()
    return decideGoalProgressSource(source, goal)
  }
  const { stdout } = await execute('/bin/bash', [source.readerPath, 'get-owner-receipt', '--root', source.root, '--feature', source.ownerId, '--json'],
    { signal, timeout: 10_000, maxBuffer: 256 * 1024, encoding: 'utf8', cwd: source.root })
  const receipt: unknown = JSON.parse(stdout)
  if (!receipt || typeof receipt !== 'object') throw new Error('Task source returned an invalid owner receipt.')
  const value = receipt as Record<string, unknown>
  const states = ['proposal', 'ready', 'in_progress', 'blocked', 'replanning', 'done', 'archived', 'discarded', 'transferred']
  if (value.schema !== 'bagakit.execution-owner-receipt.v2' || value.owner_kind !== 'feature_tracker' || value.owner_id !== source.ownerId ||
      typeof value.semantic_revision !== 'string' || !/^[a-f0-9]{64}$/.test(value.semantic_revision) ||
      !states.includes(value.lifecycle_status as string) || !['continue', 'blocked', 'complete', 'superseded', 'unavailable'].includes(value.continuation as string) ||
      !Array.isArray(value.active_item_ids) || !value.active_item_ids.every(id => typeof id === 'string' && id.length > 0) ||
      !Array.isArray(value.blockers) || !value.blockers.every(blocker => blocker && typeof blocker === 'object' && typeof blocker.class === 'string' && typeof blocker.reason === 'string') ||
      !(value.replacement_ref === null || typeof value.replacement_ref === 'string')) throw new Error('Task source identity, version or lifecycle is unconfirmed.')
  const prefix = `Feature ${source.ownerId}: `
  if (value.lifecycle_status === 'archived' && value.continuation === 'complete') return { action: 'stop', reason: prefix + 'business complete (archived).' }
  if (value.lifecycle_status === 'done' || value.blockers.some(blocker => blocker.class === 'closeout_required')) return { action: 'pause', reason: prefix + 'tasks are done; Feature closeout is still required.' }
  if (value.lifecycle_status === 'discarded' || value.lifecycle_status === 'transferred') return { action: 'stop', reason: prefix + `${value.lifecycle_status}; not business success.${value.replacement_ref ? ` Replacement: ${value.replacement_ref}` : ''}` }
  if (value.continuation === 'continue' && ['ready', 'in_progress'].includes(value.lifecycle_status as string)) {
    return { action: 'continue', reason: prefix + `${value.lifecycle_status}; source checked.` }
  }
  if (value.continuation === 'blocked') return { action: 'pause', reason: prefix + value.blockers.map(blocker => `${blocker.class}: ${blocker.reason}`).join('; ') }
  throw new Error('Task source lifecycle is unconfirmed; manual input remains available.')
}

export type GoalProgressRecord = Pick<Demand, 'id' | 'title' | 'description' | 'status' | 'sessionIds' | 'assigneeSessionIds' | 'supervisorSessionId' |
  'alignment' | 'workRound' | 'plan' | 'delegations' | 'dispatches' | 'progressUpdates' | 'patrols' | 'decisionRequests' | 'grounding' | 'groundingWorkRound' | 'acceptedGroundingSource' | 'closures' | 'cancelledAt' | 'discussionInputs'> & Partial<Pick<Demand, 'projectId' | 'participations'>>
export type GoalProgressReader = (goalId: string) => Promise<GoalProgressRecord | null>
export type GoalProgressDecision = { action: 'continue' | 'pause' | 'stop'; reason: string; continuation?: string; goalResultCheck?: string; goalRecoveryCheck?: string; goalRecoveryMembers?: string[]; pauseReason?: 'goal-wait' }

export function goalLoopPrompt(source: Extract<ContinuousProgressTaskSource, { kind: 'goal' }>, work: string, instruction?: string): string {
  return [renderAmuxProtocol('goal-task', 'loop', { goal: source.goalId, revision: String(source.alignmentRevision) }), work,
    instruction?.length ? 'Additional user instruction:\n' + instruction : ''].filter(Boolean).join('\n\n')
}

/** Main interprets the original Goal snapshot; this does not live in Core's scheduler. */
export function decideGoalProgressSource(source: Extract<ContinuousProgressTaskSource, { kind: 'goal' }>, goal: GoalProgressRecord | null | undefined, lastGoalResultCheck?: string, supervisorHostId?: string,
  observation?: GoalResponsibilityObservation, lastRecovery?: string, lastRecoveryMembers?: string[]): GoalProgressDecision {
  if (!goal || goal.id !== source.goalId) return { action: 'pause', reason: 'The original Goal is unavailable; its loop and Agent are retained.' }
  const prefix = `Goal ${source.goalId}: `
  if (goalWorkEnded(goal.status) || (goal.workRound ?? 0) !== (source.workRound ?? 0)) return { action: 'stop', reason: prefix + 'the original work round ended; the Agent Run is kept.' }
  if (goal.status === 'blocked') return { action: 'pause', reason: prefix + 'blocked; review the original Goal.' }
  if (goal.alignment?.revision !== source.alignmentRevision || goal.alignment.confirmedAt === null) return { action: 'pause', reason: prefix + 'the original confirmed scope changed. Stop this loop before explicitly starting the new scope.' }
  const pendingId = pendingGoalDecision(goal)?.id
  if (goal.plan) {
    const projection = projectGoalPlan(goal.plan, goal.delegations ?? [], goal.alignment.criteria, undefined, goal.alignment.revision)
    const progress = prefix + `plan r${projection.revision} ${projection.done}/${projection.total} done; `
    if (pendingId || !goalPlanNeedsResult(goal, projection))
      return decideGoalPlanProgress(progress, goal, projection, source, supervisorHostId, observation, lastRecovery, lastRecoveryMembers, pendingId)
    if (currentGoalWorkStatus(goal, projection) === 'in_progress')
      return { action: 'continue', reason: progress + 'independent execution still needs attention. Inspect its original responsibility.' }
    return goalResultProgress(progress, goal, source, lastGoalResultCheck, projection)
  }
  if (pendingId) return waitForAnswer(prefix, pendingId)
  if (goal.status === 'in_review' && !hasUnresolvedIndependentGoalWork(goal)) {
    return goalResultProgress(prefix, goal, source, lastGoalResultCheck)
  }
  if (goal.alignment.boundaries?.length) return { action: 'continue', reason: prefix + 'Explore the confirmed direction.',
    continuation: renderAmuxProtocol('goal-task', 'explore', { original: JSON.stringify({
      schema: 'agentmux.goal-exploration.v1', goalId: goal.id, alignmentRevision: source.alignmentRevision, boundaries: goal.alignment.boundaries
    }) }) }
  return { action: 'continue', reason: prefix + `confirmed scope r${source.alignmentRevision}; source checked.` }
}

function waitForAnswer(prefix: string, decisionId: string): GoalProgressDecision {
  return { action: 'pause', pauseReason: 'goal-wait', reason: prefix + 'Waiting for a person to answer question ' + decisionId + ' in the original Goal.' }
}

type GoalSource = Extract<ContinuousProgressTaskSource, { kind: 'goal' }>

/** A report rewrite does not make the same set of signed deliveries a new request. */
function goalResultProgress(prefix: string, goal: GoalProgressRecord, source: GoalSource, lastCheck?: string, projection?: GoalPlanProjection): GoalProgressDecision {
  const result = currentGoalGrounding(goal, projection)
  const { projectId, participations } = goal
  const closeoutHandoff = projectId !== undefined && participations && goal.discussionInputs?.length
    ? goalCloseoutHandoff({ ...goal, projectId, participations }) : undefined
  const { step: state } = goalReviewFacts({
    status: currentGoalWorkStatus(goal, projection), alignment: goal.alignment, grounding: result,
    resultScope: goalResultScope(goal, result), closeoutHandoff
  })
  const wait = (reason: string): GoalProgressDecision => ({ action: 'pause', pauseReason: 'goal-wait', reason: prefix + reason })
  if (!state) return wait('Inspect the original Goal status before reviewing the delivery.')
  if (state === 'accepted') return wait('The current results have been accepted.')
  if (state === 'mote-verifying') return wait('Waiting for Mote to verify the Goal results.')
  if (state === 'handoff-unconfirmed') return wait('Check the original Mote handoff before sending again.')
  if (state === 'verify-scope') return wait('Tickets passed. Check their coverage against the full Goal.')
  if (state === 'awaiting-acceptance') return wait('Waiting for a person to accept the Goal results.')

  // Scope is also fenced by the original Loop owner. Do not key on title, activity, plan revision
  // or a mutable result summary: re-reporting the same gap must not trigger another turn.
  const deliveries = projection?.nodes.flatMap(({ node, review, state }) =>
    state === 'done' ? [[node.id, review?.completion?.hash] as const] : [])
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0) ?? []
  const goalResultCheck = createHash('sha256').update(JSON.stringify([
    source.goalId, source.workRound ?? 0, source.alignmentRevision, deliveries,
  ])).digest('hex')
  const checks = new Map(result?.checks.map(check => [check.criterionId, check]))
  const criterionIds = goal.alignment!.criteria.flatMap(({ id }) => {
    const check = checks.get(id)
    return !check || result?.alignmentRevision !== source.alignmentRevision || check.outcome === 'unknown' ||
      !check.evidence.length || !check.evidence.every(isDemandEvidenceReference) || check.outcome === 'gap' && !check.note.trim() ? [id] : []
  })
  const reason = state === 'awaiting-report' ? 'Awaiting a Goal result report.' : 'The Goal result still needs evidence review.'
  if (lastCheck === goalResultCheck)
    return wait(reason + ' Verification was requested for this delivery. Inspect the original results and unresolved criteria: ' + criterionIds.join(', '))
  return { action: 'continue', reason: prefix + reason, goalResultCheck,
    continuation: renderAmuxProtocol('goal-task', 'result-check', {
      goal: source.goalId, revision: String(source.alignmentRevision),
      original: JSON.stringify({ schema: 'agentmux.goal-result-check.v1', goalId: source.goalId,
        workRound: source.workRound ?? 0, alignmentRevision: source.alignmentRevision, planRevision: projection?.revision,
        basis: goalResultCheck, submissionId: result?.submissionId, criterionIds, boundaries: goal.alignment?.boundaries })
    }) }
}

type Intervention = { kind: 'recover' | 'inspect-input' | 'inspect-report'; phase: string; workerRunId: string; delegationOperationId: string; basis?: GoalResponsibilityObservation['executions'][number]['basis'] }

function recoveriesByTicket(confirmed: ReadonlySet<string> | undefined) {
  const previous = new Map<string, { key: string; operationId: string; runId: string }>()
  for (const key of confirmed ?? []) {
    try {
      const [id, step] = JSON.parse(key)
      if (step?.kind === 'recover' && typeof step.workerRunId === 'string' && typeof step.delegationOperationId === 'string')
        previous.set(id, { key, operationId: step.delegationOperationId, runId: step.workerRunId })
    } catch { continue }
  }
  return previous
}

function executionFeedback(observation: GoalResponsibilityObservation | undefined, goal: GoalProgressRecord) {
  const actions = new Map<string, { runId: string | undefined; action: Intervention | undefined }>()
  if (!observation || observation.scope !== demandResponsibilityScope(goal)) return actions
  for (const row of observation.executions) {
    const ref = row.execution
    if (ref.kind !== 'delegation' || 'target' in ref) continue
    const kind = row.phase === 'report-review' ? 'inspect-report'
      : row.binding !== 'confirmed' ? 'inspect-input'
      : row.phase === 'ended' || row.alert === 'error' || row.phase === 'stalled' || row.phase === 'needs-input' ? 'recover'
      : row.phase === 'unknown' ? 'inspect-input' : undefined
    const runId = row.resumedRunId ?? (row.observation ? ref.runId : undefined)
    actions.set(JSON.stringify([ref.operationId, ref.hostId, ref.agentSessionId, ref.runId]), { runId, action: kind ? {
      kind, phase: row.phase, workerRunId: runId ?? ref.runId, delegationOperationId: ref.operationId,
      ...(kind === 'recover' && row.phase !== 'ended' ? { basis: row.basis } : {}) } : undefined })
  }
  return actions
}

const priority: Record<GoalTicketStep['kind'] | Intervention['kind'], number> = {
  'review-scope': 4, 'inspect-report': 0, recover: 3, 'inspect-input': 7,
  collect: 0, 'inspect-review': 1, review: 2, rework: 3, reconcile: 4, dispatch: 5, assign: 6, claim: 7, observe: 8, wait: 9,
}

/** Freeze only references from the qualifying snapshot. Keep plan order and identify one first action. */
function decideGoalPlanProgress(prefix: string, goal: GoalProgressRecord, projection: GoalPlanProjection, source: GoalSource, supervisorHostId?: string,
  observation?: GoalResponsibilityObservation, lastRecovery?: string, lastRecoveryMembers?: string[], pendingId?: string): GoalProgressDecision {
  const scope = goalScopeReview(goal, projection)
  const feedback = executionFeedback(observation, goal)
  const latest = latestDemandProgress(goal)
  const recoveryCheck = (keys: string[], question?: string) => createHash('sha256').update(JSON.stringify([source.goalId, source.workRound ?? 0,
    source.alignmentRevision, ...(question ? [question] : []), keys
  ])).digest('hex')
  const confirmed = Array.isArray(lastRecoveryMembers) && recoveryCheck(lastRecoveryMembers) === lastRecovery
    ? new Set(lastRecoveryMembers) : undefined
  const previous = recoveriesByTicket(confirmed)
  const retained: string[] = []
  const nodes = projection.nodes.flatMap(item => {
    let next: GoalTicketStep | Intervention | undefined = goalTicketStep(goal, item, latest, scope)
    if (!next) return []
    const attempt = item.delegation
    if (attempt && !(next.kind === 'wait' && next.phase === 'handed-off')) {
      const current = feedback.get(JSON.stringify([attempt.operationId, delegationWorkerHostId(attempt), attempt.workerAgentSessionId, attempt.workerRunId]))
      const observed = current?.action
      if (observed && (next.kind === 'observe' || next.kind === 'wait' && (observed.phase === 'ended' || observed.kind === 'inspect-report' ||
          next.phase === 'waiting-external' && observed.kind === 'recover'))) next = observed
      const prior = previous.get(item.node.id)
      if (prior && prior.operationId === attempt.operationId && (!current?.runId || prior.runId === current.runId) &&
          (pendingId || next.kind !== 'recover')) retained.push(prior.key)
    }
    // A pending choice leaves independent reports actionable. It cannot authorize another assignment.
    if (pendingId && next.kind !== 'collect' && next.kind !== 'review' && next.kind !== 'inspect-review' && next.kind !== 'inspect-report') return []
    if (next.kind === 'dispatch' || next.kind === 'rework') {
      const worker = item.node.executor ?? (attempt && { hostId: delegationWorkerHostId(attempt), agentSessionId: attempt.workerAgentSessionId })
      if (!worker || typeof goal.supervisorSessionId !== 'string' || !supervisorHostId ||
          !goalAllowsDelegation(goal, { hostId: supervisorHostId, agentSessionId: goal.supervisorSessionId }, worker))
        next = { kind: 'assign' }
    }
    return [{ id: item.node.id, state: item.state, executor: item.node.executor, unknown: item.unknown, next, ...(item.recheck ? { recheck: item.recheck } : {}),
      attempt: attempt ? { delegationOperationId: attempt.operationId, sourceMessageId: attempt.sourceMessageId,
        threadId: attempt.threadId, workerHostId: delegationWorkerHostId(attempt), workerAgentSessionId: attempt.workerAgentSessionId } : null }]
  })
  if (!nodes.length) {
    if (pendingId) return waitForAnswer(prefix, pendingId)
    const waiting = projection.nodes.filter(item => item.state === 'waiting').map(item => item.node.id)
    return { action: 'pause', pauseReason: 'goal-wait', reason: prefix + (waiting.length
      ? `remaining nodes wait on cancelled dependencies (${waiting.join(', ')}). Revise the plan to move them.`
      : 'No active Tickets. Review the original plan.') }
  }
  // One confirmed request for a given failure or scope must leave room for independent work.
  const recoveries = pendingId ? nodes : nodes.filter(item => item.next.kind === 'recover' || item.next.kind === 'review-scope')
  const member = (item: typeof nodes[number]) => JSON.stringify([item.id, item.next])
  const visible = recoveries.map(member)
  const decision = pendingId && recoveryCheck(visible.sort(), pendingId)
  const decisionMember = decision && JSON.stringify([pendingId, decision])
  const members = [...retained, ...(decisionMember ? [decisionMember] : visible)].sort()
  const goalRecoveryCheck = members.length ? recoveryCheck(members) : undefined
  if (pendingId && (decision === lastRecovery || goalRecoveryCheck === lastRecovery || decisionMember && confirmed?.has(decisionMember)))
    return waitForAnswer(prefix, pendingId)
  const available = visible.length && lastRecovery && !pendingId ? nodes.filter(item => {
    if (item.next.kind !== 'recover' && item.next.kind !== 'review-scope') return item.next.kind !== 'wait'
    if (goalRecoveryCheck === lastRecovery) return false
    const key = member(item)
    return confirmed ? !confirmed.has(key) : recoveryCheck([key]) !== lastRecovery
  }) : nodes
  if (!available.length && recoveries[0]?.next.kind === 'review-scope')
    return { action: 'pause', pauseReason: 'goal-wait', reason: prefix + 'Review the existing Goal evidence for Ticket ' + recoveries[0].id + ' before assigning more work.' }
  if (!available.length)
    return { action: 'pause', pauseReason: 'goal-wait', reason: prefix + 'Recovery requested for Ticket ' + recoveries[0]!.id +
      '. Inspect the original attempt, recover its Session or explicitly transfer responsibility. Independent work resumes on change.' }
  const first = available.reduce((a, b) => priority[a.next.kind] <= priority[b.next.kind] ? a : b)
  if (first.next.kind === 'wait') return { action: 'pause', pauseReason: 'goal-wait',
    reason: prefix + `Supervisor confirmed ${first.next.phase} for Ticket ${first.id}. Inspect progress ${first.next.operationId}.` }
  const parts = ['ready', 'changes', 'working', 'review', 'unknown'].flatMap(state => {
    const ids = nodes.filter(node => node.state === state).map(node => node.id)
    return ids.length ? [state + ': ' + ids.join(', ')] : []
  })
  const unknown = nodes.some(item => item.state === 'unknown')
  const requestsRecovery = pendingId || available.some(item => item.next.kind === 'recover' || item.next.kind === 'review-scope')
  return { action: 'continue', ...(goalRecoveryCheck && requestsRecovery ? { goalRecoveryCheck, goalRecoveryMembers: members } : {}), reason: prefix + parts.join('; ') + '.' +
    (unknown ? ' Reconcile unknown nodes from their original delegation receipts before acting on them.' : ''),
    continuation: renderAmuxProtocol('goal-task', 'continuation', {
      goal: source.goalId, revision: String(source.alignmentRevision),
      original: JSON.stringify({ schema: 'agentmux.goal-plan-continuation.v1', goalId: source.goalId,
        alignmentRevision: source.alignmentRevision, planRevision: projection.revision, pendingDecisionId: pendingId, boundaries: goal.alignment?.boundaries, first: { id: first.id, kind: first.next.kind }, nodes })
    }) }
}
