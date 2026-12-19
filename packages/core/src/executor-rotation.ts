import type { DatabaseSync } from 'node:sqlite'
import type { AgentExecutorRotationSummary } from './executor-configuration.js'
import type { AgentMuxLifecycleReservation } from './agent-session-store.js'
import { AgentMuxError } from './errors.js'

type Scope = { providerId: string; executorId: string }
export type ExecutorTurnRequest = Scope & {
  reservation: AgentMuxLifecycleReservation
  intentDigest: string
  rotation: AgentExecutorRotationSummary
  afterMissing?: string
}
export type ExecutorTurn = { id: string; attempted: string[]; replayed?: true }
export type ExecutorActivity = { cursor?: string; last?: ExecutorTurn; active: Map<string, number> }
type RecordedTurn = ExecutorTurn & { scope: string; sid: string; digest: string; operation: string }
const partition = ({ providerId, executorId }: Scope) => JSON.stringify([providerId, executorId])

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
  if (previous && (previous.scope !== scope || previous.sid !== sid || previous.digest !== intentDigest))
    throw new AgentMuxError('This creation already has a different Executor assignment.', 'AGENT_CREATION_OPERATION_CONFLICT')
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
  activity(scope: Scope): ExecutorActivity {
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

export function executorActivity(db: DatabaseSync, scope: Scope): ExecutorActivity {
  const key = partition(scope), active = new Map<string, number>()
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='executor_turns'").get()) return { active }
  const last = db.prepare('SELECT profile, attempted FROM executor_turns WHERE scope=? ORDER BY sequence DESC LIMIT 1').get(key)
  if (!last) return { active }
  const attempted: string[] = JSON.parse(String(last.attempted))
  for (const row of db.prepare('SELECT profile, COUNT(*) AS n FROM executor_turns WHERE scope=? AND live=1 GROUP BY profile').all(key))
    active.set(String(row.profile), Number(row.n))
  return { active, cursor: attempted[0]!, last: { id: String(last.profile), attempted } }
}

export function assignExecutorTurn(db: DatabaseSync, request: ExecutorTurnRequest, current: AgentMuxLifecycleReservation | null): ExecutorTurn {
  db.exec(schema)
  const operation = request.reservation.operationId
  const row = db.prepare('SELECT * FROM executor_turns WHERE operation=?').get(operation)
  const previous = row ? { operation, scope: String(row.scope), sid: String(row.sid), digest: String(row.digest),
    id: String(row.profile), attempted: JSON.parse(String(row.attempted)) as string[] } : undefined
  const turn = select(request, current, previous, () => executorActivity(db, request))
  db.prepare(`INSERT INTO executor_turns (operation,scope,sid,digest,profile,attempted,live) VALUES (?,?,?,?,?,?,1)
    ON CONFLICT(operation) DO UPDATE SET profile=excluded.profile, attempted=excluded.attempted, live=1`)
    .run(operation, turn.scope, turn.sid, turn.digest, turn.id, JSON.stringify(turn.attempted))
  return assignment(turn, previous)
}
