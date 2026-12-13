import type { Nodes } from 'mdast'
import { parseFragment } from 'parse5'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { line, type FeishuProjection, type FeishuStyle } from './feishu-projection.js'

const parser = unified().use(remarkParse)
const native = /<br\s*\/?>|<(a|font|at)\s[^<>]*>([^<]*)<\/\1\s*>|&sim;/giu
const escape = (text: string) => text.replace(/[\\`*_{}[\]()<>~&|]/gu, '\\$&')

export function cardTone(value: unknown): FeishuStyle['tone'] {
  switch (value) {
    case 'blue': case 'primary': return 'info'
    case 'green': return 'success'
    case 'orange': case 'yellow': return 'warning'
    case 'red': case 'danger': return 'danger'
  }
}

// Already-tokenized card text may contain character references. Decode as
// text exactly once. The result never goes back through the markup parser.
export function cardEntities(value: string) {
  if (!value.includes('&')) return value
  const node = parseFragment(value.replaceAll('<', '&lt;').replace(/&sim;/giu, '~')).childNodes[0]
  return node && 'value' in node ? node.value : value
}

/** A card can contain either Markdown source or an array of already parsed
 * inline runs. Never reinterpret Markdown punctuation in those literal runs. */
export function projectFeishuMarkdown(value: string, out: FeishuProjection, style?: FeishuStyle, run = false) {
  if (!value || out.collecting) return
  if (!/[<&]/u.test(value) && (out.rich || run || !value.includes(']('))) {
    if (run) out.text(value, style)
    else if (out.rich) out.markdown(value, style)
    else out.text(value, style)
    return
  }
  const source = out.rich && !run
  let markdown = ''
  function emit(text: string, rich = text) {
    if (source) markdown += rich
    else if (text) out.text(text, style)
  }
  function prose(text: string) {
    emit(source ? text : cardEntities(text))
  }
  function extensions(text: string) {
    let cursor = 0
    for (const match of text.matchAll(native)) {
      const [raw, tag, inner] = match
      prose(text.slice(cursor, match.index))
      cursor = match.index + raw.length
      if (!tag) {
        if (raw.startsWith('&')) emit('~', '&#126;')
        else emit('\n', '<br>')
        continue
      }
      const node = parseFragment(raw).childNodes[0]
      if (!node || !('attrs' in node)) { prose(raw); continue }
      const attr = (key: string) => node.attrs.find(a => a.name === key)?.value
      const label = cardEntities(inner!)
      if (node.tagName === 'at') {
        const id = attr('id') ?? ''
        if (!/^[\w-]{1,128}$/u.test(id)) { prose(raw); continue }
        const name = line(label) || out.labels.get(id) || id
        const display = name.startsWith('@') ? name : '@' + name
        emit(display, escape(display))
      } else if (node.tagName === 'a') {
        const href = attr('href')
        if (!href) { prose(raw); continue }
        // The shared reader already validates and renders authored anchors.
        if (source) markdown += raw
        else out.link(href, label, style)
      } else {
        const tone = cardTone(attr('color'))
        if (!source && tone) out.text(label, { ...style, tone })
        else emit(label, escape(label))
      }
    }
    prose(text.slice(cursor))
  }

  // Use parser positions to protect spans, fenced and indented code and
  // Markdown destinations without splitting emphasis around a native tag.
  let cursor = 0
  if (/[`~]|^(?: {4}|\t)|\]\(/mu.test(value)) {
    const visit = (node: Nodes) => {
      if (node.type === 'inlineCode' || node.type === 'code' || node.type === 'link' || node.type === 'image') {
        const start = node.position!.start.offset!, end = node.position!.end.offset!
        extensions(value.slice(cursor, start))
        const raw = value.slice(start, end)
        if (!run && !out.rich && node.type === 'link' && raw.startsWith('['))
          out.link(node.url, raw.slice(1, raw.lastIndexOf('](')), style)
        else emit(raw)
        cursor = end
      } else if ('children' in node) node.children.forEach(visit)
    }
    let tree
    try { tree = parser.parse(value) } catch {
      // Keep an unreadable extension literal rather than failing its page.
      out.text(value, style)
      return
    }
    visit(tree)
  }
  extensions(value.slice(cursor))
  if (markdown) out.markdown(markdown, style)
}
