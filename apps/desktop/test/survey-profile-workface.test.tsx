// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorkbenchTab, addWorkbenchRegion } from '../src/renderer/src/lib/workbench-tabs'
import { surveyProfileReferences, surveySelectionProfileMatch, readSurveyProfileView } from '../src/renderer/src/lib/survey-profile-view'
import { createSurveyBrowser } from '../src/renderer/src/lib/survey-browser-creation'
import { SurveyPageFinder } from '../src/renderer/src/components/SurveyPageFinder'
import { SurveyProfilePicker } from '../src/renderer/src/components/SurveyProfilePicker'
import { useAppStore, restorePersistedUiState } from '../src/renderer/src/store'
import { parseSurveyProfileView, type AgentMuxSpaceCatalog } from '@agentmux/core/control'
import { config } from './helpers/workface-control-fixture'
import { GlobalSurveySurface } from '../src/renderer/src/components/GlobalSurveySurface'
import { api } from '../src/renderer/src/lib/api'
import { browserProfiles } from '../src/renderer/src/lib/browser-profiles'
import { createWorkspaceLayout } from '@agentmux/layout'
import { chooseField } from './helpers/selection-field'
const initial = useAppStore.getState(), a = 'profile-a', b = 'profile-b'
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true) })
afterEach(() => { vi.unstubAllGlobals(); browserProfiles.reset(); vi.restoreAllMocks(); useAppStore.setState(initial, true) })
function profile(id: string) { return { id, label: 'Same name', createdAt: 1, revision: id, isDefault: false, source: null } }
function fixture() {
  const surface = (regionId: string, browserId: string, profileId: string) => ({ regionId, browserId, id: browserId, kind: 'browser' as const,
    workspaceId: 'resource', mode: 'normal' as const, profileId, url: 'https://generic.invalid/', title: 'Page', navigationId: browserId + '-document',
    canGoBack: false, canGoForward: false, loading: false, viewport: 'responsive' as const, error: null, driving: false, appLinkPrompt: null })
  let tab = createWorkbenchTab('mixed-study-tab', surface('region-a', 'browser-a', a))
  tab = addWorkbenchRegion(tab, 'region-a', 'right', surface('region-b', 'browser-b', b))
  tab = addWorkbenchRegion(tab, 'region-b', 'down', { regionId: 'original-file', kind: 'file', workspaceId: 'resource', path: 'unsaved.md' })
  const tabs = { [tab.id]: tab }, layout = createWorkspaceLayout('original-group', [tab.id])
  const catalog = { zones: [{ zoneId: 'whole-research' }], tabs: [{ tabId: tab.id, zoneId: 'whole-research' }], regions: Object.values(tab.regions).map(surface => ({ regionId: surface.regionId, tabId: tab.id, kind: surface.kind })), locations: [], bindings: [], spaces: [] } as unknown as AgentMuxSpaceCatalog
  return { tab, tabs, layout, catalog, pages: [{ regionId: 'region-a', browserId: 'browser-a' }, { regionId: 'region-b', browserId: 'browser-b' }] }
}
it('the strict public environment view preserves default versus an exact ID without adding authority fields', () => {
  expect(parseSurveyProfileView({ kind: 'default' })).toEqual({ kind: 'default' })
  expect(parseSurveyProfileView({ kind: 'profile', profileId: a })).toEqual({ kind: 'profile', profileId: a })
  expect(() => parseSurveyProfileView({ kind: 'default', profileId: a })).toThrow()
  expect(() => parseSurveyProfileView({ kind: 'profile', profileId: a, approved: true })).toThrow()
})
it('Profile filtering keeps the same complete mixed research in both environments and only their exact page references', () => {
  const f = fixture(), original = structuredClone(f.tab)
  const unknown = { regionId: 'missing-original-region', browserId: 'missing-original-browser' }
  for (const profileId of [a, b]) {
    const view = surveyProfileReferences({ kind: 'profile', profileId }, [...f.pages, unknown], ['whole-research', 'missing-research'], f.tabs, a, f.catalog)
    expect(view.pages).toEqual([f.pages[profileId === a ? 0 : 1], unknown])
    expect([...view.zoneIds]).toEqual(['whole-research', 'missing-research'])
  }
  expect(surveySelectionProfileMatch({ kind: 'profile', profileId: a }, { kind: 'page', ...f.pages[1]! }, f.tabs, a, f.catalog)).toBe('other')
  expect(surveySelectionProfileMatch({ kind: 'profile', profileId: a }, { zoneId: 'whole-research', selection: [], active: null }, f.tabs, a, f.catalog)).toBe('match')
  expect(f.tabs[f.tab.id]).toEqual(original)
})
it('an unread environment preference retains its original source and cannot abort other workface recovery', () => {
  const raw = { kind: 'future-original', source: 'retained' }, f = fixture()
  useAppStore.setState({ config, tabs: f.tabs, layouts: { resource: f.layout } })
  const restored = restorePersistedUiState(config, { workbenchSpaceSelection: null, surveyProfileView: raw, surveyPageReferences: f.pages })
  expect(restored.surveyProfileViewReadRecovery?.source).toBe(raw)
  expect(restored.surveyPageReferences).toEqual(f.pages)
  useAppStore.setState(restored)
  const saved = useAppStore.persist.getOptions().partialize!(useAppStore.getState()) as { surveyProfileView: unknown }
  expect(saved.surveyProfileView).toEqual(raw)
  expect(useAppStore.getState().tabs).toBe(f.tabs)
  expect(readSurveyProfileView(undefined).view).toEqual({ kind: 'default' })
})
it('the actual picker always offers default without directory IO and preserves an empty or unavailable explicit ID', async () => {
  const element = document.createElement('div'); document.body.append(element); const root = createRoot(element)
  const onChange = vi.fn(), refresh = vi.fn()
  const profiles = { revision: null, sequence: null, profiles: null, folders: null, views: null, error: 'Directory ACK unavailable', reading: false }
  try {
    await act(async () => root.render(<SurveyProfilePicker value={{ kind: 'default' }} profiles={profiles} collapsed={false} onExpand={() => {}} onChange={onChange} onRefresh={refresh} />))
    const select = element.querySelector<HTMLButtonElement>('button[aria-label="Survey environment"]')!
    expect(select.dataset.value).toBe('default')
    expect(select.textContent).toContain('Default environment')
    expect(select.disabled).toBe(false)
    expect(element.textContent).toContain('Default browsing is available')
    await act(async () => root.render(<SurveyProfilePicker value={{ kind: 'profile', profileId: b }} profiles={profiles} collapsed={false} onExpand={() => {}} onChange={onChange} onRefresh={refresh} />))
    expect(element.querySelector<HTMLButtonElement>('button[aria-label="Survey environment"]')!.dataset.value).toBe('profile:' + b)
    expect(element.textContent).toContain('Unavailable environment')
    expect(onChange).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()); element.remove() }
})
it('the one-default picker does not duplicate that environment or silently rewrite an explicit default ID', async () => {
  const element = document.createElement('div'); document.body.append(element); const root = createRoot(element), changed = vi.fn()
  const profiles = { revision: 1, sequence: 1, profiles: [{ id: a, label: 'Personal', isDefault: true, createdAt: 1, revision: 'personal', source: null }], folders: [], views: [], error: null, reading: false }
  try {
    await act(async () => root.render(<SurveyProfilePicker value={{ kind: 'profile', profileId: a }} profiles={profiles} collapsed={false} onExpand={() => {}} onChange={changed} onRefresh={() => {}} />))
    const select = element.querySelector<HTMLButtonElement>('button[aria-label="Survey environment"]')!
    expect(select.querySelector('.selection-field__choice > span:last-child')?.textContent).toBe('Personal')
    expect(select.dataset.value).toBe('profile:' + a); expect(changed).not.toHaveBeenCalled()
    expect(select.closest('.survey-profile-picker')?.getAttribute('title')).toContain(a)
  } finally { await act(async () => root.unmount()); element.remove() }
})

