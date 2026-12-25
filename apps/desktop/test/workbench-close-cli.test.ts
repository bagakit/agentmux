// @vitest-environment happy-dom
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import type * as Core from '@agentmux/core'
let core: typeof import('@agentmux/core')
import { act, createElement, createRef, Fragment } from 'react'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { webcrypto, createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { build } from '../../../packages/core/node_modules/esbuild/lib/main.js'
import { createWorkspaceLayout, moveTabToNewGroup, regionIds } from '@agentmux/layout'
import { activateRuntime } from '../../../packages/core/node_modules/@ctxmux/sdk/dist/index.js'
import { ObjectCliProbe, objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { providerCatalogReader, historySourcesReader } from './helpers/startup-observation-api-fixture.js'
import type { AppConfig, SessionSnapshot } from '../src/shared/contracts.js'
import { monacoKeybindingConstants } from './helpers/editor-pane-store.js'
import { deferred } from './helpers/deferred.js'

vi.mock('electron', () => ({ app: { getPath: () => '/private-unused' } }))
const sourceEditor = vi.hoisted(() => ({ mount: null as ((editor: any, monaco: any) => void) | null }))
vi.mock('../src/renderer/src/monaco', () => ({}))
vi.mock('@monaco-editor/react', () => ({ default: ({ onMount, value, path }: { onMount: typeof sourceEditor.mount; value: string; path: string }) => { sourceEditor.mount = onMount; return process.env.AGENTMUX_WORKBENCH_CLOSE_VISUAL_DOM ? createElement('textarea', { 'data-isolated-monaco-paint': path, readOnly: true, value, style: { width: '100%', height: '180px' } }) : null } }))
const nativeBranch = process.env.AGENTMUX_WORKBENCH_CLOSE_NATIVE === '1'
const restartMode = process.env.AGENTMUX_WORKBENCH_CLOSE_RESTART
const interruptedClose = process.env.AGENTMUX_SOURCE_CLOSE_INTERRUPTED === '1'
const business = nativeBranch && !restartMode
const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  const failures: unknown[] = []
  for (const close of cleanup.splice(0).reverse()) try { await close() } catch (error) { failures.push(error) }
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals()
  if (failures.length) throw new AggregateError(failures, 'Private workbench close cleanup failed.')
})

it.runIf(!nativeBranch)('executes the shipping persistence branch in an isolated product-consumer process', async () => {
  const result = await new Promise<{ code: number | null; text: string }>((yes, no) => {
    const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'apps/desktop/test/vitest.workbench-close.config.mts'], {
      cwd: resolve(import.meta.dirname, '../../..'), env: { ...process.env, AGENTMUX_WORKBENCH_CLOSE_NATIVE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let text = ''; const timer = setTimeout(() => { child.kill('SIGKILL'); no(Error('Private workbench consumer process deadline.')) }, 180_000)
    child.stdout.on('data', b => { text += b }); child.stderr.on('data', b => { text += b })
    child.once('error', no); child.once('close', code => { clearTimeout(timer); yes({ code, text }) })
  })
  expect(result.code, result.text).toBe(0)
  if (process.env.AGENTMUX_WORKBENCH_CLOSE_CONSUMER_LOG) await writeFile(process.env.AGENTMUX_WORKBENCH_CLOSE_CONSUMER_LOG, result.text)
  expect(result.text).toMatch(/[1-9]\d* passed/)
}, 190_000)

async function fixture(options: { originalSource?: boolean; unplacedAgent?: boolean } = {}) {
  vi.resetModules(); window.localStorage.clear(); vi.stubGlobal('crypto', webcrypto)
  const root = process.env.AGENTMUX_WORKBENCH_CLOSE_ROOT ?? await mkdtemp(join(tmpdir(), 'wc-'))
  if (!restartMode) cleanup.push(() => rm(root, { recursive: true, force: true }))
  const env = objectCliEnvironment(root)
  for (const [key, value] of Object.entries(env)) if (key.startsWith('AGENTMUX_')) vi.stubEnv(key, value!)
  // The outer restart driver loads neither a second Core nor a second Renderer
  // graph. Real product owners load only inside their Native consumer process.
  core = await import('@agentmux/core')
  const [{ AgentMuxSpatialStateStore }, { startAgentMuxHost }, { RuntimeController },
    { connectDesktopAgentMuxHost }, { desktopRpcMethods },
    { WorkbenchUserStateStore }, { DesktopControlIpcBridge }, { createDesktopWorkbenchCloseOwner }] = await Promise.all([
    import('@agentmux/core/spatial-state'), import('../../host/src/host.js'), import('../src/main/runtime-controller.js'),
    import('../src/main/desktop-host.js'), import('../src/main/desktop-rpc-exposure.js'), import('../src/main/workbench-user-state.js'),
    import('../src/main/control-ipc-bridge.js'), import('../src/main/workbench-close-owner.js')
  ])
  await mkdir(join(root, 'state/ctxmux'), { recursive: true, mode: 0o700 })
  const native = await activateRuntime({ executable: resolve('packages/core/vendor/ctxmux', `${process.platform}-${process.arch}`, 'bin/ctxmuxd'),
    socketPath: join(root, 'ctxmux.sock'), stateDir: join(root, 'state/ctxmux'), childDisposition: { mode: 'detached', stderr: 'pipe' } })
  expect(native.spawned).toBe(!restartMode); cleanup.push(() => native.dispose({ shutdown: !restartMode }))
  const agentStore = new core.AgentMuxFileAgentSessionStore(join(root, 'sessions.json'))
  const paths = { store: agentStore, socketPath: join(root, 'control.sock'), desktopSocketPath: join(root, 'desktop.sock'), mobileBuildDirectory: join(root, 'absent-mobile') }
  const host = await startAgentMuxHost(paths); cleanup.push(() => host.dispose()); await host.client.connect()
  const program = "process.stdin.setRawMode(true);process.stdin.resume();process.stdin.on('data',d=>process.stdout.write(d));process.stdout.write('READY')"
  const saved = restartMode === 'reader' ? JSON.parse(await readFile(join(root, 'original-process-facts.json'), 'utf8')) : null
  const run = saved?.run ?? await host.client.createTerminal({ command: process.execPath, args: ['-e', program], workspacePath: root, createOperationId: 'close-raw' })
  const other = saved?.other ?? await host.client.createTerminal({ command: process.execPath, args: ['-e', program], workspacePath: root, createOperationId: 'healthy-agent' })
  const capability = saved?.capability ?? core.issueAgentCapability(), agent: Core.AgentMuxStoredAgentSession = saved?.agent ?? { kind: 'agent', agentSessionId: 'healthy-agent', providerId: 'codex', executorId: 'codex', hostId: 'local', workspacePath: root,
    run: { runId: other.runId }, retiredRuns: [], hookBindingId: 'private-hook', hookToken: 'private-token', capabilityHash: core.hashAgentCapability(capability), createdAt: 1, updatedAt: 1 }
  if (!saved) await agentStore.compareAndSwap(null, agent)
  if (restartMode === 'writer') await writeFile(join(root, 'original-process-facts.json'), JSON.stringify({ run, other, capability, agent, pid: process.pid }))
  const inner = host.client as unknown as { registry: { load(hostId: string): Promise<void> }; kernel: { stop: (...a: any[]) => Promise<any> } }
  await inner.registry.load('local')
  const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private close' }], executors: {},
    workspaces: [{ id: 'W', name: 'Private close', hostId: 'local', path: root, kind: 'folder' }], appearance: { terminalTheme: 'graphite' },
    browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
  const runtime = new RuntimeController(agentStore, connectDesktopAgentMuxHost)
  runtime.commit(await runtime.prepare(config)); cleanup.push(() => runtime.dispose())
  const { useAppStore: store, prepareRendererUpdate } = await import('../src/renderer/src/store.js')
  const { api } = await import('../src/renderer/src/lib/api.js')
  const { createWorkbenchTab, addWorkbenchRegion, documentKey } = await import('../src/renderer/src/lib/workbench-tabs.js')
  const { desktopSpatialGraph } = await import('../src/renderer/src/lib/desktop-spatial-state.js')
  const sessions = (await runtime.snapshot(config)).sessions
  expect(sessions.some(s => s.control.kind === 'terminal' && s.control.run.runId === run.runId)).toBe(true)
  const raw = sessions.find(s => s.control.kind === 'terminal' && s.control.run.runId === run.runId)!
  const original = sessions.find(s => s.control.kind === 'agent' && s.control.agentSessionId === agent.agentSessionId)!
  expect(original).toBeTruthy()
  const tab = addWorkbenchRegion(createWorkbenchTab('target-tab', { regionId: 'raw-region', kind: 'terminal', phase: 'attached', workspaceId: 'W', sessionId: raw.id }),
    'raw-region', 'right', { regionId: 'file-region', kind: 'file', workspaceId: 'W', path: 'draft.txt' })!
  const healthy = createWorkbenchTab('healthy-tab', { regionId: 'healthy-region', kind: 'agent', phase: 'attached', workspaceId: 'W', sessionId: original.id })
  const key = documentKey('W', 'draft.txt')
  if (!saved) store.setState({ config, tabs: { [tab.id]: tab, [healthy.id]: healthy }, layouts: { W: createWorkspaceLayout('G', options.unplacedAgent ? [tab.id] : [tab.id, healthy.id]) }, sessions,
    activeWorkspaceId: 'W', loading: false, documents: { [key]: { path: 'draft.txt', content: 'Original unsaved content', revision: 'original-file-revision' } },
    dirtyDocuments: { [key]: true }, documentGenerations: { [key]: 1 }, agentComposerDrafts: { 'healthy-region': 'Original unsent Agent draft' } })
  else store.setState({ config, sessions, loading: false })
  const spatial = new AgentMuxSpatialStateStore(options.originalSource ? undefined : join(root, 'spatial.json'))
  if (!saved) await spatial.commit({ expectedRevision: 0, graph: desktopSpatialGraph(store.getState(), []) })
  const user = new WorkbenchUserStateStore(join(root, 'user.json'))
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => user.read())
  vi.spyOn(api.ui, 'importWorkbenchState').mockImplementation(value => user.importIfAbsent(value))
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(value => user.write(value))
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions, timelines: {}, recoveryCandidates: [] })
  vi.spyOn(api.sessions, 'stop').mockImplementation((control, operationId) => runtime.stopSession(control, operationId))
  vi.spyOn(api.sessions, 'refresh').mockImplementation(async control => sessions.find(s => s.control.kind === control.kind && (control.kind === 'agent' ? s.control.kind === 'agent' && s.control.agentSessionId === control.agentSessionId : s.control.kind === 'terminal' && s.control.runId === control.runId))!)
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.spatial, 'read').mockImplementation(() => spatial.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(value => spatial.commitLayout(value))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => spatial.subscribe(listener))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(values => spatial.retainDisplayLabels(values))
  const arranged = store.getState(), dispose = await store.getState().initialize(); cleanup.push(async () => dispose())
  if (!saved) { store.setState(arranged, true); await prepareRendererUpdate('quit') }
  let bridge: InstanceType<typeof DesktopControlIpcBridge>
  bridge = new DesktopControlIpcBridge({ isAvailable: () => true, sendCancellation: () => {}, sendRequest(request) {
    if (!request.operation.startsWith('workbench.close.')) throw Error('Unexpected private Renderer request')
    void store.getState().executeWorkbenchClose(request as import('../src/shared/workbench-close-control.js').WorkbenchCloseRendererRequest).then(result => {
      bridge.accept({ requestId: request.requestId, ok: true, result })
    }, error => { bridge.accept({ requestId: request.requestId, ok: false, error: { code: 'CONTROL_FAILED', message: error.message, cause: { code: error.code ?? 'CONTROL_UNAVAILABLE', message: error.message } } }) })
  } }); cleanup.push(async () => bridge.dispose())
  const browserClose = vi.fn(async (_id: string) => {})
  const authority = { ownerId: core.spaceCloseDigest(user.path), endpoint: 'private-desktop', documentGeneration: 'private-renderer-generation' }
  let owner = createDesktopWorkbenchCloseOwner({ store: user, bridge, authority: () => authority, runtime, closeBrowser: browserClose })
  const server = new core.AgentMuxControlServer({ socketPath: paths.desktopSocketPath, exposedMethods: desktopRpcMethods(), forwardingPeer: { authoritySocketPath: paths.socketPath },
    coreClients: () => [{ hostId: 'local', client: host.client }], spaceClose: { call: (method, input, context) => owner.call(method, input, context) },
    execute: request => store.getState().executeControl(request),
    callOriginalCore: (_host, method, params, context) => runtime.callOriginalCore('local', method, params, context) })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await core.connectAgentMuxRpc({ endpoint: { transport: 'unix', path: paths.socketPath } }); cleanup.push(() => rpc.dispose())
  const managed = await core.connectAgentMuxRpc({ endpoint: { transport: 'unix', path: paths.socketPath }, credentials: { agentSessionId: agent.agentSessionId, capability } }); cleanup.push(() => managed.dispose())
  const cliEnv = objectCliEnvironment(root, { AGENTMUX_RPC_ENDPOINT: `unix:${paths.socketPath}` })
  const cli = (action: string, input: unknown) => runCompiledObjectCli(['space', 'close', action, '--input', '-'], cliEnv, JSON.stringify(input), 20_000)
  const prepare = (operationId: string) => cli('prepare', { operationId, target: { kind: 'tab-occurrence', displayWorkspaceId: 'W', groupId: 'G', tabId: tab.id }, keepAgentSessions: false })
  const stops = vi.spyOn(inner.kernel, 'stop')
  return { root, host, native, run, agent, other, store, api, user, spatial, runtime, key, cli, prepare, rpc, managed, stops, browserClose, authority,
    reopenOwner: () => { owner = createDesktopWorkbenchCloseOwner({ store: user, bridge, authority: () => authority, runtime, closeBrowser: browserClose }) },
    prepared: (value: { code: number | null; stdout: string; stderr: string }) => { expect(value.code, value.stderr || value.stdout).toBe(0); return JSON.parse(value.stdout).result.operation as Core.SpaceCloseReceipt },
    apply: (record: Core.SpaceCloseReceipt) => cli('apply', { operationId: record.operationId, expectedPlanDigest: record.planDigest, decisions: core.spaceCloseDecisions(record.plan) }) }
}

async function fileObservationFixture(f: CloseFixture) {
  const { FileObservationRegistry } = await import('../src/main/file-observation-registry.js')
  const { documentKey } = await import('../src/renderer/src/lib/workbench-tabs.js')
  const observations = new FileObservationRegistry()
  cleanup.push(() => observations.dispose())
  const release = vi.fn(async () => {}), start = vi.fn(async () => release)
  const observe = vi.spyOn(f.api.files, 'observe').mockImplementation((workspaceId, path, reportUnsupported) =>
    observations.observe(documentKey(workspaceId, path), start, reportUnsupported))
  const unobserve = vi.spyOn(f.api.files, 'unobserve').mockImplementation((workspaceId, path) =>
    observations.unobserve(documentKey(workspaceId, path)))
  return { observe, unobserve, start, release }
}

it.runIf(business).each(['close Main', 'close Source', 'discard removed Source'] as const)('releases native file observation only with its final consumer after %s', async action => {
  const sourceFirst = action !== 'close Main'
  const f = await fixture()
  const [{ createWorkbenchTab, documentKey, fileDocumentKey }, { fileSourceWorkspaceId }] = await Promise.all([
    import('../src/renderer/src/lib/workbench-tabs.js'),
    import('../src/renderer/src/lib/file-source-workspace.js')
  ])
  const workspace = f.store.getState().config!.workspaces[0]!, path = 'same-name.txt'
  const local = { kind: 'file' as const, workspaceId: workspace.id, path, regionId: 'main-file' }
  const sourceResource = { hostId: 'local', workspaceId: 'source-workspace', workspacePath: join(f.root, 'foreign-source') }
  const sourceDocument = { path, content: 'Independent Source', revision: 'source-revision', readSource: {
    target: { hostId: 'source-host', expectedRuntimeId: 'original-runtime' },
    resource: { ...sourceResource, zoneId: 'source-zone', zonePath: sourceResource.workspacePath, path },
    query: { zoneId: 'source-zone', path, expectedResource: sourceResource }
  } }
  const source = { ...local, regionId: 'source-file', documentScope: fileSourceWorkspaceId(workspace.id, sourceDocument.readSource, path) }
  const localKey = fileDocumentKey(local), sourceKey = fileDocumentKey(source)
  const tabs = [createWorkbenchTab('local-file-tab', local), createWorkbenchTab('source-file-tab', source)]
  f.store.setState(state => ({
    tabs: { ...state.tabs, ...Object.fromEntries(tabs.map(tab => [tab.id, tab])) },
    layouts: { W: createWorkspaceLayout('G', [...state.layouts.W!.groups[0]!.tabOrder, ...tabs.map(tab => tab.id)]) },
    documents: { ...state.documents, [sourceKey]: sourceDocument }
  }))
  await writeFile(join(f.root, path), 'Original Main file')
  const { observe, unobserve, release } = await fileObservationFixture(f)
  vi.spyOn(f.api.files, 'read').mockImplementation(async (_workspaceId, filePath) => ({
    status: 'read', document: { path: filePath, content: await readFile(join(f.root, filePath), 'utf8'), revision: 'main-revision' }
  }))
  await f.store.getState().attachPersistedFileDocument(workspace.id, path, { tabId: tabs[0]!.id, surface: local })
  expect(observe).toHaveBeenCalledExactlyOnceWith(workspace.id, path, true)
  expect(f.store.getState().documents[localKey]?.content).toBe('Original Main file')
  const close = async (tabId: string) => {
    const prepared = (await f.rpc.call('space.close.prepare', { operationId: 'observer-close-' + tabId,
      target: { kind: 'tab-occurrence', displayWorkspaceId: workspace.id, groupId: 'G', tabId }, keepAgentSessions: true })).operation!
    const applied = await f.rpc.call('space.close.apply', { operationId: prepared.operationId,
      expectedPlanDigest: prepared.planDigest, decisions: core.spaceCloseDecisions(prepared.plan) })
    expect(applied.operation).toMatchObject({ outcome: 'applied', clientProjection: { applied: true } })
    expect(f.store.getState().tabs[tabId]).toBeUndefined()
  }

  if (action === 'discard removed Source') {
    f.store.setState(state => ({ documentIssues: { ...state.documentIssues, [sourceKey]: { kind: 'deleted' } } }))
    await f.store.getState().reloadDocument(tabs[1]!.id, source.regionId)
    expect(f.store.getState().tabs[tabs[1]!.id]).toBeUndefined()
    expect(f.store.getState().layouts[workspace.id]!.groups[0]!.tabOrder).not.toContain(tabs[1]!.id)
  } else await close(tabs[sourceFirst ? 1 : 0]!.id)
  expect(release).toHaveBeenCalledTimes(sourceFirst ? 0 : 1)
  expect(f.store.getState().documents[sourceFirst ? localKey : sourceKey]?.content).toBe(sourceFirst ? 'Original Main file' : sourceDocument.content)
  await close(tabs[sourceFirst ? 0 : 1]!.id)
  expect(unobserve).toHaveBeenCalledExactlyOnceWith(workspace.id, path)
  expect(release).toHaveBeenCalledTimes(1)
  expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
  if (action !== 'discard removed Source') return

  const pendingPath = 'pending-native.txt'
  await writeFile(join(f.root, pendingPath), 'Pending Main file')
  let finishRead!: () => void
  let enteredRead!: () => void
  const reading = new Promise<void>(resolve => { enteredRead = resolve })
  const hold = new Promise<void>(resolve => { finishRead = resolve })
  cleanup.push(async () => finishRead())
  vi.mocked(f.api.files.read).mockImplementationOnce(async (_workspaceId, filePath) => {
    enteredRead()
    await hold
    return { status: 'read', document: { path: filePath, content: await readFile(join(f.root, filePath), 'utf8'), revision: 'pending-revision' } }
  })
  const releaseAux = f.store.getState().observeNoteFile({
    workspaceId: workspace.id, hostId: workspace.hostId, workspacePath: workspace.path, path: pendingPath, noteId: 'pending-note'
  }, 'temporary-reader', false)
  const opening = f.store.getState().openFile(pendingPath, 'G', undefined, workspace.id)
  await Promise.race([reading, opening])
  expect(observe).toHaveBeenLastCalledWith(workspace.id, pendingPath, true)
  releaseAux()
  expect(unobserve).toHaveBeenCalledTimes(1)
  finishRead()
  expect(await opening).toBe(true)
  expect(f.store.getState().documents[documentKey(workspace.id, pendingPath)]?.content).toBe('Pending Main file')
  const opened = Object.values(f.store.getState().tabs).find(tab =>
    Object.values(tab.regions).some(region => region.kind === 'file' && region.workspaceId === workspace.id && region.path === pendingPath))
  if (!opened) throw new Error('Expected the opened File Region')
  await close(opened.id)
  expect(unobserve).toHaveBeenLastCalledWith(workspace.id, pendingPath)
  expect(release).toHaveBeenCalledTimes(2)
}, 60_000)

const placedClose = { kind: 'tab-occurrence', displayWorkspaceId: 'W', groupId: 'G', tabId: 'healthy-tab' } as const
const placedDraft = { regionId: 'placed-draft', kind: 'file', workspaceId: 'W', path: 'placed-draft.txt' } as const
const placedOperation = 'close-original-group'
type CloseFixture = Awaited<ReturnType<typeof fixture>>

async function expectMovedWorkface(f: CloseFixture) {
  const { documentKey } = await import('../src/renderer/src/lib/workbench-tabs.js')
  const key = documentKey('W', placedDraft.path), state = f.store.getState()
  const graph = (await f.spatial.read())!.graph, tab = state.tabs[placedClose.tabId]!
  for (const layout of [graph.layouts.W!, state.layouts.W!]) {
    expect(layout.groups.find(g => g.id === 'G')?.tabOrder).toEqual(['target-tab'])
    expect(layout.groups.find(g => g.id === 'G2')?.tabOrder).toEqual(['anchor', placedClose.tabId])
  }
  const retained = ['healthy-region', placedDraft.regionId]
  expect(graph.tabs.find(t => t.tabId === placedClose.tabId)?.regionIds).toEqual(retained)
  expect(graph.regions.find(r => r.regionId === 'healthy-region')).toMatchObject({
    tabId: placedClose.tabId, kind: 'agent', agentSessionId: f.agent.agentSessionId, runId: f.other.runId
  })
  expect(regionIds(tab.layout.root)).toEqual(retained)
  expect(tab.regions[placedDraft.regionId]).toMatchObject(placedDraft)
  const session = state.sessions.find(s => s.control.kind === 'agent' && s.control.agentSessionId === f.agent.agentSessionId)
  expect(session?.control.run.runId).toBe(f.other.runId)
  expect(tab.regions['healthy-region']).toMatchObject({ kind: 'agent', sessionId: session!.id })
  for (const owner of [state, JSON.parse((await f.user.read())!).state]) {
    expect(owner.documents[key]).toMatchObject({ path: placedDraft.path, content: 'Original unsaved draft', revision: 'draft-file' })
    expect(owner.dirtyDocuments[key]).toBe(true)
  }
  const receipt = (await f.rpc.call('space.close.inspect', { operationId: placedOperation })).operation
  expect(receipt).toMatchObject({
    outcome: 'partial', plan: { target: placedClose }, resources: [],
    clientProjection: { applied: false, removedRegions: [], retainedRegions: retained, save: { layoutApplied: false, diskDurability: 'confirmed' } },
    spatialContribution: { save: { layoutApplied: false, diskDurability: 'confirmed', reason: expect.stringContaining('A new position was saved') } }
  })
  expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
}

