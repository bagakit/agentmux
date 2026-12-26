import { closeSync, lstatSync, openSync, readSync } from 'node:fs'
import { isAbsolute } from 'node:path'

export type CodexResponseEvent = { at: number } & (
  | { kind: 'retry'; timedOut: boolean }
  | { kind: 'prepare'; resumedMs?: number }
  | { kind: 'connect' | 'connected' }
  | { kind: 'first' | 'done'; itemId: string; itemType?: 'reasoning' | 'message'; receiveWaitMs?: number }
  | { kind: 'tool'; callId: string; dispatchMs: number; handlerMs: number }
)
type Window = { turnId: string; from: number; to: number }
const identifier = /^[\w.:-]{1,512}$/u
const spanField = /^(?:thread[._]id|conversation\.id|turn[._]id|websocket\.warmup|from|aborted|call_id)$/u
const receiptField = /^(?:thread_id|turn_id|conversation\.id|item_id|item_type|call_id|event\.name|execution_started|dispatch_duration_ms|handler_duration_ms|resumed_us)$/u
const session = 'codex_core::session'
const websocket = 'codex_api::endpoint::responses_websocket'
const stream = 'codex_core::stream_events_utils'
const tool = 'codex_core::tools::parallel'
const retry = 'codex_core::responses_retry'

function duration(value: string | undefined) {
  return value && /^\d+$/u.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined
}

