import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, unlinkSync } from 'node:fs'
import { link, lstat, mkdir, mkdtemp, open, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { durableWriteFile, DurableWriteError } from '@agentmux/core/durable-write'
import { snapshotRecoverySqlite } from '@agentmux/core/storage-recovery'
import { composerDraftFields, parseWorkbenchInputQueueDelta, workbenchInputArchiveEligible, type WorkbenchUserStateDelta,
  type WorkbenchInputArchivePage, type WorkbenchInputArchiveQuery, type WorkbenchInputQueueDelta, type WorkbenchUserStateReceipt } from '../shared/workbench-user-state.js'
import { holdRecoveredLaunchRequests, recoveryUnavailable } from './workbench-recovery-restore.js'
import { meshDeviceMapId, readMeshDeviceLink } from '../shared/mesh-device-link.js'

type JsonObject = Record<string, unknown>
type Document = JsonObject & { state: JsonObject; version: number; inputQueueDelta?: WorkbenchUserStateDelta }
export type DraftScope = 'sideQuestionDraft' | 'topicKnowledgeDraft' | 'sourceSetupDraft'
type ArchiveReceipt = Pick<WorkbenchUserStateReceipt, 'inputQueueArchiveOwners' | 'inputQueueArchived'>
type Commit = Metadata & { fileStamp: string }
type Metadata = { incarnation: string; contentDigest: string; sizeBytes: number } & ArchiveReceipt
const applicationId = 0x414d5857
const version = 1
const object = (value: unknown): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value)
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const issue = (message: string, code: string) => Object.assign(new Error(message), { code })
const unavailable = () => issue('The original Desktop database is missing or has changed. Restore its original data before saving.', 'WORKBENCH_USER_DATABASE_UNAVAILABLE')
const invalid = () => issue('Desktop user state must have the original document and input queue request shape. Original data is retained.', 'WORKBENCH_USER_STATE_INVALID')
const operationKey = (id: string) => 'operation:' + id

export function decodeWorkbenchUserState(value: unknown): Document {
  if (typeof value !== 'string') throw invalid()
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { throw invalid() }
  if (!object(parsed) || !object(parsed.state) || typeof parsed.version !== 'number' || !Number.isFinite(parsed.version)) throw invalid()
  const delta = parsed.inputQueueDelta
  if (delta !== undefined) {
    if (Object.hasOwn(parsed.state, 'agentSteerQueues')) throw invalid()
    parseWorkbenchInputQueueDelta(delta)
    if (object(delta) && Object.hasOwn(delta, 'agentFocusBase')) {
      if (typeof delta.agentFocusBase !== 'string' || !delta.agentFocusBase || delta.clear || Object.hasOwn(parsed.state, 'agentFocus')) throw invalid()
    }
    if (object(delta) && Object.hasOwn(delta, 'draftRows')) {
      const patch = delta.draftRows
      if (!object(patch)) throw invalid()
      for (const [scope, rows] of Object.entries(patch)) {
        if (!composerDraftFields.some(field => field === scope) || Object.hasOwn(parsed.state, scope) || !object(rows) ||
            Object.values(rows).some(v => v !== null && typeof v !== 'string')) throw invalid()
      }
    }
  }
  return parsed as Document
}

export function workbenchUserDatabasePath(path: string): string {
  return extname(path) === '.json' ? path.slice(0, -'.json'.length) + '.sqlite' : path + '.sqlite'
}

async function syncFile(path: string): Promise<void> {
  const file = await open(path, 'r')
  try { await file.sync() } finally { await file.close() }
}

function transaction<T>(database: DatabaseSync, change: () => T, mode: 'immediate' | 'exclusive' = 'immediate'): T {
  database.exec(mode === 'exclusive' ? 'BEGIN EXCLUSIVE' : 'BEGIN IMMEDIATE')
  try {
    const result = change()
    database.exec('COMMIT')
    return result
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK')
    throw error
  }
}

function createSchema(database: DatabaseSync, incarnation: string): void {
  database.exec(`PRAGMA application_id = ${applicationId};
    PRAGMA user_version = ${version};
    CREATE TABLE metadata (
      id INTEGER PRIMARY KEY CHECK(id = 1), incarnation TEXT NOT NULL, content_digest TEXT NOT NULL, size_bytes INTEGER NOT NULL, archive_receipt TEXT
    ) STRICT;
    CREATE TABLE document_rows (
      scope TEXT NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(scope, name)
    ) WITHOUT ROWID, STRICT;
    CREATE TABLE input_queue (
      ordinal INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, key TEXT NOT NULL, operation_id TEXT, position INTEGER NOT NULL,
      cold INTEGER NOT NULL CHECK(cold IN (0,1)), enqueued_at REAL NOT NULL, body TEXT NOT NULL, UNIQUE(owner, key)
    ) STRICT;
    CREATE INDEX input_owner_operation ON input_queue (owner, operation_id);
    CREATE INDEX input_hot ON input_queue (owner, position, ordinal) WHERE cold = 0 AND operation_id IS NOT NULL;
    CREATE INDEX input_archive ON input_queue (enqueued_at DESC, ordinal DESC) WHERE cold = 1;
    CREATE INDEX input_archive_owner ON input_queue (owner, enqueued_at DESC, ordinal DESC) WHERE cold = 1;
    CREATE INDEX input_archive_operation ON input_queue (owner, operation_id, enqueued_at DESC, ordinal DESC) WHERE cold = 1;`)
  database.prepare('INSERT INTO metadata VALUES (1, ?, ?, 0, NULL)').run(incarnation, digest(''))
}

