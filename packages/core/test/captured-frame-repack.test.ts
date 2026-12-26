import { mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { crc32, zstdDecompressSync } from 'node:zlib'
import { expect, it, type TestContext } from 'vitest'
import { AgentMuxFileAgentSessionStore, agentSessionRetirementRevision } from '../src/agent-session-store.js'
import { isColdFrame } from '../src/captured-cold-file.js'
import { capturedFrameWriter, compressCapturedFrame, maxFrameBytes } from '../src/captured-body.js'
import { repackFrameBatch } from '../src/captured-frame-repack.js'
import { commitCapturedMutation, readCapturedProcessHistory } from '../src/captured-history.js'
import { rebuildCapturedOrder } from '../src/captured-history-order.js'
import type { AgentTimelineItem } from '../src/types.js'
import { messageJournalIo } from './helpers/message-journal-io.js'
import { capturedStorageRecords, capturedStorageSession, capturedStorageSessionId as id, mixedToolOutput } from './helpers/captured-history-fixture.js'

const [user, original, activity] = capturedStorageRecords(1, 1024)
function tool(n: number): AgentTimelineItem {
  return { ...original!, id: 'tool-' + n, status: 'complete', toolOutput: '中🙂'.repeat(145) }
}
const reply: AgentTimelineItem = { id: 'reply', agentSessionId: id, kind: 'assistant_message', source: 'native-hook',
  status: 'complete', title: 'Reply', createdAt: 10, updatedAt: 10, content: '  preserve these spaces  \n'.repeat(512) }

async function fixture(onTestFinished: TestContext['onTestFinished'], items: AgentTimelineItem[]) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-repack-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
  await store.compareAndSwap(null, capturedStorageSession(root))
  await store.readCapturedHistory(id)
  const db = new DatabaseSync(store.path)
  onTestFinished(() => db.close())
  // The real old import path retains every original, including superseded versions.
  db.exec('BEGIN')
  const commits = items.map(item => commitCapturedMutation(db, { type: 'upsert', agentSessionId: id, item }, true))
  db.exec("UPDATE captured_record_versions SET item_json=item_json||char(10)||'  '; COMMIT")
  rebuildCapturedOrder(db, id)
  const versions = () => db.prepare('SELECT rowid,* FROM captured_record_versions ORDER BY sequence').all()
  return { root, store, db, commits, versions }
}

function run(db: DatabaseSync, after = 0, limit = 64) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = repackFrameBatch(db, after, limit)
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

it('preserves exact versions, text process summaries, frozen order and logical sizes in a pre-frame store', async ({ onTestFinished }) => {
  const items = [tool(1), { ...tool(1), status: 'failed' as const, toolOutput: 'failure '.repeat(128) },
    reply, { ...reply, id: 'context', kind: 'system_message' as const, source: 'agentmux' as const }]
  const { root, store, db, commits, versions } = await fixture(onTestFinished, items)
  const { epoch, sequence: through } = commits.at(-1)!.stream
  const cut = { epoch, throughSequence: through, order: { through, before: [] } }
  const page = await store.readCapturedHistory(id, cut)
  const folded = await store[readCapturedProcessHistory](id, cut)
  const headers = () => db.prepare('SELECT * FROM captured_process_headers ORDER BY sequence').all()
  const text = headers()
  expect(text.length).toBeGreaterThan(0)
  expect(text.every(row => typeof row.header_json === 'string')).toBe(true)
  const before = versions()
  expect(Buffer.byteLength(String(before[0]!.item_json))).toBeLessThan(2048)
  const usage = await store.readCapturedUsage(id, {})
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='captured_tool_frames'").get()).toBeUndefined()
  const first = run(db, 0, 2)
  expect(first).toMatchObject({ throughRowId: 2, done: false, scanned: 2, packed: 2 })
  const last = run(db, first.throughRowId, 2)
  expect(last).toMatchObject({ throughRowId: 4, done: true, scanned: 2, packed: 2 })
  const reader = new AgentMuxFileAgentSessionStore(store.path)
  const after = versions()
  let gain = 0
  for (const [i, row] of after.entries()) {
    const prior = before[i]!, frame = Buffer.from(row.item_json as Uint8Array)
    expect({ ...row, item_json: prior.item_json }).toEqual(prior)
    // Read the established wire format independently of the new writer.
    const body = frame.subarray(4)
    expect(frame.readUInt32LE()).toBe(crc32(body, crc32(String(row.revision))))
    const raw = Buffer.from(String(prior.item_json))
    expect(zstdDecompressSync(body, { maxOutputLength: 128 * 1024 })).toEqual(raw)
    gain += raw.length - frame.length
    const exact = { epoch, throughSequence: i + 1, recordId: items[i]!.id, recordRevision: String(row.revision) }
    expect((await reader.readCapturedHistory(id, exact)).records[0]!.item).toEqual(items[i])
  }
  expect(first.savedBytes + last.savedBytes).toBe(gain)
  expect(await reader.readCapturedHistory(id, cut)).toEqual(page)
  expect(await reader[readCapturedProcessHistory](id, cut)).toEqual(folded)
  expect(await reader.readCapturedUsage(id, {})).toEqual(usage)
  expect(headers()).toEqual(text)
  expect(run(db)).toEqual({ throughRowId: 4, done: true, scanned: 4, packed: 0, savedBytes: 0 })
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  const point = await reader.captureRecovery(join(root, 'private'))
  const file = point.members.find(member => member.kind === 'session-database')!.file
  expect(await new AgentMuxFileAgentSessionStore(file).readCapturedHistory(id, cut)).toEqual(page)
})