async function delayFileSaveReply(f: CloseFixture, path: string) {
  const { OrdinaryWorkspaceFiles, revisionFor } = await import('@agentmux/host/ordinary-files')
  const workspace = f.store.getState().config!.workspaces[0]!, files = new OrdinaryWorkspaceFiles()
  const baseline = Buffer.from('Saved before local edits')
  await writeFile(join(f.root, path), baseline)
  const written = deferred<void>(), release = deferred<void>()
  let saving: Promise<void> | undefined, revision: string | undefined
  cleanup.push(async () => { release.resolve(); await saving })
  const writes = vi.spyOn(f.api.files, 'write').mockImplementation(async (workspaceId, input) => {
    if (workspaceId !== workspace.id || input.path !== path) throw Error('Unexpected file save target')
    const result = await files.write(workspace, input)
    if (result.status === 'written') revision = result.revision
    written.resolve()
    await release.promise
    return result
  })
  return {
    baseline: revisionFor(baseline),
    async start(tabId: string, regionId: string) {
      saving = f.store.getState().saveDocument(tabId, regionId)
      await Promise.race([written.promise, saving])
    },
    async receive(key: string) {
      expect(writes).toHaveBeenCalledTimes(1)
      expect(revision).toBeTruthy()
      expect(await readFile(join(f.root, path), 'utf8')).toBe('Original unsaved draft')
      expect(f.store.getState().savingDocuments[key]).toBe(true)
      release.resolve()
      await saving
      const state = f.store.getState()
      expect(state.savingDocuments[key]).not.toBe(true)
      expect(state.documents[key]?.revision).toBe(revision)
      expect(state.dirtyDocuments[key]).not.toBe(true)
      expect(state.documentIssues[key]).toBeUndefined()
    }
  }
}

async function closeFileTab(f: CloseFixture, placed: boolean, change: 'placement' | 'draft' | 'observation' | 'saving' | 'failure' | 'none') {
  const { addWorkbenchRegion, createWorkbenchTab, documentKey } = await import('../src/renderer/src/lib/workbench-tabs.js')
  const { reduceDocumentRead, reduceFileDocumentContent } = await import('../src/renderer/src/lib/file-workbench-state.js')
  const file = placed ? placedDraft : { ...placedDraft, regionId: 'unplaced-draft', path: 'unplaced-draft.txt' }
  const { path, regionId } = file, key = documentKey('W', path)
  const saving = change === 'saving' ? await delayFileSaveReply(f, path) : null
  const target = placed ? placedClose : { kind: 'unplaced-tab' as const, workspaceId: 'W', tabId: 'healthy-tab' }
  const anchor = createWorkbenchTab('anchor', { kind: 'launcher', workspaceId: 'W', regionId: 'anchor-region' })
  f.store.setState(state => ({
    tabs: { ...state.tabs, ...(placed ? { [anchor.id]: anchor } : {}),
      [target.tabId]: addWorkbenchRegion(state.tabs[target.tabId]!, 'healthy-region', 'right', file) },
    ...(placed ? { layouts: { W: moveTabToNewGroup(createWorkspaceLayout('G', ['target-tab', target.tabId, anchor.id]),
      anchor.id, 'G', 'G', 'right', 'G2') } } : {}),
    documents: { ...state.documents, [key]: { path, content: 'Original unsaved draft', revision: saving?.baseline ?? 'draft-file' } },
    dirtyDocuments: { ...state.dirtyDocuments, [key]: true }
  }))
  await f.store.getState().retryWorkbenchSave()
  const operationId = placed ? placedOperation : 'race-placement-close'
  const prepared = f.prepared(await f.cli('prepare', { operationId, target, keepAgentSessions: true }))
  expect(prepared.plan.projection).toMatchObject({ closesView: true, otherOccurrences: [], resources: [],
    drafts: [{ document: { path }, regionIds: [regionId] }] })
  const commits = vi.mocked(f.api.spatial.commit), write = commits.getMockImplementation()!
  const stops = f.stops.mock.calls.length
  const before = f.store.getState()
  const { observe, unobserve, start, release } = await fileObservationFixture(f)
  if (placed && change === 'draft') await f.api.files.observe('W', path, true)
  let attemptedRemoval = false, bindingSaved = false
  commits.mockImplementation(async input => {
    if (!attemptedRemoval && !input.graph.tabs.some(tab => tab.tabId === target.tabId)) {
      attemptedRemoval = true
      if (change === 'placement') {
        const groupId = placed ? 'G2' : 'G'
        const bound = await f.spatial.bind({ kind: 'tab-group', displayWorkspaceId: 'W', groupId, tabId: target.tabId }, false)
        bindingSaved = bound.graph.layouts.W!.groups.find(g => g.id === groupId)!.tabOrder.includes(target.tabId)
      } else if (change === 'draft') {
        // The editor's original document can still receive input while the original spatial write is in flight.
        f.store.setState(state => reduceFileDocumentContent(state, 'W', path, 'Later draft'))
      } else if (change === 'observation') {
        // Reading the unchanged disk revision advances only the observation of this dirty file.
        f.store.setState(state => reduceDocumentRead(state, 'W', path, {
          status: 'read', document: { path, revision: 'draft-file', content: 'Saved file before local edits' }
        }))
      } else if (saving) await saving.start(target.tabId, regionId)
    }
    if (change === 'failure') throw Error('Private spatial owner disconnected')
    return write(input)
  })
  const reply = await f.apply(prepared)
  expect(attemptedRemoval).toBe(true)
  expect(f.stops).toHaveBeenCalledTimes(stops)
  expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
  expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
  if (change === 'failure') {
    expect(reply.code).toBe(1)
    expect((await f.rpc.call('space.close.inspect', { operationId })).operation).toMatchObject({
      outcome: 'unknown', clientProjection: { applied: false, removedRegions: [], retainedRegions: ['healthy-region', regionId], save: { diskDurability: 'confirmed' } },
      spatialContribution: { save: { diskDurability: 'unconfirmed', reason: expect.stringContaining('Private spatial owner disconnected') } }
    })
    const expectOriginalWorkface = async () => {
      const state = f.store.getState(), graph = (await f.spatial.read())!.graph
      for (const layout of [state.layouts.W!, graph.layouts.W!]) {
        expect(layout.groups.find(g => g.id === 'G')?.tabOrder).toEqual(['target-tab', target.tabId])
        expect(layout.groups.find(g => g.id === 'G2')?.tabOrder).toEqual(['anchor'])
      }
      const tab = state.tabs[target.tabId]
      expect(tab?.layout).toEqual(before.tabs[target.tabId]!.layout)
      expect(tab?.regions[regionId]).toMatchObject(file)
      expect(tab?.regions['healthy-region']).toMatchObject(before.tabs[target.tabId]!.regions['healthy-region']!)
      expect(graph.tabs.find(t => t.tabId === target.tabId)?.regionIds).toEqual(['healthy-region', regionId])
      expect(graph.regions.find(r => r.regionId === 'healthy-region')).toMatchObject({
        tabId: target.tabId, agentSessionId: f.agent.agentSessionId, runId: f.other.runId
      })
      for (const owner of [state, JSON.parse((await f.user.read())!).state]) {
        expect(owner.documents[key]).toMatchObject({ path, content: 'Original unsaved draft', revision: 'draft-file' })
        expect(owner.dirtyDocuments[key]).toBe(true)
      }
      expect(unobserve).not.toHaveBeenCalledWith('W', path)
      expect(f.stops).toHaveBeenCalledTimes(stops)
      expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
    }
    await expectOriginalWorkface()
    // A request to retry storage does not authorize another close.
    commits.mockImplementation(write)
    await f.store.getState().retryWorkbenchSave()
    expect(f.store.getState().workbenchSaveWarning).toBeNull()
    await expectOriginalWorkface()
    expect((await f.rpc.call('space.close.inspect', { operationId })).operation?.outcome).toBe('unknown')
    return
  }
  commits.mockImplementation(write)
  if (saving) {
    expect(f.prepared(reply)).toMatchObject({ outcome: 'applied', clientProjection: {
      applied: true, removedRegions: ['healthy-region', regionId], retainedRegions: [] } })
    expect(f.store.getState().tabs[target.tabId]).toBeUndefined()
    await saving.receive(key)
    expect(unobserve).toHaveBeenCalledExactlyOnceWith('W', path)
    return
  }
  if (change === 'none') {
    expect(f.prepared(reply)).toMatchObject({ outcome: 'applied', diskDurability: 'confirmed',
      clientProjection: { applied: true, removedRegions: ['healthy-region', regionId], retainedRegions: [] } })
    expect((await f.spatial.read())!.graph.tabs.some(tab => tab.tabId === target.tabId)).toBe(false)
    expect(f.store.getState().tabs[target.tabId]).toBeUndefined()
    for (const owner of [f.store.getState(), JSON.parse((await f.user.read())!).state]) {
      expect(owner.documents[key]).toBeUndefined()
      expect(owner.dirtyDocuments[key]).toBeUndefined()
      expect(owner.documents[f.key]?.content).toBe('Original unsaved content')
    }
    expect(unobserve).toHaveBeenCalledExactlyOnceWith('W', path)
    return
  }
  if (change === 'draft' || change === 'observation') {
    expect(unobserve).toHaveBeenCalledExactlyOnceWith('W', path)
    expect(f.prepared(reply)).toMatchObject({ outcome: 'applied', clientProjection: { applied: true, removedRegions: ['healthy-region', regionId] } })
    const state = f.store.getState()
    if (change === 'observation') {
      expect(state.documentObservationGenerations[key]).toBe((before.documentObservationGenerations[key] ?? 0) + 1)
      expect(state.documentGenerations[key]).toBe(before.documentGenerations[key])
      expect(state.documentIssues[key]).toEqual(before.documentIssues[key])
      expect(state.documents[key]).toEqual(before.documents[key])
    }
    for (const owner of [state, JSON.parse((await f.user.read())!).state]) {
      expect(owner.documents[key]?.content).toBe(change === 'draft' ? 'Later draft' : 'Original unsaved draft')
      expect(owner.dirtyDocuments[key]).toBe(true)
    }
    if (placed && change === 'draft') {
      expect(release).toHaveBeenCalledTimes(1)
      expect(state.tabs[target.tabId]).toBeUndefined()
      vi.spyOn(f.api.files, 'read').mockResolvedValue({ status: 'read',
        document: { path, revision: 'draft-file', content: 'Saved file before local edits' } })
      expect(await state.openFile(path, 'G', undefined, 'W')).toBe(true)
      const reopened = f.store.getState()
      const view = Object.values(reopened.tabs).find(tab => Object.values(tab.regions).some(
        surface => surface.kind === 'file' && surface.workspaceId === 'W' && surface.path === path))
      expect(reopened.layouts.W!.groups.find(group => group.id === 'G')?.tabOrder).toContain(view?.id)
      expect(reopened.documents[key]).toMatchObject({ path, revision: 'draft-file', content: 'Later draft' })
      expect(reopened.dirtyDocuments[key]).toBe(true)
      expect(observe.mock.calls.map(([workspace, file]) => [workspace, file])).toEqual([['W', path], ['W', path]])
      expect(start).toHaveBeenCalledTimes(2)
      expect(release).toHaveBeenCalledTimes(1)
      expect(unobserve).toHaveBeenCalledExactlyOnceWith('W', path)
    }
    return
  }
  expect(reply.code).toBe(1)
  expect(bindingSaved).toBe(true)
  expect(unobserve).not.toHaveBeenCalledWith('W', path)
  if (placed) return expectMovedWorkface(f)
  const durable = await f.spatial.read()
  expect(durable?.graph.layouts.W?.groups[0]?.tabOrder).toEqual(['target-tab', target.tabId])
  expect(durable?.graph.tabs.find(tab => tab.tabId === target.tabId)?.regionIds).toEqual(['healthy-region', 'unplaced-draft'])
  expect(f.store.getState().tabs[target.tabId]?.regions['unplaced-draft']?.kind).toBe('file')
  expect(f.store.getState().documents[key]?.content).toBe('Original unsaved draft')
  expect(f.store.getState().dirtyDocuments[key]).toBe(true)
  expect(JSON.parse((await f.user.read())!).state.documents[key]?.content).toBe('Original unsaved draft')
  expect((await f.rpc.call('space.close.inspect', { operationId: prepared.operationId })).operation).toMatchObject({
    outcome: 'partial', clientProjection: { applied: false, removedRegions: [], retainedRegions: ['healthy-region', 'unplaced-draft'] },
    spatialContribution: { save: { layoutApplied: false, reason: expect.stringContaining('A new position was saved') } }
  })
}

it.runIf(business).each(['placement', 'draft'] as const)('retains a newer %s saved after Renderer close reconciliation', async change => {
  await closeFileTab(await fixture({ unplacedAgent: true }), false, change)
})

it.runIf(business).each(['placement', 'draft', 'observation', 'saving', 'failure', 'none'] as const)('closes the last placed occurrence with concurrent change: %s', async change => {
  await closeFileTab(await fixture(), true, change)
})

it.runIf(business).each(['reserved', 'writing'])('releases both old file watchers when another writer renames a sibling during Region close (%s)', async phase => {
  const f = await fixture()
  const { addWorkbenchRegion, documentKey } = await import('../src/renderer/src/lib/workbench-tabs.js')
  const { reduceFileRename } = await import('../src/renderer/src/lib/file-workbench-state.js')
  const { desktopSpatialGraph } = await import('../src/renderer/src/lib/desktop-spatial-state.js')
  const target = { kind: 'region', displayWorkspaceId: 'W', groupId: 'G', tabId: 'target-tab', regionId: 'file-region' }
  const sibling = { kind: 'file', workspaceId: 'W', regionId: 'sibling-file', path: 'sibling.txt' } as const
  const key = documentKey('W', sibling.path), renamed = 'renamed.txt'
  const draft = { path: sibling.path, content: 'Unapproved sibling draft', revision: 'sibling-base' }
  f.store.setState(state => ({
    tabs: { ...state.tabs, [target.tabId]: addWorkbenchRegion(state.tabs[target.tabId]!, target.regionId, 'down', sibling) },
    documents: { ...state.documents, [key]: draft }, dirtyDocuments: { ...state.dirtyDocuments, [key]: true }
  }))
  await f.store.getState().retryWorkbenchSave()
  const { start, release, unobserve } = await fileObservationFixture(f)
  for (const path of ['draft.txt', sibling.path]) await f.api.files.observe('W', path, true)
  expect(start).toHaveBeenCalledTimes(2)
  const prepared = f.prepared(await f.cli('prepare', { operationId: 'rename-during-close', target, keepAgentSessions: true }))
  expect(prepared.plan.projection.drafts).toMatchObject([{ document: { path: 'draft.txt' }, regionIds: [target.regionId] }])
  const before = f.store.getState(), original = (await f.spatial.readForLayout())!.graph
  const other = desktopSpatialGraph({ ...before, ...reduceFileRename(before, 'W', sibling.path, renamed) }, [], original)
  if (phase === 'reserved') {
    const execute = before.executeWorkbenchClose
    f.store.setState({ executeWorkbenchClose: async request => {
      if (request.operation === 'workbench.close.commit') {
        const saved = (await f.spatial.readForLayout())!
        await f.spatial.commitLayout({ expectedRevision: saved.revision, graph: other })
        await f.store.getState().refreshSpatialState()
        expect(unobserve).toHaveBeenCalledExactlyOnceWith('W', sibling.path)
      }
      return execute(request)
    } })
  } else {
    const commits = vi.mocked(f.api.spatial.commit), write = commits.getMockImplementation()!
    commits.mockImplementationOnce(async input => {
      if (!input.allowEntityRemoval || input.graph.regions.some(r => r.regionId === target.regionId)) throw Error('Expected the original file close')
      await f.spatial.commitLayout({ expectedRevision: input.expectedRevision, graph: other })
      return write(input)
    })
  }
  expect(f.prepared(await f.apply(prepared))).toMatchObject({ outcome: 'applied',
    clientProjection: { applied: true, removedRegions: [target.regionId], retainedRegions: [] } })
  const state = f.store.getState(), tab = state.tabs[target.tabId]!
  expect(tab.regions[target.regionId]).toBeUndefined()
  expect(tab.regions[sibling.regionId]).toMatchObject({ ...sibling, path: renamed })
  const saved = (await f.spatial.readForLayout())!.graph
  expect(saved.resources['region:' + sibling.regionId]).toMatchObject({ path: renamed })
  expect(saved.regions.some(r => r.regionId === target.regionId)).toBe(false)
  for (const owner of [state, JSON.parse((await f.user.read())!).state]) {
    expect(owner.documents[f.key]).toBeUndefined()
    expect(owner.documents[key]).toMatchObject(draft)
    expect(owner.dirtyDocuments[key]).toBe(true)
  }
  expect(unobserve).toHaveBeenCalledTimes(2)
  expect(unobserve).toHaveBeenCalledWith('W', 'draft.txt')
  expect(unobserve).toHaveBeenCalledWith('W', sibling.path)
  expect(release).toHaveBeenCalledTimes(2)
})

it.runIf(business)('retains the approved draft and reports an unresolved promoted Region at its new Tab', async () => {
  const f = await fixture(), operationId = 'close-promoted-file'
  const { promoteRegionToTab } = await import('../src/renderer/src/lib/promote-region-to-tab.js')
  const { desktopSpatialGraph } = await import('../src/renderer/src/lib/desktop-spatial-state.js')
  const target = { kind: 'region', displayWorkspaceId: 'W', groupId: 'G', tabId: 'target-tab', regionId: 'file-region' }
  const prepared = f.prepared(await f.cli('prepare', { operationId, target, keepAgentSessions: true }))
  expect(prepared.plan.projection.drafts).toMatchObject([{ document: { path: 'draft.txt' }, regionIds: [target.regionId] }])
  const before = f.store.getState()
  const moved = promoteRegionToTab({ ...before, workspaceId: 'W', tabId: target.tabId, regionId: target.regionId, mint: { tabId: 'moved' } })
  if (moved.kind !== 'promoted') throw Error('Expected the file to move')
  const graph = desktopSpatialGraph({ ...before, ...moved }, [], (await f.spatial.readForLayout())!.graph)
  graph.regions = graph.regions.filter(region => region.regionId !== target.regionId)
  const commits = vi.mocked(f.api.spatial.commit), write = commits.getMockImplementation()!
  commits.mockImplementationOnce(async input => {
    if (!input.allowEntityRemoval || input.graph.regions.some(r => r.regionId === target.regionId)) throw Error('Expected the original file close')
    await f.spatial.commitLayout({ expectedRevision: input.expectedRevision, graph, allowEntityRemoval: true })
    return write(input)
  })
  const reply = await f.apply(prepared)
  const saved = (await f.spatial.readForLayout())!.graph
  expect(saved.layouts.W!.groups[0]!.tabOrder).toContain('moved')
  expect(saved.tabs.find(tab => tab.tabId === 'moved')?.regionIds).toEqual([target.regionId])
  expect(saved.regions.some(region => region.regionId === target.regionId)).toBe(false)
  expect.soft((await f.rpc.call('space.close.inspect', { operationId })).operation).toMatchObject({
    outcome: 'partial', clientProjection: { applied: false, removedRegions: [], retainedRegions: [target.regionId] } })
  for (const owner of [f.store.getState(), JSON.parse((await f.user.read())!).state]) {
    expect.soft(owner.documents[f.key]).toMatchObject({ path: 'draft.txt', content: 'Original unsaved content', revision: 'original-file-revision' })
    expect.soft(owner.dirtyDocuments[f.key]).toBe(true)
  }
  expect(reply.code).toBe(1)
})

