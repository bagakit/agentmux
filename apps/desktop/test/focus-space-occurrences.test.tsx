// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout, focusWorkbenchRegion, setWorkbenchRegionSplitRatio } from '@agentmux/layout'
import { spatialCatalog as coreCatalog } from '@agentmux/core/spatial-graph'
import { parseAgentMuxControlRequest } from '../../../packages/core/src/control-codec'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import { api } from '../src/renderer/src/lib/api'
import { agentRegionExecution, useAppStore } from '../src/renderer/src/store'
import * as executionOwner from '../src/renderer/src/store'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { workbenchSelectionCatalog } from '../src/renderer/src/lib/desktop-focus-navigation'
import { addWorkbenchRegion, createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { reduceRuntimeEvent } from '../src/renderer/src/lib/session-state'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { createFocusContextIdentitySelector, focusContextIdentityKey, focusContextAtRegion } from '../src/renderer/src/lib/focus-context-identity'
import { deriveFocusProjectLanes, focusLanesByContext, focusProjectKey } from '../src/renderer/src/lib/focus-project-lanes'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { chooseFocusFilter, focusFilterOptions } from './fixtures/focus-filter-menu'
import type { FocusContext } from '../src/renderer/src/lib/focus-context'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import { groupFocusTimeline, focusTimelineOrderCandidates } from '../src/renderer/src/lib/focus-history-timeline'
import { focusTimeSegments } from '../src/renderer/src/lib/focus-time-window'

// Retain actual Store, original spatial owner, Focus projection, filters, cards and navigation.
// PTY rendering and filesystem hierarchy reads are independent external leaves.
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
vi.mock('../src/renderer/src/components/RecentFocusTimeline', () => ({ RecentFocusTimeline: () => null }))
vi.mock('../src/renderer/src/lib/use-focus-hierarchy', () => ({ useFocusHierarchy: () => ({ facts: { topics: {}, worktrees: [] }, errors: [] }) }))
const dom = composerDOM()
const home = { ...composerConfig.workspaces[0]!, id: 'source-home', name: 'Home', path: fixturePath('home') }
const project = { ...home, id: 'display-project', name: 'Human teams', path: fixturePath('projects/human-teams') }
const another = { ...home, id: 'other-project', name: 'Another project', path: fixturePath('projects/another') }
const farm = { ...home, id: 'farm-home', hostId: 'farm', name: 'Farm Home', path: fixturePath('farm/home') }
const original = { ...composerSession('original-split-agent'), hostId: 'farm', workspacePath: farm.path,
  control: { kind: 'agent' as const, hostId: 'farm', agentSessionId: 'original-native-sid', run: { runId: 'original-run' } },
  toolExecution: { bindingId: 'original-binding', resourceHostId: 'original-coordinator-local', resourceRuntimeId: 'original-local-runtime', workspacePath: home.path },
  workPlacement: { agentHostId: 'farm', resourceHostId: 'local' } }
const tab = createWorkbenchTab('source-home-tab', { kind: 'agent', phase: 'attached', regionId: 'original-region', workspaceId: home.id, sessionId: original.id })
const reference = { displayWorkspaceId: project.id, groupId: 'project-group', tabId: tab.id, regionId: 'original-region' }
async function refresh() {
  const graph = desktopSpatialGraph(useAppStore.getState(), [])
  vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph })
  await initializeSpatialControlFixture()
  return graph
}
const rows = () => [...dom.container.querySelectorAll<HTMLElement>('.focus-project-board__live .focus-project-lanes__row')]
const card = () => dom.container.querySelector<HTMLButtonElement>('[data-session-id="original-split-agent"]')!
beforeEach(async () => {
  localStorage.clear()
  useAppStore.setState({ loading: false, mainSurface: 'agents', focusView: 'list',
    config: { ...composerConfig, hosts: [...composerConfig.hosts, { id: 'farm', kind: 'ssh', label: 'Farm', hostname: 'fixture.invalid' }], workspaces: [home, project, another, farm] },
    sessions: [original], timelines: {}, tabs: { [tab.id]: tab }, layouts: { [project.id]: createWorkspaceLayout(reference.groupId, [tab.id]) },
    agentNames: { [original.id]: 'Develop the original project' }, scratchTopicSnapshots: {}, spaceZoneBindings: {}, spatialRequests: {},
    agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } },
    agentComposerDrafts: { [original.id]: 'Original unsent task' } })
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue([])
  await refresh()
})
it('projects the exact displayed project across Hosts while preserving source Home and every execution byte', async () => {
  const state = useAppStore.getState(), originalBytes = JSON.stringify({ sessions: state.sessions, tabs: state.tabs, layouts: state.layouts, drafts: state.agentComposerDrafts })
  const contexts = createFocusProjectionSelector()(state).laneContexts
  const identities = createFocusContextIdentitySelector()(workbenchSelectionCatalog(state), state.tabs, contexts, state.config, state.layouts, agentRegionExecution, true)
  const identity = identities.get(focusContextIdentityKey('farm', original.id))!
  expect(identity.locations.status).toBe('confirmed')
  expect(identity.locations.occurrences).toEqual([expect.objectContaining({ source: expect.objectContaining({ workspaceId: home.id, hostId: 'local' }), display: { workspaceId: project.id, hostId: 'local', groupId: reference.groupId, tabId: tab.id, regionId: reference.regionId } })])
  await dom.render(<GlobalFocusSurface currentReference={reference} />)
  expect(rows()).toHaveLength(1)
  expect(rows()[0]!.dataset.projectKey).toBe(focusProjectKey('local', project.id))
  expect(rows()[0]!.textContent).toContain('Human teams')
  expect(rows()[0]!.dataset.focusCurrent).toBe('true')
  expect(card()).not.toBeNull()
  expect(rows()[0]!.textContent).not.toContain('Farm Home')
  expect(JSON.stringify({ sessions: useAppStore.getState().sessions, tabs: useAppStore.getState().tabs, layouts: useAppStore.getState().layouts, drafts: useAppStore.getState().agentComposerDrafts })).toBe(originalBytes)
})
it('retains every display project, filters by the set, and never gives Mobile a principal project', async () => {
  useAppStore.setState(state => ({ layouts: { ...state.layouts, [another.id]: createWorkspaceLayout('another-group', [tab.id]) } }))
  await refresh()
  await dom.render(<GlobalFocusSurface currentReference={reference} />)
  expect(rows()).toHaveLength(2)
  expect(rows().map(row => row.dataset.projectKey)).toEqual([focusProjectKey('local', project.id), focusProjectKey('local', another.id)])
  const options = await focusFilterOptions(dom.container, 'project')
  for (const id of [project.id, another.id]) expect(options.find(option => option.value === focusProjectKey('local', id))?.text).toMatch(/ · 1$/u)
  await chooseFocusFilter(dom.container, 'project', focusProjectKey('local', another.id))
  expect(rows()).toHaveLength(1); expect(rows()[0]!.dataset.projectKey).toBe(focusProjectKey('local', another.id))
  const result = await useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5, requestId: 'read-original-presentation', operation: 'space.ls', target: {}, presentation: true }))
  expect(result.operation).toBe('space.ls')
  if (result.operation !== 'space.ls') throw Error('Expected the original space reader')
  expect(result.catalog.agentPresentation?.find(value => value.agentSessionId === original.control.agentSessionId)?.projectGroup).toBeUndefined()
  expect(useAppStore.getState().sessions[0]!.control).toEqual(original.control)
})
it('publishes a unique confirmed project through the original Store spatial presentation consumer', async () => {
  const result = await useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5, requestId: 'read-unique-presentation', operation: 'space.ls', target: {}, presentation: true }))
  expect(result.operation).toBe('space.ls')
  if (result.operation !== 'space.ls') throw Error('Expected the original space reader')
  expect(result.catalog.agentPresentation?.find(value => value.agentSessionId === original.control.agentSessionId)?.projectGroup).toMatchObject({ hostId: 'local', projectId: project.id, name: project.name })
})
it('keeps the detached original Folder and exact execution project without opening a workface', async () => {
  const unplaced = { ...composerSession('unplaced-project-agent'), workspacePath: project.path }
  useAppStore.setState({ sessions: [original, unplaced] })
  useAppStore.setState({ layouts: {} }); await refresh()
  useAppStore.setState(state => ({ config: { ...state.config!, workspaces: state.config!.workspaces.filter(workspace => workspace.id !== home.id) } }))
  const previous = useAppStore.getState()
  await dom.render(<GlobalFocusSurface />)
  expect(rows().map(row => row.dataset.projectKey)).toEqual(expect.arrayContaining([
    focusProjectKey('local', home.id), focusProjectKey('local', project.id)
  ]))
  expect(rows()).toHaveLength(2)
  expect(card().closest('[data-project-key]')?.getAttribute('data-project-key')).toBe(focusProjectKey('local', home.id))
  expect(card().getAttribute('aria-description')).toContain('No open workface')
  expect(card().querySelector('.focus-context__position')).toBeNull()
  useAppStore.setState({ pinnedItems: { 'focus:agents': [JSON.stringify(['host', original.control.hostId, original.control.agentSessionId])] } })
  const store = useAppStore.getState()
  const contexts = createFocusProjectionSelector()(store).laneContexts
  const identities = createFocusContextIdentitySelector()(workbenchSelectionCatalog(store), store.tabs, contexts, store.config, store.layouts,
    agentRegionExecution, true, executionOwner.currentCoreSpatialGraph())
  const timeline = groupFocusTimeline(contexts, deriveFocusProjectLanes(contexts, store.config, undefined, identities), new Map())
  expect(timeline.find(group => group.key === focusProjectKey('local', home.id))?.tracks.map(track => track.sessionId)).toEqual([original.id])
  expect(timeline.find(group => group.key === focusProjectKey('local', project.id))?.tracks.map(track => track.sessionId)).toEqual([unplaced.id])
  expect(rows().some(row => row.dataset.focusCurrent === 'true')).toBe(false)
  const source = { clientId: 'original-client', rendererId: 'original-renderer', documentGeneration: 1 }
  const focus = await store.executeControl({ schemaVersion: 5, requestId: 'read-placed-members', operation: 'focus.read', source,
    input: { scope: { kind: 'project', hostId: 'local', projectSpaceId: directoryIdentity(project.hostId, project.path) }, selection: { kind: 'all' } } })
  expect(focus).toMatchObject({ operation: 'focus.read', page: { items: [{ reference: { hostId: 'local', contextId: unplaced.id },
    availability: 'observed', pinned: false, locations: { status: 'confirmed', occurrences: [] } }] } })
  const bound = await store.executeControl({ schemaVersion: 5, requestId: 'read-original-folder-members', operation: 'focus.read', source,
    input: { scope: { kind: 'project', hostId: 'local', projectSpaceId: directoryIdentity(home.hostId, home.path) }, selection: { kind: 'all' } } })
  expect(bound).toMatchObject({ operation: 'focus.read', page: { items: [{ reference: { hostId: 'farm', contextId: original.id },
    availability: 'observed', pinned: true, locations: { status: 'confirmed', occurrences: [] } }] } })
  const status = await store.executeControl(parseAgentMuxControlRequest({ schemaVersion: 5, requestId: 'read-project-status', operation: 'space.ls', target: {}, presentation: true }))
  expect(status.operation).toBe('space.ls')
  if (status.operation !== 'space.ls') throw Error('Expected the original space reader')
  expect(status.catalog.agentPresentation?.find(subject => subject.agentSessionId === original.control.agentSessionId)?.projectGroup).toMatchObject({ projectId: home.id })
  expect(status.catalog.agentPresentation?.find(subject => subject.agentSessionId === unplaced.id)?.projectGroup).toMatchObject({ projectId: project.id })
  expect(store.sessions).toBe(previous.sessions)
  expect(store.tabs).toBe(previous.tabs)
  expect(store.layouts).toBe(previous.layouts)
  expect(store.agentComposerDrafts).toBe(previous.agentComposerDrafts)
})
it('qualifies same SID by original Host, retains sets, and preserves a last confirmed relation only as unconfirmed', () => {
  const state = useAppStore.getState(), graph = desktopSpatialGraph(state, []), catalog = coreCatalog(graph)
  const base = createFocusProjectionSelector()(state).laneContexts[0]!
  const contexts: FocusContext[] = [{ ...base, id: 'same-sid', hostId: 'farm', control: { kind: 'agent', hostId: 'farm', agentSessionId: original.control.agentSessionId, run: { runId: 'farm-run' } } },
    { ...base, id: 'same-sid', hostId: 'local', control: { kind: 'agent', hostId: 'local', agentSessionId: original.control.agentSessionId, run: { runId: 'local-run' } } }]
  const localTab = createWorkbenchTab('local-source-tab', { kind: 'agent', phase: 'attached', regionId: 'local-region', workspaceId: home.id, sessionId: 'same-sid' })
  const tabs = { [tab.id]: { ...tab, regions: { [reference.regionId]: { ...tab.regions[reference.regionId]!, sessionId: 'same-sid' } } }, [localTab.id]: localTab }
  const localFact = { ...catalog.regions[0]!, tabId: localTab.id, regionId: 'local-region' }
  const joined = { ...catalog, regions: [...catalog.regions, localFact], locations: [...catalog.locations,
    { ...catalog.locations[0]!, displayWorkspaceId: another.id, groupId: 'another-group', tabId: localTab.id, regionId: 'local-region' }] }
  const select = createFocusContextIdentitySelector(), executionFor = ({ tabId }: { tabId: string }) => ({ hostId: tabId === localTab.id ? 'local' : 'farm' })
  const held = select(joined, tabs, contexts, state.config, state.layouts, executionFor, true)
  expect(held.get(focusContextIdentityKey('farm', 'same-sid'))!.locations.occurrences.map(value => value.display.workspaceId)).toEqual([project.id])
  expect(held.get(focusContextIdentityKey('local', 'same-sid'))!.locations.occurrences.map(value => value.display.workspaceId)).toEqual([another.id])
  const lanes = deriveFocusProjectLanes(contexts, state.config, undefined, held, Date.now())
  const byContext = focusLanesByContext(lanes)
  expect(byContext.get(focusContextIdentityKey('farm', 'same-sid'))!.map(lane => lane.workspaceId)).toEqual([project.id])
  expect(byContext.get(focusContextIdentityKey('local', 'same-sid'))!.map(lane => lane.workspaceId)).toEqual([another.id])
  const unknown = select(joined, tabs, contexts, state.config, state.layouts, () => null, true)
  expect(unknown.get(focusContextIdentityKey('farm', 'same-sid'))!.locations).toEqual({ status: 'unconfirmed', occurrences: held.get(focusContextIdentityKey('farm', 'same-sid'))!.locations.occurrences })
  expect(unknown.get(focusContextIdentityKey('farm', 'same-sid'))!.occurrenceCount).toBe(0)
})
it('invalidates original execution qualification without new topology and never uses the first matching SID', () => {
  const state = useAppStore.getState(), contexts = createFocusProjectionSelector()(state).laneContexts
  const catalog = workbenchSelectionCatalog(state), select = createFocusContextIdentitySelector()
  const graph = desktopSpatialGraph(state, [])
  let hostId: string | null = 'farm'
  const executionFor = vi.fn(() => hostId ? { hostId } : null)
  const first = select(catalog, state.tabs, contexts, state.config, state.layouts, executionFor, true, graph)
  expect(first.get(focusContextIdentityKey('farm', original.id))!.locations.status).toBe('confirmed')
  hostId = null
  const next = select(catalog, state.tabs, contexts, state.config, state.layouts, executionFor, true, { ...graph })
  expect(next.get(focusContextIdentityKey('farm', original.id))!.locations.status).toBe('unconfirmed')
  expect(next.get(focusContextIdentityKey('farm', original.id))!.occurrenceCount).toBe(0)
})
it('reuses the topology join across activity updates at independent Session and position sizes', () => {
  const state = useAppStore.getState(), base = createFocusProjectionSelector()(state).laneContexts[0]!
  for (const [count, copies] of [[8, 3], [80, 7]]) {
    const contexts = Array.from({ length: count! }, (_, i) => ({ ...base, id: 'agent-' + i, hostId: i % 2 ? 'farm' : 'local',
      control: { kind: 'agent' as const, hostId: i % 2 ? 'farm' : 'local', agentSessionId: 'sid-' + i, run: { runId: 'original-' + i } } }))
    const tabs = Object.fromEntries(contexts.map(context => { const value = createWorkbenchTab('tab-' + context.id,
      { kind: 'agent', phase: 'attached', regionId: 'region-' + context.id, workspaceId: home.id, sessionId: context.id }); return [value.id, value] }))
    const layouts = Object.fromEntries(Array.from({ length: copies! }, (_, index) => [index ? another.id + index : project.id,
      createWorkspaceLayout('group-' + index, Object.keys(tabs))]))
    const graph = desktopSpatialGraph({ ...state, sessions: [], tabs, layouts }, [])
    const catalog = coreCatalog(graph), executionFor = vi.fn(({ tabId }: { tabId: string }) => ({ hostId: Number(tabId.slice('tab-agent-'.length)) % 2 ? 'farm' : 'local' }))
    const select = createFocusContextIdentitySelector(), first = select(catalog, tabs, contexts, state.config, layouts, executionFor, true)
    expect(executionFor).toHaveBeenCalledTimes(count! * copies!)
    const subject = focusContextIdentityKey(contexts[0]!.hostId, contexts[0]!.id), held = first.get(subject)!
    expect(held.occurrenceCount).toBe(copies)
    executionFor.mockClear()
    const changed = contexts.map((context, index) => index === 1 ? { ...context, detail: 'Only this unrelated activity changed' } : context)
    const next = select(catalog, tabs, changed, state.config, layouts, executionFor, true)
    expect(executionFor).not.toHaveBeenCalled()
    expect(next.get(subject)).toBe(held)
    expect(next.get(subject)!.locations).toBe(held.locations)
    const updated = next.get(focusContextIdentityKey(changed[1]!.hostId, changed[1]!.id))!
    expect(updated.tabs.map(tab => tab.regions[0]!.activity)).toEqual(Array(copies).fill(changed[1]!.detail))
    const clock = changed.map((context, index) => index === 1 ? { ...context, lastActivityAt: Date.now() } : context)
    expect(select(catalog, tabs, clock, state.config, layouts, executionFor, true)).toBe(next)
    const other = clock.map((context, index) => index === 0 ? { ...context, name: 'Other project' } : context)
    const later = select(catalog, tabs, other, state.config, layouts, executionFor, true)
    expect(later.get(focusContextIdentityKey(other[1]!.hostId, other[1]!.id))).toBe(updated)
    expect(later.get(subject)!.tabs[0]!.regions[0]!.agent?.label).toBe('Other project')
  }
})

