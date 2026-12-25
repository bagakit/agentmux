import { focusQuestionTrail } from '../lib/focus-question-trail'
import { FocusTimelineMailProvider, useMailSource, useTrackMail } from './FocusTimelineMail'
import { useFocusTimeNavigation } from '../lib/use-focus-time-navigation'
import { projectActivity, type ProjectWork } from '../lib/focus-project-activity'
import { FocusCreationBranch, focusCreationRowAttributes } from './FocusCreationBranch'
import type { FocusAgentCreations, FocusCreationRow } from '../lib/focus-agent-creations'
import { focusTimelineBranches } from '../lib/focus-history-timeline'
import { focusMessageContext, sameFocusTrack, type FocusMessageLine } from '../lib/focus-message-context'
import { useKeyframes } from '../lib/timeline-keyframes'
import { TimelineKeyframeSettings } from './TimelineKeyframeSettings'
import { TimelineFilmStrip } from './TimelineFilm'
import { focusFilmFrames } from '../lib/focus-film-resource'
import { COLLECTED_REPLY_TITLE } from '@agentmux/client-ui/conversation-sources'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { FOCUS_READING_BYTES, focusRecordDeleted } from '../lib/focus-reading-budget'
import { EMPTY_FOCUS_MESSAGES, focusMarkerSelection, focusMarkerOriginals, focusPreviewOrigin, focusQuestionSource, originalRecipient, type PreviewOrigin } from '../lib/focus-timeline-records'
import { useFocusTimelineReader } from '../lib/use-focus-timeline-reader'
import { TextInput } from '@agentmux/client-ui/input'
import { TIMELINE_MARKER_HEIGHT, TIMELINE_MARKER_RADIUS, TIMELINE_MARKER_SIZE } from '../lib/timeline-marker-layout'
import { conversationItemRef } from '@agentmux/core/conversation'
import { createFocusMessageIndex, focusMessageVoice, focusMessageRange, focusClipInsets, focusMarkerLabelSpace, focusMessageMarkers } from '../lib/focus-message-markers'
import { usePathDisplay } from '../hooks/usePathDisplay'
import { createContext, createRef, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { conversationMessageEvidence, type ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { EMPTY_FOCUS_WORK_ITEMS, clipFocusWorkInterval, focusWorkThrough, createFocusWorkSelector, projectFocusWorkHistory, type FocusWorkFacts, type FocusWorkInterval } from '../lib/focus-work-history'
import { useShallow } from 'zustand/react/shallow'
import type { AgentTimelineItem } from '@agentmux/core'
import type { SessionHistoryReference } from '../../../shared/contracts'
import type { AgentFocusHistoryEntry, AgentFocusHistoryIdentity } from '../lib/agent-focus'
import { addFocusKeyframes, focusClipCues, matchFocusClipCues, matchFocusClipMail, focusClipText, focusPeerExcerpt, focusMessageCues, focusClipStory, EMPTY_CLIP_CUES, type FocusClip, type FocusClipCue, type FocusClipMail } from '../lib/focus-work-clips'
import '../styles/focus-clip-mail.css'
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
import { createFocusTimelineOrder, extendFocusTimelineOrder, focusTimelineOrderCandidates, focusTimelineTrackKey, groupFocusTimeline, orderFocusTimelineProjects, replaceFocusTimelineContext, type FocusTimelineOrderSubject, type FocusTimelineProject, type FocusTimelineTrack } from '../lib/focus-history-timeline'
import { createFocusPreviewTransit } from '../lib/focus-preview-transit'
import { FocusTimelineFind, FocusTimelineMatchContext, useFocusTimelineFind } from './FocusTimelineFind'
import { FocusMessagePreview } from './FocusMessagePreview'
import type { RevealConversationItem } from '../lib/mailbox-message-navigation'
import { FocusTimelineEventPreview, type FocusEventPreview } from './FocusTimelineEventPreview'
import { FocusExcerpt, sharedClipMarkdown, useClipMarkdown } from './FocusExcerpt'
import { focusVisitFacts, focusWorkingFacts, focusClipDetails, focusLiveFacts, focusGapFacts, type FocusTimelineEventFacts } from '../lib/focus-timeline-event-facts'
import { FocusTimelineRulerSettings, type FocusDateChoice } from './FocusTimelineRulerSettings'
import { createFocusTimeFormatters, focusDateCandidates, focusRulerLabels, createFocusRulerCalendar, focusUtcOffset, resolvedFocusTimeZone, type FocusTimeFormatters } from '../lib/focus-timeline-ruler'
import type { FocusHistoryCatalogue } from '../lib/focus-history-sources'
import { useSessionTimelineObservation } from '../lib/use-session-timeline-observation'
import { focusLanesByContext, uniqueFocusLane, type FocusHierarchyFacts, type FocusProjectLane } from '../lib/focus-project-lanes'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { FOCUS_WINDOW_HOURS, HOUR_MS, orderedFocusVisits, createFocusVisitWindow, projectFocusVisit, focusTimeWindow, focusWheelTimeDelta, focusWindowLabel, focusWorkSegment, type FocusVisit, type FocusTimeWindow } from '../lib/focus-time-window'
import { createTimelineIntervalIndex, timelineRowBounds, timePosition as focusTimePosition } from '../lib/timeline-scale'
import { FocusTrackDemand, type TimelineParticipant } from './FocusCardRelations'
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
const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')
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

// Only identity observed at the start belongs to a historical interval.
function clipCaption(cue: FocusClip | undefined, end: FocusWorkInterval['end'], identity?: AgentFocusHistoryIdentity) {
  return cue?.text || (end === 'current' ? 'Working' : end === 'observation-gap' ? 'Observation gap'
    : end === 'unknown' ? 'End unknown' : identity?.name?.trim())
}

function clipFinish(cue: FocusClip | undefined, caption: string | undefined) {
  return cue?.frames?.length ? undefined : caption ? 'text' : 'empty'
}

type ClipInsets = { left: number; right: number; captionBelow?: boolean } | undefined

// The marker pass already knows the free width. Avoid probing each button
// or installing a CSS size container on every text-only interval.
function captionFit(width: number, scaleWidth: number, insets: ClipInsets, cue?: FocusClip) {
  if (!scaleWidth) return 'normal'
  const pixels = width * scaleWidth / 100
  if (pixels < 8) return 'hidden'
  const reserved = insets && !insets.captionBelow ? insets.left + insets.right : 0
  const space = pixels - reserved
  // Below the 32px film cutoff (plus the seam), keep the image cue.
  // A marker can fill the upper gap but never takes the last line.
  if (cue?.frames?.length && space < 33) return 'mark'
  if (insets && !insets.captionBelow && space < 18) return pixels >= 20 && !cue?.image ? 'line' : 'mark'
  if (space < 11 || (cue?.image && space < 18)) return 'mark'
  // Leave the reply most of the line. A cover beside the caption takes
  // at most 44px per still, whereas a cover above it costs no line space.
  if (cue?.source === 'Reply' && cue.query && !cue.query.attachmentOnly && cue.query.at < cue.at) {
    const film = insets?.captionBelow ? 0 : (cue.cover?.slots.length ?? 0) * 44
    if (space - film >= 220) return 'dialogue'
  }
  // Reserve the seam. At 18–28px a short Latin word may still fit on one line.
  return space < 18 ? 'narrow' : space < 28 ? 'compact' : space < 44 ? 'short' : space < 94 ? 'normal' : 'wide'
}

function shortCaption(fit: ReturnType<typeof captionFit> | 'shared') {
  return fit === 'narrow' || fit === 'compact' || fit === 'short' || fit === 'line'
}

// At a cut, spend the first visible characters on what differs from the
// adjoining caption. Only skip complete shared words, never split a glyph.
let captionWords: Intl.Segmenter | undefined
function distinctExcerpt(text: string, neighbor?: string) {
  if (!neighbor || neighbor === text || text.length <= 4 || text[0] !== neighbor[0]) return text
  captionWords ??= new Intl.Segmenter(undefined, { granularity: 'word' })
  let start = 0
  for (const word of captionWords.segment(text)) {
    if (!neighbor.startsWith(word.segment, word.index)) break
    start = word.index + word.segment.length
  }
  const remaining = text.slice(start).trimStart()
  return start >= 2 && remaining.length >= 2 ? remaining : text
}

// Share only the printed caption. Separate time boxes, original labels,
// keyboard stops and hover targets remain on the underlying buttons.
type CaptionSpan = { first: number; last: number; left: number; width: number; text: string; formatted?: ReactNode }

function sharedCaptions(
  intervals: readonly { segment: FocusWorkInterval; left: number; width: number }[],
  matches: Pick<ReadonlyMap<FocusWorkInterval, FocusClip>, 'get'>, scaleWidth: number
) {
  if (!scaleWidth || intervals.length < 2) return
  const unit = scaleWidth / 100
  let result: CaptionSpan[] | undefined
  let first = 0
  while (first < intervals.length) {
    const item = intervals[first]!
    const cue = item.width * unit < 44 && matches.get(item.segment)
    if (!cue || !cue.text || cue.image || !item.segment.startKnown || item.segment.end !== 'state-change') {
      first++
      continue
    }
    let last = first, end = item.left + item.width
    while (last + 1 < intervals.length) {
      const next = intervals[last + 1]!
      if (next.width * unit >= 44 || (next.left - end) * unit > 9 || next.left < end - 1e-7 ||
          !next.segment.startKnown || next.segment.end !== 'state-change' || next.segment.run.runId !== item.segment.run.runId) break
      const other = matches.get(next.segment)
      if (!other || (other.groupText ?? other.text) !== (cue.groupText ?? cue.text) || other.source !== cue.source || other.image) break
      end = next.left + next.width
      last++
    }
    const width = end - item.left
    if (last > first && width * unit >= 44) {
      result ??= []
      const markdown = sharedClipMarkdown(cue)
      result.push({ first, last, left: item.left, width, text: markdown?.plain ?? cue.text, formatted: markdown?.formatted })
    }
    first = last + 1
  }
  return result
}

// Both excerpts belong to the original interval. Their order alone does
// not establish a reply relationship. Only parse a visible second excerpt.
function clipQuery(fit: ReturnType<typeof captionFit> | 'shared', cue: FocusClip | undefined, text?: string) {
  if (fit !== 'dialogue' || !cue?.query || cue.query.text === cue.text) return
  const query = cue.query
  const markdown = sharedClipMarkdown(query)
  const plain = markdown?.plain ?? query.text
  if (plain !== text) return { plain, formatted: markdown?.formatted ?? plain }
}

function FocusWorkLabel({ text, cue, insets, fit, formatted, query }: {
  formatted?: ReactNode
  query: ReturnType<typeof clipQuery>
  fit: ReturnType<typeof captionFit>
  text: string | undefined; cue: FocusClip | undefined; insets: ClipInsets
}) {
  const { captionBelow = fit === 'line' || undefined, ...offsets } = insets ?? {}
  const Mark = cue?.image ? ThemeFileImageIcon
    : cue?.source === 'Query' ? ThemeConversationOutgoingIcon
      : cue?.source === 'Reply' ? ThemeConversationIncomingIcon
        : cue ? ThemeObjectConversationIcon : ThemeObjectHistoryIcon
  // Keep the film mounted for pointer scrubbing even when its stills
  // are hidden. The small mark never extends the original time box.
  const smallMark = fit === 'mark' && cue && <span aria-hidden="true" className="recent-focus__clip-mark" data-caption-below={!!insets || undefined}>
    <Mark size={10} />
  </span>
  const dialogue = query && <span className="recent-focus__clip-dialogue" dir="ltr">
    <ThemeConversationOutgoingIcon size={10} /><span dir="auto">{query.formatted}</span>
    {cue?.image && !cue.frames ? <ThemeFileImageIcon size={10} /> : <ThemeConversationIncomingIcon size={10} />}
    <span dir="auto">{formatted ?? text}</span>
  </span>
  if (!cue?.frames?.length) {
    if (fit === 'hidden' || fit === 'mark') return smallMark
    if (!text) return !shortCaption(fit) && <span aria-hidden="true" className="recent-focus__activity">
      <ThemeObjectHistoryIcon size={11} />Activity
    </span>
    // Only balance short tokens. Long excerpts and image labels keep the
    // usual line breaking without measuring every clip during a zoom.
    const compact = shortCaption(fit)
    const label = compact ? text.match(/(?:^|\s)([A-Z][A-Z0-9]{1,3})(?=$|[\s.,:])/u)?.[1] ?? text : text
    const token = compact && !captionBelow && !cue?.image && label && label.length <= 8 && !/\s/u.test(label)
    const stack = token && (fit === 'narrow' && /^[A-Z0-9]{3}$/.test(label) ||
      fit !== 'short' && /^\p{Script=Han}{3}$/u.test(label))
    const tight = token && fit === 'compact' && /^[A-Za-z0-9]{3,6}$/.test(label)
    const mark = (fit === 'wide' || fit === 'dialogue') && !captionBelow
    return <span aria-hidden="true" className="recent-focus__clip-body" data-plain={fit}
      data-token={stack ? 'stack' : tight ? 'tight' : token ? 'balance' : undefined}
      data-caption-below={captionBelow} dir="auto" style={captionBelow ? undefined : offsets}>
      {!dialogue && (cue?.image || mark) && <Mark size={cue?.image ? 11 : 10} />}
      {dialogue ?? (compact ? label : formatted ?? label)}
    </span>
  }
  const caption = fit !== 'mark' && fit !== 'hidden' && text && <span aria-hidden="true" className="recent-focus__clip-body">
    {dialogue ?? <span dir="auto">{formatted ?? text}</span>}
  </span>
  return <>
    <span className="recent-focus__work-label" aria-hidden="true" style={offsets} data-film data-caption-below={captionBelow}>
      {!captionBelow && caption}
      <TimelineFilmStrip frames={cue.frames} cover={cue.cover} />
    </span>
    {smallMark}
    {captionBelow && caption}
  </>
}

function FocusMailLabel({ mail, fit, below, formatted }: {
  mail: FocusClipMail; fit: ReturnType<typeof captionFit>; below: boolean; formatted?: ReactNode
}) {
  if (fit === 'hidden') return null
  const { count, latest } = mail
  const sent = latest.direction === 'sent'
  const Icon = sent ? ThemeConversationOutgoingIcon : ThemeConversationIncomingIcon
  const compact = shortCaption(fit) || fit === 'mark' || !sent && fit === 'normal'
  return <span aria-hidden="true" className="recent-focus__clip-mail" data-compact={compact || undefined} data-below={below || undefined}>
    <Icon size={compact ? 9 : 11} />
    {compact ? fit !== 'mark' && fit !== 'narrow' && (count > 99 ? '99+' : count)
      : !sent ? <span>{count} received</span>
        : <>{fit !== 'normal' && <span>{count > 1 && `${count} · `}<bdi>{latest.peer}</bdi></span>}
          <span dir="auto">{formatted ?? latest.excerpt}</span></>}
  </span>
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

function clipDescription(cue: FocusClip | undefined, text = cue?.text, query?: string) {
  const earlier = query ? `, Query during this interval, ${query}` : ''
  return cue ? `${earlier}, ${cue.source === 'Observation' ? 'Reply snapshot (author unknown)' : cue.source} during this interval${cue.frames ? `, ${cue.frames.length} image${cue.frames.length > 1 ? 's, use left or right arrow to preview' : ''}` : cue.image ? ' with image' : ''}, ${text}` : ''
}

type InspectTimelineEvent = (trackKey: string, key: string, describe: () => FocusEventPreview, target: HTMLElement, immediate?: boolean) => void
type InspectTimelineMessage = (track: FocusTimelineTrack, message: ConversationRecord, target: HTMLElement, interactive: boolean,
  immediate?: boolean, records?: readonly ConversationRecord[], describeNearby?: () => readonly FocusMessageLine[], summary?: boolean) => void

// Register time facts independently of the moving viewport. Batch sibling
// effects so a project with many new tracks still writes just two paths.
function projectActivityBand() {
  const working = createRef<SVGPathElement>()
  const online = createRef<SVGPathElement>()
  const rows = new Map<string, ProjectWork>()
  let project: ReturnType<typeof projectActivity> | undefined
  let view: { range: FocusTimeWindow; now: number } | undefined
  let pending = false
  const paint = () => {
    pending = false
    if (!working.current || !online.current || !view) return
    if (!project?.validAt(view.now)) project = projectActivity(rows.values(), view.now)
    const strokes = project.draw(view.range, view.now)
    if (working.current.getAttribute('d') !== strokes.work) working.current.setAttribute('d', strokes.work)
    if (online.current.getAttribute('d') !== strokes.online) online.current.setAttribute('d', strokes.online)
  }
  const schedule = () => {
    if (!pending) { pending = true; queueMicrotask(paint) }
  }
  return {
    working, online,
    move(range: FocusTimeWindow, now: number) {
      view = { range, now }
      schedule()
    },
    register(key: string, row: ProjectWork) {
      rows.set(key, row)
      project = undefined
      schedule()
      return () => {
        rows.delete(key)
        project = undefined
        schedule()
      }
    }
  }
}

function ProjectBand({ band, now }: { band: ReturnType<typeof projectActivityBand>; now: number }) {
  const { range } = useContext(TrackWindow)!
  useLayoutEffect(() => band.move(range, now), [band, range, now])
  return <TimelineBand>
    <path data-band="working" ref={band.working} />
    <path data-band="online" ref={band.online} />
  </TimelineBand>
}

// A semantic working state can be observed before the first journal item.
type ObservedWork = Omit<FocusWorkInterval, 'run'> & { run?: FocusWorkInterval['run'] }

type FocusTimeTrackProps = {
  branch: FocusCreationRow | undefined
  band: ReturnType<typeof projectActivityBand>
  track: FocusTimelineTrack; selected: boolean; now: number; scaleWidth: number
  onEvent: InspectTimelineEvent
  onEventChanged(trackKey: string): void
  onCurrentPresence(present: boolean): void
  nativeMessages?: readonly ConversationRecord[] | undefined
  mountedMessages: boolean
  recordedMessageTracks?: ReadonlyMap<string, string> | undefined
  retainedWork?: FocusWorkFacts | undefined
  observing: boolean
  revealMatch?: boolean
  observeWork(reference: SessionHistoryReference, items: readonly AgentTimelineItem[], identity: AgentFocusHistoryIdentity | undefined): void
  lanePath?: string | undefined; laneProject?: string | undefined; laneSummary?: string | null | undefined
  time: FocusTimeFormatters
  onSelect(id: string, context?: FocusContext): void; onPreview: InspectTimelineMessage; onDismiss(messageId: string, exit?: React.MouseEvent<HTMLElement>): void
  onInspect(segment: FocusVisit, anchor: HTMLElement): void; onInspectWork(segment: ObservedWork, track: FocusTimelineTrack, anchor: HTMLElement): void; onPresence(key: string, present: boolean): void
}

// Keep the avatar and its disclosure independent of the moving playhead.
const FocusTrackIdentity = memo(function FocusTrackIdentity({
  track, branch, selected, observing, time, onSelect, onInspect, lanePath, laneSummary,
  currentStateLabel, status, name, project, originalSource, messageCount, working, signal
}: Pick<FocusTimeTrackProps, 'track' | 'branch' | 'selected' | 'observing' | 'time' | 'onSelect' | 'onInspect' | 'lanePath' | 'laneSummary'> & {
  currentStateLabel: string | undefined; status: string; name: string; project: string | undefined
  originalSource: boolean; messageCount: number; working: boolean; signal: 'gap' | 'attention' | undefined
}) {
  const { current: context, segments, identity, sessionId } = track
  const { dateClock } = time
  const displayPath = usePathDisplay()
  const gutter = useRef<HTMLSpanElement>(null)
  const observedName = !context && identity?.name && identity.name !== name ? identity.name : undefined
  const path = context ? lanePath ?? context.workspace?.branch : [identity?.branch, identity?.topicId].filter(Boolean).join(' / ')
  // Routine time facts stay available on the same keyboard and hover target.
  // A missing observation must never look like an idle or completed task.
  const source = observedName ?? (path && path !== name && path !== project ? path : undefined)
  const warning = signal === 'gap' ? 'Observation gap' : signal === 'attention' ? currentStateLabel : undefined
  const records = messageCount ? `${messageCount} loaded ${messageCount === 1 ? 'record' : 'records'}` : undefined
  const detail = [status !== currentStateLabel && status, warning !== currentStateLabel && warning !== status && warning, records].filter(Boolean).join(' · ')
  const historical = !context && (segments.length ? 'Retained focus observation' : 'Retained input records')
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
    content: <><header><strong>{name}</strong><span>{context ? currentStateLabel : 'Retained history'}</span></header>
      <p className="recent-focus__context-location">{project ?? 'Project not recorded'}{path ? <small>{path}</small> : null}
        {observedName ? <small>Observed as {observedName}</small> : !context && !identity?.name && name !== sessionId ? <small>{sessionId}</small> : null}
      </p>
      {detail && <p>{detail}</p>}
      {context?.detail ? <p className="recent-focus__context-task">{context.detail}</p> : null}
      {context && laneSummary && laneSummary !== context.detail ? <p className="recent-focus__context-topic"><span>Topic summary</span>{laneSummary}</p> : null}
      <footer>{context?.lastActivityAt ? <span>Last activity <time>{dateClock(context.lastActivityAt)}</time></span> : !context ? <span>Observed identity · Current state not recorded</span> : <span>Current Context</span>}<span>{context ? 'Click to open' : segments.length ? 'Click to inspect' : 'Read-only history'}</span></footer>
    </>
  }
  return <span ref={gutter} className="recent-focus__gutter" {...(branch && focusCreationRowAttributes(branch))} title={`${name} · ${identity?.workspacePath ? displayPath(identity.workspacePath, identity.hostId) : context?.workspacePath ? displayPath(context.workspacePath, context.hostId) : 'Historical identity not recorded'}${path ? ` · ${path}` : ''}`}>
      {branch && <FocusCreationBranch branch={branch} name={name} guides />}
      <span className="recent-focus__identity" data-detail={!!(source || warning || records) || undefined} data-working={working || undefined}>
        <AgentAvatar sessionId={!originalSource && observing && context?.kind === 'agent' ? sessionId : undefined} executorId={context?.executorId} visible={observing} animateWork={false} label={historical ? `${name} · ${historical}` : name} inlineLabel={name} providerId={context?.providerId ?? identity?.providerId ?? undefined} state={context?.state} size={14} disclosure={disclosure}
          onOpen={context ? () => onSelect(context.id, context) : segments.length ? () => {
            const anchor = gutter.current?.querySelector<HTMLElement>('.agent-avatar')
            if (anchor) onInspect(segments[0]!, anchor)
          } : undefined} />
        {historical && (identity?.providerId || identity?.kind === 'terminal') && <span className="recent-focus__history-mark" aria-hidden="true"><ThemeObjectHistoryIcon size={10} /></span>}
        {(source || warning || records) && <small className="recent-focus__state">
          {warning && <span data-signal={signal}>{warning}</span>}
          {source && <span className="recent-focus__path" data-tail={!observedName && source.includes('/') || undefined}
            title={observedName ? `Observed as ${observedName}` : path}><bdi>{source}</bdi></span>}
          {records && <span className="recent-focus__record-total" role="img" aria-label={records}><ThemeConversationMixedIcon size={10} />{messageCount}</span>}
        </small>}
      </span>
      {selected && <span className="recent-focus__current" role="img" aria-label="Current Context"><ThemeActionLocateIcon size={10} aria-hidden="true" /></span>}
    </span>
})

function useTrackHover(trackKey: string, onEvent: InspectTimelineEvent, onDismiss: FocusTimeTrackProps['onDismiss']) {
  return useCallback((key: string, facts: () => FocusTimelineEventFacts) => ({
    onMouseEnter: (event: React.MouseEvent<HTMLElement>) => onEvent(trackKey, key, facts, event.currentTarget),
    onMouseLeave: (event: React.MouseEvent<HTMLElement>) => onDismiss(key, event),
    onFocus: (event: React.FocusEvent<HTMLElement>) => onEvent(trackKey, key, facts, event.currentTarget, true),
    onBlur: () => onDismiss(key)
  }), [trackKey, onEvent, onDismiss])
}

// On a linear pan the parent moves. Stable relative positions let interior
// clips keep their accessible dates, handlers and film strips untouched.
const FocusHistoryClip = memo(function FocusHistoryClip({
  track, name, project, time, now, hoverEvent, segment, workIdentity, start, through, cue, matchedMail, insets, fit, sharedLabel, neighbor, left, width, gridColumn, onSelect, onInspectWork
}: Pick<FocusTimeTrackProps, 'track' | 'time' | 'now' | 'onSelect' | 'onInspectWork'> & {
  name: string; project: string | undefined; hoverEvent: ReturnType<typeof useTrackHover>
  segment: FocusWorkInterval; workIdentity: AgentFocusHistoryIdentity | undefined
  matchedMail: FocusClipMail | undefined
  fit: ReturnType<typeof captionFit> | 'shared'; neighbor: string | undefined; sharedLabel?: string | undefined
  start: number; through: number; cue: FocusClip | undefined; insets: ClipInsets; left: string; width: string; gridColumn?: string
}) {
  const context = track.current
  const { dateClock } = time
  const recorded = clipCaption(cue, segment.end, workIdentity)
  const caption = !cue && (segment.end === 'state-change' || segment.end === 'run-ended') && recorded === name ? undefined : recorded
  const mail = !cue && !caption ? matchedMail : undefined
  const sent = mail?.latest.direction === 'sent' ? mail.latest : undefined
  const markdown = useClipMarkdown(fit !== 'shared' && fit !== 'hidden' ? cue?.text ?? sent?.excerpt : undefined)
  const plain = markdown?.plain ?? sharedLabel ?? caption ?? sent?.excerpt
  const query = clipQuery(fit, cue, plain)
  const nearby = useClipMarkdown(neighbor)?.plain ?? neighbor
  const excerpt = useMemo(() => plain && nearby ? distinctExcerpt(plain, nearby) : plain, [plain, nearby])
  const description = mail ? `, ${mail.count} ${mail.latest.direction} message${mail.count === 1 ? '' : 's'} in loaded records${sent ? `, latest to ${sent.peer} at ${time.clock(sent.at)}, ${plain}` : ''}`
    : !caption ? ', no matching summary or image' : !cue && caption !== name && caption === workIdentity?.name?.trim() ? `, recorded Context ${caption}` : clipDescription(cue, plain, query?.plain)
  return <button data-timeline-clip={mail ? 'text' : clipFinish(cue, caption)} data-clip-source={mail ? sent ? 'Sent' : 'Received' : cue?.source} type="button"
    className={`recent-focus__working recent-focus__working--history${segment.end === 'current' ? ' is-current' : ''}${!segment.startKnown ? ' has-unknown-start' : ''}${segment.end === 'unknown' || segment.end === 'observation-gap' ? ' has-unknown-end' : ''}`}
    aria-keyshortcuts="F" data-timeline-start={start} data-work-end={segment.end} data-working-entered-at={segment.startAt} data-working-through={through} data-run-id={segment.run.runId}
    style={{ left, width, gridColumn }}
    aria-label={`${context ? 'Return to' : 'Inspect'} ${name} work observation, ${segment.startKnown ? 'started' : 'observed'} ${dateClock(segment.startAt)}, ${segment.endAt === null ? 'end not recorded' : segment.end === 'current' ? 'currently working' : `through ${dateClock(segment.endAt)}`}${description}`}
    {...hoverEvent(`work:${track.key}:${segment.run.runId}:${segment.startAt}`, () => focusWorkingFacts(segment, time, workIdentity, context ? { name, ...(segment.end === 'current' ? { project } : {}) } : undefined, now, cue, mail))}
    onClick={event => context ? onSelect(context.id, context) : onInspectWork(segment, track, event.currentTarget)}
    onContextMenu={event => { event.preventDefault(); onInspectWork(segment, track, event.currentTarget) }}>
    {fit !== 'shared' && (mail ? <FocusMailLabel mail={mail} fit={fit} below={!!insets} formatted={markdown?.formatted} />
      : <FocusWorkLabel fit={fit} insets={insets} text={excerpt} formatted={excerpt === plain ? markdown?.formatted : undefined} cue={cue} query={query} />)}
  </button>
})

// Warm two rows on each side of the scrollport. Keep the native buttons
// mounted so an offscreen clip can still be reached by Tab or a direct focus.
function trackLayerRef(report?: (tracks: ReadonlyMap<string, TimelineParticipant>) => void) {
  // Use the existing near-viewport boundary. No document scans or
  // participant discovery during projection of a new time range.
  const visible = new Map<Element, TimelineParticipant>()
  let searching = false
  const publish = () => {
    if (!report || searching) return
    const tracks = new Map<string, TimelineParticipant>()
    for (const participant of visible.values()) tracks.set(focusContextIdentityKey(participant.hostId, participant.id), participant)
    report(tracks)
  }
  let observer: IntersectionObserver | undefined
  const rows = new Map<Element, { update(skipped: boolean): void; participant: TimelineParticipant | undefined }>()
  const register = (node: HTMLDivElement, setSkipped: (skipped: boolean) => void, participant?: TimelineParticipant) => {
    if (typeof IntersectionObserver === 'undefined') return
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        const row = rows.get(entry.target)
        if (!row) continue
        entry.target.toggleAttribute('data-in-view', entry.isIntersecting)
        row.update(!entry.isIntersecting)
        if (!report) continue
        if (row.participant && entry.isIntersecting) visible.set(entry.target, row.participant)
        else visible.delete(entry.target)
      }
      publish()
    }, { root: node.closest('.recent-focus__viewport'), rootMargin: `${2 * TRACK_HEIGHT}px 0px` })
    rows.set(node, { update: setSkipped, participant })
    observer.observe(node)
    return () => {
      observer!.unobserve(node)
      rows.delete(node)
      if (visible.delete(node)) publish()
      if (!rows.size) {
        observer!.disconnect()
        observer = undefined
      }
    }
  }
  // Continue rendering the actual viewport, but don't enlist participants
  // solely because a temporary search has scrolled their tracks into view.
  // Re-sample on return so no stale search intersections reach the reader.
  return Object.assign(register, { setSearching(active: boolean) {
    if (!report || active === searching) return
    searching = active
    if (active) return
    if (!observer) { publish(); return }
    observer.takeRecords?.()
    observer.disconnect()
    visible.clear()
    for (const node of rows.keys()) observer.observe(node)
  } })
}

