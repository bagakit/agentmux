import { clampStep } from '@agentmux/client-ui/activity-step-summary'
import { folderSpaceFacts } from '@agentmux/core/space-folder'
import type { ScratchTopicSnapshot } from '@agentmux/host/mote-model'
import { groupIds, type WorkspaceLayout } from '@agentmux/layout'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { focusWorkspaceProject } from './focus-project-lanes'
import type { FocusScanLane } from './focus-collection-lanes'
import { boundTopicZone, workspaceZoneId } from '../../../shared/space-addresses'
import { useLauncherState } from './launcher-state'
import type { WorkbenchProjectionSelection } from './workbench-projection'
import { confirmedScratchTopicPhysicalPath, scratchTopicsForWorkspace } from './scratch-topic-snapshots'
import { sessionPresentationById } from './session-presentation'
import { nameMetadataForTab } from './workbench-session-subscriptions'
import { workbenchTabDisplayName } from './workbench-tab-presentation'
import { isSessionSurface } from './workbench-surface-kinds'
import { workspaceProjectId } from './workspace-projects'

export type FocusLauncherTarget = {
  workspaceId: string
  displayWorkspaceId: string
  zoneId: string
  topicId?: string
  groupId: string
  hostId: string
  path: string
  context: { id: string; label: string; host: string; path: string }
  displayLabel?: string
  layout: WorkspaceLayout['root']
  paneLabel: string
  activeTab?: string
  saved?: { head: string; tail: string }
}

export const focusLauncherId = ({ workspaceId, hostId, path, zoneId, displayWorkspaceId, groupId }: FocusLauncherTarget) =>
  `focus-project:${JSON.stringify([hostId, workspaceId, path, zoneId, displayWorkspaceId, groupId])}`

export type FocusLauncherProject = { key: string; name: string; collection?: FocusScanLane['collection'] }

/** Original Core topology supplies the candidates. Config only qualifies their exact resource. */
export function focusLauncherTargets(project: FocusLauncherProject): FocusLauncherTarget[] {
  const state = useAppStore.getState(), graph = currentCoreSpatialGraph()
  if (!state.config || !graph) return []
  const workspaces = new Map(state.config.workspaces.map(workspace => [workspace.id, workspace]))
  const topics = new Map<string, ScratchTopicSnapshot>()
  if (project.collection?.confirmed) {
    const byWorkspace = new Map<string, Map<string, ScratchTopicSnapshot>>()
    for (const topic of project.collection.topics) {
      const workspace = workspaces.get(topic.workspaceId)
      if (topic.objectKind !== 'topic' || !topic.topicId || workspace?.hostId !== topic.hostId) continue
      let snapshots = byWorkspace.get(workspace.id)
      if (!snapshots) {
        snapshots = new Map(scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace)?.map(item => [item.id, item]))
        byWorkspace.set(workspace.id, snapshots)
      }
      const original = snapshots.get(topic.topicId)
      if (!original) continue
      const bound = boundTopicZone(workspace, original, state.spaceZoneBindings)
      if (bound && confirmedScratchTopicPhysicalPath(workspace, original)) topics.set(bound.zoneId, original)
    }
  }
  if (project.collection && !project.collection.confirmed) return []
  const tabs = new Map(graph.tabs.map(tab => [tab.tabId, tab]))
  const drafts = useLauncherState.getState().drafts
  const result = new Map<string, FocusLauncherTarget>()
  const sessionById = sessionPresentationById(state.sessions)
  const tabNames = new Map<string, string>()
  const layouts = Object.entries(graph.layouts).map(([workspaceId, layout]) => ({
    workspaceId, layout, panes: groupIds(layout.root),
    localPanes: new Set(state.layouts[workspaceId] ? groupIds(state.layouts[workspaceId].root) : [])
  }))
  for (const zone of graph.zones) {
    const workspace = workspaces.get(zone.workspaceId)
    const topic = topics.get(zone.zoneId)
    if (!workspace || workspace.closeout || zone.hostId !== workspace.hostId || !zone.directoryPath || zone.kind === 'unknown' || zone.issue) continue
    if (topic && (zone.kind !== 'home' || confirmedScratchTopicPhysicalPath(workspace, topic) !== zone.directoryPath)) continue
    if (project.collection ? !topic : zone.kind === 'home' || zone.directoryPath !== workspace.path ||
      workspaceProjectId(workspace) !== project.key && focusWorkspaceProject(workspace, state.config).id !== project.key) continue
    const host = state.config.hosts.find(candidate => candidate.id === zone.hostId)
    if (!host) continue
    const ordinary = !project.collection && zone.zoneId === workspaceZoneId(folderSpaceFacts(workspace).space.spaceId, workspace.id)
    if (!project.collection && state.spaceZoneBindings[zone.zoneId]?.contentKind) continue
    const context = { id: topic ? zone.zoneId : workspace.id, label: topic ? topic.title || topic.id : workspace.branch ?? workspace.name,
      host: host.label, path: zone.directoryPath }
    for (const { workspaceId: displayWorkspaceId, layout, panes, localPanes } of layouts) {
      const display = workspaces.get(displayWorkspaceId)
      if (!display || display.closeout) continue
      for (const [index, id] of panes.entries()) {
        const group = layout.groups.find(candidate => candidate.id === id)
        if (!group || !localPanes.has(id)) continue
        if (workspace.id !== displayWorkspaceId && !group.tabOrder.some(tabId =>
          tabs.get(tabId)?.zoneId === zone.zoneId && !state.tabs[tabId]?.source)) continue
        const tabId = group.activeTabId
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
          ...(topic ? { topicId: topic.id } : {}),
          hostId: host.id, path: zone.directoryPath, context, layout: layout.root,
          paneLabel: panes.length === 1 ? 'Main pane' : `Pane ${index + 1} of ${panes.length}`,
          ...(activeTab ? { activeTab } : {}), ...(displayWorkspaceId !== workspace.id ? { displayLabel: display.name } : {}) }
        const key = focusLauncherId(target), draft = drafts[key]
        if (ordinary || topic) result.set(key, target)
        else if (draft && (draft.prompt || draft.names || draft.optionsByProvider || draft.sourceExecution || draft.focusProject || draft.browser || draft.note)) {
          const preview = draft.names?.tabName?.trim() || draft.names?.agentName?.trim() ||
            draft.prompt?.trim().split(/\r?\n/u, 1)[0] || ''
          result.set(key, { ...target, saved: { head: clampStep(preview, 'head', 24), tail: clampStep(preview, 'tail', 24) } })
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
      tab?.workspaceId !== target.workspaceId || tab.space?.zoneId !== target.zoneId ||
      (target.topicId !== undefined && tab.topicId !== target.topicId) || !layout ||
      !groupIds(layout.root).includes(reference.groupId) ||
      !layout.groups.some(group => group.id === reference.groupId && group.tabOrder.includes(reference.tabId))) return
  return tab.regions[reference.regionId]
}
