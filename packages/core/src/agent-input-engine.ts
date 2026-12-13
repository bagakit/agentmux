import { deliveryKey, sameInputKey, type KeyCodec, type ReceiptFacts } from '@agentmux/message-engine'
import { agentPromptLogicalInputId, type AgentPromptInputKey } from '@agentmux/conversation/records'
import type { AgentInputSubmissionReceipt, AgentInputWaitControl } from './agent-input-wait.js'

/** This boundary is also consumed by client projections. Keep it platform independent. */
export const inputKeys: KeyCodec<AgentPromptInputKey> = {
  parts: key => ({
    scope: key.agentSessionId, producer: key.kind, target: key.expectedRun.runId,
    id: agentPromptLogicalInputId(key),
    ...(key.attemptId === undefined ? {} : { attemptId: key.attemptId })
  }),
  withAttempt: (key, attemptId) => ({ ...key, attemptId })
}

export function sameAgentInputKey(a: AgentPromptInputKey | undefined, b: AgentPromptInputKey): boolean {
  return sameInputKey(inputKeys, a, b)
}

export function agentInputDeliveryKey(control: Pick<AgentInputWaitControl, 'ref' | 'deliveryKey' | 'retry'>): AgentPromptInputKey {
  return deliveryKey(inputKeys, control)
}

type Status = AgentInputSubmissionReceipt['status']
function delivered(status: Status): status is 'admitted' | 'terminal-confirmed' | 'launch-carried' {
  return status === 'admitted' || status === 'terminal-confirmed' || status === 'launch-carried'
}

export function isSettled(status: Status): boolean {
  return delivered(status) || status === 'not-applied'
}

export function receiptFacts(receipt: AgentInputSubmissionReceipt): ReceiptFacts<AgentPromptInputKey> {
  const { key, ref, control, controlPosition, status, persistence } = receipt
  return { key, ref, control, persistence, ...(controlPosition ? { controlPosition } : {}),
    claimed: receipt.admission !== null, effectObserved: receipt.nativeAdoption?.state === 'observed',
    ...(delivered(status) ? { status: 'delivered', outcome: status } : { status }) }
}
