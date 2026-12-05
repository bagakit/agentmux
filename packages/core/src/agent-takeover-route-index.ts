import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError } from './errors.js'
import type { AgentTakeoverQuery } from './agent-takeover.js'
import { deliveryBounds, deliveryCursor, parseAgentTakeoverRoute, type AgentTakeoverRoute } from './agent-takeover-route.js'

export type LocatedDelivery = { sequence: number; route: AgentTakeoverRoute & { source: NonNullable<AgentTakeoverRoute['source']> } }
export type DeliverySelection = { routes: LocatedDelivery[]; nextCursor: string | null; unindexed: boolean }
const empty = (): DeliverySelection => ({ routes: [], nextCursor: null, unindexed: false })
// The independent delivery path never depends on this projection. Its watermark describes a complete
// prefix of original typed routes. A missing index or mutation of an old row invalidates that prefix.
function indexedThrough(db: DatabaseSync): number | undefined {
  const present = db.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE name IN (
    'takeover_delivery_participants','takeover_delivery_incoming','takeover_delivery_outgoing','takeover_delivery_incomplete',
    'takeover_delivery_watermark','takeover_delivery_changed','takeover_delivery_removed')`).get()
  if (present?.n !== 7) return undefined
  const row = db.prepare('SELECT sequence FROM takeover_delivery_watermark').get()
  return row && Number(row.sequence)
}

function latest(db: DatabaseSync): number | undefined {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='takeover_delivery_routes'").get()) {
    if (indexedThrough(db)) throw new AgentMuxError('The original delivery journal could not be verified.', 'CONTROL_UNAVAILABLE')
    return undefined
  }
  return Number(db.prepare('SELECT COALESCE(MAX(sequence),0) AS n FROM takeover_delivery_routes').get()!.n)
}

/** Rebuild or extend under the existing journal lock. Only typed operation positions address records here. */
export function initializeDeliveryParticipants(db: DatabaseSync) {
  const through = latest(db)
  if (through === undefined) return
  let after = indexedThrough(db)
  if (after === undefined || after > through) {
    db.exec(`DROP TABLE IF EXISTS takeover_delivery_participants;
      DROP TABLE IF EXISTS takeover_delivery_watermark;
      CREATE TABLE takeover_delivery_watermark(sequence INTEGER PRIMARY KEY);
      CREATE TABLE takeover_delivery_participants(
        sequence INTEGER PRIMARY KEY, source_runtime TEXT NOT NULL, source_id TEXT, recipient_runtime TEXT NOT NULL, recipient_id TEXT
      );
      CREATE INDEX takeover_delivery_incoming ON takeover_delivery_participants(recipient_runtime,recipient_id,sequence);
      CREATE INDEX takeover_delivery_outgoing ON takeover_delivery_participants(source_runtime,source_id,sequence);
      CREATE INDEX takeover_delivery_incomplete ON takeover_delivery_participants(sequence) WHERE recipient_id IS NULL;
      CREATE TRIGGER takeover_delivery_changed AFTER UPDATE ON takeover_delivery_participants
        BEGIN DELETE FROM takeover_delivery_watermark; END;
      CREATE TRIGGER takeover_delivery_removed AFTER DELETE ON takeover_delivery_participants
        BEGIN DELETE FROM takeover_delivery_watermark; END;`)
    after = 0
  }
  if (after === through) return
  db.prepare(`INSERT INTO takeover_delivery_participants
    SELECT t.sequence,json_extract(r.json,'$.route.sourceRuntimeId'),json_extract(r.json,'$.route.source.agentSessionId'),
      json_extract(r.json,'$.route.recipientRuntimeId'),json_extract(r.json,'$.route.recipient.agentSessionId')
    FROM takeover_delivery_routes t LEFT JOIN records r ON r.sequence=t.sequence WHERE t.sequence>?`).run(after)
  db.exec('DELETE FROM takeover_delivery_watermark')
  db.prepare('INSERT INTO takeover_delivery_watermark VALUES (?)').run(through)
}

/** A missing or stale projection requests maintenance. Current pages run on a read-only journal snapshot. */
export function selectDeliveryParticipants(db: DatabaseSync, query: AgentTakeoverQuery): DeliverySelection | undefined {
  const bounds = deliveryBounds(query)
  const last = latest(db)
  if (bounds.through !== undefined && bounds.through > (last ?? 0))
    throw new AgentMuxError('Reopen the original handoff list. This journal does not contain its prior page boundary.', 'CONTROL_UNAVAILABLE')
  if (!last) return empty()
  if (indexedThrough(db) !== last) return undefined
  const side = query.direction === 'incoming' ? 'recipient' : 'source'
  const limit = query.limit ?? 50
  const through = bounds.through ?? last
  const unindexed = !!db.prepare(`SELECT sequence FROM takeover_delivery_participants INDEXED BY takeover_delivery_incomplete
    WHERE recipient_id IS NULL AND sequence<=? LIMIT 1`).get(through)
  const rows = db.prepare(`SELECT i.sequence,t.operation_id,r.json FROM takeover_delivery_participants i
    CROSS JOIN takeover_delivery_routes t ON t.sequence=i.sequence CROSS JOIN records r ON r.sequence=i.sequence
    WHERE i.${side}_runtime=? AND i.${side}_id=? AND i.sequence>? AND i.sequence<=? ORDER BY i.sequence LIMIT ?`)
    .all(query.subject.runtimeId, query.subject.agentSessionId, bounds.after, through, limit + 1)
  const routes = rows.slice(0, limit).map(({ sequence, operation_id, json }): LocatedDelivery => {
    const record = JSON.parse(String(json))
    const route = parseAgentTakeoverRoute(record.route)
    if (record.kind !== 'takeover-delivery-route' || record.sequence !== sequence || route.operationId !== operation_id || !route.source ||
        route[side].agentSessionId !== query.subject.agentSessionId || route[side === 'source' ? 'sourceRuntimeId' : 'recipientRuntimeId'] !== query.subject.runtimeId)
      throw new AgentMuxError('The delivery index no longer matches the original participant.', 'CONTROL_PROTOCOL_ERROR')
    return { sequence: Number(sequence), route }
  })
  return { routes, unindexed, nextCursor: rows.length > limit ? deliveryCursor(query, routes[limit - 1]!.sequence, through) : null }
}
