export const REPRESENTATIVE_TAB_COUNT = 430
export const REPRESENTATIVE_RUN_COUNT = 6
export const REPRESENTATIVE_WORKSPACE_COUNT = 3
export const REPRESENTATIVE_CAPACITY_BYTES = 16 * 1024 ** 3
export const REPRESENTATIVE_SAMPLE_INTERVAL_MS = 200
export const REPRESENTATIVE_WARM_MS = 5_000
export const REPRESENTATIVE_ACTIVITY_MS = 10_000
export const REPRESENTATIVE_HISTORY_BYTES = 256 * 1024
export const REPRESENTATIVE_BURST_BYTES = 256 * 1024
const WARM_LIMIT_KIB = 1024 ** 2
const PEAK_LIMIT_KIB = 1536 * 1024

export type RepresentativeRendererSample = {
  sampledAtMs: number
  elapsedMs: number
  collectionMs: number
  documentPid: number
  creationTime: number | null
  documentGeneration: number
  workingSetKiB: number | null
}

export type RunCheck = {
  requestedAtMs: number
  returnedAtMs: number | null
  issue?: string
}
export type RunWatermark = RunCheck & { outputBytes: number | null }

type Workface = {
  hostMemoryBytes: number
  rendererPid: number
  rendererCreationTime: number | null
  documentGenerationChanges: number
  fixtureRevision: number
  restoredTabs: number
  restoredRegions: number
  restoredWorkspaces: number
}
export type RepresentativeResourceEvidence = Workface & {
  restoredRuns: readonly {
    runId: string; pid: number; seededOutputBytes: number
    warm: RunWatermark[]; activity: RunWatermark[]; final: RunCheck | null
  }[]
  visibleRunId: string
  warmInputEcho: boolean
  burstOutputBytes: number
  activityFinishedMs: number | null
  alternateRunId: string
  alternateInputEcho: boolean
  returnedInputEcho: boolean
  warm: readonly RepresentativeRendererSample[]
  activity: readonly RepresentativeRendererSample[]
}

function summarizeWindow(phase: 'warm' | 'activity', evidence: RepresentativeResourceEvidence, durationMs: number, limitKiB: number) {
  return summarizeSamples(evidence, evidence[phase], evidence.restoredRuns.flatMap(run => run[phase]), durationMs, limitKiB)
}

function summarizeSamples(evidence: Pick<RepresentativeResourceEvidence, 'rendererPid' | 'rendererCreationTime'>,
  samples: readonly RepresentativeRendererSample[], reads: RunCheck[], durationMs: number, limitKiB: number,
  start = samples[0]?.sampledAtMs, offset = 0, intervalMs = REPRESENTATIVE_SAMPLE_INTERVAL_MS) {
  const { rendererPid, rendererCreationTime } = evidence
  const latencies = reads.flatMap(read => read.returnedAtMs === null ? [] : [read.returnedAtMs - read.requestedAtMs])
  const expectedCount = durationMs / intervalMs + 1
  const slots = new Set<number>()
  let previous: number | undefined
  let longestGapMs: number | null = null, longestObservationGapMs: number | null = null
  let collectionMs = 0
  let maxCollectionMs = 0
  let lateCount = 0
  let overrunCount = 0
  let maxWorkingSetKiB: number | null = null
  for (const { sampledAtMs, elapsedMs, documentPid, creationTime, documentGeneration, workingSetKiB, collectionMs: cost } of samples) {
    if (Number.isFinite(cost) && cost >= 0) {
      collectionMs += cost
      maxCollectionMs = Math.max(maxCollectionMs, cost)
    }
    if (!(documentPid === rendererPid && rendererPid > 0 && documentGeneration === 0 &&
      creationTime === rendererCreationTime && creationTime !== null && Number.isFinite(creationTime) && creationTime > 0 && workingSetKiB !== null &&
      Number.isSafeInteger(workingSetKiB) && workingSetKiB > 0)) continue
    // A real peak remains evidence even if the same window lost other samples.
    maxWorkingSetKiB = Math.max(maxWorkingSetKiB ?? 0, workingSetKiB)
    const slot = Math.floor((elapsedMs - offset) / intervalMs)
    if (start === undefined || !Number.isFinite(sampledAtMs) || sampledAtMs - start !== elapsedMs ||
      slot < 0 || slot >= expectedCount || !Number.isFinite(cost) || cost < 0 ||
      (previous !== undefined && sampledAtMs <= previous)) continue
    if (previous !== undefined) {
      // Electron does not timestamp the in-call reading. Bound the gap from
      // the previous valid call's start through the current one's return.
      const gap = sampledAtMs - previous
      longestGapMs = Math.max(longestGapMs ?? 0, gap)
      longestObservationGapMs = Math.max(longestObservationGapMs ?? 0, gap + cost)
    }
    previous = sampledAtMs
    // The short test keeps its original lateness and read deadlines. A paired
    // scene also checks actual observation gaps across every phase boundary.
    const lagMs = elapsedMs - offset - slot * intervalMs
    const late = lagMs >= REPRESENTATIVE_SAMPLE_INTERVAL_MS / 2
    const overrun = lagMs + cost >= REPRESENTATIVE_SAMPLE_INTERVAL_MS
    if (late) lateCount++
    if (overrun) overrunCount++
    if (!late && !overrun) slots.add(slot)
  }
  return {
    expectedCount, sampleCount: samples.length, validCount: slots.size, missingCount: expectedCount - slots.size,
    elapsedMs: samples.length ? samples.at(-1)!.elapsedMs - offset : null, longestGapMs, collectionMs, maxCollectionMs, lateCount, overrunCount,
    ...(intervalMs === PAIRED_SAMPLE_INTERVAL_MS ? { longestObservationGapMs } : {}),
    watermarks: { requested: reads.length, returned: latencies.length, maxLatencyMs: latencies.length ? Math.max(...latencies) : null },
    maxWorkingSetKiB, limitKiB, exceeded: maxWorkingSetKiB !== null && maxWorkingSetKiB > limitKiB
  }
}

