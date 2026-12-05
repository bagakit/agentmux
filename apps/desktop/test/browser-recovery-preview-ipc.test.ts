import { testWorkbenchUserState } from './helpers/workbench-user-state-fixture'
// @vitest-environment happy-dom
import { testAppDocumentSources } from "./helpers/app-document-fixture"
import { EventEmitter } from 'node:events'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { AgentMuxDesktopApi, AgentMuxPreloadApi, BrowserProfileDeleteApproval } from '../src/shared/contracts.js'
import { BROWSER_FIND_MAX_LENGTH } from '../src/shared/contracts.js'
import type { BrowserRecoveryPreview, BrowserRecoveryPreviewScope } from '../src/shared/browser-recovery-preview.js'
import type { BrowserRecoveryPreviewStore } from '../src/main/browser-recovery-preview.js'
import { localRuntimeConnector } from './helpers/local-runtime-connector.js'
import { BROWSER_PROFILE_RESULT_METHODS, unwrapIpcResultMethods } from '../src/shared/ipc-result.js'
import { BROWSER_LAST_SEEN_FAVICON_BATCH, browserPageMemory } from '../src/shared/browser-page-memory.js'

type NativeOwner = { workspaceId: string | null; storage: { mode: 'normal'; profileId: string } | { mode: 'private'; profileId: null } }
const bridge = vi.hoisted(() => ({
  root: '', api: null as AgentMuxPreloadApi | null, invoke: vi.fn(),
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...values: unknown[]) => unknown>(),
  owners: new Map<string, NativeOwner>(), released: new Map<string, NativeOwner>(),
  previews: null as BrowserRecoveryPreviewStore | null, manager: null as unknown
}))
vi.mock('electron', () => ({
  nativeTheme: { shouldUseDarkColors: false, on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  app: { hasSingleInstanceLock: () => true, getPath: () => bridge.root || tmpdir(), getAppPath: () => process.cwd(), isPackaged: false, on: vi.fn(), off: vi.fn(), once: vi.fn() },
  globalShortcut: { register: () => true, unregister: vi.fn(), isRegistered: () => false },
  ipcMain: { handle: (channel: string, handler: (event: IpcMainInvokeEvent, ...values: unknown[]) => unknown) => bridge.handlers.set(channel, handler),
    removeHandler: (channel: string) => bridge.handlers.delete(channel), on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  contextBridge: { exposeInMainWorld: (_name: string, api: AgentMuxPreloadApi) => { bridge.api = api } },
  ipcRenderer: { invoke: bridge.invoke, on: vi.fn(), off: vi.fn(), send: vi.fn(), removeListener: vi.fn() },
  webFrame: { getZoomFactor: () => 1 }, clipboard: {}, dialog: {}, nativeImage: {}, shell: {}, safeStorage: {},
  webContents: { getAllWebContents: () => [] },
  session: { fromPartition: (partition: string) => Object.assign(new EventEmitter(), {
    storagePath: join(bridge.root, 'Partitions', partition),
    webRequest: { onBeforeRequest: vi.fn(), onCompleted: vi.fn(), onErrorOccurred: vi.fn() },
    serviceWorkers: { getAllRunning: () => ({}) },
    clearStorageData: async () => {}, clearCache: async () => {}, flushStorageData() {}
  }) }
}))
vi.mock('@agentmux/core', async original => ({ ...await original<typeof import('@agentmux/core')>(),
  AgentMuxControlServer: class { async start() {} async stop() {} } }))
vi.mock('../../../packages/connectors/src/connection-services.js', () => ({ createConnectionServices: async () => ({
  connections: { list: async () => [] }, secrets: {}, close: async () => {}
}) }))
vi.mock('../src/main/agent-notifier.js', () => ({ createAgentNotifier: () => ({ dispose() {} }) }))
vi.mock('../src/main/browser-view-manager.js', async original => {
  const actual = await original<typeof import('../src/main/browser-view-manager.js')>()
  return { ...actual, BrowserViewManager: class extends actual.BrowserViewManager {
    constructor(...args: ConstructorParameters<typeof actual.BrowserViewManager>) {
      super(...args)
      bridge.manager = this
      bridge.previews = Reflect.get(this, 'recoveryPreviews') as BrowserRecoveryPreviewStore
      // Only native owner Sources are doubled. Production scope resolution and Main handlers stay real.
      Object.assign(this, { entries: bridge.owners, releasedEntries: bridge.released })
    }
    dispose() { bridge.owners.clear(); bridge.released.clear(); super.dispose() }
  } }
})

import { mintObjectId } from '@agentmux/core/object-id'
import { BrowserProfileStore, browserProfilePartition } from '../src/main/browser-profile-store.js'
import { AgentMuxMemoryAgentSessionStore } from '@agentmux/core'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import type { AgentMuxSpatialGraph, AgentMuxSpatialState } from '@agentmux/core/spatial-graph'
import { RuntimeController } from '../src/main/runtime-controller.js'
import { BrowserViewManager } from '../src/main/browser-view-manager.js'
import { ScratchTopics } from '../src/main/scratch-topics.js'
import { NotesStorageOwner } from '../src/main/notes-storage-owner.js'
import { DEFAULT_CONFIG } from '../src/main/config-store.js'
import { registerIpc } from '../src/main/ipc.js'
import '../src/preload/index.js'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs(); bridge.invoke.mockReset()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })))
})
function savedGraph(id: string, profileId?: string, privateMode = false): AgentMuxSpatialGraph {
  return { spaces: [], zones: [], bindings: [], locations: [], layouts: {}, tabLayouts: {},
    tabs: [{ tabId: 'saved-tab', workspaceId: 'workspace', regionIds: ['saved-region'] }],
    regions: [{ tabId: 'saved-tab', regionId: 'saved-region', kind: 'browser', browserId: id }],
    resources: { 'region:saved-region': { browserId: id, workspaceId: 'workspace', url: 'https://preview.invalid/failed',
      title: 'Current failed target', mode: privateMode ? 'private' : 'normal', ...(profileId ? { profileId } : {}) } }
  } as unknown as AgentMuxSpatialGraph
}
function preview(scope: BrowserRecoveryPreviewScope): BrowserRecoveryPreview {
  return { scope, url: 'https://preview.invalid/older-view', title: 'Old viewed title', navigationId: 'old-document', capturedAt: 1,
    image: { dataUrl: 'data:image/jpeg;base64,/9j/2Q==', width: 320, height: 200 } }
}
function latch() {
  let release!: () => void
  return { promise: new Promise<void>(resolve => { release = resolve }), release: () => release() }
}
async function fixtureRoot() {
  const root = await mkdtemp(join(tmpdir(), 'amx-recovery-preview-ipc-'))
  roots.push(root)
  bridge.root = root
  return root
}
async function fixture(preparedRoot?: string) {
  const root = preparedRoot ?? await fixtureRoot()
  bridge.handlers.clear(); bridge.owners.clear(); bridge.released.clear()
  vi.stubEnv('AGENTMUX_SPATIAL_STATE_STORE', join(root, 'spatial-state.json'))
  const spatialRead = vi.spyOn(AgentMuxSpatialStateStore.prototype, 'read').mockResolvedValue(null)
  const config = { ...structuredClone(DEFAULT_CONFIG), workspaces: [
    { id: 'workspace', name: 'Preview fixture', hostId: 'local', path: root, kind: 'folder' as const }
  ] }
  const runtime = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), localRuntimeConnector)
  vi.spyOn(runtime, 'prepare').mockResolvedValue({ hosts: [], removedHostIds: [], hostSignatures: new Map(), reservedHostIds: [] })
  const sender = Object.assign(new EventEmitter(), { id: 632, isDestroyed: () => false, send: vi.fn(), mainFrame: { framesInSubtree: [] } })
  const notesStartup = vi.spyOn(NotesStorageOwner.prototype, 'initialize')
  const stop = await registerIpc({ workbenchUserState: testWorkbenchUserState(), appDocumentSources: testAppDocumentSources(sender), initialConfig: config,
    window: { setBackgroundColor: vi.fn(), isDestroyed: () => false, webContents: sender } as unknown as BrowserWindow,
    runtime, applicationAccess: {} as never,
    configStore: { get: async () => config, validate: (value: unknown) => value, save: async (value: unknown) => value } as never,
    progressLoops: { subscribe: () => () => {} } as never, scratchTopics: new ScratchTopics(),
    workbenchWindows: { setNativeOwner: () => () => {} } as unknown as Parameters<typeof registerIpc>[0]['workbenchWindows'],
    workspaceFiles: { listFiles: async () => [], readDirectory: vi.fn(), dispose: async () => {} } as never })
  // Startup Notes reconciliation reads the spatial document in the background; let it settle before a test counts reads.
  await Promise.allSettled(notesStartup.mock.results.map(result => result.value))
  const invoke = async (channel: string, values: unknown[], source: unknown = sender) => {
    const handler = bridge.handlers.get(channel)
    expect(handler, `Missing production handler ${channel}`).toBeTypeOf('function')
    return await handler!({ senderFrame: Reflect.get(source as object, 'mainFrame'), sender: source } as IpcMainInvokeEvent, ...values)
  }
  bridge.invoke.mockImplementation(async (channel: string, ...values: unknown[]) => structuredClone(await invoke(channel, values)))
  // The Renderer api layer restores typed Profile refusals from the preload envelope; use the same unwrap.
  const api = unwrapIpcResultMethods<AgentMuxDesktopApi['browser'], typeof BROWSER_PROFILE_RESULT_METHODS[number]>(bridge.api!.browser as never, BROWSER_PROFILE_RESULT_METHODS)
  const profiles = await api.listProfiles(), defaultProfile = profiles.find(value => value.isDefault)!
  const manager = bridge.manager as BrowserViewManager
  const acquire = [vi.spyOn(manager, 'ensure'), vi.spyOn(manager, 'create'), vi.spyOn(manager, 'restore')]
  const scope: BrowserRecoveryPreviewScope = { browserId: 'original-browser', workspaceId: 'workspace', mode: 'normal', profileId: defaultProfile.id }
  const setGraph = (graph: AgentMuxSpatialGraph) => spatialRead.mockResolvedValue({ schemaVersion: 1, revision: 1, graph } as AgentMuxSpatialState)
  const dispose = async () => { await stop(); await bridge.previews!.dispose() }
  const path = (actual = scope) => join(root, 'browser-recovery-previews', createHash('sha256').update(actual.profileId!).digest('hex'),
    createHash('sha256').update(actual.browserId).digest('hex') + '.json')
  return {  root, sender, invoke, api, scope, manager, acquire, setGraph, spatialRead, path, previews: bridge.previews!, dispose }
}

