import { realpath } from 'node:fs/promises'
import { mintObjectId } from '@agentmux/core/object-id'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import type {
  AgentMuxControlSettingsWorkspaceAddRequest,
  AgentMuxControlResult
} from '@agentmux/core'
import { isFolderWorkspace, isScratchWorkspaceId, type WorkspaceRecord } from '../shared/contracts.js'
import { sameHostConnectionConfiguration } from '@agentmux/host/host-configuration'
import { createWorkspaceInputSchema } from './config-store.js'
import type { ConfigOwner } from './config-owner.js'
import { findWorkspaceByLocation, insertOrGetWorkspace } from './workspace-location.js'
import { localFolderLocation, observeLocalFolder, sameLocalFolder } from './workspace-folder-location.js'
import { configValuesEqual } from '../shared/config-edit.js'

function invalid(message: string): never {
  throw Object.assign(new Error(message), { code: 'INVALID_SETTING_VALUE' })
}

/** Registration uses the current committed config, never a pre-queue insertion snapshot. */
export async function registerWorkspace(
  value: unknown,
  owner: ConfigOwner,
  executionHost: (hostId: string) => unknown,
  purpose: 'project' | 'survey' = 'project'
): Promise<{ workspace: WorkspaceRecord; changed: boolean }> {
  const parsed = createWorkspaceInputSchema.safeParse(value)
  if (!parsed.success) {
    const issues = parsed.error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.code}`)
    invalid(`Invalid project: ${issues.join('; ')}.`)
  }
  const input = parsed.data
  const location = input.hostId === 'local' ? await observeLocalFolder(input.path) : undefined
  const fixedAddress = purpose === 'survey' && input.hostId === 'local'
  if (fixedAddress && (location?.path ?? await realpath(input.path)) !== input.path) {
    invalid('The Survey directory resolves to a different address. Restore its original location and check Agent setup again.')
  }
  let selectedId: string | undefined
  let changed = false
  const saved = await owner.update(current => {
    const currentHost = current.hosts.find(host => host.id === input.hostId)
    if (!currentHost) invalid(`Host “${input.hostId}” is not configured.`)
    if (input.expectedHost && !sameHostConnectionConfiguration(currentHost, input.expectedHost)) invalid('The saved Host connection changed before folder registration. Review the current connection and retry with the original folder input.')
    try {
      executionHost(input.hostId)
    } catch {
      invalid(`Host “${input.hostId}” is unavailable. Review Hosts settings before adding this project.`)
    }
    if (location) {
      const atPath = findWorkspaceByLocation(current.workspaces, input.hostId, location.path)
      if (atPath?.folderIdentity && !sameLocalFolder(atPath.folderIdentity, location.folderIdentity, fixedAddress && atPath.path === input.path)) {
        invalid(fixedAddress
          ? 'The original Survey folder could not be verified. Restore it at this address before retrying.'
          : 'This registered path now points to a different folder. Choose a new folder from the original Workspace to change its directory.')
      }
      const original = atPath ?? current.workspaces.find(workspace => workspace.hostId === input.hostId && !workspace.closeout &&
        workspace.folderIdentity && sameLocalFolder(workspace.folderIdentity, location.folderIdentity))
      if (original && isFolderWorkspace(original) && !isScratchWorkspaceId(original.id) && original.id !== NOTES_WORKSPACE_ID) {
        const updated = localFolderLocation(original, location.path, location)
        selectedId = updated.id
        changed = !configValuesEqual(original, updated)
        return changed ? { ...current, workspaces: current.workspaces.map(workspace => workspace.id === updated.id ? updated : workspace) } : current
      }
    }
    const insertion = insertOrGetWorkspace(current, {
      id: mintObjectId(),
      name: input.name?.trim() || input.path.split(/[\\/]/).filter(Boolean).pop() || input.path,
      hostId: input.hostId,
      path: location?.path ?? input.path,
      kind: 'folder',
      ...(location ? { folderIdentity: location.folderIdentity } : {})
    })
    selectedId = insertion.workspace.id
    changed = insertion.inserted
    return insertion.config
  })
  const workspace = saved.workspaces.find(item => item.id === selectedId)
  if (!workspace) throw new Error('Committed project registration is missing.')
  return { workspace: structuredClone(workspace), changed }
}

export async function executeSettingsWorkspaceAddControl(
  request: AgentMuxControlSettingsWorkspaceAddRequest,
  owner: ConfigOwner,
  executionHost: (hostId: string) => unknown
): Promise<Extract<AgentMuxControlResult, { operation: 'settings.workspaces.add' }>> {
  const { workspace: { id, folderIdentity: _physicalIdentity, ...value }, changed } = await registerWorkspace(request.input, owner, executionHost)
  return { operation: request.operation, item: { id, value }, changed }
}
