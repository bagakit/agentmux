import { indexTimeline, readTimeline } from './schedule-timeline.js'
import type { TimelineQuery } from '@agentmux/core'
import { optionalInputEpoch } from '@agentmux/core/prompt-condition'
import { basename, dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import type { FileHandle } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { mkdtemp, open, readFile, readdir, rm, stat } from 'node:fs/promises'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError, continuousProgressRequestDigest, durableWriteFile, isAgentSchedule, mintObjectId, parseGoalContinuationLoop, parseScheduleRecord, parseScheduleResultRecord, validateContinuousProgressPause } from '@agentmux/core'
import type { ContinuousProgressLoop, ScheduleOccurrenceReference, ScheduleResultRecord } from '@agentmux/core'
import { parseScheduleRpcParams, type ScheduleOccurrenceEdit } from '@agentmux/core/schedule-rpc'
import { parseTakeoverAutomationReceipt, type TakeoverAutomationReceipt } from '@agentmux/core/agent-takeover'

import { validateContinuousProgressTaskSource } from './continuous-progress-task-source.js'
import { AutomationTitles } from './automation-titles.js'

// Preserve the original writer namespace and result database address. An older
// Host reading the same authoritative path cannot resume from an obsolete JSON copy.
const FILE = 'continuous-progress-loops.json'
const sqliteHeader = Buffer.from('SQLite format 3\0')
const mutationId = "json_extract(body, '$.lastMutation.operationId')"
const mutationIndex = `CREATE INDEX IF NOT EXISTS arrangement_mutation ON arrangements (${mutationId}) WHERE ${mutationId} IS NOT NULL`
const schema = `CREATE TABLE arrangement_owner (slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT NOT NULL);
  CREATE TABLE arrangements (position INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, body TEXT NOT NULL);
  ${mutationIndex};
  CREATE TABLE occurrence_edits (operation_id TEXT PRIMARY KEY, body TEXT NOT NULL)`
type SavedLoop = { id: string; body: string; prepared: boolean }
type ObservedSource = { digest: string | null; candidate?: string } | { database: string }
const fileLocks = createRequire(import.meta.url)('fs-native-extensions') as { tryLock(fd: number): boolean }
const sourceConflict = () => new AgentMuxError('The original arrangement source changed. Keep the saved records and review the original storage.', 'SCHEDULE_STORAGE_SOURCE_CHANGED')
const digest = (raw: Buffer | null) => raw ? createHash('sha256').update(raw).digest('hex') : null


function parseLoop(item: ContinuousProgressLoop): ContinuousProgressLoop {
  if (!item || typeof item !== 'object' || !['loopId', 'hostId', 'workspacePath', 'prompt', ...(item.moteWork?.kind === 'internal' ? [] : ['agentSessionId', 'providerId'])].every(key => typeof item[key as keyof ContinuousProgressLoop] === 'string' && (item[key as keyof ContinuousProgressLoop] as string).trim()) ||
      !Number.isFinite(item.intervalMs) || item.intervalMs <= 0 || !Number.isFinite(item.nextCheckAt) ||
      !['active', 'paused', 'stopped'].includes(item.status)) throw new Error('Continuous progress configuration is unconfirmed. Its stored records are kept; review the loop configuration.')
  optionalInputEpoch(item.inputEpoch)
  if (item.taskSource !== undefined) validateContinuousProgressTaskSource(item.taskSource)
  if (item.pause !== undefined) validateContinuousProgressPause(item.pause)
  if (isAgentSchedule(item)) parseScheduleRecord(item)
  if (item.taskSource?.kind === 'goal') parseGoalContinuationLoop(item)
  else if (!isAgentSchedule(item) && item.lastMutation !== undefined) parseScheduleRecord(item)
  return item
}

