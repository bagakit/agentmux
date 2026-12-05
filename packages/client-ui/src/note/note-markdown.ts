import type { JSONContent } from '@tiptap/core'
import type { Link, RootContent } from 'mdast'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkStringify, { type Options as StringifyOptions } from 'remark-stringify'
import remarkGfm from 'remark-gfm'
import remarkDirective from 'remark-directive'
import remarkMath from 'remark-math'
import { parseFragment } from 'parse5'
import { noteRawFence } from './note-raw-block.js'
import { decodeHTML, escapeAttribute } from 'entities'
import { readNoteMarkdownHeader, NOTE_MARKDOWN_SCHEMA, isNoteWorkspaceRelativePath } from '@agentmux/core/note-format'
import { parseNoteLinkTarget, scanNoteWikiLinks } from '@agentmux/core/note-links'
import { parseHttpLinkUrl } from '../lib/link-url.js'
import { markdownCardGroups, markdownCardMarker, markdownReadingGrammar, splitBareMarkdownLink } from '../lib/markdown-source.js'
import { NOTE_SCHEMA } from './note-format.js'
import { noteContentSchema } from './note-content-schema.js'
import { noteInlineLinkContent, noteWikiQueryForLabel, noteWikiTextTokens } from './note-wikilinks.js'
import { NoteSourceError, validateNoteDocument, type NoteSourceRange } from './note-document-validation.js'
import type { NoteDocument } from './note-document.js'

