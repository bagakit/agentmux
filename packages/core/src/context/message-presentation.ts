import { rpcRecord } from '../rpc-data.js'
import { id, integer, invalid, protocol } from './human.js'
import { isContextTone, type ContextMessagePart, type ContextMessageStyle } from './message-content.js'

/** Inert layout hints. Indices refer only to the verified parts of this original. */
export type ContextMessagePresentation =
  | { kind: 'card'; headerSize: number; tone?: NonNullable<ContextMessageStyle['tone']>
      actions?: { index: number; appearance: 'primary' | 'danger' | 'default' }[] }
  | { kind: 'forward'; title?: string; entries: { author?: string; text: string; at?: number }[]; total?: number; truncated?: true }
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
export function parseContextMessagePresentation(value: unknown, parts?: readonly ContextMessagePart[]): ContextMessagePresentation {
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
    const row = rpcRecord(value, ['kind','title','entries','total','truncated'], protocol)
    if ('title' in row) label(row.title, 256)
    if (!Array.isArray(row.entries) || row.entries.length > 50 || !row.entries.length && !row.title) invalid()
    if ('total' in row) integer(row.total, protocol, row.entries.length)
    if ('truncated' in row && row.truncated !== true) invalid()
    for (const entry of row.entries) {
      const item = rpcRecord(entry, ['author','text','at'], protocol)
      if ('author' in item) label(item.author, 128)
      if ('at' in item && integer(item.at) > 8_640_000_000_000_000) invalid()
      prose(item.text, 2048)
    }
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
