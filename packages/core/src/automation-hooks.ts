import { isConversationName } from './context/discovery.js'
import { parseAutomationConversationTarget, sameAutomationConversation, type AutomationConversationChoice, type AutomationConversationTarget } from './automation-conversation.js'
import { isMoteScheduleThreadPolicy } from './mote/scheduled-work.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { parseMotePreferencesTarget, type MotePreferencesTarget } from './mote/preferences.js'
import { validAutomationKey, contextEvents, hookStatuses, id, integer, parsePublicContextSignal, type ContextSignal, parseContextSource, type ContextSource } from './context/human.js'

import { checkMatterQuery, checkMatterRequest, parseMatter, parseMatters,
  type AutomationMatter, type AutomationMatterPage, type AutomationMatterQuery, type AutomationMatterRequest } from './automation-matters.js'
export type { AutomationCommitment, AutomationMatterPlan, AutomationMatter, AutomationMatterFilter, AutomationMatterQuery,
  AutomationMatterRequest, AutomationMatterPage } from './automation-matters.js'
import type { UserContextCaller } from './context/amux.js'

export type AutomationHookEvent = typeof contextEvents[number]
/** Additional execution choice granted by the person for one live subscription.
 * Omission retains the original count-only Thread delegation. */
export type DelegatedHookObservation = 'main' | 'hits' | 'around'

export type AutomationHookRule = AutomationConversationChoice & {
  /** Only the person may select triage in their private Main. Omission preserves original rules. */
  triage?: {
    followUpMs: number
    shortcuts?: { key: string; prompt: string }[]
    excludedSenderIds?: string[]
  }
  access?: 'hits' | 'around'
  event: AutomationHookEvent; prompt: string
  debounceMs: number; maxWaitMs: number; revision: number
}
export type AutomationHookExecution = {
  observingUntil?: number
  following?: number
  destination?: AutomationConversationTarget
  event: AutomationHookEvent; count: number; revision: number
  status: typeof hookStatuses[number]
  threadId?: string; agentSessionId?: string; issue?: string
}
/** The original enabled flag controls only calendar recording. Executions require explicit rules. */
type Home = { target: MotePreferencesTarget }
type HookContext = { receiving: boolean; read: 'full' | 'summary' | 'metadata'; retention: 'full' | 'metadata'; archive: boolean }
export type AutomationHook = {
  displayName?: string
  /** The local user's current limits on future arrivals. Saved rules alone do not start delivery. */
  context?: HookContext
  subscriptionId: string; source: ContextSource; enabled: boolean
  /** If omitted, this source uses the standard chat events. */
  eventTypes?: AutomationHookEvent[]
  triageSupported?: true
  executable?: boolean; delegated?: boolean; delegatedObservation?: DelegatedHookObservation
  rules?: (AutomationHookRule & { enabled: boolean; issue?: string; managedByMain?: true })[] }
export type AutomationHookReceipt = {
  id: number; at: number; subscriptionId: string; scheduleId: string; submissionId: string; through: number; execution?: AutomationHookExecution
}
export type AutomationHookBucket = { from: number; count: number; firstAt: number; lastAt: number }
type HitAddress = Home & { receiptId:number }
export type AutomationHit = { sequence:number; state:'current'|'unavailable'; preview?:string; issue?:string; truncated?:boolean }
const previewOutcomes = ['match','unsupported','no-rule','paused','not-receiving','insufficient-access',
  'collection-required','unlisted-key','excluded','unconfirmed'] as const
const reactionReasons = ['before-start','unlisted-key','original-unavailable','withdrawn','previously-handled','duplicate','matched'] as const
/** A hypothetical native event and the last confirmed observation are independent.
 * Neither is an instruction to collect a page, create work or post a reply. */
