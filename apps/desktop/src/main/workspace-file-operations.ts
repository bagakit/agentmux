import type { ExecutionHost } from '@agentmux/core'
import {
  matchesWorkspaceSshFileTarget, ORIGINAL_FILE_HOST_CHANGED,
  type HostConfig, type WorkspaceFileReadResult, type WorkspaceFileWriteInput,
  type WorkspaceFileWriteResult, type WorkspaceRecord, type WorkspaceSshFileTarget
} from '../shared/contracts.js'

type WorkspaceFileOperationsOwner = {
  workspace(id: string): WorkspaceRecord | undefined
  host(id: string): HostConfig | undefined
  executionHost(id: string, expected: HostConfig): ExecutionHost
  read(workspace: WorkspaceRecord, path: string): Promise<WorkspaceFileReadResult>
  write(workspace: WorkspaceRecord, input: WorkspaceFileWriteInput): Promise<WorkspaceFileWriteResult>
}

/** Admit Desktop file document I/O against the same original workspace and execution route. */
export function createWorkspaceFileOperations(owner: WorkspaceFileOperationsOwner) {
  return {
    async read(workspaceId: string, path: string, target?: WorkspaceSshFileTarget): Promise<WorkspaceFileReadResult> {
      const original = owner.workspace(workspaceId)
      if (!original) {
        if (target) return ORIGINAL_FILE_HOST_CHANGED
        throw new Error(`Unknown workspace: ${workspaceId}`)
      }
      const host = owner.host(original.hostId)
      if (target && !matchesWorkspaceSshFileTarget(original, host, target)) return ORIGINAL_FILE_HOST_CHANGED
      // Runtime adoption can precede publication of its saved connection to Renderer.
      const expected = target?.host ?? (host?.kind === 'ssh' ? host : undefined)
      if (!expected) return await owner.read(original, path)
      const admitted = () => owner.executionHost(original.hostId, expected)
      try {
        const execution = admitted()
        const result = await owner.read(original, path)
        const current = owner.workspace(workspaceId)
        if (current?.hostId !== original.hostId || current.path !== original.path || admitted() !== execution) return ORIGINAL_FILE_HOST_CHANGED
        return result
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === ORIGINAL_FILE_HOST_CHANGED.code) return ORIGINAL_FILE_HOST_CHANGED
        throw error
      }
    },
    async write(workspaceId: string, input: WorkspaceFileWriteInput, target?: WorkspaceSshFileTarget): Promise<WorkspaceFileWriteResult> {
      const original = owner.workspace(workspaceId)
      if (!original) {
        if (target) return ORIGINAL_FILE_HOST_CHANGED
        throw new Error(`Unknown workspace: ${workspaceId}`)
      }
      if (target && !matchesWorkspaceSshFileTarget(original, owner.host(original.hostId), target)) return ORIGINAL_FILE_HOST_CHANGED
      return owner.write(original, input)
    }
  }
}
