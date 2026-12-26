import { randomBytes } from 'node:crypto'
import fs, { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import * as backup from '../src/connection-backup.js'
import { createConnectionServices } from '../src/connection-services.js'
import { maintainPublicationStorage } from '../src/publication-maintenance.js'
import { publicationPartKey } from '../src/publication-content.js'
import { publicationImage } from '../src/publication-resource.js'
import { PublicationStore, type PublicationBoundary } from '../src/publication-store.js'
import { publicationPage } from './fixtures/publication-page.js'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  try { for (const close of cleanup.splice(0).reverse()) await close() }
  finally { vi.useRealTimers(); vi.restoreAllMocks() }
})

// Advance scheduling without replacing process.hrtime, which SQLite's
// owner loop uses to measure real foreground activity.
function fakeSchedule() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
}

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'connection-maintenance-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'connections.sqlite')
  function open() {
    const db = new DatabaseSync(path)
    cleanup.push(() => { if (db.isOpen) db.close() })
    return db
  }
  const noSource = vi.fn(async () => { throw Error('No active conversations') })
  async function services(manageOnly = false) {
    const result = await createConnectionServices({ directory, adapters: [], ...(!manageOnly ? {
      publication: { checkpoint: noSource, changes: noSource, inspect: noSource, observe: noSource, notification: noSource, message: noSource },
      bindings: { spatial: { read: async () => null }, checkpoint: noSource },
    } : {}) })
    cleanup.push(() => result.close())
    return result
  }
  const allocation = () => ['', '-wal', '-shm'].map(suffix => (statSync(path + suffix, { throwIfNoEntry: false })?.blocks ?? 0) * 512)
  return { open, services, noSource, allocation, path }
}

const native = { agentSessionId: 'session', source: { providerId: 'claude', nativeSessionId: 'original' }, cursor: 'origin' }
const boundary: PublicationBoundary = {
  bindingId: 'room', revision: 1, connectionId: 'connection', application: { domain: 'chat.example', appId: 'app' },
  executionHostId: 'local', agentSessionId: 'session', externalConversationId: 'room', sourceCheckpoints: [native],
  scope: { input: 'mentions-and-replies', publication: 'future-shared-conversation' },
}

function cancel(store: PublicationStore, bytes: Buffer, sequence: number) {
  const page = publicationPage(boundary, { ...native, cursor: `cut-${sequence}` }, [{
    id: 'reply', kind: 'assistant-message', messagePhase: 'final',
    contentParts: [{ kind: 'resource', resourceType: 'image', reference: 'original-ref', contentEligibility: 'public' }],
  }])
  const unit = page.units[0]!
  const key = publicationPartKey({ record: unit.records[0]!.reference!, selector: unit.event.content[0]!.selector })
  page.resolvedText.set(key, { kind: 'image', image: publicationImage({ status: 'read', dataBase64: bytes.toString('base64'),
    byteLength: bytes.length, mimeType: 'image/png', width: 256, height: 256 }) })
  store.commitPage(boundary, store.checkpoint(boundary, 'local'), page.page, () => true, page)
  const pending = store.next(boundary)!
  store.database.exec(`UPDATE connector_publication_decision SET decision_json=json_remove(decision_json,'$.purpose','$.contentEligibility')
    WHERE json_extract(decision_json,'$.kind')='representation'`)
  expect(store.qualifyPending(boundary, pending, new Map(), store.checkpoint(boundary, 'local'))).toBe('cancelled')
  return pending.operationId
}

function historical(store: PublicationStore, rows: number, size = 32 * 1024) {
  const body = randomBytes(size)
  const ids = Array.from({ length: rows }, (_, i) => cancel(store, body, i + 1))
  for (const id of ids.slice(1)) expect(store.rewriteCancelledImage(id, 'inline')).toBe(true)
  return { ids, body, original: store.list(boundary) }
}
function shared(db: DatabaseSync) {
  return db.prepare(`SELECT operation_id FROM connector_publication_operation
    WHERE json_type(operation_json,'$.cancelledImageV1') IS NOT NULL ORDER BY ordinal`).all().map(r => r.operation_id)
}
const progress = (db: DatabaseSync) => db.prepare("SELECT 1 FROM sqlite_schema WHERE name='connector_publication_image_progress'").get()
  ? db.prepare('SELECT ordinal FROM connector_publication_image_progress').get()?.ordinal : 0
const changes = (db: DatabaseSync) => db.prepare('SELECT total_changes() AS n').get()?.n
const free = (db: DatabaseSync) => Number(db.prepare('PRAGMA freelist_count').get()?.freelist_count)
const sum = (allocation: number[]) => allocation.reduce((n, b) => n + b)

