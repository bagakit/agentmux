// @vitest-environment happy-dom
import { act, Profiler } from 'react'
import { createWorkbenchViewLayout, createWorkspaceLayout } from '@agentmux/layout'
import { resolveDesktopSpaceSelection, workbenchSelectionCatalog } from '../src/renderer/src/lib/desktop-focus-navigation'
import { INBOX_CATEGORY_ID } from '@agentmux/core/spatial-graph'
import { directoryIdentity, originalTopicAddress, workspaceZoneId } from '../src/shared/space-addresses'
import { afterEach, expect, it, vi } from 'vitest'
import { WindowSidebarLayoutContext } from '../src/renderer/src/components/TopRowChrome'
import { AllTopicsHome, ProjectHomeSurface } from '../src/renderer/src/components/ProjectHomeSurface'
import * as homeWork from '../src/renderer/src/lib/project-home-work'
import { api } from '../src/renderer/src/lib/api'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import type { AgentSessionRecoveryCandidate, SessionSnapshot } from '../src/shared/contracts'
import { sessionRecoveryReplyUnconfirmed } from '../src/shared/session-recovery-result'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

const dom = composerDOM()
function workingSession(id: string, workspacePath: string, stateEnteredAt = 1) {
  const status = { state: 'working' as const, source: 'native-hook' as const, observedAt: Date.now(), stateEnteredAt }
  return { ...composerSession(id), workspacePath, status, semanticStatus: status }
}
const scratch = { id: '__scratch__', name: 'Topics', hostId: 'local', path: fixturePath('topics'), kind: 'folder' as const }
const project = { id: 'project', name: 'Product', hostId: 'local', path: fixturePath('projects/product'), kind: 'folder' as const }
const category = {
  categoryId: '00000000-0000-4000-8000-000000000011',
  spaceId: JSON.stringify(['local', fixturePath('projects/product')]),
  hostId: 'local',
  directoryPath: fixturePath('projects/product'),
  title: 'Product research',
  revision: 'one'
}
const topic = {
  id: 'view:product',
  title: 'Design direction',
  summary: 'Keep the next decision close to its source.',
  directoryPath: 'topic--view--product',
  identityDirectoryPath: fixturePath('topics/topic--view--product'),
  physicalDirectoryPath: fixturePath('topics/topic--view--product'),
  topicPath: 'topic--view--product/topic.md',
  collaborators: []
}

afterEach(async () => { await dom.render(null); vi.restoreAllMocks() })

it('only declares the global directory empty after a successful retry', async () => {
  let failList!: (error: Error) => void
  const list = vi.spyOn(api.scratch, 'listTopics')
    .mockImplementationOnce(() => new Promise((_, reject) => { failList = reject }))
    .mockResolvedValueOnce([])
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    scratchTopicSnapshots: {}, spaceZoneBindings: {}, topicCategories: []
  })
  await dom.render(<AllTopicsHome scratchWorkspace={scratch} />)
  expect(dom.container.textContent).toContain('Loading Topics')
  expect(dom.container.textContent).not.toContain('No Topics yet')
  await act(async () => failList(new Error('Listing interrupted')))
  expect(dom.container.querySelector('[role="status"]')?.textContent).toContain('Listing interrupted')
  expect(dom.container.textContent).not.toContain('No Topics yet')
  await dom.click('.project-home__notice button')
  expect(list).toHaveBeenCalledTimes(2)
  expect(dom.container.querySelector('.project-home__hero-meta')?.textContent).toContain('No Topics yet')
  expect(dom.container.querySelector('.project-home__notice')).toBeNull()
  expect(dom.container.querySelector('[role="status"]')).toBeNull()
})

it('distinguishes readable Topics without a project from bindings without a readable Topic', async () => {
  const { zoneId, spaceId } = originalTopicAddress(scratch, topic, {})!
  const snapshot = { scope: scratchTopicsScope(scratch), revision: 1, topics: [topic], error: null, reading: false }
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch, project] }, topicCategories: [category],
    spaceZoneBindings: {}, scratchTopicSnapshots: { [scratch.id]: snapshot }
  })
  await dom.render(<AllTopicsHome scratchWorkspace={scratch} />)
  expect(dom.container.textContent).toContain('You can still open these Topics')
  expect(dom.container.textContent).not.toContain('No Topics yet')
  await act(async () => useAppStore.setState({
    spaceZoneBindings: { [zoneId]: { spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: 'topic', relations: { [category.spaceId]: true } } },
    scratchTopicSnapshots: { [scratch.id]: { ...snapshot, topics: [] } }
  }))
  expect(dom.container.querySelector('.project-home__card')).toBeNull()
  expect(dom.container.textContent).toContain('No Topics yet')
})

it('keeps retained project links without reporting an incomplete total', async () => {
  const { zoneId, spaceId } = originalTopicAddress(scratch, topic, {})!
  const snapshot = { scope: scratchTopicsScope(scratch), revision: 1, topics: [topic], error: null, reading: false }
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch, project] },
    topicCategories: [category],
    spaceZoneBindings: { [zoneId]: { spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: 'topic', relations: { [category.spaceId]: true } } },
    scratchTopicSnapshots: { [scratch.id]: snapshot }
  })
  await dom.render(<AllTopicsHome scratchWorkspace={scratch} />)
  const card = dom.container.querySelector('.project-home__recent-item')
  expect(card).not.toBeNull()
  expect(card?.querySelector('strong')?.textContent).toBe(category.title)
  expect(card?.textContent).toContain(category.directoryPath)
  expect(card?.textContent).toContain('1 Topic')
  vi.spyOn(api.scratch, 'listTopics').mockRejectedValueOnce(new Error('Partial directory'))
  await act(async () => useAppStore.getState().refreshScratchTopics(scratch.id, true))
  expect(dom.container.querySelector('.project-home__recent-item')).toBe(card)
  expect(card?.textContent).not.toContain('1 Topic')
  expect(dom.container.textContent).toContain('Partial directory')
})

