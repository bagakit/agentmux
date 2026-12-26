import fs from 'node:fs'
import { performance } from 'node:perf_hooks'
import type { DatabaseSync } from 'node:sqlite'
import { cancelledImageReplacement, readPublication } from './publication-cancelled-image.js'

// Keep normal operations, reads and offline expansion independent of the
// background budget. The historical repeats fit in a single 2 MiB row.
const MiB = 1024 ** 2
const maxRow = 2 * MiB
const maxLog = 4 * MiB
// Keep the normal 512 MiB reserve plus room for dirty pages, indexes and
// sidecars under both secure deletion settings, including checkpoint I/O.
const reserve = 512 * MiB + 4 * maxLog
const windowSize = 32
const [major, minor] = process.versions.sqlite?.split('.').map(Number) ?? []
// Prior to SQLite 3.51, unknown checkpoint modes silently meant PASSIVE.
// Never use that as a capability probe on a potentially large log.
const reportsWal = major === 3 && minor !== undefined && minor >= 51

/** Only the original services owner calls this, before ConnectionSecrets' first DDL. */
export function prepareNewConnectionStorage(db: DatabaseSync) {
  try {
    if (db.prepare('PRAGMA page_count').get()?.page_count === 0) db.exec('PRAGMA auto_vacuum=INCREMENTAL')
  } catch { /* Optional layout choice. Existing storage and its original initialization remain authoritative. */ }
}

function share(db: DatabaseSync, ordinal: number) {
  // Bound the first image too. Do not bring another slot or an arbitrarily
  // large predecessor into the decoder. Preserve the Store's full authority
  // checks for *both* records inside this same SQLite snapshot.
  const row = db.prepare(`SELECT operation_id FROM connector_publication_operation o
    WHERE ordinal=? AND state='cancelled' AND typeof(operation_json)='text'
      AND (SELECT octet_length(h.operation_json) FROM connector_publication_operation h
        INDEXED BY connector_publication_fragments
        WHERE h.projection_id=o.projection_id AND h.fragment_ordinal=o.fragment_ordinal
        ORDER BY h.ordinal LIMIT 1) BETWEEN 1 AND ?`).get(ordinal, maxRow)
  if (typeof row?.operation_id !== 'string') return
  let shared: string | undefined, restored: string
  try {
    shared = cancelledImageReplacement(db, row.operation_id, 'shared-v1')
    if (shared === undefined) return
    restored = JSON.stringify(readPublication(db, shared, 'cancelled'))
  } catch (error) {
    // Invalid historical JSON/shape is not evidence against its neighbours.
    if (error instanceof SyntaxError || error instanceof TypeError || error instanceof RangeError) return
    throw error
  }
  // Compare the actual bytes, including invalid UTF-8, before replacing
  // anything. Hold this exact slot and the attempt history through commit.
  db.prepare(`UPDATE connector_publication_operation SET operation_json=?
    WHERE ordinal=? AND operation_id=? AND state='cancelled'
      AND CAST(operation_json AS BLOB)=CAST(? AS BLOB)`).run(shared, ordinal, row.operation_id, restored)
}

function advance(db: DatabaseSync) {
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='connector_publication_image_progress'").get()
  const cursor = exists ? db.prepare('SELECT ordinal FROM connector_publication_image_progress WHERE id=1').get()?.ordinal : 0
  if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor < 0) return 'blocked'
  let last = cursor, candidate: number | undefined
  // No state predicate before LIMIT. Unrelated history must not turn one
  // idle slice into an unbounded search. octet_length reads the record header.
  const metadata = db.prepare(`SELECT ordinal, octet_length(operation_json) AS bytes
    FROM connector_publication_operation NOT INDEXED WHERE ordinal>? ORDER BY ordinal LIMIT ?`)
  for (const row of metadata.iterate(cursor, windowSize)) {
    last = Number(row.ordinal)
    if (Number(row.bytes) >= 32 * 1024 && Number(row.bytes) <= maxRow) {
      candidate = last
      break
    }
  }
  if (last === cursor) return 'done'
  if (candidate !== undefined) share(db, candidate)
  if (!exists) db.exec('CREATE TABLE connector_publication_image_progress(id INTEGER PRIMARY KEY CHECK(id=1), ordinal INTEGER NOT NULL)')
  db.prepare(`INSERT INTO connector_publication_image_progress VALUES(1,?)
    ON CONFLICT(id) DO UPDATE SET ordinal=excluded.ordinal`).run(last)
  return 'more'
}

