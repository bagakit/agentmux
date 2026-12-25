import { acceptedSnapshots } from './conversation-window-ownership.js'
import type { ConversationUnit, ConversationWindowSnapshot } from './conversation-changes.js'
import { routedConversationId } from './conversation-record-location.js'
import { agentPromptInputId, type AgentPromptInputKey, type AgentConversationRecordSource, type ConversationItemRef } from '@agentmux/conversation/records'
export type { AgentConversationRecordSource, ConversationItemRef, ConversationRef } from '@agentmux/conversation/records'
import { isCompleteConversationRecord, type ConversationProcessHeader, type ConversationDeferredRecord } from './conversation-process-detail.js'
import { nativeInputSourceId } from './native-input-correlation.js'
import type { AgentPromptNativeResult, AgentSessionHistoryContentPart, AgentSessionHistoryItem, AgentSessionHistoryPage, AgentSessionHistorySource, AgentSessionUserMessage, AgentTimelineItem, AgentTimelineSnapshot } from './types.js'
import { projectSessionUserMessages, sessionHistoryTextForReading } from './session-user-messages.js'
import { isPublicReplyText } from './agent-follow-up-prompts.js'
import { projectConversationTimeline, projectConversationEventFacts, type ConversationProjectionInput } from './conversation-timeline.js'
import { inputImagesMatchNative } from './agent-input-resource.js'
import { conversationInputAdoptionEdges, conversationInputIdentity, mergeConversationInputAdoptionContexts, conversationRevision,
  conversationCoverageWithDiagnostics, conversationInputKey, conversationInputWitnessKey, conversationRecordId, conversationRecordRole, conversationRecordAuthor, conversationEventPrimary, type ConversationAuthor, type ConversationEvent, type ConversationSourceRecord, type ConversationTimeline } from './conversation-stream.js'
export { projectSessionInputs, sessionInputGroupId, sessionInputMailboxAuthor, type SessionInputGroup } from './session-inputs.js'
export { capturedToolEdit, type ConversationToolEdit } from './conversation-tool-edit.js'

/** A view of already read facts. The original record owns its body and metadata. */
export type AgentConversationRecord = {
  id: string
  rawId: string
  agentSessionId: string
  executionHostId?: string
  sourceHostId?: string | null
  kind: AgentSessionHistoryItem['kind']
  source: AgentConversationRecordSource
  content: string
  contentParts: readonly AgentSessionHistoryContentPart[]
  recordedAt?: number
  author?: ConversationAuthor
  role?: ConversationEvent['role']
  event?: ConversationEvent
  records?: readonly ConversationSourceRecord[]
  input?: AgentSessionUserMessage
  deferred?: { records: readonly ConversationDeferredRecord[]; frontier: import('./conversation-changes.js').ConversationCheckpoint }
  original: { kind: 'native'; item: AgentSessionHistoryItem } | { kind: 'captured'; item: AgentTimelineItem } | { kind: 'deferred'; item: ConversationProcessHeader }
}

/** Read-only content and attribution over the same accepted events, without versioned event/record DTOs. */
export type AgentConversationSummary = Omit<AgentConversationRecord, 'event' | 'records' | 'input'>

export type ConversationSubmissionAdoption = 'confirmed' | 'unlinked' | 'ambiguous' | 'unconfirmed' | 'content-differs'

/** Explain this contribution using only its accepted event. A native anchor
 * can represent another input, and its body may already have left the page. */
export function conversationSubmissionAdoption(record: AgentConversationRecord, submission: ConversationSourceRecord): ConversationSubmissionAdoption {
  const event = record.event
  if (!event || submission.original.kind !== 'captured') return 'unlinked'
  const identity = conversationInputKey(submission)
  if (!identity) return 'unlinked'
  if (event.diagnostics?.some(issue => issue.recordId === submission.id && issue.code === 'CONVERSATION_INPUT_ADOPTION_AMBIGUOUS'))
    return 'ambiguous'
  if (event.inputAdoption?.unconfirmed) return 'unconfirmed'
  const relation = event.relations.find(edge => edge.kind === 'same-event' && conversationRecordId(edge.from) === submission.id)
  if (relation?.kind !== 'same-event') return 'unlinked'
  const target = conversationRecordId(relation.to)
  const native = record.records?.find(source => source.id === target)
  if (native) {
    if (native.original.kind !== 'native' || conversationInputKey(native) !== identity) return 'unlinked'
    return native.original.item.conversation?.inputContentDifference ? 'content-differs' : 'confirmed'
  }
  const witness = event.inputAdoption?.witnesses.find(fact => conversationInputWitnessKey(fact) === identity &&
    conversationRecordId(fact.record) === target)
  return !witness ? 'unconfirmed' : witness.contentDiffers ? 'content-differs' : 'confirmed'
}