it('renders a Project home and routes actions through existing Topic and Workspace owners', async () => {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'git-repository', hostId: project.hostId, repoPath: project.path, branches: [] })
  const zoneId = originalTopicAddress(scratch, topic, {})!.zoneId
  const create = vi.fn(async () => topic)
  const open = vi.fn(async () => true)
  const revealTools = vi.fn()
  const selectWorkspace = vi.fn(async (id: string) => {
    useAppStore.setState({ activeWorkspaceId: id, mainSurface: 'workbench' })
  })
  const setWorkspaceTool = vi.fn()
  const setWorkspaceGitView = vi.fn()
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch, project] },
    topicCategories: [category],
    spaceObjectIcons: {},
    sessions: [workingSession('active-topic', topic.physicalDirectoryPath)],
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [topic], error: null, reading: false } },
    spaceZoneBindings: { [zoneId]: { spaceId: category.spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: 'topic', relations: { [category.spaceId]: true } } },
    createScratchTopic: create,
    openScratchTopic: open,
    selectWorkspace,
    setWorkspaceTool,
    setWorkspaceGitView,
    reportError: vi.fn(),
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  await dom.render(<WindowSidebarLayoutContext.Provider value={{ toolsOpen: false, revealTools }}>
    <ProjectHomeSurface category={category} scratchWorkspace={scratch} />
  </WindowSidebarLayoutContext.Provider>)

  expect(dom.container.querySelector('[data-project-home]')).not.toBeNull()
  expect(dom.container.textContent).toContain('Product research')
  expect(dom.container.textContent).toContain('Design direction')
  expect(dom.container.querySelector('[aria-label="Recent work"]')).toBeNull()
  expect(dom.container.textContent?.split(topic.title)).toHaveLength(2)
  expect(dom.container.textContent).toContain('Branches & worktrees')
  expect(dom.container.textContent).toContain('In progress')
  expect(dom.container.textContent).toContain('Browse Topics')
  expect(dom.container.querySelector('[aria-label="Continue Design direction"]')).not.toBeNull()

  await dom.click('[aria-label="Continue Design direction"]')
  expect(open).toHaveBeenCalledWith(topic.id, scratch.id, { displaySpaceId: category.spaceId })
  const newTopic = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('New Topic'))!
  await act(async () => newTopic.click())
  expect(create).toHaveBeenCalledWith(undefined, undefined, { spaceId: category.spaceId })

  const files = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.getAttribute('aria-label') === 'Open project Knowledge')!
  await act(async () => files.click())
  expect(selectWorkspace).not.toHaveBeenCalled()
  expect(useAppStore.getState().activeWorkspaceId).toBe(scratch.id)
  expect(useAppStore.getState().workbenchSpaceSelection?.spaceId).toBe(category.spaceId)
  expect(useAppStore.getState().topicDirectoryViewRequest?.view).toBe('knowledge')

  const branches = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.getAttribute('aria-label') === 'Open branches and worktrees')!
  await act(async () => branches.click())
  expect(setWorkspaceGitView).toHaveBeenCalledWith('branches')
  expect(setWorkspaceTool).toHaveBeenCalledWith('git')
  expect(revealTools).toHaveBeenCalledTimes(2)
  selectWorkspace.mockImplementationOnce(async () => { useAppStore.setState({ activeWorkspaceId: scratch.id }) })
  await act(async () => branches.click())
  expect(setWorkspaceGitView).toHaveBeenCalledTimes(1)
  expect(revealTools).toHaveBeenCalledTimes(2)
})

it('opens the current project Knowledge view and hides Git when no repository is confirmed', async () => {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.workspaces, 'listBranches').mockRejectedValue(new Error('not a git repository'))
  const selectWorkspace = vi.fn(async () => {})
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [category],
    spaceObjectIcons: {},
    sessions: [],
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [topic], error: null, reading: false } },
    spaceZoneBindings: { [originalTopicAddress(scratch, topic, {})!.zoneId]: { spaceId: category.spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: 'topic', relations: { [category.spaceId]: true } } },
    selectWorkspace,
    topicDirectoryViewRequest: null,
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)
  await vi.waitFor(() => expect(dom.container.textContent).not.toContain('Branches & worktrees'))
  await dom.click('button[aria-label="Open project Knowledge"]')
  expect(selectWorkspace).not.toHaveBeenCalled()
  expect(useAppStore.getState().activeWorkspaceId).toBe(scratch.id)
  expect(useAppStore.getState().workbenchSpaceSelection?.spaceId).toBe(category.spaceId)
  expect(useAppStore.getState().topicDirectoryViewRequest?.view).toBe('knowledge')
})

it('gives an empty Project one creation action without repeating the Topic entry', async () => {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.workspaces, 'listBranches').mockRejectedValue(new Error('not a git repository'))
  const create = vi.fn(async () => topic)
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [category],
    spaceObjectIcons: {},
    sessions: [],
    recoveryCandidates: [],
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [], error: null, reading: false } },
    spaceZoneBindings: {},
    createScratchTopic: create,
    reportError: vi.fn(),
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)

  expect(dom.container.textContent).toContain('Start your first Topic')
  expect(dom.container.querySelector('[aria-label="Create first Topic"]')).not.toBeNull()
  expect(dom.container.querySelector('[aria-label="Start a Topic"]')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Create first Topic"]')?.getAttribute('title')).toBe('Create a Topic for Product research in a separate AgentMux folder')
  await dom.click('[aria-label="Create first Topic"]')
  expect(create).toHaveBeenCalledWith(undefined, undefined, { spaceId: category.spaceId })
})

it('does not create a Topic for a retained project from another device', async () => {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.workspaces, 'listBranches').mockRejectedValue(new Error('not a git repository'))
  const create = vi.fn(async () => topic)
  const remote = { ...category, hostId: 'remote', spaceId: JSON.stringify(['remote', category.directoryPath]) }
  const reportError = vi.fn()
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [remote],
    spaceObjectIcons: {},
    sessions: [],
    recoveryCandidates: [],
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [], error: null, reading: false } },
    spaceZoneBindings: {},
    createScratchTopic: create,
    reportError,
    workbenchSpaceSelection: { spaceId: remote.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  await dom.render(<ProjectHomeSurface category={remote} scratchWorkspace={scratch} />)

  const createButton = dom.container.querySelector<HTMLButtonElement>('[aria-label="Create first Topic"]')!
  expect(createButton.disabled).toBe(true)
  expect(dom.container.textContent).toContain('original device')
  await act(async () => createButton.click())
  expect(create).not.toHaveBeenCalled()
  expect(reportError).not.toHaveBeenCalled()
})

