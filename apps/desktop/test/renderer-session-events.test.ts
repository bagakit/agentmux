const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { testWorkbenchUserState } from './helpers/workbench-user-state-fixture'
import { historySourcesReader, providerCatalogReader } from './helpers/startup-observation-api-fixture'
import type { AgentMuxDesktopApi, AgentMuxPreloadApi, AppConfig, RuntimeEvent, SessionControl, SessionSnapshot } from '../src/shared/contracts'
import { restoredTerminalConnection } from './fixtures/terminal-connection-event'

type Listener = (event: RuntimeEvent) => void
let api: AgentMuxDesktopApi
let listeners: Set<Listener>
let subscribe: ReturnType<typeof vi.fn>
let releases: Array<ReturnType<typeof vi.fn>>
let disposers: Array<() => void>

function control(runId = 'target-run', hostId = 'target-host'): SessionControl {
  return { kind: 'terminal', hostId, runId, run: { runId } }
}
function output(startByte = 0, runId = 'target-run', hostId = 'target-host'): RuntimeEvent {
  const dataBytes = new TextEncoder().encode(`bytes-${startByte}`)
  return { type: 'core', hostId, event: { type: 'terminal-output', run: { runId }, dataBytes,
    evidence: { source: 'terminal-output', observedAt: 1, run: { runId },
      outputByteRange: { startByte, endByte: startByte + dataBytes.length } } } }
}
function resized(): RuntimeEvent {
  return { type: 'core', hostId: 'target-host', event: { type: 'terminal-resized', run: { runId: 'target-run' }, cols: 90, rows: 30,throughByte:90,resizeRevision:1 } }
}
function semantic(): RuntimeEvent {
  return { type: 'core', hostId: 'target-host', event: { type: 'process-state', run: { runId: 'target-run' }, state: 'running', pid: 123,
    evidence: { source: 'run-process', observedAt: 1, run: { runId: 'target-run' } } } }
}
function emit(event: RuntimeEvent): void { for (const listener of [...listeners]) listener(event) }
function onEvent(listener: Listener, scope?: SessionControl): () => void {
  const dispose = api.sessions.onEvent(listener, scope)
  disposers.push(dispose)
  return dispose
}

