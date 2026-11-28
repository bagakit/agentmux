import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { draft, sceneRows } from './fixtures/conversation-progressive-reading/scene.mjs'
import { POST_READABLE_OBSERVATION_MS } from './fixtures/conversation-progressive-reading/task-observation.mjs'

const scenes = ['dense', 'longbody']
const fixtureDirectory = 'apps/desktop/scripts/fixtures/conversation-progressive-reading/'
const requiredFixtureInputs = [
  ...['entry.tsx', 'main.ts', 'scene.mjs', 'directional-input.mjs', 'directional-reading.mjs', 'earlier-frame.mjs', 'task-observation.mjs', 'bootstrap.mjs']
    .map(file => fixtureDirectory + file),
  ...['verify-conversation-progressive-reading.mjs', 'candidate-package-resolve.mjs', 'probe-process.mjs', 'package-smoke-context.mjs']
    .map(file => 'apps/desktop/scripts/' + file),
  'apps/desktop/test/helpers/local-runtime-connector.ts', 'packages/core/test/fixtures/fake-codex-cli.mjs', 'test/fixture-values.mjs',
]

function quantile(samples, p) {
  const ordered = [...samples].sort((a, b) => a - b)
  return ordered[Math.ceil(p * ordered.length) - 1] ?? null
}

function assertFrameTimeline(frames, frameEnds) {
  assert.equal(frameEnds.length, frames.length)
  assert.ok(frameEnds.every((end, index) => Number.isFinite(end) && frames[index] > 0 &&
    (index === 0 || Math.abs(end - frames[index] - frameEnds[index - 1]) < 0.05)), 'Frame deltas must share one Renderer timeline')
}

export function earlierReadTiming(read, wheelAt) {
  assert.ok(read.started <= read.ended, 'Earlier has an ordered original read receipt')
  if (read.ended < wheelAt) assert.equal(read.input.preserveCurrent, true, 'Only an in-place read can supply Earlier before the wheel')
  return { waitMs: Math.max(0, read.ended - wheelAt), prefetchedMs: Math.max(0, wheelAt - read.ended) }
}

// A crossing frame keeps its full duration. Only excess wait and long-task
// blocking inside this stage count toward its cumulative cost.
function stageCosts(gaps, tasks, start, end) {
  const overlap = (from, to) => Math.max(0, Math.min(to, end) - Math.max(from, start))
  const maxFrameGapMs = gaps.reduce((max, [from, to]) => overlap(from, to) ? Math.max(max, to - from) : max, 0)
  const frameExcessMs = gaps.reduce((total, [from, to]) => total + overlap(from + 50, to), 0)
  const blockingMs = tasks.reduce((total, task) => total + overlap(task.startTime + 50, task.startTime + task.duration), 0)
  assert.ok(Number.isFinite(blockingMs))
  return { elapsedMs: end - start, maxFrameGapMs, frameExcessMs, blockingMs }
}

function readingPhaseCosts({ frames, frameEnds, longTaskEntries }, phases) {
  if (!frameEnds) return undefined
  assertFrameTimeline(frames, frameEnds)
  const gaps = frameEnds.map((end, index) => [end - frames[index], end])
  return Object.fromEntries(Object.entries(phases).map(([name, [start, end]]) => {
    assert.ok(Number.isFinite(start) && Number.isFinite(end) && start <= end, `Invalid reading phase: ${name}`)
    const intervals = gaps.map(([from, to]) => Math.min(to, end) - Math.max(from, start)).filter(duration => duration > 0)
    return [name, { ...stageCosts(gaps, longTaskEntries, start, end), frames: intervals.length,
      frameP95: quantile(intervals, 0.95), frameP99: quantile(intervals, 0.99) }]
  }))
}

