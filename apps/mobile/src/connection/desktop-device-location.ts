import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import { parseNodePublishingResult } from '@agentmux/core/node-publishing'

let connected: AgentMuxHostedClient | null
const readers = new Map<string, AbortController>()

/** Only the current authenticated device workface can supply map facts. */
export function bindDesktopNodeLocation(client: AgentMuxHostedClient | null) {
  if (client === connected) return
  for (const reader of readers.values()) reader.abort()
  connected = client
}

async function readWorkface<T>(token: string, read: (client: AgentMuxHostedClient, forward: NonNullable<AgentMuxHostedClient['forwardRpc']>, signal: AbortSignal) => Promise<T>) {
  const client = connected
  if (!client?.forwardRpc) return null
  const controller = new AbortController()
  readers.set(token, controller)
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
    const result = await read(client, client.forwardRpc, signal)
    signal.throwIfAborted()
    return connected === client ? result : null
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
    return readWorkface(token, async (client, forward, signal) => {
      const original = client.runtimeOwnerIdentity()
      if (!original) return null
      const fence = { runtimeId: original.runtimeId, ownerInstanceId: original.ownerInstanceId }
      const { owner } = await forward('runtime.bootstrap', { consumerId: token, fence, agentSessionIds: [] }, { signal }, fence)
      return owner.availability === 'connected' && owner.runtimeId === fence.runtimeId && owner.ownerInstanceId === fence.ownerInstanceId ? owner.runtimeId : null
    })
  },
  cancelNodeLocationRead(token: string) { readers.get(token)?.abort() },
  cancelDeviceWorkfaceRead(token: string) { readers.get(token)?.abort() },
})
