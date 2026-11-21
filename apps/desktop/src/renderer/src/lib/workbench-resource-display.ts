import { groupIds, type TabGroupLayoutNode, type WorkspaceLayout } from '@agentmux/layout'
import { workbenchProjectionSlotId, type WorkbenchProjectionSelection } from './workbench-projection'
import type { WorkbenchViewTarget, WorkbenchViewTargets } from './workbench-presentation'
import type { WorkbenchNavigationTab, WorkbenchNavigationTabs } from './workbench-tabs'

const resources = new WeakMap<WorkbenchNavigationTabs, ReadonlyMap<string, Record<string, WorkbenchNavigationTab>>>()
const memberships = new WeakMap<WorkspaceLayout, WeakMap<WorkbenchNavigationTabs, ReadonlyMap<string, Record<string, WorkbenchNavigationTab>>>>()
const layoutMembers = new WeakMap<WorkspaceLayout, {
  visible: ReadonlySet<string>; groups: ReadonlyMap<string, ReadonlySet<string>>
  active: ReadonlyMap<string, string | null>; occurrences: ReadonlyMap<string, number>
}>()

function displayMembership(layout: WorkspaceLayout) {
  let index = layoutMembers.get(layout)
  if (!index) {
    const visible = new Set(groupIds(layout.root)), occurrences = new Map<string, number>()
    const groups = new Map(layout.groups.map(group => [group.id, new Set(group.tabOrder)]))
    for (const [groupId, ids] of groups) if (visible.has(groupId)) for (const id of ids) occurrences.set(id, (occurrences.get(id) ?? 0) + 1)
    index = { visible, groups, occurrences, active: new Map(layout.groups.map(group => [group.id, group.activeTabId])) }
    layoutMembers.set(layout, index)
  }
  return index
}

/** Confirmation is constant work after one pass over a changed display layout. */
export function workbenchDisplayGroupMatches(layout: WorkspaceLayout | undefined, groupId: string): boolean {
  if (!layout) return false
  const index = displayMembership(layout)
  return index.visible.has(groupId) && index.groups.has(groupId)
}

/** Confirmation is constant work after one pass over a changed display layout. */
export function workbenchDisplayReferenceMatches(layout: WorkspaceLayout | undefined, reference: Pick<WorkbenchProjectionSelection, 'groupId' | 'tabId'>): boolean {
  if (!layout) return false
  const index = displayMembership(layout)
  return index.visible.has(reference.groupId) && index.groups.get(reference.groupId)?.has(reference.tabId) === true
}

/** Resolve a projected divider by its original Group identities, never its presentation path. */
export function workbenchProjectionSplitPath(original: TabGroupLayoutNode,
  projected: Extract<TabGroupLayoutNode, { type: 'split' }>): string | null {
  const firstGroups = groupIds(projected.first), secondGroups = groupIds(projected.second)
  const firstIds = new Set(firstGroups), secondIds = new Set(secondGroups)
  if (firstIds.size !== firstGroups.length || secondIds.size !== secondGroups.length ||
    firstGroups.some(id => secondIds.has(id))) return null
  const matches: string[] = []
  const visit = (node: TabGroupLayoutNode, path: string): readonly [number, number] => {
    if (node.type === 'leaf') return [firstIds.has(node.groupId) ? 1 : 0, secondIds.has(node.groupId) ? 1 : 0]
    const first = visit(node.first, path ? `${path}.first` : 'first')
    const second = visit(node.second, path ? `${path}.second` : 'second')
    if (node.direction === projected.direction && first[0] === firstIds.size && first[1] === 0 &&
      second[0] === 0 && second[1] === secondIds.size) matches.push(path)
    return [first[0] + second[0], first[1] + second[1]]
  }
  const totals = visit(original, '')
  return totals[0] === firstIds.size && totals[1] === secondIds.size && matches.length === 1 ? matches[0]! : null
}

/** Resolve one exact physical occurrence; a resource Workspace never guesses display. */
export function workbenchTabDisplayWorkspaceId(layouts: Readonly<Record<string, WorkspaceLayout>>, tabId: string, groupId: string): string | null {
  const candidates = Object.entries(layouts).filter(([, layout]) => {
    const index = displayMembership(layout)
    return index.visible.has(groupId) && index.groups.get(groupId)?.has(tabId) === true
  })
  return candidates.length === 1 ? candidates[0]![0] : null
}

