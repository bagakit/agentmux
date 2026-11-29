import { terminalWriteArgsFixture } from '../../../packages/core/test/helpers/renderer-performance'
import { rendererMemoryFixture } from '../../../packages/core/test/helpers/toolkit-metrics.js'
// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { appendFileSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import ts from 'typescript'
import { createRendererPerformance, rendererPerformance } from '../src/renderer/src/lib/renderer-performance'
import { useAppStore } from '../src/renderer/src/store'
import { createTerminalInteractionObservation } from '../src/renderer/src/lib/terminal-interaction-observation'
import { parseMetricsRendererResult, parseRendererPerformanceSnapshot } from '../../../packages/core/src/metrics'
import { isWorkbenchCloseRendererRequest } from '../src/shared/workbench-close-control'

declare const __AGENTMUX_RENDERER_STORE_SOURCE__: string
declare const __AGENTMUX_TERMINAL_VIEW_SOURCE__: string
type Costs = ReturnType<typeof createRendererPerformance>
const kinds = ['session-event', 'terminal-write', 'long-task', 'input-delay', 'terminal-interaction'] as const
function observed(costs: Costs) {
  const callbacks = new Map<string, PerformanceObserverCallback>()
  class Observer {
    static supportedEntryTypes = ['longtask', 'event']
    private callback: PerformanceObserverCallback
    constructor(callback: PerformanceObserverCallback) { this.callback = callback }
    observe(options: PerformanceObserverInit) { callbacks.set(options.type!, this.callback) }
    disconnect() {}
  }
  const off = costs.observeMainThread(Observer as unknown as typeof PerformanceObserver)
  const emit = (type: string, entries: Partial<PerformanceEntry & PerformanceEventTiming>[]) => {
    callbacks.get(type)!({ getEntries: () => entries } as unknown as PerformanceObserverEntryList, {} as PerformanceObserver)
  }
  return { off, emit }
}
afterEach(() => { vi.restoreAllMocks() })

it('counts fast terminal writes without materializing slow-event details', () => {
  let mono = 0
  const costs = createRendererPerformance(() => mono)
  const [details, regionId, cause] = terminalWriteArgsFixture()
  const snapshotContext = vi.fn(Reflect.ownKeys)
  const readOwner = vi.fn(Reflect.get)
  const context = new Proxy(details, { ownKeys: snapshotContext, get: readOwner })
  const bytes = new Uint8Array(4)

  mono = 49
  for (let index = 0; index < 1_000; index++) costs.terminalWrite(false, bytes, 0, context, regionId, cause)
  expect(snapshotContext).not.toHaveBeenCalled()
  expect(readOwner).not.toHaveBeenCalled()
  mono = 50
  costs.terminalWrite(true, '中文', 0, context, regionId, cause)

  const snapshot = parseRendererPerformanceSnapshot(costs.snapshot())
  expect(snapshotContext).toHaveBeenCalledTimes(1)
  expect(readOwner).toHaveBeenCalledTimes(4)
  expect(snapshot.terminalWrites).toEqual({ hidden: { count: 1_000, totalMs: 49_000, maxMs: 49 },
    visible: { count: 1, totalMs: 50, maxMs: 50 }, bytes: 4_000, stringCodeUnits: 2 })
  expect(snapshot.timingEpochs.current.timings['terminal-write']).toEqual({ count: 1_001, totalMs: 49_050, maxMs: 50 })
  expect(snapshot.slowEvents).toHaveLength(1)
  expect(snapshot.slowEvents[0]!.terminal).toEqual({ ...details, regionId, cause, payload: { unit: 'string-code-units', length: 2 } })
})