function metadata(database: DatabaseSync): Metadata {
  const row = database.prepare('SELECT incarnation, content_digest, size_bytes, archive_receipt FROM metadata WHERE id = 1').get()
  if (typeof row?.incarnation !== 'string' || typeof row.content_digest !== 'string' || typeof row.size_bytes !== 'number') throw unavailable()
  return { incarnation: row.incarnation, contentDigest: row.content_digest, sizeBytes: row.size_bytes,
    ...(typeof row.archive_receipt === 'string' ? JSON.parse(row.archive_receipt) as ArchiveReceipt : {}) }
}

function databaseAt(path: string, incarnation?: string, readOnly = false): DatabaseSync {
  const url = pathToFileURL(path)
  url.searchParams.set('mode', readOnly ? 'ro' : 'rw')
  const database = new DatabaseSync(url, { readOnly })
  try {
    database.exec('PRAGMA busy_timeout = 0; PRAGMA trusted_schema = OFF')
    if (!readOnly) database.exec('PRAGMA synchronous = EXTRA')
    if (database.prepare('PRAGMA application_id').get()?.application_id !== applicationId ||
        database.prepare('PRAGMA user_version').get()?.user_version !== version ||
        incarnation !== undefined && metadata(database).incarnation !== incarnation) throw unavailable()
    return database
  } catch (error) { database.close(); throw error }
}

function selectedRows(database: DatabaseSync, scope: string): JsonObject {
  const rows = database.prepare('SELECT name, body FROM document_rows WHERE scope = ?').all(scope)
  return Object.fromEntries(rows.map(row => [String(row.name), JSON.parse(String(row.body))]))
}

function privateRow(database: DatabaseSync, scope: string, name: string): unknown {
  const row = database.prepare('SELECT body FROM document_rows WHERE scope = ? AND name = ?').get(scope, name)
  if (!row) return
  try { return JSON.parse(String(row.body)) }
  catch { throw issue('The original Desktop record could not be read. Its saved data is retained.', 'WORKBENCH_USER_STATE_INVALID') }
}

function currentDocument(database: DatabaseSync): Document {
  const top = selectedRows(database, 'top')
  const state = selectedRows(database, 'state')
  const sections = selectedRows(database, 'sections')
  for (const field of composerDraftFields) if (sections[field] === true) state[field] = selectedRows(database, field)
  if (sections.desktopFragments === true) top.desktopFragments = selectedRows(database, 'desktopFragments')
  if (sections.agentSteerQueues === true) {
    const queues = new Map<string, unknown[]>()
    for (const row of database.prepare('SELECT owner, body FROM input_queue WHERE cold = 0 AND operation_id IS NOT NULL ORDER BY owner, position, ordinal').all()) {
      const owner = String(row.owner)
      const entries = queues.get(owner) ?? []
      entries.push(JSON.parse(String(row.body)))
      queues.set(owner, entries)
    }
    state.agentSteerQueues = Object.fromEntries(queues)
  }
  const document = { ...top, state }
  if (typeof top.version !== 'number') throw unavailable()
  return document as Document
}

function writeRows(database: DatabaseSync, scope: string, values: JsonObject, mode: 'replace' | 'patch' = 'replace', keep?: string): void {
  const remove = database.prepare('DELETE FROM document_rows WHERE scope = ? AND name = ?')
  if (mode === 'replace') {
    const prior = database.prepare('SELECT name FROM document_rows WHERE scope = ?').all(scope)
    if (keep && !prior.some(row => row.name === keep)) throw invalid()
    for (const row of prior) if (row.name !== keep && !Object.hasOwn(values, String(row.name))) remove.run(scope, row.name!)
  }
  const put = database.prepare(`INSERT INTO document_rows (scope, name, body) VALUES (?, ?, ?)
    ON CONFLICT(scope,name) DO UPDATE SET body = excluded.body WHERE body <> excluded.body`)
  for (const [name, value] of Object.entries(values)) {
    if (mode === 'patch' && value === null) remove.run(scope, name)
    else put.run(scope, name, JSON.stringify(value))
  }
}

