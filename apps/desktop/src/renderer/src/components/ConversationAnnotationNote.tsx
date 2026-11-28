import { mintObjectId } from '@agentmux/core/object-id'
import type { ConversationAnnotationSelection } from '@agentmux/client-ui/conversation-annotation'
import { useClientUiPlatform } from '@agentmux/client-ui/platform'
import { autoUpdate, computePosition, flip, inline, offset, shift } from '@floating-ui/dom'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react'
import type { ConversationAnnotation } from '@agentmux/client-ui/components/ConversationMessage'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { ComposerEditFooter } from '@agentmux/client-ui/components/ComposerEditFooter'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { ComposerTextarea } from '@agentmux/client-ui/input'
import { FormRow } from '@agentmux/client-ui/components/FormRow'
import type { OpenHttpLinkOrigin } from '../lib/open-destination'
import { ConversationAnnotationDelivery } from './ConversationAnnotationDelivery'
import { WindowOverlayPortal } from './WindowOverlayHost'
import type { ConversationSideQuestionControls } from './AgentCurrentForkControls'
import type { CurrentForkReview } from '../lib/agent-current-fork'
import { selectedConversationMessageId, type ConversationQuoteBack } from '../lib/conversation-side-question'
import { useSideQuestionDraft } from '../lib/side-question-draft'

const ThemeActionCreateConversationIcon = semanticIconComponent('action.create-conversation')
const ThemeStatusCopiedIcon = semanticIconComponent('status.copied')
const ThemeActionCopyIcon = semanticIconComponent('action.copy')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeActionAddToDraftIcon = semanticIconComponent('action.add-to-draft')
const ThemeActionForkIcon = semanticIconComponent('action.fork-conversation')


export type AppendConversationAnnotation = (annotation: ConversationAnnotation, originalSessionId: string) => void

export type ConversationAnnotationNoteHandle = {
  select(target: ConversationAnnotationSelection, sourceSessionId: string): void
}
type Edit = { key: string; target: ConversationAnnotationSelection; sessionId: string; origin?: OpenHttpLinkOrigin }
type Position = { x: number; y: number; height: number; width: number }

function sameRange(left: Range, right: Range): boolean {
  return left.startContainer === right.startContainer && left.startOffset === right.startOffset &&
    left.endContainer === right.endContainer && left.endOffset === right.endOffset
}
function sameTarget(left: Edit, right: Edit): boolean {
  return left.sessionId === right.sessionId && left.target.messageId === right.target.messageId && sameRange(left.target.range, right.target.range)
}
function visibleRects(target: ConversationAnnotationSelection, region: HTMLElement | null): DOMRect[] {
  if (!region?.isConnected || !target.contextElement.isConnected ||
    !target.contextElement.contains(target.range.startContainer) || !target.contextElement.contains(target.range.endContainer) ||
    target.contextElement.closest('[hidden], [inert]') || target.range.toString() !== target.quote) return []
  const bounds = region.getBoundingClientRect()
  const viewport = target.contextElement.closest<HTMLElement>('.activity-feed')?.getBoundingClientRect()
  const bottom = Math.min(bounds.bottom, viewport?.bottom ?? bounds.bottom)
  const top = Math.max(bounds.top, viewport?.top ?? bounds.top)
  if (bounds.width <= 0 || bounds.height <= 0) return []
  return Array.from(target.range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0 &&
    Number.isFinite(rect.left) && Number.isFinite(rect.top) && rect.bottom > top && rect.top < bottom &&
    rect.right > bounds.left && rect.left < bounds.right).map(rect => {
      const left = Math.max(rect.left, bounds.left), clippedTop = Math.max(rect.top, top)
      return new DOMRect(left, clippedTop, Math.min(rect.right, bounds.right) - left, Math.min(rect.bottom, bottom) - clippedTop)
    })
}

