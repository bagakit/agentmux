import { Fragment, type ReactNode } from 'react'
import type { ContextMessagePart, ContextMessageStyle } from '@agentmux/core'
import type { MessageProse } from '../lib/conversation-reading.js'
import type { ReadingText } from '../lib/markdown-reading.js'
import { literalReadingMatches, readingQuery } from '../lib/reading-find.js'
import { ConversationLink } from './ConversationProse.js'

export function highlightWords({ text, words }: ReadingText, term: string) {
  if (!term) return
  const matches = literalReadingMatches(text, readingQuery(term))
  let match = matches.next().value
  if (!match) return
  const marked = new Map<object, ReactNode>()
  for (const word of words) {
    if (!word.text) continue
    const end = word.start + word.text.length
    while (match && match.offset + match.length <= word.start) match = matches.next().value
    if (!match) break
    if (match.offset >= end) continue
    const content: ReactNode[] = []
    let cursor = 0
    while (match && match.offset < end) {
      const from = Math.max(0, match.offset - word.start)
      const to = Math.min(word.text.length, match.offset + match.length - word.start)
      if (from > cursor) content.push(word.text.slice(cursor, from))
      content.push(<mark key={from}>{word.text.slice(from, to)}</mark>)
      cursor = to
      if (to === word.text.length) break
      match = matches.next().value
    }
    if (cursor < word.text.length) content.push(word.text.slice(cursor))
    marked.set(word.node, content)
  }
  return marked
}

export function highlightConversationText(text: string, term: string) {
  if (!term) return text
  const node = { text }
  return highlightWords({ text, words: [{ node, text, start: 0 }] }, term)?.get(node) ?? text
}

function emojiGlyph(text: string, style?: ContextMessageStyle) {
  if (style?.role === 'emoji' && style.glyph && !style.marks?.includes('code'))
    return <span role="img" aria-label={text} title={text}>{style.glyph}</span>
}

/** Preview text is inert. Only use native emoji when every run still
 * matches the saved excerpt, including separators and repeated labels. */
export function conversationPreviewText(text: string, parts?: readonly ContextMessagePart[]) {
  if (!parts?.some(part => part.kind === 'text' && part.style?.glyph)) return text
  const words: ReactNode[] = []
  let offset = 0
  for (const part of parts) {
    if (!('text' in part) || !text.startsWith(part.text,offset)) return text
    const glyph = part.kind === 'text' && !part.format && emojiGlyph(part.text,part.style)
    words.push(glyph ? <Fragment key={offset}>{glyph}</Fragment> : part.text)
    offset += part.text.length
  }
  return offset === text.length ? words : text
}

export function styledWords(content: ReactNode, marks: ContextMessageStyle['marks']) {
  if (marks?.includes('code')) content = <code className="md-code">{content}</code>
  if (marks?.includes('bold')) content = <strong>{content}</strong>
  if (marks?.includes('italic')) content = <em>{content}</em>
  if (marks?.includes('underline')) content = <u>{content}</u>
  if (marks?.includes('strike')) content = <s>{content}</s>
  return content
}

export function withMessageRole(content: ReactNode, style?: ContextMessageStyle, block = false) {
  const { role, tone, level, align } = style ?? {}
  if (!role && !tone && !align) return content
  const Element = block ? 'div' : 'span'
  return <Element data-part-role={role} data-part-tone={tone} data-part-align={align}
    role={role === 'title' ? 'heading' : role === 'divider' ? 'separator' : undefined}
    aria-level={role === 'title' ? level ?? 4 : undefined}>{content}</Element>
}

export type RenderMention = (senderId: string, label: string, children: ReactNode) => ReactNode

export function ConversationWords({ prose, highlighted, openLink, renderMention }: {
  renderMention?: RenderMention | undefined
  prose: MessageProse; highlighted: ReadonlyMap<object, ReactNode> | undefined; openLink(url: string): Promise<void>
}) {
  // Alignment belongs to the whole phrase even if its words have different
  // roles or the middle of a link changes emphasis.
  const first = !prose.style && prose.tokens[0]?.fragments[0]?.style?.align
  const align = first && prose.tokens.every(token => token.fragments.every(piece => piece.style?.align === first)) ? first : undefined
  const tokens = prose.tokens.map(({ link, fragments }, index) => {
    const content = fragments.map((piece, position) => {
      const hit = highlighted?.get(piece)
      const glyph = !link && !hit && emojiGlyph(piece.text,piece.style)
      const words = glyph || styledWords(hit ?? piece.text, piece.style?.marks)
      let style = piece.style
      if (align && style) {
        const { align: _, ...inline } = style
        style = inline
      }
      const mention = !link && style?.role === 'mention' && style.mentionId
      const content = mention && renderMention ? renderMention(mention,piece.text,words) : words
      return <Fragment key={position}>{prose.style ? content : withMessageRole(content, style)}</Fragment>
    })
    return link ? <ConversationLink key={index} href={link.href} label={link.text} open={openLink}>{content}</ConversationLink>
      : <Fragment key={index}>{content}</Fragment>
  })
  return withMessageRole(tokens, align ? { align } : prose.style)
}
