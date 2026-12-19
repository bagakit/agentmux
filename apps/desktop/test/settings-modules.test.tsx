const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AppConfig } from '../src/shared/contracts'
import type { SettingsModule, SettingsPaneProps } from '../src/renderer/src/components/settings/settings-catalog'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
// This shell test owns navigation and drafts; the browser-only Monaco leaf has its own gates.
vi.mock('../src/renderer/src/components/settings/ToolkitScriptEditor', () => ({ default: () => <textarea data-inline-editor /> }))
const registration = vi.hoisted(() => ({ originalIds: [] as string[] }))

// Extend only the real compile-time composition. Panel has no fixture prop and the generic
// catalog, Overview, navigation and visited Pane consumer remain production code.
vi.mock('../src/renderer/src/components/settings/settings-modules', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/renderer/src/components/settings/settings-modules')>()
  const { createSettingsCatalog } = await import('../src/renderer/src/components/settings/settings-catalog')
  const { useState } = await import('react')
  const { Settings2 } = await import('lucide-react')
  registration.originalIds = original.settingsModules.map(module => module.id)
  function FixturePane({ active }: SettingsPaneProps) {
    const [draft, setDraft] = useState('Fresh draft')
    return <label data-fixture-active={String(active)}>Fixture draft
      <input aria-label="Fixture draft" value={draft} onChange={event => setDraft(event.target.value)} />
    </label>
  }
  const fixture = {
    id: 'fixture-module', archetype: 'preference', group: 'work', title: 'Fixture module',
    description: 'One independently contributed settings page.', keywords: 'fixture-needle', icon: ({ size = 14 }) => <Settings2 size={size} />,
    savedSummary: (config: AppConfig) => config.copyPathsAsAbsolute === true ? 'Saved absolute paths' : 'Saved abbreviated paths',
    Pane: FixturePane
  } satisfies SettingsModule
  const settingsModules = [...original.settingsModules, fixture] as const
  const settingsCatalog = createSettingsCatalog(settingsModules)
  return { ...original, settingsModules, settingsCatalog,
    visibleSettingsSections: settingsCatalog.visibleSections, settingsNavGroups: settingsCatalog.navGroups }
})

