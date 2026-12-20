// @vitest-environment happy-dom
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { createWorkspaceLayout } from '@agentmux/layout'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { GlobalSurveySurface } from '../src/renderer/src/components/GlobalSurveySurface'
import { api } from '../src/renderer/src/lib/api'
import { browserProfiles } from '../src/renderer/src/lib/browser-profiles'
import { isMacPlatform } from '../src/renderer/src/lib/host-platform'
import { surveyPageHints } from '../src/renderer/src/lib/survey-page-labels'
import { localDayStart, surveyPageKey, surveyPagesByTime, updateSurveyPageTimes } from '../src/renderer/src/lib/survey-page-organization'
import { SURVEY_PIN_SCOPE, surveyPinKey } from '../src/renderer/src/lib/survey-pins'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { restorePersistedUiState, useAppStore } from '../src/renderer/src/store'
import { executeSettingsControl } from '../src/main/settings-control'
import { chooseField } from './helpers/selection-field'
import { composerDOM } from './helpers/composer-dom-fixture'
import { configOwnerFixture } from './helpers/config-owner-fixture'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
vi.mock('electron', async () => ({ app: { getPath: (await import('node:os')).tmpdir } }))
const dom = composerDOM()
const prefix = 'browser.surveyBrowsing'
const envelope = { schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION, requestId: 'survey-browsing-preferences' } as const
afterEach(() => browserProfiles.reset())

it('saves the real Survey Settings draft through the original configuration owner and exposes its effective values', async () => {
  const f = await configOwnerFixture()
  const publish = f.publish.getMockImplementation()!
  f.publish.mockImplementation(saved => { publish(saved); useAppStore.setState({ config: saved }) })
  useAppStore.setState({ config: f.owner.current })
  const save = vi.spyOn(api.config, 'save').mockImplementation((next, expected) => f.owner.edit(expected!, next))
  const inspect = () => executeSettingsControl({ ...envelope, operation: 'settings.get', target: prefix }, f.owner)
  const setGap = (value: number) => executeSettingsControl({ ...envelope, operation: 'settings.set', key: prefix + '.groupGapMinutes', value: String(value) }, f.owner)
  expect(await inspect()).toMatchObject({ entries: expect.arrayContaining([
    expect.objectContaining({ key: prefix + '.reuseOpenPages', value: true, default: true }),
    expect.objectContaining({ key: prefix + '.pageGrouping', value: 'day', enum: ['day', 'none', 'site', 'time'] }),
    expect.objectContaining({ key: prefix + '.groupGapMinutes', value: 30 })
  ]) })
  await expect(setGap(241)).rejects.toMatchObject({ code: 'INVALID_SETTING_VALUE' })
  await dom.render(<SettingsPanel initialSection="survey" onClose={() => {}} />)
  const trigger = dom.container.querySelector<HTMLButtonElement>('[aria-label="Group saved webpages"]')!
  expect(trigger.dataset.value).toBe('day')
  await chooseField(trigger, 'time')
  await dom.click('[aria-label="Switch to an already open page"]')
  expect(dom.container.querySelector('output')?.textContent).toBe('30 min')
  expect(f.owner.current.browser.surveyBrowsing).toBeUndefined()
  await dom.click('[aria-label="Survey browsing"] [data-settings-save-bar] button')
  await act(async () => { await save.mock.results.at(-1)!.value })
  expect((await f.disk()).browser.surveyBrowsing).toMatchObject({ reuseOpenPages: false, pageGrouping: 'time' })
  await act(async () => { await setGap(45) })
  expect(dom.container.querySelector('output')?.textContent).toBe('45 min')
  expect((await f.disk()).browser.surveyBrowsing).toEqual({ reuseOpenPages: false, pageGrouping: 'time', groupGapMinutes: 45 })
})

