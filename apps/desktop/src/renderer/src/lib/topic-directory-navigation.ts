import type { TopicDirectoryInitialView, WorkspaceRecord } from '../../../shared/contracts'
import { directoryIdentity } from '../../../shared/space-addresses'
import { useAppStore } from '../store'

/** The original Topics heading and Settings discover the same directory workface. */
export async function openTopicDirectory(workspace: WorkspaceRecord, view: TopicDirectoryInitialView = 'topics',
  projectSpaceId?: string): Promise<void> {
  const state = useAppStore.getState()
  const current = state.topicDirectoryViewRequest
  const targetSpaceId = projectSpaceId ?? directoryIdentity(workspace.hostId, workspace.path)
  const preparing = state.selectWorkspace(workspace.id)
  useAppStore.setState({
    topicDirectoryViewRequest: { workspaceId: workspace.id, view, nonce: (current?.nonce ?? 0) + 1 },
    workbenchSpaceSelection: { spaceId: targetSpaceId, zoneId: null,
      workspaceId: workspace.id, topicId: null, tabId: null, groupId: null, regionId: null },
    workspaceTool: 'files-branches', toolsOpen: true
  })
  await preparing
}
