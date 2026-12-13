import { summarizeAgentWorkLocations, type AgentWorkLocationSummary } from '@agentmux/client-ui/patterns/agent-work-location'
import { projectZoneTopic, selectSpatialCatalog } from '@agentmux/core/spatial-graph'
import type { AgentMuxDesktopMainSurface, AgentMuxDesktopSelection, AgentMuxDesktopSpaceSelection,
  AgentMuxDesktopSurface, AgentMuxSpaceCatalog, AgentMuxSpaceSelector, AgentMuxSpatialIssue } from '@agentmux/core'
import type { WorkspaceLayout } from '@agentmux/layout'
import type { WorkbenchNavigationTabs } from './workbench-tabs'
import { isSessionSurface } from './workbench-surface-kinds'
import { spatialCatalog, spatialTabCatalog, type SpatialWorkbench } from './space-agent-control'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { scratchTopicsForWorkspace, type ScratchTopicsSnapshot } from './scratch-topic-snapshots'
import { projectWorkbenchProjection, resolveWorkbenchZone, sameWorkbenchProjectionSelection, workbenchProjectionLocationsMatchOwner,
  type WorkbenchProjection, type WorkbenchProjectionSelection } from './workbench-projection'
import { createWorkspaceLayout } from '@agentmux/layout'
import { workbenchNavigationCatalog } from './workbench-navigation-catalog'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { boundTopicOwner, homeZoneId, observedProjectTopic } from '../../../shared/space-addresses'
import { categoriesFromSpatial } from '@agentmux/host/topic-categories'
import { surveySelectionPresentation, type SurveySelection } from './survey-page-references'
import { isOriginalSourceWorkspaceProjection, originalSourceEntryForSelection, originalSourceProjectionAt } from './original-space-navigation'

export const desktopMainSurface = { space: 'workbench', focus: 'agents', goals: 'board', survey: 'survey', recall: 'recall' } as const
export const desktopSurface: Record<AgentMuxDesktopMainSurface, AgentMuxDesktopSurface> = {
  workbench: 'space', agents: 'focus', board: 'goals', survey: 'survey', recall: 'recall', 'human-context': 'human-context'
}

export function agentWorkfaceLocationLabel(summary: AgentWorkLocationSummary): string {
  if (summary.state !== 'confirmed') return 'Locations unconfirmed'
  if (!summary.count) return 'No open workface'
  return `${summary.count} ${summary.count === 1 ? 'location' : 'locations'}`
}
type WorkbenchSpaceSelection = AgentMuxDesktopSpaceSelection & { sourceRuntimeId?: string }
export type DesktopSelectionState = {
  activeWorkspaceId: string | null
  mainSurface: AgentMuxDesktopMainSurface
  selectedDemandId: string | null
  workbenchSpaceSelection: WorkbenchSpaceSelection | null
  surveyZoneSelection?: SurveySelection | null
  tabs: WorkbenchNavigationTabs
  layouts: Readonly<Record<string, WorkspaceLayout>>
}
/** An exact Region address is a view of the existing choice, never a second owner. */
export function mainRegionReference(choice: AgentMuxDesktopSpaceSelection | null): WorkbenchProjectionSelection | null {
  return choice?.groupId && choice.tabId && choice.regionId ? {
    displayWorkspaceId: choice.workspaceId, groupId: choice.groupId, tabId: choice.tabId, regionId: choice.regionId
  } : null
}

