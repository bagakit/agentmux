import { publishedTerminalText } from './helpers/published-terminal-text'
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { testAppDocumentSources } from "./helpers/app-document-fixture"
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { readFile, rm } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { headlessFixture, until } from '../../../packages/core/test/helpers/headless-runtime-fixture.js'
import { AgentMuxError, AgentMuxFileAgentSessionStore } from '@agentmux/core'
import { createWorkspaceLayout } from '@agentmux/layout'
import { RuntimeController } from '../src/main/runtime-controller.js'
import { privateRuntimeConnector, runtimeOwnerIdentity } from './helpers/private-runtime-connector.js'
import { ConfigStore } from '../src/main/config-store.js'
import { createExecutionHost } from '../src/main/host-factory.js'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state.js'
import type { AgentMuxPreloadApi, AppConfig, RuntimeEvent } from '../src/shared/contracts.js'
import { unwrapSessionObservationResult } from '../src/shared/session-observation-result.js'
import { unwrapSessionInputWriteResult } from '../src/shared/session-input-result.js'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs.js'
import { projectPersistedWorkbench } from '../src/renderer/src/lib/workbench-persistence.js'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state.js'
import { originalSessionNameMetadata } from '../src/renderer/src/lib/session-name-metadata.js'

const bridge = vi.hoisted(() => ({ api: null as AgentMuxPreloadApi | null, invoke: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, Set<(...args: unknown[]) => void>>(), home: _hygiene_fixturePath("tmp/unused-startup-bridge"), appPath: '' }))
const controlled = vi.hoisted(() => ({ paths: new Map<string, string>(),
  gates: new Map<string, { promise: Promise<void>; release(): void; calls: number }>() }))
// The real public client and official local ctxmux are unchanged. Only the remote transport
// selector and connect scheduling are controlled: this is not an SSH/Farm qualification.
vi.mock('@agentmux/core', async importOriginal => ({ ...await importOriginal<typeof import('@agentmux/core')>(),
  AgentMuxControlServer: class { async start() {} async stop() {} } }))
vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: true, on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  contextBridge: { exposeInMainWorld: (_name: string, value: AgentMuxPreloadApi) => { bridge.api = value } },
  ipcRenderer: { invoke: bridge.invoke, send: vi.fn(),
    on: (channel: string, callback: (...args: unknown[]) => void) => {
      const listeners = bridge.listeners.get(channel) ?? new Set(); listeners.add(callback); bridge.listeners.set(channel, listeners)
    }, off: (channel: string, callback: (...args: unknown[]) => void) => bridge.listeners.get(channel)?.delete(callback),
    removeListener: (channel: string, callback: (...args: unknown[]) => void) => bridge.listeners.get(channel)?.delete(callback) },
  webFrame: { getZoomFactor: () => 1 },
  app: { getPath: () => bridge.home, getAppPath: () => bridge.appPath, isPackaged: false, once: vi.fn(), on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  ipcMain: { handle: (channel: string, callback: (...args: unknown[]) => unknown) => bridge.handlers.set(channel, callback),
    removeHandler: (channel: string) => bridge.handlers.delete(channel), on: vi.fn(), removeListener: vi.fn() },
  clipboard: {}, dialog: {}, nativeImage: {}, shell: {}, safeStorage: { isAsyncEncryptionAvailable: async () => false },
  globalShortcut: { register: () => true, unregister: vi.fn() }
}))
vi.mock('@agentmux/demand', () => ({ openDemandStore: () => ({ list: async () => [], subscribe: () => () => {} }) }))
vi.mock('../src/preload/theme-bootstrap.js', () => ({ projectInitialTheme: () => () => {} }))
vi.mock('../src/main/browser-profile-manager.js', () => ({ BrowserProfileManager: class {
  storage = { setConfirmationHandler() {} }
  cookieFiles = { setFileOwner() {}, setConfirmationHandler() {} }
  extensions = { setConfirmationHandler() {} }
  onChange() { return () => {} }
  onEnvironmentApplicationChange() { return () => {} }
  async cleanupApprovedTrash() {}
  async initialize() {}
  async dispose() {}
} }))
vi.mock('../../../packages/browser/src/browser-operation-journal.ts', () => ({ BROWSER_OPERATION_JOURNAL_FILE: 'private-startup-journal.json',
  BrowserOperationFileStore: class {}, BrowserOperationJournal: class { async ready() {} } }))
