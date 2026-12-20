// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { createWorkspaceLayout } from '@agentmux/layout'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { inspectDesktopClient, observeWorkbenchUserState } from '../src/main/client-observation'
import { parseDesktopClientObservation } from '../src/shared/client-observation'
import { requireOutgoingWorkbenchStorage } from '../scripts/package-runtime-upgrade.mjs'
import { assertServingIdentity, observePreservedSessions, verifyArchive, verifyServingWorkbench } from '../scripts/verify-ctxmux-latest-main-serving.mjs'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { providerCatalogReader, historySourcesReader } from './helpers/startup-observation-api-fixture'
import type { AppConfig, SessionSnapshot } from '../src/shared/contracts'

let root: string, dispose: (() => void) | undefined
beforeEach(async () => { vi.resetModules(); window.localStorage.clear(); root = await mkdtemp(join(tmpdir(), 'amux-storage-observation-')) })
afterEach(async () => { dispose?.(); dispose = undefined; vi.restoreAllMocks(); await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 }) })
const request = { schemaVersion: 5, requestId: 'original-observation', operation: 'inspect.client' } as const

async function fixture() {
  const { useAppStore: store, prepareRendererUpdate } = await import('../src/renderer/src/store')
  const { api } = await import('../src/renderer/src/lib/api')
  const { createWorkbenchTab } = await import('../src/renderer/src/lib/workbench-tabs')
  const { desktopSpatialGraph } = await import('../src/renderer/src/lib/desktop-spatial-state')
  const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private inspection' }], executors: {},
    workspaces: [{ id: 'original-workspace', name: 'Private inspection', hostId: 'local', path: root, kind: 'folder' }],
    appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
  const session: SessionSnapshot = { id: 'original-agent', kind: 'agent', providerId: 'codex', executorId: 'original-executor',
    hostId: 'local', workspacePath: root, label: 'Original Agent', createdAt: 1, updatedAt: 1, processState: 'running', agentSessionUpdatedAt: 1, promptSubmissionPredecessor: null,
    status: { state: 'working', source: 'native-hook', observedAt: 1 }, latestOutputBytes: 0,
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId: 'local', agentSessionId: 'original-agent', run: { runId: 'original-run' } } }
  const tab = createWorkbenchTab('original-tab', { regionId: 'original-region', kind: 'agent', phase: 'attached', workspaceId: 'original-workspace', sessionId: session.id })
  store.setState({ config, tabs: { [tab.id]: tab }, layouts: { 'original-workspace': createWorkspaceLayout('original-group', [tab.id]) },
    sessions: [session], activeWorkspaceId: 'original-workspace', agentComposerDrafts: {} })
  const spatial = new AgentMuxSpatialStateStore(join(root, 'spatial-state.json'))
  await spatial.commit({ expectedRevision: 0, graph: desktopSpatialGraph(store.getState(), []) })
  const user = new WorkbenchUserStateStore(join(root, 'workbench-user-state.json'))
  window.localStorage.setItem('agentmux-workbench-v1', JSON.stringify({ state: { agentComposerDrafts: { 'original-region': 'PRIVATE original unsent draft' } }, version: 1 }))
  vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => user.read())
  vi.spyOn(api.ui, 'importWorkbenchState').mockImplementation(value => user.importIfAbsent(value))
  vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(value => user.write(value))
  vi.spyOn(api.ui, 'requestStorageFlush').mockImplementation(async () => { await user.read() })
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader())
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [session], timelines: {}, recoveryCandidates: [] })
  vi.spyOn(api.sessions, 'stop').mockResolvedValue(undefined)
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.spatial, 'read').mockImplementation(() => spatial.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(value => spatial.commit(value))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => spatial.subscribe(listener))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(values => spatial.retainDisplayLabels(values))
  dispose = await store.getState().initialize()
  await prepareRendererUpdate('quit')
  const renderer = { kind: 'bundled', id: 'b'.repeat(64), identity: { shell: 'private-shell', ctxmux: 'private-runtime' } } as const
  const inspect = async () => {
    const result = await inspectDesktopClient(request, { pid: 123, package: null, renderer: () => renderer,
      generation: () => 1, runtimes: () => [], execute: value => store.getState().executeControl(value),
      storage: async () => ({ ...await observeWorkbenchUserState(user), spatialRevision: (await spatial.readForLayout().catch(() => null))?.revision ?? null }) })
    if (result.operation !== 'inspect.client') throw Error('Unexpected operation')
    return parseDesktopClientObservation(result.observation)
  }
  return { store, api, user, spatial, inspect, prepareRendererUpdate, createWorkbenchTab }
}

