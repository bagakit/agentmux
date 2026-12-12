import { testWorkbenchUserState } from './helpers/workbench-user-state-fixture'
// @vitest-environment happy-dom
import { testAppDocumentSources } from "./helpers/app-document-fixture"
import { localRuntimeConnector } from './helpers/local-runtime-connector.js'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxMemoryAgentSessionStore, LocalExecutionHost } from '@agentmux/core'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { AgentMuxPreloadApi, AppConfig, BrowserSnapshot, WorkspaceRecord } from '../src/shared/contracts'
import { NotesStorageOwner } from '../src/main/notes-storage-owner'
import { WorkspaceFiles } from '../src/main/workspace-files'
import { RuntimeController } from '../src/main/runtime-controller'

const bridge = vi.hoisted(() => ({ root: '', api: null as AgentMuxPreloadApi | null, invoke: vi.fn(), ensure: vi.fn(), navigate: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => unknown>() }))
vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: true, on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  contextBridge: { exposeInMainWorld: (_name: string, api: AgentMuxPreloadApi) => { bridge.api = api } },
  ipcRenderer: { invoke: bridge.invoke, on: vi.fn(), off: vi.fn(), send: vi.fn() }, webFrame: { getZoomFactor: () => 1 },
  app: { getPath: () => bridge.root, getAppPath: () => bridge.root, isPackaged: false, once: vi.fn(), on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  globalShortcut: { register: () => true, unregister: vi.fn(), isRegistered: () => false },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => bridge.handlers.set(channel, handler),
    removeHandler: (channel: string) => bridge.handlers.delete(channel), on: vi.fn(), removeListener: vi.fn() },
  clipboard: {}, dialog: {}, nativeImage: {}, shell: { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() }
}))
vi.mock('@agentmux/core', async importOriginal => ({ ...await importOriginal<typeof import('@agentmux/core')>(), AgentMuxControlServer: class { async start() {} async stop() {} } }))
vi.mock('@agentmux/demand', () => ({ openDemandStore: () => ({}) }))
vi.mock('../src/main/browser-profile-manager', () => ({ BrowserProfileManager: class {
  readonly storage = { setConfirmationHandler() {} }
  readonly cookieFiles = { setFileOwner() {}, setConfirmationHandler() {} }
  readonly extensions = { setConfirmationHandler() {} }
  onChange() { return () => {} }
  onEnvironmentApplicationChange() { return () => {} }
  async initialize() {}
  async cleanupApprovedTrash() {}
  async dispose() {}
} }))
vi.mock('../../../packages/browser/src/browser-operation-journal.ts', () => ({ BROWSER_OPERATION_JOURNAL_FILE: 'private-preview.json', BrowserOperationFileStore: class {}, BrowserOperationJournal: class { async ready() {} } }))
vi.mock('../../../packages/browser/src/browser-ref-ledger-store.ts', () => ({ BrowserRefLedgerStore: class {} }))
vi.mock('../src/main/browser-view-manager', () => ({ BrowserViewManager: class {
  setPresentationWindowOwner() {} async release() {} dispose() {} async flushProfileActivity() {}
  ensure(...args: unknown[]) { return bridge.ensure(...args) }
  navigate(...args: unknown[]) { return bridge.navigate(...args) }
} }))
vi.mock('../src/main/native-overlay-windows', () => ({ NativeOverlayWindows: class { dispose() {} } }))
vi.mock('@agentmux/connectors', async actual => ({ ...await actual<typeof import('@agentmux/connectors')>(), createConnectionServices: async () => ({ connections: { list: async () => [] }, secrets: {}, close: async () => {} }) }))
vi.mock('../src/main/agent-notifier', () => ({ createAgentNotifier: () => ({ dispose() {} }) }))
import '../src/preload/index'
import { registerIpc } from '../src/main/ipc'
import { DEFAULT_CONFIG } from '../src/main/config-store'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { BOOKMARK_FILE_MAX_BYTES, emitWebloc } from '../src/shared/bookmark-file'
import { SpatialLinkIngress } from '../src/main/spatial-link-ingress'
import type { CapsuleOpenResult } from '@agentmux/core/capsule'

const initialState = useAppStore.getState()
async function ipcFixture(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix))
  const notes = vi.spyOn(NotesStorageOwner.prototype, 'initialize')
  bridge.root = root
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'state'))
  return { root, discardFixture: async () => {
    // registerIpc starts Notes reconciliation in the background, using this same directory.
    await Promise.allSettled(notes.mock.results.map(result => result.value))
    await rm(root, { recursive: true, force: true })
  } }
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); useAppStore.setState(initialState, true) })

