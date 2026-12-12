import { useAppStore } from '../store'

/** A slow selection must not redirect a different project's tool dock. */
export async function openProjectBranches(workspaceId: string, revealTools?: () => void): Promise<void> {
  await useAppStore.getState().selectWorkspace(workspaceId)
  const state = useAppStore.getState()
  if (state.activeWorkspaceId !== workspaceId || state.mainSurface !== 'workbench') return
  state.setWorkspaceGitView('branches')
  state.setWorkspaceTool('git')
  revealTools?.()
}
