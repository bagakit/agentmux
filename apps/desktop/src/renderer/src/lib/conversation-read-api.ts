import { CONVERSATION_NATIVE_OBSERVATION_RESUMED, CONVERSATION_SOURCE_OPENING_READY, conversationSourceKey, parseConversationSource, parseConversationReadPageForWindow, parseConversationChangesPageForWindow, parseConversationViewReleaseResult, parseConversationWatchOpening, parseConversationObservation } from '@agentmux/core/conversation'
import type { ConversationObservation, ConversationWatchOpening } from '@agentmux/core/conversation'
import type { ConversationReadPreloadApi, ConversationReadSource, DesktopConversationReadApi } from '../../../shared/conversation-read'
import { unwrapSessionInputOperationResult } from '../../../shared/session-input-result'

export function createConversationReadApi(bridge: ConversationReadPreloadApi, source?: ConversationReadSource): DesktopConversationReadApi {
  const bridgeOptions = (signal?: AbortSignal) => ({ ...(source ? { source } : {}), ...(signal ? { onAbort: (cancel: () => void) => {
    if (signal.aborted) { cancel(); return () => {} }
    signal.addEventListener('abort', cancel, { once: true })
    return () => signal.removeEventListener('abort', cancel)
  } } : {}) })
  return {
    atSource: pinned => createConversationReadApi(bridge, pinned),
    readAgentConversation: async (input, options = {}) => {
      options.signal?.throwIfAborted()
      const result = await bridge.readAgentConversation(input, bridgeOptions(options.signal))
      options.signal?.throwIfAborted()
      return parseConversationReadPageForWindow(unwrapSessionInputOperationResult(result), input)
    },
    readConversationChanges: async (input, options = {}) => {
      options.signal?.throwIfAborted()
      const result = await bridge.readConversationChanges(input, bridgeOptions(options.signal))
      options.signal?.throwIfAborted()
      return parseConversationChangesPageForWindow(unwrapSessionInputOperationResult(result), input)
    },
    releaseConversationView: async input => parseConversationViewReleaseResult(unwrapSessionInputOperationResult(await bridge.releaseConversationView(input, source)), input),
    observeConversation: async (input, listener, options = {}) => {
      options.signal?.throwIfAborted()
      const closed = new AbortController()
      let opening: ConversationWatchOpening | undefined
      // IPC can deliver events before the opening. A generic wake-up must
      // never overwrite this source's latest observation result.
      const pending = new Map<string, { ready?: ConversationObservation; failure?: ConversationObservation; live?: ConversationObservation }>()
      const receive = (value: ConversationObservation) => {
        if (closed.signal.aborted) return
        try {
          if (opening) listener(parseConversationObservation(value, opening))
          else {
            const key = conversationSourceKey(parseConversationSource(value.source))
            if (!pending.has(key) && pending.size >= 4) throw new Error('Conversation observation exceeded its original source scope.')
            const notices = pending.get(key) ?? {}
            if (value.kind === 'invalidated' && value.code === CONVERSATION_SOURCE_OPENING_READY) notices.ready = value
            else if (value.kind === 'unavailable') {
              notices.failure = value
              delete notices.live
            } else if (notices.live?.code !== CONVERSATION_NATIVE_OBSERVATION_RESUMED) notices.live = value
            pending.set(key, notices)
          }
        } catch (error) { closed.abort(error) }
      }
      const handle = unwrapSessionInputOperationResult(await bridge.observeConversation(input, receive, {
        ...bridgeOptions(options.signal), onEnd: message => closed.abort(new Error(message ?? 'The original conversation observation ended.'))
      }))
      const { dispose: release, ...value } = handle
      const dispose = () => { options.signal?.removeEventListener('abort', dispose); closed.signal.removeEventListener('abort', dispose); release(); closed.abort() }
      closed.signal.addEventListener('abort', dispose, { once: true })
      try {
        opening = parseConversationWatchOpening(value, input)
        options.signal?.throwIfAborted()
        closed.signal.throwIfAborted()
        options.signal?.addEventListener('abort', dispose, { once: true })
        for (const { ready, failure, live } of pending.values()) {
          if (ready) receive(ready)
          if (failure) receive(failure)
          if (live) receive(live)
        }
        pending.clear()
        closed.signal.throwIfAborted()
        return { ...opening, closed: closed.signal, dispose }
      } catch (error) { dispose(); throw error }
    }
  }
}
