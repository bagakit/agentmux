import { projectCatalog, type AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { isMoteDirectoryEntry, SCRATCH_WORKSPACE_ID, type ScratchTopicSnapshot } from '@agentmux/host/mote-model'
import { workspaceProjectId } from '@agentmux/host/workspace-projects'
import { groupIds } from '@agentmux/layout'
import { boundTopicZone, homeZoneId, spaceZoneMembership, workspaceZoneId } from '../../../shared/space-addresses'
import type { WorkspaceRecord, AppConfig } from '../../../shared/contracts'
import type { AppState } from '../store'
import { confirmsDirectoryTopic } from './directory-topic-location'
import { confirmedScratchTopicPhysicalPath, scratchTopicsForWorkspace } from './scratch-topic-snapshots'

export type FocusLaunchLocation = {
  hostId: string
  workspaceId: string
  path: string
  zoneId: string
  displayWorkspaceId: string
  groupId: string
  /** Only a managed home supplies a Scratch Topic ID to launchAgent. */
  topicId?: string
  directoryTopic?: { topicId: string; spaceId: string }
}

/** A shared Home has one draft but must still qualify for every Project in the requested heading. */
export type FocusLaunchOrigin = FocusLaunchLocation & { spaceIds: readonly string[] }

export function focusLaunchOrigin(spaceIds: readonly string[], location: FocusLaunchLocation): FocusLaunchOrigin {
  const { hostId, workspaceId, path, zoneId, displayWorkspaceId, groupId, topicId, directoryTopic } = location
  return { spaceIds: [...spaceIds], hostId, workspaceId, path, zoneId, displayWorkspaceId, groupId,
    ...(topicId ? { topicId } : {}),
    ...(directoryTopic ? { directoryTopic: { topicId: directoryTopic.topicId, spaceId: directoryTopic.spaceId } } : {}) }
}

function present(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function parseFocusLaunchOrigin(value: unknown): FocusLaunchOrigin | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const { spaceIds, hostId, workspaceId, path, zoneId, displayWorkspaceId, groupId, topicId, directoryTopic } = value as Partial<FocusLaunchOrigin>
  if (!Array.isArray(spaceIds) || !spaceIds.length || !spaceIds.every(present) ||
      !present(hostId) || !present(workspaceId) || !present(path) || !present(zoneId) ||
      !present(displayWorkspaceId) || !present(groupId)) return
  if (topicId !== undefined && (!present(topicId) || directoryTopic !== undefined)) return
  if (directoryTopic !== undefined && (!present(directoryTopic?.topicId) || !present(directoryTopic?.spaceId))) return
  return focusLaunchOrigin(spaceIds, { hostId, workspaceId, path, zoneId, displayWorkspaceId, groupId,
    ...(topicId ? { topicId } : {}), ...(directoryTopic ? { directoryTopic } : {}) })
}

function indexGraph(graph: AgentMuxSpatialGraph) {
  const catalog = projectCatalog(graph)
  return {
    projects: new Map(catalog.projects.map(project => [project.spaceId,
      { hostId: project.hostId, directories: new Set(project.directoryZoneIds) }])),
    topics: new Map(catalog.topics.map(topic => [topic.zoneId, topic])),
    zones: new Map(graph.zones.map(zone => [zone.zoneId, zone])),
    tabs: new Map(graph.tabs.map(tab => [tab.tabId, tab]))
  }
}

// Index only immutable Core and Host observations. Names, drafts and Session activity
// do not invalidate these lookups or require rebuilding the location picker.
const graphIndexes = new WeakMap<AgentMuxSpatialGraph, ReturnType<typeof indexGraph>>()
function byId<T extends { id: string }>() {
  const indexes = new WeakMap<readonly T[], Map<string, T>>()
  return (items: readonly T[]) => {
    let index = indexes.get(items)
    if (!index) {
      index = new Map(items.map(item => [item.id, item]))
      indexes.set(items, index)
    }
    return index
  }
}

const workspaceIndex = byId<WorkspaceRecord>()
const hostIndex = byId<AppConfig['hosts'][number]>()
const snapshotIndex = byId<ScratchTopicSnapshot>()

export function focusLaunchGraph(graph: AgentMuxSpatialGraph) {
  let index = graphIndexes.get(graph)
  if (!index) {
    index = indexGraph(graph)
    graphIndexes.set(graph, index)
  }
  return index
}

type FocusLaunchResource = {
  host: AppConfig['hosts'][number]
  workspace: WorkspaceRecord
  path: string
  ordinary?: boolean
  topic?: ScratchTopicSnapshot
  directoryTopic?: FocusLaunchLocation['directoryTopic']
}

export function focusLaunchResources(state: AppState, graph: AgentMuxSpatialGraph, spaceIds: readonly string[]) {
  const { projects, topics, zones, tabs } = focusLaunchGraph(graph)
  const workspaces = workspaceIndex(state.config?.workspaces ?? [])
  const hosts = hostIndex(state.config?.hosts ?? [])
  function resource(zoneId: string): FocusLaunchResource | undefined {
    const zone = zones.get(zoneId)
    if (!zone?.directoryPath || zone.kind === 'unknown' || zone.issue || !spaceIds.length) return
    const workspace = workspaces.get(zone.workspaceId)
    if (!workspace || workspace.closeout || workspace.hostId !== zone.hostId) return
    const host = hosts.get(workspace.hostId)
    if (!host) return
    const binding = state.spaceZoneBindings[zoneId]
    const topic = topics.get(zoneId)
    const location = { host, workspace, path: zone.directoryPath }
    if (!topic) {
      if (zone.projectTopic || zone.kind === 'home' || zone.directoryPath !== workspace.path ||
          binding?.contentKind || binding?.resource?.projectTopic || spaceIds.length !== 1) return
      const project = workspaceProjectId(workspace)
      const local = binding?.resource
      if (project !== spaceIds[0] || binding && (binding.workspaceId !== workspace.id ||
          binding.directoryPath !== undefined && binding.directoryPath !== workspace.path ||
          spaceZoneMembership(binding, project) === false)) return
      if (local && (local.issue || local.kind !== zone.kind || local.hostId !== workspace.hostId ||
          local.directoryPath !== workspace.path)) return
      const ordinary = zoneId === workspaceZoneId(project, workspace.id)
      if (!ordinary && (!projects.get(project)?.directories.has(zoneId) ||
          spaceZoneMembership(binding, project) !== true)) return
      return { ...location, ordinary }
    }
    if (!binding || !spaceIds.every(id => projects.get(id)?.hostId === host.id &&
        binding.relations?.[id] === true && topic.spaceIds.includes(id))) return
    if (topic.source === 'directory') {
      const spaceId = topic.ownerSpaceId
      if (!spaceId || binding.spaceId !== spaceId || binding.relations?.[spaceId] !== true || binding.contentKind ||
          zone.directoryPath !== workspace.path || !confirmsDirectoryTopic(binding, workspace, topic.topicId)) return
      return { ...location, directoryTopic: { topicId: topic.topicId, spaceId } }
    }
    if (workspace.id !== SCRATCH_WORKSPACE_ID || zone.kind !== 'home' || binding.contentKind !== 'topic' ||
        binding.topicId !== topic.topicId || homeZoneId(binding.spaceId) !== zoneId) return
    const snapshots = scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace)
    if (!snapshots) return
    const original = snapshotIndex(snapshots).get(topic.topicId)
    if (!original || isMoteDirectoryEntry(original) || confirmedScratchTopicPhysicalPath(workspace, original) !== zone.directoryPath ||
        boundTopicZone(workspace, original, state.spaceZoneBindings)?.zoneId !== zoneId) return
    return { ...location, topic: original }
  }
  // A remote display survives only while this exact placement also exists locally.
  function linkedZones(displayWorkspaceId: string, saved: readonly string[], local: readonly string[]) {
    const current = new Set(local)
    const linked = new Map<string, Set<string>>()
    for (const id of saved) {
      const tab = tabs.get(id), view = state.tabs[id]
      if (tab?.zoneId && tab.workspaceId !== displayWorkspaceId && current.has(id) && view && !view.source &&
          view.workspaceId === tab.workspaceId && (!view.space || view.space.zoneId === tab.zoneId)) {
        const anchors = linked.get(tab.zoneId) ?? new Set<string>()
        anchors.add(id)
        linked.set(tab.zoneId, anchors)
      }
    }
    return linked
  }
  return { resource, workspaces, tabs, linkedZones }
}

