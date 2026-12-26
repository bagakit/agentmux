import { sameConnectionApplication } from '@agentmux/core/connections'
import type { MoteChatTarget } from '@agentmux/core/mote-chat'
import { isDeepStrictEqual } from 'node:util'
import { sourceReviewItems } from './publication-source-review.js'
import { PublicationQueryInputObserver, type PublicationQueryInputPort } from './publication-query-input.js'
import { publicationInputImages } from './publication-input-images.js'
import { isCompleteConversationRecord } from '@agentmux/core/conversation'
import { publicationMarkdown } from './publication-markdown.js'
import { AgentMuxError, parseAgentInputResourceResult, parseProviderSessionHistoryResourceReadResult, readSessionHistoryTextResource, type AgentSessionHistoryContentPart, type AgentSessionHistoryResourceRequest, type AgentSessionHistoryResourceReadResult } from '@agentmux/core'
import { consumeJsonReadEntry, consumeConversationWindowPage, parseConversationChangesPageForWindow, parseConversationCheckpointPage, parseConversationReadPageForWindow, parseConversationUnit, conversationRecordId, conversationSourceKey, CONVERSATION_MAX_READ_BYTES, CONVERSATION_MAX_UNIT_BYTES, type JsonReadAssembly, type ConversationWindowAssembly, type ConversationWatchInput, type ConversationObservation, type ConversationObservationHandle, type ConversationSourceRef, type ConversationCheckpointInput, type ConversationChangesInput, type ConversationChangesPage, type ConversationCheckpoint, type ConversationCheckpointPage, type ConversationTimelineReadInput, type AgentConversationReadPage, type ConversationUnit, type ConversationContentRef, type ConversationRef } from '@agentmux/core/conversation'
import { readRoomPublicationBinding, roomPublicationReference, connectionDiagnosisCheckpointKey, connectionDiagnosisSourceCode, type ConnectionDeliverySourceObservation, parseConnectionDeliveryParams, parseRoomBindingAuthority, type ConnectionDeliveryObservation, type ConnectionDeliveryGap, type ConnectionDeliveryPort, type ConnectionDeliveryListInput, type ConnectionDeliveryRetryInput, type ConnectionDeliveryOperationInput, type RoomBinding, type RoomBindingCallContext, type RoomBindingReadPort } from '@agentmux/core/connections'
import type { ConnectionHost } from './connection-host.js'
import { credentialLookupFailure } from './credential-observation.js'
import { parsePreparedPublication } from './publication-wire.js'
import type { PublicationAdapter } from './publication-adapter.js'
import { publicationEffectContext, publicationImage, publicationFile, type ResourceUploadReceipt, type ResolvedPublicationPart } from './publication-resource.js'
import type { PublicationRateLimitAdvice, PublicationRateLimitCursor, PublicationRateLimitPendingCursor } from './publication-rate-limit.js'
import { publicationPartDisposition } from './publication-access.js'
import { publicationPartKey } from './publication-content.js'
import { publicationFragmentAddress, PublicationStore, type PublicationAddress, type PublicationReceipt, type PublicationOperation, type QuestionPublicationPayload } from './publication-store.js'
import { readPublicationA2A, publicationMessageTargets, type PublicationA2A, type PublicationOriginalMessagePort } from './publication-a2a.js'
import { publicationSpeaker, type PublicationSpeaker, type PublicationSpeakerDetails, type PublicationSpeakerReader } from './publication-speaker.js'
import type { CardCreateReceipt, PortraitReceipt } from './publication-card.js'

/** Borrow original exact Core reads and the shared Provider observation. No transcript paths or second watcher. */
export interface PublicationConversationPort extends PublicationOriginalMessagePort {
  release?(input: ConversationTimelineReadInput & { view: string }): Promise<void>
  checkpoint(reference: ConversationCheckpointInput, signal: AbortSignal): Promise<ConversationCheckpointPage>
  changes(input: ConversationChangesInput, signal: AbortSignal): Promise<ConversationChangesPage>
  inspect(input: ConversationTimelineReadInput, signal: AbortSignal): Promise<AgentConversationReadPage>
  observe(reference: ConversationWatchInput, listener: (value: ConversationObservation) => void, signal: AbortSignal): Promise<ConversationObservationHandle>
  inputResource?(reference: ConversationRef, input: import('@agentmux/core').AgentInputResourceRead, signal: AbortSignal): Promise<import('@agentmux/core').AgentInputResourceResult>
  resource(reference: ConversationRef, input: AgentSessionHistoryResourceRequest, signal: AbortSignal): Promise<AgentSessionHistoryResourceReadResult>
}
export interface PublicationPermissionsPort {
  observe(binding: RoomBinding, wake: () => void): () => void
  project(binding: RoomBinding, store: PublicationStore, supported?: { permission: boolean; question: boolean }, unavailable?: () => void): string[]
  questions?(binding: RoomBinding, units: readonly ConversationUnit[]): ReadonlyMap<string, QuestionPublicationPayload>
  refreshQuestions?(binding: RoomBinding, store: PublicationStore): Promise<void>
  authorized(operation: PublicationOperation): boolean
}
export type PublicationObservation = ConnectionDeliveryObservation
type LaneWatch = { handle?: ConversationObservationHandle; viewId: string | undefined; failure?: { code?: string } }
type SourceRead = { observation: ConnectionDeliverySourceObservation; checkpoint: ConversationCheckpoint | null }
// Only an out-of-order sibling spends this budget. A stalled read must not
// hold this original's ready parts, other records or the Host dispatch lane.
const siblingReadWindowMs = 50
function originalPartBatch(read: (gaps: ConnectionDeliveryGap[]) => Promise<ConversationUnit[]>) {
  const gaps: ConnectionDeliveryGap[] = []
  let reading: Promise<ConversationUnit[]> | undefined
  const units = () => reading ??= read(gaps)
  const pending = new Set<number>()
  const ready = new Map<number, () => void>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    const firstMissing = Math.min(...pending)
    for (const index of [...ready.keys()].sort((a, b) => a - b)) {
      if (index > firstMissing) break
      ready.get(index)!()
      ready.delete(index)
    }
    if (ready.size && !timer) timer = setTimeout(() => {
      pending.clear()
      flush()
    }, siblingReadWindowMs)
    if (!ready.size && timer) { clearTimeout(timer); timer = undefined }
  }
  const inOrder = (index: number) => new Promise<void>(release => {
    pending.delete(index)
    ready.set(index, release)
    // Register this await before releasing any earlier waiter in source order.
    queueMicrotask(flush)
  })
  return { gaps, pending, units, inOrder }
}

type Lane = { rateLimitAfter?: PublicationRateLimitCursor; rateLimitPendingAfter?: PublicationRateLimitPendingCursor; portraitAfter?: string; queryInput?: PublicationQueryInputObserver; querySkipAfter?: string | undefined; binding: RoomBinding; abort: AbortController; dirty: boolean; notice?: PublicationOperation; work?: Promise<void> | undefined; inspection?: Promise<void> | undefined; originalReading?: Promise<void> | undefined; contentReads?: Map<string, Promise<void>>; inspectionAfter?: string; watch?: LaneWatch | undefined; permissionStop?: (() => void) | undefined; observation: PublicationObservation; sourceRead?: SourceRead; gapAfter?: number; nativeRecoveryWork?: Promise<void> | undefined; nativeScan?: { view?: string | undefined; cursor?: string; pending?: ConversationWindowAssembly } | undefined; view?: string | undefined; viewId?: string | undefined; read?: { view?: string | undefined; after: ConversationCheckpoint; cursor?: string; recover?: ConversationCheckpoint; pending?: ConversationWindowAssembly | undefined } | undefined }
export type MoteReplyPublication = { bindingId: string; ingressId: string; deliveryOperationIds: string[]; address?: PublicationAddress; payloads: Array<Extract<import('./publication-store.js').PublicationPayload, { kind: 'speech' }>> }
export type PublicationBindingsPort = RoomBindingReadPort & { discover?: import('./binding-discovery.js').BindingDiscovery; readMoteReply?(operationId: string): MoteReplyPublication | null }
export type PublicationHostOptions = { connections: ConnectionHost; bindings: PublicationBindingsPort; conversation: PublicationConversationPort; permissions?: PublicationPermissionsPort; store?: PublicationStore; queryFeedback?: true; queryInput?: PublicationQueryInputPort; speaker?: PublicationSpeakerReader }

// Reading retained receipts never creates a worker, resumes sharing or schedules delivery.
export function inspectDelivery(store: PublicationStore, value: ConnectionDeliveryOperationInput) {
  const input = parseConnectionDeliveryParams('connection.delivery.inspect', value), original = store.inspect(input.operationId)
  return { delivery: original ? store.delivery(original, input.includePresentation === true) : null }
}
export function deliveryPage(store: PublicationStore, bindings: PublicationBindingsPort, value: ConnectionDeliveryListInput) {
  const input = parseConnectionDeliveryParams('connection.delivery.ls', value), binding = bindings.readExact(input.bindingId, input.bindingRevision)
  if (!binding || binding.connectionId !== input.connectionId) throw new AgentMuxError('The delivery audience does not match this exact Binding.', 'PUBLICATION_SOURCE_CONFLICT')
  const limit = input.limit ?? 30
  const deliveries = store.list(binding, limit, input.after, input.order).map(operation => store.delivery(operation))
  return { binding, input, page: { deliveries, next: deliveries.length === limit ? deliveries.at(-1)!.operationId : null,
    coverage: store.coverage(binding, limit, input.afterContent) } }
}

// Optional display observation only: expiry leaves the original author/body usable.
const OPTIONAL_DISPLAY_WAIT_MS = 750

