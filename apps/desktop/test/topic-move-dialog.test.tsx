// @vitest-environment happy-dom
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { webcrypto } from 'node:crypto'
import { mkdir, mkdtemp, realpath, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import type { ExecutionHost } from '@agentmux/core'
import type { TopicMethod, TopicParams, TopicResult } from '@agentmux/core/control'
import { createWorkspaceLayout } from '@agentmux/layout'
import { ScratchTopics } from '../src/main/scratch-topics'
import { WorkspaceFiles } from '../src/main/workspace-files'
import { TopicKnowledgeOwner } from '@agentmux/host/topic-knowledge'
import { TopicSpatialOwner } from '@agentmux/host/topic-spatial-owner'
import { ProjectHomeSurface } from '../src/renderer/src/components/ProjectHomeSurface'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import { desktopProjectCatalog } from '../src/renderer/src/lib/project-topic-navigation'
import { TopicMoveDialog, type TopicMoveTarget } from '../src/renderer/src/components/TopicMoveDialog'
import { TopicActionsMenu, TopicContextMenu } from '../src/renderer/src/components/TopicContextMenu'
import { TopicKnowledgePanel } from '../src/renderer/src/components/TopicKnowledgePanel'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { desktopSpatialGraph, desktopBindingsFromSpatial } from '../src/renderer/src/lib/desktop-spatial-state'
import { categoriesFromSpatial } from '@agentmux/host/topic-categories'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { AppConfig, WorkspaceRecord } from '../src/shared/contracts'
import { directoryIdentity } from '../src/shared/space-addresses'
import { initializeTopicSpatialClient } from './helpers/topic-spatial-client-fixture'
import { moteAgent } from './fixtures/mote-workface'
vi.mock('electron', () => ({ nativeImage: { createFromBuffer: () => { throw Error('No avatar writes in this fixture') } } }))
const initial = useAppStore.getState(), DESTINATION = '11111111-1111-4111-8111-111111111111'
let directories: string[] = [], root: Root | null = null, host: HTMLDivElement, disposeClient: (() => void) | undefined
beforeEach(() => { vi.stubGlobal('crypto', webcrypto); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); useAppStore.setState(initial, true); host = document.createElement('div'); document.body.append(host) })
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; if (disposeClient) { try { await useAppStore.getState().refreshSpatialState() } finally { disposeClient(); disposeClient = undefined } } document.body.replaceChildren(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals(); for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 }) })
async function settle(predicate: () => boolean) {
  for (let i = 0; i < 100 && !predicate(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  expect(predicate()).toBe(true)
}
async function mount(component: React.ReactNode) { root = createRoot(host); await act(async () => root!.render(component)) }
async function click(node: Element) { await act(async () => { (node as HTMLElement).click() }) }
async function input(node: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => { const type = node instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement; Object.getOwnPropertyDescriptor(type.prototype, 'value')!.set!.call(node, value); node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })) })
}
function button(label: string): HTMLButtonElement {
  const node = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.getAttribute('aria-label') === label || node.textContent?.trim() === label)
  expect(node, label).toBeDefined(); return node!
}
async function ready() { await settle(() => !document.querySelector('.topic-move-dialog [role="status"]')) }
async function fixture(withDestination = true, folders = false) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'topic-move-owner-'))); directories.push(directory)
  const path = join(directory, 'scratch'); await mkdir(path)
  const workspace: WorkspaceRecord = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', kind: 'folder', path }
  const scratch = new ScratchTopics(), files = new WorkspaceFiles(() => ({ kind: 'local' } as ExecutionHost)), state = new AgentMuxSpatialStateStore(join(directory, 'spatial.json'))
  const owner = new TopicKnowledgeOwner(scratch, files, () => workspace)
  owner.setSpatialPort(new TopicSpatialOwner({ state, workspace: () => workspace, topics: () => owner.listTopicSnapshots(), categories: () => owner.listCategories(), ensureDefaultCategory: () => owner.ensureDefaultCategoryContent() }))
  const first = (await owner.call('topic.create', { topicId: 'view:move-first', title: 'Original Topic' })).topic
  const second = (await owner.call('topic.create', { topicId: 'view:move-second', title: 'Other Topic' })).topic
  const destination = withDestination ? (await owner.call('topic.category.create', { categoryId: DESTINATION, title: 'Research' })).category : null
  const original = (await state.read())!, tabs = [first, second].map(topic => ({ ...createWorkbenchTab('chat:' + topic.topicId, { kind: 'agent', phase: 'attached', regionId: 'thread:' + topic.topicId, workspaceId: workspace.id, sessionId: 'healthy:' + topic.topicId }), topicId: topic.topicId, space: { spaceId: directoryIdentity(workspace.hostId, topic.directoryPath), zoneId: topic.zoneId } }))
  const layout = createWorkspaceLayout('original-group', tabs.map(tab => tab.id))
  const topics = await scratch.list(workspace)
  const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Local' }], executors: {}, workspaces: [workspace], appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
  const folder = { id: 'research-folder', hostId: 'local', path: join(directory, 'research'), kind: 'folder' as const, name: 'Research' }
  if (folders) {
    await mkdir(folder.path)
    config.workspaces.push(folder, { ...folder, id: 'registered', path: destination!.directoryPath })
    vi.spyOn(api.scratch, 'listTopics').mockImplementation(() => scratch.list(workspace))
    vi.spyOn(api.scratch, 'readTopic').mockImplementation((_workspace, id) => scratch.read(workspace, id))
    vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
    vi.spyOn(api.workspaces, 'listBranches').mockRejectedValue(new Error('Not a Git repository'))
  }
  const sessions = [first, second].map(topic => ({ ...moteAgent('healthy:' + topic.topicId, topic.topicId), workspacePath: topic.directoryPath }))
  useAppStore.setState({ config, sessions, loading: false, activeWorkspaceId: workspace.id, mainSurface: 'workbench', tabs: Object.fromEntries(tabs.map(tab => [tab.id, tab])), layouts: { [workspace.id]: layout }, topicCategories: categoriesFromSpatial(original.graph), spaceZoneBindings: desktopBindingsFromSpatial(original.graph), scratchTopicSnapshots: { [workspace.id]: { scope: scratchTopicsScope(workspace), revision: 0, reading: false, error: null, topics } }, workbenchSpaceSelection: { workspaceId: workspace.id, spaceId: first.categorySpaceIds[0]!, zoneId: first.zoneId, topicId: first.topicId, tabId: tabs[0]!.id, groupId: layout.activeGroupId, regionId: tabs[0]!.layout.activeRegionId }, pinnedItems: { [workspace.id]: [first.topicId] }, agentComposerDrafts: { ['healthy:' + first.topicId]: 'Original unsent draft' } })
  await state.commit({ expectedRevision: original.revision, graph: desktopSpatialGraph(useAppStore.getState(), topics, original.graph) })
  vi.spyOn(api.topics, 'call').mockImplementation(owner.call.bind(owner)); vi.spyOn(api.spatial, 'read').mockImplementation(() => state.readForLayout()); vi.spyOn(api.sessions, 'stop').mockResolvedValue(undefined)
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => state.commit(input))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => state.subscribe(listener))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(values => state.retainDisplayLabels(values))
  disposeClient = await initializeTopicSpatialClient(() => scratch.list(workspace))
  return { workspace, owner, state, first, second, destination, topics, folder }
}
function target(topic: { topicId: string; title: string }): TopicMoveTarget { return { topicId: topic.topicId, title: topic.title } }
function Moving({ moveTarget, onMoved }: { moveTarget: TopicMoveTarget; onMoved?(): void }) {
  const [value, setValue] = useState<TopicMoveTarget | null>(moveTarget)
  return createElement(TopicMoveDialog, { target: value, onClose: () => setValue(null), ...(onMoved ? { onMoved } : {}) })
}

