// @vitest-environment happy-dom
import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { createWorkspaceLayout, type WorkspaceLayout } from '@agentmux/layout'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppConfig, BrowserSnapshot, RuntimeEvent, RuntimeSnapshot, SessionSnapshot } from '../src/shared/contracts.js'
import { RUNTIME_BINDING_SAVE_STEP } from '../src/shared/contracts.js'
import { originalSessionNameMetadata } from '../src/renderer/src/lib/session-name-metadata.js'
import { createWorkbenchTab, fileViewPointerKey } from '../src/renderer/src/lib/workbench-tabs.js'
import { originalSourceRegionProjectionId, originalSourceTabProjectionId, originalSourceWorkspaceId } from '../src/renderer/src/lib/original-space-navigation.js'
import { providerCatalogReader } from './helpers/startup-observation-api-fixture'
import { promptCarrierWaiting } from './helpers/prompt-carrier-receipt'

const storageName = 'agentmux-workbench-v1'
const workspaceId = 'persistence-workspace'
const sessionId = 'persistence-agent'
const runId = 'persistence-run'
const config: AppConfig = {
  version: 9,
  hosts: [{ id: 'local', kind: 'local', label: 'Private persistence fixture' }],
  executors: {},
  workspaces: [{ id: workspaceId, name: 'Private fixture', hostId: 'local', path: _hygiene_fixturePath("private/persistence"), kind: 'folder' }],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
}
const session: SessionSnapshot = {
  id: sessionId, kind: 'agent', providerId: 'codex', executorId: 'probe', hostId: 'local',
  workspacePath: _hygiene_fixturePath("private/persistence"), label: 'Private fixture', createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1,
  processState: 'running', status: { state: 'working', source: 'native-hook', observedAt: 1 },
  latestOutputBytes: 0,
  capabilities: { terminal: true, timeline: 'complete-events', permission: 'respond', providerResume: true, replyCorrelation: 'none' },
  control: { kind: 'agent', hostId: 'local', agentSessionId: sessionId, run: { runId } }
}

let store: typeof import('../src/renderer/src/store.js').useAppStore
let api: typeof import('../src/renderer/src/lib/api.js').api
let receiveRuntimeEvent: (event: RuntimeEvent) => void
let projection: MockInstance<typeof import('../src/renderer/src/lib/workbench-persistence.js').projectPersistedWorkbench>
let backing: Map<string, string>
let writes: Array<{ name: string; value: string; at: number }>
let localStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
let dispose: (() => void) | undefined
let spatial: AgentMuxSpatialStateStore
let spatialRoot: string
let spatialCommit: MockInstance
let spatialRead: MockInstance

beforeEach(async () => {
  vi.useFakeTimers()
  spatialRoot = await mkdtemp(join(tmpdir(), 'workbench-persistence-'))
  backing = new Map()
  writes = []
  localStorage = {
    getItem: vi.fn((name: string) => backing.get(name) ?? null),
    setItem: (name, value) => { backing.set(name, value); writes.push({ name, value, at: Date.now() }) },
    removeItem: (name) => { backing.delete(name) }
  }
  vi.stubGlobal('window', { localStorage, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  await openRenderer()
})

async function openRenderer() {
  vi.resetModules()
  spatial = new AgentMuxSpatialStateStore(join(spatialRoot, 'spatial.json'))
  const persistence = await import('../src/renderer/src/lib/workbench-persistence.js')
  projection = vi.spyOn(persistence, 'projectPersistedWorkbench')
  store = (await import('../src/renderer/src/store.js')).useAppStore
  store.setState({ sessions: [session] })
  api = (await import('../src/renderer/src/lib/api.js')).api
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(listener => {
    receiveRuntimeEvent = listener
    return () => {}
  })
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [session], recoveryCandidates: [] })
  // Positions belong to the real Core owner. Local storage retains UI preferences
  // and drafts; it intentionally stops duplicating the workface after Core ACK.
  spatialRead = vi.spyOn(api.spatial, 'read').mockImplementation(() => spatial.readForLayout())
  spatialCommit = vi.spyOn(api.spatial, 'commit').mockImplementation(input => spatial.commit(input))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(values => spatial.retainDisplayLabels(values))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => spatial.subscribe(listener))
}

afterEach(async () => {
  try {
    if (store?.persist.hasHydrated() && store.getState().config) await (await import('../src/renderer/src/store.js')).prepareRendererUpdate('quit')
  }
  finally {
    dispose?.()
    dispose = undefined
    vi.clearAllTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    await rm(spatialRoot, { recursive: true, force: true })
  }
})

async function initialize(): Promise<void> {
  dispose = await store.getState().initialize()
  expect(store.getState().loading).toBe(false)
  // Runtime observation is intentionally released after durable publication.
  await vi.waitFor(() => expect(store.getState().sessions.map(value => value.id)).toContain(sessionId))
}

function agentTab(id = 'agent-tab') {
  return createWorkbenchTab(id, { regionId: `${id}-region`, kind: 'agent', phase: 'attached', workspaceId, sessionId })
}

function sourceWorkface() {
  const source = { reference: { runtimeId: 'other-runtime', spaceId: 'space' }, zoneId: 'zone', workspaceId: 'other', tabId: 'source' }
  const display = originalSourceWorkspaceId(source)
  const sourceTab = { ...createWorkbenchTab(originalSourceTabProjectionId(source, source.tabId), {
    kind: 'agent', phase: 'attached', sessionId: 'source-agent', workspaceId: display,
    regionId: originalSourceRegionProjectionId(source, 'leaf'), source: { ...source, regionId: 'leaf' }
  }), source }
  return { source, display, sourceTab }
}

function status(observedAt: number): void {
  receiveRuntimeEvent({ type: 'core', hostId: 'local', event: {
    type: 'agent-status', agentSessionId: sessionId, state: 'working',
    evidence: { source: 'native-hook', observedAt, run: { runId } }
  } })
}

function saved() {
  const raw = backing.get(storageName)
  expect(raw).toBeTypeOf('string')
  return JSON.parse(raw!) as { state: ReturnType<NonNullable<ReturnType<typeof store.persist.getOptions>['partialize']>>; version: number }
}

async function savedWorkbench() {
  await (await import('../src/renderer/src/store.js')).prepareRendererUpdate()
  const saved = await spatial.readForLayout()
  expect(saved).not.toBeNull()
  return (await import('../src/renderer/src/lib/desktop-spatial-state.js')).desktopWorkbenchFromSpatial(saved!.graph)
}

