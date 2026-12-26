import { rpcRecord } from '../rpc-data.js'
import { contextSystemSender } from './capabilities.js'
import { id, integer, invalid, protocol, type ContextSignal } from './human.js'

export type ContextHistoryFormat = true | 'styled' | 'detailed' | 'structured'

export function isDetailedHistory(format: unknown) {
  return format === 'detailed' || format === 'structured'
}

export function isStyledHistory(format: unknown) {
  return format === 'styled' || isDetailedHistory(format)
}

const marks = ['bold', 'italic', 'underline', 'strike', 'code'] as const
const roles = ['title', 'subtitle', 'action', 'note', 'quote', 'divider', 'mention'] as const
const tones = ['info', 'success', 'warning', 'danger'] as const
const structuredRoles = [...roles, 'tag', 'emoji', 'person'] as const
const structuredTones = [...tones, 'neutral', 'purple', 'teal', 'pink', 'yellow', 'orange'] as const
export const isContextTone = (value: unknown) => structuredTones.some(tone => tone === value)
const alignments = ['left', 'center', 'right'] as const
type Alignment = typeof alignments[number]

/** Connectors choose authored emphasis and roles. No executable controls or CSS. */
export type ContextMessageStyle = {
  role?: typeof structuredRoles[number]
  /** A negotiated visual alternative to the original, searchable emoji label. */
  glyph?: string
  /** Personal display only. A verified ID from the original message's mentions. */
  mentionId?: string
  tone?: typeof structuredTones[number]
  align?: Alignment
  level?: 1 | 2 | 3 | 4 | 5 | 6
  marks?: (typeof marks[number])[]
}

type Disclosure = { size: number; expanded: boolean; titleSize?: number }

/** A read-only rendering of one stored version. Binary references never carry a URL. */
export type ContextMessagePart =
  | { kind: 'text'; text: string; format?: 'markdown' | 'code' | 'literal'; style?: ContextMessageStyle; disclosure?: Disclosure; language?: string }
  | { kind: 'table'; header: string[]; rows: string[][]; markdownColumns?: number[]; align?: (Alignment | null)[] }
  | { kind: 'columns'; sizes: number[]; weights?: number[] }
  | { kind: 'link'; text: string; href: string; style?: ContextMessageStyle; disclosure?: Disclosure }
  | { kind: 'image' | 'file' | 'audio' | 'video'; resourceId: string; name?: string }

export const CONTEXT_RESOURCE_LIMIT = 8 * 1024 * 1024

type Table = Extract<ContextMessagePart, { kind: 'table' }>

/** A tabular fallback is also the plain representation for search and copy. */
export function contextTableText({ header, rows }: Table) {
  return [header, ...rows].map(row => row.join('\t')).join('\n')
}

/** Formatting belongs to an opted-in read. Never rewrite the stored message. */
export function legacyContextParts(parts: ContextMessagePart[]): ContextMessagePart[] {
  return parts.filter(part => part.kind !== 'columns').map(part => {
    if (part.kind === 'table') return { kind: 'text', text: contextTableText(part) }
    if (part.kind === 'text' && (part.format || part.style || part.disclosure)) return { kind: 'text', text: part.text }
    if (part.kind === 'link' && (part.style || part.disclosure)) return { kind: 'link', text: part.text, href: part.href }
    return part
  })
}

