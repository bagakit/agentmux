// @vitest-environment happy-dom
import { deferred } from './helpers/deferred'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { act, useState } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
// Unrelated surfaces stay outside this input slice. The three callers and shared input are real.
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => null }))
vi.mock('../src/renderer/src/components/WorkspaceWorkbench', () => ({ WorkspaceWorkbench: () => null }))
vi.mock('../src/renderer/src/components/BrowserToolsPanel', () => ({ BrowserToolsPanel: () => null }))
import { BrowserPane } from '../src/renderer/src/components/BrowserPane'
import { launcherProjectTools } from '../src/renderer/src/lib/launcher-project-tools'
import { LauncherSecondarySurfaces } from '../src/renderer/src/components/LauncherSecondarySurfaces'
import { GlobalSurveySurface } from '../src/renderer/src/components/GlobalSurveySurface'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { initializeLauncherState, useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout } from '@agentmux/layout'
import { composerConfig } from './helpers/composer-dom-fixture'

const workspace = composerConfig.workspaces[0]!
const tab = { id: 'page', browserId: 'page', regionId: 'page', kind: 'browser' as const, workspaceId: workspace.id,
  mode: 'normal' as const, profileId: 'confirmed-profile', navigationId: 'nav', url: 'https://example.test/original', title: 'Original page',
  loading: false, canGoBack: false, canGoForward: false, viewport: 'responsive' as const, driving: false, appLinkPrompt: null, error: null }
