import { sha256 } from '@noble/hashes/sha2.js'
import { agentPromptLogicalInputId, conversationQuestionIdentity, recordedConversationAuthor,
  type AgentPromptInputKey, type AgentSessionHistoryItem, type AgentSessionHistorySource, type AgentSessionUserMessageAuthor,
  type AgentTimelineItemKind, type AmuxTriggerKind, type ConversationCapturedItem, type ConversationItemRef, type ConversationQuestionIdentity,
  type ConversationRef } from './records.js'

export type ConversationAuthor = AgentSessionUserMessageAuthor | { kind: 'system'; providerId?: string }
export type ConversationSelector = { kind: 'native-part'; partIndex: number }
  | { kind: 'captured-field'; field: 'content' | 'toolInput' | 'toolOutput' }
export type ConversationInvocation = {
  source: AgentSessionHistorySource
  subject: 'main' | { kind: 'child'; nativeActorId: string }
  scope: { kind: 'session' } | { kind: 'turn'; nativeTurnId: string }
  callId: string
}
export type ConversationInvocationRef = ConversationRef & ConversationInvocation
/** Exact bytes of an inline native input image in submission order. */
export type ConversationNativeInputImage = { mimeType: string; byteLength: number; revision: string }
/** A queue-consumer identity proves adoption only; it is never a native turn identity. */
export type ConversationNativeInputTarget =
  | { turnId: string; clientCorrelation: string; queuedSubmissionId?: never; textMessage?: never }
  | { queuedSubmissionId: string; clientCorrelation: string; turnId?: never; textMessage?: never }
  | { textMessage: true; messageId: string; clientCorrelation?: never; turnId?: never; queuedSubmissionId?: never }
/** Produced at the original Provider/Core normalization boundary, never decoded from an opaque item ID. */
export type ConversationRecordProvenance = {
  sameEvent?: ConversationItemRef
  /** Canonical Provider item identity; physical recordId remains independent. */
  nativeInput?: { source: AgentSessionHistorySource; semanticItemId: string
    /** Physical user-message record identified by this Provider's typed observation. */
    userMessageRecordId?: string
    images?: readonly ConversationNativeInputImage[] } & ConversationNativeInputTarget
  /** Core confirmed this native item against the original durable input claim. No sharing/control authority. */
  adoptedInput?: { key: AgentPromptInputKey; purpose?: 'a2a-notification'; trigger?: AmuxTriggerKind }
  /** The structured source links this original input, but its content did not match the frozen submission. */
  inputContentDifference?: AgentPromptInputKey
  nativeInvocationScope?: Omit<ConversationInvocation, 'callId'>
  observes?: ConversationItemRef
  invocations?: readonly { selector: ConversationSelector; invocation: ConversationInvocation }[]
}
export type ConversationContentRef = { record: ConversationItemRef; recordRevision: string; selector: ConversationSelector }
export type ConversationRelation =
  | { kind: 'same-event'; from: ConversationItemRef; to: ConversationItemRef }
  | { kind: 'invocation-member'; part: ConversationContentRef; invocation: ConversationInvocationRef }
  | { kind: 'answers'; from: ConversationItemRef; question: ConversationQuestionIdentity }
  | { kind: 'observes'; from: ConversationItemRef; target: ConversationItemRef | ConversationInvocationRef }
export type ConversationSourceOrder =
  | { kind: 'native-page'; source: AgentSessionHistorySource; pageWitness?: string; indexInPage: number
      /** sha256 of the record's exact physical bytes from a durable changes read; identifies it after a rewrite. */
      recordDigest?: string; recordIdentity?: 'protocol' | 'position' }
  | { kind: 'captured-stream'; epoch: string; firstSequence: number }
  | { kind: 'captured-window'; revision: number; indexInWindow: number }
export type ConversationSourceRef = ({ kind: 'native' } & AgentSessionHistorySource)
  | { kind: 'native-unavailable'; providerId: string } | { kind: 'captured'; epoch?: string }
export type ConversationSourceCoverage = {
  source: ConversationSourceRef
  origin: 'beginning' | 'retained-prefix' | 'unknown'
  readExtent: { from?: string; through: string }
  earlier: 'complete' | 'more' | 'unknown-before'
  current: 'complete-through-cut' | 'partial' | 'unavailable' | 'unsupported'
  gaps: readonly { code: string; message: string; record?: ConversationItemRef; continuation?: string }[]
}
type ConversationGap = ConversationSourceCoverage['gaps'][number]
/** Identify a published continuation to the original captured process detail. */
export function isCapturedProcessDetailGap(gap: ConversationGap): gap is ConversationGap & { record: ConversationItemRef; continuation: string } {
  return gap.code === 'AGENT_SESSION_HISTORY_BUDGET' && gap.record?.source.kind === 'captured' && !!gap.continuation
}
/** Preserve 100 original gaps; only captured coverage has one final body-gap slot. */
export function withinConversationGapBudget(sourceKind: string, gaps: readonly unknown[]): boolean {
  if (gaps.length <= 100) return true
  if (sourceKind !== 'captured' || gaps.length !== 101) return false
  const last = gaps[100]
  return !!last && typeof last === 'object' && !Array.isArray(last) &&
    'code' in last && last.code === 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' && !('record' in last) && !('continuation' in last)
}
export type ConversationSourceRecord<Captured extends ConversationCapturedItem = ConversationCapturedItem> = {
  id: string
  reference: ConversationItemRef | null
  revision: string
  order: ConversationSourceOrder
  original: { kind: 'native'; item: AgentSessionHistoryItem } | { kind: 'captured'; item: Captured }
}
/** Minimal original relation facts; readers need not copy full original bodies to reuse association. */
export type ConversationInputRecord = Pick<ConversationSourceRecord, 'id' | 'reference' | 'revision'> & {
  original: { kind: 'native'; item: Pick<AgentSessionHistoryItem, 'kind' | 'turnId' | 'turnOutcome' | 'messagePhase' | 'conversation'> }
    | { kind: 'captured'; item: Pick<ConversationCapturedItem, 'kind' | 'source' | 'inputRef' | 'a2aNotificationId' | 'conversation'> }
}
/** Bounded original-reading witnesses, not a claim of whole-Session uniqueness. No bodies or write authority. */
export type ConversationInputWitness = { record: ConversationItemRef; recordRevision: string; semanticItemId: string; key?: AgentPromptInputKey; contentDiffers?: true } & ConversationNativeInputTarget
export type ConversationInputAdoptionContext = { unconfirmed?: true; witnesses: readonly ConversationInputWitness[] }
/** Internal aggregation keeps each event’s uncertainty on its original input keys. */
export type ConversationInputAdoptionEvidence = ConversationInputAdoptionContext & { unconfirmedKeys?: ReadonlySet<string> }
/** A projection finding owned by one contributing record; record identifies its exact disclosed target when known. */
export type ConversationEventDiagnostic = { recordId: string; code: string; message: string; record?: ConversationItemRef }
export type ConversationEvent = {
  id: string
  revision: string
  anchorId: string
  reference: ConversationItemRef | null
  role: 'message' | 'process' | 'observation' | 'interaction' | 'notice'
  author: ConversationAuthor
  recordIds: readonly string[]
  content: readonly { recordId: string; recordRevision: string; selector: ConversationSelector; placement: 'body' | 'detail' }[]
  relations: readonly ConversationRelation[]
  diagnostics?: readonly ConversationEventDiagnostic[]
  coalesces?: readonly { fromEventIds: readonly string[]; relation: Extract<ConversationRelation, { kind: 'same-event' }> }[]
  inputAdoption?: ConversationInputAdoptionContext
}
export type ConversationTimeline<Record extends ConversationSourceRecord = ConversationSourceRecord> = {
  reference: ConversationRef | null
  agentSessionId: string
  scope: { sources: readonly ConversationSourceRef[] }
  records: readonly Record[]
  events: readonly ConversationEvent[]
  coverage: readonly ConversationSourceCoverage[]
  order: { basis: 'source-and-relations'; crossSource: 'partial' | 'confirmed' }
}