const MemoKeyframeSettings = memo(TimelineKeyframeSettings)

const TraceRecipients = createContext<ReadonlySet<string> | null>(null)
const TrackWindow = createContext<{ range: FocusTimeWindow; position: number; layer: ReturnType<typeof trackLayerRef> } | null>(null)

// Moving the window updates only the projection, not the Session selectors.
function useTrackSource({ track, nativeMessages, mountedMessages, recordedMessageTracks, retainedWork,
  observeWork, observing, time, now }: FocusTimeTrackProps) {
  const { current: context, identity, sessionId } = track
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
  const firstPrompt = useObservedAppStore('timeTrack', observing, scope, state => local && focusTimelineForSession(state.timelines[sessionId], canonicalSessionId, trackHost) ? selectPrompt(state) : null)
  const localWorkItems = useObservedAppStore('timeTrack', observing, scope, state => localIdentity && focusTimelineForSession(state.timelines[sessionId], canonicalSessionId, trackHost)
    ? selectWork(state) : EMPTY_FOCUS_WORK_ITEMS)
  const timeline = context?.access?.timeline
  useSessionTimelineObservation(sessionId, sessionControl,
    !originalSource && observing && context?.kind === 'agent' && sessionControl?.hostId === context.hostId)
  const name = context?.access ? context.name : agentDisplayName({ userName,
    firstPrompt: firstPrompt && focusClipText(firstPrompt),
    fallbackLabel: agent?.label ?? context?.name ?? identity?.name ?? sessionId,
    providerLabel: agentProviderLabel(context?.providerId ?? identity?.providerId ?? '') })
  const trackRecords = useMemo(() => nativeMessages?.filter(item =>
    !recordedMessageTracks?.has(item.id) || recordedMessageTracks.get(item.id) === track.key) ?? EMPTY_FOCUS_MESSAGES,
  [nativeMessages, recordedMessageTracks, track.key])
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
  // The clock can advance without changing the index. Clip an open end to
  // the observed clock only after selecting the intersecting source facts.
  const workIndex = useMemo(() => workSegments.length >= 32 ? createTimelineIntervalIndex(workSegments,
    item => item.segment.startAt, ({ segment }) => segment.end === 'current' ? Infinity : segment.endAt ?? segment.startAt)
    : undefined, [workSegments])
  const currentStart = working && context && !workHistory.coverage.recorded && !workHistory.segments.some(segment => segment.end === 'current')
    ? context.workingEnteredAt : null
  const running = context?.processState === 'running'
  const nowLabel = useMemo(() => context?.processState === 'running' ? time.clock(now) : undefined, [time, now, context?.processState])
  const framesFor = useMemo(() => trackHost && observing && !originalSource
    ? (record: ConversationRecord) => focusFilmFrames(record, trackHost, originalSource) : undefined,
  [trackHost, observing, originalSource])
  return { nowLabel, originalSource, trackHost, framesFor, localIdentity, scope, agent, canonicalSessionId, name, trackRecords,
    timeline, activitySemantic, currentStateLabel, working, ownWorkItems, workItems, semantic, runId, workHistory,
    workSegments, workIndex, running, currentStart }
}

