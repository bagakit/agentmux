// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClientUiRoot } from './helpers/client-ui-render'
import { CaptureLiveSurface } from '../src/renderer/screenshot-editor/CaptureLiveSurface'
import type { CaptureSurfaceApi, CaptureSurfaceEvent, CaptureSurfaceInput } from '../src/shared/capture-surface'

const call = vi.fn()
const start = vi.fn()
const stop = vi.fn()
const cancel = vi.fn()
const surfaceApi = { liveInput: call } as unknown as CaptureSurfaceApi
const pending = { status: 'pending', capturedAt: 0 } as const
const capture: CaptureSurfaceInput = {
  requestId: 'original-overlay', revision: 1, displayId: 2,
  frame: { x: 1200, y: 240, width: 240, height: 174 }, scale: 2, safeTop: 12,
  attachToDraft: false, expandable: true, theme: { status: 'unavailable', message: 'Test' },
  background: 'included', backgrounds: { included: pending, excluded: pending },
}
const live: Extract<CaptureSurfaceEvent, { kind: 'scrolling' }> = {
  kind: 'scrolling', selection: { x: 9, y: 100, width: 220, height: 66 },
  toolbar: { x: 102, y: 149, width: 130, height: 25 },
  input: { requestId: 'original-sequence', state: 'recording', frameCount: 2, issue: null },
}
let container: HTMLDivElement
let root: ReturnType<typeof createClientUiRoot>
let resize: () => void
let box: { width: number; height: number }
let observeCount: number

beforeEach(() => {
  for (const mock of [call, start, stop, cancel]) mock.mockResolvedValue(undefined)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('captureSequence', { start, stop, cancel })
  observeCount = 0
  box = { width: 208, height: 36 }
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() { observeCount++ }
    disconnect() {}
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(parseFloat(this.style.left) || 24, parseFloat(this.style.top) || 0, box.width, box.height)
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createClientUiRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function render(progress = live.input, toolbar = live.toolbar, window = capture) {
  await act(async () => root.render(<CaptureLiveSurface capture={window} surfaceApi={surfaceApi} live={{ ...live, toolbar, input: progress }} />))
  await act(async () => resize())
}

async function click(text: string) {
  const button = [...container.querySelectorAll('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent) === text)
  expect(button, text).toBeDefined()
  await act(async () => button!.click())
}

it('reports the positioned toolbar bounds on the original overlay and preserves them through frame-only updates', async () => {
  await render()
  expect(call).toHaveBeenLastCalledWith('original-overlay', { x: 24, y: 130, width: 208, height: 36 })
  const sameToolbar = { ...live.toolbar }
  await render({ ...live.input, frameCount: 3 }, sameToolbar)
  expect(observeCount).toBe(1)
  expect(call).toHaveBeenCalledTimes(1)

  box = { width: 224, height: 124 }
  await render({ ...live.input, state: 'review', issue: 'Original sampling interruption' }, sameToolbar)
  expect(call).toHaveBeenLastCalledWith('original-overlay', { x: 8, y: 42, width: 224, height: 124 })
  expect(observeCount).toBe(1)
  expect(call).toHaveBeenCalledTimes(2)

  box = { width: 306, height: 110 }
  const wider = { ...capture, frame: { ...capture.frame, width: 860, height: 520 }, safeTop: 30 }
  await render(live.input, { x: 520, y: 491, width: 230, height: 29 }, wider)
  expect(call).toHaveBeenLastCalledWith('original-overlay', { x: 444, y: 402, width: 306, height: 110 })
})

it('reads each confirmed phase and leaves original sequence actions explicit', async () => {
  await render({ ...live.input, state: 'ready', frameCount: 0 })
  expect(container.querySelector('[role=status]')?.textContent).toBe('Ready · 0 frames')
  await click('Start capture')
  expect(start).toHaveBeenCalledExactlyOnceWith('original-sequence', 2)

  await render(live.input)
  expect(container.querySelector('[role=status]')?.textContent).toBe('Scrolling · 2 frames')
  await click('Stop scrolling capture')
  expect(stop).toHaveBeenCalledExactlyOnceWith('original-sequence')

  await render({ ...live.input, state: 'stopping' })
  expect(container.querySelector('[role=status]')?.textContent).toBe('Stopping · 2 frames')
  expect(stop).toHaveBeenCalledTimes(1)
  await click('Review capture')
  expect(stop).toHaveBeenCalledTimes(2)
  expect(stop).toHaveBeenLastCalledWith('original-sequence')

  await render({ ...live.input, state: 'review', issue: 'Original sampling interruption' })
  expect(container.querySelector('[role=status]')?.textContent).toBe('Stopped · 2 frames')
  expect(container.textContent).toContain('Original sampling interruption')
  expect(start).toHaveBeenCalledTimes(1)
  expect(stop).toHaveBeenCalledTimes(2)
  await click('Review capture')
  expect(stop).toHaveBeenCalledTimes(3)
  expect(stop).toHaveBeenLastCalledWith('original-sequence')
  await click('Retry capture')
  expect(start).toHaveBeenCalledTimes(2)
  expect(start).toHaveBeenLastCalledWith('original-sequence', 2)
  await click('Cancel')
  expect(cancel).toHaveBeenCalledExactlyOnceWith('original-sequence')
})
