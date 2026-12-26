import type { DatabaseSync } from 'node:sqlite'
import { cancelledImageReplacement, readPublication } from './publication-cancelled-image.js'

type Format = 'shared-v1' | 'inline'
const operations = 'connector_publication_operation'
const imageProgress = 'connector_publication_image_progress'
const identifier = (name: string) => '"' + name.replaceAll('"', '""') + '"'

function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw new Error('Publication database facts could not be verified.')
}

function tableColumns(db: DatabaseSync, table: string) {
  const columns = db.prepare("SELECT name, hidden FROM pragma_table_xinfo(?, 'main') ORDER BY cid").all(table)
  requireMatch(columns.length && columns.every(c => !c.hidden && String(c.name).toLowerCase() !== 'rowid'))
  return columns.map(c => identifier(String(c.name)))
}

function integrity(db: DatabaseSync) {
  requireMatch(db.prepare('PRAGMA main.integrity_check(1)').get()?.integrity_check === 'ok' &&
    !db.prepare('PRAGMA main.foreign_key_check').get())
}

// All current connector stores are rowid tables. Preserve gaps and SQLite's
// high water marks. Don't interpret arbitrary tables or introduce new rowids.
function layout(source: DatabaseSync) {
  const tables = source.prepare("SELECT name, type, wr FROM pragma_table_list WHERE schema='main' AND name!='sqlite_schema'").all()
  requireMatch(tables.every(t => t.type === 'table' && !t.wr))
  const names = tables.map(t => String(t.name)).sort()
  requireMatch(names.includes(operations) && names.includes('connector_publication_attempt'))
  return names
}

function copyTable(source: DatabaseSync, db: DatabaseSync, name: string, format: Format, checkSpace: () => void) {
  const table = identifier(name)
  const columns = tableColumns(source, name)
  const into = `INSERT INTO main.${table}(rowid,${columns.join(',')})`
  const select = columns.map(field => name === operations && field === '"operation_json"' ? 'coalesce(?,operation_json)' : field)
  const from = `FROM original.${table} NOT INDEXED`
  if (name === operations) {
    const write = db.prepare(`${into} SELECT rowid,${select.join(',')} ${from} WHERE rowid=?`)
    const rows = source.prepare(`SELECT rowid AS id, operation_id, state FROM ${table} NOT INDEXED ORDER BY rowid`)
    rows.setReadBigInts(true)
    let changed = 0
    for (const row of rows.iterate()) {
      // Read eligibility from the unchanged database. Attempt records may be
      // later in the copy, and the first image may already be shared on disk.
      const value = row.state === 'cancelled' ? cancelledImageReplacement(source, String(row.operation_id), format) : undefined
      checkSpace()
      requireMatch(write.run(value ?? null, row.id!).changes === 1)
      if (value !== undefined) changed++
    }
    return changed
  }
  // Keep credentials, unrecognised columns and binary values entirely in SQLite.
  const write = db.prepare(`${into} SELECT rowid,${select.join(',')} ${from} WHERE rowid BETWEEN ? AND ? ORDER BY rowid`)
  const ids = source.prepare(`SELECT rowid AS id FROM ${table} NOT INDEXED ORDER BY rowid`)
  ids.setReadBigInts(true)
  let first: bigint | undefined, last = 0n, count = 0
  const flush = () => {
    checkSpace()
    requireMatch(write.run(first!, last).changes === count)
    first = undefined
    count = 0
  }
  for (const row of ids.iterate()) {
    last = row.id as bigint
    first ??= last
    if (++count === 512) flush()
  }
  if (count) flush()
  return 0
}

/** Both handles refer to a clean offline input. Only db.main is writable.
 * Build indexes on empty tables so index sorting never stages another database. */
