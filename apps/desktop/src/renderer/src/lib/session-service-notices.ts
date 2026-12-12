import { agentInputDeliveryKey } from '@agentmux/core/agent-input-receipt'
import type { SessionSnapshot } from '../../../shared/contracts'
import { nativeSourceUnconfirmed } from '../../../shared/agent-native-source'
import { continuitySupervisionPresentation } from './continuity-supervision'
import type { AgentSteerQueueEntry } from '../store'
import { steerEntryTargetsRun, steerQueueCanEverDrain } from './agent-steer-queue-drain'
import { presentMessageDeliveryFailure } from '@agentmux/client-ui/message-delivery-presentation'
import { errorIdentity } from '@agentmux/client-ui/error-presentation'
import { agentPromptDeliveryServiceOutcome, agentSessionServiceOutcome, nativeSessionServiceOutcome, nativeSessionServiceCause, hookIngressServiceOutcome, hookDeliveryServiceOutcome, classifyServiceNotice, serviceNoticeToRender } from './service-window-notice'
import type { ServiceNoticeItem } from './use-service-notices'
import { activitySourceConflict, observeAgentSession } from './agent-observation'
import { activityObservationPresentation } from '@agentmux/client-ui/agent-presentation'

export function originalDeliveryRunChanged(receipt: AgentSteerQueueEntry['inputReceipt'], runId: string | undefined) {
  return runId !== undefined && receipt?.status === 'unknown' && receipt.control.state === 'dispatch-authorized' &&
    agentInputDeliveryKey(receipt.control).expectedRun.runId !== runId
}

const NO_QUEUE: readonly AgentSteerQueueEntry[] = Object.freeze([])

/** Presentation only: reuse an unchanged object's projection, never its input authority. */
export function createSessionServiceNoticeSelector(): typeof sessionServiceNotices {
  const cache = new WeakMap<SessionSnapshot, { facts: readonly unknown[]; notices: ServiceNoticeItem[] }>()
  return (session, queue = NO_QUEUE, sendingId, nativeService = session?.nativeService, observationAvailable = true, observed) => {
    if (!session) return sessionServiceNotices(session, queue, sendingId, nativeService, observationAvailable)
    // The original observation owner also depends on time. Crossing its freshness
    // boundary must invalidate a retained projection even without a new Session.
    const observation = observed ?? (session.kind === 'agent' ? observeAgentSession(session, Date.now()) : undefined)
    const facts = [queue, sendingId, nativeService, observationAvailable, observation?.reason]
    const known = cache.get(session)
    if (known && facts.every((fact, index) => fact === known.facts[index])) return known.notices
    const notices = sessionServiceNotices(session, queue, sendingId, nativeService, observationAvailable, observation)
    cache.set(session, { facts, notices })
    return notices
  }
}