function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => [k, canonical(v)]))
  return value
}
/** Compare the same canonical values as content versions, without computing two digests. */
export function conversationValuesEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
}
/** Content version only: never consulted by association or order. Browser-safe. */
export function conversationRevision(value: unknown): string {
  return Array.from(sha256(new TextEncoder().encode(JSON.stringify(canonical(value)))), byte => byte.toString(16).padStart(2, '0')).join('')
}
/** Complete content/provenance version independent of renewable read capabilities.
 * Exact read revisions still include their original resource references. */
export function conversationContentRevision(record: ConversationSourceRecord): string {
  if (record.original.kind !== 'native') return conversationRevision(record.original.item)
  const item = record.original.item
  return conversationRevision({ ...item, contentParts: item.contentParts.map(part => {
    if (part.kind !== 'resource' || part.resourceType !== 'text' || part.content?.encoding !== 'json-utf8') return part
    const { reference: _readCapability, label: _projectionLabel, ...content } = part
    return content
  }) })
}
declare const identityRole: unique symbol
export type ConversationRecordId = string & { readonly [identityRole]: 'record' }
export type ConversationInputId = string & { readonly [identityRole]: 'input' }

export function conversationRecordId(reference: { hostId?: string; agentSessionId: string; source: ConversationItemRef['source'] }): ConversationRecordId {
  const { source } = reference
  return JSON.stringify(source.kind === 'native'
    ? [reference.hostId ?? null, reference.agentSessionId, 'native', source.providerId, source.nativeSessionId, source.recordId]
    : [reference.hostId ?? null, reference.agentSessionId, 'captured', source.recordId]) as ConversationRecordId
}
/** Original scoped invocation identity, independent of accepted peers or parent events. */
export function conversationInvocationId(ref: ConversationInvocationRef): string {
  return JSON.stringify([ref.hostId, ref.agentSessionId, ref.source.providerId, ref.source.nativeSessionId,
    typeof ref.subject === 'string' ? ['main'] : ['child', ref.subject.nativeActorId],
    ref.scope.kind, ref.scope.kind === 'turn' ? ref.scope.nativeTurnId : null, ref.callId])
}
/** Local facts only: accepting an unrelated peer cannot add relations to this record's event. */
export function conversationRecordRelations(record: ConversationSourceRecord): Extract<ConversationRelation, { kind: 'answers' | 'observes' }>[] {
  const from = record.reference
  if (!from) return []
  const relations: Extract<ConversationRelation, { kind: 'answers' | 'observes' }>[] = []
  const target = record.original.item.conversation?.observes
  if (target && target.hostId === from.hostId && target.agentSessionId === from.agentSessionId) relations.push({ kind: 'observes', from, target })
  if (record.original.kind === 'native' && record.original.item.kind === 'user-message' && from.source.kind === 'native') {
    const source = { providerId: from.source.providerId, nativeSessionId: from.source.nativeSessionId }
    const questions = new Set<string>()
    for (const answer of record.original.item.questionAnswers ?? []) {
      const question = conversationQuestionIdentity({ ...from, source }, answer.questionId)
      if (question && !questions.has(question.questionId)) { questions.add(question.questionId); relations.push({ kind: 'answers', from, question }) }
    }
  }
  return relations
}
const capturedRoles: Record<AgentTimelineItemKind, ConversationEvent['role']> = {
  user_message: 'message', assistant_message: 'message', system_message: 'notice', tool_call: 'process', permission: 'interaction', lifecycle: 'process'
}
export function conversationRecordRole(record: ConversationSourceRecord): ConversationEvent['role'] {
  const { original } = record
  if (original.kind === 'native') return original.item.conversation?.adoptedInput?.purpose === 'a2a-notification' ? 'notice' : original.item.questionRequest ? 'interaction'
    : original.item.collaboration?.kind === 'message' ? 'message'
    : original.item.kind === 'activity' ? 'process' : original.item.kind === 'system-message' ? 'notice' : 'message'
  const item = original.item
  if (item.kind === 'assistant_message' && item.source === 'native-hook' && recordedConversationAuthor(item).kind === 'unknown') return 'observation'
  return capturedRoles[item.kind]
}
export function conversationRecordAuthor(record: ConversationSourceRecord, sessionId: string): ConversationAuthor {
  if (record.original.kind === 'native') return record.original.item.conversation?.adoptedInput?.purpose === 'a2a-notification' ? { kind: 'system' } : record.original.item.kind === 'assistant-message' ? { kind: 'agent', agentSessionId: sessionId }
    : record.original.item.kind === 'system-message' && record.order.kind === 'native-page' ? { kind: 'system', providerId: record.order.source.providerId } : { kind: 'unknown' }
  const explicit = recordedConversationAuthor(record.original.item)
  if (explicit.kind !== 'unknown') return explicit
  if (record.original.item.kind === 'system_message' && record.original.item.source === 'agentmux') return { kind: 'system' }
  return conversationRecordRole(record) === 'message' && record.original.item.kind === 'assistant_message'
    ? { kind: 'agent', agentSessionId: sessionId } : { kind: 'unknown' }
}
/** Exact recorded attribution of one already confirmed event group; never an association or authority test. */
export function conversationEventAuthor(records: readonly ConversationSourceRecord[], primary: ConversationSourceRecord, sessionId: string): {
  author: ConversationAuthor; conflictingRecordIds: readonly string[]
} {
  const explicit = records.flatMap(record => {
    if (record.original.kind !== 'captured') return []
    const author = recordedConversationAuthor(record.original.item)
    return author.kind === 'unknown' ? [] : [{ record, author }]
  })
  const authors = new Map(explicit.map(value => [JSON.stringify(canonical(value.author)), value.author]))
  if (authors.size > 1) return { author: { kind: 'unknown' }, conflictingRecordIds: explicit.map(value => value.record.id) }
  return { author: authors.values().next().value ?? conversationRecordAuthor(primary, sessionId), conflictingRecordIds: [] }
}
/** Keep the canonical reading address independent of the record that supplies the body and role. */
export function conversationEventPrimary<Record extends ConversationSourceRecord>(records: readonly Record[], anchorId: string): Record {
  const primary = records.find(record => record.id === anchorId) ?? records.find(record => record.original.kind === 'native') ?? records[0]!
  // A typed user input can be the physical anchor of a qualified platform notice.
  if (records.length > 1 && primary.original.kind === 'native') {
    const notice = records.find(record => {
      const provenance = record.original.item.conversation
      return record.original.kind === 'native' && provenance?.adoptedInput?.purpose === 'a2a-notification' &&
        provenance.sameEvent !== undefined && conversationRecordId(provenance.sameEvent) === anchorId
    })
    if (notice) {
      const key = conversationInputKey(notice)
      return records.find(record => record.original.kind === 'captured' && record.original.item.kind === 'system_message' &&
        key !== undefined && conversationInputKey(record) === key) ?? notice
    }
  }
  const provenance = primary.original.kind === 'native' ? primary.original.item.conversation : undefined
  const originalInput = provenance?.nativeInput
  // Text-only evidence uses the saved authored body. Qualified native images
  // supply the inline resource bytes at the positions recorded by that body.
  if (provenance?.inputContentDifference || originalInput?.queuedSubmissionId !== undefined || originalInput?.textMessage && !originalInput.images?.length) {
    const key = conversationInputKey(primary)
    if (key) return records.find(record => record.original.kind === 'captured' && conversationInputKey(record) === key) ?? primary
  }
  return primary
}
function selectors(record: ConversationSourceRecord): ConversationSelector[] {
  const original = record.original
  return original.kind === 'native' ? original.item.contentParts.map((_, partIndex) => ({ kind: 'native-part', partIndex }))
    : (['content', 'toolInput', 'toolOutput'] as const).flatMap(field => original.item[field] === undefined ? [] : [{ kind: 'captured-field' as const, field }])
}
export function conversationOrderTime(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) && Math.abs(value) <= 8.64e15 ? value : undefined
}
export function conversationSourceKey(source: ConversationSourceRef): string { return JSON.stringify(source.kind === 'native' ? ['native', source.providerId, source.nativeSessionId]
  : source.kind === 'native-unavailable' ? ['native-unavailable', source.providerId] : ['captured', source.epoch ?? null]) }
