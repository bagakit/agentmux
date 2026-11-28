import type { ConversationSourceRecord } from '@agentmux/core/conversation'
import type { ReactNode } from 'react'
import { describeConversationInputSource } from '../lib/conversation-input-source.js'
import { looksLikeMarkdown } from '../lib/agent-markdown.js'
import { splitPastedImageReferences } from '../lib/pasted-image-reference.js'
import { splitObjectLinkReferences } from '../lib/object-link-reference.js'
import { ConversationOriginalJsonDisclosure } from './ConversationOriginalRecords.js'
import { ConversationMessageDisclosure } from './ConversationMessageDisclosure.js'
import { conversationMessageSourceKey } from '../lib/conversation-message-location.js'
import type { AgentInputSubmissionObservation, AgentTimelineItem } from '@agentmux/core'
import type { ConversationReceiptMark } from './ConversationReceiptMark.js'
import { ConversationLinkedReceipt } from './ConversationLinkedReceipt.js'
import { useClientUiPlatform } from '../platform.js'
import { conversationSendReceiptPresentation, conversationSendReceiptState } from '../lib/conversation-send-receipts.js'
import { SemanticIcon } from '../theme/icons.js'
import { ConversationRetainedDetails } from './ConversationRetainedDetails.js'
import { useVisibleWork } from '../lib/use-visible-work.js'

const inputStatus: Record<AgentInputSubmissionObservation['status'], string> = {
  waiting: '已保存 · 等待 Agent', stopped: '已保存 · 已停止等待', 'terminal-confirmed': '已送入终端 · Agent 接收未确认',
  admitted: 'Agent 已接收', 'launch-carried': '恢复启动已携带消息 · Agent 接收未确认', 'not-applied': '未送达 Agent', unknown: '已保存 · 送达 Agent 未确认'
}
const inputAttention: Record<AgentInputSubmissionObservation['status'], string | null> = {
  waiting: '等待 Agent', stopped: '已停止等待', 'terminal-confirmed': 'Agent 接收待核实',
  admitted: null, 'launch-carried': 'Agent 接收待核实', 'not-applied': '未送达 Agent', unknown: '送达待核实'
}
const sentAsReferences = '已按文件引用发送'
const terminalReferences = '已按文件引用送入终端 · Agent 接收待核实'
const unavailableImageLabel = (index: number) => `第 ${index} 张图片无法发送`
const replaceImageHint = '可从发送队列移回草稿后替换'

function inputMark(item: AgentTimelineItem, confirmed: boolean, sending = false): ConversationReceiptMark {
  if (item.externalInput?.state === 'refused') return { icon: 'status.failed', label: '未提交 Agent · 请求被拒绝', brief: '未提交', failed: true }
  if (item.inputSubmission?.status === 'not-applied') return { icon: 'status.failed', label: inputStatus['not-applied'], brief: '未送达', failed: true }
  if (confirmed && item.status !== 'failed' && item.inputSubmission?.imageDelivery === 'file-references') {
    return { icon: 'conversation.delivery-admitted', label: sentAsReferences, brief: '文件引用' }
  }
  if (confirmed) return { icon: 'conversation.delivery-admitted', label: inputStatus.admitted,
    ...(item.status === 'failed' ? { label: inputStatus.admitted + ' · 原提交记录失败', brief: '记录失败' } : {}) }
  if (item.status === 'failed') return { icon: 'status.failed', label: '原提交记录失败', brief: '记录失败', failed: true }
  if (item.inputSubmission?.unavailableImage !== undefined) return {
    icon: 'status.failed', label: unavailableImageLabel(item.inputSubmission.unavailableImage), hint: replaceImageHint, brief: '需换图', failed: true
  }
  if (item.inputSubmission?.imageDelivery === 'file-references') return {
    icon: 'conversation.delivery-unconfirmed', label: terminalReferences, brief: '文件引用', unconfirmed: true
  }
  if (item.inputSubmission?.observation === 'rejoin-needed') return { icon: 'conversation.delivery-unconfirmed', label: '原输入观察需要重新接入', brief: '待核实', unconfirmed: true }
  switch (item.inputSubmission?.status) {
    case 'waiting': return sending ? { icon: 'conversation.delivery-sending', label: '发送中 · 等待 Agent 接收', sending: true } : { icon: 'conversation.delivery-waiting', label: '等待 Agent 接收' }
    case 'stopped': return { icon: 'status.paused', label: inputStatus.stopped, brief: '已停止' }
    case 'terminal-confirmed': return { icon: 'conversation.delivery-unconfirmed', label: inputStatus['terminal-confirmed'], unconfirmed: true }
    default: return { icon: 'conversation.delivery-unconfirmed', label: item.inputSubmission ? inputStatus[item.inputSubmission.status] : '原输入状态未确认', brief: '待核实', unconfirmed: true }
  }
}

