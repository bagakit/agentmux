import type { AgentTakeoverDeliveryResult } from './agent-takeover.js'

/** Both delivery receipts and their directory rows must carry the original input evidence.
 * A transport receipt alone cannot promote an unconfirmed handoff. */
export function matchesTakeoverInputStatus(handoff: AgentTakeoverDeliveryResult['handoff'],
  status: unknown): status is AgentTakeoverDeliveryResult['inputStatus'] {
  if (handoff === 'not-found') return status === undefined
  if (status === 'admitted' || status === 'terminal-confirmed') return true
  return handoff === 'unconfirmed' && (status === undefined || status === 'waiting' ||
    status === 'stopped' || status === 'not-applied' || status === 'unknown')
}
