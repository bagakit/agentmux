import { afterEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fixtureEpoch } from './helpers/fixture-values.js'
import * as events from '../../providers/src/codex/response-events.js'
import { codexTurnTiming } from '../../providers/src/codex/turn-timing.js'
import { codexTimingKey } from '../../providers/src/codex/decode-timing.js'
import { parseTurnTiming } from '../src/turn-timing.js'
import { readAgentSessionHistory } from '../src/session-history-reader.js'

afterEach(() => { vi.restoreAllMocks() })
const epoch = fixtureEpoch(3000), thread = 'original', turn = 'turn'
const home = join(tmpdir(), 'response-clock-fixture')
const source = { nativeSessionId: thread, usage: { sessionId: thread, firstOrdinal: undefined } }
const row = (n: number, type: string, payload: object) => ({ timestamp: new Date(epoch + n).toISOString(), type, payload })
const start = row(0, 'event_msg', { type: 'task_started', turn_id: turn })
const end = row(250, 'event_msg', { type: 'task_complete', turn_id: turn, duration_ms: 250, time_to_first_token_ms: 36 })
const usage = (n: number) => row(n, 'token_usage_record', {
  thread_id: thread, turn_id: turn, response_id: 'response-' + n, usage: { output_tokens: 9 }
})
const call = (n: number, id: string) => row(n, 'response_item', { type: 'function_call', call_id: id, id: 'output-' + id })
const result = (n: number, id: string) => row(n, 'response_item', { type: 'function_call_output', call_id: id })
const reply = row(210, 'response_item', { type: 'message', role: 'assistant', id: 'reply' })
type RecordRow = Record<string, unknown> | null
function observe(rows: RecordRow[], limit = 30, clock = vi.fn((_key: string) => undefined as { generationMs: number } | undefined)) {
  async function* reverse() { yield* rows.toReversed() }
  return codexTurnTiming(reverse(), source, { limit, env: { CODEX_HOME: home }, signal: new AbortController().signal,
    transcriptPath: join(home, 'sessions', 'rollout-fixture.jsonl') }, clock)
}
const timeline = [start, call(50, 'a'), call(60, 'b'), usage(65), result(90, 'b'), result(110, 'a'), reply, usage(215), end]
const trace: events.CodexResponseEvent[] = [
  { at: epoch + 3, kind: 'prepare', resumedMs: 1.2 },
  { at: epoch + 6, kind: 'connect' }, { at: epoch + 19, kind: 'connected' },
  { at: epoch + 35, kind: 'first', itemId: 'output-a' },
  { at: epoch + 89, kind: 'tool', callId: 'b', dispatchMs: 1, handlerMs: 26 },
  { at: epoch + 109, kind: 'tool', callId: 'a', dispatchMs: 0, handlerMs: 58 },
  { at: epoch + 112, kind: 'prepare' }, { at: epoch + 143, kind: 'first', itemId: 'reply' },
  { at: epoch + 202, kind: 'done', itemId: 'reply' }
]
const stub = (entries: events.CodexResponseEvent[]) => vi.spyOn(events, 'readCodexResponseEvents')
  .mockReturnValue({ events: new Map([[turn, entries]]), truncated: false })

it('matches original receipts, unions parallel tools and preserves overlapping clocks independently', async () => {
  stub(trace)
  const clock = vi.fn((key: string) => key === codexTimingKey(thread, turn, 'response-65') ? { generationMs: 18, engineMs: 26 } : undefined)
  const report = await observe(timeline, 2, clock)
  expect(parseTurnTiming(report, 2)).toEqual({ truncated: false, responses: [
    { ordinal: 1, turnStartedAt: epoch, reportedAt: epoch + 65, outputTokens: 9, toolCalls: 2, firstTokenMs: 36,
      localResumeMs: 3, preparationResumedMs: 1.2, connectMs: 13, firstOutputWaitMs: 32, outputWindowMs: 25,
      toolWallMs: 60, toolDispatchMs: 1, toolHandlerMs: 84, generationMs: 18, engineMs: 26 },
    { ordinal: 2, turnStartedAt: epoch, reportedAt: epoch + 215, outputTokens: 9, toolCalls: 0,
      localResumeMs: 2, firstOutputWaitMs: 31, outputWindowMs: 67, streamMs: 59 }
  ] })
})

