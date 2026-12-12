import type { AgentMuxSpaceCatalog } from '@agentmux/core'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { AppConfig } from '../../../shared/contracts'
import { groupIds, type WorkspaceLayout } from '@agentmux/layout'
import { dequal } from 'dequal'
import type { WorkbenchTabDetail } from '../components/WorkbenchTopology'
import { sameAgentControl } from './agent-menu-target'
import type { FocusContext, FocusProjection } from './focus-context'
import { topicTabRegionCells } from './scratch-topic-layout'
import { tabDisplayName, type WorkbenchNavigationTab, type WorkbenchNavigationTabs } from './workbench-tabs'

export const focusContextIdentityKey = (hostId: string, sessionId: string) => JSON.stringify([hostId, sessionId])
type RegionReference = { tabId: string; regionId: string; agentSessionId: string; expectedRunId?: string }
export type FocusRegionExecution = (reference: RegionReference) => { hostId: string } | null
type Position = { tab: WorkbenchNavigationTab; regionIds: Set<string>; locationLabel?: string }
export type FocusContextOccurrence = {
  /** Business membership comes from the original Zone/Space, never from a display name. */
  source: { spaceId: string | null; zoneId: string | null; workspaceId: string; hostId: string | null;
    /** Existing Core resource facts survive a missing client registration. */
    resource?: AppConfig['workspaces'][number] }
  display: { workspaceId: string; hostId: string | null; groupId: string; tabId: string; regionId: string }
}
export type FocusPlacement = {
  /** Original business resources, independently of private display occurrences. */
  resources?: readonly FocusProjectResource[]
  objects?: readonly FocusSourceObject[]
  sourceIssue?: string
  occurrenceCount: number
  locations: { status: 'confirmed' | 'unconfirmed'; occurrences: readonly FocusContextOccurrence[] }
}
export type FocusContextIdentity = FocusPlacement & { tabs: readonly WorkbenchTabDetail[] }
export type FocusCardLookup = Pick<ReadonlyMap<string, FocusContextIdentity>, 'get'>
type FocusIndex = FocusCardLookup & { placements: ReadonlyMap<string, FocusPlacement> }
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
const allRows = (source: FocusRows) => 'contexts' in source
  ? source.coordinationContexts.length ? [...source.contexts, ...source.coordinationContexts] : source.contexts
  : source
function rowAt(source: FocusRows, index: number) {
  if (!('contexts' in source)) return source[index]!
  return source.contexts[index] ?? source.coordinationContexts[index - source.contexts.length]!
}

function sameRegionCandidate(before: FocusContext, next: FocusContext) {
  return before.kind === next.kind && before.id === next.id && before.hostId === next.hostId &&
    (before.control === next.control || Boolean(before.control && next.control && sameAgentControl(before.control, next.control)))
}

// Do not retain recaps, tool activity or source actions in the preview cache.
function previewFields(row: FocusContext) {
  return [row.name, row.detail, row.state, row.providerId, row.executorId]
}

// A different execution must be qualified against the original Region again.
function rowChange(held: FocusContext, row: FocusContext, displayed: boolean) {
  if (!sameRegionCandidate(held, row)) return 'membership'
  return !displayed || same(previewFields(held), previewFields(row)) ? 'same' : 'preview'
}

function presentationChange(before: FocusRows, next: FocusRows, displayed: ReadonlySet<number>) {
  if (before === next) return 'same'
  if ('contexts' in before && 'contexts' in next && next.replacement?.before.deref() === before) {
    const { group, row } = next.replacement
    const slot = group === 'contexts' ? row : next.contexts.length + row
    return rowChange(before[group][row]!, next[group][row]!, displayed.has(slot))
  }
  const previous = allRows(before), current = allRows(next)
  if (previous.length !== current.length) return 'membership'
  let changed = false
  for (let index = 0; index < current.length; index++) {
    if (current[index] === previous[index]) continue
    const change = rowChange(previous[index]!, current[index]!, displayed.has(index))
    if (change === 'membership') return change
    if (change === 'preview') changed = true
  }
  return changed ? 'preview' : 'same'
}

