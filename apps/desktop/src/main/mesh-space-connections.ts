import { AgentMuxError, connectAgentMuxRpc, type AgentMuxRpcCallContext, type AgentMuxRpcClient, type AgentMuxRpcMethod, type AgentMuxRpcParams, type AgentMuxRpcResult, type AgentMuxRuntimeFence } from '@agentmux/core'
import { observeRead } from '@agentmux/core/observation-read'
import { exportPublicKey } from '@agentmux/relay/e2ee'
import { deviceAccessKeyFingerprint } from '@agentmux/relay/gateway'
import { loadNativeRelayClientKeyPair } from '@agentmux/core/relay-identity'
import { parseMeshNetworkParams } from '@agentmux/core/mesh-network'
import { meshSpaceSourceId, meshSpaceSourcePrefix, type MeshSpaceSource } from '../shared/mesh-space-source.js'

type Rpc = Pick<AgentMuxRpcClient, 'call' | 'subscribe'>
type Owner = AgentMuxRpcResult<'runtime.owner.identity'>['owner']
export type SavedDeviceRoute = ReturnType<typeof import('../shared/mesh-device-link.js').readMeshDeviceLink>
type SpaceConnection = MeshSpaceSource | (SavedDeviceRoute & { runtimeId: string })
type OpenConnection = (source: MeshSpaceSource, signal: AbortSignal) => Promise<AgentMuxRpcClient>
type Connection = {
  readers: number
  controller: AbortController
  opening: Promise<{ client: AgentMuxRpcClient; fence: AgentMuxRuntimeFence }>
}

export function readMeshSpaceSource(id: string): MeshSpaceSource | undefined {
  if (!id.startsWith(meshSpaceSourcePrefix)) return
  const tuple: unknown = JSON.parse(id.slice(meshSpaceSourcePrefix.length))
  if (!Array.isArray(tuple) || tuple.length !== 5) throw new AgentMuxError('Choose the original Mesh device again from Space.', 'INVALID_CONTROL_REQUEST')
  const [domain, peerId, runtimeId, serverId, daemonPublicKeyB64] = tuple
  const source = parseMeshNetworkParams('mesh.group.link', { domain, networkId: domain, peerId, runtimeId, serverId, daemonPublicKeyB64 })
  return { domain: source.networkId, peerId: source.peerId, runtimeId: source.runtimeId, serverId: source.serverId, daemonPublicKeyB64: source.daemonPublicKeyB64 }
}

/** Fingerprint the same existing desktop client identity used by the next connection.
 * Do not create a key or expose the key pair to the renderer. */
