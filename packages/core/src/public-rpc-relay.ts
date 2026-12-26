import { dequal } from 'dequal'
import { relayOpeningFailure, type RetryOpening } from './hosted-prompt-opening.js'
import { createClientChannel, type EncryptedChannel, type Transport, type KeyPair } from '@agentmux/relay/e2ee'
import { buildRelayWebSocketUrl } from '@agentmux/relay/endpoint'
import { parseConnectionOffer, type ConnectionOffer } from '@agentmux/relay/offer'
import { AgentMuxError } from './errors.js'
import { randomClientRequestId } from './client-request-id.js'
import { AGENTMUX_RPC_MAX_MESSAGE_BYTES, encodeRpcFrame, parseRpcResponse, rpcEncode, rpcResponseError, type JSONRPCRequest } from './public-rpc-frame.js'

export { byteRevision as relayDeviceKeyFingerprint } from './byte-revision.js'

export type AgentMuxRpcRelayOptions = { offer: ConnectionOffer; keyPair?: KeyPair; createWebSocket?: (url: string) => WebSocket }
export type AgentMuxRpcRelayReader = { dispose(): Promise<void>; readStreamingOwner?(runtimeId: string, signal: AbortSignal): Promise<unknown> }
export type AgentMuxRpcRelayClient = {
  open(request: JSONRPCRequest, onFrame: (frame: unknown) => void, onEnd: (error?: Error) => void,
    signal: AbortSignal, stream: boolean, reuseOnly?: boolean, retry?: RetryOpening): Promise<AgentMuxRpcRelayReader>
  dispose(): void
}
type Lease = {
  request: JSONRPCRequest; encoded: string | ArrayBuffer; onFrame(frame: unknown): void; onEnd(error?: Error): void
  signal: AbortSignal; abort(): void; stream: boolean; responseSeen: boolean; complete: boolean; sent: boolean; released: boolean
  retire?: boolean
  probe?: { prefix: string; sent: number; settle?(frame: unknown, error?: unknown): void }
}
type Carrier = {
  socket: WebSocket; channel?: EncryptedChannel; ready: boolean; closed: boolean; lease?: Lease
  openingDeadline?: ReturnType<typeof setTimeout>
  sendRequest(): void
}
const PROMPT_HANDSHAKE_MS = 5_000
const OWNER_HANDSHAKE_MS = 10_000
function clearOpeningDeadline(carrier: Carrier): void {
  if (carrier.openingDeadline === undefined) return
  clearTimeout(carrier.openingDeadline)
  delete carrier.openingDeadline
}
const cancelled = () => new AgentMuxError('RPC reader was cancelled.', 'CONTROL_CANCELLED')
const failure = (error: unknown) => error instanceof Error ? error : new Error(String(error))

const adopt = Symbol('adopt Relay opening')
export type AgentMuxRelayOpening = {
  /** Release an unused handshake. Once adopted, the original client alone owns its readers. */
  dispose(): void
  [adopt](options: AgentMuxRpcRelayOptions): AgentMuxRpcRelayClient | undefined
}

/** Start only the encrypted transport. No public RPC, device registration or consumer exists yet. */
export function prepareAgentMuxRpcRelay(options: AgentMuxRpcRelayOptions & { keyPair: KeyPair }): AgentMuxRelayOpening {
  const offer = structuredClone(parseConnectionOffer(options.offer))
  const keyPair = structuredClone(options.keyPair)
  return oneTimeOpening({ ...options, offer, keyPair, client: relayClient({ ...options, offer, keyPair }, true) })
}

function oneTimeOpening(pending: (AgentMuxRpcRelayOptions & { client: AgentMuxRpcRelayClient }) | undefined): AgentMuxRelayOpening {
  function dispose() {
    const client = pending?.client
    pending = undefined
    client?.dispose()
  }
  return {
    dispose,
    [adopt](next) {
      if (!pending) return
      const { offer, keyPair, createWebSocket, client } = pending
      const target = next.offer
      if (createWebSocket !== next.createWebSocket || offer.serverId !== target.serverId ||
          offer.daemonPublicKeyB64 !== target.daemonPublicKeyB64 || offer.originPeerId !== target.originPeerId ||
          !dequal(offer.relay, target.relay) || !dequal(keyPair, next.keyPair)) {
        dispose()
        return
      }
      pending = undefined
      return client
    }
  }
}

