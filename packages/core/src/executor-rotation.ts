import type { DatabaseSync } from 'node:sqlite'
import { parseExecutorSelection, type AgentExecutorRotationSummary } from './executor-configuration.js'
import { agentLifecycleOperationIdentity } from './agent-session-identity.js'
import type { AgentMuxLifecycleReservation } from './agent-session-store.js'
import { AgentMuxError } from './errors.js'

export type ExecutorScope = { providerId: string; executorId: string }
export type ExecutorCreationIntent = { createOperationId: string; intentDigest: string }
export type ExecutorTurnRequest = ExecutorScope & ExecutorCreationIntent & {
  reservation: AgentMuxLifecycleReservation
  rotation: AgentExecutorRotationSummary
  afterMissing?: string
}
export type ExecutorTurn = { id: string; attempted: string[]; replayed?: true }
export type ExecutorActivity = { cursor?: string; last?: ExecutorTurn; active: Map<string, number> }
type RecordedTurn = ExecutorTurn & { scope: string; sid: string; digest: string; operation: string }
const partition = ({ providerId, executorId }: ExecutorScope) => JSON.stringify([providerId, executorId])

function assignmentConflict() {
  return new AgentMuxError(
    'This creation already has a different Executor assignment. Retry the original request or use a new operation for the changed configuration.',
    'AGENT_CREATION_OPERATION_CONFLICT')
}

function order(rotation: AgentExecutorRotationSummary, activity: ExecutorActivity, prior?: ExecutorTurn): string[] {
  const ids = rotation.profiles.map(p => p.id)
  const cursor = prior?.attempted[0] ?? activity.cursor
  const start = rotation.strategy === 'priority' || !cursor ? 0 : ids.indexOf(cursor) + 1
  const unavailable = new Set([...rotation.profiles.filter(p => p.disabled).map(p => p.id), ...(prior?.attempted ?? [])])
  const enabled = [...ids.slice(start), ...ids.slice(0, start)].filter(id => !unavailable.has(id))
  if (rotation.strategy === 'least-active') enabled.sort((a, b) => (activity.active.get(a) ?? 0) - (activity.active.get(b) ?? 0))
  return enabled
}

/** This dry run reads only the public profile IDs. A draft can never reserve a turn. */
export function previewExecutorRotation(rotation: AgentExecutorRotationSummary, activity: ExecutorActivity): AgentExecutorRotationSummary {
  const nextId = order(rotation, activity)[0]
  return { ...rotation, ...(nextId ? { nextId } : {}), ...(activity.last ? { last: activity.last } : {}),
    profiles: rotation.profiles.map(p => ({ ...p, active: activity.active.get(p.id) ?? 0 })) }
}

function select(request: ExecutorTurnRequest, current: AgentMuxLifecycleReservation | undefined | null,
  previous: RecordedTurn | undefined, activity: () => ExecutorActivity): RecordedTurn {
  const { reservation, rotation, afterMissing, intentDigest } = request
  const { agentSessionId: sid, operationId: operation } = reservation
  const scope = partition(request)
  if (current?.kind !== 'create' || current.operationId !== operation || current.reservationId !== reservation.reservationId ||
      current.ownerId !== reservation.ownerId || current.preparedCreation || current.preparedDispatch || current.ownerReleased)
    throw new AgentMuxError('Keep the original creation and inspect its current reservation.', 'STALE_AGENT_SESSION')
  if (operation !== agentLifecycleOperationIdentity('create', sid, request.createOperationId) ||
      previous && (previous.scope !== scope || previous.sid !== sid || previous.digest !== intentDigest))
    throw assignmentConflict()
  if (previous && afterMissing === undefined) return previous
  if (afterMissing !== undefined && (!previous || previous.id !== afterMissing || !rotation.fallback))
    throw new AgentMuxError('The original Executor choice has changed.', 'AGENT_CREATION_OPERATION_CONFLICT')
  const id = order(rotation, activity(), previous)[0]
  if (!id) {
    if (previous) throw missingProfiles(rotation, previous.attempted)
    throw new AgentMuxError('All Executor profiles are paused. Enable a profile to create a new Session.', 'EXECUTOR_PROFILES_PAUSED')
  }
  return { scope, sid, operation, digest: intentDigest, id, attempted: [...(previous?.attempted ?? []), id] }
}

