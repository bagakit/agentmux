import { conversationQuotePreview } from '@agentmux/core/conversation-quote'
import { useId, useState, type MouseEvent, type ReactNode } from 'react'
import type { AgentInputMailboxItem } from '@agentmux/core/agent-input-mailbox'
import { agentPromptLogicalInputId } from '@agentmux/core/prompt-condition'
import { originalInputAcceptance } from '@agentmux/core/input-receipt-projection'
import { sessionInputMailboxAuthor, type SessionInputGroup } from '@agentmux/core/conversation'
import { parseAgentMuxMessagePrefix } from '@agentmux/core/agent-message-render'
import { SemanticIcon } from '../theme/icons.js'
import { ConversationMessage, type ConversationContentBoundary, type ConversationMessageProps, type ConversationReadingProps } from './ConversationMessage.js'
import { ChannelProfileAvatar } from './ChannelProfileAvatar.js'
import { InputChannelSummary } from './InputChannelSummary.js'
import { MailboxRecordRow } from './MailboxRecordRow.js'
import { MessageDeliveryDisclosure, MessageDeliveryFailure } from './MessageDeliveryFailure.js'
import { presentMessageDeliveryFailure, type MessageDeliveryDiagnostic } from '../lib/message-delivery-presentation.js'
import { useClientUiPlatform } from '../platform.js'
import { inputMailboxItemKey, inputMailboxReadFailure, type useAgentInputMailbox } from '../lib/use-agent-input-mailbox.js'
import { AGENTMUX_SYSTEM_SPEAKER_ID, speakerOfUserMessage, externalSpeakerLabel, type ConversationSpeaker } from '../lib/conversation-speaker.js'
import { conversationInputTextBoundary } from '../lib/conversation-input-source.js'

export function inputMailboxPresentation(item: AgentInputMailboxItem, nativeAdmitted?: boolean): Pick<ConversationMessageProps, 'inputContext' | 'inputContextSource' | 'copyText'> & { text: string | null; previewText?: string; contentBoundary: ConversationContentBoundary; speaker: ConversationSpeaker; source: string; state: string; a2aNotificationId?: string } {
  const author = sessionInputMailboxAuthor(item)
  const speaker = author.kind === 'system' ? { role: 'system' as const, id: AGENTMUX_SYSTEM_SPEAKER_ID } : speakerOfUserMessage({ author })
  if (item.kind === 'controlled') {
    const original = item.intent.source, sender = item.message?.sender
    const originalWire = original.kind === 'message' ? original.promptWire ?? item.receipt?.admission?.admission?.intent?.prompt : undefined
    const quoted = original.kind === 'message' && item.message?.channelQuote !== undefined
    return { text: original.kind === 'prompt' ? original.prompt : quoted ? originalWire ?? null : item.message?.body ?? null,
      ...(quoted ? { previewText: item.message!.body } : {}), contentBoundary: quoted ? 'wire' : 'body', speaker,
      ...(original.kind === 'prompt' ? { inputContext: original.inputContext, inputContextSource: original.inputContextSource, ...(original.promptWire === undefined ? {} : { copyText: original.promptWire }) } : originalWire === undefined ? {} : { copyText: originalWire }),
      source: sender?.kind === 'external' ? sender.actor.application.domain : original.kind === 'prompt' ? original.sourceChannel ?? '原提交' : item.sourceChannel ?? '原消息',
      state: item.receipt || nativeAdmitted ? presentMessageDeliveryFailure({ error: null, inputReceipt: item.receipt ?? undefined, nativeAdmitted }).title : '原输入观察未确认' }
  }
  const { record } = item, admission = record?.admission
  const message = admission?.intent?.message ?? record?.launch?.message
  // Core performPromptSubmission records the original prompt body here, but a message-key producer records its rendered wire.
  return { text: message?.userContent ?? item.record?.admission?.intent?.prompt ?? item.record?.launch?.prompt ?? null,
    contentBoundary: conversationInputTextBoundary(item.key, message?.userContent !== undefined),
    inputContext: message?.inputContext, inputContextSource: message?.inputContextSource,
    ...(admission?.intent?.prompt !== undefined ? { copyText: admission.intent.prompt } : record?.launch?.prompt !== undefined ? { copyText: record.launch.prompt } : {}),
    speaker, source: message?.sourceChannel ?? '原提交', state: nativeAdmitted ? presentMessageDeliveryFailure({ error: null, nativeAdmitted }).title : item.record ? '原提交已登记' : '原提交观察未确认',
    ...(author.kind === 'system' ? { a2aNotificationId: message!.a2aNotificationId } : {}) }
}

