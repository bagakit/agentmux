import { clampStep } from '@agentmux/client-ui/activity-step-summary'
import { projectCatalog } from '@agentmux/core/spatial-graph'
import { folderSpaceFacts } from '@agentmux/core/space-folder'
import { isMoteDirectoryEntry, SCRATCH_WORKSPACE_ID, type ScratchTopicSnapshot } from '@agentmux/host/mote-model'
import { groupIds, type WorkspaceLayout } from '@agentmux/layout'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { confirmsDirectoryTopic } from './directory-topic-location'
import { focusWorkspaceProject } from './focus-project-lanes'
import type { FocusScanLane } from './focus-collection-lanes'
import type { AppConfig } from '../../../shared/contracts'
import { boundTopicZone, homeZoneId, workspaceZoneId } from '../../../shared/space-addresses'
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
  /** Only a managed home supplies a Scratch Topic ID to launchAgent. */
  topicId?: string
  directoryTopic?: { topicId: string; spaceId: string }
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

function projectScope(project: FocusLauncherProject, config: AppConfig | null) {
  if (project.collection) return new Set(project.collection.categories.map(category => category.spaceId))
  const scope = new Set<string>()
  for (const workspace of config?.workspaces ?? []) {
    if (workspace.closeout) continue
    const id = workspaceProjectId(workspace)
    if (id === project.key || focusWorkspaceProject(workspace, config).id === project.key) scope.add(id)
  }
  return scope
}