beforeEach(async () => {
  vi.resetModules()
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
  listeners = new Set(); releases = []; disposers = []
  subscribe = vi.fn((listener: Listener) => {
    listeners.add(listener)
    const release = vi.fn(() => { listeners.delete(listener) })
    releases.push(release)
    return release
  })
  const preload = {
    sessions: { onEvent: subscribe, setTerminalEventDemand: vi.fn(async () => {}) },
    control: {}, hosts: {}, browser: {}, spatial: {}, storageRetention: {}, workbenchRecovery: {}
  } as unknown as AgentMuxPreloadApi
  window.agentmux = preload
  api = (await import('../src/renderer/src/lib/api')).api
})
afterEach(() => {
  disposers.forEach(dispose => dispose())
  delete window.agentmux
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('actual Desktop API has one raw subscription and delivers original bytes only to its exact host and Run', () => {
  const received: Array<{ consumer: number; event: RuntimeEvent }> = []
  const scopes = [control(), control('target-run', 'other-host'), control('old-run'),
    ...Array.from({ length: 5 }, (_, i) => control(`other-run-${i}`))]
  scopes.forEach((scope, consumer) => onEvent(event => received.push({ consumer, event }), scope))
  const globals: RuntimeEvent[] = []
  onEvent(event => globals.push(event))
  expect(subscribe).toHaveBeenCalledTimes(1)
  expect(listeners.size).toBe(1)
  const event = output()
  emit(event)
  expect(received).toEqual([{ consumer: 0, event }])
  expect(received[0]!.event).toBe(event)
  expect((received[0]!.event.event as Extract<RuntimeEvent['event'], { type: 'terminal-output' }>).dataBytes)
    .toBe((event.event as Extract<RuntimeEvent['event'], { type: 'terminal-output' }>).dataBytes)
  expect(globals).toEqual([])
  const member = semantic()
  emit(member)
  expect(globals).toEqual([member])
  expect(received).toEqual([{ consumer: 0, event }])
})

it('keeps resize and byte event order for every matching view without extra bridge registrations', () => {
  const first: RuntimeEvent[] = [], second: RuntimeEvent[] = []
  onEvent(event => first.push(event), control())
  onEvent(event => second.push(event), control())
  const events = [output(0), resized(), output(90)]
  events.forEach(emit)
  expect(first).toEqual(events)
  expect(second).toEqual(events)
  expect(first[0]).toBe(second[0])
  expect(subscribe).toHaveBeenCalledTimes(1)
})

it('connection restoration reaches every original Host reader and semantic registration without touching other Hosts', () => {
  const first: RuntimeEvent[] = [], second: RuntimeEvent[] = [], foreign: RuntimeEvent[] = [], global: RuntimeEvent[] = []
  onEvent(event => first.push(event), control())
  onEvent(event => second.push(event), control('second-run'))
  onEvent(event => foreign.push(event), control('target-run', 'foreign-host'))
  onEvent(event => global.push(event))
  const restored = restoredTerminalConnection('target-host')
  emit(restored)
  expect(first).toEqual([restored]); expect(second).toEqual([restored]); expect(global).toEqual([restored])
  expect(first[0]).toBe(restored); expect(second[0]).toBe(restored); expect(global[0]).toBe(restored)
  expect(foreign).toEqual([])
  const bytes = output()
  emit(bytes)
  expect(first).toEqual([restored, bytes])
  expect(second).toEqual([restored]); expect(foreign).toEqual([]); expect(global).toEqual([restored])
  expect(subscribe).toHaveBeenCalledTimes(1)
})

it('connection restoration freezes all matching registrations before callback reentry and preserves callback failures', () => {
  const calls: string[] = [], failure = new Error('Original semantic consumer failed')
  let removeSecond = () => {}
  onEvent(() => {
    calls.push('semantic'); removeSecond()
    onEvent(() => calls.push('late'), control('late-run'))
    throw failure
  })
  const repeated = () => calls.push('same')
  onEvent(repeated, control())
  onEvent(repeated, control())
  removeSecond = onEvent(() => calls.push('second'), control('second-run'))
  const restored = restoredTerminalConnection('target-host')
  expect(() => emit(restored)).toThrow(failure)
  expect(calls).toEqual(['semantic', 'same', 'same', 'second'])
  expect(() => emit(restored)).toThrow(failure)
  expect(calls).toEqual(['semantic', 'same', 'same', 'second', 'semantic', 'same', 'same', 'late'])
  disposers.forEach(dispose => dispose())
  expect(releases[0]).toHaveBeenCalledTimes(1)
  expect(listeners.size).toBe(0)
})

it('routes reader loss and confirmed reread only to the original Host and Run without changing semantic subscriptions', () => {
  const received: RuntimeEvent[][] = [[], [], []], global: RuntimeEvent[] = []
  ;[control(), control('old-run'), control('target-run', 'other-host')].forEach((scope, index) =>
    onEvent(event => received[index]!.push(event), scope))
  onEvent(event => global.push(event))
  const common = { run: { runId: 'target-run' }, afterByte: 42,
    evidence: { source: 'agentmux' as const, observedAt: 1, run: { runId: 'target-run' } } }
  const lost: RuntimeEvent = { type: 'core', hostId: 'target-host', event: {
    type: 'attachment-state', ...common, state: 'unavailable', diagnostic: { code: 'CONTROL_PROTOCOL_ERROR', message: 'Invalid output frame.' }
  } }
  const restored: RuntimeEvent = { type: 'core', hostId: 'target-host', event: { type: 'attachment-state', ...common, state: 'restored' } }
  ;[output(), lost, restored, output(42)].forEach(emit)
  expect(received[0]).toEqual([expect.objectContaining({ event: expect.objectContaining({ type: 'terminal-output' }) }), lost, restored,
    expect.objectContaining({ event: expect.objectContaining({ type: 'terminal-output' }) })])
  expect(received.slice(1)).toEqual([[], []]); expect(global).toEqual([])
  expect(subscribe).toHaveBeenCalledTimes(1)
})

it('owns duplicate function registrations independently and releases the native owner only after the last one', () => {
  const receive = vi.fn()
  const first = onEvent(receive, control()), second = onEvent(receive, control())
  emit(output())
  expect(receive).toHaveBeenCalledTimes(2)
  first(); first()
  expect(releases[0]).not.toHaveBeenCalled()
  emit(output(1))
  expect(receive).toHaveBeenCalledTimes(3)
  second()
  expect(releases[0]).toHaveBeenCalledTimes(1)
  expect(listeners.size).toBe(0)
  emit(output(2))
  expect(receive).toHaveBeenCalledTimes(3)
  onEvent(receive, control())
  expect(subscribe).toHaveBeenCalledTimes(2)
  expect(listeners.size).toBe(1)
  emit(output(3))
  expect(receive).toHaveBeenCalledTimes(4)
})

it('takes a current dispatch snapshot when callbacks dispose and subscribe synchronously', () => {
  const calls: string[] = []
  let second = () => {}
  onEvent(() => {
    calls.push('first'); second()
    onEvent(() => calls.push('late'), control())
  }, control())
  second = onEvent(() => calls.push('second'), control())
  emit(output())
  expect(calls).toEqual(['first', 'second'])
  emit(output(1))
  expect(calls).toEqual(['first', 'second', 'first', 'late'])
  expect(subscribe).toHaveBeenCalledTimes(1)
})

it('allows last-unsubscribe reentry to establish a fresh native owner without retaining stale handlers', () => {
  const calls: string[] = []
  let first = () => {}
  first = onEvent(() => { calls.push('old'); first(); onEvent(() => calls.push('new'), control()) }, control())
  emit(output())
  expect(calls).toEqual(['old'])
  expect(releases[0]).toHaveBeenCalledTimes(1)
  expect(subscribe).toHaveBeenCalledTimes(2)
  expect(listeners.size).toBe(1)
  emit(output(1))
  expect(calls).toEqual(['old', 'new'])
})

it('delivers remaining relevant consumers before exposing a callback failure on the original error channel', () => {
  const failure = new Error('Private consumer failure')
  const receive = vi.fn()
  const globals = vi.fn()
  onEvent(() => { throw failure }, control())
  onEvent(receive, control())
  onEvent(globals)
  const event = output()
  expect(() => emit(event)).toThrow(failure)
  expect(receive).toHaveBeenCalledExactlyOnceWith(event)
  const member = semantic()
  emit(member)
  expect(globals).toHaveBeenCalledExactlyOnceWith(member)
  const next = output(100)
  expect(() => emit(next)).toThrow(failure)
  expect(receive.mock.calls).toEqual([[event], [next]])
  expect(subscribe).toHaveBeenCalledTimes(1)
})

it('the actual Store semantic subscription consumes status but receives no terminal bytes', async () => {
  const session: SessionSnapshot = { id: 'target-agent', kind: 'agent', providerId: 'codex', executorId: 'codex',
    hostId: 'target-host', workspacePath: _hygiene_fixturePath("private-fixture"), label: 'Private fixture', createdAt: 1, updatedAt: 1, agentSessionUpdatedAt: 1,
    processState: 'running', status: { state: 'working', source: 'native-hook', observedAt: 1 }, latestOutputBytes: 0,
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId: 'target-host', agentSessionId: 'target-agent', run: { runId: 'target-run' } } }
  const config: AppConfig = { version: 9, hosts: [{ id: session.hostId, label: 'Private host', kind: 'ssh', hostname: 'private.invalid' }], executors: {},
    workspaces: [{ id: 'private', name: 'Private', hostId: session.hostId, path: session.workspacePath, kind: 'folder' }], appearance: { terminalTheme: 'graphite' },
    browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
  // These native methods isolate unrelated startup services; real API routing, Store.initialize and
  // Store.applyEvent execute. The raw source callback is still the exact actual API owner above.
  vi.stubGlobal('crypto', webcrypto)
  const user = testWorkbenchUserState()
  const spatial = new AgentMuxSpatialStateStore(user.path + '.spatial')
  const observeNothing = () => () => {}
  Object.assign(api, { config: { get: async () => config }, providers: { list: providerCatalogReader() },
    demands: { list: async () => [], onChanged: observeNothing, onObservationIssue: observeNothing },
    browser: { onEvent: observeNothing }, files: { onInvalidated: observeNothing },
    notesStorage: { onChange: observeNothing, inspect: async () => ({ directory: _hygiene_fixturePath('notes'),
      catalogPath: _hygiene_fixturePath('notes/notebooks.json'), resourceChanges: [], directoryChanges: [], operation: null }) },
    ui: { requestStorageFlush: async () => {}, spatialLinksReady: async () => {}, onEnvironmentWarning: observeNothing,
      readWorkbenchState: () => user.read(), importWorkbenchState: (value: string) => user.importIfAbsent(value),
      writeWorkbenchState: (value: string) => user.write(value),
      onAppIconIssue: observeNothing, onSpatialLinkIssue: observeNothing } })
  api.spatial.read = () => spatial.read()
  api.spatial.commit = input => spatial.commit(input)
  api.spatial.retainLabels = values => spatial.retainDisplayLabels(values)
  api.spatial.onChange = listener => spatial.subscribe(listener)
  api.sessions.endpointWarnings = async () => []
  api.sessions.timelineBodyDemand = async input => input?.generation ?? null
  api.sessions.nameMetadata = async () => ({ sessionNameMetadata: [] })
  api.sessions.syncRuntimeBindings = async () => []
  api.sessions.snapshot = async () => ({ sessions: [structuredClone(session)], recoveryCandidates: [] })
  api.sessions.historySources = historySourcesReader([{ hostId: session.hostId, agentSessionId: session.id, state: 'active' }])
  window.agentmux!.control.onRequest = () => () => {}
  window.agentmux!.control.onCancellation = () => () => {}
  const { useAppStore, prepareRendererUpdate } = await import('../src/renderer/src/store')
  const dispose = await useAppStore.getState().initialize()
  disposers.push(dispose)
  try {
    expect(useAppStore.getState().loading).toBe(false)
    await vi.waitFor(() => expect(useAppStore.getState().sessions.map(item => item.id)).toEqual(['target-agent']))
    expect(useAppStore.getState().error).toBeNull()
    expect(useAppStore.getState().workbenchSaveWarning).toBeNull()
    const apply = vi.spyOn(useAppStore.getState(), 'applyEvent')
    const receive = vi.fn()
    onEvent(receive, session.control)
    const bytes = output()
    emit(bytes)
    expect(receive).toHaveBeenCalledExactlyOnceWith(bytes)
    expect(apply).not.toHaveBeenCalled()
    expect(useAppStore.getState().sessions[0]?.latestOutputBytes).toBe(0)
    const status: RuntimeEvent = { type: 'core', hostId: session.hostId, event: { type: 'agent-status', agentSessionId: session.id,
      state: 'working', evidence: { source: 'native-hook', observedAt: 123, run: { runId: 'target-run' } } } }
    emit(status)
    expect(apply).toHaveBeenCalledExactlyOnceWith(status)
    expect(useAppStore.getState().sessions[0]?.status.observedAt).toBe(123)
    expect(receive).toHaveBeenCalledTimes(1)
    expect(subscribe).toHaveBeenCalledTimes(1)
  } finally { await prepareRendererUpdate('quit') }
})

it('routes nonempty checkpoint snapshots only to matching Run views, preserving original seed and replay identity', () => {
  const matching:RuntimeEvent[]=[], unrelated:RuntimeEvent[]=[], global:RuntimeEvent[]=[]
  onEvent(event=>matching.push(event),control());onEvent(event=>unrelated.push(event),control('other-run'))
  onEvent(event=>global.push(event))
  const seed=new TextEncoder().encode('synthetic-restore')
  const bytes=new TextEncoder().encode('original-tail')
  const event:RuntimeEvent={type:'core',hostId:'target-host',event:{type:'terminal-snapshot',afterByte:100,
    run:{runId:'target-run',kind:'terminal',providerId:null,executorId:null,agentSessionId:null,workspacePath:_hygiene_fixturePath("private"),
      pid:1,state:'running',cols:80,rows:24,observedAt:1,latestOutputBytes:100+bytes.length,acceptedInputBytes:0,nativeService:null},
    terminal:{type:'basic-vt',checkpoint:{runId:'target-run',throughByte:100,resizeRevision:0,size:{cols:80,rows:24},
      restoreSize:{cols:80,rows:24},restoreScrollbackRows:null,resizeAfterRestoreBytes:0},restoreBytes:seed,resizes:[]},
    gap:null,resizeRevision:0,replay:[{type:'data',runId:'target-run',startByte:100,endByte:100+bytes.length,dataBytes:bytes}]}}
  emit(event)
  expect(matching).toEqual([event]);expect(matching[0]).toBe(event)
  expect(unrelated).toEqual([]);expect(global).toEqual([])
  expect(subscribe).toHaveBeenCalledTimes(1)
})
