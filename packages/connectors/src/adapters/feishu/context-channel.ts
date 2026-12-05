import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { AgentMuxError, parseContextSignal, type ContextSignal, type ContextSource, type UserContextChannel } from '@agentmux/core'
import { FEISHU_MESSAGE_BODY_BYTES, feishuIdentity, feishuTextBody } from './message.js'

const origin = 'https://open.feishu.cn/open-apis'
const messages = '/im/v1/messages'
const pageSize = 50
const invalid = (): never => { throw new AgentMuxError('The Feishu message page is unconfirmed. Retry the original cursor.', 'FEISHU_CONTEXT_PAGE_INVALID') }
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid()

/** Resolve once per operation. Rotation applies to the next operation, never between identity and I/O. */
async function userToken(): Promise<string> {
  const path = process.env.AGENTMUX_FEISHU_USER_TOKEN_FILE
  if (path && isAbsolute(path)) {
    try {
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = await file.stat()
        if (stat.isFile() && (stat.mode & 0o077) === 0 && (!process.getuid || stat.uid === process.getuid()) && stat.size <= 16384) {
          const { buffer, bytesRead } = await file.read(Buffer.alloc(stat.size + 1))
          const token = bytesRead === stat.size ? buffer.toString('utf8', 0, bytesRead).trim() : ''
          if (token && !/\s/u.test(token)) return token
        }
      } finally { await file.close() }
    } catch { /* Do not expose the Host path or credentials in public errors. */ }
  }
  throw new AgentMuxError('Set AGENTMUX_FEISHU_USER_TOKEN_FILE to an absolute, owner-only file containing a Feishu user access token.', 'FEISHU_CONTEXT_CREDENTIAL_UNAVAILABLE')
}

async function request(path: string, token: string, signal?: AbortSignal, body?: string): Promise<Record<string, unknown>> {
  const timeout = AbortSignal.timeout(20_000)
  try {
    const response = await fetch(origin + path, {
      redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      ...(body === undefined ? { method: 'GET' } : { method: 'POST', body })
    })
    if (!response.ok || !response.body) { await response.body?.cancel(); return invalid() }
    // Bound a single decoded page before buffering it. Allow for escaped bodies plus native metadata.
    const limit = path.startsWith(messages) && !body ? pageSize * FEISHU_MESSAGE_BODY_BYTES * 8 : 512 * 1024
    const chunks: Uint8Array[] = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.byteLength
      if (bytes > limit) return invalid()
      chunks.push(chunk)
    }
    const reply = record(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))))
    if (reply.code !== 0) return invalid()
    return record(reply.data)
  } catch {
    if (body !== undefined) throw new AgentMuxError('Feishu send unconfirmed. Inspect the original operation before any further action.', 'FEISHU_CONTEXT_SEND_UNCONFIRMED')
    throw new AgentMuxError('Feishu read unconfirmed. Check the user token and permissions, then retry the original page.', 'FEISHU_CONTEXT_READ_UNCONFIRMED')
  }
}

async function authenticate(source: ContextSource, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (source.adapterId !== 'feishu' || !/^ou_[\w-]+$/u.test(source.accountId) || !/^oc_[\w-]+$/u.test(source.channelId))
    throw new AgentMuxError('Select a Feishu user open ID and a chat ID.', 'FEISHU_CONTEXT_SOURCE_INVALID')
  const token = await userToken()
  const identity = await request('/authen/v1/user_info', token, signal)
  if (identity.open_id !== source.accountId)
    throw new AgentMuxError('The authorized Feishu user differs from the subscription. Restore the original account.', 'FEISHU_CONTEXT_ACCOUNT_MISMATCH')
  return token
}

type Window = { start: number; end: number; page?: string }
function windowFor(source: ContextSource, cursor: string | null): Window {
  const now = Math.floor(Date.now() / 1000)
  if (cursor === null) return { start: now - 86400, end: now }
  let saved: Record<string, unknown>
  try { saved = record(JSON.parse(cursor)) } catch { return invalid() }
  const { accountId, channelId, start, end, page } = saved
  if (accountId !== source.accountId || channelId !== source.channelId || typeof start !== 'number' || !Number.isSafeInteger(start) ||
      typeof end !== 'number' || !Number.isSafeInteger(end) || start < 0 || start >= end) return invalid()
  if (page !== undefined) return { start, end, page: feishuIdentity(page) }
  // Revisit the boundary second. The Host deduplicates by the exact source and message ID.
  if (now < end) return invalid()
  return { start: end - 1, end: now }
}

