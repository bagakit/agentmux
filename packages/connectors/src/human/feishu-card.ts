import { alignment, emoji, hasVisibleContent, line, localized, nativeMarks, nonblank, object, oversizedTable, resourceKey, styled,
  type FeishuNode as Node, type FeishuProjection, type FeishuStyle } from './feishu-projection.js'
import { cardEntities, cardTone, nativeParagraphs, projectFeishuMarkdown } from './feishu-markdown.js'
import { mentionStyle, projectMentionText } from './feishu-mentions.js'
import { projectChart } from './feishu-chart.js'

const array = (value: unknown): value is unknown[] => Array.isArray(value) && value.length > 0
const fields = (node: Node): Node => object(node.property) ? { ...node.property, ...node } : node
const controls = new Set<unknown>(['select_static','multi_select_static','input','overflow','select_img'])
const captions = new Set<unknown>(['checker','date_picker','picker_datetime','picker_time','multi_select_person','select_person'])
const markdownTags = new Set<unknown>(['markdown_v1','markdown','lark_md','md'])
const readable = (value: unknown): value is string => nonblank(value) && nonblank(cardEntities(value))
const readableMarkdown = (value: unknown): value is string => nonblank(value) &&
  (value.includes('<') ? hasVisibleContent(out => projectFeishuMarkdown(value, out)) : readable(value))
function content(node: Node) {
  const valid = markdownTags.has(node.tag) ? readableMarkdown : readable
  return localized(node.i18n_content ?? node.i18nContent, valid) ?? localized(node.i18n, valid) ?? node.content
}
const elements = (node: Node, visible: (value: unknown[]) => boolean) =>
  localized(node.i18n_elements ?? node.i18nElements, (value): value is unknown[] => array(value) && visible(value)) ?? node.elements

function bodyElements(node: Node, visible: (value: unknown) => boolean) {
  const alternatives = node.i18n_elements ?? node.i18nElements ?? node.elements
  if (node.newBody != null && (node.body == null && !alternatives || visible(node.newBody))) return node.newBody
  if (node.body != null && (!alternatives || visible(node.body))) return node.body
  return elements(node, visible) ?? node.newBody ?? node.body
}

function label(value: unknown, depth = 0): string {
  if (typeof value === 'string') return value
  if (depth > 12) return ''
  if (Array.isArray(value)) return value.map(item => label(item, depth + 1)).join('')
  if (!object(value)) return ''
  if (value.tag === 'br') return '\n'
  const node = fields(value)
  const current = content(node)
  return label((current === '' ? undefined : current) ?? node.text ??
    elements(node, candidate => readable(label(candidate, depth + 1))) ?? localized(node, readable), depth + 1)
}

function displayLabel(field: unknown) {
  const value = label(field)
  return readable(value) ? value : ''
}

function panelTitle(node: Node, visible: (value: unknown) => boolean) {
  const header = object(node.header) ? fields(node.header) : undefined
  const expanded = node.expanded === true && (header?.expandedTitle ?? header?.expanded_title)
  return [expanded, header?.title, node.title, node.header].find(visible)
}

function image(node: Node, out: FeishuProjection, style?: FeishuStyle, separate = false) {
  const key = node.img_key ?? node.image_key
  const alt = out.collecting ? '' : displayLabel(node.alt)
  if (separate && !out.collecting && (alt || resourceKey(key))) out.separate()
  if (!out.media(key, 'image', line(alt))) out.text(alt, style)
}

function cell(value: unknown, inline: (node: Node) => string, depth = 0): string {
  if (depth > 12) return ''
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(item => cell(item, inline, depth + 1)).join('')
  if (!object(value)) return ''
  if (markdownTags.has(value.tag)) return inline(value)
  const node = fields(value)
  return cell(node.data ?? node.text ?? content(node) ?? node.label ?? node.name, inline, depth + 1)
}

