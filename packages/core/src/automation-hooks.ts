import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { parseMotePreferencesTarget, type MotePreferencesTarget } from './mote/preferences.js'
import { id, integer, parseContextSource, type ContextSource } from './context/human.js'

/** Event rules refer to an existing grant. An occurrence is a calendar entry, never a new input. */
type Home = { target: MotePreferencesTarget }
export type AutomationHook = { subscriptionId: string; source: ContextSource; enabled: boolean }
export type AutomationHookReceipt = {
  id: number; at: number; subscriptionId: string; scheduleId: string; submissionId: string; through: number
}
export type AutomationHookBucket = { from: number; count: number; firstAt: number; lastAt: number }
export type AutomationHookParamsMap = {
  'automation.hooks': Home & { after?: string }
  'automation.hook': Home & { subscriptionId: string; enabled: boolean }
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
    caller: { assertCurrent(): Promise<void>; signal?: AbortSignal }): Promise<AutomationHookResultMap[M]>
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
    'automation.hook': ['target', 'subscriptionId', 'enabled'],
    'automation.history': ['target', 'from', 'to', 'bucketStarts', 'before', 'limit']
  }
  if (!isAutomationHookMethod(method)) invalid(request)
  const p = rpcRecord(value, keys[method])
  if (parseMotePreferencesTarget(p.target).expectedResource.hostId !== 'local') invalid(request)
  if (method === 'automation.hook') {
    id(p.subscriptionId, request)
    if (typeof p.enabled !== 'boolean') invalid(request)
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

function hook(value: unknown): AutomationHook {
  const item = rpcRecord(value, ['subscriptionId', 'source', 'enabled'], response)
  if (typeof item.enabled !== 'boolean') invalid(response)
  return { subscriptionId: id(item.subscriptionId), source: parseContextSource(item.source), enabled: item.enabled }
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
      const event = rpcRecord(value, ['id', 'at', 'subscriptionId', 'scheduleId', 'submissionId', 'through'], response)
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
    if (result.subscriptionId !== input.subscriptionId || result.enabled !== input.enabled) invalid(response)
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
