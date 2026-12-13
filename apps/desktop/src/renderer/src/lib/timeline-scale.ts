export type TimeWindow = {
  start: number
  end: number
  compression?: number
  /** Focus keeps the last quarter of the ruler at the original clock rate. */
  anchor?: number
}
export type TimelineSurface = 'focus' | 'goal'
export const TIMELINE_SCALES = [1, 2, 3, 4, 5] as const

export function timelineCompression(value: unknown) {
  return TIMELINE_SCALES.find(scale => value === scale) ?? 1
}

export function restoreTimelineScales(value: unknown) {
  const saved = value as Partial<Record<TimelineSurface, number>> | null
  return { focus: timelineCompression(saved?.focus), goal: timelineCompression(saved?.goal) }
}

// For f(u) = expm1(k*u) / expm1(k), choose k so f'(1) equals the
// lookback multiplier. Focus can then show N times as much history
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
  if (!curve || anchor <= start || instant < start || instant > end) {
    return (instant - start) / Math.max(1, end - start) * 100
  }
  if (instant >= anchor) return anchor === end ? 100 : 75 + (instant - anchor) / (end - anchor) * 25
  return (anchor === end ? 100 : 75) * Math.expm1(curve.rate * ((instant - start) / (anchor - start))) / curve.span
}

export function timeAtPosition(percent: number, window: TimeWindow): number {
  const { start, end, anchor = end } = window
  const curve = curves[(window.compression ?? 1) - 1]
  if (!curve || anchor <= start || percent < 0 || percent > 100) return start + percent / 100 * (end - start)
  const split = anchor === end ? 100 : 75
  if (percent >= split) return anchor === end ? end : anchor + (percent - split) / 25 * (end - anchor)
  return start + Math.log1p(percent / split * curve.span) / curve.rate * (anchor - start)
}
