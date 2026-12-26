import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import type { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { retainedFileBytes } from '../../../test/helpers/retained-file-bytes.mjs'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { readCapturedProcessHistory } from '../src/captured-history.js'
import { AgentMuxClient } from '../src/client.js'
import { consumeConversationWindowPage, type ConversationWindowAssembly } from '../src/conversation.js'
import { capturedConversationProcessHeader } from '../src/conversation-process-detail.js'
import { normalizeNativeHook } from '../src/hook-normalizer.js'
import { capturedStorageRecords, capturedStorageRunId, capturedStorageSession, capturedStorageSessionId as id, mixedToolOutput } from './helpers/captured-history-fixture.js'
import { messageJournalIo } from './helpers/message-journal-io.js'

async function fixture(cleanup: (dispose: () => Promise<void>) => void) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-process-header-')))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
  await store.compareAndSwap(null, capturedStorageSession(root))
  const db = new DatabaseSync(store.path)
  cleanup(async () => { db.close(); await rm(root, { recursive: true, force: true }) })
  const reader = new AgentMuxFileAgentSessionStore(store.path)
  const header = (sequence: number) => db.prepare('SELECT header_json FROM captured_process_headers WHERE sequence=?')
    .get(sequence)?.header_json
  return { root, store, reader, db, header }
}

function hook(index: number, eventName: 'start' | 'finish') {
  const call = createHash('sha256').update(String(index)).digest('base64url')
  const mutation = normalizeNativeHook({
    rules: [], nativeHandle: { sessionIdKeys: ['native'] },
    lifecycle: { start: 'tool-use-start', finish: 'tool-use-end' },
    toolFields: () => ({ toolName: 'run', reportedToolCallId: call, toolInput: { command: 'show status' } }),
    toolOutcome: () => ({ failed: index % 2 === 0, output: mixedToolOutput(call, 5) })
  }, { receiptId: eventName + index, runId: capturedStorageRunId, providerId: 'codex',
    eventName, agentSessionId: id, payload: { native: 'c4830b19-4173-4299-8723-befa57e0fd89' } }, {}).timeline[0]!
  if (mutation.type === 'update') throw Error('Expected a complete tool item')
  return mutation
}

it('bounds process summary pages for correlated calls and reopens every result through the public timeline', async ({ onTestFinished, task }) => {
  const { root, db, store, reader } = await fixture(onTestFinished)
  const client = new AgentMuxClient({ store: reader })
  onTestFinished(() => client.dispose())
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  probe.target(store.path)
  const count = 32
  const calls = Array.from({ length: count }, (_, index) => ({ start: hook(index, 'start'), finish: hook(index, 'finish') }))
  const items = calls.map(({ start, finish }) => ({ ...finish.item, createdAt: start.item.createdAt }))
  const summaries = items.map(capturedConversationProcessHeader)
  const initialBytes = await retainedFileBytes(root)
  probe.reset()
  const revisions = []
  for (const { start, finish } of calls) {
    const before = await store.applyTimelineMutation(start)
    const writes = probe.stats().writeBytes
    const live = await client.sessionTimeline(id, { processDetails: 'deferred' })
    expect(live.items.at(-1)).toEqual(capturedConversationProcessHeader(start.item))
    expect(probe.stats().writeBytes, 'observing live progress does not persist a second projection').toBe(writes)
    const after = await store.applyTimelineMutation(finish)
    expect(after.position.firstSequence).toBe(before.position.sequence)
    revisions.push(after.position.revision)
  }
  const write = probe.stats(), retainedBytes = await retainedFileBytes(root)
  const row = db.prepare(`SELECT count(*) AS headers, sum(typeof(header_json)='blob') AS frames,
    sum(octet_length(header_json)) AS stored FROM captured_process_headers`).get()!
  const pages = Number(db.prepare("SELECT sum(pgsize) AS bytes FROM dbstat WHERE name='captured_process_headers'").get()!.bytes)
  const raw = summaries.reduce((total, header) => total + Buffer.byteLength(JSON.stringify(header)), 0)
  probe.reset()
  const page = await reader[readCapturedProcessHistory](id, { limit: count }, 4096)
  const read = probe.stats()
  expect(page.records.map(record => 'processHeader' in record && record.processHeader)).toEqual([...summaries].reverse())
  expect(page.records.map(record => record.revision)).toEqual(revisions.reverse())
  expect((await client.sessionTimeline(id, { processDetails: 'deferred' })).items).toEqual(summaries)
  expect((await client.sessionTimeline(id)).items).toEqual(items)
  probe.reset()
  expect((await reader.applyTimelineMutation(calls.at(-1)!.finish)).changed).toBe(false)
  const replay = probe.stats()
  expect(replay).toMatchObject({ failures: 0, writeBytes: 0, syncs: 0 })
  expect(await retainedFileBytes(root)).toBe(retainedBytes)
  Object.assign(task.meta, { summaries: { ...row, raw, pages, initialBytes, retainedBytes, write, read, replay } })
  expect(read.failures + write.failures).toBe(0)
  expect(read.readBytes).toBeGreaterThan(0)
  expect(read.writeBytes).toBe(0)
  expect(write.writeBytes).toBeGreaterThan(0)
  expect(row.headers).toBe(count)
  // Two durable commits per call plus an immediate read while still live.
  // A smaller summary alone can increase the SQLite journal traffic.
  expect.soft(write.writeBytes).toBeLessThan(count * 300 * 1024)
  expect.soft(retainedBytes - initialBytes).toBeLessThan(count * 8192)
  expect.soft(read.readBytes).toBeLessThan(200 * 1024)
  expect.soft(Number(row.stored)).toBeLessThan(raw * 0.65)
  expect.soft(pages).toBeLessThan(count * 1400)
})

