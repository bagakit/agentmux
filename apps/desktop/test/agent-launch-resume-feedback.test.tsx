import { testWorkbenchUserState } from './helpers/workbench-user-state-fixture'
import { testAppDocumentSources } from "./helpers/app-document-fixture"
import { currentNotificationRows, notificationEventRows, notificationTrigger, toggleNotificationCenter, toggleNotificationDetails, selectNotificationView, expandNotificationGroups, markShownNotificationsRead } from './helpers/notification-center'
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { localRuntimeConnector } from './helpers/local-runtime-connector.js'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { act } from 'react'
import { type Root } from 'react-dom/client'
import '../src/preload/index'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentMuxClient, AgentMuxError, AgentMuxMemoryAgentSessionStore, AgentProviderRegistry, defineAgentProvider } from '@agentmux/core'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { AgentMuxPreloadApi, AppConfig, SessionRecoveryResult } from '../src/shared/contracts'
import type { ConfigStore } from '../src/main/config-store'
import type { WorkspaceFiles } from '../src/main/workspace-files'
import { AgentHookServer } from '../../../packages/core/src/hook-server'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false))
const bridge = vi.hoisted(() => ({ directory: '', api: null as AgentMuxPreloadApi | null,
  invoke: vi.fn(), handlers: new Map<string, (...args: unknown[]) => unknown>() }))
// Electron transport and unrelated startup services are isolated. The target's Renderer, Store,
// preload, registered IPC, RuntimeController and public Core submission all execute below.
vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: true, on: vi.fn(), off: vi.fn() },
  contextBridge: { exposeInMainWorld: (name: string, api: AgentMuxPreloadApi) => {
    bridge.api = api; Object.assign(window, { [name]: api })
  } },
  ipcRenderer: { invoke: bridge.invoke, on: vi.fn(), off: vi.fn(), removeListener: vi.fn(), send: vi.fn() },
  webFrame: { getZoomFactor: () => 1 }, app: { getPath: () => bridge.directory || _hygiene_fixturePath('isolated-launch'), getAppPath: () => resolve('apps/desktop') },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => bridge.handlers.set(channel, handler),
    removeHandler: (channel: string) => bridge.handlers.delete(channel), on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  safeStorage: { isAsyncEncryptionAvailable: async () => false }, clipboard: {}, dialog: {}, nativeImage: {}, shell: {}
}))
vi.mock('@agentmux/core', async importOriginal => ({ ...await importOriginal<typeof import('@agentmux/core')>(),
  AgentMuxControlServer: class { async start() {} async stop() {} }
}))
vi.mock('@agentmux/connectors', async actual => ({ ...await actual<typeof import('@agentmux/connectors')>(), createConnectionServices: async () => ({ connections: {}, secrets: {}, close() {} }) }))
vi.mock('@agentmux/core/notebook-store', async importOriginal => {
  const actual = await importOriginal<typeof import('@agentmux/core/notebook-store')>()
  return { ...actual, AgentMuxNotesStorage: class extends actual.AgentMuxNotesStorage {
    constructor() { super(join(dir, 'notes-location.json'), join(dir, 'notes')) }
  } }
})
vi.mock('@agentmux/demand', () => ({ openDemandStore: () => ({ list: async () => [], subscribe: () => () => {} }) }))
vi.mock('../src/main/browser-profile-manager', () => ({ BrowserProfileManager: class { async initialize() {} async dispose() {} } }))
vi.mock('../../../packages/browser/src/browser-operation-journal.ts', () => ({ BROWSER_OPERATION_JOURNAL_FILE: 'private.json',
  BrowserOperationFileStore: class {}, BrowserOperationJournal: class { async ready() {} } }))
vi.mock('../../../packages/browser/src/browser-ref-ledger-store.ts', () => ({ BrowserRefLedgerStore: class {} }))
vi.mock('../src/main/browser-view-manager', () => ({ BrowserViewManager: class { dispose() {} } }))
vi.mock('../src/main/agent-notifier', () => ({ createAgentNotifier: () => ({ dispose() {} }) }))
import { RuntimeController } from '../src/main/runtime-controller'
import { ScratchTopics } from '../src/main/scratch-topics'
import { registerIpc } from '../src/main/ipc'
import { NOTES_WORKSPACE_ID, NOTES_WORKSPACE_NAME } from '@agentmux/host/notes-library'
import { DEFAULT_CONFIG } from '../src/main/config-store'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { executorDetectionKey, useAppStore, type NotificationEvent } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { SessionPane } from '../src/renderer/src/components/SessionPane'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { GlobalSystemNotices } from '../src/renderer/src/components/GlobalSystemNotices'
import { App } from '../src/renderer/src/App'
import { createWorkbenchTab, initialWorkbenchRegionId } from '../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout } from '@agentmux/layout'

