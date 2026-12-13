import { seedStoredDemand } from '../../../../test/fixtures/stored-demand.mjs'
const { fixtureEpoch: _reshape_fixtureEpoch } = await vi.hoisted(async () => await import("../../../../test/fixture-values.mjs"))
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../../scripts/lib/fixture-values.mjs"))
import { testAppDocumentSources } from "./app-document-fixture"
import { testWorkbenchUserState } from './workbench-user-state-fixture'
import { composerDraftFields } from '../../src/shared/workbench-user-state'
import { injectedContextCore } from './injected-context-core'
import { startDirectGoal, retryDirectGoal, directGoalRequest } from '../../src/renderer/src/lib/goals-direct-pmo'
import { useLauncherState } from '../../src/renderer/src/lib/launcher-state'
import { goalPmoOperation } from '@agentmux/host/goal-pmo-origin'
// @vitest-environment happy-dom
import { localRuntimeConnector } from './local-runtime-connector.js'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, realpath, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, Profiler } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './client-ui-render'
import { afterEach, beforeEach, beforeAll, afterAll, expect, it, vi } from 'vitest'
import { AGENTMUX_AGENT_MESSAGING_GUIDANCE, AgentMuxClient, AgentMuxCreationAuthority, AgentMuxMemoryAgentSessionStore, AgentMuxSpatialStateStore, normalizeAgentSession, type AgentMuxStoredAgentSession } from '@agentmux/core'
import { composeAgentPrompt } from '@agentmux/core/agent-outbound-message'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { AgentMuxPreloadApi, AppConfig, SessionSnapshot } from '../../src/shared/contracts'
import { ConfigStore } from '../../src/main/config-store'
import { WorkbenchWindows } from '../../src/main/workbench-windows'
import { WorkbenchWindowStore } from '../../src/main/workbench-window-store'
import { AgentMuxApplicationAccessOwner } from '@agentmux/core'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false))
const repository = await vi.hoisted(async () => (await import('node:path')).resolve(import.meta.dirname, '../../../..'))
const bridge = vi.hoisted(() => ({  api: null as AgentMuxPreloadApi | null, invoke: vi.fn(),
  storagePath: '', listenerPackagePath: '', controlOptions: null as any,
  handlers: new Map<string, (...args: any[]) => any>(), renderer: new Map<string, Set<(...args: any[]) => any>>(),
  main: new Map<string, Set<(...args: any[]) => any>>(), sender: null as any,
  deliver: (channel: string, ...args: any[]) => {}, reply: (channel: string, ...args: any[]) => {} }))
vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: true, on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  contextBridge: { exposeInMainWorld: (name: string, api: AgentMuxPreloadApi) => { bridge.api = api; Object.assign(window, { [name]: api }) } },
  ipcRenderer: { invoke: bridge.invoke,
    on: (channel: string, fn: (...args: any[]) => any) => { const set = bridge.renderer.get(channel) ?? new Set(); set.add(fn); bridge.renderer.set(channel, set) },
    off: (channel: string, fn: (...args: any[]) => any) => bridge.renderer.get(channel)?.delete(fn),
    removeListener: (channel: string, fn: (...args: any[]) => any) => bridge.renderer.get(channel)?.delete(fn),
    send: (channel: string, ...args: any[]) => bridge.reply(channel, ...args) },
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => any) => bridge.handlers.set(channel, handler),
    removeHandler: (channel: string) => bridge.handlers.delete(channel),
    off: (channel: string, fn: (...args: any[]) => any) => bridge.main.get(channel)?.delete(fn),
    on: (channel: string, fn: (...args: any[]) => any) => { const set = bridge.main.get(channel) ?? new Set(); set.add(fn); bridge.main.set(channel, set) },
    removeListener: (channel: string, fn: (...args: any[]) => any) => bridge.main.get(channel)?.delete(fn) },
  globalShortcut: { register: vi.fn(() => true), unregister: vi.fn() },
  webFrame: { getZoomFactor: () => 1 }, app: { once: vi.fn(), on: vi.fn(), off: vi.fn(), getPath: () => bridge.storagePath, getAppPath: () => repository + '/apps/desktop', isPackaged: false },
  safeStorage: { isAsyncEncryptionAvailable: async () => false },
  clipboard: {}, dialog: {}, nativeImage: {}, shell: {}
}))
vi.mock('@agentmux/core', async importOriginal => {
  const actual = await importOriginal<typeof import('@agentmux/core')>()
  return { ...actual, AgentMuxControlServer: class extends actual.AgentMuxControlServer {
    constructor(options: ConstructorParameters<typeof actual.AgentMuxControlServer>[0]) { super(options); bridge.controlOptions = options }
  } }
})
import { openDemandStore } from '@agentmux/demand'
import { AgentMuxRpcService } from '../../../../packages/core/src/public-rpc-service'
import { connectAgentMuxRpc } from '../../../../packages/core/src/public-rpc-client'
import { AgentMuxControlServer as PublicServer } from '../../../../packages/core/src/public-rpc-server'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
// Resolve build inputs as Node file URLs even under the renderer's DOM environment.
const { browserSourceBuild } = require('../../../../packages/browser/scripts/source-build.mjs')
const { build } = browserSourceBuild(createRequire(require.resolve('vite'))('esbuild'))
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { parseAgentMuxCliInvocation } from '../../../../packages/core/src/agentmux-cli-commands'
import { issueAgentCapability, hashAgentCapability } from '../../../../packages/core/src/agent-capability'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core/control'
import { readFile } from 'node:fs/promises'
vi.mock('../../src/main/browser-profile-manager', () => ({ BrowserProfileManager: class { storage = { setConfirmationHandler() {} }; cookieFiles = { setFileOwner() {}, setConfirmationHandler() {} }; extensions = { setConfirmationHandler() {} }; listProfiles() { return [] }; async initialize() {} async cleanupApprovedTrash() {} async dispose() {} onChange() { return () => {} }; onEnvironmentApplicationChange() { return () => {} } } }))
vi.mock('../../../../packages/browser/src/browser-operation-journal.ts', () => ({ BROWSER_OPERATION_JOURNAL_FILE: 'private.json', BrowserOperationFileStore: class {}, BrowserOperationJournal: class { async ready() {} } }))
vi.mock('../../../../packages/browser/src/browser-ref-ledger-store.ts', () => ({ BrowserRefLedgerStore: class {} }))
vi.mock('../../src/main/browser-view-manager', () => ({ BrowserViewManager: class {
  setPresentationWindowOwner() {}
  resourceTargets() { return [] }
  async flushProfileActivity() {}
  async release() { throw new Error('Browser release is outside this Goal fixture') }
  dispose() {}
} }))
vi.mock('../../src/main/agent-notifier', () => ({ createAgentNotifier: () => ({ dispose() {} }) }))
// Install the actual mocked Electron bridge before transitive renderer consumers load api.
await vi.hoisted(async () => { await import('../../src/preload/index') })
import '../../src/preload/index'
import { RuntimeController } from '../../src/main/runtime-controller'
import { ScratchTopics } from '../../src/main/scratch-topics'
import { registerIpc } from '../../src/main/ipc'
import { DEFAULT_CONFIG } from '../../src/main/config-store'
import { ContinuousProgressLoopManager } from '@agentmux/host/continuous-progress-loop-manager'
import { createHostGoals } from '../../../host/src/goals.js'
import { useAppStore, prepareRendererUpdate } from '../../src/renderer/src/store'
import { api } from '../../src/renderer/src/lib/api'
import { GoalContinuationControl } from '../../src/renderer/src/components/GoalContinuationControl'
import { GlobalBoardSurface } from '../../src/renderer/src/components/GlobalBoardSurface'
import { MobileGoalActions } from '../../../mobile/src/goals/MobileGoalActions'
import { runDemandCli } from '../../../../packages/demand/src/cli'
import { GoalDetail } from '../../src/renderer/src/components/GoalDetail'
import { EMPTY_GOAL_ACKNOWLEDGEMENT } from '../../src/renderer/src/components/GoalAlignment'
import { AgentSessionComposer } from '../../src/renderer/src/components/AgentSessionComposer'
import { privateTracker } from './continuous-progress-tracker'
import { SESSION_EVENT_CHANNEL } from '../../src/shared/contracts'

