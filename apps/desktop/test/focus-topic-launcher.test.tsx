// @vitest-environment happy-dom
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { PMO_TEAMS_TOPIC_ID, scratchTopicDirectoryName, SCRATCH_WORKSPACE_ID, type ScratchTopicSnapshot } from '@agentmux/host/mote-model'
import { createWorkspaceLayout } from '@agentmux/layout'
import { FocusProjectLauncherButton, useFocusProjectLauncher } from '../src/renderer/src/components/FocusProjectLauncher'
import { api } from '../src/renderer/src/lib/api'
import { desktopBindingsFromSpatial, desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { workbenchSelectionCatalog } from '../src/renderer/src/lib/desktop-focus-navigation'
import { deriveFocusCollectionLanes, filterFocusScanLanes, focusTopicContextKey } from '../src/renderer/src/lib/focus-collection-lanes'
import { focusLauncherId, focusLauncherTargets, type FocusLauncherProject } from '../src/renderer/src/lib/focus-project-launcher'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { workspaceProjectId } from '../src/renderer/src/lib/workspace-projects'
import { useAppStore } from '../src/renderer/src/store'
import { directoryIdentity, homeZoneId, workspaceZoneId, type SpaceZoneBindings } from '../src/shared/space-addresses'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
afterEach(() => vi.unstubAllGlobals())
const dom = composerDOM()
const folder = composerConfig.workspaces[0]!
const folderProject = { key: workspaceProjectId(folder), name: folder.name }
const library = { ...folder, id: 'library', name: 'Library', path: folder.path + '/library' }
const librarySpace = workspaceProjectId(library), libraryTopic = '23456789ABCD', libraryZone = projectTopicZoneId(libraryTopic)
const nestedTopic = '23456789ABCE', nestedZone = projectTopicZoneId(nestedTopic)
const libraryProject = { key: librarySpace, name: library.name }
const scratch = { ...folder, id: SCRATCH_WORKSPACE_ID, name: 'Scratch', path: folder.path + '/scratch' }
const category = { categoryId: 'design', hostId: scratch.hostId, title: 'Design', revision: null,
  directoryPath: scratch.path + '/design', spaceId: directoryIdentity(scratch.hostId, scratch.path + '/design') }
function original(key: string, title: string) {
  const id = 'launcher:' + key, directoryPath = scratchTopicDirectoryName(id)
  const path = category.directoryPath + '/' + key
  return { id, directoryPath, title, kind: 'topic' as const, topicPath: directoryPath + '/topic.md', summary: '',
    collaborators: [], physicalDirectoryPath: path, identityDirectoryPath: scratch.path + '/' + directoryPath }
}
const target = original('ranking', 'Search quality'), other = original('index', 'Active index')
const topics: ScratchTopicSnapshot[] = [target, other]
const content = (topic: typeof target) => directoryIdentity(scratch.hostId, topic.identityDirectoryPath)
const address = (topic: typeof target) => ({ spaceId: category.spaceId, zoneId: homeZoneId(content(topic)) })
const bindings: SpaceZoneBindings = Object.fromEntries([target, other].map(topic => [address(topic).zoneId, {
  spaceId: content(topic), workspaceId: scratch.id, topicId: topic.id, contentKind: topic.kind,
  directoryPath: topic.physicalDirectoryPath, relations: { [category.spaceId]: true, ...(topic === target ? { [folderProject.key]: true } : {}) }
}]))
const groupId = 'scratch-pane', regionId = 'active-input'
const active = { ...createWorkbenchTab('active-tab', { kind: 'launcher', regionId, workspaceId: scratch.id }),
  space: address(other), topicId: other.id }
const snapshot = { scope: scratchTopicsScope(scratch), revision: 1, topics, reading: false, error: null }
const request = 'Review search'
function Heading({ project }: { project: FocusLauncherProject }) {
  const launcher = useFocusProjectLauncher(() => true)
  return <><FocusProjectLauncherButton project={project} onOpen={launcher.open} />{launcher.panel}</>
}
function topicProject(items = [other], match?: typeof target) {
  const [lane] = deriveFocusCollectionLanes(items.map(topic => ({ id: topic.id, workspaceId: scratch.id, hostId: scratch.hostId,
    projectId: '', projectWorkspaceId: null, objectKind: 'topic', topicId: topic.id, name: 'Earlier label',
    summary: null, recovery: null, path: topic.identityDirectoryPath, labels: [], activeAgentRefs: [], contextRefs: [{ hostId: scratch.hostId, id: topic.id }] })),
  workbenchSelectionCatalog(useAppStore.getState()), { bindings, categories: [category] })
  expect(lane?.collection?.confirmed).toBe(true)
  const shown = match ? filterFocusScanLanes([lane!], () => true, new Set([focusTopicContextKey(scratch.hostId, match.id)]))[0]! : lane!
  return { key: shown.id, name: shown.name, collection: shown.collection! }
}
async function open(project: FocusLauncherProject) {
  const targets = focusLauncherTargets(project)
  expect(targets.map(item => item.topicId)).toEqual([target.id, other.id])
  const key = focusLauncherId(targets.find(item => item.topicId === target.id)!)
  useLauncherState.getState().setDraft(key, 'prompt', request)
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(other.title)
  await dom.click('[aria-label="New tab location"]')
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(item => item.dataset.value === key)
  await act(async () => option!.click())
  expect(dom.editorText()).toBe(request)
  return key
}
beforeEach(async () => {
  useLauncherState.setState({ drafts: {}, sections: {}, executors: {}, moteTopicId: null })
  useAppStore.setState({ config: { ...composerConfig, workspaces: [scratch, folder, library] }, sessions: [], loading: false,
    mainSurface: 'agents', focusView: 'list', activeWorkspaceId: scratch.id, tabs: { [active.id]: active },
    layouts: { [scratch.id]: createWorkspaceLayout(groupId, [active.id]), [folder.id]: createWorkspaceLayout('folder-pane', []),
      [library.id]: createWorkspaceLayout('library-pane', []) },
    workbenchSpaceSelection: { workspaceId: scratch.id, ...address(other), topicId: other.id, groupId, tabId: active.id, regionId },
    topicCategories: [category], scratchTopicSnapshots: { [scratch.id]: snapshot }, spaceZoneBindings: bindings,
    agentComposerDrafts: { [regionId]: 'Keep active draft' }, detectExecutors: vi.fn(), refreshScratchTopics: vi.fn() })
  const root = await mkdtemp(join(tmpdir(), 'focus-topic-launcher-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }))
  const owner = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const state = useAppStore.getState()
  const base = addProjectTopic(desktopSpatialGraph(state, topics), {
    spaceId: librarySpace, sourceZoneId: workspaceZoneId(librarySpace, library.id), title: target.title, topicId: libraryTopic, expectedRevision: 1
  })
  const graph = addProjectTopic(base, { spaceId: librarySpace, sourceZoneId: workspaceZoneId(librarySpace, library.id),
    title: 'Subdirectory notes', topicId: nestedTopic, expectedRevision: 1 })
  const directoryPath = library.path + '/notes'
  graph.zones.find(zone => zone.zoneId === nestedZone)!.directoryPath = directoryPath
  graph.resources['zone:' + nestedZone] = { spaceId: librarySpace, workspaceId: library.id, directoryPath }
  const projected = desktopBindingsFromSpatial(graph, state.config)
  useAppStore.setState({ spaceZoneBindings: { ...bindings, [libraryZone]: projected[libraryZone]!, [nestedZone]: projected[nestedZone]! } })
  await owner.commit({ expectedRevision: 0, graph })
  vi.spyOn(api.spatial, 'read').mockImplementation(() => owner.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => owner.commit(input))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(input => owner.retainDisplayLabels(input))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => owner.subscribe(listener))
  await initializeSpatialControlFixture(topics)
})

it('offers only an original shared Topic from its multi-project group', () => {
  const project = topicProject([target])
  expect(project.collection.categories.map(item => item.spaceId).sort()).toEqual([category.spaceId, folderProject.key].sort())
  expect(focusLauncherTargets(project).map(item => item.topicId)).toEqual([target.id])
})

it('preserves a selected Topic after a Focus search hides its card', async () => {
  const project = topicProject([other, target], other)
  expect(project.collection.topics.map(item => item.topicId)).toEqual([other.id])
  useAppStore.setState({ workbenchSpaceSelection: selectedHome })
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(target.title)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  await dom.click('[aria-label="New tab location"]')
  expect([...document.querySelectorAll('[role=option]')].map(option => option.textContent)).toEqual([target.title, other.title])
  expect(launch).not.toHaveBeenCalled()
})

const selectedHome = { ...address(target), topicId: target.id, workspaceId: scratch.id, groupId: null, tabId: null, regionId: null }

it.each(['collection', 'folder'] as const)('starts a Topic without a card or Tab from its %s project in the exact original Home', async kind => {
  const project = kind === 'folder' ? folderProject : topicProject([other])
  const selection = { ...selectedHome, spaceId: kind === 'folder' ? folderProject.key : category.spaceId }
  useAppStore.setState({ workbenchSpaceSelection: selection })
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(() => new Promise(() => {}))
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(target.title)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selection)
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
  if (kind === 'folder') {
    const positions = focusLauncherTargets(project)
    expect(positions.map(item => item.zoneId)).toEqual([workspaceZoneId(folderProject.key, folder.id), selectedHome.zoneId])
  }
  await dom.click('.launcher-launch-button')
  await act(async () => vi.waitFor(() => expect(launch, String(useAppStore.getState().error)).toHaveBeenCalledOnce()))
  const input = launch.mock.calls[0]![0]
  expect(input).toMatchObject({ scratchTopicId: target.id, executionWorkspaceId: scratch.id, workspacePath: scratch.path })
  expect(useAppStore.getState().tabs[input.launcher!.tabId]?.space).toEqual({ spaceId: content(target), zoneId: selectedHome.zoneId })
  expect(useAppStore.getState().agentComposerDrafts[regionId]).toBe('Keep active draft')
})

it.each(['collection', 'folder'] as const)('keeps an unavailable selected Home outside the card list until rechecked from the %s project', async kind => {
  const project = kind === 'folder' ? folderProject : topicProject([other])
  const selection = { ...selectedHome, spaceId: kind === 'folder' ? folderProject.key : category.spaceId }
  useAppStore.setState({ workbenchSpaceSelection: selection, scratchTopicSnapshots: { [scratch.id]: { ...snapshot, topics: [other] } } })
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('.launcher-launch-button')).toBeNull()
  expect(dom.container.textContent).toContain('selected Topic location is unconfirmed')
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selection)
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
  expect(launch).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [scratch.id]: snapshot } }))
  await dom.click('.focus-project-launcher__notice button')
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  expect(useAppStore.getState().agentComposerDrafts[regionId]).toBe('Keep active draft')
})

