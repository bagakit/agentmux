import { chmodSync, copyFileSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, readFileSync, readSync, realpathSync, renameSync, rmSync,
  statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { beginCapturedStream, capturedHistorySchema, commitCapturedMutation, readyCapturedStream,
  readCapturedProcessPage, repairCapturedProcessHeaders, type CapturedProcessVersion } from '../src/captured-history.js'
import { compressCapturedFrame, decodeCapturedFrame } from '../src/captured-body.js'
import { coldLocatorDigest, isColdFrame, resolveColdBody } from '../src/captured-cold-file.js'
import { collectColdSegments, forgetColdSegments, prepareColdSegment, publishColdSegment, registerColdSegment, removeUnusedColdSegments, type ColdSegment,
  warmColdFrames } from '../src/captured-cold-segments.js'
import { capturedStorageRecords, mixedToolOutput } from './helpers/captured-history-fixture.js'

vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, readSync: vi.fn(fs.readSync), fsyncSync: vi.fn(fs.fsyncSync) }
})

const id = 'closed'
const output = mixedToolOutput('common', 205)
const originals = (db: DatabaseSync, sessionId = id) => db.prepare(`SELECT v.*, f.raw_bytes FROM captured_record_versions v
  JOIN captured_tool_frames f USING(session_id,epoch,sequence) WHERE v.session_id=? ORDER BY sequence`).all(sessionId) as
  { item_json: Uint8Array; revision: string; sequence: number; raw_bytes: number }[]

// Low-level commits skip the FileStore's after-commit projections. Prepare
// the same summaries through the production reader and its repair writer.
function project(db: DatabaseSync, sessionId: string) {
  const page = readCapturedProcessPage(db, sessionId, { limit: 200 }, Number.MAX_SAFE_INTEGER)
  const summaries = page.records.filter((row): row is CapturedProcessVersion => 'processHeader' in row)
  repairCapturedProcessHeaders(db, sessionId, page.stream.epoch, summaries)
}

function seed(db: DatabaseSync, sessionId: string, count: number, sample: (n: number) => string = () => output) {
  db.exec('BEGIN')
  beginCapturedStream(db, sessionId, null)
  readyCapturedStream(db, sessionId, null, 0, [])
  const tools = capturedStorageRecords(count, 0, sessionId).filter(item => item.kind === 'tool_call')
  for (const [index, item] of tools.entries()) {
    commitCapturedMutation(db, { type: 'append', agentSessionId: sessionId,
      item: { ...item, toolOutput: sample(index), status: 'complete' } })
  }
  db.exec('COMMIT')
  project(db, sessionId)
}

function fixture(cleanup: (f: () => void) => void, count = 32, sample?: (n: number) => string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'amux-cold-')))
  cleanup(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'agent-sessions.json')
  const open = (name: string, readOnly = false) => {
    const db = new DatabaseSync(name, { readOnly })
    cleanup(() => { if (db.isOpen) db.close() })
    return db
  }
  const db = open(path)
  db.exec(`CREATE TABLE identity (incarnation TEXT); INSERT INTO identity VALUES ('original'); ${capturedHistorySchema}`)
  seed(db, id, count, sample)
  const prepare = () => {
    const read = open(path, true)
    try { return prepareColdSegment(read, id, count).segment! } finally { read.close() }
  }
  return { root, path, db, open, prepare }
}

function register(db: DatabaseSync, segment: ColdSegment) {
  db.exec('BEGIN IMMEDIATE')
  registerColdSegment(db, segment)
  db.exec('COMMIT')
}