vi.mock('../../../packages/browser/src/browser-ref-ledger-store.ts', () => ({ BrowserRefLedgerStore: class {} }))
vi.mock('../src/main/browser-view-manager.js', () => ({ BrowserViewManager: class {
  dispose() {} async release() {} async flushProfileActivity() {} setPresentationWindowOwner() {}
} }))
vi.mock('../src/main/native-overlay-windows.js', () => ({ NativeOverlayWindows: class { dispose() {} resourceProcessIds() { return [] } } }))
vi.mock('../src/main/agent-notifier.js', () => ({ createAgentNotifier: () => ({ dispose() {} }) }))
import '../src/preload/index.js'
import { registerIpc } from '../src/main/ipc.js'

const scopes: Array<Awaited<ReturnType<typeof headlessFixture>>> = []
const controllers: RuntimeController[] = [], disposals: Array<() => void | Promise<void>> = []
let useAppStore: typeof import('../src/renderer/src/store.js').useAppStore
let api: typeof import('../src/renderer/src/lib/api.js').api
const shellWarning = 'The original test shell observation is unconfirmed.'
afterEach(async () => {
  for (const gate of controlled.gates.values()) gate.release()
  const failures: unknown[] = []
  for (const dispose of [...disposals.splice(0).reverse(), ...controllers.splice(0).map(controller => () => controller.dispose())]) {
    try { await dispose() } catch (error) { failures.push(error) }
  }
  for (const scope of scopes.splice(0)) {
    try { await scope.cleanup() }
    catch (error) {
      // The fixture stops both workers before removing its private root.
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOTEMPTY')) { failures.push(error); continue }
      try { await rm(scope.root, { recursive: true, force: true, maxRetries: 5 }) } catch (retry) { failures.push(retry) }
    }
  }
  controlled.paths.clear(); controlled.gates.clear(); bridge.handlers.clear(); bridge.listeners.clear()
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs()
  if (failures.length) throw new AggregateError(failures, 'Private startup fixture cleanup failed: ' + failures.map(String).join(', '))
})
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function setup() {
  const local = await headlessFixture(); scopes.push(local)
  const remote = await headlessFixture(); scopes.push(remote)
  for (const [key, value] of Object.entries(local.env)) if (key.startsWith('AGENTMUX_') || key.startsWith('CTXMUX_')) vi.stubEnv(key, value!)
  bridge.home = local.root
  bridge.appPath = join(import.meta.dirname, '..')
  controlled.paths.set('pending.fixture', remote.socketPath); controlled.paths.set('replacement.fixture', remote.socketPath)
  let release!: () => void
  const gate = { promise: new Promise<void>(resolve => { release = resolve }), release: () => release(), calls: 0 }
  controlled.gates.set('pending.fixture', gate)
  const localClient = await local.client(), remoteClient = await remote.client()
  const command = ['-e', 'process.stdin.on("data",b=>process.stdout.write(b));process.stdin.resume()']
  const localRun = await localClient.createTerminal({ workspacePath: local.root, command: process.execPath, args: command })
  const remoteRun = await remoteClient.createTerminal({ workspacePath: remote.root, command: process.execPath, args: command })
  const configStore = new ConfigStore(join(local.root, 'desktop-config.json'))
  const defaults = await configStore.get()
  const config: AppConfig = { ...defaults, hosts: [defaults.hosts[0]!, { id: 'build-host', kind: 'ssh', label: 'Pending owner', hostname: 'pending.fixture' }],
    executors: {}, workspaces: [...defaults.workspaces, { id: 'local-space', name: 'Local', hostId: 'local', path: local.root, kind: 'folder' },
      { id: 'remote-space', name: 'Remote', hostId: 'build-host', path: remote.root, kind: 'folder' }] }
  await configStore.save(config)
  const controller = new RuntimeController(new AgentMuxFileAgentSessionStore(join(local.root, 'main-sessions.json')), privateRuntimeConnector(local.socketPath, hostname => controlled.paths.get(hostname)!, async hostname => {
    const gate = controlled.gates.get(hostname); if (gate) { gate.calls++; await gate.promise }
  }))
  controllers.push(controller)
  return { local, remote, gate, localClient, localRun, remoteRun, controller, configStore, config }
}
async function ipc(scope: Awaited<ReturnType<typeof setup>>) {
  const events: RuntimeEvent[] = []
  const sender = Object.assign(new EventEmitter(), { id: 891, isDestroyed: () => false, session: { flushStorageData: () => {} },
    send: (channel: string, value: RuntimeEvent) => {
      if (value?.type === 'core') events.push(value)
      for (const listener of bridge.listeners.get(channel) ?? []) listener({}, value)
    } })
  bridge.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
    const handler = bridge.handlers.get(channel); expect(handler).toBeTypeOf('function')
    return await handler!({ senderFrame: Reflect.get(sender as object, 'mainFrame'), sender } as unknown as IpcMainInvokeEvent, ...args)
  })
  const registration = registerIpc({ workbenchUserState: new WorkbenchUserStateStore(join(scope.local.root, 'workbench-user-state.json')), appDocumentSources: testAppDocumentSources(sender), initialConfig: await scope.configStore.get(), window: { setBackgroundColor: vi.fn(), webContents: sender, isDestroyed: () => false } as unknown as BrowserWindow,
    runtime: scope.controller, configStore: scope.configStore, applicationAccess: {} as never, environmentWarning: () => shellWarning,
    workbenchWindows: { setNativeOwner: () => () => {} } as never,
    scratchTopics: { setNameAudit: vi.fn(), normalizeDirectoryIdentities: vi.fn().mockResolvedValue([]) } as never,
    progressLoops: { subscribe: () => () => {} } as never,
    workspaceFiles: { listFiles: async () => [], readDirectory: async () => [], dispose: async () => {} } as never })
  // A still-pending remote connect must not delay actual IPC registration. The latch stays closed.
  try { expect(await Promise.race([registration.then(() => true), pause(3000).then(() => false)])).toBe(true) }
  catch (error) { scope.gate.release(); disposals.push(await registration); throw error }
  disposals.push(await registration)
  expect(bridge.api).not.toBeNull()
  await bridge.api!.notesStorage.inspect()
  return { events, native: bridge.api! }
}