export function createAgentMuxRpcRelayClient(options: AgentMuxRpcRelayOptions, opening?: AgentMuxRelayOpening): AgentMuxRpcRelayClient {
  const offer = parseConnectionOffer(options.offer)
  return opening?.[adopt]({ ...options, offer }) ?? relayClient({ ...options, offer }, false)
}

/** Each reader owns its connection. Only a released finite reply may leave one idle connection for this client. */
function relayClient(options: AgentMuxRpcRelayOptions, prepare: boolean): AgentMuxRpcRelayClient {
  const { offer } = options
  let preparing: Carrier | undefined
  const carriers = new Set<Carrier>()
  let idle: Carrier | undefined, disposed = false
  // Cleanup can share a busy finite channel after its exact reply. A stream,
  // an opening socket or a newly dialled connection cannot serve as one.
  const waiting = new Set<() => void>()
  let busyFinite = 0
  const wake = () => {
    if (idle) waiting.values().next().value?.()
    else if (disposed || !busyFinite) for (const resume of waiting) resume()
  }
  const detach = (carrier: Carrier) => {
    clearOpeningDeadline(carrier)
    const lease = carrier.lease
    if (lease?.sent && !lease.stream) busyFinite--
    delete carrier.lease
    return lease
  }
  const close = (carrier: Carrier, error?: Error) => {
    if (carrier.closed) return
    carrier.closed = true
    carriers.delete(carrier)
    if (idle === carrier) idle = undefined
    if (preparing === carrier) preparing = undefined
    const lease = detach(carrier)
    wake()
    lease?.probe?.settle?.(undefined, error ?? cancelled())
    lease?.signal.removeEventListener('abort', lease.abort)
    carrier.channel?.close(1000, 'Reader released')
    carrier.socket.close()
    if (lease && !lease.released) lease.onEnd(error)
  }
  const createCarrier = (): Carrier => {
    const socket = (options.createWebSocket ?? (url => new WebSocket(url)))(buildRelayWebSocketUrl({
      endpoint: offer.relay.endpoint, useTls: offer.relay.useTls, serverId: offer.serverId, role: 'client', ...(offer.originPeerId ? { originPeerId: offer.originPeerId } : {})
    }))
    socket.binaryType = 'arraybuffer'
    const carrier: Carrier = { socket, ready: false, closed: false, sendRequest: () => {
      const lease = carrier.lease
      if (carrier.closed || !carrier.ready || !carrier.channel || !lease || lease.sent) return
      if (lease.signal.aborted) { close(carrier, cancelled()); return }
      clearOpeningDeadline(carrier)
      lease.sent = true
      if (!lease.stream) busyFinite++
      void carrier.channel.send(lease.encoded).catch(error => close(carrier, failure(error)))
    } }
    carriers.add(carrier)
    const transport: Transport = {
      send: data => {
        if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 8 * 1024 * 1024) {
          throw new AgentMuxError('Relay output is unavailable; the operation is not replayed.', 'CONTROL_UNAVAILABLE')
        }
        socket.send(data)
      },
      close: (code, reason) => socket.close(code === 1000 || code && code >= 3000 && code <= 4999 ? code : 4001, reason),
      onmessage: null, onclose: null, onerror: null
    }
    socket.addEventListener('message', event => {
      if (carrier.closed) return
      if (typeof event.data !== 'string' && !(event.data instanceof ArrayBuffer)) {
        close(carrier, new AgentMuxError('Invalid Relay frame.', 'CONTROL_PROTOCOL_ERROR')); return
      }
      if ((typeof event.data === 'string' ? new TextEncoder().encode(event.data).byteLength : event.data.byteLength) > AGENTMUX_RPC_MAX_MESSAGE_BYTES * 2) {
        close(carrier, new AgentMuxError('Relay frame exceeds its budget.', 'CONTROL_PROTOCOL_ERROR')); return
      }
      transport.onmessage?.({ data: event.data, isBinary: typeof event.data !== 'string' })
    })
    socket.addEventListener('close', event => {
      // A lost connection says nothing about the Host's durable capability state.
      close(carrier, new AgentMuxError(`Relay disconnected (${event.code}); original Sessions retained.`, 'CONTROL_UNAVAILABLE'))
      transport.onclose?.(event.code, event.reason)
    })
    socket.addEventListener('error', () => close(carrier,
      new AgentMuxError('Relay connection is unavailable. Original Sessions retained.', 'CONTROL_UNAVAILABLE')))
    socket.addEventListener('open', () => {
      if (carrier.closed) return
      void createClientChannel(transport, offer.daemonPublicKeyB64, {
        onopen: () => { carrier.ready = true; carrier.sendRequest() },
        onmessage: data => {
          if (carrier.closed) return
          try {
            const lease = carrier.lease
            if (!lease || lease.complete) throw new AgentMuxError('Relay reply has no active reader.', 'CONTROL_PROTOCOL_ERROR')
            const frame: unknown = JSON.parse(typeof data === 'string' ? data : new TextDecoder('utf-8', { fatal: true }).decode(data))
            // The original client still validates business values and stream events.
            // Finite reuse additionally needs a complete, strict reply for this ID.
            if (!lease.sent) throw new AgentMuxError('Relay reply preceded its request.', 'CONTROL_PROTOCOL_ERROR')
            if (!lease.responseSeen) {
              const response = parseRpcResponse(frame)
              if (response.id !== lease.request.id) throw new AgentMuxError('RPC response ID does not match the request.', 'CONTROL_PROTOCOL_ERROR')
              // The encrypted refusal can arrive before the relay close. Never
              // lend the next reader a channel refused before dispatch.
              const error = rpcResponseError(response)
              lease.retire = error?.code === 'CONTROL_PERMISSION_DENIED' && error.controlFailure?.disposition === 'not_applied'
              lease.responseSeen = true
              lease.complete = !lease.stream
            }
            const probe = lease.probe
            if (probe && frame && typeof frame === 'object' && 'id' in frame && typeof frame.id === 'string' && frame.id.startsWith(probe.prefix)) {
              const suffix = frame.id.slice(probe.prefix.length), sequence = Number(suffix)
              if (Number.isSafeInteger(sequence) && String(sequence) === suffix && sequence > 0 && sequence <= probe.sent) {
                if (sequence === probe.sent) probe.settle?.(frame)
                return
              }
            }
            lease.onFrame(frame)
          } catch (error) { close(carrier, failure(error)) }
        },
        onclose: () => close(carrier, new AgentMuxError('Encrypted Relay connection ended. Original Sessions retained.', 'CONTROL_UNAVAILABLE')),
        onerror: error => close(carrier, error)
      }, options.keyPair).then(channel => {
        carrier.channel = channel
        if (carrier.closed) channel.close()
        else carrier.sendRequest()
      }).catch(error => close(carrier, failure(error)))
    })
    return carrier
  }
  // A gateway expects the first encrypted frame within 10 s. Use at most half
  // for speculative work, including time spent suspended before timers resume.
  const expires = prepare ? Date.now() + OWNER_HANDSHAKE_MS / 2 : 0
  if (prepare) {
    preparing = createCarrier()
    const unused = preparing
    unused.openingDeadline = setTimeout(() => close(unused), expires - Date.now())
  }
  return {
    async open(request, onFrame, onEnd, signal, stream, reuseOnly, retry) {
      if (disposed || signal.aborted) throw cancelled()
      const frame = encodeRpcFrame(request)
      const encoded = request.method === 'file.upload' ? frame.bytes : frame.text
      while (reuseOnly && (stream || idle?.socket.readyState !== WebSocket.OPEN)) {
        if (stream || !busyFinite) throw new AgentMuxError('The original Relay connection is unavailable. Cleanup is unconfirmed.', 'CONTROL_UNAVAILABLE')
        await new Promise<void>(resolve => {
          const resume = () => { waiting.delete(resume); signal.removeEventListener('abort', resume); resolve() }
          waiting.add(resume)
          signal.addEventListener('abort', resume, { once: true })
        })
        if (disposed || signal.aborted) { wake(); throw cancelled() }
      }
      // A speculative channel has never carried an operation. It cannot serve a reuse-only cleanup.
      if (preparing && (Date.now() >= expires || preparing.socket.readyState >= WebSocket.CLOSING)) close(preparing)
      let carrier = !reuseOnly && preparing ? preparing : !stream && idle ? idle : createCarrier()
      if (preparing === carrier) {
        clearOpeningDeadline(carrier)
        preparing = undefined
      }
      if (idle === carrier) idle = undefined
      const lease: Lease = { request, encoded, onFrame, onEnd, signal, stream, responseSeen: false, complete: false, sent: false, released: false,
        abort: () => { if (!lease.complete) close(carrier, cancelled()) } }
      const retryOpening = !stream && !reuseOnly ? retry : undefined
      const attach = () => {
        carrier.lease = lease
        // The owner read may inherit a half-open socket across a network
        // change. Release its slot even when no other ingress is available.
        // sendRequest clears the deadline before any request bytes leave.
        if (!carrier.ready && (retryOpening || request.method === 'runtime.owner.identity')) {
          const opening = carrier
          opening.openingDeadline = setTimeout(() => close(opening, new AgentMuxError(
            'Relay handshake timed out before dispatch.', 'CONTROL_UNAVAILABLE', undefined,
            { disposition: 'not_applied', confirmedInputBytes: null })), retryOpening ? PROMPT_HANDSHAKE_MS : OWNER_HANDSHAKE_MS)
        }
        signal.addEventListener('abort', lease.abort, { once: true })
        carrier.sendRequest()
        if (signal.aborted) lease.abort()
      }
      // Keep the original lease, encrypted peer, request and outer deadline.
      // Once channel.send starts even a failed send may have reached the Host.
      if (retryOpening) lease.onEnd = error => {
        if (lease.sent || lease.responseSeen || disposed || signal.aborted) return onEnd(error)
        void retryOpening(error).then(again => {
          if (lease.released) return
          if (disposed || signal.aborted) return onEnd(error)
          if (!again) return onEnd(relayOpeningFailure(request.method, retryOpening, error))
          carrier = createCarrier()
          attach()
        }).catch(cause => onEnd(failure(cause)))
      }
      attach()
      return {
        ...(stream && request.method === 'runtime.events' ? { readStreamingOwner: (runtimeId: string, signal: AbortSignal) => {
          const channel = carrier.channel
          if (signal.aborted || carrier.closed || carrier.lease !== lease || !lease.responseSeen || !channel) return Promise.reject(cancelled())
          // There is one current observer. The prefix and sequence recognize all
          // previously issued probe replies without keeping per-request state.
          const probe = lease.probe ??= { prefix: randomClientRequestId() + ':', sent: 0 }
          probe.settle?.(undefined, cancelled())
          const id = probe.prefix + ++probe.sent
          return new Promise<unknown>((resolve, reject) => {
            const abort = () => settle(undefined, signal.reason ?? cancelled())
            const settle = (frame: unknown, error?: unknown) => {
              if (probe.settle !== settle) return
              delete probe.settle
              signal.removeEventListener('abort', abort)
              if (error !== undefined) { reject(error); return }
              try {
                const response = parseRpcResponse(frame), failure = rpcResponseError(response)
                if (failure) reject(failure)
                else resolve(response.result)
              } catch (error) { reject(error) }
            }
            probe.settle = settle
            signal.addEventListener('abort', abort, { once: true })
            void channel.send(rpcEncode({ jsonrpc: '2.0', id, method: 'runtime.owner.identity', params: { expectedRuntimeId: runtimeId } }))
              .catch(error => settle(undefined, error))
          })
        } } : {}),
        dispose: async () => {
          if (lease.released) return
          lease.released = true
          signal.removeEventListener('abort', lease.abort)
          if (carrier.lease !== lease) return
          lease.probe?.settle?.(undefined, cancelled())
          detach(carrier)
          if (!disposed && !stream && lease.complete && !lease.retire && !carrier.closed && carrier.ready && carrier.socket.readyState === WebSocket.OPEN && !idle) { idle = carrier; wake() }
          else close(carrier)
        }
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      const errors: unknown[] = []
      for (const carrier of carriers) {
        try { close(carrier, cancelled()) } catch (error) { errors.push(error) }
      }
      if (errors.length === 1) throw errors[0]
      if (errors.length) throw new AggregateError(errors, 'Relay readers reported errors during release.')
    }
  }
}
