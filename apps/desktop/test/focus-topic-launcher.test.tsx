// @vitest-environment happy-dom
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, useRef } from 'react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { PMO_TEAMS_TOPIC_ID, scratchTopicDirectoryName, SCRATCH_WORKSPACE_ID, type ScratchTopicSnapshot } from '@agentmux/host/mote-model'
import { createWorkspaceLayout } from '@agentmux/layout'
import { FocusWorkfaces } from '../src/renderer/src/components/FocusWorkfaces'
import { FocusProjectLanes } from '../src/renderer/src/components/FocusProjectLanes'
import { FocusProjectLauncherButton, useFocusProjectLauncher } from '../src/renderer/src/components/FocusProjectLauncher'
import { api } from '../src/renderer/src/lib/api'
import { desktopBindingsFromSpatial, desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { workbenchSelectionCatalog } from '../src/renderer/src/lib/desktop-focus-navigation'
import { deriveFocusCollectionLanes, filterFocusScanLanes, focusScanProjectSpaceIds, focusTopicContextKey } from '../src/renderer/src/lib/focus-collection-lanes'
import { defaultFocusLauncherTarget, focusLauncherId, focusLauncherTargets, type FocusLauncherProject } from '../src/renderer/src/lib/focus-project-launcher'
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
const folderSpace = workspaceProjectId(folder)
const folderProject = { spaceIds: [folderSpace], name: folder.name }
const checkout = { ...folder, id: 'feature', name: 'Feature', path: folder.path + '/feature', repoPath: folder.path,
  branch: 'feature', kind: 'worktree' as const }
const library = { ...folder, id: 'library', name: 'Library', path: folder.path + '/library' }
const librarySpace = workspaceProjectId(library), libraryTopic = '23456789ABCD', libraryZone = projectTopicZoneId(libraryTopic)
const nestedTopic = '23456789ABCE', nestedZone = projectTopicZoneId(nestedTopic)
const libraryProject = { spaceIds: [librarySpace], name: library.name }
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
const roadmap = { ...original('roadmap', 'Roadmap'), summary: 'Plans for the next iteration' }
const topics: ScratchTopicSnapshot[] = [target, other, roadmap]
const content = (topic: typeof target) => directoryIdentity(scratch.hostId, topic.identityDirectoryPath)
const address = (topic: typeof target) => ({ spaceId: category.spaceId, zoneId: homeZoneId(content(topic)) })
const bindings: SpaceZoneBindings = Object.fromEntries([target, other, roadmap].map(topic => [address(topic).zoneId, {
  spaceId: content(topic), workspaceId: scratch.id, topicId: topic.id, contentKind: topic.kind,
  directoryPath: topic.physicalDirectoryPath,
  relations: { ...(topic !== roadmap ? { [category.spaceId]: true } : {}), ...(topic !== other ? { [folderSpace]: true } : {}) }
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
function TabBoard({ confirmed = true }: { confirmed?: boolean }) {
  const launcher = useFocusProjectLauncher(() => true)
  const state = useAppStore.getState()
  return <><FocusWorkfaces catalog={workbenchSelectionCatalog(state)} workspaces={state.config!.workspaces}
    content={{ bindings: state.spaceZoneBindings, categories: confirmed ? state.topicCategories : [] }}
    onLaunch={launcher.open} onOpen={() => {}} filter={{ query: '', kinds: [] }}
    scrollTop={useRef(0)} directoryIssue={null} currentReference={null} />{launcher.panel}</>
}
function FilteredBoard() {
  const launcher = useFocusProjectLauncher(() => true)
  return <><FocusProjectLanes lanes={[topicHeading([roadmap])]} selectedProjectKey="all" onSelect={() => {}}
    onLaunch={launcher.open} renderLane={(_, heading) => heading} />{launcher.panel}</>
}
function topicHeading(items = [other], match?: typeof target) {
  const [lane] = deriveFocusCollectionLanes(items.map(topic => ({ id: topic.id, workspaceId: scratch.id, hostId: scratch.hostId,
    projectId: '', projectWorkspaceId: null, objectKind: 'topic', topicId: topic.id, name: 'Earlier label',
    summary: null, recovery: null, path: topic.identityDirectoryPath, labels: [], activeAgentRefs: [], contextRefs: [{ hostId: scratch.hostId, id: topic.id }] })),
  workbenchSelectionCatalog(useAppStore.getState()), { bindings, categories: [category] })
  expect(lane?.collection?.confirmed).toBe(true)
  const shown = match ? filterFocusScanLanes([lane!], () => true, new Set([focusTopicContextKey(scratch.hostId, match.id)]))[0]! : lane!
  return shown
}
function topicProject(items = [other], match?: typeof target) {
  const lane = topicHeading(items, match)
  return { spaceIds: focusScanProjectSpaceIds(lane), name: lane.name }
}
async function open(project: FocusLauncherProject) {
  const targets = focusLauncherTargets(project)
  expect(targets.map(item => item.topicId)).toEqual([target.id, other.id])
  const key = focusLauncherId(targets.find(item => item.topicId === target.id)!)
  useLauncherState.getState().setDraft(key, 'prompt', request)
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(other.title)
  await chooseOption('New tab location', key)
  expect(dom.editorText()).toBe(request)
  return key
}

// The real spatial commit precedes dispatch. Observe the boundary directly
// and hold its reply while checking the exact request and the original Tab.
function holdLaunch() {
  let notify!: () => void
  const dispatched = new Promise<void>(resolve => { notify = resolve })
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(() => {
    notify()
    return new Promise(() => {})
  })
  return { launch, dispatched }
}

beforeEach(async () => {
  useLauncherState.setState({ drafts: {}, sections: {}, executors: {}, moteTopicId: null })
  useAppStore.setState({ config: { ...composerConfig, workspaces: [scratch, folder, checkout, library] }, sessions: [], loading: false,
    mainSurface: 'agents', focusView: 'list', activeWorkspaceId: scratch.id, tabs: { [active.id]: active },
    layouts: { [scratch.id]: createWorkspaceLayout(groupId, [active.id]), [folder.id]: createWorkspaceLayout('folder-pane', []),
      [checkout.id]: createWorkspaceLayout('checkout-pane', []), [library.id]: createWorkspaceLayout('library-pane', []) },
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

it('offers the same original knowledge project and its sibling Topics from Tabs', async () => {
  await dom.render(<TabBoard />)
  const project = dom.container.querySelector('[data-focus-workface-tab]')!.closest('[data-focus-workface-project]')!
  expect(project.querySelector('header strong')?.textContent).toBe(category.title)
  await dom.click(`[aria-label="New Agent · ${category.title}"]`)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(other.physicalDirectoryPath)
  expect(dom.container.querySelector('[aria-label="New Topic"]')).toBeTruthy()
  const first = focusLauncherTargets(topicProject()).find(item => item.topicId === target.id)!
  expect(await chooseOption('New tab location', focusLauncherId(first))).toBe(2)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
})

it('keeps unconfirmed Tabs visible without guessing a project and preserves the empty folder launch', async () => {
  await dom.render(<TabBoard confirmed={false} />)
  const project = dom.container.querySelector('[data-focus-workface-tab]')!.closest('[data-focus-workface-project]')!
  expect(project.querySelector('.focus-project-launcher-button')).toBeNull()
  await dom.click(`[aria-label="New Agent · ${folder.name}"]`)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(folder.path)
})

it('keeps a single directory project heading for a managed Topic in Tabs even without a saved owner', async () => {
  const tab = { ...active, space: { ...address(roadmap), spaceId: folderSpace }, topicId: roadmap.id }
  useAppStore.setState({ tabs: { [active.id]: tab }, workbenchSpaceSelection: null })
  await dom.render(<TabBoard />)
  const triggers = dom.container.querySelectorAll(`[aria-label="New Agent · ${folder.name}"]`)
  expect(triggers).toHaveLength(1)
  expect(triggers[0]?.closest('[data-focus-workface-project]')?.getAttribute('data-focus-workface-project')).toBe(folderSpace)
  expect(triggers[0]?.closest('[data-focus-workface-project]')?.querySelector('[data-focus-workface-tab]')).toBeTruthy()
})

it.each([false, true])('uses the full shared Topic intersection in Tabs with a default owner %s', async owner => {
  const shared = { ...active, space: address(target), topicId: target.id }
  const zone = address(target).zoneId
  useAppStore.setState({ tabs: { [active.id]: shared }, workbenchSpaceSelection: selectedHome,
    spaceZoneBindings: owner ? { ...bindings, [zone]: { ...bindings[zone]!, ownerSpaceId: folderSpace } } : bindings })
  await dom.render(<TabBoard />)
  const project = dom.container.querySelector('[data-focus-workface-tab]')!.closest('[data-focus-workface-project]')!
  const name = topicProject([target]).name
  expect(project.querySelector('header strong')?.textContent).toBe(name)
  await dom.click(`[aria-label="New Agent · ${name}"]`)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  expect(dom.container.querySelector('[aria-label="New Topic"]')).toBeNull()
  expect(dom.container.querySelector('[aria-label="New tab location"]')).toBeNull()
})

it('keeps the root, worktrees and all original Topics when only a Topic heading remains visible', async () => {
  const project = topicProject([roadmap])
  expect(project.spaceIds).toEqual(folderProject.spaceIds)
  const targets = focusLauncherTargets(project)
  expect(targets.map(focusLauncherId)).toEqual(focusLauncherTargets(folderProject).map(focusLauncherId))
  expect(targets.find(item => item.topicId === roadmap.id)?.context).toMatchObject({
    label: roadmap.title, iconKey: content(roadmap), summary: roadmap.summary
  })
  expect(targets.find(item => item.topicId === target.id)?.path).toBe(target.physicalDirectoryPath)
  const checkoutTarget = targets.find(item => item.workspaceId === checkout.id)!
  expect(checkoutTarget.path).toBe(checkout.path)
  const root = targets.find(item => item.workspaceId === folder.id)
  expect(defaultFocusLauncherTarget(project, targets)).toBe(root)
  useAppStore.setState({ workbenchSpaceSelection: { spaceId: folderSpace, workspaceId: checkout.id, groupId: checkoutTarget.groupId,
    zoneId: checkoutTarget.zoneId, tabId: null, regionId: null, topicId: null } })
  await dom.render(<FilteredBoard />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(checkout.path)
  await dom.click('[aria-label="New tab location"]')
  const options = [...document.querySelectorAll<HTMLElement>('[role=option]')]
  const folderRow = options.find(item => item.dataset.value === focusLauncherId(root!))
  expect(folderRow?.textContent).toContain(folder.name)
  expect(folderRow?.querySelector('.focus-launch-pane__cell')).toBeNull()
  expect(options.find(item => item.textContent?.includes(roadmap.title))?.textContent).toContain(roadmap.summary)
})

it('never promotes an unconfirmed or cross-Host membership into a project destination', () => {
  const lane = topicHeading([roadmap])
  const original = lane.collection!
  for (const collection of [{ ...original, confirmed: false },
    { ...original, categories: original.categories.map(category => ({ ...category, hostId: 'elsewhere' })) }]) {
    const spaceIds = focusScanProjectSpaceIds({ ...lane, collection })
    expect(spaceIds).toEqual([])
    expect(focusLauncherTargets({ name: folder.name, spaceIds })).toEqual([])
  }
})

it('does not choose a sibling Topic just because its pane is active', () => {
  const project = topicProject()
  useAppStore.setState({ workbenchSpaceSelection: null })
  const targets = focusLauncherTargets(project)
  expect(targets).toHaveLength(2)
  expect(defaultFocusLauncherTarget(project, targets)).toBeUndefined()
})

async function recheckLocations() {
  const original = useAppStore.getState().refreshSpatialState
  const refresh = vi.fn(original)
  useAppStore.setState({ refreshSpatialState: refresh })
  try {
    const retry = [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Check project locations')!
    await act(async () => {
      retry.click()
      await refresh.mock.results[0]?.value
    })
    expect(refresh).toHaveBeenCalledOnce()
  } finally {
    useAppStore.setState({ refreshSpatialState: original })
  }
}

async function chooseOption(label: string, key: string) {
  await dom.click(`[aria-label="${label}"]`)
  const buttons = [...document.querySelectorAll<HTMLElement>('[role=option]')]
  const option = buttons.find(item => item.dataset.value === key)
  expect(option).toBeDefined()
  await act(async () => option!.click())
  return buttons.length
}

it('edits a project draft before choosing a Topic and keeps the chosen and sibling drafts independent', async () => {
  const project = topicProject()
  useAppStore.setState({ workbenchSpaceSelection: null })
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  const location = 'New tab location'
  const destinations = focusLauncherTargets(project)
  const first = focusLauncherId(destinations.find(item => item.topicId === target.id)!)
  const second = focusLauncherId(destinations.find(item => item.topicId === other.id)!)
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('[aria-label="New tab location"]')?.textContent).toContain('Choose a Topic')
  const input = dom.editor() as HTMLElement & { editor: import('@tiptap/core').Editor }
  expect(input.getAttribute('contenteditable')).toBe('true')
  await act(async () => { input.editor.commands.insertContent(request) })
  expect(dom.editorText()).toBe(request)
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(true)
  await dom.press('Enter', { ctrlKey: true })
  expect(launch).not.toHaveBeenCalled()
  await chooseOption(location, first)
  expect(dom.editorText()).toBe(request)
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(false)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  await chooseOption(location, second)
  expect(dom.editorText()).toBe('')
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(other.physicalDirectoryPath)
  expect(useLauncherState.getState().drafts[first]?.prompt).toBe(request)
  expect(useLauncherState.getState().drafts[second]?.prompt).toBeFalsy()
  await chooseOption(location, first)
  expect(dom.editorText()).toBe(request)
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
  expect(useAppStore.getState().agentComposerDrafts[regionId]).toBe('Keep active draft')
  expect(launch).not.toHaveBeenCalled()
})

it('shows a Topic once and launches in the explicitly chosen non-active pane', async () => {
  const project = topicProject()
  const added = 'secondary-pane'
  const layout = createWorkspaceLayout(groupId, [active.id])
  const peer = createWorkspaceLayout(added, [])
  layout.root = { type: 'split', direction: 'horizontal', ratio: 0.5, first: layout.root, second: peer.root }
  layout.groups.push(...peer.groups)
  await useAppStore.getState().refreshSpatialState()
  const current = (await api.spatial.read())!
  current.graph.layouts[scratch.id] = layout
  await api.spatial.commit({ expectedRevision: current.revision, graph: current.graph })
  await useAppStore.getState().refreshSpatialState()
  useAppStore.setState(state => ({ layouts: { ...state.layouts, [scratch.id]: layout } }))
  const [first, second] = focusLauncherTargets(project).filter(item => item.topicId === target.id)
  expect(first?.groupId).toBe(groupId)
  expect(second?.groupId).toBe(added)
  const { launch, dispatched } = holdLaunch()
  const place = vi.spyOn(useAppStore.getState(), 'openLauncher')
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(await chooseOption('New tab location', focusLauncherId(first!))).toBe(2)
  expect(await chooseOption('Topic pane', focusLauncherId(second!))).toBe(2)
  expect(dom.container.querySelector('[aria-label="Topic pane"]')?.textContent).toContain(second!.paneLabel)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  await dom.click('.launcher-launch-button')
  expect(place).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: scratch.id, topicId: target.id,
    zoneId: address(target).zoneId, tabGroupId: added, reveal: false }))
  await act(async () => { await dispatched })
  expect(launch, String(useAppStore.getState().error)).toHaveBeenCalledOnce()
  expect(launch.mock.calls[0]![0].scratchTopicId).toBe(target.id)
})

it('offers only an original shared Topic from its multi-project group', () => {
  const project = topicProject([target])
  expect(project.spaceIds).toEqual([category.spaceId, folderSpace].sort())
  expect(focusLauncherTargets(project).map(item => item.topicId)).toEqual([target.id])
})

it('preserves a selected Topic after a Focus search hides its card', async () => {
  const project = topicProject([other, target], other)
  expect(topicHeading([other, target], other).collection!.topics.map(item => item.topicId)).toEqual([other.id])
  useAppStore.setState({ workbenchSpaceSelection: selectedHome, spaceObjectIcons: { [content(target)]: 'rocket' } })
  const discover = vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(target.title)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  await dom.click('[aria-label="New tab location"]')
  const options = [...document.querySelectorAll('[role=option]')]
  expect(options.map(option => option.textContent)).toEqual([target.title, other.title])
  expect(options[0]?.querySelector('[data-space-icon-kind="topic"]')?.getAttribute('data-space-icon')).toBe('rocket')
  expect(options[1]?.querySelector('[data-space-icon-kind="topic"] svg')).toBeTruthy()
  expect(document.querySelector('[role=option] .focus-launch-pane__cell')).toBeNull()
  expect(discover).not.toHaveBeenCalled()
  expect(launch).not.toHaveBeenCalled()
})

const selectedHome = { ...address(target), topicId: target.id, workspaceId: scratch.id, groupId: null, tabId: null, regionId: null }

it.each(['knowledge', 'folder'] as const)('starts a Topic without a card or Tab from its %s project in the exact original Home', async kind => {
  const project = kind === 'folder' ? folderProject : topicProject([other])
  const selection = { ...selectedHome, spaceId: kind === 'folder' ? folderSpace : category.spaceId }
  useAppStore.setState({ workbenchSpaceSelection: selection })
  const { launch, dispatched } = holdLaunch()
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(target.title)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selection)
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
  if (kind === 'folder') {
    const positions = focusLauncherTargets(project)
    expect(positions.map(item => item.zoneId).sort()).toEqual([
      workspaceZoneId(folderSpace, folder.id), workspaceZoneId(folderSpace, checkout.id), selectedHome.zoneId, address(roadmap).zoneId
    ].sort())
  }
  await dom.click('.launcher-launch-button')
  await act(async () => { await dispatched })
  expect(launch, String(useAppStore.getState().error)).toHaveBeenCalledOnce()
  const input = launch.mock.calls[0]![0]
  expect(input).toMatchObject({ scratchTopicId: target.id, executionWorkspaceId: scratch.id, workspacePath: scratch.path })
  expect(useAppStore.getState().tabs[input.launcher!.tabId]?.space).toEqual({ spaceId: content(target), zoneId: selectedHome.zoneId })
  expect(useAppStore.getState().agentComposerDrafts[regionId]).toBe('Keep active draft')
})

it.each(['knowledge', 'folder'] as const)('keeps an unavailable selected Home outside the card list until rechecked from the %s project', async kind => {
  const project = kind === 'folder' ? folderProject : topicProject([other])
  const selection = { ...selectedHome, spaceId: kind === 'folder' ? folderSpace : category.spaceId }
  useAppStore.setState({ workbenchSpaceSelection: selection, scratchTopicSnapshots: { [scratch.id]: { ...snapshot, topics: [other] } } })
  const launch = vi.spyOn(api.sessions, 'launchAgent')
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(true)
  expect(dom.container.textContent).toContain('selected Topic location is unconfirmed')
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selection)
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
  expect(launch).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: { [scratch.id]: snapshot } }))
  await recheckLocations()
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
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(true)
  expect(dom.container.textContent).toContain('selected Topic location is unconfirmed')
  expect(launch).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState({ spaceZoneBindings: original }))
  await recheckLocations()
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selectedHome)
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
})