/** A confirmed classification change keeps the same selected Zone and exact occurrence. */
export function reconcileWorkbenchSpaceSelection(choice: AgentMuxDesktopSpaceSelection | null,
  before: AgentMuxSpatialGraph | null, after: AgentMuxSpatialGraph): AgentMuxDesktopSpaceSelection | null {
  if (choice?.tabId && choice.regionId && choice.groupId && before) {
    const original = before.regions.find(region => region.regionId === choice.regionId && region.tabId === choice.tabId)
    const region = after.regions.find(region => region.regionId === choice.regionId)
    const tab = region && after.tabs.find(tab => tab.tabId === region.tabId)
    const placed = tab && after.layouts[choice.workspaceId]?.groups.some(group => group.id === choice.groupId && group.tabOrder.includes(tab.tabId))
    if (original && region && original.kind === region.kind && original.browserId === region.browserId &&
      original.agentSessionId === region.agentSessionId && original.file?.workspaceId === region.file?.workspaceId && original.file?.path === region.file?.path &&
      before.layouts[choice.workspaceId]?.groups.some(group => group.id === choice.groupId && group.tabOrder.includes(choice.tabId!)) &&
      placed && tab && (tab.tabId !== choice.tabId || tab.zoneId !== choice.zoneId)) {
      const bindings = after.bindings.filter(binding => binding.zoneId === tab.zoneId)
      const zone = after.zones.find(zone => zone.zoneId === tab.zoneId)
      const topic = zone && projectZoneTopic(after, zone)
      const spaceId = bindings.some(binding => binding.spaceId === choice.spaceId) ? choice.spaceId
        : topic?.ownerSpaceId ?? (bindings.length === 1 ? bindings[0]!.spaceId : null)
      return { ...choice, spaceId, zoneId: tab.zoneId, tabId: tab.tabId,
        topicId: topic?.source === 'managed' ? topic.topicId : after.spaces.find(space => space.spaceId === spaceId)?.topicId ?? null }
    }
  }
  if (!choice?.spaceId || !choice.zoneId || !before || after.bindings.some(binding =>
    binding.spaceId === choice.spaceId && binding.zoneId === choice.zoneId)) return choice
  const originalZone = before.zones.find(zone => zone.zoneId === choice.zoneId)
  const zone = after.zones.find(zone => zone.zoneId === choice.zoneId)
  if (!originalZone || !zone || zone.issue || zone.kind === 'unknown' ||
    originalZone.workspaceId !== zone.workspaceId || originalZone.hostId !== zone.hostId) return choice
  const source = projectZoneTopic(before, originalZone)
  const destination = projectZoneTopic(after, zone)
  if (source?.source !== 'managed' || source.ownerSpaceId !== choice.spaceId ||
      destination?.source !== 'managed' || !destination.ownerSpaceId || destination.topicId !== source.topicId ||
      choice.topicId && choice.topicId !== source.topicId) return choice
  const unavailable = (graph: AgentMuxSpatialGraph, spaceId: string) =>
    graph.spaces.find(space => space.spaceId === spaceId)?.issue ||
    categoriesFromSpatial(graph).find(category => category.spaceId === spaceId)?.readError
  if (unavailable(before, choice.spaceId) || unavailable(after, destination.ownerSpaceId)) return choice
  // An unresolved legacy container could still be a second classification.
  if (after.bindings.some(binding => binding.zoneId === choice.zoneId && !destination.spaceIds.includes(binding.spaceId) &&
      after.spaces.some(space => space.spaceId === binding.spaceId && space.kind === 'container'))) return choice
  if (choice.tabId) {
    const exactOccurrence = (graph: AgentMuxSpatialGraph) => graph.tabs.some(tab =>
      tab.tabId === choice.tabId && tab.zoneId === choice.zoneId && tab.regionIds.includes(choice.regionId ?? '')) &&
      graph.regions.some(region => region.regionId === choice.regionId && region.tabId === choice.tabId) &&
      graph.layouts[choice.workspaceId]?.groups.some(group => group.id === choice.groupId && group.tabOrder.includes(choice.tabId!))
    if (!exactOccurrence(before) || !exactOccurrence(after)) return choice
  } else if (choice.groupId || choice.regionId) return choice
  return { ...choice, spaceId: destination.ownerSpaceId }
}
export class DesktopFocusFailure extends Error {
  constructor(readonly issue: AgentMuxSpatialIssue) { super(issue.message) }
}

export type NavigationState = SpatialWorkbench & DesktopSelectionState & {
  scratchTopicSnapshots: Readonly<Record<string, ScratchTopicsSnapshot>>
}
type WorkbenchCatalogFacts = Parameters<typeof workbenchNavigationCatalog>[0] & Pick<NavigationState, 'scratchTopicSnapshots'>
type DesktopPlacementFacts = Pick<DesktopSelectionState, 'tabs' | 'layouts'> &
  Partial<Pick<SpatialWorkbench, 'spaceZoneBindings' | 'config' | 'topicCategories'>>
export type WorkbenchObjectLayoutFacts = WorkbenchCatalogFacts & Pick<DesktopSelectionState, 'workbenchSpaceSelection'>

/** Structural navigation facts do not subscribe to unrelated Runtime output or Session timelines. */
export function workbenchSelectionCatalog(state: WorkbenchCatalogFacts): AgentMuxSpaceCatalog {
  const scratch = state.config?.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID)
  const topics = scratchTopicsForWorkspace(state.scratchTopicSnapshots, scratch)
  return workbenchNavigationCatalog(state, topics)
}

/** The original Session binding and physical display address own each choice. */
export function sessionWorkbenchReferences(tabs: WorkbenchNavigationTabs, catalog: AgentMuxSpaceCatalog,
  sessionId: string, groupId?: string): WorkbenchProjectionSelection[] {
  const references = new Map<string, WorkbenchProjectionSelection>()
  for (const location of catalog.locations) {
    const surface = tabs[location.tabId]?.regions[location.regionId]
    if (!surface || !isSessionSurface(surface) || surface.sessionId !== sessionId || groupId && location.groupId !== groupId) continue
    const reference = { displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId,
      tabId: location.tabId, regionId: location.regionId }
    references.set(JSON.stringify(reference), reference)
  }
  return [...references.values()]
}

