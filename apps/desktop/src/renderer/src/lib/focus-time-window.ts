import type { AgentFocusHistoryEntry } from './agent-focus'
import { timelineCompression, timePosition, type TimeWindow } from './timeline-scale'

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
export type FocusTimeSegment = AgentFocusHistoryEntry & { end: number | undefined; left: number; width: number | undefined }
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
  return projectFocusVisits(orderedFocusVisits(entries, now), window)
}

export function orderedFocusVisits(entries: readonly AgentFocusHistoryEntry[], now: number) {
  // History is newest first. Restore insertion order before the stable time sort so ties end on the last visit.
  return entries.filter(entry => entry.focusedAt <= now).reverse().sort((a, b) => a.focusedAt - b.focusedAt)
}

export function projectFocusVisits(ordered: readonly AgentFocusHistoryEntry[], window: FocusTimeWindow) {
  const tracks = new Map<string, FocusTimeSegment[]>()
  // Include the previous visit if it intersects the leading edge. Preserve
  // every tie on the boundary, including zero-duration visits.
  let lo = 0, hi = ordered.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (ordered[mid]!.focusedAt < window.start) lo = mid + 1
    else hi = mid
  }
  for (let index = Math.max(0, lo - 1); index < ordered.length; index++) {
    const entry = ordered[index]!, end = ordered[index + 1]?.focusedAt
    if (entry.focusedAt > window.end) break
    if ((end ?? entry.focusedAt) < window.start) continue
    const left = timePosition(Math.max(window.start, entry.focusedAt), window)
    const width = end === undefined ? undefined : Math.max(0, timePosition(Math.min(window.end, end), window) - left)
    const track = tracks.get(entry.sessionId) ?? []
    track.push({ ...entry, end, left, width }); tracks.set(entry.sessionId, track)
  }
  return tracks
}

export function localDateTime(timestamp: number): string {
  const date = new Date(timestamp)
  return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
