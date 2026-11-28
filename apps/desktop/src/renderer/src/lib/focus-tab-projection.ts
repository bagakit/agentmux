import { selectSpatialCatalog } from '@agentmux/core/spatial-graph'
import { workbenchSurfaces, type WorkbenchNavigationTab, type WorkbenchNavigationTabs } from './workbench-tabs'
import { isSessionSurface } from './workbench-surface-kinds'
import type { AgentMuxDesktopSpaceSelection, AgentMuxSpaceCatalog } from '@agentmux/core/control'
import type { AgentFocusContext } from './agent-focus'
import { sameWorkbenchProjectionSelection, type WorkbenchProjection, type WorkbenchProjectionSelection } from './workbench-projection'
import { mainRegionReference } from './desktop-focus-navigation'

export const FOCUS_WORKBENCH_PRESENTATION_ID = 'focus-workbench'

export type ExecutionFocusPresentation = {
  projection: WorkbenchProjection | null
  issue: string | null
  references: readonly WorkbenchProjectionSelection[]
  unselected?: boolean
}

/** Main presentation consumes the durable Desktop choice, independently of Agent MRU. */
export function mainFocusPresentation(
  choice: AgentMuxDesktopSpaceSelection | null,
  tabs: WorkbenchNavigationTabs,
  catalog: AgentMuxSpaceCatalog | null,
  onSelect: WorkbenchProjection['onSelect'],
  level: 'tab' | 'region' = 'tab'
): ExecutionFocusPresentation {
  if (!choice) return { projection: null, issue: null, references: [] }
  // A parent with no selected leaf is a normal navigation choice, not an
  // unconfirmed Region. Keep all original members without selecting a peer.
  if (catalog && !choice.tabId && !choice.regionId && choice.zoneId &&
    catalog.zones.some(zone => zone.zoneId === choice.zoneId && zone.kind !== 'unknown' && !zone.issue) &&
    (choice.spaceId === null
      ? !catalog.bindings.some(binding => binding.zoneId === choice.zoneId)
      : catalog.bindings.some(binding => binding.zoneId === choice.zoneId && binding.spaceId === choice.spaceId))) {
    return { projection: { entity: { kind: 'zone', zoneId: choice.zoneId },
      presentationId: FOCUS_WORKBENCH_PRESENTATION_ID, displayWorkspaceId: choice.workspaceId,
      catalog, selectionMode: 'occurrence', selection: [], onSelect }, issue: null, references: [] }
  }
  if (catalog && !choice.tabId && !choice.zoneId &&
    catalog.spaces.some(space => space.spaceId === choice.spaceId && !space.issue)) {
    return { projection: null, issue: null, references: [], unselected: true }
  }
  const locations = catalog?.locations.filter(location => location.displayWorkspaceId === choice.workspaceId &&
    location.tabId === choice.tabId && (!choice.regionId || location.regionId === choice.regionId)) ?? []
  const references = [...new Map(locations.map(location => {
    const reference = { displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId,
      tabId: location.tabId, regionId: location.regionId }
    return [JSON.stringify(reference), reference] as const
  })).values()]
  const reference = mainRegionReference(choice)
  if (!catalog || !reference || !tabs[reference.tabId]?.regions[reference.regionId] ||
    !references.some(location => sameWorkbenchProjectionSelection(location, reference))) return { projection: null, references,
    issue: 'The selected object has no confirmed Region occurrence. Its original workface and reference are kept; choose an exact existing location.' }
  return { projection: { entity: level === 'region' ? { kind: 'region', regionId: reference.regionId } : { kind: 'tab', tabId: reference.tabId },
    presentationId: FOCUS_WORKBENCH_PRESENTATION_ID, displayWorkspaceId: reference.displayWorkspaceId,
    catalog: selectSpatialCatalog(catalog, { displayWorkspaceId: reference.displayWorkspaceId, groupId: reference.groupId, tabId: reference.tabId }),
    selection: [reference], onSelect },
    // Parent classification cannot withdraw an exact surviving workface. Keep
    // the durable choice unchanged; explicit navigation still uses its owner.
    issue: locations.some(location => location.groupId === reference.groupId &&
      location.spaceId === choice.spaceId && location.zoneId === choice.zoneId) ? null
      : 'The original Space or Zone membership is no longer confirmed. The exact Tab and Region remain available.', references }
}