it('the actual Survey requires an explicit choice for unread view while its default option stays reachable', async () => {
  browserProfiles.reset()
  vi.spyOn(api.browser, 'readProfiles').mockResolvedValue({ revision: 1, sequence: 1, profiles: [], folders: [], views: [] })
  const create = vi.fn<typeof initial.createSurveyBrowser>(async () => { throw Error('Stop after the exact original creation port was reached') })
  useAppStore.setState({ config, surveyProfileView: { kind: 'default' }, surveyProfileViewReadRecovery: { source: { future: true }, issue: 'Original environment view unknown' },
    surveyPageReferences: [], surveyCollectedZones: {}, surveyZoneSelection: null, mainSurface: 'survey', createSurveyBrowser: create })
  const element = document.createElement('div'); document.body.append(element); const root = createRoot(element)
  try {
    await act(async () => root.render(<GlobalSurveySurface visible catalog={null} projection={null} selection={null} />))
    const button = element.querySelector<HTMLButtonElement>('[aria-label="New webpage"]')!
    expect(button).not.toBeNull()
    expect(element.querySelector<HTMLButtonElement>('[aria-label="Survey environment"]')!.dataset.value).toBe('unconfirmed')
    await act(async () => button.click())
    expect(create).not.toHaveBeenCalled()
    expect(element.textContent).toContain('Choose an environment')
    const select = element.querySelector<HTMLButtonElement>('button[aria-label="Survey environment"]')!
    await chooseField(select, 'default')
    expect(useAppStore.getState().surveyProfileViewReadRecovery).toBeNull()
    await act(async () => button.click())
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0]![0]).toMatchObject({ entry: 'page', preparation: null })
    expect(create.mock.calls[0]![0]).not.toHaveProperty('profileId')
  } finally { await act(async () => root.unmount()); element.remove() }
})
it.each(['profile', 'surface', 'replacement'] as const)('the actual Survey freezes A at New browser and respects later changes before attachment (%s)', async change => {
  browserProfiles.reset()
  vi.spyOn(api.browser, 'readProfiles').mockResolvedValue({ revision: 1, sequence: 1, profiles: [profile(a), profile(b)], folders: [], views: [] })
  let finish!: () => void
  const create = vi.fn(async (input: { profileId?: string; onPrepared(value: unknown): void }) => {
    await new Promise<void>(resolve => { finish = resolve })
    const state = useAppStore.getState(), f = fixture()
    const tab = { ...f.tab, space: { spaceId: 'original-space', zoneId: 'whole-research' } }
    const prepared = { zone: { zoneId: tab.space.zoneId }, reference: { displayWorkspaceId: 'resource', groupId: 'original-group', tabId: tab.id, regionId: 'region-a' },
      createdBrowser: { id: change === 'replacement' ? 'original-browser' : 'browser-a', mode: 'normal', profileId: input.profileId },
      profileId: input.profileId, membership: state.surveyPageReferences }
    useAppStore.setState({ tabs: { [tab.id]: tab } })
    input.onPrepared(prepared)
    return { ...prepared, admission: { outcome: 'registered', issues: [] } }
  })
  useAppStore.setState({ config, surveyProfileView: { kind: 'profile', profileId: a }, surveyProfileViewReadRecovery: null,
    surveyPageReferences: [], surveyCollectedZones: {}, surveyZoneSelection: null, mainSurface: 'survey', createSurveyBrowser: create as never })
  const element = document.createElement('div'); document.body.append(element); const root = createRoot(element)
  try {
    await act(async () => root.render(<GlobalSurveySurface visible catalog={null} projection={null} selection={null} />))
    const button = element.querySelector<HTMLButtonElement>('[aria-label="New webpage"]')!
    await act(async () => button.click())
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0]![0]).toMatchObject({ profileId: a })
    if (change === 'profile') await chooseField(element.querySelector<HTMLButtonElement>('button[aria-label="Survey environment"]')!, 'profile:' + b)
    if (change === 'surface') await act(async () => useAppStore.setState({ mainSurface: 'workbench' }))
    await act(async () => finish())
    expect(useAppStore.getState().surveyProfileView).toEqual({ kind: 'profile', profileId: change === 'profile' ? b : a })
    expect(useAppStore.getState().surveyZoneSelection).toBeNull()
    expect(create).toHaveBeenCalledTimes(1)
  } finally { await act(async () => root.unmount()); element.remove() }
})

