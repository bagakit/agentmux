import { rpcRecord } from '../rpc-data.js'
import { id, invalid, protocol, type ContextSignal } from './human.js'

/** true is the original rich read. Only a styled read can carry display hints. */
export type ContextHistoryFormat = true | 'styled'

const marks = ['bold', 'italic', 'underline', 'strike', 'code'] as const
const roles = ['title', 'subtitle', 'action', 'note', 'quote', 'divider', 'mention'] as const
const tones = ['info', 'success', 'warning', 'danger'] as const

/** Connectors choose authored emphasis and roles. No executable controls or CSS. */
export type ContextMessageStyle = {
  role?: typeof roles[number]
  tone?: typeof tones[number]
  marks?: (typeof marks[number])[]
}

/** A read-only rendering of one stored version. Binary references never carry a URL. */
export type ContextMessagePart =
  | { kind: 'text'; text: string; format?: 'markdown' | 'code' | 'literal'; style?: ContextMessageStyle; disclosure?: { size: number; expanded: boolean } }
  | { kind: 'table'; header: string[]; rows: string[][]; markdownColumns?: number[] }
  | { kind: 'link'; text: string; href: string; style?: ContextMessageStyle }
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
    if (part.kind === 'text' && (part.format || part.style || part.disclosure)) return { kind: 'text', text: part.text }
    if (part.kind === 'link' && part.style) return { kind: 'link', text: part.text, href: part.href }
    return part
  })
}

function checkTable(value: unknown, format?: ContextHistoryFormat) {
  const table = rpcRecord(value, ['kind','header','rows','markdownColumns'], protocol)
  const {header, rows, markdownColumns} = table
  if (!Array.isArray(header) || !header.length || !Array.isArray(rows) || header.length * (rows.length + 1) > 2048) invalid()
  if ('markdownColumns' in table) {
    if (format !== 'styled' || !Array.isArray(markdownColumns) || !markdownColumns.length) invalid()
    let previous = -1
    for (const column of markdownColumns) {
      if (!Number.isInteger(column) || column <= previous || column >= header.length) invalid()
      previous = column
    }
  }
  for (const row of [header, ...rows]) {
    if (!Array.isArray(row) || row.length !== header.length) invalid()
    for (const cell of row) if (typeof cell !== 'string') invalid()
  }
  const text = contextTableText({kind:'table', header, rows})
  if (!text.trim() || text.length > 65536) invalid()
}

function checkStyle(value: unknown) {
  const style = rpcRecord(value, ['role', 'tone', 'marks'], protocol)
  if (!Object.keys(style).length) invalid()
  if ('role' in style && !roles.some(role => role === style.role)) invalid()
  if ('tone' in style && !tones.some(tone => tone === style.tone)) invalid()
  if ('marks' in style) {
    const list = style.marks
    if (!Array.isArray(list) || !list.length || list.length > marks.length || new Set(list).size !== list.length ||
        list.some(mark => !marks.includes(mark))) invalid()
  }
}

export function checkParts(parts: unknown, event: ContextSignal, format?: ContextHistoryFormat) {
  if (event.deleted || event.retained || event.kind === 'document' || !Array.isArray(parts) ||
      !parts.length || parts.length > 1024 || JSON.stringify(parts).length > 262144) invalid()
  const boundaries = [parts.length]
  for (const [index, value] of parts.entries()) {
    while (index === boundaries.at(-1)) boundaries.pop()
    const { kind } = rpcRecord(value, undefined, protocol)
    if (kind === 'table') checkTable(value, format)
    else if (kind === 'text' || kind === 'link') {
      const part = rpcRecord(value, kind === 'link' ? ['kind','text','href','style'] : ['kind','text','format','style','disclosure'], protocol)
      if ('style' in part) {
        if (format !== 'styled') invalid()
        checkStyle(part.style)
      }
      if ('format' in part && part.format !== 'markdown' && part.format !== 'code' && !(format && part.format === 'literal')) invalid()
      if (typeof part.text !== 'string' || !part.text || part.text.length > 65536) invalid()
      if ('disclosure' in part) {
        const {size, expanded} = rpcRecord(part.disclosure, ['size','expanded'], protocol)
        if (format !== 'styled' || (part.style as ContextMessageStyle | undefined)?.role !== 'title' ||
            'format' in part || !part.text.trim() || typeof expanded !== 'boolean' ||
            typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || index + 1 + size > boundaries.at(-1)!) invalid()
        boundaries.push(index + 1 + size)
      }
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