describe('actual Store persistence relevance', () => {
  it.each([
    { count: 1, owner: 'core' }, { count: 256, owner: 'core' },
    { count: 1, owner: 'source' }, { count: 256, owner: 'source' },
    { count: 1, owner: 'unplaced' }, { count: 256, owner: 'unplaced' },
    { count: 1, owner: 'unready' }, { count: 256, owner: 'unready' }
  ])('saves Space selection without rebuilding $count unrelated Tabs in the $owner projection', async ({ count, owner }) => {
    await initialize()
    const chosen = agentTab('chosen')
    const { source, display, sourceTab } = sourceWorkface()
    let local = false, reads = 0, saves = 0, sourceReads = 0, orderReads = 0
    const files = Array.from({ length: count }, (_, index) => createWorkbenchTab(`file-${index}`,
      { kind: 'file', path: `file-${index}.txt`, workspaceId, regionId: `leaf-${index}` }))
    const hasSource = owner === 'source' || owner === 'unplaced'
    const tabs = Object.fromEntries([...files, chosen, ...(hasSource ? [sourceTab] : [])].map(tab => [tab.id, tab]))
    const group = createWorkspaceLayout('group', [...files.map(tab => tab.id), chosen.id])
    const layouts = { [workspaceId]: group, ...(owner === 'source' ? { [display]: createWorkspaceLayout('other-group', [sourceTab.id]) } : {}) }
    store.setState({ tabs, layouts, workbenchSpaceSelection: null })
    await savedWorkbench()
    // The Core ACK can replace the original Tabs. Observe the actual current objects without changing their identity.
    const current = store.getState()
    for (const file of files) {
      const tab = current.tabs[file.id]!, regions = tab.regions
      Object.defineProperty(tab, 'regions', { configurable: true, enumerable: true, get() { if (local) reads++; return regions } })
      const source = tab.source
      Object.defineProperty(tab, 'source', { configurable: true, get() { if (local) sourceReads++; return source } })
    }
    const order = current.layouts[workspaceId]!.groups[0]!.tabOrder
    order.forEach((id, index) => Object.defineProperty(order, index, { configurable: true, enumerable: true,
      get() { if (local) orderReads++; return id } }))
    // The independent Core graph subscriber also sees this change. Count only the actual local writer.
    const partialize = store.persist.getOptions().partialize!
    store.persist.setOptions({ partialize(state) {
      saves++
      local = true
      try { return partialize(state) } finally { local = false }
    } })
    const { DesktopSpatialPersistence } = await import('../src/renderer/src/lib/desktop-spatial-state.js')
    const unavailable = owner === 'unready' ? vi.spyOn(DesktopSpatialPersistence.prototype, 'ready', 'get').mockReturnValue(false) : null
    try {
      store.setState({ tabs: { ...current.tabs } })
      store.getState().setAgentComposerDraft(sessionId, 'Still unsent')
      vi.advanceTimersByTime(400)
      const initial = saved().state.restoredWorkbench
      if (owner === 'core') expect(initial).toBeUndefined()
      else expect(initial?.layouts[workspaceId]?.groups[0]?.activeTabId).toBe(files[0]!.id)
      if (owner !== 'core') {
        expect(reads).toBeGreaterThanOrEqual(count)
        expect(orderReads).toBeGreaterThanOrEqual(count)
      }
      if (owner === 'unplaced') expect(sourceReads).toBeGreaterThanOrEqual(count)
      writes.length = reads = saves = sourceReads = orderReads = 0
      store.getState().activateTab(workspaceId, 'group', chosen.id, 'local')
      expect(saves).toBeGreaterThan(0)
      expect(reads).toBe(0)
      expect(sourceReads).toBe(0)
      vi.advanceTimersByTime(400)
      expect(writes).toHaveLength(1)
      const savedState = saved().state
      expect(savedState.workbenchSpaceSelection).toMatchObject({ workspaceId, groupId: 'group', tabId: chosen.id, regionId: 'chosen-region' })
      expect(savedState.agentComposerDrafts?.[sessionId]).toBe('Still unsent')
      if (owner === 'core') expect(savedState.restoredWorkbench).toBeUndefined()
      else {
        expect(savedState.restoredWorkbench?.tabs).toEqual(initial!.tabs)
        expect(savedState.restoredWorkbench?.layouts[workspaceId]?.groups[0]).toMatchObject({
          activeTabId: chosen.id, recentTabIds: [files[0]!.id, chosen.id]
        })
        if (hasSource) expect(savedState.restoredWorkbench?.tabs[sourceTab.id]?.source).toEqual(source)
      }
      if (owner === 'source') {
        store.setState({ workbenchSpaceSelection: null })
        orderReads = 0
        store.getState().activateTab(display, 'other-group', sourceTab.id, 'local')
        expect(store.getState().workbenchSpaceSelection?.tabId).toBe(sourceTab.id)
        expect(orderReads).toBe(0)
        const ordinaryLayout = store.getState().layouts[workspaceId]!
        store.setState({ layouts: { [workspaceId]: ordinaryLayout } })
        vi.advanceTimersByTime(400)
        const unplaced = saved().state.restoredWorkbench
        expect(unplaced?.tabs[sourceTab.id]?.source).toEqual(source)
        expect(unplaced?.layouts[display]).toBeUndefined()
      }
      if (owner === 'unplaced') {
        const { [sourceTab.id]: removed, ...ordinary } = store.getState().tabs
        expect(removed?.source).toEqual(source)
        store.setState({ tabs: ordinary })
        vi.advanceTimersByTime(400)
        expect(saved().state.restoredWorkbench).toBeUndefined()
        store.setState({ tabs: { ...ordinary, [sourceTab.id]: sourceTab } })
        vi.advanceTimersByTime(400)
        expect(saved().state.restoredWorkbench?.tabs[sourceTab.id]?.source).toEqual(source)
      }
    } finally {
      unavailable?.mockRestore()
      store.persist.setOptions({ partialize })
    }
  })

  it.each([1, 256].flatMap(count => [false, true].map(cross => ({ count, cross }))))(
    'saves successive selections without revisiting $count unchanged members (cross group: $cross)', async ({ count, cross }) => {
      await initialize()
      const { source, display, sourceTab } = sourceWorkface()
      const files = Array.from({ length: count }, (_, i) => createWorkbenchTab(`file-${i}`,
        { kind: 'file', path: `file-${i}.txt`, workspaceId, regionId: `leaf-${i}` }))
      const tabs = Object.fromEntries([agentTab('a'), agentTab('b'), agentTab('c'), agentTab('d'), ...files, sourceTab]
        .map(tab => [tab.id, tab]))
      const left = createWorkspaceLayout('left', ['a', 'b', ...files.map(file => file.id)])
      const right = createWorkspaceLayout('right', ['c', 'd'])
      const layout: WorkspaceLayout = {
        root: { type: 'split', direction: 'horizontal', first: left.root, second: right.root, ratio: 0.4 },
        groups: [...left.groups, ...right.groups], activeGroupId: 'left'
      }
      const remote = createWorkspaceLayout('remote', [sourceTab.id])
      store.setState({ tabs, layouts: { [workspaceId]: layout, [display]: remote }, workbenchSpaceSelection: null })
      await savedWorkbench()
      const order = store.getState().layouts[workspaceId]!.groups[0]!.tabOrder
      let local = false, reads = 0, projections = 0
      order.forEach((id, i) => {
        if (i >= 2) Object.defineProperty(order, i, { configurable: true, enumerable: true,
          get() { if (local) reads++; return id } })
      })
      const partialize = store.persist.getOptions().partialize!
      store.persist.setOptions({ partialize(state) {
        projections++
        local = true
        try { return partialize(state) } finally { local = false }
      } })
      const costs: number[] = []
      const { checkpointSpatialWorkbench } = await import('../src/renderer/src/store.js')
      try {
        // A fresh Tab set must still validate every membership against the projected Tabs.
        store.setState({ tabs: { ...store.getState().tabs } })
        await savedWorkbench()
        expect(reads).toBeGreaterThanOrEqual(count)
        const initial = saved().state.restoredWorkbench!
        const targets = cross ? [['right', 'd'], ['left', 'b'], ['right', 'c']] as const
          : [['left', 'b'], ['left', 'a'], ['left', 'b']] as const
        for (const [groupId, tabId] of targets) {
          writes.length = reads = projections = 0
          store.getState().activateTab(workspaceId, groupId, tabId, 'local')
          vi.advanceTimersByTime(400)
          await checkpointSpatialWorkbench()
          const core = (await spatial.readForLayout())!.graph
          costs.push(reads)
          expect(projections).toBeGreaterThan(0)
          expect(writes.filter(write => write.name === storageName)).toHaveLength(1)
          const state = saved().state, live = store.getState().layouts[workspaceId]!
          expect(live.groups[0]!.tabOrder).toBe(order)
          expect(live.activeGroupId).toBe(groupId)
          expect(live.groups.find(group => group.id === groupId)?.activeTabId).toBe(tabId)
          expect(state.workbenchSpaceSelection).toMatchObject({ workspaceId, groupId, tabId, regionId: tabId + '-region' })
          expect(state.restoredWorkbench!.tabs).toEqual(initial.tabs)
          expect(state.restoredWorkbench!.layouts).toEqual({ [workspaceId]: live, [display]: remote })
          expect(core.layouts[workspaceId]).toEqual(live)
        }
      } finally { store.persist.setOptions({ partialize }) }
      const last = saved().state
      dispose?.()
      await openRenderer()
      await initialize()
      expect(store.getState().layouts[workspaceId]).toEqual(last.restoredWorkbench!.layouts[workspaceId])
      expect(store.getState().layouts[display]).toEqual(remote)
      expect(store.getState().tabs[sourceTab.id]?.source).toEqual(source)
      expect(store.getState().workbenchSpaceSelection).toEqual(last.workbenchSpaceSelection)
      expect(costs).toEqual([0, 0, 0])
    })

  it.each(['constructor', '__proto__', 'toString'])('filters a new Workspace named %s without reusing an inherited property', id => {
    const partialize = store.persist.getOptions().partialize!
    const state = { ...store.getState(), tabs: {}, layouts: { initial: createWorkspaceLayout('group') } }
    const previous = partialize(state).restoredWorkbench!
    expect(Object.hasOwn(previous.layouts, id)).toBe(false)
    const layouts = { ...state.layouts, [id]: createWorkspaceLayout('expanded', ['gone']) }
    const projected = partialize({ ...state, layouts }).restoredWorkbench!
    expect(projected.tabs).toBe(previous.tabs)
    expect(Object.hasOwn(projected.layouts, id)).toBe(true)
    expect(projected.layouts[id]).toEqual(createWorkspaceLayout('expanded'))
  })

  it('rechecks filtered members, changed order and corrected groups before saving another selection', () => {
    const partialize = store.persist.getOptions().partialize!
    const a = agentTab('a'), b = agentTab('b'), c = agentTab('c')
    const original = createWorkspaceLayout('group', ['a', 'b', 'c'])
    const project = (layout: WorkspaceLayout, tabs = { a, b, c }) =>
      partialize({ ...store.getState(), tabs, layouts: { [workspaceId]: layout } }).restoredWorkbench!
    expect(project(original).layouts[workspaceId]).toEqual(original)
    const pending = { a, b, c: createWorkbenchTab('c', { kind: 'agent', phase: 'launching', workspaceId, sessionId, regionId: 'c-region' }) }
    const filtered = project(original, pending)
    expect(filtered.tabs.c).toBeUndefined()
    expect(filtered.layouts[workspaceId]!.groups[0]!.tabOrder).toEqual(['a', 'b'])
    const selected = { ...original.groups[0]!, activeTabId: 'b', recentTabIds: ['a', 'c', 'b'] }
    const stray = createWorkspaceLayout('stray', ['c'])
    const corrected = project({ ...original, activeGroupId: 'stray', groups: [selected, ...stray.groups] }, pending)
    expect(corrected.layouts[workspaceId]).toEqual({ ...original, groups: [
      { ...selected, tabOrder: ['a', 'b'], recentTabIds: ['a', 'b'] }
    ] })
    const reordered = createWorkspaceLayout('group', ['b', 'expired', 'a', 'c'])
    expect(project(reordered, pending).layouts[workspaceId]).toEqual(createWorkspaceLayout('group', ['b', 'a']))
    expect(project(reordered).layouts[workspaceId]).toEqual(createWorkspaceLayout('group', ['b', 'a', 'c']))
  })

  it('retains new members and the latest selection when a previous selection save is in flight', async () => {
    await initialize()
    const { display, sourceTab } = sourceWorkface()
    const remote = createWorkspaceLayout('remote', [sourceTab.id])
    const a = agentTab('a')
    const b = createWorkbenchTab('b', { kind: 'file', workspaceId, path: 'b.txt', regionId: 'b-region' })
    const c = createWorkbenchTab('c', { kind: 'file', workspaceId, path: 'c.txt', regionId: 'c-region' })
    store.setState({ tabs: { a, b, [sourceTab.id]: sourceTab },
      layouts: { [workspaceId]: createWorkspaceLayout('group', ['a', 'b']), [display]: remote } })
    await savedWorkbench()
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    vi.mocked(api.spatial.commit).mockImplementationOnce(async input => {
      entered.resolve()
      await release.promise
      return spatial.commit(input)
    })
    store.getState().activateTab(workspaceId, 'group', 'b', 'local')
    try {
      await entered.promise
      store.getState().applyEvent({ type: 'core', hostId: 'local', event: {
        type: 'run-removed', agentSessionId: sessionId, run: { runId }, evidence: { source: 'user', observedAt: 2, run: { runId } }
      } })
      expect(store.getState().tabs.a).toBeUndefined()
      store.setState({ tabs: { ...store.getState().tabs, c },
        layouts: { [workspaceId]: createWorkspaceLayout('group', ['b', 'c']), [display]: remote } })
      store.getState().activateTab(workspaceId, 'group', 'c', 'local')
    } finally { release.resolve() }
    const core = await savedWorkbench()
    const state = saved().state, workbench = state.restoredWorkbench!
    expect(state.workbenchSpaceSelection).toMatchObject({ workspaceId, groupId: 'group', tabId: 'c', regionId: 'c-region' })
    expect(Object.keys(workbench.tabs).sort()).toEqual(['b', 'c', sourceTab.id].sort())
    expect(workbench.layouts[workspaceId]!.groups[0]).toMatchObject({ tabOrder: ['b', 'c'], activeTabId: 'c', recentTabIds: ['b', 'c'] })
    expect(core.layouts[workspaceId]).toEqual(workbench.layouts[workspaceId])
    expect(core.tabs.a).toBeUndefined()
  })

  it('retains current local Tabs when only a Source layout appears or disappears', async () => {
    await initialize()
    const source = originalSourceWorkspaceId({ reference: { runtimeId: 'runtime', spaceId: 'space' }, zoneId: 'zone', workspaceId })
    const tab = agentTab()
    const layouts = { [workspaceId]: createWorkspaceLayout('group', [tab.id]) }
    store.setState({ tabs: { [tab.id]: tab }, layouts })
    await savedWorkbench()
    const current = store.getState()
    store.setState({ layouts: { ...current.layouts, [source]: createWorkspaceLayout('source-group') } })
    vi.advanceTimersByTime(400)
    expect(saved().state.restoredWorkbench?.layouts[source]).toEqual(createWorkspaceLayout('source-group'))
    expect(saved().state.restoredWorkbench?.tabs[tab.id]?.regions[tab.titleRegionId]).toMatchObject({ sessionId })
    store.setState({ layouts: current.layouts })
    vi.advanceTimersByTime(400)
    expect(saved().state.restoredWorkbench).toBeUndefined()
  })

  it('retains current local Tabs and file pointers only for the original file occurrence', async () => {
    await initialize()
    const file = { kind: 'file' as const, workspaceId, regionId: 'file-region', path: 'entry.md' }
    const tab = createWorkbenchTab('file', file)
    const pointer = fileViewPointerKey(tab.id, file.regionId)
    const base = { hostId: 'local', workspaceId, workspacePath: session.workspacePath }
    const source = { target: { hostId: 'local', expectedRuntimeId: 'source-runtime' },
      resource: { ...base, zonePath: session.workspacePath, zoneId: 'zone', path: file.path },
      query: { zoneId: 'zone', path: file.path, expectedResource: base } }
    const readSources = { [pointer]: { workspaceId, path: file.path, source } }
    store.setState({ tabs: { [tab.id]: tab }, layouts: { [workspaceId]: createWorkspaceLayout('group', [tab.id]) },
      sourceFilesInputs: { ...store.getState().sourceFilesInputs, readSources } })
    vi.advanceTimersByTime(400)
    expect(saved().state.sourceFilesInputs?.readSources).toEqual(readSources)
    store.setState({ tabs: { [tab.id]: createWorkbenchTab(tab.id, { ...file, path: 'replacement.md' }) } })
    vi.advanceTimersByTime(400)
    expect(saved().state.sourceFilesInputs?.readSources).toEqual({})
    store.setState({ tabs: { [tab.id]: tab } })
    vi.advanceTimersByTime(400)
    expect(saved().state.sourceFilesInputs?.readSources).toEqual(readSources)
  })

  it.each([1, 32, 100])('reuses the local projection across real Browser events beside %i independent file Tabs', async count => {
    await initialize()
    const browser: BrowserSnapshot = {
      id: 'cost-browser', mode: 'normal', navigationId: 'cost-navigation', profileId: 'cost-profile',
      url: 'https://example.test/cost', title: 'Cost page', loading: false,
      canGoBack: false, canGoForward: false, viewport: 'desktop', error: null, driving: false, appLinkPrompt: null
    }
    const browserTab = createWorkbenchTab('cost-browser-tab', { ...browser, regionId: 'cost-browser-region', kind: 'browser', workspaceId, browserId: browser.id })
    const tabs = Object.fromEntries(Array.from({ length: count }, (_, index) => {
      const id = `independent-file-${index}`
      const tab = createWorkbenchTab(id, { regionId: `${id}-region`, kind: 'file', workspaceId,
        path: _hygiene_fixturePath(`private/persistence/${id}.txt`) })
      return [id, tab]
    }))
    tabs[browserTab.id] = browserTab
    store.setState({ tabs, layouts: { [workspaceId]: createWorkspaceLayout('cost-group', Object.keys(tabs)) } })
    store.getState().setAgentComposerDraft(sessionId, 'Private unsent content '.repeat(8192))
    await savedWorkbench()
    vi.advanceTimersByTime(400)
    const partialize = store.persist.getOptions().partialize!, before = partialize(store.getState())
    const durableBefore = backing.get(storageName)
    projection.mockClear()
    vi.mocked(localStorage.getItem).mockClear()
    writes.length = 0
    const stringify = vi.spyOn(JSON, 'stringify')
    for (let index = 0; index < 16; index += 1) {
      store.getState().applyBrowserEvent({ type: 'updated', browser: { ...browser, loading: index % 2 === 0,
        driving: true, canGoBack: index % 2 === 1 } })
      expect(partialize(store.getState())).toBe(before)
    }
    // The real Core subscription still observes spatial changes. This assertion
    // isolates the synchronous local UI projection, before its async ACK work.
    expect(projection).not.toHaveBeenCalled()
    expect(stringify.mock.calls.filter(([value]) => value && typeof value === 'object' && 'state' in value && 'version' in value)).toEqual([])
    expect(localStorage.getItem).not.toHaveBeenCalled()
    expect(writes).toEqual([])
    expect(backing.get(storageName)).toBe(durableBefore)
    expect(store.getState().tabs[browserTab.id]?.regions['cost-browser-region']).toMatchObject({ loading: false, driving: true, canGoBack: true })

    const current = store.getState()
    store.setState({ tabs: { ...current.tabs }, layouts: { ...current.layouts },
      projectGroups: [...current.projectGroups], spaceZoneBindings: { ...current.spaceZoneBindings } })
    expect(partialize(store.getState())).toBe(before)
    expect(projection).not.toHaveBeenCalled()
    stringify.mockRestore()
    // A genuine preference change rebuilds its own projection, but still must
    // not build the Core-owned workbench only to discard it afterwards.
    store.setState({ toolsOpen: !current.toolsOpen })
    expect(partialize(store.getState())).not.toBe(before)
    expect(projection).not.toHaveBeenCalled()
    const next = { ...browser, url: 'https://example.test/durable', title: 'Durable page' }
    store.getState().applyBrowserEvent({ type: 'updated', browser: next })
    const savedGraph = await savedWorkbench()
    expect(Object.keys(savedGraph.tabs)).toHaveLength(count + 1)
    expect(savedGraph.tabs[browserTab.id]?.regions['cost-browser-region']).toMatchObject({ url: next.url, title: next.title })
    expect(saved().state.agentComposerDrafts?.[sessionId]).toHaveLength('Private unsent content '.length * 8192)
    expect(saved().state.toolsOpen).toBe(!current.toolsOpen)
  })

  it('invalidates the projection in both Core readiness directions while keeping the entire unready handoff', async () => {
    const tab = agentTab('handoff-tab')
    store.setState({ tabs: { [tab.id]: tab }, layouts: { [workspaceId]: createWorkspaceLayout('handoff-group', [tab.id]) } })
    const partialize = store.persist.getOptions().partialize!
    const unready = partialize(store.getState())
    expect(unready.restoredWorkbench?.tabs[tab.id]).toBeDefined()
    expect(unready).toHaveProperty('projectGroups')
    expect(unready).toHaveProperty('spaceZoneBindings')
    await initialize()
    store.setState({ tabs: { [tab.id]: tab }, layouts: { [workspaceId]: createWorkspaceLayout('handoff-group', [tab.id]) } })
    const ready = partialize(store.getState())
    expect(ready).not.toHaveProperty('restoredWorkbench')
    expect(ready).not.toHaveProperty('projectGroups')
    expect(ready).not.toHaveProperty('spaceZoneBindings')
    const { DesktopSpatialPersistence } = await import('../src/renderer/src/lib/desktop-spatial-state.js')
    const readyGetter = vi.spyOn(DesktopSpatialPersistence.prototype, 'ready', 'get').mockReturnValue(false)
    const sameState = store.getState()
    try {
      const unreadyAgain = partialize(sameState)
      expect(unreadyAgain).not.toBe(ready)
      expect(unreadyAgain.restoredWorkbench?.tabs[tab.id]).toBeDefined()
      expect(unreadyAgain.projectGroups).toBe(sameState.projectGroups)
      expect(unreadyAgain.spaceZoneBindings).toBe(sameState.spaceZoneBindings)
    } finally { readyGetter.mockRestore() }
    expect(partialize(sameState)).not.toHaveProperty('restoredWorkbench')
  })

  it('admits a Core authority change during synchronous Runtime publication to the original writer', async () => {
    await initialize()
    const tab = agentTab()
    store.setState({ tabs: { [tab.id]: tab }, layouts: { [workspaceId]: createWorkspaceLayout('handoff-group', [tab.id]) } })
    await savedWorkbench()
    vi.advanceTimersByTime(400)
    expect(saved().state).not.toHaveProperty('restoredWorkbench')
    const { DesktopSpatialPersistence } = await import('../src/renderer/src/lib/desktop-spatial-state.js')
    let ready = true
    const readyGetter = vi.spyOn(DesktopSpatialPersistence.prototype, 'ready', 'get').mockImplementation(() => ready)
    const off = store.subscribe((state, previous) => {
      if (state.sessions !== previous.sessions) ready = state.sessions[0]?.status.observedAt !== 2
    })
    try {
      status(2)
      vi.advanceTimersByTime(400)
      expect(saved().state.restoredWorkbench?.tabs[tab.id]).toBeDefined()
      status(3)
      vi.advanceTimersByTime(400)
      expect(saved().state).not.toHaveProperty('restoredWorkbench')
      expect((await spatial.readForLayout())?.graph.resources[`tab:${tab.id}`]).toBeDefined()
    } finally {
      off()
      readyGetter.mockRestore()
    }
  })

  it('keeps acknowledged names and unrelated name handoffs on their original durable owners', async () => {
    await initialize()
    const tab = agentTab('name-tab')
    store.setState({ tabs: { [tab.id]: tab }, layouts: { [workspaceId]: createWorkspaceLayout('name-group', [tab.id]) },
      agentNames: { 'waiting-session': 'Unacknowledged handoff' } })
    await savedWorkbench()
    vi.spyOn(api.spatial, 'renameLabel').mockImplementation(input => spatial.mutateDisplayLabel(input,
      { actor: { kind: 'device', id: 'private-device', verified: true }, source: 'desktop-ui',
        entryPoint: 'spatial:renameLabel', transport: 'electron-ipc', location: { windowId: 'private-window' } }))
    expect(await store.getState().renameAgent(sessionId, 'Explicit name', 0)).toBe(true)
    vi.advanceTimersByTime(400)
    expect(saved().state.agentNames).toEqual({ 'waiting-session': 'Unacknowledged handoff' })
    expect(store.getState().agentNames[sessionId]).toBe('Explicit name')
    const { displayLabel } = await import('@agentmux/core/spatial-graph')
    expect(displayLabel((await spatial.readForLayout())!.graph, { kind: 'agent-session', id: sessionId })?.value).toBe('Explicit name')
    store.setState({ agentNames: { 'waiting-session': 'New handoff' } })
    vi.advanceTimersByTime(400)
    expect(saved().state.agentNames).toEqual({ 'waiting-session': 'New handoff' })
    await store.persist.rehydrate()
    expect(store.getState().agentNames['waiting-session']).toBe('New handoff')
  })

  it('encodes and rehydrates pending note input and attempts even when their document is not marked dirty', async () => {
    await initialize()
    const path = _hygiene_fixturePath('private/persistence/note.md'), key = `${workspaceId}\0${path}`
    const resource = { hostId: 'local', workspaceId, workspacePath: config.workspaces[0]!.path, path }
    const document = { path, revision: 'note-base', content: 'Current private note', noteEditing: {
      input: { baseContent: 'Original note', observedContent: 'Concurrent note', proposedContent: 'Unconsumed editor input', resource, phase: 'conflict' as const },
      attempt: { operationId: 'private-note-attempt', noteId: null, content: 'Unconfirmed write', expectedRevision: 'note-base',
        generation: 1, resource, phase: 'unknown' as const }
    } }
    store.setState({ documents: { [key]: document }, dirtyDocuments: {}, retainedDocumentDrafts: { [key]: [document] } })
    vi.advanceTimersByTime(400)
    expect(saved().state.documents?.[key]).toEqual(document)
    expect(saved().state.retainedDocumentDrafts?.[key]).toEqual([document])
    store.setState({ documents: {}, retainedDocumentDrafts: {} })
    await store.persist.rehydrate()
    expect(store.getState().documents[key]).toEqual(document)
    expect(store.getState().retainedDocumentDrafts[key]).toEqual([document])
  })

  it.each([1, 32, 100])('skips save preparation for real Agent events beside %i unrelated Tabs and Sessions', async count => {
    await initialize()
    const unrelated = Array.from({ length: count }, (_, index): SessionSnapshot => {
      const id = `unrelated-session-${index}`
      return { ...session, id, control: { ...session.control, agentSessionId: id, run: { runId: `unrelated-run-${index}` } } }
    })
    const original = agentTab()
    const tabs = Object.fromEntries([original, ...unrelated.map(({ id }) => createWorkbenchTab(`tab-${id}`, {
      regionId: `region-${id}`, kind: 'agent', phase: 'attached', workspaceId, sessionId: id
    }))].map(tab => [tab.id, tab]))
    store.setState({ tabs, sessions: [session, ...unrelated], layouts: { [workspaceId]: createWorkspaceLayout('fixture-group', Object.keys(tabs)) } })
    store.getState().setViewMode(sessionId, 'activity')
    vi.advanceTimersByTime(400)
    expect(Object.keys((await savedWorkbench()).tabs)).toHaveLength(count + 1)
    expect(saved().state).not.toHaveProperty('restoredWorkbench')
    expect(saved().state.viewModes).toEqual({ [sessionId]: 'activity' })
    const before = backing.get(storageName)
    projection.mockClear()
    spatialCommit.mockClear()
    spatialRead.mockClear()
    const stringify = vi.spyOn(JSON, 'stringify')
    const options = store.persist.getOptions()
    const prepare = vi.spyOn(options, 'partialize')
    const enqueue = vi.spyOn(options.storage!, 'setItem')
    const read = vi.mocked(localStorage.getItem)
    read.mockClear()
    writes.length = 0
    for (let index = 0; index < 200; index += 1) status(index + 2)
    expect(store.getState().sessions[0]?.status.observedAt).toBe(201)
    expect(store.getState().sessions.slice(1)).toEqual(unrelated)
    expect(prepare).not.toHaveBeenCalled()
    expect(enqueue).not.toHaveBeenCalled()
    // Other callers keep their ordinary persistence path and still reuse the projection.
    for (let index = 0; index < 200; index += 1) store.setState({ startupProgress: { step: 'runtime' } })
    expect(projection).not.toHaveBeenCalled()
    expect(spatialCommit).not.toHaveBeenCalled()
    expect(spatialRead).not.toHaveBeenCalled()
    expect(stringify.mock.calls.filter(([value]) => value && typeof value === 'object' && 'version' in value && 'state' in value)).toEqual([])
    expect(writes).toEqual([])
    expect(read).not.toHaveBeenCalled()
    expect(backing.get(storageName)).toBe(before)
  })

  it('keeps ordered observations across a membership read and saves the effect of a canonical Timeline read', async () => {
    await initialize()
    const name = { agentSessionId: sessionId, hostId: 'local', providerId: 'codex' as const, executorId: session.executorId,
      workspacePath: session.workspacePath, label: 'Newly observed', state: 'active' as const }
    const warning = { scope: 'observation' as const, hostId: 'local', step: RUNTIME_BINDING_SAVE_STEP,
      code: 'BINDING_NOT_CONFIRMED', message: 'Binding update failed', recovery: 'Retry the original binding' }
    const names = vi.spyOn(api.sessions, 'nameMetadata').mockResolvedValueOnce({ sessionNameMetadata: [name] })
    const bindings = vi.spyOn(api.sessions, 'syncRuntimeBindings').mockResolvedValueOnce([warning])
    const beforeTimeline = { agentSessionId: sessionId, revision: 1, items: [] }
    store.setState({ timelines: { [sessionId]: beforeTimeline } })
    vi.advanceTimersByTime(400)
    const options = store.persist.getOptions()
    const prepare = vi.spyOn(options, 'partialize')
    const enqueue = vi.spyOn(options.storage!, 'setItem')
    let resolveSnapshot!: (value: RuntimeSnapshot) => void
    const snapshot = vi.mocked(api.sessions.snapshot)
    snapshot.mockClear()
    snapshot.mockReturnValueOnce(new Promise<RuntimeSnapshot>(resolve => { resolveSnapshot = resolve }))
    receiveRuntimeEvent({ type: 'core', hostId: 'local', event: {
      type: 'agent-status', agentSessionId: 'awaiting-membership', state: 'working',
      evidence: { source: 'native-hook', observedAt: 2, run: { runId: 'awaiting-membership-run' } }
    } })
    expect(snapshot).toHaveBeenCalledOnce()
    status(3)
    status(2)
    expect(store.getState().sessions[0]?.status.observedAt).toBe(1)
    resolveSnapshot({ sessions: [session], recoveryCandidates: [] })
    await vi.waitFor(() => expect(store.getState().sessions[0]?.status.observedAt).toBe(3))
    await vi.waitFor(() => expect(store.getState().runtimeEndpointWarnings).toContainEqual(warning))
    expect(names).toHaveBeenCalledWith('local')
    expect(bindings).toHaveBeenCalledWith('local')
    expect(originalSessionNameMetadata(store.getState().sessionNameMetadata, name)).toEqual(name)
    expect(prepare).not.toHaveBeenCalled()
    expect(enqueue).not.toHaveBeenCalled()

    const operationId = 'delivered-before-timeline-gap'
    const queued = { operationId, text: 'Original prompt', status: 'queued' as const, runId }
    store.setState({ agentSteerQueues: { [sessionId]: [queued] } })
    vi.advanceTimersByTime(400)
    expect(saved().state.agentSteerQueues?.[sessionId]).toEqual([queued])
    writes.length = 0
    const item = { id: `prompt:${operationId}`, agentSessionId: sessionId, kind: 'user_message' as const,
      status: 'complete' as const, source: 'user' as const, title: 'Prompt', content: queued.text, createdAt: 2, updatedAt: 2 }
    const canonical = { agentSessionId: sessionId, revision: 3, items: [item] }
    const read = vi.spyOn(api.sessions, 'timeline').mockResolvedValue(canonical)
    const submit = vi.spyOn(api.sessions, 'submitPrompt')
    receiveRuntimeEvent({ type: 'core', hostId: 'local', event: {
      type: 'agent-timeline', agentSessionId: sessionId, revision: 3,
      sourceHostId: session.hostId, stream: { epoch: 'local-epoch', sequence: 3, revision: 3, origin: 'beginning', gaps: [] },
      position: { id: item.id, firstSequence: 3, sequence: 3, revision: 'a'.repeat(64) },
      mutation: { type: 'append', agentSessionId: sessionId, item },
      evidence: { source: 'user', observedAt: 4, run: { runId } }
    } })
    await vi.waitFor(() => expect(store.getState().timelines[sessionId]?.revision).toBe(3))
    expect(read).toHaveBeenCalledWith(session.control)
    expect(submit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(400)
    expect(saved().state.agentSteerQueues?.[sessionId]).toBeUndefined()
    expect(writes).toHaveLength(1)
  })

  it.each([false, true])('keeps ordered observations visible after binding rejection and saves only a changed read receipt (eviction: %s)', async evict => {
    await initialize()
    const { ACTIVITY_RETENTION_LIMIT } = await import('../src/renderer/src/store.js')
    const receipts = { e0: 'read', e1: 'read' }
    store.setState({
      notificationEvents: Array.from({ length: evict ? ACTIVITY_RETENTION_LIMIT : 2 }, (_, i) =>
        ({ id: `e${i}`, message: `Earlier notice ${i}`, context: null, firstObservedAt: i })),
      noticeReadReceipts: { 'global:events': receipts }
    })
    vi.advanceTimersByTime(400)
    expect(saved().state.noticeReadReceipts?.['global:events']).toEqual(receipts)
    writes.length = 0
    const options = store.persist.getOptions()
    const prepare = vi.spyOn(options, 'partialize')
    const enqueue = vi.spyOn(options.storage!, 'setItem')
    const binding = vi.spyOn(api.sessions, 'syncRuntimeBindings').mockRejectedValueOnce(new Error('Runtime binding unavailable'))
    receiveRuntimeEvent({ type: 'core', hostId: 'local', event: {
      type: 'agent-status', agentSessionId: 'another-agent', state: 'working',
      evidence: { source: 'native-hook', observedAt: 2, run: { runId: 'another-run' } }
    } })
    await vi.waitFor(() => expect(store.getState().error).toContain('Runtime binding unavailable'))
    expect(binding).toHaveBeenCalledWith('local')
    const current = store.getState()
    expect(current.notificationEvents.at(-1)?.message).toContain('Runtime binding unavailable')
    expect(current.sessions[0]?.control).toEqual(session.control)
    const retained = evict ? { e1: 'read' } : receipts
    expect(current.noticeReadReceipts['global:events']).toEqual(retained)
    expect(prepare).toHaveBeenCalledTimes(evict ? 1 : 0)
    expect(enqueue).toHaveBeenCalledTimes(evict ? 1 : 0)
    vi.advanceTimersByTime(400)
    expect(writes).toHaveLength(evict ? 1 : 0)
    expect(saved().state.noticeReadReceipts?.['global:events']).toEqual(retained)
  })

  it('keeps ordered observations visible on a failed name read while a subscriber saves a real draft', async () => {
    await initialize()
    vi.advanceTimersByTime(400)
    writes.length = 0
    const prior = store.getState()
    vi.spyOn(api.sessions, 'nameMetadata').mockRejectedValueOnce(new Error('Private name read failed'))
    const bindings = vi.spyOn(api.sessions, 'syncRuntimeBindings').mockResolvedValueOnce([])
    const off = store.subscribe((state, previous) => {
      if (state.sessionNameMetadataWarning !== previous.sessionNameMetadataWarning && state.sessionNameMetadataWarning)
        state.setAgentComposerDraft(sessionId, 'Draft during name observation')
    })
    try {
      receiveRuntimeEvent({ type: 'core', hostId: 'local', event: {
        type: 'agent-status', agentSessionId: 'another-agent', state: 'working',
        evidence: { source: 'native-hook', observedAt: 2, run: { runId: 'another-run' } }
      } })
      await vi.waitFor(() => expect(bindings).toHaveBeenCalledWith('local'))
      expect(store.getState().sessionNameMetadataWarning?.message).toContain('Private name read failed')
      expect(store.getState().sessionNameMetadata).toBe(prior.sessionNameMetadata)
      expect(store.getState().sessions[0]?.control).toEqual(session.control)
      vi.advanceTimersByTime(400)
      expect(writes).toHaveLength(1)
      expect(saved().state.agentComposerDrafts?.[sessionId]).toBe('Draft during name observation')
    } finally { off() }
  })

  it('persists explicit Session modes through the existing writer and real rehydrate without changing Runtime or diff ownership', async () => {
    await initialize()
    const tab = agentTab(), readerId = 'persistence-reader'
    store.setState({ tabs: { [tab.id]: tab }, layouts: { [workspaceId]: createWorkspaceLayout('mode-group', [tab.id]) },
      viewModes: {}, editorRegionModes: { 'file-region': 'diff' } })
    vi.advanceTimersByTime(400)
    expect(store.getState().viewModes).toEqual({})
    store.getState().setViewMode(sessionId, 'activity')
    store.getState().setViewMode(readerId, 'terminal')
    vi.advanceTimersByTime(400)
    await savedWorkbench()
    const original = store.getState(), modes = { [sessionId]: 'activity', [readerId]: 'terminal' }
    expect(saved().state.viewModes).toEqual(modes)
    expect(saved().state).not.toHaveProperty('sessions')
    expect(saved().state).not.toHaveProperty('editorRegionModes')
    store.setState({ viewModes: {} })
    await store.persist.rehydrate()
    expect(store.getState().viewModes).toEqual(modes)
    expect(store.getState().sessions).toBe(original.sessions)
    expect(store.getState().sessions[0]?.control).toBe(original.sessions[0]?.control)
    expect(store.getState().tabs).toBe(original.tabs)
    expect(store.getState().layouts).toBe(original.layouts)
    expect(store.getState().agentFocus).toEqual(original.agentFocus)
    expect(store.getState().editorRegionModes).toBe(original.editorRegionModes)
    store.setState({ startupProgress: { step: 'runtime' } })
    vi.advanceTimersByTime(400)
    expect(saved().state.viewModes).toEqual(modes)
  })

  it('saves a real draft and a matching input receipt by the first deadline while Agent events continue', async () => {
    await initialize()
    const operationId = 'pending-prompt'
    const queued = { operationId, text: 'Earlier prompt', status: 'queued' as const, runId, directInputControl: session.control,
      directInputBinding: { expectedRun: { runId }, admissionIntent: { kind: 'manual-actor' as const } } }
    store.setState({ agentSteerQueues: { [sessionId]: [queued] } })
    vi.advanceTimersByTime(400)
    writes.length = 0
    const start = Date.now()
    const options = store.persist.getOptions()
    const prepare = vi.spyOn(options, 'partialize')
    const enqueue = vi.spyOn(options.storage!, 'setItem')
    // The synchronous Store listener uses the same authored action as the composer.
    const off = store.subscribe((state, previous) => {
      if (state.sessions !== previous.sessions && state.sessions[0]?.status.observedAt === 2)
        state.setAgentComposerDraft(sessionId, 'New unsent draft')
    })
    try { status(2) } finally { off() }
    expect(prepare).toHaveBeenCalledTimes(1)
    const receipt = promptCarrierWaiting(sessionId, runId, operationId)
    const event: RuntimeEvent = { type: 'core', hostId: session.hostId, event: { type: 'agent-input', receipt } }
    for (let index = 0; index < 20; index += 1) {
      if (index === 1 || index === 5) receiveRuntimeEvent(event)
      vi.advanceTimersByTime(100)
      status(index + 3)
    }
    expect(store.getState().sessions[0]?.status.observedAt).toBe(22)
    expect(writes.map(({ at }) => at - start)).toEqual([400])
    expect(saved().state.agentComposerDrafts).toEqual({ [sessionId]: 'New unsent draft' })
    expect(saved().state.agentSteerQueues?.[sessionId]?.[0]?.inputReceipt).toEqual(receipt)
    expect(prepare).toHaveBeenCalledTimes(2)
    expect(enqueue).toHaveBeenCalledTimes(2)
    store.setState({ agentSteerQueues: {}, agentComposerDrafts: {} })
    await store.persist.rehydrate()
    expect(store.getState().agentComposerDrafts[sessionId]).toBe('New unsent draft')
    expect(store.getState().agentSteerQueues[sessionId]?.[0]?.inputReceipt).toEqual(receipt)
  })

  for (const count of [1, 100]) it(`saves composer edits without reading unrelated documents (count: ${count})`, async ({ task }) => {
    await initialize()
    let reads = 0
    const documents: ReturnType<typeof store.getState>['documents'] = {}
    const path = _hygiene_fixturePath('private/persistence/draft.txt'), key = `${workspaceId}\0${path}`
    for (let index = 0; index < count; index++) {
      const file = index ? `${path}.${index}` : path
      const document = { path: file, content: 'Retained text', revision: 'original' }
      Object.defineProperty(documents, `${workspaceId}\0${file}`, { enumerable: true, get() { reads++; return document } })
    }
    store.setState({ documents, dirtyDocuments: {} })
    vi.advanceTimersByTime(400)
    expect(saved().state.documents).toEqual({})
    writes.length = reads = 0
    store.getState().setAgentComposerDraft(sessionId, 'First')
    vi.advanceTimersByTime(300)
    store.getState().setAgentComposerDraft(sessionId, 'Second')
    store.setState({ agentComposerNotes: { [sessionId]: 'Retained note' } })
    const draftReads = reads
    expect(draftReads).toBe(0)
    vi.advanceTimersByTime(100)
    expect(writes).toHaveLength(1)
    expect(saved().state.agentComposerDrafts).toEqual({ [sessionId]: 'Second' })
    expect(saved().state.agentComposerNotes).toEqual({ [sessionId]: 'Retained note' })

    // A simultaneous non-draft edit must still reach the original document projection.
    reads = 0
    store.setState({ agentComposerDrafts: { [sessionId]: 'Third' }, dirtyDocuments: { [key]: true } })
    const relatedReads = reads
    expect(relatedReads).toBeGreaterThanOrEqual(count)
    vi.advanceTimersByTime(400)
    expect(saved().state.documents).toEqual({ [key]: documents[key] })
    store.setState({ agentComposerDrafts: {}, documents: {}, dirtyDocuments: {} })
    await store.persist.rehydrate()
    expect(store.getState().agentComposerDrafts).toEqual({ [sessionId]: 'Third' })
    expect(store.getState().documents[key]).toEqual(documents[key])
    Object.assign(task.meta, { benchmark: { [`draft-${count}`]: { documents: count, draftReads, relatedReads } } })
  })

  it('persists actual dirty document edits and stops saving the buffer when it becomes clean', async () => {
    await initialize()
    const path = _hygiene_fixturePath("private/persistence/edit.txt"), key = `${workspaceId}\0${path}`
    const tab = createWorkbenchTab('file-tab', { regionId: 'file-region', kind: 'file', workspaceId, path })
    store.setState({ tabs: { [tab.id]: tab }, layouts: { [workspaceId]: createWorkspaceLayout('file-group', [tab.id]) },
      documents: { [key]: { path, content: 'Clean content', revision: 'base-revision' } }, dirtyDocuments: {} })
    vi.advanceTimersByTime(400)
    expect(saved().state.documents).toEqual({})
    store.getState().updateDocument(tab.id, 'First unsaved content')
    vi.advanceTimersByTime(400)
    expect(saved().state.documents).toEqual({ [key]: { path, content: 'First unsaved content', revision: 'base-revision' } })
    expect(saved().state.dirtyDocuments).toEqual({ [key]: true })
    store.getState().updateDocument(tab.id, 'Newest unsaved content')
    vi.advanceTimersByTime(400)
    expect(saved().state.documents?.[key]?.content).toBe('Newest unsaved content')
    store.setState({ dirtyDocuments: { [key]: false } })
    vi.advanceTimersByTime(400)
    expect(saved().state.documents).toEqual({})
    expect(saved().state.dirtyDocuments).toEqual({})
  })

  it('preserves Browser URL/title and layout edits while transient Browser snapshots keep arriving', async () => {
    await initialize()
    const browser: BrowserSnapshot = {
      id: 'private-browser', mode: 'normal', navigationId: 'private-navigation', profileId: 'private-profile',
      url: 'https://example.test/first', title: 'First page', loading: false, canGoBack: false, canGoForward: false,
      viewport: 'desktop', error: null, driving: false, appLinkPrompt: null
    }
    const tab = createWorkbenchTab('browser-tab', { ...browser, regionId: 'browser-region', kind: 'browser', workspaceId, browserId: browser.id })
    store.setState({ tabs: { [tab.id]: tab }, layouts: { [workspaceId]: createWorkspaceLayout('browser-group', [tab.id]) } })
    vi.advanceTimersByTime(400)
    writes.length = 0
    const start = Date.now()
    const next = { ...browser, url: 'https://example.test/next', title: 'Next page' }
    store.getState().applyBrowserEvent({ type: 'updated', browser: next })
    store.setState({ toolsOpen: false })
    for (let index = 0; index < 20; index += 1) {
      vi.advanceTimersByTime(100)
      store.getState().applyBrowserEvent({ type: 'updated', browser: { ...next, loading: index % 2 === 0,
        driving: true, appLinkPrompt: { requestId: 'private-question', url: 'generic-app://private-fixture', scheme: 'generic-app' },
        presentationRevision: index, appLinkNotice: { requestId: 'private-question', message: 'A transient app link result' } } })
    }
    expect(writes.map(({ at }) => at - start)).toEqual([400])
    expect(saved().state.toolsOpen).toBe(false)
    expect((await savedWorkbench()).tabs[tab.id]?.regions['browser-region']).toEqual({
      regionId: 'browser-region', kind: 'browser', workspaceId, browserId: browser.id, profileId: browser.profileId,
      url: next.url, title: next.title, viewport: 'desktop'
    })
    expect(store.getState().tabs[tab.id]?.regions['browser-region']).toMatchObject({ loading: false, driving: true })
  })

  it('keeps the original workface through an observed Run exit and saves an explicit retirement', async () => {
    await initialize()
    const tab = agentTab()
    store.setState({ tabs: { [tab.id]: tab }, layouts: { [workspaceId]: createWorkspaceLayout('agent-group', [tab.id]) } })
    vi.advanceTimersByTime(400)
    expect(Object.keys((await savedWorkbench()).tabs)).toEqual([tab.id])
    store.getState().applyEvent({ type: 'core', hostId: 'local', event: {
      type: 'process-state', agentSessionId: sessionId, run: { runId }, state: 'exited', pid: null,
      evidence: { source: 'run-process', observedAt: 2, run: { runId } }
    } })
    expect(store.getState().sessions[0]?.processState).toBe('exited')
    expect((await savedWorkbench()).tabs[tab.id]?.regions[`${tab.id}-region`]).toMatchObject({ sessionId })
    store.getState().applyEvent({ type: 'core', hostId: 'local', event: {
      type: 'run-removed', agentSessionId: sessionId, run: { runId }, evidence: { source: 'user', observedAt: 3, run: { runId } }
    } })
    expect(store.getState().sessions).toEqual([])
    expect(store.getState().tabs).toEqual({})
    expect((await savedWorkbench()).tabs).toEqual({})
  })

  it('never queues startup defaults and explicitly saves the restored shell after opening the fence', async () => {
    const tab = agentTab('restored-agent-tab')
    const seed = { version: 1, state: { agentComposerDrafts: { [sessionId]: 'Saved user draft' },
      restoredWorkbench: { tabs: { [tab.id]: tab }, layouts: { [workspaceId]: createWorkspaceLayout('restored-group', [tab.id]) } } } }
    backing.set(storageName, JSON.stringify(seed))
    store.setState({ error: 'Transient startup notice' })
    vi.advanceTimersByTime(400)
    expect(writes).toEqual([])
    expect(backing.get(storageName)).toBe(JSON.stringify(seed))
    await initialize()
    vi.advanceTimersByTime(400)
    expect(writes).toHaveLength(1)
    expect(saved().state.agentComposerDrafts).toEqual({ [sessionId]: 'Saved user draft' })
    expect(Object.keys((await savedWorkbench()).tabs)).toEqual([tab.id])
  })

  it('keeps the fence closed after failed hydration and preserves the unread durable record', async () => {
    backing.set(storageName, '{unreadable durable record')
    await initialize()
    store.getState().setAgentComposerDraft(sessionId, 'Still usable in memory')
    vi.advanceTimersByTime(800)
    expect(store.getState().workbenchSaveWarning).toContain('Saved workbench could not be read and adopted')
    expect(store.getState().workbenchSaveWarningOwner).toBe('local-storage')
    expect(store.getState().agentComposerDrafts[sessionId]).toBe('Still usable in memory')
    expect(writes).toEqual([])
    expect(backing.get(storageName)).toBe('{unreadable durable record')
    const { prepareRendererUpdate } = await import('../src/renderer/src/store.js')
    await expect(prepareRendererUpdate('quit')).rejects.toThrow('original storage is unreadable')
    expect(backing.get(storageName)).toBe('{unreadable durable record')
  })

  it('public clearStorage allows the same projected state to be saved again', async () => {
    await initialize()
    store.getState().setAgentComposerDraft(sessionId, 'User draft survives an intentional fresh save')
    vi.advanceTimersByTime(400)
    expect(saved().state.agentComposerDrafts?.[sessionId]).toBe('User draft survives an intentional fresh save')
    store.persist.clearStorage()
    expect(backing.has(storageName)).toBe(false)
    store.setState({ startupProgress: { step: 'runtime' } })
    vi.advanceTimersByTime(400)
    expect(saved().state.agentComposerDrafts?.[sessionId]).toBe('User draft survives an intentional fresh save')
  })

  it('public rehydrate rereads a new durable record after the writer has settled', async () => {
    await initialize()
    vi.advanceTimersByTime(400)
    const durable = saved()
    durable.state.agentComposerDrafts = { [sessionId]: 'Externally restored draft' }
    backing.set(storageName, JSON.stringify(durable))
    await store.persist.rehydrate()
    expect(store.getState().agentComposerDrafts).toEqual({ [sessionId]: 'Externally restored draft' })
    store.setState({ startupProgress: { step: 'runtime' } })
    vi.advanceTimersByTime(400)
    expect(saved().state.agentComposerDrafts).toEqual({ [sessionId]: 'Externally restored draft' })
  })

  it('admits the visible restored shell after a non-hydration startup failure', async () => {
    const tab = agentTab('offline-agent-tab')
    backing.set(storageName, JSON.stringify({ version: 1, state: {
      agentComposerDrafts: { [sessionId]: 'Offline saved draft' }, restoredWorkbench: {
        tabs: { [tab.id]: tab }, layouts: { [workspaceId]: createWorkspaceLayout('offline-group', [tab.id]) }
      }
    } }))
    vi.spyOn(api.config, 'get').mockRejectedValue(new Error('Private config endpoint unavailable'))
    await initialize()
    expect(store.getState().error).toContain('Private config endpoint unavailable')
    expect(Object.keys(store.getState().tabs)).toEqual([tab.id])
    store.getState().setAgentComposerDraft(sessionId, 'Intentional draft edit while offline')
    vi.advanceTimersByTime(400)
    expect(saved().state.agentComposerDrafts).toEqual({ [sessionId]: 'Intentional draft edit while offline' })
    // Spatial observation survives the Runtime startup failure and imports the
    // original workface into its Core owner; local preferences stop duplicating it.
    expect(saved().state).not.toHaveProperty('restoredWorkbench')
    expect(Object.keys((await savedWorkbench()).tabs)).toEqual([tab.id])
  })
})
