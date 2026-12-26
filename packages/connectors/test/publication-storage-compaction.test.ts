import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { publicationPartKey } from '../src/publication-content.js'
import { publicationImage } from '../src/publication-resource.js'
import { preparePublicationCompaction } from '../src/publication-storage-compaction.js'
import { PublicationStore, type PublicationBoundary } from '../src/publication-store.js'
import { publicationPage } from './fixtures/publication-page.js'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function scratch(copy?: string) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'amux-media-'))
  roots.push(root)
  chmodSync(root, 0o700)
  const source = join(root, 'source.sqlite')
  if (copy) {
    copyFileSync(copy, source)
    chmodSync(source, 0o600)
  }
  return { root, source, output: join(root, 'verified.sqlite') }
}

function stamp(path: string) {
  const { dev, ino, mode, size, mtimeNs, ctimeNs } = statSync(path, { bigint: true })
  return { dev, ino, mode, size, mtimeNs, ctimeNs, digest: createHash('sha256').update(readFileSync(path)).digest('hex') }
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

function retained(db: DatabaseSync) {
  return {
    format: ['journal_mode', 'user_version', 'application_id'].map(field => db.prepare('PRAGMA ' + field).get()),
    schema: db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all(),
    sequences: db.prepare('SELECT rowid,* FROM sqlite_sequence ORDER BY rowid').all(),
    notes: db.prepare(`SELECT rowid,typeof(note),hex(note),typeof(content),hex(content),typeof(position),CAST(position AS TEXT)
      FROM notes ORDER BY rowid`).all(),
    operations: db.prepare(`SELECT ordinal,operation_id,projection_id,source_revision,fragment_ordinal,binding_id,binding_revision,state
      FROM connector_publication_operation ORDER BY ordinal`).all(),
    attempts: db.prepare('SELECT rowid,* FROM connector_publication_attempt ORDER BY rowid').all(),
    frontier: db.prepare('SELECT rowid,* FROM connector_publication_frontier ORDER BY rowid').all(),
    decisions: db.prepare('SELECT rowid,* FROM connector_publication_decision ORDER BY rowid').all(),
  }
}

function links(db: DatabaseSync) {
  return db.prepare(`SELECT operation_id,json_extract(operation_json,'$.cancelledImageV1') AS original
    FROM connector_publication_operation WHERE json_type(operation_json,'$.cancelledImageV1') IS NOT NULL ORDER BY ordinal`).all()
}

function fixture() {
  const files = scratch(), db = new DatabaseSync(files.source)
  try {
    chmodSync(files.source, 0o600)
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA user_version=17; PRAGMA application_id=42')
    const store = new PublicationStore(db), bytes = randomBytes(128 * 1024)
    const ids = Array.from({ length: 7 }, (_, i) => cancel(store, bytes, i + 1))
    // Keep one modern link, restore the historical inline form for all later rows.
    for (const id of ids.slice(2)) expect(store.rewriteCancelledImage(id, 'inline')).toBe(true)
    expect(links(db)).toEqual([{ operation_id: ids[1], original: ids[0] }])
    db.prepare('INSERT INTO connector_publication_attempt(operation_id,attempt,receipt_json) VALUES (?,1,?)')
      .run(ids.at(-1)!, '{"state":"unknown"}')
    db.exec(`CREATE TABLE notes(note TEXT,content BLOB,position INTEGER);
      INSERT INTO notes(rowid,note,content,position) VALUES (2,'prefix'||char(0)||'tail',X'0011FF',9007199254740993),(99,NULL,X'',-1);
      CREATE INDEX notes_position ON notes(position) WHERE note IS NOT NULL;
      UPDATE sqlite_sequence SET seq=80001 WHERE name='connector_publication_operation'`)
    const operations = store.list(boundary)
    expect(operations.map(op => op.operationId)).toEqual(ids)
    return { ...files, ids, operations, facts: retained(db) }
  } finally { db.close() }
}

function verifyReopen(path: string, initial: ReturnType<typeof fixture>, sharedIds: string[]) {
  const db = new DatabaseSync(path)
  try {
    // Check the actual file before opening a Store can recreate any missing schema.
    expect(retained(db)).toEqual(initial.facts)
    expect(links(db)).toEqual(sharedIds.map(operation_id => ({ operation_id, original: initial.ids[0] })))
    const rows = db.prepare('SELECT operation_id,operation_json FROM connector_publication_operation ORDER BY ordinal').all()
    for (const [i, op] of initial.operations.entries()) {
      expect(rows[i]!.operation_id).toBe(op.operationId)
      if (!sharedIds.includes(op.operationId)) expect(rows[i]!.operation_json).toBe(JSON.stringify(op))
    }
    const store = new PublicationStore(db)
    expect(store.list(boundary)).toEqual(initial.operations)
    expect(store.next(boundary)).toBeNull()
  } finally { db.close() }
}

it('fits the verified candidate below the original size and restores all inline bytes before downgrade', () => {
  const original = fixture(), before = stamp(original.source)
  const limit = 1024 * 1024
  expect(Number(before.size)).toBeGreaterThan(limit)
  const compact = preparePublicationCompaction(original.root, 'shared-v1', { maxCandidateBytes: limit })
  expect(stamp(original.source)).toEqual(before)
  expect(readdirSync(original.root).sort()).toEqual(['source.sqlite', 'verified.sqlite'])
  expect(compact).toMatchObject({ changed: 4, shared: 5, inputAllocation: statSync(original.source).blocks * 512,
    outputAllocation: statSync(original.output).blocks * 512 })
  expect(compact.records).toBeGreaterThan(original.operations.length)
  expect(compact.outputAllocation).toBeLessThan(compact.inputAllocation)
  expect(statSync(original.output).size).toBeLessThanOrEqual(limit)
  expect(statSync(original.output).mode & 0o777).toBe(0o600)
  verifyReopen(original.output, original, original.ids.slice(1, -1))

  const rollback = scratch(original.output), shared = stamp(rollback.source)
  // The compact form fits this budget, the full inline form cannot.
  expect(() => preparePublicationCompaction(rollback.root, 'inline', { maxCandidateBytes: limit })).toThrow()
  expect(readdirSync(rollback.root)).toEqual(['source.sqlite'])
  expect(stamp(rollback.source)).toEqual(shared)
  const expanded = preparePublicationCompaction(rollback.root, 'inline')
  expect(stamp(rollback.source)).toEqual(shared)
  expect(expanded).toMatchObject({ changed: 5, shared: 0, records: compact.records })
  expect(expanded.outputAllocation).toBeGreaterThan(expanded.inputAllocation)
  verifyReopen(rollback.output, original, [])
})

it('leaves only the same input after running out of candidate space and refuses an already compacted copy', () => {
  const files = fixture(), before = stamp(files.source)
  expect(() => preparePublicationCompaction(files.root, 'shared-v1', { maxCandidateBytes: 128 * 1024 })).toThrow()
  expect(readdirSync(files.root)).toEqual(['source.sqlite'])
  expect(stamp(files.source)).toEqual(before)
  expect(preparePublicationCompaction(files.root, 'shared-v1').changed).toBe(4)
  const retry = scratch(files.output), compacted = stamp(retry.source)
  expect(() => preparePublicationCompaction(retry.root, 'shared-v1')).toThrow()
  expect(readdirSync(retry.root)).toEqual(['source.sqlite'])
  expect(stamp(retry.source)).toEqual(compacted)
})

it('never consumes an input with a WAL or overwrites an existing output', () => {
  const files = fixture()
  for (const name of ['source.sqlite-wal', 'verified.sqlite']) {
    const { root, source } = scratch(files.source), other = join(root, name)
    writeFileSync(other, 'retained by the original owner', { mode: 0o600 })
    const before = stamp(source), untouched = stamp(other)
    expect(() => preparePublicationCompaction(root, 'shared-v1')).toThrow()
    expect(readdirSync(root).sort()).toEqual(['source.sqlite', name])
    expect(stamp(source)).toEqual(before)
    expect(stamp(other)).toEqual(untouched)
  }
})

it.each(['missing original', 'unstable number'])('rejects an existing link with %s and retains the input', reason => {
  const files = fixture()
  const db = new DatabaseSync(files.source)
  try {
    const update = reason === 'missing original'
      ? "json_set(operation_json, '$.cancelledImageV1', 'unavailable')"
      : "substr(operation_json,1,length(operation_json)-1)||',\"unknown\":9007199254740993}'"
    expect(db.prepare(`UPDATE connector_publication_operation SET operation_json=${update} WHERE operation_id=?`)
      .run(files.ids[1]!).changes).toBe(1)
  } finally { db.close() }
  const before = stamp(files.source)
  for (const format of ['shared-v1', 'inline'] as const) {
    expect(() => preparePublicationCompaction(files.root, format)).toThrow()
    expect(readdirSync(files.root)).toEqual(['source.sqlite'])
    expect(stamp(files.source)).toEqual(before)
  }
})
