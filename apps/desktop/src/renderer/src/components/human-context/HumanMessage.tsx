import { hasContextAuthor } from '@agentmux/core/context-capabilities'
import { createContext, useContext, useId, useRef, useState } from 'react'
import './HumanMessage.css'
import type { ContextReaction, ContextSource } from '@agentmux/core'
import '@agentmux/client-ui/styles/avatar-group.css'
import { ChannelProfileAvatar } from '@agentmux/client-ui/components/ChannelProfileAvatar'
import { AvatarGroup } from '@agentmux/client-ui/components/AvatarGroup'
import { ContentCopyButton } from '@agentmux/client-ui/components/ContentCopyButton'
import { Button } from '@agentmux/client-ui/components/Button'
import { ConversationMessageBody, ConversationMessageSurface, ConversationMessageText,
  ConversationSpeechCard, ConversationQuote, ConversationProfileTrigger } from '@agentmux/client-ui/components/ConversationMessageCard'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { hookLabels, hookStatus } from '../../lib/mote-automation'
import { useContextRead } from '../settings/context/useContextRead'
import { isStructuredContextMessage } from '@agentmux/client-ui/agent-markdown'
import { type Message, preview, timeLabel } from './inboxPages'
import type { MessageThread } from './messageThreads'
import { MatchText, MessageContent, projectedText, quotedText, useCardReading } from './MessageContent'
import { MessageReference, referenceText } from './MessageReference'
import { MessageEdits } from './MessageEdits'
import { CopyContextLink } from './CopyContextLink'
import { ExpandedMessageGallery } from './MessageAttachments'

const minute = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function missingBody(row: Message) {
  return row.retained === 'metadata' && !row.deleted && row.kind !== 'document'
}

export function hasSavedText(row: Message) {
  if (row.retained || row.deleted || row.kind === 'document') return false
  return row.parts?.length ? row.parts.some(part => part.kind === 'table' || 'text' in part && part.text) : !!row.text && !isStructuredContextMessage(row)
}

export function messageLabel(event: Message) {
  if (event.deleted || event.retained || event.kind === 'document') return preview(event)
  if (event.parts?.length) return projectedText(event.parts)
  return isStructuredContextMessage(event) ? event.kind : preview(event)
}

export function editedMessage(event: Message) {
  return !event.deleted && (event.edited || event.updatedAtUs !== undefined || event.updatedAt !== undefined && event.updatedAt > event.at)
}

export const ReadingVisible = createContext(true)

