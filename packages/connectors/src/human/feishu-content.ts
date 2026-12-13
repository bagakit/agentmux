import type { ContextMessagePart, ContextSignal } from '@agentmux/core'
import { resourceUnavailable } from './message-resource.js'

type Node = Record<string, unknown>
const object = (value: unknown): value is Node => !!value && typeof value === 'object' && !Array.isArray(value)
const line = (value: unknown) => typeof value === 'string' ? value.trim().replace(/[\p{Cc}]/gu, ' ').slice(0, 256) : ''

// Keep the same preference as saved posts. Only one translation belongs in
// the searchable projection; the original body keeps every variant intact.
function localized<T>(value: unknown, valid: (entry: unknown) => entry is T): T | undefined {
  if (!object(value)) return
  if (valid(value.zh_cn)) return value.zh_cn
  if (valid(value.en_us)) return value.en_us
  for (const key of Object.keys(value)) {
    const candidate = value[key]
    if (/^[a-z]{2}_[a-z]{2}$/i.test(key) && valid(candidate)) return candidate
  }
}

const nonblank = (value: unknown): value is string => typeof value === 'string' && !!value.trim()
const elements = (value: unknown): value is unknown[] => Array.isArray(value) && value.length > 0
const validName = (value: unknown): value is string =>
  nonblank(value) && value.length <= 256 && !/[\x00-\x1f\x7f]/u.test(value)

export function feishuSenderName(sender: Node) {
  const name = sender.sender_name
  return (validName(name) ? name : localized(sender.sender_i18n_names, validName))?.trim()
}

// Only native keys can replace placeholders. An ambiguous key is not a
// display hint, even when one of its occurrences has a readable name.
export function feishuMentionLabels(mentions: Node[]) {
  const names = new Map<string, string>()
  for (const { key, name } of mentions) {
    if (typeof key !== 'string' || key.length > 64 || !/^@_(?:user_\d+|all)$/u.test(key)) continue
    const label = validName(name) ? name.trim() : key === '@_all' ? 'all' : ''
    names.set(key, names.has(key) ? '' : label)
  }
  return Array.from(names, ([key, name]) => ({ key, name })).filter(label => label.name)
}

function mention(name: string) {
  return name.startsWith('@') ? name : '@' + name
}

function systemText(body: Node) {
  const template = body.template ?? body.message_template
  if (!nonblank(template)) return
  const fields = object(body.content_values) ? body.content_values : body
  const labels = new Map<string, string>()
  let budget = 65536 - template.length
  // Resolve only placeholders requested by the native template, once each.
  // Keep unknown placeholders visible and never traverse actions or IDs.
  return template.replace(/\{(\w{1,64})\}/gu, (token, key: string) => {
    if (!labels.has(key)) {
      const field = fields[key]
      const names = (Array.isArray(field) ? field : [field]).map(value => {
        if (!object(value)) return line(value)
        return line(localized(value.i18n_text, nonblank) ?? value.name ?? value.text)
      })
      labels.set(key, names.filter(Boolean).join(', ') || token)
    }
    const value = labels.get(key)!
    if (value.length - token.length > budget) return token
    budget -= value.length - token.length
    return value
  })
}

function cardField(node: Node) {
  return object(node.property) ? { ...node.property, ...node } : node
}

function cardContent(node: Node) {
  return localized(node.i18n_content ?? node.i18nContent, nonblank) ?? localized(node.i18n, nonblank) ?? node.content
}

function boundedParts(parts: ContextMessagePart[]) {
  if (parts.length > 1024 || parts.some(part => 'text' in part && part.text.length > 65536)) return
  if (!parts.some(part => part.kind !== 'text' || part.text.trim())) return
  return JSON.stringify(parts).length <= 262144 ? parts : undefined
}

