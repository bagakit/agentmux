import { testWorkbenchUserState } from './helpers/workbench-user-state-fixture'
// @vitest-environment happy-dom
import { testAppDocumentSources } from "./helpers/app-document-fixture"
import { EventEmitter } from 'node:events'
import { afterAll, expect, it, vi } from 'vitest'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SavedSideQuestionDraft, SideQuestionDraftOwner } from '../src/shared/side-question-draft'
import type { BrowserWindow } from 'electron'
import { RUNTIME_BINDING_SAVE_STEP, SAVED_TERMINAL_READ_STEP, type AgentMuxPreloadApi } from '../src/shared/contracts'
import { localRuntimeConnector } from './helpers/local-runtime-connector'

const bridge = await vi.hoisted(async () => {
  const { mkdtemp } = await import('node:fs/promises'), { tmpdir } = await import('node:os'), { join } = await import('node:path')
  const directory = await mkdtemp(join(tmpdir(), 'agentmux-startup-ipc-'))
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', directory)
  vi.stubEnv('AGENTMUX_DESKTOP_USER_DATA', directory)
  vi.stubEnv('AGENTMUX_SPATIAL_STATE_STORE', join(directory, 'spatial-state.json'))
  return { directory, api: null as AgentMuxPreloadApi | null, invoke: vi.fn(), handlers: new Map<string, Function>() }
})
vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: true, on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  contextBridge: { exposeInMainWorld: (_name: string, api: AgentMuxPreloadApi) => { bridge.api = api } },
  ipcRenderer: { invoke: bridge.invoke, on: vi.fn(), off: vi.fn(), send: vi.fn() }, webFrame: { getZoomFactor: () => 1 },
  app: { getPath: () => bridge.directory, getAppPath: () => process.cwd() + '/apps/desktop', isPackaged: false, once: vi.fn(), on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  ipcMain: { handle: (channel: string, handler: Function) => bridge.handlers.set(channel, handler), removeHandler: (channel: string) => bridge.handlers.delete(channel), on: vi.fn(), removeListener: vi.fn() },
  clipboard: {}, dialog: {}, nativeImage: {}, shell: {}, safeStorage: { isAsyncEncryptionAvailable: async () => false }, globalShortcut: { register: () => true, unregister: vi.fn() }
}))
vi.mock('@agentmux/core', async original => ({ ...await original<typeof import('@agentmux/core')>(), AgentMuxControlServer: class { async start() {} async stop() {} } }))
vi.mock('@agentmux/demand', () => ({ openDemandStore: () => ({ subscribe: () => () => {} }) }))
vi.mock('../src/preload/theme-bootstrap', () => ({ projectInitialTheme: () => () => {} }))
vi.mock('../src/main/browser-profile-manager', () => ({ BrowserProfileManager: class {
  storage = { setConfirmationHandler() {} }
  cookieFiles = { setFileOwner() {}, setConfirmationHandler() {} }
  extensions = { setConfirmationHandler() {} }
  onChange() { return () => {} }
  onEnvironmentApplicationChange() { return () => {} }
  async cleanupApprovedTrash() {}
  async initialize() {}
  async dispose() {}
} }))
vi.mock('../../../packages/browser/src/browser-operation-journal.ts', () => ({ BROWSER_OPERATION_JOURNAL_FILE: 'private-startup-journal.json', BrowserOperationFileStore: class {}, BrowserOperationJournal: class { async ready() {} } }))
vi.mock('../../../packages/browser/src/browser-ref-ledger-store.ts', () => ({ BrowserRefLedgerStore: class {} }))
vi.mock('../src/main/browser-view-manager', () => ({ BrowserViewManager: class { dispose() {} async release() {} resourceTargets() { return [] } async flushProfileActivity() {} setPresentationWindowOwner() {} } }))
vi.mock('../src/main/native-overlay-windows', () => ({ NativeOverlayWindows: class { dispose() {} resourceProcessIds() { return [] } } }))
vi.mock('../src/main/agent-notifier', () => ({ createAgentNotifier: () => ({ dispose() {} }) }))
import { AgentMuxClient, AgentMuxMemoryAgentSessionStore, AgentProviderRegistry, projectAgentMuxRuntimeSubjects,
  type AgentMuxClientEvent, type AgentMuxRun, type AgentMuxRuntimeOwnerIdentity } from '@agentmux/core'
