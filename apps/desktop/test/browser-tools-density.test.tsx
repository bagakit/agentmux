const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createWorkspaceLayout } from '@agentmux/layout'
import { beforeEach, expect, it, vi } from 'vitest'
import type { BrowserProfileSummary } from '../src/shared/contracts.js'
import type { BrowserAnnotation } from '../src/renderer/src/lib/browser-annotations.js'
import { BrowserToolsPanel } from '../src/renderer/src/components/BrowserToolsPanel'
import { BrowserProfileChip } from '../src/renderer/src/components/BrowserProfileChip'
import { SettingsNavigation } from '../src/renderer/src/components/SettingsNavigation'
import { BrowserProfilesSettingsPane } from '../src/renderer/src/components/settings/BrowserProfilesSettingsPane'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { browserProfiles } from '../src/renderer/src/lib/browser-profiles'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const workspace = composerConfig.workspaces[0]!
const openSettings = vi.fn()
const deleteBrowserAnnotation = vi.fn(), clearBrowserAnnotations = vi.fn()
const appendAgentComposerDraft = vi.fn(), selectSession = vi.fn()
const browser = { id: 'browser-tools', browserId: 'browser-tools', regionId: 'region-tools', workspaceId: workspace.id,
  kind: 'browser' as const, navigationId: 'navigation-tools', profileId: 'default', title: 'Current page', url: 'https://example.test/',
  loading: false, canGoBack: true, canGoForward: false, viewport: 'responsive' as const, driving: false, appLinkPrompt: null, error: null }
const profile: BrowserProfileSummary = { id: 'default', revision: 'default-revision', label: 'Default', createdAt: 1, isDefault: true, source: null }
const workProfile: BrowserProfileSummary = { ...profile, id: 'work', revision: 'work-revision', label: 'Work', isDefault: false }
const annotation: BrowserAnnotation = { id: 'note-current', workspaceId: workspace.id, browserId: browser.id,
  navigationId: browser.navigationId, note: 'Current page note', selection: {
    browserId: browser.id, navigationId: browser.navigationId, pageTitle: browser.title, pageUrl: browser.url,
    tagName: 'button', role: 'button', accessibleName: 'Continue', selector: 'button.continue', text: 'Continue',
    nearbyText: [], attributes: {}, html: '<button>Continue</button>',
    rectViewport: { x: 1, y: 2, width: 30, height: 20 }, rectPage: { x: 1, y: 2, width: 30, height: 20 }, isFixed: false
  } }
const stale: BrowserAnnotation = { ...annotation, id: 'note-stale', navigationId: 'navigation-old', note: 'Old page note',
  selection: { ...annotation.selection, navigationId: 'navigation-old' } }
beforeEach(() => {
  vi.clearAllMocks()
  browserProfiles.reset()
  useAppStore.setState({
    activeWorkspaceId: workspace.id,
    layouts: { [workspace.id]: createWorkspaceLayout('pane-tools', ['tab-tools']) },
    tabs: { 'tab-tools': createWorkbenchTab('tab-tools', browser) },
    sessions: [composerSession('agent-1'), composerSession('agent-2')],
    browserAnnotationsByBrowserId: { [browser.id]: [annotation, stale] },
    deleteBrowserAnnotation, clearBrowserAnnotations, appendAgentComposerDraft, selectSession
  })
  vi.spyOn(api.browser, 'readProfiles').mockResolvedValue({ revision: 1, sequence: 1, profiles: [profile, workProfile], folders: [], views: [] })
  vi.spyOn(api.config, 'save').mockImplementation(async next => next)
})

async function mount() {
  await dom.render(<SettingsNavigation.Provider value={{ open: openSettings } as never}>
    <BrowserToolsPanel workspace={workspace} visible />
  </SettingsNavigation.Provider>)
  return dom.container
}
async function profileSettings() {
  await mount()
  await dom.click('.browser-profiles__manage')
  expect(openSettings).toHaveBeenCalledExactlyOnceWith('browser-profiles')
  await dom.render(<BrowserProfilesSettingsPane active />)
}
async function openMenu(button: HTMLElement) {
  expect(button).toBeDefined()
  await dom.press('ArrowDown', {}, button)
  expect(document.querySelector('[role="menu"]')).not.toBeNull()
}
async function openImport() {
  await profileSettings()
  await openMenu([...dom.container.querySelectorAll<HTMLButtonElement>('.settings-pane-toolbar button')]
    .find(button => button.textContent?.trim() === 'Import…')!)
}
async function click(element: Element | null) {
  expect(element).not.toBeNull()
  await act(async () => (element as HTMLElement).click())
}
function otherWorkspace() {
  const elsewhere = { ...browser, id: 'browser-elsewhere', browserId: 'browser-elsewhere', regionId: 'region-elsewhere', workspaceId: 'elsewhere', profileId: 'work', title: 'Other workspace page' }
  useAppStore.setState(state => ({
    tabs: { ...state.tabs, 'tab-elsewhere': createWorkbenchTab('tab-elsewhere', elsewhere) },
    browserAnnotationsByBrowserId: { ...state.browserAnnotationsByBrowserId,
      [elsewhere.id]: [{ ...annotation, id: 'elsewhere-note', browserId: elsewhere.id, workspaceId: elsewhere.workspaceId, note: 'Not this Workspace' }] },
    sessions: [...state.sessions, { ...composerSession('agent-elsewhere'), workspacePath: _hygiene_fixturePath("elsewhere") }]
  }))
}

