import { createContext, Fragment, useContext } from 'react'
import type { ContextMessagePart, ContextMessageStyle, ContextSource, ContextSignal } from '@agentmux/core'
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
function decorateText(text: string, marks?: ContextMessageStyle['marks']) {
  let content = <MatchText text={text} />
  if (marks?.includes('code')) content = <code className="md-code">{content}</code>
  if (marks?.includes('bold')) content = <strong>{content}</strong>
  if (marks?.includes('italic')) content = <em>{content}</em>
  if (marks?.includes('underline')) content = <u>{content}</u>
  if (marks?.includes('strike')) content = <s>{content}</s>
  return content
}

// Use the same boundaries as terminal prose but never turn a file path, object
// reference or an unfinished preview into a navigation action.
type Link = Extract<ContextMessagePart, { kind: 'link' }>
type Words = Extract<ContextMessagePart, { text: string }>

function* prose(text: string): Generator<Words> {
  let end = 0
  for (const token of terminalUriTokens(text)) {
    const href = terminalHttpLinkText(token.text)
    if (!href) continue
    if (end < token.index) yield { kind: 'text', text: text.slice(end, token.index) }
    yield { kind: 'link', text: href, href }
    end = token.index + href.length
  }
  if (end < text.length) yield { kind: 'text', text: text.slice(end) }
}

// A callback label or a code sample can itself look like a URL.
function detectLinks(part: Words) {
  return part.kind === 'text' && !part.format && !part.style?.marks?.includes('code') &&
    part.style?.role !== 'action' && /https?:\/\//iu.test(part.text)
}

function contentParts(text: string, parts?: readonly ContextMessagePart[]): readonly ContextMessagePart[] {
  return parts?.length ? parts : [{ kind: 'text', text }]
}

export function structured(event: ContextSignal) {
  return event.kind !== 'text' && !event.deleted && !event.retained && /^(?:\{\s*["}]|\[\s*["{\[])/u.test(event.text.trimStart())
}

export function messageLinks(row: Message) {
  const links: Link[] = []
  if (row.deleted || row.retained || row.truncated || row.kind === 'document' || (!row.parts?.length && structured(row))) return links
  for (const part of contentParts(row.text, row.parts)) {
    if (!('text' in part)) continue
    if (part.kind === 'link' && conversationLinkTarget(part.href)) links.push(part)
    else if (part.kind === 'text' && part.format === 'markdown')
      for (const link of readConversationMarkdown(part).links) links.push({kind:'link', ...link})
    else if (detectLinks(part))
      for (const token of prose(part.text))
        if (token.kind === 'link' && conversationLinkTarget(token.href)) links.push(token)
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

function MessageWords({ part }: { part: Words }) {
  const { marks, role, tone } = part.style ?? {}
  const decorate = marks ? (text: string) => decorateText(text, marks) : decorateText
  const block = part.kind === 'text' && part.format
  const render = (token: Words) => token.kind === 'link'
    ? <ConversationLink href={token.href} label={token.text || token.href} open={openLink}>
        {decorate(token.text || token.href)}
      </ConversationLink>
    : decorate(token.text)
  const content = block ? <ConversationFormattedText part={part} decorateText={decorate} openLink={openLink} />
    : detectLinks(part) ? Array.from(prose(part.text), (token, index) => <Fragment key={index}>{render(token)}</Fragment>)
    : render(part)
  if (!role && !tone) return content
  const Element = block ? 'div' : 'span'
  return <Element data-part-role={role} data-part-tone={tone}
    role={role === 'title' ? 'heading' : role === 'divider' ? 'separator' : undefined}
    aria-level={role === 'title' ? 4 : undefined}>{content}</Element>
}

/** Parts are a connector projection, never provider HTML or an executable card. */
export function MessageContent({ source, sequence, text, parts }: MessageRef & { text: string; parts: ContextMessagePart[] | undefined }) {
  if (!parts?.length && !/https?:\/\//iu.test(text)) return <MatchText text={text} />
  return contentParts(text, parts).map((part, index, all) => {
    // A table already separates adjacent blocks. Keep the authored line break for copy and search.
    if (part.kind === 'text' && part.text === '\n' &&
        (all[index - 1]?.kind === 'table' || all[index + 1]?.kind === 'table')) return null
    if (part.kind === 'table')
      return <ConversationFormattedText key={index} part={part} decorateText={decorateText} openLink={openLink} />
    if ('text' in part) return <MessageWords key={index} part={part} />
    return <MessageResource key={index + ':' + part.resourceId} source={source} sequence={sequence} part={part}>
      <MatchText text={attachmentName(part)} />
    </MessageResource>
  })
}
