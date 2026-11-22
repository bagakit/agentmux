import { parseConnectionDelivery } from './connection-delivery-codec.js'
import type { ConnectionDelivery } from './connection-delivery-contract.js'
import { sameConnectionApplication } from './connections-contract.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

export type ConnectionReplyReference = { sourceMessageId: string; operationId: string }
export type ConnectionReplyInput = ConnectionReplyReference & { body: string }
export type ConnectionReplyReceipt = ConnectionReplyReference & {
  deliveryOperationIds: string[]
  /** Readable observations. A retained ID without an observation is unconfirmed. */
  deliveries: ConnectionDelivery[]
}

export const CONNECTION_REPLY_METHODS = {
  'connection.reply': 'long',
  'connection.reply.inspect': 'long'
} as const
export type ConnectionReplyMethod = keyof typeof CONNECTION_REPLY_METHODS
export const isConnectionReplyMethod = (value: unknown): value is ConnectionReplyMethod =>
  typeof value === 'string' && Object.hasOwn(CONNECTION_REPLY_METHODS, value)

const REFERENCE = ['sourceMessageId', 'operationId']
const exactId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value)
export function parseConnectionReplyInput(method: 'connection.reply', value: unknown): ConnectionReplyInput
export function parseConnectionReplyInput(method: 'connection.reply.inspect', value: unknown): ConnectionReplyReference
export function parseConnectionReplyInput(method: ConnectionReplyMethod, value: unknown): ConnectionReplyInput | ConnectionReplyReference
export function parseConnectionReplyInput(method: ConnectionReplyMethod, value: unknown): ConnectionReplyInput | ConnectionReplyReference {
  const send = method === 'connection.reply'
  const p = rpcRecord(value, send ? [...REFERENCE, 'body'] : REFERENCE, 'INVALID_CONTROL_REQUEST')
  // Reply operations retain the original owner's literal IDs, including those
  // already saved through the old command.
  if (!exactId(p.sourceMessageId) || typeof p.operationId !== 'string' || !p.operationId.trim() ||
    /[\u0000-\u001f\u007f]/u.test(p.operationId) || send && (typeof p.body !== 'string' || !p.body.trim())) {
    throw new AgentMuxError('An external reply requires its original MID, operation ID and, when sending, its exact body.', 'INVALID_CONTROL_REQUEST')
  }
  const reference = { sourceMessageId: p.sourceMessageId, operationId: p.operationId }
  return send ? { ...reference, body: p.body as string } : reference
}

export function parseConnectionReplyResult(value: unknown, input: ConnectionReplyReference): ConnectionReplyReceipt {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const p = rpcRecord(value, [...REFERENCE, 'deliveryOperationIds', 'deliveries'], code)
  const ids = Array.isArray(p.deliveryOperationIds) ? Array.from(p.deliveryOperationIds) : []
  if (p.sourceMessageId !== input.sourceMessageId || p.operationId !== input.operationId || !Array.isArray(p.deliveries) ||
    !ids.length || !ids.every(exactId) || new Set(ids).size !== ids.length) {
    throw new AgentMuxError('External reply receipt does not match the original operation.', code)
  }
  const deliveries = Array.from(p.deliveries, parseConnectionDelivery)
  const first = deliveries[0]
  if (new Set(deliveries.map(item => item.operationId)).size !== deliveries.length || first && deliveries.some(item => {
    const source = item.reference.source, original = first.reference
    return source.kind !== 'mote-chat-reply' || source.operationId !== input.operationId ||
      item.fragment.count !== ids.length || ids[item.fragment.ordinal] !== item.operationId ||
      original.source.kind !== 'mote-chat-reply' || source.ingressId !== original.source.ingressId ||
      item.reference.hostId !== original.hostId || item.reference.agentSessionId !== original.agentSessionId ||
      item.target.connectionId !== first.target.connectionId || !sameConnectionApplication(item.target.application, first.target.application) ||
      item.target.externalConversationId !== first.target.externalConversationId ||
      item.bindingId !== first.bindingId || item.bindingRevision !== first.bindingRevision
  })) throw new AgentMuxError('External reply contains a delivery for another original operation.', code)
  return { sourceMessageId: input.sourceMessageId, operationId: input.operationId, deliveryOperationIds: ids, deliveries }
}
