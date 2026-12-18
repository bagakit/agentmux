// @vitest-environment happy-dom
import { act } from 'react'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { folderSpaceFacts } from '@agentmux/core/space-folder'
import { addProjectTopic, projectCatalog, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { createWorkspaceLayout } from '@agentmux/layout'
import { SpaceTopicsTree } from '../src/renderer/src/components/SpaceTopicsTree'
import { WorkspaceTopicsPanel } from '../src/renderer/src/components/WorkspaceTopicsPanel'
import { WorkspaceZonesPanel } from '../src/renderer/src/components/WorkspaceZonesPanel'
import { api } from '../src/renderer/src/lib/api'
import { desktopSelection, resolveWorkbenchOccurrenceSelection, workbenchObjectLayout, workbenchSelectionCatalog } from '../src/renderer/src/lib/desktop-focus-navigation'
import { createWorkspaceAgentListSelector } from '../src/renderer/src/lib/workspace-agent-scope'
import { focusWorkfaceDirectory } from '../src/renderer/src/lib/focus-workfaces'
import { desktopBindingsFromSpatial, desktopSpatialGraph, DesktopSpatialPersistence } from '../src/renderer/src/lib/desktop-spatial-state'
import { desktopProjectCatalog, openDirectoryTopic } from '../src/renderer/src/lib/project-topic-navigation'
import { useAppStore } from '../src/renderer/src/store'
import * as desktopStore from '../src/renderer/src/store'
import { directoryIdentity, originalTopicAddress, spatialSources, topicSpatialAddress, workspaceZoneId } from '../src/shared/space-addresses'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { qualityTopics, seedTopicNavigation, topicCategory, topicConfig, topicWorkspace } from './fixtures/topics-navigation-quality'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { ProjectHomeSurface } from '../src/renderer/src/components/ProjectHomeSurface'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'

const dom = composerDOM()
const folder = { ...topicWorkspace, id: 'index', name: 'Indexing', path: fixturePath('project/index') }
const spaceId = directoryIdentity(folder.hostId, folder.path)
const topicId = '23456789ABCD', zoneId = projectTopicZoneId(topicId)
const original = qualityTopics[0]!
const home = originalTopicAddress(topicWorkspace, original, {})!

beforeEach(() => {
  seedTopicNavigation()
  const state = useAppStore.getState()
  const config = { ...topicConfig, workspaces: [topicWorkspace, folder] }
  const layouts = { ...state.layouts, [folder.id]: createWorkspaceLayout('index-group') }
  const bindings = { [home.zoneId]: { ...state.spaceZoneBindings[home.zoneId]!, spaceId: home.spaceId } }
  const graph = addProjectTopic(desktopSpatialGraph({ ...state, config, layouts, spaceZoneBindings: bindings }, [original]),
    { spaceId, sourceZoneId: workspaceZoneId(spaceId, folder.id), topicId, title: original.title, expectedRevision: 1 })
  graph.bindings.push({ spaceId, zoneId: home.zoneId })
  useAppStore.setState({ config, layouts, spaceZoneBindings: desktopBindingsFromSpatial(graph, config),
    scratchTopicSnapshots: { [topicWorkspace.id]: { ...state.scratchTopicSnapshots[topicWorkspace.id]!, topics: [original] } } })
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue([original])
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
})

it.each(['workspaceId', 'directoryPath', 'confirmed', 'absent', 'invalid'])('keeps the original directory Topic descriptor through a layout save and cold read (%s)', async field => {
  const state = useAppStore.getState()
  const graph = desktopSpatialGraph(state, [original])
  const key = 'zone:' + zoneId
  const descriptor = graph.resources[key] as Record<string, string>
  if (field === 'workspaceId') descriptor.workspaceId = 'other-workspace'
  if (field === 'directoryPath') descriptor.directoryPath = fixturePath('another-directory')
  if (field === 'absent') delete graph.resources[key]
  if (field === 'invalid') graph.resources[key] = null
  const directory = await mkdtemp(join(tmpdir(), 'project-layout-'))
  const path = join(directory, 'spatial.json')
  const storage = new AgentMuxSpatialStateStore(path)
  const warnings = vi.fn()
  const client = new DesktopSpatialPersistence({ read: () => storage.readForLayout(), commit: payload => storage.commit(payload),
    onChange: listener => storage.subscribe(listener) }, warnings)
  onTestFinished(async () => {
    client.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await storage.commit({ expectedRevision: 0, graph })
  const before = (await client.read())!
  await client.bootstrap(before.graph)
  const owner = projectCatalog(before.graph).topics.find(item => item.zoneId === zoneId)!.ownerSpaceId
  expect(owner).toBe(field === 'confirmed' || field === 'absent' ? spaceId : null)
  const observed = { ...state, spaceZoneBindings: desktopBindingsFromSpatial(before.graph, state.config),
    layouts: { ...state.layouts, [folder.id]: createWorkspaceLayout('rearranged') } }
  const desktop = desktopProjectCatalog(observed).byZone.get(zoneId)?.ownerSpaceId
  client.stage(client.capture(observed))
  await client.flush()
  const saved = (await new AgentMuxSpatialStateStore(path).read())!
  expect(saved.graph.layouts[folder.id]!.activeGroupId).toBe('rearranged')
  expect(warnings).not.toHaveBeenCalled()
  expect(saved.graph.resources[key]).toEqual(before.graph.resources[key])
  expect(projectCatalog(saved.graph).topics.find(item => item.zoneId === zoneId)?.ownerSpaceId).toBe(owner)
  expect(desktop).toBe(owner)
})

it('continues a working directory Topic via its exact Region without borrowing activity by path', async () => {
  const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: Date.now() }
  const session = { ...composerSession('directory-agent'), workspacePath: folder.path, status, semanticStatus: status }
  const tab = { ...createWorkbenchTab('work', { kind: 'agent', workspaceId: folder.id, phase: 'attached',
    regionId: 'work-region', sessionId: session.id }), space: { spaceId, zoneId } }
  useAppStore.setState({ sessions: [session], tabs: {}, layouts: { [folder.id]: createWorkspaceLayout('index-group') } })
  const category = desktopProjectCatalog(useAppStore.getState()).overviewById.get(spaceId)!
  const list = createWorkspaceAgentListSelector(() => ({ hostId: folder.hostId }))
  const selected = { spaceId, zoneId, workspaceId: folder.id, groupId: null, regionId: null, tabId: null, topicId: null }
  expect(list({ ...useAppStore.getState(), workbenchSpaceSelection: selected }, folder).sessions).toHaveLength(0)
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={topicWorkspace} />)
  expect(dom.container.querySelector('[data-home-state="active"]')).toBeNull()
  await act(async () => useAppStore.setState({ tabs: { [tab.id]: tab },
    layouts: { [folder.id]: createWorkspaceLayout('index-group', [tab.id]) } }))
  expect(list({ ...useAppStore.getState(), workbenchSpaceSelection: selected }, folder).sessions).toEqual([session])
  await dom.click('[data-home-state="active"] button')
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId, zoneId, workspaceId: folder.id })
})

