import type { AgentProvider } from './agent-provider.js'
import type { AgentMuxClient } from './client.js'
import type { AgentMuxHostedClient } from './hosted-client-contract.js'
import type { AgentMuxPreparedSshRoute } from './public-rpc-client.js'
import { agentMuxSshEndpoint, type AgentMuxSshRuntimeTarget } from './ssh-runtime-target.js'
export { agentMuxSshEndpoint, type AgentMuxSshRuntimeTarget } from './ssh-runtime-target.js'
export type { AgentMuxRuntimeOwnerIdentity } from './hosted-client-contract.js'
import { AgentMuxError } from './errors.js'
import type { AgentMuxAgentSessionStore } from './agent-session-store.js'

export type AgentMuxRuntimeClient = AgentMuxClient | AgentMuxHostedClient

export type AgentMuxSshHostedClient = AgentMuxHostedClient & {
  /** Validate and update the launcher for future SSH channels, retaining current readers. */
  setRemoteCommand(command?: string): void
  /** Prepare only the authenticated semantic identity; adoption retains this consumer. */
  prepareRoute(target: AgentMuxSshRuntimeClientOptions['target'], signal?: AbortSignal): Promise<AgentMuxPreparedSshRoute>
}

type AgentMuxRuntimeClientCommonOptions = {
  providers?: readonly AgentProvider[]
  store?: AgentMuxAgentSessionStore
}

export type AgentMuxLocalRuntimeClientOptions = AgentMuxRuntimeClientCommonOptions &
  Pick<import('./client-contract.js').AgentMuxClientOptions, 'terminalReplyProfile'>

export type AgentMuxSshRuntimeClientOptions = {
  expectedRuntimeId?: string
  waitForReady?: boolean
  connectOnDemand?: boolean
  consumerId?: string
  /** Optional private pairings for this client’s own Hosted workbench. */
  pairedRoutes?: import('./paired-hosted-route.js').PairedHostRoutes
  target: AgentMuxSshRuntimeTarget
}


/** Connect physical Run capabilities without awaiting Session/catalog observation.
 * Call client.connect() explicitly to load semantics; failures remain diagnostic
 * and can be retried on this same Client without replacing healthy Runs.
 */
export async function connectLocalAgentMuxRuntime(
  options: AgentMuxLocalRuntimeClientOptions = {}
): Promise<AgentMuxClient> {
  const { AgentMuxClient } = await import('./client.js')
  const client = new AgentMuxClient({
    ...(options.terminalReplyProfile === undefined ? {} : { terminalReplyProfile: options.terminalReplyProfile }),
    ...(options.providers === undefined ? {} : { providers: options.providers }),
    ...(options.store === undefined ? {} : { store: options.store })
  })
  await client.connectRuntime()
  return client
}

/** Return only after the complete Session/catalog observation has succeeded. */
export async function connectLocalAgentMux(
  options: AgentMuxLocalRuntimeClientOptions = {}
): Promise<AgentMuxClient> {
  const client = await connectLocalAgentMuxRuntime(options)
  try { await client.connect(); return client }
  catch (error) {
    // A rejected factory cannot hand its observation resources to a caller.
    // Disposing this Client releases those resources without stopping its Runs.
    try { await client.dispose() }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Session observation failed and Client cleanup was incomplete.') }
    throw error
  }
}

export async function connectSshAgentMux(
  options: AgentMuxSshRuntimeClientOptions
): Promise<AgentMuxSshHostedClient> {
  // This endpoint belongs only to this consumer and its RPC transport. Updating
  // its launcher does not replace the current channel or any observation lease.
  const endpoint = agentMuxSshEndpoint(options.target)
  const [{ connectAgentMuxRpc }, { connectHostedAgentMux }] = await Promise.all([
    import('./public-rpc-client.js'), import('./hosted-client.js')
  ])
  const rpc = await connectAgentMuxRpc({ endpoint })
  const paired = options.pairedRoutes && options.expectedRuntimeId && endpoint.transport === 'ssh'
    ? (await import('./paired-hosted-route.js')).pairedHostedRoute(rpc, options.expectedRuntimeId, options.pairedRoutes) : undefined
  const dispose = async () => { try { await paired?.dispose() } finally { await rpc.dispose() } }
  try {
    // Borrow the adopted port only for this consumer's own workbench.
    // Other principals and explicit administration keep their configured route.
    const workbench = (method: string) => paired && /^(?:space\.|agent\.|runtime\.|terminal\.|file\.|app\.snapshot$)/.test(method)
      ? paired.current() : rpc
    const client = await connectHostedAgentMux({ rpc: paired ?? rpc,
      ...(options.expectedRuntimeId === undefined ? {} : { expectedRuntimeId: options.expectedRuntimeId }),
      ...(options.waitForReady === undefined ? {} : { waitForReady: options.waitForReady }),
      ...(options.connectOnDemand === undefined ? {} : { connectOnDemand: options.connectOnDemand }),
      ...(options.consumerId === undefined ? {} : { consumerId: options.consumerId }),
      subscribeRpc: (method, params, handlers) =>
        (handlers.credentials || handlers.forwarding ? rpc : workbench(method)).subscribe(method, params, handlers),
      forwardRpc: (method, params, context = {}) => {
        if (context.principal?.kind === 'device' && !context.forwarding) {
          throw new AgentMuxError('The original device forwarding authority is unavailable.', 'CONTROL_UNAVAILABLE')
        }
        const port = context.caller || context.principal || context.forwarding || context.routeDelegation ? rpc : workbench(method)
        return port.call(method, params, {
          ...(context.signal === undefined ? {} : { signal: context.signal }),
          ...(context.caller === undefined ? {} : { credentials: context.caller }),
          ...(context.runtimeFence === undefined ? {} : { runtimeFence: context.runtimeFence }),
          ...(context.principal?.kind === 'device' ? { forwarding: context.forwarding! } : {})
        })
      }
    })
    const releaseConsumer = client.dispose
    client.dispose = async () => { try { await releaseConsumer() } finally { await dispose() } }
    return Object.assign(client, { async prepareRoute(target: AgentMuxSshRuntimeClientOptions['target'], signal?: AbortSignal) {
      const expected = options.expectedRuntimeId ?? client.runtimeOwnerIdentity()?.runtimeId
      if (!expected || target.hostId !== options.target.hostId) throw new AgentMuxError('Route repair requires the original bound SSH Host.', 'INVALID_CONTROL_REQUEST')
      const next = agentMuxSshEndpoint(target)
      return await rpc.prepareSshRoute(next, expected, signal)
    }, setRemoteCommand(command?: string): void {
      rpc.setSshRemoteCommand(command)
    } })
  } catch (error) { await dispose(); throw error }
}
