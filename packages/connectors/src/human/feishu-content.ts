import { contextTableText, type ContextMessagePart, type ContextSignal } from '@agentmux/core'
import { projectFeishuCard } from './feishu-card.js'
import { cardEntities, projectFeishuMarkdown } from './feishu-markdown.js'
import { resourceUnavailable } from './message-resource.js'
import { hasVisibleContent, line, localized, nativeMarks, nonblank, object, resourceKey, webLink,
  type FeishuNode as Node, type FeishuProjection, type FeishuStyle, type MediaKind } from './feishu-projection.js'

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

function displayLabels(labels: ContextSignal['mentionLabels']) {
  return new Map(labels?.map(({ key, name }) => [key, mention(name)]))
}

function noticeLabel(value: unknown) {
  if (!object(value)) return line(value)
  return line(localized(value.i18n_text, nonblank)) || line(value.name) || line(value.text)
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
      const items = Array.isArray(field) ? field : object(field) && Array.isArray(field.items) ? field.items : []
      labels.set(key, noticeLabel(field) || items.map(noticeLabel).filter(Boolean).join(', ') || token)
    }
    const value = labels.get(key)!
    if (value.length - token.length > budget) return token
    budget -= value.length - token.length
    return value
  })
}

function postStyle(style: unknown): FeishuStyle | undefined {
  const marks = nativeMarks(style)
  if (marks.size) return { marks: [...marks] }
}

function postContent(value: unknown) {
  if (!Array.isArray(value) && !object(value)) return nonblank(value)
  return hasVisibleContent(out => projectPostContent(value, out))
}

function postBody(value: unknown) {
  if (!object(value) || value.tag === 'table') return value
  if (postContent(value.content_v2)) return value.content_v2
  if (!nonblank(value.text) || postContent(value.content)) return value.content
  return value.text
}

function postFiles(value: unknown) {
  return object(value) && Array.isArray(value.file_attachments) ? value.file_attachments.filter(object) : []
}

function postVariant(value: unknown): value is Node | unknown[] | string {
  return postContent(postBody(value)) || object(value) && (nonblank(value.title) ||
    postFiles(value).some(file => resourceKey(file.file_key ?? file.key)))
}

function attachment(node: Node, kind: MediaKind, out: FeishuProjection) {
  if (kind !== 'image') out.media(node.file_key ?? node.media_key ?? node.audio_key, kind, line(node.file_name ?? node.name))
  if (kind === 'image' || kind === 'video') out.media(node.image_key ?? node.img_key, 'image')
}

function projectPostContent(content: unknown, out: FeishuProjection) {
  function inline(value: unknown) {
    if (typeof value === 'string') { out.text(value); return }
    if (!object(value)) return
    const style = out.rich && !out.collecting && Array.isArray(value.style) ? postStyle(value.style) : undefined
    const caption = typeof value.text === 'string' ? value.text : typeof value.content === 'string' ? value.content : ''
    switch (value.tag) {
      case 'table': return projectFeishuCard(value, out)
      case 'img': case 'image': return attachment(value, 'image', out)
      case 'media': case 'video': return attachment(value, 'video', out)
      case 'file': case 'audio': return attachment(value, value.tag, out)
      case 'a': return out.link(value.href ?? value.url, caption, style)
      case 'at': {
        const key = line(value.user_id ?? value.id)
        const name = line(value.user_name ?? value.name) || out.labels.get(key) || key
        if (name) out.text(mention(name), out.rich === 'styled' ? { ...style, role: 'mention' } : undefined)
        return
      }
      case 'md': case 'markdown': case 'lark_md': return projectFeishuMarkdown(caption, out, style)
      case 'code_block': return out.code(caption, style)
      case 'emotion':
        if (nonblank(value.emoji_type)) out.text('[' + line(value.emoji_type) + ']', style)
        return
      case 'hr':
        if (out.rich === 'styled') out.text('───', { role: 'divider' })
        else out.text('\n')
        return
      default: out.text(value.un_escape === true && !out.collecting ? cardEntities(caption) : caption, style)
    }
  }
  if (!Array.isArray(content)) return inline(content)
  for (const [index, row] of content.entries()) {
    if (out.done) break
    if (index) out.text('\n')
    if (!Array.isArray(row)) inline(row)
    else for (const item of row) {
      if (out.done) break
      inline(item)
    }
  }
}

function projectPost(body: Node, out: FeishuProjection) {
  const root = object(body.post) ? body.post : body
  const post = localized(root, postVariant) ?? root
  const content = postBody(post)
  if (object(post) && nonblank(post.title)) {
    out.text(post.title, { role: 'title' })
    if (postContent(content)) out.separate()
  }
  projectPostContent(content, out)
  // The selected translation and its wrappers can each carry standalone
  // attachments. A key repeated on the wrapper still names one file.
  const files = new Set<string>()
  for (const owner of new Set([post, root, body])) {
    for (const file of postFiles(owner)) {
      const key = file.file_key ?? file.key
      if (!resourceKey(key) || files.has(key)) continue
      files.add(key)
      out.media(key, 'file', line(file.file_name ?? file.name))
    }
  }
}

function projectBody(kind: ContextSignal['kind'], body: Node, out: FeishuProjection) {
  switch (kind) {
    case 'post': return projectPost(body, out)
    case 'card': return projectFeishuCard(body, out)
    case 'video': case 'audio': case 'file': case 'image': return attachment(body, kind, out)
    case 'other': {
      const notice = systemText(body)
      if (notice) out.text(notice)
      else for (const field of [body.title, body.text, body.content, body.description]) {
        if (nonblank(field)) { out.separate(); out.text(field) }
      }
    }
  }
}

