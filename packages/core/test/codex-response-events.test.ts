import { mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readCodexResponseEvents } from '../../providers/src/codex/response-events.js'
import { codexTurnTiming } from '../../providers/src/codex/turn-timing.js'
import { fixtureEpoch } from './helpers/fixture-values.js'

const start = fixtureEpoch(20000), thread = 'original', turnId = 'turn-a'
const window = { turnId, from: start + 1, to: start + 99 }
const session = 'codex_core::session', stream = 'codex_core::stream_events_utils'
const websocket = 'codex_api::endpoint::responses_websocket', tools = 'codex_core::tools::parallel'
// Same nested tracing fields as native CLI 0.180.0 with synthetic identifiers.
const scope = `session_loop{thread_id=${thread}}:codex.turn_input{conversation.id=${thread} turn.id="${turnId}"}:` +
  `turn{thread.id=${thread} turn.id=${turnId}}:session_task.run:run_turn{conversation.id=${thread} turn.id=${turnId}}`
const sample = scope + `:run_sampling_request{turn_id=${turnId} model=test cwd=private}:try_run_sampling_request{turn_id=${turnId} model=test}`
const preparation = scope + `: step_preparation_us thread_id=${thread} turn_id=${turnId} retained=true instructions_us=4 tools_us=3 joined_us=5 resumed_us=1034`
const connect = sample + ':stream_request:model_client.stream_responses_websocket{websocket.warmup=false}:responses_websocket.connect{transport="responses_websocket"}: '
const completed = sample + ':receiving_stream:handle_responses{codex.response.receive_wait_ms=0.001 from="output_item_done"}:handle_output_item_done'
const item = ': Output item item_type="message" item_id="output-1"'
const toolCall = completed + ':handle_tool_call_with_source:dispatch_tool_call_with_code_mode_result{call_id="call-1" aborted=false}: ' +
  'tool call completed event.name="codex.tool_call" trace_id= call_id=call-1 execution_started=true dispatch_duration_ms=0 handler_duration_ms=316 total_duration_ms=316'
let root: string, path: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'codex-response-events-'))
  path = join(root, 'logs_2.sqlite')
})
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }) })