it('repairs a damaged summary from its exact inline result and replays a legacy text projection without converting it', async ({ onTestFinished }) => {
  const { db, store, reader, header } = await fixture(onTestFinished)
  const finish = hook(0, 'finish')
  const { position } = await store.applyTimelineMutation(finish)
  const frame = header(position.sequence)
  if (!(frame instanceof Uint8Array)) throw Error('Expected a compact process header')
  frame[0] = frame[0]! ^ 1
  db.prepare('UPDATE captured_process_headers SET header_json=? WHERE sequence=?').run(frame, position.sequence)
  const query = { recordId: position.id, recordRevision: position.revision }
  const exact = () => reader[readCapturedProcessHistory](id, query, 4096)
  const summary = capturedConversationProcessHeader(finish.item)
  expect((await reader[readCapturedProcessHistory](id, query, 1)).records).toMatchObject([{ bodyBytes: expect.any(Number) }])
  expect((await exact()).records).toMatchObject([{ processHeader: summary, revision: position.revision }])
  expect(header(position.sequence)).toBe(JSON.stringify(summary))
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  probe.target(store.path)
  probe.reset()
  expect(await reader.applyTimelineMutation(finish)).toMatchObject({ changed: false, position })
  expect((await exact()).records).toMatchObject([{ processHeader: summary }])
  expect(probe.stats()).toMatchObject({ failures: 0, writeBytes: 0, syncs: 0 })
  expect((await reader.readCapturedHistory(id, query)).records[0]?.item).toEqual(finish.item)
})

it('reads a page of short live calls without parsing absent headers or compiling per call', async ({ onTestFinished, task }) => {
  const { store, reader, db } = await fixture(onTestFinished)
  await store.applyTimelineMutation(hook(99, 'finish'))
  const calls = Array.from({ length: 12 }, (_, i) => hook(i, 'start'))
  for (const call of calls) await store.applyTimelineMutation(call)
  const expected = calls.map(call => capturedConversationProcessHeader(call.item)).reverse()
  async function measure(limit: number) {
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare')
    const parse = vi.spyOn(JSON, 'parse')
    try {
      const page = await reader[readCapturedProcessHistory](id, { limit }, 64 * 1024)
      const preparations = prepare.mock.calls.length
      const absent = parse.mock.calls.filter(([value]) => value === 'null' || value === 'undefined').length
      expect(page.records.map(row => 'processHeader' in row && row.processHeader)).toEqual(expected.slice(0, limit))
      return { preparations, absent }
    } finally { parse.mockRestore(); prepare.mockRestore() }
  }
  for (const table of ['present', 'missing']) {
    if (table === 'missing') db.exec('DROP TABLE captured_process_headers')
    const single = await measure(1), page = await measure(calls.length)
    Object.assign(task.meta, { [table]: { single, page } })
    expect.soft(page.absent).toBe(0)
    expect.soft(page.preparations).toBe(single.preparations)
  }
})