const FocusTimeTrack = memo(function FocusTimeTrack(props: FocusTimeTrackProps) {
  const source = useTrackSource(props)
  const { band, track } = props
  const { workSegments, running, currentStart } = source
  useLayoutEffect(() => band.register(track.key, { work: workSegments, currentStart, running }),
    [band, track.key, workSegments, currentStart, running])
  return <FocusTimeProjection row={props} source={source} />
})

const NO_PLACEMENT = { left: '', width: '' }
const EMPTY_MARKERS: ReturnType<typeof focusMessageMarkers> = []

type ProjectionProps = { row: FocusTimeTrackProps; source: ReturnType<typeof useTrackSource> }

function FocusTimeProjection({ row, source }: ProjectionProps) {
  const { range: window, layer, position } = useContext(TrackWindow)!
  // Time facts, keyboard order and project summaries always stay current.
  // Only the visual layout inside an offscreen work button is deferred.
  const [skipped, setSkipped] = useState(false)
  const { current, identity, inputReference, sessionId } = row.track
  const { framesFor, localIdentity, scope, canonicalSessionId, timeline, trackHost } = source
  const { observing, nativeMessages } = row
  // A compact excerpt update must not refresh the whole Session or its work index.
  // The shared reader owns any opened partition, including an empty one.
  const selectCues = useMemo(() => createFocusClipSelector(framesFor), [sessionId, framesFor])
  const compact = useObservedAppStore('timeTrack', observing, scope, state =>
    !nativeMessages && current && localIdentity && canonicalSessionId
      ? selectCues(focusTimelineForSession(state.timelines[sessionId], canonicalSessionId, trackHost)) : undefined)
  const localClips = useMemo(() => !nativeMessages
    ? current?.access ? selectCues(focusTimelineForSession(timeline, canonicalSessionId, current.access.executionHostId)) : compact
    : undefined, [nativeMessages, current?.access, selectCues, timeline, timeline?.revision, timeline?.items, timeline?.stream, canonicalSessionId, compact])
  const hostId = current?.hostId ?? inputReference?.hostId ?? identity?.hostId
  const id = current?.id ?? inputReference?.agentSessionId ?? sessionId
  const kind = current?.kind ?? identity?.kind
  const historical = !current
  const name = historical ? identity?.name ?? id : id
  const participant = useMemo(() => hostId && kind !== 'terminal' ? { hostId, id, name, historical } : undefined,
    [hostId, id, name, historical, kind])
  const trackLayer = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    setSkipped(!row.observing && !row.revealMatch)
    if (row.observing) return layer(node, setSkipped, participant)
  }, [layer, row.observing, row.revealMatch, participant])
  const reveal = useCallback(() => setSkipped(false), [])
  return <TrackSurface row={row} source={source} localClips={localClips} window={window} position={position}
    skipped={skipped} trackLayer={trackLayer} reveal={reveal}
    trackKey={participant && focusContextIdentityKey(participant.hostId, participant.id)} />
}

type SurfaceProps = ProjectionProps & {
  localClips: ReturnType<ReturnType<typeof createFocusClipSelector>> | undefined
  trackKey: string | undefined
  window: FocusTimeWindow; position: number; skipped: boolean; reveal: () => void
  trackLayer: (node: HTMLDivElement | null) => void | (() => void)
}

