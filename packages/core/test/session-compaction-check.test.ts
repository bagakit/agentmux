import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { verifyCompactedSession } from '../src/session-compaction-check.js'

let root: string
let original: string
let candidate: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'agentmux-compact-check-'))
  original = join(root, 'source.sqlite')
  candidate = join(root, 'candidate.sqlite')
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

function withDatabase(path: string, readOnly: boolean, run: (db: DatabaseSync) => void) {
  const db = new DatabaseSync(path, { readOnly })
  try { run(db) } finally { db.close() }
}

function seed(extra = '') {
  withDatabase(original, false, db => {
    db.function('observe', { deterministic: true }, value => value)
    db.exec(`PRAGMA application_id=0x414d5353;
      PRAGMA user_version=2;
      BEGIN;
      CREATE TABLE identity (incarnation TEXT NOT NULL, original_hash TEXT);
      INSERT INTO identity VALUES ('original', NULL);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, json TEXT NOT NULL);
      INSERT INTO sessions(rowid,id,json) VALUES (4,'first','{}'),(9,'last','{}');
      CREATE INDEX by_json ON sessions(json);
      CREATE TABLE history (id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT REFERENCES sessions(id),
        data, version INTEGER CHECK(version > 0));
      INSERT INTO history VALUES (1,'first',CAST(x'ff' AS TEXT),9223372036854775806),
        (2,'first',CAST(x'610062' AS TEXT),2),(3,'first',x'ff',3),(4,'first',1.0,4);
      CREATE TABLE "a""table" ("rowid" TEXT, data BLOB);
      INSERT INTO "a""table" VALUES ('shadow',x'ff');
      CREATE TABLE frames (session TEXT, seq INTEGER, bytes BLOB,
        PRIMARY KEY(seq DESC,session COLLATE NOCASE ASC)) WITHOUT ROWID;
      INSERT INTO frames VALUES ('A',1,x'01'),('b',1,x'02'),('A',2,x'ff');
      ${extra}
      COMMIT`)
  })
}

function vacuum(mode = 'INCREMENTAL') {
  withDatabase(original, true, db => {
    db.function('observe', { deterministic: true }, value => value)
    db.exec(`PRAGMA auto_vacuum=${mode}`)
    db.prepare('VACUUM INTO ?').run(candidate)
  })
}

function compact(extra = '', mode = 'INCREMENTAL') {
  seed(extra)
  vacuum(mode)
}

function damageIndex(path: string) {
  let offset = 0
  withDatabase(path, true, db => {
    const page = db.prepare("SELECT rootpage FROM sqlite_schema WHERE name='by_json'").get()!.rootpage
    const size = db.prepare('PRAGMA page_size').get()!.page_size
    offset = (Number(page) - 1) * Number(size)
  })
  // Only the isolated index leaf is altered. Keep its first key ordered and the same size.
  const bytes = readFileSync(path)
  expect(bytes[offset]).toBe(0x0a)
  const first = offset + bytes.readUInt16BE(offset + 8)
  const key = bytes.indexOf('{}', first)
  expect(key).toBeGreaterThanOrEqual(first)
  bytes.write('[]', key)
  writeFileSync(path, bytes)
  withDatabase(path, true, db => {
    expect(db.prepare('PRAGMA quick_check').get()?.quick_check).toBe('ok')
    expect(db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check).toContain('by_json')
  })
}

function verify(observe?: (seq: number) => void) {
  withDatabase(original, true, source => withDatabase(candidate, true, copy => {
    source.function('observe', { deterministic: true }, value => { observe?.(Number(value)); return value })
    copy.function('observe', { deterministic: true }, value => value)
    copy.exec('PRAGMA reverse_unordered_selects=ON')
    verifyCompactedSession(source, copy)
  }))
}

