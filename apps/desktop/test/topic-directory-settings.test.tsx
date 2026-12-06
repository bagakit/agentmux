// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { TopicFilesTool } from '../src/renderer/src/components/TopicFilesTool'
import { ProjectHomeSurface } from '../src/renderer/src/components/ProjectHomeSurface'
import * as floating from '../src/renderer/src/lib/pmo-teams-topic-floating'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM } from './helpers/composer-dom-fixture'
import { configOwnerFixture } from './helpers/config-owner-fixture'
import { installFileTreeGeometry } from './helpers/file-tree-geometry'
import { qualityTopics, seedTopicNavigation, topicCategory, topicWorkspace } from './fixtures/topics-navigation-quality'
import { originalTopicAddress } from '../src/shared/space-addresses'
import { mkdir, rename, rm } from 'node:fs/promises'

const dom = composerDOM()
beforeEach(() => {
  installFileTreeGeometry()
  seedTopicNavigation()
  vi.spyOn(api.scratch, 'listTopics').mockResolvedValue(qualityTopics)
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.files, 'readDirectory').mockResolvedValue([])
  vi.spyOn(api.topics, 'call').mockImplementation(async (method, params) => {
    if (method === 'topic.inspect') {
      const topic = qualityTopics.find(topic => 'topicId' in params && topic.id === params.topicId)!
      return { topic: { topicId: topic.id, hostId: topicWorkspace.hostId, zoneId: originalTopicAddress(topicWorkspace, topic, {})!.zoneId,
        directoryPath: topic.physicalDirectoryPath!, title: topic.title, summary: topic.summary, categorySpaceIds: [], chatIds: [], spatialRevision: 0, contentKind: 'topic' }, unavailable: [] } as never
    }
    if (method === 'topic.knowledge.ls') return { entries: [], documents: [], unavailable: [] } as never
    if (method === 'topic.knowledge.search') return { entries: [], documents: [], unavailable: [], observation: { unavailable: [] }, entryResources: [] } as never
    throw new Error(`Unexpected Topic operation: ${method}`)
  })
})
const directory = (visible = true) => <TopicFilesTool workspace={topicWorkspace} isScratch visible={visible} actions={null} />
const chosen = (name: string) => dom.container.querySelector(`[aria-label="Show ${name}"]`)?.getAttribute('aria-selected')
const input = () => dom.container.querySelector<HTMLInputElement>('.topic-knowledge-search input')!
async function text(node: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('the real file-tool consumer seeds only new panels and preserves the current view, query, selection and workface', async () => {
  const before = useAppStore.getState()
  await dom.render(directory())
  const original = dom.container.querySelector('.topic-navigation-panel')!
  expect(chosen('Topics')).toBe('true')
  expect(dom.container.querySelector('.topic-knowledge-panel')).toBeNull()
  expect(api.topics.call).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, topicDirectoryInitialView: 'knowledge' } })))
  expect(dom.container.querySelector('.topic-navigation-panel')).toBe(original)
  expect(chosen('Topics')).toBe('true')
  expect(dom.container.querySelector('.topic-knowledge-panel')).toBeNull()
  await dom.render(null)
  await dom.render(directory())
  expect(chosen('Knowledge')).toBe('true')
  expect(input()).not.toBeNull()
  expect(api.topics.call).toHaveBeenCalledWith('topic.inspect', { topicId: qualityTopics[0]!.id })
  expect(api.topics.call).toHaveBeenCalledWith('topic.knowledge.ls',
    expect.objectContaining({ topicId: qualityTopics[0]!.id, limit: 100, includeEntryResources: true }))
  const search = input(), panel = dom.container.querySelector<HTMLElement>('.topic-knowledge-panel')!
  await text(search, 'Original query')
  panel.scrollTop = 73
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, topicDirectoryInitialView: 'topics' } })))
  expect(chosen('Knowledge')).toBe('true')
  expect(input()).toBe(search)
  expect(search.value).toBe('Original query')
  expect(panel.scrollTop).toBe(73)
  await dom.click('[aria-label="Show Topics"]')
  const calls = vi.mocked(api.topics.call).mock.calls.length
  await dom.render(directory(false))
  expect(vi.mocked(api.topics.call).mock.calls).toHaveLength(calls)
  expect(useAppStore.getState().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
})

