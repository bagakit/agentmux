import { requestDesktopSettingsNavigation } from '../../../src/renderer/src/lib/desktop-presentation'
import '../focus-composable-filters/entry.mjs'
import { parseFocusHandoffNote } from '@agentmux/core/focus-task-guidance'
import { folderSpaceFacts } from '@agentmux/core/space-folder'
import { formatSpaceAddress } from '@agentmux/core/sharing'
import { useLauncherState } from '../../../src/renderer/src/lib/launcher-state'
import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore, agentRegionLocationsKnown, agentRegionLocationBindings, agentRegionExecution, currentCoreSpatialGraph } from '../../../src/renderer/src/store'
import { addWorkbenchRegion, createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { SCRATCH_WORKSPACE_ID } from '../../../src/shared/contracts'
import { directoryIdentity, homeZoneId } from '../../../src/shared/space-addresses'
import { createWorkspaceLayout } from '@agentmux/layout'
import { scratchTopicDirectoryName, scratchTopicStorageRoots } from '@agentmux/host/mote-model'
import { categoriesFromSpatial } from '@agentmux/host/topic-categories'
import { desktopBindingsFromSpatial, desktopSpatialGraph } from '../../../src/renderer/src/lib/desktop-spatial-state'
import { createFocusContextIdentitySelector } from '../../../src/renderer/src/lib/focus-context-identity'
import { createFocusProjectionSelector } from '../../../src/renderer/src/lib/focus-context'
import { workbenchSelectionCatalog } from '../../../src/renderer/src/lib/desktop-focus-navigation'
import { WORKBENCH_USER_STATE_KEY } from '../../../src/renderer/src/lib/workbench-user-storage'
import { prepareTakeoverRecipients } from './takeover-recipients-data.mjs'
import { spaceNewTabFixture } from '../../../test/fixtures/space-new-tab'
import { spaceMountKey } from '../../../src/shared/space-mount'

// Reuse the maintained actual App/preview setup. Only original image transport
// is routed to this private Main's real projectAppearance recognition owner.
const before = useAppStore.getState(), alpha = before.config.workspaces.find(workspace => workspace.id === 'alpha')
const fixtureMode = new URL(window.location.href).searchParams.get('fixtureMode')
const savedInputs = fixtureMode === '--saved-inputs', topicLauncher = fixtureMode === '--topic-launcher'
const root = { ...alpha, name: 'AgentMux' }, beta = { ...before.config.workspaces.find(workspace => workspace.id === 'beta'), name: 'Design Systems' }
const branches = ['interface', 'protocol'].map(branch => ({ ...root, id: 'branch-' + branch, repoPath: root.path, path: root.path + '/.worktrees/' + branch, branch, name: branch }))
const unknown = { ...root, id: 'unknown-image', name: 'Research project with a long original name', path: root.path + '-research' }
const orphan = { ...root, id: 'orphan', name: 'Retained checkout', path: root.path + '-checkout', repoPath: root.path + '-unregistered', branch: 'retained' }
const added = [...branches, unknown, orphan]
const sample = before.sessions.find(session => session.id === 'alpha-working')
const sessions = added.flatMap((workspace, index) => Array.from({ length: index < 2 ? 3 : 1 }, (_, n) => ({ ...sample,
  id: workspace.id + '-task-' + n, workspacePath: workspace.path, label: 'Original task',
  control: { ...sample.control, agentSessionId: workspace.id + '-task-' + n, run: { runId: 'appearance-' + workspace.id + '-' + n } },
  status: { state: n === 0 ? 'working' : n === 1 ? 'done' : 'running', source: 'native-hook', observedAt: Date.now() } })))
const scratch = before.config.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID)
if (!scratch) throw Error('Original Topic workspace required')
const topicSnapshot = before.scratchTopicSnapshots[scratch.id]
const first = topicSnapshot.topics.find(topic => topic.kind === 'topic')
const originalTopic = { ...first, physicalDirectoryPath: first.directoryPath, ...(topicLauncher ? { title: '局域网设备', summary: '整理设备清单与连接方式' } : {}) }
function managedTopic(id, title) {
  const name = scratchTopicDirectoryName(id)
  const identityDirectoryPath = scratch.path + '/' + name
  const physicalDirectoryPath = (topicLauncher ? scratchTopicStorageRoots(scratch.path).topics : scratch.path) + '/' + name
  return { ...originalTopic, id, title, summary: '', directoryPath: topicLauncher ? name : physicalDirectoryPath,
    identityDirectoryPath, physicalDirectoryPath, topicPath: physicalDirectoryPath + '/topic.md' }
}
const secondTopic = managedTopic('launcher:organization-second', topicLauncher
  ? '研究设备、测试环境与工具链的共享工作记录及完整上下文整理方案（包含跨项目协作与故障恢复）'
  : 'Reading complete product evidence while preserving the original shared workspace and its exact source identity')