async function restoreOriginalWorkbench(scope: Awaited<ReturnType<typeof setup>>, native: AgentMuxPreloadApi) {
  const localTab = createWorkbenchTab('saved-local', { regionId: 'saved-local-region', kind: 'terminal', phase: 'attached',
    workspaceId: 'local-space', sessionId: scope.localRun.runId })
  const remoteTab = createWorkbenchTab('saved-remote', { regionId: 'saved-remote-region', kind: 'terminal', phase: 'attached',
    workspaceId: 'remote-space', sessionId: scope.remoteRun.runId })
  const tabs = { [localTab.id]: localTab, [remoteTab.id]: remoteTab }
  const layouts = { 'local-space': createWorkspaceLayout('saved-local-group', [localTab.id]),
    'remote-space': createWorkspaceLayout('saved-remote-group', [remoteTab.id]) }
  // Persist the original Core spatial identities through actual Main IPC. The
  // execution facts come from the independently confirmed private Core owners,
  // rather than deriving execution from the Region's display Workspace.
  const graph = desktopSpatialGraph({ config: scope.config, tabs, layouts, sessions: [], spaceZoneBindings: {}, spatialRequests: {} }, [])
  for (const [regionId, run, hostId] of [['saved-local-region', scope.localRun, 'local'],
    ['saved-remote-region', scope.remoteRun, 'build-host']] as const) {
    const region = graph.regions.find(region => region.regionId === regionId)!
    region.runId = run.runId
    region.execution = { hostId, cwd: run.workspacePath }
  }
  await native.spatial.commit({ expectedRevision: (await native.spatial.read())?.revision ?? 0, graph })
  const saved = JSON.stringify({ version: 1, state: { restoredWorkbench: projectPersistedWorkbench({ tabs, layouts }),
    agentComposerDrafts: { 'saved-agent': 'Original unsent draft' }, activeWorkspaceId: 'local-space' } })
  await native.ui.importWorkbenchState(saved)
  const restored = await native.ui.readWorkbenchState()
  expect(restored).not.toBeNull()
  const storage = new Map([['agentmux-workbench-v1', restored!]])
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: { get length() { return storage.size }, key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } }))
  // Each fixture opens a new Renderer over its own original Main user-state document.
  vi.resetModules()
  useAppStore = (await import('../src/renderer/src/store.js')).useAppStore
  api = (await import('../src/renderer/src/lib/api.js')).api
  vi.spyOn(api.config, 'get').mockImplementation(() => native.config.get())
  const membership = vi.spyOn(api.sessions, 'snapshot').mockImplementation(native.sessions.snapshot)
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(listener => native.sessions.onEvent(listener))
  vi.spyOn(api.sessions, 'nameMetadata').mockImplementation(native.sessions.nameMetadata)
  vi.spyOn(api.providers, 'list').mockImplementation(native.providers.list)
  vi.spyOn(api.sessions, 'historySources').mockImplementation(native.sessions.historySources)
  vi.spyOn(api.sessions, 'syncRuntimeBindings').mockImplementation(native.sessions.syncRuntimeBindings)
  vi.spyOn(api.spatial, 'read').mockImplementation(native.spatial.read)
  vi.spyOn(api.spatial, 'commit').mockImplementation(native.spatial.commit)
  vi.spyOn(api.spatial, 'onChange').mockImplementation(native.spatial.onChange)
  vi.spyOn(api.demands, 'list').mockImplementation(() => native.demands.list())
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(native.ui.readWorkbenchState)
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(native.ui.writeWorkbenchState)
  vi.spyOn(api.ui, 'requestStorageFlush').mockImplementation(() => native.ui.requestStorageFlush())
  return { layouts, membership }
}

