import type { DatabaseSync } from 'node:sqlite'
import type { AgentMuxRetiredAgentSession } from './agent-session-store.js'
import type { AgentMuxStoredAgentSession, AgentTimelineItem } from './types.js'
import { string, MAX_PATH_BYTES } from './agent-session-codec.js'
import { deriveNameFromPrompt, directoryPromptText, type AgentSessionDirectoryEntry } from './session-directory.js'
import { activityLookup, directoryTime, retainedTime, type ActivityLookup, type DirectoryTime } from './session-directory-time.js'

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
  const now = Date.now(), lookup = captured ? activityLookup(db) : undefined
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
      json_object('agentSessionId', json_extract(json,'$.agentSessionId'), 'hostId', $host, 'run', json_extract(json,'$.run'),
        'reopenedFrom', json_extract(json,'$.reopenedFrom'),
        'retiredRuns', json_extract(json,'$.retiredRuns'), 'semanticStatus', json_extract(json,'$.semanticStatus'),
        'activityCommit', json_extract(json,'$.activityCommit'), 'nativeHandle', json_extract(json,'$.nativeHandle'),
        'nativeBinding', json_extract(json,'$.nativeBinding'), 'nativeSourceObservation', json_extract(json,'$.nativeSourceObservation')) AS activity
      FROM sessions WHERE json_extract(json,'$.hostId')=$host
    UNION ALL SELECT id, 'retired', json_extract(json,'$.history.providerId'),
      json_extract(json,'$.history.executorId'), json_extract(json,'$.history.workspacePath'),
      json_object('agentSessionId', json_extract(json,'$.agentSessionId'), 'hostId', $host, 'run', json_extract(json,'$.run'),
        'activityCommit', json_extract(json,'$.activityCommit'))
      FROM retired_sessions r WHERE json_extract(json,'$.hostId')=$host
        AND json_extract(json,'$.recordDeletion') IS NULL AND json_type(json,'$.history')='object'
        AND NOT EXISTS (SELECT 1 FROM sessions WHERE id=r.id)
  ) SELECT d.*, ${title} AS title, ${prompt} AS firstPrompt FROM directory d ${titleJoin}`)
  const result: AgentSessionDirectoryEntry[] = []
  for (const row of query.iterate({ $host: hostId })) {
    const promptTitle = typeof row.title === 'string' ? row.title : typeof row.firstPrompt === 'string' ? deriveNameFromPrompt(row.firstPrompt) : null
    const agentSessionId = string(row.id, 'agentSessionId')
    result.push({ agentSessionId, hostId, providerId: string(row.providerId, 'providerId'),
      ...directoryTime(agentSessionId, row.activity, now, lookup),
      executorId: string(row.executorId, 'executorId'), workspacePath: string(row.workspacePath, 'workspacePath', MAX_PATH_BYTES),
      state: row.state === 'active' ? 'active' : 'retired', ...(promptTitle ? { promptTitle } : {}) })
  }
  return result
}

export function projectDirectoryRows(hostId: string, active: Iterable<AgentMuxStoredAgentSession>,
  retired: Iterable<AgentMuxRetiredAgentSession>, titleFor?: (id: string) => string | null,
  lookup?: ActivityLookup): AgentSessionDirectoryEntry[] {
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
    if (session.hostId === hostId) add(session.agentSessionId, 'active', session, retainedTime(session, now, lookup))
  }
  for (const session of retired) {
    if (session.hostId === hostId && !activeIds.has(session.agentSessionId) && !session.recordDeletion && session.history)
      add(session.agentSessionId, 'retired', session.history, retainedTime(session, now, lookup))
  }
  return entries
}