it('skips unsupported, inconsistent and unready records without using the latest version to fill a gap', async ({ onTestFinished }) => {
  const items = [user!, activity!, { ...reply, id: 'permission', kind: 'permission' as const },
    { ...reply, id: 'future' }, { ...tool(5), createdAt: 1e15, updatedAt: 1e15 },
    tool(6), tool(7), tool(8), tool(9), tool(10), tool(11), tool(12), tool(13), tool(14)]
  const { db, store, versions, commits } = await fixture(onTestFinished, items)
  await store[readCapturedProcessHistory](id, { limit: items.length })
  const summary = db.prepare('SELECT header_json,header_revision FROM captured_process_headers WHERE sequence=6').get()!
  db.prepare('UPDATE captured_process_headers SET header_json=? WHERE sequence=6')
    .run(compressCapturedFrame(String(summary.header_json), String(summary.header_revision)))
  db.exec(`UPDATE captured_record_versions SET item_json=json_set(item_json,'$.extra',1) WHERE sequence=4;
    UPDATE captured_record_versions SET item_json='null' WHERE sequence=7;
    UPDATE captured_record_versions SET revision='wrong' WHERE sequence=8;
    DELETE FROM captured_record_heads WHERE latest_sequence=9;
    UPDATE captured_record_versions SET item_json=item_json||hex(zeroblob(65536)) WHERE sequence=10;
    UPDATE captured_record_versions SET item_json=CAST(item_json AS BLOB) WHERE sequence=11;
    UPDATE captured_record_versions SET item_json=json_set(item_json,'$.id','other') WHERE sequence=12;
    UPDATE captured_record_versions SET item_json=substr(item_json,1,length(item_json)-10) WHERE sequence=13`)
  capturedFrameWriter(db)(id, commits[0]!.stream.epoch, 14, 900, 1)
  const before = versions()
  expect(run(db)).toMatchObject({ done: true, scanned: items.length, packed: 0 })
  expect(versions()).toEqual(before)
  db.exec("UPDATE captured_streams SET state='preparing'; DELETE FROM captured_tool_frames")
  expect(run(db)).toMatchObject({ done: true, scanned: items.length, packed: 0 })
  expect(versions()).toEqual(before)
  db.exec("UPDATE captured_streams SET state='ready'")
  expect(run(db)).toMatchObject({ done: true, packed: 1 })
  expect(versions().at(-1)?.item_json).toBeInstanceOf(Uint8Array)
})

it('bounds physical rows and original bytes through sparse and extreme row IDs', async ({ onTestFinished }) => {
  const { db, versions } = await fixture(onTestFinished, Array.from({ length: 6 }, (_, i) => tool(i)))
  expect(() => repackFrameBatch(db, 0, 1)).toThrow(/transaction/)
  expect(() => run(db, 0, 0)).toThrow(/range/)
  for (const rowid of [0, -1]) {
    db.prepare('UPDATE captured_record_versions SET rowid=? WHERE sequence=1').run(rowid)
    expect(() => run(db)).toThrow(/invalid rowid/)
    expect(versions().every(row => typeof row.item_json === 'string')).toBe(true)
  }
  db.exec('UPDATE captured_record_versions SET rowid=1 WHERE sequence=1')
  db.exec("UPDATE captured_record_versions SET rowid=9007199254740991 WHERE sequence=6")
  for (const row of versions()) {
    const body = String(row.item_json)
    db.prepare('UPDATE captured_record_versions SET item_json=? WHERE sequence=?')
      .run(body + ' '.repeat(maxFrameBytes - Buffer.byteLength(body)), row.sequence!)
  }
  const first = run(db, 0, Number.MAX_SAFE_INTEGER)
  expect(first).toMatchObject({ packed: 4, scanned: 4, throughRowId: 4, done: false })
  expect(run(db, first.throughRowId)).toMatchObject({ packed: 2, scanned: 2, throughRowId: Number.MAX_SAFE_INTEGER, done: true })
  expect(run(db, Number.MAX_SAFE_INTEGER)).toMatchObject({ packed: 0, scanned: 0, done: true })
  db.exec('UPDATE captured_record_versions SET rowid=9223372036854775807 WHERE sequence=6')
  expect(() => run(db, Number.MAX_SAFE_INTEGER)).toThrow(/cursor range/)
})

