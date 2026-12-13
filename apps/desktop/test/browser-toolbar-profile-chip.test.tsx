// @vitest-environment happy-dom
import { deferred } from './helpers/deferred'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserProfileList, BrowserProfileSummary } from '../src/shared/contracts'

const port = vi.hoisted(() => {
  const listeners = new Set<(list: BrowserProfileList) => void>()
  let list: BrowserProfileList = { revision: 1, sequence: 1, folders: [], views: [], profiles: [] }
  return {
    listeners, set(next: BrowserProfileList) { list = next },
    readProfiles: vi.fn(async () => list),
    onProfilesChanged: vi.fn((listener: (list: BrowserProfileList) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }),
    switchProfile: vi.fn<typeof import('../src/renderer/src/lib/api').api.browser.switchProfile>()
  }
})
vi.mock('../src/renderer/src/lib/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/renderer/src/lib/api')>()
  return { ...actual, api: { ...actual.api, browser: { ...actual.api.browser, ...port } } }
})

import { browserProfiles } from '../src/renderer/src/lib/browser-profiles'
import { BrowserProfileChip } from '../src/renderer/src/components/BrowserProfileChip'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { SettingsNavigation } from '../src/renderer/src/components/SettingsNavigation'

const personal: BrowserProfileSummary = { revision: 'personal-token', id: 'p-personal', label: 'Personal', createdAt: 1, isDefault: true, source: null }
const client: BrowserProfileSummary = { revision: 'client-token', id: 'p-client', label: 'Northwind client', createdAt: 2, isDefault: false, source: null }

const originalState = useAppStore.getState()
let root: Root, container: HTMLDivElement
const open = vi.fn()
function OriginalBrowserChrome({ props }: { props: Partial<Parameters<typeof BrowserProfileChip>[0]> }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const surface = useAppStore(state => state.tabs.t1?.regions.r1)
  return <SettingsNavigation.Provider value={{ open } as never}>
    <form className="browser-toolbar"><BrowserProfileChip browserId="b1" regionId="r1" profileId={surface?.kind === 'browser' ? surface.profileId : 'p-client'} control={undefined} noticeHost={host} {...props} /></form>
    <div className="browser-profile-service" ref={setHost} />
  </SettingsNavigation.Provider>
}
async function mount(props: Partial<Parameters<typeof BrowserProfileChip>[0]> = {}) {
  await act(async () => root.render(<OriginalBrowserChrome props={props} />))
}

async function openMenu() {
  const trigger = document.querySelector<HTMLButtonElement>('.browser-profile-chip')!
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}
const items = () => [...document.querySelectorAll<HTMLElement>('.browser-profile-switcher [role="menuitem"]')]

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  browserProfiles.reset(); port.listeners.clear(); port.switchProfile.mockReset(); open.mockClear()
  const native = (profileId: string) => ({ id: 'b1', profileId, mode: 'normal' as const, url: 'https://generic.invalid/', title: 'Original page',
    navigationId: profileId + '-document', canGoBack: false, canGoForward: false, loading: false, viewport: 'responsive' as const, error: null, driving: false, appLinkPrompt: null })
  port.switchProfile.mockImplementation(async (id, profileId) => {
    const browser = { ...native(profileId), id }
    useAppStore.getState().applyBrowserEvent({ type: 'updated', browser })
    return { id, profileId, mode: browser.mode, navigationId: browser.navigationId }
  })
  useAppStore.setState(originalState, true)
  useAppStore.setState({ tabs: { t1: createWorkbenchTab('t1', { ...native('p-client'), regionId: 'r1', browserId: 'b1', kind: 'browser', workspaceId: 'resource' }) },
    surveyPageReferences: [], surveyPageReadRecovery: null })
  port.set({ revision: 1, sequence: 1, folders: [], views: [], profiles: [personal, client] })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); useAppStore.setState(originalState, true) })

