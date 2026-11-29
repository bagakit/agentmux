import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxMemoryAgentSessionStore, connectAgentMuxRpc, readSpaceSnapshot } from '@agentmux/core'
import { loadNativeRelayClientKeyPair } from '@agentmux/core/relay-identity'
import { exportPublicKey } from '@agentmux/relay/e2ee'
import { mobileWebFixture } from '../../host/test/helpers/mobile-web-fixture.js'
import { headlessFixture, until } from '../../../packages/core/test/helpers/headless-runtime-fixture.js'
import { RuntimeController } from '../src/main/runtime-controller.js'
import { DEFAULT_CONFIG } from '../src/main/config-store.js'
import { meshSpaceSourceId } from '../src/shared/mesh-space-source.js'
import { spaceMountTransport } from './helpers/space-mount-fixture.js'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  const errors: unknown[] = []
  for (const close of cleanup.splice(0).reverse()) try { await close() } catch (cause) { errors.push(cause) }
  vi.unstubAllEnvs()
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
  const folders = await desktop.api.call('meshFolders', { hostId })
  const folder = folders.find(item => item.target.zoneId === saved.zoneId)!
  expect(folder).toMatchObject({ target: { hostId, reference: saved.reference, zoneId: saved.zoneId, workspaceId: saved.workspaceId }, resource: { path: remote.native.root } })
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
  expect(linkReads.mock.calls.filter(([method]) => method === 'mesh.group.link')).toHaveLength(2)
  expect((await readSpaceSnapshot(remoteRpc, saved.reference)).revision).toBe(current.revision)
  await expect(desktop.api.call('meshFolders', { hostId: meshSpaceSourceId({ ...originalSource, runtimeId: source.owner.runtimeId }) })).rejects.toMatchObject({ code: 'MESH_LINK_UNAVAILABLE' })

  const policy = await remoteRpc.call('settings.mesh.inspect', {})
  const revoked = await remoteRpc.call('settings.mesh.configure', { expectedRevision: policy.revision, operationId: 'withdraw-original-device',
    configuration: { ...policy.configuration, endpointAccess: { allowedClientKeys: [] } } })
  await until(() => remoteRpc.call('mesh.inspect', {}), value => value.activeRevision === revoked.settings.revision, 'device approval withdrawal')
  await expect(desktop.api.call('snapshot', { hostId, reference: saved.reference })).rejects.toBeDefined()
  expect((await remote.client.statusAgent(agentSessionId)).run).toMatchObject({ runId: run.runId, state: 'running' })
}, 120_000)
