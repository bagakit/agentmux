import { sameHandsonAgent, type MoteHandsonOpen, type MoteHandsonThread } from '@agentmux/core/mote-dialogue'
import { sameWorkbenchProjectionSelection, type WorkbenchProjectionSelection } from './workbench-projection'
import { workbenchSelectionCatalog } from './desktop-focus-navigation'
import { sessionPresentationById } from './session-presentation'
import type { useAppStore } from '../store'

type Project = Extract<MoteHandsonOpen, { kind: 'create' }>['project']
type ProjectFacts = Parameters<typeof workbenchSelectionCatalog>[0]
type AppState = ReturnType<typeof useAppStore.getState>
export type MoteHandsonDraft = {
  title: string; prompt: string; project?: Project | undefined; executorId?: string | undefined
  request?: Extract<MoteHandsonOpen, { kind: 'create' }> | undefined
}

export const handsonEvent = (operationId: string) => `handson:${operationId}`
export function handsonOperation(eventId: string | undefined): string | undefined {
  return eventId?.startsWith('handson:') ? eventId.slice('handson:'.length) : undefined
}

/** A project may have several execution roots and presentation groups. Preserve each exact choice. */
export function handsonProjectChoices(state: ProjectFacts) {
  const catalog = workbenchSelectionCatalog(state)
  const projects = new Map(catalog.spaces.filter(space => space.kind === 'folder' && space.projectId && !space.issue).map(space => [space.spaceId, space]))
  const zones = new Map(catalog.zones.filter(zone => zone.workspaceId && zone.directoryPath && zone.kind !== 'unknown' && !zone.issue).map(zone => [zone.zoneId, zone]))
  const workspaces = new Map(state.config?.workspaces.map(workspace => [workspace.id, workspace]))
  return catalog.bindings.flatMap(({ spaceId, zoneId }) => {
    const project = projects.get(spaceId), zone = zones.get(zoneId)
    if (!project || !zone?.workspaceId || zone.hostId !== 'local') return []
    const hostId = zone.hostId
    const executionName = zone.branch || workspaces.get(zone.workspaceId)?.name
    return [...new Set([zone.workspaceId, project.projectId!])].flatMap(displayWorkspaceId => {
      const workspace = workspaces.get(displayWorkspaceId)
      if (!workspace || (displayWorkspaceId === zone.workspaceId && workspace.hostId !== hostId)) return []
      const groups = state.layouts[displayWorkspaceId]?.groups ?? []
      const groupIds = groups.length ? groups.map(group => group.id) : displayWorkspaceId === zone.workspaceId ? [null] : []
      return groupIds.map((groupId, index) => {
        const value: Project = { spaceId, zoneId, displayWorkspaceId, groupId }
        return { value, key: JSON.stringify(value), hostId, label: [project.name, executionName !== project.name && executionName,
          displayWorkspaceId !== zone.workspaceId && `显示在 ${workspace.name}`,
          groups.length > 1 && `分组 ${index + 1}`].filter(Boolean).join(' · '), description: zone.directoryPath ?? workspace.path }
      })
    })
  })
}

/** Pick only the exact original Agent and the explicitly linked Project/Zone. */
export function handsonProjectLocations(state: AppState, thread: MoteHandsonThread, catalog = workbenchSelectionCatalog(state)): WorkbenchProjectionSelection[] {
  const { agent, project } = thread
  if (!agent) return []
  const sessions = sessionPresentationById(state.sessions)
  const regions = new Map(catalog.regions.map(region => [JSON.stringify([region.tabId, region.regionId]), region]))
  const references = new Map<string, WorkbenchProjectionSelection>()
  for (const location of catalog.locations) {
    if (location.spaceId !== project.spaceId || location.zoneId !== project.zoneId) continue
    const region = regions.get(JSON.stringify([location.tabId, location.regionId]))
    if (region?.kind !== 'agent') continue
    const surface = state.tabs[location.tabId]?.regions[location.regionId]
    const session = surface?.kind === 'agent' ? sessions.get(surface.sessionId) : undefined
    const retained = region.execution && region.execution.hostId === agent.hostId && region.agentSessionId === agent.agentSessionId
    // The structural catalog can carry a Desktop projection ID before the execution binding is observed.
    if (region.execution && !retained || (session ? session.kind !== 'agent' || !sameHandsonAgent(session.control, agent) : !retained)) continue
    const reference = { displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId, tabId: location.tabId, regionId: location.regionId }
    references.set(JSON.stringify(reference), reference)
  }
  return [...references.values()]
}

export function preferredHandsonLocation(thread: MoteHandsonThread, references: WorkbenchProjectionSelection[]) {
  const saved = thread.address
  return (saved && references.find(reference => sameWorkbenchProjectionSelection(reference, saved))) || (references.length === 1 ? references[0] : undefined)
}
