import { fixtureEpoch } from './helpers/fixture-values.js'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, type TestContext } from 'vitest'
import { capturedOrderReference, expandCapturedOrderReferences } from '../src/captured-order-reference.js'
import { repackOrderBatch } from '../src/captured-order-repack.js'
import { CapturedOrderTree, capturedOrderTreeSchema } from '../src/captured-order-tree.js'

const session = 'captured-storage-original', epoch = 'abcdefghijklmnop'
const longId = 'tool_' + '中'.repeat(53)

function fixture(onTestFinished: TestContext['onTestFinished'], path = ':memory:') {
  const db = new DatabaseSync(path)
  onTestFinished(() => db.close())
  db.exec(`CREATE TABLE captured_streams(session_id TEXT PRIMARY KEY);
    INSERT INTO captured_streams VALUES ('${session}'),('other');
    ${capturedOrderTreeSchema}`)
  const insert = db.prepare(`INSERT INTO captured_order_tree_nodes
    (session_id,epoch,lane,position,first_sequence,recorded_at,record_id,height) VALUES (?,?,?,?,?,?,?,1)`)
  function add(key: string | Uint8Array = longId, id = session, stream = epoch, lane = '', position = 1,
    first = 1, at: number | null = null) {
    return Number(insert.run(id, stream, lane, position, first, at, key).lastInsertRowid)
  }
  const nodes = () => db.prepare('SELECT * FROM captured_order_tree_nodes ORDER BY node_id').all()
  function batch(cursor: number | null, bits: Uint8Array, limit: number) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = repackOrderBatch(db, cursor, bits, limit)
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return { db, add, nodes, batch }
}

it('protects original targets within and across batches and restarts at the newest ID', ({ onTestFinished }) => {
  const { db, add, nodes, batch } = fixture(onTestFinished)
  for (let n = 1; n <= 6; n++) add()
  add(capturedOrderReference(5, longId))
  add(capturedOrderReference(2, longId))
  const original = nodes()
  const first = batch(null, new Uint8Array(1), 5)
  expect(first).toEqual({ throughNodeId: 4, done: false, scanned: 5, shortened: 1,
    savedBytes: Buffer.byteLength(longId) - capturedOrderReference(4, longId).length })
  expect(nodes().slice(0, 5)).toEqual(original.slice(0, 5))
  expect(nodes().slice(6)).toEqual(original.slice(6))

  const retry = new Uint8Array(1)
  expect(batch(null, retry, 5)).toMatchObject({ throughNodeId: 4, shortened: 0, savedBytes: 0 })
  expect(batch(4, retry, 5)).toMatchObject({ throughNodeId: 1, done: true, scanned: 3, shortened: 1 })
  expect(batch(1, retry, 5)).toEqual({ throughNodeId: 1, done: true, scanned: 0, shortened: 0, savedBytes: 0 })
  expect(nodes().map(row => typeof row.record_id === 'string' ? row.node_id : null).filter(Boolean)).toEqual([1, 2, 4, 5])
  db.exec('BEGIN')
  expect(expandCapturedOrderReferences(db, null, 9).expanded).toBe(4)
  db.exec('COMMIT')
  expect(nodes()).toEqual(original.map(row => ({ ...row, record_id: longId })))
})

it('keeps target collisions inline with a fixed-size bitmap', ({ onTestFinished }) => {
  const { add, nodes, batch } = fixture(onTestFinished)
  for (let n = 1; n <= 10; n++) add()
  add(capturedOrderReference(2, longId))
  expect(batch(null, new Uint8Array(1), 12).shortened).toBe(7)
  expect(nodes()[9]!.record_id).toBe(longId) // 10 and 2 share a bit
  expect(batch(null, new Uint8Array(2), 12).shortened).toBe(1)
  expect(nodes()[1]!.record_id).toBe(longId)
})

