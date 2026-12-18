export * from './markers.js'
export * from './intervals.js'

export type TimeWindow = {
  start: number
  end: number
  compression?: number
  /** Under compression an interior anchor reserves the final quarter for linear time. */
  anchor?: number
}
export const TIMELINE_SCALES = [1, 2, 3, 4, 5] as const

export function timelineCompression(value: unknown) {
  return TIMELINE_SCALES.find(scale => value === scale) ?? 1
}

// For f(u) = expm1(k*u) / expm1(k), choose k so f'(1) equals the
// lookback multiplier. A caller can show N times as much history
// without changing seconds per pixel at the join. Solve once per preset.
const curves = TIMELINE_SCALES.map(ratio => {
  if (ratio === 1) return null
  let low = 0, high: number = ratio
  for (let i = 0; i < 48; i++) {
    const k = (low + high) / 2
    if (k / -Math.expm1(-k) < ratio) low = k
    else high = k
  }
  return { rate: high, span: Math.expm1(high) }
})

export function timePosition(instant: number, window: TimeWindow): number {
  const { start, end, anchor = end } = window
  const curve = curves[(window.compression ?? 1) - 1]
  if (!curve || !(anchor > start && anchor <= end) || instant < start || instant > end) {
    return (instant - start) / (end > start ? end - start : 1) * 100
  }
  if (instant >= anchor) return anchor === end ? 100 : 75 + (instant - anchor) / (end - anchor) * 25
  return (anchor === end ? 100 : 75) * Math.expm1(curve.rate * ((instant - start) / (anchor - start))) / curve.span
}

export function timeAtPosition(percent: number, window: TimeWindow): number {
  const { start, end, anchor = end } = window
  const curve = curves[(window.compression ?? 1) - 1]
  if (!curve || !(anchor > start && anchor <= end) || percent < 0 || percent > 100) return start + percent / 100 * (end - start)
  const split = anchor === end ? 100 : 75
  if (percent >= split) return anchor === end ? end : anchor + (percent - split) / 25 * (end - anchor)
  return start + Math.log1p(percent / split * curve.span) / curve.rate * (anchor - start)
}

type Interval = Pick<TimeWindow, 'start' | 'end'>
const intervalStart = (item: Interval) => item.start
const intervalEnd = (item: Interval) => item.end

/** Group three or more intervals under one movable CSS box. Pass original,
 * unclipped endpoints and fall back to timePosition when no box is returned. */
export function timelineRowBounds<T>(...args:
  | [items: readonly Interval[], range: TimeWindow]
  | [items: readonly T[], range: TimeWindow, startOf: (item: T) => number, endOf: (item: T) => number]
) {
  return args.length === 2 ? rowBounds(args[0], args[1], intervalStart, intervalEnd) : rowBounds(...args)
}

function rowBounds<T>(items: readonly T[], range: TimeWindow, startOf: (item: T) => number, endOf: (item: T) => number) {
  const { start: left, end: right, anchor } = range
  const compression = range.compression ?? 1
  const span = right - left
  if (items.length < 3 || !Number.isFinite(span) || span <= 0) return
  const curve = curves[compression - 1]
  // A linear tail tangent at the 75% join stays inside the extrapolated box.
  if (compression !== 1 && (!curve || anchor === undefined || !(left < anchor && anchor < right)
    || anchor - left !== 3 * compression * (right - anchor))) return
  let start = Infinity, end = -Infinity
  for (const item of items) {
    const from = startOf(item), to = endOf(item)
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) return
    start = Math.min(start, from)
    end = Math.max(end, to)
  }
  if (start > right || end < left) return
  if (curve && anchor !== undefined) {
    if (start >= anchor || start < left - span || end > right + span || end - start > 2 * span) return
    // Translating an exponential changes only its offset and scale. Keep
    // both time bounds fixed, even when the last clip crosses the join.
    const rate = curve.rate / (anchor - left)
    const offset = rate * (start - left)
    const extent = Math.expm1(rate * (end - start))
    const origin = 75 * Math.expm1(offset) / curve.span
    const width = 75 * Math.exp(offset) * extent / curve.span
    // Avoid dividing by a vanishing CSS width or expanding past two viewports.
    if (!(width >= 1e-6 && width <= 200)) return
    const local = (at: number) => at <= anchor
      ? Math.expm1(rate * (at - start)) / extent * 100
      : (timePosition(at, range) - origin) / width * 100
    return {
      start, end,
      style: { left: `${origin}%`, width: `${width}%` },
      // Each pair is a gap and a clip. Bound cumulative CSS track rounding
      // to half a CSS pixel at 1/64 px precision. Never reorder overlapping cuts.
      gridColumns<U>(visible: readonly U[], from: (item: U) => number, to: (item: U) => number) {
        if (visible.length < 3 || visible.length > 16) return
        let previous = 0
        const columns: string[] = []
        for (const item of visible) {
          const a = Math.max(left, from(item)), b = Math.min(right, to(item))
          if (!(a >= start && b <= end && a <= b)) return
          const x = local(a), next = local(b)
          if (x < previous) return
          columns.push(`${x - previous}%`, `${next - x}%`)
          previous = next
        }
        return columns.join(' ')
      },
      place(from: number, to: number) {
        const x = local(Math.max(left, from))
        return { left: `${x}%`, width: `${Math.max(0, local(Math.min(right, to)) - x)}%` }
      }
    }
  }
  // Share one viewport of overscan across both edges. A clip crossing
  // the right edge need not move every other clip's local coordinates.
  start = Math.max(start, left - span)
  end = Math.min(end, right + span, start + 2 * span)
  const duration = end - start
  if (duration <= 0) return
  return {
    start, end,
    style: { left: `${(start - left) / span * 100}%`, width: `${duration / span * 100}%` },
    place(from: number, to: number) {
      const visibleStart = Math.max(left, from)
      return {
        left: `${(visibleStart - start) / duration * 100}%`,
        width: `${Math.max(0, Math.min(right, to) - visibleStart) / duration * 100}%`
      }
    }
  }
}