type Md = { type: string; children?: Md[]; value?: string; alt?: string | null; align?: (string | null)[]; depth?: number; ordered?: boolean; start?: number | null; spread?: boolean; checked?: boolean | null; lang?: string | null; meta?: string | null; url?: string; title?: string | null; name?: string; identifier?: string; attributes?: Record<string, string>; position?: RootContent['position'] }
type Mark = NonNullable<JSONContent['marks']>[number]
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkDirective).use(remarkMath)
class UnsupportedMarkdown extends Error {}
const unsupported = (message: string): never => { throw new UnsupportedMarkdown(message) }
const fail = (message: string): never => { throw new Error(message + ' The original Markdown source is preserved.') }
// HTML comment IDs cannot contain --; URI component encoding alone leaves hyphens literal.
const encode = (id: string) => encodeURIComponent(id).replace(/-/gu, '%2D')
const decodeValue = (value: string) => { try { return decodeURIComponent(value) } catch { return fail('A field annotation has invalid URI encoding.') } }
const decode = (id: string) => { try { const value = decodeURIComponent(id); if (!value) return fail('An identity marker is empty.'); return value } catch { return fail('An identity marker has invalid URI encoding.') } }
const href = (target: { noteId: string; blockId?: string }) => 'note:' + encode(target.noteId) + (target.blockId === undefined ? '' : '#' + encode(target.blockId))
const target = (url: string) => {
  const match = /^note:([^#]+)(?:#(.+))?$/u.exec(url)
  if (!match) return fail('An exact Note target is invalid.')
  return parseNoteLinkTarget({ noteId: decode(match[1]!), ...match[2] === undefined ? {} : { blockId: decode(match[2]) } })
}
const comment = (kind: string, value?: string): Md => ({ type: 'html', value: `<!--amux-${kind}${value === undefined ? '' : ':' + value}-->` })
const marker = (node: Md, kind: string) => node.type === 'html' ? new RegExp('^<!--amux-' + kind + '(?::([^\\r\\n]*))?-->$','u').exec(node.value ?? '') : null
const itemMarker = (node: Md) => marker(node, 'item') ?? (node.type === 'paragraph' && node.children?.length === 1 ? marker(node.children[0]!, 'item') : null)
function occurrence(value: string) {
  const parts = value.split(';'), referenceId = decode(parts[0] ?? '')
  if (parts.length === 1) return { referenceId, text: null, target: null }
  if (parts.length !== 3 || !parts[1]!.startsWith('query=') || !parts[2]!.startsWith('target=')) return fail('A Note link annotation has unsupported fields.')
  return { referenceId, text: decodeValue(parts[1]!.slice(6)), target: target(parts[2]!.slice(7)) }
}
const tags: Record<string, string> = { strong: 'bold', b: 'bold', em: 'italic', i: 'italic', s: 'strike', del: 'strike', u: 'underline', code: 'code' }

function inline(nodes: readonly Md[], body: string, literalWiki = true): JSONContent[] {
  const result: JSONContent[] = [], stack: { tag: string; mark: Mark }[] = []
  const emit = (node: JSONContent, marks: readonly Mark[] = []) => {
    const all = [...stack.map(value => value.mark), ...marks]
    if (all.length) node.marks = all
    const last = result.at(-1)
    if (node.type === 'text' && last?.type === 'text' && JSON.stringify(last.marks) === JSON.stringify(node.marks)) last.text = (last.text ?? '') + node.text
    else result.push(node)
  }
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]!
    if (node.type === 'text') {
      if (!literalWiki || stack.some(value => value.mark.type === 'code' || value.mark.type === 'link')) { if (node.value) emit({type:'text',text:node.value}); continue }
      const value = node.value ?? '', wiki = scanNoteWikiLinks(value)
      if (!wiki.length) { if (value) emit({ type: 'text', text: value }); continue }
      const raw = body.slice(node.position?.start.offset, node.position?.end.offset), escaped = new Set<number>()
      for (const match of raw.matchAll(/\\\[/gu)) {
        const at = match.index!; let slashes = 1
        for (let cursor = at - 1; cursor >= 0 && raw[cursor] === '\\'; cursor--) slashes++
        if (slashes % 2 === 0) continue
        const prefix = decodeHTML(raw.slice(0,at).replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]\^_`{|}~])/gu,'$1'))
        if (!value.startsWith(prefix)) return fail('A literal wiki escape cannot be accurately located in this Markdown text.')
        escaped.add(prefix.length)
      }
      let from = 0
      for (const token of wiki) if (escaped.has(token.from)) {
        if (token.from > from) emit({ type: 'text', text: value.slice(from,token.from) })
        emit({ type: 'text', text: value.slice(token.from,token.to) },[{type:'noteWikiLiteral'}]); from = token.to
      }
      if (from < value.length) emit({ type:'text',text:value.slice(from) }); continue
    }
    if (node.type === 'image') { emit({ type: 'image', attrs: { src: node.url ?? '', alt: node.alt ?? '', title: node.title ?? null } }); continue }
    if (node.type === 'break') { emit({ type: 'hardBreak' }); continue }
    if (node.type === 'inlineCode') { emit({ type: 'text', text: node.value ?? '' }, [{ type: 'code' }]); continue }
    if (node.type === 'inlineMath') { emit({ type: 'noteMathInline', attrs: { latex: node.value ?? '' } }); continue }
    if (['strong', 'emphasis', 'delete'].includes(node.type)) {
      const mark = { type: node.type === 'strong' ? 'bold' : node.type === 'emphasis' ? 'italic' : 'strike' }
      for (const child of inline(node.children ?? [], body, literalWiki)) emit(child, [mark, ...child.marks ?? []])
      continue
    }
    if (node.type === 'link') {
      const ref = marker(nodes[index + 1] ?? { type: '' }, 'ref')
      if (node.url?.startsWith('note:') && ref?.[1]) {
        const children = inline(node.children ?? [], body, false)
        if (children.some(child => child.type !== 'text' || child.marks?.length)) return fail('A bound Note link label must be plain text; apply its marks to the whole link.')
        emit(noteInlineLinkContent({ referenceId: decode(ref[1]), text: noteWikiQueryForLabel(children.map(child => child.text).join('')), target: target(node.url) })); index++; continue
      }
      const attrs = { href: node.url ?? '', ...(node.title == null ? {} : { title: node.title }) }
      for (const child of inline(node.children ?? [], body, false)) emit(child, [{ type: 'link', attrs }, ...child.marks ?? []])
      continue
    }
    if (node.type === 'html') {
      if (/^<br\s*\/?>(?:\n)?$/iu.test(node.value ?? '')) { emit({ type: 'hardBreak' }); continue }
      const ref = marker(node, 'ref')
      if (ref) {
        const last = result.at(-1), tokens = last?.type === 'text' ? scanNoteWikiLinks(last.text ?? '') : []
        const token = tokens.at(-1)
        if (!last || !token || token.to !== last.text!.length || last.marks?.some(mark => mark.type === 'code' || mark.type === 'link' || mark.type === 'noteWikiLiteral')) return fail('An occurrence marker is not attached to its original Note link.')
        const prefix = last.text!.slice(0, token.from), marks = last.marks
        result.pop(); if (prefix) result.push({ ...last, text: prefix })
        const binding = occurrence(ref[1] ?? '')
        // The file carries both the exact target and the query that selected it. Editing the
        // visible source query releases that binding; a rename alone never retargets it.
        result.push({ ...noteInlineLinkContent({ referenceId: binding.referenceId, text: token.text, target: binding.text === token.text ? binding.target : null }), ...marks ? { marks } : {} }); continue
      }
      const close = /^<\/(strong|b|em|i|s|del|u|code|a)>$/u.exec(node.value ?? '')
      if (close) { if (stack.pop()?.tag !== close[1]) return unsupported('Inline formatting tags are not balanced.'); continue }
      const open = /^<(strong|b|em|i|s|del|u|code|a)((?:\s+[a-z-]+="[^"]*")*)>$/u.exec(node.value ?? '')
      if (open) {
        const tag = open[1]!
        if (tag !== 'a' && open[2]) return unsupported('Inline formatting has unsupported attributes.')
        let mark: Mark = { type: tags[tag]! }
        if (tag === 'a') {
          const attrs: Record<string, string | null> = {}, source = open[2] ?? ''
          const pairs = [...source.matchAll(/\s+([a-z-]+)="([^"]*)"/gu)]
          if (pairs.map(pair => pair[0]).join('') !== source) return unsupported('A link attribute cannot be read without loss.')
          for (const pair of pairs) {
            const key = pair[1]!, value = decodeHTML(pair[2]!)
            if (key === 'data-amux-null') { for (const name of value.split(' ')) { if (!['href','title','target','rel','class'].includes(name)) return fail('A null link attribute is unsupported.'); attrs[name] = null } }
            else if (['href','title','target','rel','class'].includes(key)) attrs[key] = value
            else return unsupported('An inline link contains unsupported attributes.')
          }
          mark = { type: 'link', attrs }
        }
        stack.push({ tag, mark }); continue
      }
      return unsupported('An unsupported inline HTML region cannot be edited without loss: ' + node.value)
    }
    return unsupported('Unsupported inline Markdown: ' + node.type + '.')
  }
  if (stack.length) return unsupported('Inline formatting tags are not balanced.')
  return result
}

/** The same original trailing anchor syntax is used inside GFM cells. */
function paragraphContent(node: Md, body: string): JSONContent {
  const content = inline(node.children ?? [], body)
  let blockId: string | null = null
  const last = content.at(-1), raw = body.slice(node.position?.start.offset, node.type === 'tableCell' ? node.children?.at(-1)?.position?.end.offset ?? node.position?.end.offset : node.position?.end.offset).trimEnd()
  const suffix = /(?:^| )\^([^\s]+)$/u.exec(raw)
  if (suffix && last?.type === 'text' && !last.marks?.length && last.text?.endsWith('^' + suffix[1])) {
    blockId = decode(suffix[1]!); last.text = last.text.slice(0, -(suffix[1]!.length + 1)); if (last.text.endsWith(' ')) last.text = last.text.slice(0, -1); if (!last.text) content.pop()
  }
  return { type: 'paragraph', attrs: { blockId }, ...content.length ? { content } : {} }
}
const cellAlignments = ['left', 'center', 'right']
function tableContent(node: Md, body: string): JSONContent {
  const columns = node.align?.length ?? node.children?.[0]?.children?.length ?? 0
  const rows = (node.children ?? []).map((row, rowIndex) => {
    if (row.type !== 'tableRow' || (row.children?.length ?? 0) > columns) return fail('The original table row cannot be represented without loss.')
    return { type: 'tableRow', content: Array.from({ length: columns }, (_, column) => {
      const cell = row.children?.[column] ?? { type: 'tableCell', children: [] }
      let kind = rowIndex === 0 ? 'tableHeader' : 'tableCell', align = node.align?.[column] ?? null
      const field = marker(cell.children?.[0] ?? { type: '' }, 'cell')
      if (field) {
        const match = /^(cell|header);align=(null|left|center|right)$/u.exec(field[1] ?? '')
        if (!match) return fail('A table cell annotation is invalid.')
        kind = match[1] === 'header' ? 'tableHeader' : 'tableCell'; align = match[2] === 'null' ? null : match[2]!
      }
      return { type: kind, attrs: { align }, content: [paragraphContent(field ? { ...cell, children: cell.children!.slice(1) } : cell, body)] }
    }) }
  })
  return { type: 'table', attrs: { blockId: null }, content: rows }
}

/** Import one complete local region; reserved machine annotations must retain their exact owner. */
function rawRegion(nodes: readonly Md[], body: string): JSONContent {
  const reserved = (node: Md): boolean => {
    if (['code', 'math', 'inlineCode', 'inlineMath'].includes(node.type)) return false
    return node.type === 'html' && /<!--amux-/u.test(node.value ?? '') || node.type.endsWith('Directive') && /^note-/u.test(node.name ?? '') || (node.children ?? []).some(reserved)
  }
  if (nodes.some(reserved)) return fail('An unsupported region contains Note annotations whose exact owners cannot be preserved locally.')
  let source = body.slice(nodes[0]!.position!.start.offset, nodes.at(-1)!.position!.end.offset), blockId: string | null = null
  const first = nodes[0]!, last = first.children?.at(-1)
  const suffix = nodes.length === 1 && ['paragraph', 'heading'].includes(first.type) && last?.type === 'text' ? /(?:^| )\^([^\s]+)$/u.exec(source.trimEnd()) : null
  if (suffix && last!.value?.trimEnd().endsWith('^' + suffix[1])) { blockId = decode(suffix[1]!); source = source.slice(0, suffix.index) + source.slice(source.trimEnd().length) }
  const nestedIdentity = (node: Md): boolean => {
    if (node.type === 'code' || node.type === 'math' || node.type === 'html') return false
    if (['paragraph', 'heading', 'tableCell'].includes(node.type) && /(?:^| )\^[^\s]+$/u.test(body.slice(node.position?.start.offset, node.type === 'tableCell' ? node.children?.at(-1)?.position?.end.offset ?? node.position?.end.offset : node.position?.end.offset).trimEnd())) return true
    return (node.children ?? []).some(nestedIdentity)
  }
  if ((nodes.length > 1 || !['paragraph', 'heading'].includes(first.type)) && nodes.some(nestedIdentity)) return fail('An unsupported region contains block identities whose exact owners are ambiguous.')
  const containsHtml = (node: Md): boolean => node.type === 'html' || (node.children ?? []).some(containsHtml)
  return { type: 'noteRawBlock', attrs: { source, format: nodes.some(node => ['html', 'paragraph', 'heading'].includes(node.type) && containsHtml(node)) ? 'html' : 'markdown', blockId } }
}

/** parse5 supplies HTML5 source locations; no preview DOM is serialized back into the Note. */
function htmlRegionEnd(node: Md, body: string): number {
  const start = node.position!.start.offset!, end = node.position!.end.offset!
  const opening = /^[ \t]*<[a-z]/iu.exec(node.value ?? '')
  if (!opening) return end
  const fragment = parseFragment(body.slice(start), { sourceCodeLocationInfo: true })
  const elements = fragment.childNodes.filter(child => 'tagName' in child && child.sourceCodeLocation).sort((a, b) => a.sourceCodeLocation!.startOffset - b.sourceCodeLocation!.startOffset)
  if (elements[0]?.sourceCodeLocation?.startOffset !== opening[0].length - 2) return fail('The original HTML region has an ambiguous boundary.')
  let boundary = end - start
  for (const element of elements) {
    const location = element.sourceCodeLocation!
    if (location.startOffset >= boundary) break
    if ('tagName' in element && !('endTag' in location && location.endTag) && !['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'].includes(element.tagName) && !(element.namespaceURI !== 'http://www.w3.org/1999/xhtml' && /\/>$/u.test(body.slice(start + location.startOffset, start + location.endOffset)))) return fail('The original HTML region has no unambiguous closing boundary.')
    boundary = Math.max(boundary, location.endOffset)
  }
  return start + boundary
}

/** Read fence bytes from the original source, because mdast code.value normalizes EOLs. */
function rawFenceContent(node: Md, body: string): JSONContent {
  if (node.meta !== 'html' && node.meta !== 'markdown') return fail('A note-raw fence needs exactly one supported source format.')
  const raw = body.slice(node.position!.start.offset, node.position!.end.offset)
  const opening = /^(`{3,}|~{3,})note-raw (html|markdown)[\t ]*(\r\n|\n|\r)/u.exec(raw)
  if (!opening) return fail('The original note-raw fence opening is invalid.')
  const ending = /(\r\n|\n|\r)([^\r\n]*?)(`{3,}|~{3,})[\t ]*$/u.exec(raw)
  if (!ending || ending[3]![0] !== opening[1]![0] || ending[3]!.length < opening[1]!.length) return fail('The original note-raw fence is not closed.')
  // remark's container handlers add this prefix to nonempty continuation lines.
  const prefix = ending[2]!
  if (!/^[\t >]*$/u.test(prefix)) return fail('The original note-raw fence container is ambiguous.')
  let source = raw.slice(opening[0].length, ending.index + ending[1]!.length)
  // Exactly the final LF is structural, even when the source itself ends with CR.
  if (source.endsWith('\n')) source = source.slice(0, -1)
  else if (source.endsWith('\r')) source = source.slice(0, -1)
  if (prefix) source = source.split(/(\r\n|\n|\r)/u).map((line, index) => {
    if (index % 2) return line
    if (line.startsWith(prefix)) return line.slice(prefix.length)
    if (!line || line === prefix.trimEnd()) return ''
    return fail('The original note-raw source indentation is ambiguous.')
  }).join('')
  return { type: 'noteRawBlock', attrs: { source, format: node.meta, blockId: null } }
}

function sourceRange(node: { position?: Md['position'] }, bodyOffset: number): NoteSourceRange | undefined {
  const start = node.position?.start.offset, end = node.position?.end.offset
  return start === undefined || end === undefined ? undefined : { start: bodyOffset + start, end: bodyOffset + end }
}

function blocks(nodes: readonly Md[], body: string, item = false, recover = true, bodyOffset = 0, locations?: WeakMap<object, NoteSourceRange>): JSONContent[] {
  const result: JSONContent[] = []
  let listType: string | null = null, listStart: number | undefined, headingLevel: number | null | undefined, codeLanguage: string | undefined
  for (let at = 0; at < nodes.length; at++) {
    const node = nodes[at]!
    const from = result.length
    try {
      const itemId = itemMarker(node)
      if (itemId) { if (!item || result.length) return fail('A list item identity has no exact original owner.'); continue }
      const empty = marker(node, 'empty')
      if (empty) { result.push({ type: 'paragraph', attrs: { blockId: empty[1] ? decode(empty[1]) : null } }); continue }
      const list = marker(node, 'list-type')
      if (list) { if (listType !== null) return fail('A list type annotation is duplicated.'); listType = decodeValue(list[1] ?? ''); continue }
      const language = marker(node, 'code-language'), level = marker(node, 'heading-level'), start = marker(node, 'list-start')
      if (language) { if (codeLanguage !== undefined) return fail('A code language annotation is duplicated.'); codeLanguage = decodeValue(language[1] ?? ''); continue }
      if (level) { if (headingLevel !== undefined || level[1] !== 'null' && !Number.isFinite(Number(level[1]))) return fail('A heading level annotation is invalid.'); headingLevel = level[1] === 'null' ? null : Number(level[1]); continue }
      if (start) { if (listStart !== undefined || !Number.isFinite(Number(start[1]))) return fail('A list start annotation is invalid.'); listStart = Number(start[1]); continue }
      if (codeLanguage !== undefined && node.type !== 'code' || headingLevel !== undefined && node.type !== 'heading' || listStart !== undefined && node.type !== 'list') return fail('A field annotation has no exact original block owner.')
      if (node.type === 'paragraph' && node.children?.length === 1 && node.children[0]?.type === 'text' && /^\^[^\s]+$/u.test(node.children[0].value ?? '') && body[node.position?.start.offset ?? -1] === '^') {
        const previous = result.at(-1)
        if (!previous || !['paragraph','heading','codeBlock','noteMathBlock','noteRawBlock','table','blockquote','horizontalRule'].includes(previous.type ?? '')) return fail('This block anchor has no preceding block. Place it after the block it identifies.')
        if (previous.attrs?.blockId) return fail(`The preceding block already has anchor ^${previous.attrs.blockId}. Keep one anchor for this block.`)
        previous.attrs = { ...previous.attrs, blockId: decode(node.children[0].value!.slice(1)) }
        const range = locations && sourceRange(node, bodyOffset)
        if (range) locations?.set(previous, range)
        continue
      }
      if (listType !== null && node.type !== 'list') return fail('A list type annotation has no exact list owner.')
      if (node.type === 'list') {
        const children = (node.children ?? []).map(child => {
          if (child.type !== 'listItem') return fail('The original list item is invalid.')
          const first = child.children?.[0], own = first ? itemMarker(first) : null
          const block = { type: child.checked == null ? 'listItem' : 'taskItem', attrs: { blockId: own?.[1] ? decode(own[1]) : null, ...(child.checked == null ? {} : { checked: child.checked }) }, content: blocks(child.children ?? [], body, true, false, bodyOffset, locations) }
          const range = locations && sourceRange(own && first ? first : child, bodyOffset)
          if (range) locations?.set(block, range)
          return block
        })
        result.push({ type: node.ordered ? 'orderedList' : children.every(child => child.type === 'taskItem') ? 'taskList' : 'bulletList', ...node.ordered ? { attrs: { start: listStart ?? node.start ?? 1, type: listType } } : {}, content: children }); listType = null; listStart = undefined; continue
      }
      if (node.type === 'leafDirective' && ['note-ref','note-embed'].includes(node.name ?? '')) {
        const attrs = node.attributes ?? {}, exact = target(attrs.target ?? '')
        if (Object.keys(attrs).some(key => !['id','ref','target'].includes(key)) || exact.blockId === undefined || !attrs.ref || node.children?.length) return fail('A structural Note reference identity or target is invalid.')
        result.push({ type: 'blockReference', attrs: { blockId: attrs.id ? decode(attrs.id) : null, referenceId: decode(attrs.ref), target: exact, mode: node.name === 'note-ref' ? 'reference' : 'embed' } }); continue
      }
      if (node.type === 'leafDirective' && node.name === 'note-include') {
        const attrs = node.attributes ?? {}, exact = target(attrs.target ?? '')
        if (Object.keys(attrs).some(key => !['id','ref','target','path','workspace','forwarded'].includes(key)) || exact.blockId !== undefined || !attrs.ref || !isNoteWorkspaceRelativePath(attrs.path) || attrs.workspace !== undefined && (!attrs.workspace || /[\0\r\n]/u.test(attrs.workspace)) || node.children?.length) return fail('A shared Markdown include identity or locator is invalid.')
        const include = { type: 'noteInclude', attrs: { blockId: attrs.id ? decode(attrs.id) : null, referenceId: decode(attrs.ref), noteId: exact.noteId, path: attrs.path, ...(attrs.workspace === undefined ? {} : { workspaceId: attrs.workspace }), ...(attrs.forwarded === undefined ? {} : { forwardedBlockIds: attrs.forwarded.split(',').map(decode) }) } }
        const range = locations && sourceRange(node, bodyOffset)
        if (range) locations?.set(include, range)
        result.push(include); continue
      }
      if (node.type === 'definition') {
        result.push({ type: 'noteRawBlock', attrs: { source: definitionMarkdown([node]).trimEnd(), format: 'definition', blockId: null } })
        continue
      }
      if (['paragraph','heading'].includes(node.type)) {
        const paragraph = paragraphContent(node, body)
        result.push({ ...paragraph, type: node.type, attrs: { ...paragraph.attrs, ...node.type === 'heading' ? { level: headingLevel === undefined ? node.depth : headingLevel } : {} } }); headingLevel = undefined; continue
      }
      if (node.type === 'table') { result.push(tableContent(node, body)); continue }
      if (node.type === 'blockquote') { result.push({ type: 'blockquote', attrs: { blockId: null }, content: blocks(node.children ?? [], body, false, false, bodyOffset, locations) }); continue }
      if (node.type === 'code') {
        if (node.lang === 'note-raw') { if (codeLanguage !== undefined) return fail('A code language annotation cannot own a source block.'); result.push(rawFenceContent(node, body)); continue }
        if (node.meta) return unsupported('Code fence metadata is unsupported; preserve it in Source.')
        result.push({ type: 'codeBlock', attrs: { blockId: null, language: codeLanguage === undefined ? node.lang ?? null : codeLanguage }, ...node.value ? { content: [{ type: 'text', text: node.value }] } : {} }); codeLanguage = undefined; continue
      }
      if (node.type === 'thematicBreak') { result.push({ type: 'horizontalRule', attrs: { blockId: null } }); continue }
      if (node.type === 'math') {
        if (node.meta) return unsupported('Math fence metadata is unsupported; preserve it in Source.')
        result.push({ type: 'noteMathBlock', attrs: { blockId: null, latex: node.value ?? '' } }); continue
      }
      return unsupported('Unsupported block Markdown: ' + node.type + '.')
    } catch (error) {
      if (!(error instanceof UnsupportedMarkdown)) {
        if (error instanceof Error && !(error instanceof NoteSourceError)) throw new NoteSourceError(error.message, sourceRange(node, bodyOffset))
        throw error
      }
      if (!recover) throw error
      if (listType !== null || listStart !== undefined || headingLevel !== undefined || codeLanguage !== undefined) return fail('A field annotation cannot be reassigned to an unsupported source region.')
      const first = at
      if (node.type === 'html') {
        const end = htmlRegionEnd(node, body)
        while (at + 1 < nodes.length && nodes[at + 1]!.position!.start.offset! < end) at++
      }
      result.push(rawRegion(nodes.slice(first, at + 1), body))
    } finally {
      if (locations && from < result.length) {
        const range = sourceRange(node, bodyOffset)
        if (range) for (let index = from; index < result.length; index++) locations.set(result[index]!, range)
      }
    }
  }
  if (listType !== null || listStart !== undefined || headingLevel !== undefined || codeLanguage !== undefined) {
    const marker = nodes.at(-1)!
    throw new NoteSourceError('This field annotation has no following block.', sourceRange(marker, bodyOffset))
  }
  return result
}

function noteCardSource(body: string, bodyOffset: number, original?: ReturnType<typeof markdownReadingGrammar.parse>) {
  const cards: { id: string; opening: NoteSourceRange; closing: NoteSourceRange }[] = []
  if (!body.includes(':::card')) return { bodyOffset, cards, issues: [] }
  const tree = original ?? markdownReadingGrammar.parse(body)
  const { groups, issues } = markdownCardGroups(body, tree.children, true)
  for (const { id, start, end } of groups) cards.push({
    id, opening: sourceRange(tree.children[start]!, bodyOffset)!, closing: sourceRange(tree.children[end]!, bodyOffset)!
  })
  return { bodyOffset, cards, issues: issues.map(issue => ({ ...issue, start: bodyOffset + issue.start, end: bodyOffset + issue.end })) }
}
export type NoteCardSource = ReturnType<typeof noteCardSource>

const definitionCompiler = unified().use(remarkStringify).freeze()
const definitionMarkdown = (definitions: readonly Md[]) =>
  definitionCompiler.stringify({ type: 'root', children: definitions } as never)

function markdownDefinitions(root: Md | undefined): Map<string, Md> {
  const definitions = new Map<string, Md>()
  function collect(node: Md) {
    if (node.type === 'definition' && node.identifier && !definitions.has(node.identifier)) definitions.set(node.identifier, node)
    node.children?.forEach(collect)
  }
  if (root) collect(root)
  return definitions
}

/** Use the original document-wide definitions without changing the recognized card boundaries. */
function markdownBodyNodes(body: string, definitions: ReadonlyMap<string, Md>, prefix: string): Md[] {
  const root = parser.parse(prefix + body) as unknown as Md
  const nodes = root.children?.filter(node => (node.position?.start.offset ?? 0) >= prefix.length) ?? []
  if (!definitions.size) return nodes
  function resolve(node: Md) {
    const position = node.position
    if (position?.start.offset !== undefined) position.start.offset -= prefix.length
    if (position?.end.offset !== undefined) position.end.offset -= prefix.length
    const definition = node.identifier === undefined ? undefined : definitions.get(node.identifier)
    if (definition && (node.type === 'linkReference' || node.type === 'imageReference')) {
      node.type = node.type === 'linkReference' ? 'link' : 'image'
      node.url = definition.url ?? ''
      node.title = definition.title ?? null
    }
    node.children?.forEach(resolve)
  }
  nodes.forEach(resolve)
  return nodes
}

function noteBodyBlocks(source: string, bodyOffset: number, locations?: WeakMap<object, NoteSourceRange>, onCards?: (source: NoteCardSource) => void): JSONContent[] {
  const original = source.includes(']:') ? markdownReadingGrammar.parse(source) : undefined
  const cardSource = noteCardSource(source, bodyOffset, original)
  onCards?.(cardSource)
  const { cards, issues } = cardSource, issue = issues[0]
  if (issue) throw new NoteSourceError(issue.message, { start: issue.start, end: issue.end })
  const definitions = markdownDefinitions(original as unknown as Md | undefined)
  const prefix = cards.length && definitions.size ? definitionMarkdown([...definitions.values()]) + '\n' : ''
  const parse = (body: string, offset: number) => blocks(markdownBodyNodes(body, definitions, body.includes(']') ? prefix : ''), body, false, true, bodyOffset + offset, locations)
  if (!cards.length) return parse(source, 0)
  const result: JSONContent[] = []
  let from = 0
  for (const { id, opening, closing } of cards) {
    const openingEnd = opening.end - bodyOffset
    result.push(...parse(source.slice(from, opening.start - bodyOffset), from))
    const content = parse(source.slice(openingEnd, closing.start - bodyOffset), openingEnd)
    const card = { type: 'noteCard', attrs: { blockId: id }, content: content.length ? content : [{ type: 'paragraph' }] }
    locations?.set(card, opening)
    result.push(card)
    from = closing.end - bodyOffset
  }
  result.push(...parse(source.slice(from), from))
  return result
}

/** Card boundaries and diagnostics, independently useful for inspecting original Source. */
export function inspectNoteCardSource(raw: string): NoteCardSource {
  const header = readNoteMarkdownHeader(raw)
  const offset = header.status === 'valid' ? header.bodyOffset : Number(raw.startsWith('\uFEFF'))
  return noteCardSource(raw.slice(offset), offset)
}

export function parseNoteMarkdown(raw: string, locations?: WeakMap<object, NoteSourceRange>, onCards?: (source: NoteCardSource) => void): NoteDocument {
  const header = readNoteMarkdownHeader(raw)
  if (header.status !== 'valid') throw new NoteSourceError(header.message, header.sourceRange)
  return { schema: NOTE_SCHEMA, noteId: header.noteId, ...(header.title === undefined ? {} : { title: header.title }),
    ...(header.journalDay === undefined ? {} : { journalDay: header.journalDay }),
    ...(header.kind ? { kind: header.kind } : {}), ...(header.origin ? { origin: header.origin } : {}), content: { type: 'doc', content: noteBodyBlocks(header.body, header.bodyOffset, locations, onCards) } }
}

/** Keep original Markdown bytes except trusted forwarding declarations on parsed includes. */
export function detachNoteForwardingDeclarations(raw: string): string {
  const locations = new WeakMap<object, NoteSourceRange>()
  const parsed = parseNoteMarkdown(raw, locations), edits: NoteSourceRange[] = []
  function visit(node: JSONContent) {
    if (node.type === 'noteInclude' && node.attrs?.forwardedBlockIds) {
      const range = locations.get(node)
      if (!range) throw new Error('The original include location is unavailable.')
      edits.push(range)
    }
    node.content?.forEach(visit)
  }
  visit(parsed.content)
  for (const { start, end } of edits.sort((a, b) => b.start - a.start)) {
    const directive = raw.slice(start, end)
    // The directive parser has confirmed this attribute. Walk attribute values so a
    // quoted path containing "forwarded=" is left intact.
    const withoutForwarding = directive.replace(/\s+([^\s={}"']+)=(?:"[^"]*"|'[^']*'|[^\s}]+)/gu,
      (attribute, name) => name === 'forwarded' ? '' : attribute)
    if (withoutForwarding === directive) throw new Error('The original forwarding declaration could not be detached.')
    raw = raw.slice(0, start) + withoutForwarding + raw.slice(end)
  }
  return raw
}

const messageMarkdownTypes = new Set([
  'paragraph', 'heading', 'text', 'break', 'strong', 'emphasis', 'delete', 'inlineCode', 'link', 'inlineMath', 'math',
  'code', 'blockquote', 'thematicBreak', 'list', 'listItem', 'table', 'tableRow', 'tableCell'
])

/** Import the readable parts of a message without giving it Note identities, embeds or source links. */
export function noteBlocksFromMessageMarkdown(source: string): JSONContent[] | null {
  const original = (node: Md) => source.slice(node.position!.start.offset, node.position!.end.offset)
  function prepare(node: Md): Md[] {
    if (node.type === 'link' && parseHttpLinkUrl(node.url ?? '')) {
      const split = splitBareMarkdownLink(node as Link, source)
      if (split) return [
        { type: 'link', url: split.href, children: [{ type: 'text', value: split.address }] },
        { type: 'text', value: split.prose }
      ]
    } else if (node.type === 'image' || node.type === 'link') {
      // A message cannot cause a resource fetch or create another Recall origin.
      return [{ type: 'inlineCode', value: original(node) }]
    }
    if (node.children) node.children = node.children.flatMap(prepare)
    return [node]
  }
  const allowed = (node: Md): boolean => messageMarkdownTypes.has(node.type) && !node.meta &&
    !(node.type === 'code' && node.lang === 'note-raw') && (node.children ?? []).every(allowed)
  function independent(block: JSONContent): boolean {
    if (block.attrs?.blockId) return false
    if (!block.content || block.type === 'codeBlock') return true
    if (noteWikiTextTokens(block.content).length) {
      for (const part of block.content) {
        if (part.type === 'text' && scanNoteWikiLinks(part.text ?? '').length && !part.marks?.some(mark => mark.type === 'code' || mark.type === 'link')) {
          part.marks = [...part.marks ?? [], { type: 'noteWikiLiteral' }]
        }
      }
      if (noteWikiTextTokens(block.content).length) return false
    }
    return block.content.every(independent)
  }
  // A valid Markdown list or mark combination can be illegal in a Note.
  function editable(content: JSONContent[]): boolean {
    try {
      for (const block of content) noteContentSchema.nodeFromJSON(block).check()
      return true
    } catch { return false }
  }
  try {
    const nodes = (parser.parse(source) as unknown as Md).children ?? []
    const content = nodes.flatMap((node): JSONContent[] => {
      try {
        const prepared = prepare(node)
        if (prepared.every(allowed)) {
          const parsed = blocks(prepared, source, false, false)
          if (parsed.length && parsed.every(independent)) {
            if (editable(parsed)) return parsed
            // A fence keeps GFM from autolinking addresses inside the original syntax.
            return [{ type: 'noteRawBlock', attrs: { source: original(node), format: 'markdown' } }]
          }
        }
      } catch { /* An unsupported block must not flatten its neighbours. */ }
      return [{ type: 'paragraph', content: [{ type: 'text', text: original(node), marks: [{ type: 'noteWikiLiteral' }] }] }]
    })
    // An entirely plain message keeps its exact original whitespace and escapes.
    const formatted = content.some(block => {
      if (block.type !== 'paragraph') return block.type !== 'noteRawBlock'
      return block.content?.some(child => child.type !== 'text' || child.marks?.some(mark => mark.type !== 'noteWikiLiteral'))
    })
    return formatted ? content : null
  } catch {
    return null
  }
}

function inlineMarkdown(nodes: readonly JSONContent[], tableCell = false): Md[] {
  return nodes.flatMap(node => {
    let value: Md[]
    if (node.type === 'hardBreak') value = [tableCell ? { type: 'html', value: '<br>' } : { type: 'break' }]
    else if (node.type === 'image') value = [{ type: 'image', url: node.attrs!.src, alt: node.attrs!.alt ?? '', title: node.attrs!.title ?? null }]
    // An empty inline expression needs whitespace between its delimiters: $$
    // is a block opener. Both sources represent an empty mathematical value.
    else if (node.type === 'noteMathInline') value = [{ type: 'inlineMath', value: node.attrs!.latex || ' ' }]
    else if (node.type === 'text') {
      const text = node.text ?? '', tokens = node.marks?.some(mark => mark.type === 'code' || mark.type === 'link' || mark.type === 'noteWikiLiteral') ? [] : scanNoteWikiLinks(text)
      value = []; let from = 0
      for (const token of tokens) { if (token.from > from) value.push({ type: 'text', value: text.slice(from, token.from) }); value.push({ type: 'noteRaw', value: text.slice(token.from, token.to) }); from = token.to }
      if (from < text.length) value.push({ type: 'text', value: text.slice(from) })
    }
    else if (node.type === 'noteLink') {
      const attrs = node.attrs!
      value = [{ type: 'noteRaw', value: `[[${attrs.text}]]` }]
      value.push(comment('ref', encode(attrs.referenceId) + (attrs.target === null ? '' : ';query=' + encode(attrs.text) + ';target=' + href(attrs.target))))
    } else return fail('Unsupported inline Note node: ' + node.type + '.')
    for (const mark of [...node.marks ?? []].reverse()) {
      if (mark.type === 'noteWikiLiteral') continue
      const simple = ({ bold: 'strong', italic: 'emphasis', strike: 'delete' } as Record<string,string>)[mark.type]
      const text = node.text ?? ''
      if (simple && text.trim() === text && text) value = [{ type: simple, children: value }]
      else if (mark.type === 'code' && node.type === 'text' && !/[\r\n\t]/u.test(text)) value = [{ type: 'inlineCode', value: text }]
      else if (mark.type === 'link') {
        const attrs = mark.attrs ?? {}, ordinary = Object.keys(attrs).every(key => ['href','title','target','rel','class'].includes(key)) && typeof attrs.href === 'string' && attrs.target === '_blank' && attrs.rel === 'noopener noreferrer nofollow' && attrs.class == null
        if (ordinary) value = [{ type: 'link', url: String(attrs.href ?? ''), title: attrs.title == null ? null : String(attrs.title), children: value }]
        else {
          const nulls: string[] = [], pairs: string[] = []
          for (const [key, field] of Object.entries(attrs)) { if (!['href','title','target','rel','class'].includes(key) || field != null && typeof field !== 'string') return fail('A link attribute is not representable.'); if (field == null) nulls.push(key); else pairs.push(`${key}="${escapeAttribute(field)}"`) }
          if (nulls.length) pairs.push(`data-amux-null="${nulls.join(' ')}"`)
          value = [{ type: 'html', value: '<a ' + pairs.join(' ') + '>' }, ...value, { type: 'html', value: '</a>' }]
        }
      } else {
        const tag = ({ bold:'strong', italic:'em', strike:'s', underline:'u', code:'code' } as Record<string,string>)[mark.type]
        if (!tag) return fail('Unsupported Note mark: ' + mark.type + '.')
        value = [{ type:'html',value:'<' + tag + '>' }, ...value, {type:'html',value:'</' + tag + '>'}]
      }
    }
    return value
  })
}
function tableMarkdown(node: JSONContent): Md {
  const rows = node.content ?? [], align = (rows[0]?.content ?? []).map(cell => cell.attrs?.align ?? null)
  const children = rows.map((row, rowIndex) => ({ type: 'tableRow', children: (row.content ?? []).map((cell, column) => {
    const attrs = cell.attrs ?? {}, paragraph = cell.content?.[0]
    if (!paragraph || cell.content!.length !== 1 || paragraph.type !== 'paragraph' || attrs.colspan !== 1 || attrs.rowspan !== 1 || attrs.colwidth != null) return fail('This table cell needs its original source because its structure is not a GFM cell.')
    const content = inlineMarkdown(paragraph.content ?? [], true), originalAlign = attrs.align ?? null
    if (originalAlign !== null && !cellAlignments.includes(originalAlign)) return fail('The original table alignment is invalid.')
    if (cell.type !== (rowIndex === 0 ? 'tableHeader' : 'tableCell') || originalAlign !== align[column]) content.unshift(comment('cell', `${cell.type === 'tableHeader' ? 'header' : 'cell'};align=${originalAlign ?? 'null'}`))
    if (typeof paragraph.attrs?.blockId === 'string') content.push({ type: 'noteAnchor', value: (content.length ? ' ' : '') + '^' + encode(paragraph.attrs.blockId) })
    return { type: 'tableCell', children: content }
  }) }))
  return { type: 'table', align, children }
}
function blockMarkdown(nodes: readonly JSONContent[]): Md[] {
  return nodes.flatMap(node => {
    const attrs = node.attrs ?? {}, own = typeof attrs.blockId === 'string' ? attrs.blockId : null
    let block: Md; const prelude: Md[] = []
    if (node.type === 'paragraph' && !node.content?.length) return [comment('empty', own ? encode(own) : undefined)]
    if (node.type === 'paragraph' || node.type === 'heading') {
      if (node.type === 'heading' && (!Number.isInteger(attrs.level) || attrs.level < 1 || attrs.level > 6)) { if (attrs.level !== null && (typeof attrs.level !== 'number' || !Number.isFinite(attrs.level))) return fail('The original heading level cannot be represented without loss.'); prelude.push(comment('heading-level',String(attrs.level))) }
      block = { type: node.type, ...node.type === 'heading' ? { depth: Number.isInteger(attrs.level) && attrs.level >= 1 && attrs.level <= 6 ? attrs.level : 1 } : {}, children: inlineMarkdown(node.content ?? []) }
    } else if (node.type === 'codeBlock') {
      if (attrs.language != null && typeof attrs.language !== 'string') return fail('The original code language cannot be represented without loss.')
      if (attrs.language === '' || attrs.language === 'note-raw' || /\s/u.test(attrs.language ?? '')) prelude.push(comment('code-language',encode(attrs.language)))
      block = { type: 'code', lang: prelude.length ? null : attrs.language ?? null, value: node.content?.map(child => child.text ?? '').join('') ?? '' }
    } else if (node.type === 'noteRawBlock') {
      if (attrs.format === 'definition') {
        const [definition, ...rest] = markdownReadingGrammar.parse(attrs.source).children
        if (definition?.type !== 'definition' || rest.length) return fail('A Markdown definition needs one valid reference definition.')
        block = definition as Md
      } else block = { type: 'noteSource', value: noteRawFence(attrs.source, attrs.format) }
    }
    else if (node.type === 'noteMathBlock') block = { type: 'math', value: attrs.latex }
    else if (node.type === 'horizontalRule') block = { type: 'thematicBreak' }
    else if (node.type === 'noteCard') return [{ type: 'noteCard', value: own!, children: blockMarkdown(node.content ?? []) }]
    else if (node.type === 'blockquote') block = { type: 'blockquote', children: blockMarkdown(node.content ?? []) }
    else if (node.type === 'orderedList' || node.type === 'bulletList' || node.type === 'taskList') {
      if (node.type === 'orderedList' && (typeof attrs.start !== 'number' || !Number.isFinite(attrs.start) || attrs.type != null && typeof attrs.type !== 'string')) return fail('The original list attributes cannot be represented without loss.')
      if (node.type === 'orderedList' && (!Number.isInteger(attrs.start) || attrs.start < 0 || attrs.start > 999999999)) prelude.push(comment('list-start',String(attrs.start)))
      const children = (node.content ?? []).map(child => {
        const id = typeof child.attrs?.blockId === 'string' ? encode(child.attrs.blockId) : undefined
        // GFM writes the checkbox only when the first child is a paragraph. Keep the
        // existing item identity inside that paragraph, separate from its body blocks.
        const marker: Md[] = child.type === 'taskItem' ? [{ type: 'paragraph', children: [comment('item', id)] }] : id ? [comment('item', id)] : []
        const body = blockMarkdown(child.content ?? [])
        const tight = !marker.length && body[0]?.type === 'paragraph' && body.slice(1).every(block => block.type === 'list' && (!block.ordered || block.start === 1))
        return { type: 'listItem', spread: !tight, ...(child.type === 'taskItem' ? { checked: child.attrs!.checked } : {}), children: [...marker, ...body] }
      })
      return [...prelude, ...attrs.type != null ? [comment('list-type',encode(attrs.type))] : [], { type: 'list', ordered: node.type === 'orderedList', start: prelude.length ? 1 : attrs.start ?? 1, spread: children.some(item => item.spread), children }]
    } else if (node.type === 'table') block = tableMarkdown(node)
    else if (node.type === 'blockReference') return [{ type: 'leafDirective', name: attrs.mode === 'embed' ? 'note-embed' : 'note-ref', attributes: { ...own ? { id: encode(own) } : {}, ref: encode(attrs.referenceId), target: href(attrs.target) }, children: [] }]
    else if (node.type === 'noteInclude') return [{ type: 'leafDirective', name: 'note-include', attributes: { ...own ? { id: encode(own) } : {}, ref: encode(attrs.referenceId), target: href({ noteId: attrs.noteId }), path: attrs.path, ...(typeof attrs.workspaceId === 'string' ? { workspace: attrs.workspaceId } : {}), ...(Array.isArray(attrs.forwardedBlockIds) && attrs.forwardedBlockIds.length ? { forwarded: attrs.forwardedBlockIds.map(encode).join(',') } : {}) }, children: [] }]
    else return fail('Unsupported Note block: ' + node.type + '.')
    return [...prelude, block, ...own ? [{ type: 'noteAnchor', value: '^' + encode(own) }] : []]
  })
}
/** Canonical readable Markdown. Provenance is deliberately owned by trusted metadata, never body bytes. */
export function serializeNoteDocument(note: NoteDocument): string {
  validateNoteDocument(note, true)
  const normalized = noteContentSchema.nodeFromJSON(note.content).toJSON()
  const tree: Md = { type:'root', children: blockMarkdown(normalized.content ?? []) }
  const compiler = unified().use(remarkStringify, { bullet:'-', fences:true, emphasis:'*', strong:'*', rule:'-', handlers: {
    noteSource: (node: Md) => node.value!,
    noteCard: (node: Md, _parent: unknown, state: { containerFlow(node: Md, info: unknown): string }, info: unknown) => {
      const body = state.containerFlow(node, info)
      return ':::card{#' + node.value + '}\n\n' + (body ? body + '\n\n' : '') + ':::'
    },
    noteAnchor: (node: Md) => node.value!, noteRaw: (node: Md, _parent: unknown, state: { safe(value: string, info: unknown): string }, info: object) => '[[' + state.safe(node.value!.slice(2,-2), { ...info, before: '[[', after: ']]' }) + ']]',
    text: (node: Md, _parent: unknown, state: { safe(value: string, info: unknown): string }, info: {before:string;after:string}) => {
      const value = node.value ?? '', lines = value.split(/[\r\n]/u)
      // A blank/edge line is text inside this original block, not a new Markdown block.
      // Escape before state.safe: its paragraph serialization can normalize edge line feeds.
      const breaks = [...value.matchAll(/[\r\n]/gu)].map((match,index) => match[0] === '\r' ? '&#13;' : !lines[index] || !lines[index + 1] ? '&#10;' : '\n')
      return lines.map((line,index) => {
        const cardMarker = line.trimEnd() === ':::' || markdownCardMarker(line.trimEnd()) !== null
        line = state.safe(line, { ...info, before: index ? breaks[index - 1] : info.before, after: index < breaks.length ? breaks[index] : info.after }).replace(/\^/gu, '\\^')
        if (cardMarker && (index > 0 || !info.before || /\n$/u.test(info.before))) line = line.replace(/^:::/u, '\\:::')
        if (index > 0 || !info.before || /\n$/u.test(info.before)) line = line.replace(/^[ \t]+/u, space => [...space].map(char => char === ' ' ? '&#32;' : '&#9;').join(''))
        if (index < lines.length - 1 || !info.after || /^\n/u.test(info.after)) line = line.replace(/[ \t]+$/u, space => [...space].map(char => char === ' ' ? '&#32;' : '&#9;').join(''))
        return line + (breaks[index] ?? '')
      }).join('')
    },
  } } as StringifyOptions).use(remarkGfm).use(remarkDirective).use(remarkMath)
  const body = compiler.stringify(tree as never)
  const shared = (note.kind ? `kind: ${note.kind}\n` : '') + (note.origin ? 'origin:\n' + Object.entries(note.origin).map(([key, value]) => `  ${key}: ${JSON.stringify(value)}\n`).join('') : '')
  const journal = note.journalDay === undefined ? '' : `journal-day: ${JSON.stringify(note.journalDay)}\n`
  return `---\nschema: ${NOTE_MARKDOWN_SCHEMA}\nnote-id: ${JSON.stringify(note.noteId)}\n${note.title === undefined ? '' : `title: ${JSON.stringify(note.title)}\n`}${journal}${shared}---\n\n${body}`
}
