import type { ContextMessagePart, ContextSignal } from '@agentmux/core'
import type { Blockquote, Definition, FootnoteDefinition, Link, Root, RootContent, PhrasingContent } from 'mdast'
import { messageAttachmentLabel, readConversationParts, visitProseLinks, type MessageResource } from './conversation-reading.js'
import { htmlBlocks, htmlInlines, type HtmlProjection } from './markdown-html.js'
import { htmlTableSections, joinReading, readMarkdownBlocks, type MessageLink, type ReadingPiece, type ReadingText, type ReadingWord } from './markdown-reading.js'
import { markdownCardGroups, markdownReadingGrammar, splitBareMarkdownLink } from './markdown-source.js'

export { htmlTableSections }
export { messageAttachmentName } from './conversation-reading.js'

/** remark owns the grammar. This projection retains semantics as data, never executable HTML. */
export type InlineNode =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'math'; text: string; source: string }
  | { kind: 'break' }
  | { kind: 'strong'; children: InlineNode[] }
  | { kind: 'emphasis'; children: InlineNode[] }
  | { kind: 'strike'; children: InlineNode[] }
  | { kind: 'link'; href: string; children: InlineNode[] }
  /** HTML images may declare a validated size and App-appearance variants (`<picture>`). */
  | { kind: 'image'; href: string; alt: string; width?: string; height?: string; variants?: { dark?: string; light?: string } }
  | { kind: 'html-mark'; tag: HtmlMarkTag; title?: string; children: InlineNode[] }
  | { kind: 'footnote-reference'; identifier: string; number: number; occurrence: number }

export type TableAlign = 'left' | 'center' | 'right' | null
export type HtmlAlign = 'left' | 'center' | 'right' | 'justify'
export type HtmlVerticalAlign = 'top' | 'middle' | 'bottom'
/** Inline HTML meanings with their own reading presentation; `samp` also covers `tt`. */
export type HtmlMarkTag = 'kbd' | 'sub' | 'sup' | 'ins' | 'mark' | 'small' | 'abbr' | 'q' | 'samp' | 'var' | 'cite' | 'dfn'
export type MarkdownAlertType = 'note' | 'tip' | 'important' | 'warning' | 'caution'
export type HtmlTableCell = { header: boolean; width?: string; align?: HtmlAlign; valign?: HtmlVerticalAlign; colspan?: number; rowspan?: number; children: BlockNode[] }
export type HtmlTableRow = { head: boolean; cells: HtmlTableCell[] }
export type MarkdownFootnote = { identifier: string; number: number; references: number; children: BlockNode[] }

export type BlockNode =
  | { kind: 'heading'; level: number; anchor: string; sourceMarker?: string; align?: HtmlAlign; children: InlineNode[] }
  | { kind: 'paragraph'; align?: HtmlAlign; children: InlineNode[] }
  | { kind: 'code'; language: string | null; text: string }
  | { kind: 'math'; text: string; source: string }
  | { kind: 'list'; ordered: boolean; start?: number; checked?: (boolean | null)[]; items: BlockNode[][] }
  | { kind: 'quote'; children: BlockNode[] }
  | { kind: 'rule' }
  | { kind: 'table'; source: string; align: TableAlign[]; header: InlineNode[][]; rows: InlineNode[][][] }
  | { kind: 'footnotes'; items: MarkdownFootnote[] }
  /** `<div align>` and definition bodies: grouping with an alignment or indent, no other meaning. */
  | { kind: 'container'; align?: HtmlAlign; indent?: boolean; cardId?: string; children: BlockNode[] }
  /** A layout table has only `td` cells (README cards); a data table has a header. */
  | { kind: 'html-table'; layout: boolean; caption?: InlineNode[]; rows: HtmlTableRow[] }
  | { kind: 'details'; open: boolean; summary: InlineNode[]; children: BlockNode[] }
  | { kind: 'alert'; alert: MarkdownAlertType; children: BlockNode[] }

export type MarkdownHeading = Extract<BlockNode, { kind: 'heading' }>
export type MarkdownDocument = { blocks: BlockNode[]; headings: MarkdownHeading[] }


type ParseContext = {
  source: string
  definitions: Map<string, Definition>
  footnotes: Map<string, FootnoteDefinition>
  references: Map<string, { number: number; count: number }>
  anchors: Set<string>
  nextAnchorSuffix: Map<string, number>
  headings: MarkdownHeading[] | null
  /** GitHub only recognizes alerts in quotes at the document level, never nested. */
  alertsAllowed: boolean
  /** False while content is flattened into a line, so its headings take no outline entry or anchor. */
  outline: boolean
}