it('keeps Topic creation unknown until the first directory result is confirmed', async () => {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.workspaces, 'listBranches').mockRejectedValue(new Error('not a git repository'))
  const create = vi.fn(async () => topic)
  const snapshot = { scope: scratchTopicsScope(scratch), revision: 1, topics: null, error: null, reading: true }
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [category],
    spaceObjectIcons: {},
    sessions: [],
    recoveryCandidates: [],
    scratchTopicSnapshots: { [scratch.id]: snapshot },
    spaceZoneBindings: {},
    createScratchTopic: create,
    reportError: vi.fn(),
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)
  expect(dom.container.querySelector('.project-home__hero-meta')?.textContent).not.toContain('Topic')
  expect(dom.container.querySelector('[aria-label="Create first Topic"]')).toBeNull()
  expect(dom.container.querySelector('.project-home__lead [role="status"]')?.textContent).toContain('directory loads')
  expect(dom.container.querySelector('.project-home__lead h2')?.textContent).toBe('Checking Topics…')
  expect(dom.container.textContent).not.toContain('Start your first Topic')

  await act(async () => useAppStore.setState({
    scratchTopicSnapshots: { [scratch.id]: { ...snapshot, topics: [], reading: false } }
  }))
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)
  expect(dom.container.textContent).not.toContain('0 Topics')
  expect(dom.container.querySelector('.project-home__lead h2')?.textContent).toBe('Start your first Topic')
  expect(dom.container.querySelector('[aria-label="Create first Topic"]')).not.toBeNull()
})

it('preserves existing Topics through a read failure and restores creation after recovery', async () => {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.workspaces, 'listBranches').mockRejectedValue(new Error('not a git repository'))
  const create = vi.fn(async () => topic)
  const zoneId = originalTopicAddress(scratch, topic, {})!.zoneId
  const snapshot = { scope: scratchTopicsScope(scratch), revision: 1, topics: [topic], error: null, discoveryError: 'Directory read unavailable', reading: false }
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [category],
    spaceObjectIcons: {},
    sessions: [],
    recoveryCandidates: [],
    scratchTopicSnapshots: { [scratch.id]: snapshot },
    spaceZoneBindings: { [zoneId]: { spaceId: category.spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: 'topic', relations: { [category.spaceId]: true } } },
    createScratchTopic: create,
    reportError: vi.fn(),
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)
  expect(dom.container.textContent).toContain('Design direction')
  expect(dom.container.textContent).toContain('Topics could not be refreshed: Directory read unavailable')
  expect([...dom.container.querySelectorAll<HTMLButtonElement>('button')].filter(button => button.textContent?.includes('New Topic'))[0]?.disabled).toBe(true)

  await act(async () => useAppStore.setState({
    scratchTopicSnapshots: { [scratch.id]: { ...snapshot, topics: [], discoveryError: null, revision: 2 } }
  }))
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)
  const createButton = dom.container.querySelector<HTMLButtonElement>('[aria-label="Create first Topic"]')!
  expect(createButton.disabled).toBe(false)
  await act(async () => createButton.click())
  expect(create).toHaveBeenCalledWith(undefined, undefined, { spaceId: category.spaceId })
})

it('keeps the existing Open action focused while the real directory refresh is pending', async () => {
  const zoneId = originalTopicAddress(scratch, topic, {})!.zoneId
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [category],
    spaceObjectIcons: {},
    sessions: [workingSession('active-topic', topic.physicalDirectoryPath)],
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [topic], error: null, reading: false } },
    spaceZoneBindings: { [zoneId]: { spaceId: category.spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: 'topic', relations: { [category.spaceId]: true } } },
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  let resolveList!: (topics: typeof topic[]) => void
  vi.spyOn(api.scratch, 'listTopics').mockImplementation(() => new Promise(resolve => { resolveList = resolve }))
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)
  const before = dom.container.querySelector<HTMLButtonElement>('[aria-label="Continue Design direction"]')!
  before.focus()
  let refreshPromise!: Promise<void>
  await act(async () => {
    refreshPromise = useAppStore.getState().refreshScratchTopics(scratch.id, true)
    await Promise.resolve()
  })
  expect(dom.container.querySelector('[aria-label="Continue Design direction"]')).toBe(before)
  expect(document.activeElement).toBe(before)
  await act(async () => {
    resolveList([topic])
    await refreshPromise
  })
  expect(dom.container.querySelector('[aria-label="Continue Design direction"]')).toBe(before)
  expect(document.activeElement).toBe(before)
})

it('keeps existing work and reports a retryable directory failure after refresh', async () => {
  const zoneId = originalTopicAddress(scratch, topic, {})!.zoneId
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [category],
    spaceObjectIcons: {},
    sessions: [],
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [topic], error: null, reading: false } },
    spaceZoneBindings: { [zoneId]: { spaceId: category.spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: 'topic', relations: { [category.spaceId]: true } } },
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  let rejectList!: (cause: Error) => void
  vi.spyOn(api.scratch, 'listTopics').mockImplementation(() => new Promise((_, reject) => { rejectList = reject }))
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)
  const before = dom.container.querySelector<HTMLButtonElement>('[aria-label="Open Design direction"]')!
  before.focus()
  let refreshPromise!: Promise<void>
  await act(async () => {
    refreshPromise = useAppStore.getState().refreshScratchTopics(scratch.id, true)
    await Promise.resolve()
  })
  await act(async () => {
    rejectList(new Error('Directory read unavailable'))
    await refreshPromise
  })
  expect(dom.container.textContent).toContain('Topics could not be refreshed: Directory read unavailable')
  expect(dom.container.querySelector('[aria-label="Open Design direction"]')).toBe(before)
  expect(document.activeElement).toBe(before)
  expect(dom.container.querySelector('[aria-label="Retry Topics"]')).not.toBeNull()
})

it('keeps the first-read failure unknown and offers retry without creating', async () => {
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [category],
    spaceObjectIcons: {},
    sessions: [],
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: null, error: null, discoveryError: null, reading: true } },
    spaceZoneBindings: {},
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  let rejectList!: (cause: Error) => void
  vi.spyOn(api.scratch, 'listTopics').mockImplementation(() => new Promise((_, reject) => { rejectList = reject }))
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)
  expect(dom.container.querySelector('[aria-label="Create first Topic"]')).toBeNull()
  let refreshPromise!: Promise<void>
  await act(async () => {
    refreshPromise = useAppStore.getState().refreshScratchTopics(scratch.id, true)
    await Promise.resolve()
  })
  await act(async () => {
    rejectList(new Error('Topics directory unavailable'))
    await refreshPromise
  })
  expect(dom.container.textContent).toContain('Topics could not be refreshed: Topics directory unavailable')
  expect(dom.container.querySelector('.project-home__lead h2')?.textContent).toBe('Topics unavailable')
  expect(dom.container.textContent).not.toContain('Start your first Topic')
  expect(dom.container.querySelector('[aria-label="Create first Topic"]')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Retry Topics"]')).not.toBeNull()
})

