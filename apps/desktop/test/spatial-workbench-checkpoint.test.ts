// @vitest-environment happy-dom
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { createWorkspaceLayout } from '@agentmux/layout'
import { addWorkbenchRegion, createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { hydratePersistedTab } from '../src/renderer/src/lib/workbench-persistence'
import { desktopSpatialGraph, desktopWorkbenchFromSpatial } from '../src/renderer/src/lib/desktop-spatial-state'
import { providerCatalogReader } from './helpers/startup-observation-api-fixture'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import type { AppConfig, BrowserSnapshot, SessionSnapshot } from '../src/shared/contracts'

const workspaceId = 'checkpoint-project'
const sessionId = 'original-checkpoint-agent'
const runId = 'original-checkpoint-run'
const config: AppConfig = {
  version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private checkpoint fixture' }], executors: {},
  workspaces: [{ id: workspaceId, kind: 'folder', hostId: 'local', name: 'Private project', path: fixturePath('checkpoint/project') }],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
}
const session: Extract<SessionSnapshot, { kind: 'agent' }> = {
  id: sessionId, kind: 'agent', providerId: 'codex', executorId: 'private', hostId: 'local',
  workspacePath: config.workspaces[0]!.path, label: 'Original Agent', createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1,
  processState: 'running', status: { state: 'working', source: 'native-hook', observedAt: 1 }, latestOutputBytes: 0,
  capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
  control: { kind: 'agent', hostId: 'local', agentSessionId: sessionId, run: { runId } }
}
const agentTab = (id: string) => createWorkbenchTab(id, {
  regionId: id + '-region', kind: 'agent', phase: 'attached', workspaceId, sessionId
})
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(yes => { resolve = yes })
  return { promise, resolve }
}

let directory: string
let owner: AgentMuxSpatialStateStore
let store: typeof import('../src/renderer/src/store').useAppStore
let checkpoint: typeof import('../src/renderer/src/store').checkpointSpatialWorkbench
let api: typeof import('../src/renderer/src/lib/api').api
let disposers: Array<() => void>

beforeEach(async () => {
  vi.resetModules()
  disposers = []
  directory = await mkdtemp(join(tmpdir(), 'agentmux-spatial-checkpoint-'))
  owner = new AgentMuxSpatialStateStore(join(directory, 'spatial.json'))
  const module = await import('../src/renderer/src/store')
  store = module.useAppStore
  checkpoint = module.checkpointSpatialWorkbench
  api = (await import('../src/renderer/src/lib/api')).api
  const tab = agentTab('original-tab')
  store.setState({ config, loading: true, sessions: [session], tabs: { [tab.id]: tab },
    layouts: { [workspaceId]: createWorkspaceLayout('original-group', [tab.id]) },
    agentComposerDrafts: { [sessionId]: 'Keep the original unsent text' }, restoredWorkbench: null,
    scratchTopicSnapshots: {}, spaceZoneBindings: {}, topicCategories: [], projectGroups: [], documents: {} })
  await owner.commit({ expectedRevision: 0, graph: desktopSpatialGraph(store.getState(), []) })
  vi.spyOn(store.persist, 'hasHydrated').mockReturnValue(true)
  vi.spyOn(store.getState(), 'detectExecutors').mockResolvedValue()
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [session], recoveryCandidates: [] })
  vi.spyOn(api.sessions, 'stop').mockResolvedValue(undefined)
  vi.spyOn(api.spatial, 'read').mockImplementation(() => owner.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => owner.commit(input))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(values => owner.retainDisplayLabels(values))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => owner.subscribe(listener))
  vi.spyOn(api.ui, 'requestStorageFlush').mockResolvedValue()
})

afterEach(async () => {
  // Assertions above observe runtime saves before this cleanup-only checkpoint.
  // Let their existing writer finish before removing its private filesystem root.
  await checkpoint().catch(() => undefined)
  for (const dispose of disposers) dispose()
  vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
})

async function initialize() {
  const dispose = await store.getState().initialize()
  disposers.push(dispose)
  expect(store.getState().loading).toBe(false)
  return dispose
}

function addWorkface(id: string) {
  const tab = agentTab(id)
  store.setState(state => ({ tabs: { ...state.tabs, [id]: tab },
    layouts: { ...state.layouts, [workspaceId]: createWorkspaceLayout('original-group', [...Object.keys(state.tabs), id]) } }))
}

async function expectDurableWorkface(id: string) {
  // Read the actual Core file via a distinct owner, without flushing or seeding it.
  const reader = new AgentMuxSpatialStateStore(owner.path)
  await vi.waitFor(async () => {
    const saved = (await reader.read())!
    expect(saved.graph.tabs.some(tab => tab.tabId === id)).toBe(true)
    expect(saved.graph.regions.find(region => region.regionId === id + '-region')).toMatchObject({
      agentSessionId: sessionId, runId, execution: { hostId: 'local', cwd: session.workspacePath }
    })
    expect(saved.graph.layouts[workspaceId]!.groups[0]!.tabOrder).toContain(id)
  })
  const disk = JSON.parse(await readFile(owner.path, 'utf8'))
  expect(disk.graph.tabs.some((tab: { tabId: string }) => tab.tabId === id)).toBe(true)
}

