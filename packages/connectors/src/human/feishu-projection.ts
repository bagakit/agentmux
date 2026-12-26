import type { ContextMessageStyle } from '@agentmux/core'
import { feishuEmoji } from './feishu-emoji.js'

export type FeishuNode = Record<string, unknown>
export type MediaKind = 'image' | 'file' | 'audio' | 'video'
export type FeishuStyle = ContextMessageStyle
export type Alignment = NonNullable<FeishuStyle['align']>
export type ButtonAppearance = 'primary' | 'danger' | 'default'
export type FeishuProjection = {
  rich: boolean | 'styled' | 'structured'
  collecting?: true
  rawMentions?: true
  probe?: { mode: 'any' | 'text'; found(): void }
  readonly done?: boolean
  labels: ReadonlyMap<string, string>
  identities?: ReadonlyMap<string, string>
  text(value: string, style?: FeishuStyle): void
  separate(): void
  beginDisclosure?(title: () => void, expanded: boolean): () => void
  header?(tone?: FeishuStyle['tone']): void
  link(href: unknown, label: string, style?: FeishuStyle, appearance?: ButtonAppearance): void
  markdown(value: string, style?: FeishuStyle): void
  code(value: string, style?: FeishuStyle, language?: unknown): void
  media(id: unknown, kind: MediaKind, name?: string): boolean
  table(header: string[], rows: string[][], markdownColumns: number[], align?: (Alignment | null)[],
    originalRows?: () => string[][]): void
  columns?(columns: FeishuNode[], render: (column: FeishuNode) => void): void
}

export function oversizedTable(out: FeishuProjection) {
  out.text('Table too large to display. See the original content.', {role:'note'})
}

export function styled(out: FeishuProjection) {
  return out.rich === 'styled' || out.rich === 'structured'
}

export function alignment(value: unknown) {
  if (value === 'left' || value === 'center' || value === 'right') return value
}

export function emoji(node: FeishuNode, out: FeishuProjection, style?: FeishuStyle, label?: string) {
  const key = line(node.emoji_type ?? node.key)
  const text = label || (key ? '[' + key + ']' : line(node.token))
  const glyph = key && !style?.marks?.includes('code') && text === '[' + key + ']' && feishuEmoji(key)
  if (text) out.text(text, out.rich === 'structured' ? { ...style, role:'emoji', ...(glyph && {glyph}) } : style)
}

export function object(value: unknown): value is FeishuNode {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function line(value: unknown) {
  return typeof value === 'string' ? value.replace(/[\p{Cc}]/gu, ' ').trim().slice(0, 256) : ''
}

export function nonblank(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim()
}

export function resourceKey(key: unknown): key is string {
  return typeof key === 'string' && key.length <= 4096 && /^[\w.-]+$/u.test(key) && key !== '.' && key !== '..'
}

export function webLink(href: unknown): href is string {
  const url = typeof href === 'string' && href.length <= 4096 && /^https?:\/\//i.test(href) &&
    !/[\p{Cc}]/u.test(href) && URL.parse(href)
  return !!url && !url.username && !url.password
}

export function hasVisibleContent(project: (out: FeishuProjection) => void, mode: 'any' | 'text' = 'any',
  labels: FeishuProjection['labels'] = new Map()) {
  let visible = false
  const text = (value: string) => { visible ||= nonblank(value) }
  project({
    rich:false, labels, get done() { return visible },
    probe:{mode, found() { visible = true }},
    text, code:text, markdown:text, separate() {},
    link(href, label) { visible ||= nonblank(label) || mode === 'any' && webLink(href) },
    media(key) {
      if (mode === 'text') return true
      if (!resourceKey(key)) return false
      visible = true
      return true
    },
    table() { visible ||= mode === 'any' }
  })
  return visible
}

// Choose one display language. Raw content keeps all versions. Never mistake
// an ordinary property (e.g. "id" or "url") for a language.
export function localized<T>(value: unknown, valid: (entry: unknown) => entry is T): T | undefined {
  if (!object(value)) return
  const english: string[] = []
  const other: string[] = []
  for (const key of Object.keys(value)) {
    if (!/^[a-z]{2}[-_][a-z]{2,4}$/iu.test(key)) continue
    const locale = key.toLowerCase().replace('-', '_')
    if (locale === 'zh_cn') {
      const candidate = value[key]
      if (valid(candidate)) return candidate
    } else if (locale === 'en_us') english.push(key)
    else other.push(key)
  }
  for (const key of [...english, ...other]) {
    const candidate = value[key]
    if (valid(candidate)) return candidate
  }
}

export function nativeMarks(value: unknown, inherited?: FeishuStyle['marks']) {
  const marks = new Set<NonNullable<FeishuStyle['marks']>[number]>(inherited)
  if (Array.isArray(value)) for (const mark of value) {
    if (mark === 'bold' || mark === 'italic' || mark === 'underline' || mark === 'code') marks.add(mark)
    if (mark === 'inline_code') marks.add('code')
    if (mark === 'lineThrough' || mark === 'strikethrough' || mark === 'strike') marks.add('strike')
  }
  return marks
}
