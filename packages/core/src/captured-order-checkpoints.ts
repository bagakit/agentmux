import { setImmediate } from 'node:timers/promises'
import { crc32 } from 'node:zlib'
import { conversationOrderTime } from './conversation-stream.js'
import type { DatabaseSync } from 'node:sqlite'
import { CapturedOrderTree, type CapturedOrderInsertion, type CapturedOrderMember } from './captured-order-tree.js'

// Pack a distance and checksum in one negative integer. Resolve directly
// to a positive root. Only first inserts can extend the run.
export const checkpointSpan = 16
export type CheckpointKey = { session_id: string; epoch: string; through_sequence: number }
type RootRow = CheckpointKey & { root_id: number | null }

function invalid(): never { throw new Error('The captured order checkpoint is incomplete.') }

export function checkpointBase(through: number, marker: number) {
  const distance = -marker % checkpointSpan
  if (!Number.isSafeInteger(marker) || distance < 1 || distance >= through) invalid()
  return through - distance
}

export function deferredRoot(base: number, row: CapturedOrderMember) {
  const { first_sequence, record_id, lane, position, recorded_at } = row
  const distance = first_sequence - base
  if (distance < 1 || distance >= checkpointSpan) invalid()
  const check = crc32(JSON.stringify([base, first_sequence, record_id, lane, position, recorded_at]))
  return -(check * checkpointSpan + distance)
}

export function replayOrder(db: DatabaseSync, id: string, epoch: string, through: number, marker: number) {
  const start = checkpointBase(through, marker)
  const base = db.prepare(`SELECT r.root_id FROM captured_order_roots r
    JOIN captured_order_tree_nodes n ON n.node_id=r.root_id AND n.session_id=r.session_id AND n.epoch=r.epoch
    WHERE r.session_id=? AND r.epoch=? AND r.through_sequence=?`).get(id, epoch, start)?.root_id
  if (typeof base !== 'number' || !Number.isSafeInteger(base) || base <= 0) invalid()
  const changes: CapturedOrderInsertion[] = []
  const rows = db.prepare(`SELECT r.through_sequence,r.root_id,w.record_id,w.lane,w.position,w.recorded_at
    FROM captured_order_roots r
    CROSS JOIN captured_order_witnesses w ON w.session_id=r.session_id AND w.epoch=r.epoch AND w.sequence=r.through_sequence
    CROSS JOIN captured_record_versions v ON v.session_id=w.session_id AND v.epoch=w.epoch AND v.sequence=w.sequence
      AND v.record_id=w.record_id AND v.revision=w.revision
    CROSS JOIN captured_record_heads h ON h.session_id=w.session_id AND h.epoch=w.epoch AND h.record_id=w.record_id
      AND h.first_sequence=w.sequence
    WHERE r.session_id=? AND r.epoch=? AND r.through_sequence>? AND r.through_sequence<=?
    ORDER BY r.through_sequence`).iterate(id, epoch, start, through)
  for (const { through_sequence, root_id, record_id, lane, position, recorded_at } of rows) {
    const first_sequence = start + changes.length + 1
    if (first_sequence !== through_sequence || typeof record_id !== 'string' || typeof lane !== 'string' ||
        typeof position !== 'number' || !Number.isSafeInteger(position) || position < 1 ||
        (!lane && position !== first_sequence) ||
        (recorded_at !== null && (typeof recorded_at !== 'number' || conversationOrderTime(recorded_at) === undefined))) invalid()
    const member = { record_id, first_sequence, lane, position, recorded_at }
    if (root_id !== deferredRoot(start, member)) invalid()
    changes.push({ member })
  }
  if (changes.length !== through - start) invalid()
  return { base, changes }
}

// Materialize the newest deferred cut before a move, a writer change or
// a rollback. Earlier cuts still see exactly the same immutable prefix.
export function materializeOrder(db: DatabaseSync, tree: CapturedOrderTree, id: string, epoch: string, through: number, marker: number) {
  const { base, changes } = replayOrder(db, id, epoch, through, marker)
  return replaceRoot(db, id, epoch, through, marker, tree.insertBatch(base, changes))
}

function replaceRoot(db: DatabaseSync, id: string, epoch: string, through: number, marker: number, root: number | null) {
  if (!root || db.prepare(`UPDATE captured_order_roots SET root_id=?
    WHERE session_id=? AND epoch=? AND through_sequence=? AND root_id=?`).run(root, id, epoch, through, marker).changes !== 1 ||
    !db.prepare('SELECT 1 FROM captured_order_roots WHERE session_id=? AND epoch=? AND through_sequence=? AND root_id=?')
      .get(id, epoch, through, root)) invalid()
  return root
}

/** Descending keyset scan. A partial rollback always leaves the prefix that
 * an earlier deferred root needs. No unbounded seek past ordinary roots. */
function rootWindow(db: DatabaseSync, before: CheckpointKey | undefined, limit: number) {
  const table = db.prepare("SELECT type FROM sqlite_schema WHERE name='captured_order_roots'").get()
  if (!table) return []
  if (table.type !== 'table') invalid()
  return db.prepare(`SELECT session_id,epoch,through_sequence,root_id FROM captured_order_roots
    ${before ? 'WHERE (session_id,epoch,through_sequence)<(?,?,?)' : ''}
    ORDER BY session_id DESC,epoch DESC,through_sequence DESC LIMIT ?`)
    .all(...(before ? [before.session_id, before.epoch, before.through_sequence, limit] : [limit])) as RootRow[]
}

export async function verifyExpandedRoots(db: DatabaseSync) {
  let cursor: CheckpointKey | undefined
  for (;;) {
    const rows = rootWindow(db, cursor, 2048)
    if (rows.some(row => row.root_id !== null && row.root_id < 0)) invalid()
    if (rows.length < 2048) return
    cursor = rows.at(-1)
    await setImmediate()
  }
}

export const checkpointReserve = 16n * 1024n * 1024n

export function expandCheckpointBatch(db: DatabaseSync, before: CheckpointKey | undefined, budget: bigint) {
  if (!db.isTransaction) invalid()
  const limit = 64
  const rows = rootWindow(db, before, limit)
  const page = Number(db.prepare('PRAGMA page_size').get()!.page_size)
  let cursor = before, remaining = budget
  for (const row of rows) {
    const { session_id: id, epoch, through_sequence: through, root_id: marker } = row
    if (marker !== null && marker < 0) {
      const { base, changes } = replayOrder(db, id, epoch, through, marker)
      const plan = new CapturedOrderTree(db, id, epoch).planInline(base, changes, page)
      if (plan.reserve > remaining)
        return { cursor, budget: plan.reserve > checkpointReserve ? plan.reserve : checkpointReserve }
      remaining -= plan.reserve
      replaceRoot(db, id, epoch, through, marker, plan.write())
    }
    cursor = row
  }
  return rows.length === limit ? { cursor, budget: checkpointReserve } : undefined
}
