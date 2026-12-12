import { AgentMuxError } from './errors.js'
import { deriveObjectId, isObjectId } from './object-id.js'
import { legacyProjectLinksResourceKey, projectLinksResourceEquivalent, projectLinksResourceKey } from './public-rpc-project-links.js'
import { isProjectDirectory, isProjectSpace, originalTopicZone, projectCatalog, type ProjectTopicOrigin } from './project-model.js'
import type { AgentMuxSpatialGraph } from './spatial-graph.js'

/** A named work partition over existing project files. No Scratch directory or Session. */
export type ProjectTopic = { topicId: string; title: string; archived?: boolean }
export type CreateProjectTopic = ProjectTopic & { spaceId: string; sourceZoneId: string; expectedRevision: number }
export type ProjectTopicReceipt = CreateProjectTopic & { zoneId: string; revision: number; diskDurability: 'confirmed' }
export type ProjectTopicMutationBase = { spaceId: string; topicId: string; expectedRevision: number }
export type RenameProjectTopic = ProjectTopicMutationBase & { title: string }
export type ArchiveProjectTopic = ProjectTopicMutationBase & { archived: boolean; confirmation: 'archive' }
export type TransferProjectTopic = ProjectTopicMutationBase & { targetSpaceId: string; confirmation: 'transfer' }
export type DeleteProjectTopic = ProjectTopicMutationBase & { confirmation: 'delete' }
export type ProjectTopicMutation = RenameProjectTopic | ArchiveProjectTopic | TransferProjectTopic | DeleteProjectTopic
export type ProjectTopicMutationReceipt = {
  topicId: string
  zoneId: string
  title: string
  spaceId: string
  state: 'active' | 'archived' | 'deleted'
  previousSpaceId?: string
  revision: number
  diskDurability: 'confirmed'
}

export function isProjectTopic(value: unknown): value is ProjectTopic {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const t = value as Record<string, unknown>
  return (Object.keys(t).length === 2 || Object.keys(t).length === 3) && isObjectId(t.topicId) && typeof t.title === 'string' &&
    !!t.title.trim() && t.title === t.title.trim() && !/[\0\r\n]/.test(t.title) &&
    (t.archived === undefined || typeof t.archived === 'boolean')
}

const materialsRoot = '.amux/topics'

/** Relative to the original directory Zone. Titles and display projects never participate. */
export function projectTopicMaterialsPath(topicId: string): string {
  if (!isObjectId(topicId)) throw new AgentMuxError('Choose an existing directory Topic.', 'INVALID_CONTROL_REQUEST')
  return `${materialsRoot}/${topicId}`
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
  if (!isProjectSpace(graph, space) || !source || !isProjectDirectory(space, source) ||
      !graph.bindings.some(binding => binding.spaceId === spaceId && binding.zoneId === sourceZoneId))
    throw new AgentMuxError('Choose a bound project directory on the same Host. Existing files and workfaces are kept.', 'SPACE_RESOURCE_UNKNOWN')
  const zoneId = projectTopicZoneId(topicId)
  const key = 'zone:' + zoneId
  if (Object.hasOwn(graph.resources, key) || graph.zones.some(zone => zone.zoneId === zoneId) ||
      projectCatalog(graph).topics.some(topic => topic.topicId === topicId) ||
      graph.bindings.some(binding => binding.zoneId === zoneId) || graph.tabs.some(tab => tab.zoneId === zoneId))
    throw new AgentMuxError('This Topic identity is already held. Inspect the original Space before another request.', 'SPACE_TARGET_CHANGED')
  return { ...graph,
    zones: [...graph.zones, { ...source, zoneId, projectTopic }],
    bindings: [...graph.bindings, { zoneId, spaceId }],
    resources: { ...graph.resources, [key]: { spaceId, workspaceId: source.workspaceId, directoryPath: source.directoryPath } } }
}