function table(node: Node, out: FeishuProjection, inline: (node: Node, labels: FeishuProjection['labels']) => string,
  includeNotice: boolean) {
  if (out.collecting || !array(node.columns) || !Array.isArray(node.rows)) return
  const columns = new Map<string, Node>()
  for (const field of node.columns) if (object(field) && nonblank(field.name)) columns.set(field.name, field)
  if (!columns.size) return
  const oversized = columns.size * (node.rows.length + 1) > 2048
  if (out.probe) {
    // A notice must not displace readable translations or their attachments.
    if (out.probe.mode === 'any' && (!oversized || includeNotice)) out.probe.found()
    return
  }
  if (oversized) return oversizedTable(out)
  const keys = [...columns.keys()]
  const markdownColumns: number[] = []
  const header = keys.map((key, index) => {
    const field = columns.get(key)!
    if (styled(out) && (field.data_type ?? field.dataType) === 'lark_md') markdownColumns.push(index)
    return line(label(field.display_name ?? field.displayName)) || line(key)
  })
  const align = out.rich === 'structured' ? keys.map(key => {
    const field = columns.get(key)!
    return alignment(field.horizontal_align ?? field.horizontalAlign) ?? null
  }) : undefined
  const rows = node.rows.filter(object)
  const render = (labels: FeishuProjection['labels']) =>
    rows.map(row => keys.map(key => cell(row[key], value => inline(value, labels))))
  out.table(header, render(out.labels), markdownColumns, align, out.labels.size ? () => render(new Map()) : undefined)
}

function buttonAppearance(type: unknown) {
  switch (type) {
    case 'primary': case 'primary_filled': case 'primary_text': return 'primary'
    case 'danger': case 'danger_filled': case 'danger_text': return 'danger'
    default: return 'default'
  }
}

function styleOf(node: Node, structured: boolean, parent?: FeishuStyle): FeishuStyle | undefined {
  const style = object(node.textStyle) ? node.textStyle : undefined
  const marks = nativeMarks(style?.attributes ?? node.style, parent?.marks)
  if (node.tag === 'markdown_emphasis') marks.add('italic')
  if (node.tag === 'code_span') marks.add('code')
  const type = structured && node.tag === 'button' ? buttonAppearance(node.type) : node.type
  const tone = cardTone(style?.color ?? node.color ?? node.template ?? type, structured)
  const role = node.tag === 'button' ? 'action' : node.tag === 'blockquote' ? 'quote'
    : node.tag === 'heading' ? 'title' : node.tag === 'note' ? 'note'
    : structured && (node.tag === 'text_tag' || node.tag === 'number_tag') ? 'tag' : undefined
  const align = structured && alignment(node.text_align ?? node.textAlign ?? node.horizontal_align ?? node.horizontalAlign)
  const level = structured && role === 'title' && node.level
  if (tone || role || marks.size || align) return { ...parent, ...(role && {role}), ...(tone && {tone}),
    ...(marks.size && {marks:[...marks]}), ...(align && {align}),
    ...(level === 1 || level === 2 || level === 3 || level === 4 || level === 5 || level === 6 ? {level} : {}) }
  return parent
}

// Only text in the selected Markdown runs may supply paragraph delimiters.
// Preserve every other node for visit(), including its own address or style.
function* markdownRuns(items: unknown[], parent?: FeishuStyle) {
  for (const item of items) {
    const node = object(item) && fields(item)
    if (node && (node.tag === 'text' || node.tag === 'plain_text') && !styleOf(node, false, parent)?.marks?.includes('code'))
      yield label(node)
    else yield undefined
  }
}

function destination(node: Node) {
  if (node.tag === 'button' && node.disabled === true) return
  const target = node.href ?? node.url ?? node.multi_url ?? node.multiUrl ?? node.link ?? node.anchor
  if (target != null) return object(target) ? target.url ?? target.href : target
  if (node.tag !== 'button') return
  if (array(node.behaviors)) for (const entry of node.behaviors) {
    if (object(entry) && entry.type === 'open_url') return entry.default_url ?? entry.defaultUrl
  }
  if (array(node.actions)) for (const entry of node.actions) {
    if (object(entry) && entry.type === 'open_url' && object(entry.action)) return entry.action.url
  }
}

function codeText(node: Node) {
  if (!array(node.contents)) return label(node)
  return node.contents.map(row => {
    if (!object(row) || !Array.isArray(row.contents)) return ''
    return row.contents.map(token => label(token)).join('').replace(/\r?\n$/u, '')
  }).join('\n')
}

/** Only the selected language and the visible branches of a card own parts.
 * A callback, form value or attached metadata cannot become a message link
 * or media reference. Collection uses this same traversal for native keys. */
