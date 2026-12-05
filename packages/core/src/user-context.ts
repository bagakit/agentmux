import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { parseMotePreferencesTarget, sameMotePreferencesTarget, type MotePreferencesTarget } from './mote/preferences.js'

/** User-account channels have no bot binding, raw credentials or caller-selected API path. */
export type ContextSource = { adapterId: string; accountId: string; channelId: string }
const kinds = ['text', 'post', 'image', 'file', 'audio', 'video', 'card', 'other'] as const
export type ContextSignal = {
  id: string; kind: typeof kinds[number]; senderId: string; at: number; text: string
  parentId?: string; threadId?: string; mentions?: string[]; resources?: string[]
}
export type UserContextChannel = {
  adapterId: string
  collect(source: ContextSource, cursor: string | null, signal?: AbortSignal): Promise<{ events: ContextSignal[]; cursor: string; more: boolean }>
  /** Authenticate the source account first. Await assertCurrent exactly once just before the external write.
   * Rejection prohibits the write. Never retry after admission. Verify the destination, sender and receipt. */
  send(source: ContextSource, input: { operationId: string; text: string }, assertCurrent: () => Promise<void>, signal?: AbortSignal): Promise<{ messageId: string }>
}
type Ref = { subscriptionId: string }
type Action = Ref & { operationId: string }
type Grant = Ref & { userId: 'local'; source: ContextSource; target: MotePreferencesTarget }
export type ContextSubscription = Grant & { active: boolean; reviewed: number; pending: boolean; collectedAt: number | null; more: boolean; issue: string | null }
export type ContextActionReceipt = Action & { source: ContextSource; text: string; status: 'approved' | 'unknown' | 'sent' | 'revoked'; messageId: string | null }
export type UserContextParamsMap = {
  'context.subscribe': Grant
  'context.revoke': Ref
  'context.ls': { target: MotePreferencesTarget; after?: string }
  'context.profile': Ref
  'context.sync': Ref
  'context.events': Ref & { after?: number; limit?: number }
  'context.read': Ref & { sequence: number }
  'context.review': Ref & { sequence: number }
  'context.approve': Action & { source: ContextSource; text: string }
  'context.send': Action
  'context.inspect': Action
}
export type UserContextResultMap = {
  'context.subscribe': ContextSubscription
  'context.revoke': ContextSubscription
  'context.ls': { subscriptions: ContextSubscription[]; next: string | null }
  'context.profile': { userId: 'local'; profile: { displayName: string; about: string } | null }
  'context.sync': ContextSubscription
  'context.events': { subscription: ContextSubscription; events: (ContextSignal & { sequence: number; truncated: boolean })[]; next: number | null }
  'context.read': { subscriptionId: string; sequence: number; source: ContextSource; event: ContextSignal }
  'context.review': ContextSubscription
  'context.approve': ContextActionReceipt
  'context.send': ContextActionReceipt
  'context.inspect': ContextActionReceipt
}
export type UserContextMethod = keyof UserContextParamsMap
export type UserContextCaller = { agent?: { hostId: string; agentSessionId: string }; assertCurrent(): Promise<void>; signal?: AbortSignal }
export type UserContextPort = {
  call<M extends UserContextMethod>(method: M, input: UserContextParamsMap[M], caller: UserContextCaller): Promise<UserContextResultMap[M]>
}
export const USER_CONTEXT_METHODS = {
  'context.subscribe': 'short', 'context.revoke': 'short', 'context.ls': 'short', 'context.profile': 'short',
  'context.sync': 'long', 'context.events': 'short', 'context.read': 'short', 'context.review': 'short',
  'context.approve': 'short', 'context.send': 'long', 'context.inspect': 'short'
} as const satisfies Record<UserContextMethod, 'short' | 'long'>
export const isUserContextMethod = (value: unknown): value is UserContextMethod =>
  typeof value === 'string' && Object.hasOwn(USER_CONTEXT_METHODS, value)
