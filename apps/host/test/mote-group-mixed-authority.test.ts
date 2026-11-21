import { afterEach, expect, it, vi } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as core from '@agentmux/core'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { hashAgentCapability } from '../../../packages/core/src/agent-capability.js'
import { runSourceObjectCli } from '../../../packages/core/test/helpers/source-object-cli.js'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { MoteGroupStore } from '../src/mote-group-store.js'
import { createMoteChatAgents } from '../src/mote-chat-agents.js'
import { createHostMoteGroups } from '../src/mote-group.js'
import { createMoteGroupMemberOrigin } from '../src/mote-group-member-origin.js'
import { SCRATCH_WORKSPACE_ID } from '../src/mote-topic-model.js'
import { homeZoneId } from '../src/mote-model.js'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  try { for (const close of cleanup.splice(0).reverse()) await close() }
  finally { vi.restoreAllMocks(); vi.unstubAllEnvs() }
})

/** Actual isolated Core gateways, Unix RPC, Group owner and Input journals.
 * The fixture provides a deterministic Mote resource and substitutes native launch/input I/O. */
async function owner(runtimeId: string, port: () => core.HostRouteTransport) {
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
        if (input.spaceId !== target.spaceId) throw new core.AgentMuxError('The original fixture Mote was not found.', 'MOTE_CHAT_TARGET_UNCONFIRMED')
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
  async function start() {
    store = new MoteGroupStore(join(f.root, 'group.sqlite'))
    gateway = new core.HostRouteGateway({ stateDirectory: join(f.root, 'route'), authority, edge: port,
      call: (method, params, context) => server.callRpc(method, params, context),
      subscribe: (method, params, emit, context) => server.subscribeRpc(method, params, emit, context) })
    groups = createHostMoteGroups({ store, agents, client: () => client,
      remote: { runtimeId: () => runtimeId, call: (params, admission, assertCurrent, signal) => gateway.callMoteGroupMember(params, admission, assertCurrent, signal) } })
    const groupOrigin = createMoteGroupMemberOrigin({ configurationPath, agents, launchDirectory: join(f.root, 'member-launches'),
      runtime: () => ({ client, ownerIdentity: () => ({ runtimeId, ownerInstanceId, protocolVersion: 2,
        processId: process.pid, availability: 'connected', ctxmux: client.runtimeIdentity() }) }) })
    server = new core.AgentMuxControlServer({ socketPath, coreClients: () => [{ hostId: 'local', client }],
      hostRoutes: gateway, moteGroups: groups, moteGroupMemberOrigin: groupOrigin })
    await server.start()
    groups.start()
    rpc = await core.connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
  }
  async function stop() {
    await rpc.dispose()
    await groups.dispose()
    await server.stop()
    gateway.dispose()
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
  return { ...f, target, identity, policy, cli, created, sends, restart,
    get rpc() { return rpc }, get gateway() { return gateway }, get store() { return store },
    get client() { return client }, get ownerInstanceId() { return ownerInstanceId } }

}

const delivered = (node: Awaited<ReturnType<typeof owner>>, groupId: string, messageId: string, memberId: string) =>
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
