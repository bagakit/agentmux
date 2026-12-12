import { AgentMuxError, observeRead, type AgentMuxRpcCallContext } from '@agentmux/core'
import { AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS } from '@agentmux/core/control'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { goalDispatchSource, type GoalDelegationAuthority, type GoalDelegationParamsMap } from '@agentmux/core/goal-delegation'
import { deriveObjectId } from '@agentmux/core/object-id'
import { latestDemandProgress, type Demand } from '@agentmux/demand'
import { delegationWorkerHostId, goalAllowsDelegation, originalDelegationIntent, type DemandDelegationIntent } from '@agentmux/demand/delegations'
import { goalTicketStep } from '@agentmux/demand/goal-patrol'
import { goalTicketTask, goalWorkflowBusySessions, projectGoalPlan } from '@agentmux/demand/goal-plan'
import { goalPlanWorkRoles } from '@agentmux/demand/relations'
import { assertPlanWorkRole } from './goal-plan-assignment.js'
import { isGoalSupervisor } from './goal-supervisor-identity.js'
import type { GoalAdvancePort } from './goal-advance-observer.js'
import type { GoalRuntimePort } from './goal-runtime.js'

type Runtime = Pick<GoalRuntimePort, 'resolveGoalAgent' | 'locateGoalAgentHost' | 'goalHostRuntimeId'>
type Request = GoalDelegationParamsMap['goal.plan.dispatch']

/** Select within the Goal only. The original delegation transaction owns admission and delivery. */
export async function workflowDispatch(goal: Demand | null, input: Request, authority: GoalDelegationAuthority,
  context: AgentMuxRpcCallContext, runtime: Partial<Runtime>, inputClear: GoalAdvancePort['inputClear'] | undefined) {
  const { actor, hostId, runId } = authority
  if (!goal || actor.kind !== 'agent' || !hostId || !runId || !authority.runtimeId || !await isGoalSupervisor(goal, authority, runtime))
    throw new AgentMuxError('Dispatch requires the current original Goal Supervisor.', 'CONTROL_PERMISSION_DENIED')
  const { operationId, workflowLoopId, nodeId } = input
  const sourceMessageId = goalDispatchSource(input)
  const saved = goal.delegations?.find(attempt => attempt.operationId === operationId)
  if (saved) {
    if (saved.sourceMessageId !== sourceMessageId || saved.workflowLoopId !== workflowLoopId || saved.planNodeId !== nodeId ||
        saved.ownerAgentSessionId !== actor.id || saved.hostId !== hostId)
      throw new AgentMuxError('The saved operation names a different Ticket, revision or continuation. Inspect the original attempt.', 'CONTROL_REQUEST_CONFLICT')
    return { intent: originalDelegationIntent(saved), workerRuntimeId: saved.runtimeIdentity?.workerRuntimeId }
  }
  const { plan, alignment } = goal
  if (!plan || plan.revision !== input.expectedRevision || !alignment?.confirmedAt)
    throw new AgentMuxError('Read the current plan revision and confirmed criteria before dispatch.', 'CONTROL_REQUEST_CONFLICT')
  const projection = projectGoalPlan(plan, goal.delegations ?? [], alignment.criteria, undefined, alignment.revision)
  const row = projection.nodes.find(item => item.node.id === nodeId)
  const step = row && goalTicketStep(goal, row, latestDemandProgress(goal))
  if (!row || !row.predecessors || !step || !['assign', 'dispatch', 'rework'].includes(step.kind))
    throw new AgentMuxError('This Ticket is not ready for dispatch. Inspect its claim, dependencies and original attempt.', 'CONTROL_REQUEST_CONFLICT')
  const { node, delegation, review } = row
  const bound = node.executor ?? (delegation && { hostId: delegationWorkerHostId(delegation), agentSessionId: delegation.workerAgentSessionId })
  const owner = { hostId, agentSessionId: actor.id }
  const busy = goalWorkflowBusySessions(projection)
  const roles = goalPlanWorkRoles(goal)
  const candidates = bound ? [bound.agentSessionId] : [...roles.keys()].filter(id => id !== actor.id && roles.get(id)?.assignee)
  const { resolveGoalAgent, goalHostRuntimeId, inputClear: clear } = observers(runtime, inputClear)
  const available = async (agentSessionId: string, signal: AbortSignal) => {
    if (busy.has(agentSessionId)) throw Error('another Ticket is in flight')
    const workerHostId = runtime.locateGoalAgentHost?.(agentSessionId, bound?.hostId)
    if (!workerHostId || !goalAllowsDelegation(goal, owner, { hostId: workerHostId, agentSessionId })) throw Error('no eligible worker binding')
    const runtimeId = await readWorker(goalHostRuntimeId(workerHostId), signal)
    assertPlanWorkRole(roles.get(agentSessionId), true, { actor: { kind: 'agent', id: agentSessionId }, hostId: workerHostId, runtimeId }, runtime)
    signal.throwIfAborted()
    return await availableWorker(resolveGoalAgent, clear, agentSessionId, workerHostId, runtimeId, signal)
  }
  const worker = await firstAvailable(candidates, available, context.signal)
  await context.assertCurrent?.()
  const task = goalTicketTask(node, id => alignment.criteria.find(c => c.id === id))
  const intent: DemandDelegationIntent = { operationId, sourceMessageId, workflowLoopId, planNodeId: node.id, hostId,
    ownerAgentSessionId: actor.id, ownerRunId: runId, workerAgentSessionId: worker.agentSessionId, workerRunId: worker.runId,
    workerHostId: worker.hostId, alignmentRevision: alignment.revision, criterionIds: node.criterionIds,
    threadId: delegation?.threadId ?? deriveObjectId('goal-ticket-thread', sourceMessageId),
    text: renderAmuxProtocol('goal-task', 'ticket-dispatch', { ticket: JSON.stringify({ title: node.title, ...task,
      ...(row.recheck ? { recheck: { ...row.recheck, explanation: plan.history.find(entry => entry.operationId === row.recheck!.operationId)?.explanation } } : {}),
      ...(review ? { requestedChanges: { note: review.note, check: review.check } } : {}) }) }) }
  return { intent, workerRuntimeId: worker.runtimeId }
}

