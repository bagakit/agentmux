import { focusMessageContext, sameFocusTrack, type FocusMessageLine } from '../lib/focus-message-context'
import { TimelineFilmStrip } from './TimelineFilm'
import { COLLECTED_REPLY_TITLE } from '@agentmux/client-ui/conversation-sources'
import { EMPTY_FOCUS_MESSAGES } from '../lib/focus-timeline-records'
import { TIMELINE_MARKER_SIZE } from '../lib/timeline-marker-layout'
import { conversationItemRef } from '@agentmux/core/conversation'
import { focusMessageVoice, focusMarkerLabelSpace, focusMessageMarkers } from '../lib/focus-message-markers'
import { memo, useContext, useMemo } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { conversationMessageEvidence, type ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { useShallow } from 'zustand/react/shallow'
import { focusPeerExcerpt, focusMessageCues, focusClipStory, type FocusClipCue } from '../lib/focus-work-clips'
import { FocusSpeakerAvatar } from './FocusSpeakerAvatar'
import type { FocusDescribeSpeaker } from '../lib/conversation-sender-details'
import type { FocusTimelineTrack } from '../lib/focus-history-timeline'
import { FocusTimelineMatchContext } from './FocusTimelineFind'
import type { FocusEventPreview } from './FocusTimelineEventPreview'
import { FocusExcerpt } from './FocusExcerpt'
import { focusClipDetails } from '../lib/focus-timeline-event-facts'
import type { FocusTimeFormatters } from '../lib/focus-timeline-ruler'
import { useFocusSpeakerResolver } from './FocusTimelineSpeaker'

const voiceIcon = {
  user: semanticIconComponent('object.user'),
  agent: semanticIconComponent('object.agent'),
  a2a: semanticIconComponent('object.agent-messaging')
}
const ThemeStatusUnknownIcon = semanticIconComponent('status.unknown')
const ThemeObjectHistoryIcon = semanticIconComponent('object.history')
const ThemeObjectConversationIcon = semanticIconComponent('object.conversation')
const ThemeFileImageIcon = semanticIconComponent('file.image')

export type InspectTimelineEvent = (trackKey: string, key: string, describe: () => FocusEventPreview, target: HTMLElement, immediate?: boolean) => void
export type InspectTimelineMessage = (track: FocusTimelineTrack, message: ConversationRecord, target: HTMLElement, interactive: boolean,
  immediate?: boolean, records?: readonly ConversationRecord[], describeNearby?: () => readonly FocusMessageLine[], summary?: boolean) => void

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

function markerLabel(message: ConversationRecord, name: string, clock: string, describe: FocusDescribeSpeaker) {
  const speaker = message.speaker!
  return speaker.nativeCollaboration ? `Native collaboration in ${name} at ${clock}, from ${describe(speaker).name}`
    : speaker.role === 'external' ? `External message in ${name} at ${clock}, from ${describe(speaker).name}, channel ${speaker.external?.actor.application.domain ?? 'not recorded'}, conversation ${speaker.external?.externalConversationId ?? 'not recorded'}`
    : message.role === 'interaction' ? `Recorded interaction in ${name} at ${clock}`
    : message.role === 'observation' ? `${COLLECTED_REPLY_TITLE} · ${name} at ${clock}, author ${speaker.role === 'unknown' ? 'not recorded' : speaker.id}`
    : speaker.role === 'system' ? `System message in ${name} at ${clock}, from ${speaker.id}`
    : speaker.role === 'agent' ? `${markerInput(message) ? 'Agent input' : 'Agent reply'} in ${name} at ${clock}, sender ${speaker.id}`
    : speaker.role === 'human' ? `Your message in ${name} at ${clock}`
    : `Prompt in ${name} at ${clock}, sender not recorded`
}

type Cues = ReturnType<typeof focusMessageCues> | undefined

// A marker's identity and reading text depend on its ordered members, never
// on its x position. Retain only one projection. Overlapping groups from
// successive windows must not accumulate against a still-live reader page.
function createMarkerReader(name: string, time: FocusTimeFormatters, describe: FocusDescribeSpeaker, messagesById: Cues) {
  function prepareMarker(records: readonly ConversationRecord[], startAt: number, endAt: number) {
    const message = records[0]!, multiple = records.length > 1
    let inputs = 0, replies = 0, observations = 0, systems = 0, interactions = 0
    for (const item of records) {
      switch (item.role) {
        case 'message':
          if (markerInput(item) || item.author?.kind !== 'agent') inputs++
          else replies++
          break
        case 'observation': observations++; break
        case 'interaction': interactions++; break
        case 'notice': systems++; break
      }
    }
    const mixed = [inputs, replies, observations, systems, interactions].filter(Boolean).length > 1
    const recordKind = mixed ? 'mixed' : observations ? 'observation' : interactions ? 'interaction' : message.kind
    const counts = () => messageCounts(inputs, replies, observations, interactions, systems)
    const recordedRange = startAt === endAt ? `at ${time.detailed(startAt)}` : `from ${time.detailed(startAt)} through ${time.detailed(endAt)}`
    const action = observations ? 'Observation'
      : systems ? 'Notice' : interactions ? 'Interaction' : replies ? 'Reply'
      : markerInput(message) ? 'Input' : message.speaker!.role === 'human' ? 'You' : message.speaker!.role === 'external' ? 'External' : 'Message'
    const voice = focusMessageVoice(message)
    const direct = !multiple ? conversationMessageEvidence(message).directMessage : undefined
    const groupVoice = multiple && records.some(record => focusMessageVoice(record) !== voice) ? 'mixed' : voice
    const entry = messagesById?.get(message.id)
    const image = messagesById?.size ? records.find(record => messagesById.get(record.id)?.image) : undefined
    const shot = image && messagesById?.get(image.id)

    const aria = multiple
      ? `${records.length} conversation records in ${name} ${recordedRange}, including ${counts()}. Open recorded messages.`
      : markerLabel(message, name, time.clock(startAt), describe)
    return {
      records, voice, groupVoice, action, direct, entry, shot, recordKind, recordedRange, aria,
      ids: JSON.stringify(records.map(record => record.id)),
      rawIds: JSON.stringify(records.map(record => record.rawId)),
      refs: JSON.stringify(records.map(conversationItemRef))
    } as const
  }
  let previous = new Map<ConversationRecord, ReturnType<typeof prepareMarker>>()
  return (groups: ReturnType<typeof focusMessageMarkers>) => {
    const next = new Map<ConversationRecord, ReturnType<typeof prepareMarker>>()
    for (const { records, startAt, endAt } of groups) {
      const key = records[0]!, prior = previous.get(key)
      if (prior && sameMembers(prior.records, records)) next.set(key, prior)
      else next.set(key, prepareMarker(records, startAt, endAt))
    }
    previous = next
    return next
  }
}

function sameMembers(a: readonly ConversationRecord[], b: readonly ConversationRecord[]) {
  return a.length === b.length && a.every((record, i) => record === b[i])
}

export const FocusTrackMessages = memo(function FocusTrackMessages({ row, name, originalSource, messages, messageGroups, needsCues, messagesById, coverEdges, skipped }: {
  skipped: boolean
  row: {
    track: FocusTimelineTrack; scaleWidth: number; observing: boolean; time: FocusTimeFormatters
    nativeMessages?: readonly ConversationRecord[] | undefined
    onPreview: InspectTimelineMessage; onEvent: InspectTimelineEvent
    onDismiss(id: string, exit?: React.MouseEvent<HTMLElement>): void
  }
  name: string; originalSource: boolean; messages: readonly ConversationRecord[]
  messageGroups: ReturnType<typeof focusMessageMarkers>; needsCues: boolean
  messagesById: Cues; coverEdges: ReadonlyMap<string, number> | undefined
}) {
  const { track, time, scaleWidth, observing, onPreview, onDismiss, onEvent } = row
  const { clock } = time
  const { identity } = track
  const summary = !row.nativeMessages
  const search = useContext(FocusTimelineMatchContext)
  const stableMessages = useShallow((items: readonly ConversationRecord[]) => items)
  const describeMessageSpeaker = useFocusSpeakerResolver(stableMessages(originalSource || skipped ? EMPTY_FOCUS_MESSAGES : messages), observing && !skipped, !originalSource)
  const projectGroups = useMemo(() => createMarkerReader(name, time, describeMessageSpeaker, messagesById),
    [name, time, describeMessageSpeaker, messagesById])
  const views = useMemo(() => projectGroups(skipped ? [] : messageGroups), [skipped, messageGroups, projectGroups])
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
    const view = views.get(message)!
    const { recordedRange, recordKind, action, voice, groupVoice, direct, entry, shot } = view
    const speaker = message.speaker!
    const Voice = voice && voiceIcon[voice]
    const anchorOffset = (anchorFraction - fraction) * scaleWidth
    // Share the empty space between markers. Labels never expand the
    // hit area or feed back into grouping and timestamp placement.
    const label = needsCues || multiple ? null : focusMarkerLabelSpace(messageGroups, index, scaleWidth)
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
      data-message-id={message.id} data-message-ids={view.ids} data-message-raw-ids={view.rawIds} data-conversation-item-refs={view.refs} data-record-count={records.length} data-message-raw-id={message.rawId} data-message-source={message.source.kind} data-timeline-at={startAt} data-message-at={startAt} data-message-through={endAt} data-message-author={multiple ? undefined : speaker.role} data-record-kind={recordKind} data-input-message-id={message.input?.id}
      data-layer={index < 12 || undefined}
      style={summary && scaleWidth > 0 ? { left: 0, transform: `translateX(${fraction * scaleWidth - TIMELINE_MARKER_SIZE / 2}px)` }
        : { left: `${fraction * 100}%` }} data-anchor-fraction={anchorFraction} data-display-fraction={fraction} aria-label={view.aria}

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
    return sameMembers(records, next)
  })
})
