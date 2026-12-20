import { rpcRecord } from '../rpc-data.js'
import { id, integer, invalid, parseContextRange, parsePublicContextSignal, parseContextSource, protocol, sameSource,
  type Code, type ContextRange, type ContextSignal, type ContextSource } from './human.js'
import { parseHumanSource, type HumanSource } from './human-sources.js'
import type { ContextReadScope } from './amux.js'

export type ContextReference = { source: ContextSource; sequence: number }
type Item = { ref: ContextReference; event: ContextSignal; truncated: boolean }
export type ContextQuery = {
  sources: ContextSource[]
  range?: ContextRange
  after?: number
  limit?: number
  read?: ContextReadScope['read']
  /** Exact archived reference. Does not prove a native mention or authorize an action. */
  mention?: string
  parentId?: string
  threadId?: string
}
export type ContextQueryResult = {
  sources: HumanSource[]
  items: Item[]
  /** Last examined local sequence, even on an empty filtered page. Reuse with the same query. */
  through: number
  /** Number of identical archived copies passed over on this page. */
  copies?: number
  more: boolean
}
export type ContextAround = { ref: ContextReference; before?: number; after?: number }
export type ContextAroundResult = { items: Item[]; moreBefore: boolean; moreAfter: boolean }

const request = 'INVALID_CONTROL_REQUEST'
function reference(raw: unknown, code: Code): ContextReference {
  const p = rpcRecord(raw,['source','sequence'],code)
  return { source: parseContextSource(p.source,code), sequence: integer(p.sequence,code,1) }
}

export function parseQuery(raw: unknown): ContextQuery {
  const p = rpcRecord(raw,['sources','range','after','limit','read','mention','parentId','threadId'],request)
  if (!Array.isArray(p.sources) || !p.sources.length || p.sources.length > 8) invalid(request)
  const seen = new Set<string>()
  for (const source of p.sources) {
    const key = JSON.stringify(parseContextSource(source,request))
    if (seen.has(key)) invalid(request)
    seen.add(key)
  }
  if ('range' in p) parseContextRange(p.range,request)
  if ('after' in p) integer(p.after,request)
  if ('limit' in p && integer(p.limit,request,1) > 20) invalid(request)
  if ('read' in p && p.read !== 'metadata' && p.read !== 'summary' && p.read !== 'full') invalid(request)
  for (const field of ['mention','parentId','threadId']) if (field in p) id(p[field],request)
  return structuredClone(p) as ContextQuery
}

export function parseAround(raw: unknown): ContextAround {
  const p = rpcRecord(raw,['ref','before','after'],request)
  reference(p.ref,request)
  for (const field of ['before','after']) if (field in p && integer(p[field],request) > 5) invalid(request)
  return structuredClone(p) as ContextAround
}

function item(raw: unknown, read: ContextReadScope['read']): Item {
  const p = rpcRecord(raw,['ref','event','truncated'],protocol)
  const ref = reference(p.ref,protocol)
  const event = parsePublicContextSignal(p.event)
  if (typeof p.truncated !== 'boolean' || event.text.length > 240 || p.truncated && event.text.length !== 240) invalid()
  if (read !== 'full') {
    rpcRecord(event,['id','kind','at','senderId','text','deleted','retained'],protocol)
    if (event.text && (read !== 'summary' || event.kind !== 'text')) invalid()
  }
  return { ref,event,truncated:p.truncated }
}

export function parseQueryResult(raw: unknown, input: ContextQuery): ContextQueryResult {
  const p = rpcRecord(raw,['sources','items','through','more','copies'],protocol)
  const through = integer(p.through)
  const after = input.after ?? 0, limit = input.limit ?? 10, read = input.read ?? 'summary'
  if (!Array.isArray(p.sources) || p.sources.length !== input.sources.length ||
      !Array.isArray(p.items) || p.items.length > limit || typeof p.more !== 'boolean' ||
      through < after || p.more && through === after) invalid()
  for (const [i,row] of p.sources.entries()) {
    if (!sameSource(parseHumanSource(row).source,input.sources[i]!)) invalid()
  }
  let last = after
  for (const row of p.items) {
    const { ref,event } = item(row,read)
    if (!input.sources.some(source => sameSource(ref.source,source)) || ref.sequence <= last || ref.sequence > through) invalid()
    if (input.range && (event.at < input.range.from || event.at >= input.range.to)) invalid()
    if (read === 'full' && (input.mention && !event.mentions?.includes(input.mention) ||
        input.parentId && event.parentId !== input.parentId || input.threadId && event.threadId !== input.threadId)) invalid()
    last = ref.sequence
  }
  // Only multiple selected sources in one chat can yield skipped native copies.
  const copies = 'copies' in p ? integer(p.copies,protocol,1) : 0
  if (copies && (new Set(input.sources.map(s => s.channelId)).size === input.sources.length ||
      copies + p.items.length > Math.min(100,through - after))) invalid()
  if (last !== through && (p.items.length === limit || !(input.range || input.mention || input.parentId || input.threadId || copies))) invalid()
  return raw as ContextQueryResult
}

export function parseAroundResult(raw: unknown, input: ContextAround, sharedRead?: ContextReadScope['read']): ContextAroundResult {
  const p = rpcRecord(raw,['items','moreBefore','moreAfter'],protocol)
  const fallback = sharedRead ? 0 : 2
  const before = input.before ?? fallback, after = input.after ?? fallback
  if (!Array.isArray(p.items) || p.items.length > before + after + 1 ||
      typeof p.moreBefore !== 'boolean' || typeof p.moreAfter !== 'boolean') invalid()
  let last = 0, center = -1
  for (const [i,row] of p.items.entries()) {
    const { ref } = item(row,sharedRead ?? 'full')
    if (!sameSource(ref.source,input.ref.source) || ref.sequence <= last) invalid()
    if (ref.sequence === input.ref.sequence) center = i
    last = ref.sequence
  }
  const following = p.items.length - center - 1
  if (center < 0 || center > before || following > after || p.moreBefore && center !== before ||
      p.moreAfter && following !== after) invalid()
  return raw as ContextAroundResult
}
