import { readPublication, rewriteCancelledImage, storeCancellation } from './publication-cancelled-image.js'
import { connectionApplicationScope } from '@agentmux/core/connections'
import { sourceReviewItems, recoveryRecordClosed } from './publication-source-review.js'
import type { ConnectionSourceReview, ConnectionSourceReviewAction } from '@agentmux/core/connections'
import { queryInputPosition, queryInputPage, queryInputPending, queryInputReceipt, type QueryInputPosition } from './publication-query-input.js'
import { conversationOriginalInput, isCompleteConversationRecord } from '@agentmux/core/conversation'
import { closeQueryFeedbackForReply, projectQueryFeedback, queueQueryFeedback, queryFeedbackOperationId, reconcileQueryFeedback } from './publication-query-feedback.js'
import { originalFinalReply } from './publication-original-reply.js'
import { externalConversationAuthor, externalConversationRecordId } from '@agentmux/core'
import { createHash } from 'node:crypto'
import { publicationRateLimitObservation, publicationRateLimitScopes, type PublicationRateLimitAdvice, type PublicationRateLimitObservation, type PublicationRateLimitScopes, type PublicationRateLimitCursor, type PublicationRateLimitPendingCursor } from './publication-rate-limit.js'
import { publicationImage, type PublicationImage, type PublicationFile, type ResourceUploadReceipt, type ResolvedPublicationPart } from './publication-resource.js'
import { publicationContent, publicationPartKey, type PublicationContentPlan } from './publication-content.js'
import { publicationInputAlias } from './publication-input-alias.js'
import { replyRecord, replyMetadata, type ReplyPublicationMetadata, type ReplyFact, type ReplyProjection } from './publication-reply-metadata.js'
export type { ReplyPublicationMetadata } from './publication-reply-metadata.js'
import type { PublicationA2A, PublicationOriginalMessage } from './publication-a2a.js'
import type { PublicationSpeaker, PublicationSpeakerDetails } from './publication-speaker.js'
import type { PublicationCardAdapter, PublicationCardPreparation, PublicationPortrait, CardCreateReceipt, PortraitReceipt } from './publication-card.js'
import { parsePreparedPublication, publicationSpeechText, type PreparedPublication, type PublicationPreparer } from './publication-wire.js'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { AgentMuxError, type AgentSessionHistoryItem, type AgentSessionHistoryContentPart } from '@agentmux/core'
import { sameRoomPublication, type RoomBindingReadPort, parseConnectionDeliveryRetrySource, parseConnectionDeliveryContinuation, type ConnectionDeliveryRetrySource, type ConnectionDeliveryContinuation, type ConnectionDeliveryRetryInput, parseConnectionDelivery, parseConnectionDeliveryReceipt, parseConnectionDeliveryCoverage, type ConnectionDeliveryCoverage, type ConnectionDeliveryGap, type ConnectionDelivery, type ConnectionDeliveryState, type ConnectionDeliveryMapping, type ConnectionDeliveryReceiptReason, type ConnectionDeliveryReceipt, type RoomBinding } from '@agentmux/core/connections'
import { parseConversationChangesPageForWindow, parseConversationUnit, parseConversationUnitsForPage, conversationCoverageWithDiagnostics, parseConversationCheckpoint, conversationContentRevision, conversationRecordId, conversationSourceKey, conversationQuestionIdentity, conversationInputAdoptionEdges, mergeConversationInputAdoptionContexts, conversationInputIdentity, conversationNativeInputWitness, type ConversationInputWitness, type ConversationQuestionIdentity, type ConversationContentRef, type ConversationUnit, type ConversationChangesPage, type ConversationCheckpoint, type ConversationItemRef, type ConversationRef } from '@agentmux/core/conversation'

/** The immutable authorized audience; presentation and current focus are deliberately absent. */
export type PublicationBoundary = Pick<RoomBinding, 'bindingId' | 'revision' | 'connectionId' | 'application' | 'executionHostId' | 'agentSessionId' | 'externalConversationId' | 'sourceCheckpoints' | 'sourceFrontier' | 'publicationOrigin' | 'scope' | 'executionRuntimeId' | 'inputTarget' | 'publicationBoundary' | 'inputOnly'>
/** Exact original recipient, independent of current connection aliases and Binding generations. */
export type PublicationContextRecipient = {
  application: PublicationBoundary['application']; externalConversationId: string; hostId: string; agentSessionId: string
  source: import('@agentmux/core').AgentSessionHistorySource
}
export type PermissionPublicationPayload = {
  kind: 'permission'; disclosure: 'shared' | 'redacted'; title: string; context?: string; status: 'pending' | 'response-sent' | 'unconfirmed' | 'unavailable'
  options: Array<{ label: string; actionRef: string }>
}
export type QuestionPublicationPayload = {
  kind: 'question'; text: string; questions: NonNullable<AgentSessionHistoryItem['questionRequest']>['questions']
  status: 'pending' | 'response-sent' | 'unconfirmed' | 'unavailable'; actionRef?: string
  unavailableReason?: string
  answers?: Array<{ questionId: string; answer: string }>
  phase?: 'progress' | 'final'
}
export type ImagePublicationPayload = { kind: 'image'; part: ConversationContentRef; image: PublicationImage; phase?: 'progress' | 'final'; relay?: NonNullable<ConnectionDelivery['relay']> }
export type FilePublicationPayload = { kind: 'file'; part: ConversationContentRef; file: PublicationFile; phase?: 'progress' | 'final'; relay?: NonNullable<ConnectionDelivery['relay']> }
export type BindingLifecyclePayload = {
  kind: 'binding-lifecycle'
  event: import('@agentmux/core/connections').RoomBindingNoticeEvent
  agentSessionId: string
  scope: RoomBinding['scope']
  synchronization: boolean | null
}
export type PublicationTextFragment = { text: string; presentationContext?: { before: string; after: string; literal?: true } }
export type QueryFeedbackPayload = { kind: 'query-feedback'; stage: NonNullable<ConnectionDelivery['queryFeedback']>['stage']; messageId: string; emoji?: string }
/** Only Provider-qualified public fields; native message and nativeCode stay in Core history. */
export type FailurePublicationPayload = { kind: 'failure'; turnId: string; code: string; message?: string; recovery: string; httpStatusCode?: number }
export type PublicationPayload = FailurePublicationPayload | QueryFeedbackPayload | PermissionPublicationPayload | QuestionPublicationPayload | BindingLifecyclePayload | ImagePublicationPayload | FilePublicationPayload | {
  kind: 'speech'
  text: string
  presentationContext?: PublicationTextFragment['presentationContext']
  inputSubmission?: import('@agentmux/core').AgentInputSubmissionObservation
  phase?: 'progress' | 'final'
  questions?: NonNullable<AgentSessionHistoryItem['questionRequest']>['questions']
  relay?: NonNullable<ConnectionDelivery['relay']>
  replyMetadata?: ReplyPublicationMetadata
}
export type PublicationTarget = Pick<PublicationBoundary, 'connectionId' | 'application' | 'externalConversationId'>
export type PublicationState = ConnectionDeliveryState
export type PublicationMapping = ConnectionDeliveryMapping
export type PublicationAddress = NonNullable<ConnectionDelivery['address']>
export type GroupReplyIntent = { kind: 'group-reply'; operationId: string; ingressId: string; sourceMessageId: string; mentionUserId: string; deliveryOperationId?: string; missed?: true }
/** Each fragment quotes the same source. Only the leading fragment may mention a person. */
export function publicationFragmentAddress(address: PublicationAddress | undefined, includeMention: boolean): PublicationAddress | undefined {
  return address && (includeMention ? address : { replyToMessageId: address.replyToMessageId })
}
export type PublicationFailureReason = ConnectionDeliveryReceiptReason
export type PublicationReceipt = ConnectionDeliveryReceipt
type PublicationContinuation = ConnectionDeliveryContinuation & { resolution?: { kind: 'attempt'; attempt: number } | { kind: 'source-confirmed' } }
export type PublicationOperation = Omit<ConnectionDelivery, 'retrySource' | 'lastContinuation' | 'wait'> & {
  continuations?: PublicationContinuation[]
  /** Pure native membership frozen beside the original prepared request. */
  rateLimitScopes?: PublicationRateLimitScopes
  /** One actual response; another physical attempt must first pass this window. */
  rateLimit?: PublicationRateLimitObservation
  /** Presentation only: original source time or the first recorded operation time. */
  presentationTime?: number
  payload: PublicationPayload
  /** Absent in original stored operations, whose scope remains assistant speech. */
  publicationScope?: RoomBinding['scope']['publication']
  /** Private receipt correlation; never changes the original operation or platform request key. */
  attempt?: number
  /** Frozen before dispatch; private to this Host, never exposed in public delivery DTOs. */
  prepared?: PreparedPublication
  sourceRecords?: ConversationItemRef[]
  /** Original Core facts at admission, covering every member of this exact effect. */
  sourceProofs?: { record: ConversationItemRef; revision: string; semanticRevision: string; protocolIdentity: boolean; closed: boolean }[]
  /** Exact immutable journal body, qualified before queuing; the source remains its original notification record. */
  originalMessage?: Pick<PublicationOriginalMessage, 'messageId' | 'senderSessionId' | 'notificationId'>
  /** Private unfinished receipt observation; never an input state or a platform effect state. */
  queryPending?: true
  /** Only the exact original query reaction may publish from an input-only admission. */
  inputOnlyFeedback?: true
  /** Presentation settings and the exact reply that closed feedback live on the received anchor. */
  queryReactionPolicy?: import('@agentmux/core/connections').ConnectionQueryReactions
  queryReactionClosedBy?: string
  replyQueryIngressId?: string
  /** Original qualified adoption proof retained with its effect for later turn completion. */
  queryTurn?: import('@agentmux/core/conversation').ConversationInputWitness
  queryCompletion?: { record: ConversationItemRef; revision: string }
  uploads?: Array<{ state: 'dispatching' } | ResourceUploadReceipt>
  /** Frozen presentation, never another source of author or sharing authority. */
  speaker?: PublicationSpeaker
  avatarUploads?: Array<{ state: 'dispatching' } | import('./publication-resource.js').ImageUploadReceipt>
  /** Reuse points at an original upload receipt, never a fabricated second attempt. */
  avatarSource?: { operationId: string; attempt: number; imageKey?: string }
  cardPreparation?: PublicationCardPreparation
  /** Reserved in the original entity owner, then frozen with this body's request. */
  cardSequence?: number
  portrait?: PublicationPortrait
}
/** Reuse the original public receipt codec without accepting private request or body fields. */
const parseReceipt = parseConnectionDeliveryReceipt
export function publicDelivery(operation: PublicationOperation, includePresentation = false): ConnectionDelivery {
  const { continuations: _continuations, rateLimitScopes: _rateLimitScopes, rateLimit: _rateLimit, payload: _payload, publicationScope: _scope, prepared: _prepared, attempt: _attempt, sourceRecords: _records, sourceProofs: _proofs, originalMessage: _originalMessage, uploads: _uploads, presentationTime: _presentationTime, speaker: _speaker, avatarUploads: _avatarUploads, avatarSource: _avatarSource, queryTurn: _queryTurn, queryCompletion: _queryCompletion, queryPending: _queryPending, inputOnlyFeedback: _inputOnlyFeedback, queryReactionPolicy: _queryReactionPolicy, queryReactionClosedBy: _queryReactionClosedBy, replyQueryIngressId: _replyQueryIngressId, cardPreparation, cardSequence: _cardSequence, portrait, ...delivery } = operation
  const last = operation.uploads?.at(-1)
  const originalAvatar = operation.speaker?.avatar
  const upload = operation.avatarSource ? operation.avatarSource.imageKey ? 'reused' : 'joined' : operation.avatarUploads?.at(-1)?.state
  const render = operation.prepared ? operation.speaker?.renderedPortrait : undefined
  const avatar: NonNullable<ConnectionDelivery['presentation']>['avatar'] = includePresentation && (originalAvatar || upload || render) ? {
    ...(originalAvatar ? {
      source: originalAvatar.observation === 'changed' ? 'changed' : originalAvatar.target || originalAvatar.input || originalAvatar.revision || originalAvatar.image ? 'selected'
        : originalAvatar.observation === 'unavailable' ? 'unavailable' : 'unconfirmed',
      ...(originalAvatar.observation === 'changed' ? {} : {
        preparation: originalAvatar.observation === 'unavailable' && originalAvatar.input && !originalAvatar.code ? 'unconfirmed' : originalAvatar.observation,
      }),
    } : {}),
    ...(upload ? { upload } : {}),
    ...(render ? { render } : {}),
  } : undefined
  return parseConnectionDelivery({ ...delivery, ...(cardPreparation || portrait || avatar ? { presentation: {
    ...(cardPreparation ? { entity: { state: cardPreparation.receipt.state, ...('reason' in cardPreparation.receipt ? { reason: cardPreparation.receipt.reason } : {}) } } : {}),
    ...(portrait ? { portrait: { state: portrait.state, ...('receipt' in portrait && portrait.receipt && 'reason' in portrait.receipt ? { reason: portrait.receipt.reason } : {}) } } : {}),
    ...(avatar ? { avatar } : {}),
  } } : {}), ...((operation.payload.kind === 'image' || operation.payload.kind === 'file') && operation.effect === 'upsert' && !operation.prepared?.request.multipart ? { resourceUpload: { kind: operation.payload.kind, part: operation.payload.part, attempt: operation.uploads?.length ?? 0, state: last?.state ?? 'pending' } } : {}) })
}
export type PublicationPageOptions = {
  queryFeedback?: true
  replyMetadata?: true
  replyAddress?: true
  queryAuthorized?: (query: import('@agentmux/core/connections').ConnectionIngressMessage) => boolean
  fragmentBytes?: number
  fragmentText?: (payload: Extract<PublicationPayload, { kind: 'speech' }>, speaker?: PublicationSpeaker, originalMessage?: PublicationOperation['originalMessage'], address?: PublicationAddress) => readonly PublicationTextFragment[] | undefined
  units: readonly ConversationUnit[]
  resolvedText: ReadonlyMap<string, ResolvedPublicationPart>
  questions?: ReadonlyMap<string, QuestionPublicationPayload>
  speakers?: ReadonlyMap<string, PublicationSpeaker>
  originals?: ReadonlyMap<string, readonly PublicationA2A[]>
}
// JSON object property order carries no source or platform identity.
const encode = (value: unknown) => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)
const digest = (value: unknown) => createHash('sha256').update(encode(value)).digest('base64url')

/** Exact-record resource reads can omit page identity. Reuse only the same
 * version's original Provider fact, retained before its asynchronous body read. */
function admissionProofs(unit: ConversationUnit, retained?: PublicationOperation['sourceProofs']): NonNullable<PublicationOperation['sourceProofs']> {
  return unit.records.map(record => {
    const proof = { record: record.reference!, revision: record.revision,
      semanticRevision: isCompleteConversationRecord(record) ? conversationContentRevision(record) : record.revision,
      protocolIdentity: record.order.kind === 'native-page' && record.order.recordIdentity === 'protocol',
      closed: recoveryRecordClosed(record, unit) }
    const original = retained?.find(value => same(value.record, proof.record) && value.revision === proof.revision && value.semanticRevision === proof.semanticRevision)
    return original?.protocolIdentity ? { ...proof, protocolIdentity: true } : proof
  })
}

const sourceKey = (source: RoomBinding['sourceCheckpoints'][number]['source']) => encode([source.providerId, source.nativeSessionId])
const scopeKey = (boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>) => [boundary.bindingId, boundary.revision] as const
const ref = (boundary: PublicationBoundary): ConversationRef => ({ hostId: boundary.executionHostId, agentSessionId: boundary.agentSessionId })
const same = (a: unknown, b: unknown) => encode(a) === encode(b)
/** A neighboring observation revision does not replace an unchanged original media effect. */
function sameMediaEffect(left: PublicationPayload, right: PublicationPayload): boolean {
  const effect = ({ part, relay, ...body }: ImagePublicationPayload | FilePublicationPayload) => ({
    part: { record: part.record, selector: part.selector }, ...body,
    relay: relay && { ...relay, sources: relay.sources.map(({ part, ...source }) => ({
      ...source, part: { record: part.record, selector: part.selector }
    })) }
  })
  return (left.kind === 'image' || left.kind === 'file') && right.kind === left.kind && same(effect(left), effect(right))
}
type MediaSource = Pick<PublicationOperation, 'bindingId' | 'bindingRevision' | 'target' | 'publicationScope' |
  'event' | 'reference' | 'sourceRecords' | 'sourceProofs' | 'replyQueryIngressId'>
function sameMediaSource(original: PublicationOperation, current: MediaSource): boolean {
  return !!original.event && !!original.sourceProofs?.length && original.bindingId === current.bindingId &&
    original.bindingRevision === current.bindingRevision && original.publicationScope === current.publicationScope &&
    original.replyQueryIngressId === current.replyQueryIngressId && same(original.target, current.target) &&
    same(original.event, current.event) && same(original.reference, current.reference) &&
    same(original.sourceRecords, current.sourceRecords) && same(original.sourceProofs, current.sourceProofs)
}
type EventMapping = { projectionId: string; records: ConversationItemRef[]; sourceProofs?: PublicationOperation['sourceProofs'] }
type RepresentationIntent = { kind: 'representation'; projectionId: string } & PublicationContentPlan['pieces'][number]
type LegacyRepresentationIntent = { kind: 'legacy-representation'; projectionId: string; record: ConversationItemRef; operations: string[]; text: string }
type RepresentationRow = { ordinal: number; id: string; value: RepresentationIntent | LegacyRepresentationIntent }
type InputAliasDecision = { kind: 'gap'; gap: ConnectionDeliveryGap; state: 'resolved' | 'unresolved'; inputAlias: ConversationInputWitness }
type QuestionReadWitness = { recordRevision: string; targets: ConversationQuestionIdentity[]; read: string[] }
const questionReadsComplete = (witnesses: QuestionReadWitness[]) => witnesses.length > 0 && witnesses.every(witness => witness.targets.length > 0 && witness.targets.every(target => witness.read.includes(encode(target))))
function acceptQuestionReads(witnesses: QuestionReadWitness[], questions: ReadonlySet<string>): QuestionReadWitness[] {
  return witnesses.map(witness => ({ ...witness, read: [...new Set([...witness.read, ...witness.targets.map(encode).filter(target => questions.has(target))])] }))
}
/** Exact UTF-8 text fragments. The adapter declares its supported payload budget before admission. */
function fragments(payload: Extract<PublicationPayload, { kind: 'speech' }>, byteLimit: number, fragmentText?: PublicationPageOptions['fragmentText']): PublicationPayload[] {
  if (!Number.isSafeInteger(byteLimit) || byteLimit < 4 || byteLimit > 128 * 1024)
    throw new AgentMuxError('The adapter must declare a bounded publication text budget.', 'INVALID_PUBLICATION_REQUEST')
  const texts: string[] = []
  let text = '', bytes = 0
  for (const character of payload.text) {
    const size = Buffer.byteLength(character)
    if (bytes + size > byteLimit) { texts.push(text); text = ''; bytes = 0 }
    text += character; bytes += size
  }
  if (text || !texts.length) texts.push(text)
  const selected: readonly PublicationTextFragment[] = fragmentText?.(payload) ?? texts.map(text => ({ text }))
  if (!selected.length || selected.some(part => typeof part.text !== 'string' || payload.text.length > 0 && !part.text.length) || selected.map(part => part.text).join('') !== payload.text)
    throw new AgentMuxError('The adapter must retain nonempty publication text fragments.', 'INVALID_PUBLICATION_REQUEST')
  return selected.map((part, index) => ({ kind: 'speech', text: part.text, ...(part.presentationContext ? { presentationContext: part.presentationContext } : {}),
    ...(payload.inputSubmission ? { inputSubmission: payload.inputSubmission } : {}),
    ...(payload.relay ? { relay: payload.relay } : {}),
    ...(payload.phase === undefined ? {} : { phase: payload.phase }),
    ...(index !== selected.length - 1 || payload.questions === undefined ? {} : { questions: payload.questions }),
    ...(index !== selected.length - 1 || payload.replyMetadata === undefined ? {} : { replyMetadata: payload.replyMetadata }) }))
}

/** One original adapter-owned speech representation, with the same UTF-8 and native cuts as conversation publication. */
export function publicationSpeechFragments(text: string, target: PublicationTarget, adapter: Pick<import('./publication-adapter.js').PublicationAdapter, 'fragmentBytes' | 'fragmentBytesFor' | 'fragmentText'>, speaker: PublicationSpeaker, address?: PublicationAddress): Array<Extract<PublicationPayload, { kind: 'speech' }>> {
  return fragments({ kind: 'speech', text }, adapter.fragmentBytesFor?.(target) ?? adapter.fragmentBytes, adapter.fragmentText ? payload => adapter.fragmentText!(payload, target, speaker, undefined, address) : undefined)
    .flatMap(payload => payload.kind === 'speech' ? [payload] : [])
}
type RepresentationPart = { text: string; part?: ConversationContentRef; image?: PublicationImage; file?: PublicationFile; segments?: Array<{ text: string; image?: PublicationImage }> }
type ContentPayload = Exclude<PublicationPayload, FailurePublicationPayload | PermissionPublicationPayload | QuestionPublicationPayload | BindingLifecyclePayload | QueryFeedbackPayload>
type RepresentationPayload = FailurePublicationPayload | Extract<PublicationPayload, { kind: 'speech' }> | { kind: 'sequence'; parts: ContentPayload[] }
type MaterializedPlan = PublicationContentPlan & { resourceParts?: RepresentationPart[]; rows?: RepresentationRow[] }
function representation(parts: readonly RepresentationPart[], phase?: 'progress' | 'final', relay?: ConnectionDelivery['relay'], separator = '\n\n', inputSubmission?: import('@agentmux/core').AgentInputSubmissionObservation): RepresentationPayload {
  parts = parts.flatMap<RepresentationPart>(part => part.segments ? part.segments.map(segment => ({ ...segment, ...(part.part ? { part: part.part } : {}) })) : [part])
  const fields = { ...(phase ? { phase } : {}), ...(relay ? { relay } : {}) }
  const speechFields = { ...fields, ...(inputSubmission ? { inputSubmission } : {}) }
  if (!parts.some(part => part.image || part.file)) return { kind: 'speech', text: parts.map(part => part.text).filter(Boolean).join(separator), ...speechFields }
  const result: ContentPayload[] = [], texts: string[] = []
  const flush = () => { if (texts.length) result.push({ kind: 'speech', text: texts.splice(0).join(separator), ...speechFields }) }
  for (const part of parts) {
    if (part.image) { flush(); result.push({ kind: 'image', part: part.part!, image: part.image, ...fields }) }
    else if (part.file) { flush(); result.push({ kind: 'file', part: part.part!, file: part.file, ...fields }) }
    else if (part.text) texts.push(part.text)
  }
  flush(); return { kind: 'sequence', parts: result }
}
function withReplyMetadata(payload: RepresentationPayload, metadata: ReplyPublicationMetadata | undefined): RepresentationPayload {
  const speech = payload.kind === 'speech' ? payload : payload.kind === 'sequence' ? [...payload.parts].reverse().find(part => part.kind === 'speech') : undefined
  if (metadata && speech?.kind === 'speech') speech.replyMetadata = metadata
  return payload
}
type QuestionRepresentation = QuestionPublicationPayload | { kind: 'sequence'; parts: Array<ContentPayload | QuestionPublicationPayload> }
const questionText = (value: RepresentationPayload): string => value.kind === 'failure' ? '' : value.kind === 'speech' ? value.text : value.parts.flatMap(part => part.kind === 'speech' ? [part.text] : []).join('\n\n')
/** The original form follows its media, with text from the converted representation, never raw image paths. */
function questionRepresentation(value: RepresentationPayload, original: QuestionPublicationPayload): QuestionRepresentation {
  const question = { ...original, text: questionText(value) }
  return value.kind === 'speech' || value.kind === 'failure' ? question : { kind: 'sequence', parts: [...value.parts, question] }
}
function representationFragments(value: RepresentationPayload | QuestionRepresentation, bytes: number, fragmentText?: PublicationPageOptions['fragmentText']): PublicationPayload[] {
  return value.kind === 'question' || value.kind === 'failure' ? [value] : value.kind === 'speech' ? value.text ? fragments(value, bytes, fragmentText) : []
    : value.parts.flatMap<PublicationPayload>(part => part.kind === 'speech' ? fragments(part, bytes, fragmentText) : [part])
}
// Query and derived index use the same original recovery qualification.
const recoverableGapPredicate = "json_extract(decision_json,'$.kind')='gap' AND json_extract(decision_json,'$.state')='unresolved' AND json_extract(decision_json,'$.gap.reason') IN ('resource-unavailable','version-unavailable') AND json_type(decision_json,'$.gap.anchor')='object' AND (json_extract(decision_json,'$.gap.code')='PUBLICATION_A2A_ORIGINAL_UNAVAILABLE' OR (json_type(decision_json,'$.gap.part')='object' AND json_type(decision_json,'$.gap.event')='object'))"
const rateLimitSourcePredicate = "state='not-applied' AND json_extract(operation_json,'$.reason')='rate-limited' AND json_type(operation_json,'$.prepared')='object' AND json_extract(operation_json,'$.rateLimit.source.kind')='message' AND json_extract(operation_json,'$.rateLimit.source.attempt')=json_extract(operation_json,'$.attempt')"
const moteReplyOpen = `json_extract(operation_json,'$.reference.source.kind')='mote-chat-reply' AND (state IN ('pending','dispatching','unknown') OR (${rateLimitSourcePredicate}))`
const inputOnlyFeedbackOpen = `json_extract(operation_json,'$.inputOnlyFeedback')=1 AND (state IN ('pending','dispatching','unknown') OR json_extract(operation_json,'$.queryPending')=1 OR (${rateLimitSourcePredicate}))`
const rateLimitOtherScope = "CASE WHEN json_extract(operation_json,'$.rateLimit.scopeKey')=json_extract(operation_json,'$.rateLimitScopes.request') THEN COALESCE(json_extract(operation_json,'$.rateLimitScopes.conversation'),'') ELSE json_extract(operation_json,'$.rateLimitScopes.request') END"
export type NativePublicationRecovery = {
  id: string; phase: 'clearing' | 'qualifying' | 'scanning' | 'validating' | 'awaiting-review' | 'replaying' | 'complete' | 'blocked'; reviewOperationId?: string; reviewApproved?: true; effectAfter: number; validatedAfter: number; nativeScanned?: true; original: ConversationCheckpoint;
  range: NonNullable<ConversationChangesPage['nativeRecoveryRange']>; checkpoint: ConversationCheckpoint
}
/** Both candidate selection and the final claim consume the same durable resource window. */
const rateLimitAvailable = (alias: string) => `NOT EXISTS (
  SELECT 1 FROM connector_publication_operation cooling INDEXED BY connector_publication_rate_scope
  WHERE json_type(cooling.operation_json,'$.rateLimit')='object'
    AND json_extract(cooling.operation_json,'$.rateLimit.scopeKey') IN (
      json_extract(${alias}.operation_json,'$.rateLimitScopes.request'),json_extract(${alias}.operation_json,'$.rateLimitScopes.conversation'))
    AND json_extract(cooling.operation_json,'$.rateLimit.notBefore')>?)`

