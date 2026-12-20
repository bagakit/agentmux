import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, AgentMuxRpcService, AgentMuxSpatialStateStore, AgentMuxMemoryAgentSessionStore, connectAgentMuxRpc, readSpaceSnapshot } from '@agentmux/core'
import { loadNativeRelayClientKeyPair } from '@agentmux/core/relay-identity'
import { exportPublicKey, generateKeyPair } from '@agentmux/relay/e2ee'
import { mobileWebFixture } from '../../host/test/helpers/mobile-web-fixture.js'
import * as relay from '@agentmux/core/public-rpc-relay'
import { createSpaceSessionsFixture } from '../../../packages/core/test/helpers/space-session-fixture.js'
import { MeshSpaceConnections } from '../src/main/mesh-space-connections.js'
import { headlessFixture, until } from '../../../packages/core/test/helpers/headless-runtime-fixture.js'
import { RuntimeController } from '../src/main/runtime-controller.js'
import { configOwnerFixture } from './helpers/config-owner-fixture.js'
import { executeSettingsControl } from '../src/main/settings-control.js'
import { parseAgentMuxCliInvocation } from '../../../packages/core/src/agentmux-cli-commands.js'
import { parseRpcControlResult, rpcControlRequest } from '../../../packages/core/src/rpc-business-codec.js'
import { createHostSpatialPresentation } from '../../host/src/spatial-presentation.js'
import { createHostWorkspaceResources } from '../../host/src/workspace-resources.js'
import { createHostFolderDirectoryOwner } from '../../host/src/folder-directory-owner.js'
import { AgentMuxCreationAuthority } from '../../../packages/core/src/agent-creation-authority.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { mountedInboxPort } from './helpers/mounted-inbox-port.js'
import { AgentMuxRpcService as SourceRpcService } from '../../../packages/core/src/public-rpc-service.js'
import { readSpacePathStyle } from '../src/main/space-path-style.js'
import { DEFAULT_CONFIG } from '../src/main/config-store.js'
import { meshSpaceSourceId } from '../src/shared/mesh-space-source.js'
import { spaceMountTransport } from './helpers/space-mount-fixture.js'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  const errors: unknown[] = []
  for (const close of cleanup.splice(0).reverse()) try { await close() } catch (cause) { errors.push(cause) }
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  if (errors.length) throw new AggregateError(errors, 'Private native Mesh Space cleanup failed')
})

async function availablePort() {
  const listener = createServer()
  await new Promise<void>((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve) })
  const address = listener.address()
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
  if (!address || typeof address === 'string') throw new Error('Private gateway address unavailable.')
  return address.port
}

it('renews a rejected Mesh owner on the next member read while an older conversation retains its loan', async () => {
  const f = await createSpaceSessionsFixture(cleanup), agentSessionId = 'retained-member'
  const original = await f.d.put(agentSessionId)
  const admitted = await f.admit('D-in-B', f.d.owner.runtimeId, agentSessionId, 'retained-member-open')
  const source = { runtimeId: f.b.owner.runtimeId, domain: 'member-source', peerId: 'a'.repeat(64),
    serverId: 'member-entry', daemonPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' }
  const open = vi.fn(async () => {
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.b.server.path } })
    vi.spyOn(rpc, 'dispose')
    return rpc
  })
  const mesh = new MeshSpaceConnections(open)
  cleanup.push(() => mesh.dispose())
  const conversation = mesh.transport(source)
  const release = conversation.retainReader()
  cleanup.push(release)
  const originalFence = await conversation.acquireReadingFence()
  const originalRpc = await open.mock.results[0]!.value
  const member = mesh.transport(source)
  const read = () => member.rpc.call('space.member.call', {
    target: { reference: f.reference, regionId: admitted.address.regionId, runtimeId: f.d.owner.runtimeId, agentSessionId, expectedRun: original.run },
    call: { method: 'runtime.owner.identity', params: { expectedRuntimeId: f.d.owner.runtimeId } }
  })
  await read()
  await f.b.disconnect()
  await f.b.reconnect()
  await expect(read()).rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })
  expect(open).toHaveBeenCalledTimes(1)
  await read()
  expect(open).toHaveBeenCalledTimes(2)
  expect(originalRpc.dispose).not.toHaveBeenCalled()
  expect(() => conversation.viewReleasePort(originalFence)).toThrow()
  release()
  await vi.waitFor(() => expect(originalRpc.dispose).toHaveBeenCalledOnce())
})

