import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError } from '@agentmux/core'

export const CONTEXT_STORAGE_APPLICATION_ID = 0x414d5543
export const CONTEXT_STORAGE_SCHEMA_VERSION = 1
export const identityPath = (path: string) => path + '.sqlite-identity'

function unconfirmed(issue = 'The original User Context database or identity is unconfirmed.'): never {
  throw new AgentMuxError(issue + ' Preserve the database and restore its matching identity before reopening it.', 'CONTROL_UNAVAILABLE')
}

export function readIdentity(file: string) {
  const entry = lstatSync(file, { throwIfNoEntry: false })
  if (!entry) return null
  if (!entry.isFile()) unconfirmed('The original User Context identity is not a regular file.')
  const value = readFileSync(file, 'utf8').trim()
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) unconfirmed('The original User Context identity is unreadable.')
  return value
}

function fileIdentity(path: string) {
  const { dev, ino } = statSync(path, { bigint: true })
  return `${dev}:${ino}`
}

type ContextIdentity = { kind: 'empty' | 'legacy' } | { kind: 'creating'; incarnation: string; file: string } |
  { kind: 'ready'; incarnation: string }

/** Inspect the SQLite cut itself. No number of empty business tables proves first creation. */
export function contextIdentity(db: DatabaseSync): ContextIdentity {
  const application = db.prepare('PRAGMA application_id').get()?.application_id
  const version = db.prepare('PRAGMA user_version').get()?.user_version
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name))
  const legacy = tables.has('channels') && tables.has('subscriptions') && !tables.has('context_identity')
  if (tables.has('context_creation')) {
    if (application !== CONTEXT_STORAGE_APPLICATION_ID || version !== 0) unconfirmed()
    const [row, extra] = db.prepare('SELECT incarnation, file, origin FROM context_creation LIMIT 2').all()
    if (extra || typeof row?.incarnation !== 'string' || !/^[0-9a-f]{32}$/u.test(row.incarnation) || typeof row.file !== 'string') unconfirmed()
    if (row.origin === 'legacy') {
      if (!legacy) unconfirmed()
    } else if (row.origin !== 'empty' || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1 OFFSET 1').get()) unconfirmed()
    return { kind: 'creating', incarnation: row.incarnation, file: row.file }
  }
  if (application === 0 && version === 0 && !tables.has('context_identity')) {
    if (!db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) return { kind: 'empty' }
    if (legacy) return { kind: 'legacy' }
  }
  if (application !== CONTEXT_STORAGE_APPLICATION_ID || version !== CONTEXT_STORAGE_SCHEMA_VERSION ||
      !tables.has('context_identity') || !tables.has('channels') || !tables.has('subscriptions')) unconfirmed()
  const [row, extra] = db.prepare('SELECT incarnation FROM context_identity LIMIT 2').all()
  if (extra || typeof row?.incarnation !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(row.incarnation)) unconfirmed()
  return { kind: 'ready', incarnation: row.incarnation }
}

export function publishIdentity(path: string, incarnation: string) {
  const target = identityPath(path)
  const existing = readIdentity(target)
  if (existing !== null && existing !== incarnation) unconfirmed()
  // Only this creation's staging name belongs to us. Never adopt its bytes.
  const temporary = `${target}.${incarnation}.creating`
  rmSync(temporary, { force: true })
  if (existing === null) {
    writeFileSync(temporary, incarnation + '\n', { mode: 0o600, flag: 'wx', flush: true })
    try { linkSync(temporary, target) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') unconfirmed('Another User Context identity was published.')
      throw error
    }
    rmSync(temporary)
  }
  // A prior process may have published the name but not confirmed the directory.
  const directory = openSync(dirname(target), 'r')
  try { fsyncSync(directory) } finally { closeSync(directory) }
}

/** The caller commits the final identity and business schema together. */
export function beginContextSchema(db: DatabaseSync, path: string) {
  db.exec('BEGIN')
  let state = contextIdentity(db)
  const persistent = path !== ':memory:'
  if (persistent && (state.kind === 'empty' || state.kind === 'legacy')) {
    if (readIdentity(identityPath(path)) !== null) unconfirmed()
    // Record the first identity before publication, including on legacy migration.
    // A copied cut cannot resume. Older readers reject this application id
    // without a context_identity.
    db.exec(`PRAGMA application_id = ${CONTEXT_STORAGE_APPLICATION_ID};
      CREATE TABLE context_creation (incarnation TEXT NOT NULL, file TEXT NOT NULL, origin TEXT NOT NULL)`)
    db.prepare('INSERT INTO context_creation VALUES (?,?,?)').run(randomUUID().replaceAll('-', ''), fileIdentity(path), state.kind)
    db.exec('COMMIT; BEGIN IMMEDIATE')
    state = contextIdentity(db)
  }
  const saved = persistent ? readIdentity(identityPath(path)) : null
  if (state.kind === 'ready') {
    if (saved === null) unconfirmed('The initialized User Context database is missing its identity file.')
    if (saved !== state.incarnation) unconfirmed('The User Context database and identity file disagree.')
    return
  }
  if (state.kind === 'creating') {
    if (state.file !== fileIdentity(path) || saved !== null && saved !== state.incarnation) unconfirmed()
    db.exec('DROP TABLE context_creation')
  } else if (persistent) unconfirmed()
  const incarnation = state.kind === 'creating' ? state.incarnation : randomUUID().replaceAll('-', '')
  db.exec(`PRAGMA application_id = ${CONTEXT_STORAGE_APPLICATION_ID};
    PRAGMA user_version = ${CONTEXT_STORAGE_SCHEMA_VERSION};
    CREATE TABLE context_identity (incarnation TEXT NOT NULL)`)
  db.prepare('INSERT INTO context_identity VALUES (?)').run(incarnation)
  return persistent ? incarnation : undefined
}
