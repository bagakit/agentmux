import type { DatabaseSync } from 'node:sqlite'
import type { AgentActivityCommit, AgentActivityObservation, AgentMuxStoredAgentSession, AgentTimelineItem } from './types.js'
import type { AgentSessionDirectoryEntry } from './session-directory.js'
import { runRef } from './agent-session-codec.js'
import { nativeActivitySourceConflicted } from './agent-native-source.js'
import { isAgentActivityStatusSource } from './agent-status-freshness.js'
import { agentTaskCompletionTime, agentTaskStateTime } from './agent-time.js'
import { priorTaskObservations, taskObservationEvidence } from './agent-activity-state.js'
import { MAX_TIMELINE_ITEMS_PER_WINDOW } from './session-timeline-reducer.js'
import { normalizeAgentActivityState } from './session-timeline.js'

export type StoredActivityCommit = AgentActivityCommit & {
  legacyPredecessorId?: string
  retiredTaskKeys?: string[]
  sourceConflict?: 'commit' | 'pending'
}
type ActivityEvidence = Pick<AgentMuxStoredAgentSession, 'hostId' | 'agentSessionId' | 'run' | 'reopenedFrom' | 'semanticStatus' |
  'nativeHandle' | 'nativeBinding' | 'nativeSourceObservation'> & {
    retiredRuns?: AgentMuxStoredAgentSession['retiredRuns']
    activityCommit?: StoredActivityCommit
  }
export type DirectoryTime = Pick<AgentSessionDirectoryEntry, 'retainedTaskActivityAt' | 'retainedTaskCompletedAt'>
export type ActivityLookup = (sessionId: string, observationId: string) => AgentTimelineItem | null | undefined

/** A legacy predecessor is an exact key in the same ready stream, never a page of conversation. */
export function activityLookup(db: DatabaseSync): ActivityLookup {
  let statement: ReturnType<DatabaseSync['prepare']> | undefined
  return (sessionId, observationId) => {
    statement ??= db.prepare(`SELECT CASE WHEN octet_length(v.item_json)<=16384 THEN v.item_json END AS body
      FROM captured_streams s LEFT JOIN captured_record_heads h ON h.session_id=s.session_id AND h.epoch=s.epoch
        AND h.record_id=$id AND h.activity=1 AND h.kind='lifecycle'
      LEFT JOIN captured_record_versions v ON v.session_id=h.session_id AND v.epoch=h.epoch
        AND v.record_id=h.record_id AND v.sequence=h.latest_sequence
      WHERE s.session_id=$session AND s.state='ready'`)
    const row = statement.get({ $session: sessionId, $id: observationId })
    if (!row) return undefined
    if (typeof row.body !== 'string') return null
    try { return JSON.parse(row.body) } catch { return null }
  }
}

function taskKey(session: ActivityEvidence, closingRun: string, observation: AgentActivityObservation) {
  const activity = observation.activityState
  return JSON.stringify([session.hostId, session.agentSessionId, closingRun, activity.run.runId, observation.id,
    observation.source, ...('state' in activity ? [activity.state, activity.stateEnteredAt] : []),
    ...(observation.nativeTurnId ? [observation.nativeTurnId, observation.createdAt] : [])])
}

function accepted(session: ActivityEvidence, observation: AgentActivityObservation | undefined): observation is AgentActivityObservation {
  if (!observation || typeof observation.id !== 'string' || !observation.id.trim() ||
    !Number.isSafeInteger(observation.createdAt) || observation.createdAt < 0) return false
  const activity = observation.activityState
  if (!activity || typeof activity !== 'object' || ('state' in activity) === ('boundary' in activity)) return false
  const commit = session.activityCommit
  if (commit?.sourceConflict === 'pending' && observation.id === commit.pending?.id) return false
  try {
    const id = runRef(activity.run).runId
    const current = runRef(session.run).runId
    if (session.retiredRuns && id === current) return true
    const keys = commit?.retiredTaskKeys
    if (Array.isArray(keys) && !keys.length) return false
    const closed = session.retiredRuns ? session.reopenedFrom?.run : session.run
    if (closed && Array.isArray(keys) && keys.length <= 2) {
      if (keys.includes(taskKey(session, runRef(closed).runId, observation))) return true
    }
    return id === current || !!session.retiredRuns?.some(prior => runRef(prior).runId === id)
  } catch { return false }
}

