import { testWorkbenchUserState } from './helpers/workbench-user-state-fixture'
// @vitest-environment happy-dom
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { testAppDocumentSources } from "./helpers/app-document-fixture"
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { AgentMuxPreloadApi } from '../src/shared/contracts'
import type { RuntimeController } from '../src/main/runtime-controller'
import type { ConfigStore } from '../src/main/config-store'
import type { ScratchTopics } from '../src/main/scratch-topics'
import type { WorkspaceFiles } from '../src/main/workspace-files'

// Use the existing Git IPC suites' ordinary Electron boundary substitutes.
// The actual preload, registered Main handler, GitService and Git process run;
// unrelated Browser/Control owners are isolated, without starting user services.
const fixture = vi.hoisted(() => ({  path: '', api: undefined as unknown as AgentMuxPreloadApi,
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...values: unknown[]) => unknown>(),
  invokes: [] as Array<{ channel: string; values: unknown[] }>,
  sender: { id: 1, isDestroyed: () => false, send: vi.fn(), on: vi.fn(), once: vi.fn(), off: vi.fn(), session: { flushStorageData: vi.fn() } } }))
vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: true, on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  app: { getPath: () => fixture.path, getAppPath: () => fixture.path, on: vi.fn(), off: vi.fn(), once: vi.fn(), removeListener: vi.fn() },
  globalShortcut: { register: () => true, unregister: vi.fn() },
  contextBridge: { exposeInMainWorld: (_key: string, value: AgentMuxPreloadApi) => { fixture.api = value } },
  webFrame: { getZoomFactor: () => 1 },
  ipcMain: { handle: (channel: string, handler: (event: IpcMainInvokeEvent, ...values: unknown[]) => unknown) => fixture.handlers.set(channel, handler),
    removeHandler: (channel: string) => fixture.handlers.delete(channel), on: vi.fn(), removeListener: vi.fn() },
  ipcRenderer: { async invoke(channel: string, ...values: unknown[]) {
    fixture.invokes.push({ channel, values }); const handler = fixture.handlers.get(channel)
    if (!handler) throw new Error(`Missing registered Main handler: ${channel}`)
    return await handler({ senderFrame: Reflect.get(fixture.sender as object, 'mainFrame'), sender: fixture.sender } as unknown as IpcMainInvokeEvent, ...values)
  }, on: vi.fn(), off: vi.fn(), send: vi.fn() },
  clipboard: {}, dialog: {}, nativeImage: {}, shell: {}, safeStorage: { isAsyncEncryptionAvailable: async () => false } }))
vi.mock('@agentmux/core', async importOriginal => ({ ...await importOriginal<typeof import('@agentmux/core')>(),
  AgentMuxControlServer: class { async start() {} async stop() {} } }))
vi.mock('@agentmux/demand', () => ({ openDemandStore: () => ({ list: async () => [], snapshot: async () => ({ demands: [] }), subscribe: () => () => {} }) }))
vi.mock('@agentmux/connectors', async actual => ({ ...await actual<typeof import('@agentmux/connectors')>(), createConnectionServices: async () => ({ connections: {}, secrets: {}, close: async () => {} }) }))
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
vi.mock('../../../packages/browser/src/browser-operation-journal.ts', () => ({ BROWSER_OPERATION_JOURNAL_FILE: 'private-journal.json',
  BrowserOperationFileStore: class {}, BrowserOperationJournal: class { async ready() {} } }))
vi.mock('../../../packages/browser/src/browser-ref-ledger-store.ts', () => ({ BrowserRefLedgerStore: class {} }))
vi.mock('../src/main/browser-view-manager', () => ({ BrowserViewManager: class { capsuleDocumentIds() { return [] } setPresentationWindowOwner() {} async flushProfileActivity() {} async release() {} dispose() {} } }))
vi.mock('../src/main/native-overlay-windows', () => ({ NativeOverlayWindows: class { dispose() {} } }))
vi.mock('../src/main/agent-notifier', () => ({ createAgentNotifier: () => ({ notify: () => ({ status: 'shown' }), dispose() {} }) }))

