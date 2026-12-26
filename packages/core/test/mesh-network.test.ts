import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { EventEmitter, once } from 'node:events'
import WebSocket from 'ws'
import { hashPublisherToken } from '@agentmux/relay/gateway'
import { RelayMeshNetwork } from '../../relay/src/mesh-network.js'
import { afterEach, expect, it, vi } from 'vitest'
import { fileURLToPath } from 'node:url'
import { generateKeyPair, exportPublicKey } from '@agentmux/relay/e2ee'
import { parseConnectionOffer } from '@agentmux/relay/offer'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { startHeadlessAgentMux } from '../src/headless-runtime.js'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { attachAgentMuxRpcRelaySocket } from '../src/rpc-relay-publisher.js'
import { CoreRelayGateway } from '../src/public-rpc-relay-gateway.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { MeshNetworkState } from '../src/mesh-network-state.js'
import { defaultMeshNetworkConfiguration, parseMeshNetworkParams, parseMeshNetworkResult, type MeshNetworkConfiguration } from '../src/mesh-network.js'
import { AgentMuxError } from '../src/errors.js'
import { durableWriteFile, DurableWriteError } from '../src/durable-write.js'
import { hostRouteScope } from '../src/host-route.js'
import type { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION } from '../src/runtime-owner-protocol.js'

const writeControl = vi.hoisted(() => ({ intercept: undefined as undefined | ((actual: typeof import('../src/durable-write.js').durableWriteFile, ...args: Parameters<typeof import('../src/durable-write.js').durableWriteFile>) => Promise<void>) }))
const readControl = vi.hoisted(() => ({ path: undefined as string | undefined, wait: undefined as (() => Promise<void>) | undefined }))
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    if (args[0] === readControl.path) await readControl.wait?.()
    return actual.open(...args)
  }, readFile: async (...args: Parameters<typeof actual.readFile>) => {
    if (args[0] === readControl.path) await readControl.wait?.()
    return actual.readFile(...args)
  } }
})
const httpControl = vi.hoisted(() => ({ wait: undefined as (() => Promise<void>) | undefined }))
vi.mock('node:http', async original => {
  const actual = await original<typeof import('node:http')>()
  return { ...actual, createServer: (...args: Parameters<typeof actual.createServer>) => {
    const server = actual.createServer(...args), wait = httpControl.wait
    if (wait) {
      httpControl.wait = undefined
      const listen = server.listen.bind(server) as (...args: unknown[]) => typeof server
      server.listen = ((...args: unknown[]) => {
        void wait().then(() => listen(...args))
        return server
      }) as typeof server.listen
    }
    return server
  } }
})
vi.mock('../src/durable-write.js', async original => {
  const actual = await original<typeof import('../src/durable-write.js')>()
  return { ...actual, durableWriteFile: (...args: Parameters<typeof actual.durableWriteFile>) => writeControl.intercept ? writeControl.intercept(actual.durableWriteFile, ...args) : actual.durableWriteFile(...args) }
})

vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>()
  return { ...actual, fork: ((path: string | URL, args: readonly string[], options: import('node:child_process').ForkOptions) => actual.fork(String(path).endsWith('/control-endpoint-listener-worker.js') ? fileURLToPath(new URL('../src/control-endpoint-listener-worker.ts', import.meta.url)) : path, args, options)) as typeof actual.fork }
})
const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  writeControl.intercept = undefined; readControl.path = undefined; readControl.wait = undefined; httpControl.wait = undefined
  vi.restoreAllMocks()
})
async function directory() { const root = await mkdtemp(join(tmpdir(), 'amux-mesh-core-')); cleanup.push(() => rm(root, { recursive: true, force: true })); return root }
const owner = { runtimeId: 'original-core-runtime', ownerInstanceId: 'original-core-instance' }
async function fixture(options: { endpoint?: NonNullable<ConstructorParameters<typeof AgentMuxControlServer>[0]>['meshEndpoint']; http?: boolean } = {}, ownerIdentity = owner) {
  const root = await directory()
  // Controlled original semantic port only for these protocol tests, not Native evidence.
  const identity = { ...ownerIdentity, protocolVersion: AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION, processId: process.pid, ctxmux: null, availability: 'connected' as const }
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), meshState: { directory: root, owner: ownerIdentity },
    ...(options.http ? { http: { host: '127.0.0.1', port: 0, token: 'original-private-operator-token' } } : {}),
    ...(options.endpoint ? { meshEndpoint: options.endpoint } : {}),
    hostedRuntime: () => ({ call: async () => ({ owner: identity }), assertFence: (fence: typeof owner) => { if (fence.runtimeId !== ownerIdentity.runtimeId || fence.ownerInstanceId !== ownerIdentity.ownerInstanceId) throw new AgentMuxError('The actual original owner fence differs.', 'RUNTIME_OWNER_MISMATCH') } }) as unknown as AgentMuxHostedRuntimeService })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
  await vi.waitFor(async () => expect((await rpc.call('settings.mesh.inspect', {})).identity).not.toBeNull())
  const settings = await rpc.call('settings.mesh.inspect', {})
  const config = (overrides: Partial<MeshNetworkConfiguration> = {}): MeshNetworkConfiguration => ({ ...settings.configuration, role: 'participant', networkId: 'private-test-network', members: [{ peerId: settings.identity!.peerId, publicKey: settings.identity!.publicKey }], ...overrides })
  const save = async (configuration: MeshNetworkConfiguration, operationId: string) => rpc.call('settings.mesh.configure', { expectedRevision: (await rpc.call('settings.mesh.inspect', {})).revision, operationId, configuration })
  return { root, server, rpc, settings, config, save }
}

const meshDir = (directory: string, domain: string) => join(directory, 'mesh-domains', createHash('sha256').update(domain).digest('hex'))
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
async function saveDomain(f: Awaited<ReturnType<typeof fixture>>, domain: string) {
  const { revision: expectedRevision } = await f.rpc.call('settings.mesh.inspect', { domain })
  return await f.rpc.call('settings.mesh.configure', { domain, expectedRevision, operationId: 'prepare-' + domain,
    configuration: f.config({ networkId: domain }) })
}

it('a stale new-domain CAS never registers an owner or hides a later original configuration', async () => {
  const f = await fixture(), domain = 'selected-after-conflict'
  const draft = await f.rpc.call('settings.mesh.inspect', { domain })
  expect(draft.configuration.networkId).toBe(domain)
  const configuration = f.config({ networkId: domain })
  await expect(f.rpc.call('settings.mesh.configure', { domain, expectedRevision: 'stale', operationId: 'failed-create', configuration }))
    .rejects.toMatchObject({ code: 'MESH_REVISION_CHANGED', controlFailure: { disposition: 'not_applied' } })
  expect((await f.rpc.call('mesh.networks', {})).networks).toEqual([])
  await expect(readdir(meshDir(f.root, domain))).rejects.toMatchObject({ code: 'ENOENT' })
  const saved = await f.save(configuration, 'owns-original-slot')
  expect((await f.rpc.call('mesh.networks', {})).originalDomain).toBe(domain)
  expect(await f.rpc.call('settings.mesh.inspect', { domain })).toMatchObject({ domain, revision: saved.settings.revision })
})

