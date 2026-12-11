import type { HumanSourceResultMap } from './human-sources.js'

export type HumanConversation = HumanSourceResultMap['context.discover']['conversations'][number]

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
