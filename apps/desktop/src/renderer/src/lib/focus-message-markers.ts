import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import type { FocusTimeWindow } from './focus-time-window'
import { layoutTimelineMarkers, TIMELINE_MARKER_SIZE } from './timeline-marker-layout'

export type FocusMessageMarker = {
  records: readonly ConversationRecord[]
  startAt: number
  endAt: number
  fraction: number
  anchorFraction: number
}

/** Screen placement is separate from the original record times and source order. */
export function focusMessageMarkers(records: readonly ConversationRecord[], window: FocusTimeWindow, scaleWidth: number): FocusMessageMarker[] {
  const span = window.end - window.start
  const timed = records.filter(record => record.recordedAt !== undefined && Number.isFinite(record.recordedAt))
  return layoutTimelineMarkers(timed.map(record => ({ fraction: span > 0 ? (record.recordedAt! - window.start) / span : .5, member: record })), scaleWidth)
    .map(group => ({ records: group.members, fraction: group.fraction, anchorFraction: group.anchorFraction,
      startAt: Math.min(...group.members.map(record => record.recordedAt!)), endAt: Math.max(...group.members.map(record => record.recordedAt!)) }))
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
