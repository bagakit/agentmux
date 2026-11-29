import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { Button } from '@agentmux/client-ui/components/Button'
import { usePathDisplay } from '../hooks/usePathDisplay'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { AgentMuxInteractionRequest, AgentMuxInteractionResponse } from '@agentmux/core'
import { agentInteractionRequestsMatch } from '@agentmux/core/agent-interaction-state'
import { useAppStore } from '../store'
import { hasAttentionItem, nextAttentionSessionId } from '../lib/agent-attention'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { AgentInteractionCard } from '@agentmux/client-ui/components/AgentInteractionCard'
import { needsYou } from '@agentmux/client-ui/agent-presentation'
import { api } from '../lib/api'
import { useAttentionQuestionDraft } from '../lib/attention-question-draft'
import type { SessionSnapshot } from '../../../shared/contracts'

const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeStatusCompletedIcon = semanticIconComponent('status.completed')
const ThemeNavigationForwardIcon = semanticIconComponent('navigation.forward')


type SubmittedInteraction = {
  hostId: string
  request: AgentMuxInteractionRequest
  runId: string | undefined
}

type FailedClose = {
  sessionId: string
  hostId: string
  runId: string
  label: string
  phase: 'requesting' | 'unconfirmed' | 'confirmed'
}

function canCloseFailure(session: SessionSnapshot | undefined): boolean {
  return session?.kind === 'agent' && session.status.state === 'error' && session.processState === 'exited'
}

function runIdFor(session: { control: { kind: string; run?: { runId?: string } } }): string | undefined {
  return session.control.kind === 'agent' ? session.control.run?.runId : undefined
}

function interactionRunId(
  session: { control: { kind: string; run?: { runId?: string } } },
  request: { evidence?: { run?: { runId?: string } } }
): string | undefined {
  return request.evidence?.run?.runId ?? runIdFor(session)
}

/** Context is read-only. A local draft is never an operation receipt. */
function RequestContext({ session, request, restored, changedVersion }: {
  session: Extract<SessionSnapshot, { kind: 'agent' }>
  request: AgentMuxInteractionRequest
  restored: boolean
  changedVersion: boolean
}) {
  const { control } = session
  if (control.hostId !== session.hostId || request.agentSessionId !== control.agentSessionId ||
      request.evidence.run?.runId !== control.run.runId) return null

  let summary: string
  let source: string
  let operation: string | undefined
  if (request.kind === 'question') {
    if (!restored && !changedVersion) return null
    summary = changedVersion ? 'This question changed. Earlier answers are kept.' : 'Draft restored from this device'
    source = changedVersion ? 'Local draft for another version' : 'Local draft for these questions'
  } else {
    const hook = request.permissionHook
    const response = hook?.response
    if (request.evidence.source !== 'native-hook' || !hook || hook.receiptId !== request.evidence.hookReceiptId ||
        !response || response.value.requestId !== request.id) return null
    const decision = response.value.decision
    const choice = decision.outcome === 'selected'
      ? request.options.find(option => option.id === decision.optionId)?.label : 'No decision'
    if (!choice) return null
    const status = response.delivery === 'connection-written' ? 'Returned to hook · adoption unknown'
      : response.delivery === 'saved' ? 'Saved · delivery unconfirmed' : 'Delivery unknown'
    summary = 'Hook response · ' + choice + ' · ' + status
    source = 'Native hook · ' + hook.receiptId
    operation = response.operationId
  }

  return <details className="attention-request-panel__context">
    <summary>{summary}</summary>
    <dl>
      <dt>Source</dt><dd>{source}</dd>
      <dt>Host</dt><dd>{control.hostId}</dd>
      <dt>Session</dt><dd>{control.agentSessionId}</dd>
      <dt>Run</dt><dd>{control.run.runId}</dd>
      <dt>Request</dt><dd>{request.id}</dd>
      {operation ? <><dt>Operation</dt><dd>{operation}</dd></> : null}
    </dl>
  </details>
}

/**
 * The in-place answer surface for one Core-owned request.
 *
 * This component deliberately does not keep a queue of requests. The queue is derived from the
 * Store's current Session projection, and a response is only considered complete once that
 * projection no longer contains the exact request that was answered. That distinction matters for
 * a slow native hook: a resolved IPC call means bytes were accepted, not that the Agent has settled
 * the request. It also keeps a late response from an old Run from advancing a newer request.
 */