it('retains exact frames, revisions, raw accounting and the protected prefix across rename, backup and warm restart', ({ onTestFinished }) => {
  const { root, path, db, open, prepare } = fixture(onTestFinished)
  db.exec('UPDATE captured_retirement_cuts SET after_sequence=2')
  const before = originals(db)
  const plan = prepare()
  register(db, plan)
  expect(existsSync(dirname(plan.path))).toBe(false)
  db.exec('BEGIN IMMEDIATE')
  const result = publishColdSegment(db, plan)
  db.exec('COMMIT')
  expect(result.frames).toBe(before.length - 2)
  const file = statSync(plan.path)
  expect(result.allocatedBytes).toBe(file.blocks * 512)
  expect(result.segmentBytes).toBe(file.size)
  expect(result.reusableBytes).toBeGreaterThan(result.allocatedBytes)
  expect(result.frameBytes).toBeGreaterThan(result.locatorBytes + result.segmentBytes)
  expect((file.mode | statSync(dirname(plan.path)).mode) & 0o077).toBe(0)
  expect(prepare()).toBeUndefined()
  db.close()
  const renamed = join(root, 'agent-sessions.sqlite')
  renameSync(path, renamed)
  const current = open(renamed)
  const stored = originals(current)
  expect(stored.slice(0, 2)).toEqual(before.slice(0, 2))
  expect(isColdFrame(stored[0]!.item_json)).toBe(false)
  for (const [index, row] of stored.entries()) {
    if (index < 2) continue
    const prior = before[index]!
    expect(coldLocatorDigest(row.item_json)).toBe(plan.digest)
    const bytes = resolveColdBody(current, row.item_json, row.revision)
    expect(bytes.equals(decodeCapturedFrame(prior.item_json, prior.revision))).toBe(true)
    expect({ ...row, item_json: prior.item_json }).toEqual(prior)
  }
  const snapshot = join(root, 'snapshot')
  copyFileSync(renamed, snapshot)
  const backup = open(snapshot)
  backup.exec('BEGIN IMMEDIATE')
  expect(warmColdFrames(backup, id, renamed, 1)).toBe(result.frames)
  backup.exec('COMMIT')
  expect(originals(backup)).toEqual(before)
  expect(collectColdSegments(backup, id)).toEqual([])
  const refs = collectColdSegments(current, id)
  expect(collectColdSegments(current, id, 1, true)).toEqual([])
  removeUnusedColdSegments(current, refs)
  expect(existsSync(plan.path)).toBe(true)
  current.exec('BEGIN IMMEDIATE')
  expect(warmColdFrames(current, id)).toBe(result.frames)
  current.exec('COMMIT')
  current.close()
  const retry = open(renamed)
  retry.exec('BEGIN IMMEDIATE')
  expect(warmColdFrames(retry, id)).toBe(0)
  expect(collectColdSegments(retry, id, 1, true)).toEqual(refs)
  removeUnusedColdSegments(retry, refs)
  forgetColdSegments(retry, refs)
  retry.exec('COMMIT')
  expect(existsSync(plan.path)).toBe(false)
  expect(originals(retry)).toEqual(before)
})

it('rejects changed bytes and identities under the lock and reclaims an interrupted first publication', ({ onTestFinished }) => {
  const { db, prepare } = fixture(onTestFinished)
  const plan = prepare()
  register(db, plan)
  const before = originals(db)
  for (const mutation of [
    "UPDATE identity SET incarnation='another'",
    'UPDATE captured_retirement_cuts SET after_sequence=1',
    'UPDATE captured_record_heads SET latest_sequence=1 WHERE latest_sequence=2',
    "UPDATE captured_record_versions SET item_json=x'0000' WHERE sequence=2",
    'UPDATE captured_tool_frames SET raw_bytes=100 WHERE sequence=2',
    'DROP TABLE captured_process_headers',
    'DELETE FROM captured_process_headers WHERE sequence=2',
    "UPDATE captured_process_headers SET header_json='{}' WHERE sequence=2",
    "UPDATE captured_process_headers SET revision='wrong' WHERE sequence=2"
  ]) {
    db.exec('BEGIN IMMEDIATE; ' + mutation)
    expect(() => publishColdSegment(db, plan)).toThrowError(/original captured segment/)
    db.exec('ROLLBACK')
    expect(existsSync(plan.path)).toBe(false)
  }
  db.exec('BEGIN IMMEDIATE')
  expect(publishColdSegment(db, plan).frames).toBe(before.length)
  db.exec('ROLLBACK')
  expect(existsSync(plan.path)).toBe(true)
  removeUnusedColdSegments(db, [plan])
  expect(existsSync(plan.path)).toBe(false)
  expect(originals(db)).toEqual(before)
})

