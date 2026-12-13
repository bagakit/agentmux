import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { GoalVerificationTarget } from '@agentmux/demand/discussion'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { ExistingAgentTarget } from './session-presentation'

/** Capture the selected location once. The Host rechecks both placement and recipient before dispatch. */
export function verificationMote(graph: AgentMuxSpatialGraph | null, hostId: string | undefined, topicId: string) {
  if (!graph || !hostId) return null
  const spaces = graph.spaces.filter(space => space.kind === 'mote' && space.hostId === hostId && space.topicId === topicId)
  if (spaces.length !== 1) return null
  const spaceId = spaces[0]!.spaceId
  const connected = new Set(graph.bindings.filter(link => link.spaceId === spaceId).map(link => link.zoneId))
  const zones = graph.zones.filter(zone => zone.kind === 'home' && zone.hostId === hostId &&
    zone.workspaceId === SCRATCH_WORKSPACE_ID && connected.has(zone.zoneId))
  return zones.length === 1 ? { kind: 'mote' as const, spaceId, zoneId: zones[0]!.zoneId } : null
}

export function verificationAgent(graph: AgentMuxSpatialGraph | null, target: ExistingAgentTarget): GoalVerificationTarget | null {
  const { hostId, sessionId: agentSessionId } = target
  const region = graph?.regions.find(item => item.kind === 'agent' && item.execution?.hostId === hostId && item.agentSessionId === agentSessionId)
  return region ? { kind: 'agent', hostId, agentSessionId, tabId: region.tabId, regionId: region.regionId } : null
}
