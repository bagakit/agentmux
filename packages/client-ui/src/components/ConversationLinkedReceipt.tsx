import { Activity, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { SemanticIcon } from '../theme/icons.js'
import type { SemanticIconId } from '../theme/icon-catalog.js'
import { ConversationDetailPopover } from './ConversationDetailPopover.js'

export type SubmissionReceiptMark = { icon: SemanticIconId; label: string; brief?: string; failed?: boolean }

/** An explicit Keep reader stays in place until its existing focus and selection are released. */
function holdsReading(node: HTMLElement | null) {
  if (!node) return false
  const doc = node.ownerDocument
  if (node.contains(doc.activeElement)) return true
  const selection = doc.defaultView?.getSelection()
  return Boolean(selection && !selection.isCollapsed && selection.rangeCount && selection.getRangeAt(0).intersectsNode(node))
}

/** The receipt and its original share an anchor, one dialog and the exact captured reader. */
export function ConversationLinkedReceipt({ mark, clock, compact, hide, reveal, openOriginal, onOpenChange, children }: {
  mark: SubmissionReceiptMark; clock: string; compact: boolean; hide: boolean; reveal: boolean
  openOriginal?: boolean | undefined
  onOpenChange?: ((open: boolean) => void) | undefined
  children: ReactNode
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const inline = useRef<HTMLDetailsElement>(null)
  const [page, setPage] = useState<'status' | 'original' | null>(null)
  const [read, setRead] = useState(false)
  const [, refreshFocus] = useState(0)
  const refresh = () => refreshFocus(previous => previous + 1)
  const readingInline = holdsReading(inline.current)
  const showInline = !page && (!compact || readingInline)
  const visible = !hide || Boolean(page || reveal || openOriginal) || holdsReading(trigger.current)
  const previousPage = useRef(page)
  useEffect(() => {
    const doc = inline.current?.ownerDocument
    if (!readingInline || !doc) return
    doc.addEventListener('selectionchange', refresh)
    return () => doc.removeEventListener('selectionchange', refresh)
  }, [readingInline])
  useLayoutEffect(() => {
    if (!reveal) return
    onOpenChange?.(true)
    if (!trigger.current) return
    trigger.current.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    setRead(true)
    setPage('original')
  }, [reveal])
  useLayoutEffect(() => {
    if (openOriginal && !showInline) {
      setRead(true)
      setPage('original')
    }
  }, [openOriginal, showInline])
  useLayoutEffect(() => {
    if (page === 'original' && previousPage.current === 'status') {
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
  if (showInline) return <details ref={inline} open className="message-disclosure" data-submission
    onFocusCapture={refresh} onBlurCapture={refresh}>
    <summary hidden>原提交</summary>
    <div className="message-disclosure__body">{children}</div>
  </details>

  const title = mark.label + ' · 原提交 ' + clock
  return <><button ref={trigger} type="button" className="conversation-receipt-mark" hidden={!visible}
    data-failed={mark.failed || undefined} title={title} aria-label={title} aria-haspopup="dialog"
    aria-expanded={Boolean(page)} aria-controls={page ? id : undefined} onFocus={refresh} onBlur={refresh}
    onClick={() => page ? close() : setPage('status')}>
    <SemanticIcon name={mark.icon} size={14} aria-hidden="true" />{mark.brief && <span>{mark.brief}</span>}<time>{clock}</time>
  </button>{(page || read) && trigger.current && <Activity mode={page ? 'visible' : 'hidden'}>
    <ConversationDetailPopover anchor={trigger.current} id={id} title={page === 'status' ? '投递状态' : '原提交'} onClose={close}>
      {page === 'status' && <>
        <p className="conversation-receipt-panel__state" data-failed={mark.failed || undefined}><SemanticIcon name={mark.icon} size={15} aria-hidden="true" />{mark.label}</p>
        <dl className="conversation-receipt-panel__facts"><dt>原提交时间</dt><dd>{clock}</dd><dt>原生记录</dt><dd>已对应</dd></dl>
        <button type="button" className="conversation-receipt-panel__original" onClick={readOriginal}>
          查看原提交<SemanticIcon name="navigation.disclosure" size={12} aria-hidden="true" /></button>
      </>}
      {read && <Activity mode={page === 'original' ? 'visible' : 'hidden'}><div className="conversation-submission-reader" data-reading-original={page === 'original' || undefined}>{children}</div></Activity>}
    </ConversationDetailPopover>
  </Activity>}</>
}
