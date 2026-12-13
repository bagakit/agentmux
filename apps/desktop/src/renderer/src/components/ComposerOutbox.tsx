import { presentMessageDeliveryFailure } from '@agentmux/client-ui/message-delivery-presentation'
import { MessageDeliveryDisclosure } from '@agentmux/client-ui/components/MessageDeliveryFailure'
import { queuedMessageState, queuedMessageActions, queuedInputContinuationLabel, queuedMessageDiagnostic, queuedSendDetail,
  type ArchiveQueuedMessage, type ComposerQueuedMessage, type MoveQueuedMessageToDraft } from '../lib/queued-message'
import { QueuedDeliveryFailure, QueuedDraftAction, QueuedEditAction } from './QueuedMessageActions'
import { queuedImageReader } from './QueuedMessageBody'
export { queuedMessageState, type ComposerQueuedMessage } from '../lib/queued-message'
import { MailboxLocationContext } from './MailboxLocationContext'
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { ComposerQueuedMessageEditor, type EditQueuedMessage } from './ComposerQueuedMessageEditor'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { ConversationMessage, type ConversationReadingProps } from '@agentmux/client-ui/components/ConversationMessage'
import { ConversationSpeakerAvatar } from './ConversationSpeakerAvatar'
import { UNKNOWN_SPEAKER_ID } from '@agentmux/client-ui/conversation-speaker'
import { MailboxRecordRow, MailboxTime } from './MailboxReading'

const ThemeStatusCopiedIcon = semanticIconComponent('status.copied')
const ThemeStatusWarningIcon = semanticIconComponent('status.warning')
const ThemeActionCopyIcon = semanticIconComponent('action.copy')
const ThemeActionMoveUpIcon = semanticIconComponent('action.move-up')
const ThemeActionSubmitIcon = semanticIconComponent('action.submit')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeActionMoveDownIcon = semanticIconComponent('action.move-down')
const ThemeActionRestoreIcon = semanticIconComponent('action.restore')
const ThemeActionArchiveIcon = semanticIconComponent('action.archive')
const StopIcon = semanticIconComponent('action.stop')
const DraftIcon = semanticIconComponent('action.move-to-draft')
const ReadIcon = semanticIconComponent('object.history')


function CopyQueuedMessage({ entry, onCopy }: { entry: ComposerQueuedMessage; onCopy(text: string): Promise<boolean> }) {
  const [result, setResult] = useState<{text: string; accepted: boolean} | null>(null)
  const action = useRef(0), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { ++action.current; clearTimeout(timer.current) }, [])
  const accepted = result?.text === entry.text ? result.accepted : undefined
  return <button type="button" className="composer-tool composer-pending__copy" aria-label="复制这条待发消息" data-copy-state={accepted === undefined ? 'idle' : accepted ? 'copied' : 'failed'}
    title={accepted === undefined ? '复制全文' : accepted ? '已复制' : '复制未确认，请重试'} onClick={async () => {
      const current = ++action.current; clearTimeout(timer.current); let copied = false
      try { copied = (await onCopy(entry.text)) === true } catch { /* Existing clipboard owner reports its cause. */ }
      if (current !== action.current) return
      setResult({text:entry.text,accepted:copied})
      timer.current = setTimeout(() => { if (current === action.current) setResult(null) },1600)
    }}>{accepted ? <ThemeStatusCopiedIcon size={14} /> : accepted === false ? <ThemeStatusWarningIcon size={14} /> : <ThemeActionCopyIcon size={14} />}</button>
}

