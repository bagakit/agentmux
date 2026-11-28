export type TimeWindow = { start: number; end: number }

export function timePosition(instant: number, window: TimeWindow): number {
  return (instant - window.start) / Math.max(1, window.end - window.start) * 100
}