export function readingObservationCosts(metrics, observation, { activityAt, latestAt, appendAt, liveAt, wheelAt, earlierAt }) {
  const appendDeadline = liveAt + POST_READABLE_OBSERVATION_MS
  const deadline = earlierAt + POST_READABLE_OBSERVATION_MS
  const boundaries = [activityAt, latestAt, appendAt, liveAt, wheelAt, earlierAt, deadline]
  assert.ok(boundaries.every((at, index) => Number.isFinite(at) && (!index || at >= boundaries[index - 1])),
    'Reading stages must share ordered Renderer times')
  assert.ok(wheelAt >= appendDeadline, 'Earlier must start after the fixed observation following a readable append')
  assert.ok(observation?.visible === true && observation.presented === true,
    'Phase observation must keep the original reading workface visible')
  assert.equal(observation.activityAt, activityAt, 'The absolute observation starts at the original Activity intent')
  assert.equal(observation.earlierAt, earlierAt, 'The post-Earlier observation uses the original readable witness')
  assert.equal(observation.deadline, deadline, 'Every trial observes the same post-Earlier opportunity')
  assert.ok(metrics.frameEnds?.length && metrics.frameEnds.length === metrics.frames.length && observation.frameEnds?.length,
    'The frozen and post-Earlier sequences must both contain actual Renderer frames')
  assertFrameTimeline(metrics.frames, metrics.frameEnds)
  const firstFrameAt = metrics.frameEnds[0] - metrics.frames[0]
  const frameEnds = [...metrics.frameEnds, ...observation.frameEnds]
  assert.ok(Number.isFinite(firstFrameAt) && frameEnds.every((end, index) =>
    Number.isFinite(end) && end > (index ? frameEnds[index - 1] : firstFrameAt)), 'Renderer frames must advance on one continuous clock')
  assert.ok(frameEnds.at(-1) >= deadline && Number.isFinite(observation.observedThrough) &&
    observation.observedThrough >= frameEnds.at(-1), 'Renderer frames must actually cover the post-Earlier deadline')
  const tasks = observation.longTaskEntries
  assert.ok(observation.longTaskObservation === true && Array.isArray(tasks) &&
    tasks.every(task => Number.isFinite(task.startTime) && Number.isFinite(task.duration) &&
    task.duration >= 50 && task.startTime < deadline && task.startTime + task.duration > activityAt &&
    task.startTime + task.duration <= observation.observedThrough), 'Expected completed long tasks overlapping the original reading window')
  const containsTask = new Set(tasks.map(task => `${task.startTime}:${task.duration}`))
  assert.ok(metrics.longTaskEntries.every(task => task.startTime >= deadline || task.startTime + task.duration <= activityAt ||
    containsTask.has(`${task.startTime}:${task.duration}`)), 'Extended observation must keep the already observed in-window long tasks')

  const gaps = frameEnds.map((end, index) => [index ? frameEnds[index - 1] : firstFrameAt, end])
  // Frames may first start after Activity intent. Retain the original wait for
  // that first opportunity separately from full intervals between rAF callbacks.
  const firstFrameWaitMs = Math.max(0, firstFrameAt - activityAt)
  const intervals = { activityToLatest: [activityAt, latestAt], latestToAppend: [latestAt, appendAt],
    appendToDom: [appendAt, liveAt], afterAppend: [liveAt, appendDeadline], wheelToEarlier: [wheelAt, earlierAt],
    afterEarlier: [earlierAt, deadline] }
  return { firstFrameWaitMs, deadline, observedThrough: observation.observedThrough,
    stages: Object.fromEntries(Object.entries(intervals).map(([name, [start, end]]) => [name, stageCosts(gaps, tasks, start, end)])) }
}

function fixtureInputs(receipt) {
  const inputs = receipt.inputs ?? {}
  const paths = new Set([...requiredFixtureInputs, ...Object.keys(inputs).filter(file => file.startsWith(fixtureDirectory))])
  return Object.fromEntries([...paths].map(file => {
    assert.match(inputs[file] ?? '', /^[0-9a-f]{64}$/, `Missing or invalid reading fixture digest for ${file}`)
    return [file, inputs[file]]
  }))
}

function verifyCandidate(receipt) {
  assert.equal(receipt.schema, 'agentmux.conversation-progressive-reading.v1')
  assert.ok(receipt.passed && receipt.sourceBound && !receipt.preparation)
  assert.match(receipt.candidate, /^[0-9a-f]{40}$/)
  assert.ok(receipt.completedAt > receipt.startedAt)
  assert.deepEqual(receipt.inputDrift, [])
  assert.deepEqual(receipt.transforms, [])
  assert.deepEqual(receipt.cleanup.remaining, [])
  assert.deepEqual(receipt.cleanup.errors, [])
  assert.equal(receipt.cleanup.privateRootRemoved, true)
  assert.ok(receipt.loaded.some(module => module.path.endsWith('/ActivityView.tsx') && module.loadedSHA256 === module.fileSHA256))
}

