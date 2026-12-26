import type { AgentInputJournalCut } from './agent-input-conversation.js'
import type { AgentPromptInputKey } from './agent-prompt-condition.js'
import type { CapturedConversationProcessHeader } from './conversation-process-detail.js'
import type { AgentCapturedTimelinePage, AgentCapturedTimelineRecord, AgentCapturedTimelineStream } from './types.js'

export type CapturedInputProjection = {
  cut: AgentInputJournalCut | null
  pending: { recordId: string; key: AgentPromptInputKey }[]
  next: string | null
}

/** The lower bound consumed from each original stream, newest first. */
export type CapturedOrderPosition = readonly (readonly [lane: string, position: number, firstSequence: number])[]

export type CapturedProcessVersion = {
  recordId: string
  firstSequence: number
  sequence: number
  revision: string
  processHeader: CapturedConversationProcessHeader
  summaryRevision: string
}
type UnreadProcessVersion = Pick<CapturedProcessVersion, 'recordId' | 'firstSequence' | 'sequence' | 'revision'> & { bodyBytes: number }
export type ConversationVersion = AgentCapturedTimelineRecord | CapturedProcessVersion | UnreadProcessVersion

/** A non-input slot counts against the same scan limit but is neither an original nor a missing body. */
export type CapturedNonInput = Pick<AgentCapturedTimelineRecord, 'firstSequence' | 'revision' | 'sequence'> & { item: undefined }
export type CapturedUserPage = Omit<AgentCapturedTimelinePage, 'records'> & {
  records: Array<AgentCapturedTimelineRecord | CapturedNonInput>
}

// Only the original ordered read supplies these times, including for a retired body.
export const capturedOrderTimes = Symbol('capturedOrderTimes')
export const capturedOrderWork = Symbol('capturedOrderWork')
export type CapturedConversationPage = Omit<AgentCapturedTimelinePage, 'records'> & {
  [capturedOrderTimes]?: ReadonlyMap<number, number | null>
  [capturedOrderWork]?: 'pending' | 'cleanup'
  records: ConversationVersion[]
}

export const readCapturedProcessHistory = Symbol('readCapturedProcessHistory')
export const readCapturedUserMessages = Symbol('readCapturedUserMessages')
/** Read a single retained head without initializing, importing or updating history. */
export const readRetiredCapturedRecord = Symbol('readRetiredCapturedRecord')
/** An internal exact record read at a previously accepted, committed cut. */
export const readCommittedCapturedRecord = Symbol('readCommittedCapturedRecord');
/** The SQLite Store can confirm the opening cut even when a later row cannot decode. */
export const readCapturedHistoryOpening = Symbol('readCapturedHistoryOpening');
export const readConversationDuringCapturedWrite = Symbol('readConversationDuringCapturedWrite');
/** Read-only history and identity checks omit recovery operation and executor dictionaries. */
export const readSessionObservationMetadata = Symbol('readSessionObservationMetadata')
export type CapturedHistoryOpening = { page: CapturedConversationPage } | { stream: AgentCapturedTimelineStream; error: unknown; ordered?: true };