it.runIf(business).each([0, 128])('a lost Region close reply preserves the draft and only reopens its file with %i unrelated files', async count => {
  const f = await fixture(), operationId = 'lost-file-region-reply'
  const { createWorkbenchTab, documentKey } = await import('../src/renderer/src/lib/workbench-tabs.js')
  const others = Array.from({ length: count }, (_, i) => createWorkbenchTab('other-' + i,
    { kind: 'file', workspaceId: 'W', regionId: 'file-' + i, path: 'other-' + i + '.txt' }))
  const order = ['target-tab', 'healthy-tab', ...others.map(tab => tab.id)]
  if (count) {
    f.store.setState(state => ({
      tabs: { ...state.tabs, ...Object.fromEntries(others.map(tab => [tab.id, tab])) },
      layouts: { W: createWorkspaceLayout('G', order) },
      documents: { ...state.documents, ...Object.fromEntries(others.map((_, i) => {
        const path = 'other-' + i + '.txt'
        return [documentKey('W', path), { path, content: 'Cached', revision: 'original' }]
      })) }
    }))
    await f.store.getState().retryWorkbenchSave()
  }
  const { observe, start: startObservation, unobserve, release } = await fileObservationFixture(f)
  const original = (await f.spatial.readForLayout())!.graph
  await f.api.files.observe('W', 'draft.txt', true)
  const target = { kind: 'region', displayWorkspaceId: 'W', groupId: 'G', tabId: 'target-tab', regionId: 'file-region' }
  const prepared = f.prepared(await f.cli('prepare', { operationId, target, keepAgentSessions: true }))
  const commits = vi.mocked(f.api.spatial.commit), write = commits.getMockImplementation()!
  const start = commits.mock.calls.length
  commits.mockImplementationOnce(async input => {
    await write(input)
    throw Error('Private Region close reply lost')
  })
  expect((await f.apply(prepared)).code).toBe(1)
  const inspect = async () => (await f.rpc.call('space.close.inspect', { operationId })).operation
  expect(await inspect()).toMatchObject({
    outcome: 'unknown', clientProjection: { applied: false, removedRegions: [], retainedRegions: [target.regionId] },
    spatialContribution: { save: { diskDurability: 'unconfirmed', reason: expect.stringContaining('Private Region close reply lost') } }
  })
  const expectSavedSplit = async () => {
    const state = f.store.getState(), graph = (await f.spatial.read())!.graph
    expect(graph.tabs.find(tab => tab.tabId === target.tabId)?.regionIds).toEqual(['raw-region'])
    expect(graph.regions.some(region => region.regionId === target.regionId)).toBe(false)
    for (const owner of [state, JSON.parse((await f.user.read())!).state]) {
      expect(owner.documents[f.key]).toMatchObject({ path: 'draft.txt', content: 'Original unsaved content', revision: 'original-file-revision' })
      expect(owner.dirtyDocuments[f.key]).toBe(true)
    }
    expect(state.layouts.W!.groups[0]?.tabOrder).toEqual(order)
    expect(state.tabs[target.tabId]?.regions['raw-region']).toMatchObject({ kind: 'terminal', phase: 'attached' })
  }
  await expectSavedSplit()
  expect(f.store.getState().tabs[target.tabId]?.regions[target.regionId]).toMatchObject({ kind: 'file', path: 'draft.txt' })
  expect(unobserve).not.toHaveBeenCalled()
  expect(release).not.toHaveBeenCalled()
  const reads = vi.mocked(f.api.spatial.read), firstRead = reads.mock.calls.length
  reads.mockRejectedValueOnce(new Error('Original close observation unavailable'))
  await f.store.getState().retryWorkbenchSave()
  expect(f.store.getState().workbenchSaveWarning).toContain('Original close observation unavailable')
  expect(f.store.getState().tabs[target.tabId]?.regions[target.regionId]).toMatchObject({ kind: 'file', path: 'draft.txt' })
  expect(unobserve).not.toHaveBeenCalled()
  let warningDuringRead: string | null = null
  reads.mockImplementationOnce(async () => {
    warningDuringRead = f.store.getState().workbenchSaveWarning
    return f.spatial.readForLayout()
  })
  await f.store.getState().retryWorkbenchSave()
  expect(warningDuringRead).toContain('Original close observation unavailable')
  expect(reads).toHaveBeenCalledTimes(firstRead + 2)
  await expectSavedSplit()
  const state = f.store.getState(), tab = state.tabs[target.tabId]!
  expect(state.workbenchSaveWarning).toBeNull()
  expect(regionIds(tab.layout.root)).toEqual(['raw-region'])
  expect(tab.regions[target.regionId]).toBeUndefined()
  expect(unobserve).toHaveBeenCalledExactlyOnceWith('W', 'draft.txt')
  expect(release).toHaveBeenCalledTimes(1)
  // Another writer restores the split through Core. No local openFile call can resume its watcher.
  const { OrdinaryWorkspaceFiles, revisionFor } = await import('@agentmux/host/ordinary-files')
  const workspace = state.config!.workspaces[0]!, files = new OrdinaryWorkspaceFiles()
  const content = 'Changed while the file had no visible Region'
  await writeFile(join(f.root, 'draft.txt'), content)
  const read = vi.spyOn(f.api.files, 'read').mockImplementation((workspaceId, path) => {
    if (workspaceId !== workspace.id || path !== 'draft.txt') throw Error('Unexpected file read target')
    return files.read(workspace, path)
  })
  // Let the recovered Renderer finish staging its selection before the independent edit.
  const renderer = await import('../src/renderer/src/store.js')
  await renderer.checkpointSpatialWorkbench()
  const saved = (await f.spatial.readForLayout())!
  expect(saved.graph.regions.some(region => region.regionId === target.regionId)).toBe(false)
  await f.spatial.commitLayout({ expectedRevision: saved.revision, graph: original })
  await vi.waitFor(() => {
    const reopened = f.store.getState()
    expect(reopened.tabs[target.tabId]?.regions[target.regionId]).toMatchObject({ kind: 'file', path: 'draft.txt' })
    expect(startObservation).toHaveBeenCalledTimes(2)
    expect(reopened.documentIssues[f.key]).toMatchObject({ kind: 'changed',
      observed: { path: 'draft.txt', content, revision: revisionFor(Buffer.from(content)) } })
  }, { timeout: 5_000 })
  expect(observe.mock.calls.map(([workspace, path]) => [workspace, path])).toEqual([['W', 'draft.txt'], ['W', 'draft.txt']])
  expect(read).toHaveBeenCalledExactlyOnceWith('W', 'draft.txt')
  expect(release).toHaveBeenCalledTimes(1)
  expect(f.store.getState().documents[f.key]).toMatchObject({ content: 'Original unsaved content', revision: 'original-file-revision' })
  expect(f.store.getState().dirtyDocuments[f.key]).toBe(true)
  expect(commits.mock.calls.slice(start).filter(([input]) => input.allowEntityRemoval)).toHaveLength(1)
  expect((await inspect())?.outcome).toBe('unknown')
  expect(f.stops).not.toHaveBeenCalled()
  expect((await f.native.client.status(f.run.runId)).state.type).toBe('running')
  // The remote reopen stages another save. Drain it before disposing its private storage.
  await renderer.prepareRendererUpdate('quit')
  await f.user.flushDiagnostics()
})

it.runIf(business)('CLI closes the saved unplaced Tab and rejects its earlier plan once another real occurrence appears', async () => {
  const f = await fixture({ unplacedAgent: true })
  const target = { kind: 'unplaced-tab' as const, workspaceId: 'W', tabId: 'healthy-tab' }
  const checked = await f.spatial.read()
  expect(checked?.graph.tabs.some(tab => tab.tabId === target.tabId)).toBe(true)
  expect(checked?.graph.layouts.W?.groups[0]?.tabOrder).toEqual(['target-tab'])
  const beforePlacement = f.prepared(await f.cli('prepare', { operationId: 'unplaced-before-placement', target, keepAgentSessions: true }))
  expect(beforePlacement.plan).toMatchObject({ target, projection: { closesView: true, tabGroupId: null, otherOccurrences: [], resources: [] } })
  const originalLayouts = f.store.getState().layouts
  f.store.setState({ layouts: { ...originalLayouts, W: createWorkspaceLayout('G', ['target-tab', 'healthy-tab']) } })
  expect((await f.apply(beforePlacement)).code).toBe(1)
  expect((await f.rpc.call('space.close.inspect', { operationId: beforePlacement.operationId })).operation?.clientProjection.applied).toBe(false)
  expect(f.store.getState().layouts.W?.groups[0]?.tabOrder).toContain('healthy-tab')
  expect(f.store.getState().tabs['healthy-tab']).toBeDefined()
  f.store.setState({ layouts: originalLayouts })
  await f.store.getState().retryWorkbenchSave()
  const record = f.prepared(await f.cli('prepare', { operationId: 'close-unplaced', target, keepAgentSessions: true }))
  const applied = f.prepared(await f.apply(record))
  expect(applied).toMatchObject({ outcome: 'applied', diskDurability: 'confirmed', clientProjection: { removedRegions: ['healthy-region'], retainedRegions: [] } })
  expect((await f.spatial.read())?.graph.tabs.map(tab => tab.tabId)).toEqual(['target-tab'])
  expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
  expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
  expect(f.stops).not.toHaveBeenCalled()
  expect((await f.rpc.call('space.close.ls', {})).items.some(item => item.operationId === record.operationId && item.target.kind === 'unplaced-tab')).toBe(true)
})

async function originalCloseBridge(f: Awaited<ReturnType<typeof fixture>>) {
  const { spaceMountTransport } = await import('./helpers/space-mount-fixture.js')
  const carrier = (f.runtime as unknown as { hosts: Map<string, { client: Parameters<typeof spaceMountTransport>[1][number]['carrier'] }> }).hosts.get('local')!.client
  const bridge = spaceMountTransport(cleanup, [{ id: 'original-source', carrier }], f.store.getState().config!)
  const { owner } = await f.rpc.call('runtime.owner.identity', {})
  const inspected = await f.rpc.call('space.inspect', { target: { regionId: 'raw-region' } })
  const reference = { runtimeId: owner.runtimeId, spaceId: inspected.catalog.locations[0]!.spaceId }
  return { bridge, destination: { hostId: 'original-source', reference }, member: { tabId: 'target-tab', regionId: 'raw-region', kind: 'terminal' as const, agentSessionId: null, scope: 'tab' as const } }
}

it.runIf(business)('Source carrier closes one original occurrence through its original Host Main and Renderer', async () => {
  const f = await fixture({ originalSource: true })
  f.store.setState(state => ({ layouts: { ...state.layouts, otherDisplay: createWorkspaceLayout('other-group', ['target-tab']) } }))
  const { prepareRendererUpdate } = await import('../src/renderer/src/store.js')
  await prepareRendererUpdate('quit')
  const { bridge, destination, member } = await originalCloseBridge(f)
  const choices = await bridge.api.call('closeLocations', { ...destination, member })
  expect(choices.locations.map(location => location.groupId).sort()).toEqual(['G', 'other-group'])
  const request = { operationId: 'source-original-occurrence', target: { kind: 'tab-occurrence' as const, displayWorkspaceId: 'W', groupId: 'G', tabId: member.tabId }, keepAgentSessions: true }
  const record = (await bridge.api.call('close', { ...destination, method: 'space.close.prepare', request, member })).operation!
  expect(record.preparedBy.kind).toBe('user')
  expect(record.plan.projection.closesView).toBe(false)
  const result = (await bridge.api.call('close', { ...destination, method: 'space.close.apply', request: { operationId: record.operationId, expectedPlanDigest: record.planDigest, decisions: core.spaceCloseDecisions(record.plan) } })).operation!
  expect(result.outcome).toBe('applied')
  expect(f.store.getState().layouts.W!.groups[0]!.tabOrder).not.toContain('target-tab')
  expect(f.store.getState().layouts.otherDisplay!.groups[0]!.tabOrder).toContain('target-tab')
  expect(f.store.getState().documents[f.key]?.content).toBe('Original unsaved content')
  expect((await f.native.client.status(f.run.runId)).state.type).toBe('running')
  expect(f.stops).not.toHaveBeenCalled()
  expect((await f.spatial.read())!.graph.layouts.otherDisplay!.groups[0]!.tabOrder).toContain('target-tab')
})

it.runIf(business)('a stale Source split never expands into closing the original single-Region Tab', async () => {
  const f = await fixture({ originalSource: true }), { bridge, destination } = await originalCloseBridge(f)
  const member = { tabId: 'healthy-tab', regionId: 'healthy-region', kind: 'agent' as const, agentSessionId: f.agent.agentSessionId, scope: 'region' as const }
  const choices = await bridge.api.call('closeLocations', { ...destination, member })
  expect(choices.kind).toBe('region')
  await expect(bridge.api.call('close', { ...destination, method: 'space.close.prepare', member, request: { operationId: 'source-stale-split',
    target: { kind: 'region', displayWorkspaceId: 'W', groupId: 'G', tabId: member.tabId, regionId: member.regionId }, keepAgentSessions: true } })).rejects.toMatchObject({ code: 'WORKBENCH_CLOSE_TARGET_REQUIRED' })
  expect(f.store.getState().tabs[member.tabId]).toBeDefined()
  expect(f.stops).not.toHaveBeenCalled()
})

it.runIf(business)('Source close plan reviews original editor input and retains newer original input', async () => {
  const f = await fixture({ originalSource: true }), { bridge, destination, member } = await originalCloseBridge(f)
  const request = { operationId: 'source-original-draft', target: { kind: 'tab-occurrence' as const, displayWorkspaceId: 'W', groupId: 'G', tabId: member.tabId }, keepAgentSessions: true }
  const record = (await bridge.api.call('close', { ...destination, method: 'space.close.prepare', request, member })).operation!
  expect(record.plan.projection.drafts).toHaveLength(1)
  f.store.setState(state => ({ documents: { ...state.documents, [f.key]: { ...state.documents[f.key]!, content: 'New original unsaved input' } } }))
  const result = (await bridge.api.call('close', { ...destination, method: 'space.close.apply', request: { operationId: record.operationId, expectedPlanDigest: record.planDigest, decisions: core.spaceCloseDecisions(record.plan) } })).operation!
  expect(result.outcome).not.toBe('applied')
  expect(f.store.getState().documents[f.key]?.content).toBe('New original unsaved input')
  expect(f.store.getState().tabs['target-tab']).toBeDefined()
})

it.runIf(business).each(['tab-x', 'focus-menu', 'changed-agent', 'changed-kind', 'lost-ack', 'region-x'])('actual Source %s reviews and closes one original position without borrowing observer drafts', async entry => {
  await sourceViewCloseJourney(entry)
})

it.runIf(business)('actual Source Focus prepared close cancels without navigation or input while the original Native observation is unavailable', async () => {
  await sourceViewCloseJourney('focus-cancel')
})

it.runIf(business)('actual Source Focus location-read failure Done exits without retrying or changing the original workface', async () => {
  await sourceViewCloseJourney('focus-location-failure')
})

it.runIf(business)('actual Source Focus can cancel a pending location read without a late confirmation', async () => {
  await sourceViewCloseJourney('focus-location-cancel')
})

it.runIf(business).each(['confirmed', 'unknown'] as const)('actual Source Focus batch waits for its %s original receipt', async result => {
  await sourceViewCloseJourney(result === 'confirmed' ? 'focus-batch' : 'focus-batch-lost')
})

it.runIf(business)('actual Source Focus batch advances after dismissing an independently confirmed original close', async () => {
  await sourceViewCloseJourney('focus-batch-reconciled')
})

it.runIf(business)('actual Source Focus last original position disappears after confirmed view-only close', async () => {
  await sourceViewCloseJourney('focus-last-visible')
})

it.runIf(business)('actual Source Focus closes an original occurrence without a local display projection', async () => {
  await sourceViewCloseJourney('focus-unprojected')
})

it.runIf(business)('actual Source Focus refuses to apply an unprojected close plan that gained another Region', async () => {
  await sourceViewCloseJourney('focus-unprojected-changed')
})

it.runIf(business)('actual Source Focus reads the original receipt while its write reply is still withheld', async () => {
  await sourceViewCloseJourney('focus-verify-inflight')
}, 90000)

it.runIf(business).each(['applied', 'partial'] as const)('actual Source Focus batch settles a saved %s receipt while its write reply is withheld', async outcome => {
  await sourceViewCloseJourney(`focus-batch-verify-${outcome}`)
}, 90000)

it.runIf(business).each([
  ['automatic', 'applied'], ['automatic', 'unconfirmed'], ['automatic', 'lost reply'],
  ['reviewed', 'applied'], ['reviewed', 'partial'],
] as const)('actual Workbench Close Others (%s) follows the original %s result', async (entry, outcome) => {
  const f = await fixture()
  // Keep Native Runs and owners real while isolating xterm's canvas from happy-dom.
  vi.doMock('../src/renderer/src/components/TerminalView.js', () => ({ TerminalView: () => null }))
  cleanup.push(async () => { vi.doUnmock('../src/renderer/src/components/TerminalView.js') })
  const { WorkspaceWorkbench } = await import('../src/renderer/src/components/WorkspaceWorkbench.js')
  const { createWorkbenchTab } = await import('../src/renderer/src/lib/workbench-tabs.js')
  const { createClientUiRoot } = await import('./helpers/client-ui-render.js')
  const { installNativePopover } = await import('./fixtures/mote-workface.js')
  const restorePopover = installNativePopover(); cleanup.push(async () => restorePopover())
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const reviewed = entry === 'reviewed'
  const anchor = createWorkbenchTab('anchor-tab', { kind: 'launcher', regionId: 'anchor-region', workspaceId: 'W' })
  const next = createWorkbenchTab('next-tab', { kind: 'launcher', regionId: 'next-region', workspaceId: 'W' })
  const first = reviewed ? f.store.getState().tabs['healthy-tab']! : createWorkbenchTab('first-tab', { kind: 'launcher', regionId: 'first-region', workspaceId: 'W' })
  f.store.setState(state => ({ mainSurface: 'workbench', tabs: { ...state.tabs, [anchor.id]: anchor, [first.id]: first, [next.id]: next },
    layouts: { W: createWorkspaceLayout('G', [anchor.id, first.id, next.id]) } }))
  const { prepareRendererUpdate } = await import('../src/renderer/src/store.js')
  await prepareRendererUpdate('quit')

  if (outcome === 'partial') f.stops.mockRejectedValueOnce(Error('Private original Stop unavailable'))
  const applied: Core.SpaceCloseReceipt[] = []
  let release!: () => void
  const replyGate = new Promise<void>(done => { release = done })
  const calls = vi.spyOn(f.api.workbenchClose, 'call').mockImplementation(async (method, input) => {
    const result = await f.rpc.call(method, input)
    if (method === 'space.close.apply' && 'operation' in result) {
      const original = result.operation!
      applied.push(original)
      if (applied.length === 1) {
        await replyGate
        if (outcome === 'lost reply') throw Error('Private original close reply unavailable')
        if (outcome === 'unconfirmed') return { operation: { ...original, diskDurability: 'unconfirmed' as const } } as typeof result
      }
    }
    return result
  })
  const preparedNext = () => calls.mock.calls.filter(([method, input]) => method === 'space.close.prepare' && 'target' in input && input.target.tabId === next.id)
  const appliedRequests = () => calls.mock.calls.filter(([method]) => method === 'space.close.apply')
  const node = document.createElement('div'); document.body.append(node); const root = createClientUiRoot(node)
  cleanup.push(async () => { release(); await act(async () => root.unmount()); node.remove() })
  await act(async () => root.render(createElement(WorkspaceWorkbench, { workspaceId: 'W', visible: true })))
  const tab = node.querySelector(`[data-workbench-tab-id="${anchor.id}"]`)
  expect(tab).not.toBeNull()
  await act(async () => tab!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 80, clientY: 20 })))
  const menu = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === 'Close Others')
  expect(menu).toBeDefined()
  await act(async () => menu!.click())
  if (reviewed) {
    const label = outcome === 'partial' ? 'Stop & Close' : 'Keep Session & Close'
    const confirm = () => [...document.querySelectorAll('button')].find(button => button.textContent === label)
    await vi.waitFor(() => expect(confirm()).toBeDefined())
    expect(applied).toHaveLength(0)
    await act(async () => confirm()!.click())
  }

  await vi.waitFor(() => expect(applied).toHaveLength(1))
  const original = applied[0]!
  expect(original.plan.target.tabId).toBe(first.id)
  expect(original.outcome).toBe(outcome === 'partial' ? 'partial' : 'applied')
  expect(original.diskDurability).toBe('confirmed')
  expect(preparedNext()).toHaveLength(0)
  expect(appliedRequests()).toHaveLength(1)
  expect(f.store.getState().tabs[next.id]).toMatchObject(next)
  expect(document.querySelector('[role="dialog"]')).toBeNull()

  await act(async () => release())
  if (outcome === 'applied') {
    await vi.waitFor(() => expect(applied.map(record => record.plan.target.tabId)).toEqual([first.id, next.id]))
    expect(applied.every(record => record.outcome === 'applied' && record.diskDurability === 'confirmed')).toBe(true)
    expect(f.store.getState().tabs[next.id]).toBeUndefined()
  } else {
    await vi.waitFor(() => expect(String(f.store.getState().error ?? '')).toContain(original.operationId))
    if (outcome === 'lost reply') expect(f.store.getState().error).toContain('Private original close reply unavailable')
    expect(preparedNext()).toHaveLength(0)
    expect(appliedRequests()).toHaveLength(1)
    expect(f.store.getState().tabs[next.id]).toMatchObject(next)
    expect((await f.rpc.call('space.close.inspect', { operationId: original.operationId })).operation).toMatchObject({ operationId: original.operationId })
    const closeNext = node.querySelector<HTMLElement>(`[data-workbench-tab-id="${next.id}"] .workbench-tab__close`)
    expect(closeNext).not.toBeNull()
    await act(async () => closeNext!.click())
    await vi.waitFor(() => expect(f.store.getState().tabs[next.id]).toBeUndefined())
    expect(preparedNext()).toHaveLength(1)
    expect(appliedRequests()).toHaveLength(2)
  }
  expect(f.store.getState().tabs[anchor.id]).toBeDefined()
  if (outcome === 'partial') {
    expect(f.store.getState().tabs[first.id]?.regions['healthy-region']).toEqual(first.regions['healthy-region'])
    expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
  }
  expect(f.store.getState().documents[f.key]?.content).toBe('Original unsaved content')
  await f.host.client.writeAgent({ agentSessionId: f.agent.agentSessionId, expectedRun: f.agent.run, data: 'next-independent-input', source: 'user' })
  expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
})

it.runIf(business)('Source close retains the old plan on document replacement and applies only a newly reviewed plan', async () => {
  const f = await fixture({ originalSource: true }), { bridge, destination, member } = await originalCloseBridge(f)
  const target = { kind: 'tab-occurrence' as const, displayWorkspaceId: 'W', groupId: 'G', tabId: member.tabId }
  const prepare = async (operationId: string) => (await bridge.api.call('close', { ...destination, method: 'space.close.prepare', member,
    request: { operationId, target, keepAgentSessions: true } })).operation!
  const apply = (record: Core.SpaceCloseReceipt) => bridge.api.call('close', { ...destination, method: 'space.close.apply',
    request: { operationId: record.operationId, expectedPlanDigest: record.planDigest, decisions: core.spaceCloseDecisions(record.plan) } })
  const previous = await prepare('before-document-replacement')
  f.authority.documentGeneration = 'replacement-document'
  f.reopenOwner()
  expect((await bridge.api.call('close', { ...destination, method: 'space.close.inspect', request: { operationId: previous.operationId } })).operation)
    .toMatchObject({ phase: 'prepared', outcome: 'prepared', diskDurability: 'unconfirmed' })
  await expect(apply(previous)).rejects.toMatchObject({ code: 'WORKBENCH_CLOSE_DOCUMENT_CHANGED' })
  expect(f.store.getState().tabs[member.tabId]).toBeDefined()
  expect(f.stops).not.toHaveBeenCalled()
  const next = await prepare('reviewed-after-document-replacement')
  expect(next.planDigest).not.toBe(previous.planDigest)
  const result = await apply(next)
  expect(result.operation).toMatchObject({ operationId: next.operationId, outcome: 'applied', diskDurability: 'confirmed' })
})

