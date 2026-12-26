import { permissionCommandParameters } from '@agentmux/providers/permission-input'
import { dequal } from 'dequal'
import type { AgentMuxAgentInteractionInput } from "./client-contract.js";
import type { AgentMuxInteractionOperationReceipt, AgentMuxInteractionRequest, AgentMuxPendingInteraction, AgentMuxPermissionRequest } from './types.js'

// Display projections never replace toolInput on the request or its response target.
export function agentPermissionDisplayInput(request: AgentMuxPermissionRequest) {
  if (!request.toolInput || !request.toolDescription || request.evidence.source !== 'native-hook') return undefined
  try {
    const original: unknown = JSON.parse(request.toolInput)
    if (!original || typeof original !== 'object' || !('command' in original) || typeof original.command !== 'string' ||
        !original.command.trim() || /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(original.command) ||
        !('description' in original) || original.description !== request.toolDescription ||
        JSON.stringify(original) !== request.toolInput) return undefined
    if (request.toolInputShape === 'command-and-description') {
      return Object.keys(original).length === 2 ? { command: original.command, elevated: false, parameters: {} } : undefined
    }
    const extra = permissionCommandParameters(request.toolName, original)
    if (extra) return { command: original.command, ...extra }
  } catch { /* Keep the original input visible when it cannot be projected losslessly. */ }
  return undefined
}

/** A command alone may stand in for the input only when no other parameters are present. */
export function agentPermissionDisplayCommand(request: AgentMuxPermissionRequest): string | undefined {
  return request.toolInputShape === 'command-and-description' ? agentPermissionDisplayInput(request)?.command : undefined
}

/** Dispatch observations and optional display text cannot change the original reply target. */
export function agentInteractionRequestTarget(request: AgentMuxInteractionRequest): AgentMuxInteractionRequest {
  const { responseUnavailableReason: _reason, ...target } = request
  if (target.kind !== 'permission') return target
  const { toolDescription: _description, toolInputShape: _shape, ...permission } = target
  if (!permission.permissionHook) return permission
  const { response: _response, closed: _closed, nativeTurnEnded: _ended, ...hook } = permission.permissionHook
  return { ...permission, permissionHook: hook }
}

/** Compare the original semantic request, independently of mutable dispatch observations. */
export function agentInteractionRequestsMatch(left: AgentMuxInteractionRequest, right: AgentMuxInteractionRequest): boolean {
  return dequal(agentInteractionRequestTarget(left), agentInteractionRequestTarget(right))
}

export function agentInteractionResponsesMatch(left: AgentMuxAgentInteractionInput['response'], right: AgentMuxAgentInteractionInput['response']): boolean {
  return dequal(left, right)
}

/** Match one original response intent; JSON property order and mutable Hook observations are not identity. */
export function agentInteractionOperationReceiptMatches(input: AgentMuxAgentInteractionInput, receipt: AgentMuxInteractionOperationReceipt): boolean {
  return receipt.agentSessionId === input.agentSessionId && receipt.operationId === input.operationId &&
    receipt.run.runId === input.expectedRun.runId &&
    agentInteractionRequestsMatch(receipt.expectedRequest, input.expectedRequest) &&
    agentInteractionResponsesMatch(receipt.response, input.response)
}

/** The original Hook owner correlated completion to this request's native invocation. */
function hasNativeCompletion(pending: AgentMuxPendingInteraction): boolean {
  return pending.nativeCompleted?.source === 'native-hook' &&
    pending.request.evidence.source === 'native-hook' && Boolean(pending.request.nativeToolCallId) &&
    Boolean(pending.request.evidence.run?.runId) &&
    pending.nativeCompleted.run?.runId === pending.request.evidence.run?.runId
}

/** An unanswered callback handed back to the native reviewer is still an input boundary.
 * It does not tell us whether the reviewer is still waiting or has already continued. */
export function agentInteractionHandedToTerminal(request: AgentMuxInteractionRequest): boolean {
  const hook = request.kind === 'permission' ? request.permissionHook : undefined
  if (hook?.closed !== 'abstained' || hook.nativeTurnEnded) return false
  const response = hook.response
  return !response || response.delivery === 'connection-written' && response.value.decision.outcome === 'cancelled'
}