function requireConfirmation(input: ProjectTopicMutation, expected: 'archive' | 'transfer' | 'delete'): void {
  if ('confirmation' in input && input.confirmation === expected) return
  throw new AgentMuxError(`Confirm the ${expected} of this Project Topic before changing it. Existing files and workfaces are kept.`, 'PROJECT_TOPIC_CONFIRMATION_REQUIRED')
}

function replaceProjectTopic(graph: AgentMuxSpatialGraph, zoneId: string, projectTopic: ProjectTopic | undefined): AgentMuxSpatialGraph {
  return { ...graph, zones: graph.zones.map(zone => {
    if (zone.zoneId !== zoneId) return zone
    if (projectTopic) return { ...zone, projectTopic }
    const { projectTopic: _projectTopic, ...withoutProjectTopic } = zone
    return withoutProjectTopic
  }) }
}

function projectLinksRevision(value: unknown): number | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const revision = (value as Record<string, unknown>).revision
  return Number.isSafeInteger(revision) ? revision as number : null
}

function projectLinksLegacyOrigin(value: unknown): { sourceSpaceId: string; sourceRevision: number } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const origin = (value as Record<string, unknown>).legacyOrigin
  if (!origin || typeof origin !== 'object' || Array.isArray(origin)) return null
  const sourceSpaceId = (origin as Record<string, unknown>).sourceSpaceId
  const sourceRevision = (origin as Record<string, unknown>).sourceRevision
  return typeof sourceSpaceId === 'string' && Number.isSafeInteger(sourceRevision)
    ? { sourceSpaceId, sourceRevision: sourceRevision as number } : null
}

function checkTransferLinks(graph: AgentMuxSpatialGraph, zoneId: string, ownerSpaceId: string, targetSpaceId: string) {
  const stableLinks = graph.resources[projectLinksResourceKey(zoneId)]
  const sourceLinks = stableLinks ?? graph.resources[legacyProjectLinksResourceKey({ spaceId: ownerSpaceId, topicZoneId: zoneId })]
  const targetLinks = graph.resources[legacyProjectLinksResourceKey({ spaceId: targetSpaceId, topicZoneId: zoneId })]
  const targetRevision = projectLinksRevision(targetLinks)
  const stableOrigin = projectLinksLegacyOrigin(stableLinks)
  if (targetLinks !== undefined && sourceLinks !== undefined &&
      (stableLinks === undefined
        ? !projectLinksResourceEquivalent(sourceLinks, targetLinks)
        : stableOrigin === null || targetRevision === null ||
          (targetLinks && typeof targetLinks === 'object' && !Array.isArray(targetLinks) &&
            (targetLinks as Record<string, unknown>).spaceId !== stableOrigin.sourceSpaceId) ||
          targetRevision !== stableOrigin.sourceRevision))
    throw new AgentMuxError('The destination Project already has owned links for this Topic. Refresh the destination before transferring.', 'PROJECT_TOPIC_TARGET_CHANGED')
}

