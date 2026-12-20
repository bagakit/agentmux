import { describeError } from '@agentmux/client-ui/error-presentation'
/** Only explicit Core rejection facts can unlock a write after its RPC was dispatched. */
export function deliveryOutcome(error: unknown, operation: 'prompt' | 'interaction'): 'rejected' | 'unknown' {
  if (!error || typeof error !== 'object') return 'unknown'
  const { code, detail, controlFailure } = error as { code?: unknown; detail?: unknown; controlFailure?: { disposition?: unknown; confirmedInputBytes?: unknown } }
  if (detail === 'unknown') return 'unknown'
  if (operation === 'prompt' && controlFailure !== undefined &&
      (controlFailure?.disposition !== 'not_applied' || controlFailure.confirmedInputBytes !== 0)) return 'unknown'
  // defineAgentProvider rejects an unsupported immediate plan before any input.
  if (operation === 'prompt' && code === 'AGENT_PROMPT_IMMEDIATE_UNSUPPORTED') return 'rejected'
  // This specific Core boundary is read-only preparation before any input in this call.
  // Mobile dispatches a fresh operation once; it never uses this fact to replay an older unknown operation.
  if (operation === 'prompt' && code === 'AGENT_PROMPT_PREPARATION_FAILED'
    && controlFailure?.disposition === 'not_applied' && controlFailure.confirmedInputBytes === 0) return 'rejected'
  // A Prompt can have an accepted payload and a rejected submit phase. A phase-level
  // Native rejection alone does not permit sending the complete Prompt again.
  if (detail === 'not_applied' && operation === 'interaction') return 'rejected'
  // These validations occur before Provider input. STALE_AGENT_SESSION also occurs after
  // admission during receipt settlement. AGENT_INTERACTION_PENDING can appear between
  // payload and submit too; neither proves that the whole Prompt was unapplied.
  const beforeInput = operation === 'prompt'
    ? ['INVALID_AGENT_PROMPT', 'AGENT_PROMPT_CANCELLED', 'AGENT_PROMPT_SUBMISSION_BUSY', 'AGENT_TURN_END_UNCONFIRMED']
    : ['UNKNOWN_AGENT_INTERACTION', 'INVALID_AGENT_INTERACTION_RESPONSE', 'AGENT_INTERACTION_UNSUPPORTED']
  return typeof code === 'string' && [
    ...beforeInput, 'INVALID_CONTROL_REQUEST',
    'CONTROL_UNAUTHORIZED', 'CONTROL_FORBIDDEN'
  ].includes(code) ? 'rejected' : 'unknown'
}

// Only a presentation hint for a known rejection. Diagnostics never authorize a write.
export function unsentPromptSummary(code?: string): string {
  switch (code) {
    case 'AGENT_TURN_END_UNCONFIRMED': return '上轮未确认结束 · 草稿已保留'
    case 'AGENT_PROMPT_PREPARATION_FAILED': return '发送准备失败 · 草稿已保留'
    case 'AGENT_PROMPT_INPUT_UNCONFIRMED': return '对话未核实 · 草稿已保留'
    case 'CONTROL_UNAVAILABLE': return '连接未就绪 · 草稿已保留'
    case 'CONTROL_UNAUTHORIZED':
    case 'CONTROL_FORBIDDEN': return '访问被拒绝 · 草稿已保留'
    default: return '尚未发送 · 草稿已保留'
  }
}

export function errorMessage(error: unknown): string {
  const value = describeError(error)
  return `${value.message}${value.code ? ` [${value.code}]` : ''}${value.detail ? `\n${value.detail}` : ''}`
}
