import { isObjectId } from '../object-id.js'
import { parseAutomationHookResult, type AutomationHook, type AutomationHookReceipt } from '../automation-hooks.js'
import { checkLink, parseHumanSource, type HumanSource, HUMAN_SOURCE_METHODS, isHumanSourceMethod, parseHumanSourceParams, parseHumanSourceResult,
  type HumanSourceMethod, type HumanSourceParamsMap, type HumanSourceResultMap } from './human-sources.js'
import { rpcRecord } from '../rpc-data.js'
import { parseMotePreferencesTarget, sameMotePreferencesTarget, type MotePreferencesTarget } from '../mote/preferences.js'
import { checkMessageKind, parseContextRange, type ContextRange, checkContextPreviews, id, integer, invalid, parseContextSource, parsePublicContextSignal, protocol, sameSource,
  type Code, type ContextSignal, type ContextSource } from './human.js'
import { checkEventContexts, parseResolution, type ContextResolve, type ContextResolution } from './resolve.js'

/** Only this contract joins a human source to a specific Mote and its independent review position. */
type Ref = { subscriptionId: string }
type Action = Ref & { operationId: string }
export type ContextReadScope = { read: 'full' | 'summary' | 'metadata'; range?: ContextRange }
type Grant = Ref & { receiving?: boolean; scope?: ContextReadScope; userId: 'local'; source: ContextSource; target: MotePreferencesTarget }
export type ContextSubscription = Grant & { deliveryRevision?: number; active: boolean; reviewed: number; pending: boolean; collectedAt: number | null; more: boolean; issue: string | null }
type Scan = Ref & { stream: string }
type ScanReceipt = Scan & { after: number; through: number; count: number; deliveryRevision: number; version: string }
type EventPage = { subscription: ContextSubscription; events: (ContextSignal & { sequence: number; truncated: boolean })[]; next: number | null }
type Origin = Ref & { sequence: number }
type Approval = Action & { source: ContextSource; text: string; origin?: Origin }
export type ContextActionReceipt = Approval & { status: 'disclosed' | 'approved' | 'unknown' | 'sent' | 'revoked'; messageId: string | null }
export type UserContextParamsMap = HumanSourceParamsMap & {
  'context.share-link': { url: string; agentSessionId: string; sequence: number; allow: boolean }
  'context.read-link': { url: string }
  'context.sharing': { source?: ContextSource; after?: string }
  'context.delivery': Ref & { target: MotePreferencesTarget; receiving: boolean; expectedRevision: number }
  'context.subscribe': Grant & { expectedRetention?: HumanSource['retention'] }
  'context.revoke': Ref
  'context.ls': { target: MotePreferencesTarget; after?: string; subscriptionId?: string }
  'context.profile': Ref
  'context.sync': Ref & { restartWindow?: true }
  'context.scan': Scan & { after?: number; limit?: number }
  'context.commit-scan': ScanReceipt
  'context.events': Ref & { after?: number; limit?: number; withContext?: true }
  'context.resolve': ContextResolve
  'context.read': Ref & { sequence: number }
  'context.review': Ref & { sequence: number }
  'context.disclose': Approval & { origin: Origin }
  'context.approve': Approval
  'context.send': Action
  'context.inspect': Action
}
export type UserContextResultMap = HumanSourceResultMap & {
  'context.share-link': { url: string; agentSessionId: string; sequence: number; allowed: boolean; expiresAt: number | null }
  'context.read-link': Pick<ContextSignal,'kind'|'at'|'text'|'updatedAt'> & {
    url: string; sequence: number; truncated: boolean; hasParent: boolean; hasThreadKey: boolean
  }
  'context.sharing': { items: { subscription: ContextSubscription; hook: AutomationHook; personal?: HumanSource; latest?: AutomationHookReceipt }[]; next: string | null }
  'context.delivery': ContextSubscription
  'context.subscribe': ContextSubscription
  'context.revoke': ContextSubscription
  'context.ls': { subscriptions: ContextSubscription[]; next: string | null }
  'context.profile': { userId: 'local'; profile: { displayName: string; about: string } | null }
  'context.sync': ContextSubscription
  'context.scan': EventPage & { progress: number; receipt: ScanReceipt | null; contexts: ContextResolution[] }
  'context.commit-scan': Scan & { through: number }
  'context.events': EventPage & { contexts?: ContextResolution[] }
  'context.resolve': ContextResolution
  'context.read': { subscriptionId: string; sequence: number; source: ContextSource; event: ContextSignal }
  'context.review': ContextSubscription
  'context.disclose': ContextActionReceipt
  'context.approve': ContextActionReceipt
  'context.send': ContextActionReceipt
  'context.inspect': ContextActionReceipt
}
export type UserContextMethod = keyof UserContextParamsMap
export type ContextReplyCheck = {
  target: string
  scope: string
  withRole(work: () => Promise<void>): Promise<void>
  authorize(): Promise<void>
  check(): void
}
export type UserContextCaller = {
  agent?: { hostId: string; agentSessionId: string; runId?: string; submissionId?:string }
  assertCurrent(): Promise<void>
  beforeReply?(check: ContextReplyCheck): void
  signal?: AbortSignal
}
// A reader rechecks its own authorized page on opening and after a matching change.
// The signal carries no message, resource path, rule, or authority to act.
export type UserContextChange =
  | { kind: 'source' | 'collection'; source: ContextSource }
  | { kind: 'subscription' | 'review' | 'hook' | 'activity'; source: ContextSource; scopeId: string; subscriptionId: string }

