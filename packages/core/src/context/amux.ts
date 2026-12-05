import { HUMAN_SOURCE_METHODS, isHumanSourceMethod, parseHumanSourceParams, parseHumanSourceResult,
  type HumanSourceMethod, type HumanSourceParamsMap, type HumanSourceResultMap } from './human-sources.js'
import { rpcRecord } from '../rpc-data.js'
import { parseMotePreferencesTarget, sameMotePreferencesTarget, type MotePreferencesTarget } from '../mote/preferences.js'
import { parseContextRange, type ContextRange, checkContextPreviews, id, integer, invalid, parseContextSource, parseContextSignal, protocol, sameSource,
  type Code, type ContextSignal, type ContextSource } from './human.js'

/** Only this contract joins a human source to a specific Mote and its independent review position. */
type Ref = { subscriptionId: string }
type Action = Ref & { operationId: string }
export type ContextReadScope = { read: 'full' | 'summary' | 'metadata'; range?: ContextRange }
type Grant = Ref & { scope?: ContextReadScope; userId: 'local'; source: ContextSource; target: MotePreferencesTarget }
export type ContextSubscription = Grant & { active: boolean; reviewed: number; pending: boolean; collectedAt: number | null; more: boolean; issue: string | null }
type Origin = Ref & { sequence: number }
type Approval = Action & { source: ContextSource; text: string; origin?: Origin }
export type ContextActionReceipt = Approval & { status: 'disclosed' | 'approved' | 'unknown' | 'sent' | 'revoked'; messageId: string | null }
export type UserContextParamsMap = HumanSourceParamsMap & {
  'context.subscribe': Grant
  'context.revoke': Ref
  'context.ls': { target: MotePreferencesTarget; after?: string }
  'context.profile': Ref
  'context.sync': Ref & { restartWindow?: true }
  'context.events': Ref & { after?: number; limit?: number }
  'context.read': Ref & { sequence: number }
  'context.review': Ref & { sequence: number }
  'context.disclose': Approval & { origin: Origin }
  'context.approve': Approval
  'context.send': Action
  'context.inspect': Action
}
export type UserContextResultMap = HumanSourceResultMap & {
  'context.subscribe': ContextSubscription
  'context.revoke': ContextSubscription
  'context.ls': { subscriptions: ContextSubscription[]; next: string | null }
  'context.profile': { userId: 'local'; profile: { displayName: string; about: string } | null }
  'context.sync': ContextSubscription
  'context.events': { subscription: ContextSubscription; events: (ContextSignal & { sequence: number; truncated: boolean })[]; next: number | null }
  'context.read': { subscriptionId: string; sequence: number; source: ContextSource; event: ContextSignal }
  'context.review': ContextSubscription
  'context.disclose': ContextActionReceipt
  'context.approve': ContextActionReceipt
  'context.send': ContextActionReceipt
  'context.inspect': ContextActionReceipt
}
export type UserContextMethod = keyof UserContextParamsMap
export type UserContextCaller = { agent?: { hostId: string; agentSessionId: string; runId?: string; submissionId?:string }; assertCurrent(): Promise<void>; signal?: AbortSignal }
export type UserContextPort = {
  call<M extends UserContextMethod>(method: M, input: UserContextParamsMap[M], caller: UserContextCaller): Promise<UserContextResultMap[M]>
}
export const USER_CONTEXT_METHODS = {
  ...HUMAN_SOURCE_METHODS,
  'context.subscribe': 'short', 'context.revoke': 'short', 'context.ls': 'short', 'context.profile': 'short',
  'context.sync': 'long', 'context.events': 'short', 'context.read': 'short', 'context.review': 'short',
  'context.disclose': 'short', 'context.approve': 'short', 'context.send': 'long', 'context.inspect': 'short'
} as const satisfies Record<UserContextMethod, 'short' | 'long'>
export const isUserContextMethod = (value: unknown): value is UserContextMethod =>
  typeof value === 'string' && Object.hasOwn(USER_CONTEXT_METHODS, value)

export const requiresLocalContextUser = (method: UserContextMethod) =>
  isHumanSourceMethod(method) || method === 'context.subscribe' || method === 'context.revoke' || method === 'context.disclose' || method === 'context.approve'

