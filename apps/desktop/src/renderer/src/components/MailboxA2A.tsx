import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import type { AgentMuxMessageDirection, AgentMuxMessageMetadata, DurableAgentMuxMessage } from '@agentmux/core'
import { ConversationReceiptDisclosure } from '@agentmux/client-ui/components/ConversationReceiptDisclosure'
import { a2aDeliveryReceiptMark, a2aNotificationReceiptMark, type ConversationReceiptMark } from '@agentmux/client-ui/components/ConversationReceiptMark'
import { ConversationMessage, type ConversationReadingProps } from '@agentmux/client-ui/components/ConversationMessage'
import type { AgentMuxDesktopApi, OriginalOutboxApproval, SessionHistoryReference } from '../../../shared/contracts'
import { ConversationMessageAvatar } from './ConversationMessageAvatar'
import { MailboxCopyAction, MailboxDraftAction, MailboxEmpty, MailboxRecordRow, MailboxSourceNotice, MailboxTime } from './MailboxReading'

/** Delivery is an original transport fact; reading never accepts a task. */
function a2aDeliveryLabel(delivery: AgentMuxMessageMetadata['delivery']): string {
  if (delivery.state === 'queued') return delivery.reason ? 'Delivery unconfirmed' : 'Saved · delivery pending'
  if (delivery.state === 'delivered') return 'Delivered'
  if (delivery.state === 'failed') return 'Delivery failed'
  if (delivery.state === 'accepted') return 'Agent acceptance recorded'
  if (delivery.state === 'replied') return 'Reply recorded'
  if (delivery.state === 'timed-out') return 'Delivery timed out'
  if (delivery.state === 'cancelled') return 'Delivery cancelled'
  const unknown: never = delivery.state
  return unknown
}

type MessageDelivery = Pick<AgentMuxMessageMetadata, 'deliveryMode' | 'notification' | 'delivery'>

function originalOutcome(message: MessageDelivery | undefined, includeDelivered: boolean) {
  return message?.deliveryMode === 'reference' && message.delivery.state !== 'queued' &&
    (includeDelivered || message.delivery.state !== 'delivered') ? message.delivery : undefined
}

/** What a saved reference still waits for, from Core's automatic path fact; absent stays generic. */
function awaiting(message: MessageDelivery): { label: string; status: string } {
  const automatic = message.notification?.automatic
  return automatic === 'idle-queue' ? { label: 'Awaiting idle notification', status: 'Awaiting notification' }
    : automatic === 'turn-end' ? { label: 'Awaiting next turn end', status: 'Awaits turn end' }
    : automatic === 'none' ? { label: 'No automatic notification', status: 'Not notified automatically' }
    : { label: 'Awaiting notification', status: 'Awaiting notification' }
}

/** Inbox persistence and notification input do not attest original-body reading. */
export function a2aMessageDeliveryLabel(message: MessageDelivery): string {
  if (message.deliveryMode !== 'reference') return a2aDeliveryLabel(message.delivery)
  const state = message.notification?.state
  return state === 'submitted' ? 'Saved to inbox · Notification submitted'
    : state === 'unconfirmed' ? 'Saved to inbox · Notification unconfirmed'
    : state === 'inbox-only' ? 'Saved to inbox · Inbox only'
    : state === 'automatic-settled' ? 'Saved to inbox · Automatic reminders stopped'
    : state === 'not-applied' ? 'Saved to inbox · Notification not applied'
    : state === 'pending' ? message.notification?.notificationId ? 'Saved to inbox · Notification pending' : `Saved to inbox · ${awaiting(message).label}` : 'Saved to inbox'
}

/** A short list projection of the original typed fact; complete facts remain in Info. */
function a2aMessageStatus(message: MessageDelivery): string | undefined {
  if (message.deliveryMode === 'reference') {
    const state = message.notification?.state
    return state === 'unconfirmed' ? 'Notification unconfirmed'
      : state === 'inbox-only' ? 'Inbox only'
      : state === 'automatic-settled' ? 'Automatic reminders stopped'
      : state === 'not-applied' ? 'Notification not applied'
      : state === 'pending' ? message.notification?.notificationId ? 'Notification pending' : awaiting(message).status : undefined
  }
  const state = message.delivery.state
  return state === 'queued' ? message.delivery.reason ? 'Delivery unconfirmed' : 'Delivery pending'
    : state === 'failed' ? 'Delivery failed' : state === 'timed-out' ? 'Delivery timed out'
    : state === 'cancelled' ? 'Delivery cancelled' : undefined
}

