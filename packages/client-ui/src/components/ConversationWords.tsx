import { Fragment, type ReactNode } from 'react'
import type { ContextMessagePart, ContextMessageStyle } from '@agentmux/core'
import { literalReadingMatches, readingQuery } from '../lib/reading-find.js'
import { terminalUriTokens } from '../lib/terminal-path-link.js'
import { ConversationLink, conversationLinkTarget } from './ConversationProse.js'

type TextPart = Extract<ContextMessagePart, { kind: 'text' }>
type Link = Extract<ContextMessagePart, { kind: 'link' }>
type FragmentText = { text: string; style?: ContextMessageStyle | undefined }
type Token = { link?: Link | undefined; fragments: FragmentText[] }
export type ReadingWord = { node: object; start: number; text: string }
export type ReadingText = { text: string; words: ReadingWord[] }
export type ReadingPiece = string | { node: object; text: string } | ReadingText
export type MessageProse = { kind: 'prose'; tokens: Token[]; style: ContextMessageStyle | undefined }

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

export function readProse(parts: TextPart[], httpLinkText: (token: string) => string | null, links: Link[], pieces: ReadingPiece[]): MessageProse {
  const text = parts.map(part => part.text).join('')
  const first = parts[0]?.style
  const style = first && parts.every(part => part.style?.role === first.role && part.style?.tone === first.tone) ? first : undefined
  const tokens: Token[] = []
  let index = 0, start = 0, cursor = 0
  function take(end: number, link?: Link) {
    if (end <= cursor) return
    const fragments: FragmentText[] = []
    while (cursor < end) {
      const part = parts[index]!
      const next = start + part.text.length
      const value = text.slice(cursor, Math.min(next, end))
      const node = { text: value, style: part.style }
      fragments.push(node)
      pieces.push({ node, text: value })
      cursor += value.length
      if (cursor === next) {
        start = next
        index++
      }
    }
    tokens.push({ link, fragments })
  }
  if (/https?:\/\//iu.test(text)) {
    const scanText = text.replace(/[\u3000-\u303f\uff00-\uffef]/gu, character =>
      /[\s、。，；：！？（）「」『』《》〈〉【】〔〕｡｢｣､]/u.test(character) ? ' ' : '~')
    for (const token of terminalUriTokens(scanText)) {
      const boundary = httpLinkText(token.text)
      if (!boundary) continue
      const href = text.slice(token.index, token.index + boundary.length)
      if (!conversationLinkTarget(href)) continue
      const link: Link = { kind: 'link', text: href, href }
      links.push(link)
      take(token.index)
      take(token.index + href.length, link)
    }
  }
  take(text.length)
  return { kind: 'prose', tokens, style }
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
  const { role, tone } = style ?? {}
  if (!role && !tone) return content
  const Element = block ? 'div' : 'span'
  return <Element data-part-role={role} data-part-tone={tone}
    role={role === 'title' ? 'heading' : role === 'divider' ? 'separator' : undefined}
    aria-level={role === 'title' ? 4 : undefined}>{content}</Element>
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
