import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { consumeConversationWindowPage, projectConversationRecords } from '../src/conversation.js'
import { readCodexSavedSessionHistoryPage, readCodexSavedSessionHistoryRecord } from '../src/providers/codex-history-reader.js'
import { fixtureEpoch } from './helpers/fixture-values.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'


const SOURCE = { providerId: 'codex', nativeSessionId: 'original-native' }
const AT = fixtureEpoch(4, 3, 2)
const iso = (at: number) => new Date(at).toISOString()
const message = (id: string, extra: Record<string, unknown> = {}, timestamp: unknown = iso(AT)) => ({
  timestamp, type: 'response_item', payload: { id, type: 'message', role: 'assistant', phase: 'commentary',
    content: [{ type: 'output_text', text: 'Original public progress reply.' }], ...extra }
})
const jsonl = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n'
const fixtures: Awaited<ReturnType<typeof createFixture>>[] = []
const closes: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close()
  for (const f of fixtures.splice(0)) {
    expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0])
    if (f.unifiedCapturedRead) {
      // Opening the unified reader initializes its captured stream in the same
      // SQLite owner. Protect the original Session and native bytes, not page layout.
      expect(await f.store.readMetadata(f.session.agentSessionId)).toEqual(f.session)
      expect(await readFile(f.transcriptPath)).toEqual(f.nativeBefore)
    } else expect(await readFile(f.storePath)).toEqual(f.before)
    await f.client.dispose()
    await Promise.allSettled(f.pending)
    await rm(f.root, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

async function fixture(rows: unknown[], mode?: 'paginated') {
  const value = await createFixture(rows, mode)
  fixtures.push(value)
  return value
}

async function createFixture(rows: unknown[], mode?: 'paginated') {
  const root = await mkdtemp(join(tmpdir(), 'saved-metadata-'))
  const transcriptPath = join(root, 'original.jsonl'), storePath = join(root, 'sessions.json')
  await writeFile(transcriptPath, jsonl([{ type: 'session_meta', payload: { id: SOURCE.nativeSessionId, cwd: root, history_mode: mode } }, ...rows]))
  const store = new AgentMuxFileAgentSessionStore(storePath)
  const session: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: 'original-agent', providerId: 'codex', executorId: 'codex',
    hostId: 'local', workspacePath: root, run: { runId: 'retained-run' }, retiredRuns: [], createdAt: _historyFixtureEpoch(0, 0, 1), updatedAt: _historyFixtureEpoch(0, 0, 1),
    hookBindingId: 'private-binding', hookToken: 'private-token',
    nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: SOURCE.nativeSessionId, transcriptPath } }
  await store.compareAndSwap(null, session)
  const before = await readFile(storePath), pending: Promise<unknown>[] = [], load = store.load.bind(store)
  vi.spyOn(store, 'load').mockImplementation(() => { const read = load(); pending.push(read); return read })
  const client = new AgentMuxClient({ store }), kernel = Reflect.get(client, 'kernel')
  const controls = ['connect', 'start', 'input', 'resize', 'stop', 'attach', 'status'].map(name =>
    vi.spyOn(kernel, name).mockImplementation(() => { throw Error('Reading cannot operate a Run') }))
  const value = { root, transcriptPath, storePath, store, session, client, before, controls, pending,
    nativeBefore: await readFile(transcriptPath), unifiedCapturedRead: false }
  return value
}

async function nativeWindowRoles(f: Awaited<ReturnType<typeof createFixture>>) {
  f.unifiedCapturedRead = true
  f.nativeBefore = await readFile(f.transcriptPath)
  const target = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const frame = await settledConversationOpening(input => f.client.readAgentConversation(input), target)
  try {
    const result = consumeConversationWindowPage(frame)
    if (result.kind !== 'complete') throw Error('Expected a complete original window')
    return new Map(result.snapshot.units.flatMap(unit => unit.records.flatMap(({ reference }) =>
      reference?.source.kind === 'native' ? [[reference.source.recordId, unit.event.role] as const] : [])))
  } finally {
    if (frame.window.view) await f.client.releaseConversationView({ ...target, view: frame.window.view })
  }
}

