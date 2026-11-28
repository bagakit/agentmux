import { imageBytes } from './session-history-resource.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { FILE_UPLOAD_MAX_BYTES, fileUploadRevision, parseFileUploadIdentity, parseFileUploadResult, type FileUploadIdentity, type FileUploadResult } from './public-rpc-files.js'
import { validateAgentPromptInputKey, type AgentPromptInputKey } from './agent-prompt-condition.js'
import { parseAgentMuxMessageFrame, renderHumanMessage } from './agent-message-render.js'
import { AGENTMUX_RPC_MAX_MESSAGE_BYTES } from './public-rpc-frame.js'
import type { AgentProviderPromptImage } from './agent-provider.js'

/** A selected original upload and its exact span in the public user body, never a path grant. */
export type AgentInputImageReference = {
  start: number
  end: number
  bodyRevision: string
  upload: FileUploadIdentity
}
/** Frozen with the original Input. Availability is a resource observation, not an input gate. */
export type AgentInputImage = AgentInputImageReference & {
  observation: 'confirmed' | 'unavailable'
}
export type AgentInputResourceRead = { purpose?: 'author-avatar'; key: AgentPromptInputKey; index: number; revision: string; maxBytes: number }
export type AgentInputResourceResult = {
  purpose?: 'author-avatar'
  key: AgentPromptInputKey
  index: number
  revision: string
} & ({ status: 'available'; mimeType: Extract<import('./types.js').AgentSessionHistoryResourceReadResult['result'], { status: 'read' }>['mimeType']; name: string; dataBase64: string; byteLength: number; width: number; height: number }
  | { status: 'unavailable'; code: string; message: string })

/** Host-owned immutable upload bytes; this interface has no caller-selected filesystem address. */
export type AgentInputResourceOwner = {
  inspect(identity: FileUploadIdentity): Promise<FileUploadResult>
  read(identity: FileUploadIdentity, maxBytes: number): Promise<{ dataBase64: string; byteLength: number; mimeType: string; revision: string } | null>
}

/** Replace only the span of each selected attachment in the original authored body. */
function renderPromptImageReferences(prompt: string, body: string, images: readonly AgentInputImageReference[], references: readonly string[]): string | undefined {
  const frame = parseAgentMuxMessageFrame(prompt)
  const h2a = frame?.kind === 'content' && frame.declaredHumanMessageId ? frame : undefined
  const content = h2a?.body ?? prompt
  if (!content.endsWith(body)) return undefined
  const parts = [content.slice(0, content.length - body.length)]
  let offset = 0
  for (const [index, image] of images.entries()) {
    const suffix = /\s*$/u.exec(body.slice(image.start, image.end))?.[0] ?? ''
    parts.push(body.slice(offset, image.start), references[index]!, suffix)
    offset = image.end
  }
  parts.push(body.slice(offset))
  return h2a ? renderHumanMessage(h2a.declaredHumanMessageId!, parts.join('')) : parts.join('')
}

/** Resolve original uploaded files without interpreting a path from the prompt. */
async function readInputImageFileReferences(owner: AgentInputResourceOwner | undefined, images: readonly AgentInputImageReference[]): Promise<string[] | undefined> {
  if (!owner) return undefined
  const references: string[] = []
  for (const [index, image] of images.entries()) {
    const receipt = await owner.inspect(image.upload).then(result => parseFileUploadResult(result, image.upload)).catch(() => undefined)
    if (receipt?.status !== 'uploaded') return undefined
    references.push(`[Image ${index + 1}: ${JSON.stringify(receipt.path)}]`)
  }
  return references
}
type NativeInputImagePacket = { prompt: string; images?: AgentProviderPromptImage[]; imageDelivery?: 'file-references' }

