import type { TopicCategory, AgentMuxSpaceFact } from '@agentmux/core/control'
import type { AgentMuxSpatialGraph, SpatialJson } from '@agentmux/core/spatial-graph'
import type { WorkspaceRecord } from './content-types.js'
import type { ScratchTopicSnapshot } from './mote-topic-model.js'
import { scratchTopicIdentityPath } from './mote-topic-model.js'
import { isMoteDirectoryEntry } from './mote-directory.js'
import { directoryIdentity, homeZoneId } from './mote-model.js'
type SpaceZoneBindings = Record<string, { topicId?: string; contentKind?: string; relations?: Record<string, boolean> }>

export const UNCLASSIFIED_TOPIC_CATEGORY_ID = '00000000-0000-4000-8000-000000000000'
export function isKnowledgeTopic(topic: ScratchTopicSnapshot): boolean {
  return !isMoteDirectoryEntry(topic)
}
/** A temporary Host metadata gap does not erase a confirmed original Mote identity. */
export function isKnowledgeTopicInBindings(topic: ScratchTopicSnapshot, bindings: SpaceZoneBindings): boolean {
  return isKnowledgeTopic(topic) && !Object.values(bindings).some(binding => binding.topicId === topic.id && binding.contentKind === 'mote')
}
export function isTopicVisibleInBinding(topic: ScratchTopicSnapshot, binding: SpaceZoneBindings[string] | undefined,
  bindings: SpaceZoneBindings, categorySpaceId?: string): boolean {
  if (categorySpaceId !== undefined && binding?.relations?.[categorySpaceId] !== true) return false
  return isKnowledgeTopicInBindings(topic, bindings) ||
    binding?.contentKind === 'topic' ||
    isKnowledgeTopic(topic) && binding?.contentKind === 'mote' && !topic.moteArchive
}
export function topicContentSpaceId(workspace: Pick<WorkspaceRecord, 'hostId' | 'path'>, topic: Pick<ScratchTopicSnapshot, 'directoryPath' | 'identityDirectoryPath'>): string {
  return directoryIdentity(workspace.hostId, scratchTopicIdentityPath(workspace, topic))
}
/** A failed Host read cannot replace the durable original identity with a logical-path guess. */
export function knownTopicContentSpaceId(workspace: Pick<WorkspaceRecord, 'hostId' | 'path'>,
  topic: Pick<ScratchTopicSnapshot, 'directoryPath' | 'identityDirectoryPath' | 'readError'>): string | null {
  return topic.readError && !topic.identityDirectoryPath ? null : topicContentSpaceId(workspace, topic)
}
export function topicContentZoneId(workspace: WorkspaceRecord, topic: Pick<ScratchTopicSnapshot, 'directoryPath' | 'identityDirectoryPath'>): string {
  return homeZoneId(topicContentSpaceId(workspace, topic))
}
export function categorySpaceFact(category: TopicCategory): AgentMuxSpaceFact {
  return { spaceId: category.spaceId, kind: 'container', name: category.title, hostId: category.hostId,
    directoryPath: category.directoryPath, projectId: null, ...(category.readError ? { issue: category.readError } : {}) }
}
export function categoryResource(category: TopicCategory): SpatialJson {
  return JSON.parse(JSON.stringify({ kind: 'topic-category', ...category })) as SpatialJson
}
/** Descriptions cached by the Host; membership remains exclusively graph.bindings. */
export function categoriesFromSpatial(graph: AgentMuxSpatialGraph): TopicCategory[] {
  return graph.spaces.flatMap(space => {
    const data = graph.resources['space:' + space.spaceId]
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.kind !== 'topic-category' ||
      typeof data.categoryId !== 'string' || data.spaceId !== space.spaceId || typeof data.title !== 'string' ||
      typeof data.hostId !== 'string' || typeof data.directoryPath !== 'string') return []
    return [{ categoryId: data.categoryId, spaceId: space.spaceId, hostId: data.hostId,
      directoryPath: data.directoryPath, title: data.title, revision: typeof data.revision === 'string' ? data.revision : null,
      ...(typeof data.readError === 'string' ? { readError: data.readError } : {}) }]
  })
}
