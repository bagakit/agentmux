import type { ContextMessagePart, ContextMessagePresentation, ContextMessageStyle } from '@agentmux/core'
import type { readConversationMarkdown } from './agent-markdown.js'
import { conversationLinkTarget } from './link-url.js'
import { joinReading, type ReadingPiece, type ReadingText } from './markdown-reading.js'
import { terminalHttpLinkText, terminalUriTokens } from './terminal-path-link.js'

export type MessageResource = Extract<ContextMessagePart, { resourceId: string }>
type AuthoredLink = Extract<ContextMessagePart, { kind: 'link' }>
type TextPart = Extract<ContextMessagePart, { kind: 'text' }>
type FragmentText = { text: string; style?: ContextMessageStyle | undefined }
type Token = { link?: AuthoredLink | undefined; fragments: FragmentText[] }
export type MessageProse = { kind: 'prose'; tokens: Token[]; style: ContextMessageStyle | undefined }
export type MessageSection = {
  kind: 'section'; index: number; title: MessageSegment[]; body: MessageSegment[]; expanded: boolean
  firstPiece: number; afterPiece: number; firstLink: number; afterLink: number
}
type AttachmentLabel = { kind: 'attachment'; resource: MessageResource; text: string; index: number }
type MessageColumns = { kind: 'columns'; columns: { weight: number; body: MessageSegment[] }[] }
export type MessageCard = Extract<ContextMessagePresentation, { kind: 'card' }>
type Action = NonNullable<MessageCard['actions']>[number]
type MessageActions = { kind: 'actions'; items: { part: TextPart | AuthoredLink; appearance: Action['appearance'] }[] }
export type MessageSegment = Exclude<ContextMessagePart, MessageResource | { kind: 'columns' }> | MessageProse | MessageSection | MessageColumns | MessageActions | AttachmentLabel
export type ConversationReading = ReadingText & { links: AuthoredLink[]; segments: MessageSegment[]
  sectionPieces?: ReadingPiece[]; card?: { header: MessageSegment[]; tone: MessageCard['tone'] } }

export function messageAttachmentName(part: MessageResource) {
  return part.name?.split(/[\\/]/u).pop()?.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().replace(/^\.+/u, '') || part.kind
}

export function messageAttachmentLabel(part: MessageResource, name = messageAttachmentName) {
  return part.name ? name(part) : `[${part.kind}]`
}

