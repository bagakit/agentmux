import type { DatabaseSync } from 'node:sqlite'
import { constants, crc32, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { AgentMuxError } from './errors.js'
import { isColdFrame, resolveColdBody, type ColdFrameCache } from './captured-cold-file.js'
import type { AgentTimelineItem } from './types.js'

// SQLite's storage class identifies the representation. Keep directory titles,
// activity evidence and input ordering facts directly readable as JSON.
// The frame format is bounded independently of future mutation limits. Larger
// merged records remain ordinary JSON and are accepted on the same write path.
export const maxFrameBytes = 128 * 1024
const frameOptions = { params: { [constants.ZSTD_c_compressionLevel]: 1 } }

// Only ordinary replies and system context qualify. A notification, input
// reference or new structured field keeps its original inline representation.
const messageFields: ReadonlySet<string> = new Set([
  'id', 'agentSessionId', 'kind', 'source', 'status', 'createdAt', 'updatedAt',
  'title', 'content', 'contentEligibility', 'eventName'
] satisfies (keyof AgentTimelineItem)[])

// Bind the exact compressed bytes to their original revision. The streaming
// decoder alone can return a full payload even with a truncated checksum.
function checksum(bytes: Uint8Array, revision: string) {
  return crc32(bytes, crc32(revision))
}

export function compressCapturedFrame(bytes: string | Uint8Array, revision: string): Buffer {
  const payload = zstdCompressSync(bytes, frameOptions)
  const frame = Buffer.allocUnsafe(4 + payload.length)
  frame.writeUInt32LE(checksum(payload, revision))
  frame.set(payload, 4)
  return frame
}

export function encodeCapturedBody(item: AgentTimelineItem, json: string, revision: string, context?: DatabaseSync | 'offline'): string | Buffer {
  const message = item.kind === 'assistant_message' || item.kind === 'system_message'
  if (item.inputOrigin || (!message && item.kind !== 'tool_call')) return json
  // Older readers rebuild order through json_array(REAL created_at), which
  // can round to 15 significant digits. Keep larger integer times in JSON.
  if (item.createdAt >= 1_000_000_000_000_000) return json
  const bytes = Buffer.byteLength(json)
  // When replacing a tool body the old version header also remains on disk.
  // Count keys repeated in the new row. For a small append the extra frame
  // index write costs more than keeping the original JSON inline.
  if (bytes > maxFrameBytes) return json
  // Offline batches share the index write across many originals. They still
  // need a measured gain and an exact round trip through the same decoder.
  if (bytes < 2048 && context !== 'offline') {
    if (!context || item.kind !== 'tool_call') return json
    const keys = Buffer.byteLength(item.id) + Buffer.byteLength(item.agentSessionId) + Buffer.byteLength(revision)
    if (bytes + keys < 2048) return json
  }
  if (message && (!item.content || item.source === 'user' || Object.keys(item).some(key => !messageFields.has(key)))) return json
  try {
    const frame = compressCapturedFrame(json, revision)
    if (frame.length - 4 + 512 >= bytes) return json
    // A small replacement must never require a new table in a full legacy database.
    if (bytes < 2048 && context && context !== 'offline' && !hasCapturedFrames(context)) return json
    return frame
  } catch (cause) {
    process.emitWarning(`Storing the original captured JSON after compression failed: ${String(cause)}`,
      { code: 'AGENT_CAPTURE_COMPRESSION_FAILED' })
    return json
  }
}

export function decodeCapturedFrame(body: Uint8Array, revision: string): Buffer {
  try {
    const frame = Buffer.from(body.buffer, body.byteOffset, body.byteLength)
    const payload = frame.subarray(4)
    if (frame.readUInt32LE() === checksum(payload, revision))
      return zstdDecompressSync(payload, { maxOutputLength: maxFrameBytes })
  } catch (cause) {
    throw new AgentMuxError('Cannot decode the selected captured version.', 'AGENT_CONVERSATION_VERSION_UNAVAILABLE', String(cause))
  }
  throw new AgentMuxError('The selected captured version does not match its frame.', 'AGENT_CONVERSATION_VERSION_UNAVAILABLE')
}

export function parseCapturedBody(db: DatabaseSync, row: Record<string, unknown>, cache: ColdFrameCache,
  onInlineFrame?: (rawBytes: number) => void): AgentTimelineItem {
  const body = row.item_json
  if (typeof body === 'string') return JSON.parse(body)
  if (!(body instanceof Uint8Array) || typeof row.revision !== 'string')
    throw new AgentMuxError('The selected captured version does not match its frame.', 'AGENT_CONVERSATION_VERSION_UNAVAILABLE')
  const cold = isColdFrame(body)
  const bytes = cold
    ? resolveColdBody(db, body, row.revision, cache)
    : decodeCapturedFrame(body, row.revision)
  if (!cold) onInlineFrame?.(bytes.length)
  try { return JSON.parse(bytes.toString('utf8')) }
  catch (cause) {
    throw new AgentMuxError('Cannot decode the selected captured version.', 'AGENT_CONVERSATION_VERSION_UNAVAILABLE', String(cause))
  }
}

// Keep size and order queries off overflow pages, even before a conversation
// projection exists. The original version owns this small covering index.
export function capturedFrameWriter(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS captured_tool_frames (
    session_id TEXT NOT NULL, epoch TEXT NOT NULL, sequence INTEGER NOT NULL,
    raw_bytes INTEGER NOT NULL CHECK(raw_bytes BETWEEN 1 AND ${maxFrameBytes}), created_at REAL NOT NULL,
    PRIMARY KEY(session_id,epoch,sequence),
    FOREIGN KEY(session_id,epoch,sequence) REFERENCES captured_record_versions(session_id,epoch,sequence) ON DELETE CASCADE
  ) WITHOUT ROWID`)
  const insert = db.prepare('INSERT INTO captured_tool_frames VALUES (?,?,?,?,?)')
  return (id: string, epoch: string, sequence: number, bytes: number, createdAt: number) => {
    if (insert.run(id, epoch, sequence, bytes, createdAt).changes !== 1)
      throw new Error('Cannot confirm the captured frame index.')
  }
}

export function hasCapturedFrames(db: DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='captured_tool_frames'").get()
}

export function retireCapturedFrame(db: DatabaseSync, id: string, epoch: string, sequence: number) {
  if (hasCapturedFrames(db))
    db.prepare('DELETE FROM captured_tool_frames WHERE session_id=? AND epoch=? AND sequence=?').run(id, epoch, sequence)
}

export function capturedFrameField(db: DatabaseSync, field: 'raw_bytes' | 'created_at') {
  if (!hasCapturedFrames(db)) return 'NULL'
  return `(SELECT f.${field} FROM captured_tool_frames f
    WHERE f.session_id=v.session_id AND f.epoch=v.epoch AND f.sequence=v.sequence)`
}

export function capturedBodyBytes(db: DatabaseSync) {
  return `CASE WHEN typeof(v.item_json)='blob' THEN ${capturedFrameField(db, 'raw_bytes')}
    WHEN octet_length(item_json)<>4 THEN octet_length(item_json) WHEN item_json='null' THEN 0 ELSE 4 END`
}