function framedStart(index: number, bytes: number) {
  const start = hook(index, 'start')
  const item = { ...start.item, toolInput: '状态'.repeat(200) }
  item.toolInput += 'x'.repeat(bytes - Buffer.byteLength(JSON.stringify(item)))
  return { ...start, item }
}

it('reuses short live frames through reads and replays without retaining transient summaries', async ({ onTestFinished, task }) => {
  const { root, store, reader, db } = await fixture(onTestFinished)
  const client = new AgentMuxClient({ store: reader })
  onTestFinished(() => client.dispose())
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  probe.target(store.path)
  await store.applyTimelineMutation(hook(99, 'finish'))
  const calls = Array.from({ length: 24 }, (_, index) => framedStart(index, 3072))
  const initialBytes = await retainedFileBytes(root)
  probe.reset()
  for (const call of calls) await store.applyTimelineMutation(call)
  const write = probe.stats(), retainedBytes = await retainedFileBytes(root)
  const summaries = () => db.prepare('SELECT count(*) AS n FROM captured_process_headers WHERE sequence>1').get()!.n
  const during = summaries()
  expect(db.prepare('SELECT count(*) AS n FROM captured_tool_frames WHERE raw_bytes=3072').get()!.n).toBe(calls.length)
  probe.reset()
  expect((await client.sessionTimeline(id, { processDetails: 'deferred' })).items.slice(1))
    .toEqual(calls.map(call => capturedConversationProcessHeader(call.item)))
  const read = probe.stats()
  probe.reset()
  for (const call of calls) expect((await reader.applyTimelineMutation(call)).changed).toBe(false)
  const replay = probe.stats(), after = summaries()
  Object.assign(task.meta, { during, after, write, read, replay, initialBytes, retainedBytes })
  expect.soft(during).toBe(0)
  expect.soft(after).toBe(0)
  expect(write.failures + read.failures + replay.failures).toBe(0)
  expect(write.writeBytes).toBeGreaterThan(0)
  expect.soft(write.writeBytes).toBeLessThan(calls.length * 160 * 1024)
  expect.soft(retainedBytes - initialBytes).toBeLessThan(calls.length * 5 * 1024)
  expect(read.readBytes).toBeGreaterThan(0)
  expect.soft(read.readBytes).toBeLessThan(calls.length * 10 * 1024)
  expect(read.writeBytes + replay.writeBytes).toBe(0)
  expect(await retainedFileBytes(root)).toBe(retainedBytes)
  for (const index of calls.keys()) await store.applyTimelineMutation(hook(index, 'finish'))
  expect(summaries()).toBe(calls.length)
  const page = await reader[readCapturedProcessHistory](id, { limit: calls.length }, 1)
  expect(page.records.map(row => 'processHeader' in row && row.processHeader.item.status))
    .toEqual(calls.map((_, i) => i % 2 ? 'complete' : 'failed').reverse())
})

