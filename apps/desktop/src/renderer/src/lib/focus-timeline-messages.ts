import { timePosition, type TimeWindow } from './timeline-scale'

export type TimelineMessage = {
  key: string
  at: number
  messageId: string
  senderSessionId: string
  recipientSessionId: string
  from: string
}

export type FocusMessageConnection = {
  kind: 'communication'
  from: string
  to: string
  sender: string
  recipient: string
  sent: number
  received: number
  coverage: string
  messages?: readonly TimelineMessage[]
  origin?: { at: number; message?: TimelineMessage }
  remainder?: boolean
}

// The existing transparent hit stroke is 10 CSS pixels wide. Keep both
// members of a collision undated rather than picking an arbitrary winner.
export const TIMELINE_LINK_HIT_WIDTH = 10

/** Consume each confirmed event once. Only the unplaced balance remains on the rail. */
export function projectTimelineMessages<T>(pair: FocusMessageConnection, range: TimeWindow, width: number,
  project: (edge: FocusMessageConnection, nextGap?: number) => T | undefined, rail: (edge: FocusMessageConnection) => T): T[] {
  const { from, to, sender, recipient, coverage } = pair
  let { sent, received } = pair
  const result: T[] = []
  let previous = -Infinity
  let pending: TimelineMessage | undefined
  function place(message: TimelineMessage, nextGap?: number) {
    const forward = message.from === from
    const link = project({ kind: 'communication', coverage, sent: 1, received: 0, origin: { at: message.at, message },
      ...(forward ? { from, to, sender, recipient } : { from: to, to: from, sender: recipient, recipient: sender }) }, nextGap)
    if (!link) return
    result.push(link)
    if (forward) sent--
    else received--
  }
  // The participant window is sorted once, independently of zoom. Reject
  // whole dense runs before looking up clips or touching their geometry.
  for (const message of pair.messages ?? []) {
    if (message.at < range.start) continue
    if (message.at > range.end) break
    const x = timePosition(message.at, range) * width / 100
    const clear = x - previous >= TIMELINE_LINK_HIT_WIDTH
    if (pending && clear) place(pending, x - previous)
    pending = clear ? message : undefined
    previous = x
  }
  if (pending) place(pending)
  if (!result.length) return [rail(pair)]
  if (sent || received) result.push(rail({ kind: 'communication', coverage, remainder: true,
    ...(sent ? { from, to, sender, recipient, sent, received }
      : { from: to, to: from, sender: recipient, recipient: sender, sent: received, received: 0 }) }))
  return result
}
