import { observeLandmarkWrites, publishLandmarkWrite } from '../lib/conversation-landmark-observation'
import { recallCardHref } from '@agentmux/core/notebook-observation'
import { ConversationCards, ReadingCards, useMessageCards } from '../lib/conversation-recall-cards'
import { RecallCardPreview, type PreviewMode } from './RecallCardPreview'
import { ConversationRecallCard } from './ConversationRecallCard'
import { recallBacklinks, type RecallBacklinks, type SavedReference } from '../lib/recall-card-navigation'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { mintObjectId } from '@agentmux/core/object-id'
import { conversationRecordId, parseConversationLandmarkWrite, type ConversationItemRef, ConversationRef, ConversationLandmark, ConversationLandmarkChange, ConversationLandmarkPage, ConversationLandmarkWrite } from '@agentmux/core/conversation'
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { ConversationMenuCommand, ConversationMenuContribution } from '@agentmux/client-ui/components/ConversationMessage'
import { Button } from '@agentmux/client-ui/components/Button'
import { NoteAuthorVisibility, NoteAuthorToggle } from '@agentmux/client-ui/components/NoteBlockAuthors'
import { api } from '../lib/api'
import { useAppStore, retainConversationLandmarkIntent, clearConversationLandmarkIntent } from '../store'
import { conversationLandmarkIntentKey, conversationLandmarkRecordKey } from '../lib/conversation-landmark-intent'
import { checkRecallCard, saveRecallCard } from '../lib/recall-card-capture'
import type { RecallCardIntent } from '../lib/recall-card-intent'
import { readRecallSource } from '../lib/recall-card-source'
import { recallSourceTitle } from '../lib/recall-card-markdown'
import type { RevealConversationItem } from '../lib/mailbox-message-navigation'
import { DocumentOverlayPortal } from './WindowOverlayHost'
const BookmarkIcon = semanticIconComponent('object.bookmark'), CloseIcon = semanticIconComponent('action.close')
const LocateIcon = semanticIconComponent('action.locate')
const EditIcon = semanticIconComponent('action.edit'), RemoveIcon = semanticIconComponent('action.remove'), SavedIcon = semanticIconComponent('action.confirm')
const SavingIcon = semanticIconComponent('status.loading'), SaveIssueIcon = semanticIconComponent('status.info')
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const code = (error: unknown) => error && typeof error === 'object' && 'code' in error ? error.code : undefined