it('keeps a Home displayed in another project when its folder relation is locally unconfirmed', async () => {
  const original = useAppStore.getState().spaceZoneBindings
  const selected = original[selectedHome.zoneId]!
  useAppStore.setState({ workbenchSpaceSelection: selectedHome,
    spaceZoneBindings: { ...original, [selectedHome.zoneId]: { ...selected, relations: { [category.spaceId]: true } } } })
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  await dom.render(<Heading project={folderProject} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('.launcher-launch-button')).toBeNull()
  expect(dom.container.textContent).toContain('selected Topic location is unconfirmed')
  expect(launch).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState({ spaceZoneBindings: original }))
  await dom.click('.focus-project-launcher__notice button')
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selectedHome)
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
})

it('requires both the saved project membership and the current binding for a same-name managed Home', async () => {
  const selected = { ...selectedHome, spaceId: folderProject.key }
  const original = useAppStore.getState().spaceZoneBindings
  const hidden = address(other).zoneId
  const local = { ...original, [hidden]: { ...original[hidden]!, relations: { [folderProject.key]: true } } }
  useAppStore.setState({ workbenchSpaceSelection: selected, spaceZoneBindings: local,
    scratchTopicSnapshots: { [scratch.id]: { ...snapshot, topics: [target, { ...other, title: target.title }] } } })
  const targets = focusLauncherTargets(folderProject)
  expect(targets.map(item => item.zoneId)).toEqual([workspaceZoneId(folderProject.key, folder.id), selected.zoneId])
  const key = focusLauncherId(targets.find(item => item.zoneId === selected.zoneId)!)
  useLauncherState.getState().setDraft(key, 'prompt', request)
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  await dom.render(<Heading project={folderProject} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.editorText()).toBe(request)
  const changed = { ...local, [selected.zoneId]: { ...original[selected.zoneId]!, relations: { [category.spaceId]: true } } }
  await act(async () => useAppStore.setState({ spaceZoneBindings: changed }))
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(true)
  expect(useLauncherState.getState().drafts[key]?.prompt).toBe(request)
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
  expect(launch).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState({ spaceZoneBindings: original }))
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(false)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
})