it('keeps rare observer categories under an actual hidden-write flood with exact per-kind omissions', () => {
  let mono = 0
  const costs = createRendererPerformance(() => mono, () => 50_000 + mono), observer = observed(costs)
  mono = 120
  observer.emit('longtask', [{ startTime: 1, duration: 80 }])
  observer.emit('event', [{ startTime: 2, processingStart: 72, duration: 90 }])
  for (let i = 0; i < 1000; i++) costs.terminalWrite(false, new Uint8Array(1), 10, ...terminalWriteArgsFixture())
  const snap = parseRendererPerformanceSnapshot(costs.snapshot())
  expect(snap.slowEvents.filter(event => event.kind === 'long-task')).toHaveLength(1)
  expect(snap.slowEvents.filter(event => event.kind === 'input-delay')).toHaveLength(1)
  expect(snap.slowEvents.filter(event => event.kind === 'terminal-write')).toHaveLength(5)
  expect(snap.slowEventsOmitted['terminal-write']).toBe(995)
  expect(snap.slowEventsOmitted['long-task']).toBe(0)
  expect(snap.slowEvents.length).toBe(7)
  expect(snap.timingEpochs.current.timings['terminal-write']).toEqual({ count: 1000, totalMs: 110_000, maxMs: 110 })
  observer.off()
})

it('retains at most six of each of five categories and globally orders ids independently of wall time', () => {
  let mono = 0, wall = 1000
  const costs = createRendererPerformance(() => mono, () => wall), observer = observed(costs)
  mono = 100
  for (let i = 0; i < 12; i++) {
    wall -= 10
    costs.sessionEvent('private prompt body', 1)
    costs.terminalWrite(false, 'private terminal body', 1, ...terminalWriteArgsFixture())
    observer.emit('longtask', [{ startTime: 1, duration: 80 }])
    observer.emit('event', [{ startTime: 1, processingStart: 81, duration: 90 }])
    costs.terminalInteraction('wheel-dispatch', 80, 20)
  }
  const snap = costs.snapshot()
  expect(snap.slowEvents).toHaveLength(25)
  for (const kind of kinds) {
    expect(snap.slowEvents.filter(event => event.kind === kind)).toHaveLength(5)
    expect(snap.slowEventsOmitted[kind]).toBe(7)
  }
  expect(snap.slowEvents.map(event => event.id)).toEqual([1, 2, 3, 4, 5, ...Array.from({ length: 20 }, (_, i) => i + 41)])
  expect(JSON.stringify(snap)).not.toContain('private')
  mono = 10100
  for (let i = 0; i < 12; i++) {
    wall -= 10
    costs.sessionEvent('private prompt body', 10001)
    costs.terminalWrite(false, 'private terminal body', 10001, ...terminalWriteArgsFixture())
    observer.emit('longtask', [{ startTime: 10001, duration: 80 }])
    observer.emit('event', [{ startTime: 10001, processingStart: 10081, duration: 90 }])
    costs.terminalInteraction('wheel-dispatch', 80, 10020)
  }
  const twoEpochs = parseRendererPerformanceSnapshot(costs.snapshot())
  expect(twoEpochs.slowEvents).toHaveLength(30)
  expect(new Set(twoEpochs.slowEvents.map(event => event.id)).size).toBe(30)
  for (const kind of kinds) {
    const records = twoEpochs.slowEvents.filter(event => event.kind === kind)
    expect(records).toHaveLength(6)
    expect(records.filter(event => event.retainedAs.includes('latest'))).toHaveLength(4)
    expect(records.filter(event => event.retainedAs.includes('current-peak'))).toHaveLength(1)
    expect(records.filter(event => event.retainedAs.includes('previous-peak'))).toHaveLength(1)
    expect(twoEpochs.slowEventsOmitted[kind]).toBe(18)
  }
  observer.off()
})

it('records all five timing categories below the slow threshold without creating slow records', () => {
  let mono = 0
  const costs = createRendererPerformance(() => mono), observer = observed(costs)
  mono = 40
  costs.sessionEvent('status', 35)
  costs.terminalWrite(true, new Uint8Array(1), 34, ...terminalWriteArgsFixture())
  costs.terminalInteraction('keydown-dispatch', 7, 33)
  observer.emit('longtask', [{ startTime: 10, duration: 20 }])
  observer.emit('event', [{ startTime: 10, processingStart: 18, duration: 24 }])
  const snap = costs.snapshot()
  expect(snap.slowEvents).toHaveLength(0)
  for (const kind of kinds) expect(snap.timingEpochs.current.timings[kind].count).toBe(1)
  expect(snap.timingEpochs.current.timings['input-delay'].maxMs).toBe(8)
  observer.off()
})

