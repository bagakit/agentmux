import { AgentMuxError, parseContextSignal, type ContextSignal, type ContextSource } from '@agentmux/core'
import { FEISHU_MESSAGE_BODY_BYTES, feishuIdentity, feishuTextBody } from '../adapters/feishu/protocol.js'
import { discoveryCursor, discoveryPage, discoverySize, invalidDiscovery } from './discovery.js'
import { historyWindow } from './history.js'

export const chats = '/im/v1/chats'
export const messages = '/im/v1/messages'
const pageSize = 50
export const messagePageBytes = pageSize * FEISHU_MESSAGE_BODY_BYTES * 8
export const invalid = (): never => { throw new AgentMuxError('The Feishu message page is unconfirmed. Retry the original cursor.', 'FEISHU_CONTEXT_PAGE_INVALID') }
export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid()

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
  if (row.updated === true && (event.updatedAt ?? event.at) === event.at) event.edited = true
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

// Both transports read one native page. Keep the raw rows for direct-only
// automation classification, and the native IDs for cross-transport history.
export function chatPage(after?: string) {
  const params = { page_size: String(discoverySize), ...(after !== undefined && { page_token: discoveryCursor(after) }) }
  return {
    params,
    decode(data: Record<string, unknown>) {
      if (typeof data.has_more !== 'boolean') invalidDiscovery()
      return discoveryPage(data.items, data.has_more ? discoveryCursor(data.page_token) : null, after, 'chat_id', /^oc_[\w-]+$/u)
    }
  }
}

export function chatListPage(after?: string) {
  return {
    decode(data: Record<string, unknown>) {
      const meta = data.meta === undefined ? {} : record(data.meta)
      const pagination = meta.pagination === undefined ? {} : record(meta.pagination)
      const complete = pagination.complete
      const hasMore = typeof data.has_more === 'boolean' ? data.has_more :
        typeof pagination.has_more === 'boolean' ? pagination.has_more :
          typeof complete === 'boolean' ? !complete : invalidDiscovery()
      const token = data.page_token ?? pagination.next_token
      if (hasMore && typeof token !== 'string') invalidDiscovery()
      return discoveryPage(data.chats, hasMore ? discoveryCursor(token) : null, after, 'chat_id', /^oc_[\w-]+$/u)
    }
  }
}

export function filterChatPage(page: { conversations: { channelId: string; name?: string }[]; next: string | null }, query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean)
  return {
    conversations: page.conversations.filter(item => terms.every(term =>
      item.channelId.toLowerCase().includes(term) || item.name?.toLowerCase().includes(term))),
    next: page.next
  }
}

export function messagePage(source: ContextSource, cursor: string | null) {
  const window = historyWindow(source, cursor, 'inclusive-second')
  const params = {
    container_id_type: 'chat', container_id: source.channelId, sort_type: 'ByCreateTimeAsc',
    page_size: String(pageSize), start_time: String(window.start), end_time: String(window.end),
    card_msg_content_type: 'user_card_content', ...(window.page && { page_token: window.page })
  }
  return {
    params, window,
    decode(data: Record<string, unknown>) {
      if (!Array.isArray(data.items) || data.items.length > pageSize || typeof data.has_more !== 'boolean') return invalid()
      const next = data.has_more ? feishuIdentity(data.page_token) : undefined
      const rows = data.items.map(record)
      const events = rows.map(item => project(item, source.channelId))
      return { rows, events, result: window.result(events, next) }
    }
  }
}
