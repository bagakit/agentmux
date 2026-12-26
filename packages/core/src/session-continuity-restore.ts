import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { readInputNamespace } from './agent-input-epoch.js'
import { readCurrentSessionDatabase, sessionRuntimeAddress } from './agent-session-database.js'
import { AgentMuxError } from './errors.js'
import { mintObjectId } from './object-id.js'
import { installSessionFrontier, managedSessionPath, readSessionFrontier, readSessionWitness, writeSessionWitness, type SessionFrontier } from './session-continuity.js'
import { restoreMissingRecoveryFile, type RecoveryRestoreMember } from './storage-snapshot.js'

/** Only the private, input-held candidate receives a new branch. The baseline is
 * sealed by the candidate digest and does not mutate the live witness at preflight. */
export function prepareSessionHandoff(candidate: DatabaseSync, incumbent: SessionFrontier | null): void {
  const incarnation = String(candidate.prepare('SELECT incarnation FROM identity').get()!.incarnation)
  const runtimeId = sessionRuntimeAddress(candidate)?.runtimeId ?? null
  if (incumbent && (incumbent.incarnation !== incarnation || incumbent.runtimeId !== runtimeId))
    throw new AgentMuxError('The selected backup does not confirm the original Session database and Runtime. Keep both sources.', 'STORAGE_RECOVERY_INVALID')
  installSessionFrontier(candidate, { incarnation, runtimeId, branch: mintObjectId(), revision: 0 })
  candidate.exec('CREATE TABLE IF NOT EXISTS session_restore_handoff (singleton INTEGER PRIMARY KEY CHECK(singleton=1), prior TEXT NOT NULL)')
  candidate.prepare('INSERT OR REPLACE INTO session_restore_handoff VALUES (1, ?)').run(JSON.stringify(incumbent))
}

function confirmHandoff(source: DatabaseSync, member: RecoveryRestoreMember, incumbent: SessionFrontier | null) {
  const selected = readSessionFrontier(source)
  const same = isDeepStrictEqual(selected, incumbent)
  // Raw snapshots and already sealed pre-upgrade operations carry no authority
  // to change an established frontier. A missing original of that exact cut is safe.
  if (member.originalSHA256 === undefined || !source.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='session_restore_handoff'").get()) {
    if (!same) throw new AgentMuxError('This snapshot has no confirmed handoff from the current Session database. Preflight the original recovery point.', 'STORAGE_RECOVERY_INVALID')
    return null
  }
  const cut = readInputNamespace(source).inputRestoration
  if (!selected || selected.revision !== 0 || cut?.operationId !== member.operationId || cut.sourceSHA256 !== member.originalSHA256)
    throw new AgentMuxError('The prepared Session handoff does not match this original operation and snapshot.', 'STORAGE_RECOVERY_INVALID')
  const prior = source.prepare('SELECT prior FROM session_restore_handoff WHERE singleton = 1').get()?.prior
  if (!same && (typeof prior !== 'string' || !isDeepStrictEqual(JSON.parse(prior), incumbent)))
    throw new AgentMuxError('The original Session database changed after preflight. Inspect this operation and preflight the original recovery point again.', 'RECOVERY_TARGET_CHANGED')
  return selected
}

/** Caller owns the live writer lock through publication and witness confirmation.
 * Lost acknowledgements recheck the exact same prepared bytes under the same lock. */
export async function restoreSessionDatabaseMember(livePath: string, target: string, member: RecoveryRestoreMember) {
  if (!managedSessionPath(livePath)) return await restoreMissingRecoveryFile(member.file, target, member.sha256)
  const incumbent = await readSessionWitness(livePath)
  const source = await readCurrentSessionDatabase(member.file, { readOnly: true })
  if (!source) throw new AgentMuxError('The original prepared Session candidate is missing.', 'STORAGE_RECOVERY_INVALID')
  let selected: SessionFrontier | null
  try { selected = confirmHandoff(source, member, incumbent) } finally { source.close() }
  const result = await restoreMissingRecoveryFile(member.file, target, member.sha256)
  if (selected && result !== 'conflict') await writeSessionWitness(livePath, selected)
  return result
}
