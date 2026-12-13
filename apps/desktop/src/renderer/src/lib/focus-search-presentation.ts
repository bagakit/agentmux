import type { AgentMuxSpaceCatalog } from '@agentmux/core'
import { groupIds } from '@agentmux/layout'
import type { AppState } from '../store'
import type { AgentFocusHistoryEntry } from './agent-focus'
import type { FocusContext } from './focus-context'
import { focusContextIdentityKey } from './focus-context-identity'
import { focusSearchContextKey, type FocusSearchLocation, type searchFocus } from './focus-search'
import type { workbenchNavigationTabs } from './workbench-navigation-catalog'

export type FocusSearchResult = ReturnType<typeof searchFocus>
export type FocusSearchPlaces = Pick<AppState, 'config' | 'layouts'> & {
  tabs: ReturnType<typeof workbenchNavigationTabs>
  catalog: AgentMuxSpaceCatalog | null
  rows: readonly FocusContext[]
}

/** Known identity equality only demotes a display fallback; it never changes matching. */
export const focusSearchResultName = (name: string | undefined, ids: readonly (string | null)[]) => name?.trim() && !ids.includes(name) ? name : undefined

export function compareFocusSearchTier(result: FocusSearchResult | null, a: FocusContext, b: FocusContext) {
  if (!result) return 0
  const left = result.sessionMatches[focusSearchContextKey(a.hostId, a.id, a.kind)]?.tier ?? 5
  const right = result.sessionMatches[focusSearchContextKey(b.hostId, b.id, b.kind)]?.tier ?? 5
  return left - right
}

export function focusHistorySourceNames(history: readonly AgentFocusHistoryEntry[]) {
  const names = new Map<string, string>()
  for (const { identity, sessionId } of history) if (identity?.kind === 'agent') {
    const key = focusContextIdentityKey(identity.hostId, sessionId)
    const name = focusSearchResultName(identity.name, [sessionId])
    if (name && !names.has(key)) names.set(key, name)
  }
  return names
}

export function groupFocusSearchLocations(locations: readonly FocusSearchLocation[], groupKeyFor: (location: FocusSearchLocation) => string | null) {
  const groups: { key: string | null; items: FocusSearchLocation[] }[] = []
  const byKey = new Map<string, { key: string; items: FocusSearchLocation[] }>()
  for (const location of locations) {
    const key = groupKeyFor(location)
    if (!key) { groups.push({ key: null, items: [location] }); continue }
    const existing = byKey.get(key)
    if (existing) { existing.items.push(location); continue }
    const bucket = { key, items: [location] }
    byKey.set(key, bucket)
    groups.push(bucket)
  }
  return groups
}

function namesByZone(catalog: AgentMuxSpaceCatalog) {
  const spaces = new Map(catalog.spaces.map(space => [space.spaceId, space]))
  const byZone = new Map<string, AgentMuxSpaceCatalog['spaces'][number][]>()
  for (const { spaceId, zoneId } of catalog.bindings) {
    const space = spaces.get(spaceId)
    if (!space) continue
    const bound = byZone.get(zoneId) ?? []
    bound.push(space)
    byZone.set(zoneId, bound)
  }
  return new Map([...byZone].map(([id, bound]) => {
    const named = bound.filter(space => (space.kind === 'mote' || space.kind === 'topic') && space.name.trim())
    return [id, { topic: named.length === 1 ? named[0]!.name.trim() : undefined, fallback: bound.length === 1 ? bound[0]!.name.trim() : undefined }]
  }))
}

/** Prepare one ordered set of exact locations for the visible rows and keyboard.
 * A location may lack a confirmed Host. A bare Session ID cannot join groups. */
export function focusSearchLocations(result: FocusSearchResult, { config, layouts, tabs, rows, catalog }: FocusSearchPlaces) {
  if (!catalog) return null
  const names = new Map(rows.map(row => [focusSearchContextKey(row.hostId, row.id, row.kind), row.name]))
  const regions = new Map(catalog.regions.map(region => [JSON.stringify([region.tabId, region.regionId]), region]))
  const byTab = new Map(catalog.tabs.map(tab => [tab.tabId, tab]))
  const zones = new Map(catalog.zones.map(zone => [zone.zoneId, zone]))
  const hosts = new Map(config?.hosts.map(host => [host.id, host.label]))
  const workspaceNames = new Map(config?.workspaces.map(item => [JSON.stringify([item.hostId, item.id]), item.name]))
  const placeNames = namesByZone(catalog)
  const workspaceGroups = new Map<string, Map<string, number>>()
  const labels = new Map<string, { name: string | undefined; description: string }>()
  const groups = groupFocusSearchLocations(result.locations, location => {
    const ref = location.reference, region = regions.get(JSON.stringify([ref.tabId, ref.regionId]))
    const zoneId = byTab.get(ref.tabId)?.zoneId, zone = zoneId ? zones.get(zoneId) : undefined
    const hostId = region?.execution?.hostId ?? zone?.hostId
    const workspace = workspaceNames.get(JSON.stringify([hostId, ref.displayWorkspaceId]))
    const layout = layouts[ref.displayWorkspaceId]
    if (layout && !workspaceGroups.has(ref.displayWorkspaceId)) {
      workspaceGroups.set(ref.displayWorkspaceId, new Map(groupIds(layout.root).map((id, index) => [id, index + 1])))
    }
    const group = workspaceGroups.get(ref.displayWorkspaceId)?.get(ref.groupId)
    const zoneNames = zone ? placeNames.get(zone.zoneId) : undefined
    const place = zoneNames?.topic ?? workspace ?? (zoneNames?.fallback || 'Original workspace')
    const host = hostId ? hosts.get(hostId) ?? hostId : 'Host unconfirmed'
    const name = hostId && location.sessionId && (location.kind === 'agent' || location.kind === 'terminal')
      ? names.get(focusSearchContextKey(hostId, location.sessionId, location.kind))
      : location.kind === 'file' ? region?.file?.zoneRelativePath || undefined : undefined
    const ids = [ref.regionId, ref.tabId, location.sessionId]
    labels.set(location.address, {
      name: focusSearchResultName(name, ids) ?? focusSearchResultName(tabs[ref.tabId]?.name, ids),
      description: `${place} · ${host} · ${group ? `Group ${group}` : 'Group unconfirmed'}`,
    })
    return hostId && location.kind === 'agent' && location.sessionId ? focusContextIdentityKey(hostId, location.sessionId) : null
  })
  return {
    groups,
    nameLocation: (location: FocusSearchLocation) => labels.get(location.address)?.name,
    describeLocation: (location: FocusSearchLocation) => labels.get(location.address)?.description ?? 'Original location',
    nameUnplaced(object: FocusSearchResult['unplaced'][number]) {
      const zone = object.kind === 'zone' ? zones.get(object.id) : undefined
      return zone?.branch ?? (zone && workspaceNames.get(JSON.stringify([zone.hostId, zone.workspaceId])))
    },
  }
}