export type AutomationHookSample = { event:AutomationHookEvent; key?:string; senderId?:string }
export type AutomationHookPreview = {
  outcome:typeof previewOutcomes[number]
  ruleEvent?:AutomationHookEvent
  latest?:{
    reason:typeof reactionReasons[number]; key:string; at:number; sequence:number; revision:number
    receiptId?:number; execution?:AutomationHookExecution
  }
}
type IntakeAddress = { adapterId:string; accountId:string; event:'command'|'direct' }
export type AutomationIntakePolicy = {
  enabled:boolean; revision:number; mode:'continuous'|'snapshot'|'temporary'
  prompt:string; triage:NonNullable<AutomationHookRule['triage']>
}
export type AutomationHookParamsMap = {
  'automation.matters': Home & AutomationMatterQuery
  'automation.matter': Home & AutomationMatterRequest
  'automation.intake': Home & IntakeAddress & {policy?:AutomationIntakePolicy}
  'automation.hits': HitAddress & { after?:number; limit?:number }
  'automation.hit': HitAddress & { sequence:number; before?:number; after?:number }
  'automation.hooks': Home & { after?: string; subscriptionId?: string; preview?:AutomationHookSample }
  'automation.hook': Home & {
    subscriptionId: string; enabled: boolean; rule?: AutomationHookRule; delegated?: boolean; delegatedObservation?: DelegatedHookObservation
    /** A local user can require a new live rule to match the reviewed subscription limits at commit. */
    expectedContext?: HookContext
    followUp?: { receiptId: number; action: 'stop' | 'renew' }
  }
  'automation.history': Home & { from: number; to: number; bucketStarts?: number[]; before?: number; limit?: number; subscriptionId?: string }
}
export type AutomationHookResultMap = {
  'automation.matters': AutomationMatterPage
  'automation.matter': AutomationMatter
  'automation.intake': IntakeAddress & {
    supported:boolean; policy?:AutomationIntakePolicy; active:number; checkedAt?:number; issue?:string
  }
  'automation.hits': { receiptId:number; source:ContextSource; items:AutomationHit[]; next:number|null }
  'automation.hit': { receiptId:number; source:ContextSource; hit:AutomationHit; event?:ContextSignal; neighbors?:AutomationHit[] }
  'automation.hooks': { hooks: AutomationHook[]; next: string | null; preview?:AutomationHookPreview }
  'automation.hook': AutomationHook
  'automation.history': { events: AutomationHookReceipt[]; next: number | null; buckets: AutomationHookBucket[] }
}
export type AutomationHookMethod = keyof AutomationHookParamsMap
export type AutomationHookPort = {
  call<M extends AutomationHookMethod>(method: M, params: AutomationHookParamsMap[M],
    caller: UserContextCaller): Promise<AutomationHookResultMap[M]>
}
export const AUTOMATION_HOOK_METHODS = {
  'automation.matters':'short', 'automation.matter':'short', 'automation.intake':'short',
  'automation.hits':'short', 'automation.hit':'short', 'automation.hooks': 'short', 'automation.hook': 'short', 'automation.history': 'short'
} as const satisfies Record<AutomationHookMethod, 'short'>
export const isAutomationHookMethod = (value: unknown): value is AutomationHookMethod =>
  typeof value === 'string' && Object.hasOwn(AUTOMATION_HOOK_METHODS, value)

const request = 'INVALID_CONTROL_REQUEST'
const response = 'CONTROL_PROTOCOL_ERROR'
function invalid(code: typeof request | typeof response): never {
  throw new AgentMuxError('Expected an exact local Automation hook, history window and matching receipt.', code)
}

function checkDelegation(item: Record<string, unknown>, code: typeof request | typeof response) {
  if ('delegated' in item && typeof item.delegated !== 'boolean') invalid(code)
  if ('delegatedObservation' in item && (item.delegated !== true ||
      !['main', 'hits', 'around'].includes(id(item.delegatedObservation, code)))) invalid(code)
}

