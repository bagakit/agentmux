import type { DatabaseSync } from 'node:sqlite'
import { dirname } from 'node:path'
import { mintObjectId } from './object-id.js'
import { requireRecoverySpace } from './storage-snapshot.js'
import { setImmediate } from 'node:timers/promises'
import { checkpointReserve, expandCheckpointBatch, verifyExpandedRoots } from './captured-order-checkpoints.js'
import { expandCapturedOrderReferences, maxReferencedOrderIdBytes, type CapturedOrderMode } from './captured-order-reference.js'

// A pre-reference Core checks this header before reading Session records.
// user_version independently identifies the input restoration contract.
export const inlineSessionId = 0x414d5353 // AMSS
const referencedSessionId = 0x414d5352 // AMSR
const checkpointSessionId = 0x414d5343 // AMSC

export function sessionOrderFormat(db: DatabaseSync): CapturedOrderMode {
  switch (db.prepare('PRAGMA application_id').get()?.application_id) {
    case inlineSessionId: return 'inline'
    case referencedSessionId: return 'reference-v1'
    case checkpointSessionId: return 'checkpoints-v1'
    default: throw new Error('Not an AgentMux Session database.')
  }
}

type Coverage = CapturedOrderMode | 'unknown'

// Permission is local to the current Store's projection connection. Neither
// a recovery copy nor a newly opened Store inherits the writer's admission.
export type OrderWriter = { incarnation: string; activation: string }
const admitted = new WeakMap<DatabaseSync, OrderWriter>()
export function admitOrderProjection(db: DatabaseSync, writer: OrderWriter) {
  admitted.set(db, writer)
}

export function capturedOrderWriteMode(db: DatabaseSync): CapturedOrderMode {
  const writer = admitted.get(db)
  if (!writer || !db.isTransaction) return 'inline'
  const mode = sessionOrderFormat(db)
  if (mode === 'inline') return mode
  return db.prepare('SELECT 1 FROM identity WHERE incarnation=? AND order_activation=?')
    .get(writer.incarnation, writer.activation) ? mode : 'inline'
}

function setActivation(db: DatabaseSync, incarnation: string, activation: string | null) {
  const result = db.prepare('UPDATE identity SET order_activation=? WHERE incarnation=?').run(activation, incarnation)
  if (result.changes !== 1 || db.prepare('SELECT order_activation FROM identity WHERE incarnation=?')
    .get(incarnation)?.order_activation !== activation) throw new Error('The Session order activation is unconfirmed.')
}

function publish(db: DatabaseSync, mode: CapturedOrderMode) {
  const tag = mode === 'inline' ? inlineSessionId : mode === 'reference-v1' ? referencedSessionId : checkpointSessionId
  db.exec('PRAGMA application_id=' + tag)
  if (sessionOrderFormat(db) !== mode) throw new Error('Session order format publication failed.')
}

// A header is a reader floor, not proof that all rows really are inline.
// Check only on an explicit downgrade or private recovery cut. Bound each
// SQLite step, even when references are sparse or the table is all TEXT.
async function verifyInline(db: DatabaseSync) {
  await verifyExpandedRoots(db)
  const table = db.prepare("SELECT type FROM sqlite_schema WHERE name='captured_order_tree_nodes'").get()
  if (!table) return
  if (table.type !== 'table') throw new Error('The original captured ordering table is unavailable.')
  const next = db.prepare(`SELECT max(node_id) AS last, min(inline) AS clean FROM (
    SELECT node_id, typeof(record_id)='text' AS inline FROM captured_order_tree_nodes
    WHERE node_id>=? ORDER BY node_id LIMIT 2048)`)
  next.setReadBigInts(true)
  let start = -(1n << 63n)
  for (;;) {
    const row = next.get(start) as { last: bigint | null; clean: bigint | null }
    if (row.last === null) return
    if (!row.clean) throw new Error('The captured order is not fully inline.')
    if (row.last === (1n << 63n) - 1n) return
    start = row.last + 1n
    await setImmediate()
  }
}

