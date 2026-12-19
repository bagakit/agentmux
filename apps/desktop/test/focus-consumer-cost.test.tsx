// @vitest-environment happy-dom
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, useLayoutEffect, useRef } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { AgentMuxMemoryAgentSessionStore } from '@agentmux/core'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { displayLabel } from '@agentmux/core/spatial-graph'
import { AgentMuxClientEventPublisher } from '../../../packages/core/src/client-event-publisher'
import type { TopicCategory } from '@agentmux/core/control'
import type { AgentTimelineItem, AppConfig, ScratchTopicSnapshot, SessionSnapshot } from '../src/shared/contracts'
import { directoryIdentity, homeZoneId, type SpaceZoneBindings } from '../src/shared/space-addresses'
import { createClientUiRoot } from './helpers/client-ui-render'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import { acknowledgedNameProjection } from '../src/renderer/src/lib/name-authority'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { defaultAgent, moteTopic, moteTopics, neighborAgent, scratchWorkspace } from './fixtures/mote-workface'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { FocusPlacementCard } from '../src/renderer/src/components/FocusPlacementCard'
import { FocusPlacementScope, useFocusContextPlacements } from '../src/renderer/src/lib/use-focus-context-placements'
import { agentContextForSession, type FocusContext } from '../src/renderer/src/lib/focus-context'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { chooseFocusFilter, focusFilterOptions, openFocusFilters } from './fixtures/focus-filter-menu'
import { focusProjectKey } from '../src/renderer/src/lib/focus-project-lanes'
import { useFocusCollectionLanes } from '../src/renderer/src/lib/use-focus-collection-lanes'
import { patchSessionTimelines } from '../src/renderer/src/lib/session-timeline-patch'
import * as focusProjects from '../src/renderer/src/lib/focus-project-lanes'
import * as focusOrigin from '../src/renderer/src/lib/focus-lane-origin'
import { executionFocusPresentation, mainFocusPresentation } from '../src/renderer/src/lib/focus-tab-projection'
import * as presentations from '../src/renderer/src/lib/session-presentation'
import { resolveWorkbenchOccurrenceSelection, workbenchSelectionCatalog } from '../src/renderer/src/lib/desktop-focus-navigation'
import { formatSpaceAddress } from '@agentmux/core/sharing'

const observed = vi.hoisted(() => {
  const counts = { renders: 0, derive: 0, index: 0, project: 0, zones: 0, spaces: 0, bindings: 0, categories: 0, bindingEntries: 0, cachedIndexEntries: 0, indexLookups: 0, menuCategories: 0, categoryFindCalls: 0, categoryComparisons: 0, visitRows: 0, timelineItems: 0 }
  const arrays = new WeakMap<object, Map<string, object>>(), objects = new WeakMap<object, Map<string, object>>()
  function counted<T extends object>(value: T, name: string): T {
    const cache = arrays.get(value) ?? new Map(); arrays.set(value, cache)
    if (cache.has(name)) return cache.get(name) as T
    const proxy = new Proxy(value, { get(target, key, receiver) {
      if (typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key)) counts[name as keyof typeof counts]++
      if (name === 'menuCategories' && key === 'find') return (predicate: (...args: unknown[]) => unknown, thisArg?: unknown) => {
        counts.categoryFindCalls++
        return Array.prototype.find.call(receiver, (entry, index, array) => { counts.categoryComparisons++; return predicate.call(thisArg, entry, index, array) })
      }
      return Reflect.get(target, key, receiver)
    } }); cache.set(name, proxy); return proxy
  }
  function inputs<T extends object>(value: T, category = false): T {
    const name = category ? 'content' : 'catalog', cache = objects.get(value) ?? new Map(); objects.set(value, cache)
    if (cache.has(name)) return cache.get(name) as T
    const proxy = new Proxy(value, { get(target, key, receiver) {
      const result = Reflect.get(target, key, receiver)
      if (category && key === 'bindings' && result && typeof result === 'object') {
        const saved = arrays.get(result) ?? new Map(); arrays.set(result, saved)
        if (!saved.has('record')) saved.set('record', new Proxy(result, { ownKeys(target) { const keys = Reflect.ownKeys(target); counts.bindingEntries += keys.length; return keys } }))
        return saved.get('record')
      }
      return ['zones', 'spaces', 'bindings', 'categories'].includes(String(key)) && Array.isArray(result) ? counted(result, String(key)) : result
    } }); cache.set(name, proxy); return proxy
  }
  function indexMaps<T extends object>(value: T) {
    return new Proxy(value, { get(target, key, receiver) {
      const map: unknown = Reflect.get(target, key, receiver)
      if (!(map instanceof Map)) return map
      const cache = objects.get(map) ?? new Map(); objects.set(map, cache)
      if (!cache.has('index-map')) cache.set('index-map', new Proxy(map, { get(target, key) {
        const method = Reflect.get(target, key, target)
        if (['get', 'has'].includes(String(key))) return (...args: unknown[]) => { counts.indexLookups++; return method.apply(target, args) }
        if (['entries', 'values', 'keys'].includes(String(key)) || key === Symbol.iterator) return (...args: unknown[]) => {
          const original = method.apply(target, args)
          return { next() { const next = original.next(); if (!next.done) counts.cachedIndexEntries++; return next }, [Symbol.iterator]() { return this } }
        }
        if (key === 'forEach') return (callback: (value: unknown, key: unknown, map: Map<unknown, unknown>) => void, thisArg?: unknown) => target.forEach((value, key) => { counts.cachedIndexEntries++; callback.call(thisArg, value, key, target) })
        return typeof method === 'function' ? method.bind(target) : method
      } }))
      return cache.get('index-map')
    } })
  }
  return { counts, counted, inputs, indexMaps, reset() { for (const key of Object.keys(counts)) counts[key as keyof typeof counts] = 0 }, snapshot() { return { ...counts } } }
})

// Transparent, identity-stable observation of the actual production exports.
// The originals compute every result; no lane, menu or semantic result is mocked.
vi.mock('../src/renderer/src/lib/focus-collection-lanes', async importOriginal => {
  const original = await importOriginal<typeof import('../src/renderer/src/lib/focus-collection-lanes')>()
  return {
    ...original,
    deriveFocusCollectionLanes(...[lanes, catalog, content]: Parameters<typeof original.deriveFocusCollectionLanes>) {
      observed.counts.derive++
      return original.deriveFocusCollectionLanes(lanes, observed.inputs(catalog), observed.inputs(content, true))
    },
    createFocusCollectionIndex(...[catalog, content]: Parameters<typeof original.createFocusCollectionIndex>) {
      observed.counts.index++
      return observed.indexMaps(original.createFocusCollectionIndex(observed.inputs(catalog), observed.inputs(content, true)))
    },
    projectFocusCollectionLanes(...args: Parameters<typeof original.projectFocusCollectionLanes>) {
      observed.counts.project++
      return original.projectFocusCollectionLanes(...args)
    }
  }
})
vi.mock('../src/renderer/src/components/RecentFocusTimeline', () => ({ RecentFocusTimeline: () => null }))
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))

const initial = useAppStore.getState(), selected = vi.fn()
let root: Root, host: HTMLDivElement, topics: ScratchTopicSnapshot[], categories: TopicCategory[], config: AppConfig
const reads = () => observed.counts.zones + observed.counts.spaces + observed.counts.bindings + observed.counts.categories + observed.counts.bindingEntries + observed.counts.cachedIndexEntries
const card = (id: string) => host.querySelector<HTMLButtonElement>(`button.focus-context[data-session-id="${id}"]`)
const lane = (id: string) => card(id)!.closest<HTMLElement>('.focus-project-lanes__row')!
const topicTag = (button: HTMLButtonElement | null) => button?.closest('[data-focus-card-key]')?.querySelector('[data-focus-zone-tags] [data-focus-topic-id]')
const source = (topic: ScratchTopicSnapshot) => { const spaceId = directoryIdentity('local', topic.identityDirectoryPath ?? topic.directoryPath); return { spaceId, zoneId: homeZoneId(spaceId) } }
function seed(noise: number) {
  const category = (id: string): TopicCategory => { const directoryPath = fixturePath(`cost-category-${id}`); return { categoryId: id, hostId: 'local', directoryPath, title: `Category ${id}`, revision: 'original', spaceId: directoryIdentity('local', directoryPath) } }
  categories = [...Array.from({ length: noise }, (_, index) => category(`noise-${index}`)), category('alpha'), category('beta')]
  topics = [...Array.from({ length: noise }, (_, index) => ({ ...moteTopic(`launcher:cost-noise-${index}`, `Independent Topic ${index}`, false), kind: 'topic' as const })),
    ...['alpha', 'beta'].map(id => ({ ...moteTopic(`launcher:cost-${id}`, `${id} Topic`, false), kind: 'topic' as const }))]
  const bindings: SpaceZoneBindings = {}
  for (const [index, topic] of topics.entries()) { const original = source(topic), category = categories[index]!
    bindings[original.zoneId] = { ...original, workspaceId: scratchWorkspace.id, topicId: topic.id, directoryPath: topic.directoryPath, contentKind: 'topic', relations: { [category.spaceId]: true },
      resource: { kind: 'home', hostId: 'local', directoryPath: topic.directoryPath, branch: null } }
  }
  const sessions: SessionSnapshot[] = ['alpha', 'beta'].map(id => { const base = composerSession(id), topic = topics.find(topic => topic.id === `launcher:cost-${id}`)!, status = { state: 'working' as const, source: 'native-hook' as const, observedAt: Date.now() }
    return { ...base, label: `Task ${id}`, workspacePath: topic.directoryPath, status, semanticStatus: { ...status, stateEnteredAt: Date.now() - 1000 } }
  })
  sessions.push(composerSession('outside-board'), { ...composerSession('outside-terminal'), kind: 'terminal', providerId: null,
    control: { kind: 'terminal', hostId: 'local', runId: 'cost-original-terminal-run', run: { runId: 'cost-original-terminal-run' } } })
  const tab = { ...createWorkbenchTab('cost-original-tab', { kind: 'agent', phase: 'attached', regionId: 'cost-original-region', workspaceId: scratchWorkspace.id, sessionId: 'alpha' }), topicId: topics.at(-2)!.id, space: source(topics.at(-2)!) }
  config = { ...composerConfig, workspaces: [scratchWorkspace, composerConfig.workspaces[0]!], focus: { topicPresentation: 'cards', recentActivityHours: 48 } }
  useAppStore.setState({ ...initial, loading: false, config, sessions, topicCategories: observed.counted(categories, 'menuCategories'), spaceZoneBindings: bindings,
    scratchTopicSnapshots: { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 1, topics, error: null, reading: false } },
    tabs: { [tab.id]: tab }, layouts: { [scratchWorkspace.id]: createWorkspaceLayout('cost-original-group', [tab.id]), [composerConfig.workspaces[0]!.id]: createWorkspaceLayout('cost-project-group', []) },
    mainSurface: 'agents', focusView: 'list', activeWorkspaceId: composerConfig.workspaces[0]!.id, timelines: {}, agentNames: { alpha: 'Task alpha', beta: 'Task beta' },
    agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } }, agentComposerDrafts: { alpha: 'Original unsent draft' } }, true)
}
async function render(visible = true) { await act(async () => root.render(<GlobalFocusSurface visible={visible} currentReference={null} workspaceOpen={false} onSelectContext={selected} />)) }
async function until(predicate: () => boolean) { for (let count = 0; count < 100 && !predicate(); count++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }); expect(predicate()).toBe(true) }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('__agentmuxFocusCostRender', () => observed.counts.renders++)
  observed.reset(); selected.mockClear(); seed(0)
  vi.spyOn(api.workspaces, 'listBranches').mockImplementation(async id => ({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: config.workspaces.find(workspace => workspace.id === id)?.path ?? fixturePath('unknown') }))
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'repository', icon: null })
  vi.spyOn(api.scratch, 'listTopics').mockImplementation(async () => topics)
  vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  host = document.createElement('div'); document.body.append(host); root = createClientUiRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.getElementById('agentmux-window-overlay-host')?.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each([16, 1024])('does not reread %i Focus visits after unrelated Store updates and still consumes the original Timeline', async count => {
  const id = 'original-history-subject', now = Date.now(), original = useAppStore.getState()
  const project = { id: 'original-history-project', name: 'Original history project' }
  const history = observed.counted(Array.from({ length: count }, (_, index) => ({ sessionId: id, focusedAt: now - 72 * 3_600_000 - index,
    identity: { kind: 'agent' as const, hostId: index === 0 ? 'remote' : 'local', providerId: 'codex', name: 'Original history subject',
      workspacePath: original.config!.workspaces[0]!.path, project } })), 'visitRows')
  useAppStore.setState({ agentFocus: { ...original.agentFocus, execution: { ...original.agentFocus.execution, history } } })
  const projection = vi.spyOn(focusProjects, 'deriveRetainedFocusProjects')
  await render()
  expect(card('alpha')).not.toBeNull()
  expect(observed.counts.visitRows).toBeGreaterThanOrEqual(count)
  observed.reset(); projection.mockClear()
  const sameDrafts = useAppStore.getState().agentComposerDrafts
  await act(async () => {
    for (let index = 0; index < 4; index++) useAppStore.setState({ environmentWarning: `Independent diagnostic ${index}` })
    useAppStore.setState(state => ({ timelines: { ...state.timelines,
      unrelated: { agentSessionId: 'unrelated', sourceHostId: 'local', revision: 1, items: [] } } }))
  })
  expect(observed.counts.visitRows).toBe(0)
  expect(projection).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts).toBe(sameDrafts)
  const items = observed.counted(Array.from({ length: 3 }, (_, index): AgentTimelineItem => ({
    id: `item-${index}`, agentSessionId: id, kind: 'assistant_message', source: 'native-hook', status: 'complete',
    title: 'Assistant response', content: 'Original message', createdAt: now - index, updatedAt: now
  })), 'timelineItems')
  const timeline = { agentSessionId: id, sourceHostId: 'local', revision: 1, items }
  await act(async () => useAppStore.setState(state => ({ timelines: { ...state.timelines, [id]: timeline } })))
  expect(projection.mock.calls.some(([, input]) => input?.timelines?.[id] === timeline)).toBe(true)
  expect(host.querySelector<HTMLElement>('[data-recent-project]')?.dataset.recentProject).toBe(focusProjectKey('local', project.id))
  expect(host.querySelector<HTMLElement>('[data-retained-project]')?.dataset.retainedProject).toBe(focusProjectKey('remote', project.id))
  expect(observed.counts.timelineItems).toBe(items.length)
})

