import { projectConversationOutline, type ConversationGroupEntry, type ConversationGroupSpan, type ConversationOutlineFrame } from './conversation-outline.js'
import { readConversationNoticeOrigins } from './conversation-notice-origin.js'
import { promptMessageId } from './agent-message-identity.js'
import { ConversationInputWitnessIndex } from './conversation-input-witness-index.js'
import { conversationProcessWitness, deferConversationProcessRecord, isCompleteConversationRecord, type ConversationReadRecord } from './conversation-process-detail.js'
import { mintObjectId } from './object-id.js'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { AgentMuxError } from './errors.js'
import { observeRead } from './observation-read.js'
import { capturedBodyGaps } from './captured-history.js'
import { capturedOrderWork, capturedOrderTimes, type CapturedHistoryOpening, type CapturedConversationPage, type CapturedOrderPosition } from './captured-history-contract.js'
import { CAPTURE_ORDER_UNAVAILABLE } from './captured-history-order.js'
import { rpcRecord } from './rpc-data.js'
import { projectConversationStream, conversationRecordRole, conversationRecordId, conversationRevision, conversationContentRevision, conversationValuesEqual as same, conversationSourceKey, isCapturedProcessDetailGap, withinConversationGapBudget, conversationInputKey, conversationInputAdoptionEdges,
  type CapturedPageRank, type ConversationInputRecord, type ConversationSourceRecord, type ConversationSourceRef, type ConversationSourceCoverage, type ConversationInputAdoptionEvidence } from './conversation-stream.js'
import { parseConversationTimelineReadInput, parseConversationChangesInput, parseConversationFrontier, parseConversationReadPageForWindow, parseConversationChangesPageForWindow, parseRoutedConversationPage,
  CONVERSATION_BACKGROUND_DEFERRED, CONVERSATION_OPEN_PREFIX, CONVERSATION_VIEW_RANGE_PREFIX, conversationViewUpdatePrefix, opensConversationView, originalRelativeConversationView, requestRelativeConversationView,
  CONVERSATION_DEFAULT_READ_BYTES, CONVERSATION_MAX_READ_BYTES, CONVERSATION_MAX_UNIT_BYTES, CONVERSATION_MAX_WINDOW_RECORDS, type ConversationTimelineReadInput, type ConversationChangesInput, type ConversationFrontier,
  type ConversationCheckpoint, type ConversationCheckpointPage, type AgentConversationReadPage, type ConversationChangesPage, type ConversationUnit, type ConversationViewReleaseResult,
  type ConversationBaseRange, type ConversationRelativeUpdate, type ConversationUnitEntry, type ConversationVersionedAnchor, type ConversationReadWindow } from './conversation-changes.js'
import type { NativeConversationCheckpoint, ConversationNativeChangesPage } from './session-history-changes.js'
import type { ConversationRef, ConversationItemRef } from './conversation.js'
import type { AgentSessionHistoryDescriptor, AgentSessionHistoryPage, AgentProviderSessionHistoryPage, AgentSessionHistoryItem, AgentCapturedTimelineRead, AgentCapturedTimelinePage } from './types.js'

type NativeReadingPage = AgentSessionHistoryPage & Pick<AgentProviderSessionHistoryPage, 'supplementalRecords' | 'revisionedIds'>

/** Only the admission owner can distinguish an unissued page from a Provider failure. */
export class ConversationBackfillDeferred extends AgentMuxError {
  constructor() {
    super('Background history is busy. The original page remains available for explicit navigation.', CONVERSATION_BACKGROUND_DEFERRED)
  }
}

