import { clampStep } from '@agentmux/client-ui/activity-step-summary'
import { groupIds, type WorkspaceLayout } from '@agentmux/layout'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { focusLauncherId, earlierTopicInputId } from './focus-launch-input'
import { focusLaunchGraph, focusLaunchResources, type FocusLaunchLocation } from './focus-launch-origin'
import { hasProjectDraft, useLauncherState } from './launcher-state'
import type { WorkbenchProjectionSelection } from './workbench-projection'
import { sessionPresentationById } from './session-presentation'
import { nameMetadataForTab } from './workbench-session-subscriptions'
import { workbenchTabDisplayName } from './workbench-tab-presentation'
import { isSessionSurface } from './workbench-surface-kinds'
import { workspaceProjectId } from './workspace-projects'
import { workspaceZoneId } from '../../../shared/space-addresses'
import { workbenchObjectLayout } from './desktop-focus-navigation'

export { focusLauncherId, earlierTopicInputId }

export type FocusLauncherTarget = FocusLaunchLocation & {
  context: { id: string; label: string; host: string; path: string; summary?: string; iconKey?: string }
  displayLabel?: string
  displayTabs?: readonly string[]
  layout: WorkspaceLayout['root']
  paneLabel: string
  activeTab?: string
  saved?: { head: string; tail: string }
}

// Project Space IDs carry the Host. A shared heading requires every member,
// while an unconfirmed heading never qualifies a fallback workspace.
export type FocusLauncherProject = { name: string; spaceIds: readonly string[] }

export function focusProjectHost(project: FocusLauncherProject, targets: readonly FocusLauncherTarget[]) {
  const first = targets[0]
  if (first) return targets.every(item => item.hostId === first.hostId) ? first.hostId : undefined
  // An empty project still has an owner. Never substitute the active device.
  const graph = currentCoreSpatialGraph()
  if (!graph) return
  const { projects } = focusLaunchGraph(graph)
  const host = projects.get(project.spaceIds[0]!)?.hostId
  return project.spaceIds.every(id => projects.get(id)?.hostId === host) ? host : undefined
}