const TrackSurface = memo(function TrackSurface({ row, source, localClips, window, position, skipped, trackLayer, reveal, trackKey }: SurfaceProps) {
  const { track, selected, nativeMessages, retainedWork, observing, now, scaleWidth, lanePath, laneProject, laneSummary,
    time, onSelect, onDismiss, onInspect, onInspectWork, onPresence, onEvent, onEventChanged, onCurrentPresence } = row
  const { originalSource, trackHost, framesFor, agent, canonicalSessionId, name, trackRecords,
    activitySemantic, currentStateLabel, working, ownWorkItems, workItems, semantic, runId, workHistory, workSegments, workIndex } = source
  const { dateClock } = time
  const { current: context, identity, sessionId } = track
  const segments = useMemo(() => track.segments.map(visit => projectFocusVisit(visit, window)), [track.segments, window])
  const visibleWork = workIndex?.query({ start: window.start, end: Math.min(now, window.end) }) ?? workSegments
  const workIntervals: Array<(typeof workSegments)[number] & NonNullable<ReturnType<typeof clipFocusWorkInterval>>> = []
  for (const { segment, identity } of visibleWork) {
    const clipped = clipFocusWorkInterval(segment, window, now)
    if (clipped) workIntervals.push({ segment, identity, ...clipped })
  }
  const work = focusWorkSegment(source.currentStart, window, now)
  const needsCues = !!work || workIntervals.length > 0
  const recipients = useContext(TraceRecipients)
  const tracing = !!trackKey && recipients?.has(trackKey)
  const markerRecords = localClips?.messages ?? trackRecords
  useMailSource(trackKey, context?.access?.executionHostId ?? trackHost, canonicalSessionId ?? sessionId, markerRecords)
  // Record facts are checked when observed; the slowly refreshed playhead is not their arrival fence.
  const messageIndex = useMemo(createFocusMessageIndex, [])
  const messages = useMemo(() => markerRecords.length
    ? messageIndex(markerRecords).query({ start: window.start, end: Math.min(window.end, Date.now()) })
    : EMPTY_FOCUS_MESSAGES, [markerRecords, window, now, messageIndex])
  const messageGroups = useMemo(() => messages.length ? focusMessageMarkers(messages, window, scaleWidth) : EMPTY_MARKERS, [messages, window, scaleWidth])
  // Same-fact window replies must not cancel a pending hover. Only the displayed group's facts matter.
  const messageGroupVersion = useMemo(() => messageGroups.length && JSON.stringify(messageGroups.map(group => [group.startAt, group.endAt,
    group.records.map(record => [record.id, record.role, record.author?.kind, Boolean(record.input)])])), [messageGroups])
  const liveNow = context?.processState === 'running' && position >= 0 && position <= 100
  const directInputs = useMemo(() => {
    if (!nativeMessages) return localClips?.inputs
    const inputs = trackRecords.flatMap(record => {
      const direct = conversationMessageEvidence(record).directMessage
      return direct && record.recordedAt != null ? [{ ...direct, recipientSessionId: record.agentSessionId, at: record.recordedAt }] : []
    })
    return inputs.length ? JSON.stringify(inputs) : undefined
  }, [nativeMessages, trackRecords, localClips])
  const cues = useMemo(() => nativeMessages
    ? focusClipCues(trackRecords, canonicalSessionId ?? sessionId, framesFor)
    : localClips?.cues ?? EMPTY_CLIP_CUES,
  [nativeMessages, trackRecords, canonicalSessionId, sessionId, framesFor, localClips])
  const messagesById = useMemo(() => focusMessageCues(cues), [cues])
  const keyframes = useKeyframes(needsCues && !originalSource && observing && trackHost === 'local' && canonicalSessionId
    ? 'terminal:' + canonicalSessionId : undefined)
  const clipCues = useMemo(() => addFocusKeyframes(cues, keyframes), [cues, keyframes])
  const mail = useTrackMail(trackKey)
  const mailBySegment = useMemo(() => mail.length ? matchFocusClipMail(workHistory.segments, mail, now) : undefined,
    [workHistory.segments, mail, now])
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
    [clip.counts, clip.source === 'Observation' && [clip.at, clip.text], clip.dialogue.map(cue => [cue.source, cue.text, cue.at]),
      clip.shots.map(shot => [shot.frame.key, shot.at, shot.source, shot.text])])), [matches])
  const mailVersion = useMemo(() => mailBySegment?.size && JSON.stringify(Array.from(mailBySegment, ([segment, group]) =>
    [segment.startAt, segment.run.runId, group.count, group.entries.map(entry =>
      [entry.key, entry.direction, entry.at, entry.peer, entry.excerpt])])), [mailBySegment])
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
  const visitVersion = useMemo(() => JSON.stringify(track.segments.map(segment => [segment.focusedAt, segment.end, segment.identity])), [track.segments])
  // This track already owns these subscriptions. Expire its disposable event
  // intent when its facts change; never change the fixed conversation Reader.
  useLayoutEffect(() => {
    onEventChanged(track.key)
    return focusTrackEventCleanup(track.key, onEventChanged)
  }, [track.key, runId, agent?.processState, semantic?.state, semantic?.stateEnteredAt, agent?.stale, activitySemantic, ownWorkItems, retainedWork?.items, visitVersion, messageGroupVersion, clipVersion, imageVersion, mailVersion, time.zone, onEventChanged])
  const hoverEvent = useTrackHover(track.key, onEvent, onDismiss)
  const project = context ? laneProject ?? context.workspaceName : identity?.project?.name
  // Offscreen controls must remain in native Tab order. Reuse their immutable
  // elements for short histories only. Never materialize a long interval index.
  const parked = useMemo(() => {
    if (!skipped || workIndex || !workSegments.length) return
    const controls = new Map<FocusWorkInterval, ReactNode>()
    for (const { segment, identity } of workSegments) {
      const through = segment.end === 'current' ? now : segment.endAt ?? segment.startAt
      controls.set(segment, <FocusHistoryClip key={`${segment.run.runId}:${segment.startAt}`} {...NO_PLACEMENT}
        track={track} name={name} project={project} time={time} now={now} hoverEvent={hoverEvent}
        segment={segment} workIdentity={identity} start={segment.startAt} through={through}
        cue={matches.get(segment)} matchedMail={mailBySegment?.get(segment)} insets={undefined} fit="shared" neighbor={undefined} onSelect={onSelect} onInspectWork={onInspectWork} />)
    }
    return controls
  }, [skipped, workIndex, workSegments, track, name, project, time, now, hoverEvent, matches, mailBySegment, onSelect, onInspectWork])
  const currentMarkdown = useClipMarkdown(work && !skipped ? currentCue?.text : undefined)
  // A jump must still be able to frame a delayed input after a pan has
  // removed the entire row. Hidden metadata has no track or layout box.
  if (!present) return tracing && directInputs
    ? <span hidden data-focus-timeline-key={trackKey} data-direct-inputs={directInputs} /> : null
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
    if (insets && localClips && !clip?.cover) return { ...insets, captionBelow: true }
    if (insets && clip && !clip.attachmentOnly) {
      const pixels = width * scaleWidth / 100
      const gap = pixels - insets.left - insets.right
      if (pixels >= 52 && gap < (clip.cover ? 126 : 76)) return { ...insets, captionBelow: true }
    }
    return insets
  }
  const currentInsets = work ? labelInsets(work.left, work.width, currentCue) : undefined
  // A zoom can add or remove the first clip. Keep the same local origin
  // across that cut for short histories inside the bounded overscan.
  const rowBounds = skipped || workIntervals.length < 3 ? undefined
    : timelineRowBounds(workIndex ? visibleWork : workSegments, window, item => item.segment.startAt,
      ({ segment }) => focusWorkThrough(segment, now))
  // In a compressed row the gaps change on every zoom. Let one grid
  // update position the native buttons without mutating each one's style.
  const gridTemplateColumns = rowBounds?.gridColumns?.(workIntervals, item => item.segment.startAt, item => item.through)
  const rowStyle = gridTemplateColumns ? { ...rowBounds!.style, display: 'grid', gridTemplateColumns } : rowBounds?.style
  const captions = !skipped && (localClips || !messageGroups.length) && !work ? sharedCaptions(workIntervals, matches, scaleWidth) : undefined
  let captionIndex = 0
  const currentCaption = currentMarkdown?.plain ?? (work ? clipCaption(currentCue, 'current') : undefined)
  const currentFit = work ? captionFit(work.width, scaleWidth, currentInsets, currentCue) : 'normal'
  const currentQuery = !skipped ? clipQuery(currentFit, currentCue, currentCaption) : undefined
  const latestVisit = segments.at(-1)
  const status = liveNow ? currentStateLabel ?? 'Online'
    : gapVisible ? 'Observation gap'
    : workIntervals.length ? 'Work recorded'
    : latestVisit ? 'Focused ' + time.minuteClock(latestVisit.focusedAt)
    : 'History'
  const liveLabel = working && !work && !workIntervals.some(item => item.segment.end === 'current')
    ? `${currentStateLabel} · Work start unknown` : currentStateLabel
  const currentFact = `Run alive · ${liveLabel} · Run start unknown`
  const firstWorkAt = workHistory.coverage.gaps || workHistory.coverage.truncated || retainedWork?.trimmed
    ? undefined : workHistory.segments[0]?.startAt ?? entered
  return <div className="recent-focus__track" data-direct-inputs={directInputs} data-first-work-at={firstWorkAt} data-branch-depth={row.branch?.depth} data-clips-deferred={skipped || undefined} data-focus-timeline-id={sessionId} data-focus-timeline-key={trackKey} data-focus-current={selected || undefined} data-history-only={!context ? 'true' : undefined}>
    {(segments.length > 0 || messageGroups.length > 0 || gapPosition !== undefined) && <TimelineBand>
      {segments.length > 0 && <path data-band="visits" d={segments.map(({ left, width }) =>
        width ? `M${left} 14h${width}` : `M${left} 12v4`).join('')} />}
      {messageGroups.length > 0 && <path data-band="messages" d={messageGroups.map(group => `M${group.anchorFraction * 100} 1v6`).join('')} />}
      {gapPosition !== undefined && <path data-band="gap" d={`M${gapPosition} 8v5`} />}
    </TimelineBand>}
    <div className="recent-focus__track-content" ref={trackLayer} onFocusCapture={skipped ? reveal : undefined}>
      <FocusTrackIdentity track={track} branch={row.branch} selected={selected} status={status} currentStateLabel={currentStateLabel}
        project={project} lanePath={lanePath} laneSummary={laneSummary} time={time} name={name} originalSource={originalSource}
        observing={observing} messageCount={messages.length} working={liveNow && working}
        signal={gapVisible ? 'gap' : liveNow && (activitySemantic === 'unknown' || activitySemantic === 'unsupported' || context?.bucket === 'attention' || context?.sourceIssueLabel) ? 'attention' : undefined}
        onSelect={onSelect} onInspect={onInspect} />
      <div className="recent-focus__lane" style={{ '--timeline-marker-size': `${TIMELINE_MARKER_SIZE}px`, '--timeline-marker-radius': `${TIMELINE_MARKER_RADIUS}px`, '--timeline-marker-height': `${TIMELINE_MARKER_HEIGHT}px` } as React.CSSProperties}>
        {position >= 0 && position <= 100 ? <span className="recent-focus__playhead" data-now={now} style={{ left: `${position}%` }} aria-hidden="true" /> : null}
        {work && context ? <button type="button" aria-keyshortcuts="F" className="recent-focus__working is-current" data-timeline-clip={clipFinish(currentCue, currentCaption)} data-clip-source={currentCue?.source} data-timeline-start={Math.max(window.start, work.enteredAt)} data-working-entered-at={work.enteredAt} data-working-through={Math.min(now, window.end)} data-run-id={context.runId}
          style={{ left: `${work.left}%`, width: `${work.width}%` }}
          aria-label={`Return to ${name}, working since ${dateClock(work.enteredAt)}, Run start unknown${clipDescription(currentCue, currentCaption, currentQuery?.plain)}`}
          {...hoverEvent(`work:${track.key}:${work.enteredAt}`, () => focusWorkingFacts({ startAt: work.enteredAt, startKnown: true, endAt: now, end: 'current' }, time, undefined, { name, project }, now, currentCue))}
          onContextMenu={event => {
            event.preventDefault()
            onInspectWork({ startAt: work.enteredAt, startKnown: true, end: 'current', endAt: null,
              ...(context.runId && { run: { runId: context.runId } }) }, track, event.currentTarget)
          }}
          onClick={() => onSelect(context.id, context)}>
          <FocusWorkLabel fit={currentFit} insets={currentInsets} text={currentCaption} formatted={currentMarkdown?.formatted} cue={currentCue} query={currentQuery} />
        </button> : null}
        {workIntervals.length > 0 && <div className="recent-focus__work-row" style={rowStyle}>
          {workIntervals.map(({ segment, identity, left, width, through }, index) => {
            // A clipped leading cut exposes the current window start to the guide.
            if (parked && segment.startAt >= window.start) return parked.get(segment)
            const cue = matches.get(segment)
            const insets = messageGroups.length || coverEdges ? labelInsets(left, width, cue) : undefined
            const shared = captions?.[captionIndex]
            const fit = skipped || shared && index >= shared.first ? 'shared' : captionFit(width, scaleWidth, insets, cue)
            if (shared?.last === index) captionIndex++
            let neighbor: string | undefined
            if (cue && !cue.image && (shortCaption(fit) || (fit === 'normal' && scaleWidth > 0))) {
              for (const nearby of [workIntervals[index - 1], workIntervals[index + 1]]) {
                if (!nearby || nearby.segment.run.runId !== segment.run.runId) continue
                const other = matches.get(nearby.segment)
                if (other?.source !== cue.source || other.image || other.text === cue.text || other.text[0] !== cue.text[0]) continue
                // At medium widths keep the original sentence unless a
                // repeated prefix would consume most of the visible line.
                if (fit === 'normal' && (cue.text.length <= 8 || !other.text.startsWith(cue.text.slice(0, 8)))) continue
                neighbor = other.text
                break
              }
            }
            const placement = skipped ? NO_PLACEMENT
              : gridTemplateColumns ? { left: '0%', width: '100%', gridColumn: `${index * 2 + 2} / span 1` }
              : rowBounds?.place(segment.startAt, through) ?? { left: `${left}%`, width: `${width}%` }
            return <FocusHistoryClip key={`${segment.run.runId}:${segment.startAt}`} {...placement}
              track={track} name={name} project={project} time={time} now={now} hoverEvent={hoverEvent}
              segment={segment} workIdentity={identity} start={Math.max(window.start, segment.startAt)} through={through}
              cue={cue} matchedMail={mailBySegment?.get(segment)} insets={insets} fit={fit} sharedLabel={fit === 'shared' ? shared?.text : undefined}
              neighbor={neighbor} onSelect={onSelect} onInspectWork={onInspectWork} />
          })}
        </div>}
        {captions?.map(({ first, last, left, width, text, formatted }) =>
          <span key={first} className="recent-focus__shared-caption" aria-hidden="true" style={{ left: `${left}%`, width: `${width}%` }}>
            <span dir="auto">{formatted ?? text}</span>{width * scaleWidth / 100 >= 76 && <small>×{last - first + 1}</small>}
          </span>)}
        {gapPosition !== undefined ? <span className="recent-focus__work-gap" data-timeline-at={gapAt} data-side={gapPosition > 50 || (liveNow && gapPosition > 0 && (position - gapPosition) * scaleWidth / 100 < 18) ? 'left' : undefined} tabIndex={0} role="img" style={{ left: `${gapPosition}%` }} aria-label={`${name}, working history observation gap; working start and end not recorded`} {...hoverEvent(`gap:${track.key}:${gapAt}`, () => focusGapFacts(name, gapAt, time))}><ThemeStatusUnknownIcon size={6} /></span> : null}
        {liveNow && context ? <button type="button" className={`recent-focus__live${working ? ' is-working' : ''}`} data-timeline-at={now} data-run-state="running" data-run-id={context.runId}
          style={{ left: `${position}%` }} aria-label={`Return to ${name}, ${currentFact}, current time ${source.nowLabel}`}
          {...hoverEvent(`live:${track.key}`, () => focusLiveFacts(name, liveLabel, project, now, time))} onClick={() => onSelect(context.id, context)}><ThemeStatusPresenceRunningIcon size={6} /></button> : null}
        {segments.map((item, index) => <button key={`${item.focusedAt}:${index}`} type="button" className={`recent-focus__segment${selected ? ' is-current' : ''}${item.end === undefined ? ' is-open' : ''}`}
          style={{ left: `${item.left}%`, width: item.width === undefined ? undefined : `${item.width}%` }}
          data-timeline-start={Math.max(window.start, item.focusedAt)} data-focused-at={item.focusedAt} data-known-end={item.end} aria-current={selected ? 'true' : undefined}
          aria-label={`${context ? 'Return to' : 'Inspect focus in'} ${context ? name : item.identity?.name ?? name}, focused at ${dateClock(item.focusedAt)}${item.end === undefined ? ', next focus not recorded' : ''}`}
          {...hoverEvent(`focus:${track.key}:${item.focusedAt}`, () => focusVisitFacts(item, time))}
          onClick={event => context ? onSelect(sessionId, context) : onInspect(item, event.currentTarget)}><span>{time.clock(item.focusedAt)}</span></button>)}
        {messageGroups.length > 0 && <FocusTrackMessages row={row} name={name} originalSource={originalSource}
          skipped={skipped} messages={messages} messageGroups={messageGroups} needsCues={needsCues} messagesById={messagesById} coverEdges={coverEdges} />}
      </div>
    </div>
  </div>
}, (before, after) => {
  // A parked row keeps the same native controls until a cut crosses the
  // window. A leading cut also exposes the clipped start to the guide.
  if (!before.skipped || !after.skipped || before.row !== after.row || before.source !== after.source ||
      before.localClips !== after.localClips || before.trackLayer !== after.trackLayer) return false
  if (before.position !== after.position && [before.position, after.position].some(p => p >= 0 && p <= 100)) return false
  const { workSegments, workIndex, trackRecords, workHistory, currentStart } = after.source
  if (workIndex || trackRecords.length || after.localClips?.messages.length || after.row.track.segments.length || workHistory.coverage.gaps || currentStart !== null) return false
  for (const { segment } of workSegments) {
    const start = segment.startAt
    if (start > after.row.now) continue
    const end = focusWorkThrough(segment, after.row.now)
    const visible = start <= before.window.end && end >= before.window.start
    if (visible !== (start <= after.window.end && end >= after.window.start)) return false
    if (visible && start < Math.max(before.window.start, after.window.start)) return false
  }
  return true
})