/** A physical occurrence can have several original Space contexts. */
export type SessionLocationReference = WorkbenchProjectionSelection & { spaceId?: string; zoneId?: string }
export function sessionWorkbenchLocationChoices(tabs: WorkbenchNavigationTabs, catalog: AgentMuxSpaceCatalog,
  sessionId: string, groupId?: string): SessionLocationReference[] {
  const choices = new Map<string, SessionLocationReference>()
  for (const location of catalog.locations) {
    const surface = tabs[location.tabId]?.regions[location.regionId]
    if (!surface || !isSessionSurface(surface) || surface.sessionId !== sessionId || groupId && location.groupId !== groupId) continue
    const choice: SessionLocationReference = { displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId,
      tabId: location.tabId, regionId: location.regionId, ...(location.spaceId ? { spaceId: location.spaceId } : {}),
      ...(location.zoneId ? { zoneId: location.zoneId } : {}) }
    choices.set(JSON.stringify(choice), choice)
  }
  return [...choices.values()]
}
/** Read original bindings only for the subject whose location disclosure is open. */
export function sessionWorkbenchLocationSummary(
  tabs: WorkbenchNavigationTabs,
  catalog: AgentMuxSpaceCatalog,
  sessionId: string,
  subject: { hostId: string; agentSessionId: string; runtimeId?: string },
  executionFor: (reference: { tabId: string; regionId: string; agentSessionId: string }) => { hostId: string; runtimeId?: string } | null
): AgentWorkLocationSummary {
  const positions = new Set<string>()
  for (const location of catalog.locations) {
    const surface = tabs[location.tabId]?.regions[location.regionId]
    if (surface?.kind !== 'agent' || surface.sessionId !== sessionId) continue
    const key = JSON.stringify([location.displayWorkspaceId, location.groupId, location.tabId, location.regionId])
    if (positions.has(key)) continue
    const bound = executionFor({ tabId: location.tabId, regionId: location.regionId, agentSessionId: subject.agentSessionId })
    if (bound?.hostId !== subject.hostId || subject.runtimeId !== undefined && bound.runtimeId !== subject.runtimeId)
      return { state: 'unconfirmed' }
    positions.add(key)
  }
  return summarizeAgentWorkLocations({ state: 'confirmed', positions })
}

type OccurrenceAddress = { displaySpaceId?: string | undefined; workspaceId: string; groupId: string; tabId: string; regionId?: string }
function projectedOccurrence(state: DesktopPlacementFacts, reference: OccurrenceAddress, choice?: WorkbenchSpaceSelection | null): WorkbenchSpaceSelection | undefined {
  const tab = state.tabs[reference.tabId]
  if (!tab?.source) return undefined
  const regionId = reference.regionId ?? tab.layout.activeRegionId
  const source = originalSourceProjectionAt(tab, reference.workspaceId, reference.tabId, regionId)
  const layout = state.layouts[reference.workspaceId]
  if (!source || !layout?.groups.some(group => group.id === reference.groupId && group.tabOrder.includes(reference.tabId)) ||
    choice && (choice.workspaceId !== reference.workspaceId || choice.spaceId && choice.spaceId !== source.reference.spaceId ||
      choice.zoneId && choice.zoneId !== source.zoneId || choice.sourceRuntimeId && choice.sourceRuntimeId !== source.reference.runtimeId))
    reject('SPACE_SCOPE_UNCONFIRMED', 'The original Source position changed. Its workface and unsent input are kept.')
  return { workspaceId: reference.workspaceId, groupId: reference.groupId, tabId: reference.tabId, regionId,
    sourceRuntimeId: source.reference.runtimeId, spaceId: source.reference.spaceId, zoneId: source.zoneId, topicId: tab.topicId ?? null }
}