it('withholds ambiguous or out-of-window observations without changing other measurements', async () => {
  stub([...trace, { at: epoch + 7, kind: 'connect' }, { at: epoch + 111, kind: 'prepare' },
    { at: epoch + 110, kind: 'tool', callId: 'a', dispatchMs: 0, handlerMs: 58 }])
  const { responses } = await observe(timeline)
  expect(responses[0]).not.toHaveProperty('toolHandlerMs')
  expect(responses[0]).not.toHaveProperty('connectMs')
  expect(responses[0]).toMatchObject({ firstOutputWaitMs: 32, toolWallMs: 60 })
  expect(responses[1]).not.toHaveProperty('localResumeMs')
  expect(responses[1]).toMatchObject({ streamMs: 59 })
  stub([{ at: epoch + 111, kind: 'tool', callId: 'a', dispatchMs: 0, handlerMs: 58 }])
  const partial = await observe([start, call(50, 'a'), usage(65), result(110, 'a')])
  expect(partial.responses[0]).toMatchObject({ toolWallMs: 60 })
  expect(partial.responses[0]).not.toHaveProperty('toolDispatchMs')
})

it('separates reasoning intervals from final-event receive waits, preserving original item identities and gaps', async () => {
  const rows = [start, usage(30), row(100, 'response_item', { type: 'reasoning', id: 'r1' }),
    row(130, 'response_item', { type: 'reasoning', id: 'r2' }), reply, usage(215), end]
  const observations: events.CodexResponseEvent[] = [
    { at: epoch + 35, kind: 'first', itemId: 'r1', itemType: 'reasoning' },
    { at: epoch + 87, kind: 'done', itemId: 'r1', itemType: 'reasoning', receiveWaitMs: 27.5 },
    { at: epoch + 103, kind: 'first', itemId: 'r2', itemType: 'reasoning' },
    { at: epoch + 126, kind: 'done', itemId: 'r2', itemType: 'reasoning', receiveWaitMs: 20.25 },
    { at: epoch + 140, kind: 'first', itemId: 'reply', itemType: 'message' },
    { at: epoch + 199, kind: 'done', itemId: 'reply', itemType: 'message', receiveWaitMs: 41.25 }
  ]
  stub(observations)
  expect(parseTurnTiming(await observe(rows, 1), 1)).toMatchObject({ truncated: true, responses: [{
    ordinal: 2, reasoningObservedMs: 75, reasoningReceiveWaitMs: 47.75, messageReceiveWaitMs: 41.25
  }] })
  for (const change of [{ at: epoch + 29 }, { itemType: 'message' as const }, { itemId: 'foreign' }, { at: epoch + 89 }]) {
    stub([{ ...observations[0]!, ...change }, ...observations.slice(1)])
    const report = (await observe(rows, 1)).responses[0]!
    expect(report).not.toHaveProperty('reasoningObservedMs')
    expect(report).not.toHaveProperty('reasoningReceiveWaitMs')
    expect(report.messageReceiveWaitMs).toBe(41.25)
  }
  stub([{ at: epoch + 35, kind: 'done', itemId: 'r1', itemType: 'reasoning' }, observations[0]!, ...observations.slice(2)])
  expect((await observe(rows, 1)).responses[0]).not.toHaveProperty('reasoningObservedMs')
  stub([...observations, observations[1]!])
  expect((await observe(rows, 1)).responses[0]).not.toHaveProperty('reasoningObservedMs')
  stub(observations.with(1, { at: epoch + 87, kind: 'done', itemId: 'r1', itemType: 'reasoning', receiveWaitMs: 54 }))
  const partial = parseTurnTiming(await observe(rows, 1), 1).responses[0]!
  expect(partial.reasoningObservedMs).toBe(75)
  expect(partial).not.toHaveProperty('reasoningReceiveWaitMs')
})

it('cannot join through malformed, foreign, duplicate or post-terminal evidence', async () => {
  const invalid = [
    [start, call(50, 'a'), null, usage(65)], [start, call(50, 'a'), { type: 'token_usage_record' }, usage(65)],
    [start, usage(65), usage(65)], [start, usage(65), result(90, 'missing')], [start, usage(65), end, usage(350)],
    [start, usage(65), start, usage(215)], [start, usage(65), usage(45)], [usage(65)],
    [start, row(6, 'response_item', { ...call(6, 'a').payload, turn_id: turn,
      internal_chat_message_metadata_passthrough: { turn_id: 'another' } }), usage(65)],
    [start, row(6, 'token_usage_record', { ...usage(6).payload, thread_id: 'foreign' })]
  ]
  for (const rows of invalid) expect(await observe(rows)).toEqual({ responses: [], truncated: true })
  expect((await observe([start, usage(15), end])).responses[0]).not.toHaveProperty('firstTokenMs')
})