/** Bound work to the preview; the original reader retains the complete content. */
export const conversationSubmissionPreview = (text: string, limit = 160) => text.slice(0, limit).replace(/\s+/gu, ' ').trim()

export type ConversationReceiptOriginals = { content: ReactNode; locatedKey?: string | undefined; contentDiffers?: true }

function SubmissionRecordDetails({ item, clock, originals }: { item: AgentTimelineItem; clock: string; originals?: ConversationReceiptOriginals | undefined }) {
  const origin = describeConversationInputSource({ kind: 'captured', submissionId: item.id,
    ...(item.sourceChannel ? { channel: item.sourceChannel } : {}), ...(item.sourceDevice ? { device: item.sourceDevice } : {}) })
  const source = [item.sourceChannel && origin.channelLabel, origin.device?.name].filter(Boolean).join(' · ')
  return <><dl className="conversation-receipt-panel__facts"><dt>原发送时间</dt><dd>{clock}</dd>
    {source ? <><dt>发送来源</dt><dd>{source}</dd></> : null}</dl>
    <ConversationOriginalJsonDisclosure item={item} />{originals?.content}</>
}

/** The captured source is already the readable message. Open only its receipt and record details. */
export function ConversationPrimaryReceipt({ record, nativeAccepted, active, renderClock, originals }: {
  record: ConversationSourceRecord; nativeAccepted: boolean; active: boolean; renderClock(time: number): string
  originals?: ConversationReceiptOriginals | undefined
}) {
  const platform = useClientUiPlatform()
  if (record.original.kind !== 'captured') return null
  const item = record.original.item
  const state = conversationSendReceiptPresentation(record, { nativeAccepted, nativeReadable: true,
    showReceipts: platform.conversationShowSendReceipts, confirmedReceipt: platform.conversationConfirmedSendReceipt })
  const clock = renderClock(item.createdAt)
  const mark = inputMark(item, state.confirmed, active && state.show && state.pending)
  const differenceHint = '原生记录与发送内容有差异'
  return <div className="conversation-submissions"><div className="conversation-submission">
    <div className="conversation-send-receipt" data-receipt-tail data-receipt-confirmed={state.confirmed} data-receipt-active={active && state.show}>
      <ConversationLinkedReceipt mark={originals?.contentDiffers ? { ...mark, brief: mark.brief && mark.failed ? mark.brief : '内容有差异',
        hint: [mark.hint, differenceHint].filter(Boolean).join(' · ') } : mark} clock={clock}
        hide={state.hidden && !originals?.contentDiffers} reveal={false} revealRecord={originals?.locatedKey} attachRecordToOwner={originals?.contentDiffers === true}
        recordDetails={<SubmissionRecordDetails item={item} clock={clock} originals={originals} />} />
    </div>
  </div></div>
}

/** Called on inspection after Core assigned the two records to the same event. */
function repeatsPlainSubmission(nativeText: string | undefined, item: AgentTimelineItem): boolean {
  return nativeText !== undefined && item.content === nativeText && nativeText.trim().length > 0 &&
    !item.inputImages?.length && !item.inputContext && !item.declaredTrigger && !item.conversationDiagnostic &&
    !item.a2aNotificationId && !item.toolInput && !item.toolOutput && item.contentEligibility !== 'private' &&
    !looksLikeMarkdown(nativeText) && !splitPastedImageReferences(nativeText).some(part => part.kind === 'image') &&
    !splitObjectLinkReferences(nativeText).some(part => part.kind === 'object')
}