it('requires both the saved project membership and the current binding for a same-name managed Home', async () => {
  const selected = { ...selectedHome, spaceId: folderSpace }
  const original = useAppStore.getState().spaceZoneBindings
  const hidden = address(other).zoneId
  const local = { ...original, [hidden]: { ...original[hidden]!, relations: { [folderSpace]: true } } }
  useAppStore.setState({ workbenchSpaceSelection: selected, spaceZoneBindings: local,
    scratchTopicSnapshots: { [scratch.id]: { ...snapshot, topics: [target, { ...other, title: target.title }] } } })
  const targets = focusLauncherTargets(folderProject)
  expect(targets.map(item => item.zoneId).sort()).toEqual([
    workspaceZoneId(folderSpace, folder.id), workspaceZoneId(folderSpace, checkout.id), selected.zoneId
  ].sort())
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
  const { launch, dispatched } = holdLaunch()
  const place = vi.spyOn(useAppStore.getState(), 'openLauncher')
  await open(topicProject())
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(target.title)
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(target.physicalDirectoryPath)
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
  expect(place).not.toHaveBeenCalled()
  await dom.click('.launcher-launch-button')
  expect(place).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: scratch.id, topicId: target.id,
    zoneId: address(target).zoneId, tabGroupId: groupId, reveal: false }))
  await act(async () => { await dispatched })
  expect(launch, String(useAppStore.getState().error)).toHaveBeenCalledOnce()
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
  const root = focusLauncherTargets(folderProject).find(item => item.zoneId === workspaceZoneId(folderSpace, folder.id))!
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
  expect(replacements).toHaveLength(1)
  const replacementKey = focusLauncherId(replacements[0]!)
  expect(replacementKey).not.toBe(key)
  expect(replacements[0]!.topicId).toBe(target.id)
  await dom.click('.launcher-mote__create')
  expect(ensure).not.toHaveBeenCalled()
  expect(dom.container.textContent).toContain('Your draft is kept')
  expect(useLauncherState.getState().drafts[key]?.prompt).toBe(request)
  await dom.click('[aria-label="Return to previous Focus workface"]')
  await act(async () => useAppStore.setState({ workbenchSpaceSelection: null }))
  await dom.click('.focus-project-launcher-button')
  expect(dom.editorText()).toBe('')
  await act(async () => { agentEditor().commands.insertContent('New input') })
  expect(useLauncherState.getState().drafts[replacementKey]?.prompt).toBe('New input')
  expect(useLauncherState.getState().drafts[key]?.prompt).toBe(request)
})