it.each([16, 1024])('does not read any of %i distinct Focus Timeline keys for an unrelated Runtime update', async count => {
  const state = useAppStore.getState(), now = Date.now()
  const ids = Array.from({ length: count }, (_, index) => `retained-session-${index}`)
  const related = composerSession(ids.at(-1)!), unrelated = composerSession('outside-retained-visits')
  const history = ids.map((sessionId, index) => ({ sessionId, focusedAt: now - index - 1,
    identity: { kind: 'agent' as const, hostId: 'local', providerId: 'codex', name: sessionId, workspacePath: related.workspacePath,
      project: { id: 'retained-project', name: 'Retained visits' } } }))
  const timelines = Object.fromEntries([...ids, unrelated.id].map(id => [id, { agentSessionId: id, sourceHostId: 'local', revision: 0, items: [] }]))
  const reads = vi.fn(), projection = vi.spyOn(focusProjects, 'deriveRetainedFocusProjects')
  vi.stubGlobal('__agentmuxFocusTimelineRead', reads)
  useAppStore.setState({ sessions: [...state.sessions, related, unrelated], timelines,
    agentFocus: { ...state.agentFocus, execution: { ...state.agentFocus.execution, history } } })
  await render()
  expect(reads.mock.calls.map(([id]) => id)).toEqual(ids)
  reads.mockClear(); projection.mockClear()
  const owner = new AgentMuxMemoryAgentSessionStore()
  async function append(session: typeof related) {
    await owner.compareAndSwap(null, { kind: 'agent', agentSessionId: session.id, hostId: session.hostId, providerId: 'codex',
      executorId: 'codex', workspacePath: session.workspacePath, run: session.control.run, retiredRuns: [],
      hookBindingId: `binding-${session.id}`, hookToken: `test-token-${session.id}`, createdAt: now, updatedAt: now })
    const item: AgentTimelineItem = { id: `item-${session.id}`, agentSessionId: session.id, kind: 'assistant_message',
      source: 'native-hook', status: 'complete', title: 'Assistant response', createdAt: now, updatedAt: now, content: 'Original message' }
    const commit = await owner.applyTimelineMutation({ type: 'append', agentSessionId: session.id, item })
    const publisher = new AgentMuxClientEventPublisher()
    try {
      publisher.onEvent(event => { if (event.type === 'agent-timeline') useAppStore.getState().applyEvent({ type: 'core', hostId: session.hostId, event }) })
      publisher.publishTimeline(commit, { source: 'native-hook', observedAt: now, run: session.control.run }, session.hostId)
    } finally { publisher.dispose() }
  }
  await act(async () => append(unrelated))
  expect(useAppStore.getState().timelines[unrelated.id]?.revision).toBe(1)
  expect(reads).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentComposerDrafts).toBe(state.agentComposerDrafts)

  await act(async () => append(related))
  const saved = useAppStore.getState().timelines[related.id]
  expect(saved).toMatchObject({ agentSessionId: related.id, sourceHostId: related.hostId, revision: 1 })
  expect(reads.mock.calls.map(([id]) => id)).toEqual([related.id])
  expect(projection.mock.calls.some(([, input]) => input?.timelines?.[related.id] === saved)).toBe(true)
})

it.each([16, 1024])('keeps %i retained visits stable when activity swaps two execution projects', async count => {
  const state = useAppStore.getState(), now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const history = observed.counted(Array.from({ length: count }, (_, index) => ({ sessionId: `saved-${index}`, focusedAt: now - 48 * 3_600_000 - index,
    identity: { kind: 'agent' as const, hostId: 'local', providerId: 'codex', workspacePath: state.sessions[0]!.workspacePath,
      name: 'Saved agent', project: { id: 'past', name: 'Past project' } } })), 'visitRows')
  const reads = vi.fn(), projection = vi.spyOn(focusProjects, 'deriveRetainedFocusProjects')
  const lanes = vi.spyOn(focusProjects, 'deriveFocusProjectLanes')
  const members = vi.spyOn(focusProjects, 'focusProjectMembers')
  vi.stubGlobal('__agentmuxFocusTimelineRead', reads)
  const sessions = (activeAt: number) => state.sessions.filter(session => session.id === 'alpha' || session.id === 'outside-board')
    .map(session => {
      const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: now }
      return { ...session, status, semanticStatus: { ...status, stateEnteredAt: session.id === 'alpha' ? now - 100 : activeAt } }
    })
  useAppStore.setState({ sessions: sessions(now - 200), agentFocus: { ...state.agentFocus, execution: { ...state.agentFocus.execution, history } } })
  await render()
  const order = () => lanes.mock.results.map(result => result.value as focusProjects.FocusProjectLane[]).filter(rows => rows.length === 2).at(-1)!
  const before = order()
  expect(new Set(before.map(row => row.projectId)).size).toBe(2)
  expect(before[0]!.contextRefs[0]!.id).toBe('alpha')
  expect(reads.mock.calls.length).toBeGreaterThanOrEqual(count)
  expect(host.querySelector('[data-recent-project]')).not.toBeNull()
  reads.mockClear(); projection.mockClear(); observed.reset()
  clock.mockReturnValue(now + 1)
  await act(async () => useAppStore.setState({ sessions: sessions(now) }))
  expect(order().map(row => row.projectId)).toEqual(before.map(row => row.projectId).reverse())
  expect(host.querySelector('[data-recent-project]')).toBeNull()
  expect(host.querySelector<HTMLElement>('[data-retained-project]')?.dataset.retainedProject).toBe(focusProjectKey('local', 'past'))
  expect({ reads: reads.mock.calls.length, projections: projection.mock.calls.length, visits: observed.counts.visitRows })
    .toEqual({ reads: 0, projections: 0, visits: 0 })
  const latest = members.mock.results.at(-1)!.value as ReturnType<typeof focusProjects.focusProjectMembers>
  expect(latest.size).toBe(2)
  const checks = vi.spyOn(latest, 'has')
  members.mockClear(); observed.reset()
  await openFocusFilters(host)
  expect(observed.counts.renders).toBeGreaterThan(0)
  expect(members).not.toHaveBeenCalled()
  expect(checks).not.toHaveBeenCalled()
})

it('enables saved history as the clock catches up with each restored visit', async () => {
  const state = useAppStore.getState(), now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const history = observed.counted([10, 20].map(offset => ({ sessionId: 'saved', focusedAt: now + offset,
    identity: { kind: 'agent' as const, hostId: 'local', providerId: 'codex', workspacePath: state.sessions[0]!.workspacePath,
      name: 'Saved agent', project: { id: 'saved', name: 'Saved project' } } })), 'visitRows')
  const reads = vi.fn(), projection = vi.spyOn(focusProjects, 'deriveRetainedFocusProjects')
  vi.stubGlobal('__agentmuxFocusTimelineRead', reads)
  useAppStore.setState({ agentFocus: { ...state.agentFocus, execution: { ...state.agentFocus.execution, history } } })
  await render()
  const row = () => host.querySelector<HTMLButtonElement>('button[data-retained-project], button[data-recent-project]')!
  expect(row().disabled).toBe(true)
  expect(row().dataset.retainedProject).toBe(focusProjectKey('local', 'saved'))
  expect(reads.mock.calls).toEqual([['saved']])
  reads.mockClear(); projection.mockClear(); observed.reset()
  for (const offset of [10, 20]) {
    clock.mockReturnValue(now + offset - 1)
    await render()
    expect(projection).not.toHaveBeenCalled()
    clock.mockReturnValue(now + offset)
    await render()
    expect(row().disabled).toBe(false)
    expect(row().dataset.recentProject).toBe(focusProjectKey('local', 'saved'))
    expect(row().querySelector('time')?.dateTime).toBe(new Date(now + offset).toISOString())
    expect(projection).toHaveBeenCalledTimes(1)
    projection.mockClear()
  }
  expect(reads).not.toHaveBeenCalled()
  expect(observed.counts.visitRows).toBe(0)
  expect(useAppStore.getState().agentComposerDrafts).toBe(state.agentComposerDrafts)
})