/** Definitions can occur in a quote or list; CommonMark uses the first definition. */
function collectDefinitions(node: Root | RootContent, context: ParseContext): void {
  if (node.type === 'definition' && !context.definitions.has(node.identifier)) context.definitions.set(node.identifier, node)
  if (node.type === 'footnoteDefinition' && !context.footnotes.has(node.identifier)) context.footnotes.set(node.identifier, node)
  if ('children' in node) for (const child of node.children) collectDefinitions(child as RootContent, context)
}

function originalText(node: PhrasingContent, context: ParseContext): Extract<InlineNode, { kind: 'text' }> {
  const start = node.position?.start.offset, end = node.position?.end.offset
  return { kind: 'text', text: start !== undefined && end !== undefined ? context.source.slice(start, end) : '' }
}

function inlineLink(node: Link, context: ParseContext): InlineNode[] {
  const bare = splitBareMarkdownLink(node, context.source)
  if (bare) return [
    { kind: 'link', href: bare.href, children: [{ kind: 'text', text: bare.address }] },
    { kind: 'text', text: bare.prose }
  ]
  return [{ kind: 'link', href: node.url, children: inlineFrom(node.children, context) }]
}

function inlineFrom(nodes: readonly PhrasingContent[], context: ParseContext): InlineNode[] {
  // Inline HTML is paired across siblings (`<sub>` … `</sub>`), so the whole run is projected together.
  if (nodes.some(node => node.type === 'html')) return htmlInlines(nodes, htmlProjection(context))
  const out: InlineNode[] = []
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
      case 'html':
        out.push({ kind: 'text', text: node.value })
        break
      case 'inlineCode':
        out.push({ kind: 'code', text: node.value })
        break
      case 'inlineMath':
        out.push({ kind: 'math', text: node.value, source: originalText(node, context).text })
        break
      case 'strong':
        out.push({ kind: 'strong', children: inlineFrom(node.children, context) })
        break
      case 'emphasis':
        out.push({ kind: 'emphasis', children: inlineFrom(node.children, context) })
        break
      case 'delete':
        out.push({ kind: 'strike', children: inlineFrom(node.children, context) })
        break
      case 'link':
        out.push(...inlineLink(node, context))
        break
      case 'linkReference': {
        const definition = context.definitions.get(node.identifier)
        out.push(definition ? { kind: 'link', href: definition.url, children: inlineFrom(node.children, context) } : originalText(node, context))
        break
      }
      case 'break':
        out.push({ kind: 'break' })
        break
      case 'image':
        out.push({ kind: 'image', href: node.url, alt: node.alt ?? '' })
        break
      case 'imageReference': {
        const definition = context.definitions.get(node.identifier)
        out.push(definition ? { kind: 'image', href: definition.url, alt: node.alt ?? '' } : originalText(node, context))
        break
      }
      case 'footnoteReference': {
        if (!context.footnotes.has(node.identifier)) { out.push(originalText(node, context)); break }
        const reference = context.references.get(node.identifier) ?? { number: context.references.size + 1, count: 0 }
        reference.count++
        context.references.set(node.identifier, reference)
        out.push({ kind: 'footnote-reference', identifier: node.identifier, number: reference.number, occurrence: reference.count })
        break
      }
    }
  }
  return out
}

function inlineText(nodes: readonly InlineNode[], lineBreak = ' '): string {
  return nodes.map(node => {
    if ('text' in node) return node.text
    if ('children' in node) return inlineText(node.children, lineBreak)
    if (node.kind === 'break') return lineBreak
    return node.kind === 'image' ? node.alt : ''
  }).join('')
}

function headingAnchor(children: readonly InlineNode[], context: ParseContext): string {
  const base = inlineText(children, '').toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s+/gu, '-') || 'section'
  // Anchors only accumulate within this parse. Resume after the last suffix,
  // while retaining the Set for collisions with literal headings like "a-1".
  let suffix = context.nextAnchorSuffix.get(base) ?? 0
  let anchor = suffix === 0 ? base : `${base}-${suffix}`
  while (context.anchors.has(anchor)) anchor = `${base}-${++suffix}`
  context.anchors.add(anchor)
  context.nextAnchorSuffix.set(base, suffix + 1)
  return anchor
}