const sourceKey = conversationSourceKey
function sameSource(a: AgentSessionHistorySource, b: AgentSessionHistorySource): boolean { return a.providerId === b.providerId && a.nativeSessionId === b.nativeSessionId }
function sourceOf(record: Pick<ConversationSourceRecord, 'order'>): ConversationSourceRef {
  return record.order.kind === 'native-page' ? { kind: 'native', ...record.order.source }
    : { kind: 'captured', ...(record.order.kind === 'captured-stream' ? { epoch: record.order.epoch } : {}) }
}
function diagnosticCondition(code: string, target?: ConversationItemRef): string {
  return JSON.stringify([code, target ? conversationRecordId(target) : null])
}

/** Combine an accepted window's source gaps and event diagnostics for source-level consumers. */
export function conversationCoverageWithDiagnostics(coverage: readonly ConversationSourceCoverage[], units: readonly {
  event: Pick<ConversationEvent, 'diagnostics'>; records: readonly Pick<ConversationSourceRecord, 'id' | 'order'>[]
}[]): ConversationSourceCoverage[] {
  const bySource = new Map<string, Map<string, ConversationSourceCoverage['gaps'][number]>>()
  for (const { event, records } of units) {
    if (!event.diagnostics?.length) continue
    const owners = new Map(records.map(record => [record.id, record]))
    for (const { recordId, code, message, record } of event.diagnostics) {
      const source = sourceKey(sourceOf(owners.get(recordId)!))
      const gaps = bySource.get(source) ?? new Map<string, ConversationSourceCoverage['gaps'][number]>()
      const key = diagnosticCondition(code, record)
      if (!gaps.has(key)) gaps.set(key, { code, message, ...(record ? { record } : {}) })
      bySource.set(source, gaps)
    }
  }
  return coverage.map(row => {
    const gaps = bySource.get(sourceKey(row.source))
    return gaps ? { ...row, gaps: [...row.gaps, ...gaps.values()] } : row
  })
}
function recordTime(record: ConversationSourceRecord): number | undefined {
  return conversationOrderTime(record.original.kind === 'native' ? record.original.item.startedAt : record.original.item.createdAt)
}
/** Select the next original tail. A clock only ranks incomparable sources. */
export function conversationTailComesAfter(a: ConversationSourceRecord, b: ConversationSourceRecord): boolean {
  return conversationTailTimeComesAfter(recordTime(a), recordTime(b)) ?? (sourceKey(sourceOf(a)) > sourceKey(sourceOf(b)))
}
export function conversationTailTimeComesAfter(at: number | undefined, bt: number | undefined): boolean | undefined {
  return at !== undefined && bt !== undefined && at !== bt ? at > bt : undefined
}
/** Prefix extension cannot reorder an already accepted suffix, even with backward clocks. */
function mergePair<Record>(left: Record[], right: Record[], later: (a: Record, b: Record) => boolean): Record[] {
  const reversed: Record[] = []
  let a = left.length - 1, b = right.length - 1
  while (a >= 0 || b >= 0) {
    if (a < 0) { reversed.push(right[b--]!); continue }
    if (b < 0) { reversed.push(left[a--]!); continue }
    reversed.push(later(left[a]!, right[b]!) ? left[a--]! : right[b--]!)
  }
  return reversed.reverse()
}
function mergeSources<Record extends ConversationSourceRecord>(left: Record[], right: Record[]): Record[] {
  return mergePair(left, right, conversationTailComesAfter)
}

export function capturedOrderLane(origin: NonNullable<ConversationCapturedItem['inputOrigin']>, hostId: string | null = null): string {
  return JSON.stringify([hostId, origin.queueId, origin.incarnation])
}

/** Journal-backed records have a saved position independent of the capture that carries them. */
function capturedOrderStreams<Record extends ConversationSourceRecord>(captured: Record[]): Record[][] {
  if (!captured.some(record => record.original.kind === 'captured' && record.original.item.inputOrigin)) return [captured]
  const observations: Record[] = []
  const journals = new Map<string, { sequence: number; record: Record }[]>()
  for (const record of captured) {
    const origin = record.original.kind === 'captured' ? record.original.item.inputOrigin : undefined
    if (!origin) { observations.push(record); continue }
    const key = capturedOrderLane(origin, record.reference?.hostId)
    const members = journals.get(key) ?? []
    members.push({ sequence: origin.sequence, record })
    journals.set(key, members)
  }
  // A stable source tie-break is useful even if two journal clocks agree.
  return [observations, ...[...journals.keys()].sort().map(key => journals.get(key)!
    .sort((a, b) => a.sequence - b.sequence).map(member => member.record))]
}