const snapshot = { scope: { workspaceId: workspace.id, profileId: tab.profileId }, entries: [{ text: 'original search', submittedAt: 1 }] }
const initial = useAppStore.getState(), launcherInitial = useLauncherState.getState()
let container: HTMLDivElement, root: Root
beforeEach(async () => {
  vi.spyOn(api.ui, 'readWorkbenchState').mockResolvedValue(JSON.stringify({ state: {}, version: 1, desktopFragments: { launcher: null } }))
  await initializeLauncherState()
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  useAppStore.setState({ config: composerConfig, activeWorkspaceId: workspace.id, tabs: {}, layouts: { [workspace.id]: createWorkspaceLayout('group', []) },
    mainSurface: 'survey', surveyZoneSelection: null, surveyCollectedZones: {}, surveyToolsOpen: false, toolsOpen: false, workbenchNavigationInputPolicy: 'preserve',
    scratchTopicSnapshots: {}, refreshScratchTopics: vi.fn(async () => {}), setSurveyZoneCollected: vi.fn(() => true), reportError: vi.fn(),
    executeControl: vi.fn(async () => ({ operation: 'browser.history', operations: [] }) as never) })
  useLauncherState.setState({ drafts: {}, sections: {} })
  vi.spyOn(api.browser, 'listInputHistory').mockResolvedValue(snapshot)
  vi.spyOn(api.browser, 'recordInputHistory').mockResolvedValue({ ...snapshot, outcome: 'recorded' })
  vi.spyOn(api.browser, 'navigate').mockResolvedValue(undefined)
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); document.getElementById('agentmux-window-overlay-host')?.remove()
  useAppStore.setState(initial, true); useLauncherState.setState(launcherInitial, true); vi.restoreAllMocks()
})
async function fill(value: string) {
  const input = container.querySelector<HTMLInputElement>('input[role="combobox"]'); expect(input).not.toBeNull()
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input!.dispatchEvent(new Event('input', { bubbles: true })) })
}
async function submit() {
  const form = container.querySelector('input[role="combobox"]')?.closest('form'); expect(form).not.toBeNull()
  await act(async () => form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
}
async function inspectInputContextMenu() {
  const input = container.querySelector<HTMLInputElement>('input[role="combobox"]'); expect(input).not.toBeNull()
  const readsBeforeFocus = vi.mocked(api.browser.listInputHistory).mock.calls.length
  await act(async () => { input!.focus(); input!.click() })
  const requests = vi.mocked(api.browser.listInputHistory).mock.calls.slice(readsBeforeFocus)
  expect(requests.map(([, scope]) => scope)).toEqual(['saved', undefined])
  expect(requests[0]?.[0]).toEqual(requests[1]?.[0])
  // React delegates at this root; test the original event above that boundary.
  const bubbled = vi.fn(); document.body.addEventListener('contextmenu', bubbled)
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
  await act(async () => input!.dispatchEvent(event))
  document.body.removeEventListener('contextmenu', bubbled)
  expect(event.defaultPrevented).toBe(false); expect(bubbled).not.toHaveBeenCalled()
}

it.each(['toolbar', 'survey blank'] as const)('the actual BrowserPane %s uses confirmed resource history and native right-click while navigating the human input', async mode => {
  const current = mode === 'toolbar' ? tab : { ...tab, url: 'about:blank' }
  await act(async () => root.render(<BrowserPane tab={current} visible regionSplitSurface={mode === 'survey blank' ? 'survey' : 'space'} />))
  expect(container.querySelectorAll('input[role="combobox"]')).toHaveLength(1)
  await inspectInputContextMenu()
  expect(api.browser.listInputHistory).toHaveBeenCalledWith({ kind: 'browser', browserId: 'page', profileId: 'confirmed-profile' })
  await fill('human search ? original#fragment'); await submit()
  expect(api.browser.navigate).toHaveBeenCalledExactlyOnceWith('page', 'human search ? original#fragment')
  expect(api.browser.recordInputHistory).toHaveBeenCalledExactlyOnceWith({ kind: 'browser', browserId: 'page', profileId: 'confirmed-profile' }, 'human search ? original#fragment')
})

it('counts a manual Survey visit only after successful address navigation on the original page', async () => {
  const opened = vi.spyOn(useAppStore.getState(), 'recordSurveyPageOpen')
  const link = vi.spyOn(api.ui, 'openObjectLink').mockResolvedValue(undefined)
  const pending = deferred<void>()
  vi.mocked(api.browser.navigate).mockRejectedValueOnce(new Error('Navigation rejected')).mockReturnValueOnce(pending.promise)
  const current = { ...tab, regionId: 'original-region' }
  await act(async () => root.render(<BrowserPane tab={current} visible />))
  await fill('amux:object'); await submit()
  expect(link).toHaveBeenCalledOnce()
  await fill('refused query'); await submit()
  expect(container.textContent).toContain('Navigation rejected')
  await fill('accepted query'); await submit()
  expect(api.browser.navigate).toHaveBeenCalledTimes(2)
  expect(opened).not.toHaveBeenCalled()
  await act(async () => pending.resolve())
  expect(opened).toHaveBeenCalledExactlyOnceWith({ browserId: current.browserId, regionId: current.regionId })
})

it('a late real BrowserPane navigation update preserves a newer human draft and selection', async () => {
  await act(async () => root.render(<BrowserPane tab={tab} visible />))
  await fill('submitted'); await submit(); await fill('editing the next address')
  const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!; input.setSelectionRange(3, 7)
  await act(async () => root.render(<BrowserPane tab={{ ...tab, url: 'https://example.test/late' }} visible />))
  expect(input.value).toBe('editing the next address'); expect([input.selectionStart, input.selectionEnd]).toEqual([3, 7])
  await act(async () => root.render(<BrowserPane tab={{ ...tab, id: 'different', browserId: 'different', regionId: 'different', url: 'https://example.test/other' }} visible />))
  expect(container.querySelector<HTMLInputElement>('input[role="combobox"]')!.value).toBe('https://example.test/other')

})

it('selects the current address on the first plain click only, preserving drag and composing selections', async () => {
  await act(async () => root.render(<BrowserPane tab={tab} visible />))
  const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!
  async function click(start: number, end: number, detail = 1) {
    await act(async () => {
      input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail }))
      input.focus()
      input.setSelectionRange(start, end)
      input.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail }))
    })
    return [input.selectionStart, input.selectionEnd]
  }
  expect(await click(7, 7)).toEqual([0, tab.url.length])
  expect(await click(5, 5)).toEqual([5, 5])
  await act(async () => input.blur())
  expect(await click(4, 9)).toEqual([4, 9])
  await act(async () => input.blur())
  expect(await click(2, 8, 2)).toEqual([2, 8])
  await act(async () => { input.blur(); input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
  expect(await click(1, 1)).toEqual([1, 1])
  expect(api.browser.navigate).not.toHaveBeenCalled()
})