function a2aMessageDeliveryReason(message: MessageDelivery): string | undefined {
  return message.deliveryMode === 'reference' ? message.notification?.reason : message.delivery.reason
}

type SubmittedNotice = { operationId?: string | undefined; resultRecordedAt?: number | undefined }
type NotificationAttempt = SubmittedNotice & { operationId: string; state: 'pending' | 'submitted' | 'unconfirmed' | 'not-applied' | 'unchecked'; reason?: string | undefined }

function observeNotification(message: MessageDelivery, attempt?: NotificationAttempt) {
  const notice = message.notification
  const exactAttempt = notice?.notificationId === attempt?.operationId ? attempt : undefined
  const otherNotification = message.deliveryMode === 'reference' && attempt && notice?.notificationId && !exactAttempt
  const priorInbox = message.deliveryMode === 'reference' && attempt && !notice?.notificationId
  const attemptLabel = exactAttempt ? `This notification: ${exactAttempt.state === 'not-applied' ? 'not applied' : exactAttempt.state === 'unchecked' ? 'receipt not checked' : exactAttempt.state}` : undefined
  const status = exactAttempt ? exactAttempt.state === 'submitted' ? undefined : attemptLabel : a2aMessageStatus(message)
  const noticeState = exactAttempt?.state ?? notice?.state
  const noticeAt = exactAttempt ? exactAttempt.resultRecordedAt : notice?.resultRecordedAt ?? undefined
  let mark: ConversationReceiptMark
  if (message.deliveryMode !== 'reference') {
    mark = message.delivery.state === 'queued' && message.delivery.reason
      ? { icon: 'status.info', label: 'Delivery unconfirmed', brief: 'Unconfirmed' }
      : a2aDeliveryReceiptMark(message.delivery.state)
  } else if (noticeState === 'unchecked') {
    mark = { icon: 'status.info', label: 'Receipt not checked', brief: 'Unchecked' }
  } else {
    mark = noticeState ? a2aNotificationReceiptMark({ state: noticeState, resultRecordedAt: noticeAt ?? null })
      : { icon: 'object.inbox', label: 'Saved to inbox' }
  }
  return { mark, otherNotification, priorInbox, status: priorInbox && status ? `Prior inbox observation: ${status[0]!.toLowerCase()}${status.slice(1)}`
    : otherNotification && status ? `Other ${status[0]!.toLowerCase()}${status.slice(1)}` : status,
    label: attemptLabel ?? a2aMessageDeliveryLabel(message), reason: exactAttempt ? exactAttempt.state === 'unconfirmed' ? exactAttempt.reason : undefined : a2aMessageDeliveryReason(message),
    operationId: notice?.notificationId,
    at: message.deliveryMode === 'reference' ? noticeAt : message.delivery.state === 'queued' ? undefined : message.delivery.at }
}

type SentReceipt = { mark: ConversationReceiptMark; label: string; detail: string; at?: number | undefined; reason?: string | undefined; operationId?: string | undefined }

/** A row's state, identity, time and reason must describe a single record. */
function sentReceipt(message: MessageDelivery, observed: ReturnType<typeof observeNotification>, submitted?: SubmittedNotice, recipientInbox?: boolean): SentReceipt {
  if (message.deliveryMode !== 'reference' && recipientInbox && message.delivery.state === 'queued') {
    return { mark: { icon: 'object.inbox', label: 'Saved to recipient inbox' }, label: 'Saved to recipient inbox', detail: 'Saved to recipient inbox' }
  }
  if (message.deliveryMode !== 'reference') return { mark: observed.mark, label: observed.status ?? observed.label, detail: observed.label,
    at: observed.at, reason: observed.reason }
  const notice = message.notification
  const confirmed = submitted ?? (notice?.state === 'submitted' ? { resultRecordedAt: notice.resultRecordedAt ?? undefined, operationId: notice.notificationId } : undefined)
  if (confirmed) return { mark: a2aNotificationReceiptMark({ state: 'submitted', resultRecordedAt: confirmed.resultRecordedAt ?? null }),
    label: 'Notification submitted', detail: 'Saved to inbox · Notification submitted', at: confirmed.resultRecordedAt, operationId: confirmed.operationId }
  return { mark: observed.mark, label: observed.status ?? 'Saved to inbox', detail: observed.label, at: observed.at, reason: observed.reason, operationId: observed.operationId }
}