it('keeps a partial scan unknown when its known Topic belongs to another project', async () => {
  const other = { ...topic, id: 'view:other-project', title: 'Other project Topic' }
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [category],
    spaceObjectIcons: {},
    sessions: [],
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [other], error: 'scan incomplete', discoveryError: 'scan incomplete', reading: false } },
    spaceZoneBindings: {},
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)
  expect(dom.container.querySelector('.project-home__hero-meta')?.textContent).not.toContain('Topic')
  expect(dom.container.querySelectorAll('[aria-label="Retry Topics"]')).toHaveLength(1)
  expect(dom.container.querySelector('.project-home__lead')?.textContent).toContain('scan incomplete')
  expect(dom.container.querySelector('[aria-label="Create first Topic"]')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Retry Topics"]')).not.toBeNull()
})

it('keeps a discovered Topic openable while its project count remains unconfirmed', async () => {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.workspaces, 'listBranches').mockRejectedValue(new Error('not a git repository'))
  const projectB = { ...category, categoryId: '00000000-0000-4000-8000-000000000012',
    spaceId: JSON.stringify(['local', fixturePath('projects/other')]),
    directoryPath: fixturePath('projects/other'), title: 'Other research' }
  const zoneId = originalTopicAddress(scratch, topic, {})!.zoneId
  const open = vi.fn(async () => true)
  const create = vi.fn(async () => topic)
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [projectB],
    spaceObjectIcons: {},
    sessions: [],
    recoveryCandidates: [],
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [topic], error: 'scan incomplete', discoveryError: 'scan incomplete', reading: false } },
    spaceZoneBindings: { [zoneId]: { spaceId: projectB.spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: 'topic', relations: { [projectB.spaceId]: true } } },
    createScratchTopic: create,
    openScratchTopic: open,
    reportError: vi.fn(),
    workbenchSpaceSelection: { spaceId: projectB.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  await dom.render(<ProjectHomeSurface category={projectB} scratchWorkspace={scratch} />)

  expect(dom.container.textContent).toContain('Design direction')
  expect(dom.container.textContent).toContain('Topic count unavailable')
  expect(dom.container.textContent).toContain('scan incomplete')
  expect(dom.container.querySelector('[aria-label="Retry Topics"]')).not.toBeNull()
  expect(dom.container.querySelector<HTMLButtonElement>('[aria-label="Open Design direction"]')).not.toBeNull()
  const newTopic = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('New Topic'))
  expect(newTopic?.disabled).toBe(true)
  await dom.click('[aria-label="Open Design direction"]')
  expect(open).toHaveBeenCalledWith(topic.id, scratch.id, { displaySpaceId: projectB.spaceId })
})

it('surfaces a Topic directory read error without discarding the project entry', async () => {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.workspaces, 'listBranches').mockRejectedValue(new Error('not a git repository'))
  const zoneId = originalTopicAddress(scratch, topic, {})!.zoneId
  const unreadable = { ...topic, readError: 'Topic directory unavailable' }
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [category],
    spaceObjectIcons: {},
    sessions: [],
    recoveryCandidates: [],
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [unreadable], error: null, discoveryError: null, reading: false } },
    spaceZoneBindings: { [zoneId]: { spaceId: category.spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: 'topic', relations: { [category.spaceId]: true } } },
    reportError: vi.fn(),
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)

  expect(dom.container.textContent).toContain('A Topic directory could not be confirmed: Topic directory unavailable')
  expect(dom.container.querySelector('[aria-label="Retry Topics"]')).not.toBeNull()
  expect(dom.container.querySelector('[aria-label="Open Design direction"]')).not.toBeNull()
})

it.each([
  ['file-ahead', { kind: 'mote' as const }, 'topic', 1],
  ['binding-ahead', {}, 'mote', 1],
  ['active Mote', { kind: 'mote' as const }, 'mote', 0]
] as const)('keeps Home coherent for %s Topic metadata', async (_label, topicFields, bindingKind, expectedCount) => {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.workspaces, 'listBranches').mockRejectedValue(new Error('not a git repository'))
  const zoneId = originalTopicAddress(scratch, topic, {})!.zoneId
  const observed = { ...topic, ...topicFields }
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [category],
    spaceObjectIcons: {},
    sessions: [],
    recoveryCandidates: [],
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [observed], error: null, discoveryError: null, reading: false } },
    spaceZoneBindings: { [zoneId]: { spaceId: category.spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: bindingKind, relations: { [category.spaceId]: true } } },
    reportError: vi.fn(),
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)

  if (expectedCount === 0) expect(dom.container.textContent).not.toContain('0 Topics')
  else expect(dom.container.textContent).toContain(`${expectedCount} Topic`)
  expect(dom.container.querySelector('[aria-label="Create first Topic"]') !== null).toBe(expectedCount === 0)
})

it('keeps choices equal until a local Agent works there and deduplicates the current and recent Topics', async () => {
  const other = { ...topic, id: 'view:notes', title: 'Notes', directoryPath: 'topic--view--notes',
    identityDirectoryPath: fixturePath('topics/topic--view--notes'), physicalDirectoryPath: fixturePath('topics/topic--view--notes'),
    topicPath: 'topic--view--notes/topic.md' }
  const topics = [topic, other]
  const older = { ...workingSession('older', topic.physicalDirectoryPath), updatedAt: 100 }
  const newer = workingSession('newer', other.physicalDirectoryPath, 2)
  const open = vi.fn(async () => true)
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] }, topicCategories: [category], spaceObjectIcons: {},
    sessions: [{ ...newer, hostId: 'remote', control: { ...newer.control, hostId: 'remote' } }],
    recoveryCandidates: [], openScratchTopic: open, reportError: vi.fn(),
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics, error: null, reading: false } },
    spaceZoneBindings: Object.fromEntries(topics.map(entry => [originalTopicAddress(scratch, entry, {})!.zoneId, {
      spaceId: category.spaceId, workspaceId: scratch.id, topicId: entry.id, contentKind: 'topic', relations: { [category.spaceId]: true }
    }]))
  })
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)
  expect(dom.container.querySelector('[aria-label="Next step"]')).toBeNull()
  const choices = dom.container.querySelector('[aria-label="Topics"]')
  expect(choices?.querySelectorAll('button[aria-label^="Open "]')).toHaveLength(2)
  expect(choices?.textContent).toContain('Browse Topics')
  await dom.click('[aria-label="Open Notes"]')
  expect(open).toHaveBeenCalledWith(other.id, scratch.id, { displaySpaceId: category.spaceId })

  await act(async () => useAppStore.setState({ sessions: [older, newer] }))
  expect(dom.container.querySelector('[aria-label="Continue Notes"]')).not.toBeNull()
  const recent = dom.container.querySelectorAll('[aria-label="Recent work"] button')
  expect(recent).toHaveLength(1)
  expect(recent[0]?.textContent).toContain(topic.title)
  await act(async () => useAppStore.setState({ sessions: [older, { ...newer, processState: 'interrupted' }] }))
  expect(dom.container.querySelector('[aria-label="Continue Design direction"]')).not.toBeNull()
  expect(dom.container.querySelector('[aria-label="Recent work"]')?.textContent).toContain(other.title)
})

