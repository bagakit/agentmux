import { noteInterruptedOwnerRead, promptOpening, type PromptOpening } from './hosted-prompt-opening.js'
import { parseAppearanceObservation } from './public-rpc-settings-observation.js'
import { connectHostedAgentMux, type AgentMuxHostedBootstrap, type AgentMuxHostedInvocation,
  type AgentMuxHostedRpcPort, type AgentMuxHostedOutputRpcPort, type AgentMuxHostedSubscription } from './hosted.js'
import type { AgentMuxHostedSessionProjection } from './hosted-session-summary.js'
import type { AgentMuxHostedClient } from './hosted-client-contract.js'
import { AgentMuxError, AgentMuxRpcError, parseRpcRequest, parseRpcResponse, rpcRecord,
  rpcResponseError } from './public-rpc-http.js'
import type { AgentMuxRpcMethod, AgentMuxRpcParams, AgentMuxRpcResult, AgentMuxRpcStreamMethod, AgentMuxRpcStreamParams, AgentMuxRpcStreamInitial, AgentMuxRpcStreamEvent } from './public-rpc.js'
import type { AgentMuxRpcSubscriptionOptions, AgentMuxRpcSubscription } from './public-rpc-client.js'
import type { AgentMuxRpcCallContext } from './public-rpc-service.js'
import { randomClientRequestId } from './client-request-id.js'
import { assertSpaceTitlePreview } from './space-title-preview.js'
import { parseAgentMuxRpcDeviceResult } from './public-rpc-device.js'
import { parseConnectionOffer } from '@agentmux/relay/offer'
import type { KeyPair } from '@agentmux/relay/e2ee'
import { createHostedRelayRoutes, HOSTED_RELAY_REPLY_MS, type HostedRelayReader, type HostedRelayRouteOptions } from './relay-hosted-routes.js'
import type { ConnectionFailure } from './remote-transport-observation.js'

type RuntimeSubscription = Parameters<AgentMuxHostedRpcPort['subscribe']>
type OutputSubscription = Parameters<AgentMuxHostedOutputRpcPort['subscribe']>
type Handlers = {
  onInitial(value: unknown): void; onEvent(value: unknown): void
  onEnd?(error?: Error): void; signal?: AbortSignal
}
const protocol = () => new AgentMuxError('The original Host RPC observation is unconfirmed.', 'CONTROL_PROTOCOL_ERROR')
const cancelled = () => new AgentMuxError('This device consumer request was cancelled.', 'CONTROL_CANCELLED')

/** Only request correlation and consumer leases; the public leaf owns HTTP, JSON and SSE. */
export class HostedRelayRpcPort implements AgentMuxHostedRpcPort {
  private readonly pending = new Set<() => void>()
  private closed = false
  private readonly routes: ReturnType<typeof createHostedRelayRoutes>
  private readonly hostId: string
  constructor(options: HostedRelayRouteOptions, routes?: ReturnType<typeof createHostedRelayRoutes>) {
    const offer = parseConnectionOffer(options.offer)
    this.hostId = offer.serverId
    this.routes = routes ?? createHostedRelayRoutes({ ...options, offer })
  }
  pinRuntime(runtimeId: string): void { this.routes.pinRuntime(runtimeId) }
  refreshDescription(): void { this.routes.refreshDescription() }
  recheckReader() { return this.routes.recheckReader() }
  async hello(name: string): Promise<void> {
    const { value } = await this.exchange('device.hello', { name })
    const result = parseAgentMuxRpcDeviceResult('device.hello', value, { name })
    // The public description supplies routing. The original encrypted reply confirms its subject.
    if (result.hostId !== this.hostId) throw protocol()
  }

