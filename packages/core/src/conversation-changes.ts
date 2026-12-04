import { acceptedSnapshots } from './conversation-window-ownership.js'
import { isConversationOutlinePeer, type ConversationGroupEntry, type ConversationOutlineRow } from './conversation-outline.js'
import { conversationProcessWitness, deferConversationProcessRecord, isCompleteConversationRecord, type ConversationDeferredRecord, type ConversationReadRecord } from './conversation-process-detail.js'
export { isCompleteConversationRecord } from './conversation-process-detail.js'
export type { ConversationProcessPart, ConversationProcessHeader, ConversationDeferredRecord, ConversationReadRecord } from './conversation-process-detail.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { normalizeSessionHistoryPage } from './session-history.js'
import { normalizeAgentTimelineItem } from './session-timeline.js'
import { parseConversationProvenance } from './conversation-provenance.js'
import { conversationRecordId, conversationRevision, conversationValuesEqual, conversationRecordRole, conversationEventAuthor, conversationEventPrimary, conversationSourceKey, conversationInvocationMembers, conversationRecordRelations, conversationSameEventTarget, conversationRecordAnchors, conversationEventCoalesces, conversationInputAdoptionEdges, mergeConversationInputAdoptionContexts, conversationNativeInputWitness, conversationInputKey, isCapturedProcessDetailGap, withinConversationGapBudget,
  type ConversationEvent, type ConversationSourceRecord, type ConversationSourceRef, type ConversationSourceCoverage, type ConversationTimeline } from './conversation-stream.js'
import { parseNativeConversationCheckpoint, parseConversationRef, type NativeConversationCheckpoint } from './session-history-changes.js'
import type { ConversationRef, ConversationItemRef } from './conversation.js'
import { consumeJsonReadEntry, type JsonReadAssembly, type JsonReadEntry } from './json-read-fragments.js'
import { validateAgentPromptInputKey } from './agent-prompt-condition.js'
import { parseAgentInputJournalCut } from './agent-input-conversation.js'
export { parseConversationRef } from './session-history-changes.js'
export * from './session-history-changes.js'

export const CONVERSATION_DEFAULT_READ_BYTES = 64 * 1024
export const CONVERSATION_MAX_READ_BYTES = 4 * 1024 * 1024
export const CONVERSATION_MAX_UNIT_BYTES = 32 * 1024 * 1024
export const CONVERSATION_MAX_WINDOW_RECORDS = 1200
export const CONVERSATION_VIEW_UPDATE_PREFIX = 'conversation-view-updates-v1:'
export const CONVERSATION_VIEW_RANGE_PREFIX = 'conversation-view-updates-v2:'
export const CONVERSATION_OPEN_PREFIX = 'conversation-open:'
const RELATIVE_VIEW_PREFIX = 'relative:'
/** Only the published transport marker is inspected. The signed body stays opaque. */
export function conversationViewUpdatePrefix(token: string | null | undefined) {
  if (token?.startsWith(CONVERSATION_VIEW_RANGE_PREFIX)) return CONVERSATION_VIEW_RANGE_PREFIX
  if (token?.startsWith(CONVERSATION_VIEW_UPDATE_PREFIX)) return CONVERSATION_VIEW_UPDATE_PREFIX
}
/** An initial request or signed child/retry cursor creates a separate window.
 * An exact location inside an outline opens a child even with its parent view. */
export function opensConversationView(input: ConversationTimelineReadInput | ConversationChangesInput): boolean {
  return input.view !== undefined ? 'record' in input && input.record !== undefined
    : input.cursor === undefined || input.cursor.startsWith(CONVERSATION_OPEN_PREFIX)
}
export function conversationViewSupportsUpdates(view: string | null | undefined): boolean {
  return conversationViewUpdatePrefix(view) !== undefined
}
/** Request a relative representation on this read only. Keep the accepted token for watch and release. */
export function requestRelativeConversationView(view: string): string {
  return conversationViewSupportsUpdates(view) ? RELATIVE_VIEW_PREFIX + view : view
}
export function originalRelativeConversationView(view: string | undefined): string | undefined {
  return view?.startsWith(RELATIVE_VIEW_PREFIX) ? view.slice(RELATIVE_VIEW_PREFIX.length) : undefined
}
export type ConversationScope = { sources: readonly ConversationSourceRef[] }
export type ConversationFrontier = ConversationRef & { scope: ConversationScope; inputProjection?: 'committed'; cuts: readonly (
  | { kind: 'native'; checkpoint: NativeConversationCheckpoint }
  | { kind: 'captured'; epoch: string; sequence: number; inputJournal?: import('./agent-input-conversation.js').AgentInputJournalCut }
)[] }
export type ConversationCheckpoint = ConversationRef & { sourceHostId: string; frontier: ConversationFrontier }
function cutMatchesSource(cut: ConversationFrontier['cuts'][number], source: ConversationSourceRef): boolean {
  return cut.kind === 'native'
    ? source.kind === 'native' && cut.checkpoint.source.providerId === source.providerId && cut.checkpoint.source.nativeSessionId === source.nativeSessionId
    : source.kind === 'captured' && cut.epoch === source.epoch
}
export function conversationFrontierHasSource(frontier: ConversationFrontier, source: ConversationSourceRef): boolean {
  return frontier.cuts.some(cut => cutMatchesSource(cut, source))
}
export type ConversationVersionedAnchor = { record: ConversationItemRef; revision: string; frontier: ConversationCheckpoint }
export type ConversationTimelineReadInput = ConversationRef & { limit?: number; cursor?: string; maxBytes?: number; record?: ConversationItemRef; anchor?: ConversationVersionedAnchor; view?: string; nativeSource?: { providerId: string; nativeSessionId: string };
  /** Use ordinary Provider capacity for this request only. Not part of the reading position. */
  background?: true
  /** An adjacent expansion must retain every accepted contribution or leave the original view unchanged. */
  preserveCurrent?: boolean; retainLatest?: true; processDetails?: 'deferred' | 'outline'; inputProjection?: 'committed' }
export type ConversationUnit = { event: ConversationEvent; records: readonly ConversationReadRecord[] }
export type ConversationBaseRange = { kind: 'base'; from: number; count: number }
/** The route wraps a group's capability outside the hashed JSON bytes. */
type ConversationReadEntry = Extract<JsonReadEntry<ConversationUnit>, { kind: 'item' }> |
  (Extract<JsonReadEntry<ConversationUnit>, { kind: 'fragment' }> & { groupRead?: string })
export type ConversationUnitEntry = ConversationReadEntry | ConversationBaseRange | ConversationGroupEntry
export type ConversationRelativeUpdate = { kind: 'relative'; base: { id: string; revision: number } }
export type ConversationWindowBoundary = { record: ConversationItemRef; revision: string }
/** One backend-owned window transaction. Relative entries reconstruct its complete replacement. */
export type ConversationReadWindow = { id: string; revision: number; itemCount: number; complete: boolean;
  view: string | null; replay: string; checkpoint: ConversationCheckpoint; group?: { id: string; revision: string; count: number; offset: number }; anchor?: ConversationVersionedAnchor;
  outside: { older: ConversationWindowBoundary | null; newer: ConversationWindowBoundary | null };
  navigation: { older: string | null; newer: string | null; latest?: string; available?: { older: string | null; newer: string | null } } }
export type AgentConversationReadPage = ConversationRef & { sourceHostId: string; scope: ConversationScope; coverage: readonly ConversationSourceCoverage[];
  order: ConversationTimeline['order'] & { direction: 'newest-first' }; items: readonly ConversationUnitEntry[]; nextCursor: string | null; budgetBytes: number; window: ConversationReadWindow;
  processDetails?: 'deferred' | 'outline'; update?: 'unchanged' | ConversationRelativeUpdate }
export type ConversationCheckpointPage = ConversationRef & { sourceHostId: string; scope: ConversationScope; checkpoint: ConversationCheckpoint; coverage: readonly ConversationSourceCoverage[] }
/** Native position only; captured sources retain their current independent cut. Reading grants no sharing authority. */
export type ConversationCheckpointInput = ConversationRef & { nativePosition?: 'beginning'; nativeSnapshot?: 'scope' | 'range'; nativeSource?: { providerId: string; nativeSessionId: string } }
export type ConversationChangesInput = ConversationRef & { checkpoint: ConversationCheckpoint; through?: ConversationCheckpoint; recover?: ConversationCheckpoint; source?: ConversationSourceRef; refreshSources?: true; limit?: number; maxBytes?: number; cursor?: string; view?: string; processDetails?: 'deferred' | 'outline'; inputProjection?: 'committed' }
export type ConversationChangesPage = AgentConversationReadPage & { checkpoint: ConversationCheckpoint; more: boolean; nativeRecoveryRange?: { from: NativeConversationCheckpoint; through: NativeConversationCheckpoint } }
export type ConversationWatchInput = ConversationRef & { view?: string; inputProjection?: 'committed' }
export type ConversationViewReleaseInput = ConversationRef & { view: string }
export type ConversationViewReleaseResult = ConversationRef & { sourceHostId: string; viewId: string; released: boolean }
export type ConversationWatchOpening = ConversationRef & { sourceHostId: string; scope: ConversationScope; coverage: readonly ConversationSourceCoverage[] }
/** A view's pending original page can now be joined. This wakeup is independent of later source changes. */
export const CONVERSATION_SOURCE_OPENING_READY = 'AGENT_CONVERSATION_SOURCE_OPENING_READY'
/** The same native observation reported a real change after reporting unavailability. */
export const CONVERSATION_NATIVE_OBSERVATION_RESUMED = 'AGENT_CONVERSATION_NATIVE_OBSERVATION_RESUMED'
/** No native page was started and the original adjacent cursor remains usable. */
export const CONVERSATION_BACKGROUND_DEFERRED = 'AGENT_CONVERSATION_BACKGROUND_DEFERRED'
export type ConversationObservation = ConversationRef & { sourceHostId: string; source: ConversationSourceRef; kind: 'invalidated' | 'unavailable'; code?: string; message?: string }
export type ConversationObservationHandle = ConversationWatchOpening & { closed: AbortSignal; dispose(): void }
/** Cancellation owns this read lease, never the original Agent or its source namespace. */
export type ConversationReadOptions = { signal?: AbortSignal }
export type ConversationWindowSnapshot = Omit<AgentConversationReadPage, 'items' | 'update'> & { units: readonly ConversationUnit[]; outline?: readonly ConversationOutlineRow[] }
export type ConversationWindowAssembly = { scopeKey: string; windowId: string; revision: number; itemCount: number;
  detailGaps?: ConversationSourceCoverage['gaps']; units: readonly ConversationUnit[]; outline?: readonly ConversationOutlineRow[]; bytes: number; eventIds: ReadonlySet<string>; recordIds: ReadonlySet<string>; fragment?: JsonReadAssembly }

