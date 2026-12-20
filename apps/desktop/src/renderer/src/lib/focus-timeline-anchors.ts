import { createTimelineIntervalIndex } from './timeline-scale'
import type { MessageTarget, TimelineMessage } from './focus-timeline-messages'

// Index mounted clips once per track revision. A group or coincident wall
// clock cannot identify a message, nor can it invalidate an unrelated clip.
export function indexAnchors(track: HTMLElement) {
  const spans: { node: HTMLElement; start: number; end: number }[] = []
  type Input = { messageId: string; at: number; senderSessionId: string; recipientSessionId: string; recipientRunId: string }
  const inputs = new Map<string, Input | null>()
  if (track.dataset.directInputs) {
    for (const entry of JSON.parse(track.dataset.directInputs) as Input[]) {
      inputs.set(entry.messageId, inputs.has(entry.messageId) ? null : entry)
    }
  }
  const direct = new Map<string, HTMLElement | null>()
  for (const node of track.querySelectorAll<HTMLElement>('[data-direct-message-id]')) {
    const id = node.dataset.directMessageId
    if (id) direct.set(id, direct.has(id) || node.classList.contains('recent-focus__message--group') ? null : node)
  }
  for (const element of track.getElementsByClassName('recent-focus__working')) {
    const node = element as HTMLElement
    const start = Number(node.dataset.workingEnteredAt), end = Number(node.dataset.workingThrough)
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) spans.push({ node, start, end })
  }
  const index = createTimelineIntervalIndex(spans, s => s.start, s => s.end)
  // null is conflicting evidence. undefined is simply no working interval.
  function work(at: number) {
    let match: HTMLElement | undefined
    for (const { node, end } of index.query({ start: at, end: at })) {
      const { workEnd, runId } = node.dataset
      const current = workEnd === 'current' || !workEnd && node.classList.contains('is-current')
      if (at === end && !current) continue
      if (match || !runId || node.classList.contains('has-unknown-start') ||
          !current && workEnd !== 'state-change' && workEnd !== 'run-ended') return null
      match = node
    }
    return match
  }
  // A known input can be outside the current time window. Framing uses
  // its time, while drawing additionally needs an actual visible anchor.
  function arrival(message: Omit<TimelineMessage, 'from'>) {
    const marker = direct.get(message.messageId)
    const input = inputs.get(message.messageId)
    if (marker === null || input === null) return
    if (marker || input) {
      const at = input?.at ?? Number(marker?.dataset.messageAt)
      const run = input?.recipientRunId ?? marker?.dataset.directRun
      if (!run || !Number.isFinite(at) || at < message.at) return
      if (input && (input.senderSessionId !== message.senderSessionId || input.recipientSessionId !== message.recipientSessionId)) return
      if (marker && (marker.dataset.directSender !== message.senderSessionId || marker.dataset.directRecipient !== message.recipientSessionId ||
          marker.dataset.directRun !== run || Number(marker.dataset.messageAt) !== at || Number(marker.dataset.messageThrough) !== at)) return
      return { target: { at, kind: 'input' as const }, run, marker }
    }
    return { target: message.arrival ?? { at: message.at, kind: 'concurrent' as const } }
  }
  function recipient(message: TimelineMessage): { node: HTMLElement; target: MessageTarget; marker?: HTMLElement } | undefined {
    const result = arrival(message)
    if (!result) return
    const { target, run, marker } = result
    if (target.kind === 'input') {
      const clip = work(target.at)
      if (clip === null || clip && clip.dataset.runId !== run) return
      const node = clip ?? marker
      if (node) return { node, target, ...(marker && clip && { marker }) }
      return
    }
    const node = work(target.at)
    // The original target Run can constrain a simultaneous match. It
    // cannot overrule an authenticated input on a subsequent Run.
    if (node && (!message.recipientRunId || message.recipientRunId === node.dataset.runId)) return { node, target }
  }
  function child(at: number, runId?: string) {
    const first = Number(track.dataset.firstWorkAt)
    // First in the original bounded history, never first in this viewport.
    const time = first > at ? first : at
    const node = work(time)
    if (node && (!runId || node.dataset.runId === runId)) return { node, target: { at: time, kind: 'concurrent' as const } }
  }
  return { work, recipient, child, arrival }
}