const macDiscussion = fixtureMode === '--group-discussion', compactDiscussion = fixtureMode === '--group-compact'
const categoryPath = scratch.path + (macDiscussion || topicLauncher ? '/category--mac' : '/category--research')
const category = { categoryId: '11111111-1111-4111-8111-111111111111', hostId: 'local', directoryPath: categoryPath, title: macDiscussion || topicLauncher ? 'MAC' : 'Research', revision: 'original-category', spaceId: directoryIdentity('local', categoryPath) }
const collectionKey = JSON.stringify(['collection', 'local', category.spaceId])
const collectionBindings = { ...before.spaceZoneBindings }
const memberTopics = compactDiscussion ? [originalTopic] : [originalTopic, secondTopic]
if (topicLauncher) {
  const titles = ['本机排查', '磁盘清理', '域名与邮箱', '科学阅读', '家庭设备与中转']
  memberTopics.push(...titles.map((title, i) => managedTopic('launcher:reading-' + i, title)))
}
function topicBinding(topic) {
  const spaceId = directoryIdentity(scratch.hostId, topic.identityDirectoryPath ?? topic.directoryPath)
  return { spaceId, workspaceId: scratch.id, topicId: topic.id, contentKind: 'topic', directoryPath: topic.physicalDirectoryPath,
    relations: { [category.spaceId]: true }, resource: { kind: 'home', hostId: scratch.hostId, directoryPath: topic.physicalDirectoryPath, branch: null } }
}
for (const topic of memberTopics) {
  const binding = topicBinding(topic)
  collectionBindings[homeZoneId(binding.spaceId)] = binding
}
const tabs = { ...before.tabs }, layouts = { ...before.layouts }
if (compactDiscussion) {
  tabs.original = addWorkbenchRegion(tabs.original, 'original-region', 'right', {
    kind: 'agent', phase: 'attached', workspaceId: alpha.id, sessionId: 'alpha-attention', regionId: 'original-sibling-region'
  })
}
const memberSessions = ['topic-working']
for (let n = 1; n < (macDiscussion ? 9 : topicLauncher ? 5 : 2); n++) {
  const topic = memberTopics[n % memberTopics.length], name = n === 1 ? 'organization-second' : 'mac-' + n
  const id = name + '-task'
  memberSessions.push(id)
  sessions.push({ ...sample, id, label: 'Read the latest implementation evidence', workspacePath: topic.physicalDirectoryPath,
    control: { ...sample.control, agentSessionId: id, run: { runId: n === 1 ? 'original-second-topic-run' : name + '-run' } } })
  const tab = createWorkbenchTab(name + '-tab', { kind: 'agent', phase: 'attached', workspaceId: scratch.id, sessionId: id, regionId: name + '-region' })
  if (macDiscussion || compactDiscussion || topicLauncher) {
    const spaceId = topicBinding(topic).spaceId
    tab.topicId = topic.id
    tab.space = { spaceId, zoneId: homeZoneId(spaceId) }
  }
  tabs[tab.id] = tab
  layouts[scratch.id] = { ...layouts[scratch.id], groups: layouts[scratch.id].groups.map((group, index) => index === 0 ? { ...group, tabOrder: [...group.tabOrder, tab.id] } : group) }
}
for (const workspace of added) {
  const session = sessions.find(session => session.workspacePath === workspace.path)
  const tab = createWorkbenchTab('appearance-tab-' + workspace.id, { kind: 'agent', phase: 'attached', workspaceId: workspace.id, sessionId: session.id, regionId: 'appearance-region-' + workspace.id })
  tabs[tab.id] = tab; layouts[workspace.id] = createWorkspaceLayout('appearance-group-' + workspace.id, [tab.id])
}
// Every ordinary fixture actor gets an explicit original Region. The one
// genuinely unregistered Topic remains unknown rather than borrowing a project.
const located = new Set(Object.values(tabs).flatMap(tab => Object.values(tab.regions).flatMap(region => region.kind === 'agent' ? [region.sessionId] : [])))
for (const session of [...before.sessions, ...sessions]) {
  if (located.has(session.id)) continue
  const workspace = [root, beta, ...added].find(workspace => workspace.path === session.workspacePath)
  if (!workspace) continue
  const tab = createWorkbenchTab('appearance-original-' + session.id, { kind: 'agent', phase: 'attached', workspaceId: workspace.id, sessionId: session.id, regionId: 'appearance-original-region-' + session.id })
  tabs[tab.id] = tab
  const layout = layouts[workspace.id]
  layouts[workspace.id] = { ...layout, groups: layout.groups.map((group, index) => index === 0 ? { ...group, tabOrder: [...group.tabOrder, tab.id] } : group) }
}
const names = Object.fromEntries(sessions.map((session, i) => [session.id, ['Simplify project finding routes', 'Preserve the shared conversation reader', 'Review original protocol observations'][i % 3]]))
const calls = [], pending = new Map()
api.workspaces.appearance = async id => {
  calls.push(id)
  if (id === 'unknown-image') return new Promise(resolve => pending.set(id, resolve))
  return window.projectAppearanceFixture.read(id)
}
const copiedInputs = []
api.ui.writeClipboardText = async value => { copiedInputs.push(value) }
const retainedSource = { hostId: 'local', agentSessionId: 'retained-design', state: 'retired', retiredAt: Date.now() - 5 * 86_400_000, history: {
  providerId: 'generic', executorId: 'generic', workspacePath: root.path, createdAt: Date.now(),
  nativeHandle: { kind: 'provider', providerId: 'generic', sessionId: 'retained-original-native' } } }
