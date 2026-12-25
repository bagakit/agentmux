import type { IpcMainInvokeEvent } from 'electron'
import { AgentMuxError, type AgentMuxRpcClient } from '@agentmux/core'
import { parseConversationTimelineReadInput, parseConversationChangesInput, parseConversationViewReleaseInput, parseConversationWatchInput } from '@agentmux/core/conversation'
import type { ConversationTimelineReadInput, ConversationChangesInput, ConversationViewReleaseInput, ConversationWatchOpening } from '@agentmux/core/conversation'
import { CONVERSATION_READ_EVENT, type ConversationReadSource } from '../shared/conversation-read'
import { sessionInputOperationResult } from '../shared/session-input-result'
import { SessionHistoryReadOwners } from './session-history-read'
import { configuredConversationReaders } from './configured-conversation.js'
import type { RuntimeController } from './runtime-controller.js'

type Reader = Pick<AgentMuxRpcClient, 'call' | 'subscribe'> & { dispose?(): Promise<void> }
type Request =
  | { method: 'agent.conversation.inspect'; input: ConversationTimelineReadInput }
  | { method: 'agent.conversation.changes'; input: ConversationChangesInput }
  | { method: 'agent.conversation.release'; input: ConversationViewReleaseInput }
type Ports = {
  handle<T extends unknown[], R>(channel: string, listener: (event: IpcMainInvokeEvent, ...values: T) => R | Promise<R>): void
  connect(): Promise<Reader>
  connectConfigured?: RuntimeController['connectConfiguredConversation']
  connectSource?(source: ConversationReadSource, signal?: AbortSignal): Promise<Reader>
}

/** Sender trust and resource lifetime only; every read uses the original public service. */
export function registerConversationReadIpc(ports: Ports) {
  const reads = new SessionHistoryReadOwners()
  const configured = configuredConversationReaders(ports.connectConfigured)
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
  const invoke = async (sender: IpcMainInvokeEvent['sender'], { method, input }: Request, source: unknown, signal?: AbortSignal) => {
    const loan = source === undefined ? await configured.borrow(sender, input, signal) : undefined
    if (loan) {
      try { return method === 'agent.conversation.release'
        ? await loan.reader.release(input) : await loan.reader.read(input, signal) }
      finally { loan.done() }
    }
    const client = await connect(source, input, signal)
    try { return await client.call(method, input, signal ? { signal } : {}) }
    finally { await client.dispose?.() }
  }
  ports.handle('conversation:inspect', (event, token: string, value: unknown, source: unknown) => {
    return sessionInputOperationResult(() => reads.read(event.sender, token, signal => invoke(event.sender,
      { method: 'agent.conversation.inspect', input: parseConversationTimelineReadInput(value) }, source, signal)))
  })
  ports.handle('conversation:changes', (event, token: string, value: unknown, source: unknown) => {
    return sessionInputOperationResult(() => reads.read(event.sender, token, signal => invoke(event.sender,
      { method: 'agent.conversation.changes', input: parseConversationChangesInput(value) }, source, signal)))
  })
  ports.handle('conversation:release', (event, value: unknown, source: unknown) => {
    return sessionInputOperationResult(() => invoke(event.sender,
      { method: 'agent.conversation.release', input: parseConversationViewReleaseInput(value) }, source))
  })
  ports.handle('conversation:cancel', (event, token: string) => { reads.cancel(event.sender.id, token)
  })
  ports.handle('conversation:watch', (event, token: string, value: unknown, source: unknown) => {
    return sessionInputOperationResult(() => new Promise<ConversationWatchOpening>((resolve, reject) => {
      let opened = false
      void reads.read(event.sender, token, async signal => {
        const input = parseConversationWatchInput(value)
        const loan = source === undefined ? await configured.borrow(event.sender, input, signal) : undefined
        const client = loan ? undefined : await connect(source, input, signal)
        try {
          signal.throwIfAborted()
          await new Promise<void>((ended, failed) => {
            const abort = () => failed(signal.reason)
            signal.addEventListener('abort', abort, { once: true })
            const handlers: import('@agentmux/core').AgentMuxRpcSubscriptionOptions<'agent.conversation.watch'> = { signal,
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
            }
            const subscription = loan ? loan.reader.watch(input, handlers) : client!.subscribe('agent.conversation.watch', input, handlers)
            void subscription.catch(error => { signal.removeEventListener('abort', abort); failed(error) })
          })
        } finally { loan?.done(); await client?.dispose?.() }
      }).catch(reject)
    }))
  })
  return { dispose: () => { reads.dispose(); configured.dispose() } }
}