it.each([16, 1024])('skips a current Focus visit among %i retained visits until the original project leaves the board', async count => {
  const id = 'alpha', original = useAppStore.getState()
  const reads = vi.fn(), projection = vi.spyOn(focusProjects, 'deriveRetainedFocusProjects')
  vi.stubGlobal('__agentmuxFocusTimelineRead', reads)
  const lanes = vi.spyOn(focusProjects, 'deriveFocusProjectLanes')
  const timeline = { agentSessionId: id, sourceHostId: 'local', revision: 1, items: [] }
  useAppStore.setState({ timelines: { [id]: timeline } })
  await render()
  const current = lanes.mock.results.flatMap(result => result.value as focusProjects.FocusProjectLane[]).find(lane => lane.contextRefs.some(ref => ref.hostId === 'local' && ref.id === id))!
  const visit = { sessionId: id, focusedAt: 1, identity: { kind: 'agent' as const, hostId: 'local', providerId: 'codex',
    workspacePath: original.sessions.find(session => session.id === id)!.workspacePath, name: 'Task alpha', project: { id: current.projectId, name: current.name } } }
  const others = Array.from({ length: count }, (_, index) => ({ ...visit, sessionId: `past-${index}`,
    identity: { ...visit.identity, project: { id: 'past', name: 'Past project' } } }))
  const history = observed.counted([visit, ...others], 'visitRows')
  const updateHistory = (entries: typeof history) => act(async () => useAppStore.setState(state => ({
    agentFocus: { ...state.agentFocus, execution: { ...state.agentFocus.execution, history: entries } }
  })))
  const publish = (revision: number) => act(async () => useAppStore.setState(state => ({
    timelines: patchSessionTimelines(state.timelines, { [id]: { ...timeline, revision } })
  })))
  const retained = () => [...host.querySelectorAll<HTMLElement>('[data-retained-project]')].map(node => node.dataset.retainedProject)
  const key = focusProjectKey('local', current.projectId)
  reads.mockClear()
  await updateHistory(history)
  const initialKeys = reads.mock.calls.map(([id]) => id)
  expect(retained()).toContain(focusProjectKey('local', 'past'))
  expect(retained()).not.toContain(key)
  const activeCard = card(id)
  expect(activeCard).not.toBeNull()
  reads.mockClear(); projection.mockClear(); observed.reset()
  await publish(2)
  expect(useAppStore.getState().timelines[id]?.revision).toBe(2)
  expect({ reads: reads.mock.calls.length, projections: projection.mock.calls.length, visits: observed.counts.visitRows,
    renders: observed.counts.renders }).toEqual({ reads: 0, projections: 0, visits: 0, renders: 0 })
  expect(initialKeys).toEqual(others.map(entry => entry.sessionId))
  expect(card(id)).toBe(activeCard)

  const replacement = composerSession('replacement')
  await act(async () => useAppStore.setState({ sessions: original.sessions.map(session => session.id === id ? replacement : session) }))
  expect(card(replacement.id)).not.toBeNull()
  expect(retained()).toContain(key)
  expect(projection.mock.calls.at(-1)![1]?.timelines?.[id]?.revision).toBe(2)
  await act(async () => useAppStore.setState({ sessions: original.sessions }))
  expect(retained()).not.toContain(key)
  expect(projection.mock.calls.at(-1)![1]?.timelines?.[id]).toBeUndefined()

  await act(async () => useAppStore.setState({ sessions: original.sessions.filter(session => session.id !== id) }))
  expect(retained()).toContain(key)
  expect(projection.mock.calls.at(-1)![1]?.timelines?.[id]?.revision).toBe(2)
  reads.mockClear()
  await publish(3)
  expect(reads.mock.calls).toEqual([[id]])
  expect(projection.mock.calls.at(-1)![1]?.timelines?.[id]?.revision).toBe(3)
  await act(async () => useAppStore.setState({ sessions: original.sessions }))
  expect(retained()).not.toContain(key)
  reads.mockClear()
  await publish(4)
  expect(reads).not.toHaveBeenCalled()

  const previousProject = { ...visit, identity: { ...visit.identity, project: { id: 'elsewhere', name: 'Previous project' } } }
  const foreignHost = { ...visit, identity: { ...visit.identity, hostId: 'another-host' } }
  reads.mockClear()
  await updateHistory([visit, { ...visit, sessionId: 'other-member' }])
  expect(reads.mock.calls).toEqual([['other-member']])
  await updateHistory([visit, previousProject, foreignHost])
  expect(retained().sort()).toEqual([focusProjectKey('local', 'elsewhere'), focusProjectKey('another-host', current.projectId)].sort())
  reads.mockClear()
  await publish(5)
  expect(reads.mock.calls).toEqual([[id]])
  expect(projection.mock.calls.at(-1)![1]?.timelines?.[id]?.revision).toBe(5)
  await render(false)
  reads.mockClear(); projection.mockClear()
  await publish(6)
  expect(reads).not.toHaveBeenCalled()
  expect(projection).not.toHaveBeenCalled()
  await render()
  expect(projection.mock.calls.at(-1)![1]?.timelines?.[id]?.revision).toBe(6)
  expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
})

it('a cold Focus visit subscribes only when a saved project is readable and sees replacement and removal', async () => {
  const id = 'original-saved', state = useAppStore.getState()
  const agent = { kind: 'agent' as const, hostId: 'local', providerId: 'codex', workspacePath: state.sessions[0]!.workspacePath, name: 'Original saved' }
  const identity = { ...agent, project: { id: 'saved', name: 'Saved' } }
  const history = observed.counted([{ sessionId: id, identity, focusedAt: 1 },
    { sessionId: 'without-project', identity: agent, focusedAt: 1 },
    { sessionId: 'without-host', identity: { ...identity, hostId: '' }, focusedAt: 1 }], 'visitRows')
  const reads = vi.fn(), projection = vi.spyOn(focusProjects, 'deriveRetainedFocusProjects')
  vi.stubGlobal('__agentmuxFocusTimelineRead', reads)
  useAppStore.setState({ agentFocus: { ...state.agentFocus, execution: { ...state.agentFocus.execution, history } } })
  await render(false)
  const timeline = { agentSessionId: id, sourceHostId: 'local', revision: 1, items: [] }
  await act(async () => useAppStore.setState({ timelines: { [id]: timeline } }))
  expect(reads).not.toHaveBeenCalled()
  expect(observed.counts.visitRows).toBe(0)
  await render()
  expect(observed.counts.visitRows).toBeGreaterThanOrEqual(history.length)
  expect(reads.mock.calls).toEqual([[id]])
  expect(projection.mock.calls.at(-1)![1]?.timelines?.[id]).toBe(timeline)
  const next = { ...timeline, revision: 2 }
  await act(async () => useAppStore.setState({ timelines: { [id]: next } }))
  expect(projection.mock.calls.at(-1)![1]?.timelines?.[id]).toBe(next)
  await act(async () => useAppStore.setState(state => ({ timelines: patchSessionTimelines(state.timelines, { [id]: null }) })))
  expect(projection.mock.calls.at(-1)![1]?.timelines).toEqual({})
})

it('picks up a changed hidden visit without waking for the same Session on another Host', async () => {
  const id = 'original-saved', state = useAppStore.getState()
  const visit = (hostId: string) => ({ sessionId: id, focusedAt: 1, identity: { kind: 'agent' as const, hostId, providerId: 'codex',
    workspacePath: state.sessions[0]!.workspacePath, name: 'Saved agent', project: { id: 'saved', name: 'Saved' } } })
  const update = (hostId: string) => useAppStore.setState({ agentFocus: { ...state.agentFocus,
    execution: { ...state.agentFocus.execution, history: [visit(hostId)] } } })
  const publish = (revision: number, sourceHostId?: string) => act(async () => useAppStore.setState(state => ({
    timelines: patchSessionTimelines(state.timelines, { [id]: { agentSessionId: id, revision, items: [], ...(sourceHostId ? { sourceHostId } : {}) } })
  })))
  const projection = vi.spyOn(focusProjects, 'deriveRetainedFocusProjects')
  const snapshot = () => projection.mock.calls.at(-1)![1]?.timelines?.[id]
  update('local')
  await render()
  await publish(1, 'local')
  expect(snapshot()?.revision).toBe(1)
  await render(false)
  observed.reset()
  await act(async () => update('remote'))
  await publish(2, 'local')
  expect(observed.counts.renders).toBe(0)
  await render()
  expect(host.querySelector<HTMLElement>('[data-retained-project]')?.dataset.retainedProject).toBe(focusProjectKey('remote', 'saved'))
  expect(snapshot()).toBeUndefined()
  observed.reset()
  await publish(3, 'local')
  expect(observed.counts.renders).toBe(0)
  await publish(4, 'remote')
  expect(snapshot()?.revision).toBe(4)
  await publish(5, 'local')
  expect(snapshot()).toBeUndefined()
  await publish(6)
  expect(snapshot()?.revision).toBe(6)
})

it.for([0, 1000])('keeps the retained Focus selection idle until its workspace needs recovery (%i extra sources)', async (noise, { task }) => {
  seed(noise)
  const id = 'outside-board'
  useAppStore.getState().focusExecutionSession(id, undefined, { navigate: false })
  const original = useAppStore.getState()
  expect(original.agentFocus.execution.sessionId).toBe(id)
  const recovery = executionFocusPresentation(original.agentFocus.execution, original.tabs, workbenchSelectionCatalog(original), () => {})
  expect(recovery.issue).toBeTruthy()
  expect(recovery.references).toHaveLength(0)
  const lookup = vi.spyOn(presentations, 'uniqueSessionPresentation')
  const action = () => host.querySelector<HTMLButtonElement>('[data-focus-open-placeless]')
  const open = () => act(async () => root.render(<GlobalFocusSurface workspaceOpen presentation={recovery} />))
  await open()
  expect(action()?.textContent).toBe('Open original terminal')
  expect(lookup.mock.calls.some(([, key]) => key === id)).toBe(true)
  await render()
  expect(host.querySelector('.global-session-workspace')).toBeNull()
  expect(card(id)).toBeTruthy()
  const session = original.sessions.find(row => row.id === id)!
  observed.reset(); lookup.mockClear()
  for (let update = 1; update <= 3; update++) {
    await act(async () => useAppStore.setState(state => ({ sessions: presentations.replaceSessionPresentation(
      state.sessions, state.sessions.find(row => row.id === id)!, { ...session, latestOutputBytes: update }) })))
  }
  expect(useAppStore.getState().sessions.find(row => row.id === id)?.latestOutputBytes).toBe(3)
  const cost = { renders: observed.counts.renders, reads: lookup.mock.calls.filter(([, key]) => key === id).length }
  Object.assign(task.meta, { benchmark: { [`sources-${noise}`]: { extraSources: noise, ...cost } } })
  expect(cost).toEqual({ renders: 0, reads: 0 })

  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(row => row.id === id ? { ...row, runUnobserved: true } : row) })))
  await open()
  expect(host.querySelector('.focus-unplaced-agent__state')?.textContent).toBe('Run state unknown')
  expect(action()?.textContent).toBe('Open original conversation')
  const current = useAppStore.getState()
  await act(async () => useAppStore.setState({ sessions: [session, ...current.sessions] }))
  expect(action()).toBeNull()
  expect(host.querySelector('.focus-location-recovery')).not.toBeNull()
  await act(async () => useAppStore.setState({ sessions: current.sessions }))
  expect(action()?.textContent).toBe('Open original conversation')
  await act(async () => action()!.click())
  const placed = useAppStore.getState()
  const regions = Object.values(placed.tabs).flatMap(tab => Object.values(tab.regions))
  expect(regions.filter(region => region.kind === 'agent' && region.sessionId === id)).toHaveLength(1)
  expect(placed.sessions).toBe(current.sessions)
  expect(placed.agentComposerDrafts).toBe(original.agentComposerDrafts)
})

it.each(['host', 'map'])('keeps expanded recovery details and an in-flight refresh while hidden by the %s', async reason => {
  const id = 'alpha'
  useAppStore.getState().focusExecutionSession(id, undefined, { navigate: false })
  const original = useAppStore.getState()
  const recovery = executionFocusPresentation(original.agentFocus.execution, original.tabs, null, () => {})
  let finish!: () => void
  const refresh = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  useAppStore.setState({ refreshSpatialState: refresh })
  const draw = (hidden: boolean) => act(async () => root.render(<GlobalFocusSurface workspaceOpen presentation={recovery}
    visible={!hidden || reason !== 'host'} mapExpanded={hidden && reason === 'map'} />))
  const details = () => host.querySelector<HTMLDetailsElement>('.focus-unplaced-agent details')
  await draw(false)
  const expanded = details()!
  expect(expanded).toBeTruthy()
  expanded.open = true
  await act(async () => host.querySelector<HTMLButtonElement>('.focus-unplaced-agent button')!.click())
  expect(refresh).toHaveBeenCalledTimes(1)
  await draw(true)
  const session = original.sessions.find(row => row.id === id)!
  observed.reset()
  await act(async () => useAppStore.setState({ sessions: presentations.replaceSessionPresentation(original.sessions,
    session, { ...session, latestOutputBytes: session.latestOutputBytes + 1 }) }))
  expect(useAppStore.getState().sessions.find(row => row.id === id)?.latestOutputBytes).toBe(session.latestOutputBytes + 1)
  expect(observed.counts.renders).toBe(0)
  await act(async () => finish())
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(row => row.id === id ? { ...row, runUnobserved: true } : row) })))
  await draw(false)
  expect(host.querySelector('.focus-unplaced-agent [role="status"]')?.textContent).toBe('Work surface locations refreshed.')
  expect(details()).toBe(expanded)
  expect(expanded.open).toBe(true)
  expect(host.querySelector('.focus-unplaced-agent__state')?.textContent).toBe('Run state unknown')
  expect(useAppStore.getState().tabs).toBe(original.tabs)
})

it('keeps topology and the original read-only observation current without a Focus projection', async () => {
  useAppStore.getState().focusExecutionSession('alpha', undefined, { navigate: false })
  await act(async () => root.render(<GlobalFocusSurface workspaceOpen />))
  const topology = () => host.querySelector('[data-agent-topology] [data-region-id="cost-original-region"] .agent-topology-summary__agent')
  const observation = () => host.querySelector('.global-session-region[data-session-id="alpha"] .global-session-region__name')
  expect(topology()?.textContent).toBe('Task alpha')
  expect(observation()?.textContent).toContain('Task alpha')
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(row =>
    row.id === 'alpha' ? { ...row, label: 'Updated original' } : row) })))
  expect(topology()?.textContent).toBe('Updated original')
  expect(observation()?.textContent).toContain('Updated original')
})