export async function assertPortableOrder(db: DatabaseSync) {
  if (sessionOrderFormat(db) !== 'inline' ||
      db.prepare("SELECT 1 FROM pragma_table_info('identity') WHERE name='order_activation'").get())
    throw new Error('Prepare an inline captured order snapshot before restoring this Session database.')
  await verifyInline(db)
}

function writeBatch<T>(db: DatabaseSync, update: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = update()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

async function restoreCheckpoints(db: DatabaseSync, directory: string) {
  const { expandHeaderBatch } = await import('./captured-header-repack.js')
  let next: ReturnType<typeof expandCheckpointBatch> = { cursor: undefined, budget: checkpointReserve }
  while (next) {
    const { cursor, budget }: NonNullable<ReturnType<typeof expandCheckpointBatch>> = next
    await requireRecoverySpace(directory, budget)
    next = writeBatch(db, () => expandCheckpointBatch(db, cursor, budget))
    await setImmediate()
  }
  let after = 0
  for (;;) {
    await requireRecoverySpace(directory, 16n * 1024n * 1024n)
    const batch = writeBatch(db, () => expandHeaderBatch(db, after, 32))
    if (batch.done) break
    after = batch.throughRowId
    await setImmediate()
  }
}

async function expandAll(db: DatabaseSync, directory: string) {
  const page = BigInt(Number(db.prepare('PRAGMA page_size').get()!.page_size))
  // Bound the next batch, including overflow pages, journal and COW.
  const limit = 512
  const reserve = BigInt(limit) * (BigInt(maxReferencedOrderIdBytes) + 4n * page) * 2n
  let cursor: number | null = null, expanded = 0
  for (;;) {
    await requireRecoverySpace(directory, reserve)
    const batch = writeBatch(db, () => expandCapturedOrderReferences(db, cursor, limit))
    expanded += batch.expanded
    if (batch.done) return expanded
    cursor = batch.throughNodeId
    await setImmediate()
  }
}

/** Under the original Store lease in a quiescent deployment, or on a private
 * recovery candidate. Never open a legacy reader after a failed transition. */
export async function reconcileOrderFormat(db: DatabaseSync, file: string, incarnation: string, target: Coverage):
    Promise<{ mode: CapturedOrderMode; expanded: number; writer?: OrderWriter }> {
  const original = sessionOrderFormat(db)
  if (!incarnation || db.prepare('SELECT incarnation FROM identity').get()?.incarnation !== incarnation)
    throw new Error('The original Session database incarnation changed.')
  if (target === 'unknown') return { mode: original, expanded: 0 }
  if (target === 'inline' && original === 'inline') {
    await assertPortableOrder(db)
    return { mode: original, expanded: 0 }
  }

  const directory = dirname(file)
  const headerSpace = 512n * 1024n
  db.exec('PRAGMA synchronous=EXTRA')
  if (target !== 'inline') {
    if (original === 'checkpoints-v1' && target !== original)
      throw new Error('Return the Session database to inline format before admitting an older reader.')
    const current = original === target ? db.prepare('SELECT order_activation FROM identity').get()?.order_activation : null
    if (current !== null && (typeof current !== 'string' || !current)) throw new Error('Invalid Session order activation.')
    const activation = current ?? mintObjectId()
    if (current === null) {
      await requireRecoverySpace(directory, headerSpace)
      writeBatch(db, () => {
        if (original === 'inline') db.exec('ALTER TABLE identity ADD COLUMN order_activation TEXT')
        setActivation(db, incarnation, activation)
        publish(db, target)
      })
    }
    return { mode: target, expanded: 0, writer: { incarnation, activation } }
  }

  // Revoke every admitted writer before the first batch. Old handles cannot
  // start writing references again after a partial downgrade or re-upgrade.
  await requireRecoverySpace(directory, headerSpace)
  writeBatch(db, () => setActivation(db, incarnation, null))
  if (original === 'checkpoints-v1') await restoreCheckpoints(db, directory)
  const expanded = await expandAll(db, directory)
  await verifyInline(db)
  await requireRecoverySpace(directory, headerSpace)
  writeBatch(db, () => {
    db.exec('ALTER TABLE identity DROP COLUMN order_activation')
    publish(db, target)
  })
  return { mode: target, expanded }
}
