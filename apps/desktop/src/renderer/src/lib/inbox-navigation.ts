import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { useAppStore } from '../store'
import { isInboxLauncher } from './inbox-agent-launcher'
import { defaultTopicProject } from './topic-creation-authorization'

/** Show the destination while composing. The Launcher still occupies its original Zone until launch. */
export function navigationProjectId(state: ReturnType<typeof useAppStore.getState>) {
  const selected = state.workbenchSpaceSelection
  if (selected?.workspaceId === SCRATCH_WORKSPACE_ID && !selected.sourceRuntimeId && !selected.topicId &&
      selected.tabId && selected.regionId && selected.groupId && state.tabs[selected.tabId]?.regions[selected.regionId]?.kind === 'launcher') {
    const workspace = state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
    if (isInboxLauncher(state, workspace, selected.groupId, selected.tabId, selected.regionId, selected.zoneId ?? undefined))
      return defaultTopicProject(state.topicCategories)?.spaceId ?? selected.spaceId
  }
  return selected?.spaceId
}
