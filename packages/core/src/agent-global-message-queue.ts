import { MessageFieldWindow } from './agent-message-field-reader.js'
import type { AgentMuxMessageFieldRead, AgentMuxMessageFieldPage } from './agent-message-query.js'
import { validateMessageFieldRead } from './agent-message-field.js'
import { inputKeys } from './agent-input-engine.js'
import { canAppend, DeliveryJournal, type PersistenceAdapter } from '@agentmux/message-engine'
import { parseSignedMessage, parseMessageProvenance, parseSignedDispatchEvent, assertSignedDispatchLineage, parseRecipientInboxReceipt,
  type AgentMuxRecipientInboxReceipt, type AgentMuxSignedDispatchEvent, type AgentMuxMessageProvenance, type AgentMuxMessageTransport } from './agent-message-federation.js'
import { verifyAgentMessageInboxReceipt } from './agent-creation-authority.js'
import { assertAgentInputClaimLease, type AgentInputClaimLease } from './agent-input-claim-lease.js'
import { parseAgentInputHandoff, type AgentInputCarrier, type AgentInputHandoff } from './agent-input-handoff.js'
import { parseMoteDialogueInputRoute, moteDialogueInputScope, type MoteDialogueInputRoute } from './mote/dialogue-contract.js'
import type { MoteDialogueIdentity } from './mote/dialogue.js'
import { parseAgentInputChangesRead, parseAgentInputChangesPage, type AgentInputChangesRead, type AgentInputChangesPage } from './agent-input-changes.js'
import { validateBroadcastIntent, parseBroadcastReceipt, type AgentMuxMessageBroadcastIntent, type AgentMuxMessageBroadcastReceipt, type AgentMuxBroadcastIssue, type AgentMuxBroadcastTargetResult } from './agent-message-broadcast.js'
import { parseMessageEventsPage, parseMessageEventsQuery, type AgentMuxMessageEventsQuery, type AgentMuxMessageEventsPage } from './agent-message-events.js'
import { agentInputContextCaptureProofFields } from './agent-input-context-capture.js'
import { validateAgentMuxMessageEnvelope, messageEnvelopeString as nonEmpty, messageEnvelopeTimestamp as finiteTimestamp, type AgentMuxMessageEnvelope } from './agent-message-envelope.js'
export { validateAgentMuxMessageEnvelope } from './agent-message-envelope.js'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { parseMessageReplySelector, type AgentMuxMessageQuery, type AgentMuxMessagePage, type AgentMuxMessageMetadata } from './agent-message-query.js'
import { isDeepStrictEqual } from 'node:util'
import { mintObjectId } from './object-id.js'
import { issueMessageId } from './agent-message-identity.js'
import { chmod, lstat, mkdir } from 'node:fs/promises'
import { watch, type FSWatcher } from 'node:fs'
import { basename, dirname, relative, sep } from 'node:path'
import type { RecoverySource } from './storage-snapshot.js'
import { confirmSqliteCommit } from './sqlite-commit-confirmation.js'
import { openMessageJournalMutex, messageRestorationHold, restoreMessageJournalMember, captureMessageJournalRecovery, messageJournalAbsent, hasLegacyMessageJournal,
  assertMessageJournalMutex, MessageJournalBootstrapPending, MessageJournalPublicationError } from './agent-message-journal.js'
import { encodeAppendedInputIntent, decodeMessageJournalRecord } from './agent-message-journal-payload.js'
import { encodeAppendedWaitingControl } from './agent-message-journal-wait-stacks.js'
import { setTimeout as delay } from 'node:timers/promises'
import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, storageCapacityFailure, type AgentMuxStorageFailure } from './errors.js'
import { assertDispatchEventKind, assertDispatchMessage, openDispatch, recordDispatchEvent, type Dispatch, type DispatchEvent, type DispatchEventKind,
  type DispatchObservation, type DispatchIdentityDiagnostic, type DispatchPage } from './agent-handoff.js'
import { validateAgentPromptAdmissionIntent, validateAgentPromptCondition, type AgentPromptAdmissionIntent, type AgentPromptCondition } from './agent-prompt-condition.js'
import { ackDeliveryBatch, checkDeliveries, type ConsumerCursor, type DeliveryQueue } from './agent-delivery-queue.js'
import { advanceDelivery, type AgentDeliveryState } from './agent-message.js'
import type { AgentMuxMessageTarget } from './control.js'
import { defaultAgentMuxMessageQueuePath } from './runtime-paths.js'
import type { AgentMuxRunRef, AgentPromptExecution, AgentMessageChannel, AgentOperationDevice } from './types.js'
import { normalizeMessageChannel } from './message-origin.js'
import { composeAgentPrompt } from './agent-outbound-message.js'
import { renderAgentMuxMessageEnvelope } from './agent-message-render.js'
import { prepareMessageInputRepresentation, messageInputWireMatches } from './agent-message-input.js'
import { browserInputContextFields } from './browser-input-context.js'
import { normalizeOperationDevice } from './operation-device.js'
import type { AgentInputJournalCut } from './agent-input-conversation.js'
import { configureMessageJournal, initializeRestorationHoldIndex, initializeInputDeliveryIndex, initializeInputWaitingIndex, inputControlJournalSchema, messageRouteJournalSchema, mainInputRouteJournalSchema, messageObservationJournalSchema, messageObservationQuery, dispatchDiscoveryJournalSchema, messageReplyJournalSchema, initializeMessageEventIndex, messageBroadcastJournalSchema, openMessageJournal, openMessageJournalSnapshot, syncMessageJournal } from './agent-message-journal.js'
import { initializeDeliveryParticipants, selectDeliveryParticipants } from './agent-takeover-route-index.js'
import type { AgentTakeoverQuery } from './agent-takeover.js'
import { parseAgentTakeoverRoute, type AgentTakeoverRoute, type DeliverySelection } from './agent-takeover-route.js'
import { assertAgentMessageRouteIntent, validateAgentMessageRoute, type AgentMessageRoute } from './agent-message-route.js'
import { agentInputJournalKey, agentInputDeliveryKey, validateAgentInputRetry, validateAgentInputControlId, validateAgentInputDeliveryKey, validateAgentInputWaitRef, isRestorableLocalPromptInput,
  type AgentInputJournalIntent, type AgentInputJournalEntry, type AgentInputSelector, type AgentInputWaitControl,
  type AgentInputWaitJournalRecord, type AgentInputWaitReason, type AgentInputWaitRef,
  type AgentInputWaitStopReceipt, type AgentInputDispatchLink, isHumanPromptAdmission } from './agent-input-wait.js'
import { validateAgentPromptInputKey, type AgentPromptInputKey, matchesPromptClaimKey, promptClaimIds, type AgentPromptClaimQuery } from './agent-prompt-condition.js'
import { parseAgentInputMailboxRead, type AgentInputMailboxRead } from './agent-input-mailbox.js'
import { parseAgentMuxMessagePrefix, renderAgentMuxMessageReferences } from './agent-message-render.js'
import { AGENTMUX_A2A_REFERENCE_REMINDER } from './agent-messaging-entries.js'
import { MAX_A2A_NOTIFICATION_BYTES, validateMessageNotification, type AgentMuxMessageNotification, type AgentMuxMessageNotificationStatus } from './agent-message-notification.js'
import { messageNotificationJournalSchema, initializeMessageNotificationReferenceIndex, initializeLatestMainInputIndex, initializeNotificationEpochIndex } from './agent-message-journal.js'
import { parseMoteInputObservation, moteInputNeedsObservation, moteInputMember, moteInputNoticeId, moteInputNoticeWire, moteInputNoticeWireMatches, type MoteInputObservation, type MoteInputNoticePhase } from './mote/input.js'

const moteInputJournalSchema = `CREATE TABLE IF NOT EXISTS mote_input_observations
  (id TEXT PRIMARY KEY, member_id TEXT NOT NULL, primary_id TEXT, active INTEGER NOT NULL, state_sequence INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS mote_input_member ON mote_input_observations(member_id) WHERE active=1;
  CREATE INDEX IF NOT EXISTS mote_input_primary ON mote_input_observations(primary_id) WHERE active=1;`

export type { AgentMuxMessageIdentity, AgentMuxMessageRecipient, AgentMuxMessageEnvelope } from './agent-message-envelope.js'
export type AgentMuxMessageDeliveryState = {
  readonly state: AgentDeliveryState
  readonly at: number
  readonly reason?: string
}

export type DurableAgentMuxMessage = {
  readonly sequence: number
  readonly envelope: AgentMuxMessageEnvelope
  readonly delivery: AgentMuxMessageDeliveryState
  readonly deliveryMode?: 'reference' | 'outbox'
  readonly peerInbox?: AgentMuxRecipientInboxReceipt
  readonly notification?: AgentMuxMessageNotificationStatus
  /** null proves this new journal intent has not yet crossed a prompt RPC. Absence is unknown. */
  readonly promptCondition?: AgentPromptCondition | null
  /** This journal admission freezes the requested execution independently of the opaque envelope. */
  readonly execution?: AgentPromptExecution
  readonly admissionIntent?: AgentPromptAdmissionIntent
  readonly sourceChannel?: AgentMessageChannel
  readonly sourceDevice?: AgentOperationDevice
  readonly provenance?: AgentMuxMessageProvenance
  readonly transport?: AgentMuxMessageTransport
}

type DispatchMessage = { original: DurableAgentMuxMessage; admitted: AgentMuxMessageEnvelope }

export type AgentMuxDeliveryReader = {
  readonly consumerId: string
  readonly readerRun: AgentMuxRunRef
}

export type AgentMuxDeliveryBatch = AgentMuxDeliveryReader & {
  readonly generation: number
  readonly messages: readonly DurableAgentMuxMessage[]
}

export type AgentMuxDeliveryAcknowledgement = AgentMuxDeliveryReader & {
  readonly acknowledgedMessageIds: readonly string[]
  readonly nextGeneration: number
}

export type AgentMuxInboxHandledInput = {
  operationId: string
  messageIds: readonly string[]
  /** When omitted the caller's authenticated current Run is bound on first use. */
  readerRun?: AgentMuxRunRef
}

export type AgentMuxInboxHandledReceipt = AgentMuxDeliveryReader & {
  operationId: string
  incarnation: string
  at: number
  items: readonly {
    messageId: string
    handledAt: number
    alreadyHandled: boolean
    reminder: 'stopped' | 'in-flight' | 'submitted'
    notificationId?: string
  }[]
}

type DurableConsumerCursor = Pick<ConsumerCursor, 'acked' | 'generation'> & {
  readonly readerRun: AgentMuxRunRef
  readonly deliveryIds: readonly string[]
}

export type AgentMuxMessageReceipt = {
  readonly queueId: string
  readonly receiptId: string
  readonly messageId: string
  readonly sequence: number
  readonly envelope: AgentMuxMessageEnvelope
  readonly delivery: AgentMuxMessageDeliveryState
  readonly deliveryMode?: 'reference' | 'outbox'
  readonly peerInbox?: AgentMuxRecipientInboxReceipt
  readonly recipientInbox?: AgentMuxRecipientInboxReceipt
  readonly notification?: AgentMuxMessageNotificationStatus
  readonly promptCondition?: AgentPromptCondition | null
  readonly admissionIntent?: AgentPromptAdmissionIntent
  readonly sourceChannel?: AgentMessageChannel
  readonly sourceDevice?: AgentOperationDevice
  readonly provenance?: AgentMuxMessageProvenance
  readonly transport?: AgentMuxMessageTransport
  readonly input?: AgentInputJournalEntry
}

export type AgentMuxMessageAppendInput = Omit<AgentMuxMessageEnvelope, 'schema' | 'messageId'> & {
  readonly messageId?: string
  readonly execution?: AgentPromptExecution
  readonly admissionIntent?: AgentPromptAdmissionIntent
  readonly sourceChannel?: AgentMessageChannel
  readonly sourceDevice?: AgentOperationDevice
  readonly provenance?: AgentMuxMessageProvenance
  readonly transport?: AgentMuxMessageTransport
}

/** Readable recipient-side wrapper; envelope facts have already been validated by Core.
 *
 * Re-exported from `./agent-message-render.js` to preserve the original public API — the
 * pure-string implementation moved to a renderer-safe module so `apps/desktop/src/renderer`
 * can consume it without dragging node:* into the vite/rollup bundle graph. Details:
 * memory renderer-value-import-of-core-barrel-breaks-packaging.
 */
export { renderAgentMuxMessageEnvelope } from './agent-message-render.js'

const processQueueTails = new Map<string, Promise<void>>()
function trackQueueTail(key: string, tail: Promise<void>) {
  processQueueTails.set(key, tail)
  void tail.then(() => { if (processQueueTails.get(key) === tail) processQueueTails.delete(key) })
}
function inProcessQueue<T>(key: string, operation: (tail: Promise<void>) => Promise<T>): Promise<T> {
  const previous = processQueueTails.get(key) ?? Promise.resolve()
  const result: Promise<T> = previous.then(() => operation(tail))
  const tail = result.then(() => undefined, () => undefined)
  trackQueueTail(key, tail)
  return result
}
type JournalTransaction = { readonly snapshot?: boolean; readonly signal?: AbortSignal }
const inputMailboxCursorKey = randomBytes(32)
type InputMailboxCursor = { queueId: string; incarnation: string; agentSessionId: string; through: number; before: number; offset?: number; digest?: string }
type InputMailboxJournalItem = { sequence: number; recordedAt: number } & (
  | { kind: 'controlled'; intent: AgentInputJournalIntent; control: AgentInputWaitControl; message?: AgentMuxMessageEnvelope; sourceChannel?: AgentMessageChannel; sourceDevice?: AgentOperationDevice }
  | { kind: 'submission'; key: AgentPromptInputKey }
)

export type AgentMuxMessageJournalRecord =
  | AgentInputWaitJournalRecord
  | { readonly kind: 'restored-input-hold'; readonly sequence: number; readonly operationId: string; readonly throughSequence: number; readonly sourceSHA256: string; readonly sourceMutexSHA256: string }
  | { readonly kind: 'mote-input-observation'; readonly sequence: number; readonly observation: MoteInputObservation }
  | { readonly kind: 'broadcast'; readonly sequence: number; readonly intent: AgentMuxMessageBroadcastIntent }
  | { readonly kind: 'broadcast-target'; readonly sequence: number; readonly operationId: string; readonly agentSessionId: string; readonly at: number }
  | { readonly kind: 'broadcast-result'; readonly sequence: number; readonly operationId: string; readonly agentSessionId: string; readonly outcome: 'saved' | 'not-applied' | 'unconfirmed'; readonly issue?: AgentMuxBroadcastIssue; readonly at: number }
  | { readonly kind: 'takeover-delivery-route'; readonly sequence: number; readonly route: AgentTakeoverRoute }
  | { readonly kind: 'mote-main-input-route'; readonly sequence: number; readonly route: MoteDialogueInputRoute }
  | { readonly kind: 'message-route'; readonly sequence: number; readonly route: AgentMessageRoute }
  | { readonly kind: 'message-peer-inbox'; readonly sequence: number; readonly messageId: string; readonly receipt: AgentMuxRecipientInboxReceipt; readonly at: number }
  | { readonly kind: 'message'; readonly sequence: number; readonly envelope: AgentMuxMessageEnvelope; readonly deliveryMode?: 'reference' | 'outbox'; readonly inboxOnly?: true; readonly provenance?: AgentMuxMessageProvenance; readonly promptCondition?: null; readonly execution?: AgentPromptExecution; readonly admissionIntent?: AgentPromptAdmissionIntent; readonly sourceChannel?: AgentMessageChannel; readonly sourceDevice?: AgentOperationDevice }
  | { readonly kind: 'a2a-notification'; readonly sequence: number; readonly notification: AgentMuxMessageNotification; readonly at?: number }
  | { readonly kind: 'a2a-notification-result'; readonly sequence: number; readonly notificationId: string; readonly state: Exclude<AgentMuxMessageNotification['state'], 'pending'>; readonly reason?: string; readonly at?: number; readonly reselected?: true }
  | { readonly kind: 'a2a-reference-settled'; readonly sequence: number; readonly messageId: string; readonly recipientSessionId: string; readonly sourceMessageId: string | null; readonly operationId: string; readonly handledAt?: number }
  | { readonly kind: 'a2a-inbox-handled'; readonly sequence: number; readonly receipt: AgentMuxInboxHandledReceipt }
  | { readonly kind: 'prompt-condition'; readonly sequence: number; readonly messageId: string; readonly condition: AgentPromptCondition }
  | { readonly kind: 'delivery-issue'; readonly sequence: number; readonly messageId: string; readonly at: number; readonly reason: string }
  | { readonly kind: 'delivery'; readonly sequence: number; readonly messageId: string; readonly state: AgentDeliveryState; readonly at: number; readonly reason?: string }
  | { readonly kind: 'consumer-check'; readonly sequence: number; readonly consumerId: string; readonly readerRun: AgentMuxRunRef; readonly generation: number; readonly deliveryIds: readonly string[] }
  | { readonly kind: 'dispatch-open'; readonly sequence: number; readonly sourceMessageId: string; readonly at: number }
  | { readonly kind: 'dispatch-event'; readonly sequence: number; readonly sourceMessageId: string; readonly replyMessageId: string; readonly eventKind: DispatchEventKind; readonly at: number; readonly authority?: AgentMuxSignedDispatchEvent }
  | { readonly kind: 'consumer-ack'; readonly sequence: number; readonly consumerId: string; readonly readerRun: AgentMuxRunRef; readonly generation: number; readonly deliveryIds: readonly string[] }
type JournalMessage = Extract<AgentMuxMessageJournalRecord, { kind: 'message' }>
type JournalDelivery = Extract<AgentMuxMessageJournalRecord, { kind: 'delivery' }>
type JournalCheck = Extract<AgentMuxMessageJournalRecord, { kind: 'consumer-check' }>
type JournalAck = Extract<AgentMuxMessageJournalRecord, { kind: 'consumer-ack' }>
type JournalRecord = AgentMuxMessageJournalRecord
type DispatchProjection = { readonly sourceMessageId: string; readonly openedAt: number; readonly events: readonly DispatchEvent[] }

function storageCause(error: unknown, depth = 0): Record<string, unknown> {
  if (!error || typeof error !== 'object') return { message: String(error) }
  const value = error as { name?: unknown; message?: unknown; code?: unknown; detail?: unknown;
    phase?: unknown; errcode?: unknown; cause?: unknown; cleanup?: unknown }
  return { name: String(value.name ?? 'Error').slice(0, 128), message: String(value.message ?? error).slice(0, 2048),
    ...(typeof value.code === 'string' ? { code: value.code.slice(0, 128) } : {}),
    ...(typeof value.detail === 'string' ? { detail: value.detail.slice(0, 8192) } : {}),
    ...(typeof value.phase === 'string' ? { phase: value.phase.slice(0, 128) } : {}),
    ...(typeof value.errcode === 'number' ? { errcode: value.errcode } : {}),
    ...(depth >= 3 || !Array.isArray(value.cleanup) || !value.cleanup.length ? {} : {
      cleanup: value.cleanup.slice(0, 4).map(error => storageCause(error, depth + 1)) }),
    ...(depth >= 3 || value.cause === undefined ? {} : { cause: storageCause(value.cause, depth + 1) }) }
}

const journalAppendOwner = Symbol('message-journal-append-owner')
class MessageJournalStorageError extends AgentMuxError {
  [journalAppendOwner]?: DurableAgentMuxMessageQueue
}

function storageFailure(stage: string, cause: unknown,
  cleanup: readonly { stage: string; error: unknown }[] = [],
  message = 'Message queue store is unavailable.', code = 'MESSAGE_QUEUE_UNAVAILABLE'): MessageJournalStorageError {
  const original = cause instanceof AgentMuxError ? cause : undefined
  // The publication wrapper records its phase and cleanup alongside the original native cause.
  const underlying = (cause instanceof MessageJournalPublicationError ? cause.cause : cause) as
    { code?: unknown; errcode?: unknown; errno?: unknown } | null | undefined
  const extended = underlying?.code === 'ERR_SQLITE_ERROR' && typeof underlying.errcode === 'number' &&
    Number.isSafeInteger(underlying.errcode) && underlying.errcode > 0 ? underlying.errcode : null
  const systemErrno = typeof underlying?.errno === 'number' && Number.isSafeInteger(underlying.errno) && underlying.errno !== 0 ? Math.abs(underlying.errno) : null
  const prior = cause instanceof MessageJournalStorageError ? cause.storageFailure : undefined
  const facts: AgentMuxStorageFailure = prior ? { ...prior } : {
    stage: stage === 'journal-write' ? 'append' : stage === 'journal-read' ? 'read' : stage.includes('acquire') ? 'start' :
      stage.includes('open') || stage === 'journal-directory' ? 'open' :
      stage.includes('commit') || stage === 'journal-confirm' ? 'finalize' : 'maintenance',
    sqlitePrimaryCode: extended === null ? null : extended & 0xff,
    sqliteExtendedCode: extended, systemErrno, transactionOutcome: 'unknown'
  }
  const error = new MessageJournalStorageError(original?.message ?? message, original?.code ?? code,
    JSON.stringify({ stage, cause: storageCause(cause),
      ...(cleanup.length ? { cleanup: cleanup.map(item => ({ stage: item.stage, cause: storageCause(item.error) })) } : {}) }),
    original?.controlFailure, original?.logId, original?.creationFailure, facts, original?.executionFailure)
  Object.defineProperty(error, 'cause', { value: cause, configurable: true })
  return error
}

function firstControlledAppendFailure(error: unknown): unknown {
  if (error instanceof MessageJournalStorageError && error.storageFailure?.stage === 'append' &&
      error.storageFailure.transactionOutcome === 'not_committed' &&
      (storageCapacityFailure(error) || error.storageFailure.sqlitePrimaryCode === 14)) {
    return new AgentMuxError('Storage blocked the first save of this original input. Its dispatch was not attempted.',
      'AGENT_INPUT_INTAKE_RETRYABLE', error.detail, { disposition: 'not_applied', confirmedInputBytes: 0 },
      error.logId, undefined, error.storageFailure)
  }
  return error
}

function sameEnvelope(left: AgentMuxMessageEnvelope, right: AgentMuxMessageEnvelope): boolean {
  const comparable = (value: AgentMuxMessageEnvelope): Omit<AgentMuxMessageEnvelope, 'operationId' | 'createdAt'> => {
    const { operationId: _operationId, createdAt: _createdAt, ...rest } = value
    return rest
  }
  return JSON.stringify(comparable(left)) === JSON.stringify(comparable(right))
}

function queueIdFor(path: string): string {
  return `queue:${createHash('sha256').update(path).digest('hex').slice(0, 24)}`
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

function reader(value: AgentMuxDeliveryReader): AgentMuxDeliveryReader {
  return { consumerId: nonEmpty(value.consumerId, 'Consumer id'),
    readerRun: { runId: nonEmpty(value.readerRun?.runId ?? '', 'Reader Run') } }
}

function assertGeneration(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new AgentMuxError('Message consumer generation is invalid.', 'MESSAGE_ACK_GENERATION_STALE')
  }
}

type QueueRecoveryMember=import('./storage-snapshot.js').RecoveryRestoreMember & {originalSHA256?:string}
type QueueRecoveryContext={original(memberId:string):Promise<QueueRecoveryMember|null>;inputCutSourceSHA256:string}
type QueueRecoveryPreparation={state:'prepared';members:QueueRecoveryMember[];metadata?:Record<string,string|number|boolean>}|{state:'unavailable';selectors:Array<{memberId?:string;reason:string}>}
export class DurableAgentMuxMessageQueue {
  /** Stage the original complete pair and hold before any target publication. */
  async prepareRecoveryRestore(input: import('./input-restoration-contract.js').MessageJournalRestorePreparation) {
    const { prepareMessageJournalRestore } = await import('./agent-message-journal.js')
    const prepared = await prepareMessageJournalRestore(this.path, input)
    try {
      const staged = new DurableAgentMuxMessageQueue(prepared.file)
      const throughSequence = await staged.holdRestoredInputs(input.operationId, prepared.sourceSHA256, prepared.sourceMutexSHA256)
      return { ...prepared, throughSequence, operationId: input.operationId }
    } catch (error) {
      const { rm } = await import('node:fs/promises')
      await rm(input.stagingPath, { recursive: true, force: true }); throw error
    }
  }

  async restoreRecoveryMember(member: import('./storage-snapshot.js').RecoveryRestoreMember & {originalSHA256?:string}) {
    return restoreMessageJournalMember(this.path,member)
  }

  readonly queueId: string
  private database: DatabaseSync | undefined
  private readonly retiredHandoffs = new Map<string, { generation: number; gateId: string }>()

  private get db(): DatabaseSync {
    if (!this.database) throw new Error('Message journal transaction is not open.')
    return this.database
  }

  private get nextSequence(): number {
    return Number(this.db.prepare('SELECT COALESCE(MAX(sequence), 0) + 1 AS next FROM records').get()!.next)
  }

  constructor(readonly path = defaultAgentMuxMessageQueuePath(),
    private readonly assertNewInputRun?: (agentSessionId: string, runId: string, originalClaim?: () => Promise<boolean>) => Promise<void>) {
    this.queueId = queueIdFor(path)
  }

  /** This owner exports only its exact journal namespace; capture never opens a writer or initializes absent files. */
  storageRecoverySource(): RecoverySource & {readonly ownedPaths:readonly string[];requiresInputCut:true;prepareRestore(members:QueueRecoveryMember[],directory:string,context?:QueueRecoveryContext):Promise<QueueRecoveryPreparation>} {
    const owned = [this.path, this.path + '.mutex.sqlite'].flatMap(path => [path, path + '-journal', path + '-wal', path + '-shm'])
    const directory = dirname(this.path), base = basename(this.path), archivePrefix = base + '.original-'
    const watchers = new Set<{ ensure(): void; active(): boolean }>()
    return { id: 'core.message-intents', requiresInputCut:true,
      prepareRestore:async(members,directory,context)=>{
        const unavailable=(reason:string):QueueRecoveryPreparation=>({state:'unavailable',selectors:members.map(member=>({memberId:member.id,reason}))})
        if(members.some(member=>member.id==='mutex'))return unavailable('original-mutex-writer-quiescence-unconfirmed')
        const archives=members.filter(member=>/^original-[a-f0-9]{64}$/u.test(member.id)),selected=members.filter(member=>!archives.includes(member))
        if(archives.some(member=>member.target!==this.path+'.'+member.id))return unavailable('original-archive-target-unconfirmed')
        if(selected.length>1||selected.some(member=>member.id!=='journal'||member.target!==this.path)||selected.length&&!context)return unavailable('qualified-original-message-pair-required')
        const {snapshotRecoveryFile,hashRecoveryFile}=await import('./storage-snapshot.js'),{join}=await import('node:path'),{rm,lstat}=await import('node:fs/promises')
        let pair:{journal:QueueRecoveryMember;mutex:QueueRecoveryMember;incarnation:string}|undefined
        if(selected.length){
          if(!/^[a-f0-9]{64}$/u.test(context!.inputCutSourceSHA256))return unavailable('qualified-input-cut-source-required')
          const journal=await context!.original('journal'),mutex=await context!.original('mutex')
          if(!journal||!mutex||journal.target!==this.path||mutex.target!==this.path+'.mutex.sqlite'||journal.operationId!==selected[0]!.operationId||mutex.operationId!==journal.operationId)return unavailable('qualified-original-message-pair-required')
          try{const present=await lstat(this.path+'.mutex.sqlite');if(!present.isFile()||present.isSymbolicLink())return unavailable('original-mutex-writer-quiescence-unconfirmed')}catch{return unavailable('original-mutex-writer-quiescence-unconfirmed')}
          const {DatabaseSync}=await import('node:sqlite'),db=new DatabaseSync(journal.file,{readOnly:true})
          try{pair={journal,mutex,incarnation:String(db.prepare('SELECT incarnation FROM metadata').get()?.incarnation)}}finally{db.close()}
        }
        await mkdir(directory,{mode:0o700})
        try{
          const output:QueueRecoveryMember[]=[],metadata:Record<string,string|number|boolean>={inertArchives:!pair}
          if(pair){
            const {journal,mutex,incarnation}=pair
            const prepared=await this.prepareRecoveryRestore({sourcePath:journal.file,sourceMutexPath:mutex.file,stagingPath:join(directory,'journal'),operationId:journal.operationId,expectedIncarnation:incarnation})
            if(prepared.sourceSHA256!==(journal.originalSHA256??journal.sha256)||prepared.sourceMutexSHA256!==(mutex.originalSHA256??mutex.sha256)){await rm(directory,{recursive:true,force:true});return unavailable('original-message-pair-changed')}
            output.push({...journal,file:prepared.file,sha256:(await hashRecoveryFile(prepared.file)).sha256,originalSHA256:prepared.sourceSHA256})
            Object.assign(metadata,{throughSequence:prepared.throughSequence,sourceMutexSHA256:prepared.sourceMutexSHA256,inputCutSourceSHA256:context!.inputCutSourceSHA256})
          }
          for(const member of archives){const file=join(directory,member.id);await snapshotRecoveryFile(member.file,file);output.push({...member,file,sha256:(await hashRecoveryFile(file)).sha256})}
          return {state:'prepared',members:output,metadata}
        }catch(error){await rm(directory,{recursive:true,force:true});throw error}
      }, restoreMissing:member=>this.restoreRecoveryMember(member), get ownedPaths() { return [...owned] },
      capture: async output => {
        for (const watcher of watchers) watcher.ensure()
        const { archives, ...capture } = await captureMessageJournalRecovery(this.path, output, inProcessQueue)
        for (const path of archives) if (!owned.includes(path)) owned.push(path)
        if ([...watchers].some(watcher => !watcher.active())) capture.gaps.push({ sourceId: 'core.message-intents', code: 'RECOVERY_MESSAGE_WATCH_UNAVAILABLE' })
        return capture
      },
      subscribe: changed => {
        let watcher: FSWatcher | undefined, disposed = false
        const notify = () => { if (!disposed) try { changed() } catch { /* Maintenance observers cannot revoke original queue work. */ } }
        const attach = (path = directory): void => {
          if (disposed) return
          try {
            watcher = watch(path, { persistent: false }, (_event, name) => {
              const entry = name === null ? null : String(name)
              if (path !== directory) {
                if (entry !== null && entry !== relative(path, directory).split(sep)[0]) return
                watcher?.close(); watcher = undefined; attach(); notify(); return
              }
              if (entry === null || owned.some(target => basename(target) === entry) ||
                  entry.startsWith(archivePrefix) && /^[a-f0-9]{64}$/u.test(entry.slice(archivePrefix.length))) notify()
            })
            watcher.on('error', () => { watcher?.close(); watcher = undefined; notify() })
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT' && dirname(path) !== path) attach(dirname(path))
            else queueMicrotask(notify)
          }
        }
        const observation = { ensure: () => { if (!watcher) attach() }, active: () => watcher !== undefined }
        watchers.add(observation); attach()
        return () => { disposed = true; watcher?.close(); watchers.delete(observation) }
      }
    }
  }