/** Selection is transient reading chrome; only an explicit action owns a draft. */
export function ConversationAnnotationNote({ ref, sessionId, regionRef, active, origin, onAnnotate, sideQuestion, quoteBack }: {
  ref?: Ref<ConversationAnnotationNoteHandle>
  sessionId: string
  regionRef: RefObject<HTMLElement | null>
  active: boolean
  origin?: OpenHttpLinkOrigin
  onAnnotate?: AppendConversationAnnotation
  sideQuestion?: ConversationSideQuestionControls | undefined
  quoteBack?: ConversationQuoteBack | undefined
}) {
  const platform = useClientUiPlatform()
  const [selection, setSelection] = useState<Edit | null>(null)
  const [edit, setEdit] = useState<Edit | null>(null)
  const [note, setNote] = useState('')
  const [opened, setOpened] = useState<'annotation' | 'side-question' | null>(null)
  const { entry: sideEntry, draft: sideDraft, issue: sideSaveIssue } = useSideQuestionDraft(sideQuestion?.draftOwner, active && onAnnotate !== undefined)
  const [sideAnchor, setSideAnchor] = useState<{ operationId: string; edit: Edit } | null>(null)
  const [sideCheck, setSideCheck] = useState<{ operationId: string; pending: boolean; notice: string | null } | null>(null)
  const [sideError, setSideError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [copied, setCopied] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [rects, setRects] = useState<DOMRect[]>([])
  const [position, setPosition] = useState<Position | null>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const focusRequested = useRef<{ origin: Element | null } | null>(null)
  const current = useRef({ edit, note, pending }); current.current = { edit, note, pending }
  const currentSideEntry = useRef(sideEntry); currentSideEntry.current = sideEntry
  const available = active && onAnnotate !== undefined
  const sideOperation = sideQuestion?.operation?.id === sideDraft?.operationId ? sideQuestion?.operation : null
  const writingSide = !selection && sideDraft !== null && opened === 'side-question' && sideOperation?.phase !== 'review' && sideOperation?.phase !== 'settled'
  const editing = !selection && edit?.sessionId === sessionId && opened === 'annotation'
  const anchor = selection?.sessionId === sessionId ? selection : writingSide
    ? sideAnchor?.operationId === sideDraft?.operationId ? sideAnchor?.edit ?? null : null
    : edit?.sessionId === sessionId ? edit : null
  const showing = available && (writingSide || anchor !== null && (selection !== null || editing))
  const availableRef = useRef(showing); availableRef.current = showing

  useImperativeHandle(ref, () => ({
    select(target, sourceSessionId) {
      if (!onAnnotate || sourceSessionId !== sessionId || !target.messageId || !target.quote.trim()) return
      focusRequested.current = null
      const next = { key: mintObjectId(), target, sessionId: sourceSessionId, ...(origin ? { origin } : {}) }
      if (target.intent === 'edit') { beginEdit(next); return }
      if (!current.current.note.trim() && !current.current.pending) setEdit(null)
      setSelection(next)
      setOpened(null); setCopied(false); setError(null); setStatus(null); setPosition(null)
    }
  }), [onAnnotate, origin, sessionId])

  useEffect(() => {
    if (!selection || !available) return
    const dismissChangedSelection = () => {
      const native = window.getSelection()
      if (!native?.rangeCount || native.isCollapsed || !sameRange(native.getRangeAt(0), selection.target.range)) setSelection(null)
    }
    document.addEventListener('selectionchange', dismissChangedSelection)
    return () => document.removeEventListener('selectionchange', dismissChangedSelection)
  }, [selection, available])

  useLayoutEffect(() => {
    if (available) return
    focusRequested.current = null
    if (selection) {
      const nativeSelection = window.getSelection()
      if (nativeSelection?.rangeCount && sameRange(nativeSelection.getRangeAt(0), selection.target.range)) nativeSelection.removeAllRanges()
    }
    setSelection(null); setPosition(null); setRects([])
    if (edit && !note.trim() && !pending) { setEdit(null); if (opened === 'annotation') setOpened(null); setError(null) }
  }, [available, edit, note, opened, pending, selection])

  useEffect(() => {
    if (sideOperation?.phase !== 'settled') return
    sideEntry?.edit(null); setSideError(null)
    setOpened(value => value === 'side-question' ? null : value)
  }, [sideOperation?.phase, sideEntry])

  useEffect(() => {
    setSideAnchor(null); setSideCheck(null); setSideError(null)
    setOpened(value => value === 'side-question' ? null : value)
  }, [sideEntry])

  useLayoutEffect(() => {
    if (selection && selection.sessionId !== sessionId) setSelection(null)
  }, [selection, sessionId])

  useLayoutEffect(() => {
    if (!showing) { setRects([]); setPosition(null); return }
    let disposed = false, revision = 0
    const target = anchor?.target
    const update = async () => {
      if (disposed || !availableRef.current) return
      const request = ++revision, region = regionRef.current, surface = surfaceRef.current
      if (!region?.isConnected || !surface) return
      const next = target ? visibleRects(target, region) : []
      setRects(previous => previous.length === next.length && previous.every((r, i) =>
        r.left === next[i]!.left && r.top === next[i]!.top && r.width === next[i]!.width && r.height === next[i]!.height) ? previous : next)
      const bounds = region.getBoundingClientRect()
      const viewport = target?.contextElement.closest<HTMLElement>('.activity-feed')?.getBoundingClientRect() ?? bounds
      const left = Math.max(0, bounds.left, viewport.left), right = Math.min(window.innerWidth, bounds.right, viewport.right)
      const top = Math.max(0, bounds.top, viewport.top), bottom = Math.min(window.innerHeight, bounds.bottom, viewport.bottom)
      const clip = { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
      if (clip.width < 32 || clip.height < 32) { setPosition(null); return }
      if (!target || !next.length) {
        // A written draft remains reachable without pretending its old Range is visible.
        setPosition(selection ? null : { x: left + 8, y: top + 8, width: clip.width - 16, height: clip.height - 16 })
        return
      }
      const rangeLeft = Math.min(...next.map(rect => rect.left)), rangeTop = Math.min(...next.map(rect => rect.top))
      const reference = new DOMRect(rangeLeft, rangeTop,
        Math.max(...next.map(rect => rect.right)) - rangeLeft, Math.max(...next.map(rect => rect.bottom)) - rangeTop)
      const result = await computePosition({ contextElement: target.contextElement,
        getBoundingClientRect: () => reference, getClientRects: () => next }, surface, {
        strategy: 'fixed', placement: 'bottom-start', middleware: [inline(), offset(10),
          flip({ boundary: [], rootBoundary: clip, padding: 8 }),
          shift({ boundary: [], rootBoundary: clip, padding: 8, crossAxis: true })]
      })
      if (!disposed && availableRef.current && request === revision) {
        const value = { x: result.x, y: result.y, width: clip.width - 16, height: clip.height - 16 }
        setPosition(previous => previous && Object.keys(value).every(key => previous[key as keyof Position] === value[key as keyof Position]) ? previous : value)
      }
    }
    const refresh = () => { void update() }, region = regionRef.current
    if (!region) return
    const surface = surfaceRef.current
    const stop = surface && target?.contextElement.isConnected ? autoUpdate(target.contextElement, surface, refresh,
      { ancestorScroll: false, ancestorResize: false }) : undefined
    region.addEventListener('scroll', refresh, true); window.addEventListener('resize', refresh)
    const resize = new ResizeObserver(refresh), viewport = target?.contextElement.closest<HTMLElement>('.activity-feed')
    resize.observe(viewport ?? region)
    if (surface) resize.observe(surface)
    const observer = target && new MutationObserver(changes => {
      if (changes.some(change => change.type === 'attributes' || change.type === 'characterData' ||
        [...change.removedNodes].some(node => node === target.contextElement || node.contains(target.contextElement)) ||
        target.contextElement.contains(change.target))) refresh()
    })
    if (target) observer?.observe(target.contextElement, { subtree: true, childList: true, characterData: true })
    for (let ancestor = target?.contextElement.parentElement; ancestor; ancestor = ancestor.parentElement) {
      observer?.observe(ancestor, { attributes: true, attributeFilter: ['hidden', 'inert', 'style', 'class'], childList: true })
      if (ancestor === region) break
    }
    refresh()
    return () => { disposed = true; stop?.(); observer?.disconnect(); resize.disconnect()
      region.removeEventListener('scroll', refresh, true); window.removeEventListener('resize', refresh) }
  }, [anchor, showing, regionRef, selection !== null])

  useEffect(() => {
    if (!showing) { focusRequested.current = null; return }
    if (focusRequested.current && (editing || writingSide) && position && inputRef.current) {
      const focused = document.activeElement, { origin: original } = focusRequested.current
      if (focused === original || surfaceRef.current?.contains(focused) || (!original?.isConnected && focused === document.body)) inputRef.current.focus({ preventScroll: true })
      focusRequested.current = null
    }
  }, [showing, editing, writingSide, position !== null])

  function close(): void {
    const ownedFocus = surfaceRef.current?.contains(document.activeElement)
    setOpened(null); setSelection(null); focusRequested.current = null
    if (ownedFocus && anchor && available && visibleRects(anchor.target, regionRef.current).length) anchor.target.contextElement.focus({ preventScroll: true })
  }
  function discard(): void {
    if (pending) return
    close(); setEdit(null); setNote(''); setError(null); setRects([]); setPosition(null)
  }
  function beginEdit(next: Edit): void {
    const { edit, note, pending } = current.current
    if (pending) {
      setError('原批注请求仍待确认，请先检查同一请求。新的选区仍可复制。')
    } else if (edit && note.trim() && !sameTarget(edit, next)) {
      setError('已有未完成的批注。请先发送、加入草稿或丢弃，再批注另一处。')
    } else {
      if (!edit || !sameTarget(edit, next)) { setEdit(next); setNote('') }
      setError(null)
    }
    focusRequested.current = { origin: document.activeElement }
    setSelection(null); setOpened('annotation'); setPosition(null)
  }

  async function showSideQuestion() {
    if (!sideEntry) return
    if (!sideDraft) {
      await sideEntry.load()
      if (sideEntry !== currentSideEntry.current || selection !== selectionRef.current) return
    }
    if (!sideEntry.get().draft) {
      const original = sideQuestion?.prepare()
      if (!selection || !original || (selection.target.reference &&
        (selection.target.reference.hostId !== original.hostId || selection.target.reference.agentSessionId !== original.source.agentSessionId))) {
        setError('原会话身份暂未确认，选中的原文仍可复制或批注。')
        return
      }
      sideEntry.edit({ operationId: original.operationId, source: original.source,
        messageId: selectedConversationMessageId(selection.target), quote: selection.target.quote, question: '', started: false })
      setSideAnchor({ operationId: original.operationId, edit: selection }); setSideError(null)
    }
    focusRequested.current = { origin: document.activeElement }
    setSelection(null); setOpened('side-question'); setPosition(null)
  }

  function refreshSideSource() {
    const next = sideQuestion?.prepare()
    if (!sideEntry || !sideDraft || sideDraft.started || !next || next.hostId !== sideEntry.owner.hostId || next.source.agentSessionId !== sideEntry.owner.agentSessionId) {
      setSideError('原会话身份仍未确认。原文与问题已保留，请回到原会话后继续。')
      return
    }
    sideEntry.edit({ ...sideDraft, source: next.source }); setSideError(null)
  }

  function reviewSideQuestion() {
    if (!sideEntry || !sideDraft || sideDraft.started || !sideDraft.question.trim() || !sideQuestion) return
    const { operationId, source, messageId, quote, question } = sideDraft
    const { hostId, agentSessionId: _agentSessionId, ...display } = sideEntry.owner
    const original: CurrentForkReview = { operationId, source, hostId, origin: { ...display, sessionId }, placement: 'region', sideQuestion: true }
    setSideError(sideQuestion.review(original, { messageId, quote, note: question }, () => sideEntry.start(sideDraft)))
  }

  async function inspectSideQuestion() {
    if (!sideEntry || !sideDraft?.started || !sideQuestion || sideCheck?.pending) return
    const { operationId } = sideDraft
    setSideCheck({ operationId, pending: true, notice: null })
    const result = await sideQuestion.inspect(sideDraft)
    if (sideEntry !== currentSideEntry.current || sideEntry.get().draft?.operationId !== operationId) return
    setSideCheck({ operationId, pending: false, notice: result?.notice ?? null })
    if (result?.settled) { sideEntry.edit(null); close() }
  }

  function returnQuote() {
    const original = selectionRef.current
    if (!original) return
    try {
      if (quoteBack?.append(original.target)) {
        selectionRef.current = null
        close(); setStatus('已加入原对话的回复草稿。')
        return
      }
      setError('原对话的草稿接收者暂未确认。选中的回答仍可复制或批注。')
    } catch (failure) {
      setError(`回填草稿失败，选中的回答已保留。${failure instanceof Error ? failure.message : String(failure)}`)
    }
  }
  async function copy(): Promise<void> {
    if (!selection) return
    const original = selection
    try {
      const accepted = await platform.copyText(original.target.quote, () => {})
      if (original !== selectionRef.current) return
      if (accepted) { setCopied(true); setError(null) }
      else setError('复制失败，原选区已保留，请重试。')
    } catch { if (original === selectionRef.current) setError('复制失败，原选区已保留，请重试。') }
  }
  const selectionRef = useRef(selection); selectionRef.current = selection
  function accepted(message: string): void { setPending(false); close(); setEdit(null); setNote(''); setError(null); setStatus(message) }
  const annotation = edit ? { messageId: edit.target.messageId, quote: edit.target.quote, note } : null
  function add(trigger: HTMLButtonElement): void {
    if (!annotation || edit?.sessionId !== sessionId || !active || !note.trim() || !onAnnotate || pending) return
    try { onAnnotate(annotation, edit.sessionId) }
    catch (failure) {
      setError(`无法将批注加入回复草稿：${failure instanceof Error ? failure.message : String(failure)}`)
      if (trigger.ownerDocument.activeElement === trigger) inputRef.current?.focus({ preventScroll: true })
      return
    }
    accepted('批注已加入当前回复草稿。')
  }

  const renderFooter = (send?: ReactNode) => <ComposerEditFooter leading={<Button variant="danger" disabled={pending} onClick={discard}>丢弃批注</Button>}>
    <Button variant={send ? 'secondary' : 'primary'} aria-label="将批注加入回复草稿" disabled={!note.trim() || pending} onClick={event => add(event.currentTarget)}>
      <ThemeActionAddToDraftIcon size={12} aria-hidden="true" />加入草稿
    </Button>
    {send}
  </ComposerEditFooter>
  const sidePending = sideDraft?.started || sideOperation?.phase === 'pending' || sideOperation?.phase === 'unconfirmed'
  const check = sideCheck?.operationId === sideDraft?.operationId ? sideCheck : null
  const retrySideSave = () => { void sideEntry?.retry().catch(() => {}) }
  return <>
    <WindowOverlayPortal layer="window-chrome">
      {available && (editing || writingSide) ? rects.map((rect, index) => <span key={index} className="conversation-annotation-underline" aria-hidden="true"
        style={{ position: 'fixed', left: rect.left, top: rect.bottom - 1, width: rect.width }} />) : null}
      {showing && selection ? <div ref={surfaceRef} className="conversation-selection-actions"
        role="toolbar" aria-label="选中文字的操作" data-presentation="floating"
        style={{ position: 'fixed', left: position?.x ?? 0, top: position?.y ?? 0,
          maxWidth: position?.width, visibility: position ? 'visible' : 'hidden' }}
        onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() } }}>
          <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => { if (selection) beginEdit(selection) }}><ThemeActionCreateConversationIcon size={14} aria-hidden="true" />批注</button>
          <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => { void copy() }}>{copied ? <ThemeStatusCopiedIcon size={14} aria-hidden="true" /> : <ThemeActionCopyIcon size={14} aria-hidden="true" />}{copied ? '已复制' : '复制'}</button>
          {sideQuestion?.available || sideDraft ? <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => { void showSideQuestion() }}><ThemeActionForkIcon size={14} aria-hidden="true" />{sideDraft ? '继续侧问' : '侧问'}</button> : null}
          {quoteBack?.available(selection.target) ? <button type="button" onMouseDown={event => event.preventDefault()} onClick={returnQuote}><ThemeActionAddToDraftIcon size={14} aria-hidden="true" />引用回原对话</button> : null}
          {error ? <span role="alert">{error}</span> : null}
      </div> : null}
      {edit ? <div ref={editing ? surfaceRef : undefined} className="log-turn__annotation"
        role="dialog" aria-label="批注选中原文" hidden={!available || !editing} inert={!available || !editing}
        data-anchor-state={rects.length ? 'range' : 'unavailable'} data-presentation="floating"
        style={{ position: 'fixed', left: position?.x ?? 0, top: position?.y ?? 0,
          maxWidth: position?.width, maxHeight: position?.height, visibility: position ? 'visible' : 'hidden' }}
        onKeyDown={event => { if (event.key === 'Escape' && !isImeOwnedKeyboardEvent(event)) { event.preventDefault(); event.stopPropagation(); close() } }}>

          <header className="conversation-annotation-note__header"><strong>批注</strong><IconButton className="conversation-annotation-note__close" aria-label="关闭批注" title="关闭批注 · 保留草稿" onClick={close}><ThemeActionCloseIcon size={14} aria-hidden="true" /></IconButton></header>
          {!rects.length ? <span className="conversation-annotation-note__location" role="status">原选区位置暂不可用，批注已保留。</span> : null}
          <details className="conversation-annotation-note__passage"><summary aria-label="Selected passage"><span className="conversation-annotation-note__preview">{edit.target.quote}</span><ThemeNavigationDownIcon size={12} aria-hidden="true" /></summary><blockquote className="log-turn__annotation-quote" tabIndex={0} aria-label="Selected passage">{edit.target.quote}</blockquote></details>
          <FormRow layout="stacked" label="批注内容" description="回车换行，关闭后可继续。" error={error}>
            {field => <ComposerTextarea {...field} variant="compact" ref={inputRef} value={note} onValueChange={setNote} readOnly={pending} rows={2} />}
          </FormRow>
          {edit.origin && annotation
            ? <ConversationAnnotationDelivery key={edit.key} active={available && editing} sessionId={edit.sessionId} origin={edit.origin} annotation={annotation} onAccepted={accepted} onError={setError} onPendingChange={setPending} renderFooter={renderFooter} />
            : renderFooter()}
      </div> : null}
      {sideDraft && writingSide && available ? <div ref={surfaceRef} className="log-turn__annotation"
        role="dialog" aria-label="侧问" data-anchor-state={rects.length ? 'range' : 'unavailable'} data-presentation="floating"
        style={{ position: 'fixed', left: position?.x ?? 0, top: position?.y ?? 0,
          maxWidth: position?.width, maxHeight: position?.height, visibility: position ? 'visible' : 'hidden' }}
        onKeyDown={event => { if (event.key === 'Escape' && !isImeOwnedKeyboardEvent(event)) { event.preventDefault(); event.stopPropagation(); close() } }}>
        <header className="conversation-annotation-note__header"><strong>侧问</strong><IconButton className="conversation-annotation-note__close" aria-label="关闭侧问" title="关闭侧问 · 保留问题" onClick={close}><ThemeActionCloseIcon size={14} aria-hidden="true" /></IconButton></header>
        {!rects.length ? <span className="conversation-annotation-note__location" role="status">原选区位置暂不可用，问题已保留。</span> : null}
        <details className="conversation-annotation-note__passage"><summary aria-label="选中的原文"><span className="conversation-annotation-note__preview">{sideDraft.quote}</span><ThemeNavigationDownIcon size={12} aria-hidden="true" /></summary><blockquote className="log-turn__annotation-quote" tabIndex={0} aria-label="选中的原文">{sideDraft.quote}</blockquote></details>
        <FormRow layout="stacked" label="问题" error={sideSaveIssue ?? sideError ?? (sideOperation?.phase === 'failed' ? sideOperation.notice : null)}>
          {field => <ComposerTextarea {...field} ref={inputRef} variant="compact" value={sideDraft.question} onValueChange={question => sideEntry?.edit({ ...sideDraft, question })} readOnly={sidePending} rows={2} />}
        </FormRow>
        {sidePending ? <p role="status">{check?.notice ?? sideOperation?.notice ?? (sideOperation?.phase === 'pending' || check?.pending ? '正在检查侧问。' : '侧问结果尚未确认。')}
          {' '}请求 {sideDraft.operationId}</p> : null}
        <ComposerEditFooter leading={!sidePending ? <Button variant="danger" onClick={() => { close(); sideEntry?.edit(null); setSideError(null) }}>丢弃侧问</Button> : undefined}>
          {sideSaveIssue ? <Button onClick={retrySideSave}>重试保存</Button> : null}
          {sidePending ? <Button disabled={sideOperation?.phase === 'pending' || check?.pending} onClick={() => { void inspectSideQuestion() }}>检查原请求</Button>
            : <>{sideError || sideOperation?.phase === 'failed' ? <Button onClick={refreshSideSource}>核对当前对话</Button> : null}
              <Button variant="primary" disabled={!sideDraft.question.trim()} onClick={reviewSideQuestion}>预览侧问</Button></>}
        </ComposerEditFooter>
      </div> : null}
    </WindowOverlayPortal>
    {available && edit?.sessionId === sessionId && !opened && !selection ? <div className="conversation-annotation-recovery" role="status">批注草稿已保留。<Button type="button" onClick={() => { focusRequested.current = { origin: document.activeElement }; setOpened('annotation') }}>继续批注</Button></div> : null}
    {available && sideDraft && !opened && !selection && sideOperation?.phase !== 'settled' ? <div className="conversation-annotation-recovery" role="status">{sidePending ? '侧问请求已保留。' : '侧问草稿已保留。'}<Button type="button" onClick={() => { void showSideQuestion() }}>继续侧问</Button></div> : null}
    {available && sideSaveIssue && !writingSide && !selection ? <div className="conversation-annotation-recovery" role="status">{sideSaveIssue}<Button onClick={retrySideSave}>重试保存</Button></div> : null}
    {status ? <span className="conversation-annotation-status" role="status">{status}</span> : null}
  </>
}
