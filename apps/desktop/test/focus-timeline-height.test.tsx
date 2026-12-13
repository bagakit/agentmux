// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { observeFocusHistoryIdentity } from '../src/renderer/src/lib/focus-history-identity'
import { api } from '../src/renderer/src/lib/api'
import { restorePersistedUiState, useAppStore } from '../src/renderer/src/store'
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
const baseline = useAppStore.getState()
let root: Root, container: HTMLDivElement, available = 800, headerHeight = 28
const observed: Element[] = []
const resizeObservers = new Map<object, { callback: () => void; targets: Set<Element> }>()
function resizeCallback() {
  const header = container.querySelector('.recent-focus__header')
  expect(header).not.toBeNull()
  const matching = [...resizeObservers.values()].filter(observer => observer.targets.has(header!))
  expect(matching.length).toBeGreaterThan(0)
  for (const observer of matching) observer.callback()
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resizeObservers.set(this, { callback, targets: new Set() }) }
    observe(target: Element) { resizeObservers.get(this)!.targets.add(target); observed.push(target) }
    disconnect() { resizeObservers.delete(this) }
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.classList.contains('recent-focus__header') ? headerHeight : available
    return { x: 0, y: 0, top: 0, left: 0, right: 1200, bottom: height, width: 1200, height, toJSON() {} }
  })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  const config = await api.config.get(), { sessions } = await api.sessions.snapshot()
  const session = sessions[0]!
  const identity = observeFocusHistoryIdentity(session, config)
  const saveHeight = vi.fn(baseline.setFocusTimelineHeight)
  useAppStore.setState({ setFocusTimelineHeight: saveHeight, activeWorkspaceId: identity.project!.id, mainSurface: 'agents', config, sessions, timelines: {}, tabs: {}, agentNames: {}, focusTimelineHeight: 96, agentFocus: { execution: { sessionId: session.id, history: [{ sessionId: session.id, identity, focusedAt: Date.now() - 60_000 }] }, pmo: { sessionId: null } } })
  await act(async () => root.render(createElement(GlobalFocusSurface)))
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); useAppStore.setState(baseline, true); vi.restoreAllMocks(); vi.unstubAllGlobals(); available = 800; headerHeight = 28; observed.length = 0; resizeObservers.clear() })
const handle = () => container.querySelector<HTMLElement>('[aria-label="Resize Focus timeline"]')!
const timeline = () => container.querySelector<HTMLElement>('.recent-focus')!
const key = (value: string) => act(async () => handle().dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true })))
it('keeps one complete track below a wrapping header without rewriting the saved height and restores wide geometry', async () => {
  const focus = useAppStore.getState().agentFocus, save = vi.mocked(useAppStore.getState().setFocusTimelineHeight)
  // 28 header + 8 resize handle + 24 ruler + 26 project + one 38px track + border.
  expect(timeline().style.getPropertyValue('--focus-track-height')).toBe('38px')
  expect(timeline().style.height).toBe('125px')
  expect(observed).toContain(container.querySelector('.recent-focus__header'))
  headerHeight = 60; await act(async () => resizeCallback())
  expect(timeline().style.height).toBe('157px'); expect(handle().getAttribute('aria-valuemin')).toBe('157')
  expect(useAppStore.getState().focusTimelineHeight).toBe(96); expect(save).not.toHaveBeenCalled()
  headerHeight = 28; await act(async () => resizeCallback())
  expect(timeline().style.height).toBe('125px'); expect(useAppStore.getState().agentFocus).toBe(focus)
  headerHeight = 60; available = 200; await act(async () => resizeCallback())
  expect(timeline().style.height).toBe('82px'); expect(useAppStore.getState().focusTimelineHeight).toBe(96)
})
it('drags upward to grow, saves once at pointer-up, and keeps the main workspace usable', async () => {
  const save = vi.mocked(useAppStore.getState().setFocusTimelineHeight)
  expect(handle().getAttribute('aria-orientation')).toBe('horizontal'); expect(timeline().style.height).toBe('125px')
  await act(async () => handle().dispatchEvent(new PointerEvent('pointerdown', { clientY: 500, button: 0, bubbles: true })))
  await act(async () => window.dispatchEvent(new PointerEvent('pointermove', { clientY: 388 })))
  expect(timeline().style.height).toBe('237px'); expect(useAppStore.getState().focusTimelineHeight).toBe(96); expect(save).not.toHaveBeenCalled()
  await act(async () => window.dispatchEvent(new PointerEvent('pointerup')))
  expect(useAppStore.getState().focusTimelineHeight).toBe(237); expect(save).toHaveBeenCalledTimes(1)
  expect(document.body.style.cursor).toBe(''); expect(document.body.style.userSelect).toBe('')
  await key('End'); expect(timeline().style.height).toBe('382px')
  available = 400; await act(async () => resizeCallback())
  expect(timeline().style.height).toBe('182px'); expect(useAppStore.getState().focusTimelineHeight).toBe(382)
  available = 800; await act(async () => resizeCallback())
  expect(timeline().style.height).toBe('382px')
})
it('cancels a height gesture without later movement or saving, then permits a fresh drag', async () => {
  const save = vi.mocked(useAppStore.getState().setFocusTimelineHeight)
  const focus = useAppStore.getState().agentFocus
  const sessions = useAppStore.getState().sessions
  expect(sessions.length).toBeGreaterThan(0)
  expect(container.querySelectorAll('.recent-focus__segment')).toHaveLength(1)
  const pointer = (type: string, clientY?: number) => act(async () => {
    const target = type === 'pointerdown' ? handle() : window
    target.dispatchEvent(new PointerEvent(type, { ...(clientY === undefined ? {} : { clientY }), button: 0, bubbles: true }))
  })
  await pointer('pointerdown', 500); await pointer('pointermove', 388)
  expect(timeline().style.height).toBe('237px'); expect(save).not.toHaveBeenCalled()
  await pointer('pointercancel')
  expect(timeline().style.height).toBe('125px')
  expect(document.body.style.cursor).toBe(''); expect(document.body.style.userSelect).toBe('')
  await pointer('pointermove', 320); await pointer('pointerup')
  expect(timeline().style.height).toBe('125px'); expect(save).not.toHaveBeenCalled()
  await pointer('pointerdown', 500); await pointer('pointermove', 436); await pointer('pointerup')
  expect(timeline().style.height).toBe('189px'); expect(save.mock.calls).toEqual([[189]])
  expect(useAppStore.getState().agentFocus).toBe(focus); expect(useAppStore.getState().sessions).toBe(sessions)
  expect(container.querySelectorAll('.recent-focus__segment')).toHaveLength(1)
})
it('keyboard resizing, collapse, and persisted restoration retain height and original focus', async () => {
  const before = useAppStore.getState().agentFocus
  await key('ArrowUp'); await key('ArrowUp'); expect(timeline().style.height).toBe('157px')
  const click = (label: string) => act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click())
  await click('Collapse focus history'); expect(timeline().style.height).toBe('28px'); expect(container.querySelector('[aria-label="Resize Focus timeline"]')).toBeNull()
  await click('Show focus history'); expect(timeline().style.height).toBe('157px')
  const saved = useAppStore.persist.getOptions().partialize!(useAppStore.getState())
  expect(saved.focusTimelineHeight).toBe(157)
  await act(async () => root.unmount()); root = createRoot(container)
  await act(async () => { useAppStore.setState({ focusTimelineHeight: 96 }); useAppStore.setState(restorePersistedUiState(useAppStore.getState().config!, saved)); root.render(createElement(GlobalFocusSurface)) })
  expect(timeline().style.height).toBe('157px'); expect(useAppStore.getState().agentFocus).toBe(before)
  expect(timeline().querySelectorAll('.recent-focus__segment')).toHaveLength(1)
  await key('Home'); expect(timeline().style.height).toBe('125px')
  await key('ArrowDown'); expect(timeline().style.height).toBe('125px')
})