it('keeps lifetime peaks while fixed epochs expire by monotonic time with a frozen/backwards wall', () => {
  let mono = 0, wall = 90_000
  const costs = createRendererPerformance(() => mono, () => wall)
  mono = 18_000
  costs.sessionEvent('status', 0)
  expect(costs.snapshot().timingEpochs.previous!.timings['session-event'].maxMs).toBe(18_000)
  mono = 30_080; wall = 100
  costs.sessionEvent('status', 30_000)
  const snap = costs.snapshot()
  expect(snap.sessionEvents.maxMs).toBe(18_000)
  expect(snap.timingEpochs.current).toMatchObject({ startMonoMs: 30_000, endMonoMs: 40_000, timings: { 'session-event': { count: 1, totalMs: 80, maxMs: 80 } } })
  expect(snap.timingEpochs.previous).toMatchObject({ startMonoMs: 20_000, endMonoMs: 30_000, timings: { 'session-event': { count: 0, totalMs: 0, maxMs: 0 } } })
})

it('rotates idle epochs without timers and repeated reads do not reset or alias nested facts', () => {
  let mono = 0
  const interval = vi.spyOn(globalThis, 'setInterval'), timeout = vi.spyOn(globalThis, 'setTimeout')
  const costs = createRendererPerformance(() => mono)
  mono = 80; costs.sessionEvent('status', 1)
  const first = costs.snapshot()
  first.timingEpochs.current.timings['session-event'].count = 100
  first.slowEventsOmitted['session-event'] = 100
  expect(first.slowEvents).toHaveLength(1)
  first.slowEvents[0]!.id = 100
  const second = costs.snapshot()
  expect(second.timingEpochs.current.timings['session-event'].count).toBe(1)
  expect(second.slowEventsOmitted['session-event']).toBe(0)
  expect(second.slowEvents[0]?.id).toBe(1)
  mono = 50_000
  const idle = costs.snapshot()
  expect(idle.timingEpochs.current.startMonoMs).toBe(50_000)
  expect(idle.timingEpochs.previous!.startMonoMs).toBe(40_000)
  for (const kind of kinds) expect(idle.timingEpochs.current.timings[kind].count + idle.timingEpochs.previous!.timings[kind].count).toBe(0)
  expect(interval).not.toHaveBeenCalled(); expect(timeout).not.toHaveBeenCalled()
})

it('attributes delayed native entries to occurrence epochs and explicitly counts old or unknown occurrences', () => {
  let mono = 0
  const costs = createRendererPerformance(() => mono), observer = observed(costs)
  mono = 25_000
  observer.emit('longtask', [{ startTime: 12_000, duration: 80 }, { startTime: 1000, duration: 90 }, { startTime: 26_000, duration: 100 }])
  const snap = costs.snapshot()
  expect(snap.longTasks.timing.count).toBe(3)
  expect(snap.timingEpochs.current.timings['long-task'].count).toBe(0)
  expect(snap.timingEpochs.previous!.timings['long-task']).toEqual({ count: 1, totalMs: 80, maxMs: 80 })
  expect(snap.timingEpochs.late['long-task']).toBe(1)
  expect(snap.timingEpochs.unknown['long-task']).toBe(1)
  expect(snap.slowEvents.map(event => [event.occurredAtMonoMs, event.deliveredAtMonoMs])).toEqual([[12_000, 25_000], [1000, 25_000], [null, 25_000]])
  expect(snap.slowEvents.map(event => event.retainedAs)).toEqual([['latest', 'previous-peak'], ['latest'], ['latest']])
  expect(snap.slowEvents.every(event => event.terminal === null)).toBe(true)
  observer.off()
})

