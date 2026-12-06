import { homeZoneId } from './space-identity.js'
import type { AgentMuxSpaceFact, AgentMuxZoneFact } from './space-control.js'
import type { AgentMuxSpatialGraph, SpatialJson } from './spatial-graph.js'

/** A read model over original spatial facts. No layout or Session scan is required. */
export type ProjectGraph = Pick<AgentMuxSpatialGraph, 'spaces' | 'zones' | 'bindings' | 'resources'>

export type ProjectFact = {
  spaceId: string
  hostId: string
  name: string
  /** Project description or root. Use a selected Zone for file operations. */
  directoryPath: string
  categoryId?: string
  zoneIds: string[]
  topicZoneIds: string[]
}

export type ProjectTopicFact = {
  topicId: string
  zoneId: string
  /** Membership can include a reference. Only the owner may change the Topic. */
  spaceIds: string[]
  ownerSpaceId: string | null
  source: 'managed' | 'directory'
  title: string | null
  archived: boolean | null
  hostId: string | null
  workspaceId: string
  directoryPath: string | null
}

export type ProjectCatalog = { projects: ProjectFact[]; topics: ProjectTopicFact[] }
export type ProjectTopicMetadata = ReadonlyMap<string, { topicId: string; title: string; archived?: boolean }>

function descriptor(value: SpatialJson | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

// Host content IDs may predate the product ID format. Reject malformed values per record.
function contentId(value: SpatialJson | undefined): value is string {
  return typeof value === 'string' && !!value.trim() && !/[\0\r\n]/u.test(value)
}

/** A container alone can also be Scratch or an unresolved Space. */
function categoryId(graph: ProjectGraph, space: AgentMuxSpaceFact): string | undefined {
  if (space.kind !== 'container') return
  const data = descriptor(graph.resources['space:' + space.spaceId])
  if (data?.kind === 'topic-category' && contentId(data.categoryId) &&
      data.spaceId === space.spaceId && data.hostId === space.hostId && data.directoryPath === space.directoryPath &&
      typeof data.title === 'string') return data.categoryId
}

export function isProjectSpace(graph: ProjectGraph, space: AgentMuxSpaceFact | undefined): space is AgentMuxSpaceFact & { kind: 'folder' | 'container' } {
  return !!space && (space.kind === 'folder' && !!space.projectId || categoryId(graph, space) !== undefined)
}

/** Metadata from the Host is keyed by original Zone and verified against its content ID. */
export function projectCatalog(graph: ProjectGraph, metadata?: ProjectTopicMetadata): ProjectCatalog {
  const projects = new Map<string, ProjectFact>()
  const spaces = new Map<string, AgentMuxSpaceFact>()
  for (const space of graph.spaces) {
    spaces.set(space.spaceId, space)
    if (!isProjectSpace(graph, space)) continue
    const { spaceId, hostId, name, directoryPath } = space
    const category = categoryId(graph, space)
    projects.set(spaceId, { spaceId, hostId, name, directoryPath, ...(category ? { categoryId: category } : {}),
      zoneIds: [], topicZoneIds: [] })
  }
  const membership = new Map<string, string[]>()
  for (const binding of graph.bindings) {
    const members = membership.get(binding.zoneId)
    if (members) members.push(binding.spaceId)
    else membership.set(binding.zoneId, [binding.spaceId])
  }
  const topics: ProjectTopicFact[] = []
  for (const zone of graph.zones) {
    const { zoneId, workspaceId, hostId, directoryPath, projectTopic } = zone
    const bindings = membership.get(zoneId) ?? []
    const members = bindings.flatMap(id => projects.get(id) ?? [])
    for (const project of members) project.zoneIds.push(zoneId)
    const value = graph.resources['zone:' + zoneId]
    const origin = descriptor(value)
    const original = typeof origin?.spaceId === 'string' ? spaces.get(origin.spaceId) : undefined
    if (origin?.contentKind === 'mote' || original?.kind === 'mote') continue
    const resource = { zoneId, workspaceId, hostId, directoryPath }
    const spaceIds = members.map(project => project.spaceId)
    if (projectTopic) {
      // A legacy Zone without a descriptor used its sole binding. Never infer a replacement
      // owner if the original record is inconsistent or other bindings are unresolved.
      const ownerId = value === undefined && bindings.length === 1 ? bindings[0] : origin?.spaceId
      const owner = members.find(item => item.spaceId === ownerId)
      const confirmed = owner && (hostId === null || hostId === owner.hostId) && (value === undefined ||
        origin?.workspaceId === workspaceId && origin.contentKind === undefined && origin.topicId === undefined &&
        (origin.directoryPath === undefined || directoryPath === null || origin.directoryPath === directoryPath))
      topics.push({ ...resource, source: 'directory', topicId: projectTopic.topicId, title: projectTopic.title,
        archived: projectTopic.archived ?? false, spaceIds, ownerSpaceId: confirmed ? owner.spaceId : null })
    } else {
      if (zone.kind !== 'home' && zone.kind !== 'unknown' ||
          origin?.contentKind !== 'topic' || typeof origin.spaceId !== 'string' || !origin.spaceId ||
          origin.workspaceId !== workspaceId || homeZoneId(origin.spaceId) !== zoneId) continue
      const originalId = original?.kind === 'topic' ? original.topicId : undefined
      const topicId = origin.topicId === undefined ? originalId : origin.topicId
      if (!contentId(topicId) || originalId !== undefined && originalId !== topicId) continue
      const candidates = members.filter(project => project.categoryId && project.hostId === hostId)
      const content = metadata?.get(zoneId)
      const verified = content?.topicId === topicId ? content : undefined
      topics.push({ ...resource, source: 'managed', topicId, spaceIds,
        ownerSpaceId: candidates.length === 1 ? candidates[0]!.spaceId : null,
        title: verified?.title ?? null, archived: verified?.archived ?? null })
    }
    for (const project of members) project.topicZoneIds.push(zoneId)
  }
  return { projects: [...projects.values()], topics }
}

/** Resolve one existing Zone. Bulk readers should reuse projectCatalog for the whole observation. */
export function projectZoneTopic(graph: ProjectGraph, zone: AgentMuxZoneFact): ProjectTopicFact | undefined {
  const current = graph.zones.find(value => value.zoneId === zone.zoneId)
  if (!current) return
  return projectCatalog({ spaces: graph.spaces, zones: [current], bindings: graph.bindings, resources: graph.resources }).topics[0]
}
