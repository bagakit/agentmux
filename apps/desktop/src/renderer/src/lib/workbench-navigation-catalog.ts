import type { AgentMuxSpaceCatalog } from '@agentmux/core'
import type { ScratchTopicSnapshot } from '@agentmux/host/mote-model'
import { createSpatialSessionSelector, readSpatialSources, spatialCatalog } from './space-agent-control'
import { spatialCategorySeeds } from '../../../shared/space-addresses'
import { navigationSourceTabs, shareNavigationTabAddresses, type WorkbenchNavigationSurface,
  type WorkbenchNavigationTab, type WorkbenchNavigationTabs } from './workbench-tabs'

type Projection = { ids: readonly string[]; tabs: WorkbenchNavigationTabs }
const projections = new WeakMap<WorkbenchNavigationTabs, Projection>()
const tabProjections = new WeakMap<WorkbenchNavigationTab, WorkbenchNavigationTab>()
let previous: Projection = { ids: [], tabs: {} }

function sameNavigationTab(left: WorkbenchNavigationTab, right: WorkbenchNavigationTab): boolean {
  // Conservatively preserve every Tab-level fact, including future fields.
  const keys = Object.keys(left) as (keyof WorkbenchNavigationTab)[]
  if (keys.length !== Object.keys(right).length || keys.some(key => !Object.hasOwn(right, key) || key !== 'regions' && left[key] !== right[key])) return false
  const ids = Object.keys(left.regions)
  const rightIds = Object.keys(right.regions)
  if (ids.length !== rightIds.length) return false
  return ids.every((id, index) => {
    if (rightIds[index] !== id) return false
    const a = left.regions[id]!, b = right.regions[id]
    if (a === b) return true
    // Browser page state has no effect on spatial membership or resource identity.
    // Other surfaces retain their full facts, including phase, file path and executor.
    return a.kind === 'browser' && b?.kind === 'browser' && a.regionId === b.regionId &&
      a.workspaceId === b.workspaceId && a.browserId === b.browserId
  })
}

function projectNavigationTab(tab: WorkbenchNavigationTab, prior: WorkbenchNavigationTab | undefined): WorkbenchNavigationTab {
  if (tab === prior) return tab
  const known = tabProjections.get(tab)
  if (known) return known
  if (prior && sameNavigationTab(prior, tab)) {
    tabProjections.set(tab, prior)
    return prior
  }
  let regions: Record<string, WorkbenchNavigationSurface> | undefined
  for (const [id, surface] of Object.entries(tab.regions)) {
    if (surface.kind !== 'browser') continue
    regions ??= { ...tab.regions }
    const { kind, regionId, workspaceId, browserId } = surface
    regions[id] = { kind, regionId, workspaceId, browserId }
  }
  const value = regions ? { ...tab, regions } : tab
  tabProjections.set(tab, value)
  return value
}

/** The structural projection keeps Browser identity; page readers use the live Tabs. */
export function workbenchNavigationTabs(tabs: WorkbenchNavigationTabs): WorkbenchNavigationTabs {
  const known = projections.get(tabs)
  if (known) return known.tabs
  const ids = Object.keys(tabs)
  const unchanged = ids.length === previous.ids.length && ids.every((id, index) => {
    const prior = previous.tabs[id]
    return id === previous.ids[index] && projectNavigationTab(tabs[id]!, prior) === prior
  })
  const value = unchanged ? previous : { ids, tabs: Object.fromEntries(ids.map(id => [id, projectNavigationTab(tabs[id]!, previous.tabs[id])])) }
  shareNavigationTabAddresses(tabs, value.tabs)
  projections.set(tabs, value)
  if (!unchanged) {
    projections.set(value.tabs, value)
    previous = value
  }
  return value.tabs
}

type SessionFacts = Parameters<typeof spatialCatalog>[0]
type Facts = Omit<SessionFacts, 'sessions'>

export function sameNavigationLayouts(left: Facts['layouts'], right: Facts['layouts']): boolean {
  if (left === right) return true
  const ids = Object.keys(left), otherIds = Object.keys(right)
  if (ids.length !== otherIds.length) return false
  return ids.every((id, index) => {
    if (id !== otherIds[index]) return false
    const a = left[id]!, b = right[id]!
    if (a === b) return true
    const keys = Object.keys(a) as (keyof typeof a)[]
    if (keys.length !== Object.keys(b).length || keys.some(key => !Object.hasOwn(b, key) ||
      key !== 'activeGroupId' && key !== 'groups' && a[key] !== b[key])) return false
    return a.groups.length === b.groups.length && a.groups.every((group, index) => {
      const other = b.groups[index]!
      if (group === other) return true
      const keys = Object.keys(group) as (keyof typeof group)[]
      // Only focus and MRU are absent from the structural graph. Future fields invalidate it.
      return keys.length === Object.keys(other).length && keys.every(key => Object.hasOwn(other, key) &&
        (key === 'activeTabId' || key === 'recentTabIds' || group[key] === other[key]))
    })
  })
}

