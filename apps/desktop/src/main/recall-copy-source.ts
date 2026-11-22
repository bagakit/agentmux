import { AgentMuxError } from '@agentmux/core'
import type { WorkspaceFiles } from '@agentmux/host/content-types'
import type { HostConfig, WorkspaceRecord } from '../shared/contracts.js'
import { sourceFilesMappingMatches, sourceTreeFileLocation } from '../shared/source-files.js'
import type { RuntimeController } from './runtime-controller.js'

/** Copy reads and writes use the pinned Runtime's Files authority, including receipt recovery. */
export function recallCopyFiles(
  runtime: Pick<RuntimeController, 'resolveSourceFiles' | 'sourceFilesCall'>,
  hostFor: (id: string) => HostConfig | undefined,
  local: Pick<WorkspaceFiles<WorkspaceRecord>, 'read' | 'write'>
): Pick<WorkspaceFiles<WorkspaceRecord>, 'read' | 'write'> {
  const location = async (workspace: WorkspaceRecord, path: string, signal?: AbortSignal) => {
    const host = hostFor(workspace.hostId)
    if (!host || host.kind !== 'ssh' || !host.runtimeId)
      throw new AgentMuxError('Confirm the original remote Host before copying this Recall file.', 'NOTEBOOK_COPY_SOURCE_UNAVAILABLE')
    const target = { hostId: host.id, expectedRuntimeId: host.runtimeId }
    const selected = await runtime.resolveSourceFiles(target, { kind: 'directory', path: workspace.path }, signal)
    if (selected.status !== 'located' || selected.locator.mount.hostId !== host.id ||
        selected.locator.mount.reference.runtimeId !== host.runtimeId || selected.locator.resource.hostId !== 'local' ||
        selected.locator.resource.workspacePath !== workspace.path || selected.locator.resource.zonePath !== workspace.path ||
        selected.locator.resource.logicalDirectory !== undefined || selected.locator.resource.path !== '.')
      throw new AgentMuxError('The original remote folder could not be confirmed for this Recall copy.', 'NOTEBOOK_COPY_SOURCE_UNAVAILABLE')
    return sourceTreeFileLocation(selected.locator, path)
  }
  return {
    async read(workspace, path, budget) {
      if (workspace.hostId === 'local') return local.read(workspace, path, budget)
      const original = await location(workspace, path, budget?.signal)
      const reply = await runtime.sourceFilesCall(original.target, 'file.read', {
        ...original.query, ...(budget ? { maxBytes: budget.maxFileBytes } : {})
      }, budget?.signal)
      const { resource, result } = reply.result
      if (!reply.carrierCurrent || !resource || !sourceFilesMappingMatches(original, resource, '.'))
        return { status: 'error', code: 'NOTEBOOK_COPY_SOURCE_UNAVAILABLE', message: 'The read did not confirm the original Recall file.' }
      return result.status === 'unknown' ? { ...result, status: 'error' } : result
    },
    async write(workspace, input, context) {
      if (workspace.hostId === 'local') {
        await context?.beforeWrite?.()
        return local.write(workspace, input, context)
      }
      let original
      try {
        if (!input.recallCopy) throw new Error('The original prepared Recall copy is required.')
        original = await location(workspace, input.path)
        await context?.beforeWrite?.()
      } catch (error) {
        return { status: 'error', code: 'NOTEBOOK_COPY_SOURCE_UNAVAILABLE', message: error instanceof Error ? error.message : String(error) }
      }
      const request = { ...original.query, expectedResource: original.resource, content: input.content, recallCopy: input.recallCopy }
      const receipt = input.expectedRevision === null
        ? await runtime.sourceFilesCall(original.target, 'file.create', { ...request, expectedRevision: null })
        : await runtime.sourceFilesCall(original.target, 'file.write', { ...request, expectedRevision: input.expectedRevision })
      const { resource, result } = receipt.result
      if (!receipt.carrierCurrent || !resource || !sourceFilesMappingMatches(original, resource, '.'))
        return { status: 'unknown', code: 'NOTEBOOK_COPY_RECEIPT_UNCONFIRMED', message: 'The original remote Files result is unconfirmed. Keep the copy request for inspection.' }
      return result
    }
  }
}