it('resumes a committed ordinal in the publication owner only, preserves attempts, and goes quiet at the end', async () => {
  fakeSchedule()
  const { open, services, noSource, allocation } = fixture()
  const db = open()
  db.exec('PRAGMA auto_vacuum=NONE; PRAGMA journal_mode=WAL')
  const { ids, original } = historical(new PublicationStore(db), 5, 96 * 1024)
  db.prepare('INSERT INTO connector_publication_attempt(operation_id,attempt,receipt_json) VALUES (?,1,?)')
    .run(ids[2]!, '{"status":"unknown"}')
  db.close()
  const reader = await services(true)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(shared(reader.database!)).toEqual([])
  await reader.close()
  const owner = await services()
  const before = allocation()
  expect(owner.database!.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum).toBe(0)
  expect(shared(owner.database!)).toEqual([])
  await vi.advanceTimersByTimeAsync(30_000)
  expect(progress(owner.database!)).toBe(1)
  await vi.advanceTimersToNextTimerAsync()
  expect(shared(owner.database!)).toEqual([ids[1]])
  await owner.close()
  const next = await services()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(progress(next.database!)).toBe(3)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(shared(next.database!)).toEqual([ids[1], ids[3], ids[4]])
  expect(next.publication!.store.list(boundary)).toEqual(original)
  expect(next.database!.prepare('SELECT * FROM connector_publication_attempt').all())
    .toEqual([{ operation_id: ids[2], attempt: 1, receipt_json: '{"status":"unknown"}' }])
  expect(free(next.database!)).toBeGreaterThan(64)
  expect(allocation()[0]).toBeGreaterThanOrEqual(before[0]!)
  const completed = changes(next.database!)
  const queries = vi.spyOn(next.database!, 'location')
  await vi.advanceTimersByTimeAsync(300_000)
  expect(queries).not.toHaveBeenCalled()
  expect(changes(next.database!)).toBe(completed)
  expect(noSource).not.toHaveBeenCalled()
  await next.close()
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps application transactions and timeouts intact, rolls back progress on write failure and yields to a pinned WAL reader', async () => {
  const { open, services } = fixture()
  const owner = await services(), db = owner.database!
  const { ids, original } = historical(owner.publication!.store, 3)
  db.exec('PRAGMA busy_timeout=4321; PRAGMA secure_delete=ON; PRAGMA wal_checkpoint(TRUNCATE)')
  db.exec('BEGIN IMMEDIATE')
  expect(maintainPublicationStorage(db)).toBe('retry')
  expect(db.isTransaction).toBe(true)
  db.exec('ROLLBACK')
  expect(maintainPublicationStorage(db)).toBe('more')
  const other = open()
  other.exec('BEGIN IMMEDIATE')
  const t = performance.now()
  expect(maintainPublicationStorage(db)).toBe('retry')
  expect(performance.now() - t).toBeLessThan(1000)
  expect(db.prepare('PRAGMA busy_timeout').get()?.timeout).toBe(4321)
  other.exec('ROLLBACK')
  db.exec(`CREATE TEMP TRIGGER fail_progress BEFORE UPDATE ON connector_publication_image_progress
    BEGIN SELECT RAISE(ABORT, 'progress unavailable'); END`)
  expect(maintainPublicationStorage(db)).toBe('retry')
  expect(progress(db)).toBe(1)
  expect(shared(db)).toEqual([])
  db.exec('DROP TRIGGER fail_progress; CREATE TABLE pressure(bytes BLOB); PRAGMA wal_checkpoint(TRUNCATE)')
  other.exec('BEGIN; SELECT * FROM pressure')
  db.exec('INSERT INTO pressure VALUES(zeroblob(1200000))')
  expect(maintainPublicationStorage(db)).toBe('retry')
  expect(progress(db)).toBe(1)
  expect(shared(db)).toEqual([])
  other.exec('ROLLBACK')
  expect(maintainPublicationStorage(db)).toBe('more')
  expect(shared(db)).toEqual([ids[1]])
  expect(db.prepare('PRAGMA secure_delete').get()?.secure_delete).toBe(1)
  expect(owner.publication!.store.list(boundary)).toEqual(original)
})

