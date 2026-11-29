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

export type RepresentativeResourceEvidence = {
  hostMemoryBytes: number
  rendererPid: number
  rendererCreationTime: number | null
  documentGenerationChanges: number
  fixtureRevision: number
  restoredTabs: number
  restoredRegions: number
  restoredWorkspaces: number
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
  const { rendererPid, rendererCreationTime } = evidence
  const samples = evidence[phase]
  const reads = evidence.restoredRuns.flatMap(run => run[phase])
  const latencies = reads.flatMap(read => read.returnedAtMs === null ? [] : [read.returnedAtMs - read.requestedAtMs])
  const expectedCount = durationMs / REPRESENTATIVE_SAMPLE_INTERVAL_MS + 1
  const slots = new Set<number>()
  const start = samples[0]?.sampledAtMs
  let previous: number | undefined
  let longestGapMs: number | null = null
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
    const slot = Math.floor(elapsedMs / REPRESENTATIVE_SAMPLE_INTERVAL_MS)
    if (start === undefined || !Number.isFinite(sampledAtMs) || sampledAtMs - start !== elapsedMs ||
      slot < 0 || slot >= expectedCount || !Number.isFinite(cost) || cost < 0 ||
      (previous !== undefined && sampledAtMs <= previous)) continue
    if (previous !== undefined) longestGapMs = Math.max(longestGapMs ?? 0, sampledAtMs - previous)
    previous = sampledAtMs
    // A sample belongs to its own deadline only while that deadline is the nearest one.
    // Never credit a slow process-table read that ran through the next deadline.
    const lagMs = elapsedMs - slot * REPRESENTATIVE_SAMPLE_INTERVAL_MS
    const late = lagMs >= REPRESENTATIVE_SAMPLE_INTERVAL_MS / 2
    const overrun = lagMs + cost >= REPRESENTATIVE_SAMPLE_INTERVAL_MS
    if (late) lateCount++
    if (overrun) overrunCount++
    if (!late && !overrun) slots.add(slot)
  }
  return {
    expectedCount, sampleCount: samples.length, validCount: slots.size, missingCount: expectedCount - slots.size,
    elapsedMs: samples.at(-1)?.elapsedMs ?? null, longestGapMs, collectionMs, maxCollectionMs, lateCount, overrunCount,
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
    capacity: { expectedBytes: REPRESENTATIVE_CAPACITY_BYTES, actualBytes: hostMemoryBytes,
      status: hostMemoryBytes === REPRESENTATIVE_CAPACITY_BYTES ? 'matched' : 'unmatched' }
  }
}
