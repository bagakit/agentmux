import { setImmediate } from 'node:timers/promises'
import { dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { readCurrentSessionDatabase } from './agent-session-database.js'
import { reconcileOrderFormat } from './captured-order-format.js'
import { coldLocatorDigest, coldUnavailable, isColdFrame, locatorBytes } from './captured-cold-file.js'
import { warmColdFrames } from './captured-cold-segments.js'
import { AgentMuxError } from './errors.js'
import { requireRecoverySpace, syncFile } from './storage-snapshot.js'

// A missing directory entry cannot prove a self-contained record. SQLite can
// filter by stored BLOB length without reading overflow pages. Only locator-sized
// values cross into JS. The live operation always uses the Session key.
const locatorCandidates = `SELECT item_json FROM captured_record_versions WHERE
  octet_length(item_json)=? AND typeof(item_json)='blob'`

export type InlineCursor = { epoch: string; sequence: number }
export function checkInlineBatch(db: DatabaseSync, sessionId: string, start?: InlineCursor) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='captured_record_versions'").get()) return
  const lower = [start?.epoch ?? '', start?.sequence ?? 0] as const
  const boundary = db.prepare(`SELECT epoch,sequence FROM captured_record_versions
    WHERE session_id=? AND (epoch,sequence)>(?,?) ORDER BY epoch,sequence LIMIT 1 OFFSET 1023`)
    .get(sessionId, ...lower) as InlineCursor | undefined
  const candidates = db.prepare(locatorCandidates + ` AND session_id=? AND (epoch,sequence)>(?,?)
    ${boundary ? 'AND (epoch,sequence)<=(?,?)' : ''}`)
  const upper = boundary ? [boundary.epoch, boundary.sequence] : []
  for (const row of candidates.iterate(locatorBytes, sessionId, ...lower, ...upper))
    if (row.item_json instanceof Uint8Array && isColdFrame(row.item_json)) coldUnavailable()
  return boundary
}

// Validate exactly the rows in this deletion transaction. If a registration
// was lost, rollback preserves both the locator and the original pending task.
export function deleteCapturedVersionBatch(db: DatabaseSync, sessionId: string) {
  const rows = db.prepare(`DELETE FROM captured_record_versions WHERE session_id=? AND rowid IN
    (SELECT rowid FROM captured_record_versions WHERE session_id=? LIMIT 128)
    RETURNING epoch, sequence, CASE WHEN octet_length(item_json)=? AND typeof(item_json)='blob'
      THEN item_json END AS candidate`).all(sessionId, sessionId, locatorBytes)
  let registered
  for (const { candidate, epoch, sequence } of rows) {
    if (!(candidate instanceof Uint8Array) || !isColdFrame(candidate)) continue
    registered ??= db.prepare(`SELECT 1 FROM captured_cold_segments c
      WHERE session_id=? AND epoch=? AND phase='cold' AND digest=? AND first_sequence<=?
        AND EXISTS (SELECT 1 FROM json_each(c.sequences) WHERE value=?)
      ORDER BY first_sequence DESC LIMIT 1`)
    if (!registered.get(sessionId, epoch!, coldLocatorDigest(candidate), sequence!, sequence!)) coldUnavailable()
  }
  return rows.length
}

// Only the private prepared member has this revision. Its digest is checked
// again by the restore journal and on the exact copy before publication.
export function inlineSnapshotRevision(sha256: string) { return 'inline:' + sha256 }

// Walk a private recovery copy in key ranges, yielding between bounded reads.
// No live writer or live read transaction is held during this verification.
export async function assertInlineSnapshot(db: DatabaseSync) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='captured_record_versions'").get()) return
  // One forward pass on the private copy. LIMIT bounds input *before* the
  // length test, including when a large snapshot has no external details.
  // Only locator-sized BLOBs cross the JS boundary. Do not read payloads
  // into a temporary table just to find each batch's last signed rowid.
  const batch = db.prepare(`SELECT max(id) AS last, group_concat(candidate) AS candidates FROM (
    SELECT rowid AS id, CASE WHEN octet_length(item_json)=? AND typeof(item_json)='blob'
      THEN hex(item_json) END AS candidate FROM captured_record_versions
      WHERE rowid>=? ORDER BY rowid LIMIT 2048)`)
  batch.setReadBigInts(true)
  let lower = -(1n << 63n)
  for (;;) {
    const row = batch.get(locatorBytes, lower) as { last: bigint | null; candidates: string | null }
    if (row.candidates) for (const candidate of row.candidates.split(','))
      if (isColdFrame(Buffer.from(candidate, 'hex'))) coldUnavailable()
    if (row.last === null || row.last === (1n << 63n) - 1n) return
    lower = row.last + 1n
    await setImmediate()
  }
}

/** Fold each bounded immutable segment back into the *private* SQLite snapshot.
 * The caller verifies the resulting self-contained database before publication.
 * A concurrent return to inline can remove a source file. In that case this
 * candidate fails; the previous recovery point is not superseded. */
export async function inlineRecoverySegments(file: string, sourcePath: string, incarnation: string, purpose: 'capture' | 'restore' = 'capture') {
  const db = await readCurrentSessionDatabase(file)
  try {
    if (!db || db.prepare('SELECT incarnation FROM identity').get()?.incarnation !== incarnation)
      throw new AgentMuxError('The staged Session database changed before recovery capture.', 'RECOVERY_SOURCE_CHANGED')
    // A portable snapshot must also be readable by a pre-reference Core.
    await reconcileOrderFormat(db, file, incarnation, 'inline')
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='captured_cold_segments'").get()) {
      // A lost registry and directory can leave committed locators behind.
      // Only an actual new snapshot pays for this check, never revision reuse.
      return await assertInlineSnapshot(db)
    }
    const next = db.prepare('SELECT session_id, epoch, first_sequence FROM captured_cold_segments ORDER BY session_id, epoch, first_sequence LIMIT 1')
    let row = next.get()
    const changed = !!row
    while (row) {
      await requireRecoverySpace(dirname(file), 4n * 1024n * 1024n)
      db.exec('BEGIN IMMEDIATE')
      try {
        warmColdFrames(db, String(row.session_id), sourcePath, 1)
        const following = next.get()
        if (following && following.session_id === row.session_id && following.epoch === row.epoch &&
            following.first_sequence === row.first_sequence)
          throw new AgentMuxError('The original Session detail segment is unresolved.', 'RECOVERY_SOURCE_UNAVAILABLE')
        db.exec('COMMIT')
        row = following
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
      if (row) await setImmediate()
    }
    await assertInlineSnapshot(db)
    if (!changed || purpose === 'restore') return
  } finally { db?.close() }
  await syncFile(file)
}