function writeInputQueues(database: DatabaseSync, queues: JsonObject | undefined, delta: WorkbenchInputQueueDelta | undefined): ArchiveReceipt {
  const put = database.prepare(`INSERT INTO input_queue (owner, key, operation_id, position, cold, enqueued_at, body) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner,key) DO UPDATE SET position = excluded.position, cold = excluded.cold,
      enqueued_at = excluded.enqueued_at, body = excluded.body
    WHERE position <> excluded.position OR cold <> excluded.cold OR enqueued_at <> excluded.enqueued_at OR body <> excluded.body`)
  const writeEntry = (owner: string, key: string, operationId: string | null, position: number, entry: unknown) => {
    const enqueuedAt = object(entry) && typeof entry.enqueuedAt === 'number' && Number.isFinite(entry.enqueuedAt) ? entry.enqueuedAt : 0
    const cold = operationId !== null && key === operationKey(operationId) && workbenchInputArchiveEligible(entry)
    put.run(owner, key, operationId, position, cold ? 1 : 0, enqueuedAt, JSON.stringify(entry))
    return cold
  }
  if (delta === undefined) {
    database.exec('DELETE FROM input_queue')
    const legacyQueues: JsonObject = Object.create(null)
    for (const [owner, entries] of Object.entries(queues ?? {})) {
      if (!Array.isArray(entries) || !entries.length) { legacyQueues[owner] = entries; continue }
      const seen = new Set<string>(), repeated = new Set<string>()
      for (const entry of entries) if (object(entry) && typeof entry.operationId === 'string') {
        if (seen.has(entry.operationId)) repeated.add(entry.operationId)
        seen.add(entry.operationId)
      }
      for (const [position, entry] of entries.entries()) {
        const operationId = object(entry) && typeof entry.operationId === 'string' && entry.operationId.length > 0 ? entry.operationId : null
        // Keep every original old record; an ambiguous identity has no new write key.
        const exact = operationId !== null && !operationId.includes('\0') && !repeated.has(operationId)
        writeEntry(owner, exact ? operationKey(operationId) : 'legacy:' + position, operationId, position, entry)
      }
    }
    writeRows(database, 'legacyQueues', legacyQueues)
    return {}
  }
  if (delta.clear) {
    database.exec('DELETE FROM input_queue')
    writeRows(database, 'legacyQueues', {})
  }
  const remove = database.prepare('DELETE FROM input_queue WHERE owner = ? AND key = ?')
  const order = database.prepare('UPDATE input_queue SET position = ? WHERE owner = ? AND key = ? AND position <> ?')
  const isCold = database.prepare('SELECT cold FROM input_queue WHERE owner = ? AND key = ?')
  const ambiguous = database.prepare("SELECT 1 FROM input_queue WHERE owner = ? AND operation_id = ? AND key <> ? LIMIT 1")
  const checkAddress = (owner: string, id: string) => {
    const key = operationKey(id)
    if (ambiguous.get(owner, id, key)) throw issue(
      'Multiple saved inputs share this original operation. Their original records are retained.', 'WORKBENCH_INPUT_OPERATION_AMBIGUOUS')
    return key
  }
  const archiveOwners = new Set<string>()
  const archived: NonNullable<ArchiveReceipt['inputQueueArchived']> = []
  for (const change of delta.changes) {
    for (const operationId of change.remove) {
      const key = checkAddress(change.ownerKey, operationId)
      if (isCold.get(change.ownerKey, key)?.cold === 1) archiveOwners.add(change.ownerKey)
      remove.run(change.ownerKey, key)
    }
    const positions = new Map(change.order.map((id, index) => [id, index]))
    for (const update of change.upsert) {
      const key = checkAddress(change.ownerKey, update.operationId), wasCold = isCold.get(change.ownerKey, key)?.cold === 1
      const cold = writeEntry(change.ownerKey, key, update.operationId, positions.get(update.operationId)!, update.entry)
      if (cold || wasCold) archiveOwners.add(change.ownerKey)
      if (cold) archived.push({ ownerKey: change.ownerKey, operationId: update.operationId })
    }
    for (const [operationId, position] of positions) order.run(position, change.ownerKey, operationKey(operationId), position)
  }
  return { ...(delta.clear ? { inputQueueArchiveOwners: null } : archiveOwners.size ? { inputQueueArchiveOwners: [...archiveOwners] } : {}),
    ...(archived.length ? { inputQueueArchived: archived } : {}) }
}

