// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectHomeSurface } from '../src/renderer/src/components/ProjectHomeSurface'
import { api } from '../src/renderer/src/lib/api'
import { originalTopicAddress } from '../src/shared/space-addresses'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

const dom = composerDOM()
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

it('renders a Project home and routes actions through existing Topic and Workspace owners', async () => {
  vi.spyOn(api.spaceObjects, 'appearance').mockResolvedValue({ local: true, icon: null })
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'git-repository', hostId: project.hostId, repoPath: project.path, branches: [] })
  const zoneId = originalTopicAddress(scratch, topic, {})!.zoneId
  const create = vi.fn(async () => {})
  const open = vi.fn(async () => {})
  const selectWorkspace = vi.fn(async () => {})
  const setWorkspaceTool = vi.fn()
  const setWorkspaceGitView = vi.fn()
  useAppStore.setState({
    config: { ...composerConfig, workspaces: [scratch, project] },
    topicCategories: [category],
    spaceObjectIcons: {},
    sessions: [{ id: 'active-topic', kind: 'agent', hostId: category.hostId, workspacePath: topic.physicalDirectoryPath, updatedAt: 1, processState: 'running', status: { state: 'working' } } as never],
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
  await dom.render(<ProjectHomeSurface category={category} scratchWorkspace={scratch} />)

  expect(dom.container.querySelector('[data-project-home]')).not.toBeNull()
  expect(dom.container.textContent).toContain('Product research')
  expect(dom.container.textContent).toContain('Design direction')
  expect(dom.container.textContent).toContain('Recent work')
  expect(dom.container.textContent).toContain('Branches & worktrees')

  await dom.click('[aria-label="Open Design direction"]')
  expect(open).toHaveBeenCalledWith(topic.id, scratch.id)
  const newTopic = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('New Topic'))!
  await act(async () => newTopic.click())
  expect(create).toHaveBeenCalledWith(undefined, undefined, { categoryId: category.categoryId })

  const files = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Open Knowledge'))!
  await act(async () => files.click())
  expect(selectWorkspace).toHaveBeenCalledWith(scratch.id)
  expect(useAppStore.getState().workbenchSpaceSelection?.spaceId).toBe(category.spaceId)
  expect(useAppStore.getState().topicDirectoryViewRequest?.view).toBe('knowledge')

  const branches = [...dom.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Open branches & worktrees'))!
  await act(async () => branches.click())
  expect(setWorkspaceGitView).toHaveBeenCalledWith('branches')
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
  expect(selectWorkspace).toHaveBeenCalledWith(scratch.id)
  expect(useAppStore.getState().workbenchSpaceSelection?.spaceId).toBe(category.spaceId)
  expect(useAppStore.getState().topicDirectoryViewRequest?.view).toBe('knowledge')
})
