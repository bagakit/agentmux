import { settingsWorkbenchWindows, settingsWorkspaceFiles, prepareSettingsIpcDirectory } from './helpers/settings-ipc-fixture.js'
import { testWorkbenchUserState } from './helpers/workbench-user-state-fixture'
const { fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../test/fixture-values.mjs"))
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { testAppDocumentSources } from "./helpers/app-document-fixture"
import { localRuntimeConnector } from './helpers/local-runtime-connector.js'
import { isolateCoreFixtureEnvironment } from './helpers/isolate-core-environment.js'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest'
import { AgentMuxClient, AgentMuxError, AgentMuxMemoryAgentSessionStore, AgentProviderRegistry,
  LocalExecutionHost, DurableAgentMuxMessageQueue, defineAgentProvider, loadAgentSessions,
  type AgentMuxStoredAgentSession, type AgentMuxRunInputData, type AgentProviderSessionHistoryContext,
  type AgentProviderSessionHistoryPage } from '@agentmux/core'
import type { AgentMuxAgentSessionRegistry } from '../../../packages/core/src/agent-session-registry.js'
import type { CtxmuxAdapterRun, CtxmuxRunAdapter } from '../../../packages/core/src/ctxmux-run-adapter.js'
import { RuntimeController } from '../src/main/runtime-controller.js'
import { BROWSER_TOOLBAR_ITEM_ORDER } from '../src/shared/browser-toolbar.js'
import { CONFIG_CHANGED_CHANNEL, CONFIG_VERSION, type AppConfig, type AgentSessionControl, type SessionAgentLaunchResult } from '../src/shared/contracts.js'
import { unwrapSessionAgentLaunchResult } from '../src/shared/session-agent-launch-result.js'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { AgentMuxControlRequest, AgentMuxControlResult } from '@agentmux/core'
import type { ScratchTopics } from '../src/main/scratch-topics.js'

const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...values: unknown[]) => unknown>(),
  execute: undefined as ((request: AgentMuxControlRequest) => Promise<AgentMuxControlResult>) | undefined
}))
vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: true, on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  app: { on: vi.fn(), off: vi.fn(), once: vi.fn(), removeListener: vi.fn(), getPath: () => _hygiene_fixturePath("private-executor-reference-ipc"), getAppPath: () => new URL('../', import.meta.url).pathname, isPackaged: false },
  ipcMain: { handle: (channel: string, handler: (event: IpcMainInvokeEvent, ...values: unknown[]) => unknown) => ipc.handlers.set(channel, handler),
    removeHandler: (channel: string) => ipc.handlers.delete(channel), on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  globalShortcut: { register: () => true, unregister: vi.fn() }, clipboard: {}, dialog: {}, nativeImage: {}, shell: {}
}))
vi.mock('@agentmux/core', async importOriginal => ({ ...await importOriginal<typeof import('@agentmux/core')>(),
  AgentMuxControlServer: class {
    constructor(options: { execute: (request: AgentMuxControlRequest) => Promise<AgentMuxControlResult> }) { ipc.execute = options.execute }
    async start() {} async stop() {}
  }
}))
vi.mock('@agentmux/demand', () => ({ openDemandStore: () => ({}) }))
vi.mock('../src/main/browser-profile-manager.js', async () => ({ BrowserProfileManager: (await import('./helpers/settings-ipc-fixture.js')).SettingsBrowserProfiles }))
vi.mock('../../../packages/browser/src/browser-operation-journal.ts', () => ({ BROWSER_OPERATION_JOURNAL_FILE: 'private.json',
  BrowserOperationFileStore: class {}, BrowserOperationJournal: class { async ready() {} } }))
vi.mock('../../../packages/browser/src/browser-ref-ledger-store.ts', () => ({ BrowserRefLedgerStore: class {} }))
vi.mock('../src/main/browser-view-manager.js', async () => ({ BrowserViewManager: (await import('./helpers/settings-ipc-fixture.js')).SettingsBrowserViews }))
vi.mock('../src/main/agent-notifier.js', () => ({ createAgentNotifier: () => ({ dispose() {} }) }))
import { ConfigStore } from '../src/main/config-store.js'
vi.mock('../src/main/notes-storage-owner.js', async () => ({ NotesStorageOwner: (await import('./helpers/settings-ipc-fixture.js')).SettingsNotesStorage }))
import { registerIpc } from '../src/main/ipc.js'
import { ContinuousProgressLoopManager } from '@agentmux/host/continuous-progress-loop-manager'
import { ContinuousProgressLoopStore } from '@agentmux/host/continuous-progress-loop-store'

