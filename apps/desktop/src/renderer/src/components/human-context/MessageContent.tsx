import { createContext, useContext, useMemo } from 'react'
import type { ContextMessagePart, ContextSource } from '@agentmux/core'
import { isStructuredContextMessage } from '@agentmux/client-ui/agent-markdown'
import { ConversationParts, createConversationReader, highlightConversationText } from '@agentmux/client-ui/components/ConversationParts'
import { api } from '../../lib/api'
import { MessageResource } from './MessageAttachments'
import type { Message } from './inboxPages'
export { MessageMediaSession, MessageMediaScope, mediaRevision } from './MessageAttachments'

export const MatchTerm = createContext('')

export function MatchText({ text }: { text: string }) {
  return highlightConversationText(text, useContext(MatchTerm))
}

const openLink = (url: string) => api.ui.openExternal(url)
const readParts = createConversationReader()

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

export function MessageContent({ source, sequence, text, parts }: MessageRef & { text: string; parts: ContextMessagePart[] | undefined }) {
  const term = useContext(MatchTerm)
  const reading = useMemo(() => readParts(parts?.length ? parts : [{ kind: 'text', text }]), [text, parts])
  return <ConversationParts reading={reading} term={term} openLink={openLink} renderResource={(part, label) =>
    <MessageResource source={source} sequence={sequence} part={part}>{label}</MessageResource>
  } />
}
