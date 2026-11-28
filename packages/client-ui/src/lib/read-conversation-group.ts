import { CONVERSATION_MAX_READ_BYTES, type ConversationProcessGroup, type ConversationRef, type ConversationItemRef, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import type { ConversationRecord } from './conversation-records.js'
import { readConversationFrame } from './read-conversation-frame.js'
import type { ConversationViewClient } from './use-conversation-view.js'

/** One explicitly opened group owns its child view. Its pages and the root view have independent lifetimes. */
export type ConversationGroupReader = {
  read(cursor: string, signal: AbortSignal): Promise<ConversationWindowSnapshot>
  locate(view: string, record: ConversationItemRef, signal: AbortSignal): Promise<ConversationWindowSnapshot>
  close(): void
}
export type ConversationGroupTargets = Map<string, (revision: string, offset: number, record: ConversationRecord) => boolean>
export type OpenConversationGroup = () => ConversationGroupReader

/** The mounted group lends its admitted member order to the reading surface. */
export type AcceptedConversationGroup = Pick<ConversationProcessGroup, 'id' | 'revision' | 'count'> & {
  byPosition: ReadonlyMap<number, ConversationRecord>
  members: readonly { record: ConversationRecord; position?: number }[]
  reveal(position: number, reference: ConversationItemRef): boolean
}
export type RegisterConversationGroup = (group: AcceptedConversationGroup) => () => void

export function conversationGroupReader(client: ConversationViewClient, { hostId, agentSessionId }: ConversationRef): ConversationGroupReader {
  const reference = { hostId, agentSessionId }
  let lease: string | undefined, closed = false
  const release = (view: string) => { void client.releaseConversationView({ ...reference, view }).catch(() => {}) }
  async function read(input: { cursor: string } | { view: string; record: ConversationItemRef }, limit: number, signal: AbortSignal) {
    const { snapshot } = await readConversationFrame(async continuation => {
      signal.throwIfAborted()
      const page = await client.readAgentConversation({ ...reference, processDetails: 'deferred', ...(continuation ? { cursor: continuation } : input),
        limit, maxBytes: CONVERSATION_MAX_READ_BYTES }, { signal })
      const token = page.window.view ?? page.window.replay
      if (closed) { if (token) release(token) } else if (token) lease = token
      signal.throwIfAborted()
      return page
    })
    return snapshot
  }
  return {
    read: (cursor, signal) => read({ cursor }, 24, signal),
    locate: (view, record, signal) => read({ view, record }, 1, signal),
    close() {
      closed = true
      if (lease) { release(lease); lease = undefined }
    }
  }
}