const splitPeer = { ...composerSession('split-peer'), workspacePath: home.path }
const shared = addWorkbenchRegion(tab, reference.regionId, 'right', {
  kind: 'agent', phase: 'attached', regionId: 'peer-region', workspaceId: home.id, sessionId: splitPeer.id
})
const workingEvent = () => ({ type: 'core', hostId: original.hostId, event: { type: 'agent-status', agentSessionId: original.control.agentSessionId,
  state: 'working', evidence: { source: 'native-hook', observedAt: Date.now(), run: original.control.run } } } as const)

it('keeps the split preview when focus moves to its neighbour and updates its geometry and labels', () => {
  const state = { ...useAppStore.getState(), sessions: [splitPeer, original], tabs: { [shared.id]: shared } }
  const rows = createFocusProjectionSelector()(state), select = createFocusContextIdentitySelector()
  const executionFor = ({ agentSessionId }: { agentSessionId: string }) => ({ hostId: agentSessionId === original.control.agentSessionId ? 'farm' : 'local' })
  const read = (value: typeof shared, config = state.config!) => {
    const tabs = { [value.id]: value }
    const catalog = coreCatalog(desktopSpatialGraph({ ...state, tabs, config }, []))
    return select(catalog, tabs, rows, config, state.layouts, executionFor, true)
  }
  const first = read(shared)
  const next = { ...shared, layout: focusWorkbenchRegion(shared.layout, reference.regionId) }
  expect(next.layout.activeRegionId).not.toBe(shared.layout.activeRegionId)
  expect(read(next)).toBe(first)
  const peer = focusContextIdentityKey(splitPeer.hostId, splitPeer.id)
  const resized = { ...next, layout: setWorkbenchRegionSplitRatio(next.layout, '', 0.7) }
  expect(read(resized).get(peer)?.tabs[0]?.regions[0]?.bounds.width).toBe(0.7)
  const renamed = { ...resized, name: 'Shared work' }
  const titled = read(renamed)
  expect(titled.get(peer)?.tabs[0]?.title).toBe(renamed.name)
  const config = state.config!
  const relabelled = read(renamed, { ...config, workspaces: config.workspaces.map(item => item.id === project.id ? { ...item, name: 'New display' } : item) })
  expect(relabelled.get(peer)?.tabs[0]?.locationLabel).toBe('New display · Group 1')
  expect(first.get(peer)?.tabs[0]?.locationLabel).toBe('Human teams · Group 1')
  expect(first.get(peer)?.tabs[0]?.regions[0]?.bounds.width).toBe(0.5)
  expect(first.get(peer)?.tabs[0]?.title).not.toBe(renamed.name)
})

