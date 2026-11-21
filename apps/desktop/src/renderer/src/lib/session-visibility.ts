import type { WorkbenchNavigationTabs } from './workbench-tabs'
import { workbenchSurfaces } from './workbench-tabs'
import { isSessionSurface } from './workbench-surface-kinds'
import type { WorkspaceLayout } from '@agentmux/layout'
import { surfaceNavigationVisibility } from './surface-navigation-visibility'
import type { AttentionVisibility } from './attention-event'
import { workbenchNavigationTabs } from './workbench-navigation-catalog'

/** Read the original Session Regions in each visible workbench split for OS notifications. */
export function visibleSessionIds(input: {
  tabs: WorkbenchNavigationTabs | undefined
  layouts: Readonly<Record<string, WorkspaceLayout>> | undefined
  activeWorkspaceId: string | null
  workbenchVisible: boolean
}): Set<string> {
  const visible = new Set<string>()
  const tabs = input.tabs
  if (!tabs) return visible
  const { workbenchTabIds } = surfaceNavigationVisibility({ ...input, tabs })
  for (const tabId of workbenchTabIds) {
    const tab = tabs[tabId]!
    for (const surface of workbenchSurfaces(tab)) {
      if (isSessionSurface(surface)) visible.add(surface.sessionId)
    }
  }
  return visible
}

/**
 * The on-screen Session ids for the whole window, read straight from the Store projection.
 *
 * The attention hook cannot see App-local route state, so "is the workbench showing" is derived from
 * `mainSurface` alone: on the Board (`mainSurface !== 'workbench'`) the workbench is replaced entirely
 * and no Session Region is mounted, so nothing is visible. Keeping this extraction here — rather than
 * inlined at the hook — is what lets the same "state in, on-screen answer out" step be tested without a
 * window, exactly as the recyclers' `collect…Candidates` functions are.
 */
export function visibleSessionIdsForState(state: {
  mainSurface: string
  activeWorkspaceId?: string | null
  tabs?: WorkbenchNavigationTabs | undefined
  layouts?: Readonly<Record<string, WorkspaceLayout>>
}): Set<string> {
  return visibleSessionIds({
    tabs: state.tabs,
    layouts: state.layouts,
    activeWorkspaceId: state.activeWorkspaceId ?? null,
    // The Board replaces the workbench, so no Region is on screen there.
    workbenchVisible: state.mainSurface === 'workbench'
  })
}

/** Status observations reuse only the structural answer; notification facts stay current. */
export function createVisibleSessionIdsSelector() {
  let previous: readonly unknown[] | undefined
  let visible = new Set<string>()
  return (state: Parameters<typeof visibleSessionIdsForState>[0]): ReadonlySet<string> => {
    const tabs = state.tabs ? workbenchNavigationTabs(state.tabs) : undefined
    const facts = [tabs, state.layouts, state.activeWorkspaceId ?? null, state.mainSurface]
    if (!previous || facts.some((fact, index) => fact !== previous![index])) {
      visible = visibleSessionIdsForState({ ...state, tabs })
      previous = facts
    }
    return visible
  }
}

/**
 * Build the visibility answer the attention decision needs.
 *
 * Window focus is an OS fact the caller supplies; on-screen-ness is derived here. Keeping them separate
 * is what lets a focused window still notify about a Session sitting in a background tab.
 */
export function sessionVisibility(input: {
  windowFocused: boolean
  visibleSessionIds: ReadonlySet<string>
}): (sessionId: string) => AttentionVisibility {
  return (sessionId) => ({
    windowFocused: input.windowFocused,
    sessionVisible: input.visibleSessionIds.has(sessionId)
  })
}
