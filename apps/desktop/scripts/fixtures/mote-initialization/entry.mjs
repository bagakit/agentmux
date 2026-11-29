// Reuse the complete production App and its ordinary durable Store initialize.
// The shared fixture controls public ports only; it never replaces an App component.
import './storage-port.mjs'
import '../mote-shared-space-frame/entry.mjs'
import { prepareRendererUpdate, useAppStore } from '../../../src/renderer/src/store'
import { api } from '../../../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { scratchTopicsScope } from '../../../src/renderer/src/lib/scratch-topic-snapshots'
import { createWorkspaceLayout } from '@agentmux/layout'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName, parseMoteQuickMode, serializeMoteQuickMode, topicPublicCopy } from '@agentmux/host/mote-model'
import { directoryIdentity, homeZoneId } from '../../../src/shared/space-addresses'
import { initializeLauncherState, useLauncherState } from '../../../src/renderer/src/lib/launcher-state'
import { moteMainRoleRevision } from '@agentmux/core/mote-dialogue'
import { effectiveMoteQuickSave } from '@agentmux/core/mote-preferences'
import { readResolvedTheme, updateThemeSelection } from '@agentmux/client-ui/theme'
import { conversations, profileEvidence, profileSources } from './profile-conversations-data.mjs'

const query = new URLSearchParams(location.search)
const phase = query.get('phase'), restore = phase === 'initialization-restore', profileConversations = query.has('profile-conversations')
const initial = useAppStore.getState(), scratch = initial.config.workspaces.find(value => value.id === SCRATCH_WORKSPACE_ID)
const topicId = PMO_TEAMS_TOPIC_ID, root = scratchTopicDirectoryName(topicId), absolute = scratch.path + '/' + root
const spaceId = directoryIdentity(scratch.hostId, absolute), zoneId = homeZoneId(spaceId)
const dataKey = 'agentmux.private-mote-initialization-files.v1'
const files = JSON.parse(localStorage.getItem(dataKey) ?? 'null') ?? {
  [root + '/topic.md']: profileConversations ? '# Launch research and cross-team decision review with product and design\n' : '# Mote\n\nA thoughtful partner for your ideas and everyday work.\n\n## Shared context\n\nKeep decisions grounded in the original sources. Ask before changing direction.\n',
  [root + '/SOUL.md']: '# Mote\n\nA thoughtful partner. Preserve original decisions and ask before changing direction.\n',
  [root + '/MEMORY.md']: profileConversations ? '' : '# Memory\n\nNo shared notes yet.\n',
  [root + '/MOTE.md']: serializeMoteQuickMode('', { executorId: 'cck3' })
}
const calls = [], remember = () => localStorage.setItem(dataKey, JSON.stringify(files))
const digest = async value => 'sha256:' + Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), n => n.toString(16).padStart(2, '0')).join('')
const revisions = new Map(await Promise.all(Object.values(files).map(async value => [value, await digest(value)])))
const revision = value => { const result = revisions.get(value); if (!result) throw Error('Original controlled content has no revision'); return result }
const defaults = () => { const result = parseMoteQuickMode(files[root + '/MOTE.md']); if (result.status !== 'valid') throw Error('Controlled original settings invalid'); return result.defaults }
let populated = profileConversations && restore && Boolean(defaults().conversation)
const promotionKey = dataKey + '.promotion-known'
let promotionsKnown = localStorage.getItem(promotionKey) === 'true'
const timeKey = dataKey + '.profile-time'
const profileNow = Number(localStorage.getItem(timeKey)) || Date.now()
const topic = () => ({ id: topicId, kind: 'mote', ...topicPublicCopy(files[root + '/topic.md']), directoryPath: absolute, identityDirectoryPath: absolute, physicalDirectoryPath: absolute,
  topicPath: absolute + '/topic.md', collaborators: [], soul: { path: absolute + '/SOUL.md', content: files[root + '/SOUL.md'], version: revision(files[root + '/SOUL.md']) },
  quickMode: { status: 'saved', version: revision(files[root + '/MOTE.md']), defaults: defaults() } })
