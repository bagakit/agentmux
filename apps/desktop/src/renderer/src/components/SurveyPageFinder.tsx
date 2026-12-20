import { useEffect, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentMuxSurveyPageReference as Page } from '@agentmux/core/control'
import { surveyPageHints, surveyPageSite, surveyPageTitle, type SurveyPageHint } from '../lib/survey-page-labels'
import { surveyPageKey } from '../lib/survey-page-organization'
import { surveyBrowserProfileMatch } from '../lib/survey-profile-view'
import type { BrowserWorkbenchSurface, WorkbenchTab } from '../lib/workbench-tabs'
import { SurveyPageFavicon } from './SurveyPageFavicon'
import { SelectionField, type SelectionOption } from './SelectionField'

const SearchIcon = semanticIconComponent('action.search')

type Props = {
  active: boolean
  current: Page | null
  profileId: string | undefined
  pages: ReadonlyMap<Page, BrowserWorkbenchSurface | undefined>
  titles: ReadonlyMap<string, string>
  hints: ReadonlyMap<string, SurveyPageHint>
  finderHints?(pages: readonly BrowserWorkbenchSurface[]): ReadonlyMap<string, SurveyPageHint>
  tabsByZone: ReadonlyMap<string, readonly string[]>
  tabs: Readonly<Record<string, WorkbenchTab>>
  onPage(page: Page): void
  onResearch(zoneId: string, tabId: string, page: Page): void
}

/** Materialize only while looking. A mixed research can include pages from other Profiles. */
function openPages(props: Props) {
  const choices = new Map<string, SelectionOption & { select(): void }>()
  if (!props.profileId) return choices
  const view = { kind: 'profile', profileId: props.profileId } as const
  const matches = (browser: BrowserWorkbenchSurface) => surveyBrowserProfileMatch(view, browser, undefined) === 'match'
  const members = new Map<Page, { browser: BrowserWorkbenchSurface; zoneId: string; tabId: string; name: string }>()
  for (const [zoneId, name] of props.titles) {
    for (const tabId of props.tabsByZone.get(zoneId) ?? []) {
      const tab = props.tabs[tabId]
      if (!tab) continue
      for (const browser of Object.values(tab.regions)) {
        if (browser.kind !== 'browser' || !matches(browser)) continue
        members.set({ regionId: browser.regionId, browserId: browser.browserId }, { browser, zoneId, tabId, name })
      }
    }
  }
  const hints = props.finderHints?.([...members.values()].map(item => item.browser))
    ?? surveyPageHints([...members.keys()], page => members.get(page)?.browser)
  function add(page: Page, browser: BrowserWorkbenchSurface, select: () => void, research?: string) {
    const value = surveyPageKey(page)
    if (choices.has(value)) return
    const label = surveyPageTitle(browser)
    const hint = hints.get(value) ?? props.hints.get(value)
    const detail = hint?.label ?? [hint?.ordinal && '#' + hint.ordinal, surveyPageSite(browser)].filter(Boolean).join(' · ')
    const description = [detail, research?.includes('://') ? '' : research].filter(Boolean).join(' · ')
    choices.set(value, { value, label, description, select, icon: <SurveyPageFavicon src={browser.faviconDataUrl} /> })
  }
  for (const [page, browser] of props.pages) {
    if (browser && matches(browser)) add(page, browser, () => props.onPage(page))
  }
  for (const [page, { browser, zoneId, tabId, name }] of members) {
    add(page, browser, () => props.onResearch(zoneId, tabId, page), name)
  }
  return choices
}

export function SurveyPageFinder(props: Props) {
  const [open, setOpen] = useState(false)
  useEffect(() => { if (!props.active) setOpen(false) }, [props.active])
  const choices = open && props.active ? openPages(props) : null
  const current = choices && props.current ? surveyPageKey(props.current) : null
  return <div className="survey-page-finder">
    <SelectionField label="Switch to an open page" placeholder="Switch to an open page" searchable confirmSoleMatch
      value={current && choices?.has(current) ? current : null}
      open={open && props.active} onOpenChange={setOpen} options={choices ? [...choices.values()] : []}
      onValueChange={key => choices?.get(key)?.select()} menuClassName="survey-profile-picker__menu"
      searchPlaceholder="Find by title, site or research"
      emptyMessage={props.profileId ? 'No matching open pages in this environment.' : 'Choose a confirmed environment to find open pages.'} />
    <SearchIcon size={15} aria-hidden="true" />
  </div>
}