import { SettingsPanel, visibleSettingsSections } from '../src/renderer/src/components/SettingsPanel'
import { settingsNavGroups } from '../src/renderer/src/components/settings/settings-modules'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
beforeEach(() => {
  useAppStore.setState({ config: { ...composerConfig, copyPathsAsAbsolute: false,
    browser: { ...composerConfig.browser, newPagePlacement: { space: 'region', focus: 'region', survey: 'tab' }, agentAutomation: false, appLinkSchemes: { custom: 'deny' } } },
    loading: false, mainSurface: 'workbench',
    detectExecutors: vi.fn(async () => {}), checkHost: vi.fn(async () => {}) })
})
function connected<T extends HTMLElement = HTMLElement>(selector: string, scope: ParentNode = dom.container): T {
  const element = scope.querySelector<T>(selector)
  expect(element, `Missing connected consumer: ${selector}`).not.toBeNull()
  expect(element!.isConnected).toBe(true)
  return element!
}
async function input(selector: string, value: string) {
  const element = connected<HTMLInputElement>(selector)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
async function section(title: string) {
  const button = [...dom.container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Settings sections"] button')]
    .find(node => node.textContent === title)
  expect(button, `Missing section: ${title}`).toBeDefined()
  expect(button!.isConnected).toBe(true)
  await act(async () => button!.click())
}
const mountedPanes = () => [...dom.container.querySelectorAll<HTMLElement>('[data-settings-pane]')]
  .map(node => node.dataset.settingsPane)
const overviewRow = () => connected('[data-settings-overview] [data-settings-section="fixture-module"]')

it('a contributed module reaches Overview, sidebar, compact menu, search and its actual Pane through the generic shell', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} />)
  expect(registration.originalIds.length).toBeGreaterThan(0)
  expect(new Set(registration.originalIds).size).toBe(registration.originalIds.length)
  expect(registration.originalIds).not.toContain('fixture-module')
  expect(registration.originalIds).toContain('browser-agent-control')
  expect(registration.originalIds).toContain('inapp-conversation')
  expect(registration.originalIds).toContain('mobile')
  expect(registration.originalIds).not.toContain('amux-conversation')
  const catalog = visibleSettingsSections('')
  const details = ['lark', 'discord', 'telegram', 'slack', 'human-lark-cli', 'human-lark', 'human-slack']
  expect(new Set([...catalog.map(module => module.id), ...details])).toEqual(new Set([...registration.originalIds, 'fixture-module']))
  expect(catalog.length + details.length).toBe(registration.originalIds.length + 1)
  const navigation = settingsNavGroups('').flatMap(group => group.items)
  const menuTitles = navigation.flatMap(module => [('branch' in module ? module.branch : '') + module.title, ...('subpages' in module ? module.subpages.map(child => child.title) : [])])
  expect(settingsNavGroups('').find(group => group.id === 'browser-use')?.items.map(module => module.id)).toEqual(['browser', 'browser-profiles', 'browser-agent-control'])
  expect(new Set(navigation.map(module => module.id))).toEqual(new Set(catalog.map(module => module.id)))
  expect(navigation).toHaveLength(catalog.length)
  expect(navigation.map(module => module.id)).toEqual(catalog.map(module => module.id))
  expect([...dom.container.querySelectorAll('[data-settings-overview] [data-settings-section]')]
    .map(node => node.getAttribute('data-settings-section'))).toEqual(navigation.map(module => module.id))
  expect([...dom.container.querySelectorAll('nav[aria-label="Settings sections"] button[data-settings-target]:not([data-settings-overview-nav])')]
    .map(node => node.textContent)).toEqual(navigation.flatMap(module =>
      [module.title, ...('subpages' in module ? module.subpages.map(child => child.title) : [])]))
  expect(overviewRow().textContent).toContain('Saved abbreviated paths')
  expect(mountedPanes()).toEqual([])
  const search = connected<HTMLInputElement>('[aria-label="Search settings"]')
  search.focus()
  const trigger = connected('[aria-label="Settings section"]')
  await act(async () => trigger.dispatchEvent(new PointerEvent('pointerover', {
    bubbles: true, cancelable: true, pointerType: 'mouse', buttons: 0, button: 0
  })))
  const menu = connected('[role="menu"]', document)
  const choices = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  expect(choices.map(node => node.textContent)).toEqual(['Overview', ...menuTitles])
  expect(document.activeElement).toBe(search)
  const contributedChoice = choices.find(node => node.textContent === 'Fixture module')
  expect(contributedChoice).toBeDefined()
  await act(async () => contributedChoice!.click())
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(dom.container.querySelector('.settings-content__header h2')?.textContent).toBe('Fixture module')
  expect(connected<HTMLInputElement>('[aria-label="Fixture draft"]').value).toBe('Fresh draft')
  expect(mountedPanes()).toEqual(['fixture-module'])
  await dom.click('[data-settings-overview-nav]')
  expect(overviewRow().textContent).toContain('Saved abbreviated paths')
  await input('[aria-label="Search settings"]', 'fixture-needle')
  expect([...dom.container.querySelectorAll('nav[aria-label="Settings sections"] button')]
    .map(node => node.textContent)).toEqual(['Fixture module'])
  expect(dom.container.querySelector('.settings-content__header h2')?.textContent).toBe('Search results')
  await dom.click('[data-settings-search-section="fixture-module"]')
  expect(connected<HTMLElement>('[data-settings-pane="fixture-module"]').hidden).toBe(false)
  expect(mountedPanes()).toEqual(['fixture-module'])
})

