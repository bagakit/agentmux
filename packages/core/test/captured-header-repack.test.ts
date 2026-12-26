import { mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, type TestContext } from 'vitest'
import { AgentMuxFileAgentSessionStore, agentSessionRetirementRevision } from '../src/agent-session-store.js'
import { collectColdSegments } from '../src/captured-cold-segments.js'
import { expandHeaderBatch, repackHeaderBatch } from '../src/captured-header-repack.js'
import { readCapturedPage, readCapturedProcessHistory, readCapturedProcessPage } from '../src/captured-history.js'
import type { AgentTimelineItem } from '../src/types.js'
import { capturedStorageRecords, capturedStorageSession, capturedStorageSessionId as id, mixedToolOutput } from './helpers/captured-history-fixture.js'

const builds = [AgentMuxFileAgentSessionStore]
const readers = { direct: builds, rollback: builds, recovery: builds } as const
const [user, tool, activity] = capturedStorageRecords(1) as [AgentTimelineItem, AgentTimelineItem, AgentTimelineItem]
const title = '工具进度 • verify original '.repeat(32)
const output = mixedToolOutput('shared', 205)
const result = (n: number): AgentTimelineItem => ({
  ...tool, id: tool.id + n, title: title + n, status: n % 2 ? 'complete' : 'failed', toolOutput: output
})

function transaction<T>(path: string, apply: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path)
  try {
    db.exec('BEGIN IMMEDIATE')
    const value = apply(db)
    db.exec('COMMIT')
    return value
  } finally { db.close() }
}

function headers(path: string) {
  return transaction(path, db => db.prepare(`SELECT rowid, sequence, header_json, header_revision, revision,
    octet_length(header_json) AS bytes FROM captured_process_headers ORDER BY rowid`).all())
}

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-header-repack-')))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'sessions.sqlite'), session = capturedStorageSession(root)
  const store = new AgentMuxFileAgentSessionStore(path)
  await store.compareAndSwap(null, session)
  const expectedIncarnation = transaction(path, db => String(db.prepare('SELECT incarnation FROM identity').get()!.incarnation))
  const write = (item: AgentTimelineItem, writer = store) => writer.applyTimelineMutation({ type: 'upsert', agentSessionId: id, item })
  const admit = async (checkpoints = true) => {
    const result = await store.reconcileCapturedOrderFormat({ expectedIncarnation, readers, checkpoints })
    expect(result.writeMode).toBe(checkpoints ? 'checkpoints-v1' : 'reference-v1')
  }
  const pack = (after = 0, limit = 32) => transaction(path, db => repackHeaderBatch(db, after, limit))
  const expand = (after = 0, limit = 32) => transaction(path, db => expandHeaderBatch(db, after, limit))
  return { root, path, store, session, expectedIncarnation, write, admit, pack, expand }
}

