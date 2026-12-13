import { parseAgentInputJournalCut } from './agent-input-conversation.js'
import { parseInputInitialization } from './agent-initialization.js'
import { nativeInputCorrelationKey } from './native-input-correlation.js'
import { parseAgentInputHandoff } from './agent-input-handoff.js'
import { AgentMuxError } from './errors.js'
import { dequal } from 'dequal'
import { parseDeliveryFailure } from './delivery-attempt.js'
import { parseAgentInputNativeAdoption, agentInputDeliveryKey, agentInputSubmissionStatus, validateAgentInputDeliveryKey, validateAgentInputRetry, validateAgentInputWaitRef, type AgentInputSubmissionReceipt } from './agent-input-wait.js'
import { agentPromptInputId, validateAgentPromptInputKey } from './agent-prompt-condition.js'
import { parsePromptSubmissionRecord } from './prompt-submission-record.js'
import { rpcRecord } from './rpc-data.js'
export { agentInputDeliveryKey } from './agent-input-wait.js'
function wireFail(): never { throw new AgentMuxError('Original input receipt is invalid.', 'CONTROL_PROTOCOL_ERROR') }
const wireRecord = (value: unknown, fields: string[]) => rpcRecord(value, fields, 'CONTROL_PROTOCOL_ERROR')
function wireString(value: unknown): void { if (typeof value !== 'string' || !value || /[\0\r\n]/.test(value)) wireFail() }
function wireTimestamp(value: unknown): void { if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) wireFail() }
function wireMember(value: unknown, fields: readonly unknown[]): void { if (!fields.includes(value)) wireFail() }
export function parseAgentInputSubmissionReceipt(value: unknown): AgentInputSubmissionReceipt {
  const p = wireRecord(value, ['key', 'ref', 'originalControlOperationId', 'controlPosition', 'persistence', 'control', 'admission', 'admissionFailure', 'status', 'observation', 'observationPosition', 'moteObservationId', 'continuation', 'nativeAdoption'])
  if (p.controlPosition !== undefined) {
    try { if (parseAgentInputJournalCut(p.controlPosition).sequence < 1) wireFail() }
    catch { wireFail() }
  }
  if (p.observationPosition !== undefined) {
    const position = wireRecord(p.observationPosition, ['ownerId', 'sequence'])
    wireString(position.ownerId)
    if (typeof position.sequence !== 'number' || !Number.isSafeInteger(position.sequence) || position.sequence < 1) wireFail()
  }
  if (p.nativeAdoption !== undefined) parseAgentInputNativeAdoption(p.nativeAdoption)
  if (p.moteObservationId !== undefined) wireString(p.moteObservationId)
  const key = validateAgentPromptInputKey(p.key), ref = validateAgentInputWaitRef(p.ref)
  if (!dequal(key, ref.key)) wireFail()
  wireMember(p.persistence, ['confirmed', 'observed'])
  wireMember(p.observation, ['owned', 'rejoin-needed', 'closed'])
  if (p.originalControlOperationId !== undefined) wireString(p.originalControlOperationId)
  const control = wireRecord(p.control, ['ref', 'state', 'at', 'waiting', 'gateId', 'deliveryKey', 'retry', 'handoff'])
  if (!dequal(validateAgentInputWaitRef(control.ref), ref)) wireFail()
  wireMember(control.state, ['enabled', 'stopped-before-dispatch', 'dispatch-authorized']); wireTimestamp(control.at)
  if (control.state === 'dispatch-authorized') wireString(control.gateId)
  else if (control.gateId !== undefined) wireFail()
  if (control.handoff !== undefined && control.state !== 'dispatch-authorized') wireFail()
  const carrier = control.handoff === undefined ? undefined : parseAgentInputHandoff(control.handoff).carrier
  if (control.deliveryKey !== undefined) {
    if (control.state !== 'dispatch-authorized') wireFail()
    const delivery = validateAgentInputDeliveryKey(key, control.deliveryKey)
    // A changed delivery must agree with the native plan even if the
    // admission read is still pending. Correlation alone never proves acceptance.
    if (carrier?.kind === 'native' && !dequal(nativeInputCorrelationKey(carrier.plan.clientCorrelation ?? ''), delivery)) wireFail()
    if (delivery.attemptId !== (control.retry as import('./agent-input-wait.js').AgentInputRetry | undefined)?.attemptId) wireFail()
  }
  if (control.retry !== undefined && validateAgentInputRetry(key, control.retry).previousWaitGeneration >= ref.waitGeneration) wireFail()
  if (control.waiting !== undefined) {
    const waiting = wireRecord(control.waiting, ['phase', 'reason', 'wake', 'failure', 'mechanism', 'observation', 'initialization'])
    if (waiting.phase === 'runtime') { if (waiting.reason !== 'runtime-unavailable' || waiting.wake !== 'runtime-restored') wireFail() }
    else if (waiting.phase === 'session') { if (!['session-resume-needed', 'native-session-starting'].includes(String(waiting.reason)) || waiting.wake !== 'session-restored' ||
      waiting.reason === 'native-session-starting' && waiting.failure !== undefined) wireFail() }
    else if (waiting.phase === 'authorization') { if (waiting.reason !== 'author-authorization-needed' || waiting.wake !== 'explicit-rejoin') wireFail() }
    else if (waiting.phase === 'observer') { if (waiting.reason !== 'observer-stopped' || waiting.wake !== 'explicit-rejoin' || waiting.failure === undefined) wireFail() }
    else if (waiting.phase === 'input-environment') { if (!['original-input-unconfirmed', 'original-target-changed'].includes(String(waiting.reason)) || waiting.wake !== 'explicit-rejoin' || waiting.failure === undefined) wireFail() }
    else if (waiting.phase === 'service') { if (waiting.reason !== 'observation-failed' || !['explicit-rejoin', 'session-restored'].includes(String(waiting.wake)) || waiting.failure === undefined) wireFail() }
    else { if (waiting.phase !== 'native-environment' || !['original-environment-unconfirmed', 'original-target-changed'].includes(String(waiting.reason)) || waiting.wake !== 'explicit-rejoin') wireFail() }
    if (waiting.initialization !== undefined) {
      if (waiting.reason !== 'native-session-starting' && waiting.phase !== 'service') wireFail()
      parseInputInitialization(waiting.initialization)
    }
    if (waiting.failure !== undefined) parseDeliveryFailure(waiting.failure)
    if (waiting.mechanism !== undefined) wireMember(waiting.mechanism, ['unconfirmed', 'unavailable'])
    if (waiting.observation !== undefined) {
      const observed = wireRecord(waiting.observation, ['phase', 'failure']); wireString(observed.phase)
      if (observed.failure !== undefined) parseDeliveryFailure(observed.failure)
      else if (waiting.phase === 'native-environment') wireFail()
    }
  }
  const admission = p.admission === null ? null : parsePromptSubmissionRecord(p.admission)
  const deliveryKey = agentInputDeliveryKey(control as AgentInputSubmissionReceipt['control'])
  // A launch receipt names a successor Run inside its result. Its input record
  // and dispatch gate still address the original message and original Run.
  if (admission && (admission.agentSessionId !== key.agentSessionId || admission.run.runId !== deliveryKey.expectedRun.runId ||
      admission.admission?.inputKey && !dequal(admission.admission.inputKey, deliveryKey) ||
      (admission.admission?.submissionId ?? admission.terminalPromptSubmission?.submissionId ?? admission.admission?.operationId) !== agentPromptInputId(deliveryKey))) wireFail()
  const admissionUnconfirmed = p.admissionFailure !== undefined
  if (admissionUnconfirmed) { if (admission !== null) wireFail(); parseDeliveryFailure(p.admissionFailure) }
  const status = agentInputSubmissionStatus(control as AgentInputSubmissionReceipt['control'], admission, admissionUnconfirmed)
  if (p.status !== status) wireFail()
  if (p.continuation !== undefined) {
    if (p.persistence !== 'confirmed' || admission !== null || admissionUnconfirmed) wireFail()
    if (p.continuation === 'rejoin-wait') {
      if (status !== 'waiting' || p.observation !== 'rejoin-needed') wireFail()
    } else if (p.continuation !== 'continue-handoff' || status !== 'unknown' || p.observation !== 'closed' ||
        control.state !== 'dispatch-authorized' || control.handoff === undefined) wireFail()
  }
  return value as AgentInputSubmissionReceipt
}
