import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { parseMotePreferencesTarget, type MotePreferencesTarget } from './mote/preferences.js'
import { id, integer, parseContextSource, type ContextSource } from './context/human.js'

import type { UserContextCaller } from './context/amux.js'

export type AutomationHookEvent = 'group' | 'mention' | 'direct'
export type AutomationHookRule = {
  event: AutomationHookEvent; thread: 'shared' | 'reuse'; prompt: string
  debounceMs: number; maxWaitMs: number; revision: number
}
export type AutomationHookExecution = {
  event: AutomationHookEvent; count: number; revision: number
  status: 'pending' | 'accepted' | 'unknown' | 'cancelled' | 'completed' | 'failed'
  threadId?: string; agentSessionId?: string; issue?: string
}
/** The original enabled flag controls only calendar recording. Executions require explicit rules. */
type Home = { target: MotePreferencesTarget }
export type AutomationHook = { subscriptionId: string; source: ContextSource; enabled: boolean
  executable?: boolean; delegated?: boolean
  rules?: (AutomationHookRule & { enabled: boolean; issue?: string })[] }
export type AutomationHookReceipt = {
  id: number; at: number; subscriptionId: string; scheduleId: string; submissionId: string; through: number; execution?: AutomationHookExecution
}
export type AutomationHookBucket = { from: number; count: number; firstAt: number; lastAt: number }
export type AutomationHookParamsMap = {
  'automation.hooks': Home & { after?: string }
  'automation.hook': Home & { subscriptionId: string; enabled: boolean; rule?: AutomationHookRule; delegated?: boolean }
  'automation.history': Home & { from: number; to: number; bucketStarts?: number[]; before?: number; limit?: number }
}
export type AutomationHookResultMap = {
  'automation.hooks': { hooks: AutomationHook[]; next: string | null }
  'automation.hook': AutomationHook
  'automation.history': { events: AutomationHookReceipt[]; next: number | null; buckets: AutomationHookBucket[] }
}
export type AutomationHookMethod = keyof AutomationHookParamsMap
export type AutomationHookPort = {
  call<M extends AutomationHookMethod>(method: M, params: AutomationHookParamsMap[M],
    caller: UserContextCaller): Promise<AutomationHookResultMap[M]>
}
export const AUTOMATION_HOOK_METHODS = {
  'automation.hooks': 'short', 'automation.hook': 'short', 'automation.history': 'short'
} as const satisfies Record<AutomationHookMethod, 'short'>
export const isAutomationHookMethod = (value: unknown): value is AutomationHookMethod =>
  typeof value === 'string' && Object.hasOwn(AUTOMATION_HOOK_METHODS, value)

const request = 'INVALID_CONTROL_REQUEST'
const response = 'CONTROL_PROTOCOL_ERROR'
function invalid(code: typeof request | typeof response): never {
  throw new AgentMuxError('Expected an exact local Automation hook, history window and matching receipt.', code)
}

export function parseAutomationHookParams<M extends AutomationHookMethod>(method: M, value: unknown): AutomationHookParamsMap[M] {
  const keys = {
    'automation.hooks': ['target', 'after'],
    'automation.hook': ['target', 'subscriptionId', 'enabled', 'rule', 'delegated'],
    'automation.history': ['target', 'from', 'to', 'bucketStarts', 'before', 'limit']
  }
  if (!isAutomationHookMethod(method)) invalid(request)
  const p = rpcRecord(value, keys[method])
  if (parseMotePreferencesTarget(p.target).expectedResource.hostId !== 'local') invalid(request)
  if (method === 'automation.hook') {
    id(p.subscriptionId, request)
    if (typeof p.enabled !== 'boolean' || ('delegated' in p && (typeof p.delegated !== 'boolean' || 'rule' in p))) invalid(request)
    if ('rule' in p) checkRule(p.rule, request)
  } else if (method === 'automation.hooks') {
    if ('after' in p) id(p.after, request)
  } else {
    const from = integer(p.from, request), to = integer(p.to, request)
    if (from >= to) invalid(request)
    if ('bucketStarts' in p) {
      const starts = p.bucketStarts
      // The largest visible calendar grid (42 days with hourly cells) fits one request.
      if ('before' in p || 'limit' in p || !Array.isArray(starts) || starts[0] !== from || starts.length > 1024) invalid(request)
      let previous = from - 1
      for (const start of starts) {
        if (integer(start, request) <= previous || start >= to) invalid(request)
        previous = start
      }
    } else {
      if ('before' in p) integer(p.before, request, 1)
      if ('limit' in p && integer(p.limit, request, 1) > 50) invalid(request)
    }
  }
  return p as AutomationHookParamsMap[M]
}