export function a2aMessageKey(message: AgentMuxMessageMetadata): string { return `a2a:${message.envelope.messageId}` }

type Props = {
  reference: SessionHistoryReference
  readingIdentity?: string | undefined
  direction: AgentMuxMessageDirection
  items: readonly AgentMuxMessageMetadata[]
  selectedKey: string | null
  active: boolean
  loading: boolean
  error: string | null
  observationError: string | null
  nextCursor: number | null
  refresh(): void | Promise<void>
  loadEarlier(): void | Promise<void>
  readMessage(messageId: string): Promise<DurableAgentMuxMessage | null>
  onOpen(key: string, event: MouseEvent<HTMLButtonElement>): void
  reading?: ConversationReadingProps | undefined
  onCopy?: ((text: string) => Promise<boolean>) | undefined
  onFill?: ((text: string | (() => Promise<string>)) => Promise<string | void>) | undefined
  renderNavigation?: ((messageId: string) => ReactNode) | undefined
  renderNotification?: ((message: AgentMuxMessageMetadata | DurableAgentMuxMessage, placement: 'list' | 'detail') => ReactNode) | undefined
  notificationSubmitted?: ((message: AgentMuxMessageMetadata | DurableAgentMuxMessage) => SubmittedNotice | undefined) | undefined
  notificationAttempt?: ((message: AgentMuxMessageMetadata | DurableAgentMuxMessage) => NotificationAttempt | undefined) | undefined
  renderReplies?: ((message: DurableAgentMuxMessage) => ReactNode) | undefined
  approveOutbox?: AgentMuxDesktopApi['sessions']['approveOutboxMessage'] | undefined
}

