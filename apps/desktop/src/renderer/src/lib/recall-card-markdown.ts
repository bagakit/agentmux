import type { JSONContent } from '@tiptap/core'
import { parseHttpLinkUrl } from '@agentmux/client-ui/link-url'
import { noteBlocksFromMessageMarkdown } from '@agentmux/client-ui/note/note-document'
import { noteContentSchema } from '@agentmux/client-ui/note/note-content-schema'
import { noteSemanticText } from '@agentmux/client-ui/note/note-wikilinks'
import { recallCardBlocks, recallCardHref, recallCardSourceHref, recallOriginInCard, type RecallCard } from '@agentmux/core/notebook-observation'

type Origin = NonNullable<ReturnType<typeof recallOriginInCard<JSONContent>>>

function openingLine(first: JSONContent | undefined) {
  return first ? noteSemanticText(noteContentSchema.nodeFromJSON(first), '\n').split('\n', 1)[0]!.trim() : ''
}

/** Automatic titles and comparisons use the same Note grammar as the message body. */
export function recallSourceTitle(text: string) {
  const line = text.split(/\r?\n/u).map(value => value.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim()).find(Boolean)
  return line && (openingLine(noteBlocksFromMessageMarkdown(line)?.[0]) || line)
}

// GFM can autolink the URL inside escaped Markdown. Only the visible address
// itself can be recovered without losing a user-supplied label or destination.
function literalText(body: JSONContent): string | undefined {
  if (body.attrs?.blockId) return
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

// Capture and reading have one parser. A bare URL already represented by
// its native link must not offer a conversion that recreates the same block.
function messageMarkdown(body: JSONContent) {
  const source = literalText(body)
  if (!source) return
  const blocks = noteBlocksFromMessageMarkdown(source)
  if (!blocks || blocks.length === 1 && literalText(blocks[0]!) === source) return
  return { type: 'doc', content: blocks }
}

export function recallBodyReading({ card, body }: Origin) {
  const first = body?.[0]
  const preview = first && body?.length === 1 ? messageMarkdown(first) : undefined
  const line = openingLine(preview?.content[0] ?? first)
  const repeated = !!line && (card.title === line || !!preview && card.title === openingLine(first) ||
    recallSourceTitle(card.title) === line)
  return { preview, line, repeated }
}

/** Keep the original occurrence and order. The source paragraph may have moved. */
export function recallCardReading(block: JSONContent, mode: 'editor' | 'projected' = 'editor') {
  const children = block.content
  if (!children?.length) return
  const quote = block.type === 'blockquote'
  if (quote && (!block.attrs?.blockId || !children[0]?.attrs?.blockId)) return
  const origin = quote ? recallCardBlocks(block).find(item => item.legacyContainerId === block.attrs?.blockId)
    : recallOriginInCard(block)
  if (!origin) return
  const heading = !quote && children[0]?.type === 'heading' ? children[0] : undefined
  const sourceIndex = quote ? 0 : children.findIndex(child => recallCardSourceHref(child))
  // The read-only document is already expanded. Its editor only needs the source action.
  const { preview, repeated } = mode === 'projected' ? { preview: undefined, repeated: false } : recallBodyReading(origin)
  const hideTitle = repeated && !!heading && !heading.attrs?.blockId &&
    heading.content?.every(part => part.type === 'text' && !part.marks?.length)
  return { origin, sourceIndex, heading, hideTitle, preview, bodyIndex: preview ? children.indexOf(origin.body![0]!) : -1 }
}

// Saved Note nodes are immutable. A new wrapper or a change to another
// paragraph should not reparse every message in a Daily.
const readingBlocks = new WeakMap<JSONContent, JSONContent>()
function readingBlock(block: JSONContent) {
  if (block.type !== 'noteCard' && block.type !== 'blockquote') return block
  const held = readingBlocks.get(block)
  if (held) return held
  const reading = recallCardReading(block)
  const result = reading?.preview || reading?.hideTitle ? { ...block, content: block.content!.flatMap((child, index) => {
    if (index === 0 && reading.hideTitle) return []
    return index === reading.bodyIndex ? reading.preview!.content : [child]
  }) } : block
  readingBlocks.set(block, result)
  return result
}

export function recallReadingDocument(doc: JSONContent): JSONContent {
  if (!doc.content?.some(block => block.type === 'noteCard' || block.type === 'blockquote')) return doc
  return { ...doc, content: doc.content.map(readingBlock) }
}

/** Resolve an activation against the original document, never its folded heading. */
export function originalRecallCard(doc: JSONContent, blockId: string, displayed: RecallCard) {
  const original = recallCardBlocks(doc).find(item => item.blockId === blockId)
  return original && recallCardHref(original.card) === recallCardHref(displayed) ? original.card : undefined
}
