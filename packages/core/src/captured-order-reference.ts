import type { DatabaseSync } from 'node:sqlite'
import { crc32 } from 'node:zlib'

export type CapturedOrderMode = 'inline' | 'reference-v1' | 'checkpoints-v1'

// Bound the original ID bytes a rollback batch may have to materialize.
// Larger IDs remain valid and are always written in full.
export const maxReferencedOrderIdBytes = 4096

// TEXT is always an original ID, even if it looks like a reference. In a
// BLOB, the decimal node number is a lookup hint. Require the exact encoding
// and checksum after SQLite verifies the target and every ordering fact.
export function capturedOrderReference(target: number, recordId: string): Buffer {
  const prefix = `1:${target}:`
  return Buffer.from(prefix + crc32(recordId, crc32(prefix)).toString(16))
}

export type OrderReferenceRow = { reference: Uint8Array | null; target: number | null }

export const orderNodeSource = `captured_order_tree_nodes n
  LEFT JOIN captured_order_tree_nodes a ON a.node_id=CASE WHEN typeof(n.record_id)='blob'
    THEN CAST(substr(n.record_id,3,16) AS INTEGER) END
    AND a.node_id>0 AND a.node_id<n.node_id AND typeof(a.record_id)='text'
    AND octet_length(a.record_id)<=${maxReferencedOrderIdBytes}
    AND a.session_id=n.session_id AND a.epoch=n.epoch AND a.first_sequence=n.first_sequence
    AND a.lane=n.lane AND a.position=n.position AND a.recorded_at IS n.recorded_at`
// The largest marker is 27 bytes (version, separators, 16 decimal digits,
// eight hexadecimal digits). One extra byte detects a malformed suffix.
export const orderReferenceFields = `CASE WHEN typeof(n.record_id)='blob' THEN coalesce(substr(n.record_id,1,28),x'') END AS reference,
  a.node_id AS target`
export const orderRecordId = `CASE WHEN typeof(n.record_id)='blob' THEN a.record_id ELSE n.record_id END`

export function matchesOrderReference({ reference, target }: OrderReferenceRow, recordId: string): boolean {
  return typeof recordId === 'string' && (reference === null ||
    (target !== null && Number.isSafeInteger(target) && capturedOrderReference(target, recordId).equals(reference)))
}

/** The caller starts with null and advances its exclusive cursor after commit.
 * Check newer nodes first so a malformed chain cannot be legitimized by
 * expanding its earlier target. Count inline rows to bound sparse work. */
export function expandCapturedOrderReferences(db: DatabaseSync, beforeNodeId: number | null, limit: number) {
  if (!db.isTransaction || (beforeNodeId !== null && (!Number.isSafeInteger(beforeNodeId) || beforeNodeId < 1)) ||
      !Number.isSafeInteger(limit) || limit < 1)
    throw new Error('Expanding captured order references requires a transaction and a valid range.')
  const table = db.prepare("SELECT type FROM sqlite_schema WHERE name='captured_order_tree_nodes'").get()
  if (!table) return { throughNodeId: beforeNodeId, expanded: 0, done: true }
  if (table.type !== 'table') throw new Error('The original captured ordering table is unavailable.')
  const range = beforeNodeId === null ? '' : 'WHERE n.node_id<?'
  const rows = db.prepare(`SELECT n.node_id, ${orderReferenceFields}, a.record_id FROM ${orderNodeSource}
    ${range} ORDER BY n.node_id DESC LIMIT ?`).all(...(beforeNodeId === null ? [limit] : [beforeNodeId, limit])) as
    (OrderReferenceRow & { node_id: number; record_id: string })[]
  let write, confirm, expanded = 0
  for (const row of rows) {
    if (row.reference === null) continue
    if (!matchesOrderReference(row, row.record_id)) throw new Error('An original captured ordering reference is invalid.')
    write ??= db.prepare('UPDATE captured_order_tree_nodes SET record_id=? WHERE node_id=? AND record_id=?')
    confirm ??= db.prepare('SELECT 1 FROM captured_order_tree_nodes WHERE node_id=? AND record_id=?')
    if (write.run(row.record_id, row.node_id, row.reference).changes !== 1 || !confirm.get(row.node_id, row.record_id))
      throw new Error('The original captured ordering reference expansion is unconfirmed.')
    expanded++
  }
  return { throughNodeId: rows.at(-1)?.node_id ?? beforeNodeId, expanded, done: rows.length < limit }
}
