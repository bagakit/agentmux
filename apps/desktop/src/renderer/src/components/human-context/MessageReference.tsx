import { useContext } from 'react'
import type { ContextMessagePresentation } from '@agentmux/core'
import { ConversationParts, conversationPreviewText, createConversationReader, useConversationDisclosure } from '@agentmux/client-ui/components/ConversationParts'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { api } from '../../lib/api'
import { MatchTerm, MatchText } from './MessageContent'

type Reference = Exclude<ContextMessagePresentation, { kind: 'card' }>
type Forward = Extract<Reference, { kind: 'forward' }>
type Entry = Forward['entries'][number]
const title = (item: Reference) => item.title || 'Forwarded messages'
const stamp = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const readParts = createConversationReader()
const openLink = (url: string) => api.ui.openExternal(url)
const readings = new WeakMap<Entry,ReturnType<typeof readParts>>()

function reading(entry: Entry) {
  if (!entry.parts) return
  const known = readings.get(entry)
  if (known) return known
  const value = readParts(entry.parts,entry.card)
  readings.set(entry,value)
  return value
}

// Supplemental previews are inert and local to this message. They don't
// change the stored projection used by search, quoting or link navigation.
export function referenceText(item: Reference): string {
  if (item.kind !== 'forward') return [item.title, item.description].filter(Boolean).join('\n')
  return [title(item), ...item.entries.map(entry => {
    const text = entry.forward ? referenceText(entry.forward) : reading(entry)?.text ?? entry.text
    return entry.author ? entry.author + ': ' + text : text
  })].join('\n')
}

function ForwardBody({ entry, entries, path }: { entry: Entry; entries: Entry[]; path: string }) {
  const term = useContext(MatchTerm)
  const quote = entry.replyTo != null && entries[entry.replyTo]
  const parts = reading(entry)
  return <div className="hi-forward-body">
    {entry.replyTo !== undefined && <blockquote>{quote
      ? <>{quote.author && <bdi>{quote.author}: </bdi>}{conversationPreviewText(quote.text,quote.parts)}</> : 'Original message unavailable'}</blockquote>}
    {entry.forward ? <ForwardedMessages item={entry.forward} path={path} />
      : parts ? <ConversationParts reading={parts} term={term} disclosureKey={path} openLink={openLink}
        renderResource={() => 'Attachment not saved'} />
      : entry.text}
    {entry.truncated && <small>Partial message</small>}
  </div>
}

function ForwardedMessages({ item, path = 'forward' }: { item: Forward; path?: string }) {
  const [open, expand] = useConversationDisclosure(path, false)
  const { entries, truncated, total } = item
  const more = entries.length - 3
  const expandable = more > 0 || entries.some(({ text, parts, forward }) => parts || forward || text.length > 100 || text.includes('\n'))
  const collapsed = expandable && !open
  const visible = open ? entries : entries.slice(0, 3)
  const saved = !entries.length ? 'Messages unavailable' : total !== undefined && total > entries.length
    ? entries.length + ' of ' + total + ' saved' : truncated ? 'Partial history' : undefined
  return <div className="hi-forward" data-collapsed={collapsed}>
    <strong dir="auto"><MatchText text={title(item)} /></strong>
    {!!entries.length && <ol>
      {visible.map((entry, i) => <li key={i}>
        {entry.at !== undefined && <time dateTime={new Date(entry.at).toISOString()}>{stamp.format(entry.at)}</time>}
        {collapsed ? <div dir="auto">{entry.author && <bdi>{entry.author}: </bdi>}{conversationPreviewText(entry.text,entry.parts)}</div> : <>
          {entry.author && <bdi>{entry.author}</bdi>}
          <ForwardBody entries={entries} entry={entry} path={path + '-entry-' + i} />
        </>}
      </li>)}
    </ol>}
    <div className="hi-forward-footer">
      <SemanticIcon name="object.mailbox" size={14} aria-hidden="true" />
      <span>Chat history{saved && ' · ' + saved}</span>
      {expandable && <button type="button" className="hi-link" aria-expanded={open} onClick={() => expand(!open)}>
        {open ? 'Collapse' : more > 0 ? 'Show ' + more + ' more' : 'Expand'}
        <SemanticIcon name="navigation.down" size={12} aria-hidden="true" />
      </button>}
    </div>
  </div>
}

export function MessageReference({ item }: { item: Reference }) {
  if (item.kind === 'forward') return <ForwardedMessages item={item} />
  const chat = item.kind === 'chat'
  return <div className="hi-reference" data-reference={item.kind}>
    <span><SemanticIcon name={chat ? 'object.team' : 'object.contact'} size={20} aria-hidden="true" /></span>
    <div>
      <small>{chat ? 'Shared chat' : 'Shared contact'}</small>
      <strong dir="auto"><MatchText text={item.title} /></strong>
      {item.description && <div dir="auto"><MatchText text={item.description} /></div>}
    </div>
  </div>
}