it('looks up project members without rescanning unrelated Topic snapshots for each candidate', () => {
  const project = topicProject()
  const unrelated = Array.from({ length: 128 }, (_, i) => original('other-' + i, 'Unrelated'))
  let visits = 0
  const observed = new Proxy([...unrelated, ...topics], {
    get(items, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) visits++
      return Reflect.get(items, key, receiver)
    }
  })
  useAppStore.setState({ scratchTopicSnapshots: { [scratch.id]: { ...snapshot, topics: observed } } })
  const targets = focusLauncherTargets(project)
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
  const { launch, dispatched } = holdLaunch()
  await chooseLibraryTopic()
  await dom.click('.launcher-launch-button')
  await act(async () => { await dispatched })
  expect(launch, String(useAppStore.getState().error)).toHaveBeenCalledOnce()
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
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(true)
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
  expect(dom.container.querySelector<HTMLButtonElement>('.launcher-launch-button')?.disabled).toBe(true)
  expect(useAppStore.getState().workbenchSpaceSelection).toEqual(selected)
  expect(launch).not.toHaveBeenCalled()
  await dom.click('[aria-label="New tab location"]')
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(item => item.textContent?.includes(target.title))
  await act(async () => option!.click())
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(target.title)
})

// The Host may commit a resource before Focus receives a reply. Exercise the
// real creation, refresh and placement owners against that durable Core graph.
function holdTopicReply(firstReply: () => Promise<void>) {
  let created: typeof target
  vi.spyOn(api.scratch, 'readTopic').mockImplementation(async () => {
    // The isolated spatial fixture disposes subscriptions after startup.
    const saved = (await api.spatial.read())!
    useAppStore.setState(state => ({ spaceZoneBindings: desktopBindingsFromSpatial(saved.graph, state.config) }))
    return created
  })
  return vi.spyOn(api.topics, 'call').mockImplementation(async (_method, input) => {
    const { topicId } = input as { topicId: string }
    if (!created) {
      const directoryPath = scratchTopicDirectoryName(topicId)
      created = { ...original(topicId, 'New Topic'), id: topicId, directoryPath,
        identityDirectoryPath: scratch.path + '/' + directoryPath, topicPath: directoryPath + '/topic.md' }
      const state = useAppStore.getState()
      const current = (await api.spatial.read())!
      const graph = desktopSpatialGraph({ ...state, spaceZoneBindings: { ...state.spaceZoneBindings,
        [address(created).zoneId]: { spaceId: content(created), workspaceId: scratch.id, topicId, contentKind: created.kind,
          directoryPath: created.physicalDirectoryPath, relations: { [category.spaceId]: true } }
      } }, [...topics, created], current.graph)
      await api.spatial.commit({ expectedRevision: current.revision, graph })
      await firstReply()
    }
    return { topic: { topicId: created.id, hostId: scratch.hostId, zoneId: address(created).zoneId,
      ownerSpaceId: category.spaceId, projectSpaceIds: [category.spaceId], categorySpaceIds: [category.spaceId],
      chatIds: [], spatialRevision: 2, title: created.title, summary: '', directoryPath: created.directoryPath },
      diskDurability: 'confirmed' }
  })
}