function writeDocument(database: DatabaseSync, value: string, document: Document, previous?: Metadata): Metadata {
  const { state: original, inputQueueDelta: delta, ...top } = document
  if (delta?.agentFocusBase !== undefined && delta.agentFocusBase !== previous?.contentDigest) throw invalid()
  const state = { ...original }
  const sections = selectedRows(database, 'sections')
  for (const field of composerDraftFields) {
    const edits = delta?.draftRows?.[field]
    if (edits) {
      if (sections[field] !== true) throw invalid()
      writeRows(database, field, edits, 'patch')
    } else if (object(state[field])) {
      writeRows(database, field, state[field])
      sections[field] = true
      delete state[field]
    } else {
      writeRows(database, field, {})
      delete sections[field]
    }
  }
  if (object(top.desktopFragments)) {
    writeRows(database, 'desktopFragments', top.desktopFragments)
    sections.desktopFragments = true
    delete top.desktopFragments
  } else {
    writeRows(database, 'desktopFragments', {})
    delete sections.desktopFragments
  }
  if (delta !== undefined) {
    if (delta.clear) delete sections.agentSteerQueues
    if (delta.changes.some(change => change.order.length > 0)) sections.agentSteerQueues = true
  } else if (object(state.agentSteerQueues)) {
    sections.agentSteerQueues = true
    delete state.agentSteerQueues
  } else delete sections.agentSteerQueues
  writeRows(database, 'top', top)
  writeRows(database, 'state', state, 'replace', delta?.agentFocusBase ? 'agentFocus' : undefined)
  writeRows(database, 'sections', sections)
  const archiveReceipt = writeInputQueues(database, object(original.agentSteerQueues) ? original.agentSteerQueues : undefined, delta)
  database.prepare('UPDATE metadata SET content_digest = ?, size_bytes = ?, archive_receipt = ? WHERE id = 1')
    .run(digest(value), Buffer.byteLength(value), Object.keys(archiveReceipt).length ? JSON.stringify(archiveReceipt) : null)
  return metadata(database)
}

function hasArchive(database: DatabaseSync): boolean {
  return database.prepare('SELECT 1 FROM input_queue WHERE cold = 1 LIMIT 1').get() !== undefined
}

function databaseStamp(file: number, path?: string): string {
  const stat = fstatSync(file, { bigint: true })
  if (!stat.isFile()) throw unavailable()
  if (path) {
    // The path could have been replaced between opening this descriptor and SQLite.
    const target = lstatSync(path, { bigint: true })
    if (target.ino !== stat.ino || target.dev !== stat.dev) throw recoveryUnavailable('WORKBENCH_USER_DATABASE_CHANGED')
  }
  // This owner creates rollback-journal databases. SQLite advances its header change
  // counter on a committed page change. utimes/chmod leave that revision intact.
  const header = Buffer.alloc(100)
  if (readSync(file, header, 0, header.length, 0) !== header.length || !isWorkbenchUserDatabase(header)) throw unavailable()
  return [stat.dev, stat.ino, stat.size, header.readUInt32BE(24), header.readUInt32BE(92)].join(':')
}

/** One native database serves live intent, archived records, and the save receipt under the same transaction. */
export class WorkbenchUserDatabase {
  readonly path: string
  private incarnation: string | undefined
  private readonly witness: string

  constructor(private readonly legacyPath: string, private readonly syncDirectory: (path: string) => Promise<void> = syncFile,
    private readonly observePublication?: (stamp: string) => void) {
    this.path = workbenchUserDatabasePath(legacyPath)
    this.witness = this.path + '.identity'
  }

  async presence(): Promise<'database' | 'legacy' | 'missing'> {
    try {
      if (!(await lstat(this.path)).isFile()) throw unavailable()
      return 'database'
    } catch (error) {
      if (!missing(error)) throw error
    }
    if (await this.acknowledged()) throw unavailable()
    try {
      if (!(await lstat(this.legacyPath)).isFile()) throw unavailable()
      return 'legacy'
    } catch (error) {
      if (!missing(error)) throw error
    }
    return 'missing'
  }

  async hasJournalFiles(): Promise<boolean> {
    for (const suffix of ['-journal', '-wal', '-shm']) {
      try { await lstat(this.path + suffix); return true }
      catch (error) { if (!missing(error)) throw error }
    }
    return false
  }

  fileStamp(path = this.path): string {
    const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try { return databaseStamp(file) } finally { closeSync(file) }
  }

  /** Keep the raw descriptor until SQLite has closed. On POSIX, closing any
   * descriptor for this inode can release all of this process's SQLite locks. */
  private async withStamp<T>(action: (database: DatabaseSync, file: number) => T): Promise<T> {
    const expected = await this.acknowledged()
    const file = openSync(this.path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const database = databaseAt(this.path, expected)
      try { return action(database, file) } finally { database.close() }
    } finally { closeSync(file) }
  }

  private update<T>(change: (database: DatabaseSync, before: string) => T, mode: 'immediate' | 'exclusive' = 'immediate') {
    return this.withStamp((database, file) => {
      // Retain the writer lock through the post-COMMIT stamp on this connection only.
      database.exec('PRAGMA locking_mode = EXCLUSIVE')
      const result = transaction(database, () => {
        const before = databaseStamp(file, this.path)
        return { before, value: change(database, before) }
      }, mode)
      return { ...result, after: databaseStamp(file) }
    })
  }

  async acknowledged(): Promise<string | undefined> {
    return this.incarnation ??= await this.readWitness()
  }

  private async readWitness(): Promise<string | undefined> {
    let value: string
    try { value = (await readFile(this.witness, 'utf8')).trim() }
    catch (error) { if (missing(error)) return undefined; throw error }
    if (!/^[a-f0-9-]{36}$/.test(value)) throw unavailable()
    return value
  }