function readScope(value: unknown, code: Code) {
  const p = rpcRecord(value,['read','range'],code)
  if (p.read !== 'metadata' && p.read !== 'summary' && p.read !== 'full') invalid(code)
  if ('range' in p) parseContextRange(p.range,code)
}
function origin(value: unknown, destination: unknown, code: Code) {
  const p = rpcRecord(value,['subscriptionId','sequence'],code)
  if (id(p.subscriptionId,code) === destination) invalid(code)
  integer(p.sequence,code,1)
}
function body(v: unknown, code: Code): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 4096 || v.includes('\0')) invalid(code)
  return v
}
export function parseUserContextParams<M extends UserContextMethod>(method: M, value: unknown): UserContextParamsMap[M] {
  const code = 'INVALID_CONTROL_REQUEST'
  const keys = {
    'context.subscribe': ['userId','source','target','scope'], 'context.revoke': [], 'context.ls': ['target','after'],
    'context.profile': [], 'context.sync': ['restartWindow'], 'context.events': ['after','limit'], 'context.read': ['sequence'],
    'context.review': ['sequence'], 'context.disclose': ['operationId','source','text','origin'],
    'context.approve': ['operationId','source','text','origin'], 'context.send': ['operationId'], 'context.inspect': ['operationId']
  } as const satisfies Record<Exclude<UserContextMethod, HumanSourceMethod>, readonly string[]>
  if (!isUserContextMethod(method)) invalid(code)
  if (isHumanSourceMethod(method)) return parseHumanSourceParams(method, value) as UserContextParamsMap[M]
  const needsSubscription = method !== 'context.ls'
  const fields = keys[method as keyof typeof keys]
  const p = rpcRecord(value, needsSubscription ? ['subscriptionId', ...fields] : fields, code)
  if (needsSubscription) id(p.subscriptionId, code)
  if (method === 'context.ls' || method === 'context.subscribe') parseMotePreferencesTarget(p.target)
  if (method === 'context.subscribe' && p.userId !== 'local') invalid(code)
  if ('scope' in p) readScope(p.scope,code)
  if (method === 'context.subscribe' || method === 'context.approve' || method === 'context.disclose') parseContextSource(p.source, code)
  if (method === 'context.approve' || method === 'context.disclose') {
    body(p.text,code)
    if ('origin' in p || method === 'context.disclose') origin(p.origin,p.subscriptionId,code)
  }
  if (method === 'context.approve' || method === 'context.disclose' || method === 'context.send' || method === 'context.inspect') id(p.operationId, code)
  if (method === 'context.read' || method === 'context.review') integer(p.sequence, code, 1)
  if ('restartWindow' in p && p.restartWindow !== true) invalid(code)
  if ('after' in p) method === 'context.ls' ? id(p.after, code) : integer(p.after, code)
  if ('limit' in p && integer(p.limit, code, 1) > 20) invalid(code)
  return structuredClone(p) as UserContextParamsMap[M]
}

function subscription(value: unknown, input: UserContextParamsMap[UserContextMethod]) {
  const p = rpcRecord(value, ['subscriptionId','userId','source','target','scope','active','reviewed','pending','collectedAt','more','issue'], protocol)
  if (p.userId !== 'local' || typeof p.active !== 'boolean' || typeof p.pending !== 'boolean' || typeof p.more !== 'boolean') invalid()
  id(p.subscriptionId); integer(p.reviewed)
  if (p.issue !== null) id(p.issue)
  if (p.collectedAt !== null) integer(p.collectedAt)
  const source = parseContextSource(p.source), target = parseMotePreferencesTarget(p.target, protocol)
  if ('subscriptionId' in input && p.subscriptionId !== input.subscriptionId ||
    'source' in input && !sameSource(source, input.source) ||
    'target' in input && !sameMotePreferencesTarget(target, input.target)) invalid()
  if ('scope' in p) readScope(p.scope,protocol)
  const sub = p as ContextSubscription
  if ('userId' in input && (input.scope?.read !== sub.scope?.read ||
      input.scope?.range?.from !== sub.scope?.range?.from || input.scope?.range?.to !== sub.scope?.range?.to)) invalid()
  return sub
}
export function parseUserContextResult<M extends UserContextMethod>(method: M, value: unknown, input: UserContextParamsMap[M]): UserContextResultMap[M] {
  const ref = input as Ref
  if (isHumanSourceMethod(method)) return parseHumanSourceResult(method, value, input as HumanSourceParamsMap[typeof method]) as UserContextResultMap[M]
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
    checkContextPreviews(p.events,p.next,request.after ?? sub.reviewed,request.limit,sub.scope?.range)
    if (sub.scope && sub.scope.read !== 'full') {
      for (const event of p.events as ContextSignal[]) {
        if (event.mentions || event.resources || event.threadId || event.parentId ||
          (sub.scope.read === 'metadata' || event.kind !== 'text') && event.text) invalid()
      }
    }
  } else if (method === 'context.disclose' || method === 'context.approve' || method === 'context.send' || method === 'context.inspect') {
    const p = rpcRecord(value, ['subscriptionId','operationId','source','text','status','messageId','origin'], protocol)
    if (p.subscriptionId !== ref.subscriptionId || p.operationId !== (input as Action).operationId ||
      !['disclosed','approved','unknown','sent','revoked'].includes(id(p.status))) invalid()
    if (p.status === 'sent') id(p.messageId)
    else if (p.messageId !== null) invalid()
    const source = parseContextSource(p.source)
    body(p.text, protocol)
    if (p.status === 'disclosed' || 'origin' in p) origin(p.origin,p.subscriptionId,protocol)
    const original = p.origin as Origin | undefined
    if ('text' in input && (input.text !== p.text || !sameSource(source, input.source) ||
      input.origin?.subscriptionId !== original?.subscriptionId || input.origin?.sequence !== original?.sequence)) invalid()
  } else {
    const sub = subscription(value, input)
    if (method === 'context.revoke' && sub.active || method === 'context.review' && sub.reviewed < (input as UserContextParamsMap['context.review']).sequence) invalid()
  }
  return value as UserContextResultMap[M]
}
