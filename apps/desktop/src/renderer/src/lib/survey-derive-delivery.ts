import { useEffect, useMemo, useState } from 'react'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'
import { originalInputAcceptance, originalInputDeliveryConfirmed, sameOriginalInputWait } from '@agentmux/core/input-receipt-projection'
import { useAppStore, type AgentSteerQueueEntry, type AppState } from '../store'
import { steerPositions } from './agent-steer-index'
import { api } from './api'
import { matchesDeriveRuntime } from './derive-source-identity'
import type { QueryRecipient } from './focus-query-rounds'
import { requestAgentConversationFloatingOpen } from './pmo-teams-topic-floating'
import { selectedAgentSession, type ExistingAgentTarget } from './session-presentation'
import { confirmedResumeInputDelivery } from './steer-queue-delivery'
import type { SurveyDeriveReceiptInput } from './survey-derive'

type Delivery = {
  state: 'queued' | 'waiting' | 'submitted' | 'accepted' | 'retained' | 'unconfirmed'
  detail: string
  recipient?: QueryRecipient
}

export function originalSurveyAgent(state: AppState, target: ExistingAgentTarget) {
  if (matchesDeriveRuntime(state, target)) return selectedAgentSession(state.sessions, target)
}

/** The original conversation is still useful without a delivery receipt. */
export function openSurveyDeriveConversation({ target }: Pick<SurveyDeriveReceiptInput, 'target'>) {
  if (!originalSurveyAgent(useAppStore.getState(), target)) return false
  const { sessionId, hostId } = target
  requestAgentConversationFloatingOpen(sessionId, hostId)
  return true
}

export function useSurveyDeriveConversation(target: ExistingAgentTarget) {
  const canOpen = useAppStore(state => !!originalSurveyAgent(state, target))
  return { canOpen, open: () => openSurveyDeriveConversation({ target }) }
}

export function surveyQueuedInput(state: AppState, target: ExistingAgentTarget, operationId: string | undefined) {
  const queue = state.agentSteerQueues[target.presentationSessionId]
  if (!operationId || !queue) return
  const positions = steerPositions(queue, operationId)
  if (positions.length > 1) return null
  if (positions.length === 1) return queue[positions[0]!]
}

export function inspectSurveyInput(target: ExistingAgentTarget, operationId: string, runId: string) {
  const session = originalSurveyAgent(useAppStore.getState(), target)
  if (!session) return
  return api.sessions.inspectInput(session.control, { kind: 'prompt', agentSessionId: target.sessionId,
    expectedRun: { runId }, submissionId: operationId })
}

const unconfirmed: Delivery = { state: 'unconfirmed', detail: 'Check the original conversation before sending again.' }

export function originalDelivery({ target, delivery }: SurveyDeriveReceiptInput) {
  const ref = delivery?.reference
  if (delivery?.operationId && ref && 'presentationSessionId' in ref && ref.presentationSessionId === target.presentationSessionId &&
      ref.hostId === target.hostId && ref.sessionId === target.sessionId && ref.runtimeId === target.runtimeId) return delivery
}

/** Address the reviewed queue row independently of its later delivery evidence. */
export function originalSurveyRow({ target, operationId, runId }: { target: ExistingAgentTarget; operationId: string; runId?: string | undefined },
  entry: AgentSteerQueueEntry) {
  if (entry.operationId !== operationId || entry.taskDelivery !== true || entry.originalMember || entry.taskRuntimeId !== target.runtimeId ||
      entry.directInputControl?.hostId !== target.hostId || entry.directInputControl.agentSessionId !== target.sessionId) return false
  if (!runId) return true
  return entry.runId === runId && (!!entry.resumeInputReceipt || entry.directInputControl.run.runId === runId &&
    (!entry.directInputBinding || entry.directInputBinding.expectedRun.runId === runId))
}

