import '../mote-cooperation/entry'
import { addTab, moveTabToNewGroup } from '@agentmux/layout'
import { addWorkbenchRegion, createWorkbenchTab, renameWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import { requestPmoTeamsTopicFloatingOpen, requestPmoTeamsTopicFloatingClose } from '../../../src/renderer/src/lib/pmo-teams-topic-floating'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName, serializeMoteQuickMode } from '@agentmux/host/mote-model'
import { directoryIdentity, homeZoneId } from '../../../src/shared/space-addresses'
import type { MoteDialoguePage, MoteDialogueLink } from '@agentmux/core/mote-dialogue'
import type { AgentMuxRpcParams, AgentMuxRpcResult } from '@agentmux/core'
import type { MoteGroupClientMethod } from '../../../src/shared/contracts'
import { moteDirectCapture } from '../../../../../packages/client-ui/test/fixtures/mote-direct'

const initial = useAppStore.getState(), workspace = initial.config!.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)!
const original = (window as any).moteCooperationCapture
const captureAt = Date.now()
const topic = initial.scratchTopicSnapshots[workspace.id]!.topics!.find(topic => topic.id === PMO_TEAMS_TOPIC_ID)!
const spaceId = directoryIdentity(workspace.hostId, topic.directoryPath), zoneId = homeZoneId(spaceId)
const target = { spaceId, zoneId, expectedResource: { hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path } }
const reference = { hostId: 'local', sessionId: 'mote-primary', displayWorkspaceId: workspace.id, groupId: 'original-mote-group', tabId: 'mote-primary-tab', regionId: 'mote-primary-region' }
const identity = { hostId: workspace.hostId, moteId: topic.id }, calls: { method: string; input?: unknown }[] = []
let unbound = new URLSearchParams(location.search).has('initialUnbound'), unavailable = false, delay = false
const releaseNative: (() => void)[] = []
const originalReader = api.conversation.readAgentConversation
const query = new URLSearchParams(location.search)
if (query.has('nativeGroups')) {
  const originalRead = api.files.read
  api.files.read = async (workspaceId, path) => workspaceId === workspace.id && path.endsWith('/SOUL.md')
    ? { status: 'read', document: { path, content: '# 原自我设定\n\n保持原对话与工作的上下文。\n', revision: 'sha256:' + 'b'.repeat(64) } }
    : originalRead(workspaceId, path)
}
if (query.has('directThreads')) {
  const direct = moteDirectCapture(target, captureAt)
  const original = api.moteGroup.call
  api.moteGroup.call = async <M extends MoteGroupClientMethod>(method: M, input: AgentMuxRpcParams<M>): Promise<AgentMuxRpcResult<M>> => {
    calls.push({ method, input })
    if (method === 'space.mote.direct.list') return (('includeLastAssignment' in input && input.includeLastAssignment) ? direct.assignments : direct.list) as AgentMuxRpcResult<M>
    if (method === 'space.mote.group.list') return { groups: [], nextBeforeSequence: null } as AgentMuxRpcResult<M>
    if (method === 'space.mote.direct.inspect' && 'threadId' in input) return direct.inspect(input.threadId, 'messageId' in input ? input.messageId : undefined,
      'replyToMessageId' in input ? input.replyToMessageId : undefined) as AgentMuxRpcResult<M>
    if (method === 'space.mote.direct.image.read' && 'imageOperationId' in input) return direct.image(input) as AgentMuxRpcResult<M>
    return original(method, input)
  }
}
if (query.has('initialDelay')) delay = true
api.conversation.readAgentConversation = async input => {
  calls.push({ method: 'conversation.read', input })
  if (delay && input.agentSessionId === reference.sessionId) await new Promise<void>(resolve => { releaseNative.push(resolve) })
  return originalReader(input)
}
const work: Extract<MoteDialogueLink, { kind: 'work' }> = { kind: 'work', sequence: 1, identity, operationId: 'original-dispatch-association', associatedAt: 2,
 eventId: 'original-work-event', mainRoleRevision: 'original-main-role', main: { hostId: 'local', agentSessionId: reference.sessionId },
 origin: { hostId: 'local', messageId: 'original-dispatch', threadId: 'original-work-thread', senderSessionId: reference.sessionId, recipientSessionId: 'mote-neighbor', createdAt: captureAt - 3_600_000 } }
const page = (): MoteDialoguePage => ({ main: { target, identity, status: 'ready', resource: null, documentRevision: 'sha256:' + 'a'.repeat(64), roleRevision: 'original-main-role', current: unbound ? null : reference, issue: null },
 links: [work], incarnation: 'original-associations', throughSequence: 1, next: null, coverage: 'linked-sources-only', sourceStatus: 'read', sourceIssue: null })