it.each(['before-observer', 'after-observer'] as const)('keeps spatial saving after initialization fails %s', async stage => {
  if (stage === 'before-observer') vi.mocked(api.config.get).mockRejectedValueOnce(new Error('Original config observation failed'))
  else vi.spyOn(api.ui, 'spatialLinksReady').mockImplementationOnce(() => { throw new Error('Original ready callback failed') })
  await initialize()
  expect(store.getState().error).toContain(stage === 'before-observer' ? 'Original config observation failed' : 'Original ready callback failed')
  addWorkface('after-startup-failure')
  await expectDurableWorkface('after-startup-failure')
  expect(store.getState().agentComposerDrafts[sessionId]).toBe('Keep the original unsent text')
  expect(store.getState().sessions.find(value => value.id === sessionId)?.control.run.runId).toBe(runId)
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('a stale initialization disposer cannot detach the current spatial observer', async () => {
  const disposeOriginal = await initialize()
  await initialize()
  disposeOriginal()
  disposeOriginal()
  addWorkface('after-stale-disposal')
  await expectDurableWorkface('after-stale-disposal')
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('checkpoint captures current workfaces even when the change observer was detached', async () => {
  const dispose = await initialize()
  dispose()
  addWorkface('checkpoint-only-tab')
  expect((await owner.read())!.graph.tabs.some(tab => tab.tabId === 'checkpoint-only-tab')).toBe(false)
  await checkpoint()
  await expectDurableWorkface('checkpoint-only-tab')
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('checkpoint rejects owner replacement while retaining the original work and Run', async () => {
  const dispose = await initialize()
  dispose()
  const entered = deferred(), release = deferred()
  // The first attempt commits against the known revision without a preliminary read.
  vi.mocked(api.spatial.commit).mockImplementationOnce(async input => {
    entered.resolve()
    await release.promise
    return owner.commit(input)
  })
  addWorkface('in-flight-original-tab')
  const outcome = checkpoint().then(() => null, error => error as Error)
  await entered.promise
  await initialize()
  release.resolve()
  expect((await outcome)?.message).toContain('owner changed while saving')
  await expectDurableWorkface('in-flight-original-tab')
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('failed checkpoint retains edits and retries through the same file owner without touching input', async () => {
  const dispose = await initialize()
  dispose()
  addWorkface('retained-unsaved-tab')
  vi.mocked(api.spatial.commit).mockRejectedValue(new Error('Original storage write is unconfirmed'))
  await expect(checkpoint()).rejects.toThrow('Original storage write is unconfirmed')
  expect(store.getState().tabs['retained-unsaved-tab']!.regions['retained-unsaved-tab-region']).toMatchObject({ sessionId })
  expect(store.getState().agentComposerDrafts[sessionId]).toBe('Keep the original unsent text')
  vi.mocked(api.spatial.commit).mockImplementation(input => owner.commit(input))
  await checkpoint()
  await expectDurableWorkface('retained-unsaved-tab')
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('checkpoint without an original owner rejects only saving and retains healthy input facts', async () => {
  await expect(checkpoint()).rejects.toThrow('original Core spatial owner is unavailable')
  expect(store.getState().sessions[0]!.control.run.runId).toBe(runId)
  expect(store.getState().agentComposerDrafts[sessionId]).toBe('Keep the original unsent text')
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

async function navigationWorkface(count: number, withSource = false) {
  const { DesktopSpatialPersistence } = await import('../src/renderer/src/lib/desktop-spatial-state')
  const connection = vi.spyOn(DesktopSpatialPersistence.prototype, 'connect')
  await initialize()
  const { originalSourceWorkspaceId, originalSourceTabProjectionId, originalSourceRegionProjectionId } =
    await import('../src/renderer/src/lib/original-space-navigation')
  const source = { reference: { runtimeId: 'remote', spaceId: 'space' }, zoneId: 'zone', workspaceId: 'remote', tabId: 'source' }
  const display = originalSourceWorkspaceId(source)
  const remote = { ...createWorkbenchTab(originalSourceTabProjectionId(source, source.tabId), {
    kind: 'agent', phase: 'attached', sessionId: 'remote-agent', workspaceId: display,
    regionId: originalSourceRegionProjectionId(source, 'leaf'), source: { ...source, regionId: 'leaf' }
  }), source }
  const files = Array.from({ length: count }, (_, index) => createWorkbenchTab('file-' + index,
    { kind: 'file', path: 'file-' + index, workspaceId, regionId: 'leaf-' + index }))
  const local = [agentTab('original-tab'), agentTab('second'), ...files]
  const tabs = Object.fromEntries([...local, ...(withSource ? [remote] : [])].map(tab => [tab.id, tab]))
  const layouts = { [workspaceId]: createWorkspaceLayout('group', local.map(tab => tab.id)),
    ...(withSource ? { [display]: createWorkspaceLayout('remote-group', [remote.id]) } : {}) }
  store.setState({ tabs, layouts, workbenchSpaceSelection: null })
  const { workbenchSelectionCatalog } = await import('../src/renderer/src/lib/desktop-focus-navigation')
  const client = connection.mock.contexts[0] as InstanceType<typeof DesktopSpatialPersistence>
  await vi.waitFor(() => expect(client.pendingChanges).toBe(false))
  expect(client.current!.graph.regions).toHaveLength(count + 2)
  workbenchSelectionCatalog(store.getState())
  vi.mocked(api.spatial.commit).mockClear()
  return { files, remote, display, client }
}

it.each([1, 769].flatMap(count => [false, true].map(withSource => ({ count, withSource }))))(
  'publishes Browser activity without reading unrelated Regions or capturing spatial state ($count Tabs, Source=$withSource)', async ({ count, withSource }) => {
    const listen = vi.spyOn(api.browser, 'onEvent')
    const { client, files, remote } = await navigationWorkface(count, withSource)
    const publish = listen.mock.calls[0]![0]
    const page: BrowserSnapshot = {
      id: 'original-page', navigationId: 'original-navigation', mode: 'normal', profileId: 'original-profile',
      title: 'Saved page', url: 'https://example.test/start', viewport: 'responsive', error: null,
      loading: false, canGoBack: false, canGoForward: false, driving: false, appLinkPrompt: null,
      dialogTypes: ['alert', 'confirm', 'beforeunload'], retention: { status: 'retained', reasons: ['visible'] },
      activity: { control: 'human', operation: null },
      control: { owner: 'human', revision: 1, activeOperationId: null, inputIsolation: 'inactive' }
    }
    const region = (regionId: string) => ({ ...page, workspaceId, regionId, browserId: page.id, kind: 'browser' as const })
    const placed = addWorkbenchRegion(createWorkbenchTab('placed', region('page')), 'page', 'right', region('mirror'))
    const unplaced = createWorkbenchTab('unplaced', region('parked'))
    store.setState(state => ({ tabs: { ...state.tabs, placed, unplaced },
      layouts: { ...state.layouts, [workspaceId]: createWorkspaceLayout('group', [...state.layouts[workspaceId]!.groups[0]!.tabOrder, placed.id]) } }))
    await vi.waitFor(() => expect(client.pendingChanges).toBe(false))
    const update = (patch: Partial<BrowserSnapshot>) => publish({ type: 'updated', browser: structuredClone({ ...page, ...patch }) })
    update({ presentationRevision: 1 })
    const live = store.getState()
    expect(live.tabs.unplaced!.regions.parked).toMatchObject({ browserId: page.id, navigationId: page.navigationId })
    expect(live.layouts[workspaceId]!.groups[0]!.tabOrder).not.toContain('unplaced')
    if (withSource) expect(live.tabs[remote.id]?.source).toEqual(remote.source)
    const capture = vi.spyOn(client, 'capture')
    vi.mocked(api.spatial.commit).mockClear()
    let reads = 0
    for (const file of files) {
      const tab = live.tabs[file.id]!, { regions } = tab
      Object.defineProperty(tab, 'regions', { configurable: true, enumerable: true, get() { reads++; return regions } })
    }
    update({ presentationRevision: 2 })
    expect(store.getState() === live).toBe(true)
    update({ loading: true, driving: true, activity: { control: 'agent', operation: null } })
    for (const [tabId, regionId] of [['placed', 'page'], ['placed', 'mirror'], ['unplaced', 'parked']] as const)
      expect(store.getState().tabs[tabId]!.regions[regionId]).toMatchObject({ loading: true, driving: true, activity: { control: 'agent' } })
    live.applyBrowserControl({ id: page.id, navigationId: page.navigationId, control: { ...page.control!, revision: 2 } })
    expect(store.getState().tabs.placed!.regions.page).toMatchObject({ control: { revision: 2 } })
    publish({ type: 'released', id: page.id, navigationId: page.navigationId })
    expect(store.getState().tabs.unplaced!.regions.parked).toMatchObject({ nativeOwnerReleased: true })
    publish({ type: 'unavailable', id: page.id, error: 'Original page unavailable' })
    expect(store.getState().tabs.placed!.regions.mirror).toMatchObject({ nativeOwnerUnavailable: true, error: 'Original page unavailable' })
    const navigation = { faviconDataUrl: 'data:image/png;base64,AA==', navigationId: 'next-navigation' }
    update(navigation)
    const current = store.getState().tabs.placed!.regions.page
    expect(current).toMatchObject({ faviconDataUrl: 'data:image/png;base64,AA==', navigationId: 'next-navigation', error: null })
    expect(current).not.toHaveProperty('nativeOwnerReleased')
    expect(current).not.toHaveProperty('nativeOwnerUnavailable')
    expect(capture.mock.calls.length, 'Transient Browser spatial captures').toBe(0)
    expect(reads, 'Transient Browser unrelated Region reads').toBe(0)
    expect(client.pendingChanges).toBe(false)
    expect(api.spatial.commit).not.toHaveBeenCalled()

    // Change exactly one saved field, so the other cannot mask a missed write.
    const durable = { ...page, ...navigation, ...(withSource ? { url: 'https://example.test/next' } : { title: 'Next document' }) }
    update(durable)
    expect(capture.mock.calls.length, 'Durable Browser spatial captures').toBeGreaterThan(0)
    await vi.waitFor(() => expect(client.pendingChanges).toBe(false))
    expect(api.spatial.commit).toHaveBeenCalledTimes(1)
    const saved = (await new AgentMuxSpatialStateStore(owner.path).readForLayout())!.graph
    for (const id of ['page', 'mirror', 'parked']) {
      expect(saved.resources['region:' + id]).toMatchObject({ title: durable.title, url: durable.url, browserId: page.id })
      expect(saved.resources['region:' + id]).not.toHaveProperty('navigationId')
    }
    expect(saved.regions.find(region => region.regionId === 'original-tab-region')).toMatchObject({ agentSessionId: sessionId, runId })
    expect(store.getState().agentComposerDrafts[sessionId]).toBe('Keep the original unsent text')
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

it('retains private Browser redaction and persists only confirmed control association and viewport changes', async () => {
  const { client } = await navigationWorkface(1)
  const page: BrowserSnapshot = {
    id: 'private-page', navigationId: 'private-document', mode: 'private', profileId: null,
    title: 'Original private title', url: 'https://example.test/private', viewport: 'responsive', error: null,
    loading: false, canGoBack: false, canGoForward: false, driving: false, appLinkPrompt: null
  }
  const tab = createWorkbenchTab('private', { ...page, workspaceId, regionId: 'private-region', browserId: page.id, kind: 'browser' })
  store.setState(state => ({ tabs: { ...state.tabs, private: tab } }))
  await vi.waitFor(() => expect(client.pendingChanges).toBe(false))
  const capture = vi.spyOn(client, 'capture')
  const view = { ...page, title: 'New private title', url: 'https://example.test/personal' }
  const control = { owner: 'human' as const, activeOperationId: null, inputIsolation: 'inactive' as const, revision: 1 }
  const receipt = { id: page.id, navigationId: page.navigationId, control }
  const live = store.getState()
  live.applyBrowserEvent({ type: 'updated', browser: view })
  live.applyBrowserControl(receipt)
  expect(store.getState().tabs.private!.regions['private-region']).toMatchObject({ ...view, control })
  expect(capture.mock.calls.length).toBe(0)
  const agent = { hostId: session.hostId, agentSessionId: sessionId }
  live.applyBrowserControl({ ...receipt, control: { ...control, agent } })
  await vi.waitFor(() => expect(client.pendingChanges).toBe(false))
  const reader = new AgentMuxSpatialStateStore(owner.path)
  const readPage = async () => (await reader.readForLayout())!.graph.resources['region:private-region']
  expect(await readPage()).toMatchObject({ title: 'Private page', url: 'about:blank', agent, viewport: 'responsive' })
  live.applyBrowserEvent({ type: 'updated', browser: { ...view, viewport: 'desktop', control: { ...control, agent: null, revision: 2 } } })
  await vi.waitFor(() => expect(client.pendingChanges).toBe(false))
  expect(await readPage()).toMatchObject({ title: 'Private page', url: 'about:blank', agent: null, viewport: 'desktop' })
  expect(store.getState().tabs.private!.regions['private-region']).toMatchObject({ url: view.url, title: view.title, viewport: 'desktop' })
})

it.each([1, 256].flatMap(count => [false, true].map(withSource => ({ count, withSource }))))(
  'reuses spatial entities through activation and Core ACK with $count unrelated Tabs (Source=$withSource)', async ({ count, withSource }) => {
    const { files, remote, display } = await navigationWorkface(count, withSource)
    const { currentCoreSpatialGraph } = await import('../src/renderer/src/store')
    const before = currentCoreSpatialGraph()!, live = store.getState()
    let reads = 0, sources = 0
    for (const { id } of files) {
      const tab = live.tabs[id]!, { regions, source } = tab
      Object.defineProperty(tab, 'regions', { configurable: true, enumerable: true, get() { reads++; return regions } })
      Object.defineProperty(tab, 'source', { configurable: true, get() { sources++; return source } })
    }
    const encode = vi.spyOn(JSON, 'stringify')
    live.activateTab(workspaceId, 'group', 'second', 'local')
    const encoded = encode.mock.results.map(result => result.value as string)
    encode.mockRestore()
    expect(store.getState().workbenchSpaceSelection?.tabId).toBe('second')
    const activation = { reads, sources }
    await vi.waitFor(() => expect(currentCoreSpatialGraph()!.layouts[workspaceId]!.groups[0]!.activeTabId).toBe('second'))
    await checkpoint()
    const confirmed = { reads, sources }
    expect(api.spatial.commit).toHaveBeenCalledTimes(1)
    const sent = vi.mocked(api.spatial.commit).mock.calls[0]![0].graph
    expect(activation).toEqual({ reads: 0, sources: 0 })
    expect(confirmed).toEqual({ reads: 0, sources: 0 })
    expect(encoded.join('')).not.toContain(files[0]!.id)
    for (const key of ['regions', 'tabs', 'resources', 'tabLayouts'] as const) expect(sent[key] === before[key], key).toBe(true)
    expect(store.getState().tabs === live.tabs).toBe(true)
    expect(store.getState().agentComposerDrafts[sessionId]).toBe('Keep the original unsent text')
    if (withSource) {
      store.setState({ workbenchSpaceSelection: null })
      store.getState().activateTab(display, 'remote-group', remote.id, 'local')
      expect(store.getState().workbenchSpaceSelection?.tabId).toBe(remote.id)
      await checkpoint()
      expect(api.spatial.commit).toHaveBeenCalledTimes(1)
    }
    const saved = (await new AgentMuxSpatialStateStore(owner.path).readForLayout())!
    expect(saved.graph.layouts[workspaceId]!.groups[0]).toMatchObject({ activeTabId: 'second', recentTabIds: ['original-tab', 'second'] })
    expect(saved.graph.layouts[display]).toBeUndefined()
    expect(saved.graph.regions).toHaveLength(count + 2)
    expect(saved.graph.regions.find(region => region.regionId === 'original-tab-region')).toMatchObject({ agentSessionId: sessionId, runId })
    expect(saved.graph.regions).toEqual(before.regions)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

it.each([1, 256])('skips an earlier Workspace with %d unrelated Tabs across successive Core replies', async count => {
  const { files } = await navigationWorkface(count)
  store.setState({ layouts: { [workspaceId]: createWorkspaceLayout('other', files.map(file => file.id)),
    elsewhere: createWorkspaceLayout('group', ['original-tab', 'second']) } })
  await checkpoint()
  const { workbenchSelectionCatalog } = await import('../src/renderer/src/lib/desktop-focus-navigation')
  const { currentCoreSpatialGraph } = await import('../src/renderer/src/store')
  const live = store.getState(), order = live.layouts[workspaceId]!.groups[0]!.tabOrder
  workbenchSelectionCatalog(live)
  expect(order).toHaveLength(count)
  let reads = 0
  order.forEach((id, index) => {
    Object.defineProperty(order, index, { configurable: true, enumerable: true, get() { reads++; return id } })
  })
  vi.mocked(api.spatial.commit).mockClear()
  vi.mocked(api.spatial.read).mockClear()
  const reopened = new AgentMuxSpatialStateStore(owner.path)
  for (const target of ['second', 'original-tab', 'second']) {
    reads = 0
    store.getState().activateTab('elsewhere', 'group', target, 'local')
    expect(reads).toBe(0)
    await checkpoint()
    const saved = (await reopened.readForLayout())!.graph
    expect(saved.layouts.elsewhere!.groups[0]!.activeTabId).toBe(target)
    expect(saved.layouts[workspaceId]!.groups[0]!.tabOrder).toEqual(files.map(file => file.id))
    expect(currentCoreSpatialGraph()).toEqual(saved)
    expect(store.getState().tabs === live.tabs).toBe(true)
  }
  expect(api.spatial.commit).toHaveBeenCalledTimes(3)
  expect(api.spatial.read).not.toHaveBeenCalled()
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('captures an earlier execution change on the next selection even without a Tab edit', async () => {
  await navigationWorkface(1)
  const nextRun = { ...session, control: { ...session.control, run: { runId: 'new-run' } } }
  store.setState({ sessions: [nextRun] })
  expect(api.spatial.commit).not.toHaveBeenCalled()
  store.getState().activateTab(workspaceId, 'group', 'second', 'local')
  await checkpoint()
  const saved = (await owner.readForLayout())!
  expect(saved.graph.regions.find(region => region.regionId === 'original-tab-region')).toMatchObject({
    agentSessionId: sessionId, runId: 'new-run'
  })
  expect(saved.graph.layouts[workspaceId]!.groups[0]!.activeTabId).toBe('second')
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it.each([false, true])('saves the latest selection while a prior one is in flight (remote edit=%s)', async remote => {
  await navigationWorkface(1)
  const entered = deferred(), release = deferred()
  const before = (await owner.readForLayout())!
  vi.mocked(api.spatial.commit).mockImplementationOnce(async input => {
    entered.resolve()
    await release.promise
    return owner.commit(input)
  })
  const live = store.getState()
  live.activateTab(workspaceId, 'group', 'second', 'local')
  await entered.promise
  try {
    if (remote) {
      const graph = structuredClone(before.graph)
      graph.resources['remote-note'] = { text: 'Original content' }
      graph.layouts[workspaceId]!.groups[0]!.tabOrder.reverse()
      await owner.commit({ expectedRevision: before.revision, graph })
    }
    store.getState().activateTab(workspaceId, 'group', 'original-tab', 'local')
    expect(store.getState().workbenchSpaceSelection?.tabId).toBe('original-tab')
  } finally { release.resolve() }
  await checkpoint()
  const saved = (await owner.readForLayout())!
  expect(saved.graph.layouts[workspaceId]!.groups[0]).toMatchObject({ activeTabId: 'original-tab', recentTabIds: ['second', 'original-tab'] })
  expect(saved.graph.regions).toEqual(before.graph.regions)
  expect(store.getState().layouts[workspaceId]!.groups[0]).toEqual(saved.graph.layouts[workspaceId]!.groups[0])
  if (remote) {
    expect(saved.graph.resources['remote-note']).toEqual({ text: 'Original content' })
    expect(saved.graph.layouts[workspaceId]!.groups[0]!.tabOrder).toEqual(['file-0', 'second', 'original-tab'])
  } else {
    const calls = vi.mocked(api.spatial.commit).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[1]![0].graph.regions === calls[0]![0].graph.regions).toBe(true)
    expect(store.getState().tabs === live.tabs).toBe(true)
  }
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it.each(['layout', 'name', 'later selection', 'conflict'] as const)(
  'reconciles changes observed between the Core write and its reply (%s)', async change => {
    const observed: number[] = []
    vi.mocked(api.spatial.onChange).mockImplementationOnce(listener => owner.subscribe(state => {
      observed.push(state.revision)
      listener(state)
    }))
    const { client } = await navigationWorkface(1)
    const live = store.getState(), entered = deferred(), release = deferred()
    const before = client.current!
    vi.mocked(api.spatial.read).mockClear()
    vi.mocked(api.spatial.commit).mockImplementationOnce(async input => {
      const receipt = await owner.commit(input)
      entered.resolve()
      await release.promise
      return receipt
    })
    live.activateTab(workspaceId, 'group', 'second', 'local')
    await entered.promise
    const first = (await owner.readForLayout())!
    try {
      expect(first.revision).toBe(before.revision + 1)
      expect(first.graph.layouts[workspaceId]!.groups[0]!.activeTabId).toBe('second')
      const graph = structuredClone(first.graph)
      const group = graph.layouts[workspaceId]!.groups[0]!
      group.tabOrder.reverse()
      if (change === 'conflict') {
        group.activeTabId = 'file-0'
        group.recentTabIds.push('file-0')
      }
      const remote = await owner.commit({ expectedRevision: first.revision, graph })
      expect(observed).toContain(remote.revision)
      const notify = vi.mocked(api.spatial.onChange).mock.calls.at(-1)![0]
      if (change === 'name') {
        const result = await owner.mutateDisplayLabel({ operationId: 'external-title', target: { kind: 'tab', id: 'second' },
          value: 'External label', expectedNameRevision: 0, source: 'manual' }, {
          actor: { kind: 'user', id: 'fixture-user', verified: true }, source: 'cli',
          entryPoint: 'tab-label', transport: 'unix', location: { tabId: 'second' }
        })
        expect(result.applied).toBe(true)
        expect(observed).toContain(result.state.revision)
        expect(store.getState().nameAcknowledgementRevision).toBe(result.state.revision)
        const named = store.getState().tabs
        expect(named.second!.name).toBe('External label')
        notify(result.state)
        expect(store.getState().tabs === named).toBe(true)
      }
      notify(remote)
      notify(first)
      if (change === 'later selection' || change === 'conflict') store.getState().activateTab(workspaceId, 'group', 'original-tab', 'local')
      expect(client.pendingChanges).toBe(true)
    } finally { release.resolve() }
    // No refresh or checkpoint may be needed to converge after the real reply.
    await vi.waitFor(() => expect(client.pendingChanges).toBe(false))
    const reopened = (await new AgentMuxSpatialStateStore(owner.path).readForLayout())!
    const actual = store.getState()
    expect(actual.layouts[workspaceId]!.groups[0]).toMatchObject({
      activeTabId: change === 'later selection' ? 'original-tab' : change === 'conflict' ? 'file-0' : 'second',
      tabOrder: ['file-0', 'second', 'original-tab'] })
    expect(client.conflicts.map(conflict => conflict.key)).toEqual(change === 'conflict' ? ['layout:' + workspaceId + ':group:selection'] : [])
    expect(actual.layouts[workspaceId]).toEqual(reopened.graph.layouts[workspaceId])
    expect(client.current!.revision).toBe(reopened.revision)
    expect(client.current!.graph).toEqual(reopened.graph)
    expect((await vi.mocked(api.spatial.commit).mock.results[0]!.value).graph).toEqual(first.graph)
    if (change === 'name') expect(actual.tabs.second!.name).toBe('External label')
    expect(actual.tabs['original-tab']!.regions['original-tab-region']).toBe(live.tabs['original-tab']!.regions['original-tab-region'])
    expect(actual.agentComposerDrafts[sessionId]).toBe('Keep the original unsent text')
    expect(api.spatial.commit).toHaveBeenCalledTimes(change === 'later selection' ? 2 : 1)
    expect(api.spatial.read).not.toHaveBeenCalled()
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

it('preserves confirmed labels and the original Region on the first selection after reopening', async () => {
  await navigationWorkface(1)
  disposers.pop()!()
  const target = { kind: 'tab' as const, id: 'original-tab' }
  const name = await owner.mutateDisplayLabel({ target, operationId: 'original-title', source: 'manual', expectedNameRevision: 0, value: 'Original title' },
    { actor: { kind: 'device', id: 'device', verified: true }, source: 'desktop-ui', entryPoint: 'spatial:renameLabel', transport: 'electron-ipc', location: {} })
  expect(name.applied).toBe(true)
  store.setState({ loading: true, tabs: {}, layouts: {}, restoredWorkbench: null })
  await initialize()
  const live = store.getState()
  expect(live.tabs['original-tab']!.name).toBe('Original title')
  const { workbenchSelectionCatalog } = await import('../src/renderer/src/lib/desktop-focus-navigation')
  workbenchSelectionCatalog(live)
  const file = live.tabs['file-0']!, regions = file.regions
  let reads = 0
  Object.defineProperty(file, 'regions', { configurable: true, enumerable: true, get() { reads++; return regions } })
  const { currentCoreSpatialGraph } = await import('../src/renderer/src/store')
  // A same-revision retainLabels reply may return a new copy. The layout baseline
  // is the graph actually applied on the original read.
  const before = (await vi.mocked(api.spatial.read).mock.results.at(-1)!.value)!.graph
  vi.mocked(api.spatial.commit).mockClear()
  live.activateTab(workspaceId, 'group', 'second', 'local')
  await checkpoint()
  expect(reads).toBe(0)
  expect(api.spatial.commit).toHaveBeenCalledTimes(1)
  const sent = vi.mocked(api.spatial.commit).mock.calls[0]![0].graph
  expect(sent.regions === before.regions).toBe(true)
  expect(currentCoreSpatialGraph()).toEqual(sent)
  expect((await owner.readForLayout())!.graph).toEqual(sent)
  expect((await owner.queryNameChanges({ target })).records).toEqual([name.record])
  expect(store.getState().tabs['original-tab']).toBe(live.tabs['original-tab'])
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it.each([false, true])('keeps a cold retry unconfirmed when the observed document disappears (edit=%s)', async edit => {
  const tabs = { 'original-tab': agentTab('original-tab'), second: agentTab('second') }
  const layouts = { [workspaceId]: createWorkspaceLayout('group', Object.keys(tabs)) }
  store.setState({ tabs, layouts, restoredWorkbench: { tabs, layouts } })
  const baseline = await owner.commit({ expectedRevision: 1, graph: desktopSpatialGraph(store.getState(), []) })
  vi.mocked(api.spatial.read).mockRejectedValue(new Error('Original read unavailable'))
  await initialize()
  expect(store.getState().workbenchSaveWarning).not.toBeNull()
  if (edit) store.getState().activateTab(workspaceId, 'group', 'second', 'local')
  // Even an exact match delivered through the subscription is not the Retry read.
  const current = desktopSpatialGraph(store.getState(), [])
  const restored = Object.values(desktopWorkbenchFromSpatial(current).tabs).map(hydratePersistedTab)
  const graph = desktopSpatialGraph({ ...store.getState(), tabs: Object.fromEntries(restored.map(tab => [tab.id, tab])) }, [], current)
  const observed = await owner.commit({ expectedRevision: baseline.revision, graph })
  const { currentCoreSpatialGraph } = await import('../src/renderer/src/store')
  expect(currentCoreSpatialGraph()).toEqual(observed.graph)
  vi.mocked(api.spatial.commit).mockClear()
  vi.mocked(api.spatial.read).mockClear().mockImplementation(() => owner.readForLayout())
  await rename(owner.path, owner.path + '.held')
  await rename(owner.path + '.previous', owner.path + '.previous.held')
  try {
    await store.getState().retryWorkbenchSave()
    expect(await vi.mocked(api.spatial.read).mock.results[0]!.value).toBeNull()
    expect(store.getState().workbenchSaveWarning).not.toBeNull()
    expect(api.spatial.commit).not.toHaveBeenCalled()
    expect(await owner.readForLayout()).toBeNull()
    expect(store.getState().agentComposerDrafts[sessionId]).toBe('Keep the original unsent text')
  } finally {
    await rename(owner.path + '.held', owner.path)
    await rename(owner.path + '.previous.held', owner.path + '.previous')
  }
  await store.getState().retryWorkbenchSave()
  expect(store.getState().workbenchSaveWarning).toBeNull()
  const saved = (await new AgentMuxSpatialStateStore(owner.path).readForLayout())!
  expect(saved.graph.layouts[workspaceId]!.groups[0]!.activeTabId).toBe(edit ? 'second' : 'original-tab')
  expect(saved.graph.regions).toEqual(observed.graph.regions)
  expect(currentCoreSpatialGraph()).toEqual(saved.graph)
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('retains a selection through an unconfirmed first read and reconciles with the original document on retry', async () => {
  const tabs = { 'original-tab': agentTab('original-tab'), second: agentTab('second') }
  const layouts = { [workspaceId]: createWorkspaceLayout('group', Object.keys(tabs)) }
  store.setState({ tabs, layouts, restoredWorkbench: { tabs, layouts } })
  const graph = desktopSpatialGraph(store.getState(), [])
  graph.resources['other-owner'] = { original: true }
  await owner.commit({ expectedRevision: 1, graph })
  vi.mocked(api.spatial.read).mockRejectedValue(new Error('Cannot read the spatial document'))
  await initialize()
  store.getState().activateTab(workspaceId, 'group', 'second', 'local')
  await expect(checkpoint()).rejects.toThrow('Cannot read the spatial document')
  expect(api.spatial.commit).not.toHaveBeenCalled()
  expect(store.getState().workbenchSpaceSelection?.tabId).toBe('second')
  expect(store.getState().workbenchSaveWarning).not.toBeNull()
  vi.mocked(api.spatial.read).mockImplementation(() => owner.readForLayout())
  await checkpoint()
  const saved = (await owner.readForLayout())!
  expect(saved.graph.resources['other-owner']).toEqual({ original: true })
  expect(saved.graph.layouts[workspaceId]!.groups[0]!.activeTabId).toBe('second')
  expect(saved.graph.regions).toEqual(graph.regions)
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it.each(['owner', 'pending', 'workbench', 'local-storage'] as const)(
  'keeps unconfirmed work when a late save reply is overtaken by %s', async change => {
    await initialize()
    const original = 'Original workbench save failed'
    if (change !== 'local-storage') store.getState().reportWorkbenchSaveFailure(new Error(original))
    const waiting = deferred(), release = deferred(), writing = deferred(), finish = deferred()
    vi.mocked(api.ui.requestStorageFlush).mockImplementation(async options => {
      if (!options?.includeFileViewReading) return
      waiting.resolve()
      await release.promise
    })
    const retry = store.getState().retryWorkbenchSave()
    await Promise.race([waiting.promise, retry.then(() => { throw Error(store.getState().workbenchSaveWarning ?? 'Missing save request') })])
    try {
      if (change === 'owner') await initialize()
      else if (change === 'pending') {
        vi.mocked(api.spatial.commit).mockImplementationOnce(async input => {
          writing.resolve()
          await finish.promise
          return owner.commit(input)
        })
        addWorkface('later-pending')
        await writing.promise
      } else store.getState().reportWorkbenchSaveFailure(new Error('Later save failed'), change)
      release.resolve()
      await retry
      if (change === 'owner' || change === 'pending') expect(store.getState().workbenchSaveWarning).toBe(original)
      else {
        expect(store.getState().workbenchSaveWarning).toBe('Later save failed')
        expect(store.getState().workbenchSaveWarningOwner).toBe(change)
      }
    } finally { release.resolve(); finish.resolve() }
    if (change === 'pending') {
      await store.getState().retryWorkbenchSave()
      await expectDurableWorkface('later-pending')
      expect(store.getState().workbenchSaveWarning).toBeNull()
    }
    expect(store.getState().agentComposerDrafts[sessionId]).toBe('Keep the original unsent text')
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

it.each(['workbench', 'local-storage', 'retry', 'direct'] as const)(
  'keeps the current save result when an earlier Main request rejects after %s', async change => {
    await initialize()
    const waiting = deferred(), release = deferred(), earlier = new Error('Earlier write failed')
    let blocked = true
    vi.mocked(api.ui.requestStorageFlush).mockImplementation(async options => {
      if (!options?.includeFileViewReading || !blocked) return
      waiting.resolve()
      await release.promise
      throw earlier
    })
    const { prepareRendererUpdate } = await import('../src/renderer/src/store')
    const result = (change === 'direct' ? prepareRendererUpdate() : store.getState().retryWorkbenchSave())
      .then(() => undefined, error => error)
    await waiting.promise
    try {
      blocked = false
      if (change === 'retry') await store.getState().retryWorkbenchSave()
      else store.getState().reportWorkbenchSaveFailure(new Error('Later write failed'), change === 'direct' ? 'local-storage' : change)
    } finally { release.resolve() }
    expect(await result).toBe(change === 'direct' ? earlier : undefined)
    expect(store.getState().workbenchSaveWarning).toBe(change === 'retry' ? null : 'Later write failed')
    expect(store.getState().workbenchSaveWarningOwner).toBe(change === 'retry' ? null : change === 'direct' ? 'local-storage' : change)
    expect(store.getState().agentComposerDrafts[sessionId]).toBe('Keep the original unsent text')
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

it.each(['quit', 'reload'] as const)('does not release %s on an old Main receipt while a later layout write fails', async intent => {
  await initialize()
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  const original = new Error('Last layout write failed')
  const write = vi.mocked(api.spatial.commit)
  const flush = vi.mocked(api.ui.requestStorageFlush)
  let changed = false
  flush.mockImplementation(async options => {
    if (!options?.includeFileViewReading || changed) return
    changed = true
    write.mockRejectedValue(original)
    addWorkface('last-edit')
  })
  await expect(prepareRendererUpdate(intent)).rejects.toThrow()
  expect(changed).toBe(true)
  expect(store.getState().tabs['last-edit']).toBeDefined()
  expect(store.getState().agentComposerDrafts[sessionId]).toBe('Keep the original unsent text')
  expect(api.sessions.stop).not.toHaveBeenCalled()
  write.mockImplementation(input => owner.commit(input))
  await prepareRendererUpdate(intent)
  await expectDurableWorkface('last-edit')
})

it.each([false, true])('takes a bounded final checkpoint when edits overtake the first Quit receipt (observer detached=%s)', async detached => {
  const dispose = await initialize()
  if (detached) dispose()
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  let rounds = 0
  vi.mocked(api.ui.requestStorageFlush).mockImplementation(async options => {
    if (!options?.includeFileViewReading || rounds++ > 0) return
    addWorkface('last-quit-tab')
  })
  await prepareRendererUpdate('quit')
  expect(rounds).toBe(2)
  const saved = await new AgentMuxSpatialStateStore(owner.path).read()
  expect(saved!.graph.tabs.some(tab => tab.tabId === 'last-quit-tab')).toBe(true)
  await expectDurableWorkface('last-quit-tab')
})

it('rejects a replaced owner instead of using the original owner’s Quit receipt', async () => {
  await initialize()
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  let replaced = false
  vi.mocked(api.ui.requestStorageFlush).mockImplementation(async options => {
    if (!options?.includeFileViewReading || replaced) return
    replaced = true
    await initialize()
  })
  await expect(prepareRendererUpdate('quit')).rejects.toThrow(/owner changed/)
  expect(api.sessions.stop).not.toHaveBeenCalled()
  await prepareRendererUpdate('quit')
})

it('retains the window after a bounded number of overlapping Quit edits', async () => {
  await initialize()
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  let edits = 0
  vi.mocked(api.ui.requestStorageFlush).mockImplementation(async options => {
    if (options?.includeFileViewReading && edits < 3) addWorkface('late-layout-' + ++edits)
  })
  await expect(prepareRendererUpdate('quit')).rejects.toThrow(/changed again/)
  expect(edits).toBe(2)
  expect(store.getState().tabs['late-layout-2']).toBeDefined()
  vi.mocked(api.ui.requestStorageFlush).mockResolvedValue()
  await prepareRendererUpdate('quit')
  await expectDurableWorkface('late-layout-2')
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('Quit covers a newly dirty independent draft even after the first list of editors was captured', async () => {
  await initialize()
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  const { sourceSetupDraftSession } = await import('../src/renderer/src/lib/source-setup-draft')
  const write = vi.spyOn(api.ui, 'writeSourceSetupDraft').mockImplementation(async (_, next) => next?.revision ?? null)
  vi.spyOn(api.ui, 'readSourceSetupDraft').mockResolvedValue(null)
  const editor = sourceSetupDraftSession(api.ui)
  const draft = { adding: null, selected: [] }
  let entered = false
  vi.mocked(api.ui.requestStorageFlush).mockImplementation(async options => {
    if (!options?.includeFileViewReading || entered) return
    entered = true
    editor.edit(draft)
  })
  await prepareRendererUpdate('quit')
  expect(write).toHaveBeenCalledExactlyOnceWith(null, expect.objectContaining({ draft }))
  expect(editor.get().draft).toBe(draft)
  expect(api.sessions.stop).not.toHaveBeenCalled()
})

it('a failed reading preference does not skip the layout checkpoint or Main storage owner', async () => {
  const dispose = await initialize()
  dispose()
  const { prepareRendererUpdate } = await import('../src/renderer/src/store')
  const { registerTerminalReadingCheckpoint } = await import('../src/renderer/src/lib/terminal-view-observation')
  const failure = new Error('Terminal reading not confirmed')
  const release = registerTerminalReadingCheckpoint('original-tab-region', async () => { throw failure })
  try {
    addWorkface('during-reading-failure')
    await expect(prepareRendererUpdate('quit')).rejects.toBe(failure)
    await expectDurableWorkface('during-reading-failure')
    expect(api.ui.requestStorageFlush).toHaveBeenCalledWith({ includeFileViewReading: true })
    expect(api.sessions.stop).not.toHaveBeenCalled()
  } finally { release() }
})