it('storage inspection exposes safe owner receipts and current Renderer/Core alignment through the actual product consumer', async () => {
  const f = await fixture(), before = f.store.getState(), writes = vi.mocked(f.api.ui.writeWorkbenchState).mock.calls.length
  const observed = await f.inspect()
  expect(observed.main.storage?.userState).toMatchObject({ path: f.user.path, availability: 'present', diskDurability: 'unconfirmed',
    confirmedAt: null, lastConfirmedWrite: { diskDurability: 'confirmed' } })
  expect(observed.workbench.persistence).toMatchObject({ userStatePending: false,
    userStateContentDigest: observed.main.storage?.userState?.contentDigest,
    spatial: { revision: observed.main.storage?.spatialRevision, aligned: true } })
  expect(() => requireOutgoingWorkbenchStorage(observed)).not.toThrow()
  expect(JSON.stringify(observed)).not.toContain('PRIVATE')
  expect(f.api.ui.writeWorkbenchState).toHaveBeenCalledTimes(writes)
  expect(f.store.getState()).toBe(before)
})

it('the serving verifier consumes aligned Main and Renderer facts and rejects crossed owner cuts', async () => {
  const f = await fixture(), observed = await f.inspect()
  expect(observed.main.storage?.localStorage).toBeUndefined()
  await expect(verifyServingWorkbench(observed, root)).resolves.toMatchObject({
    spatialRevision: observed.main.storage!.spatialRevision,
    userStateContentDigest: observed.main.storage!.userState!.contentDigest,
    rendererUserStateWriteReceipt: 'matches', userStatePending: false
  })
  const cold = structuredClone(observed)
  cold.workbench.persistence!.userStateContentDigest = null
  await expect(verifyServingWorkbench(cold, root)).resolves.toMatchObject({ rendererUserStateWriteReceipt: 'not_observed' })
  const crossedSpatial = structuredClone(observed)
  crossedSpatial.main.storage!.spatialRevision!++
  await expect(verifyServingWorkbench(crossedSpatial, root)).rejects.toThrow('no aligned projection')
  const crossedUser = structuredClone(observed)
  crossedUser.workbench.persistence!.userStateContentDigest = 'a'.repeat(64)
  await expect(verifyServingWorkbench(crossedUser, root)).rejects.toThrow('another user document')
  await expect(verifyServingWorkbench(observed, tmpdir())).rejects.toThrow('another user-data root')
  const missing = structuredClone(observed)
  delete missing.main.storage!.userState
  await expect(verifyServingWorkbench(missing, root)).rejects.toThrow('user document is unavailable')

  const packageIdentity = { sourceCommit: 'original-commit', sourceTree: 'original-tree', appVersion: '1', platform: 'darwin', arch: 'arm64' }
  observed.main.package = { schema: 'agentmux.package-identity.v1', ...packageIdentity }
  observed.main.runtimes = [{ hostId: 'local', identity: { hostId: 'local', instanceId: 'daemon', protocolVersion: 25, buildIdentity: 'build', processId: null } }]
  const identity = { published: packageIdentity, installed: { ...observed.main.package }, gui: observed,
    manifest: { product: { protocol: 25 } }, native: { protocol: 25, runtime: { protocolGeneration: 25, daemonInstanceId: 'daemon', buildId: 'build' } } }
  expect(() => assertServingIdentity(identity)).not.toThrow()
  observed.main.package.sourceTree = 'another-tree'
  expect(() => assertServingIdentity(identity)).toThrow('Package identity mismatch for sourceTree')
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
})

