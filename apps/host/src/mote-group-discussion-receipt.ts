import { MOTE_GROUP_DISCUSSION_SCHEMA, moteGroupDiscussionBodyDigest, type DurableAgentMuxMessage,
  type MoteGroupDiscussionOriginRef } from '@agentmux/core'

export function routedGroupDiscussionState(original: Pick<DurableAgentMuxMessage, 'envelope' | 'deliveryMode' | 'peerInbox' | 'transport'> | null,
  expected: MoteGroupDiscussionOriginRef & { groupId: string }, originalLocalFingerprint?: string): 'queued' | 'unconfirmed' {
  if (!original) return 'unconfirmed'
  const { envelope, peerInbox } = original
  const application = envelope.application, data = application?.data
  const { groupId, messageId, operationId, threadId, sourceMessageId, sender, recipient, recipientRunId, recipientKeyFingerprint } = expected
  const matches = envelope.messageId === messageId && envelope.operationId === operationId && envelope.threadId === threadId &&
    envelope.correlationId === sourceMessageId && envelope.senderSessionId === sender.agentSessionId &&
    envelope.recipientSessionId === recipient.agentSessionId && envelope.recipientRunId === recipientRunId &&
    application?.schema === MOTE_GROUP_DISCUSSION_SCHEMA && data !== null && typeof data === 'object' && !Array.isArray(data) &&
    data.groupId === groupId && data.messageId === sourceMessageId && data.senderMoteId === expected.senderMoteId &&
    data.recipientMoteId === expected.recipientMoteId && moteGroupDiscussionBodyDigest(envelope.body) === expected.bodyDigest
  if (!matches) return 'unconfirmed'
  if (sender.runtimeId === recipient.runtimeId) {
    return original.deliveryMode === 'reference' && envelope.senderRuntimeId === undefined && envelope.recipientRuntimeId === undefined &&
      originalLocalFingerprint === recipientKeyFingerprint ? 'queued' : 'unconfirmed'
  }
  if (original.deliveryMode === 'reference' && original.transport?.state === 'received' && original.transport.targetRuntimeId === recipient.runtimeId &&
      envelope.senderRuntimeId === sender.runtimeId && envelope.recipientRuntimeId === recipient.runtimeId && originalLocalFingerprint === recipientKeyFingerprint)
    return 'queued'
  // Core has already verified the receiver's signature against this original Outbox packet.
  return original.deliveryMode === 'outbox' && envelope.senderRuntimeId === sender.runtimeId && envelope.recipientRuntimeId === recipient.runtimeId &&
    peerInbox?.runtimeId === recipient.runtimeId && peerInbox.keyFingerprint === recipientKeyFingerprint &&
    peerInbox.messageId === messageId && peerInbox.operationId === operationId ? 'queued' : 'unconfirmed'
}