  private exchange(method: string, params: object, handlers?: Handlers,
    context: Pick<AgentMuxRpcCallContext, 'signal' | 'runtimeFence'> & PromptOpening = {}): Promise<{
    value: unknown; subscription: AgentMuxHostedSubscription
  }> {
    const { signal, runtimeFence } = context
    if (this.closed || signal?.aborted) return Promise.reject(cancelled())
    const body = rpcRecord(params)
    if (Object.hasOwn(body, 'caller') || Object.hasOwn(body, 'runtimeFence')) return Promise.reject(new AgentMuxError('RPC caller and owner fence are transport metadata, not business input.', 'INVALID_CONTROL_REQUEST'))
    const id = randomClientRequestId(), controller = new AbortController()
    const reportOpening = method === 'runtime.events'
    let openingReader: Promise<HostedRelayReader>, reader: HostedRelayReader | undefined
    let ended = false, admitted = false, responseSeen = false
    let subscriptionId: string | undefined, sequence = 0
    const noteInitialProgress = () => {
      if (reader) reader.noteWorkfaceProgress?.()
      else void openingReader.then(value => value.noteWorkfaceProgress?.(), () => {})
    }
    return new Promise((resolve, reject) => {
      const finish = (error?: Error) => {
        if (ended) return
        ended = true; clearTimeout(deadline); signal?.removeEventListener('abort', abort)
        this.pending.delete(abort); controller.abort(); void reader?.dispose().catch(() => {})
        if (!responseSeen && method === 'runtime.owner.identity' && !runtimeFence)
          noteInterruptedOwnerRead(params, () => !this.closed && !signal?.aborted)
        if (!admitted) reject(error ?? protocol())
        else handlers?.onEnd?.(error)
      }
      const abort = () => finish(cancelled())
      const deadline = setTimeout(() => finish(new AgentMuxError(
        'The Host reply is unconfirmed. Inspect the original operation before another explicit write; it is not resent.', 'CONTROL_TIMEOUT')), HOSTED_RELAY_REPLY_MS)
      const receive = (frame: unknown) => {
        if (ended) return
        try {
          if (!admitted) {
            responseSeen = true
            const response = parseRpcResponse(frame)
            if (response.id !== id) throw protocol()
            const error = rpcResponseError(response); if (error) throw error
            if (handlers) {
              const opening = rpcRecord(response.result, ['subscriptionId', 'method', 'initial'], 'CONTROL_PROTOCOL_ERROR')
              if (typeof opening.subscriptionId !== 'string' || !opening.subscriptionId || opening.method !== method
                || !Object.hasOwn(opening, 'initial')) throw protocol()
              subscriptionId = opening.subscriptionId
              handlers.onInitial(opening.initial)
              if (ended) return
              if (reportOpening) noteInitialProgress()
            }
            admitted = true; clearTimeout(deadline)
            resolve({ value: response.result, subscription: {
              dispose: async () => { finish(); await reader?.dispose() },
              ...(reportOpening ? { noteInitialProgress, confirmInitialObservation: async () => { (await openingReader).confirmWorkface?.() } } : {}),
            } })
            if (!handlers) finish()
            return
          }
          if (!handlers) throw protocol()
          const notification = parseRpcRequest(frame)
          if (notification.id !== undefined || notification.method !== 'system.subscription.event') throw protocol()
          const event = rpcRecord(notification.params, ['subscriptionId', 'method', 'sequence', 'event'], 'CONTROL_PROTOCOL_ERROR')
          if (event.subscriptionId !== subscriptionId || event.method !== method || event.sequence !== sequence + 1
            || !Object.hasOwn(event, 'event')) throw protocol()
          sequence++
          // Business values remain in their original public form. The SDK is their single consumer.
          handlers.onEvent(event.event)
          const state = rpcRecord(event.event, undefined, 'CONTROL_PROTOCOL_ERROR')
          if (state.type === 'end') finish()
          if (state.type === 'error') {
            const failure = rpcRecord(state.error, undefined, 'CONTROL_PROTOCOL_ERROR')
            throw new AgentMuxRpcError(typeof failure.message === 'string' ? failure.message : 'Host observation failed.',
              typeof failure.code === 'string' ? failure.code : 'CONTROL_PROTOCOL_ERROR', -32000,
              failure.details, failure.candidates, typeof failure.detail === 'string' ? failure.detail : undefined)
          }
        } catch (error) {
          const failure = error instanceof Error ? error : protocol()
          finish(failure)
          if (reportOpening) return failure
        }
      }
      this.pending.add(abort); signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) { abort(); return }
      openingReader = this.routes.open(
      { jsonrpc: '2.0', id, method, params: { ...body, ...(runtimeFence ? { runtimeFence } : {}) } }, receive, finish, controller.signal, Boolean(handlers), context[promptOpening])
      void openingReader.then(value => { reader = value; if (ended) return value.dispose() })
        .catch(error => finish(error instanceof Error ? error : protocol()))
    })
  }

  call(method: 'runtime.bootstrap', params: { consumerId: string; sessions?: AgentMuxHostedSessionProjection }): Promise<AgentMuxHostedBootstrap>
  call(method: 'runtime.invoke', params: { consumerId: string; invocation: AgentMuxHostedInvocation }, options?: { signal?: AbortSignal }): Promise<{ value: unknown }>
  call(method: 'runtime.release-consumer', params: { consumerId: string }): Promise<{ released: boolean }>
  async call(method: string, params: object, options?: { signal?: AbortSignal }): Promise<never> {
    return (await this.exchange(method, params, undefined, options)).value as never
  }

  subscribe(...args: OutputSubscription): Promise<AgentMuxHostedSubscription>
  subscribe(...args: RuntimeSubscription): Promise<AgentMuxHostedSubscription>
  async subscribe(...[method, params, handlers]: OutputSubscription | RuntimeSubscription): Promise<AgentMuxHostedSubscription> {
    const value = await this.exchange(method, params, {
      onInitial: value => handlers.onInitial(value as never), onEvent: value => handlers.onEvent(value as never),
      ...(handlers.onEnd ? { onEnd: handlers.onEnd } : {}), ...(handlers.signal ? { signal: handlers.signal } : {})
    }, { ...(handlers.signal ? { signal: handlers.signal } : {}) })
    return value.subscription
  }
  async subscribePublic<M extends AgentMuxRpcStreamMethod>(method: M, params: AgentMuxRpcStreamParams<M>,
    handlers: AgentMuxRpcSubscriptionOptions<M>): Promise<AgentMuxRpcSubscription> {
    let previous: Pick<import('./public-rpc-settings-observation.js').AgentMuxAppearanceObservation, 'sourceId' | 'revision'> | undefined
    const opened = await this.exchange(method, params, {
      onInitial: value => {
        let initial = value
        if (method === 'settings.appearance.watch') {
          const source = rpcRecord(value, ['observation'], 'CONTROL_PROTOCOL_ERROR')
          const observation = parseAppearanceObservation(source.observation)
          previous = { sourceId: observation.sourceId, revision: observation.revision }
          initial = { observation }
        }
        handlers.onInitial(initial as AgentMuxRpcStreamInitial<M>)
      },
      onEvent: value => {
        let event = value
        if (method === 'settings.appearance.watch') {
          const source = rpcRecord(value, undefined, 'CONTROL_PROTOCOL_ERROR')
          if (source.type === 'snapshot') {
            rpcRecord(source, ['type', 'data'], 'CONTROL_PROTOCOL_ERROR')
            const observation = parseAppearanceObservation(source.data, previous)
            previous = { sourceId: observation.sourceId, revision: observation.revision }
            event = { type: 'snapshot', data: observation }
          } else if (source.type === 'end') {
            rpcRecord(source, ['type', 'data'], 'CONTROL_PROTOCOL_ERROR')
          } else if (source.type === 'error') {
            rpcRecord(source, ['type', 'error'], 'CONTROL_PROTOCOL_ERROR')
            const failure = rpcRecord(source.error, ['code', 'message', 'detail', 'details', 'candidates', 'controlFailure', 'logId', 'evidence'], 'CONTROL_PROTOCOL_ERROR')
            if (typeof failure.code !== 'string' || !failure.code || typeof failure.message !== 'string' ||
              failure.detail !== undefined && typeof failure.detail !== 'string') throw protocol()
          } else throw protocol()
        }
        handlers.onEvent(event as AgentMuxRpcStreamEvent<M>)
      },
      ...(handlers.onEnd ? { onEnd: handlers.onEnd } : {}), ...(handlers.signal ? { signal: handlers.signal } : {})
    }, { ...(handlers.signal ? { signal: handlers.signal } : {}) })
    const envelope = rpcRecord(opened.value, ['subscriptionId', 'method', 'initial'], 'CONTROL_PROTOCOL_ERROR')
    return { subscriptionId: envelope.subscriptionId as string, dispose: () => opened.subscription.dispose() }
  }
  async forward<M extends AgentMuxRpcMethod>(method: M, params: AgentMuxRpcParams<M>, context?: AgentMuxRpcCallContext): Promise<AgentMuxRpcResult<M>> {
    const result = (await this.exchange(method, params, undefined, context)).value
    if (method === 'space.ls' && (params as AgentMuxRpcParams<'space.ls'>).presentation === 'titles') assertSpaceTitlePreview(result)
    return result as AgentMuxRpcResult<M>
  }
  dispose(): void {
    if (this.closed) return
    this.closed = true
    const errors: unknown[] = []
    for (const abort of [...this.pending]) {
      try { abort() } catch (error) { errors.push(error) }
    }
    try { this.routes.dispose() } catch (error) { errors.push(error) }
    if (errors.length === 1) throw errors[0]
    if (errors.length) throw new AggregateError(errors, 'Hosted Relay readers reported errors during release.')
  }
}