/** Merging pairs consumes O(records × log(streams)) even across many journal incarnations. */
export function mergeConversationOrderStreams<Record>(streams: Record[][], later: (a: Record, b: Record) => boolean): Record[] {
  if (!streams.length) return []
  if (streams.length === 1) return streams[0]!
  const middle = Math.ceil(streams.length / 2)
  return mergePair(mergeConversationOrderStreams(streams.slice(0, middle), later), mergeConversationOrderStreams(streams.slice(middle), later), later)
}
function validSelector(record: ConversationSourceRecord, selector: ConversationSelector): boolean {
  return record.original.kind === 'native' ? selector.kind === 'native-part' && Number.isSafeInteger(selector.partIndex) && selector.partIndex >= 0 && selector.partIndex < record.original.item.contentParts.length
    : selector.kind === 'captured-field' && record.original.item[selector.field] !== undefined
}

/** Exact invocation facts on existing content slots, shared by projection and wire validation. */
export function conversationInvocationFacts(record: ConversationSourceRecord): readonly { selector: ConversationSelector; invocation: ConversationInvocation }[] {
  const provenance = record.original.item.conversation
  const facts = record.original.kind !== 'native' || !provenance?.nativeInvocationScope ? provenance?.invocations ?? []
    : record.original.item.contentParts.flatMap((part, partIndex) => (part.kind === 'tool-call' || part.kind === 'tool-result') && part.callId
      ? [{ selector: { kind: 'native-part' as const, partIndex }, invocation: { ...provenance.nativeInvocationScope!, callId: part.callId } }] : [])
  return facts.filter(fact => {
    if (!validSelector(record, fact.selector)) return false
    if (record.original.kind !== 'native' || fact.selector.kind !== 'native-part') return true
    if (record.order.kind !== 'native-page' || !sameSource(fact.invocation.source, record.order.source)) return false
    const part = record.original.item.contentParts[fact.selector.partIndex]!
    return (part.kind === 'tool-call' || part.kind === 'tool-result') && part.callId === fact.invocation.callId
  })
}

/** Local original memberships form a set; an unread peer is never required or invented. */
export function conversationInvocationMembers(record: ConversationSourceRecord): readonly Extract<ConversationRelation, { kind: 'invocation-member' }>[] {
  if (!record.reference) return []
  const members = conversationInvocationFacts(record).map(fact => ({ kind: 'invocation-member' as const,
    part: { record: record.reference!, recordRevision: record.revision, selector: fact.selector },
    invocation: { hostId: record.reference!.hostId, agentSessionId: record.reference!.agentSessionId, ...fact.invocation } }))
  return [...new Map(members.map(member => [JSON.stringify(canonical(member)), member])).values()]
}

/** A canonical reading target is an exact same-source fact, never an event/version claim. */
export function conversationSameEventTarget(record: ConversationInputRecord, nativeSource?: AgentSessionHistorySource, adoptedTarget?: ConversationItemRef): ConversationItemRef | undefined {
  const target = record.original.item.conversation?.sameEvent ?? adoptedTarget, reference = record.reference
  return target && reference && target.hostId === reference.hostId && target.agentSessionId === reference.agentSessionId && target.source.kind === 'native' &&
    (!nativeSource || sameSource(target.source, nativeSource)) ? target : undefined
}
/** Explicit identity coalesces name the exact original contributing edge. */
export function conversationEventCoalesces(records: readonly ConversationSourceRecord[], anchorId: string, nativeSource?: AgentSessionHistorySource, adoptedTargets?: ReadonlyMap<string, ConversationItemRef>): NonNullable<ConversationEvent['coalesces']> {
  return records.flatMap(record => {
    const target = conversationSameEventTarget(record, nativeSource, adoptedTargets?.get(record.id))
    return record.id !== anchorId && target && conversationRecordId(target) !== record.id
      ? [{ fromEventIds: [record.id], relation: { kind: 'same-event' as const, from: record.reference!, to: target } }] : []
  })
}

// Only an authored capture or a confirmed adoption can identify the producer.
// A content difference is useful for grouping but cannot open a producer journal.
export function conversationOriginalInput(record: ConversationInputRecord): AgentPromptInputKey | undefined {
  const { original, reference } = record
  const key = original.kind === 'native' ? original.item.conversation?.adoptedInput?.key
    : original.item.kind === 'user_message' && original.item.source === 'user' ||
      original.item.kind === 'system_message' && original.item.source === 'agentmux' && original.item.a2aNotificationId !== undefined
      ? original.item.inputRef : undefined
  return key && key.agentSessionId === reference?.agentSessionId ? key : undefined
}