it('gates new summaries per writer and packs older tools without changing the accepted cut or lifecycle records', async t => {
  const { path, store, write, admit, pack, expand } = await fixture(t)
  await write(user)
  await write({ ...result(0), toolOutput: 'short' })
  await admit(false)
  const first = await write(result(1))
  const through = first.position.sequence
  const cut = { throughSequence: through, order: { through, before: [] } }
  const before = await store[readCapturedProcessHistory](id, cut, 1)
  expect(before.records[0]).toMatchObject({ processHeader: { item: { title: result(1).title } } })
  const old = headers(path)
  expect(old[0]!.header_json).toBeInstanceOf(Uint8Array)
  expect(typeof old[1]!.header_json).toBe('string')
  // The first replacement of a pre-retirement version preserves its body.
  transaction(path, db => db.prepare('UPDATE captured_retirement_cuts SET after_sequence=?').run(through))
  await admit()
  await write({ ...result(1), title: title + 'changed', updatedAt: tool.updatedAt + 1 })
  const reopened = new AgentMuxFileAgentSessionStore(path)
  await write(result(2), reopened)
  await write({ ...activity, title: title.repeat(5) })
  const prior = headers(path)
  expect(prior[2]!.header_json).toBeInstanceOf(Uint8Array)
  expect(typeof prior[3]!.header_json).toBe('string')
  expect(typeof prior[4]!.header_json).toBe('string')
  const one = pack(0, 1)
  expect(one).toEqual({ throughRowId: old[0]!.rowid, done: false, scanned: 1, packed: 0, savedBytes: 0 })
  const rest = pack(one.throughRowId)
  const packed = headers(path)
  const size = (rows: typeof prior) => rows.reduce((sum, row) => sum + Number(row.bytes), 0)
  expect(rest).toEqual({ throughRowId: prior.at(-1)!.rowid, done: true, scanned: 4, packed: 2, savedBytes: size(prior) - size(packed) })
  expect(rest.savedBytes).toBeGreaterThan(1024)
  expect(packed[0]).toEqual(old[0])
  expect(packed[2]).toEqual(prior[2])
  expect(packed[4]).toEqual(prior[4])
  expect(pack()).toMatchObject({ done: true, packed: 0, savedBytes: 0 })
  expect(await reopened[readCapturedProcessHistory](id, cut, 1)).toEqual(before)
  expect((await reopened.readCapturedHistory(id, cut)).records[0]!.item).toEqual(result(1))
  const start = expand(0, 2)
  expect(start).toMatchObject({ expanded: 2, scanned: 2, done: false })
  expect(expand(start.throughRowId)).toMatchObject({ expanded: 2, scanned: 3, done: true })
  expect(headers(path)[1]).toEqual(old[1])
  expect(await reopened[readCapturedProcessHistory](id, cut, 1)).toEqual(before)
  Object.assign(t.task.meta, { summaries: { before: size(prior), after: size(packed), ...rest } })
})

it('skips mismatched and retired summaries and refuses an unconfirmed conversion without advancing', async t => {
  const { path, write, admit, pack, expand } = await fixture(t)
  expect(pack()).toEqual({ throughRowId: 0, done: true, scanned: 0, packed: 0, savedBytes: 0 })
  for (let i = 0; i < 5; i++) await write(result(i))
  await admit()
  transaction(path, db => db.exec(`
    UPDATE captured_process_headers SET header_revision='wrong' WHERE sequence=1;
    UPDATE captured_process_headers SET revision='wrong' WHERE sequence=2;
    UPDATE captured_record_versions SET item_json='null' WHERE sequence=3;
    CREATE TRIGGER skip BEFORE UPDATE ON captured_process_headers WHEN OLD.sequence=5 BEGIN SELECT RAISE(IGNORE); END`))
  const prior = headers(path)
  expect(() => pack()).toThrow(/unconfirmed/)
  expect(headers(path)).toEqual(prior)
  transaction(path, db => db.exec('DROP TRIGGER skip'))
  expect(pack()).toMatchObject({ scanned: 5, packed: 2 })
  expect(headers(path).slice(0, 3)).toEqual(prior.slice(0, 3))
  transaction(path, db => db.exec("UPDATE captured_process_headers SET header_json=x'00000000' WHERE sequence=5"))
  const damaged = headers(path)
  expect(() => expand()).toThrow(/frame/)
  expect(headers(path)).toEqual(damaged)
})

it('requires an owned transaction and rejects unreachable rows before reporting a completed downgrade', () => {
  const db = new DatabaseSync(':memory:')
  try {
    for (const batch of [repackHeaderBatch, expandHeaderBatch]) expect(() => batch(db, 0, 1)).toThrow(/transaction/)
    db.exec(`BEGIN;
      CREATE TABLE captured_process_headers (header_json TEXT, header_revision TEXT);
      INSERT INTO captured_process_headers(rowid,header_json,header_revision) VALUES (0,x'0000','unreachable')`)
    for (const batch of [repackHeaderBatch, expandHeaderBatch]) {
      expect(() => batch(db, 0, 0)).toThrow(/valid range/)
      expect(() => batch(db, -1, 1)).toThrow(/valid range/)
      expect(() => batch(db, 0, 1)).toThrow(/rowid/)
    }
  } finally { db.close() }
})

