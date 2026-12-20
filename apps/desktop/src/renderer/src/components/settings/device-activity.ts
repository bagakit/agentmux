import type { AgentMuxRpcResult } from '@agentmux/core'

/** Only observations from the original Host count. Pairing, disconnect and refresh times do not. */
export function lastDeviceActivity(device: AgentMuxRpcResult<'device.ls'>['devices'][number]): number | undefined {
  const times = [device.lastSeenAt, device.connection?.observedAt, device.connection?.connectedAt]
    .filter((time): time is number => time !== undefined)
  return times.length ? Math.max(...times) : undefined
}