function MessageText({ source, event, revision }: { source: ContextSource; event: Message; revision: string }) {
  const [expanded, expand] = useState(false)
  const visible = useContext(ReadingVisible)
  const wantsFull = expanded && event.truncated
  const { page, error, reload } = useContextRead(visible && wantsFull, 'context.item', {
    source, sequence: event.sequence, ...(event.rich && { rich: event.rich }),
    ...(event.rich === 'structured' && { presentation: true as const })
  })
  const full = wantsFull ? page : undefined
  const item = full?.event ?? event
  const shortened = !full && event.truncated
  const parts = full ? full.parts : event.parts
  const references = item.resources?.filter(id => !parts?.some(part => 'resourceId' in part && part.resourceId === id))
  const original = isStructuredContextMessage(item)
  const readable = !shortened && !item.deleted && !item.retained && item.kind !== 'document'
  const presentation = readable ? (full ? full.presentation : event.presentation) : undefined
  const reference = presentation && presentation.kind !== 'card' ? presentation : undefined
  const cardReading = useCardReading(parts, presentation?.kind === 'card' ? presentation
    : readable && !reference && item.kind === 'card' ? true : undefined)
  const projected = !!parts?.length || !!reference
  const copy = readable && (reference ? referenceText(reference) : cardReading ? cardReading.text
    : parts?.length ? projectedText(parts) : !original && item.text)
  const identity = JSON.stringify([revision, event.sequence])
  const content = reference ? <MessageReference key={identity} item={reference} />
    : <MessageContent key={identity} source={source} sequence={event.sequence} text={preview(item)} parts={parts} cardReading={cardReading} />
  return <>
    {!original || projected ? <ConversationMessageText dir="auto" data-withheld={!!item.deleted || !!item.retained}>
      {item.deleted || item.retained || item.kind === 'document' ? preview(item)
        : shortened ? <MatchText text={item.text + '…'} />
        : full ? <ExpandedMessageGallery source={source} sequence={event.sequence} parts={parts}>{content}</ExpandedMessageGallery>
        : content}
    </ConversationMessageText> : null}
    {copy && <ContentCopyButton className="hi-copy-text" label="Copy message" title="Copy message" text={copy} identity={item} />}
    {original && <div className="hi-structured" data-projected={projected}>
      {!projected && <strong>{item.kind}</strong>}
      {!shortened && <details className={projected ? 'hi-original' : undefined} open={!!full && !projected}>
        {projected
          ? <summary aria-label="Original content" title="Original content"><SemanticIcon name="file.code" size={14} aria-hidden="true" /></summary>
          : <summary>Original content</summary>}
        <pre>{item.text}</pre>
      </details>}
    </div>}
    {event.truncated && <button className="hi-link" aria-expanded={expanded} onClick={() => expand(!expanded)}>
      {expanded ? 'Collapse message' : 'Show full message'}
    </button>}
    {wantsFull && !page && <div role={error ? 'alert' : 'status'}>{error || 'Reading full message…'} <Button onClick={reload}>Retry</Button></div>}
    {!!references?.length && <details><summary>{references.length} attachment references</summary>
      {references.map((id, index) => <code key={index}>{id}</code>)}</details>}
  </>
}