describe('Browser toolbar Profile chip', () => {
  it('names the exact Profile of this Browser with its mark', async () => {
    await mount()
    const chip = container.querySelector('.browser-profile-chip')!
    expect(chip.getAttribute('aria-label')).toBe('Profile: Northwind client')
    expect(chip.querySelector('.profile-mark')?.textContent).toBe('N')
  })

  it('stays out of the way with a single Profile, a private page or no list yet', async () => {
    port.set({ revision: 1, sequence: 1, folders: [], views: [], profiles: [personal] })
    await mount({ profileId: 'p-personal' })
    expect(container.querySelector('.browser-profile-chip')).toBeNull()
    browserProfiles.reset(); port.set({ revision: 2, sequence: 2, folders: [], views: [], profiles: [personal, client] })
    await mount({ profileId: null })
    expect(container.querySelector('.browser-profile-chip')).toBeNull()
  })

  it('switches through the original Browser owner and opens Settings from the menu', async () => {
    await mount()
    await openMenu()
    expect(items().map(item => item.textContent)).toEqual(['PPersonalDefault', 'NNorthwind client', 'Manage Browser Profiles…'])
    await act(async () => items()[0]!.click())
    expect(port.switchProfile).toHaveBeenCalledExactlyOnceWith('b1', 'p-personal')
    await openMenu()
    await act(async () => items()[2]!.click())
    expect(open).toHaveBeenCalledWith('browser-profiles')
  })

  it.each(['p-third', 'p-client'])('lets a later choice of %s supersede an uncommitted switch on the same Browser', async target => {
    const third = { ...client, id: 'p-third', label: 'Third' }
    port.set({ revision: 2, sequence: 2, folders: [], views: [], profiles: [personal, client, third] })
    const pending = deferred<Awaited<ReturnType<typeof port.switchProfile>>>()
    port.switchProfile.mockReturnValueOnce(pending.promise)
    await mount(); await openMenu()
    await act(async () => items()[0]!.click())
    expect(port.switchProfile).toHaveBeenCalledExactlyOnceWith('b1', personal.id)
    expect(container.querySelector('.browser-profile-chip')?.getAttribute('aria-label')).toContain('Switching to Personal… Current Profile: Northwind client')
    // Let Radix finish restoring focus from the first selection before reopening.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    await openMenu()
    expect(items()[0]!.getAttribute('aria-disabled')).toBe('true')
    expect(items()[0]!.textContent).toContain('Switching')
    await act(async () => items().find(item => item.dataset.profileId === target)!.click())
    await act(async () => pending.reject(new Error('Superseded')))
    expect(port.switchProfile).toHaveBeenNthCalledWith(2, 'b1', target)
    expect(useAppStore.getState().tabs.t1!.regions.r1).toMatchObject({ profileId: target })
    expect(container.querySelector('.browser-profile-chip')?.getAttribute('aria-label')).toBe('Profile: ' + (target === third.id ? third.label : client.label))
    expect(container.textContent).not.toContain('Switch reply unconfirmed')
  })

  it('an Agent-held Browser lists Profiles but cannot switch', async () => {
    await mount({ control: { owner: 'agent', activeOperationId: null, revision: 1, inputIsolation: 'isolated' } as never })
    await openMenu()
    const other = items().find(item => item.textContent?.includes('Personal'))!
    expect(other.getAttribute('aria-disabled') ?? other.getAttribute('data-disabled')).not.toBeNull()
    expect(document.querySelector('.browser-profile-switcher')?.textContent).toContain('Take control to switch Profile')
    await act(async () => other.click())
    expect(port.switchProfile).not.toHaveBeenCalled()
  })

  it('a refused switch returns to the original Profile, and Retry asks again for the same target', async () => {
    port.switchProfile.mockRejectedValueOnce(Object.assign(new Error('Take control first'), { code: 'BROWSER_AGENT_CONTROL_ACTIVE' }))
    await mount()
    await openMenu()
    await act(async () => items()[0]!.click())
    expect(container.querySelector('.browser-profile-chip')?.getAttribute('aria-label')).toBe('Profile: Northwind client')
    expect(container.querySelector('.browser-profile-chip__failure')?.textContent).toContain('Couldn’t switch')
    const retry = [...container.querySelectorAll<HTMLButtonElement>('.browser-profile-chip__failure button')].find(button => button.textContent === 'Retry')!
    await act(async () => retry.click())
    expect(port.switchProfile).toHaveBeenNthCalledWith(2, 'b1', 'p-personal')
    expect(container.textContent).not.toContain('Couldn’t switch')
    expect(useAppStore.getState().tabs.t1!.regions.r1).toMatchObject({ profileId: 'p-personal' })
  })

  it('dismisses a failed switch without sending another switch request', async () => {
    port.switchProfile.mockRejectedValueOnce(Object.assign(new Error('Take control first'), { code: 'BROWSER_AGENT_CONTROL_ACTIVE' }))
    await mount()
    await openMenu()
    await act(async () => items()[0]!.click())
    const dismiss = container.querySelector<HTMLButtonElement>('.browser-profile-chip__failure button[aria-label="Dismiss"]')!
    expect(dismiss.querySelector('[data-semantic-icon="action.close"]')).not.toBeNull()
    await act(async () => dismiss.click())
    expect(container.querySelector('.browser-profile-chip__failure')).toBeNull()
    expect(port.switchProfile).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.browser-profile-chip')?.getAttribute('aria-label')).toBe('Profile: Northwind client')
  })

  it('keeps a failed Survey save in the original service row and repairs only metadata without replaying Native', async () => {
    const reference = { regionId: 'r1', browserId: 'b1' }
    const register = vi.fn()
      .mockResolvedValueOnce({ reference, outcome: 'partial', save: null, issues: [{ step: 'save', code: 'SURVEY_PAGE_SAVE_UNCONFIRMED',
        message: 'The original reference save reply is unavailable. '.repeat(12), recovery: 'Retry only this exact Survey reference; the confirmed page stays available.' }] })
      .mockResolvedValue({ reference, outcome: 'registered', save: null, issues: [] })
    useAppStore.setState({ registerSurveyBrowserPage: register })
    await mount(); await openMenu()
    await act(async () => items()[0]!.click())
    const notice = container.querySelector('[data-survey-profile-registration="b1"]')!
    expect(notice).toBeTruthy()
    expect(notice.closest('.browser-toolbar')).toBeNull()
    expect(container.querySelector('.browser-profile-service')!.contains(notice)).toBe(true)
    expect(container.querySelector('.browser-toolbar')!.textContent).not.toContain('Survey save unconfirmed')
    expect(notice.textContent).toContain('Survey save unconfirmed')
    expect(notice.querySelector('details')?.textContent).toContain('The original reference save reply is unavailable.')
    const retry = [...notice.querySelectorAll('button')].find(button => button.textContent === 'Retry Survey registration')!
    await act(async () => retry.click())
    expect(register).toHaveBeenCalledTimes(2)
    expect(port.switchProfile).toHaveBeenCalledExactlyOnceWith('b1', 'p-personal')
    expect(container.querySelector('[data-survey-profile-registration]')).toBeNull()
    expect(useAppStore.getState().tabs.t1!.regions.r1).toMatchObject({ profileId: 'p-personal' })
  })

  it('says the Profile is unknown when the list cannot be read, instead of hiding it', async () => {
    port.readProfiles.mockRejectedValueOnce(new Error('EACCES'))
    await mount()
    expect(container.querySelector('.browser-profile-chip--unknown')?.textContent).toBe('Profile unknown')
    expect(container.querySelector('.browser-profile-chip--unknown')?.getAttribute('title')).toContain('EACCES')
  })
})