const resource = path => ({ hostId: scratch.hostId, workspaceId: scratch.id, workspacePath: scratch.path, zoneId, zonePath: absolute, path: root + '/' + path })
const read = path => files[path] === undefined ? { status: 'deleted' } : { status: 'read', document: { path, content: files[path], revision: revision(files[path]) } }
const listDirectory = directory => {
  const prefix = directory + '/'
  const entries = new Map()
  for (const path of Object.keys(files)) {
    if (!path.startsWith(prefix)) continue
    const tail = path.slice(prefix.length), name = tail.split('/')[0]
    entries.set(name, { path: prefix + name, name, isDirectory: tail.includes('/'), isSymlink: false, ignored: false,
      ...(populated ? { mtimeMs: profileNow } : {}) })
  }
  return [...entries.values()]
}
const readPublic = params => { if (params.expectedResource.hostId !== scratch.hostId || params.expectedResource.workspaceId !== scratch.id || params.expectedResource.workspacePath !== scratch.path || params.spaceId !== spaceId || params.zoneId !== zoneId) throw Error('Wrong original controlled Mote resource'); return { resource: resource(params.path), result: read(root + '/' + params.path) } }
api.files.readPublic = async params => readPublic(params)
api.files.read = async (workspaceId, path) => { if (workspaceId !== scratch.id) throw Error('Wrong original Workspace'); return read(path) }
api.files.listPublic = async params => {
  const owner = params.expectedResource
  if (params.zoneId !== zoneId || params.spaceId !== spaceId || params.mode !== 'directory' || params.path !== '.' ||
      owner.hostId !== scratch.hostId || owner.workspaceId !== scratch.id || owner.workspacePath !== scratch.path)
    throw Error('Expected this Mote’s original directory')
  return { resource: { ...owner, zoneId, zonePath: absolute, path: root },
    result: { status: 'directory-listed', entries: listDirectory(root), complete: true, partialReason: null } }
}
api.files.readDirectory = async (workspaceId, directory) => {
  if (!profileConversations || workspaceId !== scratch.id || (directory !== root && !directory.startsWith(root + '/'))) return []
  return listDirectory(directory)
}
api.goals.execute = async request => {
  if (request.operation !== 'demand.list') throw Error('Only reading the original goals is expected')
  return { operation: 'demand.list', demands: [] }
}
api.schedule.list = async () => ({ schedules: [], executionScope: 'connected-host' })
api.files.write = async (workspaceId, input) => {
  if (workspaceId !== scratch.id || files[input.path] === undefined) throw Error('Wrong original write')
  if (revision(files[input.path]) !== input.expectedRevision) return { status: 'conflict', observedRevision: revision(files[input.path]) }
  files[input.path] = input.content; revisions.set(input.content, await digest(input.content)); remember(); calls.push({ operation: 'write', path: input.path })
  return { status: 'written', revision: revision(input.content), content: input.content }
}
api.scratch.listTopics = async () => [topic()]
api.scratch.ensureMote = async (_workspace, id) => { if (id !== topicId) throw Error('Wrong original Mote'); return topic() }
api.scratch.readTopic = async (_workspace, id) => id === topicId ? topic() : null
api.motePreferences.read = async input => {
  const source = readPublic({ ...input.target, path: 'MOTE.md' })
  return { kind: 'quick', target: input.target, status: 'ready', source, defaults: defaults(), main: true, issue: null,
    choices: input.includeChoices === false ? null : { executors: input.includeChoices === 'locations' ? null : [{ id: 'cck3', name: 'cck3', providerId: 'codex' }, { id: 'research', name: '研究助手 · 长文整理与资料分析', providerId: 'codex' }], conversations: input.includeChoices === 'executors' ? null : [], destinations: input.includeChoices === 'executors' ? null : [] },
    maintenance: { status: 'unbound', schedule: null, issue: null } }
}
api.motePreferences.save = async input => {
  if (input.baseline.document.revision !== revision(files[root + '/MOTE.md'])) return { kind: 'quick', target: input.target, operationId: input.operationId, status: 'refused-before-write', source: null, message: 'Original settings changed' }
  files[root + '/MOTE.md'] = serializeMoteQuickMode(files[root + '/MOTE.md'], effectiveMoteQuickSave(input)); revisions.set(files[root + '/MOTE.md'], await digest(files[root + '/MOTE.md'])); remember(); calls.push({ operation: 'save-quick', operationId: input.operationId })
  return { kind: 'quick', target: input.target, operationId: input.operationId, status: 'saved', source: { resource: resource('MOTE.md'), document: read(root + '/MOTE.md').document, defaults: defaults() }, message: null }
}
api.moteDialogue.read = async input => ({ main: { target: input.target, identity: { hostId: scratch.hostId, moteId: topicId }, status: 'ready', resource: resource('MOTE.md'), documentRevision: revision(files[root + '/MOTE.md']), roleRevision: moteMainRoleRevision(defaults(), revision(files[root + '/MOTE.md'])), current: defaults().conversation ?? null, issue: null },
  links: [], incarnation: 'private-original-dialogue', throughSequence: 0, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null })
if (!restore) remember()
const cck3 = { label: 'cck3', providerId: 'codex', command: 'not-executed', args: [], env: {}, injectAgentMuxGuide: false }
const config = { ...initial.config, executors: { cck3 } }
useAppStore.setState({ config, scratchTopicSnapshots: { [scratch.id]: { scope: scratchTopicsScope(scratch), topics: [topic()], revision: 1, reading: false, error: null } },
  executorDetections: { ['local\0cck3']: { state: 'ready', input: { executorId: 'cck3', providerId: 'codex', command: cck3.command, env: {}, host: config.hosts.find(value => value.id === 'local') } } } })