it('an original admission that becomes pending during domain discovery keeps the original CAS slot', async () => {
  const f = await fixture(), manager = await fixture({ http: true })
  const domainA = 'original-pending-during-read', domainB = 'attempted-original-reassignment'
  const entry = { endpoint: '127.0.0.1:' + manager.server.httpAddress!.port, useTls: false }
  const created = await manager.rpc.call('mesh.group.create', { operationId: 'create-original-group', expectedRevision: manager.settings.revision,
    configuration: { ...manager.settings.configuration, role: 'gateway', networkId: domainA, advertisedIngress: [entry] }, validUntil: Date.now() + 60_000 })
  await vi.waitFor(async () => expect((await manager.rpc.call('mesh.inspect', {})).apply.state).toBe('active'))
  const reading = deferred(), release = deferred()
  readControl.path = join(meshDir(f.root, domainB), 'domain.json')
  readControl.wait = () => { reading.resolve(); return release.promise }
  const reassignment = f.rpc.call('settings.mesh.configure', { expectedRevision: f.settings.revision, operationId: 'would-overwrite-pending',
    configuration: f.config({ networkId: domainB }) }).then(value => ({ value }), error => ({ error }))
  try {
    await reading.promise
    const sameCore = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.server.path } }); cleanup.push(() => sameCore.dispose())
    const pending = await sameCore.call('mesh.group.join', { expectedRevision: f.settings.revision, operationId: 'admit-original-while-read-held',
      configuration: { ...f.settings.configuration, networkId: domainA, role: 'participant' },
      invitation: { authorityPublicKey: created.group!.authorityPublicKey, entryPeerId: manager.settings.identity!.peerId, entry } })
    expect(pending.receipt.state).toBe('pending')
    release.resolve()
    expect(await reassignment).toMatchObject({ error: { code: 'MESH_DOMAIN_MISMATCH', controlFailure: { disposition: 'not_applied' } } })
    expect(await sameCore.call('mesh.group.inspect', { domain: domainA })).toMatchObject({ localJoin: { status: 'pending', operationId: pending.receipt.operationId } })
    expect((await sameCore.call('settings.mesh.inspect', {})).revision).toBe(f.settings.revision)
  } finally { release.resolve() }
})

it('an unreadable original Mesh cannot acquire a guessed second owner while a known other domain remains usable', async () => {
  const f = await fixture(), domainA = 'existing-original', domainB = 'existing-independent'
  const original = f.config({ networkId: domainA })
  const saveA = await f.save(original, 'durable-original')
  const saveB = await saveDomain(f, domainB)
  await f.rpc.dispose(); await f.server.stop()
  const path = join(f.root, 'mesh-network.json')
  await rename(path, path + '.retained')
  await writeFile(path, 'unknown durable settings')
  const server = new AgentMuxControlServer({ socketPath: f.server.path, meshState: { directory: f.root, owner } })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
  const listed = await rpc.call('mesh.networks', {})
  expect(listed.originalDomain).toBeUndefined()
  expect(listed.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'MESH_SETTINGS_UNAVAILABLE' })]))
  await vi.waitFor(async () => expect(await rpc.call('mesh.inspect', { domain: domainB }))
    .toMatchObject({ domain: domainB, apply: { state: 'active' }, activeRevision: saveB.settings.revision }))
  await expect(rpc.call('settings.mesh.configure', { domain: domainA, expectedRevision: saveA.settings.revision, operationId: 'not-a-new-owner', configuration: original }))
    .rejects.toMatchObject({ code: 'MESH_SETTINGS_UNAVAILABLE', controlFailure: { disposition: 'not_applied' } })
  expect(await readFile(path, 'utf8')).toBe('unknown durable settings')
  await expect(readdir(meshDir(f.root, domainA))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('healthy original Mesh inspection and link resolution do not wait for an unrelated stored domain marker', async () => {
  const endpoint = async () => ({ serverId: 'original-independent-reader', keyPair: generateKeyPair(),
    authorize: async () => ({ principal: { kind: 'device' as const, id: 'approved-device' } }) })
  const f = await fixture({ endpoint }), domainB = 'held-unrelated-attachment'
  await f.save(f.config({ role: 'gateway', listen: { host: '127.0.0.1', port: 0 }, advertisedIngress: [{ useTls: false, endpoint: '127.0.0.1:8440' }] }), 'original-listener')
  await saveDomain(f, domainB)
  await f.rpc.dispose(); await f.server.stop()
  const reading = deferred(), release = deferred()
  readControl.path = join(meshDir(f.root, domainB), 'domain.json')
  readControl.wait = () => { reading.resolve(); return release.promise }
  try {
    const server = new AgentMuxControlServer({ socketPath: f.server.path, meshState: { directory: f.root, owner }, meshEndpoint: endpoint })
    await server.start(); cleanup.push(() => server.stop())
    await reading.promise
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
    const domain = f.config().networkId
    await vi.waitFor(async () => {
      const observation = await rpc.call('mesh.inspect', { domain })
      expect(observation.endpoint.state).toBe('available')
      if (observation.endpoint.state === 'available') expect(await rpc.call('mesh.link', { domain, offer: observation.endpoint.offer }))
        .toMatchObject({ observation: { domain }, offer: { serverId: observation.endpoint.offer.serverId } })
    })
    expect((await rpc.call('mesh.networks', {})).issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'MESH_DOMAIN_DISCOVERY_PENDING' })]))
  } finally { release.resolve() }
})

