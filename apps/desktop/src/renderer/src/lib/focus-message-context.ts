import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import type { FocusDescribeSpeaker } from './conversation-sender-details'
import type { FocusTimeFormatters } from './focus-timeline-ruler'
import type { FocusMessageMarker } from './focus-message-markers'
import { focusPeerExcerpt, type FocusClipCue } from './focus-work-clips'

export type FocusMessageLine = {
  speaker: NonNullable<ConversationRecord['speaker']>
  identity: ReturnType<FocusDescribeSpeaker>
  when: 'earlier' | 'later' | 'group'
  at: string
  text: string
}

/** Retain excerpts only. Marker groups already belong to one displayed track
 * and are ordered by recorded time. Pixel crowding must not change authors. */
export function focusMessageContext(groups: readonly FocusMessageMarker[], index: number,
  cues: ReadonlyMap<string, FocusClipCue> | undefined, describe: FocusDescribeSpeaker, time: FocusTimeFormatters) {
  const group = groups[index]!
  const anchor = group.records[0]!
  const run = cues?.get(anchor.id)?.runId
  const lines: FocusMessageLine[] = []
  const append = (item: ConversationRecord, when: FocusMessageLine['when']) => {
    if (!item.speaker || item.recordedAt === undefined || item.agentSessionId !== anchor.agentSessionId ||
      item.executionHostId !== anchor.executionHostId || item.sourceHostId !== anchor.sourceHostId) return
    const cue = cues?.get(item.id)
    if (when !== 'group' && run && cue?.runId && run !== cue.runId) return
    const text = cue?.text ?? focusPeerExcerpt(item)
    if (text) lines.push({ when, speaker: item.speaker, identity: describe(item.speaker), text, at: time.clock(item.recordedAt) })
  }
  if (group.records.length > 1) {
    for (const item of group.records.slice(0, 12)) append(item, 'group')
  } else {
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
  }
  return lines
}
