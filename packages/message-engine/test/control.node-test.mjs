import { keys } from './keys.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canAppend, decide, deliveryKey, isDeliveryBinding, orderReceipts, sameInputKey } from '../dist/index.js'

const key = { kind: 'prompt', agentSessionId: 'agent', expectedRun: { runId: 'r1' }, submissionId: 'm' }
const message = { kind: 'message', agentSessionId: 'agent', expectedRun: key.expectedRun, messageId: 'm' }
const initial = (input = key) => ({ ref: { key: input, waitGeneration: 1 }, state: 'enabled', at: 1 })
const reopen = value => JSON.parse(JSON.stringify(value))
const propose = (control, command) => decide(keys, control, { ref: control.ref, at: 1, ...command })
const stop = { kind: 'stop', settled: false, claimed: false }
const resume = { kind: 'resume', mode: 'author-reenable' }
const dispatch = { kind: 'dispatch', gateId: 'g', handoff: { transport: 'external' } }
const retry = (control, attemptId) => ({ kind: 'retry', attemptId,
  proof: { outcome: 'not-applied', gateId: control.gateId, key: deliveryKey(keys, control) } })
const receipt = (control, status, extra) => ({ key: control.ref.key, ref: control.ref, control, status, persistence: 'confirmed', claimed: false, effectObserved: false, ...extra })

for (const input of [key, message]) test(input.kind + ' survives every durable cut with a single legal successor', () => {
  const start = initial(input)
  const paused = propose(start, stop)
  assert.equal(paused.outcome, 'stopped-before-dispatch')
  assert.equal(propose(reopen(paused.control), stop).control, undefined)
  assert.equal(propose(paused.control, dispatch).kind, 'rejected')
  assert.equal(propose(paused.control, { ...resume, mode: 'recipient-continue' }).reason, 'stopped')
  const enabled = propose(reopen(paused.control), resume).control
  assert.equal(enabled.ref.waitGeneration, 2)
  assert.deepEqual(propose(enabled, { ...stop, ref: start.ref }), { kind: 'stop', outcome: 'stale-generation' })
  assert.equal(propose(enabled, { ...stop, settled: true }).outcome, 'already-settled')
  assert.equal(propose(enabled, { ...stop, claimed: true }).outcome, 'observation-stopped')
  const target = { ...input, expectedRun: { runId: 'r2' } }
  const gate = propose(reopen(enabled), { ...dispatch, deliveryKey: target }).control
  assert.deepEqual(deliveryKey(keys, gate), target)
  assert.equal(propose(reopen(gate), stop).outcome, 'observation-stopped')
  for (const action of [dispatch, resume, { kind: 'wait', waiting: 'pending' }]) assert.equal(propose(gate, action).kind, 'rejected')
  const action = retry(gate, 'attempt')
  for (const patch of [{ outcome: 'unknown' }, { outcome: 'partial' }, { gateId: 'other' }, { key: input }]) {
    assert.equal(propose(gate, { ...action, proof: { ...action.proof, ...patch } }).kind, 'rejected')
  }
  const successor = propose(reopen(gate), action).control
  assert.deepEqual(deliveryKey(keys, successor), { ...input, attemptId: 'attempt' })
  assert.deepEqual(successor.retry.previousKey, target)
  assert.equal(propose(successor, { ...action, ref: gate.ref }).reason, 'stale')
  assert.equal(canAppend(keys, gate, { ...successor, retry: { ...successor.retry, previousKey: input } }), false)
  assert.equal(canAppend(keys, gate, { ...successor, retry: undefined }), false)
  assert.equal(canAppend(keys, gate, { ...successor, ref: { key: input, waitGeneration: 4 } }), false)
  for (const [a, b] of [[start, paused.control], [paused.control, enabled], [enabled, gate], [gate, successor]]) {
    assert.equal(canAppend(keys, reopen(a), reopen(b)), true)
  }
})

test('physical IDs do not confer ownership, and unsafe generations never advance', () => {
  const attempt = { ...key, attemptId: 'a' }
  for (const other of [message, { ...key, submissionId: 'foreign' }, { ...key, agentSessionId: 'other' }]) {
    assert.equal(isDeliveryBinding(keys, key, { ...other, attemptId: 'a' }), false)
    assert.equal(sameInputKey(keys, attempt, { ...other, attemptId: 'a' }), false)
  }
  const last = { ...initial(), state: 'stopped-before-dispatch', ref: { key, waitGeneration: Number.MAX_SAFE_INTEGER } }
  assert.equal(propose(last, resume).kind, 'rejected')
  assert.equal(propose(initial(), { ...dispatch, deliveryKey: attempt }).kind, 'rejected')
})