it('shows the current page outside editing and returns the exact draft selection after history navigation', async () => {
  const previous = { ...tab, url: 'https://previous.test/', navigationId: 'previous' }
  const back = vi.spyOn(api.browser, 'back').mockResolvedValue(undefined)
  await act(async () => root.render(<BrowserPane tab={{ ...tab, canGoBack: true }} visible />))
  const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!
  await act(async () => input.focus())
  await fill('new unused address')
  input.setSelectionRange(2, 8, 'backward')
  await act(async () => input.blur())
  expect(input.value).toBe(tab.url)
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Back"]')!.click())
  expect(back).toHaveBeenCalledExactlyOnceWith(tab.browserId)
  await act(async () => root.render(<BrowserPane tab={previous} visible />))
  expect(input.value).toBe(previous.url)
  await act(async () => input.focus())
  expect(input.value).toBe('new unused address')
  expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([2, 8, 'backward'])
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(input.value).toBe(previous.url)
  expect(api.browser.recordInputHistory).not.toHaveBeenCalled()
  expect(api.browser.navigate).not.toHaveBeenCalled()
})

it.each(['first query', 'new query'])('does not record or silently resend “%s” while an earlier navigation is unconfirmed', async draft => {
  const pending = deferred<void>()
  vi.mocked(api.browser.navigate).mockReturnValueOnce(pending.promise)
  await act(async () => root.render(<BrowserPane tab={tab} visible />))
  const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!
  const enter = () => act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  await act(async () => input.focus())
  await fill('first query'); await enter()
  if (draft !== input.value) await fill(draft)
  await enter()
  expect(input.disabled).toBe(false)
  expect(input.value).toBe(draft)
  expect(container.textContent).toContain('Address not sent')
  expect(document.querySelector('[aria-label="Browser input history"]')).toBeNull()
  await act(async () => pending.resolve())
  expect(input.value).toBe(draft)
  expect(container.textContent).toContain('Address not sent')
  expect(api.browser.navigate).toHaveBeenCalledExactlyOnceWith(tab.browserId, 'first query')
  expect(api.browser.recordInputHistory).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ browserId: tab.browserId }), 'first query')
  await enter()
  expect(container.textContent).not.toContain('Address not sent')
  expect(api.browser.navigate).toHaveBeenCalledTimes(2)
  expect(api.browser.navigate).toHaveBeenLastCalledWith(tab.browserId, draft)
  expect(api.browser.recordInputHistory).toHaveBeenCalledTimes(2)
  expect(api.browser.recordInputHistory).toHaveBeenLastCalledWith(expect.objectContaining({ browserId: tab.browserId }), draft)
})

it('the actual Launcher input shares resource history and right-click without waiting for a history save', async () => {
  const create = vi.fn(async () => {}); useAppStore.setState({ createBrowser: create })
  vi.mocked(api.browser.recordInputHistory).mockRejectedValueOnce(new Error('history unavailable'))
  await act(async () => root.render(<LauncherSecondarySurfaces projectTools={launcherProjectTools(composerConfig.workspaces[0], composerConfig, false, undefined)} workspace={workspace} tabGroupId="group" launcherRef={{ tabId: 'launcher', regionId: 'region' }} launcherId="launcher"
    sections={{ agents: 'hidden', terminal: 'hidden', browser: 'expanded', note: 'hidden' }} onSectionChange={vi.fn()} warmPreview={{ session: null, pending: false, slotHeld: false, state: 'idle' }}
    terminalThemeId="graphite" terminalFontSize={12} visible busy={null} onRun={async (_kind, action) => { await action() }} />))
  await inspectInputContextMenu(); expect(api.browser.listInputHistory).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: workspace.id })
  await fill('human launcher search'); await submit()
  expect(create).toHaveBeenCalledExactlyOnceWith('group', { tabId: 'launcher', regionId: 'region' }, 'human launcher search')
  expect(api.browser.recordInputHistory).toHaveBeenCalledExactlyOnceWith({ kind: 'workspace', workspaceId: workspace.id }, 'human launcher search')
  expect(container.textContent).toContain('history unavailable')
})

