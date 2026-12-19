import { Fragment, useMemo, useState, type ReactNode } from 'react'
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
type MessageSection = {
  kind: 'section'; title: MessageSegment[]; body: MessageSegment[]; expanded: boolean
  firstPiece: number; afterPiece: number; firstLink: number; afterLink: number
}
type AttachmentLabel = { kind: 'attachment'; resource: MessageResource; text: string }
type MessageSegment = Exclude<ContextMessagePart, MessageResource> | MessageProse | MessageSection | AttachmentLabel
type ConversationReading = ReadingText & { links: AuthoredLink[]; segments: MessageSegment[]; sectionPieces?: ReadingPiece[] }

export function createConversationReader(httpLinkText: (token: string) => string | null, resourceLabel: (part: MessageResource) => string) {
  const cache = new WeakMap<readonly ContextMessagePart[], ConversationReading>()
  return (parts: readonly ContextMessagePart[]): ConversationReading => {
    const known = cache.get(parts)
    if (known) return known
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
    const reading: ConversationReading = { ...joinReading(pieces), links, segments }
    if (hasSections) reading.sectionPieces = pieces
    cache.set(parts, reading)
    return reading
  }
}

function ConversationSection({ section, matching, render }: {
  section: MessageSection; matching: boolean; render(part: MessageSegment, index: number): ReactNode
}) {
  const [expanded, setExpanded] = useState(section.expanded)
  const open = matching || expanded
  return <details className="conversation-section" open={open} onToggle={event => {
    if (!matching) setExpanded(event.currentTarget.open)
  }}>
    <summary>{section.title.map(render)}</summary>
    {open && section.body.map(render)}
  </details>
}

function matchCounts<Value>(items: Value[], matches: (value: Value) => boolean) {
  const counts = [0]
  for (const item of items) counts.push(counts.at(-1)! + Number(matches(item)))
  return counts
}

export function ConversationParts({ reading, term = '', openLink, renderResource }: {
  reading: ConversationReading
  term?: string
  openLink(url: string): Promise<void>
  renderResource(part: MessageResource, label: ReactNode): ReactNode
}) {
  const highlighted = useMemo(() => highlightWords(reading, term), [reading, term])
  const hits = useMemo(() => {
    if (!term || !reading.sectionPieces) return
    const expression = readingQuery(term)
    const links = matchCounts(reading.links, link => link.href.search(expression) >= 0)
    const pieces = highlighted && matchCounts(reading.sectionPieces, piece => typeof piece !== 'string' &&
      ('words' in piece ? piece.words.some(word => highlighted.has(word.node)) : highlighted.has(piece.node)))
    return (part: MessageSection) => links[part.firstLink] !== links[part.afterLink] || pieces?.[part.firstPiece] !== pieces?.[part.afterPiece]
  }, [reading, term, highlighted])
  function render(part: MessageSegment, index: number): ReactNode {
    if (part.kind === 'section') return <ConversationSection key={index} section={part} matching={!!hits?.(part)} render={render} />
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