export function conversationSubmissionAdopted(record: AgentConversationRecord, submission: ConversationSourceRecord): boolean {
  return conversationSubmissionAdoption(record, submission) === 'confirmed'
}

/** Use the original attachment positions in an event already joined by Core. No resource reads. */
export function conversationAdoptedImagePlacements(records: readonly ConversationSourceRecord[], recordId: string,
  parts: readonly AgentSessionHistoryContentPart[]) {
  if (parts[0]?.kind !== 'text' || parts[0].readingRange || parts.length < 2) return
  const witness = records.find(record => {
    if (record.original.kind !== 'native') return false
    const fact = record.original.item.conversation?.nativeInput
    return fact && (fact.userMessageRecordId ?? fact.semanticItemId) === recordId && fact.images?.length
  })
  if (witness?.original.kind !== 'native' || !witness.reference) return
  const native = witness.original.item
  const key = native.conversation?.adoptedInput?.key
  const images = native.conversation?.nativeInput?.images
  const nativeBody = native.contentParts[0]
  if (key?.kind !== 'prompt' || !images || nativeBody?.kind !== 'text' || nativeBody.text !== parts[0].text) return
  const identity = conversationInputKey(witness)
  const original = identity && records.find(record => record.original.kind === 'captured' && conversationInputKey(record) === identity)
  if (!original || original.original.kind !== 'captured') return
  const { content: body, inputImages: selected } = original.original.item
  if (body === undefined || !selected || parts.length !== images.length + 1 ||
      !inputImagesMatchNative(selected, images, key, witness.reference.hostId, body)) return

  const placements = []
  for (const [offset, { start, end }] of selected.entries()) {
    const index = offset + 1, part = parts[index]
    if (part?.kind !== 'resource' || part.resourceType !== 'image') return
    placements.push({ start, end, part, index })
  }
  return { body, placements }
}

/** Physical identity used by the Core captured system-context producer. */
export const capturedSystemContextId = (operationId: string): string => `system-context:${operationId}`

/** Original producer facts qualify a notification; its wire text never does. */
export function conversationA2ANotificationId({ original }: Pick<AgentConversationRecord, 'original'>): string | undefined {
  if (original.kind === 'captured') {
    const item = original.item
    return item.kind === 'system_message' && item.source === 'agentmux' ? item.a2aNotificationId : undefined
  }
  if (original.kind === 'deferred') return undefined
  const adopted = original.item.conversation?.adoptedInput
  return adopted?.purpose === 'a2a-notification' && adopted.key.kind === 'prompt' ? adopted.key.submissionId : undefined
}

/** Only an out-of-window saved counterpart of this exact native notification
 * moves the primary originals to the captured position. */
export function savedConversationNotificationOrigin(event: ConversationEvent | undefined, source: ConversationItemRef | undefined, notice: string | undefined): ConversationItemRef | undefined {
  if (!notice || source?.source.kind !== 'native' || event?.role !== 'notice' || event.reference?.source.kind !== 'native') return
  const sourceId = conversationRecordId(source)
  if (!event.recordIds.includes(sourceId)) return
  for (const relation of event.relations) if (relation.kind === 'same-event' && relation.from.source.kind === 'captured' &&
    relation.from.source.recordId === capturedSystemContextId(notice) && relation.from.hostId === event.reference.hostId &&
    relation.from.agentSessionId === event.reference.agentSessionId && conversationRecordId(relation.to) === sourceId &&
    !event.recordIds.includes(conversationRecordId(relation.from))) return relation.from
}

/** One accepted input event, with its original submission/adoption records.
 * The primary source remains the exact original reading/resource target. */
export type ConversationInputEntity = AgentSessionUserMessage & {
  hostId?: string
  sourceHostId?: string | null
  event: ConversationEvent
  records: readonly ConversationSourceRecord[]
}

/** Retain a pinned reading selection, admitting only additional exact entities.
 * Coalescence changes the representative, not the number of displayed inputs.
 * This selects whole accepted entities; it never merges records or their bodies. */
