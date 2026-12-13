import { AgentMuxError, CONTEXT_RESOURCE_LIMIT, type UserContextCaller, type UserContextChannel, type UserContextParamsMap } from '@agentmux/core'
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

/** Revalidate the version and collection policy on both sides of the provider read. */
export async function messageResource(store: ContextStore, channel: UserContextChannel,
  input: UserContextParamsMap['context.resource'], caller: UserContextCaller) {
  const { source, resourceId } = input
  const { generation } = store.sources.access(source)
  async function current() {
    await caller.assertCurrent()
    if (store.sources.access(source, generation).retention !== 'full') denied()
    const { event } = store.item(input)
    if (event.deleted || event.retained || !event.resources?.includes(resourceId)) denied()
    return event
  }
  const event = await current()
  if (!channel.resource) throw new AgentMuxError('Open this attachment in the original conversation.', 'CONTROL_UNAVAILABLE')
  const bytes = await channel.resource(source, event, resourceId, async () => { await current() }, caller.signal)
  await current()
  if (!bytes.length || bytes.length > CONTEXT_RESOURCE_LIMIT)
    throw new AgentMuxError('Open empty or large attachments in the original conversation (8 MiB limit).', 'CONTROL_UNAVAILABLE')
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { ...input, mimeType: mediaType(data), base64: data.toString('base64') }
}
