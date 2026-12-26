import { createContext, Fragment, useContext, useMemo, useState, type ReactNode } from 'react'
import type { ContextMessagePart } from '@agentmux/core'
import { readConversationMarkdown } from '../lib/agent-markdown.js'
import { messageAttachmentLabel, readConversationParts,
  type ConversationReading, type MessageCard, type MessageResource, type MessageSection, type MessageSegment } from '../lib/conversation-reading.js'
import { readingQuery } from '../lib/reading-find.js'
import { ConversationFormattedText } from './AgentMarkdown.js'
import { ConversationLink, conversationLinkTarget } from './ConversationProse.js'
import { SemanticIcon } from '../theme/semantic-icon.js'
import { ConversationWords, highlightWords, styledWords, withMessageRole, type RenderMention } from './ConversationWords.js'

export { conversationPreviewText, highlightConversationText, type RenderMention } from './ConversationWords.js'

/** Keep only manual choices, never a message, resource, or search reveal.
 * The reader owns this memory and supplies an immutable original version. */
export function createConversationDisclosures() {
  const choices = new Map<string, boolean>()
  return {
    read: (key: string) => choices.get(key),
    remember(key: string, open: boolean, initial: boolean) {
      choices.delete(key)
      if (open !== initial) choices.set(key, open)
      // Eviction only affects future remounts, never a visible section.
      if (choices.size > 512) choices.delete(choices.keys().next().value!)
    }
  }
}

type Choices = ReturnType<typeof createConversationDisclosures>
export const ConversationDisclosures = createContext<Choices | undefined>(undefined)
export const ConversationDisclosureVersion = createContext<string | undefined>(undefined)

export function useConversationDisclosure(name: string, initial: boolean) {
  const choices = useContext(ConversationDisclosures)
  const version = useContext(ConversationDisclosureVersion)
  const key = choices && version !== undefined ? JSON.stringify([version, name]) : undefined
  const read = () => ({ choices, key, initial, open: key ? choices?.read(key) ?? initial : initial })
  const [saved, set] = useState(read)
  const current = saved.choices === choices && saved.key === key && saved.initial === initial ? saved : read()
  if (saved !== current) set(current)
  return [current.open, (open: boolean) => {
    if (open === current.open) return
    if (key) choices?.remember(key, open, initial)
    set({ ...current, open })
  }] as const
}

export function createConversationReader(httpLinkText?: (token: string) => string | null, resourceLabel?: (part: MessageResource) => string) {
  const cache = new WeakMap<readonly ContextMessagePart[], ConversationReading>()
  return (parts: readonly ContextMessagePart[], card?: MessageCard): ConversationReading => {
    const known = card ? undefined : cache.get(parts)
    if (known) return known
    const reading = readConversationParts(parts, readConversationMarkdown, part => messageAttachmentLabel(part, resourceLabel), httpLinkText, card)
    if (!card) cache.set(parts, reading)
    return reading
  }
}

function ConversationSection({ section, matching, render, disclosureKey }: {
  section: MessageSection; matching: boolean; disclosureKey: string; render(part: MessageSegment, index: number, heading?: true): ReactNode
}) {
  const [expanded, setExpanded] = useConversationDisclosure(disclosureKey + ':' + section.index, section.expanded)
  const open = matching || expanded
  return <details className="conversation-section" open={open} onToggle={event => {
    if (!matching) setExpanded(event.currentTarget.open)
  }}>
    <summary>
      <SemanticIcon name="navigation.disclosure" size={14} aria-hidden="true" />
      <div>{section.title.map((part,index) => render(part,index,true))}</div>
    </summary>
    {open && section.body.map((part,index) => render(part,index))}
  </details>
}

function matchCounts<Value>(items: Value[], matches: (value: Value) => boolean) {
  const counts = [0]
  for (const item of items) counts.push(counts.at(-1)! + Number(matches(item)))
  return counts
}

export function ConversationParts({ reading, term = '', openLink, renderResource, renderMention, disclosureKey = 'body' }: {
  renderMention?: RenderMention | undefined
  reading: ConversationReading
  term?: string
  disclosureKey?: string
  openLink(url: string): Promise<void>
  renderResource(part: MessageResource, label: ReactNode, index: number): ReactNode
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
    return renderPart(part,index)
  }
  function renderPart(part: MessageSegment, index: number, heading?: true): ReactNode {
    if (part.kind === 'actions') return <div key={index} className="conversation-actions">
      {part.items.map(({ part: item, appearance }, i) => {
        const active = item.kind === 'link' && conversationLinkTarget(item.href)
        return <div key={i} data-action-appearance={appearance}>
          {active ? render(item, i) : <span className="conversation-action-label" aria-disabled="true" title="Read-only action">
            <SemanticIcon name="status.locked" aria-hidden="true" size={12} />
            {withMessageRole(styledWords(highlighted?.get(item) ?? item.text, item.style?.marks), item.style)}
          </span>}
        </div>
      })}
    </div>
    if (part.kind === 'columns') return <div className="conversation-columns" key={index}>
      {part.columns.map(({ weight, body }, column) =>
        <div className="conversation-column" key={column} style={{ flexGrow: weight }}>{body.map(render)}</div>)}
    </div>
    if (part.kind === 'section') return <ConversationSection key={index} section={part} disclosureKey={disclosureKey} matching={!!hits?.(part)} render={renderPart} />
    if (part.kind === 'prose') return <ConversationWords key={index} prose={part} highlighted={highlighted}
      openLink={openLink} renderMention={heading === true ? undefined : renderMention} />
    if (part.kind === 'table' || part.kind === 'text') return <ConversationFormattedText key={index} part={part} highlighted={highlighted} openLink={openLink} />
    if (part.kind === 'link') {
      const label = part.text || part.href
      return <Fragment key={index}>{withMessageRole(
        <ConversationLink href={part.href} label={label} open={openLink}>
          {styledWords(highlighted?.get(part) ?? label, part.style?.marks)}
        </ConversationLink>, part.style)}
      </Fragment>
    }
    return <Fragment key={index + ':' + part.resource.resourceId}>{renderResource(part.resource, highlighted?.get(part) ?? part.text, part.index)}</Fragment>
  }
  if (!reading.card) return reading.segments.map(render)
  const { header, tone } = reading.card
  return <div className="conversation-card">
    {!!header.length && <div className="conversation-card-header" data-part-tone={tone}>{header.map(render)}</div>}
    {!!reading.segments.length && <div className="conversation-card-body">{reading.segments.map(render)}</div>}
  </div>
}