  private async confirm(incarnation: string): Promise<void> {
    if (this.incarnation === incarnation) return
    await syncFile(this.path)
    await this.syncDirectory(dirname(this.path))
    await durableWriteFile(this.witness, incarnation + '\n', { mode: 0o600, requireDirectorySync: true })
    this.incarnation = incarnation
  }

  private async use<T>(action: (database: DatabaseSync) => T, readOnly = false): Promise<T> {
    const expected = await this.acknowledged()
    const database = databaseAt(this.path, expected, readOnly)
    try { return action(database) } finally { database.close() }
  }

  async read(): Promise<{ value: string; metadata: Metadata; fileStamp: string }> {
    return this.withStamp((database, file) => {
      database.exec('BEGIN')
      const result = { value: JSON.stringify(currentDocument(database)), metadata: metadata(database), fileStamp: databaseStamp(file, this.path) }
      database.exec('COMMIT')
      return result
    })
  }

  /** Region preferences stay outside the root projection and its full-document writes. */
  async readRegionReading(regionId: string): Promise<unknown> {
    if (await this.presence() !== 'database') return null
    return this.use(database => {
      const value = database.prepare("SELECT body FROM document_rows WHERE scope = 'terminalReading' AND name = ?").get(regionId)?.body
      return typeof value === 'string' ? JSON.parse(value) : null
    }, true)
  }

  async writeRegionReading(regionId: string, value: string | null, expectedFile?: string): Promise<string> {
    const { after } = await this.update((database, before) => {
      if (expectedFile !== undefined && before !== expectedFile) throw recoveryUnavailable('WORKBENCH_USER_DATABASE_CHANGED')
      if (value === null) database.prepare("DELETE FROM document_rows WHERE scope = 'terminalReading' AND name = ?").run(regionId)
      else database.prepare(`INSERT INTO document_rows VALUES ('terminalReading', ?, ?)
        ON CONFLICT(scope, name) DO UPDATE SET body = excluded.body WHERE body <> excluded.body`).run(regionId, value)
    })
    return after
  }

  async readPrivateRow(scope: DraftScope | 'surveyDeriveHistory', key: string): Promise<unknown> {
    return this.use(database => privateRow(database, scope, key), true)
  }

  async writeDraft(scope: DraftScope, key: string, expected: string | null, body: string | null): Promise<{ before: string; after: string }> {
    const { before, after } = await this.update(database => {
      const row = database.prepare("SELECT json_extract(body, '$.revision') AS revision FROM document_rows WHERE scope = ? AND name = ?").get(scope, key)
      if (row && typeof row.revision !== 'string' || (row ? row.revision : null) !== expected) {
        if (scope === 'sourceSetupDraft') throw issue('The source draft changed in another view. Its saved data is retained.', 'SOURCE_SETUP_DRAFT_CONFLICT')
        throw scope === 'sideQuestionDraft'
          ? issue('This side question changed in another view. Its saved text is retained.', 'SIDE_QUESTION_DRAFT_CONFLICT')
          : issue('This knowledge draft changed in another view. Its saved text is retained.', 'KNOWLEDGE_DRAFT_CONFLICT')
      }
      const changed = body === null ? database.prepare("DELETE FROM document_rows WHERE scope = ? AND name = ?").run(scope, key)
        : database.prepare(`INSERT INTO document_rows VALUES (?, ?, ?)
        ON CONFLICT(scope, name) DO UPDATE SET body = excluded.body WHERE body <> excluded.body`).run(scope, key, body)
      // Backups may reuse a prior immutable snapshot when this source's
      // revision is unchanged. The root document's receipt stays independent.
      if (changed.changes) database.prepare(`INSERT INTO document_rows VALUES ('recoveryRevisions', ?, ?)
        ON CONFLICT(scope, name) DO UPDATE SET body = excluded.body`).run(scope, JSON.stringify(randomUUID()))
    })
    return { before, after }
  }

  async readAttentionQuestionDraft(prefix: string, name: string): Promise<{ draft: unknown; changedVersion: boolean }> {
    return this.use(database => {
      const row = database.prepare("SELECT body FROM document_rows WHERE scope = 'attentionQuestionDraft' AND name = ?").get(name)
      const changed = !row && database.prepare(`SELECT 1 FROM document_rows
        WHERE scope = 'attentionQuestionDraft' AND name >= ? AND name < ? LIMIT 1`).get(prefix + ':', prefix + ';')
      return { draft: row ? JSON.parse(String(row.body)) : undefined, changedVersion: Boolean(changed) }
    }, true)
  }