it('keeps Mesh conversation returns on their issuing client across a Runtime change and a foreign receipt', async () => {
  const f = await createSpaceSessionsFixture(cleanup), agentSessionId = 'mesh-original'
  const session = await f.d.put(agentSessionId)
  const admission = await f.admit('D-in-B', f.d.owner.runtimeId, agentSessionId, 'mesh-original-open')
  const hostId = meshSpaceSourceId({ runtimeId: f.b.owner.runtimeId, domain: 'mesh-original', peerId: 'a'.repeat(64),
    serverId: 'mesh-endpoint', daemonPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' })
  const input = { hostId, target: { kind: 'conversation' as const, reference: f.reference, regionId: admission.address.regionId,
    runtimeId: f.d.owner.runtimeId, agentSessionId, expectedAdmission: { kind: 'creation' as const, operationId: admission.requestId } } }
  const open = vi.fn(async () => {
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.b.server.path } })
    vi.spyOn(rpc, 'dispose')
    return rpc
  })
  const mesh = new MeshSpaceConnections(open)
  cleanup.push(() => mesh.dispose())
  const desktop = spaceMountTransport(cleanup, [], structuredClone(DEFAULT_CONFIG))
  Object.assign(desktop.runtime, { meshSpace: mesh })
  const reader = await desktop.api.reading(input, () => {})
  cleanup.push(reader.dispose)
  const read = () => reader.call('conversationRead', { input: { limit: 1 } })
  const first = await read()
  const original = await open.mock.results.at(-1)!.value
  expect(original.dispose).not.toHaveBeenCalled()
  const release = f.d.core.releaseConversationView.bind(f.d.core)
  const returns = vi.spyOn(f.d.core, 'releaseConversationView')
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await f.b.disconnect()
  await f.b.reconnect()
  await expect(read()).rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })
  const current = await read()
  expect(original.dispose).toHaveBeenCalledOnce()
  const currentRpc = await open.mock.results.at(-1)!.value
  const calls = vi.spyOn(currentRpc, 'call')
  open.mockClear()
  await expect(reader.call('conversationRelease', { viewId: first.window.id })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  expect(calls).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  expect(returns).not.toHaveBeenCalled()
  const peer = await read()
  returns.mockImplementationOnce(async request => ({ ...await release(request), viewId: peer.window.id }))
  await expect(reader.call('conversationRelease', { viewId: current.window.id })).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  expect(f.d.core['conversationReadState']['views'].has(peer.window.id)).toBe(true)
  reader.dispose()
  await vi.waitFor(() => expect(currentRpc.dispose).toHaveBeenCalledOnce())
  expect(open).not.toHaveBeenCalled()
  expect(returns.mock.calls.map(([request]) => request.view)).toEqual([current.window.view, peer.window.view])
  expect(warnings).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  expect((await f.d.core.readAgentSession(agentSessionId))?.run).toEqual(session.run)
  await f.d.core.releaseConversationView({ hostId: 'local', agentSessionId, view: first.window.view! })
})

