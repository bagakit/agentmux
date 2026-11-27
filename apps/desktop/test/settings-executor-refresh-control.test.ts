import { executorEnvironmentRevision } from '../src/shared/executor-probe-context.js'
import { settingsWorkbenchWindows, prepareSettingsIpcDirectory } from './helpers/settings-ipc-fixture.js'
import { testWorkbenchUserState } from './helpers/workbench-user-state-fixture'
import { testAppDocumentSources } from "./helpers/app-document-fixture"
import { localRuntimeConnector } from './helpers/local-runtime-connector.js'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { AgentMuxControlRequest, AgentMuxControlResult, AgentMuxControlSettingsExecutorRefreshRequest } from '@agentmux/core'
import type { AppConfig } from '../src/shared/contracts.js'
import type { RuntimePreparation } from '../src/main/runtime-controller.js'
import type { ScratchTopics } from '../src/main/scratch-topics.js'

const ipc = vi.hoisted(() => ({ root: '', failurePath: '', statBarrier: undefined as Promise<void> | undefined,
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...values: unknown[]) => unknown>(),
  execute: undefined as ((request: AgentMuxControlRequest) => Promise<AgentMuxControlResult>) | undefined
}))
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, stat: async (...args: Parameters<typeof actual.stat>) => {
    if (ipc.statBarrier && String(args[0]) === join(ipc.root, 'executable')) await ipc.statBarrier
    if (ipc.failurePath && String(args[0]) === ipc.failurePath) throw Object.assign(new Error('controlled executable I/O failure'), { code: 'EIO' })
    return await actual.stat(...args)
  } }
})
vi.mock('electron', () => ({ nativeTheme: { shouldUseDarkColors: true, on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  app: { on: vi.fn(), off: vi.fn(), once: vi.fn(), removeListener: vi.fn(), getPath: () => ipc.root || tmpdir(), getAppPath: () => resolve('apps/desktop') || tmpdir() },
  ipcMain: { handle: (channel: string, handler: (event: IpcMainInvokeEvent, ...values: unknown[]) => unknown) => ipc.handlers.set(channel, handler),
    removeHandler: (channel: string) => ipc.handlers.delete(channel), on: vi.fn(), off: vi.fn(), removeListener: vi.fn() },
  globalShortcut: { register: () => true, unregister: vi.fn() }, clipboard: {}, dialog: {}, nativeImage: {}, shell: {}
}))
vi.mock('@agentmux/core', async original => ({ ...await original<typeof import('@agentmux/core')>(),
  AgentMuxControlServer: class {
    constructor(options: { execute: typeof ipc.execute }) { ipc.execute = options.execute }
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

import { AGENTMUX_CONTROL_SCHEMA_VERSION, AgentMuxClient, AgentMuxMemoryAgentSessionStore, LocalExecutionHost } from '@agentmux/core'
import { ConfigStore, DEFAULT_CONFIG } from '../src/main/config-store.js'
import { RuntimeController } from '../src/main/runtime-controller.js'
vi.mock('../src/main/notes-storage-owner.js', async () => ({ NotesStorageOwner: (await import('./helpers/settings-ipc-fixture.js')).SettingsNotesStorage }))
import { registerIpc } from '../src/main/ipc.js'
import { ContinuousProgressLoopManager } from '@agentmux/host/continuous-progress-loop-manager'
import { ContinuousProgressLoopStore } from '@agentmux/host/continuous-progress-loop-store'

const roots: string[] = [], exec = promisify(execFile)
afterEach(async () => { ipc.failurePath = ''; ipc.statBarrier = undefined; vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true }))) })
const envelope = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: 'exact-refresh', operation: 'settings.executors.refresh' } as const

