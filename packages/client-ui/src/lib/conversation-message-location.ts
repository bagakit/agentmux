import type { AgentSessionUserMessageSource } from '@agentmux/core'
import type { AgentConversationRecordSource } from '@agentmux/core/conversation'

/** Each navigation action can reopen the same original independently of its highlight. */
export type ConversationLocateRequest = { readonly sourceKey: string }
/** A loaded record can stay highlighted across several distinct requests to open it. */
export type ConversationRecordLocation = { readonly recordId: string; readonly request?: ConversationLocateRequest | null | undefined }

/** A rendered record's identity, never its text, author, timestamp or unscoped raw id. */
export function conversationMessageSourceKey(sessionId: string | undefined, source: AgentSessionUserMessageSource | AgentConversationRecordSource | undefined): string | undefined {
  if (!sessionId || !source) return undefined
  if (source.kind === 'captured') {
    const recordId = 'recordId' in source ? source.recordId : source.submissionId
    return recordId ? JSON.stringify([sessionId, 'captured', recordId]) : undefined
  }
  return source.providerId && source.nativeSessionId && source.recordId
    ? JSON.stringify([sessionId, 'native', source.providerId, source.nativeSessionId, source.recordId]) : undefined
}
