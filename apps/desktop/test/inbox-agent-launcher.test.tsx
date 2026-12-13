// @vitest-environment happy-dom
import { act } from 'react'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { ScratchTopics } from '@agentmux/host/mote-resources'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { OrdinaryWorkspaceFiles } from '@agentmux/host/ordinary-files'
import { TopicKnowledgeOwner } from '@agentmux/host/topic-knowledge'
import { TopicSpatialOwner } from '@agentmux/host/topic-spatial-owner'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { navigationProjectId } from '../src/renderer/src/lib/inbox-navigation'
import { defaultTopicProject, defaultTopicProjectName } from '../src/renderer/src/lib/topic-creation-authorization'
import * as workbench from '../src/renderer/src/store'
import { isInboxLauncher, prepareInboxAgent } from '../src/renderer/src/lib/inbox-agent-launcher'
import { WORKBENCH_USER_STATE_KEY } from '../src/renderer/src/lib/workbench-user-storage'
import { WorkbenchPresentationContext } from '../src/renderer/src/lib/workbench-presentation'
import { NewTabSurface } from '../src/renderer/src/components/NewTabSurface'
import { SpaceCreateMenu } from '../src/renderer/src/components/SpaceCreateMenu'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { agentCreationFixture } from './helpers/agent-creation-fixture'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
const dom = composerDOM()
const group = 'inbox-pane'

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'inbox-launcher-')))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const workspace = { id: SCRATCH_WORKSPACE_ID, path: join(root, 'scratch'), hostId: 'local', name: 'Topics', kind: 'folder' as const }
  await mkdir(workspace.path)
  const config = { ...composerConfig, workspaces: [workspace, ...composerConfig.workspaces] }
  const state = new AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const scratch = new ScratchTopics()
  const content = new TopicKnowledgeOwner(scratch, new OrdinaryWorkspaceFiles(), () => workspace)
  content.setSpatialPort(new TopicSpatialOwner({ state, workspace: () => workspace, topics: () => content.listTopicSnapshots(),
    categories: () => content.listCategories(), ensureDefaultCategory: () => content.ensureDefaultCategoryContent() }))
  vi.spyOn(api.spatial, 'read').mockImplementation(() => state.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => state.commit(input))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => state.subscribe(listener))
  vi.spyOn(api.config, 'get').mockResolvedValue(config)
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ ...await api.sessions.snapshot(), sessions: [], recoveryCandidates: [] })
  const create = vi.spyOn(api.topics, 'call').mockImplementation((method, params) => content.call(method, params))
  vi.spyOn(api.scratch, 'readTopic').mockImplementation((_workspace, id) => scratch.read(workspace, id))
  vi.spyOn(api.scratch, 'listTopics').mockImplementation(() => scratch.list(workspace))
  const mote = await scratch.ensureMote(workspace, PMO_TEAMS_TOPIC_ID)
  vi.spyOn(api.scratch, 'ensureMote').mockResolvedValue(mote)
  const dispose = await useAppStore.getState().initialize()
  onTestFinished(dispose)
  useAppStore.setState({ activeWorkspaceId: 'workspace', mainSurface: 'workbench', workbenchSpaceSelection: null,
    tabs: {}, layouts: { [workspace.id]: createWorkspaceLayout(group), workspace: createWorkspaceLayout('project-pane') },
    sessions: [], agentComposerDrafts: {}, launcherNameDrafts: {}, launcherOptionDrafts: {},
    detectExecutors: vi.fn().mockResolvedValue(undefined), prewarmTerminal: vi.fn(), executorDetections: {}, warmTerminals: {} })
  const launch = vi.spyOn(api.sessions, 'launchAgent').mockImplementation(async input => {
    const session = { ...composerSession(input.agentSessionId), workspacePath: input.expectedTopicPath ?? input.workspacePath }
    const { continuity: _private, continuityOperations: _operations, ...created } = agentCreationFixture(session)
    return { created, projectionFailures: [], session, timeline: { agentSessionId: session.id, revision: 0, items: [] } }
  })
  return { workspace, state, content, create, launch }
}

async function openAgent(project = 'Inbox') {
  await dom.render(<SpaceCreateMenu onOpenFolder={async () => {}} />)
  await dom.press('Enter', {}, dom.container.querySelector<HTMLButtonElement>('[aria-label="Add Space"]')!)
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.textContent?.startsWith('New Agent in '))
  expect(item?.textContent).toBe('New Agent in ' + project)
  await act(async () => item!.click())
  const state = useAppStore.getState(), tabId = state.workbenchSpaceSelection!.tabId!
  const tab = state.tabs[tabId]!, regionId = tab.layout.activeRegionId
  expect(tab.topicId).toBeUndefined()
  state.setAgentComposerDraft(regionId, 'Private request')
  await dom.render(<NewTabSurface tabId={tabId} regionId={regionId} tabGroupId={group} />)
  expect(document.querySelector('.launcher-environment h2')?.textContent).toBe(project)
  expect(document.body.textContent).toContain('Launch creates a separate Topic')
  return { tabId, regionId }
}