it('reads clocks for the requested suffix only, bounded even inside one very large turn', async () => {
  const clock = vi.fn(() => undefined)
  const large = [start, ...Array.from({ length: 4080 }, (_, i) => usage(1 + i))]
  const report = await observe(large, 1, clock)
  expect(clock).toHaveBeenCalledExactlyOnceWith(codexTimingKey(thread, turn, 'response-4080'))
  expect(report).toMatchObject({ truncated: true, responses: [{ ordinal: 4080 }] })
  expect(await observe([...large, ...Array.from({ length: 16 }, (_, i) => usage(4081 + i))], 1, clock))
    .toEqual({ truncated: true, responses: [] })
  expect(clock).toHaveBeenCalledTimes(1)
})

it('rejects unsafe wire clocks and prevents ordinary history side effects on unsupported owners', async () => {
  const item = { ordinal: 1, turnStartedAt: epoch, reportedAt: epoch + 50, outputTokens: 4, toolCalls: 0 }
  for (const bad of [{ body: 'hidden' }, { connectMs: 10 }, { engineMs: 5, generationMs: 6 },
    { outputWindowMs: Infinity }, { toolDispatchMs: 5 }, { localResumeMs: -1 }, { firstTokenMs: 51 },
    { reasoningReceiveWaitMs: 4 }, { reasoningObservedMs: 51 }, { reasoningObservedMs: 3, reasoningReceiveWaitMs: 5 },
    { messageReceiveWaitMs: 52 }]) {
    expect(() => parseTurnTiming({ truncated: false, responses: [{ ...item, ...bad }] }, 1)).toThrow()
  }
  const client = { sessionHistoryPage: vi.fn(), sessionHistorySources: vi.fn(), sessionTimeline: vi.fn() }
  await expect(readAgentSessionHistory(client, { hostId: 'local', agentSessionId: 'original', source: 'native', kind: 'turn-timing' }))
    .rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_UNSUPPORTED' })
  expect(client.sessionHistoryPage).not.toHaveBeenCalled()
})

it('keeps observed retries inside the requested receipt tail and isolates old wire contracts', async () => {
  stub([{ at: epoch + 12, kind: 'retry', timedOut: true }, { at: epoch + 66, kind: 'retry', timedOut: false }])
  const page = await observe(timeline, 1)
  const last = parseTurnTiming(page, 1, 'retries').responses[0]!
  expect(last).toMatchObject({ ordinal: 2, responseRetries: 1 })
  expect(last).not.toHaveProperty('requestTimeoutRetries')
  for (const mode of [false, true]) expect(() => parseTurnTiming(page, 1, mode)).toThrow()
  for (const bad of [{ requestTimeoutRetries: 2 }, { responseRetries: 0 }, { responseRetries: 1.1 }, { requestTimeoutRetries: -1 }])
    expect(() => parseTurnTiming({ ...page, responses: [{ ...last, ...bad }] }, 1, 'retries')).toThrow()
})

it('selects optional timing fields before the page budget and keeps legacy responses stable', async () => {
  const agentSessionId = 'original', hostId = 'local', providerId = 'codex'
  const input = { hostId, agentSessionId, source: 'native', kind: 'turn-timing', maxBytes: 4096 } as const
  const history = { providerId, nativeHandle: { kind: 'provider', providerId, sessionId: thread } }
  const client = { sessionHistorySources: vi.fn().mockResolvedValue([{ hostId, agentSessionId, history }]),
    sessionTimeline: vi.fn(), sessionHistoryPage: vi.fn() }
  const responses = Array.from({ length: 20 }, (_, i) => ({
    turnStartedAt: epoch, reportedAt: epoch + i + 3, ordinal: i + 1, toolCalls: 1, outputTokens: 5,
    reasoningObservedMs: 2, reasoningReceiveWaitMs: 1, messageReceiveWaitMs: 1, repeatedToolCalls: 0
  }))
  const readPinnedNativeHistory = vi.fn().mockResolvedValue({ agentSessionId, source: { providerId, nativeSessionId: thread },
    turnTiming: { truncated: false, responses } })
  const basic = await readAgentSessionHistory(client, input, { readPinnedNativeHistory })
  const details = await readAgentSessionHistory(client, { ...input, timingDetails: true }, { readPinnedNativeHistory })
  expect(basic.turnTiming!.responses.length).toBeGreaterThan(details.turnTiming!.responses.length)
  expect(basic.turnTiming!.responses.at(-1)).toEqual({
    turnStartedAt: epoch, reportedAt: epoch + 22, ordinal: 20, toolCalls: 1, outputTokens: 5
  })
  expect(details.turnTiming!.responses.at(-1)).toEqual(responses.at(-1))
})
