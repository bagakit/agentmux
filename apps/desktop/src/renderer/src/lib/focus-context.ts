import { speakerOfUserMessage } from '@agentmux/client-ui/conversation-speaker'
import { capturedDirectMessage, type ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { focusClipCues, focusPeerExcerpt, EMPTY_CLIP_CUES, type FocusClipCue, type FocusFrameSource } from './focus-work-clips'
import { agentStatusRefreshAt } from './agent-status-decay'
import { changedTimelineIds } from './session-timeline-patch'
import { sessionPresentationReplacementPosition } from './session-presentation'
import { COLLECTED_REPLY_TITLE } from '@agentmux/client-ui/conversation-sources'
import { shallow } from 'zustand/shallow'
import { sameAgentControl } from './agent-menu-target'
import { type AgentConversationRecord, projectConversationSummary } from '@agentmux/core/conversation'
import { scratchTopicsForConfig } from './scratch-topic-snapshots'
import type { AgentTimelineItem, DesktopAgentTimelineSnapshot as AgentTimelineSnapshot } from '../../../shared/contracts'
import { isAgentActivityStatusSource } from '@agentmux/core/agent-status'
import { directoryPromptText } from '@agentmux/core/session-directory'
import type { AgentSessionNameMetadata, AgentWorkPlacement, AppConfig, SessionHistoryDescriptor, SessionSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { type ScratchTopicSnapshot, scratchTopicIdFromWorkspacePath } from '@agentmux/host/mote-model'
import { focusLaneForSession, type AgentFocusLane } from './agent-focus'
import { scratchTopicsForWorkspace, type ScratchTopicsSnapshot } from './scratch-topic-snapshots'
import { agentDisplayName, workspaceForSession } from './workbench-tabs'
import { firstPromptFromTimeline, resolveAgentPresentationName, type AgentDisplayLabelProvenance, type AgentPresentationNameSource } from '@agentmux/client-ui/display-name'
import { nameTargetKey } from '@agentmux/core/spatial-graph'
import { clampStep } from '@agentmux/client-ui/activity-step-summary'
import { sessionRecentActivity } from './session-recency'
import { agentStateEnteredAt } from './agent-state-time'
import { launcherTimelineRecap, type LauncherRecap } from '@agentmux/client-ui/conversation-recap'
import { originalTimelineTimes, timelineBelongsToHost, timelineSummaryItems } from './captured-timeline-presentation'
import { activitySourceConflict, observedNativeSubagents, observeAgentSession } from './agent-observation'
import { focusNativeSubagents, type FocusNativeSubagents } from './focus-native-subagents'
import { agentTaskStateTime } from '@agentmux/core/agent-time'
import { needsYou, focusTaskPresentation, focusRecoveryState, activityObservationPresentation } from '@agentmux/client-ui/agent-presentation'
import type { AgentMuxAgentRecoveryPresentation } from '@agentmux/core/control'
import type { AgentObservation } from '@agentmux/core/agent-status'
import { agentContinuityDetail } from './continuity-presentation'
import { nativeActivityConflicted } from '../../../shared/agent-native-source'
import { mergeTaskTimes, originalTaskTimes, sessionTaskTimes, type SessionNameMetadata } from './session-name-metadata'

export const FOCUS_BUCKETS = ['attention', 'working', 'results', 'idle'] as const
export type FocusBucket = typeof FOCUS_BUCKETS[number]
export type FocusContext = {
  access?: import('./focus-context-access').FocusContextAccess
  toolExecution?: Extract<SessionSnapshot, { kind: 'agent' }>['toolExecution'] | undefined
  workPlacement?: AgentWorkPlacement | undefined
  resourceUnobserved?: boolean | undefined
  /** Original semantic control, independent of a client's presentation id. */
  control?: Extract<SessionSnapshot, { kind: 'agent' }>['control']
  id: string; name: string; nameSource?: AgentPresentationNameSource; detail: string; state: SessionSnapshot['status']['state']; stateLabel: string
  processState: SessionSnapshot['processState']
  runUnobserved?: boolean
  bucket: FocusBucket; kind: SessionSnapshot['kind']; providerId: string | null
  executorId?: string
  hostId: string; topicId: string | null; workspaceId: string; workspaceName: string; workspacePath: string; liveAgent: boolean; actionable: boolean
  lastActivityAt: number | null
  /** Original directory evidence can arrive under a newer live observation. */
  directoryActivityAt?: number
  lastCompletedAt?: number
  lastHumanInputAt?: number
  runId: string; workingEnteredAt: number | null
  stateEnteredAt?: number
  workspace: WorkspaceRecord | undefined
  retainedRunIds?: readonly string[]
  nativeSessionId?: string
  nativeSubagents?: FocusNativeSubagents
  originAddress?: string
  /** undefined is a deferred retained-card read, never evidence of no history. */
  recap: LauncherRecap | null | undefined
  detailIsRecap: boolean
  detailKind?: 'activity' | 'message' | 'service' | 'observation'
  sourceIssueLabel?: string
  recovery?: AgentMuxAgentRecoveryPresentation
  recoveryDetail?: string
  activitySemantic?: AgentObservation['semantic']
}
/** A retained descriptor supplies reading metadata, never a synthetic Session or current Run. */
export function retainedFocusContext(source: SessionHistoryDescriptor, userName?: string, metadata?: AgentSessionNameMetadata): FocusContext {
  const original = metadata?.hostId === source.hostId && metadata.agentSessionId === source.agentSessionId ? metadata : undefined
  const name = agentDisplayName({ userName, promptTitle: original?.promptTitle,
    fallbackLabel: original?.label ?? source.agentSessionId, providerLabel: original?.providerId ?? 'Agent' })
  return { id: source.agentSessionId, hostId: source.hostId, resourceUnobserved: !source.history, ...(source.workPlacement ? { workPlacement: source.workPlacement } : {}), ...(source.history?.toolExecution ? { toolExecution: source.history.toolExecution } : {}), name,
    kind: 'agent', providerId: source.history?.providerId ?? null, ...(source.history?.executorId ? { executorId: source.history.executorId } : {}),
    workspacePath: source.history?.workspacePath ?? '', workspace: undefined, workspaceId: '', workspaceName: source.state === 'deleted' ? 'Record deleted' : 'Retained Session', topicId: null,
    runId: '', runUnobserved: true, processState: 'interrupted', state: 'disconnected', stateLabel: source.state === 'deleted' ? 'Record deleted' : source.state === 'retired' ? 'Retired' : 'Unobserved', bucket: 'idle',
    liveAgent: false, actionable: false, lastActivityAt: null, workingEnteredAt: null,
    detail: source.state === 'deleted' ? 'The AgentMux record was deleted. Its original relationship is retained.' : `${source.state === 'retired' ? 'Retired' : 'Retained'} Session · Current Run is unconfirmed`, detailIsRecap: false, detailKind: 'service', recap: null }
}

export function groupFocusContexts(rows: readonly FocusContext[]): Record<FocusBucket, FocusContext[]> {
  const groups: Record<FocusBucket, FocusContext[]> = { attention: [], working: [], results: [], idle: [] }
  for (const row of rows) groups[row.bucket].push(row)
  return groups
}
type Inputs = { sessions: readonly SessionSnapshot[]; timelines: Record<string, AgentTimelineSnapshot>; agentNames: Record<string, string>; nameLabels?: Record<string, AgentDisplayLabelProvenance> | undefined; config: AppConfig | null; scratchTopicSnapshots: Record<string, ScratchTopicsSnapshot>; sessionNameMetadata?: SessionNameMetadata | undefined }
function focusInputs({ sessions, timelines, agentNames, nameLabels, config, scratchTopicSnapshots, sessionNameMetadata }: Inputs): Inputs {
  return { sessions, timelines, agentNames, nameLabels, config, scratchTopicSnapshots, sessionNameMetadata }
}
type FocusScope = { workspace: WorkspaceRecord | undefined; topicId: string | null; lane: AgentFocusLane | null; archived: boolean }

function createFocusScopeReader({ config, scratchTopicSnapshots }: Pick<Inputs, 'config' | 'scratchTopicSnapshots'>) {
  const scopes = new Map<string, Map<string, FocusScope>>()
  let scratchTopics: ReturnType<typeof scratchTopicsForConfig> | undefined
  return (session: SessionSnapshot): FocusScope => {
    let hostScopes = scopes.get(session.hostId)
    if (!hostScopes) {
      hostScopes = new Map()
      scopes.set(session.hostId, hostScopes)
    }
    const held = hostScopes.get(session.workspacePath)
    if (held) return held

    if (scratchTopics === undefined) scratchTopics = scratchTopicsForConfig(config, scratchTopicSnapshots)
    const workspace = workspaceForSession(config, session, scratchTopics)
    const topicId = workspace ? scratchTopicIdFromWorkspacePath(workspace.path, session.workspacePath, scratchTopics) : null
    const topics = scratchTopicsForWorkspace(scratchTopicSnapshots, workspace)
    const lane = focusLaneForSession(topicId, topics)
    const archived = lane === 'pmo' && topics?.find(topic => topic.id === topicId)?.moteArchive?.state === 'archived'
    const scope = { workspace, topicId, lane, archived }
    hostScopes.set(session.workspacePath, scope)
    return scope
  }
}
type MoteRequest = { id: string; hostId: string; topicId: string; name: string }
type RequestInputs = Pick<Inputs, 'sessions' | 'config' | 'scratchTopicSnapshots'>

/** Only the permanent Mote shortcut observes pending coordination. Keep no raw Session in its index. */
export function createMoteAttentionSelector() {
  let previous: { sessions: WeakRef<RequestInputs['sessions']>; config: Inputs['config']; topics: Inputs['scratchTopicSnapshots'] } | undefined
  const pending = new Map<number, MoteRequest>()
  let result: MoteRequest[] = []
  return (input: RequestInputs) => {
    const { sessions, config, scratchTopicSnapshots: topics } = input
    const before = previous && previous.config === config && previous.topics === topics ? previous.sessions.deref() : undefined
    if (before === sessions) return result
    const position = before && sessionPresentationReplacementPosition(before, sessions)
    previous = { sessions: new WeakRef(sessions), config, topics }
    const scopeFor = createFocusScopeReader(input)
    const check = (session: SessionSnapshot, index: number) => {
      if (session.kind !== 'agent' || focusBucketForSession(session, false) !== 'attention') return
      const { lane, topicId, workspace, archived } = scopeFor(session)
      if (lane !== 'pmo' || archived || !topicId) return
      const topic = scratchTopicsForWorkspace(topics, workspace)?.find(item => item.id === topicId)
      pending.set(index, { id: session.id, hostId: session.hostId, topicId, name: topic && !topic.readError && topic.title || 'Mote' })
    }
    if (position === undefined) {
      pending.clear()
      sessions.forEach(check)
    } else {
      const wasPending = pending.delete(position)
      check(sessions[position]!, position)
      if (!wasPending && !pending.has(position)) return result
    }
    const next = [...pending.keys()].sort((a, b) => a - b).map(index => pending.get(index)!)
    if (next.length !== result.length || next.some((entry, index) => !shallow(entry, result[index]))) result = next
    return result
  }
}

type NavigationSummary = { working: number; requests: number; errors: number }

function projectNavigation(input: RequestInputs, now: number, delta?: {
  before: SessionSnapshot; position: number; summary: NavigationSummary; refreshAt: number
}) {
  const summary = delta ? { ...delta.summary } : { working: 0, requests: 0, errors: 0 }
  let refreshAt = delta?.refreshAt ?? Infinity
  const scopeFor = createFocusScopeReader(input)
  function count(session: SessionSnapshot, amount: 1 | -1) {
    if (session.kind !== 'agent') return
    const observation = observeAgentSession(session, now)
    if (amount === 1) refreshAt = Math.min(refreshAt, agentStatusRefreshAt(session, now, observation))
    // Results and Idle both contribute zero: counts need no conversation result or recap.
    const bucket = focusTaskPresentation(session, observation, false).bucket
    if (bucket !== 'working' && bucket !== 'attention') return
    if (scopeFor(session).lane === 'pmo') return
    if (bucket === 'working') summary.working += amount
    else {
      if (needsYou(session)) summary.requests += amount
      if (session.status.state === 'error') summary.errors += amount
    }
  }
  if (delta) {
    count(delta.before, -1)
    count(input.sessions[delta.position]!, 1)
  } else {
    for (const session of input.sessions) count(session, 1)
  }
  return { summary, refreshAt }
}

export function focusNavigationSummary(input: RequestInputs, now = Date.now()) {
  return projectNavigation(input, now).summary
}

export function createFocusNavigationSummarySelector() {
  let previous: RequestInputs | undefined
  let projectedAt = 0
  let projection: ReturnType<typeof projectNavigation>
  return ({ sessions, config, scratchTopicSnapshots }: RequestInputs) => {
    const now = Date.now()
    // The window clock publishes expiry. Another replacement may arrive before its callback.
    const before = previous && previous.config === config && previous.scratchTopicSnapshots === scratchTopicSnapshots &&
      projectedAt <= now && now < projection.refreshAt ? previous.sessions : undefined
    if (before === sessions) return projection.summary
    const position = before && sessionPresentationReplacementPosition(before, sessions)
    const input = { sessions, config, scratchTopicSnapshots }
    projection = projectNavigation(input, now, before && position !== undefined
      ? { ...projection, before: before[position]!, position } : undefined)
    previous = input
    projectedAt = now
    return projection.summary
  }
}
export function focusActivityEntryTime(session: SessionSnapshot): number | undefined {
  return agentTaskStateTime(session.kind === 'agent' ? session.semanticStatus : undefined)
}
/** Held task timestamps only; visits, output bytes and repeated observations are absent. */
function workingEntryTime(session: SessionSnapshot): number | null {
  const activity = session.kind === 'agent' ? session.semanticStatus : undefined
  const time = activity?.stateEnteredAt
  return session.processState === 'running' && session.status.state === 'working'
    && activity?.state === 'working' && isAgentActivityStatusSource(activity.source)
    && time !== undefined && Number.isFinite(time) && time > 0 ? time : null
}
export function focusBucketForSession(session: SessionSnapshot, hasCurrentResult: boolean, now = Date.now()): FocusBucket {
  return focusTaskPresentation(session, session.kind === 'agent' ? observeAgentSession(session, now) : undefined, hasCurrentResult).bucket
}
/** The neutral column is a presentation group, not evidence that every member is idle. */
export function focusNeutralGroupSummary(rows: readonly FocusContext[]): { label: string; detail: string } {
  let idle = 0, unknown = 0, recovery = 0
  for (const row of rows) {
    if (row.recovery) recovery++
    if (row.state === 'done') idle++
    else if (row.runUnobserved) unknown++
    else if (row.activitySemantic === 'unknown' || row.activitySemantic === 'unsupported' || row.activitySemantic === undefined && row.state === 'running') unknown++
    else idle++
  }
  const label = unknown && !idle ? 'Activity unknown' : unknown ? 'Idle / Unknown' : 'Idle'
  return { label, detail: `Idle ${idle} · Activity unknown ${unknown} · Recovery ${recovery}` }
}
type FocusTimelineStamp = {
  revision: number | undefined; sourceHostId: string | undefined; agentSessionId: string | undefined; streamEpoch: string | undefined
  items: AgentTimelineSnapshot['items'] | undefined; stream: AgentTimelineSnapshot['stream']
}
/** Scalar copies also detect accepted in-place Timeline/source updates. */
export function focusTimelineStamp(timeline: AgentTimelineSnapshot | undefined): FocusTimelineStamp {
  return { items: timeline?.items, stream: timeline?.stream,
    revision: timeline?.revision, sourceHostId: timeline?.sourceHostId,
    agentSessionId: timeline?.agentSessionId, streamEpoch: timeline?.stream?.epoch }
}
function sameTimelineStamp(before: FocusTimelineStamp | undefined, timeline: AgentTimelineSnapshot | undefined, retainedItems = false): boolean {
  return !!before && (retainedItems || before.items === timeline?.items) && before.stream === timeline?.stream && sameConversationFacts(before, timeline)
}
type FocusConversationFacts = FocusTimelineStamp & {
  recap: LauncherRecap | null
  firstPrompt?: string
  latest: { detail: string; text: string; currentResult: boolean; matchesRecap: boolean } | null
}
function sameConversationFacts(facts: FocusTimelineStamp, timeline: AgentTimelineSnapshot | undefined): boolean {
  return facts.revision === timeline?.revision && facts.sourceHostId === timeline?.sourceHostId && facts.agentSessionId === timeline?.agentSessionId && facts.streamEpoch === timeline?.stream?.epoch
}
// Focus, its transient navigation preview and the Space directory read the same
// accepted Timeline. Share only its small derived text facts, never row order or
// Session state; weak keys do not retain a retired Timeline or another reader.
const conversationFactsByTimeline = new WeakMap<AgentTimelineSnapshot, FocusConversationFacts>()
function focusConversationFacts(timeline: AgentTimelineSnapshot | undefined, previous?: { timeline: AgentTimelineSnapshot | undefined; conversation: FocusConversationFacts | undefined }): FocusConversationFacts {
  const items = timeline?.items
  const held = timeline && conversationFactsByTimeline.get(timeline) || previous?.conversation
  if (held && held.items === items && held.stream === timeline?.stream && sameConversationFacts(held, timeline)) {
    if (timeline) conversationFactsByTimeline.set(timeline, held)
    return held
  }
  let latestId: string | undefined
  if (items) {
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index]!
      if (item.kind === 'lifecycle') continue
      latestId = item.id
      break
    }
  }
  const records = timeline ? focusSummaryRecords(timeline) : []
  const { recap, latest } = focusRecordFacts(records, latestId)
  const firstPrompt = firstPromptFromTimeline(timeline)
  const facts: FocusConversationFacts = { items, stream: timeline?.stream, revision: timeline?.revision, sourceHostId: timeline?.sourceHostId, agentSessionId: timeline?.agentSessionId, streamEpoch: timeline?.stream?.epoch,
    recap, latest, ...(firstPrompt === null ? {} : { firstPrompt }) }
  if (timeline) conversationFactsByTimeline.set(timeline, facts)
  return facts
}
function focusSummaryRecords(timeline: AgentTimelineSnapshot) {
  const display = timelineSummaryItems(timeline)
  return projectConversationSummary({ agentSessionId: timeline.agentSessionId, timeline:
    display === timeline.items ? timeline : { ...timeline, items: display ?? [] } })
}
// Unopened tracks share one compact projection for captions, speakers and receipts.
// Track changes are local. Unrelated directory and preview reads pay no clip cost.
export function createFocusClipSelector(framesFor?: FocusFrameSource) {
  let stamp: FocusTimelineStamp | undefined
  let lastMessages: readonly AgentTimelineItem[] | undefined
  let previous: { cues: readonly FocusClipCue[]; messages: readonly ConversationRecord[]; inputs?: string } = { cues: EMPTY_CLIP_CUES, messages: [] }
  return (timeline: AgentTimelineSnapshot | undefined) => {
    if (sameTimelineStamp(stamp, timeline)) return previous
    const before = stamp, previousItems = lastMessages
    stamp = focusTimelineStamp(timeline)
    // Process events cannot become captions. Keep their potentially large
    // payloads out of conversation projection, even when a tool streams updates.
    const messages = timeline?.items.filter(item => item.kind === 'user_message' || item.kind === 'assistant_message')
    // Compare original immutable items before expanding compact excerpts.
    // Unrelated lifecycle and tool updates must not rebuild any speaker.
    lastMessages = messages
    if (messages && previousItems && before && before.agentSessionId === stamp.agentSessionId &&
        before.sourceHostId === stamp.sourceHostId && before.streamEpoch === stamp.streamEpoch &&
        previousItems.length === messages.length && messages.every((item, i) => item === previousItems[i])) return previous
    const records = timeline && messages?.length ? focusSummaryRecords({ ...timeline, items: messages }) : []
    const next = timeline && records.length ? focusClipCues(records, timeline.agentSessionId, framesFor) : EMPTY_CLIP_CUES
    const eligible = new Set(next.map(cue => cue.recordId))
    const bubbles: ConversationRecord[] = []
    for (const record of records) {
      if (record.role !== 'message' || !record.author || record.author.kind === 'system' || record.author.kind === 'unknown' ||
          record.original.kind !== 'captured' ||
          record.agentSessionId !== timeline?.agentSessionId || record.original.item.agentSessionId !== record.agentSessionId ||
          !(eligible.has(record.id) || focusPeerExcerpt(record))) continue
      const profile = record.original.item.authorProfile
      bubbles.push({ ...record, speaker: speakerOfUserMessage({ author: record.author, ...(profile && { authorProfile: profile }) }) })
    }
    const arrivals = timeline && messages?.flatMap(item => {
      const direct = item.inputRef?.kind === 'message' && capturedDirectMessage(item, timeline.agentSessionId)
      return direct ? [{ ...direct, recipientSessionId: timeline.agentSessionId, at: item.createdAt }] : []
    })
    const inputs = arrivals?.length ? JSON.stringify(arrivals) : undefined
    previous = { cues: next, messages: bubbles, ...(inputs && { inputs }) }
    return previous
  }
}
export function focusTimelineReadingFacts(timeline: AgentTimelineSnapshot | undefined): Pick<FocusConversationFacts, 'firstPrompt' | 'recap'> {
  return focusConversationFacts(timeline)
}
export type FocusRecordFacts = Pick<FocusConversationFacts, 'recap' | 'latest' | 'firstPrompt'>
const conversationFactsByRecords = new WeakMap<object, { latestId: string | undefined; facts: FocusRecordFacts }>()
/** Original records from either public reading path share one summary/result rule. */
export function focusRecordFacts(records: readonly Pick<AgentConversationRecord, 'role' | 'author' | 'content' | 'kind' | 'rawId' | 'original'>[], latestId?: string): FocusRecordFacts {
  const held = conversationFactsByRecords.get(records)
  if (held && held.latestId === latestId) return held.facts
  const latestRecord = records.filter(record => record.role === 'message' || record.role === 'observation').at(-1)
  const recap = launcherTimelineRecap(records)
  const text = latestRecord?.content ? clampStep(latestRecord.content.replace(/\s+/g, ' ').trim(), 'head', 140) : ''
  const label = latestRecord?.role === 'observation' ? COLLECTED_REPLY_TITLE : latestRecord?.author?.kind === 'agent' ? 'Response' : 'Prompt'
  const prompt = records.find(record => record.original.kind === 'captured' && record.original.item.kind === 'user_message' || record.kind === 'user-message')
  let firstPrompt: string | null = null
  if (prompt?.original.kind === 'captured') firstPrompt = directoryPromptText(prompt.original.item)
  else if (prompt?.original.kind === 'native' && !prompt.original.item.contentParts.some(part =>
    part.contentEligibility === 'private' || part.contentEligibility === 'unconfirmed')) firstPrompt = prompt.content
  const facts: FocusRecordFacts = { recap, ...(firstPrompt ? { firstPrompt } : {}), latest: latestRecord?.content ? { detail: `${label} · ${text}`, text,
    currentResult: Boolean((latestRecord.role === 'observation' || latestRecord.role === 'message' && latestRecord.author?.kind === 'agent') &&
      (latestId === undefined || latestRecord.rawId === latestId) && latestRecord.original.kind === 'captured' && latestRecord.original.item.status === 'complete' &&
      (!latestRecord.original.item.turnOutcome || latestRecord.original.item.turnOutcome.status === 'completed') && latestRecord.content.trim()),
    matchesRecap: Boolean(recap && latestRecord.content.trim() && (recap.source === 'Last reply observation' ? latestRecord.role === 'observation' : latestRecord.role === 'message' && (recap.source === 'Last assistant message') === (latestRecord.author?.kind === 'agent'))) } : null }
  conversationFactsByRecords.set(records, { latestId, facts })
  return facts
}
export function agentContextForRecordFacts(session: SessionSnapshot, facts: FocusRecordFacts, userName: string | undefined, workspace: WorkspaceRecord | undefined, topicId: string | null): FocusContext {
  const conversation: FocusConversationFacts = { ...focusTimelineStamp(undefined), ...facts }
  return agentContextWithConversation(session, undefined, userName, workspace, topicId, conversation)
}
/** Reject a confirmed different owner of this display slot. Missing ownership is inconclusive. */
export function focusTimelineForSession(timeline: AgentTimelineSnapshot | undefined, agentSessionId: string | undefined, hostId?: string) {
  return timeline && (agentSessionId === undefined || timeline.agentSessionId === agentSessionId) &&
    (hostId === undefined || timelineBelongsToHost(timeline, hostId)) ? timeline : undefined
}
/** Read-only Agent facts shared by Focus and the scoped Space directory. No eligibility policy or IO. */
export function agentContextForSession(session: SessionSnapshot, timeline: AgentTimelineSnapshot | undefined, userName: string | undefined, workspace: WorkspaceRecord | undefined, topicId: string | null, promptTitle?: string): FocusContext {
  const ownTimeline = focusTimelineForSession(timeline, session.kind === 'agent' ? session.control.agentSessionId : undefined, session.control.hostId)
  return agentContextWithConversation(session, ownTimeline, userName, workspace, topicId, focusConversationFacts(ownTimeline), promptTitle)
}
function agentContextWithConversation(session: SessionSnapshot, timeline: AgentTimelineSnapshot | undefined, userName: string | undefined, workspace: WorkspaceRecord | undefined, topicId: string | null, conversation: FocusConversationFacts | undefined, promptTitle?: string, durableLabel?: AgentDisplayLabelProvenance | null, retained?: ReturnType<typeof originalTaskTimes>): FocusContext {
  const state = session.status.state, items = (conversation ? conversation.items : timeline?.items) ?? [], recap = conversation?.recap, latest = conversation?.latest
  const conflicted = session.kind === 'agent' && nativeActivityConflicted(session)
  const result = !conflicted && latest?.currentResult
  const pending = session.kind === 'agent' && Boolean(session.pendingInteraction)
  const now = Date.now()
  const observation = session.kind === 'agent' ? observeAgentSession(session, now) : undefined
  const activitySemantic = observation?.semantic
  const conflict = observation?.reason && !session.runUnobserved && state !== 'disconnected' ? activitySourceConflict(session) : undefined
  const activityExplanation = observation ? activityObservationPresentation(observation, state !== 'disconnected', conflict) : null
  const presentation = focusTaskPresentation(session, observation, Boolean(result))
  const recovery = session.kind === 'agent' ? focusRecoveryState(session.control.agentSessionId, session.control.run.runId, session.processState,
    session.runUnobserved === true, session.continuity) : undefined
  const recoveryOperation = session.kind === 'agent' ? session.continuity : undefined
  const matchingRecovery = recoveryOperation?.agentSessionId === (session.kind === 'agent' ? session.control.agentSessionId : undefined) &&
    (recoveryOperation?.newRun ?? recoveryOperation?.previousRun)?.runId === session.control.run.runId ? recoveryOperation : undefined
  const recoveryDetail = recovery
    ? (matchingRecovery?.kind === 'pending' || matchingRecovery?.kind === 'unavailable' || matchingRecovery?.kind === 'conflict'
      ? agentContinuityDetail(matchingRecovery) : session.status.detail ?? (session.processState === 'interrupted' && !session.runUnobserved ? 'Run interrupted · Cause unknown' : undefined))
    : undefined
  const { bucket } = presentation
  const stateLabel = conflict && bucket === 'idle' && activityExplanation ? activityExplanation.label : presentation.stateLabel
  const nativeSubagents = session.kind === 'agent' ? focusNativeSubagents(session, now) : undefined
  const resolvedName = session.kind === 'agent'
    ? resolveAgentPresentationName({
        userName,
        durableLabel,
        firstPrompt: conversation ? conversation.firstPrompt : firstPromptFromTimeline(timeline),
        promptTitle,
        fallback: session.label.trim() || session.providerId
      })
    : null
  const name = resolvedName ? resolvedName.name : userName ?? session.label
  const history = session.kind === 'agent' && timeline ? originalTimelineTimes(session, timeline, now) : undefined
  const lastHumanInputAt = history?.lastHumanInputAt
  const directory = session.kind === 'agent' && !conflicted && !session.taskHistoryRunId ? retained : undefined
  const { lastActivityAt, lastCompletedAt } = session.kind === 'agent' && !conflicted
    ? mergeTaskTimes(mergeTaskTimes(sessionTaskTimes(session, now), history), directory)
    : { lastActivityAt: null, lastCompletedAt: null }
  const stateEnteredAt = session.kind === 'agent' && session.currentActivity ? undefined : agentStateEnteredAt(session, now)
  let detail = 'No activity details observed', detailIsMessage = false
  let detailKind: FocusContext['detailKind'] = pending || bucket === 'attention' || state === 'disconnected' || state === 'exited' ? 'service' : undefined
  if (bucket === 'results' && result) {
    detail = latest.text
    detailIsMessage = true
    detailKind = 'message'
  } else if (bucket === 'idle' && (session.runUnobserved || session.processState === 'interrupted')) {
    detail = `${session.runUnobserved ? 'Run not observed' : 'Run interrupted'} · ${session.status.detail?.trim() || (session.runUnobserved ? 'Original Run state is unknown' : 'Cause unknown')}`
    detailKind = 'service'
  } else if (state === 'disconnected' && session.status.detail?.trim()) {
    detail = session.status.detail.trim()
    detailKind = 'service'
  } else if (bucket === 'idle' && activityExplanation) {
    detail = `${activityExplanation.label} · ${activityExplanation.detail}`
    detailKind = session.processState === 'running' && state !== 'disconnected' ? 'observation' : 'service'
  } else if (session.kind === 'terminal' && (state === 'error' || state === 'exited' || state === 'disconnected')) {
    const facts = [session.status.exitReason === 'user-stopped' ? 'Stopped by you' : null,
      session.status.detail?.trim(), session.status.exitCode === undefined ? null : `Exit code ${session.status.exitCode}`].filter(Boolean)
    detail = facts.length ? facts.join(' · ') : session.processState === 'running'
      ? 'Run is alive · Connection status unknown' : session.processState === 'interrupted'
        ? 'Run interrupted · Cause unknown' : 'Process exited · Cause unknown'
  } else if (result && bucket === 'idle' && state === 'running') {
    detail = state === 'running' ? latest.detail : latest.text
    detailIsMessage = true
    detailKind = 'message'
  }
  else {
    const activity = sessionRecentActivity(session, items, session.workspacePath)
    if (activity !== state) {
      detail = activity
      detailKind ??= 'activity'
    }
    else if (session.kind === 'agent' && latest) {
      detail = latest.detail
      detailIsMessage = true
      detailKind = 'message'
    } else if (activitySemantic === 'active' && session.kind === 'agent' && session.nativeMemberActivity) {
      detail = 'Original conversation working · Terminal selection unknown'
      detailKind = 'activity'
    } else if (state === 'running') detail = session.kind === 'agent' ? 'Run is alive · No current work signal' : 'Terminal context · No task signal'
    else if (state === 'done') detail = 'Ready for another prompt · No result observed'
  }
  // The latest non-lifecycle record can only be the recap's record if its kind matches
  // the helper's chosen kind and it is nonempty. A newer prompt is a different fact.
  const detailIsRecap = Boolean(detailIsMessage && latest?.matchesRecap)
  const displayState = presentation.state
  const retainedRunIds = [...new Set(items.flatMap(item => item.activityState ? [item.activityState.run.runId] : []))]
  return { ...(retainedRunIds.length ? { retainedRunIds } : {}), id: session.id, ...(session.kind === 'agent' && (session.nativeHandle?.sessionId ?? session.nativeSessionId) ? { nativeSessionId: session.nativeHandle?.sessionId ?? session.nativeSessionId } : {}), name, ...(resolvedName?.nameSource ? { nameSource: resolvedName.nameSource } : {}), detail, state: displayState, stateLabel, processState: session.processState, runUnobserved: session.runUnobserved === true, bucket, kind: session.kind, providerId: session.providerId,
    ...(session.kind === 'agent' ? { executorId: session.executorId, control: session.control, ...(session.workPlacement ? { workPlacement: session.workPlacement } : {}), ...(session.toolExecution ? { toolExecution: session.toolExecution } : {}) } : {}),
    hostId: session.hostId, topicId, workspace, workspaceId: workspace?.id ?? `${session.hostId}:${session.workspacePath}`, workspaceName: workspace?.name ?? session.workspacePath.split('/').filter(Boolean).at(-1) ?? 'Unassigned', workspacePath: session.workspacePath,
    liveAgent: session.kind === 'agent' && session.processState === 'running', actionable: needsYou(session) || session.kind === 'agent' && state === 'error', lastActivityAt,
    ...(directory?.lastActivityAt ? { directoryActivityAt: directory.lastActivityAt } : {}),
    ...(lastCompletedAt ? { lastCompletedAt } : {}),
    ...(lastHumanInputAt === undefined ? {} : { lastHumanInputAt }),
    runId: session.control.run.runId, ...(stateEnteredAt === undefined ? {} : { stateEnteredAt }), workingEnteredAt: activitySemantic === 'active' && !(session.kind === 'agent' && session.currentActivity) ? workingEntryTime(session) : null,
    ...(conflict && bucket === 'idle' ? { sourceIssueLabel: stateLabel } : {}),
    recap: recovery && session.kind === 'agent' && session.semanticStatus?.state === 'working' ? null : recap, detailIsRecap, ...(detailKind ? { detailKind } : {}), ...(recovery ? { recovery } : {}), ...(recoveryDetail ? { recoveryDetail } : {}),
    ...(activitySemantic === undefined ? {} : { activitySemantic }), ...(nativeSubagents ? { nativeSubagents } : {}) }
}
function sameSessionPresentation(a: SessionSnapshot, b: SessionSnapshot, now: number): boolean {
  return (a.kind === 'agent' ? a.nativeHandle?.sessionId ?? a.nativeSessionId : null) === (b.kind === 'agent' ? b.nativeHandle?.sessionId ?? b.nativeSessionId : null)
    && (a.kind !== 'agent' || b.kind !== 'agent' || nativeActivityConflicted(a) === nativeActivityConflicted(b))
    && a.kind === b.kind && a.label === b.label && a.providerId === b.providerId && a.hostId === b.hostId
    && (a.kind === 'agent' ? a.executorId : null) === (b.kind === 'agent' ? b.executorId : null)
    && (a.kind === 'agent' ? a.toolExecution?.bindingId : undefined) === (b.kind === 'agent' ? b.toolExecution?.bindingId : undefined)
    && (a.kind === 'agent' ? a.toolExecution?.resourceHostId : undefined) === (b.kind === 'agent' ? b.toolExecution?.resourceHostId : undefined)
    && (a.kind === 'agent' ? a.toolExecution?.resourceRuntimeId : undefined) === (b.kind === 'agent' ? b.toolExecution?.resourceRuntimeId : undefined)
    && (a.kind === 'agent' ? a.toolExecution?.workspacePath : undefined) === (b.kind === 'agent' ? b.toolExecution?.workspacePath : undefined)
    && (a.kind === 'agent' ? a.workPlacement?.agentHostId : undefined) === (b.kind === 'agent' ? b.workPlacement?.agentHostId : undefined)
    && (a.kind === 'agent' ? a.workPlacement?.resourceHostId : undefined) === (b.kind === 'agent' ? b.workPlacement?.resourceHostId : undefined)
    && a.workspacePath === b.workspacePath && a.processState === b.processState && a.status.state === b.status.state
    && a.status.detail === b.status.detail && a.runUnobserved === b.runUnobserved
    && a.status.source === b.status.source
    && (a.kind === 'agent' ? a.semanticStatus : undefined) === (b.kind === 'agent' ? b.semanticStatus : undefined)
    && (a.kind !== 'agent' || b.kind !== 'agent' || a.taskHistoryRunId === b.taskHistoryRunId &&
      a.retainedTaskActivityAt === b.retainedTaskActivityAt && a.retainedTaskCompletedAt === b.retainedTaskCompletedAt)
    && (a.kind === 'agent' ? a.retainedTaskIdle : undefined) === (b.kind === 'agent' ? b.retainedTaskIdle : undefined)
    && (a.kind === 'agent' ? a.continuity?.operationId : undefined) === (b.kind === 'agent' ? b.continuity?.operationId : undefined)
    && (a.kind === 'agent' ? a.continuity?.kind : undefined) === (b.kind === 'agent' ? b.continuity?.kind : undefined)
    && (a.kind === 'agent' ? a.continuity?.reason : undefined) === (b.kind === 'agent' ? b.continuity?.reason : undefined)
    && (a.kind === 'agent' ? a.continuity?.error : undefined) === (b.kind === 'agent' ? b.continuity?.error : undefined)
    && (a.kind === 'agent' ? (a.continuity?.newRun ?? a.continuity?.previousRun)?.runId : undefined)
      === (b.kind === 'agent' ? (b.continuity?.newRun ?? b.continuity?.previousRun)?.runId : undefined)
    && (a.kind === 'agent' ? a.currentActivity : undefined) === (b.kind === 'agent' ? b.currentActivity : undefined)
    && activitySourceConflict(a) === activitySourceConflict(b)
    && (a.kind === 'agent' ? observedNativeSubagents(a) : undefined) === (b.kind === 'agent' ? observedNativeSubagents(b) : undefined)
    && (a.kind !== 'terminal' || a.status.exitCode === b.status.exitCode && a.status.exitReason === b.status.exitReason)
    && focusActivityEntryTime(a) === focusActivityEntryTime(b)
    && a.control.run.runId === b.control.run.runId && a.control.hostId === b.control.hostId
    && (a.control.kind === 'agent' ? a.control.agentSessionId : null) === (b.control.kind === 'agent' ? b.control.agentSessionId : null)
    && workingEntryTime(a) === workingEntryTime(b)
    && agentStateEnteredAt(a, now) === agentStateEnteredAt(b, now)
    && (a.kind === 'agent' ? a.pendingInteraction : undefined) === (b.kind === 'agent' ? b.pendingInteraction : undefined)
}
/** Stable presentation for a caller-owned workspace membership; no Focus lane policy or IO. */
export function createWorkspaceAgentContextsSelector() {
  const cache = new Map<string, { session: SessionSnapshot; timeline: AgentTimelineSnapshot | undefined; conversation: FocusConversationFacts; name: string | undefined; semantic: AgentObservation['semantic'] | undefined; model: FocusContext }>()
  let result: FocusContext[] = []
  return (sessions: readonly SessionSnapshot[], timelines: Record<string, AgentTimelineSnapshot | undefined>, names: Record<string, string | undefined>, workspace: WorkspaceRecord, topics: readonly ScratchTopicSnapshot[] | null): FocusContext[] => {
    const retained = new Set<string>(), now = Date.now()
    const rows = sessions.map(session => {
      const key = JSON.stringify([session.hostId, session.id]), old = cache.get(key)
      retained.add(key)
      const timeline = focusTimelineForSession(timelines[session.id], session.kind === 'agent' ? session.control.agentSessionId : undefined, session.control.hostId), name = names[session.id]
      const semantic = session.kind === 'agent' ? observeAgentSession(session, now).semantic : undefined
      const topicId = scratchTopicIdFromWorkspacePath(workspace.path, session.workspacePath, topics)
      if (old && now < (old.model.nativeSubagents?.refreshAt ?? Infinity) && old.semantic === semantic && sameSessionPresentation(old.session, session, now) && old.timeline === timeline && sameConversationFacts(old.conversation, timeline) && old.name === name && old.model.workspace === workspace && old.model.topicId === topicId) {
        old.session = session
        return old.model
      }
      const conversation = focusConversationFacts(timeline, old)
      const model = agentContextWithConversation(session, timeline, name, workspace, topicId, conversation)
      cache.set(key, { session, timeline, conversation, name, semantic, model })
      return model
    })
    for (const key of cache.keys()) if (!retained.has(key)) cache.delete(key)
    if (!sameItems(result, rows)) result = rows
    return result
  }
}
export type FocusProjection = {
  contexts: FocusContext[]
  laneContexts: FocusContext[]
  coordinationContexts: FocusContext[]
  /** The Store's one-slot proof translated to the filtered row, without retaining earlier projections. */
  replacement?: { before: WeakRef<FocusProjection>; group: 'contexts' | 'coordinationContexts'; row: number }
}
function sameItems<T>(a: readonly T[], b: readonly T[]): boolean { return a.length === b.length && a.every((item, index) => item === b[index]) }
export function sameLaneFacts(a: FocusContext, b: FocusContext): boolean {
  // Source workspaces can be fresh projections of the same original resource.
  return a.id === b.id && a.kind === b.kind && Boolean(a.access) === Boolean(b.access)
    && (a.workspace === b.workspace || Boolean(a.access && shallow(a.workspace, b.workspace)))
    && a.hostId === b.hostId && a.workspacePath === b.workspacePath && a.topicId === b.topicId
    && a.workspaceId === b.workspaceId && a.workspaceName === b.workspaceName && a.liveAgent === b.liveAgent && a.bucket === b.bucket && a.lastActivityAt === b.lastActivityAt && a.lastCompletedAt === b.lastCompletedAt
    && a.directoryActivityAt === b.directoryActivityAt
}
function retainFocusContext(previous: FocusContext | null | undefined, next: FocusContext): FocusContext {
  if (!previous) return next
  // Core snapshots can recreate the original control on a fresh observation.
  if (previous.control && next.control && sameAgentControl(previous.control, next.control)) next.control = previous.control
  if (next.retainedRunIds && previous.retainedRunIds && sameItems(next.retainedRunIds, previous.retainedRunIds)) {
    next.retainedRunIds = previous.retainedRunIds
  }
  const keys = Object.keys(next) as (keyof FocusContext)[]
  return keys.length === Object.keys(previous).length && keys.every(key => next[key] === previous[key]) ? previous : next
}