import { postureChoice } from '@agentmux/core/agent-posture'
import { ConfigOwner } from '../src/main/config-owner'
import { createExecutionHost } from '../src/main/host-factory'
import { RuntimeController } from '../src/main/runtime-controller'
import { registerIpc } from '../src/main/ipc'
import { DEFAULT_CONFIG } from '../src/main/config-store'
import { reduceAgentMembershipSnapshot, reduceTerminalMembershipSnapshot } from '../src/renderer/src/lib/session-state'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { DesktopSpatialPersistence, desktopBindingsFromSpatial, desktopSpatialGraph, desktopWorkbenchFromSpatial } from '../src/renderer/src/lib/desktop-spatial-state'
import { createWorkspaceLayout } from '@agentmux/layout'
import { addProjectTopic, projectCatalog, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import { createRendererSpatialApi } from '../src/renderer/src/lib/api'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import '../src/preload/index'

afterAll(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(bridge.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }) })

async function registerTestBridge(controller: RuntimeController, config: typeof DEFAULT_CONFIG) {
  vi.spyOn(controller, 'prepare').mockResolvedValue({ hosts: [], removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  const sender = Object.assign(new EventEmitter(), { id: 79, isDestroyed: () => false, send: vi.fn() })
  const dispose = await registerIpc({
    workbenchUserState: testWorkbenchUserState(), appDocumentSources: testAppDocumentSources(sender), initialConfig: config,
    window: { setBackgroundColor: vi.fn(), webContents: sender, isDestroyed: () => false } as unknown as BrowserWindow,
    runtime: controller, applicationAccess: {} as never, workbenchWindows: { setNativeOwner: () => () => {} } as never,
    configStore: { get: async () => config, validate: (value: typeof config) => value, save: async (value: typeof config) => value } as never,
    scratchTopics: { setNameAudit: vi.fn() } as never, workspaceFiles: { listFiles: async () => [], readDirectory: async () => [], dispose: async () => {} } as never
  })
  try {
    const event = { senderFrame: Reflect.get(sender as object, 'mainFrame'), sender }
    // Settle the unrelated bootstrap writer before the private fixture is removed.
    await bridge.handlers.get('notebook:read')!(event)
    bridge.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      const handler = bridge.handlers.get(channel)
      expect(handler).toBeTypeOf('function')
      return structuredClone(await handler!(event, ...args))
    })
    return dispose
  } catch (error) {
    await dispose()
    throw error
  }
}