it('marks occurrence outside recorder coverage unknown while preserving first partial epoch bounds', () => {
  let mono = 3500
  const costs = createRendererPerformance(() => mono), observer = observed(costs)
  mono = 4000
  observer.emit('longtask', [{ startTime: 3000, duration: 80 }, { startTime: 3600, duration: 80 }])
  const snap = costs.snapshot()
  expect(snap.timingEpochs.recordingSinceMonoMs).toBe(3500)
  expect(snap.timingEpochs.current.startMonoMs).toBe(0)
  expect(snap.timingEpochs.previous).toBeNull()
  expect(snap.timingEpochs.unknown['long-task']).toBe(1)
  expect(snap.timingEpochs.current.timings['long-task'].count).toBe(1)
  observer.off()
})

it('keeps unavailable support and generation fences instead of signing absence as zero latency', () => {
  let mono = 0
  const costs = createRendererPerformance(() => mono), observer = observed(costs)
  mono = 100
  observer.emit('longtask', [{ startTime: 1, duration: 80 }])
  observer.off(); observer.off()
  mono = 200
  observer.emit('longtask', [{ startTime: 110, duration: 80 }])
  expect(costs.snapshot().longTasks).toMatchObject({ state: 'stopped', timing: { count: 1 } })
  expect(costs.snapshot().timingEpochs.current.timings['long-task'].count).toBe(1)
  class Unsupported { static supportedEntryTypes = [] }
  const off = costs.observeMainThread(Unsupported as unknown as typeof PerformanceObserver)
  expect(costs.snapshot().longTasks.state).toBe('unsupported')
  expect(costs.snapshot().inputDelay.state).toBe('unsupported')
  off()
})

it('preserves occurrence start versus delivery for asynchronous writes without interpreting overlap as CPU', () => {
  let mono = 0
  const costs = createRendererPerformance(() => mono)
  mono = 130
  costs.terminalWrite(false, new Uint8Array(1), 10, ...terminalWriteArgsFixture())
  costs.terminalWrite(false, new Uint8Array(1), 20, ...terminalWriteArgsFixture())
  const snap = costs.snapshot()
  expect(snap.terminalWrites.hidden.totalMs).toBe(230)
  expect(snap.slowEvents.map(event => [event.occurredAtMonoMs, event.deliveredAtMonoMs])).toEqual([[10, 130], [20, 130]])
  expect(snap.timingEpochs.current.timings['terminal-write'].totalMs).toBe(230)
  expect(snap.writeTiming).toBe('parser-callback-wall')
})

it('adds no clock calls on selector checks or committed-consumer counters at retained scale', () => {
  const now = vi.fn(() => 1), costs = createRendererPerformance(now)
  const before = now.mock.calls.length
  for (let i = 0; i < 10_000; i++) { costs.check('composer', false, false); costs.commit('sessionPane', false) }
  expect(now.mock.calls.length).toBe(before)
  expect(costs.snapshot().consumers.composer.hidden.checks).toBe(10_000)
})

it('rejects malformed per-category bounds and epoch fields in the actual strict public codec', () => {
  let mono = 0
  const costs = createRendererPerformance(() => mono)
  mono = 100; costs.sessionEvent('status', 1)
  const snap = costs.snapshot()
  expect(() => parseRendererPerformanceSnapshot(snap)).not.toThrow()
  expect(parseRendererPerformanceSnapshot(snap)).toEqual(snap)
  const excess = Array.from({ length: 7 }, (_, id) => ({ ...snap.slowEvents[0], id }))
  for (const bad of [
    { ...snap, slowEvents: excess },
    { ...snap, slowEvents: Array.from({ length: 31 }, (_, id) => ({ ...snap.slowEvents[0], id })) },
    { ...snap, slowEventsOmitted: { ...snap.slowEventsOmitted, 'long-task': -1 } },
    { ...snap, timingEpochs: { ...snap.timingEpochs, durationMs: 9999 } },
    { ...snap, timingEpochs: { ...snap.timingEpochs, current: { ...snap.timingEpochs.current, extra: 0 } } },
    { ...snap, slowEvents: [{ ...snap.slowEvents[0], occurredAtMonoMs: Number.NaN }] },
    { ...snap, timingEpochs: { ...snap.timingEpochs, current: { ...snap.timingEpochs.current, timings: { ...snap.timingEpochs.current.timings, dynamic: { count: 0, totalMs: 0, maxMs: 0 } } } } }
  ]) expect(() => parseRendererPerformanceSnapshot(bad)).toThrow()
})