export function retainConversationInputs(previous: readonly ConversationInputEntity[], current: readonly ConversationInputEntity[], limit: number): ConversationInputEntity[] {
  const sameScope = (a: ConversationInputEntity, b: ConversationInputEntity) => a.hostId !== undefined && a.sourceHostId != null &&
    a.hostId === b.hostId && a.sourceHostId === b.sourceHostId && a.agentSessionId === b.agentSessionId
  const represented = (next: ConversationInputEntity) => previous.some(prior => prior === next || sameScope(prior, next) &&
    (prior.id === next.id || next.event.coalesces?.some(edge => edge.fromEventIds.includes(prior.event.id))))
  const slots = Math.max(0, limit - previous.length)
  return slots ? [...previous, ...current.filter(next => !represented(next)).slice(-slots)] : [...previous]
}

// The raw time remains in original; an invalid Date cannot acquire a position.
function recordedTime(at: number | undefined): { recordedAt?: number } {
  return at !== undefined && Number.isFinite(at) && Math.abs(at) <= 8.64e15 ? { recordedAt: at } : {}
}

/** Source-record adapter over the one Core timeline. Existing row and input keys remain original. */
export function projectConversationReading(input: ConversationProjectionInput & { routeHostId?: string }) {
  const timeline = projectConversationTimeline(input)
  return adaptConversationTimeline(input, timeline)
}

// One contribution never owns its parent window. The original event and source
// records in an assembled unit are immutable. SDK copies remain caller-owned.
type WindowContribution = {
  scope: string
  record: AgentConversationRecord
  input: ConversationInputEntity | undefined
  sourceUsers?: (AgentSessionUserMessage | undefined)[]
  originalInputOnly?: boolean
  originals?: AgentConversationRecord[]
}
const windowContributions = new WeakMap<ConversationUnit, WindowContribution>()

// Only new presentation wrappers need freezing. Assembled sources are already frozen.
function freezeProjection<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) freezeProjection(nested)
    Object.freeze(value)
  }
  return value
}

