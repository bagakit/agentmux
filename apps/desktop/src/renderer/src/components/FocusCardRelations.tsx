import { createContext, useContext, type ReactNode, useEffect, useMemo, useState } from 'react'
import { collaborationSubjectKey, createCollaborationProjector } from '../lib/agent-collaboration'
import { api } from '../lib/api'
import type { FocusContext } from '../lib/focus-context'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { useCollaborationReading } from '../lib/use-collaboration-reading'
import { FocusCardConnections } from './FocusCardConnections'
import type { FocusCardConnection, FocusMessageConnection } from './FocusConnectionDrawing'
import type { TimelineMessage } from '../lib/focus-timeline-messages'
import type { focusSelectedCreations } from '../lib/focus-agent-creations'
import { useAppStore } from '../store'

const noActivity = { current: new Set<string>() }

export const FocusRelations = createContext<{
  edges: readonly FocusCardConnection[]
  notice: ReactNode
  cards: boolean
  setTracks(active: boolean): void
} | null>(null)

/** One participant window for the board and timeline, even with both open.
 * Only the two SVG consumers subscribe to changes in this projection. */
export function FocusRelationScope({ creations, contexts, selected, cards, runtimeByHost, children }: {
  creations?: ReturnType<typeof focusSelectedCreations> | undefined
  contexts: readonly FocusContext[]
  selected?: FocusContext | undefined
  cards: boolean
  children: ReactNode
  runtimeByHost: ReadonlyMap<string, string>
}) {
  const [tracks, setTracks] = useState(false)
  const active = cards || tracks
  const control = selected?.kind === 'agent' ? selected.control : undefined
  const subject = useMemo(() => control && active ? { hostId: control.hostId, agentSessionId: control.agentSessionId } : undefined,
    [control?.hostId, control?.agentSessionId, active])
  const reading = useCollaborationReading(subject ? [subject] : [], Boolean(subject), noActivity, 'recent-messages')
  const source = reading.sources[0]
  const fact = subject ? reading.facts.find(item => item.subject.hostId === subject.hostId && item.subject.agentSessionId === subject.agentSessionId) : undefined
  const relations = useMemo(() => fact ? createCollaborationProjector()([fact]).relations : [], [fact])
  const hasQualifiedMessages = useMemo(() => relations.some(relation => relation.evidence.some(evidence =>
    evidence.kind === 'communication' && Boolean(evidence.message.senderRuntimeId || evidence.message.recipientRuntimeId))), [relations])
  const localHost = useAppStore(state => state.config?.hosts.find(host => host.id === 'local' && host.kind === 'local'))
  const transports = useAppStore(state => state.hostTransports)
  const localCut = hasQualifiedMessages && !runtimeByHost.get('local') && localHost ? fact?.incarnation : undefined
  const [local, setLocal] = useState<{ cut: string; host: typeof localHost; runtimeId?: string }>()
  useEffect(() => {
    if (!localCut) return
    let current = true
    void api.sessions.executionCoordinatorTarget().then(target => {
      if (current) setLocal({ cut: localCut, host: localHost, ...(target.hostId === 'local' ? { runtimeId: target.runtimeId } : {}) })
    }, () => { if (current) setLocal({ cut: localCut, host: localHost }) })
    return () => { current = false }
  }, [localCut, localHost])
  const confirmedRuntimes = useMemo(() => {
    const result = new Map(runtimeByHost)
    for (const [hostId, observation] of Object.entries(transports ?? {})) {
      if (!observation?.runtimeId) continue
      const known = result.get(hostId)
      if (!known || known === observation.runtimeId) result.set(hostId, observation.runtimeId)
      else result.delete(hostId)
    }
    if (local && local.cut === localCut && local.host === localHost && local.runtimeId) result.set('local', local.runtimeId)
    return result
  }, [runtimeByHost, transports, local, localCut, localHost])
  const originalCards = useMemo(() => {
    const hosts = new Map<string, FocusContext | null>(), runtimes = new Map<string, FocusContext | null>()
    const add = (index: typeof hosts, key: string, context: FocusContext) => index.set(key, index.has(key) ? null : context)
    for (const context of subject ? contexts : []) {
      if (context.kind !== 'agent') continue
      const control = context.control
      const agentSessionId = control?.agentSessionId ?? context.access?.identity.agentSessionId
      if (!agentSessionId) continue
      const runtimeId = control ? confirmedRuntimes.get(control.hostId) : context.access?.identity.runtimeId
      if (control) add(hosts, collaborationSubjectKey(control), context)
      if (runtimeId) add(runtimes, JSON.stringify([runtimeId, agentSessionId]), context)
    }
    return { hosts, runtimes }
  }, [contexts, confirmedRuntimes, subject])
  const messages = useMemo(() => {
    if (!subject || !selected || !source?.history) return []
    const ownCard = focusContextIdentityKey(selected.hostId, selected.id)
    const ownRuntime = confirmedRuntimes.get(subject.hostId)
    const isOwn = (id: string, runtimeId: string | undefined) => id === subject.agentSessionId && (runtimeId === undefined || runtimeId === ownRuntime)
    type Counts = { outgoing: number; incoming: number; messages: TimelineMessage[] }
    const peers = new Map<FocusContext, Counts>()
    for (const relation of relations) {
      if (relation.kind !== 'communication') continue
      for (const evidence of relation.evidence) {
        if (evidence.kind !== 'communication') continue
        const { senderSessionId, senderRuntimeId, recipientSessionId, recipientRuntimeId } = evidence.message
        const outgoing = isOwn(senderSessionId, senderRuntimeId), incoming = isOwn(recipientSessionId, recipientRuntimeId)
        if (outgoing === incoming) continue
        const id = outgoing ? recipientSessionId : senderSessionId, runtimeId = outgoing ? recipientRuntimeId : senderRuntimeId
        const peer = runtimeId === undefined ? originalCards.hosts.get(collaborationSubjectKey({ hostId: subject.hostId, agentSessionId: id }))
          : originalCards.runtimes.get(JSON.stringify([runtimeId, id]))
        if (!peer) continue
        const counts: Counts = peers.get(peer) ?? { incoming: 0, outgoing: 0, messages: [] }
        // Only an original message can date the sending clip. Keep the
        // original identity even when several messages share a card pair.
        const originals = evidence.events.filter(event => event.kind === 'message')
        const event = originals.length === 1 ? originals[0] : undefined
        const ref = event?.messages.length === 1 ? event.messages[0] : undefined
        if (event?.at != null && Number.isFinite(event.at) && ref?.messageId === evidence.message.messageId &&
            ref.senderSessionId === senderSessionId && ref.recipientSessionId === recipientSessionId &&
            ref.senderRuntimeId === senderRuntimeId && ref.recipientRuntimeId === recipientRuntimeId) {
          // A submission dates the notification, not consumption. Never use a
          // delivery alone, a failed attempt or an unrelated batch member.
          const receipts = evidence.events.filter(e => e.sequence > event.sequence && e.at != null && Number.isFinite(e.at) &&
            e.at >= event.at! && (e.kind === 'a2a-notification-result' && e.state === 'submitted' ||
              e.kind === 'delivery' && e.state === 'delivered') && e.messages.some(m => m.messageId === ref.messageId &&
              m.senderSessionId === senderSessionId && m.recipientSessionId === recipientSessionId &&
              m.senderRuntimeId === senderRuntimeId && m.recipientRuntimeId === recipientRuntimeId))
          const submitted = receipts.filter(e => e.kind === 'a2a-notification-result')
          const candidates = submitted.length ? submitted : receipts
          const arrival = candidates.length === 1 ? candidates[0] : undefined
          counts.messages.push({ ...(arrival && { arrival: { at: arrival.at!, kind: submitted.length ? 'submitted' : 'delivered' } }),
            ...(ref.senderRunId && { senderRunId: ref.senderRunId }), ...(ref.recipientRunId && { recipientRunId: ref.recipientRunId }),
            key: evidence.id, messageId: ref.messageId, at: event.at, senderSessionId, recipientSessionId,
            from: outgoing ? ownCard : focusContextIdentityKey(peer.hostId, peer.id) })
        }
        counts[outgoing ? 'outgoing' : 'incoming']++
        peers.set(peer, counts)
      }
    }
    const window = source.history.before === null ? 'Loaded message window' : 'Latest recorded window · Earlier events exist'
    const coverage = source.issues.events ? 'Last loaded message window · Refresh needed' : source.observationIssue
      ? `${window} · Live updates unconfirmed` : window
    const result: FocusMessageConnection[] = []
    for (const [card, counts] of peers) {
      const peerCard = focusContextIdentityKey(card.hostId, card.id)
      const messages = counts.messages.sort((a, b) => a.at - b.at)
      if (counts.outgoing) result.push({ kind: 'communication', from: ownCard, to: peerCard, sender: selected.name, recipient: card.name, sent: counts.outgoing, received: counts.incoming, coverage, messages })
      else result.push({ kind: 'communication', from: peerCard, to: ownCard, sender: card.name, recipient: selected.name, sent: counts.incoming, received: 0, coverage, messages })
    }
    return result
  }, [subject, selected, source?.history, source?.issues.events, source?.observationIssue, relations, originalCards, confirmedRuntimes])
  const edges = useMemo(() => [...creations?.edges ?? [], ...messages], [creations, messages])
  const notice = subject && source?.issues.events ? <div className="focus-message-connection-notice" role="status" title={source.issues.events}>
    <span>Message links could not refresh.</span><button type="button" onClick={() => reading.act(subject, 'refresh')}>Retry</button>
  </div> : null
  return <FocusRelations.Provider value={{ edges, cards, notice, setTracks }}>{children}</FocusRelations.Provider>
}

export function FocusCardRelations({ list }: { list: boolean }) {
  const scope = useContext(FocusRelations)
  if (!scope) return null
  const edges = list ? scope.edges.filter(edge => edge.kind !== 'communication') : scope.edges
  return <>
    {edges.length ? <FocusCardConnections edges={edges} requirePinnedEndpoint={list} /> : null}
    {scope.cards && scope.notice}
  </>
}