it('opens an existing Topic when there is no recent or recoverable session', async () => {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.workspaces, 'listBranches').mockRejectedValue(new Error('not a git repository'))
  const open = vi.fn(async () => true)
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [category],
    spaceObjectIcons: {},
    sessions: [],
    recoveryCandidates: [],
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [topic], error: null, reading: false } },
    spaceZoneBindings: { [originalTopicAddress(scratch, topic, {})!.zoneId]: { spaceId: category.spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: 'topic', relations: { [category.spaceId]: true } } },
    openScratchTopic: open,
    reportError: vi.fn(),
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)

  expect(dom.container.querySelector('[data-home-state="existing"]')).not.toBeNull()
  expect(dom.container.querySelector('[aria-label="Open Design direction"]')).not.toBeNull()
  expect(dom.container.querySelector('[aria-label="Create first Topic"]')).toBeNull()
  expect([...dom.container.querySelectorAll('button')].filter(button => button.textContent?.includes('New Topic'))).toHaveLength(1)
  await dom.click('[aria-label="Open Design direction"]')
  expect(open).toHaveBeenCalledWith(topic.id, scratch.id, { displaySpaceId: category.spaceId })
})

const original = { ...composerSession(), workspacePath: topic.physicalDirectoryPath }
const candidate: AgentSessionRecoveryCandidate = {
  ...original.control, workspacePath: original.workspacePath, label: 'Design session', providerId: original.providerId,
  executorId: original.executorId, capabilities: original.capabilities, createdAt: original.createdAt, updatedAt: original.updatedAt
}
const resume = () => dom.click('[aria-label="Resume Design session"]')

async function renderRecovery(recoveryCandidates: AgentSessionRecoveryCandidate[], sessions: SessionSnapshot[] = []) {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  const reportError = vi.fn()
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch] },
    topicCategories: [category], spaceObjectIcons: {}, sessions, recoveryCandidates, reportError,
    scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), revision: 1, topics: [topic], error: null, reading: false } },
    spaceZoneBindings: { [originalTopicAddress(scratch, topic, {})!.zoneId]: { spaceId: category.spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: 'topic', relations: { [category.spaceId]: true } } },
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: scratch.id, topicId: null, tabId: null, groupId: null, regionId: null }
  })
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)
  return reportError
}

it('does not turn an ambiguous directory into a unique recovery by restricting the project first', async () => {
  await renderRecovery([candidate])
  expect(dom.container.querySelector('[aria-label="Resume Design session"]')).not.toBeNull()
  const previous = useAppStore.getState().scratchTopicSnapshots[scratch.id]!
  const second = { ...topic, id: 'view:other', title: 'Elsewhere', identityDirectoryPath: fixturePath('topics/topic--view--other'),
    physicalDirectoryPath: fixturePath('topics/topic--view--other'), directoryPath: 'topic--view--other', topicPath: 'topic--view--other/topic.md',
    confirmedDirectoryPaths: [topic.physicalDirectoryPath] }
  await act(async () => useAppStore.setState({ scratchTopicSnapshots: {
    [scratch.id]: { ...previous, topics: [topic, second], revision: previous.revision + 1 }
  } }))
  expect(dom.container.querySelector('[aria-label="Resume Design session"]')).toBeNull()
  expect(dom.container.querySelector('[aria-label="Open Design direction"]')).not.toBeNull()
})

it.each([true, false])('scopes Agent events to visible project members (visible=%s)', async visible => {
  const others = Array.from({ length: 200 }, (_, index) => composerSession(`outside-${index}`))
  await renderRecovery([], [original, ...others])
  let commits = 0
  const view = (active: boolean) => <Profiler id="home" onRender={() => { commits++ }}>
    <ProjectHomeSurface category={category} scratchWorkspace={scratch} visible={active} />
  </Profiler>
  await dom.render(view(visible))
  const publish = async (agentSessionId: string) => act(async () => useAppStore.getState().applyEvent({
    type: 'core', hostId: 'local', event: { type: 'agent-status', agentSessionId, state: 'working',
      evidence: { source: 'native-hook', observedAt: Date.now() } }
  }))
  await publish('outside-100')
  commits = 0
  for (let index = 0; index < 20; index++) await publish(`outside-${index}`)
  expect(commits).toBe(0)
  await publish(original.id)
  expect(commits > 0).toBe(visible)
  if (!visible) await dom.render(view(true))
  expect(dom.container.querySelector('[data-home-state="active"]')).not.toBeNull()
})

it.each([1, 256])('keeps the project recovery stable through removals with %i unrelated candidates', async count => {
  let reads = 0, commits = 0
  const others = Array.from({ length: count }, (_, index) => ({ ...candidate, agentSessionId: `unrelated-${index}`,
    get hostId() { reads++; return 'remote' } }))
  const foreign = { ...candidate, hostId: 'remote' }
  const warmup = { ...foreign, agentSessionId: 'warmup' }
  const elsewhere = { ...candidate, agentSessionId: 'outside-topic', workspacePath: project.path }
  const second = { ...candidate, agentSessionId: 'second', label: 'Next choice', updatedAt: 2 }
  await renderRecovery([...others, warmup, foreign, elsewhere, candidate, second])
  const work = vi.spyOn(homeWork, 'projectHomeWork')
  const view = (visible: boolean) => <Profiler id="home" onRender={() => { commits++ }}>
    <ProjectHomeSurface category={category} scratchWorkspace={scratch} visible={visible} />
  </Profiler>
  const remove = (target: AgentSessionRecoveryCandidate) => act(async () => useAppStore.getState().applyEvent({
    type: 'core', hostId: target.hostId, event: { type: 'run-removed', agentSessionId: target.agentSessionId, run: target.run,
      evidence: { source: 'run-process', run: target.run, observedAt: 3 } }
  }))
  await dom.render(view(true))
  await remove(warmup)
  expect(dom.container.querySelector('[aria-label="Resume Next choice"]')).not.toBeNull()
  reads = commits = 0
  work.mockClear()
  await remove(foreign)
  await remove(elsewhere)
  expect(useAppStore.getState().recoveryCandidates).toHaveLength(count + 2)
  expect(commits).toBe(0)
  expect(work).not.toHaveBeenCalled()
  expect(reads).toBe(0)
  await remove(second)
  expect(dom.container.querySelector('[aria-label="Resume Design session"]')).not.toBeNull()
  expect(work).toHaveBeenCalled()
  await dom.render(view(false))
  commits = 0
  work.mockClear()
  await remove(candidate)
  await act(async () => useAppStore.setState({ recoveryCandidates: [...others, { ...second, label: 'Updated choice' }] }))
  expect(commits).toBe(0)
  expect(work).not.toHaveBeenCalled()
  await dom.render(view(true))
  expect(dom.container.querySelector('[aria-label="Resume Updated choice"]')).not.toBeNull()
  expect(dom.container.querySelector('[aria-label="Resume Design session"]')).toBeNull()
})

