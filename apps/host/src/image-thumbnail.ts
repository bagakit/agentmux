import { assertObjectAvatarSize, objectAvatarImageSize } from './object-avatar-files.js'

type Size = { width: number; height: number }
export type RasterDecoder = (bytes: Buffer, mime: 'image/png' | 'image/jpeg', source: Size, target: Size, signal?: AbortSignal) =>
  Buffer | null | Promise<Buffer | null>
const THUMBNAIL_MAX_BYTES = 256 * 1024
const MAX_EDGE = 512

/** Optional artwork is bounded before native decoding and before publication. */
export async function boundedThumbnail(bytes: Buffer, mime: string, decode: RasterDecoder, signal?: AbortSignal, maxPixels = MAX_EDGE * MAX_EDGE) {
  if (mime !== 'image/png' && mime !== 'image/jpeg')
    return bytes.length <= THUMBNAIL_MAX_BYTES ? { bytes, mime } : null
  try {
    const size = objectAvatarImageSize(bytes, mime)
    assertObjectAvatarSize(size)
    if (Math.max(size.width, size.height) <= MAX_EDGE && bytes.length <= THUMBNAIL_MAX_BYTES) return { bytes, mime }
    const scale = Math.min(1, MAX_EDGE / Math.max(size.width, size.height), Math.sqrt(maxPixels / (size.width * size.height)))
    const target = { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }
    signal?.throwIfAborted()
    const output = await decode(bytes, mime, size, target, signal)
    if (!output?.length || output.length > THUMBNAIL_MAX_BYTES) return null
    const result = objectAvatarImageSize(output, 'image/png')
    if (result.width !== target.width || result.height !== target.height) return null
    return { bytes: output, mime: 'image/png' }
  } catch {
    signal?.throwIfAborted()
    // Invalid or undecodable artwork can yield to another candidate, never disable the original read.
    return null
  }
}