describe('whole Topic transfer through the original Host and Core owners', () => {
  it('can transfer ownership to an existing directory reference without duplicating its membership', async () => {
    const f = await fixture(true, true), spaceId = directoryIdentity(f.folder.hostId, f.folder.path)
    useAppStore.setState({ mainSurface: 'agents', focusView: 'list' })
    const original = useAppStore.getState()
    const { graph, revision } = (await f.state.read())!
    graph.bindings.push({ spaceId, zoneId: f.first.zoneId })
    await f.state.commit({ expectedRevision: revision, graph })
    await mount(createElement(Moving, { moveTarget: target(f.first) }))
    await ready()
    const select = document.querySelector<HTMLSelectElement>('.topic-move-dialog select')!
    expect(Array.from(select.options, option => option.value)).not.toContain(f.first.ownerSpaceId)
    await input(select, spaceId)
    expect(button('Move Topic').disabled).toBe(false)
    await click(button('Move Topic'))
    await settle(() => !document.querySelector('.topic-move-dialog'))
    expect((await f.owner.call('topic.inspect', { topicId: f.first.topicId })).topic).toMatchObject({
      ownerSpaceId: spaceId, projectSpaceIds: [spaceId], zoneId: f.first.zoneId
    })
    const after = useAppStore.getState()
    expect(after.mainSurface).toBe('agents')
    expect(after.workbenchSpaceSelection).toEqual({ ...original.workbenchSpaceSelection, spaceId })
    const { tabId, regionId } = original.workbenchSpaceSelection!
    expect(after.tabs[tabId!]!.regions[regionId!]).toBe(original.tabs[tabId!]!.regions[regionId!])
    expect(after.agentComposerDrafts).toBe(original.agentComposerDrafts)
  })
  it('moves to the chosen same-name folder, reopens its original workface and creates a sibling from the same Home', async () => {
    const f = await fixture(true, true)
    const before = useAppStore.getState(), spaceId = directoryIdentity(f.folder.hostId, f.folder.path)
    const original = before.workbenchSpaceSelection!
    const catalog = () => desktopProjectCatalog(useAppStore.getState())
    expect(catalog().projectsById.get(f.destination!.spaceId)).toMatchObject({ categoryId: DESTINATION, projectId: f.destination!.spaceId })
    await mount(createElement(Moving, { moveTarget: target(f.first) }))
    await ready()
    const select = document.querySelector<HTMLSelectElement>('.topic-move-dialog select')!
    const choices = Array.from(select.options).filter(option => option.textContent?.includes('Research'))
    expect(choices).toHaveLength(2)
    expect(choices.find(option => option.value === spaceId)?.textContent).toContain(f.folder.path)
    await input(select, spaceId)
    await click(button('Move Topic'))
    await settle(() => !document.querySelector('.topic-move-dialog'))
    expect(useAppStore.getState().workbenchSpaceSelection).toEqual({ ...original, spaceId })
    expect(catalog().byZone.get(f.first.zoneId)).toMatchObject({ ownerSpaceId: spaceId, spaceIds: [spaceId] })
    expect((await f.state.read())!.graph.resources['zone:' + f.first.zoneId]).toMatchObject({ ownerSpaceId: spaceId })
    await act(async () => root!.render(createElement(WorkspaceSidebar)))
    const overview = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-project-entry-space]'))
      .find(button => button.dataset.projectEntrySpace === spaceId)!
    expect(overview.getAttribute('aria-label')).toContain('1 Topic')
    await click(overview)
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId, zoneId: null })
    await act(async () => root!.render(createElement(ProjectHomeSurface, { category: catalog().overviewById.get(spaceId)!, scratchWorkspace: f.workspace })))
    await click(button('Open ' + f.first.title))
    await settle(() => useAppStore.getState().workbenchSpaceSelection?.tabId === original.tabId)
    expect(useAppStore.getState().workbenchSpaceSelection).toEqual({ ...original, spaceId })
    expect(useAppStore.getState().tabs[original.tabId!]!.space).toEqual(before.tabs[original.tabId!]!.space)
    const terminal = vi.spyOn(useAppStore.getState(), 'promoteWarmTerminal').mockResolvedValue(undefined)
    await click(button('New Topic'))
    await settle(() => terminal.mock.calls.length === 1)
    const selected = useAppStore.getState().workbenchSpaceSelection!
    expect(selected.spaceId).toBe(spaceId)
    expect(selected.zoneId).not.toBe(f.first.zoneId)
    const born = (await f.owner.call('topic.inspect', { topicId: selected.topicId! })).topic!
    expect(born).toMatchObject({ ownerSpaceId: spaceId, projectSpaceIds: [spaceId], categorySpaceIds: [], zoneId: selected.zoneId })
    expect(await readFile(join(born.directoryPath, 'topic.md'), 'utf8')).toContain('# New Topic')
    expect(useAppStore.getState().agentComposerDrafts).toEqual(before.agentComposerDrafts)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })
  it('confirms an exact Topic/revision, moves once and keeps original content, IDs, cwd, workfaces, pin and draft', async () => {
    const f = await fixture(), moved = vi.fn(), before = useAppStore.getState(), graph = (await f.state.read())!.graph
    const bytes = await readFile(join(f.first.directoryPath, 'topic.md'), 'utf8')
    await mount(createElement(Moving, { moveTarget: target(f.first), onMoved: moved })); await ready()
    expect(document.querySelector('.topic-move-dialog')!.textContent).toContain('Original Topic')
    const inspected = (await f.owner.call('topic.inspect', { topicId: f.first.topicId })).topic!
    await input(document.querySelector<HTMLSelectElement>('.topic-move-dialog select')!, f.destination!.spaceId)
    await click(button('Move Topic')); await settle(() => moved.mock.calls.length === 1)
    expect(api.topics.call).toHaveBeenCalledWith('topic.move', { topicId: f.first.topicId, targetSpaceId: f.destination!.spaceId, expectedRevision: inspected.spatialRevision })
    expect(document.querySelector('.topic-move-dialog')).toBeNull()
    const result = (await f.owner.call('topic.inspect', { topicId: f.first.topicId })).topic!
    expect(result).toMatchObject({ topicId: f.first.topicId, directoryPath: f.first.directoryPath, zoneId: f.first.zoneId, categorySpaceIds: [f.destination!.spaceId] })
    expect(await readFile(join(f.first.directoryPath, 'topic.md'), 'utf8')).toBe(bytes)
    expect((await f.state.read())!.graph.tabs).toEqual(graph.tabs); expect((await f.state.read())!.graph.regions).toEqual(graph.regions); expect((await f.state.read())!.graph.layouts).toEqual(graph.layouts)
    expect(useAppStore.getState().tabs).toEqual(before.tabs); expect(useAppStore.getState().layouts).toEqual(before.layouts); expect(useAppStore.getState().pinnedItems).toBe(before.pinnedItems); expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    for (const tab of Object.values(before.tabs)) expect(useAppStore.getState().tabs[tab.id]).toBe(tab)
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: f.destination!.spaceId, zoneId: f.first.zoneId, topicId: f.first.topicId })
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })
  it('cancel writes nothing, while one Category can create a destination without automatically moving', async () => {
    const f = await fixture(false), revision = (await f.state.read())!.revision
    await mount(createElement(Moving, { moveTarget: target(f.first) })); await ready(); await click(button('Cancel'))
    expect((await f.state.read())!.revision).toBe(revision)
    expect(vi.mocked(api.topics.call).mock.calls.some(([method]) => method === 'topic.move')).toBe(false)
    await act(async () => root!.render(createElement(Moving, { key: 'new-opening', moveTarget: target(f.first) }))); await ready()
    expect(document.querySelectorAll('.topic-move-dialog select option')).toHaveLength(1)
    await click(button('New project…'))
    await input(document.querySelector<HTMLInputElement>('.topic-dialog:not(.topic-move-dialog) input')!, 'New destination')
    await click(button('Save project')); await settle(() => !document.querySelector('.topic-dialog:not(.topic-move-dialog)')); await ready()
    const category = (await f.owner.call('topic.category.ls', {})).categories.find(category => category.title === 'New destination')!
    expect(await readFile(join(category.directoryPath, 'category.md'), 'utf8')).toBe('# New destination\n')
    expect(vi.mocked(api.topics.call).mock.calls.some(([method]) => method === 'topic.move')).toBe(false)
    expect((await f.owner.call('topic.inspect', { topicId: f.first.topicId })).topic!.categorySpaceIds).toEqual(f.first.categorySpaceIds)
    await input(document.querySelector<HTMLSelectElement>('.topic-move-dialog select')!, category.spaceId)
    await click(button('Move Topic')); await settle(() => !document.querySelector('.topic-move-dialog'))
    expect((await f.owner.call('topic.inspect', { topicId: f.first.topicId })).topic!.categorySpaceIds).toEqual([category.spaceId])
  })
  it('reads the move revision after the pending Space flush completes', async () => {
    const f = await fixture()
    const original = useAppStore.getState().refreshSpatialState
    let release!: () => void
    const flush = new Promise<void>(resolve => { release = resolve })
    const refresh = vi.spyOn(useAppStore.getState(), 'refreshSpatialState').mockImplementationOnce(async () => {
      await flush
      return original()
    })
    const before = vi.mocked(api.topics.call).mock.calls.filter(([method]) => method === 'topic.inspect').length
    await mount(createElement(Moving, { moveTarget: target(f.first) }))
    try {
      expect(refresh).toHaveBeenCalledOnce()
      expect(vi.mocked(api.topics.call).mock.calls.filter(([method]) => method === 'topic.inspect')).toHaveLength(before)
    } finally { release() }
    await ready()
    expect(vi.mocked(api.topics.call).mock.calls.filter(([method]) => method === 'topic.inspect')).toHaveLength(before + 1)
  })
  it('a real stale revision keeps its destination, blocks blind retry, and refresh permits an explicit confirmed move', async () => {
    const f = await fixture(), original = (await f.state.read())!.graph
    await mount(createElement(Moving, { moveTarget: target(f.first) })); await ready()
    await input(document.querySelector<HTMLSelectElement>('.topic-move-dialog select')!, f.destination!.spaceId)
    await act(async () => { await f.owner.call('topic.category.create', { categoryId: '22222222-2222-4222-8222-222222222222', title: 'Concurrent Category' }) })
    await click(button('Move Topic')); await settle(() => !!document.querySelector('.topic-move-dialog [role="alert"]'))
    expect(document.querySelector<HTMLSelectElement>('select')!.value).toBe(f.destination!.spaceId)
    expect(button('Move Topic').disabled).toBe(true)
    expect((await f.owner.call('topic.inspect', { topicId: f.first.topicId })).topic!.categorySpaceIds).toEqual(f.first.categorySpaceIds)
    expect((await f.state.read())!.graph.regions).toEqual(original.regions)
    await click(button('Refresh Topic and projects')); await ready()
    expect(document.querySelector<HTMLSelectElement>('select')!.value).toBe(f.destination!.spaceId)
    expect(button('Move Topic').disabled).toBe(false)
    await click(button('Move Topic')); await settle(() => !document.querySelector('.topic-move-dialog'))
    expect(vi.mocked(api.topics.call).mock.calls.filter(([method]) => method === 'topic.move')).toHaveLength(2)
  })
  it('keeps a selected destination when ownership cannot be confirmed and does not issue a move', async () => {
    const f = await fixture()
    await mount(createElement(Moving, { moveTarget: target(f.first) }))
    await ready()
    const select = document.querySelector<HTMLSelectElement>('select')!
    await input(select, f.destination!.spaceId)
    vi.mocked(api.topics.call).mockResolvedValueOnce({ topic: { ...f.first, ownerSpaceId: null }, unavailable: [] })
    await click(button('Refresh Topic and projects'))
    await ready()
    expect(select.value).toBe(f.destination!.spaceId)
    expect(button('Move Topic').disabled).toBe(true)
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('could not be confirmed')
    expect(vi.mocked(api.topics.call).mock.calls.some(([method]) => method === 'topic.move')).toBe(false)
    await click(button('Refresh Topic and projects'))
    await ready()
    expect(button('Move Topic').disabled).toBe(false)
  })
  it('unknown reads preserve the workface and become usable after an explicit refresh', async () => {
    const f = await fixture(), before = useAppStore.getState()
    vi.mocked(api.spatial.read).mockResolvedValueOnce(null)
    await mount(createElement(Moving, { moveTarget: target(f.first) })); await ready()
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('unconfirmed')
    expect(button('Move Topic').disabled).toBe(true)
    expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
    await click(button('Refresh Topic and projects')); await ready()
    await input(document.querySelector<HTMLSelectElement>('select')!, f.destination!.spaceId)
    expect(button('Move Topic').disabled).toBe(false)
    await click(button('Cancel'))
    expect(vi.mocked(api.topics.call).mock.calls.some(([method]) => method === 'topic.move')).toBe(false)
  })
  it('a lost save reply keeps choice and does not repeat the mutation on refresh', async () => {
    const f = await fixture(), call = f.owner.call.bind(f.owner)
    vi.mocked(api.topics.call).mockImplementation(async <M extends TopicMethod>(method: M, params: TopicParams<M>): Promise<TopicResult<M>> => {
      const result = await call(method, params)
      if (method === 'topic.move') throw Error('The saved transfer reply is unavailable')
      return result
    })
    await mount(createElement(Moving, { moveTarget: target(f.first) })); await ready()
    await input(document.querySelector<HTMLSelectElement>('select')!, f.destination!.spaceId); await click(button('Move Topic'))
    await settle(() => !!document.querySelector('[role="alert"]'))
    expect(document.querySelector<HTMLSelectElement>('select')!.value).toBe(f.destination!.spaceId)
    expect(button('Move Topic').disabled).toBe(true)
    expect((await f.owner.call('topic.inspect', { topicId: f.first.topicId })).topic!.categorySpaceIds).toEqual([f.destination!.spaceId])
    await click(button('Refresh Topic and projects')); await ready()
    expect(button('Move Topic').disabled).toBe(true)
    expect(vi.mocked(api.topics.call).mock.calls.filter(([method]) => method === 'topic.move')).toHaveLength(1)
    await click(button('Cancel'))
  })
  it('a late mutation preserves newer navigation and cannot close another Topic dialog', async () => {
    const f = await fixture(), call = f.owner.call.bind(f.owner), close = vi.fn()
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    vi.mocked(api.topics.call).mockImplementation(async <M extends TopicMethod>(method: M, params: TopicParams<M>): Promise<TopicResult<M>> => { if (method === 'topic.move') await held; return call(method, params) })
    await mount(createElement(TopicMoveDialog, { target: target(f.first), onClose: close })); await ready()
    await input(document.querySelector<HTMLSelectElement>('select')!, f.destination!.spaceId); await click(button('Move Topic'))
    const newer = { ...useAppStore.getState().workbenchSpaceSelection!, topicId: f.second.topicId, zoneId: f.second.zoneId }
    await act(async () => { useAppStore.setState({ workbenchSpaceSelection: newer }); root!.render(createElement(TopicMoveDialog, { target: target(f.second), onClose: close })) }); await ready()
    await act(async () => { release(); await held }); await settle(() => vi.mocked(api.spatial.read).mock.calls.length >= 3)
    expect(useAppStore.getState().workbenchSpaceSelection).toBe(newer)
    expect(document.querySelector('.topic-move-dialog')!.textContent).toContain('Other Topic'); expect(close).not.toHaveBeenCalled()
  })
  it('the actual Topic knowledge panel opens the shared dialog for that original Topic', async () => {
    const f = await fixture(), snapshot = f.topics.find(topic => topic.id === f.first.topicId)!
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topic: snapshot }))
    await settle(() => !host.textContent!.includes('Reading knowledge…'))
    await click(button('Move to project…')); await ready()
    expect(document.querySelector('.topic-move-dialog')!.textContent).toContain(f.first.title)
    expect(api.topics.call).toHaveBeenCalledWith('topic.inspect', { topicId: f.first.topicId })
    await click(button('Cancel'))
    expect(document.querySelector('.topic-knowledge-panel')).not.toBeNull()
  })
})

