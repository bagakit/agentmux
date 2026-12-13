import { addProjectTopic } from '@agentmux/core/spatial-graph'
import { createWorkspaceLayout } from '@agentmux/layout'
import { fixturePath } from '../../lib/fixture-values.mjs'
import { desktopBindingsFromSpatial, desktopSpatialGraph } from '../../../src/renderer/src/lib/desktop-spatial-state'
import { directoryIdentity, originalTopicAddress, workspaceZoneId } from '../../../src/shared/space-addresses'
import { createElement as h } from 'react'
import { createClientUiRoot } from '../../../test/helpers/client-ui-render'
import { App } from '../../../src/renderer/src/App'
import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import { qualityTopics, seedTopicNavigation, topicCategory, topicWorkspace } from '../../../test/fixtures/topics-navigation-quality'
import '../../../src/renderer/src/styles/index.css'

seedTopicNavigation()
useAppStore.setState(state => ({ initialize: async () => () => {}, error: null, lastError: null,
  spaceZoneBindings: Object.fromEntries(qualityTopics.map(topic => {
    const address = originalTopicAddress(topicWorkspace, topic, {})
    return [address.zoneId, { ...state.spaceZoneBindings[address.zoneId], spaceId: address.spaceId, directoryPath: topic.physicalDirectoryPath }]
  })),
  tabs: Object.fromEntries(Object.entries(state.tabs).map(([id, tab], index) => [id, { ...tab, title: 'Research notes',
    regions: { [tab.layout.activeRegionId]: { kind: 'file', regionId: tab.layout.activeRegionId, workspaceId: topicWorkspace.id,
      path: `topic--view--quality-${index}/research.md` } } }])) }))
api.scratch.listTopics = async () => qualityTopics
api.spaceObjects.appearance = async () => ({ local: true, icon: null })
const reads = [], controls = []
api.files.readDirectory = async (workspaceId, path) => {
  reads.push({ workspaceId, path })
  return ['topic.md', 'research.md', 'decisions.md', 'references'].map(name => ({ name, path: path ? path + '/' + name : name,
    isDirectory: name === 'references', isSymlink: false }))
}
api.files.observe = async () => {}
api.files.unobserve = async () => {}
api.files.read = async (_workspace, path) => ({ status: 'read', document: { path, revision: 'private-source-1',
  content: '# Design system and interaction quality\n\nKeep the important thing easy to find, the next action clear, and the original work intact.\n\n## Current direction\n\n- Topics organize long-running research and discussion.\n- Knowledge keeps conclusions connected to their sources.\n- Files stay close at hand without taking over the directory.\n\n## Review notes\n\nThe selected Topic and its original workface remain in place while exploring another Topic’s files.\n' } })
