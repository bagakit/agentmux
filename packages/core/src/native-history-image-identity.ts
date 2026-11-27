import { createHash } from 'node:crypto'
import type { ConversationNativeInputImage } from './conversation-stream.js'
import { nativeStringChunks } from './native-history-source.js'
import type { NativeTextValue } from './native-history-value.js'
import { FILE_UPLOAD_MAX_BYTES } from './public-rpc-files.js'

/** Hash the recorded bytes of one inline raster. An arbitrary recorded path or URL is never opened. */
export async function nativeInlineImageIdentity(value: NativeTextValue, signal: AbortSignal): Promise<ConversationNativeInputImage | undefined> {
  if (value.length > 64 + 4 * Math.ceil(FILE_UPLOAD_MAX_BYTES / 3)) return
  const segment = typeof value === 'string' ? undefined : value.segments[0]
  if (typeof value !== 'string' && (value.segments.length !== 1 || !segment || 'literal' in segment ||
    segment.escapeDepth !== 0 || segment.base64 || segment.start !== 0 || segment.end !== segment.metadata.length)) return
  const head = typeof value === 'string' ? value : segment && !('literal' in segment) ? segment.metadata.head : ''
  const prefix = /^data:(image\/(?:png|jpeg|gif|webp));base64,/u.exec(head)
  if (!prefix) return
  const count = value.length - prefix[0].length
  if (count < 4 || count % 4 !== 0) return
  const hash = createHash('sha256')
  let skip = prefix[0].length, tail = '', byteLength = 0
  const consume = (text: string): boolean => {
    const start = Math.min(skip, text.length)
    skip -= start
    const body = tail + text.slice(start)
    const through = Math.max(0, Math.floor((body.length - 1) / 4) * 4)
    const block = body.slice(0, through)
    if (/[^A-Za-z0-9+/]/u.test(block)) return false
    const bytes = Buffer.from(block, 'base64')
    hash.update(bytes)
    byteLength += bytes.length
    tail = body.slice(through)
    return true
  }
  if (typeof value === 'string') {
    if (!consume(value)) return
  } else if (segment && !('literal' in segment)) {
    const range = { ...segment.source, start: segment.source.start + 1, end: segment.source.end - 1 }
    for await (const chunk of nativeStringChunks(range, signal)) if (!consume(chunk.text)) return
  }
  const last = Buffer.from(tail, 'base64')
  if (tail.length !== 4 || last.toString('base64') !== tail || byteLength + last.length > FILE_UPLOAD_MAX_BYTES) return
  hash.update(last)
  return { mimeType: prefix[1]!, byteLength: byteLength + last.length, revision: 'sha256:' + hash.digest('hex') }
}