it.for(['ignore','alter'])('rolls the whole batch back on an unconfirmed index write (%s)', async (fault, { onTestFinished }) => {
  const { db, versions } = await fixture(onTestFinished, [tool(1), tool(2)])
  capturedFrameWriter(db)
  const before = versions()
  db.exec(`CREATE TRIGGER fail_frame ${fault === 'ignore' ? 'BEFORE' : 'AFTER'} INSERT ON captured_tool_frames
    WHEN NEW.sequence=2 BEGIN ${fault === 'ignore' ? 'SELECT RAISE(IGNORE)' : 'UPDATE captured_tool_frames SET raw_bytes=1 WHERE sequence=2'}; END`)
  expect(() => run(db)).toThrow(/confirm/)
  expect(versions()).toEqual(before)
  expect(db.prepare('SELECT * FROM captured_tool_frames').all()).toEqual([])
  db.exec('DROP TRIGGER fail_frame')
  expect(run(db)).toMatchObject({ packed: 2, done: true })
})

it('packs small streaming tools in one bounded write and does no work on replay', async ({ onTestFinished, task }) => {
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  // Direct commits omit post-commit projection. Price the same normal
  // streaming writes on both sides, which never qualify for cold storage.
  const items = Array.from({ length: 48 }, (_, n) => ({ ...tool(n), status: 'streaming' as const }))
  // Compare the same per-version transactions, with and without converting
  // their own TEXT before commit, to the cost of one later offline batch.
  async function measure(eager: boolean) {
    const { db, store } = await fixture(onTestFinished, [])
    const used = () => db.prepare(`SELECT sum(pgsize) AS bytes, sum(payload) AS payload FROM dbstat
      WHERE name IN ('captured_record_versions','captured_tool_frames')`).get()!
    probe.target(store.path)
    probe.reset()
    for (const [i, item] of items.entries()) {
      db.exec('BEGIN IMMEDIATE')
      commitCapturedMutation(db, { type: 'append', agentSessionId: id, item })
      if (eager) expect(repackFrameBatch(db, i, 1).packed).toBe(1)
      db.exec('COMMIT')
    }
    const writes = probe.stats()
    const initial = used()
    probe.reset()
    const batch = run(db)
    const offline = probe.stats()
    const retained = used()
    probe.reset()
    expect(run(db)).toMatchObject({ done: true, scanned: items.length, packed: 0, savedBytes: 0 })
    const replay = probe.stats()
    expect(replay).toMatchObject({ failures: 0, writeBytes: 0, syncs: 0 })
    expect(writes.failures + offline.failures).toBe(0)
    const reader = new AgentMuxFileAgentSessionStore(store.path)
    const page = await reader.readCapturedHistory(id, { limit: items.length })
    expect(page.records.map(row => row.item)).toEqual([...items].reverse())
    return { writes, initial, batch, offline, retained, replay }
  }
  const regular = await measure(false)
  const eager = await measure(true)
  Object.assign(task.meta, { regular, eager })
  expect(regular.batch).toMatchObject({ done: true, scanned: items.length, packed: items.length })
  // An in-place shrinking UPDATE can leave slack within the same SQLite
  // leaves. Count the new index against live storage, never as reclaimed pages.
  expect(regular.retained.payload).toBeLessThan(Number(regular.initial.payload) / 2)
  expect(regular.retained.payload).toBe(eager.retained.payload)
  expect(regular.offline.writeBytes).toBeGreaterThan(0)
  expect(regular.offline.writeBytes).toBeLessThan(regular.writes.writeBytes)
  expect(eager.batch.packed).toBe(0)
})