it('only wakes the original Focus board for Browser names it actually displays', async () => {
  const original = useAppStore.getState()
  const agentTab = original.tabs['cost-original-tab']!
  if (!agentTab.space) throw new Error('Expected the original Agent Tab in its Topic Zone')
  const browser = await api.browser.create('cost-browser-region', 'https://example.test/', scratchWorkspace.id)
  const first = { ...browser, title: 'First survey page' }
  const browserTab = { ...createWorkbenchTab('cost-browser-tab', { ...first, kind: 'browser',
    regionId: browser.id, browserId: browser.id, workspaceId: scratchWorkspace.id }), space: agentTab.space }
  useAppStore.setState({ tabs: { [agentTab.id]: { ...agentTab, name: first.title }, [browserTab.id]: browserTab },
    layouts: { ...original.layouts, [scratchWorkspace.id]: createWorkspaceLayout('cost-original-group', [agentTab.id, browserTab.id]) } })
  await render()
  expect(card('alpha')).not.toBeNull()
  observed.reset()
  for (let index = 0; index < 3; index++) {
    await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...first,
      navigationId: `cost-navigation-${index}`, title: `Other page ${index}`, loading: index % 2 === 0 } }))
  }
  expect(useAppStore.getState().tabs[browserTab.id]?.regions[browser.id]).toMatchObject({ title: 'Other page 2' })
  expect(observed.counts.renders).toBe(0)

  const origins = vi.spyOn(focusOrigin, 'focusLaneOrigins')
  const zoneId = agentTab.space.zoneId
  await act(async () => useAppStore.setState({ surveyCollectedZones: { [zoneId]: true } }))
  expect(origins.mock.calls.at(-1)?.[2]).toContainEqual({ zoneId, name: 'Untitled exploration' })
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: first }))
  expect(origins.mock.calls.at(-1)?.[2]).toContainEqual({ zoneId, name: first.title })

  const state = useAppStore.getState()
  const catalog = workbenchSelectionCatalog(state)
  const choice = resolveWorkbenchOccurrenceSelection(state, catalog, {
    workspaceId: scratchWorkspace.id, groupId: 'cost-original-group', tabId: browserTab.id, regionId: browser.id
  }, 'navigation')
  const presentation = mainFocusPresentation(choice, state.tabs, catalog, () => {})
  expect(presentation.projection?.selection[0]?.tabId).toBe(browserTab.id)
  await act(async () => root.render(<GlobalFocusSurface presentation={presentation} workspaceOpen={false} />))
  expect(host.querySelector('.focus-toolbar__identity')?.getAttribute('aria-label')).toBe('Tab: First survey page')
  await act(async () => useAppStore.setState({ surveyCollectedZones: {} }))
  observed.reset()
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: { ...first, title: 'Selected page' } }))
  expect(host.querySelector('.focus-toolbar__identity')?.getAttribute('aria-label')).toBe('Tab: Selected page')
  expect(observed.counts.renders).toBe(0)
  expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
})

it.each([0, 100, 1000])('hidden original Global Focus avoids full aggregation during separate unrelated updates (%i extra sources)', async noise => {
  seed(noise); await render(); expect(card('alpha')).toBeTruthy(); expect(card('beta')).toBeTruthy()
  expect(reads()).toBeGreaterThan(0); expect(observed.counts.derive + observed.counts.index).toBeGreaterThan(0); expect(observed.counts.renders).toBeGreaterThan(0)
  console.log('FOCUS_COST ' + JSON.stringify({ phase: 'initial-index', noise, counts: observed.snapshot() }))
  const original = useAppStore.getState(), draft = original.agentComposerDrafts
  const readers = [vi.spyOn(api.sessions, 'historyPage'), vi.spyOn(api.sessions, 'timeline'), vi.spyOn(api.sessions, 'historySources'), vi.spyOn(api.conversation, 'readAgentConversation')]
  const readerCounts = readers.map(spy => spy.mock.calls.length)
  const controls = [vi.spyOn(api.sessions, 'stop'), vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'write')]
  await render(false)
  const updates = [
    () => useAppStore.setState(state => ({ tabs: { ...state.tabs, unrelated: createWorkbenchTab('unrelated', { kind: 'file', regionId: 'unrelated-file', workspaceId: composerConfig.workspaces[0]!.id, path: 'other.txt' }) } })),
    () => useAppStore.setState(state => ({ layouts: { ...state.layouts, [composerConfig.workspaces[0]!.id]: createWorkspaceLayout('unrelated-new-group', ['unrelated']) } })),
    () => {
      const directoryPath = fixturePath('new-independent-category'), category = { ...categories[0]!, categoryId: 'new-independent', title: 'Independent discovery', directoryPath, spaceId: directoryIdentity('local', directoryPath) }
      const topic = { ...moteTopic('launcher:cost-added-independent', 'New independent directory', false), kind: 'topic' as const }, original = source(topic)
      useAppStore.setState(state => ({ topicCategories: observed.counted([...state.topicCategories, category], 'menuCategories'),
        scratchTopicSnapshots: { ...state.scratchTopicSnapshots, [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 2, topics: [...topics, topic], error: null, reading: false } },
        spaceZoneBindings: { ...state.spaceZoneBindings, [original.zoneId]: { ...original, workspaceId: scratchWorkspace.id, topicId: topic.id, directoryPath: topic.directoryPath, contentKind: 'topic', relations: { [category.spaceId]: true }, resource: { kind: 'home', hostId: 'local', directoryPath: topic.directoryPath, branch: null } } } }))
    }
  ]
  for (const [index, update] of updates.entries()) { observed.reset(); await act(async () => update()); const counts = observed.snapshot(); console.log('FOCUS_COST ' + JSON.stringify({ phase: 'hidden', noise, update: index, counts })); expect(reads(), JSON.stringify(counts)).toBe(0) }
  expect(useAppStore.getState().sessions).toBe(original.sessions); expect(useAppStore.getState().agentComposerDrafts).toBe(draft)
  expect(useAppStore.getState().agentFocus).toBe(original.agentFocus); expect(useAppStore.getState().activeWorkspaceId).toBe(original.activeWorkspaceId)
  expect(useAppStore.getState().layouts[scratchWorkspace.id]).toBe(original.layouts[scratchWorkspace.id]); expect(selected).not.toHaveBeenCalled()
  expect(readers.map(spy => spy.mock.calls.length)).toEqual(readerCounts); expect(controls.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0])
  await render(); expect(card('alpha')).toBeTruthy(); expect(useAppStore.getState().tabs['cost-original-tab']).toBe(original.tabs['cost-original-tab'])
})

it.each([0, 100, 1000])('closed real Collection menus avoid per-heading full Category lookup (%i independent Categories)', async noise => {
  seed(noise); await render(); expect(lane('alpha')).not.toBe(lane('beta'))
  observed.reset()
  await act(async () => lane('alpha').querySelector<HTMLButtonElement>('.focus-project-lanes__axis')!.click())
  expect(lane('alpha').dataset.collapsed).toBe('true')
  const counts = observed.snapshot(); console.log('FOCUS_COST ' + JSON.stringify({ phase: 'closed-menus', noise, counts }))
  expect(counts.categoryComparisons).toBe(0)
})

it.each([0, 100, 1000])('visible original Focus ignores separate terminal and filtered-out Session output for aggregation (%i extra sources)', async noise => {
  seed(noise); await render()
  const project = categories.find(item => item.categoryId === 'alpha')!
  await chooseFocusFilter(host, 'project', focusProjectKey(project.hostId, project.spaceId))
  expect(card('alpha')).toBeTruthy(); expect(card('beta')).toBeNull(); expect(card('outside-board')).toBeNull()
  const original = card('alpha'), state = useAppStore.getState(), originalTab = state.tabs['cost-original-tab'], drafts = state.agentComposerDrafts
  const readers = [vi.spyOn(api.sessions, 'historyPage'), vi.spyOn(api.sessions, 'timeline'), vi.spyOn(api.sessions, 'historySources'), vi.spyOn(api.conversation, 'readAgentConversation')]
  const readerCounts = readers.map(spy => spy.mock.calls.length)
  const controls = [vi.spyOn(api.sessions, 'stop'), vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'write')]
  for (const id of ['outside-terminal', 'outside-board']) for (let update = 0; update < 2; update++) {
    observed.reset()
    await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id === id ? { ...session, latestOutputBytes: session.latestOutputBytes + 1 } : session) })))
    const counts = observed.snapshot(); console.log('FOCUS_COST ' + JSON.stringify({ phase: 'visible-unrelated', noise, id, update, counts }))
    expect(reads(), JSON.stringify(counts)).toBe(0); expect(card('alpha')).toBe(original)
  }
  for (const id of ['outside-terminal', 'outside-board']) expect(useAppStore.getState().sessions.find(session => session.id === id)!.latestOutputBytes).toBe(state.sessions.find(session => session.id === id)!.latestOutputBytes + 2)
  expect(useAppStore.getState().tabs['cost-original-tab']).toBe(originalTab); expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
  expect(readers.map(spy => spy.mock.calls.length)).toEqual(readerCounts); expect(controls.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0])
})

it.each([0, 100, 1000])('a real local filter inspection and a permission update reuse the warm directory index (%i extra sources)', async noise => {
  seed(noise); await render(); expect(reads()).toBeGreaterThan(0)
  const original = card('alpha'), before = useAppStore.getState()
  observed.reset(); await openFocusFilters(host)
  expect(observed.counts.renders).toBeGreaterThan(0); expect(observed.counts.project).toBe(0)
  expect(card('alpha')).toBe(original); expect(observed.counts.index).toBe(0); expect(reads()).toBe(0)
  // An actual lane change must still query the same warm index.
  observed.reset(); await requireOriginalPermission()
  expect(card('alpha')?.dataset.bucket).toBe('attention')
  const counts = observed.snapshot(); console.log('FOCUS_COST ' + JSON.stringify({ phase: 'warm-visible-render', noise, counts }))
  expect(counts.renders).toBeGreaterThan(0); expect(counts.project).toBeGreaterThan(0); expect(counts.index).toBe(0); expect(reads()).toBe(0)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

it.each([0, 100, 1000])('initial hidden Focus preserves inputs and consumes the latest related metadata on reveal (%i extra sources)', async noise => {
  seed(noise); const before = useAppStore.getState()
  observed.reset(); await render(false); expect(observed.counts.renders).toBeGreaterThan(0); expect(reads()).toBe(0)
  console.log('FOCUS_COST ' + JSON.stringify({ phase: 'initial-hidden', noise, counts: observed.snapshot() }))
  await act(async () => useAppStore.setState(state => ({ topicCategories: observed.counted(state.topicCategories.map(category => category.categoryId === 'alpha' ? { ...category, title: 'Latest original Category' } : category), 'menuCategories') })))
  const nextTopics = topics.map(topic => topic.id === 'launcher:cost-alpha' ? { ...topic, title: 'Latest original Topic' } : topic)
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 2, topics: nextTopics, error: null, reading: false } } }))
  expect(reads()).toBe(0); expect(useAppStore.getState().sessions).toBe(before.sessions); expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  observed.reset(); await render(); expect(reads()).toBeGreaterThan(0)
  console.log('FOCUS_COST ' + JSON.stringify({ phase: 'reveal', noise, counts: observed.snapshot() }))
  expect(lane('alpha').querySelector('.focus-project-lanes__axis')?.textContent).toContain('Latest original Category')
  expect(topicTag(card('alpha'))?.textContent).toBe('Latest original Topic')
})

it.each([0, 100, 1000])('visible Focus with no Topic Context never builds a Collection directory index (%i extra sources)', async noise => {
  seed(noise); useAppStore.setState(state => ({ sessions: state.sessions.filter(session => session.id.startsWith('outside-')) }))
  const original = useAppStore.getState().tabs['cost-original-tab']!
  const origins = vi.spyOn(focusOrigin, 'focusLaneOrigins')
  observed.reset(); await render(); expect(card('outside-board')).toBeTruthy(); expect(observed.counts.renders).toBeGreaterThan(0)
  expect(reads()).toBe(0); expect(observed.counts.index).toBe(0)
  expect(observed.counts.categoryFindCalls).toBe(0)
  // The cold shared navigation catalog still projects the complete Category directory.
  expect(observed.counts.menuCategories).toBeLessThanOrEqual(3 * categories.length)
  expect(workbenchSelectionCatalog(useAppStore.getState()).tabs.find(tab => tab.tabId === original.id)?.zoneId).toBe(original.space!.zoneId)
  console.log('FOCUS_COST ' + JSON.stringify({ phase: 'no-topic', noise, counts: observed.snapshot() }))

  origins.mockClear(); observed.reset()
  await act(async () => useAppStore.setState({ surveyCollectedZones: { [original.space!.zoneId]: true } }))
  expect(origins).toHaveBeenCalled()
  expect(origins.mock.calls.at(-1)?.[2]).toContainEqual({ zoneId: original.space!.zoneId, name: 'Agent' })
  expect(observed.counts.menuCategories).toBe(0)
  expect(card('outside-board')).toBeTruthy()

  const { space, ...legacyTab } = original
  await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs, [original.id]: legacyTab } })))
  expect(workbenchSelectionCatalog(useAppStore.getState()).tabs.find(tab => tab.tabId === original.id)?.zoneId).toBe(space!.zoneId)
})