/** The same anchors, outline and footnote numbering serve Markdown and HTML headings. */
function headingNode(level: number, children: InlineNode[], context: ParseContext, extra: { sourceMarker?: string; align?: HtmlAlign } = {}): MarkdownHeading {
  if (!context.outline) return { kind: 'heading', level, anchor: '', ...extra, children }
  const heading: MarkdownHeading = { kind: 'heading', level, anchor: headingAnchor(children, context), ...extra, children }
  context.headings?.push(heading)
  return heading
}

function htmlProjection(context: ParseContext): HtmlProjection {
  return {
    blocks: (nodes, atRoot, outline = true) => blocksFrom(nodes, { ...context, ...(atRoot ? {} : { alertsAllowed: false }), outline: context.outline && outline }, true),
    inlines: nodes => inlineFrom(nodes, context),
    heading: (level, children, align, outline) => headingNode(level, children, outline ? context : { ...context, outline: false }, align ? { align } : {}),
    sourceOf: node => context.source.slice(node.position?.start.offset ?? 0, node.position?.end.offset ?? 0)
  }
}

const ALERT_MARKER = /^\[!(note|tip|important|warning|caution)\][\t ]*(?:\r?\n|$)/iu
/** GitHub alerts: the marker alone on the first line of a top-level quote that has a body. */
function alertFrom(node: Blockquote, context: ParseContext): BlockNode | null {
  const first = node.children[0]
  if (!context.alertsAllowed || first?.type !== 'paragraph' || first.children[0]?.type !== 'text') return null
  const marker = ALERT_MARKER.exec(first.children[0].value)
  if (!marker) return null
  const rest = first.children[0].value.slice(marker[0].length)
  const paragraph = { ...first, children: [...(rest ? [{ ...first.children[0], value: rest }] : []), ...first.children.slice(1)] }
  const body = [...(paragraph.children.length ? [paragraph] : []), ...node.children.slice(1)]
  if (!body.length) return null
  return { kind: 'alert', alert: marker[1]!.toLowerCase() as MarkdownAlertType, children: blocksFrom(body, { ...context, alertsAllowed: false }) }
}

