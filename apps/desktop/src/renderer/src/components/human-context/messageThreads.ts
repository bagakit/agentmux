import { hasContextAuthor } from '@agentmux/core/context-capabilities'
import { humanThreadKind } from '@agentmux/connectors/human-catalog'
import type { Message } from './inboxPages'

export type MessageThread = {
  rows: Message[]
  kind: ReturnType<typeof humanThreadKind>
  preview?: Message[]
  root?: Message
  /** Count replies only when the root or a direct parent is recorded. */
  replies?: number
}

function sentOrder(left: Message, right: Message) {
  return left.at - right.at || left.sequence - right.sequence
}

export function mergeMessages(messages: Map<string, Message>, events: Iterable<Message>) {
  for (const row of events) {
    const known = messages.get(row.id)
    if (!known || row.sequence > known.sequence || row.sequence === known.sequence && !row.truncated)
      messages.set(row.id, row)
  }
}

// A page can omit a photo to fit its byte budget. A message that becomes
// the first of a group can still use an observation from this same source.
function sharePhotos(byId: Map<string, Message>, items: Message[], extra?: ReadonlyMap<string, Message>) {
  const authors = new Map<string, NonNullable<Message['person']>>()
  function remember(row: Message) {
    const person = row.person
    if (!person?.avatarDataUrl || person.senderId !== row.senderId || !hasContextAuthor(row) ||
        byId.get(row.id)?.sequence !== row.sequence) return
    const prior = authors.get(row.senderId)
    if (!prior || person.observedAt > prior.observedAt) authors.set(row.senderId, person)
  }
  items.forEach(remember)
  extra?.forEach(remember)
  if (!authors.size) return
  for (const row of byId.values()) {
    if (!row.rich || row.person?.avatarDataUrl || !hasContextAuthor(row)) continue
    const author = authors.get(row.senderId)
    if (!author?.avatarDataUrl) continue
    const person = row.person ? { ...row.person, avatarDataUrl: author.avatarDataUrl } : author
    byId.set(row.id, { ...row, person })
  }
}

/** One saved source. Local sequence paginates changes, including edits and
 * backfills. Native IDs connect messages, and send time orders them. */
export function messageTimeline(items: Message[], extra?: ReadonlyMap<string, Message>, adapterId?: string) {
  const byId = new Map<string, Message>()
  mergeMessages(byId, items)
  if (extra) mergeMessages(byId, extra.values())
  sharePhotos(byId, items, extra)
  const rows = [...byId.values()].sort(sentOrder)
  const byMessage = new Map<string, MessageThread>()
  const native = new Map<string, MessageThread>()
  // A thread ID can name its root or be an independent native handle.
  // A parent without a handle joins only an unambiguous referenced thread.
  const referenced = new Map<string, MessageThread | null>()
  for (const row of rows) {
    if (!row.threadId) continue
    const thread = native.get(row.threadId) ?? {
      rows: [], kind: humanThreadKind(adapterId, row.threadId, byId.get(row.threadId))
    }
    native.set(row.threadId, thread)
    byMessage.set(row.id, thread)
    if (row.parentId && thread.kind !== 'reply') {
      const known = referenced.get(row.parentId)
      referenced.set(row.parentId, known === undefined || known === thread ? thread : null)
    }
  }
  for (const [id, thread] of native) {
    const root = byId.get(id)
    if (root && thread.kind === 'reply') {
      // One message may have ordinary chat replies and a separate topic.
      // Only the original is shared, never the replies or their cursors.
      thread.root = root
      const explicit = referenced.get(id)
      if (!root.threadId) byMessage.set(id, explicit?.kind === 'topic' ? explicit : thread)
    } else if (root && (!root.threadId || root.threadId === id)) {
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
    const thread: MessageThread = byMessage.get(id) ?? native.get(id) ?? referenced.get(id) ?? { rows: [], kind: 'reply' }
    byMessage.set(id, thread)
    for (const message of chain) byMessage.set(message, thread)
  }
  for (const row of rows) {
    const owner = byMessage.get(row.id)
    owner?.rows.push(row)
    const ordinary = native.get(row.id)
    if (ordinary?.kind === 'reply' && owner !== ordinary) ordinary.rows.push(row)
  }
  for (const thread of new Set(byMessage.values())) {
    if (!thread.root) {
      const heads = thread.rows.filter(row => !row.parentId)
      const head = heads[0]
      if (head && heads.length === 1 && thread.rows.some(row => row.parentId === head.id) &&
        thread.rows.every(row => !row.parentId || byId.has(row.parentId) && byMessage.get(row.parentId) === thread)) {
        thread.root = head
      }
    }
    if (thread.root) thread.replies = thread.rows.length - 1
    else if (thread.rows.every(row => row.parentId)) thread.replies = thread.rows.length
    // Pick once per graph. A quoted message may share the parent without
    // belonging to the native topic. Never read a body just to group it.
    if (thread.kind === 'topic') {
      const preview: Message[] = []
      for (let i = thread.rows.length - 1; i >= 0 && preview.length < 5; i--) {
        const row = thread.rows[i]!
        if (row.threadId && row !== thread.root) preview.unshift(row)
      }
      if (preview.length) thread.preview = preview
    }
  }
  return { rows, byId, byMessage }
}

// Keep the complete graph for local search, reference reads and the thread
// pane. Only the chat window collapses replies. A direct quote on its own
// is not evidence that a conversation has a separate thread.
export function chatWindow(rows: Message[], byMessage: Map<string, MessageThread>, pinned?: string) {
  const leads = new Map<MessageThread, Message>()
  const summaries = new Set<Message>()
  const collapsed = new Map<string, string>()
  for (const row of rows) {
    const thread = byMessage.get(row.id)
    if (!thread) continue
    if (thread.root === row || !thread.root && row.threadId && !row.parentId && !leads.has(thread))
      leads.set(thread, row)
  }
  const messages = rows.filter(row => {
    const thread = byMessage.get(row.id)
    if (thread?.kind !== 'topic' || !row.threadId || row.id === pinned) return true
    const lead = leads.get(thread)
    if (lead === row) return true
    if (lead) {
      collapsed.set(row.id, lead.id)
      return false
    }
    // A replies-only page retains a real focus/scroll anchor and one entry
    // into the topic. Never promote the first reply to an invented root.
    leads.set(thread, row)
    summaries.add(row)
    return true
  })
  return { messages, summaries, collapsed }
}