/** Connector-owned publication facts, not another Agent history or lifecycle. Borrows the Host database. */
export class PublicationStore {
  private readonly decisionWrite: StatementSync
  private readonly replyWaiters = new Map<string, Set<(settled?: PublicationOperation) => void>>()

  constructor(readonly database: DatabaseSync, private readonly bindings?: Pick<RoomBindingReadPort, 'readExact'>,
    private readonly quietGroupResponse?: (bindingId: string, text: string) => string | undefined,
    readonly queryReactionPolicy?: (connectionId: string) => import('@agentmux/core/connections').ConnectionQueryReactions | undefined,
    private readonly onSharedImage?: () => void) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS connector_publication_native_version_gap (
        binding_id TEXT NOT NULL, binding_revision INTEGER NOT NULL, record_key TEXT NOT NULL, revision TEXT NOT NULL,
        PRIMARY KEY(binding_id,binding_revision,record_key,revision)
      );
      CREATE TABLE IF NOT EXISTS connector_publication_native_recovery (
        binding_id TEXT NOT NULL, binding_revision INTEGER NOT NULL, recovery_json TEXT NOT NULL,
        PRIMARY KEY(binding_id,binding_revision)
      );
      CREATE TABLE IF NOT EXISTS connector_publication_native_review (
        binding_id TEXT NOT NULL, binding_revision INTEGER NOT NULL, operation_id TEXT NOT NULL, review_json TEXT NOT NULL,
        PRIMARY KEY(binding_id,binding_revision,operation_id)
      );
      CREATE TABLE IF NOT EXISTS connector_publication_native_effect_proof (
        binding_id TEXT NOT NULL, binding_revision INTEGER NOT NULL, record_key TEXT NOT NULL,
        semantic_revision TEXT NOT NULL, ordinal INTEGER NOT NULL,
        PRIMARY KEY(binding_id,binding_revision,record_key)
      );
      CREATE TABLE IF NOT EXISTS connector_publication_native_recovery_record (
        binding_id TEXT NOT NULL, binding_revision INTEGER NOT NULL, record_key TEXT NOT NULL,
        record_json TEXT NOT NULL, revision TEXT NOT NULL, semantic_revision TEXT NOT NULL, conflict INTEGER NOT NULL DEFAULT 0, identity_qualified INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY(binding_id,binding_revision,record_key)
      );
      CREATE TABLE IF NOT EXISTS connector_publication_frontier (
        binding_id TEXT NOT NULL, binding_revision INTEGER NOT NULL, source_key TEXT NOT NULL,
        checkpoint_json TEXT NOT NULL, PRIMARY KEY(binding_id, binding_revision, source_key)
      );
      CREATE TABLE IF NOT EXISTS connector_publication_decision (
        binding_id TEXT NOT NULL, binding_revision INTEGER NOT NULL, source_key TEXT NOT NULL,
        record_id TEXT NOT NULL, source_revision TEXT NOT NULL, reason TEXT NOT NULL,
        PRIMARY KEY(binding_id, binding_revision, source_key, record_id, source_revision)
      );
      CREATE TABLE IF NOT EXISTS connector_publication_operation (
        ordinal INTEGER PRIMARY KEY AUTOINCREMENT, operation_id TEXT NOT NULL UNIQUE,
        projection_id TEXT NOT NULL, source_revision TEXT NOT NULL,
        fragment_ordinal INTEGER NOT NULL,
        binding_id TEXT NOT NULL, binding_revision INTEGER NOT NULL,
        operation_json TEXT NOT NULL, state TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS connector_publication_attempt (
        operation_id TEXT NOT NULL, attempt INTEGER NOT NULL, receipt_json TEXT,
        PRIMARY KEY(operation_id, attempt)
      );
      CREATE INDEX IF NOT EXISTS connector_publication_pending
        ON connector_publication_operation(binding_id, binding_revision, ordinal)
        WHERE state IN ('pending','dispatching','unknown','not-applied');
      CREATE INDEX IF NOT EXISTS connector_publication_rate_scope
        ON connector_publication_operation(json_extract(operation_json,'$.rateLimit.scopeKey'),json_extract(operation_json,'$.rateLimit.notBefore') DESC,json_extract(operation_json,'$.rateLimit.basis'))
        WHERE json_type(operation_json,'$.rateLimit')='object';
      CREATE INDEX IF NOT EXISTS connector_publication_rate_source
        ON connector_publication_operation(binding_id,binding_revision,json_extract(operation_json,'$.rateLimit.scopeKey'),${rateLimitOtherScope},ordinal,operation_id)
        WHERE ${rateLimitSourcePredicate};
      CREATE INDEX IF NOT EXISTS connector_publication_rate_pending
        ON connector_publication_operation(binding_id,binding_revision,json_extract(operation_json,'$.rateLimitScopes.request'),COALESCE(json_extract(operation_json,'$.rateLimitScopes.conversation'),''),ordinal)
        WHERE state='pending' AND json_type(operation_json,'$.rateLimitScopes')='object';
      CREATE INDEX IF NOT EXISTS connector_publication_open_state
        ON connector_publication_operation(binding_id, binding_revision, state, ordinal)
        WHERE state IN ('pending','dispatching','unknown','not-applied');
      CREATE INDEX IF NOT EXISTS connector_publication_open_projection
        ON connector_publication_operation(binding_id, binding_revision, projection_id, ordinal)
        WHERE state IN ('pending','dispatching','unknown','not-applied');
      CREATE INDEX IF NOT EXISTS connector_publication_audit
        ON connector_publication_operation(binding_id, binding_revision, ordinal);
      CREATE INDEX IF NOT EXISTS connector_publication_question_message
        ON connector_publication_operation(binding_id, binding_revision, json_extract(operation_json,'$.payload.actionRef'), json_extract(operation_json,'$.mapping.messageId'), ordinal)
        WHERE state='confirmed' AND json_extract(operation_json,'$.payload.kind')='question' AND json_extract(operation_json,'$.effect')='upsert';
      CREATE INDEX IF NOT EXISTS connector_publication_withdrawn_message
        ON connector_publication_operation(binding_id, binding_revision, json_extract(operation_json,'$.mapping.messageId'), ordinal)
        WHERE state='confirmed' AND json_extract(operation_json,'$.effect')='withdraw';
      CREATE INDEX IF NOT EXISTS connector_publication_question_candidate
        ON connector_publication_operation(binding_id, binding_revision, ordinal)
        WHERE json_extract(operation_json,'$.payload.kind')='question'
          AND json_extract(operation_json,'$.payload.status') IN ('pending','unconfirmed');
      CREATE INDEX IF NOT EXISTS connector_publication_projection_latest
        ON connector_publication_operation(binding_id, binding_revision, projection_id, ordinal);
      CREATE INDEX IF NOT EXISTS connector_publication_fragments
        ON connector_publication_operation(projection_id, fragment_ordinal, ordinal);
      CREATE INDEX IF NOT EXISTS connector_publication_avatar
        ON connector_publication_operation(
          json_extract(operation_json,'$.target.connectionId'),json_extract(operation_json,'$.target.application.domain'),
          json_extract(operation_json,'$.target.application.appId'),json_extract(operation_json,'$.speaker.avatar.image.sha256'),ordinal DESC)
        WHERE json_array_length(json_extract(operation_json,'$.avatarUploads'))>0;
      CREATE INDEX IF NOT EXISTS connector_publication_query_pending
        ON connector_publication_operation(binding_id,binding_revision,ordinal)
        WHERE json_extract(operation_json,'$.queryPending')=1;
      CREATE INDEX IF NOT EXISTS connector_publication_portrait_pending
        ON connector_publication_operation(binding_id,binding_revision,ordinal)
        WHERE json_extract(operation_json,'$.portrait.state') IN ('pending','dispatching','unknown');
      CREATE INDEX IF NOT EXISTS connector_publication_portrait_source
        ON connector_publication_operation(json_extract(operation_json,'$.avatarSource.operationId'),binding_id,binding_revision)
        WHERE json_extract(operation_json,'$.portrait.state')='pending';
      CREATE INDEX IF NOT EXISTS connector_publication_card_preparation
        ON connector_publication_operation(binding_id,binding_revision)
        WHERE json_extract(operation_json,'$.cardPreparation.receipt.state')='dispatching';
      CREATE INDEX IF NOT EXISTS connector_publication_query_turn
        ON connector_publication_operation(binding_id,binding_revision,
          json_extract(operation_json,'$.queryTurn.record.source.providerId'),
          json_extract(operation_json,'$.queryTurn.record.source.nativeSessionId'),json_extract(operation_json,'$.queryTurn.turnId'))
        WHERE json_extract(operation_json,'$.payload.kind')='query-feedback' AND json_extract(operation_json,'$.payload.stage')='started';
      CREATE INDEX IF NOT EXISTS connector_publication_binding_notice
        ON connector_publication_operation(ordinal)
        WHERE json_extract(operation_json,'$.payload.kind')='binding-lifecycle'
          AND state IN ('pending','dispatching','unknown');
      CREATE INDEX IF NOT EXISTS connector_publication_mote_reply ON connector_publication_operation(ordinal) WHERE ${moteReplyOpen};
      CREATE INDEX IF NOT EXISTS connector_publication_input_only_feedback ON connector_publication_operation(ordinal) WHERE ${inputOnlyFeedbackOpen};
      CREATE INDEX IF NOT EXISTS connector_publication_original_answer ON connector_publication_operation(binding_id,binding_revision,json_extract(operation_json,'$.replyQueryIngressId')) WHERE json_extract(operation_json,'$.replyQueryIngressId') IS NOT NULL;
    `)
    // Preserve T2 in-flight rows; its complete preflight qualified public identities.
    if (!database.prepare('PRAGMA table_info(connector_publication_native_recovery_record)').all().some(column => column.name === 'identity_qualified'))
      database.exec('ALTER TABLE connector_publication_native_recovery_record ADD COLUMN identity_qualified INTEGER NOT NULL DEFAULT 1')
    if (!database.prepare('PRAGMA table_info(connector_publication_decision)').all().some(c => c.name === 'decision_json'))
      database.exec('ALTER TABLE connector_publication_decision ADD COLUMN decision_json TEXT')
    database.exec(`CREATE INDEX IF NOT EXISTS connector_publication_content ON connector_publication_decision(binding_id,binding_revision)
      WHERE json_extract(decision_json,'$.kind')='origin' OR (json_extract(decision_json,'$.kind')='gap' AND json_extract(decision_json,'$.state')='unresolved');
      CREATE INDEX IF NOT EXISTS connector_publication_versioned_origin ON connector_publication_decision(
        binding_id,binding_revision,json_extract(decision_json,'$.representation.part.record'),json_extract(decision_json,'$.representation.part.selector'))
        WHERE source_revision <> 'original' AND json_extract(decision_json,'$.kind')='origin';
      DROP INDEX IF EXISTS connector_publication_content_gap;
      CREATE INDEX IF NOT EXISTS connector_publication_recoverable_gap ON connector_publication_decision(binding_id,binding_revision)
        WHERE ${recoverableGapPredicate};
      CREATE INDEX IF NOT EXISTS connector_publication_gap_part ON connector_publication_decision(binding_id,binding_revision,json_extract(decision_json,'$.gap.part'))
        WHERE json_extract(decision_json,'$.kind')='gap' AND json_extract(decision_json,'$.state')='unresolved';
      CREATE INDEX IF NOT EXISTS connector_publication_gap_source ON connector_publication_decision(binding_id,binding_revision,json_extract(decision_json,'$.sourceKey'))
        WHERE json_extract(decision_json,'$.kind')='gap' AND json_extract(decision_json,'$.state')='unresolved';
      CREATE INDEX IF NOT EXISTS connector_publication_gap_record ON connector_publication_decision(binding_id,binding_revision,json_extract(decision_json,'$.gap.part.record'))
        WHERE json_extract(decision_json,'$.kind')='gap' AND json_extract(decision_json,'$.state')='unresolved';
      CREATE INDEX IF NOT EXISTS connector_publication_intent_projection ON connector_publication_decision(binding_id,binding_revision,json_extract(decision_json,'$.projectionId'))
      WHERE json_extract(decision_json,'$.kind') IN ('representation','legacy-representation');
      CREATE INDEX IF NOT EXISTS connector_publication_intent_record ON connector_publication_decision(binding_id,binding_revision,json_extract(decision_json,'$.part.record'))
      WHERE json_extract(decision_json,'$.kind')='representation';
      CREATE INDEX IF NOT EXISTS connector_publication_public_input ON connector_publication_decision(binding_id,binding_revision,json_extract(decision_json,'$.publicInputKey'))
      WHERE json_extract(decision_json,'$.kind')='representation' AND json_type(decision_json,'$.publicInputKey')='object';
      CREATE INDEX IF NOT EXISTS connector_publication_input_alias ON connector_publication_decision(binding_id,binding_revision,json_extract(decision_json,'$.inputAlias.key'))
      WHERE json_extract(decision_json,'$.kind')='gap' AND json_type(decision_json,'$.inputAlias.key')='object';
      CREATE INDEX IF NOT EXISTS connector_publication_input_alias_record ON connector_publication_decision(binding_id,binding_revision,json_extract(decision_json,'$.inputAlias.record'))
      WHERE json_extract(decision_json,'$.kind')='gap' AND json_type(decision_json,'$.inputAlias.key')='object';
      CREATE INDEX IF NOT EXISTS connector_publication_reply_turn ON connector_publication_decision(binding_id,binding_revision,json_extract(decision_json,'$.kind'),json_extract(decision_json,'$.turnKey'))
        WHERE json_extract(decision_json,'$.kind') IN ('reply-fact','reply-projection');
      CREATE INDEX IF NOT EXISTS connector_publication_reply_record ON connector_publication_decision(binding_id,binding_revision,json_extract(decision_json,'$.kind'),json_extract(decision_json,'$.recordKey'))
        WHERE json_extract(decision_json,'$.kind') IN ('reply-fact','reply-projection');`)

    try { database.exec(`CREATE INDEX IF NOT EXISTS connector_publication_context_message_scoped
      ON connector_publication_operation(
        json_extract(operation_json,'$.target.application.domain'),json_extract(operation_json,'$.target.application.appId'),
        json_extract(operation_json,'$.target.application.issuer'),
        json_extract(operation_json,'$.target.externalConversationId'),json_extract(operation_json,'$.reference.hostId'),
        json_extract(operation_json,'$.reference.agentSessionId'),json_extract(operation_json,'$.reference.source.providerId'),
        json_extract(operation_json,'$.reference.source.nativeSessionId'),json_extract(operation_json,'$.mapping.messageId'))
      WHERE state='confirmed' AND json_extract(operation_json,'$.effect')='upsert';
      DROP INDEX IF EXISTS connector_publication_context_message;`) }
    catch { /* This optional observation must not prevent original input or Outbox ownership. Exact lookup reports it. */ }
    this.decisionWrite = database.prepare(`INSERT INTO connector_publication_decision (binding_id,binding_revision,source_key,record_id,source_revision,reason,decision_json)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(binding_id,binding_revision,source_key,record_id,source_revision)
      DO UPDATE SET reason=excluded.reason,decision_json=excluded.decision_json
      WHERE ? AND (reason IS NOT excluded.reason OR decision_json IS NOT excluded.decision_json)`)
  }
  private transaction<T>(action: () => T): T {
    let begun = false
    try { this.database.exec('BEGIN IMMEDIATE'); begun = true; const result = action(); this.database.exec('COMMIT'); return result }
    catch (error) {
      try { if (begun) this.database.exec('ROLLBACK') } catch { /* An unconfirmed commit is inspected through its original operation and frontier. */ }
      if (error instanceof AgentMuxError) throw error
      throw new AgentMuxError('Publication storage could not confirm the original page. Inspect its retained frontier and operations.', 'PUBLICATION_STORAGE_UNCONFIRMED')
    }
  }
  /** Explicit offline maintenance only. All readers must understand shared-v1.
   * Expand every shared image before starting an older reader. */
  rewriteCancelledImage(operationId: string, format: 'shared-v1' | 'inline'): boolean {
    return this.transaction(() => rewriteCancelledImage(this.database, operationId, format))
  }
  private read(row: Record<string, unknown> | undefined, view: 'original' | 'projection' = 'original'): PublicationOperation | null {
    return row ? readPublication(this.database, row.operation_json as string, row.state as PublicationState, view) : null
  }
  inspect(operationId: string): PublicationOperation | null {
    return this.read(this.database.prepare('SELECT operation_json, state FROM connector_publication_operation WHERE operation_id=?').get(operationId))
  }
  private continuations(original: PublicationOperation): PublicationContinuation[] {
    if (original.continuations === undefined) return []
    if (!Array.isArray(original.continuations)) throw new AgentMuxError('Original source consumption is unconfirmed.', 'PUBLICATION_RETRY_UNCONFIRMED')
    const seen = new Set<string>()
    return original.continuations.map(value => {
      const edge = parseConnectionDeliveryContinuation({ source: value.source, acceptedAt: value.acceptedAt })
      const key = encode(edge.source), resolution = value.resolution
      if (seen.has(key) || Object.keys(value).some(key => !['source', 'acceptedAt', 'resolution'].includes(key)) || resolution &&
          (resolution.kind === 'attempt' ? Object.keys(resolution).some(key => !['kind', 'attempt'].includes(key)) || resolution.attempt !== edge.source.attempt + 1
            : resolution.kind !== 'source-confirmed' || edge.source.kind !== 'content-upload' || Object.keys(resolution).length !== 1)) throw new AgentMuxError(
        'Original source consumption does not identify its exact successor.', 'PUBLICATION_RETRY_UNCONFIRMED')
      seen.add(key)
      return { ...edge, ...(resolution ? { resolution: { ...resolution } } : {}) }
    })
  }
  private currentMedia(original: PublicationOperation): boolean {
    const { payload } = original
    if (payload.kind !== 'image' && payload.kind !== 'file') return false
    const row = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision='current'")
      .get(original.bindingId, original.bindingRevision, 'part-' + digest(publicationPartKey(payload.part)))
    if (!row) return false
    const value = JSON.parse(String(row.decision_json)) as RepresentationIntent
    if (value.kind !== 'representation' || value.projectionId !== original.projectionId || value.purpose !== 'conversation' ||
      !same(value.part.record, payload.part.record) || !same(value.part.selector, payload.part.selector) ||
      value.part.record.source.kind === 'native' && value.contentEligibility !== 'public') return false
    return payload.kind === 'file' ? same(value.file, payload.file)
      : same(value.image, payload.image) || !!value.segments?.some(segment => same(segment.image, payload.image))
  }
  /** Qualification reads the actual original effect receipt; it is never a grant. */
  private retrySource(original: PublicationOperation): ConnectionDeliveryRetrySource | undefined {
    if (original.state !== 'not-applied') return
    let source: ConnectionDeliveryRetrySource | undefined
    if (original.attempt !== undefined) {
      if (!original.prepared) return
      const row = this.database.prepare('SELECT receipt_json FROM connector_publication_attempt WHERE operation_id=? AND attempt=?').get(original.operationId, original.attempt)
      const receipt = row?.receipt_json ? parseReceipt(JSON.parse(String(row.receipt_json))) : undefined
      if (receipt?.state === 'not-applied' && same(receipt, original.receipt)) source = { kind: 'message', attempt: original.attempt }
    } else if (!original.prepared && original.effect === 'upsert' && original.uploads?.at(-1)?.state === 'unknown' && this.currentMedia(original)) {
      source = { kind: 'content-upload', attempt: original.uploads.length }
    }
    if (source && !this.continuations(original).some(edge => same(edge.source, source))) return parseConnectionDeliveryRetrySource(source)
  }
  /** Safe public observation from this original Store, not a client eligibility copy. */
  delivery(original: PublicationOperation, includePresentation = false): ConnectionDelivery {
    const retrySource = this.retrySource(original), last = this.continuations(original).at(-1)
    const currentRate = original.rateLimit?.source.attempt === original.attempt && (original.state === 'pending' || retrySource?.kind === 'message' && original.reason === 'rate-limited')
      ? original.rateLimit : undefined
    const cooling = original.state === 'pending' || currentRate ? this.rateLimitCooling(original.rateLimitScopes) : undefined
    const waiting = cooling && cooling.notBefore > Date.now() && (!currentRate || cooling.notBefore > currentRate.notBefore) ? cooling : currentRate
    return parseConnectionDelivery({ ...publicDelivery(original, includePresentation), ...(retrySource ? { retrySource } : {}),
      ...(last ? { lastContinuation: { source: last.source, acceptedAt: last.acceptedAt } } : {}),
      ...(waiting ? { wait: { reason: 'rate-limit', notBefore: waiting.notBefore, basis: waiting.basis } } : {}) })
  }
  private rateLimitCooling(scopes: PublicationRateLimitScopes | undefined): (NonNullable<ConnectionDelivery['wait']> & { scopeKey: string }) | undefined {
    if (!scopes) return
    const read = this.database.prepare(`SELECT json_extract(operation_json,'$.rateLimit.notBefore') AS not_before,json_extract(operation_json,'$.rateLimit.basis') AS basis
      FROM connector_publication_operation INDEXED BY connector_publication_rate_scope
      WHERE json_type(operation_json,'$.rateLimit')='object' AND json_extract(operation_json,'$.rateLimit.scopeKey')=?
      ORDER BY json_extract(operation_json,'$.rateLimit.notBefore') DESC LIMIT 1`)
    let latest: (NonNullable<ConnectionDelivery['wait']> & { scopeKey: string }) | undefined
    for (const scope of [scopes.request, scopes.conversation]) {
      if (!scope) continue
      const row = read.get(scope)
      if (row && (!latest || Number(row.not_before) > latest.notBefore))
        latest = { scopeKey: scope, reason: 'rate-limit', notBefore: Number(row.not_before), basis: row.basis as 'native' | 'local' }
    }
    return latest
  }
  /** A scope seek skips every message in a still-closed native bucket. Cursor is background progress only. */
  rateLimitSources(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, after: PublicationRateLimitCursor | undefined, limit: number): { operations: PublicationOperation[]; next?: PublicationRateLimitCursor } {
    const operations: PublicationOperation[] = []
    let cursor = after, skip: 'scope' | 'other' | undefined
    for (let n = 0; n < limit; n++) {
      const source = "json_extract(operation_json,'$.rateLimit.scopeKey')"
      const read = (range: string, parameters: Array<string | number>, order = `${source},${rateLimitOtherScope},ordinal`) => this.database.prepare(`SELECT operation_id,ordinal,${source} AS scope_key,${rateLimitOtherScope} AS other_key
        FROM connector_publication_operation INDEXED BY connector_publication_rate_source
        WHERE binding_id=? AND binding_revision=? AND ${rateLimitSourcePredicate}
          ${range ? 'AND ' + range : ''} ORDER BY ${order} LIMIT 1`).get(...scopeKey(boundary), ...parameters)
      // SQLite does not range-seek row-value comparisons over these expression
      // indexes. Equal scalar prefixes make every cursor component a real seek.
      let row: ReturnType<StatementSync['get']>
      if (!cursor) row = read('', [])
      else {
        if (!skip) row = read(`${source}=? AND ${rateLimitOtherScope}=? AND ordinal>?`, [cursor.scopeKey, cursor.otherKey, cursor.ordinal], 'ordinal')
        if (!row && skip !== 'scope') row = read(`${source}=? AND ${rateLimitOtherScope}>?`, [cursor.scopeKey, cursor.otherKey], `${rateLimitOtherScope},ordinal`)
        if (!row) row = read(`${source}>?`, [cursor.scopeKey])
      }
      if (!row) return { operations }
      cursor = { scopeKey: String(row.scope_key), otherKey: String(row.other_key), ordinal: Number(row.ordinal) }
      if ((this.rateLimitCooling({ request: cursor.scopeKey })?.notBefore ?? 0) > Date.now()) { skip = 'scope'; continue }
      if (cursor.otherKey && (this.rateLimitCooling({ request: cursor.otherKey })?.notBefore ?? 0) > Date.now()) { skip = 'other'; continue }
      skip = undefined
      const original = this.inspect(String(row.operation_id))
      if (original?.rateLimit && same(this.retrySource(original), original.rateLimit.source)) operations.push(original)
    }
    return { operations, ...(cursor === undefined ? {} : { next: cursor }) }
  }
  rateLimitPending(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, after: PublicationRateLimitPendingCursor | undefined, limit: number): { due: boolean; next?: PublicationRateLimitPendingCursor } {
    let cursor = after, skipRequest = false
    for (let n = 0; n < limit; n++) {
      const request = "json_extract(operation_json,'$.rateLimitScopes.request')", conversation = "COALESCE(json_extract(operation_json,'$.rateLimitScopes.conversation'),'')"
      const read = (range: string, parameters: string[], order = `${request},${conversation},ordinal`) => this.database.prepare(`SELECT ${request} AS request_key,${conversation} AS conversation_key
        FROM connector_publication_operation INDEXED BY connector_publication_rate_pending
        WHERE binding_id=? AND binding_revision=? AND state='pending' AND json_type(operation_json,'$.rateLimitScopes')='object'
          ${range ? 'AND ' + range : ''} ORDER BY ${order} LIMIT 1`).get(...scopeKey(boundary), ...parameters)
      let row: ReturnType<StatementSync['get']>
      if (!cursor) row = read('', [])
      else {
        if (!skipRequest) row = read(`${request}=? AND ${conversation}>?`, [cursor.request, cursor.conversation], `${conversation},ordinal`)
        if (!row) row = read(`${request}>?`, [cursor.request])
      }
      if (!row) return { due: false }
      cursor = { request: String(row.request_key), conversation: String(row.conversation_key) }
      skipRequest = (this.rateLimitCooling({ request: cursor.request })?.notBefore ?? 0) > Date.now()
      if (skipRequest || cursor.conversation && (this.rateLimitCooling({ request: cursor.conversation })?.notBefore ?? 0) > Date.now()) continue
      return { due: true }
    }
    return { due: false, ...(cursor ? { next: cursor } : {}) }
  }
  private bindContinuation(original: PublicationOperation, kind: ConnectionDeliveryRetrySource['kind'], attempt: number): PublicationOperation {
    const continuations = this.continuations(original)
    const edge = continuations.find(edge => edge.source.kind === kind && edge.source.attempt === attempt - 1 && edge.resolution === undefined)
    return edge ? { ...original, continuations: continuations.map(value => value === edge ? { ...value, resolution: { kind: 'attempt', attempt } } : value) } : original
  }
  /** Only original confirmed messages wholly sourced from this native conversation are already known.
   * Captured/relay/mixed or missing source facts remain useful context; no body or bot name is inspected. */
  knownContextMessages(recipient: PublicationContextRecipient, messageIds: readonly string[]): ReadonlySet<string> {
    const known = new Set<string>()
    if (!messageIds.length) return known
    const read = this.database.prepare(`SELECT candidate.value AS message_id FROM json_each(?) candidate WHERE EXISTS (
      SELECT 1 FROM connector_publication_operation original INDEXED BY connector_publication_context_message_scoped
      WHERE original.state='confirmed' AND json_extract(original.operation_json,'$.effect')='upsert'
        AND json_extract(original.operation_json,'$.target.application.domain')=? AND json_extract(original.operation_json,'$.target.application.appId')=?
        AND json_extract(original.operation_json,'$.target.application.issuer') IS ? AND json_extract(original.operation_json,'$.target.externalConversationId')=? AND json_extract(original.operation_json,'$.reference.hostId')=?
        AND json_extract(original.operation_json,'$.reference.agentSessionId')=? AND json_extract(original.operation_json,'$.reference.source.providerId')=?
        AND json_extract(original.operation_json,'$.reference.source.nativeSessionId')=? AND json_extract(original.operation_json,'$.mapping.messageId')=candidate.value
        AND json_extract(original.operation_json,'$.reference.source.kind')='native'
        AND json_extract(original.operation_json,'$.payload.relay') IS NULL
        AND json_type(original.operation_json,'$.sourceRecords')='array' AND json_array_length(original.operation_json,'$.sourceRecords')>0
        AND NOT EXISTS (SELECT 1 FROM json_each(original.operation_json,'$.sourceRecords') source
          WHERE json_extract(source.value,'$.hostId') IS NOT ? OR json_extract(source.value,'$.agentSessionId') IS NOT ?
            OR json_extract(source.value,'$.source.kind') IS NOT 'native' OR json_extract(source.value,'$.source.providerId') IS NOT ?
            OR json_extract(source.value,'$.source.nativeSessionId') IS NOT ?))`)
    for (let offset = 0; offset < messageIds.length; offset += 100) {
      for (const row of read.all(JSON.stringify(messageIds.slice(offset, offset + 100)), recipient.application.domain, recipient.application.appId, recipient.application.issuer ?? null,
        recipient.externalConversationId, recipient.hostId, recipient.agentSessionId, recipient.source.providerId, recipient.source.nativeSessionId,
        recipient.hostId, recipient.agentSessionId, recipient.source.providerId, recipient.source.nativeSessionId)) known.add(String(row.message_id))
    }
    return known
  }
  /** Called only after the original ingress/admission owner authorizes this exact query. */
  queueQueryReceived(boundary: PublicationBoundary, query: import('@agentmux/core/connections').ConnectionIngressMessage, directBinding?: RoomBinding): void {
    queueQueryFeedback(this, boundary, query, 'received', directBinding)
  }
  queryReceived(boundary: PublicationBoundary, ingressId: string): PublicationOperation | null {
    return this.inspect(queryFeedbackOperationId(boundary, ingressId, 'received'))
  }
  queryInputPosition(boundary: PublicationBoundary) { return queryInputPosition(this, boundary) }
  queryInputPending(boundary: PublicationBoundary, after: number, through?: number) { return queryInputPending(this, boundary, after, through) }
  commitQueryInputPage(boundary: PublicationBoundary, after: QueryInputPosition | null, page: import('@agentmux/core').AgentInputChangesPage, authorized: () => boolean): void {
    this.transaction(() => { if (!authorized()) throw Error('Original query audience unavailable'); queryInputPage(this, boundary, after, page) })
  }
  commitQueryInputReceipt(boundary: PublicationBoundary, original: PublicationOperation, inspection: import('@agentmux/core/connections').ConnectionIngressInspection, authorized: () => boolean): void {
    this.transaction(() => { if (!authorized()) throw Error('Original query audience unavailable'); queryInputReceipt(this, boundary, original, inspection) })
  }
  /** A new relationship boundary skips only ordinary effects that never crossed the dispatch boundary. */
  retireBindingPending(boundary: RoomBinding): void {
    for (const row of this.database.prepare("SELECT operation_json,state FROM connector_publication_operation WHERE binding_id=? AND binding_revision=? AND state='pending' AND json_extract(operation_json,'$.reference.source.kind') IN ('native','captured','ingress') AND json_extract(operation_json,'$.attempt') IS NULL").all(...scopeKey(boundary))) {
      this.write({ ...this.read(row)!, state: 'cancelled', reason: 'binding-revised' })
    }
  }
  /** Called synchronously inside the original Binding transaction, before it publishes its applied receipt. */
  queueBindingNotice(bindingOperationId: string, boundary: RoomBinding, event: BindingLifecyclePayload['event'], synchronization: boolean | null): string {
    const projectionId = 'binding-notice-' + digest([bindingOperationId, event, ...scopeKey(boundary)])
    const operationId = 'publication-' + digest(projectionId)
    const existing = this.inspect(operationId)
    if (existing) return existing.operationId
    const payload: BindingLifecyclePayload = { kind: 'binding-lifecycle', event, agentSessionId: boundary.agentSessionId, scope: boundary.scope, synchronization }
    const operation: PublicationOperation = {
      operationId, projectionId, sourceRevision: digest(payload), bindingId: boundary.bindingId, bindingRevision: boundary.revision,
      reference: { ...ref(boundary), source: { kind: 'binding-operation', operationId: bindingOperationId, event } },
      target: { connectionId: boundary.connectionId, application: boundary.application, externalConversationId: boundary.externalConversationId },
      publicationScope: boundary.scope.publication, presentationTime: Date.now(), payload, effect: 'upsert', fragment: { ordinal: 0, count: 1 }, state: 'pending'
    }
    this.database.prepare('INSERT INTO connector_publication_operation (operation_id,projection_id,source_revision,fragment_ordinal,binding_id,binding_revision,operation_json,state) VALUES (?,?,?,?,?,?,?,?)')
      .run(operationId, projectionId, operation.sourceRevision, 0, boundary.bindingId, boundary.revision, encode(operation), 'pending')
    return operationId
  }
  /** Only unfinished notice effects participate in recovery; historical conversation data is not scanned. */
  pendingBindingNotices(): PublicationOperation[] {
    return this.database.prepare("SELECT operation_json,state FROM connector_publication_operation WHERE json_extract(operation_json,'$.payload.kind')='binding-lifecycle' AND state IN ('pending','dispatching','unknown') ORDER BY ordinal")
      .all().map(row => this.read(row)!)
  }
  /** Explicit authored speech joins the original Outbox; it creates no conversation reader. */
  queueMoteReply(replyOperationId: string, ingressId: string, relationship: RoomBinding, payloads: Array<Extract<PublicationPayload, { kind: 'speech' }>>, details: PublicationSpeakerDetails, address?: PublicationAddress): string[] {
    const projectionId = 'mote-reply-' + digest([replyOperationId]), sourceRevision = digest([replyOperationId, ingressId, payloads, ...(address ? [address] : [])])
    return payloads.map((payload, ordinal) => {
      const operationId = 'publication-' + digest([projectionId, ordinal]), existing = this.inspect(operationId)
      if (existing) return existing.operationId
      const operation: PublicationOperation = { operationId, projectionId, sourceRevision, bindingId: relationship.bindingId, bindingRevision: relationship.revision,
        reference: { ...ref(relationship), source: { kind: 'mote-chat-reply', operationId: replyOperationId, ingressId } },
        target: { connectionId: relationship.connectionId, application: relationship.application, externalConversationId: relationship.externalConversationId },
        ...(address ? { address: publicationFragmentAddress(address, ordinal === 0)! } : {}), publicationScope: relationship.scope.publication, presentationTime: Date.now(), payload, speaker: { ...details, kind: 'agent', reference: ref(relationship) }, effect: 'upsert', fragment: { ordinal, count: payloads.length }, state: 'pending' }
      this.database.prepare('INSERT INTO connector_publication_operation (operation_id,projection_id,source_revision,fragment_ordinal,binding_id,binding_revision,operation_json,state) VALUES (?,?,?,?,?,?,?,?)')
        .run(operationId, projectionId, sourceRevision, ordinal, relationship.bindingId, relationship.revision, encode(operation), 'pending')
      return operationId
    })
  }
  pendingInputOnlyFeedback(): PublicationOperation[] {
    return this.database.prepare(`SELECT operation_json,state FROM connector_publication_operation WHERE ${inputOnlyFeedbackOpen} ORDER BY ordinal`).all().map(row => this.read(row)!)
  }
  /** Subscribe synchronously from the original admission snapshot. Only the
   * committed settlement wakes its readers. No observer drives the Outbox. */
  waitForReply(deliveries: readonly ConnectionDelivery[], waitMs: number, signal?: AbortSignal): Promise<void> | undefined {
    if (signal?.aborted || deliveries.some(d => ['not-applied', 'cancelled', 'superseded'].includes(d.state))) return
    const ids = deliveries.filter(d => d.receipt?.state !== 'confirmed').map(d => d.operationId)
    if (!ids.length) return
    const pending = new Set(ids)
    return new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', finish)
        for (const id of ids) {
          const observers = this.replyWaiters.get(id)
          observers?.delete(observe)
          if (!observers?.size) this.replyWaiters.delete(id)
        }
        resolve()
      }
      const observe = (settled?: PublicationOperation) => {
        if (settled && settled.receipt?.state === 'confirmed') {
          pending.delete(settled.operationId)
          if (pending.size) return
        } else if (settled && !['not-applied', 'cancelled', 'superseded'].includes(settled.state)) return
        finish()
      }
      const timer = setTimeout(finish, waitMs)
      signal?.addEventListener('abort', finish, { once: true })
      for (const id of ids) {
        let observers = this.replyWaiters.get(id)
        if (!observers) this.replyWaiters.set(id, observers = new Set())
        observers.add(observe)
      }
    })
  }
  releaseReplyWaiters(): void {
    for (const observers of this.replyWaiters.values()) for (const observe of observers) observe()
  }
  pendingMoteReplies(): PublicationOperation[] {
    return this.database.prepare(`SELECT operation_json,state FROM connector_publication_operation INDEXED BY connector_publication_mote_reply WHERE ${moteReplyOpen} AND ordinal IN (SELECT MIN(ordinal) FROM connector_publication_operation INDEXED BY connector_publication_mote_reply WHERE ${moteReplyOpen} GROUP BY projection_id) ORDER BY ordinal`).all().map(row => this.read(row)!)
  }
  list(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, limit = 30, after?: string, order: 'oldest' | 'newest' = 'oldest'): PublicationOperation[] {
    return this.operationRows(boundary, limit, after, order).map(row => this.read(row)!)
  }
  deliveries(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, limit = 30, after?: string, order: 'oldest' | 'newest' = 'oldest'): ConnectionDelivery[] {
    return this.operationRows(boundary, limit, after, order).map(row => this.delivery(this.read(row, 'projection')!))
  }
  inspectDelivery(operationId: string, includePresentation = false): ConnectionDelivery | null {
    const row = this.database.prepare('SELECT operation_json, state FROM connector_publication_operation WHERE operation_id=?').get(operationId)
    return row ? this.delivery(this.read(row, 'projection')!, includePresentation) : null
  }
  private operationRows(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, limit = 30, after?: string, order: 'oldest' | 'newest' = 'oldest') {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new AgentMuxError('Publication pages require a limit from 1 to 100.', 'INVALID_PUBLICATION_REQUEST')
    const cursor = after === undefined ? undefined : this.database.prepare('SELECT ordinal FROM connector_publication_operation WHERE binding_id=? AND binding_revision=? AND operation_id=?')
      .get(boundary.bindingId, boundary.revision, after)
    if (after !== undefined && !cursor) throw new AgentMuxError('The publication cursor belongs to another audience or operation.', 'INVALID_PUBLICATION_REQUEST')
    const direction = order === 'newest' ? 'DESC' : 'ASC', comparison = order === 'newest' ? '<' : '>'
    return this.database.prepare(`SELECT operation_json, state FROM connector_publication_operation WHERE binding_id=? AND binding_revision=?${cursor ? ` AND ordinal${comparison}?` : ''} ORDER BY ordinal ${direction} LIMIT ?`)
      .all(boundary.bindingId, boundary.revision, ...(cursor ? [cursor.ordinal!] : []), limit)
  }
  retainedCheckpoint(boundary: PublicationBoundary): ConversationCheckpoint | null {
    const saved = this.database.prepare('SELECT checkpoint_json FROM connector_publication_frontier WHERE binding_id=? AND binding_revision=? AND source_key=?').get(...scopeKey(boundary), 'unified')
    return saved ? parseConversationCheckpoint(JSON.parse(String(saved.checkpoint_json)), ref(boundary)) : null
  }
  nativeRecovery(boundary: PublicationBoundary): NativePublicationRecovery | null {
    const row = this.database.prepare('SELECT recovery_json FROM connector_publication_native_recovery WHERE binding_id=? AND binding_revision=?').get(...scopeKey(boundary))
    return row ? JSON.parse(String(row.recovery_json)) as NativePublicationRecovery : null
  }
  private saveNativeRecovery(boundary: PublicationBoundary, value: NativePublicationRecovery): void {
    this.database.prepare('INSERT INTO connector_publication_native_recovery VALUES(?,?,?) ON CONFLICT(binding_id,binding_revision) DO UPDATE SET recovery_json=excluded.recovery_json').run(...scopeKey(boundary), encode(value))
  }
  beginNativeRecovery(boundary: PublicationBoundary, range: NonNullable<ConversationChangesPage['nativeRecoveryRange']>, expected: ConversationCheckpoint, authorized: () => boolean, reviewOperationId?: string): void {
    this.transaction(() => {
      if (!authorized() || !reviewOperationId && !this.nativeReplayQualified(boundary)) throw new AgentMuxError('The original Binding or complete original effect evidence changed.', 'PUBLICATION_SOURCE_CONFLICT')
      const current = this.nativeRecovery(boundary)
      if (current && current.phase !== 'complete' && !(reviewOperationId && ['blocked', 'awaiting-review'].includes(current.phase))) throw new AgentMuxError('The original source recovery is still active. Its range is retained.', 'PUBLICATION_SOURCE_CONFLICT')
      const original = this.retainedCheckpoint(boundary)!, native = original.frontier.cuts.find(cut => cut.kind === 'native')
      if (!native || native.kind !== 'native' || range.from.agentSessionId !== boundary.agentSessionId || range.through.agentSessionId !== boundary.agentSessionId || !same(range.from.source, native.checkpoint.source) || !same(range.through.source, native.checkpoint.source) || original.sourceHostId !== expected.sourceHostId) throw new AgentMuxError('The offered range belongs to another original native source.', 'PUBLICATION_SOURCE_CONFLICT')
      if (!same(original.frontier.cuts.find(cut => cut.kind === 'native'), expected.frontier.cuts.find(cut => cut.kind === 'native'))) return
      const source = { kind: 'native' as const, ...range.from.source }, checkpoint: ConversationCheckpoint = { ...ref(boundary), sourceHostId: original.sourceHostId,
        frontier: { hostId: original.sourceHostId, agentSessionId: boundary.agentSessionId, scope: { sources: [source] }, cuts: [{ kind: 'native', checkpoint: range.from }] } }
      const value: NativePublicationRecovery = { ...(reviewOperationId ? { reviewOperationId } : {}), id: digest([scopeKey(boundary), range]), phase: 'clearing', effectAfter: 0, validatedAfter: 0, original, range, checkpoint }
      if (reviewOperationId) {
        if (this.nativeReview(boundary, reviewOperationId)) return
        const through = { ...checkpoint, frontier: { ...checkpoint.frontier, cuts: [{ kind: 'native' as const, checkpoint: range.through }] } }
        this.saveNativeReview(boundary, { operationId: reviewOperationId, state: 'preparing', target: { connectionId: boundary.connectionId, bindingId: boundary.bindingId, bindingRevision: boundary.revision, application: boundary.application, externalConversationId: boundary.externalConversationId }, original, from: checkpoint, through,
          publicRecords: 0, excludedRecords: 0, unmappedEffects: 0, unmappedOperations: [], first: null, last: null, items: [], next: null })
      }
      this.saveNativeRecovery(boundary, value)
      this.saveDecision(boundary, 'native-recovery-' + value.id, 'current', { kind: 'native-recovery', original, range })
    })
  }
  stageNativeRecovery(boundary: PublicationBoundary, expected: NativePublicationRecovery, page: ConversationChangesPage, units: readonly ConversationUnit[], authorized: () => boolean): void {
    this.transaction(() => {
      if (!authorized() || !same(this.nativeRecovery(boundary), expected) || expected.phase !== 'scanning') throw new AgentMuxError('The exact original recovery phase changed.', 'PUBLICATION_CHECKPOINT_CONFLICT')
      const insert = this.database.prepare('INSERT INTO connector_publication_native_recovery_record(binding_id,binding_revision,record_key,record_json,revision,semantic_revision,identity_qualified) VALUES(?,?,?,?,?,?,?) ON CONFLICT(binding_id,binding_revision,record_key) DO UPDATE SET conflict=CASE WHEN revision!=excluded.revision THEN 1 ELSE conflict END,identity_qualified=MIN(identity_qualified,excluded.identity_qualified)')
      const preview = sourceReviewItems(units, boundary, expected.reviewOperationId ? this.nativeReview(boundary, expected.reviewOperationId)!.through : page.checkpoint, !!expected.reviewOperationId)
      const publicKeys = new Set(preview.items.map(item => conversationRecordId(item.anchor.record)))
      for (const unit of units) for (const record of unit.records) {
        if (record.reference?.source.kind !== 'native') continue
        if (!isCompleteConversationRecord(record)) throw new AgentMuxError('Recovery requires complete original source records.', 'PUBLICATION_COMPLETE_RECORDS_REQUIRED')
        insert.run(...scopeKey(boundary), record.id, encode(record.reference), record.revision, conversationContentRevision(record), !publicKeys.has(conversationRecordId(record.reference)) ? 2 : record.order.kind === 'native-page' && record.order.recordIdentity === 'protocol' && recoveryRecordClosed(record, unit) ? 1 : 0)
      }
      if (expected.reviewOperationId) {
        const review = this.nativeReview(boundary, expected.reviewOperationId)!
        this.saveNativeReview(boundary, { ...review, publicRecords: review.publicRecords + preview.items.length, excludedRecords: review.excludedRecords + preview.excluded, first: review.first ?? preview.items[0]?.anchor ?? null, last: preview.items.at(-1)?.anchor ?? review.last })
      }
      this.saveNativeRecovery(boundary, { ...expected, checkpoint: page.checkpoint })
    })
  }
  finishNativeRecoveryScan(boundary: PublicationBoundary, authorized: () => boolean): void {
    this.transaction(() => {
      const value = this.nativeRecovery(boundary)
      if (!authorized() || value?.phase !== 'scanning') throw new AgentMuxError('The original scan phase changed.', 'PUBLICATION_SOURCE_CONFLICT')
      this.saveNativeRecovery(boundary, { ...value, nativeScanned: true, phase: 'qualifying' })
    })
  }
  /** One bounded owner transaction per turn, including old effect qualification
   * and version comparison. No whole-history JSON join runs on the Host loop. */
  advanceNativeRecovery(boundary: PublicationBoundary, authorized: () => boolean): void {
    this.transaction(() => {
      const value = this.nativeRecovery(boundary)
      if (!authorized() || !value) throw new AgentMuxError('The original recovery authority changed.', 'PUBLICATION_SOURCE_CONFLICT')
      if (value.phase === 'clearing') {
        for (const table of ['connector_publication_native_recovery_record', 'connector_publication_native_effect_proof'])
          this.database.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE binding_id=? AND binding_revision=? LIMIT 100)`).run(...scopeKey(boundary))
        const remaining = ['connector_publication_native_recovery_record', 'connector_publication_native_effect_proof'].some(table => this.database.prepare(`SELECT 1 FROM ${table} WHERE binding_id=? AND binding_revision=? LIMIT 1`).get(...scopeKey(boundary)))
        if (!remaining) this.saveNativeRecovery(boundary, { ...value, phase: 'qualifying' })
        return
      }
      if (value.phase === 'qualifying') {
        const rows = this.database.prepare('SELECT ordinal,operation_json FROM connector_publication_operation WHERE binding_id=? AND binding_revision=? AND ordinal>? ORDER BY ordinal LIMIT 100').all(...scopeKey(boundary), value.effectAfter)
        const insert = this.database.prepare(`INSERT INTO connector_publication_native_effect_proof VALUES(?,?,?,?,?) ON CONFLICT(binding_id,binding_revision,record_key) DO UPDATE SET semantic_revision=excluded.semantic_revision,ordinal=excluded.ordinal WHERE excluded.ordinal>ordinal`)
        for (const row of rows) {
          const operation = JSON.parse(String(row.operation_json)) as PublicationOperation
          if (!['native', 'captured'].includes(operation.reference.source.kind)) continue
          const refs = operation.sourceRecords ? [...new Map(operation.sourceRecords.map(reference => [conversationRecordId(reference), reference])).values()] : undefined, proofs = operation.sourceProofs
          if (!refs?.length || !proofs || refs.length !== proofs.length || refs.some(reference => {
            const proof = proofs.find(proof => same(proof.record, reference))
            return !proof?.closed || !proof.semanticRevision || reference.source.kind === 'native' && !proof.protocolIdentity
          })) {
            const gap: ConnectionDeliveryGap = { gapId: 'native-effect-unqualified-' + operation.operationId, source: { kind: 'native', ...value.range.from.source }, code: 'CONVERSATION_RECOVERY_EFFECT_UNCONFIRMED', reason: 'version-unavailable' }
            this.saveDecision(boundary, gap.gapId, value.id, { kind: 'gap', state: 'unresolved', gap })
            if (value.reviewOperationId) {
              const review = this.nativeReview(boundary, value.reviewOperationId)!
              this.saveNativeReview(boundary, { ...review, unmappedEffects: review.unmappedEffects + 1, unmappedOperations: review.unmappedOperations.length < 100 ? [...review.unmappedOperations, operation.operationId] : review.unmappedOperations })
              continue
            }
            this.saveNativeRecovery(boundary, { ...value, phase: 'blocked' }); return
          }
          for (const proof of proofs) insert.run(...scopeKey(boundary), conversationRecordId(proof.record), proof.semanticRevision, Number(row.ordinal))
        }
        this.saveNativeRecovery(boundary, { ...value, effectAfter: Number(rows.at(-1)?.ordinal ?? value.effectAfter), ...(rows.length ? { validatedAfter: 0 } : { phase: value.nativeScanned ? 'validating' : 'scanning' }) })
        return
      }
      if (value.phase !== 'validating') return
      // Newly admitted captured effects may be related. Qualify their exact delta
      // and repeat bounded validation before opening the first native effect.
      if (this.database.prepare('SELECT 1 FROM connector_publication_operation WHERE binding_id=? AND binding_revision=? AND ordinal>? LIMIT 1').get(...scopeKey(boundary), value.effectAfter)) {
        this.saveNativeRecovery(boundary, { ...value, phase: 'qualifying', validatedAfter: 0 }); return
      }
      const rows = this.database.prepare('SELECT rowid,record_key,record_json,semantic_revision,conflict,identity_qualified FROM connector_publication_native_recovery_record WHERE binding_id=? AND binding_revision=? AND rowid>? ORDER BY rowid LIMIT 100').all(...scopeKey(boundary), value.validatedAfter)
      const original = this.database.prepare('SELECT semantic_revision FROM connector_publication_native_effect_proof WHERE binding_id=? AND binding_revision=? AND record_key=?')
      for (const row of rows) {
        const previous = original.get(...scopeKey(boundary), String(row.record_key))
        if (row.identity_qualified === 2) continue
        if (!row.conflict && row.identity_qualified && (!previous || previous.semantic_revision === row.semantic_revision)) continue
        const record = JSON.parse(String(row.record_json)) as ConversationItemRef
        this.database.prepare('INSERT OR IGNORE INTO connector_publication_native_version_gap VALUES(?,?,?,?)').run(...scopeKey(boundary), String(row.record_key), row.conflict || !row.identity_qualified ? '*' : String(row.semantic_revision))
        const gap: ConnectionDeliveryGap = { gapId: 'native-recovery-version-' + digest([scopeKey(boundary), row.record_key]), record, code: 'CONVERSATION_RECOVERY_VERSION_UNCONFIRMED', reason: 'version-unavailable' }
        this.saveDecision(boundary, gap.gapId, String(row.semantic_revision), { kind: 'gap', state: 'unresolved', gap })
      }
      if (rows.length) { this.saveNativeRecovery(boundary, { ...value, validatedAfter: Number(rows.at(-1)!.rowid) }); return }
      if (value.reviewOperationId && !value.reviewApproved) {
        const review = this.nativeReview(boundary, value.reviewOperationId)!
        const offered = { ...review, state: review.unmappedEffects ? 'blocked' as const : 'ready' as const }
        this.saveNativeReview(boundary, { ...offered, digest: createHash('sha256').update(encode([scopeKey(boundary), offered.original, offered.from, offered.through, offered.publicRecords, offered.excludedRecords, offered.unmappedEffects, value.effectAfter])).digest('hex') })
        this.saveNativeRecovery(boundary, { ...value, phase: 'awaiting-review' }); return
      }
      if (value.reviewOperationId && this.nativeReview(boundary, value.reviewOperationId)?.unmappedEffects) {
        this.saveNativeRecovery(boundary, { ...value, phase: 'blocked' }); return
      }
      const current = this.retainedCheckpoint(boundary)!, before = value.original.frontier.cuts.find(c => c.kind === 'native'), actual = current.frontier.cuts.find(c => c.kind === 'native')
      if (!same(before, actual)) throw new AgentMuxError('The retained native frontier changed during recovery; its original range is retained.', 'PUBLICATION_CHECKPOINT_CONFLICT')
      const checkpoint = { ...current, frontier: { ...current.frontier, cuts: current.frontier.cuts.map(cut => cut.kind === 'native' ? { kind: 'native' as const, checkpoint: value.range.from } : cut) } }
      this.database.prepare('UPDATE connector_publication_frontier SET checkpoint_json=? WHERE binding_id=? AND binding_revision=? AND source_key=?').run(encode(checkpoint), ...scopeKey(boundary), 'unified')
      if (value.reviewOperationId) {
        const authorizedOrigin = { ...current, frontier: { ...current.frontier, cuts: current.frontier.cuts.map(cut => cut.kind === 'native' ? value.checkpoint.frontier.cuts.find(c => c.kind === 'native')! : cut) } }
        this.database.prepare('INSERT INTO connector_publication_frontier VALUES(?,?,?,?) ON CONFLICT(binding_id,binding_revision,source_key) DO UPDATE SET checkpoint_json=excluded.checkpoint_json').run(...scopeKey(boundary), 'authorized-origin', encode(authorizedOrigin))
      }
      this.saveNativeRecovery(boundary, { ...value, phase: 'replaying' })
    })
  }
  private nativeRecoveryUnits(boundary: PublicationBoundary, units: readonly ConversationUnit[]): readonly ConversationUnit[] {
    if (units.some(unit => unit.records.some(record => !isCompleteConversationRecord(record)))) throw new AgentMuxError('Recovery requires complete original source records.', 'PUBLICATION_COMPLETE_RECORDS_REQUIRED')
    const conflict = this.database.prepare("SELECT 1 FROM connector_publication_native_version_gap WHERE binding_id=? AND binding_revision=? AND record_key=? AND revision IN (?,'*')")
    return units.filter(unit => !unit.records.some(record => isCompleteConversationRecord(record) && record.reference?.source.kind === 'native' && conflict.get(...scopeKey(boundary), record.id, conversationContentRevision(record))))
  }
  recoveryOrigin(boundary: PublicationBoundary): ConversationCheckpoint | null {
    const row = this.database.prepare("SELECT checkpoint_json FROM connector_publication_frontier WHERE binding_id=? AND binding_revision=? AND source_key IN ('authorized-origin','origin') ORDER BY CASE source_key WHEN 'authorized-origin' THEN 0 ELSE 1 END LIMIT 1").get(...scopeKey(boundary))
    return row ? parseConversationCheckpoint(JSON.parse(String(row.checkpoint_json)), ref(boundary)) : boundary.sourceFrontier ?? null
  }
  /** Replaying a source may only reconcile effects whose complete original
   * membership and identity were actually admitted, including unknown/prepared. */
  nativeReplayQualified(boundary: PublicationBoundary): boolean {
    return !!this.recoveryOrigin(boundary)?.frontier.cuts.some(cut => cut.kind === 'native' && cut.checkpoint.scopeEvidence)
  }
  nativeReview(boundary: PublicationBoundary, operationId: string): ConnectionSourceReview | null {
    const row = this.database.prepare('SELECT review_json FROM connector_publication_native_review WHERE binding_id=? AND binding_revision=? AND operation_id=?').get(...scopeKey(boundary), operationId)
    return row ? JSON.parse(String(row.review_json)) as ConnectionSourceReview : null
  }
  private saveNativeReview(boundary: PublicationBoundary, review: ConnectionSourceReview): void {
    this.database.prepare('INSERT INTO connector_publication_native_review VALUES(?,?,?,?) ON CONFLICT(binding_id,binding_revision,operation_id) DO UPDATE SET review_json=excluded.review_json').run(...scopeKey(boundary), review.operationId, encode(review))
  }
  reviewItems(boundary: PublicationBoundary, review: ConnectionSourceReview, items: ConnectionSourceReview['items']): ConnectionSourceReview['items'] {
    if (review.state === 'preparing' || review.unmappedEffects || this.nativeRecovery(boundary)?.reviewOperationId !== review.operationId) return items
    const find = this.database.prepare(`SELECT candidate.conflict,candidate.identity_qualified,candidate.semantic_revision,proof.semantic_revision AS previous,original.operation_id
      FROM connector_publication_native_recovery_record candidate LEFT JOIN connector_publication_native_effect_proof proof
        ON proof.binding_id=candidate.binding_id AND proof.binding_revision=candidate.binding_revision AND proof.record_key=candidate.record_key
      LEFT JOIN connector_publication_operation original ON original.ordinal=proof.ordinal
      WHERE candidate.binding_id=? AND candidate.binding_revision=? AND candidate.record_key=?`)
    return items.map(item => {
      const row = find.get(...scopeKey(boundary), conversationRecordId(item.anchor.record))
      if (!row || row.conflict || !row.identity_qualified || row.previous && row.previous !== row.semantic_revision) return item
      return { ...item, disposition: row.previous ? 'existing-effect' as const : 'candidate' as const, ...(row.operation_id ? { existingOperationId: String(row.operation_id) } : {}) }
    })
  }
  decideNativeReview(boundary: PublicationBoundary, action: Extract<ConnectionSourceReviewAction, { action: 'approve' | 'cancel' }>, authorized: () => boolean): ConnectionSourceReview {
    return this.transaction(() => {
      const review = this.nativeReview(boundary, action.operationId), value = this.nativeRecovery(boundary)
      if (!authorized() || !review || value?.reviewOperationId !== action.operationId) throw new AgentMuxError('The exact original review or Binding authority changed.', 'PUBLICATION_SOURCE_CONFLICT')
      if (review.acceptedDigest) {
        if (action.action !== 'approve' || action.digest !== review.acceptedDigest) throw new AgentMuxError('This original range already has a retained authorization receipt.', 'PUBLICATION_SOURCE_CONFLICT')
        return review
      }
      if ((action.action === 'approve' || action.digest !== undefined) && action.digest !== review.digest || action.action === 'approve' && !['ready', 'blocked'].includes(review.state)) throw new AgentMuxError('Inspect the same original completed offer and confirm its exact digest.', 'PUBLICATION_SOURCE_CONFLICT')
      if (action.action === 'cancel') {
        const result = { ...review, state: 'cancelled' as const }; this.saveNativeReview(boundary, result)
        this.saveNativeRecovery(boundary, { ...value, phase: 'blocked' }); return result
      }
      const result = { ...review, acceptedDigest: action.digest, state: review.unmappedEffects ? 'blocked' as const : 'approved' as const }
      this.saveNativeReview(boundary, result)
      this.saveNativeRecovery(boundary, { ...value, reviewApproved: true, phase: review.unmappedEffects ? 'blocked' : 'qualifying', validatedAfter: 0 })
      this.saveDecision(boundary, 'native-range-grant-' + action.operationId, action.digest, { kind: 'native-range-grant', original: review.original, from: review.from, through: review.through })
      return result
    })
  }
  /** Lift frozen cuts, or the explicitly authorized creation's first real native origin. Never replace a saved cut. */
  checkpoint(boundary: PublicationBoundary, sourceHostId: string, origin?: ConversationCheckpoint): ConversationCheckpoint {
    return this.transaction(() => {
      const query = this.database.prepare('SELECT checkpoint_json FROM connector_publication_frontier WHERE binding_id=? AND binding_revision=? AND source_key=?')
      this.reconcileCapturedStartGap(boundary)
      const saved = this.retainedCheckpoint(boundary)
      if (saved) {
        const checkpoint = saved
        if (checkpoint.sourceHostId !== sourceHostId) throw new AgentMuxError('The retained source namespace changed.', 'PUBLICATION_SOURCE_CONFLICT')
        return checkpoint
      }
      if (boundary.publicationOrigin && (!origin || origin.frontier.cuts.length !== 1 || origin.frontier.cuts[0]?.kind !== 'native') || origin && !boundary.publicationOrigin)
        throw new AgentMuxError('This conversation has no accepted native beginning yet. Input and the original creation remain available.', 'AGENT_CONVERSATION_NATIVE_UNAVAILABLE')
      const initial: ConversationCheckpoint = origin ?? boundary.sourceFrontier ?? {
        ...ref(boundary), sourceHostId, frontier: { hostId: sourceHostId, agentSessionId: boundary.agentSessionId,
          scope: { sources: boundary.sourceCheckpoints.map(c => ({ kind: 'native' as const, ...c.source })) },
          cuts: boundary.sourceCheckpoints.map(c => {
            const original = query.get(...scopeKey(boundary), sourceKey(c.source))
            return { kind: 'native' as const, checkpoint: original ? JSON.parse(String(original.checkpoint_json)) : c }
          }) }
      }
      const checkpoint = parseConversationCheckpoint(initial, ref(boundary))
      if (checkpoint.sourceHostId !== sourceHostId) throw new AgentMuxError('The original Binding belongs to another source namespace.', 'PUBLICATION_SOURCE_CONFLICT')
      this.database.prepare('INSERT INTO connector_publication_frontier VALUES (?, ?, ?, ?)').run(...scopeKey(boundary), 'origin', encode(checkpoint))
      this.database.prepare('INSERT INTO connector_publication_frontier VALUES (?, ?, ?, ?)').run(...scopeKey(boundary), 'unified', encode(checkpoint))
      return checkpoint
    })
  }
  private reconcileCapturedStartGap(boundary: PublicationBoundary): void {
    const gap: ConnectionDeliveryGap = { gapId: 'gap-' + digest([...scopeKey(boundary), 'captured-start']), reason: 'start-cut-unconfirmed', code: 'PUBLICATION_CAPTURED_START_UNCONFIRMED' }
    if (boundary.scope.publication === 'future-native-user-facing') {
      // Only this owner's derived obligation was outside the frozen source scope.
      // Retain its original record; genuine content gaps have independent identities.
      this.database.prepare("UPDATE connector_publication_decision SET decision_json=json_set(decision_json,'$.state','resolved') WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision=? AND reason='content-accounted' AND decision_json=?")
        .run(...scopeKey(boundary), gap.gapId, digest(gap), encode({ kind: 'gap', gap, state: 'unresolved' }))
      return
    }
    if (boundary.sourceFrontier?.frontier.cuts.some(cut => cut.kind === 'captured')) return
    this.saveDecision(boundary, gap.gapId, digest(gap), { kind: 'gap', gap, state: 'unresolved' })
  }
  private saveDecision(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, id: string, revision: string, value: unknown, conflict: 'update' | 'preserve' = 'update'): void {
    this.decisionWrite.run(...scopeKey(boundary), 'unified', id, revision, 'content-accounted', encode(value), Number(conflict === 'update'))
  }
  groupReply(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, ingressId: string): GroupReplyIntent | null {
    const row = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision='current'")
      .get(...scopeKey(boundary), 'group-reply-' + digest(ingressId))
    return row ? JSON.parse(String(row.decision_json)) as GroupReplyIntent : null
  }
  saveGroupReply(boundary: PublicationBoundary, intent: GroupReplyIntent): GroupReplyIntent {
    return this.transaction(() => {
      const original = this.groupReply(boundary, intent.ingressId)
      if (original) {
        if (original.operationId !== intent.operationId || original.sourceMessageId !== intent.sourceMessageId || original.mentionUserId !== intent.mentionUserId)
          throw new AgentMuxError('This original request already has a saved mention selection.', 'CONNECTION_REPLY_OPERATION_CONFLICT')
        return original
      }
      const existing = this.database.prepare("SELECT 1 FROM connector_publication_operation WHERE binding_id=? AND binding_revision=? AND json_extract(operation_json,'$.replyQueryIngressId')=? LIMIT 1")
        .get(...scopeKey(boundary), intent.ingressId)
      const saved = existing ? { ...intent, missed: true as const } : intent
      this.saveDecision(boundary, 'group-reply-' + digest(intent.ingressId), 'current', saved)
      return saved
    })
  }
  /** Reuse only this accepted original part's exact derived image; no second resource cache. */
  retainedDiagram(boundary: PublicationBoundary, part: ConversationContentRef, text: string,
    textSha256: string, start: number, end: number): PublicationImage | undefined {
    const row = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision='current'")
      .get(...scopeKey(boundary), 'part-' + digest(publicationPartKey(part)))
    if (!row) return
    const value = JSON.parse(String(row.decision_json)) as RepresentationIntent
    if (value.kind !== 'representation' || !same(value.part, part) || value.text !== text) return
    return value.segments?.find(segment => {
      const derived = segment.image?.derivation
      return derived?.kind === 'mermaid' && derived.textSha256 === textSha256 && derived.start === start && derived.end === end
    })?.image
  }
  /** Reuse only a complete representation of this exact accepted part version. */
  retainedResource(boundary: PublicationBoundary, part: ConversationContentRef, textResource = false): ResolvedPublicationPart | undefined {
    const row = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision='current'")
      .get(...scopeKey(boundary), 'part-' + digest(publicationPartKey(part)))
    if (!row) return
    const value = JSON.parse(String(row.decision_json)) as RepresentationIntent
    if (value.kind !== 'representation' || !same(value.part, part)) return
    if (!value.image && !value.file && !value.segments && !textResource) return
    const gap = this.database.prepare("SELECT 1 FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND json_extract(decision_json,'$.kind')='gap' AND json_extract(decision_json,'$.state')='unresolved' AND json_extract(decision_json,'$.gap.part')=? LIMIT 1")
      .get(...scopeKey(boundary), encode(part))
    if (gap) return
    return value.image ? { kind: 'image', image: value.image } : value.file ? { kind: 'file', file: value.file }
      : value.segments ? { kind: 'markdown', text: value.text, segments: value.segments, complete: true } : textResource ? { kind: 'text', text: value.text } : undefined
  }
  private representationRows(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, projectionId: string, records: readonly ConversationItemRef[] = []): RepresentationRow[] {
    const rows: RepresentationRow[] = this.database.prepare("SELECT rowid,record_id,decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND json_extract(decision_json,'$.kind') IN ('representation','legacy-representation') AND json_extract(decision_json,'$.projectionId')=? ORDER BY rowid")
      .all(...scopeKey(boundary), projectionId).map(row => ({ ordinal: Number(row.rowid), id: String(row.record_id), value: JSON.parse(String(row.decision_json)) }))
    // Core content is grouped by original record: primary first, then its accepted
    // contributors. A newly recovered part must not acquire its position from rowid.
    const order = new Map<string, number>(), groups = new Map<string, RepresentationRow[]>()
    for (const record of records) { const id = conversationRecordId(record); if (!order.has(id)) order.set(id, order.size) }
    for (const row of rows) {
      const value = row.value, id = conversationRecordId(value.kind === 'representation' ? value.part.record : value.record)
      const group = groups.get(id) ?? []; group.push(row); groups.set(id, group)
    }
    const known = [...groups].filter(([id]) => order.has(id)).sort(([a], [b]) => order.get(a)! - order.get(b)!)
    let next = 0
    return [...groups].flatMap(([id, original]) => {
      // Unread contributor groups keep their accepted relative positions.
      const group = order.has(id) ? known[next++]![1] : original
      const index = (row: RepresentationRow) => row.value.kind === 'representation' && row.value.part.selector.kind === 'native-part' ? row.value.part.selector.partIndex : undefined
      return group.every(row => index(row) !== undefined) ? group.sort((a, b) => index(a)! - index(b)!) : group
    })
  }
  /** Retain original platform intent, not a fabricated version of a Core record. */
  private retainLegacyRepresentation(boundary: PublicationBoundary, projectionId: string): void {
    if (this.representationRows(boundary, projectionId).length) return
    const operations = this.database.prepare('SELECT operation_json,state FROM connector_publication_operation WHERE ordinal IN (SELECT MAX(ordinal) FROM connector_publication_operation WHERE projection_id=? GROUP BY fragment_ordinal) ORDER BY fragment_ordinal')
      .all(projectionId).map(row => this.read(row, 'projection')!).filter(operation => operation.effect === 'upsert' && operation.state !== 'cancelled' && operation.payload.kind === 'speech')
    if (!operations.length) return
    const reference = operations[0]!.reference
    if (reference.source.kind !== 'native' && reference.source.kind !== 'captured') return
    this.saveDecision(boundary, 'legacy-' + digest(projectionId), 'current', { kind: 'legacy-representation', projectionId, record: { ...reference, source: reference.source },
      operations: operations.map(operation => operation.operationId), text: operations.map(operation => publicationSpeechText(operation.payload as Extract<PublicationPayload, { kind: 'speech' }>)).join('') } satisfies LegacyRepresentationIntent)
  }
  /** Only accepted exact slots replace intent. Unread or unresolved parts keep their prior representation. */
  private materialize(boundary: PublicationBoundary, projectionId: string, unit: ConversationUnit, plan: PublicationContentPlan, coalesced: readonly string[], selected?: ConversationContentRef, records: readonly ConversationItemRef[] = [unit.event.reference!, ...unit.records.map(record => record.reference!)]): MaterializedPlan {
    for (const original of [projectionId, ...coalesced]) {
      this.retainLegacyRepresentation(boundary, original)
      if (original !== projectionId) for (const row of this.representationRows(boundary, original))
        this.database.prepare('UPDATE connector_publication_decision SET decision_json=? WHERE rowid=?').run(encode({ ...row.value, projectionId }), row.ordinal)
    }
    const covered = new Set(unit.records.filter(isCompleteConversationRecord).map(record => record.id)), blocked = new Set(plan.gaps.flatMap(gap => gap.part ? [conversationRecordId(gap.part.record)] : []))
    const pieces = new Map(plan.pieces.map(piece => [publicationPartKey(piece.part), piece])), preserveLegacy = new Set<string>(), preserveResources = new Set<string>()
    for (const row of this.representationRows(boundary, projectionId)) {
      const value = row.value, recordId = conversationRecordId(value.kind === 'representation' ? value.part.record : value.record)
      if (!covered.has(recordId)) continue
      if (selected && (value.kind === 'legacy-representation' || publicationPartKey(value.part) !== publicationPartKey(selected))) continue
      if (value.kind === 'legacy-representation') {
        if (blocked.has(recordId)) { preserveLegacy.add(recordId); continue }
      } else if (plan.gaps.some(gap => gap.part && publicationPartKey(gap.part) === publicationPartKey(value.part))) {
        if (value.image || value.file || value.segments?.some(segment => segment.image)) preserveResources.add(publicationPartKey(value.part))
        continue
      }
      else if (pieces.has(publicationPartKey(value.part))) continue
      // A complete accepted original record proves which selectors are present.
      // Missing records and failed resources never authorize this removal.
      this.database.prepare('DELETE FROM connector_publication_decision WHERE rowid=?').run(row.ordinal)
    }
    for (const piece of plan.pieces) {
      if (preserveLegacy.has(conversationRecordId(piece.part.record)) || preserveResources.has(publicationPartKey(piece.part))) continue
      this.saveDecision(boundary, 'part-' + digest(publicationPartKey(piece.part)), 'current', { kind: 'representation', projectionId, ...piece } satisfies RepresentationIntent)
    }
    const rows = this.representationRows(boundary, projectionId, records)
    const sources = rows.flatMap(row => row.value.kind === 'representation' && row.value.text && row.value.relay ? [row.value.relay] : [])
    return { ...plan, rows, ...(rows.some(row => row.value.kind === 'representation' && (row.value.image || row.value.file || row.value.segments)) ? { resourceParts: rows.map(row => row.value) } : {}), text: rows.map(row => row.value.text).filter(Boolean).join('\n\n'), ...(sources.length ? { relay: { sender: 'application', sources } } : {}) }
  }
  coverage(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, limit = 30, after?: string): ConnectionDeliveryCoverage {
    const pending = "json_extract(decision_json,'$.kind')='gap' AND json_extract(decision_json,'$.state')='unresolved'"
    const live = `(json_extract(decision_json,'$.kind')='origin' OR (${pending}))`
    const afterRow = after === undefined ? undefined : this.database.prepare('SELECT rowid FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND record_id=? AND source_key=?').get(...scopeKey(boundary), after, 'unified')
    if (after !== undefined && !afterRow) throw new AgentMuxError('Content cursor belongs to another exact Binding.', 'INVALID_PUBLICATION_REQUEST')
    // Old journals keyed origins per revision. Keep the first observation and all existing cursor addresses.
    const rows = this.database.prepare(`SELECT record_id,decision_json FROM connector_publication_decision AS current
      WHERE binding_id=? AND binding_revision=? AND ${live} AND rowid>?
      AND (json_extract(decision_json,'$.kind')='gap' OR NOT EXISTS (
        SELECT 1 FROM connector_publication_decision AS prior
        WHERE prior.binding_id=current.binding_id AND prior.binding_revision=current.binding_revision
          AND prior.source_revision <> 'original' AND json_extract(prior.decision_json,'$.kind')='origin'
          AND json_extract(prior.decision_json,'$.representation.part.record')=json_extract(current.decision_json,'$.representation.part.record')
          AND json_extract(prior.decision_json,'$.representation.part.selector')=json_extract(current.decision_json,'$.representation.part.selector')
          AND prior.rowid<current.rowid))
      ORDER BY rowid LIMIT ?`).all(...scopeKey(boundary), Number(afterRow?.rowid ?? 0), limit + 1)
    const entries: typeof rows = []; let bytes = 0
    for (const row of rows.slice(0, limit)) {
      const size = Buffer.byteLength(String(row.decision_json))
      if (entries.length && bytes + size > 3 * 1024 * 1024) break
      bytes += size; entries.push(row)
    }
    const gaps: ConnectionDeliveryCoverage['gaps'] = [], origins: ConnectionDeliveryCoverage['origins'] = []
    for (const row of entries) { const d = JSON.parse(String(row.decision_json)); if (d.kind === 'gap') gaps.push(d.gap); else origins.push(d.representation) }
    const incomplete = this.database.prepare(`SELECT 1 FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND ${pending} LIMIT 1`).get(...scopeKey(boundary))
    return parseConnectionDeliveryCoverage({ state: incomplete ? 'incomplete' : 'complete', gaps, origins,
      nextContent: rows.length > entries.length ? String(entries.at(-1)!.record_id) : null })
  }
  private saveOrigins(boundary: PublicationBoundary, origins: PublicationContentPlan['origins']): void {
    // Preserve the first proven platform origin across later journal observations of this record.
    for (const representation of origins) {
      const key = 'origin-' + digest(publicationPartKey(representation.part))
      this.saveDecision(boundary, key, 'original', { kind: 'origin', representation }, 'preserve')
    }
  }
  private origin(boundary: PublicationBoundary, unit: ConversationUnit, recordId: string) {
    const r = unit.records.find(r => r.id === recordId), item = r?.original.kind === 'captured' ? r.original.item : undefined, author = item?.authorExternal
    if (!author || item?.publicContent !== 'confirmed' || item.kind !== 'user_message' || item.source !== 'user') return
    try {
      if (!this.publicationMember(boundary, author.bindingId, author.bindingRevision)) return
      const row = this.database.prepare('SELECT record_json FROM connection_ingress_message WHERE domain=? AND app_id=? AND message_id=?')
        .get(connectionApplicationScope(boundary.application), boundary.application.appId, author.externalMessageId)
      if (!row) return
      const ingress = JSON.parse(String(row.record_json))
      if (r?.reference?.source.kind !== 'captured' || r.reference.source.recordId !== item.id ||
        item.id !== externalConversationRecordId(author) || ingress.body !== item.content ||
        ingress.externalConversationId !== boundary.externalConversationId || ingress.externalMessageId !== author.externalMessageId) return
      const target = ingress.group?.target
      const origin = { connectionId: boundary.connectionId, externalConversationId: boundary.externalConversationId, externalMessageId: author.externalMessageId }
      const sender = externalConversationAuthor(author)
      // A recorded group message can predate any input. A submitted message instead carries a Run receipt.
      if (target) {
        if (target.hostId === boundary.executionHostId && target.agentSessionId === boundary.agentSessionId &&
          target.connectionId === boundary.connectionId && target.bindingId === boundary.bindingId && target.bindingRevision === author.bindingRevision &&
          same(sender, { kind: 'external', ...origin, actor: ingress.actor, bindingId: target.bindingId, bindingRevision: target.bindingRevision,
            ...(target.authoritySource ? { authoritySource: target.authoritySource } : {}) })) return origin
        return
      }
      const input = ingress.input
      if (item.inputRef?.kind !== 'message' || !input || ingress.state === 'refused') return
      if (input.hostId !== boundary.executionHostId || input.agentSessionId !== boundary.agentSessionId ||
        item.inputRef.agentSessionId !== input.agentSessionId || item.inputRef.messageId !== input.messageId ||
        !same(item.inputRef.expectedRun, input.expectedRun) || !same(externalConversationAuthor(input.author), sender)) return
      return origin
    } catch { return }
  }
  /** Original intake configuration stays intact; only its publication association is resolved. */
  publicationMember(boundary: PublicationBoundary, bindingId: string, revision: number): boolean {
    if (bindingId !== boundary.bindingId) return false
    if (revision === boundary.revision) return true
    const original = this.bindings?.readExact(bindingId, revision)
    return !!original && sameRoomPublication(original, boundary)
  }
  /** Complete units, exact gaps and their next read frontier commit in the original outbox transaction. */
  commitPage(boundary: PublicationBoundary, after: ConversationCheckpoint, value: ConversationChangesPage, authorized: () => boolean, options: PublicationPageOptions): void {
    const page = parseConversationChangesPageForWindow(value, { ...ref(boundary), checkpoint: after, limit: 100, maxBytes: value.budgetBytes })
    const units = this.nativeRecoveryUnits(boundary, parseConversationUnitsForPage(options.units, page))
    const recordsById = new Map(units.flatMap(unit => unit.records.map(record => [record.id, record] as const)))
    const answerTargets = new Map<string, ConversationQuestionIdentity[]>()
    for (const unit of units) for (const relation of unit.event.relations) {
      if (relation.kind !== 'answers') continue
      const id = conversationRecordId(relation.from)
      const targets = answerTargets.get(id) ?? []
      targets.push(relation.question)
      answerTargets.set(id, targets)
    }
    const decisions = units.map(unit => ({ unit, plan: publicationContent(unit, boundary, page.checkpoint, { resolved: options.resolvedText, origin: id => this.origin(boundary, unit, id), quietGroupResponse: text => this.quietGroupResponse?.(boundary.bindingId, text), ...(options.speakers?.has(unit.event.id) ? { attributed: true } : {}) }) }))
    const questionRecords = units.flatMap(unit => unit.records.flatMap(record => {
      const reference = record.reference
      if (record.original.kind !== 'native' || reference?.source.kind !== 'native') return []
      const source = { providerId: reference.source.providerId, nativeSessionId: reference.source.nativeSessionId }
      return (record.original.item.questionRequest?.questions ?? []).flatMap(question => {
        const identity = conversationQuestionIdentity({ ...reference, source }, question.id)
        return identity ? [{ question: identity, record: reference, recordRevision: record.revision }] : []
      })
    }))
    const questionsRead = new Set(questionRecords.map(record => encode(record.question)))
    this.transaction(() => {
      if (!authorized()) throw new AgentMuxError('This exact Binding no longer authorizes publication.', 'PUBLICATION_NOT_AUTHORIZED')
      const row = this.database.prepare('SELECT checkpoint_json FROM connector_publication_frontier WHERE binding_id=? AND binding_revision=? AND source_key=?').get(...scopeKey(boundary), 'unified')
      if (!row || !same(JSON.parse(String(row.checkpoint_json)), after)) throw new AgentMuxError('The retained publication frontier changed.', 'PUBLICATION_CHECKPOINT_CONFLICT')
      this.reconcileCapturedStartGap(boundary)
      if (options.queryFeedback) projectQueryFeedback(this, boundary, units, options.queryAuthorized)
      const recovery = page.nativeRecoveryRange ? this.nativeRecovery(boundary) : null
      const recovering = !!recovery && same(page.nativeRecoveryRange, recovery.range)
      const recoveryId = recovering ? recovery.id : undefined
      const retainRecovery = (rowid: number) => {
        if (recoveryId) this.database.prepare(`UPDATE connector_publication_decision SET decision_json=json_set(decision_json,'$.nativeRecoveryId',?)
          WHERE rowid=? AND json_extract(decision_json,'$.nativeRecoveryId') IS NOT ?`).run(recoveryId, rowid, recoveryId)
      }
      const replyProjections = options.replyMetadata ? this.acceptReplyFacts(boundary, units, recovering) : []
      for (const original of questionRecords) this.saveDecision(boundary, 'question-read-' + digest(original.question), 'current', { kind: 'question-read', ...original })
      for (const coverage of conversationCoverageWithDiagnostics(page.coverage, units)) {
        const key = conversationSourceKey(coverage.source)
        const rows = this.database.prepare("SELECT rowid,decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND json_extract(decision_json,'$.kind')='gap' AND json_extract(decision_json,'$.state')='unresolved' AND json_extract(decision_json,'$.sourceKey')=?").all(...scopeKey(boundary), key)
        for (const row of rows) {
          const d = JSON.parse(String(row.decision_json))
          if (d.sourceKey !== key) continue
          const gap = d.gap as ConnectionDeliveryGap
          // Coverage is the current read window. An empty or unrelated window
          // does not prove that an earlier recorded relation has been closed.
          const targetRead = gap.record && ['CONVERSATION_ANCHOR_UNREAD', 'CONVERSATION_OBSERVED_TARGET_UNREAD'].includes(gap.code ?? '') && recordsById.has(conversationRecordId(gap.record))
          const sourceRecovered = !gap.record && !gap.code?.startsWith('CONVERSATION_') && coverage.current === 'complete-through-cut' && !coverage.gaps.length
          // An original answer's typed targets, not its current text/version,
          // survive separate read pages and reopen in this same decision.
          const questionReads = d.questionReads as QuestionReadWitness[] | undefined
          const accepted = questionReads && acceptQuestionReads(questionReads, questionsRead)
          if (targetRead || sourceRecovered || accepted && !same(accepted, questionReads)) this.database.prepare('UPDATE connector_publication_decision SET decision_json=? WHERE rowid=?').run(encode({ ...d,
            ...(accepted ? { questionReads: accepted } : {}), state: targetRead || sourceRecovered || accepted && questionReadsComplete(accepted) ? 'resolved' : 'unresolved' }), Number(row.rowid))
        }
        for (const original of coverage.gaps) {
          const gap: ConnectionDeliveryGap = { gapId: 'gap-' + digest([...scopeKey(boundary), key, original.code, original.record]), reason: 'source-gap', source: coverage.source, code: original.code, ...(original.record ? { record: original.record } : {}) }
          const revision = digest(original)
          if (original.code === 'CONVERSATION_QUESTION_TARGET_UNREAD' && original.record) {
            const prior = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision=?").get(...scopeKey(boundary), gap.gapId, revision)
            const previous = prior ? JSON.parse(String(prior.decision_json)) : undefined
            // Historical decisions without frozen targets cannot acquire proof
            // from a later answer version. Preserve their original unknown.
            if (previous && !previous.questionReads) continue
            const recordId = conversationRecordId(original.record)
            const record = recordsById.get(recordId)
            const targets = answerTargets.get(recordId) ?? []
            let witnesses: QuestionReadWitness[] = previous?.questionReads ?? []
            if (record && targets.length && !witnesses.some(witness => witness.recordRevision === record.revision)) {
              const originalTargets = [...new Map(targets.map(target => [encode(target), target])).values()]
              const read = originalTargets.flatMap(target => {
                const row = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision='current'")
                  .get(...scopeKey(boundary), 'question-read-' + digest(target))
                const accepted = row ? JSON.parse(String(row.decision_json)) : undefined
                return accepted?.kind === 'question-read' && same(accepted.question, target) ? [encode(target)] : []
              })
              witnesses = [...witnesses, { recordRevision: record.revision, targets: originalTargets, read }]
            }
            if (witnesses.length) {
              witnesses = acceptQuestionReads(witnesses, questionsRead)
              this.saveDecision(boundary, gap.gapId, revision, { kind: 'gap', state: questionReadsComplete(witnesses) ? 'resolved' : 'unresolved', sourceKey: key, gap, questionReads: witnesses })
              continue
            }
          }
          this.saveDecision(boundary, gap.gapId, revision, { kind: 'gap', state: 'unresolved', sourceKey: key, gap, ...(recoveryId ? { nativeRecoveryId: recoveryId } : {}) })
        }
      }
      for (const decision of decisions) {
        const { unit } = decision
        let plan = decision.plan
        const references = [unit.event.reference!, ...unit.records.map(r => r.reference!)]
        const keys = references.map(reference => 'projection-' + digest([...scopeKey(boundary), ...(reference.source.kind === 'native' ? [reference.source.providerId, reference.source.nativeSessionId, reference.source.recordId, 'speech'] : ['captured', reference.source.recordId, 'conversation'])]))
        const eventIds = [unit.event.id, ...(unit.event.coalesces ?? []).flatMap(edge => edge.fromEventIds)]
        const mappings = eventIds.map(id => this.eventMapping(boundary, id))
        const previousEvent = mappings[0]
        const represented = mappings.flatMap(mapping => mapping ? [mapping.projectionId] : [])
        const allowedEvents = new Set(eventIds), qualification = new Map<string, boolean>()
        const qualified = (projectionId: string) => {
          if (qualification.has(projectionId)) return qualification.get(projectionId)!
          const original = this.projectionHead(projectionId) ?? this.projectionHead(projectionId + '-failure')
          const accepted = !original || (original.event ? allowedEvents.has(original.event.id) : (original.reference.source.kind === 'native' || original.reference.source.kind === 'captured') && references.some(reference => conversationRecordId(reference) === conversationRecordId(original.reference as ConversationItemRef)))
          qualification.set(projectionId, accepted); return accepted
        }
        const ambiguous = new Set<string>()
        for (const record of unit.records) {
          const prior = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND json_extract(decision_json,'$.kind')='representation' AND json_extract(decision_json,'$.part.record')=?")
            .all(...scopeKey(boundary), encode(record.reference))
          const retainedFailure = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision='current' AND json_extract(decision_json,'$.kind')='failure-record'").get(...scopeKey(boundary), 'failure-record-' + digest(record.reference))
          if (retainedFailure && !qualified(JSON.parse(String(retainedFailure.decision_json)).projectionId)) ambiguous.add(record.id)
          if (prior.some(row => { const intent = JSON.parse(String(row.decision_json)) as RepresentationIntent; return intent.text && !qualified(intent.projectionId) })) ambiguous.add(record.id)
        }
        if (ambiguous.size) {
          const gaps = unit.records.filter(record => ambiguous.has(record.id)).map(record => {
            const slot = unit.event.content.find(slot => slot.recordId === record.id)
            return { gapId: record.id, reason: 'source-gap' as const, code: 'PUBLICATION_REPRESENTATION_RELATION_UNCONFIRMED', record: record.reference!, event: { id: unit.event.id, revision: unit.event.revision },
              ...(slot ? { part: { record: record.reference!, recordRevision: record.revision, selector: slot.selector } } : {}), anchor: { record: record.reference!, revision: record.revision, frontier: page.checkpoint } }
          })
          const { failure: _unconfirmedFailure, ...acceptedPlan } = plan
          plan = { ...acceptedPlan, pieces: plan.pieces.filter(piece => !ambiguous.has(conversationRecordId(piece.part.record))),
            origins: plan.origins.filter(origin => !ambiguous.has(conversationRecordId(origin.part.record))), gaps: [...plan.gaps, ...gaps], complete: false }
        }
        const existing = [...new Set([...keys.filter(key => this.projectionHead(key) || this.projectionHead(key + '-failure')), ...represented])].filter(qualified)
        const projectionId = existing[0] ?? keys[0]!, coalesced = existing.filter(id => id !== projectionId)
        const mappingConflict = !qualified(projectionId)
        // An unchanged payload can still acquire a new Core coalescence. A missing
        // part also needs its original projection even before the first effect.
        const event = { id: unit.event.id, revision: unit.event.revision }
        const partGap = plan.gaps.some(gap => gap.part)
        if (!mappingConflict && (existing.length || plan.pieces.length || plan.failure || partGap)) {
          // The event revision identifies the witness that established the link.
          // Parts, gaps and effects keep their own exact versions independently.
          const sourceProofs = partGap ? admissionProofs(unit) : undefined
          if (previousEvent?.projectionId !== projectionId || !same(previousEvent.records, references) ||
              sourceProofs && !same(previousEvent.sourceProofs, sourceProofs))
            this.saveEventMapping(boundary, event.id, encode({ kind: 'event-representation', event, records: references, sourceProofs, projectionId }))
        }
        // A pending-content gap is superseded only when its replacement can actually queue.
        const pendingResolutions: number[] = []
        const coveredResources = new Set<ConnectionDeliveryGap>()
        const relatedGaps = unit.records.flatMap(record => this.database.prepare("SELECT rowid,source_key,decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND json_extract(decision_json,'$.kind')='gap' AND json_extract(decision_json,'$.state')='unresolved' AND json_extract(decision_json,'$.gap.part.record')=?").all(...scopeKey(boundary), encode(record.reference)))
        for (const row of relatedGaps) {
          const d = JSON.parse(String(row.decision_json))
          const missing = plan.gaps.find(gap => same(gap.part, d.gap.part) && same(gap.event, d.gap.event) &&
            (gap.reason === d.gap.reason || gap.reason === 'resource-unavailable' && d.gap.reason === 'version-unavailable'))
          if (missing) {
            // A deferred read still protects the representation, but its exact
            // original already has a recovery owner. No new failure was observed.
            if (missing.reason === 'resource-unavailable' && missing.part && d.gap.reason === 'version-unavailable' &&
              row.source_key === 'unified' && d.gap.code !== 'PUBLICATION_A2A_ORIGINAL_UNAVAILABLE' &&
              d.gap.anchor?.revision === missing.part.recordRevision && same(d.gap.anchor.record, missing.part.record) &&
              options.resolvedText.get(publicationPartKey(missing.part))?.kind === 'resource-deferred') {
              coveredResources.add(missing)
              retainRecovery(Number(row.rowid))
            }
            continue
          }
          if (d.kind === 'gap' && !d.inputAlias && d.gap.part && !ambiguous.has(conversationRecordId(d.gap.part.record)) && unit.records.some(r => r.id === conversationRecordId(d.gap.part.record))) {
            if (d.gap.reason === 'version-unavailable' || d.gap.code === 'PUBLICATION_PENDING_CONTENT_UNCONFIRMED') pendingResolutions.push(Number(row.rowid))
            else this.database.prepare('UPDATE connector_publication_decision SET decision_json=? WHERE rowid=?').run(encode({ ...d, state: 'resolved' }), Number(row.rowid))
          }
        }
        if (plan.excluded.length) this.saveExclusions(boundary, event, plan.excluded)
        for (const gap of plan.gaps) {
          // Replay must also tag an existing resource row from an older writer.
          const covered = coveredResources.has(gap)
          if (covered && !recovering) continue
          const stored = { ...gap, gapId: 'gap-' + digest([...scopeKey(boundary), gap.event, gap.part, gap.reason]) }
          const inputAlias = publicationInputAlias(unit, gap)
          // A replacement window does not change this missing part's original read cut.
          const retained = this.database.prepare("SELECT rowid FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision=? AND json_extract(decision_json,'$.state')='unresolved'")
            .get(...scopeKey(boundary), stored.gapId, gap.part?.recordRevision ?? unit.event.revision)
          if (retained) retainRecovery(Number(retained.rowid))
          if (retained || covered) continue
          this.saveDecision(boundary, stored.gapId, gap.part?.recordRevision ?? unit.event.revision, { kind: 'gap', gap: stored, state: 'unresolved', ...(recoveryId ? { nativeRecoveryId: recoveryId } : {}), ...(inputAlias ? { inputAlias } : {}) })
        }
        this.saveOrigins(boundary, plan.origins)
        if (mappingConflict) continue
        if (plan.quietIngressId && !recovering && originalFinalReply(this, boundary, unit)?.ingressId === plan.quietIngressId) {
          const quiet = this.groupReply(boundary, plan.quietIngressId)
          if (quiet && !quiet.deliveryOperationId && !quiet.missed) this.saveDecision(boundary, 'group-reply-' + digest(quiet.ingressId), 'current', { ...quiet, missed: true })
        }
        const { failure: _failure, ...materialized } = this.materialize(boundary, projectionId, unit, plan, coalesced)
        // An input's transport-only observation has no new public body or receipt.
        // Keep its original captured representation instead of dropping that receipt.
        const inputWireOnly = !plan.pieces.length && unit.records.length > 0 && unit.records.every(record => isCompleteConversationRecord(record) && record.original.kind === 'native' && record.original.item.kind === 'user-message' && conversationNativeInputWitness(record)?.key !== undefined)
        const admitted = !inputWireOnly && this.queueRepresentation(boundary, projectionId, unit, materialized, options.fragmentBytes ?? 4096, undefined, undefined,
          plan.pieces.map(piece => options.questions?.get(conversationRecordId(piece.part.record))).find(value => value !== undefined), options.fragmentText, options.speakers?.get(unit.event.id), undefined, options.replyMetadata, recovering, undefined, options.replyAddress)
        if (admitted) for (const ordinal of pendingResolutions) this.database.prepare("UPDATE connector_publication_decision SET decision_json=json_set(decision_json,'$.state','resolved') WHERE rowid=?").run(ordinal)
        // A turn result supplements ordinary content. Its own fragment cannot replace
        // or withdraw a public answer that shares the accepted original event.
        if (plan.failure || this.projectionHead(projectionId + '-failure')) this.queueRepresentation(boundary, projectionId + '-failure', unit,
          { ...plan, text: '', pieces: [] }, options.fragmentBytes ?? 4096)
        this.projectOriginalMessages(boundary, unit, options.originals?.get(unit.event.id) ?? [], page.checkpoint, options.fragmentBytes ?? 4096, options.fragmentText)
        // Explicit Core coalescence moves only representation intent. Original
        // platform mappings retire through their normal ordered effects; an
        // unknown predecessor remains inspect-only and keeps its request bytes.
        if (admitted) for (const original of coalesced) {
          this.queueRepresentation(boundary, original, unit, { text: '', pieces: [], gaps: [], origins: [], excluded: [], complete: true }, options.fragmentBytes ?? 4096)
          this.queueRepresentation(boundary, original + '-failure', unit, { text: '', pieces: [], gaps: [], origins: [], excluded: [], complete: true }, options.fragmentBytes ?? 4096)
        }
      }
      this.accountInputAliases(boundary, units)
      for (const projectionId of replyProjections) this.refreshReplyMetadata(boundary, projectionId, options.fragmentText)
      this.database.prepare('UPDATE connector_publication_frontier SET checkpoint_json=? WHERE binding_id=? AND binding_revision=? AND source_key=?').run(encode(page.checkpoint), ...scopeKey(boundary), 'unified')
      if (recovering && recovery.phase === 'replaying' && page.coverage.some(coverage => coverage.source.kind === 'native' && coverage.current === 'complete-through-cut' && !coverage.gaps.length)) this.saveNativeRecovery(boundary, { ...recovery, phase: 'complete' })
    })
  }
  // Both page admission and later recovery follow the latest mapping for the same event.
  private eventRead?: StatementSync
  private eventMapping(boundary: PublicationBoundary, id: string): EventMapping | undefined {
    this.eventRead ??= this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND json_extract(decision_json,'$.kind')='event-representation' ORDER BY rowid DESC LIMIT 1")
    const row = this.eventRead.get(...scopeKey(boundary), 'event-' + digest(id))
    return row ? JSON.parse(String(row.decision_json)) : undefined
  }
  // Older writers can append a versioned row between two changes to our single
  // mapping. Replacing just this slot gives both readers the newest rowid.
  private eventWrite?: StatementSync
  private saveEventMapping(boundary: PublicationBoundary, id: string, value: string): void {
    this.eventWrite ??= this.database.prepare(`INSERT OR REPLACE INTO connector_publication_decision
      (binding_id,binding_revision,source_key,record_id,source_revision,reason,decision_json)
      VALUES (?,?,'unified',?,'current','content-accounted',?)`)
    this.eventWrite.run(...scopeKey(boundary), 'event-' + digest(id), value)
  }
  private legacyExclusion?: StatementSync
  private saveExclusions(boundary: PublicationBoundary, event: { id: string; revision: string }, excluded: ConversationContentRef[]): void {
    const id = 'scope-' + digest(event.id)
    // Reuse an exact pre-upgrade decision. Otherwise keep the first witness
    // of each excluded set, independent of changes to other contributors.
    this.legacyExclusion ??= this.database.prepare(`SELECT decision_json FROM connector_publication_decision
      WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision=?`)
    const legacy = this.legacyExclusion.get(...scopeKey(boundary), id, event.revision)
    if (legacy && same(JSON.parse(String(legacy.decision_json))?.excluded, excluded)) return
    this.saveDecision(boundary, id, digest(excluded), { kind: 'scope', event, excluded }, 'preserve')
  }
  /** A public captured span represents only its exact accepted native text wrapper. */
  private accountInputAliases(boundary: PublicationBoundary, units: readonly ConversationUnit[]): void {
    if (boundary.scope.publication !== 'future-shared-conversation') return
    const records = units.flatMap(unit => unit.records).filter(isCompleteConversationRecord), keys = new Map<string, NonNullable<RepresentationIntent['publicInputKey']>>()
    for (const record of records) {
      if (record.original.kind === 'captured' && record.original.item.kind !== 'user_message') continue
      const key = conversationOriginalInput(record)
      if (key) keys.set(encode(key), key)
    }
    const aliases = new Map<number, InputAliasDecision>(), witnesses = units.flatMap(unit => unit.event.inputAdoption?.witnesses ?? [])
    const collect = (rows: Record<string, unknown>[]) => { for (const row of rows) aliases.set(Number(row.rowid), JSON.parse(String(row.decision_json))) }
    for (const key of keys.keys()) collect(this.database.prepare("SELECT rowid,decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND json_extract(decision_json,'$.kind')='gap' AND json_type(decision_json,'$.inputAlias.key')='object' AND json_extract(decision_json,'$.inputAlias.key')=?").all(...scopeKey(boundary), key))
    // Include prior facts for a changed native record so Core can reject conflicting source/key updates.
    for (const record of records) if (record.original.kind === 'native' && record.reference && conversationNativeInputWitness(record)) {
      collect(this.database.prepare("SELECT rowid,decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND json_extract(decision_json,'$.kind')='gap' AND json_type(decision_json,'$.inputAlias.key')='object' AND json_extract(decision_json,'$.inputAlias.record')=?").all(...scopeKey(boundary), encode(record.reference)))
      const witness = conversationNativeInputWitness(record)
      if (witness) witnesses.push(witness)
    }
    if (!aliases.size) return
    witnesses.push(...[...aliases.values()].map(value => value.inputAlias))
    const context = mergeConversationInputAdoptionContexts(units.map(unit => ({ records: unit.records.filter(isCompleteConversationRecord), context: unit.event.inputAdoption })))
    const accepted = conversationInputAdoptionEdges(records, { ...context, witnesses })
    if (accepted.unconfirmed) return
    const byKey = new Map<string, Array<[number, InputAliasDecision]>>()
    for (const entry of aliases) if (entry[1].state === 'unresolved' && entry[1].inputAlias.key) {
      const key = encode(entry[1].inputAlias.key), group = byKey.get(key) ?? []
      group.push(entry); byKey.set(key, group)
    }
    for (const [encoded, key] of keys) {
      const related = byKey.get(encoded)
      if (!related?.length) continue
      const publicParts = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND json_extract(decision_json,'$.kind')='representation' AND json_type(decision_json,'$.publicInputKey')='object' AND json_extract(decision_json,'$.publicInputKey')=?").all(...scopeKey(boundary), encoded)
        .map(row => JSON.parse(String(row.decision_json)) as RepresentationIntent)
        .filter(part => part.purpose === 'conversation' && part.part.record.source.kind === 'captured' && part.part.selector.kind === 'captured-field' && part.part.selector.field === 'content' && same(part.publicInputKey, key))
      if (publicParts.length !== 1) continue
      for (const [ordinal, value] of related) {
        const identity = conversationInputIdentity(value.inputAlias.record.hostId, key), association = accepted.byKey.get(identity)
        if (accepted.unconfirmedKeys.has(identity) || accepted.ambiguous.has(identity) || association?.length !== 1 || !association[0]!.key || conversationRecordId(association[0]!.record) !== conversationRecordId(value.inputAlias.record)) continue
        if (publicParts[0]!.part.record.hostId !== value.inputAlias.record.hostId || publicParts[0]!.part.record.agentSessionId !== key.agentSessionId) continue
        this.database.prepare('UPDATE connector_publication_decision SET decision_json=? WHERE rowid=?').run(encode({ ...value, state: 'resolved' }), ordinal)
      }
    }
  }
  /** Small delivery witnesses live beside their original representation, not in a second history. */
  private replyProjection(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, projectionId: string): ReplyProjection | undefined {
    const row = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision='current'")
      .get(...scopeKey(boundary), 'reply-projection-' + digest(projectionId))
    return row ? JSON.parse(String(row.decision_json)) as ReplyProjection : undefined
  }
  private replySnapshot(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, projection: ReplyProjection): ReplyPublicationMetadata {
    const rows = new Map<number, ReplyFact>()
    for (const [field, key] of [['recordKey', projection.recordKey], ['turnKey', projection.turnKey]] as const) {
      if (!key) continue
      for (const row of this.database.prepare(`SELECT rowid,decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=?
        AND json_extract(decision_json,'$.kind') IN ('reply-fact','reply-projection') AND json_extract(decision_json,'$.kind')='reply-fact'
        AND json_extract(decision_json,'$.${field}')=?`).all(...scopeKey(boundary), key)) rows.set(Number(row.rowid), JSON.parse(String(row.decision_json)))
    }
    const snapshot = replyMetadata(projection, [...rows.values()])
    // Retain only the contributing field witnesses, not a copy of this turn's history.
    this.saveDecision(boundary, 'reply-snapshot-' + digest([projection.projectionId, snapshot.metadata]), digest([projection, snapshot.witnesses]), { kind: 'reply-snapshot', projection, ...snapshot })
    return snapshot.metadata
  }
  private acceptReplyFacts(boundary: PublicationBoundary, units: readonly ConversationUnit[], recovering = false): Set<string> {
    const projections = new Set<string>()
    for (const record of units.flatMap(unit => unit.records)) {
      if (!isCompleteConversationRecord(record)) continue
      const witness = replyRecord(record, boundary.executionHostId, boundary.agentSessionId)
      if (!witness || record.original.kind !== 'native') continue
      const id = 'reply-fact-' + digest(witness.recordKey)
      const row = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision='current'").get(...scopeKey(boundary), id)
      const prior = row ? JSON.parse(String(row.decision_json)) as ReplyFact : undefined, item = record.original.item
      // A rewritten observation cannot re-establish precedence among old turn
      // facts. Keep their exact accepted versions and ordering. A new public
      // response may carry its own directly scoped response usage.
      if (recovering && (prior || item.kind !== 'assistant-message' || item.metrics?.scope !== 'response' || item.turnOutcome || !item.contentParts.some(part => part.contentEligibility === 'public' && (part.kind === 'text' || part.kind === 'resource')))) continue
      if (!prior && !item.metrics && !item.turnOutcome) continue
      const fact: ReplyFact = { kind: 'reply-fact', ...witness, ...(item.metrics ? { metrics: item.metrics } : {}), ...(item.turnOutcome && witness.turnKey ? { outcome: item.turnOutcome.status } : {}) }
      if (same(prior, fact)) continue
      this.saveDecision(boundary, id, 'current', fact)
      for (const value of [prior, fact]) if (value) for (const [field, key] of [['recordKey', value.recordKey], ['turnKey', value.turnKey]] as const) {
        if (!key) continue
        for (const linked of this.database.prepare(`SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=?
          AND json_extract(decision_json,'$.kind') IN ('reply-fact','reply-projection') AND json_extract(decision_json,'$.kind')='reply-projection'
          AND json_extract(decision_json,'$.${field}')=?`).all(...scopeKey(boundary), key)) projections.add((JSON.parse(String(linked.decision_json)) as ReplyProjection).projectionId)
      }
    }
    return recovering ? new Set() : projections
  }
  private projectReplyMetadata(boundary: PublicationBoundary, projectionId: string, unit: ConversationUnit, plan: MaterializedPlan, exists: boolean, recovering = false): ReplyPublicationMetadata | undefined {
    const prior = this.replyProjection(boundary, projectionId)
    if (recovering && exists) {
      const original = this.database.prepare('SELECT operation_json,state FROM connector_publication_operation WHERE ordinal IN (SELECT MAX(ordinal) FROM connector_publication_operation WHERE projection_id=? GROUP BY fragment_ordinal) ORDER BY fragment_ordinal DESC')
        .all(projectionId).map(row => this.read(row, 'projection')!).find(operation => operation.effect === 'upsert' && operation.payload.kind === 'speech')
      return original?.payload.kind === 'speech' ? original.payload.replyMetadata : undefined
    }
    // Upgrades cannot enroll a previously frozen request, even when its source reappears.
    if (!prior && exists) return
    const piece = [...plan.pieces].reverse().find(piece => piece.text && !piece.image && !piece.file)
    const record = piece && unit.records.find(record => same(record.reference, piece.part.record) && record.revision === piece.part.recordRevision)
    if (!record || !isCompleteConversationRecord(record) || record.original.kind !== 'native' || record.original.item.kind !== 'assistant-message')
      return prior && plan.phase === 'final' ? this.replySnapshot(boundary, prior) : undefined
    const witness = replyRecord(record, boundary.executionHostId, boundary.agentSessionId)
    if (!witness) return
    const projection: ReplyProjection = { kind: 'reply-projection', projectionId, ...witness }
    this.saveDecision(boundary, 'reply-projection-' + digest(projectionId), 'current', projection)
    return record.original.item.messagePhase === 'final' ? this.replySnapshot(boundary, projection) : undefined
  }
  private currentUpserts(projectionId: string): PublicationOperation[] {
    return this.database.prepare(`SELECT operation_json,state FROM connector_publication_operation
      WHERE ordinal IN (SELECT MAX(ordinal) FROM connector_publication_operation WHERE projection_id=? GROUP BY fragment_ordinal)
        AND state NOT IN ('cancelled','superseded') ORDER BY fragment_ordinal`)
      .all(projectionId).map(row => this.read(row)!).filter(operation => this.currentUpsert(operation))
  }
  private currentUpsert(operation: PublicationOperation): boolean {
    return operation.effect === 'upsert' && operation.state !== 'cancelled' && operation.state !== 'superseded' &&
      (operation.state !== 'not-applied' || operation.uploads?.at(-1)?.state !== 'unknown' || this.currentMedia(operation))
  }
  private frozenUpserts(operation: PublicationOperation): PublicationOperation[] {
    const frozen = this.database.prepare(`SELECT operation_json,state FROM connector_publication_operation WHERE ordinal IN (
      SELECT (SELECT original.ordinal FROM connector_publication_operation original
        WHERE original.projection_id=? AND original.fragment_ordinal=slots.fragment_ordinal AND original.source_revision=?
          AND json_extract(original.operation_json,'$.effect')='upsert' ORDER BY original.ordinal DESC LIMIT 1)
      FROM (SELECT DISTINCT fragment_ordinal FROM connector_publication_operation WHERE projection_id=?) slots
    ) ORDER BY fragment_ordinal`).all(operation.projectionId, operation.sourceRevision, operation.projectionId).map(row => this.read(row)!)
    // Filling a gap after delivery inserts only the changed suffix. A caption
    // can lie on either side of the gap. Restore the unchanged prefix as of
    // that insertion, then let qualifyPending verify the entire frozen digest.
    const missing = operation.fragment.count - frozen.length
    if (missing <= 0 || missing > operation.fragment.ordinal) return frozen
    const samePart = (value: PublicationOperation, ordinal: number) =>
      value.fragment.ordinal === ordinal && value.effect === 'upsert' &&
      (value.payload.kind === 'image' || value.payload.kind === 'file' || value.payload.kind === 'speech') &&
      sameMediaSource(value, operation)
    if (frozen[operation.fragment.ordinal - missing]?.operationId !== operation.operationId ||
      !frozen.every((value, index) => value.fragment.count === operation.fragment.count && samePart(value, missing + index))) return frozen
    const prefix = this.database.prepare(`SELECT operation_json,state FROM connector_publication_operation WHERE ordinal IN (
      SELECT MAX(ordinal) FROM connector_publication_operation WHERE projection_id=? AND fragment_ordinal<?
        AND ordinal < (SELECT ordinal FROM connector_publication_operation WHERE operation_id=?)
      GROUP BY fragment_ordinal
    ) ORDER BY fragment_ordinal`).all(operation.projectionId, missing, operation.operationId).map(row => this.read(row)!)
    if (prefix.length !== missing || !prefix.every(samePart)) return frozen
    return [...prefix, ...frozen]
  }
  /** A late snapshot changes only an already confirmed editable original card. */
  private refreshReplyMetadata(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, projectionId: string, fragmentText?: PublicationPageOptions['fragmentText']): void {
    const projection = this.replyProjection(boundary, projectionId)
    if (!projection) return
    const latest = this.currentUpserts(projectionId)
    const original = [...latest].reverse().find(operation => operation.payload.kind === 'speech')
    if (!original || original.state !== 'confirmed' || !original.mapping || original.payload.kind !== 'speech' || original.payload.phase !== 'final' || !original.payload.replyMetadata) return
    const metadata = this.replySnapshot(boundary, projection), payload = { ...original.payload, replyMetadata: metadata }
    if (same(original.payload, payload)) return
    const split = fragmentText?.(payload, original.speaker, original.originalMessage)
    if (split && (split.length !== 1 || split[0]!.text !== payload.text)) return
    const represented = representation(latest.map(operation => operation.payload.kind === 'image' ? { text: '', part: operation.payload.part, image: operation.payload.image }
      : operation.payload.kind === 'file' ? { text: '', part: operation.payload.part, file: operation.payload.file }
      : { text: operation.payload.kind === 'speech' ? operation.payload.text : '' }), payload.phase, payload.relay, '', payload.inputSubmission)
    const revision = digest(withReplyMetadata(represented, metadata)), operationId = 'publication-' + digest([original.operationId, 'reply-metadata', revision])
    if (this.inspect(operationId)) return
    const { attempt: _attempt, prepared: _prepared, mapping: _mapping, cardPreparation: _card, cardSequence: _sequence, portrait: _portrait,
      uploads: _uploads, avatarUploads: _avatarUploads, avatarSource: _avatarSource, reason: _reason, receipt: _receipt, ...retained } = original
    const operation: PublicationOperation = { ...retained, operationId, sourceRevision: revision, payload, predecessorOperationId: original.operationId, state: 'pending' }
    const avatar = original.avatarUploads?.at(-1)
    if (original.avatarSource) operation.avatarSource = original.avatarSource
    else if (avatar?.state === 'confirmed') operation.avatarSource = { operationId: original.operationId, attempt: original.avatarUploads!.length, imageKey: avatar.imageKey }
    this.database.prepare('INSERT INTO connector_publication_operation (operation_id,projection_id,source_revision,fragment_ordinal,binding_id,binding_revision,operation_json,state) VALUES (?,?,?,?,?,?,?,?)')
      .run(operationId, projectionId, revision, operation.fragment.ordinal, ...scopeKey(boundary), encode(operation), operation.state)
  }
  /** A lone second resource can join the complete pair until its first side effect.
   * Preserve journal order and operation identity. Both layouts stay dense for older readers. */
  private pendingSecondMedia(unit: ConversationUnit, parts: PublicationPayload[], latest: PublicationOperation[], source: MediaSource, revision: string): PublicationOperation | undefined {
    const [prior] = latest, [record] = unit.records
    if (parts.length !== 2 || latest.length !== 1 || !prior || prior.state !== 'pending' || prior.effect !== 'upsert' ||
        prior.fragment.ordinal !== 0 || prior.fragment.count !== 1 || prior.predecessorOperationId || prior.originalMessage ||
        prior.uploads || prior.prepared || prior.attempt !== undefined || prior.mapping || prior.receipt ||
        unit.records.length !== 1 || !record || !isCompleteConversationRecord(record) || record.original.kind !== 'native') return
    const raw = record.original.item.contentParts
    if (raw.length !== 2 || !parts.every((part, index) => {
      const original = raw[index]!
      return original.kind === 'resource' && original.contentEligibility === 'public' && (part.kind === 'image' || part.kind === 'file') &&
        original.resourceType === part.kind && part.part.selector.kind === 'native-part' && part.part.selector.partIndex === index &&
        same(part.part.record, record.reference) && part.part.recordRevision === record.revision
    }) || !sameMediaSource(prior, source) || !same(prior.payload, parts[1]) ||
      prior.sourceRevision !== digest({ kind: 'sequence', parts: [prior.payload] })) return
    // A slot with history may anchor an old mapping or a shared cancelled image.
    if (this.database.prepare('SELECT 1 FROM connector_publication_operation WHERE projection_id=? AND operation_id<>? LIMIT 1')
      .get(prior.projectionId, prior.operationId)) return
    return { ...prior, fragment: { ordinal: 1, count: 2 }, sourceRevision: revision }
  }
  /** False keeps the original qualification gap open. Existing valid coverage includes unchanged fragments. */
  private queueRepresentation(boundary: PublicationBoundary, projectionId: string, unit: ConversationUnit, plan: MaterializedPlan, fragmentBytes: number, event: ConnectionDelivery['event'] = { id: unit.event.id, revision: unit.event.revision }, references: readonly ConversationItemRef[] = [unit.event.reference!, ...unit.records.map(record => record.reference!)], question?: QuestionPublicationPayload, fragmentText?: PublicationPageOptions['fragmentText'], speaker?: PublicationSpeaker, originalMessage?: PublicationOriginalMessage, metadataEnabled?: true, recovering = false, originalProofs?: PublicationOperation['sourceProofs'], replyAddress?: true): boolean {
    const latest = this.database.prepare('SELECT operation_json,state FROM connector_publication_operation WHERE ordinal IN (SELECT MAX(ordinal) FROM connector_publication_operation WHERE projection_id=? GROUP BY fragment_ordinal) ORDER BY fragment_ordinal').all(projectionId).map(row => this.read(row, 'projection')!)
    // An unresolved part never withdraws a prior complete platform representation.
    if (!plan.failure && !plan.text && !plan.resourceParts?.some(part => part.image || part.file) && !plan.complete) return false
    const payload = plan.failure ?? representation(plan.resourceParts ?? [{ text: plan.text }], plan.phase, plan.relay, '\n\n', plan.inputSubmission)
    if (!question && !originalMessage && !plan.failure && (metadataEnabled || this.replyProjection(boundary, projectionId))) {
      const metadata = this.projectReplyMetadata(boundary, projectionId, unit, plan, latest.length > 0, recovering)
      withReplyMetadata(payload, metadata)
    }
    const represented = question && plan.text && (plan.complete || plan.gaps.every(gap => gap.reason === 'resource-unavailable'))
      ? questionRepresentation(payload, { ...question, ...(plan.phase ? { phase: plan.phase } : {}) }) : payload
    if (plan.failure) {
      this.saveDecision(boundary, 'failure-' + digest(projectionId), 'current', { kind: 'failure-representation', projectionId, payload: plan.failure, records: references, event })
      for (const record of unit.records) if (isCompleteConversationRecord(record) && record.original.item.turnOutcome?.status === 'failed')
        this.saveDecision(boundary, 'failure-record-' + digest(record.reference), 'current', { kind: 'failure-record', projectionId })
    }
    const originalReply = plan.complete && plan.phase === 'final' && !question && !originalMessage && !plan.failure && !recovering
      ? originalFinalReply(this, boundary, unit) : undefined
    const replyQueryIngressId = originalReply?.ingressId
    const groupReply = replyQueryIngressId && originalReply?.conversationKind === 'group' ? this.groupReply(boundary, replyQueryIngressId) : null
    let selected = groupReply?.deliveryOperationId
    const finalAddress = replyAddress && originalReply ? { replyToMessageId: originalReply.externalMessageId,
      ...(groupReply && !groupReply.missed && !selected ? { mentionUserId: groupReply.mentionUserId } : {}) } : undefined
    const revision = digest(represented), parts = representationFragments(represented, fragmentBytes, fragmentText ? payload => fragmentText(payload, speaker, originalMessage, finalAddress) : undefined)
    const withoutMetadata = (payload: PublicationPayload) => payload.kind === 'speech' ? (({ replyMetadata: _metadata, ...body }) => body)(payload) : payload
    // Only a metadata-only change to a still-owned frozen request waits for its
    // receipt. Ordinary pending work and cancelled body recovery keep their original path.
    const metadataOnly = latest.length === parts.length && latest.every((operation, index) => operation.effect === 'upsert' &&
      same(withoutMetadata(operation.payload), withoutMetadata(parts[index]!))) && latest.some((operation, index) => !same(operation.payload, parts[index]))
    const frozenOriginal = latest.every(operation => !['cancelled', 'superseded'].includes(operation.state)) && latest.some(operation =>
      ['unknown', 'dispatching'].includes(operation.state) || operation.state === 'pending' && (operation.prepared !== undefined || operation.attempt !== undefined))
    if (metadataOnly && frozenOriginal) return true
    if (parts.length && latest.length && latest.every(o => o.sourceRevision === revision && o.state !== 'cancelled' && o.state !== 'superseded')) return true
    // A form status update has its own original receipt; unchanged media must not be sent again.
    if (question && payload.kind === 'sequence' && parts.length === latest.length && latest.every((operation, index) => operation.effect === 'upsert' && !['cancelled', 'superseded'].includes(operation.state) && same(operation.payload, parts[index]))) return true
    const sourceProofs = admissionProofs(unit, originalProofs)
    const target = { connectionId: boundary.connectionId, application: boundary.application, externalConversationId: boundary.externalConversationId }
    const mediaSource: MediaSource = { bindingId: boundary.bindingId, bindingRevision: boundary.revision, publicationScope: boundary.scope.publication,
      reference: unit.event.reference!, target, sourceRecords: [...references], sourceProofs, ...(event ? { event } : {}),
      ...(replyQueryIngressId ? { replyQueryIngressId } : {}) }
    const second = this.pendingSecondMedia(unit, parts, latest, mediaSource, revision)
    const previous = new Map((second ? [second] : latest).map(o => [o.fragment.ordinal, o])), count = Math.max(parts.length, ...latest.map(o => o.fragment.ordinal + 1))
    // Stage this version so a still-unqualified recovery does not persist another
    // operation, cancel its neighbours or report a new wake to the reader.
    const updates: PublicationOperation[] = [], inserts: PublicationOperation[] = []
    let unchangedMedia = 0
    if (parts.every(part => part.kind === 'image' || part.kind === 'file')) {
      for (const part of parts) {
        const original = previous.get(unchangedMedia)
        if (!original || original.effect !== 'upsert' || ['cancelled', 'superseded'].includes(original.state) ||
          !sameMediaSource(original, mediaSource) || !same(original.payload, part)) break
        unchangedMedia++
      }
    }
    for (let ordinal = 0; ordinal < count; ordinal++) {
      const prior = previous.get(ordinal), body = parts[ordinal]
      if (prior?.state === 'pending' && prior.fragment.count < parts.length && ordinal < unchangedMedia && prior.fragment.count <= unchangedMedia) continue
      let retainedUploads: PublicationOperation['uploads']
      // The same cancelled resource can be identified by its verified descriptor.
      // Do not read, reconstruct or dispatch the cancelled payload to compare it.
      const comparison = prior?.state === 'cancelled' && prior.payload.kind === 'image' &&
        prior.payload.image.dataBase64 === '' && body?.kind === 'image'
        ? { ...body, image: { ...body.image, dataBase64: '' } } : body
      if (body && comparison && prior?.effect === 'upsert' && (same(prior.payload, comparison) || sameMediaEffect(prior.payload, comparison))) {
        const retired = prior.state === 'cancelled' || prior.state === 'superseded'
        const last = prior.uploads?.at(-1)
        if (prior.attempt !== undefined || last?.state === 'dispatching' || last?.state === 'unknown') continue
        // A new reply snapshot can change the whole digest while the original part and its
        // unresolved qualification are unchanged. A legacy contributor cannot qualify at
        // dispatch. Keep the same recovery anchor until its original evidence is available.
        if (prior.state === 'cancelled' && prior.reason === 'version-unavailable' && !last && !prior.prepared &&
          prior.sourceRevision !== revision && (body.kind === 'image' || body.kind === 'file') &&
          same(prior.event, event) && same(prior.target, target) && plan.rows?.some(row => row.value.kind === 'legacy-representation')) {
          const retainedGap = this.database.prepare(`SELECT 1 FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified'
            AND ${recoverableGapPredicate} AND json_extract(decision_json,'$.gap.reason')='version-unavailable'
            AND json_extract(decision_json,'$.gap.part')=? AND json_extract(decision_json,'$.gap.event')=?
            AND json_extract(decision_json,'$.gap.anchor.record')=? AND json_extract(decision_json,'$.gap.anchor.revision')=? LIMIT 1`)
            .get(...scopeKey(boundary), encode(body.part), encode(event), encode(body.part.record), body.part.recordRevision)
          if (retainedGap) return false
        }
        if (!retired && (prior.state === 'pending' && prior.sourceRevision === revision ||
          ['confirmed', 'unknown', 'dispatching'].includes(prior.state) || last?.state === 'confirmed')) continue
        if (retired && last?.state === 'confirmed' && prior.bindingId === boundary.bindingId && prior.bindingRevision === boundary.revision &&
          prior.publicationScope === boundary.scope.publication && same(prior.target, target) && same(prior.reference, unit.event.reference) &&
          (body.kind === 'image' && 'imageKey' in last || body.kind === 'file' && 'fileKey' in last)) retainedUploads = prior.uploads
      }
      if (!body && prior?.effect === 'withdraw' && prior.state !== 'cancelled') continue
      // Keep an already queued withdrawal as the barrier for a replacement.
      const direct = prior?.predecessorOperationId ? this.inspect(prior.predecessorOperationId) : null
      let predecessor = prior?.effect === 'withdraw' && !['cancelled', 'superseded'].includes(prior.state) ? prior
        : prior && ['pending', 'not-applied', 'cancelled', 'superseded'].includes(prior.state) && direct?.effect === 'withdraw' && !['cancelled', 'superseded'].includes(direct.state) ? direct : this.appliedPredecessor(prior)
      if ((prior?.state === 'pending' || prior?.state === 'not-applied') && prior.operationId !== predecessor?.operationId) {
        const upload = prior.uploads?.at(-1)
        if (!body && prior.effect === 'upsert' && prior.attempt === undefined && !prior.prepared && upload?.state === 'dispatching') {
          updates.push({ ...prior, state: 'not-applied', reason: 'effect-unconfirmed', uploads: [...prior.uploads!.slice(0, -1), { state: 'unknown' }] })
        } else if (body || prior.state !== 'not-applied' || upload?.state !== 'unknown') {
          updates.push({ ...prior, state: body ? 'superseded' : 'cancelled', ...(!body ? { reason: 'original-speech-withdrawn' as const } : {}) })
        }
      }
      if (!body && (!predecessor || predecessor.effect === 'withdraw')) continue
      let identity = prior?.operationId ?? null
      const queue = (effect: 'upsert' | 'withdraw', payload: PublicationPayload, parent: PublicationOperation | null): PublicationOperation => {
        const operationId = 'publication-' + digest([projectionId, ordinal, identity, revision, effect])
        const readingOriginal = unit.records.find(record => record.id === unit.event.anchorId)?.original
        const original = readingOriginal?.kind === 'deferred' ? readingOriginal.item : readingOriginal
        const sourceTime = original?.kind === 'native' ? original.item.startedAt : original?.item.createdAt
        const presentationTime = originalMessage?.createdAt ?? (sourceTime !== undefined && Number.isFinite(sourceTime) && Math.abs(sourceTime) <= 8.64e15
          ? sourceTime : prior?.presentationTime ?? Date.now())
        const address = effect === 'upsert' && payload.kind === 'speech' ? parent ? parent.address
          : publicationFragmentAddress(finalAddress, !selected) : undefined
        const operation: PublicationOperation = { operationId, projectionId, sourceRevision: revision, presentationTime, ...(event ? { event } : {}), sourceRecords: [...references],
          sourceProofs, ...(effect === 'upsert' && replyQueryIngressId ? { replyQueryIngressId } : {}), ...(address ? { address } : {}),
          ...(speaker && (payload.kind === 'speech' || payload.kind === 'question') ? { speaker } : {}),
          ...(originalMessage ? { originalMessage: { messageId: originalMessage.messageId, senderSessionId: originalMessage.senderSessionId, ...(originalMessage.notificationId ? { notificationId: originalMessage.notificationId } : {}) } } : {}),
          bindingId: boundary.bindingId, bindingRevision: boundary.revision, publicationScope: boundary.scope.publication,
          reference: unit.event.reference!, target, ...(effect === 'upsert' && retainedUploads ? { uploads: retainedUploads } : {}),
          payload, ...(plan.relay ? { relay: plan.relay } : {}), effect, fragment: { ordinal, count: parts.length }, state: 'pending', ...(parent ? { predecessorOperationId: parent.operationId } : {}) }
        inserts.push(operation)
        if (!parent && address?.mentionUserId && groupReply) selected = operationId
        return operation
      }
      // File messages cannot be edited; retire the original mapping before creating another type or file version.
      if (body && predecessor?.effect === 'upsert' && (body.kind === 'file' || predecessor.payload.kind === 'file')) {
        predecessor = queue('withdraw', { kind: 'speech', text: '' }, predecessor)
        identity = predecessor.operationId
      }
      queue(body ? 'upsert' : 'withdraw', body ?? { kind: 'speech', text: '' }, predecessor)
    }
    const candidate = inserts.find(operation => operation.effect === 'upsert')
    if (candidate && !originalMessage && !plan.failure && latest.some(operation =>
        operation.state === 'cancelled' && operation.sourceRevision === revision)) {
      const rows = plan.rows ?? this.representationRows(boundary, projectionId, references)
      // A legacy contribution is never published as a newly witnessed part.
      // Other old parts retain their original read/qualification path in the Host.
      for (const changed of [...updates, ...inserts]) previous.set(changed.fragment.ordinal, changed)
      const projected = [...previous.values()].filter(operation => this.currentUpsert(operation)).sort((a, b) => a.fragment.ordinal - b.fragment.ordinal)
      if (rows.some(row => row.value.kind === 'legacy-representation') ||
          !this.matchesRepresentation(boundary, candidate, rows, projected)) return false
    }
    if (second) this.database.prepare('UPDATE connector_publication_operation SET source_revision=?,fragment_ordinal=?,operation_json=? WHERE operation_id=?')
      .run(second.sourceRevision, second.fragment.ordinal, encode(second), second.operationId)
    for (const update of updates) this.write(update)
    for (const operation of inserts) this.database.prepare('INSERT INTO connector_publication_operation (operation_id,projection_id,source_revision,fragment_ordinal,binding_id,binding_revision,operation_json,state) VALUES (?,?,?,?,?,?,?,?)')
      .run(operation.operationId, projectionId, revision, operation.fragment.ordinal, ...scopeKey(boundary), encode(operation), 'pending')
    if (groupReply && !groupReply.deliveryOperationId && !groupReply.missed) this.saveDecision(boundary, 'group-reply-' + digest(groupReply.ingressId), 'current',
      selected ? { ...groupReply, deliveryOperationId: selected } : { ...groupReply, missed: true })
    return true
  }
  /** Journal originals reuse this Outbox; a repeated notification cannot acquire a second representation. */
  private projectOriginalMessages(boundary: PublicationBoundary, unit: ConversationUnit, values: readonly PublicationA2A[], frontier: ConversationCheckpoint, fragmentBytes: number, fragmentText?: PublicationPageOptions['fragmentText'], sourceEvent: ConnectionDelivery['event'] | null = { id: unit.event.id, revision: unit.event.revision }): void {
    if (boundary.scope.publication !== 'future-shared-conversation') return
    for (const value of values) {
      const gapId = 'a2a-gap-' + digest([...scopeKey(boundary), conversationRecordId(value.record), value.revision, value.notificationId ?? value.key])
      if (value.unavailable) {
        const gap: ConnectionDeliveryGap = { gapId, reason: value.startUnconfirmed ? 'start-cut-unconfirmed' : 'resource-unavailable', code: 'PUBLICATION_A2A_ORIGINAL_UNAVAILABLE',
          event: { id: unit.event.id, revision: unit.event.revision }, record: value.record, ...(value.part ? { part: value.part } : {}),
          anchor: { record: value.record, revision: value.revision, frontier } }
        this.saveDecision(boundary, gapId, value.revision, { kind: 'gap', gap, state: 'unresolved' })
      } else this.database.prepare("UPDATE connector_publication_decision SET decision_json=json_set(decision_json,'$.state','resolved') WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=?").run(...scopeKey(boundary), gapId)
      // A native direct input's public body is the journal original, not its raw envelope.
      // Resolve only the exact text-wire gap; unrelated resources and purposes keep their own gaps.
      const record = unit.records.find(record => same(record.reference, value.record) && record.revision === value.revision)
      if (sourceEvent && value.originalAgentInput && record?.original.kind === 'native' && record.original.item.kind === 'user-message') {
        for (const [partIndex, part] of record.original.item.contentParts.entries()) if (part.kind === 'text' && part.contentRole !== 'tool' && part.contentRole !== 'reasoning') {
          const exact = { record: value.record, recordRevision: value.revision, selector: { kind: 'native-part', partIndex } }
          const gapId = 'gap-' + digest([...scopeKey(boundary), sourceEvent, exact, 'public-content-unconfirmed'])
          this.database.prepare("UPDATE connector_publication_decision SET decision_json=json_set(decision_json,'$.state','resolved') WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision=? AND json_extract(decision_json,'$.kind')='gap' AND json_extract(decision_json,'$.state')='unresolved'").run(...scopeKey(boundary), gapId, value.revision)
        }
      }
      for (const message of value.messages) {
        const projectionId = 'a2a-original-' + digest([...scopeKey(boundary), boundary.executionHostId, boundary.agentSessionId, message.messageId])
        if (this.projectionHead(projectionId)) continue
        const plan: MaterializedPlan = { text: message.body, pieces: [], gaps: [], origins: [], excluded: [], complete: true }
        this.queueRepresentation(boundary, projectionId, unit, plan, fragmentBytes, undefined, [value.record], undefined, fragmentText, message.speaker, message)
      }
    }
  }
  recoverOriginalMessages(boundary: PublicationBoundary, gap: ConnectionDeliveryGap, unit: ConversationUnit, values: readonly PublicationA2A[], authorized: () => boolean, fragmentBytes: number, fragmentText?: PublicationPageOptions['fragmentText']): void {
    if (!gap.anchor || gap.code !== 'PUBLICATION_A2A_ORIGINAL_UNAVAILABLE') return
    this.transaction(() => {
      if (!authorized()) return
      const row = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision=? AND json_extract(decision_json,'$.state')='unresolved'").get(...scopeKey(boundary), gap.gapId, gap.anchor!.revision)
      if (!row) return
      const current = JSON.parse(String(row.decision_json)).gap as ConnectionDeliveryGap
      if (current.anchor) this.projectOriginalMessages(boundary, unit, values.filter(value => same(value.record, current.anchor!.record) && value.revision === current.anchor!.revision), current.anchor.frontier, fragmentBytes, fragmentText, current.event ?? null)
    })
  }
  recoverableGaps(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, after = 0): Array<{ ordinal: number; gap: ConnectionDeliveryGap }> {
    // Qualification can retain a diagnostic gap without a readable original. Such
    // gaps remain in coverage, but must not occupy every slot before later media.
    return this.database.prepare(`SELECT rowid,decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND rowid>? AND ${recoverableGapPredicate} ORDER BY rowid LIMIT 4`)
      .all(...scopeKey(boundary), after).map(row => ({ ordinal: Number(row.rowid), gap: JSON.parse(String(row.decision_json)).gap }))
  }
  /** Recovery admits only the missing exact part, with no read-cut movement or replay of represented bytes. */
  recoverPart(boundary: PublicationBoundary, gap: ConnectionDeliveryGap, original: ConversationUnit, resolvedText: ReadonlyMap<string, ResolvedPublicationPart>, authorized: () => boolean, fragmentBytes: number, fragmentText?: PublicationPageOptions['fragmentText'], speaker?: PublicationSpeaker, metadataEnabled?: true, questions?: PublicationPageOptions['questions']): boolean {
    if (!gap.anchor || !gap.part || !gap.event) return false
    const event = gap.event
    const unit = parseConversationUnit(original, { hostId: gap.anchor.frontier.sourceHostId, agentSessionId: boundary.agentSessionId }, gap.anchor.frontier.frontier.scope)
    if (!unit.records.some(r => r.id === conversationRecordId(gap.part!.record) && r.revision === gap.part!.recordRevision)) return false
    const plan = publicationContent(unit, boundary, gap.anchor.frontier, { resolved: resolvedText, origin: id => this.origin(boundary, unit, id), quietGroupResponse: text => this.quietGroupResponse?.(boundary.bindingId, text), ...(speaker ? { attributed: true } : {}) })
    return this.transaction(() => {
      if (!authorized()) throw new AgentMuxError('Original audience no longer authorizes this content.', 'PUBLICATION_NOT_AUTHORIZED')
      const row = this.database.prepare("SELECT rowid,decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND json_extract(decision_json,'$.state')='unresolved'").get(...scopeKey(boundary), gap.gapId)
      if (!row || !same(JSON.parse(String(row.decision_json)).gap, gap)) return false
      const represented = this.eventMapping(boundary, event.id)
      // The original event already has a retained projection even when all its
      // parts were gaps. Recovery updates that intent, never creates a second
      // event/message or substitutes a newer original record.
      if (!represented) return false
      const { projectionId, records, sourceProofs } = represented
      const before = this.projectionHead(projectionId)?.operationId
      const question = plan.pieces.map(piece => questions?.get(conversationRecordId(piece.part.record))).find(value => value !== undefined)
      if (!this.queueRepresentation(boundary, projectionId, unit, this.materialize(boundary, projectionId, unit, plan, [], undefined, records), fragmentBytes, event, records, question, fragmentText, speaker, undefined, metadataEnabled, typeof JSON.parse(String(row.decision_json)).nativeRecoveryId === 'string', sourceProofs)) return false
      this.saveOrigins(boundary, plan.origins)
      let recovered = false
      for (const piece of plan.pieces) {
        if (plan.gaps.some(missing => missing.part && publicationPartKey(missing.part) === publicationPartKey(piece.part))) continue
        const id = 'gap-' + digest([...scopeKey(boundary), event, piece.part, 'resource-unavailable'])
        // One Host read covers one exact original. Resolve its resource and
        // qualification gaps together, otherwise the latter blocks retainedResource
        // and every new source page reopens the former ahead of it.
        const closed = this.database.prepare(`UPDATE connector_publication_decision SET decision_json=json_set(decision_json,'$.state','resolved')
          WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND json_extract(decision_json,'$.kind')='gap'
            AND json_extract(decision_json,'$.state')='unresolved' AND json_extract(decision_json,'$.gap.part')=?
            AND (record_id=? OR (json_extract(decision_json,'$.gap.reason')='version-unavailable'
              AND json_type(decision_json,'$.gap.anchor')='object' AND json_extract(decision_json,'$.gap.event')=?))`)
          .run(...scopeKey(boundary), encode(piece.part), id, encode(event))
        recovered ||= closed.changes > 0
      }
      if (!plan.gaps.some(missing => missing.part && publicationPartKey(missing.part) === publicationPartKey(gap.part!))) {
        const closed = this.database.prepare("UPDATE connector_publication_decision SET decision_json=json_set(decision_json,'$.state','resolved') WHERE rowid=? AND json_extract(decision_json,'$.state')='unresolved'").run(Number(row.rowid))
        recovered ||= closed.changes > 0
      }
      return recovered || before !== this.projectionHead(projectionId)?.operationId
    })
  }
  versionUnavailable(boundary: PublicationBoundary, gap: ConnectionDeliveryGap, code: string): void {
    const row = this.database.prepare("SELECT rowid,decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND json_extract(decision_json,'$.state')='unresolved'").get(...scopeKey(boundary), gap.gapId)
    if (row) this.database.prepare('UPDATE connector_publication_decision SET decision_json=? WHERE rowid=?').run(encode({ ...JSON.parse(String(row.decision_json)), gap: { ...gap, reason: 'version-unavailable', code } }), Number(row.rowid))
  }
  /** Original request projection uses this same outbox, not a fabricated history record or source cut. */
  commitInteraction(boundary: PublicationBoundary, projectionId: string, reference: ConnectionDelivery['reference'], payload: PermissionPublicationPayload | QuestionPublicationPayload): void {
    this.transaction(() => {
      const revision = digest(payload), prior = this.latestProjection(projectionId)
      if (prior?.sourceRevision === revision && prior.state !== 'cancelled') return
      const predecessor = this.appliedPredecessor(prior ?? undefined)
      if (prior?.state === 'pending' || prior?.state === 'not-applied') this.write({ ...prior, state: 'superseded' })
      const operationId = 'publication-' + digest([projectionId, prior?.operationId ?? null, revision])
      const operation: PublicationOperation = { operationId, projectionId, sourceRevision: revision, presentationTime: prior?.presentationTime ?? Date.now(),
        bindingId: boundary.bindingId, bindingRevision: boundary.revision, publicationScope: boundary.scope.publication,
        reference, target: { connectionId: boundary.connectionId, application: boundary.application, externalConversationId: boundary.externalConversationId },
        payload, effect: 'upsert', fragment: { ordinal: 0, count: 1 }, state: 'pending', ...(predecessor ? { predecessorOperationId: predecessor.operationId } : {}) }
      this.database.prepare('INSERT INTO connector_publication_operation (operation_id,projection_id,source_revision,fragment_ordinal,binding_id,binding_revision,operation_json,state) VALUES (?,?,?,?,?,?,?,?)')
        .run(operationId, projectionId, revision, 0, boundary.bindingId, boundary.revision, encode(operation), 'pending')
    })
  }
  updateQuestion(operation: PublicationOperation, payload: QuestionPublicationPayload): void {
    if (operation.payload.kind !== 'question' || same(operation.payload, payload)) return
    this.transaction(() => {
      const latest = this.latestProjection(operation.projectionId)
      if (!latest || latest.operationId !== operation.operationId) return
      if (latest.state === 'pending' || latest.state === 'not-applied') this.write({ ...latest, state: 'superseded' })
      const revision = digest(payload), operationId = 'publication-' + digest([latest.operationId, revision])
      const predecessor = this.appliedPredecessor(latest)
      const next: PublicationOperation = { ...latest, operationId, sourceRevision: revision, payload, state: 'pending',
        ...(predecessor ? { predecessorOperationId: predecessor.operationId } : {}) }
      delete next.attempt; delete next.prepared; delete next.mapping; delete next.cardPreparation; delete next.cardSequence; delete next.portrait
      this.database.prepare('INSERT INTO connector_publication_operation (operation_id,projection_id,source_revision,fragment_ordinal,binding_id,binding_revision,operation_json,state) VALUES (?,?,?,?,?,?,?,?)')
        .run(operationId, next.projectionId, revision, next.fragment.ordinal, next.bindingId, next.bindingRevision, encode(next), next.state)
    })
  }
  private projectionHead(projectionId: string): Pick<PublicationOperation, 'operationId' | 'event' | 'reference'> | null {
    return this.read(this.latestRow(projectionId), 'projection')
  }
  latestProjection(projectionId: string): PublicationOperation | null {
    return this.read(this.latestRow(projectionId))
  }
  private latestRow(projectionId: string) {
    return this.database.prepare('SELECT operation_json,state FROM connector_publication_operation WHERE projection_id=? ORDER BY ordinal DESC LIMIT 1').get(projectionId)
  }
  confirmedMapping(projectionId: string): PublicationMapping | undefined {
    return this.read(this.database.prepare("SELECT operation_json,state FROM connector_publication_operation WHERE projection_id=? AND state='confirmed' ORDER BY ordinal DESC LIMIT 1").get(projectionId))?.mapping
  }
  private appliedPredecessor(value: PublicationOperation | undefined): PublicationOperation | null {
    let original = value ?? null
    while (original && ['pending', 'cancelled', 'superseded', 'not-applied'].includes(original.state))
      original = original.predecessorOperationId ? this.inspect(original.predecessorOperationId) : null
    return original
  }
  next(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, projectionId?: string, after?: string): PublicationOperation | null {
    return this.read(this.candidate(boundary, projectionId, after))
  }
  /** One exact eligible head per projection. Both preparation and atomic claim use this selection. */
  private candidate(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, projectionId?: string, after?: string) {
    const cursor = after === undefined ? undefined : this.database.prepare('SELECT ordinal FROM connector_publication_operation WHERE binding_id=? AND binding_revision=? AND operation_id=?').get(...scopeKey(boundary), after)
    return this.database.prepare(`SELECT original.operation_json, original.state FROM connector_publication_operation original
      WHERE original.binding_id=? AND original.binding_revision=?
        AND original.ordinal>?
        AND original.state IN ('pending','dispatching','unknown','not-applied') AND original.state='pending'
        AND ${projectionId === undefined ? "json_extract(original.operation_json,'$.reference.source.kind') IN ('native','captured','ingress')" : 'original.projection_id=?'}
        AND NOT EXISTS (SELECT 1 FROM connector_publication_operation earlier
          WHERE earlier.binding_id=original.binding_id AND earlier.binding_revision=original.binding_revision AND earlier.projection_id=original.projection_id
            AND earlier.state IN ('pending','dispatching','unknown','not-applied') AND earlier.ordinal<original.ordinal
            AND NOT (earlier.state='not-applied' AND json_extract(earlier.operation_json,'$.payload.kind') IN ('image','file')))
        AND (json_extract(original.operation_json,'$.predecessorOperationId') IS NULL OR EXISTS (
          SELECT 1 FROM connector_publication_operation predecessor WHERE predecessor.operation_id=json_extract(original.operation_json,'$.predecessorOperationId')
            AND predecessor.binding_id=original.binding_id AND predecessor.binding_revision=original.binding_revision AND predecessor.projection_id=original.projection_id
            AND predecessor.state='confirmed' AND json_type(predecessor.operation_json,'$.mapping')='object'))
        AND ${rateLimitAvailable('original')}
      ORDER BY original.ordinal LIMIT 1`).get(...scopeKey(boundary), Number(cursor?.ordinal ?? 0), ...(projectionId === undefined ? [] : [projectionId]), Date.now())
  }
  /** Read-only recovery advances through this audience's retained open rows, never another queue or history. */
  nextUnconfirmed(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, after?: string, projectionId?: string): PublicationOperation | null {
    const cursor = after === undefined ? undefined : this.database.prepare('SELECT ordinal FROM connector_publication_operation WHERE binding_id=? AND binding_revision=? AND operation_id=?').get(...scopeKey(boundary), after)
    if (projectionId === undefined) {
      const parameters = [...scopeKey(boundary), Number(cursor?.ordinal ?? 0)]
      // Each state has an ordered range in the existing open-state index. Taking
      // its first eligible ordinal avoids scanning completed history to merge them.
      return this.read(this.database.prepare(`SELECT operation_json,state FROM connector_publication_operation WHERE ordinal IN (
        SELECT MIN(ordinal) FROM connector_publication_operation
          WHERE binding_id=? AND binding_revision=? AND state IN ('pending','dispatching','unknown','not-applied')
            AND state='dispatching' AND ordinal>? AND json_extract(operation_json,'$.reference.source.kind')!='binding-operation'
        UNION ALL
        SELECT MIN(ordinal) FROM connector_publication_operation
          WHERE binding_id=? AND binding_revision=? AND state IN ('pending','dispatching','unknown','not-applied')
            AND state='unknown' AND ordinal>? AND json_extract(operation_json,'$.reference.source.kind')!='binding-operation'
      ) ORDER BY ordinal LIMIT 1`).get(...parameters, ...parameters))
    }
    return this.read(this.database.prepare(`SELECT operation_json,state FROM connector_publication_operation
      WHERE binding_id=? AND binding_revision=? AND state IN ('pending','dispatching','unknown','not-applied')
        AND state IN ('dispatching','unknown') AND ordinal>? AND projection_id=?
      ORDER BY ordinal LIMIT 1`).get(...scopeKey(boundary), Number(cursor?.ordinal ?? 0), projectionId))
  }
  /** Aggregate effect facts cannot be overwritten by a newer successful independent message. */
  unresolvedState(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, projectionId?: string): 'unknown' | 'not-applied' | null {
    const suffix = projectionId === undefined ? '' : ' AND projection_id=?', parameters = [...scopeKey(boundary), ...(projectionId === undefined ? [] : [projectionId])]
    if (this.database.prepare("SELECT 1 FROM connector_publication_operation WHERE binding_id=? AND binding_revision=? AND state IN ('pending','dispatching','unknown','not-applied') AND state IN ('dispatching','unknown')" + suffix + ' LIMIT 1').get(...parameters)) return 'unknown'
    return this.database.prepare("SELECT 1 FROM connector_publication_operation WHERE binding_id=? AND binding_revision=? AND state IN ('pending','dispatching','unknown','not-applied') AND state='not-applied'" + suffix + ' LIMIT 1').get(...parameters) ? 'not-applied' : null
  }
  /** Only the original pending projection supplies records missing accepted purpose. No history scan. */
  pendingRecords(operation: PublicationOperation): ConversationItemRef[] {
    if (!['speech', 'image', 'file', 'question'].includes(operation.payload.kind) || operation.effect !== 'upsert') return []
    const rows = this.representationRows({ bindingId: operation.bindingId, revision: operation.bindingRevision }, operation.projectionId)
    const records = rows.flatMap(row => {
      const reference = row.value.kind === 'representation' ? row.value.part.record : row.value.record
      return row.value.kind !== 'representation' || row.value.purpose !== 'conversation' || reference.source.kind === 'native' && row.value.contentEligibility !== 'public' ? [reference] : []
    })
    if (!rows.length) records.push(...(operation.sourceRecords ?? [operation.reference]).filter((reference): reference is ConversationItemRef => reference.source.kind === 'native' || reference.source.kind === 'captured'))
    return [...new Map(records.map(record => [conversationRecordId(record), record])).values()]
  }
  /** The same whole-version test applies before restoring a cancelled body and before dispatch. */
  private matchesRepresentation(boundary: PublicationBoundary, operation: PublicationOperation, rows: RepresentationRow[], latest: PublicationOperation[]): boolean {
    const content = operation.payload as ContentPayload
    const latestSpeech = latest.find(value => value.payload.kind === 'speech')?.payload
    const payload = representation(rows.map(row => row.value), content.phase, content.relay, '\n\n', latestSpeech?.kind === 'speech' ? latestSpeech.inputSubmission : undefined)
    const assemble = (operations: PublicationOperation[], currentMedia = false) => {
      // Media has no input observation. Each whole version uses its own speech
      // metadata, including absence, even when an unchanged image spans versions.
      const speeches = operations.flatMap(value => value.payload.kind === 'speech' ? [value.payload] : [])
      const inputSubmission = speeches[0]?.inputSubmission
      if (speeches.some(value => !same(value.inputSubmission, inputSubmission))) return
      const metadata = speeches.at(-1)?.replyMetadata
      if (speeches.slice(0, -1).some(value => value.replyMetadata !== undefined)) return
      if (metadata) {
        const row = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? LIMIT 1")
          .get(...scopeKey(boundary), 'reply-snapshot-' + digest([operation.projectionId, metadata]))
        if (!row) return
        const snapshot = JSON.parse(String(row.decision_json)) as { metadata: ReplyPublicationMetadata }
        if (!same(snapshot.metadata, metadata)) return
      }
      const questions = operations.filter(value => value.payload.kind === 'question')
      if (questions.length > 1 || questions.length && operations.at(-1) !== questions[0]) return
      // Original part qualification is separate. Compare the current observation
      // with identical retained media without rewriting that image's original effect.
      const currentPart = (media: ImagePublicationPayload | FilePublicationPayload) => currentMedia && payload.kind === 'sequence'
        ? payload.parts.find((part): part is ImagePublicationPayload | FilePublicationPayload => sameMediaEffect(part, media))?.part ?? media.part : media.part
      const body = representation(operations.filter(value => value.payload.kind !== 'question').map(value => value.payload.kind === 'image' ? { text: '', part: currentPart(value.payload), image: value.payload.image }
        : value.payload.kind === 'file' ? { text: '', part: currentPart(value.payload), file: value.payload.file }
        : { text: value.payload.kind === 'speech' ? value.payload.text : '' }), content.phase, content.relay, '', inputSubmission)
      withReplyMetadata(body, metadata)
      return { body, whole: questions.length ? questionRepresentation(body, questions[0]!.payload as QuestionPublicationPayload) : body }
    }
    const retained = assemble(latest, true)
    if (retained) withReplyMetadata(payload, latest.flatMap(value => value.payload.kind === 'speech' && value.payload.replyMetadata ? [value.payload.replyMetadata] : []).at(-1))
    const current = latest.some(value => value.operationId === operation.operationId && same(value.payload, operation.payload))
    const question = current && operation.payload.kind === 'question' && operation.payload.text === questionText(payload) &&
      digest(operation.payload) === operation.sourceRevision
    const matches = current && retained && same(payload, retained.body) &&
      latest.every(value => ['speech', 'image', 'file', 'question'].includes(value.payload.kind))
    // A neighbor may change while a started original fragment remains exact. Verify both
    // the current accepted representation and its original immutable frozen cohort.
    if (matches) {
      if (latest.length === operation.fragment.count && digest(retained.whole) === operation.sourceRevision) return true
      if (operation.fragment.count < latest.length && operation.fragment.ordinal < operation.fragment.count &&
        latest.every(value => value.payload.kind === 'image' || value.payload.kind === 'file')) {
        const prefix = latest.slice(0, operation.fragment.count)
        if (prefix.every((value, index) => value.fragment.ordinal === index && sameMediaSource(value, operation)) &&
          digest({ kind: 'sequence', parts: prefix.map(value => value.payload) }) === operation.sourceRevision) return true
      }
    }
    if (matches || question) {
      const frozen = this.frozenUpserts(operation)
      if (question && frozen.length === 1 && same(frozen[0]!.payload, operation.payload)) return true
      const prior = matches && frozen.length === operation.fragment.count && assemble(frozen)
      if (prior && digest(prior.whole) === operation.sourceRevision) return true
    }
    return false
  }
  qualifyPending(boundary: PublicationBoundary, operation: PublicationOperation,
    originals: ReadonlyMap<string, { unit: ConversationUnit; frontier: ConversationCheckpoint; resolved: ReadonlyMap<string, ResolvedPublicationPart> }>, frontier: ConversationCheckpoint): 'qualified' | 'cancelled' | 'unavailable' {
    let shared = false
    const result = this.transaction(() => {
      const current = this.inspect(operation.operationId)
      if (!current || current.state !== 'pending' || !same(current, operation)) return 'unavailable'
      if (operation.payload.kind === 'failure') {
        const row = this.database.prepare("SELECT decision_json FROM connector_publication_decision WHERE binding_id=? AND binding_revision=? AND source_key='unified' AND record_id=? AND source_revision='current' AND json_extract(decision_json,'$.kind')='failure-representation'").get(...scopeKey(boundary), 'failure-' + digest(operation.projectionId))
        // The original transaction qualified this exact public summary. Reopen must not
        // reclassify a later raw record or grant sharing to an unqualified old operation.
        return row && same(JSON.parse(String(row.decision_json)).payload, operation.payload) ? 'qualified' : 'unavailable'
      }
      if (!['speech', 'image', 'file', 'question'].includes(operation.payload.kind)) return 'unavailable'
      const rows = this.representationRows(boundary, operation.projectionId, operation.sourceRecords)
      const failures: Array<{ reason: 'outside-conversation-scope' | 'private-content' | 'public-content-unconfirmed' | 'version-unavailable'; part?: ConversationContentRef; record?: ConversationItemRef; frontier?: ConversationCheckpoint }> = []
      if (!rows.length) failures.push({ reason: 'public-content-unconfirmed' })
      const qualified: Array<{ part: ConversationContentRef; frontier: ConversationCheckpoint }> = []
      for (const row of rows) {
        const retained = row.value
        if (retained.kind === 'legacy-representation') { failures.push({ reason: retained.record.source.kind === 'native' ? 'public-content-unconfirmed' : 'version-unavailable', record: retained.record }); continue }
        // This original accepted decision names one exact part version and frozen representation.
        // It survives paging/restart without requiring a Provider's newer observation capability.
        if (retained.purpose === 'conversation' && (retained.part.record.source.kind !== 'native' || retained.contentEligibility === 'public')) { qualified.push({ part: retained.part, frontier }); continue }
        const original = originals.get(conversationRecordId(retained.part.record))
        if (!original) { failures.push({ reason: 'version-unavailable', part: retained.part, frontier }); continue }
        const record = original.unit.records.find(record => same(record.reference, retained.part.record))
        if (!record) return 'unavailable'
        const part = { ...retained.part, recordRevision: record.revision }
        const eligibility = record.original.kind === 'native' && part.selector.kind === 'native-part'
          ? record.original.item.contentParts[part.selector.partIndex]?.contentEligibility
          : record.original.kind === 'captured' ? record.original.item.contentEligibility : undefined
        if (eligibility === 'private') { failures.push({ reason: 'private-content', part, frontier: original.frontier }); continue }
        const plan = publicationContent(original.unit, boundary, original.frontier, { resolved: original.resolved, origin: () => undefined, selected: part, ...(operation.speaker ? { attributed: true } : {}) })
        if (plan.excluded.some(value => publicationPartKey(value) === publicationPartKey(part))) {
          failures.push({ reason: 'outside-conversation-scope', part, frontier: original.frontier }); continue
        }
        if (plan.gaps.some(gap => gap.reason === 'public-content-unconfirmed')) {
          failures.push({ reason: 'public-content-unconfirmed', part, frontier: original.frontier }); continue
        }
        const piece = plan.pieces.find(piece => publicationPartKey(piece.part) === publicationPartKey(part))
        if (!plan.complete || !piece || piece.text !== retained.text || (!same(piece.image, retained.image) || !same(piece.file, retained.file) || !same(piece.segments, retained.segments))) { failures.push({ reason: 'version-unavailable', part, frontier: original.frontier }); continue }
        this.database.prepare('UPDATE connector_publication_decision SET decision_json=? WHERE rowid=?').run(encode({ ...retained, part, purpose: 'conversation', ...(record.original.kind === 'native' ? { contentEligibility: 'public' } : {}) }), row.ordinal)
        qualified.push({ part, frontier: original.frontier })
      }
      if (!failures.length) {
        if (this.matchesRepresentation(boundary, operation, rows, this.currentUpserts(operation.projectionId))) return 'qualified'
        failures.push({ reason: 'version-unavailable' })
      }
      // An already attempted request retains its prepared bytes and original receipt. It is never requalified into another effect.
      if (current.attempt !== undefined) return 'unavailable'
      const reason = failures.some(f => f.reason === 'outside-conversation-scope') ? 'outside-conversation-scope' : failures.some(f => f.reason === 'private-content') ? 'private-content' : failures[0]!.reason
      for (const row of this.database.prepare("SELECT operation_json,state FROM connector_publication_operation WHERE projection_id=? AND source_revision=? AND state='pending'").all(operation.projectionId, operation.sourceRevision)) {
        const pending = this.read(row)!
        if (pending.attempt === undefined) {
          const stored = storeCancellation(this.database, { ...pending, state: 'cancelled', reason })
          this.write(stored)
          if (stored.cancelledImageV1) shared = true
        }
      }
      // One frozen fragment may mix allowed and denied parts. Remove only the denied intent;
      // represented public parts get exact recoverable gaps, never silent completion.
      for (const failure of failures) if (failure.part) for (const row of rows) if (row.value.kind === 'representation' && publicationPartKey(row.value.part) === publicationPartKey(failure.part))
        this.database.prepare('DELETE FROM connector_publication_decision WHERE rowid=?').run(row.ordinal)
      for (const value of qualified) failures.push({ reason: 'version-unavailable', ...value })
      for (const failure of failures) {
        if (failure.reason === 'private-content' || failure.reason === 'outside-conversation-scope') {
          this.saveDecision(boundary, 'scope-private-' + digest([operation.operationId, failure.part]), 'current', { kind: 'scope', excluded: failure.part ? [failure.part] : [], reason: failure.reason })
          continue
        }
        const gap: ConnectionDeliveryGap = { gapId: 'gap-' + digest([operation.operationId, failure.part, failure.record, failure.reason]), reason: failure.reason,
          ...(operation.event ? { event: operation.event } : {}), ...(failure.part ? { part: failure.part } : failure.record ? { record: failure.record } : (operation.reference.source.kind === 'native' || operation.reference.source.kind === 'captured') ? { record: { hostId: operation.reference.hostId, agentSessionId: operation.reference.agentSessionId, source: operation.reference.source } } : {}),
          ...(failure.part && failure.frontier ? { anchor: { record: failure.part.record, revision: failure.part.recordRevision, frontier: failure.frontier } } : {}),
          code: 'PUBLICATION_PENDING_CONTENT_UNCONFIRMED' }
        this.saveDecision(boundary, gap.gapId, failure.part?.recordRevision ?? operation.sourceRevision, { kind: 'gap', gap, state: 'unresolved' })
      }
      return 'cancelled'
    })
    if (shared) try { this.onSharedImage?.() } catch { /* The cancellation is already durable. */ }
    return result
  }
  claimResourceUpload(operationId: string, authorized: () => boolean, purpose: 'content' | 'avatar' = 'content', inFlight?: (operationId: string, attempt: number) => boolean): PublicationOperation | null {
    return this.transaction(() => {
      const original = this.inspect(operationId)
      if (purpose === 'avatar') {
        if (!authorized() || !original || original.effect !== 'upsert' || !original.speaker?.avatar || original.avatarSource || original.avatarUploads?.length ||
          !(original.state === 'pending' && !original.prepared && original.attempt === undefined || this.pendingPortrait(original))) return null
        // A prepared human profile's revision is the Core-validated original image hash.
        const imageHash = original.speaker.avatar.image?.sha256 ?? (original.speaker.avatar.input ? original.speaker.avatar.revision?.slice('sha256:'.length) : undefined)
        if (!imageHash) return null
        const previous = this.read(this.database.prepare(`SELECT operation_json,state FROM connector_publication_operation
          WHERE json_array_length(json_extract(operation_json,'$.avatarUploads'))>0
            AND json_extract(operation_json,'$.avatarUploads[#-1].state') IN ('confirmed','dispatching')
            AND json_extract(operation_json,'$.target.connectionId')=? AND json_extract(operation_json,'$.target.application.domain')=?
            AND json_extract(operation_json,'$.target.application.appId')=? AND json_extract(operation_json,'$.target.application.issuer') IS ? AND json_extract(operation_json,'$.speaker.avatar.image.sha256')=?
          ORDER BY CASE json_extract(operation_json,'$.avatarUploads[#-1].state') WHEN 'confirmed' THEN 0 ELSE 1 END, ordinal DESC LIMIT 1`).get(original.target.connectionId, original.target.application.domain, original.target.application.appId, original.target.application.issuer ?? null, imageHash))
        if (previous && (previous.avatarUploads!.at(-1)!.state === 'confirmed' || inFlight?.(previous.operationId, previous.avatarUploads!.length))) {
          const receipt = previous.avatarUploads!.at(-1)!
          const { image: _bytes, ...avatar } = original.speaker.avatar
          const retained: PublicationOperation = { ...original, speaker: { ...original.speaker, avatar }, avatarSource: { operationId: previous.operationId, attempt: previous.avatarUploads!.length,
            ...(receipt.state === 'confirmed' ? { imageKey: receipt.imageKey } : {}) } }
          this.write(retained); return retained
        }
        if (!original.speaker.avatar.image) return null
        const claimed: PublicationOperation = { ...original, avatarUploads: [{ state: 'dispatching' }] }
        this.write(claimed); return claimed
      }
      if (!authorized() || !original || original.state !== 'pending' || original.effect !== 'upsert' || (original.payload.kind !== 'image' && original.payload.kind !== 'file') || original.prepared || original.attempt !== undefined || ['dispatching', 'confirmed'].includes(original.uploads?.at(-1)?.state ?? '')) return null
      const predecessor = original.predecessorOperationId ? this.inspect(original.predecessorOperationId) : null
      if (predecessor && (predecessor.state !== 'confirmed' || !predecessor.mapping)) return null
      const claimed = { ...this.bindContinuation(original, 'content-upload', (original.uploads?.length ?? 0) + 1), uploads: [...(original.uploads ?? []), { state: 'dispatching' as const }] }
      this.write(claimed); return claimed
    })
  }
  /** Late resource observation changes only its exact original optional presentation. */
  settleAvatarResource(operationId: string, resource: import('@agentmux/core').AgentInputResourceResult): PublicationOperation | null {
    return this.transaction(() => {
      const original = this.inspect(operationId), avatar = original?.speaker?.avatar
      if (!original?.speaker || !avatar?.input || !same(avatar.input, resource.key) || avatar.revision !== resource.revision) return null
      const { code: _code, image: _image, ...retained } = avatar
      const next: PublicationOperation = { ...original, speaker: { ...original.speaker, avatar: resource.status === 'available'
        ? { ...retained, observation: 'available', image: publicationImage({ ...resource, status: 'read' }) }
        : { ...retained, observation: 'unavailable', code: resource.code } } }
      this.write(next); return next
    })
  }
  settleResourceUpload(operationId: string, attempt: number, receipt: ResourceUploadReceipt, purpose: 'content' | 'avatar' = 'content'): PublicationOperation {
    return this.transaction(() => {
      const original = this.inspect(operationId), previous = (purpose === 'avatar' ? original?.avatarUploads : original?.uploads)?.[attempt - 1]
      const receivedKey = receipt.state === 'confirmed' ? 'imageKey' in receipt ? receipt.imageKey : receipt.fileKey : undefined
      if (!original || (purpose === 'avatar' ? !original.speaker?.avatar?.image : original.payload.kind !== 'image' && original.payload.kind !== 'file') || !Number.isSafeInteger(attempt) || attempt < 1 || !previous ||
        receipt.state === 'confirmed' && (((purpose === 'avatar' || original.payload.kind === 'image')) !== ('imageKey' in receipt) || !receivedKey || /[\u0000-\u001f\u007f]/u.test(receivedKey) || receivedKey.length > 16_384))
        throw new AgentMuxError('The upload receipt does not identify its original resource attempt.', 'PUBLICATION_RECEIPT_CONFLICT')
      if (previous.state === 'confirmed') {
        if (receipt.state === 'unknown') return original
        if (!same(previous, receipt)) throw new AgentMuxError('The original upload already confirmed another resource key.', 'PUBLICATION_RECEIPT_CONFLICT')
        return original
      }
      if (purpose === 'avatar') {
        const result: PublicationOperation = { ...original, avatarUploads: original.avatarUploads!.map((value, index) => index === attempt - 1 ? receipt as import('./publication-resource.js').ImageUploadReceipt : value) }
        this.write(result); return result
      }
      const uploads = original.uploads!.map((value, index) => index === attempt - 1 ? receipt : value)
      const { reason: _reason, ...retained } = original
      const edges = this.continuations(original)
      const accepted = edges.find(edge => edge.source.kind === 'content-upload' && edge.source.attempt === attempt && edge.resolution === undefined)
      const current = attempt === uploads.length && original.attempt === undefined && !original.prepared && ['pending', 'not-applied'].includes(original.state)
      const retainedPending = accepted !== undefined && original.state === 'pending'
      const result = current
        ? { ...retained, uploads, ...(receipt.state === 'confirmed' || retainedPending ? { state: 'pending' as const } : { state: 'not-applied' as const, reason: 'effect-unconfirmed' as const }),
          ...(receipt.state === 'confirmed' && retainedPending ? { continuations: edges.map(edge => edge === accepted ? { ...edge, resolution: { kind: 'source-confirmed' as const } } : edge) } : {}) }
        : { ...original, uploads }
      this.write(result); return result
    })
  }
  /** One optional create on a genuinely in-flight original resource; never another body queue. */
  claimCard(operationId: string, authorized: () => boolean, adapter: PublicationPreparer & { cards?: PublicationCardAdapter }, inFlight: boolean): PublicationOperation | null {
    return this.transaction(() => {
      const original = this.inspect(operationId)
      if (!authorized() || !adapter.cards || !inFlight || !original || original.state !== 'pending' || original.effect !== 'upsert' ||
          !['speech', 'question'].includes(original.payload.kind) || !original.speaker?.avatar || original.prepared || original.attempt !== undefined || original.cardPreparation || original.mapping) return null
      const parent = original.predecessorOperationId ? this.inspect(original.predecessorOperationId) : null
      if (parent && parent.effect !== 'withdraw') return null
      let prepared: PreparedPublication
      try { prepared = parsePreparedPublication(adapter.cards.prepareCreate(original), adapter) }
      catch { return null /* Unsupported optional presentation leaves the original body preparation available. */ }
      const { authorPortrait, ...wire } = prepared
      const claimed: PublicationOperation = { ...original, cardPreparation: {
        prepared: wire, receipt: { state: 'dispatching' }, sequence: 0, ...(authorPortrait ? { authorPortrait } : {}),
      } }
      this.write(claimed); return claimed
    })
  }
  settleCard(operationId: string, receipt: CardCreateReceipt): PublicationOperation {
    return this.transaction(() => {
      const original = this.inspect(operationId), card = original?.cardPreparation
      if (!original || !card) throw new AgentMuxError('The optional card receipt has no original preparation.', 'PUBLICATION_RECEIPT_CONFLICT')
      if (card.receipt.state !== 'dispatching' && card.receipt.state !== 'unknown') {
        if (receipt.state === 'unknown' || same(card.receipt, receipt)) return original
        throw new AgentMuxError('The original card preparation already has another authoritative receipt.', 'PUBLICATION_RECEIPT_CONFLICT')
      }
      if (receipt.state === 'confirmed' && (typeof receipt.id !== 'string' || !receipt.id || receipt.id.length > 16_384 || /[\u0000-\u001f\u007f]/u.test(receipt.id)))
        throw new AgentMuxError('The native card identity is invalid.', 'PUBLICATION_RECEIPT_CONFLICT')
      const next = { ...original, cardPreparation: { ...card, receipt } }
      publicDelivery(next); this.write(next); return next
    })
  }
  unconfirmedCards(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>): PublicationOperation[] {
    return this.database.prepare("SELECT operation_json,state FROM connector_publication_operation INDEXED BY connector_publication_card_preparation WHERE binding_id=? AND binding_revision=? AND json_extract(operation_json,'$.cardPreparation.receipt.state')='dispatching'")
      .all(...scopeKey(boundary)).map(row => this.read(row)!)
  }
  portraitAudiences(uploadOperationId: string): Array<{ bindingId: string; revision: number }> {
    return this.database.prepare(`SELECT binding_id,binding_revision FROM connector_publication_operation WHERE operation_id=?
      UNION SELECT binding_id,binding_revision FROM connector_publication_operation WHERE json_extract(operation_json,'$.avatarSource.operationId')=? AND json_extract(operation_json,'$.portrait.state')='pending'`)
      .all(uploadOperationId, uploadOperationId).map(row => ({ bindingId: String(row.binding_id), revision: Number(row.binding_revision) }))
  }
  private withPortraitResource(original: PublicationOperation): PublicationOperation {
    if (!original.avatarSource || original.avatarSource.imageKey) return original
    const source = this.inspect(original.avatarSource.operationId)?.avatarUploads?.[original.avatarSource.attempt - 1]
    return source?.state === 'confirmed' ? { ...original, avatarSource: { ...original.avatarSource, imageKey: source.imageKey } } : original
  }
  private portraitAvailable(original: PublicationOperation): boolean {
    return !!original.avatarSource?.imageKey || original.avatarUploads?.at(-1)?.state === 'confirmed'
  }
  private reserveCardSequence(operation: PublicationOperation): number {
    const mapping = operation.mapping?.nativeCard, owner = mapping ? this.inspect(mapping.operationId) : null, card = owner?.cardPreparation
    if (!mapping || !owner || !card || card.receipt.state !== 'confirmed' || card.receipt.id !== mapping.id || !same(owner.target, operation.target) ||
        owner.projectionId !== operation.projectionId || owner.fragment.ordinal !== operation.fragment.ordinal || card.sequence >= 2_147_483_647)
      throw new AgentMuxError('The original native card sequence cannot be reserved.', 'PUBLICATION_PREPARATION_UNCONFIRMED')
    const sequence = card.sequence + 1, next = { ...card, sequence }
    this.write({ ...owner, cardPreparation: next })
    if (operation.operationId === owner.operationId) operation.cardPreparation = next
    return sequence
  }
  /** Indexed optional work on this Binding only, independent of semantic predecessor selection. */
  nextPortrait(boundary: Pick<PublicationBoundary, 'bindingId' | 'revision'>, after?: string): PublicationOperation | null {
    return this.read(this.database.prepare(`SELECT operation_json,state FROM connector_publication_operation
      WHERE binding_id=? AND binding_revision=? AND ordinal>COALESCE((SELECT ordinal FROM connector_publication_operation WHERE operation_id=?),0)
      AND json_extract(operation_json,'$.portrait.state') IN ('pending','dispatching','unknown') ORDER BY ordinal LIMIT 1`).get(...scopeKey(boundary), after ?? ''))
  }
  private pendingPortrait(original: PublicationOperation): PublicationOperation | null {
    if (original.portrait?.state !== 'pending' || original.state !== 'confirmed' || !original.mapping?.nativeCard) return null
    const latest = this.read(this.database.prepare('SELECT operation_json,state FROM connector_publication_operation WHERE projection_id=? AND fragment_ordinal=? ORDER BY ordinal DESC LIMIT 1').get(original.projectionId, original.fragment.ordinal))
    if (latest?.operationId !== original.operationId) {
      // Pending/unknown body has priority. Its eventual confirmed representation retires this intent.
      if (latest?.state === 'confirmed' || latest?.state === 'cancelled') this.write({ ...original, portrait: { state: 'superseded' } })
      return null
    }
    if (original.effect !== 'upsert' || !['speech', 'question'].includes(original.payload.kind) || !original.speaker?.avatar) {
      this.write({ ...original, portrait: { state: 'superseded' } }); return null
    }
    return original
  }
  claimPortrait(operationId: string, authorized: () => boolean, adapter: PublicationPreparer & { cards?: PublicationCardAdapter }): PublicationOperation | null {
    return this.transaction(() => {
      const retained = this.inspect(operationId)
      if (!authorized() || !adapter.cards || !retained) return null
      const pending = this.pendingPortrait(retained)
      if (!pending) return null
      const original = this.withPortraitResource(pending)
      if (!this.portraitAvailable(original)) return null
      const sequence = this.reserveCardSequence(original)
      const prepared = parsePreparedPublication(adapter.cards.preparePortrait(original, sequence), adapter)
      const claimed: PublicationOperation = { ...original, portrait: { state: 'dispatching', prepared, sequence } }
      this.write(claimed); return claimed
    })
  }
  /** A later body can show the same avatar; that cannot confirm the earlier optional write. */
  portraitInspectable(operation: PublicationOperation): boolean {
    if (!operation.mapping?.nativeCard || !operation.portrait || !('prepared' in operation.portrait)) return false
    const owner = this.inspect(operation.mapping.nativeCard.operationId)
    return owner?.cardPreparation?.sequence === operation.portrait.sequence
  }
  settlePortrait(operationId: string, receipt: PortraitReceipt, evidence: 'effect' | 'readback' = 'effect'): PublicationOperation {
    return this.transaction(() => {
      const original = this.inspect(operationId), portrait = original?.portrait
      if (!original || !portrait || !('prepared' in portrait)) throw new AgentMuxError('The portrait receipt has no original request.', 'PUBLICATION_RECEIPT_CONFLICT')
      if (portrait.state === 'confirmed' || portrait.state === 'not-applied') {
        if (receipt.state === 'unknown' || same(portrait.receipt, receipt)) return original
        throw new AgentMuxError('The original portrait already has another authoritative receipt.', 'PUBLICATION_RECEIPT_CONFLICT')
      }
      // A GET begun before a newer body cannot attest to the original optional effect.
      if (evidence === 'readback' && !this.portraitInspectable(original)) return original
      const next: PublicationOperation = { ...original, portrait: { ...portrait, state: receipt.state, receipt } }
      publicDelivery(next); this.write(next); return next
    })
  }
  /** Claim only the exact qualified candidate; an unresolved projection cannot hold independent work. */
  claimNext(boundary: PublicationBoundary, expectedOperationId: string, authorized: () => boolean, adapter: PublicationPreparer, projectionId?: string): PublicationOperation | null {
    return this.transaction(() => {
      if (!authorized()) return null
      let first = this.read(this.candidate(boundary, projectionId))
      if (first?.queryFeedback) {
        reconcileQueryFeedback(this, first)
        first = this.read(this.candidate(boundary, projectionId))
      }
      if (!first || first.operationId !== expectedOperationId) return null
      if ((first.publicationScope ?? 'future-native-user-facing') !== boundary.scope.publication)
        throw new AgentMuxError('The original publication retains another sharing scope. Inspect its Binding revision without replacing the operation.', 'PUBLICATION_SCOPE_CONFLICT')
      const predecessor = first.predecessorOperationId ? this.inspect(first.predecessorOperationId) : null
      if (predecessor && (predecessor.state !== 'confirmed' || !predecessor.mapping)) return null
      const original = this.withPortraitResource({ ...first, ...(predecessor?.mapping && predecessor.effect !== 'withdraw' ? { mapping: predecessor.mapping } : {}) })

      if (!adapter.directResources && (original.payload.kind === 'image' || original.payload.kind === 'file') && original.effect === 'upsert' && original.uploads?.at(-1)?.state !== 'confirmed') return null
      let candidate: unknown = original.prepared
      if (!candidate) {
        const upload = original.avatarSource ? this.inspect(original.avatarSource.operationId)?.avatarUploads?.[original.avatarSource.attempt - 1] : original.avatarUploads?.at(-1)
        if (!original.mapping && original.cardPreparation?.receipt.state === 'confirmed' && (upload?.state === 'dispatching' ||
          original.speaker?.avatar?.input && !original.speaker.avatar.image && !original.speaker.avatar.code)) original.cardPreparation = { ...original.cardPreparation, useForMessage: true }
        if (original.mapping?.nativeCard && original.effect === 'upsert') original.cardSequence = this.reserveCardSequence(original)
        try { candidate = adapter.prepare(JSON.parse(encode(original))) }
        catch { throw new AgentMuxError('The adapter could not prepare the original request. No platform effect was dispatched.', 'PUBLICATION_PREPARATION_UNCONFIRMED') }
      }
      const { authorPortrait, ...prepared } = parsePreparedPublication(candidate, adapter)
      if (!original.prepared && prepared.renderVersion !== adapter.renderVersion)
        throw new AgentMuxError('The adapter must prepare its declared current render version.', 'PUBLICATION_PREPARATION_UNCONFIRMED')
      if (!same(prepared.address, !original.mapping && original.effect === 'upsert' ? original.address : undefined))
        throw new AgentMuxError('The prepared request changed its original reply address. No platform effect was dispatched.', 'PUBLICATION_PREPARATION_UNCONFIRMED')
      if (!authorized()) return null
      const scopes = publicationRateLimitScopes(original.rateLimitScopes) ?? publicationRateLimitScopes(adapter.rateLimitScopes?.(prepared, original.target))
      const retained = { ...original, prepared, ...(scopes ? { rateLimitScopes: scopes } : {}) }
      if (!original.prepared && original.speaker) {
        const { renderedPortrait: _earlier, ...speaker } = original.speaker
        retained.speaker = { ...speaker, ...(authorPortrait ? { renderedPortrait: authorPortrait } : {}) }
      }
      if ((this.rateLimitCooling(scopes)?.notBefore ?? 0) > Date.now()) {
        // Freeze once without an effect claim. Subsequent selection skips this
        // native scope through its index instead of preparing every message on every tick.
        this.write(retained)
        return null
      }
      const claimed = { ...this.bindContinuation(retained, 'message', (original.attempt ?? 0) + 1), attempt: (original.attempt ?? 0) + 1, state: 'dispatching' as const }
      if (original.effect === 'upsert' && ['speech', 'question'].includes(original.payload.kind) && original.speaker?.avatar && !this.portraitAvailable(original) &&
          (original.mapping?.nativeCard || original.cardPreparation?.useForMessage)) claimed.portrait = { state: 'pending' }
      this.database.prepare('INSERT INTO connector_publication_attempt (operation_id,attempt) VALUES (?,?)').run(claimed.operationId, claimed.attempt)
      this.write(claimed)
      return claimed
    })
  }
  private write(operation: PublicationOperation): void {
    this.database.prepare('UPDATE connector_publication_operation SET operation_json=?, state=? WHERE operation_id=?')
      .run(encode(operation), operation.state, operation.operationId)
  }
  settle(operationId: string, attempt: number, value: PublicationReceipt, advice?: PublicationRateLimitAdvice): PublicationOperation {
    const result = parseReceipt(value)
    const committed = this.transaction(() => {
      const original = this.inspect(operationId)
      if (!original) throw new AgentMuxError('The original publication operation is unknown.', 'UNKNOWN_PUBLICATION_OPERATION')
      const dispatch = this.database.prepare('SELECT receipt_json FROM connector_publication_attempt WHERE operation_id=? AND attempt=?').get(operationId, attempt)
      if (!Number.isSafeInteger(attempt) || attempt < 1 || !dispatch) throw new AgentMuxError('The receipt does not identify an original dispatch attempt.', 'PUBLICATION_RECEIPT_CONFLICT')
      const previous: PublicationReceipt | null = dispatch.receipt_json ? parseReceipt(JSON.parse(String(dispatch.receipt_json))) : null
      if (previous && previous.state !== 'unknown') {
        // A stale uncertainty cannot erase an authoritative outcome for its own attempt.
        if (result.state === 'unknown') return original
        if (!same(previous, result)) throw new AgentMuxError('The original dispatch attempt has a different authoritative outcome; its confirmed mapping cannot be replaced.', 'PUBLICATION_RECEIPT_CONFLICT')
        return original
      }
      this.database.prepare('UPDATE connector_publication_attempt SET receipt_json=? WHERE operation_id=? AND attempt=?').run(encode(result), operationId, attempt)
      // Late outcomes belong to that attempt alone, even when the same operation has been explicitly retried.
      if (original.attempt !== attempt) return original
      if (original.state === 'confirmed') {
        if (result.state !== 'confirmed' || !same(original.mapping, result.mapping))
          throw new AgentMuxError('The original confirmed platform mapping cannot be replaced.', 'PUBLICATION_RECEIPT_CONFLICT')
        return original
      }
      if (original.state !== 'dispatching' && original.state !== 'unknown')
        throw new AgentMuxError('This publication operation was not dispatched.', 'PUBLICATION_RECEIPT_CONFLICT')
      if (result.state === 'confirmed' && (typeof result.mapping.messageId !== 'string' || !result.mapping.messageId || result.mapping.messageId.length > 16_384 ||
        result.mapping.threadId !== undefined && (typeof result.mapping.threadId !== 'string' || !result.mapping.threadId || result.mapping.threadId.length > 16_384) ||
        original.mapping && !same(original.mapping, result.mapping)))
        throw new AgentMuxError('The platform did not confirm the original exact message mapping.', 'PUBLICATION_RECEIPT_CONFLICT')
      const { reason: _reason, ...retained } = original
      let settled: PublicationOperation = result.state === 'confirmed'
        ? { ...retained, state: 'confirmed', mapping: result.mapping, receipt: result, receiptObservedAt: Date.now() }
        : { ...retained, state: result.state, reason: result.reason, receipt: result }
      if (result.state === 'not-applied' && result.reason === 'rate-limited') {
        const observed = publicationRateLimitObservation(attempt, advice, original.rateLimitScopes)
        if (observed) settled = { ...settled, rateLimit: observed }
      }
      this.write(settled)
      if (result.state === 'confirmed' && settled.effect === 'upsert' && settled.payload.kind === 'speech')
        this.refreshReplyMetadata({ bindingId: settled.bindingId, revision: settled.bindingRevision }, settled.projectionId)
      if (result.state === 'confirmed' && settled.effect === 'upsert') {
        if (settled.queryFeedback) reconcileQueryFeedback(this, settled)
        else closeQueryFeedbackForReply(this, settled)
      }
      if (result.state === 'not-applied') {
        const successors = this.database.prepare("SELECT operation_json, state FROM connector_publication_operation WHERE projection_id=? AND fragment_ordinal=? AND state='pending' AND json_extract(operation_json,'$.predecessorOperationId')=? ORDER BY ordinal")
          .all(original.projectionId, original.fragment.ordinal, original.operationId).map(row => this.read(row)!)
        if (successors.length) {
          const earlier = this.appliedPredecessor(settled)
          let withdrawalBarrier = false
          for (const successor of successors) {
            if (original.effect === 'withdraw' && (successor.payload.kind === 'file' || earlier?.payload.kind === 'file')) {
              withdrawalBarrier = true; continue
            }
            const { predecessorOperationId: _predecessor, ...next } = successor
            this.write({ ...next, ...(earlier ? { predecessorOperationId: earlier.operationId } : {}),
              ...(next.effect === 'withdraw' && (!earlier || earlier.effect === 'withdraw') ? { state: 'cancelled' as const, reason: 'original-speech-withdrawn' } : {}) })
          }
          if (!withdrawalBarrier) { settled = { ...settled, state: 'superseded' }; this.write(settled) }
        }
      }
      return settled
    })
    const observers = this.replyWaiters.get(operationId)
    if (observers) for (const observe of observers) observe(committed)
    return committed
  }
  attempts(operationId: string): Array<{ attempt: number; receipt: PublicationReceipt | null }> {
    return this.database.prepare('SELECT attempt,receipt_json FROM connector_publication_attempt WHERE operation_id=? ORDER BY attempt').all(operationId).map(row => ({ attempt: Number(row.attempt), receipt: row.receipt_json ? parseReceipt(JSON.parse(String(row.receipt_json))) : null }))
  }
  /** Consume this original actual failure source once, before any successor claim. */
  retry(input: ConnectionDeliveryRetryInput, authorized: () => boolean): { operation: PublicationOperation; continuation: ConnectionDeliveryContinuation; accepted: boolean } {
    const source = parseConnectionDeliveryRetrySource(input.source)
    return this.transaction(() => {
      const original = this.inspect(input.operationId)
      if (!original) throw new AgentMuxError('The original publication operation is unknown.', 'UNKNOWN_PUBLICATION_OPERATION')
      const edges = this.continuations(original), previous = edges.find(edge => same(edge.source, source))
      if (previous) return { operation: original, continuation: { source: previous.source, acceptedAt: previous.acceptedAt }, accepted: false }
      if (!same(this.retrySource(original), source)) throw new AgentMuxError('This exact original failure source cannot grant another continuation. Inspect its retained outcome.', 'PUBLICATION_RETRY_UNCONFIRMED')
      if (!authorized()) throw new AgentMuxError('This exact Binding no longer authorizes dispatch.', 'PUBLICATION_NOT_AUTHORIZED')
      const { reason: _reason, ...retained } = original
      const continuation: ConnectionDeliveryContinuation = { source, acceptedAt: Date.now() }
      const pending: PublicationOperation = { ...retained, state: 'pending', continuations: [...edges, continuation] }
      this.write(pending)
      return { operation: pending, continuation, accepted: true }
    })
  }
}