it('bounds unrelated metadata per slice, skips uncertain bytes and reads back the next independent cancellation', async () => {
  const { services } = fixture()
  const owner = await services(), db = owner.database!
  const { ids, original } = historical(owner.publication!.store, 5)
  const insert = db.prepare(`INSERT INTO connector_publication_operation
    (operation_id,projection_id,source_revision,fragment_ordinal,binding_id,binding_revision,operation_json,state)
    VALUES (?, 'other', 'r', 1, 'other', 1, '{}', 'confirmed')`)
  db.exec('BEGIN')
  for (let i = 0; i < 1024; i++) insert.run('other-' + i)
  db.exec('COMMIT')
  const bad = db.prepare('UPDATE connector_publication_operation SET operation_json=? WHERE operation_id=?')
  bad.run(JSON.stringify(original[1]).replace(/}$/, ',"unknown":9007199254740993}'), ids[1]!)
  bad.run(JSON.stringify({ ...original[2], bindingRevision: 77 }), ids[2]!)
  bad.run(JSON.stringify({ ...original[3], target: { ...original[3]!.target, externalConversationId: 'different' } }), ids[3]!)
  for (let n = 1; n <= 5; n++) {
    expect(maintainPublicationStorage(db)).toBe('more')
    expect(progress(db)).toBe(n)
  }
  expect(shared(db)).toEqual([ids[4]])
  expect(owner.publication!.store.inspect(ids[4]!)).toEqual(original[4])
  expect(maintainPublicationStorage(db)).toBe('more')
  expect(progress(db)).toBe(5 + 32)
  expect(db.prepare('SELECT count(*) AS n FROM connector_publication_operation').get()?.n).toBe(1029)
})

it('releases incremental pages in bounded slices on a fresh WAL store, then wakes after a new durable cancellation', async () => {
  fakeSchedule()
  const { services, allocation, open } = fixture()
  const owner = await services(), db = owner.database!, store = owner.publication!.store
  expect(db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum).toBe(2)
  const { original, ids, body } = historical(store, 4, 768 * 1024)
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const before = allocation(), costs = []
  for (const id of ids) {
    const start = performance.now()
    expect(maintainPublicationStorage(db)).toBe('more')
    costs.push(Math.round((performance.now() - start) * 10) / 10)
    expect(store.inspect(id)?.operationId).toBe(id)
  }
  const released = free(db)
  expect(released).toBeGreaterThan(500)
  expect(released).toBeLessThan(700)
  expect(maintainPublicationStorage(db)).toBe('more')
  expect(free(db)).toBe(released - 64)
  await vi.advanceTimersByTimeAsync(90_000)
  expect(free(db)).toBeLessThan(64)
  expect(store.list(boundary)).toEqual(original)
  const after = allocation()
  console.info({ before, after, released, costs })
  expect(sum(before) - sum(after)).toBeGreaterThan(1024 ** 2)
  const id = cancel(store, body, 5)
  expect(shared(db)).toEqual([...ids.slice(1), id])
  expect(free(db)).toBeGreaterThan(64)
  await vi.advanceTimersByTimeAsync(90_000)
  expect(free(db)).toBeLessThan(64)
  await owner.close()
  const closed = allocation()
  console.info({ closed })
  expect(closed.slice(1)).toEqual([0, 0])
  const reopened = new PublicationStore(open())
  expect(reopened.list(boundary).slice(0, 4)).toEqual(original)
  expect(reopened.inspect(id)?.state).toBe('cancelled')
  expect(reopened.database.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
})

it('does not take over an oversized WAL, even immediately after the old reader releases it', async () => {
  const { services, open, path } = fixture()
  const owner = await services(), db = owner.database!, reader = open()
  const { ids } = historical(owner.publication!.store, 2)
  db.exec('CREATE TABLE pressure(bytes BLOB); PRAGMA wal_checkpoint(TRUNCATE)')
  reader.exec('BEGIN; SELECT * FROM pressure')
  db.exec('INSERT INTO pressure VALUES(zeroblob(5000000))')
  reader.exec('ROLLBACK')
  const before = statSync(path).size
  expect(maintainPublicationStorage(db)).toBe('retry')
  expect(statSync(path).size).toBe(before)
  expect(shared(db)).toEqual([])
  // The fixture owner can drain its own backlog independently.
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  expect(maintainPublicationStorage(db)).toBe('more')
  expect(maintainPublicationStorage(db)).toBe('more')
  expect(shared(db)).toEqual([ids[1]])
})

it('returns pages under continuing writes and finishes the last small checkpoint when a snapshot unpins', async () => {
  const { services, open, allocation, path } = fixture()
  const owner = await services(), db = owner.database!, reader = open()
  db.exec('CREATE TABLE pressure(bytes BLOB); INSERT INTO pressure VALUES(zeroblob(620000)); DELETE FROM pressure')
  const insert = db.prepare(`INSERT INTO connector_publication_operation
    (operation_id,projection_id,source_revision,fragment_ordinal,binding_id,binding_revision,operation_json,state)
    VALUES (?, 'other', 'r', 1, 'other', 1, '{}', 'confirmed')`)
  db.exec('BEGIN')
  for (let i = 0; i < 65; i++) insert.run('other-' + i)
  db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE)')
  const before = allocation()[0]!
  expect(maintainPublicationStorage(db)).toBe('more')
  expect(progress(db)).toBe(32)
  expect(allocation()[0]!).toBeLessThan(before)
  insert.run('more')
  reader.exec('BEGIN; SELECT * FROM pressure')
  expect(maintainPublicationStorage(db)).toBe('retry')
  expect(progress(db)).toBe(64)
  expect(free(db)).toBeLessThan(64)
  const held = allocation()[0]!, heldLength = statSync(path).size
  expect(maintainPublicationStorage(db)).toBe('more')
  expect(maintainPublicationStorage(db)).toBe('retry')
  reader.exec('ROLLBACK')
  expect(maintainPublicationStorage(db)).toBe('done')
  expect(allocation()[0]!).toBeLessThan(held)
  expect(statSync(path).size).toBeLessThan(heldLength)
  expect(db.prepare('SELECT count(*) AS n FROM connector_publication_operation').get()?.n).toBe(66)
})

