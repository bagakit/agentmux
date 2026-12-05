import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { AgentMuxError, parseContextSignal, type ContextSignal, type ContextSource, type UserContextChannel } from '@agentmux/core'
import { FEISHU_MESSAGE_BODY_BYTES, feishuIdentity, feishuTextBody } from '../adapters/feishu/protocol.js'

const origin = 'https://open.feishu.cn/open-apis'
const messages = '/im/v1/messages'
const pageSize = 50
const invalid = (): never => { throw new AgentMuxError('The Feishu message page is unconfirmed. Retry the original cursor.', 'FEISHU_CONTEXT_PAGE_INVALID') }
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid()

/** Resolve once per operation. Rotation applies to the next operation, never between identity and I/O. */
async function userToken(directory?: string): Promise<string> {
  const path = process.env.AGENTMUX_FEISHU_USER_TOKEN_FILE ?? (directory && join(directory, 'feishu-user-token'))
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
  throw new AgentMuxError('Check the Host’s private feishu-user-token file or AGENTMUX_FEISHU_USER_TOKEN_FILE path.', 'FEISHU_CONTEXT_CREDENTIAL_UNAVAILABLE')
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
    throw new AgentMuxError('Feishu read unconfirmed. Check the user token and permissions on this Host, then retry.', 'FEISHU_CONTEXT_READ_UNCONFIRMED')
  }
}

const isOpenId = (id: unknown): id is string => typeof id === 'string' && /^ou_[\w-]+$/u.test(id)

async function userIdentity(directory?: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const token = await userToken(directory)
  const identity = await request('/authen/v1/user_info', token, signal)
  if (!isOpenId(identity.open_id))
    throw new AgentMuxError('Feishu did not confirm the user open ID. Check the original user credential.', 'FEISHU_CONTEXT_ACCOUNT_UNCONFIRMED')
  return { token, accountId: identity.open_id }
}

async function authenticate(source: ContextSource, directory?: string, signal?: AbortSignal) {
  if (source.adapterId !== 'feishu' || !isOpenId(source.accountId) || !/^oc_[\w-]+$/u.test(source.channelId))
    throw new AgentMuxError('Select a Feishu user open ID and a chat ID.', 'FEISHU_CONTEXT_SOURCE_INVALID')
  const { token, accountId } = await userIdentity(directory, signal)
  if (accountId !== source.accountId)
    throw new AgentMuxError('The authorized Feishu user differs from the subscription. Restore the original account.', 'FEISHU_CONTEXT_ACCOUNT_MISMATCH')
  return token
}

// A null page is the first, still uncommitted page. An absent page marks a completed window.
type Window = { start: number; end: number; page?: string | null; probe?: string; count?: number }
function encode(source: ContextSource, window: Window) {
  return JSON.stringify({ accountId: source.accountId, channelId: source.channelId, ...window })
}
function windowFor(source: ContextSource, cursor: string | null): Window {
  const now = Math.floor(Date.now() / 1000)
  if (cursor === null) return { start: now - 86400, end: now, page: null }
  let saved: Record<string, unknown>
  try { saved = record(JSON.parse(cursor)) } catch { return invalid() }
  const { accountId, channelId, start, end, page } = saved
  if (accountId !== source.accountId || channelId !== source.channelId || typeof start !== 'number' || !Number.isSafeInteger(start) ||
      typeof end !== 'number' || !Number.isSafeInteger(end) || start < 0 || start >= end) return invalid()
  if (page === null) return { start, end, page }
  if (page !== undefined) {
    const { probe, count } = saved
    if (count !== undefined && (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1)) return invalid()
    return { start, end, page: feishuIdentity(page), probe: feishuIdentity(probe ?? page), count: count ?? 1 }
  }
  // Revisit the boundary second. The Host deduplicates by the exact source and message ID.
  if (now < end) return invalid()
  return { start: end - 1, end: now }
}

function advance(window: Window, next: string | undefined): Window {
  const { start, end, page, probe } = window
  if (!next) return { start, end }
  // Compare against one checkpoint per doubling interval. Even long token cycles
  // are detected without growing a token list across pages or process restarts.
  if (next === page || next === probe) return invalid()
  const count = (window.count ?? 0) + 1
  return { start, end, page: next, count, probe: !probe || (count & (count - 1)) === 0 ? next : probe }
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

function matchesText(body: unknown, expected: string) {
  try {
    const { content } = record(body)
    return typeof content === 'string' && feishuTextBody(content) === expected
  } catch { return false }
}

/** Host-only user channel. Never consult a Bot binding, application token or the CLI's active profile. */
export function createFeishuContextChannel(directory?: string): UserContextChannel {
  return {
    adapterId: 'feishu',
    async account(signal) {
      return (await userIdentity(directory, signal)).accountId
    },
    openWindow(source, cursor) {
      const { start, end } = windowFor(source, cursor)
      return encode(source, { start, end, page: null })
    },
    async collect(input, cursor, assertCurrent, signal) {
      const source = { ...input }
      const window = windowFor(source, cursor)
      const { start, end, page } = window
      const token = await authenticate(source, directory, signal)
      const query = new URLSearchParams({
        container_id_type: 'chat', container_id: source.channelId, sort_type: 'ByCreateTimeAsc',
        page_size: String(pageSize), start_time: String(start), end_time: String(end), card_msg_content_type: 'user_card_content'
      })
      if (page) query.set('page_token', page)
      await assertCurrent()
      signal?.throwIfAborted()
      const data = await request(messages + '?' + query, token, signal)
      if (!Array.isArray(data.items) || data.items.length > pageSize || typeof data.has_more !== 'boolean') return invalid()
      const next = data.has_more ? feishuIdentity(data.page_token) : undefined
      const continuation = advance(window, next)
      const events = data.items.map(item => project(item, source.channelId))
      return { events, cursor: encode(source, continuation), more: data.has_more }
    },
    async send(input, { operationId, text }, assertCurrent, signal) {
      const source = { ...input }
      const uuid = createHash('sha256').update(JSON.stringify([source.accountId, source.channelId, operationId])).digest('base64url')
      const body = JSON.stringify({ receive_id: source.channelId, msg_type: 'text', content: JSON.stringify({ text }), uuid })
      if (!operationId.trim() || !text.trim() || Buffer.byteLength(body) > FEISHU_MESSAGE_BODY_BYTES)
        throw new AgentMuxError('Check the approved operation and encoded Feishu message size.', 'FEISHU_CONTEXT_SEND_INVALID')
      const token = await authenticate(source, directory, signal)
      await assertCurrent()
      signal?.throwIfAborted()
      const data = await request(messages + '?receive_id_type=chat_id', token, signal, body)
      const sender = data.sender as Record<string, unknown> | undefined
      if (data.msg_type !== undefined && data.msg_type !== 'text' ||
          data.body !== undefined && !matchesText(data.body, text) ||
          data.chat_id !== source.channelId || sender?.sender_type !== 'user' || sender.id !== source.accountId ||
          sender.id_type !== 'open_id' || typeof data.message_id !== 'string' || !/^om_[\w-]+$/u.test(data.message_id))
        throw new AgentMuxError('Feishu receipt does not confirm the user, chat and message. Inspect the original operation.', 'FEISHU_CONTEXT_SEND_UNCONFIRMED')
      return { messageId: data.message_id }
    }
  }
}
