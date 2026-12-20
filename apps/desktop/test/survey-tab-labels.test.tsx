// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { GlobalSurveySurface } from '../src/renderer/src/components/GlobalSurveySurface'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { surveyPageKey } from '../src/renderer/src/lib/survey-page-organization'
import { browserProfiles } from '../src/renderer/src/lib/browser-profiles'
import { addWorkbenchRegion, createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { composerDOM } from './helpers/composer-dom-fixture'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
const dom = composerDOM()
const zoneId = 'reading', workspaceId = 'original', profileId = 'work', groupId = 'study'
const ids = ['one', 'two']
const page = (id: string) => ({ regionId: 'region-' + id, browserId: 'browser-' + id })
const tabButton = (id: string) => dom.container.querySelector<HTMLButtonElement>(`[data-survey-tab-id="${id}"]`)!
const row = (id: string) => dom.container.querySelector<HTMLElement>(`[data-survey-page-region-id="${page(id).regionId}"]`)!

afterEach(() => browserProfiles.reset())

/** A controlled topology transition. The same live Renderer, Survey navigation,
 * Browser references and original layout consume both catalog snapshots. */
function arrange(useUrlTitle = false) {
  vi.spyOn(api.browser, 'readProfiles').mockResolvedValue({ revision: 1, sequence: 1,
    profiles: [{ id: profileId, label: 'Work', revision: 'one', createdAt: 1, isDefault: true, source: null }], folders: [], views: [] })
  const tabs = Object.fromEntries(ids.map(id => {
    const original = page(id)
    const url = `https://user:secret@site.example.test/private-path/${id}?private-query=1#private-fragment`
    return [id, createWorkbenchTab(id, { ...original, kind: 'browser', id: original.browserId, workspaceId,
      mode: 'normal', profileId, url, title: useUrlTitle ? url : 'Same title', navigationId: 'doc-' + id,
      canGoBack: false, canGoForward: false, loading: false, viewport: 'responsive', error: null, driving: false, appLinkPrompt: null })]
  }))
  const catalog = {
    zones: [{ workspaceId, zoneId }], tabs: ids.map(tabId => ({ tabId, workspaceId, zoneId })),
    regions: ids.map(tabId => ({ tabId, regionId: page(tabId).regionId, kind: 'browser' })),
    locations: ids.map(tabId => ({ spaceId: null, zoneId, workspaceId, displayWorkspaceId: workspaceId,
      groupId, tabId, regionId: page(tabId).regionId })), bindings: [], spaces: []
  } as unknown as AgentMuxSpaceCatalog
  useAppStore.setState({ tabs, layouts: { [workspaceId]: createWorkspaceLayout(groupId, ids) },
    activeWorkspaceId: workspaceId, mainSurface: 'survey', surveyProfileView: { kind: 'profile', profileId },
    surveyPageReferences: [page('two'), page('one')], surveyCollectedZones: {}, surveyZoneSelection: null,
    surveyOrganization: { ungrouped: [], groups: [] }, surveySidebarCollapsed: false, surveyToolsOpen: false })
  return { tabs, catalog }
}

it('keeps duplicate page numbers, current location and exact navigation when the target and source become Tabs in reverse saved order', async () => {
  const { tabs, catalog } = arrange()
  const chosen = { kind: 'page' as const, ...page('two') }
  await dom.render(<GlobalSurveySurface catalog={catalog} projection={null} selection={null} pageSelection={chosen} />)
  expect(row('two').querySelector('.survey-page-hint')?.textContent).toBe('#1 · site.example.test')
  expect(row('one').querySelector('.survey-page-hint')?.textContent).toBe('#2 · site.example.test')
  const layout = useAppStore.getState().layouts
  await act(async () => useAppStore.setState({ surveyPageReferences: [], surveyCollectedZones: { [zoneId]: true },
    surveyOrganization: { ungrouped: [], groups: [{ groupId, name: 'Books', zoneIds: [zoneId], collapsed: false }] } }))
  expect(tabButton('two').querySelector('.survey-tab-hint')?.textContent).toBe('#1 · site.example.test')
  expect(tabButton('one').getAttribute('aria-label')).toBe('Show survey tab: Same title · #2 · site.example.test')
  expect(tabButton('two').getAttribute('aria-current')).toBe('true')
  expect(tabButton('one').hasAttribute('aria-current')).toBe(false)
  expect(tabButton('two').parentElement!.querySelector('.survey-tab-close')?.getAttribute('aria-label')).toContain('#1 · site.example.test')
  await dom.click('[aria-label="Switch to an open page"]')
  const finder = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Switch to an open page"]')!
  const match = [...finder.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.dataset.value === surveyPageKey(page('two')))
  expect(match?.textContent).toContain('#1 · site.example.test')
  await dom.press('Escape', {}, finder.querySelector('input')!)
  const heading = () => dom.container.querySelector<HTMLButtonElement>('.survey-list-group-toggle')!
  expect(heading().hasAttribute('aria-current')).toBe(false)
  await act(async () => useAppStore.setState({ surveyOrganization: { ungrouped: [],
    groups: [{ groupId, name: 'Books', zoneIds: [zoneId], collapsed: true }] } }))
  expect(heading().getAttribute('aria-current')).toBe('location')
  expect(heading().getAttribute('aria-description')).toContain('1 research item')
  expect(tabButton('two').closest('[hidden]')).not.toBeNull()
  await act(async () => useAppStore.setState({ surveyOrganization: { ungrouped: [zoneId], groups: [] } }))
  await dom.click('[data-survey-tab-id="one"]')
  expect(useAppStore.getState().surveyZoneSelection?.active).toMatchObject({ tabId: 'one', regionId: 'region-one' })
  expect(useAppStore.getState().tabs).toBe(tabs)
  expect(useAppStore.getState().layouts).toBe(layout)
})

it('never reveals a URL fallback in a research title, Tab label or close target, and withdraws the hint after a rename', async () => {
  const { tabs, catalog } = arrange(true)
  useAppStore.setState({ surveyPageReferences: [], surveyCollectedZones: { [zoneId]: true } })
  await dom.render(<GlobalSurveySurface catalog={catalog} projection={null} selection={null} />)
  const list = dom.container.querySelector('.survey-page-list')!
  expect(tabButton('one').title).toContain('site.example.test')
  expect(list.outerHTML).not.toMatch(/secret|private-path|private-query|private-fragment/)
  const original = tabs.two!.regions['region-two']!
  await act(async () => useAppStore.setState({ tabs: { ...tabs, two: { ...tabs.two!, regions: {
    'region-two': { ...original, title: 'Updated title' } as typeof original } } } }))
  expect(tabButton('one').querySelector('.survey-tab-hint')).toBeNull()
  expect(tabButton('two').getAttribute('aria-label')).toBe('Show survey tab: Updated title')
  expect(tabButton('two').title).toContain('Page status unconfirmed')
})

it('numbers extra split Regions after the visible Tabs when finding three same-site names', async () => {
  const { tabs, catalog } = arrange()
  const first = tabs.one!, surface = first.regions['region-one']!
  if (surface.kind !== 'browser') throw Error('Expected the original browser')
  const sibling = { ...surface, ...page('split'), id: page('split').browserId }
  const one = addWorkbenchRegion(first, surface.regionId, 'right', sibling)
  useAppStore.setState({ tabs: { ...tabs, one }, surveyPageReferences: [], surveyCollectedZones: { [zoneId]: true } })
  await dom.render(<GlobalSurveySurface catalog={catalog} projection={null} selection={null} />)
  await dom.click('[aria-label="Switch to an open page"]')
  const options = [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-label="Switch to an open page"] [role="option"]')]
  expect(options).toHaveLength(3)
  for (const [index, id] of ['one', 'two', 'split'].entries()) {
    const option = options.find(item => item.dataset.value === surveyPageKey(page(id)))
    expect(option?.textContent).toContain(`#${index + 1} · site.example.test`)
  }
})