type RelayHostedConnection<P extends AgentMuxHostedSessionProjection> = HostedRelayRouteOptions & {
  signal: AbortSignal; sessions?: P; expectedRuntimeId?: string
}

export async function connectRelayHostedClient<P extends AgentMuxHostedSessionProjection = 'full'>(
  options: RelayHostedConnection<P> & { name?: string; waitForReady?: boolean }
) {
  return (await openRelayHostedClient(options)).client
}

/** Open one new Hosted workface using an already paired key and saved offers. */
export async function openRelayHostedWorkface<P extends AgentMuxHostedSessionProjection = 'full'>(
  options: RelayHostedConnection<P> & {
    keyPair: KeyPair; savedOffers?: readonly import('@agentmux/relay/offer').ConnectionOffer[]
    observeOpeningFailures?: (failures: ConnectionFailure<number>[]) => void
  }
) {
  const offer = parseConnectionOffer(options.offer)
  const savedRelays = options.savedOffers?.map(value => {
    const saved = parseConnectionOffer(value)
    if (saved.serverId !== offer.serverId || saved.daemonPublicKeyB64 !== offer.daemonPublicKeyB64 || saved.originPeerId !== offer.originPeerId) {
      throw new AgentMuxError('The saved offers belong to different original devices.', 'RUNTIME_OWNER_MISMATCH')
    }
    return saved.relay
  })
  const routes = createHostedRelayRoutes({ ...options, offer }, options.observeOpeningFailures, savedRelays)
  const opened = await openRelayHostedClient({ ...options, offer }, routes)
  return { ...opened, failures: routes.takeOpeningFailures(), currentRelay: routes.workfaceRelay, readCurrentWorkface: routes.readCurrentWorkface }
}

