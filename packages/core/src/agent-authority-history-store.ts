import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { parseAuthorityHistory, parseAuthorityHistoryEvent, parseAuthorityHistoryInput,
  type AuthorityHistory, type AuthorityHistoryEvent, type AuthorityHistoryInput } from './agent-authority-history.js'

type Purpose = AuthorityHistoryEvent['purpose']
type Evidence = Omit<AuthorityHistoryEvent, 'observedAt' | 'sequence'>
type Item = { sourceRuntimeId: string | null; fingerprint: string; registeredAt: number | null }
export type AuthorityObservation = Record<Purpose, Item[] | null>
const unavailable: AuthorityObservation = { signer: null, 'mesh-peer': null, 'agent-creation': null, 'agent-message': null }
const columns = "sequence,observedAt,purpose,kind,nullif(source,'') AS sourceRuntimeId,previousFingerprint,fingerprint,registeredAt"

// Keep the journal separate from both the signing material and the live pins.
// Reads and ordinary attestations never initialize a database or an identity.
async function database(path: string, write: boolean) {
  if (write) {
    try { await (await open(path, 'wx', 0o600)).close() }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  }
  const info = await lstat(path).catch(error => { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error })
  if (!info && !write) return null
  if (!info?.isFile() || info.uid !== process.getuid?.() || info.nlink !== 1 || (info.mode & 0o077) !== 0)
    throw new Error('Invalid authority history storage')
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path, { readOnly: !write })
  try {
    db.exec('PRAGMA trusted_schema=OFF')
    if (write) db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        sequence INTEGER PRIMARY KEY, runtime TEXT NOT NULL, observedAt INTEGER NOT NULL,
        purpose TEXT NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL,
        previousFingerprint TEXT, fingerprint TEXT, registeredAt INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS event_page ON events(runtime,sequence);
      CREATE TABLE IF NOT EXISTS latest (
        runtime TEXT NOT NULL, purpose TEXT NOT NULL, source TEXT NOT NULL, sequence INTEGER NOT NULL,
        PRIMARY KEY(runtime,purpose,source)
      ) STRICT;`)
    return db
  } catch (error) { db.close(); throw error }
}

function append(db: DatabaseSync, runtime: string, events: Evidence[]) {
  if (!events.length) return
  const insert = db.prepare(`INSERT INTO events(runtime,observedAt,purpose,source,kind,previousFingerprint,fingerprint,registeredAt)
    VALUES(?,?,?,?,?,?,?,?)`)
  const remember = db.prepare('INSERT OR REPLACE INTO latest(runtime,purpose,source,sequence) VALUES(?,?,?,?)')
  for (const event of events) {
    const row = parseAuthorityHistoryEvent({ ...event, sequence: 1, observedAt: Date.now() })
    const source = row.sourceRuntimeId ?? ''
    const result = insert.run(runtime, row.observedAt, row.purpose, source, row.kind, row.previousFingerprint, row.fingerprint, row.registeredAt)
    remember.run(runtime, row.purpose, source, result.lastInsertRowid)
  }
}

// Only a fully observed purpose can report absence. Comparing one head per
// subject keeps both startup and diagnostics independent of journal length.
function differences(db: DatabaseSync, runtime: string, snapshot: AuthorityObservation) {
  const evidence: Evidence[] = []
  const select = db.prepare(`SELECT ${columns} FROM events WHERE runtime=? AND sequence IN
    (SELECT sequence FROM latest WHERE runtime=? AND purpose=?)`)
  for (const purpose of Object.keys(snapshot) as Purpose[]) {
    const current = snapshot[purpose]
    if (!current) continue
    const previous = new Map(select.all(runtime, runtime, purpose).map(row => {
      const event = parseAuthorityHistoryEvent(row)
      return [event.sourceRuntimeId, event]
    }))
    for (const item of current) {
      const last = previous.get(item.sourceRuntimeId)
      previous.delete(item.sourceRuntimeId)
      if (last?.fingerprint === item.fingerprint && last.registeredAt === item.registeredAt) continue
      evidence.push({ purpose, ...item, kind: !last ? 'observed' : last.fingerprint === null ? 'reappeared' : 'changed',
        previousFingerprint: last?.fingerprint ?? last?.previousFingerprint ?? null })
    }
    for (const last of previous.values()) if (last.fingerprint !== null) {
      evidence.push({ purpose, kind: 'missing', sourceRuntimeId: last.sourceRuntimeId,
        previousFingerprint: last.fingerprint, fingerprint: null, registeredAt: null })
    }
  }
  return evidence
}

/** The original owner serializes each pin publication. Journal failures must
 * never turn an already confirmed grant into a failed or repeated operation. */
export class AuthorityHistoryStore {
  private readonly path: string
  constructor(directory: string, private readonly runtime: string) {
    this.path = join(directory, 'agent-authority-history.sqlite')
  }
  private revision(db: DatabaseSync) {
    return db.prepare('SELECT max(sequence) AS revision FROM events WHERE runtime=?').get(this.runtime)?.revision
  }
  private async write(change: (db: DatabaseSync) => Evidence[]) {
    let db: DatabaseSync | null = null
    try {
      if (/[/\\]/u.test(this.runtime)) return
      db = await database(this.path, true)
      if (!db) return
      db.exec('BEGIN IMMEDIATE')
      append(db, this.runtime, change(db))
      db.exec('COMMIT')
    } catch { /* Missing audit evidence never authorizes or revokes a source. */ }
    finally { try { db?.close() } catch { /* Closing an auxiliary journal cannot undo a confirmed grant. */ } }
  }
  async record(event: Evidence) {
    await this.write(() => [event])
  }
  async observe(read: () => Promise<AuthorityObservation>) {
    let db: DatabaseSync | null = null
    try {
      db = await database(this.path, false)
      const revision = db ? this.revision(db) : null
      const snapshot = await read()
      // Do not hold a transaction over file reads. Discard a stale observation
      // if another writer completed an approval or a more recent snapshot.
      await this.write(writer => this.revision(writer) === revision ? differences(writer, this.runtime, snapshot) : [])
    } catch { /* Independent signing and trust operations keep their own results. */ }
    finally { db?.close() }
  }
  async read(input: AuthorityHistoryInput, observe: () => Promise<AuthorityObservation>): Promise<AuthorityHistory> {
    const { limit = 50, before = Number.MAX_SAFE_INTEGER } = parseAuthorityHistoryInput(input)
    let db: DatabaseSync | null = null, snapshot = unavailable
    const result = (history: AuthorityHistory['history'], events: AuthorityHistoryEvent[] = [], delta: Evidence[] = []) => {
      const status = (purpose: Purpose) => snapshot[purpose] === null ? 'unavailable' : 'confirmed'
      const observations = { signer: status('signer'), meshPeer: status('mesh-peer'),
        creation: status('agent-creation'), messages: status('agent-message') }
      const comparison = history === 'available' && !Object.values(observations).includes('unavailable')
        ? { added: 0, missing: 0, changed: 0 } : null
      if (comparison) for (const item of delta) {
        if (item.kind === 'missing') comparison.missing++
        else if (item.kind === 'changed') comparison.changed++
        else comparison.added++
      }
      return parseAuthorityHistory({ runtimeId: this.runtime, history, observations, comparison,
        events: events.slice(0, limit), nextBefore: events.length > limit ? events[limit - 1]!.sequence : null })
    }
    try {
      db = await database(this.path, false)
      const revision = db && this.revision(db)
      snapshot = await observe()
      if (!db) return result('absent')
      db.exec('BEGIN')
      if (revision !== this.revision(db)) snapshot = unavailable
      const page = db.prepare(`SELECT ${columns} FROM events WHERE runtime=? AND sequence<? ORDER BY sequence DESC LIMIT ?`)
        .all(this.runtime, before, limit + 1).map(parseAuthorityHistoryEvent)
      return result('available', page, differences(db, this.runtime, snapshot))
    } catch {
      if (snapshot === unavailable) snapshot = await observe().catch(() => unavailable)
      return result('unavailable')
    }
    finally { db?.close() }
  }
}
