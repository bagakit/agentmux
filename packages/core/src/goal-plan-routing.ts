import { isDeepStrictEqual } from 'node:util'
import { verifyGoalTicketProof } from '@agentmux/demand/goal-ticket-crypto'
import { AgentMuxError } from './errors.js'
import { AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS } from './control.js'
import { observeRead } from './observation-read.js'
import { verifyGoalPlanProof } from './agent-creation-authority.js'
import { parseGoalPlanPeerRequest, type GoalPlanPeerRequest, type GoalPlanProof } from './goal-plan-proof.js'
import { parseGoalDelegationParams, parseGoalDelegationRpcResult, parseGoalDiscoveryQuery,
  type GoalDelegationsOwner, type GoalDelegationParamsMap, type GoalActivePlanResult, type GoalPlanDiscovery } from './goal-delegation.js'
import type { AgentMuxRpcCallContext, AgentMuxRpcCoreClient, AgentMuxRpcCorePort } from './public-rpc-service.js'
import type { AgentMuxRuntimeOwnerIdentity } from './hosted-client-contract.js'

type Routes = {
  owner: GoalDelegationsOwner
  clients(hostId?: string): Promise<readonly AgentMuxRpcCoreClient[]>
  identity(): Promise<AgentMuxRuntimeOwnerIdentity>
}
type PlanMethod = 'goal.plan' | GoalPlanPeerRequest['method']
type RemotePlan = { method: 'goal.plan'; params: GoalDelegationParamsMap['goal.plan'] } | GoalPlanPeerRequest

function unavailable(message: string): never { throw new AgentMuxError(message, 'CONTROL_UNAVAILABLE') }
function denied(message: string): never { throw new AgentMuxError(message, 'CONTROL_PERMISSION_DENIED') }

// A transport failure may have no diagnostic. Its issue must still be a valid discovery receipt.
function issueText(value: unknown) {
  return typeof value === 'string' && value.trim() && !value.includes('\0') ? value : undefined
}

function issue(error: unknown) {
  return {
    code: (error instanceof AgentMuxError ? issueText(error.code) : undefined) ?? 'CONTROL_UNAVAILABLE',
    message: (error instanceof Error ? issueText(error.message) : undefined) ?? 'Refresh this source to check its original Tickets.',
  }
}

// Give each established control read its own observation window. A signed
// discovery includes admission, a return identity check and the active read.
// No deadline is applied to a claim, its receipt or a shared connection.
async function observe<T>(context: AgentMuxRpcCallContext, read: (signal: AbortSignal) => Promise<T>, steps = 1) {
  context.signal?.throwIfAborted()
  const controller = new AbortController()
  const signal = context.signal ? AbortSignal.any([controller.signal, context.signal]) : controller.signal
  const timer = setTimeout(() => controller.abort(new AgentMuxError(
    'Ticket observation timed out. The source is unconfirmed. Refresh this source or read it directly.', 'CONTROL_TIMEOUT'
  )), steps * AGENTMUX_CONTROL_REQUEST_TIMEOUT_MS)
  try { return await observeRead(read(signal), signal) }
  finally { clearTimeout(timer) }
}

async function prepareSources(routes: Routes, context: AgentMuxRpcCallContext) {
  if (!routes.owner.preparePlanSources) return
  try {
    const message = await observe(context, () => routes.owner.preparePlanSources!())
    if (message) return issue(new Error(message + ' Check the original Host configuration and refresh.'))
  } catch (error) {
    context.signal?.throwIfAborted()
    return issue(error)
  }
}