function predecessorId(current: AgentActivityObservation, now: number) {
  const activity = normalizeAgentActivityState(current.activityState)
  if ('boundary' in activity) {
    if (current.source !== (activity.boundary === 'history-gap' ? 'agentmux' : 'run-process')) return
  } else if (!isAgentActivityStatusSource(current.source) ||
    agentTaskCompletionTime({ source: current.source, state: activity.state, stateEnteredAt: activity.stateEnteredAt }, now)) return
  return activity.previousObservationId
}

/** Old Sessions may have persisted only a boundary. Stop at the first done or any break in provenance. */
function legacyPredecessors(session: ActivityEvidence, lookup: ActivityLookup, limit: number, now: number) {
  const observations: AgentActivityObservation[] = []
  const commit = session.activityCommit
  if (!commit || commit.retiredTaskKeys?.length === 0 || commit.priorTasks !== undefined && !commit.legacyPredecessorId) return { observations }
  try {
    const start = commit.legacyPredecessorId ?? (accepted(session, commit.latest) ? predecessorId(commit.latest, now) : undefined)
    if (!start) return { observations }
    const seen = new Set([commit.latest.id])
    let id: string | undefined = start
    while (id?.trim() && !seen.has(id) && observations.length < limit) {
      seen.add(id)
      let item: ReturnType<ActivityLookup>
      try { item = lookup(session.agentSessionId, id) } catch { return { observations, retry: start } }
      if (item === undefined) return { observations, retry: start }
      if (!item || item.id !== id || item.agentSessionId !== session.agentSessionId ||
        item.kind !== 'lifecycle' || item.status !== 'complete' || !item.activityState) break
      const current = { id, source: item.source, createdAt: item.createdAt, activityState: item.activityState }
      if (!accepted(session, current)) break
      id = predecessorId(current, now)
      observations.push(current)
    }
  } catch { return { observations } }
  return { observations }
}

function semanticTask(session: ActivityEvidence, now: number): AgentActivityObservation | undefined {
  const status = session.semanticStatus
  if (!status?.stateEnteredAt) return
  const { source, state, observedAt, stateEnteredAt, nativeTurnId } = status
  const time = agentTaskStateTime({ source, state, observedAt, stateEnteredAt, nativeTurnId }, now)
  if (!time) return
  const latest = session.activityCommit?.latest
  if (latest?.source === source && latest.activityState.run.runId === session.run.runId &&
    'state' in latest.activityState && latest.activityState.state === state && latest.activityState.stateEnteredAt === time) return
  return { id: JSON.stringify(['semantic-status', session.run.runId, source, observedAt]), source, createdAt: observedAt,
    ...(time > stateEnteredAt && nativeTurnId ? { nativeTurnId } : {}),
    activityState: { run: session.run, state, stateEnteredAt } }
}

function semanticDelivery(session: ActivityEvidence): AgentActivityCommit | undefined {
  if (session.activityCommit || session.semanticStatus?.state !== 'done' || nativeActivitySourceConflicted(session)) return
  const latest = semanticTask(session, Date.now())
  return latest && { latest, latestCommitted: false }
}

function compactTasks(previous: ActivityEvidence, commit: AgentActivityCommit, lookup: ActivityLookup, replaced: boolean) {
  const now = Date.now()
  const { observations, retry } = legacyPredecessors(previous, lookup, MAX_TIMELINE_ITEMS_PER_WINDOW, now)
  const task = replaced ? semanticTask(previous, now) : undefined
  const prior = previous.activityCommit
  if (!observations.length && !task && !retry && !prior?.legacyPredecessorId && !prior?.retiredTaskKeys && !prior?.sourceConflict) return commit
  const candidates = [...commit.priorTasks ?? [], ...prior?.priorTasks ?? [], ...observations, task,
    prior?.sourceConflict === 'pending' && prior.latest.id !== commit.latest.id ? prior.latest : undefined]
  const priorTasks = priorTaskObservations(candidates.filter(item => accepted(previous, item)), now)
  const activityCommit: StoredActivityCommit = { ...commit, priorTasks }
  if (retry) activityCommit.legacyPredecessorId = retry
  else delete activityCommit.legacyPredecessorId
  if (commit.pending && !accepted(previous, commit.pending)) activityCommit.sourceConflict = 'pending'
  if (prior?.retiredTaskKeys?.length === 0) {
    if (!accepted(previous, commit.latest)) activityCommit.retiredTaskKeys = []
    else delete activityCommit.retiredTaskKeys
  } else if (prior?.retiredTaskKeys && previous.reopenedFrom) {
    const closed = previous.reopenedFrom.run.runId
    const retained = [commit.latest, commit.pending, ...priorTasks]
    const keys = prior.retiredTaskKeys.filter(key => retained.some(item => item && taskKey(previous, closed, item) === key))
    if (keys.length) activityCommit.retiredTaskKeys = keys
    else delete activityCommit.retiredTaskKeys
  }
  return activityCommit
}

