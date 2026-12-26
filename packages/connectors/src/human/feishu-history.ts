import { discoveryLimits } from '@agentmux/core/context-discovery'
import { AgentMuxError, contextSystemSender, parseContextSignal, type ContextRange, type ContextSignal, type ContextSource } from '@agentmux/core'
import { FEISHU_MESSAGE_BODY_BYTES, feishuIdentity, feishuTextBody } from '../adapters/feishu/protocol.js'
import { discoveryCursor, discoveryPage, discoverySize, invalidDiscovery } from './discovery.js'
import { feishuMentionLabels } from './feishu-mentions.js'
import { feishuResources, feishuSenderName, knownOtherType } from './feishu-content.js'
import { historyWindow, topicHistory } from './history.js'

export const chats = '/im/v1/chats'
export const messages = '/im/v1/messages'
const pageSize = 50
export const messagePageBytes = pageSize * FEISHU_MESSAGE_BODY_BYTES * 8
export const invalid = (): never => { throw new AgentMuxError('The Feishu message page is unconfirmed. Retry the original cursor.', 'FEISHU_CONTEXT_PAGE_INVALID') }
export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid()

function creationTime(row: Record<string, unknown>, chat: string) {
  if (row.chat_id !== chat || typeof row.create_time !== 'string' || !/^\d+$/u.test(row.create_time)) return invalid()
  const at = Number(row.create_time)
  return Number.isSafeInteger(at) ? at : invalid()
}

function withResources(event: ContextSignal, body: unknown): ContextSignal {
  if (body === undefined) return event
  const resources = feishuResources(event.kind, body, event.mentionLabels)
  return resources.size ? { ...event, resources: [...resources.keys()] } : event
}

