import { AgentMuxError } from './errors.js'
import { deriveObjectId, isObjectId } from './object-id.js'
import type { AgentMuxSpatialGraph } from './spatial-graph.js'

/** A named work partition over existing project files. No Scratch directory or Session. */
export type ProjectTopic = { topicId: string; title: string }
export type CreateProjectTopic = ProjectTopic & { spaceId: string; sourceZoneId: string; expectedRevision: number }
export type ProjectTopicReceipt = CreateProjectTopic & { zoneId: string; revision: number; diskDurability: 'confirmed' }

export function isProjectTopic(value: unknown): value is ProjectTopic {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const t = value as Record<string, unknown>
  return Object.keys(t).length === 2 && isObjectId(t.topicId) && typeof t.title === 'string' &&
    !!t.title.trim() && t.title === t.title.trim() && !/[\0\r\n]/.test(t.title)
}

export function projectTopicZoneId(topicId: string): string {
  return deriveObjectId('project-topic-zone', topicId)
}

export function isProjectTopicZone(value: unknown, zoneId: unknown, kind: unknown): value is ProjectTopic {
  return isProjectTopic(value) && kind !== 'home' && zoneId === projectTopicZoneId(value.topicId)
}

/** Both the Desktop CAS and public mutation plan against one exact Core graph revision. */
export function addProjectTopic(graph: AgentMuxSpatialGraph, input: CreateProjectTopic): AgentMuxSpatialGraph {
  const { spaceId, sourceZoneId, topicId, title } = input
  const projectTopic = { topicId, title }
  if (!isProjectTopic(projectTopic) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1)
    throw new AgentMuxError('Choose a fresh product ID, single-line title and observed spatial revision.', 'INVALID_CONTROL_REQUEST')
  const space = graph.spaces.find(value => value.spaceId === spaceId)
  const source = graph.zones.find(value => value.zoneId === sourceZoneId)
  if (!space?.projectId || space.kind !== 'folder' || !source || !source.directoryPath || !source.hostId ||
      source.kind !== 'directory' && source.kind !== 'worktree' ||
      !graph.bindings.some(binding => binding.spaceId === spaceId && binding.zoneId === sourceZoneId))
    throw new AgentMuxError('Choose a confirmed project directory in this Space. Existing files and workfaces are kept.', 'SPACE_RESOURCE_UNKNOWN')
  const zoneId = projectTopicZoneId(topicId)
  const key = 'zone:' + zoneId
  if (Object.hasOwn(graph.resources, key) || graph.zones.some(zone => zone.zoneId === zoneId || zone.projectTopic?.topicId === topicId) ||
      graph.bindings.some(binding => binding.zoneId === zoneId) || graph.tabs.some(tab => tab.zoneId === zoneId))
    throw new AgentMuxError('This Topic identity is already held. Inspect the original Space before another request.', 'SPACE_TARGET_CHANGED')
  return { ...graph,
    zones: [...graph.zones, { ...source, zoneId, projectTopic }],
    bindings: [...graph.bindings, { zoneId, spaceId }],
    resources: { ...graph.resources, [key]: { spaceId, workspaceId: source.workspaceId, directoryPath: source.directoryPath } } }
}
