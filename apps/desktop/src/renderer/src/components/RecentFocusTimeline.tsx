import { focusMessageContext, type FocusMessageLine } from '../lib/focus-message-context'
import { useKeyframes } from '../lib/timeline-keyframes'
import { TimelineKeyframeSettings } from './TimelineKeyframeSettings'
import { TimelineFilmStrip } from './TimelineFilm'
import { focusFilmFrames } from '../lib/focus-film-resource'
import { COLLECTED_REPLY_TITLE } from '@agentmux/client-ui/conversation-sources'
import { useConversationView } from '@agentmux/client-ui/use-conversation-view'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { desktopConversationDiagnostics } from '../lib/conversation-diagnostic-options'
import { createFocusReadingBudget, EMPTY_READING_WINDOW, focusRecordDeleted, type FocusReadingWindow } from '../lib/focus-reading-budget'
import { TextInput } from '@agentmux/client-ui/input'
import { TIMELINE_MARKER_HEIGHT, TIMELINE_MARKER_SIZE } from '../lib/timeline-marker-layout'
import { conversationItemRef, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import { focusMessageVoice, focusClipInsets, focusMarkerLabelSpace, focusMessageMarkers } from '../lib/focus-message-markers'
import { usePathDisplay } from '../hooks/usePathDisplay'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { describeConversationWindow, projectConversationWindow, type ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { EMPTY_FOCUS_WORK_ITEMS, clipFocusWorkInterval, createFocusWorkSelector, mergeFocusWorkItems, projectFocusWorkHistory, type FocusWorkFacts, type FocusWorkInterval } from '../lib/focus-work-history'
import { useShallow } from 'zustand/react/shallow'
import type { AgentSessionHistoryPage, AgentTimelineItem, AgentTimelineSnapshot } from '@agentmux/core'
import type { AgentSessionControl, SessionHistoryReference } from '../../../shared/contracts'
import type { AgentFocusHistoryEntry, AgentFocusHistoryIdentity } from '../lib/agent-focus'
import { addFocusKeyframes, focusClipCues, matchFocusClipCues, focusClipText, focusMessageCues, focusClipStory, EMPTY_CLIP_CUES, type FocusClip, type FocusClipCue } from '../lib/focus-work-clips'
import { createFocusClipSelector, focusTimelineForSession, type FocusContext } from '../lib/focus-context'
import { useAppStore } from '../store'
import { useObservedAppStore } from '../lib/use-observed-app-store'
import { FOCUS_TIMELINE_HEIGHT_MAX, FOCUS_TIMELINE_HEIGHT_MIN } from '../lib/focus-timeline-height'
import { FOCUS_TIMELINE_NAME_WIDTH_DEFAULT, FOCUS_TIMELINE_NAME_WIDTH_MIN, FOCUS_TIMELINE_NAME_WIDTH_MAX } from '../lib/focus-timeline-name-width'
import { useSidebarResize } from '../hooks/useSidebarResize'
import { AgentAvatar } from './AgentAvatar'
import { FocusSpeakerAvatar } from './FocusSpeakerAvatar'
import { ConversationMessageAvatar } from './ConversationMessageAvatar'
import { useChannelActorProfiles, channelProfileKey } from '../lib/use-channel-actor-profiles'
import { useConversationSelfLabel } from '@agentmux/client-ui/platform'
import { createSpeakerResolver } from '@agentmux/client-ui/conversation-speaker'
import { createConversationSpeakerFactsSelector, createConversationSpeakerMetadataReader, currentConversationSenderDetails, type FocusDescribeSpeaker } from '../lib/conversation-sender-details'
import { agentDisplayName } from '../lib/workbench-tabs'
import { semanticStatusStale } from '@agentmux/core/agent-status'
import { createFirstPromptSelector, sessionPresentationById } from '../lib/session-presentation'
import { observeAgentSession } from '../lib/agent-observation'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { ProjectIcon } from './ProjectIcon'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { createFocusTimelineOrder, extendFocusTimelineOrder, focusTimelineOrderCandidates, focusTimelineTrackKey, groupFocusTimeline, observeFocusInputTracks, orderFocusTimelineProjects, replaceFocusTimelineContext, resolveFocusInputTrack, type FocusTimelineOrderSubject, type FocusTimelineProject, type FocusTimelineTrack } from '../lib/focus-history-timeline'
import { createFocusPreviewTransit } from '../lib/focus-preview-transit'
import { FocusMessagePreview } from './FocusMessagePreview'
import type { RevealConversationItem } from '../lib/mailbox-message-navigation'
import { FocusTimelineEventPreview } from './FocusTimelineEventPreview'
import { focusVisitFacts, focusWorkingFacts, focusClipDetails, focusLiveFacts, focusGapFacts, type FocusTimelineEventFacts } from '../lib/focus-timeline-event-facts'
import { FocusTimelineRulerSettings, type FocusDateChoice } from './FocusTimelineRulerSettings'
import { createFocusTimeFormatters, focusDateCandidates, focusRulerLabels, focusRulerTicks, focusUtcOffset, resolvedFocusTimeZone, type FocusTimeFormatters } from '../lib/focus-timeline-ruler'
import { describeFocusRecordSource, focusRecordArchives, focusRecordSources } from '../lib/focus-record-sources'
import { useFocusHistorySources, type FocusHistoryCatalogue } from '../lib/focus-history-sources'
import { useSessionTimelineObservation } from '../lib/use-session-timeline-observation'
import { api } from '../lib/api'
import type { ConversationReadApi } from '../../../shared/conversation-read'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { focusLanesByContext, uniqueFocusLane, type FocusHierarchyFacts, type FocusProjectLane } from '../lib/focus-project-lanes'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { FOCUS_WINDOW_HOURS, HOUR_MS, focusTimeSegments, focusTimeWindow, focusWheelTimeDelta, focusWindowLabel, focusWorkSegment, type FocusTimeSegment, type FocusTimeWindow } from '../lib/focus-time-window'
import { timePosition as focusTimePosition } from '../lib/timeline-scale'
import { FocusTimelineConnections } from './FocusTimelineConnections'
import { TimelineScaleControl, useTimelineCompression } from './TimelineScaleControl'
import { TimelineBand, TimelineGrid, TimelineRuler } from './TimelineRuler'

const voiceIcon = {
  user: semanticIconComponent('object.user'),
  agent: semanticIconComponent('object.agent'),
  a2a: semanticIconComponent('object.agent-messaging')
}
const TRACK_HEIGHT = 38
const ThemeStatusPresenceRunningIcon = semanticIconComponent('status.presence-running')
const ThemeConversationMixedIcon = semanticIconComponent('conversation.mixed')
const ThemeObjectTerminalIcon = semanticIconComponent('object.terminal')
const ThemeObjectActivityIcon = semanticIconComponent('object.activity')
const ThemeFileImageIcon = semanticIconComponent('file.image')
const ThemeObjectHistoryIcon = semanticIconComponent('object.history')
const ThemeActionLocateIcon = semanticIconComponent('action.locate')
const ThemeConversationOutgoingIcon = semanticIconComponent('conversation.outgoing')
const ThemeConversationIncomingIcon = semanticIconComponent('conversation.incoming')
const ThemeNavigationNextIcon = semanticIconComponent('navigation.next')
const ThemeNavigationDisclosureIcon = semanticIconComponent('navigation.disclosure')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeStatusUnknownIcon = semanticIconComponent('status.unknown')
const ThemeActionHelpIcon = semanticIconComponent('action.help')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeObjectConversationIcon = semanticIconComponent('object.conversation')
const ThemeNavigationPreviousIcon = semanticIconComponent('navigation.previous')
const ThemeActionZoomOutIcon = semanticIconComponent('action.zoom-out')
const ThemeActionZoomInIcon = semanticIconComponent('action.zoom-in')
const ThemeNavigationUpIcon = semanticIconComponent('navigation.up')


// Keep the temporary Store snapshot outside the long-lived resolver's closure scope.
function focusSpeakerMetadata(ids: readonly string[]) {
  const state = useAppStore.getState()
  const read = createConversationSpeakerMetadataReader({
    sessions: state.sessions, config: state.config, workspaces: state.config?.workspaces ?? [],
    agentNames: state.agentNames, timelines: state.timelines, scratchTopicSnapshots: state.scratchTopicSnapshots,
    spaceObjectIcons: state.spaceObjectIcons
  })
  return new Map(ids.map(id => [id, read(id)]))
}

function focusSpeakerResolver(selfLabel: string, profiles?: ReturnType<typeof useChannelActorProfiles>, metadataById?: ReturnType<typeof focusSpeakerMetadata>, local = false): FocusDescribeSpeaker {
  const original = createSpeakerResolver({ selfLabel, lookupExternal: author => profiles?.get(channelProfileKey(author)), lookupAgent: id => {
    const metadata = metadataById?.get(id)
    return metadata ? { ...metadata, readDetails: () => {
      const current = useAppStore.getState()
      return currentConversationSenderDetails(id, { sessions: current.sessions, config: current.config, workspaces: current.config?.workspaces ?? [], agentNames: current.agentNames, timelines: current.timelines, scratchTopicSnapshots: current.scratchTopicSnapshots, spaceObjectIcons: current.spaceObjectIcons, demands: current.demands })
    } } : undefined
  } })
  // Shared ConversationMessage already accepts an avatar ReactNode; Space facts stay Desktop-owned.
  return speaker => {
    if (speaker.role === 'unknown' && !speaker.nativeCollaboration) return { name: 'Author unknown' }
    const described = original(speaker)
    const identity = speaker.role === 'agent' ? metadataById?.get(speaker.id) : undefined
    const { mote, executorId } = identity ?? {}
    if (!mote && !executorId && !(local && speaker.role === 'human')) return described
    return { ...described, ...(mote && { mote }), ...(executorId && { executorId }),
      avatar: <ConversationMessageAvatar speaker={speaker} name={described.name} mote={mote}
        executorId={executorId} providerId={described.providerId} project={described.project} /> }
  }
}

// Subscribe only to the canonical authors in this mounted input surface. Session
// output/status and other senders cannot re-render it or start avatar reads.
function useFocusSpeakerResolver(messages: readonly ConversationRecord[], visible: boolean, local = true): FocusDescribeSpeaker {
  const external = useMemo(() => messages.flatMap(message => message.author?.kind === 'external' ? [message.author] : []), [messages])
  const owner = useMemo(() => {
    const records = messages.filter(message => message.author?.kind === 'external'), first = records[0]
    return first?.executionHostId && first.sourceHostId && records.every(record => record.executionHostId === first.executionHostId && record.sourceHostId === first.sourceHostId)
      ? { hostId: first.executionHostId, sourceHostId: first.sourceHostId } : undefined
  }, [messages])
  const profiles = useChannelActorProfiles(external, owner, visible)
  const ids = useMemo(() => [...new Set(messages.flatMap(message => message.speaker?.role === 'agent' ? [message.speaker.id] : []))], [messages])
  const selectFacts = useMemo(() => createConversationSpeakerFactsSelector(ids), [ids])
  const scope = useMemo(() => ({ sessionIds: visible ? ids : [], navigation: false }), [ids, visible])
  const facts = useObservedAppStore('speaker', visible, scope, useShallow(selectFacts))
  const topics = useObservedAppStore('speaker', visible, scope, state => state.scratchTopicSnapshots)
  const icons = useObservedAppStore('speaker', visible, scope, state => state.spaceObjectIcons)
  const selfLabel = useConversationSelfLabel()
  return useMemo(() => {
    return focusSpeakerResolver(selfLabel, profiles, ids.length ? focusSpeakerMetadata(ids) : undefined, local)
  }, [ids, facts, topics, icons, profiles, selfLabel, local])
}

type LatestInputs = { messages: readonly ConversationRecord[]; loading: boolean; error: Error | null; observationError: Error | null; windowFrozen: boolean; windowIncomplete: boolean; refresh(): Promise<void> }
const EMPTY_LATEST_INPUTS: LatestInputs = { messages: [], loading: false, error: null, observationError: null, windowFrozen: false, windowIncomplete: false, refresh: async () => {} }
type PreviewOrigin = { scope: string; runtimeId: string | null | undefined; presentationReference: SessionHistoryReference }
function originalRecipient(contexts: readonly FocusContext[], origin: PreviewOrigin, message: ConversationRecord) {
  const { hostId, agentSessionId } = origin.presentationReference
  return contexts.find(context => context.id === agentSessionId && context.hostId === hostId &&
    context.access?.identity.runtimeId === origin.runtimeId && (!context.access || context.access.identity.agentSessionId === message.agentSessionId))
}

type NativeWindow = {
  scope: string; reference: SessionHistoryReference | undefined
  port?: ConversationReadApi; runtimeId?: string | null | undefined; presentationReference?: SessionHistoryReference | undefined
  frame?: ConversationWindowSnapshot | undefined
  page: AgentSessionHistoryPage | null; timeline: AgentTimelineSnapshot | undefined; messages: readonly ConversationRecord[]
  work: (FocusWorkFacts & { tracks: ReadonlyMap<string, AgentFocusHistoryIdentity | undefined>; firstAt: number }) | null
  loading: boolean; error: string | null; capturedError: string | null; rotated: boolean; read: boolean
  capturedCursor?: string | null | undefined; latest?: LatestInputs | undefined
  earlier?(): Promise<unknown>; newer?(): Promise<unknown>; refresh?(): Promise<void>
}
const EMPTY_NATIVE_WINDOW: NativeWindow = { scope: '', reference: undefined, page: null, timeline: undefined, messages: [], work: null, loading: false, error: null, capturedError: null, rotated: false, read: false }
type ReadingWindow = FocusReadingWindow<NativeWindow>
type MessagePage = readonly ConversationRecord[]
type RoutedMessages = { pages: MessagePage[]; trackKey: string; messages: MessagePage; routes: ReadonlyMap<string, string> }

/** Sources sharing one presentation share the observed track. Preserve their
 * order and keep the first public record ID, including across source pages. */
function routeMessages(pages: MessagePage[], trackKey: string, prior?: RoutedMessages): RoutedMessages {
  if (prior?.trackKey === trackKey && pages.length === prior.pages.length && pages.every((page, i) => page === prior.pages[i])) return prior
  const routes = new Map<string, string>(), messages: ConversationRecord[] = []
  for (const page of pages) for (const message of page) {
    const id = message.id
    if (routes.has(id)) continue
    routes.set(id, trackKey)
    messages.push(message)
  }
  return { pages, messages, routes, trackKey }
}

/** Each admitted Context keeps one original public view. Inactive leaves park it without reads. */
const FocusInputSource = memo(function FocusInputSource({ reference, port, runtimeId, presentationReference, scope, active, historical, pinned, onChange }: {
  reference: SessionHistoryReference; port: ConversationReadApi; runtimeId?: string | null | undefined; presentationReference?: SessionHistoryReference | undefined; scope: string; active: boolean; historical: boolean; pinned: ConversationRecord | undefined; onChange(part: NativeWindow): void
}) {
  const previous = useRef<readonly ConversationRecord[]>([])
  const view = useConversationView(port, reference, active, { identity: scope,
    diagnostics: desktopConversationDiagnostics('focus-preview'), beforeCommit: frame => {
    if (!pinned || !previous.current.some(record => record.id === pinned.id)) return true
    return projectConversationWindow(frame).records.some(record => record.id === pinned.id && record.event?.revision === pinned.event?.revision)
  } })
  const projection = useMemo(() => view.reading ? describeConversationWindow(view.reading) : null, [view.reading])
  const messages = useMemo(() => projection?.records.filter(record => record.role !== 'process') ?? EMPTY_LATEST_INPUTS.messages, [projection])
  previous.current = messages
  useEffect(() => { view.acceptHeld() }, [pinned, view.acceptHeld])
  // A parked reader still owns its page turn. Only a new original window
  // gets another automatic request, even if it opens on the same connection.
  const requestedEarlier = useRef<{ port: ConversationReadApi; windowId: string } | null>(null)
  const windowId = view.snapshot?.window.id, readEarlier = view.earlier
  const earlier = useCallback(() => {
    // A click always turns its own page. Entering history in the same action
    // must not also schedule the automatic turn.
    if (windowId) requestedEarlier.current = { port, windowId }
    return readEarlier()
  }, [port, windowId, readEarlier])
  useEffect(() => {
    if (!historical || !active || !windowId || !view.hasMore || view.loading || view.held) return
    if (requestedEarlier.current?.port === port && requestedEarlier.current.windowId === windowId) return
    // During reconnection the displayed frame may still belong to the old
    // connection. Only the reader that accepted this view can turn its page.
    let current = true
    void view.settle().then(result => {
      if (!current || result?.snapshot !== view.snapshot) return
      requestedEarlier.current = { port, windowId }
      void readEarlier()
    })
    return () => { current = false }
  }, [port, active, historical, windowId, view.snapshot, view.loading, view.held, view.hasMore, view.settle, readEarlier])
  useLayoutEffect(() => {
    onChange({ ...EMPTY_NATIVE_WINDOW, reference, port, runtimeId, presentationReference, scope, frame: view.snapshot ?? undefined,
      page: projection?.historyPage ?? null, timeline: projection?.captured, messages,
      loading: view.loading, error: view.error ? presentError(view.error) : null,
      capturedError: view.observationError ? presentError(view.observationError) : view.held ? 'The pinned original frame is retained. Close its preview to accept newer records.' : null,
      rotated: Boolean(view.snapshot?.window.outside.older || view.snapshot?.window.outside.newer), read: !!view.snapshot,
      capturedCursor: view.snapshot?.window.navigation.older ?? (view.snapshot ? null : undefined),
      earlier, newer: view.newer, refresh: view.refresh,
      latest: { messages, loading: view.loading, error: view.error, observationError: view.observationError,
        windowFrozen: view.historical, windowIncomplete: Boolean(view.snapshot?.window.outside.older), refresh: view.refresh } })
  }, [reference, port, runtimeId, presentationReference, scope, projection, messages, view.snapshot, view.loading, view.error, view.observationError, view.historical, view.held, earlier, onChange])
  return null
})

/** Presentation retention of whole accepted frames, never a private native/captured merge. */
function useFocusInputWindow(deleted: ReadonlySet<string>, control: SessionHistoryReference | undefined, port: ConversationReadApi | undefined, runtimeId: string | null | undefined, presentationReference: SessionHistoryReference | undefined, scope: string, enabled: boolean, historical: boolean, pinned: ConversationRecord | undefined, pinnedScope: string | undefined) {
  const [window, setWindow] = useState<ReadingWindow>(EMPTY_READING_WINDOW)
  const windowRef = useRef(window); windowRef.current = window
  const pin = useRef(pinnedScope); pin.current = pinnedScope
  const selected = useRef(scope); selected.current = scope
  const [admitPartition] = useState(createFocusReadingBudget)
  const revoked = useRef(deleted); revoked.current = deleted
  useLayoutEffect(() => {
    if (!deleted.size) return
    const before = windowRef.current
    const remaining = admitPartition(before, { deleted }, selected.current, pin.current)
    if (remaining !== before) { windowRef.current = remaining; setWindow(remaining) }
  }, [deleted, admitPartition])
  const admit = useCallback((next: NativeWindow) => {
    if (focusRecordDeleted(revoked.current, next.reference, next.runtimeId)) return
    const result = admitPartition(windowRef.current, next, selected.current, pin.current)
    windowRef.current = result; setWindow(result)
  }, [admitPartition])
  useEffect(() => {
    if (!enabled || !control || !port || windowRef.current.partitions.has(scope)) return
    admit({ ...EMPTY_NATIVE_WINDOW, reference: control, port, runtimeId, presentationReference, scope })
  }, [control?.hostId, control?.agentSessionId, port, runtimeId, presentationReference, scope, enabled, admit])
  const observeWork = useCallback((reference: SessionHistoryReference, items: readonly AgentTimelineItem[], identity: AgentFocusHistoryIdentity | undefined) => {
    // Visible tracks supply already observed work even when there is no
    // selected conversation. This partition has no port and starts no reader.
    if (!items.length) return
    const workScope = JSON.stringify(['work', reference.hostId, reference.agentSessionId])
    const before = windowRef.current.partitions.get(workScope) ?? { ...EMPTY_NATIVE_WINDOW, scope: workScope, reference }
    const merged = mergeFocusWorkItems(before.work?.items ?? EMPTY_FOCUS_WORK_ITEMS, items)
    if (before.work && merged === before.work.items) return
    const identities = new Map(before.work?.identities)
    const tracks = new Map<string, AgentFocusHistoryIdentity | undefined>()
    for (const item of merged) {
      if (!identities.has(item.id)) identities.set(item.id, identity)
      const original = identities.get(item.id)
      tracks.set(focusTimelineTrackKey(reference.agentSessionId, original, reference.hostId), original)
    }
    // mergeFocusWorkItems publishes an ordered, immutable partition.
    admit({ ...before, work: { items: merged, identities, tracks, firstAt: merged[0]!.createdAt, trimmed: before.work?.trimmed ?? false, error: before.work?.error ?? null } })
  }, [admit])
  const current = window.partitions.get(scope) ?? EMPTY_NATIVE_WINDOW
  const readers = [...window.partitions].flatMap(([key, part]) => {
    if (!part.reference || !part.port) return []
    const active = enabled && key === scope
    // Inactive views keep custody of their accepted frame. The selected
    // reader resumes observation through the current connection.
    return [<FocusInputSource key={key} scope={key} active={active} historical={key === scope && historical}
      reference={part.reference} port={active && port ? port : part.port} runtimeId={part.runtimeId}
      presentationReference={part.presentationReference} pinned={key === pinnedScope ? pinned : undefined} onChange={admit} />]
  })
  return { ...current, window, readers, observeWork, continueReading: () => void current.earlier?.(), refresh: () => void current.refresh?.() }
}

// Long-lived cleanup must not own the Track render scope and its complete Session.
function focusTrackPresenceCleanup(key: string, onPresence: (key: string, present: boolean) => void, selected: boolean, onCurrentPresence: (present: boolean) => void) {
  return () => { onPresence(key, false); if (selected) onCurrentPresence(false) }
}
function focusTrackEventCleanup(key: string, onEventChanged: (key: string) => void) {
  return () => onEventChanged(key)
}

function trackAgentFacts(session: Parameters<typeof observeAgentSession>[0], now: number) {
  const semantic = session.semanticStatus
  return { control: session.control, label: session.label, processState: session.processState,
    disconnected: session.status.state === 'disconnected', activity: observeAgentSession(session, now).semantic,
    semantic, stale: semantic && semanticStatusStale(semantic, now) }
}

// Observe the original row once per replacement or clock tick. Other Store writes
// must not spread a Session or traverse its native children.
function createTrackAgentSelector(sessionId: string, now: number) {
  let previous: WeakRef<Parameters<typeof observeAgentSession>[0]> | undefined
  let facts: ReturnType<typeof trackAgentFacts> | undefined
  return (state: Pick<ReturnType<typeof useAppStore.getState>, 'sessions'>) => {
    const row = sessionPresentationById(state.sessions).get(sessionId)
    const agent = row?.kind === 'agent' ? row : undefined
    if (agent && agent === previous?.deref()) return facts
    previous = agent ? new WeakRef(agent) : undefined
    if (!agent) return facts = undefined
    const next = trackAgentFacts(agent, now)
    // Core pairs a working tail by state, entry time and freshness. A clock
    // refresh within that same interval does not change the displayed segment.
    if (facts && facts.control === next.control && facts.semantic?.state === next.semantic?.state &&
      facts.semantic?.stateEnteredAt === next.semantic?.stateEnteredAt && facts.stale === next.stale) next.semantic = facts.semantic
    return facts = next
  }
}

/** The time scale carries position and extent. Keep this surface for
 * the actual message excerpt and the original cover. */
function FocusWorkLabel({ end, cue, insets }: {
  insets: { left: number; right: number; captionBelow?: boolean } | undefined
  end: FocusWorkInterval['end']; cue?: FocusClip | undefined
}) {
  const Icon = !cue ? ThemeObjectActivityIcon : cue.source === 'Query' ? ThemeConversationIncomingIcon
    : cue.source === 'Reply' ? ThemeConversationOutgoingIcon : ThemeFileImageIcon
  const fallback = end === 'current' ? 'Working' : end === 'observation-gap' ? 'Observation gap' : end === 'unknown' ? 'End unknown' : 'Work observed'
  const { captionBelow, ...offsets } = insets ?? {}
  const caption = <span aria-hidden="true" className="recent-focus__clip-body">
    {cue?.image && !cue.frames && <ThemeFileImageIcon size={12} />}<span dir="auto">{cue?.text ?? fallback}</span>
  </span>
  return <>
    <span className="recent-focus__work-label" aria-hidden="true" style={offsets} data-film={!!cue?.frames?.length || undefined} data-caption-below={captionBelow}>
      {!captionBelow && <><span className="recent-focus__clip-header"><Icon size={11} /></span>{caption}</>}
      {cue?.frames?.length ? <TimelineFilmStrip frames={cue.frames} cover={cue.cover} /> : null}
    </span>
    {captionBelow && caption}
  </>
}

function messageCounts(inputs: number, replies: number, observations: number, interactions: number, systems: number) {
  const count = (n: number, noun: string, plural = noun + 's') => n + ' ' + (n === 1 ? noun : plural)
  const parts = [count(inputs, 'input'), count(replies, 'reply', 'replies')]
  if (observations || interactions) parts.push(count(observations, interactions ? 'observation' : 'reply observation'))
  if (interactions) parts.push(count(interactions, 'recorded interaction'))
  if (observations || interactions || systems) parts.push(count(systems, 'system message'))
  const last = parts.pop()
  return parts.join(', ') + ' and ' + last
}

function messageDetails(records: readonly ConversationRecord[], byId: ReadonlyMap<string, FocusClipCue>, time: FocusTimeFormatters) {
  const story = focusClipStory(records.flatMap(record => byId.get(record.id) ?? []).sort((a, b) => a.at - b.at))
  return story ? focusClipDetails(story, time) : undefined
}

function clipDescription(cue: FocusClip | undefined) {
  return cue ? `, ${cue.source} during this interval${cue.frames ? `, ${cue.frames.length} image${cue.frames.length > 1 ? 's, use left or right arrow to preview' : ''}` : cue.image ? ' with image' : ''}, ${cue.text}` : ''
}

const FocusTimeTrack = memo(function FocusTimeTrack({ track, selected, nativeMessages, mountedMessages, recordedMessageTracks, retainedWork, observeWork, observing, window, now, scaleWidth, lanePath, laneProject, laneSummary, time, onSelect, onPreview, onDismiss, onInspect, onInspectWork, onPresence, onEvent, onEventChanged, onCurrentPresence }: {
  track: FocusTimelineTrack; selected: boolean; window: FocusTimeWindow; now: number; scaleWidth: number
  onEvent(trackKey: string, key: string, facts: FocusTimelineEventFacts, target: HTMLElement, immediate?: boolean): void
  onEventChanged(trackKey: string): void
  onCurrentPresence(present: boolean): void
  nativeMessages?: readonly ConversationRecord[] | undefined
  mountedMessages: boolean
  recordedMessageTracks?: ReadonlyMap<string, string> | undefined
  retainedWork?: FocusWorkFacts | undefined
  observing: boolean
  observeWork(reference: SessionHistoryReference, items: readonly AgentTimelineItem[], identity: AgentFocusHistoryIdentity | undefined): void
  lanePath?: string | undefined; laneProject?: string | undefined; laneSummary?: string | null | undefined
  time: FocusTimeFormatters
  onSelect(id: string, context?: FocusContext): void; onPreview(track: FocusTimelineTrack, message: ConversationRecord, target: HTMLElement, interactive: boolean, immediate?: boolean, records?: readonly ConversationRecord[], nearby?: readonly FocusMessageLine[]): void; onDismiss(messageId: string, exit?: React.MouseEvent<HTMLElement>): void
  onInspect(segment: FocusTimeSegment, anchor: HTMLElement): void; onInspectWork(segment: FocusWorkInterval, track: FocusTimelineTrack, anchor: HTMLElement): void; onPresence(key: string, present: boolean): void
}) {
  const displayPath = usePathDisplay()
  const { clock, dateClock } = time
  const { current: context, segments, identity, sessionId } = track
  const gutter = useRef<HTMLSpanElement>(null)
  const originalSource = !!context?.access || mountedMessages
  const trackHost = context?.hostId ?? track.inputReference?.hostId ?? identity?.hostId
  const follow = observing && !originalSource && trackHost !== undefined
  const scope = useMemo(() => ({ sessionIds: follow ? [sessionId] : [], navigation: false }), [follow, sessionId])
  const localIdentity = useObservedAppStore('timeTrack', observing, scope, state => follow &&
    sessionPresentationById(state.sessions).get(sessionId)?.hostId === trackHost)
  // Coalesce Store notifications only until this row renders. A new work record
  // must pair with the latest heartbeat at the same instant as Core's projection.
  const observedAt = Date.now()
  const selectAgent = localIdentity ? createTrackAgentSelector(sessionId, observedAt) : () => undefined
  const local = useObservedAppStore('timeTrack', observing, scope, useShallow(selectAgent))
  const source = context?.access?.session
  const agent = source?.kind === 'agent' ? trackAgentFacts(source, observedAt) : local
  const userName = useObservedAppStore('timeTrack', observing, scope, state => localIdentity ? state.agentNames[sessionId] : undefined)
  const sessionControl = agent?.control
  const canonicalSessionId = sessionControl?.agentSessionId ?? context?.control?.agentSessionId ?? context?.access?.identity.agentSessionId
  const selectPrompt = useMemo(() => createFirstPromptSelector(sessionId), [sessionId])
  const selectWork = useMemo(() => createFocusWorkSelector(sessionId), [sessionId])
  const firstPrompt = useObservedAppStore('timeTrack', observing, scope, state => local && focusTimelineForSession(state.timelines[sessionId], canonicalSessionId) ? selectPrompt(state) : null)
  const localWorkItems = useObservedAppStore('timeTrack', observing, scope, state => localIdentity && focusTimelineForSession(state.timelines[sessionId], canonicalSessionId)
    ? selectWork(state) : EMPTY_FOCUS_WORK_ITEMS)
  const timeline = context?.access?.timeline
  useSessionTimelineObservation(sessionId, sessionControl,
    !originalSource && observing && context?.kind === 'agent' && sessionControl?.hostId === context.hostId)
  const name = context?.access ? context.name : agentDisplayName({ userName,
    firstPrompt: firstPrompt && focusClipText(firstPrompt),
    fallbackLabel: agent?.label ?? context?.name ?? identity?.name ?? sessionId,
    providerLabel: agentProviderLabel(context?.providerId ?? identity?.providerId ?? '') })
  const observedName = !context && identity?.name && identity.name !== name ? identity.name : undefined
  const trackRecords = useMemo(() => nativeMessages?.filter(item =>
    !recordedMessageTracks?.has(item.id) || recordedMessageTracks.get(item.id) === track.key) ?? EMPTY_LATEST_INPUTS.messages,
  [nativeMessages, recordedMessageTracks, track.key])
  // Record facts are checked when observed; the slowly refreshed playhead is not their arrival fence.
  const messages = useMemo(() => { const observedNow = Date.now(); return trackRecords.filter(item =>
    item.recordedAt !== undefined && Number.isFinite(item.recordedAt)
    && item.recordedAt >= window.start && item.recordedAt <= window.end && item.recordedAt <= observedNow) }, [trackRecords, window, now])
  const messageGroups = useMemo(() => focusMessageMarkers(messages, window, scaleWidth), [messages, window, scaleWidth])
  // Same-fact window replies must not cancel a pending hover. Only the displayed group's facts matter.
  const messageGroupVersion = useMemo(() => JSON.stringify(messageGroups.map(group => [group.startAt, group.endAt,
    group.records.map(record => [record.id, record.role, record.author?.kind, Boolean(record.input)])])), [messageGroups])
  const describeMessageSpeaker = useFocusSpeakerResolver(originalSource ? EMPTY_LATEST_INPUTS.messages : messages, observing, !originalSource)
  const position = focusTimePosition(now, window)
  const liveNow = context?.processState === 'running' && position >= 0 && position <= 100
  const activitySemantic = agent?.activity ?? context?.activitySemantic
  const semanticActive = activitySemantic === undefined || activitySemantic === 'active'
  const currentStateLabel = activitySemantic === 'unknown' ? 'Activity unknown' : activitySemantic === 'unsupported' ? 'Activity not reported' : context?.stateLabel
  const working = context?.kind === 'agent' && context.processState === 'running' && context.state === 'working' && semanticActive
  const ownWorkItems = useMemo(() => originalSource ? timeline?.items.filter(item => !!item.activityState) ?? EMPTY_FOCUS_WORK_ITEMS : localWorkItems, [originalSource, timeline, localWorkItems])
  const retainedHere = retainedWork
  const retainedItems = useMemo(() => {
    const items = retainedHere?.items
    if (!items?.length || canonicalSessionId === undefined) return items
    const matching = items.filter(item => item.agentSessionId === canonicalSessionId)
    return matching.length ? matching : undefined
  }, [retainedHere?.items, canonicalSessionId])
  const workItems = retainedItems ?? (context ? ownWorkItems : EMPTY_FOCUS_WORK_ITEMS)
  const semantic = agent?.semantic
  const runId = sessionControl?.run.runId
  const available = working && !!agent && !agent.disconnected
  // The public projector sees changes to typed facts/current semantic truth.
  // Viewport/Now changes only clip its current/open result below.
  const workHistory = useMemo(() => projectFocusWorkHistory(workItems, context ? ownWorkItems : EMPTY_FOCUS_WORK_ITEMS, { now: observedAt, ...(runId ? { current: {
    run: { runId }, processState: agent!.processState, ...(semantic ? { semanticStatus: semantic } : {}), available
  } } : {}) }), [workItems, ownWorkItems, !!context, runId, agent?.processState, semantic?.state, semantic?.stateEnteredAt, agent?.stale, available])
  useLayoutEffect(() => {
    if (observing && context && ownWorkItems.length) observeWork({ hostId: context.hostId, agentSessionId: sessionId }, ownWorkItems, identity)
  }, [observing, context?.hostId, sessionId, ownWorkItems, identity?.name, identity?.kind, identity?.hostId, identity?.workspacePath, identity?.providerId, identity?.project?.id, identity?.project?.name, identity?.branch, identity?.topicId, observeWork])
  // Start provenance changes with work facts, not the playhead or viewport.
  // Retained facts win over canonical facts, including duplicate starts.
  const workSegments = useMemo(() => {
    const starts = new Map<string, AgentTimelineItem>()
    for (const items of [workItems, ownWorkItems]) for (const item of items) {
      if (!item.activityState || !('state' in item.activityState) || item.activityState.state !== 'working') continue
      const key = JSON.stringify([item.createdAt, item.activityState.run.runId])
      if (!starts.has(key)) starts.set(key, item)
    }
    return workHistory.segments.flatMap(segment => {
      const start = starts.get(JSON.stringify([segment.startAt, segment.run.runId]))
      if (start && retainedHere?.identities?.has(start.id) && focusTimelineTrackKey(sessionId, retainedHere.identities.get(start.id), track.inputReference?.hostId ?? context?.hostId ?? identity?.hostId) !== track.key) return []
      return [{ segment, identity: start ? retainedHere?.identities?.get(start.id) : undefined }]
    })
  }, [workHistory, workItems, ownWorkItems, retainedHere?.identities, sessionId, track.key, track.inputReference?.hostId, context?.hostId, identity?.hostId])
  const workIntervals = workSegments.flatMap(({ segment, identity }) => {
    const clipped = clipFocusWorkInterval(segment, window, now)
    return clipped ? [{ segment, identity, ...clipped }] : []
  })
  const work = working && !workHistory.coverage.recorded && !workHistory.segments.some(segment => segment.end === 'current')
    ? focusWorkSegment(context.workingEnteredAt, window, now) : null
  // The shared reader owns any opened partition, including an empty one.
  // Only an unopened current track may use its own accepted compact Timeline.
  const needsCues = !!work || workIntervals.length > 0
  const framesFor = useMemo(() => trackHost && observing && !originalSource
    ? (record: ConversationRecord) => focusFilmFrames(record, trackHost, originalSource) : undefined,
  [trackHost, observing, originalSource])
  const selectCues = useMemo(() => createFocusClipSelector(framesFor), [sessionId, framesFor])
  const compactCues = useObservedAppStore('timeTrack', observing, scope, state =>
    needsCues && !nativeMessages && context && localIdentity && canonicalSessionId
      ? selectCues(focusTimelineForSession(state.timelines[sessionId], canonicalSessionId)) : EMPTY_CLIP_CUES)
  const cues = useMemo(() => nativeMessages
    ? focusClipCues(trackRecords, canonicalSessionId ?? sessionId, framesFor)
    : !needsCues ? EMPTY_CLIP_CUES : context?.access ? selectCues(focusTimelineForSession(timeline, canonicalSessionId)) : compactCues,
  [needsCues, nativeMessages, trackRecords, canonicalSessionId, sessionId, context?.access, selectCues, timeline, timeline?.revision, timeline?.items, timeline?.stream, compactCues, framesFor])
  const messagesById = useMemo(() => nativeMessages && focusMessageCues(cues), [cues, nativeMessages])
  const keyframes = useKeyframes(needsCues && !originalSource && observing && trackHost === 'local' && canonicalSessionId
    ? 'terminal:' + canonicalSessionId : undefined)
  const clipCues = useMemo(() => addFocusKeyframes(cues, keyframes), [cues, keyframes])
  const entered = work?.enteredAt
  const { matches, currentCue } = useMemo(() => {
    const fallback = entered === undefined ? undefined : { startAt: entered, end: 'current' as const, endAt: null, run: runId ? { runId } : context?.runId ? { runId: context.runId } : undefined }
    const spans = fallback ? [...workHistory.segments, fallback] : [...workHistory.segments]
    const matches = matchFocusClipCues(spans, clipCues, now)
    return { matches, currentCue: fallback && matches.get(fallback) }
  }, [workHistory.segments, entered, runId, context?.runId, clipCues, now])
  // A replacement reader frame carrying the same visible excerpts keeps a
  // pending hover alive, just like a replacement group of the same markers.
  const clipVersion = useMemo(() => JSON.stringify([...matches.values()].map(clip =>
    [clip.counts, clip.dialogue.map(cue => [cue.source, cue.text, cue.at]),
      clip.shots.map(shot => [shot.frame.key, shot.at, shot.source, shot.text])])), [matches])
  const imageVersion = useMemo(() => messagesById?.size ? JSON.stringify(Array.from(messagesById,
    ([id, cue]) => [id, cue.text, cue.source, cue.frames?.map(frame => frame.key)])) : '', [messagesById])
  const gapAt = workHistory.coverage.gaps && !workIntervals.length ? workItems.at(-1)?.createdAt : undefined
  const gapVisible = gapAt !== undefined && gapAt >= window.start && gapAt <= Math.min(now, window.end)
  const gapPosition = gapVisible ? focusTimePosition(gapAt!, window) : undefined
  const present = !!(segments.length || messages.length || liveNow || work || workIntervals.length || gapVisible)
  useLayoutEffect(() => {
    onPresence(track.key, present)
    if (selected) onCurrentPresence(present)
    return focusTrackPresenceCleanup(track.key, onPresence, selected, onCurrentPresence)
  }, [track.key, present, selected, onPresence, onCurrentPresence])
  const visitVersion = useMemo(() => JSON.stringify(segments.map(segment => [segment.focusedAt, segment.end, segment.identity])), [segments])
  // This track already owns these subscriptions. Expire its disposable event
  // intent when its facts change; never change the fixed conversation Reader.
  useLayoutEffect(() => {
    onEventChanged(track.key)
    return focusTrackEventCleanup(track.key, onEventChanged)
  }, [track.key, runId, agent?.processState, semantic?.state, semantic?.stateEnteredAt, agent?.stale, activitySemantic, ownWorkItems, retainedWork?.items, visitVersion, messageGroupVersion, clipVersion, imageVersion, time.zone, onEventChanged])
  if (!present) return null
  // Each mounted track contributes only its clipped facts to the project header.
  // Message icons can move to avoid collisions. Their summary stays at the original time.
  // Keep a distinct clickable cut, but avoid painting a second copy of the
  // same still immediately beside a cover. Reuse the existing gap calculation.
  const coverEdges = messagesById?.size ? new Map<string, number>() : undefined
  const labelInsets = (left: number, width: number, clip?: FocusClip) => {
    const insets = focusClipInsets(messageGroups, scaleWidth, left, width)
    if (coverEdges && clip?.cover) {
      const first = clip.frames?.[clip.cover.slots[0]!]
      const start = left * scaleWidth / 100 + (insets?.left ?? 0)
      const end = (left + width) * scaleWidth / 100 - (insets?.right ?? 0)
      if (first && end - start >= 36) coverEdges.set(first.key, clip.cover.source === 'Query' ? start : end)
    }
    // Use the continuous strip below the markers if sharing their widest
    // gap with the poster would reduce the recap to a couple of letters.
    if (insets && clip && !clip.attachmentOnly) {
      const pixels = width * scaleWidth / 100
      const gap = pixels - insets.left - insets.right
      if (pixels >= 52 && gap < (clip.cover ? 150 : 100)) return { ...insets, captionBelow: true }
    }
    return insets
  }
  const currentInsets = work ? labelInsets(work.left, work.width, currentCue) : undefined
  const placedWork = workIntervals.map(interval => {
    const cue = matches.get(interval.segment)
    return { ...interval, cue, insets: labelInsets(interval.left, interval.width, cue) }
  })
  const workingBand = workIntervals.map(({ left, width }) => `M${left} 10h${width}`).join('')
    + (work ? `M${work.left} 10h${work.width}` : '')
  const latestVisit = segments.at(-1)
  const status = liveNow ? currentStateLabel ?? 'Online'
    : gapVisible ? 'Observation gap'
    : workIntervals.length ? 'Work recorded'
    : latestVisit ? 'Focused ' + time.minuteClock(latestVisit.focusedAt)
    : 'History'
  const liveLabel = working && !work && !workIntervals.some(item => item.segment.end === 'current')
    ? `${currentStateLabel} · Work start unknown` : currentStateLabel
  const currentFact = `Run alive · ${liveLabel} · Run start unknown`
  const path = context ? lanePath ?? context.workspace?.branch : [identity?.branch, identity?.topicId].filter(Boolean).join(' / ')
  const project = context ? laneProject ?? context.workspaceName : identity?.project?.name
  const disclosure = {
    label: `Inspect ${name} Context`, scope: JSON.stringify([track.key, context?.runId, context?.hostId, context?.workspacePath, context?.topicId]),
    reference: () => {
      const avatar = gutter.current!.querySelector<HTMLElement>('.agent-avatar')!
      const header = gutter.current!.closest('.recent-focus')!.querySelector<HTMLElement>('.recent-focus__header')!
      return { contextElement: header, getBoundingClientRect() {
        const bounds = avatar.getBoundingClientRect()
        return new DOMRect(bounds.left, header.getBoundingClientRect().top, bounds.width, 0)
      } }
    },
    ...(context?.kind === 'terminal' || identity?.kind === 'terminal' ? { mark: <ThemeObjectTerminalIcon size={12} /> } : !context && !identity?.providerId ? { mark: <ThemeObjectHistoryIcon size={12} /> } : {}),
    content: <><header><strong>{context ? name : identity?.name ?? sessionId}</strong><span>{context ? currentStateLabel : 'Retained history'}</span></header>
      <p className="recent-focus__context-location">{project ?? 'Project not recorded'}{path ? <small>{path}</small> : null}</p>
      {context?.detail ? <p className="recent-focus__context-task">{context.detail}</p> : null}
      {context && laneSummary && laneSummary !== context.detail ? <p className="recent-focus__context-topic"><span>Topic summary</span>{laneSummary}</p> : null}
      <footer>{context?.lastActivityAt ? <span>Last activity <time>{dateClock(context.lastActivityAt)}</time></span> : !context ? <span>Observed identity · Current state not recorded</span> : <span>Current Context</span>}<span>{context ? 'Click to open' : segments.length ? 'Click to inspect' : 'Read-only history'}</span></footer>
    </>
  }
  const hoverEvent = (key: string, facts: () => FocusTimelineEventFacts) => ({
    onMouseEnter: (event: React.MouseEvent<HTMLElement>) => onEvent(track.key, key, facts(), event.currentTarget),
    onMouseLeave: (event: React.MouseEvent<HTMLElement>) => onDismiss(key, event),
    onFocus: (event: React.FocusEvent<HTMLElement>) => onEvent(track.key, key, facts(), event.currentTarget, true),
    onBlur: () => onDismiss(key)
  })
  return <div className="recent-focus__track" data-focus-timeline-id={sessionId} data-focus-timeline-key={context ? focusContextIdentityKey(context.hostId, sessionId) : undefined} data-focus-current={selected || undefined} data-history-only={!context ? 'true' : undefined}>
    <TimelineBand>
      {workingBand && <path data-band="working" d={workingBand} />}
      {segments.length > 0 && <path data-band="visits" d={segments.map(({ left, width }) =>
        width ? `M${left} 14h${width}` : `M${left} 12v4`).join('')} />}
      {messageGroups.length > 0 && <path data-band="messages" d={messageGroups.map(group => `M${group.anchorFraction * 100} 1v6`).join('')} />}
      {gapPosition !== undefined && <path data-band="gap" d={`M${gapPosition} 8v5`} />}
      {liveNow && <path data-band="online" d={`M${position} 4v.01`} />}
    </TimelineBand>
    <span ref={gutter} className="recent-focus__gutter" title={`${name} · ${identity?.workspacePath ? displayPath(identity.workspacePath, identity.hostId) : context?.workspacePath ? displayPath(context.workspacePath, context.hostId) : 'Historical identity not recorded'}${path ? ` · ${path}` : ''}`}>
      <span className="recent-focus__identity"><AgentAvatar sessionId={!originalSource && observing && context?.kind === 'agent' ? sessionId : undefined} executorId={context?.executorId} visible={observing} animateWork={false} label={name} inlineLabel={name} providerId={context?.providerId ?? identity?.providerId ?? undefined} state={context?.state} size={14} disclosure={disclosure}
        onOpen={context ? () => onSelect(context.id, context) : segments.length ? () => {
          const anchor = gutter.current?.querySelector<HTMLElement>('.agent-avatar')
          if (anchor) onInspect(segments[0]!, anchor)
        } : undefined} />
      <small className="recent-focus__state" data-working={liveNow && working || undefined}>
        <span>{status}</span>
        {messages.length > 0 && <span className="recent-focus__record-total" aria-label={`${messages.length} loaded records`}><ThemeConversationMixedIcon size={10} />{messages.length}</span>}
        {(observedName || path) && <span className="recent-focus__path">{observedName ? `Observed as ${observedName}` : path}</span>}
      </small></span>{!context ? <ThemeObjectHistoryIcon size={10} aria-label={segments.length ? 'Retained focus observation' : 'Retained input records'} /> : null}{selected ? <span className="recent-focus__current" aria-label="Current Context"><ThemeActionLocateIcon size={10} aria-hidden="true" /></span> : null}</span>
    <div className="recent-focus__lane" style={{ '--timeline-marker-size': `${TIMELINE_MARKER_SIZE}px`, '--timeline-marker-height': `${TIMELINE_MARKER_HEIGHT}px` } as React.CSSProperties}>
      {position >= 0 && position <= 100 ? <span className="recent-focus__playhead" data-now={now} style={{ left: `${position}%` }} aria-hidden="true" /> : null}
      {work && context ? <button type="button" className="recent-focus__working is-current" data-clip-source={currentCue?.source} data-timeline-start={Math.max(window.start, work.enteredAt)} data-working-entered-at={work.enteredAt} data-working-through={Math.min(now, window.end)} data-run-id={context.runId}
        style={{ left: `${work.left}%`, width: `${work.width}%` }}
        aria-label={`Return to ${name}, working since ${dateClock(work.enteredAt)}, Run start unknown${clipDescription(currentCue)}`}
        {...hoverEvent(`work:${track.key}:${work.enteredAt}`, () => focusWorkingFacts({ startAt: work.enteredAt, startKnown: true, endAt: now, end: 'current' }, time, undefined, { name, project }, now, currentCue))}
        onClick={() => onSelect(context.id, context)}>
        <FocusWorkLabel insets={currentInsets} end="current" cue={currentCue} />
      </button> : null}
      {placedWork.map(({ segment, identity: workIdentity, left, width, through, cue, insets }) => {
        return <button data-clip-source={cue?.source} key={`${segment.run.runId}:${segment.startAt}`} type="button"
          className={`recent-focus__working recent-focus__working--history${segment.end === 'current' ? ' is-current' : ''}${!segment.startKnown ? ' has-unknown-start' : ''}${segment.end === 'unknown' || segment.end === 'observation-gap' ? ' has-unknown-end' : ''}`}
          data-timeline-start={Math.max(window.start, segment.startAt)} data-work-end={segment.end} data-working-entered-at={segment.startAt} data-working-through={through} data-run-id={segment.run.runId}
          style={{ left: `${left}%`, width: `${width}%` }}
          aria-label={`${context ? 'Return to' : 'Inspect'} ${name} work observation, ${segment.startKnown ? 'started' : 'observed'} ${dateClock(segment.startAt)}, ${segment.endAt === null ? 'end not recorded' : segment.end === 'current' ? 'currently working' : `through ${dateClock(segment.endAt)}`}${clipDescription(cue)}`}
          {...hoverEvent(`work:${track.key}:${segment.run.runId}:${segment.startAt}`, () => focusWorkingFacts(segment, time, workIdentity, context ? { name, ...(segment.end === 'current' ? { project } : {}) } : undefined, now, cue))}
          onClick={event => context ? onSelect(context.id, context) : onInspectWork(segment, track, event.currentTarget)}
          onContextMenu={event => { event.preventDefault(); onInspectWork(segment, track, event.currentTarget) }}>
          <FocusWorkLabel insets={insets} end={segment.end} cue={cue} />
        </button>
      })}
      {gapPosition !== undefined ? <span className="recent-focus__work-gap" data-timeline-at={gapAt} data-side={gapPosition > 50 || (liveNow && gapPosition > 0 && (position - gapPosition) * scaleWidth / 100 < 18) ? 'left' : undefined} tabIndex={0} role="img" style={{ left: `${gapPosition}%` }} aria-label={`${name}, working history observation gap; working start and end not recorded`} {...hoverEvent(`gap:${track.key}:${gapAt}`, () => focusGapFacts(name, gapAt, time))}><ThemeStatusUnknownIcon size={6} /></span> : null}
      {liveNow && context ? <button type="button" className={`recent-focus__live${working ? ' is-working' : ''}`} data-timeline-at={now} data-run-state="running" data-run-id={context.runId}
        style={{ left: `${position}%` }} aria-label={`Return to ${name}, ${currentFact}, current time ${clock(now)}`}
        {...hoverEvent(`live:${track.key}`, () => focusLiveFacts(name, liveLabel, project, now, time))} onClick={() => onSelect(context.id, context)}><ThemeStatusPresenceRunningIcon size={6} /></button> : null}
      {segments.map((item, index) => <button key={`${item.focusedAt}:${index}`} type="button" className={`recent-focus__segment${selected ? ' is-current' : ''}${item.end === undefined ? ' is-open' : ''}`}
        style={{ left: `${item.left}%`, width: item.width === undefined ? undefined : `${item.width}%` }}
        data-timeline-start={Math.max(window.start, item.focusedAt)} data-focused-at={item.focusedAt} data-known-end={item.end} aria-current={selected ? 'true' : undefined}
        aria-label={`${context ? 'Return to' : 'Inspect focus in'} ${context ? name : item.identity?.name ?? name}, focused at ${dateClock(item.focusedAt)}${item.end === undefined ? ', next focus not recorded' : ''}`}
        {...hoverEvent(`focus:${track.key}:${item.focusedAt}`, () => focusVisitFacts(item, time))}
        onClick={event => context ? onSelect(sessionId, context) : onInspect(item, event.currentTarget)}><span>{clock(item.focusedAt)}</span></button>)}
      {messageGroups.map(({ records, startAt, endAt, fraction, anchorFraction }, index) => {
        const message = records[0]!, multiple = records.length > 1
        const inputs = records.filter(record => record.role === 'message' && (record.input || record.author?.kind !== 'agent')).length, replies = records.filter(record => record.role === 'message' && record.author?.kind === 'agent' && !record.input).length
        const observations = records.filter(record => record.role === 'observation').length
        const systems = records.filter(record => record.role === 'notice').length, interactions = records.filter(record => record.role === 'interaction').length
        const recordKind = Number(inputs > 0) + Number(replies > 0) + Number(systems > 0) + Number(observations > 0) + Number(interactions > 0) > 1 ? 'mixed' : observations ? 'observation' : interactions ? 'interaction' : message.kind
        const recordCounts = multiple ? messageCounts(inputs, replies, observations, interactions, systems) : ''
        const recordedRange = startAt === endAt ? `at ${time.detailed(startAt)}` : `from ${time.detailed(startAt)} through ${time.detailed(endAt)}`
        const speaker = message.speaker!
        const described = describeMessageSpeaker(speaker)
        const anchorOffset = (anchorFraction - fraction) * scaleWidth
        // Share the empty space between markers. Labels never expand the
        // hit area or feed back into grouping and timestamp placement.
        const label = needsCues ? null : focusMarkerLabelSpace(messageGroups, index, scaleWidth)
        const action = multiple ? `${records.length} records` : observations ? 'Observation'
          : systems ? 'Notice' : interactions ? 'Interaction' : replies ? 'Reply'
          : message.input ? 'Input' : speaker.role === 'human' ? 'You' : speaker.role === 'external' ? 'External' : 'Message'
        const voice = focusMessageVoice(message)
        const groupVoice = multiple && records.some(record => focusMessageVoice(record) !== voice) ? 'mixed' : voice
        const Voice = voice && voiceIcon[voice]
        const entry = messagesById?.get(message.id)
        const image = messagesById?.size ? records.find(record => messagesById.get(record.id)?.image) : undefined
        const shot = image && messagesById?.get(image.id)
        const adjacent = shot?.frames?.[0] && coverEdges?.get(shot.frames[0].key)
        const sharedStill = adjacent !== undefined && Math.abs(fraction * scaleWidth - adjacent) <= TIMELINE_MARKER_SIZE
        const nearby = () => focusMessageContext(messageGroups, index, messagesById, describeMessageSpeaker, time)
        const inspectGroup = (target: HTMLElement, immediate = false) => onEvent(track.key, message.id, {
          kind: 'messages', name, event: multiple ? `${records.length} conversation records` : shot?.source === 'Query' ? 'Your image' : 'Reply image', time: recordedRange,
          ...(messagesById?.size && messageDetails(records, messagesById, time)),
          nearby: nearby(),
          project: identity?.project ? `Observed Context project · ${identity.project.name}` : 'Project not recorded',
          note: multiple ? `${recordCounts}. Click to choose an original record.` : 'Click to open the original message.'
        }, target, immediate)
        return <button key={message.id} type="button" className={`recent-focus__message${multiple ? ' recent-focus__message--group' : ''}`} data-image-source={shot?.source} data-voice={groupVoice}
          aria-description={voice === 'a2a' && !multiple ? 'Agent-to-agent message' : shot ? multiple ? 'Includes image messages. Open to choose an original.' : 'Image attached. Open the original message.' : undefined}
          data-message-id={message.id} data-message-ids={JSON.stringify(records.map(record => record.id))} data-message-raw-ids={JSON.stringify(records.map(record => record.rawId))} data-conversation-item-refs={JSON.stringify(records.map(conversationItemRef))} data-record-count={records.length} data-message-raw-id={message.rawId} data-message-source={message.source.kind} data-timeline-at={startAt} data-message-at={startAt} data-message-through={endAt} data-message-author={multiple ? undefined : speaker.role} data-record-kind={recordKind} data-input-message-id={message.input?.id}
          style={{ left: `${fraction * 100}%` }} data-anchor-fraction={anchorFraction} data-display-fraction={fraction} aria-label={multiple ? `${records.length} conversation records in ${name} ${recordedRange}, including ${recordCounts}. Open recorded messages.` : speaker.nativeCollaboration ? `Native collaboration in ${name} at ${clock(message.recordedAt!)}, from ${described.name}` : speaker.role === 'external' ? `External message in ${name} at ${clock(message.recordedAt!)}, from ${described.name}, channel ${speaker.external?.actor.application.domain ?? 'not recorded'}, conversation ${speaker.external?.externalConversationId ?? 'not recorded'}` : message.role === 'interaction' ? `Recorded interaction in ${name} at ${clock(message.recordedAt!)}` : message.role === 'observation' ? `${COLLECTED_REPLY_TITLE} · ${name} at ${clock(message.recordedAt!)}, author ${speaker.role === 'unknown' ? 'not recorded' : speaker.id}` : speaker.role === 'system' ? `System message in ${name} at ${clock(message.recordedAt!)}, from ${speaker.id}` : speaker.role === 'agent' ? `${message.input ? 'Agent input' : 'Agent reply'} in ${name} at ${clock(message.recordedAt!)}, sender ${speaker.id}` : speaker.role === 'human' ? `Your message in ${name} at ${clock(message.recordedAt!)}` : `Prompt in ${name} at ${clock(message.recordedAt!)}, sender not recorded`}

          onMouseEnter={event => { if (multiple || shot) inspectGroup(event.currentTarget); else onPreview(track, message, event.currentTarget, false, false, undefined, nearby()) }} onMouseLeave={event => onDismiss(message.id, event)}
          onFocus={event => { if (!(event.relatedTarget instanceof Element && event.relatedTarget.closest('.recent-focus__message-preview'))) { if (multiple || shot) inspectGroup(event.currentTarget, true); else onPreview(track, message, event.currentTarget, false, true, undefined, nearby()) } }} onBlur={() => onDismiss(message.id)}
          onClick={event => onPreview(track, message, event.currentTarget, true, false, multiple ? records : undefined)}>{Math.abs(anchorOffset) > .1 ? <span className="timeline-marker-stem" data-anchor-side={anchorOffset < 0 ? 'left' : 'right'} style={{ left: `calc(50% + ${Math.min(0, anchorOffset)}px)`, width: `${Math.abs(anchorOffset)}px` }} aria-hidden="true" /> : null}{multiple ? <><span className="recent-focus__message-count">{records.length > 99 ? '99+' : records.length}</span>{recordKind !== 'system-message' && recordKind !== 'observation' && recordKind !== 'interaction' ? <span className="recent-focus__message-direction" aria-hidden="true">{recordKind === 'mixed' ? <ThemeConversationMixedIcon size={7} /> : observations ? <ThemeObjectHistoryIcon size={12} /> : replies ? <ThemeConversationOutgoingIcon size={7} /> : <ThemeConversationIncomingIcon size={7} />}</span> : null}</> : <>
            {shot && <span className="recent-focus__image-cut" aria-hidden="true">
              {!sharedStill && shot.frames?.length ? <TimelineFilmStrip frames={shot.frames} /> : <ThemeFileImageIcon size={13} />}
            </span>}
            {!shot && <span className="recent-focus__message-avatar"><FocusSpeakerAvatar speaker={speaker} identity={described} size={16} /></span>}
            {Voice && <span className="recent-focus__voice-icon" aria-hidden="true"><Voice size={8} /></span>}
          </>}{label && <span className="recent-focus__marker-label" data-side={label.side}
            aria-hidden="true" style={{ maxWidth: label.width }}>
            {!multiple && entry?.text || action}
          </span>}</button>
      })}
    </div>
  </div>
})

const FocusTimeProject = memo(function FocusTimeProject({ project, registered, currentContext, onCurrentPresence, onEvent, onEventChanged, messagesByTrack, messagesByReference, recordedMessageTracks, workByReference, observeWork, observing, window, now, scaleWidth, lanesByContext, time, onSelect, onPreview, onDismiss, onInspect, onInspectWork }: {
  project: FocusTimelineProject; registered: boolean; currentContext: Pick<FocusContext, 'id' | 'hostId'> | null
  onCurrentPresence(present: boolean): void
  onEvent(trackKey: string, key: string, facts: FocusTimelineEventFacts, target: HTMLElement, immediate?: boolean): void
  onEventChanged(trackKey: string): void
  messagesByTrack: ReadonlyMap<string, { messages: readonly ConversationRecord[]; runtimeId: string | null | undefined }>; messagesByReference: ReadonlyMap<string, readonly ConversationRecord[]>
  recordedMessageTracks: ReadonlyMap<string, ReadonlyMap<string, string>>
  workByReference: ReadonlyMap<string, FocusWorkFacts>
  observing: boolean
  observeWork(reference: SessionHistoryReference, items: readonly AgentTimelineItem[], identity: AgentFocusHistoryIdentity | undefined): void
  window: FocusTimeWindow; now: number; scaleWidth: number
  lanesByContext: ReadonlyMap<string, FocusProjectLane>
  time: FocusTimeFormatters
  onSelect(id: string, context?: FocusContext): void; onPreview(track: FocusTimelineTrack, message: ConversationRecord, target: HTMLElement, interactive: boolean, immediate?: boolean, records?: readonly ConversationRecord[], nearby?: readonly FocusMessageLine[]): void
  onDismiss(id: string, exit?: React.MouseEvent<HTMLElement>): void; onInspect(segment: FocusTimeSegment, anchor: HTMLElement): void
  onInspectWork(segment: FocusWorkInterval, track: FocusTimelineTrack, anchor: HTMLElement): void
}) {
  const [collapsed, setCollapsed] = useState(false)
  const present = useRef(new Set<string>())
  const [, notifyPresence] = useState(0)
  const observePresence = useCallback((key: string, visible: boolean) => {
    if (present.current.has(key) === visible) return
    if (visible) present.current.add(key); else present.current.delete(key)
    notifyPresence(revision => revision + 1)
  }, [])
  const count = project.tracks.filter(track => present.current.has(track.key)).length
  return <section className="recent-focus__project" data-timeline-project={project.key} hidden={count === 0}>
    <button type="button" className="recent-focus__project-heading" aria-label={`${collapsed ? 'Expand' : 'Collapse'} project ${project.name}`} aria-expanded={!collapsed} title={`${project.name} · ${count} Contexts · Project summary, not Run duration${project.tracks.some(track => track.inputProjectObserved) ? ' · Observed Context project; message-time project not recorded' : ''}`} onClick={() => setCollapsed(value => !value)}>
      <span className="recent-focus__gutter">{collapsed ? <ThemeNavigationDisclosureIcon size={11} /> : <ThemeNavigationDownIcon size={11} />}{registered && project.workspaceId ? <ProjectIcon workspaceId={project.workspaceId} name={project.name} /> : <ThemeObjectHistoryIcon size={12} />}<strong>{project.name}</strong><small>{count}</small></span>
      <span className="recent-focus__project-summary" aria-hidden="true" />
    </button>
    <div className="recent-focus__project-tracks" data-collapsed={collapsed} inert={collapsed} aria-hidden={collapsed || undefined}>
      {project.tracks.map(track => {
        const lane = track.current ? lanesByContext.get(focusContextIdentityKey(track.current.hostId, track.sessionId)) : undefined
        const prior = !track.current ? messagesByTrack.get(track.key) : undefined
        return <FocusTimeTrack key={track.key} track={track} selected={!!track.current && track.sessionId === currentContext?.id && track.current.hostId === currentContext.hostId} onEvent={onEvent} onEventChanged={onEventChanged} onCurrentPresence={onCurrentPresence} recordedMessageTracks={recordedMessageTracks.get(JSON.stringify([track.current?.hostId ?? track.inputReference?.hostId ?? track.identity?.hostId, track.sessionId]))} retainedWork={workByReference.get(JSON.stringify([track.current?.hostId ?? track.inputReference?.hostId ?? track.identity?.hostId, track.sessionId]))} observeWork={observeWork} observing={observing && !collapsed} nativeMessages={track.current ? messagesByReference.get(JSON.stringify([track.current.hostId, track.sessionId])) : prior?.messages} mountedMessages={prior?.runtimeId !== undefined} window={window} now={now} scaleWidth={scaleWidth} lanePath={lane?.labels.slice(1).join(' / ')} laneProject={lane?.labels[0]} laneSummary={lane?.summary} time={time} onSelect={onSelect} onPreview={onPreview} onDismiss={onDismiss} onInspect={onInspect} onInspectWork={onInspectWork} onPresence={observePresence} />
      })}
    </div>
  </section>
})

function FocusTimelineLegend({ active, reading, sources, serviceNotice, latestIncomplete, onRead }: { active: boolean; reading: ReadingWindow; sources: number; serviceNotice: string | null; latestIncomplete: boolean; onRead(anchor: HTMLElement): void }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const readingNext = useRef(false)
  const dormantClose = useRef(false)
  if (!active) dormantClose.current = true
  useEffect(() => { if (!active) setOpen(false) }, [active])
  const read = reading.sourceCount
  const incomplete = reading.trimmed || latestIncomplete
  return <Dialog.Root open={active && open} onOpenChange={next => { if (next && active) dormantClose.current = false; setOpen(next) }}>
    <Dialog.Trigger asChild><button ref={trigger} data-focus-window-control type="button" className="recent-focus__coverage-button" aria-label="Timeline meaning and coverage" title={serviceNotice ?? (incomplete ? "Some history is outside this bounded window. Current activity is shown independently." : "Working, focused visits, running processes and history coverage")}><ThemeActionHelpIcon size={12} /><span>{serviceNotice ? "Updates paused" : incomplete ? "Partial history" : read ? `${read} read` : "History"}</span></button></Dialog.Trigger>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="dialog-surface recent-focus__legend-dialog" onEscapeKeyDown={event => { event.preventDefault(); setOpen(false) }} onPointerDownCapture={event => event.stopPropagation()} onCloseAutoFocus={event => { if (dormantClose.current || readingNext.current) { event.preventDefault(); readingNext.current = false } }}>
        <header><Dialog.Title>Timeline meaning and coverage</Dialog.Title><Dialog.Close asChild><button type="button" className="icon-button" aria-label="Close timeline meaning and coverage"><ThemeActionCloseIcon size={14} /></button></Dialog.Close></header>
        <Dialog.Description>Each mark shows a different fact. Empty space does not prove nothing happened.</Dialog.Description>
        <dl className="recent-focus__legend-definitions">
          <dt><i data-focus-fact="now" />Now</dt><dd>The current moment, not an activity interval.</dd>
          <dt><i data-focus-fact="working" />Working</dt><dd>A confirmed current working state with a known start. Recorded work bands come from accepted state observations. Missing older observations are not reconstructed from messages or focus visits.</dd>
          <dt><i data-focus-fact="focus" />Focused</dt><dd>When a Context received focus. This is not its execution duration.</dd>
          <dt><ThemeStatusPresenceRunningIcon size={7} data-focus-fact="alive" />Running</dt><dd>A live Run at Now. Being online does not mean it is working.</dd>
        </dl>
        <section className="recent-focus__legend-coverage" aria-label="Input coverage">
          <strong>{read} {read === 1 ? 'source' : 'sources'} read · {sources} available</strong>
          {serviceNotice ? <p role="status">{serviceNotice}</p> : null}
          <p>Current working states and online markers do not depend on the history reading budget.</p>
          {latestIncomplete ? <p>Some latest conversation records are outside the bounded window. Open conversation records to read earlier pages or refresh the source.</p> : null}
          <p>The current Context can also show latest inputs. This count describes explicitly read history sources.</p>
          <p>Other sources have not been read. Select one in conversation records to add its real records to this window.</p>
          <p>Conversation records without a recorded time remain in the record reader. Earlier pages, missing native identities and unavailable sources are explained there.</p>
          <p>{reading.trimmed ? 'Older read records or sources were released. Re-read a source or continue its earlier pages to inspect them.' : 'The history reading window retains up to 200 state observations, 90 native and 200 captured conversation records within 12 MiB. It does not cover the entire history.'}</p>
          <p>Scroll the tracks to see more Contexts. Focus visits are limited to retained observations.</p>
        </section>
        <footer><Button type="button" onClick={() => { readingNext.current = true; setOpen(false); if (trigger.current) onRead(trigger.current) }}>Open conversation records</Button></footer>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}

function FocusHistoryObservation({ segment, anchor, time, onClose }: { segment: FocusTimeSegment; anchor: HTMLElement; time: FocusTimeFormatters; onClose(): void }) {
  const displayPath = usePathDisplay()
  const identity = segment.identity
  const dateClock = time.detailed
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}><DocumentOverlayPortal component={Dialog.Portal}>
    <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
    <Dialog.Content className="confirmation-dialog dialog-surface recent-focus__observation" onCloseAutoFocus={event => { event.preventDefault(); if (anchor.isConnected && anchor.ownerDocument.activeElement === anchor.ownerDocument.body) anchor.focus() }}>
      <Dialog.Title className="confirmation-dialog__title">{identity?.name ?? segment.sessionId}</Dialog.Title>
      <Dialog.Description className="confirmation-dialog__description">Retained focus observation. Reading it does not restore a Session.</Dialog.Description>
      <dl><dt>Focused</dt><dd>{dateClock(segment.focusedAt)}</dd><dt>Next focus</dt><dd>{segment.end === undefined ? 'Not recorded' : dateClock(segment.end)}</dd>
        <dt>Project</dt><dd>{identity?.project?.name ?? 'Not recorded'}</dd><dt>Branch / Topic</dt><dd>{[identity?.branch, identity?.topicId].filter(Boolean).join(' / ') || 'Not recorded'}</dd>
        <dt>Workspace</dt><dd>{identity?.workspacePath ? displayPath(identity.workspacePath, identity.hostId) : 'Not recorded'}</dd><dt>Session</dt><dd>{segment.sessionId}</dd></dl>
      <p>Focus visits are retained here. Message and execution history coverage may be incomplete.</p>
      <footer><Dialog.Close asChild><Button type="button">Close</Button></Dialog.Close></footer>
    </Dialog.Content>
  </DocumentOverlayPortal></Dialog.Root>
}
function FocusWorkingObservation({ segment, track, anchor, time, onClose }: {
  segment: FocusWorkInterval; track: FocusTimelineTrack; anchor: HTMLElement; time: FocusTimeFormatters; onClose(): void
}) {
  const endings = { 'state-change': 'Another semantic state was observed', 'run-ended': 'Run ended or was interrupted', 'observation-gap': 'Observation became unavailable', unknown: 'No subsequent observation recorded', current: 'Still working in the current confirmed Run' }
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}><DocumentOverlayPortal component={Dialog.Portal}>
    <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
    <Dialog.Content className="confirmation-dialog dialog-surface recent-focus__observation" onCloseAutoFocus={event => {
      event.preventDefault()
      if (anchor.isConnected && !anchor.closest('[inert]') && anchor.ownerDocument.activeElement === anchor.ownerDocument.body) anchor.focus()
    }}>
      <Dialog.Title className="confirmation-dialog__title">{track.current?.name ?? track.identity?.name ?? track.sessionId}</Dialog.Title>
      <Dialog.Description className="confirmation-dialog__description">Recorded working state. Reading this observation does not restore a Session or start a Run.</Dialog.Description>
      <dl><dt>{segment.startKnown ? 'Started' : 'Observed'}</dt><dd>{time.detailed(segment.startAt)}{segment.startKnown ? '' : ' · Start not recorded'}</dd>
        <dt>End</dt><dd>{segment.endAt === null ? 'Not recorded' : segment.end === 'current' ? 'Current confirmed state' : time.detailed(segment.endAt)}</dd>
        <dt>Boundary</dt><dd>{endings[segment.end]}</dd><dt>Run</dt><dd>{segment.run.runId}</dd><dt>Session</dt><dd>{track.sessionId}</dd>
        <dt>Project</dt><dd>{track.identity?.project?.name ?? 'Not recorded'} · Observed Context identity</dd></dl>
      <p>State observations do not measure CPU execution or prove task success. Older history or missing transitions may remain unknown.</p>
      <footer><Dialog.Close asChild><Button type="button">Close</Button></Dialog.Close></footer>
    </Dialog.Content>
  </DocumentOverlayPortal></Dialog.Root>
}

