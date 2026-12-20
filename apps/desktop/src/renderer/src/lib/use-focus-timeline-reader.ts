import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import type { AgentTimelineItem } from '@agentmux/core'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import type { SessionHistoryReference } from '../../../shared/contracts'
import { usePathDisplay } from '../hooks/usePathDisplay'
import { useAppStore } from '../store'
import type { AgentFocusHistoryEntry } from './agent-focus'
import { api } from './api'
import { focusTimelineForSession, type FocusContext } from './focus-context'
import { focusContextIdentityKey } from './focus-context-identity'
import { useFocusHistorySources, type FocusHistoryCatalogue } from './focus-history-sources'
import { observeFocusInputTracks, resolveFocusInputTrack } from './focus-history-timeline'
import type { FocusProjectLane } from './focus-project-lanes'
import { describeFocusRecordSource, focusRecordArchives, focusRecordSources } from './focus-record-sources'
import { createFocusTimelineRecords, EMPTY_FOCUS_MESSAGES, focusCaptureNotice, type PreviewOrigin } from './focus-timeline-records'
import { sessionPresentationById } from './session-presentation'
import { useFocusTimelineWindow } from './use-focus-timeline-window'

type ReaderInputs = {
  active: boolean; collapsed: boolean; open: boolean
  contexts: readonly FocusContext[]; currentSessionId: string | null; entries: readonly AgentFocusHistoryEntry[]
  lanes: readonly FocusProjectLane[] | undefined; projectScope: { projects: readonly { id: string }[] } | undefined
  catalogue: FocusHistoryCatalogue | undefined
  preview: { interactive: boolean; message: ConversationRecord | undefined; origin?: PreviewOrigin | undefined } | null
}

const AUTOMATIC = { key: null as string | null, earlier: false }
const SOURCE_BATCH = 30

/** Project filtering restricts automatic reading, never an explicit choice or a pinned preview. */
function focusReaderInScope(context: FocusContext | undefined, lanes: ReaderInputs['lanes'], scope: ReaderInputs['projectScope']) {
  if (!scope?.projects.length) return true
  return !!context && !!lanes?.some(lane => lane.contextRefs.some(ref => ref.hostId === context.hostId && ref.id === context.id)
    && scope.projects.some(project => project.id === JSON.stringify([lane.hostId, lane.projectId])))
}

/** Select the exact public source. A mounted address can never fall through to a local port. */
function focusReaderReference(context: FocusContext | undefined, presentation: SessionHistoryReference | undefined) {
  if (!presentation) return undefined
  if (context?.access) return context.access.conversationReference
  const control = context?.control
  return control ? { hostId: control.hostId, agentSessionId: control.agentSessionId } : presentation
}

