import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentMuxRpcParams } from '../../../packages/core/src/public-rpc.js'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server.js'
import { AgentMuxHostedRuntimeService } from '../../../packages/core/src/hosted-runtime-service.js'
import { connectHostedAgentMux } from '../../../packages/core/src/hosted-client.js'
import { AgentMuxCreationAuthority } from '../../../packages/core/src/agent-creation-authority.js'
import { AgentMuxSpatialStateStore } from '../../../packages/core/src/spatial-state.js'
import { DurableAgentMuxMessageQueue } from '../../../packages/core/src/agent-global-message-queue.js'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { MeshSpaceConnections } from '../src/main/mesh-space-connections'
import { mountedInboxPort } from './helpers/mounted-inbox-port'
import { spaceMountTransport } from './helpers/space-mount-fixture'
import { meshSpaceSourceId } from '../src/shared/mesh-space-source'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  const errors = []
  for (const close of cleanup.splice(0).reverse()) try { await close() } catch (error) { errors.push(error) }
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  if (errors.length) throw new AggregateError(errors)
})

async function endpoint(runtimeId: string) {
  const f = await rpcOwnerFixture(['sender', 'recipient', 'other'], undefined, undefined, root => ({
    creationAuthority: new AgentMuxCreationAuthority({ stateDirectory: join(root, 'authority'), runtimeId })
  }))
  cleanup.push(f.close)
  f.inner.kernel.list = async () => ['sender', 'recipient', 'other'].map(id => f.run('run-' + id))
  const owner = { runtimeId, ownerInstanceId: runtimeId + '-instance', protocolVersion: 2 as const,
    processId: process.pid, availability: 'connected' as const, ctxmux: f.client.runtimeIdentity() }
  const service = new AgentMuxHostedRuntimeService(f.client, f.store.path, () => owner)
  cleanup.push(() => service.dispose())
  return { ...f, service, owner, authority: await f.client.agentMessageAuthority(),
    queue: new DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath()) }
}

const text = 'Inbox 正文\n  preserve spacing '
const epoch = 'original-epoch'
const socket = (path: string) => ({ transport: 'unix' as const, path })

