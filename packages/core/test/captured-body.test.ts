import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { normalizeNativeHook } from '../src/hook-normalizer.js'
import { commitCapturedMutation, readCapturedProcessHistory } from '../src/captured-history.js'
import { rebuildCapturedOrder } from '../src/captured-history-order.js'
import type { AgentTimelineCommit, AgentTimelineItem } from '../src/types.js'
import { messageJournalIo } from './helpers/message-journal-io.js'
import { retainedFileBytes } from '../../../test/helpers/retained-file-bytes.mjs'
import { capturedStorageRecords, capturedStorageRunId, capturedStorageSession, mixedToolOutput } from './helpers/captured-history-fixture.js'

async function fixture(cleanup: (dispose: () => Promise<void>) => void) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-frame-')))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
  const session = capturedStorageSession(root), id = session.agentSessionId
  await store.compareAndSwap(null, session)
  const db = new DatabaseSync(store.path)
  cleanup(async () => { db.close(); await rm(root, { recursive: true, force: true }) })
  const item = { ...capturedStorageRecords(1)[1]!, toolOutput: mixedToolOutput('tool') }
  const submit = (toolOutput: string, key = item.id) => store.applyTimelineMutation({
    type: 'upsert', agentSessionId: id, item: { ...item, id: key, toolOutput }
  })
  const first = await submit(item.toolOutput)
  const ref = { epoch: first.stream.epoch, recordId: item.id, recordRevision: first.position.revision }
  return { root, providerId: session.providerId, store, id, item, db, submit, ref, first }
}

it('stores large replies and context independently and reopens their exact bytes in rebuilt order', async ({ onTestFinished }) => {
  const { store, id, db, first, item: tool } = await fixture(onTestFinished)
  const content = '  A reply with original spaces 中🙂\n'.repeat(1536)
  const common = { agentSessionId: id, content, status: 'complete' as const, createdAt: 20, updatedAt: 20 }
  const messages: AgentTimelineItem[] = [
    { ...common, id: 'reply', kind: 'assistant_message', source: 'native-hook', title: 'Reply', eventName: 'finish' },
    { ...common, id: 'context', kind: 'system_message', source: 'agentmux', title: 'Context' },
    { ...common, id: 'independent', kind: 'assistant_message', source: 'acp', title: 'Reply' }
  ]
  const append = (item: AgentTimelineItem) => store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
  const commits: AgentTimelineCommit[] = []
  for (const message of messages) commits.push(await append(message))
  const last = commits.at(-1)!
  expect(await append(messages.at(-1)!)).toMatchObject({ changed: false, position: last.position })
  const originalBytes = messages.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item)), 0)
  const bodies = db.prepare(`SELECT count(*) AS versions, sum(octet_length(item_json)) AS bytes
    FROM captured_record_versions WHERE sequence>?`).get(first.position.sequence)!
  expect(bodies.versions).toBe(messages.length)
  expect(Number(bodies.bytes)).toBeLessThan(originalBytes / 10)
  db.exec('DROP TABLE captured_order_witnesses; DROP TABLE captured_order_tree_nodes; DROP TABLE captured_order_roots; DROP TABLE captured_order_cuts')
  rebuildCapturedOrder(db, id)
  const reader = new AgentMuxFileAgentSessionStore(store.path)
  const page = await reader.readCapturedHistory(id, { order: { through: last.stream.sequence, before: [] }, limit: messages.length })
  expect(page.records).toEqual(messages.map((item, index) => {
    const { sequence, firstSequence, revision } = commits[index]!.position
    return { item, sequence, firstSequence, revision }
  }).reverse())
  const usage = await reader.readCapturedUsage(id, {})
  expect(usage).toMatchObject({ records: messages.length + 1, logicalBytes: originalBytes + Buffer.byteLength(JSON.stringify(tool)) })
  const damaged = commits[0]!.position
  db.prepare('UPDATE captured_record_versions SET item_json=substr(item_json,1,length(item_json)-1) WHERE sequence=?').run(damaged.sequence)
  await expect(reader.readCapturedHistory(id, { recordId: damaged.id, recordRevision: damaged.revision }))
    .rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' })
  expect((await reader.readCapturedHistory(id, { recordId: last.position.id, recordRevision: last.position.revision })).records)
    .toEqual([page.records[0]])
})

