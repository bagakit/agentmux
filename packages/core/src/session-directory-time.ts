import type { DatabaseSync } from 'node:sqlite'
import type { AgentActivityObservation, AgentMuxStoredAgentSession, AgentTimelineItem } from './types.js'
import type { AgentSessionDirectoryEntry } from './session-directory.js'
import { runRef } from './agent-session-codec.js'
import { nativeActivitySourceConflicted } from './agent-native-source.js'
import { isAgentActivityStatusSource } from './agent-status-freshness.js'
import { agentTaskCompletionTime, agentTaskStateTime } from './agent-time.js'
import { priorTaskObservations } from './agent-activity-state.js'
import { MAX_TIMELINE_ITEMS_PER_WINDOW } from './session-timeline-reducer.js'
import { normalizeAgentActivityState } from './session-timeline.js'

type ActivityEvidence = Pick<AgentMuxStoredAgentSession, 'agentSessionId' | 'run' | 'retiredRuns' | 'semanticStatus' |
  'activityCommit' | 'nativeHandle' | 'nativeBinding' | 'nativeSourceObservation'>
export type DirectoryTime = Pick<AgentSessionDirectoryEntry, 'retainedTaskActivityAt' | 'retainedTaskCompletedAt'>
export type ActivityLookup = (sessionId: string, observationId: string) => AgentTimelineItem | undefined

/** A legacy predecessor is an exact key in the same ready stream, never a page of conversation. */
export function activityLookup(db: DatabaseSync): ActivityLookup {
  let statement: ReturnType<DatabaseSync['prepare']> | undefined
  return (sessionId, observationId) => {
    statement ??= db.prepare(`SELECT CASE WHEN octet_length(v.item_json)<=16384 THEN v.item_json END AS body
      FROM captured_streams s JOIN captured_record_heads h ON h.session_id=s.session_id AND h.epoch=s.epoch
      JOIN captured_record_versions v ON v.session_id=h.session_id AND v.epoch=h.epoch
        AND v.record_id=h.record_id AND v.sequence=h.latest_sequence
      WHERE s.session_id=? AND s.state='ready' AND h.record_id=? AND h.activity=1 AND h.kind='lifecycle'`)
    const body = statement.get(sessionId, observationId)?.body
    return typeof body === 'string' ? JSON.parse(body) : undefined
  }
}

function accepted(session: ActivityEvidence, observation: AgentActivityObservation | undefined): observation is AgentActivityObservation {
  if (!observation || typeof observation.id !== 'string' || !observation.id.trim() ||
    !Number.isSafeInteger(observation.createdAt) || observation.createdAt < 0) return false
  const activity = observation.activityState
  if (!activity || typeof activity !== 'object' || ('state' in activity) === ('boundary' in activity)) return false
  try {
    const id = runRef(activity.run).runId
    return id === runRef(session.run).runId || !!session.retiredRuns?.some(prior => runRef(prior).runId === id)
  } catch { return false }
}

/** Old Sessions may have persisted only a boundary. Stop at the first done or any break in provenance. */
function legacyPredecessors(session: ActivityEvidence, lookup: ActivityLookup, limit: number, now: number) {
  const result: AgentActivityObservation[] = []
  const commit = session.activityCommit
  if (!commit || commit.priorTasks !== undefined || !commit.latest.activityState?.previousObservationId ||
    !accepted(session, commit.latest)) return result
  let current: AgentActivityObservation = commit.latest
  const seen = new Set<string>()
  try {
    while (result.length < limit) {
      seen.add(current.id)
      const activity = normalizeAgentActivityState(current.activityState)
      if ('boundary' in activity) {
        if (current.source !== (activity.boundary === 'history-gap' ? 'agentmux' : 'run-process')) break
      } else if (!isAgentActivityStatusSource(current.source) ||
        agentTaskCompletionTime({ source: current.source, state: activity.state, stateEnteredAt: activity.stateEnteredAt }, now)) break
      const id = activity.previousObservationId
      if (!id?.trim() || seen.has(id)) break
      const item = lookup(session.agentSessionId, id)
      if (!item || item.id !== id || item.agentSessionId !== session.agentSessionId ||
        item.kind !== 'lifecycle' || item.status !== 'complete' || !item.activityState) break
      current = { id, source: item.source, createdAt: item.createdAt, activityState: item.activityState }
      if (!accepted(session, current)) break
      result.push(current)
    }
  } catch { /* Missing or unreadable history is not a prerequisite for Session access. */ }
  return result
}

