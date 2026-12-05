import type { JSONContent } from '@tiptap/core'
import { parseHttpLinkUrl } from '@agentmux/client-ui/link-url'
import { looksLikeMarkdown } from '@agentmux/client-ui/agent-markdown'
import { noteBlocksFromMessageMarkdown } from '@agentmux/client-ui/note/note-document'
import { recallCardSourceHref, recallOriginInCard } from '@agentmux/core/notebook-observation'
import { recallSourceTitle } from './recall-card-source'

// GFM can autolink the URL inside escaped Markdown. Only the visible address
// itself can be recovered without losing a user-supplied label or destination.
function literalText(body: JSONContent): string | undefined {
  if (body.type === 'noteRawBlock' && body.attrs?.format === 'markdown') return body.attrs.source
  if (body.type !== 'paragraph' || !body.content) return
  for (const part of body.content) {
    if (part.type !== 'text') return
    for (const mark of part.marks ?? []) {
      if (mark.type === 'noteWikiLiteral') continue
      if (mark.type !== 'link' || mark.attrs?.title || mark.attrs?.href !== part.text || !parseHttpLinkUrl(part.text ?? '')) return
    }
  }
  return body.content.map(part => part.text).join('')
}

/** Call only for the single body of a verified message card. Never parse native Note markup twice. */
export function recallMessageMarkdown(body: JSONContent) {
  if (body.attrs?.blockId) return null
  const source = literalText(body)
  if (typeof source !== 'string' || !source || !looksLikeMarkdown(source)) return null
  const blocks = noteBlocksFromMessageMarkdown(source)
  if (blocks?.length === 1 && literalText(blocks[0]!) === source) return null
  return blocks && { content: { type: 'doc', content: blocks }, firstLine: source.split('\n', 1)[0]!.trim() }
}

/** Early automatic titles copied the first line with its Markdown delimiters. */
export function repeatsRecallLine(title: string, line: string) {
  return title === line || looksLikeMarkdown(title) && recallSourceTitle(title) === line
}

/** Daily and embedded Notes keep the real card and source. Only the reader sees the expanded body. */
export function recallReadingDocument(doc: JSONContent): JSONContent {
  if (!doc.content?.some(block => block.type === 'noteCard')) return doc
  return { ...doc, content: doc.content.map(card => {
    if (card.type !== 'noteCard' || !card.content || card.content.length < 3) return card
    const [title, body] = card.content, source = card.content.at(-1)
    if (title?.type !== 'heading' || !body || !source || !recallCardSourceHref(source)) return card
    const origin = recallOriginInCard(card)
    if (!origin) return card
    const reading = card.content.length === 3 ? recallMessageMarkdown(body) : null
    const line = reading?.firstLine ?? (body.type === 'heading' ? body.content?.map(part => part.text).join('') : undefined)
    const repeated = !title.attrs?.blockId && title.content?.every(part => part.type === 'text' && !part.marks?.length) &&
      line && repeatsRecallLine(origin.card.title, line)
    if (!reading && !repeated) return card
    const blocks = reading?.content.content ?? card.content.slice(1, -1)
    return { ...card, content: repeated ? [...blocks, source] : [title, ...blocks, source] }
  }) }
}
