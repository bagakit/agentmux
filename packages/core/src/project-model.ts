import { AgentMuxError } from './errors.js'
import { homeZoneId } from './space-identity.js'
import type { AgentMuxSpaceFact, AgentMuxZoneFact } from './space-control.js'
import type { AgentMuxSpatialGraph, SpatialJson } from './spatial-graph.js'

/** A read model over original spatial facts. No layout or Session scan is required. */
export type ProjectGraph = Pick<AgentMuxSpatialGraph, 'spaces' | 'zones' | 'bindings' | 'resources'>

export type ProjectIdentity = {
  spaceId: string
  hostId: string
  name: string
  /** Project description or root. Use a selected Zone for file operations. */
  directoryPath: string
  /** Folder resource identity and managed content are independent capabilities. */
  projectId?: string
  categoryId?: string
}

export type ProjectFact = ProjectIdentity & {
  zoneIds: string[]
  /** Bound directory and worktree Zones on this Host. Files still confirms physical access. */
  directoryZoneIds: string[]
  topicZoneIds: string[]
  ownedTopicZoneIds: string[]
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
  if (space.kind !== 'container' && space.kind !== 'folder' || space.topicId !== undefined) return
  const data = descriptor(graph.resources['space:' + space.spaceId])
  if (data?.kind === 'topic-category' && contentId(data.categoryId) &&
      data.spaceId === space.spaceId && data.hostId === space.hostId && data.directoryPath === space.directoryPath &&
      typeof data.title === 'string') return data.categoryId
}

/** One Space can have both a directory registration and a managed description. */
export function projectSpace(graph: ProjectGraph, space: AgentMuxSpaceFact | undefined): ProjectIdentity | undefined {
  if (!space) return
  const projectId = space.kind === 'folder' && space.projectId || undefined
  const category = categoryId(graph, space)
  if (!projectId && !category) return
  const { spaceId, hostId, name, directoryPath } = space
  return { spaceId, hostId, name, directoryPath, ...(projectId ? { projectId } : {}), ...(category ? { categoryId: category } : {}) }
}

export function isProjectSpace(graph: ProjectGraph, space: AgentMuxSpaceFact | undefined): space is AgentMuxSpaceFact & { kind: 'folder' | 'container' } {
  return projectSpace(graph, space) !== undefined
}

/** Merge confirmed observations of the same Project. Callers retain the category descriptor separately. */
export function mergeProjectSpace(current: AgentMuxSpaceFact | undefined, incoming: AgentMuxSpaceFact): AgentMuxSpaceFact {
  if (!current) return { ...incoming }
  if (current.spaceId !== incoming.spaceId || current.hostId !== incoming.hostId || current.directoryPath !== incoming.directoryPath ||
      current.topicId !== undefined || incoming.topicId !== undefined ||
      current.kind !== 'folder' && current.kind !== 'container' || incoming.kind !== 'folder' && incoming.kind !== 'container' ||
      current.projectId && incoming.projectId && current.projectId !== incoming.projectId)
    throw new AgentMuxError('The Project observations identify different resources. Inspect the original Space before registering this change.', 'SPACE_RESOURCE_CHANGED')
  if (current.kind === incoming.kind) return { ...incoming, projectId: incoming.projectId ?? current.projectId }
  const folder = incoming.kind === 'folder' ? incoming : current
  const category = incoming.kind === 'container' ? incoming : current
  return { ...folder, name: category.name }
}

/** Requires an explicit binding. The physical resource is checked separately by the Files owner. */
export function isProjectDirectory(project: Pick<ProjectIdentity, 'hostId'>, zone: AgentMuxZoneFact): boolean {
  return project.hostId === zone.hostId && !!zone.directoryPath && (zone.kind === 'directory' || zone.kind === 'worktree')
}