// Exact immutable responses own their validation without retaining pages or
// adding wire-visible properties. Copies and completed fragments remain strict.
const parsedPages = new WeakSet<object>()
const unitSizes = new WeakMap<ConversationUnit | ConversationGroupEntry, number>()
function ownsParsedPage(page: unknown): page is AgentConversationReadPage {
  return page !== null && typeof page === 'object' && parsedPages.has(page)
}
function immutablePageValue<T>(value: T): T {
  // Copy before freezing: strict DTO normalization may retain nested source values.
  // A parser must not freeze its caller's original input as a side effect.
  if (Array.isArray(value)) return Object.freeze(value.map(immutablePageValue)) as T
  if (value && typeof value === 'object') return Object.freeze(Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, immutablePageValue(item)]))) as T
  return value
}
function ownParsedPage<T extends AgentConversationReadPage>(page: T, original?: AgentConversationReadPage): T {
  const retainItems = ownsParsedPage(original) && page.items === original.items
  const owned = Object.fromEntries(Object.entries(page).map(([key, value]) =>
    [key, key === 'items' && retainItems ? value : immutablePageValue(value)])) as T
  parsedPages.add(owned)
  return Object.freeze(owned)
}

/** Reuse only exact immutable items owned by this page; copies and assembled fragments remain strict. */
export function parseConversationUnitsForPage(values: readonly ConversationUnit[], page: AgentConversationReadPage): ConversationUnit[] {
  const ownedItems = new Set(ownsParsedPage(page) ? page.items.flatMap(entry => entry.kind === 'item' ? [entry.item] : []) : [])
  const ref = { hostId: page.sourceHostId, agentSessionId: page.agentSessionId }
  return values.map(unit => ownedItems.has(unit) ? unit : parseConversationUnit(unit, ref, page.scope))
}

/** Wire assembly only. Semantic accumulation and replacement belong to the backend Reader. */
export function consumeConversationWindowPage(page: AgentConversationReadPage, pending?: ConversationWindowAssembly, base?: ConversationWindowSnapshot):
  { kind: 'pending'; pending: ConversationWindowAssembly } | { kind: 'complete'; snapshot: ConversationWindowSnapshot } {
  if ('update' in page && page.update === 'unchanged') {
    if (!base || pending || page.items.length || !page.window.complete || !page.window.view || page.nextCursor !== null || page.window.anchor || base.window.anchor ||
        page.hostId !== base.hostId || page.sourceHostId !== base.sourceHostId || page.agentSessionId !== base.agentSessionId ||
        page.processDetails !== base.processDetails || page.window.view !== base.window.view || page.window.id !== base.window.id ||
        page.window.revision !== base.window.revision || page.window.itemCount !== base.window.itemCount ||
        !same(page.scope, base.scope) || !same(page.window.checkpoint, base.window.checkpoint) || !same(page.order, base.order) ||
        !same(page.window.navigation, base.window.navigation) || !same(page.window.outside, base.window.outside) || !same(page.coverage, base.coverage))
      return bad('The unchanged conversation receipt does not match the accepted window.')
    return { kind: 'complete', snapshot: base }
  }
  const acceptedScope = page.scope
  const validated = ownsParsedPage(page)
  const relative = typeof page.update === 'object' ? page.update : undefined
  if (relative && (!base || !acceptedSnapshots.has(base) || page.window.id !== base.window.id || relative.base.id !== base.window.id ||
      relative.base.revision !== base.window.revision || page.window.revision <= base.window.revision ||
      page.hostId !== base.hostId || page.sourceHostId !== base.sourceHostId || page.agentSessionId !== base.agentSessionId ||
      page.processDetails !== base.processDetails || page.window.anchor || base.window.anchor || !same(page.scope, base.scope) &&
        !(same(page.scope, page.window.checkpoint.frontier.scope) &&
          conversationOpeningRefinesScope(base.window.checkpoint.frontier, page.window.checkpoint.frontier, page.window.complete))))
    return bad('Relative conversation data requires its exact accepted window. Read the complete original window to recover.', 'AGENT_CONVERSATION_BASE_MISMATCH')
  const scopeKey = JSON.stringify([page.hostId, page.sourceHostId, page.agentSessionId, page.scope, page.window.anchor, page.window.group, page.processDetails, relative])
  if (pending && (pending.scopeKey !== scopeKey || pending.windowId !== page.window.id || pending.revision !== page.window.revision || pending.itemCount !== page.window.itemCount)) return bad('A window fragment belongs to another original scope or revision.')
  const units = [...(pending?.units ?? [])]
  const outline = page.processDetails === 'outline' ? [...pending?.outline ?? []] : undefined
  const groupIds = new Set(outline?.flatMap(row => row.kind === 'group' ? [row.group.id] : []))
  let hiddenRecords = outline?.reduce((n, row) => n + (row.kind === 'group' ? row.group.recordCount : 0), 0) ?? 0
  const eventIds = new Set(pending?.eventIds), recordIds = new Set(pending?.recordIds)
  let fragment = pending?.fragment, length = pending?.bytes ?? 0
  const append = (unit: ConversationUnit, size: number) => {
    if (eventIds.has(unit.event.id) || unit.records.some(record => recordIds.has(record.id))) return bad('The replacement window repeats an event or original contribution.')
    eventIds.add(unit.event.id)
    for (const record of unit.records) recordIds.add(record.id)
    units.push(unit); outline?.push({ kind: 'unit', unit })
    length += size
    if (recordIds.size + hiddenRecords > CONVERSATION_MAX_WINDOW_RECORDS || length > CONVERSATION_MAX_UNIT_BYTES || (outline ?? units).length > page.window.itemCount)
      return bad('The replacement window exceeds its original bounded inventory.')
  }
  const appendGroup = (entry: ConversationGroupEntry) => {
    if (!outline || fragment || groupIds.has(entry.group.id)) return bad('Unexpected or repeated conversation group.')
    const retained = unitSizes.get(entry)
    const size = retained ?? bytes(entry)
    if (retained === undefined) unitSizes.set(entry, size)
    groupIds.add(entry.group.id); hiddenRecords += entry.group.recordCount; length += size
    if (hiddenRecords + recordIds.size > CONVERSATION_MAX_WINDOW_RECORDS || length > CONVERSATION_MAX_UNIT_BYTES || outline.length >= page.window.itemCount) return bad()
    outline.push(entry)
  }
  for (const entry of page.items) {
    if (entry.kind === 'group') {
      appendGroup(validated ? entry : immutablePageValue(parseGroupEntry(entry, acceptedScope)))
      continue
    }
    if (entry.kind === 'base') {
      const { from, count } = entry
      if (!relative || !base || fragment || !Number.isSafeInteger(from) || !Number.isSafeInteger(count) ||
          from < 0 || count < 1 || from + count > (base.outline ?? base.units).length) return bad('The base range exceeds its accepted window.')
      for (let index = from; index < from + count; index++) {
        const row = base.outline?.[index]
        if (row?.kind === 'group') { appendGroup(row); continue }
        const unit = row?.unit ?? base.units[index]!
        append(unit, unitSizes.get(unit)!)
      }
      continue
    }
    const groupRead = entry.kind === 'fragment' ? entry.groupRead : undefined
    const consumed = consumeJsonReadEntry({ entry, scopeKey: JSON.stringify([scopeKey, page.window.id, page.window.revision, groupRead]), ...(fragment ? { pending: fragment } : {}), maxTotalBytes: CONVERSATION_MAX_UNIT_BYTES })
    if (consumed.kind === 'pending') { fragment = consumed.pending; continue }
    if (entry.kind === 'fragment' && groupRead !== undefined) {
      const data = rpcRecord(consumed.value)
      if (!outline || data.id !== entry.itemId || data.read !== undefined) return bad('The group fragment changed its original identity.')
      fragment = undefined
      appendGroup(immutablePageValue(parseGroupEntry({ kind: 'group', group: { ...data, read: groupRead } }, acceptedScope)))
      continue
    }
    const unit = validated && entry.kind === 'item' ? entry.item
      : immutablePageValue(parseConversationUnit(consumed.value, { hostId: page.sourceHostId, agentSessionId: page.agentSessionId }, page.scope))
    if (page.processDetails === undefined && unit.records.some(record => !isCompleteConversationRecord(record))) return bad('Deferred process body was not requested.')
    if (entry.kind === 'fragment' && entry.itemId !== unit.event.id) return bad('The original event fragment changed identity.')
    const size = bytes(unit)
    unitSizes.set(unit, size)
    append(unit, size)
    fragment = undefined
  }
  // An oversized captured diagnostic inventory travels on intermediate empty-item
  // pages of this same frame. The terminal page retains the ordinary source gaps.
  const detailChunk = !page.window.complete && !page.items.length
    ? page.coverage.find(source => source.source.kind === 'captured')?.gaps : undefined
  let detailGaps = pending?.detailGaps
  if (detailChunk?.length && detailChunk.every(isCapturedProcessDetailGap)) {
    detailGaps = [...detailGaps ?? [], ...detailChunk]
    if (detailGaps.length > CONVERSATION_MAX_WINDOW_RECORDS || bytes(detailGaps) > CONVERSATION_MAX_UNIT_BYTES) return bad('The selected detail references exceed the bounded window.')
  }
  if (!page.window.complete) {
    if (!page.nextCursor) return bad('An incomplete window has no exact continuation.')
    return { kind: 'pending', pending: { scopeKey, windowId: page.window.id, revision: page.window.revision, itemCount: page.window.itemCount, units, ...(detailGaps ? { detailGaps } : {}), ...(outline ? { outline } : {}), bytes: length, eventIds, recordIds, ...(fragment ? { fragment } : {}) } }
  }
  if (fragment || (outline ?? units).length !== page.window.itemCount || !page.window.view) return bad('The replacement window is incomplete.')
  if (page.window.group && units.some(unit => unit.event.role !== 'process' || unit.records.length !== 1 || unit.records[0]!.original.kind !== 'deferred'))
    return bad('The group page contains different originals from its selected steps.')
  if (page.window.anchor && units.flatMap(unit => unit.records).some(record => !same(record.reference, page.window.anchor!.record) || record.revision !== page.window.anchor!.revision)) return bad('The exact-anchor window contains another original record or version.')
  if (outline) {
    for (let i = 0; i < outline.length; i++) {
      const row = outline[i]!
      if (row.kind !== 'group') continue
      for (const [index, peer] of (row.group.peers ?? []).entries()) {
        const position = outline[i - index - 1]
        if (position?.kind !== 'unit' || position.unit.event.id !== peer.eventId || !isConversationOutlinePeer(position.unit))
          return bad('A group placement does not match its visible original event.')
      }
    }
  }
  const originals = units.flatMap(unit => unit.records).filter(isCompleteConversationRecord)
  const adoption = conversationInputAdoptionEdges(originals, mergeConversationInputAdoptionContexts(units.map(unit => ({ records: unit.records.filter(isCompleteConversationRecord), context: unit.event.inputAdoption }))))
  for (const unit of units) for (const record of unit.records) if (isCompleteConversationRecord(record) && record.original.kind === 'captured' && conversationInputKey(record) && !record.original.item.conversation?.sameEvent) {
    const target = adoption.targets.get(record.id), actual = unit.event.relations.find(relation => relation.kind === 'same-event' && conversationRecordId(relation.from) === record.id)
    if (target ? !actual || actual.kind !== 'same-event' || !same(target, actual.to) : actual !== undefined) return bad('Native adoption contradicts the complete accepted window or its retained counterevidence.')
  }
  const { items: _items, update: _update, ...envelope } = page
  if (detailGaps) envelope.coverage = envelope.coverage.map(source => source.source.kind === 'captured'
    ? immutablePageValue({ ...source, gaps: [...detailGaps, ...source.gaps] }) : source)
  const snapshot = Object.freeze({ ...(validated ? envelope : immutablePageValue(envelope)), units: Object.freeze(units), ...(outline ? { outline: Object.freeze(outline.map(row => Object.freeze(row))) } : {}) })
  const projected = relative && base && acceptedSnapshots.get(base)?.projected
  acceptedSnapshots.set(snapshot, projected ? { base: projected } : {})
  return { kind: 'complete', snapshot }
}

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength
const outlineUnitOverhead = bytes({ kind: 'unit', unit: null }) - bytes(null)