// Actual Composer/Goal → preload → registered Main IPC → public Core service → Host
// Goal/input owner → original Core. Electron transport, startup
// Browser services and Native I/O/screen wait are isolated. No PTY, private renderer or user Run.
let cliRoot: string, sourceCli: string
beforeAll(async () => {
  cliRoot = await mkdtemp(join(tmpdir(), 'ag-goal-cli-')); sourceCli = join(cliRoot, 'agentmux.mjs')
  const proof = process.env.AGENTMUX_DAILY_GOAL_PROOF ?? process.env.AGENTMUX_GOAL_CONTENT_PROOF
  // The actual Source CLI keeps dynamic native dependencies at their owning Core package.
  await symlink(resolve(repository, 'packages/core/node_modules'), join(cliRoot, 'node_modules'))
  const listenerPackage = join(cliRoot, 'source-core'), worker = resolve(repository, 'packages/core/src/control-endpoint-listener-worker.ts')
  await mkdir(join(listenerPackage, 'dist'), { recursive: true }); bridge.listenerPackagePath = join(listenerPackage, 'package.json')
  await writeFile(bridge.listenerPackagePath, JSON.stringify({ name: '@agentmux/core', type: 'module' }))
  process.env.AGENTMUX_PRIVATE_LISTENER_ASSET = join(listenerPackage, 'dist/control-endpoint-listener-worker.js')
  await build({ entryPoints: [worker], outfile: join(listenerPackage, 'dist/control-endpoint-listener-worker.js'), bundle: true, platform: 'node', format: 'esm', logLevel: 'error' })
  if (proof) appendFileSync(proof, JSON.stringify({ file: relative(repository, worker), sha256: createHash('sha256').update(readFileSync(worker)).digest('hex'), consumer: 'actual-source-listener-worker' }) + '\n')
  const demandExports: Record<string, { import: string }> = require('../../../../packages/demand/package.json').exports
  const demandAliases = Object.fromEntries(Object.entries(demandExports).map(([name, entry]) =>
    ['@agentmux/demand' + name.slice(1), resolve(repository, 'packages/demand', entry.import.replace('./dist/src/', './src/').replace(/\.js$/u, '.ts'))]))
  await build({ entryPoints: [resolve(repository, 'packages/core/src/agentmux.ts')], outfile: sourceCli,
    alias: { ...demandAliases,
      '@scure/base': resolve(repository, 'node_modules/.pnpm/@scure+base@2.2.0/node_modules/@scure/base/index.js') },
    bundle: true, platform: 'node', format: 'esm', logLevel: 'error', banner: { js: "import { createRequire as bundleRequire } from 'node:module'; const require=bundleRequire(import.meta.url);" },
    plugins: [{ name: 'actual-daily-goal-cli-imports', setup(builder: { onLoad(filter: { filter: RegExp }, handler: (args: { path: string }) => { contents: string; loader: 'ts' } | null): void }) { builder.onLoad({ filter: /\.(ts|json)$/ }, args => {
      if (proof && (args.path.startsWith(resolve(repository, 'packages/core/src') + '/') || args.path.startsWith(resolve(repository, 'packages/demand/src') + '/'))) appendFileSync(proof, JSON.stringify({ file: relative(repository, args.path), sha256: createHash('sha256').update(readFileSync(args.path)).digest('hex'), consumer: 'actual-source-cli' }) + '\n')
      const mutant = process.env.AGENTMUX_DAILY_GOAL_MUTANT ? JSON.parse(process.env.AGENTMUX_DAILY_GOAL_MUTANT) : null
      if (mutant && relative(repository, args.path) === mutant.file) {
        const code = readFileSync(args.path, 'utf8')
        if (code.split(mutant.before).length !== 2) throw new Error('One exact Source CLI mutant anchor is required')
        const changed = code.replace(mutant.before, mutant.after)
        if (proof) appendFileSync(proof, JSON.stringify({ file: mutant.file, beforeSha256: createHash('sha256').update(code).digest('hex'), afterSha256: createHash('sha256').update(changed).digest('hex'), consumer: 'actual-source-cli-mutant' }) + '\n')
        return { contents: changed, loader: 'ts' }
      }
      return null
    }) } }] })
})
afterAll(async () => { delete process.env.AGENTMUX_PRIVATE_LISTENER_ASSET; await rm(cliRoot, { recursive: true, force: true }) })
const initial = useAppStore.getState()
let demands: ReturnType<typeof openDemandStore>
let directory: string, client: AgentMuxClient, runtime: RuntimeController, manager: ContinuousProgressLoopManager
let disposeIpc: (() => Promise<void>) | undefined, disposeStore: (() => void) | undefined
let workbenchWindows: WorkbenchWindows, applicationAccess: AgentMuxApplicationAccessOwner
let root: Root, container: HTMLDivElement, config: AppConfig, session: AgentMuxStoredAgentSession
let activityCapability: string
let writes: string[], cursor: number | null, requests: any[], observations: string[], now: number
let hostGoals: ReturnType<typeof createHostGoals>, hostService: AgentMuxRpcService
let snapshot: Extract<SessionSnapshot, { kind: 'agent' }>, ended: boolean
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  directory = await mkdtemp(join(await realpath(tmpdir()), 'ag-'))
  const scratchRoot = join(directory, '.agentmux', 'topics')
  await mkdir(scratchRoot, { recursive: true })
  bridge.storagePath = join(directory, 'chromium')
  vi.stubEnv('AGENTMUX_DESKTOP_USER_DATA', bridge.storagePath)
  await mkdir(join(bridge.storagePath, 'Local Storage', 'leveldb'), { recursive: true })
  await mkdir(join(directory, 'home'))
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', join(directory, 'r'))
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(directory, 'r', 'state')); vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(directory, 'messages.ndjson'))
  vi.stubEnv('AGENTMUX_SPATIAL_STATE_STORE', join(directory, 'r', 'state', 'spatial-state.json'))
  writes = []; requests = []; observations = []; cursor = 0; now = _reshape_fixtureEpoch(0, 0, 0); ended = false
  const store = new AgentMuxMemoryAgentSessionStore(), timestamp = Date.now()
  activityCapability = issueAgentCapability()
  session = { kind: 'agent', agentSessionId: 'progress-agent', hostId: 'local', providerId: 'codex', executorId: 'codex',
    workspacePath: scratchRoot, run: { runId: 'progress-run' }, retiredRuns: [], createdAt: timestamp, updatedAt: timestamp,
    hookBindingId: 'owned-binding', hookToken: 'owned-token', capabilityHash: hashAgentCapability(activityCapability), semanticStatus: { state: 'done', source: 'native-hook',
      observedAt: timestamp, stateEnteredAt: timestamp } }
  await store.compareAndSwap(null, session)
  const runtimeId = 'private-goal-runtime'
  client = new AgentMuxClient({ store, creationAuthority: new AgentMuxCreationAuthority({ stateDirectory: join(directory, 'creation-authority'), runtimeId }) })
  const inner = client as any
  inner.connected = true; await inner.registry.load('local')
  vi.spyOn(client, 'connect').mockResolvedValue()
  vi.spyOn(client, 'connectRuntime').mockResolvedValue()
  const projection = () => ({ runId: session.run.runId, lifecycleOperationId: null, program: _hygiene_fixturePath("private/generic-input"), args: [],
    workspacePath: scratchRoot, pid: 2345, state: ended ? { type: 'exited', code: 0, signal: null } : { type: 'running' },
    cols: 80, rows: 24, latestOutputBytes: 0, firstAvailableByte: 0, acceptedInputBytes: cursor })
  inner.kernel.isConnected = () => true
  inner.kernel.identity = () => ({ daemonInstanceId: 'progress-native-seam', protocolVersion: 18, buildIdentity: 'controlled-I/O' })
  inner.kernel.list = async () => [projection()]
  inner.kernel.status = async () => projection()
  inner.kernel.input = async (_run: string, input: any) => {
    expect(input.expectedByte).toBe(cursor); requests.push(structuredClone(input)); writes.push(input.data)
    cursor! += Buffer.byteLength(input.data)
    return { run: projection(), appliedByteRange: { startByte: input.expectedByte, endByte: cursor } }
  }
  vi.spyOn(inner.screenEvidence, 'wait').mockResolvedValue(0)
  runtime = new RuntimeController(store, localRuntimeConnector)
  runtime.commit({ hosts: [{ id: 'local', config: { id: 'local', label: 'Private local', kind: 'local' }, client, executionHost: { kind: 'local', dispose: vi.fn() } as never }],
    removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  vi.spyOn(runtime, 'prepare').mockResolvedValue({ hosts: [], removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  config = { ...structuredClone(DEFAULT_CONFIG), toolkit: { tools: [] }, workspaces: [{ id: '__scratch__', name: 'Owned topics', hostId: 'local', path: scratchRoot, kind: 'folder' }] }
  hostGoals = createHostGoals({ configurationPath: join(directory, 'original-config.json'), projects: async () => [], spatial: new AgentMuxSpatialStateStore(),
    runtime: () => ({ client: runtime.rpcClients().find(value => value.hostId === 'local')!.client, ownerIdentity: () => ({ ownerInstanceId: 'original-goal-owner', runtimeId }) }) as never,
    coreCall: (hostId, method, params, context) => { expect(hostId).toBe('local'); return hostService.call(method, params, context) } })
  demands = hostGoals.demands; manager = hostGoals.schedules
  hostService = new AgentMuxRpcService({ spatialState: new AgentMuxSpatialStateStore(), coreClients: () => runtime.rpcClients(), goalControl: hostGoals.execute, goalChanges: hostGoals.goalChanges,
    goalDelegations: hostGoals.goalDelegations, goalParticipation: hostGoals.participation, progress: hostGoals.progress, schedules: hostGoals.schedules, automaticInput: hostGoals.automaticInput })
  const originalCore = runtime.callOriginalCore.bind(runtime)
  vi.spyOn(runtime, 'callOriginalCore').mockImplementation((hostId, method, params, context) => {
    if (method === 'runtime.owner.identity') return Promise.resolve({ owner: { ownerInstanceId: 'original-goal-owner', runtimeId } }) as never
    if (method.startsWith('goal.') || method.startsWith('schedule.') || method.startsWith('agent.progress.') || method.startsWith('agent.automation.')) return hostService.call(method, params, context)
    return originalCore(hostId, method, params, context)
  })
  await seedStoredDemand(demands, { id: 'goal', title: 'Original useful work', description: 'Complete the original useful result.', sessionIds: [session.agentSessionId], assigneeSessionIds: [session.agentSessionId], supervisorSessionId: session.agentSessionId, status: 'todo' })
  await demands.update('goal', { alignment: { summary: 'Useful result', criteria: [{ id: 'real', text: 'Original output exists' }], openQuestions: [] } })
  await demands.confirmAlignment('goal', 1)
  const frame = { framesInSubtree: [] } as { url?: string; framesInSubtree: never[] }
  bridge.sender = Object.assign(new EventEmitter(), { id: 7891, isDestroyed: () => false, mainFrame: frame,
    getURL: () => frame.url, getOSProcessId: () => process.pid, isLoadingMainFrame: () => false, getZoomFactor: () => 1,
    send: (channel: string, ...args: any[]) => bridge.deliver(channel, ...args), session: { flushStorageData: vi.fn(), getStoragePath: () => bridge.storagePath } })
  bridge.deliver = (channel, ...args) => { for (const fn of bridge.renderer.get(channel) ?? []) fn({}, ...args) }
  bridge.reply = (channel, ...args) => {
    for (const fn of bridge.main.get(channel) ?? []) fn({ senderFrame: Reflect.get(bridge.sender as object, 'mainFrame'), sender: bridge.sender }, ...structuredClone(args))
  }
  const fixtureConfigStore = new ConfigStore(join(directory, 'original-config.json'))
  config = await fixtureConfigStore.save(config)
  const mainWindow = Object.assign(new EventEmitter(), { id: 71, setBackgroundColor: vi.fn(), webContents: bridge.sender, isDestroyed: () => false }) as unknown as BrowserWindow
  workbenchWindows = new WorkbenchWindows(mainWindow, new WorkbenchWindowStore(join(directory, 'windows.json')), () => [])
  applicationAccess = new AgentMuxApplicationAccessOwner({ path: join(directory, 'application-access.sqlite'), resolveHost: async () => { throw new Error('Application access is outside this Goal fixture') } })
  disposeIpc = await registerIpc({ workbenchUserState: testWorkbenchUserState(), appDocumentSources: testAppDocumentSources((mainWindow).webContents), initialConfig: config, window: mainWindow, workbenchWindows, applicationAccess,
    runtime, configStore: { get: async () => config, validate: (next: AppConfig) => fixtureConfigStore.validate(next), save: async (next: AppConfig) => { config = await fixtureConfigStore.save(next); return config } } as unknown as ConfigStore,
    scratchTopics: new ScratchTopics() })
  bridge.invoke.mockImplementation(async (channel: string, ...values: unknown[]) => {
    const handler = bridge.handlers.get(channel); expect(handler).toBeTypeOf('function')
    return handler!({ sender: bridge.sender, senderFrame: bridge.sender.mainFrame } as IpcMainInvokeEvent, ...values)
  })
  window.localStorage.clear()
  // This Renderer outlives each private database. Reusing a confirmed draft
  // map would send a row patch to a new database with no original section.
  const drafts = Object.fromEntries(composerDraftFields.map(field => [field, {}]))
  useAppStore.setState({ ...initial, loading: true, restoredWorkbench: null, tabs: {}, layouts: {}, sessions: [],
    config: null, ...drafts, agentSteerQueues: {}, agentSteerInFlight: {} }, true)
  const before = await runtime.snapshot(config); expect(before.sessions, JSON.stringify(before.runtimeEndpointWarnings)).toHaveLength(1)
  disposeStore = await useAppStore.getState().initialize()
  snapshot = useAppStore.getState().sessions.find(s => s.id === session.agentSessionId) as typeof snapshot
  expect(snapshot).toMatchObject({ kind: 'agent', processState: 'running', control: { run: session.run } })
  expect(useAppStore.getState().loading).toBe(false)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  await act(async () => root.render(<AgentSessionComposer sessionId={session.agentSessionId} />))
})
afterEach(async ({ onTestFinished }) => {
  try {
    await act(async () => root?.unmount())
    await prepareRendererUpdate()
    window.dispatchEvent(new Event('pagehide'))
    await api.ui.requestStorageFlush()
  } catch (error) {
    // Throwing here would also skip the private database fixture's afterEach.
    onTestFinished(() => { throw error })
  }
  container?.remove()
  disposeStore?.(); disposeStore = undefined
  useAppStore.setState(initial, true)
  const cleanup = await Promise.allSettled([hostGoals?.dispose(), hostService?.dispose(), disposeIpc?.(), runtime?.dispose()])
  disposeIpc = undefined
  workbenchWindows?.dispose(); await applicationAccess?.dispose()
  bridge.main.clear(); bridge.renderer.clear(); bridge.handlers.clear(); bridge.invoke.mockReset()
  vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
  expect(cleanup.filter(r => r.status === 'rejected'), cleanup.flatMap(r => r.status === 'rejected' ? [String(r.reason)] : []).join('\n')).toEqual([])
})

const request = (operationId = 'original-start') => ({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: operationId, operation: 'demand.start' as const, demandId: 'goal', sessionId: session.agentSessionId, continuation: { intervalMs: 60_000, alignmentRevision: 1 } })

export { bridge, hostGoals, hostService, demands, directory, client, runtime, manager, root, container, config, session, writes, requests, snapshot, sourceCli, request }
