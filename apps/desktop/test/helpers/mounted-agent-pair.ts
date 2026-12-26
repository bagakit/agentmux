import { join } from 'node:path'
import { MountedTerminalOwner } from '../../../../packages/core/src/mounted-terminal.js'
import { afterEach, expect, vi } from 'vitest'
import type { AgentMuxRpcMethod, AgentMuxRpcParams } from '../../../../packages/core/src/public-rpc.js'
import { AgentMuxControlServer } from '../../../../packages/core/src/public-rpc-server.js'
import { AgentMuxHostedRuntimeService } from '../../../../packages/core/src/hosted-runtime-service.js'
import { connectHostedAgentMux } from '../../../../packages/core/src/hosted-client.js'
import { AgentMuxCreationAuthority } from '../../../../packages/core/src/agent-creation-authority.js'
import type { AgentMuxSpatialStateStore } from '../../../../packages/core/src/spatial-state.js'
import { DurableAgentMuxMessageQueue } from '../../../../packages/core/src/agent-global-message-queue.js'
import { connectAgentMuxRpc } from '../../../../packages/core/src/public-rpc-client.js'
import { rpcOwnerFixture } from '../../../../packages/core/test/helpers/public-rpc-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../../packages/core/test/helpers/object-cli-rpc.js'
import { MeshSpaceConnections } from '../../src/main/mesh-space-connections'
import { mountedInboxPort } from './mounted-inbox-port'
import { spaceMountTransport } from './space-mount-fixture'
import { meshSpaceSourceId } from '../../src/shared/mesh-space-source'

export function mountedAgentCleanup() {
  const cleanup: Array<() => Promise<void>> = []
  afterEach(async () => {
    const errors = []
    for (const close of cleanup.splice(0).reverse()) try { await close() } catch (error) { errors.push(error) }
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    if (errors.length) throw new AggregateError(errors)
  })
  return cleanup
}
type Cleanup = ReturnType<typeof mountedAgentCleanup>

export async function mountedAgentOwner(cleanup: Cleanup, runtimeId: string) {
  const f = await rpcOwnerFixture(['sender', 'recipient', 'other'], undefined, undefined, root => ({
    creationAuthority: new AgentMuxCreationAuthority({ stateDirectory: join(root, 'authority'), runtimeId })
  }))
  cleanup.push(f.close)
  f.inner.kernel.list = async () => ['sender', 'recipient', 'other'].map(id => f.run('run-' + id))
  return { ...f, authority: await f.client.agentMessageAuthority(),
    queue: new DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath()) }
}

type Owner = Awaited<ReturnType<typeof mountedAgentOwner>>
type Peer = Pick<Owner, 'root' | 'store' | 'client' | 'coreClients'>
function hostedService(cleanup: Cleanup, f: Peer, runtimeId: string) {
  const owner = { runtimeId, ownerInstanceId: runtimeId + '-instance', protocolVersion: 2 as const,
    processId: process.pid, availability: 'connected' as const, ctxmux: f.client.runtimeIdentity() }
  const service = new AgentMuxHostedRuntimeService(f.client, f.store.path, () => owner)
  cleanup.push(() => service.dispose())
  return service
}

const socket = (path: string) => ({ transport: 'unix' as const, path })

/** The original CLI, local Host, Desktop and receiving Core all speak RPC. Only
 * Mesh network transport and Electron event delivery are replaced. */