/** One disclosure around the same original reader; never a copied body or a second history. */
export function ConversationSendReceipt({ record, nativeAccepted = false, nativeReadable = false, readNativeText, original = false, active = true,
  renderClock, reveal = false, open, onOpenChange, originals, children }: {
  record: ConversationSourceRecord
  nativeAccepted?: boolean
  nativeReadable?: boolean
  readNativeText?: (() => string | undefined) | undefined
  original?: boolean
  active?: boolean
  originals?: ConversationReceiptOriginals | undefined
  renderClock(time: number): string
  reveal?: boolean
  open?: boolean
  onOpenChange?(open: boolean): void
  children: ReactNode
}) {
  const platform = useClientUiPlatform()
  if (record.original.kind !== 'captured') return children
  const item = record.original.item
  const linkedNativeBody = nativeAccepted && nativeReadable
  const state = conversationSendReceiptPresentation(record, { nativeAccepted, nativeReadable, original,
    showReceipts: platform.conversationShowSendReceipts, confirmedReceipt: platform.conversationConfirmedSendReceipt })
  const clock = renderClock(item.createdAt)
  return <div className="conversation-send-receipt" data-receipt-tail={linkedNativeBody || undefined} data-receipt-mode={linkedNativeBody || state.compact ? 'compact' : 'keep'} data-receipt-confirmed={state.confirmed} data-receipt-attention={state.attention} data-receipt-active={active && state.show}
    data-linked-native-body={linkedNativeBody || undefined}
    data-message-source-key={conversationMessageSourceKey(item.agentSessionId, { kind: 'captured', recordId: item.id })} tabIndex={-1}>
    {linkedNativeBody ? <ConversationLinkedReceipt mark={inputMark(item, state.confirmed)} clock={clock} revealRecord={originals?.locatedKey}
      repeatsBody={() => Boolean(originals) || repeatsPlainSubmission(readNativeText?.(), item)}
      recordDetails={<SubmissionRecordDetails item={item} clock={clock} originals={originals} />}
      hide={state.hidden} reveal={reveal} openOriginal={open} onOpenChange={onOpenChange}>{children}</ConversationLinkedReceipt>
    : <ConversationMessageDisclosure preview={conversationSubmissionPreview(item.content ?? '', 96)} reveal={reveal}
      hidden={state.hidden} expanded={!state.compact} {...(!state.compact ? { open: true } : open === undefined ? {} : { open })} {...(onOpenChange ? { onOpenChange } : {})}
      summary={<span className="conversation-send-receipt__summary"><SemanticIcon name={state.confirmed ? 'action.confirm' : 'action.send'} size={12} aria-hidden="true" />
        <span>{state.label}</span><time>{renderClock(item.createdAt)}</time>
        {state.attention ? <ConversationSubmissionSummary record={record} renderClock={renderClock} showTime={false} attentionOnly /> : null}</span>}>
      {children}
    </ConversationMessageDisclosure>}
  </div>
}