/** Presentation adapter only: accepted backend events, roles and order are unchanged. */
export function projectConversationWindow(snapshot: ConversationWindowSnapshot) {
  const units = [...snapshot.units].reverse(), records = units.flatMap(unit => unit.records).filter(isCompleteConversationRecord)
  const native = snapshot.scope.sources.find(source => source.kind === 'native')
  const historyPage: AgentSessionHistoryPage | undefined = native?.kind === 'native' ? {
    agentSessionId: snapshot.agentSessionId, sourceHostId: snapshot.sourceHostId,
    source: { providerId: native.providerId, nativeSessionId: native.nativeSessionId },
    items: records.flatMap(record => record.original.kind === 'native' ? [record.original.item] : []), nextCursor: snapshot.window.navigation.older
  } : undefined
  const captured: AgentTimelineSnapshot = { agentSessionId: snapshot.agentSessionId, sourceHostId: snapshot.sourceHostId,
    revision: snapshot.window.revision, items: records.flatMap(record => record.original.kind === 'captured' ? [record.original.item] : []) }
  const timeline: ReturnType<typeof projectConversationTimeline> = {
    reference: { hostId: snapshot.sourceHostId, agentSessionId: snapshot.agentSessionId }, agentSessionId: snapshot.agentSessionId,
    scope: snapshot.scope, records, events: units.filter(unit => unit.records.every(isCompleteConversationRecord)).map(unit => unit.event),
    coverage: conversationCoverageWithDiagnostics(snapshot.coverage, units),
    order: { basis: snapshot.order.basis, crossSource: snapshot.order.crossSource }
  }
  const accepted = acceptedSnapshots.has(snapshot)
  const scope = JSON.stringify([snapshot.hostId, snapshot.sourceHostId, snapshot.agentSessionId, snapshot.scope.sources])
  const owner = acceptedSnapshots.get(snapshot)
  const preceding = owner?.projected ?? owner?.base
  const prior = preceding?.scope === scope ? preceding : undefined
  const sequence = snapshot.window.checkpoint.frontier.cuts.find(cut => cut.kind === 'captured')?.sequence
  let previous = prior?.inputs.deref()
  const readings = units.map(unit => {
    const cached = accepted && windowContributions.get(unit)
    return cached && cached.scope === scope ? cached : undefined
  })
  const fresh = units.flatMap((unit, index) => readings[index] ? [] : unit.records.filter(isCompleteConversationRecord))
  const input = { agentSessionId: snapshot.agentSessionId, routeHostId: snapshot.hostId,
    ...(historyPage ? { historyPage: { ...historyPage, source: { ...historyPage.source }, items: fresh.flatMap(r => r.original.kind === 'native' ? [r.original.item] : []) } } : {}),
    timeline: { ...captured, items: fresh.flatMap(record => {
      if (record.original.kind !== 'captured') return []
      const { item } = record.original
      // A non-user record absent from this window may replace a queried input.
      // Only a proven first append or adjacent non-user update rules that out.
      if (previous && item.kind !== 'user_message' &&
        !(record.order.kind === 'captured-stream' && record.order.firstSequence === sequence)) {
        const before = prior?.records.deref()?.get(record.id)?.original
        if (prior?.sequence === undefined || sequence !== prior.sequence + 1 ||
          before?.kind !== 'captured' || before.item.kind === 'user_message') previous = undefined
      }
      return [item]
    }) } }
  const adapter = createConversationRecordAdapter(input, timeline, 'reading')
  let inputs = previous ?? [], count = 0, complete = true
  const projected: AgentConversationRecord[] = units.map((unit, index) => {
    if (unit.records.every(isCompleteConversationRecord)) {
      let reading = readings[index]
      if (!reading) {
        const record = adapter.adaptEvent(unit.event)
        reading = { scope, record, input: conversationInputEntity(record) }
        // A joined event may have additional raw input authors or triggers.
        readings[index] = reading
        if (accepted) {
          if (unit.records.length > 1) {
            reading.sourceUsers = unit.records.map(adapter.userFor)
            if (!reading.input && reading.sourceUsers.some(Boolean)) reading.originalInputOnly = true
          }
          freezeProjection(record); freezeProjection(reading.input)
          windowContributions.set(unit, reading)
        }
      }
      if (reading.input) {
        if (inputs === previous && inputs[count] !== reading.input) inputs = inputs.slice(0, count)
        if (inputs !== previous) inputs.push(reading.input)
        count++
      } else if (reading.originalInputOnly) complete = false
      return reading.record
    }
    if (unit.records.some(record => isCompleteConversationRecord(record) && adapter.userFor(record))) complete = false
    const deferred = unit.records.filter((record): record is ConversationDeferredRecord => !isCompleteConversationRecord(record))
    const primary = deferred.find(record => record.id === unit.event.anchorId) ?? deferred[0]!
    const header = primary.original.item, reference = primary.reference!
    return { id: routedConversationId(unit.event.id, snapshot.hostId), rawId: reference.source.recordId,
      agentSessionId: snapshot.agentSessionId, executionHostId: snapshot.hostId, sourceHostId: snapshot.sourceHostId,
      kind: header.kind === 'native' ? header.item.kind : 'activity', source: reference.source,
      content: '', contentParts: [], ...recordedTime(header.kind === 'native' ? header.item.startedAt : header.item.createdAt),
      author: unit.event.author, role: unit.event.role, event: unit.event, records: [], original: primary.original,
      deferred: { records: deferred, frontier: snapshot.window.checkpoint } }
  })
  if (inputs.length !== count || !complete && inputs === previous) inputs = inputs.slice(0, count)
  if (owner) {
    delete owner.base
    Object.freeze(inputs)
    if (complete) owner.projected = { scope, sequence, inputs: new WeakRef(inputs), records: new WeakRef(adapter.records) }
  }
  let originals: AgentConversationRecord[] | undefined
  return {
    timeline, records: projected,
    get originalRecords() {
      return originals ??= units.flatMap((unit, index) => {
        const reading = readings[index]
        if (!reading) return adapter.adaptOriginals(unit.records.filter(isCompleteConversationRecord), [])
        if (!reading.originals) {
          const sourceUsers = accepted ? reading.sourceUsers ?? [reading.record.input] : undefined
          const rows = adapter.adaptOriginals(unit.records as readonly ConversationSourceRecord[], [unit.event], sourceUsers)
          reading.originals = accepted ? freezeProjection(rows) : rows
          delete reading.sourceUsers
        }
        return reading.originals
      })
    },
    inputs, historyPage, captured, ...(snapshot.outline ? { outline: snapshot.outline } : {})
  }
}

