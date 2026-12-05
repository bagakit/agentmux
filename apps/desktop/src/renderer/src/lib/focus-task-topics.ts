import type { TopicCategory } from '@agentmux/core/control'
import { SCRATCH_WORKSPACE_ID, scratchTopicIdFromWorkspacePath } from '@agentmux/host/mote-model'
import { originalTopicAddress } from '../../../shared/space-addresses'
import type { AppState } from '../store'
import type { FocusScanLane } from './focus-collection-lanes'
import { focusContextIdentityKey } from './focus-context-identity'
import { publishedScratchTopicPaths, scratchTopicsForWorkspace } from './scratch-topic-snapshots'

type TopicState = Pick<AppState, 'config' | 'scratchTopicSnapshots' | 'spaceZoneBindings' | 'topicCategories'>
type Member = { hostId: string; workspacePath: string }

/** Capture only at menu open. A checked subset can have a narrower original Zone than its Collection. */
export function focusTaskTopics(state: TopicState, members: readonly Member[], lane?: FocusScanLane) {
  const workspace = state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
  if (!workspace || workspace.closeout || lane && lane.hostId !== workspace.hostId) return
  const snapshots = scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace)
  const ids = new Set<string>()
  if (lane?.collection) {
    const keys = new Set(lane.contextRefs.map(ref => focusContextIdentityKey(ref.hostId, ref.id)))
    const seen = new Set<string>()
    for (const topic of lane.collection.topics) {
      if (topic.hostId !== workspace.hostId || topic.workspaceId !== workspace.id || !topic.topicId) continue
      for (const ref of topic.contextRefs) {
        const key = focusContextIdentityKey(ref.hostId, ref.id)
        if (keys.has(key)) { seen.add(key); ids.add(topic.topicId) }
      }
    }
    if (seen.size !== keys.size) return
  } else if (lane) {
    if (!lane.topicId || lane.workspaceId !== workspace.id) return
    ids.add(lane.topicId)
  } else {
    const paths = publishedScratchTopicPaths(snapshots)
    for (const member of members) {
      if (member.hostId !== workspace.hostId) return
      const id = scratchTopicIdFromWorkspacePath(workspace.path, member.workspacePath, paths)
      if (!id) return
      ids.add(id)
    }
  }
  if (!ids.size) return
  const topics = (snapshots ?? []).flatMap(topic => {
    if (!ids.has(topic.id)) return []
    const address = originalTopicAddress(workspace, topic, state.spaceZoneBindings)
    return address ? [{ topicId: topic.id, title: topic.title || topic.id, zoneId: address.zoneId }] : []
  })
  if (topics.length !== ids.size) return
  const categories = lane?.collection?.confirmed ? lane.collection.categories : state.topicCategories.filter(category =>
    category.hostId === workspace.hostId && topics.every(topic => state.spaceZoneBindings[topic.zoneId]?.relations?.[category.spaceId] === true))
  if (topics.length > 1 && !categories.length) return
  return { workspace, topics, categories }
}
export type FocusTaskTopics = NonNullable<ReturnType<typeof focusTaskTopics>>

/** Recheck the captured resources, including the actual relation. Labels never grant membership. */
export function topicTaskConfirmed(state: TopicState, target: FocusTaskTopics, category?: TopicCategory) {
  const { workspace, topics } = target
  const snapshots = scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace)
  const byId = new Map(snapshots?.map(topic => [topic.id, topic]))
  return (!category || category.hostId === workspace.hostId && state.topicCategories.some(item =>
    item.hostId === category.hostId && item.categoryId === category.categoryId && item.spaceId === category.spaceId)) &&
    topics.every(({ topicId, zoneId }) => {
      const topic = byId.get(topicId), binding = state.spaceZoneBindings[zoneId]
      return topic && originalTopicAddress(workspace, topic, state.spaceZoneBindings)?.zoneId === zoneId &&
        (!category || binding?.topicId === topicId && binding.workspaceId === workspace.id && binding.relations?.[category.spaceId] === true)
    })
}