  /** Rebuild only the derived Mote positions once, in the journal's writer transaction.
   * Older owners left the initial null primary and retired refused notices out of discovery. */
  private initializeMoteInputIndex(): void {
    this.db.exec(moteInputJournalSchema)
    if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='mote_input_current'").get()) return
    const update = this.db.prepare('UPDATE mote_input_observations SET primary_id=?, active=? WHERE id=?')
    const outcome = this.db.prepare(`SELECT json_extract(CASE WHEN json_valid(r.json) THEN r.json ELSE '{}' END, '$.state') AS state
      FROM a2a_notifications n JOIN records r ON r.sequence=n.result_sequence WHERE n.notification_id=?`)
    for (const row of this.db.prepare('SELECT m.id, m.primary_id, m.active, r.json FROM mote_input_observations m JOIN records r ON r.sequence=m.state_sequence').all()) {
      // These are discovery positions over the already validated journal, not input authority.
      // Domain errors remain visible to the exact Mote reader and must not block unrelated queue operations.
      const record = (JSON.parse(String(row.json)) as Extract<JournalRecord, { kind: 'mote-input-observation' }>).observation
      const primary = record?.binding?.primary?.agentSessionId
      const notices = record?.notices && typeof record.notices === 'object' ? Object.values(record.notices) : []
      const refused = notices.some(id => typeof id === 'string' && outcome.get(id)?.state === 'not-applied')
      update.run(typeof primary === 'string' ? primary : row.primary_id!, refused ? 1 : row.active!, row.id!)
    }
    this.db.exec('CREATE UNIQUE INDEX mote_input_current ON mote_input_observations(state_sequence)')
  }

  private withLock<T>(operation: () => Promise<T>, durableReceipt = false, transaction: JournalTransaction = {}): Promise<T> {
    return inProcessQueue(this.path + '.mutex.sqlite', tail => this.withFileLock(operation, durableReceipt, transaction, tail))
  }

  private async withFileLock<T>(operation: () => Promise<T>, durableReceipt: boolean, transaction: JournalTransaction, tail: Promise<void>): Promise<T> {
    // SQLite's exclusive transaction is the original cross-process writer mutex. The kernel releases it when a
    // process dies, including a crash during append, so there is no pathname to reclaim with a
    // check-then-unlink race. A legacy orphan .lock file is deliberately ignored.
    const mutexPath = `${this.path}.mutex.sqlite`
    let mutex: DatabaseSync | undefined
    let acquired = false, mutexIdentity: string | undefined
    let failed = false
    let failure: unknown
    let ownsFailure = false
    let result!: T
    let retiring: Array<[string, { generation: number; gateId: string }]> | undefined
    let stage = 'journal-directory'
    let outcome: AgentMuxStorageFailure['transactionOutcome'] = 'not_started'
    try {
      transaction.signal?.throwIfAborted()
      if (!transaction.snapshot) await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      // Loading the queue's validator or CLI help must not initialize SQLite or put an
      // experimental-module warning in the machine-readable error receipt stream.
      // Only lock acquisition waits. No operation/body has run, so this never resends an effect.
      // Match the local Session Store's bounded 300 attempts at a 5–15ms async cadence.
      for (let attempt = 0; ; attempt++) {
        transaction.signal?.throwIfAborted()
        try {
          stage = 'mutex-open'
          const opened = await openMessageJournalMutex(this.path, transaction.snapshot)
          mutex = opened.mutex
          if (mutexIdentity !== undefined && mutexIdentity !== opened.identity) throw new Error('The original message mutex changed while waiting for its lock.')
          if (mutexIdentity === undefined) {
            mutexIdentity = opened.identity
            // All directory aliases share this mutex. Join a pending raw FD
            // close before acquiring SQLite locks, only once across retries.
            if (process.platform === 'darwin') {
              const previous = processQueueTails.get(mutexIdentity)
              trackQueueTail(mutexIdentity, tail)
              if (previous) await previous
            }
          }
          if (!transaction.snapshot) {
            stage = 'mutex-configure'; await chmod(mutexPath, 0o600); configureMessageJournal(mutex)
          } else mutex.exec('PRAGMA busy_timeout = 0')
          // Close each failed native attempt so it cannot retain a read lease.
          stage = 'mutex-acquire'; mutex.exec('BEGIN EXCLUSIVE'); acquired = true
          await assertMessageJournalMutex(this.path, mutexIdentity)
          stage = 'journal-open'
          if (transaction.snapshot) this.database = await openMessageJournalSnapshot(this.path, mutex)
          else this.database = await openMessageJournal(this.path, mutex, mutexIdentity, (db, record) => {
            this.database = db
            try { this.applyRecord(record, 'import') } finally { this.database = undefined }
          })
          if (this.database) break
          // A bootstrap transition committed under the same mutex. Reacquire it
          // before reading the journal or executing the business callback.
          acquired = false; mutex.close(); mutex = undefined
        } catch (error) {
          const sqlite = error as { code?: string; errcode?: number }
          if (sqlite.code !== 'ERR_SQLITE_ERROR' || sqlite.errcode !== 5 || attempt >= 299) throw error
          mutex?.close(); mutex = undefined; acquired = false
          await delay(5 + Math.random() * 10, undefined, { signal: transaction.signal })
        }
      }
      if (!transaction.snapshot) {
        stage = 'journal-acquire'
        this.db.exec('BEGIN IMMEDIATE')
        outcome = 'unknown'
        // Existing journals are validated before their owner adds internal projections.
        this.db.exec(inputControlJournalSchema)
        initializeInputDeliveryIndex(this.db)
        initializeInputWaitingIndex(this.db)
        initializeRestorationHoldIndex(this.db)
        this.db.exec(messageBroadcastJournalSchema)
        this.db.exec(messageRouteJournalSchema)
        this.db.exec(mainInputRouteJournalSchema)
        initializeLatestMainInputIndex(this.db)
        this.db.exec(messageNotificationJournalSchema)
        initializeNotificationEpochIndex(this.db)
        this.initializeMoteInputIndex()
        initializeMessageNotificationReferenceIndex(this.db)
        if (this.retiredHandoffs.size) {
          retiring = [...this.retiredHandoffs]
          const remove = this.db.prepare('DELETE FROM input_pending_handoffs WHERE input_id=? AND generation=? AND gate_id=?')
          for (const [id, item] of retiring) remove.run(id, item.generation, item.gateId)
        }
      }
      transaction.signal?.throwIfAborted()
      stage = 'operation'
      result = await operation()
      stage = 'journal-commit'
      for (let attempt = 0; ; attempt++) {
        try { this.db.exec('COMMIT'); break }
        catch (error) {
          const sqlite = error as { code?: string; errcode?: number }
          // Retry only the same uncommitted SQLite transaction. Its callback may
          // have already contributed a durable Session Store claim.
          if (transaction.snapshot || !this.db.isTransaction || sqlite.code !== 'ERR_SQLITE_ERROR' ||
              sqlite.errcode !== 5 || attempt >= 5) throw error
          await delay(10 * (attempt + 1), undefined, { signal: transaction.signal })
        }
      }
      if (!transaction.snapshot) outcome = 'committed'
      if (retiring) for (const [id, item] of retiring) {
        if (this.retiredHandoffs.get(id) === item) this.retiredHandoffs.delete(id)
      }
      // An idempotent return also confirms a previous lost durability ACK. Reading a row
      // alone cannot establish that the prior file or directory sync succeeded.
      if (durableReceipt) { stage = 'journal-confirm'; await confirmSqliteCommit(this.path) }
      stage = 'mutex-commit'
      mutex.exec('COMMIT')
      acquired = false
    } catch (error) {
      failed = true
      const sqlite = error as { code?: string; errcode?: number } | undefined
      const failureStage = transaction.snapshot && stage === 'operation' ? 'journal-read' : stage
      // SQLite may also report busy while committing/releasing its mutex. The file may already
      // be published: retain that stage and never attach a not-applied input claim to this retry.
      failure = transaction.signal?.aborted && (error === transaction.signal.reason || sqlite?.code === 'ABORT_ERR')
        ? transaction.signal.reason
        : sqlite?.code === 'ERR_SQLITE_ERROR' && sqlite.errcode === 5
          ? storageFailure(failureStage, error, [], 'Message queue lock is busy.', 'MESSAGE_QUEUE_BACKPRESSURE')
          : error instanceof AgentMuxError || stage === 'operation' && sqlite?.code !== 'ERR_SQLITE_ERROR' ? error
            : storageFailure(failureStage, error)
      ownsFailure = failure !== error || error instanceof MessageJournalStorageError && error[journalAppendOwner] === this
    } finally {
      const cleanup: { stage: string; error: unknown }[] = []
      if (this.database) {
        try {
          if (this.database.isTransaction) {
            this.database.exec('ROLLBACK')
            if (!transaction.snapshot) outcome = 'not_committed'
          } else if (outcome === 'unknown' && stage !== 'journal-commit') {
            // Before attempting COMMIT, SQLite can end its own transaction on IO failure.
            outcome = 'not_committed'
          }
        } catch (error) { cleanup.push({ stage: 'journal-rollback', error }) }
        try { this.database.close() } catch (error) { cleanup.push({ stage: 'journal-close', error }) }
        this.database = undefined
      }
      if (acquired) {
        try { if (mutex?.isTransaction) mutex.exec('ROLLBACK') } catch (error) { cleanup.push({ stage: 'mutex-rollback', error }) }
      }
      try { mutex?.close() } catch (error) { cleanup.push({ stage: 'mutex-close', error }) }
      if (cleanup.length) {
        failure = failed ? storageFailure('mutex-cleanup', failure, cleanup)
          : storageFailure(cleanup[0]!.stage, cleanup[0]!.error, cleanup.slice(1))
        ownsFailure = true
        failed = true
      }
    }
    if (failed) {
      if (ownsFailure && failure instanceof MessageJournalStorageError && failure.storageFailure) {
        failure.storageFailure.transactionOutcome = outcome
      }
      throw failure
    }
    return result
  }

  private message(messageId: string, notificationId?: string): DurableAgentMuxMessage | undefined {
    const row = this.db.prepare(`SELECT m.message_sequence AS sequence, original.json AS original,
      condition.json AS condition, delivery.json AS delivery FROM messages m
      JOIN records original ON original.sequence = m.message_sequence
      LEFT JOIN records condition ON condition.sequence = m.condition_sequence
      LEFT JOIN records delivery ON delivery.sequence = m.delivery_sequence
      WHERE m.message_id = ?`).get(messageId)
    if (!row) return undefined
    const original = JSON.parse(String(row.original)) as JournalMessage
    const envelope = validateAgentMuxMessageEnvelope(original.envelope)
    const peerInbox = original.deliveryMode === 'outbox' && original.provenance ? this.peerInboxReceipt(messageId, original) : undefined
    const condition = row.condition === null ? null : JSON.parse(String(row.condition)) as Extract<JournalRecord, {kind: 'prompt-condition'}>
    const last = row.delivery === null ? null : JSON.parse(String(row.delivery)) as Extract<JournalRecord, {kind: 'delivery' | 'delivery-issue'}>
    const delivery: AgentMuxMessageDeliveryState = last?.kind === 'delivery'
      ? { state: last.state, at: last.at, ...(last.reason === undefined ? {} : { reason: last.reason }) }
      : { state: 'queued', at: envelope.createdAt, ...(last ? { reason: last.reason } : {}) }
    return { sequence: Number(row.sequence), envelope, delivery,
      ...(peerInbox ? { peerInbox } : {}),
      ...(original.deliveryMode === 'outbox' ? { deliveryMode: 'outbox' as const } : {}),
      ...(original.provenance ? { provenance: parseMessageProvenance(original.provenance), transport: { state: original.deliveryMode === 'outbox' ? 'outbox' as const : 'received' as const, targetRuntimeId: original.provenance.target.runtimeId } } : {}),
      ...(original.deliveryMode === 'reference' ? { deliveryMode: original.deliveryMode,
        notification: this.messageNotification(envelope.messageId, envelope.recipientSessionId, notificationId, original.inboxOnly) } : {}),
      ...(original.deliveryMode !== 'reference' && notificationId !== undefined
        ? { notification: { state: 'unassociated' as const, notificationId, reason: 'notification-not-associated' } } : {}),
      ...(condition ? { promptCondition: validateAgentPromptCondition(condition.condition) } : original.promptCondition === null ? { promptCondition: null } : {}),
      ...(original.execution === undefined ? {} : { execution: original.execution }),
      ...(original.admissionIntent === undefined ? {} : { admissionIntent: validateAgentPromptAdmissionIntent(original.admissionIntent) }),
      ...(original.sourceChannel === undefined ? {} : { sourceChannel: normalizeMessageChannel(original.sourceChannel) }),
      ...(original.sourceDevice === undefined ? {} : { sourceDevice: normalizeOperationDevice(original.sourceDevice) }) }
  }

  private peerInboxReceipt(messageId: string, message: JournalMessage): AgentMuxRecipientInboxReceipt | undefined {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='message_peer_inboxes'").get()) return undefined
    const row = this.db.prepare('SELECT r.json FROM message_peer_inboxes p JOIN records r ON r.sequence=p.sequence WHERE p.message_id=?').get(messageId)
    if (!row) return undefined
    const record = JSON.parse(String(row.json)) as Extract<JournalRecord, { kind: 'message-peer-inbox' }>
    const packet = parseSignedMessage({ envelope: message.envelope, execution: message.execution, sourceChannel: message.sourceChannel, provenance: message.provenance })
    return verifyAgentMessageInboxReceipt(parseRecipientInboxReceipt(record.receipt, packet))
  }

  private notification(notificationId: string): AgentMuxMessageNotification | undefined {
    const row = this.db.prepare(`SELECT original.json AS original, result.json AS result FROM a2a_notifications n
      JOIN records original ON original.sequence=n.original_sequence
      LEFT JOIN records result ON result.sequence=n.result_sequence WHERE n.notification_id=?`).get(notificationId)
    if (!row) return undefined
    const original = JSON.parse(String(row.original)) as Extract<JournalRecord, { kind: 'a2a-notification' }>
    const result = row.result === null ? null : JSON.parse(String(row.result)) as Extract<JournalRecord, { kind: 'a2a-notification-result' }>
    return validateMessageNotification({ ...original.notification,
      ...(original.at === undefined ? {} : { preparedAt: original.at }),
      ...(result ? { state: result.state, ...(result.reason === undefined ? {} : { reason: result.reason }),
        ...(result.at === undefined ? {} : { resultRecordedAt: result.at }) } : {}) })
  }

  private messageNotification(messageId: string, recipientSessionId: string | null, notificationId?: string, inboxOnly?: true): AgentMuxMessageNotificationStatus {
    if (inboxOnly) return notificationId === undefined ? { state: 'inbox-only' }
      : { state: 'unassociated', notificationId, reason: 'notification-not-associated' }
    const selectedId = notificationId ?? this.db.prepare('SELECT notification_id FROM a2a_message_notifications WHERE message_id=?').get(messageId)?.notification_id
    const notice = selectedId ? this.notification(String(selectedId)) : undefined
    if (notificationId !== undefined && (!notice || !notice.messageIds.includes(messageId) || notice.key.agentSessionId !== recipientSessionId)) {
      return { state: 'unassociated', notificationId, reason: 'notification-not-associated' }
    }
    const settlement = this.referenceSettlement(messageId)
    const handled = typeof settlement?.handled_at === 'number' ? { handledAt: settlement.handled_at } : {}
    if (!notice && settlement) return { state: 'automatic-settled', ...handled }
    // A released attempt no longer owns input. Its reason can still explain a pending
    // reference without issuing a new claim or reading the participant's event history.
    if (!notice && this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='a2a_pending_notice_failures'").get()) {
      const previous = this.db.prepare(`SELECT json_extract(result.json,'$.reason') AS reason
        FROM a2a_message_notifications m
        JOIN a2a_pending_notice_failures f ON f.message_sequence=m.message_sequence
        JOIN records result ON result.sequence=f.result_sequence
        WHERE m.message_id=? AND m.notification_id IS NULL AND m.submitted=0`).get(messageId)
      if (previous) return { state: 'pending', reason: `The last automatic notification was not applied. ${previous.reason}` }
    }
    return notice ? { ...handled, state: notice.state, notificationId: notice.notificationId, key: notice.key, mode: notice.mode,
      preparedAt: notice.preparedAt ?? null, resultRecordedAt: notice.resultRecordedAt ?? null,
      ...(notice.reason === undefined ? {} : { reason: notice.reason }) } : { state: 'pending' }
  }

  private referenceSettlement(messageId: string) {
    // An older read-only snapshot may not yet have opened the writer's new index.
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='a2a_settled_references'").get()) return
    return this.db.prepare(`SELECT json_extract(r.json,'$.handledAt') AS handled_at FROM a2a_settled_references s
      JOIN records r ON r.sequence=s.sequence WHERE s.message_id=?`).get(messageId)
  }

  /** A single journal read for automatic producers. Original bodies and history stay in their readers. */
  async readMessageReminderCoverage(target: import('./agent-message-notification.js').AgentMuxMessageReminderTarget,
    opportunity: { sourceRuns: readonly string[]; inputEpoch?: string; automatic?: import('./agent-message-notification.js').AgentMuxAutomaticNotification;
      idle?: import('./agent-message-notification.js').AgentMuxMessageIdleBoundary }): Promise<import('./agent-message-notification.js').AgentMuxMessageReminderCoverage> {
    return this.withLock(async () => this.messageReminderCoverage(target, opportunity))
  }

  private messageReminderCoverage(target: import('./agent-message-notification.js').AgentMuxMessageReminderTarget,
    opportunity: { sourceRuns: readonly string[]; inputEpoch?: string; automatic?: import('./agent-message-notification.js').AgentMuxAutomaticNotification;
      idle?: import('./agent-message-notification.js').AgentMuxMessageIdleBoundary }): import('./agent-message-notification.js').AgentMuxMessageReminderCoverage {
    const reference = this.messageReference(target.messageId)
    if (!reference || reference.recipient_id !== target.agentSessionId || reference.reply_to !== target.sourceMessageId)
      return 'unconfirmed'
    if (reference.delivery_mode !== 'reference' || reference.inbox_only === 1) return 'independent'
    const settlement = this.referenceSettlement(target.messageId)
    // A recipient declaration does not sign a business owner's collection.
    if (settlement) return settlement.handled_at === null ? 'covered' : 'independent'
    if (Number(reference.message_sequence) <= this.restoredInputFrontier()) return 'unconfirmed'

    const notice = typeof reference.notification_id === 'string' ? this.notification(reference.notification_id) : undefined
    const sourceQualified = (reference.input_epoch ?? undefined) === opportunity.inputEpoch &&
      opportunity.sourceRuns.includes(String(reference.run_id))
    if (notice?.futureIntent && notice.notificationId === target.operationId && notice.key.expectedRun.runId === target.runId)
      return 'available'
    // A current, explicitly addressed notice can cover a historical message.
    if (notice && (notice.key.expectedRun.runId === target.runId || sourceQualified) && notice.state !== 'not-applied')
      return 'covered'
    if (!sourceQualified) return 'available'
    if (opportunity.automatic === undefined) return 'unconfirmed'
    if (opportunity.automatic !== 'idle-queue') return 'available'
    const idle = opportunity.idle
    if (!idle) return 'covered'

    initializeMessageEventIndex(this.db)
    const refused = this.db.prepare(`SELECT 1
      FROM message_event_positions position INDEXED BY message_event_by_message
      JOIN records result ON result.sequence=position.event_sequence
      JOIN a2a_notifications notice ON notice.notification_id=json_extract(result.json,'$.notificationId')
      JOIN records original ON original.sequence=notice.original_sequence
      WHERE position.participant_id=? AND position.message_id=? AND notice.run_id=?
      AND json_extract(result.json,'$.kind')='a2a-notification-result'
      AND json_extract(result.json,'$.state')='not-applied'
      AND json_extract(original.json,'$.notification.mode')='idle'
      AND json_extract(original.json,'$.notification.idle.inputByte')=?
      AND json_extract(original.json,'$.notification.idle.completionId') IS ?
      AND json_extract(original.json,'$.notification.idle.nativeEvidence.sourceId') IS ?
      AND json_extract(original.json,'$.notification.idle.nativeEvidence.id') IS ?
      LIMIT 1`).get(target.agentSessionId, target.messageId, target.runId, idle.inputByte, idle.completionId ?? null,
        idle.nativeEvidence?.sourceId ?? null, idle.nativeEvidence?.id ?? null)
    return refused ? 'available' : 'covered'
  }

  /** The notification path never materializes an original body or preview. */
  private messageReference(messageId: string) {
    const row = this.db.prepare(`SELECT json_extract(original.json, '$.envelope.senderSessionId') AS sender_id,
      json_extract(original.json, '$.envelope.recipientSessionId') AS recipient_id,
      json_extract(original.json, '$.envelope.recipientRunId') AS run_id,
      json_extract(original.json, '$.envelope.recipientInputEpoch') AS input_epoch,
      json_extract(original.json, '$.envelope.replyTo') AS reply_to,
      json_extract(original.json, '$.envelope.recipientRuntimeId') AS recipient_runtime,
      COALESCE(json_type(original.json, '$.envelope.application'), json_type(original.json, '$.envelope.channelQuote')) AS application_kind,
      json_extract(original.json, '$.deliveryMode') AS delivery_mode, json_extract(original.json, '$.inboxOnly') AS inbox_only,
      m.message_sequence, position.notification_id, position.submitted FROM messages m
      JOIN records original ON original.sequence=m.message_sequence
      LEFT JOIN a2a_message_notifications position ON position.message_id=m.message_id WHERE m.message_id=?`).get(messageId)
    return row
  }

  // Retire only the derived idle position. Keep originals, submissions and unresolved owners intact.
  private removeSettledPosition(id: string): void {
    this.db.prepare(`DELETE FROM a2a_message_notifications WHERE message_id=? AND submitted=0 AND notification_id IS NULL
      AND EXISTS (SELECT 1 FROM a2a_settled_references WHERE message_id=?)`).run(id, id)
  }

  private applyNotificationRecord(record: Extract<JournalRecord, { kind: 'a2a-notification' | 'a2a-notification-result' }>): void {
    if (record.at !== undefined) finiteTimestamp(record.at, 'Notification journal time')
    initializeMessageNotificationReferenceIndex(this.db)
    if (record.kind === 'a2a-notification') {
      const notice = validateMessageNotification(record.notification)
      if (notice.state !== 'pending' || notice.reason !== undefined) throw new AgentMuxError('A new notification must retain an unsubmitted intent.', 'INVALID_A2A_NOTIFICATION')
      const references = notice.messageIds.map(messageId => {
        const original = this.messageReference(messageId)
        if (original?.inbox_only === 1) throw new AgentMuxError(
          'This original message was approved for Inbox custody only. Read the original body in Inbox.', 'A2A_MESSAGE_INBOX_ONLY')
        if (!original || original.delivery_mode !== 'reference' || original.recipient_id !== notice.key.agentSessionId ||
            typeof original.sender_id !== 'string' ||
            notice.mode === 'idle' && (original.notification_id !== null || original.submitted !== 0)) throw new AgentMuxError(
          'The original Inbox reference is already assigned or belongs to another recipient.', 'A2A_NOTIFICATION_CONFLICT')
        return { senderSessionId: String(original.sender_id), messageId }
      })
      // The journal owns the references; retained reading wire need not match today's formatter.
      const reading = parseAgentMuxMessagePrefix(notice.wire)
      const observationRow = notice.moteObservation && this.db.prepare('SELECT r.json FROM mote_input_observations m JOIN records r ON r.sequence=m.state_sequence WHERE m.id=?').get(notice.moteObservation.id)
      const observation = observationRow ? (JSON.parse(String(observationRow.json)) as Extract<JournalRecord, {kind:'mote-input-observation'}>).observation : null
      if (notice.moteObservation ? !observation?.binding || observation.binding.primary.hostId !== 'local' ||
          observation.binding.primary.agentSessionId !== notice.key.agentSessionId || notice.mode !== 'idle' ||
          !moteInputNoticeWireMatches(notice.wire, observation, notice.moteObservation.phase)
        : reading?.kind !== 'references' || reading.declaredContexts?.length ||
          reading.references.length !== references.length ||
          reading.references.some((reference, index) => reference.declaredAgentSessionId !== references[index]!.senderSessionId ||
            reference.declaredMessageId !== references[index]!.messageId)) throw new AgentMuxError(
        'Notification wire must contain exactly its original references.', 'INVALID_A2A_NOTIFICATION')
      this.db.prepare('INSERT INTO a2a_notifications (notification_id, recipient_id, run_id, original_sequence, active) VALUES (?, ?, ?, ?, ?)')
        .run(notice.notificationId, notice.key.agentSessionId, notice.key.expectedRun.runId, record.sequence, notice.mode === 'idle' && !notice.futureIntent ? 1 : 0)
      const link = this.db.prepare('INSERT OR IGNORE INTO a2a_unresolved_notification_references VALUES (?, ?, ?)')
      for (const id of notice.messageIds) link.run(id, notice.notificationId, record.sequence)
      // A new explicit action may address a MID whose automatic position was retired.
      if (notice.mode === 'steer') {
        const restore = this.db.prepare(`INSERT OR IGNORE INTO a2a_message_notifications (message_id, recipient_id, run_id, message_sequence, input_epoch)
          SELECT m.message_id, m.recipient_id, json_extract(r.json,'$.envelope.recipientRunId'), m.message_sequence,
            COALESCE(json_extract(r.json,'$.envelope.recipientInputEpoch'),'')
          FROM messages m JOIN records r ON r.sequence=m.message_sequence WHERE m.message_id=?`)
        for (const id of notice.messageIds) restore.run(id)
      }
      const assign = this.db.prepare('UPDATE a2a_message_notifications SET notification_id=? WHERE message_id=? AND notification_id IS NULL AND submitted=0')
      for (const id of notice.messageIds) assign.run(notice.notificationId, id)
      return
    }
    const current = this.notification(nonEmpty(record.notificationId, 'Notification ID'))
    if (!current || !['submitted', 'unconfirmed', 'not-applied'].includes(record.state) ||
        current.state === 'submitted' || current.state === 'not-applied' || record.reason !== undefined && typeof record.reason !== 'string') throw new AgentMuxError(
      'The original notification outcome cannot be replaced.', 'A2A_NOTIFICATION_CONFLICT')
    this.db.prepare('UPDATE a2a_notifications SET result_sequence=?, active=? WHERE notification_id=?')
      .run(record.sequence, current.mode === 'idle' && !current.futureIntent && record.state === 'unconfirmed' ? 1 : 0, record.notificationId)
    if (record.state === 'submitted') {
      if (current.mode === 'idle') this.db.prepare('UPDATE a2a_message_notifications SET submitted=1 WHERE notification_id=?').run(record.notificationId)
      else {
        const submitted = this.db.prepare('UPDATE a2a_message_notifications SET submitted=1, notification_id=? WHERE message_id=?')
        for (const id of current.messageIds) submitted.run(record.notificationId, id)
      }
    }
    else if (record.state === 'not-applied') {
      // A refused coordination attempt makes its observation outstanding again for its owner.
      if (current.moteObservation) this.db.prepare('UPDATE mote_input_observations SET active=1 WHERE id=?').run(current.moteObservation.id)
      if (current.idle && record.reason && !record.reselected) this.db.prepare(`INSERT OR REPLACE INTO a2a_pending_notice_failures
        SELECT message_sequence, ? FROM a2a_message_notifications m
        WHERE notification_id=? AND submitted=0
        AND NOT EXISTS (SELECT 1 FROM a2a_settled_references s WHERE s.message_id=m.message_id)`)
        .run(record.sequence, record.notificationId)
      // A second explicit action may still own unknown input over these same references.
      // Follow only this exact MID's unfinished original references, never terminal history.
      const retain = this.db.prepare(`UPDATE a2a_message_notifications SET notification_id=(
        SELECT refs.notification_id FROM a2a_unresolved_notification_references refs
        WHERE refs.message_id=a2a_message_notifications.message_id AND refs.notification_id<>?
        ORDER BY refs.original_sequence LIMIT 1) WHERE notification_id=? AND submitted=0`)
      retain.run(record.notificationId, record.notificationId)
      for (const id of current.messageIds) this.removeSettledPosition(id)
    }
  }

