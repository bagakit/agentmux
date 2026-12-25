export * from './v8-profile-analysis.js'
export * from './renderer-allocations.js'
export * from './renderer-heap-snapshot.js'
import type { RendererHeapSnapshotInput, RendererHeapSnapshotResult, RendererHeapSnapshotInspectInput, RendererHeapSnapshotInspection } from './renderer-heap-snapshot.js'
export * from './renderer-performance-scene.js'
import type { RendererAllocationsInput, RendererAllocationsResult } from './renderer-allocations.js'
import type { RendererSceneCaptureInput, RendererSceneCaptureResult, RendererSceneInspectInput, RendererSceneInspection } from './renderer-performance-scene.js'
import { parseRuntimeResources } from './runtime-observation-codec.js'
export * from './v8-profile.js'
export * from './renderer-v8-profile.js'
export * from './renderer-trace.js'
export * from './renderer-memory.js'
export * from './renderer-worker-memory.js'
export * from './renderer-cache.js'
import type { RendererCacheInput, RendererCacheResult } from './renderer-cache.js'
export * from './renderer-animations.js'
export * from './app-memory-evidence.js'
import type { StorageObservation } from './storage-observation.js'
import type { AppMemoryEvidence } from './app-memory-evidence.js'
import type { RendererAnimationsInput, RendererAnimationsResult } from './renderer-animations.js'
import type { RendererMemoryInput, RendererMemoryResult } from './renderer-memory.js'
import type { RendererWorkerMemoryInput, RendererWorkerMemoryResult } from './renderer-worker-memory.js'
import type { RendererTraceInput, RendererTraceResult } from './renderer-trace.js'
import type { RendererV8ProfileInput, RendererV8ProfileResult } from './renderer-v8-profile.js'
import { readInputObservation, INPUT_LOCAL_PHASES, INPUT_PERFORMANCE_STAGES, INPUT_PERFORMANCE_WORK } from './performance-diagnostics.js'
import type { ClientPerformanceDiagnostics, InputPerformanceSnapshot } from './performance-diagnostics.js'
import { RENDERER_SESSION_EVENT_TYPES, RENDERER_SURFACE_MODULES, RENDERER_TIMING_KINDS, type RendererPerformanceSnapshot } from './renderer-performance.js'
export * from './renderer-performance.js'
import { AgentMuxError } from './errors.js'
import type { AgentMuxRuntimeResourceSnapshot } from './types.js'
import type { RuntimeStorageUsage } from './runtime-storage-usage.js'