describe('Topic action menus use actual Radix items and original actions', () => {
  function actions() { return { pinned: true, onCopyPath: vi.fn(), onCopyLink: vi.fn(), onRename: vi.fn(), onReveal: vi.fn(), onTogglePin: vi.fn(), onEditWiki: vi.fn(), onMove: vi.fn(), onChangeIcon: vi.fn(), onToggleWiki: vi.fn(), onResetWiki: vi.fn(), wikiEnabled: true } }
  async function openActions() {
    const trigger = button('Actions for Original Topic'); trigger.focus()
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    await settle(() => !!document.querySelector('[role="menu"]'))
    return trigger
  }
  it('visible row menu retains every action and hands focus back to its invoker before the transfer dialog callback', async () => {
    const a = actions(); let invoker: Element | null = null
    a.onMove.mockImplementation(() => { invoker = document.activeElement })
    await mount(createElement(TopicActionsMenu, { title: 'Original Topic', ...a })); const trigger = await openActions()
    expect([...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual(['Move to project…', 'Change avatar…', 'Unpin Topic', 'Rename Topic', 'Copy Topic link', 'Reveal in Files', 'Copy Topic Path', 'Edit Topic Wiki', 'Disable Topic Wiki', 'Restore default Topic Wiki'])
    await click(document.querySelector('[role="menuitem"]')!); await settle(() => a.onMove.mock.calls.length === 1)
    expect(invoker).toBe(trigger)
    expect(a.onReveal).not.toHaveBeenCalled(); expect(a.onTogglePin).not.toHaveBeenCalled()
  })
  it('the action trigger and original pin/reveal actions do not activate the enclosing sortable row', async () => {
    const a = actions(), row = vi.fn()
    await mount(createElement('div', { onKeyDown: row, onPointerDown: row, onClick: row }, createElement(TopicActionsMenu, { title: 'Original Topic', ...a })))
    const trigger = await openActions()
    expect(row).not.toHaveBeenCalled()
    await click([...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent === 'Unpin Topic')!)
    await settle(() => a.onTogglePin.mock.calls.length === 1)
    expect(row).not.toHaveBeenCalled()
    await settle(() => document.activeElement === trigger)
    await openActions()
    await click([...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent === 'Reveal in Files')!)
    await settle(() => a.onReveal.mock.calls.length === 1)
    expect(row).not.toHaveBeenCalled(); expect(a.onMove).not.toHaveBeenCalled()
  })
  it('right-click and Shift+F10 expose the same transfer action without opening the Topic', async () => {
    const a = actions(), opened = vi.fn()
    await mount(createElement(TopicContextMenu, { ...a, children: createElement('div', { role: 'button', tabIndex: 0, onClick: opened }, 'Original Topic') }))
    const row = host.querySelector<HTMLElement>('[role="button"]')!; row.focus()
    await act(async () => row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true })))
    await settle(() => !!document.querySelector('[role="menu"]'))
    expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(10)
    expect(document.querySelector('[role="menuitem"]')!.textContent).toBe('Move to project…')
    await click(document.querySelector('[role="menuitem"]')!); await settle(() => a.onMove.mock.calls.length === 1)
    expect(opened).not.toHaveBeenCalled(); expect(document.activeElement).toBe(row)
  })
})
