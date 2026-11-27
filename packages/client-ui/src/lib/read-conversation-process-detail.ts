import { readConversationFrame } from './read-conversation-frame.js'
import { conversationValuesEqual, CONVERSATION_MAX_READ_BYTES, type ConversationVersionedAnchor, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import type { ConversationViewClient } from './use-conversation-view.js'

/** One exact original read through the existing Reader. Its temporary view is
 * released after transport assembly; the mounted disclosure owns the returned body. */
export async function readConversationProcessDetail(client: ConversationViewClient, anchor: ConversationVersionedAnchor, signal: AbortSignal): Promise<ConversationWindowSnapshot> {
  const reference = { hostId: anchor.frontier.hostId, agentSessionId: anchor.frontier.agentSessionId }
  let release: string | undefined
  try {
    const { snapshot } = await readConversationFrame(async cursor => {
      signal.throwIfAborted()
      const page = await client.readAgentConversation({ ...reference, anchor, limit: 100, maxBytes: CONVERSATION_MAX_READ_BYTES, ...(cursor ? { cursor } : {}) }, { signal })
      release = page.window.view ?? page.window.replay
      signal.throwIfAborted()
      return page
    })
    const records = snapshot.units.flatMap(unit => unit.records)
    if (records.length !== 1 || records[0]!.original.kind === 'deferred' || records[0]!.revision !== anchor.revision || !conversationValuesEqual(records[0]!.reference, anchor.record)) {
      const source = anchor.record.source
      const failed = snapshot.coverage.find(row => row.source.kind === source.kind && (source.kind === 'captured' || row.source.kind === 'native' && row.source.providerId === source.providerId && row.source.nativeSessionId === source.nativeSessionId))
      throw new Error(failed?.gaps.map(gap => gap.message).join(' ') || 'The exact original process version is unavailable. Retry this original record.')
    }
    return snapshot
  } finally { if (release) await client.releaseConversationView({ ...reference, view: release }).catch(() => {}) }
}
