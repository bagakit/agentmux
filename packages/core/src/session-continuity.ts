import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, type Stats } from 'node:fs'
import { lstat, mkdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { durableWriteFile } from './durable-write.js'
import { AgentMuxError } from './errors.js'
import { immutableIdentityFile, readProtectedIdentityFile } from './immutable-identity-file.js'
import { syncDatabasePath } from './sqlite-commit-confirmation.js'
import { mintObjectId } from './object-id.js'

/** One lineage per approved restore. The revision counts changes of lifecycle
 * ownership, not UI observations, derived indexes or captured output bytes. */
export type SessionFrontier = {
  incarnation: string
  runtimeId: string | null
  branch: string
  revision: number
  preparing?: true
}

// Lookup must survive losing the entire profile, including its signer, lock,
// recovery manifest and both local identity markers. Neither a Runtime nor an
// inode can serve as the key. Isolated snapshots have no live logical name.
export function managedSessionPath(path: string): boolean {
  return basename(path) === 'agent-sessions.json' || basename(path) === 'agent-sessions.sqlite'
}

function witnessForProfile(profile: string): string {
  const key = createHash('sha256').update(basename(profile)).digest('hex')
  return join(dirname(profile), '.agentmux-session-owners-' + (process.getuid?.() ?? 'user'), key + '.json')
}

function witnessLocation(path: string): { file: string; alias?: string; target?: string } | null {
  if (!managedSessionPath(path)) return null
  const profile = dirname(resolve(path))
  const entry = lstatSync(profile, { throwIfNoEntry: false })
  const logical = witnessForProfile(profile)
  // Parent aliases already resolve to the same sibling. An extra alias of the
  // profile itself follows the enrolled original. Replacing an enrolled
  // directory with a link must never hide the witness at its original name.
  if (!entry?.isSymbolicLink()) return { file: logical }
  const file = witnessForProfile(realpathSync.native(profile))
  const target = 'alias-' + createHash('sha256').update(file).digest('hex')
  const reference = lstatSync(logical, { throwIfNoEntry: false })
  if (reference && (!reference.isFile() || reference.size !== target.length || readFileSync(logical, 'utf8') !== target))
    unavailable('profile was redirected after enrollment')
  return { file, alias: logical, target }
}

export function sessionWitnessPath(path: string): string | null {
  return witnessLocation(path)?.file ?? null
}

async function ensureOwnerDirectory(file: string): Promise<void> {
  const created = await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  checkDirectory(await lstat(dirname(file)))
  if (created) await syncDatabasePath(dirname(created))
}

function checkDirectory(entry: Stats): void {
  if (!entry.isDirectory() || (entry.mode & 0o077) !== 0 || (process.getuid && entry.uid !== process.getuid()))
    unavailable('has an unprotected lifecycle directory')
}

function unavailable(detail: string): never {
  throw new AgentMuxError('The original Session database ' + detail +
    '. Keep the profile and original Runs. Inspect the original backup before restoring this Store.',
    'AGENT_SESSION_STORE_UNAVAILABLE')
}

function checked(value: unknown): SessionFrontier {
  const item = value as SessionFrontier
  const id = (s: unknown) => typeof s === 'string' && /^[A-Za-z0-9_:-]{1,256}$/u.test(s)
  if (!item || !id(item.incarnation) || !id(item.branch) || (item.runtimeId !== null && !id(item.runtimeId)) ||
    !Number.isSafeInteger(item.revision) || item.revision < 0 ||
    (item.preparing !== undefined && (item.preparing !== true || item.revision !== 0))) unavailable('has an unreadable lifecycle record')
  return { incarnation: item.incarnation, runtimeId: item.runtimeId, branch: item.branch, revision: item.revision,
    ...(item.preparing ? { preparing: true } : {}) }
}

function decode(raw: string): SessionFrontier {
  let data: unknown
  try { data = JSON.parse(raw) } catch { unavailable('has an unreadable lifecycle record') }
  return checked(data)
}

function missing(error: unknown): null {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  return null
}

export async function readSessionWitness(path: string): Promise<SessionFrontier | null> {
  const file = sessionWitnessPath(path)
  if (!file) return null
  const directory = await lstat(dirname(file)).catch(missing)
  if (!directory) return null
  checkDirectory(directory)
  const raw = await readProtectedIdentityFile(file, 2048)
  return raw === null ? null : decode(raw)
}

export function readSessionWitnessNow(path: string): SessionFrontier | null {
  const file = sessionWitnessPath(path)
  if (!file) return null
  try {
    checkDirectory(lstatSync(dirname(file)))
    const entry = lstatSync(file)
    if (!entry.isFile() || (entry.mode & 0o077) !== 0 || entry.size > 2048) unavailable('has an unprotected lifecycle record')
    return decode(readFileSync(file, 'utf8'))
  } catch (error) { return missing(error) }
}

/** Called under the original Store lock, after the database commit is durable. */
export async function writeSessionWitness(path: string, value: SessionFrontier): Promise<void> {
  const location = witnessLocation(path)
  if (!location) return
  const { file, alias, target } = location
  await ensureOwnerDirectory(file)
  if (alias && target) {
    await ensureOwnerDirectory(alias)
    const bound = await immutableIdentityFile(alias, { create: () => target, parse: bytes => bytes, encode: bytes => bytes })
    if (bound !== target) unavailable('profile link no longer identifies the original Store')
  }
  await durableWriteFile(file, JSON.stringify(checked(value)), { mode: 0o600, requireDirectorySync: true })
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)
}