  /** Read and edit a single private row under the same SQLite writer lock. */
  editPrivateRow<T>(scope: 'attentionQuestionDraft' | 'surveyDeriveHistory', name: string, edit: (original: unknown) => T) {
    return this.update(database => {
      const value = edit(privateRow(database, scope, name))
      const changed = value === undefined
        ? database.prepare('DELETE FROM document_rows WHERE scope = ? AND name = ?').run(scope, name)
        : database.prepare(`INSERT INTO document_rows VALUES (?, ?, ?)
          ON CONFLICT(scope, name) DO UPDATE SET body = excluded.body WHERE body <> excluded.body`).run(scope, name, JSON.stringify(value))
      if (changed.changes) database.prepare(`INSERT INTO document_rows VALUES ('recoveryRevisions', ?, ?)
        ON CONFLICT(scope, name) DO UPDATE SET body = excluded.body`).run(scope, JSON.stringify(randomUUID()))
      return value
    })
  }

  /** Read the requested fields without loading drafts or opening a writer. */
  private async readSavedFields(names: readonly ('meshGatewayRuntimeId' | 'meshDeviceLinks' | 'surveyCollectedZones')[]) {
    const presence = await this.presence()
    let fields: JsonObject = {}
    if (presence === 'database') {
      fields = await this.use(db => Object.fromEntries(db.prepare(
        `SELECT name, body FROM document_rows WHERE scope = 'state' AND name IN (${names.map(() => '?').join(', ')})`
      ).all(...names).map(row => [String(row.name), JSON.parse(String(row.body))])), true)
    } else if (presence === 'legacy') {
      if ((await lstat(this.legacyPath)).size > 4 * 1024 * 1024)
        throw issue('The legacy workbench exceeds the local diagnostic read budget.', 'DIAGNOSTIC_LEGACY_READ_LIMIT')
      fields = decodeWorkbenchUserState(await readFile(this.legacyPath, 'utf8')).state
    }
    return { presence, fields }
  }

  async readSurveyZoneIds(): Promise<ReadonlySet<string>> {
    const { fields, presence } = await this.readSavedFields(['surveyCollectedZones'])
    if (presence !== 'database') throw invalid()
    const collected = fields.surveyCollectedZones
    if (collected === undefined) return new Set()
    if (!collected || typeof collected !== 'object' || Array.isArray(collected) ||
        Object.entries(collected).some(([id, value]) => !id.trim() || value !== true)) throw invalid()
    return new Set(Object.keys(collected))
  }

  async readSavedMeshRuntimeId(): Promise<string | null> {
    const { fields: { meshGatewayRuntimeId } } = await this.readSavedFields(['meshGatewayRuntimeId'])
    if (meshGatewayRuntimeId != null && typeof meshGatewayRuntimeId !== 'string') throw invalid()
    return meshGatewayRuntimeId ?? null
  }

  /** Read only already paired endpoints bound to this original Runtime. An
   * unbound link or a draft can never supply an automatic connection. */
  async savedDeviceRoutes(runtimeId: string) {
    const { fields: { meshDeviceLinks: links } } = await this.readSavedFields(['meshDeviceLinks'])
    if (!object(links) || !Array.isArray(links.saved) || !object(links.bindings)) return []
    const result: ReturnType<typeof readMeshDeviceLink>[] = []
    for (const value of new Set(links.saved)) {
      if (typeof value !== 'string') continue
      try {
        const route = readMeshDeviceLink(value), binding = links.bindings[meshDeviceMapId(route.offer)]
        if (object(binding) && binding.runtimeId === runtimeId) result.push(route)
      } catch { /* An unreadable link remains visible in meshDiagnosticSettings. */ }
    }
    return result
  }

  async meshDiagnosticSettings() {
    const { presence, fields } = await this.readSavedFields(['meshGatewayRuntimeId', 'meshDeviceLinks'])
    const selected = fields.meshGatewayRuntimeId, links = fields.meshDeviceLinks
    if (selected != null && typeof selected !== 'string' || links != null &&
        (!object(links) || !Array.isArray(links.saved) || links.bindings != null && !object(links.bindings))) throw invalid()
    const saved = (links as { saved: unknown[] } | undefined)?.saved ?? []
    const bindings = (links as { bindings?: JsonObject } | undefined)?.bindings
    return { source: presence, savedSeparateRuntimeId: selected ?? null, savedLinkCount: saved.length,
      links: saved.slice(0, 32).map(value => {
        try {
          if (typeof value !== 'string') return { state: 'unreadable' }
          const { offer } = readMeshDeviceLink(value), binding = bindings?.[meshDeviceMapId(offer)]
          return { state: 'saved', serverId: offer.serverId, gateway: offer.relay.endpoint,
            boundRuntimeId: object(binding) && typeof binding.runtimeId === 'string' ? binding.runtimeId : null }
        } catch { return { state: 'unreadable' } }
      }) }
  }

  async confirmCurrent(fileStamp: string): Promise<Commit> {
    const result = await this.readMetadata()
    await syncFile(this.path)
    await this.confirm(result.incarnation)
    return { ...result, fileStamp }
  }

  readMetadata(options?: { readOnly: true }): Promise<Metadata> {
    return this.use(metadata, options?.readOnly)
  }

