import { createContext, useContext, useMemo } from 'react'
import type { ContextMessagePart, ContextSource, ContextSignal } from '@agentmux/core'
import { ConversationParts, createConversationReader, highlightConversationText } from '@agentmux/client-ui/components/AgentMarkdown'
import { api } from '../../lib/api'
import { terminalHttpLinkText } from '../../lib/terminal-http-link'
import { attachmentName, MessageResource } from './MessageAttachments'
import type { Message } from './inboxPages'
export { MessageMediaSession, MessageMediaScope, mediaRevision } from './MessageAttachments'

export const MatchTerm = createContext('')

export function MatchText({ text }: { text: string }) {
  return highlightConversationText(text, useContext(MatchTerm))
}

const openLink = (url: string) => api.ui.openExternal(url)
const readParts = createConversationReader(terminalHttpLinkText, attachmentName)

export function structured(event: ContextSignal) {
  return event.kind !== 'text' && !event.deleted && !event.retained && /^(?:\{\s*["}]|\[\s*["{\[])/u.test(event.text.trimStart())
}

export function messageLinks(row: Message) {
  if (row.deleted || row.retained || row.truncated || row.kind === 'document' || (!row.parts?.length && structured(row))) return []
  return readParts(row.parts?.length ? row.parts : [{ kind: 'text', text: row.text }]).links
}

type MessageRef = { source: ContextSource; sequence: number }

export function projectedText(parts: readonly ContextMessagePart[]) {
  return readParts(parts).text
}

export function MessageContent({ source, sequence, text, parts }: MessageRef & { text: string; parts: ContextMessagePart[] | undefined }) {
  const term = useContext(MatchTerm)
  const reading = useMemo(() => readParts(parts?.length ? parts : [{ kind: 'text', text }]), [text, parts])
  return <ConversationParts reading={reading} term={term} openLink={openLink} renderResource={part =>
    <MessageResource source={source} sequence={sequence} part={part}><MatchText text={attachmentName(part)} /></MessageResource>
  } />
}
