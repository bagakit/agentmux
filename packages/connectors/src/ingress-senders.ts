import type { DatabaseSync } from 'node:sqlite'
import { connectionApplicationScope, type ConnectionActor } from '@agentmux/core/connections'

// The authenticated message envelope is immutable. Routing, grants, profile updates
// and actions cannot add or remove evidence that this exact bot received a message.
const idType = "json_extract(event_json,'$.actor.idType')"
const userId = "json_extract(event_json,'$.actor.userId')"

export function ensureSenderIndex(database: DatabaseSync): void {
  try {
    database.exec(`CREATE INDEX IF NOT EXISTS connection_ingress_sender ON connection_ingress_message(
      connection_id, domain, app_id, ${idType}, ${userId})`)
  } catch { /* This optional display index must never prevent message intake. */ }
}

/** One statement per requested page. Require the index even on older stores. */
export function senderLookup(database: DatabaseSync, connectionId: string): (actor: ConnectionActor) => boolean | null {
  try {
    const statement = database.prepare(`SELECT 1 FROM connection_ingress_message INDEXED BY connection_ingress_sender
      WHERE connection_id=? AND domain=? AND app_id=? AND ${idType}=? AND ${userId}=? LIMIT 1`)
    return actor => {
      const { application, idType, userId } = actor
      try { return !!statement.get(connectionId, connectionApplicationScope(application), application.appId, idType, userId) }
      catch { return null }
    }
  } catch { return () => null }
}
