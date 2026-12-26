import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import type { FocusDescribeSpeaker } from './conversation-sender-details'
import type { FocusTimeFormatters } from './focus-timeline-ruler'
import type { FocusMessageMarker } from './focus-message-markers'
import { focusRecordTitle } from './focus-record-summary'
import { focusClipInput, focusPeerExcerpt, type FocusClipCue } from './focus-work-clips'

export type FocusMessageLine = {
  speaker: NonNullable<ConversationRecord['speaker']>
  identity: ReturnType<FocusDescribeSpeaker>
  when: 'earlier' | 'later'
  at: string
  text: string
}

export function sameFocusTrack(anchor: ConversationRecord, item: ConversationRecord) {
  return item.agentSessionId === anchor.agentSessionId && item.executionHostId === anchor.executionHostId &&
    item.sourceHostId === anchor.sourceHostId
}

/** Retain excerpts only. Marker groups already belong to one displayed track
 * and are ordered by recorded time. Pixel crowding must not change authors. */
export function focusMessageContext(groups: readonly FocusMessageMarker[], index: number,
  cues: ReadonlyMap<string, FocusClipCue> | undefined, describe: FocusDescribeSpeaker, time: FocusTimeFormatters) {
  const group = groups[index]!
  const anchor = group.records[0]!
  // Incoming peer messages can have a Run without qualifying as clip captions.
  const run = cues?.get(anchor.id)?.runId ?? focusClipInput(anchor).runId
  const lines: FocusMessageLine[] = []
  const append = (item: ConversationRecord, when: FocusMessageLine['when']) => {
    if (!item.speaker || item.recordedAt === undefined || !sameFocusTrack(anchor, item)) return
    const cue = cues?.get(item.id)
    const otherRun = cue?.runId ?? focusClipInput(item).runId
    if (run && otherRun && run !== otherRun) return
    const text = cue?.text ?? focusPeerExcerpt(item)
    if (!text) return
    const identity = describe(item.speaker)
    lines.push({ when, speaker: item.speaker, identity: { ...identity, name: focusRecordTitle(item, identity.name) }, text, at: time.clock(item.recordedAt) })
  }
  // Inspect at most twelve adjacent records per side, even at maximum compression.
  for (const step of [-1, 1]) {
    let budget = 12
    const limit = lines.length + 4
    for (let i = index + step; groups[i] && budget && lines.length < limit; i += step) {
      const records = groups[i]!.records
      for (let j = 0; j < records.length && budget && lines.length < limit; j++, budget--) {
        append(records[step < 0 ? records.length - j - 1 : j]!, step < 0 ? 'earlier' : 'later')
      }
    }
    if (step < 0) lines.reverse()
  }
  return lines
}