function retainedInput(key: string): ConversationLandmarkWrite | null {
  const original = useAppStore.getState().conversationLandmarkIntents?.[key]
  if (!original) return null
  try { const input = parseConversationLandmarkWrite(original); return conversationLandmarkIntentKey(input) === key ? input : null }
  catch { return null }
}
/** Exact metadata operations with independent mutation confirmation and list observations. */
function useLandmarks(reference: ConversationRef, active: boolean, retainedKey?: string, onAccepted?: (page: ConversationLandmarkPage) => void) {
  const owner = useMemo(() => ({}), [reference.hostId, reference.agentSessionId])
  const current = useRef(owner); current.current = owner
  useEffect(() => { current.current = owner; return () => { if (current.current === owner) current.current = {} } }, [owner])
  const [page, setPage] = useState<ConversationLandmarkPage | null>(null)
  const [intent, setIntent] = useState<ConversationLandmarkWrite | null>(() => retainedKey ? retainedInput(retainedKey) : null)
  const [busy, setBusy] = useState(false), busyRef = useRef(false)
  const [issue, setIssue] = useState<string | null>(null), [confirmed, setConfirmed] = useState<string | null>(null)
  const acceptedElsewhere = useRef<ConversationLandmarkPage | null>(null)
  useEffect(() => {
    if (!retainedKey || !intent) return
    return observeLandmarkWrites(reference, next => {
      if (next.recordedOperation?.input.operationId === intent.operationId) acceptedElsewhere.current = next
    })
  }, [reference.hostId, reference.agentSessionId, retainedKey, intent])
  const [observed, setObserved] = useState(false)
  const [conflict, setConflict] = useState<'revision' | 'missing' | null>(null)
  const valid = () => current.current === owner
  async function load(operationId?: string) {
    const next = await api.landmarks.list({ hostId: reference.hostId, agentSessionId: reference.agentSessionId, ...(operationId ? { operationId } : {}) })
    if (valid()) adopt(next)
    return next
  }
  function adopt(next: ConversationLandmarkPage) {
    setPage(previous => previous && previous.revision > next.revision ? previous : next)
  }
  async function run<T>(action: () => Promise<T>): Promise<T | undefined> {
    if (busyRef.current || !active) return
    busyRef.current = true; setBusy(true); setIssue(null)
    try { return await action() } catch (error) { if (valid()) setIssue(message(error)) }
    finally { busyRef.current = false; if (valid()) setBusy(false) }
  }
  function accept(next: ConversationLandmarkPage, original: ConversationLandmarkWrite) {
    if (!valid()) return
    if (!next.recordedOperation || JSON.stringify(next.recordedOperation.input) !== JSON.stringify(original)) throw new Error('The original save receipt is unconfirmed. Keep this same operation and check again.')
    adopt(next); setConfirmed(original.operationId); setIntent(null); setIssue(null); setConflict(null); setObserved(false); onAccepted?.(next)
    publishLandmarkWrite(next)
    void clearConversationLandmarkIntent(original)
  }
  function apply(change: ConversationLandmarkChange, observedPage?: ConversationLandmarkPage, retry?: ConversationLandmarkWrite) { return run(async () => {
    const original = retry ?? intent ?? { hostId: reference.hostId, agentSessionId: reference.agentSessionId, operationId: mintObjectId(), expectedRevision: (observedPage ?? await load()).revision, change }
    if (!valid()) return
    const persistenceIssue = await retainConversationLandmarkIntent(original)
    if (valid()) setIntent(original)
    if (valid() && persistenceIssue) setIssue(`Your original intent is kept in this app. Saving it locally is unconfirmed. ${persistenceIssue}`)
    try { const next = await api.landmarks.apply(original); accept(next, original); return next }
    catch (error) {
      if (valid()) setConflict(code(error) === 'CONVERSATION_LANDMARK_CONFLICT' ? 'revision' : code(error) === 'CONVERSATION_LANDMARK_NOT_FOUND' ? 'missing' : null)
      throw error
    }
  }) }
  function check() { return run(async () => {
    if (!intent) { await load(); return }
    const observed = await load(intent.operationId)
    if (!valid()) return
    if (observed.recordedOperation && JSON.stringify(observed.recordedOperation.input) === JSON.stringify(intent)) {
      setObserved(true)
      setIssue('The original operation was found. Confirm its durable save using the same operation.')
    }
    else setIssue('The original operation is not recorded in this observation. Its intent is kept; retry the same operation to obtain its result.')
  }) }
  function refreshAfterConflict() { return run(async () => {
    if (!intent || !conflict) return
    const observed = await load(intent.operationId)
    if (!valid()) return
    if (observed.recordedOperation) {
      if (JSON.stringify(observed.recordedOperation.input) !== JSON.stringify(intent)) throw new Error('The original operation describes a different request.')
      setObserved(true)
      setConflict(null)
      setIssue('The original operation was found. Confirm its durable save using the same operation.')
    }
    else { await clearConversationLandmarkIntent(intent); setIntent(null); setConflict(null); setIssue(conflict === 'missing' ? 'The original write was rejected because its point no longer exists. The list is refreshed; review the available points before a new action.' : 'The original write was rejected by a revision conflict. The list is refreshed; review your name and explicitly save a new intent.') }
  }) }
  const restoreRetained = () => {
    const original = retainedKey ? retainedInput(retainedKey) : undefined
    if (original && !busyRef.current) { setIntent(original); setConfirmed(null); return original }
    // Another open reading tool may have confirmed this same operation. The absent
    // client intent is not its receipt: reconcile only when this form reopens.
    else if (intent && !busyRef.current) {
      const accepted = acceptedElsewhere.current
      if (accepted?.recordedOperation?.input.operationId === intent.operationId) {
        acceptedElsewhere.current = null
        accept(accepted, intent)
      } else void check()
    }
    return null
  }
  const beginNewConfirmedIntent = () => { if (confirmed && !intent && !busyRef.current) { setConfirmed(null); setIssue(null); return true } return false }
  return { page, intent, busy, issue, confirmed, observed, conflict, beginNewConfirmedIntent, restoreRetained, adopt, refresh: () => run(async () => { await load(intent?.operationId) }), apply, check, refreshAfterConflict }
}

type PointListEntry = { source: ConversationRef; open(trigger: HTMLButtonElement): void }
function originalMessageExcerpt(anchor: HTMLButtonElement | null, reference: ConversationItemRef) {
  const record = anchor?.closest<HTMLElement>('.log-turn')
  if (!record || record.dataset.messageSourceKey !== conversationMessageSourceKey(reference.agentSessionId, reference.source)) return null
  const preview = record.querySelectorAll<HTMLElement>('.log-turn__text :is(p, li, h1, h2, h3, pre), .message-disclosure__preview')
  for (const element of preview) {
    if (element.closest('.log-turn') !== record || element.closest('[hidden], [inert], [role="dialog"], [data-reading-find-exclude], details:not([open]) > :not(summary)')) continue
    const text = (element.textContent ?? '').trim().replace(/\s+/gu, ' ')
    if (text) return { record, text: text.length > 140 ? text.slice(0, 139).trimEnd() + '…' : text }
  }
  return { record, text: '' }
}

const PointList = createContext<RefObject<PointListEntry | null> | null>(null)