if (!restore) {
  const tab = { ...createWorkbenchTab('original-initialization-tab', { kind: 'launcher', regionId: 'original-initialization-region', workspaceId: scratch.id }, 'New discussion'), topicId, space: { spaceId, zoneId } }
  useAppStore.setState({ mainSurface: 'workbench', activeWorkspaceId: scratch.id, tabs: { [tab.id]: tab }, layouts: { [scratch.id]: createWorkspaceLayout('original-initialization-group', [tab.id]) },
    workbenchSpaceSelection: { spaceId, zoneId, workspaceId: scratch.id, groupId: 'original-initialization-group', tabId: tab.id, regionId: 'original-initialization-region', topicId }, projectRailOpen: false, toolsOpen: false })
} else if (!useAppStore.getState().tabs['original-initialization-tab']) throw Error('Original durable Tab missing after actual Renderer restart')
const profile = profileConversations ? profileSources({ api, scratch, absolute, topicId, spaceId, zoneId, now: profileNow, active: () => populated, promotions: () => promotionsKnown }) : null
const fixtureWrites = []
const savedWorkspace = () => ({
  selection: useAppStore.getState().workbenchSpaceSelection,
  tabs: useAppStore.getState().tabs, layouts: useAppStore.getState().layouts,
  agentDrafts: useAppStore.getState().agentComposerDrafts, drafts: useLauncherState.getState().drafts
})
let inputAtEntry
if (profile) {
  await initializeLauncherState()
  inputAtEntry = structuredClone(savedWorkspace())
  if (restore) {
    if (!populated || conversations.some(item => inputAtEntry.tabs[item.tabId]?.regions[item.regionId]?.sessionId !== item.sessionId))
      throw Error('Original controlled Workface must hydrate before fixture use')
    useAppStore.setState(await profile.storeFacts(useAppStore.getState(), false))
  }
}
await useAppStore.getState().openScratchTopic(topicId, scratch.id)
window.moteInit = { ready: true, phase, facts: () => {
  const state = useAppStore.getState()
  return { tabs: state.tabs, layouts: state.layouts, selection: state.workbenchSpaceSelection, drafts: useLauncherState.getState().drafts, files, calls: [...window.sharedFrameProof.facts().calls, ...calls], errors: window.sharedFrameSetup.errors,
    profilePage: document.querySelector('[data-mote-page]')?.getAttribute('data-mote-page'), theme: readResolvedTheme().mode }
}, theme: value => { const result = updateThemeSelection({ ...config.appearance, appAppearance: value }); if (!result.applied) throw Error(result.reason) } }
if (profile) window.moteProfileConversations = {
  conversations, evidence: profileEvidence, inputAtEntry, spatialOwnerReads: profile.spatialOwnerReads,
  tools: () => {
    const state = useAppStore.getState()
    return { open: state.toolsOpen, projectRailOpen: state.projectRailOpen, collapsed: state.explorerCollapsed[scratch.id], selected: state.workspaceTool }
  },
  facts: () => ({ ...savedWorkspace(), fixtureWrites: [...fixtureWrites], main: defaults().conversation,
    controls: useAppStore.getState().sessions.filter(session => conversations.some(item => item.sessionId === session.id)).map(session => session.control) }),
  flush: () => prepareRendererUpdate('quit'),
  async persistedDrafts() {
    const bytes = await api.ui.readWorkbenchState()
    const saved = JSON.parse(bytes ?? 'null')
    const launcher = saved?.desktopFragments?.launcher
    return { agentDrafts: saved?.state?.agentComposerDrafts ?? null, drafts: launcher ? JSON.parse(launcher).state.drafts : null }
  },
  showReviewRequest() {
    const id = conversations[1].sessionId
    useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id !== id ? session : {
      ...session, pendingInteraction: { kind: 'permission', id: 'review-notes', agentSessionId: id, title: 'Review the source notes',
        options: [{ id: 'once', label: 'Allow once', kind: 'allow-once' }],
        evidence: { source: 'native-hook', observedAt: Date.now(), run: session.control.run, hookReceiptId: 'review-notes' } }
    }) }))
  },
  loseMetadata() {
    api.scratch.listTopics = async () => { throw Error('Original directory unavailable') }
    useAppStore.setState(state => {
      const snapshot = state.scratchTopicSnapshots[scratch.id]
      const topics = snapshot.topics.map(item => item.id === topicId ? { ...item, readError: 'Original metadata unavailable' } : item)
      return { scratchTopicSnapshots: { ...state.scratchTopicSnapshots, [scratch.id]: { ...snapshot, topics } } }
    })
  },
  async observePromotion() {
    promotionsKnown = true
    localStorage.setItem(promotionKey, 'true')
    useAppStore.setState(await profile.storeFacts(useAppStore.getState(), false))
  },
  async populate() {
    if (restore || populated) throw Error('The original controlled data may only be seeded once in the first process')
    for (const [file, content] of Object.entries(profile.files(files[root + '/MOTE.md']))) {
      files[root + '/' + file] = content
      revisions.set(content, await digest(content))
    }
    remember()
    localStorage.setItem(timeKey, String(profileNow))
    populated = true
    const original = await profile.storeFacts(useAppStore.getState(), true)
    useAppStore.setState(state => ({ ...original,
      workspaceFileRevisions: { ...state.workspaceFileRevisions, [scratch.id]: (state.workspaceFileRevisions[scratch.id] ?? 0) + 1 }
    }))
    fixtureWrites.push('controlled-original-files-and-tab-placements')
    await useAppStore.getState().openScratchTopic(topicId, scratch.id)
  }
}