  /** Only unfinished participants, not historical messages or unrelated Sessions. */
  async pendingNotificationRecipients(): Promise<readonly string[]> {
    return this.withLock(async () => {this.restoredInputFrontier();return this.db.prepare(`SELECT recipient_id FROM a2a_message_notifications
      WHERE submitted=0 AND notification_id IS NULL AND message_id NOT IN (SELECT message_id FROM a2a_settled_references)
      AND message_sequence>(SELECT COALESCE(MAX(frontier),0) FROM restoration_holds) UNION SELECT recipient_id FROM a2a_notifications WHERE active=1 AND original_sequence>(SELECT COALESCE(MAX(frontier),0) FROM restoration_holds)`).all()
      .map(row => String(row.recipient_id))})
  }

  async hasPendingNotification(agentSessionId: string, completedSourceMessageId?: string): Promise<boolean> {
    return this.withLock(async () => this.pendingNotification(agentSessionId, completedSourceMessageId))
  }

  private pendingNotification(agentSessionId: string, completedSourceMessageId?: string): boolean {
    this.restoredInputFrontier()
    return Boolean(this.db.prepare(`SELECT 1 FROM a2a_message_notifications WHERE recipient_id=? AND submitted=0
        AND (message_id IS NOT ? OR notification_id IS NOT NULL)
        AND (notification_id IS NOT NULL OR message_id NOT IN (SELECT message_id FROM a2a_settled_references))
        AND message_sequence>(SELECT COALESCE(MAX(frontier),0) FROM restoration_holds)
        UNION ALL SELECT 1 FROM a2a_notifications WHERE recipient_id=? AND active=1
        AND original_sequence>(SELECT COALESCE(MAX(frontier),0) FROM restoration_holds) LIMIT 1`)
      .get(agentSessionId, completedSourceMessageId ?? null, agentSessionId))
  }

  private closeoutInputCut(agentSessionId: string) {
    return { incarnation: String(this.db.prepare('SELECT incarnation FROM metadata').get()!.incarnation),
      throughSequence: Number(this.db.prepare('SELECT COALESCE(MAX(control_sequence),0) AS n FROM input_intents WHERE recipient_id=?').get(agentSessionId)!.n),
      restorationFrontier: this.restoredInputFrontier() }
  }

  async readCloseoutInputCut(agentSessionId: string) {
    return await this.withLock(async () => this.closeoutInputCut(agentSessionId))
  }

  /** The existing writer admission orders a saved input and this exact durable Stop reservation. */
  async admitCloseoutStop<T>(agentSessionId: string, runId: string, sourceMessageId: string, cut: Awaited<ReturnType<DurableAgentMuxMessageQueue['readCloseoutInputCut']>>,
    reserve: () => Promise<T>): Promise<T> {
    return await this.withLock(async () => {
      const directMessage = this.db.prepare(`SELECT 1 FROM messages m JOIN records r ON r.sequence=m.message_sequence
        WHERE m.recipient_id=? AND m.delivery_sequence IS NULL AND m.message_id<>?
        AND json_extract(r.json,'$.envelope.recipientRunId')=? AND json_extract(r.json,'$.deliveryMode') IS NULL LIMIT 1`)
        .get(agentSessionId, sourceMessageId, runId)
      if (directMessage || this.pendingNotification(agentSessionId, sourceMessageId)) throw new AgentMuxError(
        'Original input is pending. The Run and its input are retained.', 'AGENT_CLOSEOUT_INPUT_PENDING')
      if (!isDeepStrictEqual(this.closeoutInputCut(agentSessionId), cut)) throw new AgentMuxError(
        'The original input journal changed before Stop admission. The Run is retained.', 'AGENT_CLOSEOUT_INPUT_UNCONFIRMED')
      return await reserve()
    })
  }

  /** Seek the latest untouched position per source Run, including a semantic resume chain. */
  async pendingNotificationPosition(agentSessionId: string, sourceRuns: readonly string[], inputEpoch?: string): Promise<number> {
    return this.withLock(async () => {
      const frontier = this.restoredInputFrontier()
      return Number(this.db.prepare(`SELECT COALESCE(MAX((
        SELECT message_sequence FROM a2a_message_notifications
        WHERE recipient_id=? AND run_id=source.value AND input_epoch=? AND message_sequence>?
          AND submitted=0 AND notification_id IS NULL
          AND message_id NOT IN (SELECT message_id FROM a2a_settled_references)
          AND NOT EXISTS (SELECT 1 FROM a2a_unresolved_notification_references refs WHERE refs.message_id=a2a_message_notifications.message_id)
        ORDER BY message_sequence DESC LIMIT 1
      )),0) AS position FROM json_each(?) source`).get(agentSessionId, inputEpoch ?? '', frontier, JSON.stringify(sourceRuns))!.position)
    })
  }

  /** Skip whole (Run, epoch) ranges. A no-gap diagnostic must not visit every eligible MID. */
  async excludedNotificationPosition(agentSessionId: string, sourceRuns: readonly string[], inputEpoch?: string): Promise<number> {
    return this.withLock(async () => {
      const frontier = this.restoredInputFrontier()
      // Separate seeks avoid SQLite reading a whole Run for a tuple comparison.
      return Number(this.db.prepare(`WITH RECURSIVE groups(first_sequence) AS (
        SELECT (SELECT message_sequence FROM a2a_message_notifications
          WHERE recipient_id=:recipient AND submitted=0 AND notification_id IS NULL ORDER BY run_id, input_epoch LIMIT 1)
        UNION ALL
        SELECT COALESCE(
          (SELECT message_sequence FROM a2a_message_notifications
            WHERE recipient_id=:recipient AND run_id=prior.run_id AND input_epoch>prior.input_epoch
              AND submitted=0 AND notification_id IS NULL ORDER BY input_epoch LIMIT 1),
          (SELECT message_sequence FROM a2a_message_notifications
            WHERE recipient_id=:recipient AND run_id>prior.run_id
              AND submitted=0 AND notification_id IS NULL ORDER BY run_id, input_epoch LIMIT 1))
        FROM groups JOIN a2a_message_notifications prior ON prior.message_sequence=groups.first_sequence
      )
      SELECT COALESCE(MAX((
        SELECT message_sequence FROM a2a_message_notifications
        WHERE recipient_id=:recipient AND run_id=scope.run_id AND input_epoch=scope.input_epoch AND message_sequence>:frontier
          AND submitted=0 AND notification_id IS NULL
          AND message_id NOT IN (SELECT message_id FROM a2a_settled_references)
          AND NOT EXISTS (SELECT 1 FROM a2a_unresolved_notification_references refs WHERE refs.message_id=a2a_message_notifications.message_id)
        ORDER BY message_sequence DESC LIMIT 1
      )),0) AS position FROM groups JOIN a2a_message_notifications scope ON scope.message_sequence=groups.first_sequence
      WHERE scope.run_id NOT IN (SELECT value FROM json_each(:runs)) OR scope.input_epoch<>:epoch`)
        .get({ ':recipient': agentSessionId, ':frontier': frontier, ':runs': JSON.stringify(sourceRuns), ':epoch': inputEpoch ?? '' })!.position)
    })
  }

  /** Explicit user notification also resolves IDs without loading opaque original bodies. */
  async readNotificationMessages(messageIds: readonly string[]): Promise<({
    messageId: string; senderSessionId: string; recipientSessionId: string; recipientRunId: string
    // Raw journal projection. Only the exact 'reference' value authorizes a notification.
    deliveryMode: string | number | bigint | Uint8Array<ArrayBuffer> | null | undefined
  } | null)[]> {
    return this.withLock(async () => messageIds.map(messageId => {
      const original = this.messageReference(nonEmpty(messageId, 'Original message ID'))
      return original ? { messageId, senderSessionId: String(original.sender_id), recipientSessionId: String(original.recipient_id),
        recipientRunId: String(original.run_id), deliveryMode: original.delivery_mode } : null
    }))
  }

  async readNotification(notificationId: string): Promise<AgentMuxMessageNotification | null> {
    return this.withLock(async () => this.notification(nonEmpty(notificationId, 'Notification ID')) ?? null)
  }

