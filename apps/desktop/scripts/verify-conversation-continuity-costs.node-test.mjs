import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareReadingTrials, earlierReadTiming, nextScreenCosts, readingObservationCosts, verifyDirectionReadings } from './verify-conversation-continuity-costs.mjs'
import { POST_READABLE_OBSERVATION_MS } from './fixtures/conversation-progressive-reading/task-observation.mjs'

const anchors = { activityAt: 100, latestAt: 250, appendAt: 300, liveAt: 330, wheelAt: 600, earlierAt: 640 }
const deadline = anchors.earlierAt + POST_READABLE_OBSERVATION_MS
const buffered = { startTime: 15, duration: 80 }
const cold = { startTime: 121, duration: 86 }
const smoothTail = Array.from({ length: 11 }, (_, i) => 437 + i * 20)

test('attributes an in-place prefetch separately from the wait after the original wheel', () => {
  const read = { started: anchors.wheelAt - 80, ended: anchors.wheelAt - 15, input: { preserveCurrent: true } }
  assert.deepEqual(earlierReadTiming(read, anchors.wheelAt), { waitMs: 0, prefetchedMs: 15 })
  assert.deepEqual(earlierReadTiming({ ...read, ended: anchors.wheelAt + 20, input: {} }, anchors.wheelAt), { waitMs: 20, prefetchedMs: 0 })
  assert.throws(() => earlierReadTiming({ ...read, input: {} }, anchors.wheelAt), /Only an in-place read/)
})
function frozenSample(frameEnds = [101, 120, 206, 227, 250, 270, 293, 313, 329, 350, 371, 392, 417, ...smoothTail], first = 85) {
  return { frameEnds, frames: frameEnds.map((end, index) => end - (index ? frameEnds[index - 1] : first)),
    longTaskEntries: [buffered, cold] }
}
function extendedSample(edits = {}) {
  return { activityAt: anchors.activityAt, earlierAt: anchors.earlierAt, deadline, visible: true, presented: true, longTaskObservation: true,
    frameEnds: Array.from({ length: 14 }, (_, i) => anchors.earlierAt + 10 + i * 20), observedThrough: deadline + 21, longTaskEntries: [cold], ...edits }
}

test('reports complete gaps and blocking after the original Activity intent while leaving the old whole-trial sample frozen', () => {
  const legacy = frozenSample(), unchanged = structuredClone(legacy)
  const evidence = readingObservationCosts(legacy, extendedSample(), anchors)
  assert.deepEqual(legacy, unchanged)
  assert.deepEqual(evidence.stages.activityToLatest,
    { elapsedMs: 150, maxFrameGapMs: 86, frameExcessMs: 36, blockingMs: 36 })
  assert.deepEqual(evidence.stages.afterEarlier,
    { elapsedMs: POST_READABLE_OBSERVATION_MS, maxFrameGapMs: 20, frameExcessMs: 0, blockingMs: 0 })
  assert.throws(() => readingObservationCosts(legacy, extendedSample({ longTaskEntries: [cold, buffered] }), anchors),
    /overlapping the original reading window/)
})

test('requires actual visible frames across the fixed post-Earlier deadline', () => {
  const frozen = frozenSample()
  for (const sample of [extendedSample({ visible: false }), extendedSample({ presented: false })]) {
    assert.throws(() => readingObservationCosts(frozen, sample, anchors), /reading workface visible/)
  }
  assert.throws(() => readingObservationCosts(frozen, extendedSample({ frameEnds: [] }), anchors), /both contain actual Renderer frames/)
  assert.throws(() => readingObservationCosts(frozen, extendedSample({ frameEnds: [anchors.earlierAt + 10, deadline - 10] }), anchors),
    /actually cover the post-Earlier deadline/)
  assert.throws(() => readingObservationCosts(frozen, extendedSample({ deadline: deadline - 20 }), anchors),
    /same post-Earlier opportunity/)
  assert.throws(() => readingObservationCosts(frozen, extendedSample({ observedThrough: deadline }), anchors),
    /actually cover the post-Earlier deadline/)
  assert.throws(() => readingObservationCosts(frozen, extendedSample({ longTaskObservation: false }), anchors),
    /completed long tasks overlapping/)
})

