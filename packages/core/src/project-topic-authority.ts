import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError } from './errors.js'
import { projectCatalog, projectDescription, type ProjectGraph } from './project-model.js'
import type { SpatialJson } from './spatial-graph.js'

function descriptor(value: SpatialJson | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

function conflict(zoneId: string): never {
  throw new AgentMuxError(`The original Topic in Zone ${zoneId} cannot be changed by a Space edit. Read project ls and use the original Topic operation. Files and workfaces are kept.`,
    'PROJECT_TOPIC_AUTHORITY_CONFLICT')
}

const identityFields = ['spaceId', 'workspaceId', 'directoryPath', 'contentKind', 'topicId', 'ownerSpaceId'] as const

function hasTopicIdentity(resource: ReturnType<typeof descriptor>) {
  return resource && (resource.contentKind === 'topic' || Object.hasOwn(resource, 'ownerSpaceId'))
}

function checkOriginalSpaces(previous: ProjectGraph, graph: ProjectGraph, references: Map<string, string>) {
  if (!references.size) return
  const spaces = new Map(graph.spaces.map(space => [space.spaceId, space]))
  for (const original of previous.spaces) {
    const zoneId = references.get(original.spaceId)
    if (!zoneId) continue
    const next = spaces.get(original.spaceId)
    if (!next || next.hostId !== original.hostId || next.directoryPath !== original.directoryPath ||
        next.kind !== original.kind || next.projectId !== original.projectId || next.topicId !== original.topicId ||
        projectDescription(previous, original)?.categoryId !== projectDescription(graph, next)?.categoryId)
      conflict(zoneId)
    references.delete(original.spaceId)
  }
  for (const [spaceId, zoneId] of references) if (spaces.has(spaceId)) conflict(zoneId)
}

function retainImplicitOwners(previous: ProjectGraph, graph: ProjectGraph, implicit: Set<string>, references: Map<string, string>) {
  if (!implicit.size) return
  const resolve = (source: ProjectGraph) => projectCatalog({
    spaces: source.spaces, resources: source.resources,
    zones: source.zones.filter(zone => implicit.has(zone.zoneId)),
    bindings: source.bindings.filter(binding => implicit.has(binding.zoneId))
  }).topics
  const after = new Map(resolve(graph).map(topic => [topic.zoneId, topic]))
  for (const { zoneId, source, workspaceId, directoryPath, ownerSpaceId } of resolve(previous)) {
    if (ownerSpaceId) references.set(ownerSpaceId, zoneId)
    const current = after.get(zoneId)
    if (!current || current.ownerSpaceId === ownerSpaceId) continue
    const key = 'zone:' + zoneId
    graph.resources[key] = source === 'managed'
      ? { ...descriptor(graph.resources[key]), ownerSpaceId }
      : { workspaceId, ...(directoryPath && { directoryPath }), ...(ownerSpaceId && { spaceId: ownerSpaceId }) }
  }
}

export function retainProjectTopicAuthority(previous: ProjectGraph, graph: ProjectGraph, writer: 'space' | 'layout' = 'space'): void {
  const zones = new Map(graph.zones.map(zone => [zone.zoneId, zone]))
  const references = new Map<string, string>()
  const implicit = new Set<string>()
  for (const original of previous.zones) {
    const { zoneId } = original
    const zone = zones.get(zoneId)
    zones.delete(zoneId)
    const key = 'zone:' + zoneId
    const prior = previous.resources[key], proposed = graph.resources[key]
    const before = descriptor(prior), after = descriptor(proposed)
    if (writer === 'layout' && !original.projectTopic && !zone?.projectTopic && !hasTopicIdentity(before)) continue
    if (!original.projectTopic && !zone?.projectTopic && !hasTopicIdentity(before) && !hasTopicIdentity(after)) {
      if (original.kind === 'home' && prior !== undefined) {
        if (proposed === undefined) graph.resources[key] = prior
        else if (!before && !isDeepStrictEqual(prior, proposed)) conflict(zoneId)
      }
      continue
    }
    if (!zone || !isDeepStrictEqual(zone.projectTopic, original.projectTopic) ||
        zone.workspaceId !== original.workspaceId || zone.hostId !== original.hostId ||
        zone.directoryPath !== original.directoryPath || zone.kind !== original.kind) conflict(zoneId)
    if (original.projectTopic ? prior === undefined : before?.contentKind === 'topic' && !Object.hasOwn(before, 'ownerSpaceId'))
      implicit.add(zoneId)
    if (typeof before?.spaceId === 'string') references.set(before.spaceId, zoneId)
    if (typeof before?.ownerSpaceId === 'string') references.set(before.ownerSpaceId, zoneId)
    if (proposed === undefined) {
      if (prior !== undefined) graph.resources[key] = prior
      continue
    }
    if (!before || !after) {
      if (!isDeepStrictEqual(prior, proposed)) conflict(zoneId)
    } else {
      if (identityFields.some(field => !isDeepStrictEqual(before[field], after[field]))) conflict(zoneId)
      if (Object.keys(before).some(field => !Object.hasOwn(after, field))) graph.resources[key] = { ...before, ...after }
    }
  }
  if (writer === 'space') for (const zone of zones.values())
    if (zone.projectTopic || hasTopicIdentity(descriptor(graph.resources['zone:' + zone.zoneId]))) conflict(zone.zoneId)
  retainImplicitOwners(previous, graph, implicit, references)
  checkOriginalSpaces(previous, graph, references)
}
