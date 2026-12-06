import { parseAgentMarkdown, type BlockNode, type InlineNode } from './agent-markdown.js'

function inline(nodes: readonly InlineNode[]): string {
  return nodes.map(node => 'children' in node ? inline(node.children) : 'text' in node ? node.text
    : node.kind === 'image' ? node.alt : node.kind === 'break' ? ' ' : '').join('')
}

function text(block: BlockNode): string {
  switch (block.kind) {
    case 'heading': case 'paragraph': return inline(block.children)
    case 'code': case 'math': return block.text
    case 'quote': return first(block.children)
    case 'list': return first(block.items[0] ?? [])
    case 'table': return block.header.map(inline).join(' · ')
    case 'container': case 'alert': return first(block.children)
    case 'details': return inline(block.summary) || first(block.children)
    case 'html-table': for (const row of block.rows) for (const cell of row.cells) { const value = first(cell.children); if (value) return value }
      return ''
    case 'footnotes': case 'rule': return ''
  }
}

function first(blocks: readonly BlockNode[]): string {
  for (const block of blocks) { const value = text(block).trim(); if (value) return value }
  return ''
}

/** Disposable reading summary, never a message body or association key. Parse only a small prefix. */
export function conversationReplyPreview(source: string): string {
  return first(parseAgentMarkdown(source.slice(0, 2048))).replace(/\s+/gu, ' ').trim()
}

/** A report often starts with a heading followed by its first finding. */
export function conversationReportPreview(source: string): string {
  const blocks = parseAgentMarkdown(source.slice(0, 2048))
  const lead = blocks[0]
  const titled = lead?.kind === 'heading' ||
    lead?.kind === 'paragraph' && lead.children.length === 1 && lead.children[0]?.kind === 'strong'
  const preview = titled ? [text(lead), first(blocks.slice(1))].filter(Boolean).join(' · ') : first(blocks)
  return preview.replace(/\s+/gu, ' ').trim()
}
