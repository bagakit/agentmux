import { capturedDirectMessage, conversationAutomaticTrigger, type ConversationRecord } from '../lib/conversation-records.js'
import { COLLECTED_REPLY_TITLE, describeCapturedConversationSource } from '../lib/conversation-sources.js'
import { ConversationSourceLabels } from './ConversationSourceLabels.js'
import type { AgentTimelineItem } from '@agentmux/core'
import { readCapturedHumanQuestionReply } from '@agentmux/core/agent-message-render'
import { ConversationMessage, type ConversationMessageProps } from './ConversationMessage.js'
import { conversationA2ANotificationId, conversationItemRef, conversationSubmissionAdopted } from '@agentmux/core/conversation'
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { conversationReplyPreview } from '../lib/conversation-reply-preview.js'
import { conversationSelectedRange } from '../lib/use-conversation-reading-selection.js'
import { conversationTimeFormatters, formatClock } from '../lib/conversation-time.js'
import { SemanticIcon } from '../theme/icons.js'
import { conversationMessageSourceKey } from '../lib/conversation-message-location.js'
import { ConversationSendReceipt, ConversationSubmissionFacts, ConversationSubmissionSummary } from './ConversationSubmissionMetadata.js'
import { useClientUiPlatform } from '../platform.js'
import { conversationSendReceiptState, resolveConversationShowSendReceipts } from '../lib/conversation-send-receipts.js'
import { conversationInputTextBoundary } from '../lib/conversation-input-source.js'
import { ConversationReplyObservationDisclosure } from './ConversationReplyObservationRows.js'
export type CapturedMessagePresentation = Pick<ConversationMessageProps, 'language' | 'detailsOnlyMetadata' | 'sourceLabelsInDetails' | 'showInputSource' | 'nativeResourceRecord' | 'readHistoryResource'> & {
  expandedContent: boolean
  inputReadPending: boolean
  renderSubmissionOriginal: NonNullable<ConversationMessageProps['renderSubmissionOriginal']>
  receiptOriginals?: ConversationMessageProps['receiptOriginals']
  bodyExpanded?: boolean
  onBodyExpandedChange(open: boolean): void
  expandedOriginals: ReadonlySet<string>
  onOriginalExpandedChange(recordId: string, open: boolean): void
}
/** Exact captured record metadata. A failed native reader cannot hide a confirmed Hook reply. */
export function CapturedConversationMessage({ item, record, inputReadPending = false, ...props }: Omit<ConversationMessageProps, 'content' | 'messageId' | 'createdAt' | 'status'> & {
  item: AgentTimelineItem
  record?: ConversationRecord
  /** A read of the already-qualified exact source, never a delivery or adoption fact. */
  inputReadPending?: boolean
}) {
  const renderClock = conversationTimeFormatters(props.timeFormatter).clock
  const showSendReceipts = resolveConversationShowSendReceipts(useClientUiPlatform().conversationShowSendReceipts)
  const source = describeCapturedConversationSource(item.source)
  const itemRef = record ? conversationItemRef(record) : conversationItemRef({ agentSessionId: item.agentSessionId, ...(props.executionHostId ? { executionHostId: props.executionHostId } : {}), source: { kind: 'captured', recordId: item.id } })
  const submission = record?.original.kind === 'captured' && record.role === 'message' && item.kind === 'user_message' && item.source === 'user'
  const originalSubmission = submission ? record?.records?.find(source => source.original.kind === 'captured' && source.original.item.id === item.id && source.original.item.agentSessionId === item.agentSessionId) : undefined
  const sendReceipt = originalSubmission && item.inputRef ? originalSubmission : undefined
  const nativeAccepted = !!record && !!sendReceipt && conversationSubmissionAdopted(record, sendReceipt)
  const confirmed = sendReceipt && conversationSendReceiptState(sendReceipt, nativeAccepted).confirmed
  const a2aNotificationId = conversationA2ANotificationId({ original: { kind: 'captured', item } })
  const direct = capturedDirectMessage(item, props.conversationSessionId ?? item.agentSessionId)
  const speaker = props.speaker ?? record?.speaker ?? (!record && direct ? { role: 'agent' as const, id: direct.senderSessionId } : undefined)
  const input = record?.input ?? item
  const trigger = conversationAutomaticTrigger(input.declaredTrigger, speaker)
  const primary = !props.expandedContent && sendReceipt && (direct || trigger || (item.inputRef?.kind === 'prompt' && speaker?.role === 'human'))
  const observation = record?.role === 'observation'
  const eventTitle = !a2aNotificationId && (item.kind === 'system_message' || item.declaredTrigger) ? item.title : undefined
  const answers = record?.input?.questionAnswers ?? readCapturedHumanQuestionReply(item)?.answers
  const message = <ConversationMessage {...(eventTitle ? { recordTitle: eventTitle } : {})} {...props} {...(speaker ? { speaker } : {})}
    {...(direct ? { directMessage: direct, conversationSessionId: props.conversationSessionId ?? item.agentSessionId } : {})} sendReceipt={Boolean(sendReceipt && !primary)} {...(primary && !direct ? { primarySubmission: { record: sendReceipt, nativeAccepted } } : {})} {...(record?.executionHostId ? { executionHostId: record.executionHostId } : {})} sources={record?.sources ?? props.sources}
    {...(observation ? { recordedIdentity: true, originalRole: 'observation' as const } : {})} {...(record?.event ? { conversationEvent: record.event } : {})} {...(itemRef ? { itemRef } : {})} {...(record?.input ? { inputSource: record.input.source, publicContent: record.input.publicContent } : {})} messageId={record?.input?.id ?? (record?.source.kind === 'native' && a2aNotificationId ? record.id : item.id)} content={record?.contentParts ?? item.content ?? ''} status={item.inputSubmission ? item.status : record?.input?.deliveryStatus ?? item.status} createdAt={item.createdAt}
    declaredTrigger={item.kind === 'user_message' ? input.declaredTrigger : undefined}
    {...(answers ? { questionAnswers: answers } : {})}
    {...(input.inputContext ? { inputContext: input.inputContext, inputContextSource: input.inputContextSource } : {})}
    a2aNotificationId={a2aNotificationId} notificationRecords={record?.records} contentBoundary={a2aNotificationId ? 'wire'
      : conversationInputTextBoundary(input.inputRef, item.kind === 'user_message' && input.publicContent === 'confirmed', item.authorExternal !== undefined, props.contentBoundary)}
    {...(originalSubmission ? { messageStatus: <>{!primary && <ConversationSubmissionSummary record={originalSubmission} renderClock={renderClock} showTime={false} attentionOnly={props.detailsOnlyMetadata} active={showSendReceipts && props.active !== false && !confirmed && !props.expandedContent} />}{showSendReceipts && inputReadPending && props.active !== false && !confirmed && !props.expandedContent ? <span role="status" aria-label="正在读取对应来源"><SemanticIcon name="status.loading" animation="spin" size={12} aria-hidden="true" /></span> : null}{props.messageStatus}</> } : {})}
    {...(primary && direct ? { capturedAgentSubmission: sendReceipt } : {})}
    messageDetails={<>{originalSubmission ? <ConversationSubmissionFacts record={originalSubmission} /> : <dl className="conversation-input-details__facts">
      <dt>记录方式</dt><dd>{source.label}</dd>
      <dt>来源说明</dt><dd>{source.description}</dd>
      <dt>原来源类型</dt><dd><code>{item.source}</code></dd>
      {record?.role === 'observation' && record.author?.kind === 'unknown' ? <><dt>回复作者</dt><dd>原事件未记录回复作者；所属会话不单独证明正文作者。</dd></> : null}
      <dt>Captured record</dt><dd><code>{item.id}</code></dd>
      <dt>Session</dt><dd><code>{item.agentSessionId}</code></dd>
      {item.eventName ? <><dt>原事件</dt><dd>{item.eventName}</dd></> : null}
    </dl>}{props.messageDetails}</>} />
  const presented = sendReceipt && !primary && !props.expandedContent ? <ConversationSendReceipt record={sendReceipt} nativeAccepted={nativeAccepted}
    active={props.active !== false} renderClock={renderClock} reveal={props.located === true}
    {...(props.bodyExpanded === undefined ? {} : { open: props.bodyExpanded })}
    {...(props.onBodyExpandedChange ? { onOpenChange: props.onBodyExpandedChange } : {})}>{message}</ConversationSendReceipt> : message
  // A source already contained by its original-record disclosure can show its body directly.
  return observation && record.event
    ? <ReplyObservation language={props.language} key={JSON.stringify([item.agentSessionId, item.source, item.id])} item={item} active={props.active !== false} reveal={props.located === true} sources={record.sources} sourceLabelsInDetails={props.sourceLabelsInDetails}>{presented}</ReplyObservation>
    : presented
}

