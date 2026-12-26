import { AgentMuxError } from './errors.js'
import { parseHostedBootstrap, parseHostedRuntimeOwnerIdentity } from './hosted-value.js'
import { randomClientRequestId } from './client-request-id.js'
import { selectRuntimeRead, runtimeReadInterrupted } from './observation-read.js'
import type { AgentMuxRpcClient } from './public-rpc-client.js'
import type { AgentMuxRpcResult } from './public-rpc.js'
import type { RemoteTransportObservation } from './remote-transport-observation.js'

/** Local, already paired connections. The client owns each returned transport. */
type OpenDevice = (signal: AbortSignal) => Promise<AgentMuxRpcClient>
export type PairedHostRoutes = (runtimeId: string) => Promise<readonly OpenDevice[]>

/** Hosted serializes owner discovery. Only that read can select a new port.
 * Never replay an invocation, attachment or write. Each stream retains the
 * original transport until its own end or explicit disposal. */
export function pairedHostedRoute(primary: AgentMuxRpcClient, runtimeId: string, routes: PairedHostRoutes) {
  let active = primary
  let establishedAt: number | undefined
  let disconnected = false
  const lifetime = new AbortController()

  async function discover(signal: AbortSignal) {
    const expected = { expectedRuntimeId: runtimeId }
    // Allow a cold SSH process to start. A classified failure still opens the
    // paired route immediately, without waiting for the 30 s transport timeout.
    const coldStartMs = 2500
    const selected = await selectRuntimeRead(undefined as OpenDevice | undefined, () => routes(runtimeId), async (open, attempt) => {
      const client = open ? await open(attempt) : primary
      // Release every losing port, including an opening that finished after cancellation.
      const release = () => { void client.dispose().catch(() => {}) }
      if (open) {
        if (attempt.aborted) release()
        else attempt.addEventListener('abort', release, { once: true })
      }
      attempt.throwIfAborted()
      const reply = await client.call('runtime.owner.identity', expected, { signal: attempt })
      const owner = parseHostedRuntimeOwnerIdentity(reply.owner)
      if (owner.runtimeId !== runtimeId) throw mismatch()
      if (!open) return { client, owner }
      // Identifying a device does not grant workbench access. Ask for no Session bodies.
      const fence = { runtimeId, ownerInstanceId: owner.ownerInstanceId }
      const check = await client.call('runtime.bootstrap', { consumerId: randomClientRequestId(), fence, agentSessionIds: [] }, { signal: attempt })
      const confirmed = parseHostedBootstrap(check, 'full', []).owner
      if (confirmed.runtimeId !== runtimeId || confirmed.ownerInstanceId !== fence.ownerInstanceId || confirmed.availability !== 'connected') throw mismatch()
      return { client, owner: confirmed, release, attempt }
    }, signal, runtimeReadInterrupted, coldStartMs)
    if (selected.release) selected.attempt.removeEventListener('abort', selected.release)
    if (signal.aborted && selected.release) selected.release()
    signal.throwIfAborted()
    adopt(selected.client)
    return { owner: selected.owner }
  }

  function mismatch() {
    return new AgentMuxError('This route did not confirm the original Runtime and instance.', 'RUNTIME_OWNER_MISMATCH')
  }

  function adopt(next: AgentMuxRpcClient) {
    const prior = active
    active = next
    disconnected = false
    establishedAt = next === primary ? undefined : Date.now()
    if (prior !== primary && prior !== next) void prior.dispose().catch(() => {})
  }

  const port: Pick<AgentMuxRpcClient, 'call' | 'subscribe' | 'remoteTransportObservation'> = {
    call: async (method, params, options) => {
      if (method === 'runtime.owner.identity' && (active === primary || disconnected)) {
        const signal = options?.signal ? AbortSignal.any([options.signal, lifetime.signal]) : lifetime.signal
        return await discover(signal) as AgentMuxRpcResult<typeof method>
      }
      return active.call(method, params, options)
    },
    subscribe: async (method, params, handlers) => {
      const selected = active
      if (method !== 'runtime.events') return selected.subscribe(method, params, handlers)
      const lost = (error?: Error) => {
        if (selected === active && !handlers.signal?.aborted && (!error || runtimeReadInterrupted(error))) disconnected = true
      }
      try {
        return await selected.subscribe(method, params, { ...handlers, onEnd: error => { lost(error); handlers.onEnd?.(error) } })
      } catch (error) { if (error instanceof Error) lost(error); throw error }
    },
    remoteTransportObservation(): RemoteTransportObservation | null {
      if (establishedAt === undefined) return primary.remoteTransportObservation()
      return { state: disconnected ? 'disconnected' : 'connected', transport: 'mesh', fallback: true, establishedAt, observedAt: Date.now() }
    }
  }
  return { ...port, current: () => active, needsOwnerRefresh: () => disconnected, async dispose() {
    lifetime.abort()
    if (active !== primary) await active.dispose()
  } }
}