/** Durable external publication. Each Binding has an independent read/effect lane, outside original Core input. */
export class PublicationHost implements ConnectionDeliveryPort {
  readonly store: PublicationStore
  private readonly lanes = new Map<string, Lane>()
  private readonly noticeQueues = (['pendingBindingNotices', 'pendingMoteReplies', 'pendingInputOnlyFeedback'] as const)
    .map(read => ({ read, lanes: new Map<string, Lane>() }))
  private readonly resourcePreparations = new Map<string, Promise<unknown>>()
  private readonly portraitReads = new Map<string, Promise<NonNullable<PublicationSpeaker['avatar']>>>()
  private readonly speakerLifetime = new AbortController()
  private closed = false
  private readonly timer: ReturnType<typeof setInterval>
  constructor(private readonly options: PublicationHostOptions) {
    this.store = options.store ?? new PublicationStore(options.connections.database, options.bindings, undefined, id => options.connections.readConfiguration(id)?.config.queryReactions)
    // Recovery probes only failed/closed/unconfirmed lanes. Healthy source reads are notification-driven.
    this.timer = setInterval(() => this.refresh(true), 5_000); this.timer.unref()
    this.refresh()
  }
  private async releaseRead(binding: RoomBinding, reading: { view?: string | undefined }): Promise<void> {
    const view = reading.view
    reading.view = undefined
    if (view) await this.options.conversation.release?.({ hostId: binding.executionHostId, agentSessionId: binding.agentSessionId, view }).catch(() => undefined)
  }
  /** The lane owns returned windows, including fragment-only and late cancelled replies. */
  private retainPage<T extends AgentConversationReadPage>(lane: Lane, reading: { view?: string | undefined }, pending: Promise<T>): Promise<T> {
    return pending.then(async page => {
      const view = page.window.view ?? page.window.replay
      if (lane.abort.signal.aborted) {
        await this.releaseRead(lane.binding, { view })
        lane.abort.signal.throwIfAborted()
      }
      reading.view = view
      return page
    })
  }
  private resetLaneRead(lane: Lane): void {
    const views = new Set([lane.view, lane.read?.view])
    lane.read = undefined; lane.view = undefined; lane.viewId = undefined
    const watch = lane.watch; lane.watch = undefined
    try { watch?.handle?.dispose() } catch { /* Only this original observation is released. */ }
    for (const view of views) void this.releaseRead(lane.binding, { view })
  }
  private stopLane(lane: Lane): void {
    lane.abort.abort()
    try { lane.permissionStop?.() } catch { /* This lane is already fenced and cannot keep siblings alive or block them. */ }
    this.resetLaneRead(lane)
    if (lane.nativeScan) void this.releaseRead(lane.binding, lane.nativeScan)
    lane.nativeScan = undefined
  }
  refresh(recoveryOnly = false): void {
    if (this.closed) return
    this.refreshNotices()
    const current = new Map<string, RoomBinding>()
    const unknown = new Set<string>()
    let partial = false
    try {
      const page = this.options.bindings.discover?.({})
      partial = !!page?.bindingsUnconfirmed
      for (const binding of page?.bindings ?? this.options.bindings.listActive()) {
        if (binding.state !== 'active') continue
        try {
          const original = readRoomPublicationBinding(this.options.bindings, binding)
          if (original) current.set(binding.bindingId, original)
          else unknown.add(binding.bindingId)
        } catch { unknown.add(binding.bindingId) }
      }
    } catch { partial = true }
    for (const [id, lane] of this.lanes) {
      const authority = this.authority(lane.binding)
      if (authority === null || authority.authorized && (unknown.has(id) || partial && !current.has(id))) { lane.observation = { state: 'unavailable', reason: 'storage-unconfirmed' }; continue }
      if (current.get(id)?.revision !== lane.binding.revision || !authority.authorized) {
        this.stopLane(lane); this.lanes.delete(id)
      }
    }
    for (const binding of current.values()) {
      if (!this.authorized(binding)) continue
      let lane = this.lanes.get(binding.bindingId)
      if (!lane) {
        lane = this.ensureLane(binding)
        this.wake(lane)
      } else {
        if (recoveryOnly) this.recoverRateLimits(lane)
        if (!recoveryOnly || lane.queryInput?.failed) lane.queryInput?.wake()
        if (!recoveryOnly || lane.observation.state !== 'ready' || !lane.watch?.handle || lane.watch.failure || lane.watch.handle.closed.aborted) this.wake(lane)
      }
    }
  }
  private ensureLane(binding: RoomBinding): Lane {
    const previous = this.lanes.get(binding.bindingId)
    if (previous?.binding.revision === binding.revision) return previous
    if (previous) {
      this.stopLane(previous)
      this.lanes.delete(binding.bindingId)
    }
    const lane: Lane = { binding, abort: new AbortController(), dirty: false, observation: { state: 'unknown', reason: 'not-started' } }
    this.lanes.set(binding.bindingId, lane)
    try {
      const adapter = this.options.connections.publicationAdapter(binding.connectionId)
      if (this.options.queryInput && adapter?.queryFeedback) {
        lane.queryInput = new PublicationQueryInputObserver(this.store, binding, this.options.queryInput, lane.abort.signal,
          () => this.authorized(binding), () => this.wake(lane))
        lane.queryInput.wake()
      }
      if (adapter?.permissionActions || adapter?.questionActions) {
        lane.permissionStop = this.options.permissions?.observe(binding, () => this.wake(lane))
      }
    } catch { lane.observation = { state: 'unavailable', reason: 'source-unconfirmed' } }
    return lane
  }
  /** Only the existing recovery tick considers no-effect sources. Normal source reads stay notification-driven. */
  private recoverRateLimits(lane: Lane): void {
    try {
      const sources = this.store.rateLimitSources(lane.binding, lane.rateLimitAfter, 25)
      if (sources.next) lane.rateLimitAfter = sources.next
      else delete lane.rateLimitAfter
      for (const original of sources.operations) {
        const authorized = () => !this.closed && !lane.abort.signal.aborted && this.authorized(lane.binding) &&
          this.queryAuthorized(original, lane.binding) && (!['permission', 'question'].includes(original.payload.kind) || this.options.permissions?.authorized(original) === true)
        if (!authorized() || !original.rateLimit) continue
        const accepted = this.store.retry({ operationId: original.operationId, source: original.rateLimit.source }, authorized)
        if (accepted.accepted) this.wake(lane)
      }
      const pending = this.store.rateLimitPending(lane.binding, lane.rateLimitPendingAfter, 25)
      if (pending.next) lane.rateLimitPendingAfter = pending.next
      else delete lane.rateLimitPendingAfter
      if (pending.due) this.wake(lane)
    } catch { lane.observation = { state: 'unavailable', reason: 'storage-unconfirmed' } }
  }
  /** Optional feedback has no network work on the ingress path; its durable effect wakes only this audience. */
  receiveQuery(binding: RoomBinding, record: import('@agentmux/core/connections').ConnectionIngressMessage, directAdmission?: () => boolean): void {
    const lane = this.lanes.get(binding.bindingId)
    try {
      if (this.options.connections.publicationAdapter(binding.connectionId)?.queryFeedback !== true) return
      if (binding.inputOnly) {
        // This is the ingress owner's exact binding, not a conversation publication lane.
        if (record.conversationKind === 'direct' && this.options.queryInput?.authorized(record, binding)) {
          this.store.queueQueryReceived(binding, record, binding)
          this.wakeNotices()
        }
        return
      }
      if (!this.authorized(binding)) return
      // Direct intake is tied to its original ready admission, not today's latest audience.
      if (record.conversationKind === 'direct' && !directAdmission?.()) return
      const original = readRoomPublicationBinding(this.options.bindings, binding)
      if (!original) { if (lane) lane.observation = { state: 'unavailable', reason: 'source-unconfirmed' }; return }
      this.store.queueQueryReceived(original, record, record.conversationKind === 'direct' ? binding : undefined)
      if (lane) { lane.queryInput?.wake(); this.wake(lane) }
    } catch {
      if (lane) lane.observation = { state: 'unavailable', reason: 'storage-unconfirmed' }
      console.warn('[AgentMux] PUBLICATION_QUERY_FEEDBACK_STORAGE_UNCONFIRMED: optional feedback persistence could not be confirmed; the original input remains available.')
      // Group history may recover feedback. Direct persistence failure stays an observation; input remains usable.
    }
  }
  refreshMember(bindingId: string): void {
    const lane = this.lanes.get(bindingId)
    if (lane && !this.closed) this.wake(lane)
  }
  /** Aliases of the same application share defaults, but each refresh has its own failure boundary. */
  refreshAccess(adapterId: string, application: RoomBinding['application']): void {
    if (this.closed) return
    for (const lane of this.lanes.values()) {
      if (!sameConnectionApplication(lane.binding.application, application)) continue
      try {
        const config = this.options.connections.readConfiguration(lane.binding.connectionId)?.config
        if (config?.adapterId === adapterId) this.wake(lane)
      } catch { lane.observation = { state: 'unavailable', reason: 'storage-unconfirmed' } }
    }
  }
  private authority(binding: Pick<RoomBinding, 'bindingId' | 'revision'>) {
    try { return this.options.bindings.publicationAuthority(binding.bindingId, binding.revision) }
    catch { return null }
  }
  private authorized(binding: RoomBinding): boolean { return !this.closed && this.authority(binding)?.authorized === true }
  /** Explicit lifecycle authority is narrower than ordinary publication and does not enable synchronization. */
  private noticeAuthorized(notice: PublicationOperation): boolean {
    if (this.closed) return false
    const source = notice.reference.source
    if (notice.inputOnlyFeedback && notice.payload.kind === 'query-feedback' && notice.queryFeedback &&
        source.kind === 'ingress' && source.ingressId === notice.queryFeedback.ingressId &&
        notice.payload.messageId === notice.queryFeedback.messageId && notice.payload.stage === notice.queryFeedback.stage) {
      const current = this.options.bindings.readCurrent(notice.bindingId)
      return !!this.options.queryInput && current?.inputOnly === true && current.revision === notice.bindingRevision && this.noticeTarget(notice) && this.queryAuthorized(notice, current)
    }
    if (source.kind === 'mote-chat-reply') {
      const original = this.options.bindings.readMoteReply?.(source.operationId), ordinal = notice.fragment.ordinal
      if (!original || original.bindingId !== notice.bindingId || original.ingressId !== source.ingressId || original.deliveryOperationIds[ordinal] !== notice.operationId ||
        !isDeepStrictEqual(publicationFragmentAddress(original.address, ordinal === 0), notice.address) ||
        JSON.stringify(original.payloads[ordinal]) !== JSON.stringify(notice.payload)) return false
      const current = this.options.bindings.readCurrent(notice.bindingId), connection = this.options.connections.readConfiguration(notice.target.connectionId)
      return current?.state === 'active' && current.revision === notice.bindingRevision && !!connection && this.options.connections.automaticTrafficEnabled(connection.config.adapterId) && this.noticeTarget(notice)
    }
    if (notice.payload.kind !== 'binding-lifecycle' || source.kind !== 'binding-operation') return false
    const original = this.options.bindings.readOperation?.(source.operationId)
    if (original?.state !== 'applied' || !original.notices?.some(item => item.deliveryOperationId === notice.operationId && item.event === source.event)) return false
    return this.noticeTarget(notice)
  }
  private noticeTarget(notice: PublicationOperation): boolean {
    const binding = this.options.bindings.readExact(notice.bindingId, notice.bindingRevision)
    const connection = this.options.connections.readConfiguration(notice.target.connectionId)
    return !!binding && connection?.config.enabled === true && binding.connectionId === notice.target.connectionId &&
      sameConnectionApplication(binding.application, notice.target.application) &&
      sameConnectionApplication(connection.config.application, binding.application) &&
      binding.externalConversationId === notice.target.externalConversationId && binding.executionHostId === notice.reference.hostId && binding.agentSessionId === notice.reference.agentSessionId
  }
  private refreshNotices(): void {
    for (const { read, lanes } of this.noticeQueues) {
      let pending: PublicationOperation[]
      try { pending = this.store[read]() }
      catch {
        // Only a successful read can retire a notice in this queue.
        for (const lane of lanes.values()) lane.observation = { state: 'unavailable', reason: 'storage-unconfirmed' }
        continue
      }
      this.refreshNoticeQueue(lanes, pending)
    }
  }
  private refreshNoticeQueue(notices: Map<string, Lane>, pending: PublicationOperation[]): void {
    const ids = new Set(pending.map(item => item.operationId))
    for (const [id, lane] of notices) if (!ids.has(id)) { lane.abort.abort(); notices.delete(id) }
    for (const notice of pending) {
      let lane = notices.get(notice.operationId)
      if (!lane) {
        let binding: RoomBinding | null
        try { binding = this.options.bindings.readExact(notice.bindingId, notice.bindingRevision) } catch { continue /* Original pending notice survives this unavailable read. */ }
        if (!binding) continue
        lane = { binding, notice, abort: new AbortController(), dirty: false, observation: { state: 'unknown', reason: 'not-started' } }
        notices.set(notice.operationId, lane)
      }
      if (notice.inputOnlyFeedback && notice.queryPending && this.options.queryInput) {
        const binding = lane.binding
        lane.queryInput ??= new PublicationQueryInputObserver(this.store, binding, this.options.queryInput, lane.abort.signal,
          () => this.noticeAuthorized(notice), () => { if (!this.store.inspect(notice.operationId)?.queryPending) this.wakeNotices() })
        lane.queryInput.wake()
      }
      this.wake(lane)
    }
  }
  /** Wake only explicitly scoped effects; never a Main history reader. */
  wakeNotices(): void { if (!this.closed) this.refreshNotices() }
  private wake(lane: Lane): void {
    if (this.closed || lane.abort.signal.aborted) return
    lane.dirty = true
    if (lane.work) return
    lane.work = Promise.resolve().then(async () => {
      while (lane.dirty && !lane.abort.signal.aborted && !this.closed) {
        lane.dirty = false
        try { await this.cycle(lane) }
        catch { if (!lane.abort.signal.aborted) lane.observation = { state: 'unavailable', reason: 'source-unconfirmed' } }
      }
    }).finally(() => { lane.work = undefined; if (lane.dirty && !lane.abort.signal.aborted) this.wake(lane) })
  }
  private async cycle(lane: Lane): Promise<void> {
    if (lane.notice) {
      const adapter = this.options.connections.publicationAdapter(lane.notice.target.connectionId)
      if (!adapter) { lane.observation = { state: 'unavailable', reason: 'adapter-unavailable' }; return }
      if (!this.noticeAuthorized(lane.notice)) { lane.observation = { state: 'unavailable', reason: 'source-unconfirmed' }; return }
      if (lane.notice.inputOnlyFeedback || lane.notice.reference.source.kind === 'mote-chat-reply') for (const original of this.store.rateLimitSources(lane.binding, undefined, 25).operations) {
        if (original.projectionId === lane.notice.projectionId && original.rateLimit) this.store.retry({ operationId: original.operationId, source: original.rateLimit.source }, () => this.noticeAuthorized(lane.notice!))
      }
      this.reconcile(lane, adapter, lane.notice.projectionId)
      const observation = await this.drain(lane, adapter, lane.notice.projectionId)
      if (observation) lane.observation = observation
      return
    }
    const continuedAuthority = lane.querySkipAfter !== undefined && lane.observation.state === 'unavailable' && lane.observation.reason === 'source-unconfirmed' ? lane.observation : undefined
    const binding = lane.binding, signal = lane.abort.signal, reference = { hostId: binding.executionHostId, agentSessionId: binding.agentSessionId }
    if (!this.authorized(binding)) return
    const adapter = this.options.connections.publicationAdapter(binding.connectionId)
    if (!adapter) { lane.observation = { state: 'unavailable', reason: 'adapter-unavailable' }; return }
    this.reconcile(lane, adapter)
    for (const original of this.store.unconfirmedCards(binding)) if (!this.resourcePreparations.has(original.operationId + ':card'))
      this.store.settleCard(original.operationId, { state: 'unknown', reason: 'effect-unconfirmed' })
    let permissionProjections: string[] = [], permissionsUnavailable = false, accessUnavailable = false
    try {
      if (adapter.permissionActions === true || adapter.questionActions === true) {
        lane.permissionStop ??= this.options.permissions?.observe(binding, () => this.wake(lane))
        permissionProjections = this.options.permissions?.project(binding, this.store, { permission: adapter.permissionActions === true, question: adapter.questionActions === true }, () => { permissionsUnavailable = true; accessUnavailable = true }) ?? []
        if (adapter.questionActions) await this.options.permissions?.refreshQuestions?.(binding, this.store)
      }
    } catch { permissionsUnavailable = true }
    for (const projection of permissionProjections) {
      try { await this.drain(lane, adapter, projection) } catch { permissionsUnavailable = true }
    }
    try { await this.catchUp(lane, adapter) }
    catch {
      // COMMIT may have succeeded before its acknowledgment was lost. Reload
      // the retained cut before retrying, without inventing another operation.
      this.resetLaneRead(lane)
      if (!signal.aborted) {
        lane.observation = { state: 'unavailable', reason: 'storage-unconfirmed' }
        this.sourceObserved(lane, { state: 'unavailable', reason: 'storage-unconfirmed', code: null, codeRecorded: false, checkpointKey: lane.sourceRead?.observation.checkpointKey ?? null })
      }
    }
    if (!signal.aborted && this.authorized(binding)) {
      let effectObservation: PublicationObservation | undefined
      try { effectObservation = await this.drain(lane, adapter, undefined, continuedAuthority) }
      catch (error) { effectObservation = { state: 'unavailable', reason: error instanceof AgentMuxError && ['PUBLICATION_ADAPTER_UNAVAILABLE', 'PUBLICATION_PREPARATION_UNCONFIRMED'].includes(error.code) ? 'adapter-unavailable' : 'storage-unconfirmed' } }
      // Original effects may still settle or dispatch; their observation cannot hide an unresolved content gap.
      if (effectObservation && lane.observation.state === 'ready') lane.observation = effectObservation
      this.completePortraits(lane, adapter)
    }
    if (permissionsUnavailable && (lane.observation.state === 'ready' || accessUnavailable && lane.observation.reason === 'source-unconfirmed' && lane.sourceRead?.observation.state !== 'unavailable')) lane.observation = { state: 'unavailable', reason: accessUnavailable ? 'access-unconfirmed' : 'source-unconfirmed' }
  }
  private async observeLane(lane: Lane, sourceHostId?: string, acceptedSources?: readonly ConversationSourceRef[]): Promise<void> {
    if (lane.watch?.handle && !lane.watch.failure && !lane.watch.handle.closed.aborted && lane.watch.viewId === lane.viewId) return
    const reference = { hostId: lane.binding.executionHostId, agentSessionId: lane.binding.agentSessionId }, signal = lane.abort.signal
    const previous = lane.watch, watch: LaneWatch = { viewId: lane.viewId }
    lane.watch = watch // Fence callbacks before releasing the previous original subscription.
    previous?.handle?.dispose()
    const unavailable = (code?: string) => {
      if (signal.aborted || lane.watch !== watch) return
      watch.failure = { ...(code ? { code } : {}) }
      this.sourceUnavailable(lane, 'source-unconfirmed', code ? new AgentMuxError('The original publication subscription is unavailable.', code) : undefined)
    }
    let pending: ConversationObservation | undefined
    const onObservation = (observation: ConversationObservation): void => {
      if (signal.aborted || lane.watch !== watch) return
      // A notification can follow Core's opening snapshot but precede the port
      // returning its handle. Retain it until that owner and scope are known.
      if (!watch.handle) { if (!pending || pending.kind !== 'unavailable') pending = observation; return }
      if (observation.hostId !== reference.hostId || observation.agentSessionId !== reference.agentSessionId || observation.sourceHostId !== (sourceHostId ?? watch.handle.sourceHostId)) return
      const sources = acceptedSources ?? watch.handle.scope.sources.filter(source => source.kind === 'native')
      if (!sources.some(source => conversationSourceKey(source) === conversationSourceKey(observation.source))) return
      if (observation.kind === 'unavailable') { unavailable(observation.code); return }
      this.wake(lane)
    }
    try {
      const handle = await this.options.conversation.observe({ ...reference, ...(lane.view ? { view: lane.view } : {}) }, onObservation, signal)
      if (signal.aborted || lane.watch !== watch) { handle.dispose(); return }
      if (handle.hostId !== reference.hostId || handle.agentSessionId !== reference.agentSessionId || sourceHostId !== undefined && handle.sourceHostId !== sourceHostId) { handle.dispose(); throw Error('Foreign observation owner') }
      watch.handle = handle
      const sources = acceptedSources ?? handle.scope.sources.filter(source => source.kind === 'native')
      const failed = handle.coverage.find(value => (acceptedSources ? sources.some(source => conversationSourceKey(source) === conversationSourceKey(value.source)) : value.source.kind === 'native' || value.source.kind === 'native-unavailable') && ['unavailable', 'unsupported'].includes(value.current))
      if (failed) unavailable(failed.gaps[0]?.code)
      // A captured-only opening is useful to Core readers, but cannot establish
      // this dedicated native origin. The existing recovery lane may rediscover it.
      if (!acceptedSources && !sources.length) unavailable(failed?.gaps[0]?.code ?? 'AGENT_CONVERSATION_NATIVE_UNAVAILABLE')
      handle.closed.addEventListener('abort', () => unavailable(), { once: true })
      if (handle.closed.aborted) unavailable()
      if (pending) onObservation(pending)
    } catch (error) { unavailable(error instanceof AgentMuxError ? error.code : undefined) }
  }
  private prepareNativeRecovery(lane: Lane, after: ConversationCheckpoint, origin: ConversationCheckpoint): void {
    if (lane.nativeRecoveryWork || lane.abort.signal.aborted || this.closed) return
    const nativeOnly = (checkpoint: ConversationCheckpoint): ConversationCheckpoint => {
      const cuts = checkpoint.frontier.cuts.filter(cut => cut.kind === 'native')
      return { ...checkpoint, frontier: { ...checkpoint.frontier, scope: { sources: cuts.map(cut => ({ kind: 'native' as const, ...cut.checkpoint.source })) }, cuts } }
    }
    const checkpoint = nativeOnly(after), recover = nativeOnly(origin), signal = lane.abort.signal
    const reading: { view?: string | undefined } = {}
    lane.nativeRecoveryWork = (async () => {
      const input: ConversationChangesInput = { hostId: lane.binding.executionHostId, agentSessionId: lane.binding.agentSessionId, checkpoint, recover, limit: 1, maxBytes: CONVERSATION_MAX_READ_BYTES }
      const page = await this.retainPage(lane, reading, this.options.conversation.changes(input, signal).then(page => parseConversationChangesPageForWindow(page, input)))
      const failure = page.coverage.find(source => source.current === 'unavailable' || source.gaps.length)?.gaps[0]
      if (failure || !page.nativeRecoveryRange) throw new AgentMuxError('The original source range is not qualified for automatic recovery.', failure?.code ?? 'PUBLICATION_SOURCE_CONFLICT')
      if (!signal.aborted && !this.closed && this.authorized(lane.binding)) this.store.beginNativeRecovery(lane.binding, page.nativeRecoveryRange, after, () => this.authorized(lane.binding))
    })().catch(error => { if (!signal.aborted && !this.closed) this.sourceUnavailable(lane, 'source-gap', error, after) })
      .finally(async () => { await this.releaseRead(lane.binding, reading); lane.nativeRecoveryWork = undefined; if (!signal.aborted && !this.closed && ['clearing', 'qualifying', 'scanning', 'validating'].includes(this.store.nativeRecovery(lane.binding)?.phase ?? '')) this.wake(lane) })
  }
  private async scanNativeRecovery(lane: Lane): Promise<void> {
    const signal = lane.abort.signal, binding = lane.binding
    for (let count = 0; count < 1; count++) {
      const current = this.store.nativeRecovery(binding)
      if (!current || !this.authorized(binding)) return
      if (['clearing', 'qualifying', 'validating'].includes(current.phase)) {
        await new Promise<void>(done => setImmediate(done))
        if (signal.aborted || this.closed || !this.authorized(binding)) return
        this.store.advanceNativeRecovery(binding, () => this.authorized(binding)); lane.dirty = true
        if (this.store.nativeRecovery(binding)?.phase === 'replaying') this.resetLaneRead(lane)
        return
      }
      if (current.phase !== 'scanning') return
      const state = lane.nativeScan ??= {}
      const input: ConversationChangesInput = { hostId: binding.executionHostId, agentSessionId: binding.agentSessionId, checkpoint: current.checkpoint,
        through: { ...current.checkpoint, frontier: { ...current.checkpoint.frontier, cuts: [{ kind: 'native', checkpoint: current.range.through }] } },
        limit: 100, maxBytes: CONVERSATION_MAX_READ_BYTES, ...(state.cursor ? { cursor: state.cursor } : {}) }
      const page = await this.retainPage(lane, state, this.options.conversation.changes(input, signal).then(page => parseConversationChangesPageForWindow(page, input)))
      if (page.coverage.some(source => source.current === 'unavailable' || source.gaps.length)) throw new AgentMuxError('The original frozen recovery range is unavailable; its phase and original cut are retained.', 'PUBLICATION_SOURCE_CONFLICT')
      const consumed = consumeConversationWindowPage(page, state.pending)
      if (consumed.kind === 'pending') { state.pending = consumed.pending; state.cursor = page.nextCursor!; continue }
      this.store.stageNativeRecovery(binding, current, page, consumed.snapshot.units, () => this.authorized(binding))
      lane.nativeScan = undefined
      await this.releaseRead(binding, state)
      if (!page.more) { this.store.finishNativeRecoveryScan(binding, () => this.authorized(binding)); this.resetLaneRead(lane); return }
    }
    lane.dirty = true
  }
  private async catchUp(lane: Lane, adapter: PublicationAdapter): Promise<void> {
    const binding = lane.binding, signal = lane.abort.signal, reference = { hostId: binding.executionHostId, agentSessionId: binding.agentSessionId }
    try { await this.scanNativeRecovery(lane) } catch (error) { if (lane.nativeScan) await this.releaseRead(binding, lane.nativeScan); lane.nativeScan = undefined; this.sourceUnavailable(lane, 'source-gap', error); }
    let after = this.store.retainedCheckpoint(binding)
    let sourceHostId = after?.sourceHostId ?? binding.sourceFrontier?.sourceHostId
    if (!after && binding.publicationOrigin) await this.observeLane(lane)
    if (!after && binding.publicationOrigin) {
      try {
        const page = parseConversationCheckpointPage(await this.options.conversation.checkpoint({ ...reference, nativePosition: 'beginning', nativeSnapshot: 'scope' }, signal), reference)
        const native = page.checkpoint.frontier.cuts.filter(cut => cut.kind === 'native')
        if (native.length !== 1) {
          const failure = page.coverage.find(value => (value.source.kind === 'native' || value.source.kind === 'native-unavailable') && ['unavailable', 'unsupported'].includes(value.current))?.gaps[0]
          throw new AgentMuxError('The original native beginning is unavailable. Its first reply and input are retained.', failure?.code ?? 'AGENT_CONVERSATION_NATIVE_UNAVAILABLE')
        }
        const opening = lane.watch?.handle
        if (opening && (opening.sourceHostId !== page.sourceHostId || opening.scope.sources.some(source => source.kind === 'native' && (source.providerId !== native[0]!.checkpoint.source.providerId || source.nativeSessionId !== native[0]!.checkpoint.source.nativeSessionId)))) {
          if (lane.watch?.handle === opening) lane.watch.failure = { code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' }
          throw new AgentMuxError('The original native source changed while its beginning was established.', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
        }
        sourceHostId = page.sourceHostId
        after = this.store.checkpoint(binding, sourceHostId, { ...page.checkpoint, frontier: { ...page.checkpoint.frontier,
          scope: { sources: native.map(cut => ({ kind: 'native' as const, ...cut.checkpoint.source })) }, cuts: native } })
      } catch (error) { this.sourceUnavailable(lane, 'source-unconfirmed', error); return }
    }
    try { sourceHostId ??= (await this.options.conversation.checkpoint(reference, signal)).sourceHostId }
    catch (error) { this.sourceUnavailable(lane, 'source-unconfirmed', error); return }
    after ??= this.store.checkpoint(binding, sourceHostId)
    const acceptedSources = after.frontier.scope.sources
    await this.observeLane(lane, sourceHostId, acceptedSources)
    // Transient fragment state is bounded to one original batch. A restart discards
    // it and resumes the original durable cut, preserving all unknown effects.
    lane.read ??= { after }
    let recoveryAttempted = false
    let nativeFailure: { code?: string } | undefined
    for (let reads = 0; reads < 8; reads++) {
      if (signal.aborted || !this.authorized(binding)) return
      // A valid coverage/route envelope can exceed the interactive default before
      // any content fits. Use Core's existing wire bound for this background reader.
      const replaying = this.store.nativeRecovery(binding)?.phase === 'replaying'
      const state: NonNullable<Lane['read']> = lane.read, input: ConversationChangesInput = { ...reference, checkpoint: state.after, limit: 100, maxBytes: CONVERSATION_MAX_READ_BYTES, ...(state.cursor ? { cursor: state.cursor } : {}), ...(state.recover ? { recover: state.recover } : {}), ...(!replaying && lane.view ? { view: lane.view } : {}) }
      let page: ConversationChangesPage
      try { page = await this.retainPage(lane, state, this.options.conversation.changes(input, signal).then(page => parseConversationChangesPageForWindow(page, input))) }
      catch (error) { this.resetLaneRead(lane); this.sourceUnavailable(lane, 'source-gap', error, state.after); return }
      // Core may return captured records while the exact native changes read failed.
      // The current page, not an established cut or an open watch, owns that fact.
      const unavailable = page.coverage.find(value => (value.source.kind === 'native' || value.source.kind === 'native-unavailable') &&
        (value.current === 'unavailable' || value.current === 'unsupported' || value.gaps.length > 0))
      nativeFailure = unavailable ? { ...(unavailable.gaps[0]?.code ? { code: unavailable.gaps[0].code } : {}) } : undefined
      // A record match cannot establish that a rewritten range omitted nothing.
      // Keep the original native cut and explicit gap; independent captured facts
      // and the original admitted Outbox continue through their existing owners.
      const consumed = consumeConversationWindowPage(page, state.pending)
      if (consumed.kind === 'pending') {
        state.pending = consumed.pending
        if (page.nextCursor === state.cursor) throw Error('Original continuation made no progress')
        state.cursor = page.nextCursor!
        if (reads === 7) lane.dirty = true
        continue
      }
      const ordered = [...consumed.snapshot.units].reverse() // The Core wire explicitly declares newest-first.
      const resolvedText = await this.resolve(reference, ordered, signal, binding, adapter)
      const speakers = await this.speakers(reference, ordered, signal)
      const originals = binding.scope.publication === 'future-shared-conversation'
        ? new Map(ordered.map(unit => [unit.event.id, publicationMessageTargets(unit, binding.sourceFrontier).map(target => ({ key: target.key, ...(target.notificationId ? { notificationId: target.notificationId } : {}), record: target.record, revision: target.revision, ...(target.startUnconfirmed ? { startUnconfirmed: true as const } : {}), ...(target.part ? { part: target.part } : {}), messages: [], unavailable: true }))])) : new Map()
      const questions = adapter.questionActions ? this.options.permissions?.questions?.(binding, ordered) : undefined
      this.store.commitPage(binding, state.after, page, () => this.authorized(binding), { units: ordered, resolvedText, speakers, originals, ...(adapter.replyMetadata ? { replyMetadata: true } : {}), ...(adapter.replyAddress ? { replyAddress: true } : {}), ...(this.options.queryFeedback && adapter.queryFeedback ? { queryFeedback: true, ...(this.options.queryInput ? { queryAuthorized: (query: import('@agentmux/core/connections').ConnectionIngressMessage) => this.options.queryInput!.authorized(query, binding) } : {}) } : {}), fragmentBytes: adapter.fragmentBytesFor?.(binding) ?? adapter.fragmentBytes, ...(adapter.fragmentText ? { fragmentText: (payload, speaker, originalMessage, address) => adapter.fragmentText!(payload, binding, speaker, originalMessage, address) } : {}), ...(questions ? { questions } : {}) })
      after = page.checkpoint; lane.view = replaying ? undefined : page.window.view!; lane.viewId = replaying ? undefined : page.window.id; lane.read = { after }
      if (replaying) await this.releaseRead(binding, state)
      if (nativeFailure && !recoveryAttempted && ['AGENT_SESSION_HISTORY_REWRITTEN', 'AGENT_SESSION_HISTORY_SOURCE_CHANGED'].includes(nativeFailure.code ?? '') && !['clearing', 'qualifying', 'scanning', 'validating', 'awaiting-review', 'replaying', 'blocked'].includes(this.store.nativeRecovery(binding)?.phase ?? '') && this.store.nativeReplayQualified(binding)) {
        const origin = this.store.recoveryOrigin(binding)
        if (origin) {
          recoveryAttempted = true
          // Captured progress already committed above is retained. Core alone
          // validates the original native scope and freezes the replacement range.
          this.prepareNativeRecovery(lane, after, origin)
        }
      }

      if (lane.watch?.viewId !== lane.viewId) lane.dirty = true
      if (!page.more) { lane.read = undefined; break }
      if (reads === 7) lane.dirty = true
    }
    const failure = nativeFailure ?? lane.watch?.failure
    if (failure) this.sourceUnavailable(lane, nativeFailure ? 'source-gap' : 'source-unconfirmed', failure.code ? new AgentMuxError('The original publication source is unavailable.', failure.code) : undefined, after)
    else this.sourceObserved(lane, { state: 'ready', code: null, codeRecorded: false, checkpointKey: connectionDiagnosisCheckpointKey(after) }, after)
    this.recoverContent(lane, adapter)
    lane.observation = this.store.coverage(binding).state === 'incomplete' ? { state: 'unavailable', reason: 'content-unconfirmed' }
      : lane.sourceRead?.observation.state === 'ready' && lane.watch?.handle && !lane.watch.failure && !lane.watch.handle.closed.aborted ? { state: 'ready' } : { state: 'unavailable', reason: 'source-unconfirmed' }
  }
  private sourceObserved(lane: Lane, observation: ConnectionDeliverySourceObservation, checkpoint: ConversationCheckpoint | null = null): void {
    lane.sourceRead = { observation, checkpoint: checkpoint === null ? null : structuredClone(checkpoint) }
  }
  private sourceUnavailable(lane: Lane, reason: 'source-unconfirmed' | 'source-gap', error: unknown, checkpoint?: ConversationCheckpoint): void {
    const code = error instanceof AgentMuxError ? error.code : undefined
    lane.observation = { state: 'unavailable', reason }
    this.sourceObserved(lane, { state: 'unavailable', reason, code: connectionDiagnosisSourceCode(code), codeRecorded: code !== undefined,
      checkpointKey: checkpoint ? connectionDiagnosisCheckpointKey(checkpoint) : lane.sourceRead?.observation.checkpointKey ?? null }, checkpoint)
  }
  private async originalMessages(binding: RoomBinding, units: readonly ConversationUnit[], signal: AbortSignal): Promise<Map<string, PublicationA2A[]>> {
    if (binding.scope.publication !== 'future-shared-conversation') return new Map()
    const reference = { hostId: binding.executionHostId, agentSessionId: binding.agentSessionId }
    const originals = await readPublicationA2A(reference, units, {
      notification: (...input) => this.until(this.options.conversation.notification(...input), signal),
      message: (...input) => this.until(this.options.conversation.message(...input), signal)
    }, signal, binding.sourceFrontier)
    const details = new Map<string, Promise<PublicationSpeakerDetails>>()
    for (const rows of originals.values()) for (const row of rows) for (const message of row.messages) {
      const target = message.speaker!.reference!, key = JSON.stringify(target)
      if (this.options.speaker && !details.has(key)) details.set(key, this.speakerDetails(target, signal))
      if (details.has(key)) {
        const observed = await details.get(key)!, speaker = message.speaker!
        if (observed.name !== undefined) speaker.name = observed.name
        if (observed.nameRevision !== undefined) speaker.nameRevision = observed.nameRevision
        if (observed.mote !== undefined) speaker.mote = observed.mote
        if (observed.avatar !== undefined) speaker.avatar = observed.avatar
      }
    }
    return originals
  }
  /** Read names afresh while sharing the exact portrait read across related requests. */
  async speakerDetails(reference: ConversationRef, signal: AbortSignal = this.speakerLifetime.signal, mote?: MoteChatTarget): Promise<PublicationSpeakerDetails> {
    signal.throwIfAborted()
    if (!this.options.speaker) return {}
    const budget = AbortSignal.any([signal, AbortSignal.timeout(OPTIONAL_DISPLAY_WAIT_MS)])
    let observed: PublicationSpeakerDetails = {}
    try {
      const { portrait, ...details } = await this.until(this.options.speaker(reference, this.speakerLifetime.signal, mote), budget)
      observed = details
      if (!portrait) return observed
      observed = { ...details, avatar: { observation: 'unconfirmed' } }
      const selected = await this.until(portrait(), budget)
      observed = { ...selected.details, ...details }
      if (!selected.image) return observed
      const key = JSON.stringify([reference.hostId, reference.agentSessionId, selected.image.key])
      let reading = this.portraitReads.get(key)
      if (!reading) {
        reading = selected.image.read().finally(() => { this.portraitReads.delete(key) })
        this.portraitReads.set(key, reading)
      }
      return { ...observed, avatar: await this.until(reading, budget) }
    } catch { signal.throwIfAborted(); return observed }
  }
  private async speakers(reference: ConversationRef, units: readonly ConversationUnit[], signal: AbortSignal): Promise<Map<string, PublicationSpeaker>> {
    const result = new Map<string, PublicationSpeaker>(), details = new Map<string, Promise<PublicationSpeakerDetails>>()
    for (const unit of units) {
      const speaker = publicationSpeaker(unit, reference)
      if (speaker.kind === 'agent' && speaker.reference && this.options.speaker) {
        const target = speaker.reference, key = JSON.stringify(target)
        if (!details.has(key)) details.set(key, this.speakerDetails(target, signal))
        const observed = await details.get(key)!
        if (observed.name !== undefined) speaker.name = observed.name
        if (observed.nameRevision !== undefined) speaker.nameRevision = observed.nameRevision
        if (observed.mote !== undefined) speaker.mote = observed.mote
        if (observed.avatar !== undefined) speaker.avatar = observed.avatar
      }
      result.set(unit.event.id, speaker)
    }
    return result
  }
  private async resolve(reference: ConversationRef, units: readonly ConversationUnit[], signal: AbortSignal, binding: RoomBinding, adapter: PublicationAdapter, resource?: ConversationContentRef): Promise<Map<string, ResolvedPublicationPart>> {
    const result = new Map<string, ResolvedPublicationPart>()
    for (const unit of units) {
      const records = new Map(unit.records.map(record => [record.id, record]))
      for (const slot of unit.event.content) {
        const record = records.get(slot.recordId)!
        if (!isCompleteConversationRecord(record) || publicationPartDisposition(binding, unit.event, record, slot.selector) !== 'publish') continue
        const ref = { record: record.reference!, recordRevision: record.revision, selector: slot.selector }
        const key = publicationPartKey(ref)
        const readResources = resource?.recordRevision === record.revision && publicationPartKey(resource) === key
        const original = record.original
        if (original.kind === 'captured') {
          if (original.item.kind !== 'user_message') continue
          const value = this.store.retainedResource(binding, ref) ??
            await publicationInputImages(original.item, reference, readResources ? this.options.conversation.inputResource : undefined, adapter.images, signal)
          if (value) result.set(key, value)
          continue
        }
        if (record.reference!.source.kind !== 'native' || slot.selector.kind !== 'native-part') continue
        const item = original.item, part = item.contentParts[slot.selector.partIndex]!
        const retained = item.questionRequest || item.questionAnswers?.length ? undefined : this.store.retainedResource(binding, ref, part.kind === 'resource')
        if (retained) { result.set(key, retained); continue }
        const nativeSource = record.reference!.source, partIndex = slot.selector.partIndex
        const markdown = async (text: string) => item.kind !== 'assistant-message' ? undefined : publicationMarkdown(text, {
          source: { providerId: nativeSource.providerId, nativeSessionId: nativeSource.nativeSessionId },
          recordId: item.id, ...(item.turnId ? { turnId: item.turnId } : {}), partIndex,
          ...(part.kind === 'resource' ? { expectedReference: part.reference } : {})
        }, async input => {
          const response = await this.options.conversation.resource(reference, input, signal)
          if (response.agentSessionId !== reference.agentSessionId) throw Error('Foreign Markdown resource Session')
          return response
        }, readResources ? adapter.images : undefined, signal, (textSha256, start, end) => this.store.retainedDiagram(binding,
          ref, text, textSha256, start, end))
        if (part.kind === 'text') {
          const value = await markdown(part.text)
          if (value) result.set(key, value)
          continue
        }
        if (part.kind !== 'resource') continue
        const deferred = part.resourceType === 'text' && part.content?.kind === 'resource'
        if (binding.scope.publication === 'future-shared-conversation' &&
          ((part.resourceType === 'image' || deferred) && adapter.images || (part.resourceType === 'file' || deferred) && adapter.files)) {
          if (!readResources) { result.set(key, { kind: 'resource-deferred' }); continue }
          result.set(key, { kind: part.resourceType === 'file' ? 'file-unavailable' : 'image-unavailable' })
          const input = { source: { providerId: record.reference!.source.providerId, nativeSessionId: record.reference!.source.nativeSessionId }, recordId: item.id,
            ...(item.turnId ? { turnId: item.turnId } : {}), partIndex: slot.selector.partIndex, expectedReference: part.reference }
          if ((part.resourceType === 'image' || deferred) && adapter.images) try {
            const request = { ...input, maxBytes: adapter.images.maxBytes, representation: 'image' as const }
            const response = await this.options.conversation.resource(reference, request, signal)
            if (response.agentSessionId !== reference.agentSessionId) throw Error('Foreign image resource Session')
            const { agentSessionId: _session, ...original } = response
            const read = parseProviderSessionHistoryResourceReadResult(original, request).result
            if (read.status === 'read') {
              const image = publicationImage(read)
              if (adapter.images.accepts(image)) { result.set(key, { kind: 'image', image }); continue }
            }
          } catch { signal.throwIfAborted() /* Keep this exact part as a recoverable gap. */ }
          if ((part.resourceType === 'file' || deferred) && adapter.files) try {
            const request = { ...input, maxBytes: adapter.files.maxBytes, representation: 'file' as const }
            const response = await this.options.conversation.resource(reference, request, signal)
            if (response.agentSessionId !== reference.agentSessionId) throw Error('Foreign file resource Session')
            const { agentSessionId: _session, ...original } = response
            const read = parseProviderSessionHistoryResourceReadResult(original, request).result
            if (read.status === 'file') {
              const file = publicationFile(read)
              if (adapter.files.accepts(file)) result.set(key, { kind: 'file', file })
            }
          } catch { signal.throwIfAborted() /* Independent text is retained. */ }
          continue
        }
        if (part.resourceType !== 'text' || !part.content || part.content.kind === 'resource' || binding.scope.publication === 'future-native-user-facing' && part.content.kind !== 'text') continue
        if (!readResources) continue
        try {
          const value = await readSessionHistoryTextResource(part, slot.selector.partIndex,
            { source: { providerId: record.reference!.source.providerId, nativeSessionId: record.reference!.source.nativeSessionId }, recordId: item.id, ...(item.turnId ? { turnId: item.turnId } : {}) },
            async input => {
              const response = await this.options.conversation.resource(reference, input, signal)
              if (response.agentSessionId !== reference.agentSessionId) throw Error('Foreign resource Session')
              return response
            }, signal)
          result.set(key, value.kind === 'text' ? await markdown(value.text) ?? value : value)
        } catch { signal.throwIfAborted() /* Exact unresolved part is durably accounted; other contents keep flowing. */ }
      }
    }
    return result
  }
  private async gapUnits(lane: Lane, gaps: readonly ConnectionDeliveryGap[]): Promise<ConversationUnit[]> {
    const gap = gaps[0]!
    const binding = lane.binding, reference = { hostId: binding.executionHostId, agentSessionId: binding.agentSessionId }, signal = lane.abort.signal
    let cursor: string | undefined, pending: JsonReadAssembly | undefined
    const units: ConversationUnit[] = []
    const reading: { view?: string | undefined } = {}
    try {
      for (let reads = 0; reads < 1024; reads++) {
        signal.throwIfAborted()
        const input = { ...reference, anchor: gap.anchor!, maxBytes: 128 * 1024, ...(cursor ? { cursor } : {}) }
        const page = await this.until(this.retainPage(lane, reading, this.options.conversation.inspect(input, signal).then(page => parseConversationReadPageForWindow(page, input))), signal)
        for (const entry of page.items) {
          if (entry.kind !== 'item' && entry.kind !== 'fragment') throw new AgentMuxError('Publication requires the original anchored body. Its delivery gap is retained.', 'CONTROL_PROTOCOL_ERROR')
          const value = consumeJsonReadEntry({ entry, scopeKey: JSON.stringify(gap.anchor), ...(pending ? { pending } : {}), maxTotalBytes: CONVERSATION_MAX_UNIT_BYTES })
          if (value.kind === 'pending') { pending = value.pending; continue }
          pending = undefined; units.push(parseConversationUnit(value.value, { hostId: page.sourceHostId, agentSessionId: binding.agentSessionId }, page.scope))
        }
        if (!page.nextCursor) {
          if (pending) throw Error('Original part fragments are incomplete')
          if (!units.length) {
            const failure = page.coverage.flatMap(c => c.gaps).find(g => g.code === 'AGENT_CONVERSATION_VERSION_UNAVAILABLE')
            if (failure && !signal.aborted && this.authorized(binding))
              for (const target of gaps) this.store.versionUnavailable(binding, target, failure.code)
          }
          return units
        }
        if (cursor === page.nextCursor) throw Error('Original part continuation made no progress')
        cursor = page.nextCursor
      }
      return units
    } finally { await this.releaseRead(binding, reading) }
  }
  /** One cancellable related journal read cannot hold this Binding's ordinary speech lane. */
  private recoverOriginalMessages(lane: Lane, adapter: PublicationAdapter, gap: ConnectionDeliveryGap): void {
    if (lane.originalReading) return
    const binding = lane.binding, signal = lane.abort.signal
    let recovered = false
    lane.originalReading = Promise.resolve().then(async () => {
      for (const unit of await this.gapUnits(lane, [gap])) {
        const originals = await this.originalMessages(binding, [unit], signal)
        signal.throwIfAborted()
        this.store.recoverOriginalMessages(binding, gap, unit, originals.get(unit.event.id) ?? [], () => this.authorized(binding), adapter.fragmentBytesFor?.(binding) ?? adapter.fragmentBytes, adapter.fragmentText ? (payload, speaker, originalMessage) => adapter.fragmentText!(payload, binding, speaker, originalMessage) : undefined)
        if ([...originals.values()].flat().some(value => !value.unavailable)) recovered = true
      }
    }).catch(() => { /* The exact durable gap retains its original target; ordinary publication stays usable. */ })
      .finally(() => { lane.originalReading = undefined; if (recovered && !signal.aborted && this.authorized(binding)) this.wake(lane) })
  }
  private recoverContent(lane: Lane, adapter: PublicationAdapter): void {
    const binding = lane.binding, reference = { hostId: binding.executionHostId, agentSessionId: binding.agentSessionId }, signal = lane.abort.signal
    const active = lane.contentReads ??= new Map()
    // Bound active resource observations, not the number or age of durable gaps.
    // The original cursor continues when a slot completes; slow reads do not own speech.
    if (active.size >= 4) return
    const gaps = this.store.recoverableGaps(binding, lane.gapAfter ?? 0)
    if (!gaps.length) { delete lane.gapAfter; return }
    const batches = new Map<string, ReturnType<typeof originalPartBatch>>()
    for (const { ordinal, gap } of gaps) {
      if (!gap.anchor || signal.aborted || !this.authorized(binding)) continue
      if (gap.code === 'PUBLICATION_A2A_ORIGINAL_UNAVAILABLE') {
        if (!lane.originalReading) { lane.gapAfter = ordinal; this.recoverOriginalMessages(lane, adapter, gap) }
        continue
      }
      lane.gapAfter = ordinal
      if (!gap.part) continue
      const key = JSON.stringify([publicationPartKey(gap.part), gap.part.recordRevision])
      if (active.has(key)) continue
      const origin = JSON.stringify([gap.anchor, gap.event])
      const batch = batches.get(origin) ?? originalPartBatch(targets => this.gapUnits(lane, targets))
      batches.set(origin, batch)
      batch.gaps.push(gap)
      const selector = gap.part.selector
      if (selector.kind === 'native-part') batch.pending.add(selector.partIndex)
      let progressed = false
      const work = Promise.resolve().then(async () => {
        signal.throwIfAborted()
        for (const unit of await this.until(batch.units(), signal)) {
          const speakers = await this.speakers(reference, [unit], signal)
          signal.throwIfAborted()
          const resolved = await this.until(this.resolve(reference, [unit], signal, binding, adapter, gap.part), signal)
          if (batch.gaps.length > 1 && selector.kind === 'native-part') await batch.inOrder(selector.partIndex)
          signal.throwIfAborted()
          const questions = adapter.questionActions ? this.options.permissions?.questions?.(binding, [unit]) : undefined
          progressed = this.store.recoverPart(binding, gap, unit, resolved, () => this.authorized(binding), adapter.fragmentBytesFor?.(binding) ?? adapter.fragmentBytes, adapter.fragmentText ? (payload, speaker, originalMessage) => adapter.fragmentText!(payload, binding, speaker, originalMessage) : undefined, speakers.get(unit.event.id), adapter.replyMetadata, questions) || progressed
        }
      }).catch(() => { /* The exact original gap remains durable; no input or effect is replayed. */ })
        .finally(() => {
          active.delete(key)
          // Unchanged gaps retry through the existing Host refresh, not a self-waking read loop.
          if (progressed && !signal.aborted && this.authorized(binding)) this.wake(lane)
        })
      active.set(key, work)
      if (active.size >= 4) break
    }
  }
  private effectObservation(binding: RoomBinding, projectionId?: string): PublicationObservation | undefined {
    const state = this.store.unresolvedState(binding, projectionId)
    return state === 'unknown' ? { state: 'unknown', reason: 'effect-unconfirmed' }
      : state === 'not-applied' ? { state: 'unavailable', reason: 'effect-unconfirmed' } : undefined
  }
  /** Optional observation has one in-flight read on the existing lane; it never gates new independent effects. */
  private reconcile(lane: Lane, adapter: PublicationAdapter, projectionId?: string): void {
    if (lane.inspection || lane.abort.signal.aborted || this.closed) return
    let original = this.store.nextUnconfirmed(lane.binding, lane.inspectionAfter, projectionId)
    if (!original && lane.inspectionAfter) { delete lane.inspectionAfter; original = this.store.nextUnconfirmed(lane.binding, undefined, projectionId) }
    if (!original) return
    lane.inspectionAfter = original.operationId
    if (original.state === 'dispatching') original = this.store.settle(original.operationId, original.attempt!, { state: 'unknown', reason: 'effect-unconfirmed' })
    const retained = original
    if (!adapter.inspect || !retained.prepared) return
    const authorized = () => lane.notice ? this.noticeAuthorized(retained) : this.authorized(lane.binding)
    lane.inspection = Promise.resolve().then(async () => {
      if (!authorized() || lane.abort.signal.aborted) return
      let credential: string | null
      try { credential = await this.options.connections.resolveCredential(lane.binding.connectionId) } catch { credential = null }
      if (!credential || !authorized() || lane.abort.signal.aborted) return
      const signal = AbortSignal.any([lane.abort.signal, AbortSignal.timeout(30_000)])
      const observation = Promise.resolve(adapter.inspect!(parsePreparedPublication(retained.prepared, adapter), retained.target, credential, signal, retained.mapping))
      observation.then(receipt => {
        if (!receipt || this.closed) return
        try {
          const before = this.store.inspect(retained.operationId), settled = this.store.settle(retained.operationId, retained.attempt!, receipt)
          // Null/unchanged uncertainty must not create a self-sustaining recovery loop.
          if (before?.state !== settled.state) this.wake(lane)
        } catch { /* A stale/contradictory read cannot rewrite an authoritative original attempt. */ }
      }, () => {})
      // An adapter that ignores abort cannot occupy the lane's observation slot forever.
      // Its genuinely late receipt still belongs to the retained attempt above.
      await this.until(observation, signal)
    }).catch(() => { /* Only this exact observation remains unconfirmed; input and independent publication continue. */ })
      .finally(() => { lane.inspection = undefined })
  }
  private queryAuthorized(operation: PublicationOperation, binding: RoomBinding): boolean {
    if (!operation.queryFeedback || (operation.queryFeedback.stage === 'received' && !operation.inputOnlyFeedback) || !this.options.queryInput) return true
    const row = this.store.database.prepare('SELECT record_json FROM connection_ingress_message WHERE ingress_id=?').get(operation.queryFeedback.ingressId)
    if (!row) return false
    const query = JSON.parse(String(row.record_json)) as import('@agentmux/core/connections').ConnectionIngressMessage
    return (!operation.inputOnlyFeedback || query.conversationKind === 'direct' && query.externalMessageId === operation.queryFeedback.messageId &&
      (!query.input || query.input.author.bindingId === binding.bindingId && query.input.author.bindingRevision === binding.revision)) &&
      this.options.queryInput.authorized(query, binding)
  }
  private wakePortraitUpload(operationId: string): void {
    if (this.closed) return
    for (const audience of this.store.portraitAudiences(operationId)) {
      const lane = this.lanes.get(audience.bindingId)
      if (lane?.binding.revision === audience.revision) this.wake(lane)
    }
  }
  /** Continue the exact original resource through the existing upload owner, before or after its body. */
  private prepareAvatar(original: PublicationOperation, lane: Lane, adapter: PublicationAdapter, credential: string, authorized: () => boolean): Promise<unknown> | undefined {
    if (this.closed || lane.abort.signal.aborted || !authorized() || !original.speaker?.avatar || !adapter.images?.upload) return
    const attemptKey = (operationId: string, attempt: number) => `${operationId}:avatar:${attempt}`
    const last = original.avatarUploads?.at(-1)
    if (last?.state === 'dispatching' && !this.resourcePreparations.has(attemptKey(original.operationId, original.avatarUploads!.length))) {
      this.store.settleResourceUpload(original.operationId, original.avatarUploads!.length, { state: 'unknown' }, 'avatar')
      return
    }
    if (!last && !original.avatarSource && (!original.speaker.avatar.image || adapter.images.accepts(original.speaker.avatar.image))) {
      const upload = this.store.claimResourceUpload(original.operationId, authorized, 'avatar', (operationId, attempt) => this.resourcePreparations.has(attemptKey(operationId, attempt)))
      if (upload?.speaker?.avatar?.image && !upload.avatarSource) {
        const uploadSignal = AbortSignal.any([lane.abort.signal, AbortSignal.timeout(30_000)])
        const id = attemptKey(upload.operationId, upload.avatarUploads!.length)
        const effect = Promise.resolve().then(() => authorized() && !uploadSignal.aborted
          ? adapter.images!.upload!(upload.speaker!.avatar!.image!, upload.target, credential, uploadSignal)
          : { state: 'unknown' as const })
        const retained = effect.then(receipt => {
          if (!this.closed) this.store.settleResourceUpload(upload.operationId, upload.avatarUploads!.length, receipt, 'avatar')
          return receipt
        }, () => {
          const receipt = { state: 'unknown' as const }
          if (!this.closed) this.store.settleResourceUpload(upload.operationId, upload.avatarUploads!.length, receipt, 'avatar')
          return receipt
        }).catch(() => ({ state: 'unknown' as const })).finally(() => { this.resourcePreparations.delete(id); this.wakePortraitUpload(upload.operationId) })
        this.resourcePreparations.set(id, retained)
      }
    }
    original = this.store.inspect(original.operationId)!
    const sourceId = original.avatarSource?.operationId ?? original.operationId
    const sourceAttempt = original.avatarSource?.attempt ?? original.avatarUploads?.length ?? 0
    if (original.avatarSource || original.avatarUploads?.length) return this.resourcePreparations.get(attemptKey(sourceId, sourceAttempt))
    const avatar = original.speaker!.avatar!
    if (avatar.image || avatar.code || !avatar.input || !avatar.revision || !this.options.conversation.inputResource) return
    const id = original.operationId + ':avatar-resource'
    const pending = this.resourcePreparations.get(id)
    if (pending) return pending
    const reference = { hostId: lane.binding.executionHostId, agentSessionId: lane.binding.agentSessionId }
    const request = { key: avatar.input, purpose: 'author-avatar' as const, index: 0, revision: avatar.revision, maxBytes: 144 * 1024 }
    const key = 'input-avatar:' + JSON.stringify([reference, request])
    let reading = this.resourcePreparations.get(key)
    if (!reading) {
      // The real shared read outlives a lane's observation deadline or release.
      reading = Promise.resolve().then(() => this.options.conversation.inputResource!(reference, request, this.speakerLifetime.signal))
        .finally(() => { this.resourcePreparations.delete(key) })
      this.resourcePreparations.set(key, reading)
    }
    const work = reading.then(value => {
      if (this.closed) return
      const resource = parseAgentInputResourceResult(value, request)
      const retained = this.store.settleAvatarResource(original.operationId, resource)
      if (resource.status === 'available' && retained) {
        const uploading = this.prepareAvatar(retained, lane, adapter, credential, authorized)
        if (!uploading) this.wakePortraitUpload(original.operationId)
        return uploading
      }
    }).catch(() => { /* An optional source read never changes the original body or input. */ })
      .finally(() => { this.resourcePreparations.delete(id) })
    this.resourcePreparations.set(id, work)
    return work
  }
  /** Optional native effects occupy no body-dispatch slot and never become its predecessor. */
  private completePortraits(lane: Lane, adapter: PublicationAdapter): void {
    if (!adapter.cards || this.closed || lane.abort.signal.aborted) return
    let after = lane.portraitAfter
    for (let count = 0; count < 16; count++) {
      const original = this.store.nextPortrait(lane.binding, after)
      if (!original) { delete lane.portraitAfter; return }
      after = original.operationId
      const id = original.operationId + ':portrait'
      if (this.resourcePreparations.has(id)) continue
      const work = Promise.resolve().then(async () => {
        if (!this.authorized(lane.binding) || lane.abort.signal.aborted) return
        const credential = await this.options.connections.resolveCredential(lane.binding.connectionId)
        if (!credential || !this.authorized(lane.binding) || lane.abort.signal.aborted) return
        let current = this.store.inspect(original.operationId)!
        const authorized = () => this.authorized(lane.binding) && (current.payload.kind !== 'question' || this.options.permissions?.authorized(current) === true)
        if (!authorized()) return
        if (current.portrait?.state === 'pending') {
          await this.prepareAvatar(current, lane, adapter, credential, authorized)
          current = this.store.inspect(original.operationId)!
        }
        if (current.portrait?.state === 'dispatching') current = this.store.settlePortrait(current.operationId, { state: 'unknown', reason: 'effect-unconfirmed' })
        const claimed = current.portrait?.state === 'pending' ? this.store.claimPortrait(current.operationId, authorized, adapter) : null
        if (!claimed && (current.portrait?.state !== 'unknown' || !this.store.portraitInspectable(current))) return
        const retained = claimed ?? current, portrait = retained.portrait
        if (!portrait || !('prepared' in portrait) || !retained.mapping) return
        const signal = AbortSignal.any([lane.abort.signal, AbortSignal.timeout(30_000)])
        if (!authorized() || signal.aborted) return
        const effect = claimed ? adapter.cards!.portrait(portrait.prepared, retained.target, credential, signal, retained.mapping)
          : adapter.cards!.inspectPortrait(portrait.prepared, retained.target, credential, signal, retained.mapping)
        const settle = (receipt: PortraitReceipt | null) => { if (receipt && !this.closed) this.store.settlePortrait(retained.operationId, receipt, claimed ? 'effect' : 'readback') }
        effect.then(receipt => { try { settle(receipt) } catch { /* Retain the original authoritative receipt. */ } }, () => {})
        try { await this.until(effect, signal) }
        catch { if (claimed) settle({ state: 'unknown', reason: 'effect-unconfirmed' }) }
      }).catch(() => { /* Optional observation cannot consume or block the original body. */ }).finally(() => { this.resourcePreparations.delete(id) })
      this.resourcePreparations.set(id, work)
    }
    if (after && this.store.nextPortrait(lane.binding, after)) { lane.portraitAfter = after; lane.dirty = true }
    else delete lane.portraitAfter
  }
  private async drain(lane: Lane, adapter: PublicationAdapter, projectionId?: string, authorityObservation?: PublicationObservation): Promise<PublicationObservation | undefined> {
    const binding = lane.binding, signal = lane.abort.signal
    const laneAuthorized = () => lane.notice ? this.noticeAuthorized(lane.notice) : this.authorized(binding)
    const accepted = new Map<string, { unit: ConversationUnit; frontier: ConversationCheckpoint; resolved: ReadonlyMap<string, ResolvedPublicationPart> }>()
    const qualified = new Set<string>() // One frozen representation is verified once in this bounded drain.
    let after = projectionId === undefined ? lane.querySkipAfter : undefined
    if (projectionId === undefined) lane.querySkipAfter = undefined
    for (let count = 0; count < 16; count++) {
      if (signal.aborted || !laneAuthorized()) return
      let original = this.store.next(binding, projectionId, after)
      if (!original) return authorityObservation ?? this.effectObservation(binding, projectionId)
      const authorized = () => lane.notice ? this.noticeAuthorized(original!) : this.authorized(binding)
      // Authority belongs to this one query; keep its original pending effect
      // and continue independent projections without turning feedback into a lane gate.
      if (!this.queryAuthorized(original, binding)) { after = original.operationId; continue }
      let credential: string | null
      try { credential = await this.options.connections.resolveCredential(binding.connectionId) }
      catch (error) { return { state: 'unavailable', reason: credentialLookupFailure(error) ?? 'storage-unconfirmed' } }
      if (!credential) return { state: 'unavailable', reason: 'credential-missing' }
      if (signal.aborted || !authorized()) return
      const frozen = JSON.stringify([original.projectionId, original.sourceRevision])
      const relevant = qualified.has(frozen) ? [] : this.store.pendingRecords(original)
      if (!qualified.has(frozen) && !original.originalMessage && ['speech', 'image', 'file', 'question', 'failure'].includes(original.payload.kind) && original.effect === 'upsert' && ['native', 'captured'].includes(original.reference.source.kind)) {
        const reference = { hostId: binding.executionHostId, agentSessionId: binding.agentSessionId }
        try {
          for (const record of relevant) {
            const key = conversationRecordId(record)
            if (accepted.has(key)) continue
            let cursor: string | undefined, pending: ConversationWindowAssembly | undefined, complete = false
            const reading: { view?: string | undefined } = {}
            try {
              while (!complete) {
                signal.throwIfAborted()
                const input = { ...reference, record, maxBytes: 128 * 1024, ...(cursor ? { cursor } : {}) }
                const page = await this.retainPage(lane, reading, this.options.conversation.inspect(input, signal).then(page => parseConversationReadPageForWindow(page, input)))
                const before = (pending?.bytes ?? 0) + (pending?.fragment?.receivedBytes ?? 0)
                const consumed = consumeConversationWindowPage(page, pending)
                if (consumed.kind === 'complete') {
                  const unit = consumed.snapshot.units.find(unit => unit.records.some(value => conversationRecordId(value.reference!) === key))
                  if (!unit) throw Error('The exact pending conversation record is unavailable')
                  accepted.set(key, { unit, frontier: page.window.checkpoint, resolved: await this.resolve(reference, [unit], signal, binding, adapter) }); complete = true; break
                }
                pending = consumed.pending
                if (!page.items.length || !page.nextCursor || cursor === page.nextCursor || pending.bytes + (pending.fragment?.receivedBytes ?? 0) <= before) throw Error('The exact pending record made no progress')
                cursor = page.nextCursor
              }
            } finally { await this.releaseRead(binding, reading) }
          }
        } catch { signal.throwIfAborted() /* The exact missing observation becomes a durable gap below. */ }
        const qualification = this.store.qualifyPending(binding, original, accepted, this.store.checkpoint(binding, binding.sourceFrontier?.sourceHostId ?? original.reference.hostId))
        if (qualification === 'cancelled') continue
        if (qualification !== 'qualified') {
          if (original.payload.kind === 'failure') { authorityObservation = { state: 'unavailable', reason: 'source-unconfirmed' }; after = original.operationId; continue }
          return { state: 'unavailable', reason: 'source-unconfirmed' }
        }
        qualified.add(frozen)
      }
      if (original.effect === 'upsert' && original.speaker?.avatar && !original.prepared && original.attempt === undefined) {
        const optional = AbortSignal.any([signal, AbortSignal.timeout(OPTIONAL_DISPLAY_WAIT_MS)])
        const effect = this.prepareAvatar(original, lane, adapter, credential, authorized)
        if (effect) try {
          // Let already-settled absence/cache results take their fast path; no second wait budget.
          await this.until(Promise.race([effect, new Promise<void>(done => setImmediate(done))]), optional)
        } catch { signal.throwIfAborted() }
        original = this.store.inspect(original.operationId)!
        const preparing = this.resourcePreparations.has(original.operationId + ':avatar-resource') ||
          this.resourcePreparations.has(`${original.avatarSource?.operationId ?? original.operationId}:avatar:${original.avatarSource?.attempt ?? original.avatarUploads?.length ?? 0}`)
        if (preparing && adapter.cards && !original.cardPreparation) {
          const cardAuthorized = () => authorized() && (original!.payload.kind !== 'question' || this.options.permissions?.authorized(original!) === true)
          const preparation = this.store.claimCard(original.operationId, cardAuthorized, adapter, true)
          if (preparation?.cardPreparation) {
            const id = preparation.operationId + ':card', createSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
            const settle = (receipt: CardCreateReceipt) => { if (!this.closed) this.store.settleCard(preparation.operationId, receipt) }
            const create = Promise.resolve().then(() => cardAuthorized() && !createSignal.aborted
              ? adapter.cards!.create(preparation.cardPreparation!.prepared, preparation.target, credential, createSignal)
              : { state: 'not-applied' as const, reason: 'adapter-unavailable' as const })
            create.then(receipt => { try { settle(receipt) } catch { /* Preserve the original receipt. */ } }, () => {})
            const observed = this.until(create, createSignal).catch(() => { settle({ state: 'unknown', reason: 'effect-unconfirmed' }) })
              .catch(() => {}).finally(() => { this.resourcePreparations.delete(id) })
            this.resourcePreparations.set(id, observed)
          }
        }
        if (effect) try {
          // A short optional preparation belongs to this original unprepared wire,
          // not Agent input or a new background polling/decoration lifecycle.
          await this.until(effect, optional)
        } catch { signal.throwIfAborted() /* The original body proceeds without a portrait. */ }
        original = this.store.inspect(original.operationId)!
        if (signal.aborted || !authorized()) return
      }
      if (!adapter.directResources && (original.payload.kind === 'image' || original.payload.kind === 'file') && original.effect === 'upsert' && !original.prepared) {
        const last = original.uploads?.at(-1)
        if (last?.state === 'dispatching') { this.store.settleResourceUpload(original.operationId, original.uploads!.length, { state: 'unknown' }); continue }
        if (last?.state !== 'confirmed') {
          if (original.payload.kind === 'image' ? !adapter.images?.upload || !adapter.images.accepts(original.payload.image) : !adapter.files?.upload || !adapter.files.accepts(original.payload.file)) return { state: 'unavailable', reason: 'adapter-unavailable' }
          const upload = this.store.claimResourceUpload(original.operationId, () => authorized())
          if (!upload || (upload.payload.kind !== 'image' && upload.payload.kind !== 'file')) return
          if (signal.aborted || !authorized()) { this.store.settleResourceUpload(upload.operationId, upload.uploads!.length, { state: 'unknown' }); return }
          const uploadSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
          let effect: Promise<ResourceUploadReceipt>
          try { effect = Promise.resolve(upload.payload.kind === 'image'
            ? adapter.images!.upload!(upload.payload.image, upload.target, credential, uploadSignal)
            : adapter.files!.upload!(upload.payload.file, upload.target, credential, uploadSignal)) }
          catch { effect = Promise.reject(new Error('Unconfirmed original resource upload.')) }
          const settle = (receipt: ResourceUploadReceipt) => { if (!this.closed) this.store.settleResourceUpload(upload.operationId, upload.uploads!.length, receipt) }
          effect.then(receipt => {
            try { settle(receipt) } catch { try { settle({ state: 'unknown' }) } catch { /* Preserve the same unconfirmed upload attempt. */ } }
            this.wake(lane)
          }, () => {})
          try { await this.until(effect, uploadSignal) } catch { try { settle({ state: 'unknown' }) } catch { /* Preserve its authoritative receipt or unconfirmed storage. */ } }
          if (signal.aborted || !authorized()) return
          original = this.store.inspect(upload.operationId)!
          if (original.uploads?.at(-1)?.state !== 'confirmed') continue
        }
      }
      if (!this.queryAuthorized(original, binding)) { after = original.operationId; continue }
      if (['permission', 'question'].includes(original.payload.kind) && !this.options.permissions?.authorized(original)) { authorityObservation = { state: 'unavailable', reason: 'source-unconfirmed' }; after = original.operationId; continue }
      const claimed = this.store.claimNext(binding, original.operationId, () => authorized() && this.queryAuthorized(original!, binding) && (!['permission', 'question'].includes(original!.payload.kind) || this.options.permissions?.authorized(original!) === true), adapter, original.projectionId)
      if (!claimed) {
        if (signal.aborted || !authorized()) return
        if (!this.queryAuthorized(original, binding)) { after = original.operationId; continue }
        if (['permission', 'question'].includes(original.payload.kind) && !this.options.permissions?.authorized(original)) { authorityObservation = { state: 'unavailable', reason: 'source-unconfirmed' }; after = original.operationId; continue }
        // A concurrent original claim may expose another candidate. Re-enter qualification
        // on the existing lane, but never spin on the same unchanged pending operation.
        const next = this.store.next(binding, projectionId, after)
        if (next && next.operationId !== original.operationId) lane.dirty = true
        return authorityObservation ?? this.effectObservation(binding, projectionId)
      }
      if (!this.queryAuthorized(claimed, binding)) { this.store.settle(claimed.operationId, claimed.attempt!, { state: 'not-applied', reason: 'adapter-unavailable' }); after = claimed.operationId; continue }
      if (signal.aborted || !authorized()) { this.store.settle(claimed.operationId, claimed.attempt!, { state: 'not-applied', reason: 'adapter-unavailable' }); return }
      if (['permission', 'question'].includes(claimed.payload.kind) && !this.options.permissions?.authorized(claimed)) { authorityObservation = { state: 'unavailable', reason: 'source-unconfirmed' }; this.store.settle(claimed.operationId, claimed.attempt!, { state: 'not-applied', reason: 'adapter-unavailable' }); after = claimed.operationId; continue }
      const timeout = AbortSignal.timeout(30_000), dispatchSignal = AbortSignal.any([signal, timeout])
      let effect: Promise<PublicationReceipt>
      let rateLimit: Readonly<PublicationRateLimitAdvice> | undefined
      const context = { ...publicationEffectContext(claimed), reportRateLimit: (advice: Readonly<PublicationRateLimitAdvice>) => { rateLimit ??= { ...advice } } }
      try { effect = Promise.resolve(adapter.dispatch(claimed.prepared!, claimed.target, credential, dispatchSignal, claimed.mapping, context)) }
      catch { effect = Promise.reject(new Error('Unconfirmed original platform effect.')) }
      const settle = (receipt: PublicationReceipt) => { if (!this.closed) this.store.settle(claimed.operationId, claimed.attempt!, receipt, rateLimit) }
      // A late authoritative receipt can settle this same identity after timeout, never launch another effect.
      effect.then(receipt => {
        try { settle(receipt) } catch { try { settle({ state: 'unknown', reason: 'effect-unconfirmed' }) } catch { /* Retain an authoritative outcome or unconfirmed storage. */ } }
        if (receipt.state === 'confirmed' && (claimed.reference.source.kind === 'mote-chat-reply' || claimed.inputOnlyFeedback && claimed.queryFeedback?.stage === 'dispatched')) this.wakeNotices()
        this.wake(lane)
      }, () => {})
      try { await this.until(effect, dispatchSignal); if (signal.aborted) return }
      catch { try { settle({ state: 'unknown', reason: 'effect-unconfirmed' }) } catch { /* Retain already confirmed outcome or unconfirmed storage. */ } }
    }
    // Only real dispatchable work continues immediately. Old unknown reads wait for an original wake/recovery.
    if (this.store.next(binding, projectionId, after)) {
      if (projectionId === undefined) lane.querySkipAfter = after
      lane.dirty = true
    }
    return authorityObservation ?? this.effectObservation(binding, projectionId)
  }
  private until<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(new Error('External effect observation ended.'))
    return new Promise((resolve, reject) => {
      const stop = () => reject(new Error('External effect observation ended.'))
      signal.addEventListener('abort', stop, { once: true })
      work.then(value => { signal.removeEventListener('abort', stop); resolve(value) }, error => { signal.removeEventListener('abort', stop); reject(error) })
    })
  }
  observation(bindingId: string, revision: number): PublicationObservation {
    const lane = this.lanes.get(bindingId)
    const requested = this.options.bindings.readExact(bindingId, revision)
    if (requested && lane?.binding.revision === roomPublicationReference(requested).revision && lane.queryInput?.failed) return { state: 'unavailable', reason: 'source-unconfirmed' }
    if (requested && lane?.binding.revision === roomPublicationReference(requested).revision) return lane.observation.state === 'ready' || lane.observation.reason === 'effect-unconfirmed'
      ? this.effectObservation(lane.binding) ?? { ...lane.observation } : { ...lane.observation }
    if (this.closed) return { state: 'unknown', reason: 'not-started' }
    const authority = this.authority({ bindingId, revision })
    return authority === null ? { state: 'unavailable', reason: 'storage-unconfirmed' } : authority.authorized ? { state: 'unknown', reason: 'not-started' } : { state: 'disabled' }
  }
  private async reviewSource(binding: RoomBinding, action: NonNullable<import('@agentmux/core/connections').ConnectionDeliverySourceRecoverInput['review']>, context: RoomBindingCallContext) {
    const lane = action.action === 'inspect' ? undefined : this.ensureLane(binding), reference = { hostId: binding.executionHostId, agentSessionId: binding.agentSessionId }, signal = lane?.abort.signal ?? new AbortController().signal
    let review = this.store.nativeReview(binding, action.operationId)
    if (action.action === 'prepare' && !review) {
      const original = this.store.retainedCheckpoint(binding), native = original?.frontier.cuts.find(cut => cut.kind === 'native')
      if (!original || !native || native.kind !== 'native') throw new AgentMuxError('The original exact source cut is unavailable.', 'PUBLICATION_SOURCE_CONFLICT')
      const captured = parseConversationCheckpointPage(await this.options.conversation.checkpoint({ ...reference, nativePosition: 'beginning', nativeSnapshot: 'range', nativeSource: native.checkpoint.source }, signal), reference)
      const cuts = captured.checkpoint.frontier.cuts.filter(cut => cut.kind === 'native')
      if (captured.sourceHostId !== original.sourceHostId || cuts.length !== 1 || cuts[0]!.kind !== 'native' || conversationSourceKey({ kind: 'native', ...cuts[0]!.checkpoint.source }) !== conversationSourceKey({ kind: 'native', ...native.checkpoint.source })) throw new AgentMuxError('The exact immutable source range is unavailable; ordinary reading and input remain available.', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')
      const checkpoint: ConversationCheckpoint = { ...captured.checkpoint, frontier: { ...captured.checkpoint.frontier, scope: { sources: cuts.map(cut => ({ kind: 'native' as const, ...cut.checkpoint.source })) }, cuts } }
      const input = { ...reference, checkpoint, limit: 1, maxBytes: CONVERSATION_MAX_READ_BYTES }
      const reading: { view?: string | undefined } = {}
      try {
        const page = await this.retainPage(lane!, reading, this.options.conversation.changes(input, signal).then(page => parseConversationChangesPageForWindow(page, input)))
        if (!page.nativeRecoveryRange || page.coverage.some(source => source.current === 'unavailable' || source.gaps.length)) throw new AgentMuxError('The exact immutable original range could not be acquired.', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')
        await context.assertCurrent?.()
        this.store.beginNativeRecovery(binding, page.nativeRecoveryRange, original, () => this.authorized(binding), action.operationId)
      } finally { await this.releaseRead(binding, reading) }
      review = this.store.nativeReview(binding, action.operationId); this.wake(lane!)
    }
    if (!review) throw new AgentMuxError('The original source review operation is unknown. Retain its original identity.', 'PUBLICATION_SOURCE_CONFLICT')
    if (action.action === 'approve' || action.action === 'cancel') {
      await context.assertCurrent?.()
      review = this.store.decideNativeReview(binding, action, () => action.action === 'cancel' ? !!this.options.bindings.readExact(binding.bindingId, binding.revision) : this.authorized(binding)); this.wake(lane!)
    }
    if (action.action === 'inspect') {
      const checkpoint = action.after ?? review.from
      if (checkpoint.hostId !== review.from.hostId || checkpoint.agentSessionId !== review.from.agentSessionId || checkpoint.sourceHostId !== review.from.sourceHostId || checkpoint.frontier.cuts.length !== 1 || checkpoint.frontier.cuts[0]?.kind !== 'native' || conversationSourceKey(checkpoint.frontier.scope.sources[0]!) !== conversationSourceKey(review.from.frontier.scope.sources[0]!)) throw new AgentMuxError('The review continuation belongs to another original source.', 'PUBLICATION_SOURCE_CONFLICT')
      let cursor: string | undefined, pending: ConversationWindowAssembly | undefined
      const reading: { view?: string | undefined } = {}
      try { for (;;) {
        await context.assertCurrent?.()
        const input: ConversationChangesInput = { ...reference, checkpoint, through: review.through, limit: action.limit ?? 30, maxBytes: CONVERSATION_MAX_READ_BYTES, ...(cursor ? { cursor } : {}) }
        const page = parseConversationChangesPageForWindow(await this.options.conversation.changes(input, signal), input)
        reading.view = page.window.view ?? page.window.replay
        if (page.coverage.some(source => source.current === 'unavailable' || source.gaps.length)) throw new AgentMuxError('The original offered range is unavailable. Its proposal and receipts are retained.', 'PUBLICATION_SOURCE_CONFLICT')
        const consumed = consumeConversationWindowPage(page, pending)
        if (consumed.kind === 'pending') { pending = consumed.pending; cursor = page.nextCursor!; continue }
        const preview = sourceReviewItems(consumed.snapshot.units, binding, review.through)
        await context.assertCurrent?.()
        review = { ...review, items: this.store.reviewItems(binding, review, preview.items), next: page.more ? page.checkpoint : null }; break
      } } finally { await this.releaseRead(binding, reading) }
    }
    return { disposition: 'requested' as const, observation: this.observation(binding.bindingId, binding.revision), review }
  }
  async recoverSource(value: import('@agentmux/core/connections').ConnectionDeliverySourceRecoverInput, context: RoomBindingCallContext) {
    if (this.closed) throw new AgentMuxError('The original publication owner is closed.', 'PUBLICATION_OWNER_UNAVAILABLE')
    const input = parseConnectionDeliveryParams('connection.delivery.source.recover', value)
    parseRoomBindingAuthority(context.actor); await context.assertCurrent?.()
    if (this.closed) throw new AgentMuxError('The original publication owner closed during authorization.', 'PUBLICATION_OWNER_UNAVAILABLE')
    const requested = this.options.bindings.readExact(input.bindingId, input.bindingRevision)
    if (!requested || requested.connectionId !== input.connectionId) throw new AgentMuxError('Source recovery requires the exact original Binding and Connection.', 'PUBLICATION_SOURCE_CONFLICT')
    const binding = readRoomPublicationBinding(this.options.bindings, requested)
    if (!binding) throw new AgentMuxError('The original publication scope is unconfirmed. Its cut and effects are retained.', 'PUBLICATION_SOURCE_CONFLICT')
    if (input.review && (context.actor.kind === 'agent' || context.actor.kind !== binding.authorizedBy.kind || context.actor.id !== binding.authorizedBy.id))
      throw new AgentMuxError('A new sharing range requires the original authenticated user or device on this exact Binding.', 'CONTROL_PERMISSION_DENIED')
    if (input.review?.action === 'inspect' || input.review?.action === 'cancel') return await this.reviewSource(binding, input.review, context)
    const authority = this.authority(binding)
    if (authority === null) throw new AgentMuxError('The original publication authority could not be read. Existing work is retained.', 'PUBLICATION_STORAGE_UNCONFIRMED')
    if (!authority.authorized) return { disposition: 'disabled' as const, observation: { state: 'disabled' as const } }
    if (input.review) return await this.reviewSource(binding, input.review, context)
    const lane = this.ensureLane(binding), disposition = lane.work ? 'joined' as const : 'requested' as const
    // Explicit recovery observes the same original cut; it grants no jump or replay.
    if (!lane.work) this.wake(lane)
    return { disposition, observation: this.observation(binding.bindingId, binding.revision),
      ...(lane.sourceRead ? { sourceObservation: { ...lane.sourceRead.observation } } : {}) }
  }
  async inspect(value: ConnectionDeliveryOperationInput) {
    return inspectDelivery(this.store, value)
  }
  async list(value: ConnectionDeliveryListInput) {
    const { input, binding, page } = deliveryPage(this.store, this.options.bindings, value)
    const lane = this.lanes.get(binding.bindingId), sourceRead = lane?.binding.revision === binding.revision ? lane.sourceRead : undefined
    const effectObservation = this.effectObservation(binding)
    return { ...(sourceRead ? { sourceObservation: { ...sourceRead.observation } } : {}),
      ...(input.includeSourceReadEvidence ? { sourceReadEvidence: sourceRead ? structuredClone(sourceRead) : { observation: null, checkpoint: null } } : {}), ...(effectObservation ? { effectObservation } : {}), ...page, observation: this.observation(binding.bindingId, binding.revision) }
  }
  async retry(value: ConnectionDeliveryRetryInput, context: RoomBindingCallContext) {
    if (this.closed) throw new AgentMuxError('The original publication owner is closed. Inspect the retained operation through its current Host.', 'PUBLICATION_OWNER_UNAVAILABLE')
    const input = parseConnectionDeliveryParams('connection.delivery.retry', value)
    parseRoomBindingAuthority(context.actor); await context.assertCurrent?.()
    if (this.closed) throw new AgentMuxError('The original publication owner closed during authorization. Its original outcome is retained.', 'PUBLICATION_OWNER_UNAVAILABLE')
    const original = this.store.inspect(input.operationId)
    if (!original) throw new AgentMuxError('The original publication operation is unknown.', 'UNKNOWN_PUBLICATION_OPERATION')
    const result = this.store.retry(input, () => !this.closed && (original.inputOnlyFeedback || original.payload.kind === 'binding-lifecycle' || original.reference.source.kind === 'mote-chat-reply' ? this.noticeAuthorized(original) : this.options.bindings.publicationAuthority(original.bindingId, original.bindingRevision).authorized))
    if (result.accepted) this.refresh()
    return { delivery: this.store.delivery(result.operation), continuation: result.continuation }
  }
  close(): void {
    if (this.closed) return
    this.closed = true; clearInterval(this.timer)
    this.store.releaseReplyWaiters()
    this.speakerLifetime.abort(); this.portraitReads.clear()
    for (const lane of this.lanes.values()) this.stopLane(lane)
    this.lanes.clear()
    for (const { lanes } of this.noticeQueues) {
      for (const lane of lanes.values()) lane.abort.abort()
      lanes.clear()
    }
  }
}