it('mounts original resource management with nonempty flat sections and no introduction or cards', async () => {
  const container = await mount()
  const content = container.querySelector('.browser-tools-panel')!
  expect(content).not.toBeNull()
  expect(content.querySelector('h2')).toBeNull()
  expect(content.textContent).not.toContain('Open a browser tab')
  expect(content.textContent).not.toContain('Main-owned')
  expect(content.textContent).not.toContain('Universal Pane')
  const sections = [...content.querySelectorAll(':scope > section')]
  expect(sections.map(section => section.getAttribute('aria-label'))).toEqual(['Browser bar visibility', 'Browser Profiles', 'Browser annotations'])
  expect(content.querySelectorAll('input[type="checkbox"]')).toHaveLength(6)
  expect([...content.querySelectorAll('.browser-profiles__marks li')].map(item => item.getAttribute('title'))).toEqual(['Default · Default', 'Work'])
  expect(content.querySelectorAll('.browser-annotations__list article')).toHaveLength(2)
  const css = readFileSync(resolve('apps/desktop/src/renderer/src/styles/browser.css'), 'utf8')
  // Derive the scanned selectors from mounted sections; empty DOM or missing CSS cannot pass this gate.
  for (const section of sections) {
    const rule = css.match(new RegExp(`\\.${section.className}\\s*\\{([^}]+)\\}`))
    expect(rule, section.className).not.toBeNull()
    expect(rule![1]).not.toMatch(/\bborder\s*:|\bborder-radius\s*:|\bbackground\s*:/)
  }
  const settings = content.querySelector<HTMLDetailsElement>('details')!
  expect(settings).not.toBeNull()
  expect(settings.open).toBe(false)
  expect(settings.querySelector('summary')?.getAttribute('aria-label')).toBe('Browser bar settings')
})

it('keeps explicit save and its CAS expectation; failure and dirty draft remain visible when settings collapse', async () => {
  const container = await mount()
  const config = useAppStore.getState().config!
  const settings = container.querySelector<HTMLDetailsElement>('.browser-tools-preferences details')!
  expect(settings).not.toBeNull()
  settings.open = true
  const screenshot = [...settings.querySelectorAll('label')].find(label => label.textContent === 'Screenshot')!.querySelector('input')!
  await click(screenshot)
  expect(api.config.save).not.toHaveBeenCalled()
  const save = settings.querySelector('button')!
  vi.mocked(api.config.save).mockRejectedValueOnce(new Error('Changed elsewhere; review and save again'))
  await click(save)
  expect(api.config.save).toHaveBeenLastCalledWith(
    { ...config, browser: { toolbar: { ...config.browser.toolbar, screenshot: false } } }, config)
  settings.open = false
  const error = container.querySelector('.browser-tools-preferences > [role="alert"]')
  expect(error?.textContent).toContain('Changed elsewhere; review and save again')
  expect(screenshot.checked).toBe(false)
  expect(save.disabled).toBe(false)
  settings.open = true
  await click(save)
  expect(useAppStore.getState().config!.browser.toolbar.screenshot).toBe(false)
  expect(container.querySelector('.browser-tools-preferences > [role="alert"]')).toBeNull()
})

it('imports only the explicitly selected detected source through Profile settings', async () => {
  const detect = vi.spyOn(api.browser, 'detectProfileImportSources').mockResolvedValue([
    { token: 'other', browserLabel: 'Other', profileLabel: 'Unselected' },
    { token: 'source-1', browserLabel: 'Source Browser', profileLabel: 'Source Profile' }
  ])
  const imported = vi.spyOn(api.browser, 'importProfile').mockResolvedValue({ ...workProfile, id: 'imported', label: 'Imported' })
  await openImport()
  expect(detect).toHaveBeenCalledOnce()
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(items.map(item => item.textContent)).toEqual(['Other · Unselected', 'Source Browser · Source Profile'])
  await click(items[1]!)
  expect(imported).toHaveBeenCalledExactlyOnceWith('source-1', 'Source Browser Source Profile')
})

