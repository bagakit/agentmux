import type { AgentMuxSpaceCatalog } from '@agentmux/core'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { AppConfig } from '../../../shared/contracts'
import { groupIds, type WorkspaceLayout } from '@agentmux/layout'
import type { WorkbenchTabDetail } from '../components/WorkbenchTopology'
import { sameAgentControl } from './agent-menu-target'
import type { FocusContext, FocusProjection } from './focus-context'
import { topicTabRegionCells } from './scratch-topic-layout'
import { tabDisplayName, type WorkbenchNavigationTabs } from './workbench-tabs'

export const focusContextIdentityKey = (hostId: string, sessionId: string) => JSON.stringify([hostId, sessionId])
type RegionReference = { tabId: string; regionId: string; agentSessionId: string; expectedRunId?: string }
export type FocusRegionExecution = (reference: RegionReference) => { hostId: string } | null
type Cached<T> = { dependencies: readonly unknown[]; value: T }
type Position = { tabId: string; regionIds: Set<string>; locationLabel?: string }
export type FocusContextOccurrence = {
  /** Business membership comes from the original Zone/Space, never from a display name. */
  source: { spaceId: string | null; zoneId: string | null; workspaceId: string; hostId: string | null;
    /** Existing Core resource facts survive a missing client registration. */
    resource?: AppConfig['workspaces'][number] }
  display: { workspaceId: string; hostId: string | null; groupId: string; tabId: string; regionId: string }
}
export type FocusContextIdentity = {
  /** Original business resources, independently of private display occurrences. */
  resources?: readonly FocusProjectResource[]
  objects?: readonly FocusSourceObject[]
  sourceIssue?: string
  tabs: readonly WorkbenchTabDetail[]; occurrenceCount: number
  locations: { status: 'confirmed' | 'unconfirmed'; occurrences: readonly FocusContextOccurrence[] }
}
export type FocusSourceObject = { id: string; kind: 'topic' | 'mote'; name: string; hostId: string; workspaceId: string; path: string; topicId: string }
const NO_OCCURRENCES: readonly FocusContextOccurrence[] = []
const same = (left: readonly unknown[], right: readonly unknown[]) => left.length === right.length && left.every((value, index) => value === right[index])

export type FocusProjectResource = AppConfig['workspaces'][number] & {
  originalSpaceId?: string
  /** Source hosts are scoped to their Runtime. Only this observer-side device can supply a badge. */
  sourceDeviceId?: string | null
}
const NO_RESOURCES = new Map<string, FocusProjectResource[]>()
const boundResources = new WeakMap<AgentMuxSpatialGraph, Map<string, FocusProjectResource[]>>()

/** Folder membership in the original Core survives an empty window layout. */
function boundFolderResources(graph: AgentMuxSpatialGraph | null | undefined): Map<string, FocusProjectResource[]> {
  if (!graph) return NO_RESOURCES
  const cached = boundResources.get(graph)
  if (cached) return cached
  const resources = new Map<string, FocusProjectResource[]>()
  const tabs = new Map(graph.tabs.map(tab => [tab.tabId, tab]))
  const zones = new Map(graph.zones.map(zone => [zone.zoneId, zone]))
  const spaces = new Map(graph.spaces.map(space => [space.spaceId, space]))
  const byZone = new Map<string, FocusProjectResource[]>()
  for (const binding of graph.bindings) {
    const space = spaces.get(binding.spaceId), zone = zones.get(binding.zoneId)
    if (space?.kind !== 'folder' || !zone?.directoryPath || !zone.hostId || space.hostId !== zone.hostId || zone.issue || space.issue) continue
    const resource: FocusProjectResource = { originalSpaceId: space.spaceId, id: zone.workspaceId, hostId: zone.hostId, path: zone.directoryPath, name: space.name,
      kind: zone.kind === 'worktree' ? 'worktree' : 'folder',
      ...(space.directoryPath !== zone.directoryPath ? { repoPath: space.directoryPath } : {}), ...(zone.branch ? { branch: zone.branch } : {}) }
    const items = byZone.get(zone.zoneId) ?? []
    items.push(resource); byZone.set(zone.zoneId, items)
  }
  for (const region of graph.regions) {
    if (region.kind !== 'agent' || !region.agentSessionId || !region.execution) continue
    const tab = tabs.get(region.tabId)
    if (!tab?.zoneId) continue
    const original = byZone.get(tab.zoneId)
    if (!original?.length || original[0]!.id !== tab.workspaceId) continue
    const key = focusContextIdentityKey(region.execution.hostId, region.agentSessionId), items = resources.get(key) ?? []
    items.push(...original); resources.set(key, items)
  }
  boundResources.set(graph, resources)
  return resources
}