it('the serving verifier reads the original SQLite Session through the public RPC and preserves independent status gaps', async () => {
  const h = await rpcOwnerFixture(['original-session'], undefined, () => ({ nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'original-native' } }))
  const server = new AgentMuxControlServer({ coreClients: h.coreClients, socketPath: join(h.root, 'control.sock') })
  try {
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    try {
      const [original] = await h.store.load()
      const header = (await readFile(h.store.path)).subarray(0, 16).toString('utf8')
      expect(header).toBe('SQLite format 3\0')
      const replacement = { ...original!, run: { runId: 'restored-run' }, retiredRuns: [original!.run], updatedAt: original!.updatedAt + 1 }
      await h.store.compareAndSwap(original!, replacement)
      await expect(observePreservedSessions(rpc, [original])).resolves.toMatchObject([{ agentSessionId: original!.agentSessionId,
        previousRun: original!.run, run: replacement.run, nativeHandleRetained: true, recovery: 'new-run-observed', runtimeState: 'running' }])
      vi.mocked(h.inner.kernel.status as (id: string) => Promise<unknown>).mockRejectedValueOnce(new Error('Private Run status unavailable'))
      await expect(observePreservedSessions(rpc, [original])).resolves.toMatchObject([{ agentSessionId: original!.agentSessionId,
        recovery: 'unavailable', runtimeState: 'not_observed', inputConfirmation: 'not_observed', orderedOutput: 'not_observed' }])
      await expect(observePreservedSessions(rpc, [{ ...original, run: { runId: 'another-original-run' } }])).rejects.toThrow('lost its original Session lineage')
      await expect(observePreservedSessions(rpc, [{ ...original, nativeHandle: undefined }])).rejects.toThrow('native resume handle changed')
      await expect(observePreservedSessions(rpc, [{ ...original, agentSessionId: 'original' }])).rejects.toThrow('returned another original Session')
      await expect(observePreservedSessions(rpc, [{ ...original, agentSessionId: 'missing-session' }])).rejects.toThrow('Preservation of original Session missing-session is unconfirmed')
      expect(h.inner.kernel.stop).not.toHaveBeenCalled()
      expect(h.inner.kernel.input).not.toHaveBeenCalled()
    } finally { await rpc.dispose() }
  } finally { try { await server.stop() } finally { await h.close() } }
})

it('the serving verifier rejects an archive alias of the original user-data root', async () => {
  const alias = join(root, 'archive-user-data')
  await symlink(root, alias)
  const sourceRoots = { userData: root, runtime: join(root, 'runtime'), client: join(root, 'client') }
  const bytes = JSON.stringify({ sourceRoots }), path = join(root, 'original-inventory.json')
  await writeFile(path, bytes)
  const originalInventory = { path, sha256: createHash('sha256').update(bytes).digest('hex') }
  await expect(verifyArchive({ originalInventory, roots: { ...sourceRoots, userData: alias } }, {}))
    .rejects.toThrow('original Workbench user-data root resolves to the archive copy')
})

it('storage inspection keeps absent older facts unknown and refuses only this outgoing installation', async () => {
  const f = await fixture(), observed = await f.inspect()
  const legacy = structuredClone(observed)
  legacy.main.storage = { userData: root, sessionData: root, directory: root, localStorage: 'present', detail: null }
  delete legacy.workbench.persistence
  expect(parseDesktopClientObservation(legacy).workbench.persistence).toBeUndefined()
  expect(() => requireOutgoingWorkbenchStorage(legacy)).toThrow('existing interface and Runs were kept')
  expect(f.store.getState().sessions[0]).toMatchObject({ processState: 'running', control: { run: { runId: 'original-run' } } })
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
})

it('storage inspection reports pending current user input before its native ACK and qualifies it after saving', async () => {
  const f = await fixture()
  let release!: () => void, started!: () => void
  const held = new Promise<void>(resolve => { release = resolve }), ready = new Promise<void>(resolve => { started = resolve })
  vi.mocked(f.api.ui.writeWorkbenchState).mockImplementationOnce(async value => { started(); await held; return f.user.write(value) })
  f.store.getState().setAgentComposerDraft('original-region', 'PRIVATE latest input')
  const saving = f.prepareRendererUpdate('quit')
  try {
    await ready
    const pending = await f.inspect()
    expect(pending.workbench.persistence?.userStatePending).toBe(true)
    expect(() => requireOutgoingWorkbenchStorage(pending)).toThrow('existing interface and Runs were kept')
  } finally { release(); await saving }
  const saved = await f.inspect()
  expect(() => requireOutgoingWorkbenchStorage(saved)).not.toThrow()
})

it('storage inspection does not let missing or externally replaced native bytes borrow a prior ACK', async () => {
  const f = await fixture(), original = await readFile(f.user.databasePath)
  await unlink(f.user.databasePath)
  const missing = await f.inspect()
  expect(missing.main.storage?.userState?.availability).toBe('unconfirmed')
  expect(() => requireOutgoingWorkbenchStorage(missing)).toThrow('existing interface and Runs were kept')
  const replaced = Buffer.from(original)
  await writeFile(f.user.databasePath, replaced)
  const different = await f.inspect()
  expect(different.main.storage?.userState?.lastConfirmedWrite?.contentDigest).not.toBe(different.main.storage?.userState?.contentDigest)
  expect(() => requireOutgoingWorkbenchStorage(different)).toThrow('existing interface and Runs were kept')
  expect(await readFile(f.user.databasePath)).toEqual(replaced)
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
  await writeFile(f.user.databasePath, original)
})

