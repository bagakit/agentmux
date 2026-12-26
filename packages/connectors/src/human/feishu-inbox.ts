import { AgentMuxError, type ContextSignal, type ContextSource } from '@agentmux/core'
import { discoveryCursor } from './discovery.js'
import { classifyFeishuMessage } from './feishu-automation.js'
import { projectFeishuMessage, record } from './feishu-history.js'

type Event = 'direct' | 'command'
type Params = Record<string, string>
type Row = Record<string, unknown>
type Search = (params: Params, filter: Row) => Promise<Row>
type Originals = (ids: string[]) => Promise<Row>
type Match = { source: ContextSource; event: ContextSignal }
const size = 50
// Message search uses RFC 3339 with a timezone, unlike chat history.
const searchTime = (seconds: number) => new Date(seconds * 1000).toISOString().replace('.000Z', '+00:00')

function invalid(): never {
  throw new AgentMuxError('Check message search access and the original account. Retry the original search window.',
    'FEISHU_INBOX_UNCONFIRMED')
}

// A search result locates an original. Its display_info, highlighted terms and
// inferred recipients cannot qualify an event. Keep separate native filters
// so a private-message watch never searches group conversations.
export async function discoverFeishuInbox(account: Pick<ContextSource, 'adapterId' | 'accountId'>, self: string,
  events: readonly Event[], since: number, cursor: string | null, search: Search, originals: Originals) {
  const kinds = [...events]
  const now = Date.now()
  if (!Number.isSafeInteger(since) || since < 0 || since > now || !kinds.length || kinds.length > 2 ||
      new Set(kinds).size !== kinds.length || kinds.some(event => event !== 'direct' && event !== 'command')) invalid()
  const encode = (until: number, index: number, page: string | null) =>
    JSON.stringify([account.adapterId, account.accountId, kinds, since, until, index, page])
  let index = 0, until = now, page: string | null = null
  if (cursor !== null) {
    let data: unknown
    try { data = JSON.parse(cursor) } catch { invalid() }
    if (!Array.isArray(data)) invalid()
    until = data[4]
    index = data[5]
    page = data[6] === null ? null : discoveryCursor(data[6])
    if (!Number.isSafeInteger(until) || until < since || until > now || !Number.isInteger(index) ||
        !kinds[index] || encode(until, index, page) !== cursor) invalid()
  }
  const kind = kinds[index]!
  const filter = {
    from_types: ['user'],
    time_range: { start_time: searchTime(Math.floor(since / 1000)), end_time: searchTime(Math.floor(until / 1000) + 1) },
    ...(kind === 'direct' ? { chat_type: 'p2p' } : { from_ids: [self], at_chatter_ids: [self] })
  }
  const data = await search({ user_id_type: 'open_id', page_size: String(size), ...(page && { page_token: page }) }, filter)
  if (data.notice || !Array.isArray(data.items) || data.items.length > size || typeof data.has_more !== 'boolean') invalid()
  const next = data.has_more ? encode(until, index, discoveryCursor(data.page_token)) :
    kinds[index + 1] ? encode(until, index + 1, null) : null
  if (next !== null && next === cursor) invalid()
  const hits = new Map<string, Row>()
  for (const item of data.items) {
    const meta = record(item?.meta_data)
    const id = meta.message_id
    if (typeof id !== 'string' || !/^om_[\w-]+$/u.test(id) || hits.has(id) ||
        typeof meta.chat_id !== 'string' || !/^oc_[\w-]+$/u.test(meta.chat_id)) invalid()
    if (kind === 'direct' && meta.is_p2p_chat !== true) invalid()
    if (meta.from_id !== undefined && (meta.from_id === self) !== (kind === 'command')) continue
    hits.set(id, meta)
  }
  const items: Match[] = []
  if (hits.size) {
    const batch = await originals([...hits.keys()])
    if (!Array.isArray(batch.items) || batch.items.length !== hits.size) invalid()
    for (const item of batch.items) {
      const row = record(item)
      if (typeof row.message_id !== 'string') invalid()
      const hit = hits.get(row.message_id)
      if (!hit || typeof row.chat_id !== 'string' || row.chat_id !== hit.chat_id ||
          typeof row.create_time !== 'string' || !/^\d+$/u.test(row.create_time)) invalid()
      hits.delete(row.message_id)
      const at = Number(row.create_time)
      if (!Number.isSafeInteger(at)) invalid()
      if (at < since || at > until || row.deleted === true) continue
      const event = projectFeishuMessage(row, at)
      if (hit.from_id !== undefined && hit.from_id !== event.senderId) invalid()
      const candidate = classifyFeishuMessage(row, event, self)
      if (!candidate) continue
      if ('key' in candidate) {
        if (kind !== 'command') continue
        event.automationKey = candidate.key
      } else if (kind !== 'direct') continue
      event.automationEvent = kind
      items.push({ source: { ...account, channelId: row.chat_id }, event })
    }
  }
  return { items, cursor: next, more: next !== null }
}