it('defers to backup, low space and a busy owner, resumes on the same database and stops for an unknown position', async () => {
  fakeSchedule()
  const { services } = fixture()
  const owner = await services(), db = owner.database!
  const { ids, original } = historical(owner.publication!.store, 2)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(backup, 'backupConnections').mockImplementationOnce(async () => {
    await held
    return { artifactId: 'fixture', pages: 1, sha256: 'fixture' }
  })
  const run = owner.backup()
  const initial = changes(db)
  try {
    await vi.advanceTimersByTimeAsync(40_000)
    expect(changes(db)).toBe(initial)
  } finally { release(); await run }
  // Ending a backup does not collapse the storage retry interval.
  await vi.advanceTimersByTimeAsync(49_000)
  expect(changes(db)).toBe(initial)
  const originalFs = fs.statfsSync(db.location()!)
  const full = vi.spyOn(fs, 'statfsSync').mockReturnValue({ ...originalFs, bavail: Math.ceil(513 * 1024 ** 2 / originalFs.bsize) })
  try {
    await vi.advanceTimersByTimeAsync(11_000)
    expect(changes(db)).toBe(initial)
    expect(owner.publication!.store.list(boundary)).toEqual(original)
  } finally { full.mockRestore() }
  // Low space doubles the storage interval even when the volume recovers.
  await vi.advanceTimersByTimeAsync(109_000)
  expect(changes(db)).toBe(initial)
  const busy = vi.spyOn(performance, 'eventLoopUtilization').mockReturnValueOnce({ active: 100_000, idle: 20_000, utilization: 5 / 6 })
  try {
    await vi.advanceTimersByTimeAsync(11_000)
    expect(changes(db)).toBe(initial)
  } finally { busy.mockRestore() }
  await vi.advanceTimersByTimeAsync(300_000)
  expect(shared(db)).toEqual([ids[1]])
  db.exec('UPDATE connector_publication_image_progress SET ordinal=-1')
  expect(maintainPublicationStorage(db)).toBe('blocked')
  expect(progress(db)).toBe(-1)
  expect(owner.publication!.store.list(boundary)).toEqual(original)
})

it('resumes between short foreground bursts without opening storage while busy', async () => {
  fakeSchedule()
  const owner = await fixture().services(), db = owner.database!
  db.exec(`WITH RECURSIVE input(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM input WHERE i<128)
    INSERT INTO connector_publication_operation
    (operation_id,projection_id,source_revision,fragment_ordinal,binding_id,binding_revision,operation_json,state)
    SELECT 'history-'||i,'p','r',1,'b',1,'{}','confirmed' FROM input`)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(progress(db)).toBe(32)
  const probes = vi.spyOn(db, 'location')
  const activity = vi.spyOn(performance, 'eventLoopUtilization')
  const busy = { active: 100_000, idle: 0, utilization: 1 }
  const quiet = { active: 0, idle: 100_000, utilization: 0 }
  // A foreground burst coincides with the next slice. No DB probe until
  // the loop recovers, then the original cursor must advance within seconds.
  activity.mockReturnValue(busy)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(probes).not.toHaveBeenCalled()
  activity.mockReturnValue(quiet)
  await vi.advanceTimersByTimeAsync(3_000)
  expect(Number(progress(db))).toBeGreaterThan(32)
  expect(probes).toHaveBeenCalled()
})

it('bounds idle checks throughout prolonged activity and resumes after it subsides', async () => {
  fakeSchedule()
  const owner = await fixture().services(), db = owner.database!
  const { ids } = historical(owner.publication!.store, 2)
  const probes = vi.spyOn(db, 'location')
  const activity = vi.spyOn(performance, 'eventLoopUtilization')
    .mockReturnValue({ active: 600_000, idle: 0, utilization: 1 })
  await vi.advanceTimersByTimeAsync(180_000)
  expect(probes).not.toHaveBeenCalled()
  expect(activity.mock.calls.length).toBeLessThan(40)
  activity.mockReturnValue({ active: 0, idle: 60_000, utilization: 0 })
  await vi.advanceTimersByTimeAsync(20_000)
  expect(shared(db)).toEqual([ids[1]])
})