/** Original Core topology supplies the candidates. Config only qualifies their exact resource. */
export function focusLauncherTargets(project: FocusLauncherProject): FocusLauncherTarget[] {
  const state = useAppStore.getState(), graph = currentCoreSpatialGraph()
  if (!state.config || !graph || project.collection && !project.collection.confirmed) return []
  const scope = projectScope(project, state.config)
  if (!scope.size) return []
  const workspaces = new Map(state.config.workspaces.map(workspace => [workspace.id, workspace]))
  const topics = new Map<string, ScratchTopicSnapshot>()
  let snapshots: Map<string, ScratchTopicSnapshot> | undefined
  const directories = new Map<string, NonNullable<FocusLauncherTarget['directoryTopic']>>()
  // Search filters cards, not project membership. A Topic may have no Agent or Tab yet.
  const catalog = projectCatalog(graph)
  const hosts = new Map(catalog.projects.map(item => [item.spaceId, item.hostId]))
  for (const topic of catalog.topics) {
    const binding = state.spaceZoneBindings[topic.zoneId]
    const workspace = workspaces.get(topic.workspaceId)
    if (!binding || !workspace || workspace.hostId !== topic.hostId) continue
    const members = topic.spaceIds.filter(id => scope.has(id) && hosts.get(id) === topic.hostId && binding.relations?.[id] === true)
    if (members.length < (project.collection ? scope.size : 1)) continue
    if (topic.source === 'managed') {
      if (workspace.id !== SCRATCH_WORKSPACE_ID || binding.contentKind !== 'topic' ||
          binding.topicId !== topic.topicId || homeZoneId(binding.spaceId) !== topic.zoneId) continue
      snapshots ??= new Map(scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace)?.map(item => [item.id, item]))
      const original = snapshots.get(topic.topicId)
      if (!original || isMoteDirectoryEntry(original) || !confirmedScratchTopicPhysicalPath(workspace, original)) continue
      if (boundTopicZone(workspace, original, state.spaceZoneBindings)?.zoneId === topic.zoneId) topics.set(topic.zoneId, original)
      continue
    }
    // A transfer can change the owner while retaining the original files.
    if (!topic.ownerSpaceId || !scope.has(topic.ownerSpaceId) || binding.spaceId !== topic.ownerSpaceId ||
        binding.relations?.[topic.ownerSpaceId] !== true || !confirmsDirectoryTopic(binding, workspace, topic.topicId)) continue
    directories.set(topic.zoneId, { topicId: topic.topicId, spaceId: topic.ownerSpaceId })
  }
  const tabs = new Map(graph.tabs.map(tab => [tab.tabId, tab]))
  const drafts = useLauncherState.getState().drafts
  const result = new Map<string, FocusLauncherTarget>()
  const sessionById = sessionPresentationById(state.sessions)
  const tabNames = new Map<string, string>()
  // An additional Topic in one Workspace must not rescan every other layout and Tab.
  type Display = {
    displayWorkspaceId: string; displayName: string; root: WorkspaceLayout['root']; id: string; paneLabel: string; tabId: string | null
  }
  const byWorkspace = new Map<string, Display[]>(), byZone = new Map<string, Display[]>()
  for (const [displayWorkspaceId, layout] of Object.entries(graph.layouts)) {
    const display = workspaces.get(displayWorkspaceId), local = state.layouts[displayWorkspaceId]
    if (!display || display.closeout || !local) continue
    const panes = groupIds(layout.root), localPanes = new Set(groupIds(local.root))
    const groups = new Map(layout.groups.map(group => [group.id, group]))
    const entries: Display[] = []
    byWorkspace.set(displayWorkspaceId, entries)
    for (const [index, id] of panes.entries()) {
      const group = groups.get(id)
      if (!group || !localPanes.has(id)) continue
      const item = { displayWorkspaceId, displayName: display.name, root: layout.root, id, tabId: group.activeTabId,
        paneLabel: panes.length === 1 ? 'Main pane' : `Pane ${index + 1} of ${panes.length}` }
      entries.push(item)
      const linked = new Set<string>()
      for (const tabId of group.tabOrder) {
        const tab = tabs.get(tabId)
        if (tab?.zoneId && tab.workspaceId !== displayWorkspaceId && !state.tabs[tabId]?.source) linked.add(tab.zoneId)
      }
      for (const zoneId of linked) {
        const members = byZone.get(zoneId)
        if (members) members.push(item)
        else byZone.set(zoneId, [item])
      }
    }
  }
  for (const zone of graph.zones) {
    const workspace = workspaces.get(zone.workspaceId)
    const topic = topics.get(zone.zoneId)
    if (!workspace || workspace.closeout || zone.hostId !== workspace.hostId || !zone.directoryPath || zone.kind === 'unknown' || zone.issue) continue
    if (topic && (zone.kind !== 'home' || confirmedScratchTopicPhysicalPath(workspace, topic) !== zone.directoryPath)) continue
    const directoryTopic = directories.get(zone.zoneId)
    if (zone.projectTopic) {
      if (!directoryTopic || zone.directoryPath !== workspace.path) continue
    } else if (!topic && (project.collection || zone.kind === 'home' || zone.directoryPath !== workspace.path ||
      !scope.has(workspaceProjectId(workspace)))) continue
    const host = state.config.hosts.find(candidate => candidate.id === zone.hostId)
    if (!host) continue
    const ordinary = !project.collection && zone.zoneId === workspaceZoneId(folderSpaceFacts(workspace).space.spaceId, workspace.id)
    if (!topic && state.spaceZoneBindings[zone.zoneId]?.contentKind) continue
    const context = { id: topic || directoryTopic ? zone.zoneId : workspace.id,
      label: topic ? topic.title || topic.id : zone.projectTopic?.title ?? workspace.branch ?? workspace.name,
      host: host.label, path: zone.directoryPath }
    const locations = [...byWorkspace.get(workspace.id) ?? [], ...byZone.get(zone.zoneId) ?? []]
    for (const { displayWorkspaceId, displayName, root, id, paneLabel, tabId } of locations) {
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
        hostId: host.id, path: zone.directoryPath, context, layout: root, paneLabel,
        ...(activeTab ? { activeTab } : {}), ...(displayWorkspaceId !== workspace.id ? { displayLabel: displayName } : {}) }
      const key = focusLauncherId(target), draft = drafts[key]
      if (ordinary || topic || directoryTopic && !zone.projectTopic?.archived) result.set(key, target)
      else if (draft && (draft.prompt || draft.names || draft.optionsByProvider || draft.sourceExecution || draft.focusProject || draft.browser || draft.note)) {
        const preview = draft.names?.tabName?.trim() || draft.names?.agentName?.trim() ||
          draft.prompt?.trim().split(/\r?\n/u, 1)[0] || ''
        result.set(key, { ...target, saved: { head: clampStep(preview, 'head', 24), tail: clampStep(preview, 'tail', 24) } })
      }
    }
  }
  return [...result.values()]
}