import '../src/preload/index'
import { LocalExecutionHost } from '@agentmux/core'
import { registerIpc } from '../src/main/ipc'
import { DEFAULT_CONFIG } from '../src/main/config-store'
import { GIT_NONINTERACTIVE_ENV } from '@agentmux/git'

let root: string, dispose: (() => Promise<void>) | undefined, host: LocalExecutionHost
async function git(...args: string[]) {
  const result = await host.run('git', ['-C', root, ...args], {
    env: GIT_NONINTERACTIVE_ENV, timeoutMs: 20_000, maxOutputBytes: 2 * 1024 * 1024 })
  expect(result.exitCode, 'The actual private Git IPC fixture must be valid').toBe(0)
}
beforeEach(async () => {
  fixture.handlers.clear(); fixture.invokes.length = 0
  root = await realpath(await mkdtemp(join(tmpdir(), 'agentmux-project-source-ipc-'))); fixture.path = root
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'state'))
  vi.stubEnv('AGENTMUX_SPATIAL_STATE_STORE', join(root, 'state', 'spatial-state.json'))
  host = new LocalExecutionHost({ id: 'original-host' })
  await git('init', '-q'); await git('remote', 'add', 'origin', 'git@code.example:Team/project.git')
  const runtime = { resourceSampler: { setObservationSources: () => () => {} }, setContinuousProgressInputObserver: () => () => {},
    validatePreparation: () => {}, discard: async () => {}, reserveExecutorConfigEdit: async () => () => {}, reportBindingSaveFailure: vi.fn(),
    callOriginalCore: vi.fn(), recordOutboxInbox: vi.fn(), rpcClients: () => [], observeContinuousProgress: () => () => {}, observeCoreEvents: () => () => {}, observeInputOccupation: () => () => {},
    setTerminalViewColors: () => {}, prepare: async () => ({}), commit: () => {}, attach: () => () => {},
    executionHost: (id: string) => { expect(id).toBe('original-host'); return host } } as unknown as RuntimeController
  dispose = await registerIpc({ workbenchUserState: testWorkbenchUserState(), appDocumentSources: testAppDocumentSources(fixture.sender), initialConfig: ({ ...structuredClone(DEFAULT_CONFIG), workspaces: [{ id: 'repo', hostId: 'original-host', path: root,
      name: 'Original project', kind: 'folder' }] }), window: { setBackgroundColor: vi.fn(), isDestroyed: () => false, webContents: fixture.sender } as unknown as BrowserWindow, runtime,
    applicationAccess: {} as never,
    configStore: { save: async (value: unknown) => value, validate: (value: unknown) => value, get: async () => ({ ...structuredClone(DEFAULT_CONFIG), workspaces: [{ id: 'repo', hostId: 'original-host', path: root,
      name: 'Original project', kind: 'folder' }] }) } as unknown as ConfigStore,
    scratchTopics: { setNameAudit: () => {} } as unknown as ScratchTopics, workspaceFiles: { listFiles: async () => [], readDirectory: async () => [], dispose: async () => {} } as unknown as WorkspaceFiles,
    workbenchWindows: { setNativeOwner: () => () => {} } as unknown as Parameters<typeof registerIpc>[0]['workbenchWindows'] })
  expect(fixture.handlers.has('git:projectIdentity')).toBe(true)
})
afterEach(async () => {
  try { await dispose?.() } finally { dispose = undefined; vi.unstubAllEnvs(); if (root) await rm(root, { recursive: true, force: true }) }
})