async function registered(runtimeIdentityRecovery?: Parameters<typeof registerIpc>[0]['runtimeIdentityRecovery']) {
  const root = await mkdtemp(join(tmpdir(), 'amux-refresh-main-')); roots.push(root); ipc.root = root
  await prepareSettingsIpcDirectory(root)
  const executable = join(root, 'executable'), directory = join(root, 'directory'), project = join(root, 'workspace')
  await writeFile(executable, '#!/bin/sh\n'); await chmod(executable, 0o755); await mkdir(directory)
  await mkdir(project)
  await exec('git', ['init', '-q', project])
  await writeFile(join(project, 'draft.txt'), 'Local work survives the Host outage.\n')
  const store = new ConfigStore(join(root, 'config.json'))
  const config = await store.save({ ...structuredClone(DEFAULT_CONFIG), hosts: [DEFAULT_CONFIG.hosts[0]!,
    { id: '--help', kind: 'ssh', label: 'Remote label', hostname: 'literal.invalid', user: 'saved', port: 2202 }],
    executors: { first: { label: 'Saved label', providerId: 'codex', command: executable, args: [], env: { PRIVATE_VALUE: 'do-not-expose' }, injectAgentMuxGuide: true },
      second: { label: 'Second label', providerId: 'claude', command: directory, args: [], env: {}, injectAgentMuxGuide: true } },
    workspaces: [{ id: '__scratch__', name: 'Private Topics', path: join(root, 'topics'), hostId: 'local', kind: 'folder' },
      { id: 'workspace', name: 'Local development', path: project, hostId: 'local', kind: 'folder' }] })
  // Actual Core classifier and RuntimeController owner; connection lifecycle ports are controlled.
  // The remote client below is not a real SSH Runtime and cannot establish SSH support.
  const clients = config.hosts.map(() => {
    const client = new AgentMuxClient({ store: new AgentMuxMemoryAgentSessionStore() })
    vi.spyOn(client, 'connect').mockRejectedValue(new Error('Runtime unavailable during pure executable observation')); vi.spyOn(client, 'dispose').mockResolvedValue()
    vi.spyOn(client, 'probeExecutorAvailability').mockRejectedValue(Object.assign(new Error('The semantic Host socket is unavailable.'), { code: 'CONTROL_CONNECTION_FAILED' }))
    vi.spyOn(client, 'sessionHistorySources').mockRejectedValue(Object.assign(new Error('The semantic Host socket is unavailable.'), { code: 'CONTROL_CONNECTION_FAILED' }))
    return client
  })
  const runtime = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), localRuntimeConnector)
  let initialized = false
  const prepare = vi.spyOn(runtime, 'prepare').mockImplementation(async (current): Promise<RuntimePreparation> => {
    const hosts = initialized ? [] : current.hosts.map((host, index) => ({ id: host.id,
      executionHost: new LocalExecutionHost({ id: host.id, label: host.label }), client: clients[index]!, config: host }))
    initialized = true
    return { hosts, configs: current.hosts, removedHostIds: [], reservedHostIds: [], hostSignatures: new Map(current.hosts.map(({ label: _label, ...host }) => [host.id, JSON.stringify(host)])) }
  })
  vi.spyOn(runtime, 'attach').mockReturnValue(() => {})
  vi.spyOn(store, 'get').mockResolvedValue(config)
  const sender = Object.assign(new EventEmitter(), { id: 919, isDestroyed: vi.fn(() => false), send: vi.fn(), mainFrame: { framesInSubtree: [] } })
  const progressLoops = new ContinuousProgressLoopManager(ContinuousProgressLoopStore.forUserData(root),
    async () => { throw new Error('Refresh cannot deliver progress input') }, undefined,
    async () => { throw new Error('Refresh cannot observe progress input') })
  ipc.handlers.clear(); ipc.execute = undefined
  const dispose = await registerIpc({ workbenchWindows: settingsWorkbenchWindows({ webContents: sender } as unknown as BrowserWindow), workbenchUserState: testWorkbenchUserState(), appDocumentSources: testAppDocumentSources(sender), initialConfig: await store.get(), window: { setBackgroundColor: vi.fn(), isDestroyed: () => false, webContents: sender } as unknown as BrowserWindow,
    configStore: store, runtime, progressLoops, scratchTopics: { setNameAudit: vi.fn(), normalizeDirectoryIdentities: vi.fn(async () => {}) } as unknown as ScratchTopics,
    ...(runtimeIdentityRecovery ? { runtimeIdentityRecovery } : {}) })
  expect(ipc.execute).toBeTypeOf('function'); expect(ipc.handlers.get('executors:detect')).toBeTypeOf('function')
  const invoker = { senderFrame: Reflect.get(sender as object, 'mainFrame'), sender } as unknown as IpcMainInvokeEvent
  return {  root, config, executable, directory, clients, runtime, prepare, sender, store, dispose, execute: ipc.execute!,
    invoke: (channel: string, ...args: unknown[]) => ipc.handlers.get(channel)!(invoker, ...args),
    native: (executorId: unknown, hostId: unknown) => ipc.handlers.get('executors:detect')!(invoker, executorId, hostId),
    bytes: () => readFile(store.filePath, 'utf8') }
}