function confirmed(check: RunCheck | null | undefined, earliestMs: number): check is RunCheck & { returnedAtMs: number } {
  return check != null && check.issue === undefined && check.returnedAtMs != null &&
    earliestMs <= check.requestedAtMs && check.requestedAtMs <= check.returnedAtMs
}

function progressed(samples: readonly RepresentativeRendererSample[], reads: RunWatermark[], floor: number | null | undefined) {
  const [first, last] = reads
  const start = samples[0], end = samples.at(-1)
  return reads.length === 2 && !!start && !!end &&
    confirmed(first, start.sampledAtMs) && confirmed(last, first.returnedAtMs) && last.returnedAtMs <= end.sampledAtMs &&
    first.outputBytes !== null && last.outputBytes !== null &&
    floor != null && first.outputBytes >= floor && last.outputBytes > first.outputBytes
}

export function evaluateRepresentativeResourceBudget(evidence: RepresentativeResourceEvidence) {
  const {
    hostMemoryBytes, documentGenerationChanges, fixtureRevision, restoredTabs, restoredRegions, restoredWorkspaces, restoredRuns,
    visibleRunId, alternateRunId, warmInputEcho, burstOutputBytes, activityFinishedMs, alternateInputEcho, returnedInputEcho, warm, activity
  } = evidence
  const runIds = new Set(restoredRuns.map((run) => run.runId))
  const warmEnd = warm.at(-1)
  const activityEnd = activity.at(-1)
  const workloads = {
    originalRendererDocument: documentGenerationChanges === 0,
    orderedWindows: warmEnd !== undefined && activity[0] !== undefined && activity[0].sampledAtMs >= warmEnd.sampledAtMs + warmEnd.collectionMs,
    durableLayout: fixtureRevision > 0 && restoredTabs === REPRESENTATIVE_TAB_COUNT &&
      restoredRegions >= REPRESENTATIVE_TAB_COUNT && restoredWorkspaces === REPRESENTATIVE_WORKSPACE_COUNT,
    originalRuns: runIds.size === REPRESENTATIVE_RUN_COUNT && restoredRuns.length === runIds.size &&
      new Set(restoredRuns.map((run) => run.pid)).size === runIds.size && runIds.has(visibleRunId) &&
      runIds.has(alternateRunId) && visibleRunId !== alternateRunId && restoredRuns.every((run) =>
        Number.isSafeInteger(run.pid) && run.pid > 0 && run.seededOutputBytes >= REPRESENTATIVE_HISTORY_BYTES &&
        progressed(warm, run.warm, run.seededOutputBytes) &&
        progressed(activity, run.activity, run.warm[1]?.outputBytes) &&
        activityEnd !== undefined && confirmed(run.final, activityEnd.sampledAtMs + activityEnd.collectionMs)),
    activeTerminal: warmInputEcho && burstOutputBytes >= REPRESENTATIVE_BURST_BYTES && alternateInputEcho && returnedInputEcho &&
      activityFinishedMs !== null && activityFinishedMs >= 0 && activityFinishedMs <= (activityEnd?.elapsedMs ?? 0)
  }
  const windows = {
    warm: summarizeWindow('warm', evidence, REPRESENTATIVE_WARM_MS, WARM_LIMIT_KIB),
    activity: summarizeWindow('activity', evidence, REPRESENTATIVE_ACTIVITY_MS, PEAK_LIMIT_KIB)
  }
  const complete = Object.values(workloads).every(Boolean) &&
    Object.values(windows).every(window => window.missingCount === 0 && window.sampleCount === window.expectedCount)
  return {
    scope: 'terminal-short', coverage: complete ? 'complete' : 'missing', workloads, ...windows,
    exceededPhases: Object.entries(windows).filter(([, window]) => window.exceeded).map(([phase]) => phase),
    capacity: capacity(hostMemoryBytes)
  }
}