export type ConversationReaderPort = {
  state: ConversationReaderState
  descriptor: AgentSessionHistoryDescriptor
  /** Already selected SDK route; changes only the result envelope, never source refs. */
  readHostId?: string
  committedInput?: boolean
  /** Optional point proof over the acknowledged captured cut, independent of a writer. */
  capturedRecord?(query: Required<Pick<AgentCapturedTimelineRead, 'epoch' | 'throughSequence' | 'recordId'>>): Promise<AgentCapturedTimelinePage | undefined>
  captured(input: AgentCapturedTimelineRead, signal?: AbortSignal): Promise<CapturedConversationPage>
  capturedOpening?(limit: number, signal?: AbortSignal): Promise<CapturedHistoryOpening>
  nativePage(cursor: string | undefined, limit: number, signal?: AbortSignal, optionalEarlier?: boolean): Promise<NativeReadingPage>
  nativeCheckpoint(position?: 'beginning', snapshot?: 'scope' | 'range'): Promise<NativeConversationCheckpoint>
  nativeChanges(checkpoint: NativeConversationCheckpoint, limit: number, through?: NativeConversationCheckpoint, recover?: NativeConversationCheckpoint,
    supplementalRecords?: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<ConversationNativeChangesPage>
  nativeMessages?(cursor: string, messageIds: readonly string[]): Promise<AgentSessionHistoryItem[]>
  /** Original Provider interface fact. Unsupported sources retain complete process bodies. */
  nativeRecordAvailable?: boolean
  nativeRecord(source: { providerId: string; nativeSessionId: string }, id: string, checkpoint?: NativeConversationCheckpoint): Promise<AgentSessionHistoryItem>
  signal?: AbortSignal
}
type Position = { native?: string | null; capturedBefore?: number | null; capturedOrderBefore?: CapturedOrderPosition; capturedRank?: CapturedPageRank; capturedCut?: { epoch: string; sequence: number; inputJournal?: import('./agent-input-conversation.js').AgentInputJournalCut }; unavailable?: ConversationSourceCoverage[] }
type CapturedBodyGap = AgentCapturedTimelinePage['stream']['gaps'][number]
type Batch = { index: number; offset: number;
  after: Position; coverage: ConversationSourceCoverage[]; capturedBodyGap?: CapturedBodyGap; capturedOrderUnconfirmed?: true;
  end?: ConversationFrontier; more: boolean; nativeRecoveryRange?: ConversationChangesPage['nativeRecoveryRange'] }
type HistorySource = 'native' | 'captured'
type HistoryDirection = 'older' | 'newer'
type HistoryPages = { native: number; captured?: number } | { native?: never; captured: number }
type EvictedPositions = Partial<Record<HistoryDirection, { native?: { witness: string; id: string }; captured?: number }>>
type HistoryNavigation = {
  older: number | null; newer: number | null; olderPages?: HistoryPages | undefined; newerPages?: HistoryPages | undefined;
  available?: { source: HistorySource; older: number | null; newer: number | null } | null
  evicted: EvictedPositions
}
type Cursor = ConversationRef & { group?: { parent: string; id: string; revision: string; cut: string }; groupOffset?: number; gapDetail?: true; detailOffset?: number; processDetails?: 'deferred' | 'outline'; inputProjection?: 'committed'; version: 1; mode: 'inspect' | 'changes'; scope: ConversationFrontier['scope']; position: Position;
  opening?: true; through?: ConversationCheckpoint; recover?: ConversationCheckpoint; changeSource?: ConversationSourceRef; batch?: Pick<Batch, 'index' | 'offset'>; checkpoint?: ConversationFrontier; anchor?: ConversationVersionedAnchor; record?: ConversationItemRef; viewId?: string; viewRevision?: number; snapshotId?: string; pageIndex?: number; sourcePages?: HistoryPages; availableSource?: HistorySource; direction?: 'newer'; latest?: true; preserveCurrent?: true; unchanged?: true | 'pending'; ranges?: true }
type HistoryPosition = { position: Position; only?: HistorySource; after: Position; checkpoint: ConversationFrontier; limit: number; more: boolean;
  native?: { witness: string; first: string; last: string; count: number; membership?: string; ids?: readonly string[] };
  captured?: { first: number; last: number; count: number; membership?: string; orderedMembers?: readonly number[]; ranks?: readonly CapturedPageRank[] };
  unreadCaptured?: { through: number; positions: readonly number[] }
  // Frozen physical membership above remains independent of the canonical
  // position and the page holding the latest known body of a repeated ID.
  versionPages?: Readonly<Record<string, string>>
  moved?: { ids: string[]; first?: string; last?: string }
  revisions?: Readonly<Record<string, { range: NativeLiveRange; revision: string }>>
  head?: { page: NativeReadingPage; rows: ConversationReadRecord[] }
  live?: { native?: NativeLiveReceipt; captured?: CapturedLiveMember[] };
  supplemental?: Readonly<Record<string, SupplementalMember>> }
type SupplementalMember = { token: string; originalRevision: string; accepted?: { checkpoint: NativeConversationCheckpoint; revision: string } }
type NativeLiveRange = { from: NativeConversationCheckpoint; through: NativeConversationCheckpoint }
type NativeLiveReceipt = NativeLiveRange & { members: (readonly [id: string, revision: string, replacement?: NativeLiveRange])[] }
type CapturedLiveMember = { recordId: string; firstSequence: number; readable: boolean; detailRevision?: string }
type FrozenCapturedPage = { epoch: string; sequence: number; members: readonly number[]; ranks: readonly CapturedPageRank[] }
type LoadedBatch = { rows: ConversationReadRecord[]; batch: Batch; nativePage?: NativeReadingPage; newCaptured?: CapturedLiveMember[];
  capturedMembership?: HistoryPosition['captured']; unreadCaptured?: HistoryPosition['unreadCaptured'];
  supplementalRecords?: Readonly<Record<string, string>>; supplementalUpdates?: AgentSessionHistoryItem[] }
/** Live originals one span holds per source; bounds the forward re-read that recovers them. */
const LIVE_SPAN_RECORDS = 100
type OpeningPage = { source: ConversationSourceRef; position: Position; loaded: LoadedBatch }
type OpeningResult = PromiseSettledResult<OpeningPage>
type PendingOpening = { source: ConversationSourceRef; controller: AbortController; listeners: Set<(result: OpeningResult) => void>; result?: OpeningResult }
type SourceCut = ConversationFrontier['cuts'][number]
type SourceDelta = { refresh?: true; source: ConversationSourceRef; lower: SourceCut; controller: AbortController; capturedBudget?: number;
  read: Promise<LoadedBatch>; ready(): LoadedBatch | undefined }
type LiveChanges = { limit: number; remaining: SourceDelta[]; next: Map<ConversationSourceRef, SourceCut>; readers: number }
type RelativeFrame = { update: ConversationRelativeUpdate; items: (ConversationUnit | ConversationBaseRange | ConversationGroupEntry)[] }
type ProcessGapPage = { peers: readonly string[]; gaps: ConversationSourceCoverage['gaps'] }
type Snapshot = { acceptedCoverage?: readonly ConversationSourceCoverage[]; processGapPages?: ProcessGapPage[]; frozenCaptured?: FrozenCapturedPage; outline?: ConversationOutlineFrame; groupNext?: number; groupOffset?: number; rows: ConversationReadRecord[]; batch: Batch; units: ConversationUnit[]; deferredUnits?: ConversationUnit[];
  pendingFragment?: { unit: ConversationUnit | ConversationGroupEntry; bytes: Uint8Array }; coverage: ConversationSourceCoverage[]; capturedBodyGap?: CapturedBodyGap;
  order: ReturnType<typeof projection>['order']; revision: number; checkpoint: ConversationFrontier; acceptedWindow?: ConversationReadWindow; relative?: RelativeFrame;
  completesOpening?: PendingOpening; liveChanges?: { work: LiveChanges; sources: SourceDelta[] }; relocations?: ReadonlyMap<string, NativeLocation>; requestKey: string; outside: ConversationReadWindow['outside']; history: HistoryPosition[]; anchor?: ConversationReadWindow['anchor']; inputAdoption: ConversationInputAdoptionEvidence; inputRecords: ConversationReadRecord[]; messageWitnesses?: ConversationInputRecord[]; navigation: HistoryNavigation }
/** Accepted source position. The view's lookup borrows the ID and witness of its measured history page. */
type NativeLocation = { witness: string; offset: number; revisioned?: true }
type ReadingView = ConversationRef & { frozenCaptured?: { epoch: string; sequence: number; byFirst: Map<number, CapturedPageRank> }; group?: ConversationGroupSpan; openingScope?: ConversationFrontier['scope']; pendingOpening?: PendingOpening; nativeLocations: Map<string, NativeLocation>; processDetails?: 'deferred' | 'outline'; id: string; scope: ConversationFrontier['scope']; revision: number; rows: ConversationReadRecord[];
  checkpoint: ConversationFrontier; snapshots: Map<string, Snapshot>; accepted?: { id: string; frame: Snapshot }; retainLatest: boolean; latest?: { id: string; frame: Snapshot };
  outside: ConversationReadWindow['outside']; history: HistoryPosition[]; anchor?: ConversationReadWindow['anchor']; capturedBodyGap?: CapturedBodyGap; inputWitnesses: ConversationInputWitnessIndex; liveChanges?: LiveChanges; liveLifetime?: AbortController; liveSample?: number; observers: number }
/** Temporary views live until their explicit release or this Reader owner's disposal.
 * Stopping observation parks a workface; unrelated reads cannot expire its continuation. */
export class ConversationReaderState {
  private readonly views = new Map<string, ReadingView>()
  create(ref: ConversationRef, checkpoint: ConversationFrontier, processDetails?: 'deferred' | 'outline', retainLatest = false): ReadingView {
    const view: ReadingView = { ...ref, ...(processDetails ? { processDetails } : {}), id: mintObjectId(), scope: checkpoint.scope, revision: 0, rows: [], history: [], nativeLocations: new Map(), checkpoint, snapshots: new Map(), retainLatest, outside: { older: null, newer: null }, inputWitnesses: new ConversationInputWitnessIndex(), observers: 0 }
    this.views.set(view.id, view); return view
  }
  get(id: string, ref: ConversationRef, scope: ConversationFrontier['scope']): ReadingView {
    const view = this.views.get(id)
    if (!view) return fail('The original temporary reading window expired. Retain its displayed originals and exact source references for a new read.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
    if (view.hostId !== ref.hostId || view.agentSessionId !== ref.agentSessionId || !same(view.scope, scope) && !same(view.openingScope, scope)) return fail('The original temporary reading window changed scope. Retain its displayed originals and exact anchor.')
    return view
  }
  observation(token: string, ref: ConversationRef): Pick<ConversationCheckpointPage, 'scope' | 'coverage'> & Pick<Cursor, 'inputProjection'> {
    const cursor = decode(token, ref, 'inspect')
    if (!cursor.viewId) return fail('The observation does not name an original reading scope.')
    const view = this.get(cursor.viewId, ref, cursor.scope)
    const frame = view.accepted?.frame
    if (!frame) return fail('The original reading window no longer has an accepted frame.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
    return { scope: view.scope, coverage: frame.acceptedCoverage ?? frame.coverage, ...(cursor.inputProjection ? { inputProjection: cursor.inputProjection } : {}) }
  }
  observeView(token: string, ref: ConversationRef, listener: (kind: HistorySource) => void): () => void {
    const cursor = decode(token, ref, 'inspect')
    const view = this.get(cursor.viewId!, ref, cursor.scope)
    view.observers++
    const pending = view.pendingOpening
    const notify = () => {
      if (pending?.result?.status === 'fulfilled') listener(pending.source.kind === 'captured' ? 'captured' : 'native')
    }
    pending?.listeners.add(notify)
    if (pending?.result) queueMicrotask(() => { if (pending.listeners.has(notify)) notify() })
    return () => {
      pending?.listeners.delete(notify)
      view.observers--
      if (!view.observers && !view.liveChanges?.readers) releaseLiveChanges(view)
    }
  }
  private discard(view: ReadingView) {
    view.pendingOpening?.listeners.clear()
    view.pendingOpening?.controller.abort()
    // A parallel refresh may already have replaced the batch in liveChanges.
    // Only closing the view ends every reader still attached to it.
    view.liveLifetime?.abort(new AgentMuxError('The original conversation view closed.', 'AGENT_SESSION_HISTORY_CANCELLED'))
    releaseLiveChanges(view)
    return this.views.delete(view.id)
  }
  release(token: string, ref: ConversationRef): { viewId: string; released: boolean } {
    const cursor = decode(token, ref)
    if (!cursor.viewId) return fail('The release does not name an original reading window.')
    const view = this.views.get(cursor.viewId)
    if (view) this.get(view.id, ref, cursor.scope)
    return { viewId: cursor.viewId, released: !!view && this.discard(view) }
  }
  forgetSession(agentSessionId: string): void {
    // This state belongs to one semantic Core owner; routed Host labels do not duplicate an identity.
    for (const view of this.views.values()) if (view.agentSessionId === agentSessionId) this.discard(view)
  }
  dispose(): void { for (const view of this.views.values()) this.discard(view) }
}
const key = randomBytes(32)
const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const FRAGMENT_DIGEST_PLACEHOLDER = '0'.repeat(64)
const WHOLE_ENTRY_OVERHEAD = Buffer.byteLength(JSON.stringify({ kind: 'item', item: null })) - Buffer.byteLength('null')
const capturedPageRanks = new WeakMap<ConversationReadRecord, CapturedPageRank | null>()
const readBodySizes = new WeakMap<ConversationReadRecord | ConversationUnit, number>()
const historyPositionSizes = new WeakMap<HistoryPosition, number>()
const nativeLiveMemberIndexes = new WeakMap<NativeLiveReceipt['members'], Map<string, number>>()
const deferredUnits = new WeakMap<ConversationUnit, ConversationUnit>()
const wireDigests = new WeakMap<ConversationUnit | ConversationGroupEntry, string>()
function wireUnits(snapshot: Snapshot, processDetails: Cursor['processDetails'], nativeRecordAvailable: boolean): ConversationUnit[] {
  if (processDetails === undefined) return snapshot.units
  return snapshot.deferredUnits ??= snapshot.units.map(unit => deferredUnit(unit, nativeRecordAvailable))
}
function deferredUnit(unit: ConversationUnit, nativeRecordAvailable: boolean): ConversationUnit {
  const canDefer = unit.event.role === 'process' && unit.records.every(record => !isCompleteConversationRecord(record) ||
    conversationRecordRole(record) === 'process' && (record.original.kind === 'captured' || nativeRecordAvailable))
  if (!canDefer) return unit
  const known = deferredUnits.get(unit)
  if (known) return known
  const deferred = { event: unit.event, records: unit.records.map(record => isCompleteConversationRecord(record) ? deferConversationProcessRecord(record) : record) }
  deferredUnits.set(unit, deferred)
  return deferred
}
function relativeFrame(viewId: string, previous: Snapshot, before: readonly (ConversationUnit | ConversationGroupEntry)[], after: readonly (ConversationUnit | ConversationGroupEntry)[]): RelativeFrame | undefined {
  const positions = new Map(before.map((unit, index) => [unit, index]))
  const items: RelativeFrame['items'] = []
  let reused = false
  for (const unit of after) {
    const from = positions.get(unit)
    if (from === undefined) { items.push(unit); continue }
    reused = true
    const last = items.at(-1)
    if (last && 'kind' in last && last.kind === 'base' && last.from + last.count === from) last.count++
    else items.push({ kind: 'base', from, count: 1 })
  }
  return reused ? { update: { kind: 'relative', base: { id: viewId, revision: previous.revision } }, items } : undefined
}
function measuredBodyBytes(body: ConversationReadRecord | ConversationUnit): number {
  const retained = readBodySizes.get(body)
  if (retained !== undefined) return retained
  const size = Buffer.byteLength(JSON.stringify(body))
  readBodySizes.set(body, size)
  return size
}
function measuredHistoryBytes(history: readonly HistoryPosition[]): number {
  return history.reduce((total, position) => {
    let size = historyPositionSizes.get(position)
    if (size === undefined) {
      const { head: _head, ...metadata } = position
      // The first-position lookup borrows these measured member objects. Charge its
      // numeric key and member reference alongside the immutable page receipt.
      size = Buffer.byteLength(JSON.stringify(metadata)) + (position.captured?.ranks?.length ?? 0) * 16
      historyPositionSizes.set(position, size)
    }
    return total + size + 1
  }, history.length ? 1 : 2)
}
function indexFrozenCapturedPage(view: ReadingView, { epoch, sequence, members, ranks }: FrozenCapturedPage) {
  const index = view.frozenCaptured ??= { epoch, sequence, byFirst: new Map() }
  members.forEach((first, offset) => index.byFirst.set(first, ranks[offset]!))
}
const fail = (message: string, code = 'AGENT_SESSION_HISTORY_SOURCE_CHANGED'): never => { throw new AgentMuxError(message, code) }
function cursorPrefix(body: string) {
  return body.startsWith(CONVERSATION_OPEN_PREFIX) ? CONVERSATION_OPEN_PREFIX : conversationViewUpdatePrefix(body) ?? ''
}
function encode(value: Cursor, marker = value.viewId ? '' : CONVERSATION_OPEN_PREFIX): string {
  const body = marker + Buffer.from(JSON.stringify(value)).toString('base64url')
  return body + '.' + createHmac('sha256', key).update(body).digest('base64url')
}
function decode(cursor: string, expected: ConversationRef, mode?: Cursor['mode']): Cursor {
  try {
    const [body, signature, extra] = cursor.split('.'); if (!body || !signature || extra) throw Error()
    const digest = createHmac('sha256', key).update(body).digest(), actual = Buffer.from(signature, 'base64url')
    if (digest.length !== actual.length || !timingSafeEqual(digest, actual)) throw Error()
    const encoded = body.slice(cursorPrefix(body).length)
    const value = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Cursor
    if (value.version !== 1 || mode !== undefined && value.mode !== mode || value.hostId !== expected.hostId || value.agentSessionId !== expected.agentSessionId) throw Error()
    return value
  } catch { return fail('Conversation continuation expired, changed source or belongs to another exact read. Retain its original checkpoint.') }
}
/** Resolve only Core's signed continuation or an explicit original source intent.
 * Clients never inspect Provider cursors to select current/previous bindings. */
export function conversationReadIntent(input: ConversationTimelineReadInput | ConversationChangesInput, ref: ConversationRef) {
  const checkpoint = 'checkpoint' in input ? input.checkpoint.frontier : input.anchor?.frontier.frontier
  const continuation = input.cursor ? decode(originalRelativeConversationView(input.cursor) ?? input.cursor, ref, 'checkpoint' in input ? 'changes' : 'inspect') : undefined
  const view = input.view ? decode('checkpoint' in input ? originalRelativeConversationView(input.view) ?? input.view : input.view, ref, 'inspect') : undefined
  const record = 'record' in input ? input.record : undefined
  if (record && (record.hostId !== ref.hostId || record.agentSessionId !== ref.agentSessionId)) return fail('The exact record belongs to another original conversation.')
  const selected = [record?.source.kind === 'native' ? { providerId: record.source.providerId, nativeSessionId: record.source.nativeSessionId } : undefined, !('checkpoint' in input) ? input.nativeSource : undefined,
    ...[checkpoint?.scope, continuation?.scope, view?.scope].map(scope => {
      const source = scope?.sources.find(source => source.kind === 'native')
      return source?.kind === 'native' ? { providerId: source.providerId, nativeSessionId: source.nativeSessionId } : undefined
    })].filter(value => value !== undefined)
  if (selected.some(source => !same(source, selected[0]))) return fail('The read names different original native sources.')
  const accepted = continuation ?? view
  if (continuation && view && continuation.inputProjection !== view.inputProjection || accepted && input.inputProjection && accepted.inputProjection !== input.inputProjection)
    return fail('This request changed the original view input projection.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
  const committed = (accepted ? accepted.inputProjection : input.inputProjection) === 'committed'
  if (committed && 'checkpoint' in input && (input.through || input.recover))
    return fail('A committed reading view cannot establish a frozen input range.', 'INVALID_CONTROL_REQUEST')
  return { nativeSource: selected[0], committedInput: committed }
}
const nativeSource = (port: ConversationReaderPort): ConversationSourceRef => {
  const history = port.descriptor.history, providerId = history?.providerId
  if (!providerId) return fail('The retained Session has no original Provider identity.', 'UNKNOWN_AGENT_SESSION')
  return history?.nativeHandle?.kind === 'provider' ? { kind: 'native', providerId: history.nativeHandle.providerId, nativeSessionId: history.nativeHandle.sessionId }
    : { kind: 'native-unavailable', providerId }
}
function initialCoverage(source: ConversationSourceRef): ConversationSourceCoverage {
  return { source, origin: 'unknown', readExtent: { through: 'unread' }, earlier: 'unknown-before', current: 'partial', gaps: [] }
}
const capturedOrderingGap = { code: CAPTURE_ORDER_UNAVAILABLE,
  message: 'The captured history remains readable in first-capture order. Its indexed original ordering is unconfirmed at this cut.' }
function withCapturedOrderingGap(source: ConversationSourceCoverage, bodyGap: ConversationSourceCoverage['gaps'][number] | undefined): ConversationSourceCoverage {
  if (source.source.kind !== 'captured' || source.current === 'unavailable' || source.current === 'unsupported') return source
  if (source.gaps.some(gap => gap.code === CAPTURE_ORDER_UNAVAILABLE && gap.record === undefined && gap.continuation === undefined))
    return source.current === 'partial' ? source : { ...source, current: 'partial' }
  const gaps = [...source.gaps]
  // Preserve the final slot reserved for the aggregate body gap.
  const bodySlot = bodyGap !== undefined && same(gaps.at(-1), bodyGap) ? 1 : 0
  gaps.splice(gaps.length - bodySlot, 0, capturedOrderingGap)
  const ordinaryGaps = gaps.filter(gap => !isCapturedProcessDetailGap(gap))
  return { ...source, current: 'partial', gaps: withinConversationGapBudget('captured', ordinaryGaps) ? gaps : source.gaps }
}
function unavailable(source: ConversationSourceRef, error: unknown, from?: string): ConversationSourceCoverage {
  const code = error instanceof AgentMuxError ? error.code : 'AGENT_CONVERSATION_SOURCE_UNAVAILABLE'
  const message = error instanceof Error ? error.message : 'The original source is unavailable; its read boundary is retained.'
  return { ...initialCoverage(source), current: code.includes('UNSUPPORTED') ? 'unsupported' : 'unavailable',
    readExtent: { ...(from ? { from } : {}), through: from ?? 'unread' }, gaps: [{ code, message }] }
}
function unresolvedSourceCoverage(source: ConversationSourceRef): ConversationSourceCoverage {
  return unavailable(source, new AgentMuxError('The original scope has no accepted source identity. Read a new explicit scope to discover one.', 'AGENT_CONVERSATION_SOURCE_UNAVAILABLE'))
}
async function discover(ref: ConversationRef, port: ConversationReaderPort, openingLimit?: number): Promise<{ scope: ConversationFrontier['scope']; coverage: ConversationSourceCoverage[]; position: Position; opening?: CapturedHistoryOpening }> {
  const native = nativeSource(port), coverage = [native.kind === 'native' ? initialCoverage(native) : unavailable(native, new AgentMuxError('The original native Session ID is not accepted. Captured reading remains available.', 'AGENT_CONVERSATION_NATIVE_UNAVAILABLE'))]
  try {
    const opening = openingLimit === undefined ? undefined : await port.capturedOpening?.(openingLimit)
    const probe = opening ?? { page: await port.captured({ limit: 1 }) }
    const stream = 'page' in probe ? probe.page.stream : probe.stream
    const ordered = 'page' in probe ? probe.page.nextOrderBefore !== undefined : probe.ordered
    const hasRecords = 'page' in probe ? probe.page.records.length > 0 : true
    const source = { kind: 'captured' as const, epoch: stream.epoch }
    coverage.push({ source, origin: stream.origin, readExtent: { through: String(stream.sequence) }, earlier: hasRecords ? 'more' : stream.origin === 'beginning' ? 'complete' : 'unknown-before', current: 'partial', gaps: stream.gaps })
    return { scope: { sources: coverage.map(c => c.source) }, coverage,
      position: { ...(ordered ? { capturedOrderBefore: [] } : {}), capturedCut: { epoch: stream.epoch, sequence: stream.sequence, ...(stream.inputJournal ? { inputJournal: stream.inputJournal } : {}) } }, ...(opening ? { opening } : {}) }
  } catch (error) {
    port.signal?.throwIfAborted()
    const failure = unavailable({ kind: 'captured' }, error)
    coverage.push(failure)
    return { scope: { sources: coverage.map(c => c.source) }, coverage, position: { capturedBefore: null, unavailable: [failure] } }
  }
}
export async function conversationCheckpoint(ref: ConversationRef, port: ConversationReaderPort, nativePosition?: 'beginning', nativeSnapshot?: 'scope' | 'range'): Promise<ConversationCheckpointPage> {
  port.signal?.throwIfAborted()
  const found = await discover(ref, port), cuts: ConversationFrontier['cuts'][number][] = []
  if (found.position.capturedCut) cuts.push({ kind: 'captured', ...found.position.capturedCut })
  const native = found.scope.sources.find(s => s.kind === 'native')
  if (native) {
    try {
      const checkpoint = await port.nativeCheckpoint(nativePosition, nativeSnapshot)
      if (checkpoint.source.providerId !== native.providerId || checkpoint.source.nativeSessionId !== native.nativeSessionId) return fail('The original native source changed before its checkpoint.')
      cuts.unshift({ kind: 'native', checkpoint })
      const c = found.coverage.find(c => c.source.kind === 'native')!; c.current = 'complete-through-cut'; c.readExtent = { through: checkpoint.cursor }
    } catch (error) { port.signal?.throwIfAborted(); found.coverage[found.coverage.findIndex(c => c.source.kind === 'native')] = unavailable(native, error) }
  }
  const checkpoint: ConversationFrontier = { ...ref, scope: found.scope, cuts }
  const target = { ...ref, hostId: port.readHostId ?? ref.hostId }
  return { ...target, sourceHostId: ref.hostId, scope: found.scope, checkpoint: { ...target, sourceHostId: ref.hostId, frontier: checkpoint }, coverage: found.coverage }
}
function hasCompleteUnits(units: ReadonlyMap<string, ConversationUnit>): units is ReadonlyMap<string,
  { event: ConversationUnit['event']; records: readonly ConversationSourceRecord[] }> {
  for (const unit of units.values()) if (!unit.records.every(isCompleteConversationRecord)) return false
  return true
}
function projection(ref: ConversationRef, accepted: ConversationFrontier['scope'], rows: ConversationReadRecord[], coverage: ConversationSourceCoverage[], inputAdoption: ConversationInputAdoptionEvidence,
  preserveCurrent: boolean, retainedUnits: ReadonlyMap<string, ConversationUnit>, noticeOrigins: ReadonlyMap<string, ConversationItemRef>, extendedCapturedPrefix: boolean) {
  const source = accepted.sources.find((value): value is Extract<ConversationSourceRef, { kind: 'native' }> => value.kind === 'native')
  // Headers are original, versioned read representations. Temporary field witnesses
  // exist only for this graph invocation and never enter the view or the output.
  let witnesses: Map<ConversationReadRecord, ConversationSourceRecord> | undefined
  function semanticRecord(record: ConversationReadRecord): ConversationSourceRecord {
    if (isCompleteConversationRecord(record)) return record
    witnesses ??= new Map()
    const known = witnesses.get(record)
    if (known) return known
    const witness = conversationProcessWitness(record)
    const rank = capturedPageRanks.get(record)
    if (rank !== undefined) capturedPageRanks.set(witness, rank)
    witnesses.set(record, witness)
    return witness
  }
  const previous = hasCompleteUnits(retainedUnits) ? retainedUnits : new Map([...retainedUnits].map(([id, unit]) => [id, { event: unit.event, records: unit.records.map(semanticRecord) }]))
  // A physical page can settle a previously unread event's provisional position.
  // The graph ranks an absent canonical anchor by its first original contribution.
  const orderingRecord = (unit: ConversationUnit) =>
    unit.records.find(record => record.id === unit.event.anchorId) ?? unit.records[0]!
  const retainedOrder = extendedCapturedPrefix ? [...retainedUnits.values()]
    .filter(unit => capturedPageRanks.get(orderingRecord(unit)) !== null).map(unit => unit.event.id)
    : [...retainedUnits.keys()]
  const previousEventOrder = retainedOrder.reverse()
  const timeline = projectConversationStream<ConversationSourceRecord>({ agentSessionId: ref.agentSessionId, reference: ref, records: rows.every(isCompleteConversationRecord) ? rows : rows.map(semanticRecord),
    scope: accepted, coverage, inputAdoption, noticeOrigins, capturedPageRanks, previousEventOrder,
    ...(source ? { nativeSource: source } : {}) }, previous)
  const records = new Map(rows.map(record => [record.id, record]))
  const units = timeline.events.map(event => {
    const retained = retainedUnits.get(event.id)
    if (retained?.event === event) {
      if (!extendedCapturedPrefix) return retained
      const prior = orderingRecord(retained)
      if (capturedPageRanks.get(prior) !== null || capturedPageRanks.get(records.get(prior.id)!) === null) return retained
    }
    return { event, records: event.recordIds.map(id => records.get(id)!) }
  })
  if (units.some(unit => measuredBodyBytes(unit) > CONVERSATION_MAX_UNIT_BYTES)) return fail('The original conversation unit exceeds its assembly bound. Its source and cut are retained.', preserveCurrent ? 'AGENT_CONVERSATION_WINDOW_FULL' : 'AGENT_SESSION_HISTORY_BUDGET')
  return { units, coverage: timeline.coverage as ConversationSourceCoverage[], order: timeline.order }
}
function row(ref: ConversationRef, original: ConversationSourceRecord['original'], order: ConversationSourceRecord['order'], version?: string): ConversationSourceRecord {
  if (order.kind === 'native-page') order = { ...order, source: { providerId: order.source.providerId, nativeSessionId: order.source.nativeSessionId } }
  const source = original.kind === 'native' && order.kind === 'native-page' ? { kind: 'native' as const, ...order.source, recordId: original.item.id } : { kind: 'captured' as const, recordId: original.item.id }
  const reference = { hostId: ref.hostId, agentSessionId: ref.agentSessionId, source }
  return { id: conversationRecordId(reference), reference, revision: version ?? conversationRevision(original.item), order, original }
}
/** The original Provider and captured streams can advance at very different
 * rates. A single visible witness can still have a duplicate beyond the frozen
 * continuation. Batch this page's sends without publishing another page. */
async function originalMessageWitnesses(ref: ConversationRef, port: ConversationReaderPort, cursor: string,
  source: Extract<ConversationSourceRef, { kind: 'native' }>, submissions: readonly ConversationReadRecord[],
  known: ReturnType<typeof conversationInputAdoptionEdges>): Promise<{ records: ConversationInputRecord[]; unavailable?: ReadonlySet<string> }> {
  const wanted = new Map<string, string>()
  for (const record of submissions) {
    if (!isCompleteConversationRecord(record) || record.original.kind !== 'captured') continue
    const item = record.original.item
    if (item.kind !== 'user_message' || item.source !== 'user' || item.inputSubmission?.status !== 'terminal-confirmed' || !item.inputRef) continue
    const identity = conversationInputKey(record)
    if (identity && !known.ambiguous.has(identity)) wanted.set(identity, promptMessageId(item.inputRef))
  }
  if (!wanted.size || !port.nativeMessages) return { records: [] }
  try {
    const candidates = await port.nativeMessages(cursor, [...new Set(wanted.values())])
    const records = candidates.flatMap(item => {
      const input = item.conversation?.nativeInput
      if (!input?.textMessage || !item.conversation?.adoptedInput) return []
      const reference = { ...ref, source: { ...source, recordId: item.id } }
      const record: ConversationInputRecord = { id: conversationRecordId(reference), reference, revision: conversationRevision(item),
        original: { kind: 'native', item: { kind: item.kind, conversation: item.conversation } } }
      const identity = conversationInputKey(record)
      return identity && wanted.get(identity) === input.messageId ? [record] : []
    })
    return { records }
  } catch {
    // Preserve the page. Even a visible singleton cannot rule out a
    // conflicting original while this exact bounded read is unavailable.
    port.signal?.throwIfAborted()
    return { records: [], unavailable: new Set(wanted.keys()) }
  }
}

type CapturedVersion = CapturedConversationPage['records'][number]

function capturedRecordId(record: CapturedVersion): string {
  return 'recordId' in record ? record.recordId : record.item.id
}

function validCapturedOwner(record: CapturedVersion, agentSessionId: string): boolean {
  if ('bodyBytes' in record) return record.recordId.length > 0
  if ('processHeader' in record) return record.processHeader.item.agentSessionId === agentSessionId && record.processHeader.item.id === record.recordId
  return record.item === null ? typeof record.recordId === 'string' && record.recordId.length > 0 : record.item.agentSessionId === agentSessionId
}

function capturedRows(ref: ConversationRef, epoch: string, record: CapturedVersion): ConversationReadRecord[] {
  if ('bodyBytes' in record) return []
  const order = { kind: 'captured-stream' as const, epoch, firstSequence: record.firstSequence }
  if ('processHeader' in record) {
    const header = record.processHeader
    const reference = { ...ref, source: { kind: 'captured' as const, recordId: record.recordId } }
    return [{ id: conversationRecordId(reference), reference, revision: record.revision, order,
      original: { kind: 'deferred', item: header }, summaryRevision: record.summaryRevision }]
  }
  return record.item === null ? [] : [row(ref, { kind: 'captured', item: record.item }, order, record.revision)]
}

/** A bounded outline miss owns only this source version. Its existing detail cursor opens a separate exact window. */
function processReadGaps(ref: ConversationRef, page: CapturedConversationPage, inputProjection?: 'committed'): ConversationSourceCoverage['gaps'] {
  return page.records.flatMap(version => {
    if (!('bodyBytes' in version)) return []
    const record: ConversationItemRef = { ...ref, source: { kind: 'captured', recordId: version.recordId } }
    const scope: ConversationFrontier['scope'] = { sources: [{ kind: 'captured', epoch: page.stream.epoch }] }
    const frontier: ConversationFrontier = { ...ref, scope, ...(inputProjection ? { inputProjection } : {}),
      cuts: [{ kind: 'captured', epoch: page.stream.epoch, sequence: version.sequence }] }
    const anchor = { record, revision: version.revision, frontier: { ...ref, sourceHostId: ref.hostId, frontier } }
    return [{ code: 'AGENT_SESSION_HISTORY_BUDGET', record,
      message: `Determining the outline for this selected version requires reading ${version.bodyBytes} original bytes. Read its exact version or retry the outline with a larger budget.`,
      continuation: encode({ ...ref, mode: 'inspect', version: 1, scope, checkpoint: frontier, position: {}, anchor, gapDetail: true,
        ...(inputProjection ? { inputProjection } : {}) }) }]
  })
}

/** A detail reference belongs to its selected physical page. Peers witness that the page is
 * still retained. A page containing only gaps uses the same capacity and exact revisit rules. */
function retainProcessGapPages(loaded: LoadedBatch, rows: readonly ConversationReadRecord[], previous: readonly ProcessGapPage[] = []) {
  const at = loaded.batch.coverage.findIndex(source => source.source.kind === 'captured')
  const source = loaded.batch.coverage[at]
  if (!source) return
  const selected = source.gaps.filter(isCapturedProcessDetailGap)
  if (!selected.length && !previous.length) return
  const peers = loaded.rows.filter(row => row.order.kind === 'captured-stream').map(row => row.id)
  const pages: ProcessGapPage[] = selected.length ? [{ peers, gaps: selected }] : []
  const held = new Set(rows.map(row => row.id))
  const revisited = new Set([...peers, ...selected.map(gap => conversationRecordId(gap.record!))])
  let remaining = Math.max(0, CONVERSATION_MAX_WINDOW_RECORDS - rows.length - selected.length)
  const retained = []
  for (const page of previous) {
    if (!remaining) break
    if (page.peers.length && !page.peers.some(id => held.has(id))) continue
    const gaps = page.gaps.filter(gap => !revisited.has(conversationRecordId(gap.record!))).slice(0, remaining)
    if (gaps.length) {
      pages.push({ peers: page.peers, gaps })
      retained.push(...gaps)
      remaining -= gaps.length
    }
  }
  if (retained.length) loaded.batch.coverage[at] = { ...source, current: source.current === 'complete-through-cut' ? 'partial' : source.current,
    gaps: [...retained, ...source.gaps] }
  return pages
}

function capturedPageMembership(ref: ConversationRef, page: CapturedConversationPage, ranks: readonly CapturedPageRank[] | undefined): HistoryPosition['captured'] {
  if (!page.records.length) return
  const members = page.records.map(record => [conversationRecordId({ ...ref,
    source: { kind: 'captured', recordId: capturedRecordId(record) } }), record.firstSequence] as const)
  const positions = members.map(([, position]) => position)
  return {
    ...(page.nextOrderBefore !== undefined
      ? { first: positions.at(-1)!, last: positions[0]!, orderedMembers: positions, ...(ranks ? { ranks } : {}) }
      : { first: Math.min(...positions), last: Math.max(...positions) }),
    count: members.length, membership: hash(JSON.stringify(members)),
  }
}

function historyContinues(position: Position, source: ConversationSourceRef['kind']) {
  return source === 'native' && position.native !== null ||
    source === 'captured' && !!position.capturedCut && position.capturedBefore !== null
}

function requestedHistoryPage(state: Cursor | undefined, source: HistorySource): number | undefined {
  if (state?.availableSource && state.availableSource !== source) return undefined
  return state?.sourcePages ? state.sourcePages[source] : state?.pageIndex
}
/** `capturedThrough` reads captured history at a later cut of the same stream: the same records, at the versions the view accepted. */
async function inspectBatch(ref: ConversationRef, port: ConversationReaderPort, state: Cursor, limit: number,
  capturedThrough?: number, capturedOpening?: CapturedHistoryOpening, candidateRecords?: () => Map<string, ConversationReadRecord>): Promise<LoadedBatch> {
  let nativePage: NativeReadingPage | undefined
  let capturedBodyGap: CapturedBodyGap | undefined
  let capturedOrderUnconfirmed: true | undefined
  const rows: ConversationReadRecord[] = [], after: Position = { ...state.position }
  let checkpoint = state.checkpoint!
  const coverage = state.scope.sources.map(source => state.position.unavailable?.find(c => conversationSourceKey(c.source) === conversationSourceKey(source)) ?? initialCoverage(source))
  const native = state.scope.sources.find((source): source is Extract<ConversationSourceRef, { kind: 'native' }> => source.kind === 'native')
  if (native && state.position.native !== null) {
    try {
      const page = await port.nativePage(state.position.native, limit, port.signal, state.preserveCurrent && state.direction !== 'newer')
      nativePage = page
      if (page.source.providerId !== native.providerId || page.source.nativeSessionId !== native.nativeSessionId || page.agentSessionId !== ref.agentSessionId || page.items.length > limit) return fail('Native history left its frozen source window.')
      // This witness identifies one original page operation. Only its declared
      // cursor adjacency and ordered items establish sequence; hashes never sort.
      const pageWitness = hash(JSON.stringify([state.position.native ?? null, page.nextCursor]))
      const revisioned = new Set(page.revisionedIds)
      rows.push(...page.items.map((item, indexInPage) => row(ref, { kind: 'native', item }, { kind: 'native-page', source: page.source, pageWitness, indexInPage,
        ...(revisioned.has(item.id) ? { recordIdentity: 'protocol' } : {}) })))
      after.native = page.nextCursor
      const current = initialCoverage(native)
      coverage[coverage.findIndex(value => value.source.kind === 'native')] = current
      if (after.unavailable) after.unavailable = after.unavailable.filter(value => value.source.kind !== 'native')
      current.earlier = page.nextCursor ? 'more' : 'unknown-before'
      current.readExtent = { ...(state.position.native ? { from: state.position.native } : {}), through: page.nextCursor ?? 'source-page-end' }
      const cut = checkpoint.cuts.find(cut => cut.kind === 'native')
      if (page.changesCursor) {
        if (state.position.native !== undefined && cut?.kind === 'native' && cut.checkpoint.cursor !== page.changesCursor) return fail('The original native page changed its frozen changes boundary.')
        checkpoint = { ...checkpoint, cuts: [...checkpoint.cuts.filter(cut => cut.kind !== 'native'),
          { kind: 'native', checkpoint: { agentSessionId: ref.agentSessionId, source: page.source, cursor: page.changesCursor } }] }
      } else {
        checkpoint = { ...checkpoint, cuts: checkpoint.cuts.filter(cut => cut.kind !== 'native') }
        current.gaps = [{ code: 'AGENT_CONVERSATION_READ_CUT_UNAVAILABLE', message: 'This native history page does not establish its changes boundary. The original history remains readable; its changes join is unknown.' }]
      }
    } catch (error) {
      port.signal?.throwIfAborted()
      if (error instanceof ConversationBackfillDeferred) throw error
      rows.length = 0
      nativePage = undefined; checkpoint = state.checkpoint!
      if (state.position.native === undefined) delete after.native; else after.native = state.position.native
      const failure = unavailable(native, error, state.position.native ?? undefined)
      failure.gaps = failure.gaps.map(gap => ({ ...gap, continuation: encode({ ...ref, version: 1, mode: 'inspect', scope: { sources: [native] },
        ...(state.processDetails ? { processDetails: state.processDetails } : {}), ...(state.inputProjection ? { inputProjection: state.inputProjection } : {}),
        checkpoint: { ...state.checkpoint!, scope: { sources: [native] }, cuts: state.checkpoint!.cuts.filter(cut => cut.kind === 'native') },
        position: { ...(state.position.native === undefined ? {} : { native: state.position.native }), capturedBefore: null } }) }))
      coverage[coverage.findIndex(c => c.source.kind === 'native')] = failure;
      after.unavailable = [...(after.unavailable ?? []).filter(value => value.source.kind !== 'native'), failure]
    }
  }
  let capturedMembership: HistoryPosition['captured']
  let unreadCaptured: HistoryPosition['unreadCaptured']
  const captured = state.scope.sources.find(source => source.kind === 'captured')
  if (captured && state.position.capturedCut && state.position.capturedBefore !== null) {
    try {
      // Records first created after the opening cut belong to live reads, not to this page.
      const before = state.position.capturedBefore ?? (capturedThrough === undefined ? undefined : state.position.capturedCut.sequence + 1)
      if (capturedOpening && 'error' in capturedOpening) throw capturedOpening.error
      const order = state.position.capturedOrderBefore
      const page = capturedOpening?.page ?? await port.captured({ epoch: state.position.capturedCut.epoch, throughSequence: capturedThrough ?? state.position.capturedCut.sequence,
        ...(order ? { order: { through: state.position.capturedCut.sequence, before: order } } : before === undefined ? {} : { beforeFirstSequence: before }), limit })
      capturedBodyGap = capturedBodyGaps(page.records)[0]
      const times = page[capturedOrderTimes]
      const ranks: CapturedPageRank[] | undefined = times ? [] : undefined
      const offset = state.position.capturedRank?.offset ?? 0
      let boundaryTime = state.position.capturedRank?.boundaryTime
      for (const [index, record] of page.records.entries()) {
        const [readable] = capturedRows(ref, page.stream.epoch, record)
        const time = times?.get(record.firstSequence)
        if (time !== undefined) {
          // A native tail must pass every preceding captured slot, including retired
          // bodies. Its threshold is the lowest clock so far (native wins unknowns).
          boundaryTime = boundaryTime === undefined ? time
            : time === null || boundaryTime === null ? null : Math.min(boundaryTime, time)
          const rank = { offset: offset + index, boundaryTime }
          ranks!.push(rank)
          if (readable) capturedPageRanks.set(readable, rank)
        }
        if (readable) rows.push(readable)
      }
      if (boundaryTime !== undefined && page.nextOrderBefore)
        after.capturedRank = { offset: offset + page.records.length, boundaryTime }
      else delete after.capturedRank
      capturedMembership = capturedPageMembership(ref, page, ranks)
      if (page.nextOrderBefore) {
        after.capturedOrderBefore = page.nextOrderBefore
        delete after.capturedBefore
      } else {
        after.capturedBefore = page.nextBeforeFirstSequence
        delete after.capturedOrderBefore
      }
      const current = initialCoverage(captured)
      if (after.unavailable) after.unavailable = after.unavailable.filter(value => value.source.kind !== 'captured')
      current.origin = page.stream.origin; current.gaps = [...processReadGaps(ref, page, state.inputProjection), ...page.stream.gaps]
      current.earlier = page.more ? 'more' : page.stream.origin === 'beginning' ? 'complete' : 'unknown-before'
      current.readExtent = { through: String(page.stream.sequence) }
      coverage[coverage.findIndex(value => value.source.kind === 'captured')] = current
      capturedOrderUnconfirmed = capturedOpening?.page[capturedOrderWork] === 'pending' ? true : undefined
      const unread = page.records.flatMap((record, index) => {
        if ('bodyBytes' in record) return [record.firstSequence]
        if (!('item' in record) || record.item !== null) return []
        const rank = ranks?.[index], candidates = rank && candidateRecords?.()
        if (candidates) {
          // The retired version certifies a position for an exact body already in
          // this window. Only the candidate changes, and the source gap stays visible.
          const id = conversationRecordId({ ...ref, source: { kind: 'captured', recordId: record.recordId } })
          const retained = candidates.get(id)
          if (retained?.revision === record.revision && retained.order.kind === 'captured-stream' &&
              retained.order.epoch === page.stream.epoch && retained.order.firstSequence === record.firstSequence &&
              capturedPageRanks.get(retained) === null) {
            const positioned = { ...retained }
            capturedPageRanks.set(positioned, rank)
            candidates.set(id, positioned)
          }
        }
        return [record.firstSequence]
      })
      if (unread.length) unreadCaptured = { through: page.stream.sequence, positions: unread }
    } catch (error) {
      port.signal?.throwIfAborted()
      const failure = unavailable(captured, error)
      failure.gaps = failure.gaps.map(gap => ({ ...gap, continuation: encode({ ...ref, version: 1, mode: 'inspect', scope: { sources: [captured] },
        ...(state.processDetails ? { processDetails: state.processDetails } : {}), ...(state.inputProjection ? { inputProjection: state.inputProjection } : {}),
        checkpoint: { ...state.checkpoint!, scope: { sources: [captured] }, cuts: state.checkpoint!.cuts.filter(cut => cut.kind === 'captured') },
        position: { native: null, ...(state.position.capturedCut ? { capturedCut: state.position.capturedCut } : {}),
          ...(state.position.capturedBefore === undefined ? {} : { capturedBefore: state.position.capturedBefore }),
          ...(state.position.capturedOrderBefore ? { capturedOrderBefore: state.position.capturedOrderBefore, capturedRank: state.position.capturedRank } : {}) } }) }))
      coverage[coverage.findIndex(value => value.source.kind === 'captured')] = failure
      after.unavailable = [...(after.unavailable ?? []).filter(value => value.source.kind !== 'captured'), failure]
    }
  }
  for (const [index, current] of coverage.entries()) {
    const unresolved = current.source.kind === 'native-unavailable' || current.source.kind === 'captured' && !state.position.capturedCut
    if (unresolved && !current.gaps.length) coverage[index] = unresolvedSourceCoverage(current.source)
  }
  return { rows, ...(nativePage ? { nativePage } : {}), ...(capturedMembership ? { capturedMembership } : {}),
    ...(unreadCaptured ? { unreadCaptured } : {}), batch: { index: 0, offset: 0, after, coverage, end: checkpoint,
    ...(capturedBodyGap ? { capturedBodyGap } : {}), ...(capturedOrderUnconfirmed ? { capturedOrderUnconfirmed } : {}),
    more: state.scope.sources.some(source => historyContinues(after, source.kind)) } }
}
function joinOpening(ref: ConversationRef, pages: readonly OpeningPage[], pending: ConversationSourceRef | undefined, committed: boolean) {
  const scope = { sources: [...pages.map(page => page.source), ...(pending ? [pending] : [])].sort((a, b) => Number(a.kind === 'captured') - Number(b.kind === 'captured')) }
  const cuts = pages.flatMap(page => page.loaded.batch.end!.cuts).sort((a, b) => Number(a.kind === 'native') - Number(b.kind === 'native'))
  const checkpoint: ConversationFrontier = { ...ref, scope, cuts, ...(committed ? { inputProjection: 'committed' } : {}) }
  const native = pages.find(page => page.source.kind === 'native'), capture = pages.find(page => page.source.kind === 'captured')
  const position = { ...(native?.position ?? { native: null }), ...(capture?.position ?? { capturedBefore: null }) }
  const after = { ...(native?.loaded.batch.after ?? { native: null }), ...(capture?.loaded.batch.after ?? { capturedBefore: null }) }
  const coverage = scope.sources.map(source => pages.find(page => page.source === source)?.loaded.batch.coverage[0] ?? initialCoverage(source))
  const loaded: LoadedBatch = { ...(native?.loaded.nativePage ? { nativePage: native.loaded.nativePage } : {}),
    ...(capture?.loaded.capturedMembership ? { capturedMembership: capture.loaded.capturedMembership } : {}),
    ...(capture?.loaded.unreadCaptured ? { unreadCaptured: capture.loaded.unreadCaptured } : {}),
    rows: pages.flatMap(page => page.loaded.rows), batch: { index: 0, offset: 0, after, end: checkpoint, coverage,
      more: pages.some(page => page.loaded.batch.more), ...(capture?.loaded.batch.capturedBodyGap ? { capturedBodyGap: capture.loaded.batch.capturedBodyGap } : {}),
      ...(capture?.loaded.batch.capturedOrderUnconfirmed ? { capturedOrderUnconfirmed: true } : {}) } }
  return { scope, checkpoint, position, loaded }
}

/** An unfinished source keeps its own original read until this view consumes or releases it. */
async function independentOpening(ref: ConversationRef, port: ConversationReaderPort, limit: number, committed: boolean, processDetails?: 'deferred' | 'outline') {
  const native = nativeSource(port), controller = new AbortController()
  const cancel = () => controller.abort(port.signal?.reason)
  port.signal?.addEventListener('abort', cancel, { once: true })
  const signal = controller.signal
  const originalPort = { ...port, signal, captured: (query: AgentCapturedTimelineRead) => port.captured(query, signal), nativePage: (cursor: string | undefined, size: number) => port.nativePage(cursor, size, signal),
    ...(port.capturedOpening ? { capturedOpening: (size: number) => port.capturedOpening!(size, signal) } : {}) }
  const page = async (source: ConversationSourceRef, position: Position, opening?: CapturedHistoryOpening): Promise<OpeningPage> => {
    const scope = { sources: [source] }
    const checkpoint: ConversationFrontier = { ...ref, scope, cuts: position.capturedCut ? [{ kind: 'captured', ...position.capturedCut }] : [],
      ...(committed ? { inputProjection: 'committed' } : {}) }
    const loaded = await inspectBatch(ref, originalPort, { ...ref, version: 1, mode: 'inspect', scope, position, checkpoint, ...(processDetails ? { processDetails } : {}), ...(committed ? { inputProjection: 'committed' } : {}) }, limit, undefined, opening)
    return { source, position, loaded }
  }
  const results = new Map<HistorySource, OpeningPage>()
  const capturedRead = discover(ref, originalPort, limit).then(found =>
    page(found.scope.sources.find(source => source.kind === 'captured')!, found.position, found.opening))
  const reads = { captured: capturedRead, native: page(native, {}) }
  const watched = Object.entries(reads).map(async ([key, promise]) => {
    const result = await promise
    results.set(key as HistorySource, result)
    return result
  })
  try {
    const first = await Promise.race(watched)
    // All source work already runnable in this event-loop turn may contribute.
    // A blocked owner never supplies a clock or a deadline to the ready owner.
    if (results.size === 1) await new Promise<void>(resolve => setImmediate(resolve))
    signal.throwIfAborted()
    if (results.size === 2) return { ...joinOpening(ref, [...results.values()], undefined, committed) }
    const key = first.source.kind === 'captured' ? 'native' : 'captured'
    const source: ConversationSourceRef = key === 'native' ? native : { kind: 'captured' }
    const pending: PendingOpening = { source, controller, listeners: new Set() }
    const settle = (result: OpeningResult) => {
      if (signal.aborted) return
      pending.result = result
      for (const notify of pending.listeners) notify(result)
    }
    void reads[key].then(value => settle({ status: 'fulfilled', value }), reason => settle({ status: 'rejected', reason }))
    return { ...joinOpening(ref, [first], source, committed), pending }
  } catch (error) { controller.abort(); throw error }
  finally { port.signal?.removeEventListener('abort', cancel) }
}
// Only the view subscribes to the original promise. Losing a race against
// cancellation cannot detach a .then() from a page that is still opening.
function readOpening(pending: PendingOpening, signal: AbortSignal): Promise<OpeningPage>
function readOpening(pending: PendingOpening, signal: AbortSignal, probe: () => Promise<LoadedBatch>): Promise<OpeningPage | LoadedBatch>
async function readOpening(pending: PendingOpening, signal: AbortSignal, probe?: () => Promise<LoadedBatch>) {
  let notify!: (result: OpeningResult) => void
  const ready = new Promise<OpeningPage>((resolve, reject) => {
    notify = result => {
      if (result.status === 'fulfilled') resolve(result.value)
      // A failed page belongs to its signed continuation. A healthy peer
      // can still answer a changes request independently.
      else if (!probe) reject(result.reason)
    }
  })
  pending.listeners.add(notify)
  try {
    if (pending.result) notify(pending.result)
    return await observeRead(probe ? Promise.race([ready, probe()]) : ready, signal)
  } finally { pending.listeners.delete(notify) }
}

async function firstOpeningUpdate(pending: PendingOpening, port: ConversationReaderPort,
  probe: (reader: ConversationReaderPort) => Promise<LoadedBatch>): Promise<OpeningPage | LoadedBatch> {
  const controller = new AbortController()
  const signals = [pending.controller.signal, controller.signal]
  if (port.signal) signals.push(port.signal)
  const signal = AbortSignal.any(signals)
  const first = await readOpening(pending, signal, () => probe({ ...port, signal }))
  if ('loaded' in first) controller.abort()
  return first
}

function acceptOpeningPage(view: ReadingView, history: HistoryPosition[], page: OpeningPage, catchUp: boolean): LoadedBatch {
  const kind = page.source.kind
  const checkpoint = view.checkpoint, scope = { sources: checkpoint.scope.sources.map(source => source.kind === kind ? page.source : source) }
  const frontier = { ...checkpoint, scope, cuts: [...checkpoint.cuts, ...page.loaded.batch.end!.cuts].sort((a, b) => Number(a.kind === 'native') - Number(b.kind === 'native')) }
  const coverage = view.accepted!.frame.batch.coverage.map(value => value.source.kind === kind ? page.loaded.batch.coverage[0]! : value)
  const head = history.findIndex(position => !position.live), original = history[head]!
  const received = acceptHistoryPosition(undefined, page.loaded, page.position, page.loaded.batch.end!, original.limit, scope)
  const extend = (before: Position, next: Position): Position => {
    if (kind === 'native') {
      const { native: _pending, ...rest } = before
      return { ...rest, ...next }
    }
    const { capturedBefore: _pending, ...rest } = before
    return { ...rest, ...next }
  }
  if (head === history.length - 1) {
    const { only: _firstSource, ...both } = original
    history[head] = { ...both, ...received, position: extend(original.position, received.position),
      after: extend(original.after, received.after), more: original.more || received.more,
      checkpoint: { ...original.checkpoint, scope, cuts: [...original.checkpoint.cuts, ...page.loaded.batch.end!.cuts] } }
  } else {
    // Previously inspected pages stay frozen to their own source. The other
    // source has just established its first position and brings its own tail.
    const tail = history.at(-1)!
    history.push({ ...received, only: kind === 'captured' ? 'captured' : 'native', checkpoint: frontier,
      after: extend(tail.after, received.after), more: tail.more || received.more })
  }
  return { ...page.loaded, batch: { ...page.loaded.batch, end: frontier, coverage, more: catchUp } }
}

async function changesBatch(ref: ConversationRef, port: ConversationReaderPort, state: Cursor, limit: number,
  acceptedOrder: (id: string) => ConversationReadRecord['order'] | undefined, pendingSupplemental?: Readonly<Record<string, string>>,
  acceptedCoverage?: readonly ConversationSourceCoverage[]): Promise<LoadedBatch> {
  const checkpoint = state.checkpoint!, rows: ConversationReadRecord[] = [], cuts = [...checkpoint.cuts]
  const coverage = state.scope.sources.map(source => {
    const previous = acceptedCoverage?.find(item => same(item.source, source))
    return previous && (state.changeSource || previous.current === 'unavailable') ? previous : initialCoverage(source)
  })
  let more = false, nativeRecoveryRange: ConversationChangesPage['nativeRecoveryRange']
  let capturedBodyGap: CapturedBodyGap | undefined, newCaptured: CapturedLiveMember[] | undefined
  let supplementalRecords: LoadedBatch['supplementalRecords'], supplementalUpdates: LoadedBatch['supplementalUpdates']
  for (const source of state.scope.sources) {
    if (state.changeSource && !same(state.changeSource, source)) continue
    const at = coverage.findIndex(c => conversationSourceKey(c.source) === conversationSourceKey(source))
    // An update without an original source cut cannot replace that source's failed page or authorize its retry.
    if (coverage[at]?.current === 'unavailable' && !cuts.some(cut => cut.kind === source.kind)) continue
    if (source.kind === 'native') {
      const cut = cuts.find(c => c.kind === 'native' && c.checkpoint.source.providerId === source.providerId && c.checkpoint.source.nativeSessionId === source.nativeSessionId)
      if (!cut || cut.kind !== 'native') { coverage[at] = unavailable(source, new AgentMuxError('This frontier has no accepted native changes cut; an explicit new checkpoint is required.', 'AGENT_CONVERSATION_CHANGES_UNSUPPORTED')); continue }
      try {
        const upper = state.through?.frontier.cuts.find(c => c.kind === 'native')
        if (state.through && upper?.kind !== 'native') throw new AgentMuxError('The upper frontier lacks this original native source.', 'AGENT_CONVERSATION_SOURCE_UNAVAILABLE')
        if (state.recover && (state.recover.sourceHostId !== ref.hostId || state.recover.frontier.hostId !== ref.hostId || !same(state.recover.frontier.scope, checkpoint.scope))) throw new AgentMuxError('The recovery scope belongs to another original source vector.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
        const original = state.recover?.frontier.cuts.find(c => c.kind === 'native')
        if (state.recover && original?.kind !== 'native') throw new AgentMuxError('Recovery requires the original native sharing cut.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
        const page = await port.nativeChanges(cut.checkpoint, limit, upper?.kind === 'native' ? upper.checkpoint : undefined,
          original?.kind === 'native' ? original.checkpoint : undefined, pendingSupplemental, port.signal)
        if (page.agentSessionId !== ref.agentSessionId || page.hostId !== ref.hostId ||
          page.source.providerId !== source.providerId || page.source.nativeSessionId !== source.nativeSessionId ||
          page.checkpoint.agentSessionId !== ref.agentSessionId || page.checkpoint.source.providerId !== source.providerId || page.checkpoint.source.nativeSessionId !== source.nativeSessionId)
          return fail('The native primitive returned another original source. Its prior cut is retained.')
        const pageWitness = hash(JSON.stringify([cut.checkpoint.cursor, page.checkpoint.cursor]))
        const sourceRows = [...new Map(page.items.map((item, indexInPage) => [item.id, row(ref, { kind: 'native', item }, { kind: 'native-page' as const, source, indexInPage,
          pageWitness, ...(page.digests?.[item.id] ? { recordDigest: page.digests[item.id] } : {}), ...(page.identities?.[item.id] ? { recordIdentity: page.identities[item.id] } : {}) })])).values()]
        nativeRecoveryRange = page.recoveryRange
        const nextCoverage: ConversationSourceCoverage = { ...initialCoverage(source), current: page.more || page.supplementalUnconfirmed ? 'partial' : 'complete-through-cut',
          readExtent: { from: cut.checkpoint.cursor, through: page.checkpoint.cursor },
          gaps: page.supplementalUnconfirmed ? [{ code: 'AGENT_CONVERSATION_SUPPLEMENT_UNAVAILABLE',
            message: 'The supplemental native history could not be confirmed. The original primary records remain available.' }] : [] }
        rows.push(...sourceRows); cuts[cuts.indexOf(cut)] = { kind: 'native', checkpoint: page.checkpoint }
        supplementalRecords = page.supplementalRecords
        supplementalUpdates = page.supplementalUpdates?.filter(item => pendingSupplemental && Object.hasOwn(pendingSupplemental, item.id))
        more ||= page.more; coverage[at] = nextCoverage
      } catch (error) { port.signal?.throwIfAborted(); coverage[at] = unavailable(source, error, cut.checkpoint.cursor) }
    } else if (source.kind === 'captured' && source.epoch) {
      const cut = cuts.find(c => c.kind === 'captured' && c.epoch === source.epoch)
      if (!cut || cut.kind !== 'captured') { coverage[at] = unavailable(source, new AgentMuxError('This frontier has no committed captured cut; retain it and establish a new explicit scope.', 'AGENT_CONVERSATION_SOURCE_UNAVAILABLE')); continue }
      try {
        const upper = state.through?.frontier.cuts.find(c => c.kind === 'captured')
        if (state.through && (upper?.kind !== 'captured' || upper.epoch !== cut.epoch || upper.sequence < cut.sequence)) throw new AgentMuxError('The original captured upper frontier is unavailable or precedes its lower cut.', 'AGENT_CONVERSATION_SOURCE_UNAVAILABLE')
        const throughSequence = upper?.sequence
        const page = await port.captured({ epoch: cut.epoch, afterSequence: cut.sequence, limit,
          ...(throughSequence === undefined ? {} : { throughSequence }) }, port.signal)
        const { stream } = page
        // afterSequence is a query lower bound, not proof the caller's old cut exists.
        if (page.agentSessionId !== ref.agentSessionId || stream.epoch !== cut.epoch || !Number.isSafeInteger(stream.sequence) ||
          cut.sequence > stream.sequence || (throughSequence !== undefined && stream.sequence !== throughSequence))
          return fail('The captured primitive returned another original stream or cut. Its prior cut is retained.')
        const record = page.records.at(-1)
        if (!record && stream.sequence !== cut.sequence) return fail('The captured committed range is unavailable; an empty query cannot advance it.', 'AGENT_CONVERSATION_CAPTURED_GAP')
        if (page.records.some((record, index) => !validCapturedOwner(record, ref.agentSessionId) || !Number.isSafeInteger(record.sequence) ||
            record.sequence <= cut.sequence || record.sequence > stream.sequence || !Number.isSafeInteger(record.firstSequence) || record.firstSequence < 1 || record.firstSequence > record.sequence ||
            index > 0 && record.sequence <= page.records[index - 1]!.sequence))
          return fail('The captured primitive returned records outside its accepted original ordered range. Its prior cut is retained.')
        // A retired body still witnesses the original position of its record.
        const positions = new Map<string, number>()
        for (const record of page.records) {
          const recordId = capturedRecordId(record)
          const id = conversationRecordId({ ...ref, source: { kind: 'captured', recordId } })
          const prior = acceptedOrder(id)
          const firstSequence = positions.get(id) ?? (prior?.kind === 'captured-stream' ? prior.firstSequence : undefined)
          if ((prior?.kind === 'captured-stream' && prior.epoch !== cut.epoch) ||
              (firstSequence !== undefined && record.firstSequence !== firstSequence))
            return fail('The captured primitive changed an accepted original record position. Its prior cut is retained.')
          positions.set(id, record.firstSequence)
        }
        capturedBodyGap = capturedBodyGaps(page.records)[0]
        const from = cut.inputJournal, to = upper?.inputJournal
        // A real empty journal has an identity and sequence zero. A missing
        // boundary cannot authorize an earlier input projected into this batch.
        const invalidBounds = !!upper && !!(from || to) && (!from || !to || from.queueId !== to.queueId ||
          from.incarnation !== to.incarnation || from.sequence > to.sequence)
        let inputGap = invalidBounds
        const sourceRows = page.records.flatMap(record => {
          const origin = 'item' in record ? record.item?.inputOrigin : undefined
          if (upper && origin) {
            if (invalidBounds || !from || !to || origin.queueId !== to.queueId || origin.incarnation !== to.incarnation) {
              inputGap = true
              return []
            }
            if (origin.sequence > to.sequence || origin.sequence <= from.sequence) return []
          }
          return capturedRows(ref, cut.epoch, record)
        })
        // Count physical first positions, including retired bodies and inputs
        // excluded by the journal cut. Only accepted bodies are readable here.
        const readable = new Set(sourceRows.map(record => record.reference!.source.recordId))
        newCaptured = page.records.filter(record => record.sequence === record.firstSequence).map(record => {
          const recordId = capturedRecordId(record)
          return { recordId, firstSequence: record.firstSequence, readable: readable.has(recordId),
            ...(!state.through && 'bodyBytes' in record ? { detailRevision: record.revision } : {}) }
        })
        const sequence = record?.sequence ?? cut.sequence
        // Without this version's input origin the frozen journal range cannot grant a detail read.
        const missing = state.through ? [] : processReadGaps(ref, page, state.inputProjection)
        if (state.through && page.records.some(record => 'bodyBytes' in record)) inputGap = true
        const bodyUnavailable=Boolean(capturedBodyGap)
        const gaps=inputGap?[...(bodyUnavailable?page.stream.gaps.slice(0,-1):page.stream.gaps),{code:'AGENT_CONVERSATION_INPUT_SOURCE_UNCONFIRMED',message:'Original input journal membership is outside or unconfirmed for this frozen range. Retain the original Session.'},...(bodyUnavailable?page.stream.gaps.slice(-1):[])]:page.stream.gaps
        const nextCoverage: ConversationSourceCoverage = { source, origin: stream.origin, readExtent: { from: String(cut.sequence), through: String(sequence) }, earlier: stream.origin === 'beginning' ? 'complete' : 'unknown-before', current: sequence < stream.sequence || bodyUnavailable || inputGap || missing.length ? 'partial' : 'complete-through-cut', gaps: [...missing, ...gaps] }
        // A partial batch may leave inputs from this same journal range on
        // the next page. Advancing both cuts now would silently exclude them.
        const inputJournal = invalidBounds || sequence < stream.sequence ? cut.inputJournal : (upper ?? stream).inputJournal
        rows.push(...sourceRows); cuts[cuts.indexOf(cut)] = { kind: 'captured', epoch: cut.epoch, sequence, ...(inputJournal ? { inputJournal } : {}) }
        more ||= sequence < stream.sequence; coverage[at] = nextCoverage
      } catch (error) { port.signal?.throwIfAborted(); coverage[at] = unavailable(source, error, String(cut.sequence)) }
    } else coverage[at] = unresolvedSourceCoverage(source)
  }
  return { rows, ...(newCaptured?.length ? { newCaptured } : {}), ...(supplementalRecords ? { supplementalRecords } : {}),
    ...(supplementalUpdates ? { supplementalUpdates } : {}),
    batch: { index: 0, offset: 0, after: state.position, coverage, ...(capturedBodyGap ? { capturedBodyGap } : {}), end: { ...checkpoint, cuts }, more, ...(nativeRecoveryRange ? { nativeRecoveryRange } : {}) } }
}

function releaseLiveChanges(view: ReadingView, work = view.liveChanges) {
  if (!work) return
  if (view.liveChanges === work) delete view.liveChanges
  for (const source of work.remaining) source.controller.abort(new AgentMuxError('The original conversation catch-up ended.', 'AGENT_SESSION_HISTORY_CANCELLED'))
  for (const frame of view.snapshots.values()) if (frame.liveChanges?.work === work) delete frame.liveChanges
}

function retainLiveChanges(view: ReadingView, consumed?: Snapshot['liveChanges']) {
  const work = view.liveChanges
  if (!work) return
  const accepted = consumed?.work === work ? consumed : undefined
  const cuts = view.checkpoint.cuts
  for (const [source, cut] of work.next) if (!cuts.some(value => same(value, cut))) work.next.delete(source)
  work.remaining = work.remaining.filter(source => {
    if (accepted?.sources.includes(source)) {
      if (source.refresh || source.ready()?.batch.more) work.next.set(source.source, cuts.find(cut => cut.kind === source.source.kind)!)
    } else if (cuts.some(cut => same(cut, source.lower))) return true
    source.controller.abort()
    return false
  })
  if (!work.remaining.length && !work.next.size) releaseLiveChanges(view, work)
}

function retainsLiveCoverage(prior: Batch['coverage'], next: Batch['coverage']): boolean {
  return next.every(current => {
    const accepted = prior.find(source => same(source.source, current.source))
    return accepted && accepted.origin === current.origin && same(accepted.gaps, current.gaps) &&
      (accepted.current === current.current || accepted.current === 'partial' && current.current === 'complete-through-cut' && !current.gaps.length)
  })
}

function sameLiveBatch(loaded: LoadedBatch, lower: ConversationFrontier, prior: Batch['coverage']): boolean {
  return !loaded.rows.length && !loaded.supplementalUpdates?.length && !loaded.batch.more && !loaded.batch.capturedBodyGap &&
    !loaded.batch.nativeRecoveryRange && same(loaded.batch.end, lower) && retainsLiveCoverage(prior, loaded.batch.coverage)
}

function emptySourceSample(source: SourceDelta, coverage: Batch['coverage']) {
  const sample = source.ready()
  if (!sample) return false
  const cut = sample.batch.end?.cuts.find(cut => cut.kind === source.source.kind)
  return !sample.rows.length && !sample.supplementalUpdates?.length && !sample.batch.more && !sample.batch.capturedBodyGap &&
    !sample.batch.nativeRecoveryRange && same(cut, source.lower) &&
    retainsLiveCoverage(coverage, sample.batch.coverage.filter(entry => same(entry.source, source.source)))
}

function liveBatchCanJoin(work: LiveChanges | undefined, limit: number, capturedBudget: number | undefined): boolean {
  return !work?.readers || work.limit === limit && !work.remaining.some(delta =>
    delta.source.kind === 'captured' && delta.capturedBudget !== capturedBudget)
}

/** One live view owns these bounded reads. Response paging and an unrelated source's commit do not restart them. */
function startLiveChanges(ref: ConversationRef, port: ConversationReaderPort, state: Cursor, view: ReadingView,
  limit: number, capturedBudget: number | undefined, supplemental: Readonly<Record<string, string>> | undefined, refresh: boolean): LiveChanges {
  const lower = state.checkpoint!, coverage = view.accepted!.frame.batch.coverage
  // A concurrent reader owns its original sample until its last response.
  if (refresh && view.liveChanges?.readers) delete view.liveChanges
  if (view.liveChanges?.limit !== limit) releaseLiveChanges(view)
  const work = view.liveChanges ??= { remaining: [], limit, next: new Map(lower.scope.sources.map(source =>
    [source, lower.cuts.find(cut => cut.kind === source.kind)!])), readers: 0 }
  if (refresh) {
    // Keep a pending read or actual progress. Discarding either on every
    // wake can starve a slow source. An old empty sample cannot cover a wake.
    work.remaining = work.remaining.filter(delta => !emptySourceSample(delta, coverage))
    work.next.clear()
    for (const source of lower.scope.sources) {
      const retained = work.remaining.find(delta => delta.source.kind === source.kind)
      if (retained) retained.refresh = true
      else work.next.set(source, lower.cuts.find(cut => cut.kind === source.kind)!)
    }
  }
  // Only the captured process projection uses this budget at its source.
  const captured = !work.readers && work.remaining.find(source => source.source.kind === 'captured')
  if (captured && captured.capturedBudget !== capturedBudget) {
    work.remaining = work.remaining.filter(source => source !== captured)
    captured.controller.abort()
    work.next.set(captured.source, captured.lower)
  }
  if (work.next.size) {
    const lifetime = (view.liveLifetime ??= new AbortController()).signal
    const acceptedRows = view.rows
    let orders: Map<string, ConversationReadRecord['order']> | undefined
    for (const [source, cut] of work.next) {
      const controller = new AbortController()
      const signal = AbortSignal.any([lifetime, controller.signal])
      let ready: LoadedBatch | undefined
      const sample = async (): Promise<LoadedBatch> => {
        const result = await changesBatch(ref, { ...port, signal }, { ...state, changeSource: source }, work.limit,
          id => (orders ??= new Map(acceptedRows.map(record => [record.id, record.order]))).get(id), supplemental, coverage)
        // A stale empty sample still owes a fresh read. Between requests,
        // leave its cut for the next reader to coalesce with any new wake.
        if (delta.refresh && sameLiveBatch(result, lower, coverage)) {
          signal.throwIfAborted()
          if (!work.readers) {
            work.remaining = work.remaining.filter(other => other !== delta)
            work.next.set(source, cut)
            return result
          }
          delete delta.refresh
          return sample()
        }
        ready = result
        return result
      }
      const delta: SourceDelta = { source, lower: cut, controller, read: sample(), ready: () => ready,
        ...(source.kind === 'captured' && capturedBudget !== undefined ? { capturedBudget } : {}) }
      void delta.read.catch(() => {}) // Release may cancel this source before a caller attaches.
      work.remaining.push(delta)
    }
    work.next.clear()
  }
  return work
}

async function readLiveChanges(port: ConversationReaderPort, state: Cursor, view: ReadingView,
  work: LiveChanges, refresh: boolean): Promise<{ loaded: LoadedBatch; pendingOnly: boolean; receipt: NonNullable<Snapshot['liveChanges']> }> {
  const lower = state.checkpoint!, coverage = view.accepted!.frame.batch.coverage
  const baseRevision = view.revision
  const sources = [...work.remaining]
  let ready = sources.filter(source => source.ready())
  try {
    if (!ready.length) {
      await observeRead(Promise.race(sources.map(source => source.read)), port.signal)
      // Coalesce peers already runnable on this turn, as on first opening.
      if (sources.some(source => !source.ready())) await observeRead(new Promise<void>(resolve => setImmediate(resolve)), port.signal)
      ready = sources.filter(source => source.ready())
    }
    // A new joint sample can settle its empty side without a new revision.
    // An ordinary continuation waits for the outstanding read, avoiding a poll.
    const emptyFirst = ready.length < sources.length && ready.every(source => emptySourceSample(source, coverage))
    if (emptyFirst && !refresh) {
      await observeRead(Promise.all(sources.map(source => source.read)), port.signal)
      ready = sources
    }
    port.signal?.throwIfAborted()
    const native = ready.find(source => source.source.kind === 'native')?.ready()
    const captured = ready.find(source => source.source.kind === 'captured')?.ready()
    const more = ready.length < sources.length || ready.some(source => source.refresh || source.ready()!.batch.more)
    const byKind = (kind: ConversationSourceRef['kind']) => kind === 'native' ? native : kind === 'captured' ? captured : undefined
    const loaded: LoadedBatch = { ...native, ...captured, rows: [...native?.rows ?? [], ...captured?.rows ?? []],
      batch: { ...native?.batch, ...captured?.batch, index: 0, offset: 0, after: state.position, more,
        coverage: coverage.map(entry => byKind(entry.source.kind)?.batch.coverage.find(result => same(result.source, entry.source)) ?? entry),
        end: { ...lower, cuts: lower.cuts.map(cut => byKind(cut.kind)?.batch.end?.cuts.find(loadedCut => loadedCut.kind === cut.kind) ?? cut) } } }
    return { loaded, pendingOnly: emptyFirst && refresh, receipt: { work, sources: ready } }
  } catch (error) {
    port.signal?.throwIfAborted()
    if (view.revision !== baseRevision)
      return fail('Another read advanced the accepted window. Read its complete original window to recover.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
    throw error
  }
}
type NativeCut = Extract<ConversationFrontier['cuts'][number], { kind: 'native' }>
type CapturedCut = Extract<ConversationFrontier['cuts'][number], { kind: 'captured' }>
function liveNativeRevision(record: ConversationReadRecord): string {
  return isCompleteConversationRecord(record) && record.original.kind === 'native' && record.original.item.contentParts.some(part => part.kind === 'resource' && part.resourceType === 'text')
    ? conversationContentRevision(record) : record.revision
}
function nativeLiveMemberIndex(members: NativeLiveReceipt['members']): Map<string, number> {
  let positions = nativeLiveMemberIndexes.get(members)
  if (!positions) { positions = new Map(members.map(([id], index) => [id, index])); nativeLiveMemberIndexes.set(members, positions) }
  return positions
}

function supplementalMembers(items: readonly ConversationReadRecord[], candidates?: Readonly<Record<string, string>>) {
  return Object.fromEntries(candidates ? items.flatMap(row => {
    const id = row.reference!.source.recordId
    return row.original.kind === 'native' && Object.hasOwn(candidates, id) ? [[id, { token: candidates[id]!, originalRevision: liveNativeRevision(row) }] as const] : []
  }) : [])
}

function supplementalVersion(ref: ConversationRef, prior: ConversationReadRecord, update: AgentSessionHistoryItem) {
  if (prior.original.kind !== 'native' || prior.original.item.kind !== update.kind) return
  const { followUpPrompts: _previous, ...original } = prior.original.item
  return row(ref, { kind: 'native', item: { ...original, contentParts: update.contentParts,
    ...(update.followUpPrompts ? { followUpPrompts: update.followUpPrompts } : {}) } }, prior.order)
}

function acceptedSupplementalRecords(history: readonly HistoryPosition[], rows: readonly ConversationReadRecord[]) {
  const pending = new Map(history.flatMap(position => position.native && position.supplemental
    ? [[position.native.witness, position.supplemental] as const] : []))
  if (!pending.size) return
  const selected = rows.flatMap(record => {
    const position = record.order.kind === 'native-page' ? pending.get(record.order.pageWitness ?? '') : undefined
    const id = record.reference!.source.recordId
    const member = position && Object.hasOwn(position, id) ? position[id] : undefined
    return member && !member.accepted && member.originalRevision === liveNativeRevision(record) ? [[record.reference!.source.recordId, member.token]] : []
  })
  return selected.length ? Object.fromEntries(selected) as Readonly<Record<string, string>> : undefined
}

function acceptSupplementalUpdates(ref: ConversationRef, history: HistoryPosition[], loaded: LoadedBatch,
  records: ReadonlyMap<string, ConversationReadRecord>) {
  const checkpoint = loaded.batch.end?.cuts.find((cut): cut is NativeCut => cut.kind === 'native')?.checkpoint
  if (!checkpoint || !loaded.supplementalUpdates?.length) return
  const appended = new Set(loaded.rows.map(record => record.id))
  for (const item of loaded.supplementalUpdates) {
    const source = { kind: 'native' as const, ...checkpoint.source, recordId: item.id }
    const id = conversationRecordId({ ...ref, source })
    const prior = records.get(id)
    if (!prior || prior.original.kind !== 'native' || appended.has(id)) continue
    const index = history.findIndex(position => position.native?.witness === (prior.order.kind === 'native-page' && prior.order.pageWitness) &&
      position.supplemental && Object.hasOwn(position.supplemental, item.id))
    if (index === -1) continue
    const position = history[index]!, member = position.supplemental![item.id]!
    if (member.accepted) continue
    const updated = supplementalVersion(ref, prior, item)
    if (!updated || updated.revision === prior.revision) continue
    history[index] = { ...position, supplemental: { ...position.supplemental,
      [item.id]: { ...member, accepted: { checkpoint, revision: liveNativeRevision(updated) } } } }
    loaded.rows.push(updated)
  }
}

/** Navigation verifies the original position before applying corrections accepted by this view. */
async function replaySupplementalUpdates(ref: ConversationRef, port: ConversationReaderPort, position: HistoryPosition, loaded: LoadedBatch,
  records: ReadonlyMap<string, ConversationReadRecord>) {
  const { rows } = loaded
  const batches = new Map<NativeConversationCheckpoint, Record<string, string>>()
  const found = new Map(rows.flatMap((record, index) => record.original.kind === 'native' ? [[record.reference!.source.recordId, index] as const] : []))
  for (const [id, member] of Object.entries(position.supplemental ?? {})) {
    const index = found.get(id)
    if (!member.accepted || index === undefined) continue
    const retained = records.get(rows[index]!.id)
    if (retained && liveNativeRevision(retained) === member.accepted.revision) { rows[index] = retained; continue }
    const batch = batches.get(member.accepted.checkpoint) ?? Object.create(null) as Record<string, string>
    batch[id] = member.token
    batches.set(member.accepted.checkpoint, batch)
  }
  const unavailableIndexes: number[] = []
  for (const [checkpoint, batch] of batches) {
    const remaining = new Set(Object.keys(batch))
    try {
      const page = await port.nativeChanges(checkpoint, 1, checkpoint, undefined, batch)
      if (page.hostId === ref.hostId && page.agentSessionId === ref.agentSessionId && same(page.source, checkpoint.source) &&
          page.checkpoint.cursor === checkpoint.cursor) {
        for (const item of page.supplementalUpdates ?? []) {
          const index = found.get(item.id), revision = position.supplemental?.[item.id]?.accepted?.revision
          if (index === undefined || !remaining.has(item.id) || !revision) continue
          const updated = supplementalVersion(ref, rows[index]!, item)
          if (updated && liveNativeRevision(updated) === revision) { rows[index] = updated; remaining.delete(item.id) }
        }
      }
    } catch { port.signal?.throwIfAborted() }
    for (const id of remaining) {
      const index = found.get(id)!, record = rows[index]!
      unavailableIndexes.push(index)
      const at = loaded.batch.coverage.findIndex(entry => entry.source.kind === 'native' && same(checkpoint.source,
        { providerId: entry.source.providerId, nativeSessionId: entry.source.nativeSessionId }))
      const coverage = loaded.batch.coverage[at]
      if (coverage) {
        loaded.batch.coverage[at] = { ...coverage, current: 'partial', gaps: [...coverage.gaps, {
          code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE', message: 'The accepted supplemental version is unavailable. The original reading position is retained.',
          ...(record.reference ? { record: record.reference } : {})
        }] }
      }
    }
  }
  for (const index of unavailableIndexes.sort((left, right) => right - left)) rows.splice(index, 1)
}
async function replayNativeRange(ref: ConversationRef, port: ConversationReaderPort, witness: string, positions: ReadonlyMap<string, number>,
  originals: Map<number, ConversationReadRecord>, range: NativeLiveRange, selected?: ReadonlySet<number>) {
  for (let cut = range.from, more = true; more;) {
    const page = await port.nativeChanges(cut, LIVE_SPAN_RECORDS, range.through)
    if (page.hostId !== ref.hostId || page.agentSessionId !== ref.agentSessionId || page.checkpoint.agentSessionId !== ref.agentSessionId ||
        !same(page.source, range.through.source) || !same(page.checkpoint.source, range.through.source))
      return fail('The native primitive returned another original source. The displayed originals remain available.')
    for (const item of page.items) {
      const indexInPage = positions.get(item.id)
      if (indexInPage === undefined || selected && !selected.has(indexInPage)) continue
      const record = row(ref, { kind: 'native', item }, { kind: 'native-page', source: page.source, pageWitness: witness, indexInPage,
        ...(page.digests?.[item.id] ? { recordDigest: page.digests[item.id] } : {}), ...(page.identities?.[item.id] ? { recordIdentity: page.identities[item.id] } : {}) })
      originals.set(indexInPage, record)
    }
    if (page.more && page.checkpoint.cursor === cut.cursor) return fail('The original native live range did not advance.')
    more = page.more; cut = page.checkpoint
  }
}

/** A frozen older page can locate the first occurrence of an already known
 * Provider record. Keep the verified physical pages unchanged for replay and
 * transfer only the body's read receipt and its canonical navigation boundary. */
function locateEarlierNativeVersions(ref: ConversationRef, history: HistoryPosition[], index: number,
  rows: readonly ConversationReadRecord[], locations: ReadonlyMap<string, NativeLocation>) {
  const relocated = new Map<string, NativeLocation>()
  let pages: Map<string, number> | undefined
  for (const record of rows) {
    const id = record.reference!.source.recordId, order = record.order, location = locations.get(id)
    if (order.kind !== 'native-page' || order.recordIdentity !== 'protocol' || !location?.revisioned ||
        location.witness === order.pageWitness) continue
    pages ??= new Map(history.flatMap((page, at) => page.native ? [[page.native.witness, at] as const] : []))
    const at = pages.get(location.witness)
    if (at === undefined || at >= index) continue
    const old = history[at]!, current = history[index]!
    const members = old.live?.native?.members, originalIds = old.native?.ids ?? members?.map(member => member[0])
    if (!originalIds || originalIds[location.offset] !== id) continue
    const moved = [...(old.moved?.ids ?? []), id], removed = new Set(moved)
    const remaining = originalIds.filter(raw => !removed.has(raw))
    const key = (raw: string) => conversationRecordId({ ...ref, source: { kind: 'native', ...order.source, recordId: raw } })
    history[at] = { ...old, moved: { ids: moved, ...(remaining.length ? { first: key(remaining[0]!), last: key(remaining.at(-1)!) } : {}) } }

    const live = members?.[location.offset], receipt = old.live?.native
    let revision = old.revisions && Object.hasOwn(old.revisions, id) ? old.revisions[id] : undefined
    if (!revision && live && receipt) revision = { range: live[2] ?? { from: receipt.from, through: receipt.through }, revision: live[1] }
    if (revision) history[index] = { ...current, revisions: { ...current.revisions, [id]: revision } }
    else {
      const witness = old.versionPages && Object.hasOwn(old.versionPages, id) ? old.versionPages[id]! : location.witness
      history[index] = { ...current, versionPages: { ...current.versionPages, [id]: witness } }
    }
    relocated.set(id, { witness: current.native!.witness, offset: order.indexInPage, revisioned: true })
  }
  return relocated
}

async function replayInspectedVersionPages(ref: ConversationRef, port: ConversationReaderPort, history: HistoryPosition[],
  position: HistoryPosition, loaded: LoadedBatch, retained: ReadonlyMap<string, ConversationReadRecord>, retry: () => string) {
  const latest = position.versionPages!, pages = new Map<string, Map<string, ConversationReadRecord>>()
  const missing: ConversationSourceCoverage['gaps'][number][] = [], failures = new Map<string, ConversationSourceCoverage['gaps'][number]>()
  const out: ConversationReadRecord[] = []
  for (const original of loaded.rows) {
    const id = original.reference!.source.recordId, order = original.order
    if (order.kind !== 'native-page' || !Object.hasOwn(latest, id) || Object.hasOwn(position.revisions ?? {}, id)) { out.push(original); continue }
    let body = retained.get(original.id)
    if (!body) {
      const witness = latest[id]!
      let members = pages.get(witness)
      if (!members) {
        members = new Map(); pages.set(witness, members)
        const owner = history.find(page => page.native?.witness === witness)
        try {
          // The latest body is read only from the exact physical page that
          // previously supplied it. The current file tail cannot replace it.
          if (owner && (owner.head || owner.position.native)) {
            const page = owner.head?.page ?? await port.nativePage(owner.position.native!, owner.limit)
            const originals = page.items.map((item, offset) => row(ref, { kind: 'native', item },
              { kind: 'native-page', source: page.source, pageWitness: witness, indexInPage: offset }))
            if (page.agentSessionId === ref.agentSessionId && same(page.source, order.source) &&
                page.nextCursor === owner.after.native && page.changesCursor === owner.checkpoint.cuts.find(cut => cut.kind === 'native')?.checkpoint.cursor &&
                owner.native?.membership === hash(JSON.stringify(originals.map(record => [record.id, record.revision]))))
              for (const value of originals) members.set(value.id, value)
          }
        } catch (error) { port.signal?.throwIfAborted(); failures.set(witness, unavailable({ kind: 'native', ...order.source }, error).gaps[0]!) }
      }
      body = members.get(original.id)
    }
    if (body) out.push({ ...body, order })
    else missing.push({ ...(failures.get(latest[id]!) ?? { code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE',
      message: 'The accepted native version is unavailable on its original page.' }), ...(original.reference ? { record: original.reference } : {}),
      ...(!missing.length ? { continuation: retry() } : {}) })
  }
  loaded.rows = out
  if (missing.length) loaded.batch.coverage = loaded.batch.coverage.map(source => source.source.kind === 'native'
    ? { ...source, current: 'partial', gaps: [...source.gaps, ...missing] } : source)
}

/** The frozen physical page was verified before its accepted replacement ranges are replayed. */
async function replayInspectedRevisions(ref: ConversationRef, port: ConversationReaderPort, position: HistoryPosition, loaded: LoadedBatch,
  retained: ReadonlyMap<string, ConversationReadRecord>, retry: () => string) {
  const revisions = position.revisions!, native = position.native!
  const positions = new Map(native.ids!.map((id, offset) => [id, offset]))
  const originals = new Map<number, ConversationReadRecord>(), ranges = new Map<NativeLiveRange, Set<number>>()
  for (const record of loaded.rows) {
    const id = record.reference!.source.recordId, offset = positions.get(id)
    if (record.original.kind !== 'native' || offset === undefined || !Object.hasOwn(revisions, id)) continue
    const member = revisions[id]!, existing = retained.get(record.id)
    if (existing && liveNativeRevision(existing) === member.revision) { originals.set(offset, existing); continue }
    const selected = ranges.get(member.range) ?? new Set<number>(); selected.add(offset); ranges.set(member.range, selected)
  }
  const at = loaded.batch.coverage.findIndex(entry => entry.source.kind === 'native')
  const coverage = loaded.batch.coverage[at]!
  const failures = new Map<NativeLiveRange, ConversationSourceCoverage['gaps'][number]>()
  for (const [range, selected] of ranges) {
    try { await replayNativeRange(ref, port, native.witness, positions, originals, range, selected) }
    catch (error) { port.signal?.throwIfAborted(); failures.set(range, unavailable(coverage.source, error).gaps[0]!) }
  }
  const missing: ConversationSourceCoverage['gaps'][number][] = []
  loaded.rows = loaded.rows.flatMap(frozen => {
    const id = frozen.reference!.source.recordId, offset = positions.get(id)
    if (frozen.original.kind !== 'native' || offset === undefined || !Object.hasOwn(revisions, id)) return [frozen]
    const replacement = originals.get(offset)
    if (replacement?.order.kind === 'native-page' && liveNativeRevision(replacement) === revisions[id]!.revision)
      return [{ ...replacement, order: { ...replacement.order, pageWitness: native.witness, indexInPage: offset } }]
    missing.push({ ...(failures.get(revisions[id]!.range) ?? {
      code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE', message: 'The accepted native revision is unavailable at its original position.'
    }), ...(frozen.reference ? { record: frozen.reference } : {}), ...(!missing.length ? { continuation: retry() } : {}) })
    return []
  })
  if (missing.length) loaded.batch.coverage[at] = { ...coverage, current: 'partial', gaps: [...coverage.gaps, ...missing] }
}

/** Revisit each original source independently; a failed source leaves its exact span retryable. */
async function liveSpanBatch(ref: ConversationRef, port: ConversationReaderPort, scope: ConversationFrontier['scope'], span: HistoryPosition, frontier: ConversationFrontier): Promise<LoadedBatch> {
  const rows: ConversationReadRecord[] = [], coverage = scope.sources.map(initialCoverage)
  let capturedBodyGap: CapturedBodyGap | undefined
  const nativeReceipt = scope.sources.some(source => source.kind === 'native') && span.live!.native
  const capturedReceipt = scope.sources.some(source => source.kind === 'captured') && span.live!.captured
  if (nativeReceipt) {
    const { from, through, members } = nativeReceipt
    const at = scope.sources.findIndex(source => source.kind === 'native'), native = scope.sources[at]!
    try {
      const positions = nativeLiveMemberIndex(members), originals = new Map<number, ConversationReadRecord>()
      const replay = (range: NativeLiveRange, selected?: ReadonlySet<number>) =>
        replayNativeRange(ref, port, span.native!.witness, positions, originals, range, selected)
      await replay(nativeReceipt)
      const replacements = new Map<NativeLiveRange, Set<number>>()
      for (const [index, [, revision, replacement]] of members.entries()) {
        const existing = originals.get(index)
        if (!replacement || existing && liveNativeRevision(existing) === revision) continue
        const selected = replacements.get(replacement) ?? new Set<number>(); selected.add(index); replacements.set(replacement, selected)
      }
      for (const [range, selected] of replacements) await replay(range, selected)
      const sourceRows = members.map(([, revision], index) => {
        const record = originals.get(index)
        if (!record || liveNativeRevision(record) !== revision) return fail('The native live range no longer matches its accepted originals. The displayed originals remain available.')
        return record
      })
      rows.push(...sourceRows)
      coverage[at] = { ...initialCoverage(native), current: 'complete-through-cut', readExtent: { from: from.cursor, through: through.cursor } }
    } catch (error) { port.signal?.throwIfAborted(); coverage[at] = unavailable(native, error, from.cursor) }
  }
  if (capturedReceipt && span.captured) {
    const at = scope.sources.findIndex(source => source.kind === 'captured'), source = scope.sources[at]!
    const cut = frontier.cuts.find((cut): cut is CapturedCut => cut.kind === 'captured')!
    const from = String(capturedReceipt[0]!.firstSequence - 1)
    try {
      const page = await port.captured({ epoch: cut.epoch, throughSequence: cut.sequence, beforeFirstSequence: capturedReceipt.at(-1)!.firstSequence + 1, limit: capturedReceipt.length })
      if (page.agentSessionId !== ref.agentSessionId || page.stream.epoch !== cut.epoch || page.stream.sequence !== cut.sequence || page.records.length !== capturedReceipt.length)
        return fail('The captured live range no longer matches its accepted original positions. The displayed originals remain available.')
      const sourceRows = page.records.flatMap((record, index) => {
        const original = capturedReceipt[capturedReceipt.length - index - 1]!
        if (record.firstSequence !== original.firstSequence || original.recordId !== capturedRecordId(record) ||
            !validCapturedOwner(record, ref.agentSessionId))
          return fail('The captured live range no longer matches its accepted original positions. The displayed originals remain available.')
        return original.readable ? capturedRows(ref, cut.epoch, record) : []
      })
      capturedBodyGap = capturedBodyGaps(page.records)[0]
      rows.push(...sourceRows)
      // An unread position in a frozen journal range did not authorize a detail
      // capability. Replaying its physical membership cannot grant one later.
      const selected = page.records.filter((record, index) => {
        const member = capturedReceipt[capturedReceipt.length - index - 1]!
        return member.readable || member.detailRevision === record.revision
      })
      const missing = processReadGaps(ref, { ...page, records: selected }, frontier.inputProjection)
      coverage[at] = { source, origin: page.stream.origin, readExtent: { from, through: String(cut.sequence) }, earlier: page.stream.origin === 'beginning' ? 'complete' : 'unknown-before', current: capturedBodyGap || missing.length ? 'partial' : 'complete-through-cut', gaps: [...missing, ...page.stream.gaps] }
    } catch (error) { port.signal?.throwIfAborted(); coverage[at] = unavailable(source, error, from) }
  }
  return { rows, batch: { index: 0, offset: 0, after: {}, coverage, ...(capturedBodyGap ? { capturedBodyGap } : {}), end: frontier, more: false } }
}
/** Record source positions and versions before the window can evict their bodies. */
function recordLiveSpan(history: HistoryPosition[], loaded: LoadedBatch, lower: ConversationFrontier, records: ReadonlyMap<string, ConversationReadRecord>,
  locations: ReadonlyMap<string, NativeLocation>, detached: Set<string>): boolean {
  const from = lower.cuts.find((cut): cut is NativeCut => cut.kind === 'native')?.checkpoint
  const through = loaded.batch.end?.cuts.find((cut): cut is NativeCut => cut.kind === 'native')?.checkpoint
  const capturedLower = lower.cuts.find((cut): cut is CapturedCut => cut.kind === 'captured')?.sequence ?? 0
  const captured = loaded.newCaptured ?? []
  const nativeRange = from && through ? { from, through } : undefined
  const nativeRows = loaded.rows.filter(row => row.original.kind === 'native')
  let pages: Map<string, number> | undefined
  const additions = new Map<string, ConversationReadRecord>()
  let restoresNativePosition = false
  for (const record of nativeRows) {
    const id = record.reference!.source.recordId, owner = locations.get(id)
    if (owner && nativeRange) {
      let index = 0
      if (history[0]?.native?.witness !== owner.witness) {
        pages ??= new Map(history.flatMap((position, index) => position.native ? [[position.native.witness, index] as const] : []))
        index = pages.get(owner.witness)!
      }
      const offset = owner.offset, span = history[index]!, receipt = span.live?.native, revision = liveNativeRevision(record)
      const prior = records.get(record.id)
      const priorRevision = receipt?.members[offset]?.[1] ?? span.revisions?.[id]?.revision ?? (prior && liveNativeRevision(prior))
      if (priorRevision !== revision) {
        const supplemental = { ...span.supplemental }
        delete supplemental[id]
        Object.assign(supplemental, supplementalMembers([record], loaded.supplementalRecords))
        if (receipt) {
          const members = receipt.members.slice(); members[offset] = [id, revision, nativeRange]
          history[index] = { ...span, live: { ...span.live, native: { ...receipt, members } }, supplemental }
        } else history[index] = { ...span, supplemental, revisions: { ...span.revisions, [id]: { range: nativeRange, revision } } }
      }
      if (record.order.kind === 'native-page') record.order = { ...record.order, pageWitness: owner.witness, indexInPage: offset }
      if (!prior) {
        if (receipt) restoresNativePosition = true
        else detached.add(record.id)
      }
    } else if (!records.has(record.id)) additions.set(id, record)
  }
  for (const record of loaded.rows) {
    if (record.order.kind !== 'captured-stream' || record.order.firstSequence > capturedLower || records.has(record.id)) continue
    const { firstSequence } = record.order
    const index = history.findIndex(span => {
      const members = span.live?.captured
      return members && members[0]!.firstSequence <= firstSequence && members.at(-1)!.firstSequence >= firstSequence
    })
    if (index < 0) continue
    const span = history[index]!, members = span.live!.captured!, position = members.findIndex(member => member.firstSequence === firstSequence)
    const original = members[position]
    if (!original || original.readable || original.recordId !== record.reference!.source.recordId) continue
    const readable = members.slice(); readable[position] = { ...original, readable: true }
    history[index] = { ...span, live: { ...span.live, captured: readable }, ...capturedLiveExtent(readable) }
  }
  const native = [...additions.values()]
  if (!native.length && !captured.length) return restoresNativePosition
  const newest = history[0], lastNative = newest?.live?.native
  const mergeNativeRanges = !native.length || !lastNative || lastNative.through.replayGroup === through?.replayGroup
  const extend = newest?.live && mergeNativeRanges &&
    (newest.native?.count ?? 0) + native.length <= LIVE_SPAN_RECORDS &&
    (newest.live.captured?.length ?? 0) + captured.length <= LIVE_SPAN_RECORDS ? newest : undefined
  const nativeReceipt = extend?.live?.native, capturedReceipt = captured.length ? [...extend?.live?.captured ?? [], ...captured] : extend?.live?.captured
  const base = nativeReceipt?.members.length ?? 0, witness = extend?.native?.witness ?? (native[0]?.order.kind === 'native-page' ? native[0].order.pageWitness! : '')
  native.forEach((row, index) => { row.order = { ...row.order as Extract<ConversationSourceRecord['order'], { kind: 'native-page' }>, pageWitness: witness, indexInPage: base + index } })
  const updatedNative = native.length && from && through ? { from: nativeReceipt?.from ?? from, through,
    members: [...nativeReceipt?.members ?? [], ...native.map(record => [record.reference!.source.recordId, liveNativeRevision(record)] as const)] } : nativeReceipt
  const span: HistoryPosition = { position: {}, after: {}, checkpoint: extend?.checkpoint ?? lower, limit: LIVE_SPAN_RECORDS, more: false,
    live: { ...(capturedReceipt ? { captured: capturedReceipt } : {}), ...(updatedNative ? { native: updatedNative } : {}) },
    ...(native.length ? { native: { witness, first: extend?.native?.first ?? native[0]!.id, last: native.at(-1)!.id, count: base + native.length } } : extend?.native ? { native: extend.native } : {}),
    ...capturedLiveExtent(capturedReceipt),
    ...(loaded.supplementalRecords || extend?.supplemental ? { supplemental: { ...extend?.supplemental,
      ...supplementalMembers(native, loaded.supplementalRecords) } } : {}) }
  if (extend) history[0] = span; else history.unshift(span)
  return restoresNativePosition
}
function capturedLiveExtent(members: readonly CapturedLiveMember[] | undefined): Pick<HistoryPosition, 'captured'> {
  const readable = members?.filter(member => member.readable)
  return readable?.length ? { captured: { first: readable[0]!.firstSequence, last: readable.at(-1)!.firstSequence, count: readable.length } } : {}
}
async function anchorBatch(input: ConversationRef, port: ConversationReaderPort, state: Cursor, anchor: ConversationVersionedAnchor) {
  const reference = anchor.record, rows: ConversationReadRecord[] = [], source = reference.source, coverage = state.scope.sources.map(initialCoverage)
  try {
    if (source.kind === 'native') {
      const item = await port.nativeRecord(source, source.recordId, state.checkpoint?.cuts.find((cut): cut is NativeCut => cut.kind === 'native')?.checkpoint), value = row(input, { kind: 'native', item }, { kind: 'native-page', source, indexInPage: 0 })
      if (value.revision !== anchor.revision) return fail('This original native version is unavailable; latest content cannot replace the anchor.')
      rows.push(value)
    } else {
      const cut = anchor.frontier.frontier.cuts.find(c => c.kind === 'captured')
      if (!cut || cut.kind !== 'captured') return fail('The original captured anchor has no accepted cut.')
      const page = await port.captured({ epoch: cut.epoch, throughSequence: cut.sequence, recordId: source.recordId, recordRevision: anchor.revision, limit: 1 }), record = page.records[0]
      if (!record || !('item' in record) || record.item === null)
        return fail(capturedBodyGaps(page.records)[0]?.message ?? 'The original captured version is unavailable; latest content cannot replace it.')
      rows.push(row(input, { kind: 'captured', item: record.item }, { kind: 'captured-stream', epoch: cut.epoch, firstSequence: record.firstSequence }, record.revision))
    }
  } catch (error) {
    port.signal?.throwIfAborted()
    const kind = source.kind, index = coverage.findIndex(c => c.source.kind === kind)
    if (index >= 0) coverage[index] = { ...unavailable(coverage[index]!.source, error), gaps: [{ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE', message: error instanceof Error ? error.message : 'The original version is unavailable.', record: reference }] }
  }
  return { rows, batch: { index: 0, offset: 0, after: { native: null, capturedBefore: null }, coverage, more: false } as Batch }
}
/** The view's captured cut once live reading advanced it past this page's opening cut. The view's scope
 * names one captured epoch and changes reads refuse any other, so both cuts are of the same stream. */
function acceptedCapturedSequence(frontier: ConversationFrontier, position: Position): number | undefined {
  const cut = frontier.cuts.find(cut => cut.kind === 'captured'), opening = position.capturedCut
  return cut?.kind === 'captured' && opening && cut.sequence > opening.sequence ? cut.sequence : undefined
}
/** Freeze a new physical history page, or verify the original membership of every source read again. */
function acceptHistoryPosition(previousPosition: HistoryPosition | undefined, loaded: LoadedBatch, position: Position,
  checkpoint: ConversationFrontier, limit: number, scope: ConversationFrontier['scope'], only?: HistorySource): HistoryPosition {
  const page = loaded.nativePage
  const native = loaded.rows.filter(row => row.original.kind === 'native')
  if (previousPosition?.native) for (const row of native) if (row.order.kind === 'native-page') row.order = { ...row.order, pageWitness: previousPosition.native.witness }
  const observed: HistoryPosition = { ...(only ? { only } : {}), position: { ...position, ...(page?.replayCursor ? { native: page.replayCursor } : {}) },
    after: loaded.batch.after, checkpoint: loaded.batch.end ?? checkpoint, limit,
    more: only ? scope.sources.some(source => historyContinues(loaded.batch.after, source.kind)) : loaded.batch.more,
    ...(native.length && native[0]!.order.kind === 'native-page' ? { native: { witness: native[0]!.order.pageWitness!,
      first: native[0]!.id, last: native.at(-1)!.id, count: native.length, ids: native.map(row => row.reference!.source.recordId),
      membership: hash(JSON.stringify(native.map(row => [row.id, row.revision]))) } } : {}),
    ...(loaded.capturedMembership ? { captured: loaded.capturedMembership } : {}),
    ...(loaded.unreadCaptured ? { unreadCaptured: loaded.unreadCaptured } : {}),
    ...(page?.supplementalRecords ? { supplemental: supplementalMembers(native, page.supplementalRecords) } : {}),
    ...(page && !page.replayCursor && position.native === undefined ? { head: { page, rows: native } } : {}) }
  if (previousPosition) {
    // Reopening an original position may report a failure for one source.
    // Check each successful source against its own frozen membership and
    // continuation. The failed source's original index remains retryable.
    const unavailable = (kind: HistorySource) => (only !== undefined && only !== kind) || loaded.batch.coverage.some(source => source.source.kind === kind && source.current === 'unavailable')
    const nativeChanged = !unavailable('native') && (!same(previousPosition.native, observed.native) || previousPosition.after.native !== observed.after.native)
    const capturedChanged = !unavailable('captured') && (!same(previousPosition.captured, observed.captured) ||
      previousPosition.after.capturedBefore !== observed.after.capturedBefore || !same(previousPosition.after.capturedOrderBefore, observed.after.capturedOrderBefore) ||
      !same(previousPosition.after.capturedCut, observed.after.capturedCut))
    if (nativeChanged || capturedChanged) return fail('The original page no longer has its accepted record boundaries. Its displayed originals remain available.')
    if (!unavailable('captured') && !same(previousPosition.unreadCaptured, observed.unreadCaptured)) {
      const { unreadCaptured: _oldUnreadCut, ...original } = previousPosition
      return observed.unreadCaptured ? { ...original, unreadCaptured: observed.unreadCaptured } : original
    }
  }
  return previousPosition ?? observed
}
/** Only replay a complete adjacent contribution at its accepted cut. */
function retainedHistoryPage(latest: Snapshot, position: HistoryPosition, current: readonly ConversationReadRecord[], only?: HistorySource): LoadedBatch | undefined {
  const native = only !== 'captured' ? position.native : undefined
  const captured = only !== 'native' ? position.captured : undefined
  const capturedMembers = captured?.orderedMembers ? new Set(captured.orderedMembers) : undefined
  const belongs = (row: ConversationReadRecord) => row.order.kind === 'native-page'
    ? native && row.order.pageWitness === native.witness
    : captured && row.order.kind === 'captured-stream' && (capturedMembers?.has(row.order.firstSequence) ??
      (row.order.firstSequence >= captured.first && row.order.firstSequence <= captured.last))
  const count = (native?.count ?? 0) + (captured?.count ?? 0)
  if (!count) return
  let rows = latest.rows.filter(belongs)
  if (rows.length < count) rows = [...new Map([...rows, ...current.filter(belongs)].map(row => [row.id, row])).values()]
  if (rows.length !== count) return
  const coverage = latest.batch.coverage.filter(source => !only || source.source.kind === only)
  // The pinned frame proves the records and cut. Its read extent may describe
  // a different page and must not be reported for this adjacent replay.
  return { rows, batch: { index: 0, offset: 0, after: position.after, end: latest.checkpoint, more: position.more,
    coverage: coverage.map(source => source.current === 'unavailable' ? source : { ...source, readExtent: { through: 'accepted-records' } }) } }
}
/** Original accepted page adjacency, never timestamps or opaque-cursor ordering. */
function historyNavigation(rows: readonly ConversationReadRecord[], history: readonly HistoryPosition[], frontier: ConversationFrontier,
  coverage: readonly ConversationSourceCoverage[], evicted: EvictedPositions, attempt?: Cursor): HistoryNavigation {
  // One short-lived inventory of the bounded accepted frame. Original page
  // adjacency metadata never causes a rescan of every row for every old page.
  const native = new Map<string, Set<string>>(), captured: number[] = []
  for (const row of rows) {
    if (row.order.kind === 'captured-stream') captured.push(row.order.firstSequence)
    else if (row.order.kind === 'native-page' && row.order.pageWitness) {
      const ids = native.get(row.order.pageWitness) ?? new Set<string>(); ids.add(row.id); native.set(row.order.pageWitness, ids)
    }
  }
  captured.sort((a, b) => a - b)
  const capturedAvailable = new Set(captured)
  const lower = (value: number) => { let from = 0, to = captured.length; while (from < to) { const mid = (from + to) >>> 1; if (captured[mid]! < value) from = mid + 1; else to = mid }; return from }
  const nativeBoundary = (page: HistoryPosition) => page.moved ?? page.native
  const capturedCut = frontier.cuts.find(cut => cut.kind === 'captured')
  const capturedAttempt = requestedHistoryPage(attempt, 'captured')
  const present = history.map((page, index) => {
    const boundary = nativeBoundary(page)
    const ids = page.native ? native.get(page.native.witness) : undefined
    const ordered = page.captured?.orderedMembers
    const from = page.captured && !ordered ? lower(page.captured.first) : 0, to = page.captured && !ordered ? lower(page.captured.last + 1) : 0
    const visible = ordered ? ordered.filter(position => capturedAvailable.has(position)).length : to - from
    // A physically selected header consumes its original boundary even when its body is unread.
    const witness = page.unreadCaptured
    const unread = witness && capturedCut?.kind === 'captured' && capturedCut.sequence === witness.through &&
      (visible || capturedAttempt === index) ? witness.positions : undefined
    return {
      native: boundary?.first && boundary.last ? { count: ids?.size ?? 0, earlier: !ids?.has(boundary.first), newer: !ids?.has(boundary.last) } : null,
      captured: page.captured ? { count: visible || unread?.length || 0,
        earlier: !capturedAvailable.has(page.captured.first) && !unread?.includes(page.captured.first),
        newer: !capturedAvailable.has(page.captured.last) && !unread?.includes(page.captured.last) } : null
    }
  })
  // Skip positions without this source's original contribution. A surviving
  // captured record cannot stand in for the native frontier of a mixed page.
  const adjacent = (start: number, direction: 1 | -1, source?: 'native' | 'captured'): number | null => {
    let index = start
    while (index >= 0 && index < history.length && (source ? !present[index]![source] : !present[index]!.native && !present[index]!.captured)) index += direction
    if (index < history.length) return index >= 0 ? index : null
    const tail = history.at(-1)
    if (!tail?.more || source && !historyContinues(tail.after, source)) return null
    return history.length
  }
  const unavailable = coverage.some(entry => entry.current === 'unavailable')
  for (const side of ['older', 'newer'] as const) {
    const edge = evicted[side]
    if (!edge) continue
    const { native: n, captured: c } = edge
    if (n && native.get(n.witness)?.has(n.id)) delete edge.native
    if (c !== undefined && capturedAvailable.has(c)) delete edge.captured
  }
  if (!present.some(page => page.native?.count || page.captured?.count)) {
    const source = coverage.find(entry => entry.current !== 'unavailable' && (entry.source.kind === 'native' || entry.source.kind === 'captured'))?.source.kind
    const available: { source: HistorySource; older: number | null; newer: number | null } | null = source === 'native' || source === 'captured' ? { source, older: adjacent(0, 1, source), newer: null } : null
    return { older: adjacent(0, 1), newer: null, evicted, ...(unavailable ? { available } : {}) }
  }
  const returnPage = (source: HistorySource, side: HistoryDirection, at?: number) => {
    const edge = evicted[side]?.[source]
    if (edge === undefined) return null
    const matches = (page: HistoryPosition) => typeof edge === 'number' ? page.captured && (page.captured.orderedMembers?.includes(edge) ??
      (page.captured.first <= edge && edge <= page.captured.last)) : page.native?.witness === edge.witness
    if (at !== undefined) {
      const page = history[at]
      return page && matches(page) ? at : null
    }
    const index = history.findIndex(matches)
    return index < 0 ? null : index
  }
  const edges = (['native', 'captured'] as const).flatMap(source => {
    if (!present.some(page => page[source])) return []
    const first = present.findIndex(page => page[source]?.count)
    const last = present.length - 1 - [...present].reverse().findIndex(page => page[source]?.count)
    if (first < 0) {
      // A late source's first page can be anywhere in the history array. Its
      // eviction records the return side; an unvisited tail is still Earlier.
      const tail = history.at(-1)!
      const unread = source === 'native' ? typeof tail.after.native === 'string' : historyContinues(tail.after, source)
      return [{ source, older: returnPage(source, 'older') ?? (tail.more && unread ? history.length : null),
        newer: returnPage(source, 'newer') }]
    }
    return [{ source, older: present[last]![source]!.earlier ? last : adjacent(last + 1, 1, source),
      newer: present[first]![source]!.newer ? first : adjacent(first - 1, -1, source) }]
  })
  if (attempt?.pageIndex !== undefined) for (const edge of edges) {
    const index = requestedHistoryPage(attempt, edge.source)
    if (index !== undefined && history[index]?.[edge.source] && coverage.some(entry => entry.source.kind === edge.source && entry.current === 'unavailable')) {
      edge[attempt.direction ?? 'older'] = index
    }
  }
  const select = (direction: HistoryDirection): [number | null, HistoryPages?] => {
    let native = edges.find(edge => edge.source === 'native')?.[direction]
    let captured = edges.find(edge => edge.source === 'captured')?.[direction]
    // Trimming marks the displaced edge of the whole window. A peer's evicted
    // member still belongs to its exact original page when that page is revisited.
    const opposite = direction === 'older' ? 'newer' : 'older'
    if (native == null && captured != null) native = returnPage('native', opposite, captured)
    if (captured == null && native != null) captured = returnPage('captured', opposite, native)
    if (native == null) return captured == null ? [null] : [captured, { captured }]
    return native === captured ? [native] : [native, { native, ...(captured != null ? { captured } : {}) }]
  }
  const [older, olderPages] = select('older'), [newer, newerPages] = select('newer')
  const readable = unavailable ? edges.find(edge => coverage.some(entry => entry.source.kind === edge.source && entry.current !== 'unavailable')) : undefined
  return { older, newer, olderPages, newerPages, evicted, ...(unavailable ? { available: readable ?? null } : {}) }
}
async function read(input: ConversationTimelineReadInput | ConversationChangesInput, port: ConversationReaderPort, mode: Cursor['mode'], record?: ConversationItemRef, locate = false, groupOffset = 0): Promise<AgentConversationReadPage | ConversationChangesPage> {
  port.signal?.throwIfAborted()
  const ref = { hostId: input.hostId, agentSessionId: input.agentSessionId }
  const target = { ...ref, hostId: port.readHostId ?? ref.hostId }
  const refreshSources = 'refreshSources' in input && input.refreshSources === true
  const relativeView = mode === 'changes' ? originalRelativeConversationView(input.view) : undefined
  const relativeCursor = originalRelativeConversationView(input.cursor)
  const ranges = conversationViewUpdatePrefix(mode === 'changes' ? relativeView : relativeCursor) === CONVERSATION_VIEW_RANGE_PREFIX
  const inputView = relativeView ?? input.view
  const committedInput = port.committedInput ?? conversationReadIntent(input, ref).committedInput
  let state: Cursor
  let selectedGroup: ConversationGroupSpan | undefined
  let capturedOpening: CapturedHistoryOpening | undefined
  let first: Awaited<ReturnType<typeof independentOpening>> | undefined
  if (input.cursor) {
    state = decode(relativeCursor ?? input.cursor, ref, mode)
    if (state.snapshotId ? Boolean(state.ranges) !== ranges : ranges && mode === 'inspect' && state.pageIndex === undefined)
      return fail('This continuation changed its original window representation.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
    if (state.group) {
      if (input.view) return fail('Opening an exact process group creates its own child view.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
      const token = state.group, parent = port.state.get(token.parent, ref, state.scope)
      // Only an accepted frame can give custody of one exact version to a child view.
      for (const frame of parent.snapshots.values()) {
        const span = frame.acceptedWindow && frame.outline?.groups.get(token.id)
        if (span && span.entry.group.revision === token.revision && span.entry.group.read === input.cursor) { selectedGroup = span; break }
      }
      if (!selectedGroup) return fail('This exact process group is no longer retained by the original reading window.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
      state = { ...ref, version: 1, mode: 'inspect', scope: selectedGroup.checkpoint.scope, checkpoint: selectedGroup.checkpoint, position: {}, processDetails: 'deferred', groupOffset,
        ...(selectedGroup.checkpoint.inputProjection ? { inputProjection: selectedGroup.checkpoint.inputProjection } : {}) }
    }
    if (state.anchor && !state.viewId && input.view) return fail('An exact detail continuation opens its own reading window.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
    if (mode === 'changes' && !same(state.recover, (input as ConversationChangesInput).recover)) return fail('The continuation changed its original recovery scope.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
    if (mode === 'changes' && !same(state.through, (input as ConversationChangesInput).through)) return fail('The continuation changed its original upper frontier.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
    if (mode === 'changes' && !same(state.changeSource, (input as ConversationChangesInput).source)) return fail('The continuation changed the original live source it advances.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
    const requestedAnchor = 'anchor' in input ? input.anchor : undefined
    if (mode === 'changes' && !same(state.checkpoint, (input as ConversationChangesInput).checkpoint.frontier) || !same(state.record, record) || !same(state.anchor, requestedAnchor ?? (state.gapDetail ? state.anchor : undefined))) return fail('The continuation belongs to another original frontier or anchor.')
  } else if (mode === 'inspect' && input.view && !('anchor' in input && input.anchor) && !('record' in input && input.record) && !('nativeSource' in input && input.nativeSource)) {
    state = decode(input.view, ref, 'inspect')
    if (!state.viewId) return fail('This read does not name an original accepted view.')
    const retained = port.state.get(state.viewId, ref, state.scope)
    const accepted = retained.accepted
    if (!accepted) return fail('The original accepted view frame is unavailable. Its source and displayed originals are retained.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
    state = { ...state, checkpoint: accepted.frame.checkpoint, snapshotId: accepted.id, batch: { index: 0, offset: 0 } }
  } else if (mode === 'changes') {
    const checkpoint = (input as ConversationChangesInput).checkpoint.frontier
    if (committedInput !== Boolean(checkpoint.inputProjection)) return fail('The cut does not match the original view input projection.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
    const { through, source } = input as ConversationChangesInput
    if (through && !same(through.frontier.scope, checkpoint.scope)) return fail('The upper frontier belongs to another original source scope.')
    state = { ...ref, version: 1, mode, scope: checkpoint.scope, checkpoint, ...(through ? {through} : {}), ...(source ? { changeSource: source } : {}),
      ...('recover' in input && input.recover ? { recover: input.recover } : {}), position: {} }
  } else if ('anchor' in input && input.anchor) state = { ...ref, version: 1, mode, scope: input.anchor.frontier.frontier.scope, checkpoint: input.anchor.frontier.frontier, anchor: input.anchor, position: {} }
  else if (!locate && nativeSource(port).kind === 'native') {
    first = await independentOpening(ref, port, input.limit ?? 30, committedInput, input.processDetails)
    state = { ...ref, version: 1, mode, scope: first.scope, position: first.position, checkpoint: first.checkpoint }
  }
  else {
    const { scope, position, opening } = await discover(ref, port, input.limit ?? 30)
    capturedOpening = opening
    const checkpoint: ConversationFrontier = { ...ref, scope, cuts: position.capturedCut ? [{ kind: 'captured', ...position.capturedCut }] : [], ...(committedInput ? { inputProjection: 'committed' } : {}) }
    // The native page establishes its own boundary. A nearby tail probe
    // cannot qualify that page or consume records before it is read.
    state = { ...ref, version: 1, mode, scope, checkpoint, position }
  }
  if (input.cursor || input.view) {
    const prior = input.cursor ? state : decode(inputView!, ref, 'inspect')
    if (prior.processDetails !== input.processDetails) return fail('The continuation changed its original process detail representation.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
  }
  if (input.processDetails) state.processDetails = input.processDetails
  if (committedInput) state.inputProjection = 'committed'
  if (ranges) state.ranges = true
  if (record) state.record = record
  const requestedPreservation = mode === 'inspect' && 'preserveCurrent' in input && input.preserveCurrent === true
  if (state.snapshotId) {
    if (Boolean(state.preserveCurrent) !== requestedPreservation) return fail('The wire continuation changed its original window preservation policy.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
  } else if (requestedPreservation) {
    if (!state.viewId || state.pageIndex === undefined || state.batch || state.anchor) return fail('Window preservation requires an original adjacent page.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
    state.preserveCurrent = true
  }
  const preserveCurrent = state.preserveCurrent === true
  if (input.view) {
    const token = decode(inputView!, ref, 'inspect')
    if (!token.viewId || !Number.isSafeInteger(token.viewRevision) || token.snapshotId || !same(token.scope, state.scope) || state.viewId && state.viewId !== token.viewId) return fail('The view belongs to another original accepted scope.')
    if (!state.viewId) { state.viewId = token.viewId; state.viewRevision = token.viewRevision! }
  }
  const created = !state.viewId
  const view = state.viewId ? port.state.get(state.viewId, ref, state.scope)
    : port.state.create(ref, state.checkpoint!, state.processDetails, 'retainLatest' in input && input.retainLatest)
  if (view.processDetails !== state.processDetails) return fail('The accepted view changed its original process detail representation.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
  if (selectedGroup) view.group = selectedGroup
  if (view.group && mode === 'changes') return fail('The process group is frozen at its original reading cut.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
  if (first && 'pending' in first && first.pending) view.pendingOpening = first.pending
  let delivered = false, liveWork: LiveChanges | undefined
  try {
    state.viewId = view.id
    if (mode === 'changes' && view.anchor) return fail('This view inspects one exact original version. Reopen history explicitly to follow later changes.')
    const unchanged = (snapshot: Snapshot, snapshotId: string, more = state.unchanged === 'pending'): ConversationChangesPage => {
      const accepted = snapshot.acceptedWindow
      if (!relativeView || !accepted || accepted.view !== relativeView || !same(state.checkpoint, snapshot.checkpoint))
        return fail('The unchanged read does not match its original accepted window.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
      const checkpoint = { ...target, sourceHostId: ref.hostId, frontier: snapshot.checkpoint }
      const budgetBytes = input.maxBytes ?? CONVERSATION_DEFAULT_READ_BYTES
      const receipt: ConversationChangesPage = { ...target, sourceHostId: ref.hostId, scope: state.scope,
        ...(state.processDetails ? { processDetails: state.processDetails } : {}), coverage: snapshot.coverage,
        order: { ...snapshot.order, direction: 'newest-first' }, items: [], nextCursor: null, budgetBytes,
        window: { ...accepted, checkpoint, replay: encode({ ...state, snapshotId, unchanged: more ? 'pending' : true }) },
        checkpoint, more, update: 'unchanged' }
      if (Buffer.byteLength(JSON.stringify(receipt)) > budgetBytes)
        return fail('The accepted conversation receipt cannot fit this budget. Increase maxBytes; its original cut remains valid.', 'AGENT_SESSION_HISTORY_BUDGET')
      port.signal?.throwIfAborted()
      return parseConversationChangesPageForWindow(receipt, { ...input, ...target, checkpoint } as ConversationChangesInput)
    }
    const pending = state.opening || mode === 'changes' && !state.changeSource && !state.through && !state.recover ? view.pendingOpening : undefined
    let late = pending?.result?.status === 'fulfilled' ? pending.result.value : undefined
    if (state.opening && !state.snapshotId && pending && !late) {
      if (state.viewRevision !== view.revision) return fail('The original pending source belongs to a different window revision.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
      const signal = port.signal ? AbortSignal.any([port.signal, pending.controller.signal]) : pending.controller.signal
      late = await readOpening(pending, signal)
    }
    // A partial empty receipt can keep the very same checkpoint. A plain
    // continuation must now follow the new sample, while a signed cursor
    // still names its exact frozen response, even across concurrent readers.
    const sample = (view.liveSample ?? 0) + (refreshSources ? 1 : 0)
    const requestKey = hash(JSON.stringify([mode, relativeView && !state.changeSource ? sample : undefined, state.latest ? view.revision : state.viewRevision ?? view.revision, state.checkpoint, state.through, state.recover, state.changeSource,
      state.position, state.groupOffset, state.opening, state.anchor, state.pageIndex, state.sourcePages, state.availableSource, state.direction, state.latest, preserveCurrent, state.processDetails, state.ranges]))
    if (!state.snapshotId) {
      const repeated = [...view.snapshots].find(([, snapshot]) => snapshot.requestKey === requestKey)
      if (repeated) { state.snapshotId = repeated[0]; state.batch = { index: 0, offset: 0 } }
    }
    let snapshot: Snapshot
    const freeze = (candidate: Snapshot, baseRevision: number) => {
      state.viewRevision = baseRevision; state.snapshotId = mintObjectId(); state.batch = { index: 0, offset: 0 }
      view.snapshots.set(state.snapshotId, candidate)
      if (view.snapshots.size > 3) for (const id of view.snapshots.keys()) {
        if (id === view.accepted?.id || id === view.latest?.id) continue
        view.snapshots.delete(id)
        break
      }
    }
    if (state.snapshotId) {
      const retained = view.snapshots.get(state.snapshotId)
      if (retained && state.unchanged) return unchanged(retained, state.snapshotId)
      if (!retained || !state.batch) return fail('The original frozen window expired. Retain its exact anchor and displayed originals.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
      snapshot = retained
    } else if (view.group && state.groupOffset !== undefined) {
      const { members, checkpoint, coverage, order } = view.group
      if (state.viewRevision !== undefined && state.viewRevision !== view.revision) return fail('The child reading window already moved to another frozen group page.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
      const offset = state.groupOffset, units = members.slice(offset, offset + (input.limit ?? 30))
      snapshot = { rows: [], batch: { index: 0, offset: 0, after: {}, coverage, end: checkpoint, more: false }, units, coverage,
        order, groupOffset: offset,
        revision: view.revision + 1, checkpoint, requestKey, outside: { older: null, newer: null }, history: [], inputAdoption: { witnesses: [] }, inputRecords: [],
        navigation: { older: null, newer: null, evicted: {} }, ...(offset + units.length < members.length ? { groupNext: offset + units.length } : {}) }
      freeze(snapshot, view.revision)
    } else if (state.latest) {
      const latest = view.latest?.frame
      if (!latest || state.viewRevision === undefined || state.viewRevision > view.revision || !same(state.scope, latest.checkpoint.scope))
        return fail('The retained latest page no longer matches this reading operation.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
      state.checkpoint = latest.checkpoint
      const { acceptedWindow: _acceptedWindow, relative: _relative, pendingFragment: _fragment, ...original } = latest
      snapshot = { ...original, revision: view.revision + 1, requestKey }
      freeze(snapshot, view.revision)
    } else {
      if (state.viewRevision !== undefined && state.viewRevision !== view.revision || mode === 'changes' && view.revision > 0 && !same(view.checkpoint, state.checkpoint)) return fail('This operation does not continue the accepted window revision and original source cut.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
      if (refreshSources) view.liveSample = sample
      const baseRevision = view.revision
      const history = [...view.history], pageIndex = state.pageIndex ?? history.length
      // Signed navigation names a position already owned by this view revision.
      const requestedPosition = state.pageIndex === undefined ? state.position : history[pageIndex]?.position ?? history.at(-1)!.after
      const requestedNativePage = requestedHistoryPage(state, 'native')
      const nativePosition = requestedNativePage === undefined ? undefined : history[requestedNativePage]
      let relocated: ReadonlyMap<string, NativeLocation> | undefined
      let indexed: Map<string, ConversationReadRecord> | undefined
      let reusedLatest = false
      const indexAccepted = () => indexed ??= new Map(view.rows.map(record => [record.id, record]))
      const inspectPosition = async (index: number, requested?: HistorySource, retainPeerCoverage = false): Promise<LoadedBatch> => {
        if (index > history.length) return fail('The original page position is not adjacent to this window.')
        const previousPosition = history[index], tail = history.at(-1)
        const only = requested ?? previousPosition?.only
        const position = only ? previousPosition?.position ?? tail!.after : requestedPosition
        const checkpoint = only ? previousPosition?.checkpoint ?? tail!.checkpoint : state.checkpoint!
        const scope = only ? { sources: state.scope.sources.filter(source => source.kind === only) } : state.scope
        const limit = previousPosition?.limit ?? input.limit ?? 30
        const latest = state.direction === 'newer' ? view.latest?.frame : undefined
        const retained = latest && previousPosition && latest.history[index] === previousPosition &&
          same(latest.checkpoint, view.checkpoint) ? retainedHistoryPage(latest, previousPosition, view.rows, only) : undefined
        if (retained) {
          reusedLatest = true
          if (only && (!requested || retainPeerCoverage))
            retained.batch.coverage.push(...view.accepted!.frame.batch.coverage.filter(entry => entry.source.kind !== only))
          return retained
        }
        const originalPort = previousPosition?.head ? { ...port, nativePage: async () => previousPosition.head!.page } : port
        const loaded = first?.loaded ?? (previousPosition?.live ? await liveSpanBatch(ref, port, scope, previousPosition, view.checkpoint)
          : await inspectBatch(ref, originalPort, { ...state, position, checkpoint, scope }, limit,
            state.pageIndex !== undefined ? acceptedCapturedSequence(view.checkpoint, position) : undefined, capturedOpening, indexAccepted))
        if (!state.anchor && !previousPosition?.live) {
          const peer = view.pendingOpening?.source.kind === 'captured' ? 'native' : 'captured'
          history[index] = acceptHistoryPosition(previousPosition, loaded, position, checkpoint, limit, state.scope,
            only ?? (view.pendingOpening ? peer : undefined))
        }
        if (only !== 'captured' && !state.anchor) {
          if (!previousPosition && loaded.nativePage?.revisionedIds?.length && history.length > 1)
            relocated = locateEarlierNativeVersions(ref, history, index, loaded.rows, view.nativeLocations)
          const original = history[index]!
          if (original.moved) {
            const moved = new Set(original.moved.ids)
            loaded.rows = loaded.rows.filter(row => row.original.kind !== 'native' || !moved.has(row.reference!.source.recordId))
          }
          const retry = () => {
            // A gap retry starts a complete read independent of the failed expansion policy.
            const { ranges: _ranges, preserveCurrent: _preservation, ...absolute } = state
            return encode({ ...absolute, viewRevision: view.revision + 1 })
          }
          if (original.versionPages) await replayInspectedVersionPages(ref, port, history, original, loaded, indexAccepted(), retry)
          if (original.revisions) await replayInspectedRevisions(ref, port, original, loaded, indexAccepted(), retry)
          if (previousPosition?.supplemental) await replaySupplementalUpdates(ref, port, previousPosition, loaded, indexAccepted())
        }
        if (only && (!requested || retainPeerCoverage)) {
          // This original position was opened by one source. Its neighbour's
          // prior coverage still describes the other source in this view.
          loaded.batch.coverage.push(...view.accepted!.frame.batch.coverage.filter(entry => entry.source.kind !== only))
        }
        return loaded
      }
      const inspect = async () => {
        if (state.availableSource) return inspectPosition(pageIndex, state.availableSource, true)
        const pages = state.sourcePages
        if (!pages) return inspectPosition(pageIndex)
        if (pages.native === undefined) return inspectPosition(pages.captured, 'captured', true)
        if (pages.captured === undefined) return inspectPosition(pages.native, 'native', true)
        const native = await inspectPosition(pages.native, 'native')
        const captured = await inspectPosition(pages.captured, 'captured')
        const { capturedMembership, unreadCaptured } = captured
        return { ...native, ...(capturedMembership ? { capturedMembership } : {}), ...(unreadCaptured ? { unreadCaptured } : {}),
          rows: [...native.rows, ...captured.rows], batch: { ...native.batch,
            coverage: [...native.batch.coverage, ...captured.batch.coverage], more: native.batch.more || captured.batch.more,
            ...(captured.batch.capturedBodyGap ? { capturedBodyGap: captured.batch.capturedBodyGap } : {}) } }
      }
      const supplemental = mode === 'changes' && !state.through && !state.recover ? acceptedSupplementalRecords(history, view.rows) ?? {} : undefined
      const limit = input.limit ?? 30
      const capturedBudget = state.processDetails ? input.maxBytes ?? CONVERSATION_DEFAULT_READ_BYTES : undefined
      if (relativeView && !state.changeSource && !state.through && !state.recover && !pending && view.accepted &&
          state.checkpoint?.cuts.length === 2 && state.scope.sources.length === 2 && (refreshSources || liveBatchCanJoin(view.liveChanges, limit, capturedBudget))) {
        liveWork = startLiveChanges(ref, port, state, view, limit, capturedBudget, supplemental, refreshSources)
        liveWork.readers++
      }
      const live = liveWork ? await readLiveChanges(port, state, view, liveWork, refreshSources) : undefined
      const probe = (reader: ConversationReaderPort) => changesBatch(ref, reader, state, limit,
        id => indexAccepted().get(id)?.order, supplemental, view.accepted?.frame.batch.coverage)
      const update = late ?? live?.loaded ?? (mode === 'changes'
        ? pending && relativeView ? await firstOpeningUpdate(pending, port, probe) : await probe(port)
        : state.anchor ? await anchorBatch(ref, port, state, state.anchor) : await inspect())
      if (baseRevision !== view.revision)
        return fail('Another read advanced the accepted window. Read its complete original window to recover.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
      let loaded: LoadedBatch
      if ('loaded' in update) {
        late = update
        loaded = acceptOpeningPage(view, history, late, mode === 'changes')
      } else loaded = update
      if (!late && mode === 'changes' && view.pendingOpening && view.accepted) {
        const pendingKind = view.pendingOpening.source.kind
        loaded.batch.coverage = loaded.batch.coverage.map(source => source.source.kind === pendingKind
          ? view.accepted!.frame.batch.coverage.find(entry => entry.source.kind === pendingKind)! : source)
      }
      // A healthy later read still has the earlier gap in this view's body extent.
      const capturedBodyGap = loaded.batch.capturedBodyGap ?? view.capturedBodyGap
      if (capturedBodyGap && !loaded.batch.capturedBodyGap) loaded.batch.coverage = loaded.batch.coverage.map(source => source.source.kind === 'captured' && !source.gaps.some(gap => same(gap, capturedBodyGap))
        ? { ...source, current: source.current === 'complete-through-cut' ? 'partial' : source.current, gaps: [...source.gaps, capturedBodyGap] } : source)
      if (loaded.batch.capturedOrderUnconfirmed || view.accepted?.frame.batch.capturedOrderUnconfirmed) {
        loaded.batch.capturedOrderUnconfirmed = true
        loaded.batch.coverage = loaded.batch.coverage.map(source => withCapturedOrderingGap(source, capturedBodyGap))
      }
      if (relativeView && state.viewRevision === view.revision && view.accepted) {
        const prior = view.accepted
        // The accepted cut is identical. Keep its historical extent and compare
        // the source observations from this tail read.
        if (!prior.frame.batch.coverage.some(entry => entry.gaps.some(isCapturedProcessDetailGap)) &&
            (live?.pendingOnly || sameLiveBatch(loaded, state.checkpoint!, prior.frame.batch.coverage))) {
          retainLiveChanges(view, live?.receipt)
          delivered = true
          return unchanged(prior.frame, prior.id, live?.pendingOnly)
        }
      }
      // Only a new revision needs a new opening continuation. Signing it before
      // the equality check makes an unchanged pending source appear different.
      if (!late && view.pendingOpening && !state.anchor) {
        const pendingSource = view.pendingOpening.source
        const continuation = encode({ ...ref, version: 1, mode: 'inspect', opening: true, position: {},
          ...(state.inputProjection ? { inputProjection: state.inputProjection } : {}), ...(state.processDetails ? { processDetails: state.processDetails } : {}),
          scope: state.scope, checkpoint: loaded.batch.end ?? state.checkpoint!, viewId: view.id, viewRevision: baseRevision + 1 })
        loaded.batch.coverage = loaded.batch.coverage.map(entry => entry.source.kind === pendingSource.kind
          ? { ...initialCoverage(pendingSource), gaps: [{ code: 'AGENT_CONVERSATION_SOURCE_OPENING', message: 'The original source is opening. Continue its original read in this window.', continuation }] } : entry)
      }
      const records = indexAccepted()
      // History navigation adds older or evicted originals; the view keeps the frontier live reading reached.
      // A successful retry of the initial physical native page may establish the still-missing native cut.
      let frontier = loaded.batch.end ?? state.checkpoint!
      if (mode === 'inspect' && state.pageIndex !== undefined) {
        const firstNativeCut = requestedPosition.native === undefined && loaded.nativePage?.changesCursor && !view.checkpoint.cuts.some(cut => cut.kind === 'native')
          ? frontier.cuts.find(cut => cut.kind === 'native') : undefined
        frontier = firstNativeCut ? { ...view.checkpoint, cuts: [...view.checkpoint.cuts, firstNativeCut] } : view.checkpoint
      }
      const detached = new Set<string>()
      let restoresNativePosition = false
      if (mode === 'changes' && !late) {
        restoresNativePosition = recordLiveSpan(history, loaded, state.checkpoint!, records, view.nativeLocations, detached)
        acceptSupplementalUpdates(ref, history, loaded, records)
      }
      const accepted = nativePosition?.live && mode === 'inspect' ? loaded.rows.map(record => {
        const prior = records.get(record.id)
        return prior && record.original.kind === 'native' && prior.revision !== record.revision && liveNativeRevision(prior) === liveNativeRevision(record) ? prior : record
      }) : loaded.rows
      const native = view.rows.filter(record => record.original.kind === 'native').map(record => record.id)
      const additions: string[] = []
      for (const record of accepted) {
        // The source revision can qualify input provenance without entering this visible window.
        if (detached.has(record.id)) continue
        const prior = records.get(record.id)
        // A hash verifies bytes only. The declared changes cut, never a hash comparison,
        // permits a newer original version; frozen history cannot silently replace one.
        if (prior && prior.revision !== record.revision && mode !== 'changes') return fail('An original record changed inside this frozen history window. Retain the original version and explicitly refresh its source.')
        if (prior && prior.order.kind === 'captured-stream' && record.order.kind === 'captured-stream' &&
            (prior.order.epoch !== record.order.epoch || prior.order.firstSequence !== record.order.firstSequence)) return fail('An accepted captured record changed its original source position.')
        if (mode === 'changes' && prior?.order.kind === 'captured-stream' && record.order.kind === 'captured-stream') {
          const rank = capturedPageRanks.get(prior)
          if (rank === null || rank && same(prior.original.kind === 'captured' ? prior.original.item.inputOrigin : undefined,
              record.original.kind === 'captured' ? record.original.item.inputOrigin : undefined)) capturedPageRanks.set(record, rank)
        } else if (mode === 'changes' && !prior && record.order.kind === 'captured-stream' &&
            view.frozenCaptured?.epoch === record.order.epoch && record.order.firstSequence <= view.frozenCaptured.sequence) {
          capturedPageRanks.set(record, view.frozenCaptured.byFirst.get(record.order.firstSequence) ?? null)
        }
        if (!prior && record.original.kind === 'native') additions.push(record.id)
        if (record.original.kind === 'native' && relocated?.has(record.reference!.source.recordId)) records.set(record.id, record)
        else if (prior && prior.order.kind === 'native-page' && record.order.kind === 'native-page') {
          const { recordDigest: _oldDigest, ...position } = prior.order
          records.set(record.id, { ...record, order: { ...position, ...(record.order.recordDigest ? { recordDigest: record.order.recordDigest } : {}) } })
        } else records.set(record.id, record.order.kind === 'captured-stream' || !prior ? record : { ...record, order: prior.order })
      }
      let nativeIds = mode === 'changes' || state.direction === 'newer' ? [...native, ...additions] : [...additions, ...native]
      if ((mode === 'inspect' || restoresNativePosition) && history.length) {
        const order = new Map(history.flatMap((page, index) => page.native ? [[page.native.witness, index] as const] : []))
        const known: string[] = [], appended: string[] = []
        for (const id of nativeIds) { const position = records.get(id)!.order; (position.kind === 'native-page' && order.has(position.pageWitness ?? '') ? known : appended).push(id) }
        known.sort((a, b) => {
          const left = records.get(a)!.order, right = records.get(b)!.order
          return left.kind === 'native-page' && right.kind === 'native-page' ? order.get(right.pageWitness!)! - order.get(left.pageWitness!)! || left.indexInPage - right.indexInPage : 0
        })
        nativeIds = [...known, ...appended]
      }
      const captured = [...records.values()].filter(record => record.order.kind === 'captured-stream').sort((a, b) =>
        a.order.kind === 'captured-stream' && b.order.kind === 'captured-stream' ? a.order.firstSequence - b.order.firstSequence : 0)
      let rows = [...nativeIds.map(id => records.get(id)!), ...captured]
      const inputWitnesses = view.inputWitnesses.preview(accepted.filter(isCompleteConversationRecord))
      const completeRows = rows.filter(isCompleteConversationRecord)
      const knownInputs = conversationInputAdoptionEdges(completeRows, inputWitnesses.context(completeRows))
      const continuation = history.at(-1)?.after.native
      const nativeSource = frontier.scope.sources.find(source => source.kind === 'native')
      const previous = view.accepted?.frame
      const unavailable = continuation ? previous?.inputAdoption.unconfirmedKeys : undefined
      const messageProbe = (mode === 'inspect' || late) && port.nativeMessages && continuation && nativeSource
        ? await originalMessageWitnesses(ref, port, continuation, nativeSource, late || unavailable?.size ? completeRows : accepted, knownInputs)
        : { records: [], unavailable }
      const messageWitnesses = messageProbe.records
      inputWitnesses.accept(messageWitnesses)
      // Read gaps belong to this frame only. A subsequent successful probe
      // or reaching the beginning can qualify a singleton again.
      const adoptionEvidence = (records: ConversationSourceRecord[]) => {
        const evidence = inputWitnesses.context(records)
        return messageProbe.unavailable?.size
          ? { ...evidence, unconfirmedKeys: new Set([...(evidence.unconfirmedKeys ?? []), ...messageProbe.unavailable]) } : evidence
      }
      // Bound the temporary accepted window before duplicating bodies into a projection.
      // Whole existing event groups leave the window; their original owners and exact
      // versioned anchors remain available. Incoming originals never disappear here.
      const evicted = { older: { ...previous?.navigation.evicted.older }, newer: { ...previous?.navigation.evicted.newer } }
      const displacedSide = mode === 'changes' || state.direction === 'newer' ? 'older' : 'newer'
      const protectedIds = new Set(accepted.flatMap(record => [record.id,
        ...(knownInputs.targets.get(record.id) ? [conversationRecordId(knownInputs.targets.get(record.id)!)] : []),
        ...(isCompleteConversationRecord(record) && record.original.item.conversation?.sameEvent ? [conversationRecordId(record.original.item.conversation.sameEvent)] : [])]))
      const outside = { ...view.outside }, sizes = new Map(rows.map(record => [record.id, measuredBodyBytes(record)]))
      const heads = new Map(history.flatMap(position => position.head?.rows ?? []).map(row => [row.id, row]))
      const positionBytes = measuredHistoryBytes(history)
      let retainedCount = new Set([...sizes.keys(), ...heads.keys()]).size
      let retainedBytes = positionBytes + [...sizes.values()].reduce((sum, size) => sum + size, 0) +
        [...heads.values()].filter(row => !sizes.has(row.id) || records.get(row.id)?.revision !== row.revision)
          .reduce((sum, row) => sum + measuredBodyBytes(row), 0)
      if (preserveCurrent && (retainedCount > CONVERSATION_MAX_WINDOW_RECORDS || retainedBytes > CONVERSATION_MAX_UNIT_BYTES)) return fail('This adjacent page cannot retain the accepted window within its record and byte budgets. The original window and continuation remain available.', 'AGENT_CONVERSATION_WINDOW_FULL')
      const removed = new Set<string>(), boundary = (unit: ConversationUnit) => {
        const record = unit.records.find(record => record.id === unit.event.anchorId) ?? unit.records[0]!
        return { record: record.reference!, revision: record.revision }
      }
      const evict = (unit: ConversationUnit) => {
        for (const record of unit.records) if (!removed.has(record.id)) {
          removed.add(record.id)
          if (record.order.kind === 'captured-stream') evicted[displacedSide].captured = record.order.firstSequence
          else if (record.order.kind === 'native-page' && record.order.pageWitness)
            evicted[displacedSide].native = { witness: record.order.pageWitness, id: record.id }
          const head = heads.get(record.id)
          if (!head) retainedCount--
          // A retained unrepeatable head may hold an older immutable body for this
          // identity. Removing its live version frees only that version's bytes.
          if (!head || head.revision !== record.revision) retainedBytes -= sizes.get(record.id) ?? 0
        }
        outside[displacedSide] = boundary(unit)
      }
      const candidates = previous ? mode === 'changes' || state.direction === 'newer' ? [...previous.units].reverse() : previous.units : []
      for (const unit of candidates) {
        if (retainedCount <= CONVERSATION_MAX_WINDOW_RECORDS && retainedBytes <= CONVERSATION_MAX_UNIT_BYTES) break
        if (!unit.records.some(record => protectedIds.has(record.id))) evict(unit)
      }
      rows = rows.filter(record => !removed.has(record.id))
      if (retainedCount > CONVERSATION_MAX_WINDOW_RECORDS || retainedBytes > CONVERSATION_MAX_UNIT_BYTES) return fail('This exact event contribution exceeds the temporary window assembly bound. Its original source and continuation are retained.', 'AGENT_SESSION_HISTORY_BUDGET')
      const visibleOriginals = removed.size ? rows.filter(isCompleteConversationRecord) : completeRows
      let inputAdoption = adoptionEvidence(visibleOriginals)
      const removedBeforeProjection = removed.size
      const retainedUnits = new Map(previous?.units.map(unit => [unit.event.id, unit]))
      const latestUnits = reusedLatest ? view.latest?.frame.units : undefined
      const noticeOrigins = await readConversationNoticeOrigins(visibleOriginals, frontier, port, previous?.checkpoint,
        latestUnits ? new Map([...latestUnits.map(unit => [unit.event.id, unit] as const), ...retainedUnits]) : retainedUnits)
      if (baseRevision !== view.revision)
        return fail('Another read advanced the accepted window. Read its complete original window to recover.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
      const { orderedMembers: members, ranks } = loaded.capturedMembership ?? {}
      // Only a newly reached physical prefix can settle unknown relative order.
      const extended = ranks && members?.length && !view.frozenCaptured?.byFirst.has(members.at(-1)!)
      const processGapPages = retainProcessGapPages(loaded, rows, state.through || state.anchor ? undefined : previous?.processGapPages)
      let projected = projection(ref, frontier.scope, rows, loaded.batch.coverage, inputAdoption, preserveCurrent, retainedUnits, noticeOrigins, !!extended)
      let unitBytes = projected.units.reduce((sum, unit) => sum + measuredBodyBytes(unit), 0)
      if (preserveCurrent && unitBytes > CONVERSATION_MAX_UNIT_BYTES) return fail('This adjacent page cannot retain the accepted canonical contributions within its assembly budget. The original window and continuation remain available.', 'AGENT_CONVERSATION_WINDOW_FULL')
      for (const unit of mode === 'changes' || state.direction === 'newer' ? projected.units : [...projected.units].reverse()) {
        if (unitBytes <= CONVERSATION_MAX_UNIT_BYTES) break
        if (unit.records.some(record => protectedIds.has(record.id))) continue
        unitBytes -= measuredBodyBytes(unit); evict(unit)
      }
      if (unitBytes > CONVERSATION_MAX_UNIT_BYTES) return fail('This exact event exceeds its wire assembly bound. Its original source and continuation are retained.', 'AGENT_SESSION_HISTORY_BUDGET')
      if (removed.size > removedBeforeProjection) { rows = rows.filter(record => !removed.has(record.id)); inputAdoption = adoptionEvidence(rows.filter(isCompleteConversationRecord)); projected = projection(ref, frontier.scope, rows, loaded.batch.coverage, inputAdoption, false, retainedUnits, noticeOrigins, !!extended) }
      const batch: Batch = { ...loaded.batch, index: 0, offset: 0 }
      const navigation = historyNavigation(rows, history, frontier, loaded.batch.coverage, evicted, mode === 'inspect' ? state : undefined)
      if (navigation.older === null) outside.older = null
      if (navigation.newer === null) outside.newer = null
      const cut = loaded.batch.after.capturedCut ?? view.frozenCaptured
      snapshot = { rows, batch, ...(processGapPages?.length ? { processGapPages } : {}), ...(extended && cut ? { frozenCaptured: { epoch: cut.epoch, sequence: cut.sequence, members, ranks } } : {}),
        ...(late && pending ? { completesOpening: pending } : {}), ...(live ? { liveChanges: live.receipt } : {}), ...(relocated?.size ? { relocations: relocated } : {}), units: projected.units.reverse(), coverage: projected.coverage, ...(capturedBodyGap ? { capturedBodyGap } : {}), order: projected.order, navigation,
        ...(state.anchor ? { anchor: state.anchor } : {}), revision: baseRevision + 1, checkpoint: frontier, requestKey, outside, history, inputAdoption, inputRecords: accepted, messageWitnesses }
      if (state.processDetails === 'outline') {
        // Only this parent's accepted outline can supply a frozen span. Advancing
        // the read extent alone leaves its own cut, coverage and order intact.
        const reuseGroups = !!previous?.outline && previous.checkpoint.inputProjection === frontier.inputProjection &&
          same(previous.checkpoint.scope, frontier.scope) && same(previous.order, snapshot.order) &&
          (retainsLiveCoverage(previous.coverage, snapshot.coverage) ||
            // An adjacent page reports its own partial extent. At the same accepted
            // cut, a gap-free page still fits the former complete live coverage.
            mode === 'inspect' && state.pageIndex !== undefined && frontier === previous.checkpoint &&
            retainsLiveCoverage(snapshot.coverage, previous.coverage))
        // A new span may have different coverage at the very same frontier.
        // Qualify its signed cut by the issuing frame so both remain addressable.
        let groupCut: string | undefined
        snapshot.outline = projectConversationOutline(snapshot.units, frontier, snapshot.coverage, snapshot.order, previous?.outline, reuseGroups, mintObjectId,
          (id, revision) => encode({ ...ref, group: { parent: view.id, id, revision, cut: groupCut ??= conversationRevision([frontier, snapshot.revision]) },
            version: 1, mode: 'inspect', processDetails: 'deferred', scope: frontier.scope, position: {},
            ...(frontier.inputProjection ? { inputProjection: frontier.inputProjection } : {}) }),
          port.nativeRecordAvailable === true, unit => deferredUnit(unit, port.nativeRecordAvailable === true))
      }
      if (ranges && previous && (same(frontier.scope, state.scope) || mode === 'changes' && late)) {
        const wire = (frame: Snapshot) => frame.outline?.rows ?? wireUnits(frame, state.processDetails, port.nativeRecordAvailable === true)
        const relative = relativeFrame(view.id, previous, wire(previous), wire(snapshot))
        if (relative) snapshot.relative = relative
      }
      freeze(snapshot, baseRevision)
    }
    if (!liveWork && snapshot.liveChanges?.work === view.liveChanges && view.liveChanges) {
      liveWork = view.liveChanges
      liveWork.readers++
    }
    const batch = snapshot.batch, relative = ranges ? snapshot.relative : undefined
    const units = relative?.items ?? snapshot.outline?.rows ?? wireUnits(snapshot, state.processDetails, port.nativeRecordAvailable === true)
    const budgetBytes = input.maxBytes ?? CONVERSATION_DEFAULT_READ_BYTES, items: ConversationUnitEntry[] = []
    const navigation = snapshot.navigation
    const wireCursor = (cursor: Cursor) => ranges && mode === 'inspect'
      ? requestRelativeConversationView(encode(cursor, CONVERSATION_VIEW_RANGE_PREFIX))
      : encode(cursor)
    const historyCursor = (index: number | null, direction?: 'newer', availableSource?: HistorySource): string | null => {
      if (index === null) return null
      const position = snapshot.history[index], tail = snapshot.history.at(-1)
      if (!position && !tail) return null
      const sourcePages = availableSource ? undefined : direction === 'newer' ? navigation.newerPages : navigation.olderPages
      return encode({ ...ref, ...(availableSource ? { availableSource } : {}), ...(sourcePages ? { sourcePages } : {}), ...(state.processDetails ? { processDetails: state.processDetails } : {}), ...(state.inputProjection ? { inputProjection: state.inputProjection } : {}), version: 1, mode: 'inspect', scope: snapshot.checkpoint.scope, position: {},
        checkpoint: position?.checkpoint ?? tail!.checkpoint, viewId: view.id, viewRevision: snapshot.revision, pageIndex: index, ...(direction ? { direction } : {}) }, CONVERSATION_VIEW_RANGE_PREFIX)
    }
    const older = () => snapshot.groupNext === undefined ? historyCursor(navigation.older) :
      encode({ ...ref, version: 1, mode: 'inspect', processDetails: 'deferred', scope: state.scope, position: {}, checkpoint: snapshot.checkpoint,
        viewId: view.id, viewRevision: snapshot.revision, groupOffset: snapshot.groupNext, ...(state.inputProjection ? { inputProjection: state.inputProjection } : {}) })
    let wireCoverage = snapshot.coverage
    let nextDetailOffset: number | undefined
    const next = (index: number, offset: number): string | null => {
      if (nextDetailOffset !== undefined) return wireCursor({ ...state, detailOffset: nextDetailOffset, position: {}, batch: { index, offset } })
      if (index < units.length) return wireCursor({ ...state, position: {}, batch: { index, offset } })
      return mode === 'inspect' ? older() : null
    }
    const latest = navigation.newer !== null && !snapshot.anchor ? view.latest?.frame : undefined
    const latestCursor = latest && same(latest.checkpoint.scope, snapshot.checkpoint.scope) ? encode({ ...ref, version: 1, mode: 'inspect',
      scope: latest.checkpoint.scope, position: {}, checkpoint: latest.checkpoint, viewId: view.id, viewRevision: snapshot.revision, latest: true,
      ...(state.processDetails ? { processDetails: state.processDetails } : {}), ...(state.inputProjection ? { inputProjection: state.inputProjection } : {}) }) : undefined
    const result = (index: number, offset: number, entries = items) => {
      const complete = index >= units.length && nextDetailOffset === undefined
      const checkpoint = { ...target, sourceHostId: ref.hostId, frontier: complete ? snapshot.checkpoint : { ...state.checkpoint!, scope: snapshot.checkpoint.scope } }
      return { ...target, ...(state.processDetails ? { processDetails: state.processDetails } : {}), sourceHostId: ref.hostId, scope: snapshot.checkpoint.scope, coverage: wireCoverage, order: { ...snapshot.order, direction: 'newest-first' as const }, items: entries, nextCursor: next(index, offset), budgetBytes,
        ...(relative ? { update: relative.update } : {}),
        window: { id: view.id, revision: snapshot.revision, itemCount: (snapshot.outline?.rows ?? snapshot.units).length, complete,
          ...(snapshot.anchor ? { anchor: { ...snapshot.anchor, frontier: checkpoint } } : {}),
          ...(view.group && snapshot.groupOffset !== undefined ? { group: { id: view.group.entry.group.id, revision: view.group.entry.group.revision, count: view.group.members.length, offset: snapshot.groupOffset } } : {}),
          view: complete ? encode({ ...ref, ...(state.processDetails ? { processDetails: state.processDetails } : {}), ...(state.inputProjection ? { inputProjection: state.inputProjection } : {}), version: 1, mode: 'inspect', scope: snapshot.checkpoint.scope, position: {}, viewId: view.id, viewRevision: snapshot.revision }, snapshot.anchor ? '' : CONVERSATION_VIEW_RANGE_PREFIX) : null,
          replay: wireCursor({ ...state, position: {}, batch: state.batch! }), checkpoint, outside: snapshot.outside, navigation: { older: complete ? older() : null, newer: complete ? historyCursor(navigation.newer, 'newer') : null,
            ...(complete && latestCursor ? { latest: latestCursor } : {}),
            ...(complete && !snapshot.anchor && navigation.available !== undefined ? { available: {
              older: navigation.available ? historyCursor(navigation.available.older, undefined, navigation.available.source) : null,
              newer: navigation.available ? historyCursor(navigation.available.newer, 'newer', navigation.available.source) : null
            } } : {}) } },
        ...(mode === 'changes' ? { checkpoint, more: !complete || batch.more, ...(batch.nativeRecoveryRange ? { nativeRecoveryRange: batch.nativeRecoveryRange } : {}) } : {}) }
    }
    // The envelope changes with the cursor; accepted entries do not. Count the
    // original JSON bytes and commas without re-encoding the accepted prefix.
    let itemsBytes = 0
    const entryBytes = (entry: ConversationUnitEntry) => {
      const size = entry.kind === 'item' ? WHOLE_ENTRY_OVERHEAD + measuredBodyBytes(entry.item) : Buffer.byteLength(JSON.stringify(entry))
      return size + (items.length ? 1 : 0)
    }
    const fits = (entrySize: number, index: number, offset: number) => Buffer.byteLength(JSON.stringify(result(index, offset, []))) + itemsBytes + entrySize <= budgetBytes
    const append = (entry: ConversationUnitEntry, entrySize: number) => { itemsBytes += entrySize; items.push(entry) }
    let index = state.batch!.index, offset = state.batch!.offset
    const captured = snapshot.coverage.find(source => source.source.kind === 'captured')
    const details = captured?.gaps.filter(isCapturedProcessDetailGap)
    if (captured && details?.length && (state.detailOffset !== undefined ||
        !withinConversationGapBudget('captured', captured.gaps) ||
        Buffer.byteLength(JSON.stringify(result(units.length, 0, []))) > budgetBytes / 2)) {
      // Coverage and units share one frozen frame and wire byte budget. Keep source
      // diagnostics intact in its final envelope, even when they fill all 100 slots.
      const from = state.detailOffset ?? 0
      const withGaps = (gaps: ConversationSourceCoverage['gaps']) =>
        snapshot.coverage.map(source => source === captured ? { ...source, gaps } : source)
      wireCoverage = withGaps(captured.gaps.filter(gap => !isCapturedProcessDetailGap(gap)))
      if (from < details.length) {
        let low = 0, high = Math.min(100, details.length - from)
        while (low < high) {
          const count = Math.ceil((low + high) / 2)
          nextDetailOffset = from + count
          wireCoverage = withGaps(details.slice(from, nextDetailOffset))
          if (Buffer.byteLength(JSON.stringify(result(index, offset, []))) <= budgetBytes) low = count
          else high = count - 1
        }
        if (!low) return fail('This selected detail reference exceeds the read budget. Increase maxBytes to read its original window.', 'AGENT_SESSION_HISTORY_BUDGET')
        nextDetailOffset = from + low
        wireCoverage = withGaps(details.slice(from, nextDetailOffset))
      }
    }
    while (nextDetailOffset === undefined && index < units.length && items.length < (input.limit ?? 30)) {
      const unit = units[index]!
      if ('kind' in unit && unit.kind === 'base') {
        const size = entryBytes(unit)
        if (!fits(size, index + 1, 0)) break
        append(unit, size); index++; continue
      }
      if (!offset) {
        const whole: ConversationUnitEntry = 'kind' in unit ? unit : { kind: 'item', item: unit }, size = entryBytes(whole)
        if (fits(size, index + 1, 0)) {
          if (snapshot.pendingFragment?.unit === unit) delete snapshot.pendingFragment
          append(whole, size); index++; continue
        }
      }
      const pending = snapshot.pendingFragment?.unit === unit ? snapshot.pendingFragment : undefined
      const buffer = pending?.bytes ?? Buffer.from(JSON.stringify('kind' in unit ? { ...unit.group, read: undefined } : unit))
      // Hex and base64 are JSON-safe ASCII. A fixed-width digest and an empty
      // payload measure the header once; only the admitted fragment needs bytes.
      const fragment: ConversationUnitEntry = { kind: 'fragment', ...('kind' in unit ? { itemId: unit.group.id, groupRead: unit.group.read } : { itemId: unit.event.id }), encoding: 'json-utf8-base64', sha256: FRAGMENT_DIGEST_PLACEHOLDER, offsetBytes: offset, totalBytes: buffer.length, dataBase64: '' }
      const headerBytes = entryBytes(fragment)
      const fragmentBytes = (length: number) => headerBytes + 4 * Math.ceil(length / 3)
      let low = 0, high = buffer.length - offset
      while (low < high) {
        const middle = Math.ceil((low + high) / 2), complete = offset + middle === buffer.length
        if (fits(fragmentBytes(middle), complete ? index + 1 : index, complete ? 0 : offset + middle)) low = middle
        else high = middle - 1
      }
      if (!low) break
      const sha256 = wireDigests.get(unit) ?? hash(buffer)
      wireDigests.set(unit, sha256)
      append({ ...fragment, sha256, dataBase64: Buffer.from(buffer.buffer, buffer.byteOffset + offset, low).toString('base64') }, fragmentBytes(low))
      offset += low
      if (offset === buffer.length) {
        if (pending) delete snapshot.pendingFragment
        index++; offset = 0
      } else if (!pending) snapshot.pendingFragment = { unit, bytes: buffer }
      break
    }
    const page = result(index, offset)
    if (Buffer.byteLength(JSON.stringify(page)) > budgetBytes || nextDetailOffset === undefined && index < units.length && !items.length) return fail('The original unit and continuation cannot fit this budget. Increase maxBytes; no record or cut was skipped.', 'AGENT_SESSION_HISTORY_BUDGET')
    const parsed = mode === 'changes' ? parseConversationChangesPageForWindow(page, { ...input, ...target, checkpoint: { ...(input as ConversationChangesInput).checkpoint, ...target } } as ConversationChangesInput) : parseConversationReadPageForWindow(page, { ...input, ...target })
    port.signal?.throwIfAborted()
    if (page.window.complete && !snapshot.acceptedWindow) {
      if (view.revision !== state.viewRevision) return fail('Another read already advanced this accepted window. Retain this response as uncommitted and read the current view.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
      if (state.latest && snapshot.history !== view.history && view.frozenCaptured) {
        // Latest restores the pinned frame's original page chain. Drop positions
        // belonging only to the discarded excursion before accepting live changes.
        delete view.frozenCaptured
        for (const page of snapshot.history) {
          const { orderedMembers: members, ranks } = page.captured ?? {}
          if (members && ranks && page.position.capturedCut)
            indexFrozenCapturedPage(view, { ...page.position.capturedCut, members, ranks })
        }
      }
      if (snapshot.frozenCaptured) indexFrozenCapturedPage(view, snapshot.frozenCaptured)
      if (wireCoverage !== snapshot.coverage) snapshot.acceptedCoverage = parsed.coverage
      for (const [id, location] of snapshot.relocations ?? []) view.nativeLocations.set(id, location)
      for (const record of snapshot.inputRecords) {
        const position = record.order, id = record.reference!.source.recordId
        if (position.kind === 'native-page' && position.pageWitness && !view.nativeLocations.has(id))
          view.nativeLocations.set(id, { witness: position.pageWitness, offset: position.indexInPage, ...(position.recordIdentity === 'protocol' ? { revisioned: true } : {}) })
      }
      if (snapshot.completesOpening && snapshot.completesOpening === view.pendingOpening) {
        view.openingScope = view.scope
        view.scope = snapshot.checkpoint.scope
        view.pendingOpening.listeners.clear()
        delete view.pendingOpening
        delete snapshot.completesOpening
      }
      view.rows = snapshot.rows; view.revision = snapshot.revision; view.checkpoint = snapshot.checkpoint; view.outside = snapshot.outside; view.history = snapshot.history; if (snapshot.anchor) view.anchor = snapshot.anchor; if (snapshot.capturedBodyGap) view.capturedBodyGap = snapshot.capturedBodyGap; view.inputWitnesses.accept(snapshot.inputRecords.filter(isCompleteConversationRecord))
      retainLiveChanges(view, snapshot.liveChanges)
      delete snapshot.liveChanges
      delete snapshot.frozenCaptured
      if (snapshot.messageWitnesses) { view.inputWitnesses.accept(snapshot.messageWitnesses); delete snapshot.messageWitnesses }
      snapshot.inputRecords = []; snapshot.acceptedWindow = parsed.window
      view.accepted = { id: state.snapshotId!, frame: snapshot }
      if (view.retainLatest && !snapshot.anchor && snapshot.navigation.newer === null && snapshot.units.length) view.latest = view.accepted
    }
    delivered = true
    return parsed
  } finally {
    if (liveWork) {
      liveWork.readers--
      if (!liveWork.readers && (!delivered || !view.observers || view.liveChanges !== liveWork)) releaseLiveChanges(view, liveWork)
    }
    // Before the first response the caller has no release token. A failed new
    // read owns its own cleanup; failures on an existing view preserve that view.
    if (created && !delivered) port.state.release(encode({ ...state, mode: 'inspect' }), ref)
  }
}
export async function readAgentConversation(input: ConversationTimelineReadInput, port: ConversationReaderPort): Promise<AgentConversationReadPage> {
  input = parseConversationTimelineReadInput(input)
  const { record, ...request } = input
  if (!record) return await read(input, port, 'inspect') as AgentConversationReadPage
  if (input.view && input.processDetails === 'deferred') {
    const parentToken = decode(input.view, input, 'inspect')
    if (!parentToken.viewId || parentToken.processDetails !== 'outline') return fail('Group location requires the accepted outline.', 'AGENT_SESSION_HISTORY_INVALID_CURSOR')
    const parent = port.state.get(parentToken.viewId, input, parentToken.scope)
    const frame = [...parent.snapshots.values()].find(frame => frame.acceptedWindow?.view === input.view)
    if (!frame?.outline) return fail('This accepted outline is no longer retained.', 'AGENT_CONVERSATION_VIEW_EXPIRED')
    const location = frame.outline.locations.get(conversationRecordId(record))
    if (!location) return fail('This original is outside the displayed process groups.', 'AGENT_SESSION_HISTORY_RECORD_UNAVAILABLE')
    const span = frame.outline.groups.get(location.group)!
    const { view: _view, ...child } = request
    return await read({ ...child, cursor: span.entry.group.read }, port, 'inspect', undefined, false, location.offset) as AgentConversationReadPage
  }
  if (input.cursor) return await read(request, port, 'inspect', record) as AgentConversationReadPage
  // A location is a candidate normal reading window. Keep the displayed view
  // untouched until its client accepts this result; an immutable versioned
  // anchor uses the separate exact-record path above.
  const target = conversationRecordId(record)
  let token: string | undefined, delivered = false
  let query: ConversationTimelineReadInput = { ...request, maxBytes: CONVERSATION_MAX_READ_BYTES, limit: 100 }
  try {
    while (true) {
      port.signal?.throwIfAborted()
      const page = await read(query, port, 'inspect', undefined, true) as AgentConversationReadPage
      token = page.window.view ?? page.window.replay
      if (!page.window.complete) { query = { ...query, cursor: page.nextCursor! }; continue }
      const view = port.state.get(page.window.id, input, page.scope)
      if (view.rows.some(row => row.id === target)) {
        const located = await read({ ...request, view: page.window.view! }, port, 'inspect', record) as AgentConversationReadPage
        delivered = true
        return located
      }
      const source = page.coverage.find(value => value.source.kind === record.source.kind)
      // A missing captured version is a local hole in this frozen read, not
      // evidence that another original record on an older page is unavailable.
      const gap = source?.gaps.find(gap => !(source.source.kind === 'captured' &&
        ((gap.code === 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' || gap.code === CAPTURE_ORDER_UNAVAILABLE) &&
          gap.record === undefined && gap.continuation === undefined ||
          gap.code === 'AGENT_SESSION_HISTORY_BUDGET' && gap.record && gap.continuation && conversationRecordId(gap.record) !== target)))
      if (gap || source?.current === 'unavailable' || source?.current === 'unsupported') return fail(gap?.message ?? 'The original record source is unavailable. The displayed window is retained.', gap?.code ?? 'AGENT_CONVERSATION_SOURCE_UNAVAILABLE')
      const after = view.history.at(-1)?.after
      const end = record.source.kind === 'native' ? after?.native === null : after?.capturedBefore === null
      if (end || !page.window.navigation.older) return fail('The original record is not available in its retained source. The displayed window and exact reference are retained.', 'AGENT_SESSION_HISTORY_RECORD_UNAVAILABLE')
      query = { ...request, maxBytes: CONVERSATION_MAX_READ_BYTES, limit: 100, cursor: page.window.navigation.older }
    }
  } finally {
    if (!delivered && token) port.state.release(token, input)
  }
}
export async function readConversationChanges(input: ConversationChangesInput, port: ConversationReaderPort): Promise<ConversationChangesPage> {
  return await read(parseConversationChangesInput(input), port, 'changes') as ConversationChangesPage
}

type RouteReader = { id: string; viewId: string }
type RouteCursor = { version: 'conversation-route.v1'; routeHostId: string; agentSessionId: string; sourceHostId: string; cursor: string; reader?: RouteReader }
function routeCursor(value: RouteCursor): string {
  const body = cursorPrefix(value.cursor) + Buffer.from(JSON.stringify(value)).toString('base64url')
  return body + '.' + createHmac('sha256', key).update('conversation-route\0').update(body).digest('base64url')
}
function originalRouteCursor(cursor: string, input: ConversationRef): RouteCursor {
  try {
    const [body, signature, extra] = cursor.split('.'); if (!body || !signature || extra) throw Error()
    const expected = createHmac('sha256', key).update('conversation-route\0').update(body).digest(), actual = Buffer.from(signature, 'base64url')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw Error()
    const encoded = body.slice(cursorPrefix(body).length)
    const p = rpcRecord(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')), ['version', 'routeHostId', 'agentSessionId', 'sourceHostId', 'cursor', 'reader'])
    const reader = p.reader === undefined ? undefined : rpcRecord(p.reader, ['id', 'viewId'])
    if (p.version !== 'conversation-route.v1' || p.routeHostId !== input.hostId || p.agentSessionId !== input.agentSessionId ||
      reader && (typeof reader.id !== 'string' || !reader.id || typeof reader.viewId !== 'string' || !reader.viewId) ||
      typeof p.sourceHostId !== 'string' || !p.sourceHostId || typeof p.cursor !== 'string' || !p.cursor) throw Error()
    return p as RouteCursor
  } catch { return fail('This conversation continuation belongs to another original route, Session or source. Retain its checkpoint.') }
}
/** Only positions issued by a temporary reader in this process select it.
 * All other positions stay with their ordinary route for full validation. */
export function conversationRouteReader(input: ConversationTimelineReadInput): RouteReader | undefined {
  const token = input.view ?? input.cursor
  if (typeof token !== 'string' || token.length > 131_072) return
  try { return originalRouteCursor(originalRelativeConversationView(token) ?? token, input).reader }
  catch { return }
}
/** The selected route owner unwraps only its own envelope. Original source bytes,
 * frontier refs, anchors and opaque source cursors are never relabelled. */
export function forwardConversationInput<T extends ConversationTimelineReadInput | ConversationChangesInput>(input: T, readerId?: string): { input: T; sourceHostId?: string; viewId?: string } {
  const unwrap = (token: string) => {
    const relative = originalRelativeConversationView(token)
    const position = originalRouteCursor(relative ?? token, input)
    if (position.reader?.id !== readerId) return fail('This position belongs to another original conversation reader.')
    return relative ? { ...position, cursor: requestRelativeConversationView(position.cursor) } : position
  }
  const continuation = input.cursor ? unwrap(input.cursor) : undefined
  const view = input.view ? unwrap(input.view) : undefined
  if (continuation && view && continuation.reader?.viewId !== view.reader?.viewId)
    return fail('The continuation and view belong to different original windows.')
  const checkpoint = 'checkpoint' in input ? input.checkpoint : input.anchor?.frontier
  const recordHostId = 'record' in input ? input.record?.hostId : undefined
  const sourceHostId = checkpoint?.sourceHostId ?? recordHostId ?? continuation?.sourceHostId ?? view?.sourceHostId
  if (checkpoint && checkpoint.hostId !== input.hostId || recordHostId && sourceHostId !== recordHostId || continuation && sourceHostId !== continuation.sourceHostId || view && sourceHostId !== view.sourceHostId) return fail('Conversation route, anchor or frontier changed its original source.')
  return { input: { ...input, hostId: 'local', ...(continuation ? { cursor: continuation.cursor } : {}), ...(view ? { view: view.cursor } : {}),
    ...('checkpoint' in input ? { checkpoint: { ...input.checkpoint, hostId: 'local' }, ...(input.through?{through:{...input.through,hostId:'local'}}:{}), ...(input.recover?{recover:{...input.recover,hostId:'local'}}:{}) } : {}),
    ...('anchor' in input && input.anchor ? { anchor: { ...input.anchor, frontier: { ...input.anchor.frontier, hostId: 'local' } } } : {}) },
    ...(sourceHostId ? { sourceHostId } : {}), ...(view?.reader ? { viewId: view.reader.viewId } : {}) }
}
export function forwardConversationPage<T extends AgentConversationReadPage>(page: T, input: ConversationTimelineReadInput, expectedSourceHostId?: string, readerId?: string): T {
  if (page.hostId !== 'local' || page.agentSessionId !== input.agentSessionId || expectedSourceHostId !== undefined && expectedSourceHostId !== page.sourceHostId) return fail('The selected original route returned another conversation source.')
  const wrap = (cursor: string) => {
    const relative = originalRelativeConversationView(cursor)
    const wrapped = routeCursor({ version: 'conversation-route.v1', routeHostId: input.hostId, agentSessionId: input.agentSessionId,
      sourceHostId: page.sourceHostId, cursor: relative ?? cursor, ...(readerId ? { reader: { id: readerId, viewId: page.window.id } } : {}) })
    return relative ? requestRelativeConversationView(wrapped) : wrapped
  }
  return { ...page, ...(page.items.some(entry => entry.kind === 'group' || entry.kind === 'fragment' && entry.groupRead) ? {
    items: page.items.map(entry => entry.kind === 'group' ? { ...entry, group: { ...entry.group, read: wrap(entry.group.read) } }
      : entry.kind === 'fragment' && entry.groupRead ? { ...entry, groupRead: wrap(entry.groupRead) } : entry)
  } : {}), hostId: input.hostId, budgetBytes: input.maxBytes ?? CONVERSATION_DEFAULT_READ_BYTES,
    nextCursor: page.nextCursor === null ? null : wrap(page.nextCursor),
    window: { ...page.window, ...(page.window.anchor ? { anchor: { ...page.window.anchor, frontier: { ...page.window.anchor.frontier, hostId: input.hostId } } } : {}), view: page.window.view === null ? null : wrap(page.window.view), replay: wrap(page.window.replay), navigation: { older: page.window.navigation.older ? wrap(page.window.navigation.older) : null, newer: page.window.navigation.newer ? wrap(page.window.navigation.newer) : null,
        ...(page.window.navigation.latest ? { latest: wrap(page.window.navigation.latest) } : {}),
        ...(page.window.navigation.available ? { available: { older: page.window.navigation.available.older ? wrap(page.window.navigation.available.older) : null,
          newer: page.window.navigation.available.newer ? wrap(page.window.navigation.available.newer) : null } } : {}) }, checkpoint: { ...page.window.checkpoint, hostId: input.hostId } },
    coverage: page.coverage.map(source => ({ ...source, gaps: source.gaps.map(gap => gap.continuation ? { ...gap, continuation: wrap(gap.continuation) } : gap) })),
    ...('checkpoint' in page ? { checkpoint: { ...(page as unknown as ConversationChangesPage).checkpoint, hostId: input.hostId } } : {}) }
}
/** The same original read is reduced to fit its exact final route envelope. No
 * fragments are reassembled, re-encoded or acknowledged by this transport step. */
export async function readRoutedConversation<I extends ConversationTimelineReadInput | ConversationChangesInput, T extends AgentConversationReadPage>(input: I,
  readOriginal: (request: I) => Promise<T>, releaseOriginal: (view: string) => Promise<ConversationViewReleaseResult>, signal?: AbortSignal, readerId?: string): Promise<T> {
  const forwarded = forwardConversationInput(input, readerId)
  const locatesGroup = 'record' in input && input.record !== undefined && input.view !== undefined
  const opensView = opensConversationView(forwarded.input)
  const budget = input.maxBytes ?? CONVERSATION_DEFAULT_READ_BYTES
  let sourceBudget = budget, replay: string | undefined, unreturnedView: string | undefined
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      signal?.throwIfAborted()
      if (sourceBudget < 4096) break
      const request = { ...forwarded.input, maxBytes: sourceBudget, ...(replay ? { cursor: replay } : {}) }
      if (replay && 'refreshSources' in request) delete request.refreshSources
      if (replay && locatesGroup && 'record' in request) {
        // The replay already owns the located child and its exact offset.
        delete request.view
        delete request.record
      }
      const page = await readOriginal(request)
      const result = forwardConversationPage(page, input, forwarded.sourceHostId, readerId)
      if (opensView) unreturnedView ??= page.window.view ?? page.window.replay
      signal?.throwIfAborted()
      const overflow = Buffer.byteLength(JSON.stringify(result)) - budget
      if (overflow <= 0) return parseRoutedConversationPage(page, result, input) as T
      // Whole entries can leave unused bytes below the requested ceiling. Shrink the actual envelope so a retry makes progress.
      sourceBudget = Buffer.byteLength(JSON.stringify(page)) - overflow - 32; replay = page.window.replay
    }
    return fail('The original source unit and complete route envelope cannot fit this byte budget. Increase maxBytes; its original input and cut remain valid.', 'AGENT_SESSION_HISTORY_BUDGET')
  } catch (error) {
    if (unreturnedView) {
      try { await releaseOriginal(unreturnedView) }
      catch (cleanupError) {
        throw new AgentMuxError(error instanceof Error ? error.message : String(error),
          error instanceof AgentMuxError ? error.code : 'CONTROL_PROTOCOL_ERROR',
          'The newly opened reading view could not be released: ' + (cleanupError instanceof Error ? cleanupError.message : String(cleanupError)))
      }
    }
    throw error
  }
}