it('Focus project + shows the original Topic before a Tab exists and sends the exact Topic through the real Store', async () => {
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(() => new Promise(() => {}))
  const place = vi.spyOn(useAppStore.getState(), 'openLauncher')
  await open(topicProject())
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(target.title)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
  expect(place).not.toHaveBeenCalled()
  await dom.click('.launcher-launch-button')
  expect(place).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: scratch.id, topicId: target.id,
    zoneId: address(target).zoneId, tabGroupId: groupId, reveal: false }))
  await act(async () => vi.waitFor(() => expect(launch, String(useAppStore.getState().error)).toHaveBeenCalledOnce()))
  const input = launch.mock.calls[0]![0]
  expect(input).toMatchObject({ scratchTopicId: target.id, executionWorkspaceId: scratch.id, workspacePath: scratch.path, prompt: request })
  const state = useAppStore.getState()
  expect(state.tabs[input.launcher!.tabId]).toMatchObject({ topicId: target.id, space: { spaceId: content(target), zoneId: address(target).zoneId } })
  expect(state.tabs[active.id]).toEqual(active)
  expect(state.agentComposerDrafts[regionId]).toBe('Keep active draft')
})

it('does not fall back to an unrelated active Topic when the original directory can no longer be confirmed', async () => {
  const place = vi.spyOn(useAppStore.getState(), 'openLauncher')
  const key = await open(topicProject())
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [scratch.id]: { ...snapshot, revision: 2, topics: [other] } } }))
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(true)
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(target.title)
  expect(place).not.toHaveBeenCalled()
  expect(useLauncherState.getState().drafts[key]?.prompt).toBe(request)
})

