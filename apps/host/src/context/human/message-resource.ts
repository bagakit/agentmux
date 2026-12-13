import { AgentMuxError, CONTEXT_RESOURCE_LIMIT, observeRead, type UserContextCaller, type UserContextChannel, type UserContextParamsMap } from '@agentmux/core'
import { boundedThumbnail } from '../../image-thumbnail.js'
import { resizeRaster } from '../../raster-resize.js'
import { denied, type ContextStore } from '../store.js'

// Never let a provider make the renderer open active content via a name or Content-Type.
function mediaType(data: Buffer) {
  const tag = (offset: number, text: string) => data.toString('latin1', offset, offset + text.length) === text
  if (tag(0, '\x89PNG\r\n\x1a\n')) return 'image/png'
  if (tag(0, '\xff\xd8\xff')) return 'image/jpeg'
  if (tag(0, 'GIF87a') || tag(0, 'GIF89a')) return 'image/gif'
  if (tag(0, 'RIFF') && tag(8, 'WEBP')) return 'image/webp'
  if (tag(0, 'RIFF') && tag(8, 'WAVE')) return 'audio/wav'
  if (tag(0, 'ID3')) return 'audio/mpeg'
  if (tag(0, 'OggS')) return 'audio/ogg'
  if (tag(4, 'ftyp')) return 'video/mp4'
  return 'application/octet-stream'
}

// Automatic decoding requires a bounded static frame. Other formats keep
// the explicit original-image path, including animated GIFs and WebP.
function supportsThumbnail(mime: string) {
  return mime === 'image/png' || mime === 'image/jpeg'
}

/** Revalidate the version and collection policy on both sides of the provider read. */
export async function messageResource(store: ContextStore, channel: UserContextChannel,
  input: UserContextParamsMap['context.resource'], caller: UserContextCaller) {
  const { source, resourceId } = input
  const signal = caller.signal ? AbortSignal.any([store.signal, caller.signal]) : store.signal
  const { generation } = store.sources.access(source)
  async function current() {
    await caller.assertCurrent()
    signal.throwIfAborted()
    if (store.sources.access(source, generation).retention !== 'full') denied()
    const { event } = store.item(input)
    if (event.deleted || event.retained || !event.resources?.includes(resourceId)) denied()
    return event
  }
  const event = await current()
  if (!channel.resource) throw new AgentMuxError('Open this attachment in the original conversation.', 'CONTROL_UNAVAILABLE')
  if (input.purpose === 'preview') {
    if (!channel.messageParts?.(event)?.some(part => part.kind === 'image' && part.resourceId === resourceId)) denied()
    const cached = store.images?.read(input, generation)
    if (cached && supportsThumbnail(mediaType(cached)))
      return { ...input, mimeType: mediaType(cached), base64: cached.toString('base64') }
  }
  const bytes = await observeRead(channel.resource(source, event, resourceId, async () => { await current() }, signal), signal)
  await current()
  if (!bytes.length || bytes.length > CONTEXT_RESOURCE_LIMIT)
    throw new AgentMuxError('Open empty or large attachments in the original conversation (8 MiB limit).', 'CONTROL_UNAVAILABLE')
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const mimeType = mediaType(data)
  if (input.purpose !== 'preview') return { ...input, mimeType, base64: data.toString('base64') }

  // Leave room for PNG scanlines even on noisy screenshots. Small native
  // images pass through the same byte and dimension checks without re-encoding.
  const thumbnail = supportsThumbnail(mimeType) && await boundedThumbnail(data, mimeType, resizeRaster, signal, 60_000)
  await current()
  if (!thumbnail) throw new AgentMuxError('Preview unavailable. Open the original image.', 'CONTROL_UNAVAILABLE')
  store.images?.save(input, generation, thumbnail.bytes)
  return { ...input, mimeType: thumbnail.mime, base64: thumbnail.bytes.toString('base64') }
}