/** One per-surface cache owns execution and explicitly
 * requested coordination metadata. Coordination never enters execution history. */
function createFocusProjectionCache() {
  const cache = new Map<string, { row: number; session: SessionSnapshot | undefined; activitySemantic: AgentObservation['semantic']; timeline: AgentTimelineSnapshot | undefined; stamp: FocusTimelineStamp | undefined; deferred: boolean; conversation: FocusConversationFacts | undefined; name: string | undefined; durableLabel: AgentDisplayLabelProvenance | null; promptTitle: string | undefined; retainedAt: number | undefined; completedAt: number | undefined; config: AppConfig | null; workspace: WorkspaceRecord | undefined; topicId: string | null; lane: AgentFocusLane | null; model: FocusContext | null; laneModel: FocusContext | null; coordinationModel: FocusContext | null }>()
  let previous: Inputs | undefined
  let previousMode: 'full' | 'metadata' | undefined
  let previousCoordination = false
  let projectedAt = 0, refreshAt = Infinity
  let duplicateIds = false
  let result: FocusProjection = {contexts: [], laneContexts: [], coordinationContexts: []}
  const select = (input: Inputs, active = true, mode?: 'full' | 'metadata', coordination = false): FocusProjection => {
    if (!active) {
      if (previous) {
        previous = undefined
        // Keep the rendered models. Raw Sessions are comparison inputs,
        // not the retained reading surface, and may contain retired input bodies.
        for (const entry of cache.values()) {
          entry.session = undefined
          entry.timeline = undefined
          entry.stamp = undefined
          entry.conversation = undefined
        }
      }
      return result
    }
    const sameTimelines = previous?.timelines === input.timelines
    const sameSessions = previous?.sessions === input.sessions
    const sameScope = previous && previous.config === input.config && previous.scratchTopicSnapshots === input.scratchTopicSnapshots &&
      previousMode === mode && previousCoordination === coordination
    const sameNames = previous?.agentNames === input.agentNames
    const sameLabels = previous?.nameLabels === input.nameLabels
    const sameMetadata = previous?.sessionNameMetadata === input.sessionNameMetadata
    const samePresentation = sameScope && sameNames && sameLabels && sameMetadata
    if (samePresentation && sameSessions && sameTimelines) return result

    const now = Date.now()
    let row: number | undefined
    let subjects = input.sessions
    // A live delta may publish a Timeline and advance the same Session together.
    // Both owners must identify one subject against this exact previous projection.
    if (previous && samePresentation && !duplicateIds && projectedAt <= now && now < refreshAt) {
      const ids = sameTimelines ? undefined : changedTimelineIds(previous.timelines, input.timelines)
      const timelineId = ids?.length === 1 ? ids[0] : undefined
      if (sameSessions && timelineId !== undefined) {
        const held = cache.get(timelineId)
        if (!held?.session) {
          previous = focusInputs(input)
          return result
        }
        row = held.row
        subjects = [held.session]
      } else if (!sameSessions) {
        const position = sessionPresentationReplacementPosition(previous.sessions, input.sessions)
        if (position !== undefined) {
          const changed = input.sessions[position]!
          const held = changed.kind === 'agent' ? cache.get(changed.id) : undefined
          if ((sameTimelines || timelineId === changed.id) && held?.session && held.session === previous.sessions[position] &&
              held.session.hostId === changed.hostId && held.session.workspacePath === changed.workspacePath) {
            row = held.row
            subjects = [changed]
          }
        }
      }
    }
    if (row === undefined && sameScope && sameSessions) {
      // Only accepted facts for held subjects can affect this projection. A
      // Timeline published in a new Store slice still needs its copied stamp,
      // even if its producer reused the individual Timeline object.
      let subjectsChanged = false
      for (const [id, row] of cache) {
        const timeline = sameTimelines ? row.timeline : focusTimelineForSession(input.timelines[id], row.session?.kind === 'agent' ? row.session.control.agentSessionId : undefined, row.session?.control.hostId)
        const metadata = !sameMetadata && row.session?.kind === 'agent'
          ? originalTaskTimes(input.sessionNameMetadata, row.session.control, now) : undefined
        const metadataChanged = !sameMetadata && row.session?.kind === 'agent' && (row.promptTitle !== metadata?.promptTitle ||
          row.retainedAt !== (metadata?.lastActivityAt ?? undefined) || row.completedAt !== (metadata?.lastCompletedAt ?? undefined))
        const labelChanged = !sameLabels && row.durableLabel !== (input.nameLabels?.[nameTargetKey({ kind: 'agent-session', id })] ?? null)
        if (metadataChanged || labelChanged || (!sameNames && row.name !== input.agentNames[id]) || row.timeline !== timeline || (mode !== undefined
          ? !sameTimelineStamp(row.stamp, timeline) : row.conversation && !sameConversationFacts(row.conversation, timeline))) {
          subjectsChanged = true
          break
        }
      }
      if (!subjectsChanged) {
        previous = focusInputs(input)
        return result
      }
    }
    if (row === undefined) {
      duplicateIds = false
      refreshAt = Infinity
    }
    projectedAt = now
    const rows: FocusContext[] = []
    const laneRows: FocusContext[] = []
    const coordinationRows: FocusContext[] = []
    const retained = new Set<string>()
    const scopeFor = createFocusScopeReader(input)
    for (const session of subjects) {
      // Focus scans Agent work; plain Terminals keep their original workbench and history.
      if (session.kind !== 'agent') continue
      if (retained.has(session.id)) duplicateIds = true
      retained.add(session.id)
      const observation = observeAgentSession(session, now)
      const activitySemantic = observation.semantic
      refreshAt = Math.min(refreshAt, agentStatusRefreshAt(session, now, observation))
      const old = cache.get(session.id), name = input.agentNames[session.id]
      const timeline = sameTimelines && old?.session?.kind === 'agent' && old.session.control.agentSessionId === session.control.agentSessionId && old.session.control.hostId === session.control.hostId
        ? old.timeline : focusTimelineForSession(input.timelines[session.id], session.control.agentSessionId, session.control.hostId)
      const durableLabel = input.nameLabels?.[nameTargetKey({ kind: 'agent-session', id: session.id })] ?? null
      const metadata = originalTaskTimes(input.sessionNameMetadata, session.control, now)
      const promptTitle = metadata?.promptTitle, retainedAt = metadata?.lastActivityAt ?? undefined, completedAt = metadata?.lastCompletedAt ?? undefined
      // A retained card can reuse a held result; it never requests history to classify the task.
      const deferred = mode === 'metadata' && (session.processState === 'interrupted' || session.runUnobserved === true)
        && (!timeline?.items.length || session.semanticStatus?.state === 'working' || Boolean(session.currentActivity)) && !needsYou(session) && session.status.state !== 'error'
      // A bulk Session publication also visits unchanged rows. Keep their item
      // references until a Timeline publication, still checking source and epoch.
      const retainedItems = sameTimelines && !sameSessions && old?.session === session
      if (old?.session && now < (old.model?.nativeSubagents?.refreshAt ?? old.coordinationModel?.nativeSubagents?.refreshAt ?? Infinity) && (!coordination || old.lane !== 'pmo' || old.coordinationModel) && old.deferred === deferred && old.activitySemantic === activitySemantic && sameSessionPresentation(old.session, session, now) && old.timeline === timeline && (mode !== undefined ? sameTimelineStamp(old.stamp, timeline, retainedItems) : !old.conversation || sameConversationFacts(old.conversation, timeline)) && old.name === name && old.durableLabel === durableLabel && old.promptTitle === promptTitle && old.retainedAt === retainedAt && old.completedAt === completedAt && old.config === input.config && previous?.scratchTopicSnapshots === input.scratchTopicSnapshots) {
        old.session = session
        old.row = row ?? (old.lane === 'pmo' ? coordinationRows.length : rows.length)
        if (old.model) { rows.push(old.model); laneRows.push(old.laneModel!) }
        else if (old.lane === 'pmo') {
          if (coordination) coordinationRows.push(old.coordinationModel!)
        }
        continue
      }
      const sameOwner = old?.session && previous?.scratchTopicSnapshots === input.scratchTopicSnapshots && old.config === input.config && old.session.hostId === session.hostId && old.session.workspacePath === session.workspacePath
      const { workspace, topicId, lane } = sameOwner ? old : scopeFor(session)
      const index = row ?? (lane === 'pmo' ? coordinationRows.length : rows.length)
      let model: FocusContext | null = null
      let laneModel: FocusContext | null = null
      let coordinationModel: FocusContext | null = null
      let conversation: FocusConversationFacts | undefined
      if (lane === 'pmo') {
        if (coordination) {
          // Metadata only: no first prompt, retained body or new conversation
          // projection. Explicit null also prevents an unsolicited card recap read.
          const next = agentContextWithConversation(session, undefined, name, workspace, topicId, focusConversationFacts(undefined), promptTitle, durableLabel, metadata)
          coordinationModel = retainFocusContext(old?.coordinationModel, next)
          coordinationRows.push(coordinationModel)
        }
      } else {
        conversation = deferred ? undefined : focusConversationFacts(timeline, old)
        const next = agentContextWithConversation(session, timeline, name, workspace, topicId, conversation, promptTitle, durableLabel, metadata)
        if (lane === null) {
          next.sourceIssueLabel = 'Mote identity is not confirmed'
          next.detail = `${next.sourceIssueLabel} · ${next.detail}`
          next.detailIsRecap = false
          next.detailKind = 'service'
          delete next.recovery
          delete next.recoveryDetail
        }
        model = retainFocusContext(old?.model, next)
        rows.push(model)
        laneModel = old?.laneModel && sameLaneFacts(old.laneModel, model) ? old.laneModel : model
        laneRows.push(laneModel)
      }
      cache.set(session.id, { row: index, session, activitySemantic, timeline, stamp: conversation ?? (mode !== undefined ? focusTimelineStamp(timeline) : undefined), deferred, conversation, name, durableLabel, promptTitle, retainedAt, completedAt, config: input.config, workspace, topicId, lane, model, laneModel, coordinationModel })
    }
    if (row === undefined) for (const id of cache.keys()) if (!retained.has(id)) cache.delete(id)
    const publish = (before: FocusContext[], updates: FocusContext[]) => {
      if (row === undefined) return sameItems(before, updates) ? before : updates
      const update = updates[0]
      if (!update || update === before[row]) return before
      const next = before.slice()
      next[row] = update
      return next
    }
    const contexts = publish(result.contexts, rows)
    const laneContexts = publish(result.laneContexts, laneRows)
    const coordinationContexts = publish(result.coordinationContexts, coordinationRows)
    if (contexts !== result.contexts || laneContexts !== result.laneContexts || coordinationContexts !== result.coordinationContexts) {
      result = { contexts, laneContexts, coordinationContexts, ...(row !== undefined && {
        replacement: { before: new WeakRef(result), group: rows.length ? 'contexts' : 'coordinationContexts', row }
      }) }
    }
    previous = focusInputs(input)
    previousMode = mode
    previousCoordination = coordination
    return result
  }
  return select
}

export function createFocusProjectionSelector() {
  return createFocusProjectionCache()
}