export function projectFeishuCard(body: Node, target: FeishuProjection, includeTableNotice = false) {
  const cache = () => ({any:new WeakMap<object, boolean>(), text:new WeakMap<object, boolean>()})
  const primary = cache()
  const supplemental = cache()
  let visibility = primary
  // Supplemental captions must not displace the visible body or language
  // which owns an already archived image. Try them only for an empty choice.
  function select<T>(out: FeishuProjection, read: () => T, fallback?: Node) {
    const first = read()
    if (first != null || out.probe) return first
    visibility = supplemental
    const result = read()
    visibility = primary
    return result != null && fallback && visible(fallback, 0) ? undefined : result
  }
  function cellText(node: Node, labels: FeishuProjection['labels']) {
    let value = ''
    const append = (text: string) => { value += text }
    visit(node, 0, {
      rich:false, labels, ...(target.rawMentions && {rawMentions:true}), text:append, code:append, markdown:append,
      link(_href, text) { append(text) },
      separate() { if (value && !value.endsWith('\n')) append('\n') },
      media() { return true }, table() {}
    }, undefined, true)
    return value
  }
  function listName(person: Node, out: FeishuProjection) {
    const name = displayLabel(person.user_name ?? person.name) || displayLabel(content(person) ?? person.text)
    if (name) return line(name)
    const key = person.user_id ?? person.userID ?? person.id
    if (!nonblank(key)) return ''
    const attachment = body.json_attachment ?? body.jsonAttachment
    const people = object(attachment) && attachment.persons
    const entry = object(people) && Object.hasOwn(people, key) && people[key]
    const extra = !out.probe || visibility !== primary
    return object(entry) && line(displayLabel(entry.content ?? (extra && (entry.name ?? entry.display_name ?? entry.en_us_name)))) ||
      (key.startsWith('@_') ? out.labels.get(key) : undefined)
  }
  function visible(value: unknown, depth: number, markdown = false, mode: 'any' | 'text' = 'any'): value is Node | string | unknown[] {
    if (!object(value) && !array(value)) return readable(value)
    const known = visibility[mode].get(value)
    if (known !== undefined) return known
    const result = hasVisibleContent(out => visit(value, depth, out, undefined, false, markdown), mode, target.labels)
    visibility[mode].set(value, result)
    if (result && mode === 'text') visibility.any.set(value, true)
    return result
  }
  function visit(value: unknown, depth: number, out: FeishuProjection, parent?: FeishuStyle, inline = false, markdown = false,
    paragraph?: string) {
    if (depth > 24 || out.done) return
    if (typeof value === 'string') {
      if (out === target || readable(value)) projectMentionText(value, out, parent)
      return
    }
    if (out.probe && value && typeof value === 'object') {
      const known = visibility[out.probe.mode].get(value)
      if (known !== undefined) {
        if (known) out.probe.found()
        return
      }
    }
    if (Array.isArray(value)) {
      const paragraphs = inline && markdown && !out.collecting && !out.probe && value.length > 1
        ? nativeParagraphs(markdownRuns(value, parent)) : undefined
      if (paragraphs) out.separate()
      for (let index = 0; index < value.length && !out.done; index++) {
        const item = value[index]
        if (!inline && !(object(item) && item.tag === 'br')) out.separate()
        visit(item, depth + 1, out, parent, inline || Array.isArray(item), markdown, paragraphs?.text[index])
      }
      return
    }
    if (!object(value)) return
    const node = fields(value)
    const { tag } = node
    const structured = out.rich === 'structured'
    const extra = !out.probe || visibility !== primary
    const style = out.collecting ? undefined : styleOf(node, structured, parent)
    const next = (child: unknown, nested = style, flow = inline, md = markdown) => visit(child, depth + 1, out, nested, flow, md)
    const usable = (child: unknown) => visible(child, depth + 1, markdown)
    const chosenBody = () => node.i18n_elements || node.i18nElements
      ? select(out, () => bodyElements(node, usable)) : bodyElements(node, usable)
    const block = (child: unknown, role?: FeishuStyle['role']) => {
      if (child == null) return
      out.separate()
      next(child, role && styled(out) ? { ...style, role } : style, false)
    }
    switch (tag) {
      case 'br': out.text('\n'); return
      case 'collapse_divider': return
      case 'hr':
        if (styled(out)) out.text('───', {role:'divider'})
        else out.text('\n')
        return
      case 'table': if (!inline || out === target || out.probe) table(node, out, cellText, extra || includeTableNotice); return
      case 'code_block': if (!out.collecting) out.code(codeText(node), style, node.language); return
      case 'code_span': {
        if (out.collecting) return
        const literal = markdown ? cardEntities(label(node)) : label(node)
        if (out.rich) out.text(literal, style)
        else out.code(literal)
        return
      }
      case 'a': case 'link': case 'button': {
        if (out.collecting) return
        const caption = displayLabel(node.text) || displayLabel(node) || displayLabel(node.hoverTips)
        const appearance = tag === 'button' ? buttonAppearance(node.type) : undefined
        out.link(destination(node), markdown ? cardEntities(caption) : caption, style, appearance)
        return
      }
      case 'person_list': {
        if (out.collecting || !array(node.persons)) return
        let separated = false
        for (const entry of node.persons) {
          if (out.done) break
          if (!object(entry)) continue
          const name = listName(fields(entry), out)
          if (!name) continue
          if (separated) out.text(', ', style)
          out.text(name, { ...style, role:structured ? 'person' : 'mention' })
          separated = true
        }
        return
      }
      case 'at_all': case 'at': case 'person': case 'person_v1': {
        if (out.collecting) return
        const key = line(node.user_id ?? node.userID ?? (node.property ? undefined : node.id))
        const caption = line(node.user_name ?? node.name) || line(label(node))
        const name = out.labels.get(caption) || caption || (key && listName({id:key}, out)) || out.labels.get(key) ||
          (tag === 'at_all' ? 'all' : key)
        const at = tag.startsWith('at')
        const display = at && !name.startsWith('@') ? '@' + name : name
        if (name) out.text(display, tag === 'at' ? mentionStyle(out,key,display,style,caption)
          : { ...style, role:structured && !at ? 'person' : 'mention' })
        return
      }
      case 'emotion': case 'emoji': return emoji(node, out, style, label(node))
      case 'local_datetime': {
        if (!extra) return out.text(label(node.fallbackText), style)
        const fallback = displayLabel(node.fallbackText ?? node.fallback_text) || displayLabel(node)
        if (fallback) out.text(fallback, style)
        else if (typeof node.milliseconds === 'number' && Number.isSafeInteger(node.milliseconds)) {
          const instant = new Date(node.milliseconds)
          if (Number.isFinite(instant.getTime())) out.text(instant.toISOString(), style)
        }
        return
      }
      case 'img': case 'image': image(node, out, style); return
      case 'file': case 'video': case 'audio': case 'media': {
        const name = out.collecting ? '' : displayLabel(line(node.file_name ?? node.name)) || displayLabel(node)
        if (!out.media(node.file_key ?? node.media_key ?? node.audio_key, tag === 'media' ? 'video' : tag, line(name)))
          out.text(name, style)
        return
      }
      case 'list': {
        if (!Array.isArray(node.items)) return
        const counts: number[] = []
        for (const item of node.items) if (object(item) && array(item.elements)) {
          const level = typeof item.level === 'number' ? Math.max(0, Math.min(4, Math.floor(item.level))) : 0
          counts.length = level + 1
          const count = item.type === 'ol' ? (counts[level] ?? 0) + 1 : 0
          counts[level] = count
          if (out === target && !out.collecting) {
            out.separate()
            out.text('  '.repeat(level) + (count ? count + '. ' : '• '), style)
          }
          next(item.elements, style, true)
        }
        return
      }
      case 'text': case 'plain_text': {
        if (out.collecting) return
        const value = paragraph ?? label(node)
        if (markdown) projectFeishuMarkdown(value, out, style, paragraph === undefined ? true : 'paragraph')
        else if (out === target || readable(value)) projectMentionText(value, out, style)
        return
      }
      case 'action':
        if (array(node.actions)) next(node.actions.filter(child => object(child) &&
          (child.tag === 'button' || controls.has(child.tag) || extra && captions.has(child.tag))))
        return
    }

    if (markdownTags.has(tag)) {
      const children = elements(node, candidate => visible(candidate, depth + 1, true))
      if (tag === 'markdown_v1' && object(node.fallback) && !hasNamedPeople(children) &&
          visible(node.fallback, depth + 1, markdown, 'text')) next(node.fallback)
      else if (array(children) && (!readableMarkdown(content(node) ?? node.text) || visible(children, depth + 1, true)))
        next(children, style, true, true)
      else if (!out.collecting) projectFeishuMarkdown(label(node), out, style)
      return
    }

    if (controls.has(tag) || extra && captions.has(tag)) {
      if (out.collecting && tag !== 'select_img') return
      const action: FeishuStyle = { ...style, role:'action' }
      const caption = (value: string) => {
        if (!value) return
        out.separate()
        out.text(value, action)
      }
      if (!out.collecting) {
        if (tag === 'checker') {
          const text = displayLabel(node.text ?? content(node)) || displayLabel(node.label)
          const state = typeof node.checked === 'boolean' ? node.checked ? '☑' : '☐' : ''
          caption([state, text].filter(Boolean).join(' '))
        } else {
          caption(displayLabel(node.label))
          if (!out.done) caption(displayLabel(node.placeholder) || displayLabel(node.text ?? content(node)))
        }
      }
      if ((tag === 'select_static' || tag === 'multi_select_static' || tag === 'select_img' || tag === 'overflow') &&
          array(node.options)) for (const option of node.options) {
        if (out.done) break
        if (!object(option)) continue
        if (out.collecting) {
          const nested = object(option.property) ? option.property : undefined
          out.media(option.img_key ?? nested?.img_key ?? option.image_key ?? nested?.image_key, 'image')
          continue
        }
        const item = fields(option)
        caption(displayLabel(item.text))
        if (tag === 'select_img' && !out.done) image(item, out, action, true)
      }
      if (!out.collecting && !out.done) caption(displayLabel(node.description))
      return
    }

    const panel = tag === 'collapsible_panel'
    let body: unknown
    let endDisclosure: (() => void) | undefined
    if (panel) {
      const title = !out.collecting && panelTitle(node, value => visible(value, depth + 1, false, 'text'))
      if (title && out.probe) return out.probe.found()
      body = chosenBody()
      if (title) {
        if (array(body)) {
          const divider = body.findIndex(item => object(item) && item.tag === 'collapse_divider')
          if (divider >= 0) {
            if (divider) block(body.slice(0, divider))
            body = body.slice(divider + 1)
          }
        }
        const heading = () => next(title, { ...style, role:'title' }, true, false)
        out.separate()
        if (out.beginDisclosure) endDisclosure = out.beginDisclosure(heading, node.expanded === true)
        else heading()
      }
    } else {
      block(node.header)
      block(node.title, 'title')
    }
    const tags = node.textTagList ?? node.text_tag_list
    if (array(tags)) {
      let space = !!node.title
      for (const item of tags) if (object(item) && item.tag === 'text_tag' && nonblank(label(item))) {
        if (space) out.text(' ')
        next(item, style, true)
        space = true
      }
    }
    block(node.subtitle, 'subtitle')
    // Only a top-level card header (or the legacy top-level title) owns
    // the band. A heading, panel title or colored child is local to its block.
    if (structured && depth === 0 && !panel && out.header && (node.header || node.title || node.subtitle)) {
      const header = object(node.header) ? fields(node.header) : node
      out.header(cardTone(header.template ?? node.template, true))
    }
    const text = content(node) ?? node.text
    if (text !== undefined) {
      if (node.title || node.subtitle || node.header) block(text)
      else next(text)
    }
    if (out.done) return
    if (tag === 'chart' && extra) projectChart(node, out)
    const main = panel ? body : chosenBody()
    if (main !== undefined) {
      if (tag === 'heading') next(main, style, true)
      else if (inline && !panel) next(main)
      else block(main)
    }
    if (tag === 'column_set' && out.columns && array(node.columns) && node.columns.every(object)) {
      out.separate()
      out.columns(node.columns.map(fields), column => visit(column, depth + 2, out, style, false, markdown))
    } else block(node.columns)
    block(node.fields)
    block(node.description)
    block(node.extra)
    const images = node.imgList ?? node.img_list
    if (tag === 'img_combination' && array(images))
      next(images.filter(item => object(item) && (item.tag === 'img' || item.tag === 'image')))
    endDisclosure?.()
  }
  visit(select(target, () => localized(body, value => visible(value, 0)), body) ?? body, 0, target)
}

const inlineTags = new Set(['text','plain_text','at','at_all','br','code_span','emoji','link','local_datetime',
  'markdown_emphasis','number_tag','person','person_v1','text_tag'])

// A flattened fallback can be the only copy of a person's name. Keep the
// richer version if its people have labels and every run can be displayed.
function hasNamedPeople(children: unknown) {
  if (!array(children)) return false
  let named = false
  for (const child of children) {
    if (!object(child) || typeof child.tag !== 'string' || !inlineTags.has(child.tag)) return false
    if (child.tag !== 'person' && child.tag !== 'person_v1') continue
    const node = fields(child)
    if (!nonblank(node.user_name ?? node.name) && !nonblank(label(node))) return false
    named = true
  }
  return named
}