it('category overview with no Topic target hides Files and keeps the explicit collapse preference', async () => {
  const before = useAppStore.getState()
  useAppStore.setState({
    workbenchSpaceSelection: { ...before.workbenchSpaceSelection!, zoneId: null, topicId: null, tabId: null, groupId: null, regionId: null },
    explorerCollapsed: { [topicWorkspace.id]: true }
  })
  const read = vi.mocked(api.files.readDirectory)
  read.mockClear()
  await dom.render(directory())
  const frame = dom.container.querySelector('.workspace-tool-explorer')!
  expect(frame.classList.contains('workspace-tool-explorer--content-only')).toBe(true)
  expect(dom.container.querySelector('[aria-label="Collect sources in a knowledge topic"]')).toBeNull()
  expect(read).not.toHaveBeenCalled()
  expect(useAppStore.getState().explorerCollapsed[topicWorkspace.id]).toBe(true)
})

it('a confirmed Topic reveal reads its physical directory through the real Files consumer', async () => {
  const read = vi.mocked(api.files.readDirectory)
  read.mockResolvedValue([{ name: 'topic.md', path: `${qualityTopics[0]!.directoryPath}/topic.md`, isDirectory: false, isSymlink: false }])
  await dom.render(directory())
  const row = dom.container.querySelector<HTMLElement>(`[data-topic-id="${qualityTopics[0]!.id}"]`)
  expect(row).not.toBeNull()
  await act(async () => row!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 })))
  const reveal = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Reveal in Files'))
  expect(reveal).toBeDefined()
  await act(async () => reveal!.click())
  await vi.waitFor(() => expect(read).toHaveBeenCalled())
  expect(dom.container.querySelector('.workspace-tool-explorer--content-only')).toBeNull()
})

it('an unconfirmed Topic keeps the Files surface recoverable without reading or enabling file actions', async () => {
  const selected = qualityTopics[0]!
  useAppStore.setState({
    scratchTopicSnapshots: { [topicWorkspace.id]: { ...useAppStore.getState().scratchTopicSnapshots[topicWorkspace.id]!, topics: [{ ...selected, readError: 'directory unavailable' }, ...qualityTopics.slice(1)] } }
  })
  const read = vi.mocked(api.files.readDirectory)
  read.mockClear()
  await dom.render(directory())
  const row = dom.container.querySelector<HTMLElement>(`[data-topic-id="${selected.id}"]`)
  expect(row).not.toBeNull()
  await act(async () => row!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 })))
  const reveal = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Reveal in Files'))
  expect(reveal).toBeDefined()
  await act(async () => reveal!.click())
  expect(read).not.toHaveBeenCalled()
  expect(useAppStore.getState().error).toContain('original directory read is not confirmed')
  expect(dom.container.querySelector('.original-folder-tree')).toBeNull()
})

it('an unknown selected Topic never discovers the Scratch Files source', async () => {
  const selection = { ...useAppStore.getState().workbenchSpaceSelection!, topicId: 'view:missing' }
  const resolveFilesSource = vi.fn(async () => ({ status: 'unconfirmed' as const, issue: { code: 'SPACE_DIRECTORY_CHANGED', message: 'unconfirmed registration' } }))
  useAppStore.setState({ workbenchSpaceSelection: selection, explorerCollapsed: { [topicWorkspace.id]: false }, resolveFilesSource })
  await dom.render(directory())
  const body = dom.container.querySelector('.workspace-topic-files')?.textContent ?? ''
  expect(resolveFilesSource).not.toHaveBeenCalled()
  expect(api.files.readDirectory).not.toHaveBeenCalled()
  expect(body).not.toContain('Folder identity changed')
})