it.each([true, false])('removes an unconfirmed split peer from the neighbour preview (another match remains: %s)', anotherMatch => {
  const copy = (id: string) => createWorkbenchTab(id, { kind: 'agent', phase: 'attached', regionId: id, workspaceId: home.id, sessionId: original.id })
  const tabs = { [shared.id]: shared, second: copy('second'), unknown: copy('unknown') }
  const state = { ...useAppStore.getState(), sessions: [splitPeer, original], tabs,
    layouts: { [project.id]: createWorkspaceLayout(reference.groupId, Object.keys(tabs)) } }
  const rows = createFocusProjectionSelector()(state), select = createFocusContextIdentitySelector()
  const catalog = coreCatalog(desktopSpatialGraph(state, []))
  const read = (firstMatch: boolean) => select(catalog, tabs, rows, state.config, state.layouts, ({ agentSessionId, tabId }) => {
    if (agentSessionId === splitPeer.control.agentSessionId) return { hostId: splitPeer.hostId }
    return (tabId === shared.id && firstMatch) || (tabId === 'second' && anotherMatch) ? { hostId: original.hostId } : null
  }, true)
  const preview = (index: ReturnType<typeof read>) => index.get(focusContextIdentityKey(splitPeer.hostId, splitPeer.id))!
    .tabs[0]!.regions.find(cell => cell.regionId === reference.regionId)!.agent
  const first = read(true)
  expect(first.get(focusContextIdentityKey(original.hostId, original.id))?.locations.status).toBe('unconfirmed')
  expect(preview(first)?.sessionId).toBe(original.id)
  const next = read(false)
  expect(next.placements).toBe(first.placements)
  expect(preview(next)).toBeUndefined()
  expect(preview(first)?.sessionId).toBe(original.id)
})