/** UTF-8 JSON size of the assembled snapshot, not the (possibly relative) wire page. */
export function conversationWindowSnapshotBytes(snapshot: ConversationWindowSnapshot): number {
  if (!acceptedSnapshots.has(snapshot)) return bytes(snapshot)
  const { units, outline } = snapshot
  // Empty arrays include both brackets. Count each occurrence, including a
  // visible unit's second occurrence in the outline, without encoding its body.
  let size = bytes({ ...snapshot, units: [], outline: outline ? [] : undefined })
  size += Math.max(0, units.length - 1) + Math.max(0, (outline?.length ?? 0) - 1)
  for (const unit of units) size += unitSizes.get(unit) ?? bytes(unit)
  for (const row of outline ?? []) {
    size += row.kind === 'unit' ? outlineUnitOverhead + (unitSizes.get(row.unit) ?? bytes(row.unit))
      : unitSizes.get(row) ?? bytes(row)
  }
  return size
}

const bad = (message = 'Conversation data changed scope, version or shape.', code = 'CONTROL_PROTOCOL_ERROR'): never => { throw new AgentMuxError(message, code) }
function text(value: unknown, maximum = 16_384): string {
  if (typeof value !== 'string' || !value || /[\0\r\n]/u.test(value) || new TextEncoder().encode(value).length > maximum) return bad()
  return value
}
function message(value: unknown): string {
  if (typeof value !== 'string' || !value || value.includes('\0') || new TextEncoder().encode(value).length > 65_536) return bad()
  return value
}
function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || Number(value) < min || Number(value) > max) return bad()
  return Number(value)
}
function same(a: unknown, b: unknown): boolean { return conversationValuesEqual(a, b) }
export function parseConversationSource(value: unknown): ConversationSourceRef {
  const p = rpcRecord(value, ['kind', 'providerId', 'nativeSessionId', 'epoch'], 'CONTROL_PROTOCOL_ERROR')
  if (p.kind === 'native') {
    if (p.epoch !== undefined) return bad()
    return { kind: 'native', providerId: text(p.providerId), nativeSessionId: text(p.nativeSessionId) }
  }
  if (p.kind === 'native-unavailable') {
    if (p.epoch !== undefined || p.nativeSessionId !== undefined) return bad()
    return { kind: 'native-unavailable', providerId: text(p.providerId) }
  }
  if (p.kind !== 'captured' || p.providerId !== undefined || p.nativeSessionId !== undefined) return bad()
  return { kind: 'captured', ...(p.epoch === undefined ? {} : { epoch: text(p.epoch) }) }
}
function scope(value: unknown): ConversationScope {
  const p = rpcRecord(value, ['sources'], 'CONTROL_PROTOCOL_ERROR')
  if (!Array.isArray(p.sources) || p.sources.length > 16) return bad()
  const sources = p.sources.map(parseConversationSource)
  if (new Set(sources.map(conversationSourceKey)).size !== sources.length) return bad()
  return { sources }
}
export function parseConversationCheckpointInput(value: unknown): ConversationCheckpointInput {
  const p = rpcRecord(value, ['hostId', 'agentSessionId', 'nativePosition', 'nativeSnapshot', 'nativeSource'])
  const ref = parseConversationRef({ hostId: p.hostId, agentSessionId: p.agentSessionId })
  if (p.nativePosition !== undefined && p.nativePosition !== 'beginning') return bad('Native checkpoint position must be beginning when supplied.', 'INVALID_CONTROL_REQUEST')
  if (p.nativeSnapshot !== undefined && p.nativeSnapshot !== 'scope' && p.nativeSnapshot !== 'range') return bad('Native snapshot must be scope or range.', 'INVALID_CONTROL_REQUEST')
  const source = p.nativeSource === undefined ? undefined : rpcRecord(p.nativeSource, ['providerId', 'nativeSessionId'])
  return { ...ref, ...(source ? { nativeSource: { providerId: text(source.providerId), nativeSessionId: text(source.nativeSessionId) } } : {}), ...(p.nativePosition === undefined ? {} : { nativePosition: 'beginning' as const }), ...(p.nativeSnapshot === undefined ? {} : { nativeSnapshot: p.nativeSnapshot as 'scope' | 'range' }) }
}
export function parseConversationFrontier(value: unknown, expected?: ConversationRef): ConversationFrontier {
  const p = rpcRecord(value, ['hostId', 'agentSessionId', 'scope', 'cuts', 'inputProjection'], 'CONTROL_PROTOCOL_ERROR')
  const ref = parseConversationRef({ hostId: p.hostId, agentSessionId: p.agentSessionId }), accepted = scope(p.scope)
  if (expected && (ref.hostId !== expected.hostId || ref.agentSessionId !== expected.agentSessionId) || !Array.isArray(p.cuts) || p.cuts.length > accepted.sources.length) return bad()
  if (p.inputProjection !== undefined && p.inputProjection !== 'committed') return bad()
  const seen = new Set<string>()
  const cuts = p.cuts.map(value => {
    const cut = rpcRecord(value, ['kind', 'checkpoint', 'epoch', 'sequence', 'inputJournal'], 'CONTROL_PROTOCOL_ERROR')
    let result: ConversationFrontier['cuts'][number], source: ConversationSourceRef
    if (cut.kind === 'native') {
      if (cut.epoch !== undefined || cut.sequence !== undefined || cut.inputJournal !== undefined) return bad()
      const checkpoint = parseNativeConversationCheckpoint(cut.checkpoint)
      if (checkpoint.agentSessionId !== ref.agentSessionId) return bad()
      source = { kind: 'native', ...checkpoint.source }; result = { kind: 'native', checkpoint }
    } else {
      if (cut.kind !== 'captured' || cut.checkpoint !== undefined || p.inputProjection === 'committed' && cut.inputJournal !== undefined) return bad()
      const epoch = text(cut.epoch), sequence = integer(cut.sequence)
      source = { kind: 'captured', epoch }; result = { kind: 'captured', epoch, sequence, ...(cut.inputJournal === undefined ? {} : { inputJournal: parseAgentInputJournalCut(cut.inputJournal) }) }
    }
    const key = conversationSourceKey(source)
    if (seen.has(key) || !accepted.sources.some(value => conversationSourceKey(value) === key)) return bad()
    seen.add(key); return result
  })
  return { ...ref, scope: accepted, cuts, ...(p.inputProjection === 'committed' ? { inputProjection: p.inputProjection } : {}) }
}
/** Route context wraps the original source frontier; it never rewrites source references. */
export function parseConversationCheckpoint(value: unknown, expected?: ConversationRef): ConversationCheckpoint {
  const p = rpcRecord(value, ['hostId', 'agentSessionId', 'sourceHostId', 'frontier'], 'CONTROL_PROTOCOL_ERROR')
  const target = parseConversationRef({ hostId: p.hostId, agentSessionId: p.agentSessionId }), sourceHostId = text(p.sourceHostId)
  if (expected && (target.hostId !== expected.hostId || target.agentSessionId !== expected.agentSessionId)) return bad()
  return { ...target, sourceHostId, frontier: parseConversationFrontier(p.frontier, { hostId: sourceHostId, agentSessionId: target.agentSessionId }) }
}
function itemRef(value: unknown, ref: ConversationRef, accepted?: ConversationScope): ConversationItemRef {
  const base = { hostId: ref.hostId, agentSessionId: ref.agentSessionId }
  const p = rpcRecord(value, ['hostId', 'agentSessionId', 'source'], 'CONTROL_PROTOCOL_ERROR')
  if (p.hostId !== ref.hostId || p.agentSessionId !== ref.agentSessionId) return bad()
  const s = rpcRecord(p.source, ['kind', 'providerId', 'nativeSessionId', 'recordId'], 'CONTROL_PROTOCOL_ERROR')
  const recordId = text(s.recordId)
  if (s.kind === 'native') {
    const source = { kind: 'native' as const, providerId: text(s.providerId), nativeSessionId: text(s.nativeSessionId), recordId }
    if (accepted && !accepted.sources.some(value => value.kind === 'native' && value.providerId === source.providerId && value.nativeSessionId === source.nativeSessionId)) return bad()
    return { ...base, source }
  }
  if (s.kind !== 'captured' || s.providerId !== undefined || s.nativeSessionId !== undefined || accepted && !accepted.sources.some(value => value.kind === 'captured' && value.epoch !== undefined)) return bad()
  return { ...base, source: { kind: 'captured', recordId } }
}
export function parseConversationVersionedAnchor(value: unknown, ref: ConversationRef): ConversationVersionedAnchor {
  const p = rpcRecord(value, ['record', 'revision', 'frontier'], 'CONTROL_PROTOCOL_ERROR'), frontier = parseConversationCheckpoint(p.frontier, ref)
  const revision = text(p.revision)
  if (!/^[a-f0-9]{64}$/u.test(revision)) return bad()
  return { record: itemRef(p.record, frontier.frontier, frontier.frontier.scope), revision, frontier }
}
function options(value: Record<string, unknown>): { limit?: number; maxBytes?: number; cursor?: string; view?: string; processDetails?: 'deferred' | 'outline' } {
  if (value.processDetails !== undefined && value.processDetails !== 'deferred' && value.processDetails !== 'outline') return bad('Unknown process detail representation.', 'INVALID_CONTROL_REQUEST')
  return { ...(value.processDetails === undefined ? {} : { processDetails: value.processDetails }), ...optionValues(value) }
}
function optionValues(value: Record<string, unknown>) {
  return { ...(value.limit === undefined ? {} : { limit: integer(value.limit, 1, 100) }),
    ...(value.maxBytes === undefined ? {} : { maxBytes: integer(value.maxBytes, 4096, CONVERSATION_MAX_READ_BYTES) }),
    ...(value.cursor === undefined ? {} : { cursor: text(value.cursor, 131_072) }),
    ...(value.view === undefined ? {} : { view: text(value.view, 131_072) }) }
}
export function parseConversationTimelineReadInput(value: unknown): ConversationTimelineReadInput {
  const p = rpcRecord(value, ['hostId', 'agentSessionId', 'limit', 'cursor', 'maxBytes', 'record', 'anchor', 'view', 'nativeSource', 'preserveCurrent', 'retainLatest', 'processDetails', 'inputProjection', 'background'])
  const ref = parseConversationRef({ hostId: p.hostId, agentSessionId: p.agentSessionId })
  if (p.background !== undefined && p.background !== true) return bad('Background reading accepts only true.', 'INVALID_CONTROL_REQUEST')
  const relative = typeof p.cursor === 'string' ? originalRelativeConversationView(p.cursor) : undefined
  if (relative !== undefined && (conversationViewUpdatePrefix(relative) !== CONVERSATION_VIEW_RANGE_PREFIX ||
      p.record !== undefined || p.anchor !== undefined || p.view !== undefined || p.nativeSource !== undefined))
    return bad('Relative navigation requires an advertised original adjacent cursor.', 'INVALID_CONTROL_REQUEST')
  const groupLocation = p.record !== undefined && p.view !== undefined && p.processDetails === 'deferred' && p.cursor === undefined
  if (p.processDetails !== undefined && !groupLocation && (p.record !== undefined || p.anchor !== undefined)) return bad('Exact original detail reads require complete records.')
  if (p.inputProjection !== undefined && (p.inputProjection !== 'committed' || p.record !== undefined && !groupLocation || p.anchor !== undefined))
    return bad('Committed input projection is available only to ordinary reading views.', 'INVALID_CONTROL_REQUEST')
  if (p.record !== undefined && (p.anchor !== undefined || p.view !== undefined && !groupLocation || p.nativeSource !== undefined)) return bad('An exact current record cannot be combined with another read mode.')
  if (p.preserveCurrent !== undefined && typeof p.preserveCurrent !== 'boolean') return bad('Window preservation must be a boolean.')
  if (p.preserveCurrent && (p.cursor === undefined || p.record !== undefined || p.anchor !== undefined || p.view !== undefined || p.nativeSource !== undefined)) return bad('Window preservation requires an original adjacent cursor and its wire continuations.')
  if (p.retainLatest !== undefined && (p.retainLatest !== true || p.anchor !== undefined || p.record !== undefined))
    return bad('Latest retention requires an ordinary reading window.')
  const record = p.record === undefined ? undefined : itemRef(p.record, { hostId: text(rpcRecord(p.record).hostId), agentSessionId: ref.agentSessionId })
  const native = p.nativeSource === undefined ? undefined : rpcRecord(p.nativeSource, ['providerId', 'nativeSessionId'])
  return { ...ref, ...options(p), ...(p.preserveCurrent === undefined ? {} : { preserveCurrent: p.preserveCurrent as boolean }), ...(record ? { record } : {}), ...(native ? { nativeSource: { providerId: text(native.providerId), nativeSessionId: text(native.nativeSessionId) } } : {}),
    ...(p.retainLatest === true ? { retainLatest: true } : {}),
    ...(p.background === true ? { background: true } : {}),
    ...(p.anchor === undefined ? {} : { anchor: parseConversationVersionedAnchor(p.anchor, ref) }), ...(p.inputProjection === 'committed' ? { inputProjection: p.inputProjection } : {}) }
}
export function parseConversationChangesInput(value: unknown): ConversationChangesInput {
  const p = rpcRecord(value, ['hostId', 'agentSessionId', 'checkpoint', 'through', 'recover', 'source', 'refreshSources', 'limit', 'cursor', 'maxBytes', 'view', 'processDetails', 'inputProjection'])
  const ref = parseConversationRef({ hostId: p.hostId, agentSessionId: p.agentSessionId })
  const checkpoint = parseConversationCheckpoint(p.checkpoint, ref)
  const originalView = typeof p.view === 'string' ? originalRelativeConversationView(p.view) : undefined
  if (originalView !== undefined && (!conversationViewSupportsUpdates(originalView) || p.through !== undefined || p.recover !== undefined))
    return bad('Relative updates require the advertised accepted view and an ordinary changes read.', 'INVALID_CONTROL_REQUEST')
  if (p.inputProjection !== undefined && (p.inputProjection !== 'committed' || p.through !== undefined || p.recover !== undefined || p.view === undefined))
    return bad('Committed input projection requires an existing ordinary reading view.', 'INVALID_CONTROL_REQUEST')
  if (p.refreshSources !== undefined && (p.refreshSources !== true || !originalView || p.source !== undefined || p.cursor !== undefined || checkpoint.frontier.cuts.length !== 2))
    return bad('Refresh both original sources only on the first request of a relative live window.', 'INVALID_CONTROL_REQUEST')
  const recover = p.recover === undefined ? undefined : parseConversationCheckpoint(p.recover, ref)
  const through = p.through === undefined ? undefined : parseConversationCheckpoint(p.through, ref)
  const source = p.source === undefined ? undefined : parseConversationSource(p.source)
  if (source && (!p.view || through || recover || !conversationFrontierHasSource(checkpoint.frontier, source)))
    return bad('A source-specific read must advance one original cut in its accepted live view.', 'INVALID_CONTROL_REQUEST')
  if (recover?.frontier.inputProjection || through?.frontier.inputProjection || checkpoint.frontier.inputProjection && (!p.view || recover || through))
    return bad('A committed reading cut requires its original view and cannot bound a frozen input range.', 'INVALID_CONTROL_REQUEST')
  return { ...ref, checkpoint, ...(p.refreshSources ? { refreshSources: true } : {}), ...(recover ? { recover } : {}), ...(through ? { through } : {}), ...(source ? { source } : {}),
    ...(p.inputProjection === 'committed' ? { inputProjection: p.inputProjection } : {}), ...options(p) }
}
export function parseConversationWatchInput(value: unknown): ConversationWatchInput {
  const p = rpcRecord(value, ['hostId', 'agentSessionId', 'view', 'inputProjection'])
  if (p.inputProjection !== undefined && (p.inputProjection !== 'committed' || p.view !== undefined))
    return bad('A qualified watch inherits its original view input projection.', 'INVALID_CONTROL_REQUEST')
  return { ...parseConversationRef({ hostId: p.hostId, agentSessionId: p.agentSessionId }), ...(p.view === undefined ? {} : { view: text(p.view, 131_072) }),
    ...(p.inputProjection === 'committed' ? { inputProjection: p.inputProjection } : {}) }
}
export function conversationPageRelease({ hostId, agentSessionId, window }: AgentConversationReadPage): ConversationViewReleaseInput {
  return { hostId, agentSessionId, view: window.view ?? window.replay }
}
export function parseConversationViewReleaseInput(value: unknown): ConversationViewReleaseInput {
  const p = rpcRecord(value, ['hostId', 'agentSessionId', 'view'])
  return { ...parseConversationRef({ hostId: p.hostId, agentSessionId: p.agentSessionId }), view: text(p.view, 131_072) }
}
export function parseConversationViewReleaseResult(value: unknown, input: ConversationRef): ConversationViewReleaseResult {
  const p = rpcRecord(value, ['hostId', 'agentSessionId', 'sourceHostId', 'viewId', 'released'])
  if (p.hostId !== input.hostId || p.agentSessionId !== input.agentSessionId || typeof p.released !== 'boolean') return bad()
  return { hostId: input.hostId, agentSessionId: input.agentSessionId, sourceHostId: text(p.sourceHostId), viewId: text(p.viewId), released: p.released }
}
function coverage(value: unknown, ref: ConversationRef, accepted: ConversationScope): ConversationSourceCoverage[] {
  if (!Array.isArray(value) || value.length !== accepted.sources.length) return bad()
  const seen = new Set<string>()
  return value.map(value => {
    const p = rpcRecord(value, ['source', 'origin', 'readExtent', 'earlier', 'current', 'gaps'], 'CONTROL_PROTOCOL_ERROR')
    const source = parseConversationSource(p.source), key = conversationSourceKey(source), extent = rpcRecord(p.readExtent, ['from', 'through'], 'CONTROL_PROTOCOL_ERROR')
    if (seen.has(key) || !accepted.sources.some(v => conversationSourceKey(v) === key) ||
      !['beginning', 'retained-prefix', 'unknown'].includes(String(p.origin)) || !['complete', 'more', 'unknown-before'].includes(String(p.earlier)) ||
      !['complete-through-cut', 'partial', 'unavailable', 'unsupported'].includes(String(p.current)) || !Array.isArray(p.gaps) || !withinConversationGapBudget(source.kind, p.gaps)) return bad()
    seen.add(key)
    return { source, origin: p.origin as ConversationSourceCoverage['origin'],
      readExtent: { ...(extent.from === undefined ? {} : { from: text(extent.from) }), through: text(extent.through) },
      earlier: p.earlier as ConversationSourceCoverage['earlier'], current: p.current as ConversationSourceCoverage['current'],
      gaps: p.gaps.map(value => { const gap = rpcRecord(value, ['code', 'message', 'record', 'continuation'], 'CONTROL_PROTOCOL_ERROR')
        return { code: text(gap.code), message: message(gap.message), ...(gap.record === undefined ? {} : { record: itemRef(gap.record, ref) }), ...(gap.continuation === undefined ? {} : { continuation: text(gap.continuation, 131_072) }) } }) }
  })
}
function selector(value: unknown): import('./conversation-stream.js').ConversationSelector {
  const p = rpcRecord(value, ['kind', 'partIndex', 'field'], 'CONTROL_PROTOCOL_ERROR')
  if (p.kind === 'native-part' && p.field === undefined) return { kind: 'native-part', partIndex: integer(p.partIndex) }
  if (p.kind !== 'captured-field' || p.partIndex !== undefined || !['content', 'toolInput', 'toolOutput'].includes(String(p.field))) return bad()
  return { kind: 'captured-field', field: p.field as 'content' | 'toolInput' | 'toolOutput' }
}
function revision(value: unknown): string { const result = text(value); return /^[a-f0-9]{64}$/u.test(result) ? result : bad() }
/** Validate complete units only. Fragments never acquire event semantics. */
export function parseConversationUnit(value: unknown, ref: ConversationRef, accepted: ConversationScope): ConversationUnit {
  const p = rpcRecord(value, ['event', 'records'], 'CONTROL_PROTOCOL_ERROR')
  if (!Array.isArray(p.records) || !p.records.length) return bad()
  if (!p.records.some(value => rpcRecord(rpcRecord(value).original).kind === 'deferred')) return parseCompleteConversationUnit(value, ref, accepted)
  if (bytes(value) > CONVERSATION_MAX_UNIT_BYTES || p.records.length > CONVERSATION_MAX_WINDOW_RECORDS) return bad()
  const summaries = p.records.map(value => {
    const r = rpcRecord(value, ['id', 'reference', 'revision', 'order', 'original', 'summaryRevision'], 'CONTROL_PROTOCOL_ERROR')
    const original = rpcRecord(r.original, ['kind', 'item'], 'CONTROL_PROTOCOL_ERROR')
    if (original.kind !== 'deferred' || conversationRevision(original.item) !== revision(r.summaryRevision)) return bad('Process summary representation changed.')
    return r as ConversationDeferredRecord
  })
  let witnesses: ConversationSourceRecord[]
  try { witnesses = summaries.map(conversationProcessWitness) } catch { return bad('Invalid process summary metadata.') }
  const complete = parseCompleteConversationUnit({ event: p.event, records: witnesses }, ref, accepted, new Map(summaries.map(record => [record.id, record.revision])))
  if (complete.event.role !== 'process' || complete.records.some(record => conversationRecordRole(record) !== 'process')) return bad('Only original process records may defer their bodies.')
  const normalized = complete.records.map(deferConversationProcessRecord)
  if (!same(normalized, summaries)) return bad('Process summary omitted or changed original typed metadata.')
  return { event: complete.event, records: normalized }
}
function parseCompleteConversationUnit(value: unknown, ref: ConversationRef, accepted: ConversationScope, deferredVersions?: ReadonlyMap<string, string>): { event: ConversationEvent; records: ConversationSourceRecord[] } {
  if (bytes(value) > CONVERSATION_MAX_UNIT_BYTES) return bad()
  const p = rpcRecord(value, ['event', 'records'], 'CONTROL_PROTOCOL_ERROR')
  if (!Array.isArray(p.records) || !p.records.length || p.records.length > CONVERSATION_MAX_WINDOW_RECORDS) return bad()
  const records: ConversationSourceRecord[] = p.records.map(value => {
    const r = rpcRecord(value, ['id', 'reference', 'revision', 'order', 'original'], 'CONTROL_PROTOCOL_ERROR')
    const reference = itemRef(r.reference, ref, accepted), id = text(r.id, 131_072), version = revision(r.revision)
    if (id !== conversationRecordId(reference)) return bad()
    const original = rpcRecord(r.original, ['kind', 'item'], 'CONTROL_PROTOCOL_ERROR'), order = rpcRecord(r.order, ['kind', 'source', 'pageWitness', 'indexInPage', 'recordDigest', 'recordIdentity', 'epoch', 'firstSequence'], 'CONTROL_PROTOCOL_ERROR')
    let result: ConversationSourceRecord
    if (original.kind === 'native' && reference.source.kind === 'native' && order.kind === 'native-page') {
      const s = parseConversationSource({ kind: 'native', ...rpcRecord(order.source) })
      if (s.kind !== 'native' || s.providerId !== reference.source.providerId || s.nativeSessionId !== reference.source.nativeSessionId || order.epoch !== undefined || order.firstSequence !== undefined) return bad()
      const item = normalizeSessionHistoryPage(s, { source: { providerId: s.providerId, nativeSessionId: s.nativeSessionId }, items: [original.item], nextCursor: null }, 1).items[0]!
      if (item.id !== reference.source.recordId || !same(original.item, item)) return bad()
      if (order.recordIdentity !== undefined && order.recordIdentity !== 'protocol' && order.recordIdentity !== 'position') return bad()
      result = { id, reference, revision: version, order: { kind: 'native-page', source: { providerId: s.providerId, nativeSessionId: s.nativeSessionId }, indexInPage: integer(order.indexInPage), ...(order.pageWitness === undefined ? {} : { pageWitness: text(order.pageWitness, 32_768) }), ...(order.recordDigest === undefined ? {} : { recordDigest: revision(order.recordDigest) }), ...(order.recordIdentity === undefined ? {} : { recordIdentity: order.recordIdentity as 'protocol' | 'position' }) }, original: { kind: 'native', item } }
    } else {
      if (original.kind !== 'captured' || reference.source.kind !== 'captured' || order.kind !== 'captured-stream' || order.source !== undefined || order.pageWitness !== undefined || order.indexInPage !== undefined || order.recordDigest !== undefined || order.recordIdentity !== undefined) return bad()
      const epoch = text(order.epoch), item = normalizeAgentTimelineItem(original.item)
      if (!accepted.sources.some(s => s.kind === 'captured' && s.epoch === epoch) || item.id !== reference.source.recordId || item.agentSessionId !== ref.agentSessionId || !same(original.item, item)) return bad()
      result = { id, reference, revision: version, order: { kind: 'captured-stream', epoch, firstSequence: integer(order.firstSequence, 1) }, original: { kind: 'captured', item } }
    }
    if (deferredVersions?.get(id) !== version && conversationRevision(result.original.item) !== version) return bad('Original conversation record version changed.')
    const provenance = result.original.item.conversation
    if ((provenance?.adoptedInput || provenance?.inputContentDifference) && !conversationNativeInputWitness(result)?.key)
      return bad('The native input relationship does not belong to this original record.')
    return result
  })
  const byId = new Map(records.map(record => [record.id, record]))
  if (byId.size !== records.length) return bad()
  const e = rpcRecord(p.event, ['id', 'revision', 'anchorId', 'reference', 'role', 'author', 'recordIds', 'content', 'relations', 'coalesces', 'inputAdoption', 'diagnostics'], 'CONTROL_PROTOCOL_ERROR')
  const rawAdoption = e.inputAdoption === undefined ? undefined : rpcRecord(e.inputAdoption, ['unconfirmed', 'witnesses'], 'CONTROL_PROTOCOL_ERROR')
  if (rawAdoption && (rawAdoption.unconfirmed !== undefined && rawAdoption.unconfirmed !== true || !Array.isArray(rawAdoption.witnesses))) return bad()
  const inputAdoption: import('./conversation-stream.js').ConversationInputAdoptionContext | undefined = rawAdoption ? {
    ...(rawAdoption.unconfirmed ? { unconfirmed: true as const } : {}), witnesses: (rawAdoption.witnesses as unknown[]).map(value => {
      const w = rpcRecord(value, ['record', 'recordRevision', 'semanticItemId', 'turnId', 'queuedSubmissionId', 'clientCorrelation', 'key', 'textMessage', 'messageId', 'contentDiffers'], 'CONTROL_PROTOCOL_ERROR'), record = itemRef(w.record, ref, accepted), key = w.key === undefined ? undefined : validateAgentPromptInputKey(w.key), semanticItemId = text(w.semanticItemId), recordRevision = revision(w.recordRevision)
      if ([w.turnId, w.queuedSubmissionId, w.textMessage].filter(value => value !== undefined).length !== 1 || w.textMessage !== undefined && w.textMessage !== true) return bad()
      if (record.source.kind !== 'native' || key && key.agentSessionId !== ref.agentSessionId) return bad()
      const textMessage = w.textMessage === true
      const clientCorrelation = textMessage ? undefined : text(w.clientCorrelation, 8192)
      if (textMessage ? w.clientCorrelation !== undefined || !key : w.messageId !== undefined || !clientCorrelation?.startsWith('amux-input-v1.')) return bad()
      const target = clientCorrelation === undefined ? { textMessage: true as const, messageId: text(w.messageId) } : w.queuedSubmissionId === undefined
        ? { turnId: text(w.turnId), clientCorrelation } : { queuedSubmissionId: text(w.queuedSubmissionId, 8192), clientCorrelation }
      if (target.queuedSubmissionId !== undefined && target.queuedSubmissionId !== clientCorrelation) return bad()
      if (w.contentDiffers !== undefined && (w.contentDiffers !== true || !key || target.turnId === undefined)) return bad()
      const fact = { record, recordRevision, semanticItemId, ...target, ...(key ? { key } : {}),
        ...(w.contentDiffers === true ? { contentDiffers: true as const } : {}) }
      const local = byId.get(conversationRecordId(record))
      if (local?.revision === recordRevision && !same(conversationNativeInputWitness(local), fact)) return bad('The retained input witness contradicts a local original.')
      return fact
    }) } : undefined
  const adopted = conversationInputAdoptionEdges(records, inputAdoption)
  const localInputs = new Set([...adopted.recordKeys.values()].flatMap(keys => [...keys]))
  const relevant = [...localInputs].flatMap(key => adopted.byKey.get(key) ?? [])
  if (inputAdoption && (!localInputs.size || inputAdoption.witnesses.some(witness => !relevant.some(value => same(value, witness))))) return bad('The retained witness belongs to another original input.')
  const reference = itemRef(e.reference, ref), id = text(e.id, 131_072)
  if (id !== text(e.anchorId, 131_072) || id !== conversationRecordId(reference) || !Array.isArray(e.recordIds) || e.recordIds.length !== records.length ||
    e.recordIds.some((v, i) => v !== records[i]!.id) || !Array.isArray(e.content) || !Array.isArray(e.relations) || e.relations.length > 100_000) return bad()
  const nativeSource = accepted.sources.find(source => source.kind === 'native')
  const targets = new Map(records.flatMap(record => {
    const target = conversationSameEventTarget(record, nativeSource?.kind === 'native' ? nativeSource : undefined, adopted.targets.get(record.id))
    return target && conversationRecordId(target) !== record.id ? [[record.id, conversationRecordId(target)] as const] : []
  }))
  const anchors = conversationRecordAnchors(records, targets).anchors
  if (records.some(record => record.id !== id && anchors.get(record.id) !== id)) return bad('Conversation event identity has no original canonical relation.')
  const primary = conversationEventPrimary(records, id)
  if (e.role !== conversationRecordRole(primary) || !same(e.author, conversationEventAuthor(records, primary, ref.agentSessionId).author)) return bad()
  const accounted = new Set<string>()
  const content = e.content.map(value => {
    const slot = rpcRecord(value, ['recordId', 'recordRevision', 'selector', 'placement'], 'CONTROL_PROTOCOL_ERROR'), recordId = text(slot.recordId, 131_072), record = byId.get(recordId), selected = selector(slot.selector)
    if (!record || record.revision !== slot.recordRevision || !['body', 'detail'].includes(String(slot.placement)) ||
      record.original.kind === 'native' && (selected.kind !== 'native-part' || selected.partIndex >= record.original.item.contentParts.length) ||
      record.original.kind === 'captured' && (selected.kind !== 'captured-field' || record.original.item[selected.field] === undefined)) return bad()
    const key = JSON.stringify([recordId, selected]); if (accounted.has(key)) return bad(); accounted.add(key)
    return { recordId, recordRevision: record.revision, selector: selected, placement: slot.placement as 'body' | 'detail' }
  })
  const count = records.reduce((n, r) => { const original = r.original; return n + (original.kind === 'native' ? original.item.contentParts.length : (['content', 'toolInput', 'toolOutput'] as const).filter(f => original.item[f] !== undefined).length) }, 0)
  if (accounted.size !== count) return bad('Conversation unit omitted original content slots.')
  // Reuse the original typed provenance parser. These reading links do not confer
  // execution/input authority and never infer an association from content or time.
  const invocation = (value: unknown) => {
    const p = rpcRecord(value, ['hostId', 'agentSessionId', 'source', 'subject', 'scope', 'callId'], 'CONTROL_PROTOCOL_ERROR')
    if (p.hostId !== ref.hostId || p.agentSessionId !== ref.agentSessionId) return bad()
    const original = { source: p.source, subject: p.subject, scope: p.scope, callId: p.callId }
    const fact = parseConversationProvenance({ invocations: [{ selector: { kind: 'captured-field', field: 'content' }, invocation: original }] }).invocations![0]!.invocation
    if (!same(original, fact)) return bad()
    return { hostId: ref.hostId, agentSessionId: ref.agentSessionId, ...fact }
  }
  const partRef = (value: unknown) => {
    const part = rpcRecord(value, ['record', 'recordRevision', 'selector'], 'CONTROL_PROTOCOL_ERROR')
    const record = itemRef(part.record, ref), version = revision(part.recordRevision), selected = selector(part.selector)
    const local = byId.get(conversationRecordId(record))
    if (local && (local.revision !== version || !accounted.has(JSON.stringify([local.id, selected])))) return bad()
    return { record, recordRevision: version, selector: selected }
  }
  const relations = e.relations.map(value => {
    const r = rpcRecord(value)
    if (r.kind === 'same-event') {
      rpcRecord(value, ['kind', 'from', 'to'], 'CONTROL_PROTOCOL_ERROR')
      const from = itemRef(r.from, ref), to = itemRef(r.to, ref), local = byId.get(conversationRecordId(from))
      if (!local && !byId.has(conversationRecordId(to)) || local && !same(conversationSameEventTarget(local, nativeSource?.kind === 'native' ? nativeSource : undefined, adopted.targets.get(local.id)), to)) return bad()
      return { kind: 'same-event' as const, from, to }
    }
    if (r.kind === 'invocation-member') {
      rpcRecord(value, ['kind', 'part', 'invocation'], 'CONTROL_PROTOCOL_ERROR')
      const part = partRef(r.part), original = invocation(r.invocation)
      if (!byId.has(conversationRecordId(part.record))) return bad()
      return { kind: 'invocation-member' as const, part, invocation: original }
    }
    if (r.kind === 'answers') {
      rpcRecord(value, ['kind', 'from', 'question'], 'CONTROL_PROTOCOL_ERROR')
      const q = rpcRecord(r.question, ['hostId', 'agentSessionId', 'source', 'questionId'], 'CONTROL_PROTOCOL_ERROR')
      if (q.hostId !== ref.hostId || q.agentSessionId !== ref.agentSessionId) return bad()
      const source = rpcRecord(q.source, ['providerId', 'nativeSessionId'], 'CONTROL_PROTOCOL_ERROR')
      const from = itemRef(r.from, ref), question = { hostId: ref.hostId, agentSessionId: ref.agentSessionId,
        source: { providerId: text(source.providerId), nativeSessionId: text(source.nativeSessionId) }, questionId: text(q.questionId) }
      if (!byId.has(conversationRecordId(from))) return bad()
      return { kind: 'answers' as const, from, question }
    }
    if (r.kind === 'observes') {
      rpcRecord(value, ['kind', 'from', 'target'], 'CONTROL_PROTOCOL_ERROR')
      const rawTarget = rpcRecord(r.target), from = itemRef(r.from, ref), target = 'recordId' in rpcRecord(rawTarget.source) ? itemRef(rawTarget, ref) : invocation(rawTarget)
      if (!byId.has(conversationRecordId(from))) return bad()
      return { kind: 'observes' as const, from, target }
    }
    return bad()
  })
  if (!same(relations.filter(relation => relation.kind === 'invocation-member'), records.flatMap(record => conversationInvocationMembers(record))))
    return bad('Conversation invocation membership does not match its original content facts.')
  if (!same(relations.filter(relation => relation.kind === 'answers' || relation.kind === 'observes'), records.flatMap(record => conversationRecordRelations(record))))
    return bad('Conversation answer or observation does not match its originating original record facts.')
  if (e.diagnostics !== undefined && (!Array.isArray(e.diagnostics) || !e.diagnostics.length)) return bad()
  const diagnostics = e.diagnostics?.map(value => {
    const diagnostic = rpcRecord(value, ['recordId', 'code', 'message', 'record'], 'CONTROL_PROTOCOL_ERROR')
    const recordId = text(diagnostic.recordId, 131_072)
    if (!byId.has(recordId)) return bad('A conversation diagnostic belongs to another original contribution.')
    return { recordId, code: text(diagnostic.code), message: message(diagnostic.message),
      ...(diagnostic.record === undefined ? {} : { record: itemRef(diagnostic.record, ref) }) }
  })
  const expectedContent = [primary, ...records.filter(record => record !== primary)].flatMap(record => {
    const original = record.original
    const selected = original.kind === 'native' ? original.item.contentParts.map((_, partIndex) => ({ kind: 'native-part' as const, partIndex }))
      : (['content', 'toolInput', 'toolOutput'] as const).filter(field => original.item[field] !== undefined).map(field => ({ kind: 'captured-field' as const, field }))
    return selected.map(selector => ({ recordId: record.id, recordRevision: record.revision, selector, placement: record === primary ? 'body' : 'detail' }))
  })
  if (!same(content, expectedContent)) return bad('Original conversation content order or placement changed.')
  const expectedCoalesces = conversationEventCoalesces(records, id, nativeSource?.kind === 'native' ? nativeSource : undefined, adopted.targets)
  if (!same(e.coalesces, expectedCoalesces.length ? expectedCoalesces : undefined) ||
    expectedCoalesces.some(coalesce => !relations.some(relation => same(relation, coalesce.relation)))) return bad('Conversation coalesce does not name its original contribution.')
  const event = { id, anchorId: id, reference, role: e.role as ConversationEvent['role'], author: e.author as ConversationEvent['author'], recordIds: records.map(r => r.id), content,
    ...(inputAdoption ? { inputAdoption } : {}),
    relations, ...(e.coalesces === undefined ? {} : { coalesces: e.coalesces as NonNullable<ConversationEvent['coalesces']> }),
    ...(diagnostics ? { diagnostics } : {}) }
  const version = revision(e.revision)
  if (conversationRevision({ policy: 1, versions: records.map(record => [record.id, record.revision]), event }) !== version) return bad('Conversation event version changed.')
  return { event: { ...event, revision: version }, records }
}
function parseGroupEntry(value: unknown, accepted: ConversationScope): ConversationGroupEntry {
  const e = rpcRecord(value, ['kind', 'group']), g = rpcRecord(e.group, ['id', 'revision', 'count', 'recordCount', 'failureCount', 'startedAt', 'updatedAt', 'systemOnly', 'sources', 'read', 'peers', 'status'])
  const count = integer(g.count, 1, CONVERSATION_MAX_WINDOW_RECORDS), recordCount = integer(g.recordCount, count, CONVERSATION_MAX_WINDOW_RECORDS)
  if (e.kind !== 'group' || typeof g.systemOnly !== 'boolean' || !Array.isArray(g.sources) || !g.sources.length || g.sources.length > 2 ||
      new Set(g.sources).size !== g.sources.length || g.sources.some(kind => !['native', 'captured'].includes(kind) || !accepted.sources.some(source => source.kind === kind))) return bad()
  const time = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : bad()
  if (g.status !== undefined && g.status !== 'complete' && g.status !== 'failed' && g.status !== 'interrupted' && g.status !== 'running') return bad()
  const peers = g.peers === undefined ? undefined : Array.isArray(g.peers) && g.peers.length <= CONVERSATION_MAX_WINDOW_RECORDS ? g.peers.map(value => {
    const p = rpcRecord(value, ['eventId', 'after'])
    return { eventId: text(p.eventId, 131_072), after: integer(p.after, 1, count) }
  }) : bad()
  if (peers?.some((p, i) => i > 0 && p.after < peers[i - 1]!.after) || g.systemOnly && Number(g.failureCount)) return bad()
  return { kind: 'group', group: { ...(g.status ? { status: g.status } : {}), ...(peers?.length ? { peers } : {}), id: text(g.id), revision: revision(g.revision), count, recordCount, failureCount: integer(g.failureCount, 0, count),
    ...(g.startedAt === undefined ? {} : { startedAt: time(g.startedAt) }), ...(g.updatedAt === undefined ? {} : { updatedAt: time(g.updatedAt) }),
    sources: g.sources as ('native' | 'captured')[], systemOnly: g.systemOnly, read: text(g.read, 131_072) } }
}
function basePage(value: unknown, input: ConversationTimelineReadInput, changes = false, original?: AgentConversationReadPage): AgentConversationReadPage {
  const p = rpcRecord(value, ['hostId', 'agentSessionId', 'sourceHostId', 'scope', 'coverage', 'order', 'items', 'nextCursor', 'budgetBytes', 'window', 'processDetails', 'update', ...(changes ? ['checkpoint', 'more', 'nativeRecoveryRange'] : [])], 'CONTROL_PROTOCOL_ERROR')
  if (p.hostId !== input.hostId || p.agentSessionId !== input.agentSessionId || p.budgetBytes !== (input.maxBytes ?? CONVERSATION_DEFAULT_READ_BYTES) || bytes(value) > Number(p.budgetBytes) || !Array.isArray(p.items) || p.items.length > (input.limit ?? 30)) return bad()
  let relative: ConversationRelativeUpdate | undefined
  if (p.update !== undefined && (p.update !== 'unchanged' || !changes)) {
    const selected = originalRelativeConversationView(changes ? input.view : input.cursor)
    if (conversationViewUpdatePrefix(selected) !== CONVERSATION_VIEW_RANGE_PREFIX) return bad('This read did not select relative ranges.')
    const update = rpcRecord(p.update, ['kind', 'base'], 'CONTROL_PROTOCOL_ERROR')
    const base = rpcRecord(update.base, ['id', 'revision'], 'CONTROL_PROTOCOL_ERROR')
    if (update.kind !== 'relative') return bad()
    relative = { kind: 'relative', base: { id: text(base.id), revision: integer(base.revision, 1) } }
  }
  if (p.processDetails !== input.processDetails) return bad('The process detail representation changed during reading.')
  const accepted = scope(p.scope), source = { hostId: text(p.sourceHostId), agentSessionId: input.agentSessionId }, order = rpcRecord(p.order, ['basis', 'crossSource', 'direction'], 'CONTROL_PROTOCOL_ERROR')
  if (input.record && (input.record.hostId !== source.hostId || !accepted.sources.some(value => value.kind === input.record!.source.kind &&
      (input.record!.source.kind === 'captured' || value.kind === 'native' && value.providerId === input.record!.source.providerId && value.nativeSessionId === input.record!.source.nativeSessionId))) || input.nativeSource && !accepted.sources.some(source => source.kind === 'native' && source.providerId === input.nativeSource!.providerId && source.nativeSessionId === input.nativeSource!.nativeSessionId) ||
      input.anchor && (input.anchor.frontier.sourceHostId !== source.hostId || !same(input.anchor.frontier.frontier.scope, accepted))) return bad('The read returned another explicitly selected original source.')
  if (order.direction !== 'newest-first' || order.basis !== 'source-and-relations' || !['partial', 'confirmed'].includes(String(order.crossSource))) return bad()
  const reusable = ownsParsedPage(original) && p.items === original.items &&
    source.hostId === original.sourceHostId && input.agentSessionId === original.agentSessionId &&
    p.processDetails === original.processDetails && Object.hasOwn(original, 'checkpoint') === changes && same(accepted, original.scope)
  const items = reusable ? original.items : p.items.map(value => {
    if (p.processDetails === 'outline' && rpcRecord(value).kind === 'group') return parseGroupEntry(value, accepted)
    if (relative && rpcRecord(value).kind === 'base') {
      const range = rpcRecord(value, ['kind', 'from', 'count'], 'CONTROL_PROTOCOL_ERROR')
      const from = integer(range.from, 0, CONVERSATION_MAX_WINDOW_RECORDS - 1), count = integer(range.count, 1, CONVERSATION_MAX_WINDOW_RECORDS)
      if (from + count > CONVERSATION_MAX_WINDOW_RECORDS) return bad()
      return { kind: 'base' as const, from, count }
    }
    const entry = rpcRecord(value, ['kind', 'item', 'itemId', 'encoding', 'sha256', 'offsetBytes', 'totalBytes', 'dataBase64', ...(p.processDetails === 'outline' ? ['groupRead'] : [])], 'CONTROL_PROTOCOL_ERROR')
    if (entry.kind === 'item') { rpcRecord(value, ['kind', 'item'], 'CONTROL_PROTOCOL_ERROR'); return { kind: 'item' as const, item: parseConversationUnit(entry.item, source, accepted) } }
    rpcRecord(value, ['kind', 'itemId', 'encoding', 'sha256', 'offsetBytes', 'totalBytes', 'dataBase64', ...(p.processDetails === 'outline' ? ['groupRead'] : [])], 'CONTROL_PROTOCOL_ERROR')
    if (entry.kind !== 'fragment' || entry.encoding !== 'json-utf8-base64' || typeof entry.dataBase64 !== 'string' || !entry.dataBase64 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(entry.dataBase64)) return bad()
    const offsetBytes = integer(entry.offsetBytes), totalBytes = integer(entry.totalBytes, 1, CONVERSATION_MAX_UNIT_BYTES)
    if (offsetBytes >= totalBytes) return bad()
    return { kind: 'fragment' as const, ...(entry.groupRead === undefined ? {} : { groupRead: text(entry.groupRead, 131_072) }), itemId: text(entry.itemId, 131_072), encoding: 'json-utf8-base64' as const, sha256: revision(entry.sha256), offsetBytes, totalBytes, dataBase64: entry.dataBase64 }
  })
  if (p.processDetails === undefined && items.some(entry => entry.kind === 'item' && entry.item.records.some(record => !isCompleteConversationRecord(record)))) return bad('Deferred process body was not requested.')
  const w = rpcRecord(p.window, ['id', 'revision', 'itemCount', 'complete', 'view', 'replay', 'checkpoint', 'outside', 'navigation', 'anchor', 'group'], 'CONTROL_PROTOCOL_ERROR')
  const checkpoint = parseConversationCheckpoint(w.checkpoint, input)
  if (typeof w.complete !== 'boolean' || (w.complete ? typeof w.view !== 'string' : w.view !== null) ||
      checkpoint.sourceHostId !== source.hostId || !same(checkpoint.frontier.scope, accepted)) return bad()
  const outside = rpcRecord(w.outside, ['older', 'newer']), boundary = (value: unknown): ConversationWindowBoundary | null => {
    if (value === null) return null
    const point = rpcRecord(value, ['record', 'revision'])
    return { record: itemRef(point.record, source, accepted), revision: revision(point.revision) }
  }
  const navigation = rpcRecord(w.navigation, ['older', 'newer', 'latest', 'available'])
  const navigationCursor = (value: unknown) => value === null ? null : text(value, 131_072)
  const available = navigation.available === undefined ? undefined : rpcRecord(navigation.available, ['older', 'newer'])
  if (available && (!w.complete || w.anchor || available.older !== null && navigation.older === null || available.newer !== null && navigation.newer === null)) return bad()
  if (!w.complete && (navigation.older !== null || navigation.newer !== null)) return bad()
  if (navigation.latest !== undefined && (!w.complete || navigation.newer === null || w.anchor)) return bad()
  const anchor = w.anchor === undefined ? undefined : parseConversationVersionedAnchor(w.anchor, input)
  if (input.record && (anchor || w.complete && Number(w.itemCount) === items.length && items.every(entry => entry.kind === 'item') &&
      !items.some(entry => entry.kind === 'item' && entry.item.records.some(record => same(record.reference, input.record))))) return bad('The current record location does not include its requested original.')
  if (input.anchor && !same(anchor, input.anchor) || anchor && (changes || !same(anchor.frontier, checkpoint) || Number(w.itemCount) > 1 ||
      navigation.older !== null || navigation.newer !== null || outside.older !== null || outside.newer !== null)) return bad('The exact-anchor window changed its original read intent.')
  let group: ConversationReadWindow['group']
  if (w.group !== undefined) {
    const g = rpcRecord(w.group, ['id', 'revision', 'offset', 'count']), count = integer(g.count, 1, CONVERSATION_MAX_WINDOW_RECORDS)
    const offset = integer(g.offset, 0, count - 1)
    const end = offset + Number(w.itemCount)
    if (p.processDetails !== 'deferred' || changes || anchor || end > count || Number(w.itemCount) < 1 || navigation.newer !== null ||
        outside.older !== null || outside.newer !== null || w.complete && (navigation.older !== null) !== (end < count)) return bad()
    group = { id: text(g.id), revision: revision(g.revision), count, offset }
  }
  if (input.view && input.record && !group) return bad('The scoped location did not return its original group.')
  const window: ConversationReadWindow = { ...(group ? { group } : {}), id: text(w.id), revision: integer(w.revision, 1), itemCount: integer(w.itemCount, 0, CONVERSATION_MAX_WINDOW_RECORDS),
    ...(anchor ? { anchor } : {}), complete: w.complete, view: w.view === null ? null : text(w.view, 131_072), replay: text(w.replay, 131_072), checkpoint,
    outside: { older: boundary(outside.older), newer: boundary(outside.newer) },
    navigation: { older: navigationCursor(navigation.older), newer: navigationCursor(navigation.newer),
      ...(navigation.latest === undefined ? {} : { latest: text(navigation.latest, 131_072) }),
      ...(available ? { available: { older: navigationCursor(available.older), newer: navigationCursor(available.newer) } } : {}) } }
  if (relative && (relative.base.id !== window.id || relative.base.revision >= window.revision || window.anchor)) return bad()
  return { hostId: input.hostId, agentSessionId: input.agentSessionId, ...(input.processDetails ? { processDetails: input.processDetails } : {}), sourceHostId: source.hostId, scope: accepted, coverage: coverage(p.coverage, source, accepted), order: order as AgentConversationReadPage['order'], items, nextCursor: p.nextCursor === null ? null : text(p.nextCursor, 131_072), budgetBytes: Number(p.budgetBytes), window, ...(relative ? { update: relative } : {}) }
}
export function parseConversationReadPage(value: unknown, input: ConversationTimelineReadInput): AgentConversationReadPage { return basePage(value, input) }
/** One view may establish the first epoch for its untouched captured source. Only fragment headers may defer its cut. */
export function conversationOpeningRefinesScope(from: ConversationFrontier, to: ConversationFrontier, complete = true): boolean {
  if (from.hostId !== to.hostId || from.agentSessionId !== to.agentSessionId || from.inputProjection !== to.inputProjection ||
      from.scope.sources.length !== to.scope.sources.length || from.cuts.some(cut => cut.kind === 'captured') ||
      complete && !to.cuts.some(cut => cut.kind === 'captured')) return false
  const captured = from.scope.sources.find(source => source.kind === 'captured')
  return captured?.kind === 'captured' && captured.epoch === undefined && from.scope.sources.every((source, index) => {
    const next = to.scope.sources[index]
    return source.kind === 'captured' ? next?.kind === 'captured' && !!next.epoch : same(source, next)
  }) && from.cuts.every(cut => to.cuts.some(next => same(cut, next)))
}
function changesPage(value: unknown, input: ConversationChangesInput, original?: AgentConversationReadPage): ConversationChangesPage {
  const result = basePage(value, input, true, original), p = rpcRecord(value), checkpoint = parseConversationCheckpoint(p.checkpoint, input)
  const matchesScope = same(result.scope, input.checkpoint.frontier.scope) ||
    (input.view && !input.source && !input.recover && !input.through && p.update !== 'unchanged' &&
      conversationOpeningRefinesScope(input.checkpoint.frontier, checkpoint.frontier, result.window.complete))
  if (input.checkpoint.sourceHostId !== result.sourceHostId || checkpoint.sourceHostId !== result.sourceHostId || !matchesScope ||
      !same(result.scope, checkpoint.frontier.scope) || !same(result.window.checkpoint, checkpoint) || typeof p.more !== 'boolean') return bad()
  const source = input.source
  if (source) {
    const otherCuts = (frontier: ConversationFrontier) => frontier.cuts.filter(cut => !cutMatchesSource(cut, source))
    if (!same(otherCuts(input.checkpoint.frontier), otherCuts(checkpoint.frontier))) return bad('A source-specific read moved another original cut.')
  }
  if (p.update === 'unchanged' && (!input.view || originalRelativeConversationView(input.view) !== result.window.view ||
      !result.window.complete || result.items.length || result.nextCursor !== null || p.nativeRecoveryRange !== undefined ||
      p.more && (!input.refreshSources && !input.cursor || source || input.through || input.recover || checkpoint.frontier.cuts.length !== 2) ||
      !same(checkpoint, input.checkpoint))) return bad('Invalid unchanged conversation receipt.')
  const range = p.nativeRecoveryRange === undefined ? undefined : rpcRecord(p.nativeRecoveryRange, ['from', 'through'], 'CONTROL_PROTOCOL_ERROR')
  const nativeRecoveryRange = range ? { from: parseNativeConversationCheckpoint(range.from), through: parseNativeConversationCheckpoint(range.through) } : undefined
  if (nativeRecoveryRange && [nativeRecoveryRange.from, nativeRecoveryRange.through].some(cut => cut.agentSessionId !== input.agentSessionId || !result.scope.sources.some(source => source.kind === 'native' && source.providerId === cut.source.providerId && source.nativeSessionId === cut.source.nativeSessionId))) return bad()
  return { ...result, checkpoint, more: p.more, ...(p.update === 'unchanged' ? { update: 'unchanged' } : {}), ...(nativeRecoveryRange ? { nativeRecoveryRange } : {}) }
}
export function parseConversationChangesPage(value: unknown, input: ConversationChangesInput): ConversationChangesPage {
  return changesPage(value, input)
}
/** Retain complete-unit validation on the exact immutable response. Each consumer
 * still validates its own request envelope; ordinary DTO parsers remain strict.
 * Ownership never changes the ordinary public DTO shape. */