it('groups only exact identities and ordering facts, within the UTF-8 byte bound', ({ onTestFinished }) => {
  const { add, nodes, batch } = fixture(onTestFinished)
  const boundary = '中'.repeat(1365) + 'a'
  add()
  add(longId, 'other')
  add(longId, session, 'other')
  add(longId, session, epoch, 'journal')
  add(longId, session, epoch, '', 2)
  add(longId, session, epoch, '', 1, 2)
  add(longId, session, epoch, '', 1, 1, 0)
  add(longId + 'x')
  for (const key of ['tiny', boundary + 'b', boundary]) { add(key); add(key) }
  add()
  const before = nodes()
  expect(batch(null, new Uint8Array(16), 64).shortened).toBe(2)
  const after = nodes()
  expect(after.slice(0, 13)).toEqual(before.slice(0, 13))
  expect(after[13]!.record_id).toEqual(new Uint8Array(capturedOrderReference(13, boundary)))
  expect(after[14]!.record_id).toEqual(new Uint8Array(capturedOrderReference(1, longId)))
})

it('rejects empty, chained, missing and wrong original references without advancing the batch', ({ onTestFinished }) => {
  const { db, add, nodes, batch } = fixture(onTestFinished)
  add()
  add()
  add(capturedOrderReference(1, longId))
  const before = nodes()
  for (const invalid of [Buffer.alloc(0), capturedOrderReference(3, longId), capturedOrderReference(1, 'wrong'),
    capturedOrderReference(19, longId), Buffer.from('1:1:bad')]) {
    const node = add(invalid)
    expect(() => batch(null, new Uint8Array(32), 6)).toThrow(/reference is invalid/)
    db.prepare('DELETE FROM captured_order_tree_nodes WHERE node_id=?').run(node)
    expect(nodes()).toEqual(before)
  }
})

it('rolls back skipped or poisoned writes and preserves the previously committed batch', ({ onTestFinished }) => {
  const { db, add, nodes, batch } = fixture(onTestFinished)
  for (let n = 1; n <= 6; n++) add()
  const bits = new Uint8Array(16)
  expect(batch(null, bits, 3).shortened).toBe(2)
  const committed = nodes()
  for (const [when, action] of [['BEFORE', 'SELECT RAISE(IGNORE)'],
    ['AFTER', "UPDATE captured_order_tree_nodes SET record_id='wrong' WHERE node_id=OLD.node_id"]]) {
    db.exec(`CREATE TRIGGER stop_change ${when} UPDATE ON captured_order_tree_nodes
      WHEN OLD.node_id=2 AND typeof(NEW.record_id)='blob' BEGIN ${action}; END`)
    expect(() => batch(4, bits, 3)).toThrow(/unconfirmed/)
    db.exec('DROP TRIGGER stop_change')
    expect(nodes()).toEqual(committed)
  }
  expect(batch(4, bits, 3).shortened).toBe(2)
})

it('requires a transaction, a nonempty bitmap and a valid cursor and batch size', ({ onTestFinished }) => {
  const { db, add, batch } = fixture(onTestFinished)
  const bits = new Uint8Array(1)
  add()
  expect(() => repackOrderBatch(db, null, bits, 1)).toThrow(/transaction/)
  expect(() => batch(null, new Uint8Array(0), 1)).toThrow(/protection/)
  expect(() => batch(null, bits, 0)).toThrow(/range/)
  expect(() => batch(-1, bits, 1)).toThrow(/range/)
  db.exec('DROP TABLE captured_order_tree_nodes')
  expect(batch(null, bits, 1)).toEqual({ throughNodeId: null, done: true, scanned: 0, shortened: 0, savedBytes: 0 })
})