it('actual related Agent state, Topic title, Topic membership and Category membership each reach the original consumer', async () => {
  seed(100); await render(); const originalControl = useAppStore.getState().sessions.find(session => session.id === 'alpha')!.control, initialTab = useAppStore.getState().tabs['cost-original-tab'], drafts = useAppStore.getState().agentComposerDrafts
  await requireOriginalPermission('cost-original-permission')
  expect(card('alpha')?.dataset.bucket).toBe('attention'); expect(useAppStore.getState().sessions.find(session => session.id === 'alpha')!.control).toBe(originalControl)
  const original = card('alpha')
  topics = topics.map(topic => topic.id === 'launcher:cost-alpha' ? { ...topic, title: 'Updated original Topic' } : topic)
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 2, topics, error: null, reading: false } } }))
  expect(topicTag(card('alpha'))?.textContent).toBe('Updated original Topic')
  expect(card('alpha')).toBe(original)
  const gamma = { ...moteTopic('launcher:cost-gamma', 'Gamma Topic', false), kind: 'topic' as const }, gammaSource = source(gamma), base = composerSession('gamma'), alphaCategory = categories.at(-2)!
  topics = [...topics, gamma]
  await act(async () => useAppStore.setState(state => ({ sessions: [...state.sessions, { ...base, workspacePath: gamma.directoryPath }],
    scratchTopicSnapshots: { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 3, topics, error: null, reading: false } },
    spaceZoneBindings: { ...state.spaceZoneBindings, [gammaSource.zoneId]: { ...gammaSource, workspaceId: scratchWorkspace.id, topicId: gamma.id, directoryPath: gamma.directoryPath, contentKind: 'topic', relations: { [alphaCategory.spaceId]: true }, resource: { kind: 'home', hostId: 'local', directoryPath: gamma.directoryPath, branch: null } } } })))
  expect(card('gamma')).toBeTruthy(); expect(lane('gamma')).toBe(lane('alpha'))
  expect(lane('alpha').querySelector('.focus-project-lanes__collection-count')?.textContent).toBe('2 Topics · 2 Agents')
  const alphaSource = source(topics.find(topic => topic.id === 'launcher:cost-alpha')!), betaCategory = categories.at(-1)!
  observed.reset()
  await act(async () => useAppStore.setState(state => ({ spaceZoneBindings: { ...state.spaceZoneBindings, [alphaSource.zoneId]: { ...state.spaceZoneBindings[alphaSource.zoneId]!, relations: { [betaCategory.spaceId]: true } } } })))
  expect(lane('alpha')).toBe(lane('beta')); expect(lane('gamma')).not.toBe(lane('alpha')); expect(reads()).toBeGreaterThan(0)
  console.log('FOCUS_COST ' + JSON.stringify({ phase: 'related-membership', noise: 100, counts: observed.snapshot() }))
  expect(useAppStore.getState().tabs['cost-original-tab']).toBe(initialTab); expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
})

it.each([8, 128])('does not reread %i committed Collection members on an unrelated render', async count => {
  const state = useAppStore.getState(), catalog = workbenchSelectionCatalog(state)
  const content = { bindings: state.spaceZoneBindings, categories }
  const context = agentContextForSession(state.sessions[0]!, undefined, undefined, scratchWorkspace, topics[0]!.id)
  const lanes = focusProjects.deriveFocusProjectLanes([context], config, undefined, undefined, Date.now(), state.scratchTopicSnapshots)
  let reads = 0
  lanes[0]!.contextRefs = Array.from({ length: count }, (_, i) => ({ hostId: 'local', get id() { reads++; return i ? 'member-' + i : context.id } }))
  function Board({ revision }: { revision: number }) {
    const rows = useRef<HTMLDivElement>(null), pointer = useRef({})
    const groups = useFocusCollectionLanes(lanes, catalog, content, rows, pointer, true)
    return <div ref={rows}>{revision}/{groups[0]!.name}/{groups[0]!.contextRefs.length}</div>
  }
  await act(async () => root.render(<Board revision={1} />))
  expect(host.textContent).toBe(`1/Category alpha/${count}`)
  expect(reads).toBeGreaterThanOrEqual(count)
  reads = 0
  await act(async () => root.render(<Board revision={2} />))
  expect(host.textContent).toBe(`2/Category alpha/${count}`)
  expect(reads).toBe(0)
})

it('held reparenting preserves the actual Agent editor, draft, selection and focus until release', async () => {
  seed(100); await render(); const original = card('alpha')!, originalLane = lane('alpha'), drafts = useAppStore.getState().agentComposerDrafts
  await act(async () => { original.focus(); original.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 30, clientY: 30 })) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
  const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === 'Rename Agent')!; expect(rename).toBeTruthy()
  await act(async () => rename.click()); await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
  const input = host.querySelector<HTMLInputElement>('.focus-context--renaming input')!; expect(input).toBeTruthy()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Original pending name'); input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); input.setSelectionRange(2, 10) })
  const alphaSource = source(topics.find(topic => topic.id === 'launcher:cost-alpha')!)
  await act(async () => useAppStore.setState(state => ({ spaceZoneBindings: { ...state.spaceZoneBindings, [alphaSource.zoneId]: { ...state.spaceZoneBindings[alphaSource.zoneId]!, relations: { [categories.at(-1)!.spaceId]: true } } } })))
  expect(originalLane.contains(input)).toBe(true); expect(host.querySelector('.focus-context--renaming input')).toBe(input)
  expect(input.value).toBe('Original pending name'); expect([input.selectionStart, input.selectionEnd]).toEqual([2, 10]); expect(document.activeElement).toBe(input)
  expect(originalLane.querySelector('[role="status"]')?.textContent).toBe('Update pending')
  // The new Agent has no held placement, even in the same Topic as the editor.
  const joined = { ...composerSession('joined'), workspacePath: topics.at(-2)!.directoryPath }
  await act(async () => useAppStore.setState(state => ({ sessions: [...state.sessions, joined] })))
  expect(lane('joined')).toBe(lane('beta'))
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.filter(session => session.id !== joined.id) })))
  expect(card('joined')).toBeNull()
  expect(originalLane.contains(input)).toBe(true); expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 10])
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  const later = document.createElement('input'); document.body.append(later)
  await act(async () => { later.focus(); document.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Tab' })) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(lane('alpha')).toBe(lane('beta')); expect(useAppStore.getState().agentComposerDrafts).toBe(drafts); later.remove()
})

function originalAgent() {
  const session = useAppStore.getState().sessions.find(session => session.id === 'alpha')
  if (session?.kind !== 'agent') throw new Error('Expected the original alpha Agent')
  return session
}

async function requireOriginalPermission(id = 'exact-placement-permission') {
  const agent = originalAgent()
  const status = { state: 'waiting', source: 'native-hook', observedAt: Date.now() } as const
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => session === agent ? {
    ...agent, status, semanticStatus: { ...status, stateEnteredAt: status.observedAt },
    pendingInteraction: {
      id, kind: 'permission', agentSessionId: agent.id, title: 'Original permission request', toolName: 'edit',
      options: [{ id: 'once', kind: 'allow-once', label: 'Allow once' }, { id: 'deny', kind: 'reject-once', label: 'Deny' }],
      evidence: { source: status.source, observedAt: status.observedAt, run: agent.control.run }
    }
  } : session) })))
}

it.each([4, 32])('bucket placement observes the one held card beside %i unrelated cards in its lane', async count => {
  seed(0)
  useAppStore.setState(state => {
    const alpha = state.sessions.find(session => session.id === 'alpha')!
    const decoys = Array.from({ length: count }, (_, index) => {
      const id = `placement-decoy-${index}`
      return { ...composerSession(id), workspacePath: alpha.workspacePath, status: alpha.status }
    })
    return { sessions: [...state.sessions, ...decoys] }
  })
  await render()
  const original = card('alpha')!, slot = original.closest<HTMLElement>('[data-focus-card-key]')!
  const board = lane('alpha'), bucket = original.closest<HTMLElement>('.global-agents-group')!
  const decoys = [...board.querySelectorAll<HTMLElement>('[data-focus-card-key]')].filter(node => node !== slot)
  expect(decoys).toHaveLength(count)
  await act(async () => original.focus())

  const exact = vi.spyOn(document, 'getElementById')
  const wholeLane = vi.spyOn(Element.prototype, 'querySelectorAll')
  const local = vi.spyOn(Element.prototype, 'querySelector')
  const observe = vi.spyOn(MutationObserver.prototype, 'observe')
  const interactionSelector = /focus-context--renaming|is-menu-open/
  await requireOriginalPermission()
  expect(original.closest('.global-agents-group')).toBe(bucket)
  expect(document.activeElement).toBe(original)
  expect(original.dataset.bucket).toBe('attention')
  expect(board.querySelector('.focus-context-group__pending')).toBeTruthy()
  expect(wholeLane.mock.calls.filter(([selector]) => interactionSelector.test(selector))).toEqual([])
  const exactLookups = () => exact.mock.calls.filter(([id]) => id.startsWith('focus-card-')).map(([id]) => id)
  expect(exactLookups()).toEqual([slot.id])
  expect(observe.mock.calls.filter(([, options]) => options?.attributeFilter?.includes('class')).map(([target]) => target)).toContain(slot)
  expect(observe.mock.calls.filter(([, options]) => options?.attributeFilter?.includes('class')).map(([target]) => target))
    .not.toContain(bucket.closest('.focus-project-lanes__groups'))

  exact.mockClear(); wholeLane.mockClear(); local.mockClear()
  await act(async () => {
    for (const node of decoys) node.classList.add('test-unrelated-change')
    await new Promise(resolve => setTimeout(resolve, 20))
  })
  expect(exactLookups()).toEqual([])
  expect(wholeLane.mock.calls.filter(([selector]) => interactionSelector.test(selector))).toEqual([])
  expect(local.mock.calls.filter(([selector]) => interactionSelector.test(selector))).toEqual([])
  const elsewhere = document.createElement('button'); document.body.append(elsewhere)
  await act(async () => elsewhere.focus())
  await until(() => card('alpha')?.closest<HTMLElement>('.global-agents-group')?.dataset.bucket === 'attention')
  expect(board.querySelector('.focus-context-group__pending')).toBeNull()
  elsewhere.remove()
})

it('bucket placement keeps a real text selection until the original document releases it', async () => {
  seed(0); await render()
  const original = card('alpha')!, group = original.closest('.global-agents-group')
  const selection = document.getSelection()!, range = document.createRange()
  range.selectNodeContents(original)
  await act(async () => selection.addRange(range))
  expect(selection.isCollapsed).toBe(false)
  expect(document.activeElement).not.toBe(original)
  await requireOriginalPermission()
  expect(card('alpha')).toBe(original)
  expect(original.closest('.global-agents-group')).toBe(group)
  expect(selection.anchorNode).toBe(original)
  await act(async () => { selection.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
  await until(() => card('alpha')?.closest<HTMLElement>('.global-agents-group')?.dataset.bucket === 'attention')
})

it('bucket placement keeps an open menu on the original card until it closes', async () => {
  seed(0); await render()
  const original = card('alpha')!, group = original.closest('.global-agents-group')
  await act(async () => original.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 30, clientY: 30 })))
  await until(() => Boolean(document.querySelector('.focus-context-menu')))
  const menu = document.querySelector('.focus-context-menu')!
  await requireOriginalPermission()
  expect(card('alpha')).toBe(original)
  expect(original.closest('.global-agents-group')).toBe(group)
  expect(document.querySelector('.focus-context-menu')).toBe(menu)
  await act(async () => menu.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  await until(() => !document.querySelector('.focus-context-menu'))
  const elsewhere = document.createElement('button'); document.body.append(elsewhere)
  await act(async () => elsewhere.focus())
  await until(() => card('alpha')?.closest<HTMLElement>('.global-agents-group')?.dataset.bucket === 'attention')
  elsewhere.remove()
})

