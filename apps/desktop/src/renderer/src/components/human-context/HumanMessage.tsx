import { useState } from 'react'
import type { ContextSignal, ContextSource } from '@agentmux/core'
import '@agentmux/client-ui/styles/avatar-group.css'
import { AvatarGroup } from '@agentmux/client-ui/components/AvatarGroup'
import { Button } from '@agentmux/client-ui/components/Button'
import { ConversationMessageBody, ConversationMessageSurface, ConversationMessageText,
  ConversationSpeechCard } from '@agentmux/client-ui/components/ConversationMessageCard'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { hookLabels, hookStatus } from '../../lib/mote-automation'
import { useContextRead } from '../settings/context/useContextRead'
import { type Message, preview, timeLabel } from './inboxPages'
import type { MessageThread } from './messageThreads'

function structured(event: ContextSignal) {
  return event.kind !== 'text' && !event.deleted && !event.retained && /^(?:\{|\[)/u.test(event.text.trimStart())
}

function MessageText({ source, event }: { source: ContextSource; event: Message }) {
  const [expanded, expand] = useState(false)
  const { page, error, reload } = useContextRead(expanded, 'context.item', { source, sequence: event.sequence })
  const item = expanded && page ? page.event : event
  const shortened = item === event && event.truncated
  // Native structured bodies remain inert text. Never interpret markup, visit
  // referenced URLs or infer a connector's fields in the shared reader.
  return <>
    {structured(item) ? <div className="hi-structured">
      <strong>{item.kind}</strong>
      {!shortened && (event.truncated ? <pre>{item.text}</pre> :
        <details><summary>Original content</summary><pre>{item.text}</pre></details>)}
    </div> : <ConversationMessageText dir="auto" data-withheld={!!item.deleted || !!item.retained}>
      {preview(item)}{shortened && '…'}
    </ConversationMessageText>}
    {event.truncated && <button className="hi-link" aria-expanded={expanded} onClick={() => expand(!expanded)}>
      {expanded ? 'Collapse message' : 'Show full message'}
    </button>}
    {expanded && !page && <div role={error ? 'alert' : 'status'}>{error || 'Reading full message…'} <Button onClick={reload}>Retry</Button></div>}
    {!!item.resources?.length && <details><summary>{item.resources.length} attachment references</summary>
      {item.resources.map((id, index) => <code key={index}>{id}</code>)}</details>}
  </>
}

function HookActivity({ event }: { event: Message }) {
  return <>{event.hooks?.map(hit => <details className="hi-hook" key={hit.receiptId}>
    <summary>Hook · {hookLabels[hit.event]} · {hookStatus[hit.status]} · Batch {timeLabel(hit.at)}</summary>
    <p>Batch #{hit.receiptId} recorded {new Date(hit.at).toLocaleString()}</p>
    <p>Subscription <code>{hit.subscriptionId}</code></p>
  </details>)}
    {event.moreHooks && <small>Showing the five most recent matches for this message.</small>}
  </>
}

function senderLabel(sender: string, account: string) {
  if (sender === account) return 'You'
  const chars = Array.from(sender)
  return chars.length <= 16 ? sender : chars.slice(0, 5).join('') + '…' + chars.slice(-5).join('')
}

function Avatar({ sender, account }: { sender: string; account: string }) {
  const chars = Array.from(sender.trim())
  const words = sender.trim().split(/\s+/u, 2)
  const initials = sender === account ? 'Me' : words.length > 1 ? words.map(word => Array.from(word)[0]).join('')
    : /[_\d]/u.test(sender) || chars.length > 16 ? chars.slice(-2).join('') : chars.slice(0, 2).join('')
  const hash = chars.reduce((value, char) => (value * 31 + char.codePointAt(0)!) | 0, 0)
  return <span className="hi-avatar" aria-hidden="true" data-tone={sender === account ? 'own' : Math.abs(hash) % 5}>
    {initials.toUpperCase()}
  </span>
}

export function threadCount(thread: MessageThread) {
  const count = thread.replies
  if (count === undefined) return thread.rows.length + (thread.rows.length === 1 ? ' message' : ' messages')
  return count + (count === 1 ? ' reply' : ' replies')
}

type OpenThread = { thread: MessageThread; selected: boolean; open(trigger: HTMLButtonElement): void }

function ThreadLink({ thread, event, account, parent, selected, open }: OpenThread & {
  event: Message; account: string; parent: Message | undefined
}) {
  const title = 'View thread · ' + threadCount(thread) + ' loaded'
  if (event.parentId) return <button className="hi-open-thread hi-quote" aria-expanded={selected} title={title}
    onClick={e => open(e.currentTarget)}>
    <SemanticIcon name="action.reply" size={13} aria-hidden="true" />
    <span>{parent ? <><bdi>{senderLabel(parent.senderId, account)}</bdi> · {structured(parent) ? parent.kind : preview(parent)}</>
      : 'Reply · Parent not loaded'}</span>
  </button>

  const lead = (thread.root ?? thread.rows[0]) === event
  const authors = lead ? [...new Set(thread.rows.filter(row => row !== event).map(row => row.senderId))].slice(0, 3) : []
  return <button className="hi-open-thread" aria-label={title} title={title} aria-expanded={selected}
    onClick={e => open(e.currentTarget)}>
    {authors.length > 0 && <AvatarGroup label="Participants" items={authors.map(sender => ({
      key: sender, label: senderLabel(sender, account), avatar: <Avatar sender={sender} account={account} />
    }))} />}
    {lead && thread.replies !== 0 ? threadCount(thread) : 'View thread'}
    <SemanticIcon name="navigation.forward" size={11} aria-hidden="true" />
  </button>
}

export function HumanMessage({ event, source, self, parent, topic }: {
  event: Message; source: ContextSource; self: string; parent?: Message | undefined; topic?: OpenThread | undefined
}) {
  const link = topic && <ThreadLink {...topic} event={event} account={self} parent={parent} />
  return <ConversationMessageSurface data-compact="true" className="hi-message" role="article">
    <ConversationSpeechCard
      avatar={<Avatar sender={event.senderId} account={self} />}
      sender={<bdi title={event.senderId}>{senderLabel(event.senderId, self)}</bdi>}
      time={<time title={new Date(event.at).toLocaleString()}>{timeLabel(event.at)}</time>}
      badges={event.updatedAt !== undefined && event.updatedAt > event.at && !event.deleted && <small title={new Date(event.updatedAt).toLocaleString()}>Edited</small>}
      senderIdentity={null} bodyFirst={false} actions={null} metadata={null} details={null}
      renderBody={() => <ConversationMessageBody>
        {event.parentId && link}
        <MessageText source={source} event={event} />
        <HookActivity event={event} />
        {!event.parentId && link}
      </ConversationMessageBody>} />
  </ConversationMessageSurface>
}
