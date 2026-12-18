import type { AgentSessionHistoryItem, AgentSessionHistoryMetrics } from './types.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

/** Native history only. All time points belong to the original Host. */
export type AgentModelUsage = {
  observedAt: number
  truncated: boolean
  /** Each identified response is counted once. Unattributed output stays separate. */
  responses: (Omit<NonNullable<AgentSessionHistoryMetrics['response']>, 'id'> & { at?: number })[]
  turn?: {
    id: string
    waiting: boolean
    ended: boolean
    outputTokens?: number
    /** Estimated tok/s between positive output reports, across at most three intervals. */
    samples: { at: number; rate: number }[]
    measuredTokens: number
    measuredMs: number
  }
  completed?: {
    id: string; outputTokens: number; durationMs: number; at?: number
    /** First response only. Excludes the first token and ends before tool execution. */
    decode?: { measuredTokens: number; measuredMs: number }
  }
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
  const settled = new Set<string>()
  const recent: Counter[] = []
  let turn: Turn | undefined
  let lastTime: number | undefined
  let activeMs = 0
  let baseline: number | undefined
  // Only the first response shares a time origin with the turn's TTFT. Clipped
  // history, unexplained counts and a tool return before the receipt break that join.
  let first: { id: string; start: number; toolAt?: number; receipt?: Counter } | undefined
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
    // A malformed optional turn counter does not revoke an independently qualified receipt.
    if (response && (!item.metricsDiagnostic || item.metricsDiagnostic.code === 'NATIVE_HISTORY_METRICS_UNAVAILABLE')) {
      const { id, model, outputTokens, inputTokens, cachedInputTokens, generationMs } = response
      responses.set(id, { outputTokens, ...(model ? { model } : {}), ...(at === undefined ? {} : { at }),
        ...(inputTokens === undefined ? {} : { inputTokens }),
        ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
        ...(generationMs === undefined ? {} : { generationMs }) })
    }
    const starts = metrics?.turnStart
    const total = metrics?.scope === 'turn' ? metrics.usage?.outputTokens : undefined
    const tools = item.contentParts.filter(part => part.kind === 'tool-call' || part.kind === 'tool-result')
    // An unconfirmed tool boundary breaks timing, not a previous verified count.
    const invalidCount = item.metricsDiagnostic && (!tools.length || metrics !== undefined)
    if (starts) first = turnId && at !== undefined ? { id: turnId, start: at } : undefined
    if (first && (at !== undefined && lastTime !== undefined && !starts && at < lastTime || item.metricsDiagnostic || item.turnOutcomeDiagnostic || turnId && turnId !== first.id ||
        total !== undefined && first.receipt && total < first.receipt.tokens)) first = undefined
    if (first && !first.receipt) {
      if (tools.length) {
        if (at === undefined || tools.some(t => t.kind === 'tool-result' || !t.callId)) first = undefined
        else first.toolAt ??= at
      }
      if (first && (response || total)) {
        if (!response || at === undefined || response.outputTokens !== total || total <= 1 ||
            (first.toolAt !== undefined && at < first.toolAt)) first = undefined
        else first.receipt = { tokens: total, ms: (first.toolAt ?? at) - first.start }
      }
    }
    // Wall throughput is a join on the exact native turn, even if other turns interleave.
    if (turnId) {
      if (starts || invalidCount) totals.delete(turnId)
      if (!item.metricsDiagnostic && total !== undefined) totals.set(turnId, total)
    }
    if (item.turnOutcome?.status === 'completed') {
      delete report.completed
      const outputTokens = turnId && totals.get(turnId)
      if (turnId && typeof outputTokens === 'number' && metrics?.scope === 'turn' && metrics.durationMs) {
        const endedAt = item.completedAt ?? at
        report.completed = { id: turnId, outputTokens, durationMs: metrics.durationMs,
          ...(endedAt === undefined ? {} : { at: endedAt }) }
        const ttft = metrics.timeToFirstTokenMs
        if (first?.id === turnId && first.receipt && endedAt !== undefined && endedAt >= first.start + first.receipt.ms &&
            ttft !== undefined && ttft > 0 &&
            first.receipt.ms <= metrics.durationMs && first.receipt.ms - ttft >= 1000) {
          report.completed.decode = { measuredTokens: first.receipt.tokens - 1, measuredMs: first.receipt.ms - ttft }
        }
      }
    }
    if (item.turnOutcome) first = undefined
    if (turnId && (starts || total !== undefined || item.turnOutcome) && (starts || turnId !== turn?.id)) {
      turn = { id: turnId, waiting: false, ended: false, samples: [], measuredTokens: 0, measuredMs: 0 }
      pending.clear()
      settled.clear()
      resetTiming()
      lastTime = at
    }
    if (!turn || turn.ended) continue
    if (item.metricsDiagnostic || item.turnOutcomeDiagnostic || (turnId && turnId !== turn.id)) {
      resetTiming()
      if (invalidCount && (!turnId || turnId === turn.id)) delete turn.outputTokens
      continue
    }
    if (!tools.length && total === undefined && !item.turnOutcome) continue
    if (at === undefined || lastTime === undefined || at < lastTime) resetTiming()
    else if (!pending.size) activeMs += at - lastTime
    lastTime = at
    for (const tool of tools) {
      if (!tool.callId) resetTiming()
      else if (tool.kind === 'tool-call') pending.add(tool.callId)
      else if (pending.delete(tool.callId)) settled.add(tool.callId)
      // Some providers mirror the same result with additional file metadata.
      else if (!settled.has(tool.callId)) resetTiming()
    }
    turn.waiting = pending.size > 0
    if (total !== undefined && total !== turn.outputTokens) {
      if (turn.outputTokens !== undefined && total < turn.outputTokens) resetTiming()
      turn.outputTokens = total
      // A turn may be open long before inference. Only two positive reports
      // bound a delta, even on a page that includes the original turn start.
      if (baseline !== undefined && activeMs === 0) resetTiming()
      if (baseline === undefined) {
        if (total > 0 && at !== undefined) baseline = total
        activeMs = 0
      } else if (at !== undefined && activeMs >= 1000) {
        const tokens = total - baseline
        turn.measuredTokens += tokens
        turn.measuredMs += activeMs
        recent.push({ tokens, ms: activeMs })
        if (recent.length > 3) recent.shift()
        const sum = recent.reduce((a, b) => ({ tokens: a.tokens + b.tokens, ms: a.ms + b.ms }), { tokens: 0, ms: 0 })
        turn.samples.push({ at, rate: sum.tokens * 1000 / sum.ms })
        baseline = total
        activeMs = 0
      }
    }
    if (item.turnOutcome && turnId === turn.id) {
      turn.ended = true
      const duration = metrics?.scope === 'turn' ? metrics.durationMs : undefined
      if (turn.waiting || item.turnOutcome.status !== 'completed' ||
          (duration !== undefined && turn.measuredMs > duration)) resetTiming()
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
  const count = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0
  const label = (v: unknown) => typeof v === 'string' && !!v.trim() && !/[\u0000-\u001f\u007f]/u.test(v)
  const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0
  const report = row(value, ['observedAt', 'truncated', 'responses', 'turn', 'completed'])
  if (!count(report.observedAt) || typeof report.truncated !== 'boolean' ||
      !Array.isArray(report.responses) || report.responses.length > limit) return bad()
  for (const entry of report.responses) {
    const r = row(entry, ['model', 'at', 'outputTokens', 'inputTokens', 'cachedInputTokens', 'generationMs'])
    if (!count(r.outputTokens) || r.at !== undefined && !count(r.at) || r.model !== undefined && !label(r.model) ||
        r.inputTokens !== undefined && !count(r.inputTokens) ||
        r.cachedInputTokens !== undefined && (!count(r.inputTokens) || !count(r.cachedInputTokens) || r.cachedInputTokens > r.inputTokens) ||
        r.generationMs !== undefined && (r.outputTokens <= 1 || !positive(r.generationMs))) bad()
  }
  if (report.completed !== undefined) {
    const c = row(report.completed, ['id', 'outputTokens', 'durationMs', 'at', 'decode'])
    if (!label(c.id) || !positive(c.durationMs) || !count(c.outputTokens) || c.at !== undefined && !count(c.at)) bad()
    if (c.decode !== undefined) {
      const d = row(c.decode, ['measuredTokens', 'measuredMs'])
      if (!count(d.measuredTokens) || Number(d.measuredTokens) <= 0 || Number(d.measuredTokens) >= Number(c.outputTokens) ||
          !count(d.measuredMs) || Number(d.measuredMs) < 1000 || Number(d.measuredMs) >= Number(c.durationMs)) bad()
    }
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