it('retries New Topic with the same identity after reopening Focus and moves the unsent task only once', async () => {
  const project = topicProject()
  useAppStore.setState({ workbenchSpaceSelection: null })
  await useAppStore.getState().refreshSpatialState()
  const create = holdTopicReply(async () => { throw new Error('Creation receipt unavailable') })
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  const input = dom.editor() as HTMLElement & { editor: import('@tiptap/core').Editor }
  await act(async () => { input.editor.commands.insertContent(request) })
  await act(async () => {
    await dom.click('[aria-label="New Topic"]')
    await Promise.allSettled(useAppStore.getState().pendingTopicCreations.values())
  })
  await vi.waitFor(() => expect(dom.container.textContent).toContain('Creation receipt unavailable'))
  expect(dom.editorText()).toBe(request)
  expect(create).toHaveBeenCalledWith('topic.create', { topicId: expect.any(String), title: 'New Topic', spaceId: category.spaceId })
  await dom.click('[aria-label="Return to previous Focus workface"]')
  await dom.click('.focus-project-launcher-button')
  await act(async () => {
    await dom.click('[aria-label="Retry new Topic"]')
    await Promise.all(useAppStore.getState().pendingTopicCreations.values())
  })
  await vi.waitFor(() => expect(dom.container.querySelector('.launcher-environment h2')?.textContent, dom.container.textContent ?? '').toBe('New Topic'))
  expect(create).toHaveBeenCalledTimes(2)
  expect(create.mock.calls[1]).toEqual(create.mock.calls[0])
  const proposed = focusLauncherTargets(project).filter(item => item.context.label === 'New Topic')
  expect(proposed).toHaveLength(1)
  expect(dom.editorText()).toBe(request)
  const drafts = useLauncherState.getState().drafts
  expect(Object.keys(drafts).filter(id => drafts[id]?.prompt === request)).toEqual([focusLauncherId(proposed[0]!)])
  expect(Object.values(drafts).some(item => item.topicRequest)).toBe(false)
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
})