function checkAdjacentPassage(scene, rows, before, readable, direction) {
  const prefix = scene + '-answer-'
  const first = Number(before[0]?.slice(prefix.length))
  assert.ok(before.length && Number.isSafeInteger(first) && before.every((id, i) => id === prefix + (first + i)))
  const expected = prefix + (direction === 'older' ? first - 1 : first + before.length)
  assert.equal(readable.recordId, expected, 'The continued gesture must expose the exact adjacent original')
  const body = rows.find(row => row.payload?.id === expected)?.payload.content[0].text
  assert.ok(readable.text && body?.split('\n\n').includes(readable.text), 'The visible text must be from the adjacent original')
  const { rect, viewport } = readable
  assert.ok(rect.bottom > rect.top && rect.right > rect.left && rect.top >= viewport.top && rect.bottom <= viewport.bottom &&
    rect.left >= viewport.left && rect.right <= viewport.right, 'The original text range must be inside the viewport')
}

export function verifyDirectionReadings(scene, seed, reopened) {
  const { original, keyboard, touch, older, newer, returned, restored, followed } = seed.directionInput
  const rows = sceneRows(scene)
  assert.equal(keyboard.gesture.type, 'keydown')
  assert.equal(touch.gesture.type, 'touchmove')
  const { before, after } = keyboard.anchor
  assert.ok(after.sameNode && before.text === after.text && Math.abs(before.rect.top - after.top) <= 2)
  if (scene === 'dense') assert.ok(older.length && newer.length && newer[0].approach.wheels.length,
    'The dense read must slide the window and physically approach its return cursor')
  for (const step of [keyboard, touch, ...older, ...newer]) {
    assert.ok(step.gesture.detail.trusted && step.edge.near && step.request.completedAt <= step.readable.at)
    assert.equal(step.readable.windowId, original.windowId)
    assert.equal(step.readable.cut, original.cut)
    assert.ok(step.readable.revision >= step.request.revision)
    checkAdjacentPassage(scene, rows, step.before, step.readable, newer.includes(step) ? 'newer' : 'older')
  }
  const received = ({ at, deltaY }) => seed.events.some(event =>
    event.type === 'wheel' && event.at === at && event.detail.trusted && event.detail.deltaY === deltaY)
  assert.ok(touch.approach.wheels.length && touch.approach.wheels.every(wheel =>
    wheel.deltaY < 0 && keyboard.readable.at <= wheel.at && wheel.at <= touch.gesture.at && received(wheel)),
  'The original reader must scroll from the first visible passage to the second upper edge')
  const wheels = [...newer.flatMap(step => [...step.approach.wheels, ...step.wheels]), ...returned.wheels]
  assert.ok(wheels.length && wheels.every(wheel => wheel.deltaY > 0 && received(wheel)),
  'The original reader must receive the forward wheels')
  assert.ok(returned.tail <= 1)
  assert.equal(restored.recordId, scene + '-answer-96')
  assert.equal(restored.cut, original.cut)
  assert.equal(restored.windowId, original.windowId)
  assert.equal(followed.windowId, original.windowId)
  assert.equal(followed.recordId, scene + '-direction-appended-answer')
  assert.notEqual(followed.cut, original.cut)
  assert.ok(followed.text && followed.at > restored.at)
  assert.equal(reopened.directionInput.restored.recordId, restored.recordId)
  for (const key of ['recordId', 'cut', 'text']) assert.equal(reopened.directionInput.followed[key], followed[key])
}

