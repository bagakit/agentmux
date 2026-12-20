import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

export const OUTPUT_WINDOW_MS = 300_000
export const OUTPUT_BUCKET_MS = 10_000
export const AGENT_OBSERVATION_TOOL_ID = 'builtin:agent-observation'
export type OutputEvent = {
  source: string
  at: number
  outputTokens: number
  inputTokens?: number
  cachedInputTokens?: number
  generationMs?: number
}
type InputCounts = { tokens: number; reports: number }
type OutputBucket = {
  at: number
  outputTokens: number
  /** Absent across the entire window when the source did not report per-bucket coverage. */
  reports?: number
  input?: InputCounts
}
type MeasuredBucket = OutputBucket & { reports: number }
export type MachineOutputSnapshot = {
  observedAt: number
  windowMs: number
  outputTokens: number
  /** Distinct receipts or intervals between cumulative reports, including measured zeroes. */
  reports: number
  input?: InputCounts
  cache?: { readTokens: number; inputTokens: number; reports: number }
  decode?: { intervals: number; generationMs: number; reports: number }
  activeSessions: number
  /** Native sources with usable counters. Zero sources is unknown, not measured idle. */
  sources: number
  providers: string[]
  partial: boolean
  samples: OutputBucket[]
}

const count = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0
const duration = (n: unknown): n is number => typeof n === 'number' && n > 0 && Number.isFinite(n)

/** Callers resolve original source identity and deduplicate before projecting.
 * Buckets and the enclosing wall-time window are left-open, right-closed. */
export function outputThroughput(
  events: Iterable<OutputEvent>,
  observedAt: number, sources: number, providers: string[], partial: boolean
): Omit<MachineOutputSnapshot, 'samples'> & { samples: MeasuredBucket[] } {
  const start = observedAt - OUTPUT_WINDOW_MS
  const samples: MeasuredBucket[] = Array.from({ length: OUTPUT_WINDOW_MS / OUTPUT_BUCKET_MS }, (_, i) =>
    ({ at: start + (i + 1) * OUTPUT_BUCKET_MS, reports: 0, outputTokens: 0 }))
  const active = new Set<string>()
  let outputTokens = 0, reports = 0
  const input = { tokens: 0, reports: 0 }
  const cache = { readTokens: 0, inputTokens: 0, reports: 0 }
  const decode = { intervals: 0, generationMs: 0, reports: 0 }
  for (const event of events) {
    if (event.at <= start) continue
    if (!count(event.at) || event.at > observedAt || !count(event.outputTokens) || !count(outputTokens + event.outputTokens)) {
      partial = true
      continue
    }
    const index = Math.ceil((event.at - start) / OUTPUT_BUCKET_MS) - 1
    const bucket = samples[index]!
    bucket.reports++
    bucket.outputTokens += event.outputTokens
    reports++
    outputTokens += event.outputTokens
    if (event.outputTokens) active.add(event.source)
    const { inputTokens, cachedInputTokens, generationMs } = event
    if (count(inputTokens) && count(input.tokens + inputTokens)) {
      const measured = bucket.input ??= { tokens: 0, reports: 0 }
      measured.tokens += inputTokens
      measured.reports++
      input.tokens += inputTokens
      input.reports++
      if (inputTokens) active.add(event.source)
      if (count(cachedInputTokens) && cachedInputTokens <= inputTokens) {
        cache.inputTokens += inputTokens
        cache.readTokens += cachedInputTokens
        cache.reports++
      }
    }
    if (event.outputTokens > 1 && duration(generationMs) && duration(decode.generationMs + generationMs)) {
      decode.intervals += event.outputTokens - 1
      decode.generationMs += generationMs
      decode.reports++
    }
  }
  return { observedAt, windowMs: OUTPUT_WINDOW_MS, outputTokens, reports, activeSessions: active.size,
    ...(input.reports && { input }), ...(cache.reports && { cache }), ...(decode.reports && { decode }),
    sources, providers: [...new Set(providers)].sort(), partial, samples }
}

