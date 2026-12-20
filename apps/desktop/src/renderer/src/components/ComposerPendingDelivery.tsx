import { originalInputIsInspectionOnly } from '@agentmux/core/input-receipt-projection'
import { ActionFeedback } from '@agentmux/client-ui/components/ActionFeedback'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { autoUpdate, computePosition, offset, shift, size } from '@floating-ui/dom'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject, type ReactNode } from 'react'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { presentMessageDeliveryFailure } from '@agentmux/client-ui/message-delivery-presentation'
import { queuedMessageActions, queuedMessageState, queuedMessageDiagnostic, queuedInputContinuationLabel, queuedSendDetail,
  type ComposerQueuedMessage, type ArchiveQueuedMessage, type MoveQueuedMessageToDraft } from '../lib/queued-message'
import { QueuedMessageDetails, type FillQueuedDraft } from './QueuedMessageActions'
import { ComposerQueuedMessageEditor, type EditQueuedMessage } from './ComposerQueuedMessageEditor'
import { WindowOverlayPortal } from './WindowOverlayHost'
import type { PendingDeliveryLayout } from '../lib/pending-delivery-layout'
import { messageDeliveryDiagnostics } from '../lib/message-delivery-diagnostics'

const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeStatusUnknownIcon = semanticIconComponent('status.unknown')
const ThemeStatusWarningIcon = semanticIconComponent('status.warning')
const ThemeQueuedIcon = semanticIconComponent('status.queued')
const ThemeHistoryIcon = semanticIconComponent('object.history')
const ThemeActionArchiveIcon = semanticIconComponent('action.archive')
const ThemeActionSubmitIcon = semanticIconComponent('action.submit')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeStatusCopiedIcon = semanticIconComponent('status.copied')
const ThemeActionCopyIcon = semanticIconComponent('action.copy')
const ThemeStatusConfirmedIcon = semanticIconComponent('action.confirm')
const ThemeMailIcon = semanticIconComponent('object.mail')

// The positioned list owns its rows' offsets. The selected card's transform can
// still be moving, so align its layout box without scrolling any parent surface.
function revealQueueRow(card: HTMLElement, y = card.offsetTop, height = card.offsetHeight) {
  const list = card.parentElement!
  const top = list.scrollTop, bottomAligned = y + height - list.clientHeight
  // A tall row already surrounding the viewport also keeps its reading position.
  const min = Math.min(y, bottomAligned), max = Math.max(y, bottomAligned)
  if (top < min) list.scrollTop = min
  else if (top > max) list.scrollTop = max
}

