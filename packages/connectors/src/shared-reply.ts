import { AgentMuxError } from '@agentmux/core'
import { readRoomPublicationBinding, sameConnectionApplication, type ConnectionPort, type RoomBinding, type RoomBindingReadPort } from '@agentmux/core/connections'
import type { ConnectionHost } from './connection-host.js'
import type { DurableIngressHost } from './durable-ingress.js'
import type { GroupReplyIntent, PublicationStore } from './publication-store.js'

/** A shared response's text belongs to the timeline. This operation selects one native mention on that response. */
export function sharedReplyPort(connections: ConnectionHost, routing: RoomBindingReadPort, ingress: DurableIngressHost, store: PublicationStore): NonNullable<ConnectionPort['sharedReply']> {
  return { async call(method, input, context) {
    const record = input.ingressId ? ingress.readMessage(input.ingressId) : null
    const claim = record?.input, author = claim?.author
    if (record?.conversationKind !== 'group' || record.state !== 'claimed' || !claim || !author ||
      claim.messageId !== input.sourceMessageId || claim.agentSessionId !== context.agentSessionId || claim.hostId !== context.agentHostId ||
      author.authoritySource?.executionRuntimeId !== context.agentRuntimeId)
      throw new AgentMuxError('Only the original recipient can select or read this shared reply.', 'CONTROL_PERMISSION_DENIED')
    const frozen = routing.readExact(author.bindingId, author.bindingRevision)
    const boundary = frozen && readRoomPublicationBinding(routing, frozen)
    if (!boundary || boundary.connectionId !== author.connectionId || boundary.externalConversationId !== record.externalConversationId || !sameConnectionApplication(boundary.application, record.application))
      throw new AgentMuxError('The original shared publication boundary is unavailable.', 'CONNECTION_REPLY_NOT_AUTHORIZED')
    const { sourceMessageId, operationId } = input
    const retained = store.groupReply(boundary, record.ingressId)
    const receipt = (saved: GroupReplyIntent | null): import('@agentmux/core/connections').ConnectionReplyReceipt => {
      if (!saved || saved.operationId !== operationId) throw new AgentMuxError('This shared reply operation is not retained for the original request.', 'CONTROL_PERMISSION_DENIED')
      const delivery = saved.deliveryOperationId && store.inspect(saved.deliveryOperationId)
      return { sourceMessageId, operationId, deliveryOperationIds: saved.deliveryOperationId ? [saved.deliveryOperationId] : [],
        deliveries: delivery ? [store.delivery(delivery, 'includePresentation' in input && input.includePresentation === true)] : [],
        publication: saved.deliveryOperationId ? 'attached' : saved.missed ? 'not-attached' : 'awaiting-final' }
    }
    if (method === 'connection.reply.inspect') return receipt(retained)
    if ('body' in input && input.body !== undefined || !('mention' in input) || !input.mention)
      throw new AgentMuxError('Write the shared reply in the Agent conversation. Use this source only to select a mention.', 'CONNECTION_REPLY_SHARED_BODY')
    const mentionUserId = input.mention.kind === 'requester' ? record.actor.userId : input.mention.userId
    if (retained) {
      if (retained.operationId !== operationId || retained.mentionUserId !== mentionUserId)
        throw new AgentMuxError('This original request already has a saved mention selection.', 'CONNECTION_REPLY_OPERATION_CONFLICT')
      return receipt(retained)
    }
    const authorized = () => {
      const current = routing.readCurrent(author.bindingId)
      return current?.state === 'active' && readRoomPublicationBinding(routing, current)?.revision === boundary.revision && ingress.queryAuthorized(record)
    }
    if (!context.agentSourceRuns.includes(claim.expectedRun.runId) || !authorized())
      throw new AgentMuxError('The original shared reply authority is unavailable. The Agent conversation remains available.', 'CONNECTION_REPLY_NOT_AUTHORIZED')
    const adapter = connections.publicationAdapter(boundary.connectionId)
    if (!adapter?.replyAddress?.acceptsMention(mentionUserId))
      throw new AgentMuxError('This Connector cannot mention the requested platform identity. The text reply remains available.', 'CONNECTION_REPLY_MENTION_UNAVAILABLE')
    if (mentionUserId !== record.actor.userId && !await namedMember(connections, boundary, mentionUserId, context.signal))
      throw new AgentMuxError('The exact platform member was not confirmed in this shared chat. The text reply remains available.', 'CONNECTION_REPLY_MENTION_OUTSIDE_AUDIENCE')
    await context.assertCurrent()
    if (!authorized()) throw new AgentMuxError('The original shared reply authority changed. The Agent conversation remains available.', 'CONNECTION_REPLY_NOT_AUTHORIZED')
    return receipt(store.saveGroupReply(boundary, { kind: 'group-reply', operationId, ingressId: record.ingressId, sourceMessageId, mentionUserId }))
  } }
}

async function namedMember(connections: ConnectionHost, boundary: RoomBinding, userId: string, signal?: AbortSignal): Promise<boolean> {
  const connection = connections.readConfiguration(boundary.connectionId)
  if (!connection?.config.enabled || !sameConnectionApplication(connection.config.application, boundary.application)) return false
  const current = () => connections.readConfiguration(boundary.connectionId)?.revision === connection.revision
  const adapter = connections.registeredAdapter(connection.config.adapterId)?.roomDiscovery
  if (adapter?.member) {
    try {
      const credential = await connections.resolveCredential(boundary.connectionId)
      return !!credential && !signal?.aborted && current() && await adapter.member({ config: connection.config, externalConversationId: boundary.externalConversationId, userId }, credential, signal) && current()
    } catch { return false }
  }
  const read = connections.rooms?.members
  if (!read) return false
  let cursor: string | undefined
  const seen = new Set<string>()
  do {
    signal?.throwIfAborted()
    const page = await read({ connectionId: boundary.connectionId, expectedConnectionRevision: connection.revision, externalConversationId: boundary.externalConversationId, ...(cursor ? { cursor } : {}) })
    if (page.observation.state !== 'ready' || page.connectionRevision !== connection.revision || page.externalConversationId !== boundary.externalConversationId ||
      !page.application || !sameConnectionApplication(page.application, boundary.application)) return false
    if (page.members.some(member => member.userId === userId)) return current()
    cursor = page.next ?? undefined
    if (cursor && seen.has(cursor)) return false
    if (cursor) seen.add(cursor)
  } while (cursor)
  return false
}