it('keeps directory, input, activity, permission and notification records inline', async ({ onTestFinished }) => {
  const { store, id, db, first } = await fixture(onTestFinished)
  const [user, , activity] = capturedStorageRecords(1)
  const inputRef = { kind: 'prompt' as const, agentSessionId: id, expectedRun: { runId: capturedStorageRunId }, submissionId: 'notice' }
  const system = { id: 'notice', agentSessionId: id, kind: 'system_message' as const, source: 'agentmux' as const,
    status: 'complete' as const, title: 'Context', createdAt: 1, updatedAt: 1, content: 'system context '.repeat(512) }
  const records: AgentTimelineItem[] = [
    { ...user!, content: 'Original title\n' + system.content, inputRef: { ...inputRef, submissionId: 'user' },
      inputOrigin: { queueId: 'original', incarnation: 'journal', sequence: 1 }, inputSubmission: { status: 'waiting', observation: 'owned' } },
    { ...activity!, content: system.content },
    { ...system, a2aNotificationId: inputRef.submissionId, inputRef },
    { ...system, id: 'request', kind: 'permission' },
    { ...system, id: 'brief', content: 'small' }
  ]
  for (const item of records) await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
  const reader = new AgentMuxFileAgentSessionStore(store.path)
  expect(await reader.readSessionDirectory('local')).toMatchObject([{ promptTitle: 'Original title' }])
  expect(await reader.hasCapturedActivity(id, activity!.id)).toBe(true)
  expect((await reader.readCapturedHistory(id, { afterSequence: first.position.sequence })).records.map(row => row.item)).toEqual(records)
  expect(db.prepare("SELECT sequence FROM captured_record_versions WHERE typeof(item_json)='blob'").all())
    .toEqual([{ sequence: first.position.sequence }])
})

it('charges missing summaries to the original bytes and keeps ordering and usage readable without unpacking the frame', async ({ onTestFinished }) => {
  const { store, id, item, db, ref, first } = await fixture(onTestFinished)
  const logicalBytes = Buffer.byteLength(JSON.stringify(item))
  const frame = db.prepare('SELECT item_json FROM captured_record_versions').get()!.item_json as Uint8Array
  expect(frame.byteLength).toBeLessThan(logicalBytes - 1)
  db.exec('DELETE FROM captured_process_headers')
  const replace = db.prepare('UPDATE captured_record_versions SET item_json=? WHERE sequence=1')
  replace.run(frame.subarray(0, frame.length - 1))
  await expect(store.readCapturedHistory(id, ref)).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' })
  rebuildCapturedOrder(db, id)
  expect(await store.readCapturedUsage(id, {})).toMatchObject({ logicalBytes, records: 1 })
  const preview = (bytes: number) => store[readCapturedProcessHistory](id, ref, bytes)
  expect((await preview(logicalBytes - 1)).records).toMatchObject([{ bodyBytes: logicalBytes, revision: first.position.revision }])
  replace.run(frame)
  expect((await preview(logicalBytes)).records).toMatchObject([{ processHeader: { item: { id: item.id } } }])
  expect((await store.readCapturedHistory(id, ref)).records[0]!.item).toEqual(item)
})

it('replaces a readable version when its size index is missing without changing the stream identity', async ({ onTestFinished }) => {
  const { db, item, id, store, first, submit } = await fixture(onTestFinished)
  db.exec('DROP TABLE captured_tool_frames')
  const toolOutput = item.toolOutput + 'tail'
  const next = await submit(toolOutput)
  expect(next.stream).toMatchObject({ epoch: first.stream.epoch, sequence: first.stream.sequence + 1 })
  expect((await store.readCapturedHistory(id, { recordId: item.id })).records[0]!.item).toEqual({ ...item, toolOutput })
  expect(db.prepare('SELECT sequence FROM captured_tool_frames').all()).toEqual([{ sequence: next.position.sequence }])
})