it('releases overflow pages without retiring old originals or advancing background progress', async ({ onTestFinished, task }) => {
  const items = Array.from({ length: 12 }, (_, i) => ({ ...tool(i), toolOutput: ' original output '.repeat(1400) }))
  const { db, store } = await fixture(onTestFinished, items)
  const size = () => db.prepare(`SELECT sum(pgsize) AS bytes, sum(pagetype='overflow') AS overflow
    FROM dbstat WHERE name IN ('captured_record_versions','captured_tool_frames')`).get()!
  const before = size()
  const free = () => Number(db.prepare('PRAGMA freelist_count').get()!.freelist_count)
  const initial = free()
  const batch = run(db)
  const after = size()
  const released = free() - initial
  Object.assign(task.meta, { before, batch, after, released })
  expect(batch).toMatchObject({ done: true, scanned: items.length, packed: items.length })
  expect(before.overflow).toBeGreaterThan(items.length)
  expect(after.overflow).toBe(0)
  expect(after.bytes).toBeLessThan(Number(before.bytes) / 2)
  expect(released).toBeGreaterThan(0)
  expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name IN ('captured_retirement_cuts','captured_frame_progress')").get()).toBeUndefined()
  const page = await new AgentMuxFileAgentSessionStore(store.path).readCapturedHistory(id, { limit: items.length })
  expect(page.records.map(row => row.item)).toEqual([...items].reverse())
})

it('requires a summary table only for cold-eligible heads strictly after the cut', async ({ onTestFinished }) => {
  const { store, db, versions } = await fixture(onTestFinished, [tool(1)])
  for (const item of [tool(2), { ...tool(3), status: 'streaming' as const }])
    await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
  expect(db.prepare('SELECT after_sequence FROM captured_retirement_cuts').get()?.after_sequence).toBe(1)
  db.exec('DROP TABLE IF EXISTS captured_process_headers')
  const before = versions()
  expect(run(db)).toMatchObject({ done: true, scanned: 3, packed: 2 })
  const after = versions()
  expect(after[0]!.item_json).toBeInstanceOf(Uint8Array)
  expect(after[1]).toEqual(before[1])
  expect(after[2]!.item_json).toBeInstanceOf(Uint8Array)
})

it('keeps repacked tools readable when a cold segment is lost after a missing or damaged projection', async ({ onTestFinished }) => {
  const { root, store, db, versions } = await fixture(onTestFinished, [])
  const output = mixedToolOutput('shared cold output', 205)
  const items = [tool(1), { ...tool(2), status: 'failed' as const }, tool(3),
    ...Array.from({ length: 10 }, (_, i) => ({ ...tool(i + 4), toolOutput: output }))]
  for (const item of items) await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
  const page = () => new AgentMuxFileAgentSessionStore(store.path)[readCapturedProcessHistory](id, { limit: items.length })
  const before = await page()
  expect(before.records.filter(row => 'processHeader' in row)).toHaveLength(items.length)
  const text = versions().slice(0, 3)
  expect(text.every(row => typeof row.item_json === 'string')).toBe(true)
  db.exec(`DELETE FROM captured_process_headers WHERE sequence=1;
    UPDATE captured_process_headers SET header_json='{}' WHERE sequence=2`)
  expect(run(db).packed).toBe(1)
  expect(versions().slice(0, 2)).toEqual(text.slice(0, 2))
  // The old Core enumerates the frame index without checking summaries.
  expect(db.prepare('SELECT sequence FROM captured_tool_frames WHERE sequence<=3 ORDER BY sequence').all())
    .toEqual([{ sequence: 3 }])
  const runId = capturedStorageSession(root).run.runId
  const stop = { kind: 'stop' as const, reservationId: 'closed', ownerId: 'fixture', ownerPid: process.pid,
    agentSessionId: id, expectedRun: { runId }, operationId: 'closed', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'fixture', operationKey: 'closed', runId } }
  await store.reserveLifecycle(stop)
  const retired = (await store.commitLifecycle(stop, null))!
  const tier = await store.tierRecord({ hostId: 'local', agentSessionId: id, expectedRetiredAt: retired.observedAt,
    expectedRetirementRevision: agentSessionRetirementRevision(retired), tier: 'cold' })
  expect(tier.frames).toBeGreaterThan(0)
  await rename(store.path + '.cold', join(root, 'detached'))
  expect(await page()).toEqual(before)
  expect(tier.frames).toBe(items.length - 2)
  const stored = versions()
  expect(stored.slice(0, 2)).toEqual(text.slice(0, 2))
  expect(stored.slice(2).every(row => isColdFrame(row.item_json as Uint8Array))).toBe(true)
})