export type RendererResourceOwnerCounts = {
  monacoEditors: number | null; monacoModels: number | null; documents: number
  runtimeSubscriptions: number; terminalViews: number; terminalAddons: number; terminalListeners: number
}
/** Disjoint Run descendants in one process sample. CPU is the current ps reading. */
export type RunToolGroup = {
  name: string; instances: number; processCount: number; rssKib: number; cpuPercent: number
  oldestAgeSeconds: number | null; repeatParentPid: number | null
  growth: { rssKib: number; samples: number } | null
}
export type RunUsage = {
  runId: string; hostId: string; rootPid: number; processCount: number | null
  cpuPercent: number | null; rssKib: number | null; rootRssKib: number | null
  descendantsRssKib: number | null; descendantProcessCount: number | null
  /** Absent when tool identity is unavailable. */
  tools?: { groups: RunToolGroup[]; omittedGroups: number }
}
/** Totals of the same claimed PID batch; availability and observation time belong to process. */
export type RunUsageTotals = {
  coverage: { trackedRuns: number; observedRoots: number; missingRoots: number }
  processCount: number | null; cpuPercent: number | null; rssKib: number | null
  /** Previously attributed tools outside the current Run trees, excluded from all totals. */
  detachedTools?: { items: { runId: string; hostId: string; name: string; pid: number; rssKib: number }[]; omitted: number }
}
export type AppProcessRole = 'main' | 'renderer' | 'browser' | 'gpu' | 'utility' | 'other'
export type AppUsageGroup = { role: AppProcessRole; processCount: number; cpuPercent: number | null; rssKib: number }
export type AppProcessType = string
/** Latest cumulative-counter interval, distinct from the group's 10s reading peak. */
export type AppUsageProcess = {
  pid: number; creationTime: number; role: AppProcessRole; type: AppProcessType
  cpuPercent: number | null; intervalMs: number | null; rssKib: number
}
export type AppUsage = {
  processCount: number | null; cpuPercent: number | null; rssKib: number | null
  groups: AppUsageGroup[]; processes: AppUsageProcess[]; omittedProcesses: number; logicalCpuCount: number | null; unavailable: string | null
}
export type MainResourceOwnerCounts = {
  sessionAttachmentOwners: number; sessionAttachmentLeases: number; fileWatchers: number
  browserViews: number; releasedBrowserViews: number
}
export type RuntimeUsage = {
  hostId: string; resources: AgentMuxRuntimeResourceSnapshot | null; unavailable: string | null
  process: { cpuPercent: null; rssKib: null; unavailable: string }
  runtimeStorage: RuntimeStorageUsage | null; runtimeStorageUnavailable: string | null
  runtimeStorageObservedAt: number | null
}
export type MetricsSource<T> = {
  state: 'pending' | 'available' | 'stale' | 'unavailable'
  observedAt: number | null; lastSuccessAt: number | null; reason: string | null; data: T | null
}
export type MetricsWindow = { windowId: number; webContentsId: number; generation: number }
export type RendererProcessIdentity = { pid: number | null; creationTime: number | null }
export type RendererMemoryObservation = {
  sampledAt: number; scope: 'renderer-v8-isolate'
  heap: { usedHeapKib: number; totalHeapKib: number; physicalHeapKib: number; heapLimitKib: number } | null
  unavailable: string | null
}
export type RendererMemorySnapshot = { process: RendererProcessIdentity; memory: RendererMemoryObservation }
export type MetricsRenderer = RendererMemorySnapshot & { window: MetricsWindow; counts: RendererResourceOwnerCounts; performance: RendererPerformanceSnapshot }
export type MetricsRendererRequest = { operation: 'metrics.renderer'; requestId: string; window: MetricsWindow }
export type MetricsRendererResult = MetricsRenderer & { operation: 'metrics.renderer'; observedAt: number }
export type MetricsObservation = {
  schema: 'agentmux.metrics.v1'; observedAt: number
  scope: { kind: 'unix-host'; hostId: 'local'; hostname: string; mainPid: number }
  window: MetricsWindow | null
  units: { cpu: 'percent'; cpuBasis: 'one-logical-core'; rss: 'KiB'; storage: 'bytes'; cpuAggregate: '10s-reading-peak'; rssAggregate: 'latest' }
  process: MetricsSource<RunUsage[]>; runTotals: RunUsageTotals | null; app: MetricsSource<AppUsage>
  runtime: MetricsSource<RuntimeUsage[]>; main: MetricsSource<MainResourceOwnerCounts>
  diagnostics: MetricsSource<PerformanceDiagnostics>
  renderer: MetricsSource<MetricsRenderer>
}
export type PerformanceDiagnostics = {
  host: HostResourceSnapshot
  main: ClientPerformanceDiagnostics
  hosts: { hostId: string; data: ClientPerformanceDiagnostics | null; unavailable: string | null }[]
  omittedHosts: number
  storage: { location: 'main-user-home-volume'; availableBytes: number; totalBytes: number } | null
  storageUnavailable: string | null
  eventLoop: { resolutionMs: 20; generation: number; count: number; meanMs: number | null; maxMs: number | null }
}
/** Local machine facts. CPU capacity and interface traffic are not attributable to an Agent. */
export type HostMetric<T> = { observedAt: number | null; data: T | null; unavailable: string | null }
export type HostNetworkInterface = {
  name: string; linkId: number; receivedBytes: number; sentBytes: number
  receiveBytesPerSecond: number | null; sendBytesPerSecond: number | null
  intervalMs: number | null; unavailable: string | null
}
export type HostResourceSnapshot = {
  cpu: HostMetric<{ basis: 'whole-host-capacity'; percent: number | null; intervalMs: number | null; logicalCpuCount: number; unavailable: string | null }>
  memory: HostMetric<{ source: 'node-os'; totalBytes: number; freeBytes: number }>
  swap: HostMetric<{ source: 'darwin-sysctl'; usedBytes: number; totalBytes: number }>
  pressure: HostMetric<{ source: 'darwin-sysctl'; level: 'normal' | 'warning' | 'critical' }>
  network: HostMetric<{ source: 'darwin-netstat-link'; interfaces: HostNetworkInterface[] }>
}
export type MetricsSubscription = { dispose(): void }
/** The host owns observation. Core only frames, validates and releases consumption. */
export interface AgentMuxMetricsPort {
  inspectCache?(input: RendererCacheInput, signal?: AbortSignal): Promise<RendererCacheResult>
  reclaimCache?(input: RendererCacheInput, signal?: AbortSignal): Promise<RendererCacheResult>
  inspectStorage?(input: { refresh?: boolean }, signal?: AbortSignal): Promise<StorageObservation>
  inspectAppMemory?(): Promise<AppMemoryEvidence>
  captureHeapSnapshot?(input: RendererHeapSnapshotInput, signal?: AbortSignal): Promise<RendererHeapSnapshotResult>
  inspectHeapSnapshot?(input: RendererHeapSnapshotInspectInput, signal?: AbortSignal): Promise<RendererHeapSnapshotInspection>
  inspectAnimations?(input: RendererAnimationsInput, signal?: AbortSignal): Promise<RendererAnimationsResult>
  captureAllocations?(input: RendererAllocationsInput, signal?: AbortSignal): Promise<RendererAllocationsResult>
  captureScene?(input: RendererSceneCaptureInput, signal?: AbortSignal): Promise<RendererSceneCaptureResult>
  inspectScene?(input: RendererSceneInspectInput, signal?: AbortSignal): Promise<RendererSceneInspection>
  inspectMemory?(input: RendererMemoryInput, signal?: AbortSignal): Promise<RendererMemoryResult>
  inspectWorkers?(input: RendererWorkerMemoryInput, signal?: AbortSignal): Promise<RendererWorkerMemoryResult>
  captureTrace?(input: RendererTraceInput, signal?: AbortSignal): Promise<RendererTraceResult>
  captureProfile?(input: RendererV8ProfileInput, signal?: AbortSignal): Promise<RendererV8ProfileResult>
  subscribe(onSnapshot: (value: MetricsObservation) => void, onEnd: (error?: Error) => void,
    signal: AbortSignal): Promise<MetricsSubscription>
}