it('mounts the original Folder and live member through a signed Mesh device without enrolling another Host', async () => {
  const source = await headlessFixture({ cli: true }); cleanup.push(source.cleanup)
  const remote = await mobileWebFixture({ nativeRecord: true, liveContinuityTest: true }); cleanup.push(remote.close)
  vi.stubEnv('HOME', source.env.HOME)
  const key = await loadNativeRelayClientKeyPair()
  const localRpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: source.socketPath } }); cleanup.push(() => localRpc.dispose())
  const remoteRpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: remote.native.socketPath } }); cleanup.push(() => remoteRpc.dispose())
  const [local, target] = await Promise.all([localRpc, remoteRpc].map(rpc => until(() => rpc.call('settings.mesh.inspect', {}), value => value.identity !== null, 'original Mesh identity')))
  const networkId = 'native-space-signed', port = await availablePort()
  const entry = { endpoint: `127.0.0.1:${port}`, useTls: false }
  const group = await localRpc.call('mesh.group.create', { expectedRevision: local!.revision, operationId: 'create-native-space-group', validUntil: Date.now() + 600_000,
    configuration: { ...local!.configuration, networkId, role: 'gateway', listen: { host: '127.0.0.1', port }, advertisedIngress: [entry] } })
  await until(() => localRpc.call('mesh.inspect', {}), value => value.gateway.state === 'listening', 'signed entry listener')
  const admission = { expectedRevision: target!.revision, operationId: 'admit-original-workface',
    invitation: { authorityPublicKey: group.group!.authorityPublicKey, entryPeerId: group.identity!.peerId, entry },
    configuration: { ...target!.configuration, networkId, role: 'participant' as const,
      endpointAccess: { allowedClientKeys: [exportPublicKey(key.publicKey)] } } }
  expect((await remoteRpc.call('mesh.group.join', admission)).receipt.state).toBe('pending')
  await localRpc.call('mesh.group.approve', { operationId: admission.operationId, peerId: target!.identity!.peerId })
  expect((await remoteRpc.call('mesh.group.join', admission)).receipt.state).toBe('approved')

  const runtimeId = remote.native.owner.runtimeId
  const saved = await remoteRpc.call('space.folder.register', { runtimeId, workspaceId: 'original-workspace',
    expectedResource: { hostId: 'local', workspacePath: remote.native.root, projectRootPath: remote.native.root } })
  const { agentSessionId, run } = remote.session
  const tabId = 'retained-original-tab', regionId = 'retained-original-agent'
  await remoteRpc.call('space.apply', { reference: saved.reference, expectedRevision: saved.revision, changes: {
    tabs: [{ tabId, zoneId: saved.zoneId, workspaceId: saved.workspaceId, name: 'Original work', regionIds: [regionId] }],
    regions: [{ tabId, regionId, kind: 'agent', agentSessionId, runId: run.runId,
      execution: { hostId: 'local', runtimeId, cwd: remote.native.root } }]
  } })
  const original = await readSpaceSnapshot(remoteRpc, saved.reference)
  const worktreePath = join(remote.native.root, 'separate-tree')
  await remoteRpc.call('space.apply', { reference: saved.reference, expectedRevision: original.revision, changes: {
    zones: [{ zoneId: 'separate-tree-zone', workspaceId: 'separate-tree-workspace', directoryPath: worktreePath,
      hostId: 'local', kind: 'worktree', branch: 'review' }],
    bindings: [...original.scope.bindings, { zoneId: 'separate-tree-zone', spaceId: saved.reference.spaceId }]
  } })
  const beforeMembers = await readSpaceSnapshot(remoteRpc, saved.reference)
  const baseline = await remoteRpc.call('space.ls', { target: {}, directory: true })
  const additional = Array.from({ length: 64 }, (_value, index) => ({ tabId: `other-tab-${index}`, regionId: `other-region-${index}` }))
  await remoteRpc.call('space.apply', { reference: saved.reference, expectedRevision: beforeMembers.revision, changes: {
    tabs: additional.map(({ tabId, regionId }) => ({ tabId, zoneId: 'separate-tree-zone', workspaceId: 'separate-tree-workspace', name: null, regionIds: [regionId] })),
    regions: additional.map(({ tabId, regionId }) => ({ tabId, regionId, kind: 'launcher', agentSessionId: null, runId: null,
      execution: { hostId: 'local', runtimeId, cwd: worktreePath } }))
  } })
  const current = await readSpaceSnapshot(remoteRpc, saved.reference)
  const cli = JSON.parse(execFileSync(process.execPath, [resolve('packages/core/dist/agentmux.js'), '--endpoint', 'unix:' + remote.native.socketPath,
    'space', 'ls', '--directory'], { env: remote.native.env, encoding: 'utf8' }))
  expect(cli.result).toEqual(baseline)
  expect((await remoteRpc.call('space.ls', { target: {} })).catalog.tabs.length).toBeGreaterThanOrEqual(additional.length)
  const published = await until(() => localRpc.call('mesh.inspect', {}), observation =>
    observation.network?.routes.some(route => route.endpoint?.runtimeId === runtimeId) === true, 'signed route to original Space')
  const route = published.network!.routes.find(value => value.endpoint?.runtimeId === runtimeId)!
  const originalSource = { domain: networkId, peerId: route.originPeerId, serverId: route.serverId, ...route.endpoint! }
  const hostId = meshSpaceSourceId(originalSource)
  const runtime = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), async () => { throw new Error('Mesh Space must not create another Host.') })
  cleanup.push(() => { desktop.routes.clear(); return runtime.dispose() })
  const linkReads = vi.spyOn(localRpc, 'call')
  const carrier = { forwardRpc: localRpc.call.bind(localRpc), subscribeRpc: localRpc.subscribe.bind(localRpc), dispose: async () => {} }
  const desktop = spaceMountTransport(cleanup, [{ id: 'local', carrier }], structuredClone(DEFAULT_CONFIG), runtime)
  // Topology and original endpoint stay unchanged. A different viewing
  // device must see the endpoint's refusal through the actual IPC boundary.
  const connect = relay.createAgentMuxRpcRelayClient
  const other = vi.spyOn(relay, 'createAgentMuxRpcRelayClient').mockImplementationOnce(options =>
    connect({ ...options, keyPair: generateKeyPair() }))
  try {
    await expect(desktop.api.call('meshFolders', { hostId })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  } finally { other.mockRestore() }
  const fingerprint = await desktop.api.call('meshAccessFingerprint', {})
  const receiving = await until(() => remoteRpc.call('mesh.inspect', { deviceAccess: true }),
    state => Boolean(state.network?.deviceAccessCandidates?.some(device => device.runtimeId === source.owner.runtimeId)),
    'original requesting device published to the receiver')
  expect(receiving.network!.deviceAccessCandidates!.find(device => device.runtimeId === source.owner.runtimeId))
    .toMatchObject({ keyFingerprint: fingerprint, clientPublicKey: exportPublicKey(key.publicKey) })
  linkReads.mockClear()
  const folders = await desktop.api.call('meshFolders', { hostId })
  const links = () => linkReads.mock.calls.filter(([method]) => method === 'mesh.group.link').length
  const beforeStyle = links()
  const style = await desktop.api.call('pathStyle', { hostId, expectedRuntimeId: runtimeId })
  expect(style).toMatchObject({ runtimeId, home: remote.native.env.HOME })
  expect(style.home).not.toBe(source.env.HOME)
  expect(links() - beforeStyle).toBe(1)
  const index = await desktop.api.call('meshSpaceIndex', { hostId })
  expect(index.find(item => item.target.reference.spaceId === saved.reference.spaceId)).toEqual({
    target: { hostId, reference: saved.reference }, resource: { hostId: current.scope.space!.hostId, name: current.scope.space!.name, path: current.scope.space!.directoryPath }
  })
  const folder = folders.find(item => item.target.zoneId === saved.zoneId)!
  expect(folder).toMatchObject({ target: { hostId, reference: saved.reference, zoneId: saved.zoneId, workspaceId: saved.workspaceId }, resource: { path: remote.native.root } })
  const sockets: WebSocket[] = []
  const clients: relay.AgentMuxRpcRelayClient[] = []
  const openRelay = relay.createAgentMuxRpcRelayClient
  const factory = vi.spyOn(relay, 'createAgentMuxRpcRelayClient').mockImplementation(options => {
    const client = openRelay({ ...options, createWebSocket(url) {
      const socket = new WebSocket(url)
      sockets.push(socket)
      return socket
    } })
    clients.push(client)
    return client
  })
  const input = { hostId, target: { reference: saved.reference, regionId, runtimeId, agentSessionId, expectedRun: run } }
  const reader = await runtime.openMountedSpaceMember(input, DEFAULT_CONFIG, () => {}, new AbortController().signal)
  cleanup.push(reader.dispose)
  const read = () => reader.call('conversationRead', { input: { limit: 1 } })
  const page = await read()
  expect(sockets.at(-1)?.readyState).toBe(WebSocket.OPEN)
  const opened = sockets.length
  const peer = await read(), last = await read()
  expect(sockets).toHaveLength(opened)
  const receipts = await Promise.all([page, peer].map(value => reader.call('conversationRelease', { viewId: value.window.id })))
  expect(receipts.map(value => value.viewId)).toEqual([page.window.id, peer.window.id])
  expect(receipts.every(value => value.released)).toBe(true)
  expect(sockets).toHaveLength(opened)
  const client = clients.at(-1)!
  const request = { jsonrpc: '2.0' as const, id: 'original-owner', method: 'runtime.owner.identity', params: { expectedRuntimeId: runtimeId } }
  const response = vi.fn(), cancel = new AbortController()
  const held = await client.open(request, response, () => {}, new AbortController().signal, false)
  await vi.waitFor(() => expect(response).toHaveBeenCalledOnce())
  const queued = (signal: AbortSignal) => client.open({ ...request, id: 'queued' }, vi.fn(), () => {}, signal, false, true)
  const stopped = queued(cancel.signal)
  cancel.abort()
  await expect(stopped).rejects.toMatchObject({ code: 'CONTROL_CANCELLED' })
  const interrupted = queued(new AbortController().signal)
  for (const socket of sockets) socket.close()
  await expect(interrupted).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  await held.dispose()
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await expect(reader.call('conversationRelease', { viewId: last.window.id })).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  await reader.dispose()
  expect(warnings).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ code: 'CONTROL_UNAVAILABLE' }))
  warnings.mockRestore()
  expect(sockets).toHaveLength(opened)
  factory.mockRestore()
  const mounted = await desktop.api.watch({ hostId, reference: folder.target.reference }, () => {})
  cleanup.push(mounted.dispose)
  expect(mounted.initial).toEqual(current)
  expect(folders).toContainEqual(expect.objectContaining({ target: expect.objectContaining({ zoneId: 'separate-tree-zone' }),
    resource: expect.objectContaining({ path: worktreePath, repoPath: remote.native.root, branch: 'review' }) }))
  const member = await desktop.api.member({ hostId, target: { reference: saved.reference, regionId, runtimeId, agentSessionId, expectedRun: run } }, () => {})
  cleanup.push(member.dispose)
  expect((await member.call('read', {})).control).toMatchObject({ agentSessionId, run })
  const attached = await member.call('attach', { afterByte: 0 })
  expect(attached.session.control).toMatchObject({ agentSessionId, run })
  expect(attached.attachmentId).toBeTruthy()
  await writeFile(join(remote.native.env.AGENTMUX_STATE_DIRECTORY!, 'remote-view-output-phase'), 'before')
  const replay = await until(() => member.call('replay', { attachmentId: attached.attachmentId, afterByte: 0 }),
    result => Buffer.concat(result.replay.map(event => event.dataBytes)).toString('utf8').includes('remote-view-output-before-'), 'original Run bytes through the mounted member')
  expect(replay.replay.every(event => event.runId === run.runId)).toBe(true)
  expect(links()).toBe(4 + opened)

  // The private device owns both the file and the live Session. The directory
  // observer can ask for the former without reading the latter's workface.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="8"/></svg>'
  await writeFile(join(remote.native.root, 'icon.svg'), svg)
  const icon = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
  const project = { hostId, reference: saved.reference, resourceHostId: 'local', repoPath: remote.native.root }
  expect(await desktop.api.call('folderAppearance', project)).toMatchObject({ icon })
  const scoped = JSON.parse(execFileSync(process.execPath, [resolve('packages/core/dist/agentmux.js'), '--endpoint', 'unix:' + remote.native.socketPath,
    'space', 'inspect', '--space', saved.reference.spaceId, '--presentation-appearance'], { env: remote.native.env, encoding: 'utf8' }))
  expect(scoped.result.catalog).toMatchObject({ tabs: [], regions: [], locations: [], appearance: [{ spaceId: saved.reference.spaceId, image: { dataUrl: icon } }] })
  expect(scoped.result.catalog.agentPresentation).toBeUndefined()
  expect((await readSpaceSnapshot(remoteRpc, saved.reference)).revision).toBe(current.revision)
  await expect(desktop.api.call('meshFolders', { hostId: meshSpaceSourceId({ ...originalSource, runtimeId: source.owner.runtimeId }) })).rejects.toMatchObject({ code: 'MESH_LINK_UNAVAILABLE' })

  // This private device can already read the live member. Message intake still
  // needs the original sending Core's independently approved signing identity.
  const sender = await rpcOwnerFixture(['mesh-sender'], undefined, undefined, root => ({
    creationAuthority: new AgentMuxCreationAuthority({ stateDirectory: join(root, 'authority'), runtimeId: 'sender-core' })
  }))
  cleanup.push(sender.close)
  const { port: messageProjection, region } = mountedInboxPort(runtime, folder.target, current, cleanup)
  const messages = new SourceRpcService({ coreClients: sender.coreClients, messageProjection })
  const send = () => messages.call('agent.send', { target: { kind: 'region', regionId: region },
    expectedRun: run, operationId: 'private-mesh-inbox', text: 'Private mounted message' },
    { transport: 'unix', caller: sender.credentials })
  await expect(send()).rejects.toMatchObject({ code: 'AGENT_MESSAGE_SOURCE_UNTRUSTED' })
  const signer = await sender.client.agentMessageAuthority()
  const { authority } = await remoteRpc.call('settings.hosts.message-trusted-sources', { hostId: 'local' })
  await remoteRpc.call('settings.hosts.trust-message-source', { hostId: 'local', input: {
    sourceRuntimeId: signer.runtimeId, publicKey: signer.publicKey, targetRuntimeId: runtimeId, targetKeyFingerprint: authority.fingerprint
  } })
  const delivered = await send()
  expect(delivered).toMatchObject({ recipientInbox: { runtimeId, diskDurability: 'confirmed' },
    envelope: { senderRuntimeId: signer.runtimeId, recipientSessionId: agentSessionId, recipientRunId: run.runId } })
  expect((await send()).sequence).toBe(delivered.sequence)

  const policy = await remoteRpc.call('settings.mesh.inspect', {})
  const revoked = await remoteRpc.call('settings.mesh.configure', { expectedRevision: policy.revision, operationId: 'withdraw-original-device',
    configuration: { ...policy.configuration, endpointAccess: { allowedClientKeys: [] } } })
  await until(() => remoteRpc.call('mesh.inspect', {}), value => value.activeRevision === revoked.settings.revision, 'device approval withdrawal')
  await expect(desktop.api.call('snapshot', { hostId, reference: saved.reference })).rejects.toBeDefined()
  await expect(desktop.api.call('folderAppearance', project)).rejects.toBeDefined()
  expect((await remote.client.statusAgent(agentSessionId)).run).toMatchObject({ runId: run.runId, state: 'running' })
}, 120_000)