type OriginalWait = Pick<MessageDeliveryDiagnostic, 'inputReceipt' | 'inputStopReceipt'>

export type InputMailboxRecordProps = {
  item: AgentInputMailboxItem; hostId: string; failed?: AgentInputMailboxItem | undefined
  wait?: OriginalWait | undefined
  copyDiagnostic?: ((text: string) => Promise<boolean>) | undefined
  reading?: ConversationReadingProps | undefined; onCopy?: ((text: string) => Promise<boolean>) | undefined
  compact?: boolean; expanded?: boolean; externalSelection?: boolean; detailOnly?: boolean
  group?: SessionInputGroup | undefined; local?: ReactNode; related?: ReactNode; receiptActions?: ReactNode
  /** Independent icon+tooltip row actions in compact list view. */
  actions?: ReactNode
  /** Independent icon+tooltip actions in the single-record detail header. */
  messageActions?: ReactNode
  onOpen?(key: string, event: MouseEvent<HTMLButtonElement>): void
  onExpand?(expanded: boolean): void
}

function OriginalInputFacts({ item, failed }: Pick<InputMailboxRecordProps, 'item' | 'failed'>) {
  return <>
    {failed && failed !== item ? <details className="input-mailbox__facts"><summary><span>本次读取未确认</span><SemanticIcon name="navigation.disclosure" size={12} className="input-mailbox__facts-chevron" aria-hidden="true" /></summary><pre>{JSON.stringify(failed, null, 2)}</pre></details> : null}
    <details className="input-mailbox__facts"><summary><span>原输入身份与回执</span><SemanticIcon name="navigation.disclosure" size={12} className="input-mailbox__facts-chevron" aria-hidden="true" /></summary><pre>{JSON.stringify(item, null, 2)}</pre></details>
  </>
}

