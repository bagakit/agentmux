import { MOTE_GROUP_DISCUSSION_SCHEMA, type AgentMuxClient, type MoteGroupCallContext, type MoteGroupDiscussion,
  type MoteGroupParamsMap } from '@agentmux/core'
import { groupFailure, groupMemberGeneration, groupStableId, type GroupDiscussionRef, type MoteGroupStore } from './mote-group-store.js'

type Thread = { hostId: string; agentSessionId: string }
type Input = MoteGroupParamsMap['space.mote.group.discuss']
type Actor = Extract<MoteGroupCallContext['actor'], { kind: 'agent' }>
type ReadMessage = Pick<AgentMuxClient, 'readMessage'>

export function createMoteGroupDiscussion(store: MoteGroupStore, client: (hostId: string) => ReadMessage,
  prepare: (groupId: string, moteId: string, generation: string) => Promise<Thread>,
  recipientEpoch: (thread: Thread) => Promise<string | undefined>, digest: (input: unknown) => string) {
  function summary(ref: GroupDiscussionRef, state: MoteGroupDiscussion['state'] = 'unconfirmed'): MoteGroupDiscussion {
    const { messageId, sourceMessageId, senderMoteId, recipientMoteId } = ref
    return { messageId, sourceMessageId, senderMoteId, recipientMoteId, state }
  }

  async function read(ref: GroupDiscussionRef): Promise<MoteGroupDiscussion> {
    const { groupId, messageId, sourceMessageId, senderMoteId, recipientMoteId } = ref
    const original = await client(ref.hostId).readMessage({ messageId })
    const envelope = original?.envelope
    const application = envelope?.application
    const data = application?.data
    const match = envelope?.messageId === messageId && envelope.threadId === ref.threadId &&
      envelope.senderSessionId === ref.senderThreadId && envelope.recipientSessionId === ref.recipientThreadId &&
      envelope.correlationId === sourceMessageId && application?.schema === MOTE_GROUP_DISCUSSION_SCHEMA &&
      data !== null && typeof data === 'object' && !Array.isArray(data) && data.groupId === groupId &&
      data.messageId === sourceMessageId && data.senderMoteId === senderMoteId && data.recipientMoteId === recipientMoteId
    const state = !original || !match ? 'unconfirmed' : original.delivery.state === 'queued' && original.notification?.state === 'submitted'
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
    const assertMembership = async (reference: GroupDiscussionRef) => {
      const [from, to] = await Promise.all([store.member(groupId, senderMoteId), store.member(groupId, recipientMoteId)])
      if (from.member.reference || to.member.reference || from.member.state !== 'active' || to.member.state !== 'active' ||
          groupMemberGeneration(from) !== reference.senderGeneration || groupMemberGeneration(to) !== reference.recipientGeneration ||
          from.member.thread?.hostId !== reference.hostId || from.member.thread.agentSessionId !== reference.senderThreadId ||
          to.member.thread?.hostId !== reference.hostId || to.member.thread.agentSessionId !== reference.recipientThreadId)
        return groupFailure('The original Group Threads are no longer authorized to continue this discussion.', 'CONTROL_PERMISSION_DENIED')
    }
    if (!ref) {
      if (senderMoteId === recipientMoteId || sender.member.state !== 'active')
        return groupFailure('Select another active member of your original Group.', 'CONTROL_PERMISSION_DENIED')
      await store.messageById(groupId, sourceMessageId)
      const recipient = await store.member(groupId, recipientMoteId)
      if (recipient.member.state !== 'active' || recipient.member.reference || recipient.member.target.expectedResource.hostId !== hostId)
        return groupFailure('Group discussion requires an active Thread on the same original Core.', 'CONTROL_PERMISSION_DENIED')
      const senderGeneration = groupMemberGeneration(sender), recipientGeneration = groupMemberGeneration(recipient)
      const target = await prepare(groupId, recipientMoteId, recipientGeneration)
      const epoch = await recipientEpoch(target)
      const threadId = groupStableId('discussion', groupId, sourceMessageId, hostId, ...[actor.agentSessionId, target.agentSessionId].sort())
      const proposed = { groupId, messageId, sourceMessageId, senderMoteId, recipientMoteId, senderThreadId: actor.agentSessionId,
        recipientThreadId: target.agentSessionId, hostId, threadId, senderGeneration, recipientGeneration,
        ...(epoch === undefined ? {} : { recipientInputEpoch: epoch }) }
      await context.assertCurrent()
      await assertMembership(proposed)
      ref = await store.claimDiscussion(groupId, proposed, hash, { moteId: senderMoteId, generation: senderGeneration },
        { moteId: recipientMoteId, generation: recipientGeneration })
    }
    const target = ref
    await context.sendPeer({
      target: { kind: 'agent-session', hostId: target.hostId, agentSessionId: target.recipientThreadId },
      text: body, operationId: groupStableId('peer-operation', groupId, operationId), messageId,
      threadId: target.threadId, correlationId: sourceMessageId,
      ...(target.recipientInputEpoch === undefined ? {} : { recipientInputEpoch: target.recipientInputEpoch }),
      application: { schema: MOTE_GROUP_DISCUSSION_SCHEMA, data: { groupId, messageId: sourceMessageId, senderMoteId, recipientMoteId } }
    }, () => assertMembership(target))
    return read(target)
  }

  async function project(messageIds: readonly string[], stored: boolean): Promise<MoteGroupDiscussion[]> {
    const refs = await store.discussionRefs(messageIds)
    if (stored) return refs.map(ref => summary(ref))
    return Promise.all(refs.map(async ref => {
      try { return await read(ref) }
      catch { return summary(ref) }
    }))
  }
  return { discuss, project }
}
