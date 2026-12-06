import type { AgentMuxSurveyPageReference as Page } from '@agentmux/core/control'
import type { BrowserWorkbenchSurface } from './workbench-tabs'
import { surveyPageKey } from './survey-page-organization'

type Browser = BrowserWorkbenchSurface | null | undefined

/** Never use a URL path, query, fragment or credentials as a distinguishing label. */
export function surveyPageSite(browser: BrowserWorkbenchSurface): string {
  if (browser.mode !== 'normal' || browser.capsuleId) return ''
  const address = URL.parse(browser.url)
  return address?.protocol === 'https:' || address?.protocol === 'http:' ? address.hostname : ''
}

export function surveyPageTitle(browser: Browser): string {
  if (!browser) return 'Retained page'
  return browser.title && !browser.title.includes('://') ? browser.title : surveyPageSite(browser) || 'Webpage'
}

export type SurveyPageHint = { label?: string; ordinal?: number }

/** Count sites in saved order before grouping or pinning. A repeated site
 * needs a number on the rail. Only repeated titles need an expanded label. */
export function surveyPageHints(pages: readonly Page[], browserFor: (page: Page) => Browser): ReadonlyMap<string, SurveyPageHint> {
  const titles = new Map<string, number>(), sites = new Map<string, number>()
  const rows = pages.map(page => {
    const browser = browserFor(page)
    const title = surveyPageTitle(browser), site = browser ? surveyPageSite(browser) : ''
    const index = (sites.get(site) ?? 0) + 1
    titles.set(title, (titles.get(title) ?? 0) + 1)
    sites.set(site, index)
    return { page, title, site, index }
  })
  const hints = new Map<string, SurveyPageHint>()
  for (const { page, title, site, index } of rows) {
    const repeatedSite = site && sites.get(site)! > 1
    if (!repeatedSite && titles.get(title) === 1) continue
    const hint: SurveyPageHint = {}
    if (repeatedSite) hint.ordinal = index
    if (titles.get(title)! > 1) hint.label = !site ? `#${index}` : repeatedSite ? `#${index} · ${site}` : site
    hints.set(surveyPageKey(page), hint)
  }
  return hints
}