it('uses original UTF-8 bytes for the live frame cutoff and preserves the frozen continuation', async ({ onTestFinished }) => {
  const { store, reader, header, db } = await fixture(onTestFinished)
  const over = framedStart(6, 4097), exact = framedStart(7, 4096), next = framedStart(8, 3072)
  const first = await store.applyTimelineMutation(over)
  const live = await store.applyTimelineMutation(exact)
  const last = await store.applyTimelineMutation(next)
  expect(db.prepare('SELECT raw_bytes FROM captured_tool_frames ORDER BY sequence').all().map(row => row.raw_bytes))
    .toEqual([4097, 4096, 3072])
  expect(header(first.position.sequence)).toBe(JSON.stringify(capturedConversationProcessHeader(over.item)))
  const query = { afterSequence: 0, throughSequence: last.position.sequence }
  const page = await reader[readCapturedProcessHistory](id, query, 4096)
  expect(page.records.map(row => 'processHeader' in row && row.processHeader))
    .toEqual([over, exact].map(call => capturedConversationProcessHeader(call.item)))
  expect(page.more).toBe(true)
  const remaining = await reader[readCapturedProcessHistory](id, { ...query, afterSequence: live.position.sequence }, 4096)
  expect(remaining.records).toMatchObject([{ revision: last.position.revision, processHeader: capturedConversationProcessHeader(next.item) }])
  expect(remaining.more).toBe(false)
  expect(header(live.position.sequence)).toBeUndefined()
  const unlinked = { ...capturedStorageRecords(1)[1]!, toolInput: next.item.toolInput }
  const independent = await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: unlinked })
  expect(header(independent.position.sequence)).toBe(JSON.stringify(capturedConversationProcessHeader(unlinked)))
  expect(db.prepare('SELECT raw_bytes FROM captured_tool_frames WHERE sequence=?').get(independent.position.sequence)?.raw_bytes)
    .toBeLessThan(4096)
  expect((await reader.readCapturedHistory(id, { recordId: exact.item.id })).records[0]?.item).toEqual(exact.item)
  await store.applyTimelineMutation(hook(7, 'finish'))
  const retired = await reader[readCapturedProcessHistory](id, { throughSequence: live.position.sequence, recordId: exact.item.id })
  expect(retired.records).toMatchObject([{ item: null, revision: live.position.revision }])
  expect(retired.stream.gaps).toContainEqual(expect.objectContaining({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' }))
})

it.for(['checksum', 'truncated frame', 'length'])('isolates a live frame with an unconfirmed %s and retries the original cut', async (fault, { onTestFinished }) => {
  const { store, reader, db, header } = await fixture(onTestFinished)
  const client = new AgentMuxClient({ store: reader })
  onTestFinished(() => client.dispose())
  const tool = hook(1, 'finish'), user = capturedStorageRecords(1)[0]!, live = framedStart(2, 3072)
  await store.applyTimelineMutation(tool)
  const { position, stream } = await store.applyTimelineMutation(live)
  await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: user })
  const { sequence, revision, firstSequence } = position
  const original = () => reader.readCapturedHistory(id, { epoch: stream.epoch, recordId: position.id, recordRevision: revision })
  const preview = () => reader[readCapturedProcessHistory](id, { epoch: stream.epoch, throughSequence: 3 }, 4096)
  const before = await preview()
  const frame = db.prepare('SELECT item_json FROM captured_record_versions WHERE sequence=?').get(sequence)!.item_json as Uint8Array
  expect(frame).toBeInstanceOf(Uint8Array)
  expect(header(sequence)).toBeUndefined()
  const replace = db.prepare('UPDATE captured_record_versions SET item_json=? WHERE sequence=?')
  function damage() {
    if (fault === 'length') db.prepare('DELETE FROM captured_tool_frames WHERE sequence=?').run(sequence)
    else if (fault === 'truncated frame') replace.run(frame.subarray(0, 4), sequence)
    else {
      const corrupt = Buffer.from(frame)
      corrupt[0] = corrupt[0]! ^ 1
      replace.run(corrupt, sequence)
    }
  }
  function restore() {
    if (fault !== 'length') replace.run(frame, sequence)
    else db.prepare('INSERT INTO captured_tool_frames VALUES (?,?,?,?,?)').run(id, stream.epoch, sequence, 3072, live.item.createdAt)
  }
  damage()
  if (fault !== 'length') {
    await expect(original()).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' })
  } else {
    expect((await original()).records[0]?.item).toEqual(live.item)
    const stale = { ...live.item, createdAt: live.item.createdAt - 1, updatedAt: live.item.updatedAt - 1, toolInput: 'old' }
    expect(await reader.applyTimelineMutation({ type: 'upsert', agentSessionId: id, item: stale })).toMatchObject({ changed: false, position })
    expect(header(sequence)).toBeUndefined()
  }
  const partial = await preview()
  expect(partial.records).toMatchObject([{ item: user }, { item: null, recordId: position.id, sequence, firstSequence, revision },
    { processHeader: capturedConversationProcessHeader(tool.item) }])
  const gap = { code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE', message: expect.stringMatching(/frame.*sequence 2.*retry/) }
  expect(partial.stream.gaps).toEqual([gap])
  const recent = await client.sessionTimeline(id, { processDetails: 'deferred' })
  expect(recent.items).toEqual([capturedConversationProcessHeader(tool.item), user])
  expect(recent.stream?.gaps).toEqual([gap])
  expect(recent.stream?.positions.map(p => p.sequence)).toEqual([1, 3])
  restore()
  expect(await preview()).toEqual(before)
  expect(header(sequence)).toBeUndefined()
  // Missing order evidence keeps this body at the old cut after completion.
  db.prepare('DELETE FROM captured_order_witnesses WHERE sequence=?').run(sequence)
  const finished = await store.applyTimelineMutation(hook(2, 'finish'))
  expect(finished.position.firstSequence).toBe(firstSequence)
  damage()
  expect(await preview()).toEqual(partial)
  expect((await reader[readCapturedProcessHistory](id, { recordId: position.id })).records)
    .toMatchObject([{ revision: finished.position.revision, processHeader: { item: { status: 'failed' } } }])
  restore()
  expect(await preview()).toEqual(before)
})