it.each(['saved', 'observed', 'foreign', 'conflict'] as const)(
  'resolves a directory Topic recovery from its exact aliased Region (%s)', async scenario => {
    const session = { ...composerSession('canonical-agent'), workspacePath: folder.path }
    const alias = 'display-only'
    const tab = { ...createWorkbenchTab('work', { kind: 'agent', workspaceId: folder.id, phase: 'attached',
      regionId: 'work-region', sessionId: alias }), space: { spaceId, zoneId } }
    const candidate = { ...session.control, workspacePath: folder.path, label: 'Original agent',
      providerId: session.providerId, executorId: session.executorId, capabilities: session.capabilities,
      createdAt: session.createdAt, updatedAt: session.updatedAt }
    vi.spyOn(desktopStore, 'agentRegionNameReference').mockImplementation(input =>
      input.tabId === tab.id && input.regionId === 'work-region' && input.agentSessionId === alias && scenario !== 'observed'
        ? { hostId: scenario === 'foreign' ? 'remote' : session.hostId, agentSessionId: session.id } : undefined)
    const recover = vi.spyOn(api.sessions, 'recover').mockResolvedValue({ kind: 'reattachable', session })
    const view = { ...session, id: alias }
    useAppStore.setState({ tabs: { [tab.id]: tab }, layouts: { [folder.id]: createWorkspaceLayout('index-group', [tab.id]) },
      sessions: scenario === 'saved' || scenario === 'foreign' ? [] : [scenario === 'conflict'
        ? { ...view, control: { ...view.control, agentSessionId: 'other-agent' } } : view],
      recoveryCandidates: [candidate, { ...candidate, hostId: 'remote', label: 'Remote agent', updatedAt: 4 },
        { ...candidate, agentSessionId: alias, label: 'Alias collision', updatedAt: 3 },
        { ...candidate, agentSessionId: 'same-path', label: 'Same directory', updatedAt: 5 }],
      agentComposerDrafts: { [alias]: 'Original unsent draft' } })
    const category = desktopProjectCatalog(useAppStore.getState()).overviewById.get(spaceId)!
    await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={topicWorkspace} />)
    const lead = () => dom.container.querySelector('[data-home-state="recovery"]')
    expect(lead()?.textContent ?? '').not.toMatch(/Remote agent|Alias collision|Same directory/)
    if (scenario === 'foreign' || scenario === 'conflict') {
      expect(lead()).toBeNull()
      expect(recover).not.toHaveBeenCalled()
      return
    }
    expect(lead()?.textContent ?? '').toContain('Original agent')
    if (scenario === 'saved') await act(async () => useAppStore.setState({ sessions: [view] }))
    await dom.click('[aria-label="Resume Original agent"]')
    expect(recover).toHaveBeenCalledExactlyOnceWith(session.control, folder.path, expect.any(String), { trigger: 'manual' })
    expect(useAppStore.getState().sessions.map(item => item.id)).toEqual([alias])
    expect(useAppStore.getState().agentComposerDrafts[alias]).toBe('Original unsent draft')
    expect(Object.keys(useAppStore.getState().tabs)).toEqual([tab.id])
  })

