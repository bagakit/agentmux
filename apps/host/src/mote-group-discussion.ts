import { AgentMuxError, MOTE_GROUP_DISCUSSION_SCHEMA, isAgentDeliveryState, isAgentDeliveryTerminal, moteGroupDiscussionBodyDigest, type AgentMuxClient, type MoteGroupCallContext,
  type MoteGroupDiscussion, type MoteGroupDiscussionProgress, type MoteGroupDiscussionOriginRef, type MoteGroupMember, type MoteGroupParamsMap,
  type MoteGroupRemoteThread, type MoteGroupThreadDiscussionClaim, type MoteGroupThreadDiscussionPlan } from '@agentmux/core'
import { routedGroupDiscussionState } from './mote-group-discussion-receipt.js'
import { groupFailure, groupMemberGeneration, groupStableId, type GroupDiscussionRef, type GroupMemberRecord, type MoteGroupStore,
  type RoutedGroupDiscussionRef } from './mote-group-store.js'

type PreparedPeer = { thread: NonNullable<MoteGroupMember['thread']>; runId: string; inputEpoch?: string }
type Input = MoteGroupParamsMap['space.mote.group.discuss']
type Actor = Extract<MoteGroupCallContext['actor'], { kind: 'agent' }>
type ReadMessage = Pick<AgentMuxClient, 'readMessage'>

export function routedGroupDiscussionThreadId(groupId: string, sourceMessageId: string, sender: MoteGroupRemoteThread, recipient: MoteGroupRemoteThread): string {
  const pair = [sender, recipient].map(({ runtimeId, agentSessionId }) => JSON.stringify([runtimeId, agentSessionId])).sort()
  return groupStableId('discussion', groupId, sourceMessageId, ...pair)
}

export function groupDiscussionOriginRef(ref: RoutedGroupDiscussionRef): MoteGroupDiscussionOriginRef {
  const { messageId, operationId, threadId, sourceMessageId, senderMoteId, recipientMoteId, sender, recipient, recipientRunId, bodyDigest } = ref
  return { messageId, operationId, threadId, sourceMessageId, senderMoteId, recipientMoteId, sender, recipient, recipientRunId,
    recipientKeyFingerprint: ref.peerAuthority.fingerprint, bodyDigest }
}