/** Prepare a single native representation before its durable input claim is written. */
export async function prepareNativeInputImages(owner: AgentInputResourceOwner | undefined, input: {
  prompt: string; body: string | undefined; selected: readonly AgentInputImageReference[]; hostId: string; key: AgentPromptInputKey
  supportsImages: boolean; frozen: { imageDelivery: 'file-references' | undefined } | undefined; signal: AbortSignal | undefined
}): Promise<NativeInputImagePacket> {
  const { prompt, body, selected, key, hostId, supportsImages, frozen, signal } = input
  if (frozen?.imageDelivery) return { prompt, imageDelivery: frozen.imageDelivery }
  const unavailable = new AgentMuxError('The original selected images could not be read on this Run. The original input remains available.',
    'AGENT_PROMPT_IMAGE_UNAVAILABLE', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
  if (body === undefined) throw unavailable
  const bodyRevision = fileUploadRevision(new TextEncoder().encode(body))
  if (selected.some(image => image.upload.hostId !== hostId || !inputImageMatches(image, key, body, bodyRevision))) throw unavailable

  const imageWire = frozen ? prompt : renderPromptImageReferences(prompt, body, selected, selected.map((_, index) => `[Image ${index + 1}]`))
  if (imageWire === undefined) throw unavailable
  // The private actor encodes the input in one bounded JSON frame, including its envelope and per-image metadata.
  const imageBytes = selected.reduce((bytes, image) => bytes + 4 * Math.ceil(image.upload.byteLength / 3) + 256, 0)
  const fits = Buffer.byteLength(JSON.stringify(imageWire)) + imageBytes + 4096 <= AGENTMUX_RPC_MAX_MESSAGE_BYTES
  if (supportsImages && fits) {
    const images: AgentProviderPromptImage[] = []
    for (const image of selected) {
      signal?.throwIfAborted()
      const resource = await readOriginalInputImage(owner, image.upload, FILE_UPLOAD_MAX_BYTES)
      if (resource.status !== 'available') break
      images.push({ dataBase64: resource.dataBase64, mimeType: resource.mimeType })
    }
    if (images.length === selected.length) return { prompt: imageWire, images }
  }

  if (frozen) throw unavailable
  signal?.throwIfAborted()
  const references = await readInputImageFileReferences(owner, selected)
  const referenceWire = references && renderPromptImageReferences(prompt, body, selected, references)
  if (!referenceWire) throw unavailable
  return { prompt: referenceWire, imageDelivery: 'file-references' }
}

const invalid = (message = 'The original input image reference is invalid.'): never => {
  throw new AgentMuxError(message, 'INVALID_AGENT_INPUT_RESOURCE')
}
export function parseAgentInputImageReference(value: unknown): AgentInputImageReference {
  const p = rpcRecord(value, ['start', 'end', 'bodyRevision', 'upload'], 'INVALID_AGENT_INPUT_RESOURCE')
  if (!Number.isSafeInteger(p.start) || Number(p.start) < 0 || !Number.isSafeInteger(p.end) || Number(p.end) <= Number(p.start) ||
    typeof p.bodyRevision !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(p.bodyRevision)) invalid()
  const upload = parseFileUploadIdentity(p.upload, 'INVALID_AGENT_INPUT_RESOURCE')
  if (!upload.mimeType.startsWith('image/')) invalid()
  return { start: p.start as number, end: p.end as number, bodyRevision: p.bodyRevision as string, upload }
}
export function parseAgentInputImages(value: unknown): AgentInputImage[] {
  if (!Array.isArray(value)) invalid()
  return (value as unknown[]).map(item => {
    const p = rpcRecord(item, ['start', 'end', 'bodyRevision', 'upload', 'observation'], 'INVALID_AGENT_INPUT_RESOURCE')
    if (p.observation !== 'confirmed' && p.observation !== 'unavailable') invalid()
    const { observation, ...reference } = p
    return { ...parseAgentInputImageReference(reference), observation: observation as AgentInputImage['observation'] }
  })
}
export function parseAgentInputResourceRead(value: unknown): AgentInputResourceRead {
  const p = rpcRecord(value, ['key', 'index', 'revision', 'maxBytes', 'purpose'], 'INVALID_AGENT_INPUT_RESOURCE')
  const key = validateAgentPromptInputKey(p.key)
  if (p.purpose !== undefined && p.purpose !== 'author-avatar') invalid()
  if (key.kind !== 'prompt' || !Number.isSafeInteger(p.index) || Number(p.index) < 0 ||
    typeof p.revision !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(p.revision) ||
    !Number.isSafeInteger(p.maxBytes) || Number(p.maxBytes) < 1 || Number(p.maxBytes) > FILE_UPLOAD_MAX_BYTES) invalid()
  return { ...(p.purpose === 'author-avatar' ? { purpose: 'author-avatar' as const } : {}), key, index: p.index as number, revision: p.revision as string, maxBytes: p.maxBytes as number }
}
/** Original membership is checked before the Host is asked to inspect any bytes. */
export function inputImageMatches(image: AgentInputImageReference, key: AgentPromptInputKey, body: string, bodyRevision = fileUploadRevision(new TextEncoder().encode(body))): boolean {
  return key.kind === 'prompt' && image.upload.agentSessionId === key.agentSessionId && image.upload.expectedRun.runId === key.expectedRun.runId &&
    image.end <= body.length && image.bodyRevision === bodyRevision
}
export async function resolveAgentInputImages(value: readonly AgentInputImageReference[], key: AgentPromptInputKey, body: string,
  owner: AgentInputResourceOwner | undefined): Promise<AgentInputImage[]> {
  const images = value.map(parseAgentInputImageReference)
  let through = 0
  for (const image of images) {
    if (image.start < through) invalid('Selected image spans must not overlap.')
    through = image.end
  }
  if (!images.length) return []
  const bodyRevision = fileUploadRevision(new TextEncoder().encode(body))
  return await Promise.all(images.map(async image => {
    let observation: AgentInputImage['observation'] = 'unavailable'
    try {
      const receipt = inputImageMatches(image, key, body, bodyRevision) ? await owner?.inspect(image.upload) : undefined
      if (receipt && parseFileUploadResult(receipt, image.upload).status === 'uploaded') observation = 'confirmed'
    } catch { /* Optional image observation cannot prevent the original ordinary input. */ }
    return { ...image, observation }
  }))
}

/** Verify bytes from the same immutable Host upload before reading or delivering an image. */
export async function readOriginalInputImage(owner: AgentInputResourceOwner | undefined, upload: FileUploadIdentity, maxBytes: number): Promise<
  { status: 'available'; dataBase64: string; byteLength: number; mimeType: Extract<AgentInputResourceResult, { status: 'available' }>['mimeType']; width: number; height: number } |
  { status: 'unavailable'; code: string }
> {
  const unavailable = (code: string) => ({ status: 'unavailable' as const, code })
  if (!owner || upload.byteLength > maxBytes) return unavailable('INPUT_IMAGE_RESOURCE_UNAVAILABLE')
  try {
    const data = await owner.read(upload, maxBytes)
    if (!data || data.revision !== upload.revision || data.byteLength !== upload.byteLength || data.mimeType !== upload.mimeType ||
        data.dataBase64.length > 4 * Math.ceil(maxBytes / 3)) return unavailable('INPUT_IMAGE_RESOURCE_UNCONFIRMED')
    const bytes = Uint8Array.from(atob(data.dataBase64), char => char.charCodeAt(0))
    if (bytes.length !== upload.byteLength || fileUploadRevision(bytes) !== upload.revision) return unavailable('INPUT_IMAGE_RESOURCE_UNCONFIRMED')
    const image = imageBytes(bytes, maxBytes, upload.mimeType)
    if (image.status !== 'read') return unavailable('INPUT_IMAGE_FORMAT_UNAVAILABLE')
    return { status: 'available', dataBase64: data.dataBase64, byteLength: bytes.length, mimeType: image.mimeType, width: image.width, height: image.height }
  } catch { return unavailable('INPUT_IMAGE_RESOURCE_UNAVAILABLE') }
}

export function parseAgentInputResourceResult(value: unknown, input: AgentInputResourceRead): AgentInputResourceResult {
  const p = rpcRecord(value, ['key', 'index', 'revision', 'status', 'mimeType', 'name', 'dataBase64', 'byteLength', 'width', 'height', 'code', 'message', 'purpose'], 'CONTROL_PROTOCOL_ERROR')
  if (JSON.stringify(validateAgentPromptInputKey(p.key)) !== JSON.stringify(input.key) || p.index !== input.index || p.revision !== input.revision || p.purpose !== input.purpose) invalid('The image response belongs to another original input resource.')
  if (p.status === 'unavailable' && typeof p.code === 'string' && typeof p.message === 'string' && p.dataBase64 === undefined && p.byteLength === undefined) return p as AgentInputResourceResult
  if (p.status !== 'available' || typeof p.mimeType !== 'string' || !p.mimeType.startsWith('image/') || typeof p.name !== 'string' || /[\\/]/u.test(p.name) || typeof p.dataBase64 !== 'string' || !Number.isSafeInteger(p.byteLength) || Number(p.byteLength) < 1 || Number(p.byteLength) > input.maxBytes) invalid('The image response is not a bounded original image.')
  // Decode in the public codec as well; a successful transport is not a byte identity receipt.
  if ((p.dataBase64 as string).length > 4 * Math.ceil(input.maxBytes / 3)) invalid('The image response exceeds the requested byte budget.')
  const bytes = Uint8Array.from(atob(p.dataBase64 as string), char => char.charCodeAt(0))
  const checked = imageBytes(bytes, input.maxBytes, p.mimeType as string)
  if (bytes.length !== p.byteLength || fileUploadRevision(bytes) !== input.revision || checked.status !== 'read' || checked.width !== p.width || checked.height !== p.height) invalid('The image response bytes differ from the original selected image.')
  return p as AgentInputResourceResult
}