/** A local focus keeps its explicit parent; an explicit jump can resolve another object. */
export function resolveWorkbenchOccurrenceSelection(state: DesktopPlacementFacts & Pick<DesktopSelectionState, 'workbenchSpaceSelection'>, directory: AgentMuxSpaceCatalog,
  reference: OccurrenceAddress, intent: 'local' | 'navigation' = 'local'): WorkbenchSpaceSelection {
  const choice = state.workbenchSpaceSelection
  const projected = projectedOccurrence(state, reference, intent === 'local' ? choice : null)
  if (projected) return projected
  const catalog = spatialTabCatalog(directory, reference.tabId, reference.regionId)
  const tab = catalog.tabs.find(tab => tab.tabId === reference.tabId)
  // An explicit parent must still contain this occurrence. Never silently replace
  // it with the currently displayed Space, or change the Tab's resource owner.
  if (reference.displaySpaceId) return resolveDesktopSpaceSelection(state, catalog, {
    spaceId: reference.displaySpaceId, displayWorkspaceId: reference.workspaceId, groupId: reference.groupId,
    tabId: reference.tabId, ...(reference.regionId ? { regionId: reference.regionId } : {})
  })
  const sameSpace = choice?.spaceId && catalog.bindings.some(binding => binding.spaceId === choice.spaceId && binding.zoneId === tab?.zoneId)
  const originalSpace = (tab?.zoneId && boundTopicOwner(state.spaceZoneBindings?.[tab.zoneId])) || state.tabs[reference.tabId]?.space?.spaceId
  const sourceSpace = originalSpace && catalog.bindings.some(binding => binding.spaceId === originalSpace && binding.zoneId === tab?.zoneId) ? originalSpace : undefined
  const within = choice?.workspaceId === reference.workspaceId && choice.zoneId === tab?.zoneId &&
    (choice.spaceId === null || catalog.bindings.some(binding => binding.spaceId === choice.spaceId && binding.zoneId === choice.zoneId))
  const sameUnboundOccurrence = choice?.spaceId === null && choice.zoneId === null &&
    choice.workspaceId === reference.workspaceId && choice.groupId === reference.groupId && choice.tabId === reference.tabId &&
    choice.regionId === (reference.regionId ?? state.tabs[reference.tabId]?.layout.activeRegionId)
  if (choice?.spaceId && !sameSpace && choice.zoneId !== null && choice.zoneId === tab?.zoneId &&
    choice.workspaceId === reference.workspaceId) {
    // An unknown Category relationship does not revoke an exact local Zone position.
    // Keep that parent reference unknown; do not choose another Category to focus a member.
    const regionId = reference.regionId ?? state.tabs[reference.tabId]?.layout.activeRegionId
    const exact = { displayWorkspaceId: reference.workspaceId, groupId: reference.groupId, tabId: reference.tabId, regionId: regionId ?? '' }
    const locations = catalog.locations.filter(location => sameWorkbenchProjectionSelection(exact, location) && location.zoneId === choice.zoneId)
    if (regionId && state.tabs[reference.tabId]?.regions[regionId] && workbenchProjectionLocationsMatchOwner(catalog, reference.tabId, locations))
      return { ...choice, groupId: reference.groupId, tabId: reference.tabId, regionId }
  }
  if (choice && !within && !sameUnboundOccurrence && intent === 'local') reject('SPACE_SCOPE_UNCONFIRMED',
    'This local position is not confirmed in the selected object. Its original workface and reference are kept.')
  const selected = resolveDesktopSpaceSelection(state, catalog, {
    ...(sameSpace ? { spaceId: choice.spaceId! } : sourceSpace ? { spaceId: sourceSpace } : {}),
    ...(within && choice?.zoneId ? { zoneId: choice.zoneId } : {}),
    tabId: reference.tabId, ...(reference.regionId ? { regionId: reference.regionId } : {}),
    displayWorkspaceId: reference.workspaceId, groupId: reference.groupId
  })
  const objectTopic = sameSpace && catalog.spaces.some(space => space.spaceId === choice?.spaceId && space.topicId === choice?.topicId)
  return (within || objectTopic) && choice ? { ...selected, topicId: choice.topicId } : {
    ...selected, topicId: selected.topicId ?? state.tabs[reference.tabId]?.topicId ?? null }
}

/** Cold/restored positions derive from their exact occurrence, never a global Topic list. */
export function workbenchObjectLayout(state: WorkbenchObjectLayoutFacts, workspaceId: string, layout = state.layouts[workspaceId]) {
  const catalog = workbenchSelectionCatalog(state)
  let choice = state.workbenchSpaceSelection?.workspaceId === workspaceId ? state.workbenchSpaceSelection : null
  const group = !choice && layout?.groups.find(group => group.id === layout.activeGroupId)
  const regionId = group && group.activeTabId && state.tabs[group.activeTabId]?.layout.activeRegionId
  const originalAddress = group && group.activeTabId
    ? { workspaceId, groupId: group.id, tabId: group.activeTabId, ...(regionId ? { regionId } : {}) }
    : choice?.spaceId === null && choice.zoneId === null && choice.tabId && choice.groupId && choice.regionId &&
      catalog.tabs.some(tab => tab.tabId === choice!.tabId && tab.zoneId !== null)
      ? { workspaceId, groupId: choice.groupId, tabId: choice.tabId, regionId: choice.regionId } : null
  if (originalAddress) {
    try { choice = resolveWorkbenchOccurrenceSelection({ ...state, workbenchSpaceSelection: null }, catalog,
      originalAddress, 'navigation') }
    catch (error) {
      // Unknown Project membership cannot revoke an exact original Tab after restart.
      const zoneId = catalog.tabs.find(tab => tab.tabId === originalAddress.tabId)?.zoneId
      const managed = zoneId && state.spaceZoneBindings[zoneId]?.[observedProjectTopic]?.source === 'managed'
      if (!originalAddress.regionId || !choice && !managed)
        return { layout: null, choice, confirmed: false, issues: [(error as Error).message] }
      const original = projectWorkbenchProjection(layout, state.tabs, {
        entity: { kind: 'tab', tabId: originalAddress.tabId }, presentationId: 'space-workbench',
        displayWorkspaceId: workspaceId, catalog, selectionMode: 'occurrence',
        selection: [{ displayWorkspaceId: workspaceId, groupId: originalAddress.groupId,
          tabId: originalAddress.tabId, regionId: originalAddress.regionId }], onSelect: () => {}
      })
      return { layout: original.layout, choice, confirmed: false,
        issues: [(error as Error).message, ...original.issues] }
    }
  }
  return choice ? { ...projectWorkbenchSpaceSelection(layout, state.tabs, catalog, choice), choice }
    : { layout: layout ?? null, choice: null, confirmed: Boolean(layout), issues: [] }
}

