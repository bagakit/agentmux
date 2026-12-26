import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { ensureMacosHostService, macosHostService, reloadReplacedMacosHost, type MacosHostService, type MacosHostServiceOwner } from '@agentmux/host/macos-service'
import { AgentMuxFileAgentSessionStore, AgentMuxError, connectAgentMuxRpc,
  connectSshAgentMux, defaultAgentMuxControlSocketPath, observeRead, probeSocketLiveness,
  type AgentMuxAgentSessionStore,
  type AgentMuxRpcMethod, type AgentMuxRpcParams, type AgentMuxRpcCallContext, type AgentMuxRpcResult, type AgentMuxRpcStreamMethod,
  type AgentMuxRpcStreamParams, type AgentMuxRpcSubscriptionOptions, type AgentMuxRpcSubscription,
  type AgentMuxClient, type AgentMuxRuntimeFence } from '@agentmux/core'
import { connectHostedAgentMux, type AgentMuxHostedRpcPort, type AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { HostConfig } from '../shared/contracts.js'

export type DesktopRuntimeClient = AgentMuxClient | AgentMuxHostedClient
export type DesktopRuntimeConnector = (config: HostConfig, store: AgentMuxAgentSessionStore, options?: { connectOnDemand: true }) => Promise<DesktopRuntimeClient>
// The resource harness owns the foreground --local-store Host for this entire
// process. Reconnect only to its Unix endpoint, even after shell hydration.
const externalResourceHost = Boolean(process.env.AGENTMUX_DESKTOP_RESOURCE_REPORT)
const launches = new Map<string, Promise<MacosHostServiceOwner>>()
type PairedRoutes = NonNullable<Parameters<typeof connectSshAgentMux>[0]['pairedRoutes']>
type HostConfiguration = {
  path: string; connectorDirectory: string
  environment?: Readonly<Record<string, string | undefined>>
  installedHost?: { executable: string; check?: Promise<void>; issue?: string }
}
type OriginalDesktopTransport = {
  call<M extends AgentMuxRpcMethod>(method: M, params: AgentMuxRpcParams<M>, context: AgentMuxRpcCallContext, expectedOwner?: AgentMuxRuntimeFence): Promise<AgentMuxRpcResult<M>>
  subscribe<M extends AgentMuxRpcStreamMethod>(method: M, params: AgentMuxRpcStreamParams<M>, handlers: AgentMuxRpcSubscriptionOptions<M>, expectedOwner?: AgentMuxRuntimeFence): Promise<AgentMuxRpcSubscription>
}
const originalTransports = new WeakMap<DesktopRuntimeClient, OriginalDesktopTransport>()

/** Launch smoke observes the existing Hosted reconnect; only a complete connect confirms readiness. */
export async function waitForDesktopHostConnection(client: Pick<DesktopRuntimeClient, 'connect' | 'onEvent'>,
  signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  let unsubscribe = () => {}, cancel = () => {}
  try {
    await new Promise<void>((resolve, reject) => {
      cancel = () => reject(signal.reason)
      const confirm = () => {
        if (signal.aborted) return
        void client.connect().then(resolve, error => {
          console.warn('Launch smoke is waiting for the original Host connection; its current observation failed.', error)
        })
      }
      signal.addEventListener('abort', cancel, { once: true })
      unsubscribe = client.onEvent(event => {
        if (event.type === 'session-observation-state' && event.observation.state === 'ready') { confirm(); return }
        if (event.type !== 'connection-state') return
        if (event.state === 'restored') confirm()
        else if (event.state === 'unrecoverable' && event.observationOrigin.kind === 'runtime-connection' &&
          event.observationOrigin.boundary === 'consumer-core') reject(new AgentMuxError(
            event.diagnostic?.message ?? 'The original Host connection is unrecoverable.', event.diagnostic?.code ?? 'CONTROL_UNAVAILABLE'))
      })
      if (signal.aborted) cancel(); else confirm()
    })
  } finally { unsubscribe(); signal.removeEventListener('abort', cancel) }
}

/** Borrow the original Host transport without changing the client's local/remote routing identity. */
export async function callOriginalDesktopHost<M extends AgentMuxRpcMethod>(client: DesktopRuntimeClient, method: M,
  params: AgentMuxRpcParams<M>, context: AgentMuxRpcCallContext, expectedOwner?: AgentMuxRuntimeFence): Promise<AgentMuxRpcResult<M>> {
  const call = originalTransports.get(client)?.call ?? ('forwardRpc' in client ? client.forwardRpc : undefined)
  if (!call) throw new AgentMuxError('The original Host public transport is unavailable. Original input and Sessions are retained.', 'CONTROL_UNAVAILABLE')
  return await call(method, params, context, expectedOwner)
}

export async function subscribeOriginalDesktopHost<M extends AgentMuxRpcStreamMethod>(client: DesktopRuntimeClient, method: M,
  params: AgentMuxRpcStreamParams<M>, handlers: AgentMuxRpcSubscriptionOptions<M>, expectedOwner?: AgentMuxRuntimeFence): Promise<AgentMuxRpcSubscription> {
  const original = originalTransports.get(client)
  if (original) return await original.subscribe(method, params, handlers, expectedOwner)
  if ('subscribeRpc' in client && client.subscribeRpc) return await client.subscribeRpc(method, params,
    { ...handlers, ...(expectedOwner === undefined ? {} : { runtimeFence: expectedOwner }) })
  throw new AgentMuxError('The original Host subscription transport is unavailable. Its connections and Agents are retained.', 'CONTROL_UNAVAILABLE')
}

function hostService(storePath: string, socketPath: string, executable: string, configuration?: HostConfiguration): MacosHostService {
  return macosHostService({ executable, entrypoint: join(import.meta.dirname, 'agentmux-host.js'), storePath, socketPath,
    mobileBuildDirectory: join(import.meta.dirname, '../mobile'),
    workspaceMoveHelper: resolve(import.meta.dirname, '../../resources/bin/agentmux-workspace-move'),
    ...(configuration ? { configuration } : {}), ...(configuration?.environment ? { environment: configuration.environment } : {}) })
}

export async function checkInstalledDesktopHost(storePath: string, socketPath: string, configuration?: HostConfiguration,
  expectedRuntimeId?: string): Promise<void> {
  const installed = !externalResourceHost && configuration?.installedHost
  if (installed) {
    installed.check ??= (async () => {
      if (await probeSocketLiveness(socketPath) !== 'alive') {
        // No Host was observed or changed. A later normal or explicit opening
        // can check the original namespace once its Host becomes available.
        delete installed.check
        return
      }
      const service = hostService(storePath, socketPath, installed.executable, configuration)
      await reloadReplacedMacosHost(service, expectedRuntimeId)
    })().catch(error => {
      installed.issue = error instanceof Error ? error.message : String(error)
      console.warn('The installed App could not confirm its Host update. The original connection remains available.', error)
    })
    await installed.check
  }
}

export async function ensureDesktopHost(storePath: string, socketPath: string, configuration?: HostConfiguration,
  expectedRuntimeId?: string): Promise<void> {
  // Leave connection and any unavailable receipt to the original Core RPC.
  // A missing test socket never authorizes a replacement launchd service.
  if (externalResourceHost) return
  await checkInstalledDesktopHost(storePath, socketPath, configuration, expectedRuntimeId)
  const liveness = await probeSocketLiveness(socketPath)
  if (liveness !== 'dead') return
  let launching = launches.get(socketPath)
  if (!launching) {
    launching = ensureMacosHostService(hostService(storePath, socketPath, process.execPath, configuration))
    launches.set(socketPath, launching)
    const retire = () => { if (launches.get(socketPath) === launching) launches.delete(socketPath) }
    void launching.then(retire, retire)
  }
  try { await launching }
  catch (error) {
    // A failed platform observation cannot revoke an endpoint that became healthy.
    // Preserve the operation's log and use the original public transport, never another launcher.
    if (await probeSocketLiveness(socketPath) === 'alive') {
      console.warn('Host service registration is unconfirmed; the original endpoint remains available.', error)
      return
    }
    throw error
  }
}

/** Product connector: the Desktop never constructs a local semantic Core owner. */
async function connectOriginalDesktopHost(config: HostConfig, store: AgentMuxAgentSessionStore, configuration?: HostConfiguration,
  connectOnDemand = false, pairedRoutes?: PairedRoutes): Promise<DesktopRuntimeClient> {
  if (config.kind === 'ssh') return await connectSshAgentMux({ waitForReady: false, connectOnDemand, ...(pairedRoutes && { pairedRoutes }),
    ...(config.runtimeId ? { expectedRuntimeId: config.runtimeId } : {}), target: { hostId: config.id,
    ...(config.transport === undefined ? {} : { transport: config.transport }), ...(config.tailcat === undefined ? {} : { tailcat: config.tailcat }),
    hostname: config.hostname, ...(config.user ? { user: config.user } : {}),
    ...(config.port ? { port: config.port } : {}), ...(config.identityFile ? { identityFile: config.identityFile } : {}),
    ...(config.remoteCommand ? { remoteCommand: config.remoteCommand } : {}),
    ...(config.remoteSocketPath ? { remoteSocketPath: config.remoteSocketPath } : {}) } })
  if (!(store instanceof AgentMuxFileAgentSessionStore)) throw new AgentMuxError('The Desktop Host requires the original durable File Store.', 'INVALID_CONTROL_REQUEST')
  const socketPath = defaultAgentMuxControlSocketPath()
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath },
    prepareUnixConnection: async signal => {
      signal.throwIfAborted()
      await observeRead(ensureDesktopHost(store.path, socketPath, configuration), signal)
    } })
  const port: AgentMuxHostedRpcPort = {
    call: rpc.call.bind(rpc),
    subscribe: rpc.subscribe.bind(rpc)
  }
  // Return the connection projection while handshake/retry proceeds. The durable UI can hydrate
  // when the Host is unavailable; each actual operation still requires a confirmed identity.
  const client = await connectHostedAgentMux({ rpc: port, waitForReady: false, connectOnDemand, expectedStorePath: store.path,
    subscribeRpc: rpc.subscribe.bind(rpc) })
  const originalOwner = async (signal?: AbortSignal) => {
    signal?.throwIfAborted()
    const owner = client.runtimeOwnerIdentity()
    if (!owner || owner.availability !== 'connected') await client.readRuntimeOwnerIdentity(signal ? { signal } : undefined)
    const confirmed = client.runtimeOwnerIdentity()
    if (!confirmed || confirmed.availability !== 'connected') throw new AgentMuxError('The original semantic Host identity is unconfirmed. Its Runs and frozen input remain available.', 'CONTROL_UNAVAILABLE')
    return { runtimeId: confirmed.runtimeId, ownerInstanceId: confirmed.ownerInstanceId }
  }
  originalTransports.set(client, {
    call: async (method, params, context, expectedOwner) => {
      if (context.principal?.kind === 'device' && !context.forwarding) throw new AgentMuxError(
        'The original device forwarding authority is unavailable. Its saved input and Sessions are retained.', 'CONTROL_UNAVAILABLE')
      // Explicit targets and identity/declaration reads use the original transport.
      // Other calls retain the existing control-only owner confirmation above.
      const confirmed = expectedOwner || method === 'agent.provider.ls' || method === 'runtime.owner.identity'
        ? undefined : await originalOwner(context.signal)
      const fence = expectedOwner ?? confirmed
      try {
        return await rpc.call(method, params, { ...(context.signal ? { signal: context.signal } : {}),
          ...(context.principal?.kind === 'device' ? { forwarding: context.forwarding! } : {}),
          ...(context.caller ? { credentials: context.caller } : {}), ...(fence ? { runtimeFence: fence } : {}) })
      } catch (error) {
        const issue = configuration?.installedHost?.issue
        if (issue && error instanceof AgentMuxError && error.code === 'RPC_METHOD_NOT_FOUND')
          throw new AgentMuxError(`The background Host update was unconfirmed. Quit and reopen AgentMux to retry. ${issue}`, error.code)
        throw error
      }
    },
    subscribe: async (method, params, handlers, expectedOwner) => {
      const fence = expectedOwner ?? await originalOwner(handlers.signal)
      return await client.subscribeRpc!(method, params, { ...handlers, runtimeFence: fence })
    }
  })
  const dispose = client.dispose.bind(client)
  client.dispose = async () => { originalTransports.delete(client); await dispose(); await rpc.dispose() }
  return client
}