export function parseUserContextChange(value: unknown): UserContextChange {
  const row = rpcRecord(value, ['kind', 'source', 'scopeId', 'subscriptionId'], protocol)
  const kind = row.kind, source = parseContextSource(row.source)
  if (kind === 'source' || kind === 'collection') {
    if ('scopeId' in row || 'subscriptionId' in row) invalid()
    return { kind, source }
  }
  if (kind !== 'subscription' && kind !== 'review' && kind !== 'hook' && kind !== 'activity') invalid()
  if (!isObjectId(row.scopeId)) invalid()
  return { kind, source, scopeId: row.scopeId, subscriptionId: id(row.subscriptionId) }
}

export type UserContextPort = {
  watch?(changed: (change: UserContextChange) => void, ended: (error?: Error) => void, signal: AbortSignal): () => void
  call<M extends UserContextMethod>(method: M, input: UserContextParamsMap[M], caller: UserContextCaller): Promise<UserContextResultMap[M]>
}
export const USER_CONTEXT_METHODS = {
  ...HUMAN_SOURCE_METHODS,
  'context.share-link': 'short', 'context.read-link': 'short',
  'context.delivery': 'short', 'context.sharing': 'short',
  'context.subscribe': 'short', 'context.revoke': 'short', 'context.ls': 'short', 'context.profile': 'short',
  'context.scan': 'short', 'context.commit-scan': 'short',
  'context.sync': 'long', 'context.events': 'short', 'context.resolve': 'short', 'context.read': 'short', 'context.review': 'short',
  'context.disclose': 'short', 'context.approve': 'short', 'context.send': 'long', 'context.inspect': 'short'
} as const satisfies Record<UserContextMethod, 'short' | 'long'>
export const isUserContextMethod = (value: unknown): value is UserContextMethod =>
  typeof value === 'string' && Object.hasOwn(USER_CONTEXT_METHODS, value)

export const requiresLocalContextUser = (method: UserContextMethod) =>
  isHumanSourceMethod(method) || method === 'context.share-link' || method === 'context.sharing' || method === 'context.delivery' || method === 'context.subscribe' || method === 'context.revoke' || method === 'context.disclose' || method === 'context.approve'

export function contextAudience(method: UserContextMethod | 'context.watch', withContext = false) {
  if (method === 'context.read-link') return 'local-agent'
  if (method === 'context.watch' || requiresLocalContextUser(method)) return 'local-user'
  if (method === 'context.scan' || method === 'context.commit-scan' || method === 'context.resolve' ||
    method === 'context.events' && withContext) return 'private-main'
  return 'local-user-or-private-main'
}