it.each([false, true])('reads the original Desktop setting (%s) under the home observation fence', async copyPathsAsAbsolute => {
  const original = await configOwnerFixture({ copyPathsAsAbsolute })
  const bytes = await original.bytes()
  const rpc = new AgentMuxRpcService({ execute: request => {
    if (request.operation !== 'settings.get') throw Error('Expected one read of the original preference')
    return executeSettingsControl(request, original.owner)
  } })
  const fence = { runtimeId: 'original', ownerInstanceId: 'original-instance' }
  const methods: string[] = []
  const result = await readSpacePathStyle({ call: async (method, input, context) => {
    methods.push(method)
    expect(context?.runtimeFence).toBe(fence)
    if (method === 'settings.hosts.home') {
      expect(input).toEqual({ hostId: 'local' })
      return { routeHostId: 'local', homeDirectory: '/studio' } as never
    }
    expect(input).toEqual({ target: 'copyPathsAsAbsolute' })
    return await rpc.call('settings.inspect', { target: 'copyPathsAsAbsolute' },
      { transport: 'unix', principal: { kind: 'user', id: 'original' } }) as never
  } }, fence)
  expect(methods).toEqual(['settings.hosts.home', 'settings.inspect'])
  expect(result).toEqual({ runtimeId: fence.runtimeId, home: '/studio', copyPathsAsAbsolute })
  expect(await original.bytes()).toEqual(bytes)
})