/** Undefined means the evidence belongs to another input or is internally inconsistent. */
export function projectSurveyDelivery(submission: SurveyDeriveReceiptInput, entry?: AgentSteerQueueEntry, inspected?: AgentInputSubmissionReceipt): Delivery | undefined {
  const { target, issue, agentName, prompt } = submission
  const delivery = originalDelivery(submission)
  if (!delivery || !entry && !inspected) return
  const { operationId } = delivery
  if (entry && !originalSurveyRow({ target, ...delivery }, entry)) return
  // An edit retains the operation ID. Body equality alone never identifies an input.
  if (entry && (entry.text !== prompt || entry.inputImages?.length))
    return { state: 'unconfirmed', detail: 'The queued input was edited. Check the original conversation.' }
  const input = entry?.inputReceipt ?? inspected, resume = entry?.resumeInputReceipt
  const key = resume?.key ?? input?.key
  if (key && (key.kind !== 'prompt' || key.submissionId !== operationId || key.agentSessionId !== target.sessionId ||
      entry && key.expectedRun.runId !== entry.runId || delivery.runId && key.expectedRun.runId !== delivery.runId)) return
  if (input) {
    if (resume || entry && (input.key.expectedRun.runId !== entry.directInputControl?.run.runId ||
        input.key.expectedRun.runId !== entry.directInputBinding?.expectedRun.runId) ||
        !sameOriginalInputWait({ ...input.ref, key: input.key }, input.ref) ||
        !sameOriginalInputWait(input.ref, input.control.ref)) return
    const record = input.admission, claim = record?.admission
    // A retry can have its own Core attempt ID. Keep the original logical operation.
    if (claim?.inputKey && (claim.inputKey.kind !== 'prompt' || claim.inputKey.agentSessionId !== target.sessionId ||
        claim.inputKey.submissionId !== operationId || claim.inputKey.expectedRun.runId !== input.key.expectedRun.runId)) return
    if (claim?.inputDispatch && !sameOriginalInputWait(claim.inputDispatch.ref, input.ref)) return
    if (record && (record.agentSessionId !== target.sessionId || record.run.runId !== input.key.expectedRun.runId ||
        claim && claim.submissionId !== operationId)) return
    // Without the retained row only the original admission can rule out an edit.
    const body = claim?.intent?.message?.userContent
    if ((!entry || body !== undefined) && body !== prompt) return
  }
  if (resume && (resume.input.submissionId !== operationId || resume.input.prompt !== prompt ||
      entry?.resumeInputIntent?.control.hostId !== target.hostId ||
      entry.resumeInputIntent.control.agentSessionId !== target.sessionId)) return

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

export function useSurveyDeriveDelivery(submission: SurveyDeriveReceiptInput) {
  const { target, restored } = submission
  const conversation = useSurveyDeriveConversation(target)
  const entry = useAppStore(state => surveyQueuedInput(state, target, submission.delivery?.operationId))
  const live = useMemo(() => {
    if (entry === null) return unconfirmed
    if (entry) return projectSurveyDelivery(submission, entry) ?? unconfirmed
    if (restored) return projectSurveyDelivery(submission, restored.entry, restored.receipt) ?? unconfirmed
  }, [submission, restored, entry])
  const [checked, setChecked] = useState<{ submission: SurveyDeriveReceiptInput; result: Delivery }>()
  const previous = checked?.submission === submission ? checked.result : undefined
  const accepted = previous?.state === 'accepted'
  useEffect(() => {
    // Archive cleanup does not retract a verified acceptance. Preserve the
    // mounted reply, but never let an old projection override a present row.
    if (live) {
      setChecked(live.state === 'accepted' ? { submission, result: live } : undefined)
      return
    }
    if (!conversation.canOpen || accepted) return
    const delivery = originalDelivery(submission)
    if (!delivery?.runId) return
    // A cleared archive is not an outcome. Inspect only the frozen input, once while visible.
    let current = true
    void inspectSurveyInput(target, delivery.operationId, delivery.runId)?.then(receipt => {
      if (current && receipt) setChecked({ submission, result: projectSurveyDelivery(submission, undefined, receipt) ?? unconfirmed })
    }, () => { /* Keep the original conversation available for checking. */ })
    return () => { current = false }
  }, [submission, target, live, conversation.canOpen, accepted])
  const result = live ?? previous ?? unconfirmed
  return { ...result, recipient: conversation.canOpen ? result.recipient : undefined, ...conversation }
}
