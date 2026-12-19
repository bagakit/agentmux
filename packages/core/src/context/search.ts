import { rpcRecord } from '../rpc-data.js'
import { isConversationName } from './discovery.js'
import { id, integer, invalid, parseContextRange, parseContextSource, protocol, sameSource,
  type Code, type ContextRange, type ContextSignal, type ContextSource } from './human.js'
import type { ContextReference } from './query.js'

const attachments = ['image', 'file', 'video', 'audio'] as const
const mediaKinds = [...attachments, 'link'] as const
const messageKinds = ['text', 'post', ...attachments, 'card', 'other'] as const satisfies readonly ContextSignal['kind'][]

export type ContextSearch = {
  sources: 'all' | ContextSource[]
  text: string
  sender?: string
  senderId?: string
  range?: ContextRange
  media?: typeof mediaKinds[number]
  limit?: number
  cursor?: { at: number; sequence: number; revision: string }
}

export type ContextSearchResult = {
  items: {
    ref: ContextReference
    version: string
    at: number
    kind: ContextSignal['kind']
    senderId: string
    senderName?: string
    displayName?: string
    field: 'body' | 'link' | 'sender'
    snippet: string
    start: number
    length: number
    mediaCount: number
  }[]
  checked: number
  skipped?: number
  sourceCount: number
  next: NonNullable<ContextSearch['cursor']> | null
}

const request = 'INVALID_CONTROL_REQUEST'
const unsafeText = /[\p{Cc}\p{Surrogate}]/u
type Cursor = NonNullable<ContextSearch['cursor']>
type Position = Pick<Cursor, 'at' | 'sequence'>

function term(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 256 || value.trim() !== value || unsafeText.test(value)) invalid(request)
  return value
}

function source(value: unknown, code: Code) {
  const parsed = parseContextSource(value, code)
  if (Object.values(parsed).some(part => unsafeText.test(part))) invalid(code)
  return parsed
}

function entries(value: unknown, limit: number, code: Code): unknown[] {
  if (!Array.isArray(value) || value.length > limit || Reflect.ownKeys(value).length !== value.length + 1) invalid(code)
  for (let index = 0; index < value.length; index++) {
    const entry = Object.getOwnPropertyDescriptor(value, index)
    if (!entry?.enumerable || !('value' in entry)) invalid(code)
  }
  return value
}

function sources(value: unknown): ContextSearch['sources'] {
  if (value === 'all') return value
  const selected: ContextSource[] = []
  for (const raw of entries(value, 8, request)) {
    const entry = source(raw, request)
    if (selected.some(other => sameSource(entry, other))) invalid(request)
    selected.push(entry)
  }
  if (!selected.length) invalid(request)
  return selected
}

function timestamp(value: unknown, range: ContextRange | undefined, code: Code) {
  const at = integer(value, code)
  if (range && (at < range.from || at >= range.to)) invalid(code)
  return at
}

export function searchVersion(revision: unknown, code: Code) {
  if (typeof revision !== 'string' || !/^[0-9a-f]{64}$/u.test(revision)) invalid(code)
  return revision
}

function cursor(value: unknown, range: ContextRange | undefined, code: Code): Cursor {
  const { at, sequence, revision } = rpcRecord(value, ['at', 'sequence', 'revision'], code)
  return { at: timestamp(at, range, code), sequence: integer(sequence, code, 1), revision: searchVersion(revision,code) }
}

export function parseSearch(value: unknown): ContextSearch {
  const input = rpcRecord(value, ['sources', 'text', 'sender', 'senderId', 'range', 'media', 'limit', 'cursor'], request)
  const search: ContextSearch = { sources: sources(input.sources), text: term(input.text) }
  if ('sender' in input) search.sender = term(input.sender)
  if ('senderId' in input) {
    if ('sender' in input || search.sources === 'all' || search.sources.length !== 1) invalid(request)
    search.senderId = id(input.senderId, request)
    if (unsafeText.test(search.senderId)) invalid(request)
  }
  if ('range' in input) search.range = parseContextRange(input.range, request)
  if ('media' in input) {
    const media = mediaKinds.find(kind => kind === input.media)
    if (!media) invalid(request)
    search.media = media
  }
  if ('limit' in input) {
    search.limit = integer(input.limit, request, 1)
    if (search.limit > 20) invalid(request)
  }
  if ('cursor' in input) search.cursor = cursor(input.cursor, search.range, request)
  return search
}

