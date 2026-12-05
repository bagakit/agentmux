import { AgentMuxError } from '@agentmux/core'

export const discoverySize = 50
export function invalidDiscovery(): never {
  throw new AgentMuxError('The conversation page is unconfirmed. Retry discovery with the original account.', 'CONTEXT_DISCOVERY_INVALID')
}

export function discoveryCursor(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\0-\x1f\x7f]/u.test(value)) invalidDiscovery()
  return value
}

/** Expose only native conversation IDs and optional labels, never owner, topic or peer details. */
export function discoveryPage(rows: unknown, next: string | null, after: string | undefined, key: string, pattern: RegExp) {
  if (!Array.isArray(rows) || rows.length > discoverySize || next === after) invalidDiscovery()
  const conversations = rows.map((row: Record<string, unknown>) => {
    const channelId = row?.[key]
    if (typeof channelId !== 'string' || !pattern.test(channelId)) invalidDiscovery()
    const name = row.name
    return typeof name === 'string' && name.trim() && name.length <= 4096 && !/[\0-\x1f\x7f]/u.test(name) ? { channelId, name } : { channelId }
  })
  return { conversations, next }
}