function byHost(peers: readonly AgentMuxRpcCoreClient[]) {
  const sources = new Map<string, AgentMuxRpcCoreClient | undefined>()
  for (const peer of peers) {
    if (peer.hostId !== 'local') sources.set(peer.hostId, sources.has(peer.hostId) ? undefined : peer)
  }
  return sources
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
  if (request.method === 'goal.plan.active' && context.openingSignal) context = { ...context, signal: context.openingSignal }
  const owner = await routes.identity()
  const proof = verifyGoalPlanProof(Reflect.get(value, 'proof'), request, await local.agentCreationAuthority(), owner.ownerInstanceId)
  const configurationIssue = await prepareSources(routes, context)
  const reverse = byHost(await routes.clients())
  const verified = new Map<AgentMuxRpcCorePort, Promise<AgentMuxRuntimeOwnerIdentity>>()
  const candidates = [...reverse.values()].flatMap(peer => {
    if (!peer) return []
    const { client } = peer
    if (verified.has(client)) return [peer]
    const original = connected(client)
    if (original?.runtimeId !== proof.source.runtimeId) return []
    verified.set(client, observe(context, async signal => {
      const signer = await client.agentCreationAuthority({ signal })
      assertSameConnection(client, original)
      if (!isDeepStrictEqual(proof.source, signer))
        denied('The original Agent signer does not match the configured execution Host.')
      return original
    }))
    return [peer]
  })
  const checks = await Promise.allSettled(candidates.map(peer => verified.get(peer.client)!))
  context.signal?.throwIfAborted()
  const aliases = candidates.filter((_, i) => checks[i]!.status === 'fulfilled')
  const peer = aliases[0]
  if (!peer) {
    const failed = checks.find(result => result.status === 'rejected')
    if (failed) throw failed.reason
    unavailable(configurationIssue?.message ?? 'No verified return connection to the Agent’s original Runtime. Check the execution Hosts at the Goal owner.')
  }
  const original = await verified.get(peer.client)!
  const assertCurrent = async () => {
    context.signal?.throwIfAborted()
    await context.assertCurrent?.()
    const current = byHost(await routes.clients())
    if (aliases.some(alias => current.get(alias.hostId)?.client !== alias.client))
      unavailable('The original Agent connection changed. Read the same Ticket again.')
    for (const client of new Set(aliases.map(alias => alias.client))) assertSameConnection(client, original)
  }
  await assertCurrent()
  const result = await routes.owner.call(request.method, request.params, { ...context, assertCurrent }, {
    actor: { kind: 'agent', id: proof.agentSessionId }, runId: proof.runId, hostId: peer.hostId, runtimeId: proof.source.runtimeId,
    verifiedHostIds: aliases.map(alias => alias.hostId)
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
  actor: Awaited<ReturnType<typeof authenticate>>, context: AgentMuxRpcCallContext, discoveryProofs?: Map<string, GoalPlanProof>) {
  const { client } = peer, target = connected(client)
  if (!target || !client.forwardRpc) unavailable('The Ticket source is not connected. Check this Host and refresh its Tickets.')
  if (request.params.expectedOwner && request.params.expectedOwner.runtimeId !== target.runtimeId)
    throw new AgentMuxError('The selected Host serves a different Runtime. Keep the original Ticket address.', 'CONTROL_REQUEST_CONFLICT')
  const { runtimeId, ownerInstanceId } = target
  const fence = { runtimeId, ownerInstanceId }
  const transport = context.signal ? { signal: context.signal } : {}
  context.signal?.throwIfAborted()
  await context.assertCurrent?.()
  let result: unknown, fingerprint: string | undefined
  if ('run' in actor && actor.run) {
    if (request.method === 'goal.plan' || !local.attestGoalPlanCall || !context.caller)
      denied('The original Agent can discover and claim eligible Tickets. Full remote plan inspection requires the original user.')
    const authority = await client.agentCreationAuthority(transport)
    context.signal?.throwIfAborted()
    if (authority.runtimeId !== runtimeId) unavailable('The original Goal signing identity is unconfirmed.')
    fingerprint = authority.fingerprint
    // Only a single discovery may reuse its read proof on an equivalent
    // carrier. The signed destination, instance, actor and request stay fixed.
    const key = discoveryProofs && JSON.stringify([runtimeId, ownerInstanceId, authority.publicKey, authority.fingerprint])
    const proof = (key ? discoveryProofs?.get(key) : undefined) ??
      await local.attestGoalPlanCall({ caller: context.caller, expectedRun: actor.run, target: authority, request, ownerInstanceId })
    if (key) discoveryProofs?.set(key, proof)
    assertSameConnection(client, target)
    await context.assertCurrent?.()
    context.signal?.throwIfAborted()
    result = await client.forwardRpc('goal.plan.peer', { request, proof }, transport, fence)
  } else {
    if (context.caller || request.method === 'goal.plan.review-request' || request.method === 'goal.plan.claim' || request.method === 'goal.plan.active' && request.params.view === 'claimable')
      denied('Only the original Agent can discover claimable work or claim a Ticket.')
    result = await client.forwardRpc(request.method, request.params, transport, fence)
  }
  assertSameConnection(client, target)
  if (request.method === 'goal.plan.review-request') {
    const saved = parseGoalDelegationRpcResult(request.method, result, request.params)
    if (!fingerprint || saved.reviewer.agentSessionId !== actor.actor.id || saved.reviewer.runtimeId !== actor.runtimeId || saved.reviewer.runId !== actor.runId)
      throw new AgentMuxError('The review receipt belongs to another Agent or Run. Reconcile the original operation.', 'CONTROL_PROTOCOL_ERROR')
    if (saved.review?.completion) {
      try {
        verifyGoalTicketProof(saved.review.completion, { fingerprint, goalId: saved.goalId, hash: saved.review.completion.hash })
      } catch {
        throw new AgentMuxError('The original Goal completion signature is unconfirmed. Read the same review request again.', 'CONTROL_PROTOCOL_ERROR')
      }
    }
    return saved
  }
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
  if ((method === 'goal.plan.discover' || method === 'goal.plan.active') && context.openingSignal)
    context = { ...context, signal: context.openingSignal }
  if (context.routeDelegation) denied('Cross-device Ticket operations require a direct execution connection.')
  const locals = (await routes.clients('local')).filter(scope => scope.hostId === 'local')
  if (locals.length !== 1) unavailable('The local Agent owner is unconfirmed. Retain this Ticket and operation.')
  const local = locals[0]!.client
  if (method === 'goal.plan.peer') return receive(routes, local, context, value)
  const actor = await authenticate(local, context)
  if (method === 'goal.plan.review-request') {
    if (!context.caller) denied('Only the assigned Agent can use a workflow review request.')
    const input = parseGoalDelegationParams(method, value)
    if (!input.hostId || input.hostId === 'local')
      return parseGoalDelegationRpcResult(method, await routes.owner.call(method, input, context, actor), input)
  }
  if (method !== 'goal.plan.discover') {
    const { hostId, ...params } = parseGoalDelegationParams(method, value)
    if (!hostId || hostId === 'local') throw new AgentMuxError('Choose the exact remote Ticket source.', 'INVALID_CONTROL_REQUEST')
    const peers = (await routes.clients(hostId)).filter(peer => peer.hostId === hostId)
    if (peers.length !== 1) unavailable('The selected Ticket source is not uniquely configured. Check the original Host.')
    return remotePlan({ method, params } as RemotePlan, peers[0]!, local, actor, context)
  }
  const { view } = parseGoalDiscoveryQuery(value)
  if (view === 'claimable' && !context.caller) denied('Use --view manage to inspect Tickets as a person.')
  type Source = GoalPlanDiscovery['sources'][number]
  const source = async (hostId: string, read: () => Promise<GoalActivePlanResult | undefined>): Promise<Source | undefined> => {
    try {
      const result = await read()
      return result && { hostId, result }
    } catch (error) {
      context.signal?.throwIfAborted()
      return { hostId, issue: issue(error) }
    }
  }
  const localRead = source('local', () => observe(context, signal =>
    routes.owner.call('goal.plan.active', { view }, { ...context, signal }, actor), 3))
  const remoteReads = async () => {
    const configurationIssue = await prepareSources(routes, context)
    let peers: readonly AgentMuxRpcCoreClient[]
    try { peers = await observe(context, () => routes.clients()) }
    catch (error) {
      context.signal?.throwIfAborted()
      return { results: [], configurationIssue: issue(error) }
    }
    const carriers = new Set<AgentMuxRpcCorePort>()
    const reads = new Map<string, Promise<GoalActivePlanResult | undefined>>()
    const proofs = new Map<string, GoalPlanProof>()
    const results = await Promise.all([...byHost(peers)].map(([hostId, peer]) => source(hostId, async () => {
      if (!peer) unavailable('Multiple connections use this Host ID. Check the original Host.')
      const { client } = peer
      if (carriers.has(client)) return
      carriers.add(client)
      if (!connected(client) && client.readRuntimeOwnerIdentity)
        await observe(context, signal => client.readRuntimeOwnerIdentity!({ signal }))
      const target = connected(client)
      if (!target || !client.forwardRpc) unavailable('The Ticket source is not connected. Check this Host and refresh its Tickets.')
      const key = JSON.stringify([target.runtimeId, target.ownerInstanceId])
      // Independent clients can serve a single fenced owner. Reuse a successful
      // read; a failed observation cannot hide a healthy alternate read path.
      const previous = reads.get(key)
      const read = async () => {
        assertSameConnection(client, target)
        return await observe(context, signal => remotePlan({ method: 'goal.plan.active', params: { view } },
          peer, local, actor, { ...context, signal }, proofs) as Promise<GoalActivePlanResult>, 3)
      }
      const current = previous ? previous.then(() => undefined, read) : read()
      reads.set(key, current)
      return await current
    })))
    return { results, configurationIssue }
  }
  const [here, { results, configurationIssue }] = await Promise.all([localRead, remoteReads()])
  const seen = new Set<string>()
  const sources = [here, ...results].filter((source): source is Source => {
    if (!source) return false
    if ('issue' in source) return true
    const { runtimeId, namespace } = source.result.owner
    const key = JSON.stringify([runtimeId, namespace])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return { view, sources, ...(configurationIssue ? { configurationIssue } : {}) }
}
