import type { SpaceAuthorityRef, SpaceCloseApply, SpaceCloseInspect, SpaceClosePrepare, SpaceCloseReceipt, SpaceCloseTarget, SpaceCloseSurfaceOwner } from '@agentmux/core'

export type SourceWorkbenchCloseMember = { tabId: string; regionId: string; kind: SpaceCloseSurfaceOwner['kind']; agentSessionId: string | null; scope: 'tab' | 'region' }
export type SourceWorkbenchCloseDestination = { hostId: string; reference: SpaceAuthorityRef }
export type SourceWorkbenchCloseLocations = { kind: SpaceCloseTarget['kind']; locations: Array<{ displayWorkspaceId: string; groupId: string; tabId: string; regionId: string }> }
export type SourceWorkbenchCloseCall = SourceWorkbenchCloseDestination & (
  | { method: 'space.close.prepare'; request: SpaceClosePrepare; member: SourceWorkbenchCloseMember }
  | { method: 'space.close.apply'; request: SpaceCloseApply }
  | { method: 'space.close.inspect'; request: SpaceCloseInspect }
)
export type SourceWorkbenchCloseResult = { operation: SpaceCloseReceipt | null }

/** A recovered receipt must still describe the member that opened this review. */
export function sourceWorkbenchCloseMemberMatches(record: SpaceCloseReceipt, member: SourceWorkbenchCloseMember): boolean {
  return record.plan.target.tabId === member.tabId && record.plan.projection.surfaces.some(({ owner, binding }) =>
    owner.regionId === member.regionId && owner.kind === member.kind &&
    (owner.kind !== 'agent' ? member.agentSessionId === null : (binding?.agentSessionId ?? owner.sessionId) === member.agentSessionId))
}

export function sameSourceCloseTarget(expected: SpaceCloseTarget, actual: SpaceCloseTarget): boolean {
  return expected.kind !== 'unplaced-tab' && actual.kind !== 'unplaced-tab' &&
    expected.kind === actual.kind && expected.displayWorkspaceId === actual.displayWorkspaceId &&
    expected.groupId === actual.groupId && expected.tabId === actual.tabId &&
    (expected.kind !== 'region' || actual.kind === 'region' && expected.regionId === actual.regionId)
}

export function assertSourceWorkbenchCloseReceipt(record: SpaceCloseReceipt, request: SpaceClosePrepare,
  member: SourceWorkbenchCloseMember, onlyMember?: true): void {
  if (record.operationId !== request.operationId || !sourceWorkbenchCloseMemberMatches(record, member) ||
    onlyMember && record.plan.projection.surfaces.length !== 1 || !sameSourceCloseTarget(request.target, record.plan.target))
    throw Object.assign(Error('This original plan contains a changed member or position. Its operation is retained. Return to the workface and close its current position.'), { code: 'SOURCE_CLOSE_REVIEW_REQUIRED' })
}