type ConversationEventFacts = Omit<ConversationEvent, 'revision'>
type AdaptedConversationRecord<Event> = Omit<AgentConversationRecord, 'event'> & { event?: Event }
type AdaptedConversationInput<Event> = Omit<ConversationInputEntity, 'event'> & { event: Event }

function createConversationRecordAdapter<Event extends ConversationEventFacts>(input: ConversationProjectionInput & { routeHostId?: string },
  timeline: Omit<ConversationTimeline, 'events'> & { events: readonly Event[] }, mode: 'reading' | 'summary') {
  const users = projectSessionUserMessages(input)
  const inputs = new Map(users.map(value => [JSON.stringify([value.source.kind, value.rawId]), value]))
  const userFor = (record: ConversationSourceRecord) => inputs.get(JSON.stringify([record.original.kind, record.original.item.id]))
  const records = new Map(timeline.records.map(record => [record.id, record]))
  function adapt(record: ConversationSourceRecord, contentParts: readonly AgentSessionHistoryContentPart[],
    event?: Event, members?: readonly ConversationSourceRecord[], user = userFor(record)): AdaptedConversationRecord<Event> {
    const original = record.original, item = original.item
    const source: AgentConversationRecordSource = original.kind === 'native'
      ? { kind: 'native', ...input.historyPage!.source, recordId: item.id } : { kind: 'captured', recordId: item.id }
    const kind: AgentSessionHistoryItem['kind'] = original.kind === 'native' ? original.item.kind
      : original.item.kind === 'user_message' ? 'user-message' : original.item.kind === 'assistant_message' ? 'assistant-message'
      : original.item.kind === 'system_message' ? 'system-message' : 'activity'
    let projectedInput = user
    if (mode === 'reading' && user && members && members.length > 1) {
      // The body's original and the evidence of its trigger may be different members of this event.
      const triggers = new Set(members.map(({ original }) => original.kind === 'native'
        ? original.item.conversation?.adoptedInput?.trigger : original.item.declaredTrigger).filter(kind => kind !== undefined))
      const { declaredTrigger: _sourceTrigger, ...bodyInput } = user
      const trigger = triggers.size === 1 ? triggers.values().next().value : undefined
      projectedInput = { ...bodyInput, ...(trigger ? { declaredTrigger: trigger } : {}) }
    }
    const originalId = event?.id ?? record.id, routeHostId = input.routeHostId ?? input.executionHostId
    return { id: routedConversationId(originalId, input.routeHostId), rawId: item.id, agentSessionId: input.agentSessionId,
      ...(routeHostId ? { executionHostId: routeHostId } : {}), sourceHostId: record.reference?.hostId ?? null, kind, source,
      content: user?.content ?? contentParts.flatMap(part => part.kind === 'text' ? [part.text] : []).join('\n'), contentParts,
      ...recordedTime(original.kind === 'native' ? original.item.startedAt : original.item.createdAt),
      author: event?.author ?? user?.author ?? conversationRecordAuthor(record, input.agentSessionId),
      ...(mode === 'reading' && projectedInput ? { input: { ...projectedInput, ...(record.reference ? { sourceRecord: { record: record.reference, revision: record.revision } } : {}) } } : {}), original, role: event?.role ?? conversationRecordRole(record),
      ...(mode === 'reading' ? { ...(event ? { event } : {}), records: members ?? [record] } : {}) }
  }
  function parts(slots: ConversationEvent['content']): readonly AgentSessionHistoryContentPart[] {
    return slots.flatMap(slot => {
      const owner = records.get(slot.recordId)
      if (!owner || owner.revision !== slot.recordRevision) return []
      if (owner.original.kind === 'native' && slot.selector.kind === 'native-part') return [owner.original.item.contentParts[slot.selector.partIndex]!]
      if (owner.original.kind === 'captured' && slot.selector.kind === 'captured-field') return [{ kind: 'text' as const, text: owner.original.item[slot.selector.field]! }]
      return []
    })
  }
  function adaptEvent(event: Event): AdaptedConversationRecord<Event> {
    // A canonical anchor may be unread. The complete accepted contribution is still readable.
    const members = event.recordIds.map(id => records.get(id)!)
    const record = conversationEventPrimary(members, event.anchorId)
    const projectedParts = parts(event.content.filter(slot => slot.placement === 'body'))
    const original = record.original
    const contentParts = original.kind === 'native' && projectedParts.length === original.item.contentParts.length
      && projectedParts.every((part, index) => part === original.item.contentParts[index]) ? original.item.contentParts : projectedParts
    return adapt(record, contentParts, event, members)
  }
  function adaptOriginals(originals: readonly ConversationSourceRecord[], events: readonly Event[], sourceUsers?: readonly (AgentSessionUserMessage | undefined)[]) {
    const sourceSlots = new Map<string, ConversationEvent['content'][number][]>()
    for (const event of events) for (const slot of event.content) {
      const slots = sourceSlots.get(slot.recordId)
      if (slots) slots.push(slot)
      else sourceSlots.set(slot.recordId, [slot])
    }
    return originals.map((record, index) => adapt(record,
      record.original.kind === 'native' ? record.original.item.contentParts : parts(sourceSlots.get(record.id) ?? []),
      undefined, undefined, sourceUsers?.[index]))
  }
  return { userFor, adaptOriginals, adaptEvent, records }
}

