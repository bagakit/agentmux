import type { WorkspaceRecord } from '../../../shared/contracts'
import type { FocusScanLane } from './focus-collection-lanes'
import { focusGroupReadScope } from './focus-group-reference'

export const focusGroupProjectKey = (project: Pick<WorkspaceRecord, 'hostId' | 'id' | 'path'>) => JSON.stringify([project.hostId, project.id, project.path])
/** Frozen public scope and displayed identities, independent of labels or card state. */
export function focusGroupTaskScopeKey(lane: FocusScanLane, resources: readonly WorkspaceRecord[]): string {
  return JSON.stringify([focusGroupReadScope(lane, resources) ?? ['unconfirmed-group', lane.hostId, lane.id],
    lane.contextRefs.map(ref => [ref.hostId, ref.id]).sort()])
}

/** A single confirmed project must own every source. A Collection's first Topic,
 * a matching directory prefix or the active workbench cannot choose for the group. */
export function sharedTaskProject(projects: readonly WorkspaceRecord[], members: readonly {
  hostId: string; workspacePath: string; workspace?: WorkspaceRecord | undefined
}[]) {
  if (!members.length) return undefined
  const locations = new Map<string, WorkspaceRecord | undefined>()
  const key = (host: string, path: string) => JSON.stringify([host, path])
  for (const project of projects) {
    const location = key(project.hostId, project.path)
    locations.set(location, locations.has(location) ? undefined : project)
  }
  let selected: WorkspaceRecord | undefined
  for (const { workspace, hostId, workspacePath } of members) {
    if (workspace && workspace.hostId !== hostId) return undefined
    const resource = workspace ?? locations.get(key(hostId, workspacePath))
    if (!resource) return undefined
    const project = locations.get(key(hostId, resource.repoPath ?? resource.path))
    if (!project || selected && selected !== project) return undefined
    selected = project
  }
  return selected
}