/** The same original submission facts in a native card or an independent send row. */
export function ConversationSubmissionSummary({ record, renderClock, showTime = true, attentionOnly = false, active = false }: {
  record: ConversationSourceRecord; renderClock(time: number): string; showTime?: boolean; attentionOnly?: boolean | undefined; active?: boolean
}) {
  if (record.original.kind !== 'captured') return null
  const item = record.original.item
  const pending = active && conversationSendReceiptState(record).pending
  const activity = pending ? <PendingSubmissionActivity /> : null
  const refused = item.externalInput?.state === 'refused'
  if (attentionOnly) {
    const attention = refused ? item.externalInput?.code === 'INGRESS_ACTOR_NOT_AUTHORIZED' ? '未提交 · 成员未获输入权限'
      : item.externalInput?.code === 'INGRESS_INPUT_OUTSIDE_SCOPE' ? '未提交 · 不在触发范围' : '请求被拒绝'
      : item.inputSubmission?.imageDelivery === 'file-references' ? item.inputSubmission.status === 'admitted' ? sentAsReferences : terminalReferences
      : item.inputSubmission?.unavailableImage !== undefined ? unavailableImageLabel(item.inputSubmission.unavailableImage)
      : item.inputSubmission ? inputAttention[item.inputSubmission.status] : item.inputRef ? '接收待核实' : null
    return attention || item.status === 'failed' ? <span className="conversation-submission-summary" role="status" data-status={item.status}
      data-input-status={item.inputSubmission?.status} title="原输入状态；在消息详情中查看完整记录与回执">{activity}{item.status === 'failed' ? <span>原记录失败{attention ? ' · ' : ''}</span> : null}{attention}</span> : null
  }
  const summary = item.inputSubmission ? inputStatus[item.inputSubmission.status] : item.inputRef ? '原输入状态未确认'
    : refused ? item.externalInput?.code === 'INGRESS_ACTOR_NOT_AUTHORIZED' ? '对话已收录 · 未提交 Agent：成员未获输入权限'
      : item.externalInput?.code === 'INGRESS_INPUT_OUTSIDE_SCOPE' ? '对话已收录 · 未提交 Agent：未符合触发范围' : '对话已收录 · 本次请求被拒绝'
    : '对话已收录'
  return <span className="conversation-submission-summary" data-status={item.status} title={item.inputRef ? '原输入阶段，不表示群消息已交付或 Agent 任务已完成' : '原对话收录记录，不表示已提交给 Agent'}>
    {activity}<span>{item.inputRef ? '消息输入' : '对话记录'}</span>{showTime ? <span><time>{renderClock(item.createdAt)}</time></span> : null}
    <span>{summary}</span>
  </span>
}

/** Only an original pending receipt acquires viewport and owner-document work. */
function PendingSubmissionActivity() {
  const { ref, visible } = useVisibleWork<HTMLSpanElement>()
  return <span ref={ref} className="conversation-send-receipt__activity" role="status" aria-label="正在等待 Agent 接收">
    <SemanticIcon name="status.loading" animation={visible ? 'spin' : 'none'} size={12} aria-hidden="true" />
  </span>
}

export function ConversationSubmissionFacts({ record }: { record: ConversationSourceRecord }) {
  if (record.original.kind !== 'captured') return null
  const item = record.original.item
  const origin = describeConversationInputSource({ kind: 'captured', submissionId: item.id,
    ...(item.sourceChannel ? { channel: item.sourceChannel } : {}), ...(item.sourceDevice ? { device: item.sourceDevice } : {}) })
  return <dl className="conversation-input-details__facts">
    <dt>发送来源</dt><dd>{origin.caption}</dd>
    <dt>{item.inputRef ? '原提交' : '原记录'}</dt><dd><code>{item.id}</code></dd>
    <dt>原记录引用</dt><dd><code>{record.reference ? JSON.stringify(record.reference) : '未知'}</code></dd>
    <dt>原记录版本</dt><dd><code>{record.revision}</code></dd>
    {item.inputRef ? <><dt>原输入</dt><dd><code>{JSON.stringify(item.inputRef)}</code></dd></> : null}
    {item.inputRef && !item.inputSubmission ? <><dt>原输入状态</dt><dd>未确认</dd></> : null}
    <dt>原记录状态</dt><dd>{item.status}</dd>
    {item.externalInput ? <><dt>原群消息处理</dt><dd>{item.externalInput.state}{item.externalInput.code ? ' · ' + item.externalInput.code : ''}</dd>
      <dt>原收件</dt><dd><code>{item.externalInput.ingressId}</code></dd>
      {item.externalInput.state === 'refused' ? <><dt>核对路径</dt><dd>{item.externalInput.code === 'INGRESS_ACTOR_NOT_AUTHORIZED'
        ? '在当前 Agent 的 Connections 打开此群的 Member access，核对准确成员权限。查看或修改权限不会重发这条旧消息。'
        : '在当前 Agent 的 Connections 打开此群，查看原收件回执与共享范围。查看不会重新提交这条消息。'}</dd></> : null}</> : null}
    {item.inputSubmission ? <><dt>处理状态</dt><dd><code>{item.inputSubmission.status}</code> · {inputStatus[item.inputSubmission.status]}</dd>
      {item.inputSubmission.imageDelivery === 'file-references' ? <><dt>图片送达</dt><dd>{
        item.inputSubmission.status === 'admitted' ? sentAsReferences : terminalReferences}</dd></> : null}
      {item.inputSubmission.unavailableImage !== undefined ? <><dt>图片送达</dt><dd>{unavailableImageLabel(item.inputSubmission.unavailableImage)} · {replaceImageHint}</dd></> : null}
      <dt>输入观察</dt><dd>{item.inputSubmission.observation === 'rejoin-needed' ? '需重新接入原输入观察' : item.inputSubmission.observation === 'owned' ? '原 Core 正在观察' : '原输入回执已记录'}</dd></> : null}
    <dt>时间口径</dt><dd>{item.inputRef ? '原提交记录时间，不是原生接纳或执行完成时间。' : '原记录时间，不是已提交、原生接纳或执行完成时间。'}</dd>
  </dl>
}