function conversationInputEntity<Event extends ConversationEventFacts>(record: AdaptedConversationRecord<Event>): AdaptedConversationInput<Event> | undefined {
  const primary = record.input, event = record.event
  if (!primary || !event) return
  return { ...primary, id: record.id,
    author: event.author.kind === 'system' ? { kind: 'unknown' as const } : event.author,
    ...(record.executionHostId ? { hostId: record.executionHostId } : {}), sourceHostId: record.sourceHostId ?? null,
    event, records: record.records! }
}

function adaptConversationTimeline<Event extends ConversationEventFacts>(input: ConversationProjectionInput & { routeHostId?: string },
  timeline: Omit<ConversationTimeline, 'events'> & { events: readonly Event[] }) {
  const { adaptOriginals, adaptEvent } = createConversationRecordAdapter(input, timeline, 'reading')
  const projected = timeline.events.map(adaptEvent)
  const inputEntities: AdaptedConversationInput<Event>[] = projected.flatMap(record => conversationInputEntity(record) ?? [])
  let originalRecords: AdaptedConversationRecord<Event>[] | undefined
  return {
    timeline, records: projected,
    get originalRecords() { return originalRecords ??= adaptOriginals(timeline.records, timeline.events) },
    inputs: inputEntities
  }
}

export function projectConversationRecords(input: ConversationProjectionInput & { routeHostId?: string }): AgentConversationRecord[] {
  return projectConversationReading(input).records
}

/** Same original content/author adapter as full reading; event versions are not computed or exposed. */
export function projectConversationSummary(input: ConversationProjectionInput & { routeHostId?: string }): AgentConversationSummary[] {
  const timeline = projectConversationEventFacts(input)
  const adapter = createConversationRecordAdapter(input, timeline, 'summary')
  return timeline.events.map(adapter.adaptEvent)
}

/** Unknown Host does not acquire a navigation identity or hide the recorded content. */
export function conversationItemRef(record: Pick<AgentConversationRecord, 'agentSessionId' | 'executionHostId' | 'sourceHostId' | 'source'>): ConversationItemRef | null {
  const hostId = record.sourceHostId === undefined ? record.executionHostId : record.sourceHostId
  return hostId
    ? { hostId, agentSessionId: record.agentSessionId, source: { ...record.source } }
    : null
}

export { parseAgentSessionHistoryReadPage, consumeJsonReadEntry, type JsonReadAssembly, type JsonReadEntry,
  type AgentSessionHistoryReadPage } from './session-history-read-codec.js'

export * from './conversation-changes.js'
export * from './conversation-questions.js'

export * from './conversation-landmarks.js'

export type { ConversationProjectionInput } from './conversation-timeline.js'
export type * from './conversation-stream.js'
export { conversationValuesEqual, conversationRevision, conversationContentRevision, conversationRecordId, conversationInvocationId,
  conversationRecordRelations, conversationRecordRole, conversationRecordAuthor, conversationEventAuthor,
  conversationSourceKey, conversationTailComesAfter, conversationInvocationFacts, conversationInvocationMembers,
  conversationSameEventTarget, conversationEventCoalesces, conversationOriginalInput, conversationInputKey, conversationInputIdentity, conversationInputWitnessTurn, conversationInputWitnessKey,
  conversationNativeInputWitness, conversationInputAdoptionEdges, mergeConversationInputAdoptionContexts, conversationRecordAnchors,
  projectConversationStream, conversationCoverageWithDiagnostics, isCapturedProcessDetailGap } from './conversation-stream.js'
export { projectConversationTimeline } from './conversation-timeline.js'
export * from './conversation-author.js'