export function conversationInputKey(record: ConversationInputRecord): ConversationInputId | undefined {
  const key = conversationOriginalInput(record) ?? (record.original.kind === 'native' ? record.original.item.conversation?.inputContentDifference : undefined)
  return key && record.reference && key.agentSessionId === record.reference.agentSessionId
    ? conversationInputIdentity(record.reference.hostId, key) : undefined
}
export function conversationInputIdentity(hostId: string, key: AgentPromptInputKey): ConversationInputId {
  const logical = agentPromptLogicalInputId(key)
  return JSON.stringify([hostId, key.kind, key.agentSessionId, key.expectedRun.runId,
    key.attemptId === undefined ? logical : [logical, key.attemptId]]) as ConversationInputId
}
export const conversationInputWitnessKey = (fact: ConversationInputWitness): ConversationInputId | undefined => fact.key ? conversationInputIdentity(fact.record.hostId, fact.key) : undefined
export const conversationInputWitnessTurn = (record: ConversationItemRef, turnId: string): string => {
  const source = record.source
  return JSON.stringify([record.hostId, record.agentSessionId, source.kind === 'native' ? source.providerId : null,
    source.kind === 'native' ? source.nativeSessionId : null, turnId])
}
export const conversationInputWitnessGroup = (fact: ConversationInputWitness): string => {
  const source = fact.record.source
  return JSON.stringify([fact.record.hostId, fact.record.agentSessionId, source.kind === 'native' ? source.providerId : null,
    source.kind === 'native' ? source.nativeSessionId : null,
    fact.textMessage ? ['text', fact.messageId] : fact.queuedSubmissionId === undefined
      ? ['turn', fact.turnId, fact.clientCorrelation] : ['queued', fact.queuedSubmissionId]])
}
export function conversationNativeInputWitness(record: ConversationInputRecord): ConversationInputWitness | undefined {
  if (record.original.kind !== 'native' || record.reference?.source.kind !== 'native') return undefined
  const { nativeInput: fact, adoptedInput: adopted, inputContentDifference } = record.original.item.conversation ?? {}
  if (inputContentDifference && (record.original.item.kind !== 'user-message' || !fact?.turnId)) return undefined
  const key = adopted?.key ?? inputContentDifference
  // A branded canonical candidate supplies no input key or adoption authority.
  // Only an exact qualified witness can relate its complete token/source/target to a key.
  const target: ConversationNativeInputTarget | undefined = fact && (fact.textMessage
    ? (adopted && record.original.item.kind === 'user-message' && fact.semanticItemId === record.reference.source.recordId
      ? { textMessage: true, messageId: fact.messageId } : undefined)
    : !fact.clientCorrelation.startsWith('amux-input-v1.') || fact.clientCorrelation.length > 8192 ? undefined : fact.queuedSubmissionId === undefined
    ? (record.original.item.kind === 'user-message' || record.original.item.kind === 'activity' && fact.semanticItemId === record.reference.source.recordId &&
      (!adopted || adopted.purpose === 'a2a-notification' && !record.original.item.conversation?.sameEvent ||
        fact.userMessageRecordId !== undefined && conversationSameEventTarget(record, fact.source)?.source.recordId === fact.userMessageRecordId)) &&
      record.original.item.turnId === fact.turnId && typeof fact.turnId === 'string'
      ? { turnId: fact.turnId, clientCorrelation: fact.clientCorrelation } : undefined
    : fact.turnId === undefined && record.original.item.turnId === undefined && fact.queuedSubmissionId === fact.clientCorrelation
      ? { queuedSubmissionId: fact.queuedSubmissionId, clientCorrelation: fact.clientCorrelation } : undefined)
  return fact && target && (!key || conversationInputKey(record)) && sameSource(fact.source, record.reference.source)
    ? { record: record.reference, recordRevision: record.revision, semanticItemId: fact.semanticItemId, ...target,
      ...(key ? { key } : {}), ...(inputContentDifference ? { contentDiffers: true } : {}) } : undefined
}
/** Merge wire contexts without promoting one event's unknown input into a whole-window failure. */
export function mergeConversationInputAdoptionContexts(groups: readonly { records: readonly ConversationInputRecord[]; context?: ConversationInputAdoptionContext | undefined }[]): ConversationInputAdoptionEvidence {
  return { witnesses: groups.flatMap(group => group.context?.witnesses ?? []),
    unconfirmedKeys: new Set(groups.flatMap(group => group.context?.unconfirmed
      ? [...conversationInputAdoptionEdges(group.records, group.context).recordKeys.values()].flatMap(keys => [...keys]) : [])) }
}
/** Keep an exact qualification and enough distinct originals to preserve ambiguity. */
export function mergeConversationInputWitness(facts: readonly ConversationInputWitness[], fact: ConversationInputWitness): readonly ConversationInputWitness[] {
  const known = [...facts], duplicate = known.findIndex(value => conversationRecordId(value.record) === conversationRecordId(fact.record) && value.semanticItemId === fact.semanticItemId)
  // Prefer a qualified current revision over its retained counterpart.
  if (duplicate >= 0) { if (fact.key) known[duplicate] = fact }
  else if (known.length < 2) known.push(fact)
  else if (fact.key && !known.some(value => value.key)) known[1] = fact
  return known
}
/** One edge owner for accepted inventory plus retained original reading witnesses. */
export function conversationInputAdoptionEdges(records: readonly ConversationInputRecord[], context?: ConversationInputAdoptionEvidence): {
  targets: ReadonlyMap<string, ConversationItemRef>; byKey: ReadonlyMap<string, readonly ConversationInputWitness[]>; ambiguous: ReadonlySet<string>; unconfirmed: boolean; unconfirmedKeys: ReadonlySet<string>; recordKeys: ReadonlyMap<string, ReadonlySet<string>>; witnesses: readonly ConversationInputWitness[]
} {
  const byKey = new Map<string, ConversationInputWitness[]>(), groups = new Map<string, readonly ConversationInputWitness[]>(), ambiguous = new Set<string>(), targets = new Map<string, ConversationItemRef>()
  const current = new Map(records.map(record => [record.id, record])), unconfirmedKeys = new Set(context?.unconfirmedKeys), unconfirmedGroups = new Set<string>()
  const unconfirmed = !!context?.unconfirmed
  for (const fact of context?.witnesses ?? []) {
    const record = current.get(conversationRecordId(fact.record))
    if (!record || record.revision === fact.recordRevision) continue
    const next = conversationNativeInputWitness(record)
    if (!next || next.semanticItemId !== fact.semanticItemId || conversationInputWitnessGroup(next) !== conversationInputWitnessGroup(fact) ||
        !!fact.key && conversationInputWitnessKey(next) !== conversationInputWitnessKey(fact)) {
      for (const value of next ? [fact, next] : [fact]) {
        unconfirmedGroups.add(conversationInputWitnessGroup(value))
        const key = conversationInputWitnessKey(value); if (key) unconfirmedKeys.add(key)
      }
    }
  }
  for (const fact of [...(context?.witnesses ?? []), ...records.flatMap(record => { const value = conversationNativeInputWitness(record); return value ? [value] : [] })]) {
    const group = conversationInputWitnessGroup(fact)
    groups.set(group, mergeConversationInputWitness(groups.get(group) ?? [], fact))
  }
  for (const [group, facts] of groups) for (const key of new Set(facts.flatMap(fact => { const key = conversationInputWitnessKey(fact); return key ? [key] : [] }))) {
    const known = byKey.get(key) ?? []
    for (const fact of facts) if (!known.some(value => conversationRecordId(value.record) === conversationRecordId(fact.record) && value.semanticItemId === fact.semanticItemId)) known.push(fact)
    byKey.set(key, known)
    if (known.length > 1) ambiguous.add(key)
    if (unconfirmedGroups.has(group)) unconfirmedKeys.add(key)
  }
  const keysByTurn = new Map<string, Set<string>>(), keysByOriginal = new Map<string, Set<string>>()
  for (const [key, facts] of byKey) for (const fact of facts) {
    const targets = [[keysByOriginal, conversationRecordId(fact.record)],
      ...(fact.turnId === undefined || fact.contentDiffers ? [] : [[keysByTurn, conversationInputWitnessTurn(fact.record, fact.turnId)]] as const)] as const
    for (const [map, id] of targets) {
      const keys = map.get(id) ?? new Set<string>(); keys.add(key); map.set(id, keys)
    }
  }
  const recordKeys = new Map<string, ReadonlySet<string>>()
  for (const record of records) {
    const key = conversationInputKey(record), keys = new Set<string>(key ? [key] : [])
    if (record.original.kind === 'native' && record.reference) {
      for (const known of keysByOriginal.get(record.id) ?? []) keys.add(known)
      const turn = record.original.item.turnId
      const finalReply = record.original.item.kind === 'assistant-message' && record.original.item.messagePhase === 'final'
      if (turn && (finalReply || record.original.item.turnOutcome)) for (const known of keysByTurn.get(conversationInputWitnessTurn(record.reference, turn)) ?? []) {
        if (finalReply || ambiguous.has(known) || unconfirmedKeys.has(known) || context?.unconfirmed) keys.add(known)
      }
    }
    if (keys.size) recordKeys.set(record.id, keys)
  }
  for (const record of records) {
    const key = conversationInputKey(record), candidates = key ? byKey.get(key) : undefined
    if (record.original.kind === 'captured' && key && candidates?.length === 1 && candidates[0]!.key && !unconfirmed && !unconfirmedKeys.has(key) && !ambiguous.has(key)) targets.set(record.id, candidates[0]!.record)
  }
  return { targets, byKey, ambiguous, unconfirmed, unconfirmedKeys, recordKeys, witnesses: [...groups.values()].flat() }
}
/** Resolve only original accepted edges. A cycle retains each original record identity. */
export function conversationRecordAnchors(records: readonly Pick<ConversationSourceRecord, 'id'>[], targets: ReadonlyMap<string, string>): { anchors: ReadonlyMap<string, string>; cyclicRecordIds: readonly string[] } {
  const anchors = new Map<string, string>(), cyclic = new Set<string>()
  for (const record of records) {
    if (anchors.has(record.id)) continue
    const path: string[] = [], visited = new Set<string>(); let id = record.id
    while (targets.has(id) && !anchors.has(id)) {
      if (visited.has(id)) {
        for (const key of path) { anchors.set(key, key); cyclic.add(key) }
        break
      }
      visited.add(id); path.push(id); id = targets.get(id)!
    }
    if (anchors.has(record.id)) continue
    const canonical = anchors.get(id) ?? id
    for (const key of path) anchors.set(key, canonical)
    anchors.set(record.id, canonical)
  }
  return { anchors, cyclicRecordIds: [...cyclic] }
}