function setupPages(sameProfile = false) {
  const make = (regionId: string, hostname: string, profileId = 'default-profile') => createWorkbenchTab(`tab-${regionId}`, {
    kind: 'browser', id: `browser-${regionId}`, browserId: `browser-${regionId}`, regionId, workspaceId: 'workspace',
    profileId, mode: 'normal', url: `https://${hostname}/${regionId}?q=source#section`, title: regionId,
    navigationId: `navigation-${regionId}`, canGoBack: false, canGoForward: false, loading: false,
    viewport: 'responsive', error: null, driving: false, appLinkPrompt: null
  })
  const created = [make('first-doc', 'docs.example.test'), make('second-doc', 'docs.example.test'), make('article', 'journal.example.test'),
    make('other-profile', 'private.example.test', sameProfile ? undefined : 'other-profile')]
  const refs = created.map(tab => {
    const regionId = tab.layout.activeRegionId!
    return { regionId, browserId: `browser-${regionId}` }
  })
  const state = useAppStore.getState()
  const config = state.config!
  const tabs = Object.fromEntries(created.map(tab => [tab.id, tab]))
  const catalog = { zones: [], tabs: [], regions: created.map(tab => ({ regionId: tab.layout.activeRegionId, tabId: tab.id, kind: 'browser' })),
    locations: [], bindings: [], spaces: [] } as unknown as AgentMuxSpaceCatalog
  const layouts = { workspace: createWorkspaceLayout('original-group', created.map(tab => tab.id)) }
  vi.spyOn(api.browser, 'readProfiles').mockResolvedValue({ revision: 1, sequence: 1,
    profiles: [{ id: 'default-profile', revision: 'profile-revision', label: 'Default', isDefault: true, createdAt: 1, source: null }], folders: [], views: [] })
  const create = vi.fn()
  useAppStore.setState({ surveyRecents: { grouped: true, order: [] }, tabs, layouts, createSurveyBrowser: create, mainSurface: 'survey', surveyPageReferences: refs,
    surveyCollectedZones: {}, surveyProfileView: { kind: 'default' }, surveyProfileViewReadRecovery: null, surveyZoneSelection: null })
  return { refs, config, tabs, create, catalog }
}

const groups = () => [...dom.container.querySelectorAll('.survey-automatic-page-group')]

it('reopens the latest matching closed page from the Survey home and never replays another environment', async () => {
  const { create, catalog } = setupPages()
  const older = { survey: true, workspaceId: 'workspace', profileId: 'default-profile', url: 'https://old.example.test/' }
  const foreign = { ...older, profileId: 'other-profile' }
  const recent = { ...older, url: 'https://new.example.test/docs?q=keep#part' }
  create.mockResolvedValue({ admission: { issues: [] } })
  useAppStore.setState({ closedBrowserPages: [foreign, recent, older], surveyPageReferences: [] })
  await dom.render(<GlobalSurveySurface catalog={catalog} selection={null} projection={null} />)
  await vi.waitFor(() => expect(browserProfiles.get().profiles?.[0]?.id).toBe('default-profile'))
  const key = async (shiftKey: boolean) => {
    const event = new KeyboardEvent('keydown', { key: 'T', shiftKey, metaKey: isMacPlatform(), ctrlKey: !isMacPlatform(), bubbles: true, cancelable: true })
    await act(async () => { document.body.dispatchEvent(event) })
    return event.defaultPrevented
  }
  expect(await key(false)).toBe(false)
  expect(await key(true)).toBe(true)
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ entry: 'page', profileId: recent.profileId, workspaceId: recent.workspaceId, url: recent.url }))
  expect(useAppStore.getState().closedBrowserPages).toEqual([foreign, older])
  expect(await key(true)).toBe(true)
  expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ url: older.url }))
  expect(await key(true)).toBe(false)
  expect(create).toHaveBeenCalledTimes(2)
})
const title = (group: Element) => group.querySelector('h3')!.textContent
const savedNames = (group: Element) => [...group.querySelectorAll('.survey-item > strong')].map(node => node.textContent)