export async function nativeMeshAccessFingerprint(signal: AbortSignal) {
  const key = await loadNativeRelayClientKeyPair({ createIfMissing: false, signal })
  signal.throwIfAborted()
  return deviceAccessKeyFingerprint(exportPublicKey(key.publicKey))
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

  constructor(private readonly open: OpenConnection, private readonly openSaved = openNativeMeshSpaceConnection) {}

  private async borrow(source: SpaceConnection, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const key = 'offer' in source ? JSON.stringify([source.runtimeId, source.url]) : meshSpaceSourceId(source)
    let entry = this.entries.get(key)
    if (!entry) {
      const controller = new AbortController()
      const connecting = 'offer' in source ? this.openSaved(source.offer, controller.signal) : this.open(source, controller.signal)
      const opening = connecting.then(async client => {
        try {
          const { owner } = await client.call('runtime.owner.identity', { expectedRuntimeId: source.runtimeId }, { signal: controller.signal })
          if (owner.runtimeId !== source.runtimeId) throw mismatch()
          return { client, fence: { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId } }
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
    const current = () => this.entries.get(key) === original
    // A rejected instance cannot serve new loans. Leave existing readers and
    // their release paths intact, including when an older reply arrives late.
    const retire = (cause: unknown, fence: AgentMuxRuntimeFence, requested = fence) => {
      if (current() && cause instanceof AgentMuxError && cause.code === 'RUNTIME_OWNER_CHANGED' &&
          requested.runtimeId === fence.runtimeId && requested.ownerInstanceId === fence.ownerInstanceId) this.entries.delete(key)
    }
    try { return { ...await observeRead(original.opening, signal), release, current, retire } }
    catch (cause) { release(); throw cause }
  }

  /** Hold one loan across the identity check and the scoped read. Subscriptions
   * own their separate loan until they end, even after this opening returns. */
  async readSaved<T>(source: SavedDeviceRoute & { runtimeId: string }, signal: AbortSignal,
    binding: { isCurrent(): boolean; assertCurrent(): void },
    read: (carrier: ReturnType<MeshSpaceConnections['transport']>, signal: AbortSignal) => Promise<T>) {
    binding.assertCurrent()
    const carrier = this.transport(source, binding)
    const loan = await this.borrow(source, signal)
    try {
      signal.throwIfAborted()
      carrier.assertCurrent()
      const result = await read(carrier, signal)
      carrier.assertCurrent()
      return result
    } finally { loan.release() }
  }

  transport(source: SpaceConnection, binding?: { isCurrent(): boolean; assertCurrent(): void }) {
    const generation = this.generation
    const isCurrent = () => generation === this.generation && (!binding || binding.isCurrent())
    const assertCurrent = () => {
      binding?.assertCurrent()
      if (!isCurrent()) throw new AgentMuxError('The original Mesh Space reader has closed.', 'CONTROL_CANCELLED')
    }
    const validate = (options: { runtimeFence?: Pick<Owner, 'runtimeId'> }) => {
      assertCurrent()
      if (options.runtimeFence && options.runtimeFence.runtimeId !== source.runtimeId) throw mismatch()
    }
    // A mounted reader shares the existing device client, including its one
    // idle Relay channel. Its original fence object also identifies the loan.
    let reader: Awaited<ReturnType<MeshSpaceConnections['borrow']>> | undefined
    const retainReader = () => () => { reader?.release(); reader = undefined }
    const readingFence = () => reader?.current() ? reader.fence : undefined
    const acquireReadingFence = async (signal?: AbortSignal) => {
      assertCurrent()
      if (reader?.current()) return reader.fence
      const loan = await this.borrow(source, signal)
      if (!loan.current()) { loan.release(); throw mismatch() }
      reader?.release()
      reader = loan
      return loan.fence
    }
    const readingPort = (fence: AgentMuxRuntimeFence | undefined, returning: boolean): AgentMuxRpcClient['call'] => {
      assertCurrent()
      const original = reader
      if (!original?.current() || original.fence !== fence) throw mismatch()
      return async (method, params, options) => {
        try { return await original.client.call(method, params, { ...options, runtimeFence: fence, relayReuseOnly: returning }) }
        catch (cause) {
          original.retire(cause, original.fence)
          throw cause
        }
      }
    }
    const viewReleasePort = (fence?: AgentMuxRuntimeFence) => readingPort(fence, true)
    const rpc: Rpc = {
      call: async (method, params, options = {}) => {
        validate(options)
        if (options.credentials || options.forwarding) throw new AgentMuxError('This Mesh connection uses the original device authorization.', 'CONTROL_PERMISSION_DENIED')
        if (method === 'runtime.owner.identity') {
          const requested = params as { expectedRuntimeId?: string }
          if (requested.expectedRuntimeId && requested.expectedRuntimeId !== source.runtimeId) throw mismatch()
        }
        if (reader && options.runtimeFence === reader.fence) return readingPort(reader.fence, false)(method, params, options)
        const { client, fence, release, retire } = await this.borrow(source, options.signal)
        try {
          if (method === 'runtime.owner.identity') return await client.call(method, { expectedRuntimeId: source.runtimeId } as typeof params, options)
          const runtimeFence = options.runtimeFence ?? fence
          return await client.call(method, params, { ...options, runtimeFence })
        } catch (cause) {
          retire(cause, fence, options.runtimeFence)
          throw cause
        } finally { release() }
      },
      subscribe: async (method, params, handlers) => {
        validate(handlers)
        if (handlers.credentials || handlers.forwarding) throw new AgentMuxError('This Mesh connection uses the original device authorization.', 'CONTROL_PERMISSION_DENIED')
        const { client, fence, release, retire } = await this.borrow(source, handlers.signal)
        try {
          const runtimeFence = handlers.runtimeFence ?? fence
          const subscription = await client.subscribe(method, params, { ...handlers, runtimeFence, onEnd: error => {
            retire(error, fence, runtimeFence)
            release()
            handlers.onEnd?.(error)
          } })
          return { subscriptionId: subscription.subscriptionId, dispose: async () => {
            try { await subscription.dispose() } finally { release() }
          } }
        } catch (cause) { retire(cause, fence, handlers.runtimeFence); release(); throw cause }
      }
    }
    const retainedRpc = {
      call: <M extends AgentMuxRpcMethod>(method: M, params: AgentMuxRpcParams<M>, context: AgentMuxRpcCallContext = {}) => rpc.call(method, params, {
        ...(context.signal ? { signal: context.signal } : {}), ...(context.runtimeFence ? { runtimeFence: context.runtimeFence } : {}),
        ...(context.caller ? { credentials: context.caller } : {}), ...(context.forwarding ? { forwarding: context.forwarding } : {})
      }), subscribe: rpc.subscribe
    }
    return { rpc, retainedRpc, assertCurrent, isCurrent, retainReader, readingFence, acquireReadingFence, viewReleasePort }
  }

  async dispose() {
    this.generation++
    const entries = [...this.entries.values()]
    this.entries.clear()
    for (const entry of entries) entry.controller.abort()
    await Promise.all(entries.map(({ opening }) => opening.then(({ client }) => client.dispose(), () => {})))
  }
}