function blocksFrom(nodes: readonly RootContent[], context: ParseContext, projectingHtml = false): BlockNode[] {
  // Block HTML pairs across siblings (`<div>` … Markdown … `</div>`); the projection keeps the Markdown between.
  if (!projectingHtml && nodes.some(node => node.type === 'html')) return htmlBlocks(nodes, htmlProjection(context))
  const out: BlockNode[] = []
  for (const node of nodes) {
    switch (node.type) {
      case 'heading': {
        const children = inlineFrom(node.children, context)
        const original = context.source.slice(node.position?.start.offset, node.position?.end.offset)
        const sourceMarker = /^(#{1,6})(?:[\t ]|$)/u.exec(original)?.[1]
        out.push(headingNode(node.depth, children, context, sourceMarker ? { sourceMarker } : {}))
        break
      }
      case 'paragraph':
        out.push({ kind: 'paragraph', children: inlineFrom(node.children, context) })
        break
      case 'code':
        out.push({ kind: 'code', language: node.lang ?? null, text: node.value })
        break
      case 'math':
        out.push({ kind: 'math', text: node.value, source: context.source.slice(node.position?.start.offset, node.position?.end.offset) })
        break
      case 'list': {
        const checked = node.children.map(item => item.checked ?? null)
        out.push({ kind: 'list', ordered: node.ordered === true,
          ...(node.ordered && node.start !== null && node.start !== undefined ? { start: node.start } : {}),
          ...(checked.some(value => value !== null) ? { checked } : {}),
          items: node.children.map(item => blocksFrom(item.children, { ...context, alertsAllowed: false })) })
        break
      }
      case 'blockquote':
        out.push(alertFrom(node, context) ?? { kind: 'quote', children: blocksFrom(node.children, { ...context, alertsAllowed: false }) })
        break
      case 'thematicBreak':
        out.push({ kind: 'rule' })
        break
      case 'table': {
        const [header, ...rows] = node.children
        const start = node.position?.start.offset, end = node.position?.end.offset
        const raw = start !== undefined && end !== undefined ? context.source.slice(start, end) : ''
        // remark excludes the first line's container prefix, but includes it on continuation lines.
        const indent = (node.position?.start.column ?? 1) - 1
        const source = indent ? raw.replace(/([\r\n])([ \t>]+)/g, (_, eol, prefix) => eol + prefix.slice(indent)) : raw
        out.push({ kind: 'table', source, align: (node.align ?? []).map(value => value ?? null),
          header: (header?.children ?? []).map(cell => inlineFrom(cell.children, context)),
          rows: rows.map(row => row.children.map(cell => inlineFrom(cell.children, context))) })
        break
      }
      case 'html':
        out.push(...htmlBlocks([node], htmlProjection(context)))
        break
      case 'definition':
      case 'footnoteDefinition':
        break
    }
  }
  return out
}

function cardPreviewBlocks(nodes: readonly RootContent[], context: ParseContext): BlockNode[] {
  const result: BlockNode[][] = []
  let from = 0
  for (const { id, start, end } of markdownCardGroups(context.source, nodes).groups) {
    result.push(blocksFrom(nodes.slice(from, start), context),
      [{ kind: 'container', cardId: id, children: blocksFrom(nodes.slice(start + 1, end), context) }])
    from = end + 1
  }
  result.push(blocksFrom(nodes.slice(from), context))
  return result.flat()
}

/** Malformed source stays readable; parsing never repairs content or creates HTML. */
function parseMarkdown(source: string, collectHeadings: boolean, previewCards = false): MarkdownDocument {
  const headings: MarkdownHeading[] = []
  try {
    const tree = markdownReadingGrammar.parse(source)
    const context: ParseContext = {
      source, definitions: new Map(), footnotes: new Map(), references: new Map(),
      anchors: new Set(), nextAnchorSuffix: new Map(), headings: collectHeadings ? headings : null, alertsAllowed: true, outline: true
    }
    collectDefinitions(tree, context)
    const blocks = previewCards ? cardPreviewBlocks(tree.children, context) : blocksFrom(tree.children, context)
    const notes: MarkdownFootnote[] = []
    // Map iteration includes references introduced by a footnote; each definition is projected once.
    for (const [identifier, reference] of context.references) {
      notes.push({ identifier, number: reference.number, references: 0, children: blocksFrom(context.footnotes.get(identifier)!.children, { ...context, alertsAllowed: false }) })
    }
    for (const note of notes) note.references = context.references.get(note.identifier)!.count
    if (notes.length) blocks.push({ kind: 'footnotes', items: notes })
    return { blocks, headings }
  } catch {
    return { blocks: source.trim() === '' ? [] : [{ kind: 'paragraph', children: [{ kind: 'text', text: source }] }], headings: [] }
  }
}

export function parseAgentMarkdown(source: string): BlockNode[] {
  return parseMarkdown(source, false).blocks
}

export function markdownCaption(source: string | BlockNode[]): string {
  function caption(block: BlockNode): string {
    switch (block.kind) {
      case 'paragraph': case 'heading': return inlineText(block.children)
      case 'code': case 'math': return block.text
      case 'alert': case 'container': case 'quote': return block.children.map(caption).join(' ')
      case 'details': return inlineText(block.summary)
      case 'list': return block.items.flatMap(item => item.map(caption)).join(' ')
      case 'table': return block.header.map(cell => inlineText(cell)).join(' ')
      case 'html-table': {
        if (block.caption) return inlineText(block.caption)
        const { head, body } = htmlTableSections(block)
        return (head[0] ?? body[0])?.cells.flatMap(cell => cell.children.map(caption)).join(' ') ?? ''
      }
      case 'footnotes': case 'rule': return ''
    }
  }
  return (typeof source === 'string' ? parseAgentMarkdown(source) : source).map(caption).join(' ')
}

/** File outlines retain the original heading nodes during the same grammar projection. */
export function parseAgentMarkdownDocument(source: string, options?: { previewCards: boolean }): MarkdownDocument {
  return parseMarkdown(source, true, options?.previewCards)
}

/** Only an open outline needs a plain label; anchors remain owned by the original parse. */
export function markdownHeadingText(heading: MarkdownHeading): string {
  return inlineText(heading.children)
}

/** Conversation prose retains literal text unless it contains Markdown signals; files always parse. */
export function looksLikeMarkdown(source: string): boolean {
  return (
    /(?:^|\n)[\t ]*(?:https?:\/\/[^\s<>]+|<https?:\/\/[^\s<>]+>)[\t ]*(?=\r?\n|$)/iu.test(source) ||
    source.includes('$') || /^(#{1,6}\s|\s*[-*+]\s|\s*\d+[.)]\s|```|~~~|>\s|\||---|\*\*\*|\s*\[[^\]]+\]:)/mu.test(source) ||
    /`|\*\*|__|~~|\[[^\]]*\]\(|\[[^\]]*\]\[[^\]]*\]|\[\^[^\]]+\]|(?:^|[\s\p{P}])[*_][^\s*_][^\n]*?[*_](?=[\s\p{P}]|$)|\n\s*=+\s*(?:\n|$)| {2,}\n/u.test(source)
  )
}

export type TextSource = { readonly text: string }
export type TableSource = {
  readonly header: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly markdownColumns?: readonly number[]
  readonly align?: readonly TableAlign[]
}
export type MessageDocument = ReadingText & { source: string; blocks: BlockNode[]; links: MessageLink[] }
export type MessageTable = ReadingText & {
  kind: 'message-table'
  align: readonly TableAlign[]
  header: InlineNode[][]
  rows: (InlineNode[] | MessageDocument)[][]
  links: MessageLink[]
}

const messageDocuments = new WeakMap<TextSource, MessageDocument>()
const messageTables = new WeakMap<TableSource, MessageTable>()

function parseMessage(source: string): MessageDocument {
  const blocks = parseAgentMarkdown(source)
  const links: MessageLink[] = []
  const words: ReadingWord[] = []
  const text = readMarkdownBlocks(blocks, source, { links, words }).join('\n')
  if (!blocks.length) return { source, blocks, links, text, words: [{ node: blocks, start: 0, text }] }
  return { source, blocks, links, text, words }
}

function messageDocument(part: TextSource) {
  const known = messageDocuments.get(part)
  if (known?.source === part.text) return known
  const value = parseMessage(part.text)
  messageDocuments.set(part, value)
  return value
}

function messageTable(part: TableSource) {
  const known = messageTables.get(part)
  if (known) return known
  const columns = new Set(part.markdownColumns)
  const links: MessageLink[] = []
  const pieces: ReadingPiece[] = []
  function literal(text: string): InlineNode[] {
    const node = { kind: 'text' as const, text }
    pieces.push({ node, text })
    return [node]
  }
  const header = part.header.map((text, index) => {
    if (index) pieces.push('\t')
    return literal(text)
  })
  const rows = part.rows.map(row => {
    pieces.push('\n')
    return row.map((text, index) => {
      if (index) pieces.push('\t')
      if (!columns.has(index) || !text) return literal(text)
      const cell = parseMessage(text)
      pieces.push(cell)
      for (const link of cell.links) links.push(link)
      return cell
    })
  })
  const table: MessageTable = { kind: 'message-table', align: part.align ?? [], header, rows, links, ...joinReading(pieces) }
  messageTables.set(part, table)
  return table
}

export function readConversationMarkdown(part: TableSource): MessageTable
export function readConversationMarkdown(part: TextSource): MessageDocument
export function readConversationMarkdown(part: TextSource | TableSource): ReadingText & { links: readonly MessageLink[] }
export function readConversationMarkdown(part: TextSource | TableSource) {
  return 'header' in part ? messageTable(part) : messageDocument(part)
}

export function isStructuredContextMessage(event: Pick<ContextSignal, 'kind' | 'text' | 'deleted' | 'retained'> & { projected?: true }) {
  if (event.projected || event.kind === 'text' || event.deleted || event.retained) return false
  const value = event.text.trim()
  if (/^(?:\{\s*["}]|\[\s*["{\[])/u.test(value)) return true
  if (!value.endsWith(']') || !/^\[\s*(?:-?\d|true|false|null|\])/u.test(value)) return false
  try { return Array.isArray(JSON.parse(value)) }
  catch { return false }
}

export function readContextContent(event: ContextSignal, parts: readonly ContextMessagePart[] | undefined) {
  if (event.deleted || event.retained || event.kind === 'document') return
  const media: Pick<MessageResource, 'kind' | 'name'>[] = []
  if (!parts?.length) {
    const { kind, text } = event
    if (kind !== 'text' && (!text || isStructuredContextMessage({ kind, text }))) return
    const links: string[] = []
    visitProseLinks(text, href => links.push(href))
    return { text, links, media }
  }
  let resources: Set<string> | undefined
  const reading = readConversationParts(parts, readConversationMarkdown, part => {
    resources ??= new Set(event.resources)
    if (!resources.has(part.resourceId)) return
    const label = messageAttachmentLabel(part)
    media.push({ kind: part.kind, ...(part.name && { name: label }) })
    return label
  })
  if (!reading.text && !reading.links.length && !media.length) return
  return { text: reading.text, links: reading.links.map(link => link.href), media }
}