it('measures retained tree pages and payload while preserving every frozen cut', async ({ task, onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'amux-order-repack-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'repack.sqlite'), control = join(dir, 'inline.sqlite')
  const { db, batch, nodes } = fixture(onTestFinished, file)
  const inline = fixture(onTestFinished, control)
  const items = Array.from({ length: 128 }, (_, i) => ({
    lane: '', position: i + 1, first_sequence: i + 1, recorded_at: fixtureEpoch(19560, 16000) + i,
    record_id: 'tool_' + String(i).padStart(159, 'x')
  }))
  for (const original of [inline.db, db]) {
    original.exec('BEGIN; CREATE TABLE captured_order_roots(through_sequence INTEGER PRIMARY KEY, root_id INTEGER)')
    const tree = new CapturedOrderTree(original, session, epoch)
    const publish = original.prepare('INSERT INTO captured_order_roots VALUES (?,?)')
    let root: number | null = null
    for (const item of items) {
      root = tree.insert(root, item)
      publish.run(item.first_sequence, root)
    }
    original.exec('COMMIT')
  }
  const roots = (db: DatabaseSync) => db.prepare('SELECT * FROM captured_order_roots ORDER BY through_sequence').all()
  const originalNodes = inline.nodes(), originalRoots = roots(inline.db)
  expect(nodes()).toEqual(originalNodes)
  const stats = async (db: DatabaseSync, file: string) => {
    const pages = db.prepare(`SELECT sum(pgsize) AS bytes, sum(payload) AS payload, sum(unused) AS unused
      FROM dbstat WHERE name IN ('captured_order_tree_nodes','captured_order_tree_session')`).get()!
    const keys = db.prepare('SELECT count(*) AS nodes, sum(octet_length(record_id)) AS keys FROM captured_order_tree_nodes').get()!
    return { fileBytes: (await stat(file)).size, bytes: Number(pages.bytes), payload: Number(pages.payload), unused: Number(pages.unused),
      nodes: Number(keys.nodes), keys: Number(keys.keys) }
  }
  const pass = () => {
    const bits = new Uint8Array(1024)
    let cursor: number | null = null, scanned = 0, shortened = 0, savedBytes = 0
    for (;;) {
      const result = batch(cursor, bits, 512)
      scanned += result.scanned
      shortened += result.shortened
      savedBytes += result.savedBytes
      if (result.done) return { scanned, shortened, savedBytes }
      cursor = result.throughNodeId
    }
  }
  const before = await stats(db, file)
  expect(await stats(inline.db, control)).toEqual(before)
  const result = pass(), after = await stats(db, file)
  expect(result.scanned).toBe(before.nodes)
  expect(after.nodes).toBe(before.nodes)
  expect(result.savedBytes).toBe(before.keys - after.keys)
  expect(after.keys).toBeLessThan(before.keys / 3)
  expect(after.payload).toBeLessThan(before.payload)
  expect(after.bytes).toBeLessThanOrEqual(before.bytes)
  const writes = () => db.prepare('SELECT total_changes() AS writes').get()!.writes
  const changed = writes()
  expect(pass()).toEqual({ scanned: before.nodes, shortened: 0, savedBytes: 0 })
  expect(writes()).toBe(changed)
  // A smaller payload can leave free bytes inside the very same pages.
  // Measure offline compaction separately, on both private files.
  const mixed = nodes()
  inline.db.exec('VACUUM')
  db.exec('VACUUM')
  const compactInline = await stats(inline.db, control), compactMixed = await stats(db, file)
  Object.assign(task.meta, { before, result, after, compactInline, compactMixed })
  expect(compactMixed.fileBytes).toBeLessThan(compactInline.fileBytes)
  expect(compactMixed.bytes).toBeLessThan(compactInline.bytes)
  expect(inline.nodes()).toEqual(originalNodes)
  expect(nodes()).toEqual(mixed)
  const verify = (path: string) => {
    const reopened = new DatabaseSync(path, { readOnly: true })
    try {
      const reader = new CapturedOrderTree(reopened, session, epoch), cuts = roots(reopened)
      expect(cuts).toEqual(originalRoots)
      for (const [i, cut] of cuts.entries())
        expect([...reader.tail(Number(cut.root_id), '')]).toEqual(items.slice(0, i + 1).reverse())
    } finally { reopened.close() }
  }
  verify(control)
  verify(file)
  let cursor: number | null = null, expanded = 0
  for (;;) {
    db.exec('BEGIN IMMEDIATE')
    const batch = expandCapturedOrderReferences(db, cursor, 512)
    db.exec('COMMIT')
    expanded += batch.expanded
    if (batch.done) break
    cursor = batch.throughNodeId
  }
  expect(expanded).toBe(result.shortened)
  expect(nodes()).toEqual(originalNodes)
  verify(file)
})
