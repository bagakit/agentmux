import type { ContextMessagePart, ContextSignal } from '@agentmux/core'
import { resourceUnavailable } from './message-resource.js'

type Node = Record<string, unknown>
const object = (value: unknown): value is Node => !!value && typeof value === 'object' && !Array.isArray(value)
const line = (value: unknown) => typeof value === 'string' ? value.trim().replace(/[\p{Cc}]/gu, ' ').slice(0, 256) : ''

/** Personal, offline projection. Never execute card actions or fetch a URL from the body. */
export function feishuMessageParts(event: ContextSignal) {
  if (event.kind === 'text' || !event.text) return
  let body: unknown
  try { body = JSON.parse(event.text) } catch { return }
  if (!object(body)) return
  const parts: ContextMessagePart[] = []
  const missing = new Set(event.resources)
  function text(value: string) {
    if (!value) return
    const last = parts.at(-1)
    if (last?.kind === 'text') last.text += value
    else parts.push({ kind: 'text', text: value })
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
    for (const match of value.matchAll(/\[([^\]\n]{1,256})\]\((https?:\/\/[^\s)]{1,4096})\)/giu)) {
      text(value.slice(start, match.index))
      link(match[2], match[1]!)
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
    const node = value
    const tag = node.tag
    const caption = typeof node.text === 'string' ? node.text : object(node.text) && typeof node.text.content === 'string' ? node.text.content : ''
    const href = node.href ?? node.url ?? (object(node.multi_url) && node.multi_url.url)
    if (tag === 'a' || tag === 'button') { link(href, caption); return }
    if (tag === 'at') { text('@' + (line(node.user_name) || line(node.user_id))); return }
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
      if (!node[key]) continue
      if (['header','title','subtitle','fields','actions'].includes(key) && parts.length) text('\n')
      visit(node[key], depth + 1)
      if (key === 'header' || key === 'title') text('\n')
    }
  }
  const root = object(body.post) ? body.post : body
  const locale = Object.keys(root).find(key => /^[a-z]{2}_[a-z]{2}$/i.test(key))
  visit(root.zh_cn ?? root.en_us ?? (locale && root[locale]) ?? root)
  for (const id of missing) media(id, event.kind === 'image' || id.startsWith('img_') ? 'image' : 'file')
  return parts.length && parts.length <= 1024 && JSON.stringify(parts).length <= 262144 ? parts : undefined
}

export function feishuResourceType(event: ContextSignal, key: string) {
  if (!/^[\w-]+$/u.test(event.id) || !/^[\w.-]+$/u.test(key) || key === '.' || key === '..' || !event.resources?.includes(key))
    return resourceUnavailable()
  const part = feishuMessageParts(event)?.find(item => 'resourceId' in item && item.resourceId === key)
  return part?.kind === 'image' || event.kind === 'image' || key.startsWith('img_') ? 'image' : 'file'
}