it('fails closed on a non-private directory, a swapped file, a wrong revision and damaged ranges', ({ onTestFinished }) => {
  const { db, prepare, root } = fixture(onTestFinished)
  const plan = prepare()
  register(db, plan)
  const dir = dirname(plan.path)
  mkdirSync(dir, { mode: 0o700 })
  chmodSync(dir, 0o755)
  db.exec('BEGIN IMMEDIATE')
  expect(() => publishColdSegment(db, plan)).toThrow()
  db.exec('ROLLBACK')
  chmodSync(dir, 0o700)
  vi.mocked(fsyncSync).mockImplementationOnce(() => { throw new Error('lost acknowledgement') })
  db.exec('BEGIN IMMEDIATE')
  expect(() => publishColdSegment(db, plan)).toThrow(/lost acknowledgement/)
  db.exec('COMMIT')
  expect(collectColdSegments(db, id)).toHaveLength(1)
  expect(originals(db)[0]!.item_json).toEqual(plan.members[0]!.item_json)
  db.exec('BEGIN IMMEDIATE')
  removeUnusedColdSegments(db, [plan])
  expect(publishColdSegment(db, plan).frames).toBeGreaterThan(0)
  db.exec('COMMIT')
  const row = originals(db)[0]!
  expect(isColdFrame(row.item_json)).toBe(true)
  expect(() => resolveColdBody(db, row.item_json, row.revision + 'x')).toThrow()
  const damagedMagic = Buffer.from(row.item_json)
  damagedMagic[0] = 0
  expect(isColdFrame(damagedMagic)).toBe(true)
  expect(() => resolveColdBody(db, damagedMagic, row.revision)).toThrow()
  const corrupted = Buffer.from(row.item_json)
  corrupted.fill(255, corrupted.length - 32)
  expect(() => resolveColdBody(db, corrupted, row.revision)).toThrow()
  db.exec("BEGIN IMMEDIATE; UPDATE captured_cold_segments SET sequences='[1,2]'")
  expect(() => warmColdFrames(db, id)).toThrow()
  db.exec('ROLLBACK')
  db.exec("BEGIN IMMEDIATE; UPDATE captured_record_versions SET item_json=x'0000'")
  expect(() => warmColdFrames(db, id)).toThrow()
  removeUnusedColdSegments(db, collectColdSegments(db, id))
  expect(existsSync(plan.path)).toBe(true)
  db.exec('ROLLBACK')
  const bytes = readFileSync(plan.path)
  const other = join(root, 'other')
  renameSync(plan.path, other)
  symlinkSync(other, plan.path)
  expect(() => resolveColdBody(db, row.item_json, row.revision)).toThrow()
  unlinkSync(plan.path)
  writeFileSync(plan.path, bytes.subarray(0, 32), { mode: 0o600 })
  db.exec('BEGIN IMMEDIATE')
  expect(() => warmColdFrames(db, id)).toThrow()
  db.exec('ROLLBACK')
  expect(originals(db)[0]).toEqual(row)
  writeFileSync(plan.path, bytes)
  expect(resolveColdBody(db, row.item_json, row.revision)).toEqual(plan.members[0]!.original)
})

it('skips small, unprofitable and ineligible frames and does not install a directory', ({ onTestFinished }) => {
  const { db, prepare } = fixture(onTestFinished, 2, () => 'short'.repeat(1024))
  expect(prepare()).toBeUndefined()
  seed(db, 'dense', 8, i => mixedToolOutput(String(i), 512))
  expect(prepareColdSegment(db, 'dense', 8).segment).toBeUndefined()
  seed(db, 'other', 24)
  db.exec("UPDATE captured_record_heads SET activity=1 WHERE session_id='other'")
  expect(prepareColdSegment(db, 'other', 24).segment).toBeUndefined()
  const sample = capturedStorageRecords(1, 0, 'other').find(item => item.kind === 'tool_call')!
  db.exec('BEGIN')
  for (const [n, extra] of ([
    { status: 'streaming' }, { source: 'user' }, { authorHuman: true }, { kind: 'permission' }, { status: 'failed' }
  ] as const).entries()) {
    for (let i = 0; i < 3; i++) commitCapturedMutation(db, { type: 'append', agentSessionId: 'other',
      item: { ...sample, status: 'complete', toolOutput: output, id: `variant-${n}-${i}`, ...extra } })
  }
  db.exec('COMMIT')
  project(db, 'other')
  expect(prepareColdSegment(db, 'other', 39).segment!.sequences).toEqual([37, 38, 39])
  expect(warmColdFrames(db)).toBe(0)
  expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='captured_cold_segments'").get()).toBeUndefined()
})

