import { useEffect, useState, type ReactNode } from 'react'
import { MessageDeliveryFailure } from '@agentmux/client-ui/components/MessageDeliveryFailure'
import { restoreComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { queuedMessageActions, queuedMessageDiagnostic, type ComposerQueuedMessage } from '../lib/queued-message'
import { messageDeliveryDiagnostics } from '../lib/message-delivery-diagnostics'
import { copyDeliveryDiagnostic } from './ComposerFeedback'
import { QueuedMessageBody } from './QueuedMessageBody'
import { MailboxDraftAction } from './MailboxReading'

const EditIcon = semanticIconComponent('action.edit')

export type FillQueuedDraft = (text: string) => Promise<string | void>

export function QueuedDraftAction({ entry, onFill, labelled }: {
  entry: ComposerQueuedMessage
  onFill?: FillQueuedDraft | undefined
  labelled?: boolean
}) {
  if (!onFill) return <button type="button" className="composer-tool" disabled title="当前视图没有可写的草稿">填入草稿</button>
  return <MailboxDraftAction value={entry.text} labelled={!!labelled}
    onFill={() => onFill(restoreComposerInput(entry.text, entry.inputImages))} />
}

export function QueuedEditAction({ editable, onEdit, labelled }: {
  editable: boolean
  onEdit?: React.MouseEventHandler<HTMLButtonElement> | undefined
  labelled?: boolean
}) {
  const disabled = !editable || !onEdit
  const hint = !editable ? '不能更改已锁定的原文，可填入草稿另行编辑' : !onEdit ? '当前无法编辑原件' : '编辑待发原文，保存不会发送'
  return <button type="button" className="composer-tool" aria-label="编辑这条待发消息" title={hint}
    disabled={disabled} onClick={onEdit}><EditIcon size={14} aria-hidden="true" />{labelled ? '编辑' : null}</button>
}

export function QueuedDeliveryFailure({ entry, copy, embedded, originalActions, pendingMessage }: {
  entry: ComposerQueuedMessage
  copy?: ((text: string) => Promise<boolean>) | undefined
  embedded?: boolean
  originalActions?: ReactNode
  pendingMessage?: ReactNode
}) {
  const diagnostic = queuedMessageDiagnostic(entry), logId = diagnostic?.logId
  const [log, setLog] = useState(() => logId ? messageDeliveryDiagnostics.get(logId) : undefined)
  useEffect(() => {
    if (!logId) return
    const update = () => setLog(messageDeliveryDiagnostics.get(logId))
    update()
    return messageDeliveryDiagnostics.subscribe(update)
  }, [logId])
  if (!diagnostic) return null
  return <MessageDeliveryFailure {...diagnostic} compact embedded={embedded ?? false} originalActions={originalActions} pendingMessage={pendingMessage}
    log={log?.record.logId === logId ? log : undefined} copyText={copy ?? (async () => false)} />
}

/** The disclosure is read-only. Only explicit actions can change the queue or the draft. */
export function QueuedMessageDetails({ id, entry, fallback, onFill, onEdit, deliveryActions, children }: {
  id: string
  entry: ComposerQueuedMessage
  fallback: string
  onFill: FillQueuedDraft | undefined
  onEdit: (() => void) | undefined
  deliveryActions: ReactNode
  children: ReactNode
}) {
  const { edit } = queuedMessageActions(entry)
  const message = <div className="queued-message-original">
    <QueuedMessageBody entry={entry} />
    <div className="queued-message-tools" role="group" aria-label="原消息操作">
      <QueuedDraftAction entry={entry} onFill={onFill} labelled />
      <QueuedEditAction editable={edit} onEdit={onEdit} labelled />
      {children}
    </div>
    {!edit ? <p className="queued-message-hint">{onFill
      ? '原文已锁定。填入草稿可另行编辑，不影响原投递。' : '此处只读，可复制原文。'}</p> : null}
  </div>
  return <div className="composer-pending__details" id={id}>
    {queuedMessageDiagnostic(entry)
      ? <QueuedDeliveryFailure entry={entry} copy={copyDeliveryDiagnostic} embedded originalActions={deliveryActions} pendingMessage={message} />
      : <><p>{fallback}</p>{message}</>}
  </div>
}