  /** Each attempt has its own original key; an existing attempt is returned, never replaced. */
  async prepareMoteInputNotification(id: string, phase: MoteInputNoticePhase, attempt: number, condition: AgentPromptCondition,
    idle: NonNullable<AgentMuxMessageNotification['idle']>): Promise<AgentMuxMessageNotification> {
    return this.withLock(async () => {
      const row = this.db.prepare('SELECT m.state_sequence,r.json FROM mote_input_observations m JOIN records r ON r.sequence=m.state_sequence WHERE m.id=?').get(id)
      if (!row) throw new AgentMuxError('The original Mote input observation is unavailable.', 'MOTE_INPUT_OBSERVATION_UNCONFIRMED')
      const observation = parseMoteInputObservation((JSON.parse(String(row.json)) as Extract<JournalRecord, {kind:'mote-input-observation'}>).observation)
      const notificationId = moteInputNoticeId(id, phase, attempt)
      const existing = this.notification(notificationId)
      if (Number(row.state_sequence) <= this.restoredInputFrontier()) this.refuseRestoredInput()
      if (existing) return existing
      if (!observation.binding || observation.binding.primary.hostId !== 'local') throw new AgentMuxError('The original primary input owner is unavailable here.', 'MOTE_INPUT_OBSERVATION_UNCONFIRMED')
      if (phase === 'result' ? !observation.result : !['admitted','terminal-confirmed'].includes(observation.input)) throw new AgentMuxError('The original input or result is not confirmed.', 'MOTE_INPUT_OBSERVATION_UNCONFIRMED')
      const notice: AgentMuxMessageNotification = { notificationId, key: {kind:'prompt', agentSessionId:observation.binding.primary.agentSessionId,
        expectedRun:condition.expectedRun, submissionId:notificationId}, condition, idle, mode:'idle', state:'pending', messageIds:[],
        moteObservation:{id,phase}, wire:moteInputNoticeWire(observation,phase) }
      if (!isDeepStrictEqual(this.inputOwnerKey(notice.key), notice.key) || this.db.prepare('SELECT 1 FROM input_intents WHERE input_id=?').get(agentInputJournalKey(notice.key))) throw new AgentMuxError('Another original input owns this notification operation.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      await this.assertNewInputRun?.(notice.key.agentSessionId, notice.key.expectedRun.runId)
      await this.appendRecord({kind:'a2a-notification', sequence:this.nextSequence, notification:notice, at:Date.now()})
      return this.notification(notificationId)!
    }, true)
  }

  /** Freeze the bounded original reference set atomically, before entering the Input owner. */
  async prepareNotification(input: { notificationId: string; agentSessionId: string; condition: AgentPromptCondition;
    idle?: AgentMuxMessageNotification['idle']; turnEnd?: AgentMuxMessageNotification['turnEnd']; messageIds?: readonly string[]; sourceRuns?: readonly string[];
    originalInputAbsent?: () => Promise<boolean> }): Promise<AgentMuxMessageNotification | null> {
    return this.withLock(async () => {
      const condition = validateAgentPromptCondition(input.condition)
      const existing = this.notification(input.notificationId)
      if (existing) {
        if (Number(this.db.prepare('SELECT original_sequence FROM a2a_notifications WHERE notification_id=?').get(input.notificationId)!.original_sequence) <= this.restoredInputFrontier()) this.refuseRestoredInput()
        if (existing.key.agentSessionId !== input.agentSessionId || existing.key.expectedRun.runId !== condition.expectedRun.runId ||
            input.messageIds && !isDeepStrictEqual(existing.messageIds, input.messageIds)) throw new AgentMuxError('This notification operation already names another target or reference set.', 'A2A_NOTIFICATION_CONFLICT')
        return existing
      }
      const frontier = this.restoredInputFrontier()
      const positions = input.messageIds ? input.messageIds.map(id => ({ message_id: id })) : this.db.prepare(`SELECT message_id FROM a2a_message_notifications
        WHERE recipient_id=? AND run_id IN (SELECT value FROM json_each(?)) AND submitted=0 AND notification_id IS NULL
        AND message_id NOT IN (SELECT message_id FROM a2a_settled_references)
        AND input_epoch=? AND message_sequence>?
        AND NOT EXISTS (SELECT 1 FROM a2a_unresolved_notification_references refs WHERE refs.message_id=a2a_message_notifications.message_id)
        ORDER BY message_sequence LIMIT 100`)
        .all(input.agentSessionId, JSON.stringify(input.sourceRuns ?? [condition.expectedRun.runId]), condition.inputEpoch ?? '', frontier)
      if (!positions.length) {
        // A turn-end decision only carries new references; it never answers with an earlier notice's wire.
        if (input.turnEnd) return null
        const active = this.db.prepare(`SELECT n.notification_id FROM a2a_notifications n JOIN records original ON original.sequence=n.original_sequence
          WHERE n.recipient_id=? AND n.run_id=? AND n.active=1 AND n.original_sequence>? AND json_extract(original.json, '$.notification.mode')='idle' ORDER BY n.original_sequence LIMIT 1`)
          .get(input.agentSessionId, condition.expectedRun.runId, frontier)
        return active ? this.notification(String(active.notification_id))! : null
      }
      const references: Parameters<typeof renderAgentMuxMessageReferences>[0][number][] = []
      let wire = ''
      for (const position of positions) {
        const original = this.messageReference(String(position.message_id))
        if (original && Number(original.message_sequence) <= frontier) this.refuseRestoredInput()
        if (!original || typeof original.sender_id !== 'string') throw new AgentMuxError('An original peer message is required.', 'MESSAGE_NOT_FOUND')
        if(!input.messageIds && (original.input_epoch??undefined)!==condition.inputEpoch)this.refuseRestoredInput()
        const candidate = { senderSessionId: original.sender_id, messageId: String(position.message_id) }
        const candidateWire = renderAgentMuxMessageReferences([...references, candidate], AGENTMUX_A2A_REFERENCE_REMINDER)
        let selectedWire = candidateWire
        // Optional guidance must not displace one otherwise deliverable reference.
        if (references.length === 0 && Buffer.byteLength(candidateWire) > MAX_A2A_NOTIFICATION_BYTES) {
          const referenceWire = renderAgentMuxMessageReferences([candidate])
          if (Buffer.byteLength(referenceWire) <= MAX_A2A_NOTIFICATION_BYTES) selectedWire = referenceWire
        }
        if (Buffer.byteLength(selectedWire) > MAX_A2A_NOTIFICATION_BYTES) {
          if (input.messageIds) throw new AgentMuxError('The selected reference set exceeds the notification byte budget. Select fewer original MIDs.', 'INVALID_A2A_NOTIFICATION')
          break
        }
        references.push(candidate); wire = selectedWire
      }
      const notice: AgentMuxMessageNotification = { notificationId: input.notificationId,
        key: { kind: 'prompt', agentSessionId: input.agentSessionId, expectedRun: condition.expectedRun, submissionId: input.notificationId },
        messageIds: references.map(reference => reference.messageId), wire, condition,
        mode: input.idle || input.turnEnd ? 'idle' : 'steer', ...(input.idle ? { idle: input.idle } : {}),
        ...(input.turnEnd ? { turnEnd: input.turnEnd } : {}), state: 'pending' }
      if (!isDeepStrictEqual(this.inputOwnerKey(notice.key), notice.key) ||
          this.db.prepare('SELECT 1 FROM input_intents WHERE input_id=?').get(agentInputJournalKey(notice.key)) ||
          input.originalInputAbsent && !await input.originalInputAbsent()) throw new AgentMuxError(
        'Another original input already owns this notification operation ID.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      await this.assertNewInputRun?.(notice.key.agentSessionId, notice.key.expectedRun.runId)
      await this.appendRecord({ kind: 'a2a-notification', sequence: this.nextSequence, notification: notice, at: Date.now() })
      return this.notification(input.notificationId)!
    }, true)
  }

  async prepareFutureMessageReminder(target: import('./agent-message-notification.js').AgentMuxMessageReminderTarget,
    input: { operationId: string; condition: AgentPromptCondition; intent: NonNullable<AgentMuxMessageNotification['futureIntent']> },
    opportunity: Parameters<DurableAgentMuxMessageQueue['readMessageReminderCoverage']>[1]): Promise<AgentMuxMessageNotification | 'covered' | 'independent' | 'unconfirmed'> {
    return this.withLock(async () => {
      const coverage = this.messageReminderCoverage(target, opportunity)
      if (coverage !== 'available') return coverage
      const existing = this.notification(input.operationId)
      if (existing) {
        if (!isDeepStrictEqual(existing.futureIntent, input.intent) || existing.key.expectedRun.runId !== target.runId ||
            existing.key.agentSessionId !== target.agentSessionId || !isDeepStrictEqual(existing.messageIds, [target.messageId]))
          throw new AgentMuxError('The saved reminder belongs to another input.', 'A2A_NOTIFICATION_CONFLICT')
        return existing
      }
      const reference = this.messageReference(target.messageId)!
      const unresolved = this.db.prepare('SELECT 1 FROM a2a_unresolved_notification_references WHERE message_id=?').get(target.messageId)
      if (unresolved || reference.submitted === 1) return 'covered'
      const key = { kind: 'prompt' as const, agentSessionId: target.agentSessionId,
        expectedRun: { runId: target.runId }, submissionId: input.operationId }
      if (this.input(key)) throw new AgentMuxError('Another input owns this reminder operation.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      await this.assertNewInputRun?.(target.agentSessionId, target.runId)
      const wire = renderAgentMuxMessageReferences([{ senderSessionId: String(reference.sender_id), messageId: target.messageId }])
      const notice: AgentMuxMessageNotification = { notificationId: input.operationId, key, messageIds: [target.messageId], wire,
        condition: input.condition, mode: 'idle', futureIntent: input.intent, state: 'pending' }
      await this.appendRecord({ kind: 'a2a-notification', sequence: this.nextSequence, notification: notice, at: Date.now() })
      return this.notification(input.operationId)!
    }, true)
  }

  /** Only a still unclaimed automatic input may be released. Turn-end admission checks its own callback. */
  private async canReselect(notice: AgentMuxMessageNotification, hasOriginalClaim: (key: AgentPromptInputKey) => Promise<boolean>) {
    return notice.mode === 'idle' && !notice.turnEnd && !notice.futureIntent && !notice.moteObservation &&
      notice.state === 'pending' && !await hasOriginalClaim(notice.key)
  }

  private async releaseForReselection(notificationId: string): Promise<void> {
    await this.appendRecord({ kind: 'a2a-notification-result', sequence: this.nextSequence, notificationId,
      state: 'not-applied', reselected: true, at: Date.now(), reason: 'An original reference was handled before input admission.' })
  }

  /** A previous refusal never authorizes a new attempt at the same idle boundary. */
  async releasedForReselection(notificationId: string): Promise<boolean> {
    return Boolean(await this.readInputSnapshot(async () => this.db.prepare(`SELECT 1 FROM a2a_notifications n
      JOIN records result ON result.sequence=n.result_sequence WHERE n.notification_id=?
      AND json_extract(result.json, '$.state')='not-applied' AND json_extract(result.json, '$.reselected')=1`).get(notificationId)))
  }

  private handledReceipt(consumerId: string, operationId: string): AgentMuxInboxHandledReceipt | null {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='a2a_handled_operations'").get()) return null
    const row = this.db.prepare(`SELECT r.json FROM a2a_handled_operations h JOIN records r ON r.sequence=h.sequence
      WHERE h.recipient_id=? AND h.operation_id=?`).get(consumerId, operationId)
    return row ? (JSON.parse(String(row.json)) as Extract<JournalRecord, {kind:'a2a-inbox-handled'}>).receipt : null
  }

  async inspectInboxHandled(consumerId: string, operationId: string): Promise<AgentMuxInboxHandledReceipt | null> {
    return this.readInputSnapshot(async () => this.handledReceipt(consumerId, nonEmpty(operationId, 'Handled operation ID')))
  }

  /** Only explicit MIDs. Validate the entire selection before changing any original position. */
  async markInboxHandled(input: AgentMuxDeliveryReader & AgentMuxInboxHandledInput,
    authorize: () => Promise<{ sourceRuns: readonly string[]; inputEpoch?: string; runtimeId?: string }>,
    hasOriginalClaim: (key: AgentPromptInputKey) => Promise<boolean>): Promise<AgentMuxInboxHandledReceipt> {
    const consumerId = nonEmpty(input.consumerId, 'Recipient')
    const readerRun = { runId: nonEmpty(input.readerRun.runId, 'Reader Run') }
    const operationId = nonEmpty(input.operationId, 'Handled operation ID')
    if (!Array.isArray(input.messageIds) || !input.messageIds.length || input.messageIds.length > 100)
      throw new AgentMuxError('Select 1 to 100 original MIDs per operation. Split larger selections.', 'INVALID_A2A_NOTIFICATION')
    const ids = new Set(input.messageIds.map(id => nonEmpty(id, 'Original MID')))
    return this.withLock(async () => {
      const authority = await authorize()
      const incarnation = String(this.db.prepare('SELECT incarnation FROM metadata').get()!.incarnation)
      const prior = this.handledReceipt(consumerId, operationId)
      if (prior) {
        if (prior.readerRun.runId !== readerRun.runId || prior.incarnation !== incarnation ||
            prior.items.length !== ids.size || prior.items.some(item => !ids.has(item.messageId)))
          throw new AgentMuxError('This operation already names a different reader or selection. Inspect its original receipt.', 'A2A_NOTIFICATION_CONFLICT')
        return prior
      }
      const frontier = this.restoredInputFrontier()
      const notices = new Map<string, AgentMuxMessageNotification>()
      // An explicit submission can take over the displayed position while an earlier automatic
      // batch is still frozen. Only unfinished links for this MID can own that batch.
      const automatic = this.db.prepare(`SELECT refs.notification_id FROM a2a_unresolved_notification_references refs
        CROSS JOIN a2a_notifications n ON n.notification_id=refs.notification_id
        WHERE refs.message_id=? AND n.active=1 LIMIT 1`)
      const originals = [...ids].map(messageId => {
        const row = this.messageReference(messageId)
        if (!row || row.recipient_id !== consumerId || row.recipient_runtime !== null && row.recipient_runtime !== authority.runtimeId)
          throw new AgentMuxError('Select only original messages in your own Inbox.', 'MESSAGE_RECIPIENT_MISMATCH')
        const settled = this.referenceSettlement(messageId)
        const notificationId = typeof row.notification_id === 'string' ? row.notification_id : undefined
        const unresolved = row.submitted === 1 ? automatic.get(messageId)?.notification_id : undefined
        const owner = typeof unresolved === 'string' ? unresolved : notificationId
        const notice = owner ? notices.get(owner) ?? this.notification(owner) : undefined
        if (row.delivery_mode !== 'reference' || row.inbox_only === 1 || row.application_kind !== null ||
            settled?.handled_at === null || notice?.futureIntent || notice?.moteObservation ||
            owner && !notice || !settled && row.submitted === null)
          throw new AgentMuxError(`Select ordinary Inbox references only. Omit MID ${messageId} and use its original owner.`, 'INVALID_A2A_NOTIFICATION')
        if (Number(row.message_sequence) <= frontier || (row.input_epoch ?? undefined) !== authority.inputEpoch) this.refuseRestoredInput()
        if (!authority.sourceRuns.includes(String(row.run_id)))
          throw new AgentMuxError('The original Run is outside this reader’s confirmed resume history.', 'MESSAGE_RECIPIENT_MISMATCH')
        if (notice) notices.set(notice.notificationId, notice)
        const pendingId = row.submitted === 1 && unresolved === undefined ? undefined : owner
        return { messageId, row, notificationId, pendingId, first: settled?.handled_at }
      }).sort((a, b) => Number(a.row.message_sequence) - Number(b.row.message_sequence))

      // Never rewrite a frozen wire or supersede a provider claim. Callback handoff has its own locked check.
      const release = new Set<string>()
      for (const notice of notices.values()) {
        if (await this.canReselect(notice, hasOriginalClaim)) release.add(notice.notificationId)
      }
      if (notices.size && !isDeepStrictEqual(authority, await authorize()))
        throw new AgentMuxError('The original reader changed before confirmation. Inspect the original Inbox.', 'MESSAGE_ACK_GENERATION_STALE')
      const at = Date.now()
      for (const { messageId, row, first } of originals) {
        if (typeof first !== 'number') await this.appendRecord({ kind: 'a2a-reference-settled', sequence: this.nextSequence, messageId,
          recipientSessionId: consumerId, sourceMessageId: row.reply_to as string | null, operationId, handledAt: at })
      }
      for (const notificationId of release) await this.releaseForReselection(notificationId)
      // The release may have exposed a separate unresolved explicit input. Freeze what actually
      // survived the transaction, retaining the old ID for a wholly stopped notification.
      const retained = release.size ? this.db.prepare(
        'SELECT notification_id FROM a2a_message_notifications WHERE message_id=? AND submitted=0') : undefined
      const items = originals.map<AgentMuxInboxHandledReceipt['items'][number]>(({ messageId, row, notificationId, pendingId, first }) => {
        const alreadyHandled = typeof first === 'number'
        const pending = pendingId && release.has(pendingId) ? retained?.get(messageId)?.notification_id : pendingId
        const id = typeof pending === 'string' ? pending : notificationId
        return { messageId, handledAt: alreadyHandled ? first : at, alreadyHandled,
          reminder: pending ? 'in-flight' : row.submitted === 1 ? 'submitted' : 'stopped',
          ...(id ? { notificationId: id } : {}) }
      })
      const receipt = { consumerId, operationId, readerRun, incarnation, at, items }
      await this.appendRecord({ kind: 'a2a-inbox-handled', sequence: this.nextSequence, receipt })
      return receipt
    }, true)
  }

  /** An admitted business owner settles just this recipient's original reference. */
  async settleAutomaticReference(input: { messageId: string; recipientSessionId: string; sourceMessageId: string; operationId: string },
    hasOriginalClaim: (key: AgentPromptInputKey) => Promise<boolean>): Promise<boolean> {
    return this.withLock(async () => {
      const original = this.messageReference(input.messageId)
      if (!original || original.recipient_id !== input.recipientSessionId || original.reply_to !== input.sourceMessageId || original.delivery_mode !== 'reference')
        throw new AgentMuxError('The collection does not match this original Inbox reply.', 'MESSAGE_RECIPIENT_MISMATCH')
      if (original.inbox_only === 1 || original.submitted === 1 || this.referenceSettlement(input.messageId)) return false
      await this.appendRecord({ kind: 'a2a-reference-settled', sequence: this.nextSequence, ...input })
      const notice = typeof original.notification_id === 'string' ? this.notification(original.notification_id) : undefined
      if (notice && await this.canReselect(notice, hasOriginalClaim)) {
        await this.releaseForReselection(notice.notificationId)
        return true
      }
      return false
    }, true)
  }

  /** Serialize the original callback handoff with settlement. Its write result is observed separately. */
  async startTurnEndNotification(notificationId: string, start: () => void): Promise<boolean> {
    return this.withLock(async () => {
      const notice = this.notification(notificationId)
      if (!notice?.turnEnd || notice.state !== 'pending') return false
      if (notice.messageIds.some(id => this.referenceSettlement(id))) {
        await this.appendRecord({ kind: 'a2a-notification-result', sequence: this.nextSequence, notificationId,
          state: 'not-applied', reselected: true, at: Date.now(), reason: 'An original reference was handled before callback handoff.' })
        return false
      }
      start()
      return true
    }, true)
  }

  /** Input owner supplies the precise outcome; reading a body never calls this. */
  async recordNotificationResult(notificationId: string, state: Exclude<AgentMuxMessageNotification['state'], 'pending'>,
    reason?: string): Promise<AgentMuxMessageNotification> {
    return this.withLock(async () => {
      const current = this.notification(notificationId)
      if (!current) throw new AgentMuxError('The original notification is not retained.', 'A2A_NOTIFICATION_NOT_FOUND')
      if (current.state === state && current.reason === reason) return current
      await this.appendRecord({ kind: 'a2a-notification-result', sequence: this.nextSequence, notificationId, state, at: Date.now(),
        ...(reason === undefined ? {} : { reason }) })
      return this.notification(notificationId)!
    }, true)
  }

  /** The callback writer and the native queue can report the same handoff in either order. */
  async recordTurnEndNotificationResult(notificationId: string, target: { agentSessionId: string; runId: string },
    state: Exclude<AgentMuxMessageNotification['state'], 'pending'>, reason?: string): Promise<boolean> {
    return this.withLock(async () => {
      const original = this.notification(notificationId)
      if (!original?.turnEnd || original.key.agentSessionId !== target.agentSessionId ||
          original.key.expectedRun.runId !== target.runId || original.state === state ||
          original.state === 'not-applied' || original.state === 'submitted') return false
      await this.appendRecord({ kind: 'a2a-notification-result', sequence: this.nextSequence, notificationId, state,
        at: Date.now(), ...(reason === undefined ? {} : { reason }) })
      return true
    }, true)
  }

  /** Serialize whole-input refusal with the same journal gate used by every future claim. */
  async retireNotificationBeforeInput(notificationId: string, noOriginalClaim: () => Promise<boolean>, reason: string): Promise<boolean> {
    return this.withLock(async () => {
      const notice = this.notification(notificationId)
      if (!notice || notice.state !== 'pending' || !await noOriginalClaim()) return false
      await this.appendRecord({ kind: 'a2a-notification-result', sequence: this.nextSequence, notificationId, state: 'not-applied', reason, at: Date.now() })
      return true
    }, true)
  }

  private input(key: import('./agent-prompt-condition.js').AgentPromptInputKey): AgentInputJournalEntry | undefined {
    const row = this.db.prepare(`SELECT original.json AS original, i.control_sequence, (SELECT incarnation FROM metadata) AS incarnation,
      CASE WHEN i.intent_sequence<>i.control_sequence THEN latest.json END AS latest FROM input_intents i
      JOIN records original ON original.sequence=i.intent_sequence JOIN records latest ON latest.sequence=i.control_sequence
      WHERE i.input_id=?`).get(agentInputJournalKey(key))
    if (!row) return undefined
    const original = decodeMessageJournalRecord(this.db, String(row.original)) as Extract<AgentInputWaitJournalRecord, { kind: 'input-intent' | 'input-submission' }>
    if (!isDeepStrictEqual(original.kind === 'input-submission' ? original.key : original.intent.key, key)) throw new AgentMuxError('Another producer owns this original input identity.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    if (original.kind === 'input-submission') return undefined
    const latest = row.latest === null ? original : decodeMessageJournalRecord(this.db, String(row.latest)) as Extract<AgentInputWaitJournalRecord, { kind: 'input-intent' | 'input-control' }>
    const controlPosition = { queueId: this.queueId, incarnation: String(row.incarnation), sequence: Number(row.control_sequence) }
    return { sequence: original.sequence, controlPosition, recordedAt: original.at, intent: structuredClone(original.intent), control: latest.kind === 'input-intent'
      ? { ref: { key: structuredClone(original.intent.key), waitGeneration: 1 }, state: 'enabled', at: original.at }
      : structuredClone(latest.control) }
  }

  private inputOwnerKey(key: AgentPromptInputKey): AgentPromptInputKey {
    const owner = this.db.prepare(`SELECT json_extract(original.json, '$.intent.key') AS key
      FROM input_delivery_bindings b JOIN input_intents i ON i.input_id=b.input_id
      JOIN records original ON original.sequence=i.intent_sequence WHERE b.delivery_id=?`).get(agentInputJournalKey(key))
    if (!owner) return key
    // The physical index stores only original identities, never another copy of input content or outcome.
    const original = validateAgentPromptInputKey(JSON.parse(String(owner.key)))
    // A physical attempt ID is exclusive, but cannot identify its logical producer on its own.
    try { validateAgentInputDeliveryKey(original, key) }
    catch { throw new AgentMuxError('Another original input owns this delivery.', 'AGENT_PROMPT_OPERATION_CONFLICT') }
    return original
  }

  /** Resolve the original journal owner of an actual delivery, without preparing or dispatching. */
  async resolveInputOwnerKey(value: AgentPromptInputKey): Promise<AgentPromptInputKey> {
    const key = validateAgentPromptInputKey(value)
    return await this.withLock(async () => structuredClone(this.inputOwnerKey(key)))
  }

  /** A confirmed Store claim retires only a discovery hint. Batch it with
   * the next writer. After a crash a leftover hint still needs a fresh claim check. */
  retireInputHandoff(ref: AgentInputWaitRef, gateId: string): void {
    const id = agentInputJournalKey(ref.key)
    if (this.retiredHandoffs.size < 256 || this.retiredHandoffs.has(id)) {
      this.retiredHandoffs.set(id, { generation: ref.waitGeneration, gateId })
    }
  }

  /** Only this recipient's restorable local inputs, or a bounded cold-start page across recipients. */
  async readRestorablePromptInputs(afterSequence = 0, limit = 100, agentSessionId?: string, includeHandoffs = false):
    Promise<Array<AgentInputJournalEntry & { handoffFrom?: AgentInputJournalCut }>> {
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new AgentMuxError(
      'Input recovery requires a finite original sequence and a page of at most 100 waiting inputs.', 'INVALID_AGENT_INPUT_CONTROL')
    if (agentSessionId !== undefined) nonEmpty(agentSessionId, 'Input recipient')
    return await this.withLock(async () => {
      // Seek both lists past the same original cut before reading any payloads.
      // A stale hint must agree with the original input and its current gate.
      const candidates = (gate: boolean) => `SELECT w.intent_sequence AS position, w.input_id, w.recipient_id,
        ${gate ? 'w.gate_sequence, w.generation, w.gate_id' : 'NULL AS gate_sequence, NULL AS generation, NULL AS gate_id'},
        json_extract(original.json, '$.intent.key') AS key
        FROM ${gate ? 'input_pending_handoffs' : 'input_waiting'} w
        CROSS JOIN records original ON original.sequence=w.intent_sequence
        WHERE w.intent_sequence>max(?, (SELECT COALESCE(MAX(frontier),0) FROM restoration_holds)) ${agentSessionId === undefined ? '' : 'AND w.recipient_id=?'}`
      const page = this.db.prepare(`${candidates(false)}${includeHandoffs ? ' UNION ALL ' + candidates(true) : ''}
        ORDER BY position LIMIT ?`)
      const entries: Array<AgentInputJournalEntry & { handoffFrom?: AgentInputJournalCut }> = []
      while (entries.length < limit) {
        const bounds = agentSessionId === undefined ? [afterSequence] : [afterSequence, agentSessionId]
        const remaining = limit - entries.length
        const rows = page.all(...bounds, ...(includeHandoffs ? bounds : []), remaining)
        for (const row of rows) {
          afterSequence = Number(row.position)
          const key = validateAgentPromptInputKey(JSON.parse(String(row.key)))
          if (row.input_id !== agentInputJournalKey(key) || row.recipient_id !== key.agentSessionId) continue
          const current = this.input(key)
          if (!current || current.sequence !== afterSequence || !isRestorableLocalPromptInput(current.intent)) continue
          const { control, controlPosition } = current
          if (!isDeepStrictEqual(control.ref.key, key)) continue
          if (row.gate_sequence === null) {
            if (control.state === 'enabled') entries.push(current)
          } else if (controlPosition && controlPosition.sequence === row.gate_sequence &&
              control.ref.waitGeneration === row.generation && control.gateId === row.gate_id &&
              control.handoff?.carrier.kind !== 'launch' && this.handoffCurrent(current, controlPosition)) {
            entries.push({ ...current, handoffFrom: controlPosition })
          }
        }
        if (rows.length < remaining) break
      }
      return entries
    })
  }

  private updateInputWaitingIndex(intent: AgentInputJournalIntent, sequence: number, state: AgentInputWaitControl['state']): void {
    if (isRestorableLocalPromptInput(intent) && state === 'enabled') {
      this.db.prepare('INSERT OR IGNORE INTO input_waiting VALUES (?, ?, ?)').run(agentInputJournalKey(intent.key), intent.key.agentSessionId, sequence)
    } else this.db.prepare('DELETE FROM input_waiting WHERE input_id=?').run(agentInputJournalKey(intent.key))
  }

  private applyInputRecord(record: AgentInputWaitJournalRecord, origin: 'append' | 'import'): string | undefined {
    // Historical journals may already contain a pending retry and a later
    // intake in the same slot. Retain both facts and refuse the conflicting gate.
    if (origin === 'append' && (record.kind === 'input-intent' || record.kind === 'input-submission')) {
      const key = record.kind === 'input-intent' ? record.intent.key : record.key
      if (this.db.prepare('SELECT 1 FROM input_retry_slots WHERE delivery_id=?').get(agentInputJournalKey(key))) {
        throw new AgentMuxError('An original retry already owns this input identity.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      }
    }
    if (record.kind === 'input-submission') {
      const key = validateAgentPromptInputKey(record.key)
      if (!isDeepStrictEqual(this.inputOwnerKey(key), key)) throw new AgentMuxError(
        'An accepted delivery retains its original controlled input membership.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      finiteTimestamp(record.at, 'Original input acceptance time')
      this.db.prepare('INSERT INTO input_intents VALUES (?, ?, ?, ?)').run(agentInputJournalKey(key), key.agentSessionId, record.sequence, record.sequence)
      return
    }
    if (record.kind === 'input-intent') {
      const intent = record.intent, key = validateAgentPromptInputKey(intent.key)
      if (!isDeepStrictEqual(this.inputOwnerKey(key), key)) throw new AgentMuxError(
        'A resumed delivery cannot create another input owner.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      const admissionIntent = validateAgentPromptAdmissionIntent(intent.admissionIntent)
      if (intent.execution !== 'immediate' || admissionIntent.kind === 'exact-condition' || admissionIntent.expectedRun.runId !== key.expectedRun.runId) {
        throw new AgentMuxError('Controlled input must preserve its explicit direct intent.', 'INVALID_AGENT_INPUT_CONTROL')
      }
      finiteTimestamp(record.at, 'Input acceptance time')
      nonEmpty(intent.environment.providerId, 'Input Provider'); nonEmpty(intent.environment.executorId, 'Input executor')
      if (intent.source.kind === 'prompt') {
        if (key.kind !== 'prompt' || typeof intent.source.prompt !== 'string' ||
            intent.source.agentMuxNote !== undefined && typeof intent.source.agentMuxNote !== 'string' ||
            intent.source.authorHuman !== undefined && typeof intent.source.authorHuman !== 'boolean' ||
            intent.source.backgroundPriority !== undefined && (intent.source.backgroundPriority !== true || intent.source.authorHuman === true || admissionIntent.kind !== 'session-conversation') ||
            intent.source.recoveryAuthorization !== undefined && !isRestorableLocalPromptInput(intent)) {
          throw new AgentMuxError('Original prompt intent is invalid.', 'INVALID_AGENT_INPUT_CONTROL')
        }
        browserInputContextFields(intent.source)
        agentInputContextCaptureProofFields(intent.source)
        if (intent.source.promptWire !== undefined && (typeof intent.source.promptWire !== 'string' || !intent.source.promptWire.trim())) throw new AgentMuxError('Frozen original prompt wire is invalid.', 'INVALID_AGENT_INPUT_CONTROL')
        if (!composeAgentPrompt(intent.source.prompt, intent.source.agentMuxNote, intent.source.inputContext).text.trim()) throw new AgentMuxError('Original prompt intent is empty.', 'INVALID_AGENT_INPUT_CONTROL')
        if (intent.source.sourceChannel !== undefined) normalizeMessageChannel(intent.source.sourceChannel)
        if (intent.source.sourceDevice !== undefined) normalizeOperationDevice(intent.source.sourceDevice)
      } else if (intent.source.kind === 'message') {
        const message = this.message(intent.source.messageId)
        if (key.kind !== 'message' || key.messageId !== intent.source.messageId || !message ||
            message.envelope.operationId !== intent.source.originalControlOperationId ||
            message.envelope.recipientSessionId !== key.agentSessionId || message.envelope.recipientRunId !== key.expectedRun.runId ||
            !isDeepStrictEqual(message.admissionIntent, admissionIntent)) throw new AgentMuxError('Original message intent is invalid.', 'INVALID_AGENT_INPUT_CONTROL')
        if (!messageInputWireMatches(message.envelope, intent.source)) throw new AgentMuxError('Frozen original channel quote wire is invalid.', 'INVALID_AGENT_INPUT_CONTROL')
      } else throw new AgentMuxError('Original input producer is invalid.', 'INVALID_AGENT_INPUT_CONTROL')
      this.db.prepare('INSERT INTO input_intents VALUES (?, ?, ?, ?)').run(agentInputJournalKey(key), key.agentSessionId, record.sequence, record.sequence)
      this.updateInputWaitingIndex(intent, record.sequence, 'enabled')
      return
    }
    const ref = validateAgentInputWaitRef(record.kind === 'input-control' ? record.control.ref : record.receipt.ref)
    const current = this.input(ref.key)
    if (!current) throw new AgentMuxError('Original controlled input is unknown.', 'AGENT_INPUT_NOT_FOUND')
    if (record.kind === 'input-stop') {
      const receipt = record.receipt
      validateAgentInputControlId(receipt.cancelOperationId); finiteTimestamp(receipt.at, 'Input stop time')
      if (!['stopped-before-dispatch', 'observation-stopped', 'already-settled', 'stale-generation'].includes(receipt.outcome)) {
        throw new AgentMuxError('Original input stop outcome is invalid.', 'INVALID_AGENT_INPUT_CONTROL')
      }
      this.db.prepare('INSERT INTO input_stops VALUES (?, ?, ?, ?)').run(agentInputJournalKey(ref.key), ref.waitGeneration, receipt.cancelOperationId, record.sequence)
      return
    }
    const next = record.control, prior = current.control
    if (next.retry) validateAgentInputRetry(ref.key, next.retry)
    finiteTimestamp(next.at, 'Input control time')
    if (!canAppend(inputKeys, prior, next)) throw new AgentMuxError(
      'Original input control generation or state changed.', 'AGENT_INPUT_WAIT_GENERATION_STALE')
    if (next.handoff !== undefined) {
      if (next.state !== 'dispatch-authorized') throw new AgentMuxError('Only an original gate can own carrier preparation.', 'INVALID_AGENT_INPUT_CONTROL')
      parseAgentInputHandoff(next.handoff)
    }
    if (next.state === 'dispatch-authorized') validateAgentInputControlId(next.gateId)
    else if (next.gateId !== undefined) throw new AgentMuxError('Unclaimed input cannot invent a dispatch gate.', 'INVALID_AGENT_INPUT_CONTROL')
    if (next.deliveryKey !== undefined) {
      if (next.state !== 'dispatch-authorized' || next.deliveryKey.attemptId !== next.retry?.attemptId ||
          next.deliveryKey.expectedRun.runId !== ref.key.expectedRun.runId && !this.canBindResumedInput(current.intent)) throw new AgentMuxError(
        'This original input cannot freeze delivery to a resumed Session.', 'INVALID_AGENT_INPUT_CONTROL')
      const key = validateAgentInputDeliveryKey(ref.key, next.deliveryKey)
      const deliveryId = agentInputJournalKey(key), ownerId = agentInputJournalKey(ref.key)
      const existing = this.db.prepare('SELECT input_id FROM input_delivery_bindings WHERE delivery_id=?').get(deliveryId)
      if (existing && existing.input_id !== ownerId || this.db.prepare('SELECT 1 FROM input_intents WHERE input_id=?').get(deliveryId)) throw new AgentMuxError(
        'This delivery already belongs to another original input.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      this.db.prepare('INSERT INTO input_delivery_bindings VALUES (?, ?)').run(deliveryId, ownerId)
    }
    if (next.retry && (prior.state === 'dispatch-authorized' || next.state === 'dispatch-authorized' ||
        prior.ref.waitGeneration !== ref.waitGeneration)) {
      const owner = agentInputJournalKey(ref.key)
      // Reopening a paused retry changes its generation. A real gate turns
      // the reservation into a permanent binding, possibly on a resumed Run.
      this.db.prepare('DELETE FROM input_retry_slots WHERE input_id=?').run(owner)
      if (next.state !== 'dispatch-authorized') {
        this.db.prepare('INSERT INTO input_retry_slots VALUES (?, ?, ?)')
          .run(agentInputJournalKey(agentInputDeliveryKey(next)), owner, ref.waitGeneration)
      }
    }
    const encoded = origin === 'append' ? encodeAppendedWaitingControl(this.db, record) : undefined
    const inputId = agentInputJournalKey(ref.key)
    this.db.prepare('UPDATE input_intents SET control_sequence=? WHERE input_id=?').run(record.sequence, inputId)
    // This writer already maintained the reservation in the same transaction.
    this.db.prepare('DELETE FROM input_retry_changes WHERE input_id=?').run(inputId)
    this.updateInputWaitingIndex(current.intent, current.sequence, next.state)
    if (origin === 'append' && next.state === 'dispatch-authorized' && next.handoff &&
        next.handoff.carrier.kind !== 'launch' && isRestorableLocalPromptInput(current.intent)) {
      this.db.prepare('INSERT INTO input_pending_handoffs VALUES (?, ?, ?, ?, ?, ?)')
        .run(inputId, ref.key.agentSessionId, current.sequence, ref.waitGeneration, record.sequence, next.gateId!)
    }
    return encoded
  }

  /** The original journal preserves SDK content and its platform note separately. */
  async savePromptInput(intent: AgentInputJournalIntent, originalClaimAbsent?: () => Promise<boolean>, requestSignal?: AbortSignal,
    onUnconfirmedCommit?: (entry: AgentInputJournalEntry) => void): Promise<AgentInputJournalEntry | null> {
    let firstAppendFailed = false
    let selected: AgentInputJournalEntry | undefined
    try {
      return await this.withLock(async () => {
        const key = validateAgentPromptInputKey(intent.key), existing = this.input(key)
        if (!isDeepStrictEqual(this.inputOwnerKey(key), key)) throw new AgentMuxError(
          'This delivery belongs to an original controlled input; retain its original waiting reference.', 'AGENT_PROMPT_OPERATION_CONFLICT')
        if (key.kind === 'prompt' && isDeepStrictEqual(this.notification(key.submissionId)?.key, key)) throw new AgentMuxError(
          'This input identity belongs to an original Inbox notification.', 'AGENT_PROMPT_OPERATION_CONFLICT')
        if (existing) {
          if (!isDeepStrictEqual(existing.intent.source, intent.source) || !isDeepStrictEqual(existing.intent.admissionIntent, intent.admissionIntent) || existing.intent.execution !== intent.execution) throw new AgentMuxError('Input identity already names another original content, author or target intent.', 'AGENT_PROMPT_OPERATION_CONFLICT')
          return selected = existing
        }
        if (this.db.prepare('SELECT 1 FROM input_intents WHERE input_id=?').get(agentInputJournalKey(key))) return null
        if (intent.source.kind !== 'prompt') throw new AgentMuxError('Prompt journal requires its original prompt producer.', 'INVALID_AGENT_INPUT_CONTROL')
        if (originalClaimAbsent && !await originalClaimAbsent()) return null
        await this.assertNewInputRun?.(key.agentSessionId, key.expectedRun.runId)
        requestSignal?.throwIfAborted()
        try { await this.appendRecord({ kind: 'input-intent', sequence: this.nextSequence, intent: structuredClone(intent), at: Date.now() }) }
        catch (error) { firstAppendFailed = Boolean(originalClaimAbsent); throw error }
        return selected = this.input(key)!
      }, true, { ...(requestSignal ? { signal: requestSignal } : {}) })
    } catch (error) {
      // SQLite completed the original transaction. The publication fence still
      // needs confirmation before any observer can use this row to dispatch.
      if (selected && error instanceof MessageJournalStorageError && error.storageFailure?.transactionOutcome === 'committed')
        onUnconfirmedCommit?.(selected)
      if (firstAppendFailed) throw firstControlledAppendFailure(error)
      throw error
    }
  }

  /** Called only for a newly accepted original claim. Reopening old claims never backfills rows. */
  async recordInputSubmission(keyValue: AgentPromptInputKey, at: number, dispatched = false): Promise<void> {
    const key = validateAgentPromptInputKey(keyValue)
    const recorded = async () => {
      const owner = this.inputOwnerKey(key)
      if (!isDeepStrictEqual(owner, key)) return true
      const existing = this.db.prepare('SELECT original.json AS json FROM input_intents i JOIN records original ON original.sequence=i.intent_sequence WHERE input_id=?').get(agentInputJournalKey(key))
      if (existing) {
        const original = JSON.parse(String(existing.json)) as Extract<AgentInputWaitJournalRecord, { kind: 'input-intent' | 'input-submission' }>
        if (!isDeepStrictEqual(original.kind === 'input-intent' ? original.intent.key : original.key, key)) throw new AgentMuxError('Another producer owns this original input identity.', 'AGENT_PROMPT_OPERATION_CONFLICT')
        return true
      }
      return false
    }
    // The dispatch gate has already published its intent. Confirm the original
    // key and both syncs under the same mutex without starting another writer.
    // A hint alone never proves membership. Recheck misses in the writer.
    if (dispatched && await this.readInputSnapshot(recorded, undefined, true)) return
    await this.withLock(async () => {
      if (await recorded()) return
      await this.appendRecord({ kind: 'input-submission', sequence: this.nextSequence, key, at })
    }, true)
  }

  /** Exact original input membership; never a scan, notification preparation position or dispatch. */
  async readConversationInputOrigin(keyValue: AgentPromptInputKey): Promise<import('./agent-input-conversation.js').AgentInputJournalCut | null> {
    const key = validateAgentPromptInputKey(keyValue)
    return this.withLock(async () => {
      const row = this.db.prepare('SELECT i.intent_sequence AS sequence, original.json AS json FROM input_intents i JOIN records original ON original.sequence=i.intent_sequence WHERE i.input_id=? AND i.recipient_id=?').get(agentInputJournalKey(key), key.agentSessionId)
      if (!row) return null
      const original = JSON.parse(String(row.json)) as Extract<AgentInputWaitJournalRecord, { kind: 'input-intent' | 'input-submission' }>
      if (!isDeepStrictEqual(original.kind === 'input-intent' ? original.intent.key : original.key, key)) throw new AgentMuxError('Another producer owns this original input membership.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      return { queueId: this.queueId, incarnation: String(this.db.prepare('SELECT incarnation FROM metadata').get()!.incarnation), sequence: Number(row.sequence) }
    })
  }

  /** Bounded recovery of original membership; never dispatches or creates an input. */
  async readConversationInputCut(agentSessionId: string): Promise<import('./agent-input-conversation.js').AgentInputJournalCut> {
    return this.withLock(async () => ({ queueId: this.queueId,
      incarnation: String(this.db.prepare('SELECT incarnation FROM metadata').get()!.incarnation),
      sequence: Number(this.db.prepare('SELECT COALESCE(MAX(intent_sequence),0) AS n FROM input_intents WHERE recipient_id=?').get(agentSessionId)!.n) }))
  }

  async readConversationInputPage(agentSessionId: string, after?: import('./agent-input-conversation.js').AgentInputJournalCut, end?: import('./agent-input-conversation.js').AgentInputJournalCut): Promise<{
    cut: import('./agent-input-conversation.js').AgentInputJournalCut
    items: Array<AgentInputJournalEntry & { recordedAt: number }>
    more: boolean
  }> {
    return this.withLock(async () => {
      const incarnation = String(this.db.prepare('SELECT incarnation FROM metadata').get()!.incarnation)
      const latest = Number(this.db.prepare('SELECT COALESCE(MAX(intent_sequence),0) AS n FROM input_intents WHERE recipient_id=?').get(agentSessionId)!.n)
      const through = end?.sequence ?? latest
      if (end && (end.queueId !== this.queueId || end.incarnation !== incarnation || through > latest))
        throw new AgentMuxError('The original input scan boundary changed.', 'AGENT_INPUT_READ_UNCONFIRMED')
      if (after && (after.queueId !== this.queueId || after.incarnation !== incarnation || after.sequence > through)) throw new AgentMuxError(
        'The original input projection belongs to another journal or recipient position.', 'AGENT_INPUT_READ_UNCONFIRMED')
      const rows = this.db.prepare(`SELECT original.json AS original FROM input_intents i
        JOIN records original ON original.sequence=i.intent_sequence
        WHERE i.recipient_id=? AND i.intent_sequence>? AND i.intent_sequence<=?
        ORDER BY i.intent_sequence LIMIT 101`).all(agentSessionId, after?.sequence ?? 0, through)
      const accepted = rows.slice(0, 100).map(row => JSON.parse(String(row.original)) as Extract<AgentInputWaitJournalRecord, { kind: 'input-intent' | 'input-submission' }>)
      const items = accepted.flatMap(original => original.kind === 'input-intent' && (original.intent.source.kind === 'message' || original.intent.source.kind === 'prompt' && original.intent.source.authorHuman === true)
        ? [{ ...this.input(original.intent.key)!, recordedAt: original.at }] : [])
      const more = rows.length > accepted.length
      return { cut: { queueId: this.queueId, incarnation, sequence: more ? accepted.at(-1)!.sequence : through }, items, more }
    })
  }

  /** A finite changed-key pass over the original journal, not a state/event replay. */
  async readInputChanges(value: AgentInputChangesRead, reauthorize: () => Promise<void>): Promise<AgentInputChangesPage> {
    const input = parseAgentInputChangesRead(value)
    return this.withLock(async () => {
      await reauthorize()
      const source = { queueId: this.queueId, incarnation: String(this.db.prepare('SELECT incarnation FROM metadata').get()!.incarnation) }
      const latest = this.nextSequence - 1, after = input.after ?? input.cursor?.after
      const throughSequence = input.cursor?.throughSequence ?? latest
      if (after && (after.queueId !== source.queueId || after.incarnation !== source.incarnation || after.sequence > latest) || throughSequence > latest) throw new AgentMuxError(
        'The input changes position belongs to another original source. Retain it and reconcile the source before continuing.', 'AGENT_INPUT_CHANGE_SOURCE_CHANGED')
      const limit = input.limit ?? 25
      const rows = after ? this.db.prepare(`SELECT i.control_sequence AS sequence,
        COALESCE(json_extract(original.json, '$.intent.key'), json_extract(original.json, '$.key')) AS key_json
        FROM input_intents i JOIN records original ON original.sequence=i.intent_sequence
        WHERE i.recipient_id=? AND i.control_sequence>? AND i.control_sequence<=?
        ORDER BY i.control_sequence LIMIT ?`).all(input.agentSessionId, after.sequence, throughSequence, limit + 1) : []
      const changes = rows.slice(0, limit).map(row => ({ key: validateAgentPromptInputKey(JSON.parse(String(row.key_json))), controlSequence: Number(row.sequence) }))
      const checkpoint = { ...source, agentSessionId: input.agentSessionId, sequence: throughSequence }
      return parseAgentInputChangesPage({ agentSessionId: input.agentSessionId, source, throughSequence, changes,
        nextCursor: rows.length > limit ? { after: { ...checkpoint, sequence: changes.at(-1)!.controlSequence }, throughSequence } : null,
        checkpoint: rows.length > limit ? null : checkpoint, coverage: 'input-journal-membership-and-control' }, input)
    })
  }

  /** Membership/order are frozen by the cursor; control and admission remain their original owners. */
  async readInputMailbox(value: AgentInputMailboxRead): Promise<{ items: InputMailboxJournalItem[]; cut: { incarnation: string; throughSequence: number }; offset: number; digest?: string; continuation(index: number, offset?: number, digest?: string): string | null }> {
    const input = parseAgentInputMailboxRead(value)
    return this.withLock(async () => {
      const incarnation = String(this.db.prepare('SELECT incarnation FROM metadata').get()!.incarnation)
      let through = Number(this.db.prepare('SELECT COALESCE(MAX(intent_sequence),0) AS n FROM input_intents WHERE recipient_id=?').get(input.agentSessionId)!.n)
      let before = through + 1, offset = 0
      let digest: string | undefined
      if (input.cursor) {
        try {
          const [body, signature, extra] = input.cursor.split('.')
          if (!body || !signature || extra) throw Error()
          const expected = createHmac('sha256', inputMailboxCursorKey).update(body).digest(), actual = Buffer.from(signature, 'base64url')
          if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw Error()
          const cut = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as InputMailboxCursor
          if (cut.queueId !== this.queueId || cut.incarnation !== incarnation || cut.agentSessionId !== input.agentSessionId ||
              !Number.isSafeInteger(cut.through) || cut.through < 0 || cut.through > through ||
              !Number.isSafeInteger(cut.before) || cut.before < 1 || cut.before > cut.through + 1) throw Error()
          if (cut.offset !== undefined && (!Number.isSafeInteger(cut.offset) || cut.offset < 1 || typeof cut.digest !== 'string' || !/^[a-f0-9]{64}$/u.test(cut.digest)) || cut.offset === undefined && cut.digest !== undefined) throw Error()
          through = cut.through; before = cut.before; offset = cut.offset ?? 0; digest = cut.digest
        } catch { throw new AgentMuxError('The input mailbox cursor does not belong to this original journal and recipient.', 'INVALID_AGENT_INPUT_CURSOR') }
      }
      const limit = input.limit ?? 25
      const rows = this.db.prepare(`SELECT original.json AS original FROM input_intents i
        JOIN records original ON original.sequence=i.intent_sequence
        WHERE i.recipient_id=? AND i.intent_sequence<=? AND i.intent_sequence<?
        ORDER BY i.intent_sequence DESC LIMIT ?`).all(input.agentSessionId, through, before, limit + 1)
      const items: InputMailboxJournalItem[] = rows.slice(0, limit).map(row => {
        const original = JSON.parse(String(row.original)) as Extract<AgentInputWaitJournalRecord, { kind: 'input-intent' | 'input-submission' }>
        if (original.kind === 'input-submission') return { kind: 'submission', sequence: original.sequence, recordedAt: original.at, key: original.key }
        const saved = this.input(original.intent.key)!
        const message = saved.intent.source.kind === 'message' ? this.message(saved.intent.source.messageId)! : undefined
        return { kind: 'controlled', sequence: saved.sequence, recordedAt: original.at, intent: saved.intent, control: saved.control, ...(message ? { message: message.envelope, ...(message.sourceChannel ? { sourceChannel: message.sourceChannel } : {}), ...(message.sourceDevice ? { sourceDevice: message.sourceDevice } : {}) } : {}) }
      })
      const continuation = (index: number, offset = 0, digest?: string): string | null => {
        if (index >= items.length && rows.length <= limit) return null
        const before = index < items.length ? items[index]!.sequence + 1 : items.at(-1)!.sequence
        const cut: InputMailboxCursor = { queueId: this.queueId, incarnation, agentSessionId: input.agentSessionId, through, before,
          ...(offset ? { offset, digest: digest! } : {}) }
        const body = Buffer.from(JSON.stringify(cut)).toString('base64url')
        return body + '.' + createHmac('sha256', inputMailboxCursorKey).update(body).digest('base64url')
      }
      return { items, cut: { incarnation, throughSequence: through }, offset, ...(digest ? { digest } : {}), continuation }
    })
  }

  /** Only the original metadata claim runs here; no Provider or Native awaits. */
  async withUncontrolledInputClaim<T>(key: import('./agent-prompt-condition.js').AgentPromptInputKey, claim: () => Promise<T>, originalClaim?: () => Promise<boolean>, expectedNotificationId?: string): Promise<T> {
    return await this.withLock(async () => {
      if (!isDeepStrictEqual(this.inputOwnerKey(key), key)) throw new AgentMuxError(
        'This delivery requires its original controlled input gate.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      const notice = key.kind === 'prompt' ? this.notification(key.submissionId) : undefined
      const sameNotificationKey = notice !== undefined && isDeepStrictEqual(notice.key, key)
      if (expectedNotificationId === undefined ? sameNotificationKey :
          !notice || !sameNotificationKey || expectedNotificationId !== notice.notificationId || notice.state !== 'pending') throw new AgentMuxError(
        'This original notification no longer authorizes a new input claim.', 'A2A_NOTIFICATION_CONFLICT')
      if (this.input(key)) throw new AgentMuxError('The original controlled input requires its journal gate and intent.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      const indexed = this.db.prepare('SELECT 1 FROM input_intents WHERE input_id=?').get(agentInputJournalKey(key))
      if (indexed) {
        if (!originalClaim || !await originalClaim()) throw new AgentMuxError('This accepted original input has no available admission to rejoin. Its recorded identity is retained.', 'AGENT_INPUT_READ_UNCONFIRMED')
      } else await this.assertNewInputRun?.(key.agentSessionId, key.expectedRun.runId, originalClaim)
      return await claim()
    }, true)
  }

  private selectedInput(selector: AgentInputSelector, followOwner = false): AgentInputJournalEntry | null {
    if ('key' in selector) {
      const key = validateAgentPromptInputKey(selector.key)
      return this.input(followOwner ? this.inputOwnerKey(key) : key) ?? null
    }
    const messageId = this.operationMessageId(validateAgentInputControlId(selector.originalControlOperationId))
    if (!messageId) return null
    const message = this.message(messageId)!
    if (!message.envelope.recipientSessionId || !message.envelope.recipientRunId) return null
    return this.input({ kind: 'message', agentSessionId: message.envelope.recipientSessionId,
      expectedRun: { runId: message.envelope.recipientRunId }, messageId }) ?? null
  }

  async inspectInput(selector: AgentInputSelector): Promise<AgentInputJournalEntry | null> {
    return this.readInputSnapshot(async () => this.selectedInput(selector))
  }

  /** Original input membership survives Run retirement. An Inbox reference alone owns no input. */
  async hasInputClaim(query: AgentPromptClaimQuery, signal?: AbortSignal): Promise<boolean> {
    const { agentSessionId } = query, ids = promptClaimIds(query)
    return await this.readInputSnapshot(async () => {
      // agentInputJournalKey stores [Session, Run, ID]. In binary order a closed
      // JSON tuple sorts after all its extensions (']' > ','), even for escaped IDs.
      const end = JSON.stringify([agentSessionId])
      let after = end.slice(0, -1) + ','
      const next = this.db.prepare('SELECT input_id FROM input_intents WHERE input_id>? AND input_id<? ORDER BY input_id LIMIT 1')
      const claims = this.db.prepare(`SELECT i.input_id, coalesce(json_extract(r.json, '$.intent.key'),json_extract(r.json, '$.key')) AS key
        FROM input_intents i LEFT JOIN records r ON r.sequence=i.intent_sequence
        WHERE i.input_id IN (${ids.map(() => '?').join(',')})`)
      for (let row = next.get(after, end); row; row = next.get(after, end)) {
        const [, runId, originalId] = JSON.parse(String(row.input_id))
        if (typeof runId !== 'string' || row.input_id !== JSON.stringify([agentSessionId, runId, originalId]))
          throw new AgentMuxError('The original input location is invalid.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
        after = JSON.stringify([agentSessionId, runId])
        const slots = ids.map(id => JSON.stringify([agentSessionId, runId, id]))
        for (const claim of claims.all(...slots)) {
          const key = validateAgentPromptInputKey(JSON.parse(String(claim.key)))
          if (agentInputJournalKey(key) !== claim.input_id) throw new AgentMuxError(
            'The original input does not match its stored location.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
          if (matchesPromptClaimKey(query, key)) return true
        }
      }
      return false
    }, signal) === true
  }

  async promptSlotUnclaimed(key: Extract<AgentPromptInputKey, { kind: 'prompt' }>, signal?: AbortSignal): Promise<boolean> {
    return await this.readInputSnapshot(async () => !this.inputSlotOccupied(key), signal) === true
  }

  private inputSlotOccupied(key: AgentPromptInputKey, pending?: AgentInputWaitRef) {
    const slot = agentInputJournalKey(key)
    return Boolean(this.db.prepare(`SELECT 1 FROM input_intents WHERE input_id=?
      UNION ALL SELECT 1 FROM input_delivery_bindings WHERE delivery_id=?
      UNION ALL SELECT 1 FROM input_retry_slots WHERE delivery_id=? AND (input_id IS NOT ? OR generation IS NOT ?) LIMIT 1`)
      .get(slot, slot, slot, pending ? agentInputJournalKey(pending.key) : null, pending?.waitGeneration ?? null))
  }

  /** A stop after dispatch leaves the gate itself unchanged. Both speculative
   * preparation and the serialized claim must respect the original observer cut. */
  private handoffCurrent(entry: AgentInputJournalEntry, since: AgentInputJournalCut): boolean {
    const { control, controlPosition } = entry
    if (!controlPosition || control.state !== 'dispatch-authorized' || !control.handoff ||
        since.queueId !== controlPosition.queueId || since.incarnation !== controlPosition.incarnation ||
        !Number.isSafeInteger(since.sequence) || since.sequence < controlPosition.sequence || since.sequence >= this.nextSequence) return false
    return this.lastInputStop(control.ref) <= since.sequence
  }

  private lastInputStop(ref: AgentInputWaitRef): number {
    return Number(this.db.prepare('SELECT sequence FROM input_stops WHERE input_id=? AND generation=? ORDER BY sequence DESC LIMIT 1')
      .get(agentInputJournalKey(ref.key), ref.waitGeneration)?.sequence ?? 0)
  }

  /** A gate can be reobserved without changing its generation or control row.
   * Remember which earlier observer stops this particular snapshot includes. */
  async inspectInputForHandoff(key: AgentPromptInputKey, since?: AgentInputJournalCut) {
    return this.readInputSnapshot(async () => {
      const entry = this.selectedInput({ key })
      if (since && (!entry || !this.handoffCurrent(entry, since))) return undefined
      const lastStop = !since && entry?.control.state === 'dispatch-authorized' ? this.lastInputStop(entry.control.ref) : 0
      return entry?.controlPosition && { entry, through: { ...entry.controlPosition, sequence: this.nextSequence - 1 }, lastStop }
    })
  }

  /** A channel MID locates its original recipient and the exact dispatched attempt.
   * Read both under one journal snapshot, without opening an Inbox or consuming it. */
  async readMessageDispatch(agentSessionId: string, messageId: string, signal?: AbortSignal): Promise<AgentInputWaitControl | null> {
    return this.readInputSnapshot(async () => {
      const original = this.messageReference(messageId)
      if (original?.recipient_id !== agentSessionId || typeof original.run_id !== 'string') return null
      const entry = this.input({ kind: 'message', agentSessionId, messageId, expectedRun: { runId: original.run_id } })
      return entry?.control.state === 'dispatch-authorized' ? entry.control : null
    }, signal)
  }

  /** Exact history projection of an already confirmed member. This read grants no durability or dispatch. */
  async readConversationInput(keyValue: AgentPromptInputKey, signal?: AbortSignal): Promise<{
    entry: AgentInputJournalEntry
    restorationHeld: boolean
    origin: import('./agent-input-conversation.js').AgentInputJournalCut
  } | null> {
    const key = validateAgentPromptInputKey(keyValue)
    return this.readInputSnapshot(async () => {
      const entry = this.selectedInput({ key })
      return entry && { entry, restorationHeld: this.inputRestorationHeld(key), origin: {
        queueId: this.queueId, incarnation: String(this.db.prepare('SELECT incarnation FROM metadata').get()!.incarnation), sequence: entry.sequence } }
    }, signal)
  }

  async inspectInputForIntake(selector: AgentInputSelector): Promise<AgentInputJournalEntry | null> {
    try { return await this.inspectInput(selector) }
    catch (error) {
      if (!(error instanceof MessageJournalStorageError) || !(error.cause instanceof MessageJournalBootstrapPending) &&
          !await hasLegacyMessageJournal(this.path).catch(() => false)) throw error
      return this.withLock(async () => this.selectedInput(selector))
    }
  }

  private async readInputSnapshot<T>(read: () => Promise<T>, signal?: AbortSignal, durableReceipt = false): Promise<T | null> {
    try { return await this.withLock(read, durableReceipt, { snapshot: true, ...(signal ? { signal } : {}) }) }
    catch (error) {
      if (error instanceof AgentMuxError && (error.cause as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' &&
          await messageJournalAbsent(this.path)) return null
      throw error
    }
  }

  /** An exact absence needs no durability confirmation. A visible record can be
   * returned even if its original durability fence is currently unavailable. */
  async observeInput(selector: AgentInputSelector, requireDurability = false): Promise<{ entry: AgentInputJournalEntry; persistence: 'confirmed' | 'observed'; restorationHeld: boolean } | null> {
    return this.readInputSnapshot(async () => {
      const entry = this.selectedInput(selector, true)
      if (!entry) return null
      const restorationHeld = this.inputRestorationHeld(entry.intent.key)
      try {
        await syncMessageJournal(this.path)
        return { entry, restorationHeld, persistence: 'confirmed' as const }
      } catch (error) {
        if (requireDurability) throw storageFailure('journal-confirm', error)
        return { entry, restorationHeld, persistence: 'observed' as const }
      }
    })
  }

  /** The adapter owns SQLite, the shared mutex, sequence allocation and fsync.
   * All writes in one engine command share the original transaction. */
  private inputPersistence(signal?: AbortSignal, recordStop?: (sequence: number) => void): PersistenceAdapter<AgentPromptInputKey, AgentInputWaitReason, AgentInputHandoff, AgentInputJournalEntry> {
    return {
      now: Date.now, newId: mintObjectId,
      transaction: body => this.withLock(() => body({
        read: key => this.input(key),
        occupied: (key, pending) => this.inputSlotOccupied(key, pending),
        readStop: (ref, operationId) => {
          const prior = this.db.prepare('SELECT r.json FROM input_stops s JOIN records r ON r.sequence=s.sequence WHERE s.input_id=? AND s.generation=? AND s.cancel_operation_id=?')
            .get(agentInputJournalKey(ref.key), ref.waitGeneration, operationId)
          if (!prior) return undefined
          const record = JSON.parse(String(prior.json)) as Extract<AgentInputWaitJournalRecord, { kind: 'input-stop' }>
          recordStop?.(record.sequence)
          return record.receipt
        },
        appendControl: control => this.appendInputControl(control),
        appendStop: receipt => {
          const sequence = this.nextSequence
          recordStop?.(sequence)
          return this.appendRecord({ kind: 'input-stop', sequence, receipt })
        }
      }), true, signal ? { signal } : {})
    }
  }

  private inputJournal(signal?: AbortSignal) {
    return new DeliveryJournal(inputKeys, this.inputPersistence(signal))
  }

  private async appendInputControl(control: AgentInputWaitControl): Promise<void> {
    await this.appendRecord({ kind: 'input-control', sequence: this.nextSequence, control })
    const { ref, waiting, at } = control
    // A direct Agent input cannot follow a replacement Run. Publish the pause in
    // the same journal transaction so both mailboxes observe it without polling.
    if (ref.key.kind === 'message' && waiting?.wake === 'explicit-rejoin') {
      const original = this.message(ref.key.messageId)
      if (original?.envelope.sender.kind === 'agent-session' && original.deliveryMode === undefined &&
          original.delivery.state === 'queued' && original.delivery.reason === undefined) {
        await this.appendRecord({ kind: 'delivery-issue', sequence: this.nextSequence, messageId: ref.key.messageId, at,
          reason: 'Direct delivery paused before dispatch on the original Run. It will not move to a new Run. Check the saved Inbox message and any reply before retrying.' })
      }
    }
  }

  async recordInputWaiting(refValue: AgentInputWaitRef, waiting: AgentInputWaitReason,
    observation?: { previous: AgentInputWaitReason; signal: AbortSignal }): Promise<boolean> {
    const ref = validateAgentInputWaitRef(refValue)
    return this.inputJournal().wait(ref, waiting, isDeepStrictEqual, observation
      ? entry => !observation.signal.aborted && isDeepStrictEqual(entry.control.waiting, observation.previous)
      : undefined)
  }

  /** Structural journal eligibility, not a grant: Core checks the current author and recovery target. */
  private canBindResumedInput(intent: AgentInputJournalIntent): boolean {
    if (intent.source.kind === 'prompt') return intent.source.inputContext === undefined && (
      isHumanPromptAdmission(intent.admissionIntent.kind) && intent.source.authorHuman === true ||
      intent.admissionIntent.kind === 'session-conversation' && intent.source.authorHuman === false)
    const sender = this.message(intent.source.messageId)?.envelope.sender.kind
    return sender === 'external' || sender === 'human' && intent.admissionIntent.kind === 'manual-actor'
  }

  /** Stop and this short gate share one original journal transaction; no Native await. */
  async authorizeInputDispatch(refValue: AgentInputWaitRef, signal?: AbortSignal,
    delivery?: { key: AgentPromptInputKey; claimsAbsent: (control: AgentInputWaitControl) => Promise<boolean>; assertTarget: () => Promise<void> },
    owner?: { lease: AgentInputClaimLease; carrier: AgentInputCarrier; continueOriginalGate?: string; handoffThrough?: AgentInputJournalCut }): Promise<AgentInputDispatchLink | null> {
    const ref = validateAgentInputWaitRef(refValue)
    const physicalKey = delivery?.key ?? ref.key
    const scope = owner && assertAgentInputClaimLease(owner.lease, this, this.queueId, physicalKey)
    const prepare = async (current: AgentInputJournalEntry, continuing: boolean) => {
      if (this.inputRestorationHeld(ref.key)) this.refuseRestoredInput()
      if (owner) assertAgentInputClaimLease(owner.lease, this, this.queueId, physicalKey, continuing ? current.control.handoff!.storeScope : undefined)
      if (continuing && (!isDeepStrictEqual(physicalKey, agentInputDeliveryKey(current.control)) ||
          !isDeepStrictEqual(current.control.handoff!.carrier, owner!.carrier))) throw new AgentMuxError(
        'The original gate carrier or delivery target changed. Its input is retained.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      const deliveryKey = continuing ? current.control.deliveryKey : delivery && !isDeepStrictEqual(delivery.key, ref.key) ? validateAgentInputDeliveryKey(ref.key, delivery.key) : undefined
      if (physicalKey.attemptId !== current.control.retry?.attemptId ||
          deliveryKey && deliveryKey.expectedRun.runId !== ref.key.expectedRun.runId && !this.canBindResumedInput(current.intent)) throw new AgentMuxError(
        'This original input cannot first deliver after its Session resumes.', 'INVALID_AGENT_INPUT_CONTROL')
      if (delivery) {
        await delivery.assertTarget()
        signal?.throwIfAborted()
        if (!await delivery.claimsAbsent(current.control)) throw new AgentMuxError(
          'The original input or resumed delivery already has an admission. Retain its exact result.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
        signal?.throwIfAborted()
      }
      if (owner) assertAgentInputClaimLease(owner.lease, this, this.queueId, physicalKey, scope)
      if (continuing) return {}
      await this.assertNewInputRun?.(physicalKey.agentSessionId, physicalKey.expectedRun.runId)
      signal?.throwIfAborted()
      return { ...(deliveryKey ? { deliveryKey } : {}),
        ...(owner ? { handoff: parseAgentInputHandoff({ version: 1, storeScope: scope, carrier: owner.carrier }) } : {}) }
    }
    const gateId = owner?.continueOriginalGate
    const result = await this.inputJournal(signal).dispatch(ref, gateId !== undefined
      ? { gateId, key: physicalKey, confirm: async current => {
        const through = owner?.handoffThrough ?? current.controlPosition
        if (!through || !this.handoffCurrent(current, through)) return false
        await prepare(current, true)
        return true
      } }
      : { prepare: current => prepare(current, false) })
    if (result.kind === 'occupied') throw new AgentMuxError(
      'This resumed delivery already belongs to another original input.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    if (result.kind === 'rejected' && result.reason === 'invalid') throw new AgentMuxError('Invalid original input dispatch.', 'INVALID_AGENT_INPUT_CONTROL')
    return result.kind === 'authorized' ? result.link : null
  }

  async stopInputWaiting(refValue: AgentInputWaitRef, cancelOperationId: string, settled: boolean, originalClaimExists = false,
    onPosition?: (position: import('./agent-input-conversation.js').AgentInputJournalCut) => void): Promise<AgentInputWaitStopReceipt> {
    const ref = validateAgentInputWaitRef(refValue), operationId = validateAgentInputControlId(cancelOperationId)
    let position: import('./agent-input-conversation.js').AgentInputJournalCut | undefined
    const store = this.inputPersistence(undefined, onPosition && (sequence => {
      position = { queueId: this.queueId, incarnation: String(this.db.prepare('SELECT incarnation FROM metadata').get()!.incarnation), sequence }
    }))
    const result = await new DeliveryJournal(inputKeys, store).stop(ref, operationId, { settled, claimed: originalClaimExists })
    if (result.kind === 'conflict') throw new AgentMuxError('Another producer owns this original input identity.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    if (result.kind === 'missing') throw new AgentMuxError('The original input has no controlled waiting contract.', 'AGENT_INPUT_NOT_FOUND')
    if (result.kind !== 'receipt') throw new AgentMuxError('Invalid original input stop.', 'INVALID_AGENT_INPUT_CONTROL')
    if (position) onPosition?.(position)
    return result.receipt
  }

  async reenableInputWaiting(refValue: AgentInputWaitRef, mode: 'author-reenable' | 'recipient-continue' = 'author-reenable'): Promise<AgentInputWaitRef> {
    const result = await this.inputJournal().resume(validateAgentInputWaitRef(refValue), mode)
    if (result.kind === 'updated' || result.kind === 'unchanged') return result.ref
    if (result.kind === 'rejected' && result.reason === 'dispatched') throw new AgentMuxError('The original dispatch is unresolved or settled; it cannot be enabled again.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
    if (result.kind === 'rejected' && result.reason === 'stopped') throw new AgentMuxError('The original input was stopped. Recipient continuation cannot enable another waiting generation.', 'AGENT_INPUT_WAIT_STOPPED')
    throw new AgentMuxError('The original waiting generation changed.', 'AGENT_INPUT_WAIT_GENERATION_STALE')
  }

  /** Only the winning caller may attach its authority to a successor. The
   * callback reads the local admission under the gate CAS, never remote authorization. */
  async retryInputWaiting(refValue: AgentInputWaitRef, confirmNotApplied: (key: AgentPromptInputKey, gateId: string) => Promise<boolean>,
    signal?: AbortSignal): Promise<AgentInputWaitRef | null> {
    const ref = validateAgentInputWaitRef(refValue)
    const result = await this.inputJournal(signal).retry(ref, async (key, gateId) => {
      const refused = await confirmNotApplied(key, gateId)
      signal?.throwIfAborted()
      return refused
    })
    if (result.kind === 'missing') throw new AgentMuxError('The original input is unavailable.', 'AGENT_INPUT_NOT_FOUND')
    if (result.kind === 'unconfirmed') throw new AgentMuxError('The exact original input is not confirmed wholly unapplied. Retain its receipt.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
    if (result.kind === 'rejected' && result.reason === 'stale') return null
    if (result.kind !== 'updated') throw new AgentMuxError('Invalid original input successor.', 'INVALID_AGENT_INPUT_CONTROL')
    return result.ref
  }

  private operationMessageId(operationId: string): string | undefined {
    return this.db.prepare('SELECT message_id FROM messages WHERE operation_id = ?').get(operationId)?.message_id as string | undefined
  }

  private consumer(consumerId: string): DurableConsumerCursor | undefined {
    const row = this.db.prepare('SELECT acked, generation, reader_run, delivery_ids FROM consumers WHERE consumer_id = ?').get(consumerId)
    return row ? { acked: Number(row.acked), generation: Number(row.generation),
      readerRun: { runId: String(row.reader_run) }, deliveryIds: JSON.parse(String(row.delivery_ids)) as string[] } : undefined
  }

  private saveConsumer(consumerId: string, cursor: DurableConsumerCursor): void {
    this.db.prepare(`INSERT INTO consumers VALUES (?, ?, ?, ?, ?) ON CONFLICT(consumer_id)
      DO UPDATE SET acked=excluded.acked, generation=excluded.generation,
      reader_run=excluded.reader_run, delivery_ids=excluded.delivery_ids`).run(
      consumerId, cursor.acked, cursor.generation, cursor.readerRun.runId, JSON.stringify(cursor.deliveryIds))
  }

  private inboxIds(consumerId: string, acked: number, limit: number): string[] {
    return this.db.prepare(`SELECT message_id FROM messages
      WHERE recipient_id = ? AND recipient_ordinal > ? ORDER BY recipient_ordinal LIMIT ?`)
      .all(consumerId, acked, limit).map(row => String(row.message_id))
  }

  /** Pure batch arithmetic only receives this consumer's current slice, never unrelated history. */
  private batchQueue(consumerId: string, cursor: DurableConsumerCursor | undefined, pending: readonly string[]): DeliveryQueue {
    return { pending, consumers: cursor ? { [consumerId]: {
      acked: 0, generation: cursor.generation, inFlight: cursor.deliveryIds.length } } : {} }
  }

  private dispatchFacts(sourceMessageId: string): DispatchProjection | undefined {
    const row = this.db.prepare(`SELECT r.json FROM dispatches d JOIN records r
      ON r.sequence=d.open_sequence WHERE d.source_message_id=?`).get(sourceMessageId)
    if (!row) return undefined
    const original = JSON.parse(String(row.json)) as Extract<JournalRecord, {kind: 'dispatch-open'}>
    const events = this.db.prepare(`SELECT r.json FROM dispatch_events e JOIN records r
      ON r.sequence=e.event_sequence WHERE e.source_message_id=? ORDER BY e.event_sequence`).all(sourceMessageId)
      .map(value => JSON.parse(String(value.json)) as Extract<JournalRecord, {kind: 'dispatch-event'}>)
      .map(event => ({ kind: event.eventKind, replyMessageId: event.replyMessageId, at: event.at, ...(event.authority ? { authority: parseSignedDispatchEvent(event.authority) } : {}) }))
    return { sourceMessageId, openedAt: original.at, events }
  }

  /** Admission and projection update are the same code for the one import and every new fact. */
  private restoredInputFrontier(): number {
    try { return messageRestorationHold(this.db)?.throughSequence ?? 0 } catch { return this.refuseRestoredInput() }
  }
  private inputRestorationHeld(key: AgentPromptInputKey): boolean {
    const row = this.db.prepare('SELECT intent_sequence FROM input_intents WHERE input_id=?').get(agentInputJournalKey(this.inputOwnerKey(key)))
    return Boolean(row && Number(row.intent_sequence) <= this.restoredInputFrontier())
  }
  private refuseRestoredInput(): never {
    throw new AgentMuxError('The original input is held after restoring an earlier journal cut. Its gate, content and unknown effects are retained; inspect this original input. New independent input remains available.', 'AGENT_PROMPT_INPUT_UNCONFIRMED', 'unknown')
  }
  private async holdRestoredInputs(operationId: string, sourceSHA256: string, sourceMutexSHA256: string) {
    return this.withLock(async () => {
      const prior = this.db.prepare('SELECT r.json FROM restoration_holds h JOIN records r ON r.sequence=h.sequence WHERE h.operation_id=?').get(operationId)
      if (prior) {
        const original = JSON.parse(String(prior.json)) as Extract<JournalRecord, {kind:'restored-input-hold'}>
        if (original.sourceSHA256 !== sourceSHA256 || original.sourceMutexSHA256 !== sourceMutexSHA256) throw new AgentMuxError('This original restoration operation names another source cut.', 'STORAGE_RECOVERY_INVALID')
        return original.throughSequence
      }
      const throughSequence = this.nextSequence - 1
      await this.appendRecord({kind:'restored-input-hold',sequence:this.nextSequence,operationId,throughSequence,sourceSHA256,sourceMutexSHA256})
      this.db.exec('PRAGMA user_version=2')
      return throughSequence
    }, true)
  }

  private applyRecord(record: JournalRecord, origin: 'append' | 'import'): void {
    if (!Number.isSafeInteger(record.sequence) || record.sequence < this.nextSequence) {
      throw new AgentMuxError('Message journal sequence is invalid or out of order.', 'MESSAGE_QUEUE_UNAVAILABLE')
    }
    if (record.kind === 'restored-input-hold') {
      nonEmpty(record.operationId, 'Original restore operation')
      if (!Number.isSafeInteger(record.throughSequence) || record.throughSequence < 0 || record.throughSequence >= record.sequence ||
          !/^[a-f0-9]{64}$/u.test(record.sourceSHA256) || !/^[a-f0-9]{64}$/u.test(record.sourceMutexSHA256)) throw new AgentMuxError('The original restoration hold is invalid.', 'MESSAGE_QUEUE_UNAVAILABLE')
      this.db.prepare('INSERT INTO restoration_holds VALUES (?, ?, ?)').run(record.operationId,record.throughSequence,record.sequence)
      this.db.prepare('INSERT INTO records VALUES (?, ?)').run(record.sequence,JSON.stringify(record)); return
    }
    if (record.kind === 'takeover-delivery-route') {
      const route = parseAgentTakeoverRoute(record.route)
      this.db.exec('CREATE TABLE IF NOT EXISTS takeover_delivery_routes (operation_id TEXT PRIMARY KEY, sequence INTEGER NOT NULL UNIQUE)')
      this.db.prepare('INSERT INTO takeover_delivery_routes VALUES (?, ?)').run(route.operationId, record.sequence)
      this.db.prepare('INSERT INTO records VALUES (?, ?)').run(record.sequence, JSON.stringify(record))
      return
    }
    if (record.kind === 'mote-main-input-route') {
      const route = parseMoteDialogueInputRoute(record.route)
      this.db.prepare('INSERT INTO mote_main_input_routes VALUES (?, ?, ?)').run(moteDialogueInputScope(route.identity), route.operationId, record.sequence)
      this.db.prepare('INSERT INTO records VALUES (?, ?)').run(record.sequence, JSON.stringify(record))
      return
    }
    if (record.kind === 'mote-input-observation') {
      const value = parseMoteInputObservation(record.observation)
      this.db.exec(moteInputJournalSchema)
      // The primary is bound after the first, still-pending record; its index must follow each state.
      this.db.prepare('INSERT INTO mote_input_observations VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET primary_id=excluded.primary_id, state_sequence=excluded.state_sequence, active=excluded.active')
        .run(value.id, moteInputMember(value.origin), value.binding?.primary.agentSessionId ?? null, moteInputNeedsObservation(value) ? 1 : 0, record.sequence)
      this.db.prepare('INSERT INTO records VALUES (?, ?)').run(record.sequence, JSON.stringify(record))
      return
    }
    if (record.kind === 'broadcast' || record.kind === 'broadcast-target' || record.kind === 'broadcast-result') {
      this.applyBroadcastRecord(record)
      this.db.prepare('INSERT INTO records VALUES (?, ?)').run(record.sequence, JSON.stringify(record))
      return
    }
    if (record.kind === 'input-intent' || record.kind === 'input-submission' || record.kind === 'input-control' || record.kind === 'input-stop') {
      const encoded = this.applyInputRecord(record, origin)
      this.db.prepare('INSERT INTO records VALUES (?, ?)').run(record.sequence,
        encoded ?? (record.kind === 'input-intent' && origin === 'append' ? encodeAppendedInputIntent(this.db, record) : JSON.stringify(record)))
      return
    }
    if (record.kind === 'a2a-inbox-handled') {
      const { consumerId, operationId } = record.receipt
      this.db.prepare('INSERT INTO a2a_handled_operations VALUES (?, ?, ?)').run(consumerId, operationId, record.sequence)
    } else if (record.kind === 'a2a-reference-settled') {
      const original = this.messageReference(record.messageId)
      nonEmpty(record.operationId, 'Original settlement operation')
      if (!original || original.recipient_id !== record.recipientSessionId || original.reply_to !== record.sourceMessageId || original.delivery_mode !== 'reference' ||
          (record.handledAt === undefined ? record.sourceMessageId === null : original.application_kind !== null || original.inbox_only === 1 || !Number.isSafeInteger(record.handledAt)))
        throw new AgentMuxError('The settlement does not match its original Inbox reply.', 'MESSAGE_RECIPIENT_MISMATCH')
      this.db.prepare('INSERT INTO a2a_settled_references VALUES (?, ?)').run(record.messageId, record.sequence)
      this.removeSettledPosition(record.messageId)
      this.db.prepare('DELETE FROM a2a_pending_notice_failures WHERE message_sequence=?').run(original.message_sequence!)
    } else if (record.kind === 'a2a-notification' || record.kind === 'a2a-notification-result') {
      this.applyNotificationRecord(record)
    } else if (record.kind === 'message-route') {
      const route = validateAgentMessageRoute(record.route)
      this.db.prepare('INSERT INTO message_routes VALUES (?, ?, ?)').run(route.messageId, route.operationId, record.sequence)
    } else if (record.kind === 'message-peer-inbox') {
      const message = this.message(nonEmpty(record.messageId, 'Original outgoing message'))
      if (!message?.provenance || message.deliveryMode !== 'outbox') throw new AgentMuxError('A peer inbox receipt requires this original signed outbox.', 'MESSAGE_RECIPIENT_MISMATCH')
      const packet = parseSignedMessage({ envelope: message.envelope, execution: message.execution, sourceChannel: message.sourceChannel, provenance: message.provenance })
      const receipt = verifyAgentMessageInboxReceipt(parseRecipientInboxReceipt(record.receipt, packet))
      finiteTimestamp(record.at, 'Peer inbox receipt observation')
      if (message.peerInbox && !isDeepStrictEqual(message.peerInbox, receipt)) throw new AgentMuxError('The original peer inbox receipt is frozen.', 'MESSAGE_ID_CONFLICT')
      this.db.exec('CREATE TABLE IF NOT EXISTS message_peer_inboxes (message_id TEXT PRIMARY KEY, sequence INTEGER NOT NULL)')
      this.db.prepare('INSERT OR IGNORE INTO message_peer_inboxes VALUES (?, ?)').run(record.messageId, record.sequence)
    } else if (record.kind === 'message') {
      if (record.execution !== undefined && record.execution !== 'default' && record.execution !== 'immediate') throw new AgentMuxError('Message execution is invalid.', 'MESSAGE_QUEUE_UNAVAILABLE')
      const envelope = validateAgentMuxMessageEnvelope(record.envelope)
      if (envelope.senderRuntimeId && envelope.recipientRuntimeId && envelope.senderRuntimeId !== envelope.recipientRuntimeId && !record.provenance) throw new AgentMuxError('Cross-Runtime messages require their original signed provenance.', 'AGENT_MESSAGE_AUTHORITY_INVALID')
      if (record.admissionIntent !== undefined) {
        const intent = validateAgentPromptAdmissionIntent(record.admissionIntent)
        if (intent.kind === 'exact-condition' || record.execution !== 'immediate' || envelope.recipientRunId !== intent.expectedRun.runId) throw new AgentMuxError('Message manual intent changed its original Run or execution.', 'MESSAGE_QUEUE_UNAVAILABLE')
      }
      if (record.promptCondition !== undefined && record.promptCondition !== null) throw new AgentMuxError('Message initial condition is invalid.', 'MESSAGE_QUEUE_UNAVAILABLE')
      if (record.sourceChannel !== undefined) normalizeMessageChannel(record.sourceChannel)
      if (record.sourceDevice !== undefined) normalizeOperationDevice(record.sourceDevice)
      if (record.provenance) parseSignedMessage({ envelope, execution: record.execution, sourceChannel: record.sourceChannel, provenance: record.provenance })
      if (record.inboxOnly !== undefined && (record.inboxOnly !== true || record.deliveryMode !== 'reference' || !record.provenance)) throw new AgentMuxError(
        'Inbox-only admission requires its original signed reference.', 'AGENT_MESSAGE_AUTHORITY_INVALID')
      const consumerId = record.deliveryMode === 'outbox' ? null : envelope.recipient.kind === 'agent-session' && envelope.recipient.agentSessionId === envelope.recipientSessionId
        ? envelope.recipient.agentSessionId : null
      const ordinal = consumerId === null ? null : Number(this.db.prepare(
        'SELECT COALESCE(MAX(recipient_ordinal), 0) + 1 AS next FROM messages WHERE recipient_id = ?').get(consumerId)!.next)
      this.db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, NULL, NULL)').run(
        envelope.messageId, envelope.operationId, record.sequence, consumerId, ordinal)
      if (record.deliveryMode === 'outbox' && !record.provenance) throw new AgentMuxError('Remote outbox requires its original signed source.', 'AGENT_MESSAGE_AUTHORITY_INVALID')
      if (record.deliveryMode !== undefined && record.deliveryMode !== 'outbox') {
        if (record.deliveryMode !== 'reference' || envelope.sender.kind !== 'agent-session' || !consumerId || !envelope.recipientRunId ||
            record.execution !== 'default' || record.admissionIntent !== undefined) throw new AgentMuxError('Reference intake must preserve a default peer Inbox message.', 'INVALID_A2A_NOTIFICATION')
        if (!record.inboxOnly) this.db.prepare('INSERT INTO a2a_message_notifications (message_id, recipient_id, run_id, message_sequence, input_epoch) VALUES (?, ?, ?, ?, ?)')
          .run(envelope.messageId, consumerId, envelope.recipientRunId, record.sequence, envelope.recipientInputEpoch ?? '')
      }
    } else if (record.kind === 'prompt-condition') {
      const current = this.message(record.messageId)
      if (!current || current.promptCondition !== null) throw new AgentMuxError('Message prompt condition is inconsistent.', 'MESSAGE_QUEUE_UNAVAILABLE')
      const condition = validateAgentPromptCondition(record.condition)
      if (current.envelope.recipientRunId !== null && current.envelope.recipientRunId !== condition.expectedRun.runId) {
        throw new AgentMuxError('Message prompt targets another Run.', 'MESSAGE_RECIPIENT_MISMATCH')
      }
      this.db.prepare('UPDATE messages SET condition_sequence=? WHERE message_id=?').run(record.sequence, record.messageId)
    } else if (record.kind === 'delivery' || record.kind === 'delivery-issue') {
      const current = this.message(record.messageId)
      if (!current) throw new AgentMuxError('Message queue delivery references an unknown message.', 'MESSAGE_QUEUE_UNAVAILABLE')
      if (record.kind === 'delivery') advanceDelivery(current.delivery, record.state, record.at)
      else if (current.delivery.state !== 'queued') throw new AgentMuxError('Message delivery issue contradicts its confirmed receipt.', 'MESSAGE_QUEUE_UNAVAILABLE')
      finiteTimestamp(record.at, 'Delivery time')
      if (record.reason !== undefined && typeof record.reason !== 'string') throw new AgentMuxError('Message delivery reason is invalid.', 'MESSAGE_QUEUE_UNAVAILABLE')
      this.db.prepare('UPDATE messages SET delivery_sequence=? WHERE message_id=?').run(record.sequence, record.messageId)
    } else if (record.kind === 'dispatch-open' || record.kind === 'dispatch-event') {
      const sourceMessageId = nonEmpty(record.sourceMessageId, 'Dispatch source message id')
      finiteTimestamp(record.at, 'Dispatch time')
      if (record.kind === 'dispatch-open') {
        this.db.prepare('INSERT OR IGNORE INTO dispatches VALUES (?, ?)').run(sourceMessageId, record.sequence)
      } else {
        if (!record.authority && !this.db.prepare('SELECT 1 FROM dispatches WHERE source_message_id=?').get(sourceMessageId)) {
          throw new AgentMuxError('Dispatch event has no open fact.', 'MESSAGE_QUEUE_UNAVAILABLE')
        }
        nonEmpty(record.replyMessageId, 'Dispatch reply message id'); assertDispatchEventKind(record.eventKind)
        if (record.authority) {
          const event = parseSignedDispatchEvent(record.authority), source = this.message(sourceMessageId), reply = this.message(record.replyMessageId)
          if (!source?.provenance || !reply?.provenance || event.kind !== record.eventKind || event.at !== record.at) throw new AgentMuxError('Signed Dispatch event does not preserve its original source facts.', 'DISPATCH_MESSAGE_INVALID')
          const packet = (message: DurableAgentMuxMessage) => parseSignedMessage({ envelope: message.envelope, execution: message.execution, sourceChannel: message.sourceChannel, provenance: message.provenance })
          assertSignedDispatchLineage(packet(source), packet(reply), event)
        }
        const previous = this.db.prepare(`SELECT r.json FROM dispatch_events e JOIN records r
          ON r.sequence=e.event_sequence WHERE e.source_message_id=? AND e.reply_message_id=?`).get(sourceMessageId, record.replyMessageId)
        if (previous && (JSON.parse(String(previous.json)) as Extract<JournalRecord, {kind: 'dispatch-event'}>).eventKind !== record.eventKind) {
          throw new AgentMuxError('Dispatch journal event identity conflicts.', 'MESSAGE_QUEUE_UNAVAILABLE')
        }
        const previousAuthority = previous && (JSON.parse(String(previous.json)) as Extract<JournalRecord, {kind: 'dispatch-event'}>).authority
        if (previousAuthority && JSON.stringify(previousAuthority) !== JSON.stringify(record.authority)) throw new AgentMuxError('The original signed Dispatch authority is frozen.', 'DISPATCH_EVENT_CONFLICT')
        this.db.prepare(record.authority ? 'INSERT INTO dispatch_events VALUES (?, ?, ?) ON CONFLICT(source_message_id, reply_message_id) DO UPDATE SET event_sequence=excluded.event_sequence' : 'INSERT OR IGNORE INTO dispatch_events VALUES (?, ?, ?)').run(sourceMessageId, record.replyMessageId, record.sequence)
      }
    } else if (record.kind === 'consumer-check' || record.kind === 'consumer-ack') {
      const identity = reader(record); assertGeneration(record.generation)
      if (!Array.isArray(record.deliveryIds) || record.deliveryIds.some(id => typeof id !== 'string') ||
        new Set(record.deliveryIds).size !== record.deliveryIds.length) throw new AgentMuxError('Message consumer batch is invalid.', 'MESSAGE_QUEUE_UNAVAILABLE')
      const previous = this.consumer(identity.consumerId)
      if (!sameIds(record.deliveryIds, this.inboxIds(identity.consumerId, previous?.acked ?? 0, record.deliveryIds.length))) {
        throw new AgentMuxError('Message consumer batch is not in its recipient domain.', 'MESSAGE_QUEUE_UNAVAILABLE')
      }
      if (record.kind === 'consumer-check') {
        const replacement = previous !== undefined && previous.readerRun.runId !== identity.readerRun.runId
        const expectedGeneration = previous ? previous.generation + (replacement ? 1 : 0) : 1
        if (record.generation !== expectedGeneration ||
          (previous && previous.deliveryIds.length > 0 && !sameIds(previous.deliveryIds, record.deliveryIds))) {
          throw new AgentMuxError('Message consumer check is inconsistent.', 'MESSAGE_QUEUE_UNAVAILABLE')
        }
        this.saveConsumer(identity.consumerId, { acked: previous?.acked ?? 0,
          generation: record.generation, readerRun: identity.readerRun, deliveryIds: [...record.deliveryIds] })
      } else this.saveConsumer(identity.consumerId, this.cursorAfterAck(record))
    } else throw new AgentMuxError('Message queue journal record is invalid.', 'MESSAGE_QUEUE_UNAVAILABLE')
    this.db.prepare('INSERT INTO records VALUES (?, ?)').run(record.sequence, JSON.stringify(record))
  }

  private cursorAfterAck(record: JournalAck): DurableConsumerCursor {
    const current = this.consumer(record.consumerId)
    if (!current || current.readerRun.runId !== record.readerRun.runId || !sameIds(current.deliveryIds, record.deliveryIds)) {
      throw new AgentMuxError('Message consumer reader is stale.', 'MESSAGE_ACK_GENERATION_STALE')
    }
    const next = ackDeliveryBatch(this.batchQueue(record.consumerId, current, current.deliveryIds),
      record.consumerId, record.generation).consumers[record.consumerId]!
    return { acked: current.acked + next.acked, generation: next.generation,
      readerRun: { ...current.readerRun }, deliveryIds: [] }
  }

  private async appendRecord(record: JournalRecord): Promise<void> {
    try { this.applyRecord(record, 'append') } catch (error) {
      if (error instanceof AgentMuxError) throw error
      const failure = storageFailure('journal-write', error)
      failure[journalAppendOwner] = this
      throw failure
    }
  }

  private moteInputObservation(id: string): MoteInputObservation | null {
    const row = this.db.prepare('SELECT r.json FROM mote_input_observations m JOIN records r ON r.sequence=m.state_sequence WHERE m.id=?').get(id)
    return row ? parseMoteInputObservation((JSON.parse(String(row.json)) as Extract<JournalRecord, {kind:'mote-input-observation'}>).observation) : null
  }
  async readMoteInputObservation(id: string): Promise<MoteInputObservation | null> {
    return this.withLock(async () => this.moteInputObservation(id))
  }
  async readMoteInputObservationSnapshot(id: string, signal?: AbortSignal): Promise<MoteInputObservation | null> {
    return this.readInputSnapshot(async () => this.moteInputObservation(id), signal)
  }
  async listMoteInputObservations(participant?: string): Promise<MoteInputObservation[]> {
    return this.withLock(async () => {
      const rows = participant === undefined
        ? this.db.prepare('SELECT r.json FROM mote_input_observations m JOIN records r ON r.sequence=m.state_sequence WHERE m.active=1 AND m.state_sequence>(SELECT COALESCE(MAX(frontier),0) FROM restoration_holds)').all()
        : this.db.prepare(`SELECT r.json FROM (SELECT state_sequence FROM mote_input_observations WHERE member_id=? AND active=1
            UNION SELECT state_sequence FROM mote_input_observations WHERE primary_id=? AND active=1) m JOIN records r ON r.sequence=m.state_sequence WHERE m.state_sequence>(SELECT COALESCE(MAX(frontier),0) FROM restoration_holds)`).all(participant, participant)
      return rows.map(row => parseMoteInputObservation((JSON.parse(String(row.json)) as Extract<JournalRecord, {kind:'mote-input-observation'}>).observation))
    })
  }
  async saveMoteInputObservation(value: MoteInputObservation, expectedRevision: number, signal?: AbortSignal): Promise<MoteInputObservation> {
    return this.withLock(async () => {
      signal?.throwIfAborted()
      const parsed = parseMoteInputObservation(value)
      const row = this.db.prepare('SELECT r.json FROM mote_input_observations m JOIN records r ON r.sequence=m.state_sequence WHERE m.id=?').get(parsed.id)
      const previous = row ? (JSON.parse(String(row.json)) as Extract<JournalRecord, {kind:'mote-input-observation'}>).observation : null
      if ((previous?.revision ?? 0) !== expectedRevision || parsed.revision !== expectedRevision + 1 || previous &&
          (!isDeepStrictEqual(previous.origin, parsed.origin) || !isDeepStrictEqual(previous.source, parsed.source) || (!isDeepStrictEqual(previous.binding, parsed.binding) && previous.sourceStatus !== 'pending') || previous.sourceStatus !== 'pending' && previous.sourceStatus !== parsed.sourceStatus))
        throw new AgentMuxError('The original coordination observation changed. Keep its input and inspect the same observation.', 'MOTE_INPUT_OBSERVATION_CONFLICT')
      await this.appendRecord({kind:'mote-input-observation', sequence:this.nextSequence, observation:parsed})
      return parsed
    }, true)
  }

  async append(input: AgentMuxMessageAppendInput, newMessage?: { deliveryMode?: 'reference' | 'outbox'; inboxOnly?: true; provenance?: AgentMuxMessageProvenance; reauthorize?: () => Promise<void>; admissionIntent?: AgentPromptAdmissionIntent; inputEnvironment?: AgentInputJournalIntent['environment']; originalClaimAbsent?: () => Promise<boolean>;
    conversationKind?: import('./ingress-contract.js').ConnectionIngressMessage['conversationKind']; moteReply?: import('./mote/chat-contract.js').MoteChatReplyReference;
    moteGroup?: import('./mote/chat-contract.js').MoteGroupInputGuidance;
    requestSignal?: AbortSignal; onUnconfirmedControlledCommit?: (receipt: AgentMuxMessageReceipt) => void }): Promise<AgentMuxMessageReceipt> {
    let selected: AgentMuxMessageReceipt | undefined
    let firstAppendFailed = false
    return this.withLock(async () => {
      const existingId = this.operationMessageId(nonEmpty(input.operationId, 'Message operation id'))
      const messageId = input.messageId ?? existingId ?? this.issueMessageId(input.operationId)
      if (input.execution !== undefined && input.execution !== 'default' && input.execution !== 'immediate') throw new AgentMuxError('Message execution is invalid.', 'INVALID_CONTROL_REQUEST')
      const execution = input.execution ?? 'default'
      const admissionIntent = input.admissionIntent === undefined ? undefined : validateAgentPromptAdmissionIntent(input.admissionIntent)
      const sourceChannel = input.sourceChannel === undefined ? undefined : normalizeMessageChannel(input.sourceChannel)
      const sourceDevice = input.sourceDevice === undefined ? undefined : normalizeOperationDevice(input.sourceDevice)
      const sameOrigin = (existing: DurableAgentMuxMessage) => existing.sourceChannel === sourceChannel &&
        (newMessage?.deliveryMode === undefined || existing.deliveryMode === newMessage.deliveryMode) &&
        JSON.stringify(existing.sourceDevice) === JSON.stringify(sourceDevice) &&
        JSON.stringify(existing.provenance) === JSON.stringify(newMessage?.provenance) &&
        (newMessage !== undefined && input.admissionIntent === undefined || JSON.stringify(existing.admissionIntent) === JSON.stringify(admissionIntent))
      const envelope = validateAgentMuxMessageEnvelope({ ...input, schema: 'agentmux.a2a.v1', messageId })
      const route = this.messageRoute(envelope.operationId, messageId)
      if (route && newMessage?.deliveryMode !== 'outbox' && (route.hostId !== 'local' || route.agentSessionId !== envelope.recipientSessionId)) throw new AgentMuxError(
        'The original message belongs to another retained route. No local replacement was appended.', 'MESSAGE_RECIPIENT_MISMATCH')
      if (existingId) {
        await newMessage?.reauthorize?.()
        const existing = this.message(existingId)!
        if (!sameEnvelope(existing.envelope, envelope) || (existing.execution ?? 'default') !== execution || !sameOrigin(existing)) throw new AgentMuxError('Message operation already names another envelope, execution or source.', 'MESSAGE_ID_CONFLICT')
        return selected = this.receipt(existing)
      }
      const existing = this.message(messageId)
      if (existing) {
        await newMessage?.reauthorize?.()
        if (!sameEnvelope(existing.envelope, envelope) || (existing.execution ?? 'default') !== execution || !sameOrigin(existing)) throw new AgentMuxError('Message id already names another envelope, execution or source.', 'MESSAGE_ID_CONFLICT')
        return selected = this.receipt(existing)
      }
      if (envelope.recipientSessionId && envelope.recipientRunId && !newMessage?.inboxOnly && newMessage?.deliveryMode !== 'outbox')
        await this.assertNewInputRun?.(envelope.recipientSessionId, envelope.recipientRunId)
      // The direct producer may select intent for a new record only. A retry
      // returns an old record above; it never manufactures a manual tag for it.
      const frozenIntent = admissionIntent ?? (newMessage?.admissionIntent === undefined ? undefined : validateAgentPromptAdmissionIntent(newMessage.admissionIntent))
      const record: JournalMessage = { kind: 'message', sequence: this.nextSequence, envelope, promptCondition: null, execution,
        ...(newMessage?.deliveryMode === undefined ? {} : { deliveryMode: newMessage.deliveryMode }),
        ...(newMessage?.inboxOnly === undefined ? {} : { inboxOnly: newMessage.inboxOnly }),
        ...(newMessage?.provenance === undefined ? {} : { provenance: parseMessageProvenance(newMessage.provenance) }),
        ...(frozenIntent === undefined ? {} : { admissionIntent: frozenIntent }),
        ...(sourceChannel === undefined ? {} : { sourceChannel }), ...(sourceDevice === undefined ? {} : { sourceDevice }) }
      const environment = newMessage?.inputEnvironment
      const claimsAbsent = environment !== undefined && (!newMessage?.originalClaimAbsent || await newMessage.originalClaimAbsent())
      await newMessage?.reauthorize?.()
      newMessage?.requestSignal?.throwIfAborted()
      try {
        await this.appendRecord(record)
        if (claimsAbsent) {
          if (!frozenIntent || frozenIntent.kind === 'exact-condition' || execution !== 'immediate' || !envelope.recipientSessionId || !envelope.recipientRunId) {
            throw new AgentMuxError('Controlled message requires its explicit original direct intent.', 'INVALID_AGENT_INPUT_CONTROL')
          }
          const key = { kind: 'message' as const, agentSessionId: envelope.recipientSessionId, expectedRun: { runId: envelope.recipientRunId }, messageId }
          this.input(key) // Also verifies producer ownership for a read-only original submission.
          if (!this.db.prepare('SELECT 1 FROM input_intents WHERE input_id=?').get(agentInputJournalKey(key))) await this.appendRecord({ kind: 'input-intent', sequence: this.nextSequence, at: envelope.createdAt,
            intent: { key, admissionIntent: frozenIntent, execution: 'immediate', environment: structuredClone(environment!),
              source: { kind: 'message', messageId, originalControlOperationId: envelope.operationId,
                ...(envelope.sender.kind === 'external' ? prepareMessageInputRepresentation(envelope, newMessage?.conversationKind, newMessage?.moteReply, newMessage?.moteGroup)
                  : envelope.channelQuote ? { promptWire: renderAgentMuxMessageEnvelope(envelope) } : {}) } } })
        }
      } catch (error) { firstAppendFailed = claimsAbsent && Boolean(newMessage?.originalClaimAbsent); throw error }
      return selected = this.receipt(this.message(messageId)!)
    }, true, { ...(newMessage?.requestSignal ? { signal: newMessage.requestSignal } : {}) }).catch(error => {
      if (selected?.input && error instanceof MessageJournalStorageError && error.storageFailure?.transactionOutcome === 'committed')
        newMessage?.onUnconfirmedControlledCommit?.(selected)
      if (firstAppendFailed) throw firstControlledAppendFailure(error)
      throw error
    })
  }

  async recordDelivery(messageId: string, state: Exclude<AgentDeliveryState, 'queued'>, at = Date.now(), reason?: string): Promise<AgentMuxMessageReceipt> {
    return this.withLock(async () => {
      const current = this.message(nonEmpty(messageId, 'Message id'))
      if (!current) throw new AgentMuxError('Message is unknown.', 'MESSAGE_NOT_FOUND')
      if (current.delivery.state === state) return this.receipt(current)
      advanceDelivery(current.delivery, state, at)
      const record: JournalDelivery = { kind: 'delivery', sequence: this.nextSequence, messageId, state, at, ...(reason === undefined ? {} : { reason }) }
      await this.appendRecord(record)
      return this.receipt(this.message(messageId)!)
    }, true)
  }

  /** One target-signed journal reference; no input delivery or consumption state changes. */
  async recordPeerInbox(value: AgentMuxRecipientInboxReceipt): Promise<AgentMuxRecipientInboxReceipt> {
    const receipt = verifyAgentMessageInboxReceipt(parseRecipientInboxReceipt(value))
    return this.withLock(async () => {
      const message = this.message(receipt.messageId)
      if (!message?.provenance || message.deliveryMode !== 'outbox') throw new AgentMuxError('The exact original signed outbox is unavailable. No receipt was remapped.', 'MESSAGE_RECIPIENT_MISMATCH')
      parseRecipientInboxReceipt(receipt, parseSignedMessage({ envelope: message.envelope, execution: message.execution, sourceChannel: message.sourceChannel, provenance: message.provenance }))
      if (message.peerInbox) {
        if (!isDeepStrictEqual(message.peerInbox, receipt)) throw new AgentMuxError('The original peer inbox receipt has different facts.', 'MESSAGE_ID_CONFLICT')
        return message.peerInbox
      }
      await this.appendRecord({ kind: 'message-peer-inbox', sequence: this.nextSequence, messageId: receipt.messageId, receipt, at: Date.now() })
      return receipt
    }, true)
  }

  /** An unavailable Control receipt does not establish terminal failure or erase a known delivery. */
  async recordDeliveryIssue(messageId: string, reason: string, at = Date.now()): Promise<AgentMuxMessageReceipt> {
    return this.withLock(async () => {
      const current = this.message(nonEmpty(messageId, 'Message id'))
      if (!current) throw new AgentMuxError('Message is unknown.', 'MESSAGE_NOT_FOUND')
      if (current.delivery.state !== 'queued') return this.receipt(current)
      await this.appendRecord({ kind: 'delivery-issue', sequence: this.nextSequence, messageId,
        at: finiteTimestamp(at, 'Delivery issue time'), reason })
      return this.receipt(this.message(messageId)!)
    }, true)
  }

  /** The existing journal owns the first condition even if a Control response is lost. */
  async preparePrompt(messageId: string, capture: (envelope: AgentMuxMessageEnvelope) => Promise<AgentPromptCondition>): Promise<AgentPromptCondition> {
    const original = await this.withLock(async () => {
      const current = this.message(nonEmpty(messageId, 'Message id'))
      if (!current) throw new AgentMuxError('Message is unknown.', 'MESSAGE_NOT_FOUND')
      if (current.promptCondition === undefined) throw new AgentMuxError(
        'This message has no original prompt delivery condition. Its delivery is unknown; it will not be prepared as a new message.',
        'AGENT_PROMPT_INPUT_UNCONFIRMED', 'unknown')
      const condition = current.promptCondition
      return { envelope: structuredClone(current.envelope), condition: condition === null ? null : structuredClone(condition) }
    }, true)
    if (original.condition !== null) return original.condition
    // Observation is not a journal mutation. A slow target must not hold the global
    // writer while unrelated messages append; the second scope keeps the first binding.
    const candidate = validateAgentPromptCondition(await capture(original.envelope))
    return this.withLock(async () => {
      const current = this.message(messageId)
      if (!current || current.promptCondition === undefined) throw new AgentMuxError(
        'The original message condition can no longer be confirmed.', 'AGENT_PROMPT_INPUT_UNCONFIRMED', 'unknown')
      if (current.promptCondition !== null) return structuredClone(current.promptCondition)
      if (current.envelope.recipientRunId !== null && current.envelope.recipientRunId !== candidate.expectedRun.runId) {
        throw new AgentMuxError('Message recipient Run changed before preparation.', 'MESSAGE_RECIPIENT_MISMATCH')
      }
      await this.appendRecord({ kind: 'prompt-condition', sequence: this.nextSequence, messageId, condition: candidate })
      return structuredClone(candidate)
    }, true)
  }

  /** Indexed ingress facts never replay or load unrelated messages. */
  private messageRoute(operationId?: string, messageId?: string): AgentMessageRoute | null {
    const select = `SELECT r.json FROM message_routes m JOIN records r ON r.sequence=m.sequence WHERE `
    const byOperation = operationId === undefined ? undefined : this.db.prepare(select + 'm.operation_id=?').get(operationId)
    const byMessage = messageId === undefined ? undefined : this.db.prepare(select + 'm.message_id=?').get(messageId)
    const parse = (row: Record<string, unknown> | undefined) => row ?
      (JSON.parse(String(row.json)) as Extract<JournalRecord, { kind: 'message-route' }>).route : null
    const original = parse(byOperation), selected = parse(byMessage)
    if (original && messageId !== undefined && original.messageId !== messageId ||
        original && selected && original.messageId !== selected.messageId) throw new AgentMuxError(
      'Message operation and message ID name different original routes.', 'MESSAGE_ID_CONFLICT')
    return original ?? selected
  }

  async readTakeoverDeliveryRoutes(query: AgentTakeoverQuery): Promise<DeliverySelection> {
    const original = await this.readInputSnapshot(async () => selectDeliveryParticipants(this.db, query))
    if (original === null) return { routes: [], nextCursor: null, unindexed: false }
    if (original) return original
    return this.withLock(async () => {
      initializeDeliveryParticipants(this.db)
      const rebuilt = selectDeliveryParticipants(this.db, query)
      if (!rebuilt) throw new AgentMuxError('The handoff participant index could not be rebuilt.', 'CONTROL_UNAVAILABLE')
      return rebuilt
    })
  }

  private originalTakeoverDelivery(operationId: string) {
    const row = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='takeover_delivery_routes'").get() &&
      this.db.prepare('SELECT r.sequence, r.json FROM takeover_delivery_routes t JOIN records r ON r.sequence=t.sequence WHERE t.operation_id=?').get(operationId)
    if (!row) return null
    const record = JSON.parse(String(row.json)) as JournalRecord
    if (record.kind !== 'takeover-delivery-route' || record.sequence !== row.sequence || record.route.operationId !== operationId)
      throw new AgentMuxError('The original delivery route is unconfirmed. Keep the request and inspect it again.', 'CONTROL_PROTOCOL_ERROR')
    return { route: parseAgentTakeoverRoute(record.route), restored: record.sequence <= this.restoredInputFrontier() }
  }

  /** The permanent route and its optional outbound content commit together. Only the recipient owns dispatch. */
  async takeoverDeliveryRoute(operationId: string, candidate?: AgentTakeoverRoute, pendingPrompt?: string) {
    return this.withLock(async () => {
      const original = this.originalTakeoverDelivery(operationId)
      if (original || !candidate) return original
      if (candidate.operationId !== operationId) throw new AgentMuxError('The original delivery operation changed.', 'AGENT_PROMPT_OPERATION_CONFLICT')
      const route = parseAgentTakeoverRoute(candidate)
      if (route.sourceRuntimeId !== route.recipientRuntimeId) {
        if (!pendingPrompt || createHash('sha256').update(pendingPrompt).digest('hex') !== route.promptDigest)
          throw new AgentMuxError('The original outgoing handoff content is unconfirmed.', 'AGENT_PROMPT_OPERATION_CONFLICT')
        // Page splits on INSERT can leave fragments just like DELETE. Each withLock owns a fresh, private connection.
        this.db.exec('PRAGMA secure_delete=ON')
        this.db.exec('CREATE TABLE IF NOT EXISTS takeover_delivery_pending(operation_id TEXT PRIMARY KEY, prompt TEXT NOT NULL)')
        this.db.prepare('INSERT INTO takeover_delivery_pending(operation_id,prompt) VALUES (?,?)').run(operationId,pendingPrompt)
      }
      await this.appendRecord({kind:'takeover-delivery-route',sequence:this.nextSequence,route})
      return { route, restored: false }
    }, true)
  }

  private hasTakeoverStaging(route: AgentTakeoverRoute) {
    const original = this.originalTakeoverDelivery(route.operationId)
    if (!original || !isDeepStrictEqual(original.route, route))
      throw new AgentMuxError('The original delivery operation changed.', 'AGENT_PROMPT_OPERATION_CONFLICT')
    if (original.restored) this.refuseRestoredInput()
    return this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='takeover_delivery_pending'").get()
  }

  async pendingTakeoverPrompt(route: AgentTakeoverRoute) {
    return this.withLock(async () => {
      if (!this.hasTakeoverStaging(route)) return null
      const row = this.db.prepare('SELECT prompt FROM takeover_delivery_pending WHERE operation_id=?').get(route.operationId)
      if (!row) return null
      if (typeof row.prompt !== 'string' || createHash('sha256').update(row.prompt).digest('hex') !== route.promptDigest)
        throw new AgentMuxError('The original outgoing handoff content could not be verified. Inspect the original request.', 'CONTROL_PROTOCOL_ERROR')
      return row.prompt
    }, true)
  }

  async releaseTakeoverPrompt(route: AgentTakeoverRoute) {
    await this.withLock(async () => {
      if (!this.hasTakeoverStaging(route)) return
      this.db.exec('PRAGMA secure_delete=ON')
      this.db.prepare('DELETE FROM takeover_delivery_pending WHERE operation_id=?').run(route.operationId)
    }, true)
  }

  private mainInputRoute(identity: MoteDialogueIdentity, operationId: string): MoteDialogueInputRoute | null {
    const row = this.db.prepare('SELECT r.json FROM mote_main_input_routes i JOIN records r ON r.sequence=i.sequence WHERE i.scope=? AND i.operation_id=?').get(moteDialogueInputScope(identity), nonEmpty(operationId,'Main input operation'))
    if (!row) return null
    const route = parseMoteDialogueInputRoute((JSON.parse(String(row.json)) as Extract<JournalRecord,{kind:'mote-main-input-route'}>).route)
    if (moteDialogueInputScope(route.identity) !== moteDialogueInputScope(identity) || route.operationId !== operationId) throw new AgentMuxError('The original logical input route is unconfirmed. Its input is retained.', 'CONTROL_PROTOCOL_ERROR')
    return route
  }

  /** The same ingress journal freezes the role before any original input RPC; it stores no prompt or dispatch state. */
  async latestMoteMainInputRoute(identity: MoteDialogueIdentity, roleRevision: string): Promise<MoteDialogueInputRoute | null> {
    return this.withLock(async () => {
      const scope = moteDialogueInputScope(identity)
      const row = this.db.prepare(`SELECT json FROM records WHERE sequence=(
        SELECT sequence FROM mote_latest_main_input WHERE scope=? AND role_revision=?)`).get(scope, roleRevision)
      if (!row) return null
      const route = parseMoteDialogueInputRoute((JSON.parse(String(row.json)) as Extract<JournalRecord, {kind:'mote-main-input-route'}>).route)
      if (moteDialogueInputScope(route.identity) !== scope || route.roleRevision !== roleRevision) throw new AgentMuxError(
        'The original logical input route is unconfirmed. Its input is retained.', 'CONTROL_PROTOCOL_ERROR')
      return route
    })
  }
  async readMoteMainInputRoute(identity: MoteDialogueIdentity, operationId: string): Promise<MoteDialogueInputRoute | null> {
    return this.withLock(async () => this.mainInputRoute(identity,operationId), true)
  }
  async claimMoteMainInputRoute(value: MoteDialogueInputRoute): Promise<{ route: MoteDialogueInputRoute; created: boolean }> {
    const candidate = parseMoteDialogueInputRoute(value)
    return this.withLock(async () => {
      const prior = this.mainInputRoute(candidate.identity,candidate.operationId)
      if (prior) {
        if (!isDeepStrictEqual({...prior,admittedAt:0},{...candidate,admittedAt:0})) throw new AgentMuxError('This logical main input already has another original role, target or content. Retain its original input key.', 'AGENT_PROMPT_OPERATION_CONFLICT')
        return { route: prior, created: false }
      }
      await this.appendRecord({kind:'mote-main-input-route',sequence:this.nextSequence,route:structuredClone(candidate)})
      return { route: candidate, created: true }
    },true)
  }

  async readMessageRoute(operationId?: string, messageId?: string): Promise<AgentMessageRoute | null> {
    // A retry may follow a committed route whose first fsync ACK was lost. Confirm
    // that same journal before allowing its binding to precede a remote effect.
    if (operationId === undefined && messageId === undefined) throw new AgentMuxError('An original message operation or message ID is required.', 'INVALID_CONTROL_REQUEST')
    return this.withLock(async () => this.messageRoute(operationId === undefined ? undefined : nonEmpty(operationId, 'Message operation'),
      messageId === undefined ? undefined : nonEmpty(messageId, 'Message ID')), true)
  }

  private issueMessageId(operationId: string): string {
    const incarnation = this.db.prepare('SELECT incarnation FROM metadata').get()!.incarnation
    return issueMessageId(String(incarnation), operationId)
  }

  /** Freeze the namespace for a new outbound ID and resolve any previously retained original. */
  async resolveOutboundMessage(operationId: string, requestedId: string | undefined, ownsLocalMessage: boolean) {
    return this.withLock(async () => {
      operationId = nonEmpty(operationId, 'Message operation id')
      if (requestedId !== undefined) requestedId = nonEmpty(requestedId, 'Message ID')
      const route = this.messageRoute(operationId, requestedId)
      const existingId = !route && ownsLocalMessage ? this.operationMessageId(operationId) : undefined
      if (existingId && requestedId !== undefined && existingId !== requestedId) throw new AgentMuxError(
        'Message operation already names another original message.', 'MESSAGE_ID_CONFLICT')
      const originalId = !route && ownsLocalMessage ? existingId ?? requestedId : undefined
      const original = originalId === undefined ? null : this.message(originalId) ?? null
      const messageId = requestedId ?? route?.messageId ?? existingId ?? this.issueMessageId(operationId)
      return { messageId, route, original }
    }, true)
  }

  /** Atomic first binding and durability ACK precede any remote input or receipt lookup. */
  async claimMessageRoute(input: AgentMessageRoute): Promise<AgentMessageRoute> {
    const candidate = validateAgentMessageRoute(input)
    return this.withLock(async () => {
      const original = this.messageRoute(candidate.operationId, candidate.messageId)
      if (original) { assertAgentMessageRouteIntent(original, candidate); return original }
      if (this.operationMessageId(candidate.operationId) || this.message(candidate.messageId)) throw new AgentMuxError(
        'This message already belongs to the local journal. It cannot acquire a different route.', 'MESSAGE_ID_CONFLICT')
      await this.appendRecord({ kind: 'message-route', sequence: this.nextSequence, route: candidate })
      return candidate
    }, true)
  }

  private readonly fieldWindow = new MessageFieldWindow()
  clearFieldWindow(): void { this.fieldWindow.clear() }

  /** A field read needs the immutable envelope, never delivery or notification history.
   * Locate its exact binding and journal cut together, then encode outside the writer lock. */
  async readMessageField(input: AgentMuxMessageFieldRead,
    reauthorize: (message: { envelope: AgentMuxMessageFieldPage['envelope'] } | null) => Promise<void>): Promise<AgentMuxMessageFieldPage | null> {
    validateMessageFieldRead(input)
    const selected = await this.withLock(async () => {
      const byId = input.messageId !== undefined
      const row = this.db.prepare(`SELECT m.message_id, m.operation_id, m.message_sequence, (SELECT incarnation FROM metadata) AS incarnation
        FROM messages m JOIN records r ON r.sequence=m.message_sequence WHERE ${byId ? 'm.message_id' : 'm.operation_id'}=?`)
        .get(byId ? nonEmpty(input.messageId, 'Message id') : nonEmpty(input.operationId, 'Message operation id'))
      if (!row) { await reauthorize(null); return null }
      const original = { queueId: this.queueId, incarnation: String(row.incarnation), sequence: Number(row.message_sequence) }
      // Originals are append-only. A physical restoration can preserve the logical
      // incarnation. Never reuse an in-memory continuation across file replacement.
      const file = await lstat(this.path, { bigint: true }).catch(() => undefined)
      const key = file?.isFile() && file.ino !== 0n ? JSON.stringify([String(file.dev), String(file.ino), String(file.birthtimeNs), original.incarnation,
        original.sequence, row.message_id, row.operation_id, input.field]) : undefined
      const cached = key ? this.fieldWindow.get(key) : undefined
      if (cached) {
        await reauthorize({ envelope: JSON.parse(cached.header) })
        return { key, original, value: cached }
      }
      const record = this.db.prepare('SELECT json FROM records WHERE sequence=?').get(original.sequence)!
      const message = JSON.parse(String(record.json)) as JournalMessage
      const envelope = validateAgentMuxMessageEnvelope(message.envelope)
      if (message.kind !== 'message' || message.sequence !== original.sequence || envelope.messageId !== row.message_id ||
          envelope.operationId !== row.operation_id) throw new AgentMuxError('The original message binding changed.', 'AGENT_MESSAGE_SOURCE_CHANGED')
      await reauthorize({ envelope })
      return { key, original, value: envelope }
    })
    return selected && this.fieldWindow.read(selected.key, selected.value, input, selected.original)
  }

  /** Read the first original operation binding without replaying unrelated communication. */
  async readByOperationId(operationId: string,
    reauthorize?: (message: DurableAgentMuxMessage | null) => Promise<void>, notificationId?: string): Promise<DurableAgentMuxMessage | null> {
    return this.withLock(async () => {
      const messageId = this.operationMessageId(nonEmpty(operationId, 'Message operation id'))
      const message = messageId ? this.message(messageId, notificationId === undefined ? undefined : nonEmpty(notificationId, 'Notification ID'))! : null
      await reauthorize?.(message)
      return message
    })
  }

  /** Exact immutable message identity lookup; never discovers unrelated messages. */
  async readByMessageId(messageId: string,
    reauthorize?: (message: DurableAgentMuxMessage | null) => Promise<void>, notificationId?: string): Promise<DurableAgentMuxMessage | null> {
    return this.withLock(async () => {
      const message = this.message(nonEmpty(messageId, 'Message id'), notificationId === undefined ? undefined : nonEmpty(notificationId, 'Notification ID')) ?? null
      await reauthorize?.(message)
      return message
    })
  }

  /** A private observation cut, independent of consumption. No body crosses this boundary. */
  async messageChanges(after?: { incarnation: string; throughSequence: number }, signal?: AbortSignal) {
    const read = (db: DatabaseSync) => {
      const incarnation = String(db.prepare('SELECT incarnation FROM metadata').get()!.incarnation)
      const maximum = Number(db.prepare('SELECT COALESCE(MAX(sequence), 0) AS value FROM records').get()!.value)
      if (after && (after.incarnation !== incarnation || maximum < after.throughSequence)) throw new AgentMuxError(
        'The original message journal changed or moved backwards. Keep the existing reading window; explicitly inspect the original Host.', 'AGENT_MESSAGE_SOURCE_CHANGED')
      if (!after) return { cut: { incarnation, throughSequence: maximum }, changes: [], hasMore: false }
      const positions = db.prepare('SELECT sequence FROM message_observation_records WHERE sequence>? AND sequence<=? ORDER BY sequence LIMIT 100').all(after.throughSequence, maximum)
      const boundary = positions.length === 100 ? Number(positions.at(-1)!.sequence) : maximum
      const rows = db.prepare(messageObservationQuery).all(after.throughSequence, boundary)
      // Advance past unrelated journal facts without extracting their bodies.
      return { cut: { incarnation, throughSequence: boundary }, hasMore: positions.length === 100,
        changes: rows.filter(row => row.sender_kind === 'agent-session' && row.recipient_kind === 'agent-session')
          .map(row => ({ type: 'agent-message-changed' as const, sequence: Number(row.sequence), messageSequence: Number(row.message_sequence),
          recordKind: String(row.record_kind) as Extract<import('./types.js').AgentMuxClientEvent, { type: 'agent-message-changed' }>['recordKind'], messageId: String(row.message_id),
          senderSessionId: String(row.sender_id), recipientSessionId: String(row.recipient_id) })) }
    }
    return this.withLock(async () => {
      if (!after) this.db.exec(messageObservationJournalSchema)
      return read(this.db)
    }, false, { snapshot: !!after, ...(signal ? { signal } : {}) })
  }

  private directReplyPageScope(replyTo: string, participantSessionId: string, localRuntimeId: string | null) {
    const source = this.db.prepare(`SELECT json_extract(original.json, '$.envelope.threadId') AS thread,
      json_extract(original.json, '$.envelope.recipientSessionId') AS peer,
      COALESCE(json_extract(original.json, '$.envelope.recipientRuntimeId'), ?) AS peer_runtime
      FROM messages m JOIN records original ON original.sequence=m.message_sequence
      WHERE m.message_id=?
        AND json_extract(original.json, '$.envelope.sender.kind') = 'agent-session'
        AND json_extract(original.json, '$.envelope.sender.agentSessionId') = ?
        AND json_extract(original.json, '$.envelope.senderSessionId') = ?
        AND COALESCE(json_extract(original.json, '$.envelope.senderRuntimeId'), ?) IS ?
        AND json_extract(original.json, '$.envelope.recipient.kind') = 'agent-session'
        AND json_extract(original.json, '$.envelope.recipient.agentSessionId') = json_extract(original.json, '$.envelope.recipientSessionId')`)
      .get(localRuntimeId, replyTo, participantSessionId, participantSessionId, localRuntimeId, localRuntimeId)
    if (!source) throw new AgentMuxError('This original outgoing A2A message is unavailable to the selected participant.', 'MESSAGE_NOT_FOUND')
    this.db.exec(messageReplyJournalSchema)
    return {
      index: 'message_reply_chain',
      filter: `json_extract(original.json, '$.envelope.replyTo') = ?
        AND json_extract(original.json, '$.envelope.threadId') = ?
        AND json_extract(original.json, '$.envelope.senderSessionId') = ?
        AND json_extract(original.json, '$.envelope.recipientSessionId') = ?
        AND json_extract(original.json, '$.envelope.sender.agentSessionId') = json_extract(original.json, '$.envelope.senderSessionId')
        AND COALESCE(json_extract(original.json, '$.envelope.senderRuntimeId'), ?) IS ?
        AND COALESCE(json_extract(original.json, '$.envelope.recipientRuntimeId'), ?) IS ?
        AND m.recipient_id = ?
        AND m.message_id <> ?`,
      args: [replyTo, String(source.thread), String(source.peer), participantSessionId,
        localRuntimeId, source.peer_runtime === null ? null : String(source.peer_runtime), localRuntimeId, localRuntimeId, participantSessionId, replyTo]
    }
  }

  /** Browse the original journal without constructing bodies, delivery batches or consumer cursors. */
  async listMessages(input: AgentMuxMessageQuery, reauthorize: () => Promise<void>, participantRuntimeId?: string | null): Promise<AgentMuxMessagePage> {
    const participantSessionId = nonEmpty(input.participantSessionId, 'Message participant Session id')
    if (input.direction !== 'incoming' && input.direction !== 'outgoing') throw new AgentMuxError(
      'Message direction must be incoming or outgoing.', 'INVALID_CONTROL_REQUEST')
    const replyTo = parseMessageReplySelector(input)
    const limit = input.limit ?? 50, before = input.beforeSequence ?? Number.MAX_SAFE_INTEGER
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(before) || before < 1) throw new AgentMuxError(
      'Message page requires limit 1–100 and a positive original sequence cursor.', 'MESSAGE_BATCH_LIMIT_INVALID')
    return this.withLock(async () => {
      await reauthorize()
      const side = input.direction === 'incoming' ? 'recipient' : 'sender'
      // Each browsing scope opens only the index it consumes.
      if (replyTo === undefined) this.db.exec(dispatchDiscoveryJournalSchema)
      const scope = replyTo !== undefined ? this.directReplyPageScope(replyTo, participantSessionId, participantRuntimeId ?? null) : {
        index: `message_${side}`, filter: `json_extract(original.json, '$.envelope.${side}SessionId') = ?${participantRuntimeId === undefined ? '' :
          ` AND (json_extract(original.json, '$.envelope.${side}RuntimeId') IS NULL OR json_extract(original.json, '$.envelope.${side}RuntimeId')=?)`}`,
        args: [participantSessionId, ...(participantRuntimeId === undefined ? [] : [participantRuntimeId])]
      }
      const rows = this.db.prepare(`SELECT original.sequence,
        json_remove(original.json, '$.envelope.body', '$.envelope.application') AS metadata,
        substr(json_extract(original.json, '$.envelope.body'), 1, 240) AS preview,
        length(CAST(json_extract(original.json, '$.envelope.body') AS BLOB)) AS body_bytes,
        latest.json AS delivery
        FROM records original INDEXED BY ${scope.index}
        JOIN messages m ON m.message_sequence=original.sequence
        LEFT JOIN records latest ON latest.sequence=m.delivery_sequence
        WHERE json_extract(original.json, '$.kind') = 'message'
          AND ${scope.filter}
          AND json_extract(original.json, '$.envelope.sender.kind') = 'agent-session'
          AND json_extract(original.json, '$.envelope.recipient.kind') = 'agent-session'
          AND original.sequence < ? ORDER BY original.sequence DESC LIMIT ?`).all(...scope.args, before, limit + 1)
      const messages = rows.slice(0, limit).map(row => {
        const original = JSON.parse(String(row.metadata)) as { envelope: Omit<AgentMuxMessageEnvelope, 'body'> }
        const { body: _body, ...envelope } = validateAgentMuxMessageEnvelope({ ...original.envelope, body: '' })
        const last = row.delivery === null ? null : JSON.parse(String(row.delivery)) as Extract<JournalRecord, { kind: 'delivery' | 'delivery-issue' }>
        const delivery: AgentMuxMessageDeliveryState = last?.kind === 'delivery'
          ? { state: last.state, at: last.at, ...(last.reason === undefined ? {} : { reason: last.reason }) }
          : { state: 'queued', at: envelope.createdAt, ...(last ? { reason: last.reason } : {}) }
        return { sequence: Number(row.sequence), envelope, delivery,
          bodyPreview: String(row.preview).slice(0, 240), bodyBytes: Number(row.body_bytes),
          ...((original as JournalMessage).deliveryMode === 'reference' ? { deliveryMode: 'reference' as const,
            notification: this.messageNotification(envelope.messageId, envelope.recipientSessionId, undefined, (original as JournalMessage).inboxOnly) } : {}) } satisfies AgentMuxMessageMetadata
      })
      return { participantSessionId, direction: input.direction, ...(replyTo === undefined ? {} : { replyTo }), messages,
        nextBeforeSequence: rows.length > limit ? messages.at(-1)!.sequence : null }
    })
  }

  private broadcastIntent(operationId: string): { sequence: number; intent: AgentMuxMessageBroadcastIntent } | null {
    const row = this.db.prepare(`SELECT original.sequence, original.json FROM message_broadcasts b
      JOIN records original ON original.sequence=b.original_sequence WHERE b.operation_id=?`).get(operationId)
    if (!row) return null
    const record = JSON.parse(String(row.json)) as Extract<JournalRecord, { kind: 'broadcast' }>
    return { sequence: Number(row.sequence), intent: validateBroadcastIntent(record.intent) }
  }

  private applyBroadcastRecord(record: Extract<JournalRecord, { kind: 'broadcast' | 'broadcast-target' | 'broadcast-result' }>): void {
    if (record.kind === 'broadcast') {
      const intent = validateBroadcastIntent(record.intent)
      this.db.prepare('INSERT INTO message_broadcasts VALUES (?, ?)').run(intent.operationId, record.sequence)
      for (const target of intent.targets) this.db.prepare('INSERT INTO message_broadcast_targets VALUES (?, ?, ?, NULL, NULL)')
        .run(intent.operationId, target.agentSessionId, target.messageId)
      return
    }
    finiteTimestamp(record.at, 'Broadcast event time')
    const target = this.db.prepare('SELECT claim_sequence FROM message_broadcast_targets WHERE operation_id=? AND session_id=?')
      .get(record.operationId, record.agentSessionId)
    if (!target) throw new AgentMuxError('The broadcast event names no original target.', 'BROADCAST_TARGET_MISMATCH')
    if (record.kind === 'broadcast-target') {
      if (target.claim_sequence !== null) throw new AgentMuxError('The original broadcast target was already claimed.', 'BROADCAST_INTENT_CONFLICT')
      this.db.prepare('UPDATE message_broadcast_targets SET claim_sequence=? WHERE operation_id=? AND session_id=?')
        .run(record.sequence, record.operationId, record.agentSessionId)
    } else {
      if (target.claim_sequence === null || !['saved', 'not-applied', 'unconfirmed'].includes(record.outcome) ||
          record.issue && (typeof record.issue.code !== 'string' || !record.issue.code || typeof record.issue.message !== 'string')) throw new AgentMuxError(
        'The broadcast result has no original claim or outcome.', 'BROADCAST_INTENT_CONFLICT')
      this.db.prepare('UPDATE message_broadcast_targets SET result_sequence=? WHERE operation_id=? AND session_id=?')
        .run(record.sequence, record.operationId, record.agentSessionId)
    }
  }

  async readBroadcastIntent(operationId: string, reauthorize: () => Promise<void>): Promise<AgentMuxMessageBroadcastIntent | null> {
    return this.withLock(async () => { await reauthorize(); return this.broadcastIntent(nonEmpty(operationId, 'Broadcast operation ID'))?.intent ?? null })
  }

  /** Freeze all target identities in one existing journal transaction before any single send. */
  async claimBroadcast(value: AgentMuxMessageBroadcastIntent, reauthorize: () => Promise<void>): Promise<AgentMuxMessageBroadcastIntent> {
    const candidate = validateBroadcastIntent(value)
    return this.withLock(async () => {
      await reauthorize()
      const existing = this.broadcastIntent(candidate.operationId)
      if (existing) {
        // Resolution is not repeated on retries. A competing first resolver must agree with the
        // same user intent, then consume the first winner's frozen routes and unavailable targets.
        const same = (intent: AgentMuxMessageBroadcastIntent) => ({ author: intent.author, body: intent.body,
          sourceChannel: intent.sourceChannel, sourceDevice: intent.sourceDevice, targets: intent.targets.map(target => target.agentSessionId) })
        if (!isDeepStrictEqual(same(candidate), same(existing.intent))) throw new AgentMuxError('This broadcast operation has another original intent.', 'BROADCAST_INTENT_CONFLICT')
        return existing.intent
      }
      for (const target of candidate.targets) {
        if (this.operationMessageId(target.operationId) || this.db.prepare('SELECT 1 FROM messages WHERE message_id=?').get(target.messageId) ||
            this.messageRoute(target.operationId, target.messageId)) throw new AgentMuxError(
          'Another original message already owns this batch target identity. Keep both original operations; no target was sent.', 'BROADCAST_TARGET_ID_CONFLICT')
      }
      await this.appendRecord({ kind: 'broadcast', sequence: this.nextSequence, intent: candidate })
      return candidate
    }, true)
  }

  async claimBroadcastTarget(operationId: string, agentSessionId: string, reauthorize: () => Promise<void>): Promise<boolean> {
    return this.withLock(async () => {
      await reauthorize()
      const row = this.db.prepare('SELECT claim_sequence FROM message_broadcast_targets WHERE operation_id=? AND session_id=?').get(operationId, agentSessionId)
      if (!row) throw new AgentMuxError('The broadcast has no such original target.', 'BROADCAST_TARGET_MISMATCH')
      if (row.claim_sequence !== null) return false
      await this.appendRecord({ kind: 'broadcast-target', sequence: this.nextSequence, operationId, agentSessionId, at: Date.now() })
      return true
    }, true)
  }

  async recordBroadcastResult(operationId: string, agentSessionId: string, outcome: 'saved' | 'not-applied' | 'unconfirmed', issue?: AgentMuxBroadcastIssue): Promise<void> {
    await this.withLock(async () => {
      const original = this.broadcastIntent(operationId), target = original?.intent.targets.find(target => target.agentSessionId === agentSessionId)
      if (!target) throw new AgentMuxError('The broadcast has no such original target.', 'BROADCAST_TARGET_MISMATCH')
      const previous = this.db.prepare('SELECT result_sequence FROM message_broadcast_targets WHERE operation_id=? AND session_id=?').get(operationId, agentSessionId)!
      // The first effect outcome remains the original fact. Inspect may discover the same MID
      // after a lost ACK, without changing that historical outcome or issuing another send.
      if (previous.result_sequence !== null) return
      if (outcome === 'saved') {
        const message = this.message(target.messageId)
        if (!message || message.envelope.senderSessionId !== original!.intent.author.agentSessionId || message.envelope.senderRunId !== original!.intent.author.runId ||
            message.envelope.recipientSessionId !== target.agentSessionId || message.envelope.recipientRunId !== target.runId ||
            message.envelope.operationId !== target.operationId || message.envelope.body !== original!.intent.body) throw new AgentMuxError(
          'The saved target message is not confirmed by its original journal.', 'BROADCAST_TARGET_UNCONFIRMED')
      }
      await this.appendRecord({ kind: 'broadcast-result', sequence: this.nextSequence, operationId, agentSessionId, outcome, ...(issue ? { issue } : {}), at: Date.now() })
    }, true)
  }

  async inspectBroadcast(operationId: string, reauthorize: (authorSessionId?: string) => Promise<void>): Promise<AgentMuxMessageBroadcastReceipt | null> {
    return this.withLock(async () => {
      nonEmpty(operationId, 'Broadcast operation ID')
      const owner = this.db.prepare(`SELECT json_extract(original.json, '$.intent.author.agentSessionId') AS author
        FROM message_broadcasts batch JOIN records original ON original.sequence=batch.original_sequence WHERE batch.operation_id=?`).get(operationId)
      // Authorize the exact batch before decoding its original body or target receipts.
      await reauthorize(owner ? String(owner.author) : undefined)
      const original = this.broadcastIntent(operationId)
      if (!original) return null
      const positions = new Map(this.db.prepare(`SELECT target.session_id, target.claim_sequence, target.result_sequence, result.json FROM message_broadcast_targets target
        LEFT JOIN records result ON result.sequence=target.result_sequence WHERE target.operation_id=?`).all(operationId).map(position => [String(position.session_id), position]))
      const targets = original.intent.targets.map(target => {
        const position = positions.get(target.agentSessionId)!
        const result = position.json === null ? null : JSON.parse(String(position.json)) as Extract<JournalRecord, { kind: 'broadcast-result' }>
        const message = this.message(target.messageId)
        const confirmed = message && message.envelope.senderSessionId === original.intent.author.agentSessionId && message.envelope.senderRunId === original.intent.author.runId &&
          message.envelope.recipientSessionId === target.agentSessionId && message.envelope.recipientRunId === target.runId && message.envelope.operationId === target.operationId &&
          message.envelope.body === original.intent.body
        return { agentSessionId: target.agentSessionId, messageId: target.messageId, operationId: target.operationId, hostId: target.hostId, runId: target.runId,
          claimSequence: position.claim_sequence === null ? null : Number(position.claim_sequence),
          resultSequence: position.result_sequence === null ? null : Number(position.result_sequence),
          outcome: confirmed ? 'saved' : result?.outcome ?? (position.claim_sequence === null ? 'pending' : 'unconfirmed'),
          ...(result?.issue ? { issue: result.issue } : {}), ...(confirmed ? { message: { sequence: message.sequence, delivery: message.delivery,
            ...(message.deliveryMode === 'reference' ? { deliveryMode: 'reference' as const } : {}) } } : {}) } satisfies AgentMuxBroadcastTargetResult
      })
      return parseBroadcastReceipt({ operationId, sequence: original.sequence, author: original.intent.author,
        bodySHA256: createHash('sha256').update(original.intent.body).digest('hex'), bodyBytes: Buffer.byteLength(original.intent.body), createdAt: original.intent.createdAt, targets }, operationId)
    })
  }

  /** Read exact original event metadata from both sides without decoding any message body. */
  async listMessageEvents(input: AgentMuxMessageEventsQuery, reauthorize: () => Promise<void>, participantRuntimeId?: string | null): Promise<AgentMuxMessageEventsPage> {
    input = parseMessageEventsQuery(input)
    const participant = input.participantSessionId, after = input.afterSequence ?? 0, limit = input.limit ?? 50
    const backward = input.latest === true || input.beforeSequence !== undefined
    return this.withLock(async () => {
      await reauthorize()
      initializeMessageEventIndex(this.db)
      const incarnation = String(this.db.prepare('SELECT incarnation FROM metadata').get()!.incarnation)
      if (input.incarnation !== undefined && input.incarnation !== incarnation || input.throughSequence !== undefined && input.incarnation === undefined) throw new AgentMuxError(
        'Keep the original journal incarnation with its frozen message event boundary.', 'MESSAGE_EVENT_SOURCE_CHANGED')
      const latest = this.nextSequence - 1, through = input.throughSequence ?? latest
      if (through > latest) throw new AgentMuxError('The selected message journal boundary has not been recorded.', 'INVALID_CONTROL_REQUEST')
      const scope = input.messageId !== undefined ? ' AND message_id=?' : input.broadcastOperationId !== undefined
        ? ' AND message_id IN (SELECT message_id FROM message_broadcast_targets WHERE operation_id=?)' : ''
      const referenceScope = scope.replaceAll('message_id', 'position.message_id')
        .replace('SELECT position.message_id FROM', 'SELECT message_id FROM')
      const scopeArgs = input.messageId !== undefined ? [input.messageId] : input.broadcastOperationId !== undefined ? [input.broadcastOperationId] : []
      const qualify = (column: string) => participantRuntimeId === undefined ? '' : ` AND EXISTS (
        SELECT 1 FROM messages auth_m JOIN records auth_r ON auth_r.sequence=auth_m.message_sequence
        WHERE auth_m.message_id=${column} AND (
          json_extract(auth_r.json, '$.envelope.senderSessionId')=? AND (json_extract(auth_r.json, '$.envelope.senderRuntimeId') IS NULL OR json_extract(auth_r.json, '$.envelope.senderRuntimeId')=?) OR
          json_extract(auth_r.json, '$.envelope.recipientSessionId')=? AND (json_extract(auth_r.json, '$.envelope.recipientRuntimeId') IS NULL OR json_extract(auth_r.json, '$.envelope.recipientRuntimeId')=?)))`
      const authorityArgs = participantRuntimeId === undefined ? [] : [participant, participantRuntimeId, participant, participantRuntimeId]
      const index = scope ? ' INDEXED BY message_event_by_message' : ''
      const before = input.beforeSequence === undefined ? '' : ' AND event_sequence<?'
      const rows = this.db.prepare(`WITH selected AS (
        SELECT DISTINCT event_sequence FROM message_event_positions${index}
          WHERE participant_id=? AND event_sequence>? AND event_sequence<=?${before}${scope}${qualify('message_event_positions.message_id')}
          ORDER BY event_sequence ${backward ? 'DESC' : 'ASC'} LIMIT ?)
      SELECT event.sequence, json_extract(event.json, '$.kind') AS kind,
        COALESCE(json_extract(event.json, '$.at'), json_extract(event.json, '$.envelope.createdAt')) AS at,
        COALESCE(json_extract(event.json, '$.notificationId'), json_extract(event.json, '$.notification.notificationId')) AS notification_id,
        COALESCE(json_extract(event.json, '$.state'), json_extract(event.json, '$.notification.state')) AS state,
        json_extract(event.json, '$.reason') AS reason, json_extract(event.json, '$.replyMessageId') AS reply_id,
        json_extract(event.json, '$.eventKind') AS event_kind,
        (SELECT json_group_array(json_object('messageId', m.message_id,
          'senderSessionId', json_extract(original.json, '$.envelope.senderSessionId'),
          'senderRunId', json_extract(original.json, '$.envelope.senderRunId'),
          'senderRuntimeId', json_extract(original.json, '$.envelope.senderRuntimeId'),
          'recipientRuntimeId', json_extract(original.json, '$.envelope.recipientRuntimeId'),
          'recipientSessionId', json_extract(original.json, '$.envelope.recipientSessionId'),
          'recipientRunId', json_extract(original.json, '$.envelope.recipientRunId'),
          'threadId', json_extract(original.json, '$.envelope.threadId'), 'replyTo', json_extract(original.json, '$.envelope.replyTo'),
          'broadcast', CASE WHEN batch.original_sequence IS NULL THEN NULL ELSE json_object('operationId', batch.operation_id, 'sequence', batch.original_sequence) END))
          FROM message_event_positions position JOIN messages m ON m.message_id=position.message_id
          JOIN records original ON original.sequence=m.message_sequence
          LEFT JOIN message_broadcast_targets target ON target.message_id=m.message_id
          LEFT JOIN message_broadcasts batch ON batch.operation_id=target.operation_id
          WHERE position.participant_id=? AND position.event_sequence=event.sequence${referenceScope}${qualify('position.message_id')}) AS references_json
      FROM selected JOIN records event ON event.sequence=selected.event_sequence ORDER BY event.sequence ${backward ? 'DESC' : 'ASC'}`)
        .all(participant, after, through, ...(input.beforeSequence === undefined ? [] : [input.beforeSequence]), ...scopeArgs, ...authorityArgs, limit + 1, participant, ...scopeArgs, ...authorityArgs)
      const selected = rows.slice(0, limit)
      if (backward) selected.reverse()
      const events = selected.map(row => ({ sequence: Number(row.sequence), kind: row.kind, at: row.at === null ? null : Number(row.at),
        messages: (JSON.parse(String(row.references_json)) as Array<import('./agent-message-events.js').AgentMuxMessageEventReference & { broadcast: unknown }>).map(ref => {
          return Object.fromEntries(Object.entries(ref).filter(([key, value]) =>
            value !== null || !['broadcast', 'senderRuntimeId', 'recipientRuntimeId', 'senderRunId', 'recipientRunId'].includes(key)
          )) as import('./agent-message-events.js').AgentMuxMessageEventReference
        }),
        ...(row.notification_id === null ? {} : { notificationId: String(row.notification_id) }),
        ...(row.state === null ? {} : { state: String(row.state) }), ...(row.reason === null ? {} : { reason: String(row.reason) }),
        ...(row.reply_id === null ? {} : { replyMessageId: String(row.reply_id) }), ...(row.event_kind === null ? {} : { eventKind: String(row.event_kind) }) }))
      return parseMessageEventsPage({ participantSessionId: participant, afterSequence: after, latest: input.latest ?? false,
        beforeSequence: input.beforeSequence ?? null, throughSequence: through, incarnation, messageId: input.messageId ?? null, broadcastOperationId: input.broadcastOperationId ?? null, events,
        nextAfterSequence: !backward && rows.length > limit ? events.at(-1)!.sequence : null,
        nextBeforeSequence: backward && rows.length > limit ? events[0]!.sequence : null }, input)
    })
  }

  async listAfter(sequence = 0): Promise<readonly DurableAgentMuxMessage[]> {
    return this.withLock(async () => this.db.prepare(
      'SELECT message_id FROM messages WHERE message_sequence > ? ORDER BY message_sequence').all(sequence)
      .map(row => this.message(String(row.message_id))!))
  }

  async readJournal(): Promise<readonly AgentMuxMessageJournalRecord[]> {
    return this.withLock(async () => this.db.prepare('SELECT json FROM records ORDER BY sequence').all()
      .map(row => decodeMessageJournalRecord(this.db, String(row.json))))
  }

  async check(
    input: AgentMuxDeliveryReader & { readonly limit: number },
    reauthorize: () => Promise<void>
  ): Promise<AgentMuxDeliveryBatch> {
    const identity = reader(input)
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new AgentMuxError('Message batch limit must be an integer from 1 to 100.', 'MESSAGE_BATCH_LIMIT_INVALID')
    }
    return this.withLock(async () => {
      await reauthorize()
      const previous = this.consumer(identity.consumerId)
      const replacement = previous !== undefined && previous.readerRun.runId !== identity.readerRun.runId
      const pending = previous?.deliveryIds.length ? previous.deliveryIds
        : this.inboxIds(identity.consumerId, previous?.acked ?? 0, input.limit)
      const current = replacement ? { ...previous, generation: previous.generation + 1 } : previous
      const batch = checkDeliveries(this.batchQueue(identity.consumerId, current, pending), identity.consumerId, input.limit)
      const changed = replacement || (previous?.deliveryIds.length ?? 0) === 0 && batch.deliveryIds.length > 0
      if (changed) {
        await this.appendRecord({ kind: 'consumer-check', sequence: this.nextSequence,
          ...identity, generation: batch.generation, deliveryIds: batch.deliveryIds })
      }
      return { ...identity, generation: batch.generation,
        messages: batch.deliveryIds.map((messageId) => structuredClone(this.message(messageId)!)) }
    }, true)
  }

  async ack(
    input: AgentMuxDeliveryReader & { readonly generation: number },
    reauthorize: () => Promise<void>
  ): Promise<AgentMuxDeliveryAcknowledgement> {
    const identity = reader(input)
    assertGeneration(input.generation)
    return this.withLock(async () => {
      await reauthorize()
      const current = this.consumer(identity.consumerId)
      const record: JournalAck = { kind: 'consumer-ack', sequence: this.nextSequence,
        ...identity, generation: input.generation, deliveryIds: current?.deliveryIds ?? [] }
      const next = this.cursorAfterAck(record) // Validate before writing, including the pure generation fence.
      await this.appendRecord(record)
      return { ...identity, acknowledgedMessageIds: [...record.deliveryIds], nextGeneration: next.generation }
    }, true)
  }

  private dispatchMessage(messageId: string): DispatchMessage {
    const message = this.message(nonEmpty(messageId, 'Dispatch message id'))
    if (!message) {
      throw new AgentMuxError('A referenced Dispatch message is not retained in this journal.', 'DISPATCH_MESSAGE_UNAVAILABLE')
    }
    // The original creation envelope honestly predates its Run. The same journal's
    // immutable delivery condition supplies that Run only for this admission projection.
    const envelope = message.envelope.recipientRunId === null && message.promptCondition
      ? { ...message.envelope, recipientRunId: message.promptCondition.expectedRun.runId } : message.envelope
    assertDispatchMessage(envelope)
    return { original: message, admitted: envelope }
  }

  private dispatchProjection(sourceMessageId: string, facts = this.dispatchFacts(nonEmpty(sourceMessageId, 'Dispatch source message id'))): { dispatch: Dispatch; messages: readonly AgentMuxMessageEnvelope[] } {
    if (!facts) throw new AgentMuxError('This source message has no open Dispatch.', 'DISPATCH_NOT_FOUND')
    const source = this.dispatchMessage(sourceMessageId).admitted
    let dispatch = openDispatch(source, facts.openedAt)
    const messages = [source]
    for (const event of facts.events) {
      const reply = this.dispatchMessage(event.replyMessageId).admitted
      messages.push(reply)
      dispatch = recordDispatchEvent(dispatch, reply, event.kind, event.at, event.authority)
    }
    return { dispatch, messages }
  }

  async openDispatch(
    input: { readonly callerAgentSessionId: string; readonly sourceMessageId: string },
    reauthorize: (messages: readonly AgentMuxMessageEnvelope[]) => Promise<void>
  ): Promise<Dispatch> {
    return this.withLock(async () => {
      const source = this.dispatchMessage(input.sourceMessageId).admitted
      const facts = this.dispatchFacts(input.sourceMessageId)
      const existing = facts ? this.dispatchProjection(input.sourceMessageId, facts) : null
      const dispatch = existing?.dispatch ?? openDispatch(source, Date.now())
      await reauthorize(existing?.messages ?? [source])
      if (input.callerAgentSessionId !== dispatch.ownerAgentSessionId) {
        throw new AgentMuxError('Only the source sender can open this Dispatch.', 'DISPATCH_PARTICIPANT_MISMATCH')
      }
      if (!existing) await this.appendRecord({ kind: 'dispatch-open', sequence: this.nextSequence,
        sourceMessageId: dispatch.sourceMessageId, at: dispatch.openedAt })
      return structuredClone(dispatch)
    }, true)
  }

  async recordDispatchEvent(
    input: { readonly callerAgentSessionId: string; readonly sourceMessageId: string; readonly replyMessageId: string; readonly kind: DispatchEventKind },
    reauthorize: (messages: readonly AgentMuxMessageEnvelope[]) => Promise<void>
  ): Promise<Dispatch> {
    return this.withLock(async () => {
      assertDispatchEventKind(input.kind)
      const { dispatch, messages } = this.dispatchProjection(input.sourceMessageId)
      const reply = this.dispatchMessage(input.replyMessageId).admitted
      await reauthorize([...messages, reply])
      const actor = input.kind === 'cleanup' ? dispatch.ownerAgentSessionId : dispatch.workerAgentSessionId
      if (input.callerAgentSessionId !== actor) {
        throw new AgentMuxError('This caller cannot report that Dispatch event.', 'DISPATCH_PARTICIPANT_MISMATCH')
      }
      const next = recordDispatchEvent(dispatch, reply, input.kind, Date.now())
      if (next !== dispatch) await this.appendRecord({ kind: 'dispatch-event', sequence: this.nextSequence,
        sourceMessageId: input.sourceMessageId, replyMessageId: input.replyMessageId,
        eventKind: input.kind, at: next.events.at(-1)!.at })
      return structuredClone(next)
    }, true)
  }

  async showDispatch(
    input: { readonly callerAgentSessionId: string; readonly sourceMessageId: string },
    reauthorize: (messages: readonly AgentMuxMessageEnvelope[]) => Promise<void>
  ): Promise<Dispatch> {
    return this.withLock(async () => {
      const { dispatch, messages } = this.dispatchProjection(input.sourceMessageId)
      await reauthorize(messages)
      if (input.callerAgentSessionId !== dispatch.ownerAgentSessionId && input.callerAgentSessionId !== dispatch.workerAgentSessionId) {
        throw new AgentMuxError('Only a Dispatch participant can inspect it.', 'DISPATCH_PARTICIPANT_MISMATCH')
      }
      return structuredClone(dispatch)
    })
  }

  private dispatchReplies(dispatch: Dispatch, snapshot = false): readonly DispatchMessage[] {
    if (!snapshot) this.db.exec(messageReplyJournalSchema)
    // Keep IDs JSON-encoded through SQLite so invalid embedded NULs cannot alias a seen message.
    const select = this.db.prepare(`SELECT json_extract(json, '$.envelope.messageId',
        '$.envelope.senderRuntimeId', '$.envelope.recipientRuntimeId') AS candidate
      FROM records INDEXED BY message_reply_chain
      WHERE json_extract(json, '$.kind') = 'message'
        AND json_extract(json, '$.envelope.replyTo') = ?
        AND json_extract(json, '$.envelope.threadId') = ?
        AND json_extract(json, '$.envelope.senderSessionId') = ?
        AND json_extract(json, '$.envelope.recipientSessionId') = ?
        AND json_extract(json, '$.envelope.sender.kind') = 'agent-session'
        AND json_extract(json, '$.envelope.recipient.kind') = 'agent-session'`)
    const pending = [dispatch.sourceMessageId], seen = new Set(pending)
    const replies: DispatchMessage[] = []
    for (let index = 0; index < pending.length; index++) {
      for (const [sender, recipient, senderRuntime, recipientRuntime] of [[dispatch.ownerAgentSessionId, dispatch.workerAgentSessionId, dispatch.ownerRuntimeId, dispatch.workerRuntimeId],
        [dispatch.workerAgentSessionId, dispatch.ownerAgentSessionId, dispatch.workerRuntimeId, dispatch.ownerRuntimeId]]) {
        for (const row of select.all(pending[index]!, dispatch.threadId, sender!, recipient!)) {
          const [id, from, to] = JSON.parse(String(row.candidate)) as [string, string | null, string | null]
          if (senderRuntime !== undefined && from !== senderRuntime || recipientRuntime !== undefined && to !== recipientRuntime) continue
          if (seen.has(id)) continue
          replies.push(this.dispatchMessage(id))
          seen.add(id); pending.push(id)
        }
      }
    }
    return replies.sort((left, right) => left.original.sequence - right.original.sequence)
  }

  /** Exact signed thread export uses the existing reply index without a second queue. */
  async readFederatedThread(sourceMessageId: string): Promise<{ source: DurableAgentMuxMessage; replies: readonly DurableAgentMuxMessage[]; dispatchEvents: AgentMuxSignedDispatchEvent[] }> {
    return this.withLock(async () => {
      const source = this.message(nonEmpty(sourceMessageId, 'Original source message'))
      if (!source?.provenance) throw new AgentMuxError('The original signed source is unavailable. Keep its identity.', 'MESSAGE_NOT_FOUND')
      const events = this.db.prepare('SELECT r.json FROM dispatch_events e JOIN records r ON r.sequence=e.event_sequence WHERE e.source_message_id=? ORDER BY e.event_sequence').all(sourceMessageId)
        .flatMap(row => { const record = JSON.parse(String(row.json)) as Extract<JournalRecord, { kind: 'dispatch-event' }>; return record.authority ? [parseSignedDispatchEvent(record.authority)] : [] })
      const replies = this.dispatchReplies(openDispatch(source.envelope, source.envelope.createdAt))
      return structuredClone({ source, replies: replies.map(reply => reply.original), dispatchEvents: events })
    })
  }

  async readOriginalDispatchEvent(sourceMessageId: string, replyMessageId: string): Promise<DispatchEvent | null> {
    return this.withLock(async () => {
      const row = this.db.prepare('SELECT r.json FROM dispatch_events e JOIN records r ON r.sequence=e.event_sequence WHERE e.source_message_id=? AND e.reply_message_id=?').get(sourceMessageId, replyMessageId)
      if (!row) return null
      const event = JSON.parse(String(row.json)) as Extract<JournalRecord, { kind: 'dispatch-event' }>
      return { kind: event.eventKind, replyMessageId, at: event.at, ...(event.authority ? { authority: parseSignedDispatchEvent(event.authority) } : {}) }
    })
  }

  /** A worker fact can precede a local owner-open projection; it never invents that open. */
  async appendSignedDispatchEvent(value: AgentMuxSignedDispatchEvent, reauthorize: () => Promise<void>): Promise<AgentMuxSignedDispatchEvent> {
    const event = parseSignedDispatchEvent(value)
    return this.withLock(async () => {
      const source = this.message(event.sourceMessageId), reply = this.message(event.replyMessageId)
      if (!source?.provenance || !reply?.provenance) throw new AgentMuxError('The original signed Dispatch messages are unavailable. Keep the event and its exact messages.', 'DISPATCH_MESSAGE_UNAVAILABLE')
      const packet = (message: DurableAgentMuxMessage) => parseSignedMessage({ envelope: message.envelope, execution: message.execution, sourceChannel: message.sourceChannel, provenance: message.provenance })
      assertSignedDispatchLineage(packet(source), packet(reply), event)
      await reauthorize()
      const row = this.db.prepare('SELECT r.json FROM dispatch_events e JOIN records r ON r.sequence=e.event_sequence WHERE e.source_message_id=? AND e.reply_message_id=?').get(event.sourceMessageId, event.replyMessageId)
      const previous = row && JSON.parse(String(row.json)) as Extract<JournalRecord, { kind: 'dispatch-event' }> | undefined
      if (previous && (previous.eventKind !== event.kind || previous.at !== event.at || previous.authority && JSON.stringify(previous.authority) !== JSON.stringify(event))) throw new AgentMuxError('The original Dispatch event already has different frozen facts.', 'DISPATCH_EVENT_CONFLICT')
      if (previous?.authority) return parseSignedDispatchEvent(previous.authority)
      await this.appendRecord({ kind: 'dispatch-event', sequence: this.nextSequence, sourceMessageId: event.sourceMessageId,
        replyMessageId: event.replyMessageId, eventKind: event.kind, at: event.at, authority: event })
      return structuredClone(event)
    }, true)
  }

  /** Trusted original-owner check after the full participant read. Never open a
   * Dispatch, initialize indexes or await identity diagnostics at this point. */
  async readDispatchSnapshot(sourceMessageId: string, signal?: AbortSignal) {
    const snapshot = await this.readInputSnapshot(async () => {
      const { dispatch } = this.dispatchProjection(sourceMessageId)
      const replies = this.dispatchReplies(dispatch, true)
      return { source: this.dispatchMessage(sourceMessageId).original, replies: replies.map(reply => reply.original) }
    }, signal)
    if (!snapshot) throw new AgentMuxError('The original Dispatch journal is unavailable.', 'CONTROL_UNAVAILABLE')
    return snapshot
  }

  /** No cursor or consumption mutation. Only the original participants may use Agent authority. */
  async readDispatch(
    input: { readonly sourceMessageId: string; readonly callerAgentSessionId?: string },
    reauthorize: (source: AgentMuxMessageEnvelope) => Promise<void>,
    diagnose: (messages: readonly AgentMuxMessageEnvelope[]) => Promise<readonly DispatchIdentityDiagnostic[]>
  ): Promise<DispatchObservation> {
    return this.withLock(async () => {
      const { dispatch, messages } = this.dispatchProjection(input.sourceMessageId)
      if (input.callerAgentSessionId !== undefined && input.callerAgentSessionId !== dispatch.ownerAgentSessionId &&
        input.callerAgentSessionId !== dispatch.workerAgentSessionId) throw new AgentMuxError(
        'Only a Dispatch participant can read it with Agent authority.', 'DISPATCH_PARTICIPANT_MISMATCH')
      const source = messages[0]!
      await reauthorize(source)
      const replies = this.dispatchReplies(dispatch)
      // Verify the complete chain, including replies without a Dispatch event,
      // before the final authorization and the single participant observation.
      const chain = [source, ...replies.map(reply => reply.admitted)]
      await reauthorize(source)
      const identityDiagnostics = await diagnose(chain)
      return structuredClone({ dispatch, source: this.message(dispatch.sourceMessageId)!, replies: replies.map(reply => reply.original), identityDiagnostics })
    })
  }

  async listDispatches(
    input: { readonly participantSessionId: string; readonly afterSourceMessageId?: string; readonly limit?: number },
    reauthorize: () => Promise<void>, participantRuntimeId?: string | null
  ): Promise<DispatchPage> {
    const participantSessionId = nonEmpty(input.participantSessionId, 'Dispatch participant Session id')
    const limit = input.limit ?? 50
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new AgentMuxError(
      'Dispatch page limit must be an integer from 1 to 100.', 'MESSAGE_BATCH_LIMIT_INVALID')
    return this.withLock(async () => {
      await reauthorize()
      // Only this discovery operation creates its related projection. Failure to
      // initialize a discovery index cannot become an admission gate for input.
      this.db.exec(dispatchDiscoveryJournalSchema)
      let after = 0
      if (input.afterSourceMessageId !== undefined) {
        const cursor = this.dispatchProjection(input.afterSourceMessageId).dispatch
        if (!(cursor.ownerAgentSessionId === participantSessionId && (participantRuntimeId === undefined || cursor.ownerRuntimeId === undefined || cursor.ownerRuntimeId === participantRuntimeId) || cursor.workerAgentSessionId === participantSessionId && (participantRuntimeId === undefined || cursor.workerRuntimeId === undefined || cursor.workerRuntimeId === participantRuntimeId))) throw new AgentMuxError(
          'The original page cursor belongs to another participant.', 'DISPATCH_PARTICIPANT_MISMATCH')
        after = Number(this.db.prepare('SELECT open_sequence FROM dispatches WHERE source_message_id=?').get(cursor.sourceMessageId)!.open_sequence)
      }
      // Each side starts from its own expression index, rather than scanning every dispatch
      // or discovering unrelated Sessions. UNION also removes self-directed duplicates.
      const sources = this.db.prepare(`SELECT d.source_message_id, d.open_sequence FROM (
        SELECT sequence FROM records INDEXED BY message_sender
          WHERE json_extract(json, '$.kind') = 'message' AND json_extract(json, '$.envelope.senderSessionId') = ? ${participantRuntimeId === undefined ? '' : "AND (json_extract(json, '$.envelope.senderRuntimeId') IS NULL OR json_extract(json, '$.envelope.senderRuntimeId')=?)"}
        UNION
        SELECT sequence FROM records INDEXED BY message_recipient
          WHERE json_extract(json, '$.kind') = 'message' AND json_extract(json, '$.envelope.recipientSessionId') = ? ${participantRuntimeId === undefined ? '' : "AND (json_extract(json, '$.envelope.recipientRuntimeId') IS NULL OR json_extract(json, '$.envelope.recipientRuntimeId')=?)"}
      ) original JOIN messages m ON m.message_sequence=original.sequence
        JOIN dispatches d ON d.source_message_id=m.message_id
        WHERE d.open_sequence > ? ORDER BY d.open_sequence LIMIT ?`).all(participantSessionId, ...(participantRuntimeId === undefined ? [] : [participantRuntimeId]), participantSessionId, ...(participantRuntimeId === undefined ? [] : [participantRuntimeId]), after, limit + 1)
      const page = sources.slice(0, limit).map(row => this.dispatchProjection(String(row.source_message_id)).dispatch)
      return structuredClone({ participantSessionId, dispatches: page,
        nextSourceMessageId: sources.length > limit ? page.at(-1)!.sourceMessageId : null })
    })
  }

  private receipt(message: DurableAgentMuxMessage): AgentMuxMessageReceipt {
    const key = message.envelope.recipientSessionId && message.envelope.recipientRunId
      ? { kind: 'message' as const, agentSessionId: message.envelope.recipientSessionId,
        expectedRun: { runId: message.envelope.recipientRunId }, messageId: message.envelope.messageId } : undefined
    const input = key && message.deliveryMode !== 'outbox' ? this.input(key) : undefined
    return {
      queueId: this.queueId,
      receiptId: `${this.queueId}:${message.sequence}:${message.envelope.messageId}`,
      messageId: message.envelope.messageId,
      sequence: message.sequence,
      envelope: structuredClone(message.envelope),
      delivery: { ...message.delivery },
      ...(message.deliveryMode === undefined ? {} : { deliveryMode: message.deliveryMode, ...(message.notification ? { notification: structuredClone(message.notification) } : {}) }),
      ...(message.provenance ? { provenance: structuredClone(message.provenance), transport: message.transport } : {}),
      ...(message.peerInbox ? { peerInbox: structuredClone(message.peerInbox) } : {}),
      ...(message.promptCondition === undefined ? {} : { promptCondition: structuredClone(message.promptCondition) }),
      ...(message.admissionIntent === undefined ? {} : { admissionIntent: structuredClone(message.admissionIntent) }),
      ...(message.sourceChannel === undefined ? {} : { sourceChannel: message.sourceChannel }),
      ...(message.sourceDevice === undefined ? {} : { sourceDevice: { ...message.sourceDevice } }),
      ...(input ? { input } : {})
    }
  }
}

export async function appendGlobalMessage(input: AgentMuxMessageAppendInput, path = defaultAgentMuxMessageQueuePath(), newMessage?: { deliveryMode?: 'reference' | 'outbox'; provenance?: AgentMuxMessageProvenance; reauthorize?: () => Promise<void>; admissionIntent?: AgentPromptAdmissionIntent; inputEnvironment?: AgentInputJournalIntent['environment'] }): Promise<AgentMuxMessageReceipt> {
  return await new DurableAgentMuxMessageQueue(path).append(input, newMessage)
}

export async function recordGlobalMessageDelivery(messageId: string, state: Exclude<AgentDeliveryState, 'queued'>, at = Date.now(), reason?: string, path = defaultAgentMuxMessageQueuePath()): Promise<AgentMuxMessageReceipt> {
  return await new DurableAgentMuxMessageQueue(path).recordDelivery(messageId, state, at, reason)
}

export async function prepareGlobalMessagePrompt(messageId: string,
  capture: (envelope: AgentMuxMessageEnvelope) => Promise<AgentPromptCondition>, path = defaultAgentMuxMessageQueuePath()
): Promise<AgentPromptCondition> {
  return await new DurableAgentMuxMessageQueue(path).preparePrompt(messageId, capture)
}

export async function recordGlobalMessageDeliveryIssue(messageId: string, reason: string, at = Date.now(),
  path = defaultAgentMuxMessageQueuePath()
): Promise<AgentMuxMessageReceipt> {
  return await new DurableAgentMuxMessageQueue(path).recordDeliveryIssue(messageId, reason, at)
}

/** The selected Host route encloses the original queue/cut; it never relabels an input key or inner cursor. */
export async function readRoutedInputMailbox(
  value: import('./agent-input-mailbox.js').AgentInputMailboxRead & { hostId: string },
  read: (input: import('./agent-input-mailbox.js').AgentInputMailboxRead) => Promise<import('./agent-input-mailbox.js').AgentInputMailboxPage>
): Promise<import('./agent-input-mailbox.js').AgentInputMailboxPage & { hostId: string }> {
  const { hostId, ...request } = value
  const input = parseAgentInputMailboxRead(request)
  if (typeof hostId !== 'string' || !hostId || hostId.length > 4096 || /[\0\r\n]/u.test(hostId)) throw new AgentMuxError('The original mailbox route is invalid.', 'INVALID_AGENT_INPUT_READ')
  type Route = { version: 1; hostId: string; agentSessionId: string; queueId: string; cut: { incarnation: string; throughSequence: number }; cursor: string }
  const encode = (route: Route) => {
    const body = Buffer.from(JSON.stringify(route)).toString('base64url')
    return body + '.' + createHmac('sha256', inputMailboxCursorKey).update('input-mailbox-route\0').update(body).digest('base64url')
  }
  let original: Route | undefined
  if (input.cursor) {
    try {
      const [body, signature, extra] = input.cursor.split('.')
      if (!body || !signature || extra) throw Error()
      const expected = createHmac('sha256', inputMailboxCursorKey).update('input-mailbox-route\0').update(body).digest(), actual = Buffer.from(signature, 'base64url')
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw Error()
      original = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Route
      if (original.version !== 1 || original.hostId !== hostId || original.agentSessionId !== input.agentSessionId || typeof original.cursor !== 'string' || !original.cursor) throw Error()
    } catch { throw new AgentMuxError('The mailbox continuation does not belong to this exact Host route and recipient.', 'INVALID_AGENT_INPUT_CURSOR') }
  }
  const { parseAgentInputMailboxPage } = await import('./agent-input-mailbox-codec.js')
  const budget = input.maxBytes ?? 64 * 1024
  let sourceBudget = budget
  for (let attempt = 0; attempt < 4; attempt++) {
    const sourceInput = { ...input, ...(original ? { cursor: original.cursor } : {}), maxBytes: sourceBudget }
    const page = parseAgentInputMailboxPage(await read(sourceInput), sourceInput)
    if (original && (page.queueId !== original.queueId || !isDeepStrictEqual(page.cut, original.cut))) throw new AgentMuxError('The mailbox response belongs to another original journal or accepted cut.', 'CONTROL_PROTOCOL_ERROR')
    const nextCursor = page.nextCursor === null ? null : encode({ version: 1, hostId, agentSessionId: input.agentSessionId, queueId: page.queueId, cut: page.cut, cursor: page.nextCursor })
    const result = { ...page, hostId, budgetBytes: budget, nextCursor }, overflow = Buffer.byteLength(JSON.stringify(result)) - budget
    if (overflow <= 0) return result
    sourceBudget -= overflow + 128
    if (sourceBudget < 4096) break
  }
  throw new AgentMuxError('The original route envelope cannot fit this mailbox read. Increase maxBytes; no input was changed.', 'AGENT_INPUT_READ_BUDGET')
}
