import type { FocusMessageTrace } from './focus-communication-trace'
import { timePosition, type TimeWindow } from './timeline-scale'

export type MessageArrival = { at: number; kind: 'submitted' | 'delivered' }
export type TimelineMessage = {
  key: string
  at: number
  messageId: string
  senderSessionId: string
  senderRunId?: string
  recipientRunId?: string
  recipientSessionId: string
  from: string
  arrival?: MessageArrival
  trace?: FocusMessageTrace
}
export type MessageTarget = MessageArrival | { at: number; kind: 'input' | 'concurrent' }
type Member = { message: TimelineMessage; target: MessageTarget }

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
  members?: readonly Member[]
  remainder?: boolean
}

export const TIMELINE_LINK_HIT_WIDTH = 10

type Placement<T> = {
  from: HTMLElement
  to: HTMLElement
  target: MessageTarget
  draw: (edge: FocusMessageConnection, nextGap?: number) => T
}

// Group in screen space, but only within the same pair of actual clips.
// Keep the first real route and its direction. Never synthesize a mean time.
export function projectTimelineMessages<T>(pair: FocusMessageConnection, range: TimeWindow, width: number,
  locate: (edge: FocusMessageConnection) => Placement<T> | undefined, rail: (edge: FocusMessageConnection) => T, selectedKey?: string): T[] {
  const { from, to, sender, recipient, coverage } = pair
  let { sent, received } = pair
  type Group = { x: number; y: number; edge: FocusMessageConnection; link: Placement<T>; members: Member[] }
  const groups: Group[] = []
  let selected: { group: Group; edge: FocusMessageConnection; link: Placement<T> } | undefined
  const position = (time: number) => timePosition(time, range) * width / 100
  for (const message of pair.messages ?? []) {
    if (message.at < range.start) continue
    if (message.at > range.end) break
    const forward = message.from === from
    const edge: FocusMessageConnection = { kind: 'communication', coverage, sent: 1, received: 0, origin: { at: message.at, message },
      ...(forward ? { from, to, sender, recipient } : { from: to, to: from, sender: recipient, recipient: sender }) }
    const link = locate(edge)
    if (!link) continue
    if (forward) sent--
    else received--
    const x = position(message.at), y = link.target.at === message.at ? x : position(link.target.at)
    const last = groups.at(-1)
    const same = last?.edge.from === edge.from
    const member = { message, target: link.target }
    if (last && last.link.from === (same ? link.from : link.to) && last.link.to === (same ? link.to : link.from) &&
        Math.abs(last.x - (same ? x : y)) < TIMELINE_LINK_HIT_WIDTH && Math.abs(last.y - (same ? y : x)) < TIMELINE_LINK_HIT_WIDTH) {
      last.members.push(member)
      if (same) last.edge.sent++
      else last.edge.received++
    } else groups.push({ x, y, edge, link, members: [member] })
    if (message.key === selectedKey) selected = { group: groups.at(-1)!, edge, link }
  }
  if (!groups.length) return [rail(pair)]
  const result = groups.map((group, index) => {
    const { x, edge, members, link } = group
    const next = groups[index + 1]
    // A pinned member can be a reply travelling in the opposite direction.
    // Keep density and membership intact, but draw its own measured route.
    if (selected?.group === group && members.length > 1) {
      const reverse = edge.from !== selected.edge.from
      return selected.link.draw({ ...selected.edge, members, sent: reverse ? edge.received : edge.sent,
        received: reverse ? edge.sent : edge.received })
    }
    return link.draw({ ...edge, members }, next ? next.x - x : undefined)
  })
  if (sent || received) result.push(rail({ kind: 'communication', coverage, remainder: true,
    ...(sent ? { from, to, sender, recipient, sent, received }
      : { from: to, to: from, sender: recipient, recipient: sender, sent: received, received: 0 }) }))
  return result
}