it('does not replace the chosen location when a late New Topic reply reaches Focus', async () => {
  const project = topicProject()
  const selected = focusLauncherTargets(project).find(item => item.topicId === target.id)!
  useLauncherState.getState().setDraft(focusLauncherId(selected), 'prompt', request)
  let reply!: () => void
  const held = new Promise<void>(resolve => { reply = resolve })
  await useAppStore.getState().refreshSpatialState()
  const create = holdTopicReply(() => held)
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  await dom.click('[aria-label="New Topic"]')
  try {
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce())
    await chooseOption('New tab location', focusLauncherId(selected))
  } finally {
    await act(async () => {
      reply()
      await Promise.all(useAppStore.getState().pendingTopicCreations.values())
    })
  }
  expect(focusLauncherTargets(project).some(item => item.context.label === 'New Topic')).toBe(true)
  expect(dom.container.querySelector('[aria-label="Retry new Topic"]')).toBeNull()
  expect(Object.values(useLauncherState.getState().drafts).some(item => item.topicRequest)).toBe(false)
  expect(dom.container.querySelector('.launcher-environment h2')?.textContent).toBe(target.title)
  expect(dom.editorText()).toBe(request)
  expect(useAppStore.getState().tabs).toEqual({ [active.id]: active })
})

function agentEditor() {
  return (dom.editor() as HTMLElement & { editor: import('@tiptap/core').Editor }).editor
}