it('disables Agent launch and file access while the original Topic directory is unconfirmed', async () => {
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  const choose = vi.spyOn(api.ui, 'chooseFiles').mockResolvedValue([target.physicalDirectoryPath + '/result.md'])
  const key = await open(topicProject())
  await act(async () => useAppStore.setState({
    scratchTopicSnapshots: { [scratch.id]: { ...snapshot, revision: 2, topics: [{ ...target, readError: 'Directory unavailable' }, other] } }
  }))
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(true)
  await dom.click('[aria-label="Reference files for the Agent"]')
  expect(choose).not.toHaveBeenCalled()
  expect(launch).not.toHaveBeenCalled()
  expect(dom.container.textContent).toContain('project file Workspace is unconfirmed')
  expect(useLauncherState.getState().drafts[key]?.prompt).toBe(request)
})

it('keeps the ordinary project location independent of the active Topic', async () => {
  const root = focusLauncherTargets(folderProject).find(item => item.zoneId === workspaceZoneId(folderProject.key, folder.id))!
  useLauncherState.getState().setDraft(focusLauncherId(root), 'prompt', request)
  await dom.render(<Heading project={folderProject} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.editorText()).toBe(request)
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(folder.name)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(folder.path)
})

it('choosing a second Topic in the same pane changes both the location picker and the effective directory', async () => {
  await dom.render(<Heading project={topicProject([other, target])} />)
  await dom.click('.focus-project-launcher-button')
  const selector = '[aria-label="New tab location"]'
  expect(dom.container.querySelector(selector)?.textContent).toContain(other.title)
  await dom.click(selector)
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role=option]')].find(item => item.textContent?.includes(target.title))
  expect(option).toBeDefined()
  await act(async () => option!.click())
  expect(dom.container.querySelector(selector)?.textContent).toContain(target.title)
  expect(dom.container.querySelector(selector)?.textContent).not.toContain(other.title)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
})

