import { rpcRecord } from '../rpc-data.js'
import { id, integer, invalid, protocol } from './human.js'
import { checkParts, isContextTone, type ContextMessagePart, type ContextMessageStyle } from './message-content.js'

type Card = { kind: 'card'; headerSize: number; tone?: NonNullable<ContextMessageStyle['tone']>
  actions?: { index: number; appearance: 'primary' | 'danger' | 'default' }[] }
type Forward = { kind: 'forward'; title?: string; entries: ForwardEntry[]; total?: number; truncated?: true }
type ForwardEntry = {
  author?: string; text: string; at?: number; truncated?: true
  /** Index in this group only. Null means the quoted original is unavailable. */
  replyTo?: number | null
  parts?: Exclude<ContextMessagePart, { resourceId: string }>[]
  card?: Card
  forward?: Forward
}

/** Inert layout hints. Indices refer only to the verified parts of this original. */
export type ContextMessagePresentation =
  | Card
  | Forward
  | { kind: 'chat' | 'contact'; title: string; description?: string }

/** Supplemental observations cannot supply executable fields or change an original's card layout. */
export type ContextMessageDetail = { messageId: string; presentation: ContextMessagePresentation }

export const CONTEXT_PRESENTATION_BYTES = 32 * 1024
export const CONTEXT_PRESENTATION_PAGE_BYTES = 128 * 1024

function label(value: unknown, limit: number) {
  const text = id(value)
  if (text.length > limit || /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(text)) invalid()
}
function prose(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value)) invalid()
}
function checkForward(value: unknown, allowRich: boolean, depth = 1, budget = { remaining:50 }) {
  const row = rpcRecord(value, ['kind','title','entries','total','truncated'], protocol)
  if (row.kind !== 'forward' || depth > 3) invalid()
  if ('title' in row) label(row.title, 256)
  if (!Array.isArray(row.entries) || !row.entries.length && !row.title) invalid()
  budget.remaining -= row.entries.length
  if (budget.remaining < 0) invalid()
  if ('total' in row) integer(row.total, protocol, row.entries.length)
  if ('truncated' in row && row.truncated !== true) invalid()
  for (const [index, entry] of row.entries.entries()) {
    const item = rpcRecord(entry, allowRich ? ['author','text','at','parts','card','forward','replyTo','truncated']
      : ['author','text','at'], protocol)
    if ('author' in item) label(item.author, 128)
    if ('at' in item && integer(item.at) > 8_640_000_000_000_000) invalid()
    prose(item.text, 2048)
    if ('truncated' in item && item.truncated !== true) invalid()
    if ('replyTo' in item && item.replyTo !== null && integer(item.replyTo) >= index) invalid()
    if ('forward' in item) {
      if ('parts' in item || 'card' in item) invalid()
      checkForward(item.forward, allowRich, depth + 1, budget)
    }
    // Supplemental observations have no resource grants, including the parent's.
    if ('parts' in item) checkParts(item.parts, {kind:'other'}, 'structured')
    if ('card' in item) {
      if (rpcRecord(item.card, undefined, protocol).kind !== 'card') invalid()
      parseContextMessagePresentation(item.card, item.parts as ContextMessagePart[])
    }
  }
}

export function parseContextMessagePresentation(value: unknown, parts?: readonly ContextMessagePart[], allowRich = true): ContextMessagePresentation {
  const { kind } = rpcRecord(value, undefined, protocol)
  if (kind === 'card') {
    const row = rpcRecord(value, ['kind','headerSize','tone','actions'], protocol)
    const end = integer(row.headerSize)
    if (!parts?.length || end > parts.length || 'tone' in row && !isContextTone(row.tone)) invalid()
    // A header must never cut a row or a disclosure in half.
    for (const part of parts.slice(0, end)) {
      if (!('text' in part) || part.disclosure || part.kind === 'text' && part.format === 'code') invalid()
    }
    if ('actions' in row) {
      if (!Array.isArray(row.actions) || !row.actions.length || row.actions.length > parts.length) invalid()
      const seen = new Set<number>()
      for (const action of row.actions) {
        const a = rpcRecord(action, ['index','appearance'], protocol)
        const index = integer(a.index, protocol, end), part = parts[index]
        if (!part || !('text' in part) || part.style?.role !== 'action' || part.disclosure || seen.has(index) ||
          part.kind === 'text' && part.format !== undefined && part.format !== 'literal' ||
          !['primary','danger','default'].some(name => name === a.appearance)) invalid()
        seen.add(index)
      }
    }
  } else if (kind === 'forward') {
    checkForward(value, allowRich)
  } else if (kind === 'chat' || kind === 'contact') {
    const row = rpcRecord(value, ['kind','title','description'], protocol)
    label(row.title, 256)
    if ('description' in row) prose(row.description, 1024)
  } else invalid()
  if (new TextEncoder().encode(JSON.stringify(value)).length > CONTEXT_PRESENTATION_BYTES) invalid()
  return value as ContextMessagePresentation
}

export function parseContextMessageDetail(value: unknown): ContextMessageDetail {
  const row = rpcRecord(value, ['messageId','presentation'], protocol)
  return { messageId: id(row.messageId), presentation: parseContextMessagePresentation(row.presentation) }
}