it('registers actual Main IPC and restores the durable Renderer workface with original local input before the remote handshake completes', async () => {
  const scope = await setup(), { native, events } = await ipc(scope)
  expect(scope.gate.calls).toBe(1)
  const { layouts } = await restoreOriginalWorkbench(scope, native)
  const reads = Promise.all([native.providers.list({ observation: true }), native.sessions.historySources({ observation: true })])
  try { expect(await Promise.race([reads.then(() => true), pause(3000).then(() => false)]),
    'Untrusted remote observations must not hold the healthy Host catalog or History read.').toBe(true) }
  catch (error) { scope.gate.release(); await reads; throw error }
  const [catalog, history] = await reads
  expect(catalog.catalog.length).toBeGreaterThan(0)
  expect(catalog.warnings).toEqual([expect.objectContaining({ hostId: 'build-host', scope: 'observation', step: 'Reading Provider catalog', availability: 'unverified' })])
  expect(history.sources).toEqual([])
  expect(history.warnings).toEqual([expect.objectContaining({ hostId: 'build-host', scope: 'observation', step: 'Reading retained History sources', availability: 'unverified' })])
  const initialization = useAppStore.getState().initialize()
  try { expect(await Promise.race([initialization.then(() => true), pause(3000).then(() => false)])).toBe(true) }
  catch (error) { scope.gate.release(); disposals.push(await initialization); throw error }
  disposals.push(await initialization)
  await vi.waitFor(() => {
    const state = useAppStore.getState()
    expect(state.sessions.map(session => session.id)).toContain(scope.localRun.runId)
    expect(state.runtimeEndpointWarnings?.map(warning => warning.step)).toEqual(expect.arrayContaining([
      'Reading Provider catalog', 'Reading retained History sources', 'Connecting to Runtime'
    ]))
  }, { timeout: 15_000 })
  const restored = useAppStore.getState()
  expect(restored.loading).toBe(false)
  expect(Object.keys(restored.tabs).sort()).toEqual(['saved-local', 'saved-remote'])
  expect(restored.layouts['local-space']).toEqual(layouts['local-space'])
  expect(restored.layouts['remote-space']).toEqual(layouts['remote-space'])
  expect(restored.activeWorkspaceId).toBe('local-space')
  expect(restored.agentComposerDrafts).toEqual({ 'saved-agent': 'Original unsent draft' })
  expect(restored.sessions.map(session => [session.id, session.hostId])).toEqual([[scope.localRun.runId, 'local']])
  expect(restored.runtimeEndpointWarnings?.map(({ hostId, step }) => [hostId, step]).sort()).toEqual([
    ['build-host', 'Connecting to Runtime'], ['build-host', 'Reading Provider catalog'],
    ['build-host', 'Reading Session directory'], ['build-host', 'Reading retained History sources']
  ])
  expect(restored.runtimeEndpointWarnings).toEqual(expect.arrayContaining([
    expect.objectContaining({ hostId: 'build-host', scope: 'observation', step: 'Reading Provider catalog', availability: 'unverified' }),
    expect.objectContaining({ hostId: 'build-host', scope: 'observation', step: 'Reading retained History sources', availability: 'unverified' }),
    expect.objectContaining({ hostId: 'build-host', scope: 'observation', step: 'Reading Session directory', availability: 'unverified' }),
    expect.objectContaining({ hostId: 'build-host', step: 'Connecting to Runtime', availability: 'unverified' })
  ]))
  expect(scope.gate.calls).toBe(1)
  const control = restored.sessions[0]!.control
  const attached = unwrapSessionObservationResult(await native.sessions.attach(control, 0))
  await native.sessions.setTerminalEventDemand(control.hostId, control.run.runId, true)
  unwrapSessionInputWriteResult(await native.sessions.write(control, 'local-input-before-remote\n', 'user'))
  await until(() => events, values => publishedTerminalText(values, 'local', scope.localRun.runId).includes('local-input-before-remote'), 'actual local terminal output')
  const originalLocal = (await scope.localClient.listRuns()).find(run => run.runId === scope.localRun.runId)
  expect([originalLocal?.pid, originalLocal?.state]).toEqual([scope.localRun.pid, 'running'])
  expect(originalLocal!.acceptedInputBytes).toBeGreaterThan(0)
  await native.sessions.detach(attached.attachmentId)
  await native.sessions.setTerminalEventDemand(control.hostId, control.run.runId, false)
  scope.gate.release()
  const remoteRestored = await until(() => useAppStore.getState(), state => state.runtimeEndpointWarnings?.length === 0 &&
    state.sessions.some(session => session.id === scope.remoteRun.runId), 'fresh remote restoration in real Renderer Store').then(() => true, () => false)
  if (!remoteRestored) {
    console.error(JSON.stringify({ warnings: useAppStore.getState().runtimeEndpointWarnings,
      sessions: useAppStore.getState().sessions.map(session => [session.id, session.hostId]),
      error: useAppStore.getState().error, reads: vi.mocked(api.sessions.snapshot).mock.calls.length,
      events: events.map(event => ({ hostId: event.hostId, type: event.event.type,
        ...(event.event.type === 'connection-state' ? { state: event.event.state } : {}) })) }, null, 2))
  }
  expect(remoteRestored).toBe(true)
  expect(scope.controller.endpointWarningSnapshot()).toEqual([])
  expect(vi.mocked(api.providers.list).mock.calls.filter(([options]) => options?.observation)).not.toHaveLength(0)
  expect(vi.mocked(api.sessions.historySources).mock.calls.filter(([options]) => options?.observation)).not.toHaveLength(0)
  expect(events.filter(event => event.hostId === 'build-host' && event.event.type === 'connection-state')
    .map(event => event.event.type === 'connection-state' && event.event.state)).toEqual(['restored'])
  expect(useAppStore.getState().tabs).toEqual(restored.tabs)
  expect(useAppStore.getState().layouts).toEqual(restored.layouts)
  expect(useAppStore.getState().agentComposerDrafts).toEqual(restored.agentComposerDrafts)
  await vi.waitFor(async () => expect(JSON.parse(await readFile(join(scope.local.root, 'desktop-config.json'), 'utf8')).hosts)
    .toContainEqual(expect.objectContaining({ id: 'build-host', runtimeId: scope.remote.owner.runtimeId })), { timeout: 10_000 })
}, 90_000)