it('forwards the exact current Capsule address through actual preload IPC after its original Browser owner is ensured', async () => {
  const { discardFixture } = await ipcFixture('capsule-current-ipc-')
  const config = structuredClone(DEFAULT_CONFIG), runtime = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), localRuntimeConnector)
  vi.spyOn(runtime, 'prepare').mockResolvedValue({ hosts: [], removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  const sender = Object.assign(new EventEmitter(), { id: 714, isDestroyed: () => false, send: vi.fn() })
  const uri = 'amux://capsule/23456789ABCD'
  const snapshot: BrowserSnapshot = { id: 'original-browser', mode: 'normal', navigationId: 'original-navigation', profileId: null,
    url: 'http://127.0.0.1:49152/original/route?q=kept', objectLink: uri, title: 'Original page',
    capsuleId: '23456789ABCD', capsuleOrigin: 'http://127.0.0.1:49152', loading: false, canGoBack: false, canGoForward: false,
    viewport: 'responsive', error: null, driving: false, appLinkPrompt: null }
  bridge.ensure.mockReset().mockResolvedValue(snapshot); bridge.navigate.mockReset().mockResolvedValue(snapshot)
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = await registerIpc({ workbenchUserState: testWorkbenchUserState(), appDocumentSources: testAppDocumentSources(sender), initialConfig: config,
      window: { setBackgroundColor: vi.fn(), isDestroyed: () => false, webContents: sender } as unknown as BrowserWindow, runtime,
      configStore: { get: async () => config, validate: (value: unknown) => value, save: async (value: unknown) => value } as never, applicationAccess: {} as never,
      scratchTopics: { setNameAudit() {} } as never, workbenchWindows: { setNativeOwner: () => () => {} } as never,
      workspaceFiles: new WorkspaceFiles(() => new LocalExecutionHost()) })
    bridge.invoke.mockClear().mockImplementation(async (channel: string, ...values: unknown[]) => {
      const handler = bridge.handlers.get(channel)
      expect(handler).toBeTypeOf('function')
      return structuredClone(await handler!({ senderFrame: Reflect.get(sender as object, 'mainFrame'), sender } as unknown as IpcMainInvokeEvent, ...values))
    })
    expect(await bridge.api!.browser.navigate(snapshot.id, uri)).toBeUndefined()
    expect(bridge.invoke).toHaveBeenCalledExactlyOnceWith('browser:navigate', snapshot.id, uri)
    expect(bridge.ensure).toHaveBeenCalledExactlyOnceWith(snapshot.id, expect.any(Function), undefined)
    expect(bridge.navigate).toHaveBeenCalledExactlyOnceWith(snapshot.id, uri)
    expect(bridge.ensure.mock.invocationCallOrder[0]).toBeLessThan(bridge.navigate.mock.invocationCallOrder[0]!)
  } finally { await dispose?.(); await discardFixture() }
})

it('awaits the original object owner through actual preload IPC and retains its unconfirmed operation diagnosis', async () => {
  const { discardFixture } = await ipcFixture('capsule-object-ipc-')
  const config = structuredClone(DEFAULT_CONFIG), links = new SpatialLinkIngress()
  const runtime = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), localRuntimeConnector)
  vi.spyOn(runtime, 'prepare').mockResolvedValue({ hosts: [], removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  const sender = Object.assign(new EventEmitter(), { id: 712, isDestroyed: () => false, send: vi.fn() })
  let dispose: (() => Promise<void>) | undefined, finish!: (result: CapsuleOpenResult) => void, operationId = '', result: Promise<string> | undefined
  const response = (): CapsuleOpenResult => ({ operationId, capsuleId: '23456789ABCD', endpoint: { status: 'available', url: 'http://127.0.0.1:49152/', port: 49152,
    instanceId: 'original-service', observedAt: Date.now() }, rendering: { status: 'unavailable', reason: 'The original native display is unconfirmed' } })
  try {
    dispose = await registerIpc({ workbenchUserState: testWorkbenchUserState(), appDocumentSources: testAppDocumentSources(sender), initialConfig: config,
      window: { setBackgroundColor: vi.fn(), isDestroyed: () => false, webContents: sender } as unknown as BrowserWindow, runtime,
      configStore: { get: async () => config, validate: (value: unknown) => value, save: async (value: unknown) => value } as never, applicationAccess: {} as never,
      scratchTopics: { setNameAudit() {} } as never, workbenchWindows: { setNativeOwner: () => () => {} } as never,
      workspaceFiles: new WorkspaceFiles(() => new LocalExecutionHost()), spatialLinks: links })
    bridge.invoke.mockImplementation(async (channel: string, ...values: unknown[]) => {
      const handler = bridge.handlers.get(channel)
      expect(handler).toBeTypeOf('function')
      return structuredClone(await handler!({ senderFrame: Reflect.get(sender as object, 'mainFrame'), sender } as unknown as IpcMainInvokeEvent, ...values))
    })
    const open = vi.fn(async (_id: string, original: string) => {
      operationId = original
      return await new Promise<CapsuleOpenResult>(resolve => { finish = resolve })
    })
    links.ready(async () => { throw new Error('Capsule uses its original owner') }, vi.fn(), open)
    let settled = false
    result = bridge.api!.ui.openObjectLink('amux://capsule/23456789ABCD').then(() => 'unexpected-success', error => String(error)).finally(() => { settled = true })
    await Promise.resolve(); await Promise.resolve()
    expect(open).toHaveBeenCalledOnce(); expect(operationId).not.toBe(''); expect(settled).toBe(false)
    finish(response())
    const issue = await result
    expect(issue).toContain(operationId); expect(issue).toContain('unconfirmed'); expect(issue).not.toBe('unexpected-success')
    expect(open).toHaveBeenCalledOnce()
  } finally {
    finish?.(response()); links.unavailable(); await result
    await dispose?.(); await discardFixture()
  }
})


