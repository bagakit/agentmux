import type { DatabaseSync } from 'node:sqlite'
import { parseConnectionActor, type ConnectionEffectiveGrant, type ConnectionGrant } from '@agentmux/core/connections'

/** Inheriting again begins a new interval, even when the robot grant itself never changed.
 * Omission preserves the original keys and claims until this exact member next restores inheritance. */
export function inheritanceId(database: DatabaseSync, bindingId: string, actor: ConnectionGrant['actor']): string | undefined {
  const row = database.prepare('SELECT operation_id FROM room_inheritance_head WHERE binding_id=? AND actor_json=?')
    .get(bindingId, JSON.stringify(parseConnectionActor(actor)))
  return row ? String(row.operation_id) : undefined
}

export type ProjectedGrant = (ConnectionGrant | ConnectionEffectiveGrant) & { inheritedBy?: string }

/** Room snapshots remain the original persisted format; application references are explicitly namespaced. */
export function effectiveRoomGrant(grant: ConnectionGrant): ConnectionEffectiveGrant {
  return { actor: grant.actor, state: grant.state, capabilities: grant.capabilities, source: { kind: 'room', grantId: grant.grantId, revision: grant.revision } }
}
export function effectiveGrantSource(grant: ConnectionGrant | ConnectionEffectiveGrant): ConnectionEffectiveGrant['source'] {
  return 'source' in grant ? grant.source : { kind: 'room', grantId: grant.grantId, revision: grant.revision }
}
export function grantAuthorReference(grant: ConnectionEffectiveGrant) {
  return { grantId: grant.source.grantId, grantRevision: grant.source.revision, ...(grant.source.kind === 'application' ? { grantSource: 'application' as const } : {}) }
}
/** Keep the original room projection key bytes; the new source has its own namespace. */
export function effectiveGrantKey(grant: ProjectedGrant) {
  const source = effectiveGrantSource(grant)
  if (source.kind === 'room') return [source.grantId, source.revision]
  const key = ['application', source.grantId, source.revision]
  return grant.inheritedBy ? [...key, grant.inheritedBy] : key
}