it('a domain selection on the public Unix socket waits for the original owner during HTTP activation', async () => {
  const f = await fixture(), configuration = f.config()
  const old = await f.save(configuration, 'before-activation-window')
  await f.rpc.dispose(); await f.server.stop()
  const binding = deferred(), release = deferred()
  httpControl.wait = () => { binding.resolve(); return release.promise }
  const server = new AgentMuxControlServer({ socketPath: f.server.path, meshState: { directory: f.root, owner },
    http: { host: '127.0.0.1', port: 0, token: 'original-private-operator-token' } })
  const startup = server.start()
  cleanup.push(async () => { await startup; await server.stop() })
  try {
    await binding.promise
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
    let settled = false
    const selecting = rpc.call('settings.mesh.configure', { domain: configuration.networkId, expectedRevision: old.settings.revision, operationId: 'selected-during-bind', configuration })
    void selecting.finally(() => { settled = true }).catch(() => {})
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(settled).toBe(false)
    release.resolve()
    expect(await selecting).toMatchObject({ diskDurability: 'confirmed', settings: { domain: configuration.networkId, operation: { operationId: 'selected-during-bind' } } })
    await expect(readdir(meshDir(f.root, configuration.networkId))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally { release.resolve() }
})

it('the four real public methods durably hot-configure the original Core and retain its network key with a higher restart epoch', async () => {
  const f = await fixture()
  const before = await f.rpc.call('mesh.inspect', {})
  expect(before).toMatchObject({ owner, activeRevision: null, source: 'none', endpoint: { state: 'not-provided' } })
  const saved = await f.save(f.config(), 'original-mesh-save')
  expect(saved.diskDurability).toBe('confirmed')
  await vi.waitFor(async () => expect((await f.rpc.call('mesh.inspect', {})).activeRevision).toBe(saved.settings.revision))
  const active = await f.rpc.call('mesh.inspect', {})
  expect(active).toMatchObject({ apply: { state: 'active' }, identity: { peerId: before.identity!.peerId, epoch: 1 }, network: { state: 'active' } })
  expect(JSON.stringify(active)).not.toContain('secretKey')
  expect((await f.rpc.call('settings.mesh.inspect', { operationId: 'original-mesh-save' })).operation?.status).toBe('confirmed')
  await f.rpc.dispose(); await f.server.stop()
  const nextOwner = { ...owner, ownerInstanceId: 'next-original-instance' }
  const restarted = new CoreRelayGateway(undefined, { directory: f.root, owner: nextOwner }); cleanup.push(() => restarted.stop()); restarted.start()
  await vi.waitFor(async () => expect((await restarted.call('mesh.inspect', {})).apply.state).toBe('active'))
  expect(await restarted.call('mesh.inspect', {})).toMatchObject({ owner: nextOwner, identity: { peerId: before.identity!.peerId, publicKey: before.identity!.publicKey, epoch: 2 }, activeRevision: saved.settings.revision })
})

it('CAS conflicts and original operation mismatch preserve the accepted Mesh configuration', async () => {
  const f = await fixture(), configuration = f.config()
  const request = { expectedRevision: f.settings.revision, operationId: 'accepted', configuration }
  const saved = await f.rpc.call('settings.mesh.configure', request)
  await expect(f.rpc.call('settings.mesh.configure', { ...request, operationId: 'stale-editor' })).rejects.toMatchObject({ code: 'MESH_REVISION_CHANGED', controlFailure: { disposition: 'not_applied' } })
  await expect(f.rpc.call('settings.mesh.configure', { ...request, configuration: { ...configuration, networkId: 'changed-original-intent' } })).rejects.toMatchObject({ code: 'MESH_OPERATION_MISMATCH' })
  expect((await f.rpc.call('settings.mesh.inspect', {})).revision).toBe(saved.settings.revision)
})

it('returns the confirmed public save even when the next settings read fails', async () => {
  const f = await fixture(), configuration = f.config(), operationId = 'original-confirmed-save'
  const current = join(f.root, 'mesh-network.json'), retained = join(f.root, 'retained-mesh-network.json')
  writeControl.intercept = async (actual, path, bytes, options) => {
    await actual(path, bytes, options)
    if (path !== current && JSON.parse(String(bytes)).result?.status === 'confirmed') {
      await rename(current, retained)
      await mkdir(current)
    }
  }
  const reply = await f.rpc.call('settings.mesh.configure', { expectedRevision: f.settings.revision, operationId, configuration })
    .then(result => ({ result }), error => ({ error }))
  expect(reply).toMatchObject({ result: { diskDurability: 'confirmed', settings: { operation: { operationId, status: 'confirmed' }, configuration } } })
  if (!('result' in reply)) throw Error('Original save receipt missing')
  const { result } = reply
  expect(result.settings.revision).toBe(result.settings.operation?.revision)
  await expect(f.rpc.call('settings.mesh.inspect', { operationId })).rejects.toMatchObject({ code: 'MESH_SETTINGS_UNAVAILABLE' })
  await rmdir(current)
  await expect(f.rpc.call('settings.mesh.inspect', { operationId })).rejects.toMatchObject({ code: 'MESH_SETTINGS_UNAVAILABLE' })
  await rename(retained, current)
  expect((await f.rpc.call('settings.mesh.inspect', { operationId })).operation).toEqual(result.settings.operation)
})

it('unknown directory ACK is read back as the same save, without a second configuration or premature adoption', async () => {
  const root = await directory(), adopted: string[] = [], writes: string[] = []
  let fail = true
  const state = new MeshNetworkState({ directory: root, owner, validate: () => {}, adopt: value => adopted.push(value.revision), write: async (path, bytes, options) => {
    writes.push(path); await durableWriteFile(path, bytes, options)
    if (fail && path.endsWith('/mesh-network.json')) { fail = false; throw new DurableWriteError(path, 'after-replace', Error('directory ACK lost')) }
  } })
  const original = await state.inspect(), input = { expectedRevision: original.revision, operationId: 'uncertain-save', configuration: defaultMeshNetworkConfiguration() }
  const result = await state.configure(input, async () => {})
  expect(result.diskDurability).toBe('unknown'); expect(adopted).toEqual([])
  const writesBeforeRead = [...writes]
  expect((await state.inspect(undefined, undefined, true)).operation).toMatchObject({ status: 'unknown', operationId: input.operationId })
  expect(writes).toEqual(writesBeforeRead)
  expect(adopted).toEqual([])
  const read = await state.inspect(input.operationId)
  expect(read.operation).toMatchObject({ operationId: input.operationId, status: 'confirmed', revision: result.settings.revision })
  expect(adopted).toEqual([result.settings.revision])
  expect(writes.filter(path => path.endsWith('/mesh-network.json'))).toHaveLength(2)
  const again = await state.configure(input, async () => {})
  expect(again.diskDurability).toBe('confirmed'); expect(adopted).toHaveLength(1)
})

it('held original ACK inspection cannot overtake or roll back a later CAS save', async () => {
  const root = await directory(), adopted: string[] = []
  let fail = true, hold = false, release!: () => void, entered!: () => void
  const held = new Promise<void>(resolve => { release = resolve }), started = new Promise<void>(resolve => { entered = resolve })
  const state = new MeshNetworkState({ directory: root, owner, validate: () => {}, adopt: value => adopted.push(value.revision), write: async (path, bytes, options) => {
    const value = JSON.parse(String(bytes))
    if (path.endsWith('/mesh-network.json') && hold && value.operationId === 'original-A') { entered(); await held }
    await durableWriteFile(path, bytes, options)
    if (path.endsWith('/mesh-network.json') && fail) { fail = false; throw new DurableWriteError(path, 'after-replace', Error('original ACK lost')) }
  } })
  const initial = await state.inspect(), a = await state.configure({ expectedRevision: initial.revision, operationId: 'original-A', configuration: defaultMeshNetworkConfiguration() }, async () => {})
  hold = true
  const inspection = state.inspect('original-A'); await started
  let bEntered = false
  const saving = state.configure({ expectedRevision: a.settings.revision, operationId: 'later-B', configuration: { ...defaultMeshNetworkConfiguration(), networkId: 'later-domain' } }, async () => { bEntered = true })
  await new Promise<void>(resolve => setImmediate(resolve))
  const overtookHeldInspection = bEntered
  release(); await inspection
  const b = await saving, current = await state.inspect()
  expect(overtookHeldInspection).toBe(false)
  expect(current.revision).toBe(b.settings.revision)
  expect(current.configuration.networkId).toBe('later-domain')
  expect(adopted.at(-1)).toBe(b.settings.revision)
})

it('the semantic writer lease remains held until an already dispatched metadata mutation finishes', async () => {
  const root = await directory()
  vi.spyOn(AgentMuxClient.prototype, 'connect').mockResolvedValue()
  const options = { stateDirectory: root, socketPath: join(root, 'control.sock'), store: new AgentMuxFileAgentSessionStore(join(root, 'sessions.json')) }
  const first = await startHeadlessAgentMux(options); cleanup.push(() => first.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: first.socketPath } }); cleanup.push(() => rpc.dispose())
  const initial = await vi.waitFor(async () => { const value = await rpc.call('settings.mesh.inspect', {}); expect(value.identity).not.toBeNull(); return value })
  let release!: () => void, entered!: () => void, heldOnce = false
  const held = new Promise<void>(resolve => { release = resolve }), started = new Promise<void>(resolve => { entered = resolve })
  writeControl.intercept = async (actual, path, bytes, writeOptions) => {
    if (!heldOnce && path.endsWith('/mesh-network-peer.json') && JSON.parse(String(bytes)).epoch > 0) {
      heldOnce = true
      // The real rename is already dispatched; cancellation cannot undo it.
      const { signal: _dispatchedSignal, ...dispatchedOptions } = writeOptions ?? {}
      await actual(path, bytes, dispatchedOptions); entered(); await held
    } else await actual(path, bytes, writeOptions)
  }
  await rpc.call('settings.mesh.configure', { expectedRevision: initial.revision, operationId: 'owned-write-before-stop', configuration: { ...initial.configuration, role: 'participant', members: [{ peerId: initial.identity!.peerId, publicKey: initial.identity!.publicKey }] } })
  await started
  let stopped = false
  const stopping = first.stop().then(() => { stopped = true })
  try {
    const returnedBeforeMutation = await Promise.race([stopping.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 100))])
    expect(returnedBeforeMutation).toBe(false)
    await expect(startHeadlessAgentMux(options)).rejects.toMatchObject({ code: 'RUNTIME_OWNER_BUSY' })
    expect(stopped).toBe(false)
  } finally { release(); await stopping; writeControl.intercept = undefined }
  const next = await startHeadlessAgentMux(options); cleanup.push(() => next.stop())
  const restored = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: next.socketPath } }); cleanup.push(() => restored.dispose())
  await vi.waitFor(async () => expect((await restored.call('mesh.inspect', {})).identity?.epoch).toBe(2))
  expect(next.ownerIdentity().runtimeId).toBe(first.ownerIdentity().runtimeId)
})