it('keeps the original request when the same Zone switches Topic during Mote preparation', async () => {
  const openMote = vi.fn()
  useAppStore.setState({ openScratchTopic: openMote })
  const key = await open(topicProject())
  const ensure = vi.spyOn(api.scratch, 'ensureMote').mockImplementation(async () => {
    const { zoneId } = address(target)
    useAppStore.setState({ spaceZoneBindings: { ...bindings, [zoneId]: { ...bindings[zoneId]!, topicId: other.id } } })
    return { ...target, id: PMO_TEAMS_TOPIC_ID, kind: 'mote' }
  })
  await dom.click('.launcher-mote__create')
  expect(ensure).toHaveBeenCalledOnce()
  expect(openMote).not.toHaveBeenCalled()
  expect(dom.container.textContent).toContain('Your draft is kept')
  await dom.click('.launcher-launch-button')
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
  expect(useLauncherState.getState().drafts[key]?.prompt).toBe(request)
})

it('preserves the captured path and rejects a moved Topic instead of silently using its new directory', async () => {
  const ensure = vi.spyOn(api.scratch, 'ensureMote')
  const key = await open(topicProject())
  const moved = { ...target, physicalDirectoryPath: target.physicalDirectoryPath + '-moved' }
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [scratch.id]: { ...snapshot, revision: 2, topics: [moved, other] } } }))
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  await dom.click('.launcher-mote__create')
  expect(ensure).not.toHaveBeenCalled()
  await dom.click('.launcher-launch-button')
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
  expect(useLauncherState.getState().drafts[key]?.prompt).toBe(request)
})

it('uses the selected Topic and physical directory in a creation handoff to the original Mote', async () => {
  const mote = { ...createWorkbenchTab('mote', { kind: 'launcher', regionId: 'mote-input', workspaceId: scratch.id }), topicId: PMO_TEAMS_TOPIC_ID }
  const launch = vi.fn().mockResolvedValue(undefined)
  useAppStore.setState({ tabs: { [active.id]: active, [mote.id]: mote },
    layouts: { ...useAppStore.getState().layouts, [scratch.id]: createWorkspaceLayout(groupId, [active.id, mote.id]) },
    openScratchTopic: vi.fn().mockResolvedValue(undefined), launchAgent: launch })
  vi.spyOn(api.scratch, 'ensureMote').mockResolvedValue({ ...target, id: mote.topicId, kind: 'mote' })
  const key = await open(topicProject())
  await dom.click('.launcher-mote__create')
  expect(launch).toHaveBeenCalledWith('codex', expect.stringContaining(target.physicalDirectoryPath), groupId,
    { tabId: mote.id, regionId: 'mote-input' })
  expect(launch.mock.calls[0]![1]).toContain(target.title)
  expect(useLauncherState.getState().drafts[key]?.prompt).toBe(request)
})