async function openRelayHostedClient<P extends AgentMuxHostedSessionProjection>(
  options: RelayHostedConnection<P> & { name?: string; waitForReady?: boolean },
  opening?: ReturnType<typeof createHostedRelayRoutes>
) {
  const rpc = new HostedRelayRpcPort(options, opening)
  let client: AgentMuxHostedClient<P> | undefined
  const abort = () => rpc.dispose()
  options.signal.addEventListener('abort', abort, { once: true })
  try {
    options.signal.throwIfAborted()
    const expectedRuntimeId = await opening?.preflightWorkface(options.expectedRuntimeId, options.signal) ?? options.expectedRuntimeId
    // Selection uses read-only workface admission with the existing credential.
    if (!opening && options.name !== undefined) await rpc.hello(options.name)
    if (opening && expectedRuntimeId !== undefined) rpc.pinRuntime(expectedRuntimeId)
    client = await connectHostedAgentMux({ rpc, ...(opening ? { connectOnDemand: true } : {}), ...(options.sessions === undefined ? {} : { sessions: options.sessions }), ...(options.waitForReady === undefined ? {} : { waitForReady: options.waitForReady }),
      ...(expectedRuntimeId === undefined ? {} : { expectedRuntimeId }), forwardRpc: (method, params, context) => rpc.forward(method, params, context),
      subscribeRpc: (method, params, handlers) => rpc.subscribePublic(method, params, handlers),
      recheckRelayReader: () => rpc.recheckReader() })
    const dispose = client.dispose.bind(client)
    client.dispose = async () => {
      const errors: unknown[] = []
      try { await dispose() } catch (error) { errors.push(error) }
      try { rpc.dispose() } catch (error) { errors.push(error) }
      if (errors.length === 1) throw errors[0]
      if (errors.length) throw new AggregateError(errors, 'Hosted client release reported errors.')
    }
    if (opening) {
      // Route admission or handover can continue this opening on the same consumer.
      for (;;) {
        try { await client.connect(); break }
        catch (error) { if (!await opening.advanceWorkfaceOpening(options.signal)) throw error }
      }
    }
    const owner = options.waitForReady === false ? await client.readRuntimeOwnerIdentity({ signal: options.signal }) : client.runtimeOwnerIdentity()
    if (owner) {
      rpc.pinRuntime(owner.runtimeId)
      rpc.refreshDescription()
    }
    if (options.signal.aborted) { await client.dispose(); throw cancelled() }
    const relay = opening ? opening.workfaceRelay() : options.offer.relay
    if (!relay) throw new AgentMuxError('The original workface reader ended during opening.', 'CONTROL_UNAVAILABLE')
    return { client, relay }
  } catch (error) {
    const errors: unknown[] = [error]
    try { await client?.dispose() } catch (cleanup) { errors.push(cleanup) }
    try { rpc.dispose() } catch (cleanup) { errors.push(cleanup) }
    if (errors.length > 1) throw new AggregateError(errors, 'Hosted Relay admission failed and consumer cleanup was incomplete.')
    throw error
  }
  finally { options.signal.removeEventListener('abort', abort) }
}

export { randomClientRequestId } from './client-request-id.js'
