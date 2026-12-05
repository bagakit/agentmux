import type { PhrasingContent } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

/** Shared body-read budget for one project Markdown outline or knowledge search candidate. */
export const PROJECT_SECTION_MAX_BYTES = 128 * 1024

const parser = unified().use(remarkParse)

export type ProjectMarkdownSection = { heading: string; start: number; end: number; line: number }

function title(node: PhrasingContent): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value
  if (node.type === 'image' || node.type === 'imageReference') return node.alt ?? ''
  if (node.type === 'break') return ' '
  return 'children' in node ? node.children.map(title).join('') : ''
}

/** Top-level Markdown sections. Half-open offsets refer to the original string, including its EOL format. */
export function projectMarkdownSections(content: string): ProjectMarkdownSection[] {
  const bom = content.startsWith('\uFEFF') ? 1 : 0
  const sections: ProjectMarkdownSection[] = []
  const open: { depth: number; section: ProjectMarkdownSection }[] = []
  for (const node of parser.parse(content.slice(bom)).children) {
    if (node.type !== 'heading' || node.position?.start.offset === undefined) continue
    const start = node.position.start.offset + bom
    while (open.length && open[open.length - 1]!.depth >= node.depth) open.pop()!.section.end = start
    const heading = node.children.map(title).join('').replace(/\s+/gu, ' ').trim()
    if (!heading) continue
    const section = { heading, start, end: content.length, line: node.position.start.line }
    sections.push(section)
    open.push({ depth: node.depth, section })
  }
  return sections
}
