import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { NotebookPage } from '@agentmux/core/notebook-catalog'
import { NoteAuthorToggle, NoteAuthorVisibility } from '@agentmux/client-ui/components/NoteBlockAuthors'
import { NoteFileContext } from '@agentmux/client-ui/components/NoteFileContext'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useSavedNote } from '../lib/saved-note-read'
import { useNoteSourceTitle } from '../lib/note-source-name'
import { useNoteLinkNavigation } from '../lib/use-note-link-navigation'
import type { recallDailyPages } from '../lib/recall-daily'
import { NoteReferenceScope, ReadOnlyBlock } from './NoteBlockEditor'
import { useRecallSourceNavigation } from './RecallOriginalRecord'

const TimelineIcon = semanticIconComponent('object.history')
const EditNoteIcon = semanticIconComponent('action.edit-note')
const NotebookIcon = semanticIconComponent('object.notebook')
const UpIcon = semanticIconComponent('navigation.up')
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' })
const estimatedDayHeight = 240
type Days = ReturnType<typeof recallDailyPages>
type OpenPage = (page: NotebookPage, blockId?: string) => Promise<void>
type ReadingPosition = { key: string | number | bigint; offset: number; block?: { id: string; offset: number } }

function originalBlocks(article: HTMLElement) {
  const body = article.querySelector('.note-embedded-content')
  return body ? [...body.querySelectorAll<HTMLElement>('[data-block-id]')].filter(block => block.closest('.note-embedded-content') === body) : []
}

export function DailyRecallStream({ today, pages, todayAction, notebookName, onOpenNotebook, returnToNote, active, onOpenPage, onTimeline, jump }: {
  jump?: { noteId: string } | undefined; onTimeline?(day: string): void
  today: string; pages: Days; todayAction: ReactNode; notebookName: string; onOpenNotebook(): void
  returnToNote: ReactNode; active: boolean; onOpenPage: OpenPage
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const [showAuthors, setShowAuthors] = useState(false)
  const todayButton = useRef<HTMLButtonElement>(null)
  const [showBackToToday, setShowBackToToday] = useState(false)
  const position = useRef<ReadingPosition | null>(null)
  const pendingBlock = useRef<ReadingPosition | null>(null)
  const [positionIssue, setPositionIssue] = useState<string | null>(null)
  const days = useMemo(() => pages[0]?.date === today ? pages : [{ date: today, page: null }, ...pages], [today, pages])
  const getItemKey = useCallback((index: number) => {
    const { page, date } = days[index]!
    return page ? 'note:' + page.noteId : 'today:' + date
  }, [days])
  const virtualizer = useVirtualizer({
    count: days.length, getScrollElement: () => scroller.current,
    estimateSize: () => estimatedDayHeight, getItemKey, overscan: 1, anchorTo: 'end', useFlushSync: false
  })
  // Growing the visible article keeps the same intra-day offset. Compensate for changes above it.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => item.end <= (instance.scrollOffset ?? 0)
  const updateTodayAction = useCallback(() => {
    const viewport = scroller.current
    if (!viewport) return
    const scrolled = viewport.scrollTop > 0
    if (scrolled !== showBackToToday) {
      if (!scrolled && todayButton.current === viewport.ownerDocument.activeElement) viewport.focus({ preventScroll: true })
      setShowBackToToday(scrolled)
    }
  }, [showBackToToday])
  const rememberPosition = useCallback((rememberBlock = false) => {
    const viewport = scroller.current
    if (!viewport) return
    const item = virtualizer.getVirtualItemForOffset(viewport.scrollTop)
    if (!item) return
    const next: ReadingPosition = { key: item.key, offset: viewport.scrollTop - item.start }
    const restoring = pendingBlock.current
    if (!rememberBlock && restoring?.key === next.key && restoring.block) next.block = restoring.block
    if (rememberBlock) {
      const article = viewport.querySelector<HTMLElement>(`article[data-index="${item.index}"]`)
      const { top, bottom } = viewport.getBoundingClientRect()
      const readingTop = Math.max(top, article?.querySelector('header')?.getBoundingClientRect().bottom ?? top)
      for (const block of article ? originalBlocks(article) : []) {
        const rect = block.getBoundingClientRect()
        if (!block.dataset.blockId || rect.height === 0 || rect.bottom <= readingTop || rect.top >= bottom) continue
        if (rect.top > readingTop && next.block) continue
        next.block = { id: block.dataset.blockId, offset: rect.top - top }
      }
    }
    position.current = next
  }, [virtualizer])
  const wasActive = useRef(false)
  const consumed = useRef(jump)
  useLayoutEffect(() => {
    const closing = !active && wasActive.current
    const opening = active && !wasActive.current
    wasActive.current = active
    if (closing) virtualizer.measureElement(null)
    const requested = jump && consumed.current !== jump
    if (!active || (!opening && !requested)) return
    consumed.current = jump
    const saved: ReadingPosition | null = requested ? { key: 'note:' + jump.noteId, offset: 0 } : position.current
    if (!saved) return
    const index = days.findIndex((_, index) => getItemKey(index) === saved.key)
    const offset = index < 0 ? undefined : virtualizer.getOffsetForIndex(index, 'start')
    pendingBlock.current = index >= 0 && saved.block ? saved : null
    virtualizer.scrollToOffset(offset ? offset[0] + saved.offset : 0)
    updateTodayAction()
    setPositionIssue(index < 0 ? 'Your previous Daily is outside this journal. Showing today.' : null)
  }, [active, days, getItemKey, jump, updateTodayAction, virtualizer])
  const restoreBlock = useCallback((article: HTMLElement, noteId: string) => {
    const saved = pendingBlock.current, viewport = scroller.current
    if (!saved?.block || saved.key !== 'note:' + noteId || !viewport) return
    const anchor = saved.block
    pendingBlock.current = null
    const block = originalBlocks(article).find(block => block.dataset.blockId === anchor.id)
    if (block) virtualizer.scrollToOffset(viewport.scrollTop + block.getBoundingClientRect().top - viewport.getBoundingClientRect().top - anchor.offset)
    else setPositionIssue('Your previous paragraph could not be located. Showing the same Daily.')
  }, [virtualizer])
  const openPage = useCallback<OpenPage>((page, blockId) => {
    rememberPosition(true)
    return onOpenPage(page, blockId)
  }, [onOpenPage, rememberPosition])
  function cancelBlockRestore() { pendingBlock.current = null }
  function goToToday() {
    cancelBlockRestore()
    position.current = null
    setPositionIssue(null)
    virtualizer.scrollToOffset(0)
    updateTodayAction()
  }
  const source = useRecallSourceNavigation('daily-stream', active)
  const links = useNoteLinkNavigation(openPage, undefined, active)
  const sourceName = useNoteSourceTitle(active)
  if (!active) return null

  return <NoteAuthorVisibility.Provider value={showAuthors}>
    <div className="recall-daily-toolbar">
      <div className="recall-daily-location">Daily <span aria-hidden="true">·</span>
        <button type="button" className="note-text-button" onClick={onOpenNotebook}
          title={notebookName} aria-label={`Open notebook directory: ${notebookName}`}>
          <NotebookIcon size={14} /><span>{notebookName}</span>
        </button>
      </div>
      {pages.length > 0 && <NoteAuthorToggle visible={showAuthors} onToggle={() => {
        rememberPosition(true)
        pendingBlock.current = position.current
        setShowAuthors(value => !value)
      }} />}
      {showBackToToday ? <button ref={todayButton} type="button" className="note-text-button recall-daily-today" onClick={goToToday}>
        <UpIcon size={14} /> Back to today
      </button> : null}
      {returnToNote}
    </div>
    {positionIssue ? <p className="survey-relation-notice" role="status">{positionIssue}</p> : null}
    <div className="recall-daily-stream" ref={scroller} role="region" aria-label={`Daily journal · ${notebookName}`} tabIndex={0}
      onScroll={() => { rememberPosition(); updateTodayAction() }} onWheelCapture={cancelBlockRestore} onPointerDownCapture={cancelBlockRestore} onKeyDownCapture={cancelBlockRestore}>
      <div className="recall-daily-days" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map(item => {
          const { date, page } = days[item.index]!
          const label = dateFormat.format(new Date(date + 'T00:00:00'))
          return <article className="recall-daily-day" key={item.key} data-index={item.index}
            ref={virtualizer.measureElement} style={{ top: item.start }}>
            <header className="recall-daily-heading">
              <h2>{date === today ? <span>Today</span> : null}<time dateTime={date}>{label}</time></h2>
              {page ? <button type="button" className="note-text-button" onClick={() => void openPage(page)}
                aria-label={`Edit Note for ${label}`}><EditNoteIcon size={14} /> Edit Note</button> : null}
              {onTimeline && <button type="button" className="note-text-button recall-day-timeline" aria-label={`Timeline for ${label}`}
                title="Personal timeline" onClick={() => { rememberPosition(true); onTimeline(date) }}><TimelineIcon size={14} /><span>Timeline</span></button>}
            </header>
            {page ? <DailyPage key={page.noteId} page={page} active={active} estimatedHeight={item.size}
              sourceName={sourceName} openLink={links.openLink} openSource={source.open} onOriginalReady={restoreBlock} /> : todayAction}
          </article>
        })}
      </div>
    </div>
    {source.issue ? <p className="survey-relation-notice" role="status">{source.issue}</p> : null}
    {links.dialog}
    {source.dialog}
  </NoteAuthorVisibility.Provider>
}

