import type { AgentMuxClient } from '@agentmux/core'
import type { ConversationRef, ConversationReadWindow } from '@agentmux/core/conversation'

/** A direct client owns a Core reference. A remote reading surface already
 * owns the matching reference and takes back just the window it issued. */
export type ConversationWindowOwner = Pick<AgentMuxClient, 'releaseConversationView'> | {
  /** The enclosing surface takes custody on close and owns the final receipt. */
  returnConversationWindow(input: ConversationRef & { viewId: string }): Promise<void>
}

export type ConversationWindowLease = { id: string; token: string }
export function conversationWindowLease(window: Pick<ConversationReadWindow, 'id' | 'view' | 'replay'>): ConversationWindowLease {
  return { id: window.id, token: window.view ?? window.replay }
}

/** Start the handoff immediately. An uncertain receipt cannot roll back a
 * completed read or authorize another release of the same original. */
export function releaseConversationWindow(client: ConversationWindowOwner, { hostId, agentSessionId }: ConversationRef, lease: ConversationWindowLease) {
  const release = 'returnConversationWindow' in client
    ? client.returnConversationWindow({ hostId, agentSessionId, viewId: lease.id })
    : client.releaseConversationView({ hostId, agentSessionId, view: lease.token })
  void release.catch(cause => {
    console.warn('[conversation] Reading window release unconfirmed', cause)
  })
}

/** Only resource custody: displayed frames, retained intent and an unfinished read
 * can independently hold the same Core view. Observers own no frame lease. */
export function createConversationViewCustody() {
  type HeldWindow = ConversationWindowLease & { count: number }
  const clients = new Map<ConversationWindowOwner, Map<string, HeldWindow>>()
  return (client: ConversationWindowOwner, reference: ConversationRef, window: Pick<ConversationReadWindow, 'id' | 'view' | 'replay'>) => {
    const views = clients.get(client) ?? new Map<string, HeldWindow>()
    clients.set(client, views)
    const view = views.get(window.id) ?? { ...conversationWindowLease(window), count: 0 }
    views.set(window.id, view); view.count++
    let released = false
    return () => {
      if (released) return
      released = true
      if (--view.count) return
      views.delete(window.id)
      if (!views.size) clients.delete(client)
      releaseConversationWindow(client, reference, view)
    }
  }
}