it('joins the original persisted directory Region to a canonical startup candidate before manual recovery', async () => {
  const state = useAppStore.getState()
  const session = { ...composerSession('saved-directory-agent'), workspacePath: folder.path }
  const alias = 'saved-directory-view'
  const tab = { ...createWorkbenchTab('saved-work', { kind: 'agent', workspaceId: folder.id, phase: 'attached',
    regionId: 'saved-region', sessionId: alias }), space: { spaceId, zoneId } }
  const tabs = { [tab.id]: tab }, layouts = { [folder.id]: createWorkspaceLayout('saved-group', [tab.id]) }
  const graph = desktopSpatialGraph({ ...state, sessions: [{ ...session, id: alias }], tabs, layouts }, [original])
  const directory = await mkdtemp(join(tmpdir(), 'project-roster-'))
  const storage = new AgentMuxSpatialStateStore(join(directory, 'spatial.json'))
  let dispose: (() => void) | undefined
  onTestFinished(async () => {
    dispose?.()
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  await storage.commit({ expectedRevision: 0, graph })
  vi.spyOn(api.spatial, 'read').mockImplementation(() => storage.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => storage.commit(input))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => storage.subscribe(listener))
  vi.spyOn(api.config, 'get').mockResolvedValue(state.config!)
  const candidate = { ...session.control, workspacePath: folder.path, label: 'Saved work',
    providerId: session.providerId, executorId: session.executorId, capabilities: session.capabilities,
    createdAt: session.createdAt, updatedAt: session.updatedAt }
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ sessions: [], observedHostIds: [folder.hostId], recoveryCandidates: [candidate] })
  const recover = vi.spyOn(api.sessions, 'recover').mockResolvedValueOnce({ kind: 'pending', reason: 'runtime-unverified',
    agentSessionId: session.id, previousRun: session.control.run, evidence: { kind: 'run-unknown', observedAt: 2, message: 'Pending' } })
    .mockResolvedValue({ kind: 'reattachable', session })
  useAppStore.setState({ tabs: {}, sessions: [], restoredWorkbench: { tabs, layouts }, agentComposerDrafts: { [alias]: 'Unsent' } })
  dispose = await useAppStore.getState().initialize()
  await vi.waitFor(() => expect(recover).toHaveBeenCalledOnce())
  const observed = useAppStore.getState()
  const reference = { tabId: tab.id, regionId: 'saved-region', agentSessionId: alias }
  expect(desktopStore.agentRegionNameReference(reference)).toEqual({ hostId: folder.hostId, agentSessionId: session.id })
  expect(observed.sessions).toMatchObject([{ id: alias, control: session.control, runUnobserved: true }])
  const category = desktopProjectCatalog(observed).overviewById.get(spaceId)!
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={topicWorkspace} />)
  await dom.click('[aria-label="Resume Saved work"]')
  expect(recover).toHaveBeenCalledTimes(2)
  expect(recover).toHaveBeenLastCalledWith(session.control, folder.path, expect.any(String), { trigger: 'manual' })
  expect(useAppStore.getState().sessions).toMatchObject([{ id: alias, control: session.control, processState: 'running' }])
  expect(useAppStore.getState().tabs[tab.id]?.regions['saved-region']).toMatchObject({ sessionId: alias })
  expect(useAppStore.getState().agentComposerDrafts[alias]).toBe('Unsent')
  await act(async () => { await useAppStore.getState().refreshSpatialState() })
})