function Occurrence({ label, context, onLayout }: { label: string; context: FocusContext; onLayout?: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const { groups, scope } = useFocusContextPlacements([context], ref)
  useLayoutEffect(() => { onLayout?.() }, [onLayout])
  const bucket = groups.working.length ? 'working' : 'attention'
  return <FocusPlacementScope.Provider value={scope}><div ref={ref}>
    <div key={bucket} data-test-placement={bucket}>
      <FocusPlacementCard cardKey={JSON.stringify([context.hostId, context.id])}><button>{label}</button></FocusPlacementCard>
    </div>
  </div></FocusPlacementScope.Provider>
}

it('bucket placement scopes two mounted occurrences of the same original Context independently', async () => {
  const original = useAppStore.getState().sessions.find(session => session.id === 'alpha')!
  const base = agentContextForSession(original, undefined, undefined, undefined, null)
  const draw = async (bucket: FocusContext['bucket']) => {
    const context = { ...base, bucket }
    await act(async () => root.render(<><Occurrence label="First" context={context} /><Occurrence label="Second" context={context} /></>))
  }
  await draw('working')
  const [first, second] = [...host.querySelectorAll('button')]
  expect(first!.parentElement!.id).not.toBe(second!.parentElement!.id)
  await act(async () => first!.focus())
  await draw('attention')
  const [currentFirst, currentSecond] = [...host.querySelectorAll('button')]
  expect(currentFirst).toBe(first)
  expect(currentFirst!.closest<HTMLElement>('[data-test-placement]')?.dataset.testPlacement).toBe('working')
  expect(currentSecond!.closest<HTMLElement>('[data-test-placement]')?.dataset.testPlacement).toBe('attention')
  expect(document.getElementById(second!.parentElement!.id)).toBe(currentSecond!.parentElement)
})

it.each(['forward', 'backward'])('bucket placement holds every occurrence in a %s selection until released', async direction => {
  const session = useAppStore.getState().sessions.find(item => item.id === 'alpha')!
  const original = agentContextForSession(session, undefined, undefined, undefined, null)
  const draw = (bucket: FocusContext['bucket']) => act(async () => root.render(<>
    {['Before', 'First', 'Middle', 'Last', 'After'].map(label => <Occurrence key={label} label={label} context={{ ...original, bucket }} />)}
  </>))
  await draw('working')
  const buttons = () => [...host.querySelectorAll('button')]
  const [before, first, middle, last, after] = buttons()
  const a = first!.firstChild!, b = last!.firstChild!, inner = middle!.firstChild!
  const selection = document.getSelection()!
  const forced = vi.spyOn(selection, 'isCollapsed', 'get')
  try {
    const [start, end] = direction === 'forward' ? [a, b] as const : [b, a] as const
    selection.setBaseAndExtent(start, 1, end, 2)
    await draw('attention')
    const current = buttons()
    expect(current).toHaveLength(5)
    expect(current[0]).not.toBe(before)
    expect(current[1]).toBe(first)
    expect(current[2]).toBe(middle)
    expect(current[3]).toBe(last)
    expect(current[4]).not.toBe(after)
    expect(selection.anchorNode).toBe(start)
    expect(selection.focusNode).toBe(end)
    expect(selection.toString()).toContain('Middle')
    await act(async () => selection.setBaseAndExtent(inner, 1, inner, 2))
    expect(buttons()[1]).not.toBe(first)
    expect(buttons()[2]).toBe(middle)
    expect(buttons()[3]).not.toBe(last)
    await act(async () => direction === 'forward' ? selection.collapse(inner, 1) : selection.removeAllRanges())
    expect(buttons()[2]).not.toBe(middle)
    expect(host.querySelectorAll('[data-test-placement="attention"]')).toHaveLength(5)
    expect(forced).not.toHaveBeenCalled()
  } finally { selection.removeAllRanges() }
})

it('bucket placement sees focus released during commit before listeners attach', async () => {
  const session = useAppStore.getState().sessions.find(session => session.id === 'alpha')!
  const context = agentContextForSession(session, undefined, undefined, undefined, null)
  const outside = document.createElement('button')
  document.body.append(outside)
  try {
    await act(async () => root.render(<Occurrence label="Original" context={{ ...context, bucket: 'working' }} />))
    await act(async () => host.querySelector('button')!.focus())
    await act(async () => root.render(<Occurrence label="Original" context={{ ...context, bucket: 'attention' }} onLayout={() => outside.focus()} />))
    expect(document.activeElement).toBe(outside)
    expect(host.querySelector<HTMLElement>('[data-test-placement]')?.dataset.testPlacement).toBe('attention')
  } finally { outside.remove() }
})

const renameField = (id: string) => host.querySelector<HTMLInputElement>(`.focus-context--renaming[data-session-id="${id}"] input`)
async function openRename(original: HTMLButtonElement) {
  await act(async () => { original.focus(); original.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 30, clientY: 30 })) })
  await until(() => Boolean(document.querySelector('.focus-context-menu')))
  const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === 'Rename Agent')!; expect(rename).toBeTruthy()
  const id = original.dataset.sessionId!
  await act(async () => rename.click())
  await until(() => Boolean(renameField(id)))
  return renameField(id)!
}
async function typeRename(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.focus()
    input.setSelectionRange(2, 11)
  })
}
async function renameKey(input: HTMLInputElement, key: string, isComposing = false) {
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key, isComposing })) })
}
async function moveAlphaToBeta() {
  const { zoneId } = source(topics.at(-2)!)
  await act(async () => useAppStore.setState(state => ({
    spaceZoneBindings: { ...state.spaceZoneBindings, [zoneId]: { ...state.spaceZoneBindings[zoneId]!, relations: { [categories.at(-1)!.spaceId]: true } } }
  })))
}

it('keeps the pending rename through a hidden Focus and releases to the latest project', async () => {
  await render()
  const original = lane('alpha'), input = await openRename(card('alpha')!)
  await typeRename(input, 'Keep my hidden draft')
  await moveAlphaToBeta()
  expect(original.contains(input)).toBe(true)
  observed.reset()
  await render(false)
  expect(renameField('alpha')).toBe(input)
  expect(reads()).toBe(0)
  await render()
  expect(renameField('alpha')).toBe(input)
  expect(original.contains(input)).toBe(true)
  expect(input.value).toBe('Keep my hidden draft')
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 11])
  await renameKey(input, 'Escape')
  await act(async () => card('beta')!.focus())
  await until(() => lane('alpha') === lane('beta'))
})

it('keeps separate project matches when an edited unconfirmed lane resolves into two Topics', async () => {
  const confirmed = topics
  topics = topics.map(topic => ({ ...topic, readError: 'Directory unavailable' }))
  const directory = (revision: number) => ({ [scratchWorkspace.id]: {
    scope: scratchTopicsScope(scratchWorkspace), revision, topics, error: null, reading: false
  } })
  useAppStore.setState({ scratchTopicSnapshots: directory(2), tabs: {}, layouts: {} })
  await render()
  const original = lane('alpha')
  expect(lane('beta')).toBe(original)
  const input = await openRename(card('alpha')!)
  await typeRename(input, 'Still editing the original')
  topics = confirmed
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: directory(3) }))
  expect(original.contains(input)).toBe(true)
  const options = await focusFilterOptions(host, 'project')
  for (const category of categories) expect(options).toContainEqual({
    value: focusProjectKey(category.hostId, category.spaceId), text: `${category.title} · 1`
  })
  await chooseFocusFilter(host, 'project', focusProjectKey('local', categories[1]!.spaceId))
  expect(renameField('alpha')).toBe(input)
  expect(input.value).toBe('Still editing the original')
  expect(original.querySelector('.focus-context--renaming')?.textContent).toContain('Outside current filters')
  expect(lane('beta')).toBe(original)
  expect(original.querySelector('.focus-group-total__number')?.textContent).toBe('1')
  await renameKey(input, 'Escape')
  await until(() => !original.isConnected)
  expect(card('alpha')).toBeNull()
  expect(lane('beta').textContent).toContain('Category beta')
})

async function leaveWorking(kind: 'permission' | 'connection') {
  if (kind === 'permission') await requireOriginalPermission('original-bucket-permission')
  else {
    const agent = originalAgent()
    await act(async () => useAppStore.setState(current => ({ sessions: current.sessions.map(session => session === agent ? {
      ...agent, status: { state: 'disconnected', source: 'run-process', observedAt: Date.now(), detail: 'Original Run connection observation failed' }, runUnobserved: true
    } : session) })))
  }
}

it.each(['list', 'cards'] as const)('keeps only the active Mote rename after clearing the last search in %s', async focusTaskLayout => {
  topics = [...topics, ...moteTopics]
  useAppStore.setState(state => ({ focusTaskLayout, sessions: [...state.sessions, defaultAgent, neighborAgent],
    scratchTopicSnapshots: { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 2, topics, error: null, reading: false } },
    agentNames: { ...state.agentNames, [defaultAgent.id]: 'Coordination target', [neighborAgent.id]: 'Coordination neighbor' } }))
  await render()
  const search = host.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Coordination')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const group = host.querySelector('.focus-coordination-results')!
  expect(group.querySelectorAll('button.focus-context')).toHaveLength(2)
  const input = await openRename(card(defaultAgent.id)!)
  await typeRename(input, 'Unsent coordination name')
  const before = useAppStore.getState().agentFocus
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!.click())
  expect(search.value).toBe('')
  expect(renameField(defaultAgent.id)).toBe(input)
  expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(['Unsent coordination name', 2, 11])
  expect(group.querySelector('.focus-coordination-results__count')?.textContent).toBe('0')
  expect(group.textContent).toContain('Outside current filters')
  expect(card(neighborAgent.id)).toBeNull()
  expect(card('alpha')).toBeTruthy()
  expect(document.activeElement).toBe(search)
  const toggle = group.querySelector<HTMLButtonElement>('.focus-coordination-results__toggle')!
  await act(async () => toggle.click())
  expect(input.closest('[hidden]')).toBeTruthy()
  await act(async () => toggle.click())
  expect(renameField(defaultAgent.id)).toBe(input)
  expect(input.value).toBe('Unsent coordination name')
  await act(async () => input.focus())
  await renameKey(input, 'Escape')
  expect(host.querySelector('.focus-coordination-results')).toBeNull()
  expect(document.activeElement).toBe(search)
  expect(useAppStore.getState().agentFocus).toBe(before)
})

it.each(['automatic', 'manual'])('keeps the active rename visible when only an original location still matches (%s)', async selection => {
  vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), topics) })
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
  await initializeSpatialControlFixture(topics)
  await render()
  await chooseFocusFilter(host, 'state', 'working')
  const search = host.querySelector<HTMLInputElement>('[aria-label="Search contexts"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'amux://tab/cost-original-tab')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const segment = (id: string) => host.querySelector<HTMLButtonElement>(`[data-focus-search-segment="${id}"]`)!
  expect(segment('locations').textContent).toBe('Locations1')
  expect(segment('contexts').textContent).toBe('Contexts1')
  const input = await openRename(card('alpha')!)
  await typeRename(input, 'Original name draft')
  await leaveWorking('permission')
  expect(segment('contexts').textContent).toBe('Contexts0')
  expect(segment('contexts').getAttribute('aria-selected')).toBe('true')
  expect(input.closest('[hidden], [inert]')).toBeNull()
  expect([document.activeElement === input, input.value, input.selectionStart, input.selectionEnd]).toEqual([true, 'Original name draft', 2, 11])
  if (selection === 'manual') {
    await act(async () => segment('locations').click())
    expect(segment('locations').getAttribute('aria-selected')).toBe('true')
    await act(async () => segment('contexts').click())
    expect(renameField('alpha')).toBe(input)
  }
  await renameKey(input, 'Escape')
  expect(renameField('alpha')).toBeNull()
  expect(segment(selection === 'manual' ? 'contexts' : 'locations').getAttribute('aria-selected')).toBe('true')
})

it.each((['list', 'cards'] as const).flatMap(focusTaskLayout =>
  (['permission', 'connection'] as const).map(kind => ({ focusTaskLayout, kind }))))