export function missingProfiles(rotation: AgentExecutorRotationSummary, attempted: string[]) {
  const labels = new Map(rotation.profiles.map(profile => [profile.id, profile.label]))
  return new AgentMuxError(attempted.map(id => (labels.get(id) ?? id) + ' — executable missing').join('\n'),
    'AGENT_NOT_FOUND', 'executor-missing')
}

// A prior assignment can outlive its reservation after preparation or Start.
// Without proof that neither happened, another owner may only retry that choice.
function assignment(turn: RecordedTurn, previous?: RecordedTurn): ExecutorTurn {
  return { ...publicTurn(turn), ...(turn === previous ? { replayed: true as const } : {}) }
}

const publicTurn = ({ id, attempted }: ExecutorTurn): ExecutorTurn => ({ id, attempted: [...attempted] })

export class MemoryExecutorTurns {
  private readonly turns = new Map<string, RecordedTurn>()
  private readonly owners = new Map<string, string>()
  private readonly last = new Map<string, string>()
  private readonly bindings = new Map<string, Map<string, string>>()
  private readonly bySession = new Map<string, RecordedTurn>()
  /** Admission, release and restoration update the active projection synchronously with the store. */
  unbind(sid: string) {
    const turn = this.bySession.get(sid)
    if (turn) this.bindings.get(turn.scope)?.delete(sid)
    this.bySession.delete(sid)
  }
  bind(operation: string) {
    const turn = this.turns.get(operation)
    if (!turn) return
    this.unbind(turn.sid)
    let active = this.bindings.get(turn.scope)
    if (!active) this.bindings.set(turn.scope, active = new Map())
    active.set(turn.sid, turn.id)
    this.bySession.set(turn.sid, turn)
  }
  creationSessionId(createOperationId: string) { return this.owners.get(createOperationId) }
  assertIntent(operation: string, intentDigest: string) {
    const original = this.turns.get(operation)
    if (original && original.digest !== intentDigest) throw assignmentConflict()
  }
  activity(scope: ExecutorScope): ExecutorActivity {
    const key = partition(scope), active = new Map<string, number>()
    const operation = this.last.get(key), last = operation && this.turns.get(operation)
    if (!last) return { active }
    for (const id of this.bindings.get(key)?.values() ?? []) active.set(id, (active.get(id) ?? 0) + 1)
    return { active, cursor: last.attempted[0]!, last: publicTurn(last) }
  }
  assign(request: ExecutorTurnRequest, current?: AgentMuxLifecycleReservation): ExecutorTurn {
    const op = request.reservation.operationId
    const previous = this.turns.get(op)
    const turn = select(request, current, previous, () => this.activity(request))
    if (!previous) this.last.set(turn.scope, op)
    this.owners.set(request.createOperationId, turn.sid)
    this.turns.set(op, turn)
    this.bind(op)
    return assignment(turn, previous)
  }
}

// One row per original operation, never argv, environment, prompt or Session JSON. The
// sequence represents the first choice. Falling back changes the binding, never the cursor.
// Keep the live index in the same transaction as commit, retirement, reopen and cleanup.
const schema = `
  CREATE TABLE IF NOT EXISTS executor_turns (
    sequence INTEGER PRIMARY KEY, operation TEXT NOT NULL UNIQUE, scope TEXT NOT NULL, sid TEXT NOT NULL,
    digest TEXT NOT NULL, profile TEXT NOT NULL, attempted TEXT NOT NULL, live INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS executor_turn_creations (
    creation_operation TEXT PRIMARY KEY, operation TEXT NOT NULL UNIQUE) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS executor_turn_order ON executor_turns(scope, sequence);
  CREATE INDEX IF NOT EXISTS executor_turn_live ON executor_turns(scope, profile) WHERE live = 1;
  CREATE INDEX IF NOT EXISTS executor_turn_session ON executor_turns(sid);
  CREATE TRIGGER IF NOT EXISTS executor_release AFTER DELETE ON reservations
    WHEN NOT EXISTS (SELECT 1 FROM sessions WHERE id = OLD.id)
    BEGIN UPDATE executor_turns SET live = 0 WHERE sid = OLD.id AND live = 1; END;
  CREATE TRIGGER IF NOT EXISTS executor_retire AFTER DELETE ON sessions
    BEGIN UPDATE executor_turns SET live = 0 WHERE sid = OLD.id AND live = 1; END;
  CREATE TRIGGER IF NOT EXISTS executor_activate AFTER INSERT ON sessions
    WHEN EXISTS (SELECT 1 FROM executor_turns WHERE sid = NEW.id AND live = 0)
    BEGIN UPDATE executor_turns SET live = 1 WHERE sid = NEW.id AND digest = json_extract(NEW.json,'$.creation.intentDigest'); END;`

