import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

export const OUTPUT_WINDOW_MS = 300_000
export const OUTPUT_BUCKET_MS = 10_000
export const AGENT_OBSERVATION_TOOL_ID = 'builtin:agent-observation'
export type MachineOutputSnapshot = {
  observedAt: number
  windowMs: number
  outputTokens: number
  activeSessions: number
  /** Native sources with usable counters. Zero sources is unknown, not measured idle. */
  sources: number
  providers: string[]
  partial: boolean
  samples: { at: number; outputTokens: number }[]
}

/** Callers resolve original source identity and deduplicate before projecting.
 * Buckets and the enclosing wall-time window are left-open, right-closed. */
export function outputThroughput(
  events: Iterable<{ source: string; at: number; outputTokens: number }>,
  observedAt: number, sources: number, providers: string[], partial: boolean
): MachineOutputSnapshot {
  const start = observedAt - OUTPUT_WINDOW_MS
  const samples = Array.from({ length: OUTPUT_WINDOW_MS / OUTPUT_BUCKET_MS }, (_, i) =>
    ({ at: start + (i + 1) * OUTPUT_BUCKET_MS, outputTokens: 0 }))
  const active = new Set<string>()
  let outputTokens = 0
  for (const event of events) {
    if (event.at <= start || event.outputTokens === 0) continue
    if (!Number.isSafeInteger(event.at) || event.at > observedAt || !Number.isSafeInteger(event.outputTokens) ||
        event.outputTokens < 0 || !Number.isSafeInteger(outputTokens + event.outputTokens)) {
      partial = true
      continue
    }
    const index = Math.ceil((event.at - start) / OUTPUT_BUCKET_MS) - 1
    samples[index]!.outputTokens += event.outputTokens
    active.add(event.source)
    outputTokens += event.outputTokens
  }
  return { observedAt, windowMs: OUTPUT_WINDOW_MS, outputTokens, activeSessions: active.size,
    sources, providers: [...new Set(providers)].sort(), partial, samples }
}

/** No transcript fields, paths or session identifiers cross the machine-wide boundary. */
export function parseMachineOutput(value: unknown): MachineOutputSnapshot {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const bad = (): never => { throw new AgentMuxError('Invalid output throughput sample.', code) }
  const count = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0
  const data = rpcRecord(value, ['observedAt', 'windowMs', 'outputTokens', 'activeSessions', 'sources', 'providers', 'partial', 'samples'], code)
  const { observedAt, windowMs, outputTokens, activeSessions, sources, providers, partial, samples } = data
  if (!count(observedAt) || windowMs !== OUTPUT_WINDOW_MS || !count(outputTokens) || !count(sources) ||
      !count(activeSessions) || activeSessions > sources || (activeSessions === 0) !== (outputTokens === 0) ||
      typeof partial !== 'boolean' || !Array.isArray(providers) || providers.length > 128 ||
      !providers.every(id => typeof id === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(id)) ||
      new Set(providers).size !== providers.length || !Array.isArray(samples) || samples.length !== OUTPUT_WINDOW_MS / OUTPUT_BUCKET_MS) return bad()
  let sum = 0
  for (const [i, point] of samples.entries()) {
    const row = rpcRecord(point, ['at', 'outputTokens'], code)
    if (row.at !== observedAt - OUTPUT_WINDOW_MS + (i + 1) * OUTPUT_BUCKET_MS || !count(row.outputTokens)) return bad()
    sum += row.outputTokens
  }
  if (sum !== outputTokens) return bad()
  return data as MachineOutputSnapshot
}