function originalLoops(raw: Buffer): ContinuousProgressLoop[] {
  const values: unknown = JSON.parse(raw.toString('utf8'))
  if (!Array.isArray(values)) throw new Error('Continuous progress loop store must contain an array.')
  const loops = values.map(parseLoop)
  if (new Set(loops.map(loop => loop.loopId)).size !== loops.length)
    throw new Error('Continuous progress configuration contains duplicate identities. Its original bytes are kept.')
  return loops
}

function savedLoop(row: { id?: unknown; body?: unknown }): ContinuousProgressLoop {
  const loop = parseLoop(JSON.parse(String(row.body)))
  if (loop.loopId !== row.id) throw new Error('A saved arrangement does not match its original identity.')
  return loop
}

function transaction(db: DatabaseSync, write: () => void) {
  db.exec('PRAGMA busy_timeout=0; PRAGMA synchronous=EXTRA; BEGIN IMMEDIATE')
  write()
  db.exec('COMMIT')
}

function writeLoops(db: DatabaseSync, records: readonly SavedLoop[], edits: readonly ScheduleOccurrenceEdit[] = [],
  newPosition?: (id: string) => number) {
  const update = newPosition && db.prepare('UPDATE arrangements SET body=? WHERE id=?')
  let insert: StatementSync | undefined
  function put(id: string, body: string) {
    if (update?.run(body, id).changes) return
    // Legacy import has unique IDs in the original order. Let SQLite number those rows.
    insert ??= db.prepare('INSERT INTO arrangements (id, body, position) VALUES (?, ?, ?)')
    insert.run(id, body, newPosition?.(id) ?? null)
  }
  for (const { id, body, prepared } of records) {
    // A late tick can carry a prepared snapshot after the settlement committed but lost its reply.
    // Preserve only that exact receipt, alongside the tick's new outcome, in the same transaction.
    if (prepared) {
      const saved = db.prepare("SELECT json_extract(body, '$.lastMutation') AS mutation FROM arrangements WHERE id=?").get(id)
      if (saved?.mutation) {
        const mutation = JSON.parse(String(saved.mutation))
        const next = JSON.parse(body)
        if (isDeepStrictEqual(mutation, { ...next.lastMutation, phase: 'settled' })) {
          put(id, JSON.stringify({ ...next, lastMutation: mutation }))
          continue
        }
      }
    }
    put(id, body)
  }
  if (edits.length) {
    const insert = db.prepare('INSERT INTO occurrence_edits VALUES (?, ?) ON CONFLICT(operation_id) DO NOTHING')
    for (const edit of edits) {
      const inserted = insert.run(edit.operationId, JSON.stringify(edit))
      if (!inserted.changes && !isDeepStrictEqual(readOccurrenceEdit(db, edit.operationId), edit))
        throw new AgentMuxError('This operation ID already identifies another occurrence change.', 'SCHEDULE_OCCURRENCE_OPERATION_CONFLICT')
    }
  }
}

function readOccurrenceEdit(db: DatabaseSync, operationId: string): ScheduleOccurrenceEdit | null {
  const row = db.prepare('SELECT body FROM occurrence_edits WHERE operation_id=?').get(operationId)
  if (!row) return null
  const edit = parseScheduleRpcParams('schedule.occurrence.edit', JSON.parse(String(row.body)))
  if (edit.operationId !== operationId) throw sourceConflict()
  return edit
}

function readAutomationTransfer(db: DatabaseSync, operationId: string): TakeoverAutomationReceipt | null {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='automation_transfers'").get()) return null
  const row = db.prepare('SELECT body FROM automation_transfers WHERE id=?').get(operationId)
  if (!row) return null
  const receipt = parseTakeoverAutomationReceipt(JSON.parse(String(row.body)))
  if (receipt.operationId !== operationId) throw sourceConflict()
  return receipt
}

function writeAutomationTransfer(db: DatabaseSync, receipt: TakeoverAutomationReceipt) {
  db.exec('CREATE TABLE IF NOT EXISTS automation_transfers (id TEXT PRIMARY KEY, body TEXT NOT NULL)')
  const previous = readAutomationTransfer(db, receipt.operationId)
  if (previous && !isDeepStrictEqual(previous, receipt))
    throw new AgentMuxError('The Automation transfer operation already belongs to another handoff.', 'SCHEDULE_OPERATION_CONFLICT')
  if (!previous) db.prepare('INSERT INTO automation_transfers VALUES (?,?)').run(receipt.operationId, JSON.stringify(receipt))
}