it('executes the actual Store metrics.renderer callback and strict result parser with nonempty recorder facts', () => {
  expect(typeof useAppStore.getState().initialize).toBe('function')
  const code = typeof __AGENTMUX_RENDERER_STORE_SOURCE__ === 'string' ? __AGENTMUX_RENDERER_STORE_SOURCE__ : readFileSync(resolve('apps/desktop/src/renderer/src/store.ts'), 'utf8')
  const file = ts.createSourceFile('store.ts', code, ts.ScriptTarget.Latest, true)
  let callback: ts.Node | undefined
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'api.control.onRequest') callback = node.arguments[0]
    ts.forEachChild(node, visit)
  }
  visit(file)
  expect(callback).toBeDefined()
  const expression = ts.transpileModule('const invoke = ' + callback!.getText(file), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const counts = { monacoEditors: null, monacoModels: null, documents: 0, runtimeSubscriptions: 4, terminalViews: 0, terminalAddons: 0, terminalListeners: 0 }
  const invoke = new Function('isWorkbenchCloseRendererRequest', 'readContinuousProgressInput', 'get', 'readRendererResourceOwnerCounts', 'rendererPerformance', 'api', expression + ';return invoke')(
    isWorkbenchCloseRendererRequest, () => { throw new Error('wrong branch') }, () => { throw new Error('wrong branch') }, () => counts, rendererPerformance, { readRendererMemory: () => rendererMemoryFixture() })
  rendererPerformance.sessionEvent('must-not-leak', rendererPerformance.start())
  rendererPerformance.terminalWrite(false, 'must-not-leak', rendererPerformance.start() - 80, ...terminalWriteArgsFixture())
  const request = { operation: 'metrics.renderer', window: { windowId: 1, webContentsId: 1, generation: 1 } }
  let response: unknown
  expect(() => {
    let threw = true
    try { response = invoke(request, new AbortController().signal); threw = false }
    finally {
      if (process.env.AGENTMUX_TERMINAL_INPUT_LOADED) appendFileSync(process.env.AGENTMUX_TERMINAL_INPUT_LOADED + '.coverage', JSON.stringify({
        path: resolve('apps/desktop/src/renderer/src/store.ts'), operation: request.operation, invoked: true, threw,
        sourceSHA256: createHash('sha256').update(code).digest('hex'),
        callbackSHA256: createHash('sha256').update(expression).digest('hex')
      }) + '\n')
    }
  }).not.toThrow()
  expect(() => parseMetricsRendererResult(response)).not.toThrow()
  const result = parseMetricsRendererResult(response)
  expect(result.performance.timingEpochs.current.timings['session-event'].count).toBeGreaterThan(0)
  expect(result.performance.timingEpochs.basis).toBe('monotonic-occurrence-start')
  expect(Object.keys(result.performance.slowEventsOmitted)).toHaveLength(6)
  expect(result.performance.slowEvents.some(event => event.terminal?.runId === 'fixture-run' && event.terminal.cause === 'history')).toBe(true)
  expect(JSON.stringify(result.performance)).not.toContain('must-not-leak')
})

