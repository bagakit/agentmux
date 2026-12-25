import { AgentMuxError } from './errors.js'
import { randomClientRequestId } from './client-request-id.js'
import type { AgentMuxHostedInvocation, AgentMuxRuntimeFence } from './hosted-client-contract.js'
import { AgentMuxHostedTransferReader, decodeHostedValue, hostedInvocationRequest } from './hosted-value.js'
import { observeRead } from './observation-read.js'
import type { AgentMuxRpcClient, AgentMuxRpcSubscription } from './public-rpc-client.js'
import { rpcRecord, rpcString } from './rpc-data.js'
import type { AgentSessionHistoryDescriptor, AgentSessionHistoryObservation, AgentSessionHistoryObservationOptions,
  AgentSessionHistoryPage, AgentSessionHistoryPageOptions, AgentSessionHistorySource, AgentSessionHistorySourcesOptions,
  AgentTimelineSnapshot } from './types.js'

type Page = Pick<AgentSessionHistoryPageOptions, 'cursor' | 'limit' | 'nativeSource' | 'refreshNativeSource' | 'signal'>
type Watch = Pick<AgentSessionHistoryObservationOptions, 'nativeSource' | 'signal'>
type Read = Extract<AgentMuxHostedInvocation, { method: 'sessionHistorySources' | 'sessionHistoryPage' | 'sessionTimeline' }>
type Connection = { rpc: Pick<AgentMuxRpcClient, 'call' | 'subscribe'>; fence: AgentMuxRuntimeFence; closed?: AbortSignal }

function invalid(): never {
  throw new AgentMuxError('The original history reader received an inconsistent Session or native source.', 'CONTROL_PROTOCOL_ERROR')
}
function name(value: unknown): value is string { return typeof value === 'string' && !!value }
function native(value: unknown): value is AgentSessionHistorySource {
  const source = rpcRecord(value, ['providerId', 'nativeSessionId'], 'CONTROL_PROTOCOL_ERROR')
  return name(source.providerId) && name(source.nativeSessionId)
}
function query(valid: boolean) {
  if (!valid) throw new AgentMuxError('Use the original history selector and read position.', 'INVALID_AGENT_SESSION_HISTORY_OPTIONS')
}

/** The directory orders IDs by UTF-8 bytes. For valid Unicode this is code point order. */
function later(id: string, after: string) {
  for (let i = 0; i < after.length;) {
    const left = id.codePointAt(i), right = after.codePointAt(i)!
    if (left === undefined) return false
    if (left !== right) return left > right
    i += right > 0xffff ? 2 : 1
  }
  return id.length > after.length
}

/** Borrow an already admitted connection. Every read keeps the same device and
 * instance. No directory bootstrap, control discovery, or subscription retry. */
