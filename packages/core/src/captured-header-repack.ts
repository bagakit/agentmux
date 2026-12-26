import type { DatabaseSync } from 'node:sqlite'
import { compressCapturedFrame, decodeCapturedFrame, maxFrameBytes } from './captured-body.js'
import { conversationRevision } from './conversation-stream.js'

const minimumHeaderBytes = 512

export function encodeHeader(json: string, revision: string) {
  const bytes = Buffer.byteLength(json)
  if (bytes < minimumHeaderBytes || bytes > maxFrameBytes) return json
  try {
    const frame = compressCapturedFrame(json, revision)
    if (frame.length + 128 <= bytes) return frame
  } catch { /* The original text projection remains available. */ }
  return json
}

// Bound the walk before filtering by representation or eligibility. Fetch at
// most one payload at a time, even when every header is near the decoder limit.
function headerWindow(db: DatabaseSync, afterRowId: number, limit: number) {
  if (!db.isTransaction || !Number.isSafeInteger(afterRowId) || afterRowId < 0 || !Number.isSafeInteger(limit) || limit < 1)
    throw new Error('Captured header maintenance requires a transaction and a valid range.')
  const table = db.prepare("SELECT type FROM sqlite_schema WHERE name='captured_process_headers'").get()
  if (table && table.type !== 'table') throw new Error('The captured process header table is unavailable.')
  if (table && afterRowId === 0 && db.prepare('SELECT 1 FROM captured_process_headers WHERE rowid<=0 LIMIT 1').get())
    throw new Error('An original captured process header has an invalid rowid.')
  const rows = table ? db.prepare(`SELECT rowid,typeof(header_json) AS storage,octet_length(header_json) AS bytes
    FROM captured_process_headers WHERE rowid>? ORDER BY rowid LIMIT ?`).all(afterRowId, limit) as
    { rowid: number; storage: string; bytes: number }[] : []
  return { rows, cursor: { throughRowId: rows.at(-1)?.rowid ?? afterRowId, done: rows.length < limit, scanned: rows.length } }
}

function headerWriter(db: DatabaseSync) {
  const write = db.prepare(`UPDATE captured_process_headers SET header_json=?
    WHERE rowid=? AND header_revision=? AND header_json=?`)
  const confirm = db.prepare('SELECT 1 FROM captured_process_headers WHERE rowid=? AND header_revision=? AND header_json=?')
  return (rowid: number, revision: string, before: string | Uint8Array, after: string | Uint8Array) => {
    if (write.run(after, rowid, revision, before).changes !== 1 || !confirm.get(rowid, revision, after))
      throw new Error('The captured process header conversion is unconfirmed.')
  }
}

// The owner admits the writer. Preserve the exact existing summary, including
// for an old version or an inaccessible segment. Never regenerate it from a head.
export function repackHeaderBatch(db: DatabaseSync, afterRowId: number, limit: number) {
  const { rows, cursor } = headerWindow(db, afterRowId, limit)
  let read, replace, packed = 0, savedBytes = 0
  for (const { rowid, storage, bytes } of rows) {
    if (storage !== 'text' || bytes < minimumHeaderBytes || bytes > maxFrameBytes) continue
    read ??= db.prepare(`SELECT p.session_id,p.record_id,p.header_revision,CAST(p.header_json AS BLOB) AS original
      FROM captured_process_headers p JOIN captured_streams s USING(session_id,epoch)
      JOIN captured_record_versions v ON v.session_id=p.session_id AND v.epoch=p.epoch AND v.sequence=p.sequence
        AND v.record_id=p.record_id AND v.revision=p.revision
      WHERE p.rowid=? AND s.state='ready' AND p.sequence BETWEEN 1 AND s.sequence AND octet_length(v.item_json)>4`)
    const row = read.get(rowid)
    if (!(row?.original instanceof Uint8Array) || typeof row.header_revision !== 'string') continue
    const json = Buffer.from(row.original).toString('utf8')
    try {
      const header = JSON.parse(json)
      if (header.kind !== 'captured' || header.item.kind !== 'tool_call' || header.item.agentSessionId !== row.session_id ||
          header.item.id !== row.record_id || conversationRevision(header) !== row.header_revision) continue
    } catch { continue }
    const frame = encodeHeader(json, row.header_revision)
    if (typeof frame === 'string' || !decodeCapturedFrame(frame, row.header_revision).equals(row.original)) continue
    replace ??= headerWriter(db)
    replace(rowid, row.header_revision, json, frame)
    packed++
    savedBytes += bytes - frame.length
  }
  return { ...cursor, packed, savedBytes }
}

// A portable copy needs no body or segment to recover the exact text. Include
// legacy compact summaries as well, so downgrade never relies on head metadata.
export function expandHeaderBatch(db: DatabaseSync, afterRowId: number, limit: number) {
  const { rows, cursor } = headerWindow(db, afterRowId, limit)
  let read, replace, expanded = 0
  for (const { rowid, storage, bytes } of rows) {
    if (storage === 'text') continue
    if (storage !== 'blob' || bytes > maxFrameBytes) throw new Error('Invalid captured process header storage.')
    read ??= db.prepare('SELECT header_json,header_revision FROM captured_process_headers WHERE rowid=?')
    const row = read.get(rowid)
    if (!(row?.header_json instanceof Uint8Array) || typeof row.header_revision !== 'string')
      throw new Error('The selected captured process header is unavailable.')
    const original = decodeCapturedFrame(row.header_json, row.header_revision)
    const json = original.toString('utf8')
    if (!original.equals(Buffer.from(json))) throw new Error('Invalid captured process header encoding.')
    replace ??= headerWriter(db)
    replace(rowid, row.header_revision, row.header_json, json)
    expanded++
  }
  return { ...cursor, expanded }
}