function hasTable(db: DatabaseSync, table: string) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)
}

// The original lifecycle operation is derived from both SID and CID. Keep the reverse
// lookup with the turn so a released pre-Start reservation cannot lose its explicit SID.
export function executorCreationSessionId(db: DatabaseSync, createOperationId: string): string | undefined {
  if (!hasTable(db, 'executor_turn_creations')) return
  const row = db.prepare(`SELECT c.operation, t.sid FROM executor_turn_creations c
    LEFT JOIN executor_turns t ON t.operation=c.operation WHERE c.creation_operation=?`).get(createOperationId)
  if (!row) return
  if (typeof row.sid !== 'string' || row.operation !== agentLifecycleOperationIdentity('create', row.sid, createOperationId))
    throw assignmentConflict()
  return row.sid
}

/** The exact turn survives release, even when a new configuration no longer enables rotation. */
export function assertExecutorTurnIntent(db: DatabaseSync, operation: string, intentDigest: string) {
  if (!hasTable(db, 'executor_turns')) return
  // Turns predating the CID index are still fenced by their exact lifecycle key.
  const original = db.prepare('SELECT digest FROM executor_turns WHERE operation=?').get(operation)
  if (original && original.digest !== intentDigest) throw assignmentConflict()
}

/** Reuse indexed statements across the requested scopes in one committed inventory snapshot. */
export function executorActivityReader(db: DatabaseSync): (scope: ExecutorScope) => ExecutorActivity {
  if (!hasTable(db, 'executor_turns')) return () => ({ active: new Map() })
  const latest = db.prepare('SELECT profile, attempted FROM executor_turns WHERE scope=? ORDER BY sequence DESC LIMIT 1')
  const counts = db.prepare('SELECT profile, COUNT(*) AS n FROM executor_turns WHERE scope=? AND live=1 GROUP BY profile')
  return scope => {
    const key = partition(scope), active = new Map<string, number>()
    const last = latest.get(key)
    if (!last) return { active }
    const selection = parseExecutorSelection({ id: last.profile, attempted: JSON.parse(String(last.attempted)) })
    for (const row of counts.all(key)) active.set(String(row.profile), Number(row.n))
    return { active, cursor: selection.attempted[0]!, last: selection }
  }
}

export function assignExecutorTurn(db: DatabaseSync, request: ExecutorTurnRequest, current: AgentMuxLifecycleReservation | null): ExecutorTurn {
  db.exec(schema)
  const operation = request.reservation.operationId
  const row = db.prepare('SELECT * FROM executor_turns WHERE operation=?').get(operation)
  const previous = row ? { operation, scope: String(row.scope), sid: String(row.sid), digest: String(row.digest),
    ...parseExecutorSelection({ id: row.profile, attempted: JSON.parse(String(row.attempted)) }) } : undefined
  const turn = select(request, current, previous, () => executorActivityReader(db)(request))
  db.prepare(`INSERT INTO executor_turns (operation,scope,sid,digest,profile,attempted,live) VALUES (?,?,?,?,?,?,1)
    ON CONFLICT(operation) DO UPDATE SET profile=excluded.profile, attempted=excluded.attempted, live=1`)
    .run(operation, turn.scope, turn.sid, turn.digest, turn.id, JSON.stringify(turn.attempted))
  if (!previous || !executorCreationSessionId(db, request.createOperationId))
    db.prepare('INSERT INTO executor_turn_creations (creation_operation,operation) VALUES (?,?)').run(request.createOperationId, operation)
  return assignment(turn, previous)
}