function literal(text: string) {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'iu')
}

function checkMatch(item: Record<string, unknown>, input: ContextSearch, text: RegExp, sender?: RegExp) {
  const { field, snippet, senderName } = item
  const senderId = id(item.senderId)
  if (unsafeText.test(senderId) || input.senderId !== undefined && senderId !== input.senderId) invalid()
  const authors = [senderId]
  if ('senderName' in item) {
    if (!isConversationName(senderName) || senderName.length > 256 || unsafeText.test(senderName)) invalid()
    authors.push(senderName)
  }
  if (sender && !authors.some(author => sender.test(author))) invalid()
  if ('displayName' in item && !isConversationName(item.displayName)) invalid()
  if (!messageKinds.some(kind => kind === item.kind)) invalid()
  const mediaCount = integer(item.mediaCount)
  if (input.media && input.media !== 'link' && !mediaCount) invalid()
  if (field !== 'body' && field !== 'link' && field !== 'sender') invalid()
  if (typeof snippet !== 'string' || snippet.length > 512 || /\p{Surrogate}/u.test(snippet)) invalid()
  if (field === 'sender' && !authors.some(author => author.includes(snippet))) invalid()
  const start = integer(item.start), length = integer(item.length, protocol, 1)
  if (start + length > snippet.length) invalid()
  const highlight = snippet.slice(start, start + length)
  if (text.exec(highlight)?.[0] !== highlight) invalid()
}

function older(position: Position, previous: Position) {
  return position.at < previous.at || position.at === previous.at && position.sequence < previous.sequence
}

export function parseSearchResult(value: unknown, input: ContextSearch): ContextSearchResult {
  const page = rpcRecord(value, ['items', 'checked', 'skipped', 'sourceCount', 'next'], protocol)
  const checked = integer(page.checked), sourceCount = integer(page.sourceCount)
  const skipped = 'skipped' in page ? integer(page.skipped, protocol, 1) : 0
  const limit = input.limit ?? 10
  const items = entries(page.items, limit, protocol)
  if (items.length + skipped > checked || checked > 100 || sourceCount === 0 && checked > 0 ||
      input.sources !== 'all' && sourceCount !== input.sources.length) invalid()

  const text = literal(input.text), sender = input.sender ? literal(input.sender) : undefined
  const matchedSources = new Set<string>()
  const seen = new Set(input.cursor ? [input.cursor.sequence] : [])
  let previous: Position | undefined = input.cursor
  for (const row of items) {
    const item = rpcRecord(row, ['ref', 'version', 'at', 'kind', 'senderId', 'senderName', 'displayName', 'field', 'snippet', 'start', 'length', 'mediaCount'], protocol)
    searchVersion(item.version,protocol)
    const ref = rpcRecord(item.ref, ['source', 'sequence'], protocol)
    const origin = source(ref.source, protocol)
    if (input.sources !== 'all' && !input.sources.some(selected => sameSource(origin, selected))) invalid()
    matchedSources.add(JSON.stringify(origin))
    const at = timestamp(item.at, input.range, protocol), sequence = integer(ref.sequence, protocol, 1)
    const position = { at, sequence }
    if (seen.has(sequence) || previous && !older(position, previous)) invalid()
    seen.add(sequence)
    previous = position
    checkMatch(item, input, text, sender)
  }
  if (matchedSources.size > sourceCount) invalid()
  if (page.next !== null) {
    const next = cursor(page.next, input.range, protocol)
    const prior = input.cursor?.revision
    if (!checked || prior && (prior === next.revision || prior.slice(0,32) !== next.revision.slice(0,32))) invalid()
    const lastHit = items.length > 0 && previous && next.at === previous.at && next.sequence === previous.sequence
    if (!lastHit && (items.length === checked || items.length === limit ||
        seen.has(next.sequence) || previous && !older(next, previous))) invalid()
  }
  return page as ContextSearchResult
}