export function parseAutomationHookParams<M extends AutomationHookMethod>(method: M, value: unknown): AutomationHookParamsMap[M] {
  const keys = {
    'automation.matters':['target','filter','before','limit'],
    'automation.matter':['target','receiptId','change'],
    'automation.intake':['target','adapterId','accountId','event','policy'],
    'automation.hits':['target','receiptId','after','limit'],
    'automation.hit':['target','receiptId','sequence','before','after'],
    'automation.hooks': ['target', 'after', 'subscriptionId', 'preview'],
    'automation.hook': ['target', 'subscriptionId', 'enabled', 'rule', 'delegated', 'delegatedObservation', 'expectedContext', 'followUp'],
    'automation.history': ['target', 'from', 'to', 'bucketStarts', 'before', 'limit', 'subscriptionId']
  }
  if (!isAutomationHookMethod(method)) invalid(request)
  const p = rpcRecord(value, keys[method])
  if (parseMotePreferencesTarget(p.target).expectedResource.hostId !== 'local') invalid(request)
  if (method === 'automation.matters') checkMatterQuery(p)
  else if (method === 'automation.matter') checkMatterRequest(p)
  else if (method === 'automation.intake') {
    id(p.adapterId,request); id(p.accountId,request)
    if (p.event !== 'direct' && p.event !== 'command') invalid(request)
    if ('policy' in p) intakePolicy(p.policy,p.event,request)
  } else if (method === 'automation.hits' || method === 'automation.hit') {
    integer(p.receiptId,request,1)
    if (method === 'automation.hit') {
      integer(p.sequence,request,1)
      for (const k of ['before','after']) if (k in p && integer(p[k],request) > 5) invalid(request)
    } else {
      if ('limit' in p && integer(p.limit,request,1)>20) invalid(request)
      if ('after' in p) integer(p.after,request)
    }
  } else if (method === 'automation.hook') {
    id(p.subscriptionId, request)
    checkDelegation(p, request)
    if (typeof p.enabled !== 'boolean' || 'delegated' in p && 'rule' in p) invalid(request)
    if ('followUp' in p) {
      if (!p.enabled || 'rule' in p || 'delegated' in p || 'expectedContext' in p) invalid(request)
      const operation = rpcRecord(p.followUp, ['receiptId', 'action'])
      integer(operation.receiptId, request, 1)
      if (operation.action !== 'stop' && operation.action !== 'renew') invalid(request)
    }
    if ('rule' in p) checkRule(p.rule, request)
    if ('expectedContext' in p) {
      const expected = checkContext(p.expectedContext, request)
      if (!p.enabled || (p.rule as AutomationHookRule | undefined)?.revision !== 0 ||
          !expected.receiving || expected.archive) invalid(request)
    }
  } else if (method === 'automation.hooks') {
    if ('subscriptionId' in p) {
      if ('after' in p) invalid(request)
      id(p.subscriptionId, request)
    }
    if ('after' in p) id(p.after, request)
    if ('preview' in p) {
      if (!('subscriptionId' in p)) invalid(request)
      const sample=rpcRecord(p.preview,['event','key','senderId'])
      if (!contextEvents.some(event=>event===sample.event)) invalid(request)
      if (sample.event==='command' || sample.event==='reaction') {
        if (!validAutomationKey(sample.event,id(sample.key,request))) invalid(request)
      } else if ('key' in sample) invalid(request)
      if ('senderId' in sample) {
        if (sample.event!=='direct') invalid(request)
        id(sample.senderId,request)
      }
    }
  } else {
    const from = integer(p.from, request), to = integer(p.to, request)
    if (from >= to) invalid(request)
    if ('bucketStarts' in p) {
      const starts = p.bucketStarts
      // The largest visible calendar grid (42 days with hourly cells) fits one request.
      if ('before' in p || 'limit' in p || 'subscriptionId' in p || !Array.isArray(starts) || starts[0] !== from || starts.length > 1024) invalid(request)
      let previous = from - 1
      for (const start of starts) {
        if (integer(start, request) <= previous || start >= to) invalid(request)
        previous = start
      }
    } else {
      if ('subscriptionId' in p) id(p.subscriptionId, request)
      if ('before' in p) integer(p.before, request, 1)
      if ('limit' in p && integer(p.limit, request, 1) > 50) invalid(request)
    }
  }
  return p as AutomationHookParamsMap[M]
}