it('binds the global Agent command to a fresh Inbox Topic at Launch, preserving the original slot', async () => {
  const { workspace, state, create, launch, content } = await fixture()
  const slot = await openAgent()
  expect(create.mock.calls.filter(([method]) => method === 'topic.create')).toHaveLength(0)
  expect(launch).not.toHaveBeenCalled()
  expect(useAppStore.getState().prewarmTerminal).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('Open Terminal')
  await dom.click('.launcher-launch-button')
  await act(async () => vi.waitFor(() => expect(launch).toHaveBeenCalledOnce(), { timeout: 12000 }))
  const request = launch.mock.calls[0]![0]
  expect(request).toMatchObject({ launcher: slot, scratchTopicId: expect.any(String), prompt: 'Private request', workspacePath: workspace.path })
  await dom.render(null)
  const graph = (await state.read())!.graph
  const tab = useAppStore.getState().tabs[slot.tabId]!
  expect(tab.topicId).toBe(request.scratchTopicId)
  expect(tab.topicId).not.toBe(slot.tabId)
  expect(graph.tabs.find(item => item.tabId === slot.tabId)?.zoneId).toBe(tab.space!.zoneId)
  expect(graph.zones.find(zone => zone.zoneId === tab.space!.zoneId)?.directoryPath).toBe(request.expectedTopicPath)
  expect(request.expectedTopicPath).not.toBe(workspace.path)
  expect(useAppStore.getState().prewarmTerminal).not.toHaveBeenCalled()
  expect(useAppStore.getState().workbenchSpaceSelection?.zoneId).toBe(tab.space!.zoneId)
  expect(Object.keys(useAppStore.getState().tabs)).toEqual([slot.tabId])
  const [inbox] = await content.listCategories()
  expect(inbox!.title).toBe('Inbox')
  expect(graph.resources['zone:' + tab.space!.zoneId]).toMatchObject({ ownerSpaceId: inbox!.spaceId, contentKind: 'topic' })
  expect(JSON.stringify(create.mock.calls.find(([method]) => method === 'topic.create'))).not.toContain('Private request')
  await act(async () => {
    await content.call('topic.category.rename', { categoryId: inbox!.categoryId, expectedRevision: inbox!.revision!, title: 'Research' })
    await useAppStore.getState().refreshSpatialState()
  })
  const next = await openAgent('Research')
  const composing = useAppStore.getState()
  const selection = composing.workbenchSpaceSelection!
  expect(navigationProjectId(composing)).toBe(inbox!.spaceId)
  expect(navigationProjectId({ ...composing, workbenchSpaceSelection: { ...selection, spaceId: 'selected-project' } })).toBe('selected-project')
  expect(navigationProjectId({ ...composing, workbenchSpaceSelection: { ...selection, zoneId: 'different-zone' } })).toBe(selection.spaceId)
  expect(navigationProjectId({ ...composing, layouts: {} })).toBe(selection.spaceId)
  await dom.press('Enter', { ctrlKey: true })
  await act(async () => vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2), { timeout: 12000 }))
  const other = launch.mock.calls[1]![0]
  expect(other.launcher).toEqual(next)
  expect(other.scratchTopicId).not.toBe(request.scratchTopicId)
  expect(other.expectedTopicPath).not.toBe(request.expectedTopicPath)
  await dom.render(null)
  expect((await content.listCategories()).map(value => value.spaceId)).toEqual([inbox!.spaceId])
  expect(useAppStore.getState().tabs[slot.tabId]?.topicId).toBe(request.scratchTopicId)
})