/** Metadata from the Host is keyed by original Zone and verified against its content ID. */
export function projectCatalog(graph: ProjectGraph, metadata?: ProjectTopicMetadata): ProjectCatalog {
  const projects = new Map<string, ProjectFact>()
  const spaces = new Map<string, AgentMuxSpaceFact>()
  for (const space of graph.spaces) {
    spaces.set(space.spaceId, space)
    const identity = projectSpace(graph, space)
    if (identity) projects.set(space.spaceId, { ...identity, zoneIds: [], directoryZoneIds: [], topicZoneIds: [], ownedTopicZoneIds: [] })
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
    for (const project of members) {
      project.zoneIds.push(zoneId)
      if (isProjectDirectory(project, zone)) project.directoryZoneIds.push(zoneId)
    }
    const value = graph.resources['zone:' + zoneId]
    const origin = descriptor(value)
    const original = typeof origin?.spaceId === 'string' ? spaces.get(origin.spaceId) : undefined
    if (origin?.contentKind === 'mote' || original?.kind === 'mote') continue
    const resource = { zoneId, workspaceId, hostId, directoryPath }
    const spaceIds = members.map(project => project.spaceId)
    let topic: ProjectTopicFact
    if (projectTopic) {
      // A legacy Zone without a descriptor used its sole binding. Never infer a replacement
      // owner if the original record is inconsistent or other bindings are unresolved.
      const ownerId = value === undefined && bindings.length === 1 ? bindings[0] : origin?.spaceId
      const owner = members.find(item => item.spaceId === ownerId)
      const confirmed = owner && (hostId === null || hostId === owner.hostId) && (value === undefined ||
        origin?.workspaceId === workspaceId && origin.contentKind === undefined && origin.topicId === undefined &&
        (origin.directoryPath === undefined || directoryPath === null || origin.directoryPath === directoryPath))
      topic = { ...resource, source: 'directory', topicId: projectTopic.topicId, title: projectTopic.title,
        archived: projectTopic.archived ?? false, spaceIds, ownerSpaceId: confirmed ? owner.spaceId : null }
    } else {
      if (zone.kind !== 'home' && zone.kind !== 'unknown' ||
          origin?.contentKind !== 'topic' || typeof origin.spaceId !== 'string' || !origin.spaceId ||
          origin.workspaceId !== workspaceId || homeZoneId(origin.spaceId) !== zoneId) continue
      const originalId = original?.kind === 'topic' ? original.topicId : undefined
      const topicId = origin.topicId === undefined ? originalId : origin.topicId
      if (!contentId(topicId) || originalId !== undefined && originalId !== topicId) continue
      // An explicit owner that is no longer bound never falls back to a display reference.
      const explicit = Object.hasOwn(origin, 'ownerSpaceId')
      const candidates = members.filter(project => project.hostId === hostId &&
        (explicit ? project.spaceId === origin.ownerSpaceId : !!project.categoryId))
      const content = metadata?.get(zoneId)
      const verified = content?.topicId === topicId ? content : undefined
      topic = { ...resource, source: 'managed', topicId, spaceIds,
        ownerSpaceId: candidates.length === 1 ? candidates[0]!.spaceId : null,
        title: verified?.title ?? null, archived: verified?.archived ?? null }
    }
    topics.push(topic)
    for (const project of members) {
      project.topicZoneIds.push(zoneId)
      if (topic.ownerSpaceId === project.spaceId) project.ownedTopicZoneIds.push(zoneId)
    }
  }
  return { projects: [...projects.values()], topics }
}

/** Resolve one existing Zone. Bulk readers should reuse projectCatalog for the whole observation. */
export function projectZoneTopic(graph: ProjectGraph, zone: AgentMuxZoneFact): ProjectTopicFact | undefined {
  const current = graph.zones.find(value => value.zoneId === zone.zoneId)
  if (!current) return
  return projectCatalog({ spaces: graph.spaces, zones: [current], bindings: graph.bindings, resources: graph.resources }).topics[0]
}