it('unconfirmed epoch bytes are never published and explicit recovery confirms the same reservation', async () => {
  const root = await directory(); let fail = true
  const reservations: unknown[] = []
  const state = new MeshNetworkState({ directory: root, owner, validate: () => {}, adopt: () => {}, write: async (path, bytes, options) => {
    await durableWriteFile(path, bytes, options)
    if (path.endsWith('/mesh-network-peer.json')) { const value = JSON.parse(String(bytes)); if (value.epoch > 0) { reservations.push(value); if (fail) { fail = false; throw new DurableWriteError(path, 'after-replace', Error('original epoch ACK lost')) } } }
  } })
  await state.identity.initializeIdentity()
  await expect(state.identity.reserveEpoch()).rejects.toMatchObject({ code: 'MESH_EPOCH_UNCONFIRMED' })
  expect(state.identity.publicIdentity()!.epoch).toBe(0)
  const recovered = await state.identity.reserveEpoch()
  expect(recovered.epoch).toBe(1)
  expect(reservations).toHaveLength(2); expect(reservations[0]).toEqual(reservations[1])
})

it('a damaged original key is retained, remains private, and can be restored without replacing Core', async () => {
  const root = await directory(), original = new MeshNetworkState({ directory: root, owner, validate: () => {}, adopt: () => {} })
  await original.identity.initializeIdentity()
  const path = join(root, 'mesh-network-peer.json'), bytes = await readFile(path, 'utf8')
  const secret = 'damaged-private-key-do-not-print'; await writeFile(path, secret)
  const state = new MeshNetworkState({ directory: root, owner, validate: () => {}, adopt: () => {} })
  await expect(state.identity.initializeIdentity()).rejects.toMatchObject({ code: 'MESH_IDENTITY_UNCONFIRMED' })
  expect(await readFile(path, 'utf8')).toBe(secret)
  expect(JSON.stringify(await state.inspect())).not.toContain(secret)
  await writeFile(path, bytes); await state.identity.initializeIdentity()
  expect(state.identity.publicIdentity()).toEqual(original.identity.publicIdentity())
})

it('epoch reservation never overwrites an original key that became unreadable after startup', async () => {
  const root = await directory(), state = new MeshNetworkState({ directory: root, owner, validate: () => {}, adopt: () => {} })
  await state.identity.initializeIdentity()
  const path = join(root, 'mesh-network-peer.json'), original = await readFile(path, 'utf8')
  await writeFile(path, 'original key temporarily unreadable')
  await expect(state.identity.reserveEpoch()).rejects.toMatchObject({ code: 'MESH_EPOCH_UNCONFIRMED' })
  expect(await readFile(path, 'utf8')).toBe('original key temporarily unreadable')
  await writeFile(path, original)
  expect((await state.identity.reserveEpoch()).epoch).toBe(1)
})