// The speaker and its resolver are independent of the marker position.
const TimelineAvatar = memo(function TimelineAvatar({ speaker, describe }: {
  speaker: NonNullable<ConversationRecord['speaker']>; describe: FocusDescribeSpeaker
}) {
  return <FocusSpeakerAvatar speaker={speaker} identity={describe(speaker)} size={16} />
})

// Only mounted message controls need speaker and avatar subscriptions.
function markerInput(record: ConversationRecord) {
  return !!record.input || record.kind === 'user-message'
}

// Resolve only on inspection or activation. A trailing system event must
// not displace the latest available message in the original source order.
function primaryRecordIndex(records: readonly ConversationRecord[]) {
  for (let i = records.length - 1; i >= 0; --i) {
    const item = records[i]!
    if (item.role === 'message' && sameFocusTrack(records[0]!, item)) return i
  }
  return records.length - 1
}

function MessagePair({ records }: { records: readonly ConversationRecord[] }) {
  return <span className="recent-focus__message-pair" aria-hidden="true">
    {records.map(record => {
      const voice = focusMessageVoice(record)
      const Icon = voice ? voiceIcon[voice] : record.role === 'observation' ? ThemeObjectHistoryIcon
        : record.speaker?.role === 'unknown' ? ThemeStatusUnknownIcon : ThemeObjectConversationIcon
      return <span key={record.id} data-voice={voice}><Icon size={10} /></span>
    })}
  </span>
}

const FocusTrackMessages = memo(function FocusTrackMessages({ row, name, originalSource, messages, messageGroups, needsCues, messagesById, coverEdges, skipped }: {
  skipped: boolean
  row: FocusTimeTrackProps; name: string; originalSource: boolean; messages: readonly ConversationRecord[]
  messageGroups: ReturnType<typeof focusMessageMarkers>; needsCues: boolean
  messagesById: ReturnType<typeof focusMessageCues> | undefined; coverEdges: ReadonlyMap<string, number> | undefined
}) {
  const { track, time, scaleWidth, observing, onPreview, onDismiss, onEvent } = row
  const { clock } = time
  const { identity } = track
  const summary = !row.nativeMessages
  const search = useContext(FocusTimelineMatchContext)
  const stableMessages = useShallow((items: readonly ConversationRecord[]) => items)
  const describeMessageSpeaker = useFocusSpeakerResolver(stableMessages(originalSource || skipped ? EMPTY_FOCUS_MESSAGES : messages), observing && !skipped, !originalSource)
  return messageGroups.map(({ records, startAt, endAt, fraction, anchorFraction }, index) => {
    const message = records[0]!, multiple = records.length > 1
    const hit = search?.current && records.includes(search.current) ? search.current
      : search && records.find(record => search.matches.has(record))
    const match = hit ? hit === search?.current ? 'current' : 'match' : undefined
    const read = (anchor: HTMLElement, selected: ConversationRecord) =>
      onPreview(track, selected, anchor, true, false, multiple ? records : undefined, undefined, summary)
    const open = (event: React.MouseEvent<HTMLButtonElement>) => {
      if (hit && search) search.read(hit)
      else read(event.currentTarget, multiple ? records[primaryRecordIndex(records)]! : message)
    }
    if (skipped) return <button key={message.id} type="button" className="recent-focus__message"
      data-message-id={message.id} data-timeline-at={startAt} data-message-at={startAt} data-message-through={endAt}
      aria-label={`${records.length} conversation records in ${name} at ${clock(startAt)}`}
      data-timeline-match={match} onClick={open} />
    const inputs = records.filter(record => record.role === 'message' && (markerInput(record) || record.author?.kind !== 'agent')).length, replies = records.filter(record => record.role === 'message' && record.author?.kind === 'agent' && !markerInput(record)).length
    const observations = records.filter(record => record.role === 'observation').length
    const systems = records.filter(record => record.role === 'notice').length, interactions = records.filter(record => record.role === 'interaction').length
    const recordKind = Number(inputs > 0) + Number(replies > 0) + Number(systems > 0) + Number(observations > 0) + Number(interactions > 0) > 1 ? 'mixed' : observations ? 'observation' : interactions ? 'interaction' : message.kind
    const recordCounts = multiple ? messageCounts(inputs, replies, observations, interactions, systems) : ''
    const recordedRange = startAt === endAt ? `at ${time.detailed(startAt)}` : `from ${time.detailed(startAt)} through ${time.detailed(endAt)}`
    const speaker = message.speaker!
    const anchorOffset = (anchorFraction - fraction) * scaleWidth
    // Share the empty space between markers. Labels never expand the
    // hit area or feed back into grouping and timestamp placement.
    const label = needsCues || multiple ? null : focusMarkerLabelSpace(messageGroups, index, scaleWidth)
    const action = observations ? 'Observation'
      : systems ? 'Notice' : interactions ? 'Interaction' : replies ? 'Reply'
      : markerInput(message) ? 'Input' : speaker.role === 'human' ? 'You' : speaker.role === 'external' ? 'External' : 'Message'
    const voice = focusMessageVoice(message)
    const direct = !multiple ? conversationMessageEvidence(message).directMessage : undefined
    const groupVoice = multiple && records.some(record => focusMessageVoice(record) !== voice) ? 'mixed' : voice
    const Voice = voice && voiceIcon[voice]
    const entry = messagesById?.get(message.id)
    const image = messagesById?.size ? records.find(record => messagesById.get(record.id)?.image) : undefined
    const shot = image && messagesById?.get(image.id)
    const adjacent = shot?.frames?.[0] && coverEdges?.get(shot.frames[0].key)
    const sharedStill = adjacent !== undefined && Math.abs(fraction * scaleWidth - adjacent) <= TIMELINE_MARKER_SIZE
    const nearby = () => focusMessageContext(messageGroups, index, messagesById, describeMessageSpeaker, time)
    const groupFacts = (target: HTMLElement, move: number): FocusEventPreview => ({
      kind: 'messages', name, event: multiple ? `${records.length} conversation records` : summary ? 'Conversation excerpt' : shot?.source === 'Query' ? 'Your image' : 'Reply image', time: recordedRange,
      ...(messagesById?.size && (!multiple || shot) && messageDetails(records, messagesById, time)),
      ...(summary && !multiple && !entry && { recap: focusPeerExcerpt(message) ?? '' }),
      ...(multiple ? { group: { records, primary: primaryRecordIndex(records), move, describe: describeMessageSpeaker, time,
        read: (selected: ConversationRecord) => read(target, selected) } } : { nearby: nearby() }),
      project: identity?.project ? `Observed Context project · ${identity.project.name}` : 'Project not recorded',
      note: multiple ? '↑ ↓ Choose a record · Enter to read' : summary ? 'Open Conversation Records to read the original.' : 'Click to open the original message.'
    })
    const inspect = (target: HTMLElement, immediate = false, move = 0) => {
      if (summary || multiple || shot) onEvent(track.key, message.id, () => groupFacts(target, move), target, immediate)
      else onPreview(track, message, target, false, immediate, undefined, nearby)
    }
    return <button key={message.id} type="button" className={`recent-focus__message${multiple ? ' recent-focus__message--group' : ''}`} data-excerpt={summary || undefined} data-image-source={shot?.source} data-voice={groupVoice}
      aria-haspopup={multiple ? 'listbox' : undefined}
      aria-description={multiple ? `${shot ? 'Includes images. ' : ''}Use up and down arrows to choose a record. Enter opens the original.` : voice === 'a2a' ? 'Agent-to-agent message' : shot ? 'Image attached. Open the original message.' : undefined}
      data-message-query={!multiple && entry?.source === 'Query' || undefined} data-message-run={multiple ? undefined : entry?.runId}
      data-direct-message-id={direct?.messageId} data-direct-sender={direct?.senderSessionId}
      data-direct-recipient={direct ? message.agentSessionId : undefined} data-direct-run={direct?.recipientRunId}
      data-message-id={message.id} data-message-ids={JSON.stringify(records.map(record => record.id))} data-message-raw-ids={JSON.stringify(records.map(record => record.rawId))} data-conversation-item-refs={JSON.stringify(records.map(conversationItemRef))} data-record-count={records.length} data-message-raw-id={message.rawId} data-message-source={message.source.kind} data-timeline-at={startAt} data-message-at={startAt} data-message-through={endAt} data-message-author={multiple ? undefined : speaker.role} data-record-kind={recordKind} data-input-message-id={message.input?.id}
      data-layer={index < 12 || undefined}
      style={summary && scaleWidth > 0 ? { left: 0, transform: `translateX(${fraction * scaleWidth - TIMELINE_MARKER_SIZE / 2}px)` }
        : { left: `${fraction * 100}%` }} data-anchor-fraction={anchorFraction} data-display-fraction={fraction} aria-label={multiple ? `${records.length} conversation records in ${name} ${recordedRange}, including ${recordCounts}. Open recorded messages.` : speaker.nativeCollaboration ? `Native collaboration in ${name} at ${clock(message.recordedAt!)}, from ${describeMessageSpeaker(speaker).name}` : speaker.role === 'external' ? `External message in ${name} at ${clock(message.recordedAt!)}, from ${describeMessageSpeaker(speaker).name}, channel ${speaker.external?.actor.application.domain ?? 'not recorded'}, conversation ${speaker.external?.externalConversationId ?? 'not recorded'}` : message.role === 'interaction' ? `Recorded interaction in ${name} at ${clock(message.recordedAt!)}` : message.role === 'observation' ? `${COLLECTED_REPLY_TITLE} · ${name} at ${clock(message.recordedAt!)}, author ${speaker.role === 'unknown' ? 'not recorded' : speaker.id}` : speaker.role === 'system' ? `System message in ${name} at ${clock(message.recordedAt!)}, from ${speaker.id}` : speaker.role === 'agent' ? `${markerInput(message) ? 'Agent input' : 'Agent reply'} in ${name} at ${clock(message.recordedAt!)}, sender ${speaker.id}` : speaker.role === 'human' ? `Your message in ${name} at ${clock(message.recordedAt!)}` : `Prompt in ${name} at ${clock(message.recordedAt!)}, sender not recorded`}

      onMouseEnter={event => inspect(event.currentTarget)} onMouseLeave={event => onDismiss(message.id, event)}
      onFocus={event => { if (!(event.relatedTarget instanceof Element && event.relatedTarget.closest('.recent-focus__message-preview'))) inspect(event.currentTarget, true) }}
      onBlur={event => { if (!(event.relatedTarget instanceof Element && event.relatedTarget.closest('.recent-focus__event-preview'))) onDismiss(message.id) }}
      onKeyDown={multiple && !search ? event => {
        // Escape closes the list but leaves focus on this marker. A new
        // arrow can reopen it without an extra tab cycle.
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
            event.nativeEvent.isComposing || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
        event.preventDefault()
        inspect(event.currentTarget, true, event.key === 'ArrowUp' ? -1 : 1)
      } : undefined}
      data-timeline-match={match} onClick={open}>
      {records.length === 2 ? <MessagePair records={records} /> : multiple ?
        <span className="recent-focus__message-count" aria-hidden="true">{records.length > 99 ? '99+' : records.length}</span> : <>
        {shot && <span className="recent-focus__image-cut" aria-hidden="true">
          {!sharedStill && shot.frames?.length ? <TimelineFilmStrip frames={shot.frames} /> : <ThemeFileImageIcon size={13} />}
        </span>}
        {!shot && <span className="recent-focus__message-avatar"><TimelineAvatar speaker={speaker} describe={describeMessageSpeaker} /></span>}
        {Voice && <span className="recent-focus__voice-icon" aria-hidden="true"><Voice size={8} /></span>}
      </>}{label && <span className="recent-focus__marker-label" data-side={label.side}
        aria-hidden="true" style={{ maxWidth: label.width }}>
        {entry?.text ? <FocusExcerpt text={entry.text} /> : action}
      </span>}
      {Math.abs(anchorOffset) > .1 ? <span className="timeline-marker-stem" data-anchor-side={anchorOffset < 0 ? 'left' : 'right'} style={{ left: `calc(50% + ${Math.min(0, anchorOffset)}px)`, width: `${Math.abs(anchorOffset)}px` }} aria-hidden="true" /> : null}
    </button>
  })
}, (before, after) => {
  // Park geometry only. Native Tab stops follow the exact current grouping.
  // The track reveals its visuals synchronously on focus or before scrolling in.
  if (!before.skipped || !after.skipped || before.row !== after.row || before.name !== after.name ||
      before.messagesById !== after.messagesById || before.messageGroups.length !== after.messageGroups.length) return false
  return before.messageGroups.every(({ records }, index) => {
    const next = after.messageGroups[index]!.records
    return records.length === next.length && records.every((record, i) => record === next[i])
  })
})