type Parser = (value: unknown) => void
function invalid(): never { throw new AgentMuxError('Metrics observation is invalid.', 'CONTROL_PROTOCOL_ERROR') }
const number: Parser = v => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) invalid() }
const count: Parser = v => { number(v); if (!Number.isSafeInteger(v)) invalid() }
const text: Parser = v => { if (typeof v !== 'string' || v.length > 4096) invalid() }
const identity: Parser = v => { text(v); if (!(v as string).trim() || /[\0\r\n]/u.test(v as string)) invalid() }
const nullable = (p: Parser): Parser => v => { if (v !== null) p(v) }
const literal = (expected: unknown): Parser => v => { if (v !== expected) invalid() }
const record = (fields: Record<string, Parser>, optional: readonly string[] = []): Parser => {
  const entries = Object.entries(fields)
  return v => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) invalid()
    const prototype = Object.getPrototypeOf(v)
    if (prototype !== Object.prototype && prototype !== null) invalid()
    let remaining = Reflect.ownKeys(v).length
    for (const [key, parse] of entries) {
      const descriptor = Object.getOwnPropertyDescriptor(v, key)
      if (!descriptor && optional.includes(key)) continue
      if (!descriptor?.enumerable || !('value' in descriptor)) invalid()
      parse(descriptor.value)
      remaining--
    }
    if (remaining !== 0) invalid()
  }
}
const boundedArray = (max: number, parse: Parser): Parser => v => {
  if (!Array.isArray(v) || Object.getPrototypeOf(v) !== Array.prototype || v.length > max ||
    Reflect.ownKeys(v).length !== v.length + 1) invalid()
  for (let index = 0; index < v.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(v, String(index))
    if (!descriptor?.enumerable || !('value' in descriptor)) invalid()
    parse(descriptor.value)
  }
}
const array = (parse: Parser): Parser => boundedArray(4096, parse)
const windowParser = record({ windowId: count, webContentsId: count, generation: count })
const countsParser = record({ monacoEditors: nullable(count), monacoModels: nullable(count), documents: count,
  runtimeSubscriptions: count, terminalViews: count, terminalAddons: count, terminalListeners: count })
const boolean: Parser = v => { if (typeof v !== 'boolean') invalid() }
const timingParser = record({ count, totalMs: number, maxMs: number })
const terminalWriteCostParser = record({ started: count, completed: count, bytes: count,
  stringCodeUnits: count, callbackWall: timingParser })