async function sourceViewCloseJourney(entry: string) {
  const f = await fixture({ originalSource: true })
  const inputs = entry === 'focus-cancel' || entry === 'focus-location-failure' ? (['createAgent', 'resumeAgent', 'restartAgent', 'reopenAgent', 'writeAgent', 'pasteAgent', 'submitAgentPrompt'] as const).map(method => vi.spyOn(f.host.client, method)) : []
  if (entry === 'focus-cancel') vi.spyOn(f.host.client, 'runtimeSubject').mockRejectedValue(Error('The original Native observation is unavailable.'))
  const batch = entry.startsWith('focus-batch')
  const partial = entry === 'focus-batch-verify-partial'
  const originalTab = entry === 'region-x' ? 'target-tab' : 'healthy-tab', originalRegion = entry === 'region-x' ? 'file-region' : 'healthy-region'
  if (partial) {
    const execute = f.store.getState().executeWorkbenchClose
    vi.spyOn(f.store.getState(), 'executeWorkbenchClose').mockImplementation(async request => request.operation === 'workbench.close.commit'
      ? { operation: request.operation, requestId: request.requestId,
        result: { clientProjection: { applied: false, removedRegions: [], retainedRegions: [originalRegion], save: null }, spatialContribution: { save: null } } }
      : await execute(request))
  }
  if (batch) {
    const { createWorkbenchTab } = await import('../src/renderer/src/lib/workbench-tabs.js')
    const second = createWorkbenchTab('another-agent-tab', { kind: 'agent', regionId: 'another-agent-region', workspaceId: 'W',
      phase: 'attached', sessionId: f.agent.agentSessionId })
    f.store.setState(state => ({ tabs: { ...state.tabs, [second.id]: second },
      layouts: { W: createWorkspaceLayout('G', ['target-tab', 'healthy-tab', second.id]) } }))
  } else if (entry !== 'region-x') f.store.setState(state => ({ layouts: { ...state.layouts, otherDisplay: createWorkspaceLayout('other-group', ['healthy-tab']) } }))
  const { prepareRendererUpdate } = await import('../src/renderer/src/store.js'); await prepareRendererUpdate('quit')
  const { bridge, destination } = await originalCloseBridge(f)
  const originalLocation = (await f.rpc.call('space.inspect', { target: { regionId: originalRegion } })).catalog.locations.find(location => location.displayWorkspaceId === 'W')!
  // Distinct Renderer instances keep original and observer editor namespaces apart.
  vi.resetModules()
  const { observer, api, user: observerUser } = await sourceCloseObserver(f)
  const { SourceCloseFeedback } = await import('../src/renderer/src/components/AgentOperationFeedback.js')
  const { WorkspaceWorkbench } = await import('../src/renderer/src/components/WorkspaceWorkbench.js')
  const { GlobalFocusSurface } = await import('../src/renderer/src/components/GlobalFocusSurface.js')
  const { WorkbenchCloseRequests, useWorkbenchTabsClose } = await import('../src/renderer/src/hooks/useWorkbenchTabsClose.js')
  const { mainFocusPresentation } = await import('../src/renderer/src/lib/focus-tab-projection.js')
  const { workbenchSelectionCatalog } = await import('../src/renderer/src/lib/desktop-focus-navigation.js')
  const { originalSourceWorkspaceId, originalSourceTabProjectionId, originalSourceRegionProjectionId } = await import('../src/renderer/src/lib/original-space-navigation.js')
  const { installNativePopover } = await import('./fixtures/mote-workface.js')
  const restore = installNativePopover(); cleanup.push(async () => restore())
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const focusClose = entry !== 'tab-x' && entry !== 'region-x'
  const verifyInFlight = entry === 'focus-verify-inflight' || entry.startsWith('focus-batch-verify-')
  let appliedBeforeReply: Core.SpaceCloseReceipt | undefined
  let inspectionUnavailable = false
  const holdCheckpoint = entry === 'focus-menu' || entry === 'tab-x'
  let letSave: () => void = () => {}
  const savePermission = holdCheckpoint ? new Promise<void>(done => { letSave = done }) : undefined
  const attempts: string[] = []
  if (holdCheckpoint) {
    const write = observerUser.write.bind(observerUser)
    vi.spyOn(observerUser, 'write').mockImplementation(async value => {
      if (JSON.stringify(JSON.parse(value).state.agentOperations ?? {}).includes('"source-close"')) {
        attempts.push(value)
        await savePermission
      }
      return await write(value)
    })
  }
  let releaseApply: () => void = () => {}
  let holdApply: Promise<void> | undefined
  let releaseLocation: () => void = () => {}
  const holdLocation = entry === 'focus-location-cancel' ? new Promise<void>(done => { releaseLocation = done }) : undefined
  let reconcileFirstClose = entry === 'focus-batch-reconciled'
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation(async (method, input, signal) => {
    if (inspectionUnavailable && method === 'close' && (input as { method: string }).method === 'space.close.inspect')
      throw Error('The original receipt reader is temporarily unavailable')
    if (entry === 'focus-location-failure' && method === 'closeLocations') throw Error('The original display position observation is unavailable.')
    if (method === 'closeLocations') await holdLocation
    if (!verifyInFlight && method === 'close' && (input as { method: string }).method === 'space.close.apply') await holdApply
    const result = await bridge.api.call(method, input, signal)
    if (verifyInFlight && method === 'close' && (input as { method: string }).method === 'space.close.apply') {
      appliedBeforeReply = (result as { operation: Core.SpaceCloseReceipt }).operation
      await holdApply
      throw Error('Original write acknowledgement was lost after commit')
    }
    if (entry === 'focus-interrupted' && method === 'close' && (input as { method: string }).method === 'space.close.apply') {
      const { operation } = result as { operation: Core.SpaceCloseReceipt }
      expect(operation).toMatchObject({ outcome: 'applied', diskDurability: 'confirmed' })
      await writeFile(join(f.root, 'interrupted-source-close.json'), JSON.stringify({
        pid: process.pid, operationId: operation.operationId, target: operation.plan.target, agentSessionId: f.agent.agentSessionId, runId: f.other.runId
      }))
      // Lose the observer before it receives the result or performs a quit flush.
      process.kill(process.pid, 'SIGKILL')
      throw Error('Expected the test observer process to terminate.')
    }
    if (reconcileFirstClose && method === 'close' && (input as { method: string }).method === 'space.close.prepare') {
      reconcileFirstClose = false
      const record = (result as { operation: Core.SpaceCloseReceipt }).operation
      // A distinct authorized caller completes the first original operation before this renderer can read its reply.
      const { operation } = await bridge.api.call('close', { ...destination, method: 'space.close.apply',
        request: { operationId: record.operationId, expectedPlanDigest: record.planDigest, decisions: core.spaceCloseDecisions(record.plan) } })
      expect(operation).toMatchObject({ outcome: 'applied', diskDurability: 'confirmed' })
      throw Error('First original close reply lost')
    }
    if ((entry === 'lost-ack' || entry === 'focus-batch-lost') && method === 'close' && (input as { method: string }).method === 'space.close.apply') throw Error('Original close acknowledgement unavailable. The original operation is retained; check its original status.')
    return result
  })
  vi.spyOn(api.spaceMounts, 'watch').mockImplementation(bridge.api.watch)
  vi.spyOn(api.spaceMounts, 'sessions').mockImplementation(bridge.api.sessions)
  vi.spyOn(api.spaceMounts, 'reading').mockImplementation(bridge.api.reading)
  vi.spyOn(api.spaceMounts, 'member').mockImplementation(bridge.api.member)
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([])
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: f.root })
  const localClose = vi.spyOn(api.workbenchClose, 'call')
  observer.setState({ config: f.store.getState().config, tabs: {}, layouts: {}, sessions: [], timelines: {}, loading: false,
    mainSurface: focusClose ? 'agents' : 'workbench', focusView: 'list', mountedSpaceInputs: {}, mountedSpaceObservations: {}, mountedSpaceSessions: {},
    agentComposerDrafts: { [f.agent.agentSessionId]: 'Observer draft must not approve original close' } })
  const target = { ...destination, zoneId: originalLocation.zoneId!, workspaceId: originalLocation.workspaceId! }
  const snapshot = await bridge.api.call('snapshot', destination)
  observer.getState().mountSpace(target, false); observer.getState().observeSpaceMount(target, { snapshot, reading: false })
  const workspaceId = originalSourceWorkspaceId(target), tabId = originalSourceTabProjectionId(target, originalTab)
  observer.setState({ activeWorkspaceId: workspaceId })
  if (entry === 'tab-x' || entry === 'region-x') observer.getState().openOriginalSpaceLocation({ target, occurrence: { tabId: originalTab, regionId: originalRegion, displayWorkspaceId: 'W', groupId: 'G' } })
  const secondTabId = originalSourceTabProjectionId(target, 'another-agent-tab')
  function BatchClose() {
    const close = useWorkbenchTabsClose()
    return createElement(Fragment, null,
      createElement('button', { 'data-close-batch': '', 'data-close-active': close.active,
        onClick() {
          const group = observer.getState().layouts[workspaceId]?.groups.find(item => item.tabOrder.includes(tabId) && item.tabOrder.includes(secondTabId))
          if (!group) throw Error('Both original Source Tabs must share one confirmed group')
          void close.request({ workspaceId, group, tabIds: [tabId, secondTabId], subject: 'Close two original Agent views' })
        } }, 'Close two original Agent views'), close.dialog)
  }
  function Consumer() {
    const state = observer(), select = (reference: any) => state.selectMainRegion(reference, state.workbenchSpaceSelection)
    const presentation = mainFocusPresentation(state.workbenchSpaceSelection, state.tabs, workbenchSelectionCatalog(state), select)
    const workbenchVisible = state.mainSurface === 'workbench'
    return createElement(Fragment, null,
      createElement(WorkbenchCloseRequests),
      batch ? createElement(BatchClose) : null,
      createElement(GlobalFocusSurface, { visible: state.mainSurface === 'agents', workspaceOpen: false, onSelectContext: () => {}, onSelectLocation: select, presentation, viewTargets: {} }),
      createElement('div', { className: workbenchVisible ? 'app-shell app-shell--project-rail-collapsed' : '' },
        createElement(WorkspaceWorkbench, { workspaceId, visible: workbenchVisible, viewTargets: {} }),
        workbenchVisible ? createElement('footer', { className: 'window-status-bar' },
          createElement('div', { className: 'window-status-bar__right' },
            createElement(SourceCloseFeedback, { active: true, placement: 'status-bar' }))) : null))
  }
  const { createClientUiRoot } = await import('./helpers/client-ui-render.js')
  const node = document.createElement('div'); document.body.append(node); const root = createClientUiRoot(node)
  cleanup.push(async () => {
    await act(async () => root.unmount())
    node.remove()
    // Drain the original fixture's user-state work and auxiliary file writer before removing its directory.
    await prepareRendererUpdate('quit')
    await f.user.flushDiagnostics()
  })
  await act(async () => root.render(createElement(Consumer)))
  const held = observer.getState()
  async function checkWhileReplyIsWithheld(outcome: 'applied' | 'partial') {
    await vi.waitFor(() => expect(appliedBeforeReply).toMatchObject({ outcome, diskDurability: 'confirmed' }), { timeout: 10000 })
    const id = appliedBeforeReply!.operationId
    const selector = `.focus-source-close-feedback [data-phase="pending"][data-operation-id="${id}"] [data-operation-action="details"]`
    await act(async () => node.querySelector<HTMLButtonElement>(selector)!.click())
    const check = () => [...document.querySelectorAll<HTMLButtonElement>('.agent-operation-feedback__popover button')].find(button => button.textContent === '核对原操作')
    await vi.waitFor(() => expect(check()).toBeDefined())
    await act(async () => check()!.click())
    const inspections = () => calls.mock.calls.map((call, index) => [call, index] as const)
      .filter(([[method, input]]) => method === 'close' && (input as { method: string }).method === 'space.close.inspect')
    await vi.waitFor(() => expect(inspections()).toHaveLength(1))
    await expect(calls.mock.results[inspections()[0]![1]]!.value).resolves.toMatchObject({ operation: { operationId: id, outcome, diskDurability: 'confirmed' } })
    await vi.waitFor(() => {
      const retained = Object.values(observer.getState().agentOperations).find(operation => operation.operationId === id)
      expect(retained?.phase ?? 'succeeded').toBe(outcome === 'applied' ? 'succeeded' : 'partial')
    })
  }
  if (batch) {
    const request = node.querySelector<HTMLButtonElement>('[data-close-batch]')!
    const locations = () => calls.mock.calls.filter(([method]) => method === 'closeLocations')
    const apply = () => calls.mock.calls.filter(([method, input]) => method === 'close' && (input as { method: string }).method === 'space.close.apply')
    const confirm = () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Close"]:not([disabled])')
    await act(async () => request.click())
    if (entry === 'focus-batch-reconciled') {
      const check = () => document.querySelector<HTMLButtonElement>('[data-confirm-label="Check original status"]:not([disabled])')
      await vi.waitFor(() => expect(check()).not.toBeNull(), { timeout: 10000 })
      expect(locations()).toHaveLength(1)
      await act(async () => check()!.click())
      await vi.waitFor(() => expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('Original view closed'))
      await act(async () => document.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')!.click())
      await vi.waitFor(() => expect(confirm()).not.toBeNull(), { timeout: 10000 })
      expect(locations()).toHaveLength(2)
      await act(async () => document.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')!.click())
      await vi.waitFor(() => expect(request.dataset.closeActive).toBe('false'))
      expect(apply()).toHaveLength(0)
      expect(f.store.getState().layouts.W!.groups[0]!.tabOrder).toContain('another-agent-tab')
      return
    }
    await vi.waitFor(() => expect(confirm()).not.toBeNull())
    holdApply = new Promise<void>(done => { releaseApply = done })
    try {
      const button = confirm()!
      await act(async () => { button.click(); button.click() })
      await vi.waitFor(() => expect(apply()).toHaveLength(1))
      expect(document.querySelector('.confirmation-dialog')).toBeNull()
      expect(locations()).toHaveLength(1)
      expect(request.dataset.closeActive).toBe('true')
      if (verifyInFlight) {
        await checkWhileReplyIsWithheld(partial ? 'partial' : 'applied')
        if (partial) {
          await vi.waitFor(() => expect(request.dataset.closeActive).toBe('false'))
          expect(locations()).toHaveLength(1)
        } else {
          await vi.waitFor(() => expect(confirm()).not.toBeNull(), { timeout: 10000 })
          expect(locations()).toHaveLength(2)
        }
      }
    } finally { await act(async () => releaseApply()); holdApply = undefined }
    if (partial) {
      await expect(calls.mock.results[calls.mock.calls.indexOf(apply()[0]!)]!.value).rejects.toThrow('Original write acknowledgement was lost')
      expect(node.querySelector('[data-kind="source-close"][data-phase="partial"]')).not.toBeNull()
      const { inspectAgentOperation } = await import('../src/renderer/src/lib/agent-operation-feedback.js')
      const retained = Object.values(observer.getState().agentOperations).find(operation => operation.operationId === appliedBeforeReply!.operationId)!
      inspectionUnavailable = true
      await act(async () => { await inspectAgentOperation(retained) })
      expect(Object.values(observer.getState().agentOperations).find(operation => operation.operationId === retained.operationId)?.phase).toBe('partial')
    } else if (entry === 'focus-batch-lost') {
      await vi.waitFor(() => expect(request.dataset.closeActive).toBe('false'))
      expect(locations()).toHaveLength(1)
      expect(document.querySelector('[data-kind="source-close"][data-phase="unconfirmed"]')).not.toBeNull()
    } else {
      await vi.waitFor(() => expect(confirm()).not.toBeNull())
      expect(locations().map(([, input]) => (input as { member: { tabId: string } }).member.tabId)).toEqual(['healthy-tab', 'another-agent-tab'])
      await act(async () => document.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')!.click())
      await vi.waitFor(() => expect(request.dataset.closeActive).toBe('false'))
    }
    expect(apply()).toHaveLength(1)
    expect(f.store.getState().layouts.W!.groups[0]!.tabOrder).toContain('another-agent-tab')
    expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
    return
  }
  if (entry === 'region-x') {
    const regionId = originalSourceRegionProjectionId(target, originalRegion)
    let region: HTMLElement | undefined
    await vi.waitFor(() => { region = [...node.querySelectorAll<HTMLElement>('[data-workbench-region-id]')].find(region => region.getAttribute('data-workbench-region-id') === regionId); expect(region).toBeDefined() })
    await act(async () => region!.querySelector<HTMLElement>('[aria-label="Close split"]')!.click())
    await vi.waitFor(() => expect(document.querySelector('[data-confirm-label="Discard & Close"]:not([disabled])')).not.toBeNull())
    expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('Region file-region')
    if (process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM) await writeFile(process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM + '-region.html', document.body.innerHTML)
    await act(async () => document.querySelector<HTMLElement>('[data-confirm-label="Discard & Close"]:not([disabled])')!.click())
    await vi.waitFor(() => expect(f.store.getState().tabs[originalTab]?.regions['file-region']).toBeUndefined())
    const appliedIndex = calls.mock.calls.findIndex(([method, input]) => method === 'close' && (input as { method: string }).method === 'space.close.apply')
    await calls.mock.results[appliedIndex]!.value
    const applied = calls.mock.calls[appliedIndex]![1] as import('../src/shared/source-workbench-close.js').SourceWorkbenchCloseCall
    expect((await bridge.api.call('close', { ...destination, method: 'space.close.inspect', request: { operationId: applied.request.operationId } })).operation).toMatchObject({ outcome: 'applied', diskDurability: 'confirmed' })
    expect(f.store.getState().tabs[originalTab]?.regions['raw-region']).toBeDefined()
    expect((await f.native.client.status(f.run.runId)).state.type).toBe('running')
    expect(f.stops).not.toHaveBeenCalled(); expect(localClose).not.toHaveBeenCalled()
    return
  }
  if (entry === 'tab-x') {
    let tabNode: HTMLElement | undefined
    await vi.waitFor(() => { tabNode = [...node.querySelectorAll<HTMLElement>('button.workbench-tab[data-workbench-tab-id]')].find(tab => tab.getAttribute('data-workbench-tab-id') === tabId); expect(tabNode, JSON.stringify({ selection: observer.getState().workbenchSpaceSelection, html: node.innerHTML })).toBeDefined() })
    await act(async () => tabNode!.querySelector<HTMLElement>('[aria-label^="Close "]')!.click())
  } else {
    let card: HTMLElement | undefined
    await vi.waitFor(async () => { await act(async () => {}); card = [...node.querySelectorAll<HTMLElement>('.focus-context[data-session-id]')].find(card => card.textContent?.includes(f.agent.agentSessionId)); expect(card).toBeDefined() }, { timeout: 10000 })
    if (entry.startsWith('focus-unprojected')) {
      await act(async () => observer.setState({ tabs: {}, layouts: {} }))
      expect(workbenchSelectionCatalog(observer.getState()).locations).toHaveLength(0)
    }
    await act(async () => card!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })))
    await vi.waitFor(() => expect([...document.querySelectorAll('[role="menuitem"]')].some(item => item.textContent === 'Close workface…')).toBe(true))
    const closeItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Close workface…')!
    expect(closeItem.closest('[role="group"]')?.getAttribute('aria-label')).toBe('Workface')
    await act(async () => closeItem.click())
  }
  if (entry === 'focus-location-cancel') {
    try {
      const cancel = () => document.querySelector<HTMLButtonElement>('.confirmation-dialog .confirmation-dialog__cancel')
      await vi.waitFor(() => {
        expect(calls.mock.calls.some(([method]) => method === 'closeLocations')).toBe(true)
        expect(cancel(), document.querySelector('.confirmation-dialog')?.outerHTML ?? 'Source close dialog is absent').not.toBeNull()
      })
      expect(cancel()?.closest('[role=dialog]')?.getAttribute('aria-busy')).toBe('true')
      expect(cancel()?.disabled).toBe(false)
      await act(async () => cancel()!.click())
      expect(document.querySelector('.confirmation-dialog')).toBeNull()
    } finally { await act(async () => releaseLocation()) }
    const index = calls.mock.calls.findIndex(([method]) => method === 'closeLocations')
    expect(index).toBeGreaterThanOrEqual(0)
    await act(async () => { await calls.mock.results[index]!.value })
    expect(document.querySelector('.confirmation-dialog')).toBeNull()
    expect(calls.mock.calls.some(([method]) => method === 'close')).toBe(false)
    expect(observer.getState().workbenchSpaceSelection).toEqual(held.workbenchSpaceSelection)
    expect(f.store.getState().layouts.otherDisplay!.groups[0]!.tabOrder).toContain(originalTab)
    expect(f.stops).not.toHaveBeenCalled()
    return
  }
  if (entry === 'focus-location-failure') {
    for (let attempt = 1; attempt <= 2; attempt++) {
      await vi.waitFor(() => expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('The original display position observation is unavailable.'))
      expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('Original position unavailable')
      expect(calls.mock.calls.filter(([method]) => method === 'closeLocations')).toHaveLength(attempt)
      expect(calls.mock.calls.some(([method]) => method === 'close')).toBe(false)
      await act(async () => document.querySelector<HTMLElement>('[data-confirm-label="Done"]:not([disabled])')!.click())
      await vi.waitFor(() => expect(document.querySelector('.confirmation-dialog')).toBeNull())
      expect(observer.getState().mainSurface).toBe(held.mainSurface)
      expect(observer.getState().workbenchSpaceSelection).toEqual(held.workbenchSpaceSelection)
      expect(observer.getState().agentComposerDrafts).toEqual(held.agentComposerDrafts)
      expect(observer.getState().tabs[tabId]).toBeDefined()
      expect(f.store.getState().tabs[originalTab]?.regions[originalRegion]).toBeDefined()
      expect(f.store.getState().layouts.otherDisplay!.groups[0]!.tabOrder).toContain(originalTab)
      expect(f.store.getState().layouts.W!.groups[0]!.tabOrder).toContain(originalTab)
      expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
      expect(localClose).not.toHaveBeenCalled(); expect(f.stops).not.toHaveBeenCalled()
      for (const input of inputs) expect(input).not.toHaveBeenCalled()
      if (attempt === 2) break
      const card = [...node.querySelectorAll<HTMLElement>('.focus-context[data-session-id]')].find(card => card.dataset.sessionId?.includes(f.agent.agentSessionId))!
      expect(card).toBeDefined()
      await act(async () => card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })))
      await vi.waitFor(() => expect([...document.querySelectorAll('[role="menuitem"]')].some(item => item.textContent === 'Close workface…')).toBe(true))
      await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Close workface…')!.click())
    }
    return
  }
  await vi.waitFor(() => expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('Choose the original position'), { timeout: 10000 })
  if (process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM && entry === 'focus-menu') await writeFile(process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM + '-choice.html', document.body.innerHTML)
  const select = document.querySelector<HTMLElement>('[aria-label="Original position"]')!
  await act(async () => select.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  await vi.waitFor(() => expect(document.querySelectorAll('[role="listbox"][aria-label="Original position"] [role="option"]:not([data-missing])').length).toBe(2))
  if (process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM && entry === 'focus-menu') await writeFile(process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM + '-choice-open.html', document.body.innerHTML)
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="listbox"][aria-label="Original position"] [role="option"]:not([data-missing])')].find(option => option.textContent?.includes('otherDisplay'))!.click())
  if (entry === 'focus-unprojected-changed') {
    const { addWorkbenchRegion } = await import('../src/renderer/src/lib/workbench-tabs.js')
    f.store.setState(state => ({ tabs: { ...state.tabs, [originalTab]: addWorkbenchRegion(state.tabs[originalTab]!, originalRegion, 'right',
      { kind: 'launcher', regionId: 'new-neighbor', workspaceId: 'W' }) } }))
  }
  if (entry.startsWith('changed-')) {
    const execute = f.store.getState().executeWorkbenchClose
    let changed = false
    f.store.setState({ executeWorkbenchClose: async request => {
      if (!changed && request.operation === 'workbench.close.capture') {
        changed = true
        f.store.setState(state => ({ tabs: { ...state.tabs, 'healthy-tab': { ...state.tabs['healthy-tab']!, regions: {
          'healthy-region': entry === 'changed-agent' ? { kind: 'agent', regionId: 'healthy-region', workspaceId: 'W', phase: 'attached', sessionId: 'successor-original-agent' }
            : { kind: 'launcher', regionId: 'healthy-region', workspaceId: 'W' } } } } }))
      }
      return await execute(request)
    } })
  }
  const locationReview = document.querySelector('.confirmation-dialog')
  await act(async () => document.querySelector<HTMLElement>('[data-confirm-label="Review close"]')!.click())
  if (entry === 'focus-unprojected-changed') {
    await vi.waitFor(() => expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('Original position changed'))
    expect(calls.mock.calls.some(([method, input]) => method === 'close' && (input as { method: string }).method === 'space.close.apply')).toBe(false)
    expect(f.store.getState().tabs[originalTab]?.regions['new-neighbor']).toBeDefined()
    expect(f.store.getState().layouts.otherDisplay!.groups[0]!.tabOrder).toContain(originalTab)
    expect(localClose).not.toHaveBeenCalled(); expect(f.stops).not.toHaveBeenCalled()
    return
  }
  if (entry.startsWith('changed-')) {
    await vi.waitFor(() => expect(document.querySelector('[data-confirm-label="Check original status"]:not([disabled])')).not.toBeNull())
    await act(async () => document.querySelector<HTMLElement>('[data-confirm-label="Check original status"]:not([disabled])')!.click())
    await vi.waitFor(() => expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('changed member or position'))
    if (process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM && entry === 'changed-agent') await writeFile(process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM + '-changed.html', document.body.innerHTML)
    expect(document.querySelector('[data-confirm-label="Keep Session & Close"]')).toBeNull()
    expect(calls.mock.calls.some(([method, input]) => method === 'close' && (input as { method: string }).method === 'space.close.apply')).toBe(false)
    expect(f.store.getState().layouts.otherDisplay!.groups[0]!.tabOrder).toContain('healthy-tab')
    expect(f.stops).not.toHaveBeenCalled(); expect(localClose).not.toHaveBeenCalled()
    return
  }
  await vi.waitFor(() => {
    const dialog = document.querySelector('.confirmation-dialog')
    expect(dialog?.querySelector('[data-confirm-label="Close"]:not([disabled])') ?? null, dialog?.textContent).not.toBeNull()
  }, { timeout: 10000 })
  if (focusClose) expect(document.querySelector('.confirmation-dialog')).toBe(locationReview)
  expect(document.querySelector('.confirmation-dialog')?.textContent).toContain('Original position: otherDisplay · other-group')
  if (entry === 'focus-cancel') {
    const index = calls.mock.calls.findIndex(([method, input]) => method === 'close' && (input as { method: string }).method === 'space.close.prepare')
    expect(index).toBeGreaterThanOrEqual(0)
    const prepared = (await calls.mock.results[index]!.value as { operation: Core.SpaceCloseReceipt }).operation
    expect(prepared).toMatchObject({ phase: 'prepared', diskDurability: 'confirmed', plan: { target: { kind: 'tab-occurrence', displayWorkspaceId: 'otherDisplay', groupId: 'other-group', tabId: originalTab } } })
    expect(observer.getState().mainSurface).toBe(held.mainSurface)
    expect(observer.getState().workbenchSpaceSelection).toEqual(held.workbenchSpaceSelection)
    await act(async () => document.querySelector<HTMLButtonElement>('.confirmation-dialog__cancel')!.click())
    await vi.waitFor(() => expect(document.querySelector('.confirmation-dialog')).toBeNull())
    expect(observer.getState().mainSurface).toBe(held.mainSurface)
    expect(observer.getState().workbenchSpaceSelection).toEqual(held.workbenchSpaceSelection)
    expect(observer.getState().agentComposerDrafts).toEqual(held.agentComposerDrafts)
    expect(f.store.getState().layouts.otherDisplay!.groups[0]!.tabOrder).toContain('healthy-tab')
    expect(f.store.getState().layouts.W!.groups[0]!.tabOrder).toContain('healthy-tab')
    expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
    expect(calls.mock.calls.some(([method, input]) => method === 'close' && (input as { method: string }).method === 'space.close.apply')).toBe(false)
    expect(localClose).not.toHaveBeenCalled(); expect(f.stops).not.toHaveBeenCalled()
    for (const input of inputs) expect(input).not.toHaveBeenCalled()
    expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
    return
  }
  if (process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM && entry === 'focus-menu') await writeFile(process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM + '-review.html', document.body.innerHTML)
  const feedback = (phase: string) => node.querySelector<HTMLElement>(`.${focusClose ? 'focus' : 'status'}-source-close-feedback [data-kind="source-close"][data-phase="${phase}"][data-operation-id]`)
  const closeDialog = () => document.querySelector('.confirmation-dialog')
  holdApply = new Promise<void>(done => { releaseApply = done })
  try {
    const confirm = document.querySelector<HTMLElement>('[data-confirm-label="Close"]:not([disabled])')!
    await act(async () => { confirm.click(); confirm.click() })
    await vi.waitFor(() => expect(closeDialog()).toBeNull())
    await vi.waitFor(() => expect(feedback('pending')?.textContent).toContain('视图关闭中'))
    if (holdCheckpoint) {
      await vi.waitFor(() => expect(attempts.length).toBeGreaterThan(0))
      expect(calls.mock.calls.filter(([method, input]) => method === 'close' && (input as { method: string }).method === 'space.close.apply')).toHaveLength(0)
      expect(feedback('pending')).not.toBeNull()
      const held = Object.values(JSON.parse(attempts[0]!).state.agentOperations) as Array<{ operationId: string }>
      expect(held.map(operation => operation.operationId)).toContain(feedback('pending')!.dataset.operationId)
    }
    if (entry === 'tab-x' && process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM)
      await writeFile(process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM + '-status-bar.html', document.body.innerHTML)
    if (verifyInFlight) {
      await checkWhileReplyIsWithheld('applied')
    }
    if (focusClose) {
      if (!verifyInFlight) expect(f.store.getState().layouts.otherDisplay!.groups[0]!.tabOrder).toContain('healthy-tab')
      const search = node.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
      search.focus()
      expect(document.activeElement).toBe(search)
      if (process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM && entry === 'focus-menu')
        await writeFile(process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM + '-pending.html', document.body.innerHTML)
    }
  } finally {
    letSave()
    await act(async () => releaseApply())
    holdApply = undefined
  }
  if (entry === 'lost-ack') {
    await vi.waitFor(() => expect(feedback('unconfirmed')).not.toBeNull())
    const original = feedback('unconfirmed')!.dataset.operationId
    const search = node.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
    expect(document.activeElement).toBe(search)
    expect(closeDialog()).toBeNull()
    if (process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM) await writeFile(process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM + '-unknown.html', document.body.innerHTML)
    await act(async () => feedback('unconfirmed')!.querySelector<HTMLButtonElement>('[data-operation-action="details"]')!.click())
    await vi.waitFor(() => expect(document.querySelector('.agent-operation-feedback__popover')?.textContent).toContain('acknowledgement unavailable'))
    if (process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM)
      await writeFile(process.env.AGENTMUX_SOURCE_CLOSE_VISUAL_DOM + '-details.html', document.body.innerHTML)
    const check = [...document.querySelectorAll<HTMLElement>('.agent-operation-feedback__popover button')].find(button => button.textContent === '核对原操作')!
    await act(async () => check.click())
    expect(calls.mock.calls.filter(([method, input]) => method === 'close' && (input as { method: string }).method === 'space.close.inspect').at(-1)?.[1])
      .toEqual({ ...destination, method: 'space.close.inspect', request: { operationId: original } })
  }
  {
    const applyCalls = () => calls.mock.calls.map((call, index) => [index, call] as const).filter(([, [method, input]]) =>
      method === 'close' && (input as { method: string }).method === 'space.close.apply')
    await vi.waitFor(() => expect(applyCalls()).toHaveLength(1))
    const [index, dispatched] = applyCalls()[0]!
    if (entry === 'lost-ack') await vi.waitFor(() => expect(feedback('succeeded')?.textContent).toContain('已关闭'))
    else if (verifyInFlight) {
      await expect(calls.mock.results[index]!.value).rejects.toThrow('Original write acknowledgement was lost')
      expect(feedback('unconfirmed')).toBeNull()
    }
    else expect(await calls.mock.results[index]!.value).toMatchObject({ operation: { outcome: 'applied', diskDurability: 'confirmed' } })
    const operationId = (dispatched[1] as import('../src/shared/source-workbench-close.js').SourceWorkbenchCloseCall).request.operationId
    expect((await bridge.api.call('close', { ...destination, method: 'space.close.inspect', request: { operationId } })).operation)
      .toMatchObject({ operationId, outcome: 'applied', diskDurability: 'confirmed' })
  }
  expect(f.store.getState().layouts.otherDisplay!.groups[0]!.tabOrder).not.toContain('healthy-tab')
  expect(f.store.getState().layouts.W!.groups[0]!.tabOrder).toContain('healthy-tab')
  expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
  expect(observer.getState().agentComposerDrafts[f.agent.agentSessionId]).toBe('Observer draft must not approve original close')
  if (entry === 'focus-unprojected') {
    expect(calls.mock.calls.find(([method]) => method === 'closeLocations')?.[1]).toMatchObject({ ...destination,
      member: { scope: 'tab', tabId: originalTab, regionId: originalRegion, kind: 'agent', agentSessionId: f.agent.agentSessionId } })
  } else expect(observer.getState().tabs[tabId]).toBeDefined()
  expect(localClose).not.toHaveBeenCalled(); expect(f.stops).not.toHaveBeenCalled()
  expect(calls.mock.calls.filter(([method, input]) => method === 'close' && (input as { method: string }).method === 'space.close.apply')).toHaveLength(1)
  expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
  if (entry === 'focus-last-visible') {
    expect(closeDialog()).toBeNull()
    const card = [...node.querySelectorAll<HTMLElement>('.focus-context[data-session-id]')].find(card => card.dataset.sessionId?.includes(f.agent.agentSessionId))!
    expect(card).toBeDefined()
    await act(async () => card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })))
    await vi.waitFor(() => expect([...document.querySelectorAll('[role="menuitem"]')].some(item => item.textContent === 'Close workface…')).toBe(true))
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Close workface…')!.click())
    await vi.waitFor(() => expect(document.querySelector('[data-confirm-label="Close"]:not([disabled])')).not.toBeNull())
    await act(async () => document.querySelector<HTMLElement>('[data-confirm-label="Close"]:not([disabled])')!.click())
    await vi.waitFor(() => expect(calls.mock.calls.filter(([method, input]) => method === 'close' && (input as { method: string }).method === 'space.close.apply')).toHaveLength(2))
    const applies = calls.mock.calls.map((call, index) => [index, call] as const).filter(([, [method, input]]) =>
      method === 'close' && (input as { method: string }).method === 'space.close.apply')
    expect(await calls.mock.results[applies[1]![0]]!.value).toMatchObject({ operation: { outcome: 'applied', diskDurability: 'confirmed' } })
    expect(applies[0]![1][1]).not.toEqual(applies[1]![1][1])
    expect(closeDialog()).toBeNull()
    let finalSnapshot!: Core.SpaceSnapshot
    await act(async () => { finalSnapshot = await bridge.api.call('snapshot', destination) })
    expect(finalSnapshot.scope.tabs.some(tab => tab.tabId === originalTab)).toBe(false)
    expect(finalSnapshot.scope.regions.some(region => region.regionId === originalRegion)).toBe(false)
    await vi.waitFor(async () => { await act(async () => {}); expect(observer.getState().tabs[tabId]).toBeUndefined() })
    await vi.waitFor(async () => { await act(async () => {}); expect([...node.querySelectorAll<HTMLElement>('.focus-context[data-session-id]')].some(card => card.dataset.sessionId?.includes(f.agent.agentSessionId))).toBe(false) })
    expect(observer.getState().agentComposerDrafts[f.agent.agentSessionId]).toBe('Observer draft must not approve original close')
    expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
    expect(f.stops).not.toHaveBeenCalled()
    expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
  }
}