it('keeps live calls at their exact positions across budget misses, replays and completion', async ({ onTestFinished }) => {
  const { store, reader, header } = await fixture(onTestFinished)
  // Establish a projection table and keep an unrelated finished call available.
  const neighbor = await store.applyTimelineMutation(hook(8, 'finish'))
  const live = hook(3, 'start')
  const { position, stream } = await store.applyTimelineMutation(live)
  const query = { epoch: stream.epoch, throughSequence: position.sequence, recordId: position.id, recordRevision: position.revision }
  const bytes = Buffer.byteLength(JSON.stringify(live.item))
  expect((await reader[readCapturedProcessHistory](id, query, bytes - 1)).records).toMatchObject([{ bodyBytes: bytes, sequence: position.sequence }])
  const oversized = await reader[readCapturedProcessHistory](id, { afterSequence: 0, throughSequence: position.sequence }, bytes - 1)
  expect(oversized.more).toBe(false)
  expect(oversized.records).toMatchObject([{ revision: neighbor.position.revision }, { bodyBytes: bytes, sequence: position.sequence }])
  expect((await reader[readCapturedProcessHistory](id, query, bytes)).records)
    .toMatchObject([{ processHeader: capturedConversationProcessHeader(live.item), revision: position.revision }])
  expect(await reader.applyTimelineMutation(live)).toMatchObject({ changed: false, position })
  expect(header(position.sequence)).toBeUndefined()
  expect((await reader.readCapturedHistory(id, query)).records[0]?.item).toEqual(live.item)
  const completed = await store.applyTimelineMutation(hook(3, 'finish'))
  expect(completed.position.firstSequence).toBe(position.firstSequence)
  expect((await reader[readCapturedProcessHistory](id, query)).records).toMatchObject([{ item: null, revision: position.revision }])
  expect((await reader[readCapturedProcessHistory](id, {}, 1)).records).toMatchObject([
    { revision: completed.position.revision, processHeader: { item: { status: 'complete' } } },
    { revision: neighbor.position.revision, processHeader: { item: { status: 'failed' } } }
  ])
})