it('checks original Session locations only through a bounded page or exact Host reference', async () => {
  const store = new AgentMuxMemoryAgentSessionStore()
  const controller = new RuntimeController(store, localRuntimeConnector)
  const host = { id: 'local', kind: 'local', label: 'Local' } as const
  const hostId = host.id, agentSessionId = 'retained-original'
  const client = new AgentMuxClient({ store })
  const connect = vi.spyOn(client, 'connect').mockResolvedValue(undefined)
  let ownerInstanceId = 'before'
  Object.assign(client, { runtimeOwnerIdentity: () => ({ availability: 'connected', runtimeId: 'local-runtime', ownerInstanceId }) })
  const descriptor = { hostId, agentSessionId, state: 'retired', originalSession: 'not-found' } as const
  const read = vi.spyOn(client, 'sessionHistorySources').mockResolvedValue([descriptor])
  controller.commit({ hosts: [{ id: hostId, config: host, client, executionHost: createExecutionHost(host) }],
    removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  const dispose = await registerTestBridge(controller, structuredClone(DEFAULT_CONFIG))
  try {
    const api = bridge.api!.sessions
    const connectionsBeforeRead = connect.mock.calls.length
    const checked = { observation: true, page: true, hostId, checkOriginalSession: true } as const
    const page = await api.historySources(checked)
    expect(page.sources[0]).toMatchObject(descriptor)
    expect(read).toHaveBeenLastCalledWith({ limit: 65, checkOriginalSession: true })
    const exact = await api.historySource({ hostId, agentSessionId, checkOriginalSession: true })
    expect(exact.source).toMatchObject(descriptor)
    expect(read).toHaveBeenLastCalledWith({ agentSessionId, checkOriginalSession: true })
    read.mockImplementationOnce(async () => {
      ownerInstanceId = 'after'
      return [descriptor]
    })
    await expect(api.historySources(checked)).rejects.toMatchObject({ code: 'EXECUTOR_HOST_CHANGED' })
    const reads = read.mock.calls.length
    for (const invalid of [{ ...checked, page: undefined }, { ...checked, checkOriginalSession: 'yes' }, { ...checked, path: 'injected' }]) {
      await expect(bridge.invoke('sessions:historySources', invalid)).rejects.toThrow('exact observation')
    }
    expect(read).toHaveBeenCalledTimes(reads)
    expect(connect).toHaveBeenCalledTimes(connectionsBeforeRead)
  } finally { await dispose() }
})

it('round-trips the original knowledge draft through preload and Main without permitting stale deletes', async () => {
  const { knowledgeDraftKey } = await import('../src/shared/topic-knowledge-draft')
  const controller = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), localRuntimeConnector)
  const dispose = await registerTestBridge(controller, structuredClone(DEFAULT_CONFIG))
  try {
    const target = { topicId: 'research', expectedResource: { hostId: 'local', workspaceId: 'scratch',
      workspacePath: bridge.directory, zoneId: 'original', zonePath: join(bridge.directory, 'topic') } }
    const key = knowledgeDraftKey(target), ui = bridge.api!.ui
    const record = { revision: 'original', draft: { target, entryId: 'entry', fields: {
      title: 'Original note', scope: '', content: 'Draft', form: 'derived', certainty: 'proposal' } } } as const
    await expect(ui.writeKnowledgeDraft(key, null, record)).resolves.toBe(record.revision)
    await expect(ui.writeKnowledgeDraft(key, 'stale', null)).rejects.toMatchObject({ code: 'KNOWLEDGE_DRAFT_CONFLICT' })
    await expect(ui.readKnowledgeDraft(knowledgeDraftKey({ ...target, topicId: 'other' }))).resolves.toBeNull()
    await expect(ui.readKnowledgeDraft(key)).resolves.toEqual(record)
    await expect(ui.writeKnowledgeDraft(key, record.revision, null)).resolves.toBeNull()
    await expect(ui.readKnowledgeDraft(key)).resolves.toBeNull()
  } finally { await dispose() }
})

it('carries side-question reads, writes and revision conflicts through the actual preload and Main', async () => {
  const controller = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), localRuntimeConnector)
  const dispose = await registerTestBridge(controller, structuredClone(DEFAULT_CONFIG))
  try {
    const owner: SideQuestionDraftOwner = { hostId: 'local', agentSessionId: 'original-agent', workspaceId: 'original-workspace',
      tabGroupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' }
    const record: SavedSideQuestionDraft = { revision: 'saved-revision', draft: { operationId: 'original-operation', source: {
      agentSessionId: 'original-agent', expectedRun: { runId: 'original-run' },
      expectedNativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'original-native', transcriptPath: join(bridge.directory, 'original.jsonl') }
    }, messageId: 'original-message', quote: 'Read this exact passage', question: 'Why?', started: false } }
    const ui = bridge.api!.ui
    await expect(ui.readSideQuestionDraft(owner)).resolves.toBeNull()
    await expect(ui.writeSideQuestionDraft(owner, null, record)).resolves.toBe(record.revision)
    await expect(ui.readSideQuestionDraft({ ...owner, hostId: 'other-host' })).resolves.toBeNull()
    await expect(ui.writeSideQuestionDraft(owner, 'stale-revision', null)).rejects.toMatchObject({ code: 'SIDE_QUESTION_DRAFT_CONFLICT' })
    await expect(ui.readSideQuestionDraft(owner)).resolves.toEqual(record)
  } finally { await dispose() }
})