function checkRule(value: unknown, code: typeof request | typeof response) {
  const item = rpcRecord(value, ['event','thread','prompt','debounceMs','maxWaitMs','revision',
    ...(code === response ? ['enabled','issue'] : [])], code)
  if (!['group','mention','direct'].some(key => key === item.event) ||
      item.thread !== 'reuse' && item.thread !== 'shared' || typeof item.prompt !== 'string' ||
      !item.prompt.trim() || item.prompt.length > 8192 || item.prompt.includes('\0') ||
      integer(item.maxWaitMs,code,1) > 3600000 || integer(item.debounceMs,code) > Number(item.maxWaitMs)) invalid(code)
  integer(item.revision,code,code === response ? 1 : 0)
  if (code === response && typeof item.enabled !== 'boolean') invalid(response)
  if ('issue' in item) id(item.issue,code)
  return item.event
}

function hook(value: unknown): AutomationHook {
  const item = rpcRecord(value, ['subscriptionId', 'source', 'enabled', 'delegated','executable','rules'], response)
  if (typeof item.enabled !== 'boolean' || ('delegated' in item && typeof item.delegated !== 'boolean') ||
      ('executable' in item && typeof item.executable !== 'boolean')) invalid(response)
  if ('rules' in item && (!Array.isArray(item.rules) || item.rules.length > 3 ||
      new Set(item.rules.map(rule => checkRule(rule,response))).size !== item.rules.length)) invalid(response)
  id(item.subscriptionId)
  parseContextSource(item.source)
  return item as AutomationHook
}

function execution(value: unknown) {
  const e = rpcRecord(value,['event','count','status','threadId','agentSessionId','revision','issue'],response)
  if (!['group','mention','direct'].some(key => e.event === key) ||
      !['pending','accepted','unknown','cancelled','completed','failed'].some(key => e.status === key)) invalid(response)
  integer(e.count,response,1)
  integer(e.revision,response,1)
  for (const key of ['threadId','agentSessionId','issue']) if (key in e) id(e[key])
  if (('threadId' in e) !== ('agentSessionId' in e) ||
      (e.status === 'accepted' || e.status === 'completed') && !e.threadId) invalid(response)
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
  if (method === 'automation.history' && 'from' in input)
    return history(value, input) as AutomationHookResultMap[M]
  if (method === 'automation.hook' && 'enabled' in input) {
    const result = hook(value)
    if (result.subscriptionId !== input.subscriptionId || input.delegated !== undefined && !!result.delegated !== input.delegated) invalid(response)
    if (input.rule) {
      const saved = result.rules?.find(rule => rule.event === input.rule!.event)
      if (!saved || saved.enabled !== input.enabled || saved.revision !== input.rule.revision + 1 ||
          saved.prompt !== input.rule.prompt || saved.thread !== input.rule.thread ||
          saved.debounceMs !== input.rule.debounceMs || saved.maxWaitMs !== input.rule.maxWaitMs) invalid(response)
    } else if (input.delegated === undefined && result.enabled !== input.enabled) invalid(response)
    return result as AutomationHookResultMap[M]
  }
  if (method !== 'automation.hooks') invalid(response)
  const page = rpcRecord(value, ['hooks', 'next'], response)
  if (!Array.isArray(page.hooks) || page.hooks.length > 50) invalid(response)
  const hooks = page.hooks.map(hook)
  if (new Set(hooks.map(item => item.subscriptionId)).size !== hooks.length ||
      ('after' in input && hooks.some(item => item.subscriptionId === input.after)) ||
      (page.next !== null && (!hooks.length || page.next !== hooks.at(-1)?.subscriptionId))) invalid(response)
  return page as AutomationHookResultMap[M]
}
