import { AgentMuxError } from '@agentmux/core'
import { discoveryLimits, isConversationName, type ConversationPage, type HumanConversation } from '@agentmux/core/context-discovery'

export const discoverySize = discoveryLimits.pageSize
export function invalidDiscovery(): never {
  throw new AgentMuxError('The conversation page is unconfirmed. Retry discovery with the original account.', 'CONTEXT_DISCOVERY_INVALID')
}

export function discoveryCursor(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\0-\x1f\x7f]/u.test(value)) invalidDiscovery()
  return value
}

// The envelope and cursor describe the whole page. An unconfirmed row only affects that hit.
export function discoveryPage(rows: unknown, next: string | null, after: string | undefined, key: string, pattern: RegExp): ConversationPage {
  if (!Array.isArray(rows) || rows.length > discoverySize || next === after) invalidDiscovery()
  const conversations: HumanConversation[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const channelId = row?.[key]
    if (typeof channelId !== 'string' || !pattern.test(channelId) || seen.has(channelId)) continue
    seen.add(channelId)
    const name = row.name
    conversations.push(isConversationName(name) ? { channelId, name } : { channelId })
  }
  if (rows.length && !conversations.length) invalidDiscovery()
  return { conversations, next, ...(conversations.length < rows.length && { partial: true }) }
}