it('actual preload reads the cached Main connection cut before Renderer startup without a Session or Runtime read', async () => {
  const controller = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), localRuntimeConnector)
  let publish!: (event: AgentMuxClientEvent) => void
  const client = { providers: new AgentProviderRegistry(), connect: vi.fn(), writeAgent: vi.fn(), dispose: vi.fn(),
    onEvent: (listener: typeof publish) => { publish = listener; return () => {} } }
  controller.commit({ hosts: [{ id: 'local', config: { id: 'local', kind: 'local', label: 'Local' },
    client: client as unknown as AgentMuxClient, executionHost: { kind: 'local', dispose: vi.fn() } as never }],
    removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  const snapshot = vi.spyOn(controller, 'snapshot').mockRejectedValue(new Error('Session membership is still being read'))
  const origin = { kind: 'runtime-connection' as const, boundary: 'core-ctxmux' as const }
  publish({ type: 'connection-state', state: 'retrying', observationOrigin: origin,
    diagnostic: { code: 'CTXMUX_CONNECTION_OBSERVATION_PENDING', message: 'The original Native connection is not yet confirmed.' },
    evidence: { source: 'run-process', observedAt: 1 } })
  const original = controller.endpointWarningSnapshot()
  expect(original).toHaveLength(1)
  const config = structuredClone(DEFAULT_CONFIG)
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = await registerTestBridge(controller, config)
    await expect(bridge.api!.sessions.endpointWarnings()).resolves.toEqual(original)
    publish({ type: 'connection-state', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'consumer-core' }, evidence: { source: 'agentmux', observedAt: 2 } })
    await expect(bridge.api!.sessions.endpointWarnings()).resolves.toEqual(original)
    publish({ type: 'connection-state', state: 'restored', observationOrigin: origin, evidence: { source: 'run-process', observedAt: 3 } })
    await expect(bridge.api!.sessions.endpointWarnings()).resolves.toEqual([])
    expect(snapshot).not.toHaveBeenCalled(); expect(client.connect).not.toHaveBeenCalled(); expect(client.writeAgent).not.toHaveBeenCalled()
    snapshot.mockResolvedValue({ sessions: [], recoveryCandidates: [] })
    config.hosts.push({ id: 'remote-reader', kind: 'ssh', hostname: 'reader.invalid', label: 'Reader' })
    const bindings = vi.spyOn(controller, 'runtimeBindings').mockReturnValue(new Map([['remote-reader', 'original-runtime']]))
    const write = Promise.withResolvers<typeof config>()
    const queued = vi.spyOn(ConfigOwner.prototype, 'update').mockReturnValue(write.promise)
    try {
      let membership: import('../src/shared/contracts').RuntimeSnapshot | undefined
      const binding = bridge.api!.sessions.syncRuntimeBindings()
      const reading = bridge.api!.sessions.snapshot().then(value => { membership = value })
      await vi.waitFor(() => expect(queued).toHaveBeenCalledTimes(1))
      await vi.waitFor(() => expect(membership?.sessions).toEqual([]))
      await reading
      bindings.mockReturnValue(new Map())
      const pendingUpdate = queued.mock.calls[0]![0]
      expect(pendingUpdate(config)).toBe(config)
      bindings.mockReturnValue(new Map([['remote-reader', 'original-runtime']]))
      expect(pendingUpdate(config).hosts.at(-1)).toMatchObject({ runtimeId: 'original-runtime' })
      write.reject(new Error('Original binding storage unavailable'))
      await expect(binding).resolves.toEqual([expect.objectContaining({ hostId: 'remote-reader', scope: 'observation', availability: 'connected' })])
      await expect(bridge.api!.sessions.endpointWarnings()).resolves.toEqual(await binding)
    } finally { write.resolve(config); queued.mockRestore() }
  } finally { if (dispose) await dispose(); else await controller.dispose() }
})

