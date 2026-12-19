import { inputKeys, isSettled, receiptFacts } from './agent-input-engine.js'
import { orderReceipts, sameWait } from '@agentmux/message-engine'
import type { AgentInputSubmissionReceipt, AgentInputWaitRef, AgentInputWaitStopReceipt } from './agent-input-wait.js'

/** Author display resources belong to the original Core record, not this input-control projection. */
function inputControlReceipt(receipt: AgentInputSubmissionReceipt): AgentInputSubmissionReceipt {
  const record = receipt.admission, claim = record?.admission, intent = claim?.intent, message = intent?.message
  if (!record || !claim || !intent || !message || !Object.hasOwn(message, 'authorProfile')) return receipt
  const { authorProfile: _profile, ...content } = message
  return { ...receipt, admission: { ...record, admission: { ...claim, intent: { ...intent, message: content } } } }
}

/** Frozen original claim identity; ACK progress and observation diagnostics are not identity. */
function receiptIdentity(record: NonNullable<AgentInputSubmissionReceipt['admission']>): string | undefined {
  const claim = record.admission
  if (!claim) return undefined
  const intent = claim.intent, key = claim.inputKey, message = intent?.message, condition = intent?.admissionIntent
  const plan = intent?.plan
  const common = [record.agentSessionId, record.run.runId, claim.submissionId, claim.operationId,
    key?.kind, key?.agentSessionId, key?.expectedRun.runId, key?.attemptId, key?.kind === 'prompt' ? key.submissionId : key?.messageId,
    claim.inputDispatch?.ref.waitGeneration, claim.inputDispatch?.gateId,
    intent?.run.runId, intent?.ownerInstanceId, intent?.prompt, intent?.execution,
    condition?.kind, condition?.kind === 'exact-condition' ? condition.condition.expectedRun.runId : condition?.expectedRun.runId,
    condition?.kind === 'exact-condition' ? condition.condition.afterSubmissionId : undefined,
    message?.userContent, message?.systemContext, message?.authorAgentSessionId, message?.authorHuman,
    message?.sourceDevice?.hostId, message?.sourceDevice?.deviceId, message?.sourceDevice?.name, message?.sourceChannel]
  if (claim.transport === 'native') {
    const native = claim.native.plan, input = plan?.kind === 'native-rpc' ? plan : undefined
    return JSON.stringify([...common, 'native', native.kind, native.operation, native.protocolId, native.sourceId, native.actorId,
      native.threadId, native.expectedTurnId, native.clientCorrelation, input?.kind, input?.operation, input?.protocolId, input?.sourceId,
      input?.actorId, input?.threadId, input?.expectedTurnId, input?.clientCorrelation])
  }
  if (claim.transport === 'launch') {
    const launch = claim.launch.plan, input = plan?.kind === 'runtime-launch' ? plan : undefined
    return JSON.stringify([...common, 'launch', launch.kind, launch.lifecycleOperationId, launch.program, launch.argsDigest,
      launch.nativeTarget.providerId, launch.nativeTarget.sessionId, launch.nativeTarget.transcriptPath,
      input?.kind, input?.lifecycleOperationId, input?.program, input?.argsDigest,
      input?.nativeTarget.providerId, input?.nativeTarget.sessionId, input?.nativeTarget.transcriptPath])
  }
  return JSON.stringify([...common, 'pty', claim.startByte, claim.endByte, plan?.kind,
    plan?.kind === 'single-phase' ? plan.data : plan?.kind === 'render-then-submit'
      ? [plan.payload, plan.renderedText, plan.submit, plan.prepare?.interrupt, plan.prepare?.endEvent, plan.prepare?.refresh]
      : plan?.kind === 'payload-then-submit' ? [plan.payload, plan.payloadText, plan.submit, plan.minimumSubmitDelayMs] : undefined])
}

/** Only the original preparation failure can identify an image with no input effect. */
export function originalInputUnavailableImage(receipt: AgentInputSubmissionReceipt | undefined): number | undefined {
  if (receipt?.status !== 'waiting' || receipt.control.state !== 'enabled' || receipt.admission ||
      receipt.admissionFailure || receipt.nativeAdoption?.state === 'observed') return
  const waiting = receipt.control.waiting
  const failure = waiting && 'failure' in waiting ? waiting.failure : undefined
  const ordinal = Number(failure?.detail)
  return failure?.code === 'AGENT_PROMPT_IMAGE_UNAVAILABLE' && failure.controlFailure?.disposition === 'not_applied' &&
    failure.controlFailure.confirmedInputBytes === 0 && Number.isSafeInteger(ordinal) && ordinal > 0 ? ordinal : undefined
}