const NO_TOPICS: readonly ScratchTopicSnapshot[] = []
const NO_CATEGORIES: NonNullable<Facts['topicCategories']> = []
type SourceFacts = Parameters<typeof readSpatialSources>[0]
type CatalogEntry = { inputs: readonly unknown[]; value: AgentMuxSpaceCatalog }
type SourceEntry = {
  inputs: readonly unknown[]
  retained: ReturnType<typeof navigationSourceTabs>
  sources: ReturnType<typeof readSpatialSources>
  catalog?: CatalogEntry
  sessionCatalog?: CatalogEntry
}
const catalogs = new WeakMap<readonly ScratchTopicSnapshot[], SourceEntry>()
let categorySeeds: { bindings: Facts['spaceZoneBindings']; categories: NonNullable<Facts['topicCategories']>; value: ReadonlyMap<string, string | null> } | null = null

function navigationSourceEntry(state: SourceFacts, topics: readonly ScratchTopicSnapshot[]): SourceEntry {
  const categories = state.topicCategories?.length ? state.topicCategories : NO_CATEGORIES
  const inputs = [state.config, state.spaceZoneBindings, categories]
  const known = catalogs.get(topics)
  const retained = navigationSourceTabs(state.tabs, known?.retained)
  if (known && inputs.every((input, index) => input === known.inputs[index]) && known.retained === retained) return known
  if (!categorySeeds || categorySeeds.bindings !== state.spaceZoneBindings || categorySeeds.categories !== categories) {
    categorySeeds = { bindings: state.spaceZoneBindings, categories, value: spatialCategorySeeds(state.spaceZoneBindings, categories) }
  }
  const sources = readSpatialSources(state, topics, categorySeeds.value, retained)
  const entry = { inputs, retained, sources }
  catalogs.set(topics, entry)
  return entry
}

/** Zone consumers use the same original directories and bindings as the full navigation catalog. */
export function workbenchNavigationSources(state: SourceFacts, topics?: readonly ScratchTopicSnapshot[] | null) {
  return navigationSourceEntry(state, topics ?? NO_TOPICS).sources
}

const sessionSelectors = new WeakMap<WorkbenchNavigationTabs, ReturnType<typeof createSpatialSessionSelector>>()

/** The App subscription and a synchronous Focus click compare the same Session facts. */
export function workbenchSessionSelector(tabs: WorkbenchNavigationTabs | null) {
  if (!tabs) return createSpatialSessionSelector(null)
  let select = sessionSelectors.get(tabs)
  if (!select) {
    select = createSpatialSessionSelector(tabs)
    sessionSelectors.set(tabs, select)
  }
  return select
}

/** Structural navigation never borrows an execution identity from the live directory. */
export function workbenchNavigationCatalog(state: Facts, topics?: readonly ScratchTopicSnapshot[] | null): AgentMuxSpaceCatalog {
  return readCatalog(state, topics)
}

export function workbenchSessionCatalog(state: SessionFacts, topics: readonly ScratchTopicSnapshot[] | null): AgentMuxSpaceCatalog {
  return readCatalog(state, topics, state.sessions)
}

function readCatalog(state: Facts, topics: readonly ScratchTopicSnapshot[] | null | undefined, sessions?: SessionFacts['sessions']): AgentMuxSpaceCatalog {
  const topicFacts = topics ?? NO_TOPICS
  const entry = navigationSourceEntry(state, topicFacts)
  const tabs = workbenchNavigationTabs(state.tabs)
  const key = sessions ? 'sessionCatalog' : 'catalog'
  const inputs = [tabs, state.originalSpatialGraph, state.layouts, state.projectGroups, sessions && workbenchSessionSelector(tabs)({ sessions })]
  const known = entry[key]
  if (known && inputs.every((input, index) => input === known.inputs[index] ||
    index === 2 && sameNavigationLayouts(state.layouts, known.inputs[index] as Facts['layouts']))) {
    known.inputs = inputs
    return known.value
  }
  const value = spatialCatalog({ ...state, tabs, sessions: sessions ?? [] }, topicFacts,
    { sources: entry.sources, index: sessions ? 'agents' : 'tabs' })
  entry[key] = { inputs, value }
  return value
}