const handoff = { kind: 'manual-takeover', operationId: 'original-role-handoff' } as const
const oldReference = { ...reference, sessionId: 'mote-neighbor', tabId: 'mote-neighbor-tab', regionId: 'mote-neighbor-region' }
function historyPeriod(id: string, sequence: number, originalReference: typeof reference, roleRevision: string,
  start: typeof handoff | null, end: typeof handoff | null, startedAt: number): Extract<MoteDialogueLink, { kind: 'main' }> {
  return { kind: 'main', sequence, identity, operationId: id + '-link', associatedAt: startedAt, roleRevision, reference: originalReference, range: 'whole-session',
    file: { resource: { ...target.expectedResource, zoneId, zonePath: topic.directoryPath, path: scratchTopicDirectoryName(topic.id) + '/MOTE.md' }, revision: 'original-file' },
    period: { id, roleRevision, reference: originalReference, start, end, startedAt, endedAt: end ? startedAt + 3_600_000 : null, range: { kind: 'whole-session' } } }
}
api.moteDialogue.read = async input => {
  calls.push({ method: 'dialogue.read', input })
  if (unavailable) throw Error('原主角色暂未确认，已读对话与草稿保留。')
  const value = page()
  if (!query.has('mainHistory')) return input.kind === 'main' ? { ...value, links: [] } : value
  const current = historyPeriod('current-main', 4, reference, 'original-main-role', handoff, null, captureAt - 900_000)
  const previous = historyPeriod('previous-main', 2, oldReference, 'previous-main-role', null, handoff, captureAt - 4_500_000)
  const earlier = historyPeriod('earlier-main', 1, oldReference, 'older-main-role', null, null, captureAt - 86_400_000)
  const all = input.kind === 'main' ? [current, previous, earlier] : input.kind === 'work' ? [{ ...work, sequence: 3 }] : [current, { ...work, sequence: 3 }, previous, earlier]
  const throughSequence = current.sequence
  const first = input.cursor ? [earlier] : all.slice(0, -1)
  const links = input.kind === 'work' ? all : first
  const next = !input.cursor && input.kind !== 'work' ? { identity, incarnation: value.incarnation!, selection: JSON.stringify([input.kind ?? null, null, null]), throughSequence, beforeSequence: links.at(-1)!.sequence } : null
  return { ...value, links, throughSequence, next }
}
api.moteDialogue.inspectRecovery = async input => { calls.push({ method: 'recovery.inspect', input }); return { operation: null } }
api.moteDialogue.ensureRecovery = async input => { calls.push({ method: 'recovery.ensure', input }); if (query.has('initialDelay')) throw Error('原 Agent 恢复结果尚未确认；历史与输入仍保留，可核对原操作。'); return { operation: { operationId: input.operationId, agentSessionId: input.reference.sessionId, trigger: 'manual', previousRun: input.expectedRun, policy: {}, admittedAt: 1, observedAt: 1, rechecks: 0, kind: 'reattachable', reason: 'original-fixture-run-live', evidence: { kind: 'run-alive', observedAt: 1 }, moteMainEntry: { target: input.target, reference: input.reference, expectedRoleRevision: input.expectedRoleRevision } } } as any }
api.motePreferences.read = async input => ({ target: input.target, kind: 'quick', status: 'ready',
 source: { resource: { ...target.expectedResource, zoneId, zonePath: topic.directoryPath, path: scratchTopicDirectoryName(topic.id) + '/MOTE.md' }, result: { status: 'read', document: { path: scratchTopicDirectoryName(topic.id) + '/MOTE.md', content: serializeMoteQuickMode('', unbound ? {} : { conversation: reference }), revision: 'sha256:' + 'a'.repeat(64) } } },
 defaults: unbound ? {} : { conversation: reference }, choices: { executors: [], conversations: [], destinations: [] }, main: true, maintenance: { status: 'unbound', schedule: null, issue: null }, issue: null }) as any
