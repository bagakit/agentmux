import type { WorkspaceRecord } from '../../../shared/contracts'
import type { FocusScanLane } from './focus-collection-lanes'
import { focusGroupReadScope } from './focus-group-reference'

export const focusGroupProjectKey = (project: Pick<WorkspaceRecord, 'hostId' | 'id' | 'path'>) => JSON.stringify([project.hostId, project.id, project.path])
/** Frozen public scope and displayed identities, independent of labels or card state. */
export function focusGroupTaskScopeKey(lane: FocusScanLane, resources: readonly WorkspaceRecord[]): string {
  return JSON.stringify([focusGroupReadScope(lane, resources) ?? ['unconfirmed-group', lane.hostId, lane.id],
    lane.contextRefs.map(ref => [ref.hostId, ref.id]).sort()])
}