type PreviousLocations = {
  placements: ReadonlyMap<string, FocusPlacement>
  positions: ReadonlyMap<string, ReadonlyMap<string, Position>>
  displayed: ReadonlySet<number>
}
function indexLocations(catalog: AgentMuxSpaceCatalog, tabs: WorkbenchNavigationTabs, source: FocusRows,
  config: AppConfig | null, layouts: Readonly<Record<string, WorkspaceLayout>>, executionFor: FocusRegionExecution,
  locationsKnown: boolean, originalGraph: AgentMuxSpatialGraph | null | undefined, previous?: PreviousLocations) {
  const contexts = allRows(source)
  const slots = new Map(contexts.map((context, index) => [focusContextIdentityKey(context.hostId, context.id), index]))
  const regions = new Map(catalog.regions.map(region => [JSON.stringify([region.tabId, region.regionId]), region]))
  const slotsByTab = new Map<string, Map<string, number>>(), unconfirmed = new Set<string>()
  const displayed = new Set<number>()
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
  let samePreviews = true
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
    const tabSlots = slotsByTab.get(location.tabId) ?? new Map<string, number>()
    const slot = slots.get(subject)!
    tabSlots.set(location.regionId, slot)
    slotsByTab.set(location.tabId, tabSlots)
    displayed.add(slot)
    const occurrenceKey = JSON.stringify([location.displayWorkspaceId, location.groupId, location.tabId])
    const layout = layouts[location.displayWorkspaceId], displayName = displayNames.get(location.displayWorkspaceId)
    const order = groupOrders.get(location.displayWorkspaceId) ?? (layout ? groupIds(layout.root) : [])
    groupOrders.set(location.displayWorkspaceId, order)
    const groupIndex = order.indexOf(location.groupId)
    const locationLabel = displayName && groupIndex >= 0 ? `${displayName} · Group ${groupIndex + 1}` : undefined
    const subjectPositions = positions.get(subject) ?? new Map<string, Position>()
    const position = subjectPositions.get(occurrenceKey) ?? { tab: tabs[location.tabId]!, regionIds: new Set<string>(), ...(locationLabel ? { locationLabel } : {}) }
    // The split preview is independent of the active Region. Missing prior positions
    // include ambiguous Agents whose matched cells still appear on a neighbour's card.
    if (samePreviews) {
      const prior = previous?.positions.get(subject)?.get(occurrenceKey)
      const { tab } = position
      samePreviews = !!prior && prior.locationLabel === locationLabel && prior.tab.id === tab.id &&
        prior.tab.name === tab.name && prior.tab.layout.root === tab.layout.root && prior.tab.regions === tab.regions
    }
    position.regionIds.add(location.regionId); subjectPositions.set(occurrenceKey, position); positions.set(subject, subjectPositions)
  }
  const placements = new Map<string, FocusPlacement>()
  // Other Tabs can change the navigation catalog without moving a Session.
  // Compare just the placement being published. Card previews still use the new Tab contents.
  let unchanged = previous?.placements.size === slots.size ? previous.placements : undefined
  function place(subject: string, value: FocusPlacement) {
    if (unchanged && !dequal(unchanged.get(subject), value)) unchanged = undefined
    placements.set(subject, value)
  }
  const folders = boundFolderResources(originalGraph)
  for (const [subject, index] of slots) {
    const confirmed = relations.get(subject)
    if (confirmed && !unconfirmed.has(subject)) {
      place(subject, { occurrenceCount: occurrences.get(subject)!.size, locations: { status: 'confirmed', occurrences: confirmed } })
      continue
    }
    positions.delete(subject)
    const status = locationsKnown && !unconfirmed.has(subject) ? 'confirmed' : 'unconfirmed'
    const held = status === 'unconfirmed' ? previous?.placements.get(subject)?.locations.occurrences ?? NO_OCCURRENCES : NO_OCCURRENCES
    const context = contexts[index]!
    const resources = held.length || context.kind !== 'agent' ? undefined : folders.get(
      focusContextIdentityKey(context.control?.hostId ?? context.hostId, context.control?.agentSessionId ?? context.id))
    place(subject, { occurrenceCount: 0, locations: { status, occurrences: held }, ...(resources ? { resources } : {}) })
  }
  // Losing the final matched cell skips the comparison above even if the Agent stays unconfirmed.
  return { unique: slots.size === contexts.length, placements: unchanged ?? placements, positions, slotsByTab, displayed,
    samePreviews: samePreviews && previous?.displayed.size === displayed.size }
}

function withSources(local: ReadonlyMap<string, FocusPlacement>, sources?: ReadonlyMap<string, FocusContextIdentity>) {
  if (!sources?.size) return local
  const merged = new Map(local)
  for (const [key, identity] of sources) {
    const all = [...(local.get(key)?.locations.occurrences ?? []), ...identity.locations.occurrences]
    const unique = [...new Map(all.map(item => [JSON.stringify(item), item])).values()]
    merged.set(key, { ...identity, occurrenceCount: unique.length || identity.occurrenceCount,
      locations: { status: unique.length ? 'confirmed' : identity.locations.status, occurrences: unique } })
  }
  return merged
}

