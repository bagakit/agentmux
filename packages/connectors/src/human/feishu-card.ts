import { line, localized, nativeMarks, nonblank, object, type FeishuNode as Node, type FeishuProjection, type FeishuStyle } from './feishu-projection.js'
import { cardEntities, cardTone, projectFeishuMarkdown } from './feishu-markdown.js'

const array = (value: unknown): value is unknown[] => Array.isArray(value) && value.length > 0
const fields = (node: Node): Node => object(node.property) ? { ...node.property, ...node } : node
const formField = (tag: unknown) => tag === 'select_static' || tag === 'multi_select_static' || tag === 'input'
const content = (node: Node) => localized(node.i18n_content ?? node.i18nContent, nonblank)
  ?? localized(node.i18n, nonblank) ?? node.content
const elements = (node: Node) => localized(node.i18n_elements ?? node.i18nElements, array) ?? node.elements

function label(value: unknown, depth = 0): string {
  if (typeof value === 'string') return value
  if (depth > 12) return ''
  if (Array.isArray(value)) return value.map(item => label(item, depth + 1)).join('')
  if (!object(value)) return ''
  const node = fields(value)
  const current = content(node)
  return label((current === '' ? undefined : current) ?? node.text ?? elements(node) ?? localized(node, nonblank), depth + 1)
}

function cell(value: unknown, depth = 0): string {
  if (depth > 12) return ''
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(item => cell(item, depth + 1)).join('')
  if (!object(value)) return ''
  const node = fields(value)
  return cell(node.data ?? node.text ?? content(node) ?? node.label ?? node.name, depth + 1)
}

function table(node: Node, out: FeishuProjection) {
  if (out.collecting || !array(node.columns) || !Array.isArray(node.rows)) return
  const columns = new Map<string, Node>()
  for (const field of node.columns) if (object(field) && nonblank(field.name)) columns.set(field.name, field)
  if (!columns.size || columns.size * (node.rows.length + 1) > 2048) return
  const keys = [...columns.keys()]
  const markdownColumns: number[] = []
  const header = keys.map((key, index) => {
    const field = columns.get(key)!
    if (out.rich === 'styled' && field.data_type === 'lark_md') markdownColumns.push(index)
    return line(label(field.display_name ?? field.displayName)) || line(key)
  })
  out.table(header, node.rows.filter(object).map(row => keys.map(key => cell(row[key]))), markdownColumns)
}

function styleOf(node: Node, parent?: FeishuStyle): FeishuStyle | undefined {
  const style = object(node.textStyle) ? node.textStyle : undefined
  const marks = nativeMarks(style?.attributes ?? node.style, parent?.marks)
  if (node.tag === 'markdown_emphasis') marks.add('italic')
  if (node.tag === 'code_span') marks.add('code')
  const tone = cardTone(style?.color ?? node.color ?? node.template ?? node.type)
  const role = node.tag === 'button' ? 'action' : node.tag === 'blockquote' ? 'quote'
    : node.tag === 'heading' ? 'title' : node.tag === 'note' ? 'note' : undefined
  if (tone || role || marks.size) return { ...parent, ...(role && {role}), ...(tone && {tone}), ...(marks.size && {marks:[...marks]}) }
  return parent
}