/** No transcript fields, paths or session identifiers cross the machine-wide boundary. */
export function parseMachineOutput(value: unknown): MachineOutputSnapshot {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const bad = (): never => { throw new AgentMuxError('Invalid output throughput sample.', code) }
  const covered = (n: unknown, limit: number): n is number => count(n) && n > 0 && n <= limit
  const data = rpcRecord(value, ['observedAt', 'windowMs', 'outputTokens', 'reports', 'input', 'cache', 'decode',
    'activeSessions', 'sources', 'providers', 'partial', 'samples'], code)
  const { observedAt, windowMs, outputTokens, reports, activeSessions, sources, providers, partial, samples } = data
  if (!count(observedAt) || windowMs !== OUTPUT_WINDOW_MS || !count(outputTokens) || !count(sources) || !count(reports) ||
      !count(activeSessions) || activeSessions > sources || activeSessions > reports ||
      typeof partial !== 'boolean' || !Array.isArray(providers) || providers.length > 128 ||
      !providers.every(id => typeof id === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(id)) ||
      new Set(providers).size !== providers.length || !Array.isArray(samples) || samples.length !== OUTPUT_WINDOW_MS / OUTPUT_BUCKET_MS) return bad()
  const readInput = (value: unknown, limit: number): InputCounts => {
    const input = rpcRecord(value, ['tokens', 'reports'], code)
    if (!count(input.tokens) || !covered(input.reports, limit)) return bad()
    return { tokens: input.tokens, reports: input.reports }
  }
  const { tokens: inputs, reports: inputReports } = data.input === undefined ? { tokens: 0, reports: 0 } : readInput(data.input, reports)
  if ((activeSessions === 0) !== (outputTokens === 0 && inputs === 0)) return bad()
  if (data.cache !== undefined) {
    const cache = rpcRecord(data.cache, ['readTokens', 'inputTokens', 'reports'], code)
    if (!covered(cache.reports, inputReports) || !count(cache.inputTokens) || cache.inputTokens > inputs ||
        cache.reports === inputReports && cache.inputTokens !== inputs || !count(cache.readTokens) || cache.readTokens > cache.inputTokens) return bad()
  }
  if (data.decode !== undefined) {
    const decode = rpcRecord(data.decode, ['intervals', 'generationMs', 'reports'], code)
    if (!covered(decode.reports, reports) || !count(decode.intervals) || decode.intervals < decode.reports ||
        decode.intervals + decode.reports > outputTokens || !duration(decode.generationMs)) return bad()
  }
  // v1 added per-bucket inputs before it added report counts. Each extension
  // covers the whole window or none of it. Never distribute totals into missing buckets.
  let hasReports: boolean | undefined
  let sum = 0, reportSum = 0, inputSum = 0, measured = 0
  for (const [i, point] of samples.entries()) {
    const row = rpcRecord(point, ['at', 'reports', 'outputTokens', 'input'], code)
    hasReports ??= Object.hasOwn(row, 'reports')
    if (row.at !== observedAt - OUTPUT_WINDOW_MS + (i + 1) * OUTPUT_BUCKET_MS ||
        !count(row.outputTokens) || Object.hasOwn(row, 'reports') !== hasReports) return bad()
    sum += row.outputTokens
    const limit = hasReports ? row.reports : reports
    if (!count(limit) || (!limit && row.outputTokens)) return bad()
    const input = Object.hasOwn(row, 'input') ? readInput(row.input, limit) : undefined
    // Without counts, each nonempty bucket still needs at least one receipt.
    reportSum += hasReports ? limit : Math.max(row.outputTokens ? 1 : 0, input?.reports ?? 0)
    inputSum += input?.tokens ?? 0
    measured += input?.reports ?? 0
  }
  if (sum !== outputTokens || (hasReports ? reportSum !== reports : reportSum > reports)) return bad()
  if ((hasReports || measured) && (inputSum !== inputs || measured !== inputReports)) return bad()
  return data as MachineOutputSnapshot
}
