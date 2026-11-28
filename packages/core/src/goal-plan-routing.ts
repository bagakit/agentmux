import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError } from './errors.js'
import { verifyGoalPlanProof } from './agent-creation-authority.js'
import { parseGoalPlanPeerRequest, type GoalPlanPeerRequest } from './goal-plan-proof.js'
import { parseGoalDelegationParams, parseGoalDelegationRpcResult, parseGoalDiscoveryQuery,
  type GoalDelegationsOwner, type GoalDelegationParamsMap, type GoalActivePlanResult, type GoalPlanDiscovery } from './goal-delegation.js'
import type { AgentMuxRpcCallContext, AgentMuxRpcCoreClient, AgentMuxRpcCorePort } from './public-rpc-service.js'
import type { AgentMuxRuntimeOwnerIdentity } from './hosted-client-contract.js'

type Routes = {
  owner: GoalDelegationsOwner
  clients(hostId?: string): Promise<readonly AgentMuxRpcCoreClient[]>
  identity(): Promise<AgentMuxRuntimeOwnerIdentity>
}
type PlanMethod = 'goal.plan' | 'goal.plan.claim' | 'goal.plan.active'
type RemotePlan = { method: 'goal.plan'; params: GoalDelegationParamsMap['goal.plan'] } | GoalPlanPeerRequest

function unavailable(message: string): never { throw new AgentMuxError(message, 'CONTROL_UNAVAILABLE') }
function denied(message: string): never { throw new AgentMuxError(message, 'CONTROL_PERMISSION_DENIED') }

// A transport failure may have no diagnostic. Its issue must still be a valid discovery receipt.
function issueText(value: unknown) {
  return typeof value === 'string' && value.trim() && !value.includes('\0') ? value : undefined
}

function connected(client: AgentMuxRpcCorePort) {
  const owner = client.runtimeOwnerIdentity?.()
  return owner?.availability === 'connected' ? owner : undefined
}

function assertSameConnection(client: AgentMuxRpcCorePort, original: AgentMuxRuntimeOwnerIdentity) {
  const current = connected(client)
  if (current?.runtimeId !== original.runtimeId || current.ownerInstanceId !== original.ownerInstanceId)
    unavailable('The original Ticket connection changed. Keep the original owner and operation for reconciliation.')
}

/** The receiver chooses the Host alias. A peer key alone never grants a work role. */
async function receive(routes: Routes, local: AgentMuxRpcCorePort, context: AgentMuxRpcCallContext, value: unknown) {
  if (context.caller || !context.principal || !['user', 'device'].includes(context.principal.kind))
    denied('A signed Ticket operation requires an authenticated Host connection.')
  if (!value || typeof value !== 'object' || Object.keys(value).some(key => key !== 'request' && key !== 'proof'))
    throw new AgentMuxError('Supply the exact signed Ticket request.', 'INVALID_CONTROL_REQUEST')
  const request = parseGoalPlanPeerRequest(Reflect.get(value, 'request'))
  const owner = await routes.identity()
  const proof = verifyGoalPlanProof(Reflect.get(value, 'proof'), request, await local.agentCreationAuthority(), owner.ownerInstanceId)
  const reverse = (await routes.clients()).filter(scope => scope.hostId !== 'local' &&
    connected(scope.client)?.runtimeId === proof.source.runtimeId)
  const peer = reverse.length === 1 ? reverse[0] : undefined
  if (!peer) unavailable('No unique verified return connection to the Agent’s original Runtime. Check the execution Hosts at the Goal owner.')
  const original = connected(peer.client)
  if (!original || !isDeepStrictEqual(proof.source, await peer.client.agentCreationAuthority()))
    denied('The original Agent signer does not match the configured execution Host.')
  const assertCurrent = async () => {
    context.signal?.throwIfAborted()
    await context.assertCurrent?.()
    const carriers = (await routes.clients(peer.hostId)).filter(item => item.hostId === peer.hostId)
    if (carriers.length !== 1 || carriers[0]!.client !== peer.client)
      unavailable('The original Agent connection changed. Read the same Ticket again.')
    assertSameConnection(peer.client, original)
  }
  await assertCurrent()
  const result = await routes.owner.call(request.method, request.params, { ...context, assertCurrent }, {
    actor: { kind: 'agent', id: proof.agentSessionId }, runId: proof.runId, hostId: peer.hostId, runtimeId: proof.source.runtimeId
  })
  return parseGoalDelegationRpcResult(request.method, result, request.params)
}

async function authenticate(local: AgentMuxRpcCorePort, context: AgentMuxRpcCallContext) {
  if (!context.caller) {
    if (context.principal?.kind !== 'user' || !context.principal.id)
      denied('Read cross-device Ticket work as the original user or authenticated Agent.')
    return { actor: context.principal }
  }
  const { agentSessionId, capability } = context.caller
  const session = await local.authorizeRetainedAgentCaller(capability, agentSessionId)
  if (session.hostId !== 'local' || session.agentSessionId !== agentSessionId)
    denied('Only the original Agent Core can authorize this Ticket request.')
  const { runtimeId } = await local.agentCreationAuthority()
  return { actor: { kind: 'agent' as const, id: agentSessionId }, hostId: 'local', runtimeId, runId: session.run.runId, run: session.run }
}

