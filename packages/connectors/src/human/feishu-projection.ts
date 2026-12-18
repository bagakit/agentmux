import type { ContextMessageStyle } from '@agentmux/core'

export type FeishuNode = Record<string, unknown>
export type MediaKind = 'image' | 'file' | 'audio' | 'video'
export type FeishuStyle = ContextMessageStyle
export type FeishuProjection = {
  rich: boolean | 'styled'
  collecting?: true
  labels: ReadonlyMap<string, string>
  text(value: string, style?: FeishuStyle): void
  separate(): void
  link(href: unknown, label: string, style?: FeishuStyle): void
  markdown(value: string, style?: FeishuStyle): void
  code(value: string, style?: FeishuStyle): void
  media(id: unknown, kind: MediaKind, name?: string): boolean
  table(header: string[], rows: string[][], markdownColumns: number[]): void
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

// Choose one display language. Raw content keeps all versions. Never mistake
// an ordinary property (e.g. "id" or "url") for a language.
export function localized<T>(value: unknown, valid: (entry: unknown) => entry is T): T | undefined {
  if (!object(value)) return
  let english: T | undefined
  let other: T | undefined
  for (const key of Object.keys(value)) {
    if (!/^[a-z]{2}[-_][a-z]{2,4}$/iu.test(key)) continue
    const candidate = value[key]
    if (!valid(candidate)) continue
    const locale = key.toLowerCase().replace('-', '_')
    if (locale === 'zh_cn') return candidate
    if (locale === 'en_us') english ??= candidate
    else other ??= candidate
  }
  return english ?? other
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
