import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { isUint8Array } from 'node:util/types'

function check(stage: string, matches: () => boolean): void {
  try {
    if (matches()) return
  } catch {
    // SQLite diagnostics can include private schema text and values.
  }
  throw new Error(`The compacted Session database failed the ${stage} check.`)
}

function cursor(db: DatabaseSync, sql: string) {
  const statement = db.prepare(sql)
  statement.setReadBigInts(true)
  statement.setReturnArrays(true)
  // Node's declarations only describe the default object mode.
  return statement.iterate() as unknown as NodeJS.Iterator<SQLOutputValue[]>
}

function sameRows(source: DatabaseSync, candidate: DatabaseSync, sql: string): boolean {
  const before = cursor(source, sql)
  const after = cursor(candidate, sql)
  try {
    for (;;) {
      const left = before.next()
      const right = after.next()
      if (left.done || right.done) return left.done === right.done
      for (let i = 0; i < left.value.length; i++) {
        const a = left.value[i], b = right.value[i]
        if (Object.is(a, b)) continue
        if (!isUint8Array(a) || !isUint8Array(b) || Buffer.compare(a, b) !== 0) return false
      }
    }
  } finally {
    before.return?.()
    after.return?.()
  }
}

function identifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

function tableScan(db: DatabaseSync, table: string, withoutRowid: boolean): string {
  const columns = db.prepare("SELECT name FROM pragma_table_xinfo(?, 'main') ORDER BY cid").all(table)
    .map(column => String(column.name))
  let order: string
  let key = ''
  if (withoutRowid) {
    // Match the actual B-tree order, including mixed directions and PK-specific collations.
    order = db.prepare("SELECT name, coll, [desc] FROM pragma_index_xinfo(?, 'main') WHERE [key] ORDER BY seqno").all(table)
      .map(field => `${identifier(String(field.name))} COLLATE ${identifier(String(field.coll))} ${field.desc ? 'DESC' : 'ASC'}`).join(', ')
  } else {
    const names = new Set(columns.map(name => name.toLowerCase()))
    const rowid = ['rowid', '_rowid_', 'oid'].find(alias => !names.has(alias))
    if (!rowid) throw new Error('The original rowid is inaccessible.')
    order = rowid
    key = `${rowid}, `
  }
  // Preserve invalid UTF and embedded NULs. One type string per row distinguishes TEXT
  // from identical BLOB bytes. INTEGER and REAL keep their native bigint/number values.
  const fields = columns.map(identifier)
  const types = fields.map(field => `typeof(${field})`).join(' || ')
  const values = fields.map(field => `CASE typeof(${field}) WHEN 'text' THEN CAST(${field} AS BLOB) ELSE ${field} END`)
  return `SELECT ${key}${types}, ${values.join(', ')} FROM main.${identifier(table)} NOT INDEXED ORDER BY ${order}`
}

/** Caller holds the original Store lock and supplies the validated source and stable candidate. */
export function verifyCompactedSession(source: DatabaseSync, candidate: DatabaseSync): void {
  check('format', () => {
    if (candidate.prepare('PRAGMA main.auto_vacuum').get()?.auto_vacuum !== 2) return false
    for (const field of ['application_id', 'user_version', 'encoding']) {
      const value = source.prepare(`PRAGMA main.${field}`).get()?.[field]
      if (value === undefined || value !== candidate.prepare(`PRAGMA main.${field}`).get()?.[field]) return false
    }
    return true
  })
  check('incarnation', () => {
    const sql = 'SELECT incarnation FROM main.identity LIMIT 2'
    const original = source.prepare(sql).all()
    const copy = candidate.prepare(sql).all()
    const id = original[0]?.incarnation
    return original.length === 1 && copy.length === 1 && typeof id === 'string' && id.length > 0 && id === copy[0]?.incarnation
  })
  check('integrity', () => candidate.prepare('PRAGMA main.integrity_check(1)').get()?.integrity_check === 'ok' &&
    !candidate.prepare('PRAGMA main.foreign_key_check').get())
  // VACUUM can reassign schema rowids and root pages. Definitions and user rowids must survive.
  check('schema', () => sameRows(source, candidate, `SELECT CAST(type AS BLOB), CAST(name AS BLOB),
    CAST(tbl_name AS BLOB), CAST(sql AS BLOB) FROM main.sqlite_schema ORDER BY type, name, tbl_name`))
  check('records', () => {
    for (const table of source.prepare('PRAGMA main.table_list').iterate()) {
      if (table.name === 'sqlite_schema' || table.type === 'view') continue
      if (table.type !== 'table' || typeof table.name !== 'string') return false
      if (!sameRows(source, candidate, tableScan(source, table.name, table.wr === 1))) return false
    }
    return true
  })
  // A rebuilt index can hide damage to the original even when every table row matches.
  check('source integrity', () => source.prepare('PRAGMA main.integrity_check(1)').get()?.integrity_check === 'ok')
}
