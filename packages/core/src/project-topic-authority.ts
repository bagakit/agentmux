import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError } from './errors.js'
import { projectDescription, type ProjectGraph } from './project-model.js'
import type { SpatialJson } from './spatial-graph.js'

function descriptor(value: SpatialJson | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

function conflict(zoneId: string): never {
  throw new AgentMuxError(`The original Topic in Zone ${zoneId} cannot be changed by a Space edit. Read project ls and use the original Topic operation. Files and workfaces are kept.`,
    'PROJECT_TOPIC_AUTHORITY_CONFLICT')
}

const identityFields = ['spaceId', 'workspaceId', 'directoryPath', 'contentKind', 'topicId', 'ownerSpaceId'] as const

function hasTopicIdentity(value: SpatialJson | undefined) {
  const resource = descriptor(value)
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

export function retainProjectTopicAuthority(previous: ProjectGraph, graph: ProjectGraph): void {
  const zones = new Map(graph.zones.map(zone => [zone.zoneId, zone]))
  const references = new Map<string, string>()
  for (const original of previous.zones) {
    const { zoneId } = original
    const zone = zones.get(zoneId)
    zones.delete(zoneId)
    const key = 'zone:' + zoneId
    const prior = previous.resources[key], proposed = graph.resources[key]
    if (!original.projectTopic && !zone?.projectTopic && !hasTopicIdentity(prior) && !hasTopicIdentity(proposed)) {
      if (original.kind === 'home' && prior !== undefined && proposed === undefined) graph.resources[key] = prior
      continue
    }
    if (!zone || !isDeepStrictEqual(zone.projectTopic, original.projectTopic) ||
        zone.workspaceId !== original.workspaceId || zone.hostId !== original.hostId ||
        zone.directoryPath !== original.directoryPath || zone.kind !== original.kind) conflict(zoneId)
    const before = descriptor(prior), after = descriptor(proposed)
    if (typeof before?.spaceId === 'string') references.set(before.spaceId, zoneId)
    if (typeof before?.ownerSpaceId === 'string') references.set(before.ownerSpaceId, zoneId)
    if (proposed === undefined) {
      if (prior !== undefined) graph.resources[key] = prior
      continue
    }
    if (!before || !after) {
      if (!isDeepStrictEqual(prior, proposed)) conflict(zoneId)
    } else if (identityFields.some(field => !isDeepStrictEqual(before[field], after[field]))) conflict(zoneId)
  }
  for (const zone of zones.values())
    if (zone.projectTopic || hasTopicIdentity(graph.resources['zone:' + zone.zoneId])) conflict(zone.zoneId)
  checkOriginalSpaces(previous, graph, references)
}