const FocusTimeProject = memo(function FocusTimeProject({ project, creation, registered, currentContext, onCurrentPresence, onEvent, onEventChanged, messagesByTrack, messagesByReference, recordedMessageTracks, workByReference, observeWork, observing, now, scaleWidth, lanesByContext, time, onSelect, onPreview, onDismiss, onInspect, onInspectWork }: {
  creation: FocusAgentCreations | undefined
  project: FocusTimelineProject; registered: boolean; currentContext: Pick<FocusContext, 'id' | 'hostId'> | null
  onCurrentPresence(present: boolean): void
  onEvent: InspectTimelineEvent
  onEventChanged(trackKey: string): void
  messagesByTrack: ReadonlyMap<string, { messages: readonly ConversationRecord[]; runtimeId: string | null | undefined }>; messagesByReference: ReadonlyMap<string, readonly ConversationRecord[]>
  recordedMessageTracks: ReadonlyMap<string, ReadonlyMap<string, string>>
  workByReference: ReadonlyMap<string, FocusWorkFacts>
  observing: boolean
  observeWork(reference: SessionHistoryReference, items: readonly AgentTimelineItem[], identity: AgentFocusHistoryIdentity | undefined): void
  now: number; scaleWidth: number
  lanesByContext: ReadonlyMap<string, FocusProjectLane>
  time: FocusTimeFormatters
  onSelect(id: string, context?: FocusContext): void; onPreview: InspectTimelineMessage
  onDismiss(id: string, exit?: React.MouseEvent<HTMLElement>): void; onInspect(segment: FocusVisit, anchor: HTMLElement): void
  onInspectWork(segment: ObservedWork, track: FocusTimelineTrack, anchor: HTMLElement): void
}) {
  const [folded, setFolded] = useState(false)
  const hit = useContext(FocusTimelineMatchContext)?.current
  // A temporary reveal follows the actual routed record. Do not change the
  // user's choice or wake hidden participants merely to locate a search hit.
  const reveal = folded && hit && project.tracks.find(track => {
    if (!track.current) return messagesByTrack.get(track.key)?.messages.includes(hit)
    const address = focusContextIdentityKey(track.current.hostId, track.sessionId)
    const route = recordedMessageTracks.get(address)?.get(hit.id)
    return (!route || route === track.key) && messagesByReference.get(address)?.includes(hit)
  })
  const collapsed = folded && !reveal
  const band = useMemo(projectActivityBand, [])
  const present = useRef(new Set<string>())
  const [presence, notifyPresence] = useState(0)
  const observePresence = useCallback((key: string, visible: boolean) => {
    if (present.current.has(key) === visible) return
    if (visible) present.current.add(key); else present.current.delete(key)
    notifyPresence(revision => revision + 1)
  }, [])
  const tree = useMemo(() => focusTimelineBranches(project.tracks, present.current, creation), [project.tracks, presence, creation])
  const count = project.tracks.filter(track => present.current.has(track.key)).length
  return <section className="recent-focus__project" data-timeline-project={project.key} hidden={count === 0}>
    <button type="button" className="recent-focus__project-heading" aria-label={`${reveal ? 'Keep expanded' : collapsed ? 'Expand' : 'Collapse'} project ${project.name}`} aria-expanded={!collapsed} title={`${project.name} · ${count} Contexts · Project summary, not Run duration${project.tracks.some(track => track.inputProjectObserved) ? ' · Observed Context project; message-time project not recorded' : ''}`} onClick={() => setFolded(value => !value)}>
      <span className="recent-focus__gutter">{collapsed ? <ThemeNavigationDisclosureIcon size={11} /> : <ThemeNavigationDownIcon size={11} />}{registered && project.workspaceId ? <ProjectIcon workspaceId={project.workspaceId} name={project.name} /> : <ThemeObjectHistoryIcon size={12} />}<strong>{project.name}</strong><small>{count}</small></span>
      <span className="recent-focus__project-summary" aria-hidden="true" />
    </button>
    <ProjectBand band={band} now={now} />
    <div className="recent-focus__project-tracks" data-collapsed={collapsed} inert={collapsed} aria-hidden={collapsed || undefined}>
      {(reveal ? [reveal] : tree?.ordered ?? project.tracks).map(track => {
        const address = JSON.stringify([track.current?.hostId ?? track.inputReference?.hostId ?? track.identity?.hostId, track.sessionId])
        const lane = track.current ? lanesByContext.get(address) : undefined
        const prior = !track.current ? messagesByTrack.get(track.key) : undefined
        return <FocusTimeTrack key={track.key} branch={tree?.branches.get(track.key)} band={band} track={track} selected={!!track.current && track.sessionId === currentContext?.id && track.current.hostId === currentContext.hostId} onEvent={onEvent} onEventChanged={onEventChanged} onCurrentPresence={onCurrentPresence} recordedMessageTracks={recordedMessageTracks.get(address)} retainedWork={workByReference.get(address)} observeWork={observeWork} observing={observing && !folded} revealMatch={observing && reveal === track} nativeMessages={track.current ? messagesByReference.get(address) : prior?.messages} mountedMessages={prior?.runtimeId !== undefined} now={now} scaleWidth={scaleWidth} lanePath={lane?.labels.slice(1).join(' / ')} laneProject={lane?.labels[0]} laneSummary={lane?.summary} time={time} onSelect={onSelect} onPreview={onPreview} onDismiss={onDismiss} onInspect={onInspect} onInspectWork={onInspectWork} onPresence={observePresence} />
      })}
    </div>
  </section>
})

function FocusTimelineLegend({ active, reading, sources, serviceNotice, latestIncomplete, onRead }: { active: boolean; reading: { sourceCount: number; trimmed: boolean }; sources: number; serviceNotice: string | null; latestIncomplete: boolean; onRead(anchor: HTMLElement): void }) {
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
      <Dialog.Content className="dialog-surface recent-focus__legend-dialog" aria-label="Timeline meaning and coverage" onEscapeKeyDown={event => { event.preventDefault(); setOpen(false) }} onPointerDownCapture={event => event.stopPropagation()} onCloseAutoFocus={event => { if (dormantClose.current || readingNext.current) { event.preventDefault(); readingNext.current = false } }}>
        <header><Dialog.Title>Timeline key</Dialog.Title><Dialog.Close asChild><button type="button" className="icon-button" aria-label="Close timeline meaning and coverage"><ThemeActionCloseIcon size={14} /></button></Dialog.Close></header>
        <Dialog.Description>Hover for details. Click to open the Context or inspect history.</Dialog.Description>
        <dl className="recent-focus__legend-definitions">
          <dt><i data-focus-fact="now" />Now</dt><dd>Current time</dd>
          <dt><i data-focus-fact="working" />Working</dt><dd>Recorded activity</dd>
          <dt><i data-focus-fact="focus" />Focused</dt><dd>When you viewed a Context</dd>
          <dt><ThemeStatusPresenceRunningIcon size={7} data-focus-fact="alive" />Running</dt><dd>Online, possibly idle</dd>
          <dt><ThemeConversationOutgoingIcon size={11} />Query</dt><dd>Prompt excerpt</dd>
          <dt><ThemeConversationIncomingIcon size={11} />Reply</dt><dd>Agent response</dd>
          <dt><ThemeObjectHistoryIcon size={11} />Activity</dt><dd>Work with no matching summary or image</dd>
        </dl>
        <section className="recent-focus__legend-coverage" aria-label="Input coverage">
          <strong>{read} {read === 1 ? 'source' : 'sources'} read · {sources} available</strong>
          {serviceNotice ? <p role="status">{serviceNotice}</p> : null}
          {latestIncomplete ? <p>Some recent records are outside this window. Refresh or load earlier pages in Conversation records.</p> : null}
          {reading.trimmed && <p>Older sources were released. Reopen them in Conversation records.</p>}
          <details><summary>About missing records</summary>
            {read < sources && <p>Other sources have not been read. Open a source in Conversation records to include it.</p>}
            <p>Being online does not mean it is working. Missing older observations are not reconstructed from messages or focus visits.</p>
            <p>Conversation records without a recorded time remain in the record reader. It also explains missing native identities and unavailable sources.</p>
            <p>Focus keeps whole conversation windows within a {FOCUS_READING_BYTES / (1024 * 1024)} MiB reading budget. It protects the selection and pinned preview, and does not cover the entire history.</p>
          </details>
        </section>
        <footer><Button type="button" onClick={() => { readingNext.current = true; setOpen(false); if (trigger.current) onRead(trigger.current) }}>Open conversation records</Button></footer>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}

function FocusHistoryObservation({ segment, anchor, time, onClose }: { segment: FocusVisit; anchor: HTMLElement; time: FocusTimeFormatters; onClose(): void }) {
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
function intervalZoomKey(event: React.KeyboardEvent) {
  return event.key === 'f' && !event.repeat && !event.defaultPrevented && !event.nativeEvent.isComposing &&
    !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey
}

function FocusWorkingObservation({ segment, track, anchor, time, onZoom, onClose }: {
  segment: ObservedWork; track: FocusTimelineTrack; anchor: HTMLElement; time: FocusTimeFormatters; onZoom(): void; onClose(): void
}) {
  const endings = { 'state-change': 'Another semantic state was observed', 'run-ended': 'Run ended or was interrupted', 'observation-gap': 'Observation became unavailable', unknown: 'No subsequent observation recorded', current: 'Working at the time of observation' }
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}><DocumentOverlayPortal component={Dialog.Portal}>
    <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
    <Dialog.Content className="confirmation-dialog dialog-surface recent-focus__observation" onKeyDown={event => {
      if (!intervalZoomKey(event)) return
      event.preventDefault()
      event.stopPropagation()
      onZoom()
    }} onCloseAutoFocus={event => {
      event.preventDefault()
      if (anchor.isConnected && !anchor.closest('[inert]') && anchor.ownerDocument.activeElement === anchor.ownerDocument.body) anchor.focus()
    }}>
      <Dialog.Title className="confirmation-dialog__title">{track.current?.name ?? track.identity?.name ?? track.sessionId}</Dialog.Title>
      <Dialog.Description className="confirmation-dialog__description">Recorded working state. Reading this observation does not restore a Session or start a Run.</Dialog.Description>
      <dl><dt>{segment.startKnown ? 'Started' : 'Observed'}</dt><dd>{time.detailed(segment.startAt)}{segment.startKnown ? '' : ' · Start not recorded'}</dd>
        <dt>{segment.end === 'current' ? 'Observed through' : 'End'}</dt><dd>{segment.endAt === null ? 'Not recorded' : time.detailed(segment.endAt)}</dd>
        <dt>Boundary</dt><dd>{endings[segment.end]}</dd><dt>Run</dt><dd>{segment.run?.runId ?? 'Not recorded'}</dd><dt>Session</dt><dd>{track.sessionId}</dd>
        <dt>Project</dt><dd>{track.identity?.project?.name ?? 'Not recorded'} · Observed Context identity</dd></dl>
      <p>State observations do not measure CPU execution or prove task success. Older history or missing transitions may remain unknown.</p>
      <footer>
        <Dialog.Close asChild><Button type="button">Close</Button></Dialog.Close>
        <Button type="button" aria-label="Zoom to work interval" aria-keyshortcuts="F" onClick={onZoom}>
          <ThemeActionZoomInIcon size={14} /> Zoom to interval <kbd>F</kbd>
        </Button>
      </footer>
    </Dialog.Content>
  </DocumentOverlayPortal></Dialog.Root>
}