it('passes original natural-event and request starts through the actual TerminalView adapter across epoch boundaries', async () => {
  let delivered = 0, handlerAt = 0
  const costs = createRendererPerformance(() => delivered)
  const source = typeof __AGENTMUX_TERMINAL_VIEW_SOURCE__ === 'string' ? __AGENTMUX_TERMINAL_VIEW_SOURCE__ : readFileSync(resolve('apps/desktop/src/renderer/src/components/TerminalView.tsx'), 'utf8')
  const file = ts.createSourceFile('TerminalView.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const adapters: ts.Expression[] = []
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'createTerminalInteractionObservation' && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
      for (const member of node.arguments[0].properties) if (ts.isPropertyAssignment(member) && member.name.getText(file) === 'slow') adapters.push(member.initializer)
    }
    ts.forEachChild(node, visit)
  }
  visit(file); expect(adapters).toHaveLength(1)
  const expression = ts.transpileModule('const slow = ' + adapters[0]!.getText(file), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const slow = new Function('rendererPerformance', expression + ';return slow')(costs) as Parameters<typeof createTerminalInteractionObservation>[0]['slow']
  const listeners = new Map<string, EventListenerOrEventListenerObject>()
  const host = {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) { listeners.set(type, listener) },
    removeEventListener(type: string) { listeners.delete(type) }
  }
  const interaction = createTerminalInteractionObservation({ host,
    readSource: () => ({ hostId: 'local', sessionId: 'input-session', runId: 'input-run', regionId: 'input-region', instanceId: 1 }), now: () => handlerAt, wall: () => 1000,
    readContext: () => ({ visible: true, liveReady: true, acceptsInput: true, readOnly: false, buffer: 'normal', mouseTrackingMode: 'none' }), slow })
  let resolveRequest!: () => void
  const request = new Promise<void>(resolve => { resolveRequest = resolve })
  interaction.observeWriteRequest(request, 9999.8)
  handlerAt = 10_000.2; delivered = 10_000.7
  ;(listeners.get('wheel') as EventListener)({ type: 'wheel', isTrusted: true, timeStamp: 9999.9 } as Event)
  handlerAt = 10_020.2; delivered = 10_020.7
  resolveRequest(); await Promise.resolve()
  if (process.env.AGENTMUX_TERMINAL_INPUT_LOADED) appendFileSync(process.env.AGENTMUX_TERMINAL_INPUT_LOADED + '.coverage', JSON.stringify({
    path: resolve('apps/desktop/src/renderer/src/components/TerminalView.tsx'), operation: 'terminal-interaction-boundary', invoked: true, threw: false,
    sourceSHA256: createHash('sha256').update(source).digest('hex'), callbackSHA256: createHash('sha256').update(expression).digest('hex')
  }) + '\n')
  const snapshot = costs.snapshot()
  expect(snapshot.timingEpochs.previous!.timings['terminal-interaction'].count).toBe(2)
  expect(snapshot.timingEpochs.current.timings['terminal-interaction'].count).toBe(0)
  expect(snapshot.timingEpochs.unknown['terminal-interaction']).toBe(0)
  expect(interaction.snapshot().writeRequests).toMatchObject({ completed: 1, pending: 0 })
  interaction.dispose(); expect(listeners.size).toBe(0)
})

