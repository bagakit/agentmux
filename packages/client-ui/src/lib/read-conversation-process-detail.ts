import { readConversationFrame } from './read-conversation-frame.js'
import { conversationValuesEqual, CONVERSATION_MAX_READ_BYTES, type ConversationItemRef, type ConversationVersionedAnchor, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import type { ConversationViewClient } from './use-conversation-view.js'

export type ConversationProcessDetailTarget = ConversationVersionedAnchor | { record: ConversationItemRef; continuation: string }
export type ConversationProcessDetailReader = (target: ConversationProcessDetailTarget, signal: AbortSignal) => Promise<ConversationWindowSnapshot>

/** One exact original read through the existing Reader. Its temporary view is
 * released after transport assembly; the mounted disclosure owns the returned body. */
export async function readConversationProcessDetail(client: ConversationViewClient, target: ConversationProcessDetailTarget, signal: AbortSignal,
  routeHostId = 'frontier' in target ? target.frontier.hostId : target.record.hostId): Promise<ConversationWindowSnapshot> {
  const reference = { hostId: routeHostId, agentSessionId: target.record.agentSessionId }
  let release: string | undefined
  try {
    const { snapshot } = await readConversationFrame(async cursor => {
      signal.throwIfAborted()
      const position = 'continuation' in target ? { cursor: cursor ?? target.continuation } : { anchor: target, ...(cursor ? { cursor } : {}) }
      const page = await client.readAgentConversation({ ...reference, ...position, limit: 100, maxBytes: CONVERSATION_MAX_READ_BYTES }, { signal })
      release = page.window.view ?? page.window.replay
      signal.throwIfAborted()
      return page
    })
    const records = snapshot.units.flatMap(unit => unit.records)
    const anchor = 'frontier' in target ? target : snapshot.window.anchor
    if (!anchor || records.length !== 1 || records[0]!.original.kind === 'deferred' || records[0]!.revision !== anchor.revision ||
        !conversationValuesEqual(records[0]!.reference, target.record)) {
      const source = target.record.source
      const failed = snapshot.coverage.find(row => row.source.kind === source.kind && (source.kind === 'captured' || row.source.kind === 'native' && row.source.providerId === source.providerId && row.source.nativeSessionId === source.nativeSessionId))
      throw new Error(failed?.gaps.map(gap => gap.message).join(' ') || 'The exact original process version is unavailable. Retry this original record.')
    }
    return snapshot
  } finally { if (release) await client.releaseConversationView({ ...reference, view: release }).catch(() => {}) }
}