it('publishes the first healthy membership and controls its original Run while a connected sibling projection is held', async () => {
  const scope = await setup(), { native, events } = await ipc(scope)
  const { layouts, membership } = await restoreOriginalWorkbench(scope, native)
  scope.gate.release()
  const remoteClient = scope.controller.rpcClients().find(owner => owner.hostId === 'build-host')!.client
  await until(() => runtimeOwnerIdentity(remoteClient), identity => identity?.availability === 'connected', 'trusted sibling connection')
  const held = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>()
  const readRemote = remoteClient.runtimeProjection.bind(remoteClient)
  const remoteReads = vi.spyOn(remoteClient, 'runtimeProjection').mockImplementation(async () => {
    const projection = await readRemote()
    entered.resolve()
    await held.promise
    return projection
  })
  try {
    disposals.push(await useAppStore.getState().initialize())
    await entered.promise
    const published = await until(() => useAppStore.getState(), current => current.sessions.some(session =>
      session.id === scope.localRun.runId && session.control.run.runId === scope.localRun.runId), 'healthy membership before the sibling answers')
    expect(membership.mock.calls).toEqual(expect.arrayContaining([['local'], ['build-host']]))
    expect(membership.mock.calls).not.toContainEqual([undefined])
    expect(remoteReads).toHaveBeenCalledTimes(1)
    expect(published.loading).toBe(false)
    expect(Object.keys(published.tabs).sort()).toEqual(['saved-local', 'saved-remote'])
    expect(published.layouts).toMatchObject(layouts)
    expect(published.agentComposerDrafts).toEqual({ 'saved-agent': 'Original unsent draft' })
    expect(published.sessions.map(session => session.id)).toEqual([scope.localRun.runId])
    expect(published.environmentWarning).toBe(shellWarning)
    expect(published.localHome).toBe(scope.local.root)

    const control = published.sessions[0]!.control
    const attached = unwrapSessionObservationResult(await native.sessions.attach(control, 0))
    try {
      await native.sessions.setTerminalEventDemand(control.hostId, control.run.runId, true)
      unwrapSessionInputWriteResult(await native.sessions.write(control, 'original-local-input-while-sibling-membership-is-pending\n', 'user'))
      await until(() => events, values => publishedTerminalText(values, 'local', scope.localRun.runId)
        .includes('original-local-input-while-sibling-membership-is-pending'), 'actual original Run accepted input before the slow Host response')
    } finally {
      await native.sessions.detach(attached.attachmentId)
      await native.sessions.setTerminalEventDemand(control.hostId, control.run.runId, false)
    }
    expect((await scope.localClient.listRuns()).find(run => run.runId === scope.localRun.runId))
      .toMatchObject({ pid: scope.localRun.pid, state: 'running' })
    expect(useAppStore.getState().sessions.some(session => session.id === scope.remoteRun.runId)).toBe(false)
    held.resolve()
    const finished = await until(() => useAppStore.getState(), current => current.sessions.some(session =>
      session.id === scope.remoteRun.runId), 'the sibling publishes its original Run after its own response')
    expect(vi.mocked(api.sessions.syncRuntimeBindings).mock.calls).toEqual(expect.arrayContaining([['local'], ['build-host']]))
    expect(vi.mocked(api.sessions.syncRuntimeBindings).mock.calls).not.toContainEqual([undefined])
    expect(finished.sessions.map(session => [session.hostId, session.control.run.runId])).toEqual([
      ['local', scope.localRun.runId], ['build-host', scope.remoteRun.runId]
    ])
    expect(finished.tabs).toEqual(published.tabs)
    expect(finished.layouts).toEqual(published.layouts)
    expect(finished.agentComposerDrafts).toEqual(published.agentComposerDrafts)
  } finally { held.resolve() }
}, 90_000)

