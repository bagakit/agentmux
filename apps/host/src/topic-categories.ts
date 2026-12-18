import type { TopicCategory } from '@agentmux/core/control'
import { projectDescription, type AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { WorkspaceRecord } from './content-types.js'
import type { ScratchTopicSnapshot } from './mote-topic-model.js'
import { scratchTopicIdentityPath } from './mote-topic-model.js'
import { isMoteDirectoryEntry } from './mote-directory.js'
import { directoryIdentity, homeZoneId } from './mote-model.js'
type SpaceZoneBindings = Record<string, { topicId?: string; contentKind?: string; relations?: Record<string, boolean> }>

export { INBOX_CATEGORY_ID as UNCLASSIFIED_TOPIC_CATEGORY_ID } from '@agentmux/core/spatial-graph'
export function isKnowledgeTopic(topic: ScratchTopicSnapshot): boolean {
  return !isMoteDirectoryEntry(topic)
}
/** A temporary Host metadata gap does not erase a confirmed original Mote identity. */
export function isKnowledgeTopicInBindings(topic: ScratchTopicSnapshot, bindings: SpaceZoneBindings): boolean {
  return isKnowledgeTopic(topic) && !boundMoteIds(bindings).has(topic.id)
}
function boundMoteIds(bindings: SpaceZoneBindings) {
  const ids = new Set<string>()
  for (const binding of Object.values(bindings)) if (binding.contentKind === 'mote' && binding.topicId) ids.add(binding.topicId)
  return ids
}
export function topicVisibility(bindings: SpaceZoneBindings) {
  const motes = boundMoteIds(bindings)
  return (topic: ScratchTopicSnapshot, binding: SpaceZoneBindings[string] | undefined) =>
    binding?.contentKind === 'topic' || isKnowledgeTopic(topic) &&
      (!motes.has(topic.id) || binding?.contentKind === 'mote' && !topic.moteArchive)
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
export { categoryResource, categorySpaceFact } from '@agentmux/core/spatial-graph'

/** Descriptions cached by the Host; membership remains exclusively graph.bindings. */
export function categoriesFromSpatial(graph: AgentMuxSpatialGraph): TopicCategory[] {
  return graph.spaces.flatMap(space => projectDescription(graph, space) ?? [])
}