it('submits the actual Survey start address once and restores the saved Browser choice without reopening it', async () => {
  const f = setupPages()
  const yesterday = new Date().setHours(-1, 0, 0, 0)
  const key = surveyPageKey(f.refs[0]!)
  useAppStore.setState({ surveyPageReferences: [...f.refs.slice(1), f.refs[0]!], surveyPageAddedAt: { [key]: yesterday } })
  await dom.render(<GlobalSurveySurface catalog={null} selection={null} projection={null} />)
  const input = dom.container.querySelector<HTMLInputElement>('[aria-label="Search or enter a web address"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'https://DOCS.example.test:443/first-doc?q=source#section')
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
  })
  await dom.click('[aria-label="Search or open page"]')
  await vi.waitFor(() => expect(useAppStore.getState().surveyZoneSelection).toEqual({ kind: 'page', ...f.refs[0] }))
  expect(f.create).not.toHaveBeenCalled()
  const after = useAppStore.getState()
  expect(after.tabs).toBe(f.tabs)
  expect(after.surveyPageReferences).toEqual(f.refs)
  expect(after.surveyPageAddedAt[key]).toBeGreaterThan(yesterday)
  expect(restorePersistedUiState(f.config, { surveyPageReferences: after.surveyPageReferences,
    surveyPageAddedAt: after.surveyPageAddedAt, workbenchSpaceSelection: null }).surveyPageAddedAt).toEqual(after.surveyPageAddedAt)
})

it.each(['day', 'time', 'site', 'none'] as const)('explicit return to the current page updates %s without moving pins or reordering passive selections', async pageGrouping => {
  const { refs, config, catalog } = setupPages(true)
  const [first, second, article, pin] = refs
  const selected = { kind: 'page' as const, ...article! }
  const pinnedItems = { [SURVEY_PIN_SCOPE]: [surveyPinKey({ kind: 'page', ...pin! })] }
  const times = { [surveyPageKey(first!)]: Date.now(), [surveyPageKey(article!)]: new Date().setHours(-1, 0, 0, 0) }
  useAppStore.setState({ config: { ...config, browser: { ...config.browser, surveyBrowsing: { pageGrouping, groupGapMinutes: 60 } } },
    surveyPageAddedAt: times, surveyZoneSelection: selected, pinnedItems })
  await dom.render(<GlobalSurveySurface catalog={catalog} selection={null} projection={null} />)
  const initial = useAppStore.getState()
  await act(async () => initial.recordSurveyPageOpen(article!, 'select'))
  const next = useAppStore.getState(), temporal = pageGrouping === 'day' || pageGrouping === 'time'
  expect(next.surveyPageReferences).toEqual(temporal ? [article, first, second, pin] : refs)
  expect(next.surveyZoneSelection).toBe(selected)
  expect(next.surveyPageAddedAt[surveyPageKey(article!)]).toBeGreaterThan(times[surveyPageKey(article!)]!)
  expect(next.surveyPageAddedAt[surveyPageKey(second!)]).toBeUndefined()
  if (temporal) expect(savedNames(dom.container.querySelector('.survey-page-list')!)).toEqual(['other-profile', 'article', 'first-doc', 'second-doc'])
  await act(async () => next.setSurveyZoneSelection({ kind: 'page', ...second! }))
  expect(useAppStore.getState().surveyPageAddedAt).toBe(next.surveyPageAddedAt)
  await act(async () => next.recordSurveyPageOpen(pin!))
  const after = useAppStore.getState()
  expect(after.surveyPageReferences).toBe(next.surveyPageReferences)
  expect(after.pinnedItems).toBe(pinnedItems)
  expect(after.surveyPageAddedAt[surveyPageKey(pin!)]).toBeGreaterThan(0)
  expect(after.surveyZoneSelection).toMatchObject(second!)
  after.recordSurveyPageOpen({ ...article!, browserId: 'different' })
  expect(useAppStore.getState()).toBe(after)
})

