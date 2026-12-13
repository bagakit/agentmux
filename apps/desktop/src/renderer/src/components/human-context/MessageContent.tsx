import { createContext, useContext } from 'react'
import type { ContextMessagePart, ContextSource, ContextSignal } from '@agentmux/core'
import { ConversationLink, conversationLinkTarget } from '@agentmux/client-ui/components/ConversationMessageCard'
import { ConversationFormattedText, readConversationMarkdown } from '@agentmux/client-ui/components/AgentMarkdown'
import { terminalUriTokens } from '@agentmux/client-ui/terminal-path-link'
import { api } from '../../lib/api'
import { terminalHttpLinkText } from '../../lib/terminal-http-link'
import { attachmentName, MessageResource } from './MessageAttachments'
import type { Message } from './inboxPages'
export { MessageMediaSession, MessageMediaScope, mediaRevision } from './MessageAttachments'

// Highlight text nodes after tokenization, without changing link targets,
// attachment labels, or the original message used for copying.
export const MatchTerm = createContext('')

export function MatchText({ text }: { text: string }) {
  const term = useContext(MatchTerm)
  if (!term) return text
  const at = text.toLowerCase().indexOf(term)
  if (at < 0) return text
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + term.length)}</mark>{text.slice(at + term.length)}</>
}

const openLink = (url: string) => api.ui.openExternal(url)
const decorateText = (text: string) => <MatchText text={text} />

function MessageLink({ text, href }: { text: string; href: string }) {
  return <ConversationLink href={href} label={text || href} open={openLink}>
    <MatchText text={text || href} />
  </ConversationLink>
}

// Use the same boundaries as terminal prose but never turn a file path, object
// reference or an unfinished preview into a navigation action.
type Link = Extract<ContextMessagePart, { kind: 'link' }>

function* prose(text: string): Generator<ContextMessagePart> {
  let end = 0
  if (/https?:\/\//iu.test(text)) for (const token of terminalUriTokens(text)) {
    const href = terminalHttpLinkText(token.text)
    if (!href) continue
    if (end < token.index) yield { kind: 'text', text: text.slice(end, token.index) }
    yield { kind: 'link', text: href, href }
    end = token.index + href.length
  }
  if (end < text.length) yield { kind: 'text', text: text.slice(end) }
}

function* projection(text: string, parts?: readonly ContextMessagePart[]) {
  if (!parts?.length) yield* prose(text)
  else for (const part of parts) {
    if (part.kind === 'text' && !part.format) yield* prose(part.text)
    else yield part
  }
}

export function structured(event: ContextSignal) {
  return event.kind !== 'text' && !event.deleted && !event.retained && /^(?:\{\s*["}]|\[\s*["{\[])/u.test(event.text.trimStart())
}

export function messageLinks(row: Message) {
  const links: Link[] = []
  if (row.deleted || row.retained || row.truncated || row.kind === 'document' || (!row.parts?.length && structured(row))) return links
  for (const part of projection(row.text, row.parts)) {
    if (part.kind === 'link' && conversationLinkTarget(part.href)) links.push(part)
    if (part.kind === 'text' && part.format === 'markdown')
      for (const link of readConversationMarkdown(part).links) links.push({kind:'link', ...link})
  }
  return links
}

type MessageRef = { source: ContextSource; sequence: number }

/** Reuse the projected words for display, searching, quotes and clipboard. */
export function projectedText(parts: readonly ContextMessagePart[]) {
  return parts.map(part => {
    if (part.kind === 'table') return [part.header, ...part.rows].map(row => row.join('\t')).join('\n')
    if (part.kind === 'text' && part.format === 'markdown') return readConversationMarkdown(part).text
    return 'text' in part ? part.text : part.name ? attachmentName(part) : '[' + part.kind + ']'
  }).join('')
}

/** Parts are a connector projection, never provider HTML or an executable card. */
export function MessageContent({ source, sequence, text, parts }: MessageRef & { text: string; parts: ContextMessagePart[] | undefined }) {
  if (!parts?.length && !/https?:\/\//iu.test(text)) return <MatchText text={text} />
  return Array.from(projection(text, parts), (part, index) => {
    if (part.kind === 'table' || part.kind === 'text' && part.format)
      return <ConversationFormattedText key={index} part={part} decorateText={decorateText} openLink={openLink} />
    if (part.kind === 'text') return <MatchText key={index} text={part.text} />
    if (part.kind === 'link') return <MessageLink key={index} text={part.text} href={part.href} />
    return <MessageResource key={index + ':' + part.resourceId} source={source} sequence={sequence} part={part}>
      <MatchText text={attachmentName(part)} />
    </MessageResource>
  })
}
