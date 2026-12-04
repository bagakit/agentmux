import { matchesFocusRegion, type FocusRegionExecution } from './focus-context-identity'
import { isSessionSurface } from './workbench-surface-kinds'
import type { FocusContext } from './focus-context'
import { workbenchSelectionCatalog, type NavigationState } from './desktop-focus-navigation'
import type { WorkbenchProjectionSelection } from './workbench-projection'

/** A display occurrence must retain the original semantic execution owner. SID alone cannot select a Host. */
export function collaborationWorkfaces(state: NavigationState, context: FocusContext,
  executionFor: FocusRegionExecution): WorkbenchProjectionSelection[] {
  if (!context.control) return []
  const originals = new Map<string, WorkbenchProjectionSelection>()
  for (const location of workbenchSelectionCatalog(state).locations) {
    const surface = state.tabs[location.tabId]?.regions[location.regionId]
    if (!surface || !isSessionSurface(surface) || surface.sessionId !== context.id) continue
    if (!matchesFocusRegion(context, location, executionFor)) continue
    const reference = { displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId, tabId: location.tabId, regionId: location.regionId }
    originals.set(JSON.stringify(reference), reference)
  }
  return [...originals.values()]
}