type ConversationEventFacts = Omit<ConversationEvent, 'revision'>
type ProjectedConversationTimeline<Record extends ConversationSourceRecord, Event> = Omit<ConversationTimeline<Record>, 'events'> & { events: Event[] }

/** Newest-first physical offset and lowest comparable clock through this member.
 * A missing clock in the captured prefix leaves its native tie-break in force. */
export type CapturedPageRank = { offset: number; boundaryTime: number | null }

/** Source order and confirmed relations remain hard edges. A selected interleaving only ranks ready events. */
function rankFrozenRecords<Record extends ConversationSourceRecord>(native: Record[], captured: Record[], streams: Record[][],
  ranks: ConversationStreamInput<Record>['capturedPageRanks']): Record[] | undefined {
  if (!ranks) return
  const ranked = captured.filter(record => ranks.get(record))
  const unread = captured.filter(record => ranks.get(record) === null)
  if (!ranked.length && !unread.length) return
  ranked.sort((a, b) => ranks.get(b)!.offset - ranks.get(a)!.offset)
  const time = (record: Record) => {
    const rank = ranks.get(record)
    return rank ? rank.boundaryTime ?? undefined : recordTime(record)
  }
  const later = (a: Record, b: Record) =>
    conversationTailTimeComesAfter(time(a), time(b)) ?? (sourceKey(sourceOf(a)) > sourceKey(sourceOf(b)))
  // An updated member of the unread opening suffix follows every selected
  // captured position. Its order against another unread lane is still partial.
  const mergeSubset = (matches: (record: Record) => boolean) => mergeConversationOrderStreams(
    streams.map(stream => stream.filter(matches)).filter(stream => stream.length), conversationTailComesAfter)
  const frozen = unread.length ? [...mergeSubset(record => ranks.get(record) === null), ...ranked] : ranked
  const ordered = frozen.length === captured.length ? frozen
    : mergePair(frozen, mergeSubset(record => ranks.get(record) === undefined), later)
  return native.length ? mergePair(native, ordered, later) : ordered
}

/** Accepted records are already source-qualified and versioned by their original owner.
 * Source adapters supply empty-source coverage without inventing original records. */
export type ConversationStreamInput<Record extends ConversationSourceRecord = ConversationSourceRecord> = {
  agentSessionId: string
  reference: ConversationRef | null
  records: readonly Record[]
  scope: ConversationTimeline['scope']
  coverage: readonly ConversationSourceCoverage[]
  nativeSource?: AgentSessionHistorySource
  sourceHostConflict?: true
  inputAdoption?: ConversationInputAdoptionEvidence
  /** Exact saved counterparts read at the captured cut, outside the materialized frame. */
  noticeOrigins?: ReadonlyMap<string, ConversationItemRef>
  /** Oldest-first event IDs from the same reading window. Source order and accepted associations take precedence. */
  previousEventOrder?: readonly string[]
  /** A known position ranks independent tails. Null identifies an updated opening
   * member beyond the selected prefix, whose cross-source position is partial. */
  capturedPageRanks?: { get(record: Record): CapturedPageRank | null | undefined }
}

/** Keep the accepted overlap when the current clocks propose a different interleaving. */
function retainedEventChain(ordered: readonly string[], previous: readonly string[], forward: ReadonlyMap<string, ReadonlySet<string>>): string[] | undefined {
  const prior = new Map(previous.map((id, index) => [id, index]))
  const retained = ordered.filter(id => prior.has(id))
  if (!retained.some((id, index) => index > 0 && prior.get(retained[index - 1]!)! > prior.get(id)!)) return

  // A new association can add a real path between two previously independent events.
  // Across every hard edge the latest predecessor rank is nondecreasing. Equal ranks
  // keep their current topological order, so the retained chain cannot introduce a cycle.
  const latestPredecessor = new Map<string, number>()
  for (const id of ordered) {
    const rank = Math.max(prior.get(id) ?? -1, latestPredecessor.get(id) ?? -1)
    latestPredecessor.set(id, rank)
    for (const next of forward.get(id) ?? []) {
      if (rank > (latestPredecessor.get(next) ?? -1)) latestPredecessor.set(next, rank)
    }
  }
  return retained.sort((left, right) => latestPredecessor.get(left)! - latestPredecessor.get(right)!)
}

/** One semantic owner over accepted original records. No IO, state or input authority. */
function sameFact(a: unknown, b: unknown) {
  return a === b || Array.isArray(a) && Array.isArray(b) && !a.length && !b.length || conversationValuesEqual(a, b)
}

