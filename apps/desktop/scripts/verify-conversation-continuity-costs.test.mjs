import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readingObservationCosts } from './verify-conversation-continuity-costs.mjs'
import { POST_EARLIER_OBSERVATION_MS } from './fixtures/conversation-progressive-reading/task-observation.mjs'

const anchors = { activityAt: 100, latestAt: 250, appendAt: 300, liveAt: 330, wheelAt: 380, earlierAt: 420 }
const deadline = anchors.earlierAt + POST_EARLIER_OBSERVATION_MS
const buffered = { startTime: 15, duration: 80 }
const cold = { startTime: 121, duration: 86 }
function frozenSample(frameEnds = [101, 120, 206, 227, 250, 270, 293, 313, 329, 350, 371, 392, 417], first = 85) {
  return { frameEnds, frames: frameEnds.map((end, index) => end - (index ? frameEnds[index - 1] : first)),
    longTaskEntries: [buffered, cold] }
}
function extendedSample(edits = {}) {
  return { activityAt: anchors.activityAt, earlierAt: anchors.earlierAt, deadline, visible: true, presented: true, longTaskObservation: true,
    frameEnds: Array.from({ length: 14 }, (_, i) => 430 + i * 20), observedThrough: 691, longTaskEntries: [cold], ...edits }
}

test('reports complete gaps and blocking after the original Activity intent while leaving the old whole-trial sample frozen', () => {
  const legacy = frozenSample(), unchanged = structuredClone(legacy)
  const evidence = readingObservationCosts(legacy, extendedSample(), anchors)
  assert.deepEqual(legacy, unchanged)
  assert.deepEqual(evidence.stages.activityToLatest,
    { elapsedMs: 150, maxFrameGapMs: 86, frameExcessMs: 36, blockingMs: 36 })
  assert.deepEqual(evidence.stages.afterEarlier,
    { elapsedMs: POST_EARLIER_OBSERVATION_MS, maxFrameGapMs: 20, frameExcessMs: 0, blockingMs: 0 })
  assert.throws(() => readingObservationCosts(legacy, extendedSample({ longTaskEntries: [cold, buffered] }), anchors),
    /overlapping the original reading window/)
})

test('requires actual visible frames across the fixed post-Earlier deadline', () => {
  const frozen = frozenSample()
  for (const sample of [extendedSample({ visible: false }), extendedSample({ presented: false })]) {
    assert.throws(() => readingObservationCosts(frozen, sample, anchors), /reading workface visible/)
  }
  assert.throws(() => readingObservationCosts(frozen, extendedSample({ frameEnds: [] }), anchors), /both contain actual Renderer frames/)
  assert.throws(() => readingObservationCosts(frozen, extendedSample({ frameEnds: [430, 450, 660] }), anchors),
    /actually cover the post-Earlier deadline/)
  assert.throws(() => readingObservationCosts(frozen, extendedSample({ deadline: deadline - 20 }), anchors),
    /same post-Earlier opportunity/)
  assert.throws(() => readingObservationCosts(frozen, extendedSample({ observedThrough: deadline }), anchors),
    /actually cover the post-Earlier deadline/)
  assert.throws(() => readingObservationCosts(frozen, extendedSample({ longTaskObservation: false }), anchors),
    /completed long tasks overlapping/)
})

test('keeps cold timing visible before the first rAF and rejects an omitted original cold task', () => {
  const frozen = frozenSample([222, 238, 250, 270, 293, 313, 329, 350, 371, 392, 417], 208)
  const evidence = readingObservationCosts(frozen, extendedSample(), anchors)
  assert.equal(evidence.firstFrameWaitMs, 108)
  assert.equal(evidence.stages.activityToLatest.blockingMs, 36)
  assert.throws(() => readingObservationCosts(frozen, extendedSample({ longTaskEntries: [] }), anchors),
    /keep the already observed in-window long tasks/)
  assert.throws(() => readingObservationCosts(frozen, extendedSample({ activityAt: 208 }), anchors),
    /starts at the original Activity intent/)
})

test('captures a late gap that crosses the deadline without adding idle frames to the original P99 sample', () => {
  const frozen = frozenSample(), unchanged = structuredClone(frozen)
  // The task is still active when the fixed window ends, and visible when the
  // first actual Renderer frame after the deadline is observed.
  const late = { startTime: deadline - 60, duration: 95 }
  const receipt = extendedSample({ frameEnds: [430, 450, 470, 490, 510, 530, 550, 570, 590, 610, 710],
    observedThrough: 712, longTaskEntries: [cold, late] })
  const evidence = readingObservationCosts(frozen, receipt, anchors)
  assert.deepEqual(frozen, unchanged)
  assert.deepEqual(evidence.stages.afterEarlier,
    { elapsedMs: POST_EARLIER_OBSERVATION_MS, maxFrameGapMs: 100, frameExcessMs: 10, blockingMs: 10 })
})