// Actual Runtime and Core admission, Store, input and Provider History execute. Only the
// kernel transport and native Provider I/O are synthetic; no OS Run, App or install starts.
type CoreHarness = { connected: boolean; registry: AgentMuxAgentSessionRegistry; kernel: CtxmuxRunAdapter }
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (cause: Error) => void
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed })
  return { promise, resolve, reject }
}

describe('Executor identity edits use retained Core facts and bounded launch admission', () => {
  let root: string, core: AgentMuxClient, runtime: RuntimeController, store: AgentMuxMemoryAgentSessionStore
  let config: AppConfig, retained: AgentMuxStoredAgentSession, kernel: CtxmuxRunAdapter
  let runs: Map<string, CtxmuxAdapterRun>, writes: Array<{ runId: string; data: AgentMuxRunInputData }>
  let nativeHistory: Mock<(context: AgentProviderSessionHistoryContext) => Promise<AgentProviderSessionHistoryPage>>
  let connect: MockInstance<AgentMuxClient['connect']>

  function record(id: string, executorId = 'kept', providerId = 'codex', hostId = 'local'): AgentMuxStoredAgentSession {
    return { kind: 'agent', agentSessionId: id, executorId, providerId, hostId, workspacePath: root,
      run: { runId: `run-${id}` }, retiredRuns: [], hookBindingId: `binding-${id}`, hookToken: `token-${id}`,
      nativeHandle: { kind: 'provider', providerId, sessionId: `native-${id}` }, createdAt: _reshape_fixtureEpoch(0, 0, 1), updatedAt: _reshape_fixtureEpoch(0, 0, 1) }
  }

  function run(id: string, state: CtxmuxAdapterRun['state'] = { type: 'running' }): CtxmuxAdapterRun {
    return { nativeService: null, runId: id, lifecycleOperationId: null, program: 'reference-fixture', args: [], workspacePath: root,
      pid: 24680, state, cols: 80, rows: 24, latestOutputBytes: 12, firstAvailableByte: 0, acceptedInputBytes: 0 }
  }

  function without(id: string): AppConfig {
    const next = structuredClone(config)
    delete next.executors[id]
    return next
  }

  function control(): AgentSessionControl {
    return { kind: 'agent', hostId: 'local', agentSessionId: retained.agentSessionId, run: { ...retained.run } }
  }

  async function assertHealthyPaths() {
    const before = (await loadAgentSessions(store)).find(entry => entry.agentSessionId === retained.agentSessionId)
    expect(before).toEqual(retained)
    const processBefore = { ...runs.get(retained.run.runId)! }
    expect((core as unknown as CoreHarness).connected).toBe(true)
    expect(kernel.isConnected()).toBe(true)
    const data = '  explicit healthy input\n'
    await expect(runtime.write(control(), data, 'user')).resolves.toBeUndefined()
    expect(writes.at(-1)).toEqual({ runId: retained.run.runId, data })
    const page = await runtime.sessionHistoryPage(control(), { cursor: 'opaque', limit: 5 }, config)
    expect(page).toEqual({ agentSessionId: retained.agentSessionId, sourceHostId: 'local',
      source: { providerId: retained.providerId, nativeSessionId: `native-${retained.agentSessionId}` },
      items: [{ id: 'native-item', kind: 'user-message', contentParts: [{ kind: 'text', text: '  exact history\n' }] }], nextCursor: null })
    expect(nativeHistory.mock.calls.at(-1)?.[0]).toMatchObject({ command: config.executors.kept!.command,
      args: config.executors.kept!.args, env: config.executors.kept!.env, cursor: 'opaque', limit: 5 })
    const processAfter = runs.get(retained.run.runId)!
    expect({ runId: processAfter.runId, pid: processAfter.pid, state: processAfter.state })
      .toEqual({ runId: processBefore.runId, pid: processBefore.pid, state: processBefore.state })
    expect((await loadAgentSessions(store)).find(entry => entry.agentSessionId === retained.agentSessionId)).toEqual(retained)
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'amux-executor-references-'))
    await prepareSettingsIpcDirectory(root)
    isolateCoreFixtureEnvironment(root)
    store = new AgentMuxMemoryAgentSessionStore()
    retained = record('retained')
    await store.compareAndSwap(null, retained)
    expect(await loadAgentSessions(store)).toEqual([retained])
    nativeHistory = vi.fn(async (context: AgentProviderSessionHistoryContext) => ({ source: context.source,
      items: [{ id: 'native-item', kind: 'user-message' as const,
        contentParts: [{ kind: 'text' as const, text: '  exact history\n' }] }], nextCursor: null }))
    const template = new AgentProviderRegistry().get('codex')
    const { providerFork: _nativeFork, nativeConversationInput: _nativeInput, asyncQuestionReply: _nativeQuestion, ...capabilities } = template.catalog.capabilities
    const provider = (id: string) => defineAgentProvider({
      catalog: { ...template.catalog, id, label: id, executable: id, expectedProcess: id,
        capabilities: { ...capabilities, providerResume: false, permission: 'observe' }, resumeStrategy: { kind: 'none' }, hookStrategy: { kind: 'none' }, readySignal: { kind: 'foreground-process', expectedProcess: id } },
      hook: { rules: [], eventNameSource: { kind: 'payload', payloadKey: 'hook_event_name' } },
      buildArgs: (prompt, args) => [...args, ...(prompt ? [prompt] : [])], readSessionHistoryPage: nativeHistory
    })
    const primary = provider('codex')
    core = new AgentMuxClient({ store, providers: [primary, provider('claude')] })
    const inner = core as unknown as CoreHarness
    inner.connected = true
    await inner.registry.load('local')
    kernel = inner.kernel
    runs = new Map([[retained.run.runId, run(retained.run.runId)]])
    writes = []
    connect = vi.spyOn(core, 'connect').mockResolvedValue(undefined)
    vi.spyOn(core, 'connectRuntime').mockResolvedValue(undefined)
    vi.spyOn(core as unknown as { probePreparedAgent: typeof core.probeAgent }, 'probePreparedAgent').mockResolvedValue({ providerId: primary.id, installed: true,
      executable: primary.executable, capabilities: primary.catalog.capabilities })
    vi.spyOn(kernel, 'isConnected').mockReturnValue(true)
    vi.spyOn(kernel, 'identity').mockReturnValue({ daemonInstanceId: 'private-reference', buildIdentity: 'fixture', protocolVersion: 18 })
    vi.spyOn(kernel, 'creationRuntimeIdentity').mockReturnValue({
      runtimeId: 'private-runtime', instanceId: 'private-reference', buildIdentity: 'fixture', protocolVersion: 18
    })
    vi.spyOn(kernel, 'list').mockImplementation(async () => [...runs.values()])
    vi.spyOn(kernel, 'status').mockImplementation(async id => {
      const value = runs.get(id)
      if (!value) throw new AgentMuxError('Private Run absent.', 'CTXMUX_run_not_found')
      return value
    })
    vi.spyOn(kernel, 'startPrepared').mockImplementation(async (input, operationKey) => {
      const value = { ...run(`created-${runs.size}`), lifecycleOperationId: operationKey,
        program: input.program, args: input.args, workspacePath: input.cwd }
      runs.set(value.runId, value)
      return value
    })
    vi.spyOn(kernel, 'input').mockImplementation(async (id, input) => {
      const value = runs.get(id)!
      writes.push({ runId: id, data: input.data })
      value.acceptedInputBytes = input.expectedByte + Buffer.byteLength(input.data)
      return { run: value, appliedByteRange: { startByte: input.expectedByte, endByte: value.acceptedInputBytes } }
    })
    vi.spyOn(kernel, 'openInput').mockImplementation(async id => {
      const value = runs.get(id)
      if (!value) throw new AgentMuxError('Private Run absent.', 'CTXMUX_run_not_found')
      return {
        run: Object.freeze(structuredClone(value)),
        waitWritable: async () => {},
        input: async data => {
          const startByte = value.acceptedInputBytes ?? 0
          writes.push({ runId: id, data })
          value.acceptedInputBytes = startByte + Buffer.byteLength(data)
          return { appliedByteRange: { startByte, endByte: value.acceptedInputBytes } }
        }
      }
    })
    vi.spyOn(kernel, 'prepareStop').mockImplementation(async (runId, operationKey) => {
      if (!operationKey) throw new Error('The private Core stop must carry its lifecycle operation identity.')
      return { daemonInstance: 'private-reference', operationKey, runId }
    })
    vi.spyOn(kernel, 'stop').mockImplementation(async operation => { runs.delete(operation.runId); return { disposition: 'graceful' } })
    runtime = new RuntimeController(store, localRuntimeConnector)
    runtime.commit({ hosts: [{ id: 'local', config: { id: 'local', kind: 'local', label: 'Private host' }, client: core,
      executionHost: new LocalExecutionHost({ runner: async () => { throw new Error('This proof must not execute native commands.') } }) }],
      removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
    const executor = { providerId: primary.id, label: 'Private', command: primary.executable,
      args: ['--private', 'literal value'], env: { PRIVATE: ' literal ' }, injectAgentMuxGuide: false }
    config = { version: CONFIG_VERSION, hosts: [{ id: 'local', kind: 'local', label: 'Private host' }],
      executors: { kept: structuredClone(executor), spare: { ...structuredClone(executor), label: 'Spare' } },
      workspaces: [{ id: 'private-workspace', hostId: 'local', name: 'Private', path: root, kind: 'folder' }],
      appearance: { terminalTheme: 'graphite' }, browser: { agentAutomation: false,
        toolbar: Object.fromEntries(BROWSER_TOOLBAR_ITEM_ORDER.map(item => [item, true])) as AppConfig['browser']['toolbar'] } }
    expect(Object.keys(config.executors)).toEqual(['kept', 'spare'])
  })

  afterEach(async () => {
    try {
      await runtime?.dispose()
      // The disposed client may have queued its final journal observation. Join its original queue before removing private storage.
      if (root) await new DurableAgentMuxMessageQueue(join(root, 'messages.ndjson')).readJournal()
    } finally {
      vi.restoreAllMocks(); vi.unstubAllEnvs()
      if (root) await rm(root, { recursive: true })
    }
  })

  it('retains a Session with an exited Run when rejecting template deletion, without any live/visible filter', async () => {
    runs.get(retained.run.runId)!.state = { type: 'exited', code: 0, signal: null }
    const subject = (await core.runtimeProjection()).subjects.find(value => value.kind === 'agent')
    expect(subject).toMatchObject({ kind: 'agent', agentSession: { agentSessionId: retained.agentSessionId }, run: { state: 'exited' } })
    expect(await loadAgentSessions(store)).toEqual([retained])
    const inventory = vi.spyOn(core, 'runtimeProjection')
    await expect(runtime.reserveExecutorConfigEdit(config, without('kept'))).rejects.toMatchObject({ code: 'SETTING_RESOURCE_IN_USE' })
    expect(inventory).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
    expect(await loadAgentSessions(store)).toEqual([retained])
    expect(Object.keys(config.executors)).toEqual(['kept', 'spare'])
  })

  it('uses disconnected retained Sessions from the authoritative Store, then leaves healthy input and History working', async () => {
    const disconnected = record('disconnected', 'spare', 'reference-fixture', 'not-connected')
    await store.compareAndSwap(null, disconnected)
    expect(await loadAgentSessions(store)).toEqual([retained, disconnected])
    await expect(runtime.reserveExecutorConfigEdit(config, without('spare'))).rejects.toMatchObject({ code: 'SETTING_RESOURCE_IN_USE' })
    expect(connect).not.toHaveBeenCalled()
    await assertHealthyPaths()
    expect(await loadAgentSessions(store)).toEqual([retained, disconnected])
  })

  it.each(['matching-first', 'conflicting-first'])('checks all same-ID Provider facts before restoring an orphan: %s', async order => {
    const matching = record('orphan-matching', 'orphan'), conflicting = record('orphan-conflicting', 'orphan', 'claude')
    for (const value of order === 'matching-first' ? [matching, conflicting] : [conflicting, matching]) {
      await store.compareAndSwap(null, value)
    }
    const before = await loadAgentSessions(store)
    expect(before).toHaveLength(3)
    const next = structuredClone(config)
    next.executors.orphan = structuredClone(config.executors.kept!)
    await expect(runtime.reserveExecutorConfigEdit(config, next)).rejects.toMatchObject({ code: 'SETTING_IDENTITY_IMMUTABLE' })
    expect(await loadAgentSessions(store)).toEqual(before)
    expect(connect).not.toHaveBeenCalled()
    await assertHealthyPaths()
  })

  it('permits explicit same-Provider orphan restoration and releases only that identity', async () => {
    const orphan = record('orphan', 'orphan')
    await store.compareAndSwap(null, orphan)
    const next = structuredClone(config)
    next.executors.orphan = structuredClone(config.executors.kept!)
    const release = await runtime.reserveExecutorConfigEdit(config, next)
    try {
      await expect(runtime.launchAgent({ executorId: 'orphan', hostId: 'local', workspacePath: root }, next))
        .rejects.toMatchObject({ code: 'SETTING_RESOURCE_IN_USE' })
      await assertHealthyPaths()
    } finally { release() }
    await expect(runtime.launchAgent({ executorId: 'orphan', hostId: 'local', workspacePath: root,
      agentSessionId: 'explicit-restored-launch' }, next)).resolves.toMatchObject({ created: { executorId: 'orphan', providerId: orphan.providerId } })
    expect((await loadAgentSessions(store)).map(value => value.agentSessionId)).toEqual(['retained', 'orphan', 'explicit-restored-launch'])
  })

  it.each(['storage unavailable', 'malformed'])('rejects %s reference unknowns while ordinary fields bypass reference loading entirely', async failure => {
    const read = vi.spyOn(store, 'loadMetadata')
    if (failure === 'storage unavailable') read.mockRejectedValueOnce(new Error('Private Store observation unavailable.'))
    else read.mockRejectedValueOnce(new AgentMuxError('Original saved Session descriptor is malformed.', 'AGENT_SESSION_STORE_INVALID'))
    await expect(runtime.reserveExecutorConfigEdit(config, without('spare'))).rejects.toMatchObject({ code: 'SETTING_RESOURCE_REFERENCES_UNKNOWN' })
    expect(read).toHaveBeenCalledOnce()
    read.mockClear()
    const next = structuredClone(config)
    next.copyPathsAsAbsolute = true
    next.executors.kept!.command = 'edited-command'
    next.executors.kept!.args = []
    next.executors.kept!.env = {}
    const release = await runtime.reserveExecutorConfigEdit(config, next)
    release()
    expect(read).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
    await assertHealthyPaths()
    expect(await loadAgentSessions(store)).toEqual([retained])
  })

  it('holds only new launches for a pending dangerous identity edit; same Executor input and History continue', async () => {
    const sources = await store.loadMetadata()
    const read = deferred<typeof sources>()
    vi.spyOn(store, 'loadMetadata').mockImplementationOnce(() => read.promise)
    const edit = runtime.reserveExecutorConfigEdit(config, without('kept'))
    const settled = edit.then(value => ({ value }), error => ({ error }))
    try {
      await expect(runtime.launchAgent({ executorId: 'kept', hostId: 'local', workspacePath: root }, config))
        .rejects.toMatchObject({ code: 'SETTING_RESOURCE_IN_USE' })
      expect(connect).not.toHaveBeenCalled()
      await assertHealthyPaths()
    } finally { read.resolve(sources); await settled }
    await expect(edit).rejects.toMatchObject({ code: 'SETTING_RESOURCE_IN_USE' })
    await assertHealthyPaths()
    await expect(runtime.launchAgent({ executorId: 'kept', hostId: 'local', workspacePath: root,
      agentSessionId: 'after-reference-check' }, config)).resolves.toMatchObject({ created: { agentSessionId: 'after-reference-check' } })
  })

  it('admits before the first launch await, prevents deletion while held, and releases on failure', async () => {
    const firstAwait = deferred<void>()
    connect.mockImplementationOnce(() => firstAwait.promise)
    const launch = runtime.launchAgent({ executorId: 'spare', hostId: 'local', workspacePath: root }, config)
    const settled = launch.then(value => ({ value }), error => ({ error }))
    // No await separates public launch admission from this competing delete request.
    const deletion = runtime.reserveExecutorConfigEdit(config, without('spare'))
    const deletionSettled = deletion.then(release => ({ release }), error => ({ error }))
    try {
      await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce())
      expect(kernel.startPrepared).not.toHaveBeenCalled()
      expect(await loadAgentSessions(store)).toEqual([retained])
      await expect(deletion).rejects.toMatchObject({ code: 'SETTING_RESOURCE_IN_USE' })
      await assertHealthyPaths()
    } finally {
      firstAwait.reject(new Error('Private launch transport failed.'))
      await settled
      const outcome = await deletionSettled
      if ('release' in outcome) outcome.release()
    }
    await expect(launch).rejects.toThrow('Private launch transport failed.')
    const release = await runtime.reserveExecutorConfigEdit(config, without('spare'))
    release()
    await assertHealthyPaths()
    expect(await loadAgentSessions(store)).toEqual([retained])
  })

  it('releases successful launch admission after Core persists its own frozen invocation', async () => {
    const result = await runtime.launchAgent({ executorId: 'spare', hostId: 'local', workspacePath: root,
      agentSessionId: 'created-spare' }, config)
    expect(result.created).toMatchObject({ agentSessionId: 'created-spare', executorId: 'spare' })
    const stored = await loadAgentSessions(store)
    expect(stored).toHaveLength(2)
    expect(stored.find(session => session.agentSessionId === 'created-spare')?.creation?.executorInvocationDigest).toMatch(/^[a-f0-9]{64}$/u)
    const releasePinned = await runtime.reserveExecutorConfigEdit(config, without('spare'))
    releasePinned()
    await assertHealthyPaths()
    // Public Runtime -> Core stop retires this private synthetic Session, not the healthy retained one.
    await runtime.stopSession({ kind: 'agent', hostId: 'local', agentSessionId: result.created.agentSessionId, run: result.created.run })
    expect(await loadAgentSessions(store)).toEqual([retained])
    const release = await runtime.reserveExecutorConfigEdit(config, without('spare'))
    release()
    await assertHealthyPaths()
    expect(runs.has(retained.run.runId)).toBe(true)
  })

  it('registered Main owner protects held launch and keeps its reservation until authoritative publication', async () => {
    const disk = new ConfigStore(join(root, 'config.json'))
    config.workspaces.push({ id: '__scratch__', hostId: 'local', name: 'Private Topics', path: join(root, 'topics'), kind: 'folder' })
    config = await disk.save(config)
    // The isolated durable file is already initialized; skip the unrelated default Topics bootstrap.
    vi.spyOn(disk, 'get').mockResolvedValue(config)
    const preparation = { hosts: [], removedHostIds: [], reservedHostIds: [], hostSignatures: new Map<string, string>() }
    vi.spyOn(runtime, 'prepare').mockResolvedValue(preparation)
    vi.spyOn(runtime, 'attach').mockReturnValue(() => {})
    const sender = Object.assign(new EventEmitter(), { id: 779, isDestroyed: () => false, send: vi.fn(),
      mainFrame: { framesInSubtree: [] } })
    const progressLoops = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(root, 'loops.json')),
      async () => 'unknown', undefined, async () => { throw new Error('No automatic loop is admitted in the Executor reference fixture') })
    ipc.handlers.clear()
    const dispose = await registerIpc({ workbenchWindows: settingsWorkbenchWindows({ webContents: sender } as unknown as BrowserWindow), workbenchUserState: testWorkbenchUserState(), appDocumentSources: testAppDocumentSources(sender), initialConfig: await disk.get(), window: { setBackgroundColor: vi.fn(), isDestroyed: () => false, webContents: sender } as unknown as BrowserWindow,
      configStore: disk, runtime, progressLoops, scratchTopics: { setNameAudit: vi.fn(), normalizeDirectoryIdentities: vi.fn(async () => {}) } as unknown as ScratchTopics,
      workspaceFiles: settingsWorkspaceFiles() })
    const invoke = async (channel: string, ...values: unknown[]) => {
      const handler = ipc.handlers.get(channel)
      expect(handler).toBeTypeOf('function')
      const result = await handler!({ senderFrame: Reflect.get(sender as object, 'mainFrame'), sender } as unknown as IpcMainInvokeEvent, ...values)
      return channel === 'sessions:launchAgent' ? unwrapSessionAgentLaunchResult(result as SessionAgentLaunchResult) : result
    }
    try {
      expect(ipc.handlers.has('sessions:launchAgent')).toBe(true)
      expect(ipc.handlers.has('config:get')).toBe(true)
      expect(ipc.execute).toBeTypeOf('function')
      const bytes = await readFile(disk.filePath, 'utf8')
      const firstAwait = deferred<void>()
      connect.mockImplementationOnce(() => firstAwait.promise)
      const launch = invoke('sessions:launchAgent', { executorId: 'spare', hostId: 'local', workspacePath: root })
      const settled = launch.then(value => ({ value }), error => ({ error }))
      try {
        // Registered launch admission precedes even the first Core connect await.
        await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce())
        await expect(ipc.execute!({ operation: 'settings.resource.remove', resource: 'executors', id: 'spare' }))
          .rejects.toMatchObject({ code: 'SETTING_RESOURCE_IN_USE' })
        expect(await readFile(disk.filePath, 'utf8')).toBe(bytes)
        expect(sender.send.mock.calls.filter(([channel]) => channel === CONFIG_CHANGED_CHANNEL)).toEqual([])
        await assertHealthyPaths()
      } finally { firstAwait.reject(new Error('Private held launch failed.')); await settled }
      await expect(launch).rejects.toThrow('Private held launch failed.')

      // Observe the actual release boundary without replacing the owner, Store or reservation.
      // A launch attempted in this callback must read the newly published Main config.
      const reserve = runtime.reserveExecutorConfigEdit.bind(runtime)
      const releasedWith: AppConfig[] = []
      const releaseLaunches: Promise<unknown>[] = []
      vi.spyOn(runtime, 'reserveExecutorConfigEdit').mockImplementation(async (...values) => {
        const release = await reserve(...values)
        return () => {
          release()
          const current = ipc.handlers.get('config:get')!({ senderFrame: Reflect.get(sender as object, 'mainFrame'), sender } as unknown as IpcMainInvokeEvent) as AppConfig
          releasedWith.push(current)
          releaseLaunches.push(invoke('sessions:launchAgent', { executorId: 'spare', hostId: 'local', workspacePath: root })
            .then(value => ({ value }), error => ({ error })))
        }
      })
      await expect(ipc.execute!({ operation: 'settings.resource.remove', resource: 'executors', id: 'spare' }))
        .resolves.toEqual({ operation: 'settings.resource.remove', resource: 'executors', id: 'spare', removed: true })
      expect(releasedWith).toHaveLength(1)
      expect(Object.keys(releasedWith[0]!.executors)).toEqual(['kept'])
      expect(await releaseLaunches[0]).toMatchObject({ error: { code: 'EXECUTOR_UNKNOWN', message: 'Missing Executor on the selected Host: spare' } })
      expect(sender.send.mock.calls.filter(([channel]) => channel === CONFIG_CHANGED_CHANNEL)).toEqual([[CONFIG_CHANGED_CHANNEL, releasedWith[0]]])
      const saved = JSON.parse(await readFile(disk.filePath, 'utf8')) as AppConfig
      expect(saved.executors).toEqual(releasedWith[0]!.executors)
      expect(await loadAgentSessions(store)).toEqual([retained])
      expect(kernel.startPrepared).not.toHaveBeenCalled()
      await assertHealthyPaths()
    } finally { await dispose(); await progressLoops.stop() }
  })
})