/** A reader may open only the list mounted on its own reading surface. */
export function ConversationLandmarkScope({ children }: { children: ReactNode }) {
  const list = useRef<PointListEntry | null>(null)
  const [cards] = useState(() => new ConversationCards())
  return <PointList.Provider value={list}><ReadingCards.Provider value={cards}>{children}</ReadingCards.Provider></PointList.Provider>
}
function OpenReadingPoints({ source }: { source: ConversationRef }) {
  const list = useContext(PointList)?.current
  return list && list.source.hostId === source.hostId && list.source.agentSessionId === source.agentSessionId
    ? <ConversationMenuCommand icon="object.notebook" label="打开阅读点列表" next onSelect={list.open} /> : null
}

function RegisterReadingPointList({ source, open }: PointListEntry) {
  const list = useContext(PointList)
  useLayoutEffect(() => {
    if (!list) return
    const entry = { source, open }
    list.current = entry
    return () => { if (list.current === entry) list.current = null }
  }, [source, open, list])
  return null
}

type BookmarkCapture = { phase: 'saving'; message: string } | { phase: 'issue'; message: string; action?: 'point'; check?: RecallCardIntent }
  | { phase: 'saved'; message: string; links: SavedReference[] }

function LandmarkPopover({ title, trigger, active, onOpen, onClose, primary, listSource, children }: {
  title: string; trigger: ReactNode; active: boolean; onOpen?: () => void; onClose?: () => void; children: ReactNode
  listSource?: ConversationRef
  primary?: { label: string; action: () => void; busy: boolean; capture: BookmarkCapture | null; links: readonly SavedReference[] | undefined; source: ConversationRef; reference: ConversationItemRef }
}) {
  const [panel, setPanel] = useState<'default' | 'capture' | null>(null)
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null), [content, setContent] = useState<HTMLDivElement | null>(null)
  const open = panel !== null
  const previewId = useId()
  const [preview, setPreview] = useState<PreviewMode>(null)
  const links = primary?.links
  const linked = !!links?.length && !primary?.busy && primary?.capture?.phase !== 'issue'
  useEffect(() => { if (!active || !linked || open) setPreview(null) }, [active, linked, open])
  const capture = primary?.capture
  const outcome = capture && capture.phase !== 'saving' ? capture : null
  const showingCapture = panel === 'capture'
  const panelTitle = showingCapture ? '收藏到今日日记' : title
  const [menuAnchor, setMenuAnchor] = useState<HTMLButtonElement | null>(null)
  const [excerpt, setExcerpt] = useState<ReturnType<typeof originalMessageExcerpt>>(null)
  const returnTo = useRef<HTMLElement | null>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const triggerAnchor = menuAnchor ?? anchor
  const focusPending = useRef(false)
  useLayoutEffect(() => { if (!active) { focusPending.current = false; setPanel(null); setMenuAnchor(null) } }, [active])
  useLayoutEffect(() => {
    if (!open || !active || !triggerAnchor || !content) return
    let current = true
    const original = showingCapture ? triggerAnchor.closest('.log-turn') : null
    const reference = original ? {
      contextElement: triggerAnchor,
      getBoundingClientRect: () => {
        const card = original.getBoundingClientRect()
        const button = triggerAnchor.getBoundingClientRect()
        return DOMRect.fromRect({ x: button.x, y: card.y, width: button.width, height: card.height })
      },
    } : triggerAnchor
    const update = async () => {
      const padding = 10
      const result = await computePosition(reference, content, { strategy: 'fixed', placement: 'bottom-end',
        middleware: [offset(6), flip({ padding }), shift({ padding }), size({ padding, apply({ availableHeight }) {
          if (current) content.style.setProperty('--conversation-landmark-available-height', `${Math.max(0, availableHeight)}px`)
        } })] })
      if (current) {
        Object.assign(content.style, { left: result.x + 'px', top: result.y + 'px', visibility: 'visible' })
        if (focusPending.current) { focusPending.current = false; (content.querySelector<HTMLElement>('input:not([disabled])') ?? content.querySelector<HTMLElement>('button:not([disabled])'))?.focus({ preventScroll: true }) }
      }
    }
    const release = autoUpdate(reference, content, () => { void update() })
    return () => { current = false; release() }
  }, [open, active, triggerAnchor, content, showingCapture])
  function changeOpen(next: boolean) {
    focusPending.current = next
    setPanel(next ? 'default' : null)
    if (next) {
      if (primary) setExcerpt(originalMessageExcerpt(anchor, primary.reference))
      onOpen?.()
    } else { returnTo.current ??= menuAnchor; setMenuAnchor(null); onClose?.() }
  }
  function openFromMenu(button: HTMLButtonElement) { setMenuAnchor(button); changeOpen(true) }
  function activatePrimary(fromMenu?: HTMLButtonElement) {
    if (!primary || primary.busy) return
    if (linked && !fromMenu) {
      if (open) changeOpen(false)
      else setPreview(preview === 'pinned' ? null : 'pinned')
      return
    }
    if (outcome || fromMenu) {
      if (showingCapture && !fromMenu) { changeOpen(false); return }
      focusPending.current = true
      setMenuAnchor(fromMenu ?? null)
      setPanel('capture')
      if (outcome) return
    } else if (open) changeOpen(false)
    primary.action()
  }
  return <Dialog.Root modal={false} open={open && active} onOpenChange={changeOpen}>
    {listSource && active ? <RegisterReadingPointList source={listSource} open={openFromMenu} /> : null}
    {primary ? <ConversationMenuContribution section="knowledge">{() => <>
      {linked ? <ConversationMenuCommand icon="object.notebook" label="查看收藏卡片" next onSelect={() => setPreview('pinned')} />
        : <ConversationMenuCommand icon={outcome?.phase === 'saved' ? 'action.confirm' : 'object.bookmark'} label={capture?.phase === 'saving' ? '正在收藏…' : outcome ? '查看收藏结果' : '收藏'} hint="今日日记" disabled={primary.busy} onSelect={activatePrimary} />}
      <ConversationMenuCommand icon="object.notebook" label="命名阅读点" next disabled={primary.busy} onSelect={openFromMenu} />
      <OpenReadingPoints source={primary.source} />
    </>}</ConversationMenuContribution> : null}
    <Dialog.Trigger asChild><button ref={setAnchor} type="button" className={primary ? 'conversation-landmark__trigger conversation-landmark__trigger--capture' : 'conversation-landmark__trigger'}
      aria-label={linked ? '查看收藏卡片' : primary?.label ?? title} title={linked ? undefined : primary ? `${primary.label} · 右键命名阅读点` : title}
      aria-busy={primary?.busy || undefined} data-capture-state={capture?.phase} data-saved={linked || undefined}
      {...(primary ? { ...(preview && { 'aria-controls': previewId }), 'aria-expanded': !!preview || open, 'aria-haspopup': linked || outcome ? 'dialog' as const : false as const, 'aria-keyshortcuts': 'Shift+F10',
        onClick: (event: React.MouseEvent) => { event.preventDefault(); activatePrimary() },
        onContextMenu: (event: React.MouseEvent) => { event.preventDefault(); if (!primary.busy) changeOpen(true) },
        onKeyDown: (event: React.KeyboardEvent) => {
          if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') { event.preventDefault(); if (!primary.busy) changeOpen(true) }
        } } : {})}>{linked ? <><BookmarkIcon size={13} aria-hidden="true" /><span className="recall-card-label">{links.length > 1 ? links.length : '卡片'}</span></> : trigger}</button></Dialog.Trigger>
    {active && linked && anchor && !open && <RecallCardPreview id={previewId} anchor={anchor} avoid={anchor.closest('.log-turn')} links={links} mode={preview} onMode={setPreview} />}
    {primary ? <span className="conversation-landmark__announcement" role="status">{capture?.message}</span> : null}
    <DocumentOverlayPortal component={Dialog.Portal}><Dialog.Content ref={setContent} className="conversation-landmark" data-naming={primary && !showingCapture ? true : undefined} data-capture-result={showingCapture ? true : undefined} style={{ visibility: 'hidden' }} aria-describedby={undefined} onOpenAutoFocus={event => event.preventDefault()}
      onCloseAutoFocus={event => {
        const target = returnTo.current
        if (target?.isConnected) { event.preventDefault(); target.focus({ preventScroll: true }) }
        returnTo.current = null
      }}>
      <header><Dialog.Title>{panelTitle}</Dialog.Title><Dialog.Close ref={closeButton} type="button" className="icon-button" aria-label={`关闭${panelTitle}`}><CloseIcon size={13}/></Dialog.Close></header>
      {showingCapture ? <>
        <p className="conversation-landmark__capture-result">{capture?.phase === 'saving' ? <><SavingIcon size={12} animation="spin" aria-hidden="true" />{capture.message}</> : capture?.message}</p>
        {capture?.phase === 'issue' && primary ? <Button type="button" onClick={() => {
          if (capture.action === 'point') { changeOpen(true); return }
          // The retry button disappears as soon as saving starts.
          closeButton.current?.focus({ preventScroll: true })
          primary.action()
        }}>{capture.action === 'point' ? '检查阅读点' : capture.check ? '检查上次保存' : '重试收藏'}</Button> : null}
      </> : <>{excerpt ? <button type="button" className="conversation-landmark__excerpt" title="回到这条消息" aria-label={excerpt.text ? '回到原消息：' + excerpt.text : '回到原消息'} onClick={() => {
        returnTo.current = excerpt.record
        changeOpen(false)
        excerpt.record.scrollIntoView({ block: 'nearest' })
      }}><span>{excerpt.text || '回到原消息'}</span><LocateIcon aria-hidden="true" size={12}/></button> : null}
      {children}</>}
    </Dialog.Content></DocumentOverlayPortal>
  </Dialog.Root>
}
function Pending({ state }: { state: ReturnType<typeof useLandmarks> }) {
  return <>{state.issue ? <p className="conversation-landmark__issue" role="status">{state.issue}</p> : null}
    {state.intent ? <div className="conversation-landmark__pending"><p>上次保存的请求已保留，可检查保存结果。</p><code className="conversation-landmark__operation">{state.intent.operationId}</code>
      <Button type="button" disabled={state.busy} onClick={() => { void state.check() }}>检查上次保存</Button>
      <Button type="button" disabled={state.busy} onClick={() => { void state.apply(state.intent!.change) }}>{state.observed ? '确认上次保存' : '重试上次保存'}</Button>
      {state.conflict ? <Button type="button" disabled={state.busy} onClick={() => { void state.refreshAfterConflict() }}>{state.conflict === 'missing' ? '检查缺失的阅读点' : '刷新保存状态'}</Button> : null}
    </div> : null}</>
}
function SaveConversationLandmarkInner({ reference, routeHostId, active = true }: {
  reference: ConversationItemRef; routeHostId?: string | undefined; active?: boolean
}) {
  const catalog = { hostId: routeHostId ?? reference.hostId, agentSessionId: reference.agentSessionId }
  const newKey = conversationLandmarkRecordKey(reference, routeHostId), oldKey = conversationLandmarkRecordKey(reference), old = retainedInput(oldKey)
  const key = retainedInput(newKey) ? newKey : old?.hostId === catalog.hostId && old.agentSessionId === catalog.agentSessionId ? oldKey : newKey
  const state = useLandmarks(catalog, active, key), field = useId(), [name, setName] = useState(() => { const input = retainedInput(key); return input?.change.kind === 'create' ? input.change.point.name : '' }), pointId = useRef<string | null>(null)
  const saving = useRef(false)
  const [capture, setCapture] = useState<BookmarkCapture | null>(null)
  const cards = useContext(ReadingCards)
  const observedLinks = useMessageCards(reference, routeHostId, active)
  const links = cards ? observedLinks : capture?.phase === 'saved' ? capture.links : undefined
  const savedPoint = state.confirmed ? state.page?.points.find(point => point.id === pointId.current) : undefined
  const toCard = (point: ConversationLandmark) => ({ id: point.id, title: point.name, reference: point.reference, routeHostId: point.routeHostId ?? catalog.hostId })
  function pendingCapture() {
    const recordId = conversationRecordId(reference)
    return Object.values(useAppStore.getState().recallCardIntents).find(intent =>
      intent.phase === 'checking' && intent.card.routeHostId === catalog.hostId && conversationRecordId(intent.card.reference) === recordId)
  }
  async function saveToday() {
    if (saving.current || !active) return
    saving.current = true
    const now = new Date()
    const pending = capture?.phase === 'issue' && capture.check ? capture.check : pendingCapture()
    const retained = retainedInput(key)
    setCapture({ phase: 'saving', message: pending ? '正在检查上次保存…' : '正在保存…' })
    try {
      // A file receipt can outlive the reading point, including after a restart.
      // Checking it must never create a replacement point or choose a new Daily.
      if (pending) {
        const destination = await checkRecallCard(pending.card, pending.operationId)
        showSaved(pending.card, destination)
        return
      }
      const recordId = conversationRecordId(reference)
      const page = retained?.change.kind === 'create'
        ? await state.apply(retained.change, undefined, retained)
        : await api.landmarks.list(catalog)
      const retainedId = retained?.change.kind === 'create' ? retained.change.point.id : undefined
      let point = page?.points.find(candidate => (!retainedId || candidate.id === retainedId) && conversationRecordId(candidate.reference) === recordId)
      let source: Awaited<ReturnType<typeof readRecallSource>> | undefined
      if (retained && !point) throw new Error('无法确认原阅读点。请先检查阅读点的保存状态。')
      if (!point) {
        const draft = { id: mintObjectId(), name: 'Conversation excerpt', reference, ...(routeHostId ? { routeHostId } : {}) }
        source = await readRecallSource(toCard(draft))
        const line = source && recallSourceTitle(source.text)
        if (line) {
          const excerpt = Array.from(line)
          draft.name = excerpt.length > 72 ? excerpt.slice(0, 71).join('').trimEnd() + '…' : line
        }
        const receipt = await state.apply({ kind: 'create', point: draft }, page)
        point = receipt?.points.find(candidate => candidate.id === draft.id)
        if (!point) throw new Error('阅读点保存尚未确认，可在阅读点选项中查看。')
      }
      const card = toCard(point)
      const destination = await saveRecallCard(card, null, now, source)
      showSaved(card, destination)
    } catch (error) {
      const outstanding = pendingCapture()
      if (outstanding) setCapture({ phase: 'issue', check: outstanding,
        message: pending ? message(error) : `「${outstanding.location.resource.path}」的收藏结果尚未确认。检查原笔记不会重复写入。` })
      else if (retained && retainedInput(key)?.operationId === retained.operationId) setCapture({ phase: 'issue', action: 'point', message: message(error) })
      else setCapture({ phase: 'issue', message: message(error) })
    } finally { saving.current = false }
  }
  function showSaved(card: ReturnType<typeof toCard>, destination: Awaited<ReturnType<typeof saveRecallCard>>) {
    const location = destination.page.title
    cards?.saved(card, destination)
    setCapture({ phase: 'saved', links: [{ href: recallCardHref(card), destination }], message: destination.text === 'link-only' ? `已将原消息链接保存到「${location}」。` : destination.text === 'partial'
        ? `已将可读取的正文保存到「${location}」。` : `已保存到「${location}」。` })
  }
  const captureLabel = capture?.phase === 'saving' ? capture.message : capture?.phase === 'saved' ? '已收藏，查看结果' : capture?.phase === 'issue' ? '收藏待处理，查看原因' : '保存到今日日记'
  const Bookmark = capture?.phase === 'saving' ? SavingIcon : capture?.phase === 'saved' ? SavedIcon : capture?.phase === 'issue' ? SaveIssueIcon : BookmarkIcon
  return <LandmarkPopover title="命名阅读点" trigger={<Bookmark size={12} animation={capture?.phase === 'saving' ? 'spin' : 'none'} aria-hidden="true"/>}
    primary={{ reference, source: catalog, label: captureLabel, action: () => { void saveToday() }, busy: state.busy || capture?.phase === 'saving', capture, links }}
    active={active} onOpen={() => {
      if (capture?.phase === 'issue' && capture.action === 'point') setCapture(null)
      const retained = state.restoreRetained()
      if (retained?.change.kind === 'create') { setName(retained.change.point.name); pointId.current = retained.change.point.id }
      else if (state.beginNewConfirmedIntent()) { setName(''); pointId.current = null }
    }}>
    <form onSubmit={event => { event.preventDefault(); if (!name.trim() || state.intent || state.confirmed) return; pointId.current ??= mintObjectId(); void state.apply({ kind: 'create', point: { id: pointId.current, name, reference, ...(routeHostId ? { routeHostId } : {}) } }) }}
      onKeyDown={event => { if (event.key === 'Enter' && isImeOwnedKeyboardEvent(event)) event.preventDefault() }}>
      <label htmlFor={field}>名称</label><input id={field} value={name} onChange={event => setName(event.target.value)} readOnly={state.busy || !!state.intent || !!state.confirmed} autoComplete="off" placeholder="给这处原文起个名字"/>
      <Pending state={state}/>
      {state.confirmed ? <p role="status">已保存，可从阅读点列表返回。</p> : <Button type="submit" disabled={state.busy || !!state.intent || !name.trim()}>{state.busy ? '正在保存…' : '保存阅读点'}</Button>}
    </form>
    <details className="conversation-landmark__provenance"><summary>来源详情</summary>
      <dl><dt>记录</dt><dd><code>{reference.source.recordId}</code></dd><dt>会话</dt><dd><code>{reference.agentSessionId}</code></dd>
        <dt>主机</dt><dd><code>{reference.hostId}</code></dd>
        {reference.source.kind === 'native' ? <><dt>原生会话</dt><dd>{reference.source.providerId} · <code>{reference.source.nativeSessionId}</code></dd></> : null}
      </dl>
    </details>
    {savedPoint ? <ConversationRecallCard card={{ id: savedPoint.id, title: savedPoint.name, reference: savedPoint.reference, routeHostId: savedPoint.routeHostId ?? catalog.hostId }} inNamedRow /> : null}
  </LandmarkPopover>
}
export const renderConversationLandmarkAction = (reference: ConversationItemRef, active: boolean, routeHostId?: string) => <SaveConversationLandmark key={JSON.stringify([routeHostId,reference])} reference={reference} routeHostId={routeHostId} active={active}/>

