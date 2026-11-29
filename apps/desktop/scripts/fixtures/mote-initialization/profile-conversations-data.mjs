import { DEFAULT_MOTE_BEHAVIOR, serializeMoteBehaviorDocument, serializeMoteQuickMode } from '@agentmux/host/mote-model'
import { conversationRevision, parseConversationReadPage, projectConversationTimeline } from '@agentmux/core/conversation'
import { parseAgentTakeoverProvenance } from '@agentmux/core/agent-takeover'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'

const originalConversations = [
  { sessionId: 'mote-primary', tabId: 'profile-main-tab', regionId: 'profile-main-region', title: 'Plan the launch review' },
  { sessionId: 'mote-neighbor', tabId: 'profile-research-tab', regionId: 'profile-research-region', title: 'Research · Compare source notes and reconcile the unresolved evidence before the launch review' },
  { sessionId: 'custom-mote', tabId: 'profile-writing-tab', regionId: 'profile-writing-region', title: 'Writing · Prepare the handoff' }
]
const internalThreads = new URLSearchParams(location.search).has('profile-threads')
const [main, research, writing] = originalConversations
const sources = { sessionId: 'mote-source-index', tabId: 'profile-source-index-tab', regionId: 'profile-source-index-region', title: 'Index original citations' }
const archive = { sessionId: 'mote-archive', tabId: 'profile-archive-tab', regionId: 'profile-archive-region', title: 'Archive meeting notes' }
export const conversations = internalThreads ? [...originalConversations, sources, archive] : originalConversations
const runtimeId = 'private-profile-runtime'
const originalProject = 'Launch research'
const otherProject = 'Partner planning'
export const profileEvidence = {
  intro: 'I help you turn open questions into decisions you can explain.',
  custom: 'Keep the first round small and cite the original decisions.',
  memory: 'The launch checklist lives with the original project notes.',
  note: 'Launch review notes',
  noteBody: 'Check the sources before opening the launch review.',
  goal: 'Confirm the first launch review',
  schedule: 'Review the launch checklist',
  scheduleId: 'private-original-launch-review',
  mainReply: 'Let’s agree on the open questions before we share the launch review.',
  reply: 'The original research compared the two source notes.',
  writingReply: 'The original handoff is ready to read.',
  draft: 'Can we agree on the review criteria before sharing the launch checklist?',
  memberDraft: 'Could you include the original source notes with the research handoff?',
  threads: internalThreads ? { originalProject, otherProject,
    sourcesReply: 'I kept the original citations together with the notes they support.',
    archiveReply: 'The meeting notes are ready to archive.' } : null
}
const initializationTab = 'original-initialization-tab', groupId = 'original-initialization-group'

