import { AgentMuxError, type AgentMuxRpcParams, type AgentMuxRpcResult } from '@agentmux/core'
import type { AgentMuxDesktopApi, WorkspaceRecord } from '../shared/contracts.js'
import type { IpcMainInvokeEvent } from 'electron'

type WorkspaceSelection = Parameters<AgentMuxDesktopApi['ui']['listWorkspaceSkills']>[1]

async function readLauncherSkills(
  workspaces: readonly WorkspaceRecord[], workspaceId: string, selection: WorkspaceSelection,
  preview: (input: AgentMuxRpcParams<'skill.preview'>) => Promise<AgentMuxRpcResult<'skill.preview'>>
) {
  const workspace = workspaces.find(item => item.id === workspaceId)
  if (!workspace || !selection || workspace.hostId !== selection.hostId || workspace.path !== selection.workspacePath) throw new AgentMuxError(
    'The selected Agent execution workspace changed. Choose its original target to read Skills.', 'EXECUTION_BINDING_MISMATCH')
  const { providerId, executorId, executorRevision, expectedRuntimeId } = selection
  const input = { hostId: workspace.hostId, workspacePath: workspace.path, executorId,
    ...(executorRevision === undefined ? {} : { executorRevision }), ...(expectedRuntimeId === undefined ? {} : { expectedRuntimeId }) }
  const page = await preview(input)
  if (page.providerId !== providerId) throw new AgentMuxError('The selected Executor Provider changed. Choose its current configuration to read Skills.', 'EXECUTOR_UNKNOWN')
  return page.skills
}

export function registerLauncherSkillsIpc(ports: {
  handle: (channel: string, read: (event: IpcMainInvokeEvent, workspaceId: string, selection: WorkspaceSelection) => Promise<import('@agentmux/core').AgentSkill[]>) => void
  workspaces: () => readonly WorkspaceRecord[]
  preview: (input: AgentMuxRpcParams<'skill.preview'>) => Promise<AgentMuxRpcResult<'skill.preview'>>
}) {
  ports.handle('ui:listWorkspaceSkills', (_event, workspaceId, selection) =>
    readLauncherSkills(ports.workspaces(), workspaceId, selection, ports.preview))
}