it('registered bookmark IPC and Store report a byte-budget rejection without falling through to text or replacing the original workbench', async () => {
  const { root, discardFixture } = await ipcFixture('agentmux-bookmark-ipc-')
  const workspace: WorkspaceRecord = { id: 'bookmark-project', name: 'Bookmarks', kind: 'folder', hostId: 'local', path: root }
  const config: AppConfig = { ...structuredClone(DEFAULT_CONFIG), workspaces: [workspace] }
  const runtime = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), localRuntimeConnector)
  vi.spyOn(runtime, 'prepare').mockResolvedValue({ hosts: [], removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  const files = new WorkspaceFiles(() => new LocalExecutionHost())
  const sender = Object.assign(new EventEmitter(), { id: 711, isDestroyed: () => false, send: vi.fn() })
  let dispose: (() => Promise<void>) | undefined
  try {
    await writeFile(join(root, 'Numeric.webloc'), emitWebloc('placeholder').replace('placeholder', 'https://example.invalid/?a=&#38;b=&#x4E2D;&#x1F642;'))
    await writeFile(join(root, 'Large.webloc'), emitWebloc('https://example.invalid/large'))
    await truncate(join(root, 'Large.webloc'), BOOKMARK_FILE_MAX_BYTES + 1)
    dispose = await registerIpc({ workbenchUserState: testWorkbenchUserState(), appDocumentSources: testAppDocumentSources(sender), initialConfig: config, window: { setBackgroundColor: vi.fn(), isDestroyed: () => false, webContents: sender } as unknown as BrowserWindow, runtime,
      configStore: { get: async () => config, validate: (value: unknown) => value, save: async (value: unknown) => value } as never, applicationAccess: {} as never,
      scratchTopics: { setNameAudit() {} } as never, workbenchWindows: { setNativeOwner: () => () => {} } as never, workspaceFiles: files })
    bridge.invoke.mockImplementation(async (channel: string, ...values: unknown[]) => {
      const handler = bridge.handlers.get(channel)
      expect(handler, `Missing registered handler: ${channel}`).toBeTypeOf('function')
      return structuredClone(await handler!({ senderFrame: Reflect.get(sender as object, 'mainFrame'), sender } as unknown as IpcMainInvokeEvent, ...values))
    })
    expect(bridge.api).not.toBeNull()
    expect(await bridge.api!.files.readBookmark(workspace.id, 'Numeric.webloc')).toEqual({ url: 'https://example.invalid/?a=&b=中🙂', binary: false })
    const limit = await bridge.api!.files.readBookmark(workspace.id, 'Large.webloc').then(() => ({ status: 'unexpected-read' }), error => ({ code: error.code }))
    expect(limit).toEqual({ code: 'WORKSPACE_FILE_BYTE_LIMIT' })
    const originalTab = createWorkbenchTab('original-view', { regionId: 'original-region', kind: 'agent', phase: 'attached', workspaceId: workspace.id, sessionId: 'controlled-healthy-session' })
    const originalLayout = createWorkspaceLayout('original-group', [originalTab.id])
    useAppStore.setState({ config, activeWorkspaceId: workspace.id, tabs: { [originalTab.id]: originalTab }, layouts: { [workspace.id]: originalLayout }, documents: {}, documentIssues: {}, error: null })
    // Ordinary Electron rejects an invoke with a message, without preserving custom error.code.
    vi.spyOn(api.files, 'readBookmark').mockImplementation(async (id, path) => {
      try { return await bridge.api!.files.readBookmark(id, path) }
      catch (error) { throw new Error(`Error invoking bookmark preview: ${(error as Error).message}`) }
    })
    const read = vi.spyOn(api.files, 'read').mockImplementation((id, path) => bridge.api!.files.read(id, path))
    const create = vi.spyOn(api.browser, 'create')
    const before = useAppStore.getState(), topology = { tabs: structuredClone(before.tabs), layouts: structuredClone(before.layouts), sessions: structuredClone(before.sessions), activeWorkspaceId: before.activeWorkspaceId }
    expect(await useAppStore.getState().openFile('Large.webloc', undefined, undefined, workspace.id)).toBe(false)
    const after = useAppStore.getState()
    expect(after.error).toContain('4 MiB preview limit')
    expect(read).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(after.documents).toEqual({})
    expect({ tabs: after.tabs, layouts: after.layouts, sessions: after.sessions, activeWorkspaceId: after.activeWorkspaceId }).toEqual(topology)
  } finally { await dispose?.(); await files.dispose(); await discardFixture() }
})