it('groups only the current environment’s saved webpages and restores actual admission times without assigning one to older pages', async () => {
  const { refs, config, tabs, catalog } = setupPages(), [first, second, article] = refs
  const minute = 60_000, start = fixtureEpoch(2)
  let times = updateSurveyPageTimes([first!], [first!, second!], {}, start)
  times = updateSurveyPageTimes([first!, second!], [first!, second!, article!], times, start + 30 * minute)
  const state = { surveyPageReferences: refs, surveyPageAddedAt: times }
  expect(restorePersistedUiState(config, { ...state, workbenchSpaceSelection: null }).surveyPageAddedAt).toEqual({
    [surveyPageKey(second!)]: start, [surveyPageKey(article!)]: start + 30 * minute
  })
  useAppStore.setState(state)
  await dom.render(<GlobalSurveySurface catalog={catalog} selection={null} projection={null} />)
  await vi.waitFor(() => expect(browserProfiles.get().profiles?.[0]?.id).toBe('default-profile'))
  expect(groups().at(-1)?.getAttribute('aria-label')).toBe('Earlier webpages')
  const grouping = async (pageGrouping: 'none' | 'site' | 'time', groupGapMinutes = 30) => {
    await act(async () => useAppStore.setState({ config: { ...config, browser: { ...config.browser, surveyBrowsing: { pageGrouping, groupGapMinutes } } } }))
  }
  await grouping('none')
  expect(groups()).toEqual([])
  expect(savedNames(dom.container)).toEqual(['first-doc', 'second-doc', 'article'])
  await grouping('site')
  expect(groups().map(title)).toEqual(['docs.example.test', 'journal.example.test'])
  expect(groups().map(savedNames)).toEqual([['first-doc', 'second-doc'], ['article']])
  await grouping('time')
  expect(groups().map(savedNames)).toEqual([['article'], ['second-doc'], ['first-doc']])
  expect(title(groups()[2]!)).toBe('Earlier webpages')
  await grouping('time', 31)
  expect(groups().map(savedNames)).toEqual([['second-doc', 'article'], ['first-doc']])
  await act(async () => useAppStore.setState({ pinnedItems: { [SURVEY_PIN_SCOPE]: [surveyPinKey({ kind: 'page', ...second! })] } }))
  expect(groups().map(savedNames)).toEqual([['article'], ['first-doc']])
  expect(dom.container.querySelector('.survey-pinned-heading')?.textContent).toBe('Pinned')
  expect(useAppStore.getState().tabs).toBe(tabs)
  expect(useAppStore.getState().surveyPageReferences).toBe(refs)
})

it('keeps site neighbors and the selected Browser in place when collapsing the sidebar', async () => {
  const { refs, config, catalog } = setupPages()
  const order = [refs[0]!, refs[2]!, refs[1]!, refs[3]!]
  useAppStore.setState({ surveyPageReferences: order, config: { ...config, browser: { ...config.browser,
    surveyBrowsing: { pageGrouping: 'site' } } } })
  await dom.render(<GlobalSurveySurface catalog={catalog} selection={null} projection={null}
    pageSelection={{ kind: 'page', ...refs[2]! }} />)
  await vi.waitFor(() => expect(browserProfiles.get().profiles?.[0]?.id).toBe('default-profile'))
  const selected = () => dom.container.querySelector('[aria-current="page"]')
  const original = selected()
  expect(original?.textContent).toContain('article')
  for (const collapsed of [true, false]) {
    await act(async () => useAppStore.setState({ surveySidebarCollapsed: collapsed }))
    expect(groups().map(savedNames)).toEqual([['first-doc', 'second-doc'], ['article']])
    expect(groups().flatMap(group => [...group.querySelectorAll('.survey-item-glyph')].map(icon => icon.getAttribute('data-ordinal')))).toEqual(['1', '2', null])
    expect(dom.container.querySelector('.survey-page-hint')).toBeNull()
    expect(groups()[0]!.querySelector('h3') === null).toBe(collapsed)
    expect(selected()).toBe(original)
  }
  expect(useAppStore.getState().surveyPageReferences).toBe(order)
})

it('uses one saved site order for rail and title collisions without grouping private or capsule addresses', () => {
  const { refs, tabs } = setupPages()
  const owner = tabs['tab-first-doc']!.regions['first-doc']!
  if (owner.kind !== 'browser') throw new Error('Expected a Browser fixture')
  const labels = surveyPageHints(refs, page => ({ ...owner, ...page, title: page === refs[1] ? 'Notes' : 'Report' }))
  expect(refs.map(page => labels.get(surveyPageKey(page)))).toEqual([
    { label: '#1 · docs.example.test', ordinal: 1 }, { ordinal: 2 },
    { label: '#3 · docs.example.test', ordinal: 3 }, { label: '#4 · docs.example.test', ordinal: 4 }
  ])
  const hidden = surveyPageHints(refs.slice(0, 2), page => page === refs[0] ? { ...owner, mode: 'private', profileId: null }
    : { ...owner, capsuleId: 'retained' })
  expect([...hidden.values()]).toEqual([{ label: '#1' }, { label: '#2' }])
})

