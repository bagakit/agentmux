import { deriveObjectId } from './object-id.js'
import type { OriginalInputKey } from './agent-input-identity.js'
import { agentPromptLogicalInputId } from './agent-prompt-condition.js'

declare const messageId: unique symbol
export type MessageId = string & { readonly [messageId]: true }

/** Operation IDs are local to their original issuer. Delivery attempts never issue a new message. */
export function issueMessageId(namespace: string, operationId: string): MessageId {
  return deriveObjectId('agentmux-message', JSON.stringify([namespace, operationId])) as MessageId
}

/** Creation already has an original Session and operation, before its Run exists. */
export function initialHumanMessageId(agentSessionId: string, operationId: string): MessageId {
  return issueMessageId(JSON.stringify(['create', agentSessionId]), operationId)
}

export function promptMessageId(key: OriginalInputKey): MessageId {
  const logicalId = agentPromptLogicalInputId(key)
  return key.kind === 'message' ? logicalId as MessageId
    : issueMessageId(JSON.stringify([key.agentSessionId, key.expectedRun.runId]), logicalId)
}
