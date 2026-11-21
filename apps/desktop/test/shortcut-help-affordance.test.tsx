// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { composerDOM } from './helpers/composer-dom-fixture'
import { SettingsNavigation } from '../src/renderer/src/components/SettingsNavigation'
import { DocumentationNavigation } from '../src/renderer/src/components/documentation/DocumentationNavigation'
import { WindowUtilityBar } from '../src/renderer/src/components/WindowUtilityBar'

const dom = composerDOM()
it('the status bar requests the named Settings section without synthetic keyboard dispatch', async () => {
  const open = vi.fn(), key = vi.fn()
  window.addEventListener('keydown', key)
  try {
    await dom.render(<SettingsNavigation.Provider value={{ open }}><WindowUtilityBar /></SettingsNavigation.Provider>)
    const buttons = dom.container.querySelectorAll<HTMLButtonElement>('button[data-shortcut-help-open]')
    expect(buttons).toHaveLength(1)
    await act(async () => { buttons[0]!.focus(); buttons[0]!.click() })
    expect(document.activeElement).toBe(buttons[0])
    expect(open).toHaveBeenCalledExactlyOnceWith('keyboard-shortcuts')
    expect(key).not.toHaveBeenCalled()
  } finally { window.removeEventListener('keydown', key) }
})

it('moves keyboard focus within window help while toolkit controls keep their own entry', async () => {
  const openSettings = vi.fn(), openDocumentation = vi.fn()
  await dom.render(<SettingsNavigation.Provider value={{ open: openSettings }}>
    <DocumentationNavigation.Provider value={{ open: openDocumentation }}>
      <WindowUtilityBar toolkit={<button type="button">Toolkit action</button>} />
    </DocumentationNavigation.Provider>
  </SettingsNavigation.Provider>)
  const toolbar = dom.container.querySelector<HTMLElement>('[role="toolbar"][aria-label="Window tools"]')!
  const shortcut = toolbar.querySelector<HTMLButtonElement>('[data-shortcut-help-open]')!
  const documentation = toolbar.querySelector<HTMLButtonElement>('[data-documentation-open]')!
  await act(async () => toolbar.focus())
  expect(document.activeElement).toBe(shortcut)
  await act(async () => {
    shortcut.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(document.activeElement).toBe(documentation)
  expect(openSettings).not.toHaveBeenCalled()
  expect(openDocumentation).not.toHaveBeenCalled()
  await act(async () => documentation.click())
  expect(openDocumentation).toHaveBeenCalledOnce()
  const toolkit = dom.container.querySelector<HTMLButtonElement>('[role="group"] button')!
  expect(toolbar.contains(toolkit)).toBe(false)
  expect(toolkit.tabIndex).toBe(0)
})