it.each([false, true])('Show original page uses the frozen exact binding without replay or reviving membership (replacement=%s)', async replacement => {
  browserProfiles.reset()
  vi.spyOn(api.browser, 'readProfiles').mockResolvedValue({ revision: 1, sequence: 1, profiles: [], folders: [], views: [] })
  const createNative = vi.spyOn(api.browser, 'create'), switchNative = vi.spyOn(api.browser, 'switchProfile')
  const register = vi.fn(), f = fixture()
  const tab = { ...f.tab, space: { spaceId: 'original-space', zoneId: 'whole-research' } }
  let finish!: (value: { reason: string | null }) => void
  const save = vi.fn(async (view: { kind: 'profile'; profileId: string }) => {
    useAppStore.setState({ surveyProfileView: view })
    return await new Promise<{ reason: string | null }>(resolve => { finish = resolve })
  })
  const create = vi.fn(async (input: { onPrepared(value: unknown): void }) => {
    input.onPrepared({ zone: { zoneId: 'whole-research' }, reference: { tabId: tab.id, regionId: 'region-a' },
      createdBrowser: { id: 'browser-a', mode: 'normal', profileId: a }, admission: { outcome: 'unknown', issues: [{ code: 'SURVEY_PAGE_MEMBERSHIP_SUPERSEDED' }] } })
    throw new Error('Original membership was withdrawn while saving')
  })
  useAppStore.setState({ config, tabs: { [tab.id]: tab }, surveyProfileView: { kind: 'profile', profileId: b }, surveyProfileViewReadRecovery: null,
    surveyPageReferences: [], surveyCollectedZones: {}, surveyZoneSelection: null, mainSurface: 'survey', createSurveyBrowser: create as never,
    setSurveyProfileView: save as never, registerSurveyBrowserPage: register })
  const element = document.createElement('div'); document.body.append(element); const root = createRoot(element)
  try {
    await act(async () => root.render(<GlobalSurveySurface visible catalog={null} projection={null} selection={null} />))
    await act(async () => element.querySelector<HTMLButtonElement>('[aria-label="New webpage"]')!.click())
    if (replacement) {
      const current = useAppStore.getState().tabs[tab.id]!
      await act(async () => useAppStore.setState({ tabs: { [tab.id]: { ...current, regions: { ...current.regions,
        'region-a': { ...current.regions['region-a']!, browserId: 'replacement-browser' } as never } } } }))
    }
    const show = [...element.querySelectorAll('button')].find(button => button.textContent === 'Show original page')!
    expect(show).toBeTruthy()
    await act(async () => show.click())
    expect(create).toHaveBeenCalledTimes(1)
    expect(createNative).not.toHaveBeenCalled(); expect(switchNative).not.toHaveBeenCalled(); expect(register).not.toHaveBeenCalled()
    expect(useAppStore.getState().surveyPageReferences).toEqual([])
    if (replacement) {
      expect(save).not.toHaveBeenCalled(); expect(useAppStore.getState().surveyZoneSelection).toBeNull()
      expect(element.textContent).toContain('cannot select a replacement Browser')
    } else {
      expect(save).toHaveBeenCalledExactlyOnceWith({ kind: 'profile', profileId: a })
      expect(useAppStore.getState().surveyZoneSelection).toEqual({ kind: 'page', regionId: 'region-a', browserId: 'browser-a' })
      const later = { kind: 'page' as const, regionId: 'region-b', browserId: 'browser-b' }
      await act(async () => { useAppStore.setState({ surveyProfileView: { kind: 'profile', profileId: b }, surveyZoneSelection: later }); finish({ reason: 'Old preference ACK unconfirmed' }) })
      expect(useAppStore.getState().surveyZoneSelection).toBe(later)
      expect(useAppStore.getState().surveyProfileView).toEqual({ kind: 'profile', profileId: b })
      expect(element.textContent).not.toContain('Old preference ACK unconfirmed')
    }
  } finally { await act(async () => root.unmount()); element.remove() }
})