/** Agent Regions carry the canonical SID. A Terminal can only prove the exact Run. */
export function matchesFocusRegion(candidate: Pick<FocusContext, 'id' | 'hostId' | 'kind' | 'control'>,
  reference: Pick<RegionReference, 'tabId' | 'regionId'>, executionFor: FocusRegionExecution): boolean {
  const { control } = candidate
  return candidate.kind === 'agent' && (!control || control.hostId === candidate.hostId) &&
    executionFor({ tabId: reference.tabId, regionId: reference.regionId, agentSessionId: control?.agentSessionId ?? candidate.id,
      ...(control ? { expectedRunId: control.run.runId } : {}) })?.hostId === candidate.hostId
}

/** Presentation IDs locate candidates; only the original execution owner qualifies one. */
export function focusContextAtRegion(candidates: readonly FocusContext[], reference: Pick<RegionReference, 'tabId' | 'regionId'>,
  executionFor: FocusRegionExecution): FocusContext | null {
  const matches = candidates.filter(candidate => matchesFocusRegion(candidate, reference, executionFor))
  return matches.length === 1 ? matches[0]! : null
}

type FocusRows = readonly FocusContext[] | FocusProjection
const allRows = (source: FocusRows) => 'contexts' in source ? [...source.contexts, ...source.coordinationContexts] : source

function sameRegionCandidate(before: FocusContext, next: FocusContext) {
  return before.kind === next.kind && before.id === next.id && before.hostId === next.hostId &&
    (before.control === next.control || Boolean(before.control && next.control && sameAgentControl(before.control, next.control)))
}

/** Return only the changed presentations when the original Region candidates are still identical. */
function presentationChanges(before: FocusRows, next: FocusRows): FocusContext[] | undefined {
  if (before === next) return []
  if ('contexts' in before && 'contexts' in next && next.replacement?.before.deref() === before) {
    const { group, row } = next.replacement
    const changed = next[group][row]!
    return sameRegionCandidate(before[group][row]!, changed) ? [changed] : undefined
  }
  // Other surfaces supply plain arrays. Skipped observations also need a full comparison.
  const previous = allRows(before), current = allRows(next)
  if (previous.length !== current.length) return
  const updates: FocusContext[] = []
  for (let index = 0; index < current.length; index++) {
    const row = current[index]!, held = previous[index]!
    if (row === held) continue
    if (!sameRegionCandidate(held, row)) return
    updates.push(row)
  }
  return updates
}

/**
 * One bounded projection at the Focus surface, using existing membership and Core
 * execution identities. Missing facts only omit the optional position decoration;
 * they never change the original card, navigation or Session capability.
 */