function compactionPayload(records = 130) {
  return { message: '', replacement_history: Array.from({ length: records }, (_, index) => ({
    type: 'message', role: 'user', content: [{ type: 'input_text', text: index + '中'.repeat(12_000) }]
  })) }
}

it('reads saved Codex dialogue across a model compaction larger than the materialized page', async () => {
  const payload = compactionPayload()
  // Object field order is immaterial. This also makes type known only after its large payload.
  const compacted = { timestamp: iso(AT), payload, type: 'compacted' }
  const f = await fixture([message('before'), compacted, message('after')])
  const original = await readFile(f.transcriptPath)
  const compactedStart = original.indexOf(Buffer.from(JSON.stringify(compacted)))
  expect(compactedStart).toBeGreaterThan(0)
  expect(Buffer.byteLength(JSON.stringify(payload))).toBeGreaterThan(4 * 1024 * 1024)
  const first = await f.client.sessionHistoryPage(f.session.agentSessionId, { limit: 2 })
  const id = 'codex-record:' + compactedStart
  const summary = { id, kind: 'activity', contentParts: [{ kind: 'text', text: '', contentEligibility: 'private' }] }
  expect(first.items).toMatchObject([summary, { id: 'after' }])
  const earlier = await f.client.sessionHistoryPage(f.session.agentSessionId, { limit: 1, cursor: first.nextCursor! })
  expect(earlier.items).toMatchObject([{ id: 'before' }])
  const target = { source: SOURCE, transcriptPath: f.transcriptPath, workspacePath: f.root,
    command: 'unused', args: [], env: {}, signal: new AbortController().signal }
  const exact = await readCodexSavedSessionHistoryRecord({ ...target, recordId: id })
  expect(exact).toMatchObject(summary)
  expect((await readFile(f.transcriptPath)).equals(original)).toBe(true)
})

it('continues original Codex changes across model compaction without narrowing other records', async () => {
  const f = await fixture([message('before')])
  const checkpoint = await f.client.sessionHistoryCheckpoint(f.session.agentSessionId)
  const retained = { replacement_history: ['Ordinary unknown payload remains available'], message: 'Known only to its own record' }
  const compacted = { type: 'compacted', timestamp: iso(AT), payload: { ...compactionPayload(520), message: 'Original private summary.' } }
  await appendFile(f.transcriptPath, jsonl([
    compacted, { type: 'unknown-native', payload: retained }, message('after')
  ]))
  const page = await f.client.readSessionHistoryChanges(f.session.agentSessionId, { checkpoint })
  expect(page.items).toMatchObject([
    { title: 'compacted', contentParts: [{ kind: 'text', text: compacted.payload.message, contentEligibility: 'private' }] },
    { title: 'unknown-native', contentParts: [{ kind: 'text', text: JSON.stringify(retained), contentEligibility: 'unconfirmed' }] },
    { id: 'after' }
  ])
  expect(page.digests?.[page.items[0]!.id]).toBe(createHash('sha256').update(JSON.stringify(compacted)).digest('hex'))
})

it('keeps malformed JSON in a projected compacted array an explicit source error', async () => {
  const f = await fixture([message('before')])
  await appendFile(f.transcriptPath, '{"type":"compacted","payload":{"message":"","replacement_history":[{"type":}]}}\n')
  await expect(f.client.sessionHistoryPage(f.session.agentSessionId, { limit: 1 }))
    .rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_INVALID_TRANSCRIPT' })
})

it('pages valid saved Codex messages whose aggregate exceeds one materialized page', async () => {
  const ids = Array.from({ length: 7 }, (_, index) => 'bounded-reply-' + index)
  const body = '正文。'.repeat(85_000)
  expect(Buffer.byteLength(body) * ids.length).toBeGreaterThan(4 * 1024 * 1024)
  const f = await fixture(ids.map(id => message(id, { content: [{ type: 'output_text', text: body + id }] })))
  const first = await f.client.sessionHistoryPage(f.session.agentSessionId, { limit: 100 })
  expect(first.nextCursor).not.toBeNull()
  const older = await f.client.sessionHistoryPage(f.session.agentSessionId, { limit: 100, cursor: first.nextCursor! })
  expect(older.nextCursor).toBeNull()
  const originals = [...older.items, ...first.items]
  expect(originals.map(item => item.id)).toEqual(ids)
  for (const item of originals) expect(item.contentParts).toEqual([{ kind: 'text', text: body + item.id, contentEligibility: 'public' }])
})