it('metadata-only recovery stays visible when the original Profile directory legitimately narrows to the one remaining current Profile', async () => {
  const reference = { regionId: 'r1', browserId: 'b1' }
  const register = vi.fn()
    .mockResolvedValueOnce({ reference, outcome: 'partial', save: null, issues: [{ step: 'save', code: 'SURVEY_PAGE_SAVE_UNCONFIRMED',
      message: 'Original metadata save unconfirmed', recovery: 'Retry only the original reference' }] })
    .mockResolvedValue({ reference, outcome: 'registered', save: null, issues: [] })
  useAppStore.setState({ registerSurveyBrowserPage: register })
  await mount(); await openMenu()
  await act(async () => items()[0]!.click())
  expect(container.querySelector('[data-survey-profile-registration="b1"]')).not.toBeNull()
  await act(async () => {
    const next = { revision: 2, sequence: 2, folders: [], views: [], profiles: [personal] }
    port.set(next)
    for (const listener of port.listeners) listener(next)
  })
  expect(useAppStore.getState().tabs.t1!.regions.r1).toMatchObject({ profileId: 'p-personal' })
  expect(port.switchProfile).toHaveBeenCalledExactlyOnceWith('b1', 'p-personal')
  const notice = container.querySelector('[data-survey-profile-registration="b1"]')
  expect(notice, 'A smaller directory can hide the identity picker, but cannot remove recovery for the already accepted binding').not.toBeNull()
  const retry = [...notice!.querySelectorAll('button')].find(button => button.textContent === 'Retry Survey registration')!
  await act(async () => retry.click())
  expect(register).toHaveBeenCalledTimes(2)
  expect(port.switchProfile).toHaveBeenCalledTimes(1)
})

