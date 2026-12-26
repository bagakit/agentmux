import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import type { AgentCapabilities } from './types.js'

function invalid(): never {
  throw new AgentMuxError('The original Host returned invalid Agent capabilities.', 'CONTROL_PROTOCOL_ERROR')
}

function record(value: unknown, fields: readonly string[]): Record<string, unknown> {
  return rpcRecord(value, fields, 'CONTROL_PROTOCOL_ERROR')
}

export function validateAgentPromptExecutionCapability(value: unknown): void {
  if (value === undefined) return
  const { immediate } = record(value, ['immediate'])
  if (immediate !== 'terminal-submit' && immediate !== 'interrupt-before-input') invalid()
}

/** One wire contract for the original Host's catalogue, native index, and running Session. */
export function parseAgentCapabilities(value: unknown): AgentCapabilities {
  const capabilities = record(value, ['terminal', 'timeline', 'permission', 'providerResume', 'turnOutcomes',
    'nativeInterruption', 'providerFork', 'replyCorrelation', 'asyncQuestionReply', 'followUpPrompts',
    'promptExecution', 'nativeConversationInput', 'usage'])
  if (capabilities.terminal !== true || typeof capabilities.providerResume !== 'boolean' ||
    !['unavailable', 'complete-events', 'streaming'].includes(capabilities.timeline as string) ||
    !['none', 'observe', 'respond'].includes(capabilities.permission as string) ||
    !['none', 'native-turn-id', 'acp-turn-id'].includes(capabilities.replyCorrelation as string)) invalid()
  validateAgentPromptExecutionCapability(capabilities.promptExecution)

  if (capabilities.turnOutcomes !== undefined) {
    const { observation, history } = record(capabilities.turnOutcomes, ['observation', 'history'])
    for (const categories of [observation, history]) {
      if (categories === undefined) continue
      if (!Array.isArray(categories) || new Set(categories).size !== categories.length) invalid()
      for (const category of categories) if (!['completed', 'failed', 'interrupted'].includes(category)) invalid()
    }
  }
  if (capabilities.nativeConversationInput !== undefined) {
    const { managedRuns, images, interactionQueue, idleQueue } = record(capabilities.nativeConversationInput, ['managedRuns', 'images', 'interactionQueue', 'idleQueue'])
    if (managedRuns !== true || images !== undefined && images !== true ||
      interactionQueue !== undefined && interactionQueue !== true && interactionQueue !== 'managed' ||
      idleQueue !== undefined && typeof idleQueue !== 'boolean') invalid()
  }
  if (capabilities.nativeInterruption !== undefined && capabilities.nativeInterruption !== true ||
    capabilities.asyncQuestionReply !== undefined && capabilities.asyncQuestionReply !== 'native-input' ||
    capabilities.followUpPrompts !== undefined && capabilities.followUpPrompts !== 'assistant-reply') invalid()
  if (capabilities.providerFork !== undefined && record(capabilities.providerFork, ['current']).current !== true) invalid()
  if (capabilities.usage !== undefined) {
    const { kind, transcriptFormat } = record(capabilities.usage, ['kind', 'transcriptFormat'])
    if (kind !== 'native-transcript' || typeof transcriptFormat !== 'string') invalid()
  }
  return capabilities as AgentCapabilities
}
