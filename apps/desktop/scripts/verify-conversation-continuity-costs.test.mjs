import assert from 'node:assert/strict'
import { test } from 'vitest'
import { compareReadingTrials, earlierReadTiming, readingObservationCosts } from './verify-conversation-continuity-costs.mjs'
import { POST_EARLIER_OBSERVATION_MS } from './fixtures/conversation-progressive-reading/task-observation.mjs'

const anchors = { activityAt: 100, latestAt: 250, appendAt: 300, liveAt: 330, wheelAt: 380, earlierAt: 420 }
const deadline = anchors.earlierAt + POST_EARLIER_OBSERVATION_MS
const buffered = { startTime: 15, duration: 80 }
const cold = { startTime: 121, duration: 86 }

test('attributes an in-place prefetch separately from the wait after the original wheel', () => {
  const read = { started: 300, ended: 365, input: { preserveCurrent: true } }
  assert.deepEqual(earlierReadTiming(read, anchors.wheelAt), { waitMs: 0, prefetchedMs: 15 })
  assert.deepEqual(earlierReadTiming({ ...read, ended: 400, input: {} }, anchors.wheelAt), { waitMs: 20, prefetchedMs: 0 })
  assert.throws(() => earlierReadTiming({ ...read, input: {} }, anchors.wheelAt), /Only an in-place read/)
})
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

function measuredSide({ healthyFrames = 0, lateGap = false } = {}) {
  const wait = healthyFrames * 16
  const phases = { ...anchors, appendAt: anchors.appendAt + wait, liveAt: anchors.liveAt + wait,
    wheelAt: anchors.wheelAt + wait, earlierAt: anchors.earlierAt + wait }
  const original = frozenSample().frameEnds
  const frozen = frozenSample([
    ...original.filter(at => at <= anchors.latestAt),
    ...Array.from({ length: healthyFrames }, (_, index) => anchors.latestAt + (index + 1) * 16),
    ...original.filter(at => at > anchors.latestAt).map(at => at + wait),
  ])
  const tail = extendedSample()
  const observation = { ...tail, earlierAt: phases.earlierAt, deadline: deadline + wait,
    observedThrough: tail.observedThrough + wait,
    frameEnds: tail.frameEnds.filter(at => !lateGap || at <= 470 || at >= 590).map(at => at + wait) }
  const frames = [...frozen.frames].sort((left, right) => left - right)
  const percentile = p => frames[Math.ceil(p * frames.length) - 1]
  return { costs: { frameP95: percentile(0.95), frameP99: percentile(0.99),
    latestEntryDomMs: phases.latestAt - phases.activityAt, wireItems: 8 },
  absolutePhases: readingObservationCosts(frozen, observation, phases) }
}

test('shortening healthy waiting changes raw percentiles without manufacturing a frame regression', () => {
  const pairs = Array.from({ length: 3 }, () => ({
    baseline: measuredSide({ healthyFrames: 100 }), candidate: measuredSide(),
  }))
  const result = compareReadingTrials(pairs)
  assert.deepEqual(result.regressions, [])
  for (const metric of ['frameP95', 'frameP99']) {
    assert.ok(result.metrics[metric].candidate.every((value, index) => value > result.metrics[metric].baseline[index]))
  }
  assert.deepEqual(result.metrics.firstFrameWaitMs.candidate, [0, 0, 0])
  assert.deepEqual(result.metrics['activityToLatest.maxFrameGapMs'].candidate, [86, 86, 86])

  const historical = pairs.map(({ baseline, candidate }) => ({ baseline: { costs: baseline.costs }, candidate: { costs: candidate.costs } }))
  assert.deepEqual(compareReadingTrials(historical).regressions.sort(), ['frameP95', 'frameP99'])
})

test('rejects a frame gap in the fixed observation after Earlier even when the frozen sample is unchanged', () => {
  const pairs = Array.from({ length: 3 }, () => ({ baseline: measuredSide(), candidate: measuredSide({ lateGap: true }) }))
  const result = compareReadingTrials(pairs)
  assert.deepEqual(result.metrics.frameP95.candidate, result.metrics.frameP95.baseline)
  assert.deepEqual(result.metrics.frameP99.candidate, result.metrics.frameP99.baseline)
  assert.deepEqual(result.metrics['afterEarlier.maxFrameGapMs'].candidate, [120, 120, 120])
  assert.deepEqual(result.metrics['afterEarlier.frameExcessMs'].candidate, [70, 70, 70])
  assert.deepEqual(result.metrics['afterEarlier.blockingMs'].candidate, [0, 0, 0])
  assert.deepEqual(result.regressions.sort(), ['afterEarlier.frameExcessMs', 'afterEarlier.maxFrameGapMs'])
})

test('still rejects latency and wire regressions with complete frame-phase evidence', () => {
  const pairs = Array.from({ length: 3 }, () => {
    const baseline = measuredSide(), candidate = measuredSide()
    candidate.costs.latestEntryDomMs += 40
    candidate.costs.wireItems += 1
    return { baseline, candidate }
  })
  assert.deepEqual(compareReadingTrials(pairs).regressions.sort(), ['latestEntryDomMs', 'wireItems'])
})
