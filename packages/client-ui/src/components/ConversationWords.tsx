import { Fragment, type ReactNode } from 'react'
import type { ContextMessageStyle } from '@agentmux/core'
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

export function ConversationWords({ prose, highlighted, openLink }: {
  prose: MessageProse; highlighted: ReadonlyMap<object, ReactNode> | undefined; openLink(url: string): Promise<void>
}) {
  const tokens = prose.tokens.map(({ link, fragments }, index) => {
    const content = fragments.map((piece, position) => {
      const words = styledWords(highlighted?.get(piece) ?? piece.text, piece.style?.marks)
      return <Fragment key={position}>{prose.style ? words : withMessageRole(words, piece.style)}</Fragment>
    })
    return link ? <ConversationLink key={index} href={link.href} label={link.text} open={openLink}>{content}</ConversationLink>
      : <Fragment key={index}>{content}</Fragment>
  })
  return withMessageRole(tokens, prose.style)
}