it.for([8, 192])('updates a shared Tab on one status without reading %i idle placements', (count, { task }) => {
  const idle = Array.from({ length: count }, (_, i) => ({ ...composerSession('idle-' + i), workspacePath: home.path, processState: 'interrupted' as const }))
  let idleTabReads = 0, idleRowReads = 0
  const tabs = new Proxy({ ...Object.fromEntries(idle.map(session => {
    const value = createWorkbenchTab(session.id, { kind: 'agent', phase: 'attached', regionId: session.id, workspaceId: home.id, sessionId: session.id })
    return [value.id, value]
  })), [shared.id]: shared }, { get(target, key, receiver) {
    if (typeof key === 'string' && key.startsWith('idle-')) idleTabReads++
    return Reflect.get(target, key, receiver)
  } })
  const input = { ...useAppStore.getState(), sessions: [...idle, splitPeer, original], tabs,
    layouts: { [project.id]: createWorkspaceLayout(reference.groupId, Object.keys(tabs)) } }
  const catalog = coreCatalog(desktopSpatialGraph(input, []))
  const executionFor = vi.fn(({ agentSessionId }: { agentSessionId: string }) => ({ hostId: agentSessionId === original.control.agentSessionId ? 'farm' : 'local' }))
  const projectRows = createFocusProjectionSelector(), select = createFocusContextIdentitySelector()
  const before = projectRows(input, true, 'metadata')
  const track = (contexts: typeof before.contexts) => new Proxy(contexts, { get(target, key, receiver) {
    if (typeof key === 'string' && Number(key) < count) idleRowReads++
    return Reflect.get(target, key, receiver)
  } })
  before.contexts = track(before.contexts)
  idleTabReads = 0
  const initial = select(catalog, tabs, before, input.config, input.layouts, executionFor, true)
  expect(idleTabReads).toBeGreaterThanOrEqual(count)
  expect(idleRowReads).toBeGreaterThanOrEqual(count)
  const target = focusContextIdentityKey(original.hostId, original.id), peer = focusContextIdentityKey(splitPeer.hostId, splitPeer.id)
  const idleKey = focusContextIdentityKey('local', idle[0]!.id)
  expect(initial.get(idleKey)?.occurrenceCount).toBe(1)
  const updated = projectRows({ ...input, ...reduceRuntimeEvent(input, workingEvent()) }, true, 'metadata')
  expect(updated.contexts.at(-1)?.state).toBe('working')
  updated.contexts = track(updated.contexts)
  idleTabReads = idleRowReads = 0
  executionFor.mockClear()
  const next = select(catalog, tabs, updated, input.config, input.layouts, executionFor, true)
  for (const key of [target, peer]) {
    expect(next.get(key)!.tabs[0]!.regions.find(cell => cell.regionId === reference.regionId)?.agent?.state).toBe('working')
    expect(initial.get(key)!.tabs[0]!.regions.find(cell => cell.regionId === reference.regionId)?.agent?.state).not.toBe('working')
    expect(next.get(key)!.locations).toBe(initial.get(key)!.locations)
  }
  expect(next.placements.size).toBe(count + 2)
  const cost = { idleRowReads, idleTabReads, qualifications: executionFor.mock.calls.length,
    republishedPlacements: next.placements === initial.placements ? 0 : next.placements.size }
  expect(cost).toEqual({ idleRowReads: 0, idleTabReads: 0, qualifications: 0, republishedPlacements: 0 })
  expect(next.get(idleKey)).toBe(initial.get(idleKey))
  Object.assign(task.meta, { benchmark: { ['idle-' + count]: cost } })
})

