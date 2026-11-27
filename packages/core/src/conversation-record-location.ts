import { conversationRecordId } from '@agentmux/conversation/semantics'

type RecordReference = Parameters<typeof conversationRecordId>[0]
export type ConversationRecordLocation = RecordReference & { routeHostId?: string }

/** The host that served a reading can differ from the host that owns its record. */
export function routedConversationId(recordId: string, routeHostId?: string): string {
  return routeHostId ? JSON.stringify([routeHostId, recordId]) : recordId
}

export function conversationLocationId(location: ConversationRecordLocation): string {
  return routedConversationId(conversationRecordId(location), location.routeHostId)
}

/** Only unfold a projection key when the original identity owners reproduce every byte. */
export function readConversationRecordLocation(id: string): ConversationRecordLocation | null {
  if (!id.startsWith('[')) return null
  try {
    let key: unknown = JSON.parse(id)
    let routeHostId: string | undefined
    if (Array.isArray(key) && key.length === 2 && typeof key[0] === 'string' && typeof key[1] === 'string') {
      routeHostId = key[0]
      key = JSON.parse(key[1])
    }
    if (!Array.isArray(key)) return null
    const [hostId, agentSessionId, kind, ...parts] = key as unknown[]
    if (!(hostId === null || typeof hostId === 'string') || typeof agentSessionId !== 'string' || !agentSessionId ||
        !parts.every((part): part is string => typeof part === 'string' && part.length > 0)) return null
    const source = kind === 'captured' && parts.length === 1 ? { kind: 'captured' as const, recordId: parts[0]! }
      : kind === 'native' && parts.length === 3 ? { kind: 'native' as const, providerId: parts[0]!, nativeSessionId: parts[1]!, recordId: parts[2]! }
      : null
    if (!source) return null
    const location = { ...(hostId ? { hostId } : {}), ...(routeHostId ? { routeHostId } : {}), agentSessionId, source }
    return conversationLocationId(location) === id ? location : null
  } catch { return null }
}
