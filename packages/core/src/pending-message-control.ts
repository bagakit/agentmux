import { agentInputContextCaptureProofFields } from './agent-input-context-capture.js'
import type { AgentPromptPreparationRetryProgress } from './prompt-preparation.js'
import { validateDeliveryLogId } from './delivery-attempt.js'
import { AgentMuxError } from './errors.js'
import { browserInputContextFields } from './browser-input-context.js'
import { rpcRecord } from './rpc-data.js'
import { parseAgentInputNativeAdoption, validateAgentInputWaitRef, type AgentInputSubmissionReceipt, type AgentInputWaitRef, type AgentInputWaitStopReceipt } from './agent-input-wait.js'

/** Client-owned intent, including archived records; this is not the Core envelope delivery queue. */
export type AgentMuxPendingMessage = {
  inputContext?: import('./browser-input-context.js').BrowserInputContext
  inputContextSource?: import('./browser-input-context.js').BrowserInputContextSource
  pendingId: string
  text: string
  runId: string | null
  enqueuedAt: number | null
  status: 'queued' | 'restoring' | 'deferred' | 'failed'
  phase: 'preparing' | 'submitting' | null
  editable: boolean
  delivery: 'not-submitted' | 'unconfirmed' | 'confirmed'
  errorCode: string | null
  error: string | null
  logId?: string
  preparationWait?: AgentPromptPreparationRetryProgress
  /** First-save backoff and Stop are facts of the original client producer. */
  storageWait?: 'waiting' | 'stopped'
  /** Projection of the original Core waiting control, never a client dispatch grant. */
  inputWait?: { ref: AgentInputWaitRef; status: AgentInputSubmissionReceipt['status']; nativeAdoption?: AgentInputSubmissionReceipt['nativeAdoption'];
    observation: 'owned' | 'rejoin-needed' | 'closed'; controlState: 'enabled' | 'stopped-before-dispatch' | 'dispatch-authorized'; stop?: AgentInputWaitStopReceipt }
  /** The original intent is retained, but is not eligible for active queue delivery. */
  archived: boolean
}
type Base = { schemaVersion: 5; requestId: string; agentSessionId: string }
export type PendingMessageControlRequest =
  | Base & { operation: 'message.pending.ls'; closeoutRunId?: string; closeout?: DesktopInputCloseout }
  | Base & { operation: 'message.pending.edit'; pendingId: string; expectedText: string; text: string }
  | Base & { operation: 'message.pending.send'; pendingId: string }
  | Base & { operation: 'message.pending.stop'; pendingId: string }
  | Base & { operation: 'message.pending.archive'; pendingId: string; expectedText: string }
  | Base & { operation: 'message.pending.restore'; pendingId: string; expectedText: string }
/** Private Host-to-original-Desktop admission and reconciliation, without input bytes. */
export type DesktopInputCloseout = { action: 'admit' | 'reconcile'; operationId: string }
export type AgentMuxDesktopInputOccupation = { runId: string; state: 'clear' | 'draft' | 'pending' | 'unknown'; operationId?: string }
export type PendingMessageControlResult =
  | { operation: 'message.pending.ls'; agentSessionId: string; messages: AgentMuxPendingMessage[]; occupation?: AgentMuxDesktopInputOccupation }
  | { operation: 'message.pending.edit'; agentSessionId: string; message: AgentMuxPendingMessage; changed: boolean }
  | { operation: 'message.pending.stop'; agentSessionId: string; message: AgentMuxPendingMessage; changed: boolean }
  | { operation: 'message.pending.send'; agentSessionId: string; pendingId: string; disposition: 'submitted' | 'unconfirmed'; message: AgentMuxPendingMessage | null }
  | { operation: 'message.pending.archive'; agentSessionId: string; message: AgentMuxPendingMessage; changed: boolean }
  | { operation: 'message.pending.restore'; agentSessionId: string; message: AgentMuxPendingMessage; changed: boolean }

export function isPendingMessageOperation(value: unknown): value is PendingMessageControlRequest['operation'] {
  return value === 'message.pending.ls' || value === 'message.pending.edit' || value === 'message.pending.send' || value === 'message.pending.stop' ||
    value === 'message.pending.archive' || value === 'message.pending.restore'
}