async function fixture(members = ['recipient']) {
  const a = await endpoint('sending-core'), b = await endpoint('receiving-core')
  const spatial = new AgentMuxSpatialStateStore(join(b.root, 'spatial.json'))
  const workspaceId = 'workspace', spaceId = 'space', zoneId = 'zone', tabId = 'tab'
  const reference = { runtimeId: b.owner.runtimeId, spaceId }
  const bind = async (ids: string[], runtimeId = b.owner.runtimeId) => {
    const regionIds = ids.map((_, index) => 'region-' + index)
    await spatial.commit({ expectedRevision: (await spatial.read())?.revision ?? 0, graph: {
      spaces: [{ spaceId, hostId: 'local', directoryPath: b.root, projectId: null, name: 'Work', kind: 'folder' }],
      zones: [{ zoneId, hostId: 'local', workspaceId, directoryPath: b.root, branch: null, kind: 'home' }],
      bindings: [{ spaceId, zoneId }], tabs: [{ tabId, workspaceId, zoneId, name: null, regionIds }],
      regions: ids.map((agentSessionId, index) => ({ kind: 'agent', tabId, regionId: regionIds[index]!, agentSessionId,
        runId: 'run-' + agentSessionId, execution: { hostId: 'local', runtimeId, cwd: b.root } })),
      tabLayouts: {}, layouts: {}, resources: {}
    } })
  }
  await bind(members)
  const remote = new AgentMuxControlServer({ socketPath: join(b.root, 'remote.sock'), spatialState: spatial,
    hostedRuntime: () => b.service, coreClients: b.coreClients })
  cleanup.push(() => remote.stop())
  await remote.start()
  const trust = () => remote.callRpc('settings.hosts.trust-message-source', { hostId: 'local', input: {
    sourceRuntimeId: a.authority.runtimeId, publicKey: a.authority.publicKey,
    targetRuntimeId: b.authority.runtimeId, targetKeyFingerprint: b.authority.fingerprint
  } }, { principal: { kind: 'user', id: 'fixture-owner' }, transport: 'unix' })

  const target = { hostId: meshSpaceSourceId({ domain: 'private-group', peerId: 'a'.repeat(64), runtimeId: reference.runtimeId,
    serverId: 'original-server', daemonPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' }), reference, workspaceId, zoneId }
  const calls: string[] = []
  let loseAck = false
  const mesh = new MeshSpaceConnections(async () => {
    const client = await connectAgentMuxRpc({ endpoint: socket(remote.path) })
    const call = client.call.bind(client)
    client.call = async (method, params, options) => {
      calls.push(method)
      expect(options?.credentials).toBeUndefined()
      expect(options?.forwarding).toBeUndefined()
      expect(JSON.stringify(params)).not.toContain(a.capability)
      if (method === 'runtime.invoke') expect((params as AgentMuxRpcParams<'runtime.invoke'>).invocation)
        .toEqual({ method: 'agentMessageAuthority', args: [] })
      if (method === 'message.federation.intake') {
        expect(Object.keys(params)).toEqual(['packet'])
        expect(await a.queue.readMessageRoute((params as AgentMuxRpcParams<'message.federation.intake'>).packet.envelope.operationId)).toMatchObject({
          runtimeId: reference.runtimeId, hostId: target.hostId, targetKeyFingerprint: b.authority.fingerprint,
          agentSessionId: 'recipient', expectedRun: { runId: 'run-recipient' } })
      }
      const result = await call(method, params, options)
      if (method === 'message.federation.intake' && loseAck) { loseAck = false; throw Error('Lost original receipt after commit') }
      return result
    }
    return client
  })
  cleanup.push(() => mesh.dispose())
  const { runtime } = spaceMountTransport(cleanup, [])
  Object.assign(runtime, { meshSpace: mesh })
  const snapshot = await runtime.readMountedSpace(target)
  const { port, tab, region, projection } = mountedInboxPort(runtime, target, snapshot, cleanup)
  expect(projection.regions).toHaveLength(members.length)
  const reads = vi.spyOn(port, 'read')
  const desktopPath = join(a.root, 'desktop.sock')
  const host = new AgentMuxControlServer({ socketPath: join(a.root, 'host.sock'), coreClients: a.coreClients, hostedRuntime: () => a.service,
    forwardSpatialMessages: true, forwardControl: async (method, params, context) => {
      if (!context.caller) throw Error('Missing managed caller at the local Desktop')
      const rpc = await connectAgentMuxRpc({ endpoint: socket(desktopPath), credentials: context.caller })
      try { return await rpc.call(method, params) } finally { await rpc.dispose() }
    } })
  cleanup.push(() => host.stop())
  await host.start()
  const local = await connectAgentMuxRpc({ endpoint: socket(host.path) })
  cleanup.push(() => local.dispose())
  const hosted = await connectHostedAgentMux({ rpc: local })
  cleanup.push(() => hosted.dispose())
  const desktop = new AgentMuxControlServer({ socketPath: desktopPath,
    coreClients: () => [{ hostId: 'local', client: hosted }], messageProjection: port,
    callOriginalCore: (hostId, method, params, context) => {
      expect(hostId).toBe('local')
      if (!context.caller) throw Error('Missing managed caller at the local Core')
      return local.call(method, params, { credentials: context.caller })
    },
    execute: async request => {
      if (request.operation !== 'inspect.region' || request.target.kind !== 'region' || request.target.regionId !== 'local-view') throw Error('Unexpected ordinary target')
      return { operation: 'inspect.region', region: { kind: 'agent', agentSessionId: 'recipient', regionId: 'local-view',
        tabId: 'ordinary', workspaceId: 'ordinary', providerId: 'codex', executorId: 'codex',
        bounds: { x: 0, y: 0, width: 1, height: 1 },
        neighbors: { left: { kind: 'none' }, right: { kind: 'none' }, up: { kind: 'none' }, down: { kind: 'none' } } } }
    } })
  cleanup.push(() => desktop.stop())
  await desktop.start()
  const send = (operationId: string, targetId = region, extra: string[] = [], inputEpoch = epoch) =>
    runCompiledObjectCli(['--endpoint', 'unix://' + host.path, 'agent', 'send', targetId === tab ? '--to-tab' : '--to-region', targetId,
      '--text', text, '--operation-id', operationId, '--input-epoch', inputEpoch, ...extra],
    objectCliEnvironment(a.root, { AGENTMUX_AGENT_SESSION_ID: a.credentials.agentSessionId, AGENTMUX_AGENT_CAPABILITY: a.capability, NODE_NO_WARNINGS: '1' }))
  const inspect = (operationId: string) => local.call('message.read', { operationId }, { credentials: a.credentials })
  calls.length = 0
  return { a, b, trust, calls, reads, tab, region, send, inspect, bind, snapshot, loseAck: () => { loseAck = true } }
}

it('delivers a managed CLI Region to the original mounted Inbox and keeps a same-SID local Region independent', async () => {
  const f = await fixture()
  await f.trust()
  const sent = await f.send('remote-operation', f.region, ['--expect-run', 'run-recipient'])
  expect(sent.code, sent.stderr).toBe(0)
  const { result } = JSON.parse(sent.stdout)
  expect(result).toMatchObject({ deliveryMode: 'reference', recipientInbox: { diskDurability: 'confirmed', runtimeId: f.b.owner.runtimeId },
    envelope: { senderRuntimeId: f.a.owner.runtimeId, recipientRuntimeId: f.b.owner.runtimeId, senderSessionId: 'sender', senderRunId: 'run-sender',
      recipientSessionId: 'recipient', recipientRunId: 'run-recipient', body: text, recipientInputEpoch: epoch } })
  expect((await f.inspect('remote-operation')).message).toMatchObject({ peerInbox: result.recipientInbox, deliveryMode: 'outbox' })
  expect((await f.b.queue.listAfter()).map(item => item.envelope)).toEqual([result.envelope])
  expect(f.calls.filter(method => method === 'message.federation.intake')).toHaveLength(1)
  expect(f.calls.filter(method => method === 'space.inspect')).toHaveLength(1)
  expect(f.calls.filter(method => method === 'runtime.invoke')).toHaveLength(1)
  expect(f.calls).not.toContain('settings.hosts.message-trusted-sources')
  const before = f.calls.slice()
  const local = await f.send('local-operation', 'local-view')
  expect(local.code, local.stderr).toBe(0)
  expect(JSON.parse(local.stdout).result.envelope).toMatchObject({ recipientSessionId: 'recipient', body: text })
  expect(f.calls).toEqual(before)
  expect(f.a.inner.kernel.input).not.toHaveBeenCalled()
  expect(f.b.inner.kernel.input).not.toHaveBeenCalled()
  expect(f.b.rawInput).not.toHaveBeenCalled()
}, 30000)

it('requires independent message trust and keeps the original signed body for an explicit retry', async () => {
  const f = await fixture()
  const refused = await f.send('needs-trust')
  expect(JSON.parse(refused.stderr).error.code).toBe('AGENT_MESSAGE_SOURCE_UNTRUSTED')
  const original = (await f.inspect('needs-trust')).message!
  expect(original).toMatchObject({ deliveryMode: 'outbox', envelope: { body: text, recipientInputEpoch: epoch } })
  expect(original.peerInbox).toBeUndefined()
  expect(await f.b.queue.listAfter()).toHaveLength(0)
  await f.trust()
  const retry = await f.send('needs-trust')
  expect(retry.code, retry.stderr).toBe(0)
  expect(JSON.parse(retry.stdout).result.messageId).toBe(original.envelope.messageId)
  expect((await f.b.queue.listAfter()).map(item => item.envelope)).toEqual([original.envelope])
  expect(f.reads).toHaveBeenCalledOnce()
}, 30000)

it('retains the original Tab route and Inbox sequence through a lost ACK, rebind and explicit retry', async () => {
  const f = await fixture(['recipient', 'recipient'])
  await f.trust()
  f.loseAck()
  const failure = await f.send('lost-receipt', f.tab)
  expect(failure.stderr).toContain('Lost original receipt after commit')
  const original = (await f.b.queue.listAfter())[0]!
  expect(original.envelope.recipientSessionId).toBe('recipient')
  expect((await f.inspect('lost-receipt')).message?.peerInbox).toBeUndefined()
  const before = f.calls.length
  await f.bind(['other', 'other'])
  const mismatch = await f.send('lost-receipt', f.tab, ['--expect-run', 'run-other'])
  expect(JSON.parse(mismatch.stderr).error.code).toBe('MESSAGE_RECIPIENT_MISMATCH')
  const changed = await f.send('lost-receipt', f.tab, ['--message-id', 'another-mid'])
  expect(JSON.parse(changed.stderr).error.code).toBe('MESSAGE_ID_CONFLICT')
  const changedOperation = await f.send('another-operation', f.tab, ['--message-id', original.envelope.messageId])
  expect(JSON.parse(changedOperation.stderr).error.code).toBe('MESSAGE_ID_CONFLICT')
  const changedEpoch = await f.send('lost-receipt', f.tab, [], 'changed-epoch')
  expect(JSON.parse(changedEpoch.stderr).error.code).toBe('MESSAGE_ID_CONFLICT')
  expect(f.calls).toHaveLength(before)
  const retry = await f.send('lost-receipt', f.tab)
  expect(retry.code, retry.stderr).toBe(0)
  expect(JSON.parse(retry.stdout).result).toMatchObject({ sequence: original.sequence, envelope: original.envelope })
  expect(f.reads).toHaveBeenCalledOnce()
  expect(f.calls.filter(method => method === 'space.inspect')).toHaveLength(1)
  expect(await f.b.queue.listAfter()).toHaveLength(1)
  expect((await f.a.queue.listAfter()).map(item => item.deliveryMode)).toEqual(['outbox'])
  expect(f.b.inner.kernel.input).not.toHaveBeenCalled()
  expect(f.b.rawInput).not.toHaveBeenCalled()
}, 30000)

it('rejects ambiguous, stale, foreign and unconfirmed targets before signing or delivering', async () => {
  const f = await fixture(['recipient', 'other'])
  await f.trust()
  async function refuse(id: string, target: string, code: string, extra?: string[]) {
    const result = await f.send(id, target, extra)
    expect(result.code, result.stdout).toBe(1)
    expect(JSON.parse(result.stderr).error.code, result.stderr).toBe(code)
    expect((await f.inspect(id)).message).toBeNull()
    return JSON.parse(result.stderr).error
  }
  const ambiguous = await refuse('ambiguous', f.tab, 'MESSAGE_TARGET_NOT_UNIQUE')
  expect(ambiguous.candidates).toContainEqual({ agentSessionId: 'recipient', regionIds: [f.region] })
  const mixed = await f.send('mixed-host', f.region, ['--host', 'display-name'])
  expect(mixed.code).not.toBe(0)
  expect(mixed.stderr).toContain('Use --host only with --to-session')
  await refuse('unsupported', f.region, 'CONTROL_PERMISSION_DENIED', ['--execution', 'immediate'])
  await refuse('wrong-run', f.region, 'MESSAGE_RECIPIENT_MISMATCH', ['--expect-run', 'old-run'])
  await refuse('unbound', f.region + 'altered', 'MESSAGE_RECIPIENT_MISMATCH')
  await f.bind(['other', 'recipient'])
  await refuse('rebound', f.region, 'MESSAGE_RECIPIENT_MISMATCH')
  await f.bind(['recipient', 'other'], 'foreign-executor')
  await refuse('foreign', f.region, 'MESSAGE_RECIPIENT_MISMATCH')
  f.snapshot.source.ownerInstanceId = 'stale-instance'
  await refuse('old-instance', f.region, 'MESSAGE_RECIPIENT_MISMATCH')
  expect(f.calls).not.toContain('message.federation.intake')
  expect(await f.a.queue.listAfter()).toHaveLength(0)
  expect(await f.b.queue.listAfter()).toHaveLength(0)
  expect(f.b.inner.kernel.input).not.toHaveBeenCalled()
  expect(f.b.rawInput).not.toHaveBeenCalled()
}, 30000)
