import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { AgentMuxMessageMetadata, DurableAgentMuxMessage } from '@agentmux/core'
import type { ConversationReadingProps } from '@agentmux/client-ui/components/ConversationMessage'
import { AgentMarkdown } from '@agentmux/client-ui/components/AgentMarkdown'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { SessionHistoryReference } from '../../../shared/contracts'
import { useSessionMessages, type SessionMailReading } from '../lib/use-session-messages'
import { ConversationMessageAvatar } from './ConversationMessageAvatar'
import { MailboxCopyAction, MailboxRecordRow, MailboxSourceNotice, MailboxTime } from './MailboxReading'

const RefreshIcon = semanticIconComponent('action.refresh')
const DisclosureIcon = semanticIconComponent('navigation.disclosure')
const lineage = ['messageId', 'replyTo', 'threadId', 'senderSessionId', 'recipientSessionId', 'senderRuntimeId', 'recipientRuntimeId'] as const

type Reading = {
  active: boolean
  readMessage(messageId: string): Promise<DurableAgentMuxMessage | null>
  reading?: ConversationReadingProps | undefined
  onCopy?: ((text: string) => Promise<boolean>) | undefined
}

/** The original reply remains a message in its own right. Its full body is read on demand. */
function MailboxReplyBody({ item, active, readMessage, reading, onCopy }: Reading & { item: AgentMuxMessageMetadata }) {
  const [record, setRecord] = useState<DurableAgentMuxMessage>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const body = useRef<HTMLDivElement>(null)
  const revealed = useRef(false)
  useEffect(() => {
    if (!active || record) return
    let current = true
    void (async () => {
      setError(undefined)
      try {
        const reply = await readMessage(item.envelope.messageId)
        if (!reply || reply.sequence !== item.sequence || reply.envelope.sender.kind !== 'agent-session' || reply.envelope.recipient.kind !== 'agent-session' ||
            lineage.some(field => reply.envelope[field] !== item.envelope[field])) {
          throw new Error('The original reply identity could not be verified.')
        }
        if (current) setRecord(reply)
      } catch (error) {
        if (current) setError(error instanceof Error ? error.message : String(error))
      }
    })()
    return () => { current = false }
  }, [active, attempt, readMessage, record, item.sequence, item.envelope.messageId])
  useLayoutEffect(() => {
    const element = body.current
    const viewport = element?.closest<HTMLElement>('.composer-mailbox__content')
    const opener = element?.closest('li')?.querySelector('button[aria-expanded="true"]')
    if (!element || !viewport || !opener || !record || !active || revealed.current) return
    revealed.current = true
    const line = element.getBoundingClientRect(), bounds = viewport.getBoundingClientRect()
    const row = opener.getBoundingClientRect()
    // Reveal the first line only while its disclosure is still visible in the original mailbox.
    if (row.bottom > bounds.top && row.top < bounds.bottom) {
      viewport.scrollTop += Math.max(0, line.top + Math.min(line.height, 32) - bounds.bottom)
    }
  }, [record, active])
  if (error) return <MailboxSourceNotice title="Reply body is unconfirmed" message={error} action="Read original reply" onAction={() => setAttempt(value => value + 1)} />
  if (!record) return <p role="status">Reading original reply…</p>
  return <><div ref={body} className="log-turn__body" data-message-id={record.envelope.messageId}>
    <AgentMarkdown visible={active} content={record.envelope.body} {...(reading?.openHttpLink ? { openHttpLink: reading.openHttpLink } : {})} />
  </div>{onCopy ? <MailboxCopyAction value={record.envelope.messageId} onCopy={() => onCopy(record.envelope.body)} /> : null}</>
}

/** One sent message's bounded direct replies, read from the original participant journal. */
export function MailboxReplies({ sourceMessageId, reference, source, active, readMessage, reading, onCopy }: Reading & {
  sourceMessageId: string
  reference: SessionHistoryReference
  source?: SessionMailReading | undefined
}) {
  const window = useSessionMessages({ ...reference, direction: 'incoming', replyTo: sourceMessageId, enabled: active, reading: source })
  const [selected, setSelected] = useState<AgentMuxMessageMetadata>()
  const regionId = useId(), detailId = useId()
  const items = selected && !window.items.some(item => item.envelope.messageId === selected.envelope.messageId) ? [...window.items, selected] : window.items

  return <section className="composer-mailbox__replies" data-reply-to={sourceMessageId} aria-labelledby={regionId} aria-busy={window.loading}>
    <div className="composer-mailbox__replies-heading"><h3 id={regionId}>Replies</h3>
      {!window.error ? <button type="button" className="composer-tool" aria-label="Refresh replies" title="Refresh replies" disabled={window.loading} onClick={() => void window.refresh()}>
        <RefreshIcon size={14} aria-hidden="true" />
      </button> : null}
    </div>
    {window.error ? <MailboxSourceNotice title="Reply reading is unconfirmed" message={window.error} action="Read replies again" onAction={() => void window.refresh()} /> : null}
    {!items.length && !window.error ? <p className="composer-mailbox__reply-empty" role="status">{window.loaded && !window.loading ? 'No replies in this mailbox' : 'Reading replies…'}</p> : null}
    {items.length ? <ol className="composer-mailbox__messages" aria-label="Direct replies">
      {items.map(item => {
        const envelope = item.envelope, open = selected?.envelope.messageId === envelope.messageId
        const speaker = { role: 'agent' as const, id: envelope.senderSessionId! }
        const identity = reading?.describeSpeaker?.(speaker, 18), name = identity?.name || speaker.id
        return <li key={envelope.messageId}>
          <MailboxRecordRow recordKey={`a2a:${envelope.messageId}`} label={name} bodyPreview={item.bodyPreview} text={undefined}
            avatar={identity?.avatar ?? <ConversationMessageAvatar speaker={speaker} name={name} size={18} providerId={identity?.providerId} project={identity?.project} />}
            metadata={<><MailboxTime value={envelope.createdAt} zoned /><DisclosureIcon size={12} aria-hidden="true" /></>} expanded={open} {...(open ? { controls: detailId } : {})}
            onOpen={() => setSelected(open ? undefined : item)} />
          {open ? <div className="composer-mailbox__reply-body" id={detailId}>
            <MailboxReplyBody item={item} active={active} readMessage={readMessage} reading={reading} onCopy={onCopy} />
          </div> : null}
        </li>
      })}
    </ol> : null}
    {window.nextCursor !== null ? <button type="button" className="composer-tool" disabled={window.loading} onClick={() => void window.loadEarlier()}>Read earlier replies</button> : null}
  </section>
}