/** A client can request continuation only for the exact recorded input. Core rechecks its authority. */
export function originalInputCanRejoin(receipt: AgentInputSubmissionReceipt): boolean {
  return receipt.persistence === 'confirmed' && (receipt.continuation !== undefined ||
    receipt.status === 'not-applied' && receipt.control.state === 'dispatch-authorized' ||
    receipt.status === 'waiting' && receipt.observation !== 'closed' &&
      (receipt.observation === 'rejoin-needed' || receipt.control.waiting?.wake === 'explicit-rejoin'))
}

export function canWakeOwnedInput(value: AgentInputSubmissionReceipt | undefined): boolean {
  return value?.status === 'waiting' && value.persistence === 'confirmed' && value.observation === 'owned' &&
    value.control.state === 'enabled' && !value.admission && !value.admissionFailure && !originalInputAcceptance(value)
}

export function sameOriginalInputWait(left: AgentInputWaitRef, right: AgentInputWaitRef): boolean {
  return sameWait(inputKeys, left, right)
}

export function isOriginalInputWaitStopped(input: AgentInputSubmissionReceipt | undefined, stop: AgentInputWaitStopReceipt | undefined): boolean {
  return !!input && stop?.outcome === 'stopped-before-dispatch' && input.admission === null &&
    input.control.state !== 'dispatch-authorized' && sameOriginalInputWait(stop.ref, input.ref)
}

/** A dispatched input with no continuation can only be inspected by its original key. */
export function originalInputIsInspectionOnly(receipt: AgentInputSubmissionReceipt | undefined): boolean {
  return receipt?.control.state === 'dispatch-authorized' && receipt.status === 'unknown' && !originalInputCanRejoin(receipt)
}

/**
 * Original Agent acceptance is independent of transport and the waiting observer.
 * A definitive refusal stays visible as the outcome of that attempt.
 */
export function originalInputAcceptance(observation: Pick<AgentInputSubmissionReceipt, 'status' | 'nativeAdoption'> | undefined,
  nativeAdmitted = false): 'admitted' | 'native-admitted' | undefined {
  const status = observation?.status
  if (status === 'admitted') return 'admitted'
  if (status !== 'not-applied' && (nativeAdmitted || observation?.nativeAdoption?.state === 'observed')) return 'native-admitted'
  return undefined
}

export function originalInputDeliveryConfirmed(receipt: AgentInputSubmissionReceipt | undefined): boolean {
  return receipt?.persistence === 'confirmed' &&
    (receipt.status === 'admitted' || receipt.status === 'terminal-confirmed' || receipt.status === 'launch-carried')
}

// An unclaimed handoff stays closed while its observer changes. An unversioned
// read can be a restoration hold, so it cannot inherit an earlier continuation.
function observableHandoff(receipt: AgentInputSubmissionReceipt): boolean {
  return receipt.observationPosition !== undefined && receipt.status === 'unknown' && receipt.control.state === 'dispatch-authorized' &&
    receipt.control.handoff !== undefined && receipt.persistence === 'confirmed' &&
    !receipt.admission && !receipt.admissionFailure && receipt.nativeAdoption?.state !== 'observed'
}

/** Retain observations of one Core-owned input. This never interprets transport ACKs,
 * grants admission or creates a new input; Core's typed status is the source of truth. */