/** Read missing display occurrences through the original Zone composition, without placing Tabs. */
export function workbenchZoneProjection(state: NavigationState, choice: AgentMuxDesktopSpaceSelection | null,
  preferences: readonly Pick<WorkbenchProjectionSelection, 'tabId' | 'regionId'>[], onSelect: WorkbenchProjection['onSelect']): WorkbenchProjection | null {
  if (!choice?.zoneId || !choice.tabId && (choice.groupId || choice.regionId)) return null
  const catalog = workbenchSelectionCatalog(state), zone = catalog.zones.find(zone => zone.zoneId === choice.zoneId)
  if (zone?.workspaceId !== choice.workspaceId || choice.spaceId !== null && !catalog.bindings.some(binding =>
    binding.spaceId === choice.spaceId && binding.zoneId === choice.zoneId)) return null
  const reference = mainRegionReference(choice)
  if (choice.tabId) {
    const locations = reference ? catalog.locations.filter(location => sameWorkbenchProjectionSelection(reference, location) &&
      location.spaceId === choice.spaceId && location.zoneId === choice.zoneId) : []
    if (!reference || !state.tabs[reference.tabId]?.regions[reference.regionId] ||
      !workbenchProjectionLocationsMatchOwner(catalog, reference.tabId, locations)) return null
  }
  const projection = resolveWorkbenchZone(choice.zoneId, catalog, state.layouts, state.tabs, 'workbench-tab',
    reference ? [...preferences, reference] : preferences, onSelect)
  // The ordinary owner already presents complete physical layouts. Only the
  // direct member composition needs a separate presentation selection.
  return projection?.composition && projection.composition !== state.layouts[zone.workspaceId] ? projection : null
}

/** Project original Zone membership, including legal foreign bindings, without changing entities. */
export function projectWorkbenchSpaceSelection(layout: WorkspaceLayout | undefined,
  tabs: WorkbenchNavigationTabs, catalog: AgentMuxSpaceCatalog,
  choice: WorkbenchSpaceSelection): { layout: WorkspaceLayout | null; issues: string[]; confirmed: boolean } {
  if (layout && isOriginalSourceWorkspaceProjection(choice.workspaceId) && choice.groupId && choice.tabId && choice.regionId) {
    const source = originalSourceProjectionAt(tabs[choice.tabId], choice.workspaceId, choice.tabId, choice.regionId)
    if (source && source.reference.runtimeId === choice.sourceRuntimeId && source.zoneId === choice.zoneId && source.reference.spaceId === choice.spaceId &&
      layout.groups.some(group => group.id === choice.groupId && group.tabOrder.includes(choice.tabId!)))
      return { layout, issues: [], confirmed: true }
  }
  if (choice.zoneId === null && choice.spaceId !== null && catalog.spaces.some(space => space.spaceId === choice.spaceId)) {
    return layout ? { layout: createWorkspaceLayout(layout.activeGroupId), issues: [], confirmed: true }
      : { layout: null, issues: ['The original Category workface is still restoring.'], confirmed: false }
  }
  if (choice.spaceId === null && choice.zoneId === null && choice.tabId) {
    const entity = catalog.tabs.find(tab => tab.tabId === choice.tabId)
    const matching = catalog.locations.filter(location => location.spaceId === null && location.zoneId === null &&
      location.displayWorkspaceId === choice.workspaceId && location.groupId === choice.groupId && location.tabId === choice.tabId && location.regionId === choice.regionId)
    if (entity?.zoneId === null && layout && matching.length === 1 && choice.groupId && choice.regionId) {
      const projected = projectWorkbenchProjection(layout, tabs, { entity: { kind: 'tab', tabId: choice.tabId },
        presentationId: 'space-workbench', displayWorkspaceId: choice.workspaceId, catalog, selectionMode: 'occurrence',
        selection: [{ displayWorkspaceId: choice.workspaceId, groupId: choice.groupId, tabId: choice.tabId, regionId: choice.regionId }], onSelect: () => {} })
      return { layout: projected.layout, issues: projected.issues, confirmed: projected.selection.length === 1 && projected.layout !== null }
    }
  }
  const zone = catalog.zones.find(zone => zone.zoneId === choice.zoneId)
  if (!zone || !layout || (choice.spaceId !== null && !catalog.bindings.some(binding =>
    binding.spaceId === choice.spaceId && binding.zoneId === choice.zoneId))) {
    const reference = mainRegionReference(choice)
    const retained = zone && layout && reference && catalog.tabs.some(tab => tab.tabId === reference.tabId && tab.zoneId === zone.zoneId)
      ? projectWorkbenchProjection(layout, tabs, { entity: { kind: 'zone', zoneId: zone.zoneId },
        presentationId: 'space-workbench', displayWorkspaceId: choice.workspaceId, catalog,
        selection: [reference], onSelect: () => {} }, choice.groupId) : null
    return { layout: retained?.layout ?? null, confirmed: false,
      issues: ['The selected Category or its original Zone relationship is not confirmed. The original workface and exact reference are kept; refresh or choose its current Category.',
        ...(retained?.issues ?? [])] }
  }
  const members = catalog.tabs.filter(tab => tab.zoneId === choice.zoneId)
  if (!members.length && choice.tabId === null) {
    if (zone.kind === 'unknown') return { layout: null, confirmed: false,
      issues: [zone.issue ?? 'The original Zone resource is still unconfirmed. Its reference is kept.'] }
    return { layout: createWorkspaceLayout(layout.activeGroupId), issues: [], confirmed: true }
  }
  const projected = projectWorkbenchProjection(layout, tabs, {
    entity: { kind: 'zone', zoneId: zone.zoneId }, presentationId: 'space-workbench', displayWorkspaceId: choice.workspaceId,
    catalog, selection: choice.tabId && choice.groupId && choice.regionId ? [{ displayWorkspaceId: choice.workspaceId,
      groupId: choice.groupId, tabId: choice.tabId, regionId: choice.regionId }] : [], onSelect: () => {}
  })
  const exact = !choice.tabId || catalog.locations.some(location => location.spaceId === choice.spaceId &&
    location.zoneId === choice.zoneId && location.displayWorkspaceId === choice.workspaceId && location.groupId === choice.groupId &&
    location.tabId === choice.tabId && location.regionId === choice.regionId)
  return { layout: projected.layout, issues: exact ? projected.issues : [...projected.issues,
    'The selected place is still restoring. Its exact reference is kept; choose its current position.'],
    confirmed: exact && projected.layout !== null }
}
function reject(code: string, message: string, candidates?: AgentMuxSpaceSelector[]): never {
  throw new DesktopFocusFailure({ step: 'target', code, message,
    recovery: 'Inspect the client or list this Space/Zone, then choose an exact existing target.',
    ...(candidates ? { candidates } : {}) })
}

