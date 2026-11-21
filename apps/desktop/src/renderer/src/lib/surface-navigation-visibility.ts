import { isScratchWorkspaceId } from '../../../shared/contracts'
import { activeTopicIdFromLayout, layoutForActiveTopic } from './scratch-topic-layout'
import type { WorkspaceLayout } from '@agentmux/layout'
import type { WorkbenchNavigationTab, WorkbenchNavigationTabs } from './workbench-tabs'

export type SurfaceNavigationInput = {
  tabs: WorkbenchNavigationTabs
  layouts: Readonly<Record<string, WorkspaceLayout>> | undefined
  activeWorkspaceId: string | null
  workbenchVisible: boolean
  projectedVisibleTabIds?: ReadonlySet<string> | undefined
  projectedVisibleRegionIds?: ReadonlySet<string> | undefined
}

/** Derive visibility once for the current navigation facts. */
export function surfaceNavigationVisibility(input: SurfaceNavigationInput) {
  const { tabs, activeWorkspaceId } = input
  const layout = input.workbenchVisible && activeWorkspaceId !== null
    ? input.layouts?.[activeWorkspaceId]
    : undefined
  const activeTopicId = layout && isScratchWorkspaceId(activeWorkspaceId)
    ? activeTopicIdFromLayout(layout, tabs)
    : null
  const projected = layout && activeTopicId
    ? layoutForActiveTopic(layout, tabs, activeTopicId)
    : layout
  const workbenchTabIds = new Set<string>()
  for (const { activeTabId, tabOrder } of projected?.groups ?? []) {
    if (activeTabId !== null && tabs[activeTabId]?.workspaceId === activeWorkspaceId && tabOrder.includes(activeTabId)) {
      workbenchTabIds.add(activeTabId)
    }
  }

  function forSurface(tab: WorkbenchNavigationTab, regionId?: string) {
    // Focus and floating presentations can display the original Tab or Region outside the workbench.
    if (input.projectedVisibleTabIds?.has(tab.id) || (regionId && input.projectedVisibleRegionIds?.has(regionId))) {
      return { navigationContextActive: true, tabVisible: true }
    }
    if (!layout || activeWorkspaceId !== tab.workspaceId) {
      return { navigationContextActive: false, tabVisible: false }
    }
    return {
      // Unbound Tabs stay in the current Scratch context, even when covered by another Tab.
      navigationContextActive: activeTopicId === null || tab.topicId === undefined || tab.topicId === activeTopicId,
      tabVisible: workbenchTabIds.has(tab.id)
    }
  }
  return { workbenchTabIds: workbenchTabIds as ReadonlySet<string>, forSurface }
}
