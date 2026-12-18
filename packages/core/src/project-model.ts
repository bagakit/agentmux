import { AgentMuxError } from './errors.js'
import type { TopicCategory } from './public-rpc-topics.js'
import { homeZoneId } from './space-identity.js'
import { projectTopicMaterials, type ProjectTopicMaterials } from './project-topic-address.js'
import type { AgentMuxSpaceFact, AgentMuxZoneFact } from './space-control.js'
import type { AgentMuxSpatialGraph, SpatialJson } from './spatial-graph.js'

export type { ProjectTopicMaterials } from './project-topic-address.js'

/** Inbox keeps the original default Project identity. A user-selected name always wins. */
export const INBOX_CATEGORY_ID = '00000000-0000-4000-8000-000000000000'
export const INBOX_TITLE = 'Inbox'
export const LEGACY_INBOX_TITLE = '未分类'

export function inboxProjectTitle(categoryId: string | undefined, title: string): string {
  return categoryId === INBOX_CATEGORY_ID && title === LEGACY_INBOX_TITLE ? INBOX_TITLE : title
}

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
  /** Paths relative to this Zone. Files confirms whether the materials exist. */
  materials: ProjectTopicMaterials | null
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
export function projectDescription(graph: ProjectGraph, space: AgentMuxSpaceFact): TopicCategory | undefined {
  if (space.kind !== 'container' && space.kind !== 'folder' || space.topicId !== undefined) return
  const data = descriptor(graph.resources['space:' + space.spaceId])
  if (data?.kind === 'topic-category' && contentId(data.categoryId) &&
      data.spaceId === space.spaceId && data.hostId === space.hostId && data.directoryPath === space.directoryPath &&
      typeof data.title === 'string') {
    return { categoryId: data.categoryId, spaceId: space.spaceId, hostId: space.hostId,
      directoryPath: space.directoryPath, title: inboxProjectTitle(data.categoryId, data.title),
      revision: typeof data.revision === 'string' ? data.revision : null,
      ...(typeof data.readError === 'string' ? { readError: data.readError } : {}) }
  }
}

/** One Space can have both a directory registration and a managed description. */
export function projectSpace(graph: ProjectGraph, space: AgentMuxSpaceFact | undefined): ProjectIdentity | undefined {
  if (!space) return
  const projectId = space.kind === 'folder' && space.projectId || undefined
  const category = projectDescription(graph, space)?.categoryId
  if (!projectId && !category) return
  const { spaceId, hostId, name, directoryPath } = space
  return { spaceId, hostId, name: inboxProjectTitle(category, name), directoryPath, ...(projectId ? { projectId } : {}), ...(category ? { categoryId: category } : {}) }
}

export function isProjectSpace(graph: ProjectGraph, space: AgentMuxSpaceFact | undefined): space is AgentMuxSpaceFact & { kind: 'folder' | 'container' } {
  return projectSpace(graph, space) !== undefined
}

function projectSpaceCandidate(current: AgentMuxSpaceFact | undefined, incoming: AgentMuxSpaceFact): AgentMuxSpaceFact | undefined {
  if (!current) return { ...incoming }
  if (current.spaceId !== incoming.spaceId || current.hostId !== incoming.hostId || current.directoryPath !== incoming.directoryPath ||
      current.topicId !== undefined || incoming.topicId !== undefined ||
      current.kind !== 'folder' && current.kind !== 'container' || incoming.kind !== 'folder' && incoming.kind !== 'container' ||
      current.projectId && incoming.projectId && current.projectId !== incoming.projectId) return
  if (current.kind === incoming.kind) return { ...incoming, projectId: incoming.projectId ?? current.projectId }
  const folder = incoming.kind === 'folder' ? incoming : current
  const category = incoming.kind === 'container' ? incoming : current
  return { ...folder, name: category.name }
}

/** Merge confirmed observations of the same Project. Callers retain the category descriptor separately. */
export function mergeProjectSpace(current: AgentMuxSpaceFact | undefined, incoming: AgentMuxSpaceFact): AgentMuxSpaceFact {
  const candidate = projectSpaceCandidate(current, incoming)
  if (!candidate) throw new AgentMuxError('The Project observations identify different resources. Inspect the original Space before registering this change.', 'SPACE_RESOURCE_CHANGED')
  return candidate
}

