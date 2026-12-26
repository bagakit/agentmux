import { contextTableText, type ContextMessagePart, type ContextMessagePresentation, type ContextSignal } from '@agentmux/core'
import { mention, mentionRuns, mentionStyle, projectMentionText, validName } from './feishu-mentions.js'
import { shareBody, shareLabels, sharePresentation } from './feishu-shares.js'
import { projectSchedule, scheduleLabels } from './feishu-schedule.js'
import { projectFeishuCard } from './feishu-card.js'
import { cardEntities, nativeParagraphs, projectFeishuMarkdown } from './feishu-markdown.js'
import { resourceUnavailable } from './message-resource.js'
import { emoji, hasVisibleContent, line, localized, nativeMarks, nonblank, object, oversizedTable, resourceKey, styled, webLink,
  type ButtonAppearance, type FeishuNode as Node, type FeishuProjection, type FeishuStyle, type MediaKind } from './feishu-projection.js'

export function feishuSenderName(sender: Node) {
  const name = sender.sender_name
  return (validName(name) ? name : localized(sender.sender_i18n_names, validName))?.trim()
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

function postContent(value: unknown, supplemental = false) {
  if (!Array.isArray(value) && !object(value)) return nonblank(value)
  return hasVisibleContent(out => projectPostContent(value, out, supplemental))
}

function postBody(value: unknown, supplemental: boolean) {
  if (!object(value) || value.tag === 'table') return value
  if (postContent(value.content_v2)) return value.content_v2
  if (!nonblank(value.text) && (!supplemental || !value.content_v2)) return value.content
  if (postContent(value.content)) return value.content
  if (nonblank(value.text)) return value.text
  return postContent(value.content_v2, true) ? value.content_v2 : value.content
}

function postFiles(value: unknown) {
  return object(value) && Array.isArray(value.file_attachments) ? value.file_attachments.filter(object) : []
}

function postVariant(value: unknown, supplemental = false): value is Node | unknown[] | string {
  return postContent(postBody(value, supplemental), supplemental) || object(value) && (nonblank(value.title) ||
    postFiles(value).some(file => resourceKey(file.file_key ?? file.key)))
}

function attachment(node: Node, kind: MediaKind, out: FeishuProjection) {
  if (kind !== 'image') out.media(node.file_key ?? node.media_key ?? node.audio_key, kind, line(node.file_name ?? node.name))
  if (kind === 'image' || kind === 'video') out.media(node.image_key ?? node.img_key, 'image')
}

function postCaption(run: Node) {
  return typeof run.text === 'string' ? run.text : typeof run.content === 'string' ? run.content : ''
}

function postParagraph(rows: unknown[], start: number) {
  let end = start, blank = true, structured = false
  function* runs() {
    for (; end < rows.length; end++) {
      const row = rows[end]
      for (const run of Array.isArray(row) ? row : [row]) {
        if (typeof run === 'string' || object(run) && run.tag === 'text') {
          const marks = object(run) && Array.isArray(run.style) ? nativeMarks(run.style) : undefined
          const text = typeof run === 'string' ? run : postCaption(run)
          const code = marks?.has('code')
          if (text.trim()) {
            blank = false
            if (marks?.size && !code) structured = true
          }
          yield code ? undefined : text
        } else {
          blank = false
          if (object(run) && (run.tag === 'at' && (nonblank(run.user_name ?? run.name) || nonblank(run.user_id ?? run.id)) ||
            run.tag === 'a' && webLink(run.href ?? run.url))) structured = true
          yield undefined
        }
      }
      yield null
    }
  }
  const wrapped = nativeParagraphs(runs())
  return { blank, wrapped, structured, end: wrapped ? end : start }
}

function includesMention(text: (string | undefined)[], labels: FeishuProjection['labels']) {
  if (!labels.size) return false
  return text.some(value => {
    if (!value?.includes('@_')) return false
    let found = false
    mentionRuns(value, labels, (_, key) => { found ||= !!key })
    return found
  })
}

function nextPostParagraph(rows: unknown[], start: number) {
  for (let i = start; i < rows.length; i++) {
    const candidate = postParagraph(rows, i)
    if (!candidate.blank) return candidate.wrapped
  }
}

function projectPostContent(content: unknown, out: FeishuProjection, supplemental = true) {
  function inline(value: unknown, paragraph?: string) {
    if (typeof value === 'string') return projectMentionText(paragraph ?? value, out)
    if (!object(value)) return
    const style = !out.collecting && Array.isArray(value.style) ? postStyle(value.style) : undefined
    const caption = paragraph ?? postCaption(value)
    switch (value.tag) {
      case 'text': return projectMentionText(value.un_escape === true && !out.collecting ? cardEntities(caption) : caption, out, style)
      case 'table': return projectFeishuCard(value, out, supplemental)
      case 'img': case 'image': return attachment(value, 'image', out)
      case 'media': case 'video': return attachment(value, 'video', out)
      case 'file': case 'audio': return attachment(value, value.tag, out)
      case 'a': return out.link(value.href ?? value.url, caption, style)
      case 'at': {
        const key = line(value.user_id ?? value.id)
        const label = line(value.user_name ?? value.name)
        const name = out.labels.get(label) || label || out.labels.get(key) || key
        if (name) out.text(mention(name), styled(out) ? mentionStyle(out,key,mention(name),style,label) : undefined)
        return
      }
      case 'md': case 'markdown': case 'lark_md': return projectFeishuMarkdown(caption, out, style)
      case 'code_block': return out.code(caption, style, value.language)
      case 'emoji': case 'emotion':
        if (supplemental) return emoji(value, out, style, caption)
        if (value.tag === 'emotion') {
          if (nonblank(value.emoji_type)) out.text('[' + line(value.emoji_type) + ']', style)
        } else out.text(value.un_escape === true ? cardEntities(caption) : caption, style)
        return
      case 'hr':
        if (styled(out)) out.text('───', { role: 'divider' })
        else out.text('\n')
        return
      default: out.text(value.un_escape === true && !out.collecting ? cardEntities(caption) : caption, style)
    }
  }
  const rows = Array.isArray(content) ? content : [content]
  let previousWrapped = false
  for (let index = 0; index < rows.length && !out.done; index++) {
    // One complete wrapper can be the entire rich post. Within mixed
    // content, require another paragraph or native structure. Never
    // interpret the same characters in an ordinary text message.
    const candidate = out.collecting ? undefined : postParagraph(rows, index)
    const wrapped = candidate?.wrapped
    const end = candidate?.end ?? index
    const standalone = rows.length === 1 && wrapped?.text.length === 1 && wrapped.text[0]?.trim()
    const text = wrapped && (standalone || wrapped.count > 1 || previousWrapped || candidate?.structured ||
      end > index || includesMention(wrapped.text, out.labels) || nextPostParagraph(rows, end + 1)) ? wrapped.text : undefined
    if (!candidate?.blank) previousWrapped = !!wrapped
    let offset = 0
    for (let i = index; i <= end && !out.done; i++) {
      const row = rows[i]
      if (i) out.text('\n')
      for (const item of Array.isArray(row) ? row : [row]) {
        if (out.done) break
        inline(item, text?.[offset++])
      }
    }
    index = end
  }
}

function projectPost(body: Node, out: FeishuProjection) {
  const root = object(body.post) ? body.post : body
  // A newly recognized emoji cannot replace the body or translation which
  // supplied the archived media. Prefer it only when those choices are blank.
  const post = localized(root, postVariant) ??
    (postVariant(root) ? root : localized(root, value => postVariant(value, true))) ?? root
  const content = postBody(post, true)
  if (object(post) && nonblank(post.title)) {
    out.text(post.title, { role: 'title' })
    if (postContent(content, true)) out.separate()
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

// These Open API messages share the 'other' envelope. Never infer a type
// from opaque identifiers or turn a sticker/folder key into a download.
const otherLabels = new Map([
  ['sticker','Sticker'], ['folder','Folder'], ...shareLabels,
  ['location','Location'], ['vote','Poll'], ...scheduleLabels,
  ['hongbao','Red packet']
])

export function knownOtherType(type: string) {
  return otherLabels.has(type)
}

function projectOther(type: string, body: Node, out: FeishuProjection) {
  const detail = (text: unknown) => {
    if (nonblank(text)) { out.separate(); out.text(text) }
  }
  if (scheduleLabels.has(type))
    return projectSchedule(type, body, out, summary => { out.separate(); projectPost(summary, out) })
  const share = sharePresentation(type, body)
  if (share) {
    out.text(share.title, {role:'title'})
    if ('description' in share) detail(share.description)
    return
  }
  if (!(type === 'hongbao' && nonblank(body.text)))
    out.text(otherLabels.get(type)!, {role:'title'})
  for (const value of [body.title, body.text, body.content, body.description]) detail(value)
  switch (type) {
    case 'sticker': {
      // The message resource APIs do not serve sticker file keys. Preserve
      // the sender's description without requesting remote thumbnails.
      if (![body.title, body.text, body.content, body.description].some(nonblank))
        detail([body.name,body.alt,body.label].find(nonblank))
      out.separate()
      out.text('Sticker image unavailable from this source', {role:'note'})
      break
    }
    case 'folder': detail(body.file_name); break
    case 'location': {
      detail(body.name)
      const {latitude, longitude} = body
      const coordinate = (value: unknown, limit: number) => typeof value === 'string' &&
        /^-?\d{1,3}(?:\.\d+)?$/u.test(value) && Math.abs(Number(value)) <= limit
      if (coordinate(latitude, 90) && coordinate(longitude, 180)) detail(latitude + ', ' + longitude)
      break
    }
    case 'vote':
      detail(body.topic)
      if (Array.isArray(body.options)) for (const option of body.options) {
        const text = object(option) ? option.text : option
        if (nonblank(text)) detail('• ' + text)
      }
      break
  }
}

function projectBody(kind: ContextSignal['kind'], body: Node, out: FeishuProjection, nativeType?: string) {
  switch (kind) {
    case 'post': return projectPost(body, out)
    case 'card': return projectFeishuCard(body, out)
    case 'video': case 'audio': case 'file': case 'image': return attachment(body, kind, out)
    case 'other': {
      if (nativeType && knownOtherType(nativeType)) return projectOther(nativeType, body, out)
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

type Card = Extract<ContextMessagePresentation, {kind:'card'}>

/** Personal, offline projection. Never execute card actions or fetch a URL from the body. */
export function feishuMessageParts(event: ContextSignal, rich: FeishuProjection['rich'] = true) {
  return projectMessage(event, rich)
}

function projectMessage(event: ContextSignal, rich: FeishuProjection['rich'], card?: Card): ContextMessagePart[] | undefined {
  if (!event.text || event.retained || event.deleted) return
  const labels = displayLabels(event.mentionLabels)
  const identities = new Map<string,string>()
  if (rich === 'structured' && event.mentionLabels) {
    const recipients = new Set(event.mentions)
    for (const {key,senderId} of event.mentionLabels)
      if (senderId && recipients.has(senderId)) identities.set(key,senderId)
  }
  if (event.kind === 'text') {
    if (!labels.size) return
    const runs: ContextMessagePart[] = []
    let value = ''
    mentionRuns(event.text, labels, (text, key) => {
      value += text
      if (rich === 'structured' && runs.length <= 1024) runs.push(key
        ? {kind:'text', text, style:mentionStyle({identities,labels},key,text)} : {kind:'text', text})
    })
    if (value === event.text) return
    return boundedParts(runs) ?? boundedParts([{kind:'text', text:value}])
  }
  let body: unknown
  try { body = JSON.parse(event.text) } catch { return }
  if (!object(body)) return
  const parts: ContextMessagePart[] = []
  const saved = new Set(event.resources)
  let withStyles = rich === 'styled' || rich === 'structured'
  let boundary = 0
  let columnStart = -1
  function hint(style?: FeishuStyle) {
    if (style?.level && style.role !== 'title') {
      style = { ...style }
      delete style.level
    }
    return withStyles && style && Object.keys(style).length ? { style } : {}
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
  function columns(columns: Node[], render: (column: Node) => void) {
    const index = parts.length
    const sizes: number[] = []
    const weights: number[] = []
    const marker = {kind:'columns' as const, sizes, weights}
    parts.push(marker)
    const outer = columnStart
    for (const column of columns) {
      const start = parts.length
      columnStart = boundary = start
      render(column)
      if (!parts.slice(start).some(part => part.kind !== 'text' || part.text.trim())) {
        parts.length = start
        continue
      }
      sizes.push(parts.length - start)
      const weight = column.weight
      weights.push(typeof weight === 'number' && Number.isInteger(weight) && weight >= 1 && weight <= 100 ? weight : 1)
    }
    columnStart = outer
    if (sizes.length < 2) parts.splice(index, 1)
    else if (weights.every(value => value === 1)) parts[index] = { kind:'columns', sizes }
    boundary = parts.length
  }
  // A column with no visible sibling loses its marker after projection.
  // Resolve indices from surviving parts only, once all groups are closed.
  const buttons = card && new Map<ContextMessagePart, ButtonAppearance>()
  const projection: FeishuProjection = {
    rich, labels, identities, text, ...(withStyles && {beginDisclosure}), ...(rich === 'structured' && { columns }),
    separate() {
      if (parts.length === columnStart) return
      const last = parts.at(-1)
      if (last && (last.kind !== 'text' || !last.text.endsWith('\n'))) text('\n')
    },
    header(tone) {
      if (!parts.length || parts.some(part => !('text' in part) || part.disclosure ||
        part.kind === 'text' && part.format === 'code' || part.style?.role === 'action')) return
      boundary = parts.length
      if (!card) return
      card.headerSize = parts.length
      if (tone) card.tone = tone
    },
    link(href, label, style, appearance) {
      const index = parts.length
      if (webLink(href))
        parts.push({ kind: 'link', text: label || href, href, ...hint(style) })
      else text(label, style)
      if (appearance && parts[index]) buttons?.set(parts[index], appearance)
    },
    markdown(value, style) {
      if (value) parts.push({ kind: 'text', text: value, format: 'markdown', ...hint(style) })
    },
    code(value, style, language) {
      const named = rich === 'structured' && typeof language === 'string' && /^[a-zA-Z0-9_+#.-]{1,48}$/u.test(language)
      if (value) parts.push({ kind: 'text', text: value, format: 'code', ...hint(style), ...(named && { language }) })
    },
    media(id, kind, name) {
      if (!resourceKey(id) || !saved.has(id)) return false
      const label = line(name)
      parts.push({ kind, resourceId: id, ...(label && { name: label }) })
      return true
    },
    table(header, rows, markdownColumns, align, originalRows) {
      if (!header.length) return
      if (header.length * (rows.length + 1) > 2048) return oversizedTable(projection)
      const table = { kind: 'table' as const, header, rows, ...(markdownColumns.length && { markdownColumns }),
        ...(rich === 'structured' && align?.some(Boolean) && { align }) }
      const value = contextTableText(table)
      if (value.length > 65536) {
        // Retry only these cells. Keep styles, attachments and other mentions intact.
        if (!originalRows) return oversizedTable(projection)
        table.rows = originalRows()
        if (contextTableText(table).length > 65536) return oversizedTable(projection)
        text('Table too large with expanded names. Showing original mentions.', {role:'note'})
        projection.separate()
      }
      if (value.trim()) parts.push(table)
    }
  }
  projectBody(event.kind, body, projection, event.nativeType)
  let result = boundedParts(parts)
  if (card && !result) {
    delete card.tone
    card.headerSize = 0
  }
  if (card && result && buttons?.size) {
    result.forEach((part, index) => {
      const appearance = buttons.get(part)
      if (appearance) (card.actions ??= []).push({ index, appearance })
    })
  }
  // Styling can split a long paragraph into more runs than the public page
  // admits. Its readable rich projection must remain available.
  if (!result && rich === 'structured') return feishuMessageParts(event, 'styled')
  if (!result && withStyles && parts.some(part => 'style' in part)) {
    withStyles = false
    boundary = 0
    delete projection.beginDisclosure
    parts.length = 0
    projectBody(event.kind, body, projection, event.nativeType)
    result = boundedParts(parts)
  }
  // A long name repeated throughout a post can exceed the readable-part
  // limit even without styles. Preserve the old text and saved attachments.
  if (!result && labels.size) {
    projection.rawMentions = true
    for (const key of labels.keys()) if (!key.startsWith('@_')) labels.delete(key)
    boundary = 0
    parts.length = 0
    projectBody(event.kind, body, projection, event.nativeType)
    return boundedParts(parts)
  }
  return result
}

export function feishuMessagePresentation(event: ContextSignal, parts: readonly ContextMessagePart[]): ContextMessagePresentation | undefined {
  const scheduled = event.kind === 'other' && scheduleLabels.has(event.nativeType ?? '')
  if (event.kind !== 'card' && !scheduled) {
    const body = shareBody(event)
    return body && sharePresentation(event.nativeType!, body)
  }
  // Keep a category-only original readable without presenting an empty card.
  if (!parts.length || scheduled && parts.length === 1) return
  const card: Card = {kind:'card',headerSize:0}
  const original = projectMessage(event, 'structured', card)
  if (original?.length === parts.length && JSON.stringify(original) === JSON.stringify(parts)) return card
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
