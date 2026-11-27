import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { ConversationSourceRecord, ConversationItemRef } from '@agentmux/core/conversation'
import { conversationMessageSourceKey } from '../lib/conversation-message-location.js'
import type { ConversationReceiptMark } from './ConversationReceiptMark.js'
import { ConversationReceiptDisclosure } from './ConversationReceiptDisclosure.js'
import { ConversationToolPayload } from './ConversationToolPayload.js'

/** Opening source details reads only the notice. Its original messages require their own explicit disclosure. */
export function ConversationNotificationDetails({ notificationId, savedOrigin, renderOriginals, protocol, mark, receipt, receiptTitle, records = [], locatedSourceKey, children }: {
  mark?: ConversationReceiptMark | undefined; receipt?: ReactNode; receiptTitle?: string | undefined; notificationId: string; savedOrigin?: ConversationItemRef | undefined; protocol?: string | undefined; records?: readonly ConversationSourceRecord[] | undefined
  renderOriginals?: (open: boolean) => ReactNode; locatedSourceKey?: string | null | undefined; children?: ReactNode
}) {
  const located = records.some(record => record.reference && conversationMessageSourceKey(record.reference.agentSessionId, record.reference.source) === locatedSourceKey)
  const sourceWithProtocol = mark !== undefined && protocol !== undefined
  const revealProtocol = located && sourceWithProtocol
  const [originalsOpen, setOriginalsOpen] = useState(false)
  const [protocolOpen, setProtocolOpen] = useState(revealProtocol)
  useEffect(() => { if (revealProtocol) setProtocolOpen(true) }, [revealProtocol, locatedSourceKey])
  const identity = useMemo(() => ({}), [notificationId, protocol])
  const identityFacts = <dl className="conversation-a2a-notice__facts">
    <dt>通知来源</dt><dd>AgentMux</dd>
    {savedOrigin && <><dt>原通知</dt><dd><code>{savedOrigin.source.recordId}</code></dd></>}
    <dt>通知 ID</dt><dd><code>{notificationId}</code></dd>
  </dl>
  return <ConversationReceiptDisclosure className="conversation-a2a-notice__details" title={receiptTitle ?? (mark ? '回执详情' : '通知来源')}
    mark={mark} summary={savedOrigin ? '通知已采用 · 查看来源' : '通知与来源'} reveal={located ? locatedSourceKey : null}>
    {open => {
      const originals = records.map(record => <Original key={record.id} record={record} locatedSourceKey={locatedSourceKey} active={open} />)
      return <>
        {receipt}
        {renderOriginals && <details className="conversation-original-record" open={originalsOpen} onToggle={event => setOriginalsOpen(event.currentTarget.open)}>
          <summary>查看原信</summary>{originalsOpen && renderOriginals(open)}
        </details>}
        {!sourceWithProtocol && <>{identityFacts}{children}</>}
        {protocol !== undefined && <details className="conversation-a2a-notice__protocol" open={protocolOpen} onToggle={event => {
          if (event.target === event.currentTarget) setProtocolOpen(event.currentTarget.open)
        }}>
          <summary>原始协议</summary>
          {sourceWithProtocol && <>{identityFacts}{children}</>}
          <ConversationToolPayload text={protocol} identity={identity} sourceIdentity={identity} copyLabel="Copy notification protocol" />
          {sourceWithProtocol && originals}
        </details>}
        {!sourceWithProtocol && originals}
      </>
    }}
  </ConversationReceiptDisclosure>
}

function Original({ record, locatedSourceKey, active }: { record: ConversationSourceRecord; locatedSourceKey?: string | null | undefined; active: boolean }) {
  const reference = record.reference
  const sourceKey = reference ? conversationMessageSourceKey(reference.agentSessionId, reference.source) : null
  const located = Boolean(sourceKey && sourceKey === locatedSourceKey)
  const [open, setOpen] = useState(located)
  const [presented, setPresented] = useState(located)
  const show = active && open || presented
  const identity = useMemo(() => ({}), [record.id, record.revision])
  const text = useMemo(() => show ? JSON.stringify(record.original.item, null, 2) : '', [show, record.original.item])
  useEffect(() => { if (located) setOpen(true) }, [located, locatedSourceKey])
  useEffect(() => { if (active && open) setPresented(true) }, [active, open])
  return <details className="conversation-original-record" data-message-source-key={sourceKey} data-original-contribution={record.id}
    open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{record.original.kind === 'native' ? '原生记录' : '提交记录'} · {record.original.item.id}</summary>
    {show ? <ConversationToolPayload text={text} identity={identity} sourceIdentity={identity} copyLabel="Copy original record" /> : null}
  </details>
}