describe('Executor Refresh reaches the registered Main configuration owner', () => {
  it('actual public CLI and native IPC use the same Core file fact and exact saved targets without a View', async () => {
    const f = await registered(), before = await f.bytes(), publications = f.sender.send.mock.calls.filter(([channel]) => channel === 'agentmux:config-changed').length, preparations = f.prepare.mock.calls.length
    const core = await vi.importActual<typeof import('@agentmux/core')>('@agentmux/core')
    const server = new core.AgentMuxControlServer({ execute: f.execute }, join(f.root, 'control.sock'))
    await server.start()
    const rpc = await core.connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    try {
      f.sender.isDestroyed.mockReturnValue(true)
      const result = await exec(process.execPath, [resolve('packages/core/bin/amux'), '--endpoint', `unix:${server.path}`, 'settings', 'executors', 'refresh', 'first', '--host', 'local'],
        { timeout: 5_000, env: { ...process.env, AGENTMUX_RUNTIME_DIRECTORY: f.root, AGENTMUX_ENV: undefined, AGENTMUX_AGENT_SESSION_ID: undefined, AGENTMUX_AGENT_CAPABILITY: undefined } })
      expect(JSON.parse(result.stdout).result).toEqual({ input: { executorId: 'first', providerId: 'codex', command: f.executable, environmentRevision: executorEnvironmentRevision(f.config.executors.first!.env), host: f.config.hosts[0] },
        executable: f.executable, availability: 'available' })
      expect(f.clients[0]!.probeExecutorAvailability).not.toHaveBeenCalled()
      expect(f.clients[0]!.connect).not.toHaveBeenCalled()
      f.sender.isDestroyed.mockReturnValue(false)
      const directory = await f.native('second', 'local')
      expect(directory).toEqual({ input: { executorId: 'second', providerId: 'claude', command: f.directory, environmentRevision: executorEnvironmentRevision(f.config.executors.second!.env), host: f.config.hosts[0] },
        executable: f.directory, availability: 'missing', cause: { code: 'EXECUTABLE_NOT_FILE', message: `${f.directory} is a directory; expected a regular executable file.` } })
      vi.mocked(f.clients[1]!.connect).mockRejectedValueOnce(Object.assign(new Error('Remote Runtime is not supported.'), { code: 'REMOTE_UNSUPPORTED' }))
      const remote = await rpc.call('settings.executors.refresh', { executorId: 'second', hostId: '--help' })
      expect(remote).toMatchObject({ input: { executorId: 'second', providerId: 'claude', command: f.directory, host: f.config.hosts[1] },
        availability: 'check-failed', cause: { code: 'REMOTE_UNSUPPORTED', message: 'Remote Runtime is not supported.' } })
      expect(remote).not.toHaveProperty('executable'); expect(f.clients[1]!.probeExecutorAvailability).not.toHaveBeenCalled()
      expect(JSON.stringify([directory, remote])).not.toContain('do-not-expose')
      expect(await f.bytes()).toBe(before); expect(f.prepare).toHaveBeenCalledTimes(preparations)
      expect(f.sender.send.mock.calls.filter(([channel]) => channel === 'agentmux:config-changed')).toHaveLength(publications)
    } finally { await rpc.dispose(); await server.stop(); await f.dispose() }
  })

  it('reads built-in Provider choices and saves a fresh template while the semantic Host cannot be called', async () => {
    const f = await registered()
    try {
      expect(await f.invoke('providers:templateCatalog')).toEqual(new (await import('@agentmux/core')).AgentProviderRegistry().catalog())
      const catalog = await f.invoke('providers:templateCatalog') as import('@agentmux/core').AgentCatalogEntry[]
      const provider = catalog.find(entry => entry.id === 'claude')!
      const newExecutor = { ...f.config.executors.first!, providerId: provider.id, label: 'My local template' }
      const changed = { ...f.config, executors: { ...f.config.executors, 'new-local': newExecutor } }
      await f.invoke('config:save', changed, f.config)
      expect(JSON.parse(await f.bytes()).executors['new-local']).toEqual(newExecutor)
      expect(await f.native('new-local', 'local')).toMatchObject({
        input: { executorId: 'new-local', providerId: provider.id, host: f.config.hosts[0] }, availability: 'available'
      })
      expect(await f.invoke('files:read', 'workspace', join(f.root, 'workspace', 'draft.txt'))).toMatchObject({
        status: 'read', document: { content: 'Local work survives the Host outage.\n' }
      })
      expect(await f.invoke('git:status', 'workspace')).toMatchObject({ kind: 'git-repository', hostId: 'local',
        changes: [expect.objectContaining({ path: 'draft.txt', untracked: true })] })
      for (const client of f.clients) {
        expect(client.connect).not.toHaveBeenCalled()
        expect(client.sessionHistorySources).not.toHaveBeenCalled()
        expect(client.probeExecutorAvailability).not.toHaveBeenCalled()
      }
    } finally { await f.dispose() }
  })

  it('a Host route refused before writing cannot delay the next local template edit with readback', async () => {
    const f = await registered()
    try {
      const before = await f.bytes(), readback = vi.spyOn(f.store, 'readSaved')
      f.prepare.mockRejectedValueOnce(Object.assign(new Error('The selected Host route could not be verified.'), { code: 'RUNTIME_OWNER_MISMATCH' }))
      const proposed = { ...f.config, hosts: f.config.hosts.map(host => host.kind === 'ssh' ? { ...host, hostname: 'unverified.invalid' } : host) }
      expect(await f.invoke('config:save', proposed, f.config)).toMatchObject({ ok: false })
      expect(await f.bytes()).toBe(before)
      const local = { ...f.config, executors: { ...f.config.executors, first: { ...f.config.executors.first!, label: 'Local edit' } } }
      expect(await f.invoke('config:save', local, f.config)).toMatchObject({ ok: true })
      expect(JSON.parse(await f.bytes())).toMatchObject({ hosts: f.config.hosts, executors: { first: { label: 'Local edit' } } })
      expect(readback).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it('observes the original Node after even a transport error without a code', async () => {
    const { localRuntimeRecovery } = await import('../src/main/local-runtime-recovery.js')
    const recovery = localRuntimeRecovery({ stateDirectory: '/unneeded-for-protected-observation', storePath: '/unneeded-for-protected-observation/store.json' })
    const observe = vi.spyOn(recovery, 'observeAfterStorageFailure').mockResolvedValue()
    const f = await registered(recovery)
    try {
      const timeout = new Error('Reading the original backup status is overdue.')
      vi.spyOn(f.runtime, 'readStorageRecovery').mockRejectedValue(timeout)
      await expect(f.invoke('ui:readStorageRecovery')).rejects.toBe(timeout)
      expect(observe).toHaveBeenCalledOnce()
    } finally { await f.dispose() }
  })

  it('preserves actual Core unknown I/O cause and missing facts without configuration publication', async () => {
    const f = await registered(), before = await f.bytes(), publications = f.sender.send.mock.calls.filter(([channel]) => channel === 'agentmux:config-changed').length
    try {
      ipc.failurePath = f.executable
      expect(await f.execute({ ...envelope, executorId: 'first', hostId: 'local' })).toMatchObject({
        availability: 'check-failed', executable: f.executable, cause: { code: 'EIO', message: 'controlled executable I/O failure' }
      })
      ipc.failurePath = ''; await rm(f.executable)
      expect(await f.native('first', 'local')).toMatchObject({ availability: 'missing', executable: f.executable })
      expect(await f.bytes()).toBe(before); expect(f.sender.send.mock.calls.filter(([channel]) => channel === 'agentmux:config-changed')).toHaveLength(publications)
    } finally { await f.dispose() }
  })

  it('captures committed command before an await and takes later commands from the sole current owner', async () => {
    const f = await registered()
    let release!: () => void
    const held = new Promise<void>(done => { release = done })
    ipc.statBarrier = held
    const pending = f.execute({ ...envelope, executorId: 'first', hostId: 'local' })
    try {
      const changed: AppConfig = { ...f.config, executors: { ...f.config.executors, first: { ...f.config.executors.first!, command: f.directory } } }
      await ipc.handlers.get('config:save')!({ senderFrame: Reflect.get(f.sender as object, 'mainFrame'), sender: f.sender } as unknown as IpcMainInvokeEvent, changed, f.config)
      release()
      const observed = await pending
      expect(observed, JSON.stringify(observed)).toMatchObject({ input: { executorId: 'first', command: f.executable }, executable: f.executable, availability: 'available' })
      expect(await f.execute({ ...envelope, executorId: 'first', hostId: 'local' })).toMatchObject({ input: { executorId: 'first', command: f.directory },
        executable: f.directory, availability: 'missing', cause: { code: 'EXECUTABLE_NOT_FILE' } })
      expect(f.clients[0]!.probeExecutorAvailability).not.toHaveBeenCalled()
    } finally { release(); await pending; await f.dispose() }
  })

  it('rejects unknown exact IDs and invalid IPC input before probing; never guesses a label or local target', async () => {
    const f = await registered(), before = await f.bytes()
    try {
      for (const target of [{ executorId: 'Saved label', hostId: 'local' }, { executorId: 'first', hostId: 'Remote label' },
        { executorId: 'unknown', hostId: 'local' }, { executorId: 'first', hostId: 'unknown' }]) {
        await expect(f.execute({ ...envelope, ...target } as AgentMuxControlSettingsExecutorRefreshRequest)).rejects.toMatchObject({ code: 'SETTING_RESOURCE_NOT_FOUND' })
      }
      for (const pair of [[null, 'local'], ['first', 1], ['', 'local']]) await expect(f.native(...pair as [unknown, unknown])).rejects.toMatchObject({ code: 'INVALID_SETTING_VALUE' })
      expect(f.clients).toHaveLength(2)
      expect(f.clients.map(client => vi.mocked(client.probeExecutorAvailability).mock.calls)).toEqual([[], []])
      expect(await f.bytes()).toBe(before)
    } finally { await f.dispose() }
  })
})
