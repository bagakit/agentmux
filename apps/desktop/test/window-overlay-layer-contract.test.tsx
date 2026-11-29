// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
import { SurfaceSwitch } from '../src/renderer/src/components/TopRowChrome.js'
import { getWindowOverlayHost } from '../src/renderer/src/components/WindowOverlayHost.js'
import { useAppStore } from '../src/renderer/src/store.js'

it('shows navigation hints outside the clipped workbench without reading back their layout', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  const previous = useAppStore.getState()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const host = getWindowOverlayHost()!
  const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
  try {
    useAppStore.setState({ mainSurface: 'survey' })
    await act(async () => root.render(createElement(SurfaceSwitch)))
    const button = container.querySelector<HTMLButtonElement>('button[aria-label^="Survey"]')!
    await act(async () => { button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); vi.advanceTimersByTime(150) })
    const hint = host.querySelector('[role="tooltip"]')
    expect(hint?.textContent).toContain('Survey')
    expect(button.getAttribute('aria-describedby')).toBe(hint!.id)
    expect(host.parentElement?.parentElement).toBe(document.body)
    expect(container.contains(hint)).toBe(false)

    // A retained navigation bar can commit again while the same hint stays open.
    await act(async () => root.render(createElement(SurfaceSwitch, { settingsOpen: true })))
    expect(host.querySelector('[role="tooltip"]')).toBe(hint)
    expect(bounds.mock.contexts).toContain(button)
    expect(bounds.mock.contexts).not.toContain(hint)
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(host.querySelector('[role="tooltip"]')).toBeNull()
    expect(button.hasAttribute('aria-describedby')).toBe(false)
  } finally {
    await act(async () => root.unmount())
    container.remove()
    host.parentElement?.remove()
    useAppStore.setState(previous, true)
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
