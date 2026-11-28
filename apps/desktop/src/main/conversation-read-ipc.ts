import type { IpcMainInvokeEvent } from 'electron'
import { AgentMuxError, type AgentMuxRpcClient } from '@agentmux/core'
import type { ConversationTimelineReadInput, ConversationChangesInput, ConversationWatchInput, ConversationViewReleaseInput, ConversationWatchOpening } from '@agentmux/core/conversation'
import { CONVERSATION_READ_EVENT, type ConversationReadSource } from '../shared/conversation-read'
import { sessionInputOperationResult } from '../shared/session-input-result'
import { SessionHistoryReadOwners } from './session-history-read'

type Reader = Pick<AgentMuxRpcClient, 'call' | 'subscribe'> & { dispose?(): Promise<void> }
type Ports = {
  handle<T extends unknown[], R>(channel: string, listener: (event: IpcMainInvokeEvent, ...values: T) => R | Promise<R>): void
  connect(): Promise<Reader>
  connectSource?(source: ConversationReadSource, signal?: AbortSignal): Promise<Reader>
}

/** Sender trust and resource lifetime only; every read uses the original public service. */
export function registerConversationReadIpc(ports: Ports) {
  const reads = new SessionHistoryReadOwners()
  function connect(source: unknown, input: { hostId: string }, signal?: AbortSignal) {
    if (source === undefined) return ports.connect()
    if (!source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).length !== 2 ||
        !('hostId' in source) || typeof source.hostId !== 'string' || !source.hostId.trim() || /[\0\r\n]/u.test(source.hostId) ||
        !('expectedRuntimeId' in source) || typeof source.expectedRuntimeId !== 'string' || !source.expectedRuntimeId.trim() ||
        /[\0\r\n]/u.test(source.expectedRuntimeId) || input?.hostId !== 'local')
      throw new AgentMuxError('Select the exact original Core and its local Session namespace.', 'INVALID_CONTROL_REQUEST')
    if (!ports.connectSource) throw new AgentMuxError('The original conversation source is unavailable.', 'CONTROL_UNAVAILABLE')
    return ports.connectSource({ hostId: source.hostId, expectedRuntimeId: source.expectedRuntimeId }, signal)
  }
  const invoke = async <M extends 'agent.conversation.inspect' | 'agent.conversation.changes' | 'agent.conversation.release'>(
    method: M, input: import('@agentmux/core').AgentMuxRpcParams<M>, source: unknown, signal?: AbortSignal) => {
    const client = await connect(source, input, signal)
    try { return await client.call(method, input, signal ? { signal } : {}) }
    finally { await client.dispose?.() }
  }
  ports.handle('conversation:inspect', (event, token: string, input: ConversationTimelineReadInput, source: unknown) => {
    return sessionInputOperationResult(() => reads.read(event.sender, token, signal => invoke('agent.conversation.inspect', input, source, signal)))
  })
  ports.handle('conversation:changes', (event, token: string, input: ConversationChangesInput, source: unknown) => {
    return sessionInputOperationResult(() => reads.read(event.sender, token, signal => invoke('agent.conversation.changes', input, source, signal)))
  })
  ports.handle('conversation:release', (_event, input: ConversationViewReleaseInput, source: unknown) => {
    return sessionInputOperationResult(() => invoke('agent.conversation.release', input, source))
  })
  ports.handle('conversation:cancel', (event, token: string) => { reads.cancel(event.sender.id, token)
  })
  ports.handle('conversation:watch', (event, token: string, input: ConversationWatchInput, source: unknown) => {
    return sessionInputOperationResult(() => new Promise<ConversationWatchOpening>((resolve, reject) => {
      let opened = false
      void reads.read(event.sender, token, async signal => {
        const client = await connect(source, input, signal)
        try {
          signal.throwIfAborted()
          await new Promise<void>((ended, failed) => {
            const abort = () => failed(signal.reason)
            signal.addEventListener('abort', abort, { once: true })
            void client.subscribe('agent.conversation.watch', input, { signal,
              onInitial: value => { if (!signal.aborted) { opened = true; resolve(value) } },
              onEvent: value => {
                if (!signal.aborted && !event.sender.isDestroyed() && value.type === 'snapshot') event.sender.send(CONVERSATION_READ_EVENT, { token, observation: value.data })
              },
              onEnd: error => {
                signal.removeEventListener('abort', abort)
                if (signal.aborted) return
                if (!opened) reject(error ?? new Error('The original conversation observation ended before opening.'))
                ended()
                if (!event.sender.isDestroyed()) event.sender.send(CONVERSATION_READ_EVENT, { token, ended: true, ...(error ? { message: error.message } : {}) })
              }
            }).catch(error => { signal.removeEventListener('abort', abort); failed(error) })
          })
        } finally { await client.dispose?.() }
      }).catch(reject)
    }))
  })
  return { dispose: () => reads.dispose() }
}