it('a lost switch ACK before the exact Main update retains metadata recovery after that delayed update without replaying Native', async () => {
  const reference = { regionId: 'r1', browserId: 'b1' }
  const confirmedMain = { id: 'b1', profileId: 'p-personal', mode: 'normal' as const, url: 'https://generic.invalid/', title: 'Original committed Main page',
    navigationId: 'main-committed-before-delayed-event', canGoBack: false, canGoForward: false, loading: false, viewport: 'responsive' as const,
    error: null, driving: false, appLinkPrompt: null }
  const register = vi.fn().mockResolvedValue({ reference, outcome: 'registered', save: null, issues: [] })
  useAppStore.setState({ registerSurveyBrowserPage: register })
  port.switchProfile.mockImplementationOnce(async () => { throw new Error('Switch reply lost after original Main commit, before Renderer updated event') })
  await mount(); await openMenu()
  await act(async () => items()[0]!.click())
  const afterCatch = useAppStore.getState().tabs.t1!.regions.r1
  expect(afterCatch).toMatchObject({ profileId: 'p-client' })
  expect(container.textContent).toContain('Switch reply unconfirmed')
  expect(container.textContent).not.toContain('current environment observed')
  // Deliver the original Main's exact updated event only after the rejected ACK
  // has reached the real Chip/Store. This is a controlled protocol boundary,
  // while the separate Native attempt proves the corresponding physical Main commit.
  await act(async () => useAppStore.getState().applyBrowserEvent({ type: 'updated', browser: confirmedMain }))
  const retry = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => ['Retry', 'Retry Survey registration'].includes(button.textContent ?? ''))
  expect(retry, 'The original unknown switch operation needs an explicit recovery action').toBeTruthy()
  await act(async () => retry!.click())
  expect(port.switchProfile).toHaveBeenCalledExactlyOnceWith('b1', 'p-personal')
  expect(useAppStore.getState().tabs.t1!.regions.r1).toMatchObject({ profileId: 'p-personal' })
  expect(register, 'After Main confirms the original target, explicit recovery must reach metadata repair rather than become an inert same-Profile Native retry').toHaveBeenCalledTimes(1)
})