it('updates the neighbour card from the original Store event in a split Tab', async () => {
  useAppStore.setState({ sessions: [splitPeer, original], tabs: { [shared.id]: shared } })
  await refresh()
  await dom.render(<GlobalFocusSurface />)
  const status = () => dom.container.querySelector('[data-session-id="split-peer"] [data-region-id="original-region"] [role="img"]')?.getAttribute('aria-label')
  expect(status()).toContain('Develop the original project')
  expect(status()).not.toContain('working')
  await act(async () => useAppStore.getState().applyEvent(workingEvent()))
  expect(status()).toContain('working')
  expect(useAppStore.getState().agentComposerDrafts[original.id]).toBe('Original unsent task')
})

it('keeps a repeated ambiguous snapshot stable without inventing a position', () => {
  const state = useAppStore.getState(), context = createFocusProjectionSelector()(state).contexts[0]!
  const catalog = workbenchSelectionCatalog(state), select = createFocusContextIdentitySelector()
  const rows = [context, { ...context }]
  const read = () => select(catalog, state.tabs, rows, state.config, state.layouts, agentRegionExecution, true)
  const before = read()
  expect(before.get(focusContextIdentityKey(context.hostId, context.id))?.locations.status).toBe('unconfirmed')
  expect(read()).toBe(before)
})