it('keeps the same creation ID and draft through a lost Topic acknowledgement and a retry', async () => {
  const { state, launch, create, content } = await fixture()
  const { tabId, regionId } = await openAgent()
  const reported = vi.fn()
  await act(async () => useAppStore.setState({ reportError: reported }))
  create.mockImplementationOnce(async (method, params) => {
    await content.call(method, params)
    throw new Error('Lost Topic creation receipt')
  })
  await dom.click('.launcher-launch-button')
  await act(async () => vi.waitFor(() => expect(reported).toHaveBeenCalledWith(expect.objectContaining({ message: 'Lost Topic creation receipt' }), expect.anything()), { timeout: 12000 }))
  await dom.render(null)
  const [original] = (await content.listTopicSnapshots()).filter(item => item.kind === 'topic')
  expect(original).toBeDefined()
  expect((await state.read())!.graph.resources['region:' + regionId]).toMatchObject({ inboxTopicId: original!.id })
  expect(launch).not.toHaveBeenCalled()
  expect(dom.draft(regionId)).toBe('Private request')
  reported.mockClear()
  await dom.render(<WorkbenchPresentationContext.Provider value={{ active: true, surface: 'survey', retainedRegionId: null }}>
    <NewTabSurface tabId={tabId} regionId={regionId} tabGroupId={group} />
  </WorkbenchPresentationContext.Provider>)
  await dom.click('.launcher-launch-button')
  await act(async () => vi.waitFor(() => expect(reported).toHaveBeenCalled()))
  expect(launch).not.toHaveBeenCalled()
  expect(dom.draft(regionId)).toBe('Private request')
  await dom.render(<NewTabSurface tabId={tabId} regionId={regionId} tabGroupId={group} />)
  await dom.click('.launcher-launch-button')
  await act(async () => vi.waitFor(() => expect(launch).toHaveBeenCalledOnce(), { timeout: 12000 }))
  expect(launch.mock.calls[0]![0]).toMatchObject({ scratchTopicId: original!.id, launcher: { tabId, regionId } })
  expect((await content.listTopicSnapshots()).filter(item => item.kind === 'topic')).toHaveLength(1)
})

it('saves the original request before creating the Topic and reuses it after an input save fails', async () => {
  const { workspace, state, launch, create, content } = await fixture()
  const slot = await openAgent()
  const { regionId } = slot
  const input = vi.spyOn(workbench, 'checkpointMountedSpaceInputs')
  onTestFinished(() => input.mockRestore())
  input.mockRejectedValueOnce(new Error('Input write failed'))
  const prepare = () => prepareInboxAgent(workspace, group, slot, 'Inbox')
  await dom.render(null)
  await expect(prepare()).rejects.toThrow('Input write failed')
  const request = (await state.read())!.graph.resources['region:' + regionId]
  expect(request).toMatchObject({ inboxTopicId: expect.any(String) })
  expect(create.mock.calls.filter(([method]) => method === 'topic.create')).toHaveLength(0)
  expect(launch).not.toHaveBeenCalled()
  expect(dom.draft(regionId)).toBe('Private request')
  useAppStore.getState().setAgentComposerDraft(regionId, 'Latest before creation')
  let saved: string | null = null
  create.mockImplementationOnce(async (method, params) => {
    saved = localStorage.getItem(WORKBENCH_USER_STATE_KEY)
    return content.call(method, params)
  })
  await prepare()
  expect(JSON.parse(saved ?? '{}').state.agentComposerDrafts[regionId]).toBe('Latest before creation')
  expect(request).toMatchObject({ inboxTopicId: useAppStore.getState().tabs[slot.tabId]!.topicId })
  expect(create.mock.calls.filter(([method]) => method === 'topic.create')).toHaveLength(1)
})

it('leaves an explicit Survey launcher at its original address', async () => {
  const { launch, create, workspace } = await fixture()
  const slot = await openAgent()
  await dom.render(<WorkbenchPresentationContext.Provider value={{ active: true, surface: 'survey', retainedRegionId: null }}>
    <NewTabSurface {...slot} tabGroupId={group} />
  </WorkbenchPresentationContext.Provider>)
  expect(document.body.textContent).not.toContain('Launch creates a separate Topic')
  await dom.click('.launcher-launch-button')
  await act(async () => vi.waitFor(() => expect(launch).toHaveBeenCalledOnce(), { timeout: 12000 }))
  expect(create.mock.calls.some(([method]) => method === 'topic.create')).toBe(false)
  expect(launch.mock.calls[0]![0]).toMatchObject({ workspacePath: workspace.path, launcher: slot })
  expect(launch.mock.calls[0]![0].scratchTopicId).toBeUndefined()
})

it('does not replace a lost Launcher with a fresh target after the Topic is created', async () => {
  const { launch, create, content } = await fixture()
  const { tabId, regionId } = await openAgent()
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  create.mockImplementationOnce(async (method, params) => {
    const receipt = await content.call(method, params)
    await wait
    return receipt
  })
  await dom.click('.launcher-launch-button')
  await act(async () => vi.waitFor(() => expect(create.mock.calls.some(([method]) => method === 'topic.create')).toBe(true), { timeout: 12000 }))
  await act(async () => {
    useAppStore.setState(state => ({ tabs: { ...state.tabs, [tabId]: createWorkbenchTab(tabId, {
      kind: 'launcher', regionId, workspaceId: 'workspace' }) } }))
    release()
  })
  await act(async () => vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('.launcher-launch-button')!.textContent).not.toContain('Launching'), { timeout: 12000 }))
  expect(launch).not.toHaveBeenCalled()
  expect(useAppStore.getState().tabs[tabId]?.workspaceId).toBe('workspace')
  expect(dom.draft(regionId)).toBe('Private request')
})

