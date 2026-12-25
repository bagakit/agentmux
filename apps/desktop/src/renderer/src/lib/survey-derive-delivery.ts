import { useEffect, useMemo, useState } from 'react'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'
import { originalInputAcceptance, originalInputDeliveryConfirmed, sameOriginalInputWait } from '@agentmux/core/input-receipt-projection'
import { useAppStore, type AgentSteerQueueEntry, type AppState } from '../store'
import { steerPositions } from './agent-steer-index'
import { api } from './api'
import { matchesDeriveRuntime } from './derive-source-identity'
import type { QueryRecipient } from './focus-query-rounds'
import { requestAgentConversationFloatingOpen } from './pmo-teams-topic-floating'
import { selectedAgentSession } from './session-presentation'
import { confirmedResumeInputDelivery } from './steer-queue-delivery'
import type { SurveyDeriveSubmission } from './survey-derive'

type Delivery = {
  state: 'queued' | 'waiting' | 'submitted' | 'accepted' | 'retained' | 'unconfirmed'
  detail: string
  recipient?: QueryRecipient
}

function originalAgent(state: AppState, { target }: SurveyDeriveSubmission) {
  if (matchesDeriveRuntime(state, target)) return selectedAgentSession(state.sessions, target)
}

/** The original conversation is still useful without a delivery receipt. */
export function openSurveyDeriveConversation(submission: SurveyDeriveSubmission) {
  if (!originalAgent(useAppStore.getState(), submission)) return false
  const { sessionId, hostId } = submission.target
  requestAgentConversationFloatingOpen(sessionId, hostId)
  return true
}

const unconfirmed: Delivery = { state: 'unconfirmed', detail: 'Check the original conversation before sending again.' }

function originalDelivery({ target, delivery }: SurveyDeriveSubmission) {
  const ref = delivery?.reference
  if (delivery?.operationId && ref && 'presentationSessionId' in ref && ref.presentationSessionId === target.presentationSessionId &&
      ref.hostId === target.hostId && ref.sessionId === target.sessionId && ref.runtimeId === target.runtimeId) return delivery
}