it('reads exact original repository identity through actual preload and registered Main, then releases only its IPC handler', async () => {
  const before = await readFile(join(root, '.git/config'))
  expect(await fixture.api.git.projectIdentity('repo')).toEqual({ kind: 'known', hostId: 'original-host', repoPath: root,
    identities: ['code.example/Team/project'] })
  expect(fixture.invokes).toEqual([{ channel: 'git:projectIdentity', values: ['repo'] }])
  expect(await readFile(join(root, '.git/config'))).toEqual(before)
  await dispose!(); dispose = undefined
  expect(fixture.handlers.has('git:projectIdentity')).toBe(false)
})

it('keeps unavailable source observation distinct across both original bridge layers', async () => {
  await git('remote', 'set-url', 'origin', _hygiene_fixturePath("private/unconfirmed-source.git"))
  expect(await fixture.api.git.projectIdentity('repo')).toMatchObject({ kind: 'unavailable', hostId: 'original-host', workspacePath: root })
  expect(fixture.invokes).toEqual([{ channel: 'git:projectIdentity', values: ['repo'] }])
})

it('reads native worktrees through the registered preload/Main owner and rejects an incorrect expected Host', async () => {
  const input = { workspaceId: 'repo', expectedResource: { hostId: 'original-host', workspacePath: root } }
  const result = await fixture.api.git.worktrees(input)
  expect(result).toMatchObject({ kind: 'ready', hostId: 'original-host', workspacePath: root,
    worktrees: [{ path: root, kind: 'main', detached: false, branch: expect.any(String) }] })
  expect(fixture.invokes).toEqual([{ channel: 'git:worktrees', values: [input] }])
  await expect(fixture.api.git.worktrees({ ...input, expectedResource: { ...input.expectedResource, hostId: 'foreign' } }))
    .rejects.toMatchObject({ code: 'GIT_RESOURCE_MISMATCH' })
})

it('delivers an exact review through preload and registered IPC and rejects another workspace', async () => {
  const url = 'https://reviews.example/team/tools/-/merge_requests/3'
  const input = { workspaceId: 'repo', expectedResource: { hostId: 'original-host', workspacePath: root }, url }
  await writeFile(join(root, 'note.txt'), 'line one\nline two\n')
  await git('add', 'note.txt')
  await git('-c', 'user.name=Review', '-c', 'user.email=review@example.invalid', 'commit', '--no-verify', '-m', 'Source')
  const targetOid = (await host.run('git', ['-C', root, 'rev-parse', 'HEAD'], { timeoutMs: 20_000, maxOutputBytes: 1024 })).stdout.trim()
  await git('remote', 'set-url', 'origin', 'https://reviews.example/team/tools.git')
  const run = host.run.bind(host)
  const service = vi.spyOn(host, 'run').mockImplementation(async (command, args, options) => {
    if (command !== 'glab') return run(command, args, options)
    const data = args.at(-1)?.includes('discussions') ? [] : { id: 5, iid: 3, web_url: url, title: 'Review',
      project_id: 9, target_project_id: 9, source_branch: 'source', target_branch: 'base', author: { username: 'alice' }, state: 'opened', sha: targetOid }
    return { exitCode: 0, stdout: JSON.stringify(data), stderr: '' }
  })
  try {
    await expect(fixture.api.git.review(input)).resolves.toMatchObject({ url, hostId: 'original-host', headOid: targetOid, feedback: { notes: [] } })
    expect(fixture.invokes).toEqual([{ channel: 'git:review', values: [input] }])
    const lookup = { workspaceId: input.workspaceId, expectedResource: input.expectedResource,
      input: { url, repoPath: root, commitOid: targetOid, path: 'note.txt', line: 2 } }
    await expect(fixture.api.git.lines(lookup)).resolves.toMatchObject({ input: lookup.input, firstLine: 1, lines: ['line one', 'line two'] })
    expect(fixture.invokes.at(-1)).toEqual({ channel: 'git:lines', values: [lookup] })
    await expect(fixture.api.git.review({ ...input, workspaceId: 'foreign' })).rejects.toThrow('original Git Workspace')
    expect(service.mock.calls.filter(([command]) => command === 'glab')).toHaveLength(2)
  } finally { service.mockRestore() }
})