it('uses the actual reverse page envelope for originals close to its byte limit', async () => {
  const body = '中'.repeat(691_000)
  const f = await fixture(['near-limit-first', 'near-limit-second'].map(id =>
    message(id, { content: [{ type: 'output_text', text: body + id }] })))
  const page = await f.client.sessionHistoryPage(f.session.agentSessionId, { limit: 100 })
  expect(page.items.map(item => item.id)).toEqual(['near-limit-first', 'near-limit-second'])
  const bytes = Buffer.byteLength(JSON.stringify(page))
  expect(bytes).toBeGreaterThan(4 * 1024 * 1024 - 64 * 1024)
  expect(bytes).toBeLessThan(4 * 1024 * 1024)
})

it('replays an accepted reverse page without a partially appended record', async () => {
  const f = await fixture([message('complete')])
  const later = JSON.stringify(message('later'))
  await appendFile(f.transcriptPath, later.slice(0, -1))
  const context = { source: SOURCE, transcriptPath: f.transcriptPath, workspacePath: f.root,
    command: 'unused', args: [], env: {}, signal: new AbortController().signal, limit: 1 }
  const page = await readCodexSavedSessionHistoryPage(context)
  expect(page.items.map(item => item.id)).toEqual(['complete'])
  await appendFile(f.transcriptPath, later.slice(-1) + '\n')
  if (!page.replayCursor) throw Error('Missing the original page replay cursor')
  const replay = await readCodexSavedSessionHistoryPage({ ...context, cursor: page.replayCursor })
  expect(replay.items).toEqual(page.items)
  const fresh = await readCodexSavedSessionHistoryPage(context)
  expect(fresh.items.map(item => item.id)).toEqual(['later'])
})

it('a single visible Codex text larger than one page stays addressable at its original record', async () => {
  const body = '正文。'.repeat(480_000)
  const f = await fixture([message('large-visible-reply', { content: [{ type: 'output_text', text: body }] })])
  const page = await f.client.sessionHistoryPage(f.session.agentSessionId, { limit: 1 })
  const original = page.items[0]!
  expect(original.id).toBe('large-visible-reply')
  const part = original.contentParts[0]!
  expect(part).toMatchObject({ kind: 'resource', resourceType: 'text', contentEligibility: 'public',
    content: { encoding: 'json-utf8', kind: 'text', byteLength: expect.any(Number) } })
  if (part.kind !== 'resource') throw Error('Expected the original text resource')
  expect(part.content?.byteLength).toBeGreaterThan(4 * 1024 * 1024)
  const expected = Buffer.from(JSON.stringify({ kind: 'text', text: body, contentEligibility: 'public' }))
  const maxBytes = 1024
  for (const offsetBytes of [0, expected.length - maxBytes]) {
    const reply = await f.client.sessionHistoryResource(f.session.agentSessionId, { source: page.source,
      recordId: original.id, partIndex: 0, expectedReference: part.reference, maxBytes, offsetBytes })
    expect(reply.result).toMatchObject({ status: 'fragment', offsetBytes, totalBytes: expected.length,
      sha256: createHash('sha256').update(expected).digest('hex'),
      dataBase64: expected.subarray(offsetBytes, offsetBytes + maxBytes).toString('base64') })
  }
})