it('distinguishes duplicate page names and actual operators without exposing the full address', async () => {
  const { refs, tabs, catalog } = setupPages()
  const pages = refs.slice(0, 3)
  const [first, second, article] = pages
  const update = (page: typeof refs[number], patch: Partial<import('../src/renderer/src/lib/workbench-tabs').BrowserWorkbenchSurface>) => {
    const tab = tabs[`tab-${page.regionId}`]!, browser = tab.regions[page.regionId]!
    if (browser.kind !== 'browser') throw new Error('Expected a Browser fixture')
    tabs[tab.id] = { ...tab, regions: { ...tab.regions, [page.regionId]: { ...browser, ...patch } } }
  }
  const operation = { id: 'active', browserId: first!.browserId, phase: 'running' as const,
    operator: { id: 'reader', name: 'Reader' }, startedAt: 1, summary: 'Read', url: 'https://docs.example.test', steps: [] }
  update(first!, { title: 'Dashboard', driving: true, activity: { control: 'agent', operation } })
  update(second!, { title: 'Dashboard', nativeOwnerUnavailable: true })
  update(article!, { title: 'Dashboard', nativeOwnerReleased: true })
  useAppStore.setState({ tabs: { ...tabs }, surveySidebarCollapsed: false })
  await dom.render(<GlobalSurveySurface catalog={catalog} selection={null} projection={null} />)
  await vi.waitFor(() => expect(browserProfiles.get().profiles?.[0]?.id).toBe('default-profile'))
  const row = (page: typeof refs[number]) => dom.container.querySelector<HTMLElement>(`[data-survey-page-region-id="${page.regionId}"]`)!
  const button = (page: typeof refs[number]) => row(page).querySelector<HTMLButtonElement>('.survey-item')!
  const hints = () => pages.map(page => row(page).querySelector('.survey-page-hint')?.textContent)
  expect(hints()).toEqual(['#1 · docs.example.test', '#2 · docs.example.test', 'journal.example.test'])
  expect(button(first!).getAttribute('aria-description')).toContain('Agent operating · Reader')
  expect(button(second!).textContent).toContain('Unconfirmed')
  expect(button(article!).getAttribute('aria-description')).toBeNull()
  expect(button(first!).outerHTML).not.toContain('q=source')
  await act(async () => useAppStore.setState({ surveySidebarCollapsed: true, pinnedItems: {
    [SURVEY_PIN_SCOPE]: [surveyPinKey({ kind: 'page', ...second! })] } }))
  expect(hints()).toEqual(['#1 · docs.example.test', '#2 · docs.example.test', 'journal.example.test'])
  const glyph = (page: typeof refs[number]) => button(page).querySelector<HTMLElement>('.survey-item-glyph')!
  expect(pages.map(page => glyph(page).dataset.ordinal)).toEqual(['1', '2', undefined])
  expect(pages.map(page => glyph(page).dataset.activity)).toEqual(['agent', 'unknown', undefined])
  expect(button(first!).getAttribute('aria-label')).toContain('Dashboard · #1 · docs.example.test')
  expect(button(first!).getAttribute('aria-label')).not.toBe(button(second!).getAttribute('aria-label'))
  const description = button(first!).getAttribute('aria-describedby')
  const tooltip = () => document.querySelector('[role="tooltip"]')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await act(async () => {
      button(first!).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      await vi.runOnlyPendingTimersAsync()
    })
  } finally { vi.useRealTimers() }
  expect(tooltip()?.textContent).toContain('Dashboard · #1 · docs.example.test')
  expect(tooltip()?.textContent).toContain('Agent operating · Reader')
  expect(tooltip()?.textContent).not.toContain('q=source')
  expect(button(first!).getAttribute('aria-describedby')?.split(' ')).toContain(tooltip()!.id)
  expect(description).toBeTruthy()
  expect(button(first!).getAttribute('aria-describedby')?.split(' ')).toContain(description)
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(tooltip()).toBeNull()
  expect(button(first!).getAttribute('aria-describedby')).toBe(description)
  await act(async () => button(second!).focus())
  expect(tooltip()?.textContent).toContain('Dashboard · #2 · docs.example.test')
  expect(tooltip()?.textContent).toContain('Page status unconfirmed')
  expect(document.activeElement).toBe(button(second!))
  expect(useAppStore.getState().surveyZoneSelection).toBeNull()
  update(first!, { activity: { control: 'agent', operation: { ...operation, browserId: 'other' } } })
  await act(async () => useAppStore.setState({ tabs: { ...tabs } }))
  expect(button(first!).getAttribute('aria-description')).toBe('Agent operating')
})

