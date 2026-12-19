// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { createMoteApp } from './fixtures/mote-app'
import { useAppStore } from '../src/renderer/src/store'

it('keeps navigation and notices ahead of help and the single right-side Toolkit', async () => {
  const app = createMoteApp()
  try {
    await app.mount()
    const footer = app.container.querySelector('footer.window-status-bar')!
    const navigation = footer.querySelector('nav')!
    const right = footer.querySelector('.window-status-bar__right')!
    const notices = right.querySelector('.global-system-notices__trigger')!
    const help = right.querySelector('[aria-label="Window tools"]')!
    const toolkit = right.querySelector('[aria-label="Toolkit"]')!
    expect(app.container.querySelectorAll('[aria-label="Toolkit"][role="group"]')).toHaveLength(1)
    expect(navigation.querySelector('button[aria-label="Settings"]')).not.toBeNull()
    expect(right.querySelector('button[aria-label="Settings"]')).toBeNull()
    for (const [left, next] of [[navigation, notices], [notices, help], [help, toolkit]] as const) {
      expect(left.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }

    const config = useAppStore.getState().config!
    const automation = toolkit.querySelector<HTMLButtonElement>('button[aria-label^="Automation"]')!
    expect(automation).not.toBeNull()
    const reveal = vi.spyOn(automation, 'scrollIntoView')
    await act(async () => automation.focus())
    expect(reveal).not.toHaveBeenCalled()
    await act(async () => automation.blur())
    Object.defineProperty(automation.parentElement!, 'scrollWidth', { value: 120 })
    await act(async () => automation.focus())
    expect(reveal).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    await act(async () => useAppStore.setState({ config: { ...config, toolkit: { tools: [] } } }))
    expect(toolkit.querySelector('[aria-label="Custom tools"]')).toBeNull()
    expect(toolkit.querySelector('.toolkit-statusbar__divider')).toBeNull()
    await act(async () => useAppStore.setState({ config: { ...config, toolkit: { tools: [{
      id: 'local', revision: 'saved', name: 'Local', icon: 'terminal', enabled: true,
      statusBar: 'icon', script: '', workspacePath: '.', args: []
    }] } } }))
    expect(toolkit.querySelector('[aria-label="Custom tools"] button')).not.toBeNull()
    expect(toolkit.querySelectorAll('.toolkit-statusbar__divider')).toHaveLength(1)
    expect(toolkit.querySelector('button[aria-label^="Automation"]')).toBe(automation)
  } finally {
    await app.dispose()
  }
})