function checkTable(value: unknown, format?: ContextHistoryFormat) {
  const table = rpcRecord(value, ['kind','header','rows','markdownColumns','align'], protocol)
  const {header, rows, markdownColumns} = table
  if (!Array.isArray(header) || !header.length || !Array.isArray(rows) || header.length * (rows.length + 1) > 2048) invalid()
  if ('align' in table) {
    if (format !== 'structured' || !Array.isArray(table.align) || table.align.length !== header.length) invalid()
    for (const align of table.align) if (align !== null && !alignments.includes(align)) invalid()
  }
  if ('markdownColumns' in table) {
    if (!isStyledHistory(format) || !Array.isArray(markdownColumns) || !markdownColumns.length) invalid()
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

function checkStyle(value: unknown, structured: boolean, expandedText: boolean, mentions?: string[]) {
  const style = rpcRecord(value, structured ? ['role', 'tone', 'marks', 'align', 'level','glyph','mentionId'] : ['role', 'tone', 'marks'], protocol)
  if (!Object.keys(style).length) invalid()
  if ('mentionId' in style && (!expandedText || style.role !== 'mention' || style.mentionId === contextSystemSender ||
      !Array.isArray(mentions) || !mentions.includes(id(style.mentionId)) || Array.isArray(style.marks) && style.marks.includes('code'))) invalid()
  if ('glyph' in style && (!expandedText || style.role !== 'emoji' || typeof style.glyph !== 'string' || style.glyph.length > 32 ||
    !/^(?:\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?|\d\uFE0F?\u20E3)(?:\u200D?(?:\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?|\d\uFE0F?\u20E3))*$/u.test(style.glyph))) invalid()
  if ('role' in style && !(structured ? structuredRoles : roles).some(role => role === style.role)) invalid()
  if ('tone' in style && !(structured ? structuredTones : tones).some(tone => tone === style.tone)) invalid()
  if ('align' in style && !alignments.some(align => align === style.align)) invalid()
  if ('level' in style && (style.role !== 'title' || integer(style.level, protocol, 1) > 6)) invalid()
  if ('marks' in style) {
    const list = style.marks
    if (!Array.isArray(list) || !list.length || list.length > marks.length || new Set(list).size !== list.length ||
        list.some(mark => !marks.includes(mark))) invalid()
  }
}

export function checkParts(parts: unknown, event: Pick<ContextSignal,'deleted'|'retained'|'kind'|'resources'|'mentions'>,
  format?: ContextHistoryFormat, allowRich = true, allowIdentities = allowRich) {
  if (event.deleted || event.retained || event.kind === 'document' || !Array.isArray(parts) ||
      !parts.length || parts.length > 1024 || JSON.stringify(parts).length > 262144) invalid()
  const boundaries = [parts.length]
  let titleEnd = 0
  for (const [index, value] of parts.entries()) {
    while (index === boundaries.at(-1)) boundaries.pop()
    const { kind } = rpcRecord(value, undefined, protocol)
    if (index < titleEnd && kind !== 'text' && kind !== 'link') invalid()
    if (kind === 'columns') {
      const row = rpcRecord(value, ['kind','sizes','weights'], protocol)
      if (format !== 'structured' || !Array.isArray(row.sizes) || row.sizes.length < 2) invalid()
      if ('weights' in row) {
        if (!Array.isArray(row.weights) || row.weights.length !== row.sizes.length) invalid()
        for (const weight of row.weights) if (integer(weight, protocol, 1) > 100) invalid()
      }
      // A nested section or row must end within its own column. Closing a
      // column exposes the next boundary on the same stack as disclosures.
      const limit = boundaries.at(-1)!
      const ends = []
      let end = index + 1
      for (const size of row.sizes) {
        end += integer(size, protocol, 1)
        if (end > limit) invalid()
        ends.push(end)
      }
      boundaries.push(...ends.reverse())
    } else if (kind === 'table') checkTable(value, format)
    else if (kind === 'text' || kind === 'link') {
      const part = rpcRecord(value, kind === 'link' ? ['kind','text','href','style','disclosure'] : ['kind','text','format','style','disclosure','language'], protocol)
      if ('language' in part && (format !== 'structured' || part.format !== 'code' ||
          typeof part.language !== 'string' || !/^[a-zA-Z0-9_+#.-]{1,48}$/u.test(part.language))) invalid()
      if ('style' in part) {
        if (!isStyledHistory(format)) invalid()
        checkStyle(part.style, format === 'structured', allowRich && kind === 'text' && !part.format,
          allowIdentities ? event.mentions : undefined)
      }
      if ('format' in part && part.format !== 'markdown' && part.format !== 'code' && !(format && part.format === 'literal')) invalid()
      if (typeof part.text !== 'string' || !part.text || part.text.length > 65536) invalid()
      if ('disclosure' in part) {
        const disclosure = rpcRecord(part.disclosure, ['size','expanded','titleSize'], protocol)
        if (!isDetailedHistory(format) || index < titleEnd || (part.style as ContextMessageStyle | undefined)?.role !== 'title' ||
            part.format === 'code' || !part.text.trim() || typeof disclosure.expanded !== 'boolean') invalid()
        titleEnd = index + ('titleSize' in disclosure ? integer(disclosure.titleSize, protocol, 2) : 1)
        const end = titleEnd + integer(disclosure.size, protocol, 1)
        if (end > boundaries.at(-1)!) invalid()
        boundaries.push(end)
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

export function checkResource(mime: unknown, data: unknown, limit = CONTEXT_RESOURCE_LIMIT) {
  if (typeof mime !== 'string' || !/^(application\/octet-stream|image\/(png|jpeg|webp|gif)|audio\/(mpeg|ogg|wav)|video\/mp4)$/.test(mime) ||
      typeof data !== 'string' || !data.length || data.length % 4 !== 0 ||
      data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) > limit ||
      !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) invalid()
}