it('Project Home opens scoped Knowledge without replacing the project owner or query', async () => {
  const selection = { ...useAppStore.getState().workbenchSpaceSelection!, spaceId: topicCategory.spaceId, zoneId: null,
    topicId: null, tabId: null, groupId: null, regionId: null }
  useAppStore.setState({ workbenchSpaceSelection: selection, selectWorkspace: vi.fn().mockResolvedValue(undefined) })
  await dom.render(<><TopicFilesTool workspace={topicWorkspace} isScratch visible actions={null} />
    <ProjectHomeSurface category={topicCategory} scratchWorkspace={topicWorkspace} /></>)
  const knowledge = [...dom.container.querySelectorAll<HTMLButtonElement>('[data-project-home] button')]
    .find(button => /knowledge/i.test(button.textContent ?? ''))!
  await act(async () => knowledge.click())
  expect(useAppStore.getState().workbenchSpaceSelection?.spaceId).toBe(topicCategory.spaceId)
  expect(chosen('Knowledge')).toBe('true')
  expect(input()?.getAttribute('aria-label')).not.toContain('all Topics')
  await text(input(), 'Original query')
  await act(async () => input().closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await dom.click('[aria-label="Show Topics"]')
  expect(chosen('Topics')).toBe('true')
  await act(async () => knowledge.click())
  expect(chosen('Knowledge')).toBe('true')
  expect(input().value).toBe('Original query')
})

it('a confirmed Topic read failure stays in Files and retries only the Topic target', async () => {
  useAppStore.setState({
    workbenchSpaceSelection: { ...useAppStore.getState().workbenchSpaceSelection!, zoneId: null, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  const read = vi.mocked(api.files.readDirectory)
  const pendingReadRejectors: Array<(error: Error) => void> = []
  read.mockClear().mockImplementation(() => new Promise<never>((_, reject) => { pendingReadRejectors.push(reject) }))
  await dom.render(directory())
  const row = dom.container.querySelector<HTMLElement>(`[data-topic-id="${qualityTopics[0]!.id}"]`)!
  await act(async () => row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 })))
  const reveal = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Reveal in Files'))!
  await act(async () => reveal.click())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
  expect(read).toHaveBeenCalledTimes(1)
  expect(read).toHaveBeenCalledWith(topicWorkspace.id, 'topic--view--quality-0')
  await act(async () => pendingReadRejectors.shift()!(new Error('Failed to read this directory.')))
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
  const frame = dom.container.querySelector('.workspace-tool-explorer')!
  expect(frame.textContent).not.toContain('This directory is empty')
  const notice = frame.querySelector('.file-operation-service')!
  expect(frame.querySelectorAll('.file-operation-service')).toHaveLength(1)
  expect(notice.closest('.workspace-topic-files')).not.toBeNull()
  expect(notice.closest('.workspace-files-source')).toBeNull()
  const retry = [...notice.querySelectorAll<HTMLButtonElement>('button')].find(button => /Retry/i.test(button.textContent ?? ''))!
  read.mockClear().mockResolvedValue([
    { name: 'back.md', path: 'topic--view--quality-0/back.md', isDirectory: false, isSymlink: false },
    { name: 'notes', path: 'topic--view--quality-0/notes', isDirectory: true, isSymlink: false }
  ])
  await act(async () => retry.click())
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
  expect(read).toHaveBeenCalledWith(topicWorkspace.id, 'topic--view--quality-0')
  const notes = await vi.waitFor(() => {
    const entry = dom.container.querySelector<HTMLElement>('[data-tree-path="topic--view--quality-0/notes"] .tree-row__label')
    expect(entry).not.toBeNull()
    return entry!
  })
  read.mockResolvedValue([{ name: 'recovered.md', path: 'topic--view--quality-0/notes/recovered.md', isDirectory: false, isSymlink: false }])
  await act(async () => notes.click())
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  expect(read).toHaveBeenNthCalledWith(2, topicWorkspace.id, 'topic--view--quality-0/notes')
  expect(useAppStore.getState().workbenchSpaceSelection?.topicId).toBeNull()
})

it('Settings saves through the original durable ConfigOwner with the absent default and retains a failed later draft', async () => {
  const f = await configOwnerFixture({ workspaces: [topicWorkspace] })
  f.owner.subscribe(saved => useAppStore.setState({ config: saved }))
  useAppStore.setState({ config: f.owner.current, loading: false })
  const save = vi.spyOn(api.config, 'save').mockImplementation(async (next, expected) => f.owner.edit(expected!, next))
  await dom.render(<SettingsPanel initialSection="topic" onClose={() => {}} />)
  const pane = dom.container.querySelector('[data-settings-pane="topic"]')!
  expect(pane.querySelector('header small')?.textContent).toBe('Saved: Topics')
  await dom.click('input[value="knowledge"]')
  expect(pane.querySelector('header small')?.textContent).toBe('Saved: Topics')
  expect(save).not.toHaveBeenCalled()
  await act(async () => { await f.owner.update(config => ({ ...config, copyPathsAsAbsolute: true })) })
  await dom.click('[data-settings-pane="topic"] [data-settings-save-bar] button')
  await act(async () => { await save.mock.results[0]!.value })
  expect(save).toHaveBeenCalledOnce()
  expect(save.mock.calls[0]![1]?.topicDirectoryInitialView).toBe('topics')
  expect((await f.disk()).topicDirectoryInitialView).toBe('knowledge')
  expect(f.owner.current.copyPathsAsAbsolute).toBe(true)
  expect(pane.querySelector('header small')?.textContent).toBe('Saved: Knowledge')
  await dom.click('input[value="topics"]')
  const backup = f.store.filePath + '.original'
  await rename(f.store.filePath, backup)
  await mkdir(f.store.filePath)
  try {
    await dom.click('[data-settings-pane="topic"] [data-settings-save-bar] button')
    await act(async () => { await save.mock.results[1]!.value.catch(() => {}) })
    expect(pane.querySelector('[data-settings-save-bar] [role="alert"]')).not.toBeNull()
    expect(pane.querySelector<HTMLInputElement>('input[value="topics"]')!.checked).toBe(true)
    expect(pane.querySelector('header small')?.textContent).toBe('Saved: Knowledge')
    expect(f.owner.current.topicDirectoryInitialView).toBe('knowledge')
    expect(save.mock.calls[1]![1]?.topicDirectoryInitialView).toBe('knowledge')
  } finally {
    await rm(f.store.filePath, { recursive: true })
    await rename(backup, f.store.filePath)
  }
})

it('opens the original Motes from Promotion without saving a policy draft or promoting any Topic or Agent', async () => {
  const close = vi.fn(), open = vi.spyOn(floating, 'requestPmoTeamsTopicFloatingOpen').mockImplementation(() => {})
  const save = vi.spyOn(api.config, 'save')
  const promoteAgent = vi.spyOn(api.agentPromotions, 'call')
  const original = useAppStore.getState().config
  await dom.render(<SettingsPanel initialSection="mote-promotion" onClose={close} />)
  const pane = dom.container.querySelector('[data-settings-pane="mote-promotion"]')!
  expect(pane.textContent).toContain('Profile')
  expect(pane.textContent).toContain('Quick mode')
  const policy = pane.querySelector<HTMLInputElement>('[aria-label="Allow promotion"]')!
  const commit = pane.querySelector<HTMLButtonElement>('[data-settings-save-bar] button')!
  expect(pane.querySelectorAll('input,select')).toHaveLength(1)
  expect(policy.checked).toBe(true)
  expect(commit.disabled).toBe(true)
  await act(async () => policy.click())
  expect(policy.checked).toBe(false)
  expect(commit.disabled).toBe(false)
  expect(save).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
  expect(api.topics.call).not.toHaveBeenCalled()
  expect(dom.container.querySelector('[data-open-mote-club] [data-semantic-icon]')).toBeNull()
  await dom.click('[data-open-mote-club]')
  expect(open).toHaveBeenCalledExactlyOnceWith()
  expect(close).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
  expect(useAppStore.getState().config).toBe(original)
  expect(api.topics.call).not.toHaveBeenCalled()
  expect(promoteAgent).not.toHaveBeenCalled()
})
