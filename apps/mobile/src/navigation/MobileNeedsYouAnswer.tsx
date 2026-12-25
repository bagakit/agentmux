import { createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { AgentMuxAgentSession, AgentMuxInteractionRequest, AgentMuxInteractionResponse, AgentMuxPermissionOption } from '@agentmux/core'
import { agentInteractionRequestDigest } from '@agentmux/core/connections'
import { isAffirmative, permissionPlan, questionPlan } from '@agentmux/client-ui/agent-interaction-plan'
import { PermissionOptionText, PermissionRequestContent } from '@agentmux/client-ui/components/AgentInteractionCard'
import { mobileInteractionLabels } from '../presentation/interaction'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { MobileObjectIdentity } from './MobileIdentity'
import { mobileMoteInputSource } from '../conversation/mote-input-source'
import { useMobileLocalDrafts } from '../conversation/local-drafts-owner'
import { useMobileInteractionController, type MobileFocusRequest } from '../conversation/use-mobile-interaction-controller'
import { useMobileWebUpdateSafetyOwner } from '../mobile-web/update-safety'

/** Choices that fit one tap on a ticket; anything larger opens the conversation. */
const MAX_PERMISSION_OPTIONS = 3, MAX_QUESTION_OPTIONS = 4
export const MobileTicketVisibility = createContext(true)

export type MobileTicketChoice = { id: string; label: string; description?: string; permission?: AgentMuxPermissionOption; primary: boolean; response: AgentMuxInteractionResponse }

/** The open request's choices from the shared answer plan; null when one tap cannot hold them. */
export function mobileTicketChoices(request: AgentMuxInteractionRequest | undefined): { title: string; prompt?: string; choices: MobileTicketChoice[] } | null {
  if (!request || request.responseUnavailableReason) return null
  if (request.kind === 'permission') {
    if (!request.options.length || request.options.length > MAX_PERMISSION_OPTIONS) return null
    const once = request.options.some(option => option.kind === 'allow-once')
    return { title: request.title, choices: permissionPlan(request).choices.map(({ option, response }) => ({
      id: option.id, label: option.label, permission: option, primary: once ? option.kind === 'allow-once' : isAffirmative(option), response })) }
  }
  if (request.canDecline || request.questions.length !== 1 || request.questions[0]?.acceptsText) return null
  const { question, choices } = questionPlan(request)
  if (!choices.length || choices.length > MAX_QUESTION_OPTIONS) return null
  return { title: question.title || question.prompt, prompt: question.prompt,
    choices: choices.map(({ option, response }) => ({ id: option.id, label: option.label,
      ...(option.description ? { description: option.description } : {}), primary: false, response })) }
}

function readSession(client: AgentMuxHostedClient, id: string): AgentMuxAgentSession | null {
  try { return client.agentSession(id) } catch { return null }
}

/**
 * One-tap answer on a needs-you ticket. The conversation's interaction controller owns the
 * operation: the same device record, response plan, Core receipt and never-replay rule. This only
 * picks a smaller presentation for requests that fit one tap.
 */
export function MobileNeedsYouAnswer({ client, connected, agentSessionId, identity, heading, onOpen, onAnswered }: {
  client: AgentMuxHostedClient | null; connected: boolean; agentSessionId: string; identity?: MobileObjectIdentity
  heading(open: () => void): ReactNode; onOpen(origin?: MobileFocusRequest): void; onAnswered(): void
}) {
  const local = useMobileLocalDrafts()
  const visible = useContext(MobileTicketVisibility)
  const [observed, observe] = useState<{ client: AgentMuxHostedClient; session: AgentMuxAgentSession; checking?: boolean } | null>(null)
  const session = observed?.client === client && observed.session.agentSessionId === agentSessionId ? observed.session : null
  const [chosen, setChosen] = useState<{ formKey: string | null; choiceId: string } | null>(null)
  const { request, requestKey, runtimeId, responseAttempt, responseDisabled, respond, operationIdForResponse } = useMobileInteractionController({ local, client, agentSessionId, session, available: connected && Boolean(session) && !observed?.checking })
  const plan = mobileTicketChoices(request)
  // A form revision can keep the same request ID. Reset its scroll and button
  // identity together so a pointer cannot release over a replacement answer.
  const formKey = request?.kind === 'question' && plan
    ? JSON.stringify([requestKey, agentInteractionRequestDigest(request)]) : requestKey
  // The controller owns the answer's phase, including a receipt that is unknown or a call that threw.
  const phase = responseAttempt?.phase
  const settled = phase === 'confirmed'
  const sending = phase === 'sending'
  // A chosen answer may still be in preflight. Follow it through confirmation
  // and closure even after leaving Focus. Idle tickets refresh only on reveal.
  const observing = visible || sending || settled || Boolean(requestKey && chosen?.formKey === formKey && !phase)
  useLayoutEffect(() => {
    if (!client || !observing) return
    let reading: AbortController | undefined
    const refresh = () => {
      reading?.abort()
      const cached = readSession(client, agentSessionId)
      if (cached) { observe({ client, session: cached }); return }
      // Losing the cache on reconnect cannot close an outstanding answer.
      // Preserve its request while disabling new choices until revalidated.
      observe(previous => previous && { ...previous, checking: true })
      if (!connected) return
      const owner = client.runtimeOwnerIdentity()?.runtimeId
      const sameConnection = client.captureControlConnection?.()
      const controller = new AbortController()
      reading = controller
      void client.readAgentSession(agentSessionId, { signal: controller.signal }).then(value => {
        if (!controller.signal.aborted && value?.agentSessionId === agentSessionId && sameConnection?.() !== false &&
            (!owner || owner === client.runtimeOwnerIdentity()?.runtimeId)) observe({ client, session: value })
      }).catch(() => { /* The ticket still opens the original conversation for a new read. */ })
    }
    const unsubscribe = client.onStatusEvent(event => {
      if (event.type === 'agent-session' && event.session.agentSessionId === agentSessionId ||
          event.type === 'connection-state' && event.state === 'restored') refresh()
    })
    refresh()
    return () => { unsubscribe(); reading?.abort() }
  }, [client, agentSessionId, observing, connected])
  // A page update must not cut an answer mid-flight, even when no conversation is open.
  useMobileWebUpdateSafetyOwner(() => responseAttempt?.phase === 'sending' ? '答复正在发送，请稍等再更新网页。' : null)
  // Refresh once when the answer is confirmed, and once more when Core closes that request, so the
  // count follows the settled fact instead of waiting for the next periodic read.
  const answeredRequest = useRef<string | null>(null)
  useEffect(() => {
    if (settled && requestKey && answeredRequest.current !== requestKey) { answeredRequest.current = requestKey; onAnswered() }
    else if (answeredRequest.current && requestKey !== answeredRequest.current) { answeredRequest.current = null; onAnswered() }
  }, [settled, request, requestKey, onAnswered])
  async function choose(choice: MobileTicketChoice) {
    if (responseDisabled || sending || !request) return
    setChosen({ formKey, choiceId: choice.id })
    // A refused or unknown outcome is recorded by the controller; this view only reads it back.
    const moteSource = mobileMoteInputSource(identity ?? null, agentSessionId, agentSessionId)
    await respond(choice.response, { operationId: operationIdForResponse(choice.response), expectedRequest: structuredClone(request),
      ...(moteSource ? { moteSource } : {}) }).catch(() => {})
  }
  const open = () => onOpen(request && requestKey && runtimeId && session
    ? { key: requestKey, request: structuredClone(request), hostId: session.hostId, runtimeId } : undefined)
  return <>{heading(open)}{answer()}</>
  function answer() {
    if (phase === 'unknown') return <div className="mobile-ticket-answer" data-phase="unknown">
      <p role="status">还没确认送达</p>
      <button type="button" className="mobile-ticket-answer__open" onClick={open}>打开对话查看</button>
    </div>
    if (phase === 'confirmed') return <div className="mobile-ticket-answer" data-phase="confirmed"><p role="status"><SemanticIcon name="action.confirm" size={13} />已答复</p></div>
    if (!plan || !request) return null
    const controls = <div className="mobile-ticket-answer__choices" role="group" aria-label={plan.prompt ?? plan.title}>
        {plan.choices.map(choice => <button key={choice.id} type="button" className={choice.primary ? 'is-primary' : undefined}
          aria-pressed={phase !== 'rejected' && chosen?.formKey === formKey && chosen?.choiceId === choice.id} disabled={responseDisabled || sending} onClick={() => { void choose(choice) }}>
          {choice.permission ? <PermissionOptionText option={choice.permission} labels={mobileInteractionLabels} />
            : <><span>{choice.label}</span>{choice.description && <small>{choice.description}</small>}</>}
        </button>)}
      </div>
    return <div className="mobile-ticket-answer" data-phase={sending ? 'sending' : 'idle'} data-request-id={request.id}>
      {request.kind === 'permission' ? <>
        <p className="mobile-ticket-answer__title">{plan.title}</p>
        <PermissionRequestContent request={request} labels={mobileInteractionLabels}>{controls}</PermissionRequestContent>
      </> : <div key={formKey} className="mobile-ticket-answer__question">
        {plan.title !== plan.prompt && <p className="mobile-ticket-answer__title">{plan.title}</p>}
        <p className="mobile-ticket-answer__prompt">{plan.prompt}</p>
        {controls}
      </div>}
      {phase === 'rejected' && <p className="mobile-ticket-answer__issue" role="status">没能答复，可以再试一次</p>}
    </div>
  }
}