it('revokes large frame writes after a failed downgrade and keeps the original page through retry', async t => {
  const { path, expectedIncarnation, store, write, admit } = await fixture(t)
  await admit()
  const { stream } = await write(result(0))
  const reopened = new AgentMuxFileAgentSessionStore(path)
  const rollback = () => reopened.reconcileCapturedOrderFormat({ expectedIncarnation, readers: { ...readers, rollback: 'inline' } })
  const read = () => reopened[readCapturedProcessHistory](id, { epoch: stream.epoch, throughSequence: stream.sequence }, 1)
  const page = await read()
  expect(headers(path)[0]!.header_json).toBeInstanceOf(Uint8Array)
  transaction(path, db => db.exec(`CREATE TRIGGER skip BEFORE UPDATE OF header_json ON captured_process_headers
    BEGIN SELECT RAISE(IGNORE); END`))
  await expect(rollback()).rejects.toThrow(/header conversion/)
  expect(transaction(path, db => db.prepare('PRAGMA application_id').get()!.application_id)).toBe(0x414d5343)
  expect(await read()).toEqual(page)
  await write(result(1), store)
  expect(typeof headers(path)[1]!.header_json).toBe('string')
  transaction(path, db => db.exec('DROP TRIGGER skip'))
  expect(await rollback()).toMatchObject({ mode: 'inline' })
  expect(headers(path).every(row => typeof row.header_json === 'string')).toBe(true)
  expect(await read()).toEqual(page)
})

it('preserves independently readable headers with a missing segment, then reopens the original page warm and from recovery', async t => {
  const { path, root, store, session, write, admit, pack } = await fixture(t)
  await write(user)
  await write(result(0))
  await admit()
  for (let n = 1; n < 8; n++) await write(result(n))
  const stop = { kind: 'stop' as const, reservationId: 'closed', ownerId: 'test', ownerPid: process.pid,
    agentSessionId: id, expectedRun: session.run, operationId: 'closed', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'fixture', operationKey: 'closed', runId: session.run.runId } }
  await store.reserveLifecycle(stop)
  const retired = (await store.commitLifecycle(stop, null))!
  const input = { hostId: 'local', agentSessionId: id, expectedRetiredAt: retired.observedAt,
    expectedRetirementRevision: agentSessionRetirementRevision(retired) }
  const before = await store.readCapturedHistory(id)
  const cut = { epoch: before.stream.epoch, throughSequence: before.stream.sequence }
  const read = () => new AgentMuxFileAgentSessionStore(path)[readCapturedProcessHistory](id, cut, 1)
  const page = await read()
  expect(page.records.filter(row => 'processHeader' in row)).toHaveLength(8)
  expect((await store.tierRecord({ ...input, tier: 'cold' })).frames).toBe(8)
  const file = transaction(path, db => collectColdSegments(db, id)[0]!.path)
  await rename(file, file + '.away')
  expect((await store.readCapturedHistory(id, cut)).stream.gaps).toContainEqual(expect.objectContaining({
    code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE'
  }))
  expect(pack()).toMatchObject({ scanned: 8, packed: 1 })
  expect(await read()).toEqual(page)
  await rename(file + '.away', file)
  const recovery = await store.captureRecovery(join(root, 'recovery'))
  expect(recovery.gaps).toEqual([])
  const copy = recovery.members.find(member => member.kind === 'session-database')!.file
  expect((await store.tierRecord({ ...input, tier: 'inline' })).frames).toBe(8)
  expect(await read()).toEqual(page)
  expect(await store.readCapturedHistory(id, cut)).toEqual(before)
  expect(headers(path).every(row => row.header_json instanceof Uint8Array)).toBe(true)
  expect(headers(copy).every(row => typeof row.header_json === 'string')).toBe(true)
  transaction(copy, db => {
    expect(collectColdSegments(db, id)).toEqual([])
    expect(readCapturedProcessPage(db, id, cut, 1)).toEqual(page)
    expect(readCapturedPage(db, id, cut)).toEqual(before)
  })
})
