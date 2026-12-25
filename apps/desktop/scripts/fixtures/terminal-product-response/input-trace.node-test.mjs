import assert from 'node:assert/strict'
import { test } from 'node:test'
import { correlateInputTrace, observeInputTrace } from './input-trace.mjs'

function fixture() {
  const target = { previousKeys: 0, mainPid: 501, daemonInstanceId: 'daemon' }
  const window = { windowId: 1, webContentsId: 7, generation: 3 }
  const run = { runId: 'run', requested: 2, appliedInputBytes: 2, renderer: { focus: { windowId: 1, contentsId: 7 } },
    samples: ['a', 'b'].map((key, i) => ({ key, dataAtRendererMs: 100 + i,
      keyEvents: { xtermKey: { count: 1, target: true, trusted: true } }, windowServerMsBound: [12, 13] })) }
  const requests = (kind, prepare) => ({
    recent: [2, 1].map(sequence => ({
      kind, runId: 'run', sessionId: null, hostId: 'local', id: sequence, result: 'completed',
      parentMatch: 'unique', parent: { observerId: 'renderer1234', source: 'user', sequence }, ...prepare(sequence)
    })), active: [], omittedActive: 0, omittedRecent: 0
  })
  const renderer = requests('user', () => ({ totalMs: 132, bytes: null }))
  const main = requests('user', sequence => ({ totalMs: 129, bytes: 1, id: sequence + 100,
    sender: { webContentsId: 7, window: { ...window } }, phases: { 'host-call': 120 } }))
  const host = requests('terminal', sequence => ({ totalMs: 65, bytes: 1, id: sequence + 200, hostId: null,
    ownerInstanceId: 'daemon', phases: { 'target-resolution': 30 * sequence, 'native-input': 0 } }))
  host.recent.reverse()
  const observation = { scope: { kind: 'unix-host', hostId: 'local', mainPid: target.mainPid }, window,
    renderer: { state: 'available', data: { window, performance: { inputRequestDetails: renderer, inputRequests: { user: { started: 2 } } } } },
    diagnostics: { state: 'available', data: { main: { processId: target.mainPid, input: main },
      hosts: [{ hostId: 'local', data: { processId: 502, input: host } }] } } }
  return { target, run, renderer, main, host, observation }
}

test('joins a reordered Host reply by the Renderer request without adding nested stages or moving display times', () => {
  const { run, target, observation } = fixture()
  const coverage = correlateInputTrace(run, target, observation)
  assert.equal(coverage.matched, 2)
  const [first, second] = run.samples.map(sample => sample.inputTrace)
  assert.deepEqual([first.renderer.id, first.main.id, first.host.id], [1, 101, 201])
  assert.deepEqual([first.host.phases['target-resolution'], second.host.phases['target-resolution']], [30, 60])
  assert.equal(first.host.phases['native-input'], 0)
  assert.equal(first.host.phases['current-run'], null)
  assert.equal(first.hostCallOutsideRecorderMs, 55)
  assert.deepEqual(run.samples[0].windowServerMsBound, [12, 13])
})

test('retains unknown, ambiguous, incomplete and wrong-owner receipts without attributing their timing to a key', () => {
  for (const [state, change] of [
    ['ambiguous', f => f.host.recent.push({ ...f.host.recent[0], id: 300 })],
    ['ambiguous', f => { f.main.recent[1].parentMatch = 'ambiguous' }],
    ['unknown-omitted', f => { f.renderer.omittedRecent = 8 }],
    ['unknown-omitted', f => { f.host.recent[0].parentMatch = 'unknown-omitted' }],
    ['missing', f => { f.host.recent[0].parent.observerId = 'other' }],
    ['missing', f => { f.host.recent[0].parent.source = 'paste' }],
    ['missing', f => { f.host.recent.shift() }],
    ['pending', f => { f.host.recent[0].result = 'pending' }],
    ['wrong-owner', f => { f.host.recent[0].ownerInstanceId = 'new daemon' }],
    ['wrong-owner', f => { f.host.recent[0].runId = 'other' }],
    ['wrong-owner', f => { f.main.recent[1].sender.window.generation++ }],
    ['wrong-owner', f => { f.main.recent[1].bytes = 2 }]
  ]) {
    const f = fixture()
    change(f)
    correlateInputTrace(f.run, f.target, f.observation)
    assert.equal(f.run.samples[0].inputTrace.state, state)
    assert.equal(f.run.samples[0].inputTrace.host, undefined)
  }
})

test('a different private process or a gap in the key stream prevents positional guessing', () => {
  for (const change of [
    f => { f.target.mainPid++ },
    f => { f.observation.renderer.state = 'stale' },
    f => { f.run.appliedInputBytes++ },
    f => { f.target.previousKeys++ },
    f => { f.run.samples[0].dataAtRendererMs = null },
    f => { f.run.samples[0].keyEvents.xtermKey.count++ }
  ]) {
    const f = fixture()
    change(f)
    assert.notEqual(correlateInputTrace(f.run, f.target, f.observation).state, 'matched')
    assert.ok(f.run.samples.every(s => !s.inputTrace))
  }
})

test('the original metrics stream can start pending, deliver a snapshot and dispose even on partial coverage', async () => {
  for (const cancel of [true, false]) {
    const f = fixture(), controller = new AbortController()
    let disposed = 0
    const control = { async subscribe(method, params, handlers) {
      assert.equal(method, 'system.metrics.watch')
      assert.deepEqual(params, {})
      handlers.onInitial({ observation: { ...f.observation, renderer: { state: 'pending' } } })
      if (cancel) controller.abort()
      else handlers.onEvent({ type: 'snapshot', data: f.observation })
      return { async dispose() { disposed++ } }
    } }
    const result = await observeInputTrace(control, f.run, f.target, controller.signal)
    assert.equal(result.state, cancel ? 'unavailable' : 'matched')
    assert.equal(disposed, 1)
  }
  const f = fixture()
  assert.equal((await observeInputTrace({ async subscribe() { throw new Error('offline') } }, f.run, f.target)).state, 'unavailable')
})
