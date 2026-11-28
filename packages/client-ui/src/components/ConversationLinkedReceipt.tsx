import { Activity, createContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { SemanticIcon } from '../theme/icons.js'
import { ConversationReceiptMarkContent, conversationReceiptMarkAttributes, type ConversationReceiptMark } from './ConversationReceiptMark.js'
import { ConversationDetailPopover } from './ConversationDetailPopover.js'

export const SubmissionPopoverReading = createContext(false)

/** The receipt and its original share an anchor, one dialog and the exact captured reader. */
export function ConversationLinkedReceipt({ mark, clock, hide, reveal, revealRecord, repeatsBody, recordDetails, attachRecordToOwner, openOriginal, onOpenChange, children }: {
  mark: ConversationReceiptMark; clock: string; hide: boolean; reveal: boolean; revealRecord?: string | undefined
  repeatsBody?(): boolean
  recordDetails: ReactNode
  attachRecordToOwner?: boolean
  openOriginal?: boolean | undefined
  onOpenChange?: ((open: boolean) => void) | undefined
  children?: ReactNode
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [page, setPage] = useState<'status' | 'record' | 'original' | null>(null)
  const [read, setRead] = useState(false)
  const [focused, setFocused] = useState(false)
  const visible = !hide || Boolean(page || reveal || revealRecord || openOriginal) || focused
  const showRecordLink = page === 'status' && (children == null || repeatsBody?.())
  const previousPage = useRef(page)
  useLayoutEffect(() => {
    if (!reveal) return
    onOpenChange?.(true)
    if (!trigger.current) return
    trigger.current.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    setRead(true)
    setPage('original')
  }, [reveal])
  useLayoutEffect(() => {
    if (openOriginal) {
      setRead(true)
      setPage('original')
    }
  }, [openOriginal])
  useLayoutEffect(() => {
    if (!revealRecord) return
    trigger.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    setPage('record')
  }, [revealRecord])
  useLayoutEffect(() => {
    if (page && previousPage.current && page !== previousPage.current) {
      trigger.current?.ownerDocument.getElementById(id)?.focus({ preventScroll: true })
    }
    previousPage.current = page
  }, [page, id])
  function close() {
    setPage(null)
    if (page === 'original') onOpenChange?.(false)
  }
  function readOriginal() {
    setRead(true)
    setPage('original')
    onOpenChange?.(true)
  }
  const title = [mark.label, mark.hint, '原提交 ' + clock].filter(Boolean).join(' · ')
  return <><button ref={trigger} type="button" {...conversationReceiptMarkAttributes(mark, title)} hidden={!visible} aria-haspopup="dialog"
    aria-expanded={Boolean(page)} aria-controls={page ? id : undefined} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onClick={() => page ? close() : setPage('status')}>
    <ConversationReceiptMarkContent mark={mark} /><time>{clock}</time>
  </button>{(page || read) && trigger.current && <Activity mode={page ? 'visible' : 'hidden'}>
    <ConversationDetailPopover anchor={trigger.current} avoidOverlapWith={trigger.current.closest<HTMLElement>('[data-message-id]')}
      attachToOwner={page === 'record' && attachRecordToOwner === true}
      id={id} title={page === 'status' ? '投递状态' : page === 'record' ? '记录详情' : '原提交'} onClose={close}
      heading={page === 'status' ? <span className="conversation-receipt-panel__state" data-failed={mark.failed || undefined}><SemanticIcon name={mark.icon} size={14} aria-hidden="true" />{mark.label}</span> : undefined}>
      {page === 'status' && mark.hint ? <p className="conversation-receipt-panel__hint">{mark.hint}</p> : null}
      {page === 'status' && <div className="conversation-receipt-panel__footer">
        <dl className="conversation-receipt-panel__facts"><dt>原发送时间</dt><dd>{clock}</dd></dl>
        <button type="button" className="conversation-receipt-panel__original" onClick={showRecordLink ? () => setPage('record') : readOriginal}>
          {showRecordLink ? '记录详情' : '查看原提交'}<SemanticIcon name="navigation.disclosure" size={12} aria-hidden="true" /></button>
      </div>}
      {page === 'record' && <section className="conversation-receipt-record">
        {recordDetails}
        {children != null && <button type="button" className="conversation-receipt-panel__original" onClick={readOriginal}>
          查看完整原提交<SemanticIcon name="navigation.disclosure" size={12} aria-hidden="true" /></button>}
      </section>}
      {read && <Activity mode={page === 'original' ? 'visible' : 'hidden'}><div className="conversation-submission-reader" data-reading-original={page === 'original' || undefined}><SubmissionPopoverReading.Provider value>{children}</SubmissionPopoverReading.Provider></div></Activity>}
    </ConversationDetailPopover>
  </Activity>}</>
}
