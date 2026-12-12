import type { DatabaseSync } from 'node:sqlite'
import { crc32, zstdDecompressSync } from 'node:zlib'
import { AgentMuxError } from './errors.js'
import type { AgentTimelineItem } from './types.js'

// The SQLite storage class identifies the representation. Only tool results
// outside the input lane can use a frame. Titles and input order remain inline.
// The frame format is bounded independently of future mutation limits. Larger
// merged records remain ordinary JSON and are accepted on the same write path.
const maxFrameBytes = 128 * 1024
// Bind the exact compressed bytes to their original revision. The streaming
// decoder alone can return a full payload even with a truncated checksum.
function checksum(bytes: Uint8Array, revision: string) {
  return crc32(bytes, crc32(revision))
}

export function parseCapturedBody(row: Record<string, unknown>): AgentTimelineItem {
  const body = row.item_json
  if (typeof body === 'string') return JSON.parse(body)
  try {
    if (body instanceof Uint8Array && typeof row.revision === 'string') {
      const frame = Buffer.from(body.buffer, body.byteOffset, body.byteLength)
      const payload = frame.subarray(4)
      if (frame.readUInt32LE() === checksum(payload, row.revision))
        return JSON.parse(zstdDecompressSync(payload, { maxOutputLength: maxFrameBytes }).toString('utf8'))
    }
  } catch (cause) {
    throw new AgentMuxError('Cannot decode the selected captured version.', 'AGENT_CONVERSATION_VERSION_UNAVAILABLE', String(cause))
  }
  throw new AgentMuxError('The selected captured version does not match its frame.', 'AGENT_CONVERSATION_VERSION_UNAVAILABLE')
}

// Keep size and order queries off overflow pages, even before a conversation
// projection exists. The original version owns this small covering index.
function hasCapturedFrames(db: DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='captured_tool_frames'").get()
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
