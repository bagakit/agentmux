import { mintObjectId } from '@agentmux/core/object-id'
import { createInputPerformanceRecorder, isTerminalMouseReportPayload, readInputObservation, RENDERER_SESSION_EVENT_TYPES, RENDERER_SURFACE_MODULES, RENDERER_TIMING_KINDS } from '@agentmux/core/control'
import type { RendererSurfaceModule, RendererSurfaceModuleCost } from '@agentmux/core/control'
import type { RendererConsumerCost, RendererOverlayObservation, RendererPerformanceSnapshot, RendererSessionEventType, RendererSlowEvent, RendererTerminalCleanupContext, RendererTerminalCost, RendererTerminalWriteContext, RendererWorkSource, RendererWorkTiming } from '@agentmux/core/control'
import type { DesktopRuntimeEvent } from '../../../shared/contracts'
import { tabSwitchObservation } from './tab-switch-observation'
import { surfaceSwitchObservation } from './surface-switch-observation'

const timing = (): RendererWorkTiming => ({ count: 0, totalMs: 0, maxMs: 0 })
const consumer = (): RendererConsumerCost => ({ checks: 0, changes: 0, commits: 0 })
function add(target: RendererWorkTiming, duration: number) {
  const ms = Math.max(0, duration)
  target.count++; target.totalMs += ms; target.maxMs = Math.max(target.maxMs, ms)
}
const timingKinds = RENDERER_TIMING_KINDS
const SLOW_EVENT_MIN_MS = 50
type TimingKind = typeof timingKinds[number]
const kindCounts = (): Record<TimingKind, number> => Object.fromEntries(timingKinds.map(kind => [kind, 0])) as Record<TimingKind, number>
const epoch = (startMonoMs: number): RendererPerformanceSnapshot['timingEpochs']['current'] => ({
  startMonoMs, endMonoMs: startMonoMs + 10_000,
  timings: Object.fromEntries(timingKinds.map(kind => [kind, timing()])) as Record<TimingKind, RendererWorkTiming>
})
const copyEpoch = (value: ReturnType<typeof epoch>): ReturnType<typeof epoch> => ({
  ...value, timings: Object.fromEntries(timingKinds.map(kind => [kind, { ...value.timings[kind] }])) as ReturnType<typeof epoch>['timings']
})
/** Original protocol fields only. No Session/Run lookup or event payload survives this call. */
export function rendererSessionEventSource(hostId: string, event: DesktopRuntimeEvent): RendererWorkSource {
  const sessionId = event.type === 'agent-session' ? event.session.agentSessionId
    : event.type === 'agent-input' ? event.receipt.key.agentSessionId
    : event.type === 'interaction' ? event.request.agentSessionId
    : 'agentSessionId' in event ? event.agentSessionId ?? null : null
  const runId = event.type === 'agent-session' ? event.session.run?.runId ?? null
    : event.type === 'agent-input' ? event.receipt.key.expectedRun.runId
    : event.type === 'interaction' ? event.request.evidence.run?.runId ?? null
    : 'run' in event ? event.run.runId
    : 'evidence' in event ? event.evidence.run?.runId ?? null : null
  return { hostId, sessionId, runId, regionId: null, instanceId: null }
}
/** No clock, subscription, payload or historical buffer scan on a selector check. */
export function createRendererPerformance(now = () => performance.now(), wall = Date.now, nonce: () => string = () => mintObjectId()) {
  const startedAt = wall()
  const observerId = (() => { try { return readInputObservation({ observerId: nonce(), source: 'user', sequence: 1 })?.observerId ?? null } catch { return null } })()
  const inputDetails = createInputPerformanceRecorder(now, wall)
  const recordingSinceMonoMs = now()
  let currentEpoch = epoch(Math.floor(recordingSinceMonoMs / 10_000) * 10_000)
  let previousEpoch: ReturnType<typeof epoch> | null = null
  const late = kindCounts(), unknown = kindCounts(), slowEventCounts = kindCounts()
  const peaks = (): Record<TimingKind, RendererSlowEvent | null> => Object.fromEntries(timingKinds.map(kind => [kind, null])) as Record<TimingKind, RendererSlowEvent | null>
  let currentPeaks = peaks(), previousPeaks = peaks()
  const slowByKind = Object.fromEntries(timingKinds.map(kind => [kind, [] as RendererPerformanceSnapshot['slowEvents']])) as Record<TimingKind, RendererPerformanceSnapshot['slowEvents']>
  let eventSerial = 0, terminalSerial = 0
  const consumers = { composer: { visible: consumer(), hidden: consumer() }, sessionPane: { visible: consumer(), hidden: consumer() } }
  const surfaceModules = Object.fromEntries(RENDERER_SURFACE_MODULES.map(kind =>
    [kind, { requested: 0, abandoned: 0, loaded: timing(), failed: timing() }])) as Record<RendererSurfaceModule, RendererSurfaceModuleCost>
  const overlay: RendererPerformanceSnapshot['overlay'] = {
    triggers: { initial: 0, demand: 0, mutation: 0, resize: 0, scroll: 0, toggle: 0, font: 0, collect: 0 },
    scheduled: 0, coalesced: 0, candidates: 0, geometryReads: 0, nativeDemandCount: null,
    latestCandidates: null, latestGeometryReads: null, collect: timing()
  }
  const requestCost = () => ({ started: 0, completed: 0, failed: 0, pending: 0, wall: timing() })
  const inputRequests = { user: requestCost(), protocol: requestCost(), paste: requestCost() }
  const sessionEvents = timing()
  const sessionEventTypes = Object.fromEntries(Object.keys(RENDERER_SESSION_EVENT_TYPES).map(kind => [kind, timing()])) as Record<RendererSessionEventType, RendererWorkTiming>
  const terminalWrites = { visible: timing(), hidden: timing(), stringCodeUnits: 0, bytes: 0 }
  const longTasks: RendererPerformanceSnapshot['longTasks'] = { state: 'stopped', reason: null, timing: timing() }
  const inputDelay: RendererPerformanceSnapshot['inputDelay'] = { state: 'stopped', reason: null, durationThresholdMs: 16, timing: timing() }
  const observerCost = { snapshots: timing(), performanceCallbacks: timing() }
  const terminals = new Set<() => RendererTerminalCost>()
  let observer: PerformanceObserver | undefined, inputObserver: PerformanceObserver | undefined, observerOwners = 0, observerGeneration = 0
  // Fixed epochs, not a rolling window: current is partial; the first previous epoch may also have partial coverage.
  function rotate(deliveredAtMonoMs: number): void {
    const startMonoMs = Math.floor(deliveredAtMonoMs / 10_000) * 10_000
    if (startMonoMs <= currentEpoch.startMonoMs) return
    previousPeaks = startMonoMs === currentEpoch.endMonoMs ? currentPeaks : peaks()
    currentPeaks = peaks()
    previousEpoch = startMonoMs === currentEpoch.endMonoMs ? currentEpoch : epoch(startMonoMs - 10_000)
    currentEpoch = epoch(startMonoMs)
  }
  function record(kind: TimingKind, detail: string, durationMs: number, occurrence: number | null, deliveredAtMonoMs: number, terminal: RendererSlowEvent['terminal'] = null, cleanup: RendererSlowEvent['cleanup'] = null, source: RendererWorkSource | null = null): void {
    rotate(deliveredAtMonoMs)
    const occurredAtMonoMs = occurrence !== null && Number.isFinite(occurrence) && occurrence >= recordingSinceMonoMs && occurrence <= deliveredAtMonoMs ? occurrence : null
    if (occurredAtMonoMs === null) unknown[kind]++
    else if (occurredAtMonoMs >= currentEpoch.startMonoMs) add(currentEpoch.timings[kind], durationMs)
    else if (previousEpoch && occurredAtMonoMs >= previousEpoch.startMonoMs) add(previousEpoch.timings[kind], durationMs)
    else late[kind]++
    if (durationMs < SLOW_EVENT_MIN_MS) return
    const records = slowByKind[kind]
    const event: RendererSlowEvent = { id: ++eventSerial, kind, detail, observedAt: wall(), durationMs, occurredAtMonoMs, deliveredAtMonoMs, retainedAs: [], terminal, cleanup, source: source && { ...source } }
    slowEventCounts[kind]++
    if (records.length === 4) records.shift()
    records.push(event)
    const bucket = occurredAtMonoMs === null ? null : occurredAtMonoMs >= currentEpoch.startMonoMs ? currentPeaks
      : previousEpoch && occurredAtMonoMs >= previousEpoch.startMonoMs ? previousPeaks : null
    // Strictly greater preserves the first delivery id when durations tie.
    if (bucket && (!bucket[kind] || durationMs > bucket[kind]!.durationMs)) bucket[kind] = event
  }
  return {
    beginSurfaceModule(kind: RendererSurfaceModule) {
      const cost = surfaceModules[kind]
      cost.requested++
      const started = now()
      return (outcome: 'loaded' | 'failed' | 'abandoned') => {
        if (outcome === 'abandoned') cost.abandoned++
        else add(cost[outcome], now() - started)
      }
    },
    check(kind: keyof typeof consumers, visible: boolean, changed: boolean) {
      const cost = consumers[kind][visible ? 'visible' : 'hidden']
      cost.checks++; if (changed) cost.changes++
    },
    commit(kind: keyof typeof consumers, visible: boolean) { consumers[kind][visible ? 'visible' : 'hidden'].commits++ },
    start: now,
    allocateTerminalInstance: () => ++terminalSerial,
    beginInputRequest(kind: keyof typeof inputRequests, start: number, target: { hostId: string; sessionId: string | null; runId: string },
      data?: string | Uint8Array) {
      const cost = inputRequests[kind]
      cost.started++; cost.pending++
      const parent = observerId ? readInputObservation({ observerId, source: kind, sequence: cost.started }) : null
      const payloadKind = kind === 'user' && data !== undefined && isTerminalMouseReportPayload(data) ? 'mouse' : kind
      const diagnostic = inputDetails.begin({ ...target, kind: payloadKind, bytes: null, parent, stage: 'received' })
      let observing = false, settled = false
      const settle = (ok: boolean) => {
        if (settled) return
        settled = true
        cost.pending--; if (ok) cost.completed++; else cost.failed++
        add(cost.wall, now() - start); diagnostic.settle(ok)
      }
      return { parent: parent ?? undefined, fail: () => settle(false), observe(request: Promise<unknown>) {
        if (observing) return
        observing = true
        void request.then(() => settle(true), () => settle(false))
      } }
    },
    observeOverlay(observation: RendererOverlayObservation) {
      overlay.triggers[observation.reason]++
      if (observation.scheduled) overlay.scheduled++
      if (observation.coalesced) overlay.coalesced++
      overlay.nativeDemandCount = observation.nativeDemandCount
      if (observation.candidateCount !== undefined) {
        overlay.candidates += observation.candidateCount; overlay.latestCandidates = observation.candidateCount
      }
      if (observation.geometryReadCount !== undefined) {
        overlay.geometryReads += observation.geometryReadCount; overlay.latestGeometryReads = observation.geometryReadCount
      }
      if (observation.collectMs !== undefined) add(overlay.collect, observation.collectMs)
    },
    terminalInteraction(detail: 'keydown-dispatch' | 'wheel-dispatch' | 'write-request', duration: number, occurrenceMonoMs: number, source: RendererWorkSource | null = null) {
      const delivered = now()
      record('terminal-interaction', detail, duration, occurrenceMonoMs, delivered, null, null, source)
    },
    // Event type is not a public free-text channel. No prompt/body supplied by a caller is retained.
    sessionEvent(kind: string, start: number, source: RendererWorkSource | null = null) {
      const delivered = now(), elapsed = Math.max(0, delivered - start)
      const type = Object.hasOwn(RENDERER_SESSION_EVENT_TYPES, kind) ? kind as RendererSessionEventType : 'unknown'
      add(sessionEventTypes[type], elapsed)
      add(sessionEvents, elapsed); record('session-event', type, elapsed, start, delivered, null, null, source)
    },
    terminalWrite(visible: boolean, data: string | Uint8Array, start: number,
      owner: Readonly<Omit<RendererTerminalWriteContext, 'regionId' | 'cause'>>,
      regionId: RendererTerminalWriteContext['regionId'], cause: RendererTerminalWriteContext['cause']) {
      const delivered = now(), elapsed = Math.max(0, delivered - start)
      const text = typeof data === 'string'
      const length = text ? data.length : data.byteLength
      add(terminalWrites[visible ? 'visible' : 'hidden'], elapsed)
      if (text) terminalWrites.stringCodeUnits += length
      else terminalWrites.bytes += length
      const terminal = elapsed < SLOW_EVENT_MIN_MS ? null : { ...owner, regionId, cause,
        payload: { unit: text ? 'string-code-units' as const : 'bytes' as const, length } }
      record('terminal-write', visible ? 'visible' : 'hidden', elapsed, start, delivered, terminal)
    },
    terminalCleanup(start: number, context: RendererTerminalCleanupContext) {
      const delivered = now()
      record('terminal-cleanup', context.operation, Math.max(0, delivered - start), start, delivered, null, { ...context })
    },
    registerTerminal(read: () => RendererTerminalCost) {
      terminals.add(read)
      return () => { terminals.delete(read) }
    },
    observeMainThread(Observer = globalThis.PerformanceObserver) {
      observerOwners++
      if (observerOwners === 1) {
        const generation = ++observerGeneration
        if (!Observer?.supportedEntryTypes?.includes('longtask')) {
          longTasks.state = 'unsupported'; longTasks.reason = 'Longtask entries are not supported in this Renderer.'
        }
        else {
          try {
            observer = new Observer(list => {
            if (observerOwners === 0 || generation !== observerGeneration) return
            const start = now()
            for (const entry of list.getEntries()) {
              add(longTasks.timing, entry.duration); record('long-task', 'renderer-main-thread', entry.duration, entry.startTime, start)
            }
            add(observerCost.performanceCallbacks, now() - start)
          })
            observer.observe({ type: 'longtask' }); longTasks.state = 'observing'; longTasks.reason = null
          } catch (error) {
            observer?.disconnect(); observer = undefined; longTasks.state = 'unavailable'
            longTasks.reason = String(error).slice(0, 4096)
          }
        }
        if (!Observer?.supportedEntryTypes?.includes('event')) {
          inputDelay.state = 'unsupported'; inputDelay.reason = 'Event Timing entries are not supported in this Renderer.'
        } else {
          try {
            inputObserver = new Observer(list => {
              if (observerOwners === 0 || generation !== observerGeneration) return
              const start = now()
              for (const entry of list.getEntries()) {
                const event = entry as PerformanceEventTiming
                // Only Event Timing latency; never event names, target, keys or input text.
                const delay = event.processingStart - event.startTime
                if (!Number.isFinite(delay) || delay < 0) continue
                add(inputDelay.timing, delay); record('input-delay', 'event-timing', delay, event.startTime, start)
              }
              add(observerCost.performanceCallbacks, now() - start)
            })
            inputObserver.observe({ type: 'event', durationThreshold: 16 } as PerformanceObserverInit)
            inputDelay.state = 'observing'; inputDelay.reason = null
          } catch (error) {
            inputObserver?.disconnect(); inputObserver = undefined; inputDelay.state = 'unavailable'
            inputDelay.reason = String(error).slice(0, 4096)
          }
        }
      }
      let released = false
      return () => {
        if (released) return
        released = true
        if (--observerOwners === 0) {
          observerGeneration++
          observer?.disconnect(); observer = undefined
          inputObserver?.disconnect(); inputObserver = undefined
          if (inputDelay.state === 'observing') inputDelay.state = 'stopped'
          if (longTasks.state === 'observing') longTasks.state = 'stopped'
        }
      }
    },
    snapshot(): RendererPerformanceSnapshot {
      const start = now(), current: RendererTerminalCost[] = []
      rotate(start)
      let attempted = 0, unavailableTerminals = 0
      for (const read of terminals) {
        if (attempted === 64) break
        attempted++
        try { current.push(read()) } catch { unavailableTerminals++ }
      }
      // All returned objects are detached facts; consumers cannot mutate the recorder.
      const slowEvents = timingKinds.flatMap(kind => {
        const latest = slowByKind[kind], retained = [...latest]
        for (const peak of [currentPeaks[kind], previousPeaks[kind]]) if (peak && !retained.includes(peak)) retained.push(peak)
        return retained.map(event => ({ ...event,
          retainedAs: [...(latest.includes(event) ? ['latest' as const] : []), ...(currentPeaks[kind] === event ? ['current-peak' as const] : []), ...(previousPeaks[kind] === event ? ['previous-peak' as const] : [])],
          terminal: event.terminal && { ...event.terminal, payload: { ...event.terminal.payload } },
          cleanup: event.cleanup && { ...event.cleanup },
          source: event.source && { ...event.source }
        }))
      }).sort((a, b) => a.id - b.id)
      const value: RendererPerformanceSnapshot = {
        startedAt, observedAt: wall(), recording: 'bounded-lifetime', selectorTiming: 'counts-only', writeTiming: 'parser-callback-wall',
        consumers: { composer: { visible: { ...consumers.composer.visible }, hidden: { ...consumers.composer.hidden } },
          sessionPane: { visible: { ...consumers.sessionPane.visible }, hidden: { ...consumers.sessionPane.hidden } } },
        inputRequests: { user: { ...inputRequests.user, wall: { ...inputRequests.user.wall } }, protocol: { ...inputRequests.protocol, wall: { ...inputRequests.protocol.wall } }, paste: { ...inputRequests.paste, wall: { ...inputRequests.paste.wall } } },
        surfaceModules: Object.fromEntries(RENDERER_SURFACE_MODULES.map(kind => {
          const { requested, abandoned, loaded, failed } = surfaceModules[kind]
          return [kind, { requested, abandoned, loaded: { ...loaded }, failed: { ...failed } }]
        })) as Record<RendererSurfaceModule, RendererSurfaceModuleCost>,
        inputRequestDetails: inputDetails.snapshot(),
        overlay: { ...overlay, triggers: { ...overlay.triggers }, collect: { ...overlay.collect } },
        sessionEvents: { ...sessionEvents, byType: Object.fromEntries(Object.entries(sessionEventTypes).map(([kind, value]) => [kind, { ...value }])) as Record<RendererSessionEventType, RendererWorkTiming> },
        terminalWrites: { ...terminalWrites, visible: { ...terminalWrites.visible }, hidden: { ...terminalWrites.hidden } },
        inputDelay: { ...inputDelay, timing: { ...inputDelay.timing } },
        longTasks: { ...longTasks, timing: { ...longTasks.timing } }, terminals: current, omittedTerminals: terminals.size - attempted, unavailableTerminals,
        slowEvents,
        slowEventsOmitted: Object.fromEntries(timingKinds.map(kind => [kind, slowEventCounts[kind] - slowEvents.filter(event => event.kind === kind).length])) as Record<TimingKind, number>,
        timingEpochs: { durationMs: 10_000, basis: 'monotonic-occurrence-start', recordingSinceMonoMs, observedMonoMs: start,
          current: copyEpoch(currentEpoch), previous: previousEpoch && copyEpoch(previousEpoch), late: { ...late }, unknown: { ...unknown } },
        tabSwitches: tabSwitchObservation.snapshot(), tabSwitchesOmitted: tabSwitchObservation.omitted(),
        surfaceSwitches: surfaceSwitchObservation.snapshot(), surfaceSwitchesOmitted: surfaceSwitchObservation.omitted(),
        observerCost: { snapshots: { ...observerCost.snapshots }, performanceCallbacks: { ...observerCost.performanceCallbacks } }
      }
      add(observerCost.snapshots, now() - start)
      value.observerCost.snapshots = { ...observerCost.snapshots }
      return value
    }
  }
}
export const rendererPerformance = createRendererPerformance()