it('a replacement Topic at the same address cannot assume an open handoff', async () => {
  const project = topicProject([other, target])
  const original = focusLauncherTargets(project).find(item => item.topicId === other.id)!
  const key = focusLauncherId(original)
  useLauncherState.getState().setDraft(key, 'prompt', request)
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  const ensure = vi.spyOn(api.scratch, 'ensureMote')
  const { zoneId } = address(other)
  await act(async () => useAppStore.setState({
    spaceZoneBindings: { ...bindings, [zoneId]: { ...bindings[zoneId]!, topicId: target.id } },
    scratchTopicSnapshots: { [scratch.id]: { ...snapshot, revision: 2, topics: [{ ...other, id: target.id }] } }
  }))
  // A local replacement is unconfirmed until the original Core descriptor changes too.
  expect(focusLauncherTargets(project)).toEqual([])
  await useAppStore.getState().refreshSpatialState()
  const current = (await api.spatial.read())!
  current.graph.resources['zone:' + zoneId] = { spaceId: content(other), workspaceId: scratch.id,
    contentKind: 'topic', topicId: target.id, directoryPath: other.physicalDirectoryPath }
  await act(async () => {
    await api.spatial.commit({ expectedRevision: current.revision, graph: current.graph })
    await useAppStore.getState().refreshSpatialState()
  })
  const replacements = focusLauncherTargets(project)
  expect(replacements.map(focusLauncherId)).toEqual([key])
  expect(replacements[0]!.topicId).toBe(target.id)
  await dom.click('.launcher-mote__create')
  expect(ensure).not.toHaveBeenCalled()
  expect(dom.container.textContent).toContain('Your draft is kept')
  expect(useLauncherState.getState().drafts[key]?.prompt).toBe(request)
})

it('looks up Collection members without rescanning unrelated Topic snapshots for every missing member', () => {
  const project = topicProject()
  const unrelated = Array.from({ length: 128 }, (_, i) => original('other-' + i, 'Unrelated'))
  const missing = unrelated.map((_, i) => ({ ...project.collection.topics[0]!, topicId: 'missing-' + i }))
  let visits = 0
  const observed = new Proxy([...unrelated, ...topics], {
    get(items, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) visits++
      return Reflect.get(items, key, receiver)
    }
  })
  useAppStore.setState({ scratchTopicSnapshots: { [scratch.id]: { ...snapshot, topics: observed } } })
  const targets = focusLauncherTargets({ ...project, collection: { ...project.collection, topics: [...missing, ...project.collection.topics] } })
  expect(targets.map(item => item.topicId)).toEqual([target.id, other.id])
  expect(visits).toBe(observed.length)
})

