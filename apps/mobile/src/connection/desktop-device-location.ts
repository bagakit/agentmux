import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { parseNodePublishingResult } from '@agentmux/core/node-publishing'
import type { ConnectionOffer } from '@agentmux/relay/offer'
import type { ReadCurrentDesktopWorkface } from './desktop-device-connection'

type DeviceConnection = { client: AgentMuxHostedClient; relay: ConnectionOffer['relay']; readCurrentWorkface?: ReadCurrentDesktopWorkface }
let connected: DeviceConnection | null
const readers = new Map<string, AbortController>()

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