export const connectDesktopAgentMuxHost: DesktopRuntimeConnector = (config, store, options) => connectOriginalDesktopHost(config, store, undefined, options?.connectOnDemand)
export function desktopHostConfiguration(path: string, connectorDirectory: string, installed: boolean,
  environment?: HostConfiguration['environment']): HostConfiguration {
  const executable = process.execPath
  const expected = [join('/Applications', 'AgentMux.app/Contents/MacOS/AgentMux'), join(homedir(), 'Applications', 'AgentMux.app/Contents/MacOS/AgentMux')]
  return { path, connectorDirectory, ...(environment ? { environment } : {}),
    ...(installed && expected.includes(executable) ? { installedHost: { executable } } : {}) }
}

export function configuredDesktopAgentMuxHost(configurationPath: string, connectorDirectory: string, installed = false, pairedRoutes?: PairedRoutes) {
  const configuration = desktopHostConfiguration(configurationPath, connectorDirectory, installed)
  const connect: DesktopRuntimeConnector = (config, store, options) => connectOriginalDesktopHost(config, store, configuration, options?.connectOnDemand, pairedRoutes)
  return Object.assign(connect, {
    connectorDirectory: configuration.connectorDirectory,
    async confirmInstalledForRecovery(storePath: string, socketPath: string): Promise<void> {
      await checkInstalledDesktopHost(storePath, socketPath, configuration)
      if (configuration.installedHost?.issue) throw new AgentMuxError(configuration.installedHost.issue, 'DESKTOP_RECOVERY_HOST_BUILD_UNCONFIRMED')
    }
  })
}

export function desktopBusinessSocketPath(): string {
  return `${defaultAgentMuxControlSocketPath()}.desktop`
}