('filtered rename keeps the same input and only counts matches in $focusTaskLayout on $kind', async ({ focusTaskLayout, kind }) => {
  seed(kind === 'permission' ? 0 : 100)
  useAppStore.setState({ focusTaskLayout })
  await render()
  await chooseFocusFilter(host, 'state', 'working')
  const { sessions, agentComposerDrafts } = useAppStore.getState()
  const original = originalAgent(), board = lane('alpha'), save = vi.spyOn(api.spatial, 'renameLabel')
  const input = await openRename(card('alpha')!)
  const draft = '保留正在编辑的 Agent 名称'
  await typeRename(input, draft)
  await leaveWorking(kind)
  const editor = board.querySelector<HTMLElement>('.focus-context--renaming')
  expect(renameField('alpha')).toBe(input)
  expect(board.contains(input)).toBe(true)
  expect(input.value).toBe(draft)
  expect([document.activeElement === input, input.selectionStart, input.selectionEnd]).toEqual([true, 2, 11])
  expect(editor?.dataset.bucket).toBe(kind === 'permission' ? 'attention' : 'idle')
  expect(editor?.textContent).toContain('Outside current filters')
  expect(editor?.textContent).toContain(kind === 'permission' ? 'Original permission request' : 'Original Run connection observation failed')
  expect(editor?.querySelector('[aria-label="Open Agent"]')).toBeTruthy()
  expect(board.querySelector('.focus-group-total__number')?.textContent).toBe('0')
  expect(board.querySelector('.focus-project-lanes__collection-count')?.textContent).toBe('0 Topics · 0 Agents')
  expect(board.querySelectorAll('.focus-group-count')).toHaveLength(0)
  expect(card('beta')?.dataset.bucket).toBe('working')
  expect(originalAgent().control).toBe(original.control)
  expect(useAppStore.getState().agentComposerDrafts).toBe(agentComposerDrafts)
  await renameKey(input, 'Enter', true)
  await renameKey(input, 'Escape', true)
  expect(save).not.toHaveBeenCalled()
  expect(renameField('alpha')).toBe(input)
  const options = await focusFilterOptions(host, 'state')
  expect(options.find(option => option.value === 'working')?.text).toBe('Working · 1')
  expect(options.find(option => option.value === 'attention')?.text).toBe(`Attention · ${kind === 'permission' ? 1 : 0}`)
  await act(async () => { input.focus(); useAppStore.setState({ sessions }) })
  expect(renameField('alpha')).toBe(input)
  expect(input.value).toBe(draft)
  expect(editor?.textContent).not.toContain('Outside current filters')
  expect(board.querySelector('.focus-group-total__number')?.textContent).toBe('1')
  expect(document.activeElement).toBe(input)
  await renameKey(input, 'Escape')
  expect(document.activeElement).toBe(card('alpha'))
  await leaveWorking(kind)
  expect(board.isConnected).toBe(false)
  expect(card('alpha')).toBeNull()
  expect(save).not.toHaveBeenCalled()
})

it.each([false, true])('filtered rename releases just the original occurrence after leaving Attention (pinned=%s)', async pinned => {
  const { sessions } = useAppStore.getState()
  if (pinned) useAppStore.setState({ pinnedItems: { 'focus:agents': [JSON.stringify(['host', 'local', 'alpha'])] } })
  await requireOriginalPermission()
  await render()
  await chooseFocusFilter(host, 'state', 'attention')
  const board = lane('alpha')
  const occurrence = pinned ? board.querySelector<HTMLButtonElement>('.focus-agent-pins button.focus-context')! : card('alpha')!
  const input = await openRename(occurrence)
  await typeRename(input, 'Keep this draft')
  await act(async () => useAppStore.setState({ sessions }))
  expect(renameField('alpha')).toBe(input)
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe('Keep this draft')
  expect(board.querySelectorAll('[data-focus-card-key]')).toHaveLength(1)
  expect(host.querySelector('.focus-project-lanes__empty')?.textContent).toContain('No contexts match')
  if (pinned) expect(board.querySelector('.focus-agent-pins .focus-context-group__count')?.textContent).toBe('0')
  await renameKey(input, 'Escape')
  expect(board.isConnected).toBe(false)
  expect(document.activeElement).toBe(host.querySelector('input[aria-label="Search contexts"]'))
  await requireOriginalPermission()
  expect(card('alpha')?.dataset.bucket).toBe('attention')
  expect(renameField('alpha')).toBeNull()
})

it.each([4, 32])('filtered rename keeps typing local beside %i other matching Agents', async count => {
  const original = originalAgent()
  const semanticStatus = original.semanticStatus
  if (!semanticStatus) throw new Error('Missing the original working state')
  const others = Array.from({ length: count }, (_, index) => ({ ...composerSession(`other-${index}`),
    workspacePath: original.workspacePath, status: original.status, semanticStatus }))
  useAppStore.setState(state => ({ sessions: [...state.sessions, ...others] }))
  await render()
  await chooseFocusFilter(host, 'state', 'working')
  const board = lane('alpha')
  expect(board.querySelector('.focus-group-total__number')?.textContent).toBe(String(count + 1))
  const input = await openRename(card('alpha')!)
  observed.reset()
  await requireOriginalPermission()
  expect(observed.counts.renders).toBeGreaterThan(0)
  expect(board.querySelector('.focus-group-total__number')?.textContent).toBe(String(count))
  expect(board.querySelector('.focus-group-count[data-bucket="working"] .focus-context-group__count')?.textContent).toBe(String(count))
  expect(board.querySelectorAll('button.focus-context')).toHaveLength(count)
  observed.reset()
  await typeRename(input, 'First local edit')
  await typeRename(input, 'Second local edit')
  expect(renameField('alpha')?.value).toBe('Second local edit')
  expect({ renders: observed.counts.renders, reads: reads() }).toEqual({ renders: 0, reads: 0 })
})

it.each(['permission', 'connection'] as const)('a relevant Agent bucket transition preserves its active rename input, draft, selection and focus (%s)', async kind => {
  seed(0); await render(); const original = card('alpha')!, state = useAppStore.getState()
  const input = await openRename(original)
  await typeRename(input, 'Pending through state transition')
  const controls = [vi.spyOn(api.sessions, 'respondInteraction'), vi.spyOn(api.sessions, 'stop'), vi.spyOn(api.sessions, 'launchAgent'), vi.spyOn(api.sessions, 'write')]
  const detail = kind === 'permission' ? 'Original permission request' : 'Original Run connection observation failed'
  await leaveWorking(kind)
  expect(host.querySelector('.focus-context--renaming input')).toBe(input)
  expect(input.value).toBe('Pending through state transition'); expect([input.selectionStart, input.selectionEnd]).toEqual([2, 11]); expect(document.activeElement).toBe(input)
  expect(useAppStore.getState().agentComposerDrafts).toBe(state.agentComposerDrafts); expect(useAppStore.getState().tabs).toBe(state.tabs)
  const current = originalAgent()
  expect(current.control).toBe(state.sessions.find(session => session.id === 'alpha')!.control)
  expect(current.pendingInteraction?.id).toBe(kind === 'permission' ? 'original-bucket-permission' : undefined)
  const editor = host.querySelector('.focus-context--renaming')!
  expect(editor.querySelector('[role="status"]')?.textContent).toContain(detail)
  expect(editor.closest('.global-agents-group')?.querySelector('.focus-context-group__pending')?.textContent).toBe('Position held until interaction ends')
  expect(editor.closest('.focus-project-lanes__row')?.querySelector(`.focus-project-lanes__status-rail [data-bucket="${kind === 'permission' ? 'attention' : 'idle'}"] .focus-context-group__count`)?.textContent).toBe('1')
  const openAgent = [...editor.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Open Agent' || button.getAttribute('aria-label') === 'Open Agent')!
  expect(openAgent).toBeTruthy()
  // happy-dom needs explicit focus for Tab's browser default; this invokes the
  // original relatedTarget blur handler, then the original button activation.
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Tab' })); openAgent.focus() })
  expect(document.activeElement).toBe(openAgent); expect(host.querySelector('.focus-context--renaming input')).toBe(input)
  expect(input.value).toBe('Pending through state transition'); expect([input.selectionStart, input.selectionEnd]).toEqual([2, 11])
  await act(async () => openAgent.click())
  expect(selected).toHaveBeenCalledExactlyOnceWith('alpha', undefined); selected.mockClear()
  expect(originalAgent().pendingInteraction).toBe(current.pendingInteraction)
  expect(controls.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0])
  await act(async () => { input.focus(); input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })) })
  await until(() => Boolean(card('alpha')))
  expect(card('alpha')?.dataset.state).toBe(kind === 'permission' ? 'waiting' : 'disconnected'); expect(card('alpha')?.dataset.bucket).toBe(kind === 'permission' ? 'attention' : 'idle')
  if (kind === 'connection') {
    const status = card('alpha')?.closest('[data-focus-card-key]')?.querySelector('[data-focus-card-footer] .focus-context__state')
    expect(status?.getAttribute('title')).toBe(`Run not observed · ${detail}`)
  } else {
    expect(card('alpha')?.textContent).toContain(detail)
  }
  const later = document.createElement('input'); document.body.append(later)
  await act(async () => { later.focus(); document.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Tab' })) })
  await until(() => card('alpha')?.closest<HTMLElement>('.global-agents-group')?.dataset.bucket === (kind === 'permission' ? 'attention' : 'idle'))
  expect(lane('alpha').querySelector('.focus-context-group__pending')).toBeNull(); later.remove()
  await act(async () => card('alpha')!.click()); expect(selected).toHaveBeenCalledExactlyOnceWith('alpha', undefined)
})

it.each([true, false])('keeps the editor and original control through Topic metadata loss, arriving Region confirmed by Core=%s', async confirmed => {
  seed(100); useAppStore.setState(state => ({ sessions: state.sessions.filter(session => session.id !== 'beta') }))
  const originalState = useAppStore.getState(), topic = topics.find(topic => topic.id === 'launcher:cost-alpha')!
  const arrival = { ...composerSession('arrived-after-unknown'), workspacePath: topic.directoryPath }
  const tab = { ...createWorkbenchTab('new-original-tab', { kind: 'agent', phase: 'attached', regionId: 'new-original-region',
    workspaceId: scratchWorkspace.id, sessionId: arrival.id }), topicId: topic.id, space: source(topic) }
  const arriving = { sessions: [...originalState.sessions, arrival], tabs: { ...originalState.tabs, [tab.id]: tab },
    layouts: { ...originalState.layouts, [scratchWorkspace.id]: createWorkspaceLayout('cost-original-group', ['cost-original-tab', tab.id]) } }
  // The physical layout is the same. Only Core can confirm the arriving Region's execution.
  const graph = desktopSpatialGraph(confirmed ? { ...originalState, ...arriving } : originalState, topics)
  vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph })
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
  await initializeSpatialControlFixture(topics)
  await render(); const original = card('alpha')!, originalLane = lane('alpha'), originalControl = useAppStore.getState().sessions.find(session => session.id === 'alpha')!.control
  await act(async () => { original.focus(); original.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 30, clientY: 30 })) })
  await until(() => Boolean(document.querySelector('.focus-context-menu')))
  const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === 'Rename Agent')!; expect(rename).toBeTruthy()
  await act(async () => rename.click()); await until(() => Boolean(host.querySelector('.focus-context--renaming input')))
  const input = host.querySelector<HTMLInputElement>('.focus-context--renaming input')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Pending through metadata loss'); input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); input.setSelectionRange(1, 9) })
  topics = topics.map(topic => topic.id === 'launcher:cost-alpha' ? { ...topic, readError: 'Original metadata observation is unconfirmed' } : topic)
  await act(async () => useAppStore.setState({ ...arriving, scratchTopicSnapshots: {
    [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 2, topics, error: null, reading: false } } }))
  expect(originalLane.contains(input)).toBe(true); expect(host.querySelector('.focus-context--renaming input')).toBe(input)
  expect(input.value).toBe('Pending through metadata loss'); expect([input.selectionStart, input.selectionEnd]).toEqual([1, 9]); expect(document.activeElement).toBe(input)
  expect(card('arrived-after-unknown')).toBeTruthy(); expect(host.querySelectorAll('button.focus-context[data-session-id="arrived-after-unknown"]')).toHaveLength(1)
  expect(lane('arrived-after-unknown')).not.toBe(originalLane); expect(lane('arrived-after-unknown').hasAttribute('data-focus-collection')).toBe(false)
  expect(useAppStore.getState().sessions.find(session => session.id === 'alpha')!.control).toBe(originalControl)
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  const later = document.createElement('input'); document.body.append(later)
  await act(async () => { later.focus(); document.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Tab' })) })
  await until(() => Boolean(card('alpha')) && !lane('alpha').hasAttribute('data-focus-collection'))
  expect(lane('alpha').dataset.projectId).toBe(scratchWorkspace.id)
  if (confirmed) expect(lane('alpha')).toBe(lane('arrived-after-unknown'))
  else {
    expect(lane('arrived-after-unknown')).not.toBe(lane('alpha'))
    expect(lane('arrived-after-unknown').dataset.projectId).toBe('unconfirmed-project')
  }
  expect(host.querySelectorAll('button.focus-context[data-session-id="arrived-after-unknown"]')).toHaveLength(1)
  expect(useAppStore.getState().agentComposerDrafts.alpha).toBe('Original unsent draft'); later.remove()
})

