// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClientUiRoot } from './helpers/client-ui-render'
import { TimelineFilmPreview } from '../src/renderer/src/components/TimelineFilm'
import { TimelineFilmPool, observeTimelineFrame, type TimelineFrame } from '../src/renderer/src/lib/timeline-film'

const picture = () => new Blob(['still'], { type: 'image/png' })
const frame = (key: string) => ({ key, label: 'Original screenshot', load: vi.fn(async () => picture()) })
const bitmap = (width = 560, height = 320) => ({ width, height, close: vi.fn() })
const decode = vi.fn(async () => bitmap())
const next = () => vi.advanceTimersByTimeAsync(1)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('createImageBitmap', decode)
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  decode.mockClear()
})

it('coalesces shared stills, prioritizes the inspected frame, and drops retired queued or in-flight reads', async () => {
  const pool = new TimelineFilmPool()
  const release: (() => void)[] = [], starts: string[] = []
  const deferred = (key: string): TimelineFrame => ({ key, label: key, load: () => {
    starts.push(key)
    return new Promise(resolve => release.push(() => resolve(picture())))
  } })
  const stale = vi.fn(), first = vi.fn(), second = vi.fn()
  pool.request(deferred('one'), first)
  pool.request(deferred('one'), second)
  const cancel = pool.request(deferred('gone'), stale)
  const queued = Array.from({ length: 500 }, (_, i) => pool.request(deferred('skip' + i), stale))
  queued.forEach(stop => stop())
  pool.request(deferred('poster'), vi.fn())
  pool.request(deferred('inspect'), vi.fn(), true)
  expect(starts).toEqual(['one', 'gone'])
  cancel()
  release[1]!()
  await next()
  expect(decode).not.toHaveBeenCalled()
  expect(starts).toEqual(['one', 'gone', 'inspect'])
  release[0]!()
  await next()
  expect(starts).toEqual(['one', 'gone', 'inspect', 'poster'])
  expect(first).toHaveBeenCalledOnce()
  expect(second.mock.calls[0]![0]).toBe(first.mock.calls[0]![0])
  expect(stale).not.toHaveBeenCalled()
  release[2]!()
  release[3]!()
  await next()
  for (let i = 0; i < 60; i++) pool.request(deferred('inspect'), vi.fn(), true)
  expect(starts).toHaveLength(4)
  expect(decode).toHaveBeenCalledTimes(3)
})

it.each([[1120, 5], [16, 24]])('releases least recently used bitmaps under both memory and entry budgets (%i high)', async (height, limit) => {
  const pool = new TimelineFilmPool()
  const closed = Array.from({ length: limit + 1 }, () => bitmap(560, height))
  const sources = closed.map((_, i) => frame('image' + i))
  for (const [i, item] of closed.entries()) {
    if (i === limit) pool.request(sources[0]!, vi.fn())
    decode.mockResolvedValueOnce(item)
    pool.request(sources[i]!, vi.fn())
    await next()
  }
  expect(closed[0]!.close).not.toHaveBeenCalled()
  expect(closed[1]!.close).toHaveBeenCalledOnce()
  expect(sources[0]!.load).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(15001)
  expect(closed.every(item => item.close.mock.calls.length === 1)).toBe(true)
})

it('rejects oversized, active and failed payloads before decode and retries a valid replacement', async () => {
  const pool = new TimelineFilmPool()
  const read = vi.fn().mockResolvedValueOnce(new Blob(['svg'], { type: 'image/svg+xml' }))
    .mockResolvedValueOnce(new Blob([new Uint8Array(2 * 1024 * 1024 + 1)], { type: 'image/png' }))
    .mockRejectedValueOnce(new Error('revision changed')).mockResolvedValueOnce(picture())
  const draw = vi.fn()
  for (let i = 0; i < 4; i++) {
    pool.request({ key: 'same', label: 'frame', load: read }, draw)
    await next()
  }
  expect(draw.mock.calls.slice(0, 3)).toEqual([[null], [null], [null]])
  expect(draw.mock.calls[3]![0]).toMatchObject({ width: 560 })
  expect(decode).toHaveBeenCalledOnce()
})

it('does no work for 500 offscreen or transient posters and cannot repaint a replacement after a late resolve', async () => {
  let notify!: IntersectionObserverCallback
  const seen = new Set<Element>()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { notify = callback }
    observe(node: Element) { seen.add(node) }
    unobserve(node: Element) { seen.delete(node) }
  })
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const source = frame('fast')
  const container = document.createElement('div')
  document.body.append(container)
  const transient = Array.from({ length: 500 }, () =>
    observeTimelineFrame(container.appendChild(document.createElement('canvas')), source, false))
  const cross = (targets: Element[], isIntersecting: boolean) => notify(targets.map(target => ({
    target, isIntersecting, intersectionRect: new DOMRect(0, 0, 48, 32)
  } as IntersectionObserverEntry)), {} as IntersectionObserver)
  try {
    await vi.advanceTimersByTimeAsync(200)
    cross([...seen], true)
    await vi.advanceTimersByTimeAsync(80)
    cross([...seen], false)
    await vi.advanceTimersByTimeAsync(200)
    expect(source.load).not.toHaveBeenCalled()
    let resolve!: (image: Blob) => void
    const old = observeTimelineFrame(canvas, { ...source, load: () => new Promise(done => { resolve = done }) }, false)!
    cross([canvas], true)
    await vi.advanceTimersByTimeAsync(120)
    old()
    const draw = vi.fn()
    Object.defineProperty(canvas, 'getContext', { value: () => ({ drawImage: draw }) })
    const stop = observeTimelineFrame(canvas, frame('new'), true)!
    cross([canvas], true)
    await next()
    resolve(picture())
    await next()
    expect(draw).toHaveBeenCalledOnce()
    expect(canvas.dataset.state).toBe('ready')
    stop()
    expect(canvas.width).toBe(1)
  } finally {
    transient.forEach(cleanup => cleanup?.())
    container.remove()
    canvas.remove()
  }
  expect(seen.size).toBe(0)
})

it('steps only within the current preview with arrow keys and preserves the original button action', async () => {
  const anchor = document.createElement('button'), host = document.createElement('div')
  document.body.append(anchor, host)
  const root = createClientUiRoot(host)
  const clicked = vi.fn()
  anchor.onclick = clicked
  const step = (key: string) => act(async () => {
    anchor.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
  const selection = () => host.querySelector<HTMLElement>('.timeline-film-preview')?.dataset.frameIndex
  try {
    await act(async () => root.render(<TimelineFilmPreview anchor={anchor} frames={[frame('A'), frame('B')]} />))
    expect(selection()).toBe('0')
    await step('ArrowRight')
    await step('ArrowRight')
    expect(selection()).toBe('1')
    await step('ArrowLeft')
    expect(selection()).toBe('0')
    expect(clicked).not.toHaveBeenCalled()
    anchor.click()
    expect(clicked).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    anchor.remove()
    host.remove()
  }
})
