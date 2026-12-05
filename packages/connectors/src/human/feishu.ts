import { createHash } from 'node:crypto'
import { ContextAccessError, readPage, userToken } from './access.js'
import { accountIdFor, listAccounts } from './account-store.js'
import { discoveryCursor, discoveryPage, discoverySize, invalidDiscovery } from './discovery.js'
import { historyWindow, openHistoryWindow, openLiveWindow } from './history.js'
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
    if (!response.ok || reply.code !== 0) {
      switch (reply.code) {
        case 20006: case 99991677:
          throw new ContextAccessError('Feishu user token expired. Renew the original user token, replace the private Host file and verify the account.', 'FEISHU_CONTEXT_CREDENTIAL_EXPIRED')
        case 99991668: case 99991671:
          throw new ContextAccessError('Feishu rejected authentication. Check the original user token and API support for user access.', 'FEISHU_CONTEXT_CREDENTIAL_REJECTED')
        case 99991672: case 99991676: case 99991679:
          throw new ContextAccessError('Check Feishu application scopes and original user authorization for this operation.', 'FEISHU_CONTEXT_PERMISSION_DENIED')
        default: return invalid()
      }
    }
    return record(reply.data)
  } catch (error) {
    if (body !== undefined) throw new AgentMuxError('Feishu send unconfirmed. Inspect the original operation before any further action.', 'FEISHU_CONTEXT_SEND_UNCONFIRMED')
    if (error instanceof ContextAccessError) throw error
    throw new AgentMuxError('Feishu read unconfirmed. Check the user token and permissions on this Host, then retry.', 'FEISHU_CONTEXT_READ_UNCONFIRMED')
  }
}

const isOpenId = (id: unknown): id is string => accountIdFor('feishu', id)

export async function verifyFeishuToken(token: string, signal?: AbortSignal) {
  const identity = await request('/authen/v1/user_info', token, signal)
  if (!isOpenId(identity.open_id) || identity.open_id.includes(token))
    throw new AgentMuxError('Feishu did not confirm the user open ID. Check the original user credential.', 'FEISHU_CONTEXT_ACCOUNT_UNCONFIRMED')
  return identity.open_id
}

async function userIdentity(directory?: string, signal?: AbortSignal, expected?: string) {
  signal?.throwIfAborted()
  if (expected !== undefined && !isOpenId(expected))
    throw new AgentMuxError('Select a Feishu user open ID.', 'FEISHU_CONTEXT_SOURCE_INVALID')
  const token = await userToken('feishu', directory, expected)
  const accountId = await verifyFeishuToken(token, signal)
  if (expected !== undefined && accountId !== expected)
    throw new AgentMuxError('Restore the original Feishu user account.', 'FEISHU_CONTEXT_ACCOUNT_MISMATCH')
  return { token, accountId }
}

async function authenticate(source: ContextSource, directory?: string, signal?: AbortSignal) {
  if (source.adapterId !== 'feishu' || !isOpenId(source.accountId) || !/^oc_[\w-]+$/u.test(source.channelId))
    throw new AgentMuxError('Select a Feishu user open ID and a chat ID.', 'FEISHU_CONTEXT_SOURCE_INVALID')
  return (await userIdentity(directory, signal, source.accountId)).token
}

function project(row: Record<string, unknown>, chat: string): ContextSignal {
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

// A history sender can also be an app or a system actor. Keep their messages in
// history but never infer a human or an @ reference from the rendered body.
function inbound(row: Record<string, unknown>, event: ContextSignal, self: string) {
  const sender = record(row.sender)
  return sender.sender_type === 'user' && sender.id_type === 'open_id' && !sender.open_bot_id &&
    isOpenId(event.senderId) && event.senderId !== self && !event.deleted &&
    (row.updated === undefined || row.updated === false) && (event.updatedAt === undefined || event.updatedAt === event.at) &&
    (event.kind !== 'other' || ['sticker','share_chat','share_user','folder','merge_forward','location'].includes(String(row.msg_type)))
}

function mentionsSelf(row: Record<string, unknown>, self: string) {
  return Array.isArray(row.mentions) && row.mentions.some(item => {
    const mention = record(item)
    return mention.id_type === 'open_id' && mention.id === self
  })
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
    capabilities: ['account', 'discover', 'history', 'range', 'edits', 'deletions', 'send', 'automation'],
    accounts() { return listAccounts(directory, 'feishu') },
    async account(signal, expected?: string) {
      return (await userIdentity(directory, signal, expected)).accountId
    },
    async discover(accountId, after, assertCurrent, signal) {
      if (!isOpenId(accountId)) throw new AgentMuxError('Select a Feishu user open ID.', 'FEISHU_CONTEXT_SOURCE_INVALID')
      const query = new URLSearchParams({ page_size: String(discoverySize) })
      if (after !== undefined) query.set('page_token', discoveryCursor(after))
      const { token } = await userIdentity(directory, signal, accountId)
      await assertCurrent()
      signal?.throwIfAborted()
      const data = await request('/im/v1/chats?' + query, token, signal)
      if (typeof data.has_more !== 'boolean') invalidDiscovery()
      return discoveryPage(data.items, data.has_more ? discoveryCursor(data.page_token) : null, after, 'chat_id', /^oc_[\w-]+$/u)
    },
    openWindow: openHistoryWindow,
    openLiveWindow,
    async collect(input, cursor, assertCurrent, signal, options) {
      const automation = options?.automation === true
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
      const rows = data.items.map(record)
      const events = rows.map(item => project(item, source.channelId))
      const result = window.result(events, next)
      if (!automation || window.range) return result
      const candidates = rows.map((row, i) => events[i]!.at >= (window.liveFrom ?? 0) && inbound(row, events[i]!, source.accountId))
      if (!candidates.some(Boolean)) return result
      await assertCurrent()
      signal?.throwIfAborted()
      const chat = await request('/im/v1/chats/' + source.channelId, token, signal).catch(() => undefined)
      signal?.throwIfAborted()
      if (!chat || chat.chat_id !== undefined && chat.chat_id !== source.channelId ||
          chat.chat_status !== undefined && chat.chat_status !== 'normal' ||
          chat.chat_mode !== 'p2p' && chat.chat_mode !== 'group' && chat.chat_mode !== 'topic')
        return { ...result, automationIssue: 'Feishu chat mode unconfirmed. Check chat access and retry the original page.' }
      events.forEach((event, i) => {
        if (candidates[i]) event.automationEvent = chat.chat_mode === 'p2p' ? 'direct' :
          mentionsSelf(rows[i]!, source.accountId) ? 'mention' : 'group'
      })
      return result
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
