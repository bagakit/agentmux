import type { Link, Root, RootContent } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkMath from 'remark-math'
import { unified } from 'unified'

export const markdownSourceGrammar = unified().use(remarkParse).use(remarkGfm).freeze()

export function parseMarkdownSource(source: string): Root {
  return markdownSourceGrammar.parse(source)
}

const bareLinkProsePunctuation = /[、。…，；：！？（）「」『』《》〈〉【】〔〕“”‘’]/u

/** Remark uses Link for both bare and authored URLs. Only bare source spelling owns a prose boundary. */
export function splitBareMarkdownLink(node: Link, source: string, offset = 0) {
  const child = node.children[0]
  if (node.children.length !== 1 || child?.type !== 'text') return null
  const label = child.value
  const boundary = label.search(bareLinkProsePunctuation)
  if (boundary <= 0) return null
  const www = /^www\./iu.test(label) && node.url === `http://${label}`
  if (!www && (!/^https?:\/\//iu.test(label) || node.url !== label)) return null
  const start = node.position?.start.offset, end = node.position?.end.offset
  if (start === undefined || end === undefined || source.slice(start + offset, end + offset) !== label) return null
  const address = label.slice(0, boundary)
  return { address, href: www ? `http://${address}` : address, prose: label.slice(boundary) }
}

export const markdownReadingGrammar = markdownSourceGrammar().use(remarkMath).freeze()

const cardId = /^[\p{L}\p{N}][\p{L}\p{N}_.-]*$/u
export const isMarkdownCardId = (id: unknown): id is string => typeof id === 'string' && cardId.test(id)

export function markdownCardMarker(line: string): string | null {
  const id = /^:::card\{#([^}]+)\}$/u.exec(line)?.[1]
  return isMarkdownCardId(id) ? id : null
}

/** Find pairs only after Markdown has identified literal code, HTML and nested content. */
export function markdownCardGroups(source: string, nodes: readonly RootContent[]) {
  const groups: { id: string; start: number; end: number }[] = []
  const counts = new Map<string, number>()
  let opening: { id: string; start: number } | undefined
  let depth = 0, nested = false
  for (const [index, node] of nodes.entries()) {
    if (node.type !== 'paragraph') continue
    const marker = source.slice(node.position?.start.offset, node.position?.end.offset).trimEnd()
    const id = markdownCardMarker(marker)
    if (id) {
      if (depth++ === 0) { opening = { id, start: index }; nested = false }
      else nested = true
    } else if (marker === ':::' && depth > 0 && --depth === 0 && opening && !nested) {
      groups.push({ ...opening, end: index })
      counts.set(opening.id, (counts.get(opening.id) ?? 0) + 1)
    }
  }
  return { groups: groups.filter(({ id }) => counts.get(id) === 1), duplicateIds: [...counts].filter(([, count]) => count > 1).map(([id]) => id) }
}