function checkRule(value: unknown, code: typeof request | typeof response) {
  const item = rpcRecord(value, ['event','access','thread','destination','prompt','debounceMs','maxWaitMs','revision','triage',
    ...(code === response ? ['enabled','issue','managedByMain'] : [])], code)
  let destination: AutomationConversationTarget | undefined
  if ('destination' in item) {
    if ('thread' in item) invalid(code)
    destination = parseAutomationConversationTarget(item.destination, code)
  } else if (!isMoteScheduleThreadPolicy(item.thread)) invalid(code)
  if ('access' in item && (item.thread !== 'reuse' || item.access !== 'hits' && item.access !== 'around')) invalid(code)
  if ('triage' in item) {
    if (destination?.kind !== 'mote' || 'managedByMain' in item) invalid(code)
    checkTriage(item.triage, item.event, code)
  } else if (typeof item.event!=='string' || ['command','reaction','broadcast','document-mention'].includes(item.event)) invalid(code)
  if (!contextEvents.some(key => key === item.event) ||
      typeof item.prompt !== 'string' ||
      !item.prompt.trim() || item.prompt.length > 8192 || item.prompt.includes('\0') ||
      integer(item.maxWaitMs,code,1) > 3600000 || integer(item.debounceMs,code) > Number(item.maxWaitMs)) invalid(code)
  integer(item.revision,code,code === response ? 1 : 0)
  if (code === response && typeof item.enabled !== 'boolean') invalid(response)
  if ('managedByMain' in item && (item.managedByMain !== true ||
      !item.access && destination?.kind !== 'mote')) invalid(code)
  if ('issue' in item) id(item.issue,code)
  return item.event
}

function checkTriage(value: unknown, event: unknown, code: typeof request | typeof response) {
  const options = rpcRecord(value, ['followUpMs','shortcuts','excludedSenderIds'], code)
  const duration = integer(options.followUpMs,code)
  if (duration && (duration < 60_000 || duration > 86_400_000)) invalid(code)
  if ('excludedSenderIds' in options) {
    const ids = options.excludedSenderIds
    if (event !== 'direct' || !Array.isArray(ids) || !ids.length || ids.length > 100 ||
        new Set(ids.map(entry => id(entry,code))).size !== ids.length) invalid(code)
  }
  if (event === 'command' || event === 'reaction') {
    const choices = options.shortcuts
    if (!Array.isArray(choices) || !choices.length || choices.length > 20) invalid(code)
    const seen = new Set<string>()
    for (const choice of choices) {
      const item = rpcRecord(choice, ['key','prompt'], code)
      const key = id(item.key, code)
      if (!validAutomationKey(event, key) || seen.has(key) || typeof item.prompt !== 'string' ||
          !item.prompt.trim() || item.prompt.length > 2000 || item.prompt.includes('\0')) invalid(code)
      seen.add(key)
    }
  } else if ('shortcuts' in options) invalid(code)
}

function sameTriage(a: AutomationHookRule['triage'], b: AutomationHookRule['triage']) {
  if (!a || !b) return a === b
  const { shortcuts = [], excludedSenderIds = [] } = a
  return a.followUpMs === b.followUpMs &&
    shortcuts.length === (b.shortcuts?.length ?? 0) &&
    shortcuts.every(({key, prompt}, i) => key === b.shortcuts?.[i]?.key && prompt === b.shortcuts[i]!.prompt) &&
    excludedSenderIds.length === (b.excludedSenderIds?.length ?? 0) &&
    excludedSenderIds.every((key,i) => key === b.excludedSenderIds?.[i])
}