it('orders pinned items, today, research, older days and undated pages without changing stored order', async () => {
  const { refs, catalog } = setupPages(true)
  const [first, second, article, pinned] = refs
  const now = new Date(), prior = new Date(now)
  prior.setDate(prior.getDate() - 1)
  useAppStore.setState({ pinnedItems: {
    [SURVEY_PIN_SCOPE]: [surveyPinKey({ kind: 'page', ...pinned! })] },
    surveyPageAddedAt: { [surveyPageKey(second!)]: prior.getTime(), [surveyPageKey(article!)]: now.getTime(),
      [surveyPageKey(pinned!)]: now.getTime() } })
  await dom.render(<GlobalSurveySurface catalog={catalog} selection={null} projection={null} />)
  const list = dom.container.querySelector('.survey-page-list')!
  const sections = [...list.querySelectorAll('.survey-pinned-items, .survey-automatic-page-group, .survey-list-ungrouped')]
  expect(sections.map(savedNames)).toEqual([['other-profile'], ['article'], [], ['second-doc'], ['first-doc']])
  expect(groups().map(title)).toEqual(['Today', prior.toLocaleDateString(undefined, { dateStyle: 'medium' }), 'Earlier webpages'])
  expect(useAppStore.getState().surveyPageReferences).toBe(refs)
  expect(useAppStore.getState().surveyPageAddedAt[surveyPageKey(first!)]).toBeUndefined()
})

it('reveals the selected original in the list without moving input or following ordinary updates', async () => {
  const { refs, catalog } = setupPages()
  const page = { kind: 'page' as const, ...refs[2]! }
  const render = (selected: boolean) => dom.render(<GlobalSurveySurface catalog={catalog} selection={null}
    projection={null} pageSelection={selected ? page : null} />)
  await render(false)
  const list = dom.container.querySelector<HTMLElement>('.survey-page-list')!
  const row = list.querySelector<HTMLElement>('[data-survey-page-region-id="article"]')!
  const origin = list.querySelector<HTMLButtonElement>('.survey-item')!
  await act(async () => origin.focus())
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 160, 120))
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 300, 160, 32))
  await render(true)
  await vi.waitFor(() => expect(list.scrollTop).toBeGreaterThan(0))
  expect(list.querySelectorAll('[aria-current="page"]')).toHaveLength(1)
  expect(row.querySelector('.survey-item')!.getAttribute('aria-current')).toBe('page')
  expect(document.activeElement).toBe(origin)
  list.scrollTop = 0
  await act(async () => useAppStore.setState(state => ({ tabs: { ...state.tabs } })))
  await new Promise(resolve => requestAnimationFrame(resolve))
  expect(list.scrollTop).toBe(0)
})

it.for([0, 4096])('groups retained references without scanning %i unrelated admission records', (unrelated, { task }) => {
  const now = Date.now(), today = localDayStart(now)
  const pages = Array.from({ length: 256 }, (_, id) => ({ regionId: 'region-' + id, browserId: 'browser-' + id }))
  const times = Object.fromEntries(pages.map(page => [surveyPageKey(page), now]))
  for (let index = 0; index < unrelated; index++) times['other-' + index] = now
  let reads = 0, scans = 0
  const measured = new Proxy(times, {
    get(source, key, receiver) { reads++; return Reflect.get(source, key, receiver) },
    ownKeys(source) { scans++; return Reflect.ownKeys(source) }
  })
  const sections = surveyPagesByTime(pages, measured, 60, today)
  Object.assign(task.meta, { benchmark: { [`unrelated-${unrelated}`]: { unrelated, reads, scans } } })
  expect(sections.current.map(group => group.pages)).toEqual([pages])
  expect(sections.older).toEqual([])
  expect({ reads, scans }).toEqual({ reads: pages.length, scans: 0 })
})