export function createMoteGroupDiscussion(store: MoteGroupStore, client: (hostId: string) => ReadMessage,
  prepare: (groupId: string, moteId: string, generation: string) => Promise<PreparedPeer>, digest: (input: unknown) => string,
  runtimeId?: () => string, readLinked?: (ref: RoutedGroupDiscussionRef) => Promise<'queued' | 'unconfirmed'>) {
  function summary(ref: GroupDiscussionRef, state: MoteGroupDiscussion['state'] = 'unconfirmed'): MoteGroupDiscussion {
    const { messageId, sourceMessageId, senderMoteId, recipientMoteId } = ref
    return { messageId, sourceMessageId, senderMoteId, recipientMoteId, state }
  }

  async function read(ref: GroupDiscussionRef, observeLinked = true): Promise<MoteGroupDiscussion> {
    const { groupId, messageId, sourceMessageId, senderMoteId, recipientMoteId } = ref
    if ('sender' in ref) {
      if (ref.sender.runtimeId !== runtimeId?.()) return summary(ref, observeLinked ? await readLinked?.(ref) : undefined)
      const original = await client('local').readMessage({ messageId })
      const state = routedGroupDiscussionState(original, { ...groupDiscussionOriginRef(ref), groupId })
      if (state === 'unconfirmed' && observeLinked) return summary(ref, await readLinked?.(ref).catch(() => 'unconfirmed' as const))
      return summary(ref, state)
    }
    const original = await client(ref.hostId).readMessage({ messageId })
    if (!original) return summary(ref)
    const envelope = original.envelope, application = envelope.application
    const data = application?.data
    const match = envelope.messageId === messageId && envelope.threadId === ref.threadId &&
      envelope.senderSessionId === ref.senderThreadId && envelope.recipientSessionId === ref.recipientThreadId &&
      envelope.correlationId === sourceMessageId && application?.schema === MOTE_GROUP_DISCUSSION_SCHEMA &&
      data !== null && typeof data === 'object' && !Array.isArray(data) && data.groupId === groupId &&
      data.messageId === sourceMessageId && data.senderMoteId === senderMoteId && data.recipientMoteId === recipientMoteId
    if (!match) return summary(ref)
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
      const prior = await read(ref, false)
      if (prior.state !== 'unconfirmed') {
        await context.assertCurrent()
        return prior
      }
      if ('sender' in ref && !await store.discussionMembershipCurrent(ref, runtimeId?.())) {
        const original = await read(ref)
        await context.assertCurrent()
        if (original.state !== 'unconfirmed') return original
        return groupFailure('The original Group Threads are no longer authorized to continue this discussion.', 'CONTROL_PERMISSION_DENIED')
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
        const observerAuthority = recipient.remoteAuthority, scope = observerAuthority?.scope
        const peerAuthority = scope?.kind === 'mote-group-member' ? scope.adoptedRoute.hops.at(-1)?.target : undefined
        if (hostId !== 'local' || !groupRuntimeId || !observerAuthority || !peerAuthority || peerAuthority.runtimeId !== thread.runtimeId)
          return groupFailure('The original Group peer Base or sending Thread is unconfirmed.', 'CONTROL_PERMISSION_DENIED')
        const source = { runtimeId: groupRuntimeId, agentSessionId: actor.agentSessionId }
        proposed = { ...common, sender: source, recipient: thread, operationId: messageOperationId, recipientRunId: runId, peerAuthority, observerAuthority,
          bodyDigest: moteGroupDiscussionBodyDigest(body),
          threadId: routedGroupDiscussionThreadId(groupId, sourceMessageId, source, thread) }
      } else {
        if (thread.hostId !== hostId) return groupFailure('The original Group peer host is unconfirmed.', 'CONTROL_PERMISSION_DENIED')
        proposed = { ...common, senderThreadId: actor.agentSessionId, recipientThreadId: thread.agentSessionId, hostId,
          threadId: groupStableId('discussion', groupId, sourceMessageId, hostId, ...[actor.agentSessionId, thread.agentSessionId].sort()) }
      }
      await context.assertCurrent()
      ref = (await store.claimDiscussion(proposed, hash, groupRuntimeId)).reference
    }
    const target = ref
    const routed = 'recipient' in target
    try {
      await context.sendPeer({
        target: routed ? { kind: 'agent-session', agentSessionId: target.recipient.agentSessionId }
          : { kind: 'agent-session', hostId: target.hostId, agentSessionId: target.recipientThreadId },
        ...(routed ? { expectedRecipientRuntimeId: target.recipient.runtimeId, expectedRun: { runId: target.recipientRunId } } : {}),
        text: body, operationId: routed ? target.operationId : messageOperationId, messageId,
        threadId: target.threadId, correlationId: sourceMessageId,
        ...(target.recipientInputEpoch === undefined ? {} : { recipientInputEpoch: target.recipientInputEpoch }),
        application: { schema: MOTE_GROUP_DISCUSSION_SCHEMA, data: { groupId, messageId: sourceMessageId, senderMoteId, recipientMoteId } }
      }, () => assertMembership(target), routed ? target.peerAuthority : undefined)
    } catch (error) {
      if (routed && error instanceof AgentMuxError && error.code === 'CONTROL_PERMISSION_DENIED') {
        const prior = await read(target)
        await context.assertCurrent()
        if (prior.state !== 'unconfirmed') return prior
      }
      throw error
    }
    return read(target)
  }

  async function claimLinked(input: MoteGroupThreadDiscussionClaim, actor: Actor, context: MoteGroupCallContext,
    author: GroupMemberRecord): Promise<MoteGroupThreadDiscussionPlan> {
    const groupRuntimeId = runtimeId?.(), senderAuthority = author.remoteAuthority
    if (!groupRuntimeId || !actor.remote || senderAuthority?.scope.kind !== 'mote-group-member')
      return groupFailure('A linked discussion requires the original sending Thread and Group.', 'CONTROL_PERMISSION_DENIED')
    const { groupId, messageId: sourceMessageId, recipientMoteId, operationId: requestId, bodyDigest } = input
    const senderMoteId = author.member.moteId, messageId = groupStableId('peer', groupId, requestId)
    const sender = { runtimeId: actor.remote.source.runtimeId, agentSessionId: actor.agentSessionId }
    const senderGeneration = actor.remote.member.generation
    const hash = digest({ input, sender })
    let ref = await store.discussionRef(messageId, hash)
    if (!ref) {
      if (senderMoteId === recipientMoteId || author.member.state !== 'active' || groupMemberGeneration(author) !== senderGeneration)
        return groupFailure('Select another current member of the original Group.', 'CONTROL_PERMISSION_DENIED')
      await store.messageById(groupId, sourceMessageId)
      const peer = await store.member(groupId, recipientMoteId)
      if (peer.member.state !== 'active') return groupFailure('Select another current member of the original Group.', 'CONTROL_PERMISSION_DENIED')
      const recipientGeneration = groupMemberGeneration(peer)
      const { thread, runId, inputEpoch } = await prepare(groupId, recipientMoteId, recipientGeneration)
      const peerScope = peer.remoteAuthority?.scope
      const peerAuthority = 'runtimeId' in thread ? (peerScope?.kind === 'mote-group-member' ? peerScope.adoptedRoute.hops.at(-1)?.target : undefined)
        : thread.hostId === 'local' ? senderAuthority.coordinator : undefined
      const recipient = { runtimeId: 'runtimeId' in thread ? thread.runtimeId : groupRuntimeId, agentSessionId: thread.agentSessionId }
      if (peerAuthority?.runtimeId !== recipient.runtimeId)
        return groupFailure('The exact original peer Base is unconfirmed.', 'MOTE_GROUP_MEMBER_UNCONFIRMED')
      ref = { groupId, messageId, sourceMessageId, senderMoteId, recipientMoteId, senderGeneration, recipientGeneration, sender, recipient,
        operationId: groupStableId('peer-operation', groupId, requestId), recipientRunId: runId, peerAuthority, observerAuthority: senderAuthority, bodyDigest,
        threadId: routedGroupDiscussionThreadId(groupId, sourceMessageId, sender, recipient),
        ...(inputEpoch === undefined ? {} : { recipientInputEpoch: inputEpoch }) }
    }
    await context.assertCurrent()
    const admitted = await store.claimDiscussion(ref, hash, groupRuntimeId)
    const retained = admitted.reference
    if (!('sender' in retained)) return groupFailure('The retained discussion does not belong to this linked Thread.', 'CONTROL_PERMISSION_DENIED')
    return { admitNew: admitted.admitNew && retained.senderGeneration === senderGeneration, messageId: retained.messageId,
      operationId: retained.operationId, threadId: retained.threadId, sourceMessageId: retained.sourceMessageId, senderMoteId: retained.senderMoteId,
      recipientMoteId: retained.recipientMoteId, recipient: { agentSessionId: retained.recipient.agentSessionId, authority: retained.peerAuthority,
        expectedRun: { runId: retained.recipientRunId }, ...(retained.recipientInputEpoch === undefined ? {} : { inputEpoch: retained.recipientInputEpoch }) } }
  }

  async function project(messageIds: readonly string[], stored: boolean): Promise<MoteGroupDiscussionProgress[]> {
    const refs = await store.discussionRefs(messageIds)
    const results = await Promise.all(refs.map(async ({ reference, sequence }) => {
      const receipt = stored && !('sender' in reference) ? summary(reference)
        : await read(reference, !stored).catch(() => summary(reference))
      const { state } = receipt
      const canAdvance = 'sender' in reference ? state === 'unconfirmed'
        : !isAgentDeliveryState(state) || !isAgentDeliveryTerminal(state)
      return { ...receipt, sequence, canAdvance }
    }))
    return results.filter((result, index) => {
      const original = refs[index]!.reference
      return result.state !== 'unconfirmed' || !('sender' in original) || original.sender.runtimeId !== runtimeId?.()
    })
  }
  return { discuss, claimLinked, project }
}
