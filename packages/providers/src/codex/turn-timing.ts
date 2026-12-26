import { createHash } from 'node:crypto'
import { join, resolve, sep } from 'node:path'
import { codexHome, codexTranscriptRoots } from './native-catalog.js'
import { codexTimingKey } from './decode-timing.js'
import { usageOrigin, type RolloutUsage } from './usage-origin.js'
import { codexResponseUsage } from './usage.js'
import { readCodexResponseEvents, type CodexResponseEvent } from './response-events.js'

type Row = Record<string, unknown>
type Marker = { at: number; type: string; turn?: string; item?: string; call?: string;
  toolDigest?: string; response?: string; tokens?: number; firstTokenMs?: number }
type Clock = (key: string) => { generationMs: number; engineMs?: number } | undefined
type Turn = { turnId: string; from: number; to: number; markers: Marker[] }
const id = (v: unknown) => typeof v === 'string' && /^[!-~]{1,512}$/u.test(v) ? v : undefined
const itemTypes = new Set(['message', 'reasoning', 'function_call', 'custom_tool_call', 'web_search_call'])
const resultTypes = new Set(['function_call_output', 'custom_tool_call_output'])

/** Only bounded machine identifiers and clocks survive a reverse-scan iteration. */
function marker(row: Row, source: RolloutUsage): Marker | null | undefined {
  const payload = row.payload as Row | undefined
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const type = row.type === 'token_usage_record' ? 'receipt' : payload.type
  const event = row.type === 'event_msg' && (type === 'task_started' || type === 'task_complete' || type === 'turn_aborted')
  if (!event && row.type !== 'response_item' && row.type !== 'token_usage_record') return
  if (typeof type !== 'string') return
  const origin = usageOrigin(row, payload, source)
  if (origin === 'inherited') return
  const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN
  if (origin !== 'own' || !Number.isSafeInteger(at) || at < 0) return null
  const metadata = row.type === 'response_item' ? payload.internal_chat_message_metadata_passthrough as Row | undefined : undefined
  const direct = id(payload.turn_id), nested = id(metadata?.turn_id)
  if (payload.turn_id != null && !direct || metadata?.turn_id != null && !nested || direct && nested && direct !== nested) return null
  const turn = direct ?? nested
  if (event) {
    const ttft = payload.time_to_first_token_ms, duration = payload.duration_ms
    return turn ? { at, type, turn, ...(type === 'task_complete' && typeof ttft === 'number' && Number.isSafeInteger(ttft) && ttft > 0 &&
      typeof duration === 'number' && Number.isSafeInteger(duration) && ttft < duration && { firstTokenMs: ttft }) } : null
  }
  if (row.type === 'token_usage_record') {
    const response = id(payload.response_id), counts = codexResponseUsage(payload.usage as Row | undefined)
    if (!turn || !response || !counts || payload.thread_id !== source.nativeSessionId) return null
    return { at, type, turn, response, tokens: counts.outputTokens }
  }
  if (!itemTypes.has(type) && !resultTypes.has(type) || type === 'message' && payload.role !== 'assistant') return
  const item = id(payload.id), call = id(payload.call_id)
  // Compare native envelopes byte for byte. Embedded programs stay opaque. An
  // identical call may still be necessary (for instance, observing a changed state).
  const input = type === 'function_call' ? payload.arguments : type === 'custom_tool_call' ? payload.input : undefined
  const toolDigest = typeof input === 'string' && id(payload.name) && (payload.namespace == null || id(payload.namespace))
    ? createHash('sha256').update(JSON.stringify([type, payload.namespace, payload.name])).update(input, 'utf16le').digest('hex')
    : undefined
  return { at, type, ...(toolDigest && { toolDigest }), ...(turn && { turn }), ...(item && { item }), ...(call && { call }) }
}

function toolTimes(calls: Marker[], results: Map<string, number>, events: Map<string, CodexResponseEvent | null>): {
  end?: number; toolWallMs?: number; toolDispatchMs?: number; toolHandlerMs?: number
} {
  if (!calls.length) return {}
  let end = 0, wall = 0, dispatch = 0, handler = 0, complete = true
  for (const call of calls) {
    const until = call.call && results.get(call.call)
    if (!until || until < call.at) return {}
    wall += Math.max(0, until - Math.max(end, call.at))
    end = Math.max(end, until)
    const event = call.call && events.get(call.call)
    if (event && event.kind === 'tool' && event.at >= call.at && event.at <= until &&
        event.handlerMs <= until - call.at + 1 && event.dispatchMs <= until - call.at + 1) {
      dispatch += event.dispatchMs
      handler += event.handlerMs
    } else complete = false
  }
  return { end, toolWallMs: wall, ...(complete && Number.isSafeInteger(dispatch) && Number.isSafeInteger(handler) &&
    { toolDispatchMs: dispatch, toolHandlerMs: handler }) }
}