export function categorySpaceFact(category: TopicCategory): AgentMuxSpaceFact {
  return { spaceId: category.spaceId, kind: 'container', name: inboxProjectTitle(category.categoryId, category.title), hostId: category.hostId,
    directoryPath: category.directoryPath, projectId: null, ...(category.readError ? { issue: category.readError } : {}) }
}

export function categoryResource(category: TopicCategory): SpatialJson {
  return { kind: 'topic-category', ...category }
}

/** A conflicting observation cannot replace another Space in a read-only projection. */
export function projectDescriptionSpace(current: AgentMuxSpaceFact | undefined, category: TopicCategory): AgentMuxSpaceFact | undefined {
  return contentId(category.categoryId) ? projectSpaceCandidate(current, categorySpaceFact(category)) : undefined
}

/** Requires an explicit binding. The physical resource is checked separately by the Files owner. */
export function isProjectDirectory(project: Pick<ProjectIdentity, 'hostId'>, zone: AgentMuxZoneFact): boolean {
  return project.hostId === zone.hostId && !!zone.directoryPath && (zone.kind === 'directory' || zone.kind === 'worktree')
}

// Reads expose null for both an unclaimed Home and an unresolved claim. Only the former
// can take its first owner. Resolve both cases from the same original descriptor and bindings.
function resolveTopic(zone: AgentMuxZoneFact, bindings: string[], members: ProjectIdentity[],
  spaces: Map<string, AgentMuxSpaceFact>, resources: ProjectGraph['resources'], metadata?: ProjectTopicMetadata) {
  const { zoneId, workspaceId, hostId, directoryPath, projectTopic } = zone
  const value = resources['zone:' + zoneId]
  const origin = descriptor(value)
  const original = typeof origin?.spaceId === 'string' ? spaces.get(origin.spaceId) : undefined
  if (origin?.contentKind === 'mote' || original?.kind === 'mote') return
  const resource = { zoneId, workspaceId, hostId, directoryPath }
  const located = !!hostId && !!workspaceId && !!directoryPath
  const spaceIds = members.map(project => project.spaceId)
  let topic: ProjectTopicFact
  let unclaimed = false
  let contentSpaceId: string | null = null
  if (projectTopic) {
    // A legacy Zone without a descriptor used its sole binding. Never infer a replacement
    // owner if the original record is inconsistent or other bindings are unresolved.
    const ownerId = value === undefined && bindings.length === 1 ? bindings[0] : origin?.spaceId
    const owner = members.find(item => item.spaceId === ownerId)
    const confirmed = owner && (hostId === null || hostId === owner.hostId) && (value === undefined ||
      origin?.workspaceId === workspaceId && origin.contentKind === undefined && origin.topicId === undefined &&
      (origin.directoryPath === undefined || directoryPath === null || origin.directoryPath === directoryPath))
    topic = { ...resource, source: 'directory', topicId: projectTopic.topicId, title: projectTopic.title,
      materials: located && (zone.kind === 'directory' || zone.kind === 'worktree')
        ? projectTopicMaterials('directory', projectTopic.topicId) : null,
      archived: projectTopic.archived ?? false, spaceIds, ownerSpaceId: confirmed ? owner.spaceId : null }
  } else {
    if (zone.kind !== 'home' && zone.kind !== 'unknown' ||
        origin?.contentKind !== 'topic' || typeof origin.spaceId !== 'string' || !origin.spaceId ||
        origin.workspaceId !== workspaceId || homeZoneId(origin.spaceId) !== zoneId) return
    const originalId = original?.kind === 'topic' ? original.topicId : undefined
    const topicId = origin.topicId === undefined ? originalId : origin.topicId
    if (!contentId(topicId) || originalId !== undefined && originalId !== topicId) return
    // An explicit owner that is no longer bound never falls back to a display reference.
    const explicit = Object.hasOwn(origin, 'ownerSpaceId')
    const candidates = members.filter(project => project.hostId === hostId &&
      (explicit ? project.spaceId === origin.ownerSpaceId : !!project.categoryId))
    if (zone.kind === 'home' && (!original || original.hostId === hostId &&
        (original.kind === 'topic' && original.topicId === topicId ||
         (original.kind === 'container' || original.kind === 'folder') && original.topicId === undefined && original.projectId === null &&
         original.directoryPath === directoryPath && resources['space:' + original.spaceId] === undefined)))
      contentSpaceId = origin.spaceId
    unclaimed = hostId !== null && (explicit
      ? contentSpaceId !== null && origin.ownerSpaceId === contentSpaceId
      : candidates.length === 0)
    const content = metadata?.get(zoneId)
    const verified = content?.topicId === topicId ? content : undefined
    topic = { ...resource, source: 'managed', topicId, spaceIds,
      materials: located && zone.kind === 'home' ? projectTopicMaterials('managed', topicId) : null,
      ownerSpaceId: candidates.length === 1 ? candidates[0]!.spaceId : null,
      title: verified?.title ?? null, archived: verified?.archived ?? null }
  }
  return { zone, topic, unclaimed, contentSpaceId }
}

