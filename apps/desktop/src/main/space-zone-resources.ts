import type { ExecutionHost } from '@agentmux/core'
import { findWorkspaceByLocation } from './workspace-location.js'
import type { AppConfig, ScratchTopicSnapshot } from '../shared/contracts.js'
import { projectResourceWorkspace, spatialSources, type SpaceZoneResourceInput, type SpaceZoneResourceResult } from '../shared/space-addresses.js'
import type { WorktreeService } from './worktree-service.js'
import { WorktreeRetainedError } from './worktree-service.js'

export type SpaceZoneResourcePorts = {
  host(hostId: string): ExecutionHost
  config(): AppConfig
  topics(): Promise<ScratchTopicSnapshot[]>
  worktrees: Pick<WorktreeService, 'createForBranch'>
  register(input: { hostId: string; path: string }): Promise<{ workspace: import('../shared/contracts.js').WorkspaceRecord; changed: boolean }>
}

/** One resource creation via existing owners; failures never compensate by deleting a checkout. */
export async function createSpaceZoneResource(input: SpaceZoneResourceInput, ports: SpaceZoneResourcePorts): Promise<SpaceZoneResourceResult> {
  const config = ports.config()
  const known = (topics: ScratchTopicSnapshot[]) => spatialSources(config, topics).spaces.some(item => item.spaceId === input.spaceId)
  if (!known([]) && !known(await ports.topics())) throw Object.assign(new Error('Space is not known. Run amux space ls.'), { code: 'UNKNOWN_SPACE' })
  const resource = input.resource
  const source = projectResourceWorkspace(config.workspaces, resource.projectId, resource.sourceWorkspaceId)
  if (!resource.path.startsWith('/') || resource.path.includes('\0')) throw new Error('A Zone needs an absolute directory.')
  const fact: SpaceZoneResourceResult['resource'] = { projectId: resource.projectId, sourceWorkspaceId: source.id, hostId: source.hostId, path: resource.path,
    workspaceId: null, kind: resource.kind, branch: resource.kind === 'worktree' ? resource.branch : null }
  if (findWorkspaceByLocation(config.workspaces, source.hostId, resource.path)) {
    throw Object.assign(new Error('This directory is already bound to a Workspace/Zone; choose its existing Zone or a new directory.'), { code: 'SPACE_RESOURCE_ALREADY_BOUND' })
  }
  if (resource.kind === 'directory') {
    const metadata = await ports.host(source.hostId).run('test', ['-d', resource.path], { timeoutMs: 20_000, maxOutputBytes: 256 * 1024 })
    if (metadata.exitCode === 1) throw Object.assign(new Error('The Zone directory does not exist or is not a directory.'), { code: 'SPACE_DIRECTORY_UNAVAILABLE' })
    if (metadata.exitCode !== 0) throw Object.assign(new Error('The directory probe did not complete; no resource was registered.'), { code: 'SPACE_DIRECTORY_UNKNOWN' })
    const { workspace, changed } = await ports.register({ hostId: source.hostId, path: resource.path })
    if (!changed) throw Object.assign(new Error('This directory was already registered while creating the Zone; its previous space placement is retained.'), { code: 'SPACE_RESOURCE_ALREADY_BOUND' })
    return { config: ports.config(), workspace, resource: { ...fact, path: workspace.path, workspaceId: workspace.id } }
  }
  try {
    const selected = await ports.worktrees.createForBranch({ workspaceId: source.id, path: resource.path,
      branch: resource.branch, createBranch: resource.createBranch,
      ...(resource.registerExisting ? { registerExisting: true } : {}) }, config)
    return { config: selected.config, workspace: selected.workspace,
      resource: { ...fact, path: selected.workspace.path, workspaceId: selected.workspace.id } }
  } catch (cause) {
    if (!(cause instanceof WorktreeRetainedError)) throw cause
    return { config: ports.config(), workspace: null, resource: fact,
      issue: { code: 'WORKTREE_REGISTRATION_UNCONFIRMED', message: cause.message } }
  }
}