test('receipt ordering protects an existing gate, claim and waiting reason against late replies', () => {
  const start = initial(), waiting = receipt(start, 'waiting')
  const reason = receipt(propose(start, { kind: 'wait', waiting: 'explicit-rejoin' }).control, 'waiting')
  const gate = propose(start, dispatch).control
  const unknown = receipt(gate, 'unknown', { persistence: 'observed' })
  const successor = receipt(propose(gate, retry(gate, 'retry')).control, 'waiting')
  assert.equal(orderReceipts(keys, reason, waiting), 'stale')
  assert.equal(orderReceipts(keys, unknown, waiting), 'retain')
  assert.equal(orderReceipts(keys, unknown, receipt(gate, 'unknown')), 'same-attempt')
  assert.equal(orderReceipts(keys, unknown, receipt({ ...gate, gateId: 'other' }, 'unknown')), 'conflict')
  assert.equal(orderReceipts(keys, unknown, receipt({ ...gate, deliveryKey: { ...key, expectedRun: { runId: 'r2' } } }, 'unknown')), 'conflict')
  assert.equal(orderReceipts(keys, { ...unknown, claimed: true }, receipt(gate, 'unknown')), 'retain')
  assert.equal(orderReceipts(keys, unknown, successor), 'advance')
  assert.equal(orderReceipts(keys, successor, unknown), 'stale')
  for (const status of ['terminal-confirmed', 'launch-carried', 'admitted']) {
    assert.equal(orderReceipts(keys, receipt(gate, 'delivered', { outcome: status }), successor), 'conflict')
  }
  assert.equal(orderReceipts(keys, unknown, { ...unknown, key: message }), 'conflict')
  assert.equal(orderReceipts(keys, unknown, { ...unknown, ref: { key, waitGeneration: 99 } }), 'conflict')
})

test('each decision reads only one predecessor and retains bounded state across 10,000 refusal cycles', () => {
  let current = initial()
  for (let i = 0; i < 10000; i++) {
    const gate = propose(current, { ...dispatch, gateId: String(i) }).control
    const next = propose(gate, retry(gate, String(i))).control
    assert.equal(next.ref.waitGeneration, i + 2)
    assert.equal(next.retry.previousKey.attemptId, i ? String(i - 1) : undefined)
    current = next
    if (i === 100 || i === 9999) {
      const restored = reopen(current)
      assert.deepEqual(Object.keys(restored.retry).sort(), ['attemptId', 'previousGateId', 'previousKey', 'previousWaitGeneration'])
      assert.deepEqual(restored.retry.previousKey, { ...key, attemptId: String(i - 1) })
      current = restored
    }
  }
})

test('control positions are comparable only inside one journal and never erase an admission', () => {
  const start = initial()
  const older = propose(start, { kind: 'wait', waiting: 'offline' }).control
  const newer = propose(older, { kind: 'wait', waiting: 'rejoin' }).control
  const read = (control, sequence, incarnation = 'a', queueId = 'q') =>
    receipt(control, 'waiting', { controlPosition: { queueId, incarnation, sequence } })
  assert.equal(orderReceipts(keys, read(newer, 9), read(older, 8)), 'stale')
  assert.equal(orderReceipts(keys, read(newer, 9), read(older, 8, 'b')), 'conflict')
  assert.equal(orderReceipts(keys, read(newer, 9), read(older, 8, 'a', 'p')), 'conflict')
  assert.equal(orderReceipts(keys, read(newer, 9), { ...read(older, 8), status: 'unknown', claimed: true }), 'same-attempt')
})

test('retry uses the application codec, including a non-object physical key', () => {
  const numeric = {
    parts: n => ({ scope: 'shop', producer: 'order', id: '88', target: 'depot', ...(n === 1 ? {} : { attemptId: String(n) }) }),
    withAttempt: (_, id) => Number(id)
  }
  const start = initial(1)
  const gate = decide(numeric, start, { ...dispatch, ref: start.ref, at: 2 }).control
  const command = { kind: 'retry', attemptId: '0', proof: { key: 1, outcome: 'not-applied', gateId: 'g' }, ref: gate.ref, at: 3 }
  const next = decide(numeric, gate, command).control
  assert.equal(deliveryKey(numeric, next), 0)
  assert.equal(decide(numeric, next, { ...dispatch, gateId: 'g2', ref: next.ref, at: 4, deliveryKey: 0 }).control.deliveryKey, 0)
  assert.equal(decide({ ...numeric, withAttempt: () => 2 }, gate, command).kind, 'rejected')
})