export function useFocusTimelineReader({ active, collapsed, open, contexts, currentSessionId, entries, lanes, projectScope,
  catalogue: sharedCatalogue, preview }: ReaderInputs) {
  const displayPath = usePathDisplay()
  const [choice, choose] = useState(AUTOMATIC)
  const { key: readingKey, earlier } = choice
  useEffect(() => { if (collapsed) choose(AUTOMATIC) }, [collapsed])
  const localCatalogue = useFocusHistorySources(!sharedCatalogue && active, undefined, false)
  const catalogue = sharedCatalogue ?? localCatalogue
  const [sourceLimit, setSourceLimit] = useState(SOURCE_BATCH)
  const observations = useMemo(() => observeFocusInputTracks(entries), [entries])
  const archives = useMemo(() => focusRecordArchives(catalogue.sources), [catalogue.sources])
  const sources = useMemo(() => focusRecordSources(contexts, archives, currentSessionId), [contexts, archives, currentSessionId])
  const inputKey = readingKey ?? sources.automaticKey
  const inputSource = inputKey ? sources.get(inputKey) : undefined
  const inputContext = inputKey ? sources.current.get(inputKey) : undefined
  const listedSources = useMemo(() => {
    if (!open) return []
    const choices = []
    for (const [key, source] of sources.choices()) {
      choices.push(describeFocusRecordSource(key, source, observations, displayPath))
      if (choices.length === sourceLimit) break
    }
    if (inputKey && inputSource && !choices.some(choice => choice.id === inputKey)) {
      choices.push(describeFocusRecordSource(inputKey, inputSource, observations, displayPath))
    }
    return choices
  }, [open, sources, sourceLimit, inputKey, inputSource, observations, displayPath])
  const presentationReference = useMemo(() => inputSource && ({
    hostId: inputSource.hostId, agentSessionId: 'kind' in inputSource ? inputSource.id : inputSource.agentSessionId
  }), [inputSource])
  const access = inputContext?.access
  const inputReference = useMemo(() => focusReaderReference(inputContext, presentationReference), [inputContext, presentationReference])
  const inputControl = useAppStore(state => {
    const session = access ? access.session : inputContext ? sessionPresentationById(state.sessions).get(inputContext.id) : undefined
    return session?.kind === 'agent' && session.control.hostId === inputReference?.hostId &&
      session.control.agentSessionId === inputReference.agentSessionId ? session.control : undefined
  })
  const inputInProjectScope = useMemo(() => focusReaderInScope(inputContext, lanes, projectScope), [inputContext, lanes, projectScope])
  const readingEnabled = active && !!inputReference && (readingKey !== null || !!preview?.interactive || inputInProjectScope)
  const historical = earlier || (!!inputReference && !inputControl)
  const runtimeId = access?.identity.runtimeId, runId = inputControl?.run.runId
  // Viewport changes only filter already accepted records, never reopen a reader.
  const readingScope = JSON.stringify([inputKey, runtimeId, inputReference?.hostId, inputReference?.agentSessionId, runId])
  const { current, window, readers, observeWork } = useFocusTimelineWindow({
    scope: readingScope, runtimeId, reference: inputReference, presentationReference, active: readingEnabled,
    port: access ? access.conversationPort : api.conversation, historical
  }, archives.deleted, preview?.message, preview?.origin?.scope)
  // A retired source has no mounted track to supply work. Use only the
  // explicitly selected, accepted frame, including its typed process headers.
  // The original reader owns coverage and paging. No detail fetch is needed.
  const archivedFrame = readingEnabled && readingKey !== null && !inputContext ? current.frame : undefined
  useLayoutEffect(() => {
    if (!archivedFrame || !inputReference || archivedFrame.hostId !== inputReference.hostId ||
      archivedFrame.agentSessionId !== inputReference.agentSessionId) return
    const items: AgentTimelineItem[] = []
    for (const unit of archivedFrame.units) for (const { original } of unit.records) {
      const source = original.kind === 'deferred' ? original.item : original
      if (source.kind === 'captured' && source.item.agentSessionId === inputReference.agentSessionId && source.item.activityState) items.push(source.item)
    }
    if (items.length) observeWork(inputReference, items, resolveFocusInputTrack(observations, inputReference).identity)
  }, [archivedFrame, inputReference, observations, observeWork])
  const [projectRecords] = useState(createFocusTimelineRecords)
  const records = useMemo(() => projectRecords(window.partitions, observations), [projectRecords, window.partitions, observations])
  const { readMessagesByReference } = records
  const projected = inputKey && inputReference ? historical
    ? readMessagesByReference.get(inputKey) ?? EMPTY_FOCUS_MESSAGES
    : current.messages : EMPTY_FOCUS_MESSAGES
  const inputMessages = useMemo(() => projected.filter(item => item.agentSessionId === inputReference?.agentSessionId), [projected, inputReference?.agentSessionId])
  const messagesByReference = useMemo(() => {
    const result = new Map(readMessagesByReference)
    // An explicit empty partition also prevents compact fallback for a
    // revoked local source, without affecting other Runtime identities.
    if (archives.deleted.size) for (const context of contexts) {
      const key = focusContextIdentityKey(context.hostId, context.id)
      if (!context.access && !sources.current.has(key)) result.set(key, EMPTY_FOCUS_MESSAGES)
    }
    if (inputKey && inputReference && !historical) result.set(inputKey, inputMessages)
    return result
  }, [readMessagesByReference, inputKey, inputReference, historical, inputMessages, archives.deleted, contexts, sources])

  const inputNativeSource = useMemo(() => inputMessages.find(item => item.source.kind === 'native')?.source, [inputMessages])
  const sourceIdentity = inputNativeSource?.kind === 'native' ? JSON.stringify([inputNativeSource.providerId, inputNativeSource.nativeSessionId]) : undefined
  const outside = current.frame?.window.outside
  const capturedCursor = current.frame?.window.navigation.older ?? (current.frame ? null : undefined)
  const rotated = !!(outside?.older || outside?.newer)
  const latestIncomplete = !historical && !!outside?.older
  const inputName = inputContext?.name ?? listedSources.find(choice => choice.id === inputKey)?.name
  const inputCoverage = !inputReference ? 'Choose a Context to read its conversation records.' : historical ? current.page
    ? `${current.page.items.length} native records retained${rotated ? ' · Some records are outside this bounded reading window' : ''}. ${current.page.nextCursor === null && capturedCursor === null ? 'Beginning of these available sources reached.' : 'Coverage incomplete. Earlier records can still be read.'} ${current.timeline?.items.length ?? 0} captured records retained.`
    : 'Native history has not been read for this window. Coverage unknown.'
    : latestIncomplete ? 'Some latest conversation records are outside this bounded window. Read earlier records to inspect available history; refresh the source to read latest records.'
      : 'Latest conversation view. Earlier coverage is unknown; read earlier records to inspect the native snapshot.'
  const inputObservationNotice = !access && inputKey && archives.deleted.has(inputKey) && !inputSource ? 'This AgentMux record was deleted. Choose another Context.'
    : access && !inputSource ? access.issue ?? 'The original conversation target is unconfirmed. Its task and workface are retained.'
    : readingKey && !inputSource ? 'The selected source is unavailable. Refresh the source or choose another Context.'
    : !readingKey && sources.ambiguous ? 'This Session is present on multiple Hosts. Choose its Context to read records.'
    : historical ? null : current.frozen
    ? 'Automatic updates are paused. The current reading window is kept. Read latest records to open a new window.'
    : current.observationError ? `Automatic updates unavailable: ${current.observationError} Existing records are kept.` : null

  const reader = {
    scope: readingScope, contexts: listedSources, contextId: inputSource && inputKey ? inputKey : null, messages: inputMessages,
    sourceCoverage: catalogue.loading ? 'Discovering retained conversation sources…' : `${listedSources.length} of ${sources.size} discovered sources listed.${catalogue.loadMore ? ' More sources are available.' : ''} ${window.sourceCount} ${window.sourceCount === 1 ? 'source' : 'sources'} read in this window${window.trimmed ? ' · Older read records or sources were released to keep this window bounded' : ''}. Sources not yet read are not evidence of no records.`,
    sourceError: catalogue.error, onRefreshSources: catalogue.refresh,
    onMoreSources: listedSources.length < sources.size || catalogue.loadMore ? () => {
      if (listedSources.length >= sources.size) catalogue.loadMore?.()
      setSourceLimit(value => value + SOURCE_BATCH)
    } : undefined,
    loading: current.loading, coverage: inputCoverage,
    serviceNotice: inputObservationNotice, windowFrozen: !historical && current.frozen,
    error: !inputReference ? null : historical ? [current.error, focusCaptureNotice(current)].filter(Boolean).join(' ') || null : current.error,
    canContinue: !!inputReference && (!historical || current.page?.nextCursor !== null || capturedCursor !== null),
    onContext(id: string) { choose({ key: id, earlier: false }) },
    onContinue() {
      if (!historical) choose({ key: readingKey, earlier: true })
      void current.earlier?.()
    },
    onRefresh() {
      if (!inputSource) {
        if (access) access.refresh()
        else catalogue.refresh()
        return
      }
      if (inputContext && !inputContext.access) {
        const state = useAppStore.getState()
        const timeline = focusTimelineForSession(state.timelines[inputContext.id], inputControl?.agentSessionId ?? inputContext.control?.agentSessionId)
        if (!timeline) void state.resyncTimeline(inputContext.id, { observationOnly: true })
      }
      void current.refresh?.()
    }
  }
  const origin = useMemo(() => presentationReference && { scope: readingScope, runtimeId, presentationReference },
    [readingScope, runtimeId, presentationReference])
  return { reader, window, readers, observeWork, records, messagesByReference,
    deleted: archives.deleted, sourceCount: sources.size, sourceIdentity, latestIncomplete,
    inputContext, inputName, inputReference, runId, origin }
}