function semanticTask(session: ActivityEvidence, now: number): AgentActivityObservation | undefined {
  const status = session.semanticStatus
  if (!status?.stateEnteredAt || !agentTaskStateTime(status, now)) return
  const { source, state, observedAt, stateEnteredAt } = status
  const latest = session.activityCommit?.latest
  if (latest?.source === source && latest.activityState.run.runId === session.run.runId &&
    'state' in latest.activityState && latest.activityState.state === state && latest.activityState.stateEnteredAt === stateEnteredAt) return
  return { id: JSON.stringify(['semantic-status', session.run.runId, source, observedAt]), source, createdAt: observedAt,
    activityState: { run: session.run, state, stateEnteredAt } }
}

export function retainTaskEvidence(previous: AgentMuxStoredAgentSession | null | undefined, next: AgentMuxStoredAgentSession, lookup: ActivityLookup) {
  const prior = previous?.activityCommit, commit = next.activityCommit
  if (!previous || !commit || previous.hostId !== next.hostId || previous.agentSessionId !== next.agentSessionId ||
    nativeActivitySourceConflicted(previous)) return next
  const advanced = commit.latest.id !== prior?.latest.id
  if (advanced && commit.latest.activityState.previousObservationId !== prior?.latest.id) return next
  const status = previous.semanticStatus
  const replaced = status?.stateEnteredAt !== undefined && (status.stateEnteredAt !== next.semanticStatus?.stateEnteredAt ||
    status.state !== next.semanticStatus.state || status.source !== next.semanticStatus.source)
  if (!replaced && (!advanced || !prior || prior.priorTasks !== undefined)) return next
  const now = Date.now()
  const older = legacyPredecessors(previous, lookup, MAX_TIMELINE_ITEMS_PER_WINDOW, now)
  const task = replaced ? semanticTask(previous, now) : undefined
  if (!older.length && !task) return next
  const candidates = [...commit.priorTasks ?? [], ...older, task]
  const priorTasks = priorTaskObservations(candidates.filter(item => accepted(previous, item)), now)
  return { ...next, activityCommit: { ...commit, priorTasks } }
}

/** A prior Run contributes only original task times, never a current task status. */
export function retainedTime(session: ActivityEvidence, now: number, lookup?: ActivityLookup): DirectoryTime {
  if (nativeActivitySourceConflicted(session)) return {}
  runRef(session.run)
  let at = 0, completed = 0
  const include = (activity: Parameters<typeof agentTaskStateTime>[0]) => {
    at = Math.max(at, agentTaskStateTime(activity, now) ?? 0)
    completed = Math.max(completed, agentTaskCompletionTime(activity, now) ?? 0)
  }
  const status = session.semanticStatus
  if (status && Number.isSafeInteger(status.observedAt) && status.observedAt >= 0) {
    const { source, state, stateEnteredAt } = status
    include({ source, state, stateEnteredAt })
  }
  const commit = session.activityCommit
  if (typeof commit?.latestCommitted === 'boolean' && commit.latest && commit.pending?.id !== commit.latest.id) {
    const includeObservation = (observation: AgentActivityObservation | undefined) => {
      if (!accepted(session, observation) || !('state' in observation.activityState)) return
      const { state, stateEnteredAt } = observation.activityState
      include({ source: observation.source, state, stateEnteredAt })
    }
    includeObservation(commit.latest)
    includeObservation(commit.pending)
    if (Array.isArray(commit.priorTasks) && commit.priorTasks.length <= 2) commit.priorTasks.forEach(includeObservation)
    // A cold catalogue can bridge two lost/restored pairs. Longer chains are handled only on the original writer.
    if (lookup && !completed) legacyPredecessors(session, lookup, 4, now).forEach(includeObservation)
  }
  return { ...(at ? { retainedTaskActivityAt: at } : {}), ...(completed ? { retainedTaskCompletedAt: completed } : {}) }
}

export function directoryTime(id: string, activity: unknown, now: number, lookup?: ActivityLookup): DirectoryTime {
  if (typeof activity !== 'string') return {}
  try {
    const facts: ActivityEvidence = JSON.parse(activity)
    return facts.agentSessionId === id ? retainedTime(facts, now, lookup) : {}
  } catch {
    // An unconfirmed optional observation cannot hide the original directory row.
    return {}
  }
}