async function sourceCloseObserver(f: Awaited<ReturnType<typeof fixture>>) {
  const config = f.store.getState().config!
  const { useAppStore: observer, prepareRendererUpdate } = await import('../src/renderer/src/store.js')
  const { api } = await import('../src/renderer/src/lib/api.js')
  const { WorkbenchUserStateStore } = await import('../src/main/workbench-user-state.js')
  const user = new WorkbenchUserStateStore(join(f.root, 'observer-user.json'))
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => user.read())
  vi.spyOn(api.ui, 'importWorkbenchState').mockImplementation(value => user.importIfAbsent(value))
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(value => user.write(value))
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue(undefined)
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [], timelines: {}, recoveryCandidates: [] })
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  const dispose = await observer.getState().initialize()
  cleanup.push(async () => { try { await prepareRendererUpdate('quit') } finally { dispose(); await user.flushDiagnostics() } })
  return { observer, api, user }
}

async function sourceCloseFixture(split = false, file = false) {
  const f = await fixture()
  const { createSpaceSessionsFixture } = await import('../../../packages/core/test/helpers/space-session-fixture.js')
  const { spaceMountTransport } = await import('./helpers/space-mount-fixture.js')
  const { originalSourceWorkspaceId, originalSourceTabProjectionId, originalSourceRegionProjectionId, originalSourceInputOwnerKey } = await import('../src/renderer/src/lib/original-space-navigation.js')
  const { splitWorkbenchRegion } = await import('@agentmux/layout')
  const source = await createSpaceSessionsFixture(cleanup)
  const agent = await source.d.put(f.agent.agentSessionId, 1, 'original-source-run')
  const admitted = await source.admit('D-in-B', source.d.owner.runtimeId, agent.agentSessionId, 'source-close-creation')
  if (split || file) {
    const before = (await source.b.spatial.read())!, tab = before.graph.tabs.find(tab => tab.tabId === admitted.address.tabId)!
    const regionId = 'retained-source-launcher', graph = structuredClone(before.graph)
    if (file) graph.regions = graph.regions.map(region => region.regionId === admitted.address.regionId ? {
      regionId: region.regionId, tabId: region.tabId, kind: 'file', agentSessionId: null, runId: null, execution: null,
      file: { workspaceId: admitted.address.workspaceId!, path: 'retained-source.txt' } } : region)
    graph.tabs = graph.tabs.map(current => current.tabId === tab.tabId ? { ...current, regionIds: [...current.regionIds, regionId] } : current)
    graph.regions.push({ regionId, tabId: tab.tabId, kind: 'launcher', agentSessionId: null, runId: null, execution: null })
    graph.tabLayouts[tab.tabId] = splitWorkbenchRegion(graph.tabLayouts[tab.tabId]!, admitted.address.regionId, 'right', regionId)
    await source.b.spatial.commit({ expectedRevision: before.revision, graph })
  }
  const sourceNative = vi.spyOn(source.d.core, 'runtimeSubject').mockRejectedValue(Error('Original Native observation unavailable'))
  const bridge = spaceMountTransport(cleanup, [{ id: 'source-close-route', carrier: {
    forwardRpc: source.b.rpc.call.bind(source.b.rpc), subscribeRpc: source.b.rpc.subscribe.bind(source.b.rpc) } }])
  const call = vi.spyOn(f.api.spaceMounts, 'call').mockImplementation(bridge.api.call)
  vi.spyOn(f.api.workbenchClose, 'call').mockImplementation((method, input) => f.rpc.call(method, input))
  const target = { hostId: 'source-close-route', reference: source.reference, zoneId: admitted.address.zoneId!, workspaceId: admitted.address.workspaceId! }
  const snapshot = await bridge.api.call('snapshot', { hostId: target.hostId, reference: target.reference })
  f.store.getState().mountSpace(target, false)
  f.store.getState().observeSpaceMount(target, { snapshot, reading: false })
  const workspaceId = originalSourceWorkspaceId(target), tabId = originalSourceTabProjectionId(target, admitted.address.tabId)
  const regionId = originalSourceRegionProjectionId(target, admitted.address.regionId)
  const groupId = f.store.getState().layouts[workspaceId]!.groups.find(group => group.tabOrder.includes(tabId))!.id
  const ownerKey = originalSourceInputOwnerKey(source.d.owner.runtimeId, agent.agentSessionId)
  f.store.getState().setAgentComposerDraft(ownerKey, 'Original unsent Source input')
  const close = { kind: split ? 'region' as const : 'tab-occurrence' as const, displayWorkspaceId: workspaceId, groupId, tabId, ...(split ? { regionId } : {}) }
  return { ...f, source, bridge, target, call, sourceNative, tabId, regionId, ownerKey, close, admitted }
}

it.runIf(business).each([false, true])('local close rejects a virtual Source position (split %s) and retains both same-SID owners', async split => {
  const f = await sourceCloseFixture(split), original = await f.source.d.core.readAgentSession(f.agent.agentSessionId)
  const graph = await f.source.b.spatial.read()
  await expect(f.store.getState().prepareWorkbenchClose({ target: f.close, keepAgentSessions: false })).rejects.toMatchObject({ code: 'WORKBENCH_CLOSE_TARGET_REQUIRED' })
  expect(f.call.mock.calls.some(([method]) => method === 'apply')).toBe(false)
  expect(await f.source.b.spatial.read()).toEqual(graph)
  expect(await f.source.d.core.readAgentSession(f.agent.agentSessionId)).toEqual(original)
  expect(f.store.getState().tabs[f.tabId]?.regions[f.regionId]).toBeDefined()
  expect(f.store.getState().agentComposerDrafts[f.ownerKey]).toBe('Original unsent Source input')
  expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
  expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
  expect(f.sourceNative).not.toHaveBeenCalled(); expect(f.stops).not.toHaveBeenCalled()
})

it.runIf(business)('a retained Source buffer whose original Region is confirmed absent can review and close locally', async () => {
  const f = await sourceCloseFixture(true, true)
  const surface = f.store.getState().tabs[f.tabId]!.regions[f.regionId]!
  if (surface.kind !== 'file') throw Error('Expected original File')
  const { documentKey } = await import('../src/renderer/src/lib/workbench-tabs.js')
  const { requiresSourceWorkbenchClose, sourceWorkbenchCloseReference } = await import('../src/renderer/src/lib/source-workbench-close.js')
  const key = documentKey(surface.workspaceId, surface.path)
  f.store.setState(state => ({ documents: { ...state.documents, [key]: { path: surface.path, content: 'Retained newer observer input', revision: 'retained-source-revision' } }, dirtyDocuments: { ...state.dirtyDocuments, [key]: true } }))
  const saved = (await f.source.b.spatial.read())!, graph = structuredClone(saved.graph)
  const { closeWorkbenchRegion } = await import('@agentmux/layout')
  graph.tabs = graph.tabs.map(tab => tab.tabId === f.admitted.address.tabId ? { ...tab, regionIds: ['retained-source-launcher'] } : tab)
  graph.regions = graph.regions.filter(region => region.regionId !== f.admitted.address.regionId)
  graph.tabLayouts[f.admitted.address.tabId] = closeWorkbenchRegion(graph.tabLayouts[f.admitted.address.tabId]!, f.admitted.address.regionId)!
  await f.source.b.spatial.commit({ expectedRevision: saved.revision, graph, allowEntityRemoval: true })
  const snapshot = await f.bridge.api.call('snapshot', { hostId: f.target.hostId, reference: f.target.reference })
  f.store.getState().observeSpaceMount(f.target, { snapshot, reading: false })
  expect(f.store.getState().tabs[f.tabId]?.regions[f.regionId]).toBeDefined()
  expect(requiresSourceWorkbenchClose(f.store.getState(), f.tabId, f.regionId)).toBe(false)
  const reference = { displayWorkspaceId: f.close.displayWorkspaceId, groupId: f.close.groupId, tabId: f.tabId, regionId: f.regionId }
  expect(sourceWorkbenchCloseReference(f.store.getState(), reference, 'tab')?.member.regionId).toBe('retained-source-launcher')
  const record = await f.store.getState().prepareWorkbenchClose({ target: { kind: 'region', ...reference }, keepAgentSessions: true })
  expect(record.plan.projection.drafts).toHaveLength(1)
  expect(record.plan.projection.source).toBeUndefined()
  expect(await f.store.getState().applyWorkbenchClose(record)).toBe(true)
  expect(f.store.getState().tabs[f.tabId]?.regions[f.regionId]).toBeUndefined()
  expect(f.call.mock.calls.some(([method]) => method === 'apply')).toBe(false)
  expect(f.stops).not.toHaveBeenCalled()
})

it.runIf(business)('a lost original close ACK is inspected by the same operation without replay or global membership deletion', async () => {
  const f = await fixture({ originalSource: true })
  f.store.setState(state => ({ layouts: { ...state.layouts, otherDisplay: createWorkspaceLayout('other-group', ['target-tab']) } }))
  const { prepareRendererUpdate } = await import('../src/renderer/src/store.js'); await prepareRendererUpdate('quit')
  const { bridge, destination, member } = await originalCloseBridge(f)
  const actual = bridge.api.call, calls: string[] = []
  const call: typeof actual = async (method, input, signal) => {
    calls.push(method === 'close' ? (input as { method: string }).method : method)
    const result = await actual(method, input, signal)
    if (method === 'close' && (input as { method: string }).method === 'space.close.apply') throw Error('Original effect ACK unavailable')
    return result
  }
  const record = (await call('close', { ...destination, method: 'space.close.prepare', member, request: { operationId: 'source-ack-inspect', target: { kind: 'tab-occurrence', displayWorkspaceId: 'W', groupId: 'G', tabId: member.tabId }, keepAgentSessions: true } })).operation!
  await expect(call('close', { ...destination, method: 'space.close.apply', request: { operationId: record.operationId, expectedPlanDigest: record.planDigest, decisions: core.spaceCloseDecisions(record.plan) } })).rejects.toThrow('Original effect ACK unavailable')
  const inspected = (await call('close', { ...destination, method: 'space.close.inspect', request: { operationId: record.operationId } })).operation!
  expect(inspected).toMatchObject({ outcome: 'applied', diskDurability: 'confirmed' })
  expect(calls.filter(method => method === 'space.close.apply')).toHaveLength(1)
  expect(f.store.getState().layouts.W!.groups[0]!.tabOrder).not.toContain('target-tab')
  expect(f.store.getState().layouts.otherDisplay!.groups[0]!.tabOrder).toContain('target-tab')
  expect(f.store.getState().documents[f.key]?.content).toBe('Original unsaved content')
  expect(f.stops).not.toHaveBeenCalled()
})

it.runIf(business)('an obtained original close ACK survives Renderer observation cancellation', async () => {
  const f = await fixture({ originalSource: true }), { bridge, destination, member } = await originalCloseBridge(f)
  const record = (await bridge.api.call('close', { ...destination, method: 'space.close.prepare', member, request: { operationId: 'source-ack-cancel',
    target: { kind: 'tab-occurrence', displayWorkspaceId: 'W', groupId: 'G', tabId: member.tabId }, keepAgentSessions: true } })).operation!
  const controller = new AbortController(), { createRendererSpaceMount } = await import('../src/renderer/src/lib/space-mount-api.js')
  const port = createRendererSpaceMount({ call: async (method, input) => {
    const result = await bridge.handlers.get('spaceMounts:call')!(bridge.event, 'cancel-after-original-ack', method, input)
    controller.abort(Error('Observation ended after original ACK'))
    return result
  } } as import('../src/shared/space-mount.js').SpaceMountPreloadApi)
  const result = await port.call('close', { ...destination, method: 'space.close.apply', request: { operationId: record.operationId,
    expectedPlanDigest: record.planDigest, decisions: core.spaceCloseDecisions(record.plan) } }, controller.signal)
  expect(controller.signal.aborted).toBe(true)
  expect(result.operation).toMatchObject({ outcome: 'applied', diskDurability: 'confirmed' })
  expect(f.store.getState().layouts.W!.groups[0]!.tabOrder).not.toContain(member.tabId)
  expect(f.stops).toHaveBeenCalledTimes(1) // The explicitly reviewed raw Terminal, never the Agent.
  expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
})

