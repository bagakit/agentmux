import { noticeKey, type FocusNoticeIndex } from './focus-record-summary'
import type { AgentMuxMessageEventReference } from '@agentmux/core'
import { collaborationSubjectKey, type CollaborationEvidence, type CollaborationRelation, type CollaborationSubject } from './agent-collaboration'
import { api } from './api'
import type { FocusCreationEdge } from './focus-agent-creations'
import type { FocusContext } from './focus-context'
import { focusContextIdentityKey } from './focus-context-identity'
import type { FocusMessageConnection, TimelineMessage } from './focus-timeline-messages'

export type FocusMessageTrace = Pick<AgentMuxMessageEventReference, 'threadId' | 'replyTo' | 'senderRuntimeId' | 'recipientRuntimeId'> & {
  id: string
  subject: CollaborationSubject
  incarnation: string
  sequence: number
}

type TraceMessage = Omit<TimelineMessage, 'from'> & { from: string | undefined }
export type FocusCommunicationStep = Pick<FocusMessageConnection, 'sender' | 'recipient' | 'coverage'> & {
  from: string | undefined
  to: string | undefined
  message: TraceMessage & { trace: FocusMessageTrace }
}

/** Only the original message dates and orders a step. A shared thread need not be a direct reply. */
export function focusMessageTrace(subject: CollaborationSubject, incarnation: string | null, ref: AgentMuxMessageEventReference,
  sequence: number): FocusMessageTrace | undefined {
  if (!incarnation || !ref.threadId?.trim() || !Number.isSafeInteger(sequence) || sequence < 1) return
  const { threadId, replyTo, senderRuntimeId, recipientRuntimeId } = ref
  return { id: JSON.stringify([subject.hostId, subject.agentSessionId, incarnation, threadId]), subject, incarnation, threadId, replyTo, sequence,
    ...(senderRuntimeId && { senderRuntimeId }), ...(recipientRuntimeId && { recipientRuntimeId }) }
}

function originalMessage(evidence: Extract<CollaborationEvidence, { kind: 'communication' }>): Omit<TimelineMessage, 'from'> | undefined {
  const { senderSessionId, senderRuntimeId, recipientSessionId, recipientRuntimeId, messageId } = evidence.message
  const originals = evidence.events.filter(event => event.kind === 'message')
  const event = originals.length === 1 ? originals[0] : undefined
  const ref = event?.messages.length === 1 ? event.messages[0] : undefined
  const matches = (m: AgentMuxMessageEventReference) => m.messageId === messageId && m.senderSessionId === senderSessionId &&
    m.recipientSessionId === recipientSessionId && m.senderRuntimeId === senderRuntimeId && m.recipientRuntimeId === recipientRuntimeId
  if (event?.at == null || !Number.isFinite(event.at) || !ref || !matches(ref)) return
  // A submission dates the notification, not consumption. Never use a
  // delivery alone, a failed attempt or an unrelated batch member.
  const receipts = evidence.events.filter(e => e.sequence > event.sequence && e.at != null && Number.isFinite(e.at) &&
    e.at >= event.at! && (e.kind === 'a2a-notification-result' && e.state === 'submitted' ||
      e.kind === 'delivery' && e.state === 'delivered') && e.messages.some(matches))
  const submitted = receipts.filter(e => e.kind === 'a2a-notification-result')
  const candidates = submitted.length ? submitted : receipts
  const arrival = candidates.length === 1 ? candidates[0] : undefined
  const trace = focusMessageTrace(evidence.subject, evidence.incarnation, ref, event.sequence)
  return { key: evidence.id, messageId, at: event.at, senderSessionId, recipientSessionId, ...(trace && { trace }),
    ...(arrival && { arrival: { at: arrival.at!, kind: submitted.length ? 'submitted' : 'delivered' } }),
    ...(ref.senderRunId && { senderRunId: ref.senderRunId }), ...(ref.recipientRunId && { recipientRunId: ref.recipientRunId }) }
}

type Card = Pick<FocusContext, 'hostId' | 'id' | 'name'>
type CardIndex = ReadonlyMap<string, Card | null>