  async write(value: string, document: Document, expectedFile?: string): Promise<Commit> {
    let repeated = false
    const write = (mode: 'immediate' | 'exclusive') => this.update((database, before) => {
      if (expectedFile !== undefined && before !== expectedFile) throw recoveryUnavailable('WORKBENCH_USER_DATABASE_CHANGED')
      const previous = metadata(database)
      if (previous.contentDigest === digest(value) && previous.sizeBytes === Buffer.byteLength(value)) {
        repeated = true
        return previous
      }
      // Full originals may initialize or replace a complete document. A hot
      // projection can never claim that separately retained archives vanished.
      if (document.inputQueueDelta === undefined && hasArchive(database)) throw issue(
        'A complete original document is required to replace existing archived records. Original data is retained.', 'WORKBENCH_INPUT_ARCHIVE_REPLACE')
      return writeDocument(database, value, document, previous)
    }, mode)
    // A reader can block COMMIT after the whole document has been written.
    // After rollback and close, wait off the Main thread and acquire the
    // commit lock before rebuilding any rows. Keep room for the save receipt.
    const busyWaitMs = 3_000
    let waited = 0
    let committed
    for (let pause = 16; ; pause = Math.min(pause * 2, 256)) {
      try { committed = await write(waited ? 'exclusive' : 'immediate'); break }
      catch (error) {
        const sqlite = error as { code?: unknown; errcode?: unknown }
        if (sqlite?.code !== 'ERR_SQLITE_ERROR' || sqlite.errcode !== 5) throw error
        if (waited >= busyWaitMs) throw issue('Desktop storage is busy. Try the same save again.', 'WORKBENCH_USER_DATABASE_BUSY')
        const wait = Math.min(pause, busyWaitMs - waited)
        await delay(wait)
        waited += wait
      }
    }
    const { value: result, after: fileStamp } = committed
    this.observePublication?.(fileStamp)
    try {
      if (repeated) await syncFile(this.path)
      await this.confirm(result.incarnation)
    }
    catch (error) { throw new DurableWriteError(this.path, 'after-replace', error) }
    return { ...result, fileStamp }
  }

  async create(value: string, document: Document, source?: { legacy: string } | { rebuild: () => Promise<void> }): Promise<Commit> {
    const original = source && 'legacy' in source ? source.legacy : undefined
    const rebuild = source && 'rebuild' in source ? source.rebuild : undefined
    const incarnation = rebuild ? await this.readWitness() : undefined
    const candidate = this.path + '.' + randomUUID() + '.candidate'
    const witnessCandidate = rebuild && incarnation === undefined ? candidate + '.identity' : undefined
    let published = false
    try {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      if (original !== undefined) await durableWriteFile(this.legacyPath + '.original-' + digest(original) + '.json', original,
        { mode: 0o600, requireDirectorySync: true })
      const reservation = await open(candidate, 'wx', 0o600)
      await reservation.close()
      const database = new DatabaseSync(candidate)
      let result
      try {
        database.exec('PRAGMA journal_mode = DELETE; PRAGMA synchronous = EXTRA; PRAGMA trusted_schema = OFF')
        result = transaction(database, () => {
          createSchema(database, incarnation ?? randomUUID())
          return writeDocument(database, value, document)
        })
      } finally { database.close() }
      await syncFile(candidate)
      if (original !== undefined && await readFile(this.legacyPath, 'utf8') !== original) throw unavailable()
      if (witnessCandidate) {
        await writeFile(witnessCandidate, result.incarnation + '\n', { flag: 'wx', mode: 0o600 })
        await syncFile(witnessCandidate)
      }
      if (rebuild) {
        await rebuild()
        if (await this.readWitness() !== incarnation) throw recoveryUnavailable('DESKTOP_REBUILD_IDENTITY_CHANGED')
      }
      const candidateStamp = this.fileStamp(candidate)
      // The candidate is complete before publication, and a competing
      // database can never be displaced by another first import.
      await link(candidate, this.path)
      published = true
      if (!source) this.observePublication?.(candidateStamp)
      if (rebuild) {
        await this.syncDirectory(dirname(this.path))
        try {
          // An original witness that arrives this late still wins the name.
          if (witnessCandidate) {
            await link(witnessCandidate, this.witness).catch(error => {
              if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw recoveryUnavailable('DESKTOP_REBUILD_IDENTITY_CHANGED')
              throw error
            })
            await this.syncDirectory(dirname(this.path))
          }
          if (await this.readWitness() !== result.incarnation) throw recoveryUnavailable('DESKTOP_REBUILD_IDENTITY_CHANGED')
        } catch (error) {
          // The caller still holds the original writer queue. Withdraw only
          // our unchanged blank inode so the returned witness can recover.
          if ((error as NodeJS.ErrnoException).code === 'DESKTOP_REBUILD_IDENTITY_CHANGED' && this.fileStamp() === candidateStamp) {
            unlinkSync(this.path)
            await this.syncDirectory(dirname(this.path))
            published = false
          }
          throw error
        }
        this.incarnation = result.incarnation
      } else await this.confirm(result.incarnation)
      return { ...result, fileStamp: candidateStamp }
    } catch (error) {
      throw new DurableWriteError(this.path, published ? 'after-replace' : 'before-replace', error)
    } finally {
      await unlink(candidate).catch(error => { if (!missing(error)) throw error })
      if (witnessCandidate) await unlink(witnessCandidate).catch(error => { if (!missing(error)) throw error })
    }
  }

