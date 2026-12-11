import { fixtureEpoch as _batchFixtureEpoch } from "../../../../test/fixture-values.mjs"
import { createInputPerformanceRecorder } from '../../src/performance-diagnostics.js'
import type { RendererPerformanceSnapshot, RendererTerminalWriteContext } from '../../src/metrics.js'
import { RENDERER_SESSION_EVENT_TYPES, RENDERER_SURFACE_MODULES, RENDERER_TIMING_KINDS, type RendererTerminalCost } from '../../src/renderer-performance.js'
export function performanceFixture(): RendererPerformanceSnapshot {
  const timing = () => ({ count: 0, totalMs: 0, maxMs: 0 })
  const kinds = RENDERER_TIMING_KINDS
  const kindCounts = () => Object.fromEntries(kinds.map(kind => [kind, 0])) as Record<typeof kinds[number], number>
  const kindTiming = () => Object.fromEntries(kinds.map(kind => [kind, timing()])) as Record<typeof kinds[number], ReturnType<typeof timing>>
  const consumer = () => ({ checks: 0, changes: 0, commits: 0 })
  const visibility = () => ({ visible: consumer(), hidden: consumer() })
  return { startedAt: _batchFixtureEpoch(0, 0, 1), observedAt: _batchFixtureEpoch(0, 0, 2), recording: 'bounded-lifetime', selectorTiming: 'counts-only', writeTiming: 'parser-callback-wall',
    consumers: { composer: visibility(), sessionPane: visibility() }, sessionEvents: { ...timing(),
      byType: Object.fromEntries(Object.keys(RENDERER_SESSION_EVENT_TYPES).map(kind => [kind, timing()])) as RendererPerformanceSnapshot['sessionEvents']['byType'] },
    inputRequestDetails: createInputPerformanceRecorder().snapshot(),
    surfaceModules: Object.fromEntries(RENDERER_SURFACE_MODULES.map(kind =>
      [kind, { requested: 0, abandoned: 0, loaded: timing(), failed: timing() }])) as NonNullable<RendererPerformanceSnapshot['surfaceModules']>,
    inputRequests: { user: { started: 0, completed: 0, failed: 0, pending: 0, wall: timing() }, protocol: { started: 0, completed: 0, failed: 0, pending: 0, wall: timing() }, paste: { started: 0, completed: 0, failed: 0, pending: 0, wall: timing() } },
    overlay: { triggers: { initial: 0, demand: 0, mutation: 0, resize: 0, scroll: 0, toggle: 0, font: 0, collect: 0 }, scheduled: 0, coalesced: 0, candidates: 0, geometryReads: 0, nativeDemandCount: null, latestCandidates: null, latestGeometryReads: null, collect: timing() },
    terminalWrites: { visible: timing(), hidden: timing(), bytes: 0, stringCodeUnits: 0 },
    inputDelay: { state: 'unsupported', reason: 'unsupported in fixture', durationThresholdMs: 16, timing: timing() },
    longTasks: { state: 'unsupported', reason: 'unsupported in fixture', timing: timing() }, terminals: [], omittedTerminals: 0, unavailableTerminals: 0, tabSwitches: [], tabSwitchesOmitted: 0, surfaceSwitches: [], surfaceSwitchesOmitted: 0, slowEvents: [], slowEventsOmitted: kindCounts(),
    timingEpochs: { durationMs: 10000, basis: 'monotonic-occurrence-start', recordingSinceMonoMs: 0, observedMonoMs: 0,
      current: { startMonoMs: 0, endMonoMs: 10000, timings: kindTiming() }, previous: null, late: kindCounts(), unknown: kindCounts() },
    observerCost: { snapshots: timing(), performanceCallbacks: timing() } }
}

export function terminalWriteArgsFixture(overrides: Partial<RendererTerminalWriteContext> = {}) {
  const { regionId, cause, ...owner }: RendererTerminalWriteContext = {
    hostId: 'local', sessionId: 'fixture-session', runId: 'fixture-run', instanceId: 1,
    regionId: 'fixture-region', cause: 'history', ...overrides
  }
  return [owner, regionId, cause] as const
}

export function terminalCostFixture(instanceId: number): RendererTerminalCost {
  const timing = () => ({ count: 0, totalMs: 0, maxMs: 0 })
  const write = () => ({ started: 0, completed: 0, bytes: 0, stringCodeUnits: 0, callbackWall: timing() })
  return { hostId: `host-${instanceId}`, sessionId: `session-${instanceId}`, runId: `run-${instanceId}`, regionId: `region-${instanceId}`, instanceId,
    writes: { live: write(), history: write(), checkpoint: write() }, renderCallbacks: 0,
    liveDelivery: { events: 0, bytes: 0, peakQueuedBytes: 0, peakQueuedItems: 0, evictedBytes: 0, queueWait: timing(), compose: timing() },
    visible: true, visibleSinceAt: 1, readySinceAt: null, revealed: false, liveReady: false, acceptsInput: false, replaying: true,
    inFlightWrites: 0, queuedItems: 0, queuedBytes: 0, pendingItems: 0, pendingBytes: 0, cols: 80, rows: 24, normalLines: 24, alternateLines: 24,
    interaction: { observedSinceAt: 1, keydown: { count: 0, unknownDelayCount: 0, delay: timing() },
      wheel: { count: 0, unknownDelayCount: 0, delay: timing() },
      writeRequests: { started: 0, completed: 0, failed: 0, pending: 0, wall: timing(), lastStartedAt: null, lastSettledAt: null }, lastEvent: null } }
}