/** Never silently substitute a different Topic or the parent directory. */
export function unavailableFocusTopic(project: FocusLauncherProject, targets: readonly FocusLauncherTarget[]) {
  const { config, workbenchSpaceSelection: selection, spaceZoneBindings } = useAppStore.getState()
  if (!selection?.zoneId) return
  const issue = 'The selected Topic location is unconfirmed. Check it again or choose another location. Your draft is kept.'
  const graph = currentCoreSpatialGraph(), binding = spaceZoneBindings[selection.zoneId]
  if (!selection.topicId && !binding?.resource?.projectTopic && binding?.contentKind !== 'topic' &&
      !graph?.zones.some(zone => zone.zoneId === selection.zoneId && zone.projectTopic)) return
  if (targets.some(target => target.zoneId === selection.zoneId && (!selection.topicId || target.topicId === selection.topicId))) return
  const scope = projectScope(project, config)
  // A shared Home may be displayed in another project while its local binding is unavailable.
  if (![...scope].some(id => selection.spaceId === id || binding?.spaceId === id || binding?.relations?.[id] === true) &&
      !graph?.bindings.some(item => item.zoneId === selection.zoneId && scope.has(item.spaceId))) return
  const workspace = config?.workspaces.find(item => item.id === binding?.workspaceId)
  if (binding?.resource?.projectTopic && binding.resource.directoryPath && workspace && binding.resource.directoryPath !== workspace.path) {
    return 'This Topic uses a different directory from its registered Workspace. Open the exact directory as a project or choose another location. Your draft is kept.'
  }
  return issue
}

export function defaultFocusLauncherTarget(project: FocusLauncherProject, targets: readonly FocusLauncherTarget[]) {
  const { config, layouts, tabs, workbenchSpaceSelection: selection } = useAppStore.getState()
  if (unavailableFocusTopic(project, targets)) return
  if (selection?.zoneId) {
    const selected = targets.filter(target => (target.directoryTopic || target.topicId) && target.zoneId === selection.zoneId)
    if (selected.length) return selected.find(target => target.displayWorkspaceId === selection.workspaceId &&
      target.groupId === (selection.groupId ?? layouts[target.displayWorkspaceId]?.activeGroupId))
  }
  if (targets.length === 1) return targets[0]
  if (selection?.groupId) {
    const displayed = targets.filter(target => target.displayWorkspaceId === selection.workspaceId && target.groupId === selection.groupId)
    const exact = displayed.find(target => target.zoneId === selection.zoneId)
    if (exact) return exact
    const resource = selection.tabId ? tabs[selection.tabId]?.workspaceId : selection.workspaceId
    const ordinary = displayed.filter(target => target.workspaceId === resource && !target.topicId && !target.directoryTopic && !target.saved)
    if (!project.collection && ordinary.length === 1) return ordinary[0]
  }
  if (project.collection) return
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
      (target.topicId !== undefined && tab.topicId !== target.topicId) || !layout ||
      !groupIds(layout.root).includes(reference.groupId) ||
      !layout.groups.some(group => group.id === reference.groupId && group.tabOrder.includes(reference.tabId))) return
  return tab.regions[reference.regionId]
}