it('restart with a missing configured peer key retains its identity and settings while Unix remains available', async () => {
  const f = await fixture(), configuration = f.config(), saved = await f.save(configuration, 'configured-original-network')
  await vi.waitFor(async () => expect((await f.rpc.call('mesh.inspect', {})).activeRevision).toBe(saved.settings.revision))
  const keyPath = join(f.root, 'mesh-network-peer.json'), original = await readFile(keyPath, 'utf8')
  await f.rpc.dispose(); await f.server.stop(); await rm(keyPath)
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'restored.sock'), meshState: { directory: f.root, owner: { ...owner, ownerInstanceId: 'after-key-missing' } } })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
  await vi.waitFor(async () => expect((await rpc.call('mesh.inspect', {})).apply.state).toBe('unavailable'))
  await expect(readFile(keyPath)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await rpc.call('settings.mesh.inspect', {}))).toMatchObject({ revision: saved.settings.revision, identity: null, configuration })
  expect((await rpc.call('system.endpoint', {})).publication!.state).toBe('available')
  await writeFile(keyPath, original)
  const restored = await rpc.call('settings.mesh.configure', { expectedRevision: saved.settings.revision, operationId: 'restore-original-network-key', configuration })
  await vi.waitFor(async () => expect((await rpc.call('mesh.inspect', {})).activeRevision).toBe(restored.settings.revision))
  expect((await rpc.call('mesh.inspect', {})).identity).toMatchObject({ peerId: f.settings.identity!.peerId, epoch: 2 })
})

it('a missing previously observed configuration is unavailable rather than a new empty policy', async () => {
  const f = await fixture(), saved = await f.save(f.config(), 'retained-settings')
  await vi.waitFor(async () => expect((await f.rpc.call('mesh.inspect', {})).activeRevision).toBe(saved.settings.revision))
  await rm(join(f.root, 'mesh-network.json'))
  await expect(f.rpc.call('settings.mesh.inspect', {})).rejects.toMatchObject({ code: 'MESH_SETTINGS_UNAVAILABLE' })
  await expect(f.rpc.call('settings.mesh.configure', { expectedRevision: f.settings.revision, operationId: 'cannot-replace-missing-source', configuration: f.config() })).rejects.toMatchObject({ code: 'MESH_SETTINGS_UNAVAILABLE', controlFailure: { disposition: 'not_applied' } })
  await expect(readFile(join(f.root, 'mesh-network.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await f.rpc.call('mesh.inspect', {})).activeRevision).toBe(saved.settings.revision)
  expect((await f.rpc.call('system.endpoint', {})).publication!.state).toBe('available')
})

it('a revoked original operator cannot write after waiting in the settings owner', async () => {
  const root = await directory(), state = new MeshNetworkState({ directory: root, owner, validate: () => {}, adopt: () => {} })
  const original = await state.inspect(); let assertions = 0
  await expect(state.configure({ expectedRevision: original.revision, operationId: 'revoked-before-write', configuration: defaultMeshNetworkConfiguration() }, async () => {
    if (++assertions > 1) throw new AgentMuxError('Original operator revoked.', 'CONTROL_PERMISSION_DENIED')
  })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect((await state.inspect('revoked-before-write')).operation).toBeNull()
  expect((await state.inspect()).revision).toBe(original.revision)
})

it('a failed new listener retains the exact previous live listener and applied revision', async () => {
  const f = await fixture()
  const saved = await f.save(f.config({ role: 'gateway', listen: { host: '127.0.0.1', port: 0 } }), 'initial-listener')
  await vi.waitFor(async () => expect((await f.rpc.call('mesh.inspect', {})).activeRevision).toBe(saved.settings.revision))
  const before = await f.rpc.call('mesh.inspect', {}), port = before.gateway.listener!.port
  const occupied = createServer(); await new Promise<void>(resolve => occupied.listen(0, '127.0.0.1', resolve)); cleanup.push(() => new Promise<void>(resolve => occupied.close(() => resolve())))
  const address = occupied.address(); if (!address || typeof address === 'string') throw Error('Private occupied port missing')
  const newer = await f.save(f.config({ role: 'gateway', listen: { host: '127.0.0.1', port: address.port } }), 'failed-new-listener')
  expect(newer.diskDurability).toBe('confirmed')
  await vi.waitFor(async () => expect((await f.rpc.call('mesh.inspect', {})).apply.state).toBe('unavailable'))
  const after = await f.rpc.call('mesh.inspect', {})
  expect(after).toMatchObject({ desiredRevision: newer.settings.revision, activeRevision: before.activeRevision, gateway: before.gateway })
  expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(404)
  expect((await f.rpc.call('system.endpoint', {})).publication!.state).toBe('available')
})

it.each(['valid', 'invalid', 'notification', 'unknown'])('keeps a refused Mesh peer out of dispatch (%s)', async mode => {
  const events = new EventEmitter(), send = vi.fn(), close = vi.fn(), openAuthenticatedFrames = vi.fn()
  const metadata = { transport: 'relay' as const, peerPublicKeyB64: exportPublicKey(generateKeyPair().publicKey),
    externalSessionKey: 'original', relayConnectionId: 'original' }
  const failure = new AgentMuxError('Private endpoint diagnostic', mode === 'unknown' ? 'CONTROL_UNAVAILABLE' : 'CONTROL_PERMISSION_DENIED')
  const attachment = attachAgentMuxRpcRelaySocket({ meshDomain: 'studio', metadata, server: { openAuthenticatedFrames },
    socket: Object.assign(events, { send, close, readyState: WebSocket.OPEN }), authorize: async () => { throw failure } })
  if (mode === 'unknown') await expect(attachment).rejects.toBe(failure)
  else await attachment
  const frame = JSON.stringify({ jsonrpc: '2.0', id: 'first', method: 'space.ls' })
  events.emit('message', mode === 'invalid' ? '{' : mode === 'notification' ? JSON.stringify({ jsonrpc: '2.0', method: 'note' }) : frame)
  events.emit('message', frame)
  await Promise.resolve()
  expect(openAuthenticatedFrames).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledTimes(mode === 'valid' ? 1 : 0)
  if (mode === 'valid') {
    expect(JSON.parse(send.mock.calls[0]![0])).toMatchObject({ id: 'first', error: { data: { code: 'CONTROL_PERMISSION_DENIED' } } })
    expect(send.mock.calls[0]![0]).not.toContain(failure.message)
  }
})

it('device ingress remains device, explicit pins precede original authorization, and removing a pin closes only that reader', async () => {
  const key = generateKeyPair(), retainedKey = generateKeyPair(), reverseKey = generateKeyPair(), daemon = generateKeyPair(), calls: string[] = []
  const f = await fixture({ endpoint: async () => ({ serverId: 'original-host-endpoint', keyPair: daemon, authorize: async publicKey => { calls.push(publicKey); return { principal: { kind: 'device', id: 'original-host:original-device' } } } }) })
  const reverse = await fixture({ endpoint: async () => ({ serverId: 'reverse-host-endpoint', keyPair: generateKeyPair(),
    authorize: async () => ({ principal: { kind: 'device', id: 'reverse-host:original-device' } }) }) },
  { runtimeId: 'reverse-core-runtime', ownerInstanceId: 'reverse-core-instance' })
  const configuration = f.config({ role: 'gateway', listen: { host: '127.0.0.1', port: 0 },
    endpointAccess: { allowedClientKeys: [exportPublicKey(key.publicKey), exportPublicKey(retainedKey.publicKey)] } })
  const saved = await f.save(configuration, 'enable-original-endpoint')
  await reverse.save(reverse.config({ role: 'gateway', listen: { host: '127.0.0.1', port: 0 },
    endpointAccess: { allowedClientKeys: [exportPublicKey(reverseKey.publicKey)] } }), 'enable-reverse-endpoint')
  await vi.waitFor(async () => expect((await f.rpc.call('mesh.inspect', {})).endpoint.state).toBe('available'))
  const network = await f.rpc.call('mesh.inspect', {}); if (network.endpoint.state !== 'available') throw Error('Original endpoint missing')
  const remote = await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer: network.endpoint.offer }, relayKeyPair: key }); cleanup.push(() => remote.dispose())
  expect((await remote.call('system.endpoint', {})).publication!.state).toBe('available')
  await expect(remote.call('settings.mesh.configure', { expectedRevision: saved.settings.revision, operationId: 'device-cannot-configure', configuration: f.config() })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(calls).toEqual([exportPublicKey(key.publicKey)])
  const stranger = await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer: network.endpoint.offer }, relayKeyPair: generateKeyPair() }); cleanup.push(() => stranger.dispose())
  // The same opaque Relay carries both the refusal and successful replies. A
  // transport close alone cannot prove that the endpoint refused this device.
  for (const read of ['runtime.owner.identity', 'system.endpoint'] as const) {
    await expect(stranger.call(read, {}), read).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED',
      controlFailure: { disposition: 'not_applied', confirmedInputBytes: null } })
  }
  expect(calls).toHaveLength(1)
  const retained = await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer: network.endpoint.offer }, relayKeyPair: retainedKey })
  cleanup.push(() => retained.dispose())
  const reverseEndpoint = await vi.waitFor(async () => {
    const { endpoint } = await reverse.rpc.call('mesh.inspect', {})
    if (endpoint.state !== 'available') throw Error('Reverse endpoint not available yet')
    return endpoint.offer
  })
  const reverseReader = await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer: reverseEndpoint }, relayKeyPair: reverseKey })
  cleanup.push(() => reverseReader.dispose())
  const reversePublication = await reverseReader.call('system.endpoint', {})
  expect(reversePublication.publication?.state).toBe('available')
  expect((await retained.call('system.endpoint', {})).publication?.state).toBe('available')
  const revocation = await f.save({ ...configuration, endpointAccess: { allowedClientKeys: [exportPublicKey(retainedKey.publicKey)] } }, 'remove-original-pin')
  expect(revocation.diskDurability).toBe('confirmed')
  await vi.waitFor(async () => expect((await f.rpc.call('mesh.inspect', {})).activeRevision).toBe(revocation.settings.revision))
  await expect(remote.call('system.endpoint', {})).rejects.toBeDefined()
  expect((await retained.call('system.endpoint', {})).publication?.state).toBe('available')
  expect(await reverseReader.call('system.endpoint', {})).toEqual(reversePublication)
  expect((await f.rpc.call('system.endpoint', {})).publication!.state).toBe('available')
})

