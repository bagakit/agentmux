import type { TopicDirectoryInitialView, WorkspaceRecord } from '../../../shared/contracts'
import { directoryIdentity } from '../../../shared/space-addresses'
import { useAppStore } from '../store'

/** Explicit directory navigation selects an overview without replacing the underlying workface. */
export async function openTopicDirectory(workspace: WorkspaceRecord, view: TopicDirectoryInitialView = 'topics',
  projectSpaceId?: string, revealTools?: () => void): Promise<void> {
  const current = useAppStore.getState().topicDirectoryViewRequest
  const targetSpaceId = projectSpaceId ?? directoryIdentity(workspace.hostId, workspace.path)
  useAppStore.setState({
    activeWorkspaceId: workspace.id, mainSurface: 'workbench',
    retainedSpatialFocus: null, workbenchNavigationInputPolicy: null, regionCaretFocus: null,
    topicDirectoryViewRequest: { workspaceId: workspace.id, view, nonce: (current?.nonce ?? 0) + 1 },
    workbenchSpaceSelection: { spaceId: targetSpaceId, zoneId: null,
      workspaceId: workspace.id, topicId: null, tabId: null, groupId: null, regionId: null },
    workspaceTool: 'files-branches', ...(!revealTools && { toolsOpen: true })
  })
  revealTools?.()
}