it('recovers only the selected Host and directory when other candidates share its Session ID', async () => {
  const selected = { ...candidate, updatedAt: candidate.updatedAt + 1 }
  const recover = vi.spyOn(api.sessions, 'recover')
    .mockRejectedValueOnce(sessionRecoveryReplyUnconfirmed(new Error('Reply lost')))
    .mockResolvedValue({ kind: 'reattachable', session: {
      ...original, agentSessionUpdatedAt: selected.updatedAt, updatedAt: selected.updatedAt
    } })
  const report = await renderRecovery([{ ...candidate, hostId: 'remote' }, { ...candidate, workspacePath: project.path },
    { ...candidate, run: { runId: 'prior-run' } }, selected])
  expect(dom.container.querySelector('[data-home-state="recovery"]')?.textContent).toContain(topic.title)
  await resume()
  expect(recover).toHaveBeenCalledTimes(2)
  expect(recover.mock.calls[0]).toEqual([original.control, original.workspacePath, expect.any(String), { trigger: 'manual' }])
  expect(recover.mock.calls[1]).toEqual(recover.mock.calls[0])
  expect(useAppStore.getState().sessions).toMatchObject([{ control: original.control, workspacePath: original.workspacePath, processState: 'running' }])
  expect(dom.draft()).toBe('Keep my draft')
  expect(report).not.toHaveBeenCalled()
})

it.each([
  ['another Host', [{ ...original, hostId: 'remote', control: { ...original.control, hostId: 'remote' } }]],
  ['another directory', [{ ...original, workspacePath: project.path }]],
  ['another control', [{ ...original, control: { ...original.control, agentSessionId: 'other' } }]],
  ['ambiguous views', [original, { ...original, hostId: 'remote', control: { ...original.control, hostId: 'remote' } }]]
] as const)('keeps a healthy projection on %s and permits retry on the original Session', async (_source, sessions) => {
  const recover = vi.spyOn(api.sessions, 'recover').mockResolvedValue({ kind: 'reattachable', session: original })
  const stop = vi.spyOn(api.sessions, 'stop')
  const report = await renderRecovery([candidate], [...sessions])
  const before = useAppStore.getState()
  await resume()
  expect(recover).not.toHaveBeenCalled()
  expect(report).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().sessions).toBe(before.sessions)
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(dom.container.textContent).toContain('Recovery needs another review')
  await act(async () => useAppStore.setState({ sessions: [original] }))
  await resume()
  expect(recover).toHaveBeenCalledExactlyOnceWith(original.control, original.workspacePath, expect.any(String), { trigger: 'manual' })
  expect(stop).not.toHaveBeenCalled()
  expect(dom.draft()).toBe('Keep my draft')
})

it('retains the unconfirmed original workface until a current recovery reply arrives', async () => {
  const selected = { ...candidate, updatedAt: original.agentSessionUpdatedAt + 1 }
  const current = { ...original, agentSessionUpdatedAt: selected.updatedAt, updatedAt: selected.updatedAt }
  const recover = vi.spyOn(api.sessions, 'recover')
    .mockResolvedValueOnce({ kind: 'reattachable', session: original })
    .mockResolvedValueOnce({ kind: 'reattachable', session: current })
  await renderRecovery([selected])
  await resume()
  expect(useAppStore.getState().sessions).toMatchObject([{
    control: original.control, runUnobserved: true, agentSessionUpdatedAt: selected.updatedAt
  }])
  expect(dom.container.querySelector('[role="status"]')?.textContent).toContain('Recovery is not confirmed yet')
  const { tabs } = useAppStore.getState()
  expect(Object.values(tabs)).toHaveLength(1)
  expect(dom.draft()).toBe('Keep my draft')
  await resume()
  expect(recover).toHaveBeenCalledTimes(2)
  expect(recover.mock.calls.map(([control]) => control)).toEqual([original.control, original.control])
  expect(useAppStore.getState().sessions).toMatchObject([{ control: original.control, processState: 'running' }])
  expect(useAppStore.getState().tabs).toEqual(tabs)
  expect(dom.container.textContent).not.toContain('Recovery is not confirmed yet')
  expect(dom.draft()).toBe('Keep my draft')
})

it('does not retry an unconfirmed recovery after the original Run changes', async () => {
  let reject!: (cause: Error) => void
  const recover = vi.spyOn(api.sessions, 'recover').mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
    .mockResolvedValue({ kind: 'reattachable', session: original })
  const report = await renderRecovery([candidate], [original])
  await resume()
  const next = { ...original, control: { ...original.control, run: { runId: 'current-run' } } }
  await act(async () => {
    useAppStore.setState({ sessions: [next] })
    reject(sessionRecoveryReplyUnconfirmed(new Error('Reply lost')))
  })
  expect(recover).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().sessions).toEqual([next])
  expect(dom.container.textContent).toContain('Recovery is not confirmed yet')
  expect(dom.draft()).toBe('Keep my draft')
  expect(report).not.toHaveBeenCalled()
})

