import { createHash } from 'node:crypto'
import { readPage, userToken } from './access.js'
import { historyWindow, openHistoryWindow } from './history.js'
import { AgentMuxError, parseContextSignal, type ContextSignal, type ContextSource, type UserContextChannel } from '@agentmux/core'
import { FEISHU_MESSAGE_BODY_BYTES, feishuIdentity, feishuTextBody } from '../adapters/feishu/protocol.js'

const origin = 'https://open.feishu.cn/open-apis'
const messages = '/im/v1/messages'
const pageSize = 50
const invalid = (): never => { throw new AgentMuxError('The Feishu message page is unconfirmed. Retry the original cursor.', 'FEISHU_CONTEXT_PAGE_INVALID') }
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid()

async function request(path: string, token: string, signal?: AbortSignal, body?: string): Promise<Record<string, unknown>> {
  const timeout = AbortSignal.timeout(20_000)
  try {
    const response = await fetch(origin + path, {
      redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      ...(body === undefined ? { method: 'GET' } : { method: 'POST', body })
    })
    // Bound a single decoded page before buffering it. Allow for escaped bodies plus native metadata.
    const limit = path.startsWith(messages) && !body ? pageSize * FEISHU_MESSAGE_BODY_BYTES * 8 : 512 * 1024
    const reply = record(await readPage(response, limit))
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
  const token = await userToken('feishu', directory)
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
  if (row.update_time !== undefined) {
    if (typeof row.update_time !== 'string' || !/^\d+$/u.test(row.update_time)) return invalid()
    event.updatedAt = Number(row.update_time)
  }
  if (row.deleted) return parseContextSignal({ ...event, deleted: true })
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
    capabilities: ['account', 'history', 'range', 'edits', 'deletions', 'send'],
    async account(signal) {
      return (await userIdentity(directory, signal)).accountId
    },
    openWindow: openHistoryWindow,
    async collect(input, cursor, assertCurrent, signal) {
      const source = { ...input }
      const window = historyWindow(source, cursor, 'inclusive-second')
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
      const events = data.items.map(item => project(item, source.channelId))
      return window.result(events, next)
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