function capacity(hostMemoryBytes: number) {
  return { expectedBytes: REPRESENTATIVE_CAPACITY_BYTES, actualBytes: hostMemoryBytes,
    status: hostMemoryBytes === REPRESENTATIVE_CAPACITY_BYTES ? 'matched' : 'unmatched' }
}

// A 200 ms pulse can fall between two nominal 200 ms samples. Sample twice
// per pulse and report missing coverage if the actual read bounds cannot see it.
export const PAIRED_PULSE_MS = 200
export const PAIRED_SAMPLE_INTERVAL_MS = PAIRED_PULSE_MS / 2
export const PAIRED_TAB_COUNT = 478
export const PAIRED_RUN_COUNT = 34
export const PAIRED_HEARTBEAT_MS = 500
export function pairedHeartbeatBytes(index: number) {
  if (index === 0) return 4096
  const background = PAIRED_RUN_COUNT - 1
  return Math.floor(20480 / background) + Number(index - 1 < 20480 % background)
}
export type PairedMode = 'rehearsal' | 'long'

/** One continuous sample clock per scene. Only the final window includes its endpoint. */
export function pairedSchedule(mode: PairedMode) {
  const long = mode === 'long'
  const durations = { warm: long ? 160_000 : REPRESENTATIVE_WARM_MS, activity: REPRESENTATIVE_ACTIVITY_MS,
    recovery: long ? 10_000 : 5_000 }
  let startMs = 0
  return Array.from({ length: long ? 15 : 1 }, () => (['warm', 'activity', 'recovery'] as const).map(phase => {
    const durationMs = durations[phase]
    const window = { phase, startMs, durationMs }
    startMs += durationMs
    return window
  })).flat()
}

export type PairedRun = {
  runId: string; pid: number; regionId: string; workspaceId: string; seededOutputBytes: number; agentSessionId?: string
}
export type PairedInput = {
  key: 'w' | 'p' | 'r'; sequence: number; runId: string; sentAtMs: number; rawAtMs: number; rawBytes: number; renderedAtMs: number
  inputBefore: number; inputAfter: number; outputStart: number; outputEnd: number
}
export type PairedScene = {
  scene: 'focus' | 'terminal'
  samples: RepresentativeRendererSample[]
  inputs: PairedInput[]
  checkpoints: Array<{ dueMs: number; reader: RunCheck; runs: RunWatermark[] }>
  final: RunCheck[]
}
export type PairedEvidence = Workface & {
  restoredRuns: PairedRun[]
  scenes: PairedScene[]
  continuity: {
    workspaceId: string; groupId: string; tabId: string; regionId: string
    agentSessionId: string; runId: string; pid: number; draft: string
    topLine: string; selection: string; selectionRow: number
  } | null
  restartInput: PairedInput | null
}

// At entry, throughout long holds, halfway through brief windows and in the last second.
// Run checks stay independent of the process sampling cadence.
export function pairedCheckpoints(mode: PairedMode) {
  return pairedSchedule(mode).flatMap(({ startMs, durationMs }) => {
    const step = Math.min(10_000, Math.ceil(durationMs / (2 * REPRESENTATIVE_SAMPLE_INTERVAL_MS)) * REPRESENTATIVE_SAMPLE_INTERVAL_MS)
    const times = []
    for (let ms = 0; ms < durationMs - 1_000; ms += step) times.push(startMs + ms)
    times.push(startMs + durationMs - 1_000)
    return times
  })
}