it('requires a presentation lease for geometry through both preload and Main', async () => {
  const f = await fixture()
  try {
    bridge.owners.set(f.scope.browserId, {
      workspaceId: f.scope.workspaceId, storage: { mode: 'normal', profileId: f.scope.profileId! }
    })
    const frame = Object.assign(f.sender.mainFrame, { parent: null, processId: 1, frameToken: 'main-frame' })
    Object.assign(f.sender, { getURL: () => Reflect.get(frame, 'url'), session: { setDisplayMediaRequestHandler: vi.fn() } })
    const setBounds = vi.spyOn(f.manager, 'setBounds')
    const update = vi.spyOn(f.manager, 'updatePresentation')
    await expect(f.api.updatePresentation(f.scope.browserId, { visible: false })).rejects.toThrow('Unknown Browser presentation lease')
    expect(update).toHaveBeenCalledWith(f.sender, frame, f.scope.browserId, { visible: false })
    expect(setBounds).not.toHaveBeenCalled()
    expect(bridge.api!.browser).not.toHaveProperty('setBounds')
    expect(bridge.handlers.has('browser:setBounds')).toBe(false)
  } finally { await f.dispose() }
})

describe('actual preload and registered Main recovery-preview read', () => {
  it.each(['live', 'released'] as const)('reads the real %s scope ahead of a conflicting saved descriptor without acquiring a page', async kind => {
    const f = await fixture()
    try {
      const owner = { workspaceId: f.scope.workspaceId, storage: { mode: 'normal' as const, profileId: f.scope.profileId! } }
      ;(kind === 'live' ? bridge.owners : bridge.released).set(f.scope.browserId, owner)
      f.setGraph(savedGraph(f.scope.browserId, 'wrong-saved-profile'))
      await f.previews.record(f.scope, preview(f.scope), () => true)
      f.spatialRead.mockClear()
      expect(await f.api.getRecoveryPreview(f.scope.browserId)).toEqual({ status: 'available', preview: preview(f.scope) })
      expect(f.spatialRead).not.toHaveBeenCalled()
      expect(bridge.invoke).toHaveBeenCalledWith('browser:getRecoveryPreview', f.scope.browserId)
      for (const method of f.acquire) expect(method).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('reads the exact cold Profile and old URL without defaulting, acquiring or rewriting the failed target', async () => {
    const f = await fixture(), scope = { ...f.scope, profileId: 'original-saved-profile' }
    try {
      const graph = savedGraph(scope.browserId, scope.profileId), before = structuredClone(graph)
      f.setGraph(graph)
      await f.previews.record(scope, preview(scope), () => true)
      expect(await f.api.getRecoveryPreview(scope.browserId)).toEqual({ status: 'available', preview: preview(scope) })
      expect(graph).toEqual(before)
      for (const method of f.acquire) expect(method).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('does not guess a missing cold Profile or confuse unavailable ownership with a missing file', async () => {
    const f = await fixture()
    try {
      await f.previews.record(f.scope, preview(f.scope), () => true)
      f.setGraph(savedGraph(f.scope.browserId))
      expect(await f.api.getRecoveryPreview(f.scope.browserId)).toMatchObject({ status: 'unavailable', warning: expect.stringContaining('Profile') })
      expect(await f.api.getRecoveryPreview('absent-browser')).toMatchObject({ status: 'unavailable', warning: expect.any(String) })
      f.setGraph(savedGraph(f.scope.browserId, 'confirmed-empty-profile'))
      expect(await f.api.getRecoveryPreview(f.scope.browserId)).toEqual({ status: 'missing' })
      for (const method of f.acquire) expect(method).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('projects private cold scope as private memory and never exposes a normal file for the same Browser id', async () => {
    const f = await fixture()
    try {
      await f.previews.record(f.scope, preview(f.scope), () => true)
      const before = await readFile(f.path()), scope: BrowserRecoveryPreviewScope = { ...f.scope, mode: 'private', profileId: null }
      f.setGraph(savedGraph(scope.browserId, f.scope.profileId!, true))
      expect(await f.api.getRecoveryPreview(scope.browserId)).toEqual({ status: 'missing' })
      await f.previews.record(scope, preview(scope), () => true)
      expect(await f.api.getRecoveryPreview(scope.browserId)).toEqual({ status: 'available', preview: preview(scope) })
      expect(await readFile(f.path())).toEqual(before)
      for (const method of f.acquire) expect(method).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('uses a real native owner appearing during the cold read before interpreting a now-absent descriptor', async () => {
    const f = await fixture()
    try {
      await f.previews.record(f.scope, preview(f.scope), () => true)
      f.spatialRead.mockImplementationOnce(async () => {
        bridge.owners.set(f.scope.browserId, { workspaceId: f.scope.workspaceId, storage: { mode: 'normal', profileId: f.scope.profileId! } })
        return null
      })
      expect(await f.api.getRecoveryPreview(f.scope.browserId)).toEqual({ status: 'available', preview: preview(f.scope) })
      for (const method of f.acquire) expect(method).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('rejects a foreign sender before reading scope, spatial data or optional cache', async () => {
    const f = await fixture()
    try {
      const scope = vi.spyOn(f.manager, 'recoveryPreviewScope'), read = vi.spyOn(f.previews, 'read')
      f.spatialRead.mockClear()
      const failure: unknown = await f.invoke('browser:getRecoveryPreview', [f.scope.browserId], { id: f.sender.id })
        .then(() => null, error => error)
      expect(failure).toBeInstanceOf(Error)
      expect(failure).toMatchObject({ message: 'Untrusted application main document sender' })
      expect(scope).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled(); expect(f.spatialRead).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('keeps corrupt cache as optional unavailability without acquiring or rewriting the original page', async () => {
    const f = await fixture()
    try {
      f.setGraph(savedGraph(f.scope.browserId, f.scope.profileId!))
      await f.previews.record(f.scope, preview(f.scope), () => true)
      const bytes = Buffer.from('{broken-preview'); await writeFile(f.path(), bytes)
      expect(await f.api.getRecoveryPreview(f.scope.browserId)).toMatchObject({ status: 'unavailable', warning: expect.any(String) })
      expect(await readFile(f.path())).toEqual(bytes)
      for (const method of f.acquire) expect(method).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('requires exact approval to recycle a Profile and keeps its preview recoverable', async () => {
    const f = await fixture()
    try {
      const { creation } = await f.api.createProfileIdentity({
        operation: 'browser.profile.create', operationId: mintObjectId(), label: 'Preview profile'
      })
      const profile = (await f.api.readProfiles()).profiles.find(value => value.id === creation.receipt?.createdId)!
      await mkdir(join(f.root, 'Partitions', browserProfilePartition(profile.id)), { recursive: true })
      const scope = { ...f.scope, profileId: profile.id }
      await f.previews.record(scope, preview(scope), () => true)
      const approval = { kind: 'user-confirmed', operation: 'delete-profile', scope: 'profile', profileId: profile.id } as const
      for (const invalid of [{} as BrowserProfileDeleteApproval, { ...approval, profileId: f.scope.profileId! }]) {
        await expect(f.api.deleteProfile(profile.id, invalid, profile.revision))
          .rejects.toMatchObject({ code: 'BROWSER_DESTRUCTIVE_APPROVAL_REQUIRED' })
      }
      expect(await f.previews.read(scope)).toMatchObject({ status: 'available' })
      const { archive } = await f.api.deleteProfile(profile.id, approval, profile.revision)
      expect(archive.profile.id).toBe(profile.id)
      expect((await f.api.listProfiles()).some(value => value.id === profile.id)).toBe(false)
      expect(await f.previews.read(scope)).toMatchObject({ status: 'available' })
      await f.api.restoreProfile(archive.id, archive.revision)
      expect((await f.api.listProfiles()).some(value => value.id === profile.id)).toBe(true)
      expect(await f.previews.read(scope)).toEqual({ status: 'available', preview: preview(scope) })
    } finally { await f.dispose() }
  })

  it.each(['removed', 'unavailable', 'rejected'] as const)('purges only the archived Profile and persists the preview cleanup result (%s)', async outcome => {
    // Seed a previous process's archive. A process that opened the original partition must defer purging it.
    const root = await fixtureRoot(), store = new BrowserProfileStore()
    await store.list()
    const { profile } = await store.createProfile('Archived preview', crypto.randomUUID(), { kind: 'user', id: 'test-author', verified: true })
    const relativePath = join('Partitions', profile.id), partition = join(root, relativePath)
    await mkdir(partition, { recursive: true })
    await writeFile(join(partition, 'site.data'), 'original site data')
    const { archive } = await store.archiveProfile(profile.id, profile.revision, { partition: browserProfilePartition(profile.id), relativePath })
    const f = await fixture(root)
    try {
      const scope = { ...f.scope, profileId: profile.id }
      await f.previews.record(scope, preview(scope), () => true)
      await f.previews.recordPage(scope, browserPageMemory(scope, 'https://preview.invalid/', undefined, undefined)!, () => true)
      await f.previews.record(f.scope, preview(f.scope), () => true)
      const neighbor = await readFile(f.path())
      expect(await f.previews.read(scope)).toMatchObject({ status: 'available' })
      expect(await f.previews.readPage(scope)).toMatchObject({ status: 'available' })
      const cleanup = vi.spyOn(f.previews, 'clearProfile')
      if (outcome === 'unavailable') cleanup.mockResolvedValue({ status: 'unavailable', warning: 'private diagnostic' })
      if (outcome === 'rejected') {
        cleanup.mockRejectedValue(new Error('private diagnostic'))
        vi.spyOn(f.manager.sitePermissions!, 'forgetProfile').mockRejectedValue(new Error('permission cleanup failed'))
      }
      const purgeId = mintObjectId()
      const { purge } = await f.api.purgeProfile(archive.id, archive.revision, purgeId)
      expect(purge).toMatchObject({ purgeId, archiveId: archive.id, profileId: profile.id, status: 'deleted',
        credentialCleanup: 'confirmed', permissionCleanup: outcome === 'rejected' ? 'unknown' : 'confirmed' })
      await expect(lstat(partition)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(f.path())).toEqual(neighbor)
      if (outcome !== 'removed') {
        expect(purge.warning).toEqual(expect.stringMatching(/recovery preview/i))
        expect(purge.warning).toMatch(/unconfirmed/i)
        expect(purge.warning).not.toMatch(/private diagnostic|permission cleanup failed/)
        expect(await f.previews.read(scope)).toMatchObject({ status: 'available' })
        expect(await f.previews.readPage(scope)).toMatchObject({ status: 'available' })
      } else {
        expect(purge.warning).toBeUndefined()
        expect(await f.previews.read(scope)).toEqual({ status: 'missing' })
        expect(await f.previews.readPage(scope)).toEqual({ status: 'missing' })
      }
      expect(await f.api.inspectProfilePurge(purgeId)).toEqual(purge)
      expect((await f.api.purgeProfile(archive.id, archive.revision, purgeId)).purge).toEqual(purge)
      expect(cleanup).toHaveBeenCalledExactlyOnceWith(profile.id)
    } finally { await f.dispose() }
  })

  it('closes an unacquired cold Browser through preload and removes only its original Profile preview', async () => {
    const f = await fixture(), other = { ...f.scope, profileId: 'unaffected-profile' }
    try {
      f.setGraph(savedGraph(f.scope.browserId, f.scope.profileId!))
      await f.previews.record(f.scope, preview(f.scope), () => true)
      await f.previews.record(other, preview(other), () => true)
      const before = await readFile(f.path(other)), close = vi.spyOn(f.manager, 'close')
      const pendingRemovalAck = latch(), releaseRemovalAck = latch(), remove = f.previews.remove.bind(f.previews)
      vi.spyOn(f.previews, 'remove').mockImplementation(async scope => {
        const result = await remove(scope)
        pendingRemovalAck.release()
        await releaseRemovalAck.promise
        return result
      })
      expect(await f.api.getRecoveryPreview(f.scope.browserId)).toMatchObject({ status: 'available' })
      const closing = f.api.close(f.scope.browserId)
      const first = await Promise.race([closing.then(() => 'closed'), pendingRemovalAck.promise.then(() => 'cache-ack-pending')])
      releaseRemovalAck.release()
      await closing
      expect(first).toBe('closed')
      expect(close).toHaveBeenCalledExactlyOnceWith(f.scope.browserId)
      expect(await f.api.getRecoveryPreview(f.scope.browserId)).toEqual({ status: 'missing' })
      expect(await readFile(f.path(other))).toEqual(before)
      for (const method of f.acquire) expect(method).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('reads last-seen icons of live and cold Browsers in one batch with one spatial read and no page acquisition', async () => {
    const f = await fixture(), icon = 'data:image/png;base64,AA=='
    const cold: BrowserRecoveryPreviewScope = { ...f.scope, browserId: 'cold-browser', profileId: 'cold-profile' }
    const plain: BrowserRecoveryPreviewScope = { ...f.scope, browserId: 'plain-browser' }
    try {
      bridge.owners.set(f.scope.browserId, { workspaceId: f.scope.workspaceId, storage: { mode: 'normal', profileId: f.scope.profileId! } })
      bridge.released.set(plain.browserId, { workspaceId: plain.workspaceId, storage: { mode: 'normal', profileId: plain.profileId! } })
      f.setGraph(savedGraph(cold.browserId, cold.profileId!))
      await f.previews.recordPage(f.scope, browserPageMemory(f.scope, 'https://live.invalid/', icon, undefined)!, () => true)
      await f.previews.recordPage(cold, browserPageMemory(cold, 'https://cold.invalid/', icon, undefined)!, () => true)
      await f.previews.recordPage(plain, browserPageMemory(plain, 'https://plain.invalid/', undefined, undefined)!, () => true)
      f.spatialRead.mockClear()
      expect(await f.api.getLastSeenFavicons([f.scope.browserId, cold.browserId, plain.browserId, 'absent-browser'])).toEqual({
        [f.scope.browserId]: { url: 'https://live.invalid/', faviconDataUrl: icon },
        [cold.browserId]: { url: 'https://cold.invalid/', faviconDataUrl: icon }
      })
      expect(f.spatialRead).toHaveBeenCalledTimes(1)
      f.spatialRead.mockClear()
      expect(await f.api.getLastSeenFavicons([f.scope.browserId])).toEqual({ [f.scope.browserId]: { url: 'https://live.invalid/', faviconDataUrl: icon } })
      expect(f.spatialRead, 'live owners need no spatial read').not.toHaveBeenCalled()
      for (const method of f.acquire) expect(method).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('refuses a foreign sender or a malformed or oversized icon batch before reading any scope', async () => {
    const f = await fixture()
    try {
      const scope = vi.spyOn(f.manager, 'recoveryPreviewScope'), read = vi.spyOn(f.previews, 'readPage')
      f.spatialRead.mockClear()
      await expect(f.invoke('browser:getLastSeenFavicons', [[f.scope.browserId]], { id: f.sender.id }))
        .rejects.toThrow('Untrusted application main document sender')
      for (const ids of ['original-browser', [''], [7], Array.from({ length: BROWSER_LAST_SEEN_FAVICON_BATCH + 1 }, (_, i) => `b-${i}`)]) {
        await expect(f.api.getLastSeenFavicons(ids as string[])).rejects.toThrow('at most')
      }
      expect(scope).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled(); expect(f.spatialRead).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('forwards find in page through the actual preload to the exact Browser and refuses malformed input first', async () => {
    const f = await fixture()
    try {
      const answer = { status: 'found', navigationId: 'original-document', activeMatchOrdinal: 1, matches: 2 } as const
      const find = vi.spyOn(f.manager, 'findInPage').mockResolvedValue(answer)
      const stop = vi.spyOn(f.manager, 'stopFindInPage').mockReturnValue()
      const direction = { forward: false, newSession: true }
      await expect(f.api.findInPage('original-browser', 'needle', direction)).resolves.toEqual(answer)
      expect(find).toHaveBeenCalledExactlyOnceWith('original-browser', 'needle', direction)
      for (const [id, text, request] of [['', 'needle', direction], ['original-browser', '', direction],
        ['original-browser', 'x'.repeat(BROWSER_FIND_MAX_LENGTH + 1), direction], ['original-browser', 'needle', { forward: 'yes', newSession: true }],
        ['original-browser', 'needle', null]] as const) {
        await expect(f.api.findInPage(id, text, request as never)).rejects.toThrow('Find in page needs')
      }
      expect(find).toHaveBeenCalledOnce()
      await f.api.stopFindInPage('original-browser', { focusPage: true })
      expect(stop).toHaveBeenCalledExactlyOnceWith('original-browser', { focusPage: true })
      await expect(f.api.stopFindInPage('original-browser', {} as never)).rejects.toThrow('focus returns')
      expect(stop).toHaveBeenCalledOnce()
      await expect(f.invoke('browser:findInPage', ['original-browser', 'needle', direction], { id: f.sender.id }))
        .rejects.toThrow('Untrusted application main document sender')
      expect(find).toHaveBeenCalledOnce()
    } finally { await f.dispose() }
  })

  it('preserves original Close through unavailable cold metadata and delegates to a native owner appearing during its read', async () => {
    const f = await fixture()
    try {
      const close = vi.spyOn(f.manager, 'close')
      f.spatialRead.mockRejectedValueOnce(new Error('Private fixture metadata unavailable'))
      await expect(f.api.close(f.scope.browserId)).resolves.toBeUndefined()
      expect(close).toHaveBeenCalledExactlyOnceWith(f.scope.browserId)
      // The native teardown substrate is a port double; the post-await Main dispatch remains real.
      close.mockImplementation(id => { bridge.owners.delete(id) })
      f.spatialRead.mockImplementationOnce(async () => {
        bridge.owners.set(f.scope.browserId, { workspaceId: f.scope.workspaceId,
          storage: { mode: 'normal', profileId: f.scope.profileId! } })
        return null
      })
      await f.api.close(f.scope.browserId)
      expect(close).toHaveBeenCalledTimes(2)
      expect(close.mock.calls[1]).toEqual([f.scope.browserId])
      expect(bridge.owners.has(f.scope.browserId)).toBe(false)
      for (const method of f.acquire) expect(method).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })
})
