import { a2aDeliveryReceiptMark, a2aNotificationSubmittedAt } from '../lib/a2a-receipt-mark.js'
import type { DurableAgentMuxMessage } from '@agentmux/core'
import type { AgentMuxMessagePrefix } from '@agentmux/core/agent-message-render'
import type { ConversationRef } from '@agentmux/core/conversation'
import { useCallback, useEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { useA2AMessageReader } from '../platform.js'
import { ConversationA2ATiming, ConversationA2ADetails, ConversationA2ASendTime, ReceiptFacts, originalReceiptMark, originalNotice } from './ConversationA2AMetadata.js'
import type { ConversationReceiptMark } from './ConversationReceiptMark.js'
import { SemanticIcon } from '../theme/icons.js'
import { ConversationMessage } from './ConversationMessage.js'

type Reference = Extract<AgentMuxMessagePrefix, { kind: 'references' }>['references'][number]
type Reading = Pick<ComponentProps<typeof ConversationMessage>, 'active' | 'describeSpeaker' | 'workspaceRoot' | 'homeDir' | 'openWorkspaceFile' | 'readPastedImage' | 'openHttpLink' | 'timeFormatter'>

type NoticeDetails = (mark: ConversationReceiptMark, receipt?: ReactNode, title?: string) => ReactNode
type Receipt = { message: DurableAgentMuxMessage; refresh(): void; refreshing: boolean; error?: string | undefined }

function NoticeReceipt({ receipt, notificationId, timeFormatter, renderNoticeDetails, scope }: {
  receipt?: Receipt | undefined; notificationId?: string | undefined; timeFormatter?: Reading['timeFormatter']; renderNoticeDetails?: NoticeDetails | undefined; scope: 'letter' | 'batch'
}) {
  const props = receipt && { message: receipt.message, notificationId, timeFormatter }
  const notice = props && originalNotice(props)
  const checkNotice = a2aNotificationSubmittedAt(notice) === undefined
  const mark: ConversationReceiptMark = props ? originalReceiptMark({ ...props, scope })
    : { icon: 'status.info', label: scope === 'batch' ? '本批通知' : '查看通知记录' }
  const facts = props && <ReceiptFacts {...props} scope={scope} />
  return <>{renderNoticeDetails ? renderNoticeDetails(mark, facts, scope === 'batch' ? mark.label : undefined)
    : props && <ConversationA2ATiming {...props} scope={scope} />}
    {receipt && props && (checkNotice || scope === 'letter' && receipt.error) &&
      <button type="button" className="conversation-a2a-timing__refresh" aria-label={checkNotice ? "核对通知状态" : "核对回执"} aria-busy={receipt.refreshing}
        title={checkNotice ? '重新读取本次通知的记录' : '重新读取本封原信的回执'} onClick={receipt.refresh}>{receipt.refreshing ? '正在核对' : checkNotice ? '核对通知' : '核对回执'}</button>}
    {scope === 'letter' && receipt?.error && <span className="conversation-a2a-timing__issue" role="status">回执核对失败 · {receipt.error}</span>}
  </>
}

/** A batch shares one notification. Each original still owns its individual read, retry, and processing receipt. */
export function ConversationA2AReferences({ references, scope, renderNoticeDetails, ...reading }: Reading & {
  references: readonly Reference[]; scope?: ConversationRef | undefined; notificationId?: string | undefined; renderNoticeDetails?: NoticeDetails | undefined
}) {
  const read = useA2AMessageReader()
  const batch = references.length > 1
  const subjects = JSON.stringify(references.map(r => [r.declaredMessageId, r.declaredAgentSessionId]))
  const owner = useMemo(() => ({}), [read, scope?.hostId, scope?.agentSessionId, reading.notificationId, subjects])
  const [sample, setSample] = useState<{ owner: object; receipt: Receipt }>()
  const publish = useCallback((receipt: Receipt) => {
    setSample(previous => {
      if (previous?.owner === owner && previous.receipt.message.envelope.messageId !== receipt.message.envelope.messageId) {
        const known = originalNotice({ message: previous.receipt.message, notificationId: reading.notificationId })
        const next = originalNotice({ message: receipt.message, notificationId: reading.notificationId })
        // A late member can supply the exact result when the first readable original lacked it.
        if (!next || known && (known.state === 'submitted' || known.state === 'not-applied' || next.resultRecordedAt == null)) return previous
      }
      return { owner, receipt }
    })
  }, [owner, reading.notificationId])
  return <section className="conversation-a2a-originals" data-mail-batch={batch || undefined} aria-label="Original A2A messages">
    {batch && <header className="conversation-a2a-batch__head">
      <span className="conversation-a2a-kind"><SemanticIcon name="object.mail" size={14} aria-hidden="true" />同批来信 <small>{references.length} 封</small></span>
      <div className="conversation-a2a-batch__receipt"><NoticeReceipt scope="batch" receipt={sample?.owner === owner ? sample.receipt : undefined}
        {...reading} renderNoticeDetails={renderNoticeDetails} /></div>
    </header>}
    {references.map((reference, index) => <Original key={JSON.stringify([reference.declaredMessageId, index])} reference={reference} scope={scope}
      publish={batch ? publish : undefined} renderNoticeDetails={batch ? undefined : renderNoticeDetails} {...reading} />)}
  </section>
}

function Original({ reference, scope, notificationId, active = true, renderNoticeDetails, publish, ...reading }: Reading & {
  reference: Reference; scope?: ConversationRef | undefined; notificationId?: string | undefined; renderNoticeDetails?: NoticeDetails | undefined; publish?: ((receipt: Receipt) => void) | undefined
}) {
  const read = useA2AMessageReader()
  const owner = useMemo(() => ({}), [read, scope?.hostId, scope?.agentSessionId, reference.declaredMessageId, reference.declaredAgentSessionId, notificationId])
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<{ owner: object; attempt: number; message?: DurableAgentMuxMessage; error?: string }>({ owner, attempt })
  const current = state.owner === owner ? state : undefined
  useEffect(() => {
    if (!active || !read || !scope || current?.message && current.attempt === attempt) return
    let retained = true
    setState(previous => previous.owner === owner && previous.message ? previous : { owner, attempt })
    const failed = (error: string) => setState(previous => previous.owner === owner && previous.message
      ? { ...previous, attempt, error } : { owner, attempt, error })
    // The effect belongs to one original Host/participant/MID and is invalidated on hide or replacement.
    void Promise.resolve().then(() => read({ hostId: scope.hostId, agentSessionId: scope.agentSessionId }, reference.declaredMessageId, notificationId)).then(message => {
      if (!retained) return
      const envelope = message?.envelope
      if (!envelope) failed('在原 Host 查不到这封信。')
      else if (envelope.messageId !== reference.declaredMessageId || envelope.recipientSessionId !== scope.agentSessionId ||
        envelope.sender.kind !== 'agent-session' || envelope.sender.agentSessionId !== reference.declaredAgentSessionId || envelope.senderSessionId !== envelope.sender.agentSessionId) {
        failed('查到的原信与引用身份不符。')
      } else setState({ owner, attempt, message: message! })
    }, failure => { if (retained) failed(failure instanceof Error ? failure.message : '原信暂时无法读取。') })
    return () => { retained = false }
  }, [owner, active, attempt])
  const refresh = useCallback(() => setAttempt(value => value + 1), [])
  const receipt = useMemo<Receipt | undefined>(() => current?.message
    ? { message: current.message, refresh, refreshing: current.attempt !== attempt, error: current.error } : undefined, [current, attempt, refresh])
  useEffect(() => { if (receipt && publish) publish(receipt) }, [receipt, publish])
  const envelope = current?.message?.envelope
  const metadata = current?.message && { message: current.message, notificationId, timeFormatter: reading.timeFormatter }
  const notice = metadata && originalNotice(metadata)
  const delivery = metadata?.message.delivery.state
  const showMemberReceipt = !notice || delivery && delivery !== 'queued' && (
    a2aNotificationSubmittedAt(notice) === undefined || Boolean(a2aDeliveryReceiptMark(delivery).brief)
  )
  return <div data-a2a-original-message-id={envelope?.messageId}>
    {envelope && scope && metadata ? <ConversationMessage {...reading} active={active} recordedIdentity expandedContent contextInDetails
      conversationSessionId={scope.agentSessionId} executionHostId={scope.hostId} messageId={envelope.messageId}
      speaker={{ role: 'agent', id: envelope.senderSessionId!, inboxSender: envelope.senderRuntimeId ? { runtimeId: envelope.senderRuntimeId } : {} }} content={envelope.body} contentBoundary="body" createdAt={envelope.createdAt}
      messageBadge={!publish && <span className="conversation-a2a-kind"><SemanticIcon name="object.mail" size={14} aria-hidden="true" />来信</span>}
      messageHeaderTime={<ConversationA2ASendTime {...metadata} />}
      messageDetails={<ConversationA2ADetails {...metadata} hostId={scope.hostId} onRefresh={refresh} refreshing={receipt?.refreshing} readIssue={current?.error} />} />
    : <div className="conversation-a2a-originals__pending" data-a2a-reference-id={reference.declaredMessageId}>
      <span>引用的发件人 <code>{reference.declaredAgentSessionId}</code> · 原信 <code>{reference.declaredMessageId}</code></span>
      <p role="status">{current?.error ?? (!scope ? '原信 Host 尚未确认。' : read ? '正在读取原信…' : '此客户端的原信读取服务不可用。')}</p>
      {current?.error && read ? <button type="button" className="small-button" onClick={refresh}>重新读取原信</button> : null}
    </div>}
    {publish && receipt?.error && <div className="conversation-a2a-timing">
      <span role="status">回执核对失败 · {receipt.error}</span>
      <button type="button" className="conversation-a2a-timing__refresh" onClick={refresh} aria-busy={receipt.refreshing}>{receipt.refreshing ? '正在核对' : '核对回执'}</button>
    </div>}
    {publish && metadata && showMemberReceipt &&
      <div className="conversation-a2a-letter__mark"><ConversationA2ATiming {...metadata} scope="member" /></div>}
    {!publish && <div className="conversation-a2a-letter__mark" aria-label="消息通知与处理回执">
      <NoticeReceipt scope="letter" receipt={receipt} notificationId={notificationId} timeFormatter={reading.timeFormatter} renderNoticeDetails={renderNoticeDetails} />
    </div>}
  </div>
}
