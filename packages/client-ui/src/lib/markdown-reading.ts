import type { BlockNode, HtmlTableRow, InlineNode, MarkdownAlertType } from './agent-markdown.js'
import { conversationLinkTarget } from './link-url.js'

export type ReadingWord = { node: object; start: number; text: string }
export type ReadingText = { text: string; words: ReadingWord[] }
export type ReadingPiece = string | { node: object; text: string } | ReadingText
export type MessageLink = { href: string; text: string }

export function joinReading(pieces: ReadingPiece[]): ReadingText {
  let offset = 0
  const words: ReadingWord[] = []
  const text = pieces.map(piece => {
    if (typeof piece === 'string') {
      offset += piece.length
      return piece
    }
    if ('words' in piece) {
      for (const word of piece.words) words.push({ ...word, start: offset + word.start })
    } else words.push({ ...piece, start: offset })
    offset += piece.text.length
    return piece.text
  }).join('')
  return { text, words }
}

export function htmlTableSections({ rows }: Extract<BlockNode, { kind: 'html-table' }>) {
  const head: HtmlTableRow[] = [], body: HtmlTableRow[] = []
  for (const row of rows) (row.head ? head : body).push(row)
  return { head, body }
}

export const markdownAlertLabels: Record<MarkdownAlertType, string> = {
  note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution'
}

type ReadingOptions = {
  inputMode: boolean
  textPieces(text: string, code: boolean): (string | null)[]
  isObjectLink(node: Extract<InlineNode, { kind: 'link' }>): boolean
  isDiagram(language: string | null): boolean
}

export function readMarkdownBlocks(blocks: BlockNode[] | null, content: string,
  options: ReadingOptions | { links: MessageLink[]; words: ReadingWord[] }): string[] {
  const capture = 'words' in options ? options : undefined
  const host = 'textPieces' in options ? options : undefined
  type Piece = string | null | { node: InlineNode; text: string }
  let offset = 0
  function blockText(text: string, node?: BlockNode) {
    if (capture && node) capture.words.push({ node, text, start: offset })
    offset += text.length + 1
    return text
  }
  function inline(nodes: InlineNode[], inLink = false): Piece[] {
    return nodes.flatMap<Piece>(node => {
      if (capture && !('children' in node) && node.kind !== 'break') {
        const text = node.kind === 'image' ? node.alt || node.href : node.kind === 'math' ? node.source :
          node.kind === 'footnote-reference' ? String(node.number) : node.text
        return [{ node, text }]
      }
      if (node.kind === 'text' || node.kind === 'code') {
        return host && !inLink ? host.textPieces(node.text, node.kind === 'code') : [node.text]
      }
      if (node.kind === 'math' || node.kind === 'image' || node.kind === 'break') return [null]
      if (node.kind === 'footnote-reference') return [String(node.number)]
      if (node.kind === 'link') {
        if (inLink) return inline(node.children, true)
        if (host?.isObjectLink(node)) return [null]
        const label = inline(node.children, true)
        if (capture && conversationLinkTarget(node.href)) {
          const text = label.map(piece => piece === null ? '\n' : typeof piece === 'string' ? piece : piece.text).join('')
          capture.links.push({ href: node.href, text: text || node.href })
        }
        return label
      }
      return inline(node.children, inLink)
    })
  }
  function segments(pieces: Piece[]): string[] {
    const result: string[] = []
    let text = ''
    for (const piece of pieces) {
      if (piece === null) { if (text) result.push(blockText(text)); text = '' }
      else if (typeof piece === 'string') text += piece
      else {
        capture?.words.push({ ...piece, start: offset + text.length })
        text += piece.text
      }
    }
    if (text) result.push(blockText(text))
    return result
  }
  function project(nodes: BlockNode[]): string[] {
    return nodes.flatMap(node => {
      if (node.kind === 'paragraph' || node.kind === 'heading') return segments([
        ...(node.kind === 'heading' && host?.inputMode && node.sourceMarker ? [node.sourceMarker + (node.children.length ? ' ' : '')] : []),
        ...inline(node.children)
      ])
      if (node.kind === 'math') return capture ? [blockText(node.source, node)] : []
      if (node.kind === 'code') return host?.isDiagram(node.language) ? [] : [blockText(node.text, node)]
      if (node.kind === 'quote' || node.kind === 'container') return project(node.children)
      if (node.kind === 'alert') return [blockText(markdownAlertLabels[node.alert], node), ...project(node.children)]
      if (node.kind === 'details') return [
        ...(capture ? segments(inline(node.summary)) : []),
        ...(node.open ? project(node.children) : [])
      ]
      if (node.kind === 'html-table') {
        const { head, body } = htmlTableSections(node)
        const caption = node.caption ? segments(inline(node.caption)) : []
        return [...caption, ...[...head, ...body].flatMap(row => row.cells.flatMap(cell => project(cell.children)))]
      }
      if (node.kind === 'list') return node.items.flatMap(project)
      if (node.kind === 'table') return [node.header, ...node.rows].flatMap(row => row.flatMap(cell => segments(inline(cell))))
      if (node.kind === 'footnotes') return node.items.flatMap(note => project(note.children))
      return []
    })
  }
  return blocks?.length ? project(blocks) : segments(host?.textPieces(content, false) ?? [content])
}