it('includes both changes after a skipped projection and ignores activity with no placement', () => {
  const unplaced = { ...composerSession('unplaced'), workspacePath: home.path }
  const state = { ...useAppStore.getState(), sessions: [splitPeer, original, unplaced], tabs: { [shared.id]: shared } }
  const catalog = coreCatalog(desktopSpatialGraph(state, []))
  const projectRows = createFocusProjectionSelector(), select = createFocusContextIdentitySelector()
  const executionFor = ({ agentSessionId }: { agentSessionId: string }) => ({ hostId: agentSessionId === original.control.agentSessionId ? 'farm' : 'local' })
  const read = (rows: ReturnType<typeof projectRows>) => select(catalog, state.tabs, rows, state.config, state.layouts, executionFor, true)
  const initial = read(projectRows(state))
  const renamed = { ...state, agentNames: { ...state.agentNames, [splitPeer.id]: 'Earlier update' } }
  projectRows(renamed)
  const working = { ...renamed, ...reduceRuntimeEvent(renamed, workingEvent()) }
  const updated = read(projectRows(working))
  const key = focusContextIdentityKey(original.hostId, original.id)
  expect(updated.get(key)!.tabs[0]!.regions.map(cell => cell.agent)).toEqual([
    expect.objectContaining({ state: 'working' }), expect.objectContaining({ label: 'Earlier update' })
  ])
  expect(updated.get(key)!.locations).toBe(initial.get(key)!.locations)
  const detached = projectRows({ ...working, agentNames: { ...working.agentNames, [unplaced.id]: 'Still no Tab' } })
  expect(detached.contexts.at(-1)?.name).toBe('Still no Tab')
  expect(read(detached)).toBe(updated)
})

it('rechecks the original Host and Run when the displayed row stays in place', () => {
  const state = useAppStore.getState(), context = createFocusProjectionSelector()(state).contexts[0]!
  const catalog = workbenchSelectionCatalog(state), select = createFocusContextIdentitySelector()
  const executionFor = ({ expectedRunId }: { expectedRunId?: string }) => expectedRunId === original.control.run.runId ? { hostId: 'farm' } : null
  const read = (row: FocusContext) => select(catalog, state.tabs, [row], state.config, state.layouts, executionFor, true)
    .get(focusContextIdentityKey(context.hostId, context.id))!
  expect(read(context).occurrenceCount).toBe(1)
  expect(read({ ...context, control: { ...original.control, hostId: 'other' } }).locations.status).toBe('unconfirmed')
  expect(read(context).occurrenceCount).toBe(1)
  expect(read({ ...context, control: { ...original.control, run: { runId: 'later-run' } } }).locations.status).toBe('unconfirmed')
})