export function visitProseLinks(text: string, visit: (href: string, index: number) => void, httpLinkText = terminalHttpLinkText) {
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

function readProse(parts: TextPart[], links: AuthoredLink[], pieces: ReadingPiece[], httpLinkText?: typeof terminalHttpLinkText): MessageProse {
  const text = parts.map(part => part.text).join('')
  const first = parts[0]?.style
  const style = first && parts.every(part => part.style?.role === first.role && part.style?.tone === first.tone &&
    part.style?.level === first.level && part.style?.align === first.align) ? first : undefined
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
  // A name can look like a URL. Keep the whole native mention together
  // while preserving offsets for adjacent ordinary links and search.
  const scan = parts.some(part => part.style?.mentionId)
    ? parts.map(part => part.style?.mentionId ? ' '.repeat(part.text.length) : part.text).join('') : text
  visitProseLinks(scan, (href, start) => {
    const link: AuthoredLink = { kind: 'link', text: href, href }
    links.push(link)
    take(start)
    take(start + href.length, link)
  }, httpLinkText)
  take(text.length)
  return { kind: 'prose', tokens, style }
}

function blockPart(part: ContextMessagePart | MessageSegment | undefined) {
  return part && (part.kind === 'columns' || part.kind === 'actions' || part.kind === 'section' || part.kind === 'table' ||
    'disclosure' in part && part.disclosure || part.kind === 'text' && (part.format === 'markdown' || part.format === 'code'))
}

export function readConversationParts(parts: readonly ContextMessagePart[], readMarkdown: typeof readConversationMarkdown,
  resourceLabel: (part: MessageResource) => string | undefined, httpLinkText?: typeof terminalHttpLinkText,
  card?: MessageCard): ConversationReading {
  const actions = card?.actions && new Map(card.actions.map(({ index, appearance }) => [index, appearance]))
  const links: AuthoredLink[] = []
  const pieces: ReadingPiece[] = []
  let hasSections = false
  function group(start: number, end: number, role?: 'heading' | 'details'): MessageSegment[] {
    const body: MessageSegment[] = []
    let prose: TextPart[] = []
    function flush() {
      if (!prose.length) return
      body.push(readProse(prose, links, pieces, httpLinkText))
      prose = []
    }
    for (let index = start; index < end; index++) {
      let part = parts[index]!
      if (part.kind === 'columns') {
        flush()
        const { sizes, weights } = part
        const columns = sizes.map((size, column) => {
          const from = index + 1
          index += size
          if (index >= end || !Number.isSafeInteger(size) || size < 1) throw new RangeError('Invalid message column')
          const previous = pieces.at(-1)
          const first = parts[from]!
          if (column && !(typeof previous === 'string' ? previous : previous?.text)?.endsWith('\n') &&
              !(first.kind === 'text' && first.text.startsWith('\n'))) pieces.push('\n')
          return { weight: weights?.[column] ?? 1, body: group(from, index + 1) }
        })
        body.push({kind:'columns', columns})
        continue
      }
      if (role !== 'heading' && 'disclosure' in part && part.disclosure) {
        flush()
        hasSections = true
        const { size, titleSize = 1, expanded } = part.disclosure
        const content = index + titleSize
        const after = content + size
        const title = group(index, content, 'heading')
        const firstPiece = pieces.length
        const firstLink = links.length
        const children = group(content, after, 'details')
        body.push({ kind:'section', index, title, expanded, body:children, firstPiece, afterPiece:pieces.length, firstLink, afterLink:links.length })
        index = after - 1
        continue
      }
      // Keep the structural separator in copy/search. A block already
      // starts its own line, so only additional authored breaks need rendering.
      if (part.kind === 'text' && !part.format && part.text.startsWith('\n') &&
          ((role === 'details' && index === start) || (index > 0 && index === card?.headerSize && part.style?.role !== 'divider') ||
           (!prose.length && blockPart(body.at(-1))) ||
           (part.text === '\n' && index + 1 < end && (blockPart(parts[index + 1]) || actions?.has(index + 1))))) {
        flush()
        pieces.push('\n')
        if (part.text.length === 1) continue
        part = { ...part, text:part.text.slice(1) }
      }
      if (part.kind === 'text' && !part.format && !part.style?.marks?.includes('code') &&
          part.style?.role !== 'action' && part.style?.role !== 'divider') {
        const previous = prose.at(-1)
        if (part.text.startsWith('\n') || (part.style?.align && previous?.style?.role === 'title' &&
            (part.style.role === 'subtitle' || part.style.role === 'note'))) flush()
        prose.push(part)
        if (part.text.endsWith('\n')) flush()
        continue
      }
      flush()
      if ('resourceId' in part) {
        const text = resourceLabel(part)
        if (text === undefined) continue
        const label: AttachmentLabel = { kind: 'attachment', resource: part, text, index }
        body.push(label)
        pieces.push({ node: label, text })
        continue
      }
      const appearance = actions?.get(index)
      if (appearance && 'text' in part && part.style?.role === 'action') {
        const previous = body.at(-1)
        if (previous?.kind === 'actions') previous.items.push({ part, appearance })
        else body.push({ kind: 'actions', items: [{ part, appearance }] })
      } else body.push(part)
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
  const header = card && group(0, card.headerSize)
  const segments = group(card?.headerSize ?? 0, parts.length)
  const reading: ConversationReading = { ...joinReading(pieces), links, segments }
  if (card && header) reading.card = { header, tone: card.tone }
  if (hasSections) reading.sectionPieces = pieces
  return reading
}