it('retains saved message times and structured turns through public pages, projection and exact original reads', async () => {
  const f = await fixture([
    message('older', { turn_id: 'direct-turn' }, iso(AT - 1)),
    message('reply', { internal_chat_message_metadata_passthrough: { turn_id: 'original-turn' } })
  ])
  const originalBytes = await readFile(f.transcriptPath)
  const page = await f.client.sessionHistoryPage(f.session.agentSessionId, { limit: 1 })
  expect(page.items).toEqual([expect.objectContaining({ id: 'reply', kind: 'assistant-message', startedAt: AT,
    turnId: 'original-turn', messagePhase: 'progress', contentParts: [{ kind: 'text', text: 'Original public progress reply.', contentEligibility: 'public' }] })])
  expect(page.items[0]).not.toHaveProperty('completedAt')
  expect(projectConversationRecords({ agentSessionId: f.session.agentSessionId, historyPage: page })[0]).toMatchObject({ recordedAt: AT })
  expect(page.nextCursor).not.toBeNull()
  await appendFile(f.transcriptPath, jsonl([message('later', { turn_id: 'later-turn' }, iso(AT + 1))]))
  const older = await f.client.sessionHistoryPage(f.session.agentSessionId, { limit: 1, cursor: page.nextCursor! })
  expect(older.items).toEqual([expect.objectContaining({ id: 'older', startedAt: AT - 1, turnId: 'direct-turn' })])
  const context = { source: SOURCE, transcriptPath: f.transcriptPath, workspacePath: f.root,
    command: 'unused', args: [], env: {}, signal: new AbortController().signal }
  const exact = await readCodexSavedSessionHistoryRecord({ ...context, recordId: 'reply', turnId: 'original-turn' })
  expect(exact).toMatchObject({ id: 'reply', turnId: 'original-turn', startedAt: AT })
  await expect(readCodexSavedSessionHistoryRecord({ ...context, recordId: 'reply', turnId: 'another-turn' }))
    .rejects.toMatchObject({ code: 'UNKNOWN_AGENT_SESSION_HISTORY_RECORD' })
  expect((await readFile(f.transcriptPath)).subarray(0, originalBytes.length)).toEqual(originalBytes)
})

it('the original changes converter exposes recorded time and turn after a durable cut', async () => {
  const f = await fixture([message('previous', { turn_id: 'previous-turn' })])
  const checkpoint = await f.client.sessionHistoryCheckpoint(f.session.agentSessionId)
  await appendFile(f.transcriptPath, jsonl([message('appended', { internal_chat_message_metadata_passthrough: { turn_id: 'appended-turn' } }, iso(AT + 2))]))
  const page = await f.client.readSessionHistoryChanges(f.session.agentSessionId, { checkpoint })
  expect(page.items).toEqual([expect.objectContaining({ id: 'appended', startedAt: AT + 2, turnId: 'appended-turn' })])
  expect(page.more).toBe(false)
})

it('keeps standalone browser completion commentary and its event in process details across original reads', async () => {
  const title = 'Checked the "Overview" tab'
  const text = `::browser-complete{title=${JSON.stringify(title)}}`
  const content = [{ type: 'output_text', text, annotations: [] }]
  const payload = { type: 'agent_message', phase: 'commentary', message: text }
  const event = { type: 'event_msg', timestamp: iso(AT), payload }
  const completion = { ...message('completion', { status: 'completed', content,
    internal_chat_message_metadata_passthrough: { turn_id: 'browser-turn', content_item_kinds: ['unknown'] } }),
    metadata: { client_authored: false } }
  const f = await fixture([message('progress')])
  const agentSessionId = f.session.agentSessionId
  const checkpoint = await f.client.sessionHistoryCheckpoint(agentSessionId)
  await appendFile(f.transcriptPath, jsonl([event, completion, message('answer')]))
  const changes = await f.client.readSessionHistoryChanges(agentSessionId, { checkpoint })
  const page = await f.client.sessionHistoryPage(agentSessionId)
  expect(changes.items).toEqual(page.items.slice(1))
  expect(changes.items).toHaveLength(3)
  expect(changes.items.slice(0, 2).map(item => item.title)).toEqual(['Browser activity event', title])
  for (const item of changes.items.slice(0, 2)) {
    expect(item).toMatchObject({ kind: 'activity', recordPurpose: 'system-event', contentParts: [{ kind: 'text', text }] })
    expect(item.messagePhase).toBeUndefined()
    expect(await readCodexSavedSessionHistoryRecord({ source: SOURCE, transcriptPath: f.transcriptPath, workspacePath: f.root,
      command: 'unused', args: [], env: {}, signal: new AbortController().signal, recordId: item.id })).toEqual(item)
  }
  expect(changes.items[1]).toMatchObject({ id: 'completion', turnId: 'browser-turn' })
  const roles = await nativeWindowRoles(f)
  expect(page.items.map(item => roles.get(item.id))).toEqual(['message', 'process', 'process', 'message'])
})