export function profileSources({ api, scratch, absolute, topicId, spaceId, zoneId, now, active, promotions }) {
  const reference = { hostId: scratch.hostId, sessionId: main.sessionId, displayWorkspaceId: scratch.id,
    groupId, tabId: main.tabId, regionId: main.regionId }
  const goal = { id: 'private-profile-goal', title: profileEvidence.goal, description: 'Compare the original launch criteria.',
    sessionIds: [main.sessionId], assigneeSessionIds: [], supervisorSessionId: null, participations: [],
    status: 'in_progress', priority: 'normal', projectId: null, projectName: null, executorId: null,
    tags: [], plannedStartAt: null, targetAt: null, parentDemandId: null, activities: [], decisions: [], createdAt: now, updatedAt: now,
    contentRefs: [{ hostId: scratch.hostId, workspaceId: scratch.id, zoneId }] }
  const schedule = { hostId: scratch.hostId, agentSessionId: main.sessionId, providerId: 'codex', workspacePath: absolute,
    loopId: profileEvidence.scheduleId, creationOperationId: 'private-profile-schedule-creation', futureIntentId: 'private-profile-schedule-intent',
    revision: 1, everyMs: 3600000, intervalMs: 3600000, status: 'active', prompt: profileEvidence.schedule, nextCheckAt: now + 3600000 }
  const receipt = (item, sourceId, project, destinationSpaceId, destinationTopicId) => ({
    createOperationId: 'private-profile-create-' + item.sessionId,
    takeover: parseAgentTakeoverProvenance({
      nature: 'promotion',
      source: { hostId: scratch.hostId, runtimeId, agentSessionId: sourceId, run: { runId: 'original-run-' + sourceId },
        organization: { kind: 'project', reference: { runtimeId, spaceId: 'original-project-' + sourceId },
          organizationId: sourceId, title: project } },
      destination: { owner: { runtimeId }, address: { spaceId: destinationSpaceId, zoneId,
        workspaceId: scratch.id, displayWorkspaceId: scratch.id, groupId, tabId: item.tabId, regionId: item.regionId },
        organization: { kind: 'mote', reference: { runtimeId, spaceId: destinationSpaceId },
          organizationId: destinationTopicId, title: 'Launch review Mote' } }
    })
  })
  const promotion = internalThreads ? receipt(research, 'project-worker', originalProject, spaceId, topicId) : null
  const wrongDestination = internalThreads ? receipt(archive, 'project-reader', otherProject, spaceId + '-other', topicId + '-other') : null
  const spawn = parent => ({ createOperationId: 'private-profile-child-of-' + parent.sessionId,
    createdBy: { owner: { kind: 'local' }, agentSessionId: parent.sessionId, run: { runId: 'original-run-' + parent.sessionId } } })
  const originalCreations = { [archive.sessionId]: wrongDestination, [sources.sessionId]: spawn(writing), [writing.sessionId]: spawn(research) }
  const session = value => {
    const member = active() && conversations.find(item => item.sessionId === value?.id)
    if (!member) return value
    const observed = { ...value, workspacePath: absolute, executorId: 'cck3' }
    if (!internalThreads) return observed
    const creation = (member === research && promotions() ? promotion : originalCreations[member.sessionId]) ?? undefined
    const status = member === archive ? { state: 'done', source: 'native-hook', observedAt: now } : observed.status
    return { ...observed, creation, status }
  }
  const extra = (template, item) => ({ ...template, id: item.sessionId,
    control: { ...template.control, agentSessionId: item.sessionId, run: { runId: 'original-run-' + item.sessionId } } })
  let spatialOwnerReads = 0
  if (internalThreads) {
    const owner = { runtimeId, ownerInstanceId: 'private-profile-owner', protocolVersion: 2, processId: null, availability: 'connected', ctxmux: null }
    api.spatial.owner = async () => { spatialOwnerReads += 1; return { owner } }
    api.sessions.owner = async () => ({ owner })
    api.moteDialogue.handson.list = async () => ({ threads: [], next: null })
    api.connections.hostingTarget = async () => ({ hostId: scratch.hostId, runtimeId })
    api.moteChat.call = async (method, input) => {
      if (method === 'space.mote.chat.inspect') return { configuration: null, operation: null }
      if (method !== 'space.mote.chat.history') throw Error('Unexpected chat operation ' + method)
      const application = { domain: 'chat.example.org', appId: 'private-review' }
      const group = input.conversationKind === 'group'
      return { generations: [{ target: input.target, application, generationId: group ? 'review-room' : 'review-direct',
        actor: { application, idType: 'open_id', userId: 'review-participant' }, externalConversationId: group ? 'review-room' : 'review-notes',
        ...(group ? { conversationKind: 'group', conversationName: 'Launch review' } : {}),
        phase: 'ready', executionHostId: scratch.hostId, agentSessionId: group ? writing.sessionId : sources.sessionId,
        createOperationId: group ? 'create-room' : 'create-notes', createdAt: now - 60000, lastActivityAt: now }], next: null }
    }
    const readDialogue = api.moteDialogue.read
    api.moteDialogue.read = async input => {
      const page = await readDialogue(input)
      if (!active() || input.kind !== 'main' || !page.main.current) return page
      const previous = { ...page.main.current, sessionId: archive.sessionId, tabId: archive.tabId, regionId: archive.regionId }
      const transition = { kind: 'manual-takeover', operationId: 'handoff-original' }
      const link = (id, sequence, reference, roleRevision, start, end, startedAt, endedAt) => ({
        kind: 'main', identity: page.main.identity, sequence, operationId: start?.operationId ?? id, associatedAt: startedAt,
        roleRevision, reference, range: 'whole-session', file: { resource: page.main.resource, revision: page.main.documentRevision },
        period: { id, roleRevision, reference, startedAt, endedAt, start, end, range: { kind: 'whole-session' } }
      })
      const handoff = now - 3600000
      return { ...page, throughSequence: 2, links: [
        link('current-period', 2, page.main.current, page.main.roleRevision, transition, null, handoff, null),
        link('archive-period', 1, previous, 'archive-role', null, transition, handoff - 86400000, handoff)
      ] }
    }
  }
  const snapshot = api.sessions.snapshot, refresh = api.sessions.refresh, attach = api.sessions.attach, recover = api.sessions.recover
  const replies = [profileEvidence.mainReply, profileEvidence.reply, profileEvidence.writingReply,
    profileEvidence.threads?.sourcesReply, profileEvidence.threads?.archiveReply]
  const timelines = Object.fromEntries(conversations.map(({ sessionId, title }, index) => {
    const item = { id: 'private-reply-' + sessionId, agentSessionId: sessionId, kind: 'assistant_message', source: 'native-hook',
      status: 'complete', title, content: replies[index], createdAt: now, updatedAt: now }
    return [sessionId, { agentSessionId: sessionId, sourceHostId: scratch.hostId, revision: 1, items: [item],
      stream: { epoch: 'private-profile-stream-' + sessionId, revision: 1, sequence: 1, origin: 'beginning', gaps: [],
        positions: [{ id: item.id, firstSequence: 1, sequence: 1, revision: conversationRevision(item) }] } }]
  }))
  api.sessions.historySources = async () => ({ sources: [], warnings: [] })
  api.sessions.messageEvents = async subject => ({ hostId: subject.hostId, participantSessionId: subject.agentSessionId,
    afterSequence: 0, latest: true, beforeSequence: null, throughSequence: 0, incarnation: 'private-profile-journal', messageId: null,
    broadcastOperationId: null, events: [], nextAfterSequence: null, nextBeforeSequence: null })
  api.sessions.snapshot = async () => {
    const result = await snapshot()
    const extras = internalThreads && active()
      ? [sources, archive].map(item => extra(result.sessions.find(value => value.id === main.sessionId), item)) : []
    return { ...result, sessions: [...result.sessions, ...extras].map(session), timelines: active() ? { ...result.timelines, ...timelines } : result.timelines }
  }
  // The actual Reader consumes the same controlled records through its public port.
  const ownsConversation = input => active() && input.hostId === scratch.hostId && Object.hasOwn(timelines, input.agentSessionId)
  const page = input => {
    const { hostId, agentSessionId } = input
    const timeline = timelines[agentSessionId]
    const projected = projectConversationTimeline({ agentSessionId, executionHostId: hostId, timeline })
    const checkpoint = { hostId, agentSessionId, sourceHostId: hostId,
      frontier: { hostId, agentSessionId, scope: projected.scope, ...(input.inputProjection ? { inputProjection: input.inputProjection } : {}),
        cuts: [{ kind: 'captured', epoch: timeline.stream.epoch, sequence: timeline.stream.sequence }] } }
    const items = [...projected.events].reverse().map(event => ({ kind: 'item',
      item: { event, records: projected.records.filter(record => event.recordIds.includes(record.id)) } }))
    return parseConversationReadPage({ hostId, agentSessionId, sourceHostId: hostId, scope: projected.scope, coverage: projected.coverage,
      ...(input.processDetails ? { processDetails: input.processDetails } : {}), order: { ...projected.order, direction: 'newest-first' },
      items, nextCursor: null, budgetBytes: input.maxBytes ?? 65536, window: { id: 'private-profile-window-' + agentSessionId, revision: 1,
        itemCount: items.length, complete: true, view: 'private-profile-view-' + agentSessionId, replay: 'private-profile-replay', checkpoint,
        outside: { older: null, newer: null }, navigation: { older: null, newer: null } } }, input)
  }
  const read = api.conversation.readAgentConversation, changes = api.conversation.readConversationChanges
  const observe = api.conversation.observeConversation, release = api.conversation.releaseConversationView
  api.conversation.readAgentConversation = async input => ownsConversation(input) ? page(input) : read(input)
  api.conversation.readConversationChanges = async input => {
    if (!ownsConversation(input)) return changes(input)
    const result = page(input)
    return { ...result, checkpoint: result.window.checkpoint, more: false }
  }
  api.conversation.observeConversation = async (input, listener) => {
    if (!ownsConversation(input)) return observe(input, listener)
    const result = page(input), closed = new AbortController()
    return { hostId: input.hostId, agentSessionId: input.agentSessionId, sourceHostId: input.hostId,
      scope: result.scope, coverage: result.coverage, closed: closed.signal, dispose() { closed.abort() } }
  }
  api.conversation.releaseConversationView = async input => ownsConversation(input)
    ? { hostId: input.hostId, agentSessionId: input.agentSessionId, sourceHostId: input.hostId, viewId: input.view, released: true }
    : release(input)
  api.sessions.refresh = async control => session(await refresh(control))
  api.sessions.attach = async control => { const result = await attach(control); return { ...result, session: session(result.session) } }
  api.sessions.recover = async control => { const result = await recover(control); return { ...result, session: session(result.session) } }
  const group = api.moteGroup.call
  api.moteGroup.call = async (method, input) => {
    if (method === 'space.mote.direct.list' && input.mote?.spaceId === spaceId) return { threads: [], nextBeforeSequence: null }
    if (method === 'space.mote.group.list' && input.moteId === spaceId) {
      if (!internalThreads) return { groups: [], nextBeforeSequence: null }
      const target = { spaceId, zoneId, expectedResource: { hostId: scratch.hostId, workspaceId: scratch.id, workspacePath: absolute } }
      const member = { moteId: spaceId, name: 'Mote', target, role: 'member', state: 'active',
        thread: { hostId: scratch.hostId, agentSessionId: archive.sessionId } }
      const group = { id: 'original-club', name: 'Launch Club', revision: 1, avatarMoteIds: [], announcement: null,
        topic: null, lastMessage: null, members: [member] }
      return { groups: [group], nextBeforeSequence: null }
    }
    return group(method, input)
  }
  const inspect = api.schedule.inspect
  api.schedule.inspect = async input => active() && input.scheduleId === schedule.loopId
    ? { schedule, executionScope: 'connected-host' } : inspect(input)
  api.schedule.list = async () => ({ schedules: active() ? [schedule] : [], executionScope: 'connected-host' })
  api.goals.execute = async request => {
    if (request.operation !== 'demand.list') throw Error('Only reading the original goals is expected')
    return { operation: 'demand.list', demands: active() ? [goal] : [] }
  }
  return {
    spatialOwnerReads: () => spatialOwnerReads,
    async storeFacts(state, includeTopology) {
      const { sessions, timelines } = await api.sessions.snapshot()
      if (!includeTopology) return { sessions, timelines, demands: { ...state.demands, [goal.id]: goal } }
      const tabs = conversations.map(({ sessionId, tabId, regionId, title }) => ({
        ...createWorkbenchTab(tabId, { kind: 'agent', regionId, workspaceId: scratch.id, phase: 'attached', sessionId }, title),
        topicId, space: { spaceId, zoneId }
      }))
      return {
        tabs: { ...state.tabs, ...Object.fromEntries(tabs.map(tab => [tab.id, tab])) },
        layouts: { ...state.layouts, [scratch.id]: createWorkspaceLayout(groupId, [initializationTab, ...tabs.map(tab => tab.id)]) },
        sessions, timelines, demands: { ...state.demands, [goal.id]: goal }
      }
    },
    files(content) {
      return {
        'topic.md': '# Mote\n\n' + profileEvidence.intro + ' I compare original sources, capture decisions, and leave a clear next step. We can start with a suggestion, a draft, or a recurring check.\n\n## Working notes\n\nKeep decisions grounded in their sources.\n',
        'BEHAVIOR.md': serializeMoteBehaviorDocument(DEFAULT_MOTE_BEHAVIOR, { engagement: 'I', information: 'N', decisions: 'F', approach: 'J', custom: profileEvidence.custom }),
        'MEMORY.md': '# Memory\n\n' + profileEvidence.memory + '\n',
        [profileEvidence.note + '.md']: '# ' + profileEvidence.note + '\n\n' + profileEvidence.noteBody + '\n',
        'Sources/source-notes.txt': 'Compare the two original sources before sharing the review.\n',
        'MOTE.md': serializeMoteQuickMode(content, { executorId: 'cck3', conversation: reference })
      }
    }
  }
}
