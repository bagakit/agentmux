import { AgentMuxError, connectAgentMuxRpc, type AgentMuxRpcCallContext, type AgentMuxRpcClient, type AgentMuxRpcMethod, type AgentMuxRpcParams, type AgentMuxRpcResult } from '@agentmux/core'
import { observeRead } from '@agentmux/core/observation-read'
import { loadNativeRelayClientKeyPair } from '@agentmux/core/relay-identity'
import { parseMeshNetworkParams } from '@agentmux/core/mesh-network'
import { meshSpaceSourceId, meshSpaceSourcePrefix, type MeshSpaceSource } from '../shared/mesh-space-source.js'

type Rpc = Pick<AgentMuxRpcClient, 'call' | 'subscribe'>
type Owner = AgentMuxRpcResult<'runtime.owner.identity'>['owner']
type OpenConnection = (source: MeshSpaceSource, signal: AbortSignal) => Promise<AgentMuxRpcClient>
type Connection = {
  readers: number
  controller: AbortController
  opening: Promise<{ client: AgentMuxRpcClient; owner: Owner }>
}

export function readMeshSpaceSource(id: string): MeshSpaceSource | undefined {
  if (!id.startsWith(meshSpaceSourcePrefix)) return
  const tuple: unknown = JSON.parse(id.slice(meshSpaceSourcePrefix.length))
  if (!Array.isArray(tuple) || tuple.length !== 5) throw new AgentMuxError('Choose the original Mesh device again from Space.', 'INVALID_CONTROL_REQUEST')
  const [domain, peerId, runtimeId, serverId, daemonPublicKeyB64] = tuple
  const source = parseMeshNetworkParams('mesh.group.link', { domain, networkId: domain, peerId, runtimeId, serverId, daemonPublicKeyB64 })
  return { domain: source.networkId, peerId: source.peerId, runtimeId: source.runtimeId, serverId: source.serverId, daemonPublicKeyB64: source.daemonPublicKeyB64 }
}

export async function openNativeMeshSpaceConnection(offer: AgentMuxRpcResult<'mesh.group.link'>['offer'], signal: AbortSignal) {
  const key = await loadNativeRelayClientKeyPair({ createIfMissing: false, signal })
  signal.throwIfAborted()
  return await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer }, relayKeyPair: key })
}

function mismatch() {
  return new AgentMuxError('This Space belongs to a different original Runtime. Reopen it from the correct device.', 'RUNTIME_OWNER_MISMATCH')
}

/** One scoped carrier for the active readers, with no work before a device is selected. */
export class MeshSpaceConnections {
  private readonly entries = new Map<string, Connection>()
  private generation = 0

  constructor(private readonly open: OpenConnection) {}

  private async borrow(source: MeshSpaceSource, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const key = meshSpaceSourceId(source)
    let entry = this.entries.get(key)
    if (!entry) {
      const controller = new AbortController()
      const opening = this.open(source, controller.signal).then(async client => {
        try {
          const { owner } = await client.call('runtime.owner.identity', { expectedRuntimeId: source.runtimeId }, { signal: controller.signal })
          if (owner.runtimeId !== source.runtimeId) throw mismatch()
          return { client, owner }
        } catch (cause) { await client.dispose(); throw cause }
      })
      entry = { readers: 0, controller, opening }
      this.entries.set(key, entry)
    }
    const original = entry
    original.readers++
    let released = false
    const release = () => {
      if (released) return
      released = true
      if (--original.readers !== 0) return
      if (this.entries.get(key) === original) this.entries.delete(key)
      original.controller.abort()
      void original.opening.then(({ client }) => client.dispose(), () => {}).catch(error => {
        console.warn('Could not release the original Mesh Space reader.', error)
      })
    }
    try { return { ...await observeRead(original.opening, signal), release } }
    catch (cause) { release(); throw cause }
  }

  transport(source: MeshSpaceSource) {
    const generation = this.generation
    const isCurrent = () => generation === this.generation
    const assertCurrent = () => {
      if (!isCurrent()) throw new AgentMuxError('The original Mesh Space reader has closed.', 'CONTROL_CANCELLED')
    }
    const validate = (options: { runtimeFence?: Pick<Owner, 'runtimeId'> }) => {
      assertCurrent()
      if (options.runtimeFence && options.runtimeFence.runtimeId !== source.runtimeId) throw mismatch()
    }
    const rpc: Rpc = {
      call: async (method, params, options = {}) => {
        validate(options)
        if (options.credentials || options.forwarding) throw new AgentMuxError('This Mesh connection uses the original device authorization.', 'CONTROL_PERMISSION_DENIED')
        if (method === 'runtime.owner.identity') {
          const requested = params as { expectedRuntimeId?: string }
          if (requested.expectedRuntimeId && requested.expectedRuntimeId !== source.runtimeId) throw mismatch()
        }
        const { client, owner, release } = await this.borrow(source, options.signal)
        try {
          if (method === 'runtime.owner.identity') return await client.call(method, { expectedRuntimeId: source.runtimeId } as typeof params, options)
          const runtimeFence = options.runtimeFence ?? { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
          return await client.call(method, params, { ...options, runtimeFence })
        } finally { release() }
      },
      subscribe: async (method, params, handlers) => {
        validate(handlers)
        if (handlers.credentials || handlers.forwarding) throw new AgentMuxError('This Mesh connection uses the original device authorization.', 'CONTROL_PERMISSION_DENIED')
        const { client, owner, release } = await this.borrow(source, handlers.signal)
        try {
          const runtimeFence = handlers.runtimeFence ?? { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
          const subscription = await client.subscribe(method, params, { ...handlers, runtimeFence, onEnd: error => {
            release()
            handlers.onEnd?.(error)
          } })
          return { subscriptionId: subscription.subscriptionId, dispose: async () => {
            try { await subscription.dispose() } finally { release() }
          } }
        } catch (cause) { release(); throw cause }
      }
    }
    const retainedRpc = {
      call: <M extends AgentMuxRpcMethod>(method: M, params: AgentMuxRpcParams<M>, context: AgentMuxRpcCallContext = {}) => rpc.call(method, params, {
        ...(context.signal ? { signal: context.signal } : {}), ...(context.runtimeFence ? { runtimeFence: context.runtimeFence } : {}),
        ...(context.caller ? { credentials: context.caller } : {}), ...(context.forwarding ? { forwarding: context.forwarding } : {})
      }), subscribe: rpc.subscribe
    }
    return { rpc, retainedRpc, assertCurrent, isCurrent }
  }

  async dispose() {
    this.generation++
    const entries = [...this.entries.values()]
    this.entries.clear()
    for (const entry of entries) entry.controller.abort()
    await Promise.all(entries.map(({ opening }) => opening.then(({ client }) => client.dispose(), () => {})))
  }
}