export function createFocusContextIdentitySelector() {
  let tabCache = new Map<string, Cached<WorkbenchTabDetail>>()
  let subjectCache = new Map<string, Cached<FocusContextIdentity>>()
  let previousResult = new Map<string, FocusContextIdentity>()
  let appearance: readonly unknown[] = []
  let locationCache: { inputs: readonly unknown[]; positions: Map<string, Map<string, Position>>;
    source: FocusRows; contextsByKey: Map<string, FocusContext>; unique: boolean;
    occurrences: Map<string, Set<string>>; relations: Map<string, FocusContextOccurrence[]>;
    subjectsByRegion: Map<string, string>; unconfirmed: Set<string>; resources: ReturnType<typeof boundFolderResources> } | undefined
  return (catalog: AgentMuxSpaceCatalog, tabs: WorkbenchNavigationTabs,
    source: FocusRows, config: AppConfig | null, layouts: Readonly<Record<string, WorkspaceLayout>>,
    executionFor: FocusRegionExecution, locationsKnown = false, originalGraph?: AgentMuxSpatialGraph | null): ReadonlyMap<string, FocusContextIdentity> => {
    const executors = config?.executors, retainedAvatars = config?.appearance.agentAvatars
    const inputs = [catalog, tabs, layouts, config?.workspaces, executionFor, locationsKnown, originalGraph]
    const updates = locationCache?.unique && same(locationCache.inputs, inputs) ? presentationChanges(locationCache.source, source) : undefined
    const changedSubjects = new Set<string>()
    if (locationCache && updates) {
      for (const row of updates) {
        const key = focusContextIdentityKey(row.hostId, row.id)
        const held = locationCache.contextsByKey.get(key)!
        locationCache.contextsByKey.set(key, row)
        // Only the title, activity and avatar enter the Tab details below.
        if (held.name === row.name && held.detail === row.detail && held.state === row.state &&
          held.providerId === row.providerId && held.executorId === row.executorId) continue
        changedSubjects.add(key)
      }
      locationCache.source = source
    } else {
      const contexts = allRows(source)
      const contextsByKey = new Map(contexts.map(context => [focusContextIdentityKey(context.hostId, context.id), context]))
      const regions = new Map(catalog.regions.map(region => [JSON.stringify([region.tabId, region.regionId]), region]))
      const subjectsByRegion = new Map<string, string>(), unconfirmed = new Set<string>()
      const contextsById = new Map<string, FocusContext[]>()
      for (const context of contexts) contextsById.set(context.id, [...(contextsById.get(context.id) ?? []), context])
      const positions = new Map<string, Map<string, Position>>()
      const occurrences = new Map<string, Set<string>>()
      const relations = new Map<string, FocusContextOccurrence[]>()
      const zones = new Map(catalog.zones.map(zone => [zone.zoneId, zone]))
      const spaces = new Map(catalog.spaces.map(space => [space.spaceId, space]))
      const workspaces = new Map(config?.workspaces.map(workspace => [workspace.id, workspace]))
      const displayNames = new Map(config?.workspaces.map(workspace => [workspace.id, workspace.name]))
      const groupOrders = new Map<string, string[]>()
      // Locations prove actual membership. A retained, detached Tab object is not a position.
      for (const location of catalog.locations) {
        const key = JSON.stringify([location.tabId, location.regionId])
        const fact = regions.get(key), surface = tabs[location.tabId]?.regions[location.regionId]
        if (!fact || !surface || fact.kind !== surface.kind || (surface.kind !== 'agent' && surface.kind !== 'terminal')) continue
        const candidates = contextsById.get(surface.sessionId) ?? []
        const context = focusContextAtRegion(candidates, { tabId: location.tabId, regionId: location.regionId }, executionFor)
        if (!context) { for (const candidate of candidates) unconfirmed.add(focusContextIdentityKey(candidate.hostId, candidate.id)); continue }
        const subject = focusContextIdentityKey(context.hostId, surface.sessionId)
        const originalOccurrences = occurrences.get(subject) ?? new Set<string>()
        originalOccurrences.add(JSON.stringify([location.displayWorkspaceId, location.groupId, location.tabId, location.regionId]))
        occurrences.set(subject, originalOccurrences)
        const held = relations.get(subject) ?? []
        const zone = location.zoneId ? zones.get(location.zoneId) : undefined, space = location.spaceId ? spaces.get(location.spaceId) : undefined
        const resource = zone?.directoryPath && zone.hostId && !zone.issue && space?.kind === 'folder' && space.hostId === zone.hostId
          ? { id: zone.workspaceId, hostId: zone.hostId, path: zone.directoryPath, name: space.name, kind: 'folder' as const,
            ...(space.directoryPath && space.directoryPath !== zone.directoryPath ? { repoPath: space.directoryPath } : {}),
            ...(zone.branch ? { branch: zone.branch } : {}) } : undefined
        held.push({ source: { spaceId: location.spaceId, zoneId: location.zoneId,
          workspaceId: location.workspaceId, hostId: zone?.hostId ?? null, ...(resource ? { resource } : {}) },
          display: { workspaceId: location.displayWorkspaceId, hostId: workspaces.get(location.displayWorkspaceId)?.hostId
            ?? (location.displayWorkspaceId === location.workspaceId ? zone?.hostId : null) ?? null,
            groupId: location.groupId, tabId: location.tabId, regionId: location.regionId } })
        relations.set(subject, held)
        subjectsByRegion.set(key, subject)
        const occurrenceKey = JSON.stringify([location.displayWorkspaceId, location.groupId, location.tabId])
        const layout = layouts[location.displayWorkspaceId], displayName = displayNames.get(location.displayWorkspaceId)
        const order = groupOrders.get(location.displayWorkspaceId) ?? (layout ? groupIds(layout.root) : [])
        groupOrders.set(location.displayWorkspaceId, order)
        const groupIndex = order.indexOf(location.groupId)
        const locationLabel = displayName && groupIndex >= 0 ? `${displayName} · Group ${groupIndex + 1}` : undefined
        const subjectPositions = positions.get(subject) ?? new Map<string, Position>()
        const position = subjectPositions.get(occurrenceKey) ?? { tabId: location.tabId, regionIds: new Set<string>(), ...(locationLabel ? { locationLabel } : {}) }
        position.regionIds.add(location.regionId); subjectPositions.set(occurrenceKey, position); positions.set(subject, subjectPositions)
      }
      locationCache = { inputs, source, contextsByKey, unique: contextsByKey.size === contexts.length,
        positions, occurrences, relations, subjectsByRegion, unconfirmed, resources: boundFolderResources(originalGraph) }
    }
    const { positions, occurrences, relations, subjectsByRegion, unconfirmed, contextsByKey } = locationCache
    const nextAppearance = [executors, retainedAvatars]
    const partial = updates && same(appearance, nextAppearance)
    appearance = nextAppearance
    if (partial && !changedSubjects.size) return previousResult
    const nextTabs = partial ? tabCache : new Map<string, Cached<WorkbenchTabDetail>>()
    const tabIds = new Set<string>(), affected = new Set<string>()
    for (const subject of partial ? changedSubjects : positions.keys()) {
      for (const { tabId } of positions.get(subject)?.values() ?? []) tabIds.add(tabId)
    }
    for (const tabId of tabIds) {
      const tab = tabs[tabId]!
      const cells = topicTabRegionCells(tab)
      const held = cells.map(cell => {
        const subject = subjectsByRegion.get(JSON.stringify([tabId, cell.regionId]))
        if (!subject) return undefined
        // Every card sharing this Tab displays the same live Region details.
        if (partial) affected.add(subject)
        return contextsByKey.get(subject)
      })
      const dependencies = [tab, executors, retainedAvatars, ...held], previous = tabCache.get(tabId)
      if (previous && same(previous.dependencies, dependencies)) { nextTabs.set(tabId, previous); continue }
      const details = cells.map((cell, index) => {
        const context = held[index], executor = context?.executorId ? executors?.[context.executorId] : undefined
        const labels = { agent: 'Agent', terminal: 'Terminal', browser: 'Browser', file: 'File', git: 'Git history', 'git-diff': 'Git diff', launcher: 'Launcher' }
        const executorLabel = context ? executor?.label ?? context.executorId ?? 'Agent' : labels[cell.surfaceKind ?? 'launcher']
        return { ...cell, executorLabel, activity: context?.detail ?? 'No recent activity',
          ...(context?.providerId ? { agent: { sessionId: context.id, providerId: context.providerId,
            executorId: context.executorId, appearance: executor?.avatar ?? (context.executorId ? retainedAvatars?.[context.executorId] : undefined), state: context.state, label: context.name } } : {}) }
      })
      const value: WorkbenchTabDetail = { tabId, active: false, regions: details,
        title: tabDisplayName({ tab, fallback: 'Workbench', agentFactsFor: sessionId => {
          const matches = held.filter(context => context?.id === sessionId)
          const context = matches[0]
          // A naming API accepts SID only. Conflicting Hosts remain unnamed here.
          return context && matches.every(match => match?.hostId === context.hostId)
            ? { userName: context.name, fallbackLabel: context.name, providerLabel: context.executorId ?? context.providerId ?? 'Agent' } : null
        } }) }
      nextTabs.set(tabId, { dependencies, value })
    }
    if (partial && !affected.size) return previousResult
    const nextSubjects = partial ? subjectCache : new Map<string, Cached<FocusContextIdentity>>()
    const result = partial ? new Map(previousResult) : new Map<string, FocusContextIdentity>()
    for (const subject of partial ? affected : positions.keys()) {
      if (unconfirmed.has(subject)) continue
      const subjectPositions = positions.get(subject)!
      const occurrenceCount = occurrences.get(subject)!.size
      const subjectRelations = relations.get(subject)!
      const dependencies = [occurrenceCount, JSON.stringify(subjectRelations), ...[...subjectPositions].flatMap(([occurrenceKey, { tabId, regionIds: ids, locationLabel }]) => [occurrenceKey, locationLabel, nextTabs.get(tabId)!.value, ...ids])]
      const previous = subjectCache.get(subject)
      const value = previous && same(previous.dependencies, dependencies) ? previous.value
        : { tabs: [...subjectPositions].map(([occurrenceKey, { tabId, regionIds: ids, locationLabel }]) => ({ ...nextTabs.get(tabId)!.value, occurrenceKey,
          ...(locationLabel ? { locationLabel } : {}), highlightedRegionIds: [...ids] })), occurrenceCount,
          locations: previous?.value.locations.status === 'confirmed' && previous.value.locations.occurrences === subjectRelations
            ? previous.value.locations : { status: 'confirmed' as const, occurrences: subjectRelations } }
      nextSubjects.set(subject, { dependencies, value }); result.set(subject, value)
    }
    if (partial) {
      previousResult = result
      return result
    }
    for (const [subject, context] of contextsByKey) {
      if (result.has(subject)) continue
      const previous = subjectCache.get(subject)
      const status: FocusContextIdentity['locations']['status'] = locationsKnown && !unconfirmed.has(subject) ? 'confirmed' : 'unconfirmed'
      const held = status === 'unconfirmed' ? previous?.value.locations.occurrences ?? NO_OCCURRENCES : NO_OCCURRENCES
      const resources = held.length || context.kind !== 'agent' ? undefined : locationCache.resources.get(
        focusContextIdentityKey(context.control?.hostId ?? context.hostId, context.control?.agentSessionId ?? context.id))
      const value = previous?.value.occurrenceCount === 0 && previous.value.locations.status === status && previous.value.locations.occurrences === held &&
        previous.value.resources === resources
        ? previous.value : { tabs: [], occurrenceCount: 0, locations: { status, occurrences: held }, ...(resources ? { resources } : {}) }
      nextSubjects.set(subject, { dependencies: [], value }); result.set(subject, value)
    }
    tabCache = nextTabs; subjectCache = nextSubjects
    if (previousResult.size !== result.size || [...result].some(([key, value]) => previousResult.get(key) !== value)) previousResult = result
    return previousResult
  }
}