  async readInputArchive(query: WorkbenchInputArchiveQuery): Promise<WorkbenchInputArchivePage> {
    const { ownerKey, operationId, after, limit = 50 } = query
    let cursor: { enqueuedAt: number; ordinal: number } | undefined
    if (after !== undefined) {
      let value: unknown
      try { value = JSON.parse(Buffer.from(after, 'base64url').toString('utf8')) } catch { throw invalid() }
      if (!Array.isArray(value) || value.length !== 4 || value[0] !== (ownerKey ?? null) || value[1] !== (operationId ?? null) ||
        !Number.isFinite(value[2]) || !Number.isSafeInteger(value[3]) || value[3] < 1) throw invalid()
      cursor = { enqueuedAt: value[2], ordinal: value[3] }
    }
    return this.use(database => {
      const where = ['cold = 1']
      const params: (string | number)[] = []
      if (ownerKey !== undefined) { where.push('owner = ?'); params.push(ownerKey) }
      if (operationId !== undefined) { where.push('operation_id = ?'); params.push(operationId) }
      if (cursor) { where.push('(enqueued_at, ordinal) < (?, ?)'); params.push(cursor.enqueuedAt, cursor.ordinal) }
      const rows = database.prepare('SELECT owner, body, enqueued_at, ordinal FROM input_queue WHERE ' + where.join(' AND ') +
        ' ORDER BY enqueued_at DESC, ordinal DESC LIMIT ?').all(...params, limit + 1)
      const last = rows[limit - 1]
      const nextCursor = rows.length > limit && last ? Buffer.from(JSON.stringify(
        [ownerKey ?? null, operationId ?? null, last.enqueued_at, last.ordinal])).toString('base64url') : null
      return { entries: rows.slice(0, limit).map(row => ({ ownerKey: String(row.owner), entry: JSON.parse(String(row.body)) })), nextCursor }
    })
  }

  async capture(destination: string): Promise<string> {
    const { incarnation } = await this.readMetadata()
    await snapshotRecoverySqlite(this.path, destination)
    const snapshot = databaseAt(destination, incarnation)
    try {
      let revision = metadata(snapshot).contentDigest
      const marker = snapshot.prepare("SELECT body FROM document_rows WHERE scope = 'recoveryRevisions' AND name = ?")
      for (const scope of ['sideQuestionDraft', 'attentionQuestionDraft', 'topicKnowledgeDraft', 'sourceSetupDraft', 'surveyDeriveHistory']) {
        const body = marker.get(scope)?.body
        if (typeof body === 'string') revision = digest(JSON.stringify([revision, body]))
      }
      return revision
    } finally { snapshot.close() }
  }
}

export function isWorkbenchUserDatabase(bytes: Buffer): boolean {
  return bytes.subarray(0, 16).equals(Buffer.from('SQLite format 3\0'))
}

/** Recovery freezes prior user intents in a private candidate, before the original owner publishes it. */
export async function holdRecoveredWorkbenchDatabase(bytes: Buffer, expected?: string): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), 'amux-workbench-restore-'))
  const path = join(directory, 'document.sqlite')
  try {
    await writeFile(path, bytes, { mode: 0o600, flag: 'wx' })
    const database = databaseAt(path, expected)
    try {
      transaction(database, () => {
        let changed = false
        const row = database.prepare("SELECT body FROM document_rows WHERE scope = 'state' AND name = 'pendingAgentLaunches'").get()
        if (row) {
          const launches = JSON.parse(String(row.body))
          if (holdRecoveredLaunchRequests(launches)) {
            database.prepare("UPDATE document_rows SET body = ? WHERE scope = 'state' AND name = 'pendingAgentLaunches'").run(JSON.stringify(launches))
            changed = true
          }
        }
        const hold = database.prepare('UPDATE input_queue SET body = ? WHERE ordinal = ?')
        for (const row of database.prepare('SELECT ordinal, body FROM input_queue WHERE operation_id IS NOT NULL').all()) {
          const entry = JSON.parse(String(row.body))
          if (!object(entry)) throw recoveryUnavailable('DESKTOP_RECOVERY_QUEUE_INVALID')
          if (entry.awaitingExplicitSend === true) continue
          hold.run(JSON.stringify({ ...entry, awaitingExplicitSend: true }), row.ordinal!)
          changed = true
        }
        if (changed) {
          const current = JSON.stringify(currentDocument(database))
          database.prepare('UPDATE metadata SET content_digest = ?, size_bytes = ?, archive_receipt = NULL WHERE id = 1')
            .run(digest(current), Buffer.byteLength(current))
        }
      })
    } finally { database.close() }
    return await readFile(path)
  } finally { await rm(directory, { recursive: true, force: true }) }
}
