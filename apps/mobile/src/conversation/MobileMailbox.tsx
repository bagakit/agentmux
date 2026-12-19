import { inputMailboxItemKey, useAgentInputMailbox } from '@agentmux/client-ui/use-agent-input-mailbox'
import { InputMailboxRecords, inputMailboxPresentation } from '@agentmux/client-ui/components/InputMailboxRecords'
import { MessageDeliveryFailure } from '@agentmux/client-ui/components/MessageDeliveryFailure'
import { presentMessageDeliveryFailure } from '@agentmux/client-ui/message-delivery-presentation'
import { MobileDeliveryDetails } from './MobileDeliveryDetails'
import type { ClientDeliveryDiagnostics } from '@agentmux/client-ui/delivery-diagnostics'
import type { MobileConversationClient } from './mobile-conversation-client'
import { projectSessionInputs, sessionInputGroupId } from '@agentmux/core/conversation'
import { isOriginalInputWaitStopped, originalInputAcceptance, sameOriginalInputWait } from '@agentmux/core/input-receipt-projection'
import type { AgentInputMailboxItem } from '@agentmux/core/agent-input-mailbox'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentMuxAgentSession, AgentSessionUserMessage } from '@agentmux/core'
import { ConversationMessage, type ConversationReadingProps } from '@agentmux/client-ui/components/ConversationMessage'
import { speakerOfUserMessage, type DescribeSpeaker } from '@agentmux/client-ui/conversation-speaker'
import type { ClientUiPlatform } from '@agentmux/client-ui/platform'
import { InputHistoryList, InputHistoryOriginalRecords, sameOriginalReading, type InputHistoryLocalEntry } from '@agentmux/client-ui/components/InputHistoryList'
import { useAgentInputHistory, type InputHistoryRead, type InputHistoryReading } from '@agentmux/client-ui/use-agent-input-history'
import { mobilePromptInputGroupId, type PromptAttempt } from './local-drafts'
import { promptWaitControl } from './mote-main-input'
import { MobileSheetHeader } from '../navigation/MobileSheetHeader'

const ThemeObjectMailboxIcon = semanticIconComponent('object.mailbox')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeObjectTerminalIcon = semanticIconComponent('object.terminal')