type Outcome = 'more' | 'done' | 'retry' | 'blocked'

// Only a bounded passive checkpoint. Leave a large log to normal SQLite
// writer policy. Its allocated size can remain high even after all frames
// have been backfilled, so use the live frame count whenever available.
function checkpoint(db: DatabaseSync, path: string, pageSize: number, finish: boolean) {
  let bytes: number
  if (reportsWal) {
    const wal = db.prepare('PRAGMA main.wal_checkpoint(NOOP)').get()
    if (wal?.busy !== 0 || Number(wal.log) < 0) return false
    if (wal.log === wal.checkpointed) return true
    bytes = Number(wal.log) * pageSize
  } else {
    bytes = fs.statSync(path + '-wal', { throwIfNoEntry: false })?.size ?? 0
  }
  if (bytes > maxLog) return false
  if (!finish && bytes < MiB) return true
  const state = db.prepare('PRAGMA main.wal_checkpoint(PASSIVE)').get()
  return state?.busy === 0 && state.log === state.checkpointed && Number(state.log) >= 0
}

// No new connection, path reopen, service pause or change to durability or
// deletion settings. Never join an application transaction or wait for locks.
export function maintainPublicationStorage(db: DatabaseSync): Outcome {
  if (db.isTransaction) return 'retry'
  const path = db.location()
  if (!path) return 'done'
  const volume = fs.statfsSync(path)
  if (volume.bavail * volume.bsize < reserve) return 'retry'
  const timeout = Number(db.prepare('PRAGMA busy_timeout').get()?.timeout)
  if (!Number.isSafeInteger(timeout) || timeout < 0) return 'retry'
  db.exec('PRAGMA busy_timeout=0')
  try {
    const pageSize = Number(db.prepare('PRAGMA page_size').get()?.page_size)
    if (!checkpoint(db, path, pageSize, false)) return 'retry'
    db.exec('BEGIN IMMEDIATE')
    const outcome = advance(db)
    // Continuous new deliveries must not postpone returning old pages.
    const pages = Math.min(64, Math.floor(256 * 1024 / pageSize))
    const shrink = outcome !== 'blocked' && pages > 0 && db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum === 2
      && Number(db.prepare('PRAGMA freelist_count').get()?.freelist_count) >= pages
    if (shrink) db.exec(`PRAGMA main.incremental_vacuum(${pages})`)
    db.exec('COMMIT')
    // A previous shrink may have committed behind an older reader. Finish
    // checkpointing even if fewer than one batch of pages remain now.
    if ((shrink || outcome === 'done') && !checkpoint(db, path, pageSize, true)) return 'retry'
    return shrink ? 'more' : outcome
  } catch {
    if (db.isTransaction) db.exec('ROLLBACK')
    return 'retry'
  } finally { db.exec('PRAGMA busy_timeout=' + timeout) }
}

export function publicationMaintenance(db: DatabaseSync, occupied: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let backoff = 60_000
  function schedule(delay: number) {
    if (timer) return
    const due = performance.now() + delay
    const initial = performance.eventLoopUtilization()
    timer = setTimeout(() => {
      timer = undefined
      const start = performance.now()
      let result: Outcome | 'busy' = 'retry'
      try {
        if (!occupied()) {
          const busy = start - due >= 50 || performance.eventLoopUtilization(initial).active >= delay / 2
          result = busy ? 'busy' : maintainPublicationStorage(db)
        }
      } catch { /* A failed observation never revokes storage or publication. */ }
      if (result === 'busy') {
        // A brief foreground burst is cheap to recheck without touching
        // storage. Preserve the separate backoff for backups and DB failures.
        schedule(Math.min(15_000, Math.max(2_000, delay * 2)))
      } else if (result === 'retry') {
        schedule(backoff)
        backoff = Math.min(3_600_000, backoff * 2)
      } else {
        backoff = 60_000
        if (result === 'more') schedule(Math.max(500, 20 * (performance.now() - start)))
      }
    }, delay)
    timer.unref()
  }
  return {
    wake: () => schedule(30_000),
    close: () => { if (timer) clearTimeout(timer); timer = undefined },
  }
}
