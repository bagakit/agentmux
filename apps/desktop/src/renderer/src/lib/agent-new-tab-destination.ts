import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import type { WorkspaceLayout } from '@agentmux/layout'

type Execution = { hostId: string; cwd?: string }
function matchesExecution(zone: AgentMuxSpaceCatalog['zones'][number], execution?: Execution): boolean {
  return zone.kind !== 'unknown' && !zone.issue && (!execution ||
    zone.hostId === execution.hostId && (execution.cwd === undefined || zone.directoryPath === execution.cwd))
}

/** Explicit existing spatial destination. No focused/first Group is substituted. */
export type AgentNewTabDestination = { zoneId: string; spaceId?: string; displayWorkspaceId: string; groupId: string; newTab: true }
export function agentNewTabDestinations(catalog: AgentMuxSpaceCatalog, layouts: Readonly<Record<string, WorkspaceLayout>>,
  execution?: Execution, presentation?: Pick<AgentNewTabDestination, 'displayWorkspaceId' | 'groupId'>) {
  const displays = (presentation ? [[presentation.displayWorkspaceId, layouts[presentation.displayWorkspaceId]]] as const : Object.entries(layouts))
    .flatMap(([displayWorkspaceId, layout]) => (layout?.groups ?? []).filter(group => !presentation || group.id === presentation.groupId)
      .map(group => ({ displayWorkspaceId, groupId: group.id })))
  const spaceById = new Map(catalog.spaces.filter(space => !space.issue).map(space => [space.spaceId, space]))
  const bindingsByZone = new Map<string, string[]>()
  for (const { zoneId, spaceId } of catalog.bindings) {
    const ids = bindingsByZone.get(zoneId)
    if (ids) ids.push(spaceId)
    else bindingsByZone.set(zoneId, [spaceId])
  }
  return catalog.zones.filter(zone => matchesExecution(zone, execution)).flatMap(zone => {
    const bindings = bindingsByZone.get(zone.zoneId)
    const spaces = bindings ? bindings.flatMap(spaceId => {
      const space = spaceById.get(spaceId)
      return space ? [space] : []
    }) : [null]
    return spaces.flatMap(space => displays.map(({ displayWorkspaceId, groupId }) => {
      const destination: AgentNewTabDestination = { zoneId: zone.zoneId, ...(space ? { spaceId: space.spaceId } : {}), displayWorkspaceId, groupId, newTab: true }
      return { destination, value: JSON.stringify(destination), label: `${space?.name ?? zone.directoryPath ?? zone.zoneId} · ${displayWorkspaceId} · ${groupId}`,
        description: `${zone.hostId} · ${zone.directoryPath ?? zone.zoneId} · New Tab` }
    }))
  })
}
export function requireAgentNewTabDestination(destination: AgentNewTabDestination, catalog: AgentMuxSpaceCatalog,
  layouts: Readonly<Record<string, WorkspaceLayout>>, execution?: Execution): AgentNewTabDestination {
  const zone = catalog.zones.find(zone => zone.zoneId === destination.zoneId)
  const display = layouts[destination.displayWorkspaceId]?.groups.some(group => group.id === destination.groupId)
  const binding = destination.spaceId === undefined
    ? !catalog.bindings.some(binding => binding.zoneId === destination.zoneId)
    : catalog.bindings.some(binding => binding.zoneId === destination.zoneId && binding.spaceId === destination.spaceId) &&
      catalog.spaces.some(space => space.spaceId === destination.spaceId && !space.issue)
  if (!zone || !matchesExecution(zone, execution) || !display || !binding) {
    throw new Error('The chosen Space, Zone or Group changed. The original Agent is kept; choose an existing destination again.')
  }
  return { ...destination }
}
