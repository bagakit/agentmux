import type { OriginalFolderSpace } from '../../../shared/space-mount'
import { spaceMountKey } from '../../../shared/space-mount'
import { folderDirectoryFacts, type FolderDirectoryFact } from '@agentmux/core/space-folder-resources'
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
  return originalGroupFolderLookup(graph)(inputs, id)
}

/** One save may resolve many original members. Only index the captured graph
 * when a member lacks a retained locator. Multiple bindings stay ambiguous. */
export function originalGroupFolderLookup(graph?: AgentMuxSpatialGraph | null) {
  let owned: Map<string, FolderDirectoryFact | null> | undefined
  return (inputs: unknown, id: string): OriginalFolderSpace | undefined => {
    if (!id.startsWith(sourcePrefix)) return undefined
    const key = id.slice(sourcePrefix.length)
    const retained = mountedFolder(inputs, key)
    if (retained || !graph) return retained
    if (!owned) {
      owned = new Map()
      for (const fact of folderDirectoryFacts(graph).folders) {
        const address = spaceMountKey(fact)
        owned.set(address, owned.has(address) ? null : fact)
      }
    }
    const fact = owned.get(key)
    if (!fact) return undefined
    const { runtimeId, spaceId, resource, zoneId } = fact
    return { target: { hostId: 'local', reference: { runtimeId, spaceId }, zoneId, workspaceId: resource.id }, resource }
  }
}

/** A project can appear in multiple groups. Preserve their order and exact references. */
export function projectMemberships(groups: readonly AgentMuxProjectGroupFact[]) {
  const memberships = new Map<string, AgentMuxProjectGroupFact[]>()
  for (const group of groups) for (const id of group.projectIds) {
    const existing = memberships.get(id)
    if (existing) existing.push(group)
    else memberships.set(id, [group])
  }
  return memberships
}

export function groupProjectsById(projects: readonly GroupProject[]) {
  return new Map(projects.map(project => [project.id, project]))
}

/** Reject only an invalid organization request; original resources and Runs stay usable. */
export function validateProjectGroup(group: AgentMuxProjectGroupFact, groups: readonly AgentMuxProjectGroupFact[], workspaces: readonly WorkspaceRecord[], inputs?: unknown, lookup = originalGroupFolderLookup()): AgentMuxProjectGroupFact {
  if (!group.groupId || !group.name.trim()) throw new Error('Give the project group a name.')
  if (group.projectIds.length < 2 || new Set(group.projectIds).size !== group.projectIds.length) throw new Error('Choose at least two distinct Projects.')
  const existing = groups.find(value => value.groupId === group.groupId)
  const renaming = existing && existing.projectIds.length === group.projectIds.length && existing.projectIds.every((id, index) => id === group.projectIds[index])
  if (!renaming) {
    const retained = new Set(existing?.projectIds)
    const projects = new Map(projectWorkspaces(workspaces).map(project => [project.id, project]))
    if (group.projectIds.some(id => !projects.has(id) && !retained.has(id) && !lookup(inputs, id))) throw new Error('A selected Project registration changed. Review the current projects; your selection is retained.')
  }
  return { ...group, name: group.name.trim(), projectIds: [...group.projectIds] }
}

/** Original Project reference remains useful even while its registration is unavailable. */
export function projectGroupMember(id: string, projects: ReadonlyMap<string, GroupProject>) {
  const project = projects.get(id)
  if (project) return { project, name: project.name, hostId: project.hostId, path: project.repoPath }
  if (id.startsWith(sourcePrefix)) return { project: undefined, name: 'Original folder', hostId: null, path: 'Original device unavailable' }
  let identity: unknown
  try { identity = JSON.parse(id) } catch { /* The opaque reference is retained verbatim. */ }
  const hostId = Array.isArray(identity) && typeof identity[0] === 'string' ? identity[0] : null
  const path = Array.isArray(identity) && typeof identity[1] === 'string' ? identity[1] : id
  return { project: undefined, name: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path, hostId, path }
}
