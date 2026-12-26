import type { DatabaseSync } from 'node:sqlite'
import { capturedOrderReference, matchesOrderReference, maxReferencedOrderIdBytes,
  orderNodeSource, orderReferenceFields, type OrderReferenceRow } from './captured-order-reference.js'

type BatchRow = OrderReferenceRow & { node_id: number; record_id: string | null; anchor: number | null }

// A collision can only keep an extra full ID. Never clear a bit during a pass.
function protectedTarget(bits: Uint8Array, id: number, mark = false) {
  const index = Math.floor(id / 8) % bits.length
  const mask = 1 << (id % 8)
  if (mark) bits[index] = bits[index]! | mask
  return (bits[index]! & mask) !== 0
}

/** The owner holds the writer lease across the entire descending pass and
 * commits each batch before advancing. Restart at null with a fresh bitmap
 * after losing the lease. Every incoming reference is newer than its target. */
export function repackOrderBatch(db: DatabaseSync, beforeNodeId: number | null, protectedTargets: Uint8Array, limit: number) {
  if (!db.isTransaction || !protectedTargets.length || !Number.isSafeInteger(limit) || limit < 1 ||
      (beforeNodeId !== null && (!Number.isSafeInteger(beforeNodeId) || beforeNodeId < 1)))
    throw new Error('Repacking captured order requires a transaction, target protection and a valid range.')
  const table = db.prepare("SELECT type FROM sqlite_schema WHERE name='captured_order_tree_nodes'").get()
  if (!table) return { throughNodeId: beforeNodeId, done: true, scanned: 0, shortened: 0, savedBytes: 0 }
  if (table.type !== 'table') throw new Error('The original captured ordering table is unavailable.')

  // Limit before grouping, including short IDs and references in the budget.
  // Only the earliest TEXT with identical ordering facts in this batch may
  // serve as an anchor. It will never be a candidate in a subsequent batch.
  const range = beforeNodeId === null ? '' : 'WHERE n.node_id<?'
  const rows = db.prepare(`WITH batch AS (
    SELECT n.node_id,n.session_id,n.epoch,n.first_sequence,n.lane,n.position,n.recorded_at,${orderReferenceFields},
      CASE WHEN typeof(n.record_id)='blob' THEN a.record_id
        WHEN octet_length(n.record_id)<=${maxReferencedOrderIdBytes} THEN n.record_id END AS record_id
    FROM ${orderNodeSource} ${range} ORDER BY n.node_id DESC LIMIT ?
  ) SELECT node_id,reference,target,record_id,
    min(CASE WHEN reference IS NULL THEN node_id END) OVER (
      PARTITION BY session_id,epoch,first_sequence,lane,position,recorded_at,record_id) AS anchor
    FROM batch ORDER BY node_id DESC`).all(...(beforeNodeId === null ? [limit] : [beforeNodeId, limit])) as BatchRow[]
  for (const row of rows) {
    if (row.node_id < 1) throw new Error('The original captured ordering node is invalid.')
    if (row.reference === null) continue
    if (row.target === null || row.record_id === null || !matchesOrderReference(row, row.record_id))
      throw new Error('An original captured ordering reference is invalid.')
    protectedTarget(protectedTargets, row.target, true)
  }

  let write, confirm, shortened = 0, savedBytes = 0
  for (const { node_id, reference, record_id, anchor } of rows) {
    if (reference !== null || record_id === null || anchor === null || anchor >= node_id ||
        protectedTarget(protectedTargets, node_id)) continue
    const key = capturedOrderReference(anchor, record_id)
    const saved = Buffer.byteLength(record_id) - key.length
    if (saved <= 0) continue
    write ??= db.prepare('UPDATE captured_order_tree_nodes SET record_id=? WHERE node_id=? AND record_id=?')
    confirm ??= db.prepare(`SELECT 1 FROM ${orderNodeSource}
      WHERE n.node_id=? AND n.record_id=? AND a.node_id=? AND a.record_id=?`)
    if (write.run(key, node_id, record_id).changes !== 1 || !confirm.get(node_id, key, anchor, record_id))
      throw new Error('The captured ordering reference replacement is unconfirmed.')
    shortened++
    savedBytes += saved
  }
  return { throughNodeId: rows.at(-1)?.node_id ?? beforeNodeId, done: rows.length < limit,
    scanned: rows.length, shortened, savedBytes }
}
