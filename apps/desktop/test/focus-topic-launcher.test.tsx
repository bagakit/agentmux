// @vitest-environment happy-dom
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { PMO_TEAMS_TOPIC_ID, scratchTopicDirectoryName, SCRATCH_WORKSPACE_ID, type ScratchTopicSnapshot } from '@agentmux/host/mote-model'
import { createWorkspaceLayout } from '@agentmux/layout'
import { FocusProjectLauncherButton, useFocusProjectLauncher } from '../src/renderer/src/components/FocusProjectLauncher'
import { api } from '../src/renderer/src/lib/api'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { workbenchSelectionCatalog } from '../src/renderer/src/lib/desktop-focus-navigation'
import { deriveFocusCollectionLanes } from '../src/renderer/src/lib/focus-collection-lanes'
import { focusLauncherId, focusLauncherTargets, type FocusLauncherProject } from '../src/renderer/src/lib/focus-project-launcher'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { workspaceProjectId } from '../src/renderer/src/lib/workspace-projects'
import { useAppStore } from '../src/renderer/src/store'
import { directoryIdentity, homeZoneId, type SpaceZoneBindings } from '../src/shared/space-addresses'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
afterEach(() => vi.unstubAllGlobals())
const dom = composerDOM()
const folder = composerConfig.workspaces[0]!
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
  directoryPath: topic.physicalDirectoryPath, relations: { [category.spaceId]: true }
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
function topicProject(items = [target]) {
  const [lane] = deriveFocusCollectionLanes(items.map(topic => ({ id: topic.id, workspaceId: scratch.id, hostId: scratch.hostId,
    projectId: '', projectWorkspaceId: null, objectKind: 'topic', topicId: topic.id, name: 'Earlier label',
    summary: null, recovery: null, path: topic.identityDirectoryPath, labels: [], activeAgentRefs: [], contextRefs: [] })),
  workbenchSelectionCatalog(useAppStore.getState()), { bindings, categories: [category] })
  expect(lane?.collection?.confirmed).toBe(true)
  return { key: lane!.id, name: lane!.name, collection: lane!.collection! }
}
async function open(project: FocusLauncherProject) {
  const targets = focusLauncherTargets(project)
  expect(targets).toHaveLength(1)
  const key = focusLauncherId(targets[0]!)
  useLauncherState.getState().setDraft(key, 'prompt', request)
  await dom.render(<Heading project={project} />)
  await dom.click('.focus-project-launcher-button')
  expect(dom.editorText()).toBe(request)
  return key
}
beforeEach(async () => {
  useLauncherState.setState({ drafts: {}, sections: {}, executors: {}, moteTopicId: null })
  useAppStore.setState({ config: { ...composerConfig, workspaces: [scratch, folder] }, sessions: [], loading: false,
    mainSurface: 'agents', focusView: 'list', activeWorkspaceId: scratch.id, tabs: { [active.id]: active },
    layouts: { [scratch.id]: createWorkspaceLayout(groupId, [active.id]), [folder.id]: createWorkspaceLayout('folder-pane', []) },
    workbenchSpaceSelection: { workspaceId: scratch.id, ...address(other), topicId: other.id, groupId, tabId: active.id, regionId },
    topicCategories: [category], scratchTopicSnapshots: { [scratch.id]: snapshot }, spaceZoneBindings: bindings,
    agentComposerDrafts: { [regionId]: 'Keep active draft' }, detectExecutors: vi.fn(), refreshScratchTopics: vi.fn() })
  const root = await mkdtemp(join(tmpdir(), 'focus-topic-launcher-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }))
  const owner = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  await owner.commit({ expectedRevision: 0, graph: desktopSpatialGraph(useAppStore.getState(), topics) })
  vi.spyOn(api.spatial, 'read').mockImplementation(() => owner.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => owner.commit(input))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(input => owner.retainDisplayLabels(input))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => owner.subscribe(listener))
  await initializeSpatialControlFixture(topics)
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
  await open({ key: workspaceProjectId(folder), name: folder.name })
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
  expect(targets.map(item => item.topicId)).toEqual([target.id])
  expect(visits).toBeGreaterThanOrEqual(observed.length)
  expect(visits).toBeLessThanOrEqual(8 * observed.length)
})