const terminalInteractionParser = record({ observedSinceAt: number,
  keydown: record({ count, unknownDelayCount: count, delay: timingParser }),
  wheel: record({ count, unknownDelayCount: count, delay: timingParser }),
  writeRequests: record({ started: count, completed: count, failed: count, pending: count, wall: timingParser,
    lastStartedAt: nullable(number), lastSettledAt: nullable(number) }),
  lastEvent: nullable(record({ kind: v => { if (!['keydown', 'wheel'].includes(v as string)) invalid() },
    observedAt: number, delayMs: nullable(number), visible: boolean, liveReady: boolean, acceptsInput: boolean, readOnly: boolean,
    buffer: v => { if (!['normal', 'alternate'].includes(v as string)) invalid() }, mouseTrackingMode: identity })) })
const inputParentParser: Parser = value => { if (!readInputObservation(value)) invalid() }
const inputPhasesParser = record({
  ...Object.fromEntries(INPUT_PERFORMANCE_STAGES.map(key => [key, nullable(number)])),
  ...Object.fromEntries(INPUT_LOCAL_PHASES.map(key => [key, number]))
}, INPUT_LOCAL_PHASES)
const inputStageParser: Parser = v => { if (!(INPUT_PERFORMANCE_STAGES as readonly unknown[]).includes(v)) invalid() }
const inputWorkParser = nullable((v: unknown) => { if (!(INPUT_PERFORMANCE_WORK as readonly unknown[]).includes(v)) invalid() })
const inputKindParser: Parser = v => { if (!['user','mouse','protocol','paste','semantic','terminal'].includes(v as string)) invalid() }
const inputBlockerParser = nullable(record({ id: count, sessionId: nullable(identity), runId: identity, kind: inputKindParser, work: inputWorkParser, stage: inputStageParser }))
const inputEntryParser = record({ id: count, sessionId: nullable(identity), runId: identity,
  work: inputWorkParser, blockedBy: inputBlockerParser, serviceMs: nullable(number),
  hostId: nullable(identity), ownerInstanceId: nullable(identity), sender: nullable(record({ webContentsId: count, window: nullable(windowParser) })),
  parent: nullable(inputParentParser), parentMatch: v => { if (!['absent','unique','ambiguous','unknown-omitted'].includes(v as string)) invalid() }, phases: inputPhasesParser,
  kind: inputKindParser, bytes: nullable(count),
  enqueuedAt: number, stage: inputStageParser,
  stageMs: number, totalMs: number, result: v => { if (!['pending','completed','failed'].includes(v as string)) invalid() } })
const inputPerformanceParser = record({ startedAt: number, started: count, completed: count, failed: count, pending: count,
  kinds: record({ user: count, mouse: count, protocol: count, paste: count, semantic: count, terminal: count }),
  queueWait: timingParser, currentRun: timingParser, operation: timingParser, nativeInput: timingParser,
  active: boundedArray(64, inputEntryParser), omittedActive: count, recent: boundedArray(32, inputEntryParser), omittedRecent: count, slowest: boundedArray(8, inputEntryParser), oldestPendingMs: nullable(number) })
const clientPerformanceParser = record({ processId: count, observedAt: number, input: inputPerformanceParser,
  carrier: record({ encoded: timingParser, decodedFrames: timingParser, decodedValues: timingParser,
    encodedBytes: count, encodedFrames: count, decodedBytes: count, rejected: count }) })
/** Validate one source before combining it with independent local and Host facts. */
export function parseClientPerformanceDiagnostics(value: unknown): ClientPerformanceDiagnostics {
  clientPerformanceParser(value)
  return value as ClientPerformanceDiagnostics
}
const positive: Parser = value => { number(value); if (value === 0) invalid() }
const hostMetric = (data: Parser): Parser => record({ observedAt: nullable(number), data: nullable(data), unavailable: nullable(text) })
const hostResourceParser = record({
  cpu: hostMetric(record({ basis: literal('whole-host-capacity'), percent: nullable(value => { number(value); if ((value as number) > 100) invalid() }),
    intervalMs: nullable(positive), logicalCpuCount: value => { count(value); positive(value) }, unavailable: nullable(text) })),
  memory: hostMetric(record({ source: literal('node-os'), totalBytes: count, freeBytes: count })),
  swap: hostMetric(record({ source: literal('darwin-sysctl'), usedBytes: count, totalBytes: count })),
  pressure: hostMetric(record({ source: literal('darwin-sysctl'), level: value => { if (!['normal', 'warning', 'critical'].includes(value as string)) invalid() } })),
  network: hostMetric(record({ source: literal('darwin-netstat-link'), interfaces: array(record({ name: identity, linkId: count,
    receivedBytes: count, sentBytes: count, receiveBytesPerSecond: nullable(number), sendBytesPerSecond: nullable(number),
    intervalMs: nullable(positive), unavailable: nullable(text) })) }))
})
/** Validate local Host facts before composing them with unrelated diagnostic owners. */
export function parseHostResourceSnapshot(value: unknown): HostResourceSnapshot {
  hostResourceParser(value)
  return value as HostResourceSnapshot
}
const diagnosticsParser = record({ main: clientPerformanceParser, host: hostResourceParser,
  hosts: boundedArray(64, record({ hostId: identity, data: nullable(clientPerformanceParser), unavailable: nullable(text) })),
  omittedHosts: count, storage: nullable(record({ location: literal('main-user-home-volume'), availableBytes: count, totalBytes: count })), storageUnavailable: nullable(text), eventLoop: record({ resolutionMs: literal(20), generation: count, count, meanMs: nullable(number), maxMs: nullable(number) }) })