export const RecentFocusTimeline = memo(function RecentFocusTimeline({ entries, currentSessionId, currentContext = null, contexts, orderSubjects = contexts, lanes, hierarchy, onSelect, onSelectContext, onReveal, historyWindowRequest, catalogue: sharedCatalogue, projectScope, onToggleProjectScope, sourceStatus, visible = true }: {
  sourceStatus?: ReactNode
  entries: readonly AgentFocusHistoryEntry[]; currentSessionId: string | null; contexts: readonly FocusContext[]
  orderSubjects?: readonly FocusTimelineOrderSubject[]
  /** Pure main-Region presentation input; the Reader continues using currentSessionId. */
  currentContext?: Pick<FocusContext, 'id' | 'hostId'> | null | undefined
  lanes?: readonly FocusProjectLane[]; hierarchy?: FocusHierarchyFacts; onSelect(sessionId: string): void
  onSelectContext?: ((context: FocusContext) => void) | undefined
  onReveal?: RevealConversationItem | undefined
  historyWindowRequest?: { at: number; sequence: number } | undefined
  catalogue?: FocusHistoryCatalogue
  /** A projection of the original Focus project choice, independent of Reader and Current. */
  projectScope?: { projects: readonly { id: string; name: string }[]; label: string } | undefined
  onToggleProjectScope?: (() => void) | undefined
  visible?: boolean
}) {
  const selectContext = useCallback((id: string, context?: FocusContext) => {
    if (context && onSelectContext) onSelectContext(context)
    else onSelect(id)
  }, [onSelect, onSelectContext])
  const [mode, setMode] = useState<'compact' | 'expanded' | 'collapsed'>('compact')
  const windowChoice = useAppStore(state => state.focusTimelineWindow)
  const saveWindow = useAppStore(state => state.setFocusTimelineWindow)
  const hours = windowChoice.hours
  const [compression, setCompression] = useTimelineCompression('focus')
  const pageHours = hours * (3 * compression + 1) / 4
  // Pan locally and persist only the settled window. An explicit choice always
  // wins over a pending wheel burst, including a return to a live Now.
  const [pan, setPan] = useState<number | null>(null)
  const anchor = pan ?? windowChoice.anchor
  const pendingPan = useRef<{ at: number; timer: ReturnType<typeof setTimeout> } | null>(null)
  const finishPan = useCallback(() => {
    const pending = pendingPan.current
    if (!pending) return
    clearTimeout(pending.timer)
    pendingPan.current = null
    saveWindow({ hours, anchor: pending.at })
    setPan(null)
  }, [hours, saveWindow])
  useEffect(() => {
    window.addEventListener('pagehide', finishPan)
    return () => { window.removeEventListener('pagehide', finishPan); finishPan() }
  }, [finishPan])
  const chooseWindow = useCallback((nextHours: number, at: number | null) => {
    if (pendingPan.current) clearTimeout(pendingPan.current.timer)
    pendingPan.current = null
    setPan(null)
    saveWindow({ hours: nextHours, anchor: at })
  }, [saveWindow])
  const setHours = (value: number) => chooseWindow(value, anchor)
  const setAnchor = (at: number | null) => chooseWindow(hours, at)
  const [dateDraft, setDateDraft] = useState<string | null>(null)
  const [dateError, setDateError] = useState<string | null>(null)
  const [dateChoice, setDateChoice] = useState<FocusDateChoice | null>(null)
  useEffect(() => {
    if (!historyWindowRequest) return
    setAnchor(historyWindowRequest.at); setMode(current => current === 'collapsed' ? 'compact' : current)
    setObservation(null); setDateDraft(null); setDateError(null); setDateChoice(null)
  }, [historyWindowRequest])
  const ruler = useAppStore(state => state.focusTimelineRuler)
  const saveRuler = useAppStore(state => state.setFocusTimelineRuler)
  // System can change while the app is alive. Resolve it once per existing render
  // so the grid, date input and message clocks use the same presentation snapshot.
  const displayedTimeZone = resolvedFocusTimeZone(ruler.timeZone)
  const displayedRuler = useMemo(() => ({ ...ruler, timeZone: displayedTimeZone }), [ruler, displayedTimeZone])
  const time = useMemo(() => createFocusTimeFormatters(displayedTimeZone), [displayedTimeZone])
  const { clock, dateClock } = time
  useEffect(() => { setDateDraft(null); setDateError(null); setDateChoice(null) }, [time.zone])
  const [now, setNow] = useState(Date.now)
  const clockObserved = useRef(false)
  const [documentActive, setDocumentActive] = useState(document.visibilityState !== 'hidden')
  const documentVisible = visible && documentActive
  const [readingKey, setReadingKey] = useState<string | null>(null)
  const [readerOpen, setReaderOpen] = useState(false)
  const [currentTrackPresent, setCurrentTrackPresent] = useState(false)
  const onCurrentPresence = useCallback((present: boolean) => setCurrentTrackPresent(present), [])
  const readerOpenRef = useRef(readerOpen); readerOpenRef.current = readerOpen
  const [earlier, setEarlier] = useState(false)
  const previewFocusIntent = useRef(false)
  const [preview, setPreview] = useState<{ message: ConversationRecord | undefined; interactive: boolean; anchor: HTMLElement; initialBounds?: DOMRect | undefined; records?: readonly ConversationRecord[] | undefined; nearby?: readonly FocusMessageLine[] | undefined; event?: FocusTimelineEventFacts; eventKey?: string; eventTrack?: string; origin?: PreviewOrigin | undefined } | null>(null)
  const previewRef = useRef(preview); previewRef.current = preview
  const [previewTransit] = useState(createFocusPreviewTransit)
  const cancelPreviewIntent = previewTransit.cancel
  const [workObservation, setWorkObservation] = useState<{ segment: FocusWorkInterval; track: FocusTimelineTrack; anchor: HTMLElement } | null>(null)
  const inspectWorkObservation = useCallback((segment: FocusWorkInterval, track: FocusTimelineTrack, anchor: HTMLElement) => setWorkObservation({ segment, track, anchor }), [])
  const [observation, setObservation] = useState<{ segment: FocusTimeSegment; anchor: HTMLElement } | null>(null)
  const inspectObservation = useCallback((segment: FocusTimeSegment, anchor: HTMLElement) => setObservation({ segment, anchor }), [])
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    const observe = () => {
      const refresh = clockObserved.current
      clockObserved.current = true
      if (timer) clearInterval(timer)
      const active = document.visibilityState !== 'hidden'; setDocumentActive(active)
      if (visible && active && mode !== 'collapsed') { if (refresh) setNow(Date.now()); timer = setInterval(() => setNow(Date.now()), 30_000) }
    }
    observe(); document.addEventListener('visibilitychange', observe)
    return () => { if (timer) clearInterval(timer); document.removeEventListener('visibilitychange', observe) }
  }, [mode, visible])
  const displayPath = usePathDisplay()
  const config = useAppStore(state => state.config)
  const registeredProjects = useMemo(() => new Set(config?.workspaces.map(workspace => JSON.stringify([workspace.hostId, workspace.id]))), [config])
  const lanesByContext = useMemo(() => new Map([...focusLanesByContext(lanes ?? [])].flatMap(([key, values]) => {
    const lane = uniqueFocusLane(values)
    return lane ? [[key, lane] as const] : []
  })), [lanes])
  const savedHeight = useAppStore(state => state.focusTimelineHeight)
  const saveHeight = useAppStore(state => state.setFocusTimelineHeight)
  const savedNameWidth = useAppStore(state => state.focusTimelineNameWidth)
  const saveNameWidth = useAppStore(state => state.setFocusTimelineNameWidth)
  const timelineRef = useRef<HTMLElement>(null)
  const nameHandleRef = useRef<HTMLDivElement>(null)
  const [nameMaximum, setNameMaximum] = useState(FOCUS_TIMELINE_NAME_WIDTH_MAX)
  const nameWidth = Math.min(nameMaximum, Math.max(FOCUS_TIMELINE_NAME_WIDTH_MIN, savedNameWidth))
  const applyNameWidth = useCallback((draft: number) => {
    const rendered = Math.min(nameMaximum, Math.max(FOCUS_TIMELINE_NAME_WIDTH_MIN, draft))
    timelineRef.current?.style.setProperty('--focus-name-width', `${rendered}px`)
    nameHandleRef.current?.setAttribute('aria-valuenow', String(rendered))
  }, [nameMaximum])
  const nameResize = useSidebarResize<HTMLDivElement>({
    isOpen: mode !== 'collapsed', resizable: visible && mode !== 'collapsed', defaultWidth: FOCUS_TIMELINE_NAME_WIDTH_DEFAULT, width: savedNameWidth,
    minWidth: FOCUS_TIMELINE_NAME_WIDTH_MIN, maxWidth: nameMaximum, deltaSign: 1,
    setWidth: saveNameWidth, onDraftWidthChange: applyNameWidth
  })
  useLayoutEffect(() => {
    if (!documentVisible || mode === 'collapsed') return
    const timeline = timelineRef.current
    if (!timeline || typeof ResizeObserver === 'undefined') return
    const gutter = timeline.querySelector('.recent-focus__ruler > .recent-focus__gutter')
    const scale = timeline.querySelector('.recent-focus__time-scale')
    const targets = [timeline, gutter, scale].filter((node): node is Element => node !== null)
    const widths = new Map<Element, number>()
    let active = true
    const update: ResizeObserverCallback = entries => {
      if (!active || document.visibilityState === 'hidden') return
      for (const entry of entries) widths.set(entry.target, entry.borderBoxSize[0]?.inlineSize ?? entry.contentRect.width)
      if (targets.some(target => !widths.has(target))) return
      const available = widths.get(timeline) ?? 0
      const usable = (gutter ? widths.get(gutter) ?? 0 : 0) + (scale ? widths.get(scale) ?? 0 : 0) || available
      // Measure the canvas after its existing padding and gaps, preserving time
      // space without changing a wider saved preference. Initial RO entries
      // already carry layout sizes; do not flush the parked workbench here.
      if (available > 0) setNameMaximum(Math.min(FOCUS_TIMELINE_NAME_WIDTH_MAX, Math.max(FOCUS_TIMELINE_NAME_WIDTH_MIN, Math.floor(usable - 160))))
    }
    const observer = new ResizeObserver(update)
    for (const target of targets) observer.observe(target, { box: 'border-box' })
    return () => { active = false; observer.disconnect() }
  }, [documentVisible, mode])
  const viewportRef = useRef<HTMLDivElement>(null)
  const [scaleWidth, setScaleWidth] = useState(0)
  const headerRef = useRef<HTMLElement>(null)
  const viewportIntent = useRef({ hours, now, anchor, pageHours })
  viewportIntent.current = { hours, now, anchor, pageHours }
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const wheel = (event: WheelEvent) => {
      const target = event.target
      if (!(target instanceof Element) || target.closest('button, input, select, textarea, [contenteditable="true"], .recent-focus__gutter')) return
      const timeRect = viewport.querySelector('.recent-focus__time-scale')?.getBoundingClientRect()
      const namedTimeTarget = target.closest('.recent-focus__time-scale, .recent-focus__lane, .recent-focus__project-summary')
      const blankTimeTarget = target.closest('.recent-focus__canvas, .recent-focus__viewport, .recent-focus__tracks, .recent-focus__empty')
        && timeRect && event.clientX >= timeRect.left && event.clientX <= timeRect.right
      if (!namedTimeTarget && !blankTimeTarget) return
      const width = timeRect?.width ?? 0
      const movement = focusWheelTimeDelta(event, width, event.deltaMode === 2 ? viewportIntent.current.pageHours : viewportIntent.current.hours)
      if (!movement) return
      event.preventDefault()
      const at = (pendingPan.current?.at ?? viewportIntent.current.anchor ?? viewportIntent.current.now) + movement
      if (pendingPan.current) clearTimeout(pendingPan.current.timer)
      pendingPan.current = { at, timer: setTimeout(finishPan, 180) }
      setPan(at)
      setObservation(null)
    }
    viewport.addEventListener('wheel', wheel, { passive: false })
    return () => viewport.removeEventListener('wheel', wheel)
  }, [mode, finishPan])
  const locateCurrentTrack = () => {
    const viewport = viewportRef.current
    const track = viewport?.querySelector<HTMLElement>('[data-focus-current="true"]')
    if (!viewport || !track) return
    const heading = track.closest('.recent-focus__project')?.querySelector<HTMLButtonElement>('.recent-focus__project-heading')
    if (heading?.getAttribute('aria-expanded') === 'false') heading.click()
    requestAnimationFrame(() => {
      if (!track.isConnected || track.dataset.focusCurrent !== 'true') return
      const bounds = viewport.getBoundingClientRect(), target = track.getBoundingClientRect()
      const rulerHeight = viewport.querySelector('.recent-focus__ruler')?.getBoundingClientRect().height ?? 0
      if (target.top < bounds.top + rulerHeight) viewport.scrollTop += target.top - bounds.top - rulerHeight
      else if (target.bottom > bounds.bottom) viewport.scrollTop += target.bottom - bounds.bottom
    })
  }
  const closePreview = useCallback(() => { cancelPreviewIntent(); setPreview(null); setReaderOpen(false) }, [cancelPreviewIntent])
  const inspectEvent = useCallback((trackKey: string, key: string, facts: FocusTimelineEventFacts, target: HTMLElement, immediate = false) => {
    if (previewRef.current?.interactive) return
    const open = () => {
      if (!target.isConnected || target.closest('[inert]') || document.visibilityState === 'hidden') return
      setPreview(current => current?.interactive ? current : { message: undefined, interactive: false, anchor: target, event: facts, eventKey: key, eventTrack: trackKey })
    }
    if (immediate) { previewTransit.cancel(); open() }
    else previewTransit.enter(key, open, trackKey)
  }, [previewTransit])
  const eventChanged = useCallback((trackKey: string) => {
    if (previewTransit.eventTrack === trackKey) previewTransit.cancel()
    setPreview(current => current?.eventTrack === trackKey ? null : current)
  }, [previewTransit])
  useEffect(() => {
    cancelPreviewIntent()
    setPreview(current => current?.event ? null : current)
  }, [currentContext?.id, currentContext?.hostId, cancelPreviewIntent])
  const dismissMessage = useCallback((messageId: string, exit?: React.MouseEvent<HTMLElement>) => {
    const inspected = previewRef.current
    if (inspected?.interactive) return
    previewTransit.leave(messageId, () => setPreview(current => current === inspected ? null : current),
      inspected?.anchor === exit?.currentTarget ? exit : undefined)
  }, [previewTransit])
  useEffect(() => cancelPreviewIntent, [cancelPreviewIntent])
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape' && !previewRef.current) cancelPreviewIntent() }
    document.addEventListener('keydown', dismiss)
    return () => document.removeEventListener('keydown', dismiss)
  }, [cancelPreviewIntent])
  const localCatalogue = useFocusHistorySources(!sharedCatalogue && mode !== 'collapsed' && documentVisible, undefined, false)
  const catalogue = sharedCatalogue ?? localCatalogue
  const [sourceLimit, setSourceLimit] = useState(30)
  const observations = useMemo(() => observeFocusInputTracks(entries), [entries])
  const archives = useMemo(() => focusRecordArchives(catalogue.sources), [catalogue.sources])
  useLayoutEffect(() => {
    if (!preview?.message || !archives.deleted.size) return
    const { executionHostId, agentSessionId } = preview.message
    const original = executionHostId ? { hostId: executionHostId, agentSessionId } : preview.origin?.presentationReference
    if (focusRecordDeleted(archives.deleted, original, preview.origin?.runtimeId)) closePreview()
  }, [archives.deleted, preview, closePreview])
  const sources = useMemo(() => focusRecordSources(contexts, archives, currentSessionId), [contexts, archives, currentSessionId])
  const inputKey = readingKey ?? sources.automaticKey
  const inputSource = inputKey ? sources.get(inputKey) : undefined
  const inputContext = inputKey ? sources.current.get(inputKey) : undefined
  const listedSources = useMemo(() => {
    if (!readerOpen) return []
    const choices = []
    for (const [key, source] of sources.choices()) {
      choices.push(describeFocusRecordSource(key, source, observations, displayPath))
      if (choices.length === sourceLimit) break
    }
    if (inputKey && inputSource && !choices.some(choice => choice.id === inputKey)) {
      choices.push(describeFocusRecordSource(inputKey, inputSource, observations, displayPath))
    }
    return choices
  }, [readerOpen, sources, sourceLimit, inputKey, inputSource, observations, displayPath])
  const presentationReference = useMemo(() => inputSource && ({
    hostId: inputSource.hostId, agentSessionId: 'kind' in inputSource ? inputSource.id : inputSource.agentSessionId
  }), [inputSource])
  const access = inputContext?.access
  const inputReference = useMemo(() => {
    if (!inputSource) return undefined
    if (access) return access.conversationReference
    const control = inputContext?.control
    return control ? { hostId: control.hostId, agentSessionId: control.agentSessionId } : presentationReference
  }, [inputSource, access, inputContext?.control, presentationReference])
  const inputControl = useAppStore(state => {
    const session = access ? access.session : inputContext ? sessionPresentationById(state.sessions).get(inputContext.id) : undefined
    return session?.kind === 'agent' && session.control.hostId === inputReference?.hostId &&
      session.control.agentSessionId === inputReference.agentSessionId ? session.control : undefined
  })
  const observedFocusSession = useRef(currentSessionId)
  useEffect(() => {
    cancelPreviewIntent()
    const inspected = previewRef.current
    const context = contexts.find(item => item.id === currentSessionId && (!inspected?.origin || item.hostId === inspected.origin.presentationReference.hostId))
    const selected = context?.access ? context.access.session : currentSessionId ? sessionPresentationById(useAppStore.getState().sessions).get(currentSessionId) : undefined
    // An explicit return must retain the original body and any unavailable diagnosis.
    const returningToOriginal = inspected?.interactive && (inspected.origin
      ? inspected.origin.presentationReference.agentSessionId === currentSessionId && inspected.origin.presentationReference.hostId === context?.hostId
      : inspected.message?.agentSessionId === (context?.access?.conversationReference?.agentSessionId ?? context?.control?.agentSessionId ?? currentSessionId) &&
        selected?.kind === 'agent' && inspected.message.executionHostId === selected.control.hostId)
    if (currentSessionId !== null && observedFocusSession.current !== currentSessionId && !returningToOriginal) { setPreview(null); setReaderOpen(false) }
    else setPreview(current => current?.interactive ? current : null)
    observedFocusSession.current = currentSessionId
  }, [currentSessionId, cancelPreviewIntent])
  useEffect(() => {
    cancelPreviewIntent()
    setPreview(current => current?.interactive ? current : null)
  }, [inputReference?.hostId, inputReference?.agentSessionId, inputControl?.run.runId, cancelPreviewIntent])
  const readonlyReading = !!inputReference && !inputControl
  const inputInProjectScope = !projectScope?.projects.length || (inputContext && lanes?.some(lane =>
    lane.contextRefs.some(ref => ref.hostId === inputContext.hostId && ref.id === inputContext.id)
    && projectScope.projects.some(project => project.id === JSON.stringify([lane.hostId, lane.projectId]))))
  const readingEnabled = mode !== 'collapsed' && documentVisible && !!inputReference && (readingKey !== null || !!preview?.interactive || !!inputInProjectScope)
  const historical = earlier || readonlyReading
  // The viewport filters a bounded snapshot; it is not another reading intent.
  const readingScope = JSON.stringify([inputKey, access?.identity.runtimeId, inputReference?.hostId, inputReference?.agentSessionId, inputControl?.run.runId])
  const nativeWindow = useFocusInputWindow(archives.deleted, inputReference, access ? access.conversationPort : api.conversation, access?.identity.runtimeId, presentationReference, readingScope, readingEnabled, historical, preview?.message, preview?.origin?.scope)
  // A retired source has no mounted track to supply work. Use only the
  // explicitly selected, accepted frame, including its typed process headers.
  // The original reader owns coverage and paging. No detail fetch is needed.
  const archivedFrame = readingEnabled && readingKey !== null && !inputContext ? nativeWindow.frame : undefined
  const observeWork = nativeWindow.observeWork
  useLayoutEffect(() => {
    if (!archivedFrame || !inputReference || archivedFrame.hostId !== inputReference.hostId ||
      archivedFrame.agentSessionId !== inputReference.agentSessionId) return
    const items: AgentTimelineItem[] = []
    for (const unit of archivedFrame.units) for (const { original } of unit.records) {
      const source = original.kind === 'deferred' ? original.item : original
      if (source.kind === 'captured' && source.item.agentSessionId === inputReference.agentSessionId && source.item.activityState) items.push(source.item)
    }
    if (items.length) observeWork(inputReference, items, resolveFocusInputTrack(observations, inputReference).identity)
  }, [archivedFrame, inputReference, observations, observeWork])
  const latest = nativeWindow.latest ?? EMPTY_LATEST_INPUTS
  const readSources = useMemo(() => [...nativeWindow.window.partitions.values()].filter(part => part.reference && (part.page || part.timeline || part.work)).map(part => ({
    scope: part.scope, runtimeId: part.runtimeId, reference: part.presentationReference ?? part.reference!, originalReference: part.reference!, messages: part.messages, conversationRead: !!(part.page || part.timeline), work: part.work, capturedError: part.capturedError
  })), [nativeWindow.window.partitions])
  const priorMessages = useRef(new Map<string, RoutedMessages>())
  const { readMessagesByReference, recordedMessageTracks } = useMemo(() => {
    const grouped = new Map<string, { reference: SessionHistoryReference; pages: MessagePage[] }>()
    for (const source of readSources) {
      if (!source.conversationRead && !source.messages.length) continue
      const key = focusContextIdentityKey(source.reference.hostId, source.reference.agentSessionId)
      const group = grouped.get(key)
      if (group) group.pages.push(source.messages)
      else grouped.set(key, { reference: source.reference, pages: [source.messages] })
    }
    const next = new Map<string, RoutedMessages>()
    const readMessagesByReference = new Map<string, MessagePage>()
    const recordedMessageTracks = new Map<string, ReadonlyMap<string, string>>()
    for (const [key, { reference, pages }] of grouped) {
      const group = routeMessages(pages, resolveFocusInputTrack(observations, reference).key, priorMessages.current.get(key))
      next.set(key, group)
      readMessagesByReference.set(key, group.messages)
      recordedMessageTracks.set(key, group.routes)
    }
    priorMessages.current = next
    return { readMessagesByReference, recordedMessageTracks }
  }, [readSources, observations])
  const projected = inputKey && inputReference ? historical
    ? readMessagesByReference.get(inputKey) ?? EMPTY_LATEST_INPUTS.messages
    : latest.messages : EMPTY_LATEST_INPUTS.messages
  const inputMessages = useMemo(() => projected.filter(item => item.agentSessionId === inputReference?.agentSessionId), [projected, inputReference?.agentSessionId])
  const messagesByReference = useMemo(() => {
    const result = new Map(readMessagesByReference)
    if (inputKey && inputReference && !historical) result.set(inputKey, inputMessages)
    return result
  }, [readMessagesByReference, inputKey, inputReference, historical, inputMessages])

  const inputNativeSource = useMemo(() => inputMessages.find(item => item.source.kind === 'native')?.source, [inputMessages])
  const sourceIdentity = inputNativeSource?.kind === 'native' ? JSON.stringify([inputNativeSource.providerId, inputNativeSource.nativeSessionId]) : undefined
  const observedNativeSource = useRef<{ scope: string; source: string } | undefined>(undefined)
  useEffect(() => {
    if (!sourceIdentity) return
    if (observedNativeSource.current?.scope === readingScope && observedNativeSource.current.source !== sourceIdentity) {
      cancelPreviewIntent()
      setPreview(current => current?.origin?.scope !== readingScope ? current
        : readerOpenRef.current && current.interactive ? { ...current, message: undefined, origin: undefined } : null)
    }
    observedNativeSource.current = { scope: readingScope, source: sourceIdentity }
  }, [sourceIdentity, readingScope, cancelPreviewIntent])
  useEffect(() => {
    if (!documentVisible) { setObservation(null); setWorkObservation(null); previewFocusIntent.current = false; cancelPreviewIntent(); setPreview(current => current?.interactive ? current : null) }
    if (mode === 'collapsed') { cancelPreviewIntent(); setPreview(null); setObservation(null); setWorkObservation(null); setReaderOpen(false); setReadingKey(null); setEarlier(false) }
  }, [documentVisible, mode, cancelPreviewIntent])
  const drag = useRef<{ y: number; height: number; next: number } | null>(null)
  const [draftHeight, setDraftHeight] = useState<number | null>(null)
  const [maximum, setMaximum] = useState(FOCUS_TIMELINE_HEIGHT_MAX)
  const [headerHeight, setHeaderHeight] = useState(28)
  const minimum = Math.min(Math.max(FOCUS_TIMELINE_HEIGHT_MIN, headerHeight + 8 + 24 + 26 + TRACK_HEIGHT + 1), maximum)
  const height = Math.min(maximum, Math.max(minimum, draftHeight ?? savedHeight))
  useEffect(() => {
    const parent = timelineRef.current?.parentElement
    if (!parent || typeof ResizeObserver === 'undefined') return
    const update = () => {
      const available = parent.getBoundingClientRect().height
      if (available > 0) setMaximum(Math.min(FOCUS_TIMELINE_HEIGHT_MAX, Math.max(28, Math.floor((available - 36) / 2))))
      const measuredHeader = headerRef.current?.getBoundingClientRect().height ?? 0
      if (measuredHeader > 0) setHeaderHeight(Math.ceil(measuredHeader))
    }
    const observer = new ResizeObserver(update)
    observer.observe(parent)
    if (headerRef.current) observer.observe(headerRef.current)
    update()
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!visible) return
    const move = (event: PointerEvent) => {
      if (!drag.current) return
      drag.current.next = Math.min(maximum, Math.max(minimum, drag.current.height + drag.current.y - event.clientY))
      setDraftHeight(drag.current.next)
    }
    const stop = () => {
      if (!drag.current) return
      saveHeight(drag.current.next); drag.current = null; setDraftHeight(null)
      document.body.style.cursor = ''; document.body.style.userSelect = ''
    }
    const cancel = () => {
      if (!drag.current) return
      drag.current = null; setDraftHeight(null)
      document.body.style.cursor = ''; document.body.style.userSelect = ''
    }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', stop); window.addEventListener('pointercancel', cancel); window.addEventListener('blur', stop)
    return () => { cancel(); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', cancel); window.removeEventListener('blur', stop) }
  }, [visible, maximum, minimum, saveHeight])
  const effectiveAnchor = anchor ?? now
  const range = useMemo(() => focusTimeWindow(effectiveAnchor, hours, compression), [effectiveAnchor, hours, compression])
  const multiDay = compression > 1 && time.calendarDate(range.start) !== time.calendarDate(range.end)
  const guideTime = useCallback((at: number) => multiDay ? `${time.shortDate(at)} ${time.clock(at)}` : time.clock(at), [multiDay, time])
  const tracks = useMemo(() => focusTimeSegments(entries, range, now), [entries, range, now])
  const workByReference = useMemo(() => {
    const result = new Map<string, FocusWorkFacts>()
    for (const source of readSources) {
      const key = JSON.stringify([source.reference.hostId, source.reference.agentSessionId])
      if (source.work) result.set(key, source.work)
      else if (source.capturedError && !result.has(key)) result.set(key, { items: EMPTY_FOCUS_WORK_ITEMS, trimmed: false, error: source.capturedError })
    }
    return result
  }, [readSources])
  const readInputTracks = useMemo(() => {
    const result = new Map<string, ReturnType<typeof resolveFocusInputTrack> & { reference: SessionHistoryReference; messages: MessagePage; runtimeId: string | null | undefined; work: NativeWindow['work'] }>()
    for (const source of readSources) {
      const { reference, work } = source
      const remember = (key: string, identity: AgentFocusHistoryIdentity | undefined, messages?: MessagePage) => {
        const before = result.get(key)
        result.set(key, { sessionId: reference.agentSessionId, key, identity, reference,
          runtimeId: before?.messages.length ? before.runtimeId : source.runtimeId,
          messages: messages ?? before?.messages ?? EMPTY_LATEST_INPUTS.messages, work: work ?? before?.work ?? null })
      }
      if (source.messages.length) {
        const { key, identity } = resolveFocusInputTrack(observations, reference)
        remember(key, identity, readMessagesByReference.get(focusContextIdentityKey(reference.hostId, reference.agentSessionId)))
      }
      if (work) for (const [key, identity] of work.tracks) remember(key, identity)
    }
    return [...result.values()]
  }, [readSources, observations, readMessagesByReference])
  // Cache the first possible timestamp, not a visibility verdict. Now and the
  // right edge can move independently of this page's records.
  const firstMessageInRange = useMemo(() => new WeakMap<MessagePage, number>(), [range.start])
  const visibleInputTracks = useMemo(() => {
    const recordedThrough = Math.min(Date.now(), range.end)
    return readInputTracks.filter(source => {
      if (source.work && source.work.firstAt <= Math.min(now, range.end)) return true
      let first = firstMessageInRange.get(source.messages)
      if (first === undefined) {
        first = Infinity
        for (const { recordedAt } of source.messages) {
          if (recordedAt !== undefined && Number.isFinite(recordedAt) && recordedAt >= range.start) first = Math.min(first, recordedAt)
        }
        firstMessageInRange.set(source.messages, first)
      }
      return first <= recordedThrough
    })
  }, [readInputTracks, range, now, firstMessageInRange])
  const previewTargets = useRef({ readSources, contexts, selectContext }); previewTargets.current = { readSources, contexts, selectContext }
  const inspectMessage = useCallback((track: FocusTimelineTrack, message: ConversationRecord, target: HTMLElement, interactive: boolean, immediate = false, records?: readonly ConversationRecord[], nearby?: readonly FocusMessageLine[]) => {
    if (!interactive && previewRef.current?.interactive) return
    // Capture the marker's address before a delayed hover or recipient selection
    // can replace it. The preview must not retain a reader or its entire frame.
    const hostId = track.current?.hostId ?? track.inputReference?.hostId ?? track.identity?.hostId
    const source = previewTargets.current.readSources.find(item => item.conversationRead && item.reference.hostId === hostId &&
      item.reference.agentSessionId === track.sessionId && item.originalReference.agentSessionId === message.agentSessionId &&
      (!message.executionHostId || message.executionHostId === item.originalReference.hostId))
    const origin = source && { scope: source.scope, runtimeId: source.runtimeId, presentationReference: source.reference }
    const open = () => {
      if (!target.isConnected || target.closest('[inert]') || document.visibilityState === 'hidden') return
      const { contexts, selectContext } = previewTargets.current
      previewFocusIntent.current = interactive
      // Resolve the original presentation of the record's recipient, never its author or a same-ID Host.
      const recipient = interactive && origin && originalRecipient(contexts, origin, message)
      // Selecting the recipient can replace this marker in the same commit.
      const initialBounds = recipient ? target.getBoundingClientRect() : undefined
      setPreview(current => !interactive && current?.interactive ? current : { message, interactive, anchor: target, initialBounds, records, nearby, origin })
      if (recipient) selectContext(recipient.id, recipient)
    }
    if (interactive || immediate) { previewTransit.cancel(); open() }
    else previewTransit.enter(message.id, open)
  }, [previewTransit])
  const messagesByTrack = useMemo(() => new Map(readInputTracks.map(source => [source.key, source])), [readInputTracks])
  // A viewport filters facts, not the page's established display order.
  const orderCandidates = useMemo(() => focusTimelineOrderCandidates(orderSubjects, lanes ?? [], entries, readInputTracks), [orderSubjects, lanes, entries, readInputTracks])
  const [timelineOrder, setTimelineOrder] = useState(() => createFocusTimelineOrder(orderCandidates))
  useLayoutEffect(() => { setTimelineOrder(before => extendFocusTimelineOrder(before, orderCandidates)) }, [orderCandidates])
  const grouping = useMemo(() => ({ lanes, tracks, visibleInputTracks, timelineOrder }), [lanes, tracks, visibleInputTracks, timelineOrder])
  const previousGroups = useRef<{ grouping: typeof grouping; contexts: readonly FocusContext[]; projects: FocusTimelineProject[] } | null>(null)
  const groupedProjects = useMemo(() => {
    const previous = previousGroups.current
    const updated = previous?.grouping === grouping ? replaceFocusTimelineContext(previous.projects, previous.contexts, contexts) : undefined
    const projects = updated ?? orderFocusTimelineProjects(
      groupFocusTimeline(contexts, grouping.lanes ?? [], grouping.tracks, grouping.visibleInputTracks, previous?.projects), grouping.timelineOrder)
    previousGroups.current = { grouping, contexts, projects }
    return projects
  }, [contexts, grouping])
  const projects = groupedProjects.filter(project => !projectScope?.projects.length || projectScope.projects.some(selected => selected.id === project.key))

  const ticks = useMemo(() => focusRulerTicks(range, displayedRuler), [range, displayedRuler])
  // Keep the first labels measurable before the first scale RO. Its actual
  // width selects the same density set below, before any label is revealed.
  const tickLabels = useMemo(() => scaleWidth > 0 ? focusRulerLabels(ticks, range, scaleWidth) : new Set(ticks.map(tick => tick.instant)), [ticks, range, scaleWidth])
  useLayoutEffect(() => {
    if (!documentVisible || mode === 'collapsed') return
    const scale = viewportRef.current?.querySelector<HTMLElement>('.recent-focus__time-scale')
    if (!scale || typeof ResizeObserver === 'undefined') return
    const labels = [...scale.querySelectorAll<HTMLTimeElement>('.recent-focus__tick > time')]
    const priority = { major: 0, short: 1, shorter: 2, fine: 3 }
    const widths = new Map<Element, number>()
    let active = true
    const update: ResizeObserverCallback = entries => {
      if (!active || document.visibilityState === 'hidden') return
      for (const entry of entries) {
        const borderBox = entry.borderBoxSize?.[0]
        const style = borderBox ? null : getComputedStyle(entry.target)
        const edges = style ? (['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'] as const)
          .reduce((sum, key) => sum + (parseFloat(style[key]) || 0), 0) : 0
        widths.set(entry.target, borderBox?.inlineSize ?? entry.contentRect.width + edges)
      }
      const width = widths.get(scale) ?? 0
      if (width <= 0) return
      if (labels.some(label => !widths.has(label))) return
      const candidates = focusRulerLabels(ticks, range, width)
      // The RO border boxes include real font/padding widths, even for
      // visibility-hidden text. One placement owns both the CSS offset and
      // collision geometry; applying transforms cannot change these sizes.
      const measured = labels.map(node => {
        const tick = node.parentElement!, labelWidth = widths.get(node) ?? 0
        const instant = Number(tick.dataset.tickAt), tickX = focusTimePosition(instant, range) * width / 100
        const left = Math.max(0, Math.min(width - labelWidth, tickX - labelWidth / 2))
        return { node, left, right: left + labelWidth, width: labelWidth, offset: left - tickX,
          tier: tick.dataset.tier as keyof typeof priority, instant }
      }).sort((a, b) => priority[a.tier] - priority[b.tier] || a.instant - b.instant)
      const accepted: Array<{ left: number; right: number }> = []
      const placements = measured.map(row => {
        const fits = candidates.has(row.instant) && row.width > 0 && row.left >= 0 && row.right <= width && accepted.every(before => row.right <= before.left || row.left >= before.right)
        if (fits) accepted.push(row)
        return { ...row, fits }
      })
      for (const row of placements) {
        row.node.style.setProperty('--focus-label-offset', `${row.offset}px`)
        row.node.style.visibility = row.fits ? 'visible' : 'hidden'
        if (row.fits) row.node.removeAttribute('aria-hidden')
        else row.node.setAttribute('aria-hidden', 'true')
      }
      // Publish only after the complete initial measurement: pruning the DOM
      // on a scale-only delivery would defer the first labels another frame.
      setScaleWidth(width)
    }
    const observer = new ResizeObserver(update)
    observer.observe(scale, { box: 'border-box' })
    for (const label of labels) observer.observe(label, { box: 'border-box' })
    return () => { active = false; observer.disconnect() }
  }, [documentVisible, mode, tickLabels, time, range, ticks])
  const position = focusTimePosition(now, range)
  const previewRecordStart = preview?.records ? Math.min(...preview.records.map(record => record.recordedAt!)) : undefined
  const previewRecordEnd = preview?.records ? Math.max(...preview.records.map(record => record.recordedAt!)) : undefined
  const previewContext = preview?.message ? preview.origin && originalRecipient(contexts, preview.origin, preview.message) : inputContext
  const localPreview = preview?.origin !== undefined && preview.origin.runtimeId === undefined
  const inputName = inputContext?.name ?? listedSources.find(choice => choice.id === inputKey)?.name
  const previewSpeaker = preview?.message ? preview.message.speaker : undefined
  const senderId = previewSpeaker?.role === 'agent' ? previewSpeaker.id : undefined
  const sender = senderId && localPreview ? contexts.find(context => !context.access && context.id === senderId && context.kind === 'agent') : undefined
  const senderLane = sender ? lanesByContext.get(focusContextIdentityKey(sender.hostId, sender.id)) : undefined
  // One local subscription covers only the authors actually presented by this
  // window. A pinned record and the current menu can belong to different Runtimes.
  const localMessages = useMemo(() => {
    if (!preview || preview.event) return EMPTY_LATEST_INPUTS.messages
    if (preview.records) return localPreview ? preview.records : EMPTY_LATEST_INPUTS.messages
    const listed = readerOpen && !access ? inputMessages : EMPTY_LATEST_INPUTS.messages
    return localPreview && preview.message ? [...listed, preview.message] : listed
  }, [preview, localPreview, readerOpen, access, inputMessages])
  const describeLocal = useFocusSpeakerResolver(localMessages, documentVisible)
  const selfLabel = useConversationSelfLabel()
  const describeRecorded = useMemo(() => focusSpeakerResolver(selfLabel), [selfLabel])
  const describePreviewSpeaker = localPreview ? describeLocal : describeRecorded
  const inspectWindow = (next: number | null) => { setAnchor(next); setObservation(null); setDateDraft(null); setDateError(null); setDateChoice(null) }
  const inspectDate = (value: string) => {
    setDateDraft(value); setDateChoice(null)
    const candidates = focusDateCandidates(value, time.zone)
    if (candidates.length === 1) inspectWindow(candidates[0]!.instant)
    else if (candidates.length > 1) { setDateError(null); setDateChoice({ value, candidates }) }
    else setDateError(`This clock time does not exist in ${time.zone}. The current window is unchanged.`)
  }
  const zoomIndex = FOCUS_WINDOW_HOURS.findIndex(size => size === hours)
  const openInputRecords = (target: HTMLElement) => {
    previewFocusIntent.current = true
    cancelPreviewIntent()
    setReaderOpen(true); setPreview({ message: undefined, interactive: true, anchor: target })
  }
  const inputCoverage = !inputReference ? 'Choose a Context to read its conversation records.' : historical ? nativeWindow.page
    ? `${nativeWindow.page.items.length} native records retained${nativeWindow.rotated ? ' · Some records are outside this bounded reading window' : ''}. ${nativeWindow.page.nextCursor === null && nativeWindow.capturedCursor === null ? 'Beginning of these available sources reached.' : 'Coverage incomplete. Earlier records can still be read.'} ${nativeWindow.timeline?.items.length ?? 0} captured records retained.`
    : 'Native history has not been read for this window. Coverage unknown.'
    : latest.windowIncomplete ? 'Some latest conversation records are outside this bounded window. Read earlier records to inspect available history; refresh the source to read latest records.'
      : 'Latest conversation view. Earlier coverage is unknown; read earlier records to inspect the native snapshot.'
  const inputObservationNotice = !access && inputKey && archives.deleted.has(inputKey) && !inputSource ? 'This AgentMux record was deleted. Choose another Context.'
    : access && !inputSource ? access.issue ?? 'The original conversation target is unconfirmed. Its task and workface are retained.'
    : readingKey && !inputSource ? 'The selected source is unavailable. Refresh the source or choose another Context.'
    : !readingKey && sources.ambiguous ? 'This Session is present on multiple Hosts. Choose its Context to read records.'
    : historical ? null : latest.windowFrozen
    ? 'Automatic updates are paused. The current reading window is kept. Read latest records to open a new window.'
    : latest.observationError ? `Automatic updates unavailable: ${presentError(latest.observationError)} Existing records are kept.` : null
  return <section ref={timelineRef} style={{ height: mode === 'collapsed' ? 28 : height, '--focus-name-width': `${nameWidth}px`, '--focus-track-height': `${TRACK_HEIGHT}px` } as CSSProperties} className="recent-focus" aria-label="Recent Focus" data-focus-project-scope={JSON.stringify(projectScope?.projects.map(project => project.id) ?? [])} data-mode={mode} data-compression={compression} data-ruler-mode={ruler.mode} data-time-zone={time.zone} data-read-source-count={nativeWindow.window.sourceCount} data-mounted-reader-count={nativeWindow.window.readerCount} data-native-record-count={nativeWindow.window.nativeCount} data-captured-record-count={nativeWindow.window.capturedCount} data-work-record-count={nativeWindow.window.workCount} data-read-bytes={nativeWindow.window.bytes} data-reading-trimmed={nativeWindow.window.trimmed || undefined} data-window-start={range.start} data-window-end={range.end}>
    {nativeWindow.readers}
    {mode !== 'collapsed' ? <div ref={nameResize.containerRef} className="recent-focus__name-column-resize" data-resizing={nameResize.isResizing} style={{ top: headerHeight + 8 }}>
      <div ref={nameHandleRef} className="recent-focus__name-separator" role="separator" tabIndex={0} aria-label="Resize timeline names" aria-orientation="vertical" aria-valuemin={FOCUS_TIMELINE_NAME_WIDTH_MIN} aria-valuemax={nameMaximum} aria-valuenow={nameWidth}
        title="Drag to resize timeline names · Double-click or Enter to reset" onDoubleClick={nameResize.onResizeReset}
        onPointerDownCapture={event => event.stopPropagation()}
        onMouseDown={event => { if (event.button === 0) nameResize.onResizeStart(event) }}
        onKeyDown={event => {
          if (event.key === 'Enter') { nameResize.onResizeReset(event); return }
          const next = event.key === 'ArrowLeft' ? nameWidth - 16 : event.key === 'ArrowRight' ? nameWidth + 16 : event.key === 'Home' ? FOCUS_TIMELINE_NAME_WIDTH_MIN : event.key === 'End' ? nameMaximum : null
          if (next === null) return
          event.preventDefault(); event.stopPropagation()
          const rendered = Math.min(nameMaximum, Math.max(FOCUS_TIMELINE_NAME_WIDTH_MIN, next))
          if (rendered !== nameWidth) saveNameWidth(rendered)
        }} />
    </div> : null}
    {mode !== 'collapsed' ? <div className="recent-focus__resize" role="separator" tabIndex={0} aria-label="Resize Focus timeline" title="Drag to resize · Arrow keys adjust height" aria-orientation="horizontal" aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={height}
      onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); drag.current = { y: event.clientY, height, next: height }; document.body.style.cursor = 'row-resize'; document.body.style.userSelect = 'none' }}
      onKeyDown={event => { const next = event.key === 'ArrowUp' ? height + 16 : event.key === 'ArrowDown' ? height - 16 : event.key === 'Home' ? minimum : event.key === 'End' ? maximum : null; if (next !== null) { event.preventDefault(); saveHeight(Math.min(maximum, Math.max(minimum, next))) } }} /> : null}
    <header ref={headerRef} className="recent-focus__header">
      <span className="recent-focus__title"><ThemeObjectHistoryIcon size={12} /><strong>Recent Focus</strong>{projectScope ? onToggleProjectScope ? <button type="button" data-focus-project-scope-control className="recent-focus__scope" aria-label={projectScope.projects.length ? 'Show all timeline projects' : 'Follow selected project'} title={projectScope.projects.length ? `Following ${projectScope.label} · Show all projects` : 'All projects · Follow the selected project'} onClick={onToggleProjectScope}>{projectScope.label}</button> : <span className="recent-focus__scope" title={`Timeline project scope: ${projectScope.label}`}>{projectScope.label}</span> : null}<span className="recent-focus__range" title="Work bands show proven working states; the blue line marks the current moment; Run markers show live Runs; thin clips show focus visits. Run start times are unknown. Conversation markers use recorded times from Core. Unknown-time records and incomplete native coverage are available through conversation records. Shows up to 2000 retained focus switches within 512 KiB of serialized UTF-16 history; older observations may be outside retention.">{dateClock(range.start)} — {dateClock(range.end)}</span>{mode !== 'collapsed' ? <span className="recent-focus__legend-key" aria-label="Timeline marks"><span><i data-focus-fact="now" />Now</span><span><i data-focus-fact="working" />Working</span><span title="When you viewed this Context"><i data-focus-fact="focus" />Focused</span><span title="Run is online now; this does not imply working"><ThemeStatusPresenceRunningIcon size={7} data-focus-fact="alive" />Running</span></span> : null}</span>
      <span className="recent-focus__controls" onPointerDownCapture={event => {
        const control = event.target instanceof Element ? event.target.closest('[data-focus-window-control]') : null
        if (!control) return
        // A viewport action is part of inspecting the same input, not an outside
        // click that dismisses it. Native date/select interaction remains intact.
        event.stopPropagation()
        if (control instanceof HTMLButtonElement) event.preventDefault()
      }}>
        {sourceStatus}
        {mode !== 'collapsed' ? <><FocusTimelineLegend active={documentVisible} reading={nativeWindow.window} sources={sources.size} serviceNotice={inputObservationNotice} latestIncomplete={!historical && latest.windowIncomplete} onRead={openInputRecords} /><IconButton data-focus-window-control type="button" aria-label="Locate current Context track" title="Scroll to the current Context without changing the time window" disabled={!currentContext || !currentTrackPresent} onClick={locateCurrentTrack}><ThemeActionLocateIcon size={12} /></IconButton><IconButton type="button" aria-label="View conversation records" aria-expanded={readerOpen} title={`Conversation records${inputName ? ` · ${inputName}` : ''}, including speech without a recorded time${inputObservationNotice ? ` · ${inputObservationNotice}` : ''}`} onClick={event => openInputRecords(event.currentTarget)}><ThemeObjectConversationIcon size={12} /></IconButton><TextInput data-focus-window-control type="datetime-local" className="recent-focus__date" aria-label="Focus history date and time" aria-invalid={dateError !== null} title={`Clock time in ${time.zone}`} value={dateDraft ?? time.dateInput(anchor ?? now)} onChange={event => inspectDate(event.target.value)} />
        <button data-focus-window-control type="button" className="icon-button" aria-label="Previous focus window" onClick={() => inspectWindow((anchor ?? now) - pageHours * HOUR_MS)}><ThemeNavigationPreviousIcon size={12} /></button>
        <IconButton data-focus-window-control type="button" aria-label="Zoom out Focus timeline" title="Zoom out · wider time window" disabled={zoomIndex === FOCUS_WINDOW_HOURS.length - 1} onClick={() => setHours(FOCUS_WINDOW_HOURS[zoomIndex + 1]!)}><ThemeActionZoomOutIcon size={12} /></IconButton>
        <select data-focus-window-control aria-label="Focus window size" value={hours} onChange={event => setHours(Number(event.target.value))}>{FOCUS_WINDOW_HOURS.map(size => <option key={size} value={size}>{focusWindowLabel(size * (3 * compression + 1) / 4)}</option>)}</select>
        <IconButton data-focus-window-control type="button" aria-label="Zoom in Focus timeline" title="Zoom in · narrower time window" disabled={zoomIndex === 0} onClick={() => setHours(FOCUS_WINDOW_HOURS[zoomIndex - 1]!)}><ThemeActionZoomInIcon size={12} /></IconButton>
        <button data-focus-window-control type="button" className="icon-button" aria-label="Next focus window" onClick={() => inspectWindow((anchor ?? now) + pageHours * HOUR_MS)}><ThemeNavigationNextIcon size={12} /></button>
        <button data-focus-window-control type="button" className="recent-focus__now" aria-label="Return to current focus window" aria-pressed={anchor === null} onClick={() => { setNow(Date.now()); inspectWindow(null) }}>Now</button></> : null}
        {mode !== 'collapsed' && <TimelineKeyframeSettings />}
        {mode !== 'collapsed' ? <FocusTimelineRulerSettings active={documentVisible} preferences={ruler} onChange={saveRuler} dateChoice={dateChoice} onSelectDate={inspectWindow} onCancelDate={() => setDateChoice(null)} /> : null}
        <button type="button" className="icon-button" aria-label={mode === 'expanded' ? 'Compact focus history' : 'Expand focus history'} onClick={() => { saveHeight(mode === 'expanded' ? 151 : Math.min(maximum, 304)); setMode(mode === 'expanded' ? 'compact' : 'expanded') }}><ThemeNavigationUpIcon size={12} /></button>
        <button type="button" className="icon-button" aria-label={mode === 'collapsed' ? 'Show focus history' : 'Collapse focus history'} aria-expanded={mode !== 'collapsed'} onClick={() => { cancelPreviewIntent(); setPreview(null); setMode(mode === 'collapsed' ? 'compact' : 'collapsed') }}><ThemeNavigationDownIcon size={12} /></button>
      </span>
    </header>
    {dateError ? <p className="recent-focus__date-error" role="status">{dateError}</p> : null}
    {mode !== 'collapsed' ? <div ref={viewportRef} className="recent-focus__viewport">
      <div className="recent-focus__canvas">
        {position >= 0 && position < 100 && <div aria-hidden="true" className="recent-focus__future">
          <span style={{ left: `${position}%` }} />
        </div>}
        <TimelineGrid window={range} ticks={ticks} className="recent-focus__grid" />
        <div className="recent-focus__ruler" aria-label="Focus time ruler">
          <span className="recent-focus__gutter" title={time.zone}>
            <span className="recent-focus__axis-title">Context</span>
            <small>{focusWindowLabel(pageHours)}</small>
            <TimelineScaleControl value={compression} onChange={setCompression} historyHours={hours * .75} />
          </span>
          <TimelineRuler viewport={viewportRef} readTime={guideTime} window={range} ticks={ticks} className="recent-focus__time-scale" tickClassName="recent-focus__tick"
            title={`Scroll horizontally or Shift+scroll to browse time · ${time.zone}`} describe={tick => time.detailed(tick.instant)}
            label={tick => tickLabels.has(tick.instant) ? <>{multiDay && (tick.tier === 'major' || tick === ticks[0]) && <small>{time.shortDate(tick.instant)} </small>}{time.minuteClock(tick.instant)}{tick.repeated ? <small>{focusUtcOffset(tick.offset)}</small> : null}</> : null}>
            {position >= 0 && position <= 100 ? <span className="recent-focus__playhead recent-focus__playhead--ruler" data-now={now} style={{ left: `${position}%` }} aria-label={`Current time ${clock(now)}`} /> : null}
          </TimelineRuler>
        </div>
        <div className="recent-focus__tracks">
          {documentVisible && <FocusTimelineConnections />}
          {projects.map(project => <FocusTimeProject key={project.key} project={project} registered={registeredProjects.has(project.key)} currentContext={currentContext} onCurrentPresence={onCurrentPresence} onEvent={inspectEvent} onEventChanged={eventChanged} messagesByTrack={messagesByTrack} messagesByReference={messagesByReference} recordedMessageTracks={recordedMessageTracks} workByReference={workByReference} observeWork={observeWork} observing={documentVisible} window={range} now={now} scaleWidth={scaleWidth} lanesByContext={lanesByContext} time={time} onSelect={selectContext} onPreview={inspectMessage} onDismiss={dismissMessage} onInspect={inspectObservation} onInspectWork={inspectWorkObservation} />)}
        </div>
        <p className="recent-focus__empty">{projectScope?.projects.length ? 'No visible records for this project scope in this window.' : 'No visible records in this window.'} Use meaning and coverage to see what has been read.</p>
      </div>
    </div> : null}
    {documentVisible && workObservation ? <FocusWorkingObservation {...workObservation} time={time} onClose={() => setWorkObservation(null)} /> : null}
    {documentVisible && observation ? <FocusHistoryObservation segment={observation.segment} anchor={observation.anchor} time={time} onClose={() => setObservation(null)} /> : null}
    {documentVisible && preview?.event ? <FocusTimelineEventPreview facts={preview.event} anchor={preview.anchor} onClose={closePreview}
      onMouseEnter={cancelPreviewIntent} onMouseLeave={() => { if (preview.eventKey) dismissMessage(preview.eventKey) }} /> : (documentVisible || preview?.interactive) && preview ? <FocusMessagePreview nearby={preview.nearby} headerRef={headerRef} initialBounds={preview.initialBounds} active={documentVisible} autoFocus={previewFocusIntent.current} describeSpeaker={describePreviewSpeaker} timeFormatters={time} message={preview.message} originalSource={!localPreview} recipient={previewContext} recipientName={preview.message ? previewContext?.name : inputName} workspaceRoot={previewContext?.workspacePath} sender={sender} lane={senderLane} hierarchy={hierarchy} interactive={preview.interactive} anchor={preview.anchor} onSelect={onSelect} onReveal={localPreview ? onReveal : previewContext?.access?.reveal} onClose={closePreview} onMouseEnter={cancelPreviewIntent} onMouseLeave={() => { if (preview.message) dismissMessage(preview.message.id) }}
      {...(preview.records ? { reader: {
        scope: preview.origin?.scope, selectionOnly: true, messages: preview.records, loading: false,
        coverage: `${preview.records.length} records ${previewRecordStart === previewRecordEnd ? `at ${time.detailed(previewRecordStart!)}` : `from ${time.detailed(previewRecordStart!)} through ${time.detailed(previewRecordEnd!)}`}. Original source order; select a record to read it.`, error: null,
        onMessage: (message: ConversationRecord) => setPreview(current => current ? { ...current, message } : current)
      } } : readerOpen ? { reader: {
        scope: readingScope, describeSpeaker: access ? describeRecorded : describeLocal,
        selectedId: preview.origin?.scope === readingScope ? preview.message?.id : undefined,
        contexts: listedSources, contextId: inputSource && inputKey ? inputKey : null, messages: inputMessages,
        sourceCoverage: catalogue.loading ? 'Discovering retained conversation sources…' : `${listedSources.length} of ${sources.size} discovered sources listed.${catalogue.loadMore ? ' More sources are available.' : ''} ${nativeWindow.window.sourceCount} ${nativeWindow.window.sourceCount === 1 ? 'source' : 'sources'} read in this window${nativeWindow.window.trimmed ? ' · Older read records or sources were released to keep this window bounded' : ''}. Sources not yet read are not evidence of no records.`,
        sourceError: catalogue.error, onRefreshSources: catalogue.refresh,
        onMoreSources: listedSources.length < sources.size || catalogue.loadMore ? () => {
          if (listedSources.length >= sources.size) catalogue.loadMore?.()
          setSourceLimit(value => value + 30)
        } : undefined,
        loading: historical ? nativeWindow.loading : latest.loading, coverage: inputCoverage,
        serviceNotice: inputObservationNotice, windowFrozen: !historical && latest.windowFrozen,
        error: !inputReference ? null : historical ? [nativeWindow.error, nativeWindow.capturedError].filter(Boolean).join(' ') || null : latest.error ? presentError(latest.error) : null,
        canContinue: !!inputReference && (!historical || nativeWindow.page?.nextCursor !== null || nativeWindow.capturedCursor !== null),
        onContext: (id: string) => { setReadingKey(id); setEarlier(false) },
        onMessage: (message: ConversationRecord) => setPreview(current => current ? { ...current, message, origin: presentationReference && { scope: readingScope, runtimeId: access?.identity.runtimeId, presentationReference } } : current),
        onContinue: () => { if (!historical) setEarlier(true); nativeWindow.continueReading() },
        onRefresh: () => {
          if (!inputSource) {
            if (access) access.refresh()
            else catalogue.refresh()
            return
          }
          if (inputContext && !inputContext.access) {
            const state = useAppStore.getState()
            const timeline = focusTimelineForSession(state.timelines[inputContext.id], inputControl?.agentSessionId ?? inputContext.control?.agentSessionId)
            if (!timeline) void state.resyncTimeline(inputContext.id, { observationOnly: true })
          }
          if (historical) nativeWindow.refresh(); else void latest.refresh()
        }
      } } : {})} /> : null}
  </section>
})