it('the actual Global Survey start form records one human submission and dispatches the original page-creation request', async () => {
  const scratch = { ...workspace, id: SCRATCH_WORKSPACE_ID }
  const create = vi.fn(async () => { throw new Error('Original page-creation owner is unavailable in this entry-point fixture') })
  useAppStore.setState({ config: { ...composerConfig, workspaces: [scratch] }, layouts: { [scratch.id]: createWorkspaceLayout('group') }, createSurveyBrowser: create })
  await act(async () => root.render(<GlobalSurveySurface catalog={null} projection={null} selection={null} />))
  await inspectInputContextMenu(); expect(api.browser.listInputHistory).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: scratch.id })
  await fill('human survey search'); expect(api.browser.recordInputHistory).not.toHaveBeenCalled(); await submit()
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspaceId: scratch.id, url: 'human survey search' }))
  expect(api.browser.recordInputHistory).toHaveBeenCalledExactlyOnceWith({ kind: 'workspace', workspaceId: scratch.id }, 'human survey search')
})

it('the actual compact Browser header expands its original input and only its human form submission creates and records', async () => {
  const create = vi.fn(async () => {}); useAppStore.setState({ createBrowser: create })
  useLauncherState.getState().setDraft('launcher', 'browser', 'kept compact draft')
  function CompactLauncher() {
    const [mode, setMode] = useState<'collapsed' | 'expanded' | 'hidden'>('collapsed')
    return <LauncherSecondarySurfaces projectTools={launcherProjectTools(composerConfig.workspaces[0], composerConfig, false, undefined)} workspace={workspace} tabGroupId="group" launcherRef={{ tabId: 'launcher', regionId: 'region' }} launcherId="launcher"
      sections={{ agents: 'hidden', terminal: 'hidden', browser: mode, note: 'hidden' }} onSectionChange={(section, next) => { if (section === 'browser') setMode(next) }}
      warmPreview={{ session: null, pending: false, slotHeld: false, state: 'idle' }} terminalThemeId="graphite" terminalFontSize={12} visible busy={null}
      onRun={async (_kind, action) => { await action() }} />
  }
  await act(async () => root.render(<CompactLauncher />))
  expect(container.querySelector('input[role="combobox"]')).toBeNull()
  expect(container.querySelector('[aria-label="Open Browser"]')).toBeNull()
  const expand = container.querySelector<HTMLButtonElement>('[aria-label="Expand Browser"]'); expect(expand).not.toBeNull()
  await act(async () => expand!.click())
  expect(container.querySelector<HTMLInputElement>('input[role="combobox"]')?.value).toBe('kept compact draft')
  expect(create).not.toHaveBeenCalled(); expect(api.browser.recordInputHistory).not.toHaveBeenCalled()
  await submit()
  expect(create).toHaveBeenCalledExactlyOnceWith('group', { tabId: 'launcher', regionId: 'region' }, 'kept compact draft')
  expect(api.browser.recordInputHistory).toHaveBeenCalledExactlyOnceWith({ kind: 'workspace', workspaceId: workspace.id }, 'kept compact draft')
})

it('keeps the query visible inside history actions and restores the page location only on actual exit', async () => {
  await act(async () => root.render(<BrowserPane tab={tab} visible />))
  const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!
  await act(async () => { input.focus(); input.click() })
  const key = (node: Element, key: string, altKey = false) => act(async () => {
    node.dispatchEvent(new KeyboardEvent('keydown', { key, altKey, bubbles: true, cancelable: true }))
  })
  await key(input, 'ArrowDown')
  await key(input, 'Tab')
  const panel = document.querySelector<HTMLElement>('[aria-label="Browser input history"]')!
  const edit = panel.querySelector<HTMLButtonElement>('button[name=edit]')!
  expect(document.activeElement).toBe(edit)
  await key(edit, 'Escape')
  expect(document.activeElement).toBe(input)
  await fill('unmatched draft')
  await key(input, 'ArrowDown', true)
  expect(document.activeElement).toBe(panel.querySelector('header button'))
  expect(input.value).toBe('unmatched draft')
  await act(async () => container.querySelector<HTMLButtonElement>('button:not([disabled])')!.focus())
  expect(panel.isConnected).toBe(false)
  expect(input.value).toBe(tab.url)
  await act(async () => input.focus())
  expect(input.value).toBe('unmatched draft')
  expect(api.browser.navigate).not.toHaveBeenCalled()
})
