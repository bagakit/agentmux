import type { AgentSessionHistoryItem } from './types.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

/** Native history only. All time points belong to the original Host. */
export type AgentModelUsage = {
  observedAt: number
  truncated: boolean
  /** Each identified response is counted once. Unattributed output stays separate. */
  responses: { model?: string; outputTokens: number; at?: number }[]
  turn?: {
    id: string
    waiting: boolean
    ended: boolean
    outputTokens?: number
    /** Estimated tok/s across up to three adjacent measured intervals per point. */
    samples: { at: number; rate: number }[]
    measuredTokens: number
    measuredMs: number
  }
  completed?: { id: string; outputTokens: number; durationMs: number; at?: number }
}

type Turn = NonNullable<AgentModelUsage['turn']>
type Counter = { tokens: number; ms: number }

/** A single chronological tail. No timers, retained text or state across reads.
 * Untagged tool boundaries are usable only between observations of this turn.
 * A clipped prefix needs a fresh paired baseline before it can yield an interval. */
export function observeModelUsage(items: readonly AgentSessionHistoryItem[], truncated: boolean, observedAt: number): AgentModelUsage {
  const report: AgentModelUsage = { observedAt, truncated, responses: [] }
  const responses = new Map<string, AgentModelUsage['responses'][number]>()
  const totals = new Map<string, number>()
  const pending = new Set<string>()
  const recent: Counter[] = []
  let turn: Turn | undefined
  let lastTime: number | undefined
  let activeMs = 0
  let baseline: Counter | undefined
  function resetTiming() {
    baseline = undefined
    activeMs = 0
    recent.length = 0
    if (turn) {
      turn.samples = []
      turn.measuredMs = turn.measuredTokens = 0
    }
  }
  for (const item of items) {
    const { metrics, turnId, startedAt: at } = item
    const response = metrics?.response
    if (response && !item.metricsDiagnostic) {
      responses.set(response.id, { outputTokens: response.outputTokens,
        ...(response.model ? { model: response.model } : {}), ...(at === undefined ? {} : { at }) })
    }
    const starts = metrics?.turnStart
    const total = metrics?.scope === 'turn' ? metrics.usage?.outputTokens : undefined
    // Wall throughput is a join on the exact native turn, even if other turns interleave.
    if (turnId) {
      if (starts || item.metricsDiagnostic) totals.delete(turnId)
      if (!item.metricsDiagnostic && total !== undefined) totals.set(turnId, total)
    }
    if (item.turnOutcome?.status === 'completed') {
      delete report.completed
      const outputTokens = turnId && totals.get(turnId)
      if (turnId && typeof outputTokens === 'number' && metrics?.scope === 'turn' && metrics.durationMs) {
        const endedAt = item.completedAt ?? at
        report.completed = { id: turnId, outputTokens, durationMs: metrics.durationMs,
          ...(endedAt === undefined ? {} : { at: endedAt }) }
      }
    }
    if (turnId && (starts || total !== undefined || item.turnOutcome) && (starts || turnId !== turn?.id)) {
      turn = { id: turnId, waiting: false, ended: false, samples: [], measuredTokens: 0, measuredMs: 0 }
      pending.clear()
      resetTiming()
      lastTime = at
      if (starts && at !== undefined) baseline = { tokens: 0, ms: 0 }
    }
    if (!turn || turn.ended) continue
    if (item.metricsDiagnostic || item.turnOutcomeDiagnostic || (turnId && turnId !== turn.id)) {
      resetTiming()
      if (item.metricsDiagnostic) delete turn.outputTokens
      continue
    }
    const tools = item.contentParts.filter(part => part.kind === 'tool-call' || part.kind === 'tool-result')
    if (!tools.length && total === undefined && !item.turnOutcome) continue
    if (at === undefined || lastTime === undefined || at < lastTime) resetTiming()
    else if (!pending.size) activeMs += at - lastTime
    lastTime = at
    for (const tool of tools) {
      if (!tool.callId) resetTiming()
      else if (tool.kind === 'tool-call') pending.add(tool.callId)
      else if (!pending.delete(tool.callId)) resetTiming()
    }
    turn.waiting = pending.size > 0
    if (total !== undefined && total !== turn.outputTokens) {
      if (turn.outputTokens !== undefined && total < turn.outputTokens) resetTiming()
      turn.outputTokens = total
      const ms = activeMs - (baseline?.ms ?? 0)
      if (baseline && total > baseline.tokens && at !== undefined && ms >= 1000) {
        const tokens = total - baseline.tokens
        turn.measuredTokens += tokens
        turn.measuredMs += ms
        recent.push({ tokens, ms })
        if (recent.length > 3) recent.shift()
        const sum = recent.reduce((a, b) => ({ tokens: a.tokens + b.tokens, ms: a.ms + b.ms }), { tokens: 0, ms: 0 })
        turn.samples.push({ at, rate: sum.tokens * 1000 / sum.ms })
        baseline = { tokens: total, ms: activeMs }
      } else if (!baseline || ms === 0 || total === 0) {
        // New tokens on a stationary clock cannot be assigned to a later interval.
        if (baseline) resetTiming()
        if (at !== undefined) baseline = { tokens: total, ms: activeMs }
      }
    }
    if (item.turnOutcome && turnId === turn.id) {
      turn.ended = true
      if (turn.waiting || item.turnOutcome.status !== 'completed') resetTiming()
    }
  }
  if (turn) report.turn = turn
  report.responses = [...responses.values()]
  return report
}

/** Strict on the compact projection. A rejected view never invalidates original history. */
export function validateModelUsage(value: unknown, limit: number): void {
  const bad = (): never => { throw new AgentMuxError('Invalid native model usage observation.', 'CONTROL_PROTOCOL_ERROR') }
  const row = (v: unknown, fields: string[]) => rpcRecord(v, fields, 'CONTROL_PROTOCOL_ERROR')
  const count = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0
  const label = (v: unknown) => typeof v === 'string' && !!v.trim() && !/[\u0000-\u001f\u007f]/u.test(v)
  const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0
  const report = row(value, ['observedAt', 'truncated', 'responses', 'turn', 'completed'])
  if (!count(report.observedAt) || typeof report.truncated !== 'boolean' ||
      !Array.isArray(report.responses) || report.responses.length > limit) return bad()
  for (const entry of report.responses) {
    const r = row(entry, ['model', 'at', 'outputTokens'])
    if (!count(r.outputTokens) || r.at !== undefined && !count(r.at) || r.model !== undefined && !label(r.model)) bad()
  }
  if (report.completed !== undefined) {
    const c = row(report.completed, ['id', 'outputTokens', 'durationMs', 'at'])
    if (!label(c.id) || !positive(c.durationMs) || !count(c.outputTokens) || c.at !== undefined && !count(c.at)) bad()
  }
  if (report.turn !== undefined) {
    const t = row(report.turn, ['id', 'waiting', 'ended', 'outputTokens', 'samples', 'measuredTokens', 'measuredMs'])
    if (!label(t.id) || typeof t.waiting !== 'boolean' || typeof t.ended !== 'boolean' ||
        !count(t.measuredTokens) || !count(t.measuredMs) || t.outputTokens !== undefined && !count(t.outputTokens) ||
        !Array.isArray(t.samples) || t.samples.length > limit) return bad()
    for (const sample of t.samples) {
      const s = row(sample, ['at', 'rate'])
      if (!count(s.at) || !positive(s.rate)) bad()
    }
  }
}