const consumerParser = record({ checks: count, changes: count, commits: count })
const visibilityParser = record({ visible: consumerParser, hidden: consumerParser })
const tabSwitchParser = record({ id: count,
  source: v => { if (!['tab-click', 'focus-card-click'].includes(v as string)) invalid() },
  elapsedMs: number, pendingStage: nullable(v => { if (!['selection', 'placement', 'terminal', 'frame', 'input-gate'].includes(v as string)) invalid() }),
  target: record({ displayWorkspaceId: identity, groupId: identity, tabId: identity, regionId: identity, presentationId: identity }),
  handlerAt: number, eventAtMonoMs: nullable(number), handlerStartMonoMs: number,
  actionEndedMs: nullable(number), actionResult: nullable(v => { if (!['returned', 'threw'].includes(v as string)) invalid() }),
  selectedSource: nullable(v => { if (!['already-selected-handler', 'layout-effect', 'selection-owner'].includes(v as string)) invalid() }),
  inputDelayMs: nullable(number), selectedMs: nullable(number), placedMs: nullable(number),
  terminalVisibleMs: nullable(number), terminalMs: nullable(number), inputReadyMs: nullable(number), frameMs: nullable(number),
  state: v => { if (!['pending', 'observed', 'superseded'].includes(v as string)) invalid() },
  mode: v => { if (!['unknown', 'terminal', 'activity', 'other'].includes(v as string)) invalid() },
  terminal: nullable(record({ sessionId: identity, runId: identity, readySinceAt: nullable(number),
    visible: boolean, revealed: boolean, liveReady: boolean, acceptsInput: boolean, readOnly: boolean, replaying: boolean })) })
const surfaceSwitchParser = record({ id: count, source: literal('footer-click'),
  from: v => { if (!['space', 'focus', 'goals', 'survey', 'recall', 'human-context'].includes(v as string)) invalid() },
  to: v => { if (!['space', 'focus', 'goals', 'survey', 'recall', 'human-context'].includes(v as string)) invalid() },
  handlerAt: number, handlerStartMonoMs: number, eventAtMonoMs: nullable(number), inputDelayMs: nullable(number),
  actionEndedMs: nullable(number), actionResult: nullable(v => { if (!['returned', 'threw'].includes(v as string)) invalid() }),
  selectedMs: nullable(number), selectedSource: nullable(v => { if (!['layout-effect', 'already-committed-handler'].includes(v as string)) invalid() }),
  frameMs: nullable(number), elapsedMs: number,
  pendingStage: nullable(v => { if (!['selection', 'presentation', 'frame'].includes(v as string)) invalid() }),
  state: v => { if (!['pending', 'observed', 'superseded'].includes(v as string)) invalid() } })
