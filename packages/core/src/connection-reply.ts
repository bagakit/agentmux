import { parseConnectionDelivery } from './connection-delivery-codec.js'
import type { ConnectionDelivery } from './connection-delivery-contract.js'
import { sameConnectionApplication } from './connections-contract.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

export type ConnectionReplyReference = { sourceMessageId: string; operationId: string; ingressId?: string }
export type ConnectionReplyInspect = ConnectionReplyReference & { includePresentation?: true }
export type ConnectionReplyMention = { kind: 'requester' } | { kind: 'user'; userId: string }
export type ConnectionReplyInput = ConnectionReplyReference & {
  /** Optional bounded observation after private admission. Never part of the operation identity. */
  waitMs?: number
} & ({ body: string; mention?: ConnectionReplyMention } | { body?: never; mention: ConnectionReplyMention })
export type ConnectionReplyReceipt = ConnectionReplyReference & {
  deliveryOperationIds: string[]
  /** Readable observations. A retained ID without an observation is unconfirmed. */
  deliveries: ConnectionDelivery[]
  publication?: 'awaiting-final' | 'attached' | 'not-attached'
}
export interface ConnectionSharedReplyPort {
  call(method: ConnectionReplyMethod, input: ConnectionReplyInspect | ConnectionReplyInput,
    context: { agentSessionId: string; agentHostId: string; agentRuntimeId: string; agentSourceRuns: readonly string[]; assertCurrent(): Promise<void>; signal?: AbortSignal }): Promise<ConnectionReplyReceipt>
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
export function connectionReplyWait(value: unknown): { waitMs?: number } {
  if (value === undefined) return {}
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 30_000)
    throw new AgentMuxError('Reply waitMs must be an integer from 1 to 30000.', 'INVALID_CONTROL_REQUEST')
  return { waitMs: value }
}
export function parseConnectionReplyMention(value: unknown, code = 'INVALID_CONTROL_REQUEST'): ConnectionReplyMention {
  const p = rpcRecord(value, ['kind', 'userId'], code)
  if (p.kind === 'requester' && p.userId === undefined) return { kind: 'requester' }
  if (p.kind === 'user' && exactId(p.userId)) return { kind: 'user', userId: p.userId }
  throw new AgentMuxError('Select the original requester or one exact platform user.', code)
}
export function parseConnectionReplyInput(method: 'connection.reply', value: unknown): ConnectionReplyInput
export function parseConnectionReplyInput(method: 'connection.reply.inspect', value: unknown): ConnectionReplyInspect
export function parseConnectionReplyInput(method: ConnectionReplyMethod, value: unknown): ConnectionReplyInput | ConnectionReplyInspect
export function parseConnectionReplyInput(method: ConnectionReplyMethod, value: unknown): ConnectionReplyInput | ConnectionReplyInspect {
  const send = method === 'connection.reply'
  const p = rpcRecord(value, send ? [...REFERENCE, 'ingressId', 'body', 'mention', 'waitMs'] : [...REFERENCE, 'ingressId', 'includePresentation'], 'INVALID_CONTROL_REQUEST')
  // Reply operations retain the original owner's literal IDs, including those
  // already saved through the old command.
  if (!exactId(p.sourceMessageId) || typeof p.operationId !== 'string' || !p.operationId.trim() ||
    /[\u0000-\u001f\u007f]/u.test(p.operationId) || p.ingressId !== undefined && !exactId(p.ingressId) ||
    p.includePresentation !== undefined && p.includePresentation !== true ||
    send && (p.body === undefined ? p.mention === undefined : typeof p.body !== 'string' || !p.body.trim())) {
    throw new AgentMuxError(send ? 'Use the original MID and operation ID, with private reply text or a shared mention selection.'
      : 'Use the original MID and operation ID to inspect this reply.', 'INVALID_CONTROL_REQUEST')
  }
  const reference = { sourceMessageId: p.sourceMessageId, operationId: p.operationId, ...(typeof p.ingressId === 'string' ? { ingressId: p.ingressId } : {}) }
  if (!send) return { ...reference, ...(p.includePresentation === true ? { includePresentation: true } : {}) }
  const reply = { ...reference, ...connectionReplyWait(p.waitMs) }
  const mention = p.mention === undefined ? undefined : parseConnectionReplyMention(p.mention)
  return typeof p.body === 'string' ? { ...reply, body: p.body, ...(mention ? { mention } : {}) } : { ...reply, mention: mention! }
}

export function parseConnectionReplyResult(value: unknown, input: ConnectionReplyReference): ConnectionReplyReceipt {
  const code = 'CONTROL_PROTOCOL_ERROR'
  const p = rpcRecord(value, [...REFERENCE, 'deliveryOperationIds', 'deliveries', 'publication'], code)
  const ids = Array.isArray(p.deliveryOperationIds) ? Array.from(p.deliveryOperationIds) : []
  if (p.sourceMessageId !== input.sourceMessageId || p.operationId !== input.operationId || !Array.isArray(p.deliveries) || !Array.isArray(p.deliveryOperationIds) ||
    !ids.every(exactId) || new Set(ids).size !== ids.length) {
    throw new AgentMuxError('External reply receipt does not match the original operation.', code)
  }
  const deliveries = Array.from(p.deliveries, parseConnectionDelivery)
  if (p.publication !== undefined) {
    const attached = p.publication === 'attached'
    if (!attached && p.publication !== 'awaiting-final' && p.publication !== 'not-attached' || ids.length !== (attached ? 1 : 0) || deliveries.length > ids.length ||
      deliveries.some(delivery => delivery.operationId !== ids[0] || delivery.reference.source.kind !== 'native' || !delivery.address?.mentionUserId))
      throw new AgentMuxError('The shared reply receipt does not match its original final publication.', code)
    return { sourceMessageId: input.sourceMessageId, operationId: input.operationId, deliveryOperationIds: ids, deliveries, publication: p.publication as NonNullable<ConnectionReplyReceipt['publication']> }
  }
  if (!ids.length) throw new AgentMuxError('The explicit reply has no original delivery identities.', code)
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