api.sessions.historySources = async options => options?.observation ? { sources: [retainedSource], warnings: [] } : [retainedSource]
let saveFailure = false
const save = api.config.save
api.config.save = (...args) => saveFailure ? Promise.reject(Error(('The original project settings changed while editing. Your note and color draft remain here. Review current settings and retry. ').repeat(3))) : save(...args)
useAppStore.setState({ config: { ...before.config, workspaces: [root, beta, ...before.config.workspaces.filter(workspace => !['alpha', 'beta'].includes(workspace.id)), ...added],
  focus: { ...before.config.focus, projects: [{ key: JSON.stringify(['local', 'alpha']), pinned: true, note: 'Daily collaboration', color: 'blue', collapsed: null }] } },
  spaceZoneBindings: collectionBindings, topicCategories: [category], scratchTopicSnapshots: { ...before.scratchTopicSnapshots, [scratch.id]: { ...topicSnapshot, topics: [...topicSnapshot.topics.filter(item => item.id !== first.id), ...memberTopics] } },
  agentSteerQueues: { ...before.agentSteerQueues, 'retained-design': [{ operationId: 'original-review-input', text: 'Review the original workspace without sending this retained input.', status: 'deferred', archived: true, awaitingExplicitSend: true,
    directInputControl: { kind: 'agent', hostId: 'local', agentSessionId: 'retained-design', run: { runId: 'retained-original-run' } } }] },
  tabs, layouts, sessions: [...before.sessions, ...sessions], agentNames: { ...before.agentNames, ...names } })
