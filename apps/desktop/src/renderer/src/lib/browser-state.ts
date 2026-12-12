import type { BrowserControlReceipt, BrowserEvent, BrowserSnapshot } from '../../../shared/contracts'
import { browserViewportsEqual } from '../../../shared/browser-viewport'
import type { WorkspaceLayout } from '@agentmux/layout'
import { dequal } from 'dequal'
import { browserPersistenceFields } from './workbench-persistence'
import {
  removeTabsFromLayouts,
  removeWorkbenchRegion,
  workbenchSurfaces,
  type BrowserWorkbenchSurface,
  type WorkbenchTab
} from './workbench-tabs'

export type BrowserProjectionState = {
  tabs: Record<string, WorkbenchTab>
  layouts: Record<string, WorkspaceLayout>
}

export type BrowserLastSeenFavicon = { url: string; faviconDataUrl: string }

/** A parked page without an icon shows Main's last-seen icon only while it is still at that address. */
export function rememberBrowserFavicons(tabs: Record<string, WorkbenchTab>,
  found: Readonly<Record<string, BrowserLastSeenFavicon>>): Record<string, WorkbenchTab> {
  let next = tabs
  for (const [tabId, tab] of Object.entries(tabs)) {
    let regions = tab.regions
    for (const surface of Object.values(tab.regions)) {
      if (surface.kind !== 'browser' || surface.faviconDataUrl || !(surface.nativeOwnerDeferred || surface.nativeOwnerReleased)) continue
      const memory = Object.hasOwn(found, surface.browserId) ? found[surface.browserId] : undefined
      if (!memory || memory.url !== surface.url) continue
      if (regions === tab.regions) regions = { ...regions }
      regions[surface.regionId] = { ...surface, faviconDataUrl: memory.faviconDataUrl, faviconRemembered: true }
    }
    if (regions === tab.regions) continue
    if (next === tabs) next = { ...tabs }
    next[tabId] = { ...tab, regions }
  }
  return next
}

/** Keep native lifecycle boundaries in order while coalescing only their own snapshot segment. */
export function createBrowserProjectionEventQueue() {
  let events: BrowserEvent[] = []
  const updates = new Map<string, number>()
  return {
    push(event: BrowserEvent): void {
      const id = event.type === 'updated' || event.type === 'native-opened' ? event.browser.id : event.id
      if (event.type === 'updated') {
        const previous = updates.get(id)
        if (previous !== undefined) { events[previous] = event; return }
        updates.set(id, events.length)
      } else updates.delete(id)
      events.push(event)
    },
    drain(): BrowserEvent[] {
      const retained = events
      events = []; updates.clear()
      return retained
    }
  }
}

/** A creation reply can include state measured after its last publication. Only a newer
 * publication from the same owner, or a replacement already observed, supersedes it. */
export function acquiredBrowser(reply: BrowserSnapshot, observed: BrowserSnapshot | undefined): BrowserSnapshot {
  if (!observed || observed.id !== reply.id) return reply
  if (observed.presentationOwnerId !== reply.presentationOwnerId) return observed
  return observed.presentationRevision !== undefined && reply.presentationRevision !== undefined &&
    observed.presentationRevision <= reply.presentationRevision ? reply : observed
}

export function browserOwnerMissing(surface: BrowserWorkbenchSurface): boolean {
  return Boolean(surface.nativeOwnerReleased || surface.nativeOwnerDeferred || surface.nativeOwnerUnavailable)
}

type Tabs = BrowserProjectionState['tabs']
type BrowserIndex = { regions: Map<string, Map<string, string[]>> }
const indexes = new WeakMap<Tabs, BrowserIndex>()

/** Include unplaced Regions and mirrors. Only page updates carry these addresses forward. */
function browserIndex(tabs: Tabs): BrowserIndex {
  const known = indexes.get(tabs)
  if (known) return known
  const regions: BrowserIndex['regions'] = new Map()
  for (const [tabId, tab] of Object.entries(tabs)) {
    for (const surface of Object.values(tab.regions)) {
      if (surface.kind !== 'browser') continue
      const owners = regions.get(surface.browserId) ?? new Map<string, string[]>()
      const ids = owners.get(tabId) ?? []
      ids.push(surface.regionId)
      owners.set(tabId, ids)
      regions.set(surface.browserId, owners)
    }
  }
  const index = { regions }
  indexes.set(tabs, index)
  return index
}

/** Other edits and independent snapshots have no proof of identical persisted Tabs. */
export function samePersistedTabs(left: Tabs, right: Tabs): boolean {
  if (left === right) return true
  const known = indexes.get(left)
  return !!known && known === indexes.get(right)
}

/** All projections of one Browser see the same change without replacing unrelated work. */
function updateBrowser(state: BrowserProjectionState, id: string,
  update: (surface: BrowserWorkbenchSurface) => BrowserWorkbenchSurface): BrowserProjectionState {
  const index = browserIndex(state.tabs)
  const owners = index.regions.get(id)
  if (!owners) return state
  let tabs = state.tabs
  let durableChange = false
  for (const [tabId, ids] of owners) {
    const tab = state.tabs[tabId]!
    let regions = tab.regions
    for (const regionId of ids) {
      const surface = tab.regions[regionId]
      if (surface?.kind !== 'browser' || surface.browserId !== id) continue
      const next = update(surface)
      if (next === surface) continue
      durableChange ||= !dequal(browserPersistenceFields(surface), browserPersistenceFields(next))
      if (regions === tab.regions) regions = { ...regions }
      regions[surface.regionId] = next
    }
    if (regions === tab.regions) continue
    if (tabs === state.tabs) tabs = { ...tabs }
    tabs[tabId] = { ...tab, regions }
  }
  if (tabs === state.tabs) return state
  // Only a durable edit starts a new persistence identity. Both retain the same addresses.
  indexes.set(tabs, durableChange ? { regions: index.regions } : index)
  return { ...state, tabs }
}