it('opens the selected worktree without a Tab and refuses a stale explicit pane', async () => {
  const item = focusLauncherTargets(folderProject).find(location => location.workspaceId === checkout.id)!
  const selection = { spaceId: folderSpace, workspaceId: checkout.id, groupId: null, zoneId: item.zoneId,
    tabId: null, regionId: null, topicId: null }
  useAppStore.setState({ workbenchSpaceSelection: selection })
  await dom.render(<FilteredBoard />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toBe(checkout.path)
  await act(async () => useAppStore.setState({ workbenchSpaceSelection: { ...selection, groupId: 'former-pane' } }))
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.textContent).toContain('selected project location is unconfirmed')
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toContain('Choose a location')
})

it('places a fresh draft after a previous launch attached to the original Region', async () => {
  const project = topicProject()
  const attached = { ...createWorkbenchTab(active.id, { kind: 'agent', phase: 'attached', regionId,
    workspaceId: scratch.id, sessionId: 'previous' }), space: address(other), topicId: other.id }
  useAppStore.setState({ tabs: { [active.id]: attached }, workbenchSpaceSelection: null })
  const key = focusLauncherId(focusLauncherTargets(project).find(item => item.topicId === other.id)!)
  const store = useLauncherState.getState()
  store.setDraft(key, 'prompt', 'Previous')
  store.setFocusProject(key, { placement: { displayWorkspaceId: scratch.id, groupId, tabId: active.id, regionId } })
  store.clearAgentInputsIfUnchanged(key, { prompt: 'Previous' })
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  await act(async () => { agentEditor().commands.insertContent('Fresh') })
  await chooseOption('New tab location', key)
  expect(dom.editorText()).toBe('Fresh')
  expect(useLauncherState.getState().drafts[key]?.focusProject?.placement).toBeUndefined()
  expect(useAppStore.getState().tabs[active.id]).toBe(attached)
})