it('keeps an ordinary Folder overview scoped to its bound Topics without a category description', () => {
  const state = useAppStore.getState()
  const related = { ...composerSession('related'), workspacePath: original.physicalDirectoryPath! }
  const outside = { ...composerSession('outside'), workspacePath: topicWorkspace.path }
  const selected = { spaceId, zoneId: null, workspaceId: topicWorkspace.id, groupId: null, regionId: null, tabId: null, topicId: null }
  const list = createWorkspaceAgentListSelector()
  const scoped = { ...state, sessions: [related, outside], workbenchSpaceSelection: selected }
  expect(list(scoped, topicWorkspace).sessions).toEqual([related])
  const binding = state.spaceZoneBindings[home.zoneId]!
  const unlinked = { ...scoped, spaceZoneBindings: { ...state.spaceZoneBindings,
    [home.zoneId]: { ...binding, relations: { ...binding.relations, [spaceId]: false } } } }
  expect(list(unlinked, topicWorkspace).sessions).toEqual([])
  expect(list({ ...unlinked, workbenchSpaceSelection: null }, topicWorkspace).sessions).toContain(outside)
})

it('classifies a directory publication without rescanning all Mote bindings per Topic', () => {
  const state = useAppStore.getState()
  const topics = Array.from({ length: 128 }, (_, index) => ({ ...original, id: `view:member-${index}`,
    identityDirectoryPath: fixturePath(`scope/topic--view--member-${index}`) }))
  let reads = 0
  const bindings = Object.fromEntries(topics.map(topic => {
    const address = originalTopicAddress(topicWorkspace, topic, {})!
    return [address.zoneId, { spaceId: address.spaceId, workspaceId: topicWorkspace.id, contentKind: 'topic' as const,
      get topicId() { reads++; return topic.id }, relations: { [spaceId]: true } }]
  }))
  const catalog = desktopProjectCatalog({ ...state, spaceZoneBindings: bindings,
    scratchTopicSnapshots: { [topicWorkspace.id]: { ...state.scratchTopicSnapshots[topicWorkspace.id]!, topics } } })
  expect(catalog.members(spaceId).size).toBe(topics.length)
  expect(reads).toBeLessThan(topics.length * 10)
})

it('preserves an unconfirmed managed Home instead of borrowing a Workspace from its Zone', () => {
  const state = useAppStore.getState()
  const graph = desktopSpatialGraph(state, [original])
  const key = 'zone:' + home.zoneId
  const origin = { ...graph.resources[key] as object, workspaceId: 'different-workspace', ownerSpaceId: spaceId }
  graph.resources[key] = origin
  const observed = { ...state, spaceZoneBindings: desktopBindingsFromSpatial(graph, state.config) }
  expect(projectCatalog(graph).topics.some(entry => entry.zoneId === home.zoneId)).toBe(false)
  expect(desktopProjectCatalog(observed).byZone.has(home.zoneId)).toBe(false)
  const saved = desktopSpatialGraph(observed, [original], graph)
  expect(saved.resources[key]).toEqual(origin)
  expect(projectCatalog(saved).topics.some(entry => entry.zoneId === home.zoneId)).toBe(false)
  const reread = desktopSpatialGraph({ ...observed, spaceZoneBindings: structuredClone(observed.spaceZoneBindings) }, [original], graph)
  expect(reread.resources[key]).toEqual(origin)
})