// Only requested cards materialize previews. Each lookup reads its own immutable
// rows, including split peers. A later observation cannot change an older lookup.
function cardReader(index: ReturnType<typeof indexLocations>) {
  const previews = new Map<string, { fields: readonly unknown[]; value: WorkbenchTabDetail }>()
  const cards = new WeakMap<FocusPlacement, { details: WorkbenchTabDetail[]; value: FocusContextIdentity }>()
  return (placements: ReadonlyMap<string, FocusPlacement>, source: FocusRows, config: AppConfig | null,
    sources?: ReadonlyMap<string, FocusContextIdentity>): FocusIndex => {
    const executors = config?.executors, retainedAvatars = config?.appearance.agentAvatars
    function preview(tab: WorkbenchNavigationTab) {
      const tabId = tab.id
      const cells = topicTabRegionCells(tab)
      const slots = index.slotsByTab.get(tabId)!
      const held = cells.map(cell => {
        const slot = slots.get(cell.regionId)
        return slot === undefined ? undefined : rowAt(source, slot)
      })
      const fields = held.flatMap(row => row ? previewFields(row) : [null])
      const previous = previews.get(tabId)
      if (previous && same(previous.fields, fields)) return previous.value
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
      previews.set(tabId, { fields, value })
      return value
    }
    const resolved = new Map<string, FocusContextIdentity>()
    return { placements, get(subject) {
      const cached = resolved.get(subject)
      if (cached) return cached
      const placement = placements.get(subject)
      if (!placement) return
      const positions = index.positions.get(subject)
      const details = positions ? [...positions.values()].map(position => preview(position.tab)) : []
      const previous = cards.get(placement)
      const value = previous && same(previous.details, details) ? previous.value
        : { ...placement, tabs: positions ? [...positions].map(([occurrenceKey, { regionIds, locationLabel }], i) =>
          ({ ...details[i]!, occurrenceKey, ...(locationLabel ? { locationLabel } : {}), highlightedRegionIds: [...regionIds] }))
          : sources?.get(subject)?.tabs ?? [] }
      cards.set(placement, { details, value })
      resolved.set(subject, value)
      return value
    } }
  }
}

export function createFocusContextIdentitySelector() {
  let held: { inputs: readonly unknown[]; appearance: readonly unknown[]; source: FocusRows; sources: ReadonlyMap<string, FocusContextIdentity> | undefined
    index: ReturnType<typeof indexLocations>; read: ReturnType<typeof cardReader>; result: FocusIndex } | undefined
  return (catalog: AgentMuxSpaceCatalog, tabs: WorkbenchNavigationTabs, source: FocusRows, config: AppConfig | null,
    layouts: Readonly<Record<string, WorkspaceLayout>>, executionFor: FocusRegionExecution, locationsKnown = false,
    originalGraph?: AgentMuxSpatialGraph | null, sources?: ReadonlyMap<string, FocusContextIdentity>): FocusIndex => {
    const inputs = [catalog, tabs, layouts, config?.workspaces, executionFor, locationsKnown, originalGraph]
    const appearance = [config?.executors, config?.appearance.agentAvatars]
    const change = held && same(held.inputs, inputs) && (held.source === source || held.index.unique)
      ? presentationChange(held.source, source, held.index.displayed) : 'membership'
    if (!held || change === 'membership') {
      const index = indexLocations(catalog, tabs, source, config, layouts, executionFor, locationsKnown, originalGraph, held?.index)
      const retained = held?.index.placements === index.placements && held.sources === sources ? held : undefined
      if (retained && index.samePreviews && retained.source === source && same(retained.appearance, appearance)) {
        retained.inputs = inputs
        return retained.result
      }
      const placements = retained?.result.placements ?? withSources(index.placements, sources)
      const read = cardReader(index)
      held = { inputs, appearance, source, sources, index, read, result: read(placements, source, config, sources) }
    } else {
      held.source = source
      if (held.sources !== sources || change === 'preview' || !same(held.appearance, appearance)) {
        const placements = held.sources === sources ? held.result.placements : withSources(held.index.placements, sources)
        if (!same(held.appearance, appearance)) held.read = cardReader(held.index)
        held.appearance = appearance
        held.sources = sources
        held.result = held.read(placements, source, config, sources)
      }
    }
    return held.result
  }
}