export function copyPublicationStorage(source: DatabaseSync, db: DatabaseSync, format: Format, checkSpace: () => void) {
  integrity(source)
  const tables = layout(source)
  const definitions = source.prepare(`SELECT type, sql FROM sqlite_schema
    WHERE sql IS NOT NULL AND name!='sqlite_sequence' ORDER BY type DESC, rowid`).all()
  for (const definition of definitions) {
    requireMatch(definition.type === 'table' || definition.type === 'index')
    db.exec(String(definition.sql))
  }
  let changed = 0
  for (const table of tables) {
    if (table === 'sqlite_sequence') continue
    changed += copyTable(source, db, table, format, checkSpace)
  }
  // A downgrade expands old rows behind this cursor. Only reset the derived
  // maintenance position in the candidate, never the delivery frontier.
  if (format === 'inline' && tables.includes(imageProgress))
    db.exec(`UPDATE main.${imageProgress} SET ordinal=0 WHERE id=1`)
  if (tables.includes('sqlite_sequence')) db.exec(`DELETE FROM main.sqlite_sequence;
    INSERT INTO main.sqlite_sequence(rowid,name,seq) SELECT rowid,name,seq FROM original.sqlite_sequence`)
  return changed
}

function verifyImages(source: DatabaseSync, db: DatabaseSync, format: Format, changed: number) {
  let differences = 0, shared = 0
  const rows = db.prepare(`SELECT a.operation_id, a.state,
      CAST(a.operation_json AS BLOB) AS before, CAST(b.operation_json AS BLOB) AS after
    FROM original.${operations} a JOIN main.${operations} b ON a.rowid=b.rowid
    WHERE a.state='cancelled' OR a.operation_json IS NOT b.operation_json
      OR instr(a.operation_json, '"cancelledImageV1"')>0 OR instr(b.operation_json, '"cancelledImageV1"')>0`)
  for (const row of rows.iterate()) {
    requireMatch(row.before instanceof Uint8Array && row.after instanceof Uint8Array)
    const before = Buffer.from(row.before), after = Buffer.from(row.after)
    const a = before.toString(), b = after.toString()
    requireMatch(Buffer.from(a).equals(before) && Buffer.from(b).equals(after))
    const link = (raw: string) => Object.hasOwn(JSON.parse(raw), 'cancelledImageV1')
    const previous = link(a), current = link(b)
    if (current) {
      requireMatch(format === 'shared-v1' && row.state === 'cancelled')
      // Check each reverse transformation with the actual candidate reader and
      // attempt history without materialising a second, expanded database.
      const inline = cancelledImageReplacement(db, String(row.operation_id), 'inline')
      requireMatch(inline !== undefined && (previous ? a === b : inline === a))
      shared++
    }
    if (a === b) continue
    requireMatch(row.state === 'cancelled' && current !== previous)
    if (previous) requireMatch(format === 'inline' && JSON.stringify(readPublication(source, a, 'cancelled')) === b)
    differences++
  }
  requireMatch(differences === changed)
  return shared
}

export function verifyPublicationStorage(source: DatabaseSync, db: DatabaseSync, format: Format, changed: number) {
  integrity(db)
  const schema = 'SELECT type,name,tbl_name,CAST(sql AS BLOB) FROM '
  for (const [a, b] of [['main', 'original'], ['original', 'main']]) {
    requireMatch(!db.prepare(`${schema}${a}.sqlite_schema EXCEPT ${schema}${b}.sqlite_schema LIMIT 1`).get())
  }
  let records = 0
  for (const name of layout(source)) {
    const table = identifier(name)
    const count = db.prepare(`SELECT count(*) AS n FROM main.${table}`).get()!.n
    requireMatch(count === source.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n)
    records += Number(count)
    const equal = tableColumns(source, name).map(c => {
      if (name === imageProgress && format === 'inline' && c === '"ordinal"')
        return `b.ordinal IS (CASE WHEN a.id=1 THEN 0 ELSE a.ordinal END)`
      if (name === operations && c === '"operation_json"') return `typeof(a.${c})='text' AND typeof(b.${c})='text'`
      return `typeof(a.${c})=typeof(b.${c}) AND a.${c} COLLATE BINARY IS b.${c}`
    })
    requireMatch(!db.prepare(`SELECT 1 FROM original.${table} a NOT INDEXED LEFT JOIN main.${table} b
      ON a.rowid=b.rowid WHERE b.rowid IS NULL OR NOT (${equal.join(' AND ')}) LIMIT 1`).get())
  }
  return { records, shared: verifyImages(source, db, format, changed) }
}