/** A client presentation of original Core messages and state, never a second mailbox owner. */
export function MobileMailbox({ client, session, connected, messages, captured, inputs, sourceHostId, platform, describeSpeaker, refresh, terminal,
  historyScope, readHistory, onHistoryFill, onHistoryCopy, localEntries = [], onHistoryFillLocal, promptAttempts = [], promptGroupId, diagnostics, reading, visible = true, onBackChange }: InputHistoryReading & {
  client?: MobileConversationClient | null; session: AgentMuxAgentSession | null; connected: boolean; platform: ClientUiPlatform;
  sourceHostId?: string
  describeSpeaker: DescribeSpeaker; refresh(): void; terminal?: () => void
  onBackChange?: ((back: (() => void) | null) => void) | undefined
  historyScope: string; readHistory: InputHistoryRead; reading?: ConversationReadingProps; visible?: boolean
  onHistoryFill(message: AgentSessionUserMessage, signal: AbortSignal): Promise<string | void>
  onHistoryCopy(message: AgentSessionUserMessage, signal: AbortSignal): Promise<boolean>
  localEntries?: readonly InputHistoryLocalEntry[]
  onHistoryFillLocal?(entry: InputHistoryLocalEntry): void
  promptAttempts?: readonly [string, PromptAttempt][]
  promptGroupId?(attempt: PromptAttempt): string | undefined
  diagnostics?: ClientDeliveryDiagnostics
}) {
  // Hosted reads use the connection's local route; Session.hostId identifies the execution owner.
  const hostId = 'local'
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState<{ scope: string; message: AgentSessionUserMessage } | null>(null)
  const action = useRef<AbortController | null>(null)
  const readInputMailbox = useCallback(async (input: import('@agentmux/core/agent-input-mailbox').AgentInputMailboxRead) => {
    if (!client) throw new Error('发送信箱还没连接，消息已留在这台手机上。')
    return await client.readAgentInputMailbox(input)
  }, [client])
  const mailbox = useAgentInputMailbox({ hostId, agentSessionId: session?.agentSessionId ?? '',
    enabled: open && visible && connected && Boolean(session && client), read: readInputMailbox })
  useEffect(() => {
    if (!client || !open || !visible || !session) return
    return client.onEvent?.(event => {
      if (event.type === 'agent-input-recorded' && event.agentSessionId === session.agentSessionId ||
          event.type === 'agent-input' && event.receipt.key.agentSessionId === session.agentSessionId ||
          event.type === 'connection-state' && event.state === 'restored') void mailbox.refresh()
    })
  }, [client, open, visible, session?.agentSessionId, mailbox.refresh])
  const active = open && visible
  const readings = useMemo(() => active ? [{ messages, ...(captured ? { captured } : {}), ...(inputs ? { inputs } : {}) }] : [],
    [active, messages, captured, inputs])
  const history = useAgentInputHistory({ scope: historyScope, enabled: active, read: readHistory, readings })
  const originalHostId = sourceHostId && history.sourceHostId && sourceHostId !== history.sourceHostId
    ? undefined : history.sourceHostId ?? sourceHostId
  const groups = useMemo(() => active ? projectSessionInputs({ hostId, agentSessionId: session?.agentSessionId ?? '',
    ...(originalHostId ? { sourceHostId: originalHostId } : {}), messages: history.messages,
    ...(inputs ? { inputs } : {}), mailbox: mailbox.items }) : null, [active, session?.agentSessionId, originalHostId, history.messages, inputs, mailbox.items])
  useEffect(() => {
    action.current?.abort()
    return () => { action.current?.abort() }
  }, [historyScope])
  const changeOpen = useCallback((next: boolean) => {
    if (!next) action.current?.abort()
    setOpen(next)
  }, [])
  useLayoutEffect(() => {
    if (!open || !visible || !onBackChange) return
    onBackChange(() => changeOpen(false))
    return () => onBackChange(null)
  }, [open, visible, onBackChange, changeOpen])
  useEffect(() => { if (!visible) changeOpen(false) }, [visible, changeOpen])
  const state = session?.semanticStatus?.state
  const stateLabels: Readonly<Record<string, string>> = { working: '执行中', running: '状态未确认', starting: '启动中', waiting: '等待输入', blocked: '需要处理', done: '已完成', error: '出错', exited: '已结束', disconnected: '状态未知' }
  // Preserve this entry's existing disclosure priority for both visible and spoken status.
  const presentation = !connected ? { state: 'disconnected', label: '连接中断 · 最近状态保留' } as const
    : session?.pendingInteraction ? { state: 'waiting', label: '需要回应' } as const
      : { state: state ?? 'unknown', label: stateLabels[state ?? ''] ?? '状态未知' } as const
  const { label } = presentation
  const trigger = <Dialog.Trigger className="mobile-message-tools__trigger" aria-label={`输入历史与通信记录 · ${label}`} title="输入历史与通信记录">
      <ThemeObjectMailboxIcon size={18} /><span className="mobile-visually-hidden">历史</span>
      <span className="mobile-mailbox-presence" data-state={presentation.state} aria-hidden="true">
        <SemanticIcon name={`status.presence-${presentation.state}`} size={12} />
      </span>
    </Dialog.Trigger>
  // Keep the reader (including the query and original selection) mounted. Its
  // transcript, journal links and local attempts are only needed in the sheet.
  if (!groups) return <Dialog.Root open={open} onOpenChange={changeOpen}>{trigger}</Dialog.Root>
  const selectedOriginal = selection?.scope === historyScope ? selection.message : null
  const selectedGroup = selectedOriginal ? groups.find(group => group.messages.some(message => sameOriginalReading(message, selectedOriginal))) : undefined
  const groupedMessages = [
    ...(selectedOriginal && !selectedGroup ? [selectedOriginal] : []),
    ...groups.flatMap(group => group === selectedGroup && selectedOriginal ? [selectedOriginal]
      // An open original version stays readable until released; its newer version cannot reuse that row.
      : !group.mailbox.length && group.primary && group.primary.id !== selectedOriginal?.id ? [group.primary] : [])]
  const groupedHistory = { ...history, messages: groupedMessages }
  const adopted = groups.filter(group => group.nativeAdmitted)
  const adoptedMessages = new Set(adopted.flatMap(group => group.messages))
  const adoptedGroups = new Set(adopted.map(group => group.id))
  const runtimeId = client?.runtimeOwnerIdentity?.()?.runtimeId
  const relatedMessages = new Map(groups.flatMap(group => {
    const primary = group === selectedGroup ? selectedOriginal : !group.mailbox.length ? group.primary : null
    return primary ? [[primary.id, group.messages.filter(message => !sameOriginalReading(message, primary))] as const] : []
  }))
  const selectedJournalKeys = new Set(selectedGroup?.mailbox.map(item => inputMailboxItemKey(hostId, item)) ?? [])
  const mailboxGroups = new Map(groups.flatMap(group => group.mailbox.map(item => [inputMailboxItemKey(hostId, item), group] as const)))
  // A history query may match an original contribution absent from the journal body.
  const matchedMailbox = { ...mailbox, items: mailbox.items.filter(item => !history.query ||
    mailboxGroups.get(inputMailboxItemKey(hostId, item))?.messages.length || inputMailboxPresentation(item).text?.includes(history.query)) }
  function originalAction<T>(message: AgentSessionUserMessage, run: (message: AgentSessionUserMessage, signal: AbortSignal) => Promise<T>) {
    action.current?.abort()
    const controller = new AbortController(); action.current = controller
    return run(message, controller.signal)
  }
  const readMessage = (message: AgentSessionUserMessage) => <ConversationMessage {...reading} copyInParent
    messageId={message.id} conversationSessionId={message.agentSessionId}
    content={message.contentParts.length ? message.contentParts : message.content} inputSource={message.source}
    {...(message.questionAnswers ? { questionAnswers: message.questionAnswers } : {})}
    {...(message.questionDiagnostic ? { questionDiagnostic: message.questionDiagnostic } : {})}
    speaker={speakerOfUserMessage(message)} describeSpeaker={describeSpeaker}
    {...(message.source.kind === 'native' ? { nativeResourceRecord: { source: { providerId: message.source.providerId, nativeSessionId: message.source.nativeSessionId }, recordId: message.source.recordId,
      ...(message.turnId === undefined ? {} : { turnId: message.turnId }) } } : {})}
    {...(message.deliveryStatus ? { status: message.deliveryStatus } : {})}
    {...(message.recordedAt === undefined ? {} : { createdAt: message.recordedAt })} />
  const historyActions = { onRead: readMessage, onFill: (message: AgentSessionUserMessage) => originalAction(message, onHistoryFill),
    onCopy: (message: AgentSessionUserMessage) => originalAction(message, onHistoryCopy) }
  const groupId = promptGroupId ?? ((attempt: PromptAttempt) => mobilePromptInputGroupId(attempt, runtimeId))
  const journalHost = session && (!sourceHostId || sourceHostId === session.hostId) &&
    (!history.sourceHostId || history.sourceHostId === session.hostId) ? session.hostId : undefined
  const recorded = new Map<string, AgentInputMailboxItem>()
  if (journalHost) for (const item of mailbox.items) {
    const key = item.kind === 'controlled' ? item.intent.key : item.key
    recorded.set(sessionInputGroupId(journalHost, key), item)
  }
  const localIntents = localEntries.filter(entry => !entry.inputOrigin || !recorded.has(sessionInputGroupId(entry.inputOrigin.hostId, entry.inputOrigin.key)))
  const stoppedRows = new Map<string, React.ReactNode>()
  const relatedRecords = (item: AgentInputMailboxItem) => {
    const key = inputMailboxItemKey(hostId, item)
    const messages = mailboxGroups.get(key)?.messages.filter(message => !selectedOriginal || !selectedJournalKeys.has(key) || !sameOriginalReading(message, selectedOriginal))
    return <InputHistoryOriginalRecords messages={messages ?? []} {...historyActions} />
  }
  const unrecordedAttempts = promptAttempts.filter(([, attempt]) => {
    const id = groupId(attempt), item = id && recorded.get(id)
    if (!item) return attempt.inputReceipt || attempt.logId || attempt.phase !== 'confirmed'
    if (item.kind !== 'controlled' || item.receipt?.status !== 'waiting' || item.intent.source.kind !== 'prompt' ||
        originalInputAcceptance(item.receipt, adoptedGroups.has(id))) return false
    const stop = promptWaitControl(attempt).stopReceipt
    const receipt = attempt.inputReceipt?.status === 'stopped' && sameOriginalInputWait(item.receipt.ref, attempt.inputReceipt.ref)
      ? attempt.inputReceipt : item.receipt
    if (receipt.status !== 'stopped' && !isOriginalInputWaitStopped(receipt, stop)) return false
    const key = inputMailboxItemKey(hostId, item), view = inputMailboxPresentation(item)
    const diagnostic = { error: item.failure ?? null, inputReceipt: receipt, inputStopReceipt: stop }
    const copyText = (text: string) => platform.copyText(text, () => {})
    stoppedRows.set(key, <li key={key} data-input-mailbox-key={key} data-input-mailbox-kind={item.kind}>
      <div className="input-history__meta"><span data-mailbox-author>{view.speaker.role === 'human' ? 'Human' : 'Author unknown'}</span><span>{view.source}</span>
        <span>{presentMessageDeliveryFailure(diagnostic).title}</span><time>{new Date(item.recordedAt).toLocaleString()}</time></div>
      <p className="input-history__excerpt">{view.text}</p>
      <details><summary>查看原输入</summary>
        <ConversationMessage {...reading} compact recordedIdentity detailsOnlyMetadata messageId={key} speaker={view.speaker}
          content={item.intent.source.prompt} contentBoundary={view.contentBoundary} inputContext={view.inputContext}
          inputContextSource={view.inputContextSource} {...(view.copyText === undefined ? {} : { copyText: view.copyText })} onCopy={copyText} />
        <MessageDeliveryFailure compact {...diagnostic} copyText={copyText} />
        {relatedRecords(item)}
        <details className="input-mailbox__facts"><summary>原输入身份与回执</summary><pre>{JSON.stringify({ item, stop }, null, 2)}</pre></details>
      </details>
    </li>)
    return false
  })
  const state = session?.semanticStatus?.state
  const stateLabels: Readonly<Record<string, string>> = { working: '执行中', running: '状态未确认', starting: '启动中', waiting: '等待输入', blocked: '需要处理', done: '已完成', error: '出错', exited: '已结束', disconnected: '状态未知' }
  // Preserve this entry's existing disclosure priority for both visible and spoken status.
  const presentation = !connected ? { state: 'disconnected', label: '连接中断 · 最近状态保留' } as const
    : session?.pendingInteraction ? { state: 'waiting', label: '需要回应' } as const
      : { state: state ?? 'unknown', label: stateLabels[state ?? ''] ?? '状态未知' } as const
  const { label } = presentation
  return <Dialog.Root open={open} onOpenChange={changeOpen}>
    {trigger}
    <Dialog.Portal container={platform.overlayContainer()}><Dialog.Overlay className="mobile-sheet-backdrop" /><Dialog.Content className="mobile-sheet mobile-message-tools" aria-describedby="mobile-message-tools-description">
      <MobileSheetHeader onClose={() => changeOpen(false)} title="输入历史与通信记录" closeLabel="关闭通信记录" />
      <Dialog.Description id="mobile-message-tools-description">{session?.providerId ?? 'Agent'} · {label}</Dialog.Description>
      <div className="mobile-message-tools__actions"><button className="mobile-text-button" onClick={() => { refresh(); history.search(); void mailbox.refresh() }}><ThemeActionRefreshIcon size={16} />刷新消息</button>{terminal && <button className="mobile-text-button" onClick={() => { changeOpen(false); terminal() }}><ThemeObjectTerminalIcon size={16} />查看 Terminal</button>}</div>
      <section className="mobile-message-tools__records" aria-label="通信记录">
        {unrecordedAttempts.length > 0 ? <div className="mobile-message-tools__attempts" aria-label="这台手机上的发送记录">
          {unrecordedAttempts.map(([, attempt]) => {
            const waiting = attempt.inputReceipt?.control.waiting
            const failure = waiting?.phase === 'native-environment' ? waiting.observation?.failure : waiting?.failure
            const submittingLabel = attempt.manualInput ? '正在保存' : '正在发送'
            const group = groupId(attempt)
            const nativeAdmitted = group !== undefined && adoptedGroups.has(group)
            return <div key={attempt.operationId} className="mobile-message-tools__attempt" data-operation-id={attempt.operationId} data-phase={attempt.phase}>
              <MobileDeliveryDetails body={attempt.draft} error={failure ?? diagnostics?.get(attempt.logId ?? '')?.record.error ?? (attempt.message || undefined)}
                submittingLabel={attempt.phase === 'sending' && !attempt.inputReceipt && !nativeAdmitted ? submittingLabel : undefined}
                inputUnconfirmed={!attempt.inputReceipt && attempt.phase === 'unknown'}
                nativeAdmitted={nativeAdmitted}
                logId={attempt.logId} log={attempt.logId ? diagnostics?.get(attempt.logId) : undefined}
                inputReceipt={attempt.inputReceipt} inputStopReceipt={promptWaitControl(attempt).stopReceipt}
                originalRecord={attempt.inputReceipt ? undefined : <small className="mobile-message-tools__attempt-meta">
                  操作 {attempt.operationId}{attempt.runId ? ` · 运行 ${attempt.runId}` : ''}
                </small>}
                copyText={text => platform.copyText(text, () => {})} />
            </div>
          })}
        </div> : null}
        <InputMailboxRecords refreshInParent mailbox={matchedMailbox} hostId={hostId} reading={reading}
          inputGroup={item => mailboxGroups.get(inputMailboxItemKey(hostId, item))}
          onCopy={text => platform.copyText(text, () => {})} renderRelated={relatedRecords} renderRecords={rows => {
            const records = rows.map(row => stoppedRows.has(row.key) ? { ...row, node: stoppedRows.get(row.key) } : row)
            return <InputHistoryList history={groupedHistory} relatedMessages={relatedMessages} nativeAdmitted={adoptedMessages}
            relatedContent={new Map(selectedOriginal && selectedJournalKeys.size ? [[selectedOriginal.id,
              <ol className="input-history__records" aria-label="这次输入的记录与确认">{records.filter(record => selectedJournalKeys.has(record.key)).map(record => record.node)}</ol>]] : [])}
            onReadingChange={message => setSelection(message ? { scope: historyScope, message } : null)}
            additionalRecords={records.filter(record => !selectedJournalKeys.has(record.key))} localEntries={localIntents}
            {...(onHistoryFillLocal ? { onFillLocal: onHistoryFillLocal } : {})} {...historyActions} />
          }} />
      </section>
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>
}