/** Plan the owner binding and resource together. Commit against the same observed spatial revision. */
export function planProjectTopicOwnership(graph: AgentMuxSpatialGraph, input: ProjectTopicOrigin & { targetSpaceId: string }): {
  zone: AgentMuxSpatialGraph['zones'][number]
  graph: AgentMuxSpatialGraph
} {
  const { zoneId, ownerSpaceId, targetSpaceId } = input
  const zone = originalTopicZone(graph, input)
  if (zone.hostId === null)
    throw new AgentMuxError('Confirm the original Topic Host before changing its owner. Its files and workface are kept.', 'PROJECT_TOPIC_OWNER_UNKNOWN')
  const target = graph.spaces.find(value => value.spaceId === targetSpaceId)
  if (!isProjectSpace(graph, target) || target.hostId !== zone.hostId)
    throw new AgentMuxError('Choose a confirmed Project on the original Topic Host. Refresh the project list and retry with its exact Space.', 'PROJECT_TOPIC_TARGET_CHANGED')
  const transfer = ownerSpaceId !== null && ownerSpaceId !== targetSpaceId
  if (transfer) checkTransferLinks(graph, zoneId, ownerSpaceId, targetSpaceId)
  const bindings = transfer
    ? graph.bindings.filter(binding => binding.zoneId !== zoneId || binding.spaceId !== ownerSpaceId)
    : [...graph.bindings]
  if (!bindings.some(binding => binding.zoneId === zoneId && binding.spaceId === targetSpaceId))
    bindings.push({ zoneId, spaceId: targetSpaceId })
  const key = 'zone:' + zoneId
  const value = graph.resources[key]
  // The Home's spaceId identifies its original content. A directory Zone records its owner there.
  const origin = value && typeof value === 'object' && !Array.isArray(value)
    ? value : { workspaceId: zone.workspaceId, ...(zone.directoryPath ? { directoryPath: zone.directoryPath } : {}) }
  const resource = input.source === 'managed' ? { ...origin, ownerSpaceId: targetSpaceId } : { ...origin, spaceId: targetSpaceId }
  return { zone, graph: { ...graph, bindings, resources: { ...graph.resources, [key]: resource } } }
}

export function planProjectTopicMutation(graph: AgentMuxSpatialGraph, input: ProjectTopicMutation): {
  graph: AgentMuxSpatialGraph
  receipt: Omit<ProjectTopicMutationReceipt, 'revision'>
} {
  const { topicId, spaceId } = input
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)
    throw new AgentMuxError('Inspect the original project before changing this Topic.', 'INVALID_CONTROL_REQUEST')
  if (!isObjectId(topicId) || !spaceId)
    throw new AgentMuxError('Choose the exact original project Topic.', 'INVALID_CONTROL_REQUEST')
  const zoneId = projectTopicZoneId(topicId)
  const origin = { source: 'directory' as const, topicId, zoneId, ownerSpaceId: spaceId }
  if ('targetSpaceId' in input) {
    requireConfirmation(input, 'transfer')
    if (input.targetSpaceId === spaceId)
      throw new AgentMuxError('Choose another confirmed Project for this Topic.', 'PROJECT_TOPIC_TARGET_CHANGED')
    const planned = planProjectTopicOwnership(graph, { ...origin, targetSpaceId: input.targetSpaceId })
    const topic = planned.zone.projectTopic!
    return {
      graph: planned.graph,
      receipt: { topicId, zoneId, title: topic.title, spaceId: input.targetSpaceId,
        previousSpaceId: spaceId, state: topic.archived ? 'archived' : 'active', diskDurability: 'confirmed' }
    }
  }
  const topic = originalTopicZone(graph, origin).projectTopic!
  if ('title' in input) {
    if (typeof input.title !== 'string' || !input.title.trim() || input.title !== input.title.trim() || /[\0\r\n]/.test(input.title))
      throw new AgentMuxError('Choose a single-line Project Topic title.', 'INVALID_CONTROL_REQUEST')
    return {
      graph: replaceProjectTopic(graph, zoneId, { ...topic, title: input.title }),
      receipt: { topicId: topic.topicId, zoneId, title: input.title, spaceId,
        state: topic.archived ? 'archived' : 'active', diskDurability: 'confirmed' }
    }
  }
  if ('archived' in input) {
    requireConfirmation(input, 'archive')
    const nextTopic = input.archived ? { ...topic, archived: true } : (() => {
      const { archived: _archived, ...active } = topic
      return active
    })()
    return {
      graph: replaceProjectTopic(graph, zoneId, nextTopic),
      receipt: { topicId: topic.topicId, zoneId, title: topic.title, spaceId,
        state: input.archived ? 'archived' : 'active', diskDurability: 'confirmed' }
    }
  }
  requireConfirmation(input, 'delete')
  return {
    graph: replaceProjectTopic(graph, zoneId, undefined),
    receipt: { topicId: topic.topicId, zoneId, title: topic.title, spaceId,
      state: 'deleted', diskDurability: 'confirmed' }
  }
}
