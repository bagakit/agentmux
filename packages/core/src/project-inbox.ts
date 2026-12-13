import { AgentMuxError } from './errors.js'
import { INBOX_CATEGORY_ID, projectDescription } from './project-model.js'
import { groupIds } from './spatial-layout.js'
import { directoryIdentity } from './space-identity.js'
import type { AgentMuxSpatialGraph, SpatialJson } from './spatial-graph.js'

type ScratchSource = { workspaceId: string; hostId: string; workspacePath: string; surveyZoneIds?: ReadonlySet<string> }

function record(value: SpatialJson | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

/** Only original Scratch directory Zones with an Agent workface need a default Project. */
export function inboxCandidateZoneIds(graph: AgentMuxSpatialGraph, { workspaceId, hostId, workspacePath, surveyZoneIds }: ScratchSource): string[] {
  if (!surveyZoneIds) return []
  const spaceId = directoryIdentity(hostId, workspacePath)
  const scratch = graph.spaces.find(space => space.spaceId === spaceId)
  if (scratch?.kind !== 'container' || scratch.hostId !== hostId || scratch.directoryPath !== workspacePath ||
      scratch.topicId !== undefined || scratch.projectId !== null || projectDescription(graph, scratch)) return []

  const candidates = new Set<string>()
  for (const zone of graph.zones) {
    if (surveyZoneIds.has(zone.zoneId) || zone.workspaceId !== workspaceId || zone.hostId !== hostId || zone.kind !== 'directory' ||
        zone.directoryPath !== workspacePath || zone.projectTopic || zone.issue) continue
    const source = record(graph.resources['zone:' + zone.zoneId])
    if (source?.spaceId !== spaceId || source.workspaceId !== workspaceId ||
        source.workspacePath !== undefined && source.workspacePath !== workspacePath ||
        source.directoryPath !== undefined && source.directoryPath !== workspacePath ||
        source.inboxMigrated !== undefined || source.topicId !== undefined || source.contentKind !== undefined || source.ownerSpaceId !== undefined) continue
    candidates.add(zone.zoneId)
  }
  if (!candidates.size) return []
  for (const binding of graph.bindings) if (binding.spaceId !== spaceId) candidates.delete(binding.zoneId)
  for (const item of graph.survey?.items ?? []) candidates.delete(item.zoneId)
  if (!candidates.size) return []

  // Removing the last display intentionally retains the durable Tab.
  const displayed = new Set<string>()
  for (const layout of Object.values(graph.layouts)) {
    const visible = new Set(groupIds(layout.root))
    for (const group of layout.groups) if (visible.has(group.id))
      for (const id of group.tabOrder) displayed.add(id)
  }
  // A Browser can share an Agent workface. Only an Agent in the exact original Tab establishes eligibility.
  const agents = new Map(graph.regions.filter(region => region.kind === 'agent').map(region => [region.regionId, region.tabId]))
  const working = new Set<string>()
  for (const tab of graph.tabs) {
    if (!tab.zoneId || !candidates.has(tab.zoneId)) continue
    const source = record(graph.resources['tab:' + tab.tabId])
    const original = record(source?.space)
    if (tab.workspaceId !== workspaceId || source?.topicId !== undefined ||
        source?.space !== undefined && (original?.zoneId !== tab.zoneId || original.spaceId !== spaceId)) {
      candidates.delete(tab.zoneId)
    } else if (displayed.has(tab.tabId) && tab.regionIds.some(id => agents.get(id) === tab.tabId)) working.add(tab.zoneId)
  }
  return [...candidates].filter(id => working.has(id))
}

/** The original owner commits this projection together with any new Inbox description. */
export function planInboxBindings(graph: AgentMuxSpatialGraph, input: ScratchSource & { spaceId: string }) {
  const { spaceId, hostId } = input
  const target = graph.spaces.find(space => space.spaceId === spaceId)
  const inbox = target && projectDescription(graph, target)
  if (!inbox || inbox.categoryId !== INBOX_CATEGORY_ID || inbox.hostId !== hostId || inbox.readError)
    throw new AgentMuxError('Confirm the original Inbox project on this Host before adding workfaces.', 'SPACE_TARGET_CHANGED')
  const zoneIds = inboxCandidateZoneIds(graph, input)
  if (!zoneIds.length) return { graph, zoneIds }
  const bindings = graph.bindings.concat(zoneIds.map(zoneId => ({ spaceId, zoneId })))
  // A later explicit unbind must survive maintenance and restart.
  const resources = { ...graph.resources }
  for (const zoneId of zoneIds) {
    const key = 'zone:' + zoneId
    resources[key] = { ...record(resources[key]), inboxMigrated: true }
  }
  return { graph: { ...graph, bindings, resources }, zoneIds }
}