function fixture() {
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE logs (id INTEGER PRIMARY KEY, ts INTEGER, ts_nanos INTEGER, thread_id TEXT, target TEXT, feedback_log_body TEXT);
    CREATE INDEX idx_logs_thread_id_ts ON logs(thread_id, ts DESC, ts_nanos DESC, id DESC)`)
  const insert = db.prepare('INSERT INTO logs(ts,ts_nanos,thread_id,target,feedback_log_body) VALUES (?,?,?,?,?)')
  return { db, [Symbol.dispose]() { db.close() },
    record(offset: number, source: string, body: string, owner = thread) {
      insert.run(Math.floor((start + offset) / 1000), offset % 1000 * 1e6, owner, source, body)
    } }
}
const read = () => readCodexResponseEvents(path, thread, [window]).events.get(turnId)

it('joins only scoped scheduled retries and rejects conflicting or unrelated evidence', () => {
  using f = fixture()
  const target = 'codex_core::responses_retry'
  const retry = scope + `:run_sampling_request{turn_id=${turnId} model=test cwd=private}:handle_response_stream_error{request=original}: ` +
    `retrying response stream turn_id=${turnId} request=original retries=2 max_retries=5 delay=383ms error_kind="request_timeout"`
  f.record(12, target, retry)
  f.record(30, target, retry.replace('request_timeout', 'stream'))
  f.record(31, target, retry.replace('request=original}', 'request=foreign}'))
  f.record(32, target, retry.replace('retries=2', 'retries=6'))
  f.record(33, target, retry.replace('request_timeout', 'unknown'))
  f.record(34, target, retry.replace('turn_id=' + turnId, 'turn_id=foreign'))
  f.record(35, session, retry)
  f.record(36, target, retry, 'foreign')
  f.record(37, target, 'x'.repeat(4097))
  f.record(38, session, preparation)
  expect(read()).toEqual([{ at: start + 12, kind: 'retry', timedOut: true },
    { at: start + 30, kind: 'retry', timedOut: false }, { at: start + 38, kind: 'prepare', resumedMs: 1.034 }])
})

it('reads only the original thread and turn, in native time order including nanoseconds and window edges', () => {
  using f = fixture()
  f.record(99, tools, toolCall)
  f.record(20.75, stream, completed + item)
  f.record(20.25, stream, sample + item)
  f.record(1, session, preparation)
  f.record(3, websocket, connect + 'successfully connected to Responses WebSocket status=101')
  f.record(2, websocket, connect + 'connecting to Responses WebSocket')
  f.record(0, session, preparation)
  f.record(100, session, preparation)
  f.record(30, stream, sample + item, 'other')
  f.record(30, stream, (sample + item).replaceAll(turnId, turnId + '2'))
  f.record(30, stream, (sample + item).replace('thread.id=original', 'thread.id=other'))
  f.record(30, stream, (sample + item).replace('turn_id=turn-a', 'turn_id=other'))
  f.record(30, session, sample + item)
  f.record(30, stream, sample.replace('cwd=private', 'cwd=private item_id=misleading') + ': Output item item_type="message"')
  f.record(30, tools, toolCall.replace(' call_id=call-1 ', ' '))
  f.record(30, websocket, connect.replace('warmup=false', 'warmup=true') + 'connecting to Responses WebSocket')
  f.record(30, websocket, connect + 'successfully connected to Responses WebSocket status=400')
  f.record(30, tools, toolCall.replace('call_id=call-1', 'call_id=wrong'))
  f.record(30, tools, toolCall.replace('316', '-45'))
  f.record(30, tools, toolCall.replace('aborted=false', 'aborted=true'))
  expect(read()).toEqual([
    { at: start + 1, kind: 'prepare', resumedMs: 1.034 },
    { at: start + 2, kind: 'connect' }, { at: start + 3, kind: 'connected' },
    { at: start + 20, kind: 'first', itemId: 'output-1', itemType: 'message' },
    { at: start + 20, kind: 'done', itemId: 'output-1', itemType: 'message', receiveWaitMs: 0.001 },
    { at: start + 99, kind: 'tool', callId: 'call-1', dispatchMs: 0, handlerMs: 316 }
  ])
})

it('reads only the response completion span clock, never a parent, item body or ambiguous clock', () => {
  using f = fixture()
  const reasoning = item.replace('message', 'reasoning')
  f.record(1, stream, sample + reasoning)
  f.record(2, stream, completed.replace('0.001', '0.008125') + reasoning)
  for (const bad of ['-1', 'Infinity', '0.23ms', '12=bad', '0.2 codex.response.receive_wait_ms=0.2']) {
    f.record(3, stream, completed.replace('0.001', bad) + reasoning)
  }
  f.record(4, stream, completed.replace('codex.response.receive_wait_ms=0.001 ', '')
    .replace('cwd=private', 'cwd=private codex.response.receive_wait_ms=4') + reasoning + ' codex.response.receive_wait_ms=42')
  const observations = read()!
  expect(observations).toHaveLength(8)
  expect(observations[0]).toMatchObject({ kind: 'first', itemType: 'reasoning' })
  expect(observations[1]).toMatchObject({ kind: 'done', itemType: 'reasoning', receiveWaitMs: 0.008125 })
  for (const entry of observations.slice(2)) expect(entry).not.toHaveProperty('receiveWaitMs')
})

it('projects the same response item through indexed native events without including the history write delay', async () => {
  using f = fixture()
  const reasoning = item.replace('message', 'reasoning')
  f.record(8, stream, sample + reasoning)
  f.record(36, stream, completed.replace('0.001', '10.625') + reasoning)
  const row = (offset: number, type: string, payload: object) => ({ timestamp: new Date(start + offset).toISOString(), type, payload })
  async function* records() {
    yield row(90, 'token_usage_record', { turn_id: turnId, thread_id: thread, response_id: 'response', usage: { output_tokens: 7 } })
    yield row(68, 'response_item', { type: 'reasoning', id: 'output-1' })
    yield row(2, 'event_msg', { type: 'task_started', turn_id: turnId })
  }
  const report = await codexTurnTiming(records(), { nativeSessionId: thread, usage: { sessionId: thread, firstOrdinal: undefined } },
    { env: { CODEX_HOME: root }, transcriptPath: join(root, 'sessions', 'rollout.jsonl'), limit: 1, signal: new AbortController().signal },
    () => undefined)
  expect(report.responses).toEqual([{ turnStartedAt: start + 2, reportedAt: start + 90, ordinal: 1, outputTokens: 7, toolCalls: 0,
    streamMs: 28, outputWindowMs: 60, reasoningObservedMs: 28, reasoningReceiveWaitMs: 10.625 }])
})

it('keeps independent turns separate even in intersecting windows and withholds conflicting identities', () => {
  using f = fixture()
  f.record(6, session, preparation)
  f.record(7, stream, (sample + item).replaceAll(turnId, 'other-turn'))
  const other = { ...window, turnId: 'other-turn' }
  const expected = [{ at: start + 7, kind: 'first', itemId: 'output-1', itemType: 'message' }]
  expect(readCodexResponseEvents(path, thread, [window, other]).events.get(other.turnId)).toEqual(expected)
  expect(readCodexResponseEvents(path, thread, [window, other, { ...window, to: start + 20 }]).events).toEqual(new Map([[other.turnId, expected]]))
})

it('requires a regular indexed source, preserves cancellation and never creates a database or WAL sidecars', () => {
  expect(read()).toBeUndefined()
  expect(readdirSync(root)).toEqual([])
  const reason = new Error('cancelled')
  expect(() => readCodexResponseEvents(path, thread, [window], AbortSignal.abort(reason))).toThrow(reason)
  {
    using f = fixture()
    const alias = join(root, 'alias')
    symlinkSync(path, alias)
    f.db.exec('PRAGMA journal_mode=WAL')
    f.record(5, session, preparation)
    expect(readCodexResponseEvents(alias, thread, [window]).events.size).toBe(0)
    expect(read()).toHaveLength(1)
    f.db.exec('DROP INDEX idx_logs_thread_id_ts')
    expect(read()).toBeUndefined()
    f.db.exec('CREATE INDEX idx_logs_thread_id_ts ON logs(thread_id)')
    expect(read()).toBeUndefined()
  }
  const files = readdirSync(root)
  expect(read()).toBeUndefined()
  expect(readdirSync(root)).toEqual(files)
})

it('keeps the same indexed read when other threads and time ranges grow and discards incomplete windows', () => {
  using f = fixture()
  f.record(9, stream, sample + item)
  const iterate = StatementSync.prototype.iterate
  let rows = 0, bytes = 0
  vi.spyOn(StatementSync.prototype, 'iterate').mockImplementation(function* (this: StatementSync, ...args: Parameters<StatementSync['iterate']>) {
    for (const row of iterate.apply(this, args)) {
      rows++
      if (typeof row.body === 'string') bytes += Buffer.byteLength(row.body)
      yield row
    }
    return undefined
  })
  const baseline = read()
  expect(baseline).toEqual([{ at: start + 9, kind: 'first', itemId: 'output-1', itemType: 'message' }])
  expect(rows).toBe(1)
  const one = Buffer.byteLength(sample + item)
  expect(bytes).toBe(one)
  f.db.exec(`WITH RECURSIVE seq(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM seq WHERE n<4095)
    INSERT INTO logs(ts,ts_nanos,thread_id,target,feedback_log_body)
    SELECT ${start / 1000}+n%2, 5000000, CASE n%2 WHEN 0 THEN 'other' ELSE 'original' END,'${tools}','unrelated' FROM seq`)
  expect(read()).toEqual(baseline)
  expect({ rows, bytes }).toEqual({ rows: 2, bytes: one * 2 })
  f.record(10, stream, (sample + item) + '大'.repeat(2000))
  expect(read()).toBeUndefined()
  expect(bytes).toBe(one * 3)
  f.db.exec('DELETE FROM logs WHERE ts_nanos=10000000')
  f.db.exec(`WITH RECURSIVE seq(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM seq WHERE n<4095)
    INSERT INTO logs(ts,ts_nanos,thread_id,target,feedback_log_body)
    SELECT ${start / 1000}, 20000000, 'original','other','private' FROM seq`)
  rows = 0
  expect(readCodexResponseEvents(path, thread, [window])).toEqual({ events: new Map(), truncated: true })
  expect({ rows, bytes }).toEqual({ rows: 1025, bytes: one * 4 })
})