// Target: actual lifecycle failure crosses Core / Main / registered invoke / Store into mounted
// Launcher and Session feedback. Native PTY is already proven by T-001's private receipt.
// Real creation, durable claim, Scratch preparation, projection, registered IPC, preload,
// Store and mounted Pane execute. Native kernel/paint are isolated, not claimed as PTY proof.
vi.mock('../src/renderer/src/components/TerminalView', async () => {
  const { TerminalServiceNotices } = await import('../src/renderer/src/components/TerminalServiceNotices')
  return { TerminalView: ({ resumeFeedback }: Pick<Parameters<typeof TerminalServiceNotices>[0], 'resumeFeedback'>) => <div data-live-terminal>
    <TerminalServiceNotices scope="fixture-terminal" reveal={null} replayGeometry={null} viewportSync={null} continuation={null}
      {...(resumeFeedback ? { resumeFeedback } : {})} />
  </div> }
})
const initial = useAppStore.getState()
let dir: string, core: AgentMuxClient, runtime: RuntimeController, topics: ScratchTopics
let config: AppConfig, disposeIpc: (() => Promise<void>) | undefined, disposeStore: (() => void) | undefined, root: Root, container: HTMLDivElement
let starts: any[], runs: Map<string, any>, writes: string[], topicId: string, destroyed: boolean
let kernel: any
const failures: unknown[] = []
const launcherId = 'projection-launcher', regionId = initialWorkbenchRegionId(launcherId)

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  dir = await mkdtemp(join(tmpdir(), 'amx-launch-projection-'))
  bridge.directory = dir
  await mkdir(join(dir, 'home'), { mode: 0o700 })
  vi.stubEnv('CODEX_HOME', join(dir, 'home'))
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', join(dir, 'runtime'))
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(dir, 'state'))
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(dir, 'messages.ndjson'))
  starts = []; runs = new Map(); writes = []; destroyed = false
  const template = new AgentProviderRegistry().get('codex')
  const { providerFork: _nativeFork, ...capabilities } = template.catalog.capabilities
  const provider = defineAgentProvider({
    catalog: { ...template.catalog, capabilities, id: 'projection-fixture', label: 'Projection fixture',
      executable: 'projection-fixture', expectedProcess: 'projection-fixture', hookStrategy: { kind: 'none' },
      readySignal: { kind: 'foreground-process', expectedProcess: 'projection-fixture' } },
    hook: { rules: [], eventNameSource: { kind: 'payload', payloadKey: 'hook_event_name' } },
    buildArgs: (prompt, args) => [...args, prompt],
    buildResumeArgs: (id, _path, prompt, args) => [...args, id, ...(prompt ? [prompt] : [])]
  })
  const durable = new AgentMuxMemoryAgentSessionStore()
  core = new AgentMuxClient({ store: durable, providers: [provider] })
  const inner = core as any
  // Use the actual listener on an OS-assigned private port; parallel private proofs may hash to
  // the same fixed Hook port despite using different isolated Runtime directories.
  inner.hookServer = new AgentHookServer((event, signal) => inner.acceptHookEvent(event, signal), 0)
  inner.connected = true
  await inner.registry.load('local')
  vi.spyOn(core as unknown as { probePreparedAgent: typeof core.probeAgent }, 'probePreparedAgent').mockResolvedValue({ providerId: provider.id, installed: true,
    executable: provider.executable, capabilities: provider.catalog.capabilities })
  kernel = inner.kernel
  kernel.isConnected = () => true
  kernel.identity = () => ({ daemonInstanceId: 'private-projection', buildIdentity: 'fixture', protocolVersion: 18 })
  kernel.start = async (input: any) => {
    starts.push(input)
    const run = { runId: `projection-run-${starts.length}`, lifecycleOperationId: input.operationKey,
      program: input.program, args: input.args, workspacePath: input.cwd, pid: 12345,
      state: { type: 'running' }, cols: 80, rows: 24, latestOutputBytes: 0, nativeService: null,
      firstAvailableByte: 0, acceptedInputBytes: 0 }
    runs.set(run.runId, run); return run
  }
  kernel.list = async () => [...runs.values()]
  kernel.status = async (id: string) => { const run = runs.get(id); if (!run) throw new Error('Private Run absent'); return run }
  kernel.input = async (id: string, input: any) => {
    const run = runs.get(id); writes.push(input.data)
    run.acceptedInputBytes = input.expectedByte + Buffer.byteLength(input.data)
    return { run, appliedByteRange: { startByte: input.expectedByte, endByte: run.acceptedInputBytes } }
  }
  kernel.prepareStop = async (runId: string) => ({ daemonInstance: 'private-projection', operationKey: `stop-${runId}`, runId })
  kernel.stop = async (op: any) => { runs.delete(op.runId) }
  topics = new ScratchTopics()
  const workspace = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', path: dir, kind: 'folder' as const }
  config = { ...structuredClone(DEFAULT_CONFIG), executors: { fixture: { label: 'Fixture', providerId: provider.id,
    command: provider.executable, args: [], env: { CODEX_HOME: join(dir, 'home') }, injectAgentMuxGuide: false } }, workspaces: [workspace, { id: NOTES_WORKSPACE_ID, name: NOTES_WORKSPACE_NAME, hostId: 'local',
      path: join(dir, 'notes'), kind: 'folder' }] }
  topicId = (await topics.ensureMote(workspace, 'launcher:projection')).id
  runtime = new RuntimeController(durable, localRuntimeConnector, topics)
  runtime.commit({ hosts: [{ id: 'local', config: config.hosts.find(host => host.id === 'local')!, client: core, executionHost: { kind: 'local', dispose: vi.fn() } as never }],
    removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  vi.spyOn(runtime, 'prepare').mockResolvedValue({ hosts: [], removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  const sender = Object.assign(new EventEmitter(), { id: 9981, isDestroyed: () => destroyed, send: vi.fn(),
    session: { flushStorageData: vi.fn() } })
  disposeIpc = await registerIpc({ workbenchUserState: testWorkbenchUserState(), appDocumentSources: testAppDocumentSources(sender), initialConfig: config, window: { isDestroyed: () => destroyed, setBackgroundColor: vi.fn(), webContents: sender } as unknown as BrowserWindow, runtime,
    configStore: { validate: (next: AppConfig) => next, save: async (next: AppConfig) => (config = next), get: async () => config } as unknown as ConfigStore,
    progressLoops: { subscribe: () => () => {}, pauseTarget: async () => {} } as never,
    scratchTopics: topics, workspaceFiles: { dispose: async () => {}, read: vi.fn(), listFiles: vi.fn(), observe: async () => () => {} } as unknown as WorkspaceFiles })
  bridge.invoke.mockImplementation(async (channel: string, ...values: unknown[]) => {
    const handler = bridge.handlers.get(channel); expect(handler).toBeTypeOf('function')
    return handler!({ senderFrame: Reflect.get(sender as object, 'mainFrame'), sender } as unknown as IpcMainInvokeEvent, ...values)
  })
  // Finish the private Notes bootstrap before deleting its state in teardown.
  await api.notesStorage.inspect()
  disposeStore = await useAppStore.getState().initialize()
  const tab = createWorkbenchTab(launcherId, { regionId, kind: 'launcher', workspaceId: workspace.id }, topicId)
  useAppStore.setState({ ...initial, config, activeWorkspaceId: workspace.id, tabs: { [launcherId]: tab },
    layouts: { [workspace.id]: createWorkspaceLayout('projection-group', [launcherId]) },
    sessions: [], timelines: {}, pendingAgentLaunches: {}, agentComposerDrafts: {}, agentSteerQueues: {},
    error: null, lastError: null, errorNoticeContext: null, errorDismissed: false, notificationEvents: [], noticeReadReceipts: {}, dirtyDocuments: { sibling: true }, documents: { sibling: { content: 'unsaved sibling' } } as never }, true)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  try {
    await act(async () => root?.unmount()); container?.remove()
    disposeStore?.(); disposeStore = undefined
    const results = await Promise.allSettled([disposeIpc?.(), runtime?.dispose()])
    for (const result of results) if (result.status === 'rejected') failures.push(result.reason)
    expect(failures).toEqual([])
  } finally {
    disposeIpc = undefined
    useAppStore.setState(initial, true); bridge.invoke.mockReset(); vi.restoreAllMocks(); vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
  }
})
function lifecycleNotice(owner: { regionId: string } | { subject: import('../src/shared/contracts').AgentSessionControl }) {
  return useAppStore.getState().notificationEvents.find(record => {
    const failure = record.context?.lifecycle
    return failure?.step === 'launch' ? 'regionId' in owner && failure.regionId === owner.regionId
      : failure?.step === 'resume' && 'subject' in owner && failure.subject.hostId === owner.subject.hostId &&
        failure.subject.agentSessionId === owner.subject.agentSessionId && failure.subject.run.runId === owner.subject.run.runId
  })
}
function expectCurrent(record: NotificationEvent) {
  expect(useAppStore.getState().notificationEvents).toContain(record)
  if (notificationTrigger(container).getAttribute('aria-expanded') === 'true')
    expect(currentNotificationRows(container).some(row => row.dataset.noticeId === record.id)).toBe(true)
  else expect(currentNotificationRows(container)).toHaveLength(0)
}

async function launch() {
  await act(async () => useAppStore.getState().launchAgent('fixture', '', 'projection-group', { tabId: launcherId, regionId }))
  const surface = useAppStore.getState().tabs[launcherId]!.regions[regionId]!
  expect(surface).toMatchObject({ kind: 'agent', phase: 'attached' })
  if (surface.kind !== 'agent') throw new Error('Actual Agent Region missing')
  return surface.sessionId
}
async function pane(id: string) {
  await act(async () => root.render(<><SessionPane sessionId={id} surfaceKind="agent" interactiveResize visible
    linkOrigin={{ workspaceId: SCRATCH_WORKSPACE_ID, tabGroupId: 'projection-group', tabId: launcherId, regionId }} /><GlobalSystemNotices /></>))
}
async function launchDirect(id = 'direct-created') {
  return runtime.launchAgent({ executorId: 'fixture', hostId: 'local', workspacePath: dir,
    scratchTopicId: topicId, agentSessionId: id }, config)
}


async function click(label: string, parent: ParentNode = container) {
  const matches = [...parent.querySelectorAll('button')].filter(item => item.textContent?.trim() === label)
  expect(matches, `actual button ${label}`).toHaveLength(1)
  await act(async () => matches[0]!.click())
}
async function collapseFailure(parent: ParentNode = container) {
  const button = parent.querySelector<HTMLButtonElement>('.service-disclosure > .service-disclosure__close, .service-disclosure__heading .service-disclosure__close')
  expect(button).not.toBeNull()
  await act(async () => button!.click())
  expect(parent.querySelector('.service-disclosure')?.getAttribute('data-unread')).toBe('false')
}
async function viewFailure(parent: ParentNode = container) {
  const button = parent.querySelector<HTMLButtonElement>('.service-disclosure__trigger')
  expect(button).not.toBeNull()
  await act(async () => button!.click())
  expect(parent.querySelector('.service-disclosure__details')?.getAttribute('popover')).toBe('hint')
}
async function launcher() {
  const capability = await core.probeAgent('projection-fixture')
  useAppStore.setState({ executorDetections: { [executorDetectionKey('local', 'fixture')]: { state: 'ready',
    input: { executorId: 'fixture', providerId: config.executors.fixture!.providerId, command: config.executors.fixture!.command,
      host: config.hosts.find(host => host.id === 'local')! },
    result: { ...capability, executorId: 'fixture' } as never } } })
  await act(async () => root.render(<><NewTabSurface tabGroupId="projection-group" tabId={launcherId} regionId={regionId} visible={false} />
    <GlobalSystemNotices /></>))
}
function failureWindow(parent: ParentNode = container) {
  const windows = parent.querySelectorAll('.agent-launch-notice .service-window, .session-status-float .service-window')
  expect(windows).toHaveLength(1)
  expect(windows[0]!.getAttribute('role')).toBe('status')
  expect(windows[0]!.getAttribute('aria-live')).toBe('polite')
  return windows[0]!
}

it.each([
  ['CTXMUX_persistence', 'ctxmux durable state rejected a mutation: WAL budget failure'],
  ['CTXMUX_io', 'The state volume could not accept a write']
])('actual creation %s reaches the launcher with step, unknown availability and a real retry', async (code, message) => {
  const sibling = await launchDirect('healthy-sibling')
  useAppStore.setState({ sessions: [sibling.session!] })
  useAppStore.getState().setAgentComposerDraft(regionId, 'original draft')
  useAppStore.getState().setLauncherNameDraft(regionId, 'agentName', 'Kept Agent')
  const before = useAppStore.getState(), originalStart = kernel.start
  kernel.start = async () => { throw new AgentMuxError(message, code, undefined, { disposition: 'not_applied', confirmedInputBytes: 0 }) }
  // Emulate Electron's documented invoke transport loss; raw text survives, code does not.
  const invoke = bridge.invoke.getMockImplementation()!
  bridge.invoke.mockImplementation(async (channel, ...args) => {
    try { return await invoke(channel, ...args) }
    catch (error) { throw new Error(`Error invoking remote method '${channel}': AgentMuxError: ${(error as Error).message}`) }
  })
  await launcher()
  const stop = vi.spyOn(core, 'stopAgent')
  await click('Launch')
  await vi.waitFor(() => expect(container.querySelector('.launch-surface .agent-launch-notice')).not.toBeNull())
  const notice = failureWindow(container.querySelector('.launch-surface')!)
  expect(notice.querySelector('.service-window__step')?.textContent).toBe('Starting this Agent did not complete')
  expect(notice.querySelector('.service-window__mode')?.textContent).toContain(message)
  expect(notice.querySelector('.service-window__mode')?.textContent).toContain('availability is not confirmed')
  expect(notice.querySelector('.service-window__restore')?.textContent).toContain('retry Start agent')
  expect(container.querySelector('.new-tab-error')).toBeNull()
  expect(lifecycleNotice({ regionId })?.message).toBe(message)
  expect(useAppStore.getState().tabs[launcherId]!.regions[regionId]?.kind).toBe('launcher')
  expect(useAppStore.getState().layouts).toEqual(before.layouts)
  expect(useAppStore.getState().agentComposerDrafts[regionId]).toBe('original draft')
  expect(useAppStore.getState().launcherNameDrafts[regionId]?.agentName).toBe('Kept Agent')
  expect(useAppStore.getState().sessions).toEqual([sibling.session])
  await api.sessions.write(sibling.session!.control, 'healthy input', 'user')
  expect(writes).toEqual(['healthy input']); expect(stop).not.toHaveBeenCalled()
  await collapseFailure(container.querySelector('.agent-launch-notice')!)
  expect(container.querySelector('.launch-surface .service-disclosure__summary')).toBeNull()
  const reported = lifecycleNotice({ regionId })!
  expectCurrent(reported)
  await toggleNotificationCenter(container, 'open')
  await toggleNotificationDetails(currentNotificationRows(container).find(row => row.dataset.noticeId === reported.id)!)
  expect(currentNotificationRows(container).find(row => row.dataset.noticeId === reported.id)?.textContent).toContain(message)
  const receipts = useAppStore.getState().noticeReadReceipts
  await act(async () => useAppStore.getState().reportError(new Error(message), lifecycleNotice({ regionId })!.context!))
  expect(useAppStore.getState().noticeReadReceipts).toEqual(receipts)
  await viewFailure(container.querySelector('.agent-launch-notice')!)
  expect(failureWindow(container.querySelector('.launch-surface')!).textContent).toContain(message)
  // The draft edited after failure, rather than a captured old prompt, is the retry payload.
  await act(async () => useAppStore.getState().setAgentComposerDraft(regionId, 'latest draft'))
  kernel.start = originalStart
  await click('Retry Start agent', container.querySelector('.agent-launch-notice')!)
  await act(async () => { await vi.waitFor(() => expect(lifecycleNotice({ regionId })).toBeUndefined()) })
  expect(starts).toHaveLength(2)
  expect(starts[1].args).toContain('latest draft')
  expect(useAppStore.getState().tabs[launcherId]!.regions[regionId]).toMatchObject({ kind: 'agent', phase: 'attached' })
  expect(currentNotificationRows(container).some(row => row.dataset.noticeId === reported.id)).toBe(false)
  expect(stop).not.toHaveBeenCalled()
})

it('retry start keeps the current cause until it succeeds, and a foreign launcher does not consume it', async () => {
  const originalStart = kernel.start
  kernel.start = async () => { throw new AgentMuxError('private failure', 'CTXMUX_persistence', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 }) }
  await launcher(); await click('Launch')
  await vi.waitFor(() => expect(container.querySelector('.launch-surface .agent-launch-notice')).not.toBeNull())
  let resolve!: (value: unknown) => void
  kernel.start = (input: unknown) => new Promise(yes => { resolve = async () => yes(await originalStart(input)) })
  await click('Retry Start agent', container.querySelector('.agent-launch-notice')!)
  expect(lifecycleNotice({ regionId })?.message).toBe('private failure')
  expect(failureWindow(container.querySelector('.launch-surface')!).textContent).toContain('private failure')
  expect([...container.querySelectorAll<HTMLButtonElement>('.agent-launch-notice button')].find(button => button.textContent === 'Retry Start agent')!.disabled).toBe(true)
  await act(async () => root.render(<NewTabSurface tabGroupId="projection-group" tabId="foreign" regionId="foreign-region" visible={false} />))
  expect(container.querySelector('.agent-launch-notice')).toBeNull()
  await act(async () => resolve(undefined))
  expect(lifecycleNotice({ regionId })).toBeUndefined()
})

it('actual Resume failure reaches this same Session service window and inbox without altering identity or input owners', async () => {
  const id = await launch(), session = useAppStore.getState().sessions[0]!
  if (session.kind !== 'agent') throw new Error('owning Agent missing')
  const inner = core as any
  await inner.registry.put({ ...inner.registry.get(id), nativeHandle: {
    kind: 'provider', providerId: 'projection-fixture', sessionId: 'private-native-handle' } })
  runs.get(session.control.run.runId).state = { type: 'exited', exitCode: 0 }
  await useAppStore.getState().refreshSession(id)
  const before = useAppStore.getState(), originalStart = kernel.start
  useAppStore.getState().setAgentComposerDraft(id, 'Session draft')
  kernel.start = async () => { throw new AgentMuxError('private resume write failure', 'CTXMUX_persistence') }
  const stop = vi.spyOn(core, 'stopAgent')
  await pane(id); await click('Restore original')
  const notice = failureWindow()
  expect(notice.querySelector('.service-window__step')?.textContent).toBe('Resuming this Session did not complete')
  expect(notice.querySelector('.service-window__mode')?.textContent).toContain('private resume write failure')
  expect(notice.querySelector('.service-window__mode')?.textContent).toContain('last observed exited')
  expect(notice.querySelector('.service-window__restore')?.textContent).toContain('retry Resume for this same Session')
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(core.agentSession(id).nativeHandle).toMatchObject({ sessionId: 'private-native-handle' })
  expect(useAppStore.getState().agentComposerDrafts[id]).toBe('Session draft')
  await toggleNotificationCenter(container, 'open')
  await toggleNotificationDetails(currentNotificationRows(container).find(row => row.dataset.noticeId === lifecycleNotice({ subject: session.control })!.id)!)
  expect(currentNotificationRows(container).some(row => row.textContent?.includes('private resume write failure'))).toBe(true)
  await collapseFailure(container.querySelector('.session-status-float')!)
  expect(container.querySelector('.session-status-float .service-disclosure__summary')).toBeNull()
  expect(currentNotificationRows(container).some(row => row.textContent?.includes('private resume write failure'))).toBe(true)
  await viewFailure(container.querySelector('.session-status-float')!)
  kernel.start = originalStart
  await click('Retry Resume', container.querySelector('.session-status-float')!)
  expect(useAppStore.getState().sessions[0]).toMatchObject({ id, processState: 'running' })
  expect(core.agentSession(id).nativeHandle).toMatchObject({ sessionId: 'private-native-handle' })
  expect(lifecycleNotice({ subject: session.control })).toBeUndefined()
  expect(container.querySelector('.session-status-float')).toBeNull()
  expect(stop).not.toHaveBeenCalled()
})

it('a late old Run rejection cannot replace the current Run feedback', async () => {
  const id = await launch(), current = useAppStore.getState().sessions[0]!
  let reject!: (error: Error) => void
  vi.spyOn(api.sessions, 'recover').mockImplementation(() => new Promise((_yes, no) => { reject = no }))
  const old = useAppStore.getState().recoverSession(id)
  const next = { ...current, control: { ...current.control, run: { runId: 'new-run' } } } as typeof current
  useAppStore.setState({ sessions: [next] })
  reject(new Error('old Run rejection'))
  await old
  expect(useAppStore.getState().sessions).toEqual([next])
  expect(useAppStore.getState().error).toBeNull()
  expect(useAppStore.getState().notificationEvents).toHaveLength(0)
})

it('the actual App offers the same failure through System without a second window-level alarm', async () => {
  kernel.start = async () => { throw new AgentMuxError('one lifecycle cause', 'CTXMUX_persistence', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 }) }
  await expect(useAppStore.getState().launchAgent('fixture', '', 'projection-group', { tabId: launcherId, regionId }))
    .rejects.toThrow('one lifecycle cause')
  // Startup/painting are unrelated to this already-observed failure. Real App and its notice
  // consumers execute; the real Core/Main/Store rejection above is not manually fabricated state.
  vi.spyOn(useAppStore.getState(), 'initialize').mockResolvedValue(() => {})
  useAppStore.setState({ loading: false, mainSurface: 'agents' })
  await act(async () => root.render(<App />))
  expect(container.querySelector('main.main-shell')).not.toBeNull()
  expect(container.querySelectorAll('.notification-item[data-notice-id]')).toHaveLength(0)
  await toggleNotificationCenter(container, 'open')
  await toggleNotificationDetails(currentNotificationRows(container)[0]!)
  expect(container.querySelectorAll('.notification-item[data-notice-id]')).toHaveLength(1)
  expect(container.querySelector('.notification-item[data-notice-id]')?.textContent).toContain('one lifecycle cause')
  expect(container.querySelector('.notification-item[data-event-id]')).toBeNull()
  await act(async () => useAppStore.getState().reportError(new Error('unrelated actual failure')))
  expect(container.querySelectorAll('.notification-item[data-event-id]')).toHaveLength(1)
  expect(container.querySelector('.notification-item[data-event-id]')?.textContent).toContain('unrelated actual failure')
  expect(currentNotificationRows(container)).toHaveLength(1)
  expect(lifecycleNotice({ regionId })?.message).toBe('one lifecycle cause')
})


