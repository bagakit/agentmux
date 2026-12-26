import { conversationGroupReader, type OpenConversationGroup } from './read-conversation-group.js'
import { firstContentCursor, readConversationFrame, sourceOpeningCursor } from './read-conversation-frame.js'
import { conversationDirectionCursor } from './use-conversation-read-ahead.js'
import { createConversationViewCustody, type ConversationWindowOwner } from './conversation-view-custody.js'
import { prepareConversationLatest, reopenedEpochCursor, reopensCapturedStream, sameConversationReadingScope, sameLocatedRecordSource } from './conversation-latest-preparation.js'
import { readConversationProcessDetail, type ConversationProcessDetailReader } from './read-conversation-process-detail.js'
import { conversationOriginalAt, projectConversationWindowReading } from './conversation-records.js'
import type { ConversationReadingPosition } from './conversation-reading-anchor.js'
import { mintObjectId } from '@agentmux/core/object-id'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { conversationOpeningRefinesScope, conversationFrontierHasSource, conversationSourceKey, conversationRecordId, requestRelativeConversationView, CONVERSATION_MAX_READ_BYTES, CONVERSATION_NATIVE_OBSERVATION_RESUMED, CONVERSATION_SOURCE_OPENING_READY, CONVERSATION_BACKGROUND_DEFERRED,
  type ConversationWindowSnapshot, type ConversationTimelineReadInput, type ConversationChangesInput,
  type ConversationObservationHandle, type ConversationReadOptions, type ConversationRef } from '@agentmux/core/conversation'
import type { AgentMuxClient } from '@agentmux/core'
import type { ReadingDiagnosticReason } from '@agentmux/core/reading-diagnostic'
import { createReadingDiagnosticRecorder } from '@agentmux/core/reading-diagnostic-recorder'
import { conversationDiagnosticFrame, conversationDiagnosticSource, type ConversationDiagnosticEvent, type ConversationViewDiagnostics } from './conversation-reading-diagnostics.js'

export type ConversationViewClient = Pick<AgentMuxClient, 'readAgentConversation' | 'readConversationChanges' | 'observeConversation'> & ConversationWindowOwner
export type { OpenConversationGroup } from './read-conversation-group.js'
export type ConversationViewOperation = 'latest' | 'older' | 'newer' | 'changes' | 'resume' | 'reopen'
export type { ConversationProcessDetailReader } from './read-conversation-process-detail.js'
export type BoundedConversationReading = {
  snapshot: ConversationWindowSnapshot | null
  pending: { snapshot: ConversationWindowSnapshot; accept(): void } | null
  loading: boolean
  issue: string | null
  hasMore: boolean
  read(): Promise<void>
  readProcessDetail: ConversationProcessDetailReader
}
type Operation = ConversationViewOperation
export type ConversationSourceRead = { reference: ConversationRef; nativeSource: NonNullable<ConversationTimelineReadInput['nativeSource']> }
/** Hosts may render an operation's progress in its control without republishing the whole view. */
export type ConversationReadProgress = (sourceRead: ConversationSourceRead | null) => (() => void) | undefined
type LiveSource = NonNullable<ConversationChangesInput['source']>
type Selection = Pick<ConversationTimelineReadInput, 'nativeSource' | 'record' | 'anchor' | 'limit' | 'preserveCurrent'> & { latestOfAcceptedSource?: true; liveSource?: LiveSource }
type ReadIntent = { kind: Operation; selection?: Selection | undefined; recoverObservation?: boolean; directional?: boolean | undefined }
type BackfillOptions = { background?: boolean; onDeferred?(): void }
type ViewReadOptions = ConversationReadOptions & BackfillOptions & { explicit?: boolean; directional?: boolean; yieldLiveSource?: true; reactivating?: true; progress?: ConversationReadProgress; sourceSupplement?: {
  capturedKey: string; discovery?: { source: CurrentSourceObservation; recoverNativeCut: boolean; transfer(): void }
} }
type ObservedConversation = { view: ConversationWindowSnapshot['window']['view']; frame: ReturnType<typeof conversationDiagnosticFrame> }
type PendingFrame = { snapshot: ConversationWindowSnapshot; historical: boolean; operation: Operation; selection: Selection;
  admission?: { accept(): void; cancel(): void } }
type PreparedObservation = { install(): void; dispose(): void }
type CurrentSourceObservation = { ready: Promise<ConversationObservationHandle | undefined>; intent: number; detachFromRead(): void; dispose(): void }
type ReadAttempt = { id: string; operation: Operation; background: boolean; explicit: boolean; superseded: boolean; error: Error | null; liveSource?: LiveSource; wholeRead?: 'ordinary' | 'refresh';
  localProgress?: { operation: Operation; sourceRead: ConversationSourceRead | null; loading: true } }
type ObservationFailure = { error: Error; reobserved?: true }
type RetainedFrame = { client: ConversationViewClient; key: string; snapshot: ConversationWindowSnapshot; historical: boolean; pending: PendingFrame | null; failures?: Map<string, ObservationFailure>; releaseView(): void }
type ViewState = { snapshot: ConversationWindowSnapshot | null; loading: boolean; settledReads: number; operation: Operation | null; sourceRead: ConversationSourceRead | null; error: Error | null; errorOperation: { kind: Operation; retry?: ReadIntent | null } | null; sourceError: Error | null; observationError: Error | null; held: boolean; historical: boolean; newerAvailable: boolean }
const empty = (): ViewState => ({ snapshot: null, loading: false, settledReads: 0, operation: null, sourceRead: null, error: null, errorOperation: null, sourceError: null, observationError: null, held: false, historical: false, newerAvailable: false })
const errorOf = (error: unknown) => error instanceof Error ? error : new Error(String(error))
const missingOriginal = () => Object.assign(new Error('This reader could not confirm the requested original record. The displayed window is retained.'), { code: 'CONTROL_PROTOCOL_ERROR' })

function pageCursor(snapshot: ConversationWindowSnapshot | null, direction: 'older' | 'newer', directional?: boolean) {
  return directional ? conversationDirectionCursor(snapshot, direction) : snapshot?.window.navigation[direction]
}