it('applies new device settings once while the original encrypted endpoint stays available', async () => {
  const key = generateKeyPair(), daemon = generateKeyPair()
  const f = await fixture({ endpoint: async () => ({ serverId: 'original-endpoint', keyPair: daemon,
    authorize: async () => ({ principal: { kind: 'device', id: 'original-device' } }) }) })
  const originalKey = exportPublicKey(key.publicKey)
  await f.save(f.config({ endpointAccess: { allowedClientKeys: [originalKey] } }), 'publish-original-endpoint')
  const before = await vi.waitFor(async () => {
    const seen = await f.rpc.call('mesh.inspect', {})
    expect(seen.endpoint.state).toBe('available')
    return seen
  })
  if (before.endpoint.state !== 'available') throw Error('Original endpoint missing')
  const remote = await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer: before.endpoint.offer }, relayKeyPair: key })
  cleanup.push(() => remote.dispose())
  expect((await remote.call('system.endpoint', {})).publication?.state).toBe('available')
  const configureNetwork = vi.spyOn(RelayMeshNetwork.prototype, 'configure')
  const next = await f.save(f.config({ endpointAccess: { allowedClientKeys: [originalKey, exportPublicKey(generateKeyPair().publicKey)] } }), 'add-another-device-pin')
  const adopted = await vi.waitFor(async () => {
    const seen = await f.rpc.call('mesh.inspect', {})
    expect(seen.activeRevision).toBe(next.settings.revision)
    return seen
  })
  expect(adopted.endpoint).toEqual(before.endpoint)
  expect((await remote.call('system.endpoint', {})).publication?.state).toBe('available')
  expect(configureNetwork).toHaveBeenCalledTimes(1)
})

