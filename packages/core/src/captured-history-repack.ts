import { statSync, statfsSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import { readCurrentSessionDatabase, sessionDatabaseFile, syncSessionDatabase } from './agent-session-database.js'
import { repackFrameBatch } from './captured-frame-repack.js'
import { repackHeaderBatch } from './captured-header-repack.js'
import { admitOrderProjection, capturedOrderWriteMode, type OrderWriter } from './captured-order-format.js'
import { repackOrderBatch } from './captured-order-repack.js'
import { requireRecoverySpace } from './storage-snapshot.js'

function inventory(db: DatabaseSync, file: string) {
  const volume = statfsSync(file)
  const info = statSync(file)
  const row = db.prepare(`SELECT page_size,page_count,freelist_count
    FROM pragma_page_size,pragma_page_count,pragma_freelist_count`).get()!
  return { allocatedBytes: info.blocks * 512, volumeAvailableBytes: volume.bavail * volume.bsize,
    fileBytes: Number(row.page_size) * Number(row.page_count),
    freePageBytes: Number(row.page_size) * Number(row.freelist_count) }
}

// Each batch has independent durability. Never persist a cursor or bitmap:
// after cancellation a new lease must re-observe all incoming references.
async function sweep(db: DatabaseSync, file: string, signal: AbortSignal | undefined) {
  const before = inventory(db, file)
  const directory = dirname(file)
  async function pass<T>(cursor: T, step: (cursor: T) => {
    next: T; scanned: number; changed: number; savedBytes: number; done: boolean
  }) {
    const totals = { scanned: 0, changed: 0, savedPayloadBytes: 0 }
    for (;;) {
      signal?.throwIfAborted()
      await requireRecoverySpace(directory, 32n * 1024n * 1024n)
      signal?.throwIfAborted()
      db.exec('BEGIN IMMEDIATE')
      try {
        if (capturedOrderWriteMode(db) !== 'checkpoints-v1')
          throw new Error('The original Session history maintenance authorization changed.')
        const batch = step(cursor)
        db.exec('COMMIT')
        totals.scanned += batch.scanned
        totals.changed += batch.changed
        totals.savedPayloadBytes += batch.savedBytes
        if (batch.done) return totals
        cursor = batch.next
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
      await setImmediate()
    }
  }
  const frames = await pass(0, cursor => {
    const batch = repackFrameBatch(db, cursor, 256)
    return { ...batch, next: batch.throughRowId, changed: batch.packed }
  })
  const headers = await pass(0, cursor => {
    const batch = repackHeaderBatch(db, cursor, 32)
    return { ...batch, next: batch.throughRowId, changed: batch.packed }
  })
  const targets = new Uint8Array(4 * 1024 * 1024)
  const order = await pass<number | null>(null, cursor => {
    const batch = repackOrderBatch(db, cursor, targets, 512)
    return { ...batch, next: batch.throughNodeId, changed: batch.shortened }
  })
  return { before, after: inventory(db, file), frames, headers, order }
}

/** Under the original Store lease. Repacking never publishes a replacement,
 * retires an original, takes a backup or claims a physical disk gain. */
export async function repackHistory(path: string, writer: OrderWriter, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const file = await sessionDatabaseFile(path)
  if (process.platform === 'darwin') {
    const { assertPrivateMaintenanceFile } = await import('./session-compaction.js')
    await assertPrivateMaintenanceFile(file)
  }
  const db = await readCurrentSessionDatabase(path)
  if (!db) throw new Error('The original Session database is unavailable.')
  let result
  try {
    admitOrderProjection(db, writer)
    db.exec('PRAGMA synchronous=EXTRA')
    result = await sweep(db, file, signal)
  } finally { db.close() }
  // A retry can observe only previously committed rows after a lost sync ACK.
  await syncSessionDatabase(path, 'in-place')
  return result
}