const timingKinds = RENDERER_TIMING_KINDS
const timingKind: Parser = v => { if (!timingKinds.includes(v as typeof timingKinds[number])) invalid() }
const timingKindRecord = (parse: Parser): Parser => record(Object.fromEntries(timingKinds.map(kind => [kind, parse])))
const timingEpochParser = record({ startMonoMs: number, endMonoMs: number, timings: timingKindRecord(timingParser) })
const retentionFlags = ['latest', 'current-peak', 'previous-peak'] as const
const retentionParser: Parser = value => {
  boundedArray(3, v => { if (!retentionFlags.includes(v as typeof retentionFlags[number])) invalid() })(value)
  if ((value as unknown[]).length === 0 || new Set(value as unknown[]).size !== (value as unknown[]).length) invalid()
}
const slowEventParser = record({ id: count, kind: timingKind, detail: text, observedAt: number, durationMs: number,
  occurredAtMonoMs: nullable(number), deliveredAtMonoMs: number, retainedAs: retentionParser,
  terminal: nullable(record({ hostId: identity, sessionId: identity, runId: identity, regionId: nullable(identity), instanceId: count,
    cause: v => { if (!['live', 'history', 'checkpoint'].includes(v as string)) invalid() },
    payload: record({ unit: v => { if (!['bytes', 'string-code-units'].includes(v as string)) invalid() }, length: count }) })),
  cleanup: nullable(record({ hostId: identity, sessionId: identity, runId: identity, regionId: nullable(identity), instanceId: count,
    operation: v => { if (!['webgl-dispose', 'xterm-dispose'].includes(v as string)) invalid() },
    outcome: v => { if (!['returned', 'threw'].includes(v as string)) invalid() } })),
  source: nullable(record({ hostId: identity, sessionId: nullable(identity), runId: nullable(identity),
    regionId: nullable(identity), instanceId: nullable(count) })) })
const slowEventsParser: Parser = value => {
  boundedArray(6 * timingKinds.length, slowEventParser)(value)
  const events = value as RendererPerformanceSnapshot['slowEvents']
  if (new Set(events.map(event => event.id)).size !== events.length) invalid()
  for (const kind of timingKinds) {
    const records = events.filter(event => event.kind === kind)
    if (records.length > 6) invalid()
    for (const flag of retentionFlags) if (records.filter(event => event.retainedAs.includes(flag)).length > (flag === 'latest' ? 4 : 1)) invalid()
  }
  for (const event of events) {
    if ((event.kind === 'terminal-write') !== (event.terminal !== null)) invalid()
    if ((event.kind === 'terminal-cleanup') !== (event.cleanup !== null)) invalid()
    if (event.kind === 'session-event' && !Object.hasOwn(RENDERER_SESSION_EVENT_TYPES, event.detail)) invalid()
    if (event.source !== null) {
      if (event.kind === 'session-event') {
        if (event.source.regionId !== null || event.source.instanceId !== null) invalid()
      } else if (event.kind === 'terminal-interaction') {
        if (event.source.sessionId === null || event.source.runId === null || event.source.instanceId === null) invalid()
      } else invalid()
    }
  }
}
const performanceParser = record({ startedAt: number, observedAt: number, recording: literal('bounded-lifetime'),
  selectorTiming: literal('counts-only'), writeTiming: literal('parser-callback-wall'),
  consumers: record({ composer: visibilityParser, sessionPane: visibilityParser }),
  surfaceModules: record(Object.fromEntries(RENDERER_SURFACE_MODULES.map(kind => [kind, record({
    requested: count, abandoned: count, loaded: timingParser, failed: timingParser
  })])), ['human-context']),
  sessionEvents: record({ count, totalMs: number, maxMs: number,
    byType: record(Object.fromEntries(Object.keys(RENDERER_SESSION_EVENT_TYPES).map(kind => [kind, timingParser]))) }),
  inputRequestDetails: inputPerformanceParser,
  inputRequests: record(Object.fromEntries(['user', 'protocol', 'paste'].map(kind => [kind, record({ started: count, completed: count, failed: count, pending: count, wall: timingParser })]))),
  overlay: record({ triggers: record({ initial: count, demand: count, mutation: count, resize: count, scroll: count, toggle: count, font: count, collect: count }),
    scheduled: count, coalesced: count, candidates: count, geometryReads: count, nativeDemandCount: nullable(count),
    latestCandidates: nullable(count), latestGeometryReads: nullable(count), collect: timingParser }),
  terminalWrites: record({ visible: timingParser, hidden: timingParser, stringCodeUnits: count, bytes: count }),
  inputDelay: record({ state: v => { if (!['observing','unsupported','stopped','unavailable'].includes(v as string)) invalid() },
    reason: nullable(text), durationThresholdMs: literal(16), timing: timingParser }),
  longTasks: record({ state: v => { if (!['observing','unsupported','stopped','unavailable'].includes(v as string)) invalid() }, reason: nullable(text), timing: timingParser }),
  terminals: boundedArray(64, record({ hostId: identity, sessionId: identity, runId: identity, regionId: nullable(identity), instanceId: count,
    writes: record({ live: terminalWriteCostParser, history: terminalWriteCostParser, checkpoint: terminalWriteCostParser }), renderCallbacks: count,
    liveDelivery: record({ events: count, bytes: count, peakQueuedBytes: count, peakQueuedItems: count, evictedBytes: count,
      queueWait: timingParser, compose: timingParser }),
    visible: boolean, visibleSinceAt: nullable(number), readySinceAt: nullable(number), revealed: boolean, liveReady: boolean, acceptsInput: boolean,
    replaying: boolean, inFlightWrites: count, queuedItems: count, queuedBytes: count, pendingItems: count, pendingBytes: count,
    cols: count, rows: count, normalLines: count, alternateLines: count, interaction: terminalInteractionParser })), omittedTerminals: count, unavailableTerminals: count,
  tabSwitches: boundedArray(16, tabSwitchParser), tabSwitchesOmitted: count,
  surfaceSwitches: boundedArray(16, surfaceSwitchParser), surfaceSwitchesOmitted: count,
  slowEvents: slowEventsParser, slowEventsOmitted: timingKindRecord(count),
  timingEpochs: record({ durationMs: literal(10000), basis: literal('monotonic-occurrence-start'),
    recordingSinceMonoMs: number, observedMonoMs: number, current: timingEpochParser, previous: nullable(timingEpochParser),
    late: timingKindRecord(count), unknown: timingKindRecord(count) }),
  observerCost: record({ snapshots: timingParser, performanceCallbacks: timingParser }) }, ['surfaceModules'])
