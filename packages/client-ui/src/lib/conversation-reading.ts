import type { ContextMessagePart, ContextMessageStyle } from '@agentmux/core'
import type { readConversationMarkdown } from './agent-markdown.js'
import { conversationLinkTarget } from './link-url.js'
import { joinReading, type ReadingPiece, type ReadingText } from './markdown-reading.js'
import { terminalUriTokens } from './terminal-path-link.js'

export type MessageResource = Extract<ContextMessagePart, { resourceId: string }>
type AuthoredLink = Extract<ContextMessagePart, { kind: 'link' }>
type TextPart = Extract<ContextMessagePart, { kind: 'text' }>
type FragmentText = { text: string; style?: ContextMessageStyle | undefined }
type Token = { link?: AuthoredLink | undefined; fragments: FragmentText[] }
export type MessageProse = { kind: 'prose'; tokens: Token[]; style: ContextMessageStyle | undefined }
export type MessageSection = {
  kind: 'section'; title: MessageSegment[]; body: MessageSegment[]; expanded: boolean
  firstPiece: number; afterPiece: number; firstLink: number; afterLink: number
}
type AttachmentLabel = { kind: 'attachment'; resource: MessageResource; text: string }
export type MessageSegment = Exclude<ContextMessagePart, MessageResource> | MessageProse | MessageSection | AttachmentLabel
export type ConversationReading = ReadingText & { links: AuthoredLink[]; segments: MessageSegment[]; sectionPieces?: ReadingPiece[] }

export function messageAttachmentName(part: MessageResource) {
  return part.name?.split(/[\\/]/u).pop()?.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().replace(/^\.+/u, '') || part.kind
}

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u

export function proseHttpLinkText(token: string) {
  const address = /^(https?:\/\/)([^/?#]+)(.*)$/iu.exec(token)
  if (!address) return null
  const [, scheme = '', host = '', suffix = ''] = address
  let end = token.length
  const prose = suffix.search(cjk)
  if (prose === 1) return null
  if (prose > 1) end = scheme.length + host.length + prose
  if (!suffix) {
    const boundary = host.search(cjk)
    if (boundary > 0 && /^[a-zA-Z0-9.-]+\.[a-zA-Z]+$/u.test(host.slice(0, boundary))) end = scheme.length + boundary
  }
  while (end && /[.,;!]/u.test(token[end - 1]!)) end--
  for (const [open, close] of [['(', ')'], ['[', ']'], ['{', '}']] as const) {
    if (token[end - 1] !== close) continue
    let balance = 0
    for (let index = 0; index < end; index++) {
      if (token[index] === open) balance++
      if (token[index] === close) balance--
    }
    while (balance < 0 && token[end - 1] === close) { end--; balance++ }
  }
  return token.slice(0, end)
}

export function visitProseLinks(text: string, httpLinkText: (token: string) => string | null,
  visit: (href: string, index: number) => void) {
  if (!/https?:\/\//iu.test(text)) return
  const scanText = text.replace(/[\u3000-\u303f\uff00-\uffef]/gu, character =>
    /[\s、。，；：！？（）「」『』《》〈〉【】〔〕｡｢｣､]/u.test(character) ? ' ' : '~')
  for (const token of terminalUriTokens(scanText)) {
    const boundary = httpLinkText(token.text)
    if (!boundary) continue
    const href = text.slice(token.index, token.index + boundary.length)
    if (conversationLinkTarget(href)) visit(href, token.index)
  }
}

function readProse(parts: TextPart[], httpLinkText: (token: string) => string | null, links: AuthoredLink[], pieces: ReadingPiece[]): MessageProse {
  const text = parts.map(part => part.text).join('')
  const first = parts[0]?.style
  const style = first && parts.every(part => part.style?.role === first.role && part.style?.tone === first.tone) ? first : undefined
  const tokens: Token[] = []
  let index = 0, start = 0, cursor = 0
  function take(end: number, link?: AuthoredLink) {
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
  visitProseLinks(text, httpLinkText, (href, start) => {
    const link: AuthoredLink = { kind: 'link', text: href, href }
    links.push(link)
    take(start)
    take(start + href.length, link)
  })
  take(text.length)
  return { kind: 'prose', tokens, style }
}

export function readConversationParts(parts: readonly ContextMessagePart[], readMarkdown: typeof readConversationMarkdown,
  httpLinkText: (token: string) => string | null, resourceLabel: (part: MessageResource) => string | undefined): ConversationReading {
  const links: AuthoredLink[] = []
  const pieces: ReadingPiece[] = []
  let hasSections = false
  function group(start: number, end: number, heading = false): MessageSegment[] {
    const body: MessageSegment[] = []
    let prose: TextPart[] = []
    function flush() {
      if (!prose.length) return
      body.push(readProse(prose, httpLinkText, links, pieces))
      prose = []
    }
    for (let index = start; index < end; index++) {
      const part = parts[index]!
      if (!heading && 'disclosure' in part && part.disclosure) {
        flush()
        hasSections = true
        const { size, titleSize = 1, expanded } = part.disclosure
        const content = index + titleSize
        const after = content + size
        const title = group(index, content, true)
        const firstPiece = pieces.length
        const firstLink = links.length
        const children = group(content, after)
        body.push({ kind:'section', title, expanded, body:children, firstPiece, afterPiece:pieces.length, firstLink, afterLink:links.length })
        index = after - 1
        continue
      }
      if (part.kind === 'text' && !part.format && part.text === '\n' &&
          (parts[index - 1]?.kind === 'table' || parts[index + 1]?.kind === 'table')) {
        flush()
        pieces.push(part.text)
        continue
      }
      if (part.kind === 'text' && !part.format && !part.style?.marks?.includes('code') &&
          part.style?.role !== 'action' && part.style?.role !== 'divider') {
        if (part.text.startsWith('\n')) flush()
        prose.push(part)
        if (part.text.endsWith('\n')) flush()
        continue
      }
      flush()
      if ('resourceId' in part) {
        const text = resourceLabel(part)
        if (text === undefined) continue
        const label: AttachmentLabel = { kind: 'attachment', resource: part, text }
        body.push(label)
        pieces.push({ node: label, text })
        continue
      }
      body.push(part)
      if (part.kind === 'table' || part.kind === 'text' && part.format === 'markdown') {
        const reading = readMarkdown(part)
        pieces.push(reading)
        for (const link of reading.links) links.push({ kind: 'link', ...link })
      } else if (part.kind === 'link') {
        pieces.push({ node: part, text: part.text || part.href })
        if (conversationLinkTarget(part.href)) links.push(part)
      } else pieces.push({ node: part, text: part.text })
    }
    flush()
    return body
  }
  const segments = group(0, parts.length)
  const reading: ConversationReading = { ...joinReading(pieces), links, segments }
  if (hasSections) reading.sectionPieces = pieces
  return reading
}
