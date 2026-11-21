import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { HostedRelayRpcPort } from '@agentmux/core/relay-hosted'
import { parseNodePublishingResult } from '@agentmux/core/node-publishing'
import { parseConnectionOfferUrl, type ConnectionOffer } from '@agentmux/relay/offer'
import type { ReadCurrentDesktopWorkface } from './desktop-device-connection'
import { existingDeviceRelayIdentity } from './relay-identity'

type DeviceConnection = { client: AgentMuxHostedClient; relay: ConnectionOffer['relay']; readCurrentWorkface?: ReadCurrentDesktopWorkface }
let connected: DeviceConnection | null
const readers = new Map<string, AbortController>()

/** A saved device read never provisions a key or subscribes to a Hosted workface. */
export async function readPairedDeviceLocation(link: string) {
  const offer = parseConnectionOfferUrl(link)
  if (!offer) return null
  const keyPair = await existingDeviceRelayIdentity()
  if (!keyPair) return null
  const rpc = new HostedRelayRpcPort({ offer, keyPair })
  const input = { hostId: 'local' }
  try {
    const result = await rpc.forward('node.inspect', input, { signal: AbortSignal.timeout(5000) })
    const { node } = parseNodePublishingResult('node.inspect', result, input)
    return { node, location: null }
  } finally { rpc.dispose() }
}

/** Only the current authenticated device workface can supply map facts. */
export function bindDesktopNodeLocation(client: AgentMuxHostedClient | null, relay?: ConnectionOffer['relay'], readCurrentWorkface?: ReadCurrentDesktopWorkface) {
  for (const reader of readers.values()) reader.abort()
  connected = client && relay ? { client, relay, ...(readCurrentWorkface ? { readCurrentWorkface } : {}) } : null
}

async function readWorkface<T>(token: string, read: (original: DeviceConnection, forward: NonNullable<AgentMuxHostedClient['forwardRpc']>, signal: AbortSignal) => Promise<T>) {
  const original = connected
  if (!original?.client.forwardRpc) return null
  const controller = new AbortController()
  readers.set(token, controller)
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
    const result = await read(original, original.client.forwardRpc, signal)
    signal.throwIfAborted()
    return connected === original ? result : null
  } finally { readers.delete(token) }
}

Object.assign(window, {
  readOriginalNodeLocation(token: string) {
    return readWorkface(token, async (_client, forward, signal) => {
      const input = { hostId: 'local' }
      const result = await forward('node.location', input, { signal })
      return parseNodePublishingResult('node.location', result, input)
    })
  },
  readOriginalDeviceWorkface(token: string) {
    return readWorkface(token, async ({ client, relay, readCurrentWorkface }, forward, signal) => {
      const original = client.runtimeOwnerIdentity()
      if (!original) return null
      const fence = { runtimeId: original.runtimeId, ownerInstanceId: original.ownerInstanceId }
      if (readCurrentWorkface) return await readCurrentWorkface(fence, signal)
      const { owner } = await forward('runtime.bootstrap', { consumerId: token, fence, agentSessionIds: [] }, { signal }, fence)
      // The scoped bootstrap rechecks authority. The current reader owns first-state confirmation.
      const observation = client.sessionObservation()
      return observation.state === 'ready' && observation.hasSnapshot &&
        owner.availability === 'connected' && owner.runtimeId === fence.runtimeId && owner.ownerInstanceId === fence.ownerInstanceId
        ? { runtimeId: owner.runtimeId, relay } : null
    })
  },
  cancelNodeLocationRead(token: string) { readers.get(token)?.abort() },
  cancelDeviceWorkfaceRead(token: string) { readers.get(token)?.abort() },
})
