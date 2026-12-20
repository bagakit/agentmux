import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useConversationView, type ConversationViewOperation } from '@agentmux/client-ui/use-conversation-view'
import { projectConversationWindow } from '@agentmux/client-ui/conversation-records'
import { mobileCapability, type MobileConversationClient } from './mobile-conversation-client'
import type { AgentMuxAgentSession, AgentSessionHistoryPage } from '@agentmux/core'
import { agentEvidenceStale, msUntilSemanticStatusStale, type AgentObservation } from '@agentmux/core/agent-status'
import { readMobileConversationSession, type MobileConversationMetadata } from './mobile-conversation-session'

/** `paired` says whether this device holds a Mac connection link; absent when the owner has not established it. */
export type MobileConnection = { state: 'unavailable' | 'connecting' | 'connected' | 'disconnected'; message: string; issue?: string; diagnostic?: string; paired?: boolean; updatesUnconfirmed?: boolean }
type PageOwner = { client: MobileConversationClient; agentSessionId: string; hostId?: string; workspacePath?: string }
type Metadata = { owner: MobileConversationClient | null; id: string | null; session: AgentMuxAgentSession | null; metadata: MobileConversationMetadata; agentIssue: string | null; disconnected: boolean;
  activity: { owner: object; hostId: string; runId: string; observation: AgentObservation } | null }
const empty = (id: string | null, owner: MobileConversationClient | null): Metadata => {
  // Keep an already accepted bootstrap binding usable while the exact read is
  // pending. Cached data neither confirms metadata nor clears an earlier issue.
  let session: AgentMuxAgentSession | null = null
  try { const cached = id && owner ? mobileCapability(owner, 'agentSession')(id) : null; if (cached?.agentSessionId === id) session = cached } catch { /* Point reading owns the result. */ }
  return { owner, id, session, metadata: { state: 'loading', issue: null }, agentIssue: null, disconnected: false, activity: null }
}
const sameSource = (a: AgentSessionHistoryPage, b: AgentSessionHistoryPage) => a.agentSessionId === b.agentSessionId && a.sourceHostId === b.sourceHostId && a.source.providerId === b.source.providerId && a.source.nativeSessionId === b.source.nativeSessionId

const METADATA_GRACE_MS = 350
const ACTIVITY_GRACE_MS = 1_200