/** Original Core topology supplies the candidates. Config only qualifies their exact resource. */
export function focusLauncherTargets(project: FocusLauncherProject): FocusLauncherTarget[] {
  const state = useAppStore.getState(), graph = currentCoreSpatialGraph()
  if (!state.config || !graph || !project.spaceIds.length) return []
  const { resource, workspaces, tabs, linkedZones } = focusLaunchResources(state, graph, project.spaceIds)
  const drafts = useLauncherState.getState().drafts
  const result = new Map<string, FocusLauncherTarget>()
  const sessionById = sessionPresentationById(state.sessions)
  const tabNames = new Map<string, string>()
  // An additional Topic in one Workspace must not rescan every other layout and Tab.
  type Display = {
    displayWorkspaceId: string; displayName: string; root: WorkspaceLayout['root']; id: string; paneLabel: string; tabId: string | null
    displayTabs?: readonly string[]
  }
  const byWorkspace = new Map<string, Display[]>(), byZone = new Map<string, Display[]>()
  for (const [displayWorkspaceId, layout] of Object.entries(graph.layouts)) {
    const display = workspaces.get(displayWorkspaceId), local = state.layouts[displayWorkspaceId]
    if (!display || display.closeout || !local) continue
    const panes = groupIds(layout.root), localPanes = new Set(groupIds(local.root))
    const localGroups = new Map(local.groups.map(group => [group.id, group]))
    const groups = new Map(layout.groups.map(group => [group.id, group]))
    const entries: Display[] = []
    byWorkspace.set(displayWorkspaceId, entries)
    for (const [index, id] of panes.entries()) {
      const group = groups.get(id), pane = localGroups.get(id)
      if (!group || !pane || !localPanes.has(id)) continue
      const item = { displayWorkspaceId, displayName: display.name, root: layout.root, id, tabId: group.activeTabId,
        paneLabel: panes.length === 1 ? 'Main pane' : `Pane ${index + 1} of ${panes.length}` }
      entries.push(item)
      for (const [zoneId, anchors] of linkedZones(displayWorkspaceId, group.tabOrder, pane.tabOrder)) {
        const choice = state.workbenchSpaceSelection
        const selected = choice?.zoneId === zoneId && choice.workspaceId === displayWorkspaceId && choice.groupId === id && choice.tabId
        const linked = { ...item, displayTabs: selected && anchors.has(selected) ? [selected] : [...anchors] }
        const members = byZone.get(zoneId)
        if (members) members.push(linked)
        else byZone.set(zoneId, [linked])
      }
    }
  }
  for (const zone of graph.zones) {
    const candidate = resource(zone.zoneId)
    if (!candidate) continue
    const { workspace, topic, directoryTopic, ordinary, host, path } = candidate
    const context = { id: topic || directoryTopic ? zone.zoneId : workspace.id,
      label: topic ? topic.title || topic.id : zone.projectTopic?.title ?? workspace.branch ?? workspace.name,
      ...(topic ? { summary: topic.summary, iconKey: state.spaceZoneBindings[zone.zoneId]!.spaceId } : {}),
      host: host.label, path }
    const locations = [...byWorkspace.get(workspace.id) ?? [], ...byZone.get(zone.zoneId) ?? []]
    for (const { displayWorkspaceId, displayName, root, id, paneLabel, tabId, displayTabs } of locations) {
      const tab = tabId ? state.tabs[tabId] : undefined
      if (tab && !tabNames.has(tab.id)) {
        const sessions = Object.values(tab.regions).flatMap(surface => {
          const session = isSessionSurface(surface) ? sessionById.get(surface.sessionId) : undefined
          return session ? [session] : []
        })
        tabNames.set(tab.id, workbenchTabDisplayName(tab, sessions, state.agentNames, state.timelines, nameMetadataForTab(state, tab)))
      }
      const activeTab = tabId ? tabNames.get(tabId) ?? tabs.get(tabId)?.name : undefined
      const target = { workspaceId: workspace.id, displayWorkspaceId, zoneId: zone.zoneId, groupId: id,
        ...(topic ? { topicId: topic.id } : {}), ...(directoryTopic ? { directoryTopic } : {}),
        hostId: host.id, path, context, layout: root, paneLabel, ...(displayTabs ? { displayTabs } : {}),
        ...(activeTab ? { activeTab } : {}), ...(displayWorkspaceId !== workspace.id ? { displayLabel: displayName } : {}) }
      const key = focusLauncherId(target), draft = drafts[key]
      if (ordinary || topic || directoryTopic && !zone.projectTopic?.archived) result.set(key, target)
      else if (!directoryTopic && isSelectedLocation(target, state)) {
        result.set(key, { ...target, displayLabel: ['Current Zone', target.displayLabel].filter(Boolean).join(' · ') })
      } else {
        const earlier = directoryTopic && drafts[earlierTopicInputId(target)!]
        if (![draft, earlier].some(item => hasProjectDraft(item) || item?.sourceExecution || item?.focusProject || item?.browser || item?.note)) continue
        // Never expose an unverified legacy prompt as the current Topic preview.
        const preview = draft?.names?.tabName?.trim() || draft?.names?.agentName?.trim() ||
          draft?.prompt?.trim().split(/\r?\n/u, 1)[0] || (earlier ? 'Earlier input' : '')
        result.set(key, { ...target, saved: { head: clampStep(preview, 'head', 24), tail: clampStep(preview, 'tail', 24) } })
      }
    }
  }
  return [...result.values()]
}

function isSelectedLocation(target: FocusLauncherTarget, { layouts, workbenchSpaceSelection: selection }: Pick<ReturnType<typeof useAppStore.getState>, 'layouts' | 'workbenchSpaceSelection'>) {
  return selection?.zoneId === target.zoneId && selection.workspaceId === target.displayWorkspaceId &&
    (selection.groupId ?? layouts[selection.workspaceId]?.activeGroupId) === target.groupId &&
    (!selection.tabId || !target.displayTabs || target.displayTabs.includes(selection.tabId)) &&
    (!selection.topicId || (target.topicId ?? target.directoryTopic?.topicId) === selection.topicId)
}