export function confirmsFocusLaunchOrigin(state: AppState, origin: FocusLaunchOrigin, graph: AgentMuxSpatialGraph | null,
  phase: 'virtual' | 'materialized' = 'virtual', displayTabs?: readonly string[]): boolean {
  if (!graph) return false
  const { spaceIds, zoneId, displayWorkspaceId, groupId } = origin
  const { resource, workspaces, linkedZones } = focusLaunchResources(state, graph, spaceIds)
  const current = resource(zoneId)
  if (!current || current.workspace.id !== origin.workspaceId || current.host.id !== origin.hostId || current.path !== origin.path ||
      current.topic?.id !== origin.topicId || current.directoryTopic?.spaceId !== origin.directoryTopic?.spaceId ||
      current.directoryTopic?.topicId !== origin.directoryTopic?.topicId) return false
  // Once placed, the real Tab owns its display, even after the user moves it.
  if (phase === 'materialized') return true
  const display = workspaces.get(displayWorkspaceId)
  const recorded = graph.layouts[displayWorkspaceId], local = state.layouts[displayWorkspaceId]
  if (!display || display.closeout || !recorded || !local || !groupIds(recorded.root).includes(groupId) ||
      !groupIds(local.root).includes(groupId)) return false
  const group = recorded.groups.find(group => group.id === groupId)
  const pane = local.groups.find(group => group.id === groupId)
  if (!group || !pane) return false
  if (displayWorkspaceId === origin.workspaceId) return true
  const linked = linkedZones(displayWorkspaceId, group.tabOrder, pane.tabOrder).get(zoneId)
  return !!linked && (!displayTabs || displayTabs.some(id => linked.has(id)))
}