function addLauncher(tabId: string) {
  const secondRegionId = initialWorkbenchRegionId(tabId)
  const tab = createWorkbenchTab(tabId, { regionId: secondRegionId, kind: 'launcher', workspaceId: SCRATCH_WORKSPACE_ID }, topicId)
  const tabs = { ...useAppStore.getState().tabs, [tabId]: tab }
  useAppStore.setState({ tabs, layouts: { [SCRATCH_WORKSPACE_ID]: createWorkspaceLayout('projection-group', Object.keys(tabs)) } })
  return { tabId, regionId: secondRegionId }
}
async function twoLaunchers(secondary: { tabId: string; regionId: string }) {
  await launcher()
  await act(async () => root.render(<>
    <div data-launcher="original"><NewTabSurface tabGroupId="projection-group" tabId={launcherId} regionId={regionId} visible={false} /></div>
    <div data-launcher="secondary"><NewTabSurface tabGroupId="projection-group" {...secondary} visible={false} /></div>
    <GlobalSystemNotices />
  </>))
}
function launcherSurface(name: string) {
  const surface = container.querySelector<HTMLElement>(`[data-launcher="${name}"]`)
  expect(surface).not.toBeNull()
  return surface!
}
it('keeps two actual Launcher failures and their Retry Start entries when ordinary history is read and cleared', async () => {
  const secondary = addLauncher('secondary-launcher')
  const sibling = await launchDirect('healthy-sibling')
  useAppStore.setState({ sessions: [sibling.session!] })
  useAppStore.getState().setAgentComposerDraft(regionId, 'Original launch draft')
  useAppStore.getState().setAgentComposerDraft(secondary.regionId, 'Secondary launch draft')
  const layouts = useAppStore.getState().layouts, originalStart = kernel.start
  const stop = vi.spyOn(core, 'stopAgent')
  kernel.start = async () => { throw new AgentMuxError('Controlled launch refusal', 'CTXMUX_io', undefined,
    { disposition: 'not_applied', confirmedInputBytes: 0 }) }
  await twoLaunchers(secondary)
  await click('Launch', launcherSurface('original'))
  await vi.waitFor(() => expect(lifecycleNotice({ regionId })).toBeDefined())
  const first = lifecycleNotice({ regionId })!
  await click('Launch', launcherSurface('secondary'))
  await vi.waitFor(() => expect(lifecycleNotice({ regionId: secondary.regionId })).toBeDefined())
  const second = lifecycleNotice({ regionId: secondary.regionId })!
  expectCurrent(first); expectCurrent(second)
  await toggleNotificationCenter(container, 'open')
  await expandNotificationGroups(container)
  const firstRow = currentNotificationRows(container).find(row => row.dataset.noticeId === first.id)!
  const secondRow = currentNotificationRows(container).find(row => row.dataset.noticeId === second.id)!
  await toggleNotificationDetails(firstRow)
  await toggleNotificationDetails(secondRow)
  expect(firstRow.closest('.notification-group')?.querySelector('.notification-group__heading')?.textContent).toContain(regionId)
  expect(secondRow.closest('.notification-group')?.querySelector('.notification-group__heading')?.textContent).toContain(secondary.regionId)
  expect(firstRow.textContent).toContain(`Tab ${launcherId}`)
  expect(secondRow.textContent).toContain(`Tab ${secondary.tabId}`)
  expect(currentNotificationRows(container).filter(row => row.dataset.noticeId === first.id || row.dataset.noticeId === second.id)).toHaveLength(2)
  await act(async () => useAppStore.getState().reportError('Independent clipboard refusal'))
  await selectNotificationView(container, 'history')
  expect(notificationEventRows(container)).toHaveLength(1)
  await markShownNotificationsRead(container)
  await selectNotificationView(container, 'current')
  await toggleNotificationCenter(container, 'closed')
  await act(async () => useAppStore.getState().clearReadNotificationEvents())
  expect(notificationEventRows(container)).toHaveLength(0)
  expectCurrent(first); expectCurrent(second)
  for (const name of ['original', 'secondary']) {
    expect(failureWindow(launcherSurface(name)).textContent).toContain('Controlled launch refusal')
    expect([...launcherSurface(name).querySelectorAll('button')].find(button => button.textContent === 'Retry Start agent')).toBeDefined()
  }
  expect(useAppStore.getState().layouts).toEqual(layouts)
  expect(useAppStore.getState().agentComposerDrafts).toMatchObject({
    [regionId]: 'Original launch draft', [secondary.regionId]: 'Secondary launch draft' })
  await api.sessions.write(sibling.session!.control, 'Healthy Agent remains usable', 'user')
  expect(writes).toEqual(['Healthy Agent remains usable']); expect(stop).not.toHaveBeenCalled()
  kernel.start = originalStart
  await click('Retry Start agent', launcherSurface('original'))
  await act(async () => { await vi.waitFor(() => expect(lifecycleNotice({ regionId })).toBeUndefined()) })
  expectCurrent(second)
  expect(useAppStore.getState().tabs[secondary.tabId]!.regions[secondary.regionId]?.kind).toBe('launcher')
  expect(useAppStore.getState().agentComposerDrafts[secondary.regionId]).toBe('Secondary launch draft')
  expect(useAppStore.getState().documents.sibling?.content).toBe('unsaved sibling')
  expect(stop).not.toHaveBeenCalled()
})