it('preserves quoted, mixed, malformed and unrelated messages that resemble a completion directive', async () => {
  const text = '::browser-complete{title="Read the page"}'
  const output = (text: string) => ({ type: 'output_text', text })
  const content = [output(text)]
  const f = await fixture([
    message('quote', { role: 'user', content: [{ type: 'input_text', text }] }),
    message('final', { phase: 'final_answer', content }),
    message('mixed', { content: [...content, output('Keep this progress')] }),
    message('example', { content: [output('Example: ' + text)] }),
    message('more', { content: [output(text + '\nAnd another step')] }),
    message('broken', { content: [output('::browser-complete{title="unterminated}')] }),
    message('other', { content: [output('::example{title="Read the page"}')] }),
    message('foreign', { thread_id: 'another', content }),
    message('annotated', { content: [{ ...output(text), annotations: [{ type: 'citation' }] }] }),
    message('not-completed', { status: 'in_progress', content }),
    { ...message('authored', { content }), metadata: { client_authored: true } }
  ])
  const page = await f.client.sessionHistoryPage(f.session.agentSessionId)
  expect(page.items.map(item => [item.id, item.kind])).toEqual([
    ['quote', 'user-message'], ...['final', 'mixed', 'example', 'more', 'broken', 'other', 'foreign', 'annotated', 'not-completed', 'authored']
      .map(id => [id, 'assistant-message'])
  ])
  expect(page.items.every(item => item.recordPurpose === undefined)).toBe(true)
  expect(page.items[2]?.contentParts).toHaveLength(2)
})

it('keeps only native command session snapshots in process history, preserving user quotations and notices', async () => {
  const running = '<command_sessions>running 89175 98124</command_sessions>'
  const none = '<command_sessions>none</command_sessions>'
  const input = (text: string) => ({ type: 'input_text', text })
  const origin = { provenance: { type: 'harness', hook: false } }
  const kind = 'exec.command_sessions'
  const status = (id: string, text: string, fields: object = {}, metadata: object = {}) => ({
    timestamp: iso(AT), type: 'response_item', metadata: { client_authored: false },
    payload: { id, type: 'message', role: 'developer', content: [input(text)],
      internal_chat_message_metadata_passthrough: { turn_id: 'command-turn', content_item_kinds: [kind],
        content_item_metadata: [origin], ...metadata }, ...fields }
  })
  const f = await fixture([message('answer')])
  const sessionId = f.session.agentSessionId
  const checkpoint = await f.client.sessionHistoryCheckpoint(sessionId)
  await appendFile(f.transcriptPath, jsonl([
    status('running', running), status('none', none),
    status('quote', running, { role: 'user' }),
    status('alert', none, {}, { content_item_kinds: ['other.notice'] }),
    status('mixed', running, { content: [input(running), input('Original warning')] },
      { content_item_kinds: [kind, 'other.notice'], content_item_metadata: [origin, origin] }),
    status('misaligned', running, { content: [input(running), input('Keep this notice')] }),
    status('unknown', none, {}, { content_item_metadata: [] }),
    status('hook', none, {}, { content_item_metadata: [{ provenance: { type: 'harness', hook: true } }] }),
    { ...status('authored', running), metadata: { client_authored: true } },
    status('foreign', none, { thread_id: 'another-thread' })
  ]))
  const changes = await f.client.readSessionHistoryChanges(sessionId, { checkpoint })
  const page = await f.client.sessionHistoryPage(sessionId)
  expect(changes.items).toEqual(page.items.slice(1))
  const statuses = [running, none].map((text, index) => ({
    id: index ? 'none' : 'running', kind: 'activity', recordPurpose: 'system-event', turnId: 'command-turn',
    startedAt: AT, contentParts: [{ kind: 'text', text, contentEligibility: 'private' }]
  }))
  expect(changes.items.slice(0, 2)).toMatchObject(statuses)
  expect(await readCodexSavedSessionHistoryRecord({ source: SOURCE, transcriptPath: f.transcriptPath, workspacePath: f.root,
    command: 'unused', args: [], env: {}, signal: new AbortController().signal, recordId: 'none', turnId: 'command-turn' }))
    .toEqual(changes.items[1])
  expect(projectConversationRecords({ agentSessionId: sessionId, historyPage: page }).map(row => [row.rawId, row.role])).toEqual([
    ['answer', 'message'], ['running', 'process'], ['none', 'process'], ['quote', 'message'],
    ...['alert', 'mixed', 'misaligned', 'unknown', 'hook', 'authored', 'foreign'].map(id => [id, 'notice'])
  ])
})

