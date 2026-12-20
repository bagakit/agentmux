import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { AGENTMUX_AGENT_PRESENTATION_NAME_SOURCES } from './space-control.js'

const code = 'CONTROL_PROTOCOL_ERROR'
const invalid = () => new AgentMuxError('The original Host returned invalid names, unrelated data or status for a title preview.', code)
const id = (value: unknown) => typeof value === 'string' && !!value.trim() && value !== 'self' && !/[\0\r\n]/u.test(value)
const optionalText = (value: unknown) => value === undefined || typeof value === 'string'
const nullableId = (value: unknown) => value === null || id(value)
function checkRows(value: unknown, valid: (row: Record<string, unknown>) => boolean) {
  if (!Array.isArray(value)) throw invalid()
  for (const item of value) if (!valid(rpcRecord(item, undefined, code))) throw invalid()
}

/** Shared by the public codec and the browser Relay. Only a retained position
 * can supply a title. Never let a title response claim a Run or attention fact. */
export function assertSpaceTitlePreview(result: unknown): void {
  const catalog = rpcRecord(rpcRecord(result, undefined, code).catalog,
    ['spaces', 'zones', 'bindings', 'tabs', 'regions', 'locations', 'projectGroups', 'agentPresentation'], code)
  // Relay forwards the raw catalog. Focus indexes all positions, even those
  // which supplied no name, before resolving an individual Agent route.
  checkRows(catalog.spaces, row => id(row.spaceId) && id(row.hostId) && typeof row.name === 'string' &&
    typeof row.kind === 'string' && ['folder', 'topic', 'mote', 'container'].includes(row.kind) && typeof row.directoryPath === 'string' &&
    nullableId(row.projectId) && optionalText(row.topicId) && optionalText(row.issue))
  checkRows(catalog.zones, row => id(row.zoneId) && id(row.workspaceId) && nullableId(row.hostId) &&
    (row.directoryPath === null || typeof row.directoryPath === 'string') && (row.branch === null || typeof row.branch === 'string') &&
    typeof row.kind === 'string' && ['directory', 'worktree', 'home', 'unknown'].includes(row.kind) && optionalText(row.issue))
  checkRows(catalog.bindings, row => id(row.spaceId) && id(row.zoneId))
  checkRows(catalog.tabs, row => id(row.tabId) && id(row.workspaceId) && nullableId(row.zoneId) &&
    (row.name === null || typeof row.name === 'string') && Array.isArray(row.regionIds) && row.regionIds.every(id) && optionalText(row.issue))
  checkRows(catalog.locations, row => nullableId(row.spaceId) && nullableId(row.zoneId) &&
    [row.workspaceId, row.displayWorkspaceId, row.groupId, row.tabId, row.regionId].every(id))
  if (catalog.projectGroups !== undefined) checkRows(catalog.projectGroups, row => id(row.groupId) &&
    typeof row.name === 'string' && Array.isArray(row.projectIds) && row.projectIds.every(id))
  const routes = new Set<string>()
  checkRows(catalog.regions, region => {
    if (!id(region.tabId) || !id(region.regionId) || !nullableId(region.agentSessionId) || !nullableId(region.runId) ||
      typeof region.kind !== 'string' || !['agent', 'terminal', 'browser', 'file', 'git', 'git-diff', 'launcher'].includes(region.kind)) return false
    const execution = region.execution === null ? null : rpcRecord(region.execution, undefined, code)
    if (execution && (!id(execution.hostId) || typeof execution.cwd !== 'string' || execution.runtimeId !== undefined && !id(execution.runtimeId))) return false
    if (region.file !== undefined) {
      const file = rpcRecord(region.file, undefined, code)
      if (!id(file.workspaceId) || typeof file.path !== 'string' || !optionalText(file.zoneRelativePath) || !optionalText(file.issue)) return false
    }
    if (region.browserId !== undefined && !id(region.browserId)) return false
    if (region.creationOperationId !== undefined && !id(region.creationOperationId)) return false
    if (region.association !== undefined && (region.agentSessionId !== null || !id(rpcRecord(region.association, undefined, code).operationId))) return false
    if (region.agentSessionId !== null) {
      if (region.kind !== 'agent') return false
      routes.add(JSON.stringify([execution?.hostId ?? null, region.agentSessionId]))
    }
    return true
  })
  if (catalog.agentPresentation === undefined) return
  if (!Array.isArray(catalog.agentPresentation)) throw invalid()
  for (const item of catalog.agentPresentation) {
    const row = rpcRecord(item, ['hostId', 'agentSessionId', 'name', 'nameSource', 'project', 'projectGroup', 'providerId',
      'detail', 'group', 'state', 'stateMark', 'presenceUnknown', 'recap'], code)
    if (!nullableId(row.hostId) || !id(row.agentSessionId) || typeof row.name !== 'string' || !row.name.trim() ||
      row.nameSource !== undefined && !(AGENTMUX_AGENT_PRESENTATION_NAME_SOURCES as readonly unknown[]).includes(row.nameSource) ||
      typeof row.providerId !== 'string' || typeof row.project !== 'string' || typeof row.detail !== 'string' ||
      row.state !== 'unknown' || row.group !== 'unknown' || row.stateMark !== 'unknown' || row.presenceUnknown !== true ||
      row.recap !== null || !routes.delete(JSON.stringify([row.hostId, row.agentSessionId]))) throw invalid()
    if (row.projectGroup !== undefined) {
      const group = rpcRecord(row.projectGroup, ['key', 'projectId', 'hostId', 'name', 'spaceId'], code)
      if (![group.key, group.projectId, group.hostId, group.name].every(value => typeof value === 'string') ||
        group.spaceId !== null && typeof group.spaceId !== 'string') throw invalid()
    }
  }
}