/** Resolve the original occurrence once for both navigation and rendering. */
export function executionFocusLocation(
  execution: Pick<AgentFocusContext['execution'], 'sessionId' | 'reference'>,
  tabs: WorkbenchNavigationTabs,
  catalog: AgentMuxSpaceCatalog | null,
  canonicalAgentSessionId: string | null = execution.sessionId
): { reference?: WorkbenchProjectionSelection; issue: string | null; references: readonly WorkbenchProjectionSelection[] } {
  if (!execution.sessionId) return { issue: null, references: [] }
  if (!catalog) return { issue: 'The original work surface directory is still restoring. Its Session and exact reference are kept.', references: [] }
  const semanticRegions = new Set(catalog.regions.filter(region => canonicalAgentSessionId !== null && region.agentSessionId === canonicalAgentSessionId).map(region => region.regionId))
  const references = new Map<string, WorkbenchProjectionSelection>()
  for (const location of catalog.locations) {
    const surface = tabs[location.tabId]?.regions[location.regionId]
    if (!semanticRegions.has(location.regionId) || !surface || !isSessionSurface(surface) || surface.sessionId !== execution.sessionId) continue
    const reference = { displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId,
      tabId: location.tabId, regionId: location.regionId }
    references.set(JSON.stringify(reference), reference)
  }
  const choices = [...references.values()]
  const reference = execution.reference ?? (choices.length === 1 ? choices[0] : undefined)
  const confirmed = reference && choices.some(choice => sameWorkbenchProjectionSelection(choice, reference))
  if (!confirmed) return {
    references: choices,
    issue: execution.reference
      ? 'The selected Tab or Region occurrence is no longer confirmed. Its exact reference and Session are kept; choose an available location.'
      : choices.length > 1
        ? 'This Session has more than one work surface. Choose the exact location to open in Focus.'
        : 'No work surface occurrence is currently confirmed for this Session. Its identity is kept.'
  }
  return { reference, issue: null, references: choices }
}

export function executionFocusPresentation(
  execution: AgentFocusContext['execution'],
  tabs: WorkbenchNavigationTabs,
  catalog: AgentMuxSpaceCatalog | null,
  onSelect: WorkbenchProjection['onSelect'],
  level: 'tab' | 'region' = 'tab',
  canonicalAgentSessionId: string | null = execution.sessionId
): ExecutionFocusPresentation {
  const { reference, ...location } = executionFocusLocation(execution, tabs, catalog, canonicalAgentSessionId)
  if (!reference || !catalog) return { ...location, projection: null }
  return { projection: { entity: level === 'region' ? { kind: 'region', regionId: reference.regionId } : { kind: 'tab', tabId: reference.tabId }, presentationId: FOCUS_WORKBENCH_PRESENTATION_ID,
    displayWorkspaceId: reference.displayWorkspaceId,
    catalog: selectSpatialCatalog(catalog, { displayWorkspaceId: reference.displayWorkspaceId, groupId: reference.groupId, tabId: reference.tabId }),
    selection: [reference], onSelect },
    ...location }
}

/** Resolve the durable Tab that owns a focused execution session. */
export function tabForFocusedSession<T extends WorkbenchNavigationTab>(
  tabs: Readonly<Record<string, T>>,
  sessionId: string | null
): T | null {
  if (!sessionId) return null
  // isSessionSurface is the SSOT for "agent-or-terminal": routing through it means a sixth
  // session-bearing surface kind added to WorkbenchSurface would break this call site at compile
  // time (via the exhaustiveness backstop in workbench-surface-kinds.ts), not silently drop the
  // new kind from focus routing — the failure mode workbench-surface-kind-exhaustiveness.test.ts
  // is guarding against.
  return Object.values(tabs).find((tab) => workbenchSurfaces(tab).some((surface) => (
    isSessionSurface(surface) && surface.sessionId === sessionId
  ))) ?? null
}