export function projectFeishuMessage(row: Record<string, unknown>, at: number): ContextSignal {
  if (typeof row.msg_type !== 'string' || row.deleted !== undefined && typeof row.deleted !== 'boolean') return invalid()
  // A native system event can have no individual actor. Keep that distinction
  // explicit and never substitute the account owner for a missing sender.
  const sender = row.sender == null && row.msg_type === 'system' ? {} : record(row.sender)
  const system = row.msg_type === 'system' || sender.sender_type === 'system'
  const senderId = system && (sender.id === '' || sender.id == null) ? contextSystemSender : feishuIdentity(sender.id)
  const event: ContextSignal = {
    id: feishuIdentity(row.message_id), at, senderId, kind: 'other', text: ''
  }
  if (row.parent_id) event.parentId = feishuIdentity(row.parent_id)
  // A root groups replies but is not necessarily the immediate parent.
  const thread = row.thread_id || row.root_id
  if (thread) event.threadId = feishuIdentity(thread)
  if (row.update_time !== undefined && row.update_time !== '0') {
    if (typeof row.update_time !== 'string' || !/^\d+$/u.test(row.update_time)) return invalid()
    event.updatedAt = Number(row.update_time)
  }
  if (row.updated === true && (event.updatedAt ?? event.at) === event.at) event.edited = true
  if (row.deleted) return parseContextSignal({ ...event, deleted: true })
  const name = feishuSenderName(sender)
  if (name) event.senderName = name
  const content = record(row.body).content
  if (typeof content !== 'string') return invalid()
  let mentionLabels: ContextSignal['mentionLabels']
  if (row.mentions != null) {
    if (!Array.isArray(row.mentions)) return invalid()
    const native = row.mentions.map(record)
    // A broadcast or unresolved mention may have a native key without a
    // personal ID. Do not invent a recipient or drop other verified mentions.
    const mentions = native.flatMap(({ key, id }) => {
      if ((id === '' || id == null) && typeof key === 'string' && key.trim()) return []
      return [feishuIdentity(id)]
    })
    // Keep evidence of a native mention even when no personal ID resolved.
    if (native.length) {
      event.mentions = mentions
      if (row.msg_type === 'text' || row.msg_type === 'post' || row.msg_type === 'interactive')
        mentionLabels = feishuMentionLabels(native, row.msg_type === 'text' ? undefined : content)
    }
  }
  switch (row.msg_type) {
    case 'text': case 'post': case 'image': case 'file': case 'audio': case 'video': event.kind = row.msg_type; break
    case 'media': event.kind = 'video'; break
    case 'interactive': event.kind = 'card'; break
  }
  // Structured posts and cards retain native JSON, including links, without reading any linked resources.
  event.text = event.kind === 'text' ? feishuTextBody(content) : content
  let body: unknown
  if (event.kind !== 'text' && event.kind !== 'other') {
    try { body = JSON.parse(content) }
    catch { throw new AgentMuxError('Invalid structured message content.', 'FEISHU_CONTENT_INVALID') }
  }
  if (event.kind === 'other' && knownOtherType(row.msg_type)) {
    try { return parseContextSignal({ ...event, nativeType:row.msg_type }) } catch { /* Keep the original at the record limit. */ }
  }
  // Optional names can exceed the remaining record budget. The original
  // body, IDs, resource references and page must still pass full validation.
  if (mentionLabels?.length) {
    const placeholders = mentionLabels.filter(label => label.key.startsWith('@_'))
    const groups = [mentionLabels]
    if (placeholders.length && placeholders.length < mentionLabels.length) groups.push(placeholders)
    for (const group of groups) {
      const labeled = withResources({ ...event, mentionLabels:group }, body)
      try { return parseContextSignal(labeled) } catch { /* Retry without optional identity hints. */ }
      if (!group.some(row => row.senderId)) continue
      const names = group.map(({key,name}) => ({key,name}))
      try { return parseContextSignal({...labeled,mentionLabels:names}) } catch { /* Retry with fewer labels. */ }
    }
  }
  return parseContextSignal(withResources(event, body))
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

// Both transports restrict the platform search to membership. A native hit
// may match a member name or pinyin, without matching the displayed label.
export const joinedGroupTypes = ['private', 'public_joined', 'external'] as const
export function groupSearchPage(data: Record<string, unknown>, after: string | undefined, transport: 'api' | 'cli') {
  if (typeof data.has_more !== 'boolean' || data.notice) invalidDiscovery()
  const next = data.has_more ? discoveryCursor(data.page_token || data.next_page_token) : null
  const raw = transport === 'cli' ? data.chats : data.items
  // +chat-search serializes its nil slice as null for zero matches.
  if (raw === null && data.total === 0 && !data.has_more) return { conversations: [], next: null }
  if (!Array.isArray(raw) || raw.length > discoverySize) invalidDiscovery()
  const rows = transport === 'cli' ? raw : raw.map(item => item?.meta_data)
  return discoveryPage(rows, next, after, 'chat_id', /^oc_[\w-]+$/u)
}

// Contact search has no continuation in the CLI. Both transports return
// existing chats only. Never retain the directory record or substitute a peer ID.
export const directSearchSize = discoveryLimits.directPageSize
export function directSearchPage(data: Record<string, unknown>, transport: 'cli' | 'api') {
  const hits = transport === 'cli' ? data.users : data.items
  if (typeof data.has_more !== 'boolean' || data.notice || !Array.isArray(hits) || hits.length > directSearchSize) invalidDiscovery()
  const cli = transport === 'cli'
  const rows = []
  for (const hit of hits) {
    const meta = cli ? hit : hit?.meta_data
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
      rows.push(null)
      continue
    }
    const chat_id = cli ? meta.p2p_chat_id : meta.chat_id
    // Ignore an ordinary contact without a chat. Keep contradictory evidence
    // as a rejected row so the page cannot be mistaken for a complete result.
    if ((chat_id === '' || chat_id == null) && (!cli || meta.has_chatted === false)) continue
    if (cli && meta.has_chatted !== true) {
      rows.push(null)
      continue
    }
    const names = meta.i18n_names
    const name = cli ? meta.localized_name : names && typeof names === 'object' && !Array.isArray(names)
      ? names.zh_cn || names.en_us || Object.values(names)[0] : undefined
    // The CLI falls back to the peer's open ID if there is no localized name.
    rows.push({ chat_id, name: name === (cli ? hit.open_id : hit.id) ? undefined : name })
  }
  const { conversations, partial } = discoveryPage(rows, null, undefined, 'chat_id', /^oc_[\w-]+$/u)
  return { conversations, ...(partial && { partial }), ...(data.has_more && { refine: true as const }) }
}

export const messageContent = { card_msg_content_type: 'user_card_content', with_sender_name: 'true' }
const messageOptions = { sort_type: 'ByCreateTimeAsc', page_size: String(pageSize), ...messageContent }