it('reads only original Folder artwork through an already connected SSH carrier and rejects unconfirmed resources', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-icon-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const project = join(root, 'project'), configurationPath = join(root, 'config.json')
  await mkdir(project)
  const workspace = { id: 'original', hostId: 'local', name: 'Original device', path: project }
  const configure = async (spaceObjectIcons = {}, workspaces = [workspace]) =>
    writeFile(configurationPath, JSON.stringify({ workspaces, appearance: { spaceObjectIcons } }))
  await configure()
  const spatialState = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const { spaceId, zoneId } = await spatialState.registerFolder(workspace)
  await spatialState.registerFolder({ ...workspace, id: 'unused', path: join(root, 'unused') })
  const runtimeId = 'original-runtime', hostId = 'original-ssh'
  const identity = { runtimeId, ownerInstanceId: 'original-instance', protocolVersion: 2, processId: process.pid, ctxmux: null, availability: 'connected' }
  const resources = createHostWorkspaceResources(configurationPath, spatialState, () => runtimeId)
  const clients = vi.fn(() => { throw Error('An image request must not enumerate Agent clients.') })
  const spatialPresentation = createHostSpatialPresentation({ configurationPath, resources, clients })
  const server = new AgentMuxControlServer({ socketPath: join(root, 'image.sock'), spatialState, spatialPresentation, coreClients: () => [],
    hostedRuntime: () => ({ call: async () => ({ owner: identity }), assertFence: () => {} }) as never })
  cleanup.push(() => server.stop())
  await server.start()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanup.push(() => rpc.dispose())
  const calls = vi.spyOn(rpc, 'call')
  let connected = true
  const forwardRpc: import('../../../packages/core/src/hosted-client-contract.js').AgentMuxHostedForwardRpc = (method, params, context, fence) =>
    rpc.call(method, params, { ...context, ...(fence ? { runtimeFence: fence } : {}) })
  const carrier = { forwardRpc, subscribeRpc: rpc.subscribe.bind(rpc), runtimeOwnerIdentity: () => identity,
    remoteTransportObservation: () => ({ state: connected ? 'connected' : 'disconnected' }) }
  const selected = { ...workspace, id: 'selected', hostId, kind: 'folder' as const }
  const config = { ...DEFAULT_CONFIG, workspaces: [selected], hosts: [{ id: hostId, kind: 'ssh' as const, label: 'Private', hostname: 'private.invalid', runtimeId }] }
  const { api } = spaceMountTransport(cleanup, [{ id: hostId, carrier }], config)
  const request = { hostId, workspaceId: selected.id, repoPath: project, expectedRuntimeId: runtimeId }
  const target = { spaceId }, reference = { runtimeId, spaceId }
  const params = { target, presentation: 'appearance' as const }
  const exact = await parseAgentMuxCliInvocation(['space', 'inspect', '--space', spaceId, '--presentation-appearance'])
  expect(exact.params).toEqual(params)
  const metadata = await rpc.call('space.inspect', params)
  expect(metadata.catalog).toMatchObject({ tabs: [], regions: [], locations: [], bindings: [{ spaceId, zoneId }],
    appearance: [{ spaceId, preset: 'directory', image: { dataUrl: null } }] })
  expect(metadata.catalog.agentPresentation).toBeUndefined()
  expect(calls).toHaveBeenCalledOnce()
  const artwork = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="9"/></svg>'
  await writeFile(join(project, 'icon.svg'), artwork)
  const icon = 'data:image/svg+xml;base64,' + Buffer.from(artwork).toString('base64')
  expect(await api.call('folderAppearance', request)).toEqual({ kind: 'directory', icon })
  expect(calls.mock.calls.at(-1)).toMatchObject(['space.inspect', params, { runtimeFence: { runtimeId, ownerInstanceId: identity.ownerInstanceId } }])
  await configure({ [spaceId]: 'rocket' })
  expect(await api.call('folderAppearance', request)).toEqual({ kind: 'directory', glyph: 'rocket', icon: null })
  await configure({}, [])
  await expect(api.call('folderAppearance', request)).rejects.toBeDefined()
  const source = { hostId, reference, resourceHostId: 'local', repoPath: project }
  await configure()
  await expect(api.call('folderAppearance', { ...source, repoPath: root })).rejects.toBeDefined()
  calls.mockClear()
  await expect(api.call('folderAppearance', { ...source, resourceHostId: 'other' })).rejects.toBeDefined()
  await expect(api.call('folderAppearance', { ...request, repoPath: root })).rejects.toBeDefined()
  await expect(api.call('folderAppearance', { ...request, expectedRuntimeId: 'another' })).rejects.toBeDefined()
  connected = false
  await expect(api.call('folderAppearance', request)).rejects.toBeDefined()
  expect(calls).not.toHaveBeenCalled()
  expect(clients).not.toHaveBeenCalled()

  // A Core-only directory is read under its original physical witness. A
  // replacement at the same path is unknown and cannot supply another image.
  const independent = join(root, 'independent')
  await mkdir(independent)
  await writeFile(join(independent, 'icon.svg'), artwork)
  const directories = createHostFolderDirectoryOwner(resources, spatialState)
  const authority = { runtimeId, ownerInstanceId: identity.ownerInstanceId }
  const inspected = await directories.inspect({ runtimeId, path: independent }, authority)
  const registered = await directories.register({ runtimeId, directory: inspected.resource! }, authority)
  connected = true
  const original = { ...source, reference: registered.reference, repoPath: independent }
  expect(await api.call('folderAppearance', original)).toMatchObject({ icon })
  await rename(independent, independent + '-prior')
  await mkdir(independent)
  await writeFile(join(independent, 'icon.svg'), artwork)
  await expect(api.call('folderAppearance', original)).rejects.toBeDefined()
  expect(clients).not.toHaveBeenCalled()

  const owner = new AgentMuxRpcService({ spatialState })
  const user = { principal: { kind: 'user' as const, id: 'local-user:' + process.getuid?.() }, transport: 'unix' as const }
  const unsupported = await owner.call('space.inspect', params, user)
  expect(unsupported.catalog.appearance?.[0]?.issue).toBeTruthy()
  await expect(owner.call('space.inspect', params, { ...user, caller: { agentSessionId: 'managed', capability: 'no-image-authority' } })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  for (const invalid of [{ zoneId }, { spaceId, zoneId }, { spaceId, path: root }, { operationId: 'previous' }])
    expect(() => rpcControlRequest('space.inspect', { ...params, target: invalid })).toThrow()
  expect(() => rpcControlRequest('space.ls', params)).toThrow()
  for (const invalid of [['--zone', zoneId], ['--space', spaceId, '--presentation-status'], ['--operation-id', 'previous']])
    await expect(parseAgentMuxCliInvocation(['space', 'inspect', ...invalid, '--presentation-appearance'])).rejects.toBeDefined()
  expect(() => parseRpcControlResult('space.inspect', metadata, { ...params, target: { spaceId: 'other' } })).toThrow()
  expect(() => parseRpcControlResult('space.inspect', { catalog: { ...metadata.catalog, bindings: [] } }, params)).toThrow()
})