it.runIf(business)('compiled CLI closes the exact frozen raw Run and reviewed dirty file through the original Main and Renderer owners', async () => {
  const f = await fixture(), before = await readFile(join(f.root, 'sessions.json'))
  const prepared = f.prepared(await f.prepare('reviewed-close'))
  expect(prepared).toMatchObject({ phase: 'prepared', diskDurability: 'confirmed', preparedBy: { kind: 'user' } })
  expect(prepared.plan.projection.drafts).toHaveLength(1); expect(f.stops).not.toHaveBeenCalled()
  expect(JSON.stringify(prepared)).not.toContain('Original unsaved content')
  const applied = f.prepared(await f.apply(prepared))
  expect(applied).toMatchObject({ phase: 'settled', outcome: 'applied', approvedBy: prepared.preparedBy,
    clientProjection: { removedRegions: ['raw-region', 'file-region'], retainedRegions: [], save: { diskDurability: 'confirmed' } }, spatialContribution: { save: { diskDurability: 'confirmed' } } })
  expect(f.stops).toHaveBeenCalledTimes(1)
  expect((await f.native.client.status(f.run.runId)).state.type).toBe('exited')
  expect(f.store.getState().tabs['target-tab']).toBeUndefined()
  expect(f.store.getState().tabs['healthy-tab']).toBeDefined()
  expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
  await f.host.client.writeAgent({ agentSessionId: f.agent.agentSessionId, expectedRun: f.agent.run, data: 'healthy-after-close', source: 'user' })
  expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
  expect(await readFile(join(f.root, 'sessions.json'))).toEqual(before)
  expect((await f.spatial.read())!.graph.tabs.some(t => t.tabId === 'target-tab')).toBe(false)
  expect(JSON.parse((await f.user.read())!).state.agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
  expect(f.prepared(await f.apply(prepared))).toEqual(applied); expect(f.stops).toHaveBeenCalledTimes(1)
  expect((await f.rpc.call('space.close.inspect', { operationId: prepared.operationId })).operation).toEqual(applied)
})

it.runIf(business)('prepared and unknown IDs are discoverable after owner reopen without replay or Native activation, and managed apply is refused', async () => {
  const f = await fixture(), prepared = f.prepared(await f.prepare('prepared-original'))
  const request = { operationId: 'managed-original', target: prepared.request.target, keepAgentSessions: false }
  const managed = (await f.managed.call('space.close.prepare', request)).operation!
  expect(managed.preparedBy).toMatchObject({ kind: 'agent', id: f.agent.agentSessionId })
  await expect(f.managed.call('space.close.apply', { operationId: managed.operationId, expectedPlanDigest: managed.planDigest, decisions: core.spaceCloseDecisions(managed.plan) })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  const originalStop = f.stops.getMockImplementation()
  f.stops.mockRejectedValueOnce(Error('Private Native Stop observation unavailable'))
  const unknown = await f.apply(prepared)
  expect(unknown.code, unknown.stdout).toBe(1)
  expect(JSON.parse(unknown.stdout).result.operation.outcome).toBe('partial')
  expect(f.store.getState().tabs['target-tab']?.regions['raw-region']).toBeDefined()
  expect((await f.native.client.status(f.run.runId)).state.type).toBe('running')
  f.reopenOwner()
  const originalCalls = vi.spyOn(f.runtime, 'callOriginalCore')
  const list = await f.rpc.call('space.close.ls', { limit: 1 })
  expect(list.coverage).toBe('live-page'); expect(list.items).toHaveLength(1)
  const next = list.nextCursor ? await f.rpc.call('space.close.ls', { limit: 10, cursor: list.nextCursor }) : list
  expect([...list.items, ...next.items].map(o => o.operationId)).toContain('prepared-original')
  const inspection = await f.rpc.call('space.close.inspect', { operationId: prepared.operationId })
  expect(inspection.operation).toMatchObject({ outcome: 'partial', diskDurability: 'confirmed', resources: [{ outcome: 'unknown' }] })
  expect(originalCalls.mock.calls.some(([, method]) => method === 'terminal.operation.inspect')).toBe(true)
  expect(originalCalls.mock.calls.filter(([, method]) => method === 'terminal.stop')).toHaveLength(0)
  expect((await f.apply(prepared)).code).toBe(1); expect(f.stops).toHaveBeenCalledTimes(1)
  expect((await f.managed.call('space.close.ls', {})).items.map(o => o.operationId)).toEqual(['managed-original'])
  expect(originalStop).toBeUndefined()
})

async function successorFixture() {
  const f = await fixture()
  const next = await f.host.client.createTerminal({ command: process.execPath, args: ['-e', 'process.stdin.resume()'], workspacePath: f.root, createOperationId: 'successor' })
  const current = { ...f.agent, retiredRuns: [f.agent.run], run: { runId: next.runId }, updatedAt: 2 }
  await (f.host.client as any).store.compareAndSwap(f.agent, current)
  await (f.host.client as any).registry.load('local')
  return { f, current, next }
}
it.runIf(business)('exact Agent Stop keeps its discriminated Run fence, rejects unfenced or non-Stop misuse and never stops a successor', async () => {
  const { f, next } = await successorFixture()
  const env = objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: `unix:${join(f.root, 'control.sock')}` })
  const race = await runCompiledObjectCli(['agent', 'stop', '--session', f.agent.agentSessionId, '--run', f.agent.run.runId, '--operation-id', 'frozen-old-run'], env)
  expect(race.code, race.stdout).toBe(1)
  expect(f.stops).not.toHaveBeenCalled()
  expect((await f.native.client.status(next.runId)).state.type).toBe('running')
  const { rpcControlRequest } = await import('../../../packages/core/src/rpc-business-codec.js')
  for (const method of ['agent.interrupt', 'agent.resume', 'agent.stop'] as const) {
    expect(() => rpcControlRequest(method, { target: { kind: 'agent-run', agentSessionId: f.agent.agentSessionId }, ...(method === 'agent.stop' ? {} : { expectedRun: f.agent.run }) })).toThrow()
  }
  expect(() => rpcControlRequest('agent.stop', { target: { kind: 'agent-session', agentSessionId: f.agent.agentSessionId }, expectedRun: f.agent.run })).toThrow()
})

it.runIf(business).each([false, true])('compiled Agent Stop exact=%s preserves the original business operation receipt through both services', async exact => {
  const f = await fixture(), operationId = exact ? 'exact-native-stop' : 'current-native-stop'
  const result = await runCompiledObjectCli(['agent', 'stop', '--session', f.agent.agentSessionId, ...(exact ? ['--run', f.agent.run.runId] : []), '--operation-id', operationId],
    objectCliEnvironment(f.root, { AGENTMUX_RPC_ENDPOINT: `unix:${join(f.root, 'control.sock')}` }))
  expect(result.code, result.stderr || result.stdout).toBe(0)
  expect(JSON.parse(result.stdout).result.receipt).toMatchObject({ operationId, agentSessionId: f.agent.agentSessionId, expectedRun: f.agent.run, admission: 'new' })
  expect(f.stops).toHaveBeenCalledTimes(1)
  expect((await f.native.client.status(f.other.runId)).state.type).toBe('exited')
  expect((await f.rpc.call('agent.stop.inspect', { agentSessionId: f.agent.agentSessionId, expectedRun: f.agent.run, operationId })).operationIdMatched).toBe(true)
})

it.runIf(business && Boolean(process.env.AGENTMUX_WORKBENCH_LEGACY_BASE))('qualifies the exact mixed-version codec receiver against the current compiled CLI without a current-Run downgrade', async () => {
  const { f, current, next } = await successorFixture()
  // Compile the actual frozen pre-feature receiver codecs, with their original
  // module contents. The Unix/compiled-CLI boundary is real; this deliberately
  // does not claim to start an entire older installed App.
  const base = process.env.AGENTMUX_WORKBENCH_LEGACY_BASE!
  const frozen = (file: string) => execFileSync('git', ['show', `${base}:packages/core/src/${file}`], { encoding: 'utf8' })
  const receiverPath = join(f.root, 'original-receiver.mjs')
  await build({ stdin: { contents: frozen('rpc-business-codec.ts'), resolveDir: resolve('packages/core/src'), sourcefile: 'rpc-business-codec.ts', loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', outfile: receiverPath,
    banner: { js: "import { createRequire as privateRequire } from 'node:module';const require=privateRequire(import.meta.url);" }, plugins: [{ name: 'frozen-original-codec', setup(b) {
      b.onLoad({ filter: /\/control-codec\.ts$/ }, () => ({ contents: frozen('control-codec.ts'), loader: 'ts' }))
    } }] })
  const receiver = new ObjectCliProbe(async request => {
    // Native Node loads this frozen receiver; a test-runner module transform is
    // deliberately not used for mixed-version protocol acceptance.
    let parsed: any
    try {
      parsed = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
        'import{readFileSync}from"node:fs";const m=await import(process.argv[1]);const q=JSON.parse(readFileSync(0,"utf8"));try{console.log(JSON.stringify(m.rpcControlRequest(q.method,q.params)))}catch(e){console.log(JSON.stringify({rejected:{code:e.code,message:e.message}}))}',
        receiverPath], { encoding: 'utf8', input: JSON.stringify(request) }))
    } catch (error) { throw Error('The frozen receiver process failed before protocol acceptance: ' + String(error)) }
    if (parsed.rejected) throw Object.assign(Error(parsed.rejected.message), { code: parsed.rejected.code })
    // A faulty downgrade is consequential: the exact private successor would
    // actually be stopped by the original current-intent consumer.
    await f.host.client.stopAgent(parsed.target.agentSessionId, current.run, { operationId: 'old-receiver-current-intent' })
    throw Object.assign(Error('Old receiver accepted an unsafe current intent.'), { code: 'PRIVATE_UNSAFE_DOWNGRADE' })
  }); await receiver.start(); cleanup.push(() => receiver.stop())
  const oldResult = await receiver.run(['agent', 'stop', '--session', f.agent.agentSessionId, '--run', f.agent.run.runId, '--operation-id', 'old-codec-fence'])
  expect(oldResult.code).toBe(1)
  expect(JSON.parse(oldResult.stderr).error.code).toBe('INVALID_CONTROL_REQUEST')
  expect(receiver.requests).toHaveLength(1)
  expect(receiver.requests[0]!.params).toMatchObject({ target: { kind: 'agent-run', agentSessionId: f.agent.agentSessionId }, expectedRun: f.agent.run })
  expect(f.stops).not.toHaveBeenCalled()
  expect((await f.native.client.status(next.runId)).state.type).toBe('running')
  if (process.env.AGENTMUX_WORKBENCH_LEGACY_PROOF) await writeFile(process.env.AGENTMUX_WORKBENCH_LEGACY_PROOF, JSON.stringify({
    schema: 'agentmux.workbench-close-legacy-codec.v1', base,
    originalBlobs: Object.fromEntries(['rpc-business-codec.ts', 'control-codec.ts'].map(file => [file, execFileSync('git', ['rev-parse', `${base}:packages/core/src/${file}`], { encoding: 'utf8' }).trim()])),
    bundleSha256: createHash('sha256').update(await readFile(receiverPath)).digest('hex'),
    currentSourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    currentCompiledCliSha256: createHash('sha256').update(await readFile(resolve('packages/core/dist/agentmux.js'))).digest('hex'),
    actualWire: receiver.requests[0], rejectedCode: JSON.parse(oldResult.stderr).error.code, stopCalls: f.stops.mock.calls.length,
    successorState: (await f.native.client.status(next.runId)).state.type,
    scope: 'Explicit opt-in frozen old codec/real Node receiver and current compiled CLI over private Unix transport; not an entire old App.'
  }, null, 2) + '\n')
})

it.runIf(business)('input typed during a real external Stop wait survives final dirty CAS and retains only that changed File Region', async () => {
  const f = await fixture(), prepared = f.prepared(await f.prepare('dirty-during-stop'))
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(yes => { entered = yes }), held = new Promise<void>(yes => { release = yes })
  const native = (f.host.client as any).kernel.client
  const originalStop = native.stop.bind(native)
  vi.spyOn(native, 'stop').mockImplementationOnce(async (...args: any[]) => { entered(); await held; return originalStop(...args) })
  const applying = f.apply(prepared)
  await started
  const state = f.store.getState()
  f.store.setState({ documents: { ...state.documents, [f.key]: { ...state.documents[f.key]!, content: 'New input with dirty still true' } }, documentGenerations: { ...state.documentGenerations, [f.key]: 2 } })
  release()
  const result = await applying
  expect(result.code, result.stderr).toBe(1)
  const receipt = JSON.parse(result.stdout).result.operation
  expect(receipt).toMatchObject({ outcome: 'partial', clientProjection: { removedRegions: ['raw-region'], retainedRegions: ['file-region'] } })
  expect(f.store.getState().documents[f.key]?.content).toBe('New input with dirty still true')
  expect(f.store.getState().dirtyDocuments[f.key]).toBe(true)
  expect(f.store.getState().tabs['target-tab']?.regions['file-region']).toBeDefined()
  expect((await f.native.client.status(f.run.runId)).state.type).toBe('exited')
  expect(f.stops).toHaveBeenCalledTimes(1)
})

it.runIf(business)('wrong decisions, a new outside View and a single-Region target never authorize another resource or whole Tab', async () => {
  const f = await fixture(), plan = f.prepared(await f.prepare('outside-view'))
  await expect(f.rpc.call('space.close.apply', { operationId: plan.operationId, expectedPlanDigest: plan.planDigest, decisions: [] })).rejects.toMatchObject({ code: 'WORKBENCH_CLOSE_DECISIONS_REQUIRED' })
  expect(f.stops).not.toHaveBeenCalled()
  const { createWorkbenchTab } = await import('../src/renderer/src/lib/workbench-tabs.js')
  const raw = f.store.getState().sessions.find(s => s.control.kind === 'terminal' && s.control.run.runId === f.run.runId)!
  const outside = createWorkbenchTab('new-outside-view', { kind: 'terminal', phase: 'attached', workspaceId: 'W', regionId: 'outside-raw', sessionId: raw.id })
  const state = f.store.getState(), layout = state.layouts.W!
  f.store.setState({ tabs: { ...state.tabs, [outside.id]: outside }, layouts: { ...state.layouts, W: { ...layout, groups: layout.groups.map(g => ({ ...g, tabOrder: [...g.tabOrder, outside.id] })) } } })
  expect((await f.apply(plan)).code).toBe(1)
  expect(f.stops).not.toHaveBeenCalled(); expect(f.store.getState().tabs['target-tab']).toBeDefined()
  expect((await f.native.client.status(f.run.runId)).state.type).toBe('running')
  const region = f.prepared(await f.cli('prepare', { operationId: 'only-file-region', keepAgentSessions: false,
    target: { kind: 'region', displayWorkspaceId: 'W', groupId: 'G', tabId: 'target-tab', regionId: 'file-region' } }))
  expect(f.prepared(await f.apply(region)).clientProjection).toMatchObject({ removedRegions: ['file-region'], retainedRegions: [] })
  expect(f.store.getState().tabs['target-tab']?.regions['raw-region']).toBeDefined()
  const sole = await f.cli('prepare', { operationId: 'cannot-expand-region', keepAgentSessions: false,
    target: { kind: 'region', displayWorkspaceId: 'W', groupId: 'G', tabId: 'target-tab', regionId: 'raw-region' } })
  expect(sole.code).toBe(1); expect(f.stops).not.toHaveBeenCalled()
  expect(f.store.getState().tabs['new-outside-view']).toBeDefined()
})

it.runIf(business)('obtained Native ACK survives a missing Main receipt member; a cold read lists that original ID as unconfirmed without replay', async () => {
  const f = await fixture(), plan = f.prepared(await f.prepare('ack-before-member-loss'))
  const path = f.user.path + '.close-operations/' + createHash('sha256').update(plan.operationId).digest('hex') + '.json'
  const native = (f.host.client as any).kernel.client, actual = native.stop.bind(native)
  vi.spyOn(native, 'stop').mockImplementationOnce(async (...args: any[]) => {
    const ack = await actual(...args)
    await rm(path)
    return ack
  })
  const result = await f.apply(plan)
  expect(result.code).toBe(1)
  const record = JSON.parse(result.stdout).result.operation
  expect(record).toMatchObject({ outcome: 'unknown', diskDurability: 'unconfirmed', resources: [{ outcome: 'acknowledged', receipt: { outcome: 'applied', acknowledgement: { kind: 'stop', runId: f.run.runId } } }] })
  expect((await f.rpc.call('space.close.inspect', { operationId: plan.operationId })).operation).toEqual(record)
  expect(f.store.getState().tabs['target-tab']).toBeDefined()
  f.reopenOwner()
  const list = await f.rpc.call('space.close.ls', {})
  expect(list).toMatchObject({ availability: 'partial', items: [{ operationId: plan.operationId, phase: 'unconfirmed', outcome: 'unknown' }] })
  await expect(f.rpc.call('space.close.inspect', { operationId: plan.operationId })).rejects.toMatchObject({ code: 'WORKBENCH_CLOSE_UNCONFIRMED' })
  expect((await f.apply(plan)).code).toBe(1); expect(f.stops).toHaveBeenCalledTimes(1)
})

it.runIf(business)('a late real Stop ACK updates only the original facts and never consumes later input or removes the retained Region again', async () => {
  const f = await fixture(), plan = f.prepared(await f.prepare('late-original-stop'))
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(yes => { entered = yes }), held = new Promise<void>(yes => { release = yes })
  const native = (f.host.client as any).kernel.client, actual = native.stop.bind(native)
  vi.spyOn(native, 'stop').mockImplementationOnce(async (...args: any[]) => { entered(); await held; return actual(...args) })
  const applying = f.apply(plan); await started
  await f.host.client.writeAgent({ agentSessionId: f.agent.agentSessionId, expectedRun: f.agent.run, data: 'healthy-during-close-observation', source: 'user' })
  const result = await applying
  expect(result.code).toBe(1)
  expect(JSON.parse(result.stdout).result.operation).toMatchObject({ outcome: 'partial', resources: [{ outcome: 'unknown' }], clientProjection: { retainedRegions: ['raw-region'] } })
  f.store.getState().setAgentComposerDraft('healthy-region', 'New draft after unknown close')
  release()
  await vi.waitFor(async () => expect((await f.rpc.call('space.close.inspect', { operationId: plan.operationId })).operation?.resources[0]).toMatchObject({ outcome: 'acknowledged', receipt: { acknowledgement: { kind: 'stop' } } }), { timeout: 5000 })
  expect(f.store.getState().tabs['target-tab']?.regions['raw-region']).toBeDefined()
  expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('New draft after unknown close')
  expect(f.stops).toHaveBeenCalledTimes(1)
  expect((await f.apply(plan)).code).toBe(1); expect(f.stops).toHaveBeenCalledTimes(1)
})

it.runIf(business)('original managed preparation and transport-approved Device execution retain distinct actors through the real trusted child channel', async () => {
  const f = await fixture(), input = { operationId: 'device-reviewed-close', target: { kind: 'tab-occurrence' as const, displayWorkspaceId: 'W', groupId: 'G', tabId: 'target-tab' }, keepAgentSessions: false }
  const prepared = (await f.managed.call('space.close.prepare', input)).operation!
  const authority = await f.host.deviceAuthority(), key = Buffer.alloc(32, 17).toString('base64'), device = await authority.authorizeKey(key)
  const actor = { kind: 'device' as const, id: `${authority.hostId}:${device.deviceId}` }, observation = authority.observe(device)
  cleanup.push(async () => observation.dispose())
  let receive: ((frame: any) => void) | undefined
  const frames = f.host.server.openAuthenticatedFrames({ authorization: { principal: actor, signal: observation.signal, assertCurrent: () => authority.assertCurrentKey(device, key) }, send: frame => { receive?.(frame) }, close: () => {} })
  cleanup.push(async () => frames.dispose())
  const result = await new Promise<any>((yes, no) => {
    receive = frame => { if (frame.id === 1) frame.error ? no(frame.error) : yes(frame.result) }
    void frames.receive({ jsonrpc: '2.0', id: 1, method: 'space.close.apply', params: { operationId: input.operationId, expectedPlanDigest: prepared.planDigest, decisions: core.spaceCloseDecisions(prepared.plan) } }).catch(no)
  })
  expect(result.operation).toMatchObject({ outcome: 'applied', preparedBy: { kind: 'agent', id: f.agent.agentSessionId }, approvedBy: actor,
    resources: [{ receipt: { actor, target: { run: { runId: f.run.runId } } } }] })
  expect(f.stops).toHaveBeenCalledTimes(1)
})

it.runIf(business)('Keep choice cannot broaden a human review after another Region or display occurrence appears between the two real preparations', async () => {
  const f = await fixture()
  const { samePreparedCloseReview } = await import('../src/renderer/src/lib/workbench-close-owner.js')
  const { addWorkbenchRegion } = await import('../src/renderer/src/lib/workbench-tabs.js')
  const stop = f.prepared(await f.prepare('review-before-new-region'))
  const before = f.store.getState(), tab = before.tabs['target-tab']!
  f.store.setState({ tabs: { ...before.tabs, [tab.id]: addWorkbenchRegion(tab, 'file-region', 'right', { kind: 'launcher', regionId: 'new-unreviewed-region', workspaceId: 'W' }) } })
  const keep = f.prepared(await f.cli('prepare', { operationId: 'keep-after-new-region', target: stop.plan.target, keepAgentSessions: true }))
  expect(samePreparedCloseReview(stop, keep)).toBe(false)
  expect(f.store.getState().tabs['target-tab']?.regions['new-unreviewed-region']).toBeDefined()
  // A second change to display membership also requires a current review even
  // when every existing surface/draft still compares equal.
  const current = f.store.getState(), layout = current.layouts.W!
  f.store.setState({ layouts: { ...current.layouts, W: { ...layout, groups: [...layout.groups, { ...layout.groups[0]!, id: 'new-display-group', tabOrder: [tab.id], activeTabId: tab.id }] } } })
  const another = f.prepared(await f.cli('prepare', { operationId: 'keep-after-new-occurrence', target: stop.plan.target, keepAgentSessions: true }))
  expect(samePreparedCloseReview(keep, another)).toBe(false)
  expect(f.stops).not.toHaveBeenCalled()
})