export function readSessionFrontier(db: DatabaseSync): SessionFrontier | null {
  if (!hasTable(db, 'session_continuity')) return null
  return checked({ ...original(db), ...db.prepare('SELECT branch, revision FROM session_continuity WHERE singleton=1').get() })
}

// SQLite owns the transition in the exact transaction that changes bindings.
// A failed transaction also rolls back its revision. No Session payload scan.
export function installSessionFrontier(db: DatabaseSync, value: SessionFrontier): void {
  db.exec('CREATE TABLE IF NOT EXISTS session_continuity(singleton INTEGER PRIMARY KEY CHECK(singleton=1), branch TEXT NOT NULL, revision INTEGER NOT NULL)')
  db.prepare('INSERT OR REPLACE INTO session_continuity VALUES(1,?,?)').run(value.branch, value.revision)
  for (const table of ['sessions', 'run_bindings', 'native_bindings', 'reservations', 'retired_sessions']) {
    const events = table === 'sessions' ? ['INSERT', 'DELETE'] : ['INSERT', 'UPDATE', 'DELETE']
    for (const event of events) db.exec(`CREATE TRIGGER IF NOT EXISTS lifecycle_${table}_${event}
      AFTER ${event} ON ${table} BEGIN UPDATE session_continuity SET revision=revision+1 WHERE singleton=1; END`)
  }
}

export function assertSessionContinuity(witness: SessionFrontier | null, current: SessionFrontier | null): void {
  if (!witness) return
  if (!current) unavailable('or its lifecycle record is missing from this profile')
  if (current.incarnation !== witness.incarnation || current.branch !== witness.branch ||
      (witness.runtimeId !== null && witness.runtimeId !== current.runtimeId)) unavailable('belongs to a different lifecycle or restored branch')
  if (current.revision < witness.revision) unavailable('predates the last acknowledged lifecycle change')
}

function original(db: DatabaseSync) {
  const address = hasTable(db, 'runtime_address') ? '(SELECT runtime_id FROM runtime_address WHERE singleton=1)' : 'NULL'
  return db.prepare(`SELECT incarnation, ${address} AS runtimeId FROM identity`).get() as Pick<SessionFrontier, 'incarnation' | 'runtimeId'>
}

export function verifySessionDatabase(path: string, witness: SessionFrontier | null, db: DatabaseSync | null): void {
  if (!managedSessionPath(path)) return
  const current = db && readSessionFrontier(db)
  if (current && !witness) unavailable('has lost its independent lifecycle record')
  if (db && witness?.preparing && !current) {
    const prior = original(db)
    if (prior.incarnation === witness.incarnation && prior.runtimeId === witness.runtimeId) return
  }
  assertSessionContinuity(witness, current)
}

// Reserve the original before installing triggers. A crash before the first
// COMMIT can retry this enrollment only on the same pre-upgrade database.
export async function prepareSessionFrontier(path: string, db: DatabaseSync, witness: SessionFrontier | null) {
  if (!managedSessionPath(path) || witness) return witness
  const first = { ...original(db), branch: mintObjectId(), revision: 0, preparing: true as const }
  await writeSessionWitness(path, first)
  return first
}

export function enrollSessionDatabase(db: DatabaseSync, witness: SessionFrontier | null): boolean {
  if (!witness?.preparing || hasTable(db, 'session_continuity')) return false
  installSessionFrontier(db, witness)
  return true
}

/** The optional identity, input-cut and cancellation tables are created lazily. */
export function advanceSessionFrontier(db: DatabaseSync): void {
  if (hasTable(db, 'session_continuity')) db.exec('UPDATE session_continuity SET revision=revision+1 WHERE singleton=1')
}

function unacknowledged(witness: SessionFrontier, db: DatabaseSync): SessionFrontier | null {
  const current = readSessionFrontier(db)
  if (!current) unavailable('has no committed lifecycle record')
  assertSessionContinuity(witness, current)
  return witness.preparing || current.revision !== witness.revision || current.runtimeId !== witness.runtimeId ? current : null
}

export function sessionFrontierAcknowledged(witness: SessionFrontier | null, db: DatabaseSync): boolean {
  return !!witness && !witness.preparing && !unacknowledged(witness, db)
}

export async function acknowledgeSessionDatabase(path: string, db: DatabaseSync, before: SessionFrontier | null): Promise<void> {
  const current = before && unacknowledged(before, db)
  if (current) await writeSessionWitness(path, current)
}
