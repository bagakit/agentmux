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

/** Use the saved order, independent of pinning and automatic groups. Only
 * collisions need a site. Repeat visits to one site also get a local ordinal. */
export function surveyPageHints(pages: readonly Page[], browserFor: (page: Page) => Browser): ReadonlyMap<string, string> {
  const titles = new Map<string, Page[]>()
  for (const page of pages) {
    const title = surveyPageTitle(browserFor(page))
    const matches = titles.get(title)
    if (matches) matches.push(page)
    else titles.set(title, [page])
  }
  const hints = new Map<string, string>()
  for (const matches of titles.values()) {
    if (matches.length < 2) continue
    const sites = new Map<string, Page[]>()
    for (const page of matches) {
      const browser = browserFor(page)
      const site = browser ? surveyPageSite(browser) : ''
      const peers = sites.get(site)
      if (peers) peers.push(page)
      else sites.set(site, [page])
    }
    for (const [site, peers] of sites) {
      peers.forEach((page, index) => {
        const label = peers.length === 1 && site ? site : [`#${index + 1}`, site].filter(Boolean).join(' · ')
        hints.set(surveyPageKey(page), label)
      })
    }
  }
  return hints
}
