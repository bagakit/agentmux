import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError } from '@agentmux/core'
import { sameConnectionApplication } from '@agentmux/core/connections'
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
  const head: Stored = JSON.parse(String(row.operation_json))
  if (!eligible(head) || head.payload.kind !== 'image' || head.cancelledImageV1 !== undefined
    || head.operationId !== row.operation_id || head.projectionId !== op.projectionId
    || head.bindingId !== op.bindingId || head.bindingRevision !== op.bindingRevision
    || head.publicationScope !== op.publicationScope
    || head.fragment.ordinal !== op.fragment.ordinal || head.target.connectionId !== op.target.connectionId
    || head.target.externalConversationId !== op.target.externalConversationId
    || !sameConnectionApplication(head.target.application, op.target.application)) return
  const image = head.payload.image, expected = op.payload.image
  if (image.sha256 !== expected.sha256 || image.byteLength !== expected.byteLength) return
  const bytes = Buffer.from(image.dataBase64, 'base64')
  if (!bytes.length || bytes.length !== image.byteLength || bytes.toString('base64') !== image.dataBase64
    || createHash('sha256').update(bytes).digest('hex') !== image.sha256) return
  return { id: head.operationId, data: image.dataBase64 }
}

export function readPublication(db: DatabaseSync, json: string, state: PublicationOperation['state']): PublicationOperation {
  const op: Stored = JSON.parse(json)
  if (op.cancelledImageV1 !== undefined) {
    const original = first(db, op)
    if (!original || original.id !== op.cancelledImageV1 || state !== 'cancelled' ||
        op.payload.kind !== 'image' || op.payload.image.dataBase64 !== '')
      throw new AgentMuxError('The original cancelled image is unavailable.', 'PUBLICATION_RESOURCE_UNCONFIRMED')
    op.payload.image.dataBase64 = original.data
    delete op.cancelledImageV1
  }
  op.state = state
  return op
}

/** Run inside the owner's write transaction. Never mutate an attempted operation. */
export function rewriteCancelledImage(db: DatabaseSync, id: string, format: 'shared-v1' | 'inline') {
  const row = db.prepare(`SELECT operation_json, projection_id, fragment_ordinal, binding_id, binding_revision
    FROM connector_publication_operation AS o WHERE operation_id=? AND state='cancelled'
    AND NOT EXISTS (SELECT 1 FROM connector_publication_attempt a WHERE a.operation_id=o.operation_id)`).get(id)
  if (!row) return false
  const raw = String(row.operation_json)
  const op: Stored = JSON.parse(raw)
  if (op.operationId !== id || op.projectionId !== row.projection_id || op.fragment.ordinal !== row.fragment_ordinal
    || op.bindingId !== row.binding_id || op.bindingRevision !== row.binding_revision) return false
  let next: string
  if (format === 'inline' && op.cancelledImageV1 !== undefined) {
    next = JSON.stringify(readPublication(db, raw, 'cancelled'))
  } else if (format === 'shared-v1' && op.cancelledImageV1 === undefined && op.payload.kind === 'image') {
    const original = first(db, op)
    if (!original || original.data !== op.payload.image.dataBase64 || JSON.stringify(op) !== raw) return false
    op.payload.image.dataBase64 = ''
    op.cancelledImageV1 = original.id
    next = JSON.stringify(op)
    if (Buffer.byteLength(next) >= Buffer.byteLength(raw)) return false
  } else return false
  return db.prepare('UPDATE connector_publication_operation SET operation_json=? WHERE operation_id=?').run(next, id).changes === 1
}
