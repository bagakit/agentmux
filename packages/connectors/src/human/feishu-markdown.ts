import type { Nodes } from 'mdast'
import { parseFragment } from 'parse5'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { mentionRuns, mentionStyle } from './feishu-mentions.js'
import { line, styled, type FeishuProjection, type FeishuStyle } from './feishu-projection.js'

const parser = unified().use(remarkParse)
const native = /<br\s*\/?>|<(a|font|at)\s[^<>]*>([^<]*)<\/\1\s*>|&sim;/giu
const escape = (text: string) => text.replace(/[\\`*_{}[\]()<>~&|]/gu, '\\$&')

export function cardTone(value: unknown, structured = false): FeishuStyle['tone'] {
  if (structured) switch (value) {
    case 'neutral': case 'gray': case 'grey': return 'neutral'
    case 'purple': case 'teal': case 'pink': case 'yellow': case 'orange': return value
    case 'violet': return 'purple'
    case 'turquoise': return 'teal'
    case 'carmine': return 'pink'
    case 'indigo': return 'info'
    case 'wathet': return 'info'
    case 'lime': return 'success'
  }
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

// Validate the whole sequence before changing any span. Opaque runs
// (native mentions, inline code etc.) retain their positions and content
// but cannot supply a delimiter or stand outside the paragraph envelope.
// A native row boundary (null) ends the candidate unless its paragraph
// continues onto the next row. The caller retains the original row breaks.
export function nativeParagraphs(runs: Iterable<string | undefined | null>, separator = '\n') {
  const text: (string | undefined)[] = []
  let count = 0, inside = false, code = ''
  for (const value of runs) {
    if (value === null) {
      if (code) return
      if (!inside) break
      continue
    }
    if (value === undefined) {
      if (!inside) return
      text.push(undefined)
      continue
    }
    if (!count && !/^\s*<p>/iu.test(value) && value.trim()) return
    const pieces: string[] = []
    let cursor = 0
    for (const match of value.matchAll(/(?<!\\)(?:<\/?p\b[^<>]*>|\x60+|~{3,})/giu)) {
      const token = match[0]
      if (token[0] !== '<') {
        if (!code || token === code) code = code ? '' : token
        continue
      }
      if (code) continue
      const previous = value.slice(cursor, match.index)
      if (inside) {
        if (token.toLowerCase() !== '</p>') return
        pieces.push(previous)
      } else {
        if (token.toLowerCase() !== '<p>' || previous.trim()) return
        if (count) pieces.push(separator)
        count++
      }
      cursor = match.index + token.length
      inside = !inside
    }
    const tail = value.slice(cursor)
    if (inside) pieces.push(tail)
    else if (tail.trim()) return
    text.push(pieces.join(''))
  }
  if (!inside && count) return { count, text }
}

/** A card can contain either Markdown source or an array of already parsed
 * inline runs. Never reinterpret Markdown punctuation in those literal runs. */
export function projectFeishuMarkdown(value: string, out: FeishuProjection, style?: FeishuStyle, run: boolean | 'paragraph' = false) {
  if (!value || out.collecting) return
  if (style?.marks?.includes('code')) return out.text(run ? cardEntities(value) : value, style)
  // A paragraph checked across runs can include a literal example inside a
  // code span whose delimiters live in the adjacent runs.
  const unwrapped = run === 'paragraph' ? undefined : nativeParagraphs([value], run ? '\n' : '\n\n')
  if (run && unwrapped) out.separate()
  value = unwrapped?.text[0] ?? value
  const placeholders = !out.rawMentions && out.labels.size > 0 && value.includes('@_')
  if (!placeholders && !/[<&]/u.test(value) && (out.rich || run || !value.includes(']('))) {
    if (run) out.text(value, style)
    else if (out.rich) out.markdown(value, style)
    else out.text(value, style)
    return
  }
  let source = out.rich && !run
  let markdown = ''
  function emit(text: string, rich = text) {
    if (source) markdown += rich
    else if (text) out.text(text, style)
  }
  function prose(text: string) {
    if (!placeholders) return emit(source ? text : cardEntities(text))
    mentionRuns(text, out.labels, (part, key) => {
      if (!key) emit(source ? part : cardEntities(part))
      else if (source) markdown += escape(part)
      else out.text(part, mentionStyle(out,key,part,style))
    })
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
        const id = attr('id') ?? attr('user_id') ?? ''
        if (!/^(?:[\w-]{1,128}|@_(?:user_\d{1,56}|all))$/u.test(id)) { prose(raw); continue }
        const name = out.labels.get(line(label)) || line(label) || out.labels.get(id) || id
        const display = name.startsWith('@') ? name : '@' + name
        if (source) markdown += escape(display)
        else out.text(display, mentionStyle(out,id,display,style,line(label)))
      } else if (node.tagName === 'a') {
        const href = attr('href')
        if (!href) { prose(raw); continue }
        // The shared reader already validates and renders authored anchors.
        if (source) markdown += raw
        else out.link(href, label, style)
      } else {
        const tone = cardTone(attr('color'), out.rich === 'structured')
        if (!source && tone) out.text(label, { ...style, tone })
        else emit(label, inner!)
      }
    }
    prose(text.slice(cursor))
  }

  // Use parser positions to protect spans, fenced and indented code and
  // Markdown destinations without splitting emphasis around a native tag.
  let cursor = 0
  const styledTags = styled(out) && !run && (placeholders || /<(?:at|font)\s/iu.test(value))
  if (styledTags || /[`~]|^(?: {4}|\t)|\]\(/mu.test(value)) {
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
    // A single line of native runs can carry individual tones and mentions.
    // Preserve the entire Markdown document when it owns any formatting.
    const first = tree.children[0]
    if (styledTags && tree.children.length === 1 && first?.type === 'paragraph' && !/[\\~\r\n]/u.test(value) &&
        first.children.every(child => child.type === 'text' ||
          child.type === 'html' && /^<\/?(?:font|at|a|br)\b/iu.test(child.value))) source = false
    visit(tree)
  }
  extensions(value.slice(cursor))
  if (markdown) out.markdown(markdown, style)
}