function verifyIdentity(db: DatabaseSync, expected: string | null): string {
  const row = db.prepare('SELECT id FROM arrangement_owner WHERE slot=1').get()
  if (typeof row?.id !== 'string' || !row.id || expected !== null && row.id !== expected)
    throw new Error('The arrangement store no longer matches its original identity. Keep its recovery materials.')
  return row.id
}

function saveLoop(loop: ContinuousProgressLoop): SavedLoop {
  const mutation = loop.lastMutation
  return { id: loop.loopId, body: JSON.stringify(loop),
    prepared: mutation?.action !== 'update' && mutation?.phase === 'prepared' }
}

/** The saved receipt qualifies a replay, including when a concurrent writer won the insert. */
export function reconcileScheduleResult(saved: ScheduleResultRecord, request: Omit<ScheduleResultRecord, 'publishedAt'>): ScheduleResultRecord {
  if (!isDeepStrictEqual(saved.author, request.author))
    throw new AgentMuxError('The saved result belongs to the original reporting Run. Read its original occurrence.', 'SCHEDULE_INPUT_SOURCE_UNCONFIRMED')
  if (!isDeepStrictEqual(saved.definition, request.definition) || !isDeepStrictEqual(saved.result, request.result))
    throw new AgentMuxError('This occurrence already has a different result. Its original record is retained.', 'SCHEDULE_RESULT_CONFLICT')
  return saved
}

/** Durable Host storage for loop configuration; renderer never owns scheduler truth. */
export class ContinuousProgressLoopStore {
  private writes: Promise<void> = Promise.resolve()
  readonly titles = new AutomationTitles(this)
  get hasWriter() { return !!this.writer }
  constructor(private readonly path: string) {}
  static forUserData(userDataPath: string): ContinuousProgressLoopStore {
    return new ContinuousProgressLoopStore(join(userDataPath, FILE))
  }
  private identity: string | undefined
  private observed: ObservedSource | undefined
  private writer: FileHandle | null | undefined
  private readonly unconfirmed = new Map<string, number>()
  private positionBase: number | undefined
  private sequence = 0

  async claimWriter(): Promise<void> {
    const handle = await open(this.path + '.writer', 'a+', 0o600)
    if (!fileLocks.tryLock(handle.fd)) {
      await handle.close()
      throw new AgentMuxError('Another Host owns this arrangement store. Use its existing scheduler.', 'SCHEDULE_STORAGE_WRITER_BUSY')
    }
    this.writer = handle
    this.positionBase = undefined
    this.titles.clear()
  }

  async releaseWriter(): Promise<void> {
    const writer = this.writer
    this.writer = null
    this.titles.clear()
    if (writer) await writer.close()
  }

  private observeLegacy(raw: Buffer | null): string | null {
    const hash = digest(raw)
    if (this.observed && ('database' in this.observed || this.observed.digest !== hash)) throw sourceConflict()
    this.observed ??= { digest: hash }
    return hash
  }

  private verifyDatabase(db: DatabaseSync, marker: string | null): string {
    const seen = this.observed
    const expected = seen && ('database' in seen ? seen.database : seen.candidate)
    if (seen && !expected || expected && marker && marker !== expected) throw sourceConflict()
    const identity = verifyIdentity(db, expected ?? marker)
    this.observed = { database: identity }
    return identity
  }

  private get identityPath(): string { return this.path + '.identity' }

