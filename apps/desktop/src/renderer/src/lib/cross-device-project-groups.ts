import type { OriginalFolderSpace } from '../../../shared/space-mount'
import { spaceMountKey } from '../../../shared/space-mount'
import { folderDirectoryFacts } from '@agentmux/core/space-folder-resources'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { mountedFolder } from './space-mount-view'
import type { AgentMuxProjectGroupFact } from '@agentmux/core/control'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { projectWorkspaces, type WorkspaceProject } from './workspace-projects'

/** Group references follow the original Space, independent of the current route.
 * A display reference never enters the local Workspace or Session catalog. */
const sourcePrefix = 'original-folder:'
export const originalGroupId = (reference: OriginalFolderSpace['target']['reference']) => sourcePrefix + spaceMountKey(reference)
export type GroupProject = WorkspaceProject & { original?: OriginalFolderSpace; deviceLabel?: string }

export function originalGroupFolder(inputs: unknown, id: string, graph?: AgentMuxSpatialGraph | null): OriginalFolderSpace | undefined {
  if (!id.startsWith(sourcePrefix)) return undefined
  const key = id.slice(sourcePrefix.length)
  const retained = mountedFolder(inputs, key)
  if (retained || !graph) return retained
  const matches = folderDirectoryFacts(graph).folders.filter(f => spaceMountKey(f) === key)
  if (matches.length !== 1) return undefined
  const { runtimeId, spaceId, resource, zoneId } = matches[0]!
  return { target: { hostId: 'local', reference: { runtimeId, spaceId }, zoneId, workspaceId: resource.id }, resource }
}

export async function openGroupProject(project: GroupProject, state: {
  mountedSpaceInputs: unknown
  activeWorkspaceId: string | null
  openOriginalSpaceLocation(folder: OriginalFolderSpace): void
  selectWorkspace(id: string): Promise<void>
  reportError(error: unknown): void
}, graph?: AgentMuxSpatialGraph | null) {
  if (project.original) {
    try {
      const folder = originalGroupFolder(state.mountedSpaceInputs, project.id, graph)
      if (!folder) throw new Error('The original directory is unavailable. Reopen it from its device to restore this member.')
      state.openOriginalSpaceLocation(folder)
    } catch (error) { state.reportError(error) }
  } else {
    const active = project.workspaces.find(workspace => workspace.id === state.activeWorkspaceId)
    await state.selectWorkspace(active?.id ?? project.preferredWorkspaceId)
  }
}

export function projectGroupsFor(groups: readonly AgentMuxProjectGroupFact[], projectId: string) {
  return groups.filter(group => group.projectIds.includes(projectId))
}

/** Reject only an invalid organization request; original resources and Runs stay usable. */
export function validateProjectGroup(group: AgentMuxProjectGroupFact, groups: readonly AgentMuxProjectGroupFact[], workspaces: readonly WorkspaceRecord[], inputs?: unknown, graph?: AgentMuxSpatialGraph | null): AgentMuxProjectGroupFact {
  if (!group.groupId || !group.name.trim()) throw new Error('Give the project group a name.')
  if (group.projectIds.length < 2 || new Set(group.projectIds).size !== group.projectIds.length) throw new Error('Choose at least two distinct Projects.')
  const existing = groups.find(value => value.groupId === group.groupId)
  const renaming = existing && existing.projectIds.length === group.projectIds.length && existing.projectIds.every((id, index) => id === group.projectIds[index])
  if (!renaming) {
    const projects = new Map(projectWorkspaces(workspaces).map(project => [project.id, project]))
    if (group.projectIds.some(id => !projects.has(id) && !existing?.projectIds.includes(id) && !originalGroupFolder(inputs, id, graph))) throw new Error('A selected Project registration changed. Review the current projects; your selection is retained.')
  }
  return { ...group, name: group.name.trim(), projectIds: [...group.projectIds] }
}

/** Original Project reference remains useful even while its registration is unavailable. */
export function projectGroupMember(id: string, projects: readonly GroupProject[]) {
  const project = projects.find(project => project.id === id)
  if (project) return { project, name: project.name, hostId: project.hostId, path: project.repoPath }
  if (id.startsWith(sourcePrefix)) return { project: undefined, name: 'Original folder', hostId: null, path: 'Original device unavailable' }
  let identity: unknown
  try { identity = JSON.parse(id) } catch { /* The opaque reference is retained verbatim. */ }
  const hostId = Array.isArray(identity) && typeof identity[0] === 'string' ? identity[0] : null
  const path = Array.isArray(identity) && typeof identity[1] === 'string' ? identity[1] : id
  return { project: undefined, name: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path, hostId, path }
}