export function workbenchDisplayOccurrenceAmbiguous(layout: WorkspaceLayout, groupId: string, tabId: string): boolean {
  const index = displayMembership(layout)
  return (index.occurrences.get(tabId) ?? 0) > 1 && !(layout.activeGroupId === groupId && index.active.get(groupId) === tabId)
}

/** Immutable source indexes; no Session output or second placement owner. */
export function workbenchResourceTabs<Tab extends WorkbenchNavigationTab>(tabs: Readonly<Record<string, Tab>>): ReadonlyMap<string, Record<string, Tab>>
export function workbenchResourceTabs(tabs: WorkbenchNavigationTabs): ReadonlyMap<string, Record<string, WorkbenchNavigationTab>> {
  let index = resources.get(tabs)
  if (!index) {
    const next = new Map<string, Record<string, WorkbenchNavigationTab>>()
    for (const tab of Object.values(tabs)) {
      if (!next.has(tab.workspaceId)) next.set(tab.workspaceId, {})
      next.get(tab.workspaceId)![tab.id] = tab
    }
    resources.set(tabs, index = next)
  }
  return index
}

/** Keep parked resources, while display chrome reads its actual retained memberships. */
export function workbenchDisplayTabs<Tab extends WorkbenchNavigationTab>(tabs: Readonly<Record<string, Tab>>, workspaceId: string, layout?: WorkspaceLayout): Record<string, Tab>
export function workbenchDisplayTabs(tabs: WorkbenchNavigationTabs, workspaceId: string, layout?: WorkspaceLayout): Record<string, WorkbenchNavigationTab> {
  const owned = workbenchResourceTabs(tabs).get(workspaceId) ?? {}
  if (!layout) return owned
  let byTabs = memberships.get(layout)
  if (!byTabs) memberships.set(layout, byTabs = new WeakMap())
  let byWorkspace = byTabs.get(tabs)
  if (!byWorkspace) {
    const members = Object.fromEntries(layout.groups.flatMap(group => group.tabOrder.flatMap(id => tabs[id] ? [[id, tabs[id]!]] : [])))
    byTabs.set(tabs, byWorkspace = new Map([[workspaceId, { ...owned, ...members }]]))
  } else if (!byWorkspace.has(workspaceId)) {
    const members = Object.fromEntries(layout.groups.flatMap(group => group.tabOrder.flatMap(id => tabs[id] ? [[id, tabs[id]!]] : [])))
    const next = new Map(byWorkspace); next.set(workspaceId, { ...owned, ...members }); byTabs.set(tabs, byWorkspace = next)
  }
  return byWorkspace.get(workspaceId)!
}

/** All ordinary occurrences; only a confirmed Browser can actually mirror its content. */
export function ordinaryWorkbenchViewTargets(layout: WorkspaceLayout | undefined, tabs: WorkbenchNavigationTabs, displayWorkspaceId: string, prefix = 'workbench-tab-slot', selected?: WorkbenchProjectionSelection | null): WorkbenchViewTargets {
  const targets: Record<string, WorkbenchViewTarget[]> = {}
  if (!layout) return targets
  const visibleGroups = displayMembership(layout).visible
  for (const group of layout.groups) if (visibleGroups.has(group.id)) for (const tabId of new Set(group.tabOrder)) {
    const tab = tabs[tabId], held = selected?.displayWorkspaceId === displayWorkspaceId && selected.groupId === group.id && selected.tabId === tabId ? selected : null
    const regionId = held?.regionId ?? tab?.layout.activeRegionId
    if (!tab || !regionId || !tab.regions[regionId]) continue
    const reference = { displayWorkspaceId, groupId: group.id, tabId, regionId }
    const target: WorkbenchViewTarget = { hostId: workbenchProjectionSlotId(prefix, reference), active: true,
      visible: group.activeTabId === tabId, surface: 'space', reference, ...(held ? { retainedRegionId: held.regionId } : {}) }
    ;(targets[tabId] ??= []).push(target)
  }
  return targets
}