export function verifyConversationRestart(receipt, candidate) {
  verifyCandidate(receipt)
  fixtureInputs(receipt)
  assert.equal(receipt.candidate, candidate, 'Restart and cost evidence must use the same original candidate')
  assert.equal(receipt.directionInput, true)
  assert.deepEqual(receipt.phases.map(phase => [phase.scene, phase.phase, phase.exit.exitCode]),
    scenes.flatMap(scene => [[scene, 'seed', 0], [scene, 'restore', 0]]))
  return scenes.map(scene => {
    const [seed, restored] = receipt.phases.filter(phase => phase.scene === scene).map(phase => phase.actual)
    assert.ok(seed.passed && restored.passed && seed.reads.length && restored.reads.length)
    verifyDirectionReadings(scene, seed, restored)
    assert.notEqual(seed.pid, restored.pid)
    assert.deepEqual(restored.ids, seed.ids)
    assert.equal(seed.finalState.drafts?.[seed.ids.sessionId], draft)
    assert.deepEqual(restored.initialState, seed.finalState)
    assert.deepEqual(restored.runs, seed.runs)
    assert.ok([seed.ids.sessionId, seed.ids.runId, seed.ids.nativeSessionId].every(id => typeof id === 'string' && id.length > 0))
    assert.deepEqual(seed.runs.map(run => run.runId), [seed.ids.runId])
    assert.ok(Number.isSafeInteger(seed.runs[0].pid) && seed.runs[0].pid > 0)
    return { scene, ...seed.ids, desktopProcesses: [seed.pid, restored.pid], runs: seed.runs }
  })
}

// The fixed post-preparation sample is already frozen when the reader
// continues. Keep this additional observation separate from its counters.
export function nextScreenCosts(scene, { continuity, phaseObservation, nextScreen, events, reads, taskMetrics }) {
  assert.ok(nextScreen && phaseObservation, 'Expected the adjacent visible screen after the preparation sample')
  const { before, startedAt, wheels, readable, observation, counters } = nextScreen
  checkAdjacentPassage(scene, sceneRows(scene), before, readable, 'older')
  assert.equal(readable.windowId, continuity.older.windowId)
  assert.equal(readable.cut, continuity.older.cut)
  assert.ok(readable.revision >= continuity.older.revision)
  const complete = [...reads, ...nextScreen.reads].find(read => read.window.complete && read.window.id === readable.windowId &&
    read.window.revision === readable.revision)
  assert.ok(complete && complete.ended <= readable.at, 'The visible answer belongs to the accepted page')
  assert.ok(startedAt >= phaseObservation.observedThrough && readable.at >= startedAt)
  if (!wheels.length) assert.deepEqual(readable, nextScreen.prepared.readable, 'Without more input the original passage must already be visible')
  const actualWheels = events.filter(event => event.type === 'wheel' && event.at >= startedAt && event.at <= readable.at)
  assert.deepEqual(actualWheels.map(event => [event.at, event.detail.deltaY]), wheels.map(event => [event.at, event.deltaY]))
  assert.ok(actualWheels.every(event => event.detail.trusted && event.detail.deltaY < 0), 'Only trusted Earlier wheels may continue the reading')
  assert.ok(observation.activityAt === phaseObservation.activityAt && observation.visible && observation.presented && observation.longTaskObservation &&
    observation.earlierAt === readable.at && observation.deadline === readable.at + POST_READABLE_OBSERVATION_MS &&
    observation.frameEnds.length && observation.frameEnds.at(-1) >= observation.deadline &&
    observation.observedThrough >= observation.frameEnds.at(-1), 'The visible next screen needs its complete fixed observation')
  const { frameEnds, longTaskEntries } = observation
  const frames = frameEnds.map((at, i) => at - (i ? frameEnds[i - 1] : phaseObservation.frameEnds.at(-1)))
  const phases = readingPhaseCosts({ frames, frameEnds, longTaskEntries }, {
    continueReading: [startedAt, readable.at], afterVisible: [readable.at, observation.deadline] })
  assert.ok(counters.before.Timestamp >= taskMetrics.values.Timestamp && counters.after.Timestamp > counters.before.Timestamp &&
    counters.before.LayoutDuration >= taskMetrics.values.LayoutDuration && counters.before.LayoutCount >= taskMetrics.values.LayoutCount,
  'Next-screen layout counters must continue the frozen Renderer sample')
  const layoutMs = (counters.after.LayoutDuration - counters.before.LayoutDuration) * 1000
  const layouts = counters.after.LayoutCount - counters.before.LayoutCount
  assert.ok(Number.isFinite(layoutMs) && layoutMs >= 0 && Number.isSafeInteger(layouts) && layouts >= 0)
  return { recordId: readable.recordId, wheels: wheels.length, phases, layoutMs, layouts,
    continuationToTextMs: wheels.length ? readable.at - wheels[0].at : null,
    wheelToTextIncludingObservationMs: readable.at - continuity.wheelAt }
}