// Admit the arranged workface through the original restore owner, as the actual
// component tests do. Missing directory observations are not confirmed projects.
const arrangedBefore = useAppStore.getState()
const topics = Object.values(arrangedBefore.scratchTopicSnapshots).flatMap(snapshot => snapshot.topics)
const takeoverRecipients = fixtureMode === '--takeover-recipients' ? prepareTakeoverRecipients(arrangedBefore, topics) : null
const arranged = takeoverRecipients?.arranged ?? arrangedBefore
await save(arranged.config, await api.config.get())
api.sessions.snapshot = async () => ({ sessions: arranged.sessions, timelines: arranged.timelines, recoveryCandidates: [] })
api.demands.list = async () => []
api.ui.requestStorageFlush = async () => {}
const saved = await api.spatial.read(), snapshot = api.sessions.snapshot
useAppStore.setState({ sessions: [], tabs: {}, layouts: {} })
api.sessions.snapshot = async () => ({ sessions: [], timelines: {}, recoveryCandidates: [] })
await api.spatial.commit({ expectedRevision: saved?.revision ?? 0, graph: desktopSpatialGraph(useAppStore.getState(), []) })
const dispose = await useAppStore.getInitialState().initialize()
const started = await api.spatial.read()
await api.spatial.commit({ expectedRevision: started.revision, graph: takeoverRecipients?.graph ?? desktopSpatialGraph(arranged, topics) })
await new Promise(resolve => setTimeout(resolve, 0))
if (takeoverRecipients && !takeoverRecipients.accepted(agentRegionLocationBindings())) throw Error('The actual Desktop renderer did not accept the arranged original Core bindings')
if (!topicLauncher) dispose()
else window.addEventListener('pagehide', dispose, { once: true })
api.sessions.snapshot = snapshot
useAppStore.setState(arranged, true)
const topicCreations = []
if (macDiscussion || compactDiscussion || topicLauncher) {
  // Keep the real Store's creation and registration path. Only the Host's disk response is private.
  const observed = [...topics]
  const call = api.topics.call
  api.topics.call = async (method, input) => {
    if (method !== 'topic.create') return call.call(api.topics, method, input)
    topicCreations.push({ ...input })
    const { topicId, title, spaceId } = input
    if (spaceId !== category.spaceId || !topicId || observed.some(topic => topic.id === topicId))
      throw Error('Expected a fresh Topic in the exact original Project')
    const snapshot = managedTopic(topicId, title)
    const { physicalDirectoryPath: directoryPath } = snapshot
    const binding = topicBinding(snapshot), zoneId = homeZoneId(binding.spaceId)
    const current = useAppStore.getState(), saved = await api.spatial.read()
    const graph = desktopSpatialGraph({ ...current, spaceZoneBindings: { ...current.spaceZoneBindings, [zoneId]: binding } }, [...observed, snapshot], saved.graph)
    const committed = await api.spatial.commit({ expectedRevision: saved.revision, graph })
    observed.push(snapshot)
    return { topic: { topicId, title, directoryPath, hostId: scratch.hostId, workspaceId: scratch.id, zoneId, summary: '',
      ownerSpaceId: spaceId, projectSpaceIds: [spaceId], categorySpaceIds: [spaceId], contentKind: 'topic', chatIds: [], spatialRevision: committed.revision }, diskDurability: 'confirmed' }
  }
  api.scratch.listTopics = async () => observed.slice()
  api.scratch.readTopic = async (workspaceId, id) => workspaceId === scratch.id ? observed.find(topic => topic.id === id) ?? null : null
  if (!topicLauncher) useAppStore.setState({ refreshSpatialState: async () => {
    const { graph } = await api.spatial.read()
    useAppStore.setState({ topicCategories: categoriesFromSpatial(graph), spaceZoneBindings: desktopBindingsFromSpatial(graph, useAppStore.getState().config) })
  } })
}
const savedInputArchiveCalls = [], inputHistoryCalls = []
let knownInputContext
let emptyInputHistory = false
if (savedInputs) {
  const orphan = 'focus-project:' + JSON.stringify(['host', 'former', 'private-project-address', 'zone', 'display', 'group'])
  useLauncherState.getState().setDraft(orphan, 'prompt', 'Recover the plan after closing its worktree')
  const now = Date.now(), day = 86_400_000
  const capturedSession = 'alpha-working'
  const originalMote = topics.find(topic => topic.kind === 'mote')
  const moteTab = originalMote && Object.values(tabs).find(tab => tab.topicId === originalMote.id)
  const moteRegion = moteTab && Object.values(moteTab.regions).find(region => region.kind === 'agent')
  if (!originalMote || !moteTab?.space?.zoneId || !moteRegion) throw Error('The fixture requires an original Mote workface.')
  const moteSource = { spaceId: moteTab.space.spaceId, zoneId: moteTab.space.zoneId, tabId: moteTab.id, regionId: moteRegion.regionId }
  const recordedAt = now - 270_000
  const agentName = 'Layout review Agent for release verification and documentation'
  knownInputContext = { agentName, moteName: originalMote.title, recordedAt: new Date(recordedAt).toISOString() }
  const historyHit = (recordId, content, recordedAt, sourceKind = 'captured', status, inputMoteSource) => {
    const route = sourceKind === 'captured' ? 'local' : 'team-host'
    const sourceHostId = sourceKind === 'captured' ? 'local' : 'team-workstation'
    const agentSessionId = sourceKind === 'captured' ? capturedSession : 'retained-design'
    const nativeSource = { providerId: 'codex', nativeSessionId: 'original-design-thread' }
    const source = sourceKind === 'captured' ? { kind: 'captured', recordId } : { kind: 'native', recordId, ...nativeSource }
    const inputKey = { kind: 'prompt', agentSessionId, expectedRun: { runId: 'original-design-run' }, submissionId: recordId }
    return { kind: 'history', reference: { hostId: route, sourceHostId, agentSessionId, source: sourceKind, providerId: 'codex' },
      page: { hostId: route, sourceHostId, agentSessionId, source: sourceKind, kind: 'user-message', order: 'newest-first',
        availability: 'available', revision: '1'.repeat(64), items: [], scan: { examined: 1, complete: true },
        nextCursor: null, budgetBytes: 1024 * 1024,
        ...(sourceKind === 'native' ? { nativeSource } : {}),
        userMessages: [{ id: sourceKind + ':' + recordId, rawId: recordId, agentSessionId, content,
          contentParts: [{ kind: 'text', text: content }], recordedAt,
          source: sourceKind === 'captured' ? { kind: 'captured', submissionId: recordId, channel: 'message-tool' } : source,
          author: { kind: sourceKind === 'captured' ? 'human' : 'unknown' },
          publicContent: sourceKind === 'captured' ? 'confirmed' : 'unknown',
          sourceRecord: { record: { hostId: sourceHostId, agentSessionId, source }, revision: '2'.repeat(64) },
          ...(inputMoteSource ? { moteSource: inputMoteSource } : {}),
          ...(status ? { inputRef: inputKey, inputSubmission: { status, observation: status === 'waiting' ? 'owned' : 'closed' } } : {}) }] } }
  }
  const latest = [
    historyHit('confirmed-layout', 'Compare the final layout with the reading flow. Prioritize the opening card and keep the source labels compact.\n\nKeep the original Message Tool exchange available when we connect the results to Recall.', recordedAt, 'captured', 'admitted', moteSource),
    historyHit('confirmed-continue', '  继续  ', now - 300_000, 'captured', 'admitted'),
    historyHit('recorded-continue', '继续', now - 347_000, 'native'),
    historyHit('similar-continue', '继续这项审查。', now - 385_000, 'captured', 'admitted'),
    historyHit('waiting-continue', '继续', now - 420_000, 'captured', 'waiting'),
    historyHit('queued-response', 'Ask for a second pass on the attachment previews once the current review finishes.', now - 720_000, 'captured', 'waiting'),
    historyHit('recorded-density', 'Check whether the narrow card grid keeps its visual hierarchy with longer prompts.', now - day, 'native'),
    historyHit('stopped-capture', 'Review the captured transition frame before requesting another run.', now - day - 370_000, 'captured', 'stopped'),
  ]
  api.search.query = async query => {
    if (query.mode !== 'history' || query.kind !== 'user-message') throw Error('Input history must request original user messages.')
    inputHistoryCalls.push({ cursor: query.cursor ?? null })
    if (emptyInputHistory) return { mode: query.mode, query: query.query, scope: { kind: query.kind }, budgetBytes: 1024 * 1024,
      hits: [latest[1]], nextCursor: null,
      coverage: { complete: true, examined: 1, totalSources: 1, completedSources: 1, remainingSources: 0, unavailableCount: 0, unavailable: [] } }
    const earlier = Boolean(query.cursor)
    if (!earlier && inputHistoryCalls.length === 3) throw Error('The original history could not be refreshed.')
    const refreshed = !earlier && inputHistoryCalls.length > 1
    const partial = earlier || refreshed
    const unavailable = partial ? [{ source: 'native', hostId: 'offline-team-host', code: 'NATIVE_READ_UNAVAILABLE',
      message: 'The original transcript is unavailable.', recovery: 'Retry the original history source.' }] : []
    const hits = earlier ? [
      historyHit('earlier-layout', 'Retain the earlier design decision and keep the original project reference.', now - day * 4, 'native'),
      historyHit('earlier-continue', '继续', now - day * 5, 'native'),
    ]
      : refreshed ? latest.slice(0, 1) : latest
    return { mode: query.mode, query: query.query, scope: { kind: query.kind }, budgetBytes: 1024 * 1024,
      hits, nextCursor: partial ? null : 'earlier-input-history',
      coverage: { complete: false, examined: hits.length, totalSources: 4, completedSources: partial ? 3 : 2,
        remainingSources: partial ? 0 : 2, unavailableCount: unavailable.length, unavailable } }
  }
  const archivedInput = (operationId, text) => {
    const key = { kind: 'prompt', agentSessionId: 'retained-design', expectedRun: { runId: 'retained-original-run' }, submissionId: operationId }
    const ref = { key, waitGeneration: 1 }
    return { operationId, text, status: 'deferred', archived: true, awaitingExplicitSend: true,
      directInputControl: { kind: 'agent', hostId: 'local', agentSessionId: 'retained-design', run: { runId: 'retained-original-run' } },
      directInputBinding: { expectedRun: { runId: 'retained-original-run' } },
      inputReceipt: { key, ref, status: 'terminal-confirmed', persistence: 'confirmed', observation: 'closed', admission: null,
        control: { ref, state: 'dispatch-authorized', gateId: 'saved-input-gate', at: 2 } } }
  }
  const firstArchive = { ownerKey: 'retained-design', entry: archivedInput('archive-brush', 'Compare the brush texture with the approved direction, then keep this archived for the next design pass.') }
  const earlierArchive = { ownerKey: 'retained-design', entry: archivedInput('archive-earlier-brush', 'Earlier brush studies are ready. Keep the original wording available without reopening or sending anything.') }
  api.ui.readWorkbenchInputArchive = async query => {
    savedInputArchiveCalls.push({ after: query.after ?? null })
    if (emptyInputHistory) return { entries: [], nextCursor: null }
    return query.after ? { entries: [earlierArchive], nextCursor: null } : { entries: [firstArchive], nextCursor: 'earlier-saved-inputs' }
  }
  useAppStore.setState(state => ({
    agentNames: { ...state.agentNames, [capturedSession]: agentName },
    agentComposerDrafts: {
      'original-region': 'Refine the launch composition with a quieter brush and a clearer reading rhythm.\n\nKeep the final copy calm, spacious and precise.',
      'survey-region': '@/workspace/.agentmux/pasted/brush-reference.png\nCompare this reference with the latest saved direction and preserve the attachment.',
      'orphan-saved-input': '继续'
    },
    agentSteerQueues: { ...state.agentSteerQueues, 'retained-design': [{ operationId: 'queued-brush-review', text: 'Queue the brush review for an explicit later send; reading it here must not deliver anything.', status: 'deferred', archived: true, awaitingExplicitSend: true,
      directInputControl: { kind: 'agent', hostId: 'local', agentSessionId: 'retained-design', run: { runId: 'retained-original-run' } } }] }
  }))
}
let preserved
window.appearanceProof = {
  knownInputContext: () => knownInputContext,
  savedInputHistoryPhrases: () => JSON.parse(localStorage.getItem(WORKBENCH_USER_STATE_KEY) ?? 'null')?.state?.inputHistoryBlockedPhrases ?? null,
  isolateSingleRecord() {
    emptyInputHistory = true
    useLauncherState.setState({ drafts: {} })
    useAppStore.setState({ agentComposerDrafts: {}, agentSteerQueues: {} })
  },
  inputHistoryCalls: () => inputHistoryCalls.slice(),
  savedInputArchiveCalls: () => savedInputArchiveCalls.slice(),
  settings: requestDesktopSettingsNavigation,
  selectionPreferences() { return useAppStore.getState().config.focus },
  remember() { preserved = useAppStore.getState() },
  seedSpacePlus() {
    const state = useAppStore.getState()
    const f = spaceNewTabFixture({ ...state.config, workspaces: [root, ...state.config.workspaces.filter(item => item.id !== root.id)] }, sample, 'registered-source')
    useAppStore.setState({ ...f.state, mainSurface: 'workbench', retainedSpatialFocus: null,
      mountedSpaceInputs: { [spaceMountKey(f.target.reference)]: { target: f.target } } })
    return f.state.workbenchSpaceSelection
  },
  spacePlusFacts() {
    const state = useAppStore.getState(), selection = state.workbenchSpaceSelection
    const tab = state.tabs[selection?.tabId]
    return { selection, tabIds: Object.keys(state.tabs).sort(), surface: tab?.regions[selection?.regionId]?.kind, source: tab?.source ?? null,
      topbar: Boolean(document.querySelector('header.topbar')), launcher: Boolean(document.querySelector('.pane-body__region[data-active=true] .launch-surface')) }
  },
  seedSavedHistory() {
    const now = Date.now(), day = 86_400_000
    const saved = (sessionId, name, focusedAt, workspace = root) => ({
      sessionId, focusedAt,
      identity: {
        name, kind: 'agent', providerId: 'codex', hostId: workspace.hostId, workspacePath: workspace.path,
        project: { id: workspace.id, name: workspace.name },
        ...(workspace.branch ? { branch: workspace.branch } : {})
      }
    })
    const anotherHost = { ...root, hostId: 'proof-other-device' }
    const archive = { ...root, id: 'archived-project', name: 'Archived design notes', path: root.path + '-archived' }
    const history = [
      saved('alpha-working', 'Previous task name, now current', now - 120_000),
      saved('saved-layout-review', 'Review the original project layout', now - 240_000, { ...root, branch: 'interface' }),
      saved('retained-design', 'Preserve the original conversation while reviewing the workspace', now - 7 * day),
      saved('saved-routing-investigation', 'Independent routing investigation', now - 6 * day),
      saved('retained-design', 'Same-named project on a different device', now - 180_000, anotherHost),
      saved('saved-archived-project', 'Read the old design decision', now - 10 * day, archive)
    ]
    useAppStore.setState(state => ({ agentFocus: { ...state.agentFocus, execution: { ...state.agentFocus.execution, history } } }))
  },
  copiedInputs, collectionKey,
  projectAddress(id) { const matches=arranged.config.workspaces.filter(p=>p.id===id);if(matches.length!==1)throw Error('Exact original fixture Project required');return formatSpaceAddress({spaceId:folderSpaceFacts(matches[0]).space.spaceId}) },
  taskReference(regionId) { return parseFocusHandoffNote(useAppStore.getState().agentComposerNotes[regionId]) },
  async addTopicCollection() {
    const state = useAppStore.getState(), saved = await api.spatial.read()
    const directoryPath = scratch.path + '/category--writing'
    const writing = { ...category, categoryId: '22222222-2222-4222-8222-222222222222', title: 'Writing',
      directoryPath, spaceId: directoryIdentity(scratch.hostId, directoryPath) }
    const zoneId = homeZoneId(topicBinding(originalTopic).spaceId), binding = state.spaceZoneBindings[zoneId]
    const spaceZoneBindings = { ...state.spaceZoneBindings, [zoneId]: { ...binding, relations: { ...binding.relations, [writing.spaceId]: true } } }
    const graph = desktopSpatialGraph({ ...state, topicCategories: [...state.topicCategories, writing], spaceZoneBindings },
      await api.scratch.listTopics(scratch.id), saved.graph)
    await api.spatial.commit({ expectedRevision: saved.revision, graph })
    await state.refreshSpatialState()
    const host = state.config.hosts.find(item => item.id === scratch.hostId)
    return { writing, zoneId, hostLabel: host.label ?? host.id, memberSessions: state.sessions.filter(session => session.workspacePath === originalTopic.directoryPath).map(session => session.id) }
  },
  withdrawTopicPaths() {
    const { scratchTopicSnapshots } = useAppStore.getState()
    const snapshot = scratchTopicSnapshots[scratch.id]
    const topics = snapshot.topics.map(topic => ({ ...topic, physicalDirectoryPath: undefined }))
    useAppStore.setState({ scratchTopicSnapshots: { ...scratchTopicSnapshots, [scratch.id]: { ...snapshot, topics } } })
  },
  discussionFacts() {
    const state = useAppStore.getState()
    return { activeWorkspaceId: state.activeWorkspaceId, savedMote: useLauncherState.getState().moteTopicId,
      originalDraft: state.agentComposerDrafts['alpha-working'], originalTabsPreserved: Object.entries(preserved.tabs).every(([id, tab]) => state.tabs[id] === tab),
      registered: topicCreations.map(({ topicId }) => ({
        topic: state.scratchTopicSnapshots[scratch.id]?.topics.find(topic => topic.id === topicId),
        binding: Object.values(state.spaceZoneBindings).find(binding => binding.topicId === topicId)
      })),
      category, memberSessions, memberTopics, topicCreations, scratchId: scratch.id, topicsRoot: scratch.path,
      launchers: Object.values(state.tabs).flatMap(tab => Object.values(tab.regions).filter(region => region.kind === 'launcher').map(region => ({
        tabId: tab.id, regionId: region.regionId, workspaceId: region.workspaceId, topicId: tab.topicId, zoneId: tab.space?.zoneId,
        binding: state.spaceZoneBindings[tab.space?.zoneId], prompt: state.agentComposerDrafts[region.regionId] ?? '', note: state.agentComposerNotes[region.regionId] ?? ''
      }))), controls: window.filterProof.facts().calls }
  },
  selection() { return useAppStore.getState().workbenchSpaceSelection },
  preservation() { const state = useAppStore.getState(); return { sameTabs: state.tabs === preserved.tabs, sameLayouts: state.layouts === preserved.layouts,
    sameDrafts: state.agentComposerDrafts === preserved.agentComposerDrafts, sameQueues: state.agentSteerQueues === preserved.agentSteerQueues,
    sameRuns: state.sessions.every(session => session.control.run === preserved.sessions.find(original => original.id === session.id)?.control.run),
    controls: window.filterProof.facts().calls } },
  debug() { const state = useAppStore.getState(), catalog = workbenchSelectionCatalog(state), contexts = createFocusProjectionSelector()(state, true, 'metadata', true).contexts; return { contexts: contexts.map(context => ({ id: context.id, hostId: context.hostId, control: context.control })), identities: [...createFocusContextIdentitySelector()(catalog, state.tabs, contexts, state.config, state.layouts, agentRegionExecution, agentRegionLocationsKnown(), currentCoreSpatialGraph()).placements], known: agentRegionLocationsKnown(), bindings: agentRegionLocationBindings(), catalog: workbenchSelectionCatalog(state), error: state.error, warning: state.workbenchSaveWarning } },
  calls, enter: () => useAppStore.setState({ mainSurface: 'agents', focusView: 'list' }),
  theme: appAppearance => useAppStore.setState(state => ({ config: { ...state.config, appearance: { ...state.config.appearance, appAppearance } } })),
  failSave(value) { saveFailure = value },
  async finishUnknown() { pending.get('unknown-image')?.({ kind: 'directory', icon: null }) },
  facts() { const state = useAppStore.getState(); return { mainSurface: state.mainSurface, focusView: state.focusView, organizationPreferences: state.config.focus?.zonePresentations ?? [], calls: [...calls], groups: [...document.querySelectorAll('[data-project-group-key]')].map(group => ({ key: group.dataset.projectGroupKey,
    entries: group.querySelectorAll('.focus-project-preferences__trigger').length, branches: group.querySelectorAll('[data-lane-id]').length, zones: new Set([...group.querySelectorAll('[data-focus-zone-id]')].map(element => element.dataset.focusZoneId)).size, watermarks: group.querySelectorAll('[data-project-watermark]').length })) } }
}
if (takeoverRecipients) {
  const requests = { openAgent: 0, takeovers: 0, creation: 0 }
  const observe = (owner, key) => {
    const original = owner[key]
    owner[key] = (...args) => { requests[key]++; return original.call(owner, ...args) }
  }
  observe(api.spatial, 'openAgent')
  observe(api.sessions, 'takeovers')
  observe(api.sessions, 'creation')
  window.appearanceProof.takeoverRecipients = () => ({
    accepted: takeoverRecipients.accepted(agentRegionLocationBindings()),
    targets: takeoverRecipients.targets.map(({ sourceId, name, initialPrompt, address }) => ({ sourceId, name, initialPrompt, address })),
    requests: { ...requests },
    draft: useAppStore.getState().agentComposerDrafts['alpha-working'],
    selection: useAppStore.getState().workbenchSpaceSelection
  })
}