it('retains the omitted endpoint warning in the actual IPC snapshot when its connection finishes during the local read', async () => {
  const scope = await setup(), { native } = await ipc(scope)
  const local = scope.controller.rpcClients().find(owner => owner.hostId === 'local')!.client
  const original = local.runtimeProjection.bind(local)
  let release!: () => void, readStarted!: () => void
  const started = new Promise<void>(resolve => { readStarted = resolve })
  const readGate = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(local, 'runtimeProjection').mockImplementation(async () => { const value = await original(); readStarted(); await readGate; return value })
  const read = native.sessions.snapshot()
  try {
    await started; scope.gate.release()
    await until(() => scope.controller.endpointWarningSnapshot(), warnings => warnings.length === 0, 'actual connection completed during incomplete snapshot')
  } finally { release() }
  const snapshot = await read
  expect(snapshot.sessions.map(session => [session.id, session.hostId])).toEqual([[scope.localRun.runId, 'local']])
  expect(snapshot.runtimeEndpointWarnings).toEqual([expect.objectContaining({ hostId: 'build-host', availability: 'unverified' })])
  const fresh = await native.sessions.snapshot()
  expect(fresh.sessions.map(session => [session.id, session.hostId]).sort())
    .toEqual([[scope.localRun.runId, 'local'], [scope.remoteRun.runId, 'build-host']].sort())
  expect(fresh.runtimeEndpointWarnings).toEqual([])
}, 90_000)