/** A Mote link selects its durable object and logical discussion, never an incidental member. */
export function resolveDesktopMoteSelection(state: Pick<SpatialWorkbench, 'config'>, catalog: AgentMuxSpaceCatalog,
  spaceId: string): AgentMuxDesktopSpaceSelection {
  const spaces = catalog.spaces.filter(space => space.spaceId === spaceId)
  const mote = spaces.length === 1 && spaces[0]?.kind === 'mote' ? spaces[0] : null
  if (!mote?.topicId) reject('MOTE_OBJECT_UNCONFIRMED', 'The exact original Space is not a confirmed Mote. Its reference and existing work are kept.')
  const zoneId = homeZoneId(spaceId), zone = catalog.zones.find(item => item.zoneId === zoneId)
  const workspaces = state.config?.workspaces.filter(workspace => workspace.id === zone?.workspaceId && workspace.hostId === mote.hostId) ?? []
  if (!zone || zone.hostId !== mote.hostId || !catalog.bindings.some(binding => binding.spaceId === spaceId && binding.zoneId === zoneId) || workspaces.length !== 1)
    reject('MOTE_RESOURCE_UNCONFIRMED', 'The original Mote home and resource Host are unconfirmed. No other Mote or member was selected.')
  return { spaceId, zoneId, workspaceId: workspaces[0]!.id, topicId: mote.topicId, tabId: null, groupId: null, regionId: null }
}

