import type { ReadingAnchor } from './conversation-reading-anchor.js'
import { parseAgentMuxMessagePrefix, type AgentMuxMessagePrefix, type AmuxTriggerKind } from '@agentmux/core/agent-message-render'
import type { AgentConversationRecord, AgentTimelineItem } from '@agentmux/core'
import type { ConversationProjectionInput, ConversationSourceRecord } from '@agentmux/core/conversation'
import { conversationA2ANotificationId, projectConversationReading as projectCoreReading, projectConversationWindow as projectCoreWindow, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import { speakerOfUserMessage, type ConversationSpeaker } from './conversation-speaker.js'
import { conversationInvocationReadingKey, conversationSourcePresenter, type ConversationSources } from './conversation-sources.js'
import { describeConversationInputSource } from './conversation-input-source.js'

export type ConversationRecordSource = AgentConversationRecord['source']
export type ConversationRecord = AgentConversationRecord & { speaker?: ConversationSpeaker; referenceEvidence?: Extract<AgentMuxMessagePrefix, { kind: 'references' }>; presentationKey?: string; invocationKey?: string; sources?: ConversationSources; coverage?: import('@agentmux/core/conversation').ConversationTimeline['coverage'] }

export const conversationTriggerAppearance = {
  heartbeat: { title: 'Mote 心跳', icon: 'object.schedule' },
  calendar: { title: '日历安排', icon: 'object.schedule' },
  automation: { title: '自动化', icon: 'object.automation' },
  continuation: { title: '恢复后继续', icon: 'action.resume' }
} as const

/** A recorded trigger supplies the event face without replacing a known conversational author. */
export function conversationAutomaticTrigger(trigger: AmuxTriggerKind | undefined, speaker?: ConversationSpeaker): AmuxTriggerKind | undefined {
  return !speaker || speaker.role === 'unknown' || speaker.role === 'system' ? trigger : undefined
}

// This classifies an already-loaded reading surface. A reference never associates
// two records, proves a notification, grants a mail read, or identifies an author.
function nativeReferenceEvidence(record: AgentConversationRecord) {
  if (record.original.kind !== 'native' || record.author?.kind !== 'unknown' || record.role !== 'message' ||
    record.original.item.kind !== 'user-message' || record.original.item.conversation?.adoptedInput || record.original.item.conversation?.inputContentDifference ||
    record.records?.some(source => source.original.kind === 'captured') || record.original.item.collaboration ||
    record.original.item.questionRequest || record.original.item.questionAnswers?.length || record.original.item.contentParts.length !== 1 ||
    record.contentParts.length !== 1) return
  const part = record.original.item.contentParts[0], body = record.contentParts[0]
  if (part?.kind !== 'text' || body?.kind !== 'text' || part.readingRange || body.readingRange || part.contentRole || body.contentRole ||
    part.text !== body.text) return
  const prefix = parseAgentMuxMessagePrefix(part.text)
  return prefix?.kind === 'references' && !prefix.declaredContexts?.length ? prefix : undefined
}

// The body and any accepted native originals must agree on the receipt owner.
// A channel declaration in native text never qualifies as a recorded speaker.
export function capturedBodyOwnsReceipt(item: AgentTimelineItem, speaker: ConversationSpeaker | undefined): boolean {
  return item.inputRef?.kind === 'prompt' && speaker?.role === 'human' ||
    item.inputRef?.kind === 'message' && speaker?.role === 'external'
}

/** The Core captured producer records both ends and the logical message key.
 * A native reading can inherit these facts only from its accepted event.
 */
export function capturedDirectMessage(item: AgentTimelineItem, recipient: string) {
  const key = item.inputRef
  if (item.kind === 'user_message' && item.source === 'user' && item.publicContent === 'confirmed' &&
    item.authorAgentSessionId && key?.kind === 'message' && key.agentSessionId === recipient && item.agentSessionId === recipient) {
    return { messageId: key.messageId, senderSessionId: item.authorAgentSessionId, recipientRunId: key.expectedRun.runId }
  }
}

export function conversationMessageEvidence(record: ConversationRecord) {
  const directMessage = record.original.kind === 'captured' ? capturedDirectMessage(record.original.item, record.agentSessionId) : nativeDirectMessage(record)
  return { directMessage, referenceEvidence: record.referenceEvidence }
}

function nativeDirectMessage(record: ConversationRecord) {
  if (record.original.kind !== 'native' || record.original.item.kind !== 'user-message' || record.event?.author.kind !== 'agent') return
  const sender = record.event.author.agentSessionId
  for (const source of record.records ?? []) {
    if (source.original.kind !== 'captured') continue
    const direct = capturedDirectMessage(source.original.item, record.agentSessionId)
    if (direct?.senderSessionId === sender) return direct
  }
}

/** A notification's saved contributor keeps the same physical identity as its native read opens. */
export function capturedNoticeContribution(notificationId: string | undefined, records: readonly ConversationSourceRecord[] | undefined) {
  return notificationId ? records?.find(owner => owner.original.kind === 'captured' && conversationA2ANotificationId(owner) === notificationId) : undefined
}

/** Reading the accepted outcome never interprets recorded prose or current Session state. */
export function conversationRecordTurnOutcome(record: ConversationRecord) {
  return record.original.kind === 'deferred' ? record.original.item.item.turnOutcome : record.original.item.turnOutcome
}

/** The Core owns source-qualified records; this adapter only supplies client speaker presentation. */
export function projectConversationReading(input: ConversationProjectionInput) {
  const reading = projectCoreReading({ ...input, executionHostId: undefined, ...(input.executionHostId ? { routeHostId: input.executionHostId } : {}) })
  return describeReading(reading)
}

type WindowProjection = { reading: ReturnType<typeof projectCoreWindow>; presentation?: ReturnType<typeof describeConversationWindow> }
// Admission and rendering borrow the same projection for this exact assembled frame.
const windowProjections = new WeakMap<ConversationWindowSnapshot, WindowProjection>()

function windowProjection(snapshot: ConversationWindowSnapshot): WindowProjection {
  let original = windowProjections.get(snapshot)
  if (!original) {
    original = { reading: projectCoreWindow(snapshot) }
    windowProjections.set(snapshot, original)
  }
  return original
}

export function projectConversationWindowReading(snapshot: ConversationWindowSnapshot) {
  return windowProjection(snapshot).reading
}

export function projectConversationWindow(snapshot: ConversationWindowSnapshot) {
  const original = windowProjection(snapshot)
  return original.presentation ??= describeConversationWindow(original.reading)
}

export function capturedSegmentKey(recordId: string): string {
  return JSON.stringify(['item', recordId])
}

// Layout selects a position. Only the committed Core frame supplies a portable reference.
export function conversationOriginalAt(snapshot: ConversationWindowSnapshot, anchor: ReadingAnchor) {
  if (anchor.kind === 'record' || anchor.kind === 'segment') {
    for (const unit of snapshot.units) for (const { reference } of unit.records) {
      const source = reference?.source
      if (anchor.kind === 'record' ? source?.kind === 'native' && source.recordId === anchor.id
        : source?.kind === 'captured' && capturedSegmentKey(source.recordId) === anchor.id) return reference
    }
    return
  }
  const id = anchor.kind === 'group' ? anchor.member : anchor.id
  if (!id) return
  const row = projectConversationWindow(snapshot).records.find(record => record.id === id || record.presentationKey === id)
  if (!row) return
  return (row.deferred?.records ?? row.records)?.find(({ reference }) =>
    reference?.source.kind === row.source.kind && reference.source.recordId === row.source.recordId)?.reference
}

/** Add client presentation to the exact Core reading already accepted by its owner. */
export function describeConversationWindow(reading: ReturnType<typeof projectCoreWindow>) {
  return { ...reading, ...describeReading(reading) }
}

function describeReading(reading: ReturnType<typeof projectCoreReading>) {
  const presentSources = conversationSourcePresenter(reading.timeline)
  const describe = (record: AgentConversationRecord): ConversationRecord => {
    const invocationKey = conversationInvocationReadingKey(record)
    const referenceEvidence = nativeReferenceEvidence(record)
    const collaboration = record.original.kind === 'native' && record.original.item.collaboration?.kind === 'message'
      ? record.original.item.collaboration : undefined
    const noticeId = record.role === 'notice' ? conversationA2ANotificationId(record) : undefined
    // A native admission may change the event anchor while the same captured
    // body remains on screen. Preserve its selection, focus and receipt state.
    const bodyOwner = record.role === 'message' && record.author?.kind === 'external' && record.original.kind === 'captured'
      ? record.records?.find(source => source.original.item === record.original.item)
      : capturedNoticeContribution(noticeId, record.records)
    const sources = record.original.kind === 'deferred' ? undefined : presentSources(record)
    // The native anchor can borrow the public name of its sole accepted human submission.
    const submission = sources?.submissions?.length === 1 ? sources.submissions[0]!.original : undefined
    const authorProfile = record.input?.authorProfile ?? (submission?.kind === 'captured' && submission.item.authorHuman ? submission.item.authorProfile : undefined)
    const speaker = collaboration ? { role: 'unknown' as const,
      id: JSON.stringify(['native-collaboration', collaboration.source.providerId, collaboration.source.nativeSessionId, collaboration.sender ?? null]), nativeCollaboration: collaboration }
      : record.author?.kind === 'system' ? { role: 'system' as const, id: record.author.providerId ?? 'agentmux' }
      : record.author ? speakerOfUserMessage({ author: record.author, ...(authorProfile ? { authorProfile } : {}) }) : undefined
    return { ...record, ...(referenceEvidence ? { referenceEvidence } : {}), ...(bodyOwner ? { presentationKey: bodyOwner.id } : {}), ...(invocationKey ? { invocationKey } : {}), ...(sources ? { sources } : {}), coverage: reading.timeline.coverage, ...(speaker ? { speaker } : {}) }
  }
  return { timeline: reading.timeline, records: reading.records.map(describe), originalRecords: reading.originalRecords.map(describe), inputs: reading.inputs }
}

export function projectConversationRecords(input: ConversationProjectionInput): ConversationRecord[] {
  return projectConversationReading(input).records
}

export function describeConversationRecordSource(record: ConversationRecord): { caption: string; title: string } {
  const inputOrigin = record.input ? describeConversationInputSource(record.input.source) : undefined
  if (record.source.kind === 'native') {
    const origin = inputOrigin ?? describeConversationInputSource(record.source)
    return { caption: origin.caption,
      title: `Native record ${record.source.recordId}\nProvider: ${record.source.providerId}\nNative session: ${record.source.nativeSessionId}\n${origin.title}` }
  }
  const item = record.original.kind === 'captured' ? record.original.item : undefined
  const recordTitle = `Captured record ${record.rawId}\nSession: ${record.agentSessionId}${item ? `\nSource: ${item.source}${item.sourceChannel ? `\nChannel: ${item.sourceChannel}` : ''}` : ''}`
  return inputOrigin ? { caption: inputOrigin.caption, title: `${recordTitle}\n${inputOrigin.title}` }
    : { caption: 'Captured record', title: recordTitle }
}
