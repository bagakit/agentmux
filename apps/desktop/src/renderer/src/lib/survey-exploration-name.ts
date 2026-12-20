import type { AgentMuxSpaceCatalog, AgentMuxSurveyOrganization } from '@agentmux/core/control'
import { surveyOrganizationZoneIds } from './survey-list'
import { surveyPageTitle } from './survey-page-labels'
import { regionSurfaceLabel } from './region-display-name'
import { titleWorkbenchSurface, type WorkbenchTab } from './workbench-tabs'

/** Names describe a Survey binding; they never participate in entity addressing. */
export function restoredSurveyExplorationNames(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).flatMap(([zoneId, name]) =>
    zoneId.length > 0 && typeof name === 'string' && name.trim() ? [[zoneId, name.trim()]] : []))
}

export function surveyExplorationName(name: string | undefined, tabs: readonly WorkbenchTab[]): string {
  if (name?.trim()) return name.trim()
  const labels = new Set(tabs.map(tab => {
    const surface = titleWorkbenchSurface(tab)
    if (tab.name?.trim()) return tab.name.trim()
    if (surface.kind === 'browser' && surface.url !== 'about:blank') return surveyPageTitle(surface)
    return surface.kind === 'agent' ? 'Agent' : regionSurfaceLabel(surface, [])
  }).filter(Boolean))
  // A shared confirmed description is usable; distinct members have no authoritative Zone title.
  return labels.size === 1 ? [...labels][0]! : 'Untitled exploration'
}

export function surveyItemLocations(
  organization: AgentMuxSurveyOrganization,
  catalog: AgentMuxSpaceCatalog
) {
  const members = new Map(surveyOrganizationZoneIds(organization).map(zoneId => [zoneId, [] as string[]]))
  if (!members.size) return []
  for (const { zoneId, tabId } of catalog.tabs) {
    if (zoneId !== null) members.get(zoneId)?.push(tabId)
  }
  const knownZones = new Set(catalog.zones.map(zone => zone.zoneId))
  return Array.from(members, ([zoneId, tabIds]) => ({ zoneId, tabIds, known: knownZones.has(zoneId) }))
}

/** Read names from the original Tabs, including current Browser titles. */
export function readSurveyItems(
  locations: ReturnType<typeof surveyItemLocations>,
  tabs: Readonly<Record<string, WorkbenchTab | undefined>>,
  names: Readonly<Record<string, string>>
): NonNullable<AgentMuxSpaceCatalog['survey']>['items'] {
  return locations.map(({ zoneId, tabIds, known }) => ({
    zoneId,
    name: surveyExplorationName(names[zoneId], tabIds.flatMap(id => tabs[id] ? [tabs[id]!] : [])),
    ...(!known ? { issue: '研究工作面暂未确认，原引用保留。' } : {})
  }))
}