it('keeps the contributed draft, component identity and reading position while its summary follows only saved configuration', async () => {
  const save = vi.spyOn(api.config, 'save').mockImplementation(async next => next)
  await dom.render(<SettingsPanel onClose={() => {}} />)
  expect(connected('[data-settings-overview] [data-settings-section="general"] .settings-overview__summary').textContent)
    .toBe('Home paths (~)')
  await section('Fixture module')
  const pane = connected<HTMLElement>('[data-settings-pane="fixture-module"]')
  const draft = connected<HTMLInputElement>('[aria-label="Fixture draft"]', pane)
  await input('[aria-label="Fixture draft"]', 'Keep this authored text')
  pane.scrollTop = 137
  await dom.click('[data-settings-overview-nav]')
  expect(pane.hidden).toBe(true)
  expect(pane.inert).toBe(true)
  expect(connected('[data-fixture-active]', pane).dataset.fixtureActive).toBe('false')
  expect(overviewRow().textContent).toContain('Saved abbreviated paths')
  const before = useAppStore.getState().config!
  await act(async () => useAppStore.getState().setConfig({ ...before, copyPathsAsAbsolute: true }))
  expect(overviewRow().textContent).toContain('Saved absolute paths')
  expect(connected('[data-settings-overview] [data-settings-section="general"] .settings-overview__summary').textContent)
    .toBe('Absolute paths')
  await section('General')
  await section('Fixture module')
  expect(connected('[data-settings-pane="fixture-module"]')).toBe(pane)
  expect(connected('[aria-label="Fixture draft"]', pane)).toBe(draft)
  expect(draft.value).toBe('Keep this authored text')
  expect(pane.scrollTop).toBe(137)
  expect(connected('[data-fixture-active]', pane).dataset.fixtureActive).toBe('true')
  await input('[aria-label="Search settings"]', 'no-fixture-or-section-matches')
  expect(connected('.settings-nav-empty[role="status"]').textContent).toContain('No settings match')
  expect(pane.hidden).toBe(true)
  await dom.click('[aria-label="Clear settings search"]')
  expect(document.activeElement).toBe(connected('[aria-label="Search settings"]'))
  expect(connected('[data-settings-pane="fixture-module"]')).toBe(pane)
  expect(pane.hidden).toBe(false)
  expect(draft.value).toBe('Keep this authored text')
  expect(pane.scrollTop).toBe(137)
  expect(mountedPanes()).toEqual(['fixture-module', 'general'])
  expect(save).not.toHaveBeenCalled()
  expect(useAppStore.getState().detectExecutors).not.toHaveBeenCalled()
  expect(useAppStore.getState().checkHost).not.toHaveBeenCalled()
})

it('Browser module saves its authored automation value against the original field while preserving newer nested Browser facts', async () => {
  const save = vi.spyOn(api.config, 'save').mockImplementation(async () => useAppStore.getState().config!)
  await dom.render(<SettingsPanel initialSection="browser" onClose={() => {}} />)
  const pane = connected('[data-settings-pane="browser"]')
  const toggle = connected<HTMLInputElement>('[data-settings-field="agent-automation"] input[type="checkbox"]', pane)
  expect(toggle.checked).toBe(false)
  await act(async () => toggle.click())
  expect(toggle.checked).toBe(true)
  const baseline = useAppStore.getState().config!
  const latest: AppConfig = { ...baseline, copyPathsAsAbsolute: true,
    browser: { ...baseline.browser, automaticMemoryRelease: true, toolbar: { ...baseline.browser.toolbar, screenshot: false },
      appLinkSchemes: { custom: 'allow', another: 'deny' } } }
  await act(async () => useAppStore.getState().setConfig(latest))
  expect(connected('[data-settings-field="agent-automation"] input[type="checkbox"]', pane)).toBe(toggle)
  expect(toggle.checked).toBe(true)
  const button = connected<HTMLButtonElement>('[data-settings-save-bar] button', pane)
  expect(button.disabled).toBe(false)
  await act(async () => button.click())
  expect(save).toHaveBeenCalledExactlyOnceWith(
    { ...latest, browser: { ...latest.browser, agentAutomation: true } },
    { ...latest, browser: { ...latest.browser, agentAutomation: false } }
  )
  expect(useAppStore.getState().config).toBe(latest)
})


it('finds the saved local Auth tool through ordinary auth and usage settings search without creating or running', async () => {
  useAppStore.setState({ config: { ...composerConfig, toolkit: { tools: [{ id: 'auth', name: 'Auth', icon: 'key-round', enabled: true, statusBar: 'icon', script: 'console.log(1)', args: [], revision: 'saved-local', workspacePath: _hygiene_fixturePath("fixed") }] } } })
  const save = vi.spyOn(api.config, 'save').mockImplementation(async next => next)
  const add = vi.spyOn(api.toolkit, 'add')
  const run = vi.spyOn(api.toolkit, 'run')
  await dom.render(<SettingsPanel onClose={() => {}} />)
  for (const query of ['auth', 'account', '用量', 'Toolkit']) {
    await input('[aria-label="Search settings"]', query)
    expect(dom.container.querySelectorAll('nav[aria-label="Settings sections"] [data-settings-target="toolkit-custom"]')).toHaveLength(1)
    expect(connected('.settings-content__header h2').textContent).toBe('Search results')
    expect(dom.container.querySelectorAll('[data-settings-search-section="toolkit-custom"]')).toHaveLength(1)
    await dom.click('[data-settings-search-section="toolkit-custom"]')
    expect(connected('.settings-content__header h2').textContent).toBe('Custom')
    expect(connected('.toolkit-library').getAttribute('aria-label')).toBe('Custom tools')
    expect(connected<HTMLElement>('[data-settings-pane="toolkit-custom"]').hidden).toBe(false)
  }
  const local = connected<HTMLButtonElement>('[data-tool-id="auth"]')
  expect(local.textContent).toContain('Auth')
  expect(local.textContent).toContain('Custom')
  await act(async () => local.click())
  expect(connected<HTMLInputElement>('.toolkit-editor__name input').value).toBe('Auth')
  expect(dom.container.querySelector('[data-tool-template]')).toBeNull()
  expect(save).not.toHaveBeenCalled()
  expect(add).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
})