function observers(runtime: Partial<Runtime>, inputClear: GoalAdvancePort['inputClear'] | undefined) {
  const { resolveGoalAgent, goalHostRuntimeId } = runtime
  if (!resolveGoalAgent || !goalHostRuntimeId || !inputClear)
    throw new AgentMuxError('The original execution or input observer is unavailable. Retain the Ticket.', 'CONTROL_UNAVAILABLE')
  return { resolveGoalAgent, goalHostRuntimeId, inputClear }
}

// Bound only the individual identity or status read. Desktop owns its input check's own deadline.
function readWorker<T>(read: Promise<T>, signal: AbortSignal) {
  return observeRead(read, AbortSignal.any([signal, AbortSignal.timeout(AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS)]))
}

async function availableWorker(resolveGoalAgent: Runtime['resolveGoalAgent'], inputClear: GoalAdvancePort['inputClear'],
  agentSessionId: string, workerHostId: string, runtimeId: string, signal: AbortSignal) {
  const { status } = await readWorker(resolveGoalAgent(agentSessionId, workerHostId, { inspectAssignmentOpportunity: true }), signal)
  const { session, assignmentOpportunity } = status
  if (assignmentOpportunity === 'turn-end' || assignmentOpportunity === 'none')
    throw Error('no automatic idle notification (' + assignmentOpportunity + '), use explicit delegation and check the original Inbox')
  if (assignmentOpportunity !== 'idle-queue') throw Error('message opportunity ' + (assignmentOpportunity ?? 'unconfirmed'))
  const target = { hostId: workerHostId, agentSessionId, runtimeId, runId: session.run.runId, providerId: session.providerId, workspacePath: session.workspacePath }
  if (!await inputClear(target, signal)) throw Error('draft, queue or input observation pending')
  return target
}

/** Only needed on a later retry when the original journal confirms the first send never happened. */
export async function checkUnsubmittedWorker(intent: DemandDelegationIntent, runtime: Partial<Runtime>,
  inputClear: GoalAdvancePort['inputClear'] | undefined, signal?: AbortSignal) {
  const hostId = delegationWorkerHostId(intent)
  const { resolveGoalAgent, goalHostRuntimeId, inputClear: clear } = observers(runtime, inputClear)
  const target = await firstAvailable([intent.workerAgentSessionId], async (id, active) => {
    const runtimeId = await readWorker(goalHostRuntimeId(hostId), active)
    return await availableWorker(resolveGoalAgent, clear, id, hostId, runtimeId, active)
  }, signal)
  if (target.runId !== intent.workerRunId)
    throw new AgentMuxError('The original worker Run changed before its first submission. Inspect the retained attempt.', 'CONTROL_REQUEST_CONFLICT')
}

// Limit independent read probes. No timed-out read can reserve a slot or submit input.
async function firstAvailable<T>(ids: string[], inspect: (id: string, signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const stop = new AbortController()
  const active = signal ? AbortSignal.any([stop.signal, signal]) : stop.signal
  const issues: string[] = []
  const pending = ids.values()
  const probe = async () => {
    for (const id of pending) {
      active.throwIfAborted()
      try { return await inspect(id, active) }
      catch (error) { if (issues.length < 4) issues.push(id + ': ' + (error instanceof Error ? error.message : String(error))) }
    }
    throw Error('no available assignee')
  }
  try {
    return await observeRead(Promise.any(Array.from({ length: Math.min(ids.length, 4) }, probe)), active)
  } catch {
    signal?.throwIfAborted()
    throw new AgentMuxError('No confirmed free executor for this Ticket. Continue independent work and retry. ' +
      (issues.join(', ') || 'Check Goal assignees.'), 'CONTROL_UNAVAILABLE')
  } finally { stop.abort() }
}
