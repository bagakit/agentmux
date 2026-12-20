import { useLayoutEffect, useMemo, useRef } from 'react'
import type { AgentMuxSurveyPageReference as Page } from '@agentmux/core/control'
import { surveyPageHints } from './survey-page-labels'
import { surveyPageKey } from './survey-page-organization'
import { titleWorkbenchSurface, type BrowserWorkbenchSurface, type WorkbenchTab } from './workbench-tabs'

/** Use one set of display numbers for the page rows and the Browser Tabs in this view.
 * A composition can replace the enclosing Tab and reorder it while keeping the original
 * Browser/Region. Carry only the display order of surviving references across that change.
 * Never use a number for lookup, navigation or writes. */
export function useSurveyPageLabels(
  view: { pages: readonly Page[]; zoneIds: ReadonlySet<string> },
  pageBrowsers: ReadonlyMap<Page, BrowserWorkbenchSurface | undefined>,
  tabsByZone: ReadonlyMap<string, readonly string[]>,
  tabs: Readonly<Record<string, WorkbenchTab>>
) {
  const previous = useRef<readonly string[]>([])
  const labels = useMemo(() => {
    const members = new Map<string, Page>()
    const tabKeys = new Map<string, string>()
    const browsers = new Map(pageBrowsers)
    for (const page of view.pages) members.set(surveyPageKey(page), page)
    for (const zoneId of view.zoneIds) {
      const ids = tabsByZone.get(zoneId)
      if (!ids || ids.length < 2) continue
      for (const id of ids) {
        const tab = tabs[id]
        if (!tab) continue
        const browser = titleWorkbenchSurface(tab)
        if (browser?.kind !== 'browser') continue
        const key = surveyPageKey(browser)
        tabKeys.set(id, key)
        if (members.has(key)) continue
        members.set(key, browser)
        browsers.set(browser, browser)
      }
    }
    const ordered: Page[] = []
    for (const key of previous.current) {
      const page = members.get(key)
      if (page) { ordered.push(page); members.delete(key) }
    }
    for (const page of members.values()) ordered.push(page)
    const pageHints = surveyPageHints(ordered, page => browsers.get(page))
    const tabHints = new Map<string, string>()
    for (const [id, key] of tabKeys) {
      const hint = pageHints.get(key)?.label
      if (hint) tabHints.set(id, hint)
    }
    const order = ordered.map(surveyPageKey)
    // Only the open finder enumerates extra split Regions. Append them in the same
    // numbering pass so they cannot reuse the label of an already visible Tab.
    function finderHints(pages: readonly BrowserWorkbenchSurface[]) {
      const extra = new Map(pages.map(browser => [surveyPageKey(browser), browser]))
      for (const key of order) extra.delete(key)
      if (!extra.size) return pageHints
      return surveyPageHints([...ordered, ...extra.values()], page => browsers.get(page) ?? extra.get(surveyPageKey(page)))
    }
    return { pageHints, tabHints, order, finderHints }
  }, [view, pageBrowsers, tabsByZone, tabs])
  useLayoutEffect(() => { previous.current = labels.order }, [labels])
  return labels
}