/** Metadata from the Host is keyed by original Zone and verified against its content ID. */
export function projectCatalog(graph: ProjectGraph, metadata?: ProjectTopicMetadata): ProjectCatalog {
  return collectProjects(graph, metadata)
}

export function projectTopicClaims(graph: ProjectGraph) {
  const unclaimed = new Map<string, string | null>()
  const catalog = collectProjects(graph, undefined, unclaimed)
  return { catalog, unclaimed }
}

function collectProjects(graph: ProjectGraph, metadata?: ProjectTopicMetadata, unclaimed?: Map<string, string | null>): ProjectCatalog {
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
    const { zoneId } = zone
    const bindings = membership.get(zoneId) ?? []
    const members = bindings.flatMap(id => projects.get(id) ?? [])
    for (const project of members) {
      project.zoneIds.push(zoneId)
      if (isProjectDirectory(project, zone)) project.directoryZoneIds.push(zoneId)
    }
    const resolved = resolveTopic(zone, bindings, members, spaces, graph.resources, metadata)
    if (!resolved) continue
    const { topic } = resolved
    if (resolved.unclaimed) unclaimed?.set(zoneId, resolved.contentSpaceId)
    topics.push(topic)
    for (const project of members) {
      project.topicZoneIds.push(zoneId)
      if (topic.ownerSpaceId === project.spaceId) project.ownedTopicZoneIds.push(zoneId)
    }
  }
  return { projects: [...projects.values()], topics }
}

function topicAtZone(graph: ProjectGraph, zoneId: string) {
  const zone = graph.zones.find(value => value.zoneId === zoneId)
  if (!zone) return
  const spaces = new Map(graph.spaces.map(space => [space.spaceId, space]))
  const bindings = graph.bindings.filter(binding => binding.zoneId === zoneId).map(binding => binding.spaceId)
  const members = bindings.flatMap(id => projectSpace(graph, spaces.get(id)) ?? [])
  return resolveTopic(zone, bindings, members, spaces, graph.resources)
}

/** Resolve one existing Zone. Bulk readers should reuse projectCatalog for the whole observation. */
export function projectZoneTopic(graph: ProjectGraph, zone: AgentMuxZoneFact): ProjectTopicFact | undefined {
  return topicAtZone(graph, zone.zoneId)?.topic
}

export type ProjectTopicOrigin = { topicId: string; zoneId: string } & (
  | { source: 'directory'; ownerSpaceId: string }
  | { source: 'managed'; ownerSpaceId: string | null }
)

/** Check the caller's original Topic and owner against the graph that will be committed. */
export function originalTopicZone(graph: ProjectGraph, input: ProjectTopicOrigin): AgentMuxZoneFact {
  const current = topicAtZone(graph, input.zoneId)
  if (!current || current.topic.source !== input.source || current.topic.topicId !== input.topicId ||
      current.topic.ownerSpaceId !== input.ownerSpaceId || input.ownerSpaceId === null && !current.unclaimed)
    throw new AgentMuxError('Inspect the original Topic owner and binding. Its files and workface are kept.', 'PROJECT_TOPIC_OWNER_UNKNOWN')
  return current.zone
}