it('rolls back retirement together with a failed frame index and rejects a valid frame from a different revision', async ({ onTestFinished }) => {
  const { store, id, item, db, submit, first, ref } = await fixture(onTestFinished)
  const frame = db.prepare('SELECT item_json FROM captured_record_versions').get()!.item_json!
  db.exec("CREATE TRIGGER fail_index BEFORE INSERT ON captured_tool_frames BEGIN SELECT RAISE(ABORT,'index failed'); END")
  const changed = item.toolOutput + 'tail'
  await expect(submit(changed)).rejects.toThrow()
  expect((await store.readCapturedHistory(id, ref)).records[0]!.item).toEqual(item)
  expect(await store.readCapturedUsage(id, {})).toMatchObject({ records: 1, logicalBytes: Buffer.byteLength(JSON.stringify(item)) })
  db.exec('DROP TRIGGER fail_index')
  const next = await submit(changed)
  expect(next.position.sequence).toBe(first.position.sequence + 1)
  expect(db.prepare('SELECT sequence FROM captured_tool_frames').all()).toEqual([{ sequence: next.position.sequence }])
  expect((await store.readCapturedHistory(id, ref)).records[0]!.item).toBeNull()
  await submit('unrelated', 'other')
  db.prepare('UPDATE captured_record_versions SET item_json=? WHERE sequence=?').run(frame, next.position.sequence)
  await expect(store.readCapturedHistory(id, { recordId: item.id })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' })
  expect((await store.readCapturedHistory(id, { recordId: 'other' })).records[0]!.item?.toolOutput).toBe('unrelated')
})

it('bounds short correlated tool results in an existing stream while preserving the exact call and revision', async ({ onTestFinished, task }) => {
  const { store, id, db, first, root, providerId, item: seed } = await fixture(onTestFinished)
  const native = 'c4830b19-4173-4299-8723-befa57e0fd89'
  function hook(index: number, eventName: 'start' | 'finish') {
    const call = createHash('sha256').update(String(index)).digest('base64url')
    const mutation = normalizeNativeHook({
      rules: [], nativeHandle: { sessionIdKeys: ['native'] },
      lifecycle: { start: 'tool-use-start', finish: 'tool-use-end' },
      toolFields: () => ({ toolName: 'run', reportedToolCallId: call, toolInput: { command: 'show status' } }),
      toolOutcome: () => ({ failed: false, output: mixedToolOutput(call, 11) })
    }, { receiptId: eventName + index, runId: capturedStorageRunId, providerId,
      eventName, agentSessionId: id, payload: { native } }, {}).timeline[0]!
    if (mutation.type === 'update') throw Error('Expected original tool item')
    return mutation
  }
  const count = 16
  const pairs = Array.from({ length: count }, (_, i) => ({ pre: hook(i, 'start'), post: hook(i, 'finish') }))
  const items = pairs.map(({ pre, post }) => ({ ...post.item, createdAt: pre.item.createdAt }))
  const inputBytes = items.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item)), 0)
  expect(inputBytes).toBeLessThan(count * 2048)
  const pages = () => Number(db.prepare(`SELECT sum(pgsize) AS bytes FROM dbstat
    WHERE name IN ('captured_record_versions','captured_tool_frames')`).get()!.bytes)
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  const startBytes = pages(), initialBytes = await retainedFileBytes(root)
  probe.target(store.path)
  probe.reset()
  const revisions: string[] = []
  const start = performance.now()
  for (const { pre, post } of pairs) {
    const before = await store.applyTimelineMutation(pre)
    const after = await store.applyTimelineMutation(post)
    expect(before.changed && after.changed).toBe(true)
    revisions.push(after.position.revision)
    expect(after.position).toMatchObject({ id: before.position.id, firstSequence: before.position.firstSequence })
  }
  const writeMs = performance.now() - start, written = probe.stats()
  const usedPageBytes = pages() - startBytes, retainedBytes = await retainedFileBytes(root)
  const storedBytes = Number(db.prepare(`SELECT sum(octet_length(item_json)) AS bytes FROM captured_record_versions
    WHERE sequence>? AND octet_length(item_json)>4`).get(first.position.sequence)!.bytes)
  probe.reset()
  const reader = new AgentMuxFileAgentSessionStore(store.path)
  const reading = performance.now()
  const page = await reader.readCapturedHistory(id, { limit: count })
  const readMs = performance.now() - reading, read = probe.stats()
  expect(page.records.map(record => record.item)).toEqual([...items].reverse())
  expect(page.records.map(record => record.revision)).toEqual(revisions.reverse())
  expect(await reader.readCapturedUsage(id, {})).toMatchObject({
    records: 2 * count + 1, logicalBytes: inputBytes + Buffer.byteLength(JSON.stringify(seed))
  })
  probe.reset()
  expect(await reader.applyTimelineMutation(pairs.at(-1)!.post)).toMatchObject({ changed: false, stream: page.stream })
  const replay = probe.stats()
  expect(replay).toMatchObject({ failures: 0, writeBytes: 0, syncs: 0 })
  expect(await retainedFileBytes(root)).toBe(retainedBytes)
  // An unpaired completion has no row to retire. Keep this same small body inline.
  const missing = hook(count, 'finish')
  const result = await reader.applyTimelineMutation(missing)
  const row = db.prepare('SELECT item_json FROM captured_record_versions WHERE sequence=?').get(result.position.sequence)!
  expect(typeof row.item_json).toBe('string')
  expect(JSON.parse(String(row.item_json))).toEqual(missing.item)
  const started = hook(count + 1, 'start')
  const before = await reader.applyTimelineMutation(started)
  const brief = hook(count + 1, 'finish')
  // This completion fits inline even with its long record ID. A failure
  // writing new frame entries must not block the original JSON path.
  brief.item.toolOutput = mixedToolOutput('brief', 8)
  db.exec("CREATE TRIGGER fail_index BEFORE INSERT ON captured_tool_frames BEGIN SELECT RAISE(ABORT,'index failed'); END")
  const short = await reader.applyTimelineMutation(brief)
  expect(short.position).toMatchObject({ id: before.position.id, firstSequence: before.position.firstSequence })
  const original = db.prepare('SELECT item_json FROM captured_record_versions WHERE sequence=?').get(short.position.sequence)!
  expect(typeof original.item_json).toBe('string')
  expect(JSON.parse(String(original.item_json))).toEqual({ ...brief.item, createdAt: started.item.createdAt })
  const sample = { inputBytes, storedBytes, initialBytes, usedPageBytes, retainedBytes, writeBytes: written.writeBytes,
    replayWriteBytes: replay.writeBytes, readBytes: read.readBytes, syncs: written.syncs, writeMs, readMs }
  Object.assign(task.meta, { shortTools: sample })
  expect(written.failures + read.failures).toBe(0)
  expect(written.writeBytes).toBeGreaterThan(0)
  expect(written.writeBytes).toBeLessThan(320 * 1024 * count)
  expect(read.readBytes).toBeGreaterThan(0)
  expect(storedBytes).toBeLessThan(inputBytes * 0.7)
  expect(retainedBytes - initialBytes).toBeLessThan(count * 9 * 1024)
  expect(usedPageBytes).toBeLessThan(count * 3072)
})

