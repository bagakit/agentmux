import { conversationA2ANotificationId } from '@agentmux/core/conversation'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { createTimelineIntervalIndex, timePosition } from './timeline-scale'
import type { FocusTimeWindow } from './focus-time-window'
import { layoutTimelineMarkers, TIMELINE_MARKER_SIZE } from './timeline-marker-layout'

/** Speaker identity belongs to the projected record. Never infer A2A from
 * a message body, a filename or the current session's name. */
export function focusMessageVoice(record: ConversationRecord) {
  const { author, role, input } = record
  if (record.speaker?.nativeCollaboration || conversationA2ANotificationId(record)) return 'a2a'
  if (role !== 'message') return undefined
  if (author?.kind === 'human') return 'user'
  if (author?.kind === 'agent') return input || author.agentSessionId !== record.agentSessionId ? 'a2a' : 'agent'
  return undefined
}

export type FocusMessageMarker = {
  records: readonly ConversationRecord[]
  startAt: number
  endAt: number
  fraction: number
  anchorFraction: number
}

/** Keep only the time index of an immutable reader page. A new page or a
 * released surface can be collected with its original records. */
export function createFocusMessageIndex() {
  const cache = new WeakMap<readonly ConversationRecord[], ReturnType<typeof createTimelineIntervalIndex<ConversationRecord>>>()
  const at = (record: ConversationRecord) => record.recordedAt!
  return (records: readonly ConversationRecord[]) => {
    let index = cache.get(records)
    if (!index) {
      index = createTimelineIntervalIndex(records.filter(record => Number.isFinite(at(record))), at, at)
      cache.set(records, index)
    }
    return index
  }
}

export function focusMessageRange(records: readonly ConversationRecord[]) {
  let startAt = Infinity, endAt = -Infinity
  for (const { recordedAt } of records) {
    startAt = Math.min(startAt, recordedAt!)
    endAt = Math.max(endAt, recordedAt!)
  }
  return { startAt, endAt }
}

/** Screen placement is separate from the original record times and source order. */
export function focusMessageMarkers(records: readonly ConversationRecord[], window: FocusTimeWindow, scaleWidth: number): FocusMessageMarker[] {
  const span = window.end - window.start
  const timed = records.filter(record => record.recordedAt !== undefined && Number.isFinite(record.recordedAt))
  return layoutTimelineMarkers(timed.map(record => ({ fraction: span > 0 ? timePosition(record.recordedAt!, window) / 100 : .5, member: record })), scaleWidth)
    .map(({ members, fraction, anchorFraction }) => ({ records: members, fraction, anchorFraction, ...focusMessageRange(members) }))
}

/** Each marker can use half of either neighbouring gap or the full edge.
 * Keep the compact avatar alone where the action would be unreadable. */
export function focusMarkerLabelSpace(groups: readonly FocusMessageMarker[], index: number, width: number) {
  const at = groups[index]!.fraction
  const left = index === 0 ? at : (at - groups[index - 1]!.fraction) / 2
  const right = index === groups.length - 1 ? 1 - at : (groups[index + 1]!.fraction - at) / 2
  const available = Math.floor(Math.max(left, right) * width) - TIMELINE_MARKER_SIZE / 2 - 8
  return available >= 72 ? { side: right >= left ? 'right' : 'left', width: available } : null
}

/** Text and film share the widest free part of the clip. Leave the button
 * itself at its original times. Screen groups are already sorted, so a short
 * interval need not visit every visible message on a long-running track. */
export function focusClipInsets(groups: readonly Pick<FocusMessageMarker, 'fraction'>[], scaleWidth: number, left: number, width: number) {
  if (!groups.length || !(scaleWidth > 0)) return undefined
  const half = TIMELINE_MARKER_SIZE / 2 + 2
  const start = left * scaleWidth / 100, stop = (left + width) * scaleWidth / 100
  let lo = 0, hi = groups.length
  while (lo < hi) {
    const mid = (hi + lo) >>> 1
    if (groups[mid]!.fraction * scaleWidth + half <= start) lo = mid + 1
    else hi = mid
  }
  let cursor = start, best = start, size = 0
  for (let i = lo; i < groups.length; i++) {
    const center = groups[i]!.fraction * scaleWidth
    if (center - half >= stop) break
    if (center - half - cursor > size) { best = cursor; size = center - half - cursor }
    cursor = center + half
  }
  if (cursor === start) return undefined
  if (stop - cursor > size) { best = cursor; size = stop - cursor }
  return { left: Math.ceil(best - start), right: Math.max(0, Math.ceil(stop - (best + size))) }
}
