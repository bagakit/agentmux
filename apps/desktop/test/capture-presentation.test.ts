// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { afterCapturePaint, publishCapturePage, publishCaptureSettings } from '../src/renderer/src/lib/capture-presentation'
import { desktopMainSurfaceVisible } from '../src/renderer/src/lib/desktop-presentation'

const root = document.documentElement
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const release of cleanup.splice(0).reverse()) release()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function paintClock() {
  const callbacks: FrameRequestCallback[] = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => callbacks.push(callback))
  // Replay even a callback already taken by the rendering loop when cancellation races it.
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  return () => {
    expect(callbacks.length).toBeGreaterThan(0)
    for (const callback of callbacks.splice(0)) callback(performance.now())
  }
}

it('keeps private transitions unconfirmed for a paint and invalidates obsolete page and Settings callbacks', () => {
  const paint = paintClock()
  const page = (surface: string) => afterCapturePaint(root, 'capturePagePending',
    () => publishCapturePage(root, { surface, ready: true, settings: false }))
  const leave = page('human-context')
  paint()
  expect(root.dataset.capturePagePending).toBeDefined()
  expect(root.dataset.capturePage).toBeUndefined()
  paint()
  const first = JSON.parse(root.dataset.capturePage!)
  expect(first.surface).toBe('human-context')
  leave()
  const interrupted = page('space')
  paint()
  interrupted()
  cleanup.push(page('human-context'))
  paint()
  expect(root.dataset.capturePage).toBeUndefined()
  expect(root.dataset.capturePagePending).toBeDefined()
  paint()
  const returned = JSON.parse(root.dataset.capturePage!)
  expect(returned.surface).toBe('human-context')
  expect(returned.epoch).toBeGreaterThan(first.epoch)
  const settings = (active: string) => afterCapturePaint(root, 'captureSettingsPending',
    () => publishCaptureSettings(root, undefined, active))
  const close = settings('profile')
  paint()
  paint()
  expect(JSON.parse(root.dataset.captureSettings!).personal).toBe(true)
  close()
  cleanup.push(settings('appearance'))
  paint()
  expect(root.dataset.captureSettings).toBeUndefined()
  expect(root.dataset.captureSettingsPending).toBeDefined()
  paint()
  expect(JSON.parse(root.dataset.captureSettings!).personal).toBe(false)
  expect(root.dataset.captureSettingsPending).toBeUndefined()
})

it('rechecks late mounts and independent blockers on demand and never retains a stale confirmation', () => {
  const main = document.createElement('main'), page = document.createElement('section'), input = document.createElement('textarea')
  main.dataset.desktopSurface = 'human-context'
  page.dataset.humanContextView = ''
  document.body.append(main, input)
  input.value = 'Unsent'
  input.focus()
  input.setSelectionRange(2, 4)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 180))
  const visible = vi.fn(() => desktopMainSurfaceVisible('human-context', null))
  cleanup.push(publishCapturePage(root, { surface: 'human-context', ready: true, settings: false }, visible))
  const observed = () => {
    root.dispatchEvent(new Event('agentmux-capture-observe'))
    return JSON.parse(root.dataset.capturePage!)
  }
  const missing = observed()
  expect(missing.ready).toBe(false)
  main.append(page)
  expect(observed()).toEqual({ ...missing, ready: true })
  main.setAttribute('aria-hidden', 'true')
  expect(observed().ready).toBe(false)
  main.removeAttribute('aria-hidden')
  expect(observed().ready).toBe(true)
  visible.mockImplementationOnce(() => { throw Error('Detached') })
  expect(observed().ready).toBe(false)
  expect(observed().ready).toBe(true)
  page.hidden = true
  expect(observed().ready).toBe(false)
  expect(document.activeElement).toBe(input)
  expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(['Unsent', 2, 4])
})