export function requiresMoteContext(method: UserContextMethod, input: UserContextParamsMap[UserContextMethod]) {
  return contextAudience(method, 'withContext' in input && input.withContext === true) === 'private-main'
}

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
    'context.share-link': ['url','agentSessionId','sequence','allow'], 'context.read-link': ['url'],
    'context.sharing': ['source','after'], 'context.delivery': ['target','receiving','expectedRevision'],
    'context.subscribe': ['userId','source','target','scope','receiving','expectedRetention'], 'context.revoke': [], 'context.ls': ['target','after','subscriptionId'],
    'context.scan': ['stream','after','limit'], 'context.commit-scan': ['stream','after','through','count','deliveryRevision','version'],
    'context.profile': [], 'context.sync': ['restartWindow'], 'context.events': ['after','limit','withContext'], 'context.resolve': ['sequence'], 'context.read': ['sequence'],
    'context.review': ['sequence'], 'context.disclose': ['operationId','source','text','origin'],
    'context.approve': ['operationId','source','text','origin'], 'context.send': ['operationId'], 'context.inspect': ['operationId']
  } as const satisfies Record<Exclude<UserContextMethod, HumanSourceMethod>, readonly string[]>
  if (!isUserContextMethod(method)) invalid(code)
  if (isHumanSourceMethod(method)) return parseHumanSourceParams(method, value) as UserContextParamsMap[M]
  if (method === 'context.share-link' || method === 'context.read-link') {
    const p = rpcRecord(value, keys[method as keyof typeof keys], code)
    if (!checkLink(p.url, code).messageId) invalid(code)
    if (method === 'context.share-link') {
      if (!isObjectId(p.agentSessionId) || typeof p.allow !== 'boolean') invalid(code)
      integer(p.sequence, code, 1)
    }
    return structuredClone(p) as UserContextParamsMap[M]
  }
  const needsSubscription = method !== 'context.ls' && method !== 'context.sharing'
  const fields = keys[method as keyof typeof keys]
  const p = rpcRecord(value, needsSubscription ? ['subscriptionId', ...fields] : fields, code)
  if (needsSubscription || 'subscriptionId' in p) id(p.subscriptionId, code)
  if (method === 'context.scan' || method === 'context.commit-scan') {
    if (typeof p.stream !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(p.stream)) invalid(code)
    if (method === 'context.commit-scan') checkScanReceipt(p,code)
  }
  if (method === 'context.ls' && 'subscriptionId' in p && 'after' in p) invalid(code)
  if (method === 'context.sharing' && 'source' in p) parseContextSource(p.source,code)
  if (method === 'context.delivery') {
    if (parseMotePreferencesTarget(p.target).expectedResource.hostId !== 'local') invalid(code)
    integer(p.expectedRevision,code)
  }
  if ((method === 'context.delivery' || 'receiving' in p) && typeof p.receiving !== 'boolean') invalid(code)
  if (method === 'context.ls' || method === 'context.subscribe') parseMotePreferencesTarget(p.target)
  if (method === 'context.subscribe' && p.userId !== 'local') invalid(code)
  if ('expectedRetention' in p && p.expectedRetention !== 'metadata' && p.expectedRetention !== 'full') invalid(code)
  if ('scope' in p) readScope(p.scope,code)
  if (method === 'context.subscribe' || method === 'context.approve' || method === 'context.disclose') parseContextSource(p.source, code)
  if (method === 'context.approve' || method === 'context.disclose') {
    body(p.text,code)
    if ('origin' in p || method === 'context.disclose') origin(p.origin,p.subscriptionId,code)
  }
  if (method === 'context.approve' || method === 'context.disclose' || method === 'context.send' || method === 'context.inspect') id(p.operationId, code)
  if (method === 'context.read' || method === 'context.review' || method === 'context.resolve') integer(p.sequence, code, 1)
  if ('withContext' in p && p.withContext !== true) invalid(code)
  if ('restartWindow' in p && p.restartWindow !== true) invalid(code)
  if ('after' in p) method === 'context.ls' || method === 'context.sharing' ? id(p.after, code) : integer(p.after, code)
  if ('limit' in p && integer(p.limit, code, 1) > 20) invalid(code)
  return structuredClone(p) as UserContextParamsMap[M]
}

