import { AgentMuxError } from './errors.js'
import { parseGoalDelegationParams, type GoalDelegationParamsMap } from './goal-delegation.js'
import { parseHostRouteIdentity, type HostRouteIdentity } from './host-route.js'
import { rpcRecord, rpcString } from './rpc-data.js'

export type GoalPlanPeerRequest =
  | { method: 'goal.plan.active'; params: GoalDelegationParamsMap['goal.plan.active'] }
  | { method: 'goal.plan.review-request'; params: GoalDelegationParamsMap['goal.plan.review-request'] }
  | { method: 'goal.plan.claim'; params: GoalDelegationParamsMap['goal.plan.claim'] }

export type GoalPlanProof = {
  schema: 'agentmux.goal-plan-call.v1'
  purpose: 'goal-plan-call'
  source: HostRouteIdentity
  target: HostRouteIdentity
  ownerInstanceId: string
  agentSessionId: string
  runId: string
  method: GoalPlanPeerRequest['method']
  requestDigest: string
  signature: string
}
export type GoalPlanPeerCall = { request: GoalPlanPeerRequest; proof: GoalPlanProof }

/** Only the ingress selects a route. A peer always acts at its own Goal store. */
export function parseGoalPlanPeerRequest(value: unknown): GoalPlanPeerRequest {
  const { method, params } = rpcRecord(value, ['method', 'params'])
  if (Object.hasOwn(rpcRecord(params), 'hostId'))
    throw new AgentMuxError('An original Goal request cannot select a second Host.', 'INVALID_CONTROL_REQUEST')
  if (method === 'goal.plan.review-request') return { method, params: parseGoalDelegationParams(method, params) }
  if (method === 'goal.plan.active') return { method, params: parseGoalDelegationParams(method, params) }
  if (method === 'goal.plan.claim') {
    const claim = parseGoalDelegationParams(method, params)
    if (!claim.expectedOwner) throw new AgentMuxError('Claim at the original Goal Runtime and namespace.', 'INVALID_CONTROL_REQUEST')
    return { method, params: claim }
  }
  throw new AgentMuxError('This Agent proof covers only active work, self-claims and assigned review requests.', 'CONTROL_PERMISSION_DENIED')
}

export function parseGoalPlanProof(value: unknown): GoalPlanProof {
  const p = rpcRecord(value, ['schema', 'purpose', 'source', 'target', 'ownerInstanceId', 'agentSessionId', 'runId',
    'method', 'requestDigest', 'signature'], 'GOAL_PLAN_PROOF_INVALID')
  const source = parseHostRouteIdentity(p.source), target = parseHostRouteIdentity(p.target)
  if (p.schema !== 'agentmux.goal-plan-call.v1' || p.purpose !== 'goal-plan-call' || source.runtimeId === target.runtimeId ||
      (p.method !== 'goal.plan.active' && p.method !== 'goal.plan.claim' && p.method !== 'goal.plan.review-request') ||
      typeof p.requestDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(p.requestDigest) ||
      typeof p.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/u.test(p.signature))
    throw new AgentMuxError('Invalid original Agent proof for this Goal operation.', 'GOAL_PLAN_PROOF_INVALID')
  return { schema: p.schema, purpose: p.purpose, source, target, method: p.method, requestDigest: p.requestDigest,
    ownerInstanceId: rpcString(p.ownerInstanceId, 'Goal owner instance'), agentSessionId: rpcString(p.agentSessionId, 'Original Agent Session'),
    runId: rpcString(p.runId, 'Original Agent Run'), signature: p.signature }
}