it('restores the managed owner independently of a shared description and the original content identity', () => {
  const state = useAppStore.getState()
  const graph = desktopSpatialGraph(state, [original])
  const origin = graph.resources['zone:' + home.zoneId] as Record<string, string>
  origin.ownerSpaceId = spaceId
  const bindings = desktopBindingsFromSpatial(graph, state.config)
  const observed = { ...state, spaceZoneBindings: bindings }
  const restored = desktopSpatialGraph(observed, [original])
  expect(restored.resources['zone:' + home.zoneId]).toMatchObject({ spaceId: home.spaceId, ownerSpaceId: spaceId, topicId: original.id })
  expect(desktopProjectCatalog(observed).byZone.get(home.zoneId)).toMatchObject({ ownerSpaceId: spaceId, source: 'managed' })
  expect(topicSpatialAddress(state.config, original, bindings, state.topicCategories)).toEqual({ spaceId, zoneId: home.zoneId })
  expect(topicSpatialAddress(state.config, original, bindings, state.topicCategories, topicCategory.spaceId))
    .toEqual({ spaceId: topicCategory.spaceId, zoneId: home.zoneId })
  expect(originalTopicAddress(topicWorkspace, original, bindings)).toEqual(home)
  bindings[home.zoneId]!.relations![spaceId] = false
  expect(topicSpatialAddress(state.config, original, bindings, state.topicCategories)).toBeNull()
  expect(topicSpatialAddress(state.config, original, bindings, state.topicCategories, spaceId)).toBeNull()
  expect(topicSpatialAddress(state.config, original, bindings, state.topicCategories, topicCategory.spaceId))
    .toEqual({ spaceId: topicCategory.spaceId, zoneId: home.zoneId })
})

it('restores the same Home from Focus and public selection even with other Project and Mote displays', () => {
  const state = useAppStore.getState(), graph = desktopSpatialGraph(state, [original])
  const origin = graph.resources['zone:' + home.zoneId] as Record<string, string>
  origin.ownerSpaceId = spaceId
  const observed = { ...state, spaceZoneBindings: desktopBindingsFromSpatial(graph, state.config), workbenchSpaceSelection: null }
  const catalog = workbenchSelectionCatalog(observed)
  const reference = { workspaceId: topicWorkspace.id, groupId: 'topic-group', tabId: 'topic-tab-0' }
  const owner = { ...reference, zoneId: home.zoneId, topicId: original.id, spaceId }
  expect(resolveWorkbenchOccurrenceSelection(observed, catalog, reference, 'navigation')).toMatchObject(owner)
  expect(desktopSelection(observed, catalog).space).toMatchObject(owner)
  const mote = { ...catalog.spaces.find(space => space.spaceId === spaceId)!, spaceId: 'extra', kind: 'mote' as const }
  const extra = catalog.locations.filter(item => item.zoneId === home.zoneId && item.spaceId === spaceId)
    .map(item => ({ ...item, spaceId: mote.spaceId }))
  expect(extra).toHaveLength(1)
  const directory = focusWorkfaceDirectory({ ...catalog, spaces: [...catalog.spaces, mote], locations: [...catalog.locations, ...extra] },
    observed.config!.workspaces, { bindings: observed.spaceZoneBindings, categories: observed.topicCategories })
  const shared = directory.projects.filter(item => item.rows.some(row => row.occurrence.tabId === reference.tabId))
  expect(shared).toHaveLength(1)
  expect(shared[0]?.spaceIds).toEqual([spaceId, topicCategory.spaceId].sort())
  expect(shared[0]?.rows.map(row => row.occurrence.tabId)).toEqual([reference.tabId])

  // A real second display in a registered Workspace stays in that physical project.
  const display = { ...observed, layouts: { ...observed.layouts,
    [folder.id]: createWorkspaceLayout('index-group', [reference.tabId]) } }
  const placements = focusWorkfaceDirectory(workbenchSelectionCatalog(display), display.config!.workspaces,
    { bindings: display.spaceZoneBindings, categories: display.topicCategories })
  const physical = placements.projects.find(item => item.key === spaceId)!
  expect(physical.spaceIds).toEqual([spaceId])
  expect(physical.rows.map(row => row.occurrence)).toEqual([
    { displayWorkspaceId: folder.id, groupId: 'index-group', tabId: reference.tabId }
  ])
  expect(placements.projects.find(item => item.key === shared[0]!.key)?.rows).toEqual(shared[0]?.rows)
})