function retireFinishedAssociation(surface: BrowserWorkbenchSurface, control: BrowserSnapshot['control']) {
  if (!surface.control?.agent || control?.agent !== null) return surface
  const { agentCreationRequestId: _finished, ...rest } = surface
  return rest
}

/** A control receipt can fill a missing association, but cannot roll back activity at the same revision. */
export function reduceBrowserControl(state: BrowserProjectionState, receipt: BrowserControlReceipt) {
  const control = receipt.control
  if (!control) return state
  return updateBrowser(state, receipt.id, surface => {
    if (surface.navigationId !== receipt.navigationId || browserOwnerMissing(surface)) return surface
    const current = surface.control
    if (current && current.revision > control.revision) return surface
    if (current?.revision === control.revision) {
      if (current.agent !== undefined || control.agent === undefined) return surface
      return { ...surface, control: { ...current, agent: control.agent } }
    }
    return { ...retireFinishedAssociation(surface, control), control }
  })
}

/** IPC clones public values. Only compare recording and task history after the live fields match. */
function samePage(surface: BrowserWorkbenchSurface, browser: BrowserSnapshot, keepIcon: boolean): boolean {
  if (browserOwnerMissing(surface) || surface.objectLink !== browser.objectLink) return false
  const history: (keyof BrowserSnapshot)[] = []
  for (const key of Object.keys(browser) as (keyof BrowserSnapshot)[]) {
    if (key === 'presentationRevision' || key === 'faviconDataUrl' && keepIcon || Object.is(surface[key], browser[key])) continue
    if (key === 'demonstration' || key === 'taskAssets') history.push(key)
    else if (key === 'viewport' ? !browserViewportsEqual(surface.viewport, browser.viewport) : !dequal(surface[key], browser[key])) return false
  }
  return history.every(key => dequal(surface[key], browser[key]))
}

function updatePage(surface: BrowserWorkbenchSurface, browser: BrowserSnapshot): BrowserWorkbenchSurface {
  // A parked page keeps the icon last seen at the same address until its own document reports one.
  const remembered = !browser.faviconDataUrl && surface.faviconDataUrl && surface.url === browser.url &&
    (surface.nativeOwnerDeferred || surface.nativeOwnerReleased || surface.faviconRemembered) ? surface.faviconDataUrl : undefined
  if (samePage(surface, browser, !!remembered)) return surface
  const { nativeOwnerUnavailable: _unavailable, nativeOwnerDeferred: _deferred, nativeOwnerReleased: _released,
    restoredViewportUnknown: _unknownViewport, objectLink: _objectLink, faviconRemembered: _remembered, privateSessionEnded,
    ...available } = retireFinishedAssociation(surface, browser.control)
  return { ...available, ...browser, regionId: surface.regionId,
    ...(privateSessionEnded && browser.mode === 'private' && browser.url === 'about:blank' ? { privateSessionEnded } : {}),
    ...(remembered ? { faviconDataUrl: remembered, faviconRemembered: true as const } : {}) }
}

export function reduceBrowserEvent(
  state: BrowserProjectionState,
  event: BrowserEvent,
  restoringNavigationId?: string
): BrowserProjectionState {
  // Native creation is projected by the Store before ordinary Browser updates.
  if (event.type === 'native-opened') return state
  if (event.type === 'released') return updateBrowser(state, event.id, surface =>
    surface.navigationId !== event.navigationId || surface.nativeOwnerReleased
      ? surface : { ...surface, loading: false, nativeOwnerReleased: true })
  if (event.type === 'unavailable') return updateBrowser(state, event.id, surface =>
    surface.nativeOwnerUnavailable && surface.error === event.error
      ? surface : { ...surface, loading: false, error: event.error, nativeOwnerUnavailable: true })
  if (event.type === 'updated') return updateBrowser(state, event.browser.id, surface => {
    // The Store can already hold a live update before React commits it, even on the same navigation.
    if (restoringNavigationId !== undefined &&
      (surface.navigationId !== restoringNavigationId || !browserOwnerMissing(surface))) return surface
    return updatePage(surface, event.browser)
  })
  let changed = false
  const tabs = { ...state.tabs }
  let layouts = state.layouts
  for (const tab of Object.values(state.tabs)) {
    const regionIds = workbenchSurfaces(tab).flatMap((surface) => (
      surface.kind === 'browser' && surface.browserId === event.id ? [surface.regionId] : []
    ))
    for (const regionId of regionIds) {
      changed = true
      const currentTab = tabs[tab.id]
      if (!currentTab) continue
      const nextTab = removeWorkbenchRegion(currentTab, regionId)
      if (nextTab) {
        tabs[tab.id] = nextTab
        continue
      }
      delete tabs[tab.id]
      layouts = removeTabsFromLayouts(layouts, [tab.id])
    }
  }
  if (!changed) return state
  return {
    tabs,
    layouts
  }
}