api.topics.call = async (method, params) => {
  if (method === 'topic.project.links') return { ...params, links: [], revision: 0 }
  if (method === 'topic.knowledge.project' && params.spaceId === topicCategory.spaceId) {
    const topic = qualityTopics[0]
    const resource = { zoneId: originalTopicAddress(topicWorkspace, topic, {}).zoneId, hostId: topicWorkspace.hostId,
      workspaceId: topicWorkspace.id, workspacePath: topicWorkspace.path, zonePath: topic.physicalDirectoryPath }
    return { spaceId: params.spaceId, revision: 1, sources: [{ resource, path: '.', kind: 'directory' }], unavailable: [],
      documents: [{ sourceIndex: 0, path: 'research.md', snippet: 'Design system and interaction quality' },
        { sourceIndex: 0, path: 'decisions.md', snippet: 'Keep the next action clear and the original work intact.' }] }
  }
  if (method === 'topic.category.ls') return { categories: [topicCategory], unavailable: [] }
  if (method === 'topic.inspect') return { topic: { topicId: params.topicId, title: qualityTopics.find(topic => topic.id === params.topicId)?.title,
    hostId: topicWorkspace.hostId, ownerSpaceId: topicCategory.spaceId, projectSpaceIds: [topicCategory.spaceId],
    categorySpaceIds: [topicCategory.spaceId] }, unavailable: [] }
  if (method === 'topic.knowledge.ls' || method === 'topic.knowledge.search') return { entries: [], documents: [], unavailable: [], observation: { unavailable: [] } }
  throw new Error('Unconfigured private transport: ' + method)
}
for (const name of ['launchAgent', 'launchTerminal', 'stop', 'write', 'resume', 'interrupt']) api.sessions[name] = async () => {
  controls.push(name); throw new Error('Visual inspection must not invoke execution: ' + name)
}
window.agentmux = { git: { status: async () => ({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: topicWorkspace.path }) } }
createClientUiRoot(document.getElementById('root')).render(h(App))
void useAppStore.getState().setEditorRegionMode('topic-region-0', topicWorkspace.id, 'topic--view--quality-0/research.md', 'preview')
const originalSelection=useAppStore.getState().workbenchSpaceSelection
window.topicsQuality = {
  ready: true, topics: qualityTopics, workspace: topicWorkspace,
  theme(value) { document.documentElement.dataset.appearance = value; useAppStore.setState(state => ({ config: { ...state.config,
    appearance: { ...state.config.appearance, appAppearance: value } } })) },
  compareProjects() {
    const directoryPath = fixturePath('private/categories/reference')
    useAppStore.setState({ topicCategories: [topicCategory, { ...topicCategory, directoryPath,
      categoryId: topicCategory.categoryId.slice(0, -1) + '1', title: 'Reference library',
      spaceId: directoryIdentity(topicWorkspace.hostId, directoryPath) }] })
  },
  narrow() { useAppStore.setState({ projectRailOpen: false }) },
  longTitle() { useAppStore.setState({ topicCategories: [{ ...topicCategory, title: 'Product research and long-term interaction design references' }] }) },
  empty() { useAppStore.setState(state => ({ workbenchSpaceSelection: { ...state.workbenchSpaceSelection, topicId: null, zoneId: null, tabId: null, regionId: null },
    scratchTopicSnapshots: { [topicWorkspace.id]: { ...state.scratchTopicSnapshots[topicWorkspace.id], topics: [] } } })) },
  projectHomeActive() { const now = Date.now(), id = 'project-home-active', runId = 'project-home-active-run'
    useAppStore.setState(state => ({ workbenchSpaceSelection: { ...state.workbenchSpaceSelection, topicId: null, zoneId: null, tabId: null, regionId: null },
      scratchTopicSnapshots: { [topicWorkspace.id]: { ...state.scratchTopicSnapshots[topicWorkspace.id], topics: qualityTopics } },
      sessions: [{ id, kind: 'agent', hostId: topicWorkspace.hostId, providerId: 'codex', executorId: 'codex', workspacePath: qualityTopics[0].physicalDirectoryPath,
        label: 'Design direction', promptSubmissionPredecessor: null, createdAt: now, updatedAt: now, agentSessionUpdatedAt: now, latestOutputBytes: 0,
        processState: 'running', status: { state: 'working', source: 'native-hook', observedAt: now },
        capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
        control: { kind: 'agent', hostId: topicWorkspace.hostId, agentSessionId: id, run: { runId } } }] })) },
  projectHomeRecovery() { useAppStore.setState(state => ({ workbenchSpaceSelection: { ...state.workbenchSpaceSelection, topicId: null, zoneId: null, tabId: null, regionId: null },
    scratchTopicSnapshots: { [topicWorkspace.id]: { ...state.scratchTopicSnapshots[topicWorkspace.id], topics: qualityTopics } },
    sessions: [], recoveryCandidates: [{ ...state.sessions[0].control, providerId: state.sessions[0].providerId,
      executorId: state.sessions[0].executorId, capabilities: state.sessions[0].capabilities, createdAt: state.sessions[0].createdAt,
      workspacePath: qualityTopics[0].physicalDirectoryPath, label: 'Design direction session', updatedAt: Date.now() }] })) },
  unconfirmed() { useAppStore.setState(state=>({ workbenchSpaceSelection:originalSelection,
    scratchTopicSnapshots:{[topicWorkspace.id]:{...state.scratchTopicSnapshots[topicWorkspace.id],topics:qualityTopics}},
    topicCategories: [{ ...topicCategory, readError: 'Project description is temporarily unavailable.' }] })) },
  reconnectFixture() {
    useAppStore.setState({ refreshSpatialState: async () => {
      const state = useAppStore.getState()
      const graph = desktopSpatialGraph(state, await api.scratch.listTopics())
      useAppStore.setState({ spaceZoneBindings: desktopBindingsFromSpatial(graph, state.config) })
    } })
  },
  registerProjectFolder() {
    const folder = { ...topicWorkspace, id: 'project-folder', path: topicCategory.directoryPath, name: 'Research folder' }
    const sibling = { ...folder, id: 'research-notes', name: topicCategory.title, path: fixturePath('private/notes') }
    useAppStore.setState(state => ({
      config: { ...state.config, workspaces: [...state.config.workspaces, folder, sibling] },
      layouts: { ...state.layouts, [folder.id]: createWorkspaceLayout('research-pane'), [sibling.id]: createWorkspaceLayout('notes-pane') }
    }))
    return topicCategory.spaceId
  },
  mixed() {
    const folder = { ...topicWorkspace, id: 'search', path: fixturePath('private/search'), name: 'Search engine' }
    const spaceId = directoryIdentity(folder.hostId, folder.path)
    const topics = qualityTopics.slice(0, 2)
    api.scratch.listTopics = async () => topics
    useAppStore.setState(state => {
      const config = { ...state.config, workspaces: [topicWorkspace, folder] }
      const layouts = { ...state.layouts, [folder.id]: createWorkspaceLayout('search-pane') }
      const spaceZoneBindings = Object.fromEntries(topics.map(topic => {
        const { zoneId } = originalTopicAddress(topicWorkspace, topic, {})
        return [zoneId, state.spaceZoneBindings[zoneId]]
      }))
      const graph = addProjectTopic(desktopSpatialGraph({ ...state, config, layouts, spaceZoneBindings }, topics), {
        spaceId, sourceZoneId: workspaceZoneId(spaceId, folder.id), title: 'Search quality', topicId: '23456789ABCD', expectedRevision: 1
      })
      return { config, layouts, projectRailOpen: true, spaceZoneBindings: desktopBindingsFromSpatial(graph, config),
        scratchTopicSnapshots: { [topicWorkspace.id]: { ...state.scratchTopicSnapshots[topicWorkspace.id], topics } } }
    })
  },
  facts() { const state = useAppStore.getState(); return { reads, controls, selection: state.workbenchSpaceSelection,
    tabs: state.tabs, layouts: state.layouts, drafts: state.agentComposerDrafts, collapsed: state.explorerCollapsed,
    topicCount: document.querySelectorAll('.workspace-topic-entry').length } }
}
