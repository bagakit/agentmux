import '../topics-navigation-quality/entry.mjs'
import { INBOX_CATEGORY_ID } from '@agentmux/core/spatial-graph'
import { createWorkspaceLayout } from '@agentmux/layout'
import { directoryIdentity } from '../../../src/shared/space-addresses'
import { api } from '../../../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../../../src/renderer/src/store'
import { qualityTopics, topicCategory, topicWorkspace } from '../../../test/fixtures/topics-navigation-quality'
import { fixturePath } from '../../lib/fixture-values.mjs'

window.topicsQuality.projectTree = () => {
  const state = useAppStore.getState()
  api.spaceObjects.appearance = async () => ({ local: true, icon: null })
  const { hostId, id: workspaceId } = topicWorkspace
  const directoryPath = fixturePath('private/categories/home')
  const inbox = { ...topicCategory, title: 'Inbox', directoryPath, categoryId: INBOX_CATEGORY_ID, spaceId: directoryIdentity(hostId, directoryPath) }
  const hybrid = { id: 'research', name: 'Research', path: topicCategory.directoryPath, hostId, kind: 'folder' }
  const notes = { ...hybrid, id: 'notes', name: 'Notes', path: fixturePath('notes') }
  const repo = { ...hybrid, id: 'app', name: 'Desktop', path: fixturePath('app'), branch: 'main' }
  const worktree = { ...repo, id: 'review', path: fixturePath('branches/review'), repoPath: repo.path, kind: 'worktree', branch: 'review' }
  const workspaceProjects = [hybrid, notes, repo, worktree]
  const library = { ...topicCategory, categoryId: '00000000-0000-4000-8000-000000000011', title: '阅读笔记',
    directoryPath: fixturePath('private/categories/library'), spaceId: directoryIdentity(hostId, fixturePath('private/categories/library')) }
  const spaceId = directoryIdentity(hostId, topicWorkspace.path)
  const zoneId = 'dossier', regionId = 'research-thread'
  const session = { ...state.sessions[0], workspacePath: topicWorkspace.path, label: 'Interview follow-up' }
  const tab = { ...createWorkbenchTab('interviews', { regionId, workspaceId, kind: 'agent', phase: 'attached', sessionId: session.id },
    session.label), space: { spaceId, zoneId } }
  const projects = [inbox, topicCategory, library]
  const originalCall = api.topics.call
  api.topics.call = async (method, args) => {
    if (method === 'topic.category.ls') return { categories: projects, unavailable: [] }
    if (method === 'topic.category.rename') {
      if (args.categoryId !== inbox.categoryId || args.expectedRevision !== inbox.revision) throw Error('Wrong project')
      projects[0] = { ...inbox, title: args.title, revision: 'renamed' }
      return { category: projects[0] }
    }
    return originalCall(method, args)
  }
  const placements = []
  const repoId = directoryIdentity(hostId, repo.path)
  const owners = [inbox, library]
  const bindings = Object.entries(state.spaceZoneBindings).map(([id, binding]) => {
    const index = qualityTopics.findIndex(topic => topic.id === binding.topicId)
    const owner = owners[index] ?? topicCategory
    return [id, { ...binding, relations: { [owner.spaceId]: true } }]
  })
  useAppStore.setState({
    config: { ...state.config, workspaces: [topicWorkspace, ...workspaceProjects] },
    sessions: [session], recoveryCandidates: [], topicCategories: [...projects], tabs: { ...state.tabs, [tab.id]: tab },
    layouts: { ...Object.fromEntries(workspaceProjects.map(item => [item.id, createWorkspaceLayout(item.id + '-pane')])),
      [workspaceId]: createWorkspaceLayout('topic-group', [...Object.keys(state.tabs), tab.id]) },
    spaceZoneBindings: { ...Object.fromEntries(bindings), [zoneId]: {
      spaceId, workspaceId, workspacePath: topicWorkspace.path, relations: { [inbox.spaceId]: true, [library.spaceId]: true }
    } },
    pinnedItems: { [repoId]: [worktree.branch], [workspaceId]: [qualityTopics[0].id] },
    refreshSpatialState: async () => useAppStore.setState({ topicCategories: [...projects] }),
    executeControl: async request => {
      placements.push(request)
      return { operation: 'focus', navigation: { state: 'applied' } }
    }
  })
  window.topicsQuality.originalWork = () => {
    const { tabs, layouts, drafts, controls } = window.topicsQuality.facts()
    return { tabs, layouts, drafts, controls, runs: useAppStore.getState().sessions.map(item => item.control) }
  }
  window.topicsQuality.placements = () => placements
  return { inbox: inbox.spaceId, library: library.spaceId, hybrid: topicCategory.spaceId,
    repo: repoId, folder: directoryIdentity(hostId, notes.path), original: { tabId: tab.id, regionId, zoneId } }
}