function checkScanReceipt(p: Record<string, unknown>, code: Code) {
  integer(p.deliveryRevision,code)
  if (integer(p.through,code,1) <= integer(p.after,code) || integer(p.count,code,1) > 20 ||
      typeof p.version !== 'string' || !/^[a-f0-9]{64}$/.test(p.version)) invalid(code)
}

function subscription(value: unknown, input: UserContextParamsMap[UserContextMethod]) {
  const p = rpcRecord(value, ['subscriptionId','userId','source','target','scope','active','receiving','deliveryRevision','reviewed','pending','collectedAt','more','issue'], protocol)
  if (p.userId !== 'local' || typeof p.active !== 'boolean' || typeof p.pending !== 'boolean' || typeof p.more !== 'boolean') invalid()
  if ('receiving' in p && (typeof p.receiving !== 'boolean' || p.receiving && !p.active)) invalid()
  if ('deliveryRevision' in p) integer(p.deliveryRevision)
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
  if (method === 'context.share-link') {
    const p = rpcRecord(value,['url','agentSessionId','sequence','allowed','expiresAt'],protocol)
    const request = input as UserContextParamsMap['context.share-link']
    if (p.url !== request.url || p.agentSessionId !== request.agentSessionId ||
      p.sequence !== request.sequence || p.allowed !== request.allow) invalid()
    if (p.allowed) integer(p.expiresAt,protocol,1)
    else if (p.expiresAt !== null) invalid()
    return structuredClone(p) as UserContextResultMap[M]
  }
  if (method === 'context.read-link') {
    const p = rpcRecord(value,['url','sequence','kind','at','updatedAt','text','truncated','hasParent','hasThreadKey'],protocol)
    if (p.url !== (input as UserContextParamsMap['context.read-link']).url || !checkLink(p.url,protocol).messageId ||
        p.kind === 'document' || typeof p.text !== 'string' || p.text.length > 16384 ||
        typeof p.truncated !== 'boolean' || typeof p.hasParent !== 'boolean' || typeof p.hasThreadKey !== 'boolean') invalid()
    integer(p.sequence,protocol,1)
    integer(p.at)
    if ('updatedAt' in p) integer(p.updatedAt)
    checkMessageKind(p.kind)
    return structuredClone(p) as UserContextResultMap[M]
  }
  if (method === 'context.sharing') {
    const p = rpcRecord(value,['items','next'],protocol)
    if (!Array.isArray(p.items) || p.items.length > 50) invalid()
    const query = input as UserContextParamsMap['context.sharing']
    const seen = new Set([query.after])
    for (const row of p.items) {
      const item = rpcRecord(row,['subscription','hook','personal','latest'],protocol)
      const sub = subscription(item.subscription,query)
      const { target, subscriptionId, source } = sub
      if (!sub.active || sub.receiving === undefined || sub.deliveryRevision === undefined || seen.has(subscriptionId)) invalid()
      seen.add(subscriptionId)
      const personal = 'personal' in item ? parseHumanSource(item.personal) : undefined
      if (personal && !sameSource(personal.source,source)) invalid()
      const { hooks } = parseAutomationHookResult('automation.hooks',{hooks:[item.hook],next:null},{target,subscriptionId})
      const hook = hooks[0]!
      if (!sameSource(hook.source,source) || hook.context?.receiving !== sub.receiving ||
          hook.context.read !== (sub.scope?.read ?? 'full') || hook.context.archive !== !!sub.scope?.range ||
          hook.context.retention !== (personal?.retention ?? 'full')) invalid()
      if ('latest' in item) {
        const page = parseAutomationHookResult('automation.history',{events:[item.latest],next:null,buckets:[]},
          {target,from:0,to:Number.MAX_SAFE_INTEGER})
        if (page.events[0]!.subscriptionId !== subscriptionId) invalid()
      }
    }
    if (p.next !== null && id(p.next) !== p.items.at(-1)?.subscription.subscriptionId) invalid()
  } else if (method === 'context.ls') {
    const p = rpcRecord(value, ['subscriptions','next'], protocol)
    if (!Array.isArray(p.subscriptions) || p.subscriptions.length > 50) invalid()
    if ('subscriptionId' in input && (p.next !== null || p.subscriptions.length > 1)) invalid()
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
    parseContextSource(p.source); parsePublicContextSignal(p.event)
  } else if (method === 'context.resolve') {
    parseResolution(value, input as ContextResolve)
  } else if (method === 'context.scan') {
    const request = input as UserContextParamsMap['context.scan']
    const row = rpcRecord(value,['subscription','events','contexts','next','progress','receipt'],protocol)
    const sub = subscription(row.subscription, input)
    if (!sub.receiving || sub.deliveryRevision === undefined) invalid()
    const progress = integer(row.progress)
    const after = request.after ?? progress
    checkContextPreviews(row.events,row.next,after,request.limit,sub.scope?.range)
    checkEventContexts(row.contexts,sub,row.events)
    if (row.events.length) {
      const page = rpcRecord(row.receipt,['subscriptionId','stream','after','through','count','deliveryRevision','version'],protocol)
      checkScanReceipt(page,protocol)
      if (page.subscriptionId !== request.subscriptionId || page.stream !== request.stream ||
          page.deliveryRevision !== sub.deliveryRevision || page.after !== after ||
          page.through !== row.events.at(-1)!.sequence || page.count !== row.events.length) invalid()
    } else if (row.receipt !== null) invalid()
  } else if (method === 'context.commit-scan') {
    const request = input as ScanReceipt
    const row = rpcRecord(value,['subscriptionId','stream','through'],protocol)
    if (row.subscriptionId !== request.subscriptionId || row.stream !== request.stream || row.through !== request.through) invalid()
  } else if (method === 'context.events') {
    const request = input as UserContextParamsMap['context.events']
    const enriched = request.withContext === true
    const p = rpcRecord(value, enriched ? ['subscription','events','next','contexts'] : ['subscription','events','next'], protocol)
    const sub = subscription(p.subscription, input)
    checkContextPreviews(p.events,p.next,request.after ?? sub.reviewed,request.limit,sub.scope?.range)
    if (enriched) {
      checkEventContexts(p.contexts, sub, p.events as UserContextResultMap['context.events']['events'])
    } else if (sub.scope && sub.scope.read !== 'full') {
      for (const event of p.events as ContextSignal[]) {
        if (event.mentions || event.resources || event.threadId || event.parentId ||
          (sub.scope.read === 'metadata' || event.kind !== 'text') && event.text) invalid()
      }
    }
  } else if (method === 'context.disclose' || method === 'context.approve' || method === 'context.send' || method === 'context.inspect') {
    const action = input as Approval | Action
    const p = rpcRecord(value, ['subscriptionId','operationId','source','text','status','messageId','origin'], protocol)
    if (p.subscriptionId !== ref.subscriptionId || p.operationId !== action.operationId ||
      !['disclosed','approved','unknown','sent','revoked'].includes(id(p.status))) invalid()
    if (p.status === 'sent') id(p.messageId)
    else if (p.messageId !== null) invalid()
    const source = parseContextSource(p.source)
    body(p.text, protocol)
    if (p.status === 'disclosed' || 'origin' in p) origin(p.origin,p.subscriptionId,protocol)
    const original = p.origin as Origin | undefined
    if ('text' in action && (action.text !== p.text || !sameSource(source, action.source) ||
      action.origin?.subscriptionId !== original?.subscriptionId || action.origin?.sequence !== original?.sequence)) invalid()
  } else {
    const sub = subscription(value, input)
    if (method === 'context.delivery') {
      const change = input as UserContextParamsMap['context.delivery']
      if (!sub.active || sub.receiving !== change.receiving ||
        sub.deliveryRevision !== change.expectedRevision && sub.deliveryRevision !== change.expectedRevision + 1) invalid()
    }
    if (method === 'context.revoke' && sub.active || method === 'context.review' && sub.reviewed < (input as UserContextParamsMap['context.review']).sequence) invalid()
  }
  return value as UserContextResultMap[M]
}
