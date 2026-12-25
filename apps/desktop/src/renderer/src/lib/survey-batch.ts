import { groupIds, regionIds } from '@agentmux/layout'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { acceptsBrowserPages, type AgentDerivedAction } from '@agentmux/core/agent-derived-actions'
import { getAmuxProtocolTemplate, renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { CloseStep } from '../hooks/useWorkbenchTabsClose'
import { unplacedWorkbenchCloseTarget, useAppStore } from '../store'
import { api } from './api'
import { materialActions } from './material-derive'
import type { SurveyCompositionSource } from './survey-tab-composition'
import { surveyExplorationName } from './survey-exploration-name'
import type { BrowserWorkbenchSurface, WorkbenchTab } from './workbench-tabs'
import { sameWorkbenchSurfaceOwner } from './workbench-view-close'

export type BatchPage = { source: SurveyCompositionSource; regionId: string; page: BrowserWorkbenchSurface }
export const pageLink = ({ page }: BatchPage) => page.objectLink || page.url
export const pageName = (item: BatchPage) => item.page.title || pageLink(item) || 'Blank page'
export const sourceName = (source: SurveyCompositionSource) => source.kind === 'page'
  ? (source.tab.regions[source.regionId] as BrowserWorkbenchSurface).title || 'Page'
  : surveyExplorationName(undefined, [source.tab])

export function batchPages(sources: readonly SurveyCompositionSource[]): BatchPage[] {
  return sources.flatMap(source => (source.kind === 'page' ? [source.regionId] : regionIds(source.tab.layout.root)).flatMap(regionId => {
    const page = source.tab.regions[regionId]
    return page?.kind === 'browser' ? [{ source, regionId, page }] : []
  }))
}

/** A changed document is reviewable only in its original Browser, Region and Profile.
 * Cosmetic updates keep the exact snapshot the user reviewed. */
export function reviewedBrowser(page: BrowserWorkbenchSurface, current: WorkbenchTab['regions'][string] | undefined) {
  if (current?.kind !== 'browser' || current.browserId !== page.browserId || current.workspaceId !== page.workspaceId ||
      current.profileId !== page.profileId || current.mode !== page.mode || current.capsuleId !== page.capsuleId) return null
  return current.navigationId === page.navigationId && current.url === page.url && current.objectLink === page.objectLink ? page : current
}

export function currentBatchPage({ source, regionId, page }: BatchPage, tabs = useAppStore.getState().tabs) {
  return reviewedBrowser(page, tabs[source.tab.id]?.regions[regionId])
}

function samePage(item: BatchPage, tabs = useAppStore.getState().tabs) {
  return currentBatchPage(item, tabs) === item.page
}

export function hasPageLink(item: BatchPage) {
  return !!pageLink(item) && pageLink(item) !== 'about:blank'
}

export function checkPage(item: BatchPage) {
  if (!samePage(item)) throw new Error(pageName(item) + ' changed. Select the current page again.')
  if (!hasPageLink(item)) throw new Error(pageName(item) + ' has no link yet.')
}

export type BrowserMaterial = { index: number; title: string; url: string; excerpt?: string }
export async function readBrowserPage(item: BatchPage, excerpts: boolean) {
  checkPage(item)
  const { browserId, navigationId, url } = item.page
  const excerpt = excerpts ? await api.browser.readPageSummary(browserId, navigationId, url) : undefined
  checkPage(item)
  if (excerpts && !excerpt?.trim()) throw new Error('No readable page text was found.')
  return { title: pageName(item), url: pageLink(item), ...(excerpt ? { excerpt } : {}) }
}

export async function readBrowserMaterial(pages: BatchPage[], excerpts: boolean, isCurrent?: () => boolean) {
  const material: BrowserMaterial[] = [], issues: string[] = []
  // One bounded read at a time. No activation, driver claim or speculative background reads.
  for (const item of pages) {
    if (isCurrent && !isCurrent()) break
    try {
      material.push({ index: material.length + 1, ...await readBrowserPage(item, excerpts) })
    } catch (cause) { issues.push(pageName(item) + ' · ' + presentError(cause)) }
  }
  return { material, issues }
}

export function browserActions(count: number, configured = useAppStore.getState().config?.agentDerivedActions?.actions) {
  return materialActions(configured).filter(action => acceptsBrowserPages(action, count))
}

export function browserMaterialJSON(material: BrowserMaterial[], question: string) {
  return JSON.stringify(question.trim() ? { question, pages: material } : material)
}

export function browserPrompt(action: AgentDerivedAction, material: BrowserMaterial[], question: string) {
  const instruction = action.instruction + (action.inputConditions?.citations ? '\n' + getAmuxProtocolTemplate('focus-task', 'material-citations') : '')
  return renderAmuxProtocol('focus-task', action.inputConditions?.scope === 'references' ? 'referenced-material' : 'reply-material',
    { instruction, material: browserMaterialJSON(material, question) })
}

type Position = { value: string; label: string; workspaceId: string; groupId: string | null }
export type BatchCloseRow = { source: SurveyCompositionSource; subject: string; item?: BatchPage; choices: Position[] }

export function closeRows(sources: SurveyCompositionSource[], catalog: AgentMuxSpaceCatalog | null, bookmark: boolean): BatchCloseRow[] {
  const state = useAppStore.getState()
  const selectedTabs = new Set(sources.map(source => source.tab.id))
  const positions = new Map<string, Map<string, Position>>()
  for (const { tabId, displayWorkspaceId, groupId, regionId } of catalog?.locations ?? []) {
    if (!selectedTabs.has(tabId)) continue
    const layout = state.layouts[displayWorkspaceId]
    if (!layout || !layout.groups.some(group => group.id === groupId && group.tabOrder.includes(tabId))) continue
    const index = groupIds(layout.root).indexOf(groupId)
    if (index === -1) continue
    const key = JSON.stringify([tabId, regionId]), choices = positions.get(key) ?? new Map<string, Position>()
    const name = state.config?.workspaces.find(workspace => workspace.id === displayWorkspaceId)?.name ?? displayWorkspaceId
    const value = JSON.stringify([displayWorkspaceId, groupId])
    choices.set(value, { value, label: name + ' · Group ' + (index + 1), workspaceId: displayWorkspaceId, groupId })
    positions.set(key, choices)
  }
  return sources.flatMap(source => {
    const row = (item?: BatchPage): BatchCloseRow => {
      const region = item?.regionId ?? source.tab.layout.activeRegionId
      const choices = [...(positions.get(JSON.stringify([source.tab.id, region]))?.values() ?? [])]
      const unplaced = !choices.length && (!item || Object.keys(source.tab.regions).length === 1) && unplacedWorkbenchCloseTarget(state, source.tab.id)
      if (unplaced) choices.push({ value: 'unplaced', label: 'Unplaced Tab', workspaceId: unplaced.workspaceId, groupId: null })
      return { source, subject: item ? pageName(item) : sourceName(source), ...(item ? { item } : {}), choices }
    }
    return bookmark || source.kind === 'page' ? batchPages([source]).map(row) : [row()]
  })
}

/** A selected page does not depend on its siblings. A whole Tab includes every original panel. */
export function originalSource(source: SurveyCompositionSource, tabs = useAppStore.getState().tabs): boolean {
  const current = tabs[source.tab.id]
  if (!current || current.workspaceId !== source.tab.workspaceId) return false
  const pages = batchPages([source])
  if (source.kind === 'page') return pages.length === 1 && samePage(pages[0]!, tabs)
  return Object.keys(current.regions).length === Object.keys(source.tab.regions).length &&
    Object.entries(source.tab.regions).every(([id, surface]) => sameWorkbenchSurfaceOwner(current.regions[id], surface)) &&
    pages.every(item => samePage(item, tabs))
}

/** Never save later pages after a cancelled close. Only an acknowledged bookmark permits its own close. */
export function closeSteps(rows: BatchCloseRow[], choices: string[], bookmark: boolean,
  closed: (source: SurveyCompositionSource) => void, report: (message: string) => void): CloseStep[] {
  const remaining = new Map<SurveyCompositionSource, number>()
  for (const { source } of rows) remaining.set(source, (remaining.get(source) ?? 0) + 1)
  return rows.map((row, index) => async () => {
    const { source, subject, item } = row, position = row.choices.find(choice => choice.value === choices[index])
    if (!position) { report(subject + ' · No confirmed location. Check the original Tab.'); return null }
    const { workspaceId, groupId } = position, tabId = source.tab.id
    const validate = () => {
      const state = useAppStore.getState(), layout = state.layouts[workspaceId]
      return (item ? samePage(item, state.tabs) : originalSource(source, state.tabs)) && (groupId === null ? unplacedWorkbenchCloseTarget(state, tabId)?.workspaceId === workspaceId
        : !!layout && groupIds(layout.root).includes(groupId) && layout.groups.some(group => group.id === groupId && group.tabOrder.includes(tabId)))
    }
    try {
      if (!validate()) throw new Error('The original location or content changed.')
      if (bookmark && item) {
        checkPage(item)
        const saved = await useAppStore.getState().saveBrowserBookmark(item.page.workspaceId, pageLink(item), item.page.title)
        if (!validate()) throw new Error('Bookmark saved to ' + saved + '. The page changed before closing.')
      }
      const state = useAppStore.getState(), tab = state.tabs[tabId]!
      const group = state.layouts[workspaceId]?.groups.find(group => group.id === groupId) ?? null
      const split = item && Object.keys(tab.regions).length > 1
      return { workspaceId, group, tabId, subject, ...(split ? { regionId: item.regionId } : {}),
        validate: () => validate() && (!item || split === (Object.keys(useAppStore.getState().tabs[tabId]!.regions).length > 1)),
        onClosed() {
          remaining.set(source, remaining.get(source)! - 1)
          if (!remaining.get(source)) closed(source)
        } }
    } catch (cause) { report(subject + ' · ' + presentError(cause) + ' Kept open.'); return null }
  })
}
