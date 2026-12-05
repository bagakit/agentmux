import type { WorkspaceRecord } from '../../../shared/contracts'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { useAppStore } from '../store'
import type { AgentMuxFocusTaskReference } from '@agentmux/core/focus-control'
import type { TopicCategory } from '@agentmux/core/control'
import { originalTopicAddress } from '../../../shared/space-addresses'
import { topicTaskConfirmed, type FocusTaskTopics } from './focus-task-topics'

export type FocusGroupLauncher = { workspaceId: string; groupId: string; tabId: string; regionId: string; topicId?: string }
export class FocusGroupLauncherRefused extends Error {}

type Project = Pick<WorkspaceRecord, 'id' | 'hostId' | 'path'>
function confirmedWorkspace(project: Project) {
  const matches = useAppStore.getState().config?.workspaces.filter(workspace => workspace.id === project.id) ?? []
  const original = matches.length === 1 ? matches[0] : undefined
  if (!original || original.hostId !== project.hostId || original.path !== project.path || original.closeout) {
    throw new FocusGroupLauncherRefused('The selected project is no longer confirmed. The task and original workfaces are kept; choose its exact project again.')
  }
  return original
}

/** An existing Topic owns its Zone. A Collection creates a sibling only on explicit preparation. */
export async function prepareFocusTopicLauncher(target: FocusTaskTopics, category: TopicCategory | undefined,
  topicId: string, prompt: string, current: () => boolean, focusTask?: AgentMuxFocusTaskReference, executorId?: string, allowedExecutorIds?: string[]) {
  if (!current()) return
  const workspace = confirmedWorkspace(target.workspace)
  const check = () => {
    if (!topicTaskConfirmed(useAppStore.getState(), target, category))
      throw new FocusGroupLauncherRefused('The original Topic or Collection changed. Your task is kept. Reopen the original group to check its destination.')
  }
  check()
  let zoneId: string
  if (target.topics.length === 1) {
    zoneId = target.topics[0]!.zoneId
  } else {
    const state = useAppStore.getState()
    if (!category || !state.config?.hosts.some(host => host.id === category.hostId && host.kind === 'local'))
      throw new FocusGroupLauncherRefused('The original Collection is unavailable for Topic creation. Check its Host and retry.')
    try {
      const topic = await state.createScratchTopic(undefined, undefined, { categoryId: category.categoryId },
        { resourceOnly: { topicId, categorySpaceId: category.spaceId } })
      if (!current()) return
      check()
      const latest = useAppStore.getState(), address = originalTopicAddress(workspace, topic, latest.spaceZoneBindings)
      const binding = address && latest.spaceZoneBindings[address.zoneId]
      if (!address || !binding || binding.topicId !== topicId || binding.workspaceId !== workspace.id || binding.relations?.[category.spaceId] !== true)
        throw new Error('The new Topic has no confirmed link to the original Collection.')
      zoneId = address.zoneId
    } catch (error) {
      throw new FocusGroupLauncherRefused(`${error instanceof Error ? error.message : 'Topic creation is unconfirmed.'} Nothing was sent. Retry with the same Topic (${topicId}).`)
    }
  }
  return openFocusGroupAgentLauncher(workspace, prompt, current, focusTask, executorId, allowedExecutorIds, { topicId, zoneId })
}

/** This operation prepares one original Launcher, never starts or replaces a Run. */
export function openFocusGroupAgentLauncher(project: Project, prompt: string, current: () => boolean,
  focusTask?: AgentMuxFocusTaskReference, executorId?: string, allowedExecutorIds?: string[],
  topic?: { topicId: string; zoneId: string }): FocusGroupLauncher | undefined {
  if (!current()) return
  const original = confirmedWorkspace(project)
  if ((original.id === SCRATCH_WORKSPACE_ID) !== Boolean(topic))
    throw new FocusGroupLauncherRefused('The original Topic destination is unconfirmed. Review the original group and retry.')
  const layout = useAppStore.getState().prepareWorkbenchLayout(original.id)
  if (!current()) return
  const tabId = useAppStore.getState().openLauncher({ workspaceId: original.id, tabGroupId: layout.activeGroupId, reveal: true, ...topic,
    initialTask: { prompt, focusTask, executorId, allowedExecutorIds } })
  if (!tabId) throw new FocusGroupLauncherRefused('No Launcher was opened. Check the original location and retry. Your task is kept.')
  const tab = useAppStore.getState().tabs[tabId]
  const surface = tab?.regions[tab.layout.activeRegionId]
  if (!tab || surface?.kind !== 'launcher' || surface.workspaceId !== original.id ||
      topic && (tab.topicId !== topic.topicId || tab.space?.zoneId !== topic.zoneId)) {
    throw new Error('The project Launcher could not be confirmed. The task and existing work are kept; review the original project before trying again.')
  }
  return { workspaceId: original.id, groupId: layout.activeGroupId, tabId: tab.id, regionId: surface.regionId, ...(topic ? { topicId: topic.topicId } : {}) }
}
