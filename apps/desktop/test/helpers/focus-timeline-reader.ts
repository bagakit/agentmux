import { expect, vi } from 'vitest'
import * as conversation from '@agentmux/client-ui/use-conversation-view'
import { waitForConversation } from './wait-for-conversation'

/** Let the active Reader finish its genuine watch catch-up before measuring viewport work. */
export function observeTimelineReader() {
  const original = conversation.useConversationView
  let inspect: ReturnType<typeof original>['inspect'] | undefined
  vi.spyOn(conversation, 'useConversationView').mockImplementation((...args) => {
    const view = original(...args)
    if (args[2]) inspect = view.inspect
    return view
  })
  return (agentSessionId: string) => waitForConversation(() => {
    const frame = inspect?.()
    expect(frame).toMatchObject({ loading: false, inFlight: false, dirty: false, error: null, observationError: null,
      snapshot: { agentSessionId }, watch: { binding: false, bound: true, closed: false } })
    expect(frame!.watch.windowId).toBe(frame!.snapshot!.window.id)
  })
}
