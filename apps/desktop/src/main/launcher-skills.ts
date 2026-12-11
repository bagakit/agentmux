import { AgentMuxError, type AgentMuxRpcParams, type AgentMuxRpcResult } from '@agentmux/core'
import { SCRATCH_WORKSPACE_ID, type ScratchDirectoryFact } from '@agentmux/host/mote-model'
import type { AgentMuxDesktopApi, WorkspaceRecord } from '../shared/contracts.js'
import type { IpcMainInvokeEvent } from 'electron'

type WorkspaceSelection = Parameters<AgentMuxDesktopApi['ui']['listWorkspaceSkills']>[1]

type LauncherSkillsPorts = {
  handle: (channel: string, read: (event: IpcMainInvokeEvent, workspaceId: string, selection: WorkspaceSelection) => Promise<import('@agentmux/core').AgentSkill[]>) => void
  workspaces: () => readonly WorkspaceRecord[]
  topicForDirectory: (workspace: WorkspaceRecord, directory: string) => Promise<ScratchDirectoryFact | null>
  preview: (input: AgentMuxRpcParams<'skill.preview'>) => Promise<AgentMuxRpcResult<'skill.preview'>>
}

async function readLauncherSkills(ports: LauncherSkillsPorts, workspaceId: string, selection: WorkspaceSelection) {
  const current = () => {
    const workspace = ports.workspaces().find(item => item.id === workspaceId)
    if (!workspace || !selection || workspace.hostId !== selection.hostId || workspace.path !== selection.workspacePath) throw new AgentMuxError(
      'The selected Agent execution workspace changed. Choose its original target to read Skills.', 'EXECUTION_BINDING_MISMATCH')
    return workspace
  }
  const workspace = current()
  const { providerId, executorId, executorRevision, expectedRuntimeId, topic } = selection
  let workspacePath = workspace.path
  if (topic !== undefined) {
    // Only the Host can confirm the physical directory selected by prepareAgent.
    // Preview never creates a Topic or accepts an arbitrary renderer cwd.
    const confirmed = workspace.id === SCRATCH_WORKSPACE_ID && workspace.hostId === 'local' &&
      typeof topic?.expectedDirectoryPath === 'string' ? await ports.topicForDirectory(workspace, topic.expectedDirectoryPath) : null
    if (!confirmed || confirmed.readError || confirmed.id !== topic.id || !confirmed.physicalDirectoryPath ||
        confirmed.physicalDirectoryPath !== topic.expectedDirectoryPath) throw new AgentMuxError(
      'The original Topic directory changed. Refresh the Topic to read its Skills.', 'EXECUTION_BINDING_MISMATCH')
    current()
    workspacePath = confirmed.physicalDirectoryPath
  }
  const { preview } = ports
  const input = { hostId: workspace.hostId, workspacePath, executorId,
    ...(executorRevision === undefined ? {} : { executorRevision }), ...(expectedRuntimeId === undefined ? {} : { expectedRuntimeId }) }
  const page = await preview(input)
  current()
  if (page.providerId !== providerId) throw new AgentMuxError('The selected Executor Provider changed. Choose its current configuration to read Skills.', 'EXECUTOR_UNKNOWN')
  return page.skills
}

export function registerLauncherSkillsIpc(ports: LauncherSkillsPorts) {
  ports.handle('ui:listWorkspaceSkills', (_event, workspaceId, selection) => readLauncherSkills(ports, workspaceId, selection))
}
