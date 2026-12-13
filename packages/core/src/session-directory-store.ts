import type { DatabaseSync } from 'node:sqlite'
import type { AgentMuxRetiredAgentSession } from './agent-session-store.js'
import type { AgentMuxStoredAgentSession, AgentTimelineItem } from './types.js'
import { runRef, string, MAX_PATH_BYTES } from './agent-session-codec.js'
import { deriveNameFromPrompt, directoryPromptText, type AgentSessionDirectoryEntry } from './session-directory.js'
import { agentTaskStateTime } from './agent-time.js'
import { nativeActivitySourceConflicted } from './agent-native-source.js'

type ActivityEvidence = Pick<AgentMuxStoredAgentSession, 'agentSessionId' | 'run' | 'retiredRuns' | 'semanticStatus' |
  'activityCommit' | 'nativeHandle' | 'nativeBinding' | 'nativeSourceObservation'>

type DirectoryTime = Pick<AgentSessionDirectoryEntry, 'retainedTaskActivityAt'>

/** A prior Run can contribute its original entry time, never a current task status. */
function retainedTime(session: ActivityEvidence, now: number): DirectoryTime {
  const run = runRef(session.run)
  if (nativeActivitySourceConflicted(session)) return {}
  const status = session.semanticStatus
  let at = 0
  if (status && Number.isSafeInteger(status.observedAt) && status.observedAt >= 0) {
    const { source, state, stateEnteredAt } = status
    at = agentTaskStateTime({ source, state, stateEnteredAt }, now) ?? 0
  }
  const commit = session.activityCommit
  // The Session owns both accepted observations. The ACK concerns persistence
  // to the Timeline and does not change the original task's time.
  if (typeof commit?.latestCommitted === 'boolean' && commit.latest && commit.pending?.id !== commit.latest.id) {
    for (const observation of [commit.latest, commit.pending]) {
      if (typeof observation?.id !== 'string' || !observation.id.trim() ||
        !Number.isSafeInteger(observation.createdAt) || observation.createdAt < 0) continue
      const activity = observation.activityState
      if (!activity || typeof activity !== 'object' || !('state' in activity) || 'boundary' in activity) continue
      const id = runRef(activity.run).runId
      if (id !== run.runId && !session.retiredRuns?.some(prior => runRef(prior).runId === id)) continue
      at = Math.max(at, agentTaskStateTime({ source: observation.source, state: activity.state,
        stateEnteredAt: activity.stateEnteredAt }, now) ?? 0)
    }
  }
  return at ? { retainedTaskActivityAt: at } : {}
}

function directoryTime(id: string, activity: unknown, now: number) {
  if (typeof activity !== 'string') return {}
  try {
    const facts: ActivityEvidence = JSON.parse(activity)
    return facts.agentSessionId === id ? retainedTime(facts, now) : {}
  } catch {
    // An unconfirmed optional observation cannot hide the original directory row.
    return {}
  }
}

/** Store the compact display value alongside the exact captured version that supplied it.
 * Both share one write, one committed revision and one record lifetime. */
export function encodeCapturedDirectoryItem(db: DatabaseSync, id: string, epoch: string, item: AgentTimelineItem): string {
  if (item.kind === 'user_message') {
    const first = db.prepare(`SELECT record_id FROM captured_record_heads WHERE session_id=? AND epoch=?
      AND activity=0 AND kind='user_message' ORDER BY first_sequence LIMIT 1`).get(id, epoch)
    if (!first || first.record_id === item.id) {
      return JSON.stringify({ ...item, directoryPromptTitle: directoryPromptTitle(item) })
    }
  }
  return JSON.stringify(item)
}

export function directoryPromptTitle(item: AgentTimelineItem): string | null {
  return deriveNameFromPrompt(directoryPromptText(item))
}