it.each([8, 32, 128])('held merging visits Topic entries linearly and preserves original content (%i related Topics)', async width => {
  seed(0)
  const extra = Array.from({ length: width - 1 }, (_, index) => ({ ...moteTopic(`launcher:held-cost-${index}`, `Held Topic ${index}`, false), kind: 'topic' as const, summary: `Original Topic summary ${index}` }))
  topics = [...topics, ...extra]
  const { status, semanticStatus } = originalAgent()
  if (!semanticStatus) throw new Error('Expected the original working Agent state')
  useAppStore.setState(state => ({
    sessions: [...state.sessions, ...extra.map((topic, index) => ({ ...composerSession(`held-agent-${index}`), workspacePath: topic.directoryPath, status, semanticStatus }))],
    scratchTopicSnapshots: { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 2, topics, error: null, reading: false } },
    topicCategories: observed.counted(categories.map(category => category.categoryId === 'alpha' ? { ...category, readError: 'Original Category diagnostic\nOriginal second diagnostic line' } : category), 'menuCategories'),
    spaceZoneBindings: { ...state.spaceZoneBindings, ...Object.fromEntries(extra.map(topic => { const original = source(topic); return [original.zoneId, { ...original, workspaceId: scratchWorkspace.id, topicId: topic.id, directoryPath: topic.directoryPath, contentKind: 'topic' as const, relations: { [categories[0]!.spaceId]: true }, resource: { kind: 'home' as const, hostId: 'local', directoryPath: topic.directoryPath, branch: null } }] })) }
  }))
  await render(); const originalLane = lane('alpha'), original = card('alpha')!
  expect(originalLane.querySelector('.focus-project-lanes__collection-count')?.textContent).toBe(`${width} Topics · ${width} Agents`)
  await act(async () => { original.focus(); original.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 30, clientY: 30 })) })
  await until(() => Boolean(document.querySelector('.focus-context-menu')))
  const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === 'Rename Agent')!; expect(rename).toBeTruthy()
  await act(async () => rename.click()); await until(() => Boolean(host.querySelector('.focus-context--renaming input')))
  const input = host.querySelector<HTMLInputElement>('.focus-context--renaming input')!
  await act(async () => input.focus())
  const contextIds = new Set(['alpha', ...extra.map((_, index) => `held-agent-${index}`)])
  let topicEntries = 0
  const iterator = Array.prototype[Symbol.iterator]
  const observation = vi.spyOn(Array.prototype, Symbol.iterator).mockImplementation(function (this: unknown[]) {
    const original = iterator.call(this)
    const advance = original.next.bind(original)
    original.next = () => {
      const next = advance()
      const value = next.value as { contextRefs?: { hostId: string; id: string }[] } | undefined
      if (!next.done && Array.isArray(value?.contextRefs) && value.contextRefs.some(ref => ref.hostId === 'local' && contextIds.has(ref.id))) topicEntries++
      return next
    }
    return original
  })
  try {
    observed.reset()
    await act(async () => useAppStore.setState(state => ({ spaceZoneBindings: Object.fromEntries(Object.entries(state.spaceZoneBindings).map(([id, binding]) => [id, binding.relations?.[categories[0]!.spaceId] ? { ...binding, relations: { [categories[1]!.spaceId]: true } } : binding])) })))
  } finally { observation.mockRestore() }
  console.log('FOCUS_HELD_COST ' + JSON.stringify({ width, topicEntries }))
  expect(topicEntries).toBeGreaterThan(0); expect(topicEntries).toBeLessThanOrEqual(width * 24)
  expect(host.querySelector('.focus-context--renaming input')).toBe(input); expect(originalLane.contains(input)).toBe(true)
  expect(originalLane.querySelector('.focus-project-lanes__collection-count')?.textContent).toBe(`${width} Topics · ${width} Agents`)
  expect(originalLane.querySelector('[role="status"][title*="Original Category diagnostic"]')?.getAttribute('title')).toBe('Category alpha: Original Category diagnostic\nOriginal second diagnostic line')
  for (const [index, topic] of extra.entries()) {
    const rendered = card(`held-agent-${index}`)!; expect(rendered).toBeTruthy(); expect(rendered.closest('.focus-project-lanes__row')).toBe(originalLane)
    expect(host.querySelectorAll(`button.focus-context[data-session-id="held-agent-${index}"]`)).toHaveLength(1)
    expect(topicTag(rendered)?.getAttribute('title')).toBe(`${topic.title}\n${topic.summary}`)
  }
  expect(document.activeElement).toBe(input); expect(useAppStore.getState().agentComposerDrafts.alpha).toBe('Original unsent draft')
})

it('opened actual Category menu performs nonzero guarded lookup and the original clipboard action', async () => {
  seed(100); await render(); const heading = lane('alpha').querySelector<HTMLElement>('.focus-project-lanes__axis')!
  expect(observed.counts.categoryFindCalls).toBe(0)
  observed.reset()
  await act(async () => { heading.focus(); heading.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, shiftKey: true, key: 'F10' })) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
  const menu = document.querySelector<HTMLElement>('[role="menu"]'); expect(menu).toBeTruthy(); expect(observed.counts.categoryComparisons).toBeGreaterThan(0)
  console.log('FOCUS_COST ' + JSON.stringify({ phase: 'opened-menu', noise: 100, counts: observed.snapshot() }))
  const copy = [...menu!.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === 'Copy project link')!
  expect(copy).toBeTruthy(); await act(async () => copy.click())
  expect(api.ui.writeClipboardText).toHaveBeenCalledExactlyOnceWith(formatSpaceAddress({ spaceId: categories.at(-2)!.spaceId }))
  await until(() => !document.querySelector('[role="menu"]') && document.activeElement === heading)
  await act(async () => heading.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 30, clientY: 30 })))
  await until(() => Boolean(document.querySelector('[role="menu"]')))
  await act(async () => document.querySelector('[role="menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  await until(() => !document.querySelector('[role="menu"]') && document.activeElement === heading)
})

it.each(['new draft', 'other editor'] as const)('filtered rename scopes a late name receipt to the original edit (%s)', async scenario => {
  const directory = await mkdtemp(join(tmpdir(), 'focus-filtered-rename-'))
  const owner = new AgentMuxSpatialStateStore(join(directory, 'spatial.json'))
  const target = { kind: 'agent-session' as const, id: 'alpha' }
  const other = { ...target, id: 'beta' }
  let release!: () => void
  const delivery = new Promise<void>(resolve => { release = resolve })
  let first = true
  const save = vi.spyOn(api.spatial, 'renameLabel').mockImplementation(async input => {
    const delayed = first
    first = false
    const result = await owner.mutateDisplayLabel(input, {
      actor: { kind: 'device', id: 'private-rename', verified: true }, source: 'desktop-ui',
      entryPoint: 'spatial:renameLabel', transport: 'electron-ipc', location: { windowId: 'private-rename' }
    })
    if (!delayed) return result
    await delivery
    return scenario === 'new draft' ? { ...result, diskDurability: 'unconfirmed' } : result
  })
  const confirm = vi.spyOn(api.spatial, 'confirmNameCommit').mockImplementation(id => owner.confirmNameCommit(id))
  try {
    await owner.commit({ expectedRevision: 0, graph: { spaces: [], zones: [], bindings: [], layouts: {}, tabs: [], regions: [], tabLayouts: {}, resources: {} } })
    await owner.retainDisplayLabels([target, other].map(target => ({ target, value: 'Same visible name' })))
    vi.spyOn(api.spatial, 'read').mockImplementation(() => owner.readForLayout())
    vi.spyOn(api.spatial, 'commit').mockImplementation(input => owner.commit(input))
    vi.spyOn(api.spatial, 'retainLabels').mockImplementation(values => owner.retainDisplayLabels(values))
    vi.spyOn(api.spatial, 'nameHistory').mockImplementation(input => owner.queryNameChanges(input))
    vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => owner.subscribe(listener))
    await initializeSpatialControlFixture(topics)
    const before = (await owner.readForLayout())!
    const revision = displayLabel(before.graph, target)!.nameRevision
    useAppStore.setState(acknowledgedNameProjection(before, 0)!)
    await render()
    await chooseFocusFilter(host, 'state', 'working')
    const input = await openRename(card('alpha')!)
    expect(input.value).toBe('Same visible name')
    await typeRename(input, 'Submitted name')
    await renameKey(input, 'Enter')
    await until(() => save.mock.calls.length === 1)
    const request = save.mock.calls[0]![0]
    expect(request).toMatchObject({ target, expectedNameRevision: revision, value: 'Submitted name' })
    await requireOriginalPermission()
    expect(renameField('alpha')).toBe(input)
    expect(input.closest('.focus-context--renaming')?.textContent).toContain('Saving name')
    if (scenario === 'other editor') await renameKey(input, 'Escape')
    const active = scenario === 'other editor' ? await openRename(card('beta')!) : input
    await typeRename(active, 'Later unsaved name')
    await act(async () => { release(); await save.mock.results[0]!.value })
    await until(() => useAppStore.getState().agentNames.alpha === 'Submitted name')
    expect(document.activeElement).toBe(active)
    expect(active.value).toBe('Later unsaved name')
    expect([active.selectionStart, active.selectionEnd]).toEqual([2, 11])
    expect(displayLabel((await owner.read())!.graph, other)?.value).toBe('Same visible name')
    expect(save).toHaveBeenCalledTimes(1)
    if (scenario === 'other editor') {
      expect(renameField('beta')).toBe(active)
      expect(renameField('alpha')).toBeNull()
      expect(active.closest('.focus-context--renaming')?.querySelector('.focus-context__rename-feedback')).toBeNull()
    } else {
      const check = input.closest('.focus-context--renaming')!.querySelector<HTMLButtonElement>('.focus-context__rename-feedback button')!
      expect(check.textContent).toBe('Confirm saved name')
      await act(async () => { check.click(); await confirm.mock.results[0]?.value })
      expect(confirm).toHaveBeenCalledExactlyOnceWith(request.operationId)
      expect(save).toHaveBeenCalledTimes(1)
      expect(renameField('alpha')).toBe(input)
      expect(input.value).toBe('Later unsaved name')
      expect(input.closest('.focus-context--renaming')?.textContent).toContain('Earlier name saved')
      await renameKey(input, 'Enter')
      await until(() => !renameField('alpha'))
      expect(save).toHaveBeenCalledTimes(2)
      expect(save.mock.calls[1]![0]).toMatchObject({ target, expectedNameRevision: revision + 1, value: 'Later unsaved name' })
      expect(displayLabel((await owner.read())!.graph, target)?.value).toBe('Later unsaved name')
      expect(document.activeElement).toBe(host.querySelector('input[aria-label="Search contexts"]'))
    }
  } finally {
    release()
    await act(async () => { await Promise.allSettled(save.mock.results.map(result => result.value)); root.render(null) })
    await useAppStore.getState().retryWorkbenchSave()
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
})

it('marks only the current Region’s held occurrence when a new Agent joins its Topic', async () => {
  vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), topics) })
  await initializeSpatialControlFixture(topics)
  const reference = { displayWorkspaceId: scratchWorkspace.id, groupId: 'cost-original-group', tabId: 'cost-original-tab', regionId: 'cost-original-region' }
  await act(async () => root.render(<GlobalFocusSurface currentReference={reference} visible workspaceOpen={false} onSelectContext={selected} />))
  const original = lane('alpha')
  const current = () => [...host.querySelectorAll('.focus-project-lanes__row[data-focus-current="true"]')]
  expect(current()).toEqual([original])
  const input = await openRename(card('alpha')!)
  await moveAlphaToBeta()
  expect(current()).toEqual([original])
  const joined = { ...composerSession('joined'), workspacePath: topics[0]!.directoryPath }
  await act(async () => useAppStore.setState(state => ({ sessions: [...state.sessions, joined] })))
  expect(lane('joined')).toBe(lane('beta'))
  expect(current()).toEqual([original])
  expect(original.querySelector('.focus-project-lanes__axis')?.getAttribute('aria-current')).toBe('location')
  await renameKey(input, 'Escape')
  await act(async () => card('beta')!.focus())
  await until(() => lane('alpha') === lane('joined'))
  expect(current()).toEqual([lane('joined')])
})
