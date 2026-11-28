import { afterEach, expect, it, vi } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as core from '@agentmux/core'
import { connectHostedAgentMux, type AgentMuxHostedClient } from '@agentmux/core/hosted'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { hashAgentCapability } from '../../../packages/core/src/agent-capability.js'
import { AgentMuxHostedRuntimeService } from '../../../packages/core/src/hosted-runtime-service.js'
import { MOTE_GROUP_THREAD_CALL, MOTE_GROUP_THREAD_DISCUSSION_CLAIM, type MoteGroupThreadCall } from '../../../packages/core/src/mote/group-thread-call.js'
import { runSourceObjectCli } from '../../../packages/core/test/helpers/source-object-cli.js'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { groupStableId, MoteGroupStore } from '../src/mote-group-store.js'
import { createMoteChatAgents } from '../src/mote-chat-agents.js'
import { createHostMoteGroups } from '../src/mote-group.js'
import { createMoteGroupMemberOrigin } from '../src/mote-group-member-origin.js'
import { groupDiscussionOriginRef } from '../src/mote-group-discussion.js'
import { SCRATCH_WORKSPACE_ID } from '../src/mote-topic-model.js'
import { homeZoneId } from '../src/mote-model.js'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  try { for (const close of cleanup.splice(0).reverse()) await close() }
  finally { vi.restoreAllMocks(); vi.unstubAllEnvs() }
})

/** Actual isolated Core gateways, Unix RPC, Group owner and Input journals.
 * The fixture provides a deterministic Mote resource and substitutes native launch/input I/O. */
async function owner(runtimeId: string, port: (edge: string) => core.HostRouteTransport, otherSpaceIds: readonly string[] = []) {
  const created = vi.fn()
  const sends = vi.fn(async (_body: string, _key: unknown) => ({ outcome: 'admitted' as const, turnId: runtimeId + '-turn-' + sends.mock.calls.length }))
  const prepareNativeInput: NonNullable<core.AgentProvider['prepareNativeInput']> = async (_context, input) => ({
    plan: { kind: 'native-rpc', protocolId: 'fixture-native', actorId: 'fixture-actor',
      sourceId: JSON.stringify(['codex', input.nativeSessionId]), threadId: input.nativeSessionId, operation: 'start-or-steer' },
    assertCurrent: async () => {}, send: sends, dispose: async () => {}
  })
  const providers = core.BUILT_IN_AGENT_PROVIDERS.map(provider => provider.id === 'codex' ? { ...provider, prepareNativeInput } : provider)
  let authority!: core.AgentMuxCreationAuthority
  const f = await rpcOwnerFixture(['same-agent'], core, undefined, root => {
    authority = new core.AgentMuxCreationAuthority({ stateDirectory: join(root, 'route'), runtimeId })
    return { creationAuthority: authority, providers }
  })
  cleanup.push(f.close)
  let client = f.client
  const identity = await authority.identity()
  const workspace = { id: SCRATCH_WORKSPACE_ID, hostId: 'local', name: 'Original Motes', path: f.root }
  const configurationPath = join(f.root, 'configuration.json')
  await writeFile(configurationPath, JSON.stringify({ workspaces: [workspace] }))
  const target = { spaceId: 'same-mote', zoneId: homeZoneId('same-mote'),
    expectedResource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path } }
  f.inner.kernel.status = vi.fn(async (id: string) => ({ ...f.run(id), pid: 700001 }))
  const agents = createMoteChatAgents({
    clients: () => [{ hostId: 'local', client }],
    resources: {
      async read(input) {
        expect(input.expectedResource).toEqual(target.expectedResource)
        if (input.spaceId !== target.spaceId && !otherSpaceIds.includes(input.spaceId))
          throw new core.AgentMuxError('The original fixture Mote was not found.', 'MOTE_CHAT_TARGET_UNCONFIRMED')
        return { workspace, topic: { id: input.spaceId, directoryPath: f.root, physicalDirectoryPath: f.root, topicPath: 'topic.md',
          title: runtimeId, summary: '', kind: 'mote', collaborators: [],
          quickMode: { status: 'saved', version: 'original-version', defaults: { executorId: 'codex' } } } }
      },
      async prepare(_target, selected) { return { absolutePath: f.root, snapshot: selected.topic, identityPath: f.root, identityCreated: false, prompt: 'Original Mote setup', optionalContext: [] } }
    },
    executors: {
      resolve: async () => ({ providerId: 'codex', launch: { injectAgentMuxGuide: true } }),
      async create(prepared) {
        const { agentSessionId, createOperationId } = prepared.input
        created(agentSessionId, createOperationId)
        await f.store.compareAndSwap(null, { kind: 'agent', hostId: 'local', agentSessionId: agentSessionId!,
          providerId: 'codex', executorId: 'codex', workspacePath: f.root, run: { runId: 'run-' + agentSessionId },
          retiredRuns: [], capabilityHash: hashAgentCapability(f.capability), hookBindingId: 'original-hook', hookToken: 'private-fixture',
          nativeActor: { protocolId: 'fixture-native', actorId: 'fixture-actor', lifecycleOperationId: 'original-lifecycle', token: 'a'.repeat(64), launch: { command: 'codex', args: [] } },
          nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: runtimeId + '-' + agentSessionId },
          creation: { createOperationId: createOperationId!, intentDigest: 'a'.repeat(64), initialPrompt: 'not-requested', agentMuxContext: 'confirmed' },
          createdAt: 1, updatedAt: 1 })
        await (client as unknown as typeof f.inner).registry.load('local')
        return { session: (await client.readAgentSession(agentSessionId!))! } as Awaited<ReturnType<typeof client.createAgentWithDelivery>>
      }
    }
  })
  const socketPath = join(f.root, 'group.sock')
  let server!: core.AgentMuxControlServer, gateway!: core.HostRouteGateway
  let rpc!: Awaited<ReturnType<typeof core.connectAgentMuxRpc>>, groups!: ReturnType<typeof createHostMoteGroups>
  let store!: MoteGroupStore, ownerInstanceId = core.mintObjectId()
  let hosted!: AgentMuxHostedRuntimeService, forwardClients: { hostId: string; client: AgentMuxHostedClient }[] = []
  async function start() {
    store = new MoteGroupStore(join(f.root, 'group.sqlite'))
    gateway = new core.HostRouteGateway({ stateDirectory: join(f.root, 'route'), authority, edge: port,
      call: (method, params, context) => server.callRpc(method, params, context),
      subscribe: (method, params, emit, context) => server.subscribeRpc(method, params, emit, context) })
    groups = createHostMoteGroups({ store, agents, client: () => client,
      remote: { runtimeId: () => runtimeId, call: (params, admission, assertCurrent, signal) => gateway.callMoteGroupMember(params, admission, assertCurrent, signal) } })
    const ownerIdentity = () => ({ runtimeId, ownerInstanceId, protocolVersion: 2 as const,
      processId: process.pid, availability: 'connected' as const, ctxmux: client.runtimeIdentity() })
    hosted = new AgentMuxHostedRuntimeService(client, f.store.path, ownerIdentity)
    const groupOrigin = createMoteGroupMemberOrigin({ configurationPath, agents, launchDirectory: join(f.root, 'member-launches'),
      runtime: () => ({ client, ownerIdentity }) })
    server = new core.AgentMuxControlServer({ socketPath, coreClients: () => [{ hostId: 'local', client }, ...forwardClients],
      hostedRuntime: () => hosted, hostRoutes: gateway, moteGroups: groups,
      moteGroupMemberOrigin: groupOrigin.call, moteGroupThreadBinding: groupOrigin.readThread })
    await server.start()
    groups.start()
    rpc = await core.connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
  }
  async function stop() {
    await rpc.dispose()
    await groups.dispose()
    await server.stop()
    gateway.dispose()
    await hosted.dispose()
    await client.dispose()
  }
  async function restart() {
    await stop()
    ownerInstanceId = core.mintObjectId()
    authority = new core.AgentMuxCreationAuthority({ stateDirectory: join(f.root, 'route'), runtimeId })
    const originalEnvironment = process.env.AGENTMUX_MESSAGE_QUEUE_PATH
    process.env.AGENTMUX_MESSAGE_QUEUE_PATH = join(f.root, 'messages.ndjson')
    try { client = new core.AgentMuxClient({ store: f.store, creationAuthority: authority, providers }) }
    finally {
      if (originalEnvironment === undefined) delete process.env.AGENTMUX_MESSAGE_QUEUE_PATH
      else process.env.AGENTMUX_MESSAGE_QUEUE_PATH = originalEnvironment
    }
    const inner = client as unknown as typeof f.inner
    for (const method of ['isConnected', 'connect', 'status', 'identity', 'input', 'openInput', 'observeOutput', 'attach', 'detach', 'stop'])
      inner.kernel[method] = f.inner.kernel[method]
    await inner.registry.load('local')
    inner.connected = true
    await start()
  }
  await start()
  cleanup.push(stop)
  const policy = async (operationId: string, configuration: core.HostRouteConfiguration) => {
    const { revision } = await rpc.call('route.inspect', {})
    await rpc.call('route.configure', { expectedRevision: revision, operationId, configuration })
  }
  const cli = (args: string[], value: unknown, agentSessionId?: string) => runSourceObjectCli(
    ['--endpoint', 'unix:' + socketPath, 'space', 'mote', 'group', ...args, '--input', '-'],
    objectCliEnvironment(f.root, agentSessionId ? { AGENTMUX_AGENT_SESSION_ID: agentSessionId, AGENTMUX_AGENT_CAPABILITY: f.capability } : {}),
    JSON.stringify(value), 40_000)
  return { ...f, target, identity, policy, cli, created, sends, restart, links: (next: typeof forwardClients) => { forwardClients = next },
    get rpc() { return rpc }, get gateway() { return gateway }, get store() { return store },
    get client() { return client }, get ownerInstanceId() { return ownerInstanceId } }

}