it('a wrong original Runtime fence is rejected before a durable configuration save', async () => {
  const f = await fixture()
  await expect(f.rpc.call('settings.mesh.configure', { expectedRevision: f.settings.revision, operationId: 'wrong-target', configuration: f.config() }, { runtimeFence: { ...owner, runtimeId: 'other-runtime' } })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  expect((await f.rpc.call('settings.mesh.inspect', { operationId: 'wrong-target' })).operation).toBeNull()
})

it('an unauthenticated HTTP guest cannot save settings and signed business routes cannot acquire Mesh administration scopes', async () => {
  const f = await fixture({ http: true })
  const response = await fetch(`http://127.0.0.1:${f.server.httpAddress!.port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 'guest', method: 'settings.mesh.configure', params: { expectedRevision: f.settings.revision, operationId: 'guest-save', configuration: f.config() } }) })
  expect(response.status).toBe(401)
  expect((await f.rpc.call('settings.mesh.inspect', { operationId: 'guest-save' })).operation).toBeNull()
  expect(() => hostRouteScope({ method: 'settings.mesh.configure', params: { expectedRevision: f.settings.revision, operationId: 'delegated-save', configuration: f.config() } }, false)).toThrow()
  expect((await f.rpc.call('system.endpoint', {})).publication!.state).toBe('available')
})

it('close does not wait for unacquired optional Host authority and late resources cannot start a publisher', async () => {
  let resolve!: (value: Awaited<ReturnType<NonNullable<NonNullable<ConstructorParameters<typeof AgentMuxControlServer>[0]>['meshEndpoint']>>>) => void
  let entered = false
  const f = await fixture({ endpoint: async () => { entered = true; return await new Promise(value => { resolve = value }) } })
  await f.save(f.config(), 'held-original-authority')
  await vi.waitFor(() => expect(entered).toBe(true))
  await f.server.stop()
  resolve({ serverId: 'late-original-host', keyPair: generateKeyPair(), authorize: async () => { throw Error('late endpoint was used') } })
  await new Promise(value => setTimeout(value, 20))
  expect((await readFile(join(f.root, 'mesh-network.json'), 'utf8'))).toContain('held-original-authority')
})

it('explicit settings adoption can recover the same unavailable Host identity without restarting Core', async () => {
  let attempts = 0
  const keyPair = generateKeyPair()
  const f = await fixture({ endpoint: async () => {
    if (++attempts === 1) throw Error('original identity file unavailable')
    return { serverId: 'restored-original-host', keyPair, authorize: async () => ({ principal: { kind: 'device', id: 'original-device' } }) }
  } })
  await f.save(f.config(), 'first-original-identity-observation')
  await vi.waitFor(async () => expect(await f.rpc.call('mesh.inspect', {})).toMatchObject({ apply: { state: 'active' }, endpoint: { state: 'unavailable', issue: { code: 'MESH_ENDPOINT_UNAVAILABLE' } } }))
  const saved = await f.save(f.config(), 'explicit-original-identity-recovery')
  await vi.waitFor(async () => expect((await f.rpc.call('mesh.inspect', {})).endpoint.state).toBe('available'))
  expect((await f.rpc.call('mesh.inspect', {})).activeRevision).toBe(saved.settings.revision)
  expect(attempts).toBe(2)
  expect((await f.rpc.call('system.endpoint', {})).publication!.state).toBe('available')
})

it.each([
  ['unknown setting', { ...defaultMeshNetworkConfiguration(), secretKey: 'private-value' }],
  ['array role', { ...defaultMeshNetworkConfiguration(), role: ['disabled'] }],
  ['private endpoint key', { ...defaultMeshNetworkConfiguration(), endpointAccess: { allowedClientKeys: ['invalid'] } }],
] as const)('strict public configuration rejects %s', (_name, configuration) => {
  expect(() => parseMeshNetworkParams('settings.mesh.configure', { expectedRevision: 'R', operationId: 'OP', configuration })).toThrow()
})

it('the public link parser refuses a replaced daemon key or a URL carrying another offer', () => {
  const key = generateKeyPair(), original = parseConnectionOffer({ v: 2, serverId: 'original', daemonPublicKeyB64: exportPublicKey(key.publicKey), relay: { endpoint: '127.0.0.1:12345', useTls: false } })
  expect(() => parseMeshNetworkResult('mesh.link', { offer: { ...original, daemonPublicKeyB64: exportPublicKey(generateKeyPair().publicKey) }, url: 'http://127.0.0.1:12345/', observation: {} }, { offer: original })).toThrow()
})

it.each(['unavailable', 'pending'] as const)('an %s optional endpoint cannot gate original gateway forwarding or Unix Core', async state => {
  const f = await fixture({ endpoint: () => {
    if (state === 'unavailable') throw new Error('Original endpoint identity unreadable')
    return new Promise<never>(() => {})
  } })
  const saved = await f.save(f.config({ role: 'gateway', listen: { host: '127.0.0.1', port: 0 },
    publishers: [{ serverId: 'independent-original-publisher', tokenHash: hashPublisherToken('original-private-publisher-grant') }] }), 'forward-with-optional-endpoint-unconfirmed')
  await vi.waitFor(async () => expect((await f.rpc.call('mesh.inspect', {})).activeRevision).toBe(saved.settings.revision))
  const observation = await f.rpc.call('mesh.inspect', {})
  expect(observation.apply.state).toBe('active')
  expect(observation.endpoint.state).toBe(state === 'pending' ? 'starting' : 'unavailable')
  if (observation.gateway.state !== 'listening') throw Error('Original gateway listener missing')
  const base = `ws://127.0.0.1:${observation.gateway.listener.port}/ws?v=2&serverId=independent-original-publisher`
  const publisher = new WebSocket(base + '&role=server', { headers: { Authorization: 'Bearer original-private-publisher-grant' } }); cleanup.push(() => publisher.terminate())
  const syncing = once(publisher, 'message'); await once(publisher, 'open')
  const sync = await syncing
  expect(JSON.parse(String(sync[0])).type).toBe('sync')
  const connected = once(publisher, 'message')
  const reader = new WebSocket(base + '&role=client'); cleanup.push(() => reader.terminate()); await once(reader, 'open')
  const connection = JSON.parse(String((await connected)[0]))
  const data = new WebSocket(base + '&role=server&connectionId=' + connection.connectionId, { headers: { Authorization: 'Bearer original-private-publisher-grant' } }); cleanup.push(() => data.terminate()); await once(data, 'open')
  const bytes = once(data, 'message'); reader.send('original-forwarding-still-usable')
  expect(String((await bytes)[0])).toBe('original-forwarding-still-usable')
  const response = once(reader, 'message'); data.send('original-reply')
  expect(String((await response)[0])).toBe('original-reply')
  expect((await f.rpc.call('system.endpoint', {})).publication!.state).toBe('available')
})

async function mobileRelease(root: string, tag: string, standalone = true) {
  const hash = (input: string) => createHash('sha256').update(input).digest('hex')
  const buildId = hash(tag)
  const target = join(root, 'mobile-web', 'releases', buildId)
  await mkdir(join(target, 'assets'), { recursive: true })
  const script = 'assets/app-' + tag + '.js', worker = 'assets/agentmux-offline-' + tag + '.js'
  const source = '// actual asset ' + tag.repeat(500)
  const mode = standalone ? '<meta name="agentmux-mobile-mode" content="standalone">' : ''
  const page = mode + '<meta name="agentmux-mobile-build" content="' + buildId + '"><script src="/' + script + '"></script>'
  const files = []
  for (const [path, bytes] of [[worker, '/* offline */'], [script, source], ['index.html', page]] as const) {
    await writeFile(join(target, path), bytes)
    files.push({ path, bytes: Buffer.byteLength(bytes), digest: 'sha256:' + hash(bytes) })
  }
  const body = { schema: 'agentmux.mobile-web-release.v1', buildId, files }
  const digest = 'sha256:' + hash(JSON.stringify(body))
  const manifest = JSON.stringify({ ...body, digest }) + '\n'
  await writeFile(join(target, 'mobile-release.json'), manifest)
  const { brotliCompressSync, gzipSync } = await import('node:zlib')
  await writeFile(join(target, script + '.br'), brotliCompressSync(source))
  await writeFile(join(target, script + '.gz'), gzipSync(source))
  return { target, manifest, script, source, page, worker, ref: { buildId, digest } }
}

it('serves only an opted-in managed Gateway Mobile release and switches it without detaching encrypted clients', async () => {
  const device = generateKeyPair(), daemon = generateKeyPair()
  const f = await fixture({ endpoint: async () => ({ serverId: 'mobile-endpoint', keyPair: daemon, authorize: async () =>
    ({ principal: { kind: 'device', id: 'original-host:original-device' } }) }) })
  const config = f.config({ role: 'gateway', listen: { host: '127.0.0.1', port: 0 },
    endpointAccess: { allowedClientKeys: [exportPublicKey(device.publicKey)] } })
  await f.save(config, 'mobile-listener')
  await vi.waitFor(async () => expect((await f.rpc.call('mesh.inspect', {})).endpoint.state).toBe('available'))
  const network = await f.rpc.call('mesh.inspect', {})
  if (network.endpoint.state !== 'available') throw Error('Missing private endpoint')
  const endpoint = '127.0.0.1:' + network.gateway.listener!.port
  const url = 'http://' + endpoint + '/'
  const remote = await connectAgentMuxRpc({ endpoint: { transport: 'relay',
    offer: { ...network.endpoint.offer, relay: { endpoint, useTls: false } } }, relayKeyPair: device })
  cleanup.push(() => remote.dispose())
  expect((await remote.call('system.endpoint', {})).publication?.state).toBe('available')
  expect((await fetch(url)).status).toBe(404)
  const first = await mobileRelease(f.root, 'first'), second = await mobileRelease(f.root, 'second')
  const pointer = join(f.root, 'mobile-web', 'current.json')
  const publish = async (selection: object) => {
    await writeFile(pointer + '.next', JSON.stringify({ schema: 'agentmux.gateway-mobile.v1', runtimeId: owner.runtimeId, domain: config.networkId, ...selection }))
    await rename(pointer + '.next', pointer)
  }
  await publish({ ...first.ref, domain: 'another' })
  expect((await fetch(url)).status).toBe(503)
  await publish({ ...first.ref, runtimeId: 'another' })
  expect((await fetch(url)).status).toBe(503)
  await publish((await mobileRelease(f.root, 'lan', false)).ref)
  expect((await fetch(url)).status).toBe(503)
  const retired = await mobileRelease(f.root, 'retired')
  await rm(retired.target, { recursive: true })
  await publish({ ...first.ref, previous: retired.ref })
  const requests = Array.from({ length: 24 }, (_, i) => i % 2 ? first.script : 'mobile-release.json')
  const replies = await Promise.all(requests.map(async item => {
    const response = await fetch(url + item)
    return [response.status, (await response.text()) === (item === first.script ? first.source : first.manifest)]
  }))
  expect(replies).toEqual(requests.map(() => [200, true]))
  expect((await fetch(url + retired.script)).status).toBe(404)
  const page = await fetch(url)
  expect(page.headers.get('cache-control')).toBe('no-cache')
  expect(page.headers.get('x-agentmux-mobile-build')).toBe(first.ref.buildId)
  expect(await page.text()).toBe(first.page)
  expect((await fetch('http://' + network.endpoint.offer.relay.endpoint + '/')).status).toBe(404)
  expect((await fetch(url, { method: 'POST' })).status).toBe(404)
  expect((await fetch(url + 'index.html', { method: 'HEAD' })).headers.get('content-length')).toBe(String(first.page.length))
  expect(await (await fetch(url + 'mobile-release.json')).text()).toBe(first.manifest)
  expect((await fetch(url + first.worker + '?build=' + first.ref.buildId)).headers.get('service-worker-allowed')).toBe('/')
  const js = await fetch(url + first.script, { headers: { 'accept-encoding': 'br;q=0, gzip' } })
  expect(js.headers.get('content-encoding')).toBe('gzip')
  expect(js.headers.get('service-worker-allowed')).toBeNull()
  expect(js.headers.get('cache-control')).toContain('immutable')
  expect(await js.text()).toBe(first.source)
  const br = await fetch(url + first.script, { headers: { 'accept-encoding': 'br,gzip' } })
  expect(br.headers.get('content-encoding')).toBe('br')
  expect(await br.text()).toBe(first.source)
  await writeFile(join(second.target, second.script + '.br'), 'broken')
  await writeFile(join(second.target, 'assets/unlisted.js'), 'not available')
  await publish({ ...second.ref, previous: first.ref })
  expect(await (await fetch(url)).text()).toBe(second.page)
  expect(await (await fetch(url + 'mobile-release.json')).text()).toBe(second.manifest)
  expect(await (await fetch(url + first.script)).text()).toBe(first.source)
  expect((await fetch(url + first.worker)).headers.get('service-worker-allowed')).toBeNull()
  expect((await fetch(url + second.script, { headers: { 'accept-encoding': 'br' } })).headers.get('content-encoding')).toBeNull()
  for (const path of ['assets/unlisted.js', 'assets/%2e%2e%2fcurrent.json', 'current.json', second.script + '.br', 'ws'])
    expect((await fetch(url + path)).status).toBe(404)
  const broken = await mobileRelease(f.root, 'broken')
  await writeFile(join(broken.target, broken.script), 'x'.repeat(broken.source.length))
  await publish(broken.ref)
  let attempts = 0
  readControl.path = await realpath(join(broken.target, broken.script))
  readControl.wait = async () => { attempts++ }
  const clock = vi.spyOn(performance, 'now').mockReturnValue(10)
  try {
    for (let i = 0; i < 3; i++) expect(await (await fetch(url)).text()).toBe(second.page)
    expect(attempts).toBe(1)
    clock.mockReturnValue(1010)
    expect(await (await fetch(url)).text()).toBe(second.page)
    expect(attempts).toBe(2)
  } finally { clock.mockRestore(); readControl.path = undefined }
  expect((await remote.call('system.endpoint', {})).publication?.state).toBe('available')
  await publish({ ...first.ref, previous: broken.ref })
  expect(await (await fetch(url)).text()).toBe(first.page)
  expect((await fetch(url + broken.script)).status).toBe(404)
  await publish({ ...first.ref, previous: second.ref })
  expect(await (await fetch(url)).text()).toBe(first.page)
  expect(await (await fetch(url + second.script)).text()).toBe(second.source)
  const inflight = await mobileRelease(f.root, 'inflight')
  for (const change of ['replace', 'withdraw', 'withdraw-on-corruption'] as const) {
    await publish(first.ref)
    expect(await (await fetch(url)).text()).toBe(first.page)
    const pending = change === 'withdraw-on-corruption' ? broken : inflight
    const opened = deferred(), resume = deferred()
    readControl.path = await realpath(join(pending.target, pending.script))
    readControl.wait = () => { opened.resolve(); return resume.promise }
    await publish(pending.ref)
    const request = fetch(url)
    await opened.promise
    try {
      if (change === 'replace') await publish(second.ref)
      else await rm(pointer)
    } finally {
      readControl.path = undefined
      resume.resolve()
    }
    const response = await request
    if (change === 'replace') expect(await response.text()).toBe(second.page)
    else expect(response.status).toBe(404)
  }
  expect((await fetch(url + first.script)).status).toBe(404)
  expect((await remote.call('system.endpoint', {})).publication?.state).toBe('available')
  expect((await f.rpc.call('mesh.inspect', {})).activeRevision).toBe(network.activeRevision)
})