it('reads a single block per page independently of unrelated history, then retries from disk', ({ onTestFinished, task }) => {
  const { db, prepare } = fixture(onTestFinished, 48)
  const segment = prepare()
  register(db, segment)
  db.exec('BEGIN IMMEDIATE')
  const result = publishColdSegment(db, segment)
  db.exec('COMMIT')
  const page = originals(db).slice(0, 3)
  const measure = (limit = page.length) => {
    const cache = {}
    vi.mocked(readSync).mockClear()
    for (const [i, row] of page.slice(0, limit).entries()) {
      const original = resolveColdBody(db, row.item_json, row.revision, cache)
      expect(original.equals(segment.members[i]!.original)).toBe(true)
    }
    return vi.mocked(readSync).mock.results.reduce((sum, r) => sum + Number(r.value), 0)
  }
  const bytes = measure()
  expect(bytes).toBeGreaterThan(0)
  expect(bytes).toBe(measure(1))
  expect(bytes).toBeLessThan(result.segmentBytes)
  seed(db, 'unrelated', 48)
  const other = prepareColdSegment(db, 'unrelated', 48).segment!
  register(db, other)
  db.exec('BEGIN IMMEDIATE')
  expect(publishColdSegment(db, other).frames).toBe(48)
  db.exec('COMMIT')
  expect(measure()).toBe(bytes)
  const refs = collectColdSegments(db, id)
  db.exec("DELETE FROM captured_record_versions WHERE session_id='closed' AND sequence<48")
  expect(() => removeUnusedColdSegments(db, refs)).toThrow()
  db.exec(`CREATE TABLE retired_sessions(id TEXT PRIMARY KEY, json TEXT);
    INSERT INTO retired_sessions VALUES ('closed','{"recordDeletion":{"phase":"pending"}}')`)
  removeUnusedColdSegments(db, refs)
  expect(existsSync(segment.path)).toBe(true)
  db.exec("DELETE FROM captured_record_versions WHERE session_id='closed'")
  removeUnusedColdSegments(db, refs)
  expect(existsSync(segment.path)).toBe(false)
  expect(existsSync(other.path)).toBe(true)
  Object.assign(task.meta, { ...result, bytesForThree: bytes })
})

it('recovers interrupted private writes by exact registration and fences a stale publisher before I/O', ({ onTestFinished }) => {
  const { db, path, open, prepare } = fixture(onTestFinished)
  const unregistered = prepare()
  db.exec('BEGIN IMMEDIATE')
  expect(() => publishColdSegment(db, unregistered)).toThrow()
  db.exec('ROLLBACK')
  expect(existsSync(unregistered.path)).toBe(false)
  for (const length of [0, 9, 128]) {
    const plan = prepare()
    register(db, plan)
    mkdirSync(dirname(plan.path), { recursive: true, mode: 0o700 })
    writeFileSync(plan.path, plan.data.subarray(0, length), { mode: 0o600, flag: 'wx' })
    const reopened = open(path)
    reopened.exec('BEGIN IMMEDIATE')
    const refs = collectColdSegments(reopened, id, 1, true)
    expect(refs).toHaveLength(1)
    expect(warmColdFrames(reopened, id)).toBe(0)
    removeUnusedColdSegments(reopened, refs)
    forgetColdSegments(reopened, refs)
    reopened.exec('COMMIT')
    reopened.close()
    expect(existsSync(plan.path)).toBe(false)
    db.exec('BEGIN IMMEDIATE')
    expect(() => publishColdSegment(db, plan)).toThrow()
    db.exec('ROLLBACK')
    expect(existsSync(plan.path)).toBe(false)
  }
  const collision = prepare()
  register(db, collision)
  writeFileSync(collision.path, 'foreign', { mode: 0o600, flag: 'wx' })
  expect(() => removeUnusedColdSegments(db, [collision])).toThrow()
  expect(readFileSync(collision.path, 'utf8')).toBe('foreign')
})

it('retains the healthy segment when a confirmed inline row no longer matches the original', ({ onTestFinished }) => {
  const { db, prepare } = fixture(onTestFinished)
  const plan = prepare()
  register(db, plan)
  db.exec('BEGIN IMMEDIATE')
  expect(publishColdSegment(db, plan).frames).toBe(32)
  db.exec('COMMIT; BEGIN IMMEDIATE')
  expect(warmColdFrames(db, id)).toBe(32)
  db.exec('COMMIT')
  const refs = collectColdSegments(db, id, 1, true)
  for (const change of ["item_json=x'12345678'", "revision='other'", "record_id='other'", "item_json='null'"]) {
    db.exec('BEGIN IMMEDIATE; UPDATE captured_record_versions SET ' + change + ' WHERE sequence=1')
    expect(() => removeUnusedColdSegments(db, refs)).toThrow()
    db.exec('ROLLBACK')
    expect(readFileSync(plan.path).equals(plan.data)).toBe(true)
  }
  db.exec("UPDATE captured_record_versions SET item_json='null' WHERE sequence=1; DELETE FROM captured_tool_frames WHERE sequence=1")
  removeUnusedColdSegments(db, refs)
  expect(existsSync(plan.path)).toBe(false)
})

