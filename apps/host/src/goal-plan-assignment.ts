import { AgentMuxError, type AgentMuxRpcCallContext } from '@agentmux/core'
import type { GoalDelegationAuthority, GoalDelegationParamsMap } from '@agentmux/core/goal-delegation'
import type { DemandStore } from '@agentmux/demand'
import type { GoalPlanAssignmentChange, GoalPlanOwner } from '@agentmux/demand/goal-plan'
import { goalPlanWorkRoles, type GoalPlanWorkRole } from '@agentmux/demand/relations'
import type { GoalRuntimePort } from './goal-runtime.js'

type Runtime = Partial<Pick<GoalRuntimePort, 'locateGoalAgentHost'>>
type Request = GoalDelegationParamsMap['goal.plan.assignment' | 'goal.plan.claim']

function denied(message: string): never { throw new AgentMuxError(message, 'CONTROL_PERMISSION_DENIED') }

function originalHost(runtime: Runtime, sessionId: string, expectedHost?: string, verifiedHostIds?: readonly string[]): string {
  if (!runtime.locateGoalAgentHost) throw new AgentMuxError('The original Goal Agent Host is unconfirmed. Retain its Goal and read its original Session.', 'CONTROL_UNAVAILABLE')
  return runtime.locateGoalAgentHost(sessionId, expectedHost, verifiedHostIds)
}

function roleHost(role: GoalPlanWorkRole | undefined, authority: GoalDelegationAuthority) {
  const bound = role?.supervisor ? role.supervisor.hosts[0] : role?.assignee?.bindings[0]?.hostId
  return bound && authority.verifiedHostIds?.includes(bound) ? bound : authority.hostId
}

export function assertPlanWorkRole(role: GoalPlanWorkRole | undefined, claiming: boolean, authority: GoalDelegationAuthority, runtime: Runtime): void {
  const { actor, runtimeId, verifiedHostIds } = authority
  const hostId = roleHost(role, authority)
  if (actor.kind !== 'agent') {
    if (claiming) denied('Only an authenticated Agent can claim a node for itself.')
    return
  }
  if (!hostId || !runtimeId) throw new AgentMuxError('The authenticated Agent Host or Runtime is unconfirmed. Read its original Session.', 'CONTROL_UNAVAILABLE')
  if (role?.supervisorRuntimes.includes(runtimeId) || claiming && role?.assigneeRuntimes.includes(runtimeId)) return
  const original = () => {
    const host = originalHost(runtime, actor.id, undefined, verifiedHostIds)
    return host === hostId || verifiedHostIds?.includes(host)
  }
  if (role?.supervisor) {
    const { hosts, runtimes } = role.supervisor
    if ((hosts.length ? hosts.length === 1 && hosts[0] === hostId : original()) &&
        (!runtimes.length || runtimes.length === 1 && runtimes[0] === runtimeId)) return
    denied('This action belongs to the original Supervisor Host and Runtime.')
  }
  if (!claiming) denied('Only this Goal’s current Supervisor or a person can manage its plan.')
  if (!role?.assignee) denied('A related Session has no work role. Claiming requires this Goal’s current Supervisor or assignee.')
  const matchesOriginal = role.assignee.bindings.every(binding => binding.hostId === hostId && (binding.runtimeId === null || binding.runtimeId === runtimeId))
  if (!matchesOriginal || !original()) denied('This claim belongs to the original assignee Host and Runtime.')
}

/** This writes the plan only. Starting a delegation still requires its own explicit action. */
export async function changeGoalPlanAssignment(demands: DemandStore, runtime: Runtime, request: Request,
  context: AgentMuxRpcCallContext, authority: GoalDelegationAuthority, owner?: GoalPlanOwner): Promise<void> {
  const change: GoalPlanAssignmentChange = { nodeId: request.nodeId, assignment: 'assignment' in request ? request.assignment : { kind: 'claim' } }
  context.signal?.throwIfAborted()
  // Alias order is not a saved assignment. Keep the original receipt's exact
  // Host on replay, and recheck any current binding inside the transaction.
  if ('claimToken' in request && authority.verifiedHostIds && authority.verifiedHostIds.length > 1) {
    const saved = await demands.get(request.goalId, { activity: 'latest' })
    const prior = saved?.plan?.history.find(entry => entry.operationId === request.operationId)?.author.hostId
    const selected = prior ?? (saved && roleHost(goalPlanWorkRoles(saved).get(authority.actor.id), authority))
    if (selected && authority.verifiedHostIds.includes(selected)) authority = { ...authority, hostId: selected }
  }
  await context.assertCurrent?.()
  await demands.changePlanAssignment(request.goalId, 'claimToken' in request ? request.claimToken : request.expectedRevision, request.operationId, change,
    { ...authority.actor, ...(authority.hostId ? { hostId: authority.hostId } : {}), ...(authority.runtimeId ? { runtimeId: authority.runtimeId } : {}) }, current => {
      context.signal?.throwIfAborted()
      const role = authority.actor.kind === 'agent' ? goalPlanWorkRoles(current).get(authority.actor.id) : undefined
      assertPlanWorkRole(role, change.assignment.kind === 'claim', authority, runtime)
      if (roleHost(role, authority) !== authority.hostId)
        denied('The original assignee binding changed. Read this Ticket and its original assignment again.')
      if (change.assignment.kind === 'assign') {
        const target = change.assignment.executor
        if (originalHost(runtime, target.agentSessionId, target.hostId) !== target.hostId)
          throw new AgentMuxError('The selected executor has no confirmed identity at this Host. Read its original Session.', 'CONTROL_UNAVAILABLE')
      }
    }, owner)
}
