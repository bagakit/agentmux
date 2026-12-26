import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { RuntimeEvent, SessionSnapshot, TerminalSessionSnapshot } from '../../../shared/contracts'
import type { MemberConversationEvent, SpaceMountMemberEvent, SpaceMountMemberSurface, SpaceMountMemberTarget, SpaceMountReadingSurface, SpaceMountReadingTarget, SpaceMountRecord } from '../../../shared/space-mount'
import { spaceMountKey } from '../../../shared/space-mount'
import { api } from '../lib/api'
import { checkpointMountedSpaceInputs, consumeOriginalMemberInputReceipt, handoffOriginalMemberComposerInput, inspectOriginalMemberReceipts, memberQueueNeedsObservation, useAppStore } from '../store'
import { useObservedAppStore } from '../lib/use-observed-app-store'
import { terminalObservationErrorCode } from '../lib/terminal-attach-recovery'
import { recoverableInitialTerminalObservation, TerminalInitialObservationRecovery } from '../lib/terminal-initial-observation-recovery'
import { spaceMemberTerminalSource } from '../lib/space-member-terminal'
import { AgentSessionComposer } from './AgentSessionComposer'
import { TerminalView } from './TerminalView'
import { ActivityView } from './ActivityView'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import type { ConversationRevealIntent, ConversationRevealRequest } from '../lib/mailbox-message-navigation'
import { LoadedConversationProseScope } from '../lib/loaded-conversation-prose'
import { sourceComposerInputReading, sourceConversationPort } from '../lib/focus-source-conversation'
import { sessionStatusLabel, storedSessionViewMode, structuredSessionViewMode } from '../lib/session-presentation'
import { activityCapability } from '../lib/agent-observation'
import { originalSourceInputOwnerKey } from '../lib/original-space-navigation'
import { usePendingDeliveryLayout } from '../lib/pending-delivery-layout'
import { SourceComposerRecovery } from './SourceComposerRecovery'
import { MemberTerminalConnection } from './MemberTerminalConnection'
import { FullPageLoadingSurface } from './FullPageLoadingSurface'
import { ServiceWindowNotice } from './ServiceWindowNotice'
import { ConversationReadingFeedback } from './ConversationReadingFeedback'
import { sourceMemberImageRetention, sourceMemberMail } from '../lib/source-member-tools'
import { memberComposerProject } from '../lib/source-files-discovery'
import { attachTerminalReading, hasTerminalRegionReading, loadTerminalRegionReading, readTerminalRegionPreference, terminalRegionReadPosition, type TerminalReadingPlacement } from '../lib/terminal-region-reading'

function useMemberRecordReveal(intent: ConversationRevealIntent | undefined, ownerKey: string,
  ready: boolean, issue: string | undefined, identity: string) {
  const generation = useRef(0)
  const [request, setRequest] = useState<ConversationRevealRequest | null>(null)
  useEffect(() => {
    if (!intent || !intent.isCurrent()) return
    const record = intent.itemRef
    const sourceKey = conversationMessageSourceKey(record.agentSessionId, record.source)
    if (!sourceKey || !ready && issue) {
      intent.complete({ kind: 'unavailable', message: issue ?? 'The original record reference is unconfirmed.', itemRef: record })
      return
    }
    if (!ready) return
    const controller = new AbortController()
    const isCurrent = () => !controller.signal.aborted && intent.isCurrent()
    setRequest({ generation: ++generation.current, record, signal: controller.signal, sourceKey, isCurrent,
      present: () => {
        if (!isCurrent()) return false
        useAppStore.getState().setViewMode(ownerKey, 'activity', { focus: false })
        return true
      },
      complete: (located, error) => intent.complete(located ? { kind: 'located' } :
        { kind: 'unavailable', message: error ?? 'The original record could not be located. The message is kept.' }) })
    return () => {
      controller.abort()
      intent.complete({ kind: 'cancelled' })
      setRequest(null)
    }
  }, [intent, ready, issue, identity, ownerKey])
  return request
}