export function readDirectoryRows(db: DatabaseSync, hostId: string): AgentSessionDirectoryEntry[] {
  const captured = Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='captured_record_heads'").get())
  const now = Date.now()
  // A store predating the title projection can seek its first input by the same
  // index. Only that original record contributes; reading never rewrites user data.
  const titleJoin = captured ? `
    LEFT JOIN captured_streams s ON s.session_id=d.id AND s.state='ready'
    LEFT JOIN captured_record_heads h ON h.session_id=d.id AND h.epoch=s.epoch AND h.record_id=(
      SELECT record_id FROM captured_record_heads WHERE session_id=d.id AND epoch=s.epoch
        AND activity=0 AND kind='user_message' ORDER BY first_sequence LIMIT 1)
    LEFT JOIN captured_record_versions v ON v.session_id=d.id AND v.epoch=s.epoch AND v.sequence=h.latest_sequence AND typeof(v.item_json)='text'` : ''
  const title = captured ? "json_extract(v.item_json,'$.directoryPromptTitle')" : 'NULL'
  const prompt = captured ? `CASE WHEN json_type(v.item_json,'$.directoryPromptTitle') IS NULL
    AND COALESCE(json_extract(v.item_json,'$.contentEligibility'),'') NOT IN ('private','unconfirmed')
    THEN COALESCE(json_extract(v.item_json,'$.content'),json_extract(v.item_json,'$.title')) END` : 'NULL'
  const query = db.prepare(`WITH directory AS (
    SELECT id, 'active' AS state, json_extract(json,'$.providerId') AS providerId,
      json_extract(json,'$.executorId') AS executorId, json_extract(json,'$.workspacePath') AS workspacePath,
      json_object('agentSessionId', json_extract(json,'$.agentSessionId'), 'run', json_extract(json,'$.run'),
        'retiredRuns', json_extract(json,'$.retiredRuns'), 'semanticStatus', json_extract(json,'$.semanticStatus'),
        'activityCommit', json_extract(json,'$.activityCommit'), 'nativeHandle', json_extract(json,'$.nativeHandle'),
        'nativeBinding', json_extract(json,'$.nativeBinding'), 'nativeSourceObservation', json_extract(json,'$.nativeSourceObservation')) AS activity
      FROM sessions WHERE json_extract(json,'$.hostId')=$host
    UNION ALL SELECT id, 'retired', json_extract(json,'$.history.providerId'),
      json_extract(json,'$.history.executorId'), json_extract(json,'$.history.workspacePath'), NULL
      FROM retired_sessions r WHERE json_extract(json,'$.hostId')=$host
        AND json_extract(json,'$.recordDeletion') IS NULL AND json_type(json,'$.history')='object'
        AND NOT EXISTS (SELECT 1 FROM sessions WHERE id=r.id)
  ) SELECT d.*, ${title} AS title, ${prompt} AS firstPrompt FROM directory d ${titleJoin}`)
  const result: AgentSessionDirectoryEntry[] = []
  for (const row of query.iterate({ $host: hostId })) {
    const promptTitle = typeof row.title === 'string' ? row.title : typeof row.firstPrompt === 'string' ? deriveNameFromPrompt(row.firstPrompt) : null
    const agentSessionId = string(row.id, 'agentSessionId')
    result.push({ agentSessionId, hostId, providerId: string(row.providerId, 'providerId'),
      ...directoryTime(agentSessionId, row.activity, now),
      executorId: string(row.executorId, 'executorId'), workspacePath: string(row.workspacePath, 'workspacePath', MAX_PATH_BYTES),
      state: row.state === 'active' ? 'active' : 'retired', ...(promptTitle ? { promptTitle } : {}) })
  }
  return result
}

export function projectDirectoryRows(hostId: string, active: Iterable<AgentMuxStoredAgentSession>,
  retired: Iterable<AgentMuxRetiredAgentSession>, titleFor?: (id: string) => string | null): AgentSessionDirectoryEntry[] {
  const entries: AgentSessionDirectoryEntry[] = [], activeIds = new Set<string>()
  const now = Date.now()
  const add = (agentSessionId: string, state: AgentSessionDirectoryEntry['state'],
    { providerId, executorId, workspacePath }: Pick<AgentSessionDirectoryEntry, 'providerId' | 'executorId' | 'workspacePath'>,
    time: DirectoryTime = {}) => {
    const promptTitle = titleFor?.(agentSessionId)
    entries.push({ agentSessionId, hostId, providerId, executorId, workspacePath, state, ...time, ...(promptTitle ? { promptTitle } : {}) })
  }
  for (const session of active) {
    activeIds.add(session.agentSessionId)
    if (session.hostId === hostId) add(session.agentSessionId, 'active', session, retainedTime(session, now))
  }
  for (const session of retired) {
    if (session.hostId === hostId && !activeIds.has(session.agentSessionId) && !session.recordDeletion && session.history)
      add(session.agentSessionId, 'retired', session.history)
  }
  return entries
}