export async function connectHostedHistoryReader({ rpc, fence, closed: retired }: Connection) {
  const lifetime = new AbortController()
  const activeReader = retired ? AbortSignal.any([retired, lifetime.signal]) : lifetime.signal
  const owner = { runtimeId: rpcString(fence.runtimeId, 'Runtime'), ownerInstanceId: rpcString(fence.ownerInstanceId, 'Runtime instance') }
  function signalFor(signal?: AbortSignal) {
    const active = signal ? AbortSignal.any([activeReader, signal]) : activeReader
    active.throwIfAborted()
    if (owner.runtimeId !== fence.runtimeId || owner.ownerInstanceId !== fence.ownerInstanceId)
      throw new AgentMuxError('The original history owner changed.', 'RUNTIME_OWNER_MISMATCH')
    return active
  }
  async function read(invocation: Read, cancellation?: AbortSignal) {
    const signal = signalFor(cancellation)
    const result = await observeRead(rpc.call('runtime.invoke', hostedInvocationRequest(owner, invocation), { runtimeFence: fence, signal }), signal)
    signal.throwIfAborted()
    return decodeHostedValue(result.value)
  }
  async function sessionHistorySources(options: AgentSessionHistorySourcesOptions = {}): Promise<AgentSessionHistoryDescriptor[]> {
    rpcRecord(options, ['signal', 'agentSessionId', 'limit', 'afterAgentSessionId', 'checkOriginalSession'])
    const { signal, ...scope } = options
    const { agentSessionId, limit, afterAgentSessionId, checkOriginalSession } = scope
    if (agentSessionId !== undefined) rpcString(agentSessionId, 'Session')
    if (afterAgentSessionId !== undefined) rpcString(afterAgentSessionId, 'Session position')
    query((limit === undefined ? afterAgentSessionId === undefined : Number.isSafeInteger(limit) && limit > 0 && agentSessionId === undefined) &&
      (checkOriginalSession === undefined || checkOriginalSession === true && (agentSessionId !== undefined || limit !== undefined)))
    const sources = await read({ method: 'sessionHistorySources', args: [scope] }, signal)
    if (!Array.isArray(sources) || agentSessionId && sources.length > 1 || limit && sources.length > limit) invalid()
    let previous = afterAgentSessionId ?? ''
    for (const source of sources) {
      if (!name(source?.hostId) || !name(source.agentSessionId) || !['active', 'retired', 'deleted'].includes(source.state) ||
        agentSessionId && source.agentSessionId !== agentSessionId || limit && !later(source.agentSessionId, previous)) invalid()
      previous = source.agentSessionId
    }
    return sources
  }
  async function sessionTimeline(agentSessionId: string): Promise<AgentTimelineSnapshot> {
    const timeline = await read({ method: 'sessionTimeline', args: [rpcString(agentSessionId, 'Session')] }) as AgentTimelineSnapshot
    if (timeline?.agentSessionId !== agentSessionId || !name(timeline.sourceHostId) || !Array.isArray(timeline.items) ||
      timeline.items.some(item => item?.agentSessionId !== agentSessionId)) invalid()
    return timeline
  }
  async function sessionHistoryPage(agentSessionId: string, options: Page = {}): Promise<AgentSessionHistoryPage> {
    rpcRecord(options, ['signal', 'limit', 'cursor', 'nativeSource', 'refreshNativeSource'])
    const { signal, ...input } = options
    query((input.cursor === undefined || name(input.cursor) && input.cursor.length <= 16_384) &&
      (input.limit === undefined || Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 100) &&
      (input.nativeSource === undefined || input.nativeSource === 'previous') &&
      (input.refreshNativeSource === undefined || input.refreshNativeSource === false ||
        input.refreshNativeSource === true && input.cursor === undefined && input.nativeSource === undefined))
    const page = await read({ method: 'sessionHistoryPage', args: [rpcString(agentSessionId, 'Session'), input] }, signal) as AgentSessionHistoryPage
    if (page?.agentSessionId !== agentSessionId || !name(page.sourceHostId) || !native(page.source) ||
      !Array.isArray(page.items) || page.nextCursor !== null && !name(page.nextCursor)) invalid()
    return page
  }
  async function observeSessionHistory(agentSessionId: string, listener: (event: AgentSessionHistoryObservation) => void, options: Watch = {}) {
    rpcRecord(options, ['signal', 'nativeSource'])
    const { signal: cancellation, ...input } = options
    query(input.nativeSource === undefined || input.nativeSource === 'previous')
    rpcString(agentSessionId, 'Session')
    const closed = new AbortController()
    const signal = AbortSignal.any([signalFor(cancellation), closed.signal])
    const transfer = new AgentMuxHostedTransferReader()
    let source: AgentSessionHistorySource | undefined
    let lease: AgentMuxRpcSubscription | undefined
    const dispose = () => closed.abort()
    function notify(observation: AgentSessionHistoryObservation) {
      try { listener(observation) } catch { /* A consumer callback cannot control an original watch. */ }
    }
    function end(error?: Error) {
      if (signal.aborted) return
      if (source) notify({ kind: 'unavailable', agentSessionId, source,
        code: error instanceof AgentMuxError ? error.code : 'AGENT_SESSION_HISTORY_CONNECTION_UNCONFIRMED',
        message: error?.message ?? 'The original history observation ended. Reopen this Session to observe its source.' })
      dispose()
    }
    const release = () => {
      dispose()
      void lease?.dispose().catch(() => {})
    }
    signal.addEventListener('abort', release, { once: true })
    try {
      const pending = rpc.subscribe('runtime.history-watch', { consumerId: randomClientRequestId(), fence: owner, agentSessionId, options: input }, {
        signal, runtimeFence: fence,
        onInitial(opening) {
          if (signal.aborted) return
          if (source || opening.owner.runtimeId !== owner.runtimeId || opening.owner.ownerInstanceId !== owner.ownerInstanceId || !native(opening.source)) invalid()
          source = { ...opening.source }
        },
        onEvent(event) {
          if (signal.aborted) return
          if (event.type === 'error') return end(new AgentMuxError(event.error.message, event.error.code))
          if (event.type !== 'snapshot') return
          try {
            const data = transfer.accept(event.data)
            if (data === undefined) return
            const frame = rpcRecord(data, undefined, 'CONTROL_PROTOCOL_ERROR')
            // Hosted readers transfer their initial cut separately from the source receipt.
            if (frame.kind === 'initial') return
            const value = frame.observation as AgentSessionHistoryObservation
            if (!source || frame.kind !== 'history' || value?.agentSessionId !== agentSessionId ||
              (value.kind === 'unavailable' ? !name(value.code) || !name(value.message) : value.kind !== 'invalidated' || !value.source) ||
              value.source && (!native(value.source) || source.providerId !== value.source.providerId || source.nativeSessionId !== value.source.nativeSessionId)) invalid()
            notify(value)
            if (value.kind === 'unavailable' && value.code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED') dispose()
          } catch (error) { end(error as Error) }
        },
        onEnd: end
      }).then(subscription => {
        lease = subscription
        if (signal.aborted) release()
      })
      await observeRead(pending, signal)
      signal.throwIfAborted()
      if (!source) invalid()
      return { source: { ...source }, closed: closed.signal, dispose }
    } catch (error) { dispose(); throw error }
  }
  return { sessionHistorySources, sessionTimeline, sessionHistoryPage, observeSessionHistory, dispose: async () => lifetime.abort() }
}