it('keeps locations and editing locked until the destination draft has been read', async () => {
  const project = topicProject()
  const key = focusLauncherId(focusLauncherTargets(project).find(item => item.topicId === target.id)!)
  const persist = useLauncherState.persist
  const storage = persist.getOptions().storage!
  const stored = { version: 0, state: { ...useLauncherState.getState(),
    drafts: { [key]: { note: '', browser: '', prompt: 'Existing' } } } }
  let release!: () => void
  const held = new Promise<typeof stored>(resolve => { release = () => resolve(stored) })
  persist.setOptions({ storage: { getItem: () => held, setItem: () => {}, removeItem: () => {} } })
  const read = persist.rehydrate()
  useAppStore.setState({ workbenchSpaceSelection: null })
  try {
    await dom.render(<Heading project={project} />)
    await dom.click('.focus-project-launcher-button')
    const picker = dom.container.querySelector<HTMLButtonElement>('[aria-label="New tab location"]')!
    expect(picker.disabled).toBe(true)
    await act(async () => picker.click())
    expect(document.querySelector('[role=option]')).toBeNull()
    expect(agentEditor().isEditable).toBe(false)
  } finally {
    await act(async () => { release(); await read })
    persist.setOptions({ storage })
  }
  await chooseOption('New tab location', key)
  expect(dom.editorText()).toBe('Existing')
})

it('keeps an empty project editable and rechecks its locations without suggesting a missing picker', async () => {
  const project = topicProject()
  useAppStore.setState({ workbenchSpaceSelection: null,
    scratchTopicSnapshots: { [scratch.id]: { ...snapshot, revision: 2, topics: [] } } })
  expect(focusLauncherTargets(project)).toHaveLength(0)
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.container.querySelector('[aria-label="New tab location"]')).toBeNull()
  expect(dom.container.querySelector('.launcher-environment__path')?.textContent).toContain('No location confirmed')
  expect(dom.container.querySelector('.launcher-environment__device')?.getAttribute('data-host-id')).toBe(scratch.hostId)
  await act(async () => { agentEditor().commands.insertContent(request) })
  const refresh = vi.fn(async () => { useAppStore.setState({ scratchTopicSnapshots: { [scratch.id]: snapshot } }) })
  useAppStore.setState({ refreshScratchTopics: refresh })
  await recheckLocations()
  expect(refresh).toHaveBeenCalledWith(scratch.id, true)
  await chooseOption('New tab location', focusLauncherId(focusLauncherTargets(project)[0]!))
  expect(dom.editorText()).toBe(request)
})