it('keeps model context addressable while only original completed items speak in a paginated Codex turn', async () => {
  const f = await fixture([message('previous')], 'paginated')
  const sessionId = f.session.agentSessionId
  const checkpoint = await f.client.sessionHistoryCheckpoint(sessionId)
  const completed = (id: string, turnId: string) => ({ type: 'event_msg', payload: {
    type: 'item_completed', thread_id: SOURCE.nativeSessionId, turn_id: turnId,
    item: { type: 'AgentMessage', id, phase: 'final_answer', content: [{ type: 'Text', text: 'Two real replies can say the same thing.' }] }
  } })
  const retained = (id: string, turnId: string, recordedId = id) => ({
    ...message(id, { phase: 'final_answer', internal_chat_message_metadata_passthrough: { turn_id: turnId },
      content: [{ type: 'output_text', text: 'Shortened original context.' }] }),
    metadata: { retained_source: { id: { role: 'assistant', turn_id: turnId, message_id: recordedId }, revision: 'original-version', complete: false } }
  })
  await appendFile(f.transcriptPath, jsonl([
    completed('first-completion', 'turn-with-context'),
    completed('second-completion', 'turn-with-context'),
    retained('separate-context', 'turn-with-context'),
    retained('only-record', 'next-turn'),
    completed('third-completion', 'turn-with-conflict'),
    retained('conflicting-record', 'turn-with-conflict', 'wrong-original-id'),
    completed('shared-id', 'same-id-turn'),
    retained('shared-id', 'same-id-turn')
  ]))
  const context = { id: 'separate-context', title: 'Model context', kind: 'activity', turnId: 'turn-with-context',
    contentParts: [{ kind: 'text', text: 'Shortened original context.', contentEligibility: 'private' }] }
  const changes = await f.client.readSessionHistoryChanges(sessionId, { checkpoint })
  expect(changes.items.find(row => row.id === context.id)).toMatchObject(context)
  expect(changes.items.filter(row => row.kind === 'assistant-message').map(row => row.id)).toEqual([
    'first-completion', 'second-completion', 'only-record', 'third-completion', 'conflicting-record', 'shared-id'
  ])
  const page = await f.client.sessionHistoryPage(sessionId)
  expect(page.items.find(row => row.id === context.id)).toMatchObject(context)
  expect(page.items.filter(row => row.id === 'shared-id')).toHaveLength(1)
  expect(await readCodexSavedSessionHistoryRecord({ source: SOURCE, transcriptPath: f.transcriptPath, workspacePath: f.root,
    command: 'unused', args: [], env: {}, signal: new AbortController().signal, recordId: context.id, turnId: context.turnId })).toMatchObject(context)
  const exactRoles = await nativeWindowRoles(f)
  expect(exactRoles.get(context.id)).toBe('process')
  expect(exactRoles.get('first-completion')).toBe('message')
  expect(exactRoles.get('second-completion')).toBe('message')
})

