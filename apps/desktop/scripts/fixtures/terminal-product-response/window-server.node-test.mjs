import assert from 'node:assert/strict'
import { test } from 'node:test'
import { markerBits } from './marker.mjs'
import { joinScreenFrames, verifyScreenBudget } from './window-server.mjs'

const code = key => parseInt(markerBits(key.charCodeAt(0)).join(''), 2)
const clocks = [{ before: 0, after: 1, native: 1000 }, { before: 200, after: 201, native: 1200 }]
const sample = (key, dispatchAtMainMs) => ({ key, dispatchAtMainMs })

test('two keys across a capture gap retain the first shared display and fail the unchanged budget', () => {
  const samples = [sample('d', 10), sample('e', 32)]
  const runs = [{ label: 'idle', samples }]
  const timing = { callbackMinusDisplayMs: -1.98, callbackGapMs: 86, previousWorkMs: 0.2, idle: 1, otherSkipped: 2 }
  const hit = { display: 1083, previous: 1001, ...timing }
  const record = joinScreenFrames(runs, {
    frames: 2, skipped: 3, idle: 1, maxWorkMs: 0.5, seen: { [code('d')]: hit, [code('e')]: hit }
  }, clocks)
  assert.deepEqual(record.sharedMatches, [['d', 'e']])
  assert.deepEqual([record.idle, record.skipped, record.maxWorkMs], [1, 3, 0.5])
  assert.deepEqual(samples.map(s => s.windowServerMsBound), [[73, 74], [51, 52]])
  for (const s of samples) {
    assert.equal(s.windowServerFrameGapMs, 82)
    assert.deepEqual(s.windowServerSampling, timing)
  }
  assert.throws(() => verifyScreenBudget(runs, ['de']), /No confirmed frame between dispatch and match for d, e/)
})

test('late delivery, pre-dispatch frames and missing markers cannot manufacture presentation times', () => {
  const samples = [sample('a', 10), sample('b', 40), sample('c', 55)]
  const hit = { display: 1030, previous: 1022, callbackMinusDisplayMs: 115, callbackGapMs: 120 }
  const record = joinScreenFrames([{ samples }], {
    frames: 2, skipped: 0, idle: 0, maxWorkMs: 0.2, seen: { [code('a')]: hit, [code('b')]: hit }
  }, clocks)
  assert.deepEqual(record.sharedMatches, [])
  assert.equal(record.matched, 1)
  assert.deepEqual(samples.map(s => s.windowServerMsBound), [[20, 21], null, null])
  assert.deepEqual(samples.map(s => s.windowServerSampling?.callbackMinusDisplayMs), [115, undefined, undefined])
})