function project(item: unknown, chat: string): ContextSignal {
  const row = record(item)
  if (row.chat_id !== chat || typeof row.create_time !== 'string' || !/^\d+$/u.test(row.create_time) ||
      typeof row.msg_type !== 'string' || row.deleted !== undefined && typeof row.deleted !== 'boolean') return invalid()
  const sender = record(row.sender)
  const event: ContextSignal = {
    id: feishuIdentity(row.message_id), at: Number(row.create_time), senderId: feishuIdentity(sender.id), kind: 'other', text: ''
  }
  if (row.parent_id) event.parentId = feishuIdentity(row.parent_id)
  if (row.thread_id) event.threadId = feishuIdentity(row.thread_id)
  if (row.deleted) return parseContextSignal(event)
  if (row.mentions !== undefined) {
    if (!Array.isArray(row.mentions)) return invalid()
    if (row.mentions.length) event.mentions = row.mentions.map(value => feishuIdentity(record(value).id))
  }
  const content = record(row.body).content
  if (typeof content !== 'string') return invalid()
  switch (row.msg_type) {
    case 'text': case 'post': case 'image': case 'file': case 'audio': case 'video': event.kind = row.msg_type; break
    case 'media': event.kind = 'video'; break
    case 'interactive': event.kind = 'card'; break
  }
  // Structured posts and cards retain native JSON, including links, without reading any linked resources.
  event.text = event.kind === 'text' ? feishuTextBody(content) : content
  if (event.kind !== 'text' && event.kind !== 'other') {
    const resources = new Set<string>()
    try {
      JSON.parse(content, (key, value: unknown) => {
        if (['image_key', 'img_key', 'file_key', 'audio_key', 'media_key'].includes(key) && typeof value === 'string' && value)
          resources.add(feishuIdentity(value))
        return value
      })
    } catch { return invalid() }
    if (resources.size) event.resources = [...resources]
  }
  return parseContextSignal(event)
}

/** Host-only user channel. Never consult a Bot binding, application token or the CLI's active profile. */
export function createFeishuContextChannel(): UserContextChannel {
  return {
    adapterId: 'feishu',
    async collect(input, cursor, signal) {
      const source = { ...input }
      const { start, end, page } = windowFor(source, cursor)
      const token = await authenticate(source, signal)
      const query = new URLSearchParams({
        container_id_type: 'chat', container_id: source.channelId, sort_type: 'ByCreateTimeAsc',
        page_size: String(pageSize), start_time: String(start), end_time: String(end), card_msg_content_type: 'user_card_content'
      })
      if (page) query.set('page_token', page)
      signal?.throwIfAborted()
      const data = await request(messages + '?' + query, token, signal)
      if (!Array.isArray(data.items) || data.items.length > pageSize || typeof data.has_more !== 'boolean') return invalid()
      const next = data.has_more ? feishuIdentity(data.page_token) : undefined
      if (next && next === page) return invalid()
      const events = data.items.map(item => project(item, source.channelId))
      return { events, cursor: JSON.stringify({ accountId: source.accountId, channelId: source.channelId, start, end, page: next }), more: data.has_more }
    },
    async send(input, { operationId, text }, assertCurrent, signal) {
      const source = { ...input }
      const uuid = createHash('sha256').update(JSON.stringify([source.accountId, source.channelId, operationId])).digest('base64url')
      const body = JSON.stringify({ receive_id: source.channelId, msg_type: 'text', content: JSON.stringify({ text }), uuid })
      if (!operationId.trim() || !text.trim() || Buffer.byteLength(body) > FEISHU_MESSAGE_BODY_BYTES)
        throw new AgentMuxError('Check the approved operation and encoded Feishu message size.', 'FEISHU_CONTEXT_SEND_INVALID')
      const token = await authenticate(source, signal)
      await assertCurrent()
      signal?.throwIfAborted()
      const data = await request(messages + '?receive_id_type=chat_id', token, signal, body)
      const sender = data.sender as Record<string, unknown> | undefined
      if (data.chat_id !== source.channelId || sender?.sender_type !== 'user' || sender.id !== source.accountId ||
          sender.id_type !== 'open_id' || typeof data.message_id !== 'string' || !/^om_[\w-]+$/u.test(data.message_id))
        throw new AgentMuxError('Feishu receipt does not confirm the user, chat and message. Inspect the original operation.', 'FEISHU_CONTEXT_SEND_UNCONFIRMED')
      return { messageId: data.message_id }
    }
  }
}