it('does not aggregate changed relation topology in a hidden Focus view', async () => {
  await dom.render(<GlobalFocusSurface />)
  await dom.render(<GlobalFocusSurface visible={false} />)
  const reads = vi.spyOn(executionOwner, 'agentRegionExecution')
  await act(async () => useAppStore.setState({ layouts: { [project.id]: createWorkspaceLayout('later-project-group', [tab.id]) } }))
  expect(reads).not.toHaveBeenCalled()
  await dom.render(<GlobalFocusSurface />)
  expect(reads).toHaveBeenCalled()
  expect(rows()[0]!.dataset.projectKey).toBe(focusProjectKey('local', project.id))
})
it('keeps the same native SID on two execution Hosts distinct in Focus and public project attribution', async () => {
  const twin = { ...composerSession('local-presentation-twin'), workspacePath: another.path,
    control: { kind: 'agent' as const, hostId: 'local', agentSessionId: original.control.agentSessionId, run: { runId: 'original-local-run' } } }
  const twinTab = createWorkbenchTab('local-twin-tab', { kind: 'agent', phase: 'attached', regionId: 'local-twin-region', workspaceId: another.id, sessionId: twin.id })
  useAppStore.setState(state => ({ sessions: [...state.sessions, twin], tabs: { ...state.tabs, [twinTab.id]: twinTab },
    layouts: { ...state.layouts, [another.id]: createWorkspaceLayout('local-twin-group', [twinTab.id]) } }))
  await refresh()
  await dom.render(<GlobalFocusSurface currentReference={reference} />)
  expect(rows()).toHaveLength(2)
  expect(rows().find(row => row.dataset.projectKey === focusProjectKey('local', project.id))?.querySelector('[data-session-id="original-split-agent"]')).not.toBeNull()
  expect(rows().find(row => row.dataset.projectKey === focusProjectKey('local', another.id))?.querySelector('[data-session-id="local-presentation-twin"]')).not.toBeNull()
  const result = await useAppStore.getState().executeControl(parseAgentMuxControlRequest({ schemaVersion: 5, requestId: 'read-colliding-sid-presentation', operation: 'space.ls', target: {}, presentation: true }))
  if (result.operation !== 'space.ls') throw Error('Expected the original space reader')
  const presentations = result.catalog.agentPresentation?.filter(value => value.agentSessionId === original.control.agentSessionId)
  expect(presentations).toHaveLength(2)
  expect(presentations).toEqual(expect.arrayContaining([
    expect.objectContaining({ hostId: original.control.hostId, agentSessionId: original.control.agentSessionId,
      projectGroup: expect.objectContaining({ hostId: project.hostId, projectId: project.id }) }),
    expect.objectContaining({ hostId: twin.control.hostId, agentSessionId: twin.control.agentSessionId,
      projectGroup: expect.objectContaining({ hostId: another.hostId, projectId: another.id }) })
  ]))
  expect(useAppStore.getState().sessions.map(session => session.control.run.runId)).toEqual(['original-run', 'original-local-run'])
})
it('coalesces one displayed project across Agent Hosts while retaining both exact members with the same native SID', async () => {
  const twin = { ...composerSession('same-project-local-agent'), workspacePath: project.path,
    control: { kind: 'agent' as const, hostId: 'local', agentSessionId: original.control.agentSessionId, run: { runId: 'same-project-local-run' } } }
  const twinTab = createWorkbenchTab('same-project-local-tab', { kind: 'agent', phase: 'attached', regionId: 'same-project-local-region', workspaceId: home.id, sessionId: twin.id })
  useAppStore.setState(state => ({ sessions: [...state.sessions, twin], tabs: { ...state.tabs, [twinTab.id]: twinTab },
    layouts: { [project.id]: createWorkspaceLayout(reference.groupId, [tab.id, twinTab.id]) } }))
  await refresh()
  await dom.render(<GlobalFocusSurface currentReference={reference} />)
  expect(rows()).toHaveLength(1)
  expect(rows()[0]!.dataset.projectKey).toBe(focusProjectKey('local', project.id))
  expect(rows()[0]!.querySelectorAll('button.focus-context[data-session-id]')).toHaveLength(2)
  expect([...rows()[0]!.querySelectorAll<HTMLElement>('[data-focus-agent-host]')].map(node => node.dataset.focusAgentHost).sort()).toEqual(['farm', 'local'])
  const options = await focusFilterOptions(dom.container, 'project')
  expect(options.find(option => option.value === focusProjectKey('local', project.id))?.text).toMatch(/ · 2$/u)
  expect(useAppStore.getState().sessions.map(session => session.control.run.runId)).toEqual(['original-run', 'same-project-local-run'])
})

