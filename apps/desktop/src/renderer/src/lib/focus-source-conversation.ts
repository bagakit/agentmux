import { consumeConversationWindowPage, projectConversationWindow,
  type ConversationWindowAssembly } from '@agentmux/core/conversation'
import { mintObjectId } from '@agentmux/core/object-id'
import type { MemberConversationEvent, SpaceMountReadingSurface } from '../../../shared/space-mount'
import type { ConversationReadApi } from '../../../shared/conversation-read'
import type { ComposerInputReading } from './use-composer-input-history'

export type SourceConversationPort = ConversationReadApi & Pick<ComposerInputReading, 'resource'>

/** The same original surface feeds the common input reader, without a configured-Host fallback. */
export function sourceComposerInputReading(surface: SpaceMountReadingSurface, port: SourceConversationPort, agentSessionId: string, identity: string): ComposerInputReading {
  return {
    skills: () => surface.call('skills', {}),
    inputEpoch: () => surface.call('inputEpoch', {}),
    reference: { hostId: surface.initial.hostId, agentSessionId },
    conversation: { reference: { hostId: 'local', agentSessionId }, identity, port },
    readHistory: (input, signal) => surface.call('history', { input }, signal),
    resource: port.resource,
    inputMailbox: input => {
      if (input.agentSessionId !== agentSessionId) throw Error('This input journal belongs to another original Agent. The original draft is kept.')
      const { agentSessionId: _sid, ...selection } = input
      return surface.call('inputMailbox', { input: selection })
    }
  }
}

/** The common Reader's port, fixed to one original member; no observer-local fallback. */
export function sourceConversationPort(surface: SpaceMountReadingSurface, agentSessionId: string,
  observations: Map<string, (event: MemberConversationEvent) => void>, lifetime: AbortSignal): SourceConversationPort {
  const original = (input: { hostId: string; agentSessionId: string }) => {
    if (input.hostId !== 'local' || input.agentSessionId !== agentSessionId) throw Error('This reading belongs to another original Agent. The original task and reading are retained.')
  }
  return {
    resource: input => surface.call('historyResource', { input }, lifetime),
    readAgentConversation: (input, options) => {
      original(input)
      const { hostId: _host, agentSessionId: _sid, ...selection } = input
      return surface.call('conversationRead', { input: selection }, options?.signal)
    },
    readConversationChanges: (input, options) => {
      original(input)
      const { hostId: _host, agentSessionId: _sid, ...selection } = input
      return surface.call('conversationChanges', { input: selection }, options?.signal)
    },
    releaseConversationView: async input => {
      original(input)
      // Closing the surface transfers its remaining views to Main for release.
      lifetime.throwIfAborted()
      return surface.call('conversationRelease', { view: input.view })
    },
    observeConversation: async (input, listener, options) => {
      original(input)
      options?.signal?.throwIfAborted()
      const closed = new AbortController(), readerId = mintObjectId()
      const finish = (reason?: Error) => {
        observations.delete(readerId)
        options?.signal?.removeEventListener('abort', dispose); lifetime.removeEventListener('abort', dispose); closed.abort(reason)
      }
      const dispose = () => {
        if (closed.signal.aborted) return
        finish()
        if (!lifetime.aborted) void surface.call('conversationUnwatch', { readerId }).catch(cause => console.warn('[focus-source] Conversation reader release unconfirmed', cause))
      }
      // Main can observe a real close before its opening receipt crosses IPC.
      observations.set(readerId, event => {
        if (event.kind === 'closed') finish(new Error('The original conversation observation ended.'))
        else if (!lifetime.aborted && !options?.signal?.aborted) listener(event)
      })
      try {
        const opening = await surface.call('conversationWatch', { readerId, ...(input.view ? { view: input.view } : {}) }, options?.signal)
        if (options?.signal?.aborted || lifetime.aborted) dispose()
        options?.signal?.throwIfAborted(); lifetime.throwIfAborted(); closed.signal.throwIfAborted()
        options?.signal?.addEventListener('abort', dispose, { once: true }); lifetime.addEventListener('abort', dispose, { once: true })
        return { ...opening, closed: closed.signal, dispose }
      } catch (cause) { finish(); throw cause }
    }
  }
}

/** Reuse Core's original framed-window assembly and presentation adapter. */
export async function readSourceConversationRecap(port: ConversationReadApi, agentSessionId: string, signal: AbortSignal,
  onOpening?: (reading: ReturnType<typeof projectConversationWindow>) => void) {
  let cursor: string | undefined, pending: ConversationWindowAssembly | undefined, view: string | null = null
  try {
    for (;;) {
      signal.throwIfAborted()
      const page = await port.readAgentConversation({ hostId: 'local', agentSessionId, background: true, limit: 3, maxBytes: 64 * 1024, processDetails: 'deferred',
        ...(cursor ? { cursor } : {}) }, { signal })
      view = page.window.view ?? page.window.replay ?? view
      signal.throwIfAborted()
      const consumed = consumeConversationWindowPage(page, pending)
      if (consumed.kind === 'complete') {
        const opening = consumed.snapshot.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
        const reading = projectConversationWindow(consumed.snapshot)
        if (!opening?.continuation) return reading
        onOpening?.(reading)
        pending = undefined; cursor = opening.continuation
        continue
      }
      pending = consumed.pending; cursor = page.nextCursor ?? undefined
    }
  } finally {
    if (view) await port.releaseConversationView({ hostId: 'local', agentSessionId, view }).catch(() => {})
  }
}