function pairedEcho(input: PairedInput | undefined, key: PairedInput['key'], sequence: number, runId: string,
  start: number, end: number) {
  return !!input && input.runId === runId && input.key === key && input.sequence === sequence &&
    start <= input.sentAtMs && input.sentAtMs <= input.rawAtMs && input.rawAtMs < end &&
    input.sentAtMs <= input.renderedAtMs && input.renderedAtMs < end &&
    input.inputBefore >= 0 && input.inputAfter > input.inputBefore &&
    input.outputStart >= 0 && input.outputEnd - input.outputStart >= (key === 'p' ? REPRESENTATIVE_BURST_BYTES : 1) &&
    input.rawBytes >= input.outputEnd - input.outputStart
}

// Status can be observed anywhere between request and reply. Charge only
// whole heartbeat periods, allowing a partial cycle at either end of this span.
function sustainedOutput(previous: RunWatermark | undefined, current: RunWatermark | undefined, index: number,
  inputs: readonly PairedInput[]) {
  if (previous?.returnedAtMs == null || previous.outputBytes === null || current?.outputBytes == null) return false
  const elapsed = Math.max(0, current.requestedAtMs - previous.returnedAtMs)
  const periods = Math.max(0, Math.ceil(elapsed / PAIRED_HEARTBEAT_MS) - 2)
  // Core reports the cumulative PTY output cursor. Exclude the exact overlap
  // with the primary worker's burst and echo, not unrelated replay bytes.
  let bytes = current.outputBytes - previous.outputBytes
  if (index === 0) for (const input of inputs) {
    const from = Math.max(previous.outputBytes, input.outputStart)
    const to = Math.min(current.outputBytes, input.outputEnd)
    bytes -= Math.max(0, to - from)
  }
  return bytes >= periods * pairedHeartbeatBytes(index)
}

