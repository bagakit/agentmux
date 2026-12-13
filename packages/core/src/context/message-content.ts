import { rpcRecord } from '../rpc-data.js'
import { id, invalid, protocol, type ContextSignal } from './human.js'

/** A read-only rendering of one stored version. Binary references never carry a URL. */
export type ContextMessagePart =
  | { kind: 'text'; text: string; format?: 'markdown' | 'code' }
  | { kind: 'table'; header: string[]; rows: string[][] }
  | { kind: 'link'; text: string; href: string }
  | { kind: 'image' | 'file' | 'audio' | 'video'; resourceId: string; name?: string }

export const CONTEXT_RESOURCE_LIMIT = 8 * 1024 * 1024

type Table = Extract<ContextMessagePart, { kind: 'table' }>

/** A tabular fallback is also the plain representation for search and copy. */
export function contextTableText({ header, rows }: Table) {
  return [header, ...rows].map(row => row.join('\t')).join('\n')
}

/** Formatting belongs to an opted-in read. Never rewrite the stored message. */
export function legacyContextParts(parts: ContextMessagePart[]): ContextMessagePart[] {
  return parts.map(part => {
    if (part.kind === 'table') return { kind: 'text', text: contextTableText(part) }
    if (part.kind === 'text' && part.format) return { kind: 'text', text: part.text }
    return part
  })
}

function checkTable(value: unknown) {
  const {header, rows} = rpcRecord(value, ['kind','header','rows'], protocol)
  if (!Array.isArray(header) || !header.length || !Array.isArray(rows) || header.length * (rows.length + 1) > 2048) invalid()
  for (const row of [header, ...rows]) {
    if (!Array.isArray(row) || row.length !== header.length) invalid()
    for (const cell of row) if (typeof cell !== 'string') invalid()
  }
  const text = contextTableText({kind:'table', header, rows})
  if (!text.trim() || text.length > 65536) invalid()
}

export function checkParts(parts: unknown, event: ContextSignal) {
  if (event.deleted || event.retained || event.kind === 'document' || !Array.isArray(parts) ||
      !parts.length || parts.length > 1024 || JSON.stringify(parts).length > 262144) invalid()
  for (const value of parts) {
    const { kind } = rpcRecord(value, undefined, protocol)
    if (kind === 'table') checkTable(value)
    else if (kind === 'text' || kind === 'link') {
      const part = rpcRecord(value, kind === 'link' ? ['kind','text','href'] : ['kind','text','format'], protocol)
      if ('format' in part && part.format !== 'markdown' && part.format !== 'code') invalid()
      if (typeof part.text !== 'string' || !part.text || part.text.length > 65536) invalid()
      if (kind === 'link') {
        const href = id(part.href)
        if (!/^https?:\/\//i.test(href) || !URL.canParse(href)) invalid()
        const url = new URL(href)
        if (url.username || url.password) invalid()
      }
    } else {
      const part = rpcRecord(value, ['kind','resourceId','name'], protocol)
      if (!['image','audio','video','file'].some(type => type === kind) ||
          !event.resources?.includes(id(part.resourceId))) invalid()
      if ('name' in part && id(part.name).length > 256) invalid()
    }
  }
}

export function checkResource(mime: unknown, data: unknown) {
  if (typeof mime !== 'string' || !/^(application\/octet-stream|image\/(png|jpeg|webp|gif)|audio\/(mpeg|ogg|wav)|video\/mp4)$/.test(mime) ||
      typeof data !== 'string' || !data.length || data.length % 4 !== 0 ||
      data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) > CONTEXT_RESOURCE_LIMIT ||
      !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) invalid()
}
