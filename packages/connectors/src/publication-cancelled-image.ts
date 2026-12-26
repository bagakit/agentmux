import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError } from '@agentmux/core'
import { parseConnectionApplication, sameConnectionApplication } from '@agentmux/core/connections'
import type { PublicationOperation } from './publication-store.js'

// The first operation in a projection slot can never itself reference another
// operation. Only the image bytes are shared. Every original fact stays local.
type Stored = PublicationOperation & { cancelledImageV1?: string }
function eligible(op: Stored) {
  return op.state === 'cancelled' && op.effect === 'upsert' && op.reason === 'version-unavailable'
    && op.payload.kind === 'image' && !op.prepared && op.attempt === undefined && !op.receipt
    && !op.mapping && !op.uploads && !op.avatarUploads && !op.queryPending
}

function first(db: DatabaseSync, op: Stored) {
  if (!eligible(op) || op.payload.kind !== 'image') return
  const row = db.prepare(`SELECT operation_id, state, operation_json, binding_id, binding_revision,
      EXISTS (SELECT 1 FROM connector_publication_attempt a WHERE a.operation_id=o.operation_id) AS attempted
    FROM connector_publication_operation AS o
    WHERE projection_id=? AND fragment_ordinal=? ORDER BY ordinal LIMIT 1`).get(op.projectionId, op.fragment.ordinal)
  if (!row || row.state !== 'cancelled' || row.operation_id === op.operationId || row.attempted
    || row.binding_id !== op.bindingId || row.binding_revision !== op.bindingRevision) return
  let head: Stored
  try { head = JSON.parse(String(row.operation_json)) } catch { return }
  if (!head?.payload || !head.fragment || !head.target?.application) return
  if (!eligible(head) || head.payload.kind !== 'image' || head.cancelledImageV1 !== undefined
    || head.operationId !== row.operation_id || head.projectionId !== op.projectionId
    || head.bindingId !== op.bindingId || head.bindingRevision !== op.bindingRevision
    || head.publicationScope !== op.publicationScope
    || head.fragment.ordinal !== op.fragment.ordinal || head.target.connectionId !== op.target.connectionId
    || head.target.externalConversationId !== op.target.externalConversationId
    || !sameConnectionApplication(head.target.application, op.target.application)) return
  const image = head.payload.image, expected = op.payload.image
  if (typeof image?.dataBase64 !== 'string' || image.sha256 !== expected.sha256 || image.byteLength !== expected.byteLength) return
  const bytes = Buffer.from(image.dataBase64, 'base64')
  if (!bytes.length || bytes.length !== image.byteLength || bytes.toString('base64') !== image.dataBase64
    || createHash('sha256').update(bytes).digest('hex') !== image.sha256) return
  return { id: head.operationId, data: image.dataBase64 }
}

function sharedImage(db: DatabaseSync, op: Stored): Stored | undefined {
  if (op.cancelledImageV1 !== undefined || op.payload.kind !== 'image') return
  // Missing identities can compare equal in legacy rows. Only create a new
  // reference with a known audience. Existing references must remain readable.
  try { parseConnectionApplication(op.target?.application) } catch { return }
  const ids = [op.operationId, op.bindingId, op.projectionId, op.target.connectionId, op.target.externalConversationId]
  if (ids.some(value => typeof value !== 'string' || !value.trim())
    || !Number.isSafeInteger(op.bindingRevision) || op.bindingRevision < 1
    || !Number.isSafeInteger(op.fragment?.ordinal) || op.fragment.ordinal < 0
    || (op.publicationScope !== 'future-native-user-facing' && op.publicationScope !== 'future-shared-conversation')) return
  const original = first(db, op)
  if (!original || typeof original.id !== 'string' || !original.id.trim() || original.data !== op.payload.image.dataBase64) return
  const link = { cancelledImageV1: original.id }
  // The link adds one property and a comma. Only the ASCII base64 disappears.
  if (Buffer.byteLength(JSON.stringify(link)) - 1 >= original.data.length) return
  return { ...op, ...link, payload: { ...op.payload, image: { ...op.payload.image, dataBase64: '' } } }
}

/** Transition the exact pending row inside qualification. Never convert an older row on read. */
export function storeCancellation(db: DatabaseSync, op: PublicationOperation): Stored {
  if (!eligible(op)) return op
  const pending = db.prepare(`SELECT 1 FROM connector_publication_operation AS o
    WHERE operation_id=? AND state='pending' AND binding_id=? AND binding_revision=?
    AND projection_id=? AND fragment_ordinal=?
    AND NOT EXISTS (SELECT 1 FROM connector_publication_attempt a WHERE a.operation_id=o.operation_id)`)
    .get(op.operationId, op.bindingId, op.bindingRevision, op.projectionId, op.fragment.ordinal)
  return pending ? sharedImage(db, op) ?? op : op
}

export function readPublication(db: DatabaseSync, json: string, state: PublicationOperation['state'], view: 'original' | 'projection' = 'original'): PublicationOperation {
  const op: Stored = JSON.parse(json)
  if (op.cancelledImageV1 !== undefined) {
    if (!eligible(op) || state !== 'cancelled' ||
        op.payload.kind !== 'image' || op.payload.image.dataBase64 !== '')
      throw new AgentMuxError('The original cancelled image is unavailable.', 'PUBLICATION_RESOURCE_UNCONFIRMED')
    // No cancellation can be dispatched. Its audit and projection identity survive even
    // if the separate original bytes are unavailable. Never export the storage link.
    if (view === 'original') {
      const original = first(db, op)
      if (!original || original.id !== op.cancelledImageV1)
        throw new AgentMuxError('The original cancelled image is unavailable.', 'PUBLICATION_RESOURCE_UNCONFIRMED')
      op.payload.image.dataBase64 = original.data
    }
    delete op.cancelledImageV1
  }
  op.state = state
  return op
}

// Offline copies must qualify against the complete original, including attempts
// that may not have been copied to the new database yet.
export function cancelledImageReplacement(db: DatabaseSync, id: string, format: 'shared-v1' | 'inline') {
  const row = db.prepare(`SELECT operation_json, projection_id, fragment_ordinal, binding_id, binding_revision
    FROM connector_publication_operation AS o WHERE operation_id=? AND state='cancelled'
    AND NOT EXISTS (SELECT 1 FROM connector_publication_attempt a WHERE a.operation_id=o.operation_id)`).get(id)
  if (!row) return
  const raw = String(row.operation_json)
  const op: Stored = JSON.parse(raw)
  if (op.operationId !== id || op.projectionId !== row.projection_id || op.fragment.ordinal !== row.fragment_ordinal
    || op.bindingId !== row.binding_id || op.bindingRevision !== row.binding_revision) return
  // Only byte-stable JSON can be round-tripped through a JavaScript object.
  // Unknown fields may contain numbers outside the safe integer range.
  if (format === 'inline') {
    if (op.cancelledImageV1 === undefined || JSON.stringify(op) !== raw) return
    return JSON.stringify(readPublication(db, raw, 'cancelled'))
  }
  const shared = sharedImage(db, op)
  if (shared && JSON.stringify(op) === raw) return JSON.stringify(shared)
}

/** Run inside the owner's write transaction. Never mutate an attempted operation. */
export function rewriteCancelledImage(db: DatabaseSync, id: string, format: 'shared-v1' | 'inline') {
  const next = cancelledImageReplacement(db, id, format)
  if (next === undefined) return false
  return db.prepare('UPDATE connector_publication_operation SET operation_json=? WHERE operation_id=?').run(next, id).changes === 1
}