it('a successful launch retry settles its captured record without clearing a later failure for the same Region', async () => {
  const originalStart = kernel.start
  kernel.start = async () => { throw new AgentMuxError('First launch refusal', 'CTXMUX_io', undefined,
    { disposition: 'not_applied', confirmedInputBytes: 0 }) }
  await launcher(); await click('Launch')
  await vi.waitFor(() => expect(lifecycleNotice({ regionId })).toBeDefined())
  const first = lifecycleNotice({ regionId })!
  let release!: () => Promise<void>
  kernel.start = (input: unknown) => new Promise(yes => { release = async () => yes(await originalStart(input)) })
  await click('Retry Start agent', container.querySelector('.agent-launch-notice')!)
  await vi.waitFor(() => expect(release).toBeTypeOf('function'))
  await act(async () => useAppStore.getState().reportError('Later launch observation refusal', first.context!))
  const later = lifecycleNotice({ regionId })!
  expect(later).not.toBe(first)
  expectCurrent(later)
  await collapseFailure(container.querySelector('.agent-launch-notice')!)
  await toggleNotificationCenter(container, 'open'); await selectNotificationView(container, 'current'); await markShownNotificationsRead(container); await toggleNotificationCenter(container, 'closed')
  const laterReads = useAppStore.getState().noticeReadReceipts
  expect(laterReads['global:events']?.[later.id]).toBe('read')
  await act(async () => release())
  await vi.waitFor(() => expect(container.querySelector('.launcher-launch-button')?.textContent).toBe('Launch'))
  expect(lifecycleNotice({ regionId })).toBe(later)
  expectCurrent(later)
  expect(useAppStore.getState().notificationEvents).not.toContain(first)
  expect(useAppStore.getState().noticeReadReceipts['global:events']?.[later.id]).toBe('read')
  const localScope = `local:lifecycle:${JSON.stringify(['launch', regionId])}`
  expect(useAppStore.getState().noticeReadReceipts[localScope]).toEqual(laterReads[localScope])
})