function MessageReactions({ groups }: { groups: ContextReaction[] }) {
  const [expanded, show] = useState<string>()
  const panel = useId()
  const selected = groups.find(group => group.key === expanded)
  return <div className="hi-reactions" role="group" aria-label="Reactions">
    {groups.map(({ key, label, emoji, count, names, self }) => {
      const description = label + ' · ' + count + (count === 1 ? ' person' : ' people') + (self ? ', including you' : '')
      const content = <>
        <bdi>{emoji || label}</bdi>
        <span>{count}</span>
        {self && <SemanticIcon name="action.confirm" size={12} aria-hidden="true" />}
      </>
      if (!names?.length) return <span key={key} className="hi-reaction" data-self={self}
        role="img" aria-label={description} title={description}>{content}</span>
      const open = expanded === key
      const hint = description + (open ? ' · Hide names' : ' · View names')
      return <button key={key} className="hi-reaction" data-self={self} type="button"
        title={description + ' · ' + names.join(', ')}
        aria-label={hint} aria-expanded={open} aria-controls={open ? panel : undefined} onClick={() => show(open ? undefined : key)}>
        {content}<SemanticIcon name="navigation.down" size={11} aria-hidden="true" />
      </button>
    })}
    {!!selected?.names?.length && <div id={panel} className="hi-reaction-names">
      {selected.names.length < selected.count && 'Known names · '}
      {selected.names.map((name, index) => <bdi key={index}>{name}</bdi>)}
    </div>}
  </div>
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

function recordedName({ senderName, person }: Message) {
  return senderName?.trim() || person?.name || person?.alternateName
}

function senderLabel(event: Message, self: string | undefined) {
  const { senderId } = event
  if (senderId === self) return 'You'
  const name = recordedName(event)
  if (name) return name
  const chars = Array.from(senderId)
  return chars.length <= 16 ? senderId : chars.slice(0, 5).join('') + '…' + chars.slice(-5).join('')
}

function Avatar({ event, self }: { event: Message; self: string | undefined }) {
  const name = recordedName(event)
  const sender = name || event.senderId.trim()
  const chars = Array.from(sender)
  const words = sender.split(/\s+/u, 2)
  const initials = event.senderId === self ? 'Me' : words.length > 1 ? words.map(word => Array.from(word)[0]).join('')
    : !name && /[_\d]/u.test(sender) ? chars.slice(-2).join('') : chars.slice(0, 2).join('')
  const hash = Array.from(event.senderId).reduce((value, char) => (value * 31 + char.codePointAt(0)!) | 0, 0)
  return <span className="hi-sender-avatar" aria-hidden="true" data-tone={event.senderId === self ? 'own' : Math.abs(hash) % 5}>
    <ChannelProfileAvatar url={event.person?.avatarDataUrl} size={28}>{initials.toUpperCase()}</ChannelProfileAvatar>
  </span>
}

type SenderSearch = { findSender?: ((id: string, label: string) => void) | undefined }

function Sender({ event, self, source, findSender }: SenderSearch & { event: Message; self: string | undefined; source: ContextSource }) {
  const label = senderLabel(event, self)
  const recorded = recordedName(event)
  const caption = <bdi title={recorded && recorded !== event.senderId ? recorded + ' · ' + event.senderId : event.senderId}>
    <MatchText text={label} />
  </bdi>
  if (!event.person && (!findSender || !event.rich || !hasContextAuthor(event))) return caption
  const signature = event.senderName?.trim()
  const { name, alternateName, jobTitle, avatarDataUrl, observedAt } = event.person ?? {}
  const heading = name || signature || alternateName
  const origin = signature && heading === signature ? 'On this message' : !name && alternateName ? 'Alias' : undefined
  const profile = !!(name || alternateName || jobTitle || avatarDataUrl)
  const details = name && name !== signature || alternateName || jobTitle || avatarDataUrl
  return <ConversationProfileTrigger className="hi-profile-trigger" label={(profile ? 'View profile · ' : 'View sender · ') + label}
    title={profile ? 'Sender profile' : 'Message sender'}
    profile={close => <div className="hi-profile-card">
      <div className="hi-profile-heading">
        <Avatar event={event} self={self} />
        <div>
          <strong><bdi>{heading || (event.senderId === self ? 'You' : 'Sender')}</bdi></strong>
          {origin && <span>{origin}</span>}
          {jobTitle && <bdi>{jobTitle}</bdi>}
        </div>
      </div>
      {alternateName && alternateName !== heading && <span>Alias · <bdi>{alternateName}</bdi></span>}
      {signature && signature !== heading && <span>On this message · <bdi>{signature}</bdi></span>}
      {!heading && !details && <span>No profile details available</span>}
      <span><bdi>{source.adapterId}</bdi> · <code dir="auto">{event.senderId}</code></span>
      {details && observedAt !== undefined && <span>Last observed · {new Date(observedAt).toLocaleString()}</span>}
      {findSender && <Button onClick={() => { close(); findSender(event.senderId, label) }}>Messages from this person</Button>}
    </div>}>
    {caption}
  </ConversationProfileTrigger>
}

export function threadCount(thread: MessageThread) {
  const count = thread.replies
  if (count === undefined) return thread.rows.length + (thread.rows.length === 1 ? ' message' : ' messages')
  return count + (count === 1 ? ' reply' : ' replies')
}

type OpenThread = { thread: MessageThread; selected: boolean; open(trigger: HTMLButtonElement): void }

function quotePreview(parent: Message) {
  return parent.parts?.length && !parent.deleted && !parent.retained && parent.kind !== 'document'
    ? quotedText(parent.parts, 200) : messageLabel(parent).slice(0, 200)
}

export function ThreadLink({ thread, event, account, parent, selected, open, summary }: OpenThread & {
  summary?: boolean
  event: Message; account: string | undefined; parent: Message | undefined
}) {
  const title = 'View thread · ' + threadCount(thread) + ' loaded'
  if (event.parentId) return <ConversationQuote className="hi-open-thread hi-quote" selected={selected} title={title} onOpen={open}>
    {summary && <>{threadCount(thread)} · </>}
    {parent ? <><bdi>{senderLabel(parent, account)}</bdi>{(!selected || parent !== thread.root) && <> · {quotePreview(parent)}</>}</>
      : summary ? 'View thread' : 'Reply · Parent not loaded'}
  </ConversationQuote>

  const lead = (thread.root ?? thread.rows[0]) === event
  const authors = new Map<string, Message>()
  if (lead) for (const row of thread.rows) {
    if (row !== event && hasContextAuthor(row) && !authors.has(row.senderId)) authors.set(row.senderId, row)
    if (authors.size === 3) break
  }
  return <button className="hi-open-thread" aria-label={title} title={title} aria-expanded={selected}
    onClick={e => open(e.currentTarget)}>
    {authors.size > 0 && <AvatarGroup label="Participants" items={[...authors].map(([sender, row]) => ({
      key: sender, label: senderLabel(row, account), avatar: <Avatar event={row} self={account} />
    }))} />}
    {lead && thread.replies !== 0 ? threadCount(thread) : 'View thread'}
    <SemanticIcon name="navigation.forward" size={11} aria-hidden="true" />
  </button>
}

export function HumanMessage({ event, source, revision, canReadEdits, self, parent, topic, continuation, showInChat, findSender, children }: SenderSearch & {
  canReadEdits?: boolean
  children?: React.ReactNode
  showInChat?: ((button: HTMLButtonElement) => void) | undefined
  revision: string
  event: Message; source: ContextSource; self: string | undefined; continuation: boolean; parent?: Message | undefined; topic?: OpenThread | undefined
}) {
  const link = topic && <ThreadLink {...topic} event={event} account={self} parent={parent} />
  const missing = missingBody(event)
  const edited = editedMessage(event)
  const editTime = edited && event.updatedAt ? new Date(event.updatedAt).toLocaleString() : undefined
  const showEdits = edited && canReadEdits && !event.retained && event.kind !== 'document'
  const [expanded, expand] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useId()
  function close() {
    expand(false)
    trigger.current?.focus({ preventScroll: true })
  }
  const body = children ?? (!missing && <MessageText source={source} event={event} revision={revision} />)
  return <ConversationMessageSurface data-compact="true" data-message-continuation={continuation}
    data-missing={missing} data-kind={event.kind} className="hi-message" role="article">
    <ConversationSpeechCard
      avatar={<Avatar event={event} self={self} />}
      sender={continuation ? <bdi>{senderLabel(event, self)}</bdi> : <Sender event={event} self={self} source={source} findSender={findSender} />}
      time={<time title={new Date(event.at).toLocaleString()}>{timeLabel(event.at, continuation ? minute : undefined)}</time>}
      badges={<>
        {showEdits ? <button type="button" className="hi-edit-trigger" ref={trigger} aria-expanded={expanded}
          aria-controls={expanded ? panel : undefined} title={editTime ? 'Edit history · ' + editTime : 'Edit history'}
          onKeyDown={e => { if (expanded && e.key === 'Escape') { e.stopPropagation(); close() } }}
          onClick={() => expand(!expanded)}>Edited</button> : edited && <small title={editTime}>Edited</small>}
        {missing && <small className="hi-kind" title="Message text unavailable">{event.kind} · not saved</small>}
      </>}
      senderIdentity={null} bodyFirst={false} actions={showInChat && <button className="hi-show-chat" title="Show in chat" aria-label="Show in chat"
          onClick={e => showInChat(e.currentTarget)}>Show in chat<SemanticIcon name="navigation.forward" size={12} /></button>} metadata={null} details={null}
      renderBody={() => <ConversationMessageBody>
        {event.parentId && link}
        {showEdits && expanded && <ReadingVisible.Consumer>{visible => visible &&
          <MessageEdits key={JSON.stringify([revision, event.sequence])} id={panel} source={source} sequence={event.sequence} close={close} />
        }</ReadingVisible.Consumer>}
        {event.deleted ? body : <CopyContextLink source={source} message={{ sequence: event.sequence, id: event.id }}>
          {body}
        </CopyContextLink>}
        {!!event.reactions?.length && <MessageReactions groups={event.reactions} />}
        <HookActivity event={event} />
        {!event.parentId && link}
      </ConversationMessageBody>} />
  </ConversationMessageSurface>
}