function OutboxApproval({ reference, original, approve, onSaved }: {
  reference: SessionHistoryReference
  original: OriginalOutboxApproval
  approve: NonNullable<Props['approveOutbox']>
  onSaved(): void
}) {
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false })
  async function review() {
    setState({ busy: true })
    try {
      const result = await approve(reference, original)
      if (result.status === 'saved') onSaved()
      setState({ busy: false })
    } catch (error) {
      setState({ busy: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return <>
    <button type="button" className="composer-tool" disabled={state.busy} onClick={() => void review()}>Review one-time delivery</button>
    {state.error ? <p className="composer-mailbox__risk" role="alert">{state.error}</p> : null}
  </>
}

/** Original message reading, independent of input history, delivery and consumption. */
export function MailboxA2A(props: Props) {
  const { reference, direction, items, selectedKey, active, reading, onCopy, onFill } = props
  const selectedId = selectedKey?.startsWith('a2a:') ? selectedKey.slice(4) || undefined : undefined
  const recent = useMemo(() => selectedId ? [] : [...items].sort((a, b) => b.envelope.createdAt - a.envelope.createdAt), [items, selectedId])
  const selected = selectedId ? items.find(item => item.envelope.messageId === selectedId) : undefined
  const scope = JSON.stringify([reference.hostId, reference.agentSessionId, direction, ...(props.readingIdentity ? [props.readingIdentity] : [])])
  const generation = useRef(0)
  const owner = useMemo(() => ({}), [active, scope, selectedId, props.readMessage])
  const live = useRef<object | null>(null)
  useLayoutEffect(() => { live.current = owner; return () => { live.current = null } }, [owner])
  const isCurrent = () => active && live.current === owner
  const [detail, setDetail] = useState<{ scope: string; messageId: string; record?: DurableAgentMuxMessage; loading: boolean; error?: string }>()
  const peerId = (item: AgentMuxMessageMetadata) => direction === 'incoming' ? item.envelope.senderSessionId! : item.envelope.recipientSessionId!
  const name = (id: string) => reading?.describeSpeaker?.({ role: 'agent', id }, 18)?.name || id
  async function readOriginal(messageId: string) {
    const record = await props.readMessage(messageId)
    if (!record) throw new Error('The original message was not found in this journal. Existing reading is kept.')
    const envelope = record.envelope
    if (envelope.messageId !== messageId || envelope.sender.kind !== 'agent-session' || envelope.recipient.kind !== 'agent-session' ||
      (direction === 'incoming' ? envelope.recipientSessionId : envelope.senderSessionId) !== reference.agentSessionId)
      throw new Error('The returned message does not belong to this exact Agent and direction. Existing reading is kept.')
    return record
  }
  async function loadDetail() {
    if (!isCurrent() || !selectedId) return
    const request = ++generation.current
    setDetail(previous => ({ scope, messageId: selectedId, loading: true,
      ...(previous?.scope === scope && previous.messageId === selectedId && previous.record ? { record: previous.record } : {}) }))
    try {
      const record = await readOriginal(selectedId)
      if (isCurrent() && generation.current === request) setDetail({ scope, messageId: selectedId, record, loading: false })
    } catch (error) {
      if (isCurrent() && generation.current === request) setDetail(previous => ({ ...previous, scope, messageId: selectedId, loading: false,
        error: error instanceof Error ? error.message : String(error) }))
    }
  }
  async function readForAction(messageId: string) {
    const record = await readOriginal(messageId)
    if (!isCurrent()) throw new Error('This reading surface changed. The original message is retained; repeat the action here.')
    return record
  }
  // Re-read the selected original when its observed receipt changes. The detail can also
  // contain recipient receipts outside the list projection, so keep its record while reading.
  const selectedNotice = selected?.notification
  const selectedDelivery = selected?.delivery
  // A released automatic attempt can change only the reason between two pending snapshots.
  // Sent reads its own detail. Inbox already displays the observed list receipt directly.
  const sentPendingReason = direction === 'outgoing' && selectedNotice?.state === 'pending' ? selectedNotice.reason : undefined
  useEffect(() => {
    if (active && selectedId) void loadDetail()
    return () => { ++generation.current }
  }, [active, scope, selectedId, props.readMessage, selectedDelivery?.state, selectedDelivery?.at, selectedDelivery?.reason,
    selectedNotice?.state, selectedNotice?.notificationId, selectedNotice?.resultRecordedAt, sentPendingReason])
  const current = detail?.scope === scope && detail.messageId === selectedId ? detail : undefined
  const record = current?.record
  const detailNotice = record?.notification, listNotice = selected?.notification
  // The Sent detail uses its own read, while an observation can supply an independent confirmed submission.
  const preferListSubmission = listNotice?.state === 'submitted' && (detailNotice?.state !== 'submitted' ||
    listNotice.notificationId === detailNotice.notificationId && detailNotice.resultRecordedAt == null && listNotice.resultRecordedAt != null)
  const deliveryMessage = direction === 'outgoing' && record ? preferListSubmission ? { ...record, notification: listNotice } : record : selected ?? record
  const observed = deliveryMessage ? observeNotification(deliveryMessage, props.notificationAttempt?.(deliveryMessage)) : undefined
  const receipt = direction === 'outgoing' && deliveryMessage && observed
    ? sentReceipt(deliveryMessage, observed, props.notificationSubmitted?.(deliveryMessage), Boolean(record?.peerInbox)) : undefined
  const deliveryReason = receipt ? receipt.reason : observed?.reason
  // Both endpoints can read an original outcome independent of the notification attempt.
  const listOutcome = originalOutcome(selected, direction === 'incoming'), readOutcome = originalOutcome(record, direction === 'incoming')
  const outcome = listOutcome && (!readOutcome || listOutcome.at > readOutcome.at) ? listOutcome : readOutcome
  const transportMark = outcome ? a2aDeliveryReceiptMark(outcome.state) : receipt?.mark ?? observed?.mark
  const selectedLabel = outcome ? a2aDeliveryLabel(outcome) : receipt?.label ?? observed?.status ?? observed?.label
  const recordedReceiptTime = receipt ? receipt.at : observed?.at
  const notificationId = receipt ? receipt.operationId : deliveryMessage?.notification?.notificationId
  const issues = <>
    {props.error ? <MailboxSourceNotice title="Message reading is unconfirmed" message={props.error} action="Refresh messages" onAction={() => void props.refresh()} /> : null}
    {props.observationError ? <MailboxSourceNotice title="Automatic message updates are unavailable" message={props.observationError} action="Refresh messages" onAction={() => void props.refresh()} /> : null}
  </>
  if (selectedId) return <article className="composer-mailbox__detail" data-message-id={selectedId}>
    {issues}
    {current?.error ? <MailboxSourceNotice title="Original message reading is unconfirmed" message={current.error} action="Read original message" onAction={() => void loadDetail()} /> : null}
    {!record ? <MailboxEmpty title={current?.loading ? 'Reading original message…' : 'Original message is not yet readable'} /> : <>
      <ConversationMessage {...(reading?.describeSpeaker ? { describeSpeaker: reading.describeSpeaker } : {})}
        {...(reading?.openHttpLink ? { openHttpLink: reading.openHttpLink } : {})}
        active={active} compact recordedIdentity detailsOnlyMetadata conversationSessionId={record.envelope.recipientSessionId!}
        messageId={record.envelope.messageId} speaker={{ role: 'agent', id: record.envelope.senderSessionId! }}
        name={name(record.envelope.senderSessionId!)} content={record.envelope.body} copyText={record.envelope.body} contentBoundary="body"
        createdAt={record.envelope.createdAt} {...(onCopy ? { onCopy } : {})}
        messageHeaderTime={<div className="log-turn__time composer-mailbox__record-clock"><MailboxTime value={record.envelope.createdAt} />
          {transportMark && selectedLabel && <ConversationReceiptDisclosure key={record.envelope.messageId} className="composer-mailbox__receipt" title="Message receipt"
            mark={{ ...transportMark, label: selectedLabel, ...(transportMark.brief ? { brief: selectedLabel } : {}) }}>
            {() => <dl className="conversation-receipt-panel__facts">
              {direction === 'outgoing' && <><dt>To</dt><dd>{name(record.envelope.recipientSessionId!)}</dd></>}
              {outcome && <><dt>Original delivery</dt><dd>{selectedLabel}</dd>
                <dt>Delivery recorded</dt><dd><MailboxTime value={outcome.at} complete zoned /></dd>
                {outcome.reason && <><dt>Delivery reason</dt><dd>{outcome.reason}</dd></>}</>}
              <dt>{deliveryMessage?.deliveryMode === 'reference' ? 'Notification' : 'Delivery'}</dt><dd>{receipt?.detail ?? observed?.label}</dd>
              {recordedReceiptTime !== undefined && <><dt>Result recorded</dt><dd><MailboxTime value={recordedReceiptTime} complete zoned /></dd></>}
              {deliveryReason && <><dt>Reason</dt><dd>{deliveryReason}</dd></>}
            </dl>}
          </ConversationReceiptDisclosure>}</div>}
        messageActions={<>{props.renderNotification?.(deliveryMessage!, 'detail')}{onFill ? <MailboxDraftAction value={record.envelope.messageId} onFill={() => onFill(record.envelope.body)} /> : null}{props.renderNavigation?.(record.envelope.messageId)}</>}
        messageDetails={<dl className="composer-mailbox__record-facts">
          <dt>Source</dt><dd>Original A2A message · {reference.hostId}</dd>
          <dt>Message ID</dt><dd>{record.envelope.messageId}</dd>
          <dt>Operation</dt><dd>{record.envelope.operationId}</dd>
          <dt>From</dt><dd>{name(record.envelope.senderSessionId!)} · {record.envelope.senderSessionId}</dd>
          <dt>To</dt><dd>{name(record.envelope.recipientSessionId!)} · {record.envelope.recipientSessionId}</dd>
          <dt>Sender Run</dt><dd>{record.envelope.senderRunId ?? 'Not recorded'}</dd>
          <dt>Recipient Run</dt><dd>{record.envelope.recipientRunId ?? 'Not determined at first save'}</dd>
          <dt>Created</dt><dd><MailboxTime value={record.envelope.createdAt} complete zoned={direction === 'outgoing'} /></dd>
          {outcome && <><dt>Original delivery</dt><dd>{a2aDeliveryLabel(outcome)}</dd></>}
          {direction === 'outgoing' && record.peerInbox && deliveryMessage?.delivery.state !== 'queued' ? <><dt>Recipient inbox</dt><dd>Saved to recipient inbox</dd></> : null}
          <dt>{!receipt && observed?.otherNotification ? 'Other notification' : !receipt && observed?.priorInbox ? 'Prior inbox observation' : deliveryMessage?.deliveryMode === 'reference' ? 'Last observed notification' : 'Last observed delivery'}</dt><dd>{receipt?.detail ?? observed?.label}{deliveryReason ? ` · ${deliveryReason}` : ''}</dd>
          {receipt?.at !== undefined ? <><dt>{deliveryMessage?.deliveryMode === 'reference' ? 'Notification result recorded' : 'Delivery status recorded'}</dt><dd><MailboxTime value={receipt.at} complete zoned /></dd></> : null}
          {notificationId ? <><dt>{receipt ? 'Notification operation' : 'Notification input'}</dt><dd><code>{notificationId}</code></dd></> : null}
        </dl>} />
      {active && direction === 'outgoing' && props.approveOutbox && record.deliveryMode === 'outbox' && !record.peerInbox && record.provenance
        ? <OutboxApproval key={JSON.stringify([scope, record.envelope.operationId, record.provenance.signature])} reference={reference}
          original={{ messageId: record.envelope.messageId, operationId: record.envelope.operationId, provenance: record.provenance }} approve={props.approveOutbox}
          onSaved={() => { if (isCurrent()) { void loadDetail(); void props.refresh() } }} /> : null}
      {props.renderReplies?.(record)}
    </>}
  </article>
  return <>{issues}
    {items.length ? <ol className="composer-mailbox__messages" aria-label={direction === 'incoming' ? 'Original A2A incoming messages' : 'Original A2A outgoing messages'}>
      {recent.map(item => {
        const speaker = { role: 'agent' as const, id: peerId(item) }
        const identity = reading?.describeSpeaker?.(speaker, 18)
        const peerName = identity?.name || speaker.id
        const observed = observeNotification(item, props.notificationAttempt?.(item)), status = observed.status
        const receipt = direction === 'outgoing' ? sentReceipt(item, observed, props.notificationSubmitted?.(item)) : undefined
        const outcome = originalOutcome(item, false)
        const label = outcome ? a2aDeliveryLabel(outcome) : receipt?.label ?? status
        const statusAt = outcome?.at ?? receipt?.at
        return <li key={item.envelope.messageId}><MailboxRecordRow recordKey={a2aMessageKey(item)}
          label={`${direction === 'incoming' ? 'From' : 'To'} ${peerName}`} text={undefined} bodyPreview={item.bodyPreview}
          avatar={identity?.avatar ?? <ConversationMessageAvatar speaker={speaker} name={peerName} size={18} providerId={identity?.providerId} project={identity?.project} />}
          metadata={<MailboxTime value={item.envelope.createdAt} />}
          status={label ? <span title={outcome ? label : receipt?.detail ?? observed.label}>{label}{statusAt !== undefined ? <> · <MailboxTime value={statusAt} zoned /></> : null}</span> : null}
          onOpen={props.onOpen} actions={<>
            {props.renderNotification?.(item, 'list')}
            {onCopy ? <MailboxCopyAction value={item.envelope.messageId} onCopy={async () => onCopy((await readForAction(item.envelope.messageId)).envelope.body)} /> : null}
            {onFill ? <MailboxDraftAction value={item.envelope.messageId} onFill={() => onFill(async () => (await readForAction(item.envelope.messageId)).envelope.body)} /> : null}
            {props.renderNavigation?.(item.envelope.messageId)}
          </>} /></li>
      })}
    </ol> : props.loading ? <MailboxEmpty title="Reading original messages…" /> : !props.error ? <MailboxEmpty title={direction === 'incoming' ? 'No A2A messages received' : 'No A2A messages sent'} /> : null}
    {props.nextCursor !== null ? <button type="button" className="composer-tool" disabled={props.loading} onClick={() => void props.loadEarlier()}>Read earlier messages</button> : null}
  </>
}