export const RecentFocusTimeline = memo(function RecentFocusTimeline({ entries, creation, currentSessionId, currentContext = null, contexts, orderSubjects = contexts, lanes, hierarchy, onSelect, onSelectContext, onReveal, historyWindowRequest, catalogue: sharedCatalogue, projectScope, onToggleProjectScope, sourceStatus, visible = true }: {
  creation?: FocusAgentCreations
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
  const [savedCompression, saveCompression] = useTimelineCompression('focus')
  const { hours, anchor, pageHours, setHours, panBy, zoomTo, goBack, canGoBack, setAnchor,
    compression, setCompression, locateMatch, endSearch } = useFocusTimeNavigation(savedCompression, saveCompression)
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
  const formatEventTime = useCallback((at: number, compact = false) => compact ? time.clock(at) : time.shortDate(at) + ' ' + time.clock(at), [time])
  useEffect(() => { setDateDraft(null); setDateError(null); setDateChoice(null) }, [time.zone])
  const [now, setNow] = useState(Date.now)
  const clockObserved = useRef(false)
  const [documentActive, setDocumentActive] = useState(document.visibilityState !== 'hidden')
  const documentVisible = visible && documentActive
  const [readerOpen, setReaderOpen] = useState(false)
  const [currentTrackPresent, setCurrentTrackPresent] = useState(false)
  const onCurrentPresence = useCallback((present: boolean) => setCurrentTrackPresent(present), [])
  const readerOpenRef = useRef(readerOpen); readerOpenRef.current = readerOpen
  const previewFocusIntent = useRef(false)
  const [preview, setPreview] = useState<{ message: ConversationRecord | undefined; interactive: boolean; anchor: HTMLElement; initialBounds?: DOMRect | undefined; records?: readonly ConversationRecord[] | undefined; nearby?: readonly FocusMessageLine[] | undefined; event?: FocusEventPreview; eventKey?: string; eventTrack?: string; pick?: ReturnType<typeof focusMarkerSelection>; origin?: PreviewOrigin | undefined } | null>(null)
  const previewRef = useRef(preview); previewRef.current = preview
  const [previewTransit] = useState(createFocusPreviewTransit)
  const cancelPreviewIntent = previewTransit.cancel
  const [workObservation, setWorkObservation] = useState<{ segment: ObservedWork; track: FocusTimelineTrack; anchor: HTMLElement } | null>(null)
  const inspectWorkObservation = useCallback((segment: ObservedWork, track: FocusTimelineTrack, anchor: HTMLElement) => {
    // A pinned reading must not extend a Run that ended while it was open.
    setWorkObservation({ segment: segment.end === 'current' ? { ...segment, endAt: now } : segment, track, anchor })
  }, [now])
  const [observation, setObservation] = useState<{ segment: FocusVisit; anchor: HTMLElement } | null>(null)
  const inspectObservation = useCallback((segment: FocusVisit, anchor: HTMLElement) => setObservation({ segment, anchor }), [])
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
  const viewportIntent = useRef({ hours, now, anchor, pageHours, scaleWidth })
  viewportIntent.current = { hours, now, anchor, pageHours, scaleWidth }
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const wheel = (event: WheelEvent) => {
      const target = event.target
      if (event.ctrlKey || event.metaKey || !event.shiftKey && Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return
      if (!(target instanceof Element) || target.closest('input, select, textarea, [contenteditable="true"], .recent-focus__gutter')) return
      const namedTimeTarget = target.closest('.recent-focus__time-scale, .recent-focus__lane, .recent-focus__project-summary')
      // Work, message and visit buttons are part of the time surface.
      // An unhandled horizontal gesture over a control outside it stays native.
      if (!namedTimeTarget && target.closest('button')) return
      const measured = namedTimeTarget && viewportIntent.current.scaleWidth
      const timeRect = measured ? null : viewport.querySelector('.recent-focus__time-scale')?.getBoundingClientRect()
      const blankTimeTarget = target.closest('.recent-focus__canvas, .recent-focus__viewport, .recent-focus__tracks, .recent-focus__empty')
        && timeRect && event.clientX >= timeRect.left && event.clientX <= timeRect.right
      if (!namedTimeTarget && !blankTimeTarget) return
      const width = measured || timeRect?.width || 0
      const movement = focusWheelTimeDelta(event, width, event.deltaMode === 2 ? viewportIntent.current.pageHours : viewportIntent.current.hours)
      if (!movement) return
      event.preventDefault()
      panBy(viewportIntent.current, movement)
      setObservation(null)
    }
    viewport.addEventListener('wheel', wheel, { passive: false })
    return () => viewport.removeEventListener('wheel', wheel)
  }, [mode, panBy])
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
  const inspectEvent = useCallback<InspectTimelineEvent>((trackKey, key, describe, target, immediate = false) => {
    if (previewRef.current?.interactive) return
    const open = () => {
      if (previewRef.current?.interactive || !target.isConnected || target.closest('[inert]') || document.visibilityState === 'hidden') return
      // Crossed markers never sort a dense group or format a work recap.
      const facts = describe()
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
  const { reader, window: reading, readers, observeWork, records: retained, messagesByReference,
    deleted, sourceCount, sourceIdentity, latestIncomplete, inputContext, inputName, inputReference, runId, origin } =
    useFocusTimelineReader({ active: mode !== 'collapsed' && documentVisible, collapsed: mode === 'collapsed', open: readerOpen,
      contexts, currentSessionId, entries, lanes, projectScope, catalogue: sharedCatalogue, preview })
  const { sources: readSources, readInputTracks, recordedMessageTracks, messagesByTrack, workByReference } = retained
  const { messages: inputMessages, scope: readingScope, serviceNotice: inputObservationNotice } = reader
  const access = inputContext?.access
  useLayoutEffect(() => {
    if (!preview?.message || !deleted.size) return
    const { executionHostId, agentSessionId } = preview.message
    const original = executionHostId ? { hostId: executionHostId, agentSessionId } : preview.origin?.presentationReference
    if (focusRecordDeleted(deleted, original, preview.origin?.runtimeId)) closePreview()
  }, [deleted, preview, closePreview])
  const pick = preview?.pick
  useEffect(() => {
    if (!pick || reader.contextId !== pick.key || !origin || origin.runtimeId !== pick.runtimeId ||
        inputReference?.agentSessionId !== pick.session) return
    const originals = focusMarkerOriginals(pick, inputMessages)
    if (originals) setPreview(current => current?.pick === pick
      ? { message: originals.selected, ...(originals.group.length > 1 && { records: originals.group }),
          origin, interactive: true, anchor: current.anchor, initialBounds: current.initialBounds } : current)
  }, [pick, reader.contextId, origin, inputReference, inputMessages])
  const observedFocusSession = useRef(currentSessionId)
  useEffect(() => {
    cancelPreviewIntent()
    const inspected = previewRef.current
    const context = contexts.find(item => item.id === currentSessionId && (inspected?.pick
      ? inspected.pick.key === focusContextIdentityKey(item.hostId, item.id)
      : !inspected?.origin || item.hostId === inspected.origin.presentationReference.hostId))
    const selected = context?.access ? context.access.session : currentSessionId ? sessionPresentationById(useAppStore.getState().sessions).get(currentSessionId) : undefined
    // An explicit return must retain the original body and any unavailable diagnosis.
    const returningToOriginal = inspected?.interactive && (inspected.pick
      ? !!context : inspected.origin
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
  }, [inputReference?.hostId, inputReference?.agentSessionId, runId, cancelPreviewIntent])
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
    if (mode === 'collapsed') { cancelPreviewIntent(); setPreview(null); setObservation(null); setWorkObservation(null); setReaderOpen(false) }
  }, [documentVisible, mode, cancelPreviewIntent])
  const drag = useRef<{ y: number; height: number; next: number } | null>(null)
  const [draftHeight, setDraftHeight] = useState<number | null>(null)
  const [traceRecipients, setTraceRecipients] = useState<ReadonlySet<string> | null>(null)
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
  const dateValue = useMemo(() => mode === 'collapsed' ? '' : dateDraft ?? time.dateInput(effectiveAnchor),
    [mode, dateDraft, time, effectiveAnchor])
  const range = useMemo(() => focusTimeWindow(effectiveAnchor, hours, compression), [effectiveAnchor, hours, compression])
  const multiDay = compression > 1 && time.calendarDate(range.start) !== time.calendarDate(range.end)
  const guideTime = useCallback((at: number) => multiDay ? `${time.shortDate(at)} ${time.clock(at)}` : time.clock(at), [multiDay, time])
  const selectVisits = useMemo(() => createFocusVisitWindow(orderedFocusVisits(entries, now)), [entries, now])
  const tracks = selectVisits(range)
  const inputMessageIndex = useMemo(createFocusMessageIndex, [])
  const selectInputs = useMemo(() => {
    let previous: typeof readInputTracks = []
    return (window: FocusTimeWindow, now: number) => {
      const observed = { start: window.start, end: Math.min(Date.now(), window.end) }
      const visible = readInputTracks.filter(source => (source.work && source.work.firstAt <= Math.min(now, window.end))
        || inputMessageIndex(source.messages).intersects(observed))
      if (visible.length !== previous.length || visible.some((row, i) => row !== previous[i])) previous = visible
      return previous
    }
  }, [readInputTracks, inputMessageIndex])
  const visibleInputTracks = useMemo(() => selectInputs(range, now), [selectInputs, range, now])
  const previewTargets = useRef({ readSources, contexts, selectContext, reader })
  previewTargets.current = { readSources, contexts, selectContext, reader }
  const inspectMessage = useCallback<InspectTimelineMessage>((track, message, target, interactive, immediate = false, records, describeNearby, summary) => {
    // Excerpts can request the original but are never handed to the
    // copyable original-record dialog. Select its actual recipient first.
    if (summary && track.current) {
      const context = track.current
      const pick = focusMarkerSelection(context, message, records)
      cancelPreviewIntent()
      previewFocusIntent.current = true
      setReaderOpen(true)
      setPreview({ message: undefined, interactive: true, anchor: target, initialBounds: target.getBoundingClientRect(), pick })
      previewTargets.current.reader.onContext(pick.key)
      previewTargets.current.selectContext(context.id, context)
      return
    }
    if (!interactive && previewRef.current?.interactive) return
    // Capture the marker's address before a delayed hover or recipient selection
    // can replace it. The preview must not retain a reader or its entire frame.
    const origin = focusPreviewOrigin(previewTargets.current.readSources, track, message)
    const open = () => {
      if ((!interactive && previewRef.current?.interactive) || !target.isConnected || target.closest('[inert]') || document.visibilityState === 'hidden') return
      const nearby = describeNearby?.()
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

  const calendar = useMemo(createFocusRulerCalendar, [])
  const ticks = useMemo(() => calendar(range, displayedRuler), [calendar, range, displayedRuler])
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
      const candidates = width === scaleWidth ? tickLabels : focusRulerLabels(ticks, range, width)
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
  }, [documentVisible, mode, tickLabels, time, range, ticks, scaleWidth])
  const reportTracks = useContext(FocusTrackDemand)
  const layer = useMemo(() => trackLayerRef(reportTracks), [reportTracks])
  const position = focusTimePosition(now, range)
  const projection = useMemo(() => ({ range, layer, position }), [range, layer, position])
  const previewRange = useMemo(() => preview?.records && focusMessageRange(preview.records), [preview?.records])
  const previewContext = preview?.message ? preview.origin && originalRecipient(contexts, preview.origin, preview.message) : inputContext
  const localPreview = preview?.origin !== undefined && preview.origin.runtimeId === undefined
  const previewSpeaker = preview?.message ? preview.message.speaker : undefined
  const senderId = previewSpeaker?.role === 'agent' ? previewSpeaker.id : undefined
  const sender = senderId && localPreview ? contexts.find(context => !context.access && context.id === senderId && context.kind === 'agent') : undefined
  const senderLane = sender ? lanesByContext.get(focusContextIdentityKey(sender.hostId, sender.id)) : undefined
  // One local subscription covers only the authors actually presented by this
  // window. A pinned record and the current menu can belong to different Runtimes.
  const localMessages = useMemo(() => {
    if (!preview || preview.event) return EMPTY_FOCUS_MESSAGES
    if (preview.records) return localPreview ? preview.records : EMPTY_FOCUS_MESSAGES
    const listed = readerOpen && !access ? inputMessages : EMPTY_FOCUS_MESSAGES
    return localPreview && preview.message ? [...listed, preview.message] : listed
  }, [preview, localPreview, readerOpen, access, inputMessages])
  const describeLocal = useFocusSpeakerResolver(localMessages, documentVisible)
  const selfLabel = useConversationSelfLabel()
  const describeRecorded = useMemo(() => focusSpeakerResolver(selfLabel), [selfLabel])
  const describePreviewSpeaker = localPreview ? describeLocal : describeRecorded
  const resetInspector = () => {
    setObservation(null); setWorkObservation(null); setDateDraft(null); setDateError(null); setDateChoice(null)
  }
  const fromMarker = !readerOpen || !!preview?.records
  const findOrigin = fromMarker ? preview?.origin : origin
  const question = preview?.interactive && preview.message?.author?.kind === 'human' && preview.origin &&
    preview.origin.scope === findOrigin?.scope && preview.origin.runtimeId === findOrigin.runtimeId ? preview.message : undefined
  const partition = question && findOrigin ? focusQuestionSource(readSources, workByReference, findOrigin) : undefined
  const findMessages = preview?.records ?? (readerOpen ? inputMessages : partition?.messages ?? EMPTY_FOCUS_MESSAGES)
  const sourceMessages = partition?.messages
  const work = partition?.work
  const trail = useMemo(() => question && sourceMessages && focusQuestionTrail(question, sourceMessages, work, Date.now(), preview?.records),
    [question, sourceMessages, work, preview?.records, now])
  const chooseRecord = useCallback((message: ConversationRecord) => setPreview(current => current?.records ? { ...current, message }
    : current ? { message, origin: findOrigin, interactive: true, anchor: current.anchor, initialBounds: current.initialBounds } : current), [findOrigin])
  const find = useFocusTimelineFind({
    anchor: preview?.anchor, origin: findOrigin, trail,
    source: fromMarker ? undefined : sourceIdentity, messages: findMessages,
    viewport: viewportRef, now, read: chooseRecord, endSearch,
    locateMatch: (at, now) => { layer.setSearching(true); resetInspector(); locateMatch(at, now) }
  })
  const searching = !!find.match && documentVisible
  useLayoutEffect(() => { layer.setSearching(searching) }, [layer, searching])
  const matchAt = find.match?.current?.recordedAt
  const inspectWindow = (next: number | null) => { setAnchor(next); resetInspector() }
  const zoomToWork = (start: number, through: number) => {
    resetInspector()
    zoomTo(start, through)
  }
  const intervalShortcut = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!intervalZoomKey(event)) return
    const clip = event.target
    if (!(clip instanceof HTMLButtonElement) || !clip.matches('.recent-focus__working[data-working-entered-at]')) return
    event.preventDefault()
    event.stopPropagation()
    zoomToWork(Number(clip.dataset.workingEnteredAt), clip.dataset.workEnd ? Number(clip.dataset.workingThrough) : now)
  }
  const inspectDate = (value: string) => {
    setDateDraft(value); setDateChoice(null)
    const candidates = focusDateCandidates(value, time.zone)
    if (candidates.length === 1) inspectWindow(candidates[0]!.instant)
    else if (candidates.length > 1) { setDateError(null); setDateChoice({ value, candidates }) }
    else setDateError(`This clock time does not exist in ${time.zone}. The current window is unchanged.`)
  }
  const zoomIndex = FOCUS_WINDOW_HOURS.findIndex(size => size === hours)
  const openInputRecords = (target: HTMLElement) => {
    if (find.match) { find.exit(); return }
    previewFocusIntent.current = true
    cancelPreviewIntent()
    setReaderOpen(true); setPreview({ message: undefined, interactive: true, anchor: target })
  }
  return <section ref={timelineRef} style={{ height: mode === 'collapsed' ? 28 : Math.min(maximum, height + (traceRecipients ? 36 : 0) + (find.match ? 36 : 0)), '--focus-name-width': `${nameWidth}px`, '--focus-track-height': `${TRACK_HEIGHT}px` } as CSSProperties} className="recent-focus" aria-label="Recent Focus" data-focus-project-scope={JSON.stringify(projectScope?.projects.map(project => project.id) ?? [])} data-mode={mode} data-compression={compression} data-ruler-mode={ruler.mode} data-time-zone={time.zone} data-read-source-count={reading.sourceCount} data-mounted-reader-count={reading.readerCount} data-native-record-count={reading.nativeCount} data-captured-record-count={reading.capturedCount} data-work-record-count={reading.workCount} data-read-bytes={reading.bytes} data-reading-trimmed={reading.trimmed || undefined} data-window-start={range.start} data-window-end={range.end}>
    {readers}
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
        {mode !== 'collapsed' ? <><FocusTimelineLegend active={documentVisible} reading={reading} sources={sourceCount} serviceNotice={inputObservationNotice} latestIncomplete={latestIncomplete} onRead={openInputRecords} /><IconButton data-focus-window-control type="button" aria-label="Locate current Context track" title="Scroll to the current Context without changing the time window" disabled={!currentContext || !currentTrackPresent} onClick={locateCurrentTrack}><ThemeActionLocateIcon size={12} /></IconButton><IconButton type="button" aria-label="View conversation records" aria-expanded={readerOpen && !find.match} title={`Conversation records${inputName ? ` · ${inputName}` : ''}, including speech without a recorded time${inputObservationNotice ? ` · ${inputObservationNotice}` : ''}`} onClick={event => openInputRecords(event.currentTarget)}><ThemeObjectConversationIcon size={12} /></IconButton><TextInput data-focus-window-control type="datetime-local" className="recent-focus__date" aria-label="Focus history date and time" aria-invalid={dateError !== null} title={`Clock time in ${time.zone}`} value={dateValue} onChange={event => inspectDate(event.target.value)} />
        <button data-focus-window-control type="button" className="icon-button" aria-label="Previous focus window" onClick={() => inspectWindow((anchor ?? now) - pageHours * HOUR_MS)}><ThemeNavigationPreviousIcon size={12} /></button>
        <IconButton data-focus-window-control type="button" aria-label="Zoom out Focus timeline" title="Zoom out · wider time window" disabled={zoomIndex === FOCUS_WINDOW_HOURS.length - 1} onClick={() => setHours(FOCUS_WINDOW_HOURS[zoomIndex + 1]!)}><ThemeActionZoomOutIcon size={12} /></IconButton>
        <select data-focus-window-control aria-label="Focus window size" value={hours} onChange={event => setHours(Number(event.target.value))}>{FOCUS_WINDOW_HOURS.map(size => <option key={size} value={size}>{focusWindowLabel(size * (3 * compression + 1) / 4)}</option>)}</select>
        <IconButton data-focus-window-control type="button" aria-label="Zoom in Focus timeline" title="Zoom in · narrower time window" disabled={zoomIndex === 0} onClick={() => setHours(FOCUS_WINDOW_HOURS[zoomIndex - 1]!)}><ThemeActionZoomInIcon size={12} /></IconButton>
        <button data-focus-window-control type="button" className="icon-button" aria-label="Next focus window" onClick={() => inspectWindow((anchor ?? now) + pageHours * HOUR_MS)}><ThemeNavigationNextIcon size={12} /></button>
        {canGoBack && <IconButton data-focus-window-control type="button" aria-label="Return to previous timeline view"
          title="Return to previous timeline view" onClick={() => { resetInspector(); goBack() }}><ThemeNavigationBackIcon size={13} /></IconButton>}
        <button data-focus-window-control type="button" className="recent-focus__now" aria-label="Return to current focus window" aria-pressed={anchor === null} onClick={() => { setNow(Date.now()); inspectWindow(null) }}>Now</button></> : null}
        {mode !== 'collapsed' && <MemoKeyframeSettings />}
        {mode !== 'collapsed' ? <FocusTimelineRulerSettings active={documentVisible} preferences={ruler} onChange={saveRuler} dateChoice={dateChoice} onSelectDate={inspectWindow} onCancelDate={() => setDateChoice(null)} /> : null}
        <button type="button" className="icon-button" aria-label={mode === 'expanded' ? 'Compact focus history' : 'Expand focus history'} onClick={() => { saveHeight(mode === 'expanded' ? 151 : Math.min(maximum, 304)); setMode(mode === 'expanded' ? 'compact' : 'expanded') }}><ThemeNavigationUpIcon size={12} /></button>
        <button type="button" className="icon-button" aria-label={mode === 'collapsed' ? 'Show focus history' : 'Collapse focus history'} aria-expanded={mode !== 'collapsed'} onClick={() => { cancelPreviewIntent(); setPreview(null); setMode(mode === 'collapsed' ? 'compact' : 'collapsed') }}><ThemeNavigationDownIcon size={12} /></button>
      </span>
    </header>
    {dateError ? <p className="recent-focus__date-error" role="status">{dateError}</p> : null}
    {mode !== 'collapsed' ? <div ref={viewportRef} className="recent-focus__viewport" onKeyDown={intervalShortcut}>
      <div className="recent-focus__canvas">
        {position >= 0 && position < 100 && <div aria-hidden="true" className="recent-focus__future">
          <span style={{ left: `${position}%` }} />
        </div>}
        {matchAt !== undefined && matchAt >= range.start && matchAt <= range.end &&
          <div className="focus-find__guide" aria-hidden="true"><span data-match-at={matchAt} style={{ left: `${focusTimePosition(matchAt, range)}%` }} /></div>}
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
          <FocusTimelineMailProvider now={now}>
          <FocusTimelineMatchContext.Provider value={find.match}>
          {documentVisible && <FocusTimelineConnections range={range} formatEventTime={formatEventTime} onFrame={zoomToWork} onRecipients={setTraceRecipients} />}
          <TraceRecipients.Provider value={traceRecipients}><TrackWindow.Provider value={projection}>
            {projects.map(project => <FocusTimeProject key={project.key} creation={creation} project={project} registered={registeredProjects.has(project.key)} currentContext={currentContext} onCurrentPresence={onCurrentPresence} onEvent={inspectEvent} onEventChanged={eventChanged} messagesByTrack={messagesByTrack} messagesByReference={messagesByReference} recordedMessageTracks={recordedMessageTracks} workByReference={workByReference} observeWork={observeWork} observing={documentVisible} now={now} scaleWidth={scaleWidth} lanesByContext={lanesByContext} time={time} onSelect={selectContext} onPreview={inspectMessage} onDismiss={dismissMessage} onInspect={inspectObservation} onInspectWork={inspectWorkObservation} />)}
          </TrackWindow.Provider></TraceRecipients.Provider>
          </FocusTimelineMatchContext.Provider>
          </FocusTimelineMailProvider>
          <p className="recent-focus__empty">{projectScope?.projects.length ? 'No visible records for this project scope in this window.' : 'No visible records in this window.'} Use meaning and coverage to see what has been read.</p>
        </div>
      </div>
    </div> : null}
    {find.found && find.match && <FocusTimelineFind found={find.found} match={find.match} show={find.show} exit={find.exit}
      visible={documentVisible} time={time} viewport={viewportRef}
      describe={preview?.records ? describePreviewSpeaker : access ? describeRecorded : describeLocal} />}
    {documentVisible && workObservation ? <FocusWorkingObservation {...workObservation} time={time}
      onZoom={() => zoomToWork(workObservation.segment.startAt, workObservation.segment.endAt ?? workObservation.segment.startAt)}
      onClose={() => setWorkObservation(null)} /> : null}
    {documentVisible && observation ? <FocusHistoryObservation segment={observation.segment} anchor={observation.anchor} time={time} onClose={() => setObservation(null)} /> : null}
    {documentVisible && preview?.event ? <FocusTimelineEventPreview key={JSON.stringify([preview.eventTrack, preview.eventKey])} facts={preview.event} anchor={preview.anchor} onClose={closePreview}
      onMouseEnter={cancelPreviewIntent} onMouseLeave={() => { if (preview.eventKey) dismissMessage(preview.eventKey) }} /> : (documentVisible || preview?.interactive) && preview ? <FocusMessagePreview follow={trail && { trail, begin: find.begin }} nearby={preview.nearby} headerRef={headerRef} initialBounds={preview.initialBounds} active={documentVisible && !find.match} autoFocus={previewFocusIntent.current} describeSpeaker={describePreviewSpeaker} timeFormatters={time} message={preview.message} originalSource={!localPreview} recipient={previewContext} recipientName={preview.message ? previewContext?.name : inputName} workspaceRoot={previewContext?.workspacePath} sender={sender} lane={senderLane} hierarchy={hierarchy} interactive={preview.interactive} anchor={preview.anchor} onSelect={onSelect} onReveal={localPreview ? onReveal : previewContext?.access?.reveal} onClose={closePreview} onMouseEnter={cancelPreviewIntent} onMouseLeave={() => { if (preview.message) dismissMessage(preview.message.id) }}
      {...(preview.records ? { reader: {
        scope: preview.origin?.scope, selectionOnly: true, messages: preview.records, loading: false,
        coverage: `${preview.records.length} records ${time.detailed(previewRange!.startAt) === time.detailed(previewRange!.endAt) ? `at ${time.detailed(previewRange!.startAt)}` : `from ${time.detailed(previewRange!.startAt)} through ${time.detailed(previewRange!.endAt)}`} · Source order`, error: null,
        onMessage: chooseRecord, onLocate: { now, begin: find.begin }
      } } : readerOpen ? { reader: {
        ...reader, onContext: (key: string) => {
          if (pick) setPreview(current => current?.pick ? { message: undefined, interactive: true, anchor: current.anchor, initialBounds: current.initialBounds } : current)
          reader.onContext(key)
        }, coverage: pick && reader.contextId === pick.key && !reader.loading ? 'Original not found in this window. ' + reader.coverage : reader.coverage,
        describeSpeaker: access ? describeRecorded : describeLocal,
        selectedId: preview.origin?.scope === readingScope ? preview.message?.id : undefined,
        onMessage: chooseRecord, onLocate: { now, begin: find.begin }
      } } : {})} /> : null}
  </section>
})