function trial(receipt, scene) {
  assert.equal(receipt.continuity, true)
  assert.deepEqual(receipt.phases.map(phase => [phase.scene, phase.phase, phase.exit.exitCode]), scenes.map(name => [name, 'seed', 0]))
  const { actual } = receipt.phases.find(phase => phase.scene === scene)
  assert.ok(actual.passed && actual.ids.sessionId && actual.ids.runId && actual.ids.nativeSessionId)
  const { latest, live, written, older, wheelAt, olderReservePx, electron } = actual.continuity
  assert.equal(latest.recordId, `${scene}-answer-96`)
  assert.equal(live.recordId, `${scene}-continuity-appended-answer`)
  assert.match(older.recordId, new RegExp(`^${scene}-answer-[0-9]+$`))
  assert.notEqual(older.recordId, latest.recordId)
  assert.notEqual(live.cut, latest.cut)
  assert.equal(older.cut, live.cut)
  assert.equal(older.windowId, live.windowId)
  assert.ok(older.revision > live.revision)
  const reads = actual.reads
  assert.ok(reads.every(read => read.input.agentSessionId === actual.ids.sessionId && read.input.hostId === 'local'))
  const completedThrough = witness => {
    const original = reads.find(read => read.window.complete && read.window.id === witness.windowId && read.window.revision === witness.revision)
    assert.ok(original && original.ended <= witness.at, `Missing original complete read for ${witness.recordId}`)
    return original
  }
  const latestReply = completedThrough(latest).ended, liveReply = completedThrough(live).ended
  const olderRead = completedThrough(older), olderReply = olderRead.ended
  const earlierRead = earlierReadTiming(olderRead, wheelAt)
  const firstReadAt = Math.min(...reads.map(read => read.started))
  const entries = actual.events.filter(event => event.type === 'activity-reading-start')
  assert.equal(entries.length, 1)
  assert.deepEqual(entries[0].detail, { sessionId: actual.ids.sessionId, regionId: 'reading-region' })
  const readingStartedAt = entries[0].at
  assert.ok(Number.isFinite(readingStartedAt) && readingStartedAt <= firstReadAt)
  const liveIngestAt = live.epochAt - live.at + liveReply
  assert.ok(written.completedAt >= written.startedAt)
  const { frames, longTasks, longTaskEntries } = actual.readingMetrics
  assert.ok(frames.length)
  assert.deepEqual(longTasks, longTaskEntries.map(entry => entry.duration))
  const costs = {
    latestEntryFrameMs: latestReply - readingStartedAt,
    latestEntryDomMs: latest.at - readingStartedAt,
    latestFrameMs: latestReply - firstReadAt,
    latestDomMs: latest.at - firstReadAt,
    liveFrameMs: liveIngestAt - written.startedAt,
    liveDomMs: live.epochAt - written.startedAt,
    earlierFrameMs: earlierRead.waitMs,
    earlierDomMs: older.at - wheelAt,
    frameP95: quantile(frames, 0.95), frameP99: quantile(frames, 0.99),
    blockingMs: longTasks.reduce((total, duration) => total + Math.max(0, duration - 50), 0),
    wireItems: reads.filter(read => read.ended <= older.at).reduce((total, read) => total + read.records, 0),
    reads: reads.filter(read => read.ended <= older.at).length,
  }
  assert.ok(Object.values(costs).every(value => Number.isFinite(value) && value >= 0))
  assert.ok(Number.isFinite(olderReservePx) && olderReservePx >= 0)
  const phaseCosts = readingPhaseCosts(actual.readingMetrics, {
    activityToLatest: [readingStartedAt, latest.at],
    latestReplyToDom: [latestReply, latest.at],
    appendToDom: [live.at - costs.liveDomMs, live.at],
    wheelToEarlier: [wheelAt, older.at],
    earlierReplyToDom: [olderReply, older.at],
  })
  let absolutePhases
  if (actual.phaseObservation !== undefined) {
    const appends = actual.events.filter(event => event.type === 'live-append-intent')
    assert.equal(appends.length, 1, 'The native append has one original Renderer intent')
    assert.ok(actual.events.some(event => event.type === 'wheel' && event.at === wheelAt && event.detail?.trusted && event.detail.deltaY < 0),
      'Earlier observation starts at the original trusted wheel input')
    absolutePhases = readingObservationCosts(actual.readingMetrics, actual.phaseObservation, {
      activityAt: readingStartedAt, latestAt: latest.at, appendAt: appends[0].at, liveAt: live.at, wheelAt, earlierAt: older.at })
  }
  return { candidate: receipt.candidate, startedAt: receipt.startedAt, completedAt: receipt.completedAt,
    electron, pid: actual.pid,
    costs, ...(phaseCosts ? { phaseCosts } : {}), ...(absolutePhases ? { absolutePhases } : {}),
    nextScreen: nextScreenCosts(scene, actual), olderReservePx, earlierRead, longTasks, records: [latest.recordId, live.recordId, older.recordId] }
}