it('the public resource reader can locate a saved message using its recorded metadata turn', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0K8AAAAASUVORK5CYII='
  const reference = 'data:image/png;base64,' + png
  const f = await fixture([message('resource-reply', {
    internal_chat_message_metadata_passthrough: { turn_id: 'resource-turn' },
    content: [{ type: 'output_text', text: 'Original image reply.' }, { type: 'input_image', image_url: reference }]
  })])
  const page = await f.client.sessionHistoryPage(f.session.agentSessionId)
  expect(page.items).toHaveLength(1)
  expect(page.items[0]).toMatchObject({ turnId: 'resource-turn' })
  const request = { source: page.source, recordId: page.items[0]!.id, turnId: page.items[0]!.turnId!, partIndex: 1, expectedReference: reference }
  await expect(f.client.sessionHistoryResource(f.session.agentSessionId, request)).resolves.toMatchObject({
    agentSessionId: f.session.agentSessionId, source: SOURCE, recordId: 'resource-reply', turnId: 'resource-turn',
    result: { status: 'read', mimeType: 'image/png', dataBase64: png }
  })
})

it('public RPC and compiled history CLI return the same qualified message metadata', async () => {
  const f = await fixture([message('public-reply', { internal_chat_message_metadata_passthrough: { turn_id: 'public-turn' } })])
  f.unifiedCapturedRead = true
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const input = { hostId: 'local', agentSessionId: f.session.agentSessionId, source: 'native' as const }
  const history = await rpc.call('agent.history', input)
  const original = expect.objectContaining({ id: 'public-reply', startedAt: AT, turnId: 'public-turn' })
  expect(history.items).toEqual([{ kind: 'item', item: original }])
  const conversation = await rpc.call('agent.conversation.inspect', { hostId: input.hostId, agentSessionId: input.agentSessionId })
  expect(conversation.items).toEqual([{ kind: 'item', item: expect.objectContaining({
    event: expect.objectContaining({ role: 'message' }), records: [expect.objectContaining({ original: { kind: 'native', item: original } })]
  }) }])
  const result = await runCompiledObjectCli(['agent', 'history', '--host', 'local', '--session', f.session.agentSessionId, '--source', 'native'], objectCliEnvironment(f.root))
  expect(result.code, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).result.items).toEqual([{ kind: 'item', item: expect.objectContaining({ id: 'public-reply', startedAt: AT, turnId: 'public-turn' }) }])
})

it('keeps absent, malformed and negative recorded time unknown without hiding original content', async () => {
  const f = await fixture([undefined, 'not-a-native-time', -1, null, iso(_historyFixtureEpoch(0, 0, -1))].map((timestamp, index) => ({ ...message('unknown-' + index), timestamp })))
  const page = await f.client.sessionHistoryPage(f.session.agentSessionId)
  expect(page.items.map(item => item.id)).toEqual(['unknown-0', 'unknown-1', 'unknown-2', 'unknown-3', 'unknown-4'])
  for (const item of page.items) {
    expect(item).not.toHaveProperty('startedAt')
    expect(item.contentParts).toEqual([{ kind: 'text', text: 'Original public progress reply.', contentEligibility: 'public' }])
  }
})

it('does not infer message turns from unrelated, empty or conflicting metadata', async () => {
  const f = await fixture([
    message('same', { turn_id: 'same-turn', internal_chat_message_metadata_passthrough: { turn_id: 'same-turn' } }),
    message('conflict', { turn_id: 'top-turn', internal_chat_message_metadata_passthrough: { turn_id: 'other-turn' } }),
    message('empty', { internal_chat_message_metadata_passthrough: { turn_id: '' } }),
    message('not-text', { internal_chat_message_metadata_passthrough: { turn_id: 12 } }),
    { timestamp: iso(AT), type: 'response_item', payload: { id: 'activity', type: 'reasoning', summary: [], internal_chat_message_metadata_passthrough: { turn_id: 'unqualified-turn' } } }
  ])
  const page = await f.client.sessionHistoryPage(f.session.agentSessionId)
  expect(page.items.map(item => item.id)).toEqual(['same', 'conflict', 'empty', 'not-text', 'activity'])
  expect(page.items[0]).toMatchObject({ turnId: 'same-turn' })
  for (const item of page.items.slice(1)) expect(item).not.toHaveProperty('turnId')
})
