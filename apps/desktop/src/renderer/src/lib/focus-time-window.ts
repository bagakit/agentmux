import type { AgentFocusHistoryEntry } from './agent-focus'
import { timelineCompression, timeAtPosition, timePosition, type TimeWindow } from './timeline-scale'

export const FOCUS_WINDOW_HOURS = [0.5, 1, 2, 4, 6, 8, 12, 18, 24, 36, 48] as const
export type FocusTimelineWindow = Readonly<{ hours: number; anchor: number | null }>
export const DEFAULT_FOCUS_WINDOW: FocusTimelineWindow = { hours: 4, anchor: null }

/** Null follows the clock. Only an explicit history choice stores an absolute instant. */
export function restoreFocusTimelineWindow(value: unknown): FocusTimelineWindow {
  if (!value || typeof value !== 'object') return DEFAULT_FOCUS_WINDOW
  const { hours, anchor } = value as Partial<FocusTimelineWindow>
  return {
    hours: FOCUS_WINDOW_HOURS.find(size => size === hours) ?? DEFAULT_FOCUS_WINDOW.hours,
    anchor: typeof anchor === 'number' && Number.isFinite(anchor) && Math.abs(anchor) < 8.64e15 - 48 * HOUR_MS ? anchor : null
  }
}

export function focusWindowLabel(hours: number): string {
  if (hours * 60 % 1 !== 0) return `${hours * 60}m`
  if (hours >= 1 && hours * 4 % 1 !== 0) return `${Math.floor(hours)}h${(hours % 1) * 60}m`
  return hours < 1 ? `${hours * 60}m` : hours > 24 && hours % 12 === 0 ? `${hours / 24}d` : `${hours}h`
}
export type FocusTimeWindow = TimeWindow
export type FocusVisit = AgentFocusHistoryEntry & { end: number | undefined }
export type FocusTimeSegment = FocusVisit & { left: number; width: number | undefined }
export type FocusWorkSegment = { enteredAt: number; left: number; width: number }
export const HOUR_MS = 60 * 60 * 1000

export function focusTimeWindow(anchor: number, hours: number, scale = 1): FocusTimeWindow {
  const compression = timelineCompression(scale)
  if (compression > 1) return {
    start: Math.max(-8.64e15, anchor - hours * HOUR_MS * 3 / 4 * compression),
    end: anchor + hours * HOUR_MS / 4, anchor, compression
  }
  return { start: anchor - hours * HOUR_MS * 3 / 4, end: anchor + hours * HOUR_MS / 4 }
}

/** Pick the closest preset that fits the original interval. The temporal
 * midpoint is not the visual midpoint on a compressed ruler. */
export function focusIntervalWindow(start: number, through: number, compression: number): FocusTimelineWindow {
  const duration = through - start
  for (const hours of FOCUS_WINDOW_HOURS) {
    const ruler = focusTimeWindow(0, hours, compression)
    const room = (margin: number) => timeAtPosition(100 - margin, ruler) - timeAtPosition(margin, ruler)
    const marginFits = room(6) >= duration
    if (!marginFits && (hours !== FOCUS_WINDOW_HOURS.at(-1) || room(0) < duration)) continue
    // The two margins grow monotonically. Subpixel precision only matters
    // on this explicit action, never on a pointer move or animation frame.
    let low = marginFits ? 6 : 0, high = 50
    for (let i = 0; i < 24; i++) {
      const margin = (low + high) / 2
      if (room(margin) >= duration) low = margin
      else high = margin
    }
    return { hours, anchor: Math.round(start - timeAtPosition(low, ruler)) }
  }
  // A very long observation may exceed even the largest preset.
  const hours = FOCUS_WINDOW_HOURS.at(-1)!
  return { hours, anchor: Math.round(start - timeAtPosition(6, focusTimeWindow(0, hours, compression))) }
}

/** Native horizontal wheel distance in the actual time ruler, excluding its identity gutter. */
export function focusWheelTimeDelta(event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'shiftKey' | 'ctrlKey' | 'metaKey'>, width: number, hours: number): number {
  if (event.ctrlKey || event.metaKey || width <= 0 || !Number.isFinite(width)) return 0
  const delta = event.shiftKey ? event.deltaX || event.deltaY : Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : 0
  if (!Number.isFinite(delta)) return 0
  const pixels = delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? width : 1)
  return pixels / width * hours * HOUR_MS
}

/** A current proven working state extends to Now; it does not establish the Run's lifetime. */
export function focusWorkSegment(enteredAt: number | null, window: FocusTimeWindow, now: number): FocusWorkSegment | null {
  if (enteredAt === null || !Number.isFinite(enteredAt) || enteredAt <= 0 || enteredAt > now || now < window.start || enteredAt > window.end) return null
  const left = timePosition(Math.max(window.start, enteredAt), window)
  const right = timePosition(Math.min(window.end, now), window)
  return { enteredAt, left, width: Math.max(0, right - left) }
}

export function focusTimeSegments(entries: readonly AgentFocusHistoryEntry[], window: FocusTimeWindow, now: number): Map<string, FocusTimeSegment[]> {
  const select = createFocusVisitWindow(orderedFocusVisits(entries, now))
  const tracks = new Map<string, FocusTimeSegment[]>()
  for (const [id, visits] of select(window)) tracks.set(id, visits.map(visit => projectFocusVisit(visit, window)))
  return tracks
}

export function orderedFocusVisits(entries: readonly AgentFocusHistoryEntry[], now: number) {
  // History is newest first. Restore insertion order before the stable time sort so ties end on the last visit.
  return entries.filter(entry => entry.focusedAt <= now).reverse().sort((a, b) => a.focusedAt - b.focusedAt)
}

// Window membership changes only at a cut. Keep layout out of grouping so
// moving a visit changes its coordinates without re-sorting every project.
export function createFocusVisitWindow(ordered: readonly AgentFocusHistoryEntry[]) {
  let first = 0, last = 0, tracks = new Map<string, FocusVisit[]>()
  function bound(at: number, inclusive: boolean) {
    let lo = 0, hi = ordered.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1, t = ordered[mid]!.focusedAt
      if (t < at || inclusive && t === at) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  return (window: FocusTimeWindow) => {
    // Include the previous visit through its known end, even on a tie.
    // The last visit has no known end and remains a point.
    const start = bound(window.start, false)
    const from = start && start < ordered.length ? start - 1 : start
    const to = bound(window.end, true)
    if (from === first && to === last) return tracks
    first = from
    last = to
    tracks = new Map()
    for (let i = from; i < to; i++) {
      const entry = ordered[i]!, visits = tracks.get(entry.sessionId) ?? []
      visits.push({ ...entry, end: ordered[i + 1]?.focusedAt })
      tracks.set(entry.sessionId, visits)
    }
    return tracks
  }
}

export function projectFocusVisit(visit: FocusVisit, window: FocusTimeWindow): FocusTimeSegment {
  const left = timePosition(Math.max(window.start, visit.focusedAt), window)
  const width = visit.end === undefined ? undefined : Math.max(0, timePosition(Math.min(window.end, visit.end), window) - left)
  return { ...visit, left, width }
}

export function localDateTime(timestamp: number): string {
  const date = new Date(timestamp)
  return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