export function ComposerOutbox({ queued, selectedId, onSelect, onCopy, onArchive, onMoveToDraft, onHistory, onMove, onSend, onCancelPreparation, onEdit, sendImmediately = false, reading, sessionId, pendingInteraction = false, onFill, retainedActionsOnly = false, hideHeading = false, rowsOnly = false, query = '', editingId: controlledEditingId, onEditingIdChange, historyConfirmed = false, renderReceiptAction }: {
  pendingInteraction?: boolean
  retainedActionsOnly?: boolean
  hideHeading?: boolean
  rowsOnly?: boolean
  /** Filter presentation without changing the original queue adjacency. */
  query?: string
  onFill?: ((text: string) => Promise<string | void>) | undefined
  reading?: ConversationReadingProps | undefined
  sessionId?: string | undefined
  queued: readonly ComposerQueuedMessage[]
  selectedId: string | null
  onSelect: (id: string, event: MouseEvent<HTMLButtonElement>) => void
  onCopy?: (text: string) => Promise<boolean>
  onMoveToDraft?: MoveQueuedMessageToDraft | undefined
  onArchive?: ArchiveQueuedMessage | undefined
  onHistory?: ((id: string) => void) | undefined
  onMove?: (id: string, direction: 'up' | 'down') => void
  onSend?: (id: string) => void
  onCancelPreparation?: ((id: string) => void) | undefined
  onEdit?: EditQueuedMessage
  sendImmediately?: boolean
  editingId?: string | null
  onEditingIdChange?: (id: string | null) => void
  historyConfirmed?: boolean
  renderReceiptAction?: ((entry: ComposerQueuedMessage) => ReactNode) | undefined
}) {
  const [localEditingId, setLocalEditingId] = useState<string | null>(null)
  const editingId = controlledEditingId === undefined ? localEditingId : controlledEditingId
  const setEditingId = (id: string | null) => { if (controlledEditingId === undefined) setLocalEditingId(id); onEditingIdChange?.(id) }
  const [failure, setFailure] = useState<{id:string;text:string;message:string} | null>(null)
  if (!queued.some(entry => !query || entry.text.includes(query))) return null
  const rows = queued.map((entry,index) => {
        if (query && !entry.text.includes(query)) return null
        const selected = selectedId === entry.id, state = queuedMessageState(entry,pendingInteraction)
        if (selectedId && !selected) return null
        const actions = queuedMessageActions(entry)
        const { accepted, cancel, move: moveToDraft } = actions
        const launchCarried = entry.inputReceipt?.persistence === 'confirmed' && entry.inputReceipt.status === 'launch-carried'
        const continuation = queuedInputContinuationLabel(entry)
        const confirmed = accepted || entry.confirmed || launchCarried || historyConfirmed
        const send = actions.send && !confirmed ? onSend : undefined
        const canSend = Boolean(send) && !state.busy && editingId !== entry.id
        const imageReader = selected && !retainedActionsOnly ? queuedImageReader(entry) : undefined
        const diagnostic = selected ? queuedMessageDiagnostic(entry) : undefined
        const deliverySummary = diagnostic ? presentMessageDeliveryFailure(diagnostic) : undefined
        const deliveryLabel = deliverySummary ? deliverySummary.title : state.label
        const ownFailure = failure?.id === entry.id && failure.text === entry.text ? failure.message : null
        const canStop = actions.stop && !(entry.storageWait === 'waiting' && state.busy)
        const detailActions = selected && !accepted && !retainedActionsOnly && Boolean(diagnostic)
        const moveWaitingActions = detailActions && (entry.inputReceipt?.status === 'waiting' || Boolean(continuation && send))
        const waitingActions = moveWaitingActions ? <>
          {continuation && send ? <button type="button" disabled={!canSend} onClick={() => send(entry.id)}>
            <ThemeActionRefreshIcon size={13} aria-hidden="true" />{continuation}
          </button> : null}
          {canStop && onCancelPreparation ? <button type="button" onClick={() => onCancelPreparation(entry.id)}>停止等待</button> : null}
        </> : undefined
        const showRetainedEdit = !entry.archived && Boolean(onEdit)
        const showRetainedMove = selected && !entry.archived && Boolean(onMove) && (!retainedActionsOnly || queued.length > 1)
        const showRetainedArchive = Boolean(onArchive) && (!retainedActionsOnly || !(entry.archived && confirmed))
        const hasRetainedActions = Boolean(
          send && !moveWaitingActions ||
          moveToDraft && onMoveToDraft ||
          !moveWaitingActions && canStop && onCancelPreparation ||
          showRetainedEdit ||
          showRetainedMove ||
          showRetainedArchive ||
          entry.archived && confirmed && onHistory
        )
        const sendAction = send && !moveWaitingActions ? <button key="send" type="button" className="composer-tool composer-outbox__send" disabled={!canSend}
          aria-label={continuation ?? (entry.terminalSend ? 'Send queued message to terminal' : (entry.immediateSend ?? sendImmediately) ? 'Send queued message immediately' : 'Send queued message')} title={canSend ? continuation ?? queuedSendDetail(entry) : state.detail}
          onClick={() => send(entry.id)}>{continuation ? <ThemeActionRefreshIcon size={14} aria-hidden="true" /> : <ThemeActionSubmitIcon size={14} aria-hidden="true" />}</button> : null
        const fillAction = onFill ? <QueuedDraftAction key={`fill:${entry.id}`} entry={entry} onFill={onFill} /> : null
        const secondaryQueueActions = <>
            {moveToDraft && onMoveToDraft ? <button type="button" className={detailActions ? "composer-tool composer-outbox__move-to-draft" : "composer-tool"} disabled={state.busy || Boolean(editingId)} aria-label="移至草稿" title={entry.imageWait ? '停止原等待并移至草稿，替换图片后再发送' : '退出待发队列并追加正文到草稿；保留原投递记录，不会发送'} onClick={async () => {
              setFailure(null)
              try { await onMoveToDraft(entry.id, entry.text, entry.imageWait) } catch (error) { setFailure({ id: entry.id, text: entry.text, message: presentError(error) }) }
            }}><DraftIcon size={14} aria-hidden="true" />{detailActions ? '移至草稿' : null}</button> : null}
            {!moveWaitingActions && canStop && onCancelPreparation ? <button type="button" className="composer-tool" aria-label="停止等待" title="停止这一代等待，保留原消息与投递记录" onClick={() => onCancelPreparation(entry.id)}><StopIcon size={14} aria-hidden="true" /></button> : null}
            {showRetainedEdit ? <QueuedEditAction editable={actions.edit} onEdit={editingId ? undefined : event => {
              onSelect(entry.id, event); setEditingId(entry.id)
            }} /> : null}
            {showRetainedMove ? <>
              <button key="up" type="button" className="composer-tool" disabled={Boolean(editingId) || state.busy || index===0 || queued[index-1]?.sending || queued[index-1]?.preparing} onClick={() => onMove!(entry.id,'up')} title={query ? "Move up in the unfiltered queue" : "Move up"} aria-label="Move up"><ThemeActionMoveUpIcon size={14} /></button>
              <button key="down" type="button" className="composer-tool" disabled={Boolean(editingId) || state.busy || index===queued.length-1 || queued[index+1]?.sending || queued[index+1]?.preparing} onClick={() => onMove!(entry.id,'down')} title={query ? "Move down in the unfiltered queue" : "Move down"} aria-label="Move down"><ThemeActionMoveDownIcon size={14} /></button>
            </> : null}
            {showRetainedArchive ? <button key="archive" type="button" className={cancel ? 'composer-tool composer-tool--cancel-send' : 'composer-tool'}
              aria-label={entry.archived ? '恢复为待发' : cancel ? '取消发送' : '归档这条待发消息'}
              title={entry.archived ? confirmed ? '原输入已有投递回执，可读取原记录；不能重新投递' : '恢复原条目，等待明确发送'
                : cancel ? '取消发送，原文保留在已归档' : '归档原条目，保留原文和投递记录；不会撤回已经输入的内容'}
              disabled={state.busy || Boolean(editingId) || Boolean(entry.archived && confirmed)} onClick={async () => {
                setFailure(null)
                try {
                  await onArchive!(entry.id, entry.text, cancel ? 'cancel' : !entry.archived)
                } catch(error) { setFailure({id:entry.id,text:entry.text,message:presentError(error)}) }
              }}>{entry.archived ? <ThemeActionRestoreIcon size={14} /> : cancel ? '取消发送' : <ThemeActionArchiveIcon size={14} />}</button> : null}
            {entry.archived && confirmed && onHistory ? <button key="history" type="button" className="composer-tool" aria-label="读取原记录" title="读取原记录" onClick={() => onHistory(entry.id)}><ReadIcon size={14} aria-hidden="true" /></button> : null}
        </>
        const queueActions = <>{sendAction}{secondaryQueueActions}</>
        const rowActions = <>
            {sendAction}
            {!retainedActionsOnly && onCopy && !selected ? <CopyQueuedMessage key="copy" entry={entry} onCopy={onCopy} /> : null}
            {!retainedActionsOnly ? fillAction : null}
            {secondaryQueueActions}
        </>
        if (selected && retainedActionsOnly) {
          const editing = editingId === entry.id && Boolean(onEdit)
          if (!editing && !hasRetainedActions && !ownFailure) return null
          return <div key={entry.id} className="composer-mailbox__local-bar" data-state={entry.status} data-operation-id={entry.id}
            data-archived={Boolean(entry.archived)} data-queue-editing={editing || undefined}>
            {editing ? <ComposerQueuedMessageEditor key={entry.id} entry={entry} onSave={onEdit!} onCancel={() => setEditingId(null)} /> : null}
            {hasRetainedActions ? <div className="composer-mailbox__local-row">
              <span className="composer-mailbox__local-label">{entry.archived ? '本机已归档' : '本机队列'}</span>
              <div className="composer-outbox__actions">{queueActions}</div>
            </div> : null}
            {ownFailure ? <p role="alert" className="composer-mailbox__risk">{ownFailure}</p> : null}
          </div>
        }
        return <li key={entry.id} data-state={entry.status} data-operation-id={entry.id} data-archived={Boolean(entry.archived)}
          data-queue-editing={editingId === entry.id || undefined}>
          {selected ? <MailboxLocationContext sessionId={sessionId} pending>{(_summary,executionDetails) => <article className="composer-outbox__inline composer-mailbox__detail" data-record-key={`queue:${entry.id}`}>
            {editingId === entry.id && onEdit ? <ComposerQueuedMessageEditor key={entry.id} entry={entry} onSave={onEdit} onCancel={() => setEditingId(null)} /> : null}
            <>
                <ConversationMessage {...reading} {...(imageReader ? { readPastedImage: imageReader } : {})} compact="body-first" recordedIdentity detailsOnlyMetadata messageId={`queue:${entry.id}`} speaker={{role:'unknown',id:UNKNOWN_SPEAKER_ID}} content={entry.text} messageActions={fillAction}
                  {...(entry.enqueuedAt === undefined ? {} : {createdAt:entry.enqueuedAt})} {...(onCopy ? {onCopy} : {})}
                  messageDetails={<><dl className="composer-mailbox__record-facts"><dt>Record</dt><dd>{entry.archived ? 'Archived original message' : 'Pending original message'}</dd><dt>Enqueued</dt><dd><MailboxTime value={entry.enqueuedAt} complete /></dd></dl>{executionDetails}</>} />
                {hasRetainedActions ? <div className="composer-mailbox__local-bar" data-state={entry.status} data-operation-id={entry.id} data-archived={Boolean(entry.archived)}>
                  <div className="composer-mailbox__local-row">
                    <span className="composer-mailbox__local-label">{entry.archived ? '本机已归档' : '本机队列'}</span>
                    <div className="composer-outbox__actions">{queueActions}</div>
                  </div>
                </div> : null}
                <MessageDeliveryDisclosure summary={deliveryLabel} kind={deliverySummary?.kind}>
                  {diagnostic ? <QueuedDeliveryFailure entry={entry} embedded originalActions={waitingActions ?? renderReceiptAction?.(entry)} /> : <p>{state.detail}</p>}
                </MessageDeliveryDisclosure>
            </>
          </article>}</MailboxLocationContext> : <MailboxRecordRow recordKey={`queue:${entry.id}`} label={state.label}
            avatar={<ConversationSpeakerAvatar speaker={{role:'unknown',id:UNKNOWN_SPEAKER_ID}} name="Author unknown" size={18} />}
            text={entry.text} metadata={<MailboxTime value={entry.enqueuedAt} />} source={entry.archived ? 'Archived original message' : 'Pending original message'}
            onOpen={(_key,event) => { if (!editingId) onSelect(entry.id,event) }} actions={rowActions} />}
          {ownFailure ? <p role="alert" className="composer-mailbox__risk">{ownFailure}</p> : null}
        </li>
      })
  return rowsOnly ? <>{rows}</> : <section className="composer-outbox" aria-label={queued[0]?.archived ? 'Archived messages' : 'Queued messages'}>
    {!hideHeading ? <h3>{queued[0]?.archived ? 'Archived' : 'Pending'} ({queued.length})</h3> : null}
    <ol className="composer-mailbox__messages">{rows}</ol>
  </section>
}
