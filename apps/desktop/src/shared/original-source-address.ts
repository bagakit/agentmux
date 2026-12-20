import type { SpaceMountRecord } from './space-mount'

/** Private view addresses only. They never attest to the current owner or Run. */
export const sourceWorkspacePrefix = 'original-source-workspace:'
const sourceTabPrefix = 'original-source-tab:'
const sourceRegionPrefix = 'original-source-region:'
export function isSourceProjectionTarget(target: import('@agentmux/core').AgentMessageSpatialTarget): boolean {
  return target.kind === 'tab' ? target.tabId.startsWith(sourceTabPrefix) : target.regionId.startsWith(sourceRegionPrefix)
}
const sourceGroupPrefix = 'original-source-group:'
type SourceProjectionLocation = Pick<SpaceMountRecord, 'reference' | 'zoneId' | 'workspaceId'> & Partial<Pick<SpaceMountRecord, 'hostId'>>
const qualified = (prefix: string, target: SourceProjectionLocation, id: string) => prefix + JSON.stringify([target.reference.runtimeId, target.reference.spaceId, target.zoneId, id])
export const originalSourceWorkspaceId = (target: SourceProjectionLocation) => qualified(sourceWorkspacePrefix, target, target.workspaceId)
export const originalSourceTabProjectionId = (target: SourceProjectionLocation, tabId: string) => qualified(sourceTabPrefix, target, tabId)
export const originalSourceRegionProjectionId = (target: SourceProjectionLocation, regionId: string) => qualified(sourceRegionPrefix, target, regionId)
export const originalSourceGroupProjectionId = (target: SpaceMountRecord, groupId: string) => qualified(sourceGroupPrefix, target, groupId)
export const sourceSessionPrefix = 'original-source-member:'
export function originalSourceSessionId(target: SourceProjectionLocation, tabId: string, regionId: string, agentSessionId: string): string {
  return sourceSessionPrefix + JSON.stringify([target.reference.runtimeId, target.reference.spaceId, tabId, regionId, agentSessionId])
}

function addressParts(value: string, prefix: string, length: number): string[] | undefined {
  if (typeof value !== 'string' || !value.startsWith(prefix)) return
  try {
    const fields: unknown = JSON.parse(value.slice(prefix.length))
    if (Array.isArray(fields) && fields.length === length &&
        fields.every(field => typeof field === 'string' && field && !field.includes('\0'))) return fields
  } catch { /* A legacy or malformed label provides no projection identity. */ }
}

/** Match every display dimension with the same encoders used by the original Space view. */
export function originalSourceAgentAddress(row: { workspaceId: string; tabId: string; regionId: string; sessionId: string }) {
  const workspace = addressParts(row.workspaceId, sourceWorkspacePrefix, 4)
  const member = addressParts(row.sessionId, sourceSessionPrefix, 5)
  if (!workspace || !member) return
  const [runtimeId, spaceId, zoneId, workspaceId] = workspace as [string, string, string, string]
  const [, , tabId, regionId, agentSessionId] = member as [string, string, string, string, string]
  const target = { reference: { runtimeId, spaceId }, zoneId, workspaceId }
  if (originalSourceWorkspaceId(target) === row.workspaceId &&
      originalSourceTabProjectionId(target, tabId) === row.tabId &&
      originalSourceRegionProjectionId(target, regionId) === row.regionId &&
      originalSourceSessionId(target, tabId, regionId, agentSessionId) === row.sessionId)
    return { runtimeId, spaceId, zoneId, workspaceId, tabId, regionId, agentSessionId }
}
