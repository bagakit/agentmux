import { generateKeyPair } from '@agentmux/relay/e2ee'
import { randomClientRequestId } from './client-request-id.js'
import { AgentMuxError } from './errors.js'
import { parseHostedRuntimeOwnerIdentity } from './hosted-value.js'
import { observeRead } from './observation-read.js'
import { parseRpcResponse, rpcRecord, rpcResponseError } from './public-rpc-http.js'
import { createAgentMuxRpcRelayClient, type AgentMuxRpcRelayClient, type AgentMuxRpcRelayOptions, type AgentMuxRpcRelayReader } from './public-rpc-relay.js'

async function confirmsRuntime(relay: AgentMuxRpcRelayClient, runtimeId: string, signal: AbortSignal): Promise<boolean> {
  const id = randomClientRequestId()
  let opening: Promise<AgentMuxRpcRelayReader> | undefined
  try {
    const frame = await new Promise<unknown>((resolve, reject) => {
      opening = relay.open({ jsonrpc: '2.0', id, method: 'runtime.owner.identity', params: { expectedRuntimeId: runtimeId } },
        resolve, error => reject(error ?? unavailable()), signal, false)
      void opening.catch(reject)
    })
    const response = parseRpcResponse(frame)
    if (response.id !== id || rpcResponseError(response)) return false
    const owner = parseHostedRuntimeOwnerIdentity(rpcRecord(response.result, ['owner'], 'CONTROL_PROTOCOL_ERROR').owner)
    return owner.runtimeId === runtimeId
  } catch {
    return false
  } finally {
    await opening?.then(reader => reader.dispose(), () => {})
  }
}

const unavailable = () => new AgentMuxError('No known Relay address currently confirms the original Runtime. The original Sessions are retained.', 'CONTROL_UNAVAILABLE')

/** Selects only a carrier. The Hosted client retains the consumer, leases and reconnect policy. */
export function createHostedRelayRoutes(options: AgentMuxRpcRelayOptions): AgentMuxRpcRelayClient & { pinRuntime(runtimeId: string): void } {
  const { alternateRelays, ...offer } = options.offer
  const keyPair = options.keyPair ?? generateKeyPair()
  const relays = [offer.relay, ...(alternateRelays ?? [])].map(relay => createAgentMuxRpcRelayClient({
    ...options, keyPair, offer: { ...offer, relay }
  }))
  const closing = new AbortController()
  let runtimeId: string | undefined
  let current = { index: 0 }
  let interrupted = false
  let checking: Promise<typeof current> | undefined

  const select = async (expectedRuntimeId: string) => {
    const preferred = current.index
    for (const index of [preferred, ...[...relays.keys()].filter(value => value !== preferred)]) {
      closing.signal.throwIfAborted()
      const signal = AbortSignal.any([closing.signal, AbortSignal.timeout(2_000)])
      const confirmed = await confirmsRuntime(relays[index]!, expectedRuntimeId, signal)
      closing.signal.throwIfAborted()
      if (!interrupted) return current
      if (!confirmed) continue
      interrupted = false
      return current = { index }
    }
    throw unavailable()
  }

  return {
    pinRuntime(value) { runtimeId ??= value },
    async open(request, onFrame, onEnd, signal, stream) {
      signal.throwIfAborted()
      closing.signal.throwIfAborted()
      const route = interrupted && runtimeId !== undefined
        ? await observeRead(checking ??= select(runtimeId).finally(() => { checking = undefined }), signal) : current
      signal.throwIfAborted()
      closing.signal.throwIfAborted()
      return relays[route.index]!.open(request, frame => {
        // Another authenticated reader can confirm that this route is still reachable.
        if (current === route) interrupted = false
        onFrame(frame)
      }, error => {
        // A late close from the old route cannot invalidate a newly confirmed one.
        if (current === route && error instanceof AgentMuxError && error.code === 'CONTROL_UNAVAILABLE') interrupted = true
        onEnd(error)
      }, signal, stream)
    },
    dispose() {
      if (closing.signal.aborted) return
      closing.abort()
      const errors: unknown[] = []
      for (const relay of relays) try { relay.dispose() } catch (error) { errors.push(error) }
      if (errors.length) throw new AggregateError(errors, 'Hosted Relay routes reported errors during release.')
    }
  }
}
