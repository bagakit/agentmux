import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { DeviceWorkfaceStore } from '../recovery/device-workface'
import { parseMobileKnowledgeDraftScope, type MobileKnowledgeDraftScope } from '../recovery/knowledge-drafts'

export type TopicsRpc = NonNullable<AgentMuxHostedClient['forwardRpc']>

/** Observe the client and workface that own the original Topics connection. */
export function readTopicsSource(client: AgentMuxHostedClient | null, owner: DeviceWorkfaceStore):
  { scope: MobileKnowledgeDraftScope; ownerInstanceId: string } | null {
  try {
    const runtime = client?.runtimeOwnerIdentity(), { host } = owner.snapshotIdentity()
    if (!runtime || runtime.availability !== 'connected' || !runtime.ownerInstanceId) return null
    return { scope: parseMobileKnowledgeDraftScope({ origin: host?.origin || owner.snapshotNavigation().workface.hostUrl || location.origin,
      runtimeId: runtime.runtimeId, deviceHostId: host?.hostId ?? null }), ownerInstanceId: runtime.ownerInstanceId }
  } catch { return null }
}
