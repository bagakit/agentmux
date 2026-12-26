import { createContext, useContext, useMemo } from 'react'
import type { ContextMessagePart, ContextMessagePresentation, ContextSource } from '@agentmux/core'
import { isStructuredContextMessage } from '@agentmux/client-ui/agent-markdown'
import { ConversationParts, createConversationReader, highlightConversationText, type RenderMention } from '@agentmux/client-ui/components/ConversationParts'
import { api } from '../../lib/api'
import { MessageResource } from './MessageAttachments'
import type { Message } from './inboxPages'
export { MessageMediaSession, MessageMediaScope, mediaRevision } from './MessageAttachments'

export const MatchTerm = createContext('')

export function MatchText({ text }: { text: string }) {
  return highlightConversationText(text, useContext(MatchTerm))
}

const openLink = (url: string) => api.ui.openExternal(url)
const readParts: ReturnType<typeof createConversationReader> = createConversationReader()

export function messageLinks(row: Message) {
  if (row.deleted || row.retained || row.truncated || row.kind === 'document' || (!row.parts?.length && isStructuredContextMessage(row))) return []
  return readParts(row.parts?.length ? row.parts : [{ kind: 'text', text: row.text }]).links
}

type MessageRef = { source: ContextSource; sequence: number }

export function projectedText(parts: readonly ContextMessagePart[]) {
  return readParts(parts).text
}

// Quotes are buttons. Keep the original reading offsets and approved
// mentions, but never mount links or media controls inside the quote.
export function quotedText(parts: readonly ContextMessagePart[], limit: number) {
  const reading = readParts(parts)
  const text = reading.text.slice(0, limit)
  const fragments: React.ReactNode[] = []
  let offset = 0
  for (const word of reading.words) {
    if (word.start >= text.length) break
    const style = 'style' in word.node && word.node.style
    if (!style || typeof style !== 'object' || !('role' in style) || style.role !== 'mention') continue
    if (word.start > offset) fragments.push(text.slice(offset, word.start))
    offset = word.start + word.text.length
    fragments.push(<span key={word.start} data-part-role="mention">{text.slice(word.start, offset)}</span>)
  }
  if (offset < text.length) fragments.push(text.slice(offset))
  return fragments
}

type Card = Extract<ContextMessagePresentation, { kind: 'card' }>

// Older hosts still provide semantic roles. Don't split compound blocks or
// turn the title of a disclosure into a standalone card heading.
function legacyCard(parts: ContextMessagePart[]): Card {
  let headerSize = 0
  const first = parts[0]
  const tone = first && 'text' in first && first.style?.role === 'title' && first.style.tone
  for (const [index, part] of parts.entries()) {
    if (!('text' in part) || part.disclosure || part.kind === 'text' && part.format === 'code') break
    const role = part.style?.role
    if (role === 'title' || headerSize && (role === 'subtitle' || role === 'tag')) headerSize = index + 1
    else if (!headerSize || part.text.trim()) break
  }
  return { kind: 'card', headerSize, ...(tone && { tone }) }
}

// Copy and display share this exact reading. Keep the independent plain
// projection cached by parts for search, quote and archive consumers.
export function useCardReading(parts: ContextMessagePart[] | undefined, card: Card | true | undefined): ReturnType<typeof readParts> | undefined {
  return useMemo(() => parts?.length && card ? readParts(parts, card === true ? legacyCard(parts) : card)
    : undefined, [parts, card])
}

export function MessageContent({ source, sequence, text, parts, cardReading, renderMention }: MessageRef & {
  renderMention?: RenderMention | undefined
  text: string; parts: ContextMessagePart[] | undefined; cardReading?: ReturnType<typeof useCardReading>
}) {
  const term = useContext(MatchTerm)
  const reading = useMemo(() => cardReading ?? readParts(parts?.length ? parts : [{ kind: 'text', text }]), [text, parts, cardReading])
  return <ConversationParts reading={reading} term={term} openLink={openLink} renderMention={renderMention} renderResource={(part, label, index) =>
    <MessageResource source={source} sequence={sequence} part={part} index={index}>{label}</MessageResource>
  } />
}