/** Visible prose from the main speaker of this exact native turn, including public progress. */
export function isReadableMainTurnReply(record: AgentConversationRecord, source: AgentSessionHistorySource, turnId: string): boolean {
  return record.source.kind === 'native' && record.source.providerId === source.providerId &&
    record.source.nativeSessionId === source.nativeSessionId && record.original.kind === 'native' &&
    record.original.item.turnId === turnId && record.kind === 'assistant-message' &&
    record.role === 'message' && record.author?.kind === 'agent' && record.author.agentSessionId === record.agentSessionId &&
    !record.original.item.collaboration && record.contentParts.some(part => isPublicReplyText(part) && /\S/u.test(sessionHistoryTextForReading(part)))
}

/** Only original Provider final/completed facts qualify a completed native reply. */
export function completedNativeReply(item: AgentSessionHistoryItem): boolean {
  return item.kind === 'assistant-message' && item.messagePhase !== 'progress'
    && (item.messagePhase === 'final' || item.completedAt !== undefined)
}

export { isCompleteConversationRecord } from './conversation-process-detail.js'

export type { ConversationProcessGroup, ConversationGroupEntry, ConversationOutlineRow } from './conversation-outline.js'

/** This projection can be passed to another Agent. Missing eligibility is not public. */
export function publicFinalReplyText(record: AgentConversationRecord): string | undefined {
  if (record.original.kind !== 'native' || record.source.kind !== 'native') return
  const { turnId, messagePhase, questionRequest, turnOutcome } = record.original.item
  if (!turnId || messagePhase !== 'final' || questionRequest || turnOutcome && turnOutcome.status !== 'completed' ||
      !isReadableMainTurnReply(record, record.source, turnId)) return
  const text = record.contentParts.flatMap(part => isPublicReplyText(part) && part.contentEligibility === 'public'
    ? [sessionHistoryTextForReading(part)] : []).join('\n')
  return text.trim() ? text : undefined
}

/** Read a previously confirmed location only. A changed body requires fresh input evidence. */
export function rereadConversationReply(records: readonly AgentConversationRecord[], ref: ConversationItemRef,
  revision: string): string | undefined {
  if (ref.source.kind !== 'native') return
  const id = conversationRecordId(ref)
  const matches = records.filter(record => {
    const original = conversationItemRef(record)
    return original && conversationRecordId(original) === id
  })
  if (matches.length !== 1) return
  const text = publicFinalReplyText(matches[0]!)
  return text && conversationRevision([ref, text]) === revision ? text : undefined
}

/**
 * Read-only projection of one original prompt in a qualified conversation window.
 * The optional result must come from that Session's exact submission inspection.
 * Neither a queue acknowledgement nor adjacency supplies a native turn.
 */
export function conversationPromptReply(records: readonly AgentConversationRecord[], key: AgentPromptInputKey, result?: AgentPromptNativeResult) {
  return conversationPromptReplies(records, key.agentSessionId)(key, result)
}

/** Prepare one Session's adoption evidence once per accepted window. Each
 * lookup still requires its own original input key and optional receipt. */
export function conversationPromptReplies(records: readonly AgentConversationRecord[], agentSessionId: string) {
  const window = promptReplyWindow(records, agentSessionId)
  return (key: AgentPromptInputKey, result?: AgentPromptNativeResult) => {
    if (key.kind !== 'prompt' || key.agentSessionId !== agentSessionId) return { state: 'unknown' } as const
    return matchPromptReply(window, key, result)
  }
}

function promptReplyWindow(records: readonly AgentConversationRecord[], agentSessionId: string) {
  const session = records.filter(record => record.agentSessionId === agentSessionId)
  const host = session[0]?.sourceHostId
  if (session.some(record => record.sourceHostId !== host)) return
  const groups = session.map(record => ({ records: record.records ?? [], context: record.event?.inputAdoption }))
  const originals = groups.flatMap(group => group.records)
  const facts = conversationInputAdoptionEdges(originals, mergeConversationInputAdoptionContexts(groups))
  return { session, host, originals, facts }
}