type Owner = Awaited<ReturnType<typeof owner>>
async function peerConnection(original: Owner, observe?: (packet: MoteGroupThreadCall) => void) {
  const link = await connectHostedAgentMux({ rpc: original.rpc, connectOnDemand: true, expectedRuntimeId: original.identity.runtimeId,
    forwardRpc: (method, params, context = {}) => {
      if (method === MOTE_GROUP_THREAD_CALL) {
        expect(context.caller).toBeUndefined()
        observe?.(structuredClone(params) as MoteGroupThreadCall)
      }
      return original.rpc.call(method, params, { ...(context.signal ? { signal: context.signal } : {}),
        ...(context.runtimeFence ? { runtimeFence: context.runtimeFence } : {}) })
    } })
  cleanup.push(() => link.dispose())
  await link.readRuntimeOwnerIdentity()
  return link
}

const delivered = (node: Owner, groupId: string, messageId: string, memberId: string) =>
  node.store.delivery(groupId, messageId, memberId).then(record => record?.delivery.status === 'accepted' ? 'accepted' : JSON.stringify(record?.delivery))

it('keeps local input and public history available during a slow linked origin', async () => {
  let base!: Awaited<ReturnType<typeof owner>>
  let slow = false, release!: () => void
  const resumed = new Promise<void>(resolve => { release = resolve })
  const paused = new Set<string>(), cancelled = new Set<string>()
  const source = await owner('source', () => {
    const transport = core.hostRouteTransport(base.rpc)
    return { ...transport, async call(method, params, signal) {
      const action = String(params.call.params.action)
      if (slow && ['prepare', 'inspect-input'].includes(action)) {
        paused.add(action)
        const abort = () => cancelled.add(action)
        signal.addEventListener('abort', abort, { once: true })
        try { await resumed; signal.throwIfAborted() }
        finally { signal.removeEventListener('abort', abort) }
      }
      return await transport.call(method, params, signal)
    } }
  })
  base = await owner('linked', () => { throw Error('There is no alternate Base.') })
  const route = { source: source.identity, hops: [{ edgeId: 'linked-edge', target: base.identity }] }
  await source.policy('adopt', { routes: [{ id: 'linked-route', route }], grants: [] })
  await base.policy('grant', { routes: [], grants: [{ id: 'original-user', destination: base.identity, delegator: source.identity,
    actor: { source: source.identity, kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') }, scopes: [core.MOTE_GROUP_MEMBER_ORIGIN] }] })
  const { group } = await source.rpc.call('space.mote.group.create', { operationId: 'group', name: 'Shared Group', members: [source.target] })
  const reference = { runtimeId: base.identity.runtimeId, spaceId: base.target.spaceId }
  const memberId = core.linkedMoteGroupMemberId(reference)
  await source.rpc.call('space.mote.group.members.add', { groupId: group.id, operationId: 'invite', expectedRevision: group.revision,
    members: [{ reference, routeId: 'linked-route' }] })
  const send = (operationId: string, recipientId: string) => source.rpc.call('space.mote.group.send', {
    groupId: group.id, operationId, body: operationId, recipientIds: [recipientId], receiptProjection: 'stored' })
  const { message: first } = await send('Original linked input', memberId)
  await expect.poll(() => delivered(source, group.id, first.id, memberId), { timeout: 12_000 }).toBe('accepted')
  slow = true
  try {
    const { message: later } = await send('Second linked input', memberId)
    await expect.poll(() => paused.has('prepare'), { timeout: 5000 }).toBe(true)
    const { message: local } = await send('Independent local input', source.target.spaceId)
    const inspect = () => source.rpc.call('space.mote.group.inspect', { groupId: group.id })
    let observed: Awaited<ReturnType<typeof inspect>> | undefined
    void inspect().then(result => { observed = result }, () => {})
    await expect.poll(async () => {
      const record = await source.store.delivery(group.id, local.id, source.target.spaceId)
      return record?.key ? (await source.client.inspectAgentInput({ key: record.key }))?.status : undefined
    }, { timeout: 6000 }).toBe('admitted')
    expect(source.sends.mock.calls.filter(([body]) => body.includes('Independent local input'))).toHaveLength(1)
    await expect.poll(() => observed?.messages.find(message => message.id === first.id)?.deliveries[0]?.status,
      { timeout: 5000 }).toBe('accepted')
    expect(cancelled.has('inspect-input')).toBe(true)
    expect(base.sends.mock.calls.some(([body]) => body.includes('Second linked input'))).toBe(false)
    slow = false
    release()
    await expect.poll(() => delivered(source, group.id, later.id, memberId), { timeout: 12_000 }).toBe('accepted')
    expect(base.sends.mock.calls.filter(([body]) => body.includes('Second linked input'))).toHaveLength(1)
  } finally { release() }
})

it('recovers an original mixed group input across an unavailable Base and keeps the original claim after re-invitation', async () => {
  let available = true, loseReceipt = false, alterSignature = false
  let base!: Awaited<ReturnType<typeof owner>>
  let held: Promise<void> | undefined
  const source = await owner('owner-A', () => {
    if (!available) throw new core.AgentMuxError('The original Base is offline.', 'HOST_ROUTE_EDGE_UNAVAILABLE')
    const transport = core.hostRouteTransport(base.rpc)
    return { ...transport, call: async (method, params, signal) => {
      if (alterSignature) {
        const signature = params.envelope.signature
        params = { ...params, envelope: { ...params.envelope, signature: (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1) } }
      }
      const result = await transport.call(method, params, signal)
      if (loseReceipt && params.call.method === core.MOTE_GROUP_MEMBER_ORIGIN && params.call.params.action === 'submit-input' &&
          params.call.params.body === 'Keep original remote report') {
        loseReceipt = false
        await held
        throw new core.AgentMuxError('The original input acknowledgement was lost.', 'CONTROL_UNAVAILABLE')
      }
      return result
    } }
  })
  base = await owner('owner-B', () => { throw Error('The original Base uses no alternate route.') })
  const route: core.AdoptedHostRoute = { source: source.identity, hops: [{ edgeId: 'base-edge', target: base.identity }] }
  const actor = { source: source.identity, kind: 'user' as const, id: 'local-user:' + (process.getuid?.() ?? 'current') }
  const grant: core.HostRouteGrant = { id: 'original-user', delegator: source.identity, actor, destination: base.identity, scopes: [core.MOTE_GROUP_MEMBER_ORIGIN] }
  await source.policy('adopt-original-base', { routes: [{ id: 'base-route', route }], grants: [] })
  const { group } = await source.rpc.call('space.mote.group.create', { operationId: 'original-group', name: 'Shared Group', members: [source.target] })
  const reference = { runtimeId: base.identity.runtimeId, spaceId: base.target.spaceId }
  const invite = { groupId: group.id, operationId: 'original-join', expectedRevision: group.revision,
    members: [{ reference, routeId: 'base-route' }] }
  await expect(source.rpc.call('space.mote.group.members.add', invite)).rejects.toMatchObject({ code: 'HOST_ROUTE_NOT_DELEGATED' })
  expect(base.created).not.toHaveBeenCalled()
  await base.policy('approved-original-base', { routes: [], grants: [grant] })
  await expect(base.rpc.call(core.MOTE_GROUP_MEMBER_ORIGIN, { action: 'resolve',
    member: { group: { runtimeId: source.identity.runtimeId, groupId: group.id }, mote: reference, generation: 'fake' } }))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(source.rpc.call('space.mote.group.members.add', { ...invite,
    members: [{ ...invite.members[0]!, reference: { ...reference, runtimeId: 'unrelated-base' } }] }))
    .rejects.toMatchObject({ code: 'HOST_ROUTE_TARGET_MISMATCH' })
  alterSignature = true
  try {
    await expect(source.rpc.call('space.mote.group.members.add', invite)).rejects.toMatchObject({ code: 'HOST_ROUTE_SIGNATURE_INVALID' })
  } finally { alterSignature = false }
  const byAgent = await source.cli(['members', 'add'], invite, 'same-agent')
  expect(byAgent.code).toBe(1)
  expect(byAgent.stderr + byAgent.stdout).toContain('CONTROL_PERMISSION_DENIED')
  const invited = await source.cli(['members', 'add'], invite)
  expect(invited.code, invited.stderr + invited.stdout).toBe(0)
  const acceptedGroup = JSON.parse(invited.stdout).result.group as core.MoteGroupSummary
  const remoteId = core.linkedMoteGroupMemberId(reference)
  expect(acceptedGroup.members.map(member => member.moteId)).toEqual([source.target.spaceId, remoteId])
  expect(acceptedGroup.members[1]).toMatchObject({ reference, thread: null })
  expect(JSON.stringify(acceptedGroup)).not.toContain('remoteAuthority')
  expect(acceptedGroup.members[1]?.target).toBeUndefined()

  const send = (operationId: string, body: string, recipientIds: string[]) => source.rpc.call('space.mote.group.send', {
    groupId: group.id, operationId, body, recipientIds, receiptProjection: 'stored'
  })
  available = false
  const { message } = await send('offline-input', 'First original message', [source.target.spaceId, remoteId])
  expect(message.deliveries).toHaveLength(2)
  await expect.poll(async () => {
    const record = await source.store.delivery(group.id, message.id, source.target.spaceId)
    const receipt = record?.key ? await source.client.inspectAgentInput({ key: record.key }) : null
    return { status: receipt?.status ?? record?.delivery.status, confirmedSends: source.sends.mock.calls.filter(([body]) => body.includes('First original message')).length }
  }, { timeout: 12_000 }).toEqual({ status: 'admitted', confirmedSends: 1 })
  expect(base.created).not.toHaveBeenCalled()
  const offline = await source.rpc.call('space.mote.group.inspect', { groupId: group.id, receiptProjection: 'stored' })
  expect(offline.messages.find(item => item.id === message.id)?.body).toBe('First original message')
  available = true
  await expect.poll(() => delivered(source, group.id, message.id, remoteId), { timeout: 20_000 }).toBe('accepted')
  const remote = await source.store.member(group.id, remoteId)
  expect(remote.member.thread).toMatchObject({ runtimeId: base.identity.runtimeId })
  const originalThread = remote.member.thread!
  const originalReceipt = await source.store.delivery(group.id, message.id, remoteId)
  expect(await base.client.inspectAgentInput({ key: originalReceipt!.key! })).toMatchObject({ persistence: 'confirmed', key: originalReceipt!.key })
  expect(base.created).toHaveBeenCalledTimes(1)
  expect(base.sends.mock.calls.filter(([body]) => body.includes('First original message'))).toHaveLength(1)
  expect((await base.rpc.call('space.mote.group.list', { receiptProjection: 'stored' })).groups).toEqual([])
  const originalInstance = base.ownerInstanceId
  await base.restart()
  expect(base.ownerInstanceId).not.toBe(originalInstance)
  expect(await base.client.agentCreationAuthority()).toEqual(base.identity)
  expect((await base.client.readAgentSession(originalThread.agentSessionId))?.run).toEqual(originalReceipt!.key!.expectedRun)
  expect(await base.client.inspectAgentInput({ key: originalReceipt!.key! })).toMatchObject({ persistence: 'confirmed', status: 'admitted', key: originalReceipt!.key })

  // Even a qualified route signed by the source cannot read some other input on that SID.
  const scope = remote.remoteAuthority!.scope
  if (scope.kind !== 'mote-group-member') throw Error('Missing admitted Group membership')
  await expect(source.gateway.callMoteGroupMember({ member: scope.member, action: 'inspect-input',
    key: { ...originalReceipt!.key!, submissionId: 'an-unrelated-prompt' }, claim: { source: { kind: 'message', id: message.id }, digest: 'a'.repeat(64) } },
  remote.remoteAuthority!, async () => {})).rejects.toMatchObject({ code: 'HOST_ROUTE_TARGET_MISMATCH' })

  await expect(source.gateway.callMoteGroupMember({
    member: { ...scope.member, group: { ...scope.member.group, groupId: 'other-group' } }, action: 'prepare'
  }, remote.remoteAuthority!, async () => {})).rejects.toMatchObject({ code: 'HOST_ROUTE_DERIVATION_MISMATCH' })

  let unlock!: () => void
  held = new Promise<void>(resolve => { unlock = resolve })
  cleanup.push(() => unlock())
  loseReceipt = true
  const { message: unconfirmed } = await send('lost-before-reinvite', 'Keep original remote report', [remoteId])
  await expect.poll(() => base.sends.mock.calls.filter(([body]) => body.includes('Keep original remote report')).length, { timeout: 12_000 }).toBe(1)
  const removed = await source.rpc.call('space.mote.group.members.remove', { groupId: group.id, operationId: 'remove-before-receipt',
    expectedRevision: acceptedGroup.revision, memberIds: [remoteId] })
  await source.rpc.call('space.mote.group.members.add', { ...invite, operationId: 'reinvite-after-admission', expectedRevision: removed.group.revision })
  unlock()
  await expect.poll(() => delivered(source, group.id, unconfirmed.id, remoteId), { timeout: 16_000 }).toBe('accepted')
  expect((await source.store.member(group.id, remoteId)).member.thread).toEqual(originalThread)
  expect(base.created).toHaveBeenCalledTimes(1)
  expect(base.sends.mock.calls.filter(([body]) => body.includes('Keep original remote report'))).toHaveLength(1)
  await base.policy('revoke-original-actor', { routes: [], grants: [] })
  const { message: revoked } = await send('revoked-original-input', 'No native delivery while revoked', [remoteId])
  await expect.poll(async () => (await source.store.delivery(group.id, revoked.id, remoteId))?.delivery.issue,
    { timeout: 12_000 }).toContain('has not delegated')
  expect(base.sends.mock.calls.some(([body]) => body.includes('No native delivery while revoked'))).toBe(false)
  expect((await source.rpc.call('space.mote.group.inspect', { groupId: group.id, receiptProjection: 'stored' }))
    .messages.find(item => item.id === unconfirmed.id)?.deliveries[0]?.status).toBe('accepted')

})

it('uses the original thread author to read and publish in its remote Group', async () => {
  let base!: Awaited<ReturnType<typeof owner>>
  const source = await owner('original-group-owner', () => core.hostRouteTransport(base.rpc))
  base = await owner('original-thread-base', () => { throw Error('No replacement forward edge') })
  const route: core.AdoptedHostRoute = { source: source.identity, hops: [{ edgeId: 'member-base', target: base.identity }] }
  const actor = { source: source.identity, kind: 'user' as const, id: 'local-user:' + (process.getuid?.() ?? 'current') }
  await source.policy('adopt-member-route', { routes: [{ id: 'member-base', route }], grants: [] })
  await base.policy('approve-member-route', { routes: [], grants: [{ id: 'receive-original-owner', delegator: source.identity,
    actor, destination: base.identity, scopes: [core.MOTE_GROUP_MEMBER_ORIGIN] }] })
  const { group } = await source.rpc.call('space.mote.group.create', { operationId: 'create-author-group', name: 'Original author group', members: [source.target] })
  const reference = { runtimeId: base.identity.runtimeId, spaceId: base.target.spaceId }
  const memberId = core.linkedMoteGroupMemberId(reference)
  const joined = await source.rpc.call('space.mote.group.members.add', { groupId: group.id, operationId: 'add-original-author', expectedRevision: group.revision,
    members: [{ reference, routeId: 'member-base' }] })
  const { message } = await source.rpc.call('space.mote.group.send', { groupId: group.id, operationId: 'original-author-question',
    body: 'Keep the original assignment and evidence together.', recipientIds: [memberId], receiptProjection: 'stored' })
  await expect.poll(() => delivered(source, group.id, message.id, memberId), { timeout: 20_000 }).toBe('accepted')
  const thread = (await source.store.member(group.id, memberId)).member.thread!
  const submissionId = message.deliveries[0]!.operationId
  const query = { groupId: group.id, receiptProjection: 'stored' as const }
  const unavailable = await base.cli(['inspect'], query, thread.agentSessionId)
  expect(unavailable.code).toBe(1)
  expect(unavailable.stdout + unavailable.stderr).toContain('CONTROL_UNAVAILABLE')

  const packets: MoteGroupThreadCall[] = []
  const approved = { hostId: 'approved-original-group', client: await peerConnection(source, packet => packets.push(packet)) }
  base.links([approved])

  const wrong = await base.cli(['inspect'], query, 'same-agent')
  expect(wrong.code).toBe(1)
  expect(packets).toHaveLength(0)
  const inspection = await base.cli(['inspect'], query, thread.agentSessionId)
  expect(inspection.code, inspection.stdout + inspection.stderr).toBe(0)
  expect(JSON.parse(inspection.stdout).result).toMatchObject({ viewerId: memberId,
    group: { id: group.id }, messages: [expect.objectContaining({ id: message.id, body: message.body })] })
  const progress = await base.cli(['progress'], { groupId: group.id, messageIds: [message.id] }, thread.agentSessionId)
  expect(progress.code, progress.stdout + progress.stderr).toBe(0)
  expect(JSON.parse(progress.stdout).result).toEqual({ groupId: group.id,
    messages: [{ id: message.id, deliveries: [expect.objectContaining({ status: 'accepted', operationId: submissionId })] }] })
  expect(packets.at(-1)?.request).toMatchObject({ method: 'space.mote.group.progress', params: { groupId: group.id, messageIds: [message.id] } })
  const reply = { groupId: group.id, operationId: 'original-author-result', inputOperationId: submissionId, body: 'The original peer result.' }
  const replaced = await owner(source.identity.runtimeId, () => { throw Error('There is no alternate original Group.') })
  const exposed: MoteGroupThreadCall[] = []
  base.links([{ hostId: approved.hostId, client: await peerConnection(replaced, packet => exposed.push(packet)) }])
  const blocked = await base.cli(['reply'], reply, thread.agentSessionId)
  expect(exposed).toHaveLength(0)
  expect(blocked.code).toBe(1)
  expect(blocked.stdout + blocked.stderr).toContain('HOST_ROUTE_KEY_MISMATCH')
  base.links([approved])
  const published = await base.cli(['reply'], reply, thread.agentSessionId)
  expect(published.code, published.stdout + published.stderr).toBe(0)
  const replyReceipt = JSON.parse(published.stdout).result.message
  expect(replyReceipt).toMatchObject({ author: { kind: 'mote', moteId: memberId }, replyToMessageId: message.id, body: reply.body })
  const packet = packets.at(-1)!
  expect(packet.proof).toMatchObject({ source: base.identity, target: source.identity,
    agentSessionId: thread.agentSessionId, inputReceipt: { key: { submissionId } } })
  expect(JSON.stringify(packet)).not.toContain(base.capability)
  expect(packet.request.method).toBe('space.mote.group.reply')
  if (packet.request.method !== 'space.mote.group.reply') throw Error('Expected the original Group reply')
  await expect(source.rpc.call(MOTE_GROUP_THREAD_CALL, { ...packet,
    request: { method: packet.request.method, params: { ...packet.request.params, operationId: 'changed-action', body: 'Changed effect' } } }))
    .rejects.toMatchObject({ code: 'MOTE_GROUP_THREAD_AUTHORITY_INVALID' })
  const impostor = new core.AgentMuxCreationAuthority({ stateDirectory: join(base.root, 'different-signing-key'), runtimeId: base.identity.runtimeId })
  const { target, member, agentSessionId, runId, method, inputReceipt } = packet.proof
  const foreignRequest = { method: packet.request.method, params: { ...packet.request.params, operationId: 'foreign-authored-effect' } }
  const foreign = await impostor.attestMoteGroupThreadProof({ target, member, agentSessionId, runId, method,
    requestDigest: core.agentCreationIntentDigest(foreignRequest),
    ...(inputReceipt ? { inputReceipt } : {}) })
  expect(foreign.source.runtimeId).toBe(packet.proof.source.runtimeId)
  expect(foreign.source.fingerprint).not.toBe(packet.proof.source.fingerprint)
  await expect(source.rpc.call(MOTE_GROUP_THREAD_CALL, { proof: foreign, request: foreignRequest }))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect((await base.rpc.call('space.mote.group.list', { receiptProjection: 'stored' })).groups).toEqual([])

  const left = await base.cli(['members', 'leave'], { groupId: group.id, operationId: 'leave-original-author',
    expectedRevision: joined.group.revision }, thread.agentSessionId)
  expect(left.code, left.stdout + left.stderr).toBe(0)
  expect(JSON.parse(left.stdout).result.group.members.find((entry: core.MoteGroupMember) => entry.moteId === memberId)?.state).toBe('left')
  const replay = await base.cli(['reply'], reply, thread.agentSessionId)
  expect(replay.code, replay.stdout + replay.stderr).toBe(0)
  expect(JSON.parse(replay.stdout).result.message).toEqual(replyReceipt)
  const newEffect = await base.cli(['reply'], { ...reply, operationId: 'reply-after-removal' }, thread.agentSessionId)
  expect(newEffect.code).toBe(1)
  expect(newEffect.stdout + newEffect.stderr).toContain('CONTROL_PERMISSION_DENIED')
  const publicHistory = await source.rpc.call('space.mote.group.inspect', query)
  expect(publicHistory.messages.map(item => item.id)).toEqual([message.id, replyReceipt.id])
}, 25_000)

it('lets the original thread author send private discussion to the linked inbox without publishing its body', async () => {
  let base!: Owner
  const source = await owner('discussion-group-owner', () => core.hostRouteTransport(base.rpc))
  base = await owner('discussion-peer-base', () => { throw Error('No substitute peer edge') })
  const route: core.AdoptedHostRoute = { source: source.identity, hops: [{ edgeId: 'peer', target: base.identity }] }
  const actor = { source: source.identity, kind: 'user' as const, id: 'local-user:' + (process.getuid?.() ?? 'current') }
  await source.policy('adopt-discussion-base', { routes: [{ id: 'peer', route }], grants: [] })
  await base.policy('approve-discussion-base', { routes: [], grants: [{ id: 'group-origin', delegator: source.identity,
    actor, destination: base.identity, scopes: [core.MOTE_GROUP_MEMBER_ORIGIN] }] })
  const { group } = await source.rpc.call('space.mote.group.create', { operationId: 'create-discussion-group', name: 'Original Group', members: [source.target] })
  const reference = { runtimeId: base.identity.runtimeId, spaceId: base.target.spaceId }
  const linkedId = core.linkedMoteGroupMemberId(reference)
  const joined = await source.rpc.call('space.mote.group.members.add', { groupId: group.id, operationId: 'add-discussion-peer', expectedRevision: group.revision,
    members: [{ reference, routeId: 'peer' }] })
  const { message } = await source.rpc.call('space.mote.group.send', { groupId: group.id, operationId: 'original-public-question', body: 'Compare the original evidence.',
    recipientIds: [source.target.spaceId, linkedId], receiptProjection: 'stored' })
  await expect.poll(async () => {
    const record = await source.store.delivery(group.id, message.id, source.target.spaceId)
    return record?.key ? (await source.client.inspectAgentInput({ key: record.key }))?.status : undefined
  }, { timeout: 12_000 }).toBe('admitted')
  await expect.poll(() => delivered(source, group.id, message.id, linkedId), { timeout: 12_000 }).toBe('accepted')
  const sender = (await source.store.member(group.id, source.target.spaceId)).member.thread!
  const recipient = (await source.store.member(group.id, linkedId)).member.thread!
  const request = { groupId: group.id, messageId: message.id, recipientMoteId: linkedId, operationId: 'private-peer-operation', body: 'Private evidence for the two threads only.' }
  const messageId = groupStableId('peer', group.id, request.operationId)
  const readPublic = () => source.rpc.call('space.mote.group.inspect', { groupId: group.id, messageId: message.id, receiptProjection: 'stored' })
  const link = await peerConnection(base)
  source.links([{ hostId: 'approved-peer-carrier', client: link }])

  // The carrier still exposes the exact same Session, first with another Runtime and then with a different key.
  const baseOwner = link.runtimeOwnerIdentity()!
  const wrongRuntime = vi.spyOn(link, 'runtimeOwnerIdentity').mockReturnValue({ ...baseOwner, runtimeId: 'other-runtime-with-same-sid' })
  const unavailable = await source.cli(['discuss'], request, sender.agentSessionId)
  expect(unavailable.code).toBe(1)
  expect(unavailable.stdout + unavailable.stderr).toContain('CONTROL_UNAVAILABLE')
  expect(await source.client.readMessage({ messageId })).toBeNull()
  wrongRuntime.mockRestore()
  const substitute = new core.AgentMuxCreationAuthority({ stateDirectory: join(base.root, 'other-peer-key'), runtimeId: base.identity.runtimeId })
  const wrongKey = vi.spyOn(link, 'agentMessageAuthority').mockResolvedValue(await substitute.identity())
  const blocked = await source.cli(['discuss'], request, sender.agentSessionId)
  expect(blocked.code).toBe(1)
  expect(blocked.stdout + blocked.stderr).toMatch(/HOST_ROUTE_KEY_MISMATCH|AGENT_MESSAGE_TARGET_MISMATCH/u)
  expect(await source.client.readMessage({ messageId })).toBeNull()
  wrongKey.mockRestore()

  const untrusted = await source.cli(['discuss'], request, sender.agentSessionId)
  expect(untrusted.code).toBe(1)
  expect(untrusted.stdout + untrusted.stderr).toContain('AGENT_MESSAGE_SOURCE_UNTRUSTED')
  const originalOutbox = await source.client.readMessage({ messageId })
  expect(originalOutbox).toMatchObject({ deliveryMode: 'outbox', envelope: { body: request.body } })
  expect(originalOutbox?.peerInbox).toBeUndefined()
  expect((await readPublic()).discussions ?? []).toEqual([])
  expect(await base.client.readMessage({ messageId })).toBeNull()

  await base.rpc.call('settings.hosts.trust-message-source', { hostId: 'local', input: {
    sourceRuntimeId: source.identity.runtimeId, publicKey: source.identity.publicKey,
    targetRuntimeId: base.identity.runtimeId, targetKeyFingerprint: base.identity.fingerprint } })
  const forward = link.forwardRpc!
  let loseAck = true, intakeCalls = 0
  vi.spyOn(link, 'forwardRpc').mockImplementation(async (method, input, context, fence) => {
    if (method === 'message.federation.intake') intakeCalls++
    const result = await forward(method, input, context, fence)
    if (method === 'message.federation.intake' && loseAck) {
      loseAck = false
      throw new core.AgentMuxError('Lost the original target Inbox receipt.', 'CONTROL_UNAVAILABLE')
    }
    return result
  })
  const lost = await source.cli(['discuss'], request, sender.agentSessionId)
  expect(lost.code).toBe(1)
  const received = await base.rpc.call('message.read', { messageId }, { credentials: { agentSessionId: recipient.agentSessionId, capability: base.capability } })
  expect(received.message).toMatchObject({ deliveryMode: 'reference', envelope: { senderSessionId: sender.agentSessionId,
    senderRuntimeId: source.identity.runtimeId, recipientSessionId: recipient.agentSessionId, recipientRuntimeId: base.identity.runtimeId,
    correlationId: message.id, body: request.body } })
  expect((await readPublic()).discussions ?? []).toEqual([])

  const confirmed = await source.cli(['discuss'], request, sender.agentSessionId)
  expect(confirmed.code, confirmed.stdout + confirmed.stderr).toBe(0)
  const expected = { state: 'queued', messageId, sourceMessageId: message.id, senderMoteId: source.target.spaceId, recipientMoteId: linkedId }
  expect(JSON.parse(confirmed.stdout).result.discussion).toEqual(expected)
  expect((await source.client.readMessage({ messageId }))?.peerInbox).toMatchObject({ messageId, runtimeId: base.identity.runtimeId })
  expect(await base.client.readMessage({ messageId })).toMatchObject({ sequence: received.message?.sequence })
  const projection = await readPublic()
  expect(projection.discussions).toEqual([expected])
  expect(JSON.stringify(projection)).not.toContain(request.body)
  expect((await base.rpc.call('space.mote.group.list', { receiptProjection: 'stored' })).groups).toEqual([])

  const pending = { ...request, operationId: 'lose-receipt-before-removal' }
  const pendingMessageId = groupStableId('peer', group.id, pending.operationId)
  loseAck = true
  expect((await source.cli(['discuss'], pending, sender.agentSessionId)).code).toBe(1)
  const pendingInbox = await base.client.readMessage({ messageId: pendingMessageId })
  expect(pendingInbox).toMatchObject({ deliveryMode: 'reference', envelope: { body: pending.body } })
  expect((await source.client.readMessage({ messageId: pendingMessageId }))?.peerInbox).toBeUndefined()
  const callsBeforeRemoval = intakeCalls
  await source.rpc.call('space.mote.group.members.remove', { groupId: group.id, operationId: 'leave-closed-discussion', expectedRevision: joined.group.revision, memberIds: [linkedId] })
  source.links([])
  const readback = await source.cli(['discuss'], pending, sender.agentSessionId)
  expect(readback.code, readback.stderr).toBe(0)
  expect(JSON.parse(readback.stdout).result.discussion).toEqual({ ...expected, messageId: pendingMessageId })
  expect(intakeCalls).toBe(callsBeforeRemoval)
  expect(await base.client.readMessage({ messageId: pendingMessageId })).toMatchObject({ sequence: pendingInbox?.sequence })
  const liveRead = await source.rpc.call('space.mote.group.inspect', { groupId: group.id, messageId: message.id })
  expect(liveRead.discussions).toContainEqual({ ...expected, messageId: pendingMessageId })
  expect(JSON.stringify(liveRead)).not.toContain(pending.body)
  const replay = await source.cli(['discuss'], request, sender.agentSessionId)
  expect(replay.code, replay.stdout + replay.stderr).toBe(0)
  expect(JSON.parse(replay.stdout).result.discussion).toEqual(expected)
  const newEffect = await source.cli(['discuss'], { ...request, operationId: 'new-discussion-after-removal' }, sender.agentSessionId)
  expect(newEffect.code).toBe(1)
  expect(newEffect.stdout + newEffect.stderr).toContain('CONTROL_PERMISSION_DENIED')
})

it('lets the original thread author on a linked Base discuss and observe only confirmed Group progress', async () => {
  let base!: Owner, discussionReads = 0
  const source = await owner('private-group-owner', () => {
    const transport = core.hostRouteTransport(base.rpc)
    return { ...transport, call: (method, params, signal) => {
      if (params.call.method === core.MOTE_GROUP_MEMBER_ORIGIN && params.call.params.action === 'inspect-discussion') discussionReads++
      return transport.call(method, params, signal)
    } }
  })
  base = await owner('private-group-author', () => { throw Error('No alternate path') })
  const route: core.AdoptedHostRoute = { source: source.identity, hops: [{ edgeId: 'base', target: base.identity }] }
  const actor = { source: source.identity, kind: 'user' as const, id: 'local-user:' + (process.getuid?.() ?? 'current') }
  await source.policy('adopt-base-for-discussion', { routes: [{ id: 'base', route }], grants: [] })
  await base.policy('approve-group-discussion', { routes: [], grants: [{ id: 'approve-original-owner', delegator: source.identity,
    actor, destination: base.identity, scopes: [core.MOTE_GROUP_MEMBER_ORIGIN] }] })
  await source.rpc.call('settings.hosts.trust-message-source', { hostId: 'local', input: {
    sourceRuntimeId: base.identity.runtimeId, publicKey: base.identity.publicKey,
    targetRuntimeId: source.identity.runtimeId, targetKeyFingerprint: source.identity.fingerprint } })
  const { group } = await source.rpc.call('space.mote.group.create', { operationId: 'group-for-linked-discussion',
    name: 'Shared Group', members: [source.target] })
  const reference = { runtimeId: base.identity.runtimeId, spaceId: base.target.spaceId }
  const senderMoteId = core.linkedMoteGroupMemberId(reference), recipientMoteId = source.target.spaceId
  const joined = await source.rpc.call('space.mote.group.members.add', { groupId: group.id, operationId: 'include-linked-author',
    expectedRevision: group.revision, members: [{ reference, routeId: 'base' }] })
  const { message } = await source.rpc.call('space.mote.group.send', { groupId: group.id, operationId: 'group-question',
    body: 'Compare the original analysis together.', recipientIds: [senderMoteId], receiptProjection: 'stored' })
  await expect.poll(() => delivered(source, group.id, message.id, senderMoteId), { timeout: 20_000 }).toBe('accepted')
  const sender = await source.store.member(group.id, senderMoteId)
  const thread = sender.member.thread!
  const packets: MoteGroupThreadCall[] = []
  const connection = await peerConnection(source, packet => packets.push(packet))
  base.links([{ hostId: 'original-group', client: connection }])
  const forward = connection.forwardRpc!
  let losePlan = true, loseInbox = true
  vi.spyOn(connection, 'forwardRpc').mockImplementation(async (method, params, context, fence) => {
    const result = await forward(method, params, context, fence)
    if (method === MOTE_GROUP_THREAD_CALL && losePlan) {
      losePlan = false
      throw new core.AgentMuxError('Lost the original Group claim response.', 'CONTROL_UNAVAILABLE')
    }
    if (method === 'message.federation.intake' && loseInbox) {
      loseInbox = false
      throw new core.AgentMuxError('Lost the original recipient Inbox receipt.', 'CONTROL_UNAVAILABLE')
    }
    return result
  })
  const request = { groupId: group.id, messageId: message.id, recipientMoteId, operationId: 'original-linked-discussion',
    body: 'Check the reasoning in private before reporting.' }
  const messageId = groupStableId('peer', group.id, request.operationId)
  const invoke = () => base.cli(['discuss'], request, thread.agentSessionId)
  const readStored = () => source.rpc.call('space.mote.group.inspect', { groupId: group.id, messageId: message.id, receiptProjection: 'stored' })
  const readLive = () => source.rpc.call('space.mote.group.inspect', { groupId: group.id, messageId: message.id })
  const claimOnly = { messageId, sourceMessageId: message.id, senderMoteId, recipientMoteId, state: 'unconfirmed' }
  expect((await invoke()).code).toBe(1)
  expect(await base.client.readMessage({ messageId })).toBeNull()
  expect((await readStored()).discussions).toEqual([claimOnly])
  expect(discussionReads).toBe(0)
  expect((await readLive()).discussions).toEqual([claimOnly])
  expect(discussionReads).toBe(1)

  expect((await invoke()).code).toBe(1)
  const inbox = await source.client.readMessage({ messageId })
  expect(inbox).toMatchObject({ deliveryMode: 'reference', envelope: { body: request.body,
    senderSessionId: thread.agentSessionId, senderRuntimeId: base.identity.runtimeId, recipientRuntimeId: source.identity.runtimeId } })
  expect((await base.client.readMessage({ messageId }))?.peerInbox).toBeUndefined()
  expect((await readLive()).discussions).toEqual([claimOnly])
  const replay = await invoke()
  expect(replay.code, replay.stdout + replay.stderr).toBe(0)
  const confirmed = { ...claimOnly, state: 'queued' }
  expect(JSON.parse(replay.stdout).result.discussion).toEqual(confirmed)
  expect((await source.client.readMessage({ messageId }))?.sequence).toBe(inbox?.sequence)

  const [{ reference: ref }] = await source.store.discussionRefs([message.id])
  const authority = sender.remoteAuthority
  if (!ref || !('sender' in ref) || authority?.scope.kind !== 'mote-group-member') throw Error('Missing original linked discussion')
  const member = authority.scope.member, original = groupDiscussionOriginRef(ref)
  const observe = (discussion: core.MoteGroupDiscussionOriginRef) => source.gateway.callMoteGroupMember({ member,
    action: 'inspect-discussion', discussion }, authority, async () => {})
  expect(await observe(original)).toEqual({ kind: 'discussion', state: 'queued' })
  expect(await observe({ ...original, bodyDigest: 'c'.repeat(64) })).toEqual({ kind: 'discussion', state: 'unconfirmed' })

  const live = await readLive()
  expect(live.discussions).toEqual([confirmed])
  const selection = { groupId: group.id, messageIds: [message.id] }
  expect((await source.rpc.call('space.mote.group.progress', selection)).discussionProgress)
    .toEqual([{ ...confirmed, sequence: 1, canAdvance: false }])
  expect((await source.rpc.call('space.mote.group.inspect', { groupId: group.id, messageId: message.id,
    receiptProjection: 'stored', includeDiscussionProgress: true })).discussionProgress)
    .toEqual([{ ...claimOnly, sequence: 1, canAdvance: true }])
  expect(JSON.stringify(live)).not.toContain(request.body)
  expect(packets).toHaveLength(3)
  expect(packets.every(packet => packet.request.method === MOTE_GROUP_THREAD_DISCUSSION_CLAIM)).toBe(true)
  expect(JSON.stringify(packets)).not.toContain(request.body)
  expect(JSON.stringify(packets)).not.toContain(base.capability)

  const unadmitted = { ...request, operationId: 'plan-not-delivered-before-removal' }
  losePlan = true
  expect((await base.cli(['discuss'], unadmitted, thread.agentSessionId)).code).toBe(1)
  await source.rpc.call('space.mote.group.members.remove', { groupId: group.id, operationId: 'remove-linked-author',
    expectedRevision: joined.group.revision, memberIds: [senderMoteId] })
  const old = await invoke()
  expect(old.code, old.stdout + old.stderr).toBe(0)
  expect(JSON.parse(old.stdout).result.discussion).toEqual(confirmed)
  for (const attempt of [unadmitted, { ...request, operationId: 'another-discussion-after-removal' }]) {
    const denied = await base.cli(['discuss'], attempt, thread.agentSessionId)
    expect(denied.code).toBe(1)
    expect(denied.stderr + denied.stdout).toContain('CONTROL_PERMISSION_DENIED')
    expect(await base.client.readMessage({ messageId: groupStableId('peer', group.id, attempt.operationId) })).toBeNull()
  }
  expect((await readLive()).discussions).toContainEqual(confirmed)
})

it('keeps the original thread author discussion between its participating Bases or local Threads', async () => {
  const edges = new Map<string, Owner>()
  const source = await owner('group-observer', edge => {
    const endpoint = edges.get(edge)
    if (!endpoint) throw Error('No alternate edge')
    return core.hostRouteTransport(endpoint.rpc)
  })
  const otherSpaceId = 'different-space-on-same-base'
  const author = await owner('discussion-author', () => { throw Error('No adoption needed at the sender') }, [otherSpaceId])
  const peer = await owner('discussion-peer', () => { throw Error('No adoption needed at the recipient') })
  edges.set('author', author)
  edges.set('peer', peer)
  const actor = { source: source.identity, kind: 'user' as const, id: 'local-user:' + (process.getuid?.() ?? 'current') }
  const route = (id: string, target: Owner) => ({ id, route: { source: source.identity, hops: [{ edgeId: id, target: target.identity }] } })
  await source.policy('adopt-discussion-bases', { routes: [route('author', author), route('peer', peer)], grants: [] })
  for (const target of [author, peer])
    await target.policy('allow-original-group', { routes: [], grants: [{ id: 'approve-original-group', delegator: source.identity,
      actor, destination: target.identity, scopes: [core.MOTE_GROUP_MEMBER_ORIGIN] }] })
  await peer.rpc.call('settings.hosts.trust-message-source', { hostId: 'local', input: {
    sourceRuntimeId: author.identity.runtimeId, publicKey: author.identity.publicKey,
    targetRuntimeId: peer.identity.runtimeId, targetKeyFingerprint: peer.identity.fingerprint } })
  const packets: MoteGroupThreadCall[] = []
  author.links([{ hostId: 'original-group', client: await peerConnection(source, packet => packets.push(packet)) },
    { hostId: 'original-peer', client: await peerConnection(peer) }])
  const { group } = await source.rpc.call('space.mote.group.create', { operationId: 'create-group-for-three-cores',
    name: 'Group with independent peers', members: [source.target] })
  const from = { runtimeId: author.identity.runtimeId, spaceId: author.target.spaceId }
  const alsoHere = { runtimeId: author.identity.runtimeId, spaceId: otherSpaceId }
  const away = { runtimeId: peer.identity.runtimeId, spaceId: peer.target.spaceId }
  await source.rpc.call('space.mote.group.members.add', { groupId: group.id, operationId: 'invite-three-scoped-peers', expectedRevision: group.revision,
    members: [{ reference: from, routeId: 'author' }, { reference: alsoHere, routeId: 'author' }, { reference: away, routeId: 'peer' }] })
  const senderMoteId = core.linkedMoteGroupMemberId(from)
  const { message } = await source.rpc.call('space.mote.group.send', { groupId: group.id, operationId: 'start-original-peer-discussion',
    body: 'Compare your evidence before replying.', recipientIds: [senderMoteId], receiptProjection: 'stored' })
  await expect.poll(() => delivered(source, group.id, message.id, senderMoteId), { timeout: 20_000 }).toBe('accepted')
  const sender = (await source.store.member(group.id, senderMoteId)).member.thread!
  const recipients = [
    { node: peer, reference: away, operationId: 'private-peer-on-another-base', body: 'Ask the other Base privately.' },
    { node: author, reference: alsoHere, operationId: 'private-peer-on-same-base', body: 'Ask the other Thread in this Base privately.' }
  ]
  for (const target of recipients) {
    const recipientMoteId = core.linkedMoteGroupMemberId(target.reference)
    const request = { groupId: group.id, messageId: message.id, recipientMoteId, operationId: target.operationId, body: target.body }
    const result = await author.cli(['discuss'], request, sender.agentSessionId)
    expect(result.code, result.stdout + result.stderr).toBe(0)
    const originalMessageId = groupStableId('peer', group.id, request.operationId)
    const recipient = (await source.store.member(group.id, recipientMoteId)).member.thread!
    const received = await target.node.client.readMessage({ messageId: originalMessageId })
    expect(received).toMatchObject({ deliveryMode: 'reference', envelope: { body: target.body,
      senderSessionId: sender.agentSessionId, recipientSessionId: recipient.agentSessionId } })
    if (target.node === author) expect(received?.envelope.recipientRuntimeId).toBeUndefined()
    else expect(received?.envelope.recipientRuntimeId).toBe(peer.identity.runtimeId)
    expect(await source.client.readMessage({ messageId: originalMessageId })).toBeNull()
  }
  const publicProjection = await source.rpc.call('space.mote.group.inspect', { groupId: group.id, messageId: message.id })
  expect(publicProjection.discussions?.map(discussion => discussion.state)).toEqual(['queued', 'queued'])
  expect(publicProjection.messages).toHaveLength(1)
  for (const target of recipients) {
    expect(JSON.stringify(publicProjection)).not.toContain(target.body)
    expect(JSON.stringify(packets)).not.toContain(target.body)
  }
})