function distributions(pairs, measure, canAssessRegression = true) {
  const left = pairs.map(pair => measure(pair.baseline)), right = pairs.map(pair => measure(pair.candidate))
  return Object.fromEntries(Object.keys(right[0]).map(metric => {
    const baseline = left.map(costs => costs[metric]), candidate = right.map(costs => costs[metric])
    const variation = Math.max(...baseline) - Math.min(...baseline)
    return [metric, { baseline, candidate, variation, baselineP95: quantile(baseline, 0.95), baselineP99: quantile(baseline, 0.99),
      candidateP95: quantile(candidate, 0.95), candidateP99: quantile(candidate, 0.99),
      sustainedRegression: canAssessRegression && candidate.every((value, index) => value - baseline[index] > variation) }]
  }))
}

function stageMetrics(stage, values) {
  return Object.fromEntries(['maxFrameGapMs', 'frameExcessMs', 'blockingMs'].map(metric => [`${stage}.${metric}`, values[metric]]))
}

function readingCosts({ costs, absolutePhases, nextScreen }) {
  if (!absolutePhases) return costs
  const result = { ...costs, firstFrameWaitMs: absolutePhases.firstFrameWaitMs }
  for (const [stage, values] of Object.entries(absolutePhases.stages)) {
    Object.assign(result, stageMetrics(stage, values))
  }
  if (nextScreen) Object.assign(result, stageMetrics('afterVisible', nextScreen.phases.afterVisible))
  return result
}

function bothRunOrders(pairs) {
  return pairs.some(pair => pair.baseline.startedAt < pair.candidate.startedAt) &&
    pairs.some(pair => pair.candidate.startedAt < pair.baseline.startedAt)
}

export function compareReadingTrials(trials) {
  const phasesObserved = trials[0].candidate.absolutePhases !== undefined
  const metrics = distributions(trials, readingCosts)
  // Only paired gestures share a start event. Keep the original trial indexes
  // so a spike in this subset can be traced back to both physical executions.
  const trialIndexes = trials.flatMap(({ baseline, candidate }, index) =>
    Number.isFinite(baseline.nextScreen?.continuationToTextMs) && Number.isFinite(candidate.nextScreen?.continuationToTextMs) ? [index] : [])
  const gestures = trialIndexes.map(index => trials[index])
  const canAssessRegression = gestures.length >= 3 && bothRunOrders(gestures)
  if (gestures.length) Object.assign(metrics, distributions(gestures, ({ nextScreen }) => ({
    continuationToTextMs: nextScreen.continuationToTextMs,
    ...stageMetrics('continueReading', nextScreen.phases.continueReading),
  }), canAssessRegression))
  const regressions = Object.keys(metrics).filter(metric =>
    metrics[metric].sustainedRegression && !(phasesObserved && (metric === 'frameP95' || metric === 'frameP99')))
  return { metrics, regressions, continuation: { trialIndexes, canAssessRegression } }
}