it('keeps disposal context detached, records fast calls and rejects write metadata on cleanup', () => {
  let mono = 0
  const costs = createRendererPerformance(() => mono, () => 1000 + mono)
  const context = { hostId: 'local', sessionId: 'cleanup-session', runId: 'cleanup-run', regionId: 'cleanup-region', instanceId: 2,
    operation: 'webgl-dispose' as const, outcome: 'returned' as const }
  mono = 100
  costs.terminalCleanup(25, context)
  const original = parseRendererPerformanceSnapshot(costs.snapshot())
  expect(original.slowEvents).toHaveLength(1)
  const event = original.slowEvents[0]!
  expect(event).toMatchObject({ kind: 'terminal-cleanup', detail: 'webgl-dispose', durationMs: 75,
    occurredAtMonoMs: 25, deliveredAtMonoMs: 100, terminal: null, cleanup: context })
  context.runId = 'later-run'
  event.cleanup!.runId = 'edited-snapshot'
  expect(costs.snapshot().slowEvents[0]!.cleanup!.runId).toBe('cleanup-run')
  mono = 108
  costs.terminalCleanup(100, { ...context, operation: 'xterm-dispose', outcome: 'threw' })
  const fast = costs.snapshot()
  expect(fast.slowEvents).toHaveLength(1)
  expect(fast.timingEpochs.current.timings['terminal-cleanup']).toEqual({ count: 2, totalMs: 83, maxMs: 75 })
  const valid = costs.snapshot(), cleanup = valid.slowEvents[0]!
  for (const malformed of [
    { ...cleanup, cleanup: null },
    { ...cleanup, kind: 'long-task' },
    { ...cleanup, cleanup: { ...cleanup.cleanup, operation: 'detach-ack' } },
    { ...cleanup, cleanup: { ...cleanup.cleanup, outcome: 'released' } },
    { ...cleanup, cleanup: { ...cleanup.cleanup, payload: { unit: 'bytes', length: 1 } } },
    { ...cleanup, terminal: { ...terminalWriteArgsFixture()[0], regionId: null, cause: 'history', payload: { unit: 'bytes', length: 1 } } }
  ]) expect(() => parseRendererPerformanceSnapshot({ ...valid, slowEvents: [malformed] })).toThrow()
})

it('retains six categories fairly within thirty-six records and classifies late cleanup without a timer', () => {
  let mono = 0
  const interval = vi.spyOn(globalThis, 'setInterval'), timeout = vi.spyOn(globalThis, 'setTimeout')
  const costs = createRendererPerformance(() => mono), observer = observed(costs)
  const context = { hostId: 'local', sessionId: 'cleanup-session', runId: 'cleanup-run', regionId: null, instanceId: 3,
    operation: 'xterm-dispose' as const, outcome: 'returned' as const }
  for (const start of [1, 10_001]) {
    mono = start + 100
    for (let i = 0; i < 12; i++) {
      costs.sessionEvent('status', start)
      costs.terminalWrite(false, new Uint8Array(1), start, ...terminalWriteArgsFixture())
      observer.emit('longtask', [{ startTime: start, duration: 80 }])
      observer.emit('event', [{ startTime: start, processingStart: start + 81, duration: 90 }])
      costs.terminalInteraction('wheel-dispatch', 80, start)
      costs.terminalCleanup(start, context)
    }
  }
  const snap = parseRendererPerformanceSnapshot(costs.snapshot())
  expect(snap.slowEvents).toHaveLength(36)
  expect(new Set(snap.slowEvents.map(event => event.id)).size).toBe(36)
  for (const kind of ['session-event', 'terminal-write', 'long-task', 'input-delay', 'terminal-interaction', 'terminal-cleanup'] as const) {
    const records = snap.slowEvents.filter(event => event.kind === kind)
    expect(records).toHaveLength(6)
    expect(records.filter(event => event.retainedAs.includes('latest'))).toHaveLength(4)
    expect(records.filter(event => event.retainedAs.includes('current-peak'))).toHaveLength(1)
    expect(records.filter(event => event.retainedAs.includes('previous-peak'))).toHaveLength(1)
    expect(snap.slowEventsOmitted[kind]).toBe(18)
  }
  mono = 25_000
  costs.terminalCleanup(12_000, context)
  costs.terminalCleanup(1000, context)
  costs.terminalCleanup(26_000, context)
  const delayed = parseRendererPerformanceSnapshot(costs.snapshot())
  expect(delayed.timingEpochs.previous!.timings['terminal-cleanup'].count).toBe(13)
  expect(delayed.timingEpochs.late['terminal-cleanup']).toBe(1)
  expect(delayed.timingEpochs.unknown['terminal-cleanup']).toBe(1)
  expect(interval).not.toHaveBeenCalled(); expect(timeout).not.toHaveBeenCalled()
  observer.off()
})