it('ignores a retired client late connection failure instead of marking its healthy replacement unavailable', async () => {
  const scope = await setup()
  scope.controller.commit(await scope.controller.prepare(scope.config))
  expect(scope.gate.calls).toBe(1)
  const config = { id: 'build-host', kind: 'ssh' as const, label: 'Replacement', hostname: 'replacement.fixture' }
  const replacement = await privateRuntimeConnector(scope.local.socketPath, hostname => controlled.paths.get(hostname)!)(config,
    new AgentMuxFileAgentSessionStore(join(scope.local.root, 'replacement-main.json')))
  await replacement.connect()
  scope.controller.commit({ hosts: [{ id: config.id, config, client: replacement, executionHost: createExecutionHost(config) }],
    configs: [config], removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  scope.gate.release()
  await pause(50)
  expect(scope.controller.rpcClients().find(owner => owner.hostId === 'build-host')?.client).toBe(replacement)
  expect(runtimeOwnerIdentity(replacement)?.availability).toBe('connected')
  expect(scope.controller.endpointWarningSnapshot()).toEqual([])
}, 90_000)

it('publishes an exact SSH name directory independently and retains both Host names through an unavailable read', async () => {
  const scope = await setup()
  const agentSessionId = 'same-original-session-id'
  const remoteStore = new AgentMuxFileAgentSessionStore(scope.remote.env.AGENTMUX_AGENT_SESSION_STORE!)
  const localStore = new AgentMuxFileAgentSessionStore(join(scope.local.root, 'main-sessions.json'))
  for (const [owner, workspacePath, hostId] of [
    [localStore, scope.local.root, 'local'], [remoteStore, scope.remote.root, 'local'],
    [remoteStore, scope.remote.root, 'other-remote-host']
  ] as const) {
    await owner.compareAndSwapMetadata(null, {
      kind: 'agent', agentSessionId: hostId === 'local' ? agentSessionId : 'foreign-directory-row', hostId, workspacePath,
      providerId: 'codex', executorId: 'codex', run: { runId: `unused-name-${hostId}` }, retiredRuns: [],
      createdAt: 1, updatedAt: 2, hookBindingId: 'private-names-binding', hookToken: 'private-names-token'
    })
  }
  const promptTitle = 'Original remote request'
  await remoteStore.applyTimelineMutation({ type: 'append', agentSessionId, item: {
    id: 'original-remote-prompt', agentSessionId, kind: 'user_message', source: 'user', status: 'complete',
    title: 'Input', content: `${promptTitle}\nPrivate request body stays in the original record.`, createdAt: 3, updatedAt: 3
  } })
  const { native, events } = await ipc(scope)
  const { membership } = await restoreOriginalWorkbench(scope, native)
  const client = scope.controller.rpcClients('build-host')[0]!.client
  scope.gate.release()
  const originalConnection = await until(() => events.find(event => event.hostId === 'build-host' &&
    event.event.type === 'connection-state' && event.event.state === 'restored'), value => value !== undefined, 'original SSH Core connection')
  expect(originalConnection).toBeDefined()
  const directoryOwner = client.sessionDirectory.bind(client)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let decoded: Awaited<ReturnType<typeof directoryOwner>> | undefined
  const directory = vi.spyOn(client, 'sessionDirectory').mockImplementationOnce(async id => {
    const records = await directoryOwner(id)
    decoded = records
    await held
    return records
  })
  const localName = { hostId: 'local', agentSessionId }, remoteName = { hostId: 'build-host', agentSessionId }
  const name = (reference: typeof localName) => originalSessionNameMetadata(useAppStore.getState().sessionNameMetadata, reference)
  try {
    disposals.push(await useAppStore.getState().initialize())
    const payload = await until(() => decoded, value => value !== undefined, 'decoded original SSH directory over Hosted RPC')
    expect(payload).toEqual([{ ...localName, providerId: 'codex', executorId: 'codex', workspacePath: scope.remote.root, state: 'active', promptTitle }])
    await until(() => name(localName), value => value?.label === 'codex · Local', 'local saved name while remote directory reply is still pending')
    await until(() => useAppStore.getState().sessions.find(item => item.id === scope.localRun.runId), value => value?.processState === 'running',
      'healthy local membership while remote saved names are pending')
    expect(name(remoteName)).toBeUndefined()
    expect(directory).toHaveBeenCalledExactlyOnceWith('local')
  } finally { release() }

  await until(() => name(remoteName), value => value?.label === 'codex · Remote', 'original SSH saved name from its scoped directory receipt')
  const originalLocalName = name(localName), originalRemoteName = name(remoteName)
  expect(originalLocalName?.label).toBe('codex · Local')
  expect(originalRemoteName?.promptTitle).toBe(promptTitle)
  directory.mockRejectedValueOnce(new AgentMuxError('The original thin directory failed.', 'TEST_DIRECTORY_UNAVAILABLE'))
  useAppStore.getState().applyEvent(originalConnection!)
  await until(() => useAppStore.getState().runtimeEndpointWarnings?.find(item =>
    item.hostId === 'build-host' && item.code === 'TEST_DIRECTORY_UNAVAILABLE'), warning => warning?.scope === 'observation', 'original Host name read failure notice')
  expect(name(localName)).toBe(originalLocalName)
  expect(name(remoteName)).toBe(originalRemoteName)
  await until(() => membership.mock.results.filter(result => result.type === 'return').length,
    calls => calls >= 3, 'original Host refresh entered')
  await membership.mock.results.at(-1)!.value

  if (!('runtimeOwnerIdentity' in client)) throw new Error('Expected the original Hosted SSH client')
  const owner = client.runtimeOwnerIdentity()!
  const identity = vi.spyOn(client, 'runtimeOwnerIdentity').mockReturnValue({ ...owner, availability: 'unverified' })
  const connect = vi.spyOn(client, 'connect'), connectRuntime = vi.spyOn(client, 'connectRuntime')
  directory.mockClear()
  try {
    const unavailable = await native.sessions.nameMetadata('build-host')
    expect(directory).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
    expect(connectRuntime).not.toHaveBeenCalled()
    expect(unavailable.sessionNameMetadata).toBeUndefined()
    expect(unavailable.sessionNameMetadataWarning).toMatchObject({ code: 'RUNTIME_UNAVAILABLE', availability: 'unverified' })
  } finally { identity.mockRestore() }
  expect(await native.sessions.nameMetadata('local')).toMatchObject({ sessionNameMetadata: [originalLocalName] })
  useAppStore.getState().applyEvent(originalConnection!)
  await until(() => useAppStore.getState().runtimeEndpointWarnings?.some(item =>
    item.hostId === 'build-host' && item.code === 'TEST_DIRECTORY_UNAVAILABLE'), warning => warning === false, 'same Host name observation recovered')
  expect(name(localName)).toBe(originalLocalName)
  expect(name(remoteName)).toBe(originalRemoteName)
}, 90_000)