/** A missing or ambiguous peer loses its route, but the original still belongs to the selected participant. */
export function projectFocusCommunication(relations: readonly CollaborationRelation[],
  owner: { card: Card; subject: CollaborationSubject; runtimeId: string | undefined },
  cards: { hosts: CardIndex; runtimes: CardIndex }, coverage: string, notices?: FocusNoticeIndex) {
  const { card, subject } = owner
  const ownCard = focusContextIdentityKey(card.hostId, card.id)
  const isOwn = (id: string, runtimeId: string | undefined) => id === subject.agentSessionId && (runtimeId === undefined || runtimeId === owner.runtimeId)
  type Counts = { outgoing: number; incoming: number; messages: TimelineMessage[] }
  const peers = new Map<Card, Counts>()
  const unplaced: FocusCommunicationStep[] = []
  for (const relation of relations) {
    if (relation.kind !== 'communication') continue
    for (const evidence of relation.evidence) {
      if (evidence.kind !== 'communication') continue
      const { senderSessionId, senderRuntimeId, recipientSessionId, recipientRuntimeId } = evidence.message
      const outgoing = isOwn(senderSessionId, senderRuntimeId), incoming = isOwn(recipientSessionId, recipientRuntimeId)
      if (outgoing === incoming) continue
      const message = originalMessage(evidence)
      const id = outgoing ? recipientSessionId : senderSessionId, runtimeId = outgoing ? recipientRuntimeId : senderRuntimeId
      const peer = runtimeId === undefined ? cards.hosts.get(collaborationSubjectKey({ hostId: subject.hostId, agentSessionId: id }))
        : cards.runtimes.get(JSON.stringify([runtimeId, id]))
      // A participant may see just its own letter from a larger batch.
      // Attribute a notice only from the recipient's confirmed journal.
      if (notices && incoming && evidence.incarnation) {
        for (const event of evidence.events) {
          if (!event.notificationId || !(event.kind === 'a2a-notification' ||
            event.kind === 'a2a-notification-result' && event.state === 'submitted')) continue
          const key = noticeKey(subject.hostId, recipientSessionId, event.notificationId)
          let letters = notices.get(key)
          if (!letters) notices.set(key, letters = new Map())
          letters.set(evidence.message.messageId, { id: senderSessionId, name: peer?.name || senderSessionId })
        }
      }
      if (!peer) {
        if (message?.trace) {
          const from = outgoing ? ownCard : undefined
          unplaced.push({ from, to: outgoing ? undefined : ownCard, sender: outgoing ? card.name : senderSessionId,
            recipient: outgoing ? recipientSessionId : card.name, coverage, message: { ...message, from, trace: message.trace } })
        }
        continue
      }
      const counts: Counts = peers.get(peer) ?? { incoming: 0, outgoing: 0, messages: [] }
      if (message) counts.messages.push({ ...message, from: outgoing ? ownCard : focusContextIdentityKey(peer.hostId, peer.id) })
      counts[outgoing ? 'outgoing' : 'incoming']++
      peers.set(peer, counts)
    }
  }
  const messages: FocusMessageConnection[] = []
  for (const [peer, counts] of peers) {
    const peerCard = focusContextIdentityKey(peer.hostId, peer.id)
    const ordered = counts.messages.sort((a, b) => a.at - b.at)
    if (counts.outgoing) messages.push({ kind: 'communication', from: ownCard, to: peerCard, sender: card.name, recipient: peer.name, sent: counts.outgoing, received: counts.incoming, coverage, messages: ordered })
    else messages.push({ kind: 'communication', from: peerCard, to: ownCard, sender: peer.name, recipient: card.name, sent: counts.incoming, received: 0, coverage, messages: ordered })
  }
  return { messages, unplaced }
}

function preferObservation(next: TimelineMessage, held: TimelineMessage) {
  if (!!next.trace !== !!held.trace) return !!next.trace
  if (next.arrival?.kind !== held.arrival?.kind) return next.arrival?.kind === 'submitted' || !held.arrival
  // Keep the same participant for both directions when the evidence is equal.
  return (next.trace?.id ?? '') < (held.trace?.id ?? '')
}