function destination(node: Node) {
  const target = node.href ?? node.url ?? node.multi_url ?? node.link ?? node.anchor
  if (target != null) return object(target) ? target.url ?? target.href : target
  if (node.tag !== 'button') return
  if (array(node.behaviors)) for (const entry of node.behaviors) {
    if (object(entry) && entry.type === 'open_url') return entry.default_url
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
export function projectFeishuCard(body: Node, out: FeishuProjection) {
  function visit(value: unknown, depth: number, parent?: FeishuStyle, inline = false, markdown = false) {
    if (depth > 24) return
    if (typeof value === 'string') { out.text(value, parent); return }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (!inline && !(object(item) && item.tag === 'br')) out.separate()
        visit(item, depth + 1, parent, inline || Array.isArray(item), markdown)
      }
      return
    }
    if (!object(value)) return
    const node = fields(value)
    const { tag } = node
    const style = out.rich && !out.collecting ? styleOf(node, parent) : undefined
    const children = elements(node)
    const next = (child: unknown, nested = style, flow = inline, md = markdown) => visit(child, depth + 1, nested, flow, md)
    const block = (child: unknown, role?: FeishuStyle['role']) => {
      if (child == null) return
      out.separate()
      next(child, role && out.rich === 'styled' ? { ...style, role } : style, false)
    }
    switch (tag) {
      case 'br': out.text('\n'); return
      case 'hr':
        if (out.rich === 'styled') out.text('───', {role:'divider'})
        else out.text('\n')
        return
      case 'table': table(node, out); return
      case 'code_block': if (!out.collecting) out.code(codeText(node), style); return
      case 'code_span': {
        if (out.collecting) return
        const literal = markdown ? cardEntities(label(node)) : label(node)
        if (out.rich) out.text(literal, style)
        else out.code(literal)
        return
      }
      case 'a': case 'link': case 'button': {
        if (out.collecting) return
        const caption = label(node.text) || label(node) || label(node.hoverTips)
        out.link(destination(node), markdown ? cardEntities(caption) : caption, style)
        return
      }
      case 'at_all': case 'at': case 'person': case 'person_v1': {
        if (out.collecting) return
        const key = line(node.user_id ?? node.userID ?? (node.property ? undefined : node.id))
        const name = line(node.user_name ?? node.name) || line(label(node)) || out.labels.get(key) ||
          (tag === 'at_all' ? 'all' : key)
        if (name) out.text(tag.startsWith('at') && !name.startsWith('@') ? '@' + name : name, { ...style, role:'mention' })
        return
      }
      case 'emotion': case 'emoji': {
        const name = line(node.emoji_type ?? node.key)
        out.text(label(node) || (name ? '[' + name + ']' : line(node.token)), style)
        return
      }
      case 'local_datetime': out.text(label(node.fallbackText), style); return
      case 'img': case 'image': {
        const alt = label(node.alt)
        if (!out.media(node.img_key ?? node.image_key, 'image', line(alt))) out.text(alt, style)
        return
      }
      case 'file': case 'video': case 'audio': case 'media': {
        const name = line(node.file_name ?? node.name) || label(node)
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
          if (!out.collecting) {
            out.separate()
            out.text('  '.repeat(level) + (count ? count + '. ' : '• '), style)
          }
          next(item.elements, style, true)
        }
        return
      }
      case 'markdown_v1': case 'markdown': case 'lark_md': case 'md': {
        if (tag === 'markdown_v1' && object(node.fallback) && nonblank(label(node.fallback)) && !hasNamedPeople(children))
          next(node.fallback)
        else if (array(children)) next(children, style, true, true)
        else if (!out.collecting) projectFeishuMarkdown(label(node), out, style)
        return
      }
      case 'text': case 'plain_text':
        if (out.collecting) return
        if (markdown) projectFeishuMarkdown(label(node), out, style, true)
        else out.text(label(node), style)
        return
      case 'action':
        if (array(node.actions)) next(node.actions.filter(child => object(child) && (child.tag === 'button' || formField(child.tag))))
        return
    }

    if (formField(tag)) {
      if (out.collecting) return
      const caption = (field: unknown) => {
        const value = label(field)
        if (!nonblank(value)) return
        out.separate()
        out.text(value, { ...style, role:'action' })
      }
      caption(node.label)
      caption(node.placeholder ?? node.text ?? content(node))
      if (tag !== 'input' && array(node.options))
        for (const option of node.options) if (object(option)) caption(fields(option).text)
      caption(node.description)
      return
    }

    block(node.header)
    block(node.title, 'title')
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
    const text = content(node) ?? node.text
    if (text !== undefined) {
      if (node.title || node.subtitle || node.header) block(text)
      else next(text)
    }
    const main = bodyBranch(node.newBody) ?? bodyBranch(node.body) ?? children ?? node.newBody ?? node.body
    if (main !== undefined) {
      if (inline) next(main)
      else block(main)
    }
    block(node.columns)
    block(node.fields)
    block(node.description)
    block(node.extra)
    const images = node.imgList ?? node.img_list
    if (tag === 'img_combination' && array(images))
      next(images.filter(item => object(item) && (item.tag === 'img' || item.tag === 'image')))
  }
  visit(localized(body, (value): value is Node | string | unknown[] => object(value) || array(value) || nonblank(value)) ?? body, 0)
}

// An empty newer body can accompany the complete older representation.
function bodyBranch(value: unknown) {
  if (object(value)) {
    const node = fields(value)
    if (array(elements(node)) || node.content || node.text || (node.tag && node.tag !== 'body')) return value
  } else if (array(value) || nonblank(value)) return value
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