function addressOnlyKey(item: ReturnType<typeof focusLauncherTargets>[number]) {
  return 'focus-project:' + JSON.stringify([item.hostId, item.workspaceId, item.path, item.zoneId,
    item.displayWorkspaceId, item.groupId])
}

it('offers earlier address-only input for review without restoring it to a Topic', async () => {
  const project = topicProject()
  const item = focusLauncherTargets(project).find(location => location.topicId === other.id)!
  const oldKey = addressOnlyKey(item)
  useLauncherState.getState().setDraft(oldKey, 'prompt', request)
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.editorText()).toBe('')
  expect(dom.container.textContent).not.toContain(request)
  await dom.click('.focus-project-launcher__earlier button')
  expect(dom.container.querySelector('.focus-project-launcher__earlier pre')?.textContent).toBe(request)
  await act(async () => { agentEditor().commands.insertContent('New input') })
  expect(useLauncherState.getState().drafts[oldKey]?.prompt).toBe(request)
  expect(useLauncherState.getState().drafts[focusLauncherId(item)]?.prompt).toBe('New input')
})

it('does not offer creation without a confirmed project', async () => {
  await dom.render(<Heading project={{ name: 'Unknown', spaceIds: [] }} />)
  expect(dom.container.querySelector('.focus-project-launcher-button')).toBeNull()
})

it('keeps archived address-only directory input discoverable without advertising its contents', async () => {
  const item = focusLauncherTargets(libraryProject).find(location => location.zoneId === libraryZone)!
  const key = focusLauncherId(item)
  expect(focusLauncherId({ ...item, directoryTopic: { ...item.directoryTopic!, spaceId: folderSpace } })).not.toBe(key)
  await useAppStore.getState().refreshSpatialState()
  const saved = (await api.spatial.read())!
  const zone = saved.graph.zones.find(location => location.zoneId === libraryZone)!
  zone.projectTopic = { ...zone.projectTopic!, archived: true }
  await api.spatial.commit({ expectedRevision: saved.revision, graph: saved.graph })
  await useAppStore.getState().refreshSpatialState()
  expect(focusLauncherTargets(libraryProject).some(location => location.zoneId === libraryZone)).toBe(false)
  useLauncherState.getState().setDraft(addressOnlyKey(item), 'prompt', request)
  const archived = focusLauncherTargets(libraryProject).find(location => location.zoneId === libraryZone)!
  expect(archived.saved?.head).toBe('Earlier input')
  await dom.render(<Heading project={libraryProject} />)
  await dom.click('.focus-project-launcher-button')
  await chooseOption('New tab location', key)
  expect(dom.editorText()).toBe('')
  await dom.click('.focus-project-launcher__earlier button')
  expect(dom.container.querySelector('.focus-project-launcher__earlier pre')?.textContent).toBe(request)
})

it('checks the saved directory owner again before opening a materialized Launcher', async () => {
  const item = focusLauncherTargets(libraryProject).find(location => location.zoneId === libraryZone)!
  const tab = { ...createWorkbenchTab('library-tab', { kind: 'launcher', regionId, workspaceId: library.id }),
    space: { spaceId: librarySpace, zoneId: libraryZone } }
  useAppStore.setState(state => ({ tabs: { ...state.tabs, [tab.id]: tab },
    layouts: { ...state.layouts, [library.id]: createWorkspaceLayout(item.groupId, [tab.id]) } }))
  useLauncherState.getState().setFocusProject(addressOnlyKey(item), {
    placement: { displayWorkspaceId: library.id, groupId: item.groupId, tabId: tab.id, regionId } })
  await dom.render(<Heading project={libraryProject} />)
  await dom.click('.focus-project-launcher-button')
  await chooseOption('New tab location', focusLauncherId(item))
  await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs,
    [tab.id]: { ...tab, space: { ...tab.space, spaceId: folderSpace } } } })))
  await dom.click('[aria-label="Open saved launch"]')
  expect(dom.container.textContent).toContain('display location could not be reopened')
  expect(useLauncherState.getState().drafts[addressOnlyKey(item)]?.focusProject?.placement?.tabId).toBe(tab.id)
})