it('keeps every original display and no inferred owner across category reordering, selection and save', async () => {
  const state = useAppStore.getState()
  const alias = { ...topicCategory, categoryId: '00000000-0000-4000-8000-000000000011', directoryPath: folder.path, spaceId, title: 'Index description' }
  const graph = desktopSpatialGraph({ ...state, topicCategories: [alias, topicCategory] }, [original])
  const bindings = desktopBindingsFromSpatial(graph, state.config)
  for (const topicCategories of [[alias, topicCategory], [topicCategory, alias]]) {
    const observed = { ...state, topicCategories, spaceZoneBindings: bindings, workbenchSpaceSelection: null }
    expect(desktopProjectCatalog(observed).byZone.get(home.zoneId)?.ownerSpaceId).toBeNull()
    expect(topicSpatialAddress(state.config, original, bindings, topicCategories)).toBeNull()
    expect(workbenchSelectionCatalog(observed).tabs.find(tab => tab.tabId === 'topic-tab-0')?.zoneId).toBe(home.zoneId)
    const restored = workbenchObjectLayout(observed, topicWorkspace.id)
    expect(restored.confirmed).toBe(false)
    expect(restored.layout?.groups[0]?.tabOrder).toEqual(['topic-tab-0'])
  }
  useAppStore.setState({ topicCategories: [topicCategory, alias], spaceZoneBindings: bindings, workbenchSpaceSelection: null })
  vi.spyOn(api.scratch, 'readTopic').mockResolvedValue(original)
  await state.openScratchTopic(original.id, topicWorkspace.id, { displaySpaceId: spaceId })
  await state.openScratchTopic(original.id, topicWorkspace.id)
  const after = useAppStore.getState(), saved = desktopSpatialGraph(after, [original])
  expect(after.workbenchSpaceSelection).toMatchObject({ spaceId, zoneId: home.zoneId, tabId: 'topic-tab-0' })
  expect(after.agentComposerDrafts).toEqual(state.agentComposerDrafts)
  const list = createWorkspaceAgentListSelector()
  expect(list(after, topicWorkspace)).toMatchObject({ title: original.title, issue: null })
  const directory = { ...after.workbenchSpaceSelection!, workspaceId: folder.id, zoneId, topicId: null }
  expect(list({ ...after, workbenchSpaceSelection: directory }, folder).title).toBe(original.title)
  expect(saved.resources['zone:' + home.zoneId]).not.toHaveProperty('ownerSpaceId')
  expect(saved.bindings.filter(item => item.zoneId === home.zoneId).map(item => item.spaceId).sort()).toEqual([spaceId, topicCategory.spaceId].sort())
})

it('reopens an original unbound Home without creating a category or a new draft', async () => {
  const state = useAppStore.getState(), graph = desktopSpatialGraph(state, [original])
  graph.bindings = graph.bindings.filter(binding => binding.zoneId !== home.zoneId)
  useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(graph, state.config), workbenchSpaceSelection: null })
  vi.spyOn(api.scratch, 'readTopic').mockResolvedValue(original)
  await state.openScratchTopic(original.id, topicWorkspace.id)
  const after = useAppStore.getState()
  expect(after.workbenchSpaceSelection).toMatchObject({ spaceId: null, zoneId: home.zoneId, topicId: original.id, tabId: 'topic-tab-0' })
  expect(after.tabs).toBe(state.tabs)
  expect(after.agentComposerDrafts).toEqual(state.agentComposerDrafts)
  expect(desktopSpatialGraph(after, [original]).bindings.filter(item => item.zoneId === home.zoneId)).toEqual([])
})

