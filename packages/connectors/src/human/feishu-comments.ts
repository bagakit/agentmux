import { AgentMuxError, parseContextSignal, type ContextSignal, type ContextSource } from '@agentmux/core'
import { object } from './feishu-projection.js'
import { openIdPattern } from './feishu-automation.js'

type Replies = { id: string; token?: string }
type Position = {
  from: number
  // Keep the watermark fixed until all comment and nested reply pages finish.
  started?: number
  page?: string
  replies?: Replies[]
  target?: string
}

function invalid(): never {
  throw new AgentMuxError('The original document comment page was not confirmed. Check comment access and retry.',
    'FEISHU_COMMENT_PAGE_UNCONFIRMED')
}

const identifier = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,256}$/u.test(id)
const token = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 4096 && !/[\p{Cc}]/u.test(v)
const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const maxComments = 10
// One slot in the shared page is reserved for the document observation.
const maxReplies = 49

export function commentPosition(input: unknown): Position {
  if (!object(input) || !time(input.from) || input.started !== undefined && !time(input.started) ||
      input.page !== undefined && !token(input.page) || input.target !== undefined && !identifier(input.target)) invalid()
  if (input.replies !== undefined && (!Array.isArray(input.replies) || input.replies.length > maxComments ||
      !input.replies.every(row => object(row) && identifier(row.id) && (row.token === undefined || token(row.token))))) invalid()
  return input as Position
}

function continuation(page: Record<string, unknown>, prior?: string) {
  if (page.has_more === false) return
  if (page.has_more !== true || !token(page.page_token) || page.page_token === prior) invalid()
  return page.page_token
}

function mention(item: unknown, threadId: string, owner: string, from: number): ContextSignal | undefined {
  if (!object(item) || !object(item.content) || !Array.isArray(item.content.elements)) invalid()
  if (!item.content.elements.some(part => part?.type === 'person' && part.person?.user_id === owner)) return
  if (!identifier(item.reply_id) || typeof item.user_id !== 'string' || !openIdPattern.test(item.user_id) ||
      !time(item.create_time) || !time(item.update_time)) invalid()
  const at = item.create_time * 1000
  if (at > Date.now()) invalid()
  if (item.user_id === owner || at < from || item.update_time !== item.create_time) return
  // Store no comment body, embedded quote, document name or unrelated people.
  return parseContextSignal({ id: item.reply_id, kind: 'document', text: '', senderId: item.user_id, at,
    threadId, automationEvent: 'document-mention' })
}

export async function commentPage(source: ContextSource, position: Position, target: string | undefined,
  read: (path: string) => Promise<Record<string, unknown>>) {
  if (target !== undefined && !identifier(target) || position.target !== target) invalid()
  const { from, started = Date.now() } = position
  const queue = position.replies?.slice() ?? []
  const reply = queue.shift() ?? (target ? { id: target } : undefined)
  if (target && (reply?.id !== target || queue.length || position.page)) invalid()
  const prior = reply ? reply.token : position.page
  const size = reply ? maxReplies : maxComments
  const params = new URLSearchParams({ file_type: 'docx', user_id_type: 'open_id', page_size: String(size) })
  if (prior) params.set('page_token', prior)
  const path = '/drive/v1/files/' + source.channelId + '/comments' + (reply ? '/' + reply.id + '/replies' : '')
  const data = await read(path + '?' + params)
  if (!Array.isArray(data.items) || data.items.length > size) invalid()
  const next = continuation(data, prior)
  const events: ContextSignal[] = []
  function append(id: string, rows: unknown[]) {
    for (const item of rows) {
      const event = mention(item, id, source.accountId, from)
      if (event) events.push(event)
    }
  }
  if (reply) {
    append(reply.id, data.items)
    if (next) queue.unshift({ id: reply.id, token: next })
  } else {
    for (const comment of data.items) {
      if (!identifier(comment?.comment_id)) invalid()
      const id = comment.comment_id
      const rows = comment.reply_list?.replies
      // A missing or oversized inline list is read from the beginning of
      // this exact thread, without buffering reply bodies in the cursor.
      if (!Array.isArray(rows) || rows.length > maxReplies - events.length || comment.has_more === undefined) {
        queue.push({ id })
        continue
      }
      append(id, rows)
      const token = continuation(comment)
      if (token) queue.push({ id, token })
    }
  }
  const page = reply ? position.page : next
  const more = !!page || queue.length > 0
  const progress = more ? { from, started, ...(page && { page }), replies: queue } :
    { from: Math.max(from, Math.floor(started / 1000) * 1000) }
  return { events, more, position: target ? { ...progress, target } : progress }
}