it('actual preload and registered Main IPC preserve the original posture inspect action and operation', async () => {
  const controller = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), localRuntimeConnector)
  const control = { kind: 'agent' as const, hostId: 'local', agentSessionId: 'original-session', run: { runId: 'original-run' } }
  const original = { hostId: 'local', agentSessionId: control.agentSessionId }
  const target = { ...original, expectedRun: control.run, runtimeId: 'original-runtime', providerId: 'codex' }
  const declaration = { id: 'private-controls', label: 'Modes', modes: [
    { id: 'baseline', label: 'Baseline' }, { id: 'selected', label: 'Selected' }
  ] }
  const choice = postureChoice(target.providerId, declaration, 'selected')
  const operationId = 'original-posture-operation'
  const forwardRpc = vi.fn()
    .mockResolvedValueOnce({ kind: 'declaration', target, control: declaration, controlDigest: choice.expectedControlDigest, currentMode: { status: 'unknown' } })
    .mockRejectedValueOnce(new Error('Original apply reply lost'))
    .mockResolvedValueOnce({ kind: 'operation', agentSessionId: control.agentSessionId, operationId, operation: null })
  const client = { providers: new AgentProviderRegistry(), connect: vi.fn(), dispose: vi.fn(), onEvent: () => () => {}, forwardRpc }
  controller.commit({ hosts: [{ id: 'local', config: { id: 'local', kind: 'local', label: 'Local' },
    client: client as unknown as AgentMuxClient, executionHost: { kind: 'local', dispose: vi.fn() } as never }],
    removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = await registerTestBridge(controller, structuredClone(DEFAULT_CONFIG))
    await expect(bridge.api!.sessions.setPosture(control, choice, operationId, 'apply')).rejects.toThrow('Original apply reply lost')
    await expect(bridge.api!.sessions.setPosture(control, choice, operationId, 'inspect')).resolves.toBeNull()
    expect(bridge.invoke.mock.calls.filter(([channel]) => channel === 'sessions:setPosture')).toEqual([
      ['sessions:setPosture', control, choice, operationId, 'apply'],
      ['sessions:setPosture', control, choice, operationId, 'inspect']
    ])
    expect(forwardRpc.mock.calls.map(([method, params]) => [method, params])).toEqual([
      ['agent.posture.inspect', { ...original, expectedRun: control.run }],
      ['agent.posture.set', { target, operationId, controlId: choice.controlId, modeId: choice.modeId, expectedControlDigest: choice.expectedControlDigest }],
      ['agent.posture.inspect', { ...original, operationId }]
    ])
  } finally { if (dispose) await dispose(); else await controller.dispose() }
})