it.each(['day', 'time', 'site', 'none'] as const)('new arrival in %s preserves the prior manual order and original admission times', async pageGrouping => {
  const { refs, config, catalog } = setupPages(true)
  const [first, second, incoming, pinned] = refs
  const ordered = [second!, first!, pinned!]
  const before = Object.fromEntries(ordered.map(page => [surveyPageKey(page), Date.now()]))
  useAppStore.setState({
    config: { ...config, browser: { ...config.browser, surveyBrowsing: { pageGrouping, groupGapMinutes: 60 } } },
    surveyPageReferences: ordered, surveyPageAddedAt: before,
    pinnedItems: { [SURVEY_PIN_SCOPE]: [surveyPinKey({ kind: 'page', ...pinned! })] }
  })
  await dom.render(<GlobalSurveySurface catalog={catalog} selection={null} projection={null} />)
  const temporal = pageGrouping === 'day' || pageGrouping === 'time'
  const expected = temporal ? [incoming, ...ordered] : [...ordered, incoming]
  await act(async () => {
    const report = await useAppStore.getState().setSurveyPageCollected(incoming!, true)
    expect(report.pageReferences).toEqual(expected)
  })
  const state = useAppStore.getState()
  expect(state.surveyPageReferences).toEqual(expected)
  expect(state.surveyPageAddedAt).toEqual({ ...before, [surveyPageKey(incoming!)]: expect.any(Number) })
  if (temporal) {
    const list = dom.container.querySelector('.survey-page-list')!
    expect(savedNames(list)).toEqual(['other-profile', 'article', 'second-doc', 'first-doc'])
    expect([...list.querySelectorAll('.survey-pinned-items, .survey-automatic-page-group, .survey-list-ungrouped')].map(savedNames))
      .toEqual([['other-profile'], ['article', 'second-doc', 'first-doc'], []])
  }
  await act(async () => { await state.setSurveyPageCollected(second!, true) })
  expect(useAppStore.getState().surveyPageReferences).toEqual(state.surveyPageReferences)
  expect(useAppStore.getState().surveyPageAddedAt).toEqual(state.surveyPageAddedAt)
})

it('new arrival groups that span midnight stay together before research and older sessions', async () => {
  const { refs, config, catalog } = setupPages(true)
  const [older, beforeMidnight, afterMidnight, latest] = refs
  const start = new Date().setHours(0, 0, 0, 0), minute = 60_000
  const times = {
    [surveyPageKey(older!)]: start - 3 * 60 * minute,
    [surveyPageKey(beforeMidnight!)]: start - 10 * minute,
    [surveyPageKey(afterMidnight!)]: start + 10 * minute,
    [surveyPageKey(latest!)]: start + 70 * minute
  }
  useAppStore.setState({ surveyPageAddedAt: times, pinnedItems: {},
    config: { ...config, browser: { ...config.browser, surveyBrowsing: { pageGrouping: 'time', groupGapMinutes: 60 } } } })
  await dom.render(<GlobalSurveySurface catalog={catalog} selection={null} projection={null} />)
  const sections = () => [...dom.container.querySelectorAll('.survey-automatic-page-group, .survey-list-ungrouped')].map(savedNames)
  expect(sections()).toEqual([['other-profile'], ['second-doc', 'article'], [], ['first-doc']])
  const clock = vi.spyOn(Date, 'now').mockReturnValue(new Date(start).setDate(new Date(start).getDate() + 1))
  try {
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(sections()).toEqual([[], ['other-profile'], ['second-doc', 'article'], ['first-doc']])
    expect(useAppStore.getState().surveyPageAddedAt).toBe(times)
    expect(useAppStore.getState().surveyPageReferences).toBe(refs)
  } finally { clock.mockRestore() }
})
