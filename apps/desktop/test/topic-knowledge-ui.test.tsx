const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, createElement, useEffect, useState } from 'react'
import type { Root } from 'react-dom/client'
import { createClientUiRoot } from './helpers/client-ui-render'
import { webcrypto } from 'node:crypto'
import { mkdir, mkdtemp, realpath, readFile, rm, writeFile, access, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { OrdinaryWorkspaceFiles } from '../../host/src/ordinary-files'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxSpatialStateStore, spatialCatalog } from '@agentmux/core/spatial-state'
import type { ExecutionHost, KnowledgeTopic, TopicKnowledge, TopicKnowledgeResource, TopicKnowledgeSource, TopicKnowledgeWrite } from '@agentmux/core'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core/control'
import { mintObjectId } from '@agentmux/core/object-id'
import { createWorkspaceLayout } from '@agentmux/layout'
import { ScratchTopics } from '../src/main/scratch-topics'
import { WorkspaceFiles } from '../src/main/workspace-files'
import { FileReadOwner } from '@agentmux/host/file-read-owner'
import { TopicKnowledgeOwner } from '@agentmux/host/topic-knowledge'
import { TopicSearchHistoryOwner } from '@agentmux/host/topic-search-history'
import { TopicSpatialOwner } from '@agentmux/host/topic-spatial-owner'
import { TopicKnowledgePanel } from '../src/renderer/src/components/TopicKnowledgePanel'
import { QuickSwitcher } from '../src/renderer/src/components/QuickSwitcher'
import { routeWindowShortcut } from '../src/renderer/src/lib/shortcut-registry'
import { createHostContent } from '../../host/src/content-owner'
import { AgentMuxError } from '@agentmux/core'
import { ipcResult, unwrapIpcResult } from '../src/shared/ipc-result'
import { TopicNavigationPanel } from '../src/renderer/src/components/TopicNavigationPanel'
import { INBOX_CATEGORY_ID } from '@agentmux/core/spatial-graph'
import { TopicKnowledgeCapture, TopicKnowledgeEditor } from '../src/renderer/src/components/TopicKnowledgeEditor'
import { TopicCategoryDialog } from '../src/renderer/src/components/TopicCategoryDialog'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import { ProjectHomeSurface } from '../src/renderer/src/components/ProjectHomeSurface'
import { WorkspaceTopicsPanel } from '../src/renderer/src/components/WorkspaceTopicsPanel'
import { WorkspaceWorkbench } from '../src/renderer/src/components/WorkspaceWorkbench'
import { WorkspaceFilesTool } from '../src/renderer/src/components/WorkspaceFilesTool'
import { createWorkbenchTab, fileTabId, documentKey } from '../src/renderer/src/lib/workbench-tabs'
import { selectedKnowledgeSources, moveKnowledgeTopic, openKnowledgeSource } from '../src/renderer/src/lib/topic-knowledge-actions'
import { desktopSpatialGraph, desktopBindingsFromSpatial } from '../src/renderer/src/lib/desktop-spatial-state'
import { categoriesFromSpatial } from '@agentmux/host/topic-categories'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { useAppStore } from '../src/renderer/src/store'
import { resolveDesktopSpaceSelection, workbenchSelectionCatalog } from '../src/renderer/src/lib/desktop-focus-navigation'
import { api } from '../src/renderer/src/lib/api'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { AppConfig, WorkspaceRecord } from '../src/shared/contracts'
import { ordinaryAgent, moteAgent } from './fixtures/mote-workface'
import { directoryIdentity } from '../src/shared/space-addresses'
import { initializeTopicSpatialClient } from './helpers/topic-spatial-client-fixture'
const dragBoundary = vi.hoisted(() => ({ end: undefined as ((event: import('@dnd-kit/core').DragEndEvent) => void) | undefined }))
// Observe the real component's registered drag callback; all Dnd rendering and Topic owners remain original.
vi.mock('@dnd-kit/core', async load => {
  const original = await load<typeof import('@dnd-kit/core')>()
  return { ...original, DndContext: (props: import('@dnd-kit/core').DndContextProps) => {
    dragBoundary.end = props.onDragEnd
    return createElement(original.DndContext, props)
  } }
})
// Native PTY painting is outside this happy-dom navigation boundary; Electron proves the real workface.
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => createElement('div', { 'data-native-pty-paint-isolated': '' }) }))
// The production File action warms Monaco. This navigation fixture mounts no editor;
// the private Electron proof checks the real canvas and one-click visible File.
vi.mock('../src/renderer/src/monaco', () => ({}))
vi.mock('electron', () => ({ nativeImage: { createFromBuffer: () => { throw Error('No avatar writes in this proof') } } }))
const initial = useAppStore.getState(), CATEGORY = '11111111-1111-4111-8111-111111111111'
let directories: string[] = [], root: Root | null = null, host: HTMLDivElement, disposeClient: (() => void) | undefined
const pendingOwnerCalls = new Set<Promise<unknown>>()
beforeEach(() => { vi.stubGlobal('crypto', webcrypto); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); useAppStore.setState(initial, true); host = document.createElement('div'); document.body.append(host) })
afterEach(async () => {
  const failures: unknown[] = []
  try { if (root) await act(async () => root!.unmount()) } catch (error) { failures.push(error) }
  root = null
  await Promise.allSettled([...pendingOwnerCalls])
  if (disposeClient) {
    try { await useAppStore.getState().refreshSpatialState() } catch (error) { failures.push(error) }
    finally { disposeClient(); disposeClient = undefined }
  }
  document.body.replaceChildren(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
  for (const path of directories.splice(0)) {
    try { await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 10 }) } catch (error) { failures.push(error) }
  }
  if (failures.length) throw new AggregateError(failures, 'Topic UI fixture cleanup did not complete: ' + failures.map(error => error instanceof Error ? error.message : String(error)).join('; '))
})
async function settle(predicate: () => boolean, samples = 100) {
  for (let i = 0; i < samples && !predicate(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  expect(predicate()).toBe(true)
}
async function mount(component: React.ReactNode) { root = createClientUiRoot(host); await act(async () => root!.render(component)) }
async function click(node: Element) { await act(async () => { (node as HTMLElement).click() }) }
async function input(node: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  await act(async () => { const type = node instanceof HTMLSelectElement ? HTMLSelectElement : node instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement; Object.getOwnPropertyDescriptor(type.prototype, 'value')!.set!.call(node, value); node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })) })
}
function button(label: string): HTMLButtonElement { const node = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.getAttribute('aria-label') === label || node.textContent?.trim() === label); expect(node, label).toBeDefined(); return node! }
async function fixture(scopedCategories = false) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'topic-ui-owner-'))); directories.push(directory)
  const path = join(directory, 'scratch'); await mkdir(path)
  const workspace: WorkspaceRecord = { id: SCRATCH_WORKSPACE_ID, name: 'Topics', hostId: 'local', kind: 'folder', path }
  const scratch = new ScratchTopics(), files = new WorkspaceFiles(() => ({ kind: 'local' } as ExecutionHost)), state = new AgentMuxSpatialStateStore(join(directory, 'spatial.json'))
  const owner = new TopicKnowledgeOwner(scratch, files, () => workspace, new TopicSearchHistoryOwner(join(path, '..', 'topic-search-history.json')))
  owner.setSpatialPort(new TopicSpatialOwner({ state, workspace: () => workspace, topics: () => owner.listTopicSnapshots(), categories: () => owner.listCategories(), ensureDefaultCategory: () => owner.ensureDefaultCategoryContent() }))
  const publicFiles = new FileReadOwner({ workspace: id => id === workspace.id ? workspace : undefined,
    topicForDirectory: (candidate, directory) => scratch.readForDirectory(candidate, directory), files,
    catalog: async () => { const current = await state.read(); return current ? spatialCatalog(current.graph) : null } })
  owner.setFileReadPort(publicFiles)
  const scopedCategory = scopedCategories ? (await owner.call('topic.category.create', { categoryId: CATEGORY, title: '工作' })).category : null
  const otherCategory = scopedCategories
    ? (await owner.call('topic.category.create', { categoryId: '33333333-3333-4333-8333-333333333333', title: 'Other project' })).category
    : null
  const first = (await owner.call('topic.create', { topicId: 'view:first', title: '工作方法', ...(scopedCategory ? { categoryId: scopedCategory.categoryId } : {}) })).topic
  const second = (await owner.call('topic.create', { topicId: 'view:second', title: '学习资料', ...(otherCategory ? { categoryId: otherCategory.categoryId } : {}) })).topic
  const category = scopedCategory ?? (await owner.call('topic.category.create', { categoryId: CATEGORY, title: '工作' })).category
  const original = (await state.read())!, tabs = [first, second].map(topic => ({ ...createWorkbenchTab('chat:' + topic.topicId, { kind: 'agent', phase: 'attached', regionId: 'thread:' + topic.topicId, workspaceId: workspace.id, sessionId: 'healthy:' + topic.topicId }), topicId: topic.topicId, space: { spaceId: directoryIdentity(workspace.hostId, topic.directoryPath), zoneId: topic.zoneId } }))
  const layout = createWorkspaceLayout('original-group', tabs.map(tab => tab.id))
  const topics = await scratch.list(workspace), config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Local' }], executors: {}, workspaces: [workspace], appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
  const sessions = [first, second].map(topic => ({ ...moteAgent('healthy:' + topic.topicId, topic.topicId), workspacePath: topic.directoryPath }))
  useAppStore.setState({ config, sessions, loading: false, activeWorkspaceId: workspace.id, mainSurface: 'workbench', tabs: Object.fromEntries(tabs.map(tab => [tab.id, tab])), layouts: { [workspace.id]: layout }, topicCategories: categoriesFromSpatial(original.graph), spaceZoneBindings: desktopBindingsFromSpatial(original.graph), scratchTopicSnapshots: { [workspace.id]: { scope: scratchTopicsScope(workspace), revision: 0, reading: false, error: null, topics } }, workbenchSpaceSelection: { workspaceId: workspace.id, spaceId: first.categorySpaceIds[0]!, zoneId: first.zoneId, topicId: first.topicId, tabId: tabs[0]!.id, groupId: layout.activeGroupId, regionId: tabs[0]!.layout.activeRegionId }, pinnedItems: { [workspace.id]: [first.topicId] }, agentComposerDrafts: { ['healthy:' + first.topicId]: 'Original unsent draft' } })
  await state.commit({ expectedRevision: original.revision, graph: desktopSpatialGraph(useAppStore.getState(), topics, original.graph) })
  const call: typeof owner.call = async (method, params) => {
    const pending = owner.call(method, params); pendingOwnerCalls.add(pending)
    try { return await pending } finally { pendingOwnerCalls.delete(pending) }
  }
  vi.spyOn(api.topics, 'call').mockImplementation(call)
  vi.spyOn(api.spatial, 'read').mockImplementation(() => state.readForLayout())
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => state.commit(input))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => state.subscribe(listener))
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(values => state.retainDisplayLabels(values))
  vi.spyOn(api.scratch, 'listTopics').mockImplementation(() => scratch.list(workspace))
  vi.spyOn(api.scratch, 'readTopic').mockImplementation((_workspace, id) => scratch.read(workspace, id))
  vi.spyOn(api.sessions, 'stop').mockResolvedValue(undefined)
  vi.spyOn(api.files, 'readPublic').mockImplementation(publicFiles.read.bind(publicFiles))
  vi.spyOn(api.files, 'read').mockImplementation((_workspace, path) => files.read(workspace, path))
  vi.spyOn(api.files, 'observe').mockResolvedValue(undefined)
  vi.spyOn(api.files, 'unobserve').mockResolvedValue(undefined)
  disposeClient = await initializeTopicSpatialClient(() => scratch.list(workspace))
  return { workspace, owner, state, first, second, category, otherCategory, topics, tabs, layout, publicFiles }
}