/** One original journal row or its detail; source reads and selection stay with the containing surface. */
export function InputMailboxRecord({ item, hostId, failed, wait, reading, onCopy, copyDiagnostic, compact = false, expanded = false,
  externalSelection = false, detailOnly = false, group, local, related, receiptActions, actions, messageActions, onOpen, onExpand }: InputMailboxRecordProps) {
  const id = useId(), platform = useClientUiPlatform()
  const nativeAdmitted = group?.nativeAdmitted
  const key = inputMailboxItemKey(hostId, item), view = inputMailboxPresentation(item, nativeAdmitted)
  if (group) view.speaker = group.author.kind === 'system' ? { role: 'system', id: AGENTMUX_SYSTEM_SPEAKER_ID } : speakerOfUserMessage({ author: group.author })
  const author = view.speaker.role === 'external' ? externalSpeakerLabel(view.speaker) : view.speaker.role === 'agent' ? view.speaker.id : view.speaker.role === 'system' ? 'AgentMux' : view.speaker.role === 'human' ? 'Human' : 'Author unknown'
  const described = compact && view.speaker.role !== 'unknown' ? reading?.describeSpeaker?.(view.speaker, 18) : undefined
  const label = described?.name || author
  const channelContext = <InputChannelSummary speaker={view.speaker} described={described} inputs={[item]} />
  const previewText = view.previewText ?? view.text ?? group?.primary?.content ?? null
  const limit = compact ? 240 : 320
  const quotePreview = view.speaker.role === 'human' && previewText ? conversationQuotePreview(previewText, limit) : null
  const excerpt = quotePreview ?? previewText?.slice(0, limit)
  const prefix = compact ? excerpt ?? '' : ''
  const preview = quotePreview === null && compact && view.text !== null && view.contentBoundary === 'wire' ? parseAgentMuxMessagePrefix(prefix)?.body?.trim() || prefix : prefix
  const detailId = `${id}-${encodeURIComponent(key)}`
  const observed = new Date(item.recordedAt)
  const failedTarget = failed ?? item
  const readFailure = inputMailboxReadFailure(failedTarget)
  const readFailureLabel = readFailure === 'admission' ? '本次接纳读取未确认' : '本次读取未确认'
  const readFailureMessage = failedTarget.failure?.message ?? (failedTarget.kind === 'controlled' ? failedTarget.receipt?.admissionFailure?.message : undefined)
  const retained = Boolean(failed && failed !== item)
  const originalReadFailure = readFailure ? { item: failedTarget, retained } : undefined
  const receipt = item.kind === 'controlled' ? wait?.inputReceipt ?? item.receipt ?? undefined : undefined
  const inputStopReceipt = wait?.inputStopReceipt
  if (wait && receipt) view.state = presentMessageDeliveryFailure({ error: null, inputReceipt: receipt, inputStopReceipt, nativeAdmitted }).title
  const accepted = originalInputAcceptance(receipt, nativeAdmitted)
  const state = accepted === 'native-admitted' ? view.state : readFailure ? `${retained ? '此前已读 · ' : ''}${readFailureLabel}`
    : item.kind === 'controlled' ? accepted ? null : view.state
    : item.failure ? '原提交读取未确认' : !item.record ? view.state : null
  const unconfirmed = Boolean(!accepted && (readFailure || (item.kind === 'controlled' ? !receipt || receipt.status === 'unknown' : !item.record)))
  const deliveryKind = item.kind === 'controlled'
    ? presentMessageDeliveryFailure({ error: item.failure ?? null, inputReceipt: receipt, inputStopReceipt, nativeAdmitted, originalReadFailure }).kind
    : undefined
  const originalFacts = <OriginalInputFacts item={item} failed={failed} />
  const recordId = agentPromptLogicalInputId(item.kind === 'controlled' ? item.intent.key : item.key)
  const detail = expanded ? <>
    {view.text !== null ? <ConversationMessage {...reading} compact recordedIdentity detailsOnlyMetadata
      messageId={key} speaker={view.speaker} content={view.text} contentBoundary={view.contentBoundary} a2aNotificationId={view.a2aNotificationId} createdAt={item.recordedAt}
      inputContext={view.inputContext} inputContextSource={view.inputContextSource} {...(view.copyText === undefined ? {} : { copyText: view.copyText })} {...(onCopy ? { onCopy } : {})}
      {...(messageActions ? { messageActions } : {})}
      {...(compact ? { name: label, messageDetails: <><dl className="composer-mailbox__record-facts">
        <dt>Source</dt><dd>{view.source}{channelContext}</dd>
        <dt>Record</dt><dd><code>{recordId}</code></dd>
        {item.kind === 'submission' ? <><dt>Recorded state</dt><dd>{view.state}</dd></> : null}
        {readFailure && <><dt>读取状态</dt><dd>{readFailureLabel}{readFailureMessage ? ` · ${readFailureMessage}` : ''}</dd></>}
        <dt>Time</dt><dd>{observed.toLocaleString()}</dd>
      </dl>{item.kind === 'submission' ? originalFacts : null}</> } : {})} /> : null}
    {local ? <div className="composer-mailbox__local-section" data-local-retained-actions>{local}</div> : null}
    {item.kind === 'controlled' ? compact
      ? <MessageDeliveryDisclosure summary={state ?? view.state} kind={deliveryKind} preserveOnClose={Boolean(receiptActions)}>
          <MessageDeliveryFailure embedded error={item.failure ?? null} inputReceipt={receipt} inputStopReceipt={inputStopReceipt} nativeAdmitted={nativeAdmitted}
            originalReadFailure={originalReadFailure} originalActions={receiptActions} originalRecord={originalFacts}
            copyText={copyDiagnostic ?? onCopy ?? (text => platform.copyText(text, () => {}))} />
        </MessageDeliveryDisclosure>
      : <MessageDeliveryFailure compact error={item.failure ?? null} inputReceipt={receipt} inputStopReceipt={inputStopReceipt} nativeAdmitted={nativeAdmitted}
          originalReadFailure={originalReadFailure} copyText={copyDiagnostic ?? onCopy ?? (text => platform.copyText(text, () => {}))} /> : null}
    {item.kind === 'submission' && item.failure ? <p role="status">{item.failure.message}</p> : null}
    {related}
    {!compact || view.text === null && item.kind === 'submission' ? originalFacts : null}
  </> : null
  if (detailOnly) return <article className="composer-mailbox__detail" data-record-key={key}>{detail}</article>
  return <li data-input-mailbox-key={key} data-input-mailbox-kind={item.kind}>
    {compact ? <>
      <MailboxRecordRow recordKey={key} label={label} preview={preview || (view.text === null ? '原正文未随本条观察返回' : 'No text recorded.')}
        context={view.speaker.external ? channelContext : null}
        avatar={<span className="composer-mailbox__record-avatar"><ChannelProfileAvatar key={JSON.stringify([view.speaker.id, described?.channelProfile?.checkedAt])} url={described?.channelProfile?.profile?.avatarUrl} size={18}>
          {described?.avatar ?? platform.renderMessageAvatar({ speaker: view.speaker, name: label, providerId: described?.providerId, project: described?.project })}
        </ChannelProfileAvatar></span>}
        metadata={Number.isNaN(observed.getTime()) ? <span>Time not recorded</span> : <time dateTime={observed.toISOString()} title={observed.toLocaleString()}>{observed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>}
        status={state ? <span className={unconfirmed ? 'composer-mailbox__risk' : undefined}>{state}</span> : null}
        actions={actions}
        {...(externalSelection ? {} : { expanded, controls: detailId })} onOpen={onOpen!} />
      {externalSelection ? null : <div id={detailId} className="composer-mailbox__detail" hidden={!expanded}>{detail}</div>}
    </> : <>
    <div className="input-history__meta"><span data-mailbox-author>{author}</span>{view.speaker.role === 'external' && view.source === view.speaker.external?.actor.application.domain ? null : <span>{view.source}</span>}<span>{retained ? '此前已读 · ' : ''}{view.state}</span><time>{observed.toLocaleString()}</time></div>
    <p className="input-history__excerpt">{excerpt ?? '原正文未随本条观察返回'}</p>
    {readFailure ? <p className="input-history__notice" role="status" data-input-read-failure={readFailure}>{readFailureLabel}</p> : null}
    <details open={expanded} onToggle={event => onExpand?.(event.currentTarget.open)}><summary>查看原输入</summary>
      {detail}
    </details>
    </>}
  </li>
}

export type InputMailboxDisplayRow = { key: string; time: number; node: ReactNode }

/** A journal reader. Opening, copying and refreshing never dispatch an input or grant control. */
export function InputMailboxRecords({ mailbox, hostId, reading, onCopy, renderLocal, renderRelated, inputGroup, originalWait, renderRecords, refreshInParent = false, coverageInParent = false, compact = false, query = '', selection }: {
  mailbox: ReturnType<typeof useAgentInputMailbox>; hostId: string; reading?: ConversationReadingProps | undefined
  onCopy?: ((text: string) => Promise<boolean>) | undefined
  /** The containing surface already owns one refresh action for this reader. */
  refreshInParent?: boolean
  coverageInParent?: boolean
  /** Filters only loaded original bodies, using the same literal query as input history. */
  query?: string
  /** A containing reader may own detail navigation and return focus. */
  selection?: { key: string | null; onOpen(key: string, event: MouseEvent<HTMLButtonElement>): void }
  /** Use the mailbox record face while retaining this reader's original selection and details. */
  compact?: boolean
  renderRecords?(rows: readonly InputMailboxDisplayRow[], selectedDetail: ReactNode): ReactNode
  renderLocal?(item: AgentInputMailboxItem): ReactNode
  /** Original history contributions already related by Core; no identity inference here. */
  renderRelated?(item: AgentInputMailboxItem): ReactNode
  /** Core owns author consensus and source membership; receipts and actions remain original. */
  inputGroup?(item: AgentInputMailboxItem): SessionInputGroup | undefined
  originalWait?(item: AgentInputMailboxItem): OriginalWait | undefined
}) {
  const [localSelected, setSelected] = useState<string | null>(null)
  const selected = selection ? selection.key : localSelected
  let selectedDetail: ReactNode = null
  const failures = new Map(mailbox.failures.map(item => [inputMailboxItemKey(hostId,item),item]))
  const records = mailbox.items.filter(item => !query || inputMailboxPresentation(item).text?.includes(query)).map(item => {
    const key = inputMailboxItemKey(hostId, item), expanded = selected === key
    const props: InputMailboxRecordProps = { item, hostId, failed: failures.get(key), reading, onCopy, compact, expanded,
      externalSelection: Boolean(selection), wait: originalWait?.(item),
      onOpen: (key, event) => selection ? selection.onOpen(key, event) : setSelected(current => current === key ? null : key),
      onExpand: open => { if (open) setSelected(key); else if (expanded) setSelected(null) },
      local: expanded ? renderLocal?.(item) : null, related: expanded ? renderRelated?.(item) : null, group: inputGroup?.(item) }
    if (expanded) selectedDetail = <InputMailboxRecord {...props} detailOnly />
    return { key, time: item.recordedAt, node: <InputMailboxRecord key={key} {...props} /> }
  })
  return <InputMailboxFrame mailbox={mailbox} hostId={hostId} selected={Boolean(selected)} compact={compact}
    refreshInParent={refreshInParent} coverageInParent={coverageInParent}>
    {renderRecords ? renderRecords(records, selectedDetail) : records.length ? <ol className="input-history__records" aria-label="已登记的发送记录">{records.map(record => record.node)}</ol> : !mailbox.loading && mailbox.page ? <p className="input-history__notice">本次读取未返回已登记输入；未登记的原输入仍未确认。</p> : null}
  </InputMailboxFrame>
}

/** Coverage and recovery of the original reader, independent of its row composition. */
export function InputMailboxFrame({ mailbox, hostId, selected = false, compact = false,
  refreshInParent = false, coverageInParent = false, children }: {
  mailbox: ReturnType<typeof useAgentInputMailbox>; hostId: string; selected?: boolean; compact?: boolean
  refreshInParent?: boolean; coverageInParent?: boolean; children: ReactNode
}) {
  const failures = new Map(mailbox.failures.map(item => [inputMailboxItemKey(hostId, item), item]))
  const retainedPrior = mailbox.items.some(item => {
    const failed = failures.get(inputMailboxItemKey(hostId,item))
    return failed && failed !== item
  })
  return <section className="input-history input-mailbox" aria-label="发送信箱" data-input-mailbox-scope={mailbox.scope} data-compact={compact || undefined}>
    {!selected && (!compact || !refreshInParent) ? <div className="input-history__actions">{compact ? null : <strong>发送记录</strong>}{refreshInParent ? null : <button type="button" disabled={mailbox.loading} onClick={() => void mailbox.refresh()}>刷新发送记录</button>}</div> : null}
    {selected || coverageInParent ? null : <p className="input-history__coverage" role="status">{mailbox.loading ? '正在读取已登记输入…' : '已登记输入 · 更早历史未确认'}</p>}
    {mailbox.error ? <p className="input-history__notice" role="status">{mailbox.error}</p> : null}
    {!selected && compact && mailbox.failures.length ? <p className="input-history__notice" role="status">{retainedPrior ? '当前观察未确认；此前已读记录保留。' : '部分输入当前观察未确认。'}</p> : null}
    {children}
    {!selected && mailbox.hasMore ? <button type="button" disabled={mailbox.loading} onClick={() => void mailbox.loadEarlier()}>读取更早的发送记录</button> : null}
  </section>
}