/** Validate the business result before a transport carries it to any client. */
export function parsePendingMessage(value: unknown): AgentMuxPendingMessage {
  const source = rpcRecord(value, ['pendingId', 'text', 'runId', 'enqueuedAt', 'status', 'phase', 'editable', 'delivery', 'errorCode', 'error', 'logId', 'preparationWait', 'storageWait', 'inputWait', 'archived', 'inputContext', 'inputContextSource', 'inputContextCaptureProof'])
  browserInputContextFields(source)
  agentInputContextCaptureProofFields(source)
  const identifier = (input: unknown): input is string => typeof input === 'string' && Boolean(input.trim()) && !/[\0\r\n]/u.test(input)
  if (!identifier(source.pendingId) || typeof source.text !== 'string' || source.text.includes('\0') ||
      source.runId !== null && !identifier(source.runId) ||
      source.enqueuedAt !== null && (typeof source.enqueuedAt !== 'number' || !Number.isFinite(source.enqueuedAt)) ||
      !['queued', 'restoring', 'deferred', 'failed'].includes(source.status as string) ||
      ![null, 'preparing', 'submitting'].includes(source.phase as string | null) || typeof source.editable !== 'boolean' ||
      !['not-submitted', 'unconfirmed', 'confirmed'].includes(source.delivery as string) ||
      source.errorCode !== null && !identifier(source.errorCode) || source.error !== null && typeof source.error !== 'string' ||
      typeof source.archived !== 'boolean' || source.archived && source.phase !== null ||
      source.editable && (source.archived || source.phase !== null || source.delivery !== 'not-submitted')) {
    throw new AgentMuxError('Pending message facts are invalid.', 'CONTROL_PROTOCOL_ERROR')
  }
  if (source.preparationWait !== undefined) {
    const wait = rpcRecord(source.preparationWait, ['reason', 'state', 'attempt', 'maxAttempts', 'nextAttemptAt'])
    if (!['context-compaction', 'native-busy'].includes(wait.reason as string) ||
        !['waiting', 'preparing', 'stopped', 'exhausted'].includes(wait.state as string) ||
        !Number.isSafeInteger(wait.attempt) || Number(wait.attempt) < 1 || Number(wait.attempt) > 3 || wait.maxAttempts !== 3 ||
        wait.nextAttemptAt !== null && (!Number.isSafeInteger(wait.nextAttemptAt) || Number(wait.nextAttemptAt) < 0) ||
        (wait.state === 'waiting') !== (wait.nextAttemptAt !== null)) {
      throw new AgentMuxError('Pending preparation retry facts are invalid.', 'CONTROL_PROTOCOL_ERROR')
    }
  }
  if (source.logId !== undefined) validateDeliveryLogId(source.logId)
  if (source.storageWait !== undefined &&
      (!['waiting', 'stopped'].includes(source.storageWait as string) || !identifier(source.runId) ||
        source.archived || source.phase !== null || source.delivery !== 'not-submitted' ||
        source.preparationWait !== undefined || source.inputWait !== undefined ||
        source.storageWait === 'waiting' && source.editable)) {
    throw new AgentMuxError('Pending first-save waiting facts are invalid.', 'CONTROL_PROTOCOL_ERROR')
  }
  if (source.inputWait !== undefined) {
    const wait = rpcRecord(source.inputWait, ['ref', 'status', 'observation', 'controlState', 'stop', 'nativeAdoption']), ref = validateAgentInputWaitRef(wait.ref)
    if (wait.nativeAdoption !== undefined) parseAgentInputNativeAdoption(wait.nativeAdoption)
    if (ref.key.kind !== 'prompt' || ref.key.submissionId !== source.pendingId || ref.key.expectedRun.runId !== source.runId || source.editable ||
        !['waiting', 'stopped', 'terminal-confirmed', 'admitted', 'launch-carried', 'not-applied', 'unknown'].includes(wait.status as string) ||
        !['owned', 'rejoin-needed', 'closed'].includes(wait.observation as string) ||
        !['enabled', 'stopped-before-dispatch', 'dispatch-authorized'].includes(wait.controlState as string)) throw new AgentMuxError('Pending Core input projection is invalid.', 'CONTROL_PROTOCOL_ERROR')
    if (wait.stop !== undefined) {
      const stop = rpcRecord(wait.stop, ['ref', 'cancelOperationId', 'outcome', 'at']), stopped = validateAgentInputWaitRef(stop.ref)
      if (stopped.key.kind !== 'prompt' || stopped.key.submissionId !== source.pendingId || stopped.key.agentSessionId !== ref.key.agentSessionId ||
          stopped.key.expectedRun.runId !== source.runId || !identifier(stop.cancelOperationId) || !Number.isSafeInteger(stop.at) || Number(stop.at) < 0 ||
          !['stopped-before-dispatch', 'observation-stopped', 'already-settled', 'stale-generation'].includes(stop.outcome as string)) throw new AgentMuxError('Pending Core stop receipt is invalid.', 'CONTROL_PROTOCOL_ERROR')
    }
  }
  return source as AgentMuxPendingMessage
}
