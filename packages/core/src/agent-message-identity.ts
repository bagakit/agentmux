import { deriveObjectId } from './object-id.js'
import { agentPromptLogicalInputId, type AgentPromptInputKey } from './agent-prompt-condition.js'

/** Operation IDs are local to their original issuer. Delivery attempts never issue a new message. */
export function issueMessageId(namespace: string, operationId: string): string {
  return deriveObjectId('agentmux-message', JSON.stringify([namespace, operationId]))
}

export function promptMessageId(key: AgentPromptInputKey): string {
  const logicalId = agentPromptLogicalInputId(key)
  return key.kind === 'message' ? logicalId
    : issueMessageId(JSON.stringify([key.agentSessionId, key.expectedRun.runId]), logicalId)
}