it('keeps two actual Resume failures independent and rejects a late success clearing the newer exact-Run record', async () => {
  const firstId = await launch()
  const secondary = addLauncher('secondary-session')
  await act(async () => useAppStore.getState().launchAgent('fixture', '', 'projection-group', secondary))
  const secondSurface = useAppStore.getState().tabs[secondary.tabId]!.regions[secondary.regionId]!
  expect(secondSurface.kind).toBe('agent')
  if (secondSurface.kind !== 'agent') throw new Error('Secondary Agent Region missing')
  const secondId = secondSurface.sessionId
  const inner = core as any
  for (const id of [firstId, secondId]) {
    await inner.registry.put({ ...inner.registry.get(id), nativeHandle: {
      kind: 'provider', providerId: 'projection-fixture', sessionId: `native-${id}` } })
    const session = useAppStore.getState().sessions.find(value => value.id === id)!
    runs.get(session.control.run.runId).state = { type: 'exited', code: 0, signal: null }
    await useAppStore.getState().refreshSession(id)
    useAppStore.getState().setAgentComposerDraft(id, `Draft for ${id}`)
  }
  const firstSession = useAppStore.getState().sessions.find(value => value.id === firstId)!
  const secondSession = useAppStore.getState().sessions.find(value => value.id === secondId)!
  if (firstSession.kind !== 'agent' || secondSession.kind !== 'agent') throw new Error('Original Agent controls missing')
  const tabs = useAppStore.getState().tabs, layouts = useAppStore.getState().layouts
  const stop = vi.spyOn(core, 'stopAgent')
  kernel.start = async () => { throw new AgentMuxError('Controlled resume refusal', 'CTXMUX_io', undefined,
    { disposition: 'not_applied', confirmedInputBytes: 0 }) }
  await act(async () => root.render(<>
    <div data-session="original"><SessionPane sessionId={firstId} surfaceKind="agent" visible interactiveResize
      linkOrigin={{ workspaceId: SCRATCH_WORKSPACE_ID, tabGroupId: 'projection-group', tabId: launcherId, regionId }} /></div>
    <div data-session="secondary"><SessionPane sessionId={secondId} surfaceKind="agent" visible interactiveResize
      linkOrigin={{ workspaceId: SCRATCH_WORKSPACE_ID, tabGroupId: 'projection-group', ...secondary }} /></div>
    <GlobalSystemNotices />
  </>))
  const firstPane = container.querySelector<HTMLElement>('[data-session="original"]')!
  const secondPane = container.querySelector<HTMLElement>('[data-session="secondary"]')!
  await click('Restore original', firstPane); await click('Restore original', secondPane)
  const first = lifecycleNotice({ subject: firstSession.control })!
  const second = lifecycleNotice({ subject: secondSession.control })!
  expect(first).toBeDefined(); expect(second).toBeDefined()
  expectCurrent(first); expectCurrent(second)
  expect(failureWindow(firstPane).textContent).toContain('Controlled resume refusal')
  expect(failureWindow(secondPane).textContent).toContain('Controlled resume refusal')
  await act(async () => useAppStore.getState().reportError('Independent file observation refusal'))
  const ordinary = useAppStore.getState().notificationEvents.find(record => !record.context?.lifecycle)!
  await toggleNotificationCenter(container, 'open')
  await selectNotificationView(container, 'current'); await markShownNotificationsRead(container)
  await selectNotificationView(container, 'history'); await markShownNotificationsRead(container)
  await selectNotificationView(container, 'current'); await toggleNotificationCenter(container, 'closed')
  await act(async () => useAppStore.getState().clearReadNotificationEvents())
  expectCurrent(first); expectCurrent(second)
  // Controlled transport receipts isolate record settlement after the actual Core refusals above.
  const firstAttached = { ...firstSession, processState: 'running' as const,
    status: { ...firstSession.status, state: 'running' as const } }
  const secondAttached = { ...secondSession, processState: 'running' as const,
    status: { ...secondSession.status, state: 'running' as const } }
  let resolve!: (value: SessionRecoveryResult) => void
  const recover = vi.spyOn(api.sessions, 'recover').mockImplementationOnce(() => new Promise(yes => { resolve = yes }))
  const pending = useAppStore.getState().recoverSession(firstId)
  await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
  recover.mockRejectedValueOnce(new Error('Later resume refusal'))
  await act(async () => useAppStore.getState().recoverSession(firstId))
  const later = lifecycleNotice({ subject: firstSession.control })!
  expect(later).not.toBe(first)
  await collapseFailure(firstPane.querySelector('.session-status-float')!)
  await toggleNotificationCenter(container, 'open'); await selectNotificationView(container, 'current'); await markShownNotificationsRead(container); await toggleNotificationCenter(container, 'closed')
  const firstScope = `local:lifecycle:${JSON.stringify(['resume', firstSession.control.hostId, firstId, firstSession.control.run.runId])}`
  const laterReads = useAppStore.getState().noticeReadReceipts
  expect(laterReads['global:events']?.[later.id]).toBe('read')
  await act(async () => {
    resolve({ kind: 'reattachable', session: firstAttached })
    await pending
  })
  expect(lifecycleNotice({ subject: firstSession.control })).toBe(later)
  expectCurrent(later); expectCurrent(second)
  expect(useAppStore.getState().noticeReadReceipts['global:events']?.[later.id]).toBe('read')
  expect(useAppStore.getState().noticeReadReceipts[firstScope]).toEqual(laterReads[firstScope])
  recover.mockResolvedValueOnce({ kind: 'reattachable', session: firstAttached })
  await click('Retry Resume', firstPane)
  expect(lifecycleNotice({ subject: firstSession.control })).toBeUndefined()
  expect(useAppStore.getState().noticeReadReceipts['global:events']?.[later.id]).toBeUndefined()
  expect(useAppStore.getState().noticeReadReceipts['global:events']?.[second.id]).toBe('read')
  expect(useAppStore.getState().noticeReadReceipts['global:events']?.[ordinary.id]).toBe('read')
  expectCurrent(second)
  recover.mockResolvedValueOnce({ kind: 'reattachable', session: secondAttached })
  await click('Retry Resume', secondPane)
  expect(lifecycleNotice({ subject: secondSession.control })).toBeUndefined()
  expect(currentNotificationRows(container).filter(row => row.textContent?.includes('resume refusal'))).toHaveLength(0)
  expect(useAppStore.getState().noticeReadReceipts['global:events']?.[second.id]).toBeUndefined()
  const unreadBefore = Number(notificationTrigger(container).getAttribute('aria-label')!.match(/: (\d+) unread/)![1])
  await act(async () => useAppStore.getState().reportError(second.message, second.context!))
  const repeated = lifecycleNotice({ subject: secondSession.control })!
  expect(repeated.id).toBe(second.id)
  expectCurrent(repeated)
  expect(useAppStore.getState().noticeReadReceipts['global:events']?.[repeated.id]).toBeUndefined()
  expect(Number(notificationTrigger(container).getAttribute('aria-label')!.match(/: (\d+) unread/)![1])).toBe(unreadBefore + 1)
  expect(useAppStore.getState().noticeReadReceipts['global:events']?.[ordinary.id]).toBe('read')
  expect(useAppStore.getState().tabs).toBe(tabs); expect(useAppStore.getState().layouts).toBe(layouts)
  expect(useAppStore.getState().agentComposerDrafts).toMatchObject({
    [firstId]: `Draft for ${firstId}`, [secondId]: `Draft for ${secondId}` })
  expect(core.agentSession(firstId).nativeHandle).toMatchObject({ sessionId: `native-${firstId}` })
  expect(core.agentSession(secondId).nativeHandle).toMatchObject({ sessionId: `native-${secondId}` })
  expect(stop).not.toHaveBeenCalled()
})