async function chooseLibraryTopic() {
  const candidates = focusLauncherTargets(libraryProject)
  expect(candidates.map(item => item.zoneId)).toEqual([workspaceZoneId(librarySpace, library.id), libraryZone])
  const key = focusLauncherId(candidates[1]!)
  useLauncherState.getState().setDraft(key, 'prompt', request)
  await dom.render(<Heading project={libraryProject} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(library.name)
  await dom.click('[aria-label="New tab location"]')
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(item => item.textContent?.includes(target.title))
  await act(async () => option!.click())
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(target.title)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(library.path)
  expect(dom.editorText()).toBe(request)
  return key
}

it('launches a directory Topic from its project heading in the original Zone without borrowing a Scratch Topic', async () => {
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(() => new Promise(() => {}))
  await chooseLibraryTopic()
  await dom.click('.launcher-launch-button')
  await act(async () => vi.waitFor(() => expect(launch, String(useAppStore.getState().error)).toHaveBeenCalledOnce()))
  const input = launch.mock.calls[0]![0]
  expect(input).toMatchObject({ executionWorkspaceId: library.id, workspacePath: library.path, prompt: request })
  expect(input.scratchTopicId).toBeUndefined()
  const state = useAppStore.getState()
  expect(state.tabs[input.launcher!.tabId]?.space).toEqual({ spaceId: librarySpace, zoneId: libraryZone })
  expect(state.tabs[active.id]).toEqual(active)
  expect(state.agentComposerDrafts[regionId]).toBe('Keep active draft')
})

it('keeps a directory draft when its binding disappears and does not switch to the project root', async () => {
  useAppStore.setState({ workbenchSpaceSelection: { spaceId: librarySpace, workspaceId: library.id, zoneId: libraryZone,
    tabId: null, regionId: null, groupId: null, topicId: null } })
  const candidate = focusLauncherTargets(libraryProject).find(item => item.zoneId === libraryZone)!
  const key = focusLauncherId(candidate)
  useLauncherState.getState().setDraft(key, 'prompt', request)
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  await dom.render(<Heading project={libraryProject} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.editorText()).toBe(request)
  const previous = useAppStore.getState().spaceZoneBindings
  await act(async () => useAppStore.setState({ spaceZoneBindings: { ...previous, [libraryZone]: { ...previous[libraryZone]!, relations: {} } } }))
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(true)
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(target.title)
  expect(launch).not.toHaveBeenCalled()
  expect(useLauncherState.getState().drafts[key]?.prompt).toBe(request)
  await act(async () => useAppStore.setState({ spaceZoneBindings: previous }))
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(false)
})

it('rechecks a directory Topic after the input handshake before sending the launch', async () => {
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  const storeLaunch = vi.spyOn(useAppStore.getState(), 'launchAgent')
  const report = vi.spyOn(useAppStore.getState(), 'reportError')
  const key = await chooseLibraryTopic()
  vi.spyOn(api.sessions, 'readInputEpoch').mockImplementationOnce(async () => {
    const config = useAppStore.getState().config!
    useAppStore.setState({ config: { ...config, workspaces: config.workspaces.map(workspace => workspace.id === library.id ?
      { ...workspace, path: folder.path } : workspace) } })
    return null
  })
  await dom.click('.launcher-launch-button')
  expect(storeLaunch).toHaveBeenCalledOnce()
  await expect(storeLaunch.mock.results[0]!.value).rejects.toThrow('original Topic directory')
  const placement = useLauncherState.getState().drafts[key]?.focusProject?.placement
  expect(placement).toBeDefined()
  expect(report).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({
    lifecycle: { step: 'launch', tabId: placement!.tabId, regionId: placement!.regionId }
  }))
  expect(launch).not.toHaveBeenCalled()
  expect(useLauncherState.getState().drafts[key]?.prompt).toBe(request)
})

it('requires an explicit choice when the selected managed Topic is unavailable and one sibling is still confirmed', async () => {
  const project = topicProject([other, target])
  useAppStore.setState({ scratchTopicSnapshots: { [scratch.id]: { ...snapshot, topics: [target] } } })
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('.launcher-launch-button')).toBeNull()
  expect(dom.container.textContent).toContain('selected Topic location is unconfirmed')
  await dom.click('[aria-label="New tab location"]')
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(item => item.textContent?.includes(target.title))
  await act(async () => option!.click())
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(target.title)
})

it('preserves a selected subdirectory Topic without silently launching in its parent Workspace', async () => {
  const selected = { spaceId: librarySpace, workspaceId: library.id, zoneId: nestedZone,
    tabId: null, regionId: null, groupId: null, topicId: null }
  useAppStore.setState({ workbenchSpaceSelection: selected })
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  await dom.render(<Heading project={libraryProject} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.textContent).toContain('Open the exact directory as a project')
  expect(dom.container.querySelector('.launcher-launch-button')).toBeNull()
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selected)
  expect(launch).not.toHaveBeenCalled()
  await dom.click('[aria-label="New tab location"]')
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(item => item.textContent?.includes(target.title))
  await act(async () => option!.click())
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(target.title)
})