it('uses a newer projection of the same Session and rejects a reply for another directory', async () => {
  const current = { ...original, control: { ...original.control, run: { runId: 'current-run' } } }
  const recover = vi.spyOn(api.sessions, 'recover')
    .mockResolvedValueOnce({ kind: 'reattachable', session: { ...current, workspacePath: project.path } })
    .mockResolvedValueOnce({ kind: 'reattachable', session: current })
  const report = await renderRecovery([candidate], [current])
  await resume()
  expect(recover.mock.calls[0]?.[0]).toEqual(current.control)
  expect(useAppStore.getState().sessions).toEqual([current])
  expect(report).toHaveBeenCalledTimes(1)
  expect(dom.container.textContent).toContain('Recovery is not confirmed yet')
  await resume()
  expect(recover.mock.calls[1]?.[0]).toEqual(current.control)
  expect(dom.container.textContent).not.toContain('Recovery is not confirmed yet')
  expect(dom.draft()).toBe('Keep my draft')
})

it.each(['Session', 'Run'])('isolates pending recovery feedback when the selected %s changes', async changed => {
  let resolveAFirst: ((value: undefined) => void) | undefined
  let resolveASecond: ((value: undefined) => void) | undefined
  const candidateA = {
    ...candidate,
    agentSessionId: 'recovery-session-a',
    hostId: category.hostId,
    workspacePath: topic.physicalDirectoryPath,
    label: 'Design direction session A',
    updatedAt: 42
  }
  const candidateB = {
    ...candidateA,
    ...(changed === 'Run' ? { run: { runId: 'another-run' } } : { agentSessionId: 'recovery-session-b' }),
    label: 'Design direction session B',
    updatedAt: 84
  }
  const recover = vi.fn((sessionId: string) => sessionId === 'recovery-session-a'
    ? new Promise<undefined>(resolve => {
      if (recover.mock.calls.filter(([id]) => id === 'recovery-session-a').length === 1) resolveAFirst = resolve
      else resolveASecond = resolve
    })
    : Promise.resolve(undefined))
  useAppStore.setState({ recoverSession: recover })
  await renderRecovery([candidateA])

  expect(dom.container.textContent).toContain('Resume session')
  expect(dom.container.querySelector('.project-home__lead')?.textContent).toContain(topic.title)
  await dom.click('[aria-label="Resume Design direction session A"]')
  expect(recover.mock.calls[0]?.[0]).toBe(candidateA.agentSessionId)
  await act(async () => useAppStore.setState({ recoveryCandidates: [candidateA, candidateB] }))
  expect(dom.container.querySelector('[aria-label="Resume Design direction session B"]')).not.toBeNull()
  expect(dom.container.textContent).not.toContain('Restoring the original workface')
  await act(async () => useAppStore.setState({ recoveryCandidates: [candidateA] }))
  const retryA = dom.container.querySelector<HTMLButtonElement>('[aria-label="Resume Design direction session A"]')!
  expect(retryA.disabled).toBe(false)
  await dom.click('[aria-label="Resume Design direction session A"]')
  expect(recover).toHaveBeenCalledTimes(2)
  await act(async () => resolveAFirst?.(undefined))
  expect(dom.container.textContent).toContain('Restoring the original workface')
  await act(async () => resolveASecond?.(undefined))
  expect(dom.container.textContent).toContain('The original workface is kept. Recovery is not confirmed yet.')
})

it.each([INBOX_CATEGORY_ID, category.categoryId])('opens the original Agent tab in project %s without inferring ownership by path', async categoryId => {
  const owner = { ...category, title: 'Personal', categoryId }
  const workspaceId = scratch.id, spaceId = directoryIdentity(scratch.hostId, scratch.path)
  const zoneId = 'original', regionId = 'thread', tabId = 'discussion'
  const binding = { spaceId, workspaceId, workspacePath: scratch.path, relations: { [owner.spaceId]: true } }
  const tab = { id: tabId, name: 'Research notes', titleRegionId: regionId, workspaceId, space: { spaceId, zoneId },
    layout: createWorkbenchViewLayout(regionId), regions: { [regionId]: {
      regionId, workspaceId, kind: 'agent' as const, phase: 'attached' as const, sessionId: 'original-session'
    } } }
  const execute = vi.spyOn(useAppStore.getState(), 'executeControl')
  execute.mockRejectedValueOnce(new Error('Original workface unavailable'))
  const reportError = vi.fn()
  useAppStore.setState({ config: { ...composerConfig, workspaces: [project, scratch] }, topicCategories: [owner],
    layouts: { [project.id]: createWorkspaceLayout('shared', [tabId]), [workspaceId]: createWorkspaceLayout('original', [tabId, 'other']) },
    spaceZoneBindings: { [zoneId]: binding, unrelated: { ...binding, relations: {} } },
    tabs: { [tabId]: tab, other: { ...tab, id: 'other', name: 'Do not include', space: { spaceId, zoneId: 'unrelated' } } },
    sessions: [], reportError, recoveryCandidates: [], scratchTopicSnapshots: { [workspaceId]: {
      scope: scratchTopicsScope(scratch), revision: 1, topics: [], error: null, reading: false } } })
  await dom.render(<ProjectHomeSurface category={owner} scratchWorkspace={scratch} />)
  const buttons = dom.container.querySelectorAll<HTMLButtonElement>('[aria-label="Open tabs"] button')
  expect(buttons).toHaveLength(1)
  expect(buttons[0]!.textContent).toContain('Research notes')
  expect(dom.container.querySelector('[aria-label="Next step"]')).toBeNull()
  expect(dom.container.querySelectorAll('[aria-label="Project actions"] button')[0]?.textContent).toContain('New Topic')
  await act(async () => { buttons[0]!.click() })
  expect(execute).toHaveBeenCalledWith(expect.objectContaining({
    operation: 'focus', inputPolicy: 'preserve', target: { kind: 'space', spaceId: owner.spaceId, zoneId, tabId, regionId,
      displayWorkspaceId: workspaceId, groupId: 'original' }
  }))
  const state = useAppStore.getState()
  const catalog = workbenchSelectionCatalog(state)
  const target = execute.mock.calls.at(-1)![0]
  if (target.operation !== 'focus' || target.target.kind !== 'space') throw new Error('Expected a physical placement')
  expect(() => resolveDesktopSpaceSelection(state, catalog, { spaceId: owner.spaceId, zoneId, tabId, regionId })).toThrow()
  expect(resolveDesktopSpaceSelection(state, catalog, target.target)).toMatchObject({
    spaceId: owner.spaceId, workspaceId, zoneId, tabId, regionId, groupId: 'original'
  })
  expect(reportError).toHaveBeenCalled()
  expect(useAppStore.getState().tabs[tabId]).toBe(tab)
  await act(async () => useAppStore.setState({ layouts: { [project.id]: state.layouts[project.id]! } }))
  expect(dom.container.querySelectorAll('[aria-label="Open tabs"] button')).toHaveLength(1)
  await act(async () => useAppStore.setState({ layouts: {} }))
  expect(dom.container.querySelector('[aria-label="Open tabs"]')).toBeNull()
  expect(useAppStore.getState().tabs[tabId]).toBe(tab)
  await act(async () => useAppStore.setState({ layouts: state.layouts }))
  await act(async () => useAppStore.setState({ spaceZoneBindings: { [zoneId]: { ...binding, relations: {} } } }))
  expect(dom.container.querySelector('[aria-label="Open tabs"]')).toBeNull()
})