it('qualifies the original Agent Terminal by exact Run and keeps its current project highlighted', async () => {
  const sourceSpaceId = directoryIdentity(home.hostId, home.path)
  const terminal = { ...firstTerminal(), space: { spaceId: sourceSpaceId, zoneId: workspaceZoneId(sourceSpaceId, home.id) } }
  function firstTerminal() { return createWorkbenchTab('agent-terminal-tab', { kind: 'terminal', regionId: 'agent-terminal-region', workspaceId: home.id, sessionId: original.id }) }
  const terminalReference = { displayWorkspaceId: project.id, groupId: reference.groupId, tabId: terminal.id, regionId: 'agent-terminal-region' }
  useAppStore.setState({ tabs: { [terminal.id]: terminal }, layouts: { [project.id]: createWorkspaceLayout(reference.groupId, [terminal.id]) } })
  await refresh()
  await dom.render(<GlobalFocusSurface currentReference={terminalReference} />)
  expect(rows()).toHaveLength(1)
  expect(rows()[0]!.dataset.projectKey).toBe(focusProjectKey('local', project.id))
  expect(rows()[0]!.dataset.focusCurrent).toBe('true')
  const state = useAppStore.getState(), contexts = createFocusProjectionSelector()(state).laneContexts
  expect(createFocusContextIdentitySelector()(workbenchSelectionCatalog(state), state.tabs, contexts, state.config, state.layouts, agentRegionExecution, true).get(focusContextIdentityKey('farm', original.id))?.occurrenceCount).toBe(1)
  expect(agentRegionExecution({ ...terminalReference, agentSessionId: original.control.agentSessionId, expectedRunId: 'another-original-run' })).toBeNull()
  expect(useAppStore.getState().sessions[0]!.control.run.runId).toBe('original-run')
})
it('uses one original qualified resolver for current and shown candidates without raw-SID or first-Host selection', () => {
  const state = useAppStore.getState(), base = createFocusProjectionSelector()(state).laneContexts[0]!
  const candidates = [{ ...base, id: 'shared-presentation-id' }, { ...base, id: 'shared-presentation-id', hostId: 'local',
    control: { kind: 'agent' as const, hostId: 'local', agentSessionId: original.control.agentSessionId, run: { runId: 'local-original-run' } } }]
  const qualify = ({ expectedRunId }: { expectedRunId?: string }) => expectedRunId === 'local-original-run' ? { hostId: 'local' } : null
  expect(focusContextAtRegion(candidates, reference, qualify)?.hostId).toBe('local')
  expect(focusContextAtRegion(candidates, reference, () => null)).toBeNull()
  expect(focusContextAtRegion([candidates[1]!, candidates[1]!], reference, qualify)).toBeNull()
})
it('groups the current timeline at the Project Host while original history and Agent control stay at their original Host', () => {
  const state = useAppStore.getState(), contexts = createFocusProjectionSelector()(state).laneContexts
  const identities = createFocusContextIdentitySelector()(workbenchSelectionCatalog(state), state.tabs, contexts, state.config, state.layouts, agentRegionExecution, true)
  const lanes = deriveFocusProjectLanes(contexts, state.config, undefined, identities)
  const now = Date.now(), entry = { sessionId: original.id, focusedAt: now - 1000, identity: { name: 'Original source observation', kind: 'agent' as const, providerId: 'codex', hostId: 'farm', workspacePath: farm.path, project: { id: farm.id, name: farm.name } } }
  const originalBytes = JSON.stringify(entry)
  const groups = groupFocusTimeline(contexts, lanes, focusTimeSegments([entry], { start: now - 2000, end: now + 1 }, now))
  const current = groups.find(group => group.key === focusProjectKey('local', project.id))!
  expect(current).toBeDefined()
  expect(current.tracks[0]!.current?.control).toEqual(original.control)
  expect(current.tracks[0]!.identity).toMatchObject({ hostId: 'farm', workspacePath: farm.path, project: { id: project.id, hostId: 'local' } })
  const previous = groups.find(group => group.key === focusProjectKey('farm', farm.id))!
  expect(previous.tracks[0]!.current).toBeUndefined(); expect(previous.tracks[0]!.segments).toHaveLength(1)
  expect(JSON.stringify(entry)).toBe(originalBytes)
  expect(focusTimelineOrderCandidates(contexts, lanes, [entry]).map(group => group.key)).toContain(focusProjectKey('local', project.id))
})
it('keeps same-SID current timeline tracks separate by Agent Host within one Project', () => {
  const state = useAppStore.getState(), base = createFocusProjectionSelector()(state).laneContexts[0]!
  const contexts = [{ ...base, id: 'same-sid' }, { ...base, id: 'same-sid', hostId: 'local', control: { kind: 'agent' as const, hostId: 'local', agentSessionId: 'same-sid', run: { runId: 'local-original-run' } } }]
  const lane = { id: 'one-project', workspaceId: project.id, projectId: project.id, projectWorkspaceId: project.id, hostId: 'local', path: project.path,
    name: project.name, labels: [project.name], topicId: null, recovery: null, summary: null,
    contextRefs: contexts.map(context => ({ hostId: context.hostId, id: context.id })), activeAgentRefs: contexts.map(context => ({ hostId: context.hostId, id: context.id })) }
  const groups = groupFocusTimeline(contexts, [lane], new Map())
  expect(groups).toHaveLength(1); expect(groups[0]!.key).toBe(focusProjectKey('local', project.id)); expect(groups[0]!.tracks).toHaveLength(2)
  expect(groups[0]!.tracks.map(track => track.current?.hostId).sort()).toEqual(['farm', 'local'])
  expect(new Set(groups[0]!.tracks.map(track => track.key)).size).toBe(2)
})

it('the actual shown-Region map action keeps the qualified Agent Host when a raw presentation SID is shared', async () => {
  const shared = 'shared-ui-sid', local = { ...original, id: shared, hostId: 'local', workspacePath: project.path,
    control: { kind: 'agent' as const, hostId: 'local', agentSessionId: original.control.agentSessionId, run: { runId: 'local-shared-run' } } }
  const remote = { ...original, id: shared }
  const subject = createWorkbenchTab('shown-remote-tab', { kind: 'agent', phase: 'attached', regionId: 'shown-remote-region', workspaceId: home.id, sessionId: shared })
  const location = { displayWorkspaceId: project.id, groupId: reference.groupId, tabId: subject.id, regionId: 'shown-remote-region' }
  useAppStore.setState({ sessions: [local, remote], tabs: { [subject.id]: subject }, layouts: { [project.id]: createWorkspaceLayout(reference.groupId, [subject.id]) } })
  await refresh()
  const catalog = workbenchSelectionCatalog(useAppStore.getState())
  await dom.render(<GlobalFocusSurface currentReference={location} workspaceOpen={false} presentation={{ issue: null, references: [location], projection: {
    entity: { kind: 'tab', tabId: subject.id }, presentationId: 'original-shown-region', displayWorkspaceId: project.id, catalog, selection: [location], onSelect() {}
  } }} />)
  await dom.click('[aria-label="Locate Agent in map"]')
  expect(useAppStore.getState().collaborationMapTarget).toMatchObject({ kind: 'focus', subject: { hostId: 'farm', agentSessionId: original.control.agentSessionId } })
  expect(useAppStore.getState().sessions.map(session => session.control.run.runId)).toEqual(['local-shared-run', 'original-run'])
})
