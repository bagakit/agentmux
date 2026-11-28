import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { hasCurrentNativeMainBinding, nativeTargetSourceUnconfirmed } from '@agentmux/core/agent-status'
import type { AgentSessionHistoryPage, AgentSessionHistorySource } from '@agentmux/core'
import { useConversationView, type BoundedConversationReading, type ConversationReadProgress, type ConversationViewOperation } from '@agentmux/client-ui/use-conversation-view'
import { conversationDirectionCursor, createConversationDirectionProgress } from '@agentmux/client-ui/use-conversation-read-ahead'
import { projectConversationWindow } from '@agentmux/client-ui/conversation-records'
import { CONVERSATION_MAX_WINDOW_RECORDS, type ConversationItemRef, type ConversationReadOptions, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import { api } from './api'
import type { SessionHistoryReference } from '../../../shared/contracts'
import type { ConversationReadApi } from '../../../shared/conversation-read'
import { nativeSourceKey, type AgentNativeSourceFacts } from '../../../shared/agent-native-source'
import { desktopConversationDiagnostics } from './conversation-diagnostic-options'
import type { ReadingDiagnosticReason } from '@agentmux/core/reading-diagnostic'

export type ConversationReading = {
  port?: ConversationReadApi
  reference: SessionHistoryReference
  /** A live Run fences the window; a retired Session needs no invented Run. */
  identity: string
  enabled: boolean
  initialRecord?: ConversationItemRef
  range?: BoundedConversationReading
  opened?: boolean
  onClose?: (() => void) | undefined
  readCaptured?: boolean
  returnLabel?: string
  /** Core-confirmed sources; a new binding does not replace an open reading window. */
  nativeSourceFacts?: AgentNativeSourceFacts
  /** Original active main turn for reply presentation in this Run. */
  workingTurnId?: string
  /** Presentation facts supplied by the existing host; absent facts remain unknown. */
  consumer?: { runId?: string; regionId?: string; presentationId?: string; visible: boolean; activityShown: boolean; viewMode: string }
}
export type ConversationReadingIntent = 'current' | 'record' | 'seed' | 'earlier' | 'newer' | 'coverage' | 'live'
type ReadingDirection = 'earlier' | 'newer'
const coveragePageSize = 100
const openingContextPageLimit = Math.ceil(CONVERSATION_MAX_WINDOW_RECORDS / coveragePageSize) - 1
type CoverageDemand = { key: string; duration: number; remaining: number; openingContext: 'measure' | number }
export function conversationObservationKind(error: Error, closed: boolean | null) {
  if (closed) return 'disconnected' as const
  if ((error as Error & { code?: string }).code === 'AGENT_INPUT_CONVERSATION_UNCONFIRMED') return 'saved-input' as const
  return 'updates' as const
}
export type ConversationIssueKind = 'read' | 'source' | ReturnType<typeof conversationObservationKind>
export { conversationReadingAnchor, restoreConversationAnchor } from '@agentmux/client-ui/conversation-reading-anchor'

function handleSource(handle: AgentNativeSourceFacts['nativeHandle']): AgentSessionHistorySource | undefined {
  return handle?.kind === 'provider' ? { providerId: handle.providerId, nativeSessionId: handle.sessionId } : undefined
}
const matchesSource = (a: AgentSessionHistorySource, b?: AgentSessionHistorySource) => !!b && a.providerId === b.providerId && a.nativeSessionId === b.nativeSessionId

function originalVersionUnavailable(code?: string): boolean {
  return code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' || code === 'AGENT_SESSION_HISTORY_REWRITTEN'
    || code === 'AGENT_CONVERSATION_VERSION_UNAVAILABLE'
}

function remainingReadLimit(snapshot: ConversationWindowSnapshot | null): number {
  const count = (snapshot?.units.reduce((total, unit) => total + unit.records.length, 0) ?? 0)
    + (snapshot?.outline?.reduce((total, row) => total + (row.kind === 'group' ? row.group.recordCount : 0), 0) ?? 0)
  const sources = snapshot?.scope.sources.filter(source => source.kind === 'native' || source.kind === 'captured').length ?? 1
  return Math.min(coveragePageSize, Math.floor((CONVERSATION_MAX_WINDOW_RECORDS - count) / Math.max(1, sources)))
}

function needsNativeTimeCoverage(snapshot: ConversationWindowSnapshot | null, records: readonly { startedAt?: number }[], duration: number): boolean {
  let earliest = Infinity, latest = -Infinity
  const include = (time: number | undefined) => {
    if (time === undefined) return
    earliest = Math.min(earliest, time)
    latest = Math.max(latest, time)
  }
  for (const record of records) include(record.startedAt)
  for (const row of snapshot?.outline ?? []) {
    if (row.kind !== 'group' || row.group.sources.length !== 1 || row.group.sources[0] !== 'native') continue
    // A group end can be a step's much later completion, rather than another original start.
    include(row.group.startedAt)
  }
  return earliest !== Infinity && latest - earliest < duration
}

/** DOM reading state over complete frames from the one public backend Reader. */
export function useSessionConversationWindow(reading: ConversationReading | undefined,
  beforeCommit: (frame: ReturnType<typeof projectConversationWindow>, intent: ConversationReadingIntent, beforeRecordId?: string) => boolean,
  coverageDuration = 24 * 3_600_000,
  coverageDocument: Document | null = typeof document === 'undefined' ? null : document,
  followingTail?: () => boolean, documentVisible = true, openingFitsViewport?: () => boolean) {
  const presentationIntent = useRef(0)
  const boundary = useRef<string | null>(null)
  const intent = useRef<ConversationReadingIntent>('seed')
  const admissionIntent = useRef<ConversationReadingIntent>('seed')
  const key = reading ? JSON.stringify([reading.reference.hostId, reading.reference.agentSessionId, reading.identity]) : ''
  // Confirming the same target changes authority, not the source of this open reading window.
  const bindingKey = reading?.nativeSourceFacts ? nativeSourceKey(reading.nativeSourceFacts) : ''
  const currentSource = handleSource(reading?.nativeSourceFacts?.nativeHandle)
  const runId = reading?.consumer?.runId
  const target = runId && reading && currentSource && { ...reading.nativeSourceFacts, run: { runId },
    providerId: currentSource.providerId, agentSessionId: reading.reference.agentSessionId }
  const confirmedHere = Boolean(target && hasCurrentNativeMainBinding(target) && !nativeTargetSourceUnconfirmed(target))
  const initial = currentSource ? bindingKey : undefined
  const binding = useRef({ key, runId, requested: initial, accepted: initial, opening: null as AbortController | 'settled' | null })
  useLayoutEffect(() => {
    if (binding.current.key !== key) binding.current = { key, runId, requested: initial, accepted: initial, opening: null }
  }, [key, runId, initial])
  const coverageDemand = useRef<CoverageDemand>({ key, duration: coverageDuration, remaining: 2, openingContext: 0 })
  const [directionProgress] = useState(createConversationDirectionProgress)
  const displacedTail = useRef<ConversationWindowSnapshot['window'] | null>(null)
  const protectionReason = useRef<ReadingDiagnosticReason>('unknown')
  const range = reading?.range
  const rangeSnapshot = range?.snapshot ?? null
  const pendingRange = range?.pending
  const pendingRangeProjection = useMemo(() => pendingRange ? projectConversationWindow(pendingRange.snapshot) : null, [pendingRange])
  const admitRange = () => {
    if (reading?.enabled && pendingRange && pendingRangeProjection && beforeCommit(pendingRangeProjection, rangeSnapshot ? 'newer' : 'seed')) pendingRange.accept()
  }
  useLayoutEffect(admitRange, [reading?.enabled, pendingRange])
  const active = documentVisible && reading?.enabled === true && !range
  const view = useConversationView(reading?.port ?? api.conversation, reading?.reference, active, {
    processDetails: 'outline', retainLatest: true, initialRecord: reading?.initialRecord,
    ...(reading ? { identity: reading.identity } : {}),
    // The local bridge and Core ship together. Pinned and routed readers keep
    // their existing input policy until their own Core advertises support.
    ...(reading?.reference.hostId === 'local' && !reading.port ? { inputProjection: 'committed' as const } : {}),
    diagnostics: desktopConversationDiagnostics('conversation-pane', reading?.consumer?.runId),
    heldReason: () => protectionReason.current,
    beforeCommit: (snapshot, operation, displayed, replayingHeldIntent) => {
      protectionReason.current = 'unknown'
      // An upward request detaches before it starts. Following again means the
      // user returned to this displayed tail while the original read was in flight.
      const returned = operation === 'older' && intent.current === 'earlier' && followingTail?.()
        && displayed && !displayed.window.anchor && !displayed.window.navigation.newer
      if (returned && snapshot.window.navigation.newer) {
        displacedTail.current = snapshot.window
        protectionReason.current = 'native-reading-protection'
        return false
      }
      const currentIntent = returned ? 'current' : replayingHeldIntent ? admissionIntent.current
        : operation === 'changes' || operation === 'reopen' || operation === 'resume' ? 'live' : intent.current
      admissionIntent.current = currentIntent
      if (!beforeCommit(projectConversationWindow(snapshot), currentIntent, boundary.current ?? undefined)) {
        protectionReason.current = 'native-reading-protection'; return false
      }
      // Opening a new current view can start coverage. Returning to the same
      // view only resumes its live cut.
      if (operation === 'latest') {
        const newTail = !snapshot.window.anchor && snapshot.window.id !== displayed?.window.id
        coverageDemand.current.remaining = newTail ? 2 : 0
        coverageDemand.current.openingContext = newTail && openingFitsViewport ? 'measure' : 0
        presentationIntent.current++
      }
      // Catch-up and paging continue the accepted source even if a new binding has appeared.
      if (operation === 'latest' && snapshot.scope.sources.some(source => source.kind === 'native')) binding.current.accepted = binding.current.requested
      return true
    }
  })
  const projection = view.snapshot ? projectConversationWindow(view.snapshot) : null
  const rangeProjection = useMemo(() => rangeSnapshot ? projectConversationWindow(rangeSnapshot) : null, [rangeSnapshot])
  const page = projection?.historyPage ?? null
  // Headers retain the original position and time even when their unread body
  // is absent from the complete-record compatibility projection.
  const nativeMetadata = useMemo(() => [...view.snapshot?.units ?? []].reverse().flatMap(unit =>
    unit.records.flatMap<{ id: string; startedAt?: number; completedAt?: number }>(record => record.original.kind === 'native' ? [record.original.item]
      : record.original.kind === 'deferred' && record.original.item.kind === 'native' ? [record.original.item.item] : [])), [view.snapshot])
  const previousSource = Boolean(page && currentSource && !matchesSource(page.source, currentSource))
  const bindingChanged = binding.current.key === key && binding.current.accepted !== undefined && binding.current.accepted !== bindingKey
  // The initial read and its one-shot observation may both precede the first
  // binding. Only the first confirmed locator of this reader's Run can finish it.
  useLayoutEffect(() => {
    const owner = binding.current
    if (!confirmedHere || runId !== owner.runId) return
    owner.requested ??= bindingKey
    return () => {
      if (owner.opening && owner.opening !== 'settled') {
        owner.opening.abort()
        owner.opening = null
      }
    }
  }, [key, active, bindingKey, confirmedHere, runId])
  useEffect(() => {
    const owner = binding.current
    if (!active || !confirmedHere || !currentSource || !view.snapshot || view.loading || owner.opening ||
        runId !== owner.runId || owner.requested !== bindingKey || owner.accepted !== undefined ||
        intent.current !== 'seed' || reading?.initialRecord) return
    // Core may have already delivered this source before its Session projection.
    if (view.snapshot.scope.sources.some(source => source.kind === 'native' && matchesSource(source, currentSource))) {
      owner.accepted = bindingKey
      return
    }
    const controller = new AbortController()
    const pending = view.completeFirstSource(view.snapshot, currentSource, controller.signal)
    if (pending) {
      owner.opening = controller
      // A protected frame remains cancellable after its last page arrived.
      void pending.finally(() => { if (owner.opening === controller && !view.inspect().pending) owner.opening = 'settled' })
    }
  }, [active, key, runId, confirmedHere, bindingKey, view.snapshot, view.loading, view.settledReads, view.completeFirstSource, view.inspect, reading?.initialRecord])
  const markNavigation = (operation: ConversationViewOperation) => {
    intent.current = operation === 'older' ? 'earlier' : operation === 'newer' ? 'newer' : operation === 'latest' ? 'current' : 'live'
    if (operation === 'older' && !boundary.current) boundary.current = nativeMetadata[0]?.id ?? null
    if (operation === 'latest') boundary.current = null
  }
  const navigate = (operation: 'older' | 'newer' | 'changes') => {
    markNavigation(operation)
    return operation === 'older' ? view.earlier() : operation === 'newer' ? view.newer() : view.changes()
  }
  useEffect(() => {
    const displaced = displacedTail.current
    if (!displaced || view.inspect().pending?.window !== displaced) return
    displacedTail.current = null
    if (!followingTail?.()) { view.acceptHeld(); return }
    // Core actually evicted the tail. Keep the displayed latest until its
    // replacement arrives, without admitting the stale historical navigation.
    markNavigation('latest')
    void view.returnToLatest()
  }, [view.held, view.snapshot, view.inspect, view.returnToLatest, view.acceptHeld])
  useEffect(() => { boundary.current = null; intent.current = 'seed'; admissionIntent.current = 'seed'; displacedTail.current = null }, [key])
  // A time-range selection admits bounded complete Core pages. No raw records or
  // Provider positions are accumulated by this presentation.
  useEffect(() => {
    const previous = coverageDemand.current
    coverageDemand.current = { key, duration: coverageDuration, remaining: previous.key !== key ? 2
      : coverageDuration > previous.duration ? 3 : coverageDuration < previous.duration ? 0 : previous.remaining,
      openingContext: previous.key === key && previous.duration === coverageDuration ? previous.openingContext : 0 }
  }, [key, coverageDuration])
  const cancelCoverage = () => {
    coverageDemand.current.remaining = 0
    coverageDemand.current.openingContext = 0
  }
  // A fast unchanged catch-up can start and settle in one React commit. Its
  // settlement allows any unspent coverage demand to run at the next paint.
  useEffect(() => {
    if (view.error || view.held || !reading?.enabled || bindingChanged) { cancelCoverage(); return }
    const demand = coverageDemand.current
    if (!documentVisible) demand.openingContext = 0
    if ((!demand.openingContext && (!demand.remaining || !page)) || view.loading || !view.snapshot) return
    if (!view.hasMore || view.snapshot.window.outside.newer) { cancelCoverage(); return }
    const owner = coverageDocument?.defaultView
    if (!coverageDocument || !owner) return
    // Let the accepted shell paint before optional work. The existing Reader
    // still owns the scope, live work and the next physical page.
    let frame = owner.requestAnimationFrame(() => {
      frame = owner.requestAnimationFrame(() => {
        const current = view.inspect()
        if (coverageDocument.visibilityState === 'hidden' || (!demand.remaining && !demand.openingContext) ||
          current.snapshot !== view.snapshot || current.inFlight || current.dirty) return
        const limit = remainingReadLimit(current.snapshot)
        if (limit <= 0) { cancelCoverage(); return }
        if (demand.openingContext === 'measure') demand.openingContext = openingFitsViewport?.() ? openingContextPageLimit : 0
        if (demand.openingContext && projection?.records.some(record => record.kind === 'user-message' && record.role === 'message' && !record.deferred &&
          (record.author?.kind === 'human' || record.author?.kind === 'unknown' && record.original.kind === 'native' &&
            !record.original.item.collaboration && !record.referenceEvidence && !record.input?.declaredTrigger))) demand.openingContext = 0
        const needsTime = demand.remaining && page && (coverageDuration === Infinity || needsNativeTimeCoverage(current.snapshot, nativeMetadata, coverageDuration))
        if (!demand.openingContext && !needsTime) {
          cancelCoverage(); return
        }
        if (demand.openingContext) demand.openingContext--
        if (needsTime) demand.remaining--
        intent.current = 'coverage'
        void view.earlier(limit, { preserveCurrent: true, background: true,
          onDeferred: () => { if (coverageDemand.current === demand) cancelCoverage() } })
      })
    })
    return () => owner.cancelAnimationFrame(frame)
  }, [page, projection, nativeMetadata, view.loading, view.settledReads, view.held, view.hasMore, view.error, view.snapshot, view.inspect, view.earlier,
    reading?.enabled, bindingChanged, coverageDuration, coverageDocument, documentVisible, openingFitsViewport])
  const selectSource = (source?: AgentSessionHistorySource) => {
    binding.current.requested = bindingKey
    intent.current = 'current'; boundary.current = null; cancelCoverage()
    if (source) void view.selectSource(source); else void view.refresh()
  }
  const readErrorCode = (view.error as (Error & { code?: string }) | null)?.code
  const staleWindow = readErrorCode === 'AGENT_CONVERSATION_VIEW_EXPIRED' || readErrorCode === 'AGENT_CONVERSATION_BASE_MISMATCH'
  const windowFullDirection = view.windowFullDirection
  // A full window is the normal end of background coverage, not a read failure.
  const automaticReadError = intent.current === 'coverage' && view.errorOperation === 'older' && windowFullDirection !== 'earlier' ? view.error : null
  const acceptedViewExpired = view.errorOperation !== 'latest' && view.errorOperation !== 'reopen' && readErrorCode === 'AGENT_CONVERSATION_VIEW_EXPIRED'
  const canReadDirection = (direction: ReadingDirection): boolean => {
    const operation = direction === 'earlier' ? 'older' : 'newer'
    const window = view.snapshot?.window
    return Boolean(reading?.enabled && !view.held && conversationDirectionCursor(view.snapshot, operation) &&
      !directionProgress.isStalled(direction, window) &&
      !acceptedViewExpired && (view.errorOperation !== operation || windowFullDirection === direction))
  }
  const coverageLoading = view.loading && view.operation === 'older' && intent.current === 'coverage'
  const prepareDirection = (direction: ReadingDirection, progress?: ConversationReadProgress, allowWindowShift = true): Promise<ConversationWindowSnapshot | null> | null => {
    const original = view.snapshot
    cancelCoverage()
    if (!original || !canReadDirection(direction)) return null
    const operation = direction === 'earlier' ? 'older' : 'newer'
    const preserveCurrent = !allowWindowShift
    if (preserveCurrent && windowFullDirection === direction) return null
    const pending = view.readDirection(operation, original, progress, preserveCurrent)
    if (!pending) return null
    markNavigation(operation)
    return pending.then(async receipt => {
      if (allowWindowShift && direction === 'earlier' && receipt?.snapshot === original && (receipt.error as Error & { code?: string } | null)?.code === 'AGENT_CONVERSATION_WINDOW_FULL') {
        // Only the optional preservation constraint failed. Its original cursor
        // still permits the user's explicit navigation beyond the kept head.
        receipt = await view.readDirection('older', original, progress)
      }
      return directionProgress.accept(direction, original, receipt)
    })
  }
  const readEarlier = () => { if (!prepareDirection('earlier')) void navigate('older') }
  const readError = automaticReadError ? null : windowFullDirection ? view.sourceError : view.error
  const observationError = view.observationError
  const observationErrors = observationError instanceof AggregateError ? observationError.errors : [observationError]
  const observationSourceChanged = observationErrors.some(error => error?.code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED')
  const issue = readError ? { kind: 'read' as const, message: readError.message }
    : bindingChanged ? { kind: 'source' as const, message: 'Native source changed. The original window is retained.' }
    : observationError ? { kind: observationSourceChanged && observationErrors.length === 1 ? 'source' as const
      : conversationObservationKind(observationError, view.inspect().watch.closed), message: observationError.message } : null
  const error = issue?.message ?? null
  const issueLoading = issue?.kind === 'source'
    ? view.loading && view.operation === 'latest' && binding.current.requested === bindingKey
    : view.loading
  const currentOutside = Boolean(view.snapshot?.window.navigation.newer || view.newerAvailable || view.held)
  // Only a failed original version or window gives opening a fresh cut a different outcome from Retry.
  const canOpenFreshCurrent = Boolean(view.snapshot && (staleWindow || originalVersionUnavailable(readErrorCode)
    || observationSourceChanged
    || view.sourceError && view.snapshot.coverage.some(source => source.current === 'unavailable' && source.gaps.some(gap => originalVersionUnavailable(gap.code)))))
  const expiredHistorical = view.historical && (view.error as { code?: string } | null)?.code === 'AGENT_CONVERSATION_VIEW_EXPIRED'
  const boundaryIndex = nativeMetadata.findIndex(item => item.id === boundary.current)
  const previousRecord = nativeMetadata[boundaryIndex - 1]
  const session = { page, projection, settledReads: view.settledReads, acceptHeld: view.acceptHeld, presentationIntent: presentationIntent.current, snapshot: view.snapshot, readActivity: { sourceRead: view.sourceRead, loading: view.loading }, openProcessGroup: view.openProcessGroup, readProcessDetail: view.readProcessDetail, inspect: view.inspect, noteDiagnostic: view.noteDiagnostic, capturedSnapshot: projection?.captured,
    captured: projection?.captured.items ?? null, capturedLoading: view.loading, capturedHasMore: view.hasMore,
    workingTurnId: binding.current.key === key ? reading?.workingTurnId : undefined,
    readCapturedEarlier: readEarlier,
    historical: view.historical || previousSource || bindingChanged, hasEarlierNavigation: Boolean(boundary.current) || previousSource,
    previousSource, coverageLoading, loading: view.loading, error, issue, issueLoading, automaticReadError,
    held: view.held, loadingEarlier: view.loading && view.operation === 'older' && intent.current === 'earlier',
    historyBoundary: boundary.current && boundaryIndex > 0 ? { beforeRecordId: boundary.current,
      recordedAt: previousRecord?.completedAt ?? previousRecord?.startedAt } : null,
    canOpenFreshCurrent, currentOutside, newerOutside: currentOutside, hasNewer: view.hasNewer, hasMore: view.hasMore,
    windowFullDirection, readEarlier, readNewer: () => { cancelCoverage(); void navigate('newer') },
    refreshOriginal: () => {
      cancelCoverage()
      if (error || view.observationError) void view.retry()
      else { intent.current = 'live'; void view.returnToLatest() }
    },
    canReadDirection, prepareDirection, cancelCoverage,
    retryLabel: expiredHistorical ? 'Read current records' : 'Retry',
    retry: () => {
      if (expiredHistorical) {
        const original = view.snapshot?.scope.sources.find(source => source.kind === 'native')
        selectSource(original?.kind === 'native' ? { providerId: original.providerId, nativeSessionId: original.nativeSessionId } : undefined)
      } else void view.retry()
    }, showLatestAutomatically: () => { if (view.held) view.acceptHeld(); else if (!view.error && !view.historical && view.newerAvailable) void navigate('changes') },
    selectRecord: (record: ConversationItemRef, readOptions?: ConversationReadOptions) => {
      intent.current = 'record'; boundary.current = null; cancelCoverage()
      return view.selectRecord(record, readOptions)
    },
    showCurrent: () => {
      binding.current.requested = bindingKey
      cancelCoverage()
      markNavigation('latest')
      const retainedLatest = view.snapshot?.window.navigation.latest && !previousSource && !bindingChanged
      void (!retainedLatest && error && (!staleWindow || previousSource || bindingChanged) ? view.refresh() : view.returnToLatest())
    },
    showCurrentSource: () => selectSource(currentSource), showPreviousSource: () => selectSource(handleSource(reading?.nativeSourceFacts?.nativeConfirmation?.previousNativeHandle)) }
  if (!range) return session
  // Activity presents the range Reader's accepted frame while its live view stays inactive.
  return { ...session, snapshot: range.snapshot, projection: rangeProjection, page: rangeProjection?.historyPage ?? null,
    captured: rangeProjection?.captured.items ?? null, capturedSnapshot: rangeProjection?.captured,
    readActivity: { sourceRead: null, loading: range.loading }, loading: range.loading, issueLoading: range.loading,
    error: range.issue, issue: range.issue ? { kind: 'read' as const, message: range.issue } : null,
    held: Boolean(pendingRange), hasNewer: Boolean(range.snapshot && range.hasMore),
    showLatestAutomatically: admitRange, showCurrent: admitRange, readNewer: () => { void range.read() }, retry: () => { void range.read() },
    readProcessDetail: range.readProcessDetail }
}
