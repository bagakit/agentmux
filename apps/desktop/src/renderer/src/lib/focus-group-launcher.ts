import type { WorkspaceRecord } from '../../../shared/contracts'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { useAppStore } from '../store'
import type { AgentMuxFocusTaskReference } from '@agentmux/core/focus-control'
import type { TopicCategory } from '@agentmux/core/control'
import { boundTopicZone } from '../../../shared/space-addresses'
import { topicTaskConfirmed, type FocusTaskTopics } from './focus-task-topics'

type FocusGroupLauncher = { tabId: string; regionId: string; topicId?: string; open(): void }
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
    if (!topicTaskConfirmed(useAppStore.getState(), target, category) ||
        target.topics.length === 1 && topicId !== target.topics[0]!.topicId)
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
      const bound = boundTopicZone(workspace, topic, useAppStore.getState().spaceZoneBindings)
      if (!bound || bound.relations?.[category.spaceId] !== true)
        throw new Error('The new Topic has no confirmed link to the original Collection.')
      zoneId = bound.zoneId
    } catch (error) {
      throw new FocusGroupLauncherRefused(`${error instanceof Error ? error.message : 'Topic creation is unconfirmed.'} Nothing was sent. Retry with the same Topic (${topicId}).`)
    }
  }
  return openFocusGroupAgentLauncher(workspace, prompt, current, focusTask, executorId, allowedExecutorIds, { topicId, zoneId, ...(category ? { displaySpaceId: category.spaceId } : {}) })
}

/** This operation prepares one original Launcher, never starts or replaces a Run. */
export function openFocusGroupAgentLauncher(project: Project, prompt: string, current: () => boolean,
  focusTask?: AgentMuxFocusTaskReference, executorId?: string, allowedExecutorIds?: string[],
  topic?: { topicId: string; zoneId: string; displaySpaceId?: string }): FocusGroupLauncher | undefined {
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
  const { regionId } = surface
  return { tabId, regionId, ...(topic ? { topicId: topic.topicId } : {}),
    open: () => reopenPreparedLauncher(original, layout.activeGroupId, tabId, regionId, topic) }
}

/** Follow a moved Tab only when its placement is unique. Never reveal an unrelated active workface. */
function reopenPreparedLauncher(project: Project, groupId: string, tabId: string, regionId: string, topic?: { topicId: string; displaySpaceId?: string }) {
  const state = useAppStore.getState(), tab = state.tabs[tabId]
  const resources = state.config?.workspaces.filter(item => item.id === project.id) ?? []
  const groups = state.layouts[project.id]?.groups.filter(group => group.tabOrder.includes(tabId)) ?? []
  const group = groups.find(group => group.id === groupId) ?? (groups.length === 1 ? groups[0] : undefined)
  if (!tab?.regions[regionId] || tab.topicId !== topic?.topicId || tab.workspaceId !== project.id || !group ||
      resources.length !== 1 || resources[0]?.hostId !== project.hostId || resources[0]?.path !== project.path) {
    state.reportError(new Error('The original Launcher location could not be confirmed. Review the original project to find its task.'))
    return
  }
  const selected = state.focusRegion(project.id, tabId, regionId, 'navigation', group.id, topic?.displaySpaceId)
  if (selected) state.setMainSurface('workbench')
}