api.sessions.dispatch = async (_target, messageId) => {
 if (messageId !== work.origin.messageId) throw Error('Unknown original dispatch')
 return { hostId: 'local', dispatch: { sourceMessageId: work.origin.messageId, ownerAgentSessionId: reference.sessionId, workerAgentSessionId: work.origin.recipientSessionId, threadId: work.origin.threadId, openedAt: work.origin.createdAt!, originAwaits: true, events: [] },
 source: { envelope: { ...work.origin, body: '补齐 Mote 的产品体验，并核对原会话恢复' } }, replies: [{ envelope: { messageId: 'original-worker-report', threadId: work.origin.threadId, senderSessionId: work.origin.recipientSessionId, recipientSessionId: reference.sessionId, createdAt: work.origin.createdAt! + 60000, body: '主对话和 Threads 已分开，接下来核对实际入口和原会话。' } }], identityDiagnostics: [] } as any
}
const seedTopics = () => useAppStore.setState(state => ({ scratchTopicSnapshots: Object.fromEntries(Object.entries(state.scratchTopicSnapshots).map(([id, value]) => [id, { ...value, revision: value.revision + 1,
 topics: value.topics?.map(item => item.id === topic.id ? { ...item, quickMode: { status: 'saved' as const, version: 'original-file-' + String(unbound), defaults: unbound ? {} : { conversation: reference } } } : item) }])) }))
useAppStore.setState({ projectRailOpen: true, sessions: initial.sessions.map(session => session.id === reference.sessionId && query.has('initialDelay') ? { ...session, processState: 'exited' } : session) })
seedTopics()
requestPmoTeamsTopicFloatingClose({ restoreFocus: false }); requestPmoTeamsTopicFloatingOpen({ targetTopicId: topic.id })
Object.assign(window, { moteDiscussionCapture: { ready: true, captureAt, facts: () => ({ ...original.facts(), calls, nativeDelayed: delay, mainUnbound: unbound }),
 release() { delay = false; for (const release of releaseNative.splice(0)) release() },
 unbound() { unbound = true; seedTopics(); requestPmoTeamsTopicFloatingClose({ restoreFocus: false }); requestPmoTeamsTopicFloatingOpen({ targetTopicId: topic.id }) },
 unavailable() { unavailable = true; seedTopics() },
 seedOriginalLocations(regions: boolean) {
   const title = regions ? '核对跨客户端续接、原工作草稿、派工回执和待确认的原空间位置，继续整理验证材料' : '核对跨客户端续接和原工作草稿'
   const tab = renameWorkbenchTab(initial.tabs['mote-neighbor-tab']!, title)
   const source = tab.regions['mote-neighbor-region']!
   if (source.kind !== 'agent') throw Error('The original worker Region must be an Agent')
   const regionId = 'original-work-second-region', surface = { ...source, regionId }
   const groupId = regions ? reference.groupId : 'original-work-second-group'
   const next = regions ? addWorkbenchRegion(tab, source.regionId, 'right', surface)
     : { ...createWorkbenchTab('original-work-second-tab', surface, tab.name), topicId: tab.topicId }
   const originalLayout = initial.layouts[workspace.id]!
   const layout = regions ? originalLayout : moveTabToNewGroup(addTab(originalLayout, reference.groupId, next.id), next.id,
     reference.groupId, reference.groupId, 'right', groupId)
   useAppStore.setState({ tabs: { ...initial.tabs, [tab.id]: tab, [next.id]: next }, layouts: { ...initial.layouts, [workspace.id]: layout } })
   return { title, selection: { workspaceId: workspace.id, groupId, tabId: next.id, regionId } }
 },
 longNames() { original.longNames() },
 longInviteNames() {
  const prefix = '跨端协作研究与可靠性验证：', snapshot = useAppStore.getState().scratchTopicSnapshots[workspace.id]
  if (!snapshot?.topics) throw Error('Expected the original Topic candidates')
  const topics = snapshot.topics.flatMap(item => {
   if (item.id !== 'launcher:reviewer') return [item]
   const peerId = 'launcher:reviewer-evidence-peer', directoryPath = workspace.path + '/' + scratchTopicDirectoryName(peerId)
   return [{ ...item, title: prefix + '原上下文接续' }, { ...item, id: peerId, title: prefix + '跨客户端证据', directoryPath,
    topicPath: directoryPath + '/topic.md', soul: { ...item.soul!, path: directoryPath + '/SOUL.md' } }]
  })
  useAppStore.setState(state => ({ scratchTopicSnapshots: { ...state.scratchTopicSnapshots,
   [workspace.id]: { ...snapshot, revision: snapshot.revision + 1, topics } } }))
 }, theme: original.theme,
 restore() { unbound = false; unavailable = false; original.restore(); seedTopics(); requestPmoTeamsTopicFloatingClose({ restoreFocus: false }); requestPmoTeamsTopicFloatingOpen({ targetTopicId: topic.id }) }
} })

if (query.has('nativeGroups')) await import('./native-groups-source').then(module => module.connectGroupFixture(target))
if (query.has('linkedMote')) await import('./linked-mote-source').then(module => module.connectLinkedMoteFixture())

if (query.has('handson')) await import('./handson-source').then(module => module.connectHandsonFixture(target))