export function parseConversationReadPageForWindow(value: unknown, input: ConversationTimelineReadInput): AgentConversationReadPage {
  if (!ownsParsedPage(value)) return ownParsedPage(parseConversationReadPage(value, input))
  basePage(value, input, false, value)
  return value
}
export function parseConversationChangesPageForWindow(value: unknown, input: ConversationChangesInput): ConversationChangesPage {
  if (!ownsParsedPage(value)) return ownParsedPage(parseConversationChangesPage(value, input))
  changesPage(value, input, value)
  return value as ConversationChangesPage
}
/** An accepted route may retain original immutable items; its envelope is always checked anew. */
export function parseRoutedConversationPage(original: AgentConversationReadPage, value: unknown, input: ConversationChangesInput): ConversationChangesPage
export function parseRoutedConversationPage(original: AgentConversationReadPage, value: unknown, input: ConversationTimelineReadInput): AgentConversationReadPage
export function parseRoutedConversationPage(original: AgentConversationReadPage, value: unknown,
  input: ConversationTimelineReadInput | ConversationChangesInput): AgentConversationReadPage {
  const page = 'checkpoint' in input ? changesPage(value, input, original) : basePage(value, input, false, original)
  return ownParsedPage(page, original)
}
export function parseConversationCheckpointPage(value: unknown, input: ConversationRef): ConversationCheckpointPage {
  const p = rpcRecord(value, ['hostId', 'agentSessionId', 'sourceHostId', 'scope', 'checkpoint', 'coverage'], 'CONTROL_PROTOCOL_ERROR'), source = { hostId: text(p.sourceHostId), agentSessionId: input.agentSessionId }, checkpoint = parseConversationCheckpoint(p.checkpoint, input), accepted = scope(p.scope)
  if (p.hostId !== input.hostId || p.agentSessionId !== input.agentSessionId || checkpoint.sourceHostId !== source.hostId || !same(accepted, checkpoint.frontier.scope) || bytes(value) > CONVERSATION_MAX_READ_BYTES) return bad()
  return { hostId: input.hostId, agentSessionId: input.agentSessionId, sourceHostId: source.hostId, scope: accepted, checkpoint, coverage: coverage(p.coverage, source, accepted) }
}
export function parseConversationWatchOpening(value: unknown, input: ConversationRef): ConversationWatchOpening {
  const p = rpcRecord(value, ['hostId', 'agentSessionId', 'sourceHostId', 'scope', 'coverage'], 'CONTROL_PROTOCOL_ERROR'), accepted = scope(p.scope), source = { hostId: text(p.sourceHostId), agentSessionId: input.agentSessionId }
  if (p.hostId !== input.hostId || p.agentSessionId !== input.agentSessionId || bytes(value) > CONVERSATION_MAX_READ_BYTES) return bad()
  return { hostId: input.hostId, agentSessionId: input.agentSessionId, sourceHostId: source.hostId, scope: accepted, coverage: coverage(p.coverage, source, accepted) }
}
export function parseConversationObservation(value: unknown, opening: ConversationWatchOpening): ConversationObservation {
  const p = rpcRecord(value, ['hostId', 'agentSessionId', 'sourceHostId', 'source', 'kind', 'code', 'message'], 'CONTROL_PROTOCOL_ERROR'), source = parseConversationSource(p.source)
  if (p.code === CONVERSATION_NATIVE_OBSERVATION_RESUMED && (p.kind !== 'invalidated' || source.kind !== 'native')) return bad()
  if (p.hostId !== opening.hostId || p.agentSessionId !== opening.agentSessionId || p.sourceHostId !== opening.sourceHostId || !opening.scope.sources.some(s => conversationSourceKey(s) === conversationSourceKey(source)) || !['invalidated', 'unavailable'].includes(String(p.kind)) || bytes(value) > CONVERSATION_MAX_READ_BYTES || p.kind === 'unavailable' && (p.code === undefined || p.message === undefined)) return bad()
  return { hostId: opening.hostId, agentSessionId: opening.agentSessionId, sourceHostId: opening.sourceHostId, source, kind: p.kind as ConversationObservation['kind'], ...(p.code === undefined ? {} : { code: text(p.code) }), ...(p.message === undefined ? {} : { message: message(p.message) }) }
}