/** Resolve the durable placement, never execution cwd or the first unrelated Tab/Agent. */
export function resolveDesktopSpaceSelection(state: DesktopPlacementFacts, catalog: AgentMuxSpaceCatalog,
  target: AgentMuxSpaceSelector): AgentMuxDesktopSpaceSelection {
  const category = target.spaceId && !target.zoneId && !target.tabId && !target.regionId && !target.groupId
    ? state.topicCategories?.find(category => category.spaceId === target.spaceId) : undefined
  const overview = target.spaceId && !target.zoneId && !target.tabId && !target.regionId && !target.groupId &&
    target.displayWorkspaceId === SCRATCH_WORKSPACE_ID
    ? catalog.spaces.find(space => space.spaceId === target.spaceId && space.kind === 'folder' && space.projectId) : undefined
  if (category || overview) {
    const project = category ?? overview!
    const original = catalog.spaces.find(space => space.spaceId === project.spaceId)
    const workspace = state.config?.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID && workspace.hostId === project.hostId)
    if (!original || original.kind !== 'container' && original.kind !== 'folder' || original.hostId !== project.hostId || original.directoryPath !== project.directoryPath || !workspace) {
      reject('SPACE_RESOURCE_UNKNOWN', 'The original Category resource is not currently confirmed.')
    }
    if (target.displayWorkspaceId && target.displayWorkspaceId !== workspace.id) {
      reject('SPACE_LOCATION_REQUIRED', 'The requested display Workspace is not the original Category context.', [{ spaceId: project.spaceId, displayWorkspaceId: workspace.id }])
    }
    return { spaceId: project.spaceId, zoneId: null, workspaceId: workspace.id, topicId: null, tabId: null, groupId: null, regionId: null }
  }
  // A public focus can round-trip a displayed Source address. The observer catalog
  // locates the occurrence, while only the Source projection can check its parents.
  const projected = target.tabId ? state.tabs[target.tabId]?.source : undefined
  if (projected && (target.spaceId && target.spaceId !== projected.reference.spaceId || target.zoneId && target.zoneId !== projected.zoneId))
    reject('SPACE_SCOPE_UNCONFIRMED', 'The requested parents do not match this original Source Tab.')
  const selected = selectSpatialCatalog(catalog, {
    ...(!projected && target.spaceId ? { spaceId: target.spaceId } : {}), ...(!projected && target.zoneId ? { zoneId: target.zoneId } : {}),
    ...(target.tabId ? { tabId: target.tabId } : {}), ...(target.regionId ? { regionId: target.regionId } : {}),
    ...(target.displayWorkspaceId ? { displayWorkspaceId: target.displayWorkspaceId } : {}), ...(target.groupId ? { groupId: target.groupId } : {})
  })
  const tab = target.regionId ? selected.tabs.find(tab => tab.tabId === selected.regions.find(region => region.regionId === target.regionId)?.tabId)
    : target.tabId ? selected.tabs.find(tab => tab.tabId === target.tabId) : undefined
  if (!tab && selected.zones.length !== 1) reject('SPACE_ZONE_REQUIRED', 'Choose one exact Zone.', selected.zones.map(zone => ({ zoneId: zone.zoneId })))
  const zoneId = tab?.zoneId ?? selected.zones[0]?.zoneId ?? null
  const zone = selected.zones.find(zone => zone.zoneId === zoneId)
  const members = selected.bindings.filter(binding => binding.zoneId === zoneId)
  if (!target.spaceId && members.length > 1) reject('SPACE_LOCATION_REQUIRED', 'Choose the exact Space reference.', members)
  const spaceId = projected ? null : target.spaceId ?? members[0]?.spaceId ?? null
  const workspaceId = target.displayWorkspaceId ?? zone?.workspaceId ?? tab?.workspaceId
  if (!workspaceId) reject('SPACE_RESOURCE_UNKNOWN', 'The original entity context is not currently confirmed.')
  const layout = state.layouts[workspaceId]
  const origin = zoneId ? state.spaceZoneBindings?.[zoneId] : undefined
  const base = { spaceId, zoneId, workspaceId, topicId: (origin?.workspaceId === zone?.workspaceId ? origin?.topicId : undefined)
    ?? selected.spaces.find(space => space.spaceId === spaceId)?.topicId ?? null }
  let selectedTab = tab
  if (!selectedTab) {
    const group = layout?.groups.find(group => group.id === (target.groupId ?? layout.activeGroupId))
    selectedTab = selected.tabs.find(tab => tab.tabId === group?.activeTabId)
    if (!selectedTab && selected.tabs.length === 1) selectedTab = selected.tabs[0]
    // An explicit Zone can be opened without choosing one of its child Tabs.
    if (!selectedTab && target.zoneId && !target.tabId && !target.regionId && !target.groupId) return { ...base, tabId: null, groupId: null, regionId: null }
    if (!selectedTab && selected.tabs.length > 1) reject('SPACE_TAB_REQUIRED', 'Choose one exact Tab.', selected.tabs.map(tab => ({ tabId: tab.tabId })))
  }
  if (!selectedTab) return { ...base, tabId: null, groupId: null, regionId: null }
  const regionId = target.regionId ?? state.tabs[selectedTab.tabId]?.layout.activeRegionId
  const candidates = selected.locations.filter(location => location.tabId === selectedTab!.tabId && location.regionId === regionId &&
    location.spaceId === spaceId && (!target.groupId || location.groupId === target.groupId) &&
    (!target.displayWorkspaceId || location.displayWorkspaceId === target.displayWorkspaceId))
  if (candidates.length !== 1) reject('SPACE_LOCATION_REQUIRED', 'Choose the exact display Workspace and Group.', candidates.map(location => ({
    ...(location.spaceId ? { spaceId: location.spaceId } : {}), ...(location.zoneId ? { zoneId: location.zoneId } : {}),
    tabId: location.tabId, regionId: location.regionId, displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId })))
  const location = candidates[0]!
  const address = { workspaceId: location.displayWorkspaceId, tabId: location.tabId, groupId: location.groupId, regionId: location.regionId }
  return projectedOccurrence(state, address) ?? { ...base, ...address }
}