export function AttentionRequestPanel({
  sessionId,
  onClose,
  onReturnFocus,
  onSessionChange
}: {
  sessionId: string
  onClose: () => void
  onReturnFocus?: () => void
  onSessionChange?: (sessionId: string) => void
}) {
  const panelRef = useRef<HTMLElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const reviewButtonRef = useRef<HTMLButtonElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const [activeSessionId, setActiveSessionId] = useState(sessionId)
  const requestBodyId = useId()
  const [later, setLater] = useState<SubmittedInteraction | null>(null)
  const [submitted, setSubmitted] = useState<SubmittedInteraction | null>(null)
  const submittedRef = useRef<SubmittedInteraction | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [finishedQueue, setFinishedQueue] = useState(false)
  const [failedClose, setFailedClose] = useState<FailedClose | null>(null)
  const failedCloseRef = useRef<FailedClose | null>(null)
  const closeDeadline = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const displayPath = usePathDisplay()
  const sessions = useAppStore((state) => state.sessions)
  const caughtUp = finishedQueue && !sessions.some(hasAttentionItem)
  const session = sessions.find((item) => item.id === activeSessionId)
  const selectSession = useAppStore((state) => state.selectSession)
  const respondInteraction = useAppStore((state) => state.respondInteraction)
  const request = session?.kind === 'agent' ? session.pendingInteraction : undefined
  const draftOwner = useMemo(() => {
    if (session?.kind !== 'agent' || request?.kind !== 'question' || request.questions.length < 2 ||
        request.agentSessionId !== session.control.agentSessionId || request.evidence.run?.runId !== session.control.run.runId ||
        !['acp', 'native-rpc', 'native-hook'].includes(request.evidence.source)) return
    return { hostId: session.control.hostId, agentSessionId: session.control.agentSessionId, runId: session.control.run.runId, request }
  }, [session?.control, request])
  const questionDraft = useAttentionQuestionDraft(draftOwner)
  const [requestTarget, setRequestTarget] = useState(request)
  const sameTarget = useMemo(() => request === requestTarget ||
    Boolean(request && requestTarget && agentInteractionRequestsMatch(request, requestTarget)), [request, requestTarget])
  if (!sameTarget) setRequestTarget(request)
  // Keep the form mounted for this exact request only. A new request must open even with identical text.
  const failed = session?.kind === 'agent' && session.status.state === 'error'
  const deferred = !failed && later !== null && later.request === requestTarget && session?.kind === 'agent' &&
    later.hostId === session.hostId && later.runId === runIdFor(session)
  if (later && !deferred) setLater(null)

  // The parent owns whether the panel is mounted. Keep the initial opener so closing the panel
  // returns focus to the Review here control instead of leaving it on a detached node.
  useEffect(() => {
    const active = document.activeElement
    openerRef.current = active instanceof HTMLElement ? active : null
  }, [])

  // A new parent target starts a new review sequence. This is intentionally keyed to the parent
  // identity: changing the Store's request object must not reset the panel to a stale Session.
  useEffect(() => {
    setActiveSessionId(sessionId)
    setSubmitted(null)
    submittedRef.current = null
    setActionError(null)
    setFinishedQueue(false)
    failedCloseRef.current = null
    setFailedClose(null)
    clearTimeout(closeDeadline.current)
  }, [sessionId])

  // Observe the existing semantic event owner only while this failed Session is being reviewed.
  // Its dispatcher excludes terminal bytes. Absence or a fulfilled stop promise is not retirement.
  useEffect(() => {
    if (!failed) return
    return api.sessions.onEvent((event) => {
      const claim = failedCloseRef.current
      const core = event.event
      if (!claim || core.type !== 'run-removed' || event.hostId !== claim.hostId
        || core.agentSessionId !== claim.sessionId || core.run.runId !== claim.runId) return
      const latest = useAppStore.getState().sessions.find(item => item.id === claim.sessionId)
      if (latest && (latest.kind !== 'agent' || latest.hostId !== claim.hostId || runIdFor(latest) !== claim.runId)) return
      clearTimeout(closeDeadline.current)
      const confirmed = { ...claim, phase: 'confirmed' as const }
      failedCloseRef.current = confirmed
      setFailedClose(confirmed)
    })
  }, [activeSessionId, failed])

  useEffect(() => () => {
    failedCloseRef.current = null
    clearTimeout(closeDeadline.current)
  }, [])

  function clearSubmission(claim: SubmittedInteraction): boolean {
    if (submittedRef.current !== claim) return false
    submittedRef.current = null
    setSubmitted(null)
    return true
  }

  // Retire panel navigation and Session errors with their original target.
  useEffect(() => {
    setActionError(null)
    setFinishedQueue(false)
  }, [activeSessionId, session?.hostId, session?.kind === 'agent' ? session.control.run.runId : undefined, requestTarget])

  useEffect(() => {
    const claim = failedCloseRef.current
    if (!claim || claim.phase === 'confirmed' || !session) return
    if (session.kind === 'agent' && session.hostId === claim.hostId && runIdFor(session) === claim.runId) return
    failedCloseRef.current = null
    setFailedClose(null)
    clearTimeout(closeDeadline.current)
    setActionError('The Session or Run changed. The current Session was kept; the old close was not confirmed.')
  }, [session])

  // Focus the first useful action when a request changes. Do not steal focus from an action inside
  // this panel while the Store is merely repainting a Session status.
  useEffect(() => {
    const panel = panelRef.current
    const active = panel?.ownerDocument.activeElement
    if (!panel || (active && panel.contains(active))) return
    // Cancel is the card's non-granting action, including when scoped grants precede it in the DOM.
    // A native-only or unavailable card has no usable decision; keep its header navigation available.
    const target = panel.querySelector<HTMLElement>('.agent-interaction__dismiss:not([disabled])') ??
      panel.querySelector<HTMLElement>('.attention-request-panel__header button:not([disabled])')
    target?.focus()
  }, [activeSessionId, requestTarget, caughtUp])

  // Core confirmation is the only success signal. A response promise can resolve before the hook
  // event has cleared pendingInteraction, so keep the card disabled until this effect observes the
  // projection converge. Replacing the request (or its Run) is a distinct path: show the new
  // request in place and discard the old submission claim.
  useEffect(() => {
    if (!submitted) return
    if (!session || session.kind !== 'agent') {
      clearSubmission(submitted)
      setActionError('This Session is temporarily unavailable. Its request was not marked complete.')
      return
    }
    const currentRequest = session.pendingInteraction
    const currentRunId = session.pendingInteraction ? interactionRunId(session, session.pendingInteraction) : runIdFor(session)
    if (session.hostId !== submitted.hostId || currentRunId !== submitted.runId) {
      clearSubmission(submitted)
      setActionError('The Session or Run changed. Showing its current request without confirming the old answer.')
      return
    }
    if (currentRequest === undefined) {
      setActionError(null)
      // Removing the answered typed request confirms that answer, not the Provider's semantic
      // state. Keep this Session visible while Core still says it needs attention.
      if (hasAttentionItem(session)) {
        setFinishedQueue(false)
        return
      }
      clearSubmission(submitted)
      const next = nextAttentionSessionId(sessions, null)
      if (next) {
        setActiveSessionId(next)
        onSessionChange?.(next)
        setFinishedQueue(false)
        return
      }
      setFinishedQueue(true)
      requestAnimationFrame(() => closeButtonRef.current?.focus())
      return
    }
    if (requestTarget !== submitted.request) {
      clearSubmission(submitted)
      setActionError('The request changed while it was being answered. Showing the current request.')
    }
  }, [activeSessionId, session, sessions, submitted, requestTarget, onSessionChange])

  function close(): void {
    const restoreFocus = panelRef.current?.contains(document.activeElement)
    onClose()
    if (!restoreFocus) return
    requestAnimationFrame(() => {
      // A later control selection owns focus. BODY means closing removed its current owner.
      if (document.activeElement !== document.body) return
      const opener = openerRef.current
      if (opener && opener !== document.body && opener.isConnected) opener.focus()
      else onReturnFocus?.()
    })
  }

  async function respond(response: AgentMuxInteractionResponse, intent: import('@agentmux/core').AgentMuxInteractionOperationIntent): Promise<void | import('@agentmux/core').AgentMuxInteractionOperationReceipt> {
    if (!session || session.kind !== 'agent' || !requestTarget || submitted) return
    const claim = { hostId: session.hostId, request: requestTarget, runId: interactionRunId(session, requestTarget) }
    submittedRef.current = claim
    setSubmitted(claim)
    setActionError(null)
    setFinishedQueue(false)
    try {
      return await respondInteraction(activeSessionId, response, intent)
    } catch (error) {
      if (!clearSubmission(claim)) return
      // A replacement can arrive at the same time as a rejected old response. Read the latest
      // projection before deciding whether this was an answer failure or a stale target.
      const latest = useAppStore.getState().sessions.find((item) => item.id === activeSessionId)
      const latestRequest = latest?.kind === 'agent' ? latest.pendingInteraction : undefined
      const latestRunId = latest?.kind === 'agent' && latestRequest ? interactionRunId(latest, latestRequest) : undefined
      if (!latest || !latestRequest) return
      if (latest.hostId !== claim.hostId || latestRunId !== claim.runId || !agentInteractionRequestsMatch(latestRequest, claim.request)) {
        setActionError('The request changed before the answer was accepted. Showing the current request.')
        return
      }
      // The current card owns the refusal and retains its original operation for retry.
      throw error
    }
  }

  async function closeFailedSession(): Promise<void> {
    if (!canCloseFailure(session) || !session || failedCloseRef.current?.phase === 'requesting') return
    const latest = useAppStore.getState().sessions.find(item => item.id === activeSessionId)
    // Recheck the displayed identity immediately before the existing control owner reads it.
    if (!canCloseFailure(latest) || !latest || latest.hostId !== session.hostId || runIdFor(latest) !== runIdFor(session)) {
      setActionError('The Session changed. Its current Run was kept; review the current facts before closing it.')
      return
    }
    const claim: FailedClose = { sessionId: latest.id, hostId: latest.hostId, runId: latest.control.run.runId, label: latest.label, phase: 'requesting' }
    failedCloseRef.current = claim
    setFailedClose(claim)
    setActionError(null)
    const unconfirmed = (): void => {
      if (failedCloseRef.current !== claim) return
      const waiting = { ...claim, phase: 'unconfirmed' as const }
      failedCloseRef.current = waiting
      setFailedClose(waiting)
      clearTimeout(closeDeadline.current)
    }
    // The existing service window reports stop failures. A deadline restores the retry action
    // without guessing whether a slow IPC stopped anything, or hiding the original work surface.
    closeDeadline.current = setTimeout(unconfirmed, 5_000)
    try {
      // A result other than `stopped` names what happened and the action that works; show it here.
      const outcome = await useAppStore.getState().stopSession(claim.sessionId)
      if (outcome.status !== 'stopped' && failedCloseRef.current === claim) setActionError(`${outcome.message} ${outcome.action}`)
    } catch (error) {
      if (failedCloseRef.current === claim) setActionError(presentError(error))
    } finally { unconfirmed() }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
      return
    }
    // The panel is a keyboard stop of its own. ArrowRight moves only after Core has confirmed the
    // current answer; while submitting it must never skip a still-pending request.
    if (event.key === 'ArrowRight' && caughtUp) {
      event.preventDefault()
      close()
    }
  }

  if (!session || session.kind !== 'agent') {
    const confirmed = failedClose?.phase === 'confirmed'
    return (
      <aside ref={panelRef} className="attention-request-panel" aria-label="Attention request" tabIndex={-1} onKeyDown={handleKeyDown}>
        <header className="attention-request-panel__header">
          <div><span>{confirmed ? 'Session closed' : 'Needs you'}</span><strong>{confirmed ? failedClose.label : 'Session unavailable'}</strong></div>
          <IconButton ref={closeButtonRef} type="button" aria-label="Close request" title="Close request" onClick={close}><ThemeActionCloseIcon size={14} /></IconButton>
        </header>
        <div className="attention-request-panel__empty" role="status">{confirmed ? 'Core confirmed that this failed Session was closed. Your other work remains open.' : 'The Session is not currently available. Its close has not been confirmed. Return to Agents and try again.'}</div>
      </aside>
    )
  }

  const submitting = submitted !== null
  const resolved = !needsYou(session)
  const failureTitle = canCloseFailure(session) ? 'Failed Session' : 'Session attention'
  const showRequest = failed ? session.processState === 'running' : !caughtUp && !resolved
  const draftNotice = questionDraft.issue ? <>
    {questionDraft.issue === 'read' ? 'Couldn’t read the saved answers. Your current edits are kept.'
      : 'Couldn’t save these answers. Your current edits are kept.'}{' '}
    <Button type="button" onClick={event => {
      // The retry control disappears when the write succeeds. Keep keyboard focus in the folded panel.
      if (deferred && event.currentTarget === document.activeElement) reviewButtonRef.current?.focus()
      void questionDraft.entry?.flush().catch(() => {})
    }}>Retry draft</Button>
  </> : undefined
  const requestCard = request && showRequest ? (
    <>
      {deferred ? <p className="attention-request-panel__later" role="status">
        {request.kind === 'permission' ? request.title : request.questions[0]?.prompt || request.questions[0]?.title}
      </p> : null}
      {deferred && draftNotice ? <div className="attention-request-panel__error" role="status">{draftNotice}</div> : null}
      <div id={requestBodyId} hidden={deferred}>
        <RequestContext session={session} request={request} restored={questionDraft.restored} changedVersion={questionDraft.changedVersion} />
        <AgentInteractionCard
          key={questionDraft.key ?? JSON.stringify([session.hostId, session.id, session.control.run.runId, request.id])}
          request={request}
          questionDraft={questionDraft.entry && { answers: questionDraft.answers, onAnswer: questionDraft.entry.edit }}
          sourceNotice={deferred ? undefined : draftNotice}
          responseUnavailableReason={session.interactionResponseUnavailableReason}
          onOpenTerminal={() => {
            // Same handoff as the Session's own card, after navigating to the Region it selected.
            if (selectSession(session.id)) useAppStore.getState().openSessionTerminal(session.id, useAppStore.getState().workbenchSpaceSelection?.regionId)
          }}
          // Same terms as the Session's own card: a request from an earlier Run stays readable but cannot be answered.
          disabled={session.processState !== 'running' || session.status.state === 'disconnected' || submitting ||
            Boolean(request.evidence.run && request.evidence.run.runId !== runIdFor(session))}
          onInspect={operationId => useAppStore.getState().inspectInteraction(activeSessionId, operationId)}
          onRespond={respond}
        />
      </div>
    </>
  ) : null
  return (
    <aside ref={panelRef} className="attention-request-panel" aria-label={`Request from ${session.label}`} tabIndex={-1} onKeyDown={handleKeyDown}>
      <header className="attention-request-panel__header">
        <div><span>{failed ? failureTitle : request ? 'Needs you' : 'No current request'}</span><strong>{session.label}</strong><small title={displayPath(session.workspacePath, session.hostId)}>{displayPath(session.workspacePath, session.hostId)}</small></div>
        <div className="attention-request-panel__actions">
          {!failed && showRequest && requestTarget ? <Button ref={reviewButtonRef} type="button" aria-controls={requestBodyId} aria-expanded={!deferred}
            onClick={() => setLater(deferred ? null : { hostId: session.hostId, request: requestTarget, runId: runIdFor(session) })}>
            {deferred ? 'Resume review' : 'Review later'}
          </Button> : null}
          <Button type="button" onClick={() => selectSession(session.id)}>Open Session</Button>
          <IconButton ref={closeButtonRef} type="button" aria-label="Close request" title="Close request" onClick={close}><ThemeActionCloseIcon size={14} /></IconButton>
        </div>
      </header>
      {actionError ? <div className="attention-request-panel__error" role="alert" aria-live="polite">{actionError}</div> : null}
      {failed ? (
        <>
          <div className="attention-request-panel__error" role="status">{[
            session.status.detail?.trim(),
            session.status.exitCode === undefined ? null : `Exit code ${session.status.exitCode}`,
            session.status.exitReason === 'crashed' ? 'Process crashed' : session.status.exitReason === 'user-stopped' ? 'Stopped by you' : null
          ].filter(Boolean).join(' · ') || 'Core reported a Session error. Open the Session to inspect it.'}</div>
          <div className="attention-request-panel__empty" role="status">{failedClose?.phase === 'requesting'
            ? 'Closing this failed Session. Waiting for Core confirmation; its work surface stays here.'
            : failedClose?.phase === 'unconfirmed' ? 'Close is not confirmed. The Session remains here. Check the service message or retry.'
              : canCloseFailure(session) ? 'Core reports that this process exited. You can close this failed Session.'
                : session.processState === 'running' ? 'The Run is still alive. Open the Session to inspect the error; its input remains available.'
                  : 'The process state is not confirmed as exited. The Session and its work surface are kept.'}</div>
          {canCloseFailure(session) ? <Button type="button" className="attention-request-panel__next" disabled={failedClose?.phase === 'requesting'} onClick={() => void closeFailedSession()}>{failedClose?.phase === 'requesting' ? 'Closing…' : failedClose?.phase === 'unconfirmed' ? 'Retry closing failed Session' : 'Close failed Session'}</Button> : null}
        </>
      ) : caughtUp ? (
        <div className="attention-request-panel__empty" role="status" tabIndex={-1}>
          <ThemeStatusCompletedIcon size={15} aria-hidden="true" /> <span>All caught up. No other Agent is waiting for you.</span>
        </div>
      ) : resolved ? (
        <div className="attention-request-panel__empty" role="status">No current request. This view follows the same Core facts as the Session.</div>
      ) : !request ? (
        <div className="attention-request-panel__empty" role="status">This Session needs attention, but Core has not exposed a typed request. Open the Session to inspect it.</div>
      ) : null}
      {requestCard}
      {caughtUp ? <Button type="button" className="attention-request-panel__next" onClick={close}><ThemeNavigationForwardIcon size={12} /> Return to Agents</Button> : null}
    </aside>
  )
}