  private async readIdentity(): Promise<string | null> {
    try {
      const identity = (await readFile(this.identityPath, 'utf8')).trim()
      if (!identity) throw new Error('The arrangement store identity is unconfirmed. Keep its recovery materials.')
      return identity
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  private confirmIdentity(identity: string): Promise<void> {
    return durableWriteFile(this.identityPath, identity + '\n', { requireDirectorySync: true })
  }

  private async readOriginal(): Promise<'sqlite' | Buffer | null> {
    let file: Awaited<ReturnType<typeof open>>
    try { file = await open(this.path, 'r') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const archive = basename(this.path) + '.original-'
      if ((await readdir(dirname(this.path))).some(name => name.startsWith(archive)))
        throw new Error('The original arrangement store is missing. Its import archive is retained for recovery.')
      return null
    }
    try {
      const header = Buffer.alloc(sqliteHeader.length)
      const { bytesRead } = await file.read(header, 0, header.length, 0)
      if (bytesRead === header.length && header.equals(sqliteHeader)) return 'sqlite'
      return await file.readFile()
    } finally { await file.close() }
  }

  private openExistingWriter(): DatabaseSync {
    const exact = pathToFileURL(this.path)
    exact.searchParams.set('mode', 'rw')
    return new DatabaseSync(exact.href)
  }

  /** Only creation IDs are immutable. Find actions in the saved rows, including during a pending write. */
  async load(loopIds?: readonly string[], operationId?: string): Promise<ContinuousProgressLoop[]> {
    if (loopIds?.length === 0 && !operationId) return []
    const identity = await this.readIdentity()
    const original = await this.readOriginal()
    if (original !== 'sqlite') {
      if (identity !== null) throw new Error('The original arrangement database is missing or was replaced. Its recovery materials are retained.')
      const loops = original ? originalLoops(original) : []
      this.observeLegacy(original)
      return loopIds ? loops.filter(loop => loopIds?.includes(loop.loopId) || operationId && loop.lastMutation?.operationId === operationId) : loops
    }
    const db = new DatabaseSync(this.path, { readOnly: true })
    try {
      this.verifyDatabase(db, identity)
      if (this.writer && !loopIds && !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name='arrangement_mutation'").get()) {
        const warn = (error: unknown) => process.emitWarning('The arrangement operation index is unavailable. Saved records remain readable. The Host will retry the index on restart. ' + String(error), { code: 'AUTOMATION_UNCONFIRMED' })
        let writer: DatabaseSync | undefined
        try { writer = this.openExistingWriter() } catch (error) { warn(error) }
        if (writer) try {
          this.verifyDatabase(writer, identity)
          try { writer.exec(mutationIndex) } catch (error) { warn(error) }
        } finally { writer.close() }
      }
      if (loopIds && operationId) {
        const saved = db.prepare(`SELECT id FROM arrangements WHERE ${mutationId}=?`).all(operationId)
        loopIds = [...new Set([...loopIds, ...saved.map(row => String(row.id))])]
      }
      const lookup = db.prepare(loopIds ? 'SELECT id, body FROM arrangements WHERE id=?' : 'SELECT id, body FROM arrangements ORDER BY position')
      const rows = loopIds ? loopIds.flatMap(id => {
        const row = lookup.get(id)
        return row ? [row] : []
      }) : lookup.all()
      return rows.map(savedLoop)
    } finally { db.close() }
  }

  /** Submit exactly the changed rows, in the order the Host captured them. */
  async save(loops: readonly ContinuousProgressLoop[], edits: readonly ScheduleOccurrenceEdit[] = [], transfer?: TakeoverAutomationReceipt, batch?: (db: DatabaseSync) => void): Promise<void> {
    if (!loops.length && !transfer) return
    const changes = loops.map(saveLoop)
    const write = this.writes.then(async () => {
      if (this.writer === null) throw new AgentMuxError('The original arrangement writer has stopped. Retry through its current Host.', 'SCHEDULE_STORAGE_WRITER_BUSY')
      try {
        await this.commit(changes, edits, transfer, batch)
        for (const change of changes) this.unconfirmed.delete(change.id)
      } catch (error) {
        // Even BEGIN can fail before an insert. Keep this turn ahead of later
        // arrivals until the original write is confirmed.
        for (const { id } of changes) if (!this.unconfirmed.has(id)) this.unconfirmed.set(id, ++this.sequence)
        throw error
      }
    })
    this.writes = write.catch(() => {})
    await write
  }

  async flush(): Promise<readonly string[]> {
    await this.writes
    return [...this.unconfirmed.keys()]
  }

  private newPosition(db: DatabaseSync, id: string): number {
    // Gaps left by an earlier writer are valid. Only the first insert needs its high-water mark.
    this.positionBase ??= Number(db.prepare('SELECT COALESCE(MAX(position), 0) AS last FROM arrangements').get()!.last)
    return this.positionBase + (this.unconfirmed.get(id) ?? ++this.sequence)
  }

  private async commit(changes: readonly SavedLoop[], edits: readonly ScheduleOccurrenceEdit[], transfer?: TakeoverAutomationReceipt, batch?: (db: DatabaseSync) => void): Promise<void> {
    const known = this.identity ?? await this.readIdentity()
    if (known === null) {
      const original = await this.readOriginal()
      if (original !== 'sqlite') {
        if (batch) throw new AgentMuxError('The Automation batch store is unconfirmed.', 'CONTROL_UNAVAILABLE')
        this.identity = await this.install(original, changes, edits, transfer)
        return
      }
    }
    const db = this.openExistingWriter()
    try {
      const identity = this.verifyDatabase(db, known)
      // A complete database can be visible after an interrupted rename. The
      // owner receipt confirms the directory before it enables another write.
      if (known === null) await this.confirmIdentity(identity)
      else if (this.identity === undefined) {
        const directory = await open(dirname(this.path), 'r')
        try { await directory.sync() } finally { await directory.close() }
      }
      this.identity = identity
      transaction(db, () => {
        writeLoops(db, changes, edits, id => this.newPosition(db, id))
        if (transfer) writeAutomationTransfer(db, transfer)
        batch?.(db)
      })
    } finally { db.close() }
  }

  private async install(raw: Buffer | null, changes: readonly SavedLoop[], edits: readonly ScheduleOccurrenceEdit[], transfer?: TakeoverAutomationReceipt): Promise<string> {
    const originals = raw ? originalLoops(raw) : []
    const sourceDigest = this.observeLegacy(raw)
    const identity = mintObjectId()
    this.observed = { digest: sourceDigest, candidate: identity }
    if (raw) await durableWriteFile(this.path + '.original-' + sourceDigest, raw, { requireDirectorySync: true })
    const candidateRoot = await mkdtemp(join(dirname(this.path), '.arrangements-'))
    try {
      const candidate = join(candidateRoot, 'store.sqlite')
      const db = new DatabaseSync(candidate)
      try {
        transaction(db, () => {
          db.exec(schema)
          db.prepare('INSERT INTO arrangement_owner VALUES (1, ?)').run(identity)
          writeLoops(db, originals.map(saveLoop))
          writeLoops(db, changes, edits, id => this.newPosition(db, id))
          if (transfer) writeAutomationTransfer(db, transfer)
        })
      } finally { db.close() }
      const current = await this.readOriginal()
      if (current === 'sqlite' || digest(current) !== sourceDigest) throw sourceConflict()
      await durableWriteFile(this.path, await readFile(candidate), { requireDirectorySync: true })
      this.observed = { database: identity }
      await this.confirmIdentity(identity)
      return identity
    } finally { await rm(candidateRoot, { recursive: true, force: true }) }
  }

  async readOccurrenceEdit(operationId: string): Promise<ScheduleOccurrenceEdit | null> {
    const marker = this.identity ?? await this.readIdentity()
    if (marker === null && await this.readOriginal() !== 'sqlite') return null
    const db = new DatabaseSync(this.path, { readOnly: true })
    try {
      this.verifyDatabase(db, marker)
      return readOccurrenceEdit(db, operationId)
    } finally { db.close() }
  }

  /** Read the exact durable rule under the metadata transaction, including on legacy import. */
  readArrangement(db: DatabaseSync, id: string) {
    const row = db.prepare('SELECT id, body FROM arrangements WHERE id=?').get(id)
    return row && savedLoop(row)
  }

  /** Serialize Automation metadata and receipts with the original arrangement writer. */
  async writeBatch(write: (db: DatabaseSync) => void, authorize?: () => Promise<void>): Promise<void> {
    const writer = this.writer
    const assertWriter = () => {
      if (!writer || writer !== this.writer) throw new AgentMuxError('The original arrangement writer is unavailable.', 'SCHEDULE_STORAGE_WRITER_BUSY')
    }
    const pending = this.writes.then(async () => {
      if (authorize) await authorize()
      assertWriter()
      if (!this.identity) {
        await this.commit([], [])
        if (authorize) await authorize()
        assertWriter()
      }
      await this.commit([], [], undefined, write)
    })
    this.writes = pending.catch(() => {})
    await pending
  }

  async readAutomationTransfer(operationId: string): Promise<TakeoverAutomationReceipt | null> {
    return this.readReceipt(db => readAutomationTransfer(db, operationId))
  }

  async readReceipt<T>(read: (db: DatabaseSync) => T | null): Promise<T | null> {
    const marker = this.identity ?? await this.readIdentity()
    if (marker === null && await this.readOriginal() !== 'sqlite') return null
    const db = new DatabaseSync(this.path, { readOnly: true })
    try {
      this.verifyDatabase(db, marker)
      return read(db)
    } finally { db.close() }
  }

  private async withResults<T>(read: (db?: DatabaseSync) => T): Promise<T> {
    const path = this.path + '.results.sqlite'
    try { await stat(path) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return read(); throw error }
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      db.exec('BEGIN')
      return read(db)
    } finally { db.close() }
  }

  async readResult(reference: ScheduleOccurrenceReference): Promise<ScheduleResultRecord | null> {
    return this.withResults(db => db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='occurrence_results'").get()
      ? this.getResult(db, reference) : null)
  }

  async timeline(query: TimelineQuery) {
    return this.withResults(db => readTimeline(db, query))
  }

  async publishResult(record: ScheduleResultRecord, assertCurrent: () => Promise<void>): Promise<ScheduleResultRecord> {
    const path = this.path + '.results.sqlite'
    await assertCurrent()
    try { await (await open(path, 'wx', 0o600)).close() }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    await assertCurrent()
    const db = new DatabaseSync(path)
    try {
      db.exec('PRAGMA synchronous=EXTRA; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS occurrence_results (key TEXT PRIMARY KEY, body TEXT NOT NULL)')
      const key = continuousProgressRequestDigest(record.reference)
      const inserted = db.prepare('INSERT INTO occurrence_results (key, body) VALUES (?, ?) ON CONFLICT(key) DO NOTHING')
        .run(key, JSON.stringify(record))
      const saved = this.getResult(db, record.reference)
      if (!saved) throw new AgentMuxError('The original result could not be read after saving. Check the same occurrence.', 'SCHEDULE_RESULT_STORAGE_INVALID')
      const confirmed = reconcileScheduleResult(saved, record)
      if (inserted.changes) indexTimeline(db, key, confirmed)
      db.exec('COMMIT')
      return confirmed
    } finally { db.close() }
  }

  private getResult(db: DatabaseSync, reference: ScheduleOccurrenceReference): ScheduleResultRecord | null {
    const key = continuousProgressRequestDigest(reference)
    const row = db.prepare('SELECT body FROM occurrence_results WHERE key = ?').get(key)
    if (!row) return null
    const record = parseScheduleResultRecord(JSON.parse(String(row.body)), 'SCHEDULE_RESULT_STORAGE_INVALID')
    if (continuousProgressRequestDigest(record.reference) !== key)
      throw new AgentMuxError('The original occurrence result is unconfirmed. Its stored bytes are retained.', 'SCHEDULE_RESULT_STORAGE_INVALID')
    return record
  }
}
