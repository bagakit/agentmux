import type { AgentSessionHistoryContentPart } from '@agentmux/core'
import { parseAgentMarkdown, type BlockNode, type InlineNode } from './agent-markdown.js'
import { classifyMarkdownLinkHref, splitMarkdownFileReferences, type MarkdownFileReference } from './markdown-file-reference.js'

// Candidate only. The host checks the original resource and format before a read.
export function isConversationBitmap(path: string): boolean {
  return /\.(?:png|jpe?g|webp|gif|avif|bmp|ico)$/iu.test(path)
}

export type ConversationFile = { reference: MarkdownFileReference; name: string; source: 'markdown' | 'record'; kind: 'image' | 'document' | 'file' }

export { completedNativeReply } from '@agentmux/core/conversation'

/** An index of explicit references in this reply, not a claim that the Agent created a file.
 * No filesystem IO: the original host confirms existence and opens the exact destination. */
export function conversationFiles(parts: readonly AgentSessionHistoryContentPart[], workspaceRoot: string, homeDir = ''): ConversationFile[] {
  const files: ConversationFile[] = []
  const seen = new Set<string>()
  function add(reference: MarkdownFileReference | null, source: ConversationFile['source'] = 'markdown'): void {
    if (!reference) return
    const key = JSON.stringify([reference.path, reference.line ?? null, reference.column ?? null])
    if (seen.has(key)) return
    seen.add(key)
    const name = reference.path.split('/').at(-1) ?? reference.path
    const kind = isConversationBitmap(name) || /\.svg$/iu.test(name) ? 'image'
      : /\.(?:pdf|md|txt|docx?|csv|xlsx?|pptx?)$/iu.test(name) ? 'document' : 'file'
    files.push({ reference, name, source, kind })
  }
  function inline(nodes: readonly InlineNode[]): void {
    for (const node of nodes) {
      if (node.kind === 'link' || node.kind === 'image') add(classifyMarkdownLinkHref(node.href, workspaceRoot, homeDir))
      // Inline code declares a literal path; ordinary prose, quoted examples and code blocks do not.
      else if (node.kind === 'code') for (const segment of splitMarkdownFileReferences(node.text, workspaceRoot, homeDir)) {
        if (segment.kind === 'file') add(segment.reference)
      }
      else if (node.kind === 'strong' || node.kind === 'emphasis' || node.kind === 'html-mark') inline(node.children)
    }
  }
  function blocks(nodes: readonly BlockNode[]): void {
    for (const node of nodes) {
      if (node.kind === 'paragraph' || node.kind === 'heading') inline(node.children)
      else if (node.kind === 'list') for (const item of node.items) blocks(item)
      // Alerts, details and alignment are the author's own reply; quotes stay quoted examples.
      else if (node.kind === 'container' || node.kind === 'alert' || node.kind === 'details') blocks(node.children)
      else if (node.kind === 'html-table') for (const row of node.rows) for (const cell of row.cells) blocks(cell.children)
      else if (node.kind === 'table') {
        for (const cell of node.header) inline(cell)
        for (const row of node.rows) for (const cell of row) inline(cell)
      }
    }
  }
  for (const part of parts) {
    if (part.kind === 'text') blocks(parseAgentMarkdown(part.text))
    else if (part.kind === 'resource' && (part.resourceType === 'file' || part.resourceType === 'image')) {
      add(classifyMarkdownLinkHref(part.reference, workspaceRoot, homeDir), 'record')
    }
  }
  return files
}
