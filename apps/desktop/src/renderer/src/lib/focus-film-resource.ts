import type { AgentSessionHistoryResourceRequest } from '@agentmux/core'
import type { BrowserInputImageReference } from '@agentmux/core/browser-input-context'
import type { AgentConversationRecord } from '@agentmux/core/conversation'
import { deriveObjectId } from '@agentmux/core/object-id'
import { PASTED_IMAGE_MIME_TYPES, splitPastedImageReferences, type PastedImage } from '@agentmux/core/pasted-images'
import { api } from './api'
import { TIMELINE_FRAME_MAX_BYTES, type TimelineFrame } from './timeline-film'

const MAX_FRAMES = 6
const MAX_PIXELS = 16 * 1024 * 1024
const MAX_REFERENCE = 4096
const raster = new Set<string>(Object.values(PASTED_IMAGE_MIME_TYPES))

// Use the native one-pass decoder where available. Our TypeScript and
// older browser test realms still expose only the traditional atob API.
function decode(base64: string) {
  const bytesType = Uint8Array as Uint8ArrayConstructor & { fromBase64?(text: string): Uint8Array<ArrayBuffer> }
  if (bytesType.fromBase64) return bytesType.fromBase64(base64)
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function blob(type: string, base64: string, expectedBytes?: number): Blob | null {
  if (!raster.has(type) || !base64 || base64.length > Math.ceil(TIMELINE_FRAME_MAX_BYTES / 3) * 4) return null
  const bytes = decode(base64)
  if (!bytes.length || bytes.length > TIMELINE_FRAME_MAX_BYTES || (expectedBytes !== undefined && bytes.length !== expectedBytes)) return null
  return new Blob([bytes], { type })
}

function pastedBlob(image: PastedImage | null): Blob | null {
  const data = image?.dataUrl
  if (!data?.startsWith('data:')) return null
  const comma = data.indexOf(',')
  if (comma < 0 || comma > 40 || !data.slice(0, comma).endsWith(';base64')) return null
  return blob(data.slice(5, comma - 7), data.slice(comma + 1))
}

// Loaders close over immutable resource coordinates only. Neither the reading
// window nor a potentially large message body is held by the film cache.
function frame(identity: unknown[], label: string, read: () => Promise<Blob | null>): TimelineFrame {
  return { key: deriveObjectId('focus-film.v1', JSON.stringify(identity)), label, load: async () => {
    try { return await read() } catch { return null }
  } }
}

function nativeFrame(subject: string, hostId: string, agentSessionId: string, request: AgentSessionHistoryResourceRequest) {
  return frame([subject, request], 'Recorded image', async () => {
    const receipt = await api.sessions.historyResource({ hostId, agentSessionId }, request)
    const { result } = receipt
    if (receipt.agentSessionId !== agentSessionId || receipt.source.providerId !== request.source.providerId ||
        receipt.source.nativeSessionId !== request.source.nativeSessionId || receipt.recordId !== request.recordId ||
        receipt.turnId !== request.turnId || receipt.partIndex !== request.partIndex ||
        receipt.reference !== request.expectedReference || result.status !== 'read' ||
        result.width * result.height > MAX_PIXELS || result.byteLength > TIMELINE_FRAME_MAX_BYTES) return null
    return blob(result.mimeType, result.dataBase64, result.byteLength)
  })
}

function browserFrame(subject: string, reference: BrowserInputImageReference) {
  const { hostId, path, mimeType, width, height, sha256 } = reference
  const original = Object.freeze({ hostId, path, mimeType, width, height, ...(sha256 ? { sha256 } : {}) })
  return frame([subject, original], 'Captured selection', async () => pastedBlob(await api.browser.readSelectionImage(original)))
}

function pastedFrame(subject: string, path: string) {
  return frame([subject, path], 'Pasted image', async () => pastedBlob(await api.ui.readPastedImage(path)))
}

/** Called after same-interval attribution. No reader opens until a visible
 * thumbnail asks for its frame. A mounted Runtime cannot use the local bridge. */
export function focusFilmFrames(record: AgentConversationRecord, hostId: string, originalSource: boolean): readonly TimelineFrame[] {
  const { agentSessionId, rawId, original, source, input } = record
  if (originalSource || !hostId || !agentSessionId || !rawId || record.role !== 'message' ||
      (record.executionHostId && record.executionHostId !== hostId) || (input && input.agentSessionId !== agentSessionId) ||
      original.kind === 'deferred' ||
      source.recordId !== rawId || original.item.id !== rawId || input?.declaredTrigger) return []
  const query = record.kind === 'user-message' && record.author?.kind === 'human'
  const reply = record.kind === 'assistant-message' && !input && record.author?.kind === 'agent' && record.author.agentSessionId === agentSessionId
  if (!query && !reply) return []
  const hidden = (part: AgentConversationRecord['contentParts'][number]) => part.contentRole !== undefined ||
    part.contentEligibility === 'private' || part.contentEligibility === 'unconfirmed'
  if (record.contentParts.some(hidden) || input?.contentParts.some(hidden)) return []

  const frames: TimelineFrame[] = []
  const subject = () => JSON.stringify([hostId, record.sourceHostId, agentSessionId, record.id, source, record.event?.revision,
    original.kind === 'captured' ? original.item.updatedAt : original.item.completedAt])
  if (original.kind === 'native' && source.kind === 'native') {
    const { contentParts, turnId } = original.item
    if (record.executionHostId !== hostId || contentParts.some(hidden)) return []
    const { providerId, nativeSessionId } = source
    let displayed: Set<string> | undefined
    for (let partIndex = 0; partIndex < contentParts.length && frames.length < MAX_FRAMES; partIndex++) {
      const part = contentParts[partIndex]!
      if (part.kind !== 'resource' || part.resourceType !== 'image' || !part.reference ||
          part.reference.length > MAX_REFERENCE || /^(?:data|blob|https?|file):/iu.test(part.reference)) continue
      displayed ??= new Set(record.contentParts.flatMap(shown => shown.kind === 'resource' && shown.resourceType === 'image' ? [shown.reference] : []))
      if (!displayed.delete(part.reference)) continue
      frames.push(nativeFrame(subject(), hostId, agentSessionId, { source: { providerId, nativeSessionId }, recordId: rawId,
        ...(turnId === undefined ? {} : { turnId }), partIndex, expectedReference: part.reference, representation: 'image', maxBytes: TIMELINE_FRAME_MAX_BYTES }))
    }
    return frames
  }

  if (!query || original.kind !== 'captured' || source.kind !== 'captured' || hostId !== 'local' ||
      (record.sourceHostId && record.sourceHostId !== hostId)) return []
  const item = original.item
  if (item.agentSessionId !== agentSessionId || item.kind !== 'user_message' || item.declaredTrigger || item.a2aNotificationId ||
      item.contentEligibility === 'private' || item.contentEligibility === 'unconfirmed') return []
  const context = item.inputContext ?? input?.inputContext
  const selection = context?.selection
  const attachment = selection?.attachment
  const content = record.content.slice(0, 16_384)
  if (!attachment && !content.includes('/.agentmux/pasted/')) return frames
  const seen = new Set<string>()
  if (attachment) {
    // Never try a weaker local path read if this exact captured image fails.
    seen.add(attachment.path)
    if ((item.inputContext ? item.inputContextSource : input?.inputContextSource) === 'host-capture' &&
        attachment.sha256 && /^[a-f0-9]{64}$/u.test(attachment.sha256) && attachment.path.length <= MAX_REFERENCE &&
        context?.browser.hostId === hostId && selection.source.hostId === hostId && attachment.hostId === hostId &&
        attachment.width * attachment.height <= MAX_PIXELS) frames.push(browserFrame(subject(), attachment))
  }
  // The app's structured @ token is the only text route. Confinement,
  // realpath and format checks remain with the pasted-image owner in Main.
  let offset = 0
  for (const part of splitPastedImageReferences(content)) {
    const start = offset
    offset += part.text.length
    if (part.kind !== 'image' || !part.text.startsWith('@') || (start && !/\s/u.test(content[start - 1]!)) ||
        (offset === content.length && content.length < record.content.length) ||
        part.path.startsWith('//') || part.path.includes('/../') || part.path.length > MAX_REFERENCE || seen.has(part.path)) continue
    seen.add(part.path)
    // A sliced path must not pin a large original prompt buffer.
    frames.push(pastedFrame(subject(), [...part.path].join('')))
    if (frames.length === MAX_FRAMES) break
  }
  return frames
}