function beforeOutput(events: CodexResponseEvent[], pairs: Map<string, ItemPair | null>, first: Marker | undefined, after: number | undefined) {
  if (!first?.item || after === undefined) return {}
  const start = pairs.get(first.item)?.first?.at
  if (start === undefined || start < after || start > first.at) return {}
  const window = events.filter(e => e.at >= after && e.at <= start)
  const preparations = window.filter(e => e.kind === 'prepare')
  const ready = preparations[0]
  if (preparations.length !== 1 || !ready || ready.kind !== 'prepare') return { start }
  const connects = window.filter(e => e.kind === 'connect' || e.kind === 'connected')
  const [open, ack] = connects
  return { start, localResumeMs: ready.at - after, firstOutputWaitMs: start - ready.at,
    ...(ready.resumedMs !== undefined && { preparationResumedMs: ready.resumedMs }),
    ...(connects.length === 2 && open?.kind === 'connect' && ack?.kind === 'connected' && open.at >= ready.at &&
      { connectMs: ack.at - open.at }) }
}

type OutputEvent = Extract<CodexResponseEvent, { itemId: string }>
type ItemPair = { first?: OutputEvent | null; done?: OutputEvent | null }

// Match every item of this kind in the original response. A gap or overlap
// cannot be treated as zero or silently shrink the measured interval.
function itemTiming(pending: Marker[], pairs: Map<string, ItemPair | null>, type: 'reasoning' | 'message', from: number) {
  let matched = false, observed = 0, received: number | undefined = 0
  for (const item of pending) {
    if (item.type !== type) continue
    const pair = item.item && pairs.get(item.item)
    if (!pair || pair.first?.itemType !== type || pair.done?.itemType !== type ||
        pair.first.at < from || pair.done.at < pair.first.at || pair.done.at > item.at) return {}
    const duration = pair.done.at - pair.first.at
    observed += duration
    // Trace timestamps are floored to milliseconds. The native wait is fractional.
    const wait = pair.done.receiveWaitMs
    if (received !== undefined && wait !== undefined && wait <= duration + 1) received += wait
    else received = undefined
    from = pair.done.at
    matched = true
  }
  if (!matched) return {}
  if (received !== undefined && received > observed + 1) received = undefined
  if (type === 'message') return received === undefined ? {} : { messageReceiveWaitMs: received }
  return { reasoningObservedMs: observed, ...(received !== undefined && { reasoningReceiveWaitMs: received }) }
}

