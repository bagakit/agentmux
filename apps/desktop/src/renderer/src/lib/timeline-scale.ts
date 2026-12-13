import { timelineCompression } from '../timeline/src/index'
export { createTimelineIntervalIndex, TIMELINE_SCALES, timelineCompression, timeAtPosition, timePosition, timelineRowBounds, type TimeWindow } from '../timeline/src/index'

export type TimelineSurface = 'focus' | 'goal'

export function restoreTimelineScales(value: unknown) {
  const saved = value as Partial<Record<TimelineSurface, number>> | null
  return { focus: timelineCompression(saved?.focus), goal: timelineCompression(saved?.goal) }
}