describe('offline Session compaction verification', () => {
  it('accepts an independent read-only VACUUM INTO copy, including noncontiguous rowids and raw TEXT', () => {
    compact()
    verify()
  })

  it('rejects an otherwise identical copy without incremental reclaim', () => {
    compact('', 'NONE')
    expect(() => verify()).toThrow('format')
  })

  it('rejects different database encodings before comparing text bytes', () => {
    for (const [path, encoding] of [[original, 'UTF-8'], [candidate, 'UTF-16le']] as const) {
      withDatabase(path, false, db => db.exec(`PRAGMA encoding='${encoding}'; PRAGMA auto_vacuum=INCREMENTAL;
        PRAGMA application_id=0x414d5353; PRAGMA user_version=2;
        CREATE TABLE identity(incarnation TEXT); INSERT INTO identity VALUES ('original');`))
    }
    expect(() => verify()).toThrow('format')
  })

  it('requires a known incarnation even when both copies lack one', () => {
    compact('DELETE FROM identity;')
    expect(() => verify()).toThrow('incarnation')
  })

  it('detects damaged index keys even with matching tables and a successful quick check', () => {
    compact()
    damageIndex(candidate)
    expect(() => verify()).toThrow('integrity')
  })

  it('rejects a damaged source index even when the candidate index was rebuilt', () => {
    seed()
    damageIndex(original)
    const before = readFileSync(original)
    const stamp = statSync(original, { bigint: true }).mtimeNs
    vacuum()
    // Some SQLite builds copy index keys during VACUUM. Force a healthy copy in either case.
    withDatabase(candidate, false, db => db.exec('REINDEX by_json'))
    withDatabase(candidate, true, db => expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok'))
    expect(() => verify()).toThrow('source integrity')
    expect(statSync(original, { bigint: true }).mtimeNs).toBe(stamp)
    expect(readFileSync(original).equals(before)).toBe(true)
  })

  it('detects changed values even when SQLite omits CHECK constraints on a read-only connection', () => {
    compact()
    withDatabase(candidate, false, db => db.exec('PRAGMA ignore_check_constraints=ON; UPDATE history SET version=0'))
    expect(() => verify()).toThrow(/integrity|records/u)
  })

  it.each([
    ['application ID', 'PRAGMA application_id=123', 'format'],
    ['version', 'PRAGMA user_version=3', 'format'],
    ['original identity', "UPDATE identity SET incarnation='another'", 'incarnation'],
    ['ambiguous identity', 'INSERT INTO identity SELECT * FROM identity', 'incarnation'],
    ['index definition', 'DROP INDEX by_json; CREATE INDEX by_json ON sessions(json DESC)', 'schema'],
    ['extra empty table', 'CREATE TABLE hidden(data)', 'schema'],
    ['broken reference', "PRAGMA foreign_keys=OFF; UPDATE history SET owner='missing'", 'integrity'],
    ['missing tail', "DELETE FROM sessions WHERE id='last'", 'records'],
    ['extra tail', "INSERT INTO sessions VALUES('extra','{}')", 'records'],
    ['changed rowid', "UPDATE sessions SET rowid=10 WHERE id='last'", 'records'],
    ['shadowed rowid', 'UPDATE "a""table" SET _rowid_=8', 'records'],
    ['sequence', 'UPDATE sqlite_sequence SET seq=100', 'records'],
    ['invalid UTF-8', "UPDATE history SET data=CAST(x'fe' AS TEXT) WHERE id=1", 'records'],
    ['text after NUL', "UPDATE history SET data=CAST(x'610063' AS TEXT) WHERE id=2", 'records'],
    ['BLOB to TEXT', "UPDATE history SET data=CAST(x'ff' AS TEXT) WHERE id=3", 'records'],
    ['REAL to INTEGER', 'UPDATE history SET data=1 WHERE id=4', 'records'],
    ['large INTEGER', 'UPDATE history SET version=9223372036854775807 WHERE id=1', 'records'],
    ['WITHOUT ROWID tail', "UPDATE frames SET bytes=x'03' WHERE session='b'", 'records']
  ])('rejects %s changes without exposing the private record', (_label, change, stage) => {
    compact()
    withDatabase(candidate, false, db => db.exec(change))
    expect(() => verify()).toThrow(new Error(`The compacted Session database failed the ${stage} check.`))
  })

  it.each([16, 2048])('stops the original scan at the first mismatch with %i later records', count => {
    compact(`CREATE TABLE measured (seq INTEGER, session TEXT, data INTEGER, observed AS (observe(data)),
        PRIMARY KEY(seq DESC,session COLLATE NOCASE ASC)) WITHOUT ROWID;
      WITH RECURSIVE input(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM input WHERE n<${count})
      INSERT INTO measured SELECT n, 'owner', n FROM input;`)
    withDatabase(candidate, false, db => {
      db.function('observe', { deterministic: true }, value => value)
      db.prepare('UPDATE measured SET data=-1 WHERE seq=?').run(count)
    })
    const seen = new Set<number>()
    expect(() => verify(seq => seen.add(seq))).toThrow('records')
    expect([...seen]).toEqual([count])
  })
})
