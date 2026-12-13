import { describe, expect, it } from 'vitest'
import { focusTimeWindow, focusWorkSegment, FOCUS_WINDOW_HOURS, HOUR_MS } from '../src/renderer/src/lib/focus-time-window'
import { focusRulerLabels, focusRulerTicks, DEFAULT_FOCUS_RULER } from '../src/renderer/src/lib/focus-timeline-ruler'
import { timeAtPosition, timePosition, restoreTimelineScales, TIMELINE_SCALES } from '../src/renderer/src/lib/timeline-scale'
import { focusMessageMarkers } from '../src/renderer/src/lib/focus-message-markers'
import { projectConversationRecords } from '@agentmux/client-ui/conversation-records'

const now = 50 * 24 * HOUR_MS
describe('timeline projection', () => {
  it('keeps old workbench preferences linear and validates each surface separately', () => {
    for (const stale of [null, {}, 10, { focus: '5', goal: -1 }, { focus: Infinity, goal: 1.5 }]) {
      expect(restoreTimelineScales(stale)).toEqual({ focus: 1, goal: 1 })
    }
    expect(restoreTimelineScales({ focus: 3, goal: 20 })).toEqual({ focus: 3, goal: 1 })
  })

  it.each(TIMELINE_SCALES)('round trips the full plot and preserves density at Now at %i×', compression => {
    for (const hours of FOCUS_WINDOW_HOURS) {
      const focus = focusTimeWindow(now, hours, compression)
      const goal = { start: now - hours * HOUR_MS, end: now, compression }
      expect(focus.start).toBe(now - hours * HOUR_MS * .75 * compression)
      expect(timePosition(now, focus)).toBe(75)
      expect(timePosition(now, goal)).toBe(100)
      for (const window of [focus, goal]) {
        const { start, end } = window
        expect(timePosition(start - 1, window)).toBeLessThan(0)
        expect(timePosition(end + 1, window)).toBeGreaterThan(100)
        expect(timeAtPosition(0, window)).toBe(start)
        expect(timeAtPosition(100, window)).toBe(end)
        for (let n = 0; n <= 100; n++) {
          const at = start + n * (end - start) / 100
          expect(Math.round(timeAtPosition(timePosition(at, window), window))).toBe(at)
        }
        if (compression > 1) {
          const x = (n: number) => timePosition(start + n * (now - start) / 4, window)
          const widths = [1, 2, 3, 4].map(n => x(n) - x(n - 1))
          expect(widths[0]!).toBeLessThan(widths[1]!)
          expect(widths[1]! / widths[0]!).toBeCloseTo(widths[3]! / widths[2]!, 6)
        }
      }
      const before = 75 - timePosition(now - 1000, focus)
      const after = timePosition(now + 1000, focus) - 75
      expect(before / after).toBeCloseTo(1, 3)
    }
  })

  it('places messages and work at the same instant and keeps calendar labels apart in compressed space', () => {
    const window = focusTimeWindow(now, 48, 5)
    const instant = now - 90 * HOUR_MS
    const records = projectConversationRecords({ agentSessionId: 's', timeline: { agentSessionId: 's', revision: 1, items: [
      { id: 'input', agentSessionId: 's', kind: 'user_message', authorHuman: true, source: 'user', status: 'complete',
        createdAt: instant, updatedAt: instant, title: 'Prompt', content: 'Original message' }
    ] } })
    const marker = focusMessageMarkers(records, window, 1200)[0]!
    const work = focusWorkSegment(instant, window, now)!
    expect(marker.anchorFraction * 100).toBeCloseTo(work.left)
    expect(work.left + work.width).toBeCloseTo(75)
    expect(work.left).toBeLessThan(10)
    const ticks = focusRulerTicks(window, { ...DEFAULT_FOCUS_RULER, timeZone: 'UTC' })
    expect(ticks.length).toBeLessThanOrEqual(512)
    const xs = [...focusRulerLabels(ticks, window, 960)].map(at => timePosition(at, window) * 9.6).sort((a, b) => a - b)
    expect(xs.length).toBeGreaterThan(6)
    for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(71.99)
    const free = focusRulerTicks(window, { ...DEFAULT_FOCUS_RULER, timeZone: 'UTC', mode: 'free' })
    expect(free.map(tick => Math.round(timePosition(tick.instant, window)))).toEqual([0, 25, 50, 75, 100])
  })
})