function project(submission: SurveyDeriveSubmission, entry?: AgentSteerQueueEntry, inspected?: AgentInputSubmissionReceipt): Delivery {
  const { target, issue, agentName, prompt } = submission
  const delivery = originalDelivery(submission)
  if (!delivery || !entry && !inspected) return unconfirmed
  const { operationId } = delivery
  if (entry && (entry.taskDelivery !== true || entry.originalMember || entry.taskRuntimeId !== target.runtimeId ||
      entry.directInputControl?.hostId !== target.hostId || entry.directInputControl.agentSessionId !== target.sessionId)) return unconfirmed
  // An edit retains the operation ID. Body equality alone never identifies an input.
  if (entry && (entry.text !== prompt || entry.inputImages?.length))
    return { state: 'unconfirmed', detail: 'The queued input was edited. Check the original conversation.' }
  const input = entry?.inputReceipt ?? inspected, resume = entry?.resumeInputReceipt
  const key = resume?.key ?? input?.key
  if (key && (key.kind !== 'prompt' || key.submissionId !== operationId || key.agentSessionId !== target.sessionId ||
      entry && key.expectedRun.runId !== entry.runId || delivery.runId && key.expectedRun.runId !== delivery.runId)) return unconfirmed
  if (input) {
    if (resume || entry && (input.key.expectedRun.runId !== entry.directInputControl?.run.runId ||
        input.key.expectedRun.runId !== entry.directInputBinding?.expectedRun.runId) ||
        !sameOriginalInputWait({ ...input.ref, key: input.key }, input.ref) ||
        !sameOriginalInputWait(input.ref, input.control.ref)) return unconfirmed
    const record = input.admission, claim = record?.admission
    // A retry can have its own Core attempt ID. Keep the original logical operation.
    if (claim?.inputKey && (claim.inputKey.kind !== 'prompt' || claim.inputKey.agentSessionId !== target.sessionId ||
        claim.inputKey.submissionId !== operationId || claim.inputKey.expectedRun.runId !== input.key.expectedRun.runId)) return unconfirmed
    if (claim?.inputDispatch && !sameOriginalInputWait(claim.inputDispatch.ref, input.ref)) return unconfirmed
    if (record && (record.agentSessionId !== target.sessionId || record.run.runId !== input.key.expectedRun.runId ||
        claim && claim.submissionId !== operationId)) return unconfirmed
    // Without the retained row only the original admission can rule out an edit.
    const body = claim?.intent?.message?.userContent
    if ((!entry || body !== undefined) && body !== prompt) return unconfirmed
  }
  if (resume && (resume.input.submissionId !== operationId || resume.input.prompt !== prompt ||
      entry?.resumeInputIntent?.control.hostId !== target.hostId ||
      entry.resumeInputIntent.control.agentSessionId !== target.sessionId)) return unconfirmed

  const accepted = originalInputAcceptance(input) || resume?.state === 'native-admitted'
  if (key && (accepted || originalInputDeliveryConfirmed(input) || confirmedResumeInputDelivery(resume))) {
    const recipient: QueryRecipient = {
      agent: { hostId: target.hostId, sid: target.sessionId, runtimeId: target.runtimeId, name: agentName, contextId: target.presentationSessionId },
      input: { operationId, runId: key.expectedRun.runId }, receipt: 'Queued'
    }
    if (accepted) return { state: 'accepted', detail: 'The Agent accepted the input.', recipient }
    return { state: 'submitted', detail: input?.status === 'launch-carried' || resume?.state === 'launch-carried'
      ? 'The original Run started with this input.' : 'The terminal received the input. Agent acceptance is unconfirmed.', recipient }
  }
  if (input?.persistence === 'confirmed' && input.status === 'waiting')
    return { state: 'waiting', detail: 'The original input is waiting for delivery.' }
  if (input?.persistence === 'confirmed' && (input.status === 'not-applied' || input.status === 'stopped') ||
      resume?.state === 'not-applied' || entry?.movedToDraft || entry?.awaitingExplicitSend && !entry.inputIntakeStarted && entry.promptCondition === null)
    return { state: 'retained', detail: 'The input was kept. Review it in the original conversation.' }
  if (issue?.delivery?.operationId === operationId && issue.delivery.reference.hostId === target.hostId &&
      issue.delivery.reference.sessionId === target.sessionId) return { state: issue.state, detail: issue.reason || issue.detail }
  if (!entry || input || resume || entry.archived || entry.error || entry.status === 'failed' || entry.awaitingExplicitSend) return unconfirmed
  return { state: 'queued', detail: 'Queued in the original conversation.' }
}

export function useSurveyDeriveDelivery(submission: SurveyDeriveSubmission) {
  const canOpen = useAppStore(state => !!originalAgent(state, submission))
  const entry = useAppStore(state => {
    const queue = state.agentSteerQueues[submission.target.presentationSessionId]
    const id = submission.delivery?.operationId
    if (!id || !queue) return
    const positions = steerPositions(queue, id)
    if (positions.length > 1) return null
    if (positions.length === 1) return queue[positions[0]!]
  })
  const live = useMemo(() => entry === undefined ? undefined : entry ? project(submission, entry) : unconfirmed, [submission, entry])
  const [checked, setChecked] = useState<{ submission: SurveyDeriveSubmission; result: Delivery }>()
  const previous = checked?.submission === submission ? checked.result : undefined
  const accepted = previous?.state === 'accepted'
  useEffect(() => {
    // Archive cleanup does not retract a verified acceptance. Preserve the
    // mounted reply, but never let an old projection override a present row.
    if (live) {
      setChecked(live.state === 'accepted' ? { submission, result: live } : undefined)
      return
    }
    if (!canOpen || accepted) return
    const delivery = originalDelivery(submission), session = originalAgent(useAppStore.getState(), submission)
    if (!delivery?.runId || !session) return
    // A cleared archive is not an outcome. Inspect only the frozen input, once while visible.
    let current = true
    const key = { kind: 'prompt' as const, agentSessionId: submission.target.sessionId,
      expectedRun: { runId: delivery.runId }, submissionId: delivery.operationId }
    void api.sessions.inspectInput(session.control, key).then(receipt => {
      if (current && receipt) setChecked({ submission, result: project(submission, undefined, receipt) })
    }, () => { /* Keep the original conversation available for checking. */ })
    return () => { current = false }
  }, [submission, live, canOpen, accepted])
  const result = live ?? previous ?? unconfirmed
  return { ...result, recipient: canOpen ? result.recipient : undefined, canOpen, open: () => openSurveyDeriveConversation(submission) }
}