it('actual preload and Main keep healthy Runtime membership available when the saved Terminal index cannot be read', async () => {
  const controller = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), localRuntimeConnector)
  const run: AgentMuxRun = { kind: 'terminal', runId: 'original-live-terminal', nativeService: null, workspacePath: bridge.directory, pid: 421,
    providerId: null, executorId: null, agentSessionId: null, state: 'running', cols: 80, rows: 24, observedAt: 1,
    acceptedInputBytes: 0, latestOutputBytes: 4 }
  function terminalClient(terminal: AgentMuxRun) {
    const client = new AgentMuxClient({ store: new AgentMuxMemoryAgentSessionStore() })
    vi.spyOn(client, 'connect').mockResolvedValue(undefined)
    vi.spyOn(client, 'connectRuntime').mockResolvedValue(undefined)
    vi.spyOn(client, 'runtimeIdentity').mockReturnValue({ hostId: 'local', ownership: 'owned', instanceId: `runtime-${terminal.runId}`,
      buildIdentity: 'fixture', protocolVersion: 1, processId: null })
    vi.spyOn(client, 'runtimeProjection').mockResolvedValue({
      hostId: 'local', subjects: projectAgentMuxRuntimeSubjects('local', [terminal], [])
    })
    return client
  }
  const client = terminalClient(run)
  const sharedRun = 'same-run-on-two-hosts'
  const localHost = { id: 'local', kind: 'local', label: 'Local' } as const
  const foreignHost = { id: 'other-host', kind: 'ssh' as const, label: 'Other Host', hostname: 'other.invalid', runtimeId: 'other-runtime' }
  const foreignClient = terminalClient({ ...run, runId: sharedRun })
  const owner: AgentMuxRuntimeOwnerIdentity = { runtimeId: foreignHost.runtimeId, ownerInstanceId: 'other-owner',
    protocolVersion: 2, processId: 42, availability: 'connected', ctxmux: foreignClient.runtimeIdentity() }
  Object.assign(foreignClient, { runtimeOwnerIdentity: () => owner })
  const config = { ...structuredClone(DEFAULT_CONFIG), hosts: [localHost, foreignHost] }
  controller.commit({ hosts: [
    { id: localHost.id, config: localHost, client, executionHost: createExecutionHost(localHost) },
    { id: foreignHost.id, config: foreignHost, client: foreignClient, executionHost: createExecutionHost(foreignHost) }],
    removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  controller.reportBindingSaveFailure({ runtimeBindings: new Map([['local', 'original-runtime']]) }, new Error('Independent binding write failed'))
  const path = join(bridge.directory, 'spatial-state.json')
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = await registerTestBridge(controller, config)
    await writeFile(path, '{')
    const result = await bridge.api!.sessions.snapshot()
    expect(client.runtimeProjection).toHaveBeenCalledExactlyOnceWith({ retainedTerminalRunIds: [] })
    expect(foreignClient.runtimeProjection).toHaveBeenCalledExactlyOnceWith({ retainedTerminalRunIds: [] })
    expect(result.observedHostIds).toEqual(['local', foreignHost.id])
    expect(result.sessions).toContainEqual(expect.objectContaining({ id: run.runId, processState: 'running' }))
    expect(result.runtimeEndpointWarnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ hostId: 'local', step: SAVED_TERMINAL_READ_STEP, scope: 'observation', availability: 'connected', code: 'SPATIAL_STATE_READ_UNCONFIRMED' }),
      expect.objectContaining({ hostId: 'local', step: RUNTIME_BINDING_SAVE_STEP, message: 'Independent binding write failed' })
    ]))
    expect(await readFile(path, 'utf8')).toBe('{')
    const foreign = result.sessions.find(session => session.id === sharedRun)
    if (foreign?.kind !== 'terminal') throw new Error('The independent Host Terminal must reach the real IPC response')
    expect(foreign).toMatchObject({ hostId: foreignHost.id, processState: 'running', control: { hostId: foreignHost.id } })
    const original = { ...foreign, hostId: 'local', processState: 'exited' as const, control: { ...foreign.control, hostId: 'local' } }
    const tab = createWorkbenchTab('original-ended-tab', { regionId: 'original-ended-region', kind: 'terminal', phase: 'attached',
      sessionId: sharedRun, workspaceId: 'display-on-other-host' })
    const state = { sessions: [original], tabs: { [tab.id]: tab }, layouts: {}, timelines: {}, pendingAgentLaunches: {}, viewModes: {} }
    const merged = reduceTerminalMembershipSnapshot(reduceAgentMembershipSnapshot(state, result), result, new Map([[sharedRun, 'local']]))
    expect(merged.sessions.find(session => session.id === sharedRun)).toBe(original)
    expect(merged.tabs[tab.id]).toBe(tab)
  } finally { await rm(path, { force: true }); if (dispose) await dispose(); else await controller.dispose() }
})