export function parseRendererPerformanceSnapshot(value: unknown): RendererPerformanceSnapshot {
  performanceParser(value); return value as RendererPerformanceSnapshot
}
export function parseRendererResourceOwnerCounts(value: unknown): RendererResourceOwnerCounts {
  countsParser(value); return value as RendererResourceOwnerCounts
}
const positiveCount: Parser = v => { count(v); if (v === 0) invalid() }
const rendererProcessParser = record({ pid: nullable(positiveCount), creationTime: nullable(number) })
const rendererMemoryShape = record({ sampledAt: number, scope: literal('renderer-v8-isolate'),
  heap: nullable(record({ usedHeapKib: number, totalHeapKib: number, physicalHeapKib: number, heapLimitKib: number })), unavailable: nullable(identity) })
const rendererMemoryParser: Parser = v => {
  rendererMemoryShape(v)
  const memory = v as RendererMemoryObservation
  if ((memory.heap === null) !== (memory.unavailable !== null)) invalid()
}
export function parseMetricsRendererResult(value: unknown): MetricsRendererResult {
  record({ operation: literal('metrics.renderer'), window: windowParser, observedAt: number, process: rendererProcessParser,
    memory: rendererMemoryParser, counts: countsParser, performance: performanceParser })(value)
  return value as MetricsRendererResult
}
const toolNameParser: Parser = v => { if (typeof v !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/u.test(v)) invalid() }
const toolGroupParser = record({ name: toolNameParser, instances: positiveCount, processCount: positiveCount,
  rssKib: number, cpuPercent: number, oldestAgeSeconds: nullable(number), repeatParentPid: nullable(positiveCount),
  growth: nullable(record({ rssKib: positive, samples: positiveCount })) })
const runShape = record({ runId: identity, hostId: identity, rootPid: count,
  processCount: nullable(count), cpuPercent: nullable(number), rssKib: nullable(number), rootRssKib: nullable(number),
  descendantsRssKib: nullable(number), descendantProcessCount: nullable(count),
  tools: record({ groups: boundedArray(8, toolGroupParser), omittedGroups: count }) }, ['tools'])
const runParser: Parser = value => {
  runShape(value)
  const { tools, descendantProcessCount, descendantsRssKib } = value as RunUsage
  if (!tools) return
  if (descendantProcessCount === null || descendantsRssKib === null) invalid()
  const names = new Set<string>()
  let processes = 0, rss = 0
  for (const group of tools.groups) {
    if (names.has(group.name) || group.instances > group.processCount ||
      (group.repeatParentPid !== null && group.instances < 2)) invalid()
    names.add(group.name)
    processes += group.processCount
    rss += group.rssKib
  }
  if (processes > descendantProcessCount || rss > descendantsRssKib) invalid()
}
const runTotalsShape = record({ coverage: record({ trackedRuns: count, observedRoots: count, missingRoots: count }),
  processCount: nullable(count), cpuPercent: nullable(number), rssKib: nullable(number),
  detachedTools: record({ items: boundedArray(8, record({ runId: identity, hostId: identity, name: toolNameParser,
    pid: positiveCount, rssKib: number })), omitted: count }) }, ['detachedTools'])