export function desktopSelection(state: DesktopSelectionState & Partial<Pick<SpatialWorkbench, 'spaceZoneBindings'>> & { focusView: 'list' | 'map' }, catalog: AgentMuxSpaceCatalog, includeSurvey = false): AgentMuxDesktopSelection {
  let space = state.workbenchSpaceSelection?.workspaceId === state.activeWorkspaceId ? state.workbenchSpaceSelection : null
  if (!space && state.activeWorkspaceId) {
    const layout = state.layouts[state.activeWorkspaceId]
    const group = layout?.groups.find(group => group.id === layout.activeGroupId)
    const tab = group?.activeTabId ? catalog.tabs.find(tab => tab.tabId === group.activeTabId) : undefined
    if (tab && group) {
      const members = catalog.bindings.filter(binding => binding.zoneId === tab.zoneId)
      const binding = tab.zoneId ? state.spaceZoneBindings?.[tab.zoneId] : undefined
      const original = boundTopicOwner(binding) ?? state.tabs[tab.tabId]?.space?.spaceId
      const spaceId = members.some(binding => binding.spaceId === original) ? original! : members.length === 1 ? members[0]!.spaceId : null
      space = { spaceId, zoneId: tab.zoneId, workspaceId: state.activeWorkspaceId, tabId: tab.tabId, groupId: group.id,
        regionId: state.tabs[tab.tabId]?.layout.activeRegionId ?? null, topicId: binding?.topicId ?? catalog.spaces.find(space => space.spaceId === spaceId)?.topicId ?? null }
    }
  }
  if (space?.sourceRuntimeId) {
    const { sourceRuntimeId: _privateRuntime, ...ordinary } = space
    space = ordinary
  }
  return { surface: desktopSurface[state.mainSurface], mainSurface: state.mainSurface, focusView: state.mainSurface === 'agents' ? state.focusView : null, space, goalId: state.selectedDemandId,
    ...(state.mainSurface === 'survey' || includeSurvey ? { survey: surveySelectionPresentation(state.surveyZoneSelection ?? null) } : {}) }
}

/** A confirmed user close follows only a confirmed member of this exact Zone.
 * Missing Runtime/discovery snapshots never invoke this topology owner. */
export function desktopSpaceSelectionAfterClose(choice: AgentMuxDesktopSpaceSelection | null,
  topology: Pick<DesktopSelectionState, 'tabs' | 'layouts'>,
  closed: { workspaceId: string; tabId: string; groupId?: string; regionId?: string }): AgentMuxDesktopSpaceSelection | null {
  if (!choice || choice.tabId !== closed.tabId ||
    (closed.regionId && choice.regionId !== closed.regionId)) return choice
  const layout = topology.layouts[choice.workspaceId]
  const previousGroup = layout?.groups.find(group => group.id === choice.groupId)
  const previousTab = choice.tabId ? topology.tabs[choice.tabId] : undefined
  if (previousGroup?.tabOrder.includes(choice.tabId!) && previousTab &&
    (!choice.regionId || previousTab.regions[choice.regionId])) return choice
  const parent = { ...choice, tabId: null, groupId: null, regionId: null }
  // Region/entity removal applies to every display occurrence. A placement close
  // only affects its addressed Group; another surviving display keeps its choice.
  if (!closed.regionId && previousTab && (choice.workspaceId !== closed.workspaceId ||
    (closed.groupId && choice.groupId !== closed.groupId))) return choice
  const successor = closed.regionId && previousGroup?.tabOrder.includes(choice.tabId!)
    ? previousTab
    : previousGroup?.activeTabId ? topology.tabs[previousGroup.activeTabId] : undefined
  if (!previousGroup || !successor || (successor.id !== choice.tabId &&
    (!choice.zoneId || successor.space?.zoneId !== choice.zoneId))) return parent
  const regionId = successor.layout.activeRegionId
  if (!successor.regions[regionId]) return parent
  return { ...choice, tabId: successor.id, groupId: previousGroup.id, regionId }
}

/** Missing discovery/Runtime snapshots retain this exact durable choice; they never select a peer. */
export function restoreWorkbenchSpaceSelection(value: unknown, mountedSpaceInputs?: unknown): WorkbenchSpaceSelection | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const source = value as Record<string, unknown>
  if (Object.keys(source).some(key => !['spaceId', 'zoneId', 'workspaceId', 'tabId', 'groupId', 'regionId', 'topicId', 'sourceRuntimeId'].includes(key))) return null
  if (typeof source.workspaceId !== 'string' || !source.workspaceId) return null
  if (source.sourceRuntimeId !== undefined && (typeof source.sourceRuntimeId !== 'string' || !source.sourceRuntimeId)) return null
  for (const key of ['spaceId', 'zoneId']) if (source[key] !== null && (typeof source[key] !== 'string' || !source[key])) return null
  for (const key of ['tabId', 'groupId', 'regionId', 'topicId']) if (source[key] !== null && (typeof source[key] !== 'string' || !source[key])) return null
  if ((source.tabId === null) !== (source.groupId === null) || (source.regionId !== null && source.tabId === null)) return null
  const choice = source as AgentMuxDesktopSpaceSelection
  if (isOriginalSourceWorkspaceProjection(choice.workspaceId) && (!choice.zoneId || !choice.spaceId || !source.sourceRuntimeId)) {
    const entry = originalSourceEntryForSelection({ workbenchSpaceSelection: choice, mountedSpaceInputs })
    if (entry) return { ...choice, sourceRuntimeId: entry.target.reference.runtimeId,
      spaceId: entry.target.reference.spaceId, zoneId: entry.target.zoneId }
  }
  return choice
}