it('clearing an incompatible Survey page keeps the environment select focused for continued keyboard input', async () => {
  browserProfiles.reset()
  const f = fixture()
  vi.spyOn(api.browser, 'readProfiles').mockResolvedValue({ revision: 1, sequence: 1, profiles: [profile(a), profile(b)], folders: [], views: [] })
  const create = vi.spyOn(api.browser, 'create'), switchProfile = vi.spyOn(api.browser, 'switchProfile')
  useAppStore.setState({ config, tabs: f.tabs, layouts: { resource: f.layout }, surveyProfileView: { kind: 'profile', profileId: a }, surveyProfileViewReadRecovery: null,
    surveyPageReferences: f.pages, surveyCollectedZones: {}, surveyZoneSelection: { kind: 'page', ...f.pages[0]! }, mainSurface: 'survey' })
  function CurrentSurvey() {
    const selected = useAppStore(state => state.surveyZoneSelection)
    return <GlobalSurveySurface visible catalog={f.catalog} projection={null} selection={null} pageSelection={selected && 'kind' in selected && selected.kind === 'page' ? selected : null} />
  }
  const element = document.createElement('div'); document.body.append(element); const root = createRoot(element)
  try {
    await act(async () => root.render(<CurrentSurvey />))
    const select = element.querySelector<HTMLButtonElement>('button[aria-label="Survey environment"]')!
    select.focus()
    expect(document.activeElement).toBe(select)
    await chooseField(select, 'profile:' + b)
    expect(useAppStore.getState().surveyZoneSelection).toBeNull()
    expect(useAppStore.getState().surveyProfileView).toEqual({ kind: 'profile', profileId: b })
    expect(document.activeElement).toBe(select)
    // A following environment choice still belongs to that control, with no
    // repeated focus call and no input escaping into the new start-page field.
    await chooseField(select, 'profile:' + a)
    expect(document.activeElement).toBe(select)
    expect(useAppStore.getState().surveyProfileView).toEqual({ kind: 'profile', profileId: a })
    expect(element.querySelector<HTMLInputElement>('[aria-label="Search or enter a web address"]')!.value).toBe('')
    expect(create).not.toHaveBeenCalled(); expect(switchProfile).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()); element.remove() }
})

