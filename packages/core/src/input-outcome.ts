import type { AgentMuxAgentInteractionInput } from './client-contract.js'
import type { AgentMuxInteractionOperationReceipt } from './types.js'
import { AgentMuxError, type AgentMuxControlFailure } from './errors.js'
import { agentInteractionOperationReceiptMatches } from './agent-interaction-state.js'
import { isWrittenInteractionDelivery } from './interaction-delivery.js'

type InputOperation = 'prompt' | 'question' | 'interaction'
type FailureContext = {
  /** Earlier evidence for this operation, before marking this call in flight. */
  previous?: 'sending' | 'unknown' | 'saved' | 'rejected' | 'confirmed' | 'submitted' | undefined
  dispatched?: boolean
  /** Failure validating or saving a returned receipt is never a refusal. */
  returned?: boolean
}
type Failure = { code?: unknown; detail?: unknown; controlFailure?: AgentMuxControlFailure | undefined }

function unwritten({ detail, controlFailure }: Failure): boolean {
  return detail !== 'unknown' && controlFailure?.disposition === 'not_applied' && controlFailure.confirmedInputBytes === 0
}

export type EnterRefusal = 'turn-pending' | 'condition-changed'
export type InputFailureOutcome =
  | { phase: 'unknown' }
  | { phase: 'rejected'; enterRefusal?: EnterRefusal }

/** Classify one failed call. A preflight cannot settle an earlier unknown write.
 * Only an original Core refusal can support a new Enter intent. A phase-level
 * byte rejection cannot account for an already written payload. */
export function classifyInputFailure(operation: InputOperation, error: unknown,
  { previous, dispatched = true, returned = false }: FailureContext = {}): InputFailureOutcome {
  if (returned || previous && previous !== 'rejected') return { phase: 'unknown' }
  if (!dispatched) return { phase: 'rejected' }
  if (!error || typeof error !== 'object') return { phase: 'unknown' }
  const failure = error as Failure
  const { code, detail, controlFailure } = failure
  const zero = unwritten(failure)
  if (detail === 'unknown' || controlFailure !== undefined && !zero) return { phase: 'unknown' }
  if (operation === 'prompt' && zero && error instanceof AgentMuxError) {
    if (code === 'AGENT_TURN_END_UNCONFIRMED') return { phase: 'rejected', enterRefusal: 'turn-pending' }
    if (code === 'AGENT_PROMPT_CONDITION_CHANGED') return { phase: 'rejected', enterRefusal: 'condition-changed' }
  }
  // The member broker refuses a delegated question before forwarding it.
  if (zero && code === 'CONTROL_PERMISSION_DENIED' && detail === 'not_applied') return { phase: 'rejected' }
  if (operation !== 'interaction' && zero && (code === 'AGENT_PROMPT_CONDITION_CHANGED' || code === 'AGENT_PROMPT_PREPARATION_FAILED'))
    return { phase: 'rejected' }
  // A generic validation failure cannot settle the Provider queue of an async reply.
  if (operation === 'question') return { phase: 'unknown' }
  if (operation === 'interaction') {
    // Even a validation error or zero bytes at a Provider may follow a durable
    // reservation. Only Core's pre-reservation evidence releases the answer.
    return { phase: code === 'UNKNOWN_AGENT_INTERACTION' && detail === 'interaction_unclaimed' && zero ? 'rejected' : 'unknown' }
  }
  if (code === 'INVALID_CONTROL_REQUEST' || code === 'CONTROL_UNAUTHORIZED' || code === 'CONTROL_FORBIDDEN')
    return { phase: 'rejected' }
  return { phase: code === 'AGENT_PROMPT_IMMEDIATE_UNSUPPORTED' || code === 'INVALID_AGENT_PROMPT' || code === 'AGENT_PROMPT_CANCELLED' ||
    code === 'AGENT_PROMPT_SUBMISSION_BUSY' || code === 'AGENT_TURN_END_UNCONFIRMED' ? 'rejected' : 'unknown' }
}

/** Project a matching receipt. A transport write is not native completion. */
export function interactionReceiptPhase(receipt: AgentMuxInteractionOperationReceipt | null | undefined) {
  if (!receipt || receipt.delivery === 'unknown') return 'unknown'
  if (receipt.delivery === 'saved') return 'saved'
  if (!isWrittenInteractionDelivery(receipt.delivery)) return 'unknown'
  return receipt.nativeCompleted?.source === 'native-hook' && receipt.nativeCompleted.run?.runId === receipt.run.runId
    ? 'completed' : 'submitted'
}

/**
 * Compare observations already matched to the same operation. The reservation
 * precedes dispatch (unknown), then a write, then native completion. An older
 * read must never re-enable a saved answer. A cold client may only have stored
 * the fact of a confirmed write.
 */
export function canAdoptInteractionReceipt(previous: AgentMuxInteractionOperationReceipt | null | undefined,
  next: AgentMuxInteractionOperationReceipt, confirmed = false): boolean {
  const current = interactionReceiptPhase(previous)
  if (current === 'completed') return false
  const phase = interactionReceiptPhase(next)
  if (current === 'submitted' || confirmed) return phase === 'submitted' || phase === 'completed'
  return !previous || phase !== 'saved' || current === 'saved' && !previous.nativeCompleted
}

/** Eligibility for an explicit continuation, never a replacement or a grant.
 * The dispatch owner still checks the live request, Run and authority. */
export function canResumeSavedQuestion(input: AgentMuxAgentInteractionInput, receipt?: AgentMuxInteractionOperationReceipt | null): boolean {
  return receipt?.delivery === 'saved' && !receipt.nativeCompleted && !receipt.goalApproval &&
    !input.externalAction && !receipt.externalAction && input.expectedRequest.kind === 'question' &&
    input.response.kind === 'question' && input.response.outcome === 'answered' &&
    input.response.requestId === input.expectedRequest.id && agentInteractionOperationReceiptMatches(input, receipt)
}