/** Complete accepted public Reader frames; transport loss retains the original view and resource owner. */
export function useHostedConversation(client: MobileConversationClient | null, id: string | null, active: boolean,
  beforeCommit?: (frame: ReturnType<typeof projectConversationWindow>, operation: ConversationViewOperation) => boolean, preferFirstPage = false) {
  const [metadata, setMetadata] = useState<Metadata>(() => empty(id, client))
  const selected = metadata.id === id && metadata.owner === client ? metadata : empty(id, client)
  const activityOwner = useMemo(() => ({}), [client, id, active])
  const view = useConversationView(client, id ? { hostId: 'local', agentSessionId: id } : undefined, active, {
    processDetails: 'outline', retainLatest: true,
    beforeCommit: (snapshot, operation) => beforeCommit?.(projectConversationWindow(snapshot), operation) !== false
  })
  const reading = view.snapshot ? projectConversationWindow(view.snapshot) : null
  const pageOwner = useRef<{ snapshot: typeof view.snapshot; owner: PageOwner } | null>(null)
  // A retained frame keeps its original client until that client supplies a newly accepted frame.
  if (view.snapshot && view.snapshot !== pageOwner.current?.snapshot && client && id) {
    pageOwner.current = { snapshot: view.snapshot, owner: { client, agentSessionId: id,
      ...(selected.session ? { hostId: selected.session.hostId, workspacePath: selected.session.workspacePath } : {}) } }
  }
  // An exact Session read can arrive after its frame. Only the original
  // client's matching execution host can supply that frame's missing context.
  const retained = pageOwner.current
  if (retained && retained.snapshot === view.snapshot && retained.owner.client === client &&
      retained.owner.agentSessionId === id && !retained.owner.hostId && selected.session &&
      selected.metadata.state === 'active' && view.snapshot?.sourceHostId === selected.session.hostId) {
    retained.owner = { ...retained.owner, hostId: selected.session.hostId, workspacePath: selected.session.workspacePath }
  }
  const hasQuestion = reading?.historyPage?.items.some(item => item.questionRequest !== undefined) === true
  const answers = useConversationView(client, id ? { hostId: 'local', agentSessionId: id } : undefined,
    active && view.historical && hasQuestion, { identity: 'question-answer-context' })
  const answerPage = answers.reading?.historyPage ?? null
  const answerContext = answerPage && reading?.historyPage && sameSource(answerPage, reading.historyPage) ? answerPage : reading?.historyPage ?? null

  const metadataScope = useRef({ client, id, mounted: true })
  metadataScope.current.client = client; metadataScope.current.id = id
  const metadataEpoch = useRef(0)
  const pendingMetadata = useRef<(() => Promise<void>) | null>(null)
  useEffect(() => { metadataScope.current.mounted = true; return () => { metadataScope.current.mounted = false } }, [])
  const readMetadata = useCallback(async () => {
    if (!client || !id) return null
    const generation = ++metadataEpoch.current
    const expectedOwner = client.runtimeOwnerIdentity?.()
    const result = await readMobileConversationSession(client, id)
    const currentOwner = client.runtimeOwnerIdentity?.()
    if (!metadataScope.current.mounted || metadataScope.current.client !== client || metadataScope.current.id !== id || generation !== metadataEpoch.current ||
        (['runtimeId', 'ownerInstanceId'] as const).some(key => expectedOwner?.[key] && expectedOwner[key] !== currentOwner?.[key])) return null
    setMetadata(previous => {
      const original = previous.id === id && previous.owner === client ? previous : empty(id, client)
      // A parked reader can miss a restore. An exact Session read and both
      // SDK connections can confirm recovery even when statusAgent is down.
      const restored = currentOwner?.availability === 'connected' && currentOwner.ctxmux &&
        result.metadata.state === 'active' && result.session && original.session?.hostId === result.session.hostId &&
        original.session.run.runId === result.session.run.runId
      return { ...original, disconnected: original.disconnected && !restored,
        session: result.metadata.state === 'unconfirmed' ? original.session : result.session, metadata: result.metadata }
    })
    return result
  }, [client, id])
  useEffect(() => {
    let live = true, epoch = 0, readingActivity = false, dirty = false, readingMetadata = false, metadataDirty = false
    let initialTimer: ReturnType<typeof setTimeout> | undefined
    let activityTimer: ReturnType<typeof setTimeout> | undefined
    let expiry: ReturnType<typeof setTimeout> | undefined
    let latestSession = selected.session
    setMetadata(value => value.id === id && value.owner === client ? value : empty(id, client))
    if (!client || !id || !active) return
    const patch = (next: Partial<Metadata>) => { if (live) setMetadata(value => ({ ...(value.id === id && value.owner === client ? value : empty(id, client)), ...next })) }
    function invalidateActivity(keepFirstCheck = false) {
      epoch++
      if (!keepFirstCheck) clearTimeout(activityTimer)
      clearTimeout(expiry); expiry = undefined
    }
    function clearActivity(keepFirstCheck = false) {
      invalidateActivity(keepFirstCheck)
      patch({ activity: null })
    }
    async function sessionMetadata(opening = false): Promise<void> {
      if (!live) return
      clearTimeout(initialTimer)
      pendingMetadata.current = null
      // A newer event still invalidates an old reply, while its next read shares this owner.
      if (readingMetadata) { metadataDirty = true; metadataEpoch.current++; return }
      readingMetadata = true
      try {
        const result = await readMetadata()
        if (!live || !result) return
        // A failed read is not a Run change. A status reply in flight still
        // has to verify its original Run before it can publish anything.
        if (result.metadata.state === 'unconfirmed') { patch({ activity: null }); return }
        latestSession = result.session
        if (!latestSession || result.metadata.state !== 'active') clearActivity()
        // The initial directory publishes this Session and starts its own Run
        // check. Share that wakeup if it arrives soon, never wait on the directory.
        else if (opening && client!.sessionObservation?.().state === 'unconfirmed') {
          activityTimer = setTimeout(readActivity, ACTIVITY_GRACE_MS)
        } else void readActivity()
      } finally {
        readingMetadata = false
        if (live && metadataDirty) { metadataDirty = false; void sessionMetadata() }
      }
    }
    async function readActivity(): Promise<void> {
      clearTimeout(activityTimer)
      if (!live || document.hidden || !latestSession) return
      const generation = ++epoch
      if (readingActivity) { dirty = true; return }
      readingActivity = true
      try {
        const original = latestSession!, expectedOwner = client!.runtimeOwnerIdentity?.()
        const value = await mobileCapability(client!, 'statusAgent')(id!)
        if (!live || generation !== epoch) return
        // A status reply describes its original Run. Verify that the selected
        // Session still owns that Run before presenting the reply as current.
        const current = await readMetadata(), currentOwner = client!.runtimeOwnerIdentity?.()
        if (!live || generation !== epoch) return
        if (current && current.metadata.state !== 'unconfirmed') latestSession = current.session
        if (!current || current.metadata.state !== 'active' || !current.session ||
          (['runtimeId', 'ownerInstanceId'] as const).some(key => expectedOwner?.[key] && expectedOwner[key] !== currentOwner?.[key]) ||
          current.session.hostId !== original.hostId || current.session.run.runId !== original.run.runId ||
          value.session.agentSessionId !== id || original.agentSessionId !== id || value.session.hostId !== original.hostId ||
          value.session.run.runId !== original.run.runId || value.run.runId !== original.run.runId) { clearActivity(); return }
        if (expiry) clearTimeout(expiry); expiry = undefined
        const { observation } = value
        if (observation.semantic === 'active' && agentEvidenceStale(observation, Date.now())) { clearActivity(); return }
        patch({ activity: { owner: activityOwner, hostId: original.hostId, runId: original.run.runId, observation } })
        if (observation.semantic === 'active') expiry = setTimeout(() => { if (live && generation === epoch) clearActivity() },
          msUntilSemanticStatusStale({ state: 'working', observedAt: observation.observedAt }, Date.now()))
      } catch { if (live && generation === epoch) clearActivity() }
      finally { readingActivity = false; if (live && dirty) { dirty = false; void readActivity() } }
    }
    const unlisten = client.onEvent?.(event => {
      if (!live) return
      if (event.type === 'connection-state') {
        invalidateActivity()
        if (event.state === 'restored') {
          patch({ disconnected: false, activity: null })
          void sessionMetadata(); void view.resume(); if (hasQuestion) void answers.resume()
        } else patch({ disconnected: true })
      } else if (event.type === 'agent-session' && event.session.agentSessionId === id) {
        // A same-Run bootstrap may start a second metadata read that never
        // replies. Keep the original activity deadline until a check starts.
        const sameRun = event.session.hostId === latestSession?.hostId && event.session.run.runId === latestSession?.run.runId
        // If the event invalidates an in-flight status, coalesce its successor
        // even when the new metadata reply itself is unavailable.
        if (sameRun && readingActivity) dirty = true
        clearActivity(sameRun); void sessionMetadata()
      } else if ((event.type === 'agent-status' || event.type === 'process-state') && event.agentSessionId === id) {
        clearActivity(); void readActivity()
      } else if (event.type === 'agent-error' && (!event.agentSessionId || event.agentSessionId === id)) {
        patch({ agentIssue: event.message })
      } else if (event.type === 'run-removed' && (event.agentSessionId === id || event.run.runId === latestSession?.run.runId) || event.type === 'agent-session-record-deleted' && event.agentSessionId === id) {
        clearActivity(); void sessionMetadata()
      }
    })
    const foreground = () => { if (document.hidden) clearActivity(); else void readActivity() }
    document.addEventListener('visibilitychange', foreground)
    // Start the exact page on the already authenticated connection. Events and
    // explicit reads stay live, and a slow or missing page never gates metadata.
    if (!preferFirstPage || view.snapshot || view.error) void sessionMetadata()
    else {
      pendingMetadata.current = () => sessionMetadata(true)
      initialTimer = setTimeout(pendingMetadata.current, METADATA_GRACE_MS)
    }
    return () => {
      live = false; pendingMetadata.current = null; clearTimeout(initialTimer); clearTimeout(activityTimer); clearTimeout(expiry)
      document.removeEventListener('visibilitychange', foreground); unlisten?.()
    }
  }, [client, id, active, activityOwner, view.resume, answers.resume, hasQuestion, readMetadata])
  useEffect(() => {
    if (view.snapshot || view.error) pendingMetadata.current?.()
  }, [view.snapshot, view.error])
  const readError = view.windowFullDirection ? view.sourceError : view.error
  // An expired history operation can only return within its accepted source.
  // Ordinary explicit refresh must still discover a newly confirmed source.
  const readCurrent = view.retry === null ? view.returnToLatest : view.refresh
  const refresh = useCallback(async (includeMetadata = true, afterActivation = false) => {
    await Promise.all([readCurrent({ afterActivation }), ...(includeMetadata ? [pendingMetadata.current?.() ?? readMetadata()] : [])])
  }, [readCurrent, readMetadata])
  const retryView = readError || view.observationError ? view.retry : null
  const retryAnswers = answers.error || answers.observationError ? answers.retry : null
  const retryReading = useCallback(async (afterActivation = false) => {
    await Promise.all([retryView?.({ afterActivation }), retryAnswers?.({ afterActivation })])
  }, [retryView, retryAnswers])
  // A disconnected screen can show the last verified time for the same Run.
  // Current activity and its actions always require the live observation owner.
  const verified = selected.activity && selected.activity.hostId === selected.session?.hostId &&
    selected.activity.runId === selected.session?.run.runId ? selected.activity : null
  const activity = active && !selected.disconnected && verified?.owner === activityOwner ? verified.observation : null
  const lastWorkingAt = verified?.observation.semantic === 'active' ? verified.observation.observedAt : undefined
  return { id: selected.id, metadataClient: selected.owner, agentIssue: selected.agentIssue, session: selected.session, metadata: selected.metadata, disconnected: selected.disconnected, activity, lastWorkingAt, openProcessGroup: view.openProcessGroup, readProcessDetail: view.readProcessDetail, held: view.held, acceptHeld: view.acceptHeld, page: reading?.historyPage ?? null, timeline: reading?.captured ?? null, projection: reading,
    frame: view.snapshot, readDirection: view.readDirection, failedOperation: view.windowFullDirection ? null : view.errorOperation,
    windowFullDirection: view.windowFullDirection, readError, readActivity: { sourceRead: view.sourceRead, loading: view.loading },
    pageOwner: view.snapshot ? pageOwner.current?.owner ?? null : null, answerContext, reading: view.loading, explicitReading: view.explicitReading || answers.explicitReading,
    olderWindow: view.historical, capturedHasMore: view.hasMore, newerAvailable: view.newerAvailable || view.held,
    notice: [readError, view.observationError, answers.error, answers.observationError].flatMap(error => error ? [error.message] : []).join('\n') || null,
    refresh, retryReading: retryView || retryAnswers ? retryReading : null, returnToLatest: view.returnToLatest, older: view.earlier, newer: view.newer, hasNewer: view.hasNewer }
}
