import { Fragment, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import type { ContextMessagePart } from '@agentmux/core'
import { readingQuery } from '../lib/reading-find.js'
import { ConversationFormattedText, readConversationMarkdown } from './AgentMarkdown.js'
import { ConversationLink, conversationLinkTarget } from './ConversationProse.js'
import { ConversationWords, highlightWords, joinReading, readProse, styledWords, withMessageRole,
  type MessageProse, type ReadingPiece, type ReadingText } from './ConversationWords.js'

export { highlightConversationText } from './ConversationWords.js'

type MessageResource = Extract<ContextMessagePart, { resourceId: string }>
type AuthoredLink = Extract<ContextMessagePart, { kind: 'link' }>
type TextPart = Extract<ContextMessagePart, { kind: 'text' }>
type MessageSection = { kind: 'section'; title: TextPart; body: MessageSegment[]; firstLink: number; afterLink: number }
type AttachmentLabel = { kind: 'attachment'; resource: MessageResource; text: string }
type MessageSegment = Exclude<ContextMessagePart, MessageResource> | MessageProse | MessageSection | AttachmentLabel
type ConversationReading = ReadingText & { links: AuthoredLink[]; segments: MessageSegment[] }

export function createConversationReader(httpLinkText: (token: string) => string | null, resourceLabel: (part: MessageResource) => string) {
  const cache = new WeakMap<readonly ContextMessagePart[], ConversationReading>()
  return (parts: readonly ContextMessagePart[]): ConversationReading => {
    const known = cache.get(parts)
    if (known) return known
    const links: AuthoredLink[] = []
    const pieces: ReadingPiece[] = []
    function group(start: number, end: number): MessageSegment[] {
      const body: MessageSegment[] = []
      let prose: TextPart[] = []
      function flush() {
        if (!prose.length) return
        body.push(readProse(prose, httpLinkText, links, pieces))
        prose = []
      }
      for (let index = start; index < end; index++) {
        const part = parts[index]!
        if (part.kind === 'text' && part.disclosure && Number.isInteger(part.disclosure.size) &&
            part.disclosure.size > 0 && part.disclosure.size < end - index) {
          flush()
          pieces.push({ node:part, text:part.text })
          const firstLink = links.length
          const after = index + 1 + part.disclosure.size
          const children = group(index + 1, after)
          body.push({kind:'section', title:part, body:children, firstLink, afterLink:links.length})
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
          const label: AttachmentLabel = {kind:'attachment', resource:part, text:part.name ? resourceLabel(part) : `[${part.kind}]`}
          body.push(label)
          pieces.push({ node:label, text:label.text })
          continue
        }
        body.push(part)
        if (part.kind === 'table' || part.kind === 'text' && part.format === 'markdown') {
          const reading = readConversationMarkdown(part)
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
    const reading = { ...joinReading(pieces), links, segments }
    cache.set(parts, reading)
    return reading
  }
}

function ConversationSection({ title, highlighted, matchingLink, children }: {
  title: TextPart; highlighted: ReadonlyMap<object, ReactNode> | undefined; matchingLink: boolean; children: ReactNode
}) {
  const disclosure = useRef<HTMLDetailsElement>(null)
  useLayoutEffect(() => {
    const element = disclosure.current
    if (!element || element.open || !matchingLink && (!highlighted || !element.querySelector('mark'))) return
    element.open = true
    return () => { element.open = false }
  }, [highlighted, matchingLink])
  return <details ref={disclosure} className="conversation-section" open={title.disclosure?.expanded}>
    <summary>{styledWords(highlighted?.get(title) ?? title.text, title.style?.marks)}</summary>
    {children}
  </details>
}

export function ConversationParts({ reading, term = '', openLink, renderResource }: {
  reading: ConversationReading
  term?: string
  openLink(url: string): Promise<void>
  renderResource(part: MessageResource, label: ReactNode): ReactNode
}) {
  const highlighted = useMemo(() => highlightWords(reading, term), [reading, term])
  const linkHits = useMemo(() => {
    if (!term || !reading.links.length) return
    const expression = readingQuery(term)
    const counts = [0]
    for (const link of reading.links) counts.push(counts.at(-1)! + Number(link.href.search(expression) >= 0))
    return counts
  }, [reading, term])
  function render(part: MessageSegment, index: number): ReactNode {
    if (part.kind === 'section') return <ConversationSection key={index} title={part.title} highlighted={highlighted}
      matchingLink={linkHits?.[part.firstLink] !== linkHits?.[part.afterLink]}>
      {part.body.map(render)}
    </ConversationSection>
    if (part.kind === 'prose') return <ConversationWords key={index} prose={part} highlighted={highlighted} openLink={openLink} />
    if (part.kind === 'table' || part.kind === 'text') return <ConversationFormattedText key={index} part={part} highlighted={highlighted} openLink={openLink} />
    if (part.kind === 'link') {
      const label = part.text || part.href
      return <Fragment key={index}>{withMessageRole(
        <ConversationLink href={part.href} label={label} open={openLink}>
          {styledWords(highlighted?.get(part) ?? label, part.style?.marks)}
        </ConversationLink>, part.style)}
      </Fragment>
    }
    return <Fragment key={index + ':' + part.resource.resourceId}>{renderResource(part.resource, highlighted?.get(part) ?? part.text)}</Fragment>
  }
  return reading.segments.map(render)
}
