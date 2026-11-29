import { isDeepStrictEqual } from 'node:util'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { AgentMuxError } from '../errors.js'
import type { AgentMuxStoredAgentSession } from '../types.js'
import { normalizeAgentContinuityOperation, type AgentMuxContinuityOperation } from './continuity-contract.js'
import { continuityExecutorEntries } from './executor.js'
import { isStartupObservation, referencedOperations, retiredStartupObservations, type ArchivedStartupObservation } from './startup-observation-contract.js'

export const startupObservationHistorySchema = `CREATE TABLE IF NOT EXISTS startup_observation_history (
  session_id TEXT NOT NULL, operation_id TEXT NOT NULL, json TEXT NOT NULL, executor_json TEXT,
  PRIMARY KEY(session_id, operation_id));`

function hasStartupObservationHistory(db: DatabaseSync): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='startup_observation_history'").get())
}

/** Operation and private executor always change residency together. */
export function withoutStartupObservations(session: AgentMuxStoredAgentSession, ids: readonly string[]): AgentMuxStoredAgentSession {
  if (!ids.length) return session
  const operations = { ...session.continuityOperations }
  const entries = continuityExecutorEntries(session.continuityExecutors)
  const executors = entries && { ...entries }
  for (const id of ids) {
    delete operations[id]
    if (executors) delete executors[id]
  }
  return { ...session, continuityOperations: operations, ...(executors ? { continuityExecutors: executors } : {}) }
}