const runTotalsParser: Parser = value => {
  runTotalsShape(value)
  const totals = value as RunUsageTotals
  const detached = totals.detachedTools?.items
  if (detached && new Set(detached.map(item => item.pid)).size !== detached.length) invalid()
  if (totals.coverage.trackedRuns !== totals.coverage.observedRoots + totals.coverage.missingRoots) invalid()
  if (totals.coverage.missingRoots > 0 && [totals.processCount, totals.cpuPercent, totals.rssKib].some(v => v !== null)) invalid()
}
const appRoleParser: Parser = v => { if (!['main','renderer','browser','gpu','utility','other'].includes(v as string)) invalid() }
const appProcessShape = record({ pid: positiveCount, creationTime: number, role: appRoleParser,
  type: v => { identity(v); if ((v as string).length > 128) invalid() },
  cpuPercent: nullable(number), intervalMs: nullable(v => { number(v); if (v === 0) invalid() }), rssKib: number })
const appProcessParser: Parser = v => {
  appProcessShape(v)
  const process = v as AppUsageProcess
  if ((process.cpuPercent === null) !== (process.intervalMs === null)) invalid()
}
const appParser = record({ processCount: nullable(count), cpuPercent: nullable(number), rssKib: nullable(number),
  groups: boundedArray(6, record({ role: appRoleParser, processCount: count, cpuPercent: nullable(number), rssKib: number })),
  processes: boundedArray(256, appProcessParser), omittedProcesses: count, logicalCpuCount: nullable(positiveCount), unavailable: nullable(text) })
const runtimeParser = record({ hostId: identity,
  resources: nullable(parseRuntimeResources),
  unavailable: nullable(text), process: record({ cpuPercent: literal(null), rssKib: literal(null), unavailable: identity }),
  runtimeStorage: nullable(record({ path: identity, bytes: number })), runtimeStorageUnavailable: nullable(text),
  runtimeStorageObservedAt: nullable(number) })
const mainParser = record({ sessionAttachmentOwners: count, sessionAttachmentLeases: count, fileWatchers: count,
  browserViews: count, releasedBrowserViews: count })
function source(parse: Parser): Parser {
  const shape = record({ state: v => { if (!['pending','available','stale','unavailable'].includes(v as string)) invalid() },
    observedAt: nullable(number), lastSuccessAt: nullable(number), reason: nullable(text), data: nullable(parse) })
  return v => {
    shape(v)
    const s = v as MetricsSource<unknown>
    if (s.observedAt !== s.lastSuccessAt) invalid()
    if (s.state === 'available' && (s.data === null || s.observedAt === null || s.reason !== null)) invalid()
    if (s.state === 'stale' && (s.data === null || s.observedAt === null || !s.reason)) invalid()
    if (s.state === 'unavailable' && (s.data !== null || s.observedAt !== null || !s.reason)) invalid()
    if (s.state === 'pending' && (s.data !== null || s.observedAt !== null || s.reason !== null)) invalid()
  }
}
const observationParser = record({ schema: literal('agentmux.metrics.v1'), observedAt: number,
  scope: record({ kind: literal('unix-host'), hostId: literal('local'), hostname: identity, mainPid: count }),
  window: nullable(windowParser), units: record({ cpu: literal('percent'), cpuBasis: literal('one-logical-core'), rss: literal('KiB'), storage: literal('bytes'),
    cpuAggregate: literal('10s-reading-peak'), rssAggregate: literal('latest') }),
  process: source(array(runParser)), runTotals: nullable(runTotalsParser), app: source(appParser), runtime: source(array(runtimeParser)),
  diagnostics: source(diagnosticsParser), main: source(mainParser), renderer: source(record({ window: windowParser, process: rendererProcessParser, memory: rendererMemoryParser, counts: countsParser, performance: performanceParser })) })
export function parseMetricsObservation(value: unknown): MetricsObservation {
  observationParser(value)
  const result = value as MetricsObservation
  if ((result.process.data === null) !== (result.runTotals === null)) invalid()
  if (result.runTotals && result.runTotals.coverage.trackedRuns !== result.process.data!.length) invalid()
  const rendererWindow = result.renderer.data?.window
  if (rendererWindow && (!result.window || rendererWindow.windowId !== result.window.windowId ||
    rendererWindow.webContentsId !== result.window.webContentsId || rendererWindow.generation !== result.window.generation)) invalid()
  return result
}