function intakePolicy(value:unknown,event:unknown,code:typeof request|typeof response) {
  const p=rpcRecord(value,['enabled','revision','mode','prompt','triage'],code)
  integer(p.revision,code,code===response ? 1 : 0)
  if (typeof p.enabled!=='boolean' || !['continuous','snapshot','temporary'].includes(id(p.mode,code)) ||
      typeof p.prompt!=='string' || !p.prompt.trim() || p.prompt.length>8192 || p.prompt.includes('\0')) invalid(code)
  checkTriage(p.triage,event,code)
  if (!(p.triage as AutomationIntakePolicy['triage']).followUpMs) invalid(code)
  return p as AutomationIntakePolicy
}

function checkContext(value: unknown, code: typeof request | typeof response): HookContext {
  const view = rpcRecord(value, ['receiving','read','retention','archive'], code)
  if (typeof view.receiving !== 'boolean' || typeof view.archive !== 'boolean' ||
      !['metadata','summary','full'].includes(id(view.read, code)) ||
      view.retention !== 'full' && view.retention !== 'metadata') invalid(code)
  return view as HookContext
}

export function sameAutomationHookContext(expected: HookContext, current: HookContext | undefined) {
  return current?.receiving === expected.receiving && current.read === expected.read &&
    current.retention === expected.retention && current.archive === expected.archive
}

function hook(value: unknown): AutomationHook {
  const item = rpcRecord(value, ['subscriptionId', 'source', 'displayName', 'enabled', 'delegated','delegatedObservation','executable','eventTypes','rules','context','triageSupported'], response)
  if ('displayName' in item && !isConversationName(item.displayName)) invalid(response)
  if ('triageSupported' in item && item.triageSupported !== true) invalid(response)
  if ('context' in item) checkContext(item.context, response)
  checkDelegation(item, response)
  if (typeof item.enabled !== 'boolean' ||
      ('executable' in item && typeof item.executable !== 'boolean')) invalid(response)
  if ('eventTypes' in item && (!Array.isArray(item.eventTypes) || !item.eventTypes.length ||
      item.eventTypes.length > contextEvents.length || new Set(item.eventTypes).size !== item.eventTypes.length ||
      item.eventTypes.some(value => !contextEvents.some(event => event === value)))) invalid(response)
  if ('rules' in item && (!Array.isArray(item.rules) || item.rules.length > contextEvents.length ||
      new Set(item.rules.map(rule => checkRule(rule,response))).size !== item.rules.length)) invalid(response)
  id(item.subscriptionId)
  parseContextSource(item.source)
  return item as AutomationHook
}

function execution(value: unknown) {
  const e = rpcRecord(value,['event','count','status','threadId','agentSessionId','revision','issue','destination','observingUntil','following'],response)
  for (const key of ['observingUntil','following']) if (key in e) integer(e[key], response, 1)
  if (!contextEvents.some(key => e.event === key) ||
      !hookStatuses.some(key => e.status === key)) invalid(response)
  integer(e.count,response,1)
  integer(e.revision,response,1)
  for (const key of ['threadId','agentSessionId','issue']) if (key in e) id(e[key])
  const target = 'destination' in e ? parseAutomationConversationTarget(e.destination,response) : undefined
  if (target && target.kind !== 'thread') {
    if ('threadId' in e) invalid(response)
  } else if (('threadId' in e) !== ('agentSessionId' in e) ||
      (target && e.threadId && target.threadId !== e.threadId)) invalid(response)
  if ((e.status === 'accepted' || e.status === 'completed') && !e.agentSessionId) invalid(response)
}

