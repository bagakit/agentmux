import { timePosition, type TimeWindow } from './timeline-scale'
import { focusWorkThrough, type FocusWorkInterval } from './focus-work-history'

type Span = { start: number; end: number; current: boolean }
export type ProjectWork = {
  work: readonly { segment: FocusWorkInterval }[]
  currentStart: number | null
  running: boolean
}

// The overview is one stroke. Only its union needs new screen coordinates
// on a window change. Never combine the actual observations or controls.
export function projectActivity(rows: Iterable<ProjectWork>, now: number) {
  const spans: Span[] = []
  let running = false
  let nextStart = Infinity
  function add(start: number, end: number, current: boolean) {
    if (start > now) nextStart = Math.min(nextStart, start)
    else spans.push({ start, end, current })
  }
  for (const row of rows) {
    running ||= row.running
    for (const { segment } of row.work) {
      add(segment.startAt, focusWorkThrough(segment, now), segment.end === 'current')
    }
    if (row.currentStart !== null && row.currentStart > 0) add(row.currentStart, now, true)
  }
  const union: Span[] = []
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    const previous = union.at(-1)
    if (previous && previous.end >= span.start) {
      previous.end = Math.max(previous.end, span.end)
      previous.current ||= span.current
    } else union.push(span)
  }
  // Only the final stroke can be live. Advancing the playhead does not
  // re-sort history unless a newly observed start crosses the slow clock.
  function draw(window: TimeWindow, clock: number) {
    const through = (span: Span) => span.current ? Math.max(clock, span.end) : span.end
    let work = ''
    let lo = 0, hi = union.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (through(union[mid]!) < window.start) lo = mid + 1
      else hi = mid
    }
    for (let i = lo; i < union.length; i++) {
      const span = union[i]!
      if (span.start > window.end) break
      const left = timePosition(Math.max(span.start, window.start), window)
      const right = timePosition(Math.min(through(span), window.end), window)
      work += `M${left} 10h${Math.max(0, right - left)}`
    }
    const online = running && clock >= window.start && clock <= window.end ? `M${timePosition(clock, window)} 4v.01` : ''
    return { work, online }
  }
  return { validAt: (clock: number) => clock >= now && clock < nextStart, draw }
}