it('replaces an inline tool without creating a frame index in a full pre-frame database', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'amux-full-inline-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
  const session = capturedStorageSession(root), id = session.agentSessionId
  await store.compareAndSwap(null, session)
  const pre = { ...capturedStorageRecords(1)[1]!, id: 'long-call-'.repeat(18) }
  const first = await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: pre })
  const db = new DatabaseSync(store.path)
  onTestFinished(() => db.close())
  const pages = Number(db.prepare('PRAGMA page_count').get()!.page_count)
  expect(db.prepare('PRAGMA freelist_count').get()!.freelist_count).toBe(0)
  expect(db.prepare(`PRAGMA max_page_count=${pages}`).get()!.max_page_count).toBe(pages)
  const post = { ...pre, status: 'complete' as const, toolOutput: 'x'.repeat(1420) }
  expect(Buffer.byteLength(JSON.stringify(post))).toBeLessThan(2048)
  db.exec('BEGIN IMMEDIATE')
  const after = commitCapturedMutation(db, { type: 'upsert', agentSessionId: id, item: post })
  db.exec('COMMIT')
  expect(after.position).toMatchObject({ id: pre.id, firstSequence: first.position.firstSequence, sequence: 2 })
  expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='captured_tool_frames'").get()).toBeUndefined()
  const page = await new AgentMuxFileAgentSessionStore(store.path).readCapturedHistory(id, { recordId: pre.id })
  expect(page.records.map(record => record.item)).toEqual([post])
})