/** Cancellation settles the owned opening even when transport returns its handle later. */
function awaitObservation(observed: Promise<ConversationObservationHandle>, signal: AbortSignal): Promise<ConversationObservationHandle> {
  return new Promise((resolve, reject) => {
    const cancelled = () => reject(signal.reason)
    signal.addEventListener('abort', cancelled, { once: true })
    if (signal.aborted) cancelled()
    observed.then(value => {
      signal.removeEventListener('abort', cancelled)
      if (signal.aborted) value.dispose()
      else resolve(value)
    }, error => {
      signal.removeEventListener('abort', cancelled)
      reject(error)
    })
  })
}
function diagnosticErrorReason(error: unknown): ReadingDiagnosticReason {
  try {
    const code = (error as { code?: unknown } | null)?.code
    if (code === 'CONTROL_PROTOCOL_ERROR') return 'protocol'
    if (code === 'CONTROL_TIMEOUT') return 'deadline'
    if (code === 'CONTROL_UNAVAILABLE' || code === 'AGENT_CONVERSATION_SOURCE_READ_UNAVAILABLE') return 'source-unavailable'
    if (code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED') return 'source-changed'
    if (code === 'AGENT_CONVERSATION_WINDOW_FULL') return 'budget'
  } catch { /* A diagnostic explanation cannot replace the original error. */ }
  return 'unknown'
}
export function conversationAwaitingFirstContent(snapshot: ConversationWindowSnapshot | null | undefined): boolean {
  return Boolean(firstContentCursor(snapshot))
}

function sourceReadError(snapshot: ConversationWindowSnapshot): Error | null {
  const failures = snapshot.coverage.filter(source => source.current === 'unavailable')
  if (!failures.length) return null
  const message = failures.map(source => `${source.source.kind === 'captured' ? 'Captured' : 'Native'} conversation could not be read: ${source.gaps.map(gap => gap.message).join(' ')}`).join(' ')
  return Object.assign(new Error(`${message} Existing messages remain available.`), { code: 'AGENT_CONVERSATION_SOURCE_READ_UNAVAILABLE' })
}

// Changes carry forward an unavailable opening, but can only retry a source
// whose original checkpoint is part of the accepted frontier.
function failedOpening(snapshot: ConversationWindowSnapshot): boolean {
  const failed = snapshot.coverage.filter(({ source, current }) => current === 'unavailable' && source.kind !== 'native-unavailable')
  return failed.length > 0 && failed.every(({ source }) => !conversationFrontierHasSource(snapshot.window.checkpoint.frontier, source))
}

function sourceIdentityFailed(error: Error | undefined): boolean {
  const code = (error as { code?: string } | undefined)?.code
  return code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' || code === 'AGENT_SESSION_HISTORY_REWRITTEN'
}

function continuesOriginalScope(prior: ConversationWindowSnapshot, next: ConversationWindowSnapshot, allowOpening: boolean): boolean {
  if (prior.hostId !== next.hostId || prior.sourceHostId !== next.sourceHostId || prior.agentSessionId !== next.agentSessionId) return false
  return sameConversationReadingScope(prior, next) || allowOpening && prior.scope.sources.length === next.scope.sources.length &&
    next.window.revision > prior.window.revision && conversationOpeningRefinesScope(prior.window.checkpoint.frontier, next.window.checkpoint.frontier)
}

function observedNativeSource(opening: ConversationObservationHandle | undefined, ref: ConversationRef & { sourceHostId: string }) {
  if (!opening || opening.closed.aborted || opening.hostId !== ref.hostId || opening.sourceHostId !== ref.sourceHostId || opening.agentSessionId !== ref.agentSessionId) return
  const source = opening.scope.sources.find(value => value.kind === 'native')
  if (!source || source.kind !== 'native') return
  const coverage = opening.coverage.find(value => conversationSourceKey(value.source) === conversationSourceKey(source))
  if (coverage && coverage.current !== 'unavailable' && coverage.current !== 'unsupported') return source
}

function wouldLoseReadRecords(prior: ConversationWindowSnapshot, next: ConversationWindowSnapshot): boolean {
  return next.coverage.some(({ source, current }) => {
    if (current !== 'unavailable') return false
    // An unresolved locator still describes the same kind of history. Protect
    // real records previously read from that history, not the empty slot.
    const kind = source.kind === 'native-unavailable' ? 'native' : source.kind
    if (!prior.scope.sources.some(original => original.kind === kind)) return false
    return Boolean(prior.outline?.some(row => row.kind === 'group' && row.group.sources.some(source => source === kind)))
      || prior.units.some(unit => unit.records.some(record => record.reference?.source.kind === kind))
  })
}

/** Presentation lifetime for the original public Reader. The client retains only
 * complete accepted frames and transport assembly; Core owns source pages/joins. */
export function useConversationView(client: ConversationViewClient | null, reference: ConversationRef | undefined, active: boolean,
  options: { identity?: string; initialRecord?: ConversationTimelineReadInput['record']; processDetails?: 'outline'; limit?: number; inputProjection?: ConversationTimelineReadInput['inputProjection']; retainLatest?: true; diagnostics?: ConversationViewDiagnostics; heldReason?(): ReadingDiagnosticReason;
    readingPosition?(): ConversationReadingPosition
    beforeCommit?(snapshot: ConversationWindowSnapshot, operation: Operation, displayed: ConversationWindowSnapshot | null, replayingHeldIntent: boolean): boolean } = {}) {
  const key = reference ? JSON.stringify([reference.hostId, reference.agentSessionId, options.identity]) : ''
  const initialRecord = options.initialRecord
  const processDetails = options.processDetails ?? 'deferred'
  const inputProjection = options.inputProjection
  const retainLatest = options.retainLatest
  const [state, setState] = useState<ViewState>(empty)
  const custody = useMemo(createConversationViewCustody, [])
  const frameSources = useRef(new WeakMap<ConversationWindowSnapshot, { client: ConversationViewClient; reference: ConversationRef; key: string }>())
  const belongsHere = (frame: ConversationWindowSnapshot | null) => frame && frameSources.current.get(frame)?.key === key
  const snapshot = belongsHere(state.snapshot) ? state.snapshot : null
  const holdFrame = useCallback((frame: ConversationWindowSnapshot) => {
    // Complete frames are registered at assembly, before they can reach presentation.
    const source = frameSources.current.get(frame)!
    return custody(source.client, source.reference, frame.window)
  }, [custody])
  useLayoutEffect(() => snapshot ? holdFrame(snapshot) : undefined, [snapshot, holdFrame])
  const committed = useRef({ state, client, key, snapshot, active })
  useLayoutEffect(() => { committed.current = { state, client, key, snapshot, active } }, [state, client, key, snapshot, active])
  const owner = useRef<{ key: string; controller: AbortController; snapshot: ConversationWindowSnapshot | null;
    request: AbortController | null; handle: ConversationObservationHandle | null; observed: ObservedConversation | null; inFlight: Promise<void> | null; timer: ReturnType<typeof setTimeout> | null;
    retryTimer: ReturnType<typeof setTimeout> | null; retryDelay: number; historical: boolean; readonly dirty: boolean; readQueuedChanges(): void; held: boolean;
    binding: ConversationWindowSnapshot | null; failures: Map<string, ObservationFailure>; pending: PendingFrame | null; invalidations: number; unavailable: number;
    note(event: ConversationDiagnosticEvent): void; flush(trigger: 'progress' | 'held' | 'failure' | 'recovered' | 'release'): void;
    retireFirstViewWatch(replacementViewId: string): void;
    intent: number; attempt: ReadAttempt | null; diagnosticWatchId: string | null } | null>(null)
  const retained = useRef<RetainedFrame | null>(null)
  const replaceRetained = useCallback((next: Omit<RetainedFrame, 'releaseView'> | null) => {
    const previous = retained.current
    retained.current = next ? { ...next, releaseView: holdFrame(next.snapshot) } : null
    previous?.releaseView()
  }, [holdFrame])
  const beforeCommit = useRef(options.beforeCommit); beforeCommit.current = options.beforeCommit
  const heldReason = useRef(options.heldReason); heldReason.current = options.heldReason
  const diagnostics = useRef(options.diagnostics); diagnostics.current = options.diagnostics
  const operation = useRef<(kind: Operation, selection?: Selection, recoverObservation?: boolean, readOptions?: ViewReadOptions) => Promise<void>>(async () => {})
  const sourceRetry = useRef<ReadIntent & { client: ConversationViewClient | null; key: string }>({ client, key, kind: 'latest', selection: {} })
  const nextActiveRead = useRef<(ReadIntent & { client: ConversationViewClient; key: string }) | null>(null)
  const readExplicitly = useCallback((intent: ReadIntent, afterActivation?: boolean) => {
    if (afterActivation && client && !committed.current.active) {
      nextActiveRead.current = { client, key, ...intent }
      return Promise.resolve()
    }
    return operation.current(intent.kind, intent.selection, intent.recoverObservation,
      { explicit: afterActivation === true, directional: intent.directional === true })
  }, [client, key])

  useEffect(() => {
    if (!active || !reference || !client) return
    const ref = { hostId: reference.hostId, agentSessionId: reference.agentSessionId }
    const reporting = diagnostics.current
    let recorder: ReturnType<typeof createReadingDiagnosticRecorder> | null = null
    try {
      if (reporting) recorder = createReadingDiagnosticRecorder({ ...ref, runId: reporting.runId ?? null, sourceHostId: null,
        owner: 'renderer', ownerInstanceId: reporting.ownerInstanceId, producerBuildId: reporting.producerBuildId,
        consumerId: mintObjectId(), consumerKind: reporting.consumerKind }, { publish: record => reporting.publish(record) })
    } catch { /* Diagnostic setup cannot prevent the original reader from starting. */ }
    const note = (event: ConversationDiagnosticEvent) => recorder?.record(event)
    const flush = (trigger: 'progress' | 'held' | 'failure' | 'recovered' | 'release') => recorder?.flush(trigger)
    let attempts = 0, watches = 0, sampledInvalidations = 0
    let sourceNotice: Error | null = null
    let firstViewWatch: { viewId: string; controller: AbortController; sampledBeforeInstall?: true } | null = null
    const retireFirstViewWatch = (replacementViewId: string) => {
      if (firstViewWatch && firstViewWatch.viewId !== replacementViewId) firstViewWatch.controller.abort()
    }
    const parked = retained.current?.key === key && retained.current.client === client ? retained.current : null
    const sameReader = sourceRetry.current.client === client && sourceRetry.current.key === key
    if (!sameReader) sourceRetry.current = { client, key, kind: 'latest', selection: {} }
    const pendingLiveSources = new Map<string, LiveSource>()
    let pendingCatchUp = false
    let jointRefreshWindow: string | undefined
    const current = { key, controller: new AbortController(), snapshot: parked?.snapshot ?? null as ConversationWindowSnapshot | null,
      request: null as AbortController | null, handle: null as ConversationObservationHandle | null, observed: null as ObservedConversation | null, inFlight: null as Promise<void> | null,
      timer: null as ReturnType<typeof setTimeout> | null, retryTimer: null as ReturnType<typeof setTimeout> | null, retryDelay: 100,
      get dirty() { return pendingCatchUp || pendingLiveSources.size > 0 }, readQueuedChanges,
      historical: parked?.historical ?? false, held: Boolean(parked?.pending), pending: parked?.pending ?? null,
      binding: null as ConversationWindowSnapshot | null, failures: parked?.failures ?? new Map<string, ObservationFailure>(), invalidations: 0, unavailable: 0,
      note, flush, retireFirstViewWatch, intent: 0, attempt: null as ReadAttempt | null, diagnosticWatchId: null as string | null }
    owner.current = current
    note({ phase: 'consumer-started' })
    setState(value => belongsHere(value.snapshot)
      ? { ...value, ...(!sameReader ? { error: null, errorOperation: null } : {}), loading: true, operation: parked ? 'resume' : 'latest', sourceRead: null } : { ...empty(), loading: true, operation: 'latest' })
    const signal = current.controller.signal
    const alive = () => owner.current === current && !signal.aborted
    // A parked frame can still be displayed after its Core window is gone.
    // Only an accepted historical read enables preparation and cursor reuse.
    let latest: ReturnType<typeof prepareConversationLatest> | undefined
    const createLatest = () => retainLatest ? prepareConversationLatest({ client, reference: ref,
      limit: options.limit ?? 100, processDetails, inputProjection,
      hold: window => custody(client, ref, window),
      failed: error => {
        note({ phase: 'read-failed', operation: 'latest', reason: diagnosticErrorReason(error) })
        flush('failure')
      }, settled: () => prepareLatestWhileReadingHistory()
    }) : undefined
    function prepareLatestWhileReadingHistory() {
      if (alive() && current.historical && !current.inFlight && !current.held && current.snapshot)
        latest?.read(current.snapshot, current.invalidations)
    }
    // A source delta cannot cover another source's read → watch gap.
    // Record demand when it arises, not when a timer happens to start.
    const queueChanges = (source?: LiveSource) => {
      if (source) pendingLiveSources.set(conversationSourceKey(source), source)
      else pendingCatchUp = true
    }
    const retirePriorDemand = () => {
      pendingLiveSources.clear()
      pendingCatchUp = false
      jointRefreshWindow = undefined
    }
    const reportObservationError = (observationError: Error | null) => setState(value => ({ ...value, observationError: observationError ?? sourceNotice }))
    let publishedDeferral: { reason: ReadingDiagnosticReason; operation: Operation; attemptId: string | null; watchId: string | null; windowId: string | undefined; revision: number | undefined } | null = null
    const deferred = (operation: Operation, reason: ReadingDiagnosticReason) => {
      const next = { reason, operation, attemptId: current.attempt?.id ?? null, watchId: current.diagnosticWatchId, windowId: current.snapshot?.window.id, revision: current.snapshot?.window.revision }
      note({ phase: 'read-deferred', operation, reason, ...(current.snapshot ? conversationDiagnosticFrame(current.snapshot) : {}) })
      // Publish a new obstruction before any later user action. Repeated source
      // notifications under this same obstruction stay in the bounded short ring.
      if (!publishedDeferral || next.reason !== publishedDeferral.reason || next.operation !== publishedDeferral.operation ||
        next.attemptId !== publishedDeferral.attemptId || next.watchId !== publishedDeferral.watchId ||
        next.windowId !== publishedDeferral.windowId || next.revision !== publishedDeferral.revision) {
        publishedDeferral = next; flush('progress')
      }
    }
    // The initial read/watch handoff needs a catch-up read even when no source
    // moved. Only an actual invalidation can preempt an in-flight older page.
    const canYieldBackfill = () => Boolean(current.inFlight && current.attempt?.background && current.invalidations > sampledInvalidations &&
      !current.historical && !current.held && !current.snapshot?.window.anchor &&
      current.snapshot?.scope.sources.some(source => source.kind === 'native'))
    const scopeHasCut = (source: LiveSource) => current.snapshot && conversationFrontierHasSource(current.snapshot.window.checkpoint.frontier, source)
    function readQueuedChanges(overlap?: ReadAttempt) {
      if (current.historical) { prepareLatestWhileReadingHistory(); return }
      // With both live cuts ready, Core can return the first advancing source.
      // Notification order says nothing about which physical read will finish.
      let liveSource: LiveSource | undefined
      let confirmation: LiveSource | undefined
      // A first page can arrive while the coalescing timer is pending.
      const takeover: ViewReadOptions | undefined = overlap?.wholeRead === 'ordinary' && current.attempt === overlap ? { yieldLiveSource: true } : undefined
      for (const [key, source] of pendingLiveSources) {
        if (!scopeHasCut(source)) pendingLiveSources.delete(key)
        else if (current.failures.get(key)?.reobserved) confirmation ??= source
        else if (liveSource) {
          jointRefreshWindow = current.snapshot?.window.id
          void read('changes', {}, false, takeover)
          return
        } else liveSource = source
      }
      liveSource ??= confirmation
      if (takeover) queueChanges()
      void read('changes', liveSource ? { liveSource } : {}, false, takeover)
    }
    const schedule = (source?: LiveSource, openingView?: string) => {
      if (!alive()) return
      const changed = source && scopeHasCut(source) ? source : undefined
      if (source) queueChanges(changed)
      let overlap: ReadAttempt | undefined
      const attempt = current.attempt
      if (current.inFlight && attempt?.operation === 'changes' && !attempt.explicit && !current.held && !current.historical) {
        if (changed && attempt.liveSource && conversationSourceKey(attempt.liveSource) !== conversationSourceKey(changed)) {
          queueChanges(attempt.liveSource)
          void read('changes', { liveSource: changed }, false, { yieldLiveSource: true })
          return
        }
        // Both a notification and an installed watch can need a fresh cut
        // while an old batch waits for its peer. Never preempt a joint refresh.
        if (attempt.wholeRead === 'ordinary' && (changed || jointRefreshWindow && jointRefreshWindow === current.snapshot?.window.id))
          overlap = attempt
      }
      if (canYieldBackfill()) { void read('changes'); return }
      const reason = current.inFlight && !overlap ? 'in-flight' : current.timer ? 'coalesced' : current.held ? 'held' : current.historical && !latest ? 'historical' : null
      if (reason) { deferred('changes', reason); return }
      // Joining the other first page is a single handoff, not a burst of writes.
      // Keep the next task boundary, without delaying it behind a live batch.
      const joinOpening = openingView && pendingCatchUp && !current.inFlight && !current.historical && !pendingLiveSources.size &&
        current.snapshot?.window.id === openingView && current.snapshot.window.itemCount && sourceOpeningCursor(current.snapshot)
      current.timer = setTimeout(() => {
        current.timer = null
        if (!current.held) readQueuedChanges(overlap)
      }, joinOpening ? 0 : 50)
    }
    const cancelReconnect = () => {
      if (current.retryTimer) { clearTimeout(current.retryTimer); current.retryTimer = null }
    }
    const reconnect = () => {
      if (!alive() || current.retryTimer) return
      // Retry only this live consumer's observation, through its accepted view.
      // Transport recovery reuses the accepted view. Only a precise expired
      // current view may rebuild the same original source below.
      current.retryTimer = setTimeout(() => { current.retryTimer = null; void read('resume') }, current.retryDelay)
      current.retryDelay = Math.min(current.retryDelay * 2, 5000)
    }
    const watchError = (failures: Map<string, ObservationFailure>) => {
      const errors = [...failures.values()].map(failure => failure.error)
      return errors.length > 1 ? new AggregateError(errors, errors.map(error => error.message).join(' ')) : errors[0] ?? null
    }
    const parkedWindow = parked && conversationDiagnosticFrame(parked.snapshot)
    const sameObservedWindow = (snapshot: ConversationWindowSnapshot) => {
      const observed = current.observed?.frame ?? parkedWindow
      return observed?.windowId === snapshot.window.id && observed.sourceHostId === snapshot.sourceHostId
    }
    const recordFailure = (failures: Map<string, ObservationFailure>, source: string, error: Error) => {
      const original = failures.get(source)?.error
      failures.set(source, { error: original && sourceIdentityFailed(original) && !sourceIdentityFailed(error) ? original : error })
    }
    const reportSourceNotice = (message: string) => {
      sourceNotice = Object.assign(new Error(message), { code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
      reportObservationError(watchError(current.failures))
    }
    const hasObservation = (snapshot: ConversationWindowSnapshot, recover: boolean) =>
      current.handle && !current.handle.closed.aborted && sameObservedWindow(snapshot) &&
      current.handle.scope.sources.every(source => snapshot.scope.sources.some(next => conversationSourceKey(source) === conversationSourceKey(next))) && !(recover && current.failures.size)
    const bind = async (snapshot: ConversationWindowSnapshot, isCurrent: () => boolean, recover: boolean, attemptId: string,
      requestSignal: AbortSignal, deferInstallation: boolean): Promise<PreparedObservation | undefined> => {
      if (hasObservation(snapshot, recover)) return
      const failures = new Map<string, ObservationFailure>()
      let handle: ConversationObservationHandle | null = null, opening = true, disposed = false
      const openingController = new AbortController()
      const abortOpening = () => openingController.abort(requestSignal.aborted ? requestSignal.reason : signal.reason)
      signal.addEventListener('abort', abortOpening, { once: true })
      requestSignal.addEventListener('abort', abortOpening, { once: true })
      const detachOpening = () => {
        signal.removeEventListener('abort', abortOpening)
        requestSignal.removeEventListener('abort', abortOpening)
      }
      const dispose = () => {
        if (disposed) return
        disposed = true; opening = false; detachOpening(); openingController.abort(); handle?.dispose()
      }
      const watchId = String(++watches)
      // A live observer needs original identity and diagnostics, not the old body.
      const frame = conversationDiagnosticFrame(snapshot), scope = snapshot.scope
      current.binding = snapshot
      note({ phase: 'watch-opening', watchId, attemptId, ...conversationDiagnosticFrame(snapshot) })
      flush('progress')
      try {
        const observed = client.observeConversation({ ...ref, view: snapshot.window.view! }, observation => {
          // A binding owns its notifications only while opening or installed.
          // Disposed generations cannot settle or poison a replacement.
          if (disposed || !alive() || !opening && (!handle || current.handle !== handle)) return
          if (observation.kind === 'unavailable') {
            note({ phase: 'watch-unavailable', watchId, sourceHostId: observation.sourceHostId,
              ...conversationDiagnosticSource(observation.source), reason: 'source-unavailable' })
            flush('failure')
            current.unavailable++
            recordFailure(failures, conversationSourceKey(observation.source), Object.assign(new Error(observation.message), { code: observation.code }))
            if (!opening) reportObservationError(watchError(failures))
          } else if (observation.code === CONVERSATION_SOURCE_OPENING_READY) {
            // The existing view owns this first page. Its next catch-up can join
            // it after the current read; only a live source change preempts backfill.
            if (!opening) { queueChanges(); schedule(undefined, frame.windowId) }
          } else {
            note({ phase: 'invalidation-received', watchId, ...frame, sourceHostId: observation.sourceHostId,
              ...conversationDiagnosticSource(observation.source) })
            current.invalidations++
            // A writer exit also wakes a closed native watcher. It can trigger
            // recovery, but cannot certify the resource or the original bytes.
            const failure = failures.get(conversationSourceKey(observation.source))
            if (observation.code === CONVERSATION_NATIVE_OBSERVATION_RESUMED && failure && !sourceIdentityFailed(failure.error)) {
              failures.delete(conversationSourceKey(observation.source))
              if (!opening) reportObservationError(watchError(failures))
            }
            if (!opening) {
              if (failure && !failure.reobserved && sourceIdentityFailed(failure.error) && current.snapshot && sameObservedWindow(current.snapshot))
                void openFirstViewWatch(current.snapshot, attemptId, undefined, true)
              setState(value => ({ ...value, newerAvailable: current.historical || current.held || value.newerAvailable }))
              schedule(observation.source)
            } else if (!deferInstallation && isCurrent() && frame.windowId === current.snapshot?.window.id &&
                observation.hostId === ref.hostId && observation.agentSessionId === ref.agentSessionId &&
                observation.sourceHostId === frame.sourceHostId && scopeHasCut(observation.source)) {
              // The displayed view owns this source even before watch ACK. A
              // continuation may already be waiting on the other source.
              schedule(observation.source)
            }
          }
        }, { signal: openingController.signal })
        // Cancellation ends this read even when transport completion is late.
        // The original opening still owns and disposes its eventual handle.
        handle = await awaitObservation(observed, openingController.signal)
      } catch (error) {
        dispose()
        note({ phase: 'watch-closed', watchId, attemptId, reason: diagnosticErrorReason(error), ...conversationDiagnosticFrame(snapshot) })
        throw error
      } finally { if (current.binding === snapshot) current.binding = null }
      if (!isCurrent()) {
        note({ phase: 'watch-closed', watchId, attemptId, reason: 'cancelled', ...conversationDiagnosticFrame(snapshot) })
        dispose(); return
      }
      if (handle.sourceHostId !== snapshot.sourceHostId || handle.scope.sources.length !== snapshot.scope.sources.length ||
        handle.scope.sources.some(source => !scope.sources.some(original => conversationSourceKey(source) === conversationSourceKey(original)))) {
        note({ phase: 'watch-closed', watchId, attemptId, reason: 'protocol', ...conversationDiagnosticFrame(snapshot) })
        dispose(); throw Object.assign(new Error('The observation returned another original source scope. The accepted frame is retained.'), { code: 'CONTROL_PROTOCOL_ERROR' })
      }
      if (handle.closed.aborted) {
        note({ phase: 'watch-closed', watchId, attemptId, reason: 'source-unavailable', ...conversationDiagnosticFrame(snapshot) })
        const error = errorOf(handle.closed.reason ?? 'The original conversation observation ended while opening.')
        dispose(); throw error
      }
      // Startup notifications qualify the observer; checkpoint/read coverage is
      // a separate fact and cannot revoke an observer that opened successfully.
      if (failures.size && current.handle && !current.handle.closed.aborted && sameObservedWindow(snapshot)) {
        note({ phase: 'watch-closed', watchId, attemptId, reason: 'source-unavailable', ...conversationDiagnosticFrame(snapshot) })
        dispose()
        for (const [source, failure] of failures) recordFailure(current.failures, source, failure.error)
        reportObservationError(watchError(current.failures))
        return
      }
      const installed = handle
      const prepared: PreparedObservation = { dispose, install: () => {
        opening = false; detachOpening()
        if (installed.closed.aborted) {
          const error = errorOf(installed.closed.reason ?? 'The original conversation observation ended before presentation.')
          dispose()
          note({ phase: 'watch-closed', watchId, reason: 'source-unavailable', ...frame }); flush('failure')
          reportObservationError(error)
          reconnect()
          return
        }
        const oldHandle = current.handle, oldObserved = current.observed, oldWatchId = current.diagnosticWatchId
        retireFirstViewWatch(snapshot.window.id)
        // Opening a new subscription repairs that resource. Its original source
        // may still have changed, even when only a sibling's epoch was refined.
        if (sameObservedWindow(snapshot)) for (const source of installed.scope.sources) {
          const key = conversationSourceKey(source), original = current.failures.get(key)?.error
          if (original && sourceIdentityFailed(original)) {
            if (failures.has(key)) recordFailure(failures, key, original)
            else {
              failures.set(key, { error: original, reobserved: true })
              // The aggregate catch-up may reuse prior coverage. Confirm this
              // source separately, retaining the normal read-to-watch catch-up.
              if (conversationFrontierHasSource(snapshot.window.checkpoint.frontier, source)) queueChanges(source)
            }
          }
        }
        current.handle = installed; current.observed = { view: snapshot.window.view, frame }; current.failures = failures
        current.diagnosticWatchId = watchId
        note({ phase: 'watch-opened', watchId, attemptId, ...conversationDiagnosticFrame(snapshot) })
        reportObservationError(watchError(failures))
        current.retryDelay = 100
        cancelReconnect()
        if (oldHandle && oldWatchId) note({ phase: 'watch-closed', watchId: oldWatchId, reason: 'navigation', ...oldObserved?.frame })
        oldHandle?.dispose()
        installed.closed.addEventListener('abort', () => {
          if (alive() && current.handle === installed) {
            note({ phase: 'watch-closed', watchId, reason: 'source-unavailable', ...frame })
            flush('failure')
            reportObservationError(errorOf(installed.closed.reason ?? 'Conversation observation ended. The original window remains available.'))
            reconnect()
          }
        }, { once: true })
        // A refresh issued before physical subscription can miss a write
        // even when its reply arrives after installation. Only this binding
        // owns that gap; later pages are ordinary continuations.
        if (firstViewWatch?.controller.signal === requestSignal && firstViewWatch.sampledBeforeInstall)
          jointRefreshWindow = snapshot.window.id
        queueChanges()
      } }
      if (deferInstallation) return prepared
      prepared.install()
    }
    const qualifyFirstSource = async (seed: Pick<ConversationWindowSnapshot, 'hostId' | 'sourceHostId' | 'agentSessionId' | 'scope'> & { view: string; frontier: ConversationWindowSnapshot['window']['checkpoint']['frontier'] },
      source: CurrentSourceObservation, watch: Promise<unknown>) => {
      let transferred = false
      try {
        const discovered = await source.ready
        const accepted = current.snapshot
        const next = observedNativeSource(discovered, seed)
        if (!next || !discovered || !alive() || !accepted || accepted.sourceHostId !== seed.sourceHostId ||
          accepted.scope.sources.length !== seed.scope.sources.length || !accepted.scope.sources.every(value =>
            seed.scope.sources.some(original => conversationSourceKey(value) === conversationSourceKey(original))) &&
            !(accepted.window.id === seed.view && conversationOpeningRefinesScope(seed.frontier, accepted.window.checkpoint.frontier))) return
        const original = seed.scope.sources.find(value => value.kind === 'native')
        const sameNative = Boolean(original && conversationSourceKey(original) === conversationSourceKey(next))
        if (sameNative && (accepted.window.checkpoint.frontier.cuts.some(cut => cut.kind === 'native') ||
            accepted.coverage.some(entry => entry.source.kind === 'native' && entry.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')))) return
        const captured = accepted.scope.sources.find(value => value.kind === 'captured')
        const capturedKey = captured ? conversationSourceKey(captured) : null
        if ((!original || sameNative) && capturedKey && source.intent === current.intent && !current.historical && !current.held &&
          discovered.scope.sources.some(value => conversationSourceKey(value) === capturedKey)) {
          // Source identity can be known before the original page supplies its cut.
          // Use the same admission in both cases; the observer supplies no records.
          await read('latest', { nativeSource: { providerId: next.providerId, nativeSessionId: next.nativeSessionId } }, false,
            { sourceSupplement: { capturedKey, discovery: { source, recoverNativeCut: sameNative, transfer() { transferred = true } } } })
          return
        }
        if (!sameNative) reportSourceNotice('The current native conversation differs from this window. Read Current to switch sources; the original records are retained.')
      } finally {
        await watch
        if (!transferred) source.dispose()
      }
    }
    const openFirstViewWatch = (snapshot: ConversationWindowSnapshot, attemptId: string, source: CurrentSourceObservation | undefined, recover = false) => {
      if (!source && (firstViewWatch?.viewId === snapshot.window.id || hasObservation(snapshot, recover))) return
      const { hostId, sourceHostId, agentSessionId, scope } = snapshot
      const frame = conversationDiagnosticFrame(snapshot)
      const opening = { viewId: snapshot.window.id, controller: new AbortController() }
      firstViewWatch = opening
      const isCurrentView = () => alive() && firstViewWatch === opening && !opening.controller.signal.aborted
      const watch = bind(snapshot, isCurrentView, recover, attemptId, opening.controller.signal, false).catch(error => {
        if (isCurrentView()) {
          note({ phase: 'watch-unavailable', reason: diagnosticErrorReason(error), ...frame }); flush('failure')
          reportObservationError(errorOf(error)); reconnect()
        }
      }).finally(() => {
        const settle = isCurrentView()
        if (firstViewWatch === opening) firstViewWatch = null
        if (settle && current.dirty) {
          // A write between the empty cut and watch installation has no
          // notification. Sample that cut without waiting for the other page.
          const emptyOpening = current.attempt?.wholeRead === 'ordinary' && current.snapshot === snapshot &&
            firstContentCursor(snapshot) && hasObservation(snapshot, false)
          schedule(emptyOpening ? scope.sources.find(scopeHasCut) : undefined, snapshot.window.id)
        }
      })
      return source ? qualifyFirstSource({ hostId, sourceHostId, agentSessionId, scope, view: snapshot.window.id, frontier: snapshot.window.checkpoint.frontier }, source, watch) : watch
    }
    // A protected native original may be missing from a nonempty captured
    // page. Continue its opening even while presentation is held.
    const unpresentedOpening = (frame: ConversationWindowSnapshot | null) => {
      const displayed = committed.current.snapshot
      if (current.held && frame && displayed && !current.historical && sameConversationReadingScope(displayed, frame, true))
        return sourceOpeningCursor(frame)
      return firstContentCursor(frame)
    }
    const read = (kind: Operation, selection: Selection = {}, recoverObservation = false, readOptions: ViewReadOptions = {}): Promise<void> => {
      if (!alive() || readOptions.signal?.aborted) return Promise.resolve()
      if (current.inFlight && (kind === 'changes' || kind === 'resume') && !readOptions.yieldLiveSource) {
        // The cancelled page may already have advanced its Core view. A fresh
        // window of the accepted native source avoids reusing that stale cut.
        if (kind === 'changes' && canYieldBackfill()) return read('reopen', {}, false, { background: true })
        deferred(kind, 'in-flight'); return current.inFlight
      }
      // Cancelling a held navigation restores the displayed window and its cursors.
      const continuation = kind === 'changes' || kind === 'resume' ? current.pending?.admission && current.pending : null
      if (!continuation) current.pending?.admission?.cancel()
      const direction = kind === 'older' || kind === 'newer' ? kind : undefined
      const adjacent = direction && pageCursor(current.snapshot, direction, readOptions.directional)
      if ((kind !== 'latest' && !selection.record && !current.snapshot) || (direction && !adjacent)) return Promise.resolve()
      if (kind !== 'changes' && kind !== 'resume' && !readOptions.background && !readOptions.sourceSupplement?.discovery) current.intent++
      // An explicit navigation replaces only the related read, never its Run or
      // accepted frame. A late superseded reply cannot bind or commit a window.
      if (current.attempt && current.inFlight && !current.attempt.superseded) {
        // A candidate can fail to replace the displayed window. Its interrupted
        // catch-up still belongs to that window until a replacement takes over.
        if (kind === 'latest' && current.attempt.operation === 'changes') queueChanges(current.attempt.liveSource)
        current.attempt.superseded = true
        note({ phase: 'read-superseded', attemptId: current.attempt.id, operation: current.attempt.operation, reason: 'navigation' })
      }
      if (!continuation) current.request?.abort()
      if (current.timer) { clearTimeout(current.timer); current.timer = null }
      const requestController = new AbortController(), requestSignal = requestController.signal
      current.request = requestController
      const attempt: ReadAttempt = { id: String(++attempts), operation: kind, background: kind === 'older' && readOptions.background === true, explicit: readOptions.explicit === true, superseded: false, error: null,
        ...(selection.liveSource ? { liveSource: selection.liveSource } : {}) }
      current.attempt = attempt
      publishedDeferral = null
      const abortRead = () => requestController.abort(signal.reason)
      const cancelRequested = () => requestController.abort(readOptions.signal?.reason)
      signal.addEventListener('abort', abortRead, { once: true })
      readOptions.signal?.addEventListener('abort', cancelRequested, { once: true })
      const detachCancellation = () => {
        signal.removeEventListener('abort', abortRead)
        readOptions.signal?.removeEventListener('abort', cancelRequested)
      }
      const isCurrent = () => alive() && current.request === requestController && !requestSignal.aborted
      const prior = current.snapshot
      const priorHistorical = current.historical, priorPending = current.pending, priorRetained = retained.current
      const { latestOfAcceptedSource, liveSource, ...wireSelection } = selection
      const preparedLatest = kind === 'latest' && latestOfAcceptedSource && prior ? latest?.get(prior) : undefined
      const openingCursor = kind === 'changes' && !liveSource ? unpresentedOpening(prior) : undefined
      const retainedLatest = latestOfAcceptedSource && latest ? prior?.window.navigation.latest : undefined
      const locatedFrame = kind === 'reopen' && selection.record ? committed.current.snapshot : null
      const originalFrame = latestOfAcceptedSource ? committed.current.snapshot : kind === 'reopen' && !selection.record ? prior : null
      const originalNative = (originalFrame ?? prior)?.scope.sources.find(source => source.kind === 'native')
      // This consumer assembles a complete bounded frame before committing it.
      // Use the existing wire budget instead of fragmenting it into CLI-sized pages.
      const limit = options.limit ?? 100
      // A continuation keeps the accepted representation. Record and anchor reads
      // omit processDetails, which is itself part of their cursor contract.
      const opening = kind === 'reopen' || kind === 'latest' && !retainedLatest
      const details = opening ? (selection.record || selection.anchor ? undefined : processDetails) : prior?.processDetails
      const representation = details ? { processDetails: details } : {}
      const request: ConversationTimelineReadInput = { ...ref, ...representation, limit, maxBytes: CONVERSATION_MAX_READ_BYTES,
        ...((kind === 'latest' || kind === 'reopen') && inputProjection && !selection.record && !selection.anchor ? { inputProjection } : {}),
        ...((kind === 'latest' || kind === 'reopen') && retainLatest && !retainedLatest && !selection.record && !selection.anchor ? { retainLatest } : {}),
        ...wireSelection, ...(retainedLatest ? { cursor: retainedLatest } : !selection.record && (kind === 'reopen' || latestOfAcceptedSource) && originalNative?.kind === 'native'
          ? { nativeSource: { providerId: originalNative.providerId, nativeSessionId: originalNative.nativeSessionId } } : {}),
        ...(openingCursor ? { cursor: openingCursor } : {}),
        ...(kind === 'resume' && prior?.window.view ? { view: prior.window.view } : {}),
        ...(adjacent ? { cursor: requestRelativeConversationView(adjacent) } : {}) }
      const change: ConversationChangesInput | null = kind === 'changes' && prior && !openingCursor ? {
        // A source filter would exclude the pending first page. While
        // empty, let Core race that page against the only accepted cut.
        ...(liveSource && !firstContentCursor(prior) ? { source: liveSource } : {}),
        ...ref, ...representation, checkpoint: prior.window.checkpoint, view: requestRelativeConversationView(prior.window.view!), limit, maxBytes: CONVERSATION_MAX_READ_BYTES
      } : null
      if (change && !change.source && jointRefreshWindow && prior?.window.id === jointRefreshWindow &&
          change.checkpoint.frontier.cuts.length === 2) {
        attempt.wholeRead = 'refresh'
        if (firstViewWatch?.viewId === jointRefreshWindow) firstViewWatch.sampledBeforeInstall = true
      } else if (openingCursor || (change && !liveSource)) {
        // A cursor waiting for the other first page can yield to an
        // invalidation on an accepted cut, even when that cut was empty.
        attempt.wholeRead = 'ordinary'
      }
      // Full catch-up can reuse a sibling's previous coverage. Only a direct
      // read from the original cut can settle this exact pre-existing failure.
      const confirming = change?.source && current.failures.size && prior && sameObservedWindow(prior) &&
        conversationFrontierHasSource(change.checkpoint.frontier, change.source) ? conversationSourceKey(change.source) : undefined
      const failure = confirming && current.failures.get(confirming)
      const confirmSource = (coverage: ConversationWindowSnapshot['coverage']) => {
        if (confirming && failure && failure.reobserved && current.failures.get(confirming) === failure &&
          coverage.some(row => conversationSourceKey(row.source) === confirming && (row.current === 'complete-through-cut' || row.current === 'partial'))) {
          current.failures.delete(confirming)
          reportObservationError(watchError(current.failures))
        }
      }
      // Presentation follows this original request, never a retained frame's
      // source during an unqualified latest selection or a replay-only resume.
      const nativeSource = kind === 'resume' ? undefined : request.nativeSource ??
        (request.record?.source.kind === 'native' ? request.record.source : undefined) ??
        (request.anchor?.record.source.kind === 'native' ? request.anchor.record.source : undefined) ??
        (change || kind === 'older' || kind === 'newer' ? originalNative : undefined)
      const sourceRead = nativeSource ? { reference: ref, nativeSource: { providerId: nativeSource.providerId, nativeSessionId: nativeSource.nativeSessionId } } : null
      note({ phase: 'read-started', attemptId: attempt.id, operation: kind, ...(prior ? conversationDiagnosticFrame(prior) : {}),
        ...(sourceRead ? { sourceKind: 'native', nativeSource: sourceRead.nativeSource } : {}) })
      flush('progress')
      let releaseProgress = readOptions.progress?.(sourceRead)
      const finishProgress = releaseProgress && (() => {
        const release = releaseProgress
        releaseProgress = undefined
        release?.()
      })
      if (finishProgress) {
        attempt.localProgress = { loading: true, operation: kind, sourceRead }
        requestSignal.addEventListener('abort', finishProgress, { once: true })
      } else setState(value => ({ ...value, loading: true, operation: kind, sourceRead }))
      // A pending opening spends this wake too. A rejected cursor remains
      // retryable, but cannot use its own wake as an automatic retry.
      if (change || openingCursor) {
        if (liveSource) pendingLiveSources.delete(conversationSourceKey(liveSource))
        else if (change && attempt.wholeRead === 'refresh') retirePriorDemand()
        else pendingCatchUp = false
      }
      if (kind === 'changes' || kind === 'latest' || kind === 'reopen') sampledInvalidations = current.invalidations
      const pending = (async () => {
        let complete: ConversationWindowSnapshot | null = null
        let pendingPeer = false
        let reopenExpired = false
        let resumeAfterYield = false
        let prepared: PreparedObservation | undefined
        let currentSource: CurrentSourceObservation | undefined
        let admission: PendingFrame['admission']
        let releaseResponse: (() => void) | undefined
        const releaseComplete = () => {
          releaseResponse?.(); releaseResponse = undefined
        }
        if (preparedLatest) releaseResponse = custody(client, ref, preparedLatest.window)
        if (kind === 'latest' && !selection.record && !selection.anchor) latest?.clear()
        const discoverCurrent = !latestOfAcceptedSource && kind === 'latest' && !wireSelection.nativeSource && !request.record && !request.anchor
        const openCurrentSource = (): CurrentSourceObservation => {
          // The original current observation owns discovery, including a
          // confirmed locator that could not yet be saved. Keep it alive
          // through this same consumer's current read→view-watch handoff.
          const sourceController = new AbortController()
          const sourceSignal = AbortSignal.any([sourceController.signal, signal])
          const abortSource = () => sourceController.abort(requestSignal.reason)
          const detachFromRead = () => requestSignal.removeEventListener('abort', abortSource)
          let sourceHandle: ConversationObservationHandle | undefined
          requestSignal.addEventListener('abort', abortSource, { once: true })
          const ready = awaitObservation(client.observeConversation({ ...ref, ...(inputProjection ? { inputProjection } : {}) }, observation => {
            if (!isCurrent()) return
            if (observation.kind === 'unavailable') reportObservationError(Object.assign(new Error(observation.message), { code: observation.code }))
            else queueChanges()
          }, { signal: sourceSignal }), sourceSignal).then(handle => {
            if (sourceSignal.aborted) { handle.dispose(); return undefined }
            sourceHandle = handle
            return handle
          }, error => {
            // Observation uncertainty cannot take away retained saved reads.
            if (isCurrent()) reportObservationError(errorOf(error))
            return undefined
          })
          return { ready, intent: current.intent, detachFromRead, dispose: () => {
            detachFromRead()
            if (sourceHandle) sourceHandle.dispose()
            else sourceController.abort()
          } }
        }
        try {
          if (discoverCurrent && prior) {
            // Explicit Current may select another verified source. Fresh reads
            // start with the saved page and discover after accepting it.
            currentSource = openCurrentSource()
            const source = observedNativeSource(await currentSource.ready, prior)
            if (source) request.nativeSource = { providerId: source.providerId, nativeSessionId: source.nativeSessionId }
            if (!isCurrent()) return
          }
          const displayed = discoverCurrent ? committed.current.snapshot : null
          let requiredSource = originalFrame
          let sourceCursor: string | undefined
          let base = prior
          let recovery: 'replay' | 'continue' | undefined
          const replayView = prior?.window.view
          const recoverBase = (error: unknown) => {
            const code = (error as { code?: string } | null)?.code
            if (recovery || !replayView || !(direction || change || openingCursor) || !isCurrent() ||
              code !== 'AGENT_CONVERSATION_VIEW_EXPIRED' && code !== 'AGENT_CONVERSATION_BASE_MISMATCH') throw error
            // A lost receipt can leave Core ahead of the displayed cut. Ask the
            // same view for its complete frame before spending another cursor.
            recovery = 'replay'; sourceCursor = undefined
          }
          const readFrame = () => readConversationFrame(async cursor => {
            const options = { signal: requestSignal }
            if (attempt.wholeRead === 'ordinary' && (cursor || recovery)) delete attempt.wholeRead
            // Earlier can adopt a backfill between pages. Keep the in-flight page and use the current intent for each continuation.
            const scheduling = (kind === 'older' ? attempt.background : readOptions.background) ? { background: true as const } : {}
            const page = recovery === 'replay' ? await client.readAgentConversation({ ...ref, ...scheduling, view: replayView!, limit, maxBytes: CONVERSATION_MAX_READ_BYTES,
              ...representation, ...(cursor ? { cursor } : {}) }, options)
              : change ? await client.readConversationChanges({ ...change, ...(cursor ? { cursor } :
                attempt.wholeRead === 'refresh' ? { refreshSources: true } : {}) }, options)
              : await client.readAgentConversation({ ...request, ...scheduling, ...(cursor ? { cursor, limit } : {}) }, options)
            if (page.update !== 'unchanged') {
              const nextLease = custody(client, ref, page.window)
              releaseResponse?.(); releaseResponse = nextLease
            }
            requestSignal.throwIfAborted()
            return page
          }, { base, cursor: sourceCursor, onAcceptedPage: page => {
            note({ phase: 'read-page', attemptId: attempt.id, operation: kind, sourceHostId: page.sourceHostId, itemCount: page.items.length })
          } })
          let more = false
          if (preparedLatest) {
            complete = preparedLatest
            frameSources.current.set(complete, { client, reference: ref, key })
          }
          while (!complete) {
            let result: Awaited<ReturnType<typeof readFrame>>
            const backfill = attempt.background
            try { result = await readFrame() }
            catch (error) {
              if (backfill && isCurrent() && (error as { code?: string } | null)?.code === CONVERSATION_BACKGROUND_DEFERRED) {
                deferred(kind, 'in-flight')
                // Only an adopted, unissued page can now spend the same cursor as a user read.
                if (attempt.background) { readOptions.onDeferred?.(); return }
                continue
              }
              recoverBase(error); continue
            }
            if (!isCurrent()) return
            const { page } = result
            if (page.update === 'unchanged') {
              if ('more' in page && page.more) {
                pendingPeer = attempt.wholeRead === 'refresh'
                queueChanges()
              } else if (!recovery) confirmSource(page.coverage)
              setState(value => value.errorOperation?.kind === kind ? { ...value, error: null, errorOperation: null } : value)
              return
            }
            if (recovery === 'replay') {
              const replay = result.snapshot
              if (!prior || replay.window.id !== prior.window.id || replay.window.revision <= prior.window.revision || !continuesOriginalScope(prior, replay, true))
                throw Object.assign(new Error('The original view did not supply a newer frame for this reading position.'), { code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
              const next = direction && pageCursor(replay, direction, readOptions.directional)
              if (next) {
                base = replay; request.cursor = requestRelativeConversationView(next)
                recovery = 'continue'; sourceCursor = undefined
                continue
              }
            }
            // A source can open across complete frames. Wire fragments have already been consumed.
            // Verify the stream within this read, before installing a watch or
            // staging a page that a blur could release without its captured cut.
            if (displayed && reopensCapturedStream(displayed, result.snapshot)) requiredSource = displayed
            let openingCursor = requiredSource ? reopenedEpochCursor(requiredSource, result.snapshot) : undefined
            if (readOptions.sourceSupplement || kind === 'reopen' && prior && failedOpening(prior)) {
              openingCursor = sourceOpeningCursor(result.snapshot)
            } else if (kind === 'latest' && (prior || committed.current.snapshot || latestOfAcceptedSource)) {
              // Keep the displayed frame through an empty source opening. A settled empty source can replace it.
              openingCursor ??= firstContentCursor(result.snapshot)
            }
            if (openingCursor) { sourceCursor = openingCursor; continue }
            complete = result.snapshot; frameSources.current.set(complete, { client, reference: ref, key })
            more = recovery === 'replay' && kind === 'changes' || 'more' in page && Boolean(page.more)
            break
          }
          if (!isCurrent() || !complete) return
          const supplement = readOptions.sourceSupplement
          if (supplement && (complete.sourceHostId !== prior?.sourceHostId ||
              !complete.scope.sources.some(value => conversationSourceKey(value) === supplement.capturedKey))) {
            reportSourceNotice('The captured conversation changed while opening the current native source. The original records are retained; read Current to switch.')
            return
          }
          if (supplement?.discovery?.recoverNativeCut && !complete.window.checkpoint.frontier.cuts.some(cut => cut.kind === 'native')) return
          if (selection.record && !complete.units.some(unit => unit.records.some(record => record.id === conversationRecordId(selection.record!))))
            throw missingOriginal()
          note({ phase: 'assembly-complete', attemptId: attempt.id, operation: kind, ...conversationDiagnosticFrame(complete) })
          // Returning to the displayed source may bind an unknown captured
          // epoch, but cannot replace a confirmed one, even on a fresh view.
          const sameView = kind !== 'latest' && kind !== 'reopen' && base
          if (locatedFrame && selection.record && !sameLocatedRecordSource(locatedFrame, complete, selection.record) ||
              requiredSource && !sameConversationReadingScope(requiredSource, complete, true) ||
              sameView && (complete.window.id !== sameView.window.id || !continuesOriginalScope(sameView, complete, kind === 'changes' || recovery === 'replay')))
            throw Object.assign(new Error('The original conversation scope changed. Its displayed frame and position are retained.'), { code: 'CONTROL_PROTOCOL_ERROR' })
          if (sameView && (complete.window.revision < sameView.window.revision || recovery === 'continue' && complete.window.revision === sameView.window.revision))
            throw Object.assign(new Error('This response did not advance the original conversation frame. Its displayed originals are retained.'), { code: 'CONTROL_PROTOCOL_ERROR' })
          if (!recovery) confirmSource(complete.coverage)
          // Core replays a frozen frame on resume. Keep the admitted object and its
          // presentation when the exact view and revision are already committed.
          const replayedAccepted = kind === 'resume' && prior && !current.pending && committed.current.snapshot === prior &&
            complete.window.view === prior.window.view && complete.window.revision === prior.window.revision
          if (replayedAccepted) complete = prior
          const sourceError = sourceReadError(complete)
          // A replacement may carry a source gap. Keep the old cut only when
          // that gap would remove records the reader already had.
          if (sourceError && prior && (kind === 'reopen' || kind === 'latest') && wouldLoseReadRecords(prior, complete)) throw sourceError
          const cancellable = Boolean((selection.record || supplement) && readOptions.signal)
          // Rebuilding the same current source already passed scope and coverage checks.
          // Its new view can use the first-page handoff and catch up from this cut.
          const publishBeforeWatch = kind === 'reopen' && !selection.record && !priorHistorical ||
            kind === 'latest' && (!prior || latestOfAcceptedSource || Boolean(supplement)) && !selection.record && !request.anchor && !continuation ||
            Boolean(openingCursor && firstViewWatch?.viewId !== complete.window.id)
          const presentedView = !cancellable && committed.current.snapshot?.window.id === complete.window.id
          const recoverWatch = recoverObservation || kind === 'resume'
          try { if (!continuation && !publishBeforeWatch && !presentedView && firstViewWatch?.viewId !== complete.window.id) prepared = await bind(complete, isCurrent, recoverWatch, attempt.id, requestSignal, true) }
          catch (error) { if (isCurrent()) {
            note({ phase: 'watch-unavailable', reason: diagnosticErrorReason(error), ...conversationDiagnosticFrame(complete) }); flush('failure')
            reportObservationError(errorOf(error)); reconnect()
          } }
          if (!isCurrent()) return
          // A superseded binding never takes the displayed view's queued reads.
          // Retire them together with installing the replacement's own catch-up.
          const admitObservation = () => {
            if (kind === 'latest') retirePriorDemand()
            prepared?.install()
            prepared = undefined
          }
          if (!cancellable) admitObservation()
          current.snapshot = complete
          const wasHistorical = current.historical
          current.historical = Boolean(complete.window.anchor || complete.window.navigation.newer)
          if (current.historical) latest ??= createLatest()
          else latest?.clear()
          // Preloading older pages does not close a still-retained source head.
          // Returning from an evicted-head window must catch up its original cut.
          if (wasHistorical && !current.historical) queueChanges()
          // A replay or live delta of the same pending view keeps the original
          // navigation intent. Explicit navigation starts its own transaction.
          const original = (kind === 'resume' || kind === 'changes') && current.pending?.snapshot.window.id === complete.window.id ? current.pending : null
          const frame: PendingFrame = continuation ?? { snapshot: complete, historical: current.historical, operation: original?.operation ?? kind, selection: original?.selection ?? selection }
          frame.snapshot = complete; frame.historical = current.historical
          if (cancellable) {
            let resolved = false
            const releasePrior = prior ? holdFrame(prior) : () => {}
            const finishAdmission = () => {
              resolved = true
              requestSignal.removeEventListener('abort', cancelPending)
              detachCancellation()
              releasePrior()
            }
            const cancelPending = () => admission?.cancel()
            admission = {
              accept: () => {
                if (resolved) return
                finishAdmission()
                admitObservation()
                // A held first binding cannot replace the displayed view's
                // observation until presentation actually accepts that frame.
                if (publishBeforeWatch) void openFirstViewWatch(frame.snapshot, attempt.id, undefined)
              },
              cancel: () => {
                if (resolved) return
                prepared?.dispose(); prepared = undefined
                if (current.pending === frame) {
                  if (current.request !== requestController) current.request?.abort()
                  current.snapshot = prior; current.historical = priorHistorical
                  current.pending = priorPending; current.held = Boolean(priorPending)
                  replaceRetained(priorRetained)
                  setState(value => ({ ...value, held: current.held }))
                }
                finishAdmission()
                releaseComplete()
                if (current.dirty && !current.inFlight) schedule()
              },
            }
            frame.admission = admission
            requestSignal.addEventListener('abort', cancelPending, { once: true })
          }
          current.held = !replayedAccepted && beforeCommit.current?.(complete, frame.operation, committed.current.snapshot, Boolean(original)) === false
          let protectionReason: ReadingDiagnosticReason = 'unknown'
          // Diagnostic explanation cannot change the original boolean admission.
          if (current.held) { try { protectionReason = heldReason.current?.() ?? 'unknown' } catch { /* Only this explanation is unavailable. */ } }
          note({ phase: current.held ? 'admission-held' : 'admission-accepted', attemptId: attempt.id, operation: frame.operation,
            ...(current.held ? { reason: protectionReason } : {}), ...conversationDiagnosticFrame(complete) })
          // Healthy admission and its synchronous read end share one publication.
          // A protected frame is independently useful before any later action.
          if (current.held) flush('held')
          current.pending = current.held ? frame : null
          if (!current.held) {
            frame.admission?.accept()
            retireFirstViewWatch(complete.window.id)
          }
          replaceRetained({ client, key, snapshot: complete, historical: current.historical, pending: current.pending })
          // An earlier discovery may finish during explicit refresh. Resolve its
          // notice only with the accepted page, preserving any other watch error.
          const resolvedNotice = kind === 'latest' ? sourceNotice : null
          if (resolvedNotice) sourceNotice = null
          attempt.error = sourceError
          if (sourceError) { note({ phase: 'read-failed', attemptId: attempt.id, operation: kind, reason: 'source-unavailable', ...conversationDiagnosticFrame(complete) }); flush('failure') }
          // Resume replays the retained frame. It cannot replace the failed cut's
          // retry intent with another replay of that same unavailable coverage.
          // Retry needs the original window cursor. Directional reading would
          // skip the failed source and stop at the readable peer's EOF.
          if (sourceError && !(readOptions.directional && prior?.window.navigation.available) && kind !== 'resume' && (!liveSource || complete.coverage.some(coverage =>
            conversationSourceKey(coverage.source) === conversationSourceKey(liveSource) && coverage.current === 'unavailable'))) {
            // Reopen only the original current scope. Keep page cursors and
            // source-specific changes retries on their own operation.
            sourceRetry.current = !direction && !liveSource && !current.historical && !selection.record && !selection.anchor && failedOpening(complete)
              ? { client, key, kind: 'reopen' } : { client, key, kind, selection }
          }
          setState(value => {
            const next = { ...value, held: current.held,
              ...(current.held ? {} : { snapshot: complete, historical: frame.historical, sourceError }),
              ...(resolvedNotice && value.observationError === resolvedNotice ? { observationError: null } : {}),
              newerAvailable: kind === 'latest' || kind === 'changes' && !more && !current.held && !current.historical ? false : value.newerAvailable }

            // A live frame can advance the cursor without resolving the user's failed page read.
            const retry = value.errorOperation?.retry
            const pageRetry = retry?.kind === 'older' || retry?.kind === 'newer' ? retry.kind : null
            if (pageRetry && (kind === 'changes' || kind === 'resume') && value.snapshot?.window.id === frame.snapshot.window.id &&
              pageCursor(frame.snapshot, pageRetry, retry?.directional)) return next

            const recoveredBase = kind === 'resume' && (value.error as { code?: string } | null)?.code === 'AGENT_CONVERSATION_BASE_MISMATCH'
            if (current.held && sourceError) {
              next.error = sourceError
              next.errorOperation = { kind }
            } else if (pageRetry || sourceError || kind === 'latest' || kind === 'reopen' || value.errorOperation?.kind === kind || recoveredBase) {
              next.error = null
              next.errorOperation = null
            }
            return next
          })
          // The remaining batch can contain only the slow source. Replaying
          // a newer frame restores the base but never samples the live cuts.
          if (more && (readOptions.reactivating || recovery === 'replay' && attempt.wholeRead === 'refresh'))
            jointRefreshWindow = complete.window.id
          // An opening returns a frozen first page. Once admitted, close the
          // gap on the same watch, or let the next binding do so at install.
          if (more || openingCursor && hasObservation(complete, false)) queueChanges(liveSource)
          // The first watch follows the accepted view while reading may advance its pages.
          // Keep the original source witness through the handoff, independent of later reads.
          if (publishBeforeWatch && !cancellable) {
            const originalSource = currentSource ?? supplement?.discovery?.source ??
              (discoverCurrent || latestOfAcceptedSource && !request.nativeSource && !retainedLatest ? openCurrentSource() : undefined)
            currentSource = undefined
            supplement?.discovery?.transfer()
            originalSource?.detachFromRead()
            void openFirstViewWatch(complete, attempt.id, originalSource)
          } else if (!continuation && presentedView) {
            // An observer retry belongs to this presented view, independently of the read that just advanced it.
            void openFirstViewWatch(complete, attempt.id, undefined, recoverWatch)
          }
        } catch (error) { if (isCurrent()) {
          attempt.error = errorOf(error)
          note({ phase: 'read-failed', attemptId: attempt.id, operation: kind, reason: diagnosticErrorReason(error) })
          flush('failure')
          releaseComplete()
          // A rejected operation takes precedence only while its error is visible.
          // It must not replace a failed source's intent on the accepted window.
          let retry: ReadIntent | null = { kind, selection, directional: readOptions.directional }
          const code = (error as { code?: string })?.code
          if (code === 'AGENT_CONVERSATION_BASE_MISMATCH') retry = { kind: 'resume' }
          if (code === 'AGENT_CONVERSATION_VIEW_EXPIRED' && current.historical && (request.view || adjacent || retainedLatest || change)) {
            // This cursor no longer denotes a readable operation. The
            // displayed source is still available for an explicit new read.
            retry = null
            latest?.clear()
            latest = undefined
          }
          // A parked current view is a disposable reader, not a durable source.
          // Rebuild it once from the original source; the normal commit guard
          // still owns reading position, selection and the displayed frame.
          if (code === 'AGENT_CONVERSATION_VIEW_EXPIRED' && !current.historical) {
            retry = { kind: 'reopen' }
            reopenExpired = kind === 'resume' || readOptions.reactivating === true
            // Reactivation reads and observes the same parked view in parallel.
            // Once the read confirms expiry, only the replacement can reconnect.
            if (reopenExpired) {
              if (firstViewWatch && firstViewWatch.viewId === prior?.window.id) {
                firstViewWatch.controller.abort()
                firstViewWatch = null
              }
              cancelReconnect()
            }
            if (readOptions.yieldLiveSource) {
              queueChanges(liveSource)
              resumeAfterYield = true
            }
          }
          setState(value => ({ ...value, error: errorOf(error), errorOperation: { kind, retry } }))
          if (kind === 'resume' && ['CONTROL_UNAVAILABLE', 'CONTROL_TIMEOUT'].includes(code ?? '')) reconnect()
        } }
        finally {
          if (finishProgress) {
            requestSignal.removeEventListener('abort', finishProgress)
            finishProgress()
          }
          currentSource?.dispose()
          note({ phase: 'read-ended', attemptId: attempt.id, operation: kind,
            ...(requestSignal.aborted ? { reason: 'cancelled' as const } : {}) })
          flush('progress')
          // A held candidate retains the same cancellation lease until admission.
          // Ordinary completed reads leave no operation listener behind.
          if (!admission || current.pending?.admission !== admission) detachCancellation()
          if (requestSignal.aborted) admission?.cancel()
          if (prepared && (!admission || current.pending?.admission !== admission)) prepared.dispose()
          if (!alive() || current.request !== requestController) { releaseComplete(); return }
          releaseComplete()
          current.inFlight = null
          current.attempt = null
          setState(value => ({ ...value, loading: false, settledReads: value.settledReads + 1, operation: null, sourceRead: null }))
          prepareLatestWhileReadingHistory()
          if (resumeAfterYield) void read('resume')
          else if (reopenExpired) void read('reopen', {}, false, { background: true })
          // Refresh and resume can both leave a nonempty opening behind a
          // protected original. Continue its own cursor before release.
          else if (current.snapshot === complete &&
            (kind === 'latest' && (!prior || current.held) || kind === 'resume' && current.held) &&
            unpresentedOpening(complete)) void read('changes')
          // A notice during the empty-cut sample still needs its own read
          // before resuming the pending opening cursor.
          else if (liveSource && pendingLiveSources.size && !current.held && !current.historical &&
            firstContentCursor(current.snapshot)) readQueuedChanges()
          // An unchanged refresh with more leaves the peer read in flight.
          // Join it immediately unless a queued source notification takes priority.
          else if ((liveSource || pendingPeer && !pendingLiveSources.size ||
              attempt.wholeRead === 'refresh' && jointRefreshWindow === prior?.window.id) &&
              pendingCatchUp && !current.historical && !current.held) void read('changes')
          // An installed watch can owe the same handoff behind automatic Earlier.
          else if (current.dirty) schedule(undefined, attempt.background && !attempt.error ? prior?.window.id : undefined)
        }
      })()
      // A prepared latest frame can finish synchronously. Its finally block
      // already retired this attempt and may even have started another read.
      if (current.attempt === attempt) current.inFlight = pending
      return pending
    }
    operation.current = read
    // A user returning to the Reader can explicitly replace its usual resume with the original failed request.
    const explicit = nextActiveRead.current
    nextActiveRead.current = null
    if (explicit?.client === client && explicit.key === key) void read(explicit.kind, explicit.selection, explicit.recoverObservation,
      { explicit: true, directional: explicit.directional === true })
    else if (parked?.snapshot.window.view && !current.historical && !current.held) {
      // The accepted cut is already readable. A fresh delta and observation can
      // start independently. The watch still closes any gap after this read.
      const delta = read('changes', {}, false, { reactivating: true })
      const attempt = current.attempt, request = current.request
      const watch = openFirstViewWatch(parked.snapshot, String(attempts), undefined)
      // Whichever finishes last, this installed watch owes one read from the
      // accepted cut. Leave queued source notifications and newer requests alone.
      void Promise.all([delta, watch]).then(() => {
        if (alive() && attempt && !attempt.error && current.request === request && pendingCatchUp && !pendingLiveSources.size &&
            !current.held && !current.historical && hasObservation(parked.snapshot, false)) void read('changes')
      })
    } else if (!parked && snapshot && frameSources.current.get(snapshot)?.client !== client && options.readingPosition) {
      // The mounted surface keeps the old frame until admission. Its view and
      // navigation cursors belong exclusively to the previous reader.
      const position = options.readingPosition()
      if (position === 'tail') void read('latest')
      else {
        const record = position && conversationOriginalAt(snapshot, position)
        if (record) void read('reopen', { record })
        else setState(value => ({ ...value, loading: false, error: missingOriginal(), errorOperation: { kind: 'reopen', retry: null } }))
      }
    } else {
      if (!parked && initialRecord) void read('latest', { record: initialRecord })
      else void read(parked ? 'resume' : 'latest')
    }
    return () => {
      if (current.attempt && current.inFlight && !current.attempt.superseded) {
        current.attempt.superseded = true
        note({ phase: 'read-superseded', attemptId: current.attempt.id, operation: current.attempt.operation, reason: 'disposed' })
      }
      if (current.handle && current.diagnosticWatchId) note({ phase: 'watch-closed', watchId: current.diagnosticWatchId, reason: 'disposed', ...current.observed?.frame })
      note({ phase: 'consumer-ended', reason: 'disposed' }); flush('release')
      current.pending?.admission?.cancel()
      if (retained.current && sameObservedWindow(retained.current.snapshot)) retained.current.failures = current.failures
      latest?.clear()
      current.controller.abort(); if (current.timer) clearTimeout(current.timer); cancelReconnect()
      current.handle?.dispose()
      if (owner.current === current) owner.current = null
    }
  }, [client, key, active, custody, holdFrame, replaceRetained, inputProjection, retainLatest, processDetails, initialRecord])
  useEffect(() => () => {
    const explicit = nextActiveRead.current
    if (explicit?.client === client && explicit.key === key) nextActiveRead.current = null
    const value = retained.current
    if (value && value.client === client && value.key === key) {
      replaceRetained(null)
    }
  }, [client, key, replaceRetained])

  const openProcessGroup = useCallback<OpenConversationGroup>(() => {
    if (!client || !reference) throw new Error('The original group reader is unavailable.')
    return conversationGroupReader(client, reference)
  }, [client, reference?.hostId, reference?.agentSessionId])
  const readProcessDetail = useCallback<ConversationProcessDetailReader>((target, signal) => {
    if (!client || !reference || target.record.agentSessionId !== reference.agentSessionId ||
        'frontier' in target && target.frontier.hostId !== reference.hostId) return Promise.reject(new Error('The original process detail belongs to another reading scope.'))
    return readConversationProcessDetail(client, target, signal, reference.hostId)
  }, [client, reference?.hostId, reference?.agentSessionId])
  const earlier = useCallback(async (limit?: number, options: Pick<ConversationTimelineReadInput, 'preserveCurrent'> & BackfillOptions = {}) => {
    const { preserveCurrent, ...readOptions } = options
    await operation.current('older', { ...(preserveCurrent === undefined ? {} : { preserveCurrent }), ...(limit === undefined ? {} : { limit }) }, false, readOptions)
    return owner.current?.snapshot ?? null
  }, [])
  const newer = useCallback(async () => { await operation.current('newer'); return owner.current?.snapshot ?? null }, [])
  const selectSource = useCallback((nativeSource: NonNullable<ConversationTimelineReadInput['nativeSource']>) => operation.current('latest', { nativeSource }), [])
  // A host may learn the first binding after the one-shot discovery finished.
  // Reuse the original supplement transaction without opening another discovery.
  const completeFirstSource = useCallback((displayed: ConversationWindowSnapshot, nativeSource: ConversationSourceRead['nativeSource'], signal: AbortSignal) => {
    const current = owner.current
    if (!current || current.snapshot !== displayed || current.inFlight || current.historical || current.held ||
        !displayed.scope.sources.some(value => value.kind === 'native-unavailable' && value.providerId === nativeSource.providerId)) return
    const captured = displayed.scope.sources.find(value => value.kind === 'captured' && value.epoch)
    if (!captured) return
    return operation.current('latest', { nativeSource }, false, { signal, sourceSupplement: { capturedKey: conversationSourceKey(captured) } })
  }, [])
  const selectRecord = useCallback((record: NonNullable<ConversationTimelineReadInput['record']>, readOptions?: ConversationReadOptions) => operation.current('latest', { record }, false, readOptions), [])
  const reveal = useCallback((anchor: NonNullable<ConversationTimelineReadInput['anchor']>) => operation.current('latest', { anchor }), [])
  const refresh = useCallback((options?: { afterActivation?: boolean }) => readExplicitly({ kind: 'latest' }, options?.afterActivation), [readExplicitly])
  const returnToLatest = useCallback((options?: { afterActivation?: boolean }) =>
    readExplicitly({ kind: 'latest', selection: { latestOfAcceptedSource: true } }, options?.afterActivation), [readExplicitly])
  const resume = useCallback(() => operation.current(owner.current?.snapshot ? 'resume' : 'latest'), [])
  const settle = useCallback(async () => {
    const current = owner.current, request = current?.request, attempt = current?.attempt, pending = current?.inFlight
    await pending
    if (!current || owner.current !== current || current.request !== request || pending && (request?.signal.aborted || attempt?.superseded)) return null
    return { snapshot: current.snapshot, error: pending && attempt ? attempt.error : committed.current.state.error ?? committed.current.state.sourceError,
      historical: current.historical }
  }, [])
  const readDirection = useCallback((direction: 'older' | 'newer', displayed: ConversationWindowSnapshot, progress?: ConversationReadProgress, preserveCurrent = false) => {
    const current = owner.current
    if (!current || current.held || !conversationDirectionCursor(displayed, direction)) return null
    if (current.inFlight) {
      const attempt = current.attempt
      if (!attempt || attempt.superseded) return null
      if (direction === 'older' && attempt.operation === 'older' && attempt.background && current.snapshot?.window.id === displayed.window.id) {
        // Explicit Earlier inherits its optional page and the cursor it produces.
        attempt.background = false
        current.intent++
        return settle()
      }
      // A reversal can use this same view. read() reconciles a superseded
      // page that reached Core before its receipt arrived here.
      if (attempt.operation !== (direction === 'older' ? 'newer' : 'older')) return null
    }
    if (current.snapshot !== displayed) return null
    const initiated = operation.current(direction, preserveCurrent ? { preserveCurrent: true } : {}, false, { directional: true, ...(progress ? { progress } : {}) })
    // A read with no cursor returns immediately without replacing the pending operation.
    return current.inFlight === initiated ? settle() : null
  }, [settle])
  const changes = useCallback(() => operation.current('changes'), [])
  /** Instantaneous pointers to this mounted consumer; no read, retry or copied frame store. */
  const inspect = useCallback(() => {
    const accepted = committed.current, current = owner.current?.key === accepted.key ? owner.current : null
    const progress = current?.inFlight && !current.request?.signal.aborted ? current.attempt?.localProgress : undefined
    return { ...accepted.state, ...progress, snapshot: accepted.snapshot, loading: accepted.active && (accepted.state.loading || Boolean(progress)),
      error: accepted.state.error ?? accepted.state.sourceError, errorOperation: accepted.state.errorOperation?.kind ?? null,
      pending: current?.held ? current.snapshot : null,
      dirty: current?.dirty ?? null, inFlight: Boolean(current?.inFlight),
      backgroundEarlier: Boolean(current?.inFlight && current.attempt?.background && !current.attempt.superseded),
      watch: { binding: Boolean(current?.binding), bound: Boolean(current?.handle), closed: current?.handle?.closed.aborted ?? null,
        windowId: current?.observed?.frame.windowId ?? null, invalidations: current?.invalidations ?? 0, unavailable: current?.unavailable ?? 0 } }
  }, [])
  const retry = useCallback((options?: { afterActivation?: boolean }) => {
    // A Retry retained by a previous reader cannot act on its replacement.
    if (committed.current.key !== key || committed.current.client !== client) return Promise.resolve()
    const { state: value, snapshot } = committed.current
    if (value.errorOperation?.retry === null) return Promise.resolve()
    const recoverObservation = Boolean(value.observationError)
    const intent: ReadIntent = (snapshot || !options?.afterActivation) && recoverObservation && !value.error && !value.sourceError
      ? { kind: 'resume' }
      : value.errorOperation?.retry ?? sourceRetry.current
    return readExplicitly({ ...intent, recoverObservation }, options?.afterActivation)
  }, [client, key, readExplicitly])
  const acceptHeld = useCallback(() => {
    const current = owner.current
    const frame = current?.pending
    if (!current?.held || !frame || beforeCommit.current?.(frame.snapshot, frame.operation, committed.current.snapshot, true) === false) return
    frame.admission?.accept()
    current.retireFirstViewWatch(frame.snapshot.window.id)
    current.held = false; current.pending = null
    current.note({ phase: 'held-released', operation: frame.operation, ...conversationDiagnosticFrame(frame.snapshot) })
    current.note({ phase: 'admission-accepted', operation: frame.operation, ...conversationDiagnosticFrame(frame.snapshot) })
    current.flush('recovered')
    if (retained.current?.key === current.key) retained.current.pending = null
    setState(value => ({ ...value, snapshot: frame.snapshot, historical: frame.historical, sourceError: sourceReadError(frame.snapshot), held: false,
      newerAvailable: frame.historical || current.dirty ? value.newerAvailable : false }))
    if (current.dirty && !current.historical) current.readQueuedChanges()
  }, [])
  /** The presentation owner may report its actual commit/visibility without another reader. */
  const noteDiagnostic = useCallback((event: ConversationDiagnosticEvent) => {
    const current = owner.current
    if (!current || current.key !== committed.current.key) return
    current.note(event); current.flush('progress')
  }, [])
  const reading = useMemo(() => snapshot ? projectConversationWindowReading(snapshot) : null, [snapshot])
  const attempt = owner.current?.key === key && owner.current.inFlight && !owner.current.request?.signal.aborted ? owner.current.attempt : null
  const progress = attempt?.localProgress
  const errorOperation = state.errorOperation?.kind ?? null
  const fullOperation = (state.error as (Error & { code?: string }) | null)?.code === 'AGENT_CONVERSATION_WINDOW_FULL' ? errorOperation : null
  const windowFullDirection = fullOperation === 'older' ? 'earlier' as const : fullOperation === 'newer' ? 'newer' as const : null
  return { ...state, ...progress, windowFullDirection, error: state.error ?? state.sourceError, errorOperation, snapshot, reading, loading: active && (state.loading || Boolean(progress)), explicitReading: active && attempt?.explicit === true, hasMore: Boolean(snapshot?.window.navigation.older), hasNewer: Boolean(snapshot?.window.navigation.newer), openProcessGroup, readProcessDetail, earlier, newer, readDirection, refresh, returnToLatest, resume, settle, changes, retry: state.errorOperation?.retry === null ? null : retry, inspect, acceptHeld, selectSource, completeFirstSource, selectRecord, reveal, noteDiagnostic }
}