it('presents Toolkit under User Interface through the actual shell and preserves the authored tool draft across pages', async () => {
  useAppStore.setState({ config: { ...composerConfig, toolkit: { tools: [{ id: 'custom-summary', name: 'My summary', icon: 'terminal', enabled: true, statusBar: 'icon', script: 'console.log(1)', args: [], revision: 'saved-local', workspacePath: _hygiene_fixturePath("fixed") }] } } })
  const save = vi.spyOn(api.config, 'save').mockImplementation(async next => next)
  const add = vi.spyOn(api.toolkit, 'add')
  const run = vi.spyOn(api.toolkit, 'run')
  await dom.render(<SettingsPanel onClose={() => {}} />)
  const overview = connected('[aria-labelledby="settings-overview-toolkit"]')
  expect(connected('h3', overview).textContent).toBe('Toolkit')
  expect(connected('[data-settings-section="toolkit-custom"]', overview).textContent).toContain('Custom')
  const nav = connected('nav[aria-label="Settings sections"]')
  const row = connected('[data-settings-target="toolkit-custom"]', nav)
  expect(row.closest('[data-settings-group="toolkit"]')!.querySelector('[data-settings-group-toggle]')!.textContent).toBe('Toolkit')
  const groups = settingsNavGroups('')
  const channelIndex = groups.findIndex(group => group.id === 'connectors')
  expect(channelIndex).toBeLessThan(groups.findIndex(group => group.id === 'cluster'))
  expect(channelIndex).toBeGreaterThan(groups.findIndex(group => group.id === 'toolkit'))
  expect(groups[channelIndex]!.items.map(item => item.id)).toEqual(['agent-connectors', 'human-connectors'])
  expect(groups.find(group => group.id === 'cluster')!.items.map(item => item.id)).toEqual(['remote-execution', 'hosts', 'devices', 'network-node'])
  const toolkit = groups.find(group => group.title === 'Toolkit')!
  expect([...new Set(toolkit.items.map(item => 'branch' in item ? item.branch : item.title))]).toEqual([
    'Performance', 'Mobile connection', 'Agent observation', 'Automation', 'Custom'
  ])
  expect(groups.find(group => group.title === 'Preferences')!.items.map(item => item.id)).not.toContain('toolkit-custom')
  await section('Custom')
  expect(connected('.settings-content__breadcrumb').textContent).toBe('User Interface / Toolkit')
  await dom.click('[data-tool-id="custom-summary"]')
  await input('.toolkit-editor__name input', 'Keep my custom draft')
  const pane = connected('[data-settings-pane="toolkit-custom"]')
  expect(pane.querySelectorAll('[data-tool-id]')).toHaveLength(1)
  for (const [name, id] of [['Performance', 'toolkit-performance'], ['Mobile connection', 'toolkit-mobile'],
    ['Agent observation', 'toolkit-observation']] as const) {
    await section(name)
    const page = connected<HTMLElement>(`[data-settings-pane="${id}"]`)
    expect(page.hidden).toBe(false)
    expect(page.querySelector('.toolkit-settings__tool')).not.toBeNull()
    expect(page.querySelector('.toolkit-library')).toBeNull()
    expect(pane.hidden).toBe(true)
  }
  await section('General')
  expect(pane.hidden).toBe(true)
  await section('Custom')
  expect(connected('[data-settings-pane="toolkit-custom"]')).toBe(pane)
  expect(connected<HTMLInputElement>('.toolkit-editor__name input').value).toBe('Keep my custom draft')
  expect(save).not.toHaveBeenCalled()
  expect(add).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
})
