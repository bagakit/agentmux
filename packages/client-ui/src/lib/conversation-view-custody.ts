import type { AgentMuxClient } from '@agentmux/core'
import type { ConversationRef, ConversationReadWindow } from '@agentmux/core/conversation'

type ViewClient = Pick<AgentMuxClient, 'releaseConversationView'>

/** Only resource custody: displayed frames, retained intent and an unfinished read
 * can independently hold the same Core view. Observers own no frame lease. */
export function createConversationViewCustody() {
  const clients = new Map<ViewClient, Map<string, { token: string; count: number }>>()
  return (client: ViewClient, reference: ConversationRef, window: Pick<ConversationReadWindow, 'id' | 'view' | 'replay'>) => {
    const views = clients.get(client) ?? new Map<string, { token: string; count: number }>()
    clients.set(client, views)
    const view = views.get(window.id) ?? { token: window.view ?? window.replay, count: 0 }
    views.set(window.id, view); view.count++
    let released = false
    return () => {
      if (released) return
      released = true
      if (--view.count) return
      views.delete(window.id)
      if (!views.size) clients.delete(client)
      void client.releaseConversationView({ ...reference, view: view.token }).catch(() => {})
    }
  }
}
