import { optionalInputEpoch } from '@agentmux/core/prompt-condition'
import { join } from 'node:path'
import { open, readFile, stat } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError, continuousProgressRequestDigest, durableWriteFile, parseScheduleResultRecord } from '@agentmux/core'
import type { ContinuousProgressLoop, ScheduleOccurrenceReference, ScheduleResultRecord } from '@agentmux/core'

import { validateContinuousProgressTaskSource } from './continuous-progress-task-source.js'
import { isAgentSchedule, parseGoalContinuationLoop, parseScheduleRecord, validateContinuousProgressPause } from '@agentmux/core'



const FILE = 'continuous-progress-loops.json'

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
  constructor(private readonly path: string) {}
  static forUserData(userDataPath: string): ContinuousProgressLoopStore {
    return new ContinuousProgressLoopStore(join(userDataPath, FILE))
  }
  async load(): Promise<ContinuousProgressLoop[]> {
    try {
      const raw = JSON.parse(await readFile(this.path, 'utf8')) as unknown
      if (!Array.isArray(raw)) throw new Error('Continuous progress loop store must contain an array.')
      for (const item of raw) {
        if (!item || typeof item !== 'object' || !['loopId', 'hostId', 'workspacePath', 'prompt', ...(item.moteWork?.kind === 'internal' ? [] : ['agentSessionId', 'providerId'])].every(key => typeof item[key] === 'string' && item[key].trim()) ||
            !Number.isFinite(item.intervalMs) || item.intervalMs <= 0 || !Number.isFinite(item.nextCheckAt) ||
            !['active', 'paused', 'stopped'].includes(item.status)) throw new Error('Continuous progress configuration is unconfirmed. Its stored records are kept; review the loop configuration.')
        optionalInputEpoch(item.inputEpoch)
        if (item.taskSource !== undefined) validateContinuousProgressTaskSource(item.taskSource)
        if (item.pause !== undefined) validateContinuousProgressPause(item.pause)
        if (isAgentSchedule(item)) parseScheduleRecord(item)
        if (item.taskSource?.kind === 'goal') parseGoalContinuationLoop(item)
        else if (!isAgentSchedule(item) && item.lastMutation !== undefined) parseScheduleRecord(item)
      }
      return raw as ContinuousProgressLoop[]
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
  async save(loops: readonly ContinuousProgressLoop[]): Promise<void> {
    const content = `${JSON.stringify(loops, null, 2)}\n`
    const write = this.writes.then(() => durableWriteFile(this.path, content, { requireDirectorySync: true }))
    this.writes = write.catch(() => {})
    await write
  }

  async readResult(reference: ScheduleOccurrenceReference): Promise<ScheduleResultRecord | null> {
    const path = this.path + '.results.sqlite'
    try { await stat(path) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='occurrence_results'").get()) return null
      return this.getResult(db, reference)
    } finally { db.close() }
  }

  async publishResult(record: ScheduleResultRecord, assertCurrent: () => Promise<void>): Promise<ScheduleResultRecord> {
    const path = this.path + '.results.sqlite'
    await assertCurrent()
    try { await (await open(path, 'wx', 0o600)).close() }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    await assertCurrent()
    const db = new DatabaseSync(path)
    try {
      db.exec('PRAGMA synchronous=EXTRA; CREATE TABLE IF NOT EXISTS occurrence_results (key TEXT PRIMARY KEY, body TEXT NOT NULL)')
      db.prepare('INSERT INTO occurrence_results (key, body) VALUES (?, ?) ON CONFLICT(key) DO NOTHING')
        .run(continuousProgressRequestDigest(record.reference), JSON.stringify(record))
      const saved = this.getResult(db, record.reference)
      if (!saved) throw new AgentMuxError('The original result could not be read after saving. Check the same occurrence.', 'SCHEDULE_RESULT_STORAGE_INVALID')
      return reconcileScheduleResult(saved, record)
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