/** Only a superseded, no-action startup decision may leave the active operation set. */
function archiveStartupObservations(db: DatabaseSync, session: AgentMuxStoredAgentSession,
  operationIds: Iterable<string>): AgentMuxStoredAgentSession {
  const operations = session.continuityOperations
  if (!operations) return session
  const executors = continuityExecutorEntries(session.continuityExecutors)
  const archived: string[] = []
  let references: Set<string> | undefined
  let insert: StatementSync | undefined
  for (const id of operationIds) {
    const operation = operations[id]
    if (!operation || id === session.continuity?.operationId || !isStartupObservation(operation)) continue
    if (operation.kind === 'pending') {
      references ??= referencedOperations(session)
      if (references.has(id)) continue
    }
    if (!insert && !hasStartupObservationHistory(db)) return session
    const identity = normalizeAgentContinuityOperation(operation)
    if (identity.operationId !== id || identity.agentSessionId !== session.agentSessionId) throw invalidHistory()
    const executor = executors && Object.hasOwn(executors, id) ? JSON.stringify(executors[id]) ?? null : null
    insert ??= db.prepare('INSERT INTO startup_observation_history VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
    const inserted = insert.run(session.agentSessionId, id, JSON.stringify(operation), executor)
    if (inserted.changes === 0) {
      const existing = db.prepare('SELECT json,executor_json FROM startup_observation_history WHERE session_id=? AND operation_id=?')
        .get(session.agentSessionId, id)
      if (!existing || executor !== null && existing.executor_json !== executor ||
          !isDeepStrictEqual(parseArchivedStartupObservation(existing.json, session.agentSessionId, id), identity)) throw invalidHistory()
    }
    archived.push(id)
  }
  return withoutStartupObservations(session, archived)
}

// A paused decision can be controlled explicitly. A pure running observation
// can return unchanged when its original Run is restored. Neither frees the ID.
function sameStartupRequest(original: ArchivedStartupObservation, next: AgentMuxContinuityOperation): boolean {
  if (original.kind !== 'pending') return isDeepStrictEqual(original, next)
  const { supervision, nextActionAt, rechecks, ...identity } = next
  const { supervision: _original, rechecks: _rechecks, ...expected } = original
  return !!supervision && isDeepStrictEqual(identity, expected)
}

/** Serial writer state. History work is never a precondition for an unrelated acknowledgement. */
export class StartupObservationHistory {
  private checked = false
  private retired: Map<string, { metadata: AgentMuxStoredAgentSession; ids: Set<string> }> | undefined
  migrated = false

  forget(id: string): void { this.retired?.delete(id) }
  release(): void { this.retired = undefined }

  prepare(db: DatabaseSync, current: AgentMuxStoredAgentSession | null, session: AgentMuxStoredAgentSession,
    replace: boolean): AgentMuxStoredAgentSession {
    const id = session.agentSessionId
    const operations = session.continuityOperations
    const ids = Object.keys(operations ?? {})
    // A prepared Start can still carry an older metadata cut. An unchanged
    // archived observation from that cut must not reappear as active history.
    const incoming = current ? ids.filter(key => !current.continuityOperations?.[key]) : []
    const previous = current?.continuity?.operationId
    const changed = !current || replace ? ids : previous ? [previous, ...incoming] : incoming
    let metadata = archiveStartupObservations(db, session, changed.filter(key => operations?.[key]?.kind === 'pending'))
    const cold = retiredStartupObservations(metadata)
    const unchanged: string[] = []
    for (const key of incoming) {
      const next = metadata.continuityOperations?.[key]
      if (!next) continue
      const original = readArchivedStartupObservation(db, id, key)
      if (!original) continue
      const executor = continuityExecutorEntries(metadata.continuityExecutors)?.[key]
      const staysCold = cold.delete(key)
      if (!sameStartupRequest(original.operation, next) ||
          (!staysCold || executor !== undefined) && !isDeepStrictEqual(original.executor, executor)) {
        throw new AgentMuxError('The operation already belongs to an original startup observation. Its Run and receipt are kept.',
          next.action === 'restart' ? 'AGENT_RESTART_CONFLICT' : 'AGENT_CONTINUITY_OPERATION_CONFLICT')
      }
      if (staysCold) unchanged.push(key)
      else db.prepare('DELETE FROM startup_observation_history WHERE session_id=? AND operation_id=?').run(id, key)
    }
    metadata = withoutStartupObservations(metadata, unchanged)
    if (cold.size) {
      this.retired ??= new Map()
      this.retired.set(id, { metadata, ids: cold })
    } else this.forget(id)
    return metadata
  }

  afterCommit(db: DatabaseSync): void {
    if (this.checked && !this.retired?.size) return
    const firstWrite = !this.checked
    this.checked = true
    try {
      if (!hasStartupObservationHistory(db)) {
        // A failed database-wide conversion must not run on every unrelated save.
        // Another writer can create it, and reopening retries the original rows.
        if (!firstWrite) return
        db.exec('BEGIN IMMEDIATE')
        migrateStartupObservationHistory(db)
        db.exec('COMMIT')
        this.migrated = true
      } else if (this.retired?.size) {
        db.exec('BEGIN IMMEDIATE')
        const update = db.prepare('UPDATE sessions SET json=? WHERE id=? AND json=?')
        const published = new Map<AgentMuxStoredAgentSession, AgentMuxStoredAgentSession>()
        for (const [id, { metadata, ids }] of this.retired) {
          const projected = archiveStartupObservations(db, metadata, ids)
          if (!update.run(JSON.stringify(projected), id, JSON.stringify(metadata)).changes) throw invalidHistory()
          published.set(metadata, projected)
        }
        db.exec('COMMIT')
        // These snapshots are writer-owned until the original commit callback.
        for (const [metadata, projected] of published) Object.assign(metadata, projected)
      }
    } catch (error) {
      try { if (db.isTransaction) db.exec('ROLLBACK') }
      catch (cleanup) {
        process.emitWarning(String(cleanup), { code: 'STARTUP_OBSERVATION_HISTORY_CLEANUP_UNCONFIRMED' })
      }
      process.emitWarning(String(error), { code: 'STARTUP_OBSERVATION_HISTORY_UNCONFIRMED' })
    }
  }
}

function migrateStartupObservationHistory(db: DatabaseSync): void {
  db.exec(startupObservationHistorySchema)
  const update = db.prepare('UPDATE sessions SET json=? WHERE id=?')
  const page = db.prepare("SELECT id,json FROM sessions WHERE id>? AND json_type(json,'$.continuityOperations')='object' ORDER BY id LIMIT 16")
  let after = ''
  for (;;) {
    const rows = page.all(after)
    if (!rows.length) break
    for (const row of rows) {
      const session = JSON.parse(String(row.json)) as AgentMuxStoredAgentSession
      if (session.agentSessionId !== row.id) throw invalidHistory()
      const pauses = Object.keys(session.continuityOperations!).filter(id => session.continuityOperations![id]?.kind === 'pending')
      const projected = archiveStartupObservations(db, session, [...pauses, ...retiredStartupObservations(session)])
      if (projected !== session) update.run(JSON.stringify(projected), row.id!)
      after = session.agentSessionId
    }
  }
}

function invalidHistory(): AgentMuxError {
  return new AgentMuxError('The original startup observation history is unconfirmed.', 'INVALID_AGENT_SESSION_STORE')
}

function parseArchivedStartupObservation(json: unknown, sessionId: string, operationId: string): ArchivedStartupObservation {
  const operation = normalizeAgentContinuityOperation(JSON.parse(String(json)))
  if (operation.agentSessionId !== sessionId || operation.operationId !== operationId ||
      !isStartupObservation(operation)) throw invalidHistory()
  return operation
}

export function readArchivedStartupObservation(db: DatabaseSync, sessionId: string, operationId: string):
  { operation: ArchivedStartupObservation; executor?: unknown } | null {
  if (!hasStartupObservationHistory(db)) return null
  const row = db.prepare('SELECT json,executor_json FROM startup_observation_history WHERE session_id=? AND operation_id=?').get(sessionId, operationId)
  return row ? { operation: parseArchivedStartupObservation(row.json, sessionId, operationId),
    ...(row.executor_json === null ? {} : { executor: JSON.parse(String(row.executor_json)) as unknown }) } : null
}

export function readArchivedStartupObservations(db: DatabaseSync, sessionId: string): Record<string, AgentMuxContinuityOperation> {
  if (!hasStartupObservationHistory(db)) return {}
  return Object.fromEntries(db.prepare('SELECT operation_id,json FROM startup_observation_history WHERE session_id=?')
    .all(sessionId).map(row => {
      const operationId = String(row.operation_id)
      return [operationId, parseArchivedStartupObservation(row.json, sessionId, operationId)]
    }))
}

export function readArchivedStartupExecutors(db: DatabaseSync, sessionId: string): Record<string, unknown> {
  if (!hasStartupObservationHistory(db)) return {}
  return Object.fromEntries(db.prepare('SELECT operation_id,executor_json FROM startup_observation_history WHERE session_id=? AND executor_json IS NOT NULL')
    .all(sessionId).map(row => [String(row.operation_id), JSON.parse(String(row.executor_json)) as unknown]))
}