it('expires only an accurately settled launch read while a repeated same-cause failure becomes unread', async () => {
  const secondary = addLauncher('read-preserved-launcher'), originalStart = kernel.start
  kernel.start = async () => { throw new AgentMuxError('Controlled repeated launch refusal', 'CTXMUX_io', undefined,
    { disposition: 'not_applied', confirmedInputBytes: 0 }) }
  await twoLaunchers(secondary)
  await click('Launch', launcherSurface('original'))
  await vi.waitFor(() => expect(lifecycleNotice({ regionId })).toBeDefined())
  await click('Launch', launcherSurface('secondary'))
  await vi.waitFor(() => expect(lifecycleNotice({ regionId: secondary.regionId })).toBeDefined())
  const first = lifecycleNotice({ regionId })!, second = lifecycleNotice({ regionId: secondary.regionId })!
  await collapseFailure(launcherSurface('original').querySelector('.agent-launch-notice')!)
  await collapseFailure(launcherSurface('secondary').querySelector('.agent-launch-notice')!)
  await act(async () => useAppStore.getState().reportError('Independent ordinary reading fact'))
  const ordinary = useAppStore.getState().notificationEvents.find(record => !record.context?.lifecycle)!
  await toggleNotificationCenter(container, 'open')
  await selectNotificationView(container, 'current'); await markShownNotificationsRead(container)
  await selectNotificationView(container, 'history'); await markShownNotificationsRead(container)
  await selectNotificationView(container, 'current'); await toggleNotificationCenter(container, 'closed')
  const firstScope = `local:lifecycle:${JSON.stringify(['launch', regionId])}`
  const secondScope = `local:lifecycle:${JSON.stringify(['launch', secondary.regionId])}`
  const prior = useAppStore.getState().noticeReadReceipts
  expect(prior['global:events']?.[first.id]).toBe('read')
  expect(prior['global:events']?.[second.id]).toBe('read')
  expect(prior['global:events']?.[ordinary.id]).toBe('read')
  expect(prior[firstScope]?.lifecycle).toBeDefined()
  expect(prior[secondScope]?.lifecycle).toBeDefined()
  // Unmount local consumers: their projection-pruning effects cannot substitute for source settlement.
  await act(async () => root.render(<GlobalSystemNotices />))
  kernel.start = originalStart
  await act(async () => useAppStore.getState().launchAgent('fixture', '', 'projection-group', { tabId: launcherId, regionId }))
  expect(lifecycleNotice({ regionId })).toBeUndefined()
  const settled = useAppStore.getState().noticeReadReceipts
  expect(settled['global:events']?.[first.id]).toBeUndefined()
  expect(settled[firstScope]?.lifecycle).toBeUndefined()
  expect(settled['global:events']?.[second.id]).toBe('read')
  expect(settled['global:events']?.[ordinary.id]).toBe('read')
  expect(settled[secondScope]).toEqual(prior[secondScope])
  expectCurrent(second)
  const unreadBefore = Number(notificationTrigger(container).getAttribute('aria-label')!.match(/: (\d+) unread/)![1])
  await act(async () => useAppStore.getState().reportError(first.message, first.context!))
  const repeated = lifecycleNotice({ regionId })!
  expect(repeated.id).toBe(first.id)
  expectCurrent(repeated)
  expect(useAppStore.getState().noticeReadReceipts['global:events']?.[repeated.id]).toBeUndefined()
  expect(Number(notificationTrigger(container).getAttribute('aria-label')!.match(/: (\d+) unread/)![1])).toBe(unreadBefore + 1)
  expectCurrent(second)
  expect(useAppStore.getState().noticeReadReceipts['global:events']?.[second.id]).toBe('read')
  expect(useAppStore.getState().noticeReadReceipts['global:events']?.[ordinary.id]).toBe('read')
})