/** Deduplicate drawing only. Each participant's original window still owns its thread and body reads. */
export function mergeTimelineMessages(pairs: readonly FocusMessageConnection[]): FocusMessageConnection[] {
  type Observation = { message: TimelineMessage; pair: FocusMessageConnection; to: string }
  const originals = new Map<string, Observation | null>()
  for (const pair of pairs) for (const message of pair.messages ?? []) {
    if (message.from !== pair.from && message.from !== pair.to) continue
    const to = message.from === pair.from ? pair.to : pair.from
    // The projector's key includes the Host and journal incarnation. Conflicting
    // track assignments for one original cannot establish a unique route.
    const held = originals.get(message.key)
    if (held === null) continue
    if (held && (held.message.from !== message.from || held.to !== to)) originals.set(message.key, null)
    else if (!held || preferObservation(message, held.message)) originals.set(message.key, { message, pair, to })
  }
  const ordered = [...originals.values()].filter(item => item !== null)
    .sort(({ message: a }, { message: b }) => a.at - b.at || (a.trace?.sequence ?? 0) - (b.trace?.sequence ?? 0) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const groups = new Map<string, { edge: FocusMessageConnection; messages: TimelineMessage[]; coverage: Set<string> }>()
  for (const { message, pair, to } of ordered) {
    const { from } = message
    const key = JSON.stringify(from < to ? [from, to] : [to, from])
    let group = groups.get(key)
    if (!group) {
      const forward = from === pair.from
      const messages: TimelineMessage[] = []
      const edge: FocusMessageConnection = { kind: 'communication', from, to, sent: 0, received: 0, messages,
        sender: forward ? pair.sender : pair.recipient, recipient: forward ? pair.recipient : pair.sender, coverage: pair.coverage }
      group = { edge, messages, coverage: new Set() }
      groups.set(key, group)
    }
    group.messages.push(message)
    group.edge[from === group.edge.from ? 'sent' : 'received']++
    group.coverage.add(pair.coverage)
  }
  return Array.from(groups.values(), ({ edge, coverage }) => ({ ...edge, coverage: [...coverage].join(' · ') }))
}

// Each participant can observe the same journal entry. Open one participant's
// window, preferring the recipient and keeping an already open source pinned.
export function receivedMessageTrace(edges: readonly (FocusCreationEdge | FocusMessageConnection)[], key: string, pinned?: string) {
  let selected: FocusMessageTrace | undefined
  for (const edge of edges) {
    if (edge.kind !== 'communication') continue
    for (const message of edge.messages ?? []) {
      const trace = message.trace
      if (message.key !== key || !trace) continue
      if (selected && (selected.threadId !== trace.threadId || selected.incarnation !== trace.incarnation ||
        selected.subject.hostId !== trace.subject.hostId || selected.sequence !== trace.sequence)) return
      if (!selected || trace.id === pinned || (selected.id !== pinned && trace.subject.agentSessionId === message.recipientSessionId)) selected = trace
    }
  }
  return selected
}

function inThread(message: TimelineMessage, id: string): message is TimelineMessage & { trace: FocusMessageTrace } {
  return message.trace?.id === id
}

/** Read the participant's bounded source edges, independent of visible clips and bundled arrows. */
export function focusCommunicationTrace(edges: readonly (FocusCreationEdge | FocusMessageConnection)[], id: string,
  unplaced: readonly FocusCommunicationStep[] = []): FocusCommunicationStep[] {
  const steps = unplaced.filter(step => step.message.trace.id === id)
  for (const edge of edges) {
    if (edge.kind !== 'communication') continue
    const { from, to, sender, recipient, coverage } = edge
    for (const message of edge.messages ?? []) {
      if (!inThread(message, id)) continue
      if (message.from === from) steps.push({ message, from, to, sender, recipient, coverage })
      else if (message.from === to) steps.push({ message, from: to, to: from, sender: recipient, recipient: sender, coverage })
    }
  }
  return steps.sort((a, b) => a.message.trace.sequence - b.message.trace.sequence)
}

type OriginalSource = {
  subject: CollaborationSubject
  incarnation: string | null
  messageId: string
  senderSessionId: string | null
  recipientSessionId: string | null
  threadId: string | null
}

/** Map and timeline both qualify the journal on disclosure, without consuming a delivery. */
export async function readCollaborationMessage(source: OriginalSource, active: () => boolean) {
  const { subject, incarnation, messageId, senderSessionId, recipientSessionId, threadId } = source
  const page = await api.sessions.messageEvents(subject, { latest: true, messageId, limit: 1 })
  if (page.hostId !== subject.hostId || page.participantSessionId !== subject.agentSessionId || page.incarnation !== incarnation ||
      page.messageId !== messageId) throw Error('The source journal changed. Refresh the original source before reading its message.')
  if (!active()) throw Error('This reading surface closed. The original message is retained.')
  const result = await api.sessions.readMessage(subject, messageId)
  if (!active()) throw Error('This reading surface closed. The original message is retained.')
  const envelope = result.message?.envelope
  if (result.hostId !== subject.hostId || envelope && (envelope.messageId !== messageId || envelope.senderSessionId !== senderSessionId ||
      envelope.recipientSessionId !== recipientSessionId || envelope.threadId !== threadId)) throw Error('The original message source did not match.')
  return result.message
}

export async function readFocusOriginalMessage(message: TraceMessage, active: () => boolean) {
  const { trace, messageId, senderSessionId, recipientSessionId, senderRunId, recipientRunId } = message
  if (!trace) throw Error('The original message source is unconfirmed.')
  const record = await readCollaborationMessage({ ...trace, messageId, senderSessionId, recipientSessionId }, active)
  if (!record) return null
  const { envelope } = record
  if (record.sequence !== trace.sequence || envelope.replyTo !== trace.replyTo ||
      envelope.sender.kind !== 'agent-session' || envelope.sender.agentSessionId !== senderSessionId ||
      envelope.recipient.kind !== 'agent-session' || envelope.recipient.agentSessionId !== recipientSessionId ||
      envelope.senderRuntimeId !== trace.senderRuntimeId || envelope.recipientRuntimeId !== trace.recipientRuntimeId ||
      senderRunId && envelope.senderRunId !== senderRunId || recipientRunId && envelope.recipientRunId !== recipientRunId)
    throw Error('The original message source did not match.')
  return record
}
