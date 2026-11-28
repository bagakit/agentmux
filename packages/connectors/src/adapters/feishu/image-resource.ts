import { readSessionHistoryImageBytes } from '@agentmux/core'
import { FILE_UPLOAD_MAX_BYTES, fileUploadRevision } from '@agentmux/core/files'
import type { ConnectionApiImageBody, ConnectionApiImageInput, ConnectionApiRequest } from '@agentmux/core/connections'
import { readConnectionApiResponse } from '../../connection-api-response.js'
import type { FeishuApiHttpResponse } from './api.js'

type Message = { message_id?: unknown; chat_id?: unknown; thread_id?: unknown; msg_type?: unknown; deleted?: unknown; body?: { content?: unknown } }
type Unavailable = Extract<ConnectionApiImageBody, { status: 'unavailable' }>
type ReadContext = { assertCurrent(): Promise<void>; signal?: AbortSignal }
type FeishuRead = (request: ConnectionApiRequest, signal: AbortSignal) => Promise<FeishuApiHttpResponse>
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

function referencesImage(message: Message, resourceId: string): boolean {
  if (typeof message.body?.content !== 'string') return false
  let body: Record<string, unknown> | undefined
  try { body = record(JSON.parse(message.body.content)) } catch { return false }
  if (!body) return false
  if (message.msg_type === 'image') return body.image_key === resourceId
  if (message.msg_type !== 'post') return false
  const posts = Array.isArray(body.content) ? [body] : ['zh_cn', 'en_us', 'ja_jp'].map(locale => record(body[locale]))
  return posts.some(post => Array.isArray(post?.content) && post.content.some(paragraph =>
    Array.isArray(paragraph) && paragraph.some(value => {
      const node = record(value)
      return node?.tag === 'img' && node.image_key === resourceId
    })))
}

function unavailable(phase: Unavailable['phase'], reason: Unavailable['reason'], response?: FeishuApiHttpResponse, nativeCode?: unknown): Unavailable {
  return { status: 'unavailable', phase, reason, ...(response?.status === undefined ? {} : { httpStatus: response.status }),
    ...(Number.isSafeInteger(nativeCode) ? { nativeCode: Number(nativeCode) } : {}) }
}

/** One bounded observation includes consuming the streamed body after the SDK returns headers. */
async function observe<T>(read: FeishuRead, path: string, phase: Unavailable['phase'], context: ReadContext,
  consume: (response: FeishuApiHttpResponse) => Promise<T>): Promise<T | Unavailable> {
  await context.assertCurrent()
  const deadline = AbortSignal.timeout(15_000)
  const signal = context.signal ? AbortSignal.any([context.signal, deadline]) : deadline
  let response: FeishuApiHttpResponse | undefined
  const abort = () => { response?.body.destroy() }
  try {
    response = await read({ method: 'GET', path, ...(phase === 'resource' ? { query: { type: 'image' } } : {}) }, signal)
    signal.addEventListener('abort', abort, { once: true })
    signal.throwIfAborted()
    const result = await consume(response)
    signal.throwIfAborted()
    return result
  } catch {
    return unavailable(phase, 'unconfirmed', response)
  } finally {
    signal.removeEventListener('abort', abort)
    response?.body.destroy()
  }
}

async function json(response: FeishuApiHttpResponse) {
  const body = await readConnectionApiResponse({ body: response.body, contentType: response.contentType,
    contentLength: response.contentLength, cancel: () => { response.body.destroy() } })
  return body.format === 'json' ? record(body.value) : undefined
}

/** Verify the live native message under the original binding before making any resource request. */
export async function readFeishuMessageImage(read: FeishuRead, conversationId: string, input: ConnectionApiImageInput,
  context: ReadContext): Promise<ConnectionApiImageBody> {
  const messagePath = '/open-apis/im/v1/messages/' + encodeURIComponent(input.messageId)
  const original = await observe(read, messagePath, 'message', context, async response => {
    const body = await json(response)
    if (response.status === undefined) return unavailable('message', 'unconfirmed')
    if (response.status !== 200 || typeof body?.code === 'number' && body.code !== 0) return unavailable('message', 'native-refusal', response, body?.code)
    const rows = record(body?.data)?.items
    if (body?.code !== 0 || !Array.isArray(rows)) return unavailable('message', 'unconfirmed', response)
    const matching = rows.map(record).filter(row => row?.message_id === input.messageId)
    const message = matching[0] as Message | undefined
    if (matching.length !== 1 || !message || message.chat_id !== conversationId || message.deleted ||
        input.threadId !== undefined && message.thread_id !== input.threadId || !referencesImage(message, input.resourceId))
      return unavailable('message', 'mismatch', response)
    return true as const
  })
  if (original !== true) return original
  const maxBytes = input.maxBytes ?? FILE_UPLOAD_MAX_BYTES
  return await observe(read, messagePath + '/resources/' + encodeURIComponent(input.resourceId), 'resource', context, async response => {
    const type = response.contentType?.split(';', 1)[0]?.trim().toLowerCase()
    if (response.status === undefined) return unavailable('resource', 'unconfirmed')
    if (response.status !== 200 || type === 'application/json' || type?.endsWith('+json')) {
      const body = await json(response)
      return unavailable('resource', response.status !== 200 || typeof body?.code === 'number' && body.code !== 0 ? 'native-refusal' : 'unsupported-format', response, body?.code)
    }
    if (type && type !== 'application/octet-stream' && !type.startsWith('image/')) return unavailable('resource', 'unsupported-format', response)
    if (Number(response.contentLength) > maxBytes) return unavailable('resource', 'too-large', response)
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.byteLength
      if (size > maxBytes) return unavailable('resource', 'too-large', response)
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks, size)
    const image = readSessionHistoryImageBytes(bytes, maxBytes, type?.startsWith('image/') ? type : undefined)
    return image.status === 'read' ? { ...image, revision: fileUploadRevision(bytes) }
      : unavailable('resource', 'unsupported-format', response)
  })
}
