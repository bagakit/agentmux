import type { AgentMuxRpcClient, AgentMuxRuntimeFence } from '@agentmux/core'
import type { SpaceMountMethods } from '../shared/space-mount'

/** Both observations belong to the same original device. A headless Core may
 * not have a connected Desktop settings owner. Its verified home still applies. */
export async function readSpacePathStyle(rpc: Pick<AgentMuxRpcClient, 'call'>,
  runtimeFence: AgentMuxRuntimeFence, signal?: AbortSignal): Promise<SpaceMountMethods['pathStyle']['result']> {
  const options = signal ? { signal, runtimeFence } : { runtimeFence }
  const key = 'copyPathsAsAbsolute'
  const [home, settings] = await Promise.all([
    rpc.call('settings.hosts.home', { hostId: 'local' }, options),
    rpc.call('settings.inspect', { target: key }, options).catch(() => undefined)
  ])
  signal?.throwIfAborted()
  const preference = settings?.entries.find(entry => entry.key === key)
  return { runtimeId: runtimeFence.runtimeId, home: home.homeDirectory,
    ...(preference?.kind === 'boolean' ? { copyPathsAsAbsolute: preference.value } : {}) }
}