// Native tracing repeats identifiers in nested spans. Never borrow a parent
// turn's timestamps for a different inner call or infer a turn by proximity.
function parse(target: string, body: string, thread: string, turn: string, at: number): CodexResponseEvent | undefined {
  if (!body.startsWith(`session_loop{thread_id=${thread}}:`) ||
      !body.includes(`:run_turn{conversation.id=${thread} turn.id=${turn}}:`)) return
  const boundary = body.lastIndexOf(': ')
  const span = body.slice(0, boundary), message = body.slice(boundary + 2)
  const fields = new Map<string, string>()
  for (const match of body.matchAll(/[{ ]([\w.]+)=(?:"([^"]*)"|([^ }]*))(?=[ }]|$)/gu)) {
    const [, name, quoted, raw] = match
    if (!name || !(match.index < boundary ? spanField : receiptField).test(name)) continue
    const value = quoted ?? raw!
    if (fields.has(name) && fields.get(name) !== value) return
    fields.set(name, value)
  }
  if (fields.get('thread_id') !== thread || fields.get('conversation.id') !== thread ||
      fields.get('thread.id') !== thread || fields.get('turn.id') !== turn || fields.get('turn_id') !== turn) return
  if (target === retry) {
    // Only count a retry actually scheduled by the original sampling request.
    // Neither a transport warning nor the advertised delay is elapsed time.
    const request = /:run_sampling_request\{[^{}]*\}:handle_response_stream_error\{request=([\w.-]+)\}$/u.exec(span)?.[1]
    const entry = /^retrying response stream turn_id=([\w.:-]+) request=([\w.-]+) retries=(\d+) max_retries=(\d+) delay=\d+(?:\.\d+)?(?:ms|s) error_kind="(stream|request_timeout)"$/u.exec(message)
    if (entry && entry[1] === turn && entry[2] === request && Number(entry[3]) > 0 &&
        Number(entry[3]) <= Number(entry[4]) && Number.isSafeInteger(Number(entry[4])))
      return { at, kind: 'retry', timedOut: entry[5] === 'request_timeout' }
    return
  }
  if (target === session && message.startsWith('step_preparation_us ')) {
    const us = duration(fields.get('resumed_us'))
    return { at, kind: 'prepare', ...(us !== undefined && { resumedMs: us / 1000 }) }
  }
  if (target === websocket && fields.get('websocket.warmup') === 'false' && span.includes(':responses_websocket.connect{')) {
    if (message === 'connecting to Responses WebSocket') return { at, kind: 'connect' }
    if (message === 'successfully connected to Responses WebSocket status=101') return { at, kind: 'connected' }
  }
  if (target === stream && message.startsWith('Output item ')) {
    const itemId = fields.get('item_id')
    if (!itemId || !identifier.test(itemId)) return
    const type = fields.get('item_type')
    const itemType = type === 'reasoning' || type === 'message' ? type : undefined
    if (/:try_run_sampling_request\{[^{}]*\}$/u.test(span)) return { at, kind: 'first', itemId, ...(itemType && { itemType }) }
    if (span.endsWith(':handle_output_item_done') && fields.get('from') === 'output_item_done') {
      // The wait belongs to this completion event alone. Ignore unrelated
      // spans and never infer a transport or server interval from this value.
      const scope = /:handle_responses\{([^{}]*)\}:handle_output_item_done$/u.exec(span)?.[1]
      const waits = scope?.match(/(?:^| )codex\.response\.receive_wait_ms=[^ ]*/gu)
      const raw = waits?.length === 1 ? waits[0]!.slice(waits[0]!.indexOf('=') + 1) : undefined
      const wait = raw && /^\d+(?:\.\d+)?$/u.test(raw) ? Number(raw) : NaN
      return { at, kind: 'done', itemId, ...(itemType && { itemType }),
        ...(itemType && scope && /(?:^| )from="output_item_done"(?: |$)/u.test(scope) &&
          wait <= Number.MAX_SAFE_INTEGER && { receiveWaitMs: wait }) }
    }
  }
  if (target === tool && message.startsWith('tool call completed ') && message.includes(' call_id=') &&
      fields.get('event.name') === 'codex.tool_call' &&
      fields.get('execution_started') === 'true' && fields.get('aborted') === 'false') {
    const callId = fields.get('call_id')
    const dispatchMs = duration(fields.get('dispatch_duration_ms')), handlerMs = duration(fields.get('handler_duration_ms'))
    if (callId && identifier.test(callId) && dispatchMs !== undefined && handlerMs !== undefined)
      return { at, kind: 'tool', callId, dispatchMs, handlerMs }
  }
}

// Even read-only SQLite can create missing WAL sidecars. Never open a cold
// WAL database without the writer's own files, or ignore its WAL via immutable.
function readable(path: string) {
  if (!isAbsolute(path) || !lstatSync(path).isFile()) return false
  const fd = openSync(path, 'r')
  try {
    const mode = Buffer.alloc(2)
    if (readSync(fd, mode, 0, 2, 18) !== 2) return false
    return !mode.includes(2) || lstatSync(path + '-wal').isFile() && lstatSync(path + '-shm').isFile()
  } finally { closeSync(fd) }
}

// Count *all* rows in the index range before filtering targets. A WHERE on a
// sparse target would make LIMIT ineffective as a bound on the underlying walk.
const relevant = `target IN ('${session}', '${websocket}', '${stream}', '${tool}', '${retry}')`
const query = `SELECT ts, ts_nanos, CASE WHEN ${relevant} THEN target END AS source,
  CASE WHEN ${relevant} AND octet_length(feedback_log_body) <= 4096 THEN feedback_log_body END AS body
  FROM logs INDEXED BY idx_logs_thread_id_ts WHERE thread_id=? AND ts BETWEEN ? AND ?
  ORDER BY ts, ts_nanos, id LIMIT ?`

export function readCodexResponseEvents(path: string, threadId: string, windows: readonly Window[],
  signal?: AbortSignal) {
  const found = new Map<string, CodexResponseEvent[]>()
  const result = { events: found, truncated: false }
  signal?.throwIfAborted()
  try {
    if (!windows.length || !identifier.test(threadId) || !readable(path)) return result
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
    using db = new DatabaseSync(path, { readOnly: true })
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + query).all(threadId, 0, 0, 1)
    if (plan.length !== 1 || !String(plan[0]?.detail).includes('SEARCH logs USING INDEX idx_logs_thread_id_ts (thread_id=? AND ts>? AND ts<?)')) return result
    const select = db.prepare(query)
    // Shared ceiling across all windows: 1024 rows of at most 4 KiB plus
    // one overflow sentinel. Never publish a prefix of a truncated window.
    let remaining = 1024
    const selected = windows.slice(0, 64)
    result.truncated = selected.length !== windows.length
    const seen = new Set<string>()
    for (const { turnId, from, to } of selected) {
      signal?.throwIfAborted()
      if (!remaining) { result.truncated = true; break }
      if (seen.has(turnId)) { found.delete(turnId); continue }
      seen.add(turnId)
      if (!identifier.test(turnId) || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from > to) continue
      const events: CodexResponseEvent[] = []
      let truncated = false
      for (const row of select.iterate(threadId, Math.floor(from / 1000), Math.floor(to / 1000), remaining + 1)) {
        signal?.throwIfAborted()
        if (!remaining) return { events: found, truncated: true }
        remaining--
        if (typeof row.source !== 'string' || typeof row.ts !== 'number' || typeof row.ts_nanos !== 'number' ||
            !Number.isInteger(row.ts_nanos) || row.ts_nanos < 0 || row.ts_nanos >= 1e9) continue
        const at = row.ts * 1000 + Math.floor(row.ts_nanos / 1e6)
        if (!Number.isSafeInteger(at) || at < from || at > to) continue
        if (row.source === retry && typeof row.body !== 'string') { result.truncated = true; continue }
        if (typeof row.body !== 'string') { truncated = result.truncated = true; break }
        const event = parse(row.source, row.body, threadId, turnId, at)
        if (event) events.push(event)
      }
      if (!truncated && events.length) found.set(turnId, events)
    }
  } catch { signal?.throwIfAborted() }
  return result
}