it('switches to an open page by site in the chosen Profile without recording a search or opening another page', async () => {
  const f = fixture(), original = f.tab.regions['region-a']!
  if (original.kind !== 'browser') throw new Error('Expected the original Browser')
  original.url = 'https://reading.example.test/notes?draft=private#anchor'
  const create = vi.fn(), navigate = vi.spyOn(api.browser, 'navigate'), record = vi.spyOn(api.browser, 'recordInputHistory')
  useAppStore.setState({ config, tabs: f.tabs, layouts: { resource: f.layout }, mainSurface: 'survey', surveyCollectedZones: {},
    surveyProfileView: { kind: 'profile', profileId: a }, surveyPageReferences: f.pages, createSurveyBrowser: create, surveyZoneSelection: null })
  const element = document.createElement('div')
  document.body.append(element)
  const root = createRoot(element)
  try {
    await act(async () => root.render(<GlobalSurveySurface catalog={f.catalog} selection={null} projection={null} />))
    const trigger = element.querySelector<HTMLButtonElement>('[aria-label="Switch to an open page"]')!
    await act(async () => trigger.click())
    const menu = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Switch to an open page"]')!
    expect(menu.querySelectorAll('[role="option"]')).toHaveLength(1)
    expect(menu.textContent).toContain('reading.example.test')
    expect(menu.textContent).not.toContain('private')
    const input = menu.querySelector('input')!
    for (const [query, count] of [['absent', 0], ['READING', 1]] as const) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(menu.querySelectorAll('[role="option"]')).toHaveLength(count)
    }
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(useAppStore.getState().surveyZoneSelection).toMatchObject({ kind: 'page', ...f.pages[0] })
    expect(useAppStore.getState().tabs).toBe(f.tabs)
    expect(create).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
    expect(record).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()); element.remove() }
})