/** Original facts from one already accepted Core event; this component never associates inputs. */
export function ConversationSubmissionMetadata({ records, renderClock, nativeReadable, readNativeText, renderOriginal, expandedRecords, onOpenChange, locatedSourceKey, originals }: {
  records: readonly ConversationSourceRecord[]; renderClock(time: number): string
  nativeReadable: boolean
  readNativeText?: (() => string | undefined) | undefined
  renderOriginal?(record: ConversationSourceRecord): ReactNode
  expandedRecords?: ReadonlySet<string>
  onOpenChange?(recordId: string, open: boolean): void
  locatedSourceKey?: string
  originals?: ConversationReceiptOriginals | undefined
}) {
  const receiptOwner = originals && records.find(record => record.original.kind === 'captured' && record.original.item.inputRef)
  return <div className="conversation-submissions">{records.map(record => {
    if (record.original.kind !== 'captured') return null
    const item = record.original.item
    const sourceKey = conversationMessageSourceKey(item.agentSessionId, { kind: 'captured', recordId: item.id })
    return <div key={record.id} className="conversation-submission" data-submission-record={record.id} data-status={item.status} data-native-readable={nativeReadable}
      data-message-source-key={sourceKey} tabIndex={-1}>
      {item.inputRef ? <ConversationSendReceipt record={record} renderClock={renderClock} nativeAccepted nativeReadable={nativeReadable} readNativeText={readNativeText} reveal={Boolean(locatedSourceKey && locatedSourceKey === sourceKey)}
        originals={record === receiptOwner ? originals : undefined}
        {...(expandedRecords?.has(record.id) ? { open: true } : {})} onOpenChange={open => onOpenChange?.(record.id, open)}>
        {renderOriginal ? <OriginalSubmission record={record} render={renderOriginal} /> : <SubmissionFactsDisclosure record={record} />}
      </ConversationSendReceipt> : <ConversationMessageDisclosure preview={nativeReadable ? '' : conversationSubmissionPreview(item.content ?? '', 64)} reveal={Boolean(locatedSourceKey && locatedSourceKey === sourceKey)}
        {...(expandedRecords ? { open: expandedRecords.has(record.id) } : {})} onOpenChange={open => onOpenChange?.(record.id, open)}
        summary={<ConversationSubmissionSummary record={record} renderClock={renderClock} />}>
        <ConversationSubmissionFacts record={record} />{renderOriginal ? <OriginalSubmission record={record} render={renderOriginal} /> : null}
      </ConversationMessageDisclosure>}
    </div>
  })}</div>
}

/** The disclosure mounts the same original reader only when its content is requested. */
function OriginalSubmission({ record, render }: { record: ConversationSourceRecord; render(record: ConversationSourceRecord): ReactNode }) {
  return render(record) ?? <SubmissionFactsDisclosure record={record} />
}

function SubmissionFactsDisclosure({ record }: { record: ConversationSourceRecord }) {
  return <ConversationRetainedDetails summary="原发送记录与回执">{() => <ConversationSubmissionFacts record={record} />}</ConversationRetainedDetails>
}