it.runIf(business)('real Renderer capture and portable RPC accept 513 existing lightweight Regions within the actual carrier byte budget', async () => {
  const f = await fixture(), { createWorkbenchTab, addWorkbenchRegion } = await import('../src/renderer/src/lib/workbench-tabs.js')
  let tab = createWorkbenchTab('many-regions', { kind: 'launcher', regionId: 'light-0', workspaceId: 'W' })
  for (let i = 1; i <= 512; i++) tab = addWorkbenchRegion(tab, 'light-0', 'right', { kind: 'launcher', regionId: 'light-' + i, workspaceId: 'W' })
  const current = f.store.getState(), layout = current.layouts.W!
  f.store.setState({ tabs: { ...current.tabs, [tab.id]: tab }, layouts: { ...current.layouts, W: { ...layout, groups: layout.groups.map(g => ({ ...g, tabOrder: [...g.tabOrder, tab.id] })) } } })
  const record = f.prepared(await f.cli('prepare', { operationId: 'original-large-lightweight-view', target: { kind: 'tab-occurrence', displayWorkspaceId: 'W', groupId: 'G', tabId: tab.id }, keepAgentSessions: false }))
  expect(record.plan.projection.surfaces).toHaveLength(513)
  expect(record.plan.children).toEqual([])
  expect(f.stops).not.toHaveBeenCalled()
  expect(Object.keys(f.store.getState().tabs[tab.id]!.regions)).toHaveLength(513)
})

it.runIf(business)('a late old Monaco dispose cannot clear a new editor composition or authorize discard of its original File Region', async () => {
  const f = await fixture(), { FileSourceEditor } = await import('../src/renderer/src/components/FileSourceEditor.js')
  const { hasNoteComposition } = await import('../src/renderer/src/lib/note-live-merge.js')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const node = document.createElement('div'); document.body.append(node)
  const { createClientUiRoot } = await import('./helpers/client-ui-render.js')
  const root = createClientUiRoot(node)
  cleanup.push(async () => { await act(async () => root.unmount()); node.remove() })
  await act(async () => root.render(createElement(FileSourceEditor, { tabId: 'target-tab', surface: { kind: 'file', regionId: 'file-region', workspaceId: 'W', path: 'draft.txt' }, viewState: createRef() })))
  const editor = () => {
    let begin!: () => void, end!: () => void, dispose!: () => void
    const object = { layout() {}, focus() {}, getContainerDomNode: () => node, addCommand() {}, addAction() {}, createContextKey: () => ({ set() {} }),
      onDidChangeCursorSelection() {}, onDidCompositionStart(cb: () => void) { begin = cb }, onDidCompositionEnd(cb: () => void) { end = cb },
      onDidDispose(cb: () => void) { dispose = cb }, getModel: () => null }
    return { object, begin: () => begin(), end: () => end(), dispose: () => dispose() }
  }
  const old = editor(), next = editor()
  await act(async () => sourceEditor.mount!(old.object, monacoKeybindingConstants()))
  old.begin()
  await act(async () => sourceEditor.mount!(next.object, monacoKeybindingConstants()))
  next.begin(); old.dispose()
  expect(hasNoteComposition(f.key)).toBe(true)
  const request = { keepAgentSessions: false, target: { kind: 'region', displayWorkspaceId: 'W', groupId: 'G', tabId: 'target-tab', regionId: 'file-region' } }
  const blocked = f.prepared(await f.cli('prepare', { ...request, operationId: 'new-editor-still-composing' }))
  expect(blocked.plan.projection.surfaces[0]!.blocker).toBe('draft-busy')
  expect((await f.apply(blocked)).code).toBe(1)
  expect(f.store.getState().tabs['target-tab']?.regions['file-region']).toBeDefined()
  expect(f.store.getState().documents[f.key]?.content).toBe('Original unsaved content')
  next.end(); old.begin()
  expect(hasNoteComposition(f.key)).toBe(false)
  next.begin(); next.dispose()
  expect(hasNoteComposition(f.key)).toBe(false)
  const ended = f.prepared(await f.cli('prepare', { ...request, operationId: 'new-editor-ended' }))
  expect(f.prepared(await f.apply(ended)).outcome).toBe('applied')
  expect(f.store.getState().tabs['target-tab']?.regions['file-region']).toBeUndefined()
  expect(f.stops).not.toHaveBeenCalled()
})

it.runIf(business).each(['Keep Session & Close', 'Stop & Close'])('actual GUI %s consumes the same original Main plan and resource owners as CLI', async choice => {
  const f = await fixture(), { useWorkbenchTabsClose } = await import('../src/renderer/src/hooks/useWorkbenchTabsClose.js')
  const { installNativePopover } = await import('./fixtures/mote-workface.js')
  const restorePopover = installNativePopover(); cleanup.push(async () => restorePopover())
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const calls = vi.spyOn(f.api.workbenchClose, 'call').mockImplementation((method, input) => f.rpc.call(method, input))
  const visual = choice === 'Stop & Close' ? process.env.AGENTMUX_WORKBENCH_CLOSE_VISUAL_DOM : undefined
  const { AgentOperationFeedback } = await import('../src/renderer/src/components/AgentOperationFeedback.js')
  let releaseVisual: (() => void) | undefined
  if (visual) {
    const native = (f.host.client as any).kernel.client, stop = native.stop.bind(native)
    const held = new Promise<void>(resolve => { releaseVisual = resolve })
    vi.spyOn(native, 'stop').mockImplementationOnce(async (...args: any[]) => { await held; return stop(...args) })
    cleanup.push(async () => releaseVisual?.())
  }
  const { createClientUiRoot } = await import('./helpers/client-ui-render.js')
  const node = document.createElement('div'); document.body.append(node); const root = createClientUiRoot(node)
  cleanup.push(async () => { await act(async () => root.unmount()); node.remove() })
  function Consumer() {
    const close = useWorkbenchTabsClose()
    return createElement(Fragment, null, createElement('button', { onClick: () => void close.request({ workspaceId: 'W', group: { id: 'G', tabOrder: ['target-tab', 'healthy-tab'] }, tabIds: ['healthy-tab'], subject: 'Original Agent' }) }, 'Close original Agent View'), createElement(AgentOperationFeedback, { subject: { hostId: 'local', agentSessionId: f.agent.agentSessionId } }), close.dialog)
  }
  await act(async () => root.render(createElement(Consumer)))
  await act(async () => node.querySelector<HTMLButtonElement>('button')!.click())
  await vi.waitFor(() => expect([...document.querySelectorAll('button')].some(b => b.textContent === choice), JSON.stringify({ error: f.store.getState().error, calls: calls.mock.calls, html: document.body.innerHTML })).toBe(true), { timeout: 5000 })
  if (visual) await writeFile(visual + '-confirmation.html', document.body.innerHTML)
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === choice)!
  await act(async () => button.click())
  if (visual) {
    await vi.waitFor(() => expect(document.querySelector('.agent-operation-feedback')).not.toBeNull())
    await act(async () => document.querySelector<HTMLElement>('.agent-operation-feedback__label')!.click())
    await writeFile(visual + '-pending.html', document.body.innerHTML)
    await writeFile(visual + '-original-operation.json', JSON.stringify({ agentOperations: f.store.getState().agentOperations, healthyDraft: f.store.getState().agentComposerDrafts['healthy-region'], stopCalls: f.stops.mock.calls.length }, null, 2))
    releaseVisual?.()
  }
  await vi.waitFor(async () => {
    const applied = calls.mock.calls.find(([method]) => method === 'space.close.apply')?.[1] as Core.SpaceCloseParams['space.close.apply'] | undefined
    const result = applied ? await f.rpc.call('space.close.inspect', { operationId: applied.operationId }) : null
    expect(f.store.getState().tabs['healthy-tab'], JSON.stringify({ error: f.store.getState().error, result })).toBeUndefined()
  }, { timeout: 5000 })
  expect(calls.mock.calls.filter(([method]) => method === 'space.close.apply')).toHaveLength(1)
  await calls.mock.results[calls.mock.calls.findIndex(([method]) => method === 'space.close.apply')]!.value
  expect(f.store.getState().tabs['target-tab']?.regions['file-region']).toBeDefined()
  expect(f.store.getState().documents[f.key]?.content).toBe('Original unsaved content')
  if (choice === 'Keep Session & Close') {
    expect(f.stops).not.toHaveBeenCalled()
    await f.host.client.writeAgent({ agentSessionId: f.agent.agentSessionId, expectedRun: f.agent.run, data: 'healthy-kept-original-Agent', source: 'user' })
    expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
  } else {
    expect(f.stops).toHaveBeenCalledTimes(1)
    expect((await f.native.client.status(f.other.runId)).state.type).toBe('exited')
    const apply = calls.mock.calls.find(([method]) => method === 'space.close.apply')![1] as Core.SpaceCloseParams['space.close.apply']
    expect((await f.rpc.call('space.close.inspect', { operationId: apply.operationId })).operation).toMatchObject({ outcome: 'applied', resources: [{ receipt: { agentSessionId: f.agent.agentSessionId, expectedRun: f.agent.run } }] })
  }
})

it.runIf(business).each(['missing', 'exited', 'successor'])('a real original Agent Stop ACK consumes only its unchanged View after the snapshot becomes %s', async observation => {
  const f = await fixture(), actual = f.host.client.stopAgent.bind(f.host.client)
  vi.spyOn(f.host.client, 'stopAgent').mockImplementationOnce(async (...args) => {
    const receipt = await actual(...args)
    const state = f.store.getState()
    f.store.setState({ sessions: observation === 'missing' ? state.sessions.filter(s => s.id !== f.agent.agentSessionId)
      : state.sessions.map(s => s.id !== f.agent.agentSessionId || s.control.kind !== 'agent' ? s : observation === 'exited' ? { ...s, processState: 'exited' as const }
        : { ...s, control: { ...s.control, run: { runId: f.run.runId } } }) })
    return receipt
  })
  const prepared = f.prepared(await f.cli('prepare', { operationId: 'retired-ack-' + observation,
    target: { kind: 'tab-occurrence', displayWorkspaceId: 'W', groupId: 'G', tabId: 'healthy-tab' }, keepAgentSessions: false }))
  const result = await f.apply(prepared)
  if (observation === 'successor') {
    expect(result.code).toBe(1)
    expect(f.store.getState().tabs['healthy-tab']?.regions['healthy-region']).toBeDefined()
  } else {
    expect(f.prepared(result)).toMatchObject({ outcome: 'applied', resources: [{ outcome: 'acknowledged', receipt: { agentSessionId: f.agent.agentSessionId, expectedRun: f.agent.run } }] })
    expect(f.store.getState().tabs['healthy-tab']).toBeUndefined()
  }
  expect(f.stops).toHaveBeenCalledTimes(1)
  expect((await f.native.client.status(f.run.runId)).state.type).toBe('running')
  expect(f.store.getState().documents[f.key]?.content).toBe('Original unsaved content')
})

it.runIf(business)('loss of a namespace already confirmed by this Main is unknown rather than a missing operation or a complete empty list', async () => {
  const f = await fixture(), prepared = f.prepared(await f.prepare('known-before-namespace-loss'))
  await rm(f.user.path + '.close-operations', { recursive: true })
  await expect(f.rpc.call('space.close.inspect', { operationId: prepared.operationId })).rejects.toMatchObject({ code: 'WORKBENCH_CLOSE_UNCONFIRMED' })
  await expect(f.rpc.call('space.close.ls', {})).rejects.toMatchObject({ code: 'WORKBENCH_CLOSE_UNCONFIRMED' })
  expect((await f.apply(prepared)).code).toBe(1)
  expect(f.stops).not.toHaveBeenCalled()
  expect(f.store.getState().tabs['target-tab']).toBeDefined()
})

it.runIf(business)('coordinates sibling Browser closes without reserving other Tabs or consuming a changed page', async () => {
  const f = await fixture(), { addWorkbenchRegion } = await import('../src/renderer/src/lib/workbench-tabs.js')
  const page = (id: string) => ({
    kind: 'browser' as const, id, browserId: id, regionId: id, workspaceId: 'W', navigationId: 'original', profileId: null,
    mode: 'normal' as const, driving: false, appLinkPrompt: null,
    url: 'about:blank', title: '', loading: false, canGoBack: false, canGoForward: false, viewport: 'responsive' as const, error: null,
    control: { owner: 'human' as const, activeOperationId: null, revision: 1, inputIsolation: 'inactive' as const, agent: null }
  })
  const current = f.store.getState(), tab = 'healthy-tab', other = 'target-tab'
  let split = current.tabs[tab]!
  for (const id of ['first', 'second', 'changed']) split = addWorkbenchRegion(split, 'healthy-region', 'right', page(id))!
  f.store.setState({ tabs: { ...current.tabs, [tab]: split, [other]: addWorkbenchRegion(current.tabs[other]!, 'raw-region', 'right', page('independent'))! } })
  const prepare = async (regionId: string, tabId = tab) => (await f.rpc.call('space.close.prepare', {
    operationId: 'close-' + regionId, keepAgentSessions: false, target: { kind: 'region', displayWorkspaceId: 'W', groupId: 'G', tabId, regionId }
  })).operation!
  const apply = async (record: Core.SpaceCloseReceipt) => (await f.rpc.call('space.close.apply', {
    operationId: record.operationId, expectedPlanDigest: record.planDigest, decisions: core.spaceCloseDecisions(record.plan)
  })).operation!
  const first = await prepare('first'), second = await prepare('second'), changed = await prepare('changed'), independent = await prepare('independent', other)
  const entered = deferred<void>(), release = deferred<void>()
  f.browserClose.mockImplementationOnce(async () => { entered.resolve(); await release.promise })
  const closing = apply(first)
  await entered.promise
  const sibling = apply(second), stale = apply(changed)
  try {
    expect((await apply(independent)).outcome).toBe('applied')
    expect(f.browserClose.mock.calls.flat()).toEqual(['first', 'independent'])
    const { tabs } = f.store.getState(), original = tabs[tab]!
    f.store.setState({ tabs: { ...tabs, [tab]: { ...original, regions: { ...original.regions, changed: { ...page('changed'), navigationId: 'replacement' } } } } })
  } finally { release.resolve() }
  const results = await Promise.all([closing, sibling, stale])
  expect(results.map(r => r.outcome)).toEqual(['applied', 'applied', 'unknown'])
  expect(f.browserClose.mock.calls.flat()).toEqual(['first', 'independent', 'second'])
  expect(f.stops).not.toHaveBeenCalled()
  expect(Object.keys(f.store.getState().tabs[tab]!.regions).sort()).toEqual(['changed', 'healthy-region'])
  expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
  f.reopenOwner()
  expect((await apply(second)).outcome).toBe('applied')
  expect(f.browserClose).toHaveBeenCalledTimes(3)
})

it.runIf(business)('Browser binding uses the original control owner and unknown binding requires an exact view-only decision without stopping an Agent', async () => {
  const f = await fixture(), { createWorkbenchTab } = await import('../src/renderer/src/lib/workbench-tabs.js')
  const originalView = f.prepared(await f.cli('prepare', { operationId: 'keep-original-agent-before-page', target: { kind: 'tab-occurrence', displayWorkspaceId: 'W', groupId: 'G', tabId: 'healthy-tab' }, keepAgentSessions: true }))
  f.prepared(await f.apply(originalView))
  const browser = { kind: 'browser' as const, id: 'private-page', browserId: 'private-page', regionId: 'browser-region', navigationId: 'original-navigation', workspaceId: 'W', profileId: null,
    url: 'about:blank', title: '', loading: false, canGoBack: false, canGoForward: false, viewport: 'responsive' as const, error: null,
    agent: { hostId: 'stale-fallback-host', agentSessionId: 'stale-fallback-agent' },
    control: { owner: 'human' as const, activeOperationId: null, revision: 1, inputIsolation: 'inactive' as const, agent: { hostId: 'local', agentSessionId: f.agent.agentSessionId } } }
  const tab = createWorkbenchTab('browser-tab', browser), state = f.store.getState()
  const { ['healthy-tab']: _oldAgentView, ...tabs } = state.tabs
  f.store.setState({ tabs: { ...tabs, [tab.id]: tab }, layouts: { ...state.layouts, W: createWorkspaceLayout('G', ['target-tab', tab.id]) } })
  const target = { kind: 'tab-occurrence', displayWorkspaceId: 'W', groupId: 'G', tabId: tab.id }
  const original = f.prepared(await f.cli('prepare', { operationId: 'control-binding-original', target, keepAgentSessions: false }))
  expect(original.plan.projection.surfaces[0]).toMatchObject({ binding: browser.control.agent, bindingAvailability: 'known' })
  expect(original.plan.projection.resources.some(r => r.kind === 'session' && r.control.kind === 'agent' && r.control.agentSessionId === f.agent.agentSessionId), JSON.stringify({ projection: original.plan.projection, tabs: f.store.getState().tabs })).toBe(true)
  f.store.setState(current => ({ tabs: { ...current.tabs, [tab.id]: { ...tab, regions: { ...tab.regions, 'browser-region': { ...browser, control: { ...browser.control, agent: undefined } } } } } }))
  expect((await f.apply(original)).code).toBe(1)
  expect(f.stops).not.toHaveBeenCalled(); expect(f.browserClose).not.toHaveBeenCalled()
  const unknown = f.prepared(await f.cli('prepare', { operationId: 'explicit-unconfirmed-browser-view', target, keepAgentSessions: false }))
  const decisions = core.spaceCloseDecisions(unknown.plan)
  expect(decisions).toContainEqual({ action: 'close-view-only', regionId: 'browser-region', expectedWitness: unknown.plan.projection.surfaces[0]!.witness })
  expect(decisions.some(d => d.action === 'stop')).toBe(false)
  await expect(f.rpc.call('space.close.apply', { operationId: unknown.operationId, expectedPlanDigest: unknown.planDigest, decisions: decisions.filter(d => d.action !== 'close-view-only') })).rejects.toMatchObject({ code: 'WORKBENCH_CLOSE_DECISIONS_REQUIRED' })
  expect(f.prepared(await f.apply(unknown)).outcome).toBe('applied')
  expect(f.browserClose).toHaveBeenCalledExactlyOnceWith(browser.browserId)
  expect(f.stops).not.toHaveBeenCalled()
  expect((await f.native.client.status(f.other.runId)).state.type).toBe('running')
})

it.runIf(business)('the service window displays an opaque operation ID as data rather than interpolating it into executable shell text', async () => {
  const f = await fixture(), id = "close with 'quotes' and $(literal)", prepared = f.prepared(await f.prepare(id))
  vi.spyOn(f.api.workbenchClose, 'call').mockImplementation((method, input) => f.rpc.call(method, input))
  f.stops.mockRejectedValueOnce(Error('Private original Stop unavailable'))
  expect(await f.store.getState().applyWorkbenchClose(prepared)).toBe(false)
  const message = String(f.store.getState().error)
  expect(message).toContain('Private original Stop unavailable')
  expect(message).toContain('--operation-id <ID>')
  expect(message).toContain(JSON.stringify(id))
  expect(message).not.toContain('--operation-id ' + id)
  expect(f.store.getState().tabs['target-tab']?.regions['raw-region']).toBeDefined()
})

it.runIf(business)('an incomplete projection reply over the real Main bridge cannot certify a complete close or erase the obtained Native ACK', async () => {
  const f = await fixture(), plan = f.prepared(await f.prepare('missing-projection-rows'))
  const current = f.store.getState(), actual = current.executeWorkbenchClose
  const save = { layoutApplied: false, clientStateWritten: true, storageFlushRequested: true, diskDurability: 'confirmed' as const, reason: null }
  const incomplete = { clientProjection: { applied: false, removedRegions: [], retainedRegions: [], save }, spatialContribution: { save } }
  vi.spyOn(current, 'executeWorkbenchClose').mockImplementation(async request => request.operation === 'workbench.close.commit'
    ? { operation: request.operation, requestId: request.requestId, result: incomplete } : actual(request))
  const result = await f.apply(plan)
  expect(result.code).toBe(1)
  const record = JSON.parse(result.stdout).result.operation
  expect(record).toMatchObject({ outcome: 'unknown', clientProjection: { applied: false, retainedRegions: ['raw-region', 'file-region'], save: null },
    resources: [{ outcome: 'acknowledged', receipt: { acknowledgement: { kind: 'stop', runId: f.run.runId } } }] })
  expect(f.store.getState().tabs['target-tab']?.regions['file-region']).toBeDefined()
  expect(f.store.getState().documents[f.key]?.content).toBe('Original unsaved content')
  expect(f.stops).toHaveBeenCalledTimes(1)
  expect(() => core.parseSpaceCloseReceipt({ ...record, ...incomplete, outcome: 'applied' })).toThrow()
  expect((await f.rpc.call('space.close.inspect', { operationId: plan.operationId })).operation?.resources[0]?.outcome).toBe('acknowledged')
})

it.runIf(business).each(['member', 'namespace'])('a cold owner keeps observed %s existence separate from prior writer durability after source loss', async lost => {
  const f = await fixture(), prepared = f.prepared(await f.prepare('cold-observed-source-loss'))
  f.reopenOwner()
  expect((await f.rpc.call('space.close.ls', {})).items).toContainEqual(expect.objectContaining({ operationId: prepared.operationId, phase: 'prepared', diskDurability: 'unconfirmed' }))
  const directory = f.user.path + '.close-operations'
  if (lost === 'namespace') await rm(directory, { recursive: true })
  else {
    const path = join(directory, createHash('sha256').update(prepared.operationId).digest('hex') + '.json')
    await rm(path); await rm(path + '.prepare')
  }
  await expect(f.rpc.call('space.close.inspect', { operationId: prepared.operationId })).rejects.toMatchObject({ code: 'WORKBENCH_CLOSE_UNCONFIRMED' })
  if (lost === 'namespace') await expect(f.rpc.call('space.close.ls', {})).rejects.toMatchObject({ code: 'WORKBENCH_CLOSE_UNCONFIRMED' })
  else expect(await f.rpc.call('space.close.ls', {})).toMatchObject({ availability: 'partial', issues: [{ code: 'member-unconfirmed' }] })
  expect((await f.apply(prepared)).code).toBe(1)
  expect(f.stops).not.toHaveBeenCalled()
  expect(f.store.getState().tabs['target-tab']).toBeDefined()
})

it.runIf(business)('one close snapshot indexes outside document consumers once rather than rescanning the whole topology per File View', async () => {
  const f = await fixture(), { createWorkbenchTab, addWorkbenchRegion, documentKey } = await import('../src/renderer/src/lib/workbench-tabs.js')
  const { captureWorkbenchClose } = await import('../src/renderer/src/lib/workbench-close-owner.js')
  let tab = createWorkbenchTab('shared-file-views', { kind: 'file', regionId: 'shared-file-0', workspaceId: 'W', path: 'many.txt' })
  for (let i = 1; i <= 512; i++) tab = addWorkbenchRegion(tab, 'shared-file-0', 'right', { kind: 'file', regionId: 'shared-file-' + i, workspaceId: 'W', path: 'many.txt' })
  let enumerations = 0
  const tabs = new Proxy({ [tab.id]: tab }, { ownKeys(target) { enumerations++; return Reflect.ownKeys(target) } }), key = documentKey('W', 'many.txt')
  const projection = captureWorkbenchClose({ ...f.store.getState(), tabs, layouts: { W: createWorkspaceLayout('G', [tab.id]) },
    documents: { [key]: { path: 'many.txt', content: 'Original shared dirty document', revision: 'original-many-file' } }, dirtyDocuments: { [key]: true } },
    { operationId: 'related-document-cost', target: { kind: 'tab-occurrence', displayWorkspaceId: 'W', groupId: 'G', tabId: tab.id }, keepAgentSessions: false })
  expect(core.parseSpaceCloseProjection(projection).surfaces).toHaveLength(513)
  expect(projection.drafts).toHaveLength(1); expect(projection.drafts[0]!.regionIds).toHaveLength(513)
  expect(enumerations).toBeGreaterThan(0); expect(enumerations).toBeLessThan(10)
  expect(f.stops).not.toHaveBeenCalled()
})