it('reports no detected source without allowing import', async () => {
  const detect = vi.spyOn(api.browser, 'detectProfileImportSources').mockResolvedValue([])
  const imported = vi.spyOn(api.browser, 'importProfile')
  await openImport()
  expect(detect).toHaveBeenCalledOnce()
  const item = document.querySelector<HTMLElement>('[role="menuitem"]')!
  expect(item.textContent).toContain('No supported browser found')
  expect(item.hasAttribute('data-disabled')).toBe(true)
  await click(item)
  expect(imported).not.toHaveBeenCalled()
})

it('switches only the Browser owning the toolbar even with another Workspace open', async () => {
  otherWorkspace()
  const change = vi.spyOn(api.browser, 'switchProfile').mockResolvedValue({ ...browser, profileId: workProfile.id })
  await dom.render(<BrowserProfileChip browserId={browser.id} regionId={browser.regionId} profileId={profile.id} control={undefined} noticeHost={null} />)
  await openMenu(dom.container.querySelector('.browser-profile-chip')!)
  await click(document.querySelector('[data-profile-id="work"]'))
  expect(change).toHaveBeenCalledExactlyOnceWith(browser.id, workProfile.id)
})

it('protects a Profile in use only by a different Workspace', async () => {
  otherWorkspace()
  await profileSettings()
  await click([...dom.container.querySelectorAll('[data-resource-row]')].find(row => row.querySelector('strong')?.textContent === 'Work')!)
  expect(dom.container.querySelector('.browser-profile-editor__uses')?.textContent).toContain('Other workspace page')
  await openMenu(dom.container.querySelector('[aria-label="More for Work"]')!)
  const recycle = document.querySelector('.browser-profile-menu__delete')!
  expect(recycle.textContent).toContain('Used by 1 Browser')
  expect(recycle.hasAttribute('data-disabled')).toBe(true)
})

it('retains note deletion, clear and delivery of current notes to the explicitly selected Agent Composer', async () => {
  const container = await mount()
  const annotations = container.querySelector('.browser-annotations')!
  await click(annotations.querySelector('[aria-label="Delete annotation"]'))
  expect(deleteBrowserAnnotation).toHaveBeenCalledExactlyOnceWith(browser.id, annotation.id)
  const target = annotations.querySelector('select')!
  await act(async () => { target.value = 'agent-2'; target.dispatchEvent(new Event('change', { bubbles: true })) })
  const buttons = [...annotations.querySelectorAll<HTMLButtonElement>('.browser-annotations__handoff button')]
  await click(buttons.find(button => button.textContent?.includes('Add to Composer'))!)
  expect(appendAgentComposerDraft).toHaveBeenCalledTimes(1)
  expect(appendAgentComposerDraft.mock.calls[0]![0]).toBe('agent-2')
  expect(appendAgentComposerDraft.mock.calls[0]![1]).toContain('Current page note')
  expect(appendAgentComposerDraft.mock.calls[0]![1]).not.toContain('Old page note')
  expect(selectSession).toHaveBeenCalledExactlyOnceWith('agent-2', 'pane-tools')
  await click(buttons.find(button => button.textContent === 'Clear all')!)
  expect(clearBrowserAnnotations).toHaveBeenCalledExactlyOnceWith(browser.id)
})

it('keeps the notes visible without an available Agent and prevents delivery', async () => {
  useAppStore.setState({ sessions: [] })
  const container = await mount()
  expect(container.querySelectorAll('.browser-annotations__list article')).toHaveLength(2)
  const add = [...container.querySelectorAll<HTMLButtonElement>('.browser-annotations__handoff button')].find(button => button.textContent?.includes('Add to Composer'))!
  expect(add.disabled).toBe(true)
  await click(add)
  expect(appendAgentComposerDraft).not.toHaveBeenCalled()
})

it('keeps notes and eligible Agents scoped to the current Workspace', async () => {
  otherWorkspace()
  const container = await mount()
  expect([...container.querySelectorAll('.browser-annotations__list article')].map(node => ({ stale: node.classList.contains('stale'), text: node.querySelector('small')?.textContent }))).toEqual([
    { stale: false, text: 'Current page note' }, { stale: true, text: 'Page changed · annotation is stale' }
  ])
  expect([...container.querySelectorAll('.browser-annotations select option')].map(node => node.getAttribute('value'))).toEqual(['', 'agent-1', 'agent-2'])
  expect(container.textContent).not.toContain('Not this Workspace')
})
