import { dequal } from 'dequal'
import { conversationSubmissionAdopted } from '@agentmux/core/conversation'
import { conversationMessageEvidence, type ConversationRecord } from '@agentmux/client-ui/conversation-records'
import type { FocusCreationEdge } from './focus-agent-creations'
import type { FocusMessageConnection, TimelineMessage } from './focus-timeline-messages'
import { focusPeerExcerpt } from './focus-work-clips'

export type FocusTimelineMail = {
  direction: 'sent' | 'received'
  at: number
  runId: string
  peer: string
  excerpt: string
  key: string
}

type Input = {
  record: ConversationRecord
  senderSessionId: string
  recipientRunId: string
  at: number
  excerpt: string
}
type Resolved = FocusTimelineMail & { record: ConversationRecord }
type Track = { sessionId: string; hostId: string; records: readonly ConversationRecord[] }
export type MailEdges = readonly (FocusCreationEdge | FocusMessageConnection)[]
type Route = { message: TimelineMessage; to: string; sender: string; recipient: string }

// A journal id includes its incarnation. One input without an incarnation
// must never lend its text to multiple candidate originals.
function routesByEndpoint(edges: MailEdges) {
  const candidates = new Map<string, Route | null>()
  for (const edge of edges) {
    if (edge.kind !== 'communication') continue
    for (const message of edge.messages ?? []) {
      const forward = message.from === edge.from
      const to = forward ? edge.to : edge.from
      const id = JSON.stringify([to, message.messageId, message.senderSessionId])
      candidates.set(id, candidates.has(id) ? null : { message, to, sender: forward ? edge.sender : edge.recipient,
        recipient: forward ? edge.recipient : edge.sender })
    }
  }
  const routes = new Map<string, Route[]>()
  for (const candidate of candidates.values()) {
    if (!candidate) continue
    for (const key of [candidate.message.from, candidate.to]) {
      const group = routes.get(key)
      if (group) group.push(candidate)
      else routes.set(key, [candidate])
    }
  }
  return routes
}

export const NO_MAIL: readonly Resolved[] = []

// The mounted reading partition (even an empty one) owns the records. Do not
// reach into an older snapshot or fetch text from the journal to fill a gap.
function received(track: Track) {
  const inputs = new Map<string, Input | null>()
  for (const record of track.records) {
    if (record.agentSessionId !== track.sessionId || record.executionHostId && record.executionHostId !== track.hostId) continue
    const direct = conversationMessageEvidence(record).directMessage
    if (!direct) continue
    const { messageId, senderSessionId, recipientRunId } = direct
    const at = record.recordedAt
    const captured = record.original.kind === 'native' ? record.records?.filter(source =>
      source.original.kind === 'captured' && source.original.item.inputRef?.kind === 'message' &&
      source.original.item.inputRef.messageId === messageId) : undefined
    const adopted = record.original.kind === 'captured' ||
      captured?.length === 1 && conversationSubmissionAdopted(record, captured[0]!)
    const excerpt = adopted && !inputs.has(messageId) && record.author?.kind === 'agent' &&
      record.author.agentSessionId === senderSessionId && focusPeerExcerpt(record)
    inputs.set(messageId, excerpt && at !== undefined && Number.isFinite(at)
      ? { record, senderSessionId, recipientRunId, at, excerpt } : null)
  }
  return inputs
}

function matches(input: Input | null | undefined, message: TimelineMessage): input is Input {
  // A delayed input belongs to its actual recipient Run. The originally
  // targeted Run is not proof of the Run that eventually received it.
  return !!input && input.at >= message.at && input.senderSessionId === message.senderSessionId &&
    input.record.agentSessionId === message.recipientSessionId
}

// A local join over mounted rows and the deduplicated communication edges.
// Rows subscribe only to their own projection. Neither pan nor zoom enters
// this index. Ambiguous presentation keys cannot provide an endpoint.
export function createTimelineMailIndex() {
  const tracks = new Map<string, Set<Track>>()
  const inputs = new WeakMap<Track, ReturnType<typeof received>>()
  let routes = new Map<string, Route[]>()
  const cached = new Map<string, readonly Resolved[]>()
  const listeners = new Map<string, Set<() => void>>()
  // Reuse the timeline clock. Revisit only rows awaiting a future receipt,
  // even if no journal revision arrives when that receipt becomes visible.
  const pending = new Map<string, number>()
  function invalidate(key: string) {
    pending.delete(key)
    if (!cached.delete(key)) return
    listeners.get(key)?.forEach(notify => notify())
  }
  function changed(key: string) {
    const affected = new Set([key])
    for (const { message, to } of routes.get(key) ?? []) affected.add(message.from === key ? to : message.from)
    affected.forEach(invalidate)
  }
  function unique(key: string): Track | undefined {
    const group = tracks.get(key)
    return group?.size === 1 ? group.values().next().value : undefined
  }
  function read(key: string): readonly Resolved[] {
    const held = cached.get(key)
    if (held) return held
    const result: Resolved[] = []
    const now = Date.now()
    for (const route of routes.get(key) ?? []) {
      const { message, to } = route
      const sender = unique(message.from), recipient = unique(to)
      if (sender?.sessionId !== message.senderSessionId || recipient?.sessionId !== message.recipientSessionId) continue
      let index = inputs.get(recipient)
      if (!index) inputs.set(recipient, index = received(recipient))
      const input = index.get(message.messageId)
      if (!matches(input, message)) continue
      if (input.at > now) {
        pending.set(key, Math.min(pending.get(key) ?? Infinity, input.at))
        continue
      }
      const outgoing = key === message.from
      const runId = outgoing ? message.senderRunId : input.recipientRunId
      if (!runId) continue
      result.push({ key: message.key, direction: outgoing ? 'sent' : 'received', at: outgoing ? message.at : input.at,
        runId, peer: outgoing ? route.recipient : route.sender, excerpt: input.excerpt, record: input.record })
    }
    const value = result.length ? result : NO_MAIL
    cached.set(key, value)
    return value
  }
  return {
    read,
    advance() {
      const now = Date.now()
      for (const [key, at] of pending) if (at <= now) invalidate(key)
    },
    setEdges(edges: MailEdges) {
      const before = routes
      routes = routesByEndpoint(edges)
      for (const key of new Set([...before.keys(), ...routes.keys()])) {
        if (!dequal(before.get(key), routes.get(key))) invalidate(key)
      }
    },
    register(key: string, track: Track) {
      const group = tracks.get(key) ?? new Set<Track>()
      group.add(track)
      tracks.set(key, group)
      changed(key)
      return () => {
        group.delete(track)
        if (!group.size) tracks.delete(key)
        changed(key)
      }
    },
    subscribe(key: string, notify: () => void) {
      const group = listeners.get(key) ?? new Set<() => void>()
      group.add(notify)
      listeners.set(key, group)
      return () => {
        group.delete(notify)
        if (!group.size) {
          listeners.delete(key)
          pending.delete(key)
          cached.delete(key)
        }
      }
    }
  }
}