/** Original queue facts, viewed by operation identity; this surface owns no delivery state. */
export function ComposerPendingDelivery({ queued, pendingInteraction, composerRef, anchorRef, layout, surfaceRef, onSend, onCancelPreparation, onCopy, onFill, onEdit, onArchive, onMoveToDraft, sendImmediately = false, suppressed = false, returning = false, onMore, notice, noticeRevision }: {
  queued: readonly ComposerQueuedMessage[]
  pendingInteraction: boolean
  composerRef: RefObject<HTMLElement | null>
  anchorRef: RefObject<HTMLButtonElement | null>
  layout?: PendingDeliveryLayout | undefined
  surfaceRef: RefObject<HTMLElement | null>
  onSend?: ((id: string) => void) | undefined
  onCancelPreparation?: ((id: string) => void) | undefined
  onCopy?: ((text: string) => Promise<boolean>) | undefined
  onFill?: FillQueuedDraft | undefined
  onEdit?: EditQueuedMessage | undefined
  onMoveToDraft?: MoveQueuedMessageToDraft | undefined
  onArchive?: ArchiveQueuedMessage | undefined
  sendImmediately?: boolean
  suppressed?: boolean
  returning?: boolean
  onMore: (id: string) => void
  /** Existing notice owner supplies presentation only, never queue or delivery state. */
  notice?: ReactNode
  noticeRevision?: unknown
}) {
  const [editRequest, setEditingId] = useState<string | null>(null)
  const [selection, setSelectedId] = useState<string | null>(null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [detailsRequest, setDetailsId] = useState<string | null>(null)
  const disclosureId = useId()
  const disclosureRef = useRef<HTMLButtonElement>(null)
  const [copyResult, setCopyResult] = useState<{ id: string; text: string; state: 'copied' | 'failed' } | null>(null)
  const copyActionRef = useRef(0)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const queuedRef = useRef(queued)
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const listRef = useRef<HTMLOListElement>(null)
  const active = queued.find(entry => entry.preparing || entry.sending)
  function offersDetails(entry: ComposerQueuedMessage, diagnostic: ReturnType<typeof queuedMessageDiagnostic>) {
    return Boolean(diagnostic || entry.preparationWait || entry.storageWait || entry.recoveryNotSent || entry.status === 'failed' || !entry.deliverable || pendingInteraction)
  }
  // An operation can leave the queue or lose its disclosure while focus is elsewhere.
  const editingId = editRequest && onEdit && queued.some(entry => entry.id === editRequest) ? editRequest : null
  const detailsId = detailsRequest && queued.some(entry => entry.id === detailsRequest && offersDetails(entry, queuedMessageDiagnostic(entry))) ? detailsRequest : null
  const selectedId = selection && queued.some(entry => entry.id === selection) ? selection : null
  // A returning operation must not reclaim focus or scroll the current draft.
  if (editRequest !== editingId) setEditingId(null)
  if (detailsRequest !== detailsId) setDetailsId(null)
  if (selection !== selectedId) setSelectedId(null)
  const expanded = Boolean(detailsId)
  const selected = queued.find(entry => entry.id === (editingId ?? detailsId ?? hoveredId ?? selectedId)) ?? active ?? queued.find(entry => entry.deliverable) ?? queued[0]
  const currentIndex = selected ? queued.indexOf(selected) : -1
  const selectedLogId = selected ? queuedMessageDiagnostic(selected)?.logId : undefined
  const selectedLog = useMemo(() => selectedLogId ? messageDeliveryDiagnostics.get(selectedLogId) : undefined, [selectedLogId])
  // Queue facts keep rendering; native resize owns geometry after membership/order settles.
  const orderedOperationIds = JSON.stringify(queued.map(entry => entry.id))

  function paintPointer() {
    const floating = surfaceRef.current, pointer = pointerRef.current
    if (!pointer || !floating?.isConnected || floating.closest('[hidden], [inert]')) return
    const rect = floating.getBoundingClientRect()
    floating.style.setProperty('--queue-pointer-x', pointer.x - rect.left + 'px')
    floating.style.setProperty('--queue-pointer-y', pointer.y - rect.top + 'px')
  }

  useLayoutEffect(() => { queuedRef.current = queued }, [queued])
  useLayoutEffect(() => () => {
    copyActionRef.current++
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
  }, [])

  async function copy(entry: ComposerQueuedMessage) {
    const action = ++copyActionRef.current
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
    setCopyResult(null)
    let accepted = false
    try { accepted = (await onCopy?.(entry.text)) === true } catch { /* The original clipboard owner reports errors. */ }
    if (action !== copyActionRef.current || !queuedRef.current.some(current => current.id === entry.id && current.text === entry.text)) return
    setCopyResult({ id: entry.id, text: entry.text, state: accepted ? 'copied' : 'failed' })
    copyTimerRef.current = setTimeout(() => {
      if (action === copyActionRef.current) setCopyResult(null)
      copyTimerRef.current = null
    }, 1600)
  }

  // A failure is inserted before the open card. Do not let the card's resize
  // observer scroll the failure away, or move focus out of the user's editor.
  const readingNotice = useRef(false)
  useLayoutEffect(() => {
    const list = listRef.current
    readingNotice.current = Boolean(notice && !suppressed)
    if (readingNotice.current && list?.scrollTop) list.scrollTop = 0
  }, [Boolean(notice), noticeRevision, suppressed])

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || suppressed) return
    let bottomGutter = 0
    const updateScrollPivot = () => {
      const top = list.scrollTop
      list.style.setProperty('--queue-pivot-y', top + list.clientHeight - bottomGutter + 'px')
      list.style.setProperty('--queue-scroll-y', top + 'px')
    }
    const updateLayoutPivot = () => {
      const offsets = Array.from(list.children, card => ({
        card: card as HTMLElement, x: (card as HTMLElement).offsetLeft, y: (card as HTMLElement).offsetTop,
        width: (card as HTMLElement).offsetWidth, height: (card as HTMLElement).offsetHeight
      }))
      const style = getComputedStyle(list)
      bottomGutter = parseFloat(style.paddingBottom)
      const right = list.clientWidth - parseFloat(style.paddingRight)
      const height = list.offsetHeight
      const openId = editingId ?? detailsId
      const open = openId && offsets.find(({ card }) => card.dataset.operationId === openId)
      if (open && !readingNotice.current) revealQueueRow(open.card, open.y, open.height)
      updateScrollPivot()
      list.style.setProperty('--queue-pivot-x', right + 'px')
      list.style.setProperty('--queue-viewport-height', height + 'px')
      for (const { card, x, y, width, height } of offsets) {
        card.style.setProperty('--queue-offset-x', x + 'px')
        card.style.setProperty('--queue-offset-y', y + 'px')
        card.style.setProperty('--queue-card-width', width + 'px')
        card.style.setProperty('--queue-card-height', height + 'px')
      }
    }
    updateLayoutPivot()
    // Native scrolling changes only the shared pivot, not React or queue state.
    list.addEventListener('scroll', updateScrollPivot, { passive: true })
    const resize = new ResizeObserver(updateLayoutPivot)
    resize.observe(list)
    for (const card of list.children) resize.observe(card)
    return () => { list.removeEventListener('scroll', updateScrollPivot); resize.disconnect() }
  }, [orderedOperationIds, editingId, detailsId, suppressed, Boolean(notice)])

  // A single compact row has no sibling to scroll past. Expanded rows follow
  // their measured size above. A focused row keeps its place as delivery advances.
  const revealId = !editingId && !detailsId && (queued.length > 1 || notice) ? selectedId ?? active?.id : undefined
  useLayoutEffect(() => {
    if (suppressed || !revealId || readingNotice.current) return
    const card = Array.from(listRef.current?.children ?? []).find(node => (node as HTMLElement).dataset.operationId === revealId)
    if (card) revealQueueRow(card as HTMLElement)
  }, [revealId, suppressed])

  // Queue entries share one surface. Its resize observer owns changes in content size.
  const hasSurface = Boolean(selected || notice)
  useEffect(() => {
    const composer = composerRef.current, floating = surfaceRef.current
    if (suppressed || !hasSurface || !composer?.isConnected || !floating) return
    const region = layout?.boundaryRef.current
    const document = composer.ownerDocument
    let disposed = false, revision = 0, geometryFrame = 0
    const scheduleUpdate = () => {
      if (disposed || geometryFrame) return
      geometryFrame = requestAnimationFrame(() => { geometryFrame = 0; void update() })
    }
    const update = async () => {
      const request = ++revision
      if (!composer.isConnected || composer.closest('[hidden], [inert]')) return
      const tool = composer.getBoundingClientRect()
      // The transparent gutter protects outlines and shadows; the painted card
      // edge, rather than its scrollport, stays attached to the original Tool.
      const cards = listRef.current!
      const style = getComputedStyle(cards)
      const rightGutter = parseFloat(style.paddingRight) + cards.offsetWidth - cards.clientWidth
      const bottomGutter = parseFloat(style.paddingBottom)
      const right = Math.min(document.documentElement.clientWidth, tool.right + rightGutter)
      const gap = Math.max(0, 8 - bottomGutter)
      floating.style.left = 'auto'; floating.style.right = document.documentElement.clientWidth - right + 'px'
      const reference = { contextElement: composer, getBoundingClientRect: () => new DOMRect(right, tool.top, 0, 0) }
      const padding = { top: 8, left: 8, right: 0, bottom: 0 }
      const boundary = region ?? 'clippingAncestors'
      const locate = (gap: number) => computePosition(reference, floating, {
        strategy: 'fixed', placement: 'top-end', middleware: [offset(gap), shift({ boundary, padding }),
          size({ boundary, padding, apply({ availableWidth, availableHeight }) {
            if (disposed || request !== revision) return
            floating.style.maxWidth = Math.max(0, Math.min(expanded ? 432 : 360, availableWidth, tool.right - (region?.getBoundingClientRect().left ?? 0) - 8)) + 'px'
            floating.style.maxHeight = Math.max(0, Math.min(expanded ? 440 : 320, availableHeight)) + 'px'
          } })]
      })
      let position = await locate(gap)
      // The original layout owners expose at most the cursor, two status rows,
      // helper and current request. Recheck a move without scanning history.
      for (let barrier = 0; barrier < 5; barrier++) {
        const width = floating.offsetWidth, height = floating.offsetHeight
        const overlapTop = layout?.readOverlapTop(new DOMRect(right - width, position.y, width, height))
        if (overlapTop === undefined) break
        position = await locate(Math.max(gap, tool.top - overlapTop + 2))
      }
      if (disposed || request !== revision) return
      floating.style.top = position.y + 'px'
      floating.dataset.positioned = 'true'
      layout?.reserveReadingSpace?.(new DOMRect(right - floating.offsetWidth, position.y, floating.offsetWidth, floating.offsetHeight))
      paintPointer()
    }
    const stopLayout = layout?.subscribe(scheduleUpdate)
    const stop = autoUpdate(composer, floating, scheduleUpdate)
    return () => { disposed = true; stop(); stopLayout?.(); cancelAnimationFrame(geometryFrame); layout?.reserveReadingSpace?.(null) }
  }, [composerRef, surfaceRef, layout, hasSurface, suppressed, expanded])

  useLayoutEffect(() => {
    const floating = surfaceRef.current
    if (suppressed || !queued.length || !floating) return
    const hover = matchMedia('(hover: hover) and (pointer: fine)')
    let frame = 0
    const paint = () => { frame = 0; paintPointer() }
    const move = (event: PointerEvent) => {
      if (!hover.matches || event.pointerType === 'touch') return
      pointerRef.current = { x: event.clientX, y: event.clientY }
      if (!frame) frame = requestAnimationFrame(paint)
    }
    const reset = () => {
      pointerRef.current = null
      setHoveredId(null)
      floating.style.removeProperty('--queue-pointer-x')
      floating.style.removeProperty('--queue-pointer-y')
    }
    const resize = new ResizeObserver(() => { if (pointerRef.current && !frame) frame = requestAnimationFrame(paint) })
    resize.observe(floating)
    document.addEventListener('pointermove', move, { passive: true })
    const leave = (event: PointerEvent) => { if (!event.relatedTarget) reset() }
    window.addEventListener('pointerout', leave)
    window.addEventListener('blur', reset)
    hover.addEventListener('change', reset)
    return () => {
      document.removeEventListener('pointermove', move)
      window.removeEventListener('pointerout', leave)
      window.removeEventListener('blur', reset)
      hover.removeEventListener('change', reset)
      resize.disconnect()
      reset()
      cancelAnimationFrame(frame)
    }
  }, [queued.length > 0, suppressed])

  useLayoutEffect(() => {
    if (!suppressed && editingId) {
      surfaceRef.current?.querySelector<HTMLElement>('.composer-queued-editor :is(textarea, [role="textbox"])')?.focus({ preventScroll: true })
    }
  }, [suppressed, editingId, surfaceRef])

  if (!hasSurface) return null
  const select = (id: string) => {
    if (editingId) return
    setHoveredId(null)
    setSelectedId(id)
    if (detailsId && detailsId !== id) setDetailsId(null)
  }
  const move = (index: number) => {
    const nextIndex = Math.max(0, Math.min(queued.length - 1, index))
    const entry = queued[nextIndex]
    if (!entry) return
    select(entry.id)
    const node = listRef.current?.querySelector<HTMLElement>('[data-queue-index="' + nextIndex + '"]')
    node?.focus({ preventScroll: true })
    // Repeating Home/End after manual scrolling keeps the same selection.
    if (node && (entry.id === revealId || entry.id === detailsId)) revealQueueRow(node)
  }
  return <WindowOverlayPortal>
    <section ref={surfaceRef} className="composer-pending" aria-label={selected ? '待发消息' : 'Message Tool 提醒'} hidden={suppressed} data-state={suppressed ? 'closed' : 'open'}
      data-expanded={expanded || undefined} data-mailbox-returning={returning || undefined} data-editing={(selected?.id === editingId && Boolean(onEdit)) || undefined}
      data-operation-id={selected?.id} data-count={queued.length}
      onPointerLeave={() => setHoveredId(null)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setSelectedId(null) }}
      onKeyDown={event => {
        if (editingId || isImeOwnedKeyboardEvent(event)) return
        if (event.key === 'Escape') {
          event.preventDefault()
          if (detailsId) {
            event.stopPropagation()
            disclosureRef.current?.focus()
            setDetailsId(null)
          } else anchorRef.current?.focus()
          return
        }
        const node = event.target as Node
        const target = node.nodeType === Node.ELEMENT_NODE ? node as Element : null
        if (target?.closest('.composer-pending__details, .composer-pending__notice')) return
        const focusedIndex = Number(target?.closest<HTMLElement>('[data-queue-index]')?.dataset.queueIndex ?? currentIndex)
        if (event.key === 'ArrowDown') { event.preventDefault(); move(focusedIndex + 1) }
        else if (event.key === 'ArrowUp') { event.preventDefault(); move(focusedIndex - 1) }
        else if (event.key === 'Home') { event.preventDefault(); move(0) }
        else if (event.key === 'End') { event.preventDefault(); move(queued.length - 1) }
      }}>

        <ol ref={listRef} className="composer-pending__cards" aria-label="逐条待发消息"
          onFocusCapture={event => { readingNotice.current = !!event.target.closest('.composer-pending__notice') }}
          onPointerDownCapture={event => { readingNotice.current = !!(event.target as Element).closest('.composer-pending__notice') }}>
          {!suppressed && notice ? <li className="composer-pending__notice">{notice}</li> : null}
          {queued.map((entry, index) => {
            const state = queuedMessageState(entry, pendingInteraction)
            const immediate = entry.immediateSend ?? sendImmediately
            const continuation = queuedInputContinuationLabel(entry)
            const controls = queuedMessageActions(entry)
            const { accepted, cancel, move: moveToDraft } = controls
            const canSend = controls.send && entry.id !== editingId && !state.busy && Boolean(onSend)
            const editing = entry.id === editingId && Boolean(onEdit)
            const storageWaiting = !accepted && entry.storageWait === 'waiting'
            const diagnostic = queuedMessageDiagnostic(entry)
            const presentation = diagnostic && !entry.archived ? presentMessageDeliveryFailure({ ...diagnostic,
              ...(entry.id === selected?.id && selectedLog ? { log: selectedLog } : {}) }) : undefined
            const outcome = entry.inputReceipt || entry.nativeAdmitted ? presentation : undefined
            const label = outcome?.title ?? state.label
            const description = presentation?.state ?? state.detail
            const hasDetails = offersDetails(entry, diagnostic)
            const detailsOpen = !editing && hasDetails && detailsId === entry.id
            const toggle = () => { select(entry.id); setDetailsId(detailsOpen ? null : entry.id) }
            const beginEdit = () => { setSelectedId(entry.id); setDetailsId(null); setEditingId(entry.id); setCopyResult(null) }
            const confirmed = outcome?.kind === 'native-admitted' || outcome?.kind === 'admitted' || outcome?.kind === 'terminal-confirmed'
            const unknown = outcome ? outcome.kind === 'unknown' : entry.unconfirmed
            const attention = entry.imageWait && !accepted || outcome && !['saved-waiting', 'stopped', 'launch-carried'].includes(outcome.kind)
            const Icon = state.busy ? ThemeStatusLoadingIcon : confirmed ? ThemeStatusConfirmedIcon : unknown ? ThemeStatusUnknownIcon
              : attention || (!outcome && (!entry.deliverable || entry.error || entry.status === 'failed')) ? ThemeStatusWarningIcon : entry.archived ? ThemeHistoryIcon : ThemeQueuedIcon
            const copied = copyResult?.id === entry.id && copyResult.text === entry.text ? copyResult.state : 'idle'
            const statusIcon = <Icon size={12} animation={state.busy ? 'spin' : 'none'} aria-hidden="true" />
            const status = hasDetails && !editing ? <button type="button" className="composer-pending__state composer-pending__disclosure"
                ref={detailsOpen ? disclosureRef : undefined} aria-expanded={detailsOpen} aria-controls={detailsOpen ? disclosureId : undefined}
                aria-label={label + '，投递详情'} aria-description={description} title={detailsOpen ? undefined : label + '\n' + description}
                data-attention={unknown || Icon === ThemeStatusWarningIcon || undefined}
                onClick={toggle}>
                {statusIcon}
              </button>
              : <span className="composer-pending__state" aria-label={label} title={state.detail}>{statusIcon}<span className="composer-pending__sr-only">{label}</span></span>
            const archive = !editing && entry.id === selected?.id && onArchive ? <button type="button" className={cancel ? 'composer-tool composer-pending__cancel' : 'composer-tool composer-pending__archive'}
              aria-label={cancel ? '取消发送' : '归档这条待发消息'}
              title={cancel ? '取消发送，原文保留在已归档' : '归档原条目，保留原文和投递记录'}
              disabled={Boolean(editingId) || state.busy} onClick={() => {
                void onArchive(entry.id, entry.text, cancel ? 'cancel' : true)
              }}>{cancel ? <span>取消</span> : <><ThemeActionArchiveIcon size={13} aria-hidden="true" />{detailsOpen ? '归档' : null}</>}</button> : null
            const copyOriginal = <button type="button" className="composer-tool composer-pending__copy" aria-label="复制这条待发消息"
              title={copied === 'copied' ? '已复制' : copied === 'failed' ? '复制未确认，请重试' : '复制全文'} data-copy-state={copied} disabled={!onCopy}
              onClick={() => { void copy(entry) }}>{copied === 'copied' ? <ThemeStatusCopiedIcon size={13} aria-hidden="true" /> : copied === 'failed' ? <ThemeStatusWarningIcon size={13} aria-hidden="true" /> : <ThemeActionCopyIcon size={13} aria-hidden="true" />}{detailsOpen ? copied === 'copied' ? '原文已复制' : '复制原文' : null}</button>
            const showDeliveryActions = detailsOpen && !!diagnostic && !storageWaiting
            const moveAction = !editing && moveToDraft && onMoveToDraft ? <button type="button" className="composer-tool composer-pending__recover" disabled={Boolean(editingId) || state.busy} title={entry.imageWait ? '停止原等待并移至草稿，替换图片后再发送' : '保留原投递记录，将正文追加到当前草稿；不会立即发送'} onClick={() => { void onMoveToDraft(entry.id, entry.text, entry.imageWait) }}>移至草稿</button> : null
            const sendAction = !editing && controls.send && (!hasDetails || canSend) ? <button type="button" className="composer-pending__send" aria-label={continuation ?? (entry.terminalSend ? '将这条待发消息发送至终端' : immediate ? '立即发送这条待发消息' : '发送这条待发消息')} title={canSend ? continuation ?? queuedSendDetail(entry) : !onSend ? '当前显示面只读' : state.detail}
              disabled={!canSend} onClick={() => {
                if (originalInputIsInspectionOnly(entry.inputReceipt)) { select(entry.id); setDetailsId(entry.id) }
                onSend?.(entry.id)
              }}>{continuation ? <ThemeActionRefreshIcon size={14} aria-hidden="true" /> : <ThemeActionSubmitIcon size={14} aria-hidden="true" />}{showDeliveryActions ? continuation : null}</button> : null
            const stopAction = detailsOpen && controls.stop && !storageWaiting && onCancelPreparation ? <button type="button" className={showDeliveryActions ? undefined : 'composer-tool'}
              onClick={() => { disclosureRef.current?.focus(); onCancelPreparation(entry.id) }}>停止等待</button> : null
            const deliveryActions = showDeliveryActions && ((continuation && sendAction) || moveAction || stopAction)
              ? <>{continuation && sendAction}{moveAction}{stopAction}</> : null
            const actions = <div className="composer-pending__actions">
              {storageWaiting ? onCancelPreparation && <button type="button" className="composer-tool composer-pending__stop"
                disabled={state.busy} title={state.busy ? state.detail : '停止等待并保留原消息'} onClick={event => {
                  const button = event.currentTarget
                  if (button.ownerDocument.activeElement === button) button.parentElement?.querySelector<HTMLElement>('.composer-pending__more')?.focus()
                  onCancelPreparation(entry.id)
                }}><span>停止等待</span></button> : <>
                {hasDetails && !cancel ? null : archive}
                {!showDeliveryActions && moveAction}
                {!showDeliveryActions || !continuation ? sendAction : null}
                {!hasDetails || editing ? copyOriginal : null}
              </>}
              <button type="button" className="composer-tool composer-pending__more" aria-label="全文 · 在 Outbox 查看这条待发消息" title="在 Mail 查看全文、状态和原操作" disabled={Boolean(editingId)} onClick={() => onMore(entry.id)}>
                <span aria-hidden="true">{index + 1}/{queued.length}</span><ThemeMailIcon size={13} aria-hidden="true" />
              </button>
            </div>
            return <li key={entry.id} className="composer-pending__card" data-operation-id={entry.id}
              data-queue-index={index} style={{ '--queue-depth': Math.min(4, Math.abs(index - currentIndex)) } as CSSProperties} data-selected={entry.id === selected?.id} data-busy={state.busy} data-editing={editing} data-details-open={detailsOpen || undefined}
              tabIndex={0} aria-label={'待发 ' + (index + 1) + ': ' + entry.text}
              onPointerMove={event => { if (!editingId && !detailsId && event.pointerType !== 'touch' && entry.id !== hoveredId) setHoveredId(entry.id) }}
              onPointerLeave={() => setHoveredId(current => current === entry.id ? null : current)} onFocus={() => select(entry.id)}>
              {editing && onEdit ? <ComposerQueuedMessageEditor key={entry.id} entry={entry} positionedByList status={status} tools={actions} onSave={onEdit} onCancel={() => {
                setEditingId(null)
                const card = listRef.current?.querySelector<HTMLElement>('[data-selected="true"]')
                if (card?.contains(card.ownerDocument.activeElement)) card.focus({ preventScroll: true })
              }} /> : <button type="button" className="composer-pending__preview"
                aria-label={hasDetails ? detailsOpen ? '收起原消息' : '查看原消息' : '编辑这条待发消息'}
                aria-expanded={hasDetails ? detailsOpen : undefined} aria-controls={detailsOpen ? disclosureId : undefined}
                disabled={Boolean(editingId) || !hasDetails && (!controls.edit || !onEdit)}
                onClick={hasDetails ? toggle : beginEdit}>{detailsOpen ? label : entry.text.replace(/\s+/g, ' ').trim()}</button>}
              {editing ? null : <>{status}{actions}</>}
              {detailsOpen && !suppressed ? <QueuedMessageDetails id={disclosureId} entry={entry} fallback={state.detail}
                deliveryActions={deliveryActions}
                onFill={onFill} onEdit={onEdit && !editingId ? beginEdit : undefined}>
                {copyOriginal}
                {!showDeliveryActions && stopAction}
                {cancel || storageWaiting ? null : archive}
              </QueuedMessageDetails> : null}
            </li>
          })}
        </ol>
        <ActionFeedback className="composer-pending__sr-only" role="status">{copyResult && queued.some(entry => entry.id === copyResult.id && entry.text === copyResult.text) ? copyResult.state === 'copied' ? '已复制待发消息' : '复制未确认，请重试' : ''}</ActionFeedback>
    </section>
  </WindowOverlayPortal>
}