/** Attention only. Never use this projection to release input or settle a receipt. */
export function agentInteractionAwaitsAnswer(request: AgentMuxInteractionRequest | undefined): boolean {
  return request !== undefined && !agentInteractionHandedToTerminal(request)
}

export function agentInteractionObservation(request: AgentMuxInteractionRequest | undefined) {
  const awaitingRequest = agentInteractionAwaitsAnswer(request)
  return { awaitingRequest, terminalReviewPending: request !== undefined && !awaitingRequest }
}

/** Prefer an open callback, then another unanswered request, then a retained terminal review. */
export function agentInteractionActiveRequest(pending: AgentMuxPendingInteraction | undefined): AgentMuxInteractionRequest | undefined {
  if (!pending) return undefined
  const requests = [pending.request, ...(pending.additionalRequests ?? [])].filter(request => {
    if (request === pending.request && hasNativeCompletion(pending)) return false
    const hook = request.kind === 'permission' ? request.permissionHook : undefined
    return !hook?.nativeTurnEnded && !(hook?.closed === 'decision-returned' && hook.response?.delivery === 'connection-written')
  })
  return requests.find(request => request.kind === 'permission' && request.permissionHook &&
    !request.permissionHook.closed && !request.permissionHook.response && !request.responseUnavailableReason) ??
    requests.find(agentInteractionAwaitsAnswer) ?? requests[0]
}

/** Explain the original request reply route; terminal presentation never grants a typed target. */
export function agentInteractionResponseUnavailableReason(pending: AgentMuxPendingInteraction): string | undefined {
  const request = agentInteractionActiveRequest(pending)
  if (!request) {
    if (!hasNativeCompletion(pending)) return undefined
    if (pending.response?.acknowledged) return 'The original typed response was acknowledged and the original native request completed; settlement is pending.'
    return pending.response ? 'The original native request has ended. Its earlier typed response has not been settled.'
      : 'The original native request has ended.'
  }
  if (request.kind === 'permission' && request.permissionHook) {
    const hook = request.permissionHook
    if (hook.closed === 'abstained' && hook.response?.delivery === 'saved') return 'The choice was saved but was not dispatched. No permission decision was returned; continue in the original terminal.'
    if (hook.response?.value.decision.outcome === 'cancelled') return hook.response.delivery === 'connection-written'
      ? 'No permission decision was returned to the original Hook connection. Continue in the original terminal; no approval or denial is confirmed.'
      : 'The request to abstain is saved or its delivery is unknown. Continue in the original terminal; it will not be replayed.'
    if (hook.response) return hook.response.delivery === 'connection-written'
      ? 'The decision was returned to the original Hook connection. Native adoption and tool completion are not yet confirmed; it will not be resent.'
      : 'The original Hook decision is saved or its delivery is unknown; it will not be replayed on another callback.'
    if (hook.closed || request.responseUnavailableReason) return request.responseUnavailableReason ??
      'AgentMux returned no decision. Use the original terminal to check whether the request still needs an answer.'
    return undefined
  }
  // Only the primary request owns the stored input and completion receipts.
  if (request !== pending.request) return request.responseUnavailableReason ?? 'Check the current request in the original terminal. Earlier receipts belong to a different request.'
  if (pending.response?.acknowledged) return 'The typed response was acknowledged. Waiting for the exact native request to complete; input will not be resent.'
  if (pending.nativeInput) return pending.nativeInput.delivery === 'accepted'
    ? 'Native input was accepted. Whether this request is still pending is unconfirmed.'
    : 'Native input delivery is unknown. Check the terminal before answering; input will not be resent.'
  if (pending.additionalRequests?.length) return 'More than one native request is outstanding. Use the terminal until the current request is confirmed.'
  if (pending.response) return 'The original typed response receipt is unconfirmed. Reconcile its exact response; automatic input is paused.'
  return request.evidence.source === 'acp' || request.evidence.source === 'native-rpc' ? request.responseUnavailableReason : request.responseUnavailableReason ??
    'This request has no addressable reply channel. Answer it in the original terminal.'
}

/** The native Hook owner has correlated this completion to the active invocation. */
export function agentInteractionResponseSettled(pending: AgentMuxPendingInteraction): boolean {
  return pending.response?.acknowledged === true && hasNativeCompletion(pending)
}
