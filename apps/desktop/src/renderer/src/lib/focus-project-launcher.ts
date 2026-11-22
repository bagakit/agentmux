import { groupIds } from '@agentmux/layout'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { focusWorkspaceProject, type FocusProjectLane } from './focus-project-lanes'
import type { FocusScanLane } from './focus-collection-lanes'
import { originalTopicAddress } from '../../../shared/space-addresses'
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
  label: string
  placementLabel: string
  detail: string
}

export const focusLauncherId = ({ workspaceId, hostId, path, zoneId, displayWorkspaceId, groupId }: FocusLauncherTarget) =>
  `focus-project:${JSON.stringify([hostId, workspaceId, path, zoneId, displayWorkspaceId, groupId])}`

export type FocusLauncherProject = { key: string; name: string; collection?: FocusScanLane['collection'] }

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
  const placements = new Map<string, { workspaceId: string; groupId: string; index: number; tabs: readonly string[] }[]>()
  for (const [workspaceId, layout] of Object.entries(graph.layouts)) {
    for (const [index, groupId] of groupIds(layout.root).entries()) {
      const group = layout.groups.find(candidate => candidate.id === groupId)
      if (!group) continue
      const entries = placements.get(workspaceId) ?? []
      entries.push({ workspaceId, groupId, index, tabs: group.tabOrder })
      placements.set(workspaceId, entries)
    }
  }
  const tabs = new Map(graph.tabs.map(tab => [tab.tabId, tab]))
  const result: FocusLauncherTarget[] = []
  for (const zone of graph.zones) {
    const workspace = workspaces.get(zone.workspaceId)
    const topic = topics.get(zone.zoneId)
    if (!workspace || workspace.closeout || zone.hostId !== workspace.hostId || !zone.directoryPath || zone.kind === 'unknown' || zone.issue) continue
    if (project.collection ? !topic : zone.kind === 'home' || zone.directoryPath !== workspace.path ||
      workspaceProjectId(workspace) !== project.key && focusWorkspaceProject(workspace, state.config).id !== project.key) continue
    const host = state.config.hosts.find(candidate => candidate.id === zone.hostId)
    if (!host) continue
    for (const [displayWorkspaceId, groups] of placements) {
      const display = workspaces.get(displayWorkspaceId)
      if (!display || display.closeout) continue
      const localLayout = state.layouts[displayWorkspaceId]
      if (!localLayout) continue
      const localGroups = groupIds(localLayout.root)
      for (const group of groups) {
        if (!localGroups.includes(group.groupId)) continue
        if (workspace.id !== displayWorkspaceId && !group.tabs.some(id =>
          tabs.get(id)?.zoneId === zone.zoneId && !state.tabs[id]?.source)) continue
        result.push({ workspaceId: workspace.id, displayWorkspaceId, zoneId: zone.zoneId, groupId: group.groupId,
          hostId: host.id, path: zone.directoryPath,
          label: [topic?.name ?? workspace.name, zone.branch].filter(Boolean).join(' · '),
          placementLabel: `Group ${group.index + 1} · ${display.name}`,
          detail: `${host.label} · ${zone.directoryPath}` })
      }
    }
  }
  return result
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