function history(value: unknown, input: AutomationHookParamsMap['automation.history']) {
  const page = rpcRecord(value, ['events', 'next', 'buckets'], response)
  const { events, buckets, next } = page
  const { from, to, before, bucketStarts, limit = 20 } = input
  if (!Array.isArray(events) || !Array.isArray(buckets)) invalid(response)
  if (bucketStarts) {
    if (events.length || next !== null || buckets.length > bucketStarts.length) invalid(response)
    let index = 0
    for (const value of buckets) {
      const b = rpcRecord(value, ['from', 'count', 'firstAt', 'lastAt'], response)
      integer(b.count, response, 1)
      const start = integer(b.from), first = integer(b.firstAt), last = integer(b.lastAt)
      while (index < bucketStarts.length && bucketStarts[index]! < start) index++
      if (bucketStarts[index] !== start || first < start || first > last || last >= (bucketStarts[index + 1] ?? to)) invalid(response)
      index++
    }
  } else {
    if (buckets.length || events.length > limit) invalid(response)
    let previous = before
    for (const value of events) {
      const event = rpcRecord(value, ['id', 'at', 'subscriptionId', 'scheduleId', 'submissionId', 'through', 'execution'], response)
      if ('execution' in event) execution(event.execution)
      id(event.subscriptionId); id(event.scheduleId); id(event.submissionId)
      if (input.subscriptionId !== undefined && event.subscriptionId !== input.subscriptionId) invalid(response)
      integer(event.through, response, 1)
      const key = integer(event.id, response, 1), at = integer(event.at)
      if (at < from || at >= to || (previous !== undefined && key >= previous)) invalid(response)
      previous = key
    }
    if (next !== null && (events.length !== limit || next !== previous)) invalid(response)
  }
  return page
}

