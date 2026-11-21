import { useCallback, useMemo, useRef, type ReactNode } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { NotebookPage } from '@agentmux/core/notebook-catalog'
import { NoteFileContext } from '@agentmux/client-ui/components/NoteFileContext'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useSavedNote } from '../lib/saved-note-read'
import { useNoteSourceTitle } from '../lib/note-source-name'
import { useNoteLinkNavigation } from '../lib/use-note-link-navigation'
import type { recallDailyPages } from '../lib/recall-daily'
import { NoteReferenceScope, ReadOnlyBlock } from './NoteBlockEditor'
import { useRecallSourceNavigation } from './RecallOriginalRecord'

const EditNoteIcon = semanticIconComponent('action.edit-note')
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' })
const estimatedDayHeight = 240
type Days = ReturnType<typeof recallDailyPages>
type OpenPage = (page: NotebookPage, blockId?: string) => Promise<void>

export function DailyRecallStream({ today, pages, todayAction, active, onOpenPage }: {
  today: string; pages: Days; todayAction: ReactNode; active: boolean; onOpenPage: OpenPage
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const days = useMemo(() => pages[0]?.date === today ? pages : [{ date: today, page: null }, ...pages], [today, pages])
  const getItemKey = useCallback((index: number) => {
    const { page, date } = days[index]!
    return page ? 'note:' + page.noteId : 'today:' + date
  }, [days])
  const virtualizer = useVirtualizer({
    count: days.length, getScrollElement: () => scroller.current,
    estimateSize: () => estimatedDayHeight, getItemKey, overscan: 1, useFlushSync: false
  })
  const source = useRecallSourceNavigation('daily-stream', active)
  const links = useNoteLinkNavigation(onOpenPage, undefined, active)
  const sourceName = useNoteSourceTitle(active)

  return <>
    <div className="recall-daily-stream" ref={scroller} role="region" aria-label="Daily journal" tabIndex={0}>
      <div className="recall-daily-days" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map(item => {
          const { date, page } = days[item.index]!
          const label = dateFormat.format(new Date(date + 'T00:00:00'))
          return <article className="recall-daily-day" key={item.key} data-index={item.index}
            ref={virtualizer.measureElement} style={{ transform: `translateY(${item.start}px)` }}>
            <header className="recall-daily-heading">
              <h2>{date === today ? <span>Today</span> : null}<time dateTime={date}>{label}</time></h2>
              {page ? <button type="button" className="note-text-button" onClick={() => void onOpenPage(page)}
                aria-label={`Edit Note for ${label}`}><EditNoteIcon size={14} /> Edit Note</button> : null}
            </header>
            {page ? <DailyPage key={page.noteId} page={page} active={active} estimatedHeight={item.size}
              sourceName={sourceName} openLink={links.openLink} openSource={source.open} /> : todayAction}
          </article>
        })}
      </div>
    </div>
    {source.issue ? <p className="survey-relation-notice" role="status">{source.issue}</p> : null}
    {links.dialog}
    {source.dialog}
  </>
}

function DailyPage({ page, active, estimatedHeight, sourceName, openLink, openSource }: {
  page: NotebookPage; active: boolean; estimatedHeight: number; sourceName: ReturnType<typeof useNoteSourceTitle>
  openLink: ReturnType<typeof useNoteLinkNavigation>['openLink']; openSource: ReturnType<typeof useRecallSourceNavigation>['open']
}) {
  const { result, retry } = useSavedNote(page, active)
  const initialHeight = useRef(estimatedHeight)
  if (!result) return <p className="recall-daily-status" role="status" style={{ minHeight: Math.max(0, initialHeight.current - 96) }}>Reading saved Daily…</p>
  if ('issue' in result) return <p className="recall-daily-status" role="status">{result.issue} <button type="button" className="note-text-button" onClick={retry}>Retry Daily</button></p>
  return <NoteFileContext.Provider value={page.resource}>
    <NoteReferenceScope active={active} knowledge={result.knowledge} sourceName={sourceName} onOpenLink={openLink} onOpenRecall={openSource}
      onOpenTarget={target => { void openLink({ text: target.noteId, target }) }}
      onOpen={(source, blockId) => { void openLink({ text: sourceName(source) ?? source.location.path, target: { noteId: source.note.noteId, blockId } }) }}>
      <ReadOnlyBlock content={result.note.content} noteId={page.noteId} label="Daily Note, read only" />
    </NoteReferenceScope>
  </NoteFileContext.Provider>
}
