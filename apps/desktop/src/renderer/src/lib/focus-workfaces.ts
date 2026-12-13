import type { AgentMuxSpaceCatalog } from '@agentmux/core'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { homeZoneId } from '../../../shared/space-addresses'
import { createFocusCollectionIndex, focusTopicMembership, type FocusProjectContent } from './focus-collection-lanes'
import type { WorkbenchProjectionSelection } from './workbench-projection'
import { projectRailNavigation } from './workspace-projects'

type RegionFact = AgentMuxSpaceCatalog['regions'][number]
type Location = AgentMuxSpaceCatalog['locations'][number]

export const FOCUS_WORKFACE_KINDS = {
  agent: 'Agent', terminal: 'Terminal', file: 'File', browser: 'Browser',
  launcher: 'Launcher', git: 'Git', 'git-diff': 'Git diff'
} as const satisfies Record<RegionFact['kind'], string>

export type FocusWorkfaceKind = keyof typeof FOCUS_WORKFACE_KINDS
export type FocusWorkfaceRegion = { kind: FocusWorkfaceKind; regionId: string; path?: string }
export type FocusWorkface = {
  occurrence: Omit<WorkbenchProjectionSelection, 'regionId'>
  regions: FocusWorkfaceRegion[]
  name: string | null
  location: string
  displayName: string
  issue?: string
}
export type FocusWorkfaceProject = {
  key: string; name: string; hostId: string; spaceIds: readonly string[]; rows: FocusWorkface[]; registeredProject?: true
}

export function focusWorkfaceKey(reference: Omit<WorkbenchProjectionSelection, 'regionId'>): string {
  return JSON.stringify([reference.displayWorkspaceId, reference.groupId, reference.tabId])
}

/** One item per physical display occurrence. Zone and Space bindings qualify the group, not the tab identity. */
export function focusWorkfaceDirectory(catalog: AgentMuxSpaceCatalog, workspaces: readonly WorkspaceRecord[], content: FocusProjectContent) {
  const projects = projectRailNavigation(workspaces).projects
  const projectBySpace = new Map(projects.map(project => [project.id, project]))
  const projectByWorkspace = new Map(projects.flatMap(project => project.workspaces.map(workspace => [workspace.id, project] as const)))
  const workspaceById = new Map(workspaces.map(workspace => [workspace.id, workspace]))
  const groups = new Map<string, FocusWorkfaceProject>()
  const index = createFocusCollectionIndex(catalog, content)
  const { spaces, zones } = index
  const tabs = new Map(catalog.tabs.map(tab => [tab.tabId, tab]))
  const regionByTab = new Map<string, Map<string, RegionFact>>()
  for (const region of catalog.regions) {
    const regions = regionByTab.get(region.tabId) ?? new Map()
    regions.set(region.regionId, region)
    regionByTab.set(region.tabId, regions)
  }
  const locations = new Map<string, Location[]>()
  for (const location of catalog.locations) {
    const key = focusWorkfaceKey(location)
    const items = locations.get(key) ?? []
    items.push(location)
    locations.set(key, items)
  }
  let unconfirmed = 0
  const placed = new Set<string>()
  for (const candidates of locations.values()) {
    const first = candidates[0]!
    const { tabId, displayWorkspaceId, groupId } = first
    const tab = tabs.get(tabId)
    const zone = tab?.zoneId ? zones.get(tab.zoneId) : undefined
    const original = tab?.zoneId ? content.bindings[tab.zoneId] : undefined
    const boundSpaces = [...new Map(candidates.flatMap(({ spaceId }) => {
      const space = spaceId ? spaces.get(spaceId) : undefined
      return space ? [[space.spaceId, space] as const] : []
    })).values()]
    // Only a real Workspace placement scopes the row. A Topic owner selects
    // a default navigation address without narrowing the shared Home.
    const registered = projectByWorkspace.get(displayWorkspaceId) ?? (tab ? projectByWorkspace.get(tab.workspaceId) : undefined)
    const membership = !registered && tab && original?.contentKind === 'topic' && original.topicId &&
      zone?.hostId && zone.kind === 'home' && zone.zoneId === homeZoneId(original.spaceId)
      ? focusTopicMembership(index, zone.hostId, tab.workspaceId, original.topicId) : undefined
    const project = registered ?? (membership?.spaceIds.length === 1 ? projectBySpace.get(membership.spaceIds[0]!) : undefined)
    const topicSpaces = boundSpaces.filter(space => space.kind === 'topic' ||
      (space.kind === 'container' || space.kind === 'folder') && zone && original?.contentKind === 'topic' && original.relations?.[space.spaceId] === true)
      .sort((left, right) => left.spaceId.localeCompare(right.spaceId))
    if (original?.contentKind === 'mote' || original?.contentKind !== 'topic' && boundSpaces.some(space => space.kind === 'mote')) continue
    if (!project && !membership && !topicSpaces.length) {
      if (original?.contentKind === 'topic' || tab?.issue) unconfirmed++
      continue
    }
    if (!tab) continue
    placed.add(tabId)
    const members = new Set(candidates.map(item => item.regionId))
    const regionFacts = regionByTab.get(tabId)
    const regions = tab.regionIds.flatMap(regionId => {
      const fact = members.has(regionId) ? regionFacts?.get(regionId) : undefined
      return fact ? [{ kind: fact.kind, regionId, ...(fact.file?.path ? { path: fact.file.path } : {}) }] : []
    })
    if (!regions.length) { unconfirmed++; continue }
    const groupFact = project
      ? { key: project.id, name: project.name, hostId: project.hostId, spaceIds: [project.id], registeredProject: true as const }
      : membership
        ? { key: membership.key, name: membership.name, hostId: membership.hostId, spaceIds: membership.spaceIds }
        : { key: JSON.stringify(topicSpaces.map(space => space.spaceId)), name: topicSpaces.map(space => space.name).join(' / '),
            hostId: topicSpaces[0]!.hostId, spaceIds: [] }
    const group = groups.get(groupFact.key) ?? { ...groupFact, rows: [] }
    const workspace = workspaceById.get(displayWorkspaceId)
    const location = [workspace?.branch ?? zone?.branch, zone?.directoryPath ?? workspace?.path].filter(Boolean).join(' · ')
    const issue = tab.issue || zone?.issue || boundSpaces.find(space => space.issue)?.issue
    group.rows.push({ occurrence: { displayWorkspaceId, groupId, tabId }, regions, name: tab.name, location,
      displayName: workspace?.branch ?? workspace?.name ?? group.name, ...(issue ? { issue } : {}) })
    groups.set(group.key, group)
  }
  for (const tab of tabs.values()) {
    if (!placed.has(tab.tabId) && projectByWorkspace.has(tab.workspaceId)) unconfirmed++
  }
  for (const project of projects) {
    if (!groups.has(project.id)) groups.set(project.id, {
      key: project.id, name: project.name, hostId: project.hostId, spaceIds: [project.id], rows: [], registeredProject: true
    })
  }
  return { projects: [...groups.values()], unconfirmed }
}