it('only looks inside the current research list on demand and targets the exact inactive Browser of a mixed Tab', async () => {
  const f = fixture(), onResearch = vi.fn(), onPage = vi.fn()
  const members = vi.fn(() => f.tab.regions)
  const unrelated = vi.fn(() => f.tab.regions)
  const tabs = { [f.tab.id]: { ...f.tab, get regions() { return members() } }, other: { ...f.tab, get regions() { return unrelated() } } }
  const element = document.createElement('div')
  document.body.append(element)
  const root = createRoot(element)
  const render = (profileId: string | undefined) => root.render(<SurveyPageFinder active profileId={profileId} current={f.pages[1]!}
    pages={new Map()} hints={new Map()} titles={new Map([['whole-research', 'Reading list']])} tabs={tabs}
    tabsByZone={new Map([['whole-research', [f.tab.id]], ['elsewhere', ['other']]])} onPage={onPage} onResearch={onResearch} />)
  try {
    await act(async () => render(a))
    expect(members).not.toHaveBeenCalled()
    const trigger = element.querySelector<HTMLButtonElement>('[aria-label="Switch to an open page"]')!
    await act(async () => trigger.click())
    const menu = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Switch to an open page"]')!
    expect(menu.querySelectorAll('[role="option"]')).toHaveLength(1)
    expect(menu.textContent).toContain('Reading list')
    expect(menu.querySelector('[aria-selected="true"]')).toBeNull()
    expect(unrelated).not.toHaveBeenCalled()
    await act(async () => menu.querySelector<HTMLButtonElement>('[role="option"]')!.click())
    expect(onResearch).toHaveBeenCalledWith('whole-research', f.tab.id, f.pages[0])
    expect(onPage).not.toHaveBeenCalled()
    await act(async () => render(b))
    await act(async () => trigger.click())
    expect(document.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain('Reading list')
    await act(async () => trigger.click())
    members.mockClear()
    await act(async () => render(undefined))
    await act(async () => trigger.click())
    expect(document.querySelector('[role="dialog"] [role="option"]')).toBeNull()
    expect(members).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()); element.remove() }
})

it.each(['saved', 'failed', 'moved'] as const)('reveals an attached Browser before its position receipt and respects later navigation (%s)', async result => {
  const f = fixture(), page = f.pages[0]!
  const tab = { ...f.tab, space: { spaceId: 'original-space', zoneId: 'whole-research' } }
  const zone = { ...f.catalog.zones[0]!, workspaceId: 'resource' }
  let finish!: () => void, fail!: (error: Error) => void
  const checkpoint = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject })
  const register = vi.fn<typeof initial.registerSurveyBrowserPage>(async reference => ({ reference, outcome: 'registered', issues: [], save: null }))
  const create = vi.fn<typeof initial.createSurveyBrowser>(input => createSurveyBrowser({
    get: useAppStore.getState, prepareZone: () => zone, checkpointPreparation: () => checkpoint
  }, { ...input, workspaceId: 'resource', preparation: {
    zone, entry: 'page', mode: 'normal', profileId: a, url: input.url, membership: [],
    reference: { displayWorkspaceId: 'resource', groupId: 'original-group', tabId: tab.id, regionId: page.regionId },
    surface: tab.regions[page.regionId]!, createdBrowser: { id: page.browserId, profileId: a, mode: 'normal', navigationId: 'original' }
  } }))
  useAppStore.setState({ config, tabs: { [tab.id]: tab }, layouts: { resource: f.layout }, mainSurface: 'survey',
    surveyPageReferences: [], surveyCollectedZones: {}, surveyProfileView: { kind: 'profile', profileId: a },
    surveyProfileViewReadRecovery: null, surveyZoneSelection: null, createSurveyBrowser: create, registerSurveyBrowserPage: register })
  const element = document.createElement('div')
  document.body.append(element)
  const root = createRoot(element)
  try {
    await act(async () => root.render(<GlobalSurveySurface visible catalog={f.catalog} projection={null} selection={null} />))
    await act(async () => element.querySelector<HTMLButtonElement>('[aria-label="New webpage"]')!.click())
    expect(register).not.toHaveBeenCalled()
    expect(useAppStore.getState().surveyZoneSelection).toEqual({ kind: 'page', ...page })
    expect(useAppStore.getState().surveyPageReferences).toEqual([])
    const later = { kind: 'page' as const, ...f.pages[1]! }
    if (result === 'moved') await act(async () => useAppStore.getState().setSurveyZoneSelection(later))
    await act(async () => {
      if (result === 'failed') fail(new Error('Position write unavailable'))
      else finish()
    })
    expect(create).toHaveBeenCalledTimes(1)
    expect(register).toHaveBeenCalledTimes(result === 'failed' ? 0 : 1)
    expect(useAppStore.getState().surveyZoneSelection).toEqual(result === 'moved' ? later : { kind: 'page', ...page })
    if (result === 'failed') {
      expect(element.textContent).toContain('Position write unavailable')
      expect(element.textContent).not.toContain('Browser could not open')
    }
  } finally { await act(async () => { finish(); root.unmount() }); element.remove() }
})
