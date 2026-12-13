import { desktopProjectCatalog, type ProjectOverview } from './project-topic-navigation'
import { SCRATCH_WORKSPACE_ID, scratchTopicIdFromWorkspacePath } from '@agentmux/host/mote-model'
import { boundTopicZone, originalTopicAddress } from '../../../shared/space-addresses'
import type { AppState } from '../store'
import type { FocusScanLane } from './focus-collection-lanes'
import { focusContextIdentityKey } from './focus-context-identity'
import { publishedScratchTopicPaths, scratchTopicsForWorkspace } from './scratch-topic-snapshots'

type Member = { hostId: string; workspacePath: string }

// Without a heading, intersect the original Zone bindings. Space also knows
// about folder projects that have no category record.
function commonProjects(state: AppState, hostId: string, topics: readonly { zoneId: string }[]) {
  const { overviewById } = desktopProjectCatalog(state)
  const first = state.spaceZoneBindings[topics[0]!.zoneId]
  return Object.keys(first?.relations ?? {}).flatMap(spaceId => {
    const project = overviewById.get(spaceId)
    return project?.hostId === hostId && topics.every(topic =>
      state.spaceZoneBindings[topic.zoneId]?.relations?.[spaceId] === true) ? [project] : []
  })
}

/** Capture only at menu open. A selection can have a narrower original Zone than its project group. */
export function focusTaskTopics(state: AppState, members: readonly Member[], lane?: FocusScanLane) {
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
  const categories = lane?.collection?.confirmed ? lane.collection.categories : commonProjects(state, workspace.hostId, topics)
  if (topics.length > 1 && !categories.length) return
  const held = state.workbenchSpaceSelection
  const displaySpaceId = topics.length === 1 && held?.workspaceId === workspace.id && held.zoneId === topics[0]!.zoneId &&
    categories.some(category => category.spaceId === held.spaceId) ? held.spaceId : undefined
  return { workspace, topics, categories, displaySpaceId }
}
export type FocusTaskTopics = NonNullable<ReturnType<typeof focusTaskTopics>>

/** Recheck the captured resources, including the actual relation. Labels never grant membership. */
export function topicTaskConfirmed(state: AppState, target: FocusTaskTopics, category?: ProjectOverview) {
  const { workspace, topics, categories } = target
  // Other available parents are alternatives. Only the chosen binding authorizes this operation.
  if (category) {
    const matches = (item: ProjectOverview) => item.hostId === workspace.hostId &&
      item.spaceId === category.spaceId && item.categoryId === category.categoryId
    if (category.hostId !== workspace.hostId || !categories.some(matches)) return false
    const current = desktopProjectCatalog(state).overviewById.get(category.spaceId)
    if (!current || !matches(current)) return false
  } else if (categories.length) return false
  const snapshots = scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace)
  const byId = new Map(snapshots?.map(topic => [topic.id, topic]))
  return topics.every(({ topicId, zoneId }) => {
    const topic = byId.get(topicId)
    const bound = topic && boundTopicZone(workspace, topic, state.spaceZoneBindings)
    return bound?.zoneId === zoneId && (!category || bound.relations?.[category.spaceId] === true)
  })
}
