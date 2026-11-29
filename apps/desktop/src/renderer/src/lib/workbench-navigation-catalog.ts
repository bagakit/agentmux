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
// Live navigation and a parked view can read different immutable publications
// in the same render. Neither read may replace the other's external-store snapshot.
// Weak keys release a result as soon as any of its owning facts is unreachable.
const absent = {}, unspecified = {}
type NavigationBranch<T> = { next?: WeakMap<object, NavigationBranch<T>>; value?: T }

function navigationMemo<T extends object>() {
  const root: NavigationBranch<T> = {}
  return (facts: readonly (object | null | undefined)[], build: () => T): T => {
    let branch = root
    for (const value of facts) {
      // The Core graph distinguishes an observed absence from a client-only read.
      const fact = value === undefined ? unspecified : value ?? absent
      const children = branch.next ??= new WeakMap<object, NavigationBranch<T>>()
      let child = children.get(fact)
      if (!child) children.set(fact, child = {})
      branch = child
    }
    return branch.value ??= build()
  }
}

const categorySeeds = navigationMemo<ReturnType<typeof spatialCategorySeeds>>()
const sources = navigationMemo<ReturnType<typeof readSpatialSources>>()
const catalogs = navigationMemo<AgentMuxSpaceCatalog>()
const sessionCatalogs = navigationMemo<AgentMuxSpaceCatalog>()

function navigationSources(state: SourceFacts, topics: readonly ScratchTopicSnapshot[], tabs: WorkbenchNavigationTabs) {
  const categories = state.topicCategories?.length ? state.topicCategories : NO_CATEGORIES
  const bindings = state.spaceZoneBindings
  const retained = navigationSourceTabs(tabs)
  return sources([bindings, categories, state.config, topics, retained], () => {
    const seeds = categorySeeds([bindings, categories], () => spatialCategorySeeds(bindings, categories))
    return readSpatialSources(state, topics, seeds, retained)
  })
}

/** Zone consumers use the same original directories and bindings as the full navigation catalog. */
export function workbenchNavigationSources(state: SourceFacts, topics?: readonly ScratchTopicSnapshot[] | null) {
  return navigationSources(state, topics ?? NO_TOPICS, workbenchNavigationTabs(state.tabs))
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

const layoutKeys = new WeakMap<Facts['layouts'], object>()
let lastLayouts: WeakRef<Facts['layouts']> | undefined

function navigationLayoutKey(layouts: Facts['layouts']) {
  const known = layoutKeys.get(layouts)
  if (known) return known
  const prior = lastLayouts?.deref()
  const key = prior && sameNavigationLayouts(layouts, prior) ? layoutKeys.get(prior)! : {}
  layoutKeys.set(layouts, key)
  lastLayouts = new WeakRef(layouts)
  return key
}

function readCatalog(state: Facts, topics: readonly ScratchTopicSnapshot[] | null | undefined, sessions?: SessionFacts['sessions']): AgentMuxSpaceCatalog {
  const topicFacts = topics ?? NO_TOPICS
  const tabs = workbenchNavigationTabs(state.tabs)
  const sources = navigationSources(state, topicFacts, tabs)
  const inputs: (object | null | undefined)[] = [sources, tabs, state.originalSpatialGraph, state.projectGroups, navigationLayoutKey(state.layouts)]
  if (sessions) inputs.push(workbenchSessionSelector(tabs)({ sessions }))
  const read = sessions ? sessionCatalogs : catalogs
  return read(inputs, () => spatialCatalog({ ...state, tabs, sessions: sessions ?? [] }, topicFacts,
    { sources, index: sessions ? 'agents' : 'tabs' }))
}