export function retainTaskEvidence(previous: ActivityEvidence | null | undefined, next: AgentMuxStoredAgentSession, lookup: ActivityLookup) {
  const prior = previous?.activityCommit, commit = next.activityCommit
  if (!previous || previous.hostId !== next.hostId || previous.agentSessionId !== next.agentSessionId) return next
  if (nativeActivitySourceConflicted(previous)) {
    if (!commit || previous.run.runId === next.run.runId) return next
    return { ...next, activityCommit: { ...commit, retiredTaskKeys: [] } }
  }
  const status = previous.semanticStatus
  const replaced = status?.stateEnteredAt !== undefined && (status.stateEnteredAt !== next.semanticStatus?.stateEnteredAt ||
    status.state !== next.semanticStatus.state || status.source !== next.semanticStatus.source)
  if (!commit) {
    const activityCommit = replaced && semanticDelivery(previous)
    return activityCommit ? { ...next, activityCommit } : next
  }
  const advanced = commit.latest.id !== prior?.latest.id
  if (advanced && commit.latest.activityState.previousObservationId !== prior?.latest.id) return next
  const carry = advanced && prior && (prior.priorTasks === undefined || prior.legacyPredecessorId || prior.retiredTaskKeys || prior.sourceConflict)
  const retry = prior?.legacyPredecessorId && !prior.latestCommitted && commit.latestCommitted
  if (!replaced && !carry && !retry) return next
  const activityCommit = compactTasks(previous, commit, lookup, replaced)
  return activityCommit === commit ? next : { ...next, activityCommit }
}

export function retiredActivity(session: AgentMuxStoredAgentSession, lookup: ActivityLookup) {
  const commit = session.activityCommit
  if (!commit) {
    const activityCommit = semanticDelivery(session)
    return activityCommit ? { activityCommit } : {}
  }
  if (nativeActivitySourceConflicted(session)) return { activityCommit: { ...commit, retiredTaskKeys: [] } }
  const activityCommit: StoredActivityCommit = { ...compactTasks(session, commit, lookup, true) }
  const candidates = [commit.latest, commit.pending, ...activityCommit.priorTasks ?? []]
  const tasks = priorTaskObservations(candidates.filter(item => accepted(session, item)))
  const keys = tasks.filter(item => item.activityState.run.runId !== session.run.runId)
    .map(item => taskKey(session, session.run.runId, item))
  if (keys.length) activityCommit.retiredTaskKeys = keys
  else if (activityCommit.retiredTaskKeys?.length) delete activityCommit.retiredTaskKeys
  return { activityCommit }
}

/** A prior Run contributes only original task times, never a current task status. */
export function retainedTime(session: ActivityEvidence, now: number, lookup?: ActivityLookup): DirectoryTime {
  if (nativeActivitySourceConflicted(session) || session.activityCommit?.sourceConflict === 'commit') return {}
  runRef(session.run)
  let at = 0, completed = 0
  const include = (activity: Parameters<typeof agentTaskStateTime>[0]) => {
    at = Math.max(at, agentTaskStateTime(activity, now) ?? 0)
    completed = Math.max(completed, agentTaskCompletionTime(activity, now) ?? 0)
  }
  const status = session.semanticStatus
  if (status && Number.isSafeInteger(status.observedAt) && status.observedAt >= 0) {
    const { source, state, stateEnteredAt, nativeTurnId, observedAt } = status
    include({ source, state, stateEnteredAt, nativeTurnId, observedAt })
  }
  const commit = session.activityCommit
  if (typeof commit?.latestCommitted === 'boolean' && commit.latest && commit.pending?.id !== commit.latest.id) {
    const includeObservation = (observation: AgentActivityObservation | undefined) => {
      if (accepted(session, observation)) include(taskObservationEvidence(observation))
    }
    includeObservation(commit.latest)
    includeObservation(commit.pending)
    if (Array.isArray(commit.priorTasks) && commit.priorTasks.length <= 2) commit.priorTasks.forEach(includeObservation)
    // A cold catalogue can bridge two lost/restored pairs. Longer chains are handled only on the original writer.
    if (lookup && (!completed || commit.legacyPredecessorId)) legacyPredecessors(session, lookup, 4, now).observations.forEach(includeObservation)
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
