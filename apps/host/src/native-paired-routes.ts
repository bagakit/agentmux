import { dirname, isAbsolute } from 'node:path'
import { connectAgentMuxRpc, type AgentMuxRpcResult, type connectSshAgentMux } from '@agentmux/core'
import { loadNativeRelayClientKeyPair } from '@agentmux/core/relay-identity'
import { savedDeviceRoutes, type DeviceRoute } from './mesh-device-link.js'
import { readProfileDeviceLinks, workbenchProfile } from './workbench-profile.js'

type PairedRoutes = NonNullable<Parameters<typeof connectSshAgentMux>[0]['pairedRoutes']>

export async function openNativeDeviceConnection(offer: AgentMuxRpcResult<'mesh.group.link'>['offer'], signal: AbortSignal) {
  const key = await loadNativeRelayClientKeyPair({ createIfMissing: false, signal })
  signal.throwIfAborted()
  return await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer }, relayKeyPair: key })
}

export function nativePairedRoutes(read: (runtimeId: string) => Promise<DeviceRoute[]>): PairedRoutes {
  return async runtimeId => (await read(runtimeId)).map(({ offer }) => signal => openNativeDeviceConnection(offer, signal))
}

/** The standalone Host receives the original app configuration at launch.
 * No user-directory search, initialization, legacy import or second pairing store. */
export function profilePairedRoutes(configuration: string | undefined): PairedRoutes | undefined {
  if (!configuration || !isAbsolute(configuration)) return
  const profile = workbenchProfile(dirname(configuration))
  if (profile.configuration !== configuration) return
  return nativePairedRoutes(async runtimeId => savedDeviceRoutes(await readProfileDeviceLinks(profile.workbench), runtimeId))
}