function matchPromptReply(window: ReturnType<typeof promptReplyWindow>, key: AgentPromptInputKey, result?: AgentPromptNativeResult) {
  if (!window) return { state: 'ambiguous' } as const
  const { session, host, originals, facts } = window
  const identity = host && conversationInputIdentity(host, key)
  const witness = identity ? facts.byKey.get(identity)?.[0] : undefined
  if (identity && (facts.ambiguous.has(identity) || facts.unconfirmedKeys.has(identity) || witness?.contentDiffers)) {
    return { state: 'ambiguous' } as const
  }
  const terminal = result && 'nativeTurnId' in result && result.promptSubmissionId === agentPromptInputId(key) &&
    result.run.runId === key.expectedRun.runId ? result : undefined
  // A text-message witness identifies an adopted record, not a turn. Use the turn
  // only on that exact native original, including when grouped under a capture.
  let adoptedTurn: string | undefined
  if (witness?.textMessage) {
    const id = conversationRecordId(witness.record)
    const input = originals.find(record => record.id === id && record.revision === witness.recordRevision)
    if (input?.original.kind === 'native' && input.original.item.kind === 'user-message' &&
        conversationInputKey(input) === identity) adoptedTurn = input.original.item.turnId
  }
  const turn = witness?.turnId ?? adoptedTurn ?? terminal?.nativeTurnId
  if (!turn) return { state: 'unknown' } as const
  const anchor = witness?.record.source
  const sourceId = anchor?.kind === 'native' ? nativeInputSourceId(anchor) : terminal?.sourceId
  if (terminal && (terminal.nativeTurnId !== turn || terminal.sourceId !== sourceId ||
      anchor?.kind === 'native' && anchor.nativeSessionId !== terminal.nativeSessionId)) return { state: 'ambiguous' } as const
  if (terminal?.state === 'failed' || terminal?.state === 'interrupted') return { state: terminal.state } as const
  if (!host) return { state: 'unknown' } as const

  const sameTurn = session.filter(record => record.original.kind === 'native' && record.original.item.turnId === turn &&
    record.source.kind === 'native' && nativeInputSourceId(record.source) === sourceId &&
    (!terminal || record.source.nativeSessionId === terminal.nativeSessionId))
  const other = facts.witnesses.some(fact => fact.turnId === turn && fact.record.hostId === host &&
    fact.record.agentSessionId === key.agentSessionId && fact.record.source.kind === 'native' &&
    nativeInputSourceId(fact.record.source) === sourceId && conversationInputWitnessKey(fact) !== identity)
  // A coalesced user message can be headed by the captured input. Count its
  // native original too, or two different inputs could claim the same reply.
  const inputs = new Set<string>()
  for (const record of originals) {
    if (record.original.kind === 'native' && record.original.item.kind === 'user-message' &&
        record.original.item.turnId === turn && record.reference?.source.kind === 'native' &&
        nativeInputSourceId(record.reference.source) === sourceId) inputs.add(record.id)
  }
  if (other || inputs.size > 1 || sameTurn.filter(record => record.kind === 'user-message').length > 1 ||
      sameTurn.some(record => record.event?.inputAdoption?.unconfirmed || record.event?.diagnostics?.some(d =>
        d.code === 'CONVERSATION_INPUT_ADOPTION_AMBIGUOUS' || d.code === 'CONVERSATION_INPUT_ADOPTION_UNCONFIRMED'))) {
    return { state: 'ambiguous' } as const
  }
  // A terminal receipt may precede its history, or this page may cover another turn.
  if (!sameTurn.length) return { state: 'unknown' } as const
  const outcomes = new Set(sameTurn.flatMap(record => record.original.kind === 'native' && record.original.item.turnOutcome
    ? [record.original.item.turnOutcome.status] : []))
  if (terminal) outcomes.add(terminal.state)
  if (outcomes.size > 1) return { state: 'ambiguous' } as const
  if (outcomes.has('failed')) return { state: 'failed' } as const
  if (outcomes.has('interrupted')) return { state: 'interrupted' } as const

  const replies = sameTurn.filter(record => record.source.kind === 'native' && isReadableMainTurnReply(record, record.source, turn))
  const final = replies.filter(record => record.original.kind === 'native' && record.original.item.messagePhase === 'final' &&
    !record.original.item.questionRequest)
  if (final.length > 1) return { state: 'ambiguous' } as const
  const reply = final[0]
  if (reply?.source.kind === 'native') {
    const text = publicFinalReplyText(reply)
    if (text) return { state: 'reply', source: reply.source, text, turnId: turn } as const
  }
  return { state: outcomes.size || reply ? 'no-answer' : replies.length ? 'progress' : 'waiting' } as const
}
