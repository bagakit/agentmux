import { folderSpaceFacts } from '@agentmux/core/space-folder'
import { groupIds, groupLeafId, type WorkspaceLayout } from '@agentmux/layout'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { focusWorkspaceProject, type FocusProjectLane } from './focus-project-lanes'
import type { FocusScanLane } from './focus-collection-lanes'
import { originalTopicAddress, workspaceZoneId } from '../../../shared/space-addresses'
import { useLauncherState } from './launcher-state'
import type { WorkbenchProjectionSelection } from './workbench-projection'
import { scratchTopicsForWorkspace } from './scratch-topic-snapshots'
import { workspaceProjectId } from './workspace-projects'

export type FocusLauncherTarget = {
  workspaceId: string
  displayWorkspaceId: string
  zoneId: string
  groupId: string
  hostId: string
  path: string
  placementLabel: string
  detail: string
  activeTab?: string
  saved?: boolean
}

export const focusLauncherId = ({ workspaceId, hostId, path, zoneId, displayWorkspaceId, groupId }: FocusLauncherTarget) =>
  `focus-project:${JSON.stringify([hostId, workspaceId, path, zoneId, displayWorkspaceId, groupId])}`

export type FocusLauncherProject = { key: string; name: string; collection?: FocusScanLane['collection'] }

function groupPositions(node: WorkspaceLayout['root'], position: string[] = []): { id: string; label: string }[] {
  if (node.type === 'leaf') return [{ id: groupLeafId(node), label: position.join(' · ') || 'Main pane' }]
  const [first, second] = node.direction === 'horizontal' ? ['Left', 'Right'] : ['Top', 'Bottom']
  return [...groupPositions(node.first, [...position, first]), ...groupPositions(node.second, [...position, second])]
}

/** Original Core topology supplies the candidates. Config only qualifies their exact resource. */
export function focusLauncherTargets(project: FocusLauncherProject): FocusLauncherTarget[] {
  const state = useAppStore.getState(), graph = currentCoreSpatialGraph()
  if (!state.config || !graph) return []
  const workspaces = new Map(state.config.workspaces.map(workspace => [workspace.id, workspace]))
  const topics = new Map<string, FocusProjectLane>()
  if (project.collection?.confirmed) {
    for (const topic of project.collection.topics) {
      const workspace = workspaces.get(topic.workspaceId)
      if (topic.objectKind !== 'topic' || !topic.topicId || workspace?.hostId !== topic.hostId) continue
      const original = scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace)?.find(candidate => candidate.id === topic.topicId)
      const address = original && originalTopicAddress(workspace, original, state.spaceZoneBindings)
      if (address) topics.set(address.zoneId, topic)
    }
  }
  if (project.collection && !project.collection.confirmed) return []
  const tabs = new Map(graph.tabs.map(tab => [tab.tabId, tab]))
  const drafts = useLauncherState.getState().drafts
  const result = new Map<string, FocusLauncherTarget>()
  for (const zone of graph.zones) {
    const workspace = workspaces.get(zone.workspaceId)
    const topic = topics.get(zone.zoneId)
    if (!workspace || workspace.closeout || zone.hostId !== workspace.hostId || !zone.directoryPath || zone.kind === 'unknown' || zone.issue) continue
    if (project.collection ? !topic : zone.kind === 'home' || zone.directoryPath !== workspace.path ||
      workspaceProjectId(workspace) !== project.key && focusWorkspaceProject(workspace, state.config).id !== project.key) continue
    const host = state.config.hosts.find(candidate => candidate.id === zone.hostId)
    if (!host) continue
    const ordinary = !project.collection && zone.zoneId === workspaceZoneId(folderSpaceFacts(workspace).space.spaceId, workspace.id)
    if (!project.collection && state.spaceZoneBindings[zone.zoneId]?.contentKind) continue
    for (const [displayWorkspaceId, layout] of Object.entries(graph.layouts)) {
      const display = workspaces.get(displayWorkspaceId)
      if (!display || display.closeout) continue
      const localLayout = state.layouts[displayWorkspaceId]
      if (!localLayout) continue
      const localGroups = groupIds(localLayout.root)
      for (const { id, label: position } of groupPositions(layout.root)) {
        const group = layout.groups.find(candidate => candidate.id === id)
        if (!group || !localGroups.includes(id)) continue
        if (workspace.id !== displayWorkspaceId && !group.tabOrder.some(tabId =>
          tabs.get(tabId)?.zoneId === zone.zoneId && !state.tabs[tabId]?.source)) continue
        const label = topic?.name ?? workspace.branch ?? workspace.name
        const placementLabel = [label, displayWorkspaceId !== workspace.id ? display.name : null, position].filter(Boolean).join(' · ')
        const activeTab = group.activeTabId ? tabs.get(group.activeTabId)?.name : undefined
        const target = { workspaceId: workspace.id, displayWorkspaceId, zoneId: zone.zoneId, groupId: id,
          hostId: host.id, path: zone.directoryPath, placementLabel,
          detail: `${host.label} · ${zone.directoryPath}`, ...(activeTab ? { activeTab } : {}) }
        const key = focusLauncherId(target), draft = drafts[key]
        if (ordinary || topic) result.set(key, target)
        else if (draft && (draft.prompt || draft.names || draft.optionsByProvider || draft.sourceExecution || draft.focusProject || draft.browser || draft.note)) {
          result.set(key, { ...target, saved: true, placementLabel: `${placementLabel} · Saved setup`,
            detail: [draft.prompt?.split('\n', 1)[0]?.slice(0, 96), target.detail].filter(Boolean).join(' · ') })
        }
      }
    }
  }
  return [...result.values()]
}

export function defaultFocusLauncherTarget(project: FocusLauncherProject, targets: readonly FocusLauncherTarget[]) {
  if (targets.length === 1) return targets[0]
  const { config, layouts, tabs, workbenchSpaceSelection: selection } = useAppStore.getState()
  if (selection?.groupId) {
    const displayed = targets.filter(target => target.displayWorkspaceId === selection.workspaceId && target.groupId === selection.groupId)
    const exact = displayed.find(target => target.zoneId === selection.zoneId)
    if (exact) return exact
    const resource = selection.tabId ? tabs[selection.tabId]?.workspaceId : selection.workspaceId
    const ordinary = displayed.filter(target => target.workspaceId === resource && !target.saved)
    if (!project.collection && ordinary.length === 1) return ordinary[0]
  }
  if (project.collection) return
  const roots = targets.filter(target => {
    if (target.saved || target.workspaceId !== target.displayWorkspaceId || layouts[target.displayWorkspaceId]?.activeGroupId !== target.groupId) return false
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
      tab?.workspaceId !== target.workspaceId || tab.space?.zoneId !== target.zoneId || !layout ||
      !groupIds(layout.root).includes(reference.groupId) ||
      !layout.groups.some(group => group.id === reference.groupId && group.tabOrder.includes(reference.tabId))) return
  return tab.regions[reference.regionId]
}