type Code = 'CONTROL_PROTOCOL_ERROR' | 'INVALID_CONTROL_REQUEST'
const protocol = 'CONTROL_PROTOCOL_ERROR'
function invalid(code: Code = protocol): never { throw new AgentMuxError('Expected exact User Context identities, bounds and receipt.', code) }
function id(v: unknown, code: Code = protocol): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 4096 || /[\0-\x1f\x7f]/u.test(v)) invalid(code)
  return v
}
function integer(v: unknown, code: Code = protocol, min = 0): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) invalid(code)
  return v
}
export function parseContextSource(value: unknown, code: Code = protocol): ContextSource {
  const p = rpcRecord(value, ['adapterId','accountId','channelId'], code)
  return { adapterId: id(p.adapterId, code), accountId: id(p.accountId, code), channelId: id(p.channelId, code) }
}
const sameSource = (a: ContextSource, b: ContextSource) => a.adapterId === b.adapterId && a.channelId === b.channelId && a.accountId === b.accountId
export function parseContextSignal(value: unknown): ContextSignal {
  const p = rpcRecord(value, ['id','kind','senderId','at','text','parentId','threadId','mentions','resources'], protocol)
  if (!kinds.includes(p.kind as ContextSignal['kind']) || typeof p.text !== 'string' || p.text.length > 65536) invalid()
  id(p.id); id(p.senderId); integer(p.at)
  for (const field of ['parentId','threadId']) if (field in p) id(p[field])
  for (const list of [p.mentions,p.resources]) if (list !== undefined) {
    if (!Array.isArray(list) || list.length > 256) invalid()
    for (const item of list) id(item)
  }
  if (JSON.stringify(p).length > 131072) invalid()
  return p as ContextSignal
}
function body(v: unknown, code: Code): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 4096 || v.includes('\0')) invalid(code)
  return v
}
export function parseUserContextParams<M extends UserContextMethod>(method: M, value: unknown): UserContextParamsMap[M] {
  const code = 'INVALID_CONTROL_REQUEST'
  const keys = {
    'context.subscribe': ['userId','source','target'], 'context.revoke': [], 'context.ls': ['target','after'],
    'context.profile': [], 'context.sync': [], 'context.events': ['after','limit'], 'context.read': ['sequence'],
    'context.review': ['sequence'], 'context.approve': ['operationId','source','text'], 'context.send': ['operationId'], 'context.inspect': ['operationId']
  } as const
  if (!isUserContextMethod(method)) invalid(code)
  const p = rpcRecord(value, method === 'context.ls' ? keys[method] : ['subscriptionId', ...keys[method]], code)
  if (method !== 'context.ls') id(p.subscriptionId, code)
  if (method === 'context.ls' || method === 'context.subscribe') parseMotePreferencesTarget(p.target)
  if (method === 'context.subscribe' && p.userId !== 'local') invalid(code)
  if (method === 'context.subscribe' || method === 'context.approve') parseContextSource(p.source, code)
  if (method === 'context.approve') body(p.text, code)
  if (method === 'context.approve' || method === 'context.send' || method === 'context.inspect') id(p.operationId, code)
  if (method === 'context.read' || method === 'context.review') integer(p.sequence, code, 1)
  if ('after' in p) method === 'context.ls' ? id(p.after, code) : integer(p.after, code)
  if ('limit' in p && integer(p.limit, code, 1) > 20) invalid(code)
  return structuredClone(p) as UserContextParamsMap[M]
}

function subscription(value: unknown, input: UserContextParamsMap[UserContextMethod]) {
  const p = rpcRecord(value, ['subscriptionId','userId','source','target','active','reviewed','pending','collectedAt','more','issue'], protocol)
  if (p.userId !== 'local' || typeof p.active !== 'boolean' || typeof p.pending !== 'boolean' || typeof p.more !== 'boolean') invalid()
  id(p.subscriptionId); integer(p.reviewed)
  if (p.issue !== null) id(p.issue)
  if (p.collectedAt !== null) integer(p.collectedAt)
  const source = parseContextSource(p.source), target = parseMotePreferencesTarget(p.target, protocol)
  if ('subscriptionId' in input && p.subscriptionId !== input.subscriptionId ||
    'source' in input && !sameSource(source, input.source) ||
    'target' in input && !sameMotePreferencesTarget(target, input.target)) invalid()
  return p as ContextSubscription
}
export function parseUserContextResult<M extends UserContextMethod>(method: M, value: unknown, input: UserContextParamsMap[M]): UserContextResultMap[M] {
  const ref = input as Ref
  if (method === 'context.ls') {
    const p = rpcRecord(value, ['subscriptions','next'], protocol)
    if (!Array.isArray(p.subscriptions) || p.subscriptions.length > 50) invalid()
    for (const row of p.subscriptions) subscription(row, input)
    if (p.next !== null && id(p.next) !== p.subscriptions.at(-1)?.subscriptionId) invalid()
  } else if (method === 'context.profile') {
    const p = rpcRecord(value, ['userId','profile'], protocol)
    if (p.userId !== 'local') invalid()
    if (p.profile !== null) {
      const profile = rpcRecord(p.profile, ['displayName','about'], protocol)
      if (typeof profile.displayName !== 'string' || typeof profile.about !== 'string') invalid()
    }
  } else if (method === 'context.read') {
    const p = rpcRecord(value, ['subscriptionId','sequence','source','event'], protocol)
    if (p.subscriptionId !== ref.subscriptionId || p.sequence !== (input as UserContextParamsMap['context.read']).sequence) invalid()
    parseContextSource(p.source); parseContextSignal(p.event)
  } else if (method === 'context.events') {
    const p = rpcRecord(value, ['subscription','events','next'], protocol)
    const sub = subscription(p.subscription, input), request = input as UserContextParamsMap['context.events']
    if (!Array.isArray(p.events) || p.events.length > (request.limit ?? 10)) invalid()
    let last = request.after ?? sub.reviewed
    for (const row of p.events) {
      const { sequence, truncated, ...event } = rpcRecord(row, undefined, protocol)
      if (typeof truncated !== 'boolean' || integer(sequence) <= last || parseContextSignal(event).text.length > 240) invalid()
      last = sequence as number
    }
    if (p.next !== null && (!p.events.length || p.next !== last)) invalid()
  } else if (method === 'context.approve' || method === 'context.send' || method === 'context.inspect') {
    const p = rpcRecord(value, ['subscriptionId','operationId','source','text','status','messageId'], protocol)
    if (p.subscriptionId !== ref.subscriptionId || p.operationId !== (input as Action).operationId ||
      !['approved','unknown','sent','revoked'].includes(id(p.status))) invalid()
    if (p.status === 'sent') id(p.messageId)
    else if (p.messageId !== null) invalid()
    const source = parseContextSource(p.source)
    body(p.text, protocol)
    if ('text' in input && (input.text !== p.text || !sameSource(source, input.source))) invalid()
  } else {
    const sub = subscription(value, input)
    if (method === 'context.revoke' && sub.active || method === 'context.review' && sub.reviewed < (input as UserContextParamsMap['context.review']).sequence) invalid()
  }
  return value as UserContextResultMap[M]
}
