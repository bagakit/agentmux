export type HumanConversation = { channelId: string; name?: string }
export type ConversationPage = {
  conversations: HumanConversation[]
  next: string | null
  /** Some rows could not be confirmed. The returned conversations remain usable. */
  partial?: true
}
export type DirectChatPage = Omit<ConversationPage, 'next'> & { refine?: true }

export const discoveryLimits = {
  groupQuery: 64, directQuery: 50, pageSize: 50, directPageSize: 30
} as const

/** A discovered label must survive a round trip through SQLite TEXT without replacement. */
export function isConversationName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && !!value.trim() && !/[\0-\x1f\x7f\p{Surrogate}]/u.test(value)
}

export function humanConversationMatcher(query: string) {
  const text = query.trim().toLowerCase()
  const terms = text.split(/\s+/u)
  return (item: HumanConversation) => {
    const id = item.channelId.toLowerCase()
    const name = item.name?.toLowerCase() ?? ''
    if (id === text) return 'id'
    if (name === text) return 'name'
    if (id.startsWith(text) || name.startsWith(text)) return 'prefix'
    if (terms.every(term => id.includes(term) || name.includes(term))) return 'contains'
    return undefined
  }
}