function ConversationLandmarkListInner({ reference, reveal, active }: { reference: ConversationRef; reveal: RevealConversationItem; active: boolean }) {
  const [edit, setEdit] = useState<{ id: string; name: string } | null>(null)
  const [navigation, setNavigation] = useState<string | null>(null)
  const [backlinks, setBacklinks] = useState<RecallBacklinks | null>(null)
  const [linkStatus, setLinkStatus] = useState<'partial' | 'empty' | 'unavailable' | null>(null)
  const [lookingUpLinks, setLookingUpLinks] = useState(false)
  const [showAuthors, setShowAuthors] = useState(false)
  const [open, setOpen] = useState(false)
  const renameDrafts = useRef(new Map<string, string>())
  const renameFocus = useRef<{ id: string; select: boolean } | null>(null)
  const state = useLandmarks(reference, active, undefined, page => {
    const change = page.recordedOperation?.input.change
    if (change?.kind === 'rename') setEdit(current => current?.id === change.id ? null : current)
  })
  function beginRename(point: ConversationLandmark) {
    if (edit && edit.name !== state.page?.points.find(item => item.id === edit.id)?.name) renameDrafts.current.set(edit.id, edit.name)
    const draft = renameDrafts.current.get(point.id)
    renameDrafts.current.delete(point.id)
    renameFocus.current = { id: point.id, select: draft === undefined }
    setEdit({ id: point.id, name: draft ?? point.name })
  }
  // Consume only the user's edit/cancel request. Refreshes and draft edits must not move focus.
  function focusRename(id: string, node: HTMLInputElement | HTMLButtonElement | null) {
    const request = renameFocus.current
    if (!node || request?.id !== id) return
    renameFocus.current = null
    node.focus({ preventScroll: true })
    if (request.select && 'select' in node) node.select()
  }
  useEffect(() => {
    if (!active) return
    const release = observeLandmarkWrites(reference, state.adopt)
    void state.refresh()
    return release
  }, [active, reference.hostId, reference.agentSessionId])
  const cards = useContext(ReadingCards)
  const graphRead = useRef<AbortController | null>(null)
  const hasPoints = Boolean(state.page?.points.length)
  useEffect(() => () => graphRead.current?.abort(), [])
  useEffect(() => { if (!active) closeList() }, [active])

  function closeList() {
    // Closing the list must not cancel the same lookup for a visible message.
    if (!active || !cards?.hasReaders()) {
      graphRead.current?.abort()
      graphRead.current = null
    }
    setOpen(false)
    setLookingUpLinks(false)
    setBacklinks(null)
    setLinkStatus(null)
  }

  const { hostId, agentSessionId } = reference
  const findRecallCards = useCallback(() => {
    if (graphRead.current) return
    const read = new AbortController()
    const publish = cards?.beginLookup()
    graphRead.current = read
    setLinkStatus(null)
    setLookingUpLinks(true)
    void api.notebooks.graph({}, { signal: read.signal }).then(snapshot => {
      if (read.signal.aborted) return
      const observed = recallBacklinks(snapshot, { hostId, agentSessionId })
      publish?.(observed)
      setBacklinks(previous => {
        if (observed.complete || !previous) return observed
        const byCard = new Map(observed.byCard)
        for (const [href, known] of previous.byCard) {
          const current = byCard.get(href) ?? []
          const missing = known.filter(old => !current.some(link => link.page.noteId === old.page.noteId && link.blockId === old.blockId))
          if (missing.length) byCard.set(href, [...current, ...missing])
        }
        return { ...observed, byCard }
      })
      if (!observed.complete) setLinkStatus('partial')
      else if (!observed.byCard.size) setLinkStatus('empty')
    }).catch(() => {
      if (!read.signal.aborted) setLinkStatus('unavailable')
    }).finally(() => {
      if (graphRead.current !== read) return
      graphRead.current = null
      setLookingUpLinks(false)
    })
  }, [hostId, agentSessionId, cards])
  useEffect(() => {
    if (active && state.page) return cards?.connect(state.page, findRecallCards)
  }, [active, state.page, cards, findRecallCards])
  useEffect(() => () => cards?.reset(), [active, cards])
  useEffect(() => {
    if (active && open && hasPoints) findRecallCards()
  }, [active, open, hasPoints, findRecallCards])
  const request = useRef(0), source = JSON.stringify([reference.hostId, reference.agentSessionId, active]), currentSource = useRef(source); currentSource.current = source
  useEffect(() => () => { request.current++ }, [source])
  async function openPoint(point: ConversationLandmark) {
    const generation = ++request.current, originalSource = source
    setNavigation(null)
    const result = await reveal(point.reference, point.routeHostId ?? reference.hostId)
    if (generation !== request.current || currentSource.current !== originalSource || !active) return
    if (result.kind === 'located') setNavigation(`已定位到「${point.name}」。`)
    else if (result.kind === 'unavailable') setNavigation(result.message)
    else setNavigation('已保留阅读点，阅读位置按你最近的操作更新。')
  }
  const count = state.page?.points.length ?? 0
  const linkMessage = lookingUpLinks ? '正在查找关联笔记…'
    : linkStatus === 'partial' ? '部分关联笔记暂时无法确认。'
    : linkStatus === 'empty' ? '这段对话暂无关联笔记。'
    : linkStatus === 'unavailable' ? (backlinks?.byCard.size
      ? '暂时无法刷新。已找到的笔记仍可打开。'
      : '暂时无法查找关联笔记，可刷新阅读点重试。') : null
  return <LandmarkPopover title="阅读点" listSource={reference} trigger={<><BookmarkIcon size={13} aria-hidden="true"/>{count > 0 ? <span className="conversation-landmark__count">{count}</span> : null}</>} active={active} onOpen={() => { setOpen(true); void state.refresh() }} onClose={closeList}>
    <div className="conversation-landmark__list">
      {!state.page && !state.issue ? <p role="status">{state.busy ? '正在读取阅读点…' : '打开列表查看阅读点。'}</p> : null}
      {state.page?.points.length === 0 ? <p>这段对话暂无阅读点。</p> : null}
      {state.page?.points.map(point => <div className="conversation-landmark__row" key={point.id}>
        {edit?.id === point.id ? <form onSubmit={event => { event.preventDefault(); if (edit.name.trim() && !state.intent) void state.apply({ kind: 'rename', id: point.id, name: edit.name }) }} onKeyDown={event => { if (event.key === 'Enter' && isImeOwnedKeyboardEvent(event)) event.preventDefault() }}>
          <label><span className="sr-only">阅读点名称</span><input ref={node => focusRename(point.id, node)} aria-label="阅读点名称" value={edit.name} readOnly={state.busy || !!state.intent} onChange={event => setEdit({ ...edit, name: event.target.value })}/></label>
          <Button type="submit" disabled={state.busy || !!state.intent || !edit.name.trim()}>保存名称</Button>
          <Button type="button" onClick={() => { renameFocus.current = { id: point.id, select: false }; setEdit(null) }}>取消</Button>
        </form> : <><button type="button" className="conversation-landmark__destination" title={point.reference.source.kind === 'native' ? `${point.name} · ${point.reference.source.providerId} 原生记录` : `${point.name} · 捕获记录`} aria-label={'回到原消息：' + point.name} onClick={() => { void openPoint(point) }}>
          <BookmarkIcon size={14} aria-hidden="true" /><span>{point.name}</span><small>回到原消息</small>
        </button>
          <button type="button" ref={node => focusRename(point.id, node)} className="icon-button" aria-label={`重命名：${point.name}`} disabled={state.busy || !!state.intent} onClick={() => beginRename(point)}><EditIcon size={12}/></button>
          <button type="button" className="icon-button" aria-label={`移除：${point.name}`} disabled={state.busy || !!state.intent} onClick={() => { void state.apply({ kind: 'remove', id: point.id }) }}><RemoveIcon size={12}/></button></>}
        <NoteAuthorVisibility.Provider value={showAuthors}>
          <ConversationRecallCard card={{ id: point.id, title: point.name, reference: point.reference, routeHostId: point.routeHostId ?? reference.hostId }} backlinks={backlinks} inNamedRow/>
        </NoteAuthorVisibility.Provider>
      </div>)}
      {linkMessage && hasPoints ? <p role="status">{linkMessage}</p> : null}
    </div>
    <Pending state={state}/><RetainedLandmarkIntents reference={reference} active={active} onAccepted={state.adopt} excludeOperationId={state.intent?.operationId}/>{navigation ? <p role="status">{navigation}</p> : null}
    <footer>
      <Button type="button" disabled={state.busy} onClick={() => { void state.refresh(); if (hasPoints) findRecallCards() }}>刷新阅读点</Button>
      {hasPoints ? <NoteAuthorToggle visible={showAuthors} onToggle={() => setShowAuthors(value => !value)} label="显示作者" /> : null}
    </footer>
  </LandmarkPopover>
}

