import type { DurableAgentMuxMessage } from '@agentmux/core'
import type { ConversationRef } from '@agentmux/core/conversation'
import { useEffect, useId, useState } from 'react'
import type { ConversationTimeFormatter } from '../lib/conversation-time.js'
import { useA2AMessageReader } from '../platform.js'
import { ReceiptFacts } from './ConversationA2AMetadata.js'
import { a2aDeliveryReceiptMark } from './ConversationReceiptMark.js'
import { SemanticIcon } from '../theme/icons.js'
import { ConversationDetailPopover } from './ConversationDetailPopover.js'
import { ConversationReceiptDisclosure } from './ConversationReceiptDisclosure.js'

export type DirectReceiptReading = { owner: string; message: DurableAgentMuxMessage }

export function ConversationDirectReceipt({ message, timeFormatter }: { message: DurableAgentMuxMessage; timeFormatter?: ConversationTimeFormatter | undefined }) {
  return <div className="conversation-submissions"><div className="conversation-submission">
    <ConversationReceiptDisclosure className="conversation-direct-receipt" title="原信回执" mark={a2aDeliveryReceiptMark(message.delivery.state)}>
      {() => <ReceiptFacts scope="member" message={message} timeFormatter={timeFormatter} />}
    </ConversationReceiptDisclosure>
  </div></div>
}

/** The inspector mounts on demand. Inbox notices and native adoption cannot supply this delivery. */
type InspectorProps = {
  owner: string; scope: ConversationRef; direct: { messageId: string; senderSessionId: string; recipientRunId?: string }
  message: DurableAgentMuxMessage | undefined; onRead(reading: DirectReceiptReading): void
  timeFormatter?: ConversationTimeFormatter | undefined
}
export function ConversationDirectSource(props: InspectorProps) {
  const read = useA2AMessageReader()
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const id = useId()
  const source = <><SemanticIcon name="conversation.incoming" size={14} aria-hidden="true" />直发</>
  if (!read) return <span className="conversation-a2a-kind" data-direct-message>{source}</span>
  return <><button type="button" className="conversation-a2a-kind" data-direct-message aria-label="直发 · 查看原信回执"
    aria-haspopup="dialog" aria-expanded={Boolean(anchor)} aria-controls={anchor ? id : undefined} title="查看原信回执"
    onClick={event => setAnchor(anchor ? null : event.currentTarget)}>{source}</button>
    {anchor && <ConversationDetailPopover anchor={anchor} avoidOverlapWith={anchor.closest<HTMLElement>('.log-turn')} id={id} title="原信回执" onClose={() => setAnchor(null)}>
      <ConversationDirectReceiptInspector {...props} inspect />
    </ConversationDetailPopover>}</>
}

export function ConversationDirectReceiptInspector({ owner, scope, direct, message, onRead, timeFormatter, inspect }: InspectorProps & { inspect?: boolean }) {
  const read = useA2AMessageReader()
  const [attempt, setAttempt] = useState(inspect && !message ? 1 : 0)
  const [issue, setIssue] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!read || !attempt) return
    let active = true
    setBusy(true); setIssue('')
    void Promise.resolve().then(() => read({ hostId: scope.hostId, agentSessionId: scope.agentSessionId }, direct.messageId)).then(original => {
      if (!active) return
      const envelope = original?.envelope
      if (original && envelope?.messageId === direct.messageId && envelope.sender.kind === 'agent-session' &&
        envelope.sender.agentSessionId === direct.senderSessionId && envelope.senderSessionId === direct.senderSessionId &&
        envelope.recipientSessionId === scope.agentSessionId && (!envelope.recipientRunId || envelope.recipientRunId === direct.recipientRunId) &&
        original.deliveryMode === undefined) onRead({ owner, message: original })
      else setIssue('没有找到与这条直发对应的投递记录。')
    }, () => { if (active) setIssue('暂时无法核对原信回执。') }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [attempt, read, owner, scope.hostId, scope.agentSessionId, direct.messageId, direct.senderSessionId, direct.recipientRunId, onRead])
  if (!read) return null
  return <div className="conversation-direct-receipt__inspect">
    {message ? <><span>{a2aDeliveryReceiptMark(message.delivery.state).label}</span>
      {inspect && <ReceiptFacts scope="member" message={message} timeFormatter={timeFormatter} />}</> : null}
    <button className="conversation-receipt-panel__original" type="button" aria-disabled={busy} aria-busy={busy} onClick={() => { if (!busy) setAttempt(value => value + 1) }}>
      {busy ? '正在核对' : '核对原信回执'}</button>
    {issue && <span role="status">{issue}</span>}
  </div>
}