it('keeps the registered folder when discovery also sees a Home in the same directory', () => {
  const state = useAppStore.getState(), graph = desktopSpatialGraph(state, [original])
  graph.bindings.push({ spaceId: home.spaceId, zoneId: home.zoneId })
  const dual = { ...folder, id: 'also-registered', path: original.identityDirectoryPath! }
  graph.spaces.push(folderSpaceFacts(dual).space)
  const config = { ...topicConfig, workspaces: [topicWorkspace, folder, dual] }
  const sources = spatialSources(config, [original], desktopBindingsFromSpatial(graph, config), [], state.topicCategories)
  expect(sources.bindings).toContainEqual({ spaceId: home.spaceId, zoneId: home.zoneId })
  expect(sources.spaces.find(space => space.spaceId === home.spaceId)).toMatchObject({ kind: 'folder', projectId: home.spaceId })
  expect(sources.zones.find(zone => zone.zoneId === home.zoneId)?.workspaceId).toBe(topicWorkspace.id)
})

it('opens a shared managed Topic through the clicked folder membership and keeps the original owner', async () => {
  const before = useAppStore.getState()
  vi.spyOn(api.scratch, 'readTopic').mockResolvedValue(original)
  await dom.render(<WorkspaceTopicsPanel workspace={topicWorkspace} categorySpaceId={spaceId} onRevealDirectory={vi.fn()} />)
  await dom.click('.workspace-topic-entry[data-topic-id]')
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId, zoneId: home.zoneId, topicId: original.id })
  expect(desktopProjectCatalog(useAppStore.getState()).byZone.get(home.zoneId)?.ownerSpaceId).toBe(topicCategory.spaceId)
  expect(useAppStore.getState().agentComposerDrafts).toEqual(before.agentComposerDrafts)
})

it('keeps summary matches reachable when no project can display the Topic', async () => {
  useAppStore.setState({ topicCategories: [], spaceZoneBindings: {} })
  const open = vi.spyOn(useAppStore.getState(), 'openScratchTopic').mockResolvedValue(true)
  await dom.render(<SpaceTopicsTree workspace={topicWorkspace} query="Shared language" icons={{}} onChangeIcon={vi.fn()} />)
  await dom.click('.space-topic-row')
  expect(open).toHaveBeenCalledWith(original.id, topicWorkspace.id)
})

it('finds distinct Topics with the same name, deduplicates shared Zones and navigates from the Space filter', async () => {
  const before = useAppStore.getState()
  const projects = desktopProjectCatalog(before)
  expect(projects.bySpace.get(spaceId)?.map(item => item.source)).toEqual(['managed', 'directory'])
  expect(projects.bySpace.get(topicCategory.spaceId)?.map(item => item.zoneId)).toEqual([home.zoneId])
  expect(projects.topics).toHaveLength(2)
  const changedSelection = { ...before, sessions: [], workbenchSpaceSelection: null }
  expect(desktopProjectCatalog(changedSelection)).toBe(projects)
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  const open = vi.spyOn(before, 'openScratchTopic').mockResolvedValue(true)
  await dom.render(<SpaceTopicsTree workspace={topicWorkspace} query="Design system" icons={{}} onChangeIcon={vi.fn()} />)
  const rows = dom.container.querySelectorAll<HTMLButtonElement>('.space-topic-row')
  expect(Array.from(rows, row => row.querySelector('strong')?.textContent)).toEqual([original.title, original.title])
  await act(async () => rows[0]!.click())
  expect(open).toHaveBeenCalledWith(original.id, topicWorkspace.id)
  await act(async () => rows[1]!.click())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ workspaceId: folder.id, spaceId, zoneId, topicId: null })
  expect(useAppStore.getState().agentComposerDrafts).toEqual(before.agentComposerDrafts)
  expect(launch).not.toHaveBeenCalled()
})

