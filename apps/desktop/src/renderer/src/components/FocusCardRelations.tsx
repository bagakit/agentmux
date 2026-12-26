import type { FocusNotices, FocusNoticeIndex } from '../lib/focus-record-summary'
import { createContext, useContext, type ReactNode, useEffect, useMemo, useState } from 'react'
import { collaborationSubjectKey, createCollaborationProjector } from '../lib/agent-collaboration'
import { api } from '../lib/api'
import { mergeTimelineMessages, projectFocusCommunication, type FocusCommunicationStep } from '../lib/focus-communication-trace'
import type { FocusContext } from '../lib/focus-context'
import { useCollaborationReading } from '../lib/use-collaboration-reading'
import { FocusCardConnections } from './FocusCardConnections'
import type { FocusCardConnection } from './FocusConnectionDrawing'
import { focusTimelineCreations, type FocusAgentCreations, type focusSelectedCreations } from '../lib/focus-agent-creations'
import { focusContextIdentityKey } from '../lib/focus-context-identity'
import { shallow } from 'zustand/shallow'
import { useAppStore } from '../store'

const noActivity = { current: new Set<string>() }

// This callback stays stable while link data changes. Timeline rows never
// subscribe to the message windows they make visible.
type Endpoint = Pick<FocusContext, 'hostId' | 'id' | 'name'>
export type TimelineParticipant = Endpoint & { historical: boolean }
type Viewport = ReadonlyMap<string, TimelineParticipant>
type Demand = { viewport: Viewport; pinned: ReadonlySet<string> | null; retained: Viewport }
export const FocusTrackDemand = createContext<((tracks: Viewport) => void) | undefined>(undefined)

export const FocusRelations = createContext<{
  edges: readonly FocusCardConnection[]
  cardEdges?: readonly FocusCardConnection[]
  originals?: readonly FocusCardConnection[]
  notices?: FocusNotices
  mailEdges?: readonly FocusCardConnection[]
  pin?: (keys: ReadonlySet<string> | null) => void
  unplaced?: readonly FocusCommunicationStep[]
  notice: ReactNode
  cards: boolean
  setTracks(active: boolean): void
} | null>(null)

/** Cards follow selection. Tracks follow the viewport. Both consume the
 * same bounded participant window when they address the same journal. */
