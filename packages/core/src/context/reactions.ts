import { rpcRecord } from '../rpc-data.js'
import { hasContextAuthor } from './capabilities.js'
import { id, integer, invalid, protocol, type ContextSignal } from './human.js'

/** Display hints for a single native reaction group. Names are a sample, never identity evidence. */
export type ContextReaction = {
  key: string
  label: string
  emoji?: string
  count: number
  names?: string[]
  self?: true
}

/** An explicit empty list clears this message. An omitted message has no new observation. */
export type ContextMessageReactions = { messageId: string; reactions: ContextReaction[] }

export const CONTEXT_REACTION_PAGE_BYTES = 64 * 1024

function text(value: unknown, limit: number) {
  const result = id(value)
  if (result.length > limit || result !== result.trim() || /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(result)) invalid()
  return result
}

export function parseContextMessageReactions(value: unknown): ContextMessageReactions {
  const row = rpcRecord(value, ['messageId', 'reactions'], protocol)
  const messageId = id(row.messageId)
  if (!Array.isArray(row.reactions) || row.reactions.length > 32) invalid()
  const keys = new Set<string>()
  const reactions: ContextReaction[] = []
  for (const group of row.reactions) {
    const p = rpcRecord(group, ['key', 'label', 'emoji', 'count', 'names', 'self'], protocol)
    const key = text(p.key, 64)
    if (keys.has(key)) invalid()
    keys.add(key)
    const count = integer(p.count, protocol, 1)
    const reaction: ContextReaction = { key, label: text(p.label, 64), count }
    if ('emoji' in p) reaction.emoji = text(p.emoji, 32)
    if ('self' in p) {
      if (p.self !== true) invalid()
      reaction.self = true
    }
    if ('names' in p) {
      if (!Array.isArray(p.names) || !p.names.length || p.names.length > Math.min(count, 8)) invalid()
      reaction.names = []
      for (const name of p.names) reaction.names.push(text(name, 128))
    }
    reactions.push(reaction)
  }
  return { messageId, reactions }
}

/** Side data belongs to the exact page and never to shared messages or their search text. */
export function checkReactionPage(value: unknown, events: readonly ContextSignal[]) {
  const eligible = new Set(events.filter(hasContextAuthor).map(event => event.id))
  if (!Array.isArray(value) || value.length > eligible.size) invalid()
  let remaining = CONTEXT_REACTION_PAGE_BYTES - 2
  const encoder = new TextEncoder()
  for (const row of value) {
    if (!eligible.delete(parseContextMessageReactions(row).messageId)) invalid()
    remaining -= encoder.encode(JSON.stringify(row)).length
    if (remaining < 0) invalid()
    remaining-- // separator before the next item
  }
}