it.each([false, true])('retains a shared directory Topic through two layout saves (already ambiguous=%s)', async ambiguous => {
  const controller = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), localRuntimeConnector)
  const file = join(bridge.directory, 'spatial-state.json')
  const writer = new AgentMuxSpatialStateStore(file)
  const dispose = await registerTestBridge(controller, structuredClone(DEFAULT_CONFIG))
  try {
    const folders = ['one', 'two'].map(id => ({ id, name: id, path: join(bridge.directory, id), hostId: 'local', kind: 'folder' as const }))
    const config = { ...DEFAULT_CONFIG, workspaces: folders }
    const owner = directoryIdentity('local', folders[0]!.path)
    const display = directoryIdentity('local', folders[1]!.path)
    const topicId = '23456789ABCD', zoneId = projectTopicZoneId(topicId)
    const base = { config, tabs: {}, layouts: { one: createWorkspaceLayout('first'), two: createWorkspaceLayout('second') },
      sessions: [], spaceZoneBindings: {}, spatialRequests: {}, projectGroups: [], scratchTopicSnapshots: {} }
    const graph = addProjectTopic(desktopSpatialGraph(base, []), {
      spaceId: owner, sourceZoneId: workspaceZoneId(owner, 'one'), expectedRevision: 1, title: 'Work', topicId
    })
    const tab = { ...createWorkbenchTab('original', { workspaceId: 'one', regionId: 'draft', kind: 'launcher' }), space: { spaceId: owner, zoneId } }
    const seed = desktopSpatialGraph({ ...base, tabs: { original: tab }, layouts: { ...base.layouts, one: createWorkspaceLayout('first', [tab.id]) },
      spaceZoneBindings: desktopBindingsFromSpatial(graph, config) }, [], graph)
    delete seed.resources['zone:' + zoneId]
    if (ambiguous) seed.bindings.push({ spaceId: display, zoneId })
    await writer.commit({ expectedRevision: 0, graph: seed })
    const api = createRendererSpatialApi(bridge.api!.spatial)
    for (const share of [true, false]) {
      const before = (await api.read())!
      const bindings = desktopBindingsFromSpatial(before.graph, config)
      const workbench = desktopWorkbenchFromSpatial(before.graph)
      const original = bindings[zoneId]!
      if (share && !ambiguous) bindings[zoneId] = { ...original, relations: { ...original.relations, [display]: true } }
      const layouts = share ? workbench.layouts : { ...workbench.layouts, two: createWorkspaceLayout('rearranged') }
      const next = desktopSpatialGraph({ ...base, tabs: { original: tab }, layouts, spaceZoneBindings: bindings }, [], before.graph)
      await api.commit({ expectedRevision: before.revision, graph: next })
    }
    const persisted = (await new AgentMuxSpatialStateStore(file).read())!
    expect(persisted.graph.layouts.two?.activeGroupId).toBe('rearranged')
    expect(projectCatalog(persisted.graph).topics).toMatchObject([{ topicId, ownerSpaceId: ambiguous ? null : owner, zoneId }])
    expect(persisted.graph.bindings.filter(binding => binding.zoneId === zoneId).map(binding => binding.spaceId).sort()).toEqual([owner, display].sort())
    expect(desktopWorkbenchFromSpatial(persisted.graph).tabs.original?.space).toEqual(tab.space)
  } finally {
    await dispose()
    await rm(file, { force: true })
    await rm(file + '.previous', { force: true })
  }
})

it('commits a confirmed workbench revision without a full read and rebases only after the typed IPC conflict', async () => {
  const controller = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), localRuntimeConnector)
  const file = join(bridge.directory, 'spatial-state.json'), writer = new AgentMuxSpatialStateStore(file)
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = await registerTestBridge(controller, structuredClone(DEFAULT_CONFIG))
    const graph = { spaces: [], zones: [], tabs: [], regions: [], bindings: [], layouts: {}, tabLayouts: {},
      resources: { 'original-content': { draft: 'The original edit' } } }
    await writer.commit({ expectedRevision: 0, graph })
    const spatial = createRendererSpatialApi(bridge.api!.spatial), commits = vi.spyOn(spatial, 'commit')
    const workbench = new DesktopSpatialPersistence(spatial, error => { throw error })
    await workbench.read()
    bridge.invoke.mockClear()
    workbench.stage({ ...graph, resources: { ...graph.resources, 'local-content': { draft: 'First local edit' } } })
    await workbench.flush()
    expect(bridge.invoke.mock.calls.map(([channel]) => channel)).toEqual(['spatial:commit'])
    expect(commits).toHaveBeenCalledTimes(1)
    const saved = (await writer.read())!
    expect(saved.graph.resources['local-content']).toEqual({ draft: 'First local edit' })

    await writer.commit({ expectedRevision: saved.revision, graph: { ...saved.graph,
      resources: { ...saved.graph.resources, 'other-writer': { draft: 'Disjoint edit' } } } })
    bridge.invoke.mockClear()
    workbench.stage({ ...saved.graph, resources: { ...saved.graph.resources, 'local-content': { draft: 'Latest local edit' } } })
    await workbench.flush()
    expect(bridge.invoke.mock.calls.map(([channel]) => channel)).toEqual(['spatial:commit', 'spatial:read', 'spatial:commit'])
    expect(commits).toHaveBeenCalledTimes(3)
    await expect(commits.mock.results[1]!.value).rejects.toMatchObject({ code: 'SPATIAL_STATE_CONFLICT' })
    const reopened = new AgentMuxSpatialStateStore(file)
    expect((await reopened.read())?.graph.resources).toEqual({ 'original-content': { draft: 'The original edit' },
      'local-content': { draft: 'Latest local edit' }, 'other-writer': { draft: 'Disjoint edit' } })
  } finally {
    if (dispose) await dispose(); else await controller.dispose()
    await rm(file, { force: true }); await rm(file + '.previous', { force: true })
  }
})