export async function mountedAgentPair(cleanup: Cleanup, a: Owner, b: Peer,
  spatial: AgentMuxSpatialStateStore, mount: { workspaceId: string; reference: { runtimeId: string; spaceId: string }; zoneId: string },
  hooks: {
    terminalRequests?: boolean
    before?(method: AgentMuxRpcMethod, params: AgentMuxRpcParams<AgentMuxRpcMethod>, hostId: string): Promise<void> | void
    after?(method: AgentMuxRpcMethod, params: AgentMuxRpcParams<AgentMuxRpcMethod>): void
  }) {
  const { workspaceId, reference, zoneId } = mount
  const sending = hostedService(cleanup, a, a.authority.runtimeId)
  const receiving = hostedService(cleanup, b, (await b.client.agentCreationAuthority()).runtimeId)
  const remote = new AgentMuxControlServer({ socketPath: join(b.root, 'remote.sock'), spatialState: spatial,
    hostedRuntime: () => receiving, coreClients: b.coreClients })
  cleanup.push(() => remote.stop())
  await remote.start()
  const target = { hostId: meshSpaceSourceId({ domain: 'private-group', peerId: 'a'.repeat(64), runtimeId: reference.runtimeId,
    serverId: 'original-server', daemonPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' }), reference, workspaceId, zoneId }
  const calls: string[] = []
  const mesh = new MeshSpaceConnections(async () => {
    const client = await connectAgentMuxRpc({ endpoint: socket(remote.path) })
    const call = client.call.bind(client)
    client.call = async (method, params, options) => {
      calls.push(method)
      expect(options?.credentials).toBeUndefined()
      expect(options?.forwarding).toBeUndefined()
      expect(JSON.stringify(params)).not.toContain(a.capability)
      await hooks.before?.(method, params, target.hostId)
      const result = await call(method, params, options)
      hooks.after?.(method, params)
      return result
    }
    return client
  })
  cleanup.push(() => mesh.dispose())
  const { runtime } = spaceMountTransport(cleanup, [])
  Object.assign(runtime, { meshSpace: mesh })
  const snapshot = await runtime.readMountedSpace(target)
  const { port, tab, region, projection } = mountedInboxPort(runtime, target, snapshot, cleanup)
  const reads = vi.spyOn(port, 'read')
  const desktopPath = join(a.root, 'control.sock.desktop')
  const host = new AgentMuxControlServer({ socketPath: join(a.root, 'host.sock'), coreClients: a.coreClients, hostedRuntime: () => sending,
    forwardSpatialMessages: true, forwardControl: async (method, params, context) => {
      if (!context.caller) throw Error('Missing managed caller at the local Desktop')
      const rpc = await connectAgentMuxRpc({ endpoint: socket(desktopPath), credentials: context.caller })
      try { return await rpc.call(method, params) } finally { await rpc.dispose() }
    } })
  cleanup.push(() => host.stop())
  await host.start()
  const local = await connectAgentMuxRpc({ endpoint: socket(host.path) })
  cleanup.push(() => local.dispose())
  const hosted = await connectHostedAgentMux({ rpc: local })
  cleanup.push(() => hosted.dispose())
  const desktop = new AgentMuxControlServer({ socketPath: desktopPath,
    coreClients: () => [{ hostId: 'local', client: hosted }], messageProjection: port,
    ...(hooks.terminalRequests ? { mountedTerminal: new MountedTerminalOwner(join(a.root, 'terminal-requests'),
      (plan, signal) => runtime.openReviewedProjectTerminal(plan, signal),
      (plan, signal) => runtime.inspectReviewedProjectTerminal(plan, signal)) } : {}),
    callOriginalCore: (hostId, method, params, context) => {
      expect(hostId).toBe('local')
      if (!context.caller) throw Error('Missing managed caller at the local Core')
      return local.call(method, params, { credentials: context.caller })
    },
    execute: async request => {
      if (request.operation !== 'inspect.region' || request.target.kind !== 'region' || request.target.regionId !== 'local-view') throw Error('Unexpected ordinary target')
      return { operation: 'inspect.region', region: { kind: 'agent', agentSessionId: 'recipient', regionId: 'local-view',
        tabId: 'ordinary', workspaceId: 'ordinary', providerId: 'codex', executorId: 'codex',
        bounds: { x: 0, y: 0, width: 1, height: 1 },
        neighbors: { left: { kind: 'none' }, right: { kind: 'none' }, up: { kind: 'none' }, down: { kind: 'none' } } } }
    } })
  cleanup.push(() => desktop.stop())
  await desktop.start()
  const cli = (args: string[], implicitDesktop = false) => runCompiledObjectCli([
    ...(implicitDesktop ? [] : ['--endpoint', 'unix://' + host.path]), 'agent', ...args],
    objectCliEnvironment(a.root, { AGENTMUX_AGENT_SESSION_ID: a.credentials.agentSessionId, AGENTMUX_AGENT_CAPABILITY: a.capability, NODE_NO_WARNINGS: '1' }))
  calls.length = 0
  return { cli, remote, local, calls, reads, tab, region, projection, snapshot, port, desktop, host }
}