// A Zone without a Tab is still an explicit choice. Its original display
// can supply the active pane, but another Workspace cannot stand in for it.
function selectedFocusLocation(project: FocusLauncherProject, targets: readonly FocusLauncherTarget[]) {
  const state = useAppStore.getState()
  const { config, spaceZoneBindings } = state
  let selection = state.workbenchSpaceSelection
  const checkout = !selection && config?.workspaces.find(item => item.id === state.activeWorkspaceId && item.kind === 'worktree' && !item.closeout)
  const spaceId = checkout && workspaceProjectId(checkout)
  if (checkout && spaceId && project.spaceIds.length === 1 && spaceId === project.spaceIds[0]) {
    const original = workbenchObjectLayout(state, checkout.id)
    if (!original.confirmed) return { issue: 'The selected worktree location is unconfirmed. Check it again or choose another location. Your draft is kept.' }
    selection = original.choice ?? { spaceId, zoneId: workspaceZoneId(spaceId, checkout.id), workspaceId: checkout.id,
      topicId: null, tabId: null, groupId: null, regionId: null }
  }
  if (!selection?.zoneId) return
  const selected = targets.filter(target => target.zoneId === selection.zoneId)
  const exact = selected.filter(target => isSelectedLocation(target, { layouts: state.layouts, workbenchSpaceSelection: selection }))
  if (exact.length === 1) return { target: exact[0]! }

  const graph = currentCoreSpatialGraph(), binding = spaceZoneBindings[selection.zoneId]
  const zone = graph && focusLaunchGraph(graph).zones.get(selection.zoneId)
  const workspaceId = zone?.workspaceId ?? binding?.workspaceId ?? selection.workspaceId
  const workspace = config?.workspaces.find(item => item.id === workspaceId)
  const resourceProject = workspace && workspaceProjectId(workspace)
  // An unrelated current selection does not block the requested project.
  // A shared Home can still belong here even if its local binding is unavailable.
  const relevant = selected.length > 0 || project.spaceIds.some(id =>
    selection.spaceId === id || binding?.spaceId === id || binding?.relations?.[id] === true || resourceProject === id) ||
    graph?.bindings.some(item => item.zoneId === selection.zoneId && project.spaceIds.includes(item.spaceId))
  if (!relevant) return
  if (binding?.resource?.projectTopic && binding.resource.directoryPath && workspace && binding.resource.directoryPath !== workspace.path) {
    return { issue: 'This Topic uses a different directory from its registered Workspace. Open the exact directory as a project or choose another location. Your draft is kept.' }
  }
  const topic = selection.topicId || binding?.resource?.projectTopic || binding?.contentKind === 'topic' || zone?.projectTopic
  return { issue: `The selected ${topic ? 'Topic' : 'project'} location is unconfirmed. Check it again or choose another location. Your draft is kept.` }
}

export function unavailableFocusLocation(project: FocusLauncherProject, targets: readonly FocusLauncherTarget[]) {
  return selectedFocusLocation(project, targets)?.issue
}

export function defaultFocusLauncherTarget(project: FocusLauncherProject, targets: readonly FocusLauncherTarget[]) {
  const { config, layouts, tabs, workbenchSpaceSelection: selection } = useAppStore.getState()
  const selected = selectedFocusLocation(project, targets)
  if (selected) return selected.target
  if (targets.length === 1) return targets[0]
  if (selection?.groupId) {
    const displayed = targets.filter(target => target.displayWorkspaceId === selection.workspaceId && target.groupId === selection.groupId)
    const resource = selection.tabId ? tabs[selection.tabId]?.workspaceId : selection.workspaceId
    const ordinary = displayed.filter(target => target.workspaceId === resource && !target.topicId && !target.directoryTopic && !target.saved)
    if (ordinary.length === 1) return ordinary[0]
  }
  const roots = targets.filter(target => {
    if (target.saved || target.topicId || target.directoryTopic || target.workspaceId !== target.displayWorkspaceId || layouts[target.displayWorkspaceId]?.activeGroupId !== target.groupId) return false
    const workspace = config?.workspaces.find(item => item.id === target.workspaceId)
    return workspace && workspace.kind !== 'worktree' && workspace.path === (workspace.repoPath ?? workspace.path)
  })
  return roots.length === 1 ? roots[0] : undefined
}

/** A virtual Launcher can point back to its original materialization after navigation or restart. */
export function focusLauncherPlacement(target: FocusLauncherTarget, reference: WorkbenchProjectionSelection) {
  const state = useAppStore.getState()
  const tab = state.tabs[reference.tabId]
  const layout = state.layouts[reference.displayWorkspaceId]
  if (reference.displayWorkspaceId !== target.displayWorkspaceId || reference.groupId !== target.groupId ||
      tab?.workspaceId !== target.workspaceId || tab.space?.zoneId !== target.zoneId ||
      (target.topicId !== undefined && tab.topicId !== target.topicId) ||
      (target.directoryTopic && tab.space.spaceId !== target.directoryTopic.spaceId) || !layout ||
      !groupIds(layout.root).includes(reference.groupId) ||
      !layout.groups.some(group => group.id === reference.groupId && group.tabOrder.includes(reference.tabId))) return
  return tab.regions[reference.regionId]
}