// The manifest binds paths to executed receipts. It cannot supply the measurements or verdict.
async function compare(input, expectedCandidate) {
  const { pairs, restart } = JSON.parse(await readFile(input, 'utf8'))
  assert.ok(Array.isArray(pairs) && pairs.length >= 3, 'At least three paired runs are required')
  const filenames = pairs.flatMap(pair => [pair.baseline, pair.candidate]).map(file => path.resolve(path.dirname(input), file))
  assert.equal(new Set(filenames).size, filenames.length, 'Each side must have its own executed trial')
  const receipts = await Promise.all(pairs.map(pair => Promise.all([pair.baseline, pair.candidate].map(async file =>
    JSON.parse(await readFile(path.resolve(path.dirname(input), file), 'utf8'))))))
  const executions = receipts.flat().sort((left, right) => left.startedAt - right.startedAt)
  const harness = fixtureInputs(executions[0])
  for (const execution of executions) {
    verifyCandidate(execution)
    assert.deepEqual(fixtureInputs(execution), harness, 'Paired executions must use the same reading fixture inputs')
  }
  for (let index = 1; index < executions.length; index++) {
    assert.ok(executions[index - 1].completedAt <= executions[index].startedAt,
      'Each paired trial must come from a distinct execution with a non-overlapping interval')
  }
  assert.equal(new Set(receipts.map(([baseline]) => baseline.candidate)).size, 1)
  assert.equal(new Set(receipts.map(([, candidate]) => candidate.candidate)).size, 1)
  const candidateCommit = receipts[0][1].candidate
  if (expectedCandidate) assert.equal(candidateCommit, expectedCandidate, 'The candidate receipts must belong to the current checkout HEAD')
  const phaseObservations = receipts.flat().flatMap(receipt =>
    receipt.phases.map(phase => phase.actual.phaseObservation !== undefined))
  assert.ok((!expectedCandidate && phaseObservations.every(value => !value)) || phaseObservations.every(Boolean),
    'Current paired trials must all cover the fixed post-Earlier window. Historical trials without it can be read together offline.')
  const restartReceipt = JSON.parse(await readFile(path.resolve(path.dirname(input), restart), 'utf8'))
  const restored = verifyConversationRestart(restartReceipt, candidateCommit)
  assert.deepEqual(fixtureInputs(restartReceipt), harness, 'Restart and paired executions must use the same reading fixture inputs')
  const summary = scenes.map(scene => {
    const trials = receipts.map(([original, revised]) => {
      const baseline = trial(original, scene), candidate = trial(revised, scene)
      assert.notEqual(candidate.candidate, baseline.candidate)
      return { baseline, candidate }
    })
    const electron = trials[0].baseline.electron
    assert.ok(typeof electron === 'string' && electron.length > 0)
    for (const pair of trials) for (const trial of [pair.baseline, pair.candidate]) {
      assert.equal(trial.electron, electron, 'All paired executions must use the same Electron version')
    }
    assert.ok(bothRunOrders(trials), 'Use repeated trials in both execution orders')
    return { scene, trials, ...compareReadingTrials(trials) }
  })
  return { schema: 'agentmux.conversation-continuity-costs.v1', passed: summary.every(scene => !scene.regressions.length),
    ...(phaseObservations[0] ? { absolutePhaseBoundary: 'Each readable append, Earlier preparation and adjacent passage has a fixed observation window for frame gaps, excess wait and blocking. Continuation metrics include pairs where both sides needed input. A sustained regression requires at least three such pairs covering both run orders. The first wheel to visible text includes the preparation observation. Whole-flow frame percentiles remain diagnostic.' } : {}),
    scenes: summary, restored, fixtureInputs: harness, boundary: 'Nearest-rank percentiles over local controlled trials. Latest entry timing starts at the exact App rendering intent for the prepared Activity. Latest read timing also reports the original request-to-reply and request-to-visible intervals. Frame timing uses the final read reply; DOM timing uses the original exposed record and accepted revision.' }
}

if (import.meta.main) {
  const [option, input, mode, ...extra] = process.argv.slice(2)
  assert.ok(option === '--input' && input && (mode === undefined || mode === '--offline') && !extra.length,
    'Usage: node verify-conversation-continuity-costs.mjs --input FILE [--offline]')
  const expectedCandidate = mode === '--offline' ? undefined : execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' }).trim()
  const result = await compare(path.resolve(input), expectedCandidate)
  console.log(JSON.stringify(result, null, 2))
  assert.ok(result.passed, 'Conversation cost regressed consistently beyond the observed baseline range')
}