function decodeMessages(data: Record<string, unknown>, chat: string, filter: { range?: ContextRange; threadId?: string }) {
  if (!Array.isArray(data.items) || data.items.length > pageSize || typeof data.has_more !== 'boolean') return invalid()
  const next = data.has_more ? feishuIdentity(data.page_token) : undefined
  const rows: Record<string, unknown>[] = []
  const events: ContextSignal[] = []
  for (const item of data.items) {
    const row = record(item)
    const at = creationTime(row, chat)
    if (filter.threadId && row.thread_id !== filter.threadId) return invalid()
    // Backfill requests round outwards to native seconds. Do not let
    // content outside the requested millisecond cut block this page.
    if (filter.range && (at < filter.range.from || at >= filter.range.to)) continue
    rows.push(row)
    events.push(projectFeishuMessage(row, at))
  }
  return { rows, events, next }
}

export function messagePage(source: ContextSource, cursor: string | null, preferLatest = false) {
  const window = historyWindow(source, cursor, 'inclusive-second', preferLatest)
  const params = {
    ...messageOptions, ...(window.newestFirst && { sort_type: 'ByCreateTimeDesc' }),
    container_id_type: 'chat', container_id: source.channelId,
    start_time: String(window.start), end_time: String(window.end), ...(window.page && { page_token: window.page })
  }
  return {
    params, window,
    decode(data: Record<string, unknown>) {
      const { rows, events, next } = decodeMessages(data, source.channelId, window)
      if (window.newestFirst) {
        rows.reverse()
        events.reverse()
      }
      return { rows, events, result: window.result(events, next) }
    }
  }
}

export type MessagePath = typeof messages | `${typeof messages}/${string}`
type ReadMessages = (path: MessagePath, params: Record<string, string>) => Promise<Record<string, unknown>>

/** A message can become a topic root after leaving the chat's creation-time window.
 * Only native thread_id on that same original is evidence. Ignore its current body. */
export async function laterFeishuTopics(chat: string, originals: readonly Pick<ContextSignal,'id' | 'at' | 'senderId'>[],
  read: (ids: string[]) => Promise<Record<string,unknown>>) {
  const saved = new Map(originals.map(({id,at,senderId}) => [id,{at,senderId}]))
  if (!saved.size || saved.size > 20 || saved.size !== originals.length ||
      [...saved.keys()].some(id => !/^om_[\w-]+$/u.test(id))) return invalid()
  const { items } = await read([...saved.keys()])
  if (!Array.isArray(items) || items.length > saved.size) return invalid()
  const topics: { id: string; threadId: string }[] = []
  for (const item of items) {
    const {message_id:id,thread_id:threadId,sender,deleted,chat_id,create_time} = record(item)
    if (typeof id !== 'string') return invalid()
    const original = saved.get(id)
    if (!original) return invalid()
    saved.delete(id)
    if (chat_id !== chat || create_time !== String(original.at) || deleted !== undefined && deleted !== false ||
      !sender || typeof sender !== 'object' || !('id' in sender) || sender.id !== original.senderId ||
      typeof threadId !== 'string' || !/^omt?_[\w-]+$/u.test(threadId)) continue
    topics.push({id, threadId})
  }
  return topics
}

/** Older local groupings can use root_id as threadId. Confirm the native
 * thread_id on the original message before opening a new topic traversal. */
export function topicPage(source: ContextSource, { id, threadId }: { id: string; threadId: string }, cursor: string | null) {
  if (!/^om_[\w-]+$/u.test(id) || !/^omt?_[\w-]+$/u.test(threadId)) return invalid()
  const topic = topicHistory(source, threadId, cursor)
  return async (read: ReadMessages) => {
    if (cursor === null) {
      const anchor = await read(`${messages}/${id}`, { card_msg_content_type: messageOptions.card_msg_content_type })
      if (!Array.isArray(anchor.items) || anchor.items.length !== 1) return invalid()
      const row = record(anchor.items[0])
      if (row.message_id !== id || row.chat_id !== source.channelId || row.thread_id !== threadId ||
          row.deleted !== undefined && row.deleted !== false) return invalid()
    }
    const data = await read(messages, { ...messageOptions, container_id_type: 'thread', container_id: threadId,
      ...(topic.page && { page_token: topic.page }) })
    const { events, next } = decodeMessages(data, source.channelId, { threadId })
    return topic.result(events, next)
  }
}
