import { MOTE_GROUP_DISCUSSION_SCHEMA, type AgentMuxClient, type MoteGroupCallContext, type MoteGroupDiscussion,
  type MoteGroupMember, type MoteGroupParamsMap, type MoteGroupRemoteThread } from '@agentmux/core'
import { groupFailure, groupMemberGeneration, groupStableId, type GroupDiscussionRef, type MoteGroupStore } from './mote-group-store.js'

type PreparedPeer = { thread: NonNullable<MoteGroupMember['thread']>; runId: string; inputEpoch?: string }
type Input = MoteGroupParamsMap['space.mote.group.discuss']
type Actor = Extract<MoteGroupCallContext['actor'], { kind: 'agent' }>
type ReadMessage = Pick<AgentMuxClient, 'readMessage'>

export function routedGroupDiscussionThreadId(groupId: string, sourceMessageId: string, sender: MoteGroupRemoteThread, recipient: MoteGroupRemoteThread): string {
  const pair = [sender, recipient].map(({ runtimeId, agentSessionId }) => JSON.stringify([runtimeId, agentSessionId])).sort()
  return groupStableId('discussion', groupId, sourceMessageId, ...pair)
}

export function createMoteGroupDiscussion(store: MoteGroupStore, client: (hostId: string) => ReadMessage,
  prepare: (groupId: string, moteId: string, generation: string) => Promise<PreparedPeer>, digest: (input: unknown) => string,
  runtimeId?: () => string) {
  function summary(ref: GroupDiscussionRef, state: MoteGroupDiscussion['state'] = 'unconfirmed'): MoteGroupDiscussion {
    const { messageId, sourceMessageId, senderMoteId, recipientMoteId } = ref
    return { messageId, sourceMessageId, senderMoteId, recipientMoteId, state }
  }

  async function read(ref: GroupDiscussionRef): Promise<MoteGroupDiscussion> {
    const { groupId, messageId, sourceMessageId, senderMoteId, recipientMoteId } = ref
    const routed = 'sender' in ref
    if (routed && ref.sender.runtimeId !== runtimeId?.()) return summary(ref)
    const original = await client(routed ? 'local' : ref.hostId).readMessage({ messageId })
    if (!original) return summary(ref)
    const envelope = original.envelope, application = envelope.application
    const data = application?.data
    const match = envelope.messageId === messageId && envelope.threadId === ref.threadId &&
      envelope.senderSessionId === (routed ? ref.sender.agentSessionId : ref.senderThreadId) &&
      envelope.recipientSessionId === (routed ? ref.recipient.agentSessionId : ref.recipientThreadId) &&
      envelope.correlationId === sourceMessageId && application?.schema === MOTE_GROUP_DISCUSSION_SCHEMA &&
      data !== null && typeof data === 'object' && !Array.isArray(data) && data.groupId === groupId &&
      data.messageId === sourceMessageId && data.senderMoteId === senderMoteId && data.recipientMoteId === recipientMoteId
    if (!match) return summary(ref)
    if (routed) {
      // The sender's journal verifies the receiver's signature against this original outbox packet.
      const receipt = original.peerInbox
      return envelope.senderRuntimeId === ref.sender.runtimeId && envelope.recipientRuntimeId === ref.recipient.runtimeId &&
        envelope.recipientRunId === ref.recipientRunId && envelope.operationId === ref.operationId && original.deliveryMode === 'outbox' &&
        receipt?.runtimeId === ref.recipient.runtimeId && receipt.keyFingerprint === ref.peerAuthority.fingerprint &&
        receipt.messageId === ref.messageId && receipt.operationId === ref.operationId
        ? summary(ref, 'queued') : summary(ref)
    }
    const state = original.delivery.state === 'queued' && original.notification?.state === 'submitted'
      ? 'notified' : original.delivery.state
    return summary(ref, state)
  }

  async function discuss(input: Input, actor: Actor, context: MoteGroupCallContext): Promise<MoteGroupDiscussion> {
    const { groupId, messageId: sourceMessageId, recipientMoteId, operationId, body } = input
    const hostId = actor.hostId
    if (!hostId) return groupFailure('Group discussion requires its original peer route.', 'CONTROL_PERMISSION_DENIED')
    const sender = await store.memberForThread(groupId, { hostId, agentSessionId: actor.agentSessionId })
    const senderMoteId = sender.member.moteId
    const messageId = groupStableId('peer', groupId, operationId)
    const hash = digest({ input, sender: [hostId, actor.agentSessionId] })
    let ref = await store.discussionRef(messageId, hash)
    if (ref) {
      const prior = await read(ref)
      if (prior.state !== 'unconfirmed') {
        await context.assertCurrent()
        return prior
      }
    }
    if (!context.sendPeer) return groupFailure('The original A2A owner is unavailable.', 'CONTROL_UNAVAILABLE')
    const assertMembership = (reference: GroupDiscussionRef) => store.assertDiscussionMembership(reference, 'sender' in reference ? runtimeId?.() : undefined)
    const messageOperationId = groupStableId('peer-operation', groupId, operationId)
    if (!ref) {
      if (senderMoteId === recipientMoteId || sender.member.state !== 'active')
        return groupFailure('Select another active member of your original Group.', 'CONTROL_PERMISSION_DENIED')
      await store.messageById(groupId, sourceMessageId)
      const recipient = await store.member(groupId, recipientMoteId)
      if (recipient.member.state !== 'active') return groupFailure('Select another active member of your original Group.', 'CONTROL_PERMISSION_DENIED')
      if (!recipient.member.reference && recipient.member.target.expectedResource.hostId !== hostId)
        return groupFailure('The original Group peer host is unconfirmed.', 'CONTROL_PERMISSION_DENIED')
      const senderGeneration = groupMemberGeneration(sender), recipientGeneration = groupMemberGeneration(recipient)
      const { thread, runId, inputEpoch } = await prepare(groupId, recipientMoteId, recipientGeneration)
      const common = { groupId, messageId, sourceMessageId, senderMoteId, recipientMoteId, senderGeneration, recipientGeneration,
        ...(inputEpoch === undefined ? {} : { recipientInputEpoch: inputEpoch }) }
      let proposed: GroupDiscussionRef
      let groupRuntimeId: string | undefined
      if ('runtimeId' in thread) {
        groupRuntimeId = runtimeId?.()
        const scope = recipient.remoteAuthority?.scope, peerAuthority = scope?.kind === 'mote-group-member' ? scope.adoptedRoute.hops.at(-1)?.target : undefined
        if (hostId !== 'local' || !groupRuntimeId || !peerAuthority || peerAuthority.runtimeId !== thread.runtimeId)
          return groupFailure('The original Group peer Base or sending Thread is unconfirmed.', 'CONTROL_PERMISSION_DENIED')
        const source = { runtimeId: groupRuntimeId, agentSessionId: actor.agentSessionId }
        proposed = { ...common, sender: source, recipient: thread, operationId: messageOperationId, recipientRunId: runId, peerAuthority,
          threadId: routedGroupDiscussionThreadId(groupId, sourceMessageId, source, thread) }
      } else {
        if (thread.hostId !== hostId) return groupFailure('The original Group peer host is unconfirmed.', 'CONTROL_PERMISSION_DENIED')
        proposed = { ...common, senderThreadId: actor.agentSessionId, recipientThreadId: thread.agentSessionId, hostId,
          threadId: groupStableId('discussion', groupId, sourceMessageId, hostId, ...[actor.agentSessionId, thread.agentSessionId].sort()) }
      }
      await context.assertCurrent()
      ref = await store.claimDiscussion(proposed, hash, groupRuntimeId)
    }
    const target = ref
    const routed = 'recipient' in target
    await context.sendPeer({
      target: routed ? { kind: 'agent-session', agentSessionId: target.recipient.agentSessionId }
        : { kind: 'agent-session', hostId: target.hostId, agentSessionId: target.recipientThreadId },
      ...(routed ? { expectedRecipientRuntimeId: target.recipient.runtimeId, expectedRun: { runId: target.recipientRunId } } : {}),
      text: body, operationId: routed ? target.operationId : messageOperationId, messageId,
      threadId: target.threadId, correlationId: sourceMessageId,
      ...(target.recipientInputEpoch === undefined ? {} : { recipientInputEpoch: target.recipientInputEpoch }),
      application: { schema: MOTE_GROUP_DISCUSSION_SCHEMA, data: { groupId, messageId: sourceMessageId, senderMoteId, recipientMoteId } }
    }, () => assertMembership(target), routed ? target.peerAuthority : undefined)
    return read(target)
  }

  async function project(messageIds: readonly string[], stored: boolean): Promise<MoteGroupDiscussion[]> {
    const refs = await store.discussionRefs(messageIds)
    const results = await Promise.all(refs.map(async ref => {
      if (stored && !('sender' in ref)) return summary(ref)
      try { return await read(ref) }
      catch { return summary(ref) }
    }))
    return results.filter((result, index) => result.state !== 'unconfirmed' || !('sender' in refs[index]!))
  }
  return { discuss, project }
}