/** Query one source. Never put the local caller capability or incoming fence on another transport. */
async function remotePlan(request: RemotePlan, peer: AgentMuxRpcCoreClient, local: AgentMuxRpcCorePort,
  actor: Awaited<ReturnType<typeof authenticate>>, context: AgentMuxRpcCallContext) {
  const { client } = peer, target = connected(client)
  if (!target || !client.forwardRpc) unavailable('The Ticket source is not connected. Check this Host and refresh its Tickets.')
  if (request.params.expectedOwner && request.params.expectedOwner.runtimeId !== target.runtimeId)
    throw new AgentMuxError('The selected Host serves a different Runtime. Keep the original Ticket address.', 'CONTROL_REQUEST_CONFLICT')
  const { runtimeId, ownerInstanceId } = target
  const fence = { runtimeId, ownerInstanceId }
  const transport = context.signal ? { signal: context.signal } : {}
  context.signal?.throwIfAborted()
  await context.assertCurrent?.()
  let result: unknown
  if ('run' in actor && actor.run) {
    if (request.method === 'goal.plan' || !local.attestGoalPlanCall || !context.caller)
      denied('The original Agent can discover and claim eligible Tickets. Full remote plan inspection requires the original user.')
    const authority = await client.agentCreationAuthority()
    if (authority.runtimeId !== runtimeId) unavailable('The original Goal signing identity is unconfirmed.')
    const proof = await local.attestGoalPlanCall({ caller: context.caller, expectedRun: actor.run, target: authority, request, ownerInstanceId })
    assertSameConnection(client, target)
    await context.assertCurrent?.()
    result = await client.forwardRpc('goal.plan.peer', { request, proof }, transport, fence)
  } else {
    if (context.caller || request.method === 'goal.plan.claim' || request.method === 'goal.plan.active' && request.params.view === 'claimable')
      denied('Only the original Agent can discover claimable work or claim a Ticket.')
    result = await client.forwardRpc(request.method, request.params, transport, fence)
  }
  assertSameConnection(client, target)
  if (request.method === 'goal.plan.active') {
    const active = parseGoalDelegationRpcResult(request.method, result, request.params)
    if (active.owner.runtimeId !== runtimeId)
      throw new AgentMuxError('The active Ticket receipt belongs to a different Runtime.', 'CONTROL_PROTOCOL_ERROR')
    return active
  }
  const saved = parseGoalDelegationRpcResult(request.method, result, request.params)
  if (request.method === 'goal.plan.claim') {
    const receipt = saved.plan?.history.find(entry => entry.operationId === request.params.operationId)
    if (receipt?.author.kind !== 'agent' || receipt.author.id !== actor.actor.id || receipt.author.runtimeId !== actor.runtimeId)
      throw new AgentMuxError('The original claim has no matching Agent receipt. Reconcile this same operation at its owner.', 'CONTROL_PROTOCOL_ERROR')
  }
  return saved
}

export async function routeGoalPlan(routes: Routes, method: PlanMethod | 'goal.plan.discover' | 'goal.plan.peer',
  value: unknown, context: AgentMuxRpcCallContext) {
  if (context.routeDelegation) denied('Cross-device Ticket operations require a direct execution connection.')
  const locals = (await routes.clients('local')).filter(scope => scope.hostId === 'local')
  if (locals.length !== 1) unavailable('The local Agent owner is unconfirmed. Retain this Ticket and operation.')
  const local = locals[0]!.client
  if (method === 'goal.plan.peer') return receive(routes, local, context, value)
  const actor = await authenticate(local, context)
  if (method !== 'goal.plan.discover') {
    const { hostId, ...params } = parseGoalDelegationParams(method, value)
    if (!hostId || hostId === 'local') throw new AgentMuxError('Choose the exact remote Ticket source.', 'INVALID_CONTROL_REQUEST')
    const peers = (await routes.clients(hostId)).filter(peer => peer.hostId === hostId)
    if (peers.length !== 1) unavailable('The selected Ticket source is not uniquely configured. Check the original Host.')
    return remotePlan({ method, params } as RemotePlan, peers[0]!, local, actor, context)
  }
  const { view } = parseGoalDiscoveryQuery(value)
  if (view === 'claimable' && !context.caller) denied('Use --view manage to inspect Tickets as a person.')
  const sources = new Map<string, AgentMuxRpcCoreClient | undefined>([['local', locals[0]]])
  for (const peer of await routes.clients()) {
    if (peer.hostId !== 'local') sources.set(peer.hostId, sources.has(peer.hostId) ? undefined : peer)
  }
  // A single configured carrier can have aliases. Authenticate and read it once.
  const carriers = new Set<AgentMuxRpcCorePort>()
  const distinct = [...sources].filter(([, peer]) => {
    if (!peer) return true
    if (carriers.has(peer.client)) return false
    carriers.add(peer.client)
    return true
  })
  const results = await Promise.all(distinct.map(async ([hostId, peer]): Promise<GoalPlanDiscovery['sources'][number]> => {
    try {
      if (!peer) unavailable('Multiple connections use this Host ID. Check the original Host.')
      const result = hostId === 'local'
        ? await routes.owner.call('goal.plan.active', { view }, context, actor)
        : await remotePlan({ method: 'goal.plan.active', params: { view } }, peer, local, actor, context) as GoalActivePlanResult
      return { hostId, result }
    } catch (error) {
      context.signal?.throwIfAborted()
      return { hostId, issue: {
        code: (error instanceof AgentMuxError ? issueText(error.code) : undefined) ?? 'CONTROL_UNAVAILABLE',
        message: (error instanceof Error ? issueText(error.message) : undefined) ?? 'Refresh this source to check its original Tickets.',
      } }
    }
  }))
  const seen = new Set<string>()
  return { view, sources: results.filter(source => {
    if ('issue' in source) return true
    const { runtimeId, namespace } = source.result.owner
    const key = JSON.stringify([runtimeId, namespace])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }) }
}