function DailyPage({ page, active, estimatedHeight, sourceName, openLink, openSource, onOriginalReady }: {
  page: NotebookPage; active: boolean; estimatedHeight: number; sourceName: ReturnType<typeof useNoteSourceTitle>
  openLink: ReturnType<typeof useNoteLinkNavigation>['openLink']; openSource: ReturnType<typeof useRecallSourceNavigation>['open']
  onOriginalReady(article: HTMLElement, noteId: string): void
}) {
  const { result, retry } = useSavedNote(page, active)
  const showAuthors = useContext(NoteAuthorVisibility)
  const initialHeight = useRef(estimatedHeight)
  const content = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const article = content.current?.closest('article')
    if (article) onOriginalReady(article, page.noteId)
  }, [onOriginalReady, page.noteId, result, showAuthors])
  if (!result) return <p className="recall-daily-status" role="status" style={{ minHeight: Math.max(0, initialHeight.current - 96) }}>Reading saved Daily…</p>
  if ('issue' in result) return <p className="recall-daily-status" role="status">{result.issue} <button type="button" className="note-text-button" onClick={retry}>Retry Daily</button></p>
  return <NoteFileContext.Provider value={page.resource}>
    <NoteReferenceScope active={active} knowledge={result.knowledge} sourceName={sourceName} onOpenLink={openLink} onOpenRecall={openSource}
      onOpenTarget={target => { void openLink({ text: target.noteId, target }) }}
      onOpen={(source, blockId) => { void openLink({ text: sourceName(source) ?? source.location.path, target: { noteId: source.note.noteId, blockId } }) }}>
      <div ref={content}><ReadOnlyBlock content={result.note.content} noteId={page.noteId} label="Daily Note, read only" /></div>
    </NoteReferenceScope>
  </NoteFileContext.Provider>
}
