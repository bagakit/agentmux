import { isDeepStrictEqual } from 'node:util'
import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError } from '../errors.js'
import type { AgentMuxStoredAgentSession } from '../types.js'
import { normalizeAgentContinuityOperation, type AgentMuxContinuityOperation, type AgentMuxContinuityPendingReason } from './continuity-contract.js'
import { continuityExecutorEntries } from './executor.js'

const policyReasons = ['active-manual', 'idle-unknown', 'not-active', 'idle-window-expired', 'resume-disabled'] as const satisfies readonly AgentMuxContinuityPendingReason[]
type PolicyPauseReason = typeof policyReasons[number]
export type ArchivedStartupObservation = AgentMuxContinuityOperation & { kind: 'pending'; reason: PolicyPauseReason }

function policyPauseReason(reason: string): reason is PolicyPauseReason {
  return (policyReasons as readonly string[]).includes(reason)
}
const receiptFields = new Set(['operationId', 'agentSessionId', 'trigger', 'policy', 'previousRun', 'nativeTarget',
  'admittedAt', 'observedAt', 'rechecks', 'kind', 'reason', 'evidence', 'supervision', 'inputEpoch'])
const supervisionFields = new Set(['phase', 'activeAttemptOperationId', 'attemptCount', 'attemptLimit', 'observedAt', 'reason'])

export const startupObservationHistorySchema = `CREATE TABLE IF NOT EXISTS startup_observation_history (
  session_id TEXT NOT NULL, operation_id TEXT NOT NULL, json TEXT NOT NULL, executor_json TEXT,
  PRIMARY KEY(session_id, operation_id));`

export function hasStartupObservationHistory(db: DatabaseSync): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='startup_observation_history'").get())
}

/** Only a superseded, no-action startup decision may leave the active operation set. */
export function archiveStartupObservations(db: DatabaseSync, session: AgentMuxStoredAgentSession,
  operationIds: Iterable<string> = Object.keys(session.continuityOperations ?? {})): AgentMuxStoredAgentSession {
  const operations = session.continuityOperations
  if (!operations) return session
  const executors = continuityExecutorEntries(session.continuityExecutors)
  let kept: typeof operations | undefined
  let keptExecutors: typeof executors
  let references: Set<string | undefined> | undefined
  for (const id of operationIds) {
    const operation = operations[id]
    const supervision = operation?.supervision
    if (!operation || id === session.continuity?.operationId ||
        operation.trigger !== 'startup' || operation.kind !== 'pending' || !policyPauseReason(operation.reason) ||
        !['run-ended', 'run-missing'].includes(operation.evidence.kind) ||
        supervision?.phase !== 'paused' || supervision.attemptCount !== 0 ||
        supervision.activeAttemptOperationId !== id || supervision.reason !== operation.reason ||
        !Object.keys(operation).every(field => receiptFields.has(field)) ||
        !Object.keys(supervision).every(field => supervisionFields.has(field))) continue
    references ??= new Set(Object.values(operations).flatMap(other => [
      other.intentOperationId,
      other.supervision?.activeAttemptOperationId === other.operationId ? undefined : other.supervision?.activeAttemptOperationId
    ]))
    if (references.has(id)) continue
    if (!kept && !hasStartupObservationHistory(db)) return session
    const identity = normalizeAgentContinuityOperation(operation)
    if (identity.operationId !== id || identity.agentSessionId !== session.agentSessionId) throw invalidHistory()
    const executor = executors && Object.hasOwn(executors, id) ? JSON.stringify(executors[id]) ?? null : null
    const inserted = db.prepare('INSERT INTO startup_observation_history VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .run(session.agentSessionId, id, JSON.stringify(operation), executor)
    if (inserted.changes === 0) {
      const existing = db.prepare('SELECT json,executor_json FROM startup_observation_history WHERE session_id=? AND operation_id=?')
        .get(session.agentSessionId, id)
      if (!existing || executor !== null && existing.executor_json !== executor ||
          !isDeepStrictEqual(parseArchivedStartupObservation(existing.json, session.agentSessionId, id), identity)) throw invalidHistory()
    }
    kept ??= { ...operations }
    delete kept[id]
    if (executor !== null) {
      keptExecutors ??= { ...executors }
      delete keptExecutors[id]
    }
  }
  return kept ? { ...session, continuityOperations: kept, ...(keptExecutors ? { continuityExecutors: keptExecutors } : {}) } : session
}

export function migrateStartupObservationHistory(db: DatabaseSync): boolean {
  if (hasStartupObservationHistory(db)) return false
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
      const projected = archiveStartupObservations(db, session)
      if (projected !== session) update.run(JSON.stringify(projected), row.id!)
      after = session.agentSessionId
    }
  }
  return true
}

function invalidHistory(): AgentMuxError {
  return new AgentMuxError('The original startup observation history is unconfirmed.', 'INVALID_AGENT_SESSION_STORE')
}

function parseArchivedStartupObservation(json: unknown, sessionId: string, operationId: string): ArchivedStartupObservation {
  const operation = normalizeAgentContinuityOperation(JSON.parse(String(json)))
  if (operation.agentSessionId !== sessionId || operation.operationId !== operationId ||
      operation.kind !== 'pending' || !policyPauseReason(operation.reason)) throw invalidHistory()
  return { ...operation, kind: operation.kind, reason: operation.reason }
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