/** Personal, offline projection. Never execute card actions or fetch a URL from the body. */
export function feishuMessageParts(event: ContextSignal) {
  if (!event.text) return
  const labels = event.mentionLabels && new Map(event.mentionLabels.map(({ key, name }) => [key, mention(name)]))
  if (event.kind === 'text') {
    if (!labels?.size) return
    const value = event.text.replace(/@_(?:user_\d+|all)\b/gu, key => labels.get(key) ?? key)
    return value === event.text ? undefined : boundedParts([{ kind: 'text', text: value }])
  }
  let body: unknown
  try { body = JSON.parse(event.text) } catch { return }
  if (!object(body)) return
  if (event.kind === 'other') {
    const notice = systemText(body)
    if (notice) return boundedParts([{ kind: 'text', text: notice }])
  }
  const parts: ContextMessagePart[] = []
  const missing = new Set(event.resources)
  function text(value: string) {
    if (!value) return
    const last = parts.at(-1)
    if (last?.kind === 'text') last.text += value
    else parts.push({ kind: 'text', text: value })
  }
  function separate() {
    const last = parts.at(-1)
    if (last && (last.kind !== 'text' || !last.text.endsWith('\n'))) text('\n')
  }
  function link(href: unknown, label: string) {
    const url = typeof href === 'string' && href.length <= 4096 && /^https?:\/\//i.test(href) &&
      !/[\p{Cc}]/u.test(href) && URL.parse(href)
    if (url && !url.username && !url.password)
      parts.push({ kind: 'link', text: label || String(href), href: String(href) })
    else text(label)
  }
  function markdown(value: string) {
    let start = 0
    const inline = /\[([^\]\n]{1,256})\]\((https?:\/\/[^\s)]{1,4096})\)|<at\s+id=["']?([\w-]{1,128})["']?\s*>([^<\n]{0,256})<\/at>/giu
    for (const match of value.matchAll(inline)) {
      text(value.slice(start, match.index))
      if (match[3]) text(mention(line(match[4]) || match[3]))
      else link(match[2], match[1]!)
      start = match.index + match[0].length
    }
    text(value.slice(start))
  }
  function media(id: unknown, kind: 'image'|'file'|'audio'|'video', name = '') {
    if (typeof id === 'string' && missing.delete(id))
      parts.push({ kind, resourceId: id, ...(name && { name }) })
  }
  function visit(value: unknown, depth = 0, separated = true) {
    if (depth > 24 || parts.length > 1024) return
    if (typeof value === 'string') { markdown(value); return }
    if (Array.isArray(value)) {
      value.forEach((child, i) => {
        if (separated && i) text('\n')
        visit(child, depth + 1, !Array.isArray(child))
      })
      return
    }
    if (!object(value)) return
    const node = cardField(value)
    const tag = node.tag
    const label = object(node.text) ? cardContent(cardField(node.text)) : node.text
    const caption = typeof label === 'string' ? label : ''
    const href = node.href ?? node.url ?? (object(node.multi_url) && node.multi_url.url)
    if (tag === 'a' || tag === 'button') { link(href, caption); return }
    if (tag === 'at') {
      const key = line(node.user_id ?? node.id)
      const name = line(node.user_name ?? node.name) || labels?.get(key) || key
      if (name) text(mention(name))
      return
    }
    if (tag === 'md' && caption) { markdown(caption); return }
    if (tag === 'table' && Array.isArray(node.columns) && Array.isArray(node.rows)) {
      // Only declared columns, in display order. No hidden fields or actions.
      const columns = new Map<string, string>()
      for (const column of node.columns) if (object(column) && nonblank(column.name))
        columns.set(column.name, line(column.display_name) || line(column.name))
      if (!columns.size || columns.size * node.rows.length > 2048) return
      const keys = [...columns.keys()]
      text([...columns.values()].join('\t'))
      for (const row of node.rows) {
        if (!object(row)) continue
        text('\n')
        keys.forEach((name, i) => {
          if (i) text('\t')
          const value = row[name]
          if (typeof value === 'number' || typeof value === 'boolean') text(String(value))
          else visit(value, depth + 1)
        })
      }
      return
    }
    if (tag === 'emotion') { text('[' + line(node.emoji_type) + ']'); return }
    if (tag === 'hr') { text('\n'); return }
    if (tag === 'img' && node.img_key) media(node.img_key, 'image')
    media(node.image_key, 'image')
    const kind = tag === 'media' || event.kind === 'video' ? 'video' : event.kind === 'audio' ? 'audio' : 'file'
    media(node.file_key ?? node.media_key ?? node.audio_key, kind, line(node.file_name ?? node.name))
    if (typeof href === 'string') link(href, caption)
    else if (typeof node.text === 'string') text(node.text)
    else if (node.text) visit(node.text, depth + 1)
    for (const key of ['header','title','subtitle','content','body','elements','columns','fields','actions','description','extra']) {
      const field = key === 'content' ? cardContent(node)
        : key === 'elements' ? localized(node.i18n_elements ?? node.i18nElements, elements) ?? node.elements
        : node[key]
      if (!field) continue
      if (['header','title','subtitle','fields','actions'].includes(key)) separate()
      visit(field, depth + 1)
      if (key === 'header' || key === 'title') separate()
    }
  }
  const root = object(body.post) ? body.post : body
  visit(localized(root, value => object(value) || elements(value) || nonblank(value)) ?? root)
  for (const id of missing) media(id, event.kind === 'image' || id.startsWith('img_') ? 'image' : 'file')
  return boundedParts(parts)
}

export function feishuResourceType(event: ContextSignal, key: string) {
  if (!/^[\w-]+$/u.test(event.id) || !/^[\w.-]+$/u.test(key) || key === '.' || key === '..' || !event.resources?.includes(key))
    return resourceUnavailable()
  const part = feishuMessageParts(event)?.find(item => 'resourceId' in item && item.resourceId === key)
  return part?.kind === 'image' || event.kind === 'image' || key.startsWith('img_') ? 'image' : 'file'
}
