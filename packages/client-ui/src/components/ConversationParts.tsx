import { Fragment, useMemo, useState, type ReactNode } from 'react'
import type { ContextMessagePart } from '@agentmux/core'
import { readConversationMarkdown } from '../lib/agent-markdown.js'
import { messageAttachmentLabel, readConversationParts,
  type ConversationReading, type MessageResource, type MessageSection, type MessageSegment } from '../lib/conversation-reading.js'
import { readingQuery } from '../lib/reading-find.js'
import { ConversationFormattedText } from './AgentMarkdown.js'
import { ConversationLink } from './ConversationProse.js'
import { ConversationWords, highlightWords, styledWords, withMessageRole } from './ConversationWords.js'

export { highlightConversationText } from './ConversationWords.js'

export function createConversationReader(httpLinkText?: (token: string) => string | null, resourceLabel?: (part: MessageResource) => string) {
  const cache = new WeakMap<readonly ContextMessagePart[], ConversationReading>()
  return (parts: readonly ContextMessagePart[]): ConversationReading => {
    const known = cache.get(parts)
    if (known) return known
    const reading = readConversationParts(parts, readConversationMarkdown, part => messageAttachmentLabel(part, resourceLabel), httpLinkText)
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
    if (part.kind === 'columns') return <div className="conversation-columns" key={index}>
      {part.columns.map(({ weight, body }, column) =>
        <div className="conversation-column" key={column} style={{ flexGrow: weight }}>{body.map(render)}</div>)}
    </div>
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