it.for(['text', 'frame'])('continues frozen changes at the first live call that needs a fresh page without losing input coverage (%s)', async (storage, { onTestFinished }) => {
  const { root, store, reader } = await fixture(onTestFinished)
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'frozen-inputs'))
  onTestFinished(() => { vi.unstubAllEnvs() })
  const client = new AgentMuxClient({ store: reader })
  onTestFinished(() => client.dispose())
  const ref = { hostId: 'local', agentSessionId: id }
  const seed = await store.applyTimelineMutation(hook(100, 'finish'))
  const lower = (await client.conversationCheckpoint(ref)).checkpoint
  // Two originals exceed the 4 KiB minimum. Eight exceed the 20 KiB public
  // wire budget, which also has to carry the checkpoint and continuation.
  const calls = Array.from({ length: 8 }, (_, index) => {
    if (storage === 'frame') return framedStart(index, 3072)
    const start = hook(index, 'start'), at = 1_000_000_000_000_000 + index
    return { ...start, item: { ...start.item, id: 'live-' + index, createdAt: at, updatedAt: at, toolInput: mixedToolOutput('run', 30) } }
  })
  for (const call of calls) await store.applyTimelineMutation(call)
  const journal = Reflect.get(client, 'messageQueue') as DurableAgentMuxMessageQueue
  const expectedRun = { runId: capturedStorageRunId }
  const key = { kind: 'prompt' as const, agentSessionId: id, expectedRun, submissionId: 'after-live' }
  await journal.savePromptInput({ key, admissionIntent: { kind: 'manual-actor', expectedRun }, execution: 'immediate',
    environment: { providerId: 'codex', executorId: 'codex' },
    source: { kind: 'prompt', authorHuman: true, prompt: 'Input after both calls' } })
  const through = (await client.conversationCheckpoint(ref)).checkpoint
  const cut = (value: typeof lower) => value.frontier.cuts.find(entry => entry.kind === 'captured')!
  expect(cut(through).inputJournal?.sequence).toBeGreaterThan(cut(lower).inputJournal?.sequence ?? 0)
  await store.applyTimelineMutation(hook(99, 'start'))
  const query = { afterSequence: seed.position.sequence, throughSequence: seed.position.sequence + 2 }
  const first = await reader[readCapturedProcessHistory](id, query, 4096)
  expect(first.more).toBe(true)
  expect(first.records.length).toBeGreaterThan(0)
  const rest = await reader[readCapturedProcessHistory](id, { ...query, afterSequence: first.records.at(-1)!.sequence }, 4096)
  expect(rest.more).toBe(false)
  expect([...first.records, ...rest.records].map(row => 'processHeader' in row && row.processHeader))
    .toEqual(calls.slice(0, 2).map(call => capturedConversationProcessHeader(call.item)))
  let pending: ConversationWindowAssembly | undefined, cursor: string | undefined, checkpoint = lower
  const seen: string[] = []
  for (let page = 0; page < 80; page++) {
    const value = await client.readConversationChanges({ ...ref, checkpoint, through,
      processDetails: 'deferred', maxBytes: 20 * 1024, ...(cursor ? { cursor } : {}) })
    const coverage = value.coverage.find(entry => entry.source.kind === 'captured')
    expect(coverage?.gaps).toEqual([])
    const result = consumeConversationWindowPage(value, pending)
    if (result.kind === 'pending') {
      pending = result.pending
      expect(value.nextCursor).toBeTypeOf('string')
      cursor = value.nextCursor!
      continue
    }
    const records = result.snapshot.units.flatMap(unit => unit.records)
    seen.push(...records.map(row => row.reference!.source.recordId))
    expect.soft(value.more).toBe(seen.length < calls.length + 1)
    if (!value.more) {
      expect(cut(value.checkpoint)).toEqual(cut(through))
      expect(records.map(record => record.original)).toContainEqual(expect.objectContaining({
        kind: 'captured', item: expect.objectContaining({ inputRef: key, content: 'Input after both calls',
          inputOrigin: cut(through).inputJournal }) }))
      break
    }
    expect.soft(cut(value.checkpoint).inputJournal).toEqual(cut(lower).inputJournal)
    checkpoint = value.checkpoint
    pending = undefined
    cursor = undefined
  }
  expect(seen.sort()).toEqual([...calls.map(call => call.item.id), 'prompt:after-live'].sort())
})

it('keeps small and dense summaries, framed bodies and over-budget originals readable by text-only readers', async ({ onTestFinished }) => {
  const { db, store, reader, header } = await fixture(onTestFinished)
  const small = capturedStorageRecords(1)[1]!
  const title = [0, 1, 2].map(index => createHash('sha512').update(String(index)).digest('base64url')).join('')
  const dense = { ...small, id: 'dense tool summary', title }
  expect(Buffer.byteLength(JSON.stringify(capturedConversationProcessHeader(dense)))).toBeGreaterThan(512)
  const framed = { ...hook(1, 'finish').item, toolOutput: 'large'.repeat(450) }
  // Existing compatibility rules keep 16-digit times as JSON. Its JS string
  // length fits, but a text-only reader would exceed its original UTF-8 budget.
  const time = 1_000_000_000_000_000
  const large = { ...hook(2, 'finish').item, createdAt: time, updatedAt: time, toolOutput: '中'.repeat(1300) }
  expect(JSON.stringify(large).length).toBeLessThan(4096)
  expect(Buffer.byteLength(JSON.stringify(large))).toBeGreaterThan(4096)
  const items = [small, dense, framed, large]
  for (const item of items) {
    const { position } = await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
    expect(header(position.sequence)).toBe(JSON.stringify(capturedConversationProcessHeader(item)))
  }
  expect(db.prepare("SELECT typeof(item_json) AS storage FROM captured_record_versions ORDER BY sequence").all()
    .map(row => row.storage)).toEqual(['text', 'text', 'blob', 'text'])
  const page = await reader[readCapturedProcessHistory](id, {}, 1)
  expect(page.records.map(record => 'processHeader' in record && record.processHeader)).toEqual(items.reverse().map(capturedConversationProcessHeader))
})