it('keeps a directory project’s original tab scoped to its own overview when switching between same-named projects', async () => {
  const workspaceId = project.id, tabId = 'project-tab', regionId = 'task'
  const spaceId = directoryIdentity(project.hostId, project.path)
  const zoneId = workspaceZoneId(spaceId, workspaceId)
  const folder = { spaceId, hostId: project.hostId, title: project.name, directoryPath: project.path }
  const siblingPath = fixturePath('projects/other')
  const sibling = { ...category, title: project.name, directoryPath: siblingPath, spaceId: directoryIdentity(project.hostId, siblingPath) }
  const tab = { id: tabId, name: 'Implementation notes', titleRegionId: regionId, workspaceId,
    layout: createWorkbenchViewLayout(regionId), regions: { [regionId]: {
      regionId, workspaceId, kind: 'agent' as const, phase: 'attached' as const, sessionId: 'existing-session'
    } } }
  const execute = vi.spyOn(useAppStore.getState(), 'executeControl').mockRejectedValue(new Error('Not displayed'))
  useAppStore.setState({ config: { ...composerConfig, workspaces: [project, scratch] }, topicCategories: [sibling],
    layouts: { [workspaceId]: createWorkspaceLayout('panel', [tabId]) }, tabs: { [tabId]: tab }, spaceZoneBindings: {},
    sessions: [], reportError: vi.fn(), recoveryCandidates: [], scratchTopicSnapshots: { [scratch.id]: {
      scope: scratchTopicsScope(scratch), revision: 1, topics: [], error: null, reading: false } } })
  await dom.render(<ProjectHomeSurface category={folder} scratchWorkspace={scratch} />)
  const card = '[aria-label="Open tabs"]'
  expect(dom.container.querySelector(card)?.textContent).toContain(tab.name)
  await dom.click(card + ' button')
  expect(execute).toHaveBeenCalledWith(expect.objectContaining({
    operation: 'focus', inputPolicy: 'preserve', target: { kind: 'space', spaceId, zoneId, tabId, regionId,
      displayWorkspaceId: workspaceId, groupId: 'panel' }
  }))
  await dom.render(<ProjectHomeSurface category={sibling} scratchWorkspace={scratch} />)
  expect(dom.container.querySelector(card)).toBeNull()
  expect(useAppStore.getState().tabs[tabId]).toBe(tab)
})

it.each(['same', 'successor', 'unrelated', 'exited', 'exited-reply'] as const)(
  'settles the original Project Home recovery after a %s observation', async scenario => {
    let reply!: (result: Awaited<ReturnType<typeof api.sessions.recover>>) => void
    const request = vi.spyOn(api.sessions, 'recover').mockImplementation(() => new Promise(resolve => { reply = resolve }))
    const stop = vi.spyOn(api.sessions, 'stop')
    const launch = vi.spyOn(api.sessions, 'launchAgent')
    const recover = vi.spyOn(useAppStore.getState(), 'recoverSession')
    const replacing = scenario === 'successor' || scenario === 'unrelated'
    const run = replacing ? { runId: 'successor' } : original.control.run
    const recovered = { ...original, agentSessionUpdatedAt: replacing ? 2 : original.agentSessionUpdatedAt,
      control: { ...original.control, run }, nativeSessionId: 'original-native' }
    await renderRecovery([{ ...candidate, nativeSessionId: recovered.nativeSessionId }],
      [{ ...original, nativeSessionId: recovered.nativeSessionId }])
    await resume()
    expect(request).toHaveBeenCalledExactlyOnceWith(original.control, original.workspacePath, expect.any(String), { trigger: 'manual' })
    const { tabs, agentFocus } = useAppStore.getState()
    await act(async () => {
      if (replacing) {
        useAppStore.getState().applyEvent({ type: 'core', hostId: original.hostId, event: {
          type: 'agent-session', session: { kind: 'agent', agentSessionId: original.id, providerId: original.providerId,
            executorId: original.executorId, hostId: original.hostId, workspacePath: original.workspacePath,
            run: { runId: scenario }, retiredRuns: [original.control.run], createdAt: original.createdAt, updatedAt: 2 }
        } })
        expect(useAppStore.getState().sessions[0]!.control.run.runId).toBe(scenario)
      }
      if (scenario === 'exited') {
        useAppStore.getState().applyEvent({ type: 'core', hostId: original.hostId, event: {
          type: 'process-state', agentSessionId: original.id, run, state: 'exited', pid: null, exitCode: 7,
          evidence: { source: 'run-process', observedAt: 3, run }
        } })
        expect(useAppStore.getState().sessions[0]!.processState).toBe('exited')
      }
      reply({ kind: replacing ? 'resumed' : 'reattachable', session: scenario === 'exited-reply'
        ? { ...recovered, processState: 'exited', status: { state: 'exited', source: 'run-process', observedAt: 3, exitCode: 7 } }
        : recovered })
    })
    const result = await recover.mock.results[0]!.value
    const state = useAppStore.getState()
    if (scenario === 'exited' || scenario === 'exited-reply') {
      expect(state.sessions).toMatchObject([{ processState: 'exited', status: { exitCode: 7 }, control: original.control }])
      expect(result).toBeUndefined()
    } else if (scenario === 'unrelated') {
      expect(result).toBeUndefined()
      expect(state.sessions[0]!.control.run.runId).toBe('unrelated')
    } else {
      expect(result).toMatchObject({ control: recovered.control, nativeSessionId: recovered.nativeSessionId, processState: 'running' })
      expect(state.sessions).toEqual([result])
      expect(dom.container.textContent).not.toContain('Recovery is not confirmed yet')
    }
    expect(state.tabs).toEqual(tabs)
    expect(state.agentFocus.execution.sessionId).toBe(agentFocus.execution.sessionId)
    expect(dom.draft()).toBe('Keep my draft')
    expect(request).toHaveBeenCalledOnce()
    expect(stop).not.toHaveBeenCalled()
    expect(launch).not.toHaveBeenCalled()
  })