test('keeps cold timing visible before the first rAF and rejects an omitted original cold task', () => {
  const frozen = frozenSample([222, 238, 250, 270, 293, 313, 329, 350, 371, 392, 417, ...smoothTail], 208)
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
  const receipt = extendedSample({ frameEnds: [10, 30, 50, 70, 90, 110, 130, 150, 170, 190, 290].map(offset => anchors.earlierAt + offset),
    observedThrough: deadline + 42, longTaskEntries: [cold, late] })
  const evidence = readingObservationCosts(frozen, receipt, anchors)
  assert.deepEqual(frozen, unchanged)
  assert.deepEqual(evidence.stages.afterEarlier,
    { elapsedMs: POST_READABLE_OBSERVATION_MS, maxFrameGapMs: 100, frameExcessMs: 10, blockingMs: 10 })
})

function measuredSide({ healthyFrames = 0, lateGap = false, appendBlock = false } = {}) {
  const wait = healthyFrames * 16
  const phases = { ...anchors, appendAt: anchors.appendAt + wait, liveAt: anchors.liveAt + wait,
    wheelAt: anchors.wheelAt + wait, earlierAt: anchors.earlierAt + wait }
  const appendTask = { startTime: 429, duration: 98 }
  const original = frozenSample().frameEnds.filter(at => !appendBlock ||
    at <= appendTask.startTime || at >= appendTask.startTime + appendTask.duration)
  const frozen = frozenSample([
    ...original.filter(at => at <= anchors.latestAt),
    ...Array.from({ length: healthyFrames }, (_, index) => anchors.latestAt + (index + 1) * 16),
    ...original.filter(at => at > anchors.latestAt).map(at => at + wait),
  ])
  const tail = extendedSample()
  if (appendBlock) frozen.longTaskEntries.push({ ...appendTask, startTime: appendTask.startTime + wait })
  const observation = { ...tail, earlierAt: phases.earlierAt, deadline: deadline + wait,
    observedThrough: tail.observedThrough + wait,
    frameEnds: tail.frameEnds.filter(at => !lateGap || at <= anchors.earlierAt + 50 || at >= anchors.earlierAt + 170).map(at => at + wait),
    longTaskEntries: appendBlock ? [cold, frozen.longTaskEntries.at(-1)] : [cold] }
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

function adjacentSide(startedAt, continuationToTextMs, blockingMs = 0, gap = 16) {
  return { ...measuredSide(), startedAt, nextScreen: { continuationToTextMs, phases: {
    continueReading: { maxFrameGapMs: 16, frameExcessMs: 0, blockingMs: 0 },
    afterVisible: { maxFrameGapMs: gap, frameExcessMs: Math.max(0, gap - 50), blockingMs },
  } } }
}

test('only comparable gestures count toward a repeated regression in both run orders', () => {
  const pairs = [[0, 1, 35], [3, 2, 43], [4, 5, 38]].map(([before, after, ms]) => ({
    baseline: adjacentSide(before, ms), candidate: adjacentSide(after, ms + 20, 65),
  }))
  assert.deepEqual(compareReadingTrials(pairs).regressions.sort(), ['afterVisible.blockingMs', 'continuationToTextMs'])
  const candidateVisible = { baseline: adjacentSide(7, 90), candidate: adjacentSide(6, null) }
  const baselineVisible = { baseline: adjacentSide(8, null), candidate: adjacentSide(9, 1000) }
  const mixed = compareReadingTrials([pairs[0], candidateVisible, pairs[1], baselineVisible, pairs[2]])
  assert.deepEqual(mixed.regressions, ['continuationToTextMs'])
  assert.deepEqual(mixed.continuation, { trialIndexes: [0, 2, 4], canAssessRegression: true })
  assert.deepEqual(mixed.metrics.continuationToTextMs.baseline, [35, 43, 38])
  assert.deepEqual(mixed.metrics.continuationToTextMs.candidate, [55, 63, 58])
  assert.deepEqual(mixed.metrics['afterVisible.blockingMs'].candidate, [65, 0, 65, 0, 65])
  assert.deepEqual(mixed.metrics['continueReading.blockingMs'].candidate, [0, 0, 0])
  const few = compareReadingTrials([pairs[0], pairs[1], candidateVisible])
  assert.deepEqual(few.metrics.continuationToTextMs.candidate, [55, 63])
  assert.equal(few.continuation.canAssessRegression, false)
  assert.deepEqual(few.regressions, [])
  const oneOrder = compareReadingTrials([pairs[0], pairs[2], candidateVisible,
    { baseline: adjacentSide(8, 36), candidate: adjacentSide(9, 56) }])
  assert.deepEqual(oneOrder.metrics.continuationToTextMs.candidate, [55, 58, 56])
  assert.equal(oneOrder.continuation.canAssessRegression, false)
  assert.deepEqual(oneOrder.regressions, [])
})

test('reports a single visible-frame spike but only rejects repeated gaps, including already visible text', () => {
  const pairs = [[0, 1], [3, 2], [4, 5]].map(([before, after]) =>
    ({ baseline: adjacentSide(before, null), candidate: adjacentSide(after, null, 65, 110) }))
  const repeated = compareReadingTrials(pairs)
  assert.equal(repeated.metrics.continuationToTextMs, undefined)
  assert.deepEqual(repeated.regressions.sort(), ['afterVisible.blockingMs', 'afterVisible.frameExcessMs', 'afterVisible.maxFrameGapMs'])
  const isolated = compareReadingTrials(pairs.map((pair, i) => i === 2 ? pair : { ...pair, candidate: adjacentSide(pair.candidate.startedAt, null) }))
  assert.deepEqual(isolated.metrics['afterVisible.maxFrameGapMs'].candidate, [16, 16, 110])
  assert.deepEqual(isolated.metrics['afterVisible.frameExcessMs'].candidate, [0, 0, 60])
  assert.deepEqual(isolated.regressions, [])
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


test('rejects recurring frame gaps and long tasks after the appended original becomes readable', () => {
  const pairs = Array.from({ length: 3 }, () => ({
    baseline: measuredSide(), candidate: measuredSide({ appendBlock: true }),
  }))
  const result = compareReadingTrials(pairs)
  assert.deepEqual(result.regressions.sort(),
    ['afterAppend.blockingMs', 'afterAppend.frameExcessMs', 'afterAppend.maxFrameGapMs'])
  assert.deepEqual(result.metrics['afterAppend.blockingMs'].candidate, [48, 48, 48])
  assert.deepEqual(result.metrics['wheelToEarlier.blockingMs'].candidate, [0, 0, 0])
  const isolated = compareReadingTrials([pairs[0], ...pairs.slice(1).map(({ baseline }) => ({ baseline, candidate: baseline }))])
  assert.deepEqual(isolated.regressions, [], 'One noisy append must not block a repeatable comparison')
})

test('requires the fixed post-append phase before the first Earlier input', () => {
  assert.throws(() => readingObservationCosts(frozenSample(), extendedSample(), {
    ...anchors, wheelAt: anchors.liveAt + POST_READABLE_OBSERVATION_MS - 1,
  }), /Earlier must start after the fixed observation/)
})

test('the next-screen witness requires the adjacent visible passage after the frozen preparation sample', () => {
  const frame = { windowId: 'original', revision: 4, cut: 'native' }
  const sample = {
    continuity: { wheelAt: 600, older: { ...frame, at: 640 } },
    phaseObservation: extendedSample(), taskMetrics: { values: { Timestamp: 1, LayoutCount: 7, LayoutDuration: 0 } },
    events: [{ type: 'wheel', at: 930, detail: { trusted: true, deltaY: -270 } }],
    reads: [{ window: { id: 'original', revision: 4, complete: true }, ended: 635 }],
    nextScreen: {
      before: ['dense-answer-95', 'dense-answer-96'], prepared: { readable: null }, startedAt: 920, wheels: [{ at: 930, deltaY: -270 }], reads: [],
      readable: { ...frame, at: 975, recordId: 'dense-answer-94', text: '阅读结论 94：原记录保持完整，过程可展开。',
        rect: { top: 300, bottom: 325, left: 50, right: 215 }, viewport: { top: 200, bottom: 600, left: 0, right: 300 } },
      observation: extendedSample({ earlierAt: 975, deadline: 1225, observedThrough: 1230, frameEnds: [940, 980, 1060, 1130, 1180, 1228],
        longTaskEntries: [{ startTime: 990, duration: 70 }] }),
      counters: { before: { Timestamp: 2, LayoutDuration: 0, LayoutCount: 8 }, after: { Timestamp: 3, LayoutDuration: .011, LayoutCount: 10 } },
    }
  }
  const result = nextScreenCosts('dense', sample)
  assert.equal(result.continuationToTextMs, 45)
  assert.equal(result.wheelToTextIncludingObservationMs, 375)
  assert.equal(result.phases.afterVisible.blockingMs, 20)
  assert.equal(result.phases.afterVisible.maxFrameGapMs, 80)
  assert.equal(result.phases.afterVisible.frameExcessMs, 50)
  const crossing = structuredClone(sample)
  crossing.nextScreen.observation.frameEnds = [1020, 1070, 1120, 1170, 1220, 1228]
  const visible = nextScreenCosts('dense', crossing).phases.afterVisible
  assert.equal(visible.maxFrameGapMs, 110, 'Keep the full interval crossing the visible text witness')
  assert.equal(visible.frameExcessMs, 45, 'Only excess after the text became visible counts')
  assert.equal(result.layoutMs, 11)
  assert.throws(() => nextScreenCosts('dense', { ...sample, nextScreen: null }), /adjacent visible screen/)
  const alreadyVisible = structuredClone(sample)
  alreadyVisible.events = []
  alreadyVisible.nextScreen.wheels = []
  alreadyVisible.nextScreen.prepared.readable = alreadyVisible.nextScreen.readable
  assert.equal(nextScreenCosts('dense', alreadyVisible).continuationToTextMs, null)
  for (const corrupt of [
    data => { data.nextScreen.readable.recordId = 'dense-answer-93' },
    data => { data.nextScreen.readable.text = 'other body' },
    data => { data.nextScreen.readable.rect.top = 10 },
    data => { data.nextScreen.readable.cut = 'other cut' },
    data => { data.events[0].detail.trusted = false },
    data => { data.events = [] },
    data => { data.events = []; data.nextScreen.wheels = [] },
    data => { data.nextScreen.counters.before.Timestamp = .1 },
    data => { data.nextScreen.observation.frameEnds.pop() },
    data => { data.nextScreen.counters.after.LayoutCount = 7 },
  ]) {
    const changed = structuredClone(sample)
    corrupt(changed)
    assert.throws(() => nextScreenCosts('dense', changed))
  }
})

test('restart verification requires the original return gestures and the post-return native append', () => {
  const original = { recordId: 'dense-answer-96', windowId: 'same', cut: 'first' }
  const step = (type, before, answer) => ({
    gesture: { type, detail: { trusted: true } }, edge: { near: true }, request: { completedAt: 100, revision: 2 },
    before: before.map(id => 'dense-answer-' + id), wheels: [],
    readable: { ...original, recordId: 'dense-answer-' + answer, revision: 2, at: 120,
      text: '阅读结论 ' + answer + '：原记录保持完整，过程可展开。', rect: { top: 2, bottom: 20, left: 2, right: 99 },
      viewport: { top: 0, bottom: 600, left: 0, right: 300 } }
  })
  const wheel = { at: 105, deltaY: 100 }
  const uphill = { at: 90, deltaY: -100 }
  const followed = { ...original, recordId: 'dense-direction-appended-answer', text: '追加正文', cut: 'second', at: 200 }
  const observed = { original,
    keyboard: { ...step('keydown', [96], 95), anchor: {
      before: { text: '原文', rect: { top: 50 } }, after: { sameNode: true, top: 50, text: '原文' } },
      request: { completedAt: 70, revision: 1 }, readable: { ...step('keydown', [96], 95).readable, at: 80, revision: 1 } },
    touch: { ...step('touchmove', [95, 96], 94), gesture: { type: 'touchmove', at: 95, detail: { trusted: true } },
      approach: { wheels: [uphill] } }, older: [step('wheel', [94, 95, 96], 93)],
    newer: [{ ...step('wheel', [93, 94, 95], 96), approach: { wheels: [wheel] } }],
    returned: { tail: 0, wheels: [] }, restored: { ...original, at: 160 }, followed }
  const events = [uphill, wheel].map(({ at, deltaY }) => ({ type: 'wheel', at, detail: { trusted: true, deltaY } }))
  const reopened = { directionInput: { restored: original, followed } }
  const verify = directionInput => verifyDirectionReadings('dense', { directionInput, events }, reopened)
  verify(observed)
  for (const change of [
    data => { data.newer[0].approach.wheels = [] },
    data => { data.touch.approach.wheels = [] },
    data => { data.touch.approach.wheels[0].at = 89 },
    data => { data.keyboard.readable.at = 91 },
    data => { data.touch.gesture.detail.trusted = false },
    data => { data.keyboard.anchor.after.top += 80 },
    data => { data.followed.cut = 'first' },
    data => { data.followed.text = '另一条' },
  ]) {
    const changed = structuredClone(observed)
    change(changed)
    assert.throws(() => verify(changed))
  }
})