export function projectInputReceipt(prior: AgentInputSubmissionReceipt | undefined,
  next: AgentInputSubmissionReceipt): AgentInputSubmissionReceipt {
  prior = prior && inputControlReceipt(prior)
  next = inputControlReceipt(next)
  if (!prior) return next
  const order = orderReceipts(inputKeys, receiptFacts(prior), receiptFacts(next))
  if (order === 'conflict') throw Object.assign(new Error('Core observations disagree on the original input, gate or outcome. The original receipt is retained.'),
    { code: 'CONTROL_REQUEST_CONFLICT' })
  if (order === 'advance') return next
  if (order === 'stale') return prior
  // Observers may release and reacquire the same unchanged journal row.
  // Neither this process clock nor its owner can order a different journal or an ACK.
  const waiting = prior.status === 'waiting' && next.status === 'waiting' && !prior.admission && !next.admission &&
    prior.observation !== 'closed' && next.observation !== 'closed'
  const handoff = observableHandoff(prior) && observableHandoff(next)
  if ((waiting || handoff) && next.nativeAdoption?.state !== 'observed' &&
      (!prior.controlPosition || !next.controlPosition || prior.controlPosition.sequence === next.controlPosition.sequence)) {
    const a = prior.observationPosition, b = next.observationPosition
    const comparable = a && b && a.ownerId === b.ownerId
    const older = comparable ? b.sequence < a.sequence : handoff
      ? prior.continuation === 'continue-handoff' && !next.continuation
      : prior.observation === 'rejoin-needed' && next.observation === 'owned'
    if (older && prior.persistence === 'confirmed') {
      // Preserve the observation only. An explicit native inspection still carries independent facts.
      next = { ...prior, ...(next.nativeAdoption ? { nativeAdoption: next.nativeAdoption } : {}) }
    }
  }
  // Ordinary receipt refreshes carry no native-source inspection. Preserve the last
  // explicit observation for this same generation; a new explicit read supersedes it.
  if (prior.nativeAdoption && !next.nativeAdoption) next = { ...next, nativeAdoption: prior.nativeAdoption }
  if (prior.nativeAdoption?.state === 'observed' && next.nativeAdoption?.state === 'unavailable') {
    next = { ...next, nativeAdoption: { ...prior.nativeAdoption, refresh: 'unavailable' } }
  }
  const oldNative = prior.admission?.admission, newNative = next.admission?.admission
  const oldLaunch = oldNative?.transport === 'launch' ? oldNative.launch.receipt : undefined
  const newLaunch = newNative?.transport === 'launch' ? newNative.launch.receipt : undefined
  const oldPhases = prior.admission?.terminalPromptSubmission, newPhases = next.admission?.terminalPromptSubmission
  const phasesIdentity = (phases: NonNullable<typeof oldPhases>) => JSON.stringify([phases.run.runId, phases.submissionId, phases.promptDigest,
    phases.payload.operationId, phases.payload.inputByteRange.startByte, phases.payload.inputByteRange.endByte,
    phases.submit.operationId, phases.submit.inputByteRange.startByte, phases.submit.inputByteRange.endByte,
    phases.payloadConsumption?.sourceId, phases.payloadConsumption?.baselineId])
  if (prior.admission && next.admission && receiptIdentity(prior.admission) !== receiptIdentity(next.admission) ||
      oldPhases && newPhases && phasesIdentity(oldPhases) !== phasesIdentity(newPhases) ||
      oldPhases?.payloadConsumption?.receipt && newPhases?.payloadConsumption?.receipt && (
        oldPhases.payloadConsumption.receipt.id !== newPhases.payloadConsumption.receipt.id ||
        oldPhases.payloadConsumption.receipt.observedAt !== newPhases.payloadConsumption.receipt.observedAt) ||
      oldLaunch && newLaunch && (oldLaunch.operationId !== newLaunch.operationId || oldLaunch.run.runId !== newLaunch.run.runId || oldLaunch.observedAt !== newLaunch.observedAt) ||
      oldNative?.transport === 'native' && newNative?.transport === 'native' && (
        oldNative.native.turnId !== undefined && newNative.native.turnId !== undefined && oldNative.native.turnId !== newNative.native.turnId ||
        ['admitted', 'not-applied'].includes(oldNative.native.outcome) && ['admitted', 'not-applied'].includes(newNative.native.outcome) && oldNative.native.outcome !== newNative.native.outcome)) {
    throw Object.assign(new Error('Core observations conflict for this original input generation. Its original gate and admission remain retained; refresh the original input before another action.'),
      { code: 'CONTROL_REQUEST_CONFLICT' })
  }
  if (isSettled(prior.status) && prior.persistence === 'confirmed' && next.persistence === 'observed') return prior
  // A failed admission read can be superseded by a confirmed read of the same
  // unclaimed wait. Never turn an unresolved dispatch or native adoption into a retry.
  const recoveredRead = prior.control.state === 'enabled' && prior.admission === null && prior.admissionFailure &&
    next.persistence === 'confirmed' && next.admission === null && !next.admissionFailure &&
    next.control.state !== 'dispatch-authorized' && next.nativeAdoption?.state !== 'observed'
  if (order === 'retain' ||
      oldNative?.transport === 'native' && oldNative.native.turnId !== undefined && newNative?.transport === 'native' && newNative.native.turnId === undefined ||
      oldPhases && (!newPhases || oldPhases.payload.acknowledged && !newPhases.payload.acknowledged || oldPhases.submit.acknowledged && !newPhases.submit.acknowledged) ||
      oldPhases?.payloadConsumption?.receipt && !newPhases?.payloadConsumption?.receipt ||
      prior.status === 'unknown' && !recoveredRead && (next.status === 'waiting' || next.status === 'stopped')) {
    if (next.persistence === 'observed' && !isSettled(prior.status)) {
      const { continuation: _continuation, ...original } = prior
      return { ...original, persistence: 'observed' }
    }
    return prior
  }
  return next
}