function projectConversationGraph<Record extends ConversationSourceRecord, Event extends ConversationEventFacts>(input: ConversationStreamInput<Record>,
  materializeEvent: (event: ConversationEventFacts, records: readonly Record[]) => Event,
  previous?: ReadonlyMap<string, { event: Event; records: readonly Record[] }>): ProjectedConversationTimeline<Record, Event> {
  const { agentSessionId } = input
  const native = input.records.filter(record => record.original.kind === 'native')
  const captured = input.records.filter(record => record.original.kind === 'captured')
  const conflictingHosts = input.sourceHostConflict === true || new Set(input.records.flatMap(record => record.reference ? [record.reference.hostId] : [])).size > 1
  const reference = conflictingHosts ? null : input.reference
  const records = mergeSources(native, captured), byId = new Map(records.map(record => [record.id, record]))
  const capturedStreams = capturedOrderStreams(captured)
  const streams = [native, ...capturedStreams].filter(stream => stream.length > 0)
  // Retain original capture order in records and its witnesses; rank only the main events here.
  const rankedRecords = rankFrozenRecords(native, captured, capturedStreams, input.capturedPageRanks) ??
    (capturedStreams.length === 1 ? records : mergeConversationOrderStreams(streams, conversationTailComesAfter))
  const sources = [...new Map(records.map(record => [sourceKey(sourceOf(record)), sourceOf(record)])).values()]
  const sourceSet = new Set(sources.map(sourceKey))
  for (const source of input.scope.sources) if (!sourceSet.has(sourceKey(source))) { sourceSet.add(sourceKey(source)); sources.push(source) }
  const coverageBySource = new Map(input.coverage.map(value => [sourceKey(value.source), value]))
  const coverage: ConversationSourceCoverage[] = sources.map(source => {
    const value = coverageBySource.get(sourceKey(source)) ?? { source, origin: 'unknown' as const,
      readExtent: { through: 'accepted-records' }, earlier: 'unknown-before' as const, current: 'partial' as const, gaps: [] }
    return { ...value, gaps: [...value.gaps] }
  })
  const sourceRows = new Map(coverage.map(row => [sourceKey(row.source), row]))
  const diagnosticsByRecord = new Map<string, ConversationEventDiagnostic[]>()
  const gap = (record: ConversationSourceRecord, code: string, message: string, target?: ConversationItemRef) => {
    const row = sourceRows.get(sourceKey(sourceOf(record)))!
    if (row.current === 'complete-through-cut') row.current = 'partial'
    const diagnostics = diagnosticsByRecord.get(record.id) ?? []
    diagnostics.push({ recordId: record.id, code, message, ...(target ? { record: target } : {}) })
    diagnosticsByRecord.set(record.id, diagnostics)
  }
  const associations = new Map<string, Extract<ConversationRelation, { kind: 'same-event' }>>()
  const edges = new Map<string, string>()
  const adopted = conversationInputAdoptionEdges(records, input.inputAdoption)
  if (conflictingHosts) for (const record of records) gap(record, 'CONVERSATION_SOURCE_HOST_CONFLICT', 'These accepted sources have different original Host namespaces. Original records remain independently readable; they do not authorize a cross-Host association.', record.reference ?? undefined)
  for (const record of records) {
    const provenance = record.original.item.conversation
    const target = provenance?.sameEvent ?? adopted.targets.get(record.id)
    const inputKey = conversationInputKey(record)
    if (inputKey && (adopted.ambiguous.has(inputKey) || adopted.unconfirmed || adopted.unconfirmedKeys.has(inputKey))) gap(record,
      adopted.ambiguous.has(inputKey) ? 'CONVERSATION_INPUT_ADOPTION_AMBIGUOUS' : 'CONVERSATION_INPUT_ADOPTION_COVERAGE_UNKNOWN',
      'The accepted source contains inputs with conflicting or incomplete native item witnesses. Original utterances and submissions remain independently readable.')
    const diagnostic = record.original.item.conversationDiagnostic
    if (diagnostic?.code === 'CONVERSATION_INPUT_ADOPTION_UNCONFIRMED') gap(record, diagnostic.code, diagnostic.message)
    if (target && record.reference) {
      if (!conversationSameEventTarget(record, input.nativeSource, adopted.targets.get(record.id))) {
        gap(record, 'CONVERSATION_RELATION_SCOPE', 'The recorded canonical target is outside this accepted source scope.', target)
      } else {
        const relation = { kind: 'same-event' as const, from: record.reference, to: target }
        associations.set(record.id, relation)
        if (conversationRecordId(target) !== record.id) edges.set(record.id, conversationRecordId(target))
        if (!byId.has(conversationRecordId(target))) gap(record, 'CONVERSATION_ANCHOR_UNREAD', 'The canonical record is unread; accepted contribution content remains readable.', target)
      }
    }
    if (provenance?.observes && record.reference && provenance.observes.hostId === record.reference.hostId && provenance.observes.agentSessionId === agentSessionId) {
      if (!byId.has(conversationRecordId(provenance.observes))) gap(record, 'CONVERSATION_OBSERVED_TARGET_UNREAD', 'The exact observed target is unread; this original observation remains independently readable.', provenance.observes)
    }
  }
  const readQuestions = new Set(native.flatMap(record => record.original.kind === 'native' ? record.original.item.questionRequest?.questions.map(question => question.id) ?? [] : []))
  for (const record of native) if (record.original.kind === 'native' && record.original.item.questionAnswers?.some(answer => !readQuestions.has(answer.questionId))) {
    gap(record, 'CONVERSATION_QUESTION_TARGET_UNREAD', 'This original answer names a question whose request record is unread; its question IDs and original content are retained without guessing a record reference.', record.reference ?? undefined)
  }
  const resolved = conversationRecordAnchors(records, edges)
  for (const id of resolved.cyclicRecordIds) { const original = byId.get(id); if (original) gap(original, 'CONVERSATION_RELATION_CYCLE', 'Conflicting event relations retain the original independent record.') }
  const anchor = (record: ConversationSourceRecord): string => resolved.anchors.get(record.id)!
  const groups = new Map<string, Record[]>()
  for (const record of records) { const id = anchor(record), group = groups.get(id) ?? []; group.push(record); groups.set(id, group) }
  const canonicalReferences = new Map([...edges].map(([from, target]) => [target, associations.get(from)!.to]))
  const forward = new Map<string, Set<string>>(), incoming = new Map([...groups.keys()].map(id => [id, 0]))
  const anchored = new Map(records.map(record => [record.id, anchor(record)]))
  // Source order constrains event placement even when an earlier observation points at a later native record.
  for (const stream of streams) {
    let before: string | undefined
    for (const record of stream) {
      const id = anchored.get(record.id)!
      if (before !== undefined && before !== id) {
        const next = forward.get(before) ?? new Set<string>()
        if (!next.has(id)) { next.add(id); incoming.set(id, incoming.get(id)! + 1) }
        forward.set(before, next)
      }
      before = id
    }
  }
  const rank = new Map(rankedRecords.map((record, at) => [record.id, at]))
  const priority = new Map([...groups].map(([id, group]) => [id, rank.get(id) ?? rank.get(group[0]!.id)!]))
  const ready: string[] = [], ordered: string[] = []
  const less = (a: string, b: string) => priority.get(a)! < priority.get(b)!
  const push = (id: string) => {
    ready.push(id); let at = ready.length - 1
    while (at > 0) { const parent = (at - 1) >>> 1; if (!less(ready[at]!, ready[parent]!)) break; [ready[at], ready[parent]] = [ready[parent]!, ready[at]!]; at = parent }
  }
  const pop = () => {
    const id = ready[0]!, last = ready.pop()!
    if (ready.length) {
      ready[0] = last; let at = 0
      for (;;) { const left = at * 2 + 1, right = left + 1; if (left >= ready.length) break
        const child = right < ready.length && less(ready[right]!, ready[left]!) ? right : left
        if (!less(ready[child]!, ready[at]!)) break; [ready[at], ready[child]] = [ready[child]!, ready[at]!]; at = child }
    }
    return id
  }
  const orderAvailable = () => {
    for (const [id, degree] of incoming) if (!degree) push(id)
    while (ready.length) {
      const id = pop()
      ordered.push(id)
      for (const next of forward.get(id) ?? []) {
        const count = incoming.get(next)! - 1
        incoming.set(next, count)
        if (!count) push(next)
      }
    }
  }
  orderAvailable()
  const retained = input.previousEventOrder?.length && streams.length > 1
    ? retainedEventChain(ordered, input.previousEventOrder, forward) : undefined
  if (retained) {
    for (let index = 1; index < retained.length; index++) {
      const before = retained[index - 1]!, successors = forward.get(before) ?? new Set<string>()
      successors.add(retained[index]!)
      forward.set(before, successors)
    }
    // New events still take the first position their original sources and clocks allow.
    for (const id of incoming.keys()) incoming.set(id, 0)
    for (const successors of forward.values()) for (const next of successors) incoming.set(next, incoming.get(next)! + 1)
    ordered.length = 0
    orderAvailable()
  }
  if (ordered.length !== groups.size) for (const [id, group] of groups) if (incoming.get(id)) {
    for (const record of group) gap(record, 'CONVERSATION_ORDER_CONFLICT', 'The accepted source sequences conflict after association; original records remain readable and cross-source order is partial.')
    ordered.push(id)
  }
  const events = ordered.map(id => {
    const group = groups.get(id)!

    const primary = conversationEventPrimary(group, id)
    const noticeOrigin = input.noticeOrigins?.get(primary.id)
    const noticeKey = noticeOrigin && conversationInputKey(primary)
    const notice = noticeOrigin && noticeKey && primary.reference && !conflictingHosts && !adopted.ambiguous.has(noticeKey) &&
      !adopted.unconfirmed && !adopted.unconfirmedKeys.has(noticeKey)
      ? { kind: 'same-event' as const, from: noticeOrigin, to: primary.reference } : undefined
    const coalesces = conversationEventCoalesces(group, id, input.nativeSource, adopted.targets)
    const localRecords = new Map(group.map(record => [record.id, record])), inputKeys = new Set(group.flatMap(record => [...(adopted.recordKeys.get(record.id) ?? [])]))
    const witnesses = [...inputKeys].flatMap(key => adopted.byKey.get(key) ?? []).filter(fact => {
      const local = localRecords.get(conversationRecordId(fact.record)), next = local && conversationNativeInputWitness(local)
      return !local || !next || next.semanticItemId !== fact.semanticItemId ||
        conversationInputWitnessGroup(next) !== conversationInputWitnessGroup(fact) || conversationInputWitnessKey(next) !== conversationInputWitnessKey(fact)
    })
    const unconfirmed = adopted.unconfirmed || [...inputKeys].some(key => adopted.unconfirmedKeys.has(key))
    const inputAdoption = inputKeys.size && (witnesses.length || unconfirmed)
      ? { ...(unconfirmed ? { unconfirmed: true as const } : {}), witnesses } : undefined
    const attribution = conversationEventAuthor(group, primary, agentSessionId)
    for (const recordId of attribution.conflictingRecordIds) gap(byId.get(recordId)!, 'CONVERSATION_AUTHOR_CONFLICT',
      'The same event has conflicting recorded authors; original attributions remain readable.', byId.get(recordId)!.reference ?? undefined)
    const diagnostics = new Map<string, ConversationEventDiagnostic>()
    for (const record of group) for (const diagnostic of diagnosticsByRecord.get(record.id) ?? []) {
      const key = JSON.stringify([sourceKey(sourceOf(record)), diagnosticCondition(diagnostic.code, diagnostic.record)])
      if (!diagnostics.has(key)) diagnostics.set(key, diagnostic)
    }
    // An immutable ordered group fixes its body, role and author. Other records
    // can still change its graph edges, adoption witnesses or diagnostics.
    const retained = previous?.get(id)
    const reference = byId.get(id)?.reference ?? canonicalReferences.get(id) ?? primary.reference
    const issues = diagnostics.size ? [...diagnostics.values()] : undefined
    if (retained && group.length === retained.records.length && group.every((record, index) => record === retained.records[index])) {
      const before = retained.event
      // Only same-event edges come from the wider graph. Invocation, answer and
      // observation memberships are local to each immutable original.
      const related = group.flatMap(record => associations.get(record.id) ?? [])
      if (notice) related.push(notice)
      if (sameFact(reference, before.reference) && sameFact(inputAdoption, before.inputAdoption) &&
          sameFact(issues, before.diagnostics) && sameFact(coalesces.length ? coalesces : undefined, before.coalesces) &&
          sameFact(related, before.relations.filter(relation => relation.kind === 'same-event'))) return before
    }
    const related: ConversationRelation[] = []
    for (const record of group) {
      const association = associations.get(record.id)
      if (association) related.push(association)
      related.push(...conversationRecordRelations(record), ...conversationInvocationMembers(record))
    }
    if (notice) related.push(notice)
    const body = [primary, ...group.filter(record => record !== primary)]
    const content = body.flatMap(record => selectors(record).map(selector => ({ recordId: record.id, recordRevision: record.revision, selector, placement: record === primary ? 'body' as const : 'detail' as const })))
    const event: ConversationEventFacts = { id, anchorId: id, reference,
      role: conversationRecordRole(primary), author: attribution.author, recordIds: group.map(record => record.id), content, relations: related,
      ...(issues ? { diagnostics: issues } : {}),
      ...(inputAdoption ? { inputAdoption } : {}),
      ...(coalesces.length ? { coalesces } : {}) }
    return materializeEvent(event, group)
  })
  return { reference, agentSessionId, scope: { sources }, records, events, coverage,
    order: { basis: 'source-and-relations', crossSource: sources.length > 1 || streams.length > 1 ? 'partial' : 'confirmed' } }
}

/**
 * Project one Session scope with at most one selected native history and one captured stream.
 * Pass accepted records in original oldest-first order within each source. Provide scope and
 * coverage for sources without accepted records, and project a different source scope separately.
 * Retained units must come from an accepted projection of this scope and have immutable originals.
 */
export function projectConversationStream<Record extends ConversationSourceRecord>(input: ConversationStreamInput<Record>,
  previous?: ReadonlyMap<string, { event: ConversationEvent; records: readonly Record[] }>): ConversationTimeline<Record> {
  return projectConversationGraph(input, (event, group) => {
    const revision = conversationRevision({ policy: 1, versions: group.map(record => [record.id, record.revision]), event })
    return { ...event, revision }
  }, previous)
}

/** Internal graph input for the version-free SDK summary adapter. Source record versions remain exact. */
export function projectConversationStreamFacts<Record extends ConversationSourceRecord>(input: ConversationStreamInput<Record>) {
  return projectConversationGraph(input, event => event)
}