describe('Knowledge search observations do not take away healthy results', () => {
  it('repeats the same submitted query and shows history failure separately from incomplete search', async () => {
    const f = await fixture(), file = join(f.first.directoryPath, 'outcome', 'disk.md')
    const historyPath = join(f.workspace.path, '..', 'topic-search-history.json')
    await writeFile(file, '磁盘原始资料')
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topic: f.topics.find(topic => topic.id === f.first.topicId), topics: f.topics }))
    await settle(() => !!host.querySelector('[data-document-path="outcome/disk.md"]'))
    const field = host.querySelector<HTMLInputElement>('[aria-label="Search this Topic"]')!
    await input(field, '磁盘'); await click(button('Search'))
    await settle(() => !!host.textContent?.includes('磁盘原始资料'))
    const before = await f.owner.call('topic.knowledge.history', { query: '磁盘' })
    expect(before.records).toHaveLength(1)
    await writeFile(file, '磁盘后来更新的资料')
    await click(button('Search'))
    await settle(() => !!host.textContent?.includes('磁盘后来更新的资料'))
    const after = await f.owner.call('topic.knowledge.history', { query: '磁盘' })
    expect(after.records).toHaveLength(2)
    expect(new Set(after.records.map(record => record.searchId)).size).toBe(2)
    const saved = await readFile(historyPath, 'utf8')
    await writeFile(historyPath, '{broken history')
    await click(button('Search'))
    await settle(() => !!host.querySelector('[aria-label="Search history unavailable"]'))
    expect(host.textContent).toContain('磁盘后来更新的资料')
    expect(host.textContent).not.toContain('Search incomplete')
    expect(await readFile(historyPath, 'utf8')).toBe('{broken history')
    await click(host.querySelector('[data-document-path="outcome/disk.md"]')!)
    await settle(() => !!host.querySelector('[aria-label="Original document detail"]')?.textContent?.includes('磁盘后来更新的资料'))
    expect(button('Open original file').disabled).toBe(false)
    await click(button('Clear search'))
    expect(host.querySelector('[aria-label="Search history unavailable"]')?.textContent).toContain('Submit a search to retry')
    await writeFile(historyPath, saved)
    await input(field, '磁盘'); await click(button('Search'))
    await settle(() => host.querySelector('[aria-label="Search history unavailable"]') === null)
    expect(host.querySelector('[data-document-path="outcome/disk.md"]')).not.toBeNull()
  })
})
function knowledgeResource(workspace: WorkspaceRecord, topic: KnowledgeTopic): TopicKnowledgeResource {
  return { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path, zoneId: topic.zoneId, zonePath: topic.directoryPath }
}
async function entry(owner: TopicKnowledgeOwner, topicId: string, title: string, sources: TopicKnowledgeSource[] = []): Promise<TopicKnowledge> {
  return (await owner.call('topic.knowledge.write', { topicId, entryId: crypto.randomUUID(), title, content: 'Useful original conclusion', form: sources.length ? 'reference' : 'derived', certainty: 'decision', sources, expectedRevision: null })).entry
}
describe('Topic knowledge UI consumes the real Host content and Core graph owners', () => {
  it('keeps a new Topic content identity through classification transfer and opens a file beside its original Terminal', async () => {
    const f = await fixture()
    const terminal = { ...ordinaryAgent, id: 'identity-born-terminal', kind: 'terminal' as const, providerId: null,
      control: { kind: 'terminal' as const, hostId: 'local', runId: 'identity-born-run', run: { runId: 'identity-born-run' } } }
    vi.spyOn(api.sessions, 'launchTerminal').mockResolvedValue(terminal)
    const born = await useAppStore.getState().createScratchTopic(undefined, undefined, { spaceId: f.category.spaceId })
    await useAppStore.getState().refreshSpatialState()
    const original = Object.values(useAppStore.getState().tabs).find(tab => tab.topicId === born.id)!
    const regionId = original.layout.activeRegionId
    const contentSpaceId = directoryIdentity(f.workspace.hostId, born.identityDirectoryPath ?? born.physicalDirectoryPath!)
    const submissions = vi.mocked(api.spatial.commit).mock.calls.flatMap(([input]) => input.graph.tabs
      .filter(tab => tab.tabId === original.id && tab.zoneId === original.space?.zoneId)
      .map(tab => input.graph.resources['tab:' + tab.tabId]))
    expect(submissions.length).toBeGreaterThan(0)
    // A later hydration repair cannot certify what the original producer submitted.
    for (const metadata of submissions) expect(metadata).toMatchObject({ space: { spaceId: contentSpaceId, zoneId: original.space!.zoneId } })
    const destination = (await f.owner.call('topic.category.ls', {})).categories.find(category => category.spaceId === f.first.categorySpaceIds[0])!
    await moveKnowledgeTopic((await f.owner.call('topic.inspect', { topicId: born.id })).topic!, destination.spaceId)
    const state = useAppStore.getState(), choice = state.workbenchSpaceSelection!
    const result = await state.executeControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: mintObjectId(), operation: 'open.file',
      path: 'topic.md', zoneId: choice.zoneId!, spaceId: destination.spaceId, displayWorkspaceId: f.workspace.id,
      groupId: choice.groupId!, tabId: original.id, regionId, split: 'right', focus: false })
    expect(result.operation).toBe('open.file')
    if (result.operation !== 'open.file') throw new Error('The original file producer did not return its file receipt.')
    expect(result.outcome, JSON.stringify(result.issues)).not.toMatch(/unknown|refused/u)
    expect(result.data.kind).toBe('text')
    expect(useAppStore.getState().tabs[original.id]?.space).toEqual({ spaceId: contentSpaceId, zoneId: choice.zoneId })
    expect(useAppStore.getState().tabs[original.id]?.regions[regionId]).toMatchObject({ kind: 'terminal', sessionId: terminal.id })
  })
  it('opens a new discussion Tab with the original content identity while its navigation remains in the Category', async () => {
    const f = await fixture()
    await moveKnowledgeTopic((await f.owner.call('topic.inspect', { topicId: f.first.topicId })).topic!, f.category.spaceId)
    const before = useAppStore.getState()
    const terminal = { ...ordinaryAgent, id: 'new-chat-terminal', workspacePath: f.first.directoryPath, kind: 'terminal' as const, providerId: null,
      control: { kind: 'terminal' as const, hostId: 'local', runId: 'new-chat-run', run: { runId: 'new-chat-run' } } }
    vi.spyOn(api.sessions, 'launchTerminal').mockResolvedValue(terminal)
    await useAppStore.getState().openScratchTopic(f.first.topicId, f.workspace.id, { newTab: true })
    await useAppStore.getState().refreshSpatialState()
    const state = useAppStore.getState(), added = Object.values(state.tabs).filter(tab => !before.tabs[tab.id])
    expect(added).toHaveLength(1)
    expect(added[0]!.space).toEqual({ spaceId: directoryIdentity(f.workspace.hostId, f.first.directoryPath), zoneId: f.first.zoneId })
    const submissions = vi.mocked(api.spatial.commit).mock.calls.flatMap(([input]) => input.graph.tabs
      .filter(tab => tab.tabId === added[0]!.id && tab.zoneId === f.first.zoneId).map(tab => input.graph.resources['tab:' + tab.tabId]))
    expect(submissions.length).toBeGreaterThan(0)
    for (const metadata of submissions) expect(metadata).toMatchObject({ space: { spaceId: directoryIdentity(f.workspace.hostId, f.first.directoryPath), zoneId: f.first.zoneId } })
    expect(state.workbenchSpaceSelection).toMatchObject({ spaceId: f.category.spaceId, zoneId: f.first.zoneId, tabId: added[0]!.id })
    for (const tab of Object.values(before.tabs)) expect(state.tabs[tab.id]).toBe(tab)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })
  function holdFirstTopicCreation() {
    const launch = vi.spyOn(api.sessions, 'launchTerminal').mockResolvedValue({
      ...ordinaryAgent, id: 'first-terminal', kind: 'terminal', providerId: null,
      control: { kind: 'terminal', hostId: 'local', runId: 'first-run', run: { runId: 'first-run' } }
    })
    let release!: () => void
    const writing = new Promise<void>(resolve => { release = resolve })
    const call = vi.mocked(api.topics.call).getMockImplementation()!
    let started = false
    vi.mocked(api.topics.call).mockImplementation(async (method, params) => {
      if (method === 'topic.create' && !started) {
        started = true
        await writing
      }
      return call(method, params)
    })
    const create = vi.spyOn(useAppStore.getState(), 'createScratchTopic')
    async function finish() {
      release()
      await act(async () => { await Promise.allSettled(create.mock.results.map(result => result.value)) })
    }
    return { launch, create, finish }
  }
  it.each([
    ['Create first Topic', 'Create first Topic'],
    ['Create first Topic', 'Create new Topic'],
    ['Create new Topic', 'Create first Topic'],
    ['Create new Topic', 'Create new Topic']
  ])('shares one Topic creation from %s then %s while the Host is writing', async (start, repeat) => {
    const f = await fixture()
    vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
    vi.spyOn(api.workspaces, 'listBranches').mockRejectedValue(new Error('No repository'))
    const spaceId = f.category.spaceId
    useAppStore.setState({ workbenchSpaceSelection: {
      spaceId, workspaceId: f.workspace.id, zoneId: null, topicId: null, tabId: null, groupId: null, regionId: null
    } })
    const { launch, create, finish } = holdFirstTopicCreation()
    await mount(createElement('div', {},
      createElement(ProjectHomeSurface, { category: f.category, scratchWorkspace: f.workspace }),
      createElement(WorkspaceTopicsPanel, { workspace: f.workspace, categorySpaceId: spaceId, onRevealDirectory: vi.fn() })))
    const first = button(start), second = button(repeat)
    try {
      await act(async () => { first.click(); second.click() })
      expect(button('Create first Topic').disabled).toBe(true)
      expect(button('Create new Topic').disabled).toBe(true)
      await click(second)
      expect(launch).not.toHaveBeenCalled()
    } finally {
      await finish()
    }
    expect(create).toHaveBeenCalledExactlyOnceWith(undefined, undefined, { spaceId })
    expect(vi.mocked(api.topics.call).mock.calls.filter(([method]) => method === 'topic.create')).toHaveLength(1)
    const { topics } = await f.owner.call('topic.ls', { categoryId: f.category.categoryId })
    expect(topics).toHaveLength(1)
    expect(await readFile(join(topics[0]!.directoryPath, 'topic.md'), 'utf8')).toContain('# New Topic')
    expect(launch).toHaveBeenCalledOnce()
    expect(button('Create new Topic').disabled).toBe(false)
  })
  it('keeps a reopened project overview in front when its new Topic finishes writing', async () => {
    const f = await fixture(), spaceId = f.category.spaceId
    const { launch, finish } = holdFirstTopicCreation()
    await mount(createElement('div', {}, createElement(WorkspaceSidebar),
      createElement(WorkspaceTopicsPanel, { workspace: f.workspace, categorySpaceId: spaceId, onRevealDirectory: vi.fn() })))
    const overview = () => host.querySelector<HTMLButtonElement>(`[data-space-nav="topic-category:${f.category.categoryId}"]`)!
    await click(overview())
    const before = useAppStore.getState()
    expect(before.workbenchSpaceSelection).toMatchObject({ spaceId, topicId: null, zoneId: null })
    try {
      await click(button('Create new Topic'))
      expect(button('Create new Topic').disabled).toBe(true)
      await click(overview())
      expect(useAppStore.getState().workbenchSpaceSelection).toEqual(before.workbenchSpaceSelection)
    } finally {
      await finish()
    }
    const { topics } = await f.owner.call('topic.ls', { categoryId: f.category.categoryId })
    expect(topics).toHaveLength(1)
    expect(launch).toHaveBeenCalledOnce()
    const current = useAppStore.getState()
    expect(Object.values(current.tabs).filter(tab => tab.topicId === topics[0]!.topicId)).toHaveLength(1)
    expect(current.workbenchSpaceSelection).toEqual(before.workbenchSpaceSelection)
    expect(current.agentComposerDrafts).toEqual(before.agentComposerDrafts)
  })
  it('keeps a Focus resource and an initial request independent while the project menu is creating', async () => {
    const f = await fixture(), spaceId = f.category.spaceId
    const { launch, finish } = holdFirstTopicCreation()
    const create = useAppStore.getState().createScratchTopic
    await mount(createElement(WorkspaceTopicsPanel, { workspace: f.workspace, categorySpaceId: spaceId, onRevealDirectory: vi.fn() }))
    try {
      await click(button('Create new Topic'))
      expect(button('Create new Topic').disabled).toBe(true)
      const topicId = 'view:resource'
      await act(async () => {
        const saved = await create(undefined, undefined, { spaceId }, { resourceOnly: { topicId, spaceId } })
        expect(saved.id).toBe(topicId)
        expect(Object.values(useAppStore.getState().tabs).some(tab => tab.topicId === topicId)).toBe(false)
        const requested = await create(undefined, { prompt: 'Keep this draft' }, { spaceId })
        const state = useAppStore.getState()
        const tab = Object.values(state.tabs).find(tab => tab.topicId === requested.id)!
        expect(state.agentComposerDrafts[tab.layout.activeRegionId]).toBe('Keep this draft')
      })
      expect(launch).not.toHaveBeenCalled()
    } finally {
      await finish()
    }
    const { topics } = await f.owner.call('topic.ls', { categoryId: f.category.categoryId })
    expect(new Set(topics.map(topic => topic.topicId)).size).toBe(3)
    expect(launch).toHaveBeenCalledOnce()
  })
  it('creates a canonical Topic from the mounted Category action and attaches its first Terminal to the confirmed original Zone', async () => {
    const f = await fixture(), before = useAppStore.getState()
    const terminal = { ...ordinaryAgent, id: 'canonical-born-terminal', kind: 'terminal' as const, providerId: null,
      control: { kind: 'terminal' as const, hostId: 'local', runId: 'canonical-born-run', run: { runId: 'canonical-born-run' } } }
    vi.spyOn(api.sessions, 'launchTerminal').mockResolvedValue(terminal)
    await mount(createElement(WorkspaceTopicsPanel, { workspace: f.workspace, categorySpaceId: f.category.spaceId, onRevealDirectory: vi.fn() }))
    await click(button('Create new Topic'))
    await settle(() => vi.mocked(api.sessions.launchTerminal).mock.calls.length === 1)
    const facts = (await f.owner.call('topic.ls', { categoryId: f.category.categoryId })).topics
    expect(facts).toHaveLength(1)
    const born = facts[0]!, state = useAppStore.getState()
    expect(born.directoryPath).toBe(join(f.workspace.path, '..', 'topics', 'topic--' + born.topicId))
    expect(await readFile(join(born.directoryPath, 'topic.md'), 'utf8')).toContain('# New Topic')
    const tabs = Object.values(state.tabs).filter(tab => tab.topicId === born.topicId)
    expect(tabs).toHaveLength(1)
    const tab = tabs[0]!, regionId = tab.layout.activeRegionId
    expect(tab.space).toEqual({ spaceId: directoryIdentity(f.workspace.hostId, born.directoryPath), zoneId: born.zoneId })
    expect(state.layouts[f.workspace.id]!.groups.find(group => group.id === state.workbenchSpaceSelection?.groupId)?.tabOrder).toContain(tab.id)
    expect(tab.regions[regionId]).toMatchObject({ kind: 'terminal', phase: 'attached', sessionId: terminal.id })
    expect(state.workbenchSpaceSelection).toMatchObject({ topicId: born.topicId, zoneId: born.zoneId, spaceId: f.category.spaceId, tabId: tab.id, regionId })
    expect(api.sessions.launchTerminal).toHaveBeenCalledOnce()
    for (const original of f.tabs) expect(state.tabs[original.id]).toBe(before.tabs[original.id])
    expect(state.agentComposerDrafts).toEqual(before.agentComposerDrafts)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })
  it.each(['receipt-topic', 'receipt-zone', 'receipt-owner', 'receipt-member', 'content-topic', 'content-read'] as const)('keeps the original request without binding or starting when %s is unconfirmed', async variant => {
    const f = await fixture()
    const launch = vi.spyOn(api.sessions, 'launchTerminal')
    let createdId = ''
    vi.mocked(api.topics.call).mockImplementation((async (method, params) => {
      if (method !== 'topic.create') return f.owner.call(method, params)
      const result = await f.owner.call('topic.create', params as { topicId: string; title: string; spaceId?: string })
      createdId = result.topic.topicId
      return { ...result, topic: { ...result.topic,
        ...(variant === 'receipt-owner' ? { ownerSpaceId: f.first.ownerSpaceId } : {}),
        ...(variant === 'receipt-member' ? { projectSpaceIds: [] } : {}),
        ...(variant === 'receipt-topic' ? { topicId: f.first.topicId } : {}),
        ...(variant === 'receipt-zone' ? { zoneId: f.first.zoneId } : {}) } }
    }) as typeof api.topics.call)
    if (variant.startsWith('content-')) vi.mocked(api.scratch.readTopic).mockImplementation(async (_workspace, id) => {
      const topic = await new ScratchTopics().read(f.workspace, id)
      return topic && { ...topic, ...(variant === 'content-topic' ? { id: f.first.topicId } : { readError: 'Original content temporarily unreadable' }) }
    })
    await expect(useAppStore.getState().createScratchTopic(undefined, { prompt: 'Keep original unsent input' }, { spaceId: f.category.spaceId })).rejects.toThrow(
      variant === 'receipt-owner' || variant === 'receipt-member' ? /belongs to the original Project/ : /original identity is unconfirmed/)
    expect(createdId).not.toBe('')
    const state = useAppStore.getState(), tabs = Object.values(state.tabs).filter(tab => tab.topicId === createdId)
    expect(tabs).toHaveLength(1)
    expect(tabs[0]!.space).toBeUndefined()
    expect(state.agentComposerDrafts[tabs[0]!.layout.activeRegionId]).toBe('Keep original unsent input')
    expect(tabs[0]!.regions[tabs[0]!.layout.activeRegionId]?.kind).toBe('launcher')
    expect(launch).not.toHaveBeenCalled()
    expect(api.sessions.stop).not.toHaveBeenCalled()
    expect((await f.owner.call('topic.inspect', { topicId: createdId })).topic).toMatchObject({ topicId: createdId, categorySpaceIds: [f.category.spaceId] })
  })
  it('binds the canonical identity without reclaiming navigation or replacing later input while creation is pending', async () => {
    const f = await fixture(), scratch = new ScratchTopics()
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    vi.mocked(api.scratch.readTopic).mockImplementation(async (_workspace, id) => { await ready; return scratch.read(f.workspace, id) })
    const pending = useAppStore.getState().createScratchTopic(undefined, { prompt: 'Original request' }, { spaceId: f.category.spaceId })
    const tab = Object.values(useAppStore.getState().tabs).find(item => !f.tabs.some(old => old.id === item.id))!
    expect(tab).toBeDefined(); expect(tab.space).toBeUndefined()
    const regionId = tab.layout.activeRegionId
    useAppStore.getState().setAgentComposerDraft(regionId, 'Later edited request')
    useAppStore.setState({ mainSurface: 'board', workbenchSpaceSelection: null })
    release(); await expect(pending).resolves.toMatchObject({ id: tab.topicId }); const topic = await pending
    const state = useAppStore.getState(), fact = (await f.owner.call('topic.inspect', { topicId: topic.id })).topic!
    expect(state.tabs[tab.id]?.space).toEqual({ spaceId: directoryIdentity(f.workspace.hostId, fact.directoryPath), zoneId: fact.zoneId })
    expect(state.tabs[tab.id]?.regions[regionId]).toBe(tab.regions[regionId])
    expect(state.agentComposerDrafts[regionId]).toBe('Later edited request')
    expect(state.mainSurface).toBe('board'); expect(state.workbenchSpaceSelection).toBeNull()
  })
  it('finds Chinese body-only text in an existing original file and reads its exact public Files source without creating knowledge', async () => {
    const f = await fixture(), body = '# 原文\n挂载磁盘权限与安全清理的原始讨论。\n'
    await writeFile(join(f.first.directoryPath, 'outcome', 'report.md'), body)
    await writeFile(join(f.second.directoryPath, 'outcome', 'report.md'), '另一个 Topic 的磁盘资料。')
    const before = useAppStore.getState()
    await expect(access(join(f.first.directoryPath, 'knowledge'))).rejects.toMatchObject({ code: 'ENOENT' })
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topic: f.topics.find(topic => topic.id === f.first.topicId)!, topics: f.topics }))
    const field = host.querySelector<HTMLInputElement>('[aria-label="Search this Topic"]')!
    await input(field, '磁盘'); await click(button('Search'))
    await settle(() => host.querySelectorAll('[data-document-path="outcome/report.md"]').length === 1)
    const row = host.querySelector<HTMLButtonElement>('[data-document-path="outcome/report.md"]')!
    expect(row.dataset.documentTopicId).toBe(f.first.topicId)
    expect(row.textContent).toContain('挂载磁盘权限')
    expect(host.querySelector('[data-knowledge-topic-id]')).toBeNull()
    await click(row)
    await settle(() => !!host.querySelector('[aria-label="Original document detail"]')?.textContent?.includes('挂载磁盘权限'))
    expect(api.files.readPublic).toHaveBeenCalledWith(expect.objectContaining({ zoneId: f.first.zoneId, path: 'outcome/report.md', maxBytes: 131072 }))
    expect(host.querySelector('[aria-label="Original document detail"]')?.textContent).toContain('Original file · outcome/report.md')
    const open = vi.spyOn(useAppStore.getState(), 'openFile').mockResolvedValue(true)
    await click(button('Open original file'))
    const original = await f.publicFiles.read((await f.owner.call('topic.knowledge.search', { topicId: f.first.topicId, query: '磁盘' })).documents[0]!.target)
    expect(open).toHaveBeenCalledWith(original.resource!.path, expect.any(String), undefined, f.workspace.id, true,
      expect.objectContaining({ focus: true, space: expect.objectContaining({ zoneId: f.first.zoneId }), selection: expect.objectContaining({ topicId: f.first.topicId }) }))
    await click(button('Close document detail'))
    expect(document.activeElement).toBe(row); expect(field.value).toBe('磁盘')
    expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
    expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(api.sessions.stop).not.toHaveBeenCalled()
    expect(await readFile(join(f.first.directoryPath, 'outcome', 'report.md'), 'utf8')).toBe(body)
    await expect(access(join(f.first.directoryPath, 'knowledge'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('global file results retain their source Topic and late document reads cannot take over after clear', async () => {
    const f = await fixture()
    await writeFile(join(f.second.directoryPath, 'outcome', 'source.txt'), '正文里的磁盘资料。')
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topics: f.topics }))
    const field = host.querySelector<HTMLInputElement>('[aria-label="Search all Topics"]')!
    await input(field, '磁盘'); await click(button('Search'))
    await settle(() => !!host.querySelector('[data-document-path="outcome/source.txt"]'))
    const row = host.querySelector('[data-document-path="outcome/source.txt"]')!
    expect(row.textContent).toContain('学习资料'); expect(row.getAttribute('data-document-topic-id')).toBe(f.second.topicId)
    let release!: () => void
    vi.mocked(api.files.readPublic).mockImplementation(async request => { await new Promise<void>(resolve => { release = resolve }); return f.publicFiles.read(request) })
    await click(row); await settle(() => !!release)
    await click(button('Clear search')); await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(host.querySelector('[aria-label="Original document detail"]')).toBeNull()
    expect(host.querySelector('.topic-knowledge-row')).toBeNull(); expect(document.activeElement).toBe(field)
  })
  it('keeps the confirmed body and exact file actions through an observation gap, and refuses both actions after the Workspace changes', async () => {
    const f = await fixture(), body = '原始磁盘记录。\n[原参考](../refs/reference.txt)'
    await writeFile(join(f.first.directoryPath, 'outcome', 'source.md'), body)
    await writeFile(join(f.first.directoryPath, 'refs', 'reference.txt'), '原参考内容')
    const before = useAppStore.getState()
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topic: f.topics.find(topic => topic.id === f.first.topicId)! }))
    await settle(() => !!host.querySelector('[data-document-path="outcome/source.md"]'))
    await click(host.querySelector('[data-document-path="outcome/source.md"]')!)
    await settle(() => !!host.querySelector('[aria-label="Original document detail"] .md-link--file'))
    const open = vi.spyOn(useAppStore.getState(), 'openFile').mockResolvedValue(true)
    const source = (await f.owner.call('topic.knowledge.ls', { topicId: f.first.topicId })).documents.find(document => document.target.path === 'outcome/source.md')!
    const original = (await f.publicFiles.read(source.target)).resource!
    const referencePath = host.querySelector('[aria-label="Original document detail"] .md-link--file')!.getAttribute('title')!
    vi.mocked(api.files.readPublic).mockResolvedValue({ resource: null, result: { status: 'unknown', code: 'FILE_RESOURCE_UNCONFIRMED', message: 'Source temporarily unavailable' } })
    await click(button('Refresh knowledge'))
    await settle(() => !!host.textContent?.includes('Source temporarily unavailable'))
    expect(host.querySelector('[aria-label="Original document detail"]')?.textContent).toContain('原始磁盘记录。')
    await click(button('Open original file'))
    expect(open).toHaveBeenLastCalledWith(original.path, expect.any(String), undefined, f.workspace.id, true, expect.objectContaining({ focus: true }))
    await click(host.querySelector('[aria-label="Original document detail"] .md-link--file')!)
    expect(open).toHaveBeenLastCalledWith(referencePath, expect.any(String), undefined, f.workspace.id, true, expect.objectContaining({ focus: true }))
    open.mockClear()
    useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [{ ...f.workspace, path: _hygiene_fixturePath("different-resource") }] } }))
    await click(button('Open original file')); await click(host.querySelector('[aria-label="Original document detail"] .md-link--file')!)
    expect(open).not.toHaveBeenCalled(); expect(host.textContent).toContain('original Workspace changed')
    expect(host.querySelector('[aria-label="Original document detail"]')?.textContent).toContain('原始磁盘记录。')
    expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  })
  it('reports a bounded read omission as incomplete instead of a complete empty search', async () => {
    const f = await fixture()
    await writeFile(join(f.first.directoryPath, 'outcome', 'large.txt'), 'x'.repeat(131073) + '磁盘')
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topic: f.topics.find(topic => topic.id === f.first.topicId)! }))
    const field = host.querySelector<HTMLInputElement>('[aria-label="Search this Topic"]')!
    await input(field, '磁盘'); await click(button('Search'))
    await settle(() => host.querySelector('.topic-knowledge-results__label')?.textContent === 'Search incomplete')
    expect(host.textContent).toContain('Some sources could not be searched'); expect(host.textContent).not.toContain('No matches')
    expect(host.textContent).not.toContain('No saved knowledge or text documents match this search.')
    expect(await readFile(join(f.first.directoryPath, 'outcome', 'large.txt'), 'utf8')).toHaveLength(131075)
  })
  it('opens a global original-file result directly into its own visible Zone using the production store, keeping the original Chats and drafts', async () => {
    const f = await fixture(), body = '原文磁盘资料。\n[来源](../refs/reference.txt)'
    await writeFile(join(f.second.directoryPath, 'outcome', 'report.md'), body)
    await writeFile(join(f.second.directoryPath, 'refs', 'reference.txt'), '原参考正文')
    const before = useAppStore.getState()
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topics: f.topics }))
    await input(host.querySelector<HTMLInputElement>('[aria-label="Search all Topics"]')!, '磁盘'); await click(button('Search'))
    await settle(() => !!host.querySelector('[data-document-path="outcome/report.md"]'))
    await click(host.querySelector('[data-document-path="outcome/report.md"]')!)
    await settle(() => !!host.querySelector('[aria-label="Original document detail"] .md-link--file'))
    expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
    await click(button('Open original file'))
    const resource = (await f.publicFiles.read((await f.owner.call('topic.knowledge.search', { query: '磁盘' })).documents[0]!.target)).resource!
    const tabId = fileTabId(f.workspace.id, resource.path)
    await settle(() => useAppStore.getState().workbenchSpaceSelection?.tabId === tabId)
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ zoneId: f.second.zoneId, topicId: f.second.topicId, tabId })
    expect(useAppStore.getState().tabs[tabId]?.space?.zoneId).toBe(f.second.zoneId)
    expect(useAppStore.getState().documents[documentKey(f.workspace.id, resource.path)]?.content).toBe(body)
    const relative = host.querySelector('[aria-label="Original document detail"] .md-link--file')!
    const referencePath = relative.getAttribute('title')!, referenceTab = fileTabId(f.workspace.id, referencePath)
    await click(relative); await settle(() => useAppStore.getState().workbenchSpaceSelection?.tabId === referenceTab)
    expect(useAppStore.getState().workbenchSpaceSelection?.zoneId).toBe(f.second.zoneId)
    expect(useAppStore.getState().documents[documentKey(f.workspace.id, referencePath)]?.content).toBe('原参考正文')
    for (const tab of f.tabs) expect(useAppStore.getState().tabs[tab.id]).toBe(before.tabs[tab.id])
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })
  it('clears the search and detail without a late global result reclaiming the panel', async () => {
    const f = await fixture(), saved = await entry(f.owner, f.first.topicId, 'Original decision'), before = useAppStore.getState()
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topics: f.topics }))
    const field = host.querySelector<HTMLInputElement>('[aria-label="Search all Topics"]')!
    await input(field, saved.title); await click(button('Search'))
    await settle(() => !!host.querySelector('.topic-knowledge-row'))
    await click(host.querySelector('.topic-knowledge-row')!)
    expect(host.querySelector('.topic-knowledge-entry')).not.toBeNull()
    let release!: () => void
    let finish!: () => void
    const completed = new Promise<void>(resolve => { finish = resolve })
    vi.mocked(api.topics.call).mockImplementation(async (method, request) => {
      if (method === 'topic.knowledge.search') await new Promise<void>(resolve => { release = resolve })
      try { return await f.owner.call(method, request) } finally { finish() }
    })
    await input(field, 'Later result'); await click(button('Search')); await settle(() => !!release)
    await click(button('Clear search'))
    expect(field.value).toBe(''); expect(document.activeElement).toBe(field)
    expect(host.querySelector('.topic-knowledge-entry')).toBeNull(); expect(host.querySelector('.topic-knowledge-row')).toBeNull()
    await act(async () => { release(); await completed })
    expect(host.querySelector('.topic-knowledge-row')).toBeNull()
    expect(host.textContent).toContain('Search across all Topics to find saved knowledge and original text documents.')
    expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  })
  it('closes the reader back to its original result and keeps the exact query and sources', async () => {
    const f = await fixture(), saved = await entry(f.owner, f.first.topicId, 'Original reference', [{ kind: 'url', url: 'https://example.com/original' }])
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topic: f.topics.find(topic => topic.id === f.first.topicId)! }))
    const field = host.querySelector<HTMLInputElement>('[aria-label="Search this Topic"]')!
    await input(field, saved.title); await click(button('Search')); await settle(() => !!host.querySelector('.topic-knowledge-row'))
    const row = host.querySelector<HTMLButtonElement>('.topic-knowledge-row')!
    await click(row); expect(host.querySelector('.topic-knowledge-source')?.textContent).toContain('https://example.com/original')
    await click(button('Close knowledge detail'))
    expect(host.querySelector('.topic-knowledge-entry')).toBeNull(); expect(field.value).toBe(saved.title)
    expect(document.activeElement).toBe(row); expect(host.querySelector('.topic-knowledge-row')).toBe(row)
    await click(row)
    expect(host.querySelector('.topic-knowledge-source')?.textContent).toContain('https://example.com/original')
    await click(button('Clear search')); await settle(() => !!host.querySelector('.topic-knowledge-row'))
    expect(field.value).toBe(''); expect(host.querySelector('.topic-knowledge-entry')).toBeNull()
    expect(api.topics.call).toHaveBeenLastCalledWith('topic.knowledge.ls', { topicId: f.first.topicId, limit: 100, includeEntryResources: true })
  })
  it('marks each knowledge source by its destination and keeps the leave glyph for web pages only', async () => {
    const f = await fixture()
    const saved = await entry(f.owner, f.first.topicId, 'Original reference', [{ kind: 'url', url: 'https://example.com/original' }, { kind: 'file', hostId: 'local', path: f.first.directoryPath + '/outcome/original.md' }, { kind: 'notebook', notebookId: 'original-notebook' }])
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topic: f.topics.find(topic => topic.id === f.first.topicId)! }))
    await input(host.querySelector<HTMLInputElement>('[aria-label="Search this Topic"]')!, saved.title); await click(button('Search')); await settle(() => !!host.querySelector('.topic-knowledge-row'))
    await click(host.querySelector<HTMLButtonElement>('.topic-knowledge-row')!)
    expect([...host.querySelectorAll('.topic-knowledge-source')].map(source => source.querySelector('[data-semantic-icon]')?.getAttribute('data-semantic-icon'))).toEqual(['action.open-external', 'object.file', 'object.notebook'])
  })
  it('closes a retained detail to the search input when a partial read removes its result row', async () => {
    const f = await fixture(), saved = await entry(f.owner, f.first.topicId, 'Original reference'), before = useAppStore.getState()
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topic: f.topics.find(topic => topic.id === f.first.topicId)! }))
    await settle(() => !!host.querySelector('.topic-knowledge-row')); await click(host.querySelector('.topic-knowledge-row')!)
    vi.mocked(api.topics.call).mockImplementation(async (method, request) => {
      if (method === 'topic.knowledge.ls') return { entries: [], documents: [], unavailable: [{ code: 'read-unavailable', message: 'Knowledge read is temporarily unavailable', recovery: 'Refresh knowledge' }] }
      return f.owner.call(method, request)
    })
    await click(button('Refresh knowledge')); await settle(() => !host.querySelector('.topic-knowledge-row'))
    expect(host.querySelector('.topic-knowledge-entry')?.textContent).toContain(saved.title)
    const close = button('Close knowledge detail'); close.focus(); await click(close)
    expect(host.querySelector('.topic-knowledge-entry')).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('[aria-label="Search this Topic"]'))
    expect(host.textContent).toContain('Knowledge read is temporarily unavailable')
    expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
  })
  it('keeps the search and detail when Escape cancels IME composition, then clears on ordinary Escape', async () => {
    const f = await fixture(), saved = await entry(f.owner, f.first.topicId, 'Original reference')
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topic: f.topics.find(topic => topic.id === f.first.topicId)! }))
    const field = host.querySelector<HTMLInputElement>('[aria-label="Search this Topic"]')!
    await input(field, saved.title); await click(button('Search')); await settle(() => !!host.querySelector('.topic-knowledge-row'))
    await click(host.querySelector('.topic-knowledge-row')!)
    field.focus()
    for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...composition })
      await act(async () => { field.dispatchEvent(event) })
      expect(event.defaultPrevented).toBe(false); expect(field.value).toBe(saved.title)
      expect(host.querySelector('.topic-knowledge-entry')).not.toBeNull(); expect(document.activeElement).toBe(field)
    }
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(field.value).toBe(''); expect(host.querySelector('.topic-knowledge-entry')).toBeNull()
    expect(document.activeElement).toBe(field)
  })
  it('reorders only the shown Category without erasing another Category user order', async () => {
    const f = await fixture()
    await useAppStore.getState().refreshSpatialState()
    const extra = (await f.owner.call('topic.create', { topicId: 'view:neighbor', title: '工作里的邻居' })).topic
    // Finish each arranged client's graph write before sampling the next exact revision.
    await useAppStore.getState().refreshSpatialState()
    await moveKnowledgeTopic((await f.owner.call('topic.inspect', { topicId: f.first.topicId })).topic!, f.category.spaceId)
    await useAppStore.getState().refreshSpatialState()
    await moveKnowledgeTopic((await f.owner.call('topic.inspect', { topicId: extra.topicId })).topic!, f.category.spaceId)
    await useAppStore.getState().refreshScratchTopics(f.workspace.id, true)
    useAppStore.setState({ pinnedItems: {}, scratchTopicOrder: [f.second.topicId, 'unshown-original-id', f.first.topicId, extra.topicId] })
    const original = useAppStore.getState()
    await mount(createElement(WorkspaceTopicsPanel, { workspace: f.workspace, categorySpaceId: f.category.spaceId, onRevealDirectory: () => {} }))
    await settle(() => host.querySelectorAll('[data-topic-id]').length === 2)
    expect([...host.querySelectorAll('[data-topic-id]')].map(row => row.getAttribute('data-topic-id'))).toEqual([f.first.topicId, extra.topicId])
    await act(async () => dragBoundary.end!({ active: { id: extra.topicId }, over: { id: f.first.topicId } } as import('@dnd-kit/core').DragEndEvent))
    expect(useAppStore.getState().scratchTopicOrder).toEqual([f.second.topicId, 'unshown-original-id', extra.topicId, f.first.topicId])
    expect([...host.querySelectorAll('[data-topic-id]')].map(row => row.getAttribute('data-topic-id'))).toEqual([extra.topicId, f.first.topicId])
    expect(useAppStore.getState().workbenchSpaceSelection).toBe(original.workbenchSpaceSelection)
    expect(useAppStore.getState().tabs).toBe(original.tabs); expect(useAppStore.getState().agentComposerDrafts).toBe(original.agentComposerDrafts)
  })
  it('opens an exact discussion source once without waiting for a default Chat metadata jump', async () => {
    const f = await fixture(), chat = { ...createWorkbenchTab('source-chat', { kind: 'agent', phase: 'attached', regionId: 'source-thread', workspaceId: f.workspace.id, sessionId: 'source-agent' }), topicId: f.first.topicId, space: f.tabs[0]!.space }
    const graph = (await f.state.read())!.graph, layout = { ...f.layout, groups: f.layout.groups.map(group => ({ ...group, tabOrder: [...group.tabOrder, chat.id] })) }
    graph.tabs.push({ tabId: chat.id, zoneId: f.first.zoneId, workspaceId: f.workspace.id, name: null, regionIds: ['source-thread'] })
    graph.regions.push({ tabId: chat.id, regionId: 'source-thread', kind: 'agent', agentSessionId: 'source-agent', runId: 'source-run', execution: { hostId: 'local', cwd: f.first.directoryPath } })
    graph.layouts[f.workspace.id] = layout
    await f.state.commit({ expectedRevision: (await f.state.read())!.revision, graph })
    useAppStore.setState(state => ({ tabs: { ...state.tabs, [chat.id]: chat }, layouts: { ...state.layouts, [f.workspace.id]: layout } }))
    const before = useAppStore.getState(), source = { kind: 'topic' as const, topicId: f.first.topicId, chatId: chat.id, threadId: 'source-thread' }
    await entry(f.owner, f.first.topicId, 'Discussion reference', [source])
    vi.mocked(api.scratch.readTopic).mockImplementation(() => new Promise(() => {}))
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topic: f.topics.find(topic => topic.id === f.first.topicId)! }))
    await settle(() => !!host.querySelector('.topic-knowledge-row')); await click(host.querySelector('.topic-knowledge-row')!)
    const positions: string[] = []
    const unsubscribe = useAppStore.subscribe((next, previous) => { if (next.workbenchSpaceSelection?.tabId !== previous.workbenchSpaceSelection?.tabId) positions.push(next.workbenchSpaceSelection?.tabId ?? 'none') })
    try {
      await click(host.querySelector('.topic-knowledge-source')!)
      await settle(() => useAppStore.getState().workbenchSpaceSelection?.tabId === chat.id)
      expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ topicId: f.first.topicId, zoneId: f.first.zoneId, tabId: chat.id, regionId: 'source-thread' })
      expect(positions).toEqual([chat.id]); expect(api.scratch.readTopic).not.toHaveBeenCalled()
      expect(useAppStore.getState().tabs).toEqual(before.tabs); expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
      expect(api.sessions.stop).not.toHaveBeenCalled()
    } finally { unsubscribe() }
  })
  it('creates a Category in its original owner and cancel does not rename or write', async () => {
    const f = await fixture(), close = vi.fn()
    await mount(createElement(TopicCategoryDialog, { target: 'create', onClose: close }))
    await settle(() => !!document.querySelector('[role="dialog"] input'))
    await input(document.querySelector<HTMLInputElement>('[role="dialog"] input')!, 'Ideas')
    await click(button('Save project')); await settle(() => close.mock.calls.length === 1)
    const category = (await f.owner.call('topic.category.ls', {})).categories.find(category => category.title === 'Ideas')!
    expect(await readFile(join(category.directoryPath, 'category.md'), 'utf8')).toBe('# Ideas\n')
    expect((await f.state.read())!.graph.spaces.some(space => space.spaceId === category.spaceId)).toBe(true)
    await act(async () => root!.render(createElement(TopicCategoryDialog, { target: category, onClose: close })))
    await input(document.querySelector<HTMLInputElement>('[role="dialog"] input')!, 'Cancelled name'); await click(button('Cancel'))
    expect((await f.owner.call('topic.category.ls', {})).categories.find(item => item.categoryId === category.categoryId)?.title).toBe('Ideas')
    await input(document.querySelector<HTMLInputElement>('[role="dialog"] input')!, 'Research')
    await click(button('Save project')); await settle(() => close.mock.calls.length === 3)
    expect((await f.owner.call('topic.category.ls', {})).categories.find(item => item.categoryId === category.categoryId)).toMatchObject({ title: 'Research', spaceId: category.spaceId, directoryPath: category.directoryPath })
  })
  it('shows Categories in Space and their Topics in the directory while move keeps original Chat, Thread, pin and draft', async () => {
    const f = await fixture(), before = useAppStore.getState(), current = (await f.owner.call('topic.inspect', { topicId: f.first.topicId })).topic!
    await moveKnowledgeTopic(current, f.category.spaceId)
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: f.category.spaceId, zoneId: f.first.zoneId, tabId: f.tabs[0]!.id, regionId: f.tabs[0]!.layout.activeRegionId })
    expect(useAppStore.getState().tabs).toEqual(before.tabs); expect(useAppStore.getState().layouts).toEqual(before.layouts)
    for (const tab of Object.values(before.tabs)) expect(useAppStore.getState().tabs[tab.id]).toBe(tab)
    expect(useAppStore.getState().pinnedItems).toBe(before.pinnedItems); expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect((await f.state.read())!.graph.regions).toHaveLength(2); expect(api.sessions.stop).not.toHaveBeenCalled()
    await mount(createElement(WorkspaceSidebar))
    const pinnedTopicRow = document.querySelector(`[data-space-nav="topic:${f.first.topicId}"]`)!
    expect(pinnedTopicRow).not.toBeNull()
    expect(pinnedTopicRow.getAttribute('data-space-parent')).toBe(`topic-category:${CATEGORY}`)
    expect(document.querySelector(`[data-space-nav="topic:${f.second.topicId}"]`)).toBeNull()
    const row = document.querySelector(`[data-space-nav="topic-category:${CATEGORY}"]`)!
    expect(row.getAttribute('data-space-parent')).toBe('space:folders')
    expect(row.closest('.space-category-heading')!.querySelector('[data-space-disclosure]')).toBeNull()
    await click(document.querySelector(`[data-space-nav="topic-category:${CATEGORY}"]`)!)
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: f.category.spaceId, zoneId: null, topicId: null })
    await act(async () => root!.render(createElement(WorkspaceTopicsPanel, { workspace: f.workspace, categorySpaceId: f.category.spaceId, onRevealDirectory: () => {} })))
    await settle(() => !!host.querySelector('[data-topic-id]'))
    expect([...host.querySelectorAll('[data-topic-id]')].map(row => row.getAttribute('data-topic-id'))).toEqual([f.first.topicId])
    expect(host.querySelector('.workspace-topic-index-header')!.textContent).toBe(f.category.title + '1')
    expect(host.querySelector('[aria-label="Actions for 工作方法"]')).not.toBeNull()
  })
  it('creates a durable Category from the only Topics creation icon without creating a Topic', async () => {
    const f = await fixture(), original = (await f.owner.call('topic.ls', {})).topics.map(topic => topic.topicId)
    await mount(createElement(WorkspaceSidebar))
    expect(host.querySelector('.space-category-create')).toBeNull()
    const addSpace = button('Add Space')
    await act(async () => {
      addSpace.focus()
      addSpace.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }))
      addSpace.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }))
    })
    await settle(() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].some(node => node.textContent?.trim() === 'Create project'))
    const createProject = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find(node => node.textContent?.trim() === 'Create project')!
    expect(createProject).not.toBeUndefined()
    await act(async () => {
      createProject.focus()
      createProject.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }))
      createProject.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }))
    })
    await settle(() => !!document.querySelector('[role="dialog"] input'))
    await input(document.querySelector<HTMLInputElement>('[role="dialog"] input')!, 'Ideas from discussions')
    await click(button('Save project')); await settle(() => !document.querySelector('[role="dialog"]'))
    const category = (await f.owner.call('topic.category.ls', {})).categories.find(category => category.title === 'Ideas from discussions')!
    expect(category).toBeDefined()
    expect(await readFile(join(category.directoryPath, 'category.md'), 'utf8')).toBe('# Ideas from discussions\n')
    expect((await f.owner.call('topic.ls', {})).topics.map(topic => topic.topicId)).toEqual(original)
    expect(host.querySelector(`[data-space-nav="topic-category:${category.categoryId}"]`)).not.toBeNull()
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: category.spaceId, zoneId: null, topicId: null })
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })
  it('retains the requested Category through a missing description without leaking the library or creating in a default Category', async () => {
    const f = await fixture(), fact = (await f.owner.call('topic.inspect', { topicId: f.first.topicId })).topic!
    await moveKnowledgeTopic(fact, f.category.spaceId)
    useAppStore.setState({ topicCategories: [], workbenchSpaceSelection: { workspaceId: f.workspace.id, spaceId: f.category.spaceId, zoneId: null, topicId: null, tabId: null, groupId: null, regionId: null } })
    const create = vi.spyOn(useAppStore.getState(), 'createScratchTopic')
    useAppStore.setState({ explorerCollapsed: { [f.workspace.id]: true } })
    await mount(createElement(WorkspaceFilesTool, { workspace: f.workspace, isScratch: true, visible: true }))
    await settle(() => !!host.querySelector('[data-topic-id]'))
    expect([...host.querySelectorAll('[data-topic-id]')].map(row => row.getAttribute('data-topic-id'))).toEqual([f.first.topicId])
    expect(host.textContent).toContain('The selected project description is unavailable. Refresh it before creating a Topic.')
    expect(host.querySelector('[aria-label="Refresh project description"]')).not.toBeNull()
    expect(host.querySelector('.workspace-topic-index-header')?.textContent).toContain('Selected project')
    expect(button('Create new Topic').disabled).toBe(true)
    await click(button('Create new Topic'))
    expect(create).toHaveBeenCalledTimes(0)
    expect(host.textContent).toContain('The selected project description is unavailable. Refresh it before creating a Topic.')
    expect(useAppStore.getState().workbenchSpaceSelection?.spaceId).toBe(f.category.spaceId)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })
  it('lists and searches only this Topic, rejects a stale real save and keeps the editing draft', async () => {
    const f = await fixture(), original = await entry(f.owner, f.first.topicId, 'Hiring principles')
    await entry(f.owner, f.second.topicId, 'Private other Topic')
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topic: f.topics.find(topic => topic.id === f.first.topicId)! }))
    await settle(() => !!document.querySelector('.topic-knowledge-row'))
    expect(host.textContent).toContain('Hiring principles'); expect(host.textContent).not.toContain('Private other Topic')
    expect(api.topics.call).toHaveBeenCalledWith('topic.knowledge.ls', { topicId: f.first.topicId, limit: 100, includeEntryResources: true })
    await click(document.querySelector('.topic-knowledge-row')!)
    await input(document.querySelector<HTMLInputElement>('[aria-label="Search this Topic"]')!, 'No match here')
    await click(button('Search')); await settle(() => host.textContent!.includes('No saved knowledge or text documents match this search.'))
    expect(document.querySelector('.topic-knowledge-entry')).toBeNull()
    expect(api.topics.call).toHaveBeenCalledWith('topic.knowledge.search', { topicId: f.first.topicId, query: 'No match here', limit: 100, includeEntryResources: true })
    await input(document.querySelector<HTMLInputElement>('[aria-label="Search this Topic"]')!, '')
    await settle(() => !!document.querySelector('.topic-knowledge-row'))
    await click(document.querySelector('.topic-knowledge-row')!); await click(button('Edit knowledge'))
    await input(document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!, 'My preserved draft')
    const newer = (await f.owner.call('topic.knowledge.write', { topicId: original.topicId, entryId: original.entryId, title: original.title, form: original.form, certainty: original.certainty, sources: original.sources, expectedRevision: original.revision, content: 'Concurrent saved conclusion' }).catch(() => { throw Error('Strict fixture payload') }))
    expect(newer.entry.content).toBe('Concurrent saved conclusion')
    await click(button('Save knowledge')); await settle(() => !!document.querySelector('[role="alert"]'))
    expect(document.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('My preserved draft')
    expect((await f.owner.call('topic.knowledge.read', { topicId: original.topicId, entryId: original.entryId })).entry!.content).toBe('Concurrent saved conclusion')
  })
  it('writes a captured original research reference to an explicit Topic without changing the current workface', async () => {
    const f = await fixture(), before = useAppStore.getState(), sources: TopicKnowledgeSource[] = [{ kind: 'survey', zoneId: 'original-research', tabId: 'original-tab', regionId: 'original-note' }]
    await new ScratchTopics().renameTitle(f.workspace, f.second.topicId, f.first.title)
    await mount(createElement(TopicKnowledgeCapture, { target: { title: 'Original research', sources }, onClose: () => {} }))
    await settle(() => document.querySelectorAll('select option').length >= 3)
    const destinations = [...document.querySelectorAll<HTMLOptionElement>('select option')].filter(option => option.value.startsWith('view:'))
    expect(destinations.map(option => option.textContent)).toEqual([expect.stringContaining(f.first.directoryPath), expect.stringContaining(f.second.directoryPath)])
    expect(new Set(destinations.map(option => option.textContent)).size).toBe(2)
    await input(document.querySelector<HTMLSelectElement>('select')!, f.second.topicId); await click(button('Continue'))
    await settle(() => !!document.querySelector('textarea'))
    await click(button('Save knowledge')); await settle(() => !!api.topics.call && [...document.querySelectorAll('button')].some(node => node.textContent?.trim() === 'Continue'))
    const result = await f.owner.call('topic.knowledge.ls', { topicId: f.second.topicId })
    expect(result.entries).toContainEqual(expect.objectContaining({ title: 'Original research', form: 'reference', sources, content: '' }))
    await input(document.querySelector<HTMLSelectElement>('select')!, '__new_topic__')
    await input(document.querySelector<HTMLInputElement>('[role="dialog"] input')!, 'Research methods')
    await input(document.querySelectorAll<HTMLSelectElement>('[role="dialog"] select')[1]!, f.category.spaceId)
    await click(button('Continue')); await settle(() => !!document.querySelector('textarea'))
    expect((await f.owner.call('topic.ls', {})).topics.some(topic => topic.title === 'Research methods')).toBe(false)
    await click(button('Save knowledge'))
    await settle(() => !!document.querySelector('[role="alert"]') || !document.querySelector('.topic-knowledge-editor'), 400)
    expect(document.querySelector('[role="alert"]')?.textContent).toBeUndefined()
    expect(button('Continue')).toBeDefined()
    const created = (await f.owner.call('topic.ls', {})).topics.find(topic => topic.title === 'Research methods')!
    expect(created.categorySpaceIds).toEqual([f.category.spaceId])
    expect((await f.owner.call('topic.knowledge.ls', { topicId: created.topicId })).entries).toContainEqual(expect.objectContaining({ title: 'Original research', sources, form: 'reference' }))
    expect((await f.state.read())!.graph.tabs.map(tab => tab.tabId)).toEqual(f.tabs.map(tab => tab.id))
    expect((await f.state.read())!.graph.regions).toHaveLength(2); expect(api.sessions.stop).not.toHaveBeenCalled()
    expect(useAppStore.getState().tabs).toEqual(before.tabs); expect(useAppStore.getState().layouts).toEqual(before.layouts); expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
    for (const tab of Object.values(before.tabs)) expect(useAppStore.getState().tabs[tab.id]).toBe(tab)
  })
  it('keeps a captured target through later navigation and writes original revision/source metadata', async () => {
    const f = await fixture(), source: TopicKnowledgeSource = { kind: 'file', hostId: 'local', path: f.first.directoryPath + '/outcome/original.md', revision: 'original-source' }, saved = vi.fn()
    const notebookId = 'source:' + crypto.randomUUID(), library = await api.notebooks.read()
    const registered = await api.notebooks.apply({ expectedRevision: library.revision, operationId: crypto.randomUUID(), change: { kind: 'create', notebookId, name: 'Original notebook' } })
    const notebook: TopicKnowledgeSource = { kind: 'notebook', notebookId }
    await mount(createElement(TopicKnowledgeEditor, { target: { topicId: f.first.topicId, expectedResource: knowledgeResource(f.workspace, f.first), title: 'Selected source', sources: [source, notebook] }, onClose: () => {}, onSaved: saved }))
    await settle(() => !!document.querySelector('textarea'))
    await input(document.querySelector<HTMLTextAreaElement>('textarea')!, 'Bounded derived conclusion')
    useAppStore.setState(state => ({ workbenchSpaceSelection: { ...state.workbenchSpaceSelection!, topicId: f.second.topicId, zoneId: f.second.zoneId } }))
    await click(button('Save knowledge')); await settle(() => saved.mock.calls.length > 0)
    expect(saved.mock.calls[0]![0]).toMatchObject({ topicId: f.first.topicId, sources: [source, notebook], content: 'Bounded derived conclusion' })
    expect((await f.owner.call('topic.knowledge.ls', { topicId: f.second.topicId })).entries).toEqual([])
    await expect(openKnowledgeSource({ kind: 'notebook', notebookId: 'missing-original' })).rejects.toThrow('not confirmed')
    const before = useAppStore.getState(), read = vi.spyOn(api.notebooks, 'read')
    let release!: (value: typeof registered) => void
    read.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const opening = openKnowledgeSource(notebook)
    useAppStore.setState({ mainSurface: 'agents' }); release(registered); await opening
    expect(useAppStore.getState().mainSurface).toBe('agents')
    await openKnowledgeSource(notebook)
    expect(useAppStore.getState()).toMatchObject({ mainSurface: 'recall', recallNotebookId: notebookId })
    expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().layouts).toBe(before.layouts)
  })
  it('rejects a source Chat claim pointing to another Topic before navigation and uses general Space provenance for unknown objects', async () => {
    const f = await fixture(), navigation = vi.spyOn(useAppStore.getState(), 'openScratchTopic')
    await expect(openKnowledgeSource({ kind: 'topic', topicId: f.first.topicId, chatId: f.tabs[1]!.id, threadId: f.tabs[1]!.layout.activeRegionId })).rejects.toThrow('not uniquely confirmed')
    expect(navigation).not.toHaveBeenCalled()
    const original = useAppStore.getState()
    try {
      // Exercise the temporary observation synchronously; it is not a user graph edit to persist.
      useAppStore.setState({ spaceZoneBindings: {} })
      expect(selectedKnowledgeSources(f.workspace.id)?.sources).toEqual([{ kind: 'space', zoneId: f.first.zoneId, tabId: f.tabs[0]!.id, regionId: f.tabs[0]!.layout.activeRegionId }])
      useAppStore.setState(state => ({ tabs: { ...state.tabs, [f.tabs[0]!.id]: { ...state.tabs[f.tabs[0]!.id]!, topicId: 'view:obsolete-tag' } }, spaceZoneBindings: original.spaceZoneBindings }))
      expect(selectedKnowledgeSources(f.workspace.id)?.sources).toEqual([{ kind: 'topic', topicId: f.first.topicId, chatId: f.tabs[0]!.id, threadId: f.tabs[0]!.layout.activeRegionId }])
    } finally { useAppStore.setState({ tabs: original.tabs, spaceZoneBindings: original.spaceZoneBindings }) }
  })
  it('a Category Topic click selects its original Chat once while delayed metadata only refreshes content', async () => {
    const f = await fixture(), originalSpatial = await f.state.read()
    useAppStore.setState({ workbenchSpaceSelection: { workspaceId: f.workspace.id, spaceId: f.first.categorySpaceIds[0]!, zoneId: null, topicId: null, tabId: null, groupId: null, regionId: null } })
    const read = vi.mocked(api.scratch.readTopic).getMockImplementation()!
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    vi.mocked(api.scratch.readTopic).mockImplementation(async (workspace, id) => { await gate; return read(workspace, id) })
    await mount(createElement(WorkspaceTopicsPanel, { workspace: f.workspace, categorySpaceId: f.first.categorySpaceIds[0], onRevealDirectory: () => {} }))
    await settle(() => !!host.querySelector(`[data-topic-id="${f.second.topicId}"]`))
    const commits: unknown[] = []
    const unsubscribe = useAppStore.subscribe((next, previous) => {
      if (next.workbenchSpaceSelection !== previous.workbenchSpaceSelection || next.layouts !== previous.layouts) commits.push(next.workbenchSpaceSelection)
    })
    try {
      await click(host.querySelector(`[data-topic-id="${f.second.topicId}"]`)!)
      const chosen = useAppStore.getState()
      expect(chosen.workbenchSpaceSelection).toMatchObject({ topicId: f.second.topicId, tabId: f.tabs[1]!.id, regionId: f.tabs[1]!.layout.activeRegionId })
      await act(async () => { finish(); await gate })
      await settle(() => host.querySelector(`[data-topic-id="${f.second.topicId}"]`)?.getAttribute('aria-disabled') === 'false')
      expect(commits).toHaveLength(1)
      expect(useAppStore.getState().workbenchSpaceSelection).toBe(chosen.workbenchSpaceSelection)
      expect(useAppStore.getState().layouts).toBe(chosen.layouts)
      expect(useAppStore.getState().tabs).toBe(chosen.tabs)
      expect(useAppStore.getState().agentComposerDrafts).toEqual(chosen.agentComposerDrafts)
      expect(api.sessions.stop).not.toHaveBeenCalled()
      expect((await f.state.read())!.graph).toEqual(originalSpatial!.graph)
    } finally { unsubscribe() }
  })

  it.each(['category', 'other-topic'] as const)('a late Topic read preserves a newer %s choice', async destination => {
    const f = await fixture(), read = vi.mocked(api.scratch.readTopic).getMockImplementation()!
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    vi.mocked(api.scratch.readTopic).mockImplementation(async (workspace, id) => { await gate; return read(workspace, id) })
    let opening!: Promise<boolean>
    await act(async () => { opening = useAppStore.getState().openScratchTopic(f.second.topicId, f.workspace.id) })
    const later = destination === 'category'
      ? { workspaceId: f.workspace.id, spaceId: f.category.spaceId, zoneId: null, topicId: null, tabId: null, groupId: null, regionId: null }
      : { workspaceId: f.workspace.id, spaceId: f.first.categorySpaceIds[0]!, zoneId: f.first.zoneId, topicId: f.first.topicId, tabId: f.tabs[0]!.id, groupId: f.layout.activeGroupId, regionId: f.tabs[0]!.layout.activeRegionId }
    await act(async () => { useAppStore.setState({ workbenchSpaceSelection: later }); finish(); expect(await opening).toBe(false) })
    expect(useAppStore.getState().workbenchSpaceSelection).toBe(later)
    expect(useAppStore.getState().tabs).toEqual(Object.fromEntries(f.tabs.map(tab => [tab.id, tab])))
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

  it('a failed Topic metadata read retains the chosen original Chat and reports recovery', async () => {
    const f = await fixture()
    vi.mocked(api.scratch.readTopic).mockRejectedValue(new Error('Private Topic metadata unavailable'))
    await expect(useAppStore.getState().openScratchTopic(f.second.topicId, f.workspace.id)).rejects.toThrow('Private Topic metadata unavailable')
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ topicId: f.second.topicId, tabId: f.tabs[1]!.id, regionId: f.tabs[1]!.layout.activeRegionId })
    expect(useAppStore.getState().error).toMatch(/Private Topic metadata unavailable/); expect(useAppStore.getState().errorNoticeContext?.summary).toMatch(/Topic metadata.*retry this Topic/i)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

  it('a Topic Zone opens all its Tabs across Groups from another active Topic without inventing a Chat', async () => {
    const f = await fixture()
    const extra = { ...createWorkbenchTab('chat:second-first-topic', { kind: 'launcher', regionId: 'thread:second-first-topic', workspaceId: f.workspace.id }), topicId: f.first.topicId, space: f.tabs[0]!.space }
    const groups = [createWorkspaceLayout('a-left', [f.tabs[0]!.id]), createWorkspaceLayout('a-right', [extra.id]), createWorkspaceLayout('b-current', [f.tabs[1]!.id])]
    const layout = { activeGroupId: 'b-current', groups: groups.flatMap(item => item.groups), root: { type: 'split' as const, direction: 'horizontal' as const, ratio: 0.5, first: groups[0]!.root, second: { type: 'split' as const, direction: 'vertical' as const, ratio: 0.5, first: groups[1]!.root, second: groups[2]!.root } } }
    const original = await f.state.read(), graph = original!.graph
    graph.tabs.push({ tabId: extra.id, zoneId: f.first.zoneId, workspaceId: f.workspace.id, name: null, regionIds: [extra.layout.activeRegionId] })
    graph.regions.push({ tabId: extra.id, regionId: extra.layout.activeRegionId, kind: 'launcher', agentSessionId: null, runId: null, execution: null })
    graph.layouts[f.workspace.id] = layout
    await f.state.commit({ expectedRevision: original!.revision, graph })
    const tabs = { ...useAppStore.getState().tabs, [extra.id]: extra }
    useAppStore.setState({ tabs, layouts: { [f.workspace.id]: layout }, workbenchSpaceSelection: { workspaceId: f.workspace.id, spaceId: f.first.categorySpaceIds[0]!, zoneId: null, topicId: null, tabId: null, groupId: null, regionId: null } })
    await mount(createElement(WorkspaceTopicsPanel, { workspace: f.workspace, categorySpaceId: f.first.categorySpaceIds[0], onRevealDirectory: () => {} }))
    await settle(() => !!host.querySelector(`[data-topic-id="${f.first.topicId}"]`))
    const current = useAppStore.getState()
    expect(resolveDesktopSpaceSelection(current, workbenchSelectionCatalog(current), { spaceId: f.first.categorySpaceIds[0]!, zoneId: f.first.zoneId })).toMatchObject({ zoneId: f.first.zoneId, topicId: f.first.topicId, tabId: null, groupId: null })
    expect(() => resolveDesktopSpaceSelection(current, workbenchSelectionCatalog(current), { spaceId: f.first.categorySpaceIds[0]!, zoneId: f.first.zoneId, groupId: 'b-current' })).toThrow()
    await click(host.querySelector(`[data-topic-id="${f.first.topicId}"]`)!)
    await settle(() => host.querySelector(`[data-topic-id="${f.first.topicId}"]`)?.getAttribute('aria-disabled') === 'false')
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ topicId: f.first.topicId, zoneId: f.first.zoneId, tabId: null, groupId: null })
    expect(useAppStore.getState().tabs).toBe(tabs)
    expect(useAppStore.getState().layouts[f.workspace.id]).toBe(layout)
    await act(async () => root!.render(createElement(WorkspaceWorkbench, { workspaceId: f.workspace.id })))
    await settle(() => host.querySelectorAll('button.workbench-tab').length === 2)
    expect([...host.querySelectorAll('button.workbench-tab')].map(tab => tab.getAttribute('data-workbench-tab-id')).sort()).toEqual([f.tabs[0]!.id, extra.id].sort())
    await act(async () => useAppStore.getState().focusTabGroup(f.workspace.id, 'a-right'))
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ topicId: f.first.topicId, zoneId: f.first.zoneId, tabId: extra.id, groupId: 'a-right' })
    expect(api.sessions.stop).not.toHaveBeenCalled()
    expect((await f.state.read())!.graph.tabs.map(tab => tab.tabId).sort()).toEqual([...f.tabs.map(tab => tab.id), extra.id].sort())
  })

  it('Category selection clears Topic current marking and a Chat chip opens its exact Topic once', async () => {
    const f = await fixture()
    useAppStore.setState({ workbenchSpaceSelection: { workspaceId: f.workspace.id, spaceId: f.first.categorySpaceIds[0]!, zoneId: null, topicId: null, tabId: null, groupId: null, regionId: null } })
    await mount(createElement(WorkspaceTopicsPanel, { workspace: f.workspace, categorySpaceId: f.first.categorySpaceIds[0], onRevealDirectory: () => {} }))
    await settle(() => !!host.querySelector(`[data-topic-tab-id="${f.tabs[1]!.id}"]`))
    expect(host.querySelector('[aria-current="page"]')).toBeNull()
    const choices: unknown[] = []
    const unsubscribe = useAppStore.subscribe((next, previous) => { if (next.workbenchSpaceSelection !== previous.workbenchSpaceSelection) choices.push(next.workbenchSpaceSelection) })
    try {
      await click(host.querySelector(`[data-topic-tab-id="${f.tabs[1]!.id}"]`)!)
      await settle(() => useAppStore.getState().workbenchSpaceSelection?.tabId === f.tabs[1]!.id)
      expect(choices).toHaveLength(1)
      expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: f.first.categorySpaceIds[0]!, zoneId: f.second.zoneId, topicId: f.second.topicId, tabId: f.tabs[1]!.id })
      expect(api.sessions.stop).not.toHaveBeenCalled()
    } finally { unsubscribe() }
  })

  it('the secondary Category directory persists through Topic clicks and knowledge toggles without duplicate Chats', async () => {
    const f = await fixture(), foreign = (await f.owner.call('topic.inspect', { topicId: f.second.topicId })).topic!
    await moveKnowledgeTopic(foreign, f.category.spaceId)
    useAppStore.setState({ explorerCollapsed: { [f.workspace.id]: true } })
    const original = await entry(f.owner, f.first.topicId, 'Original Topic conclusion')
    await entry(f.owner, f.second.topicId, 'Original other Topic conclusion')
    await mount(createElement(WorkspaceFilesTool, { workspace: f.workspace, isScratch: true, visible: true }))
    const ids = () => [...host.querySelectorAll('[data-topic-id]')].map(node => node.getAttribute('data-topic-id'))
    await settle(() => ids().length === 1)
    expect(ids()).toEqual([f.first.topicId])
    expect(host.querySelector('[data-topic-chat-id]')).toBeNull()
    await click(host.querySelector(`[data-topic-id="${f.first.topicId}"]`)!)
    await settle(() => useAppStore.getState().workbenchSpaceSelection?.topicId === f.first.topicId)
    expect(ids()).toEqual([f.first.topicId])
    const before = useAppStore.getState()
    await click(button('Show Knowledge'))
    await settle(() => host.querySelector('.topic-knowledge-row')?.textContent?.includes(original.title) === true)
    expect(host.querySelectorAll('[data-knowledge-topic-id]')).toHaveLength(1)
    await input(host.querySelector<HTMLInputElement>('[aria-label="Search this Topic"]')!, 'Original')
    await click(button('Search'))
    await settle(() => vi.mocked(api.topics.call).mock.calls.some(call => call[0] === 'topic.knowledge.search') && !host.textContent!.includes('Reading knowledge…'))
    expect(api.topics.call).toHaveBeenCalledWith('topic.knowledge.search', {
      topicId: f.first.topicId, spaceId: f.first.categorySpaceIds[0], query: 'Original', limit: 100, includeEntryResources: true
    })
    const searchIndex = vi.mocked(api.topics.call).mock.calls.map(([method, params]) =>
      method === 'topic.knowledge.search' && 'query' in params && params.query === 'Original').lastIndexOf(true)
    expect(searchIndex).toBeGreaterThanOrEqual(0)
    const receipt = await vi.mocked(api.topics.call).mock.results[searchIndex]!.value as Awaited<ReturnType<typeof f.owner.call<'topic.knowledge.search'>>>
    const resultCount = receipt.entries.length + receipt.documents.length
    await settle(() => host.querySelector('.topic-knowledge-results__label')?.textContent === `${resultCount} ${resultCount === 1 ? 'result' : 'results'}`)
    expect(host.querySelectorAll('.topic-knowledge-row')).toHaveLength(resultCount)
    expect(host.querySelectorAll('[data-knowledge-topic-id]')).toHaveLength(1)
    expect([...host.querySelectorAll('[data-document-path]')].map(row => row.getAttribute('data-document-path')).sort()).toEqual(receipt.documents.map(document => document.target.path).sort())
    expect(receipt.entries.every(item => item.topicId === f.first.topicId)).toBe(true)
    expect(receipt.documents.every(item => item.topicId === f.first.topicId)).toBe(true)
    const results = host.querySelector('.topic-knowledge-list')!.textContent
    await click(button('Show Topics'))
    expect(ids()).toEqual([f.first.topicId])
    expect(host.querySelector('.topic-navigation-panel__knowledge')!.hasAttribute('hidden')).toBe(true)
    await click(button('Show Knowledge'))
    expect(host.querySelector<HTMLInputElement>('[aria-label="Search this Topic"]')!.value).toBe('Original')
    expect(host.querySelector('.topic-knowledge-list')!.textContent).toBe(results)
    expect(useAppStore.getState().layouts).toBe(before.layouts)
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(api.sessions.stop).not.toHaveBeenCalled()
    await click(button('Show Topics'))
    await act(async () => useAppStore.setState({ workbenchSpaceSelection: { ...useAppStore.getState().workbenchSpaceSelection!, spaceId: f.category.spaceId, zoneId: null, topicId: null, tabId: null, groupId: null, regionId: null } }))
    await settle(() => ids()[0] === f.second.topicId)
    await click(host.querySelector(`[data-topic-id="${f.second.topicId}"]`)!)
    await settle(() => useAppStore.getState().workbenchSpaceSelection?.topicId === f.second.topicId)
    expect(ids()).toEqual([f.second.topicId])
    expect(host.querySelector('[data-topic-chat-id]')).toBeNull()
    expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ spaceId: f.category.spaceId, zoneId: f.second.zoneId, tabId: f.tabs[1]!.id })
  })

  it('Category-only knowledge searches All Topics with accurate source identities and keeps the original workface', async () => {
    const f = await fixture()
    await entry(f.owner, f.first.topicId, 'Shared conclusion one')
    await entry(f.owner, f.second.topicId, 'Shared conclusion two')
    useAppStore.setState({ explorerCollapsed: { [f.workspace.id]: true }, workbenchSpaceSelection: { ...useAppStore.getState().workbenchSpaceSelection!,
      spaceId: directoryIdentity(f.workspace.hostId, f.workspace.path), zoneId: null, topicId: null, tabId: null, groupId: null, regionId: null } })
    await mount(createElement(WorkspaceFilesTool, { workspace: f.workspace, isScratch: true, visible: true }))
    const before = useAppStore.getState()
    await click(button('Show Knowledge'))
    expect(host.textContent).toContain('All Topics')
    expect(api.topics.call).not.toHaveBeenCalledWith('topic.knowledge.ls', expect.anything())
    await input(host.querySelector<HTMLInputElement>('[aria-label="Search all Topics"]')!, 'Shared conclusion')
    await click(button('Search'))
    await settle(() => host.querySelectorAll('.topic-knowledge-row').length === 2)
    expect(api.topics.call).toHaveBeenCalledWith('topic.knowledge.search', { query: 'Shared conclusion', limit: 100, includeEntryResources: true })
    expect([...host.querySelectorAll('[data-knowledge-topic-id]')].map(row => row.getAttribute('data-knowledge-topic-id')).sort()).toEqual([f.first.topicId, f.second.topicId].sort())
    await click(host.querySelector(`[data-knowledge-topic-id="${f.second.topicId}"]`)!)
    await click(button('Edit knowledge'))
    await settle(() => !!document.querySelector('[role="dialog"]'))
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')!.value).toBe('Shared conclusion two')
    await click(button('Cancel'))
    await click(button('Show Topics')); await click(button('Show Knowledge'))
    expect(host.querySelector<HTMLInputElement>('[aria-label="Search all Topics"]')!.value).toBe('Shared conclusion')
    expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
    expect(useAppStore.getState().layouts).toBe(before.layouts)
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

  it('project-scoped Knowledge asks the Host owner for only the selected project', async () => {
    const f = await fixture(true)
    const firstCategorySpaceId = f.category.spaceId
    await writeFile(join(f.first.directoryPath, 'outcome', 'project-scope.md'), 'Project scoped Markdown')
    await entry(f.owner, f.second.topicId, 'Project scoped other')
    useAppStore.setState({
      workbenchSpaceSelection: { ...useAppStore.getState().workbenchSpaceSelection!, spaceId: firstCategorySpaceId,
        zoneId: null, topicId: null, tabId: null, groupId: null, regionId: null },
      explorerCollapsed: { [f.workspace.id]: true }
    })
    const view = (categorySpaceId: string) => createElement(TopicNavigationPanel, { workspace: f.workspace,
      topics: f.topics, categorySpaceId, initialView: 'knowledge', visible: true, onRevealDirectory: vi.fn() })
    await mount(view(firstCategorySpaceId))
    const field = host.querySelector<HTMLInputElement>('[aria-label="Search project knowledge"]')!
    expect(field.placeholder).toBe('Search project knowledge…')
    expect(host.querySelector('.topic-knowledge-empty')?.textContent).toContain('Find saved knowledge and files in this project.')
    expect(host.textContent).not.toContain('Search across all Topics')
    await input(field, 'Project scoped')
    await click(button('Search'))
    await settle(() => !!host.querySelector('[data-document-path="outcome/project-scope.md"]'))
    expect(host.textContent).toContain('Project scoped Markdown')
    expect(host.textContent).not.toContain('Project scoped other')
    expect(api.topics.call).toHaveBeenCalledWith('topic.knowledge.search', {
      spaceId: firstCategorySpaceId, query: 'Project scoped', limit: 100, includeEntryResources: true
    })
    const nextSpaceId = f.second.categorySpaceIds[0]!
    expect(nextSpaceId).not.toBe(firstCategorySpaceId)
    await act(async () => root!.render(view(nextSpaceId)))
    expect(host.querySelector('[data-document-path="outcome/project-scope.md"]')).toBeNull()
    const nextField = host.querySelector<HTMLInputElement>('[aria-label="Search project knowledge"]')!
    expect(nextField.value).toBe('')
    await input(nextField, 'Project scoped')
    await click(button('Search'))
    await settle(() => host.textContent!.includes('Project scoped other'))
    expect(host.textContent).not.toContain('Project scoped Markdown')
    await click(host.querySelector(`[data-knowledge-topic-id="${f.second.topicId}"]`)!)
    await click(button('Edit knowledge'))
    const editor = () => document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')
    await settle(() => !!editor())
    await input(editor()!, 'Retain my project draft')
    await act(async () => root!.render(view(firstCategorySpaceId)))
    expect(editor()).toBeNull()
    await act(async () => root!.render(view(nextSpaceId)))
    await settle(() => editor()?.value === 'Retain my project draft')
  })

  it('project scope isolates Markdown matches before the result limit', async () => {
    const f = await fixture(true)
    const firstCategorySpaceId = f.category.spaceId
    const query = 'sequoiaScope982'
    await writeFile(join(f.first.directoryPath, 'README.md'), `# Inbox ${query}`)
    for (let index = 0; index < 103; index += 1)
      await writeFile(join(f.second.directoryPath, `other-${index}.md`), `# Other ${query}`)
    const result = await f.owner.call('topic.knowledge.search', {
      categorySpaceId: firstCategorySpaceId, query, limit: 100, includeEntryResources: true
    })
    expect(result.documents.map(document => document.title)).toEqual(['README.md'])
    expect(result.entries).toEqual([])
    expect(result.entryResources).toEqual([])
    const exact = await f.owner.call('topic.knowledge.search', {
      categorySpaceId: firstCategorySpaceId, topicId: f.first.topicId, query, limit: 100, includeEntryResources: true
    })
    expect(exact.documents.map(document => document.topicId)).toEqual([f.first.topicId])
    const other = await f.owner.call('topic.knowledge.search', {
      categorySpaceId: firstCategorySpaceId, topicId: f.second.topicId, query, limit: 100, includeEntryResources: true
    })
    expect(other.documents).toEqual([])
    const global = await f.owner.call('topic.knowledge.search', { query, limit: 2 })
    expect(global.documents.some(document => document.topicId === f.second.topicId)).toBe(true)
  })

  it('unconfirmed selected Topic keeps Category navigation and refuses to broaden knowledge to All Topics', async () => {
    const f = await fixture()
    useAppStore.setState({ explorerCollapsed: { [f.workspace.id]: true }, workbenchSpaceSelection: { ...useAppStore.getState().workbenchSpaceSelection!, topicId: 'unconfirmed-topic' } })
    await mount(createElement(WorkspaceFilesTool, { workspace: f.workspace, isScratch: true, visible: true }))
    await settle(() => host.querySelectorAll('[data-topic-id]').length === 2)
    await click(button('Show Knowledge'))
    expect(host.textContent).toContain('selected Topic is still restoring')
    expect(host.querySelector('[aria-label="Search all Topics"]')).toBeNull()
    await click(button('Show Topics'))
    expect(host.querySelectorAll('[data-topic-id]')).toHaveLength(2)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

  it('Topic metadata reads retain the secondary directory order and later selection', async () => {
    const f = await fixture()
    useAppStore.setState({ explorerCollapsed: { [f.workspace.id]: true }, pinnedItems: {} })
    await mount(createElement(WorkspaceFilesTool, { workspace: f.workspace, isScratch: true, visible: true }))
    const ids = () => [...host.querySelectorAll('[data-topic-id]')].map(node => node.getAttribute('data-topic-id'))
    await settle(() => ids().length === 2)
    const order = ids(), before = useAppStore.getState().scratchTopicSnapshots[f.workspace.id]!.topics!.find(topic => topic.id === f.first.topicId)
    await click(host.querySelector(`[data-topic-id="${f.first.topicId}"]`)!)
    await settle(() => useAppStore.getState().scratchTopicSnapshots[f.workspace.id]!.topics!.find(topic => topic.id === f.first.topicId) !== before)
    expect(ids()).toEqual(order)
    expect(useAppStore.getState().workbenchSpaceSelection?.topicId).toBe(f.first.topicId)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

  it('global knowledge keeps prose, sources and editing when its source directory is unconfirmed and never guesses a file', async () => {
    const f = await fixture(), saved = await entry(f.owner, f.second.topicId, 'Source directory unavailable')
    await f.owner.call('topic.knowledge.write', { topicId: saved.topicId, entryId: saved.entryId, title: saved.title, content: '[Original note](notes/original.md)', form: saved.form, certainty: saved.certainty, sources: [{ kind: 'url', url: 'https://example.com/original-source' }], expectedRevision: saved.revision })
    const open = vi.spyOn(useAppStore.getState(), 'openFile')
    await mount(createElement(TopicKnowledgePanel, { workspace: f.workspace, topics: [] }))
    await input(host.querySelector<HTMLInputElement>('[aria-label="Search all Topics"]')!, saved.title)
    await click(button('Search')); await settle(() => host.querySelectorAll('.topic-knowledge-row').length === 1)
    await click(host.querySelector('.topic-knowledge-row')!)
    expect(host.textContent).toContain('source Topic directory is not confirmed')
    expect(host.querySelector('.topic-knowledge-entry .md-link--file')).toBeNull()
    expect(host.querySelector('.topic-knowledge-source')!.textContent).toContain('example.com/original-source')
    expect(open).not.toHaveBeenCalled()
    await click(button('Edit knowledge')); await settle(() => !!document.querySelector('[role="dialog"]'))
    expect(document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!.value).toBe('[Original note](notes/original.md)')
    expect(button('Save knowledge').disabled).toBe(false)
    expect(vi.mocked(api.topics.call).mock.calls.filter(([method]) => method === 'topic.knowledge.write')).toEqual([])
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

})

describe('Desktop Knowledge draft exit', () => {
  const editor = () => document.querySelector<HTMLElement>('.topic-knowledge-editor')
  const confirmation = () => Array.from(document.querySelectorAll('[role="dialog"]')).find(dialog =>
    dialog.querySelector('.confirmation-dialog__title')?.textContent === 'Discard knowledge draft?')
  const fields = () => ({
    title: editor()!.querySelector<HTMLInputElement>('input')!,
    content: editor()!.querySelector<HTMLTextAreaElement>('textarea')!,
    certainty: editor()!.querySelectorAll<HTMLSelectElement>('select')[1]!,
    scope: editor()!.querySelectorAll<HTMLInputElement>('input')[1]!,
  })
  const values = () => Object.fromEntries(Object.entries(fields()).map(([name, field]) => [name, field.value]))
  const writes = () => vi.mocked(api.topics.call).mock.calls.filter(([method]) => method === 'topic.knowledge.write')
  const fieldEdits = { title: 'Draft title', content: 'Original draft line\nFollow-up', certainty: 'fact', scope: 'My draft scope' }
  async function typeDraft() {
    for (const [name, field] of Object.entries(fields())) await input(field, fieldEdits[name as keyof typeof fieldEdits])
  }
  async function closeFrom(action: 'Escape' | 'scrim' | 'Cancel') {
    if (action === 'Cancel') { await click(button('Cancel')); return }
    if (action === 'Escape') {
      await act(async () => {
        const focused = document.activeElement!
        focused.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      return
    }
    const scrim = Array.from(document.querySelectorAll<HTMLElement>('.dialog-scrim[data-state="open"]')).at(-1)!
    await act(async () => {
      scrim.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', isPrimary: true, button: 0 }))
      scrim.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'mouse', isPrimary: true, button: 0 }))
      scrim.click()
    })
  }
  async function openKnowledge(mode: 'new' | 'edit') {
    const f = await fixture(), topic = f.topics.find(item => item.id === f.first.topicId)!
    const initialWorkface = useAppStore.getState()
    const saved = mode === 'edit' ? await entry(f.owner, topic.id, 'Saved original note') : null
    const other = await entry(f.owner, f.second.topicId, 'Other topic note')
    const navigation = (observation: typeof topic | undefined) => createElement(TopicNavigationPanel, {
      workspace: f.workspace, topic: observation, topics: f.topics, visible: true, selectedTopicId: topic.id, onRevealDirectory: vi.fn(),
    })
    await mount(navigation(topic))
    await click(button('Show Knowledge'))
    if (saved) {
      await settle(() => host.querySelector('.topic-knowledge-row') !== null)
      await click(host.querySelector('.topic-knowledge-row')!)
    }
    const launcher = button(saved ? 'Edit knowledge' : 'New knowledge')
    const reopen = async () => {
      await act(async () => launcher.focus())
      await click(launcher)
      await settle(() => Boolean(editor()?.querySelector('textarea')))
      await act(async () => new Promise(resolve => setTimeout(resolve, 20)))
    }
    await reopen()
    return { ...f, topic, saved, other, reopen, navigation, initialWorkface, launcher }
  }

  it.each([
    { mode: 'new', action: 'Escape' }, { mode: 'new', action: 'scrim' },
    { mode: 'edit', action: 'Escape' }, { mode: 'edit', action: 'scrim' },
  ] as const)('keeps the original $mode draft when $action asks to close', async ({ mode, action }) => {
    const f = await openKnowledge(mode)
    const before = values()
    const savedPath = f.saved && join(f.first.directoryPath, 'knowledge', f.saved.entryId + '.json')
    const originalBytes = savedPath ? await readFile(savedPath, 'utf8') : null
    expect([...editor()!.querySelectorAll('form label')].map(label => label.firstChild?.textContent))
      .toEqual(['Title', 'Knowledge', 'Form', 'Status', 'Applies to'])
    await typeDraft()
    await act(async () => fields().content.focus())
    await closeFrom(action)
    expect(confirmation()?.textContent ?? '').toContain('Discard knowledge draft?')
    expect(confirmation()?.textContent).toContain(f.topic.title)
    expect(confirmation()?.textContent).toContain(f.saved?.title ?? 'New knowledge note')
    await settle(() => document.activeElement === button('Keep editing'))
    await click(button('Keep editing'))
    await settle(() => !confirmation())
    expect(values()).toEqual(fieldEdits)

    await closeFrom('Cancel')
    await settle(() => document.activeElement === button('Keep editing'))
    await closeFrom('Escape')
    await settle(() => !confirmation())
    expect(values()).toEqual(fieldEdits)
    await closeFrom('Cancel')
    await settle(() => document.activeElement === button('Keep editing'))
    await click(button('Discard draft'))
    await settle(() => !editor() && !confirmation())
    expect(writes()).toEqual([])
    if (savedPath) expect(await readFile(savedPath, 'utf8')).toBe(originalBytes)
    else await expect(access(join(f.first.directoryPath, 'knowledge'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await f.owner.call('topic.knowledge.ls', { topicId: f.second.topicId, limit: 10 })).entries).toEqual([f.other])
    const after = useAppStore.getState()
    expect(after.tabs).toBe(f.initialWorkface.tabs)
    expect(after.workbenchSpaceSelection).toBe(f.initialWorkface.workbenchSpaceSelection)
    expect(after.sessions).toBe(f.initialWorkface.sessions)
    expect(after.agentComposerDrafts).toBe(f.initialWorkface.agentComposerDrafts)
    expect(api.sessions.stop).not.toHaveBeenCalled()
    await f.reopen()
    expect(values()).toEqual(before)
  })

  it.each(['new', 'edit'] as const)('closes unchanged %s and saves only after an explicit submit', async mode => {
    const f = await openKnowledge(mode)
    await closeFrom('Cancel')
    await settle(() => !editor())
    expect(confirmation()).toBeUndefined()
    expect(writes()).toEqual([])
    await f.reopen()
    await typeDraft()
    await click(button('Save knowledge'))
    await act(async () => { await Promise.allSettled([...pendingOwnerCalls]) })
    await settle(() => !editor())
    expect(confirmation()).toBeUndefined()
    expect(writes()).toEqual([['topic.knowledge.write', {
      topicId: f.topic.id, expectedResource: knowledgeResource(f.workspace, f.first), entryId: f.saved?.entryId ?? expect.any(String), expectedRevision: f.saved?.revision ?? null,
      ...fieldEdits, form: 'derived', sources: [],
    }]])
    const stored = await f.owner.call('topic.knowledge.ls', { topicId: f.topic.id, limit: 10 })
    expect(stored.entries).toEqual([expect.objectContaining({ ...fieldEdits, topicId: f.topic.id })])
  })

  it('keeps the captured draft through a missing Topic observation and a newer saved revision', async () => {
    const f = await openKnowledge('edit'), saved = f.saved!
    await typeDraft()
    await closeFrom('Cancel')
    await settle(() => Boolean(confirmation()))
    await act(async () => root!.render(f.navigation(undefined)))
    await settle(() => !editor())
    expect(confirmation()).toBeUndefined()
    const newer = (await f.owner.call('topic.knowledge.write', {
      topicId: saved.topicId, entryId: saved.entryId, expectedRevision: saved.revision, title: saved.title,
      content: 'Externally updated original', certainty: saved.certainty, form: saved.form, sources: saved.sources,
    })).entry
    await act(async () => root!.render(f.navigation({ ...f.topic })))
    await settle(() => Boolean(confirmation()))
    expect(confirmation()?.textContent).toContain(saved.title)
    expect(values()).toEqual(fieldEdits)
    await click(button('Keep editing'))
    await click(button('Save knowledge'))
    await act(async () => { await Promise.allSettled([...pendingOwnerCalls]) })
    await settle(() => Boolean(editor()?.querySelector('[role="alert"]')))
    expect(writes()).toEqual([['topic.knowledge.write', expect.objectContaining({
      topicId: saved.topicId, entryId: saved.entryId, expectedRevision: saved.revision, content: fieldEdits.content,
    })]])
    expect(values()).toEqual(fieldEdits)
    expect((await f.owner.call('topic.knowledge.ls', { topicId: saved.topicId, limit: 10 })).entries).toEqual([newer])
  })
})

describe('Desktop Knowledge draft exit through the Files surface', () => {
  const editor = () => document.querySelector<HTMLElement>('.topic-knowledge-editor')
  const alert = () => editor()?.querySelector('[role="alert"]')
  const field = () => editor()!.querySelector<HTMLTextAreaElement>('textarea')!
  const draft = { title: 'A private draft', content: 'Original first line\nThe latest unsaved draft', scope: 'private applicability' }
  function Shell0845({ workspace }: { workspace: WorkspaceRecord }) {
    const [open, setOpen] = useState(false)
    useEffect(() => {
      const listener = (event: KeyboardEvent) => {
        const editable = event.target instanceof HTMLElement && event.target.matches('textarea, input')
        if (routeWindowShortcut(event, true, editable, { 'quick-switch.toggle': () => { setOpen(value => !value); return true } })) event.preventDefault()
      }
      document.addEventListener('keydown', listener, true)
      return () => document.removeEventListener('keydown', listener, true)
    }, [])
    return createElement('div', {},
      createElement('button', { 'data-later-focus': true }, 'Later chosen focus'),
      createElement(WorkspaceSidebar),
      createElement(WorkspaceFilesTool, { workspace, isScratch: true, visible: true }),
      createElement(QuickSwitcher, { open, onClose: () => setOpen(false) }))
  }
  async function start(f: Awaited<ReturnType<typeof fixture>>) {
    useAppStore.setState({ explorerCollapsed: { [f.workspace.id]: true } })
    await mount(createElement(Shell0845, { workspace: f.workspace }))
    await click(button('Show Knowledge'))
    const launcher = button('New knowledge')
    await act(async () => launcher.focus())
    await click(launcher)
    await settle(() => !!editor()?.querySelector('textarea'))
    await input(editor()!.querySelectorAll<HTMLInputElement>('input')[0]!, draft.title)
    await input(field(), draft.content)
    await input(editor()!.querySelectorAll<HTMLInputElement>('input')[1]!, draft.scope)
    return { launcher, focusLater: host.querySelector<HTMLButtonElement>('[data-later-focus]')! }
  }
  function hold() {
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    return { wait, release }
  }
  function writes() {
    return vi.mocked(api.topics.call).mock.calls.filter(([method]) => method === 'topic.knowledge.write').map(([, params]) => params)
  }
  async function escape(node: Element) {
    await act(async () => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  }
  async function scrim() {
    const node = [...document.querySelectorAll<HTMLElement>('.dialog-scrim[data-state="open"]')].at(-1)!
    await act(async () => {
      node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', isPrimary: true, button: 0 }))
      node.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'mouse', isPrimary: true, button: 0 }))
      node.click()
    })
  }
  async function selectTopic(f: Awaited<ReturnType<typeof fixture>>, index: 0 | 1) {
    const tab = f.tabs[index]!
    await act(async () => useAppStore.getState().activateTab(f.workspace.id, f.layout.activeGroupId, tab.id))
    await settle(() => useAppStore.getState().workbenchSpaceSelection?.topicId === tab.topicId)
  }
  async function quickSwitch(f: Awaited<ReturnType<typeof fixture>>, index: 0 | 1) {
    await act(async () => editor()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', metaKey: true, bubbles: true, cancelable: true })))
    await settle(() => !!document.querySelector('input[aria-label="Search sessions and tabs"]'))
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Search sessions and tabs"]')!
    await input(search, 'healthy:' + f.tabs[index]!.topicId)
    await settle(() => document.querySelectorAll('.quick-switch [role="option"]').length === 1)
    await act(async () => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    await settle(() => useAppStore.getState().workbenchSpaceSelection?.topicId === f.tabs[index]!.topicId)
  }
  // Let the real disk operation settle before checking the rendered outcome, even on a loaded machine.
  async function awaitTopicRequest(method: 'topic.knowledge.write' | 'topic.knowledge.search', from: number) {
    const calls = vi.mocked(api.topics.call).mock
    const index = () => calls.calls.findIndex(([name], position) => position >= from && name === method)
    await settle(() => index() >= 0)
    await act(async () => { await calls.results[index()]!.value })
  }

  async function reopen(f: Awaited<ReturnType<typeof fixture>>) {
    await act(async () => root!.unmount())
    root = null
    await mount(createElement(Shell0845, { workspace: f.workspace }))
    await click(button('Show Knowledge'))
    await click(button('New knowledge'))
    await settle(() => !!editor()?.querySelector('textarea'))
  }

  it('recovers a persisted draft after remount and clears only the explicitly discarded original row', async () => {
    const f = await fixture()
    const write = vi.spyOn(api.ui, 'writeKnowledgeDraft')
    await start(f)
    await settle(() => write.mock.calls.length > 0)
    const [key, , first] = write.mock.calls[0]!
    expect(first!.draft.fields).toMatchObject(draft)
    await reopen(f)
    expect(field().value, 'The remounted Files editor must recover the original content').toBe(draft.content)
    expect([...editor()!.querySelectorAll('input')].map(input => input.value)).toEqual([draft.title, draft.scope])
    await click(button('Cancel'))
    await click(button('Discard draft'))
    await settle(() => !editor())
    expect(await api.ui.readKnowledgeDraft(key)).toBeNull()
    await click(button('New knowledge'))
    expect(field().value).toBe('')
    expect(writes()).toHaveLength(0)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

  it('never replaces newer input with a late initial read or drops the saved row on conflict discard', async () => {
    const f = await fixture(), gate = hold()
    const read = vi.spyOn(api.ui, 'readKnowledgeDraft')
    const write = vi.spyOn(api.ui, 'writeKnowledgeDraft')
    const target = { topicId: f.first.topicId, expectedResource: knowledgeResource(f.workspace, f.first) }
    const held = { revision: 'other-view', draft: { target, entryId: mintObjectId(), fields: {
      ...draft, content: 'Original saved draft', form: 'derived' as const, certainty: 'proposal' as const } } }
    read.mockImplementationOnce(async () => { await gate.wait; return held })
    try {
      await start(f)
      gate.release()
      await settle(() => !!editor()?.textContent?.includes('Another saved draft'))
      expect(field().value).toBe(draft.content)
      await click(button('Cancel'))
      await click(button('Discard draft'))
      await settle(() => !editor())
      expect(write).not.toHaveBeenCalled()
      expect(writes()).toHaveLength(0)
    } finally { gate.release() }
  })

  it('keeps newer input when the earlier confirmed write returns and advances only the original revision', async () => {
    const f = await fixture(), gate = hold()
    await start(f)
    let submitted: TopicKnowledge | undefined
    vi.mocked(api.topics.call).mockImplementation((async (method, params) => {
      if (method !== 'topic.knowledge.write') return f.owner.call(method, params)
      const result = await f.owner.call('topic.knowledge.write', params as TopicKnowledgeWrite)
      submitted = result.entry
      await gate.wait
      return result
    }) as typeof api.topics.call)
    try {
      await click(button('Save knowledge'))
      await settle(() => Boolean(submitted))
      expect(field().disabled).toBe(false)
      await input(field(), 'Newer input')
      gate.release()
      await settle(() => !editor() || !button('Cancel').disabled)
      expect(editor()?.querySelector('textarea')?.value, 'Late save must keep newer input').toBe('Newer input')
      expect(submitted!.content).toBe(draft.content)
      await reopen(f)
      expect(field().value).toBe('Newer input')
      const revision = submitted!.revision
      await click(button('Save knowledge'))
      await settle(() => !editor())
      expect(writes()).toHaveLength(2)
      expect(writes()[1]).toMatchObject({ entryId: submitted!.entryId, expectedRevision: revision, content: 'Newer input' })
    } finally { gate.release() }
  })

  it('restores an unknown submission without replaying it when Files is rebuilt', async () => {
    const f = await fixture()
    await start(f)
    vi.mocked(api.topics.call).mockImplementation((async (method, params) => {
      const result = await f.owner.call(method, params)
      if (method === 'topic.knowledge.write') throw new Error('Lost receipt')
      return result
    }) as typeof api.topics.call)
    await click(button('Save knowledge'))
    await settle(() => !!alert())
    await input(field(), 'Newer input after unknown')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)) })
    await reopen(f)
    expect(field().value).toBe('Newer input after unknown')
    await click(button('Check saved entry'))
    await settle(() => !!editor()?.textContent?.includes('Use saved entry'))
    await click(button('Use saved entry'))
    expect(field().value).toBe('Newer input after unknown')
    expect(writes()).toHaveLength(1)
  })

  async function planCollection() {
    const source = { title: 'Original research', sources: [{ kind: 'survey' as const, zoneId: 'research' }], noteIds: ['original-note'] }
    const close = vi.fn(), saved = vi.fn()
    const open = () => mount(createElement(TopicKnowledgeCapture, { target: source, onClose: close, onSaved: saved }))
    await open()
    await settle(() => document.querySelectorAll('select option').length >= 3)
    await input(document.querySelector<HTMLSelectElement>('select')!, '__new_topic__')
    await input(document.querySelector<HTMLInputElement>('[role="dialog"] input')!, 'Collected findings')
    await click(button('Continue'))
    await settle(() => !!editor()?.querySelector('textarea'))
    return { source, close, saved, open }
  }

  it('shows the actual renamed default project once when collecting to a new Topic', async () => {
    await fixture()
    const categories = useAppStore.getState().topicCategories
    const inbox = categories.find(category => category.categoryId === INBOX_CATEGORY_ID)!
    expect(inbox).toBeDefined()
    useAppStore.setState({ topicCategories: categories.map(item => item === inbox ? { ...item, title: 'My notebook' } : item) })
    await mount(createElement(TopicKnowledgeCapture, { target: { title: 'Research', sources: [{ kind: 'survey', zoneId: 'research' }] }, onClose: () => {} }))
    await settle(() => document.querySelectorAll('select option').length >= 3)
    await input(document.querySelector<HTMLSelectElement>('select')!, '__new_topic__')
    const project = document.querySelectorAll('select')[1]!
    expect(project.selectedOptions[0]?.textContent).toBe('My notebook')
    expect([...project.options].filter(option => option.textContent === 'My notebook')).toHaveLength(1)
    expect(project.options.length).toBeGreaterThan(1)
  })

  it('leaves no Topic or Zone on either layer of collection cancellation', async () => {
    const f = await fixture(), original = await f.state.read(), before = await f.owner.call('topic.ls', {})
    const { close } = await planCollection()
    expect((await f.owner.call('topic.ls', {})).topics, 'Continue must not create a destination').toEqual(before.topics)
    await click(button('Cancel'))
    await settle(() => !editor())
    await click(button('Cancel'))
    expect(close).toHaveBeenCalledTimes(1)
    expect((await f.owner.call('topic.ls', {})).topics).toEqual(before.topics)
    expect((await f.state.read())!.graph.zones).toEqual(original!.graph.zones)
    expect(writes()).toHaveLength(0)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

  it.each(['creation', 'entry'] as const)('continues an interrupted %s on the same collection identity after remount', async phase => {
    const f = await fixture()
    const { open, source, saved } = await planCollection()
    const ids: string[] = []
    let interrupted = false
    vi.mocked(api.topics.call).mockImplementation((async (method, params) => {
      if (method === 'topic.create') ids.push((params as { topicId: string }).topicId)
      if (!interrupted && phase === 'entry' && method === 'topic.knowledge.write') {
        interrupted = true
        throw new AgentMuxError('Rejected before write', 'INVALID_CONTROL_REQUEST')
      }
      const result = await f.owner.call(method, params)
      if (method === 'topic.create' && phase === 'creation') throw new Error('Lost creation receipt')
      return result
    }) as typeof api.topics.call)
    await input(field(), 'Evidence')
    const submit = button('Save knowledge')
    await act(async () => { submit.click(); submit.click() })
    await settle(() => !!alert())
    expect(ids).toHaveLength(1)
    await act(async () => root!.unmount())
    root = null
    source.noteIds = ['later-note']
    await open()
    await settle(() => !!editor()?.querySelector('textarea'))
    expect(field().value).toBe('Evidence')
    if (phase === 'creation') {
      await click(button('Check destination'))
      await settle(() => !!editor()?.textContent?.includes('Continue saving'))
    }
    await click(button('Continue saving'))
    await settle(() => saved.mock.calls.length === 1)
    expect(saved.mock.calls[0]![1]).toEqual(['original-note'])
    expect(ids, 'Resuming a partial save must not repeat creation').toHaveLength(1)
    expect((await f.owner.call('topic.knowledge.ls', { topicId: ids[0]! })).entries).toEqual([
      expect.objectContaining({ content: 'Evidence', sources: source.sources })])
    expect((await f.owner.call('topic.ls', {})).topics.filter(item => item.title === 'Collected findings')).toHaveLength(1)
    expect(api.sessions.stop).not.toHaveBeenCalled()
  })

  it.each(['confirmed', 'unknown'] as const)('observes a %s late receipt after exact Chat navigation during save', async outcome => {
    const f = await fixture(), gate = hold()
    const { focusLater } = await start(f)
    const workface = useAppStore.getState()
    const pending = new Set<Promise<unknown>>()
    vi.mocked(api.topics.call).mockImplementation((async (method, params) => {
      if (method !== 'topic.knowledge.write') return f.owner.call(method, params)
      const original = f.owner.call(method, params)
      pending.add(original)
      const result = await original
      await gate.wait
      if (outcome === 'unknown') throw new Error('Transport lost the original save receipt')
      return result
    }) as typeof api.topics.call)
    try {
      await click(button('Save knowledge'))
      await settle(() => !!editor()?.querySelector('button[disabled]') && pending.size === 1)
      await act(async () => { await Promise.all(pending) })
      const [sent] = writes() as { topicId: string; entryId: string }[]
      const savedPath = join(f.first.directoryPath, 'knowledge', sent!.entryId + '.json')
      const bytes = await readFile(savedPath, 'utf8')
      await escape(editor()!)
      await scrim()
      expect(button('Cancel').disabled).toBe(true)
      await click(button('Cancel'))
      expect(field().value).toBe(draft.content)
      expect(document.body.textContent).not.toContain('Discard knowledge draft?')
      await selectTopic(f, 1)
      const closedDuringSave = !editor()
      await act(async () => focusLater.focus())
      expect(document.activeElement).toBe(focusLater)
      await act(async () => { gate.release(); await new Promise(resolve => setTimeout(resolve, 90)) })
      const focusAfterReceipt = document.activeElement === focusLater
      const selectedAfterReceipt = useAppStore.getState().workbenchSpaceSelection?.topicId
      await selectTopic(f, 0)
      if (outcome === 'unknown') await settle(() => alert()?.textContent?.includes('Save outcome is unknown') === true)
      const restored = Boolean(editor())
      const after = useAppStore.getState()
      expect(after.agentComposerDrafts).toBe(workface.agentComposerDrafts)
      expect(after.sessions).toBe(workface.sessions)
      expect(api.sessions.stop).not.toHaveBeenCalled()
      expect(writes()).toHaveLength(1)
      expect(await readFile(savedPath, 'utf8')).toBe(bytes)
      expect((await f.owner.call('topic.knowledge.ls', { topicId: f.second.topicId, limit: 10 })).entries).toEqual([])
      expect(closedDuringSave).toBe(true)
      expect(focusAfterReceipt).toBe(true)
      expect(selectedAfterReceipt).toBe(f.second.topicId)
      expect(restored).toBe(outcome === 'unknown')
      if (outcome === 'unknown') expect(field().value).toBe(draft.content)
    } finally { gate.release() }
  })

  it.each(['check', 'discard', 'edit'] as const)('uses %s on a committed create with a missing receipt without writing again', async action => {
    const f = await fixture(), { launcher } = await start(f)
    let attempt = 0
    vi.mocked(api.topics.call).mockImplementation((async (method, params) => {
      if (method !== 'topic.knowledge.write') return f.owner.call(method, params)
      attempt += 1
      const result = await f.owner.call(method, params)
      if (attempt === 1) throw new Error('Transport lost the original save receipt')
      return result
    }) as typeof api.topics.call)
    await click(button('Save knowledge'))
    await settle(() => alert()?.textContent?.includes('Save outcome is unknown') === true)
    const [sent] = writes() as { topicId: string; entryId: string }[]
    if (!sent) throw new Error('The original write must be observed before checking its receipt')
    const path = join(f.first.directoryPath, 'knowledge', sent.entryId + '.json')
    const bytes = await readFile(path, 'utf8')
    await act(async () => field().focus())
    await escape(field())
    await settle(() => document.body.textContent?.includes('Discard knowledge draft?') === true)
    expect(document.body.textContent).toContain('The earlier save may already have taken effect.')
    await click(button('Keep editing'))
    expect(field().value).toBe(draft.content)
    expect(editor()!.textContent).not.toContain('Save knowledge')
    const laterContent = 'Edited after the save response was lost'
    if (action === 'edit') await input(field(), laterContent)
    if (action !== 'discard') await click(button('Check saved entry'))
    else {
      await click(button('Cancel'))
      await click(button('Discard draft'))
    }
    await act(async () => { await Promise.allSettled([...pendingOwnerCalls]) })
    expect(writes(), 'Check must only read the original entry').toHaveLength(1)
    const reads = vi.mocked(api.topics.call).mock.calls.filter(([method]) => method === 'topic.knowledge.read')
    expect(reads).toEqual(action === 'discard' ? [] : [['topic.knowledge.read', {
      topicId: sent.topicId, entryId: sent.entryId, expectedResource: knowledgeResource(f.workspace, f.first)
    }]])
    if (action !== 'discard') {
      await settle(() => editor()?.textContent?.includes('The original save is still unconfirmed.') === true)
      expect(field().value).toBe(action === 'edit' ? laterContent : draft.content)
      await click(button('Use saved entry'))
    }
    if (action === 'edit') {
      await settle(() => editor()?.textContent?.includes('Your newer edits are still here.') === true)
      expect(field().value).toBe(laterContent)
      expect(await readFile(path, 'utf8')).toBe(bytes)
      const { entry: originalSave } = await f.owner.call('topic.knowledge.read', { topicId: sent.topicId, entryId: sent.entryId })
      await click(button('Save knowledge'))
      await settle(() => !editor())
      expect(writes()[1]).toEqual(expect.objectContaining({ topicId: sent.topicId, entryId: sent.entryId,
        expectedRevision: originalSave!.revision, content: laterContent }))
      const { entry: updated } = await f.owner.call('topic.knowledge.read', { topicId: sent.topicId, entryId: sent.entryId })
      expect(updated?.content).toBe(laterContent)
    } else {
      await settle(() => !editor())
      expect(await readFile(path, 'utf8')).toBe(bytes)
    }
  })

  it('allows a new explicit save only after checking that an unknown create is still absent', async () => {
    const f = await fixture()
    await start(f)
    let writeCount = 0
    vi.mocked(api.topics.call).mockImplementation((async (method, params) => {
      if (method === 'topic.knowledge.write' && ++writeCount === 1) throw new Error('The save response is unknown')
      return f.owner.call(method, params)
    }) as typeof api.topics.call)
    await click(button('Save knowledge'))
    await settle(() => alert()?.textContent?.includes('Save outcome is unknown') === true)
    await click(button('Check saved entry'))
    await settle(() => editor()?.textContent?.includes('The original entry still shows the previous revision') === true)
    expect(writes()).toHaveLength(1)
    expect(field().value).toBe(draft.content)
    await click(button('Save knowledge'))
    await settle(() => !editor())
    expect(writes()).toHaveLength(2)
    expect(writes()[0]).toEqual(writes()[1])
    expect((await f.owner.call('topic.knowledge.ls', { topicId: f.first.topicId, limit: 10 })).entries).toHaveLength(1)
  })

  it('observes a pre-commit refusal after the real Quick Switch changes the Topic', async () => {
    const f = await fixture(), gate = hold()
    await start(f)
    vi.mocked(api.topics.call).mockImplementation((async (method, params) => {
      if (method !== 'topic.knowledge.write') return f.owner.call(method, params)
      await gate.wait
      throw new AgentMuxError('The original transport refused before execution', 'TOPIC_WORKSPACE_UNAVAILABLE')
    }) as typeof api.topics.call)
    try {
      await click(button('Save knowledge'))
      await settle(() => writes().length === 1 && button('Cancel').disabled)
      await quickSwitch(f, 1)
      expect(editor()).toBeNull()
      await act(async () => { gate.release(); await new Promise(resolve => setTimeout(resolve, 80)) })
      await selectTopic(f, 0)
      await settle(() => alert()?.textContent?.includes('refused before execution') === true)
      const stored = await f.owner.call('topic.knowledge.ls', { topicId: f.first.topicId, limit: 10 })
      expect(stored.entries).toEqual([])
      expect(field().value).toBe(draft.content)
      expect(button('Save knowledge').disabled).toBe(false)
      expect(editor()!.textContent).not.toContain('Check saved entry')
    } finally { gate.release() }
  })

  it('restores the original dirty draft after a Category scope switch', async () => {
    const f = await fixture()
    await start(f)
    const category = host.querySelector<HTMLElement>('[data-space-nav="topic-category:' + f.category.categoryId + '"]')!
    expect(category).not.toBeNull()
    await click(category)
    await settle(() => useAppStore.getState().workbenchSpaceSelection?.spaceId === f.category.spaceId)
    expect(host.querySelector('[aria-label="Search project knowledge"]')).not.toBeNull()
    expect(editor()).toBeNull()
    await selectTopic(f, 0)
    expect(editor()?.querySelector('textarea')?.value ?? '').toBe(draft.content)
    expect(writes()).toEqual([])
  })

  it('observes the true Host scope rejection when the original Workspace ID claims another Host', async () => {
    const f = await fixture()
    await start(f)
    const path = join(f.workspace.path, '..', 'private-content-config.json')
    const replacement = { ...f.workspace, hostId: 'other-host-in-isolated-fixture' }
    await writeFile(path, JSON.stringify({ workspaces: [replacement] }))
    const hostPorts = createHostContent({ configurationPath: path, spatial: f.state })
    vi.mocked(api.topics.call).mockImplementation(async (method, params) => {
      const receipt = await ipcResult(() => hostPorts.topics!.call(method, params))
      return unwrapIpcResult(structuredClone(receipt))
    })
    await click(button('Save knowledge'))
    await settle(() => !!alert()?.textContent?.includes('Use the original local Topics content workspace'))
    expect(field().value).toBe(draft.content)
    expect(editor()?.textContent).not.toContain('Check saved entry')
    expect(writes()).toHaveLength(1)
    expect((await f.owner.call('topic.knowledge.ls', { topicId: f.first.topicId, limit: 10 })).entries).toEqual([])
    await writeFile(path, JSON.stringify({ workspaces: [f.workspace] }))
    const beforeRetry = vi.mocked(api.topics.call).mock.calls.length
    await click(button('Save knowledge'))
    await awaitTopicRequest('topic.knowledge.write', beforeRetry)
    await settle(() => !editor())
    expect(writes()).toHaveLength(2)
    expect(writes()[0]).toEqual(writes()[1])
    expect((await f.owner.call('topic.knowledge.ls', { topicId: f.first.topicId, limit: 10 })).entries)
      .toEqual([expect.objectContaining({ title: draft.title, content: draft.content })])
  })

  it.each(['read', 'write'] as const)('refuses a bound %s after rebinding the same IDs to a second physical root', async action => {
    const f = await fixture()
    await start(f)
    const configurationPath = join(f.workspace.path, '..', 'rebound-knowledge.json')
    const configure = (workspace: WorkspaceRecord) => writeFile(configurationPath, JSON.stringify({ workspaces: [workspace] }))
    await configure(f.workspace)
    const owner = createHostContent({ configurationPath, spatial: f.state }).topics!
    const original = (await owner.call('topic.inspect', { topicId: f.first.topicId })).topic!
    const expectedResource = knowledgeResource(f.workspace, original)
    const errors: string[] = []
    let loseInitialWrite = action === 'read'
    vi.mocked(api.topics.call).mockImplementation(async (method, params) => {
      if (method === 'topic.knowledge.write' && loseInitialWrite) {
        loseInitialWrite = false
        throw new Error('Transport ended without any outcome')
      }
      const receipt = await ipcResult(() => owner.call(method, params))
      try { return unwrapIpcResult(structuredClone(receipt)) }
      catch (cause) { errors.push((cause as { code: string }).code); throw cause }
    })
    if (action === 'read') {
      await click(button('Save knowledge'))
      await settle(() => alert()?.textContent?.includes('Save outcome is unknown') === true)
    }
    const other = { ...f.workspace, path: join(f.workspace.path, '..', 'other-original', 'scratch') }
    await mkdir(other.path, { recursive: true })
    other.path = await realpath(other.path)
    await configure(other)
    const rebound = (await owner.call('topic.create', { topicId: original.topicId, title: 'Other physical Topic' })).topic
    expect(rebound.topicId).toBe(original.topicId)
    expect(rebound.zoneId).not.toBe(original.zoneId)
    expect(rebound.directoryPath).not.toBe(original.directoryPath)
    // Place identical saved text at B only for the ambiguous read scenario.
    const priorWrite = writes()[0] as TopicKnowledgeWrite | undefined
    const otherDirectory = join(rebound.directoryPath, 'knowledge')
    const otherPath = priorWrite && join(otherDirectory, priorWrite.entryId + '.json')
    let originalBytes: string | undefined
    if (priorWrite && otherPath) {
      const { expectedResource: _bound, ...unbound } = priorWrite
      await owner.call('topic.knowledge.write', unbound)
      originalBytes = await readFile(otherPath, 'utf8')
    }
    expect(useAppStore.getState().config?.workspaces[0]?.path).toBe(f.workspace.path)
    await click(button(action === 'read' ? 'Check saved entry' : 'Save knowledge'))
    await settle(() => !editor() || !!alert())
    if (otherPath) expect(await readFile(otherPath, 'utf8')).toBe(originalBytes)
    else await expect(access(otherDirectory), 'The replacement root must not receive even a new knowledge directory').rejects.toMatchObject({ code: 'ENOENT' })
    expect(Boolean(editor()), 'A different physical root must not confirm the original draft').toBe(true)
    expect(field().value).toBe(draft.content)
    expect(errors).toEqual(['TOPIC_KNOWLEDGE_RESOURCE_UNCONFIRMED'])
    expect(writes()).toHaveLength(1)
    await configure(f.workspace)
    const sent = writes()[0] as TopicKnowledgeWrite
    expect(sent.expectedResource).toEqual(expectedResource)
    const exact = { topicId: sent.topicId, entryId: sent.entryId, expectedResource }
    expect(await owner.call('topic.knowledge.read', exact)).toEqual({ entry: null, resource: expectedResource })
    if (action === 'read') {
      await click(button('Check saved entry'))
      await settle(() => editor()?.textContent?.includes('The original entry still shows the previous revision') === true)
      expect(writes()).toHaveLength(1)
    }
    await click(button('Save knowledge'))
    await settle(() => !editor())
    expect(writes()).toHaveLength(2)
    expect(writes()[1]).toEqual(sent)
    const saved = await owner.call('topic.knowledge.read', exact)
    expect(saved.resource).toEqual(expectedResource)
    expect(saved.entry?.content).toBe(draft.content)
    expect(await readFile(join(original.directoryPath, 'knowledge', sent.entryId + '.json'), 'utf8')).not.toContain('expectedResource')
  })

  it('checks the original Zone and physical directory even when the Workspace root still matches', async () => {
    const f = await fixture()
    const original = knowledgeResource(f.workspace, f.first)
    for (const expectedResource of [{ ...original, zoneId: f.second.zoneId }, { ...original, zonePath: f.second.directoryPath }]) {
      const location = { topicId: f.first.topicId, entryId: mintObjectId(), expectedResource }
      await expect(f.owner.call('topic.knowledge.read', location)).rejects.toMatchObject({ code: 'TOPIC_KNOWLEDGE_RESOURCE_UNCONFIRMED' })
      await expect(f.owner.call('topic.knowledge.write', {
        ...location, expectedRevision: null, title: 'Wrong location', content: '', form: 'derived', certainty: 'proposal', sources: []
      })).rejects.toMatchObject({ code: 'TOPIC_KNOWLEDGE_RESOURCE_UNCONFIRMED' })
    }
    await expect(access(join(f.first.directoryPath, 'knowledge'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(join(f.second.directoryPath, 'knowledge'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('allows a corrected draft after a public validation refusal before any write', async () => {
    const f = await fixture()
    await start(f)
    const configurationPath = join(f.workspace.path, '..', 'invalid-knowledge-input.json')
    await writeFile(configurationPath, JSON.stringify({ workspaces: [f.workspace] }))
    const owner = createHostContent({ configurationPath, spatial: f.state }).topics!
    const errors: string[] = []
    vi.mocked(api.topics.call).mockImplementation(async (method, params) => {
      const receipt = await ipcResult(() => owner.call(method, params))
      try { return unwrapIpcResult(structuredClone(receipt)) }
      catch (cause) { errors.push((cause as { code: string }).code); throw cause }
    })
    const scope = editor()!.querySelectorAll<HTMLInputElement>('input')[1]!
    await input(scope, 'x'.repeat(4097))
    await click(button('Save knowledge'))
    await settle(() => !!alert())
    expect(errors).toEqual(['INVALID_CONTROL_REQUEST'])
    expect(alert()?.textContent).toContain('Applies to must be text of at most 4096 characters')
    await expect(access(join(f.first.directoryPath, 'knowledge'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(field().value).toBe(draft.content)
    await input(scope, 'Corrected scope')
    const save = [...editor()!.querySelectorAll('button')].find(item => item.textContent === 'Save knowledge')
    expect(save?.disabled === false, 'A proven before-write validation failure must allow a corrected explicit submission').toBe(true)
    await click(save!)
    await settle(() => !editor())
    expect(writes()).toHaveLength(2)
    expect(vi.mocked(api.topics.call).mock.calls.filter(([method]) => method === 'topic.knowledge.read')).toEqual([])
    const entries = (await owner.call('topic.knowledge.ls', { topicId: f.first.topicId, limit: 10 })).entries
    expect(entries).toEqual([expect.objectContaining({ content: draft.content, scope: 'Corrected scope' })])
  })

  it('keeps the more recent edit of the same entry when the earlier check returns late', async () => {
    const f = await fixture(), reread = hold()
    await start(f)
    let initialWrite = true
    let rereadTaken: TopicKnowledge | null = null
    vi.mocked(api.topics.call).mockImplementation((async (method, params) => {
      const result = await f.owner.call(method, params)
      if (method === 'topic.knowledge.write' && initialWrite) {
        initialWrite = false
        throw new Error('Lost original write receipt')
      }
      if (method === 'topic.knowledge.read' && !rereadTaken) {
        rereadTaken = (result as { entry: TopicKnowledge }).entry
        await reread.wait
      }
      return result
    }) as typeof api.topics.call)
    try {
      await click(button('Save knowledge'))
      await settle(() => alert()?.textContent?.includes('Save outcome is unknown') === true)
      const sent = writes()[0] as TopicKnowledgeWrite
      await click(button('Check saved entry'))
      await settle(() => rereadTaken !== null)
      await quickSwitch(f, 1)
      expect(editor()).toBeNull()
      const category = host.querySelector<HTMLElement>('[data-space-nav="topic-category:' + f.category.categoryId + '"]')!
      await click(category)
      await settle(() => useAppStore.getState().workbenchSpaceSelection?.spaceId === f.category.spaceId)
      const overview = document.querySelector<HTMLElement>('[aria-label="All Topics overview"]')!
      expect(overview).not.toBeNull()
      await click(overview)
      await settle(() => useAppStore.getState().workbenchSpaceSelection?.spaceId === directoryIdentity(f.workspace.hostId, f.workspace.path))
      await click(button('Show Knowledge'))
      const query = host.querySelector<HTMLInputElement>('input[aria-label="Search all Topics"]')!
      await input(query, draft.title)
      const beforeSearch = vi.mocked(api.topics.call).mock.calls.length
      await act(async () => query.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
      await awaitTopicRequest('topic.knowledge.search', beforeSearch)
      await settle(() => host.querySelector('.topic-knowledge-row') !== null)
      const row = [...host.querySelectorAll<HTMLButtonElement>('.topic-knowledge-row')].find(node => node.textContent?.includes(draft.title))!
      await click(row)
      await click(button('Edit knowledge'))
      const later = 'Newer text entered in the All Topics editor for the same actual entry'
      await input(field(), later)
      await act(async () => field().focus())
      const laterFocus = document.activeElement
      await act(async () => { reread.release(); await new Promise(resolve => setTimeout(resolve, 120)) })
      const survivingText = field().value
      const focusKept = document.activeElement === laterFocus
      expect(writes()).toHaveLength(1)
      expect(survivingText).toBe(later)
      expect(focusKept).toBe(true)
      await click(button('Save knowledge'))
      await settle(() => !editor())
      const { entry } = await f.owner.call('topic.knowledge.read', { topicId: sent.topicId, entryId: sent.entryId })
      const reads = vi.mocked(api.topics.call).mock.calls.filter(([method]) => method === 'topic.knowledge.read')
      expect(writes()).toHaveLength(2)
      expect(writes()[1]).toMatchObject({ topicId: sent.topicId, entryId: sent.entryId, expectedRevision: rereadTaken!.revision })
      expect(reads).toEqual([['topic.knowledge.read', { topicId: sent.topicId, entryId: sent.entryId,
        expectedResource: knowledgeResource(f.workspace, f.first) }]])
      expect(entry?.content).toBe(later)
    } finally { reread.release() }
  })

  it('does not attest a dropped submission using identical content from another writer', async () => {
    const f = await fixture()
    await start(f)
    const configurationPath = join(f.workspace.path, '..', 'independent-writer-config.json')
    await writeFile(configurationPath, JSON.stringify({ workspaces: [f.workspace] }))
    const owner = createHostContent({ configurationPath, spatial: f.state }).topics!
    const publicCalls: Array<{ method: string; params: unknown; enteredHost: boolean }> = []
    vi.mocked(api.topics.call).mockImplementation(async (method, params) => {
      const enteredHost = method !== 'topic.knowledge.write'
      publicCalls.push({ method, params, enteredHost })
      if (!enteredHost) throw new Error('The isolated transport ended before this submission reached the Host')
      return unwrapIpcResult(structuredClone(await ipcResult(() => owner.call(method, params))))
    })
    await click(button('Save knowledge'))
    await settle(() => alert()?.textContent?.includes('Save outcome is unknown') === true)
    const sent = writes()[0] as TopicKnowledgeWrite
    const exact = { topicId: sent.topicId, entryId: sent.entryId, expectedResource: sent.expectedResource! }
    expect(await owner.call('topic.knowledge.read', exact)).toEqual({ entry: null, resource: exact.expectedResource })
    expect(sent.expectedRevision).toBeNull()
    const authoredElsewhere = await owner.call('topic.knowledge.write', structuredClone(sent))
    const record = authoredElsewhere.entry
    const bytesPath = join(exact.expectedResource.zonePath,'knowledge',sent.entryId+'.json')
    const bytes = await readFile(bytesPath,'utf8')
    expect(record.content).toBe(sent.content)
    expect(record.revision).not.toBe(sent.expectedRevision)
    expect(authoredElsewhere.resource).toEqual(exact.expectedResource)
    await click(button('Check saved entry'))
    await settle(() => !editor() || !/Checking…/.test(editor()!.textContent ?? ''))
    const dialogClosed = !editor()
    const bytesUnchangedByCheck = bytes === await readFile(bytesPath, 'utf8')
    expect(publicCalls.filter(p => p.method==='topic.knowledge.write').map(p=>p.enteredHost)).toEqual([false])
    expect(publicCalls.filter(p => p.method==='topic.knowledge.read')).toEqual([{ method:'topic.knowledge.read', params:exact, enteredHost:true }])
    expect(bytesUnchangedByCheck).toBe(true)
    expect(dialogClosed,'Matching resource content from a separate real write cannot attest the dropped original submission').toBe(false)
    expect(editor()?.textContent).toContain('The original save is still unconfirmed.')
    expect(field().value).toBe(draft.content)
    await click(button('Use saved entry'))
    await settle(() => !editor())
    expect(publicCalls.filter(call => call.method === 'topic.knowledge.write')).toHaveLength(1)
  })

  it('does not edit a retained old result using a newly rebound physical Topic', async () => {
    const f = await fixture(), held = hold()
    const configurationPath = join(f.workspace.path, '..', 'independent-old-result-config.json')
    const configure = (workspace: WorkspaceRecord) => writeFile(configurationPath, JSON.stringify({ workspaces: [workspace] }))
    await configure(f.workspace)
    const owner = createHostContent({ configurationPath, spatial: f.state }).topics!
    const a = (await owner.call('topic.inspect', { topicId:f.first.topicId })).topic!
    const seed = {topicId:a.topicId, entryId:mintObjectId(), title:'Original A retained result', content:'Original A content with the same on-disk revision on B',
      expectedRevision:null, form:'derived', certainty:'fact', sources:[]} as const
    const original = (await owner.call('topic.knowledge.write', {...seed,sources:[]})).entry
    const aFile = join(a.directoryPath,'knowledge',seed.entryId+'.json')
    const originalBytes = await readFile(aFile,'utf8')
    const alternate = {...f.workspace, path:join(f.workspace.path, '..', 'later-root', 'scratch')}
    await mkdir(alternate.path,{recursive:true})
    alternate.path = await realpath(alternate.path)
    await configure(alternate)
    const b = (await owner.call('topic.create', {topicId:a.topicId,title:'Replacement B with same Topic ID'})).topic
    const bDirectory = join(b.directoryPath,'knowledge'), bFile = join(bDirectory,seed.entryId+'.json')
    await mkdir(bDirectory,{recursive:true}); await writeFile(bFile,originalBytes)
    const other = (await owner.call('topic.knowledge.read',{topicId:b.topicId,entryId:seed.entryId})).entry!
    expect(a.topicId).toBe(b.topicId)
    expect(a.zoneId).not.toBe(b.zoneId)
    expect(a.directoryPath).not.toBe(b.directoryPath)
    expect(other.revision).toBe(original.revision)
    const scratch = new ScratchTopics()
    const bTopics = await scratch.list(alternate)
    const bSpatial = (await f.state.read())!
    await configure(f.workspace)
    let onB = false, pendingB = false
    vi.mocked(api.scratch.listTopics).mockImplementation(() => scratch.list(onB ? alternate : f.workspace))
    vi.mocked(api.scratch.readTopic).mockImplementation((_workspace, id) => scratch.read(onB ? alternate : f.workspace, id))
    const writesToHost: unknown[] = []
    vi.mocked(api.topics.call).mockImplementation(async (method,params) => {
      if (onB && method==='topic.knowledge.ls') { pendingB=true; await held.wait }
      if (method==='topic.knowledge.write') writesToHost.push(params)
      return unwrapIpcResult(structuredClone(await ipcResult(()=>owner.call(method,params))))
    })
    useAppStore.setState({explorerCollapsed:{[f.workspace.id]:true}})
    await mount(createElement(Shell0845,{workspace:f.workspace}))
    await click(button('Show Knowledge'))
    const findRow = () => [...host.querySelectorAll<HTMLButtonElement>('.topic-knowledge-row')].find(row=>row.textContent?.includes(seed.title))
    await settle(()=>Boolean(findRow()))
    try {
      onB=true
      await configure(alternate)
      await act(async () => {
        const store=useAppStore.getState()
        useAppStore.setState({config:{...store.config!,workspaces:[alternate]},spaceZoneBindings:desktopBindingsFromSpatial(bSpatial.graph),
          scratchTopicSnapshots:{[alternate.id]:{scope:scratchTopicsScope(alternate),revision:1,reading:false,error:null,topics:bTopics}},
          workbenchSpaceSelection:{...store.workbenchSpaceSelection!,zoneId:b.zoneId}})
        root!.render(createElement(Shell0845,{workspace:alternate}))
      })
      await settle(()=>pendingB && host.textContent!.includes('Last confirmed:') && Boolean(findRow()))
      await click(findRow()!)
      await click(button('Edit knowledge'))
      await settle(() => Boolean(editor()))
      expect(field().value).toBe(seed.content)
      if (editor()) {
        await input(field(),'User edited the still-marked last confirmed row from A')
        const save=[...editor()!.querySelectorAll('button')].find(node=>node.textContent==='Save knowledge')
        if (save && !save.disabled) { await click(save); await settle(()=>!editor()||!!alert()) }
      }
      const afterB = await readFile(bFile,'utf8')
      const afterA = await readFile(aFile,'utf8')
      expect(afterA).toBe(originalBytes)
      expect(afterB,'Editing the last confirmed A row must not write replacement B before B listing returns').toBe(originalBytes)
      expect(writesToHost).toEqual([expect.objectContaining({ expectedResource: knowledgeResource(f.workspace, a) })])
      expect(field().value).toBe('User edited the still-marked last confirmed row from A')
      await click(button('Cancel'))
      await click(button('Discard draft'))
      await settle(() => !editor())
      held.release()
      const listingB = await owner.call('topic.knowledge.ls', { topicId: b.topicId, includeEntryResources: true })
      expect(listingB.entryResources, JSON.stringify(listingB)).toContainEqual({ topicId: b.topicId, resource: knowledgeResource(alternate, b) })
      const category = host.querySelector<HTMLElement>('[data-space-nav="topic-category:' + f.category.categoryId + '"]')!
      await click(category)
      const overview = document.querySelector<HTMLElement>('[aria-label="All Topics overview"]')!
      expect(overview).not.toBeNull()
      await click(overview)
      await settle(() => useAppStore.getState().workbenchSpaceSelection?.spaceId === directoryIdentity(alternate.hostId, alternate.path))
      await click(button('Show Knowledge'))
      const allTopics = () => host.querySelector<HTMLInputElement>('input[aria-label="Search all Topics"]')
      await settle(() => Boolean(allTopics()))
      await input(allTopics()!, seed.title)
      await act(async () => allTopics()!.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
      await settle(() => Boolean(findRow()), 300)
      await click(findRow()!)
      await click(button('Edit knowledge'))
      await input(field(), 'User selected and changed B after its original listing returned')
      await click(button('Save knowledge'))
      await settle(() => !editor())
      expect(writesToHost).toHaveLength(2)
      expect(writesToHost[1]).toMatchObject({ expectedResource: knowledgeResource(alternate, b) })
      expect(await readFile(aFile, 'utf8')).toBe(originalBytes)
      expect(JSON.parse(await readFile(bFile, 'utf8')).content).toBe('User selected and changed B after its original listing returned')
    } finally { held.release() }
  })

  it('never writes an alternate same-ID directory after the original file owner is held', async () => {
    const f = await fixture(), gate = hold(), enteredFiles = hold()
    const configurationPath = join(f.workspace.path, '..', 'workspace-files-race.json')
    await writeFile(configurationPath, JSON.stringify({ workspaces: [f.workspace] }))
    const files = new OrdinaryWorkspaceFiles({ helperPath: join(import.meta.dirname, '../resources/bin/agentmux-workspace-move') })
    const owner = createHostContent({ configurationPath, spatial: f.state, files }).topics!
    const actualWrite = files.write.bind(files)
    const fileCalls: { scope: string; path: string }[] = []
    vi.spyOn(files, 'write').mockImplementation(async (workspace, input, context) => {
      fileCalls.push({ scope: workspace.path, path: input.path })
      enteredFiles.release()
      await gate.wait
      return actualWrite(workspace, input, context)
    })
    const exact = { topicId: f.first.topicId, entryId: mintObjectId(), expectedResource: knowledgeResource(f.workspace, f.first) }
    const input = { ...exact, expectedRevision: null, title: 'Original draft', content: 'Original content',
      form: 'derived' as const, certainty: 'fact' as const, sources: [] }
    const pending = owner.call('topic.knowledge.write', input).catch(error => error)
    const original = f.first.directoryPath, moved = join(f.workspace.path, '..', 'held-original-topic')
    const alternate = join(f.workspace.path, basename(original))
    try {
      await enteredFiles.wait
      await rename(original, moved)
      await mkdir(join(alternate, 'knowledge'), { recursive: true })
      await writeFile(join(alternate, 'topic.md'), '# Later topic in same Scratch root\n')
      gate.release()
      await pending
      expect(await access(join(alternate, 'knowledge', exact.entryId + '.json')).then(() => true, () => false),
        'The alternate physical directory received the original knowledge write').toBe(false)
      expect(fileCalls).toEqual([{ scope: join(original, 'knowledge'), path: exact.entryId + '.json' }])
      await rename(alternate, join(f.workspace.path, '..', 'held-alternate-topic'))
      await rename(moved, original)
      expect(await owner.call('topic.knowledge.read', exact)).toEqual({ entry: null, resource: exact.expectedResource })
      const saved = await owner.call('topic.knowledge.write', input)
      expect(saved.entry.content).toBe(input.content)
    } finally { gate.release(); await pending }
  })

  it('does not return an empty read receipt if the original Topic disappears during verification', async () => {
    const f = await fixture(), checked = hold(), gate = hold()
    const inspectOriginal = TopicSpatialOwner.prototype.inspect
    vi.spyOn(TopicSpatialOwner.prototype, 'inspect').mockImplementationOnce(async function (this: TopicSpatialOwner, topic) {
      const observation = await inspectOriginal.call(this, topic)
      checked.release()
      await gate.wait
      return observation
    })
    const expectedResource = knowledgeResource(f.workspace, f.first)
    const read = { topicId: f.first.topicId, entryId: mintObjectId(), expectedResource }
    const result = f.owner.call('topic.knowledge.read', read).then(value => ({ value }), error => ({ error }))
    const original = f.first.directoryPath
    const moved = join(f.workspace.path, '..', 'missing-original-topic')
    try {
      await checked.wait
      await rename(original, moved)
      gate.release()
      expect(await result, 'A vanished bound Topic must never confirm an empty original entry').toMatchObject({ error: { code: 'TOPIC_KNOWLEDGE_RESOURCE_UNCONFIRMED' } })
      await rename(moved, original)
      expect(await f.owner.call('topic.knowledge.read', read)).toEqual({ entry: null, resource: expectedResource })
    } finally { gate.release(); await result }
  })

  it('rejects a contradictory directory on the same original Core Zone', async () => {
    const f = await fixture(), state = (await f.state.read())!
    await f.state.commit({ expectedRevision: state.revision, graph: { ...state.graph, zones: state.graph.zones.map(zone =>
      zone.zoneId === f.first.zoneId ? { ...zone, directoryPath: f.second.directoryPath } : zone) } })
    const read = { topicId: f.first.topicId, entryId: mintObjectId(), expectedResource: knowledgeResource(f.workspace, f.first) }
    await expect(f.owner.call('topic.knowledge.read', read)).rejects.toMatchObject({ code: 'TOPIC_KNOWLEDGE_RESOURCE_UNCONFIRMED' })
    await expect(f.owner.call('topic.knowledge.write', { ...read, title: 'Unconfirmed resource', content: '',
      expectedRevision: null, form: 'derived', certainty: 'fact', sources: [] })).rejects.toMatchObject({ code: 'TOPIC_KNOWLEDGE_RESOURCE_UNCONFIRMED' })
    await expect(access(join(f.first.directoryPath, 'knowledge'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(join(f.second.directoryPath, 'knowledge'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

})
