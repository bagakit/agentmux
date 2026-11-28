import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useState } from 'react'
import type { NotebookPage } from '@agentmux/core/notebook-catalog'
import { noteJournalDay } from '@agentmux/core/note-format-metadata'
import { NotebookDirectoryContextMenu, type NoteTalkHandler } from './NotebookDirectoryContextMenu'
import { SurfaceModeSwitch } from './SurfaceModeSwitch'
import type { NoteCanvas, NoteCanvasProps } from './NoteCanvas'

const ThemeObjectTreeIcon = semanticIconComponent('object.tree')
const ThemeLayoutGridIcon = semanticIconComponent('layout.grid')
const ThemeObjectBranchIcon = semanticIconComponent('object.branch')
const ThemeObjectNoteIcon = semanticIconComponent('object.note')


export type NotebookDirectoryView = 'tree' | 'cards' | 'graph'
export function NotebookViewPicker({ value, onChange, active }: { value: NotebookDirectoryView; onChange(value: NotebookDirectoryView): void; active: boolean }) {
  return <div className="recall-view-picker">
    <SurfaceModeSwitch value={value} onChange={onChange} active={active} ariaLabel="Notebook presentation"
      options={([['tree', 'Tree', ThemeObjectTreeIcon], ['cards', 'Cards', ThemeLayoutGridIcon], ['graph', 'Graph', ThemeObjectBranchIcon]] as const).map(([view, label, Icon]) => ({
        value: view, ariaLabel: `${label} view`, label: <><Icon size={14} aria-hidden="true" /><span>{label}</span></>
      }))} />
  </div>
}
const catalogDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const compactCatalogDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const journalDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const compactJournalDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })

function notebookPageSourceLabel(page: NotebookPage) {
  const source = page.sources[0]
  if (!source) return undefined
  if (source.title?.trim()) return source.title
  try { return new URL(source.url).hostname || source.url } catch { return source.url }
}

function notebookPageDate(page: NotebookPage) {
  const journalDay = noteJournalDay(page)
  const date = journalDay ? new Date(`${journalDay}T00:00:00Z`) : new Date(page.updatedAt)
  if (!Number.isFinite(date.getTime())) return undefined
  return journalDay
    ? { dateTime: journalDay, label: `Journal · ${journalDate.format(date)}`, compactLabel: compactJournalDate.format(date), kind: 'journal' }
    : { dateTime: date.toISOString(), label: `Catalog updated · ${catalogDate.format(date)}`, compactLabel: compactCatalogDate.format(date), kind: 'catalog' }
}

type NotebookDirectoryPage = {
  page: NotebookPage
  date: ReturnType<typeof notebookPageDate>
  parentTitle: string | undefined
  source: string | undefined
  pathHint?: string
}

export function notebookDirectoryPageDetails(pages: NotebookPage[], notebookPages: NotebookPage[]) {
  const titles = new Map(notebookPages.map(page => [page.noteId, page.title]))
  const details = new Map<string, NotebookDirectoryPage>()
  const groups = new Map<string, NotebookDirectoryPage[]>()
  for (const page of pages) {
    const date = notebookPageDate(page)
    const parentTitle = page.parentNoteId ? titles.get(page.parentNoteId) : undefined
    const source = notebookPageSourceLabel(page)
    const detail = { page, date, parentTitle, source }
    details.set(page.noteId, detail)
    const identity = JSON.stringify([page.title, parentTitle, source, date?.kind, date?.compactLabel])
    const group = groups.get(identity)
    if (group) group.push(detail)
    else groups.set(identity, [detail])
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const counts = new Map<string, number>()
    const candidates = group.map(({ page: { resource } }) => {
      const parts = [resource.hostId, ...`${resource.workspacePath}/${resource.path}`.split('/').filter(Boolean)]
      const suffixes = parts.map((_, start) => parts.slice(start).join('/')).reverse()
      if (resource.path.includes('/')) suffixes.shift()
      for (const suffix of suffixes) counts.set(suffix, (counts.get(suffix) ?? 0) + 1)
      return suffixes
    })
    group.forEach((detail, index) => {
      detail.pathHint = candidates[index]!.find(suffix => counts.get(suffix) === 1) ?? `${detail.page.resource.path} · ${detail.page.noteId}`
    })
  }
  return details
}

export function NotebookCards({ pages, details, onOpen, onTalk }: { pages: NotebookPage[]; details: ReadonlyMap<string, NotebookDirectoryPage>; onOpen(page: NotebookPage): void; onTalk?: NoteTalkHandler | undefined }) {
  return <NotebookDirectoryContextMenu pages={pages} onTalk={onTalk}>
    <div className="recall-note-cards" aria-label="Notebook cards">
      {pages.map(page => {
        const { date, source, parentTitle, pathHint } = details.get(page.noteId)!
        return <button type="button" key={page.noteId} className="recall-note-card"
          title={[page.title, source, pathHint].filter(Boolean).join('\n')}
          data-note-id={page.noteId} onClick={() => onOpen(page)}>
          <span className="recall-note-card-title"><ThemeObjectNoteIcon size={18} strokeWidth={1.4} aria-hidden="true" /><strong>{page.title}</strong></span>
          {parentTitle ? <span>In {parentTitle}</span> : null}
          {source ? <span>{source}</span> : null}
          {pathHint ? <span className="recall-note-card-path" title={pathHint}>{pathHint}</span> : null}
          {date ? <time dateTime={date.dateTime}>{date.label}</time> : null}
        </button>
      })}
    </div>
  </NotebookDirectoryContextMenu>
}
export function NotebookGraph({ notebookId, pages, onOpen, onOpenFile, onTalk, active = true, expandOnFirstView = true }: { notebookId: string; pages: NotebookPage[]; onOpen(page: NotebookPage, blockId?: string): void; onOpenFile?: NoteCanvasProps['onOpenFile']; onTalk?: NoteTalkHandler | undefined; active?: boolean; expandOnFirstView?: boolean }) {
  const [Canvas, setCanvas] = useState<typeof NoteCanvas>()
  const [loadFailed, setLoadFailed] = useState(false)
  useEffect(() => {
    if (!active || Canvas || loadFailed) return
    let current = true
    void import('./NoteCanvas').then(({ NoteCanvas }) => {
      if (current) setCanvas(() => NoteCanvas)
    }, () => { if (current) setLoadFailed(true) })
    return () => { current = false }
  }, [active, Canvas, loadFailed])

  if (!Canvas) return active ? <section className="note-canvas" aria-label="Notebook graph">
    <div className="note-canvas-stage">
      <div className="note-canvas-empty" role="status">
        <ThemeObjectBranchIcon size={24} aria-hidden="true" />
        <strong>{loadFailed ? 'Could not open the Notebook graph.' : 'Opening Notebook graph…'}</strong>
        {loadFailed ? <button type="button" onClick={() => setLoadFailed(false)}>Retry graph</button> : null}
      </div>
    </div>
  </section> : null

  return <Canvas scope={{ kind: 'notebook', notebookId }} seedNoteIds={pages.map(page => page.noteId)} expandOnFirstView={expandOnFirstView} active={active} onOpen={onOpen} onOpenFile={onOpenFile} onTalk={onTalk} />
}
