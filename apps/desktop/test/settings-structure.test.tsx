// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { SurfaceSwitch } from '../src/renderer/src/components/TopRowChrome'
import { SettingsNavigation } from '../src/renderer/src/components/SettingsNavigation'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { settingsNavGroups } from '../src/renderer/src/components/settings/settings-modules'

const dom = composerDOM()
beforeEach(() => {
  useAppStore.setState({ loading: false, mainSurface: 'workbench',
    config: { ...composerConfig, copyPathsAsAbsolute: false },
    detectExecutors: vi.fn(async () => {}), checkHost: vi.fn(async () => {}) })
})

async function section(title: string) {
  const button = [...dom.container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Settings sections"] button')]
    .find(node => node.textContent === title)
  expect(button).toBeDefined()
  await act(async () => button!.click())
}

it('renders preference, resource and connection entries, with Overview before the unchanged Appearance pane', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} />)
  const groups = settingsNavGroups('')
  expect(groups.length).toBeGreaterThan(0)
  expect([...dom.container.querySelectorAll('nav[aria-label="Settings sections"] [data-settings-group-toggle]')].map(node => node.getAttribute('aria-label') ?? node.textContent))
    .toEqual(groups.filter(group => group.items.length !== 1 || group.title !== group.items[0]?.title).map(group => group.title))
  const entries = dom.container.querySelectorAll('nav[aria-label="Settings sections"] button[data-settings-target]:not([data-settings-overview-nav])')
  expect([...entries].map(node => [node.closest('[role="group"]')?.getAttribute('aria-label'), node.textContent]))
    .toEqual(groups.flatMap(group => group.items.flatMap(item => [
      ['branch' in item ? item.branch : undefined, item.title],
      ...('subpages' in item ? item.subpages.map(child => [item.title, child.title]) : [])
    ])))
  expect(dom.container.querySelector('.settings-content__header h2')?.textContent).toBe('Overview')
  expect(dom.container.querySelectorAll('[data-settings-pane]')).toHaveLength(0)
  await section('Appearance')
  expect(dom.container.querySelector('.settings-content__header h2')?.textContent).toBe('Appearance')
  const pane = dom.container.querySelector<HTMLElement>('[data-settings-pane="appearance"]')!
  expect(pane.isConnected).toBe(true)
  expect([...pane.querySelectorAll('.settings-group > header > span')].map(node => node.textContent))
    .toEqual(['App icon', 'Workspace theme', 'Application appearance', 'Editor font size', 'Terminal font size', 'Terminal palette'])
  expect(dom.container.querySelector('[data-settings-pane="copy-paths"]')).toBeNull()
})

it('ordinary settings entry targets Overview through the actual left navigation control', async () => {
  const open = vi.fn()
  await dom.render(<SettingsNavigation.Provider value={{ open }}><SurfaceSwitch /></SettingsNavigation.Provider>)
  await dom.click('[aria-label="Settings"]')
  expect(open).toHaveBeenCalledExactlyOnceWith('overview')
})

it('General saves only copied paths through the existing config owner with its captured expected value', async () => {
  const save = vi.spyOn(api.config, 'save').mockResolvedValue(undefined)
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="general" />)
  const current = useAppStore.getState().config!
  const pane = dom.container.querySelector<HTMLElement>('[data-settings-pane="general"]')!
  expect(pane.querySelectorAll('[data-settings-save-bar]')).toHaveLength(1)
  expect(pane.querySelector('.settings-diagnostics button')?.textContent).toBe('Show crash log')
  expect(pane.querySelector('.settings-diagnostics [data-settings-save-bar]')).toBeNull()
  const toggle = pane.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  expect(toggle.isConnected).toBe(true)
  await act(async () => toggle.click())
  const button = pane.querySelector<HTMLButtonElement>('[data-settings-save-bar] button')!
  expect(button.disabled).toBe(false)
  await act(async () => button.click())
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...current, copyPathsAsAbsolute: true }, { ...current, copyPathsAsAbsolute: false })
})

it('General preserves its dirty draft and original mounted control across section changes', async () => {
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="general" />)
  const pane = dom.container.querySelector<HTMLElement>('[data-settings-pane="general"]')!
  const toggle = pane.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  expect(toggle.isConnected).toBe(true)
  await act(async () => toggle.click())
  expect(toggle.checked).toBe(true)
  await section('Appearance')
  expect(pane.hidden).toBe(true)
  expect(pane.inert).toBe(true)
  await section('General')
  expect(dom.container.querySelector('[data-settings-pane="general"]')).toBe(pane)
  expect(pane.querySelector('input[type="checkbox"]')).toBe(toggle)
  expect(toggle.checked).toBe(true)
  expect(pane.querySelector('[data-settings-save-bar]')?.textContent).toContain('Path preference: unsaved changes')
  expect(dom.container.querySelector('[data-settings-pane="hosts"]')).toBeNull()
})