function project(turn: Turn, thread: string, events: CodexResponseEvent[], clock: Clock, keep: number) {
  const results = new Map<string, number>(), tools = new Map<string, CodexResponseEvent | null>()
  const receipts = new Set<string>(), calls = new Set<string>(), items = new Set<string>()
  const pairs = new Map<string, ItemPair | null>()
  for (const event of events) {
    if (event.kind === 'tool') tools.set(event.callId, tools.has(event.callId) ? null : event)
    if (event.kind === 'first' || event.kind === 'done') {
      const pair = pairs.get(event.itemId)
      if (pair === null || event.kind === 'first' && pair?.done !== undefined) pairs.set(event.itemId, null)
      else pairs.set(event.itemId, { ...pair, [event.kind]: pair?.[event.kind] === undefined ? event : null })
    }
  }
  let lastAt = turn.from, ended = false
  for (const row of turn.markers) {
    if (ended || row.at < lastAt || row.turn && row.turn !== turn.turnId) return
    ended = row.type === 'task_complete' || row.type === 'turn_aborted'
    lastAt = row.at
    if (row.response) {
      if (receipts.has(row.response)) return
      receipts.add(row.response)
    }
    if (resultTypes.has(row.type)) {
      if (!row.call || !calls.has(row.call) || results.has(row.call)) return
      results.set(row.call, row.at)
    } else if (itemTypes.has(row.type)) {
      if (row.item && items.has(row.item)) return
      if (row.item) items.add(row.item)
      if (row.type === 'function_call' || row.type === 'custom_tool_call') {
        if (!row.call || calls.has(row.call)) return
        calls.add(row.call)
      }
    }
  }
  const output = []
  let after: number | undefined = turn.from
  const ttft = turn.markers.at(-1)?.firstTokenMs
  let ordinal = 0
  let previousReceipt = turn.from, cursor = 0
  const invoked = new Set<string>()
  let comparable = true
  let pending: Marker[] = []
  for (const row of turn.markers) {
    if (itemTypes.has(row.type)) pending.push(row)
    if (!row.response) continue
    const linked = pending.filter(m => m.type === 'function_call' || m.type === 'custom_tool_call')
    let repeatedToolCalls = 0
    for (const { toolDigest } of linked) {
      if (!toolDigest) comparable = false
      else if (invoked.has(toolDigest)) repeatedToolCalls++
      else invoked.add(toolDigest)
    }
    const { end, ...tool } = toolTimes(linked, results, tools)
    if (++ordinal <= receipts.size - keep) {
      after = end
      previousReceipt = row.at
      pending = []
      continue
    }
    // Count observations in disjoint receipt windows, including retries
    // concurrent with tools. A retry cannot manufacture a response or clock.
    let responseRetries = 0, requestTimeoutRetries = 0
    while (cursor < events.length && events[cursor]!.at <= row.at) {
      const event = events[cursor++]!
      if (event.kind !== 'retry' || event.at <= previousReceipt) continue
      responseRetries++
      if (event.timedOut) requestTimeoutRetries++
    }
    const key = codexTimingKey(thread, turn.turnId, row.response)
    const { start, ...local } = beforeOutput(events, pairs, pending[0], after)
    const last = pending.at(-1)
    const finish = last?.item ? pairs.get(last.item)?.done?.at : undefined
    output.push({ turnStartedAt: turn.from, ordinal, reportedAt: row.at,
      outputTokens: row.tokens!, toolCalls: linked.length, ...local, ...tool,
      ...(responseRetries && { responseRetries }),
      ...(requestTimeoutRetries && { requestTimeoutRetries }),
      ...(comparable && linked.length > 0 && { repeatedToolCalls }),
      ...(ordinal === 1 && ttft !== undefined && ttft <= row.at - turn.from && { firstTokenMs: ttft }),
      ...(start !== undefined && last && { outputWindowMs: last.at - start }),
      ...(start !== undefined && finish !== undefined && finish >= start && finish <= row.at && { streamMs: finish - start }),
      ...itemTiming(pending, pairs, 'reasoning', previousReceipt),
      ...itemTiming(pending, pairs, 'message', previousReceipt),
      ...(key && row.tokens! > 1 ? clock(key) : undefined) })
    // A tool gap is never a preparation or transport sample.
    after = end
    previousReceipt = row.at
    pending = []
  }
  return output
}

export const timingMarkers = ['task_started', 'task_complete', 'turn_aborted', 'response_item', 'token_usage_record']

/** Native timeline boundaries qualify every log join; the log itself cannot create a response. */
export async function codexTurnTiming(rows: AsyncIterable<Row | null>, rollout: RolloutUsage, context: {
  limit: number; env: Readonly<NodeJS.ProcessEnv>; transcriptPath?: string; signal: AbortSignal
}, clock: Clock) {
  const turns: (Turn & { keep: number })[] = []
  const seen = new Set<string>(), duplicates = new Set<string>()
  let markers: Marker[] = [], damaged = false, truncated = false, count = 0, examined = 0
  for await (const row of rows) {
    if (++examined > 4096 || count >= context.limit) { truncated = true; break }
    const m = row && marker(row, rollout)
    if (m === undefined) continue
    if (!m) { damaged = truncated = true; continue }
    if (m.type === 'task_started') {
      if (seen.has(m.turn!)) duplicates.add(m.turn!)
      seen.add(m.turn!)
      if (!damaged && markers.some(r => r.response)) {
        turns.push({ turnId: m.turn!, from: m.at, to: markers[0]!.at, markers: markers.reverse(), keep: context.limit - count })
        count += markers.filter(r => r.response).length
      }
      markers = []
      damaged = false
    } else markers.push(m)
  }
  if (markers.length) truncated = true
  const home = codexHome(context.env)
  const path = context.transcriptPath && resolve(context.transcriptPath)
  const local = path && codexTranscriptRoots(context.env).some(root => path.startsWith(root + sep))
  const events = local ? readCodexResponseEvents(join(home, 'logs_2.sqlite'), rollout.nativeSessionId, turns, context.signal) : undefined
  const responses: NonNullable<ReturnType<typeof project>> = []
  for (const turn of turns.reverse()) {
    context.signal.throwIfAborted()
    const prev = responses.at(-1)
    if (duplicates.has(turn.turnId) || prev && turn.from <= prev.reportedAt) { truncated = true; continue }
    const projected = project(turn, rollout.nativeSessionId, events?.events.get(turn.turnId) ?? [], clock, turn.keep)
    if (!projected) truncated = true
    else responses.push(...projected)
  }
  return { responses, truncated: truncated || count > context.limit || events?.truncated === true }
}
