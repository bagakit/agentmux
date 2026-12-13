import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxClient } from '../src/client.js'
import { readCodexSavedSessionHistoryRecord } from '../src/providers/codex-history-reader.js'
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