it('honors retirement before decoding a stale compressed header and cleans it on the next tool commit', async ({ onTestFinished }) => {
  const { db, store, reader, header } = await fixture(onTestFinished)
  const finish = hook(2, 'finish')
  const { position } = await store.applyTimelineMutation(finish)
  expect(header(position.sequence)).toBeInstanceOf(Uint8Array)
  db.exec("CREATE TRIGGER hold_summary BEFORE DELETE ON captured_process_headers BEGIN SELECT RAISE(IGNORE); END")
  const current = await store.applyTimelineMutation({ ...finish, item: { ...finish.item, toolOutput: 'Completed diagnostic' } })
  db.exec('DROP TRIGGER hold_summary')
  expect(header(position.sequence)).toBeInstanceOf(Uint8Array)
  const retired = await reader[readCapturedProcessHistory](id, { throughSequence: position.sequence })
  expect(retired.records).toMatchObject([{ item: null, revision: position.revision }])
  expect(retired.stream.gaps).toContainEqual(expect.objectContaining({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' }))
  expect(header(position.sequence)).toBeInstanceOf(Uint8Array)
  // A legacy stream can need this cleanup even without a new order root
  // or a separate summary for the incoming live tool.
  db.exec('DROP TABLE captured_order_witnesses; DROP TABLE captured_order_tree_nodes; DROP TABLE captured_order_roots; DROP TABLE captured_order_cuts')
  await reader.applyTimelineMutation(hook(3, 'start'))
  expect(header(position.sequence)).toBeUndefined()
  expect((await reader[readCapturedProcessHistory](id, { recordId: position.id }, 1)).records)
    .toMatchObject([{ revision: current.position.revision, processHeader: { item: { status: 'failed' } } }])
})

it.for(['missing', 'replaced', 'reversed'])('keeps healthy records when the frozen input boundary is %s', async (mode, { onTestFinished }) => {
  const { root, store, reader } = await fixture(onTestFinished)
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'unconfirmed-inputs'))
  onTestFinished(() => { vi.unstubAllEnvs() })
  const client = new AgentMuxClient({ store: reader })
  onTestFinished(() => client.dispose())
  const ref = { hostId: 'local', agentSessionId: id }
  const journal = Reflect.get(client, 'messageQueue') as DurableAgentMuxMessageQueue
  await store.applyTimelineMutation(hook(100, 'finish'))
  const expectedRun = { runId: capturedStorageRunId }
  await journal.savePromptInput({
    key: { kind: 'prompt', agentSessionId: id, expectedRun, submissionId: 'earlier' },
    admissionIntent: { kind: 'manual-actor', expectedRun }, execution: 'immediate',
    environment: { providerId: 'codex', executorId: 'codex' },
    source: { kind: 'prompt', authorHuman: true, prompt: 'Saved before the lower cut' }
  })
  const birth = await journal.readConversationInputCut(id)
  const unavailable = Error('Input projection unavailable at the lower cut')
  const sync = vi.spyOn(journal, 'readConversationInputPage').mockRejectedValue(unavailable)
  const independent = vi.spyOn(journal, 'readConversationInputCut')
  const observed = mode === 'missing' ? undefined : mode === 'replaced'
    ? { ...birth, incarnation: 'previous' } : { ...birth, sequence: birth.sequence + 1 }
  if (observed) independent.mockResolvedValue(observed)
  else independent.mockRejectedValue(unavailable)
  const lower = (await client.conversationCheckpoint(ref)).checkpoint
  independent.mockRestore()
  sync.mockRestore()
  const cut = (value: typeof lower) => value.frontier.cuts.find(entry => entry.kind === 'captured')!
  expect(cut(lower).inputJournal).toEqual(observed)
  const healthy = hook(101, 'finish')
  await store.applyTimelineMutation(healthy)
  const through = (await client.conversationCheckpoint(ref)).checkpoint
  expect(cut(through).inputJournal).toEqual(birth)
  expect(cut(through).sequence).toBe(cut(lower).sequence + 2)
  const page = await client.readConversationChanges({ ...ref, checkpoint: lower, through, processDetails: 'deferred' })
  const result = consumeConversationWindowPage(page)
  if (result.kind !== 'complete') throw Error('Expected a complete small frame')
  expect(result.snapshot.units.flatMap(unit => unit.records.map(row => row.reference!.source.recordId))).toEqual([healthy.item.id])
  expect(page.coverage.find(entry => entry.source.kind === 'captured')?.gaps)
    .toContainEqual(expect.objectContaining({ code: 'AGENT_CONVERSATION_INPUT_SOURCE_UNCONFIRMED' }))
  expect(cut(page.checkpoint).inputJournal).toEqual(observed)
})