export function FocusRelationScope({ creation, timeline, creations, contexts, selected, cards, runtimeByHost, children }: {
  creation: FocusAgentCreations
  timeline: boolean
  creations?: ReturnType<typeof focusSelectedCreations> | undefined
  contexts: readonly FocusContext[]
  selected?: FocusContext | undefined
  cards: boolean
  children: ReactNode
  runtimeByHost: ReadonlyMap<string, string>
}) {
  const [mounted, setTracks] = useState(false)
  const tracks = mounted && timeline
  const [{ viewport, pinned, retained }, setDemand] = useState<Demand>(() => ({ viewport: new Map(), pinned: null, retained: new Map() }))
  const report = useMemo(() => (viewport: Viewport) =>
    setDemand(previous => shallow(previous.viewport, viewport) ? previous : { ...previous, viewport }), [])
  // A trace can scroll away from both ends. Retain only the identities
  // known at selection, with no subscription or geometry for archived rows.
  const pin = useMemo(() => (pinned: ReadonlySet<string> | null) => setDemand(({ viewport }) => ({
    viewport, pinned, retained: new Map(pinned ? [...viewport].filter(([, row]) => row.historical) : [])
  })), [])
  const control = selected?.kind === 'agent' ? selected.control : undefined
  const selectedKey = control && (cards || tracks) ? collaborationSubjectKey(control) : undefined
  const visible = useMemo(() => {
    const result = new Map<string, Endpoint & { current?: FocusContext }>()
    if (!tracks) return result
    for (const [key, row] of viewport) if (row.historical) result.set(key, row)
    for (const card of contexts) {
      if (card.kind !== 'agent') continue
      const key = focusContextIdentityKey(card.hostId, card.id)
      if (viewport.get(key)?.historical === false) result.set(key, { hostId: card.hostId, id: card.id, name: card.name, current: card })
    }
    return result
  }, [contexts, tracks, viewport])
  const participants = useMemo(() => {
    const result = new Map<string, FocusContext>()
    if (selectedKey && selected) result.set(selectedKey, selected)
    if (tracks) for (const card of contexts) {
      if (card.kind !== 'agent' || !card.control) continue
      const key = collaborationSubjectKey(card.control)
      if (pinned?.has(key) || visible.has(focusContextIdentityKey(card.hostId, card.id))) result.set(key, card)
    }
    return result
  }, [contexts, tracks, visible, selected, selectedKey, pinned])
  const subjects = useMemo(() => Array.from(participants.values(), card => {
    const { hostId, agentSessionId } = card.control!
    return { hostId, agentSessionId }
  }), [participants])
  const reading = useCollaborationReading(subjects, subjects.length > 0, noActivity, 'recent-messages')
  const windows = useMemo(() => reading.sources.flatMap(source => {
    if (!source.history || !source.events.length) return []
    const relations = createCollaborationProjector()([source]).relations
    if (!relations.some(relation => relation.kind === 'communication')) return []
    const window = source.history.before === null ? 'Loaded message window' : 'Latest recorded window · Earlier events exist'
    const coverage = source.issues.events ? 'Last loaded message window · Refresh needed' : source.observationIssue
      ? `${window} · Live updates unconfirmed` : window
    return [{ source, relations, coverage }]
  }), [reading.sources])
  const qualified = windows.find(({ relations }) => relations.some(relation => relation.evidence.some(evidence =>
    evidence.kind === 'communication' && Boolean(evidence.message.senderRuntimeId || evidence.message.recipientRuntimeId))))
  const localHost = useAppStore(state => state.config?.hosts.find(host => host.id === 'local' && host.kind === 'local'))
  const transports = useAppStore(state => state.hostTransports)
  const localCut = !runtimeByHost.get('local') && localHost ? qualified?.source.incarnation : undefined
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
  // Recap updates replace contexts even when no message needs a peer.
  const needsEndpoints = windows.length > 0
  const originalCards = useMemo(() => {
    const hosts = new Map<string, Endpoint | null>(), runtimes = new Map<string, Endpoint | null>()
    if (!needsEndpoints) return { hosts, runtimes }
    const add = (index: typeof hosts, key: string, context: Endpoint) => index.set(key, index.has(key) ? null : context)
    for (const context of contexts) {
      if (context.kind !== 'agent') continue
      const control = context.control
      const agentSessionId = control?.agentSessionId ?? context.access?.identity.agentSessionId
      if (!agentSessionId) continue
      const runtimeId = control ? confirmedRuntimes.get(control.hostId) : context.access?.identity.runtimeId
      if (control) add(hosts, collaborationSubjectKey(control), context)
      if (runtimeId) add(runtimes, JSON.stringify([runtimeId, agentSessionId]), context)
    }
    return { hosts, runtimes }
  }, [contexts, confirmedRuntimes, needsEndpoints])
  const endpoints = useMemo(() => {
    const archived: Endpoint[] = [...visible.values()].filter(card => !card.current)
    for (const [key, card] of retained) {
      if (!visible.has(key) && !originalCards.hosts.has(collaborationSubjectKey({ hostId: card.hostId, agentSessionId: card.id }))) archived.push(card)
    }
    if (!archived.length) return originalCards
    // A retained row can resolve an existing observation. It grants no
    // control or additional journal access to a closed Session.
    const hosts = new Map(originalCards.hosts), runtimes = new Map(originalCards.runtimes)
    for (const card of archived) {
      const key = collaborationSubjectKey({ hostId: card.hostId, agentSessionId: card.id })
      hosts.set(key, hosts.has(key) ? null : card)
      const runtimeId = confirmedRuntimes.get(card.hostId)
      if (runtimeId) {
        const address = JSON.stringify([runtimeId, card.id])
        runtimes.set(address, runtimes.has(address) ? null : card)
      }
    }
    return { hosts, runtimes }
  }, [originalCards, visible, retained, confirmedRuntimes])
  const origins = useMemo(() => focusTimelineCreations(creation, visible), [creation, visible])
  const projection = useMemo(() => {
    const originals = [], unplaced = []
    const notices: FocusNoticeIndex = new Map()
    const cardEdges: FocusCardConnection[] = [...creations?.edges ?? []]
    for (const { source, relations, coverage } of windows) {
      const subject = source.subject, key = collaborationSubjectKey(subject)
      const card = participants.get(key)
      if (!card) continue
      const owner = { card, subject, runtimeId: confirmedRuntimes.get(subject.hostId) }
      const group = projectFocusCommunication(relations, owner, endpoints, coverage, tracks ? notices : undefined)
      if (key === selectedKey) cardEdges.push(...(endpoints === originalCards ? group :
        projectFocusCommunication(relations, owner, originalCards, coverage)).messages)
      if (tracks) {
        originals.push(...group.messages)
        unplaced.push(...group.unplaced)
      }
    }
    const mailEdges = mergeTimelineMessages(originals)
    const drawable = mailEdges.filter(pair => visible.has(pair.from) && visible.has(pair.to))
    return { edges: [...origins, ...drawable], mailEdges, notices, originals, cardEdges, unplaced }
  }, [creations, windows, participants, confirmedRuntimes, originalCards, endpoints, selectedKey, tracks, origins, visible])
  const failures = reading.sources.filter(source => source.issues.events)
  const notice = failures.length ? <div className="focus-message-connection-notice" role="status" title={failures.map(s => s.issues.events).join('\n')}>
    <span>Message links could not refresh.</span><button type="button" onClick={() => {
      for (const source of failures) reading.act(source.subject, 'refresh')
    }}>Retry</button>
  </div> : null
  return <FocusTrackDemand.Provider value={timeline ? report : undefined}>
    <FocusRelations.Provider value={{ ...projection, cards, notice, setTracks, pin }}>{children}</FocusRelations.Provider>
  </FocusTrackDemand.Provider>
}

export function FocusCardRelations({ list }: { list: boolean }) {
  const scope = useContext(FocusRelations)
  if (!scope) return null
  const all = scope.cardEdges ?? scope.edges
  const edges = list ? all.filter(edge => edge.kind !== 'communication') : all
  return <>
    {edges.length ? <FocusCardConnections edges={edges} requirePinnedEndpoint={list} /> : null}
    {scope.cards && scope.notice}
  </>
}
