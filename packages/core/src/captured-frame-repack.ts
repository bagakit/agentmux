import type { DatabaseSync } from 'node:sqlite'
import { capturedFrameWriter, hasCapturedFrames, maxFrameBytes } from './captured-body.js'
import { coldSummaryReader, coldSummaryRevision } from './captured-cold-segments.js'
import { encodeOriginalFrame, type Original } from './captured-frame-maintenance.js'

// Bound the physical scan even over long runs of gaps, cold locators or tiny
// rows. Only one original is materialized at a time, outside the scan cursor.
const maxRows = 256
const batchBytes = 4 * maxFrameBytes

/** Explicit offline work. The original owner holds and settles this transaction.
 * No retirement cut or background progress is needed or moved here. savedBytes
 * is the payload delta only, not a claim about pages or returned disk space. */
export function repackFrameBatch(db: DatabaseSync, afterRowId: number, limit: number) {
  if (!db.isTransaction || !Number.isSafeInteger(afterRowId) || afterRowId < 0 ||
      !Number.isSafeInteger(limit) || limit < 1)
    throw new Error('Repacking captured frames requires a transaction and a valid range.')
  const result = { throughRowId: afterRowId, done: true, scanned: 0, packed: 0, savedBytes: 0 }
  const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
  if (!table.get('captured_record_versions')) return result
  if (afterRowId === 0 && db.prepare('SELECT 1 FROM captured_record_versions WHERE rowid<=0 LIMIT 1').get())
    throw new Error('An original captured version has an invalid rowid.')
  const count = Math.min(limit, maxRows)
  const scan = db.prepare(`SELECT rowid, CASE WHEN typeof(item_json)='text' THEN octet_length(item_json) ELSE 0 END AS bytes
    FROM captured_record_versions WHERE rowid>? ORDER BY rowid LIMIT ?`)
  scan.setReadBigInts(true)
  const rows = scan.all(afterRowId, count + 1)
  if (!rows.length) return result

  // A compact summary cannot stand in for the text summary needed by an
  // older reader when the completed tool later moves to a cold segment.
  const summary = table.get('captured_process_headers') ? `AND NOT EXISTS (
    SELECT 1 FROM captured_process_headers p WHERE p.session_id=v.session_id AND p.epoch=v.epoch
    AND p.sequence=v.sequence AND (typeof(p.header_json)<>'text' OR p.record_id<>v.record_id OR p.revision<>v.revision))` : ''
  const indexed = hasCapturedFrames(db) ? `AND NOT EXISTS (
    SELECT 1 FROM captured_tool_frames f WHERE f.session_id=v.session_id AND f.epoch=v.epoch AND f.sequence=v.sequence)` : ''
  // An earlier Core can move a newly indexed frame to cold storage without
  // verifying its event. Leave that tool as TEXT until its own summary exists.
  const mayCool = table.get('captured_retirement_cuts') ? `h.latest_sequence=v.sequence AND h.kind='tool_call' AND h.activity=0
    AND EXISTS (SELECT 1 FROM captured_retirement_cuts c WHERE c.session_id=v.session_id AND c.epoch=v.epoch
      AND typeof(c.after_sequence)='integer' AND c.after_sequence BETWEEN 0 AND v.sequence-1)` : '0'
  const readable = coldSummaryReader(db)
  const read = db.prepare(`SELECT v.rowid,v.session_id,v.epoch,v.sequence,v.record_id,v.revision,
      (${mayCool}) AS may_cool,CAST(v.item_json AS BLOB) AS original
    FROM captured_record_versions v JOIN captured_streams s USING(session_id,epoch)
    JOIN captured_record_heads h USING(session_id,epoch,record_id)
    WHERE v.rowid=? AND s.state='ready' AND h.first_sequence BETWEEN 1 AND v.sequence
      AND h.latest_sequence BETWEEN v.sequence AND s.sequence AND v.sequence BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}
      AND typeof(v.item_json)='text' AND octet_length(v.item_json)=?
      AND octet_length(v.session_id)+octet_length(v.epoch)+octet_length(v.record_id)+octet_length(v.revision)<=${maxFrameBytes}
      ${summary} ${indexed}`)
  const write = db.prepare(`UPDATE captured_record_versions SET item_json=? WHERE rowid=? AND session_id=? AND epoch=?
    AND sequence=? AND record_id=? AND revision=? AND typeof(item_json)='text' AND CAST(item_json AS BLOB)=?`)
  let index, confirm, remaining = batchBytes
  for (const row of rows) {
    if (result.scanned === count) break
    const rowid = Number(row.rowid), bytes = Number(row.bytes)
    if (!Number.isSafeInteger(rowid)) throw new Error('Captured frame row exceeds the supported cursor range.')
    const eligible = bytes > 512 && bytes <= maxFrameBytes
    if (eligible && bytes > remaining) break
    result.throughRowId = rowid
    result.scanned++
    if (!eligible) continue
    const version = read.get(rowid, bytes) as (Original & { may_cool: number }) | undefined
    if (!version) continue
    remaining -= bytes
    // Account for the frame directory's repeated key and fixed-size fields.
    const minimumGain = Math.max(512, Buffer.byteLength(version.session_id) + Buffer.byteLength(version.epoch) + 64)
    const v = encodeOriginalFrame(version, minimumGain, (original, item) => {
      if (!version.may_cool) return true
      const expected = coldSummaryRevision(original, item)
      return expected === undefined || !!readable?.(version.session_id, version.epoch, version, expected)
    })
    if (!v) continue
    index ??= capturedFrameWriter(db)
    confirm ??= db.prepare(`SELECT 1 FROM captured_record_versions v JOIN captured_tool_frames f USING(session_id,epoch,sequence)
      WHERE v.rowid=? AND v.session_id=? AND v.epoch=? AND v.sequence=? AND v.record_id=? AND v.revision=?
      AND v.item_json=? AND f.raw_bytes=? AND f.created_at=?`)
    const key = [rowid, v.session_id, v.epoch, v.sequence, v.record_id, v.revision] as const
    if (write.run(v.frame, ...key, v.original).changes !== 1) throw new Error('Captured frame replacement is unconfirmed.')
    index(v.session_id, v.epoch, v.sequence, bytes, v.createdAt)
    if (!confirm.get(...key, v.frame, bytes, v.createdAt)) throw new Error('Captured frame readback is unconfirmed.')
    result.packed++
    result.savedBytes += bytes - v.frame.length
  }
  result.done = result.scanned === rows.length
  return result
}