export function evaluatePairedResources(mode: PairedMode, restart: boolean, evidence: PairedEvidence) {
  const { restoredRuns, scenes, continuity, restartInput } = evidence
  const primary = restoredRuns[0]
  const schedule = pairedSchedule(mode)
  const due = pairedCheckpoints(mode)
  const count = 1 + schedule.filter(window => window.phase === 'activity').length
  const exceededPhases: string[] = []
  const measurements = scenes.map(({ scene, samples, inputs, checkpoints, final }, index) => {
    const start = samples[0]?.sampledAtMs ?? NaN
    const last = samples.at(-1)
    const windows = schedule.map(({ phase, startMs, durationMs }, i) => {
      const end = startMs + durationMs
      const finalWindow = i === schedule.length - 1
      const rows = samples.filter(sample => sample.elapsedMs >= startMs && (finalWindow || sample.elapsedMs < end))
      const points = checkpoints.filter(check => check.dueMs >= startMs && check.dueMs < end)
      const reads = points.flatMap(check => check.runs)
      const sustained = restoredRuns.every((_, j) => sustainedOutput(points[0]?.runs[j], points.at(-1)?.runs[j], j, inputs))
      const summary = summarizeSamples(evidence, rows, reads, durationMs - (finalWindow ? 0 : PAIRED_SAMPLE_INTERVAL_MS),
        phase === 'warm' ? WARM_LIMIT_KIB : PEAK_LIMIT_KIB, start, startMs, PAIRED_SAMPLE_INTERVAL_MS)
      if (summary.exceeded) exceededPhases.push(scene + '.' + phase + '@' + startMs)
      return { phase, startMs, durationMs, sustained, ...summary }
    })
    const progress = windows.every(window => window.sustained) && checkpoints.length === due.length && checkpoints.every((check, i) => {
      const earliest = start + check.dueMs
      const deadline = start + (due[i + 1] ?? Infinity)
      const inTime = (read: RunCheck) => confirmed(read, earliest) &&
        read.requestedAtMs < earliest + REPRESENTATIVE_SAMPLE_INTERVAL_MS && read.returnedAtMs < Math.min(deadline, last?.sampledAtMs ?? 0)
      return check.dueMs === due[i] && inTime(check.reader) && check.runs.length === restoredRuns.length &&
        check.runs.every((read, j) => {
          if (!inTime(read) || read.outputBytes === null) return false
          if (i === 0) {
            const floor = index === 0 ? restoredRuns[j]?.seededOutputBytes : scenes[index - 1]?.checkpoints.at(-1)?.runs[j]?.outputBytes
            return floor != null && read.outputBytes >= floor
          }
          return sustainedOutput(checkpoints[i - 1]?.runs[j], read, j, inputs)
        })
    }) && !!last && final.length === restoredRuns.length && final.every(check => confirmed(check, last.sampledAtMs + last.collectionMs))
    const sequence = index * count + 1
    const runId = primary?.runId ?? ''
    const actions = inputs.length === count && inputs.every((input, i) => {
      const previous = i ? inputs[i - 1] : scenes[index - 1]?.inputs.at(-1)
      // A status requested during replay can legitimately precede the echo.
      // Only the first later request for this scene's primary Run must cover it.
      const next = checkpoints.find(point => (point.runs[0]?.requestedAtMs ?? 0) > input.rawAtMs)?.runs[0]
      return (!previous || input.inputBefore >= previous.inputAfter) &&
        (!next || next.outputBytes !== null && next.outputBytes >= input.outputEnd)
    }) && pairedEcho(inputs[0], 'w', sequence, runId, 0, start) &&
      windows.filter(window => window.phase === 'activity').every(({ startMs, durationMs }, i) =>
        pairedEcho(inputs[i + 1], 'p', sequence + i + 1, runId, start + startMs, start + startMs + durationMs))
    // Recheck the uninterrupted timeline, including gaps across phase boundaries.
    const duration = schedule.reduce((sum, window) => sum + window.durationMs, 0)
    const { expectedCount, sampleCount, validCount, missingCount, longestGapMs, longestObservationGapMs,
      collectionMs, maxCollectionMs } = summarizeSamples(evidence, samples, [], duration, PEAK_LIMIT_KIB, start, 0, PAIRED_SAMPLE_INTERVAL_MS)
    const covered = sampleCount === expectedCount && missingCount === 0 &&
      longestObservationGapMs != null && longestObservationGapMs < PAIRED_PULSE_MS
    return { scene, actions, progress, covered, windows, intervalMs: PAIRED_SAMPLE_INTERVAL_MS, pulseMs: PAIRED_PULSE_MS,
      expectedCount, sampleCount, validCount, missingCount, longestGapMs, longestObservationGapMs, collectionMs, maxCollectionMs }
  })
  const original = primary?.agentSessionId && evidence.documentGenerationChanges === 0 && evidence.fixtureRevision > 0 &&
    evidence.rendererPid > 0 && evidence.rendererCreationTime !== null && evidence.rendererCreationTime > 0 &&
    evidence.restoredTabs === PAIRED_TAB_COUNT && evidence.restoredRegions >= PAIRED_TAB_COUNT &&
    evidence.restoredWorkspaces === REPRESENTATIVE_WORKSPACE_COUNT && restoredRuns.length === PAIRED_RUN_COUNT &&
    new Set(restoredRuns.map(run => run.runId)).size === PAIRED_RUN_COUNT && new Set(restoredRuns.map(run => run.pid)).size === PAIRED_RUN_COUNT &&
    restoredRuns.every(run => run.pid > 0 && run.seededOutputBytes >= REPRESENTATIVE_HISTORY_BYTES) &&
    continuity && continuity.runId === primary.runId && continuity.pid === primary.pid &&
    continuity.agentSessionId === primary.agentSessionId && continuity.regionId === primary.regionId &&
    continuity.draft && continuity.selection?.length === 8 && continuity.selectionRow === 0 && continuity.topLine?.startsWith(continuity.selection)
  const focusEnd = scenes[0]?.samples.at(-1)
  const complete = original && (restart
    ? !scenes.length && pairedEcho(restartInput ?? undefined, 'r', count * 2 + 1, primary.runId, 0, Infinity)
    : !restartInput && scenes.length === 2 && scenes[0]?.scene === 'focus' && scenes[1]?.scene === 'terminal' &&
      focusEnd && (scenes[1].inputs[0]?.sentAtMs ?? 0) >= focusEnd.sampledAtMs + focusEnd.collectionMs &&
      measurements.every(result => result.covered && result.actions && result.progress))
  return { scope: restart ? 'restart' : 'paired', mode, coverage: complete ? 'complete' : 'missing',
    capacity: capacity(evidence.hostMemoryBytes), exceededPhases, measurements }
}