export function parseAutomationHookResult<M extends AutomationHookMethod>(method: M, value: unknown,
  input: AutomationHookParamsMap[M]): AutomationHookResultMap[M] {
  if (method==='automation.matters') return parseMatters(value,input as AutomationMatterQuery) as AutomationHookResultMap[M]
  if (method==='automation.matter' && 'receiptId' in input) return parseMatter(value,input) as AutomationHookResultMap[M]
  if (method==='automation.intake' && 'accountId' in input) {
    const result=rpcRecord(value,['adapterId','accountId','event','policy','active','supported','checkedAt','issue'],response)
    if (result.adapterId!==input.adapterId || result.accountId!==input.accountId || result.event!==input.event ||
        typeof result.supported!=='boolean') invalid(response)
    integer(result.active,response)
    if ('checkedAt' in result) integer(result.checkedAt,response)
    if ('issue' in result) id(result.issue,response)
    const saved='policy' in result ? intakePolicy(result.policy,input.event,response) : undefined
    const expected=input.policy
    if (expected && (!saved || saved.revision!==expected.revision+1 || saved.enabled!==expected.enabled ||
        saved.mode!==expected.mode || saved.prompt!==expected.prompt || !sameTriage(saved.triage,expected.triage))) invalid(response)
    return result as AutomationHookResultMap[M]
  }
  if ('receiptId' in input) {
    const one = 'sequence' in input
    const data = rpcRecord(value,['receiptId','source',...(one ? ['hit','event','neighbors'] : ['items','next'])],response)
    if (input.receiptId !== data.receiptId) invalid(response)
    parseContextSource(data.source)
    const check = (hit:unknown) => {
      const h = rpcRecord(hit,['sequence','state','preview','issue','truncated'],response)
      if (h.state !== 'current' && h.state !== 'unavailable' ||
          'preview' in h && (h.state !== 'current' || typeof h.preview !== 'string' || h.preview.length>240) ||
          'truncated' in h && typeof h.truncated !== 'boolean') invalid(response)
      if ('issue' in h) id(h.issue)
      return integer(h.sequence,response,1)
    }
    if (one) {
      if (check(data.hit) !== input.sequence) invalid(response)
      if ('event' in data) {
        if ((data.hit as AutomationHit).state !== 'current') invalid(response)
        parsePublicContextSignal(data.event)
      }
      if ('neighbors' in data) {
        if (!Array.isArray(data.neighbors)) invalid(response)
        let left = 0, right = 0, last = 0
        for (const hit of data.neighbors) {
          const seq = check(hit)
          if (seq === input.sequence || seq <= last) invalid(response)
          last = seq
          if (seq<input.sequence) left++
          else right++
        }
        if (left > (input.before ?? 0) || right > (input.after ?? 0)) invalid(response)
      }
    } else {
      const query = input as AutomationHookParamsMap['automation.hits']
      const limit = query.limit ?? 10
      if (!Array.isArray(data.items) || data.items.length>limit) invalid(response)
      let last = query.after ?? 0
      for (const hit of data.items) {
        const seq = check(hit)
        if (seq<=last) invalid(response)
        last=seq
      }
      if (data.next !== null && (data.items.length !== limit || data.next !== last)) invalid(response)
    }
    return data as AutomationHookResultMap[M]
  }
  if (method === 'automation.history' && 'from' in input)
    return history(value, input) as AutomationHookResultMap[M]
  if (method === 'automation.hook' && 'enabled' in input) {
    const result = hook(value)
    if (input.expectedContext && !sameAutomationHookContext(input.expectedContext, result.context)) invalid(response)
    if (result.subscriptionId !== input.subscriptionId || input.delegated !== undefined &&
        (!!result.delegated !== input.delegated || result.delegatedObservation !== input.delegatedObservation)) invalid(response)
    if (input.rule) {
      const saved = result.rules?.find(rule => rule.event === input.rule!.event)
      if (!saved || saved.enabled !== input.enabled || saved.revision !== input.rule.revision + 1 ||
          !sameTriage(saved.triage,input.rule.triage) || saved.access !== input.rule.access || saved.prompt !== input.rule.prompt || saved.thread !== input.rule.thread ||
          !sameAutomationConversation(saved.destination, input.rule.destination) ||
          saved.debounceMs !== input.rule.debounceMs || saved.maxWaitMs !== input.rule.maxWaitMs) invalid(response)
    } else if (!input.followUp && input.delegated === undefined && result.enabled !== input.enabled) invalid(response)
    return result as AutomationHookResultMap[M]
  }
  if (method !== 'automation.hooks') invalid(response)
  const sample = (input as AutomationHookParamsMap['automation.hooks']).preview
  const page = rpcRecord(value, ['hooks', 'next',...(sample ? ['preview'] : [])], response)
  if (!Array.isArray(page.hooks) || page.hooks.length > 50) invalid(response)
  const hooks = page.hooks.map(hook)
  if (sample && hooks.length) {
    if (hooks.length!==1 || !hooks[0]!.context) invalid(response)
    const result=rpcRecord(page.preview,['outcome','ruleEvent','latest'],response)
    if (!previewOutcomes.some(outcome=>outcome===result.outcome)) invalid(response)
    const selected=hooks[0]!.rules?.find(row=>row.enabled && row.event===result.ruleEvent)
    if (result.outcome==='match' && !selected || 'ruleEvent' in result && (!selected ||
        selected.event!==sample.event && !(selected.event==='group' &&
          (sample.event==='mention' || sample.event==='broadcast' && !selected.triage)))) invalid(response)
    if ('latest' in result) {
      const last=rpcRecord(result.latest,['reason','key','at','sequence','revision','receiptId','execution'],response)
      if (sample.event!=='reaction' || selected?.event!=='reaction' || last.revision!==selected.revision ||
          !reactionReasons.some(reason=>reason===last.reason) || !validAutomationKey('reaction',id(last.key,response))) invalid(response)
      integer(last.at,response)
      integer(last.sequence,response,1)
      if (last.reason==='matched' || last.reason==='duplicate') {
        integer(last.receiptId,response,1)
        execution(last.execution)
        if ((last.execution as AutomationHookExecution).event!=='reaction' ||
            (last.execution as AutomationHookExecution).revision!==last.revision) invalid(response)
      } else if ('receiptId' in last || 'execution' in last) invalid(response)
    }
  } else if ('preview' in page) invalid(response)
  if ('subscriptionId' in input && (page.next !== null || hooks.some(h => h.subscriptionId !== input.subscriptionId))) invalid(response)
  if (new Set(hooks.map(item => item.subscriptionId)).size !== hooks.length ||
      ('after' in input && hooks.some(item => item.subscriptionId === input.after)) ||
      (page.next !== null && (!hooks.length || page.next !== hooks.at(-1)?.subscriptionId))) invalid(response)
  return page as AutomationHookResultMap[M]
}
