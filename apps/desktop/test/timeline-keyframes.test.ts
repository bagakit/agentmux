// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { addFocusKeyframes, matchFocusClipCues, type FocusClipCue } from '../src/renderer/src/lib/focus-work-clips'
import { goalKeyframeOwner, goalKeyframeSource, goalReportFrames } from '../src/renderer/src/lib/goal-film-frames'
import { trimKeyframes, type Keyframe } from '../src/renderer/src/lib/timeline-keyframes'
import { observeKeyframeTarget } from '../src/renderer/src/lib/use-timeline-keyframe'
import { TimelineFilmPool } from '../src/renderer/src/lib/timeline-film'
import type { DemandDelegation } from '@agentmux/demand/delegations'

const capture = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/src/lib/api', () => ({ api: { ui: { captureTimelineKeyframe: capture } } }))
const session = 'terminal:alpha'
const frame = (at: number, source = 'same'): Keyframe => ({ owner: session, key: 'id-' + at, source, at, digest: 'digest' + at })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('uses the newest 96 within the last day, ignoring clock reversals even after a cold start', () => {
  const now = 180000000, day = 86400000
  expect(trimKeyframes([frame(now - day), frame(now - day + 1), frame(now + 1)], now)).toEqual([frame(now - day + 1)])
  const sample = Array.from({ length: 10000 }, (_, index) => frame(now - index))
  expect(trimKeyframes(sample, now)).toEqual(sample.slice(0, 96).reverse())
})

it('binds captures to the actual Run and half-open interval without replacing text or treating them as messages', () => {
  const span = { startAt: 10, endAt: 30, end: 'state-change' as const, run: { runId: 'same' } }
  const cues: FocusClipCue[] = [{ at: 19, runId: 'same', source: 'Query', text: 'Inspect clipping', image: false }]
  const frames = [frame(9), frame(10), frame(15, 'retired'), frame(21), frame(30)]
  const matched = matchFocusClipCues([span], addFocusKeyframes(cues, frames), 40).get(span)
  expect(matched?.source).toBe('Query')
  expect(matched?.text).toBe('Inspect clipping')
  expect(matched?.frames?.map(item => item.key)).toEqual(['auto:id-10', 'auto:id-21'])
  expect(matchFocusClipCues([span], addFocusKeyframes([], frames), 40).get(span)?.source).toBe('Keyframe')
  expect(addFocusKeyframes(cues, [])).toBe(cues)
  expect(matchFocusClipCues([{ ...span, end: 'observation-gap' }], addFocusKeyframes([], frames), 40).size).toBe(0)
})

it('identifies the original report by Goal, Runtime, attempt and submitted report, even without evidence files', () => {
  const address = { runtimeId: 'r1', namespace: 'main', goalUrl: 'a', planUrl: 'b' }
  expect(goalKeyframeOwner({ id: 'task', address })).not.toBe(goalKeyframeOwner({ id: 'task', address: { ...address, runtimeId: 'r2' } }))
  const attempt = { operationId: 'op', report: { operationId: 'report', authorAgentSessionId: 'author', replyMessageId: 'm', submittedAt: 10, grounding: { checks: [] } } } as unknown as DemandDelegation
  const slides = [frame(15, goalKeyframeSource(attempt)!)]
  expect(goalReportFrames('task', attempt, slides)).toHaveLength(1)
  expect(goalReportFrames('task', { ...attempt, operationId: 'prior' }, slides)).toHaveLength(0)
  expect(goalReportFrames('task', { ...attempt, report: { ...attempt.report!, operationId: 'different' } }, slides)).toHaveLength(0)
})

it('does not read pixels without opt-in on a visible target, even after a minute or 500 focus events', async () => {
  vi.useFakeTimers()
  let notify!: IntersectionObserverCallback
  const disconnect = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { notify = callback }
    observe() {}
    disconnect = disconnect
  })
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const target = document.body.appendChild(document.createElement('div'))
  const stop = observeKeyframeTarget(target, session, 'same')
  try {
    notify([{ isIntersecting: true, intersectionRect: new DOMRect(0, 0, 60, 42) } as IntersectionObserverEntry], {} as IntersectionObserver)
    for (let i = 0; i < 500; i++) document.dispatchEvent(new Event('focusin'))
    await vi.advanceTimersByTimeAsync(66000)
    expect(capture).not.toHaveBeenCalled()
    expect(target.dataset.timelineCapture).toBeUndefined()
  } finally { stop(); target.remove() }
  expect(disconnect).toHaveBeenCalledOnce()
})

it('clears only automatic decoded frames and cancels in-flight paints on revocation', async () => {
  vi.useFakeTimers()
  const close = vi.fn()
  vi.stubGlobal('createImageBitmap', async () => ({ width: 64, height: 50, close }))
  const pool = new TimelineFilmPool(), image = new Blob(['ok'], { type: 'image/jpeg' })
  const read = vi.fn(async () => image), paint = vi.fn()
  const poster = (key: string) => ({ key, label: key, load: read })
  pool.request(poster('auto:1'), paint)
  pool.request(poster('original'), paint)
  await vi.advanceTimersByTimeAsync(1)
  pool.request(poster('auto:2'), paint)
  pool.forget(new Set(['auto:1', 'auto:2']))
  await vi.advanceTimersByTimeAsync(1)
  expect(close).toHaveBeenCalledOnce()
  expect(paint).toHaveBeenCalledTimes(2)
  pool.request(poster('original'), paint)
  expect(read).toHaveBeenCalledTimes(3)
  expect(paint).toHaveBeenCalledTimes(3)
})
