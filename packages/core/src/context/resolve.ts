import { rpcRecord } from '../rpc-data.js'
import type { ContextReadScope, ContextSubscription, UserContextResultMap } from './amux.js'
import { id, integer, invalid, parseContextSource, protocol, sameSource,
  type ContextRange, type ContextSignal, type ContextSource } from './human.js'

export type ContextResolve = { subscriptionId: string; sequence: number }
export type ContextResolution = ContextResolve & {
  source: ContextSource
  read: ContextReadScope['read']
  items: {
    relation: 'anchor' | 'parent' | 'root' | 'topic' | 'neighbor'
    sequence: number
    at: number
    senderId: string
    kind: ContextSignal['kind']
    state: 'available' | 'withheld' | 'metadata' | 'withdrawn' | 'unavailable'
    text?: string
    truncated?: true
    media?: { kind: 'image' | 'file' | 'audio' | 'video'; name?: string }[]
  }[]
  incomplete?: true
}

type Item = ContextResolution['items'][number]
type Relation = Item['relation']
const previewLimit = 240
const loneSurrogate = /\p{Surrogate}/u
const mediaKinds = ['image', 'file', 'audio', 'video'] as const
const kinds = ['text', 'post', ...mediaKinds, 'card', 'document', 'other'] as const satisfies readonly Item['kind'][]
const following: Record<Relation, Relation[]> = {
  anchor: ['parent', 'root', 'topic', 'neighbor'],
  parent: ['root', 'topic'],
  root: ['topic'],
  topic: ['topic'],
  neighbor: ['neighbor']
}

function checkContent(item: Record<string, unknown>, read: ContextResolution['read']) {
  if ((read === 'metadata' || item.kind === 'document') && item.state !== 'metadata' && item.state !== 'withdrawn') invalid()
  if (item.state !== 'available') {
    if (item.state !== 'withdrawn' && item.state !== 'metadata' && item.state !== 'unavailable' && item.state !== 'withheld') invalid()
    if ('text' in item || 'media' in item || 'truncated' in item) invalid()
    return
  }
  if (typeof item.text !== 'string' || 'truncated' in item && item.truncated !== true) invalid()
  if (read === 'summary') {
    if (item.kind !== 'text' || 'media' in item || item.text.length > previewLimit ||
        item.truncated && item.text.length < previewLimit - 1) invalid()
    return
  }
  if ('media' in item) {
    if (!Array.isArray(item.media) || item.media.length > 8) invalid()
    for (const raw of item.media) {
      const media = rpcRecord(raw, ['kind', 'name'], protocol)
      const name = 'name' in media ? id(media.name) : ''
      if (!mediaKinds.some(kind => kind === media.kind) || name.length > 256 || loneSurrogate.test(name)) invalid()
    }
  }
}

export function parseResolution(value: unknown, input: ContextResolve, range?: ContextRange): ContextResolution {
  const result = rpcRecord(value, ['subscriptionId', 'sequence', 'source', 'read', 'items', 'incomplete'], protocol)
  const { read, items } = result
  if (result.subscriptionId !== input.subscriptionId || result.sequence !== input.sequence ||
      read !== 'full' && read !== 'summary' && read !== 'metadata') invalid()
  parseContextSource(result.source)
  if (!Array.isArray(items) || !items.length || items.length > 5 || read !== 'full' && items.length !== 1) invalid()
  if ('incomplete' in result && (result.incomplete !== true || read !== 'full')) invalid()
  const seen = new Set<number>()
  let allowed: Relation[] = ['anchor']
  let textLength = 0, mediaCount = 0
  for (const raw of items) {
    const item = rpcRecord(raw, ['relation', 'sequence', 'at', 'senderId', 'kind', 'state', 'text', 'truncated', 'media'], protocol)
    const relation = allowed.find(candidate => candidate === item.relation)
    const sequence = integer(item.sequence, protocol, 1), at = integer(item.at)
    if (!relation || seen.has(sequence) || relation === 'anchor' && sequence !== input.sequence ||
        range && (at < range.from || at >= range.to) || !kinds.some(kind => kind === item.kind)) invalid()
    id(item.senderId)
    if (relation === 'neighbor' && result.incomplete) invalid()
    if (relation === 'anchor' && (item.state === 'withdrawn' || item.state === 'metadata') &&
        (items.length > 1 || result.incomplete)) invalid()
    checkContent(item, read)
    const { text, media } = item as Item
    textLength += text?.length ?? 0
    mediaCount += media?.length ?? 0
    if (textLength > 4096 || mediaCount > 8 || text && loneSurrogate.test(text)) invalid()
    seen.add(sequence)
    allowed = following[relation]
  }
  return value as ContextResolution
}

export function checkEventContexts(contexts: unknown, subscription: ContextSubscription, events: UserContextResultMap['context.events']['events']) {
  if (!subscription.active || subscription.receiving !== true || subscription.deliveryRevision === undefined) invalid()
  if (!Array.isArray(contexts) || contexts.length !== events.length) invalid()
  const { subscriptionId, source, scope } = subscription
  const read = scope?.read ?? 'full'
  for (const [index, event] of events.entries()) {
    rpcRecord(event, ['id', 'kind', 'at', 'senderId', 'sequence', 'text', 'truncated', 'deleted', 'retained'], protocol)
    const result = parseResolution(contexts[index], { subscriptionId, sequence: event.sequence }, scope?.range)
    const anchor = result.items[0]!
    if (!sameSource(source, result.source) || result.read !== read || anchor.at !== event.at ||
        anchor.senderId !== event.senderId || anchor.kind !== event.kind) invalid()
    const state = event.deleted ? 'withdrawn' : read === 'metadata' || event.retained || event.kind === 'document' ? 'metadata' : undefined
    if (state ? anchor.state !== state : anchor.state === 'withdrawn' || anchor.state === 'metadata') invalid()
    const text = anchor.text ?? ''
    const preview = text.slice(0, previewLimit).replace(/\p{Surrogate}$/u, '')
    if (event.text !== preview || event.truncated !== (!!anchor.truncated || text.length > previewLimit)) invalid()
  }
}
