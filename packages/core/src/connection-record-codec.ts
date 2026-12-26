import { parseConnectionApplication } from './room-binding-codec.js'
import { AgentMuxError } from './errors.js'
import { CONNECTION_STAGE_REASONS } from './connections-contract.js'
import type { ConnectionOperation, ConnectionConfig, ConnectionObservation, ConnectionQueryReactions, ConnectionQueryReactionSupport, ConnectionRecord, ConnectionReceiverObservation } from './connections-contract.js'

const fail = (): never => { throw new AgentMuxError('Connection data is malformed or belongs to another original object.', 'INVALID_CONNECTION_DATA') }
function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail()
  const result = value as Record<string, unknown>
  if (Object.keys(result).some(key => !fields.includes(key))) fail()
  return result
}
function text(value: unknown): string { if (typeof value !== 'string' || !value.trim() || /[\0\r\n]/u.test(value)) fail(); return value as string }
function identity(value: unknown): string { const result = text(value); if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(result)) fail(); return result }
function revision(value: unknown): number { if (!Number.isSafeInteger(value) || (value as number) < 1) fail(); return value as number }
export function parseConnectionQueryReactions(value: unknown): ConnectionQueryReactions {
  const p = object(value, ['waiting', 'delivered', 'clearAfterReply'])
  const emoji = (value: unknown) => {
    const id = text(value)
    if (id.length > 128 || id.trim() !== id) fail()
    return id
  }
  if (p.clearAfterReply !== undefined && typeof p.clearAfterReply !== 'boolean') fail()
  return {
    ...(p.waiting === undefined ? {} : { waiting: p.waiting === null ? null : emoji(p.waiting) }),
    ...(p.delivered === undefined ? {} : { delivered: p.delivered === null ? null : emoji(p.delivered) }),
    ...(p.clearAfterReply === undefined ? {} : { clearAfterReply: p.clearAfterReply as boolean })
  }
}
function parseQueryReactionSupport(value: unknown): ConnectionQueryReactionSupport {
  const p = object(value, ['waiting', 'delivered', 'choices'])
  const waiting = text(p.waiting), delivered = text(p.delivered)
  if (!Array.isArray(p.choices)) return fail()
  const choices = p.choices.map(option => { const choice = object(option, ['id', 'label']); return { id: text(choice.id), label: text(choice.label) } })
  const ids = new Set(choices.map(choice => choice.id))
  if (ids.size !== choices.length || !ids.has(waiting) || !ids.has(delivered)) return fail()
  return { waiting, delivered, choices }
}
export function parseConnectionConfig(value: unknown): ConnectionConfig {
  const p = object(value, ['connectionId', 'adapterId', 'application', 'label', 'enabled', 'credentialRef', 'queryReactions'])
  const application = parseConnectionApplication(p.application)
  if (typeof p.enabled !== 'boolean') fail()
  return { connectionId: identity(p.connectionId), adapterId: identity(p.adapterId), application, label: text(p.label), enabled: p.enabled as boolean, credentialRef: identity(p.credentialRef),
    ...(p.queryReactions === undefined ? {} : { queryReactions: parseConnectionQueryReactions(p.queryReactions) }) }
}
export function parseConnectionObservation(value: unknown): ConnectionObservation {
  const p = object(value, ['authentication', 'transport', 'intake', 'delivery', 'recovery'])
  const stage = (value: unknown) => {
    const s = object(value, ['state', 'reason'])
    if (!['unknown', 'ready', 'unavailable', 'disabled'].includes(s.state as string) || s.reason !== undefined && !CONNECTION_STAGE_REASONS.some(reason => reason === s.reason)) fail()
    return { state: s.state, ...(s.reason === undefined ? {} : { reason: s.reason }) } as ConnectionObservation['authentication']
  }
  const stages = { authentication: stage(p.authentication), transport: stage(p.transport), intake: stage(p.intake), delivery: stage(p.delivery) }
  if (p.recovery === undefined) return stages
  const r = object(p.recovery, ['scan', 'pending', 'dispatchFailed', 'authorizationBlocked'])
  if (r.scan !== 'observed' && r.scan !== 'unavailable' || typeof r.dispatchFailed !== 'boolean' ||
    r.authorizationBlocked !== undefined && (typeof r.authorizationBlocked !== 'number' || !Number.isSafeInteger(r.authorizationBlocked) || r.authorizationBlocked < 1) ||
    r.pending !== undefined && (r.scan !== 'observed' || typeof r.pending !== 'boolean')) return fail()
  return { ...stages, recovery: { scan: r.scan, dispatchFailed: r.dispatchFailed,
    ...(r.authorizationBlocked === undefined ? {} : { authorizationBlocked: r.authorizationBlocked }), ...(r.pending === undefined ? {} : { pending: r.pending }) } }
}
export function parseConnectionOperation(value: unknown): ConnectionOperation {
  const p = object(value, ['operationId', 'status', 'connection'])
  if (p.status !== 'configured') fail()
  return { operationId: identity(p.operationId), status: 'configured', connection: parseConnectionRecord(p.connection) }
}
export function parseConnectionRecord(value: unknown): ConnectionRecord {
  const p = object(value, ['config', 'revision', 'observation', 'initialSetup', 'capabilities', 'receiver'])
  const initial = p.initialSetup === undefined ? undefined : object(p.initialSetup, ['state'])
  if (initial && !['incomplete', 'complete', 'unconfirmed'].includes(initial.state as string)) fail()
  const support = p.capabilities === undefined ? undefined : object(p.capabilities, ['roomDiscovery', 'roomCreation', 'roomLink', 'receiverRecovery', 'nativeCreator', 'managedProfile', 'queryReactions'])
  if (support && [support.roomDiscovery, support.roomCreation, support.roomLink].some(value => typeof value !== 'boolean')) fail()
  if (support?.receiverRecovery !== undefined && typeof support.receiverRecovery !== 'boolean') fail()
  if ([support?.nativeCreator, support?.managedProfile].some(value => value !== undefined && value !== true)) fail()
  return { config: parseConnectionConfig(p.config), revision: revision(p.revision), observation: parseConnectionObservation(p.observation),
    ...(p.receiver === undefined ? {} : { receiver: parseConnectionReceiverObservation(p.receiver) }),
    ...(support ? { capabilities: { roomDiscovery: support.roomDiscovery as boolean, roomCreation: support.roomCreation as boolean, roomLink: support.roomLink as boolean,
      ...(support.receiverRecovery === undefined ? {} : { receiverRecovery: support.receiverRecovery as boolean }),
      ...(support.nativeCreator === true ? { nativeCreator: true as const } : {}),
      ...(support.managedProfile === true ? { managedProfile: true as const } : {}),
      ...(support.queryReactions === undefined ? {} : { queryReactions: parseQueryReactionSupport(support.queryReactions) }) } } : {}),
    ...(initial ? { initialSetup: { state: initial.state as NonNullable<ConnectionRecord['initialSetup']>['state'] } } : {}) }
}
export function parseConnectionReceiverLifecycle(value: unknown): Omit<ConnectionReceiverObservation, 'ref'> {
  const p = object(value, ['state', 'reason', 'nextAttemptAt'])
  if (!['starting', 'ready', 'recovering', 'ended'].includes(p.state as string) ||
      p.reason !== undefined && !['native-rejected', 'native-unavailable', 'sdk-ended', 'check-failed'].includes(p.reason as string) ||
      p.nextAttemptAt !== undefined && (!Number.isSafeInteger(p.nextAttemptAt) || (p.nextAttemptAt as number) < 0)) fail()
  return { state: p.state as ConnectionReceiverObservation['state'],
    ...(p.reason === undefined ? {} : { reason: p.reason as NonNullable<ConnectionReceiverObservation['reason']> }),
    ...(p.nextAttemptAt === undefined ? {} : { nextAttemptAt: p.nextAttemptAt as number }) }
}
export function parseConnectionReceiverObservation(value: unknown): ConnectionReceiverObservation {
  const { ref, ...lifecycle } = object(value, ['ref', 'state', 'reason', 'nextAttemptAt'])
  return { ref: identity(ref), ...parseConnectionReceiverLifecycle(lifecycle) }
}