it.runIf(Boolean(restartMode) && process.env.AGENTMUX_SOURCE_CLOSE_RESTART === '1')('private Source restart worker retains the exact applied close and original input without replay', async () => {
  const f = await fixture({ originalSource: true }), { bridge, destination, member } = await originalCloseBridge(f)
  const calls = vi.spyOn(bridge.api, 'call')
  if (restartMode === 'writer') {
    f.store.setState(state => ({ layouts: { ...state.layouts, otherDisplay: createWorkspaceLayout('other-group', ['target-tab']) },
      agentSteerQueues: { 'healthy-region': [{ operationId: 'original-unknown-source-input', text: 'Original unknown input must not replay',
        status: 'deferred', awaitingExplicitSend: true, archived: true, recoveredSourceInput: { originalId: 'retained-source-input', delivery: 'unknown' } }] } }))
    const { prepareRendererUpdate } = await import('../src/renderer/src/store.js'); await prepareRendererUpdate('quit')
    const record = (await bridge.api.call('close', { ...destination, method: 'space.close.prepare', member, request: { operationId: 'restart-source-applied',
      target: { kind: 'tab-occurrence', displayWorkspaceId: 'W', groupId: 'G', tabId: member.tabId }, keepAgentSessions: true } })).operation!
    const result = (await bridge.api.call('close', { ...destination, method: 'space.close.apply', request: { operationId: record.operationId, expectedPlanDigest: record.planDigest, decisions: core.spaceCloseDecisions(record.plan) } })).operation!
    expect(result.outcome, result.issue).toBe('applied')
    const lastMember = { tabId: 'healthy-tab', regionId: 'healthy-region', kind: 'agent' as const, agentSessionId: f.agent.agentSessionId, scope: 'tab' as const }
    const last = (await bridge.api.call('close', { ...destination, method: 'space.close.prepare', member: lastMember, request: { operationId: 'restart-source-last-agent-view',
      target: { kind: 'tab-occurrence', displayWorkspaceId: 'W', groupId: 'G', tabId: lastMember.tabId }, keepAgentSessions: true } })).operation!
    expect(last.plan.projection.closesView).toBe(true); expect(last.plan.projection.resources).toHaveLength(0)
    const lastResult = (await bridge.api.call('close', { ...destination, method: 'space.close.apply', request: { operationId: last.operationId, expectedPlanDigest: last.planDigest, decisions: core.spaceCloseDecisions(last.plan) } })).operation!
    expect(lastResult).toMatchObject({ outcome: 'applied', diskDurability: 'confirmed' })
    const closedScope = await bridge.api.call('snapshot', destination)
    expect(closedScope.scope.tabs.some(tab => tab.tabId === lastMember.tabId)).toBe(false)
    expect(closedScope.scope.regions.some(region => region.regionId === lastMember.regionId)).toBe(false)
    await prepareRendererUpdate('quit')
    await writeFile(join(f.root, 'source-writer-proof.json'), JSON.stringify({ pid: process.pid, agentSessionId: f.agent.agentSessionId,
      agentRun: f.other.runId, rawRun: f.run.runId, queues: f.store.getState().agentSteerQueues['healthy-region'],
      sourceWriteCalls: calls.mock.calls.filter(([method, input]) => method === 'close' && (input as { method: string }).method === 'space.close.apply').length }))
  } else {
    const original = JSON.parse(await readFile(join(f.root, 'source-writer-proof.json'), 'utf8'))
    expect(process.pid).not.toBe(original.pid)
    // Read the cold original document before any new observation or write.
    expect(f.store.getState().layouts.W!.groups[0]!.tabOrder).not.toContain('target-tab')
    expect(f.store.getState().layouts.otherDisplay!.groups[0]!.tabOrder).toContain('target-tab')
    expect(f.store.getState().documents[f.key]?.content).toBe('Original unsaved content')
    expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
    expect(f.store.getState().agentSteerQueues['healthy-region']).toEqual(original.queues)
    expect(f.store.getState().tabs['healthy-tab']).toBeUndefined()
    const closedScope = await bridge.api.call('snapshot', destination)
    expect(closedScope.scope.tabs.some(tab => tab.tabId === 'healthy-tab')).toBe(false)
    expect(closedScope.scope.regions.some(region => region.regionId === 'healthy-region')).toBe(false)
    expect((await bridge.api.call('close', { ...destination, method: 'space.close.inspect', request: { operationId: 'restart-source-last-agent-view' } })).operation).toMatchObject({ phase: 'settled', outcome: 'applied' })
    const inspected = (await bridge.api.call('close', { ...destination, method: 'space.close.inspect', request: { operationId: 'restart-source-applied' } })).operation!
    expect(inspected).toMatchObject({ phase: 'settled', outcome: 'applied' })
    expect(inspected.plan.projection.source).toBeUndefined()
    expect((await bridge.api.call('closeLocations', { ...destination, member })).locations).toMatchObject([{ displayWorkspaceId: 'otherDisplay', groupId: 'other-group' }])
    expect(calls.mock.calls.some(([method, input]) => method === 'close' && (input as { method: string }).method === 'space.close.apply')).toBe(false)
    expect(f.stops).not.toHaveBeenCalled()
    await f.host.client.writeAgent({ agentSessionId: f.agent.agentSessionId, expectedRun: f.agent.run, data: 'healthy-after-source-close-restart', source: 'user' })
    expect((await f.native.client.status(original.agentRun)).state.type).toBe('running')
    expect((await f.native.client.status(original.rawRun)).state.type).toBe('running')
    const { prepareRendererUpdate } = await import('../src/renderer/src/store.js'); await prepareRendererUpdate('quit')
    await writeFile(join(f.root, `source-reader-${process.env.AGENTMUX_SOURCE_CLOSE_READER}.json`), JSON.stringify({ pid: process.pid, writerPid: original.pid,
      restored: true, originalInput: f.store.getState().agentSteerQueues['healthy-region'], sourceWriteCalls: 0, stopCalls: f.stops.mock.calls.length }))
  }
})

it.runIf(!nativeBranch)('an applied Source close survives two actual original owner process restarts without replaying original input', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wcsr-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'state/ctxmux'), { recursive: true, mode: 0o700 })
  const native = await activateRuntime({ executable: resolve('packages/core/vendor/ctxmux', `${process.platform}-${process.arch}`, 'bin/ctxmuxd'),
    socketPath: join(root, 'ctxmux.sock'), stateDir: join(root, 'state/ctxmux'), childDisposition: { mode: 'detached', stderr: 'pipe' } })
  cleanup.push(() => native.dispose({ shutdown: true }))
  const pids: number[] = []
  for (const [index, mode] of ['writer', 'reader', 'reader'].entries()) {
    const result = await new Promise<{ code: number | null; text: string }>((yes, no) => {
      const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', process.env.AGENTMUX_WORKBENCH_CLOSE_TEST_CONFIG ?? 'apps/desktop/test/vitest.workbench-close.config.mts', '-t', 'private Source restart worker', '--testTimeout=80000'], {
        cwd: resolve(import.meta.dirname, '../../..'), env: { ...process.env, AGENTMUX_WORKBENCH_CLOSE_NATIVE: '1', AGENTMUX_WORKBENCH_CLOSE_RESTART: mode,
          AGENTMUX_SOURCE_CLOSE_RESTART: '1', AGENTMUX_SOURCE_CLOSE_READER: String(index), AGENTMUX_WORKBENCH_CLOSE_ROOT: root }, stdio: ['ignore', 'pipe', 'pipe'] })
      let text = ''; const timer = setTimeout(() => { child.kill('SIGKILL'); no(Error('Private Source restart worker deadline.')) }, 90_000)
      child.stdout.on('data', b => { text += b }); child.stderr.on('data', b => { text += b })
      child.once('error', no); child.once('close', code => { clearTimeout(timer); yes({ code, text }) })
    })
    expect(result.code, mode + '\n' + result.text).toBe(0); expect(result.text).toMatch(/1 passed/)
    const proof = JSON.parse(await readFile(join(root, index ? `source-reader-${index}.json` : 'source-writer-proof.json'), 'utf8')); pids.push(proof.pid)
    expect(proof.sourceWriteCalls).toBe(index ? 0 : 2)
  }
  expect(new Set(pids).size).toBe(3)
  if (process.env.AGENTMUX_SOURCE_CLOSE_RESTART_PROOF) await writeFile(process.env.AGENTMUX_SOURCE_CLOSE_RESTART_PROOF, JSON.stringify({ pids, restarts: 2,
    originalRunPreserved: true, originalInputPreserved: true, unrelatedOccurrencePreserved: true, lastAgentPositionAbsent: true, replayed: false }))
}, 280_000)

it.runIf(Boolean(restartMode) && interruptedClose)('private interrupted Focus close consumer', async () => {
  if (restartMode === 'writer') { await sourceViewCloseJourney('focus-interrupted'); return }
  const f = await fixture({ originalSource: true }), { bridge } = await originalCloseBridge(f)
  const original = JSON.parse(await readFile(join(f.root, 'interrupted-source-close.json'), 'utf8'))
  vi.resetModules()
  const { observer, api } = await sourceCloseObserver(f)
  const { inspectAgentOperation } = await import('../src/renderer/src/lib/agent-operation-feedback.js')
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation(bridge.api.call)
  const held = Object.values(observer.getState().agentOperations).find(operation => operation.operationId === original.operationId)
  expect(held).toMatchObject({ kind: 'source-close', phase: 'unconfirmed', canContinue: false, close: { prepared: { target: original.target } } })
  expect(calls).not.toHaveBeenCalled()
  await inspectAgentOperation(held!)
  expect(calls.mock.calls.map(([method, input]) => [method, (input as { method: string }).method])).toEqual([['close', 'space.close.inspect']])
  const reply = await calls.mock.results[0]!.value
  expect(reply).toMatchObject({ operation: { operationId: original.operationId, outcome: 'applied', diskDurability: 'confirmed' } })
  const result = Object.values(observer.getState().agentOperations).find(operation => operation.operationId === original.operationId)
  expect(result).toMatchObject({ phase: 'succeeded', canContinue: false })
  expect(f.store.getState().layouts.otherDisplay!.groups[0]!.tabOrder).not.toContain('healthy-tab')
  expect(f.store.getState().layouts.W!.groups[0]!.tabOrder).toContain('healthy-tab')
  expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
  expect(f.agent.agentSessionId).toBe(original.agentSessionId)
  expect((await f.native.client.status(original.runId)).state.type).toBe('running')
  expect(process.pid).not.toBe(original.pid)
}, 90_000)

it.runIf(!nativeBranch)('Focus discovers and checks the original Source close after the observer is killed before its reply', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wcic-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'state/ctxmux'), { recursive: true, mode: 0o700 })
  const native = await activateRuntime({ executable: resolve('packages/core/vendor/ctxmux', `${process.platform}-${process.arch}`, 'bin/ctxmuxd'),
    socketPath: join(root, 'ctxmux.sock'), stateDir: join(root, 'state/ctxmux'), childDisposition: { mode: 'detached', stderr: 'pipe' } })
  cleanup.push(() => native.dispose({ shutdown: true }))
  for (const mode of ['writer', 'reader'] as const) {
    const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--pool=threads', '--maxWorkers=1',
      '--config', process.env.AGENTMUX_WORKBENCH_CLOSE_TEST_CONFIG ?? 'apps/desktop/test/vitest.workbench-close.config.mts',
      '-t', 'private interrupted Focus close consumer'], {
      cwd: resolve(import.meta.dirname, '../../..'), stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, AGENTMUX_WORKBENCH_CLOSE_NATIVE: '1', AGENTMUX_WORKBENCH_CLOSE_RESTART: mode,
        AGENTMUX_SOURCE_CLOSE_INTERRUPTED: '1', AGENTMUX_WORKBENCH_CLOSE_ROOT: root }
    })
    let output = ''
    child.stdout.on('data', data => { output += data }); child.stderr.on('data', data => { output += data })
    const timer = setTimeout(() => child.kill('SIGTERM'), 100_000)
    try {
      const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((done, fail) => {
        child.once('error', fail); child.once('close', (code, signal) => done([code, signal]))
      })
      if (mode === 'writer') {
        expect(signal, output.slice(-8000)).toBe('SIGKILL')
        expect(JSON.parse(await readFile(join(root, 'interrupted-source-close.json'), 'utf8')).pid).toBe(child.pid)
      } else {
        expect(code, output.slice(-8000)).toBe(0)
        expect(output).toMatch(/1 passed/)
      }
    } finally { clearTimeout(timer) }
  }
}, 210_000)

it.runIf(Boolean(restartMode) && process.env.AGENTMUX_SOURCE_CLOSE_RESTART !== '1' && !interruptedClose)('private restart worker restores the original workface and discovers retained close operations without replay', async () => {
  if (process.env.AGENTMUX_WORKBENCH_CLOSE_UNPLACED === '1') {
    const f = await fixture({ unplacedAgent: true })
    if (restartMode === 'writer') {
      const record = f.prepared(await f.cli('prepare', { operationId: 'restart-unplaced', target: { kind: 'unplaced-tab', workspaceId: 'W', tabId: 'healthy-tab' }, keepAgentSessions: true }))
      expect(f.prepared(await f.apply(record))).toMatchObject({ outcome: 'applied', diskDurability: 'confirmed' })
      const { prepareRendererUpdate } = await import('../src/renderer/src/store.js')
      await prepareRendererUpdate('quit')
    } else {
      const original = JSON.parse(await readFile(join(f.root, 'original-process-facts.json'), 'utf8'))
      expect(process.pid).not.toBe(original.pid)
      expect(f.store.getState().tabs['healthy-tab']).toBeUndefined()
      expect(f.store.getState().tabs['target-tab']?.regions['file-region']).toBeDefined()
      expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original unsent Agent draft')
      expect((await f.rpc.call('space.close.inspect', { operationId: 'restart-unplaced' })).operation).toMatchObject({ outcome: 'applied', clientProjection: { removedRegions: ['healthy-region'] } })
      expect((await f.native.client.status(original.other.runId)).state.type).toBe('running')
      expect(f.stops).not.toHaveBeenCalled()
      await writeFile(join(f.root, 'reader-proof.json'), JSON.stringify({ restored: true, stopCalls: 0, originalIds: ['restart-unplaced'] }))
    }
    return
  }
  const f = await fixture()
  if (restartMode === 'writer') {
    f.prepared(await f.prepare('restart-prepared'))
    const { setNoteComposition } = await import('../src/renderer/src/lib/note-live-merge.js')
    setNoteComposition(f.key, 'private-restart-file-input', true)
    const unknown = f.prepared(await f.prepare('restart-unknown'))
    f.stops.mockRejectedValueOnce(Error('Private original Stop unavailable'))
    expect((await f.apply(unknown)).code).toBe(1)
    setNoteComposition(f.key, 'private-restart-file-input', false)
    expect(f.store.getState().tabs['target-tab']?.regions['file-region']).toBeDefined()
    await closeFileTab(f, true, 'placement')
    const { prepareRendererUpdate } = await import('../src/renderer/src/store.js')
    f.store.getState().setAgentComposerDraft('healthy-region', 'Original draft across two OS processes')
    await prepareRendererUpdate('quit')
    await writeFile(join(f.root, 'writer-proof.json'), JSON.stringify({ pid: process.pid, rawRun: f.run.runId, agentRun: f.other.runId,
      tab: f.store.getState().tabs['target-tab'], layouts: f.store.getState().layouts, stoppedCalls: f.stops.mock.calls.length }))
  } else {
    const original = JSON.parse(await readFile(join(f.root, 'writer-proof.json'), 'utf8'))
    expect(process.pid).not.toBe(original.pid)
    const { directoryIdentity, workspaceZoneId } = await import('../src/shared/space-addresses.js')
    const spaceId = directoryIdentity('local', f.root)
    // Core restores the original directory/Zone binding; a freshly arranged
    // fixture may not yet have that derived association on its local Tab.
    expect(f.store.getState().tabs['target-tab']).toEqual({ ...original.tab, space: { spaceId, zoneId: workspaceZoneId(spaceId, 'W') } })
    expect(f.store.getState().layouts).toEqual(original.layouts)
    expect(f.store.getState().agentComposerDrafts['healthy-region']).toBe('Original draft across two OS processes')
    expect(f.store.getState().sessions.find(s => s.control.kind === 'agent' && s.control.agentSessionId === f.agent.agentSessionId)?.control.run.runId).toBe(original.agentRun)
    const found = await f.rpc.call('space.close.ls', {})
    expect(found.items.map(x => x.operationId).sort()).toEqual([placedOperation, 'restart-prepared', 'restart-unknown'])
    expect(found.items.every(x => x.diskDurability === 'unconfirmed')).toBe(true)
    await expectMovedWorkface(f)
    expect((await f.rpc.call('space.close.inspect', { operationId: 'restart-prepared' })).operation).toMatchObject({ phase: 'prepared', outcome: 'prepared', diskDurability: 'confirmed' })
    const path = join(f.user.path + '.close-operations', createHash('sha256').update('restart-unknown').digest('hex') + '.json')
    const beforeInspection = await readFile(path)
    const unknown = (await f.rpc.call('space.close.inspect', { operationId: 'restart-unknown' })).operation!
    expect(unknown.outcome).toBe('partial')
    // Listing makes no durability claim. Explicit inspection can sync the
    // unchanged original receipt without confirming the child effect.
    const newlyWritten = !(await readFile(path)).equals(beforeInspection)
    expect(unknown.diskDurability).toBe('confirmed')
    if (newlyWritten) expect(unknown.resources[0]?.receipt).toMatchObject({ outcome: 'unknown', acknowledgement: null, diskDurability: 'unconfirmed' })
    expect((await f.apply(unknown)).code).toBe(1)
    expect(f.stops).not.toHaveBeenCalled()
    expect((await f.native.client.status(original.rawRun)).state.type).toBe('running')
    await f.host.client.writeAgent({ agentSessionId: f.agent.agentSessionId, expectedRun: f.agent.run, data: 'healthy-after-OS-restart', source: 'user' })
    expect((await f.native.client.status(original.agentRun)).state.type).toBe('running')
    const visual = process.env.AGENTMUX_WORKBENCH_CLOSE_VISUAL_DOM
    if (visual) {
      const { FileSourceEditor } = await import('../src/renderer/src/components/FileSourceEditor.js')
      const { AgentComposer } = await import('@agentmux/client-ui/components/AgentComposer')
      const { createClientUiRoot } = await import('./helpers/client-ui-render.js')
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const node = document.createElement('div'); document.body.append(node); const root = createClientUiRoot(node)
      cleanup.push(async () => { await act(async () => root.unmount()); node.remove() })
      const state = f.store.getState(), surface = state.tabs['target-tab']!.regions['file-region']!
      expect(surface.kind).toBe('file')
      await act(async () => root.render(createElement(Fragment, null,
        createElement('h3', null, 'Restored original File Region · target-tab / file-region'),
        createElement(FileSourceEditor, { tabId: 'target-tab', surface: surface as any, viewState: createRef() }),
        createElement('h3', null, 'Restored original unsent Agent draft · healthy-region'),
        createElement(AgentComposer, { value: state.agentComposerDrafts['healthy-region']!, disabled: false, placeholder: 'Message original Agent', onChange: () => {}, onSubmit: () => {} }))))
      expect(node.querySelector<HTMLTextAreaElement>('[data-isolated-monaco-paint]')?.value).toBe('Original unsaved content')
      expect(node.textContent).toContain('Original draft across two OS processes')
      await writeFile(visual + '-restored.html', document.body.innerHTML)
      await writeFile(visual + '-restored-original.json', JSON.stringify({ writerPid: original.pid, readerPid: process.pid, tabId: 'target-tab', regionId: surface.regionId,
        originalAgentSessionId: f.agent.agentSessionId, originalAgentRun: original.agentRun, originalRawRun: original.rawRun, stopCalls: f.stops.mock.calls.length,
        scope: 'Original restored FileSourceEditor consumes original Store document; Monaco paint alone is a declared readonly textarea leaf. Actual shared AgentComposer consumes the restored unsent draft. Native Electron later paints this immutable DOM with original product CSS.' }, null, 2))
    }
    await writeFile(join(f.root, 'reader-proof.json'), JSON.stringify({ pid: process.pid, restored: true, originalIds: found.items.map(x => x.operationId), stopCalls: f.stops.mock.calls.length }))
  }
})

it.runIf(!nativeBranch).each([false, true])('reopens Main, Host and Renderer in two real OS processes while retaining the private healthy Native Runtime (unplaced close: %s)', async unplaced => {
  const root = await mkdtemp(join(tmpdir(), 'wcr-'))
  await mkdir(join(root, 'state/ctxmux'), { recursive: true, mode: 0o700 })
  // The outer fixture owns activation and shutdown; workers only borrow it.
  const native = await activateRuntime({ executable: resolve('packages/core/vendor/ctxmux', `${process.platform}-${process.arch}`, 'bin/ctxmuxd'),
    socketPath: join(root, 'ctxmux.sock'), stateDir: join(root, 'state/ctxmux'), childDisposition: { mode: 'detached', stderr: 'pipe' } })
  expect(native.spawned).toBe(true)
  try {
    for (const mode of ['writer', 'reader']) {
      const result = await new Promise<{ code: number | null; text: string }>((yes, no) => {
        const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'apps/desktop/test/vitest.workbench-close.config.mts',
          'apps/desktop/test/workbench-close-cli.test.ts', '-t', 'private restart worker restores', '--no-color', '--testTimeout=80000'], {
          cwd: resolve(import.meta.dirname, '../../..'), env: { ...process.env, AGENTMUX_WORKBENCH_CLOSE_NATIVE: '1', AGENTMUX_WORKBENCH_CLOSE_RESTART: mode, AGENTMUX_WORKBENCH_CLOSE_ROOT: root,
            AGENTMUX_WORKBENCH_CLOSE_UNPLACED: unplaced ? '1' : '0' }, stdio: ['ignore', 'pipe', 'pipe'] })
        let text = ''; const timer = setTimeout(() => { child.kill('SIGKILL'); no(Error('Private restart worker deadline.')) }, 90_000)
        child.stdout.on('data', b => { text += b }); child.stderr.on('data', b => { text += b })
        child.once('error', no); child.once('close', code => { clearTimeout(timer); yes({ code, text }) })
      })
      expect(result.code, mode + '\n' + result.text).toBe(0)
      expect(result.text).toMatch(/1 passed/)
    }
    expect(JSON.parse(await readFile(join(root, 'reader-proof.json'), 'utf8'))).toMatchObject({ restored: true, stopCalls: 0,
      originalIds: expect.arrayContaining(unplaced ? ['restart-unplaced'] : [placedOperation, 'restart-prepared', 'restart-unknown']) })
  } finally {
    await native.dispose({ shutdown: true }); await rm(root, { recursive: true, force: true })
  }
}, 190_000)
