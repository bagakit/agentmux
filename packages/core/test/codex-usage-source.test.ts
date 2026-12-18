import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { outputProviders } from '@agentmux/providers/machine-output'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxClient } from '../src/client.js'
import { readCodexSavedSessionHistoryPage, readCodexSavedSessionHistoryRecord } from '../src/providers/codex-history-reader.js'
import { fixtureEpoch } from './helpers/fixture-values.js'

const source = { providerId: 'codex', nativeSessionId: 'child-thread' }
const reference = { hostId: 'local', agentSessionId: 'saved-agent' }
const split = { session_id: 'shared-session', history_mode: 'paginated' }
const boundary = { ...split, subagent_history_start_ordinal: 10 }
const counter = (ordinal: unknown, extra = {}) => ({
  type: 'token_usage_record', ordinal, payload: {
    thread_id: source.nativeSessionId, session_id: split.session_id, turn_id: 'turn',
    response_id: 'response', model: 'reported-model', usage: { output_tokens: 17 },
    turn_token_usage: { output_tokens: 42 }, ...extra
  }
})
const jsonl = (rows: object[]) => rows.map(row => JSON.stringify(row) + '\n').join('')
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const release of cleanup.splice(0).reverse()) await release() })

async function fixture(header: object, rows: object[]) {
  const root = await mkdtemp(join(tmpdir(), 'codex-usage-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const transcriptPath = join(root, 'history.jsonl')
  const meta = { type: 'session_meta', payload: { id: source.nativeSessionId, cwd: root, ...header } }
  await writeFile(transcriptPath, jsonl([meta, ...rows]))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.json'))
  const at = fixtureEpoch(0, 0, 1)
  await store.compareAndSwap(null, { ...reference, kind: 'agent', providerId: 'codex', executorId: 'codex',
    workspacePath: root, run: { runId: 'saved-run' }, retiredRuns: [], createdAt: at, updatedAt: at,
    hookBindingId: 'binding', hookToken: 'token',
    nativeHandle: { kind: 'provider', providerId: source.providerId, sessionId: source.nativeSessionId, transcriptPath } })
  const client = new AgentMuxClient({ store })
  cleanup.push(async () => { await client.dispose() })
  return {
    page: (limit = 80) => client.sessionHistoryPage(reference.agentSessionId, { limit }),
    timed: (decodeTiming: (key: string) => number | undefined) => readCodexSavedSessionHistoryPage({
      source, transcriptPath, workspacePath: root, command: 'unused', args: [], env: {},
      signal: new AbortController().signal, limit: 80, decodeTiming }),
    usage: () => client.readAgentSessionHistory({ ...reference, kind: 'model-usage', source: 'native', limit: 80 }),
    record: (recordId: string, turnId: string) => readCodexSavedSessionHistoryRecord({
      source, transcriptPath, workspacePath: root, command: 'unused', args: [], env: {},
      signal: new AbortController().signal, recordId, turnId }),
    async append(records: object[]) {
      const checkpoint = await client.sessionHistoryCheckpoint(reference.agentSessionId)
      await appendFile(transcriptPath, jsonl(records))
      return client.readSessionHistoryChanges(reference.agentSessionId, { checkpoint, limit: 80 })
    }
  }
}

it('uses inclusive response counts without adding cache or reasoning to Codex totals', async () => {
  const usage = { input_tokens: 50, cached_input_tokens: 40, cache_write_input_tokens: 4, output_tokens: 17, reasoning_output_tokens: 5 }
  const f = await fixture(boundary, [
    counter(10, { usage, turn_token_usage: { input_tokens: 120, cached_input_tokens: 90, output_tokens: 42 } }),
    counter(11, { response_id: 'malformed-cache', usage: { ...usage, cached_input_tokens: 51 } }),
    counter(12, { response_id: 'missing-cache', usage: { input_tokens: 2, output_tokens: 3 } })
  ])
  expect((await f.page()).items[0]!.metrics?.usage).toEqual({ inputTokens: 120, cachedInputTokens: 90, outputTokens: 42 })
  expect((await f.usage()).modelUsage?.responses).toEqual([
    { model: 'reported-model', inputTokens: 50, cachedInputTokens: 40, outputTokens: 17 },
    { model: 'reported-model', inputTokens: 50, outputTokens: 17 },
    { model: 'reported-model', inputTokens: 2, outputTokens: 3 }
  ])
})

it('pairs only owned Codex responses across machine and history without exposing the timing key', async () => {
  const native = outputProviders.find(p => p.id === source.providerId)!
  const machine = await native.open('rollout.jsonl', async () => ({
    type: 'session_meta', payload: { id: source.nativeSessionId, ...boundary }
  }))
  const receipt = { ...counter(10), timestamp: new Date(fixtureEpoch(0, 0, 1)).toISOString() }
  const paired = machine!.project(receipt)
  expect(paired?.model).toBe('reported-model')
  expect(paired?.timingKey).toBeTruthy()
  const f = await fixture(boundary, [
    counter(9), receipt, counter(11, { turn_id: 'other' }),
    counter(12, { response_id: 'short', usage: { output_tokens: 1 } }),
    counter(13, { thread_id: 'sibling' })
  ])
  const lookups: string[] = []
  const page = await f.timed(key => {
    lookups.push(key)
    return key === paired!.timingKey ? 6.5 : undefined
  })
  expect(lookups).toHaveLength(2)
  expect(page.items.map(item => item.metrics?.response?.generationMs)).toEqual([undefined, 6.5, undefined, undefined, undefined])
  expect(JSON.stringify(page)).not.toContain(paired!.timingKey!)
})

it('uses the first header for child counters across exact, tail, changes and public model usage reads', async () => {
  const copy = { type: 'session_meta', payload: { id: 'copied', session_id: 'foreign', subagent_history_start_ordinal: 0 } }
  const f = await fixture(boundary, [copy])
  const delta = await f.append([counter(9, { response_id: 'inherited' }), counter(10), counter(11)])
  const { items } = await f.page()
  expect(items).toHaveLength(3)
  expect(delta.items.map(item => item.metrics)).toEqual(items.map(item => item.metrics))
  expect(items[0]!.metrics).toBeUndefined()
  expect(items[0]!.contentParts).not.toHaveLength(0)
  expect(items[1]!.metrics).toMatchObject({ usage: { outputTokens: 42 }, response: { outputTokens: 17 } })
  expect((await f.page(1)).items[0]!.metrics).toEqual(items[1]!.metrics)
  for (const item of items) expect((await f.record(item.id, 'turn')).metrics).toEqual(item.metrics)
  await expect(f.record(items[1]!.id, 'wrong-turn')).rejects.toMatchObject({ code: 'UNKNOWN_AGENT_SESSION_HISTORY_RECORD' })
  const page = await f.usage()
  expect(page.items).toEqual([])
  expect(page.modelUsage?.responses).toEqual([{ model: 'reported-model', outputTokens: 17 }])
})

it('rejects cross-thread, cross-session, incomplete split counters and ambiguous ordinals without hiding originals', async () => {
  const rows = [counter(10, { thread_id: 'sibling' }), counter(11, { session_id: source.nativeSessionId }),
    counter(12, { thread_id: undefined }), counter(13, { session_id: undefined }),
    ...[undefined, null, -1, 10.5, '12', Number.MAX_SAFE_INTEGER + 1].map(value => counter(value))]
  const f = await fixture(boundary, rows)
  const { items } = await f.page()
  expect(items).toHaveLength(rows.length)
  for (const item of items) {
    expect(item.metrics).toBeUndefined()
    expect(item.metricsDiagnostic?.code).toBe('NATIVE_HISTORY_METRICS_SOURCE_UNCONFIRMED')
    expect(item.contentParts).not.toHaveLength(0)
  }
  expect((await f.usage()).modelUsage?.responses).toEqual([])
})

it('preserves legacy counters and handles a split thread with no declared inherited prefix', async () => {
  const single = await fixture({}, [counter(undefined, { thread_id: undefined, session_id: undefined }),
    counter(undefined, { session_id: source.nativeSessionId }), counter(undefined)])
  const { items } = await single.page()
  expect(items.map(item => item.metrics?.usage?.outputTokens)).toEqual([42, 42, undefined])
  const child = await fixture(split, [counter(undefined)])
  expect((await child.usage()).modelUsage?.responses).toHaveLength(1)
})

it('does not grant usage to inherited turn boundaries, malformed headers or the wrong native thread', async () => {
  const turn = (ordinal: number, type: string) => ({ type: 'event_msg', ordinal, payload: {
    type, turn_id: 'turn', duration_ms: 1000 } })
  const f = await fixture(boundary, [turn(8, 'task_started'), turn(9, 'task_complete'), turn(10, 'task_started'),
    counter(11), turn(12, 'task_complete')])
  const { items } = await f.page()
  expect(items.slice(0, 2).map(item => item.metrics)).toEqual([undefined, undefined])
  expect(items[1]!.turnOutcome).toEqual({ status: 'completed' })
  expect(items[2]!.metrics?.turnStart).toBe(true)
  expect((await f.usage()).modelUsage?.completed).toMatchObject({ durationMs: 1000, outputTokens: 42 })
  for (const header of [{ ...split, subagent_history_start_ordinal: '10' }, { session_id: null }]) {
    const bad = await fixture(header, [counter(12)])
    expect((await bad.page()).items[0]!.metricsDiagnostic?.code).toBe('NATIVE_HISTORY_METRICS_SOURCE_UNCONFIRMED')
  }
  const foreign = await fixture({ ...boundary, id: 'sibling' }, [counter(11)])
  await expect(foreign.usage()).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
})

const timed = (ms: number, record: object) => ({ ...record, timestamp: new Date(ms).toISOString() })
const tool = (ms: number, payload: object) => timed(ms, { type: 'response_item', payload })
const total = (ms: number, output: number) => timed(ms, counter(undefined, {
  response_id: 'response-' + ms, turn_token_usage: { output_tokens: output }
}))
const stamp = { internal_chat_message_metadata_passthrough: { turn_id: 'turn' } }
const search = { ...stamp, type: 'tool_search_call', call_id: 'lookup', execution: 'client', arguments: { query: 'private query' } }
const found = { ...stamp, type: 'tool_search_output', call_id: 'lookup', execution: 'client', status: 'completed',
  tools: [{ type: 'function', name: 'private result', parameters: { type: 'object' } }] }
const shell = { ...stamp, type: 'local_shell_call', call_id: 'shell', status: 'completed', action: { type: 'exec', command: ['private command'] } }

it('subtracts client tool search and local shell waits without publishing their envelopes as usage or input', async () => {
  const f = await fixture(split, [total(1000, 50), tool(2000, search), total(2100, 100), tool(12000, found),
    tool(13000, shell), total(13100, 150), tool(23000, { ...stamp, type: 'function_call_output', call_id: 'shell', output: 'private output' }),
    total(24000, 200)])
  const usage = await f.usage()
  expect(usage.modelUsage?.turn).toMatchObject({ waiting: false, measuredMs: 3000, measuredTokens: 150,
    samples: [{ rate: 50 }, { rate: 50 }, { rate: 50 }] })
  expect(JSON.stringify(usage)).not.toContain('private')
  const { items } = await f.page()
  for (const [index, payload] of [[1, search], [3, found], [4, shell]] as const) {
    const item = items[index]!
    expect(item).toMatchObject({ kind: 'activity', turnId: 'turn', contentParts: [{
      kind: payload === found ? 'tool-result' : 'tool-call', callId: payload.call_id, contentEligibility: 'unconfirmed'
    }] })
    expect(item.conversation?.nativeInput).toBeUndefined()
    const part = item.contentParts[0]!
    expect(JSON.parse(part.kind === 'tool-call' ? part.input : part.kind === 'tool-result' ? part.output : 'null')).toEqual(payload)
    expect((await f.record(item.id, 'turn')).contentParts).toEqual(item.contentParts)
  }
})

it('keeps server, unkeyed and malformed records readable without inferring a client tool from text', async () => {
  const payloads = [{ ...search, execution: 'server' }, { ...found, execution: 'server' }, { ...search, call_id: null },
    { ...found, call_id: ' ' }, { ...search, arguments: {} }, { ...found, status: 'running' }, { ...found, tools: '[]' },
    { ...shell, action: { type: 'other' } }, { type: 'unknown', text: JSON.stringify(search) }]
  const f = await fixture(split, [total(1000, 50), ...payloads.map((p, i) => tool(2000 + i, p)), total(14000, 200)])
  const { items } = await f.page()
  for (const [i, payload] of payloads.entries()) {
    const item = items[i + 1]!
    expect(item.contentParts).toEqual([{ kind: 'text', contentEligibility: 'unconfirmed', text: JSON.stringify(payload) }])
    expect(item.conversation).toBeUndefined()
  }
  expect((await f.usage()).modelUsage?.turn).toMatchObject({ measuredMs: 13000, measuredTokens: 150 })
})

it('does not close a wait with another call or turn, or charge ambiguous tools against verified output', async () => {
  for (const change of [{ call_id: 'unrelated' }, { internal_chat_message_metadata_passthrough: { turn_id: 'other' } }]) {
    const f = await fixture(split, [total(1000, 50), tool(2000, search), tool(12000, { ...found, ...change }), total(14000, 200)])
    expect((await f.usage()).modelUsage?.turn).toMatchObject({ waiting: true, outputTokens: 200, samples: [] })
  }
  const f = await fixture(split, [total(1000, 50), total(2000, 100), tool(3000, { ...search, turn_id: 'conflict' }),
    tool(4000, { ...found, thread_id: 'sibling' })])
  expect((await f.usage()).modelUsage?.turn).toMatchObject({ outputTokens: 100, samples: [], waiting: false })
  const inherited = await fixture(boundary, [{ ...tool(1000, shell), ordinal: 9 }])
  for (const item of [...(await f.page()).items.slice(2), ...(await inherited.page()).items]) {
    expect(item.metricsDiagnostic?.code).toBe('NATIVE_HISTORY_METRICS_SOURCE_UNCONFIRMED')
    expect(item.conversation?.nativeInvocationScope?.source).toEqual(source)
  }
})

it('looks behind a tool-heavy page for the same window without inventing a generation interval', async () => {
  const now = Date.now()
  const duplicate = { response_id: 'last', usage: { output_tokens: 999 } }
  const usage = { input_tokens: 100, cached_input_tokens: 80, output_tokens: 12 }
  const f = await fixture(split, [
    total(now - 600000, 5), total(now - 310000, 10),
    timed(now - 150000, counter(undefined, { response_id: 'earlier', usage })),
    timed(now - 120000, counter(undefined, duplicate)),
    ...Array.from({ length: 90 }, (_, index) => tool(now - 100000 + index, { ...shell, call_id: 'call-' + index })),
    timed(now - 500, counter(undefined, { response_id: 'last' }))
  ])
  expect((await f.page()).items.filter(item => item.metrics?.response)).toHaveLength(1)
  const view = (await f.usage()).modelUsage!
  expect(view.responses.map(r => r.outputTokens)).toEqual([17, 12, 17])
  expect(view.responses[1]).toMatchObject({ inputTokens: 100, cachedInputTokens: 80, model: 'reported-model' })
  expect(view.truncated).toBe(true)
  expect(view.turn?.samples ?? []).toEqual([])
  expect(JSON.stringify(view)).not.toContain('response_id')
})
