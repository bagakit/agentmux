import type { Message } from './inboxPages'

export type MessageThread = {
  rows: Message[]
  root?: Message
  /** Count replies only when the root or a direct parent is recorded. */
  replies?: number
}

function sentOrder(left: Message, right: Message) {
  return left.at - right.at || left.sequence - right.sequence
}

function describeThread(thread: MessageThread, contains: (id: string) => boolean) {
  if (!thread.root) {
    const heads = thread.rows.filter(row => !row.parentId)
    const head = heads[0]
    if (head && heads.length === 1 && thread.rows.some(row => row.parentId === head.id) &&
      thread.rows.every(row => !row.parentId || contains(row.parentId))) {
      thread.root = head
    }
  }
  if (thread.root) thread.replies = thread.rows.length - 1
  else if (thread.rows.every(row => row.parentId)) thread.replies = thread.rows.length
  return thread
}

export function newerMessage(known: Message | undefined, incoming: Message) {
  if (!known || incoming.sequence > known.sequence) return incoming
  if (incoming.sequence === known.sequence && !incoming.truncated) return incoming
  return known
}

export function withReferences(thread: MessageThread, reply: Message, events: Message[]) {
  const messages = new Map(thread.rows.map(row => [row.id, row]))
  for (const row of events) messages.set(row.id, newerMessage(messages.get(row.id), row))
  const result: MessageThread = { rows: [...messages.values()].sort(sentOrder) }
  const root = reply.threadId && messages.get(reply.threadId)
  if (root && (!root.threadId || root.threadId === root.id)) result.root = root
  return describeThread(result, id => messages.has(id))
}

/** One saved source. Local sequence paginates changes, including edits and
 * backfills. Native IDs connect messages, and send time orders them. */
export function messageTimeline(items: Message[]) {
  const rows = [...items].sort(sentOrder)
  const byId = new Map(rows.map(row => [row.id, row]))
  const byMessage = new Map<string, MessageThread>()
  const native = new Map<string, MessageThread>()
  // A thread ID can name its root or be an independent native handle.
  // A parent without a handle joins only an unambiguous referenced thread.
  const referenced = new Map<string, MessageThread | null>()
  for (const row of rows) {
    if (!row.threadId) continue
    const thread = native.get(row.threadId) ?? { rows: [] }
    native.set(row.threadId, thread)
    byMessage.set(row.id, thread)
    if (row.parentId) {
      const known = referenced.get(row.parentId)
      referenced.set(row.parentId, known === undefined || known === thread ? thread : null)
    }
  }
  for (const [id, thread] of native) {
    const root = byId.get(id)
    if (root && (!root.threadId || root.threadId === id)) {
      byMessage.set(id, thread)
      thread.root = root
    }
  }

  // Follow only recorded parent links. Memoize whole paths, including
  // missing parents, so deep reply chains require no recursion or extra reads.
  for (const row of rows) {
    if (byMessage.has(row.id) || !row.parentId && !referenced.get(row.id)) continue
    const chain = new Set<string>()
    let id = row.id
    while (!chain.has(id) && !byMessage.has(id) && !referenced.get(id) && !native.has(id)) {
      const parent = byId.get(id)?.parentId
      if (!parent) break
      chain.add(id)
      id = parent
    }
    const thread = byMessage.get(id) ?? native.get(id) ?? referenced.get(id) ?? { rows: [] }
    byMessage.set(id, thread)
    for (const message of chain) byMessage.set(message, thread)
  }
  for (const row of rows) byMessage.get(row.id)?.rows.push(row)
  for (const thread of new Set(byMessage.values())) {
    describeThread(thread, id => byId.has(id) && byMessage.get(id) === thread)
  }
  return { rows, byId, byMessage }
}