it('compresses distinct tool results with common lines and preserves noncanonical original JSON bytes', ({ onTestFinished }) => {
  const shared = mixedToolOutput('repeated-source', 140)
  const { db, prepare } = fixture(onTestFinished, 36, i => mixedToolOutput('distinct-' + i, 65) + shared)
  const row = originals(db)[0]!
  const input = Buffer.concat([Buffer.from('  \n'), decodeCapturedFrame(row.item_json, row.revision), Buffer.from(' \n')])
  db.prepare('UPDATE captured_record_versions SET item_json=? WHERE sequence=1').run(compressCapturedFrame(input, row.revision))
  db.prepare('UPDATE captured_tool_frames SET raw_bytes=? WHERE sequence=1').run(input.length)
  const plan = prepare()
  register(db, plan)
  db.exec('BEGIN IMMEDIATE')
  const result = publishColdSegment(db, plan)
  db.exec('COMMIT')
  expect(result.frames).toBe(36)
  expect(result.reusableBytes).toBeGreaterThan(result.allocatedBytes)
  const stored = originals(db)[0]!
  expect(resolveColdBody(db, stored.item_json, stored.revision).equals(input)).toBe(true)
  db.exec('BEGIN IMMEDIATE')
  expect(warmColdFrames(db, id)).toBe(36)
  db.exec('COMMIT')
  expect(decodeCapturedFrame(originals(db)[0]!.item_json, row.revision).equals(input)).toBe(true)
})

it('preserves the segment when even one version is missing without a pending deletion of this Session', ({ onTestFinished }) => {
  const { db, path, prepare } = fixture(onTestFinished)
  const plan = prepare()
  register(db, plan)
  db.exec('BEGIN IMMEDIATE')
  expect(publishColdSegment(db, plan).frames).toBe(32)
  db.exec(`COMMIT; CREATE TABLE retired_sessions(id TEXT PRIMARY KEY, json TEXT);
    INSERT INTO retired_sessions VALUES ('other','{"recordDeletion":{"phase":"pending"}}')`)
  for (const warmed of [false, true]) {
    db.exec('BEGIN IMMEDIATE')
    if (warmed) expect(warmColdFrames(db, id)).toBe(32)
    db.exec('DELETE FROM captured_record_versions WHERE sequence=11')
    const refs = collectColdSegments(db, id)
    expect(() => warmColdFrames(db, id)).toThrow()
    expect(() => warmColdFrames(db, id, path)).toThrow()
    expect(() => removeUnusedColdSegments(db, refs)).toThrow()
    expect(() => forgetColdSegments(db, refs)).toThrow()
    expect(existsSync(plan.path)).toBe(true)
    db.exec('ROLLBACK')
  }
})

it('keeps tools inline without their verified same-version summaries and warms old segments without summaries', ({ onTestFinished }) => {
  const { db, prepare } = fixture(onTestFinished, 16)
  const rows = db.prepare('SELECT * FROM captured_process_headers ORDER BY sequence').all()
  expect(rows).toHaveLength(16)
  db.exec(`DELETE FROM captured_process_headers WHERE sequence=1;
    UPDATE captured_process_headers SET revision='other' WHERE sequence=2;
    UPDATE captured_process_headers SET header_json='{}' WHERE sequence=3;
    UPDATE captured_process_headers SET header_json=x'0011' WHERE sequence=4`)
  const put = db.prepare('UPDATE captured_process_headers SET header_json=?,header_revision=? WHERE sequence=?')
  // Valid data and digest, but from another tool.
  put.run(rows[0]!.header_json!, rows[0]!.header_revision!, 5)
  const header = String(rows[5]!.header_json), revision = String(rows[5]!.header_revision)
  put.run(compressCapturedFrame(header, revision), revision, 6)
  const plan = prepare()
  expect(plan.sequences).toEqual(Array.from({ length: 11 }, (_, i) => i + 6))
  register(db, plan)
  db.exec('BEGIN IMMEDIATE')
  expect(publishColdSegment(db, plan).frames).toBe(11)
  db.exec('COMMIT; DROP TABLE captured_process_headers')
  expect(prepare()).toBeUndefined()
  db.exec('BEGIN IMMEDIATE')
  expect(warmColdFrames(db, id)).toBe(11)
  db.exec('COMMIT')
  expect(originals(db).every(row => !isColdFrame(row.item_json))).toBe(true)
})
