import { useState } from 'react'
import type { ContextMessagePresentation } from '@agentmux/core'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { MatchText } from './MessageContent'

type Reference = Exclude<ContextMessagePresentation, { kind: 'card' }>
type Forward = Extract<Reference, { kind: 'forward' }>
const title = (item: Reference) => item.title || 'Forwarded messages'
const stamp = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

// Supplemental previews are inert and local to this message. They don't
// change the stored projection used by search, quoting or link navigation.
export function referenceText(item: Reference) {
  if (item.kind !== 'forward') return [item.title, item.description].filter(Boolean).join('\n')
  return [title(item), ...item.entries.map(({ author, text }) => author ? author + ': ' + text : text)].join('\n')
}

function ForwardedMessages({ item }: { item: Forward }) {
  const [open, expand] = useState(false)
  const { entries, truncated, total } = item
  const more = entries.length - 3
  const expandable = more > 0 || entries.some(({ text }) => text.length > 100 || text.includes('\n'))
  const visible = open ? entries : entries.slice(0, 3)
  const saved = total !== undefined && total > entries.length
    ? entries.length + ' of ' + total + ' saved' : truncated ? 'Partial history' : undefined
  return <div className="hi-forward" data-collapsed={expandable && !open}>
    <strong dir="auto"><MatchText text={title(item)} /></strong>
    {!!entries.length && <ol>
      {visible.map(({ author, text, at }, i) => <li key={i}>
        {at !== undefined && <time dateTime={new Date(at).toISOString()}>{stamp.format(at)}</time>}
        <div dir="auto">{author && <bdi>{author}: </bdi>}{text}</div>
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