it('recognizes only independent local scratch roots, never inherited work, a sibling split, or a remote resource', () => {
  const workspace = { ...composerConfig.workspaces[0]!, id: SCRATCH_WORKSPACE_ID }
  const tab = createWorkbenchTab('launcher', { kind: 'launcher', workspaceId: workspace.id, regionId: 'original' })
  const target = (candidate: typeof tab, hostId = workspace.hostId) => isInboxLauncher({ layouts: {}, tabs: { [tab.id]: candidate } },
    { ...workspace, hostId }, group, tab.id, 'original')
  expect(target(tab)).toBe(true)
  expect(target(tab, 'remote')).toBe(false)
  expect(target({ ...tab, topicId: 'view:original' })).toBe(false)
  expect(target({ ...tab, space: { spaceId: 'project', zoneId: 'original' } })).toBe(false)
  expect(target({ ...tab, regions: { ...tab.regions, agent: { kind: 'agent', phase: 'attached', regionId: 'agent', workspaceId: workspace.id, sessionId: 'session' } } })).toBe(false)
  expect(isInboxLauncher({ layouts: {}, tabs: {} }, composerConfig.workspaces[0], group)).toBe(false)
  expect(isInboxLauncher({ layouts: { [workspace.id]: createWorkspaceLayout(group, [tab.id]) },
    tabs: { [tab.id]: { ...tab, topicId: 'view:original' } } }, workspace, group)).toBe(false)
})

it('keeps Shell creation explicit and independent of the Inbox Agent', async () => {
  const { workspace, create, launch } = await fixture()
  const promoteWarmTerminal = vi.fn().mockResolvedValue(undefined)
  useAppStore.setState({ promoteWarmTerminal })
  const slot = await openAgent()
  const terminal = [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Open Terminal')
  await act(async () => terminal!.click())
  expect(promoteWarmTerminal).toHaveBeenCalledWith(group, slot, workspace.path)
  expect(create.mock.calls.some(([method]) => method === 'topic.create')).toBe(false)
  expect(launch).not.toHaveBeenCalled()
})

it('confirms the prepared Topic after a failed save and refuses a changed owner before dispatch', async () => {
  const { create, launch } = await fixture()
  const slot = await openAgent()
  const reportError = vi.fn()
  await act(async () => useAppStore.setState({ reportError }))
  const checkpoint = workbench.checkpointSpatialWorkbench
  const save = vi.spyOn(workbench, 'checkpointSpatialWorkbench')
    .mockImplementationOnce(checkpoint)
    .mockRejectedValueOnce(new Error('Placement save failed'))
  await dom.click('.launcher-launch-button')
  await act(async () => vi.waitFor(() => expect(reportError).toHaveBeenCalled(), { timeout: 12000 }))
  expect(launch).not.toHaveBeenCalled()
  const tab = useAppStore.getState().tabs[slot.tabId]!
  const zoneId = tab.space!.zoneId
  const binding = useAppStore.getState().spaceZoneBindings[zoneId]!
  expect(tab.topicId).toBeTruthy()
  const changeOwner = () => useAppStore.setState(state => ({ spaceZoneBindings: { ...state.spaceZoneBindings,
    [zoneId]: { ...binding, ownerSpaceId: 'another', relations: { another: true } } } }))
  reportError.mockClear()
  save.mockImplementationOnce(async () => { await checkpoint(); changeOwner() })
  await dom.render(null)
  await dom.render(<NewTabSurface tabId={slot.tabId} regionId={slot.regionId} tabGroupId={group} />)
  await dom.click('.launcher-launch-button')
  await act(async () => vi.waitFor(() => expect(reportError).toHaveBeenCalled(), { timeout: 12000 }))
  expect(save).toHaveBeenCalledTimes(3)
  expect(launch).not.toHaveBeenCalled()
  expect(dom.draft(slot.regionId)).toBe('Private request')
  expect(create.mock.calls.filter(([method]) => method === 'topic.create')).toHaveLength(1)
  save.mockRestore()
})

it('does not enumerate projects on unrelated updates and refreshes the label on replacement', () => {
  let reads = 0
  const items = Array.from({ length: 512 }, (_, id) => ({
    categoryId: String(id), hostId: 'local', directoryPath: 'notes', spaceId: String(id), title: 'Notes', revision: null
  }))
  const topicCategories = new Proxy(items, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++
      return Reflect.get(target, key, receiver)
    }
  })
  expect(defaultTopicProjectName({ topicCategories })).toBe('Inbox')
  expect(reads).toBeGreaterThan(0)
  reads = 0
  for (let index = 0; index < 256; index++) {
    defaultTopicProjectName({ topicCategories })
    defaultTopicProject(topicCategories)
  }
  expect(reads).toBe(0)
  expect(defaultTopicProjectName({ topicCategories: [{ ...items[0]!, title: 'Inbox' }] })).toBe('Inbox (default)')
})
