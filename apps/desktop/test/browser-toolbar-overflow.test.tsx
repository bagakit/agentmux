// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'
import type { WorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import type { AppConfig } from '../src/shared/contracts.js'

const fixture = vi.hoisted(() => {
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  return { state: {
    applyBrowserEvent: vi.fn(), reportError: vi.fn(), tabs: {} as Record<string, WorkbenchTab>, openBrowserToolsPanel: vi.fn(), selectWorkspace: vi.fn(async () => {}), setMainSurface: vi.fn(),
    executeControl: vi.fn(async (_request: { operation: string; browserId?: string }) => ({ operation: 'browser.history', operations: [] })),
    saveBrowserBookmark: vi.fn(async () => 'Page.webloc'), openFile: vi.fn(async () => {}),
    browserAnnotationsByBrowserId: {}, noticeReadReceipts: {}, addBrowserAnnotation: vi.fn(), toolsOpen: false,
    config: null as AppConfig | null
  } }
})
vi.mock('../src/renderer/src/store.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/renderer/src/store.js')>()
  const state = () => ({ ...actual.useAppStore.getInitialState(), ...fixture.state })
  return { ...actual, useAppStore: Object.assign((selector: (value: ReturnType<typeof state>) => unknown) => selector(state()),
    { ...actual.useAppStore, getState: state, setState: vi.fn() }) }
})
import { BrowserPane } from '../src/renderer/src/components/BrowserPane.js'
import { api } from '../src/renderer/src/lib/api.js'

const config: AppConfig = {
  version: 9, hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }], executors: {}, workspaces: [],
  appearance: { terminalTheme: 'graphite' }, browser: { toolbar: {
    selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true
  } }
}
const tab = {
  id: 'browser-1', navigationId: 'navigation-1', browserId: 'browser-1', regionId: 'region-1',
  workspaceId: 'workspace-1', profileId: 'profile-1', kind: 'browser' as const,
  mode: 'normal' as const,
  url: 'https://example.com/', title: 'Example', loading: false, canGoBack: true, canGoForward: true,
  viewport: 'responsive' as const, driving: false, appLinkPrompt: null, error: null
}

beforeEach(() => {
  fixture.state.config = structuredClone(config)
  fixture.state.tabs = { 'original-tab': createWorkbenchTab('original-tab', tab) }
  vi.clearAllMocks()
})

async function openMore(container: HTMLElement): Promise<HTMLElement> {
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="More browser tools"]')!
  expect(trigger).not.toBeNull()
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!
  expect(menu).not.toBeNull()
  return menu
}

it('opening More does not select a menu item that appears under the opening pointer', async () => {
  const external = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<BrowserPane tab={tab} visible />))
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="More browser tools"]')!
    const pointer = { bubbles: true, button: 0, pointerId: 1, pointerType: 'mouse' }
    await act(async () => trigger.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 })))
    const item = document.querySelector<HTMLElement>('[role="menuitem"][aria-label="Open in external browser"]')!
    expect(item).not.toBeNull()
    await act(async () => item.dispatchEvent(new PointerEvent('pointerup', pointer)))
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(external).not.toHaveBeenCalled()
    await act(async () => item.click())
    expect(external).toHaveBeenCalledExactlyOnceWith(tab.url)
  } finally { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks() }
})

it('overflow reaches navigation, bookmark, DevTools, viewport and demonstration through their product handlers', async () => {
  fixture.state.config!.browser.toolbar.more = false
  const back = vi.spyOn(api.browser, 'back').mockResolvedValue(undefined)
  const external = vi.spyOn(api.ui, 'openExternal').mockResolvedValue(undefined)
  const devtools = vi.spyOn(api.browser, 'openDevTools').mockResolvedValue(undefined)
  const viewport = vi.spyOn(api.browser, 'setViewport').mockResolvedValue(undefined)
  const close = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<BrowserPane tab={tab} visible onRegionClose={close} />))
    for (const [label, verify] of [
      ['Open in external browser', () => expect(external).toHaveBeenCalledWith(tab.url)],
      ['Back', () => expect(back).toHaveBeenCalledWith(tab.browserId)],
      ['Open DevTools', () => expect(devtools).toHaveBeenCalledWith(tab.browserId)],
      ['Save this page as a bookmark', () => expect(fixture.state.saveBrowserBookmark).toHaveBeenCalledWith(tab.workspaceId, tab.url, tab.title)]
    ] as const) {
      const menu = await openMore(container)
      const item = menu.querySelector(`[role="menuitem"][aria-label="${label}"]`)
      expect(item).not.toBeNull()
      await act(async () => item!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
      verify()
    }
    let menu = await openMore(container)
    const viewportMenu = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Viewport'))
    expect(viewportMenu).not.toBeUndefined()
    await act(async () => { viewportMenu!.focus(); viewportMenu!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    const mobile = [...document.querySelectorAll('.browser-viewport-menu [role="menuitemradio"]')].find(item => item.textContent?.includes('Mobile'))
    expect(mobile).not.toBeUndefined()
    await act(async () => mobile!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(viewport).toHaveBeenCalledWith(tab.browserId, 'mobile')
    menu = await openMore(container)
    const demonstration = menu.querySelector('[aria-label="Open human demonstration draft"]')
    expect(demonstration).not.toBeNull()
    await act(async () => demonstration!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(fixture.state.executeControl.mock.calls).toHaveLength(1)
    expect(fixture.state.executeControl.mock.calls[0]![0]).toMatchObject({ operation: 'browser.history', browserId: tab.browserId })
    expect(document.querySelector('[aria-label="Human demonstration draft"]')).not.toBeNull()
    const closeButton = container.querySelector<HTMLButtonElement>('.browser-toolbar > button[aria-label="Close split"]')!
    expect(closeButton).not.toBeNull()
    await act(async () => closeButton.click())
    expect(close).toHaveBeenCalledOnce()
  } finally { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks() }
})

it('overflow preserves disabled page/navigation actions and configured tool exclusions', async () => {
  fixture.state.config!.browser.toolbar.screenshot = false
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<BrowserPane tab={{ ...tab, url: 'about:blank', canGoBack: false, canGoForward: false }} visible />))
    const menu = await openMore(container)
    const disabled = [...menu.querySelectorAll('[data-disabled]')].map(item => item.getAttribute('aria-label'))
    expect(disabled).toEqual(['Open in external browser', 'Back', 'Forward', 'Select element', 'Open DevTools', 'Save this page as a bookmark'])
    expect(menu.querySelector('[aria-label="Screenshot"]')).toBeNull()
  } finally { await act(async () => root.unmount()); container.remove() }
})

// This Source-only oracle reads actual product declarations and markup. It does not claim
// Chromium geometry; the complete layout fixture remains independently runnable by Root.
it('opens Browser management beside the page without Survey navigation or new entities', async () => {
  const create = vi.spyOn(api.browser, 'create')
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<BrowserPane tab={tab} visible />))
    const menu = await openMore(container)
    const entry = menu.querySelector('[aria-label="Browser tools"]')!
    expect(entry).not.toBeNull()
    expect(entry.textContent).toBe('Browser tools…')
    await act(async () => entry.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(container.querySelector('[aria-label="Browser management controls"]')).not.toBeNull()
    expect(fixture.state.selectWorkspace).not.toHaveBeenCalled()
    expect(fixture.state.setMainSurface).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks() }
})
