import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import type { AgentMuxLifecycleReservation, AgentMuxRetiredAgentSession } from './agent-session-store.js'
import type { AgentMuxRunRef, AgentMuxStoredAgentSession } from './types.js'
import { AgentMuxError } from './errors.js'

export type AgentSessionStoreDocument = {
  version: 5
  sessions: AgentMuxStoredAgentSession[]
  reservations: AgentMuxLifecycleReservation[]
  retiredRuns: AgentMuxRunRef[]
  retiredAgentSessions: AgentMuxRetiredAgentSession[]
}

export function nativeBindingKey(session: AgentMuxStoredAgentSession): string | null {
  const handle = session.nativeHandle
  return !handle ? null : handle.kind === 'provider'
    ? JSON.stringify(['provider', handle.providerId, handle.sessionId])
    : JSON.stringify(['acp', handle.adapterId, handle.sessionId])
}

function mismatch(table: string): never {
  throw new AgentMuxError('The candidate Session database did not preserve original bindings in ' + table +
    '. The original document is retained. Review the original store before retrying.', 'INVALID_AGENT_SESSION_STORE')
}

// The strict decoder owns normalization. Compare its semantic identities to
// the same keys used by a subsequent lookup, before publishing the candidate.
export function verifySessionImportBindings(db: DatabaseSync, original: AgentSessionStoreDocument) {
  function count(table: string, expected: number) {
    if (db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n !== expected) mismatch(table)
  }

  // These records are stored whole, including expectedRun, preparedSession,
  // expectedRetirement and deletion receipts. Do not maintain a partial field list.
  function records<T>(table: string, rows: T[], key: (row: T) => string) {
    count(table, rows.length)
    const find = db.prepare(`SELECT json FROM ${table} WHERE id=?`)
    for (const row of rows) {
      const json = find.get(key(row))?.json
      if (typeof json !== 'string' || !isDeepStrictEqual(JSON.parse(json), JSON.parse(JSON.stringify(row)))) mismatch(table)
    }
  }
  records('reservations', original.reservations, row => row.agentSessionId)
  records('retired_sessions', original.retiredAgentSessions, row => row.agentSessionId)
  records('retired_runs', original.retiredRuns, row => row.runId)

  count('sessions', original.sessions.length)
  const metadata = db.prepare('SELECT json FROM sessions WHERE id=?')
  const runOwner = db.prepare('SELECT session_id FROM run_bindings WHERE run_id=?')
  const nativeOwner = db.prepare('SELECT session_id FROM native_bindings WHERE native_key=?')
  let runs = 0, handles = 0
  for (const session of original.sessions) {
    const id = session.agentSessionId
    const json = metadata.get(id)?.json
    if (typeof json !== 'string') mismatch('sessions')
    const row = JSON.parse(json)
    if (row.agentSessionId !== id || row.hostId !== session.hostId || row.providerId !== session.providerId ||
        row.executorId !== session.executorId || row.run?.runId !== session.run.runId ||
        !isDeepStrictEqual(row.retiredRuns, session.retiredRuns) || !isDeepStrictEqual(row.nativeHandle, session.nativeHandle))
      mismatch('sessions')
    for (const run of [session.run, ...session.retiredRuns]) {
      if (runOwner.get(run.runId)?.session_id !== id) mismatch('run_bindings')
      runs++
    }
    const native = nativeBindingKey(session)
    if (native !== null) {
      if (nativeOwner.get(native)?.session_id !== id) mismatch('native_bindings')
      handles++
    }
  }
  for (const run of original.retiredRuns) {
    if (runOwner.get(run.runId)?.session_id !== null) mismatch('run_bindings')
    runs++
  }
  count('run_bindings', runs)
  count('native_bindings', handles)
}
