import { directoryIdentity, homeZoneId } from '@agentmux/core/space-identity'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { useAppStore } from '../store'
import { isInboxLauncher } from './inbox-agent-launcher'
import { defaultTopicProject } from './topic-creation-authorization'
import { workbenchDisplayReferenceMatches } from './workbench-resource-display'

/** Show the destination only while the original global Launcher is selected and displayed. */
export function navigationProjectId(state: ReturnType<typeof useAppStore.getState>) {
  const selected = state.workbenchSpaceSelection
  if (selected?.workspaceId !== SCRATCH_WORKSPACE_ID || selected.sourceRuntimeId || selected.topicId)
    return selected?.spaceId

  const { spaceId, zoneId, workspaceId, groupId, tabId, regionId } = selected
  if (!tabId || !regionId || !groupId || state.tabs[tabId]?.regions[regionId]?.kind !== 'launcher') return spaceId
  const workspace = state.config?.workspaces.find(item => item.id === workspaceId)
  if (!workspace || !isInboxLauncher(state, workspace, groupId, tabId, regionId)) return spaceId
  const root = directoryIdentity(workspace.hostId, workspace.path)
  if ((spaceId && spaceId !== root) || (zoneId && zoneId !== homeZoneId(root)) ||
      !workbenchDisplayReferenceMatches(state.layouts[workspaceId], { tabId, groupId })) return spaceId
  return defaultTopicProject(state.topicCategories)?.spaceId ?? spaceId
}