it('keeps readable directory Topics available when managed discovery fails, without leaking into another project', async () => {
  const before = useAppStore.getState()
  const problem = 'Directory unavailable'
  useAppStore.setState({ scratchTopicSnapshots: { [topicWorkspace.id]: { ...before.scratchTopicSnapshots[topicWorkspace.id]!,
    topics: null, discoveryError: problem, error: problem } }, refreshScratchTopics: vi.fn() })
  await dom.render(<WorkspaceTopicsPanel workspace={topicWorkspace} onRevealDirectory={vi.fn()} categorySpaceId={topicCategory.spaceId} />)
  expect(dom.container.querySelector('[data-zone-id]')).toBeNull()
  await dom.render(<WorkspaceTopicsPanel workspace={topicWorkspace} onRevealDirectory={vi.fn()} />)
  expect(dom.container.textContent).toContain(problem)
  expect(dom.container.textContent).not.toContain('No Topics yet')
  await dom.click('.workspace-topic-entry[data-zone-id]')
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId, zoneId })
})

it('includes a linked managed home in the folder Topics list without granting directory lifecycle actions', async () => {
  useAppStore.setState({ workbenchSpaceSelection: { spaceId, zoneId, workspaceId: folder.id, tabId: null, topicId: null, groupId: null, regionId: null },
    activeWorkspaceId: folder.id, projectTopicViews: { [spaceId]: true } })
  vi.spyOn(api.git, 'worktrees').mockResolvedValue({ kind: 'not-a-git-repository', hostId: folder.hostId,
    workspacePath: folder.path, checkedAt: 1, directories: [] })
  await dom.render(<WorkspaceZonesPanel workspace={folder} onManageWorktrees={vi.fn()} />)
  const rows = Array.from(dom.container.querySelectorAll<HTMLButtonElement>('[data-zone-id]'))
  expect(rows.map(row => row.dataset.zoneId)).toEqual([home.zoneId, zoneId])
  expect(rows[0]?.textContent).toContain(original.title)
  expect(rows[0]?.closest('.workspace-zone-item')?.querySelectorAll('button')).toHaveLength(1)
  await act(async () => rows[0]!.click())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId, zoneId: home.zoneId, topicId: original.id })
})

it('keeps the selected workface and unsent draft when the original binding changes before the click', async () => {
  const before = useAppStore.getState()
  const topic = desktopProjectCatalog(before).byZone.get(zoneId)!
  const focus = vi.spyOn(before, 'executeControl')
  const issue = vi.spyOn(before, 'reportError')
  useAppStore.setState({ spaceZoneBindings: { ...before.spaceZoneBindings,
    [zoneId]: { ...before.spaceZoneBindings[zoneId]!, relations: { [spaceId]: false } } } })
  await openDirectoryTopic(topic)
  expect(focus).not.toHaveBeenCalled()
  expect(issue).toHaveBeenCalled()
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(before.workbenchSpaceSelection)
  expect(useAppStore.getState().agentComposerDrafts).toEqual(before.agentComposerDrafts)
})

it('exposes directory Topic actions in the global list and only within the owning project', async () => {
  const state = useAppStore.getState()
  const directory = state.spaceZoneBindings[zoneId]!
  useAppStore.setState({ spaceZoneBindings: { ...state.spaceZoneBindings, [zoneId]: { ...directory,
    relations: { [spaceId]: true, [topicCategory.spaceId]: true } } } })
  const actions = () => dom.container.querySelectorAll('[aria-label^="Actions for project Topic"]')
  await dom.render(<WorkspaceTopicsPanel workspace={topicWorkspace} onRevealDirectory={vi.fn()} />)
  expect(actions()).toHaveLength(1)
  await dom.render(<WorkspaceTopicsPanel workspace={topicWorkspace} onRevealDirectory={vi.fn()} categorySpaceId={topicCategory.spaceId} />)
  expect(dom.container.querySelector('[data-zone-id]')?.getAttribute('data-zone-id')).toBe(zoneId)
  expect(actions()).toHaveLength(0)
  await dom.render(<WorkspaceTopicsPanel workspace={topicWorkspace} onRevealDirectory={vi.fn()} categorySpaceId={spaceId} />)
  expect(actions()).toHaveLength(1)
})