/** One exact member reader. Full Session facts stay here, never in the observer's Session map. */
export function SpaceMemberWorkface({
  target, visible, active, interactiveResize = false, privateInput, sourceTabId, onRefreshSource, runtimeRecovery, sessionMetadata, readingPlacement, reveal
}: {
  target: SpaceMountMemberTarget
  visible: boolean
  active: boolean
  interactiveResize?: boolean
  privateInput?: SpaceMountRecord | undefined
  sourceTabId?: string | undefined
  onRefreshSource?: (() => void) | undefined
  runtimeRecovery?: ((layout: 'inline' | 'surface', memberIssue?: string, retry?: () => void) => ReactNode) | undefined
  sessionMetadata?: Pick<import('@agentmux/core/hosted').AgentMuxHostedAgentSessionSummary, 'providerId' | 'workspacePath' | 'run'> | undefined
  readingPlacement?: TerminalReadingPlacement | undefined
  reveal?: ConversationRevealIntent | undefined
}) {
  const key = JSON.stringify(target)
  const ownerKey = originalSourceInputOwnerKey(target.target.runtimeId, target.target.agentSessionId)
  const viewPreference = useAppStore(state => storedSessionViewMode(state.viewModes, ownerKey))
  const readingTarget = useMemo<SpaceMountReadingTarget | undefined>(() => {
    const { expectedRun: _run, expectedAdmission, ...identity } = target.target
    return expectedAdmission ? { hostId: target.hostId, target: { ...identity, kind: 'conversation', expectedAdmission } } : undefined
  }, [target.hostId, target.target.reference.runtimeId, target.target.reference.spaceId, target.target.regionId, target.target.runtimeId, target.target.agentSessionId, target.target.expectedAdmission?.kind, target.target.expectedAdmission?.operationId])
  const readingKey = JSON.stringify(readingTarget ?? null)
  const originalMail = useMemo(() => readingTarget ? sourceMemberMail(api.spaceMounts, readingTarget) : undefined, [readingKey])
  const surfaceRef = useRef<HTMLDivElement>(null)
  const recoveryRef = useRef<HTMLDetailsElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const pendingLayout = usePendingDeliveryLayout({ boundaryRef: surfaceRef, bodyRef, protectedRef: recoveryRef, active: visible })
  const currentKey = useRef(key); currentKey.current = key
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [read, setRead] = useState<{ key: string; session?: SessionSnapshot; terminalIssue?: string | undefined; readIssue?: string | undefined; watchIssue?: string | undefined; receiptIssue?: string | undefined; inputIssue?: string | undefined }>({ key })
  const observed = read.key === key ? read : undefined
  const session = observed?.session
  const mode = viewPreference ?? structuredSessionViewMode(session) ?? 'terminal'
  const terminalOpened = useRef<string | null>(null)
  if (mode === 'terminal') terminalOpened.current = key
  const queueScope = useMemo(() => ({ sessionIds: [ownerKey], navigation: false }), [ownerKey])
  const observeMember = useObservedAppStore('reactions', visible, queueScope,
    state => visible || memberQueueNeedsObservation(state.agentSteerQueues[ownerKey], target))
  const terminalRequested = visible && terminalOpened.current === key
  const activityOpened = useRef(false)
  if (mode === 'activity') activityOpened.current = true
  const [attempt, setAttempt] = useState(0)
  const [reader, setReader] = useState<{ key: string; lifetime: AbortSignal; surface: SpaceMountMemberSurface; source: ReturnType<typeof spaceMemberTerminalSource>; terminal?: TerminalSessionSnapshot; conversation: ReturnType<typeof sourceConversationPort> }>()
  const [conversationReader, setConversationReader] = useState<{ key: string; lifetime: AbortSignal; surface: SpaceMountReadingSurface; conversation: ReturnType<typeof sourceConversationPort> }>()
  const [readingIssue, setReadingIssue] = useState<{ key: string; lifetime: AbortSignal; message: string }>()
  const [readingAttempt, retryReading] = useState(0)
  const listeners = useMemo(() => new Set<(event: RuntimeEvent) => void>(), [key])
  const subscribe = useMemo(() => (listener:(event:RuntimeEvent)=>void) => { listeners.add(listener); return () => { listeners.delete(listener) } },[listeners])
  const appearance = useAppStore(state => state.config?.appearance)
  const savedInput = useAppStore(state => {
    const root = state.mountedSpaceInputs
    return root && typeof root === 'object' && !Array.isArray(root) ? (root as Record<string, unknown>)[spaceMountKey(target.target.reference)] : root
  })
  const projectKey = spaceMountKey(target.target.reference)
  const projectSnapshot = useAppStore(state => privateInput && state.mountedSpaceObservations[projectKey]?.snapshot)
  const project = useMemo(() => memberComposerProject(useAppStore.getState(), target, privateInput),
    [key, privateInput?.hostId, privateInput?.reference.runtimeId, privateInput?.reference.spaceId, privateInput?.zoneId, privateInput?.workspaceId, projectSnapshot, savedInput])
  useEffect(() => {
    if (!visible) return
    // Saving original local intent does not require a successful Native observation.
    void handoffOriginalMemberComposerInput(target, sourceTabId).then(saved => {
      if (saved && mounted.current && currentKey.current === key) setRead(prior => ({ ...(prior.key === key ? prior : {}), key, inputIssue: undefined }))
    }).catch(cause => {
      if (mounted.current && currentKey.current === key) setRead(prior => ({ ...(prior.key === key ? prior : {}), key, inputIssue: cause instanceof Error ? cause.message : String(cause) }))
    })
  }, [key, sourceTabId, visible, savedInput])
  const inspectReceipts = useRef<() => void>(() => {})
  const release = (surface: SpaceMountMemberSurface) => { void Promise.resolve(surface.dispose()).catch(cause => console.warn('[mounted-space] Member reader release unconfirmed', cause)) }
  // A displayed page may need the original Core view even while its observer is stopped.
  // Terminal attachments and Runtime events remain bound to visibility below.
  const readingPosition = useRef<(() => boolean) | null>(null)
  const releaseReading = useRef<(() => void) | null>(null)
  useEffect(() => () => releaseReading.current?.(), [readingKey, readingAttempt])
  useEffect(() => {
    if (!visible) {
      if (!readingPosition.current?.()) releaseReading.current?.()
      return
    }
    if (!readingTarget || releaseReading.current) return
    const controller = new AbortController(), conversations = new Map<string, (event: MemberConversationEvent) => void>()
    let acquired: SpaceMountReadingSurface | undefined
    const issue = (cause: unknown) => { if (!controller.signal.aborted) setReadingIssue({ key: readingKey, lifetime: controller.signal, message: cause instanceof Error ? cause.message : String(cause) }) }
    void api.spaceMounts.reading(readingTarget, event => {
      if (controller.signal.aborted) return
      if (event.type === 'conversation') conversations.get(event.readerId)?.(event.observation)
      else if (event.type === 'error' && event.error.code === 'RUNTIME_OWNER_MISMATCH') {
        // Main retired this exact carrier. Keep the frame and reacquire the same admission when visible.
        releaseReading.current?.()
        retryReading(value => value + 1)
      } else if (event.type === 'error' || event.type === 'observation-error') issue(event.error.message)
    }, controller.signal).then(surface => {
      if (controller.signal.aborted) { void surface.dispose(); return }
      acquired = surface
      setConversationReader({ key: readingKey, lifetime: controller.signal, surface, conversation: sourceConversationPort(surface, readingTarget.target.agentSessionId, conversations, controller.signal) })
      setReadingIssue(previous => previous?.key === readingKey ? undefined : previous)
    }).catch(issue)
    releaseReading.current = () => {
      releaseReading.current = null
      controller.abort()
      void Promise.resolve(acquired?.dispose()).catch(cause => console.warn('[mounted-space] Conversation reader release unconfirmed', cause))
    }
  }, [readingKey, visible, readingAttempt])
  useEffect(() => {
    if (!observeMember || !target.target.expectedRun.runId) return
    const controller = new AbortController()
    const conversations = new Map<string, (event: MemberConversationEvent) => void>()
    let acquired: SpaceMountMemberSurface | undefined
    setReader(undefined)
    const issue = (cause: unknown, source: 'readIssue' | 'watchIssue' | 'terminalIssue' = 'readIssue') => { if (!controller.signal.aborted && currentKey.current === key)
      setRead(prior => ({ ...(prior.key === key ? prior : {}), key, [source]: cause instanceof Error ? cause.message : String(cause) })) }
    let opening = false, generation = 0
    let inspecting = false, inspectAgain = false
    const inspect = async () => {
      if (inspecting) { inspectAgain = true; return }
      inspecting = true
      do {
        inspectAgain = false
        let receiptIssue: string | undefined
        try { await inspectOriginalMemberReceipts(target, controller.signal) }
        catch (cause) { receiptIssue = cause instanceof Error ? cause.message : String(cause) }
        if (!current()) return
        setRead(prior => prior.key === key && prior.receiptIssue !== receiptIssue ? { ...prior, receiptIssue } : prior)
      } while (inspectAgain)
      inspecting = false
    }
    inspectReceipts.current = inspect
    const current = () => !controller.signal.aborted && currentKey.current === key
    const recovery = new TerminalInitialObservationRecovery(true, () => !opening, open)
    const failed = (cause: unknown) => {
      if (!current()) return
      const code = terminalObservationErrorCode(cause)
      issue(cause, 'terminalIssue')
      // The original target stays frozen. A rejected instance or timeout grants
      // one independent read. Only known disconnects spend the full retry window.
      if (code === 'RUNTIME_OWNER_CHANGED' || code === 'CONTROL_TIMEOUT' || recoverableInitialTerminalObservation(cause)) {
        recovery.failure(cause)
        recovery.settled()
      } else recovery.acquired()
    }
    const receive = (event: SpaceMountMemberEvent) => {
      if (!current()) return
      if (event.type === 'runtime') {
        if (event.event.type === 'core') {
          const fact = event.event.event
          if (fact.type === 'agent-input') consumeOriginalMemberInputReceipt(target, fact.receipt)
          if (fact.type === 'agent-session') {
            const claim = fact.session.promptCompletionAdmission
            if (claim?.acknowledged && claim.inputKey) void inspectOriginalMemberReceipts(target, controller.signal, claim.inputKey)
              .catch(cause => { if (current()) setRead(prior => ({ ...prior, key, receiptIssue: cause instanceof Error ? cause.message : String(cause) })) })
          }
          if (fact.type === 'connection-state' && fact.state === 'restored') {
            recovery.ownerRestored()
            void inspect()
          }
          if (fact.type === 'session-observation-state' && fact.observation.state === 'ready') {
            void inspect()
            setRead(prior => prior.key === key && prior.watchIssue ? { ...prior, watchIssue: undefined } : prior)
          }
        }
        for (const listener of [...listeners]) listener(event.event)
      }
      else if (event.type === 'conversation') conversations.get(event.readerId)?.(event.observation)
      else if (event.type === 'observation-error') issue(event.error.message, 'watchIssue')
      else if (event.type === 'error') {
        generation++
        if (acquired) release(acquired)
        acquired = undefined
        setReader(undefined)
        failed(Object.assign(new Error(event.error.message), { code: event.error.code }))
      }
      else if (event.session.kind === 'agent' && event.session.control.agentSessionId === target.target.agentSessionId && event.session.control.run.runId === target.target.expectedRun.runId)
        setRead(prior => ({ ...(prior.key === key ? prior : {}), key, session: event.session, readIssue: undefined }))
      else issue(new Error('The member observation belongs to another original Session or Run. Its reference is kept.'), 'watchIssue')
    }
    const observe = (surface: SpaceMountMemberSurface) => {
      // The original fixed read is independent of the optional general-event opening.
      return surface.call('read', {}).then(session => {
        if (!current() || surface !== acquired) return
        if (session.kind === 'agent' && session.id === surface.initial.id && session.hostId === surface.initial.hostId &&
            session.control.kind === 'agent' && session.control.hostId === surface.initial.hostId && session.control.agentSessionId === target.target.agentSessionId && session.control.run.runId === target.target.expectedRun.runId) {
          // A fixed snapshot confirms this read, not the independent event stream.
          setRead(prior => ({ ...(prior.key === key ? prior : {}), key, session, readIssue: undefined }))
          return session
        }
        issue(new Error('The member observation belongs to another original Session or Run. Its reference is kept.'))
      }).catch(cause => { if (surface === acquired) issue(cause); return undefined })
    }
    // Retry the member handle without multiplying pending reads of this Region.
    const regionId = terminalRequested ? readingPlacement?.regionId : undefined
    let preference: ReturnType<typeof readTerminalRegionPreference> | undefined
    async function open() {
      if (!current() || opening) return
      opening = true
      const own = generation
      setRead(prior => prior.key === key && prior.terminalIssue ? { ...prior, terminalIssue: undefined } : prior)
      try {
        if (regionId && !hasTerminalRegionReading(regionId)) preference ??= readTerminalRegionPreference(regionId, controller.signal)
        let observation: ReturnType<typeof observe> | undefined
        if (!acquired) {
          const surface = await api.spaceMounts.member(target, event => { if (generation === own) receive(event) }, controller.signal)
          if (!current() || generation !== own) { release(surface); return }
          acquired = surface
          observation = observe(surface)
        }
        const surface = acquired
        const identity = { hostId: surface.initial.hostId, sessionId: surface.initial.id,
          runtimeId: readingPlacement?.runtimeId, runId: target.target.expectedRun.runId }
        const active = () => current() && surface === acquired
        const initialReading = regionId && preference
          ? { regionId, signal: controller.signal, saved: loadTerminalRegionReading(regionId, identity, active, preference) } : undefined
        // A verified fixed read can mount the input surface while the preference
        // is pending. Otherwise the original attachment never waits for that read.
        const confirmed = initialReading && observation && await Promise.race([observation, initialReading.saved.then(() => undefined)])
        if (initialReading && !confirmed) await initialReading.saved
        if (!active()) return
        const position = regionId ? terminalRegionReadPosition(regionId, identity) : undefined
        const reading = regionId ? { kind: 'terminal-read' as const, ...(position ? { position } : {}) } : undefined
        const attached = terminalRequested && !confirmed ? await attachTerminalReading(reading, request =>
          surface.call('attach', { afterByte: 0, ...(request ? { reading: request } : {}) }), () => controller.signal.aborted) : undefined
        if (!active()) return
        recovery.acquired()
        const conversation = sourceConversationPort(surface, target.target.agentSessionId, conversations, controller.signal)
        const source = spaceMemberTerminalSource(surface, target.target, subscribe, { attachment: attached, reading: initialReading })
        preference = undefined
        const terminal = confirmed ?? attached?.session
        setReader({ key, lifetime: controller.signal, surface, source, conversation, ...(terminal ? { terminal } : {}) })
      } catch (cause) { if (generation === own) failed(cause) }
      finally { opening = false; recovery.settled() }
    }
    void open()
    return () => { inspectReceipts.current = () => {}; controller.abort(); recovery.dispose(); if (acquired) release(acquired) }
  }, [key, observeMember, listeners, attempt, subscribe, terminalRequested, readingPlacement?.regionId, readingPlacement?.runtimeId])
  const original = reader?.key === key ? reader : undefined
  async function refresh() {
    onRefreshSource?.()
    if (!original) { setAttempt(value => value + 1); return }
    inspectReceipts.current()
    try {
      const session = await original.surface.call('read', {})
      if (!original.lifetime.aborted && currentKey.current === key && session.kind === 'agent' && session.control.agentSessionId === target.target.agentSessionId && session.control.run.runId === target.target.expectedRun.runId)
          // An explicit refresh leaves a separate watch failure intact.
          setRead(prior => ({ ...(prior.key === key ? prior : {}), key, session, readIssue: undefined }))
    } catch (cause) { if (!original.lifetime.aborted && currentKey.current === key) setRead(prior => ({ ...(prior.key === key ? prior : {}), key, readIssue: cause instanceof Error ? cause.message : String(cause) })) }
  }
  async function retryInputRecovery() {
    try {
      if (!await handoffOriginalMemberComposerInput(target, sourceTabId)) await checkpointMountedSpaceInputs()
      if (currentKey.current === key) setRead(prior => ({ ...prior, inputIssue: undefined }))
    } catch (cause) { if (currentKey.current === key) setRead(prior => ({ ...prior, inputIssue: cause instanceof Error ? cause.message : String(cause) })) }
  }
  const hasIssue = observed?.terminalIssue || observed?.watchIssue || observed?.readIssue
  const terminalSession = original?.terminal ? session ?? original.terminal : undefined
  const originalReading = conversationReader?.key === readingKey ? conversationReader : undefined
  // Keep the accepted frame mounted across a presentation change. Only the
  // current acquisition can start a watch, an input read or a new reveal.
  const source = readingTarget ? originalReading : original
  const conversation = source?.conversation
  const readingReady = visible && !!source && !source.lifetime.aborted
  const conversationIdentity = readingTarget ? readingKey : key
  const inputSource = originalReading && !originalReading.lifetime.aborted ? originalReading
    : original && !original.lifetime.aborted ? original : undefined
  const inputReading = useMemo(() => inputSource
    ? sourceComposerInputReading(inputSource.surface, inputSource.conversation, target.target.agentSessionId, inputSource.key)
    : undefined, [inputSource, target.target.agentSessionId])
  const retainImage = useMemo(() => readingTarget && sessionMetadata?.run.runId && sessionMetadata.run.runId === target.target.expectedRun.runId
    ? sourceMemberImageRetention(api.spaceMounts, target, original?.surface) : undefined,
    [readingKey, sessionMetadata?.run.runId, target.target.expectedRun.runId, original?.surface])
  const conversationIssue = readingIssue?.key === readingKey ? readingIssue.message : undefined
  const revealIssue = readingTarget ? (readingIssue?.lifetime.aborted ? undefined : conversationIssue) : target.target.expectedRun.runId
    ? observed?.terminalIssue ?? observed?.readIssue ?? observed?.watchIssue : 'The original reading connection is unconfirmed. The message is kept.'
  // When the parked page owns the same failure, keep the exact member error
  // and retry there. A usable terminal still has its own inline service notice.
  const recovery = mode === 'terminal' && !terminalSession && !session && runtimeRecovery && hasIssue
    ? runtimeRecovery('surface', [...new Set([observed?.terminalIssue, observed?.watchIssue, observed?.readIssue].filter(Boolean))].join(' · '), refresh) : null
  const revealRequest = useMemberRecordReveal(reveal, ownerKey, readingReady, readingReady ? undefined : revealIssue, conversationIdentity)
  return <LoadedConversationProseScope terminal={mode === 'terminal'}><div ref={surfaceRef} className="agent-surface mounted-space-agent" aria-label="Original member workface" data-agent-surface-mode={mode}>
    {!(mode === 'terminal' && !terminalSession) && (hasIssue || session?.kind === 'agent' && !session.semanticStatus) ? <ServiceWindowNotice
      disclosure={{ scope: key, id: 'member-observation', cause: JSON.stringify([observed?.terminalIssue, observed?.watchIssue, observed?.readIssue, session?.kind === 'agent' ? session.semanticStatus?.state ?? null : null]), visible }}
      title="Agent observation unconfirmed"
      notice={{ kind: 'indeterminate', notice: {
        step: 'Agent observation unconfirmed',
        mode: [observed?.terminalIssue ? `Member connection: ${observed.terminalIssue}` : undefined, observed?.watchIssue ? `Updates: ${observed.watchIssue}` : undefined,
          observed?.readIssue && observed.readIssue !== observed.watchIssue ? `Session read: ${observed.readIssue}` : undefined,
          session ? `Last confirmed: ${sessionStatusLabel(session)}.` : terminalSession ? `Last confirmed terminal: ${terminalSession.processState}. Session details are unconfirmed.` : 'The current Session and Run state are unknown.',
          'Original conversation reading is separate. Your draft is kept.'].filter(Boolean).join(' '),
        restore: 'Refresh this observation, or check the original terminal for startup and permission questions.'
      } }} actions={<Button type="button" onClick={() => void refresh()}>Refresh member observation</Button>} /> : null}
    {observed?.receiptIssue ? <ServiceWindowNotice
      disclosure={{ scope: key, id: 'member-receipts', cause: observed.receiptIssue, visible }}
      notice={{ kind: 'indeterminate', notice: { step: 'Couldn’t check message delivery', mode: observed.receiptIssue,
        restore: 'Check the original messages again without resending them.' } }}
      actions={<Button type="button" onClick={() => inspectReceipts.current()}>Check delivery</Button>} /> : null}
    {observed?.inputIssue ? <ServiceWindowNotice
      disclosure={{ scope: key + ':saved-input', id: 'saved-input', cause: observed.inputIssue, visible }}
      notice={{ kind: 'indeterminate', notice: { step: 'Saved input recovery unconfirmed', mode: observed.inputIssue,
        restore: 'Your original saved inputs remain. Retry their recovery without resending them.' } }}
      actions={<Button type="button" onClick={() => void retryInputRecovery()}>Retry saved input recovery</Button>} /> : null}
    {!session && mode === 'activity' ? runtimeRecovery?.('inline') : null}
    {mode === 'activity' && conversation && conversationIssue ? <ServiceWindowNotice
      disclosure={{ scope: readingKey, id: 'conversation-updates', cause: conversationIssue, visible }}
      notice={{ kind: 'indeterminate', notice: { step: 'Conversation updates unconfirmed', mode: conversationIssue,
        restore: 'The last readable original records are kept. Retry reading from the same original source.' } }}
      actions={<Button type="button" onClick={() => retryReading(value => value + 1)}>Retry original reading</Button>} /> : null}
    <div ref={bodyRef} className="agent-body" data-observation-surface={mode === 'activity' ? 'workflow' : undefined}><div className="agent-terminal-stage">
      {terminalSession && original ?
        <div className="mounted-space-agent__terminal" hidden={mode !== 'terminal'}><TerminalView session={terminalSession} sessionSource={original.source} readingPlacement={readingPlacement}
          themeId={appearance?.terminalTheme ?? 'graphite'} {...(appearance?.terminalFontSize === undefined ? {} : { fontSize: appearance.terminalFontSize })}
          interactiveResize={interactiveResize} visible={visible && mode === 'terminal'} autoFocus={active && mode === 'terminal'} /></div>
        : mode === 'terminal' ? recovery ?? runtimeRecovery?.('surface') ?? <MemberTerminalConnection
          visible={visible} session={session} error={observed?.terminalIssue} updates={observed?.watchIssue}
          snapshot={observed?.readIssue} reconnect={refresh} /> : null}
      {activityOpened.current || revealRequest ? <div className="mounted-space-agent__terminal" hidden={mode !== 'activity'} inert={mode !== 'activity'}>
        {conversation ? <ActivityView readingPositionRef={readingPosition} revealRequest={revealRequest} readHistoryResource={conversation.resource} sessionId={target.target.agentSessionId} executionHostId={originalReading?.surface.initial.hostId ?? original?.surface.initial.hostId ?? ownerKey} inspectLoadedProse
          capability={session?.kind === 'agent' ? activityCapability(session) : undefined}
          conversationReading={{ reference: { hostId: 'local', agentSessionId: target.target.agentSessionId }, identity: conversationIdentity, port: conversation,
            enabled: readingReady && (mode === 'activity' || !!revealRequest), readCaptured: true,
            consumer: { regionId: target.target.regionId, visible, activityShown: mode === 'activity', viewMode: mode } }} />
          : conversationIssue ? <div className="activity-feed__overlay"><ConversationReadingFeedback phase="interrupted" scope={readingKey} hasContent={false} visible={visible && mode === 'activity'}
            issues={[{ id: 'original-conversation', kind: 'read', label: 'Original conversation source', reasons: [conversationIssue], loading: false,
              actionLabel: 'Retry original reading', onAction: () => retryReading(value => value + 1) }]} /></div>
            : <FullPageLoadingSurface scope="region" visible={visible && mode === 'activity'} phase="loading"
              title="Reading the original conversation" detail="Reading this Agent’s original records independently of terminal observation." />}

      </div> : null}
    </div></div>
    <SourceComposerRecovery target={target} tabId={sourceTabId} surfaceRef={recoveryRef} />
    {/* The queue owns its fixed condition read. This view releases its member handle when the terminal hides. */}
    <div className="agent-input-stack" data-input-surface={mode}><AgentSessionComposer sessionId={ownerKey}
      {...(original && session?.kind === 'agent' && session.processState === 'running' ? {
        onOpenTerminal: () => useAppStore.getState().setViewMode(ownerKey, 'terminal', { focus: false })
      } : {})}
      source={{ target, project, viewMode: mode, ...(session ? { session } : {}),
        ...(inputReading ? { inputReading } : {}), ...(originalMail ? { originalMail } : {}), ...(retainImage ? { retainImage } : {}), onRefreshTools: onRefreshSource }} {...(session?.label === undefined ? {} : { tabName: session.label })} pendingLayout={pendingLayout} visible={visible} /></div>
  </div></LoadedConversationProseScope>
}
export { SpaceMemberWorkface as MountedSpaceAgent }