export function SaveConversationLandmark(props: { reference: ConversationItemRef; routeHostId?: string | undefined; active?: boolean }) {
  return <SaveConversationLandmarkInner key={JSON.stringify([props.routeHostId,props.reference])} {...props}/>
}
export function ConversationLandmarkList(props: { reference: ConversationRef; reveal: RevealConversationItem; active: boolean }) {
  return <ConversationLandmarkListInner key={JSON.stringify([props.reference.hostId, props.reference.agentSessionId])} {...props}/>
}

function RetainedLandmarkOperation({ input, active, onAccepted }: { input: ConversationLandmarkWrite; active: boolean; onAccepted: (page: ConversationLandmarkPage) => void }) {
  const state = useLandmarks(input, active, conversationLandmarkIntentKey(input), onAccepted)
  return <section className="conversation-landmark__recovery"><strong>{input.change.kind === 'create' ? input.change.point.name : input.change.kind === 'rename' ? input.change.name : 'Remove reading point'}</strong><Pending state={state}/></section>
}
function RetainedLandmarkIntents({ reference, active, onAccepted, excludeOperationId }: { reference: ConversationRef; active: boolean; onAccepted: (page: ConversationLandmarkPage) => void; excludeOperationId?: string | undefined }) {
  const intents = useAppStore(state => state.conversationLandmarkIntents)
  const inputs: ConversationLandmarkWrite[] = []; let unreadable = false
  for (const [key, original] of Object.entries(intents ?? {})) {
    try { const input = parseConversationLandmarkWrite(original); if (conversationLandmarkIntentKey(input) !== key) { unreadable = true; continue }; if (input.hostId === reference.hostId && input.agentSessionId === reference.agentSessionId && input.operationId !== excludeOperationId) inputs.push(input) }
    catch { unreadable = true }
  }
  return <>{unreadable ? <p role="status" className="conversation-landmark__issue">An original client save intent cannot be read. It is retained in the workbench; no operation was replaced or retried.</p> : null}{inputs.map(input => <RetainedLandmarkOperation key={input.operationId} input={input} active={active} onAccepted={onAccepted}/>)}</>
}