it('storage inspection refuses a missing current Core file even when the Renderer still retains its graph', async () => {
  const f = await fixture()
  await unlink(f.spatial.path)
  const observed = await f.inspect()
  expect(observed.main.storage?.spatialRevision).toBeNull()
  expect(observed.workbench.persistence?.spatial.revision).toBeGreaterThan(0)
  expect(() => requireOutgoingWorkbenchStorage(observed)).toThrow('existing interface and Runs were kept')
  expect(f.store.getState().tabs['original-tab']).toBeDefined()
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
})

it('storage inspection retains healthy workfaces and bounded failure metadata when the original file cannot be read', async () => {
  const f = await fixture(), original = await readFile(f.user.databasePath), corrupt = '{PRIVATE truncated original input'
  try {
    await writeFile(f.user.databasePath, corrupt)
    const observed = await f.inspect()
    expect(observed.main.storage?.userState).toMatchObject({ availability: 'unconfirmed', diskDurability: 'unconfirmed',
      lastFailure: { operation: 'read', code: 'WORKBENCH_USER_DATABASE_UNAVAILABLE' } })
    expect(JSON.stringify(observed)).not.toContain('PRIVATE')
    expect(observed.workbench.tabs[0]?.regions[0]).toMatchObject({ processState: 'running', control: { run: { runId: 'original-run' } } })
    expect(() => requireOutgoingWorkbenchStorage(observed)).toThrow('existing interface and Runs were kept')
    expect(await readFile(f.user.databasePath, 'utf8')).toBe(corrupt)
    expect(f.api.sessions.stop).not.toHaveBeenCalled()
  } finally { await writeFile(f.user.databasePath, original); await f.user.flushDiagnostics() }
})

it('storage inspection does not call an equal current graph aligned while its original write remains in flight', async () => {
  const f = await fixture(), tabs = f.store.getState().tabs
  let release!: () => void, started!: () => void
  const held = new Promise<void>(resolve => { release = resolve }), ready = new Promise<void>(resolve => { started = resolve })
  vi.mocked(f.api.spatial.commit).mockImplementationOnce(async () => { started(); await held; throw Error('Original spatial ACK unavailable') })
  const tab = f.createWorkbenchTab('new-tab', { regionId: 'new-region', kind: 'launcher', workspaceId: 'original-workspace' })
  try {
    f.store.setState({ tabs: { ...tabs, [tab.id]: tab } })
    await ready
    f.store.setState({ tabs })
    const observed = await f.inspect()
    expect(observed.workbench.persistence?.spatial.aligned).toBe(false)
    expect(() => requireOutgoingWorkbenchStorage(observed)).toThrow('existing interface and Runs were kept')
  } finally {
    release()
    await vi.waitFor(() => expect(f.store.getState().workbenchSaveWarning).toContain('Original spatial ACK unavailable'))
    await f.prepareRendererUpdate('quit')
  }
})

it('storage inspection reports a stalled workface save and the installer names it while refusing only this update', async () => {
  const f = await fixture(), observed = await f.inspect()
  expect(observed.workbench.persistence?.spatial).toMatchObject({ stalled: false, pendingSince: null, conflicts: 0 })
  const stalled = structuredClone(observed)
  stalled.workbench.persistence!.spatial = { ...stalled.workbench.persistence!.spatial, aligned: false,
    pendingSince: Date.UTC(2000, 0, 1), stalled: true, lastFailureCode: 'EIO' }
  expect(parseDesktopClientObservation(stalled).workbench.persistence?.spatial.stalled).toBe(true)
  expect(() => requireOutgoingWorkbenchStorage(stalled)).toThrow(/unsaved since .*last failure EIO/)
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
})

it('Quit covers the draft entered after Main observed the earlier durable document', async () => {
  const f = await fixture()
  let observations = 0
  vi.mocked(f.api.ui.requestStorageFlush).mockImplementation(async options => {
    await f.user.read()
    if (options?.includeFileViewReading && ++observations === 2) {
      f.store.getState().setAgentComposerDraft('original-region', 'PRIVATE final input')
    }
  })
  await f.prepareRendererUpdate('quit')
  const reopened = new WorkbenchUserStateStore(f.user.path)
  expect(JSON.parse((await reopened.read())!).state.agentComposerDrafts['original-region']).toBe('PRIVATE final input')
  expect(observations).toBe(4)
  expect(f.api.sessions.stop).not.toHaveBeenCalled()
})