/** Both inboxes project the same current owners; reading a notice never settles its cause. */
export function sessionServiceNotices(session: SessionSnapshot | undefined, queue: readonly AgentSteerQueueEntry[] = [], sendingId?: string,
  nativeService = session?.nativeService,
  observationAvailable = true, observed?: ReturnType<typeof observeAgentSession>): ServiceNoticeItem[] {
  const notices: ServiceNoticeItem[] = []
  if (session) {
    const notice = serviceNoticeToRender(classifyServiceNotice(nativeSessionServiceOutcome(session, nativeService, observationAvailable), observationAvailable))
    if (notice) notices.push({ id: 'native-service',
      occurrence: JSON.stringify([session.hostId, session.id, session.control.run.runId]),
      cause: nativeSessionServiceCause(session, nativeService), notice })
  }
  if (session?.kind !== 'agent') return notices
  const recovery = continuitySupervisionPresentation(session)
  if (recovery) notices.push({ id: 'continuity-supervision', occurrence: recovery.root.operationId,
    cause: JSON.stringify([['observing', 'retry-wait'].includes(recovery.supervision.phase) ? 'recovering' : recovery.supervision.phase,
      recovery.supervision.observationError]),
    observedAt: recovery.supervision.observedAt, notice: { kind: 'indeterminate', notice: {
      step: recovery.title, mode: `${recovery.processDetail} ${recovery.detail} ${recovery.failure ?? ''}`,
      restore: `${recovery.originalInput} ${recovery.initialInput} ${recovery.childInput ?? ''} Open the original Session recovery notice to re-read or control this exact intent.`
    } } })
  for (const operation of recovery ? [recovery.root] : Object.values(session.continuityOperations ?? {})) {
    const delivery = operation.recoveryDelivery
    if (delivery && delivery.key.expectedRun.runId === session.control.run.runId &&
      !['accepted', 'superseded'].includes(delivery.phase)) notices.push({
      id: `continuity-input:${operation.operationId}`, occurrence: JSON.stringify([session.id, delivery.key]),
      cause: JSON.stringify([delivery.phase, delivery.reason]), observedAt: delivery.observedAt,
      notice: { kind: 'indeterminate', notice: {
        step: delivery.phase === 'waiting' ? 'Recovery input is waiting'
          : delivery.phase === 'not-applied' ? 'Recovery input was not applied'
            : delivery.phase === 'dispatching' ? 'Recovery input delivery is being checked' : 'Recovery input delivery is unconfirmed',
        mode: `${delivery.reason}. The restored Session and available input controls are kept. Selected reminder and continuation parts share one original input.`,
        restore: `Inspect recovery request ${operation.operationId} and input ${delivery.key.submissionId} in this Session. Unconfirmed input will not be replayed automatically; review it before composing a new message.`
      } }
    })
  }
  const hookNotice = serviceNoticeToRender(classifyServiceNotice(hookIngressServiceOutcome(session), observationAvailable))
  if (hookNotice && session.hookIngressObservation) notices.push({ id: 'hook-ingress',
    occurrence: JSON.stringify([session.hostId, session.id, session.control.run.runId]),
    cause: JSON.stringify([session.hookIngressObservation.phase, session.hookIngressObservation.code, session.hookIngressObservation.message]),
    observedAt: session.hookIngressObservation.observedAt, notice: hookNotice })
  // One loss episode per Run is one occurrence; only escalation to unknown is a new cause to read.
  const deliveryNotice = serviceNoticeToRender(classifyServiceNotice(hookDeliveryServiceOutcome(session), observationAvailable))
  if (deliveryNotice && session.hookDeliveryObservation) notices.push({ id: 'hook-delivery',
    occurrence: JSON.stringify([session.hostId, session.id, session.control.run.runId, session.hookDeliveryObservation.since]),
    cause: JSON.stringify([session.hookDeliveryObservation.accepted, session.hookDeliveryObservation.code, session.hookDeliveryObservation.reason ?? null]),
    observedAt: session.hookDeliveryObservation.since, notice: deliveryNotice })
  if (session.creation?.initialPrompt === 'unconfirmed' || session.creation?.initialPrompt === 'unknown') notices.push({
    id: 'initial-prompt', occurrence: session.creation.createOperationId, notice: { kind: 'indeterminate', notice: {
      step: 'The original first prompt is unconfirmed', mode: 'The existing Agent Session remains available. Its first prompt will not be sent again automatically.',
      restore: `Inspect request ${session.creation.createOperationId} and the existing Session before choosing a new message.`
    } }
  })
  const identity = [session.hostId, session.id, session.control.run.runId]
  const activityObservation = observed ?? observeAgentSession(session, Date.now())
  const activityAvailable = observationAvailable && session.status.state !== 'disconnected'
  const conflict = activityObservation.reason && activityAvailable && !session.runUnobserved ? activitySourceConflict(session) : undefined
  const activity = activityObservationPresentation(activityObservation, activityAvailable, conflict)
  if (activity && !conflict) notices.push({ id: 'activity-observation', occurrence: JSON.stringify(identity),
    cause: JSON.stringify([activityObservation.reason, activityObservation.lastKnownActivity, activityObservation.process,
      activityObservation.readiness, activityAvailable]), notice: { kind: 'indeterminate', notice: {
      step: activity.label, mode: activity.detail,
      restore: 'Open the original Agent to inspect its current work. A new native activity observation updates this state; no message is replayed.'
    } } })
  const nativeSource = session.nativeSourceObservation
  if (nativeSource && nativeSourceUnconfirmed(session)) notices.push({ id: 'native-source',
    occurrence: JSON.stringify(identity), cause: JSON.stringify([nativeSource.state, nativeSource.reason]), observedAt: nativeSource.observedAt,
    notice: { kind: 'indeterminate', notice: conflict && activity ? {
      step: activity.label, mode: activity.detail,
      restore: 'Open the Agent menu and review the conversation target. Confirming it also sets the target for future input and recovery.'
    } : {
      step: nativeSource.state === 'changed' ? 'Native conversation source changed'
        : nativeSource.state === 'ambiguous' ? 'Native conversation source is ambiguous' : 'Native conversation source is unconfirmed',
      mode: `${nativeSource.reason}. This source observation is separate from current activity. The original Session and available input are kept.`,
      restore: 'Open Session details in the original Agent menu to check the source and review an exact conversation target.'
    } } })
  const receipt = session.completedInteractionResponse
  if (receipt) notices.push({ id: 'interaction-receipt',
    occurrence: JSON.stringify([...identity, receipt.requestId, receipt.operationId]),
    cause: JSON.stringify([receipt.acknowledged, session.interactionResponseUnavailableReason]),
    notice: { kind: 'indeterminate', notice: {
      step: 'Typed answer receipt unsettled',
      mode: session.interactionResponseUnavailableReason ?? (receipt.acknowledged
        ? 'The original native request ended. Its acknowledged answer is waiting for settlement.'
        : 'The original native request ended. Its earlier typed answer receipt is unconfirmed.'),
      restore: 'Inspect the original Session and response before retrying. No answer is replayed automatically.'
    } }
  })
  if (session.timelineObservation) notices.push({ id: 'timeline-observation',
    occurrence: JSON.stringify([session.hostId, session.id, session.timelineObservation.run.runId]),
    cause: JSON.stringify([session.timelineObservation.code, session.timelineObservation.message]),
    notice: { kind: 'indeterminate', notice: {
      step: `Reading work history · ${session.timelineObservation.code}`,
      mode: `${session.timelineObservation.message} The original Session, last readable history and available input controls are kept.`,
      restore: 'Retry work history in this Session’s notice to read the original Session again. No message is replayed.'
    } }
  })
  // A connection gap can replace the display status, but cannot settle a retained native failure.
  // A subsequent current work/completion observation clears the notice with its absent failure.
  const failureStatus = session.status.failure ? session.status
    : session.status.state === 'disconnected' ? session.semanticStatus : undefined
  const failure = failureStatus?.failure
  if (failure) notices.push({ id: 'provider-request', occurrence: JSON.stringify([...identity, failure.nativeTurnId]),
    cause: JSON.stringify([failure.code, failure.message, failure.nativeCode, failure.httpStatusCode, failure.recovery]),
    observedAt: failureStatus!.observedAt,
    notice: { kind: !observationAvailable || session.processState === 'interrupted' ? 'indeterminate' : 'process-degraded', notice: {
      step: `Agent request failed · ${failure.code}`,
      mode: `${failure.message} ${session.processState === 'running'
        ? observationAvailable ? 'The Run is still alive; its original Session and input controls are kept.'
          : 'The Run was last observed running; current availability is unconfirmed. Its original Session and input controls are kept.'
        : session.processState === 'exited' ? 'The Run exited; the original Session and output are kept.'
          : 'The Run is interrupted and its availability is unknown; the original Session and output are kept.'}`,
      restore: failure.recovery
    } }
  })
  const connectionTime = session.terminalCapability?.run.runId === session.control.run.runId ? session.terminalCapability.observedAt
    : session.terminalOutputChannel?.reason === 'reattach-failed' ? session.terminalOutputChannel.observedAt
    : session.status.state === 'disconnected' ? session.status.observedAt : undefined
  for (const [id, outcome, observedAt] of [
    ['connection', agentSessionServiceOutcome(session), connectionTime],
    ['delivery', agentPromptDeliveryServiceOutcome(session), session.terminalPromptDelivery?.observedAt]
  ] as const) {
    const notice = serviceNoticeToRender(classifyServiceNotice(outcome, observationAvailable))
    if (notice) notices.push({ id, occurrence: JSON.stringify(identity), notice,
      ...(observedAt === undefined ? {} : { observedAt }) })
  }
  const problem = queue.find(entry => !entry.archived && (entry.status === 'deferred' || entry.status === 'failed' || entry.status === 'restoring' ||
    !steerEntryTargetsRun(entry, session.control.run.runId) || !steerQueueCanEverDrain(session.processState)))
  const queueReceipt = problem?.inputReceipt && presentMessageDeliveryFailure({
    error: problem.error, errorCode: problem.errorCode, inputReceipt: problem.inputReceipt, inputStopReceipt: problem.inputStopReceipt,
    originalDeliveryRunChanged: originalDeliveryRunChanged(problem.inputReceipt, session.control.run.runId)
  })
  if (problem) notices.push({ id: 'queue', occurrence: JSON.stringify([...identity, problem.operationId]),
    notice: { kind: observationAvailable ? 'process-degraded' : 'indeterminate', notice: queueReceipt
      ? { step: queueReceipt.title, mode: queueReceipt.state, restore: queueReceipt.action }
      : {
      step: problem.status === 'restoring' && sendingId === problem.operationId
        ? 'Restoring the Agent before execution'
        : problem.errorCode === 'AGENT_PROMPT_CONDITION_CHANGED' ? 'The original send condition changed'
        : problem.errorCode === 'AGENT_PROMPT_PREPARATION_FAILED' ? 'Preparing this send did not complete'
        : problem.promptCondition !== null ? 'The original message delivery is still unconfirmed'
        : problem.awaitingExplicitSend ? 'The restored message waits for explicit Send'
        : 'A queued message has not been sent',
      mode: errorIdentity(problem.error ?? (problem.status === 'restoring'
        ? 'Your message is kept while its Session is restored and the Run binding is saved.'
        : 'The bound Run is unavailable or changed. Its delivery result is unknown; it will not be replayed on another Run.')),
      restore: problem.errorCode === 'AGENT_PROMPT_CONDITION_CHANGED'
        ? 'This attempt wrote no input. Inspect the conversation, then move the original text to the draft to compose a new message; its previous delivery remains unconfirmed.'
        : problem.promptCondition !== null
        ? 'Your original message and operation are kept. Inspect the original conversation and outbox before choosing Send; it will not be replayed automatically.'
        : 'Your message is kept. Open the outbox to inspect, send, copy or edit it.'
    } } })
  return notices.map(item => ({ ...item,
    readKey: JSON.stringify([session.hostId, session.id, item.id]),
    readOrigin: { scope: session.id, id: item.id }
  }))
}