function ReplyObservation({ language, item, active, reveal, children, sources, sourceLabelsInDetails }: { language?: ConversationMessageProps['language']; item: AgentTimelineItem; active: boolean; reveal: boolean; children: ReactNode; sources?: import('../lib/conversation-sources.js').ConversationSources | undefined; sourceLabelsInDetails?: boolean | undefined }) {
  const english = language === 'en'
  const disclosure = useContext(ConversationReplyObservationDisclosure)
  const position = disclosure?.position
  const [choice, setChoice] = useState<boolean>()
  const [readOnce, setReadOnce] = useState(false)
  const [, selectionChanged] = useState(0)
  const body = useRef<HTMLDivElement>(null)
  const bodyId = useId()
  useLayoutEffect(() => { if (reveal) { setChoice(true); setReadOnce(true) } }, [reveal, disclosure?.request])
  const document = body.current?.ownerDocument
  const selection = document?.defaultView?.getSelection()
  let selected = false
  if (body.current) {
    try { selected = conversationSelectedRange(selection)?.intersectsNode(body.current) ?? false } catch { selected = true }
  }
  const expanded = choice ?? selected
  useEffect(() => {
    if (!selected || !document) return
    const update = () => selectionChanged(value => value + 1)
    document.addEventListener('selectionchange', update)
    return () => document.removeEventListener('selectionchange', update)
  }, [selected, document])
  const heldPreview = useRef({ text: '', hasOriginal: false })
  const preview = useMemo(() => active ? {
    text: position ? '' : conversationReplyPreview(item.content ?? ''), hasOriginal: /\S/u.test(item.content ?? '')
  } : heldPreview.current, [active, item.content, position])
  useEffect(() => { if (active) heldPreview.current = preview }, [active, preview])
  return <div className="conversation-reply-observation" data-captured-reply-observation={item.id} tabIndex={-1}
    data-message-source-key={conversationMessageSourceKey(item.agentSessionId, { kind: 'captured', recordId: item.id })}>
    <div className="conversation-reply-observation__controls">
      <button type="button" className="conversation-reply-observation__toggle" aria-expanded={expanded} aria-controls={bodyId}
        aria-label={english ? `${expanded ? 'Collapse' : 'Expand'} reply snapshot${position ? ' ' + position : ''}` : position ? `${expanded ? '收起' : '展开'}第 ${position} 条快照` : expanded ? '收起采集内容' : '展开采集内容'}
        onClick={event => {
          const open = !expanded
          setChoice(open)
          if (open) setReadOnce(true)
          if (open || event.currentTarget.ownerDocument.activeElement !== event.currentTarget) {
            disclosure?.onOriginalToggle(open)
          }
        }} onBlur={() => { if (!expanded) disclosure?.onOriginalToggle(false) }}>
        <span className="conversation-reply-observation__node"><SemanticIcon name="navigation.disclosure" size={12} aria-hidden="true" /></span>
        {position ? <span>{english ? 'Original' : '原记录'} {position}</span>
          : <ConversationSourceLabels language={language} sources={sourceLabelsInDetails && sources?.main ? { ...sources.main, labels: [] } : sources?.main} observation={sources?.collectedReply ?? COLLECTED_REPLY_TITLE} />}
        <time>{formatClock(item.createdAt)}</time>
        {!position && !expanded && preview.text ? <span className="conversation-reply-observation__preview">{preview.text}</span> : null}
        {!expanded && preview.hasOriginal ? <span className="conversation-reply-observation__expand">{english ? 'Show original' : '展开原文'}</span> : null}
      </button>
      {!expanded && item.status !== 'complete' ? <span role="status" data-status={item.status}>{english ? (item.status === 'failed' ? 'Recording failed' : 'Recording') : item.status === 'failed' ? '记录失败' : '记录中'}</span> : null}
    </div>
    <div ref={body} id={bodyId} className="conversation-reply-observation__body" hidden={!expanded} inert={!expanded}>{expanded || readOnce ? children : null}</div>
  </div>
}