// Capture, explicit reads and inline previews agree on the same visible
// nodes. Neither a callback value nor an unselected translation grants access.
export function feishuResources(kind: ContextSignal['kind'], body: unknown, mentionLabels?: ContextSignal['mentionLabels']) {
  const keys = new Map<string, 'file' | 'image'>()
  if (!object(body)) return keys
  const skip = () => {}
  projectBody(kind, body, {
    rich: true, collecting: true, labels: displayLabels(mentionLabels), text: skip, separate: skip, link: skip,
    code: skip, markdown: skip, table: skip,
    media(key, type) {
      if (!resourceKey(key)) return false
      keys.set(key, type === 'image' ? 'image' : 'file')
      return true
    }
  })
  return keys
}

function boundedParts(parts: ContextMessagePart[]) {
  if (parts.length > 1024 || parts.some(part => 'text' in part && part.text.length > 65536)) return
  if (!parts.some(part => part.kind !== 'text' || part.text.trim())) return
  return JSON.stringify(parts).length <= 262144 ? parts : undefined
}

/** Personal, offline projection. Never execute card actions or fetch a URL from the body. */
export function feishuMessageParts(event: ContextSignal, rich: boolean | 'styled' = true): ContextMessagePart[] | undefined {
  if (!event.text || event.retained || event.deleted) return
  const labels = displayLabels(event.mentionLabels)
  if (event.kind === 'text') {
    if (!labels.size) return
    const value = event.text.replace(/@_(?:user_\d+|all)\b/gu, key => labels.get(key) ?? key)
    return value === event.text ? undefined : boundedParts([{ kind: 'text', text: value }])
  }
  let body: unknown
  try { body = JSON.parse(event.text) } catch { return }
  if (!object(body)) return
  const parts: ContextMessagePart[] = []
  const saved = new Set(event.resources)
  let styled = rich === 'styled'
  let boundary = 0
  function hint(style?: FeishuStyle) {
    return styled && style && Object.keys(style).length ? { style } : {}
  }
  function text(value: string, style?: FeishuStyle) {
    if (!value) return
    const last = parts.at(-1)
    const attrs = hint(style)
    const format = rich && !attrs.style && (style?.role === 'action' || style?.marks?.includes('code')) ? 'literal' : undefined
    if (parts.length > boundary && last?.kind === 'text' && last.format === format && !last.style && !attrs.style) last.text += value
    else parts.push({ kind: 'text', text: value, ...(format && { format }), ...attrs })
  }
  function beginDisclosure(title: () => void, expanded: boolean) {
    const first = parts.length
    title()
    const start = parts.length
    const titleSize = start - first
    boundary = start
    return () => {
      const heading = parts[first]
      if (!titleSize || !heading || !('text' in heading) || !heading.text.trim() ||
          heading.style?.role !== 'title' || heading.kind === 'text' && heading.format === 'code') return
      for (let index = first; index < start; index++) {
        const part = parts[index]!
        if (!('text' in part) || part.disclosure) return
      }
      for (let index = start; index < parts.length; index++) {
        const part = parts[index]!
        if (part.kind === 'text' && (!part.text.trim() || part.style?.role === 'divider')) continue
        heading.disclosure = { size:parts.length - start, expanded, ...(titleSize > 1 && { titleSize }) }
        boundary = parts.length
        return
      }
    }
  }
  const projection: FeishuProjection = {
    rich, labels, text, ...(styled && {beginDisclosure}),
    separate() {
      const last = parts.at(-1)
      if (last && (last.kind !== 'text' || !last.text.endsWith('\n'))) text('\n')
    },
    link(href, label, style) {
      if (webLink(href))
        parts.push({ kind: 'link', text: label || href, href, ...hint(style) })
      else text(label, style)
    },
    markdown(value, style) {
      if (value) parts.push({ kind: 'text', text: value, format: 'markdown', ...hint(style) })
    },
    code(value, style) {
      if (value) parts.push({ kind: 'text', text: value, format: 'code', ...hint(style) })
    },
    media(id, kind, name) {
      if (!resourceKey(id) || !saved.has(id)) return false
      const label = line(name)
      parts.push({ kind, resourceId: id, ...(label && { name: label }) })
      return true
    },
    table(header, rows, markdownColumns) {
      if (!header.length || header.length * (rows.length + 1) > 2048) return
      const table = { kind: 'table' as const, header, rows, ...(markdownColumns.length && { markdownColumns }) }
      const value = contextTableText(table)
      if (value.trim() && value.length <= 65536) parts.push(table)
    }
  }
  projectBody(event.kind, body, projection)
  const result = boundedParts(parts)
  // Styling can split a long paragraph into more runs than the public page
  // admits. Its readable rich projection must remain available.
  if (!result && styled && parts.some(part => 'style' in part)) {
    styled = false
    boundary = 0
    delete projection.beginDisclosure
    parts.length = 0
    projectBody(event.kind, body, projection)
    return boundedParts(parts)
  }
  return result
}

type Original = Pick<ContextSignal, 'kind' | 'text' | 'mentionLabels'>

function storedResources(event: Original) {
  let body: unknown
  try { body = JSON.parse(event.text) } catch { return }
  if (object(body)) return feishuResources(event.kind, body, event.mentionLabels)
}

export function feishuResourceKeys(original: Original) {
  const resources = storedResources(original)
  return resources && [...resources.keys()]
}

export function feishuResourceType(event: ContextSignal, key: string) {
  if (!/^[\w-]+$/u.test(event.id) || event.deleted || event.retained || !resourceKey(key) || !event.resources?.includes(key))
    return resourceUnavailable()
  return storedResources(event)?.get(key) ?? resourceUnavailable()
}
