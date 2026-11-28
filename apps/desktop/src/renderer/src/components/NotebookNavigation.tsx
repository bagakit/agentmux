import { useWorkbenchDocument } from '../lib/workbench-document'
import { mintObjectId } from '@agentmux/core/object-id'
import { TextInput } from '@agentmux/client-ui/input'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { DEFAULT_NOTEBOOK_ID, type Notebook, type NotebookPage } from '@agentmux/core/notebook-catalog'
import { NotebookFindField, NotebookFindFeedback, NotebookFindHighlight, NotebookSavedResults, useNotebookFind, type NotebookFind, type NotebookSavedSearchScope } from './NotebookDirectoryFind'
import { notebookDirectoryRows, notebookPathHints } from '../lib/notebook-page-tree'
import { isImeCompositionKeyDown } from '../lib/ime-composition-keyboard-event'
import { NotebookCards, NotebookGraph, NotebookViewPicker, notebookDirectoryPageDetails, type NotebookDirectoryView } from './NotebookViews'
import { NotebookOperationIssue, useNotebookOperation } from './NotebookOperation'
import { NotebookDirectoryContextMenu, type NoteTalkHandler } from './NotebookDirectoryContextMenu'

const ThemeActionCreateNoteIcon = semanticIconComponent('action.create-note')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeNavigationDisclosureIcon = semanticIconComponent('navigation.disclosure')
const ThemeObjectNoteIcon = semanticIconComponent('object.note')
const ThemeActionCreateSubnoteIcon = semanticIconComponent('action.create-subnote')
const ThemeActionArchiveIcon = semanticIconComponent('action.archive')
const NotebookIcon = semanticIconComponent('object.notebook')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const RelationshipsIcon = semanticIconComponent('object.relationships')


type NavigationProps = {
  notebooks: Notebook[]; pages: NotebookPage[]; selectedId: string | null; selectedNoteId: string | null
  onSelect(notebookId: string): void; onOpen(page: NotebookPage, blockId?: string): void; onCreateChild(page: NotebookPage): void; query: string; onQuery(query: string): void
  onCreate(): void; pending: boolean; actions: ReactNode; archived: boolean; onArchivedChange(archived: boolean): void
  onTalk?: NoteTalkHandler | undefined
  onOpenGraph?: (() => void) | undefined; graphActive?: boolean; directoryActive?: boolean; directoryOpen?: boolean
  directoryUnconfirmed?: boolean; savedScope?: NotebookSavedSearchScope | undefined; active?: boolean
  find?: NotebookFind
}

export function NotebookNavigation(props: NavigationProps) {
  return props.find ? <NotebookSidebar {...props} find={props.find} /> : <StandaloneNavigation {...props} />
}

function StandaloneNavigation(props: NavigationProps) {
  const book = props.notebooks.find(candidate => candidate.notebookId === props.selectedId)
  const find = useNotebookFind({ ...props, notebookId: props.selectedId, notebookName: book?.name })
  return <NotebookSidebar {...props} find={find} />
}

function NotebookSidebar({ notebooks, pages, selectedId, selectedNoteId, onSelect, onOpen, onTalk, onCreateChild, onCreate, pending, actions, archived, onArchivedChange, onOpenGraph, graphActive = false, directoryActive = !selectedNoteId && !graphActive, directoryOpen = directoryActive || graphActive, directoryUnconfirmed, savedScope, active = true, find }: NavigationProps & { find: NotebookFind }) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const book = notebooks.find(candidate => candidate.notebookId === selectedId)
  const { term } = find
  const rows = useMemo(() => term || !collapsed.size ? find.rows : notebookDirectoryRows(find.directory, '', collapsed), [term, collapsed, find.rows, find.directory])
  const hints = useMemo(() => notebookPathHints(find.currentScope.pages), [find.currentScope.pages])
  if (!book) return <>{actions}<p className="notebook-no-results" role="status">{selectedId ? 'Original Notebook selection kept. Refresh the directory or choose a Notebook above.' : 'Loading Notebook directory…'}</p></>
  const hasPages = pages.some(page => page.notebookId === book.notebookId)
  return <div className="survey-notebook-navigation" aria-label="Notebook navigation" data-notebook-id={book.notebookId} data-filtering={Boolean(term)}>
    <div className="recall-directory-destinations">
      {actions}
      <button type="button" className="recall-directory-home" aria-label={`Notebook directory: ${book.name}`} aria-current={directoryActive ? 'page' : undefined} onClick={() => onSelect(book.notebookId)}>Directory</button>
      {onOpenGraph ? <button type="button" className="recall-directory-home recall-directory-graph" aria-label="Notebook graph" aria-pressed={graphActive} onClick={onOpenGraph}><RelationshipsIcon size={13} aria-hidden="true" /><span>Graph</span></button> : null}
    </div>
    <div className="recall-directory-tools">
      {!directoryOpen || hasPages ? <button type="button" className="survey-notebook-new-page" aria-label={`New top-level page in ${book.name}`} title={`New top-level page in ${book.name}`} disabled={pending} onClick={onCreate}><ThemeActionCreateNoteIcon size={14} aria-hidden="true" /><span>New page</span></button> : null}
      <NotebookDirectoryViews archived={archived} onChange={onArchivedChange} />
    </div>
    {active && (hasPages || savedScope?.pages.length) ? <NotebookFindField find={find} notebookName={book.name} variant="sidebar" /> : null}
    <NotebookDirectoryContextMenu pages={rows.map(row => row.page)} onTalk={onTalk}><div className="survey-notebook-pages" aria-label={`${book.name} pages`}
      onKeyDown={event => {
        if (event.key === 'Escape' && term && !isImeCompositionKeyDown(event)) {
          event.preventDefault()
          event.stopPropagation()
          find.clear()
        }
      }}>
      {active ? <NotebookFindFeedback find={find} pageHints={hints} results={!directoryOpen || !find.inDirectory} /> : null}
      {rows.map(({ page, depth, hasChildren, expanded, match }) => {
        const id = `${find.id}-${active ? '' : 'inactive-'}page-${page.noteId}`
        const hint = hints.get(page.noteId)
        const label = hint ? `${page.title} · ${hint}` : page.title
        return <div key={page.noteId} className={term && !match ? 'survey-notebook-page-row recall-find-context' : 'survey-notebook-page-row'} style={{ marginLeft: Math.min(depth, 8) * 10 }}>
          {hasChildren && !term ? <button className="notebook-tree-toggle" aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}`} aria-expanded={expanded} onClick={() => setCollapsed(held => { const next = new Set(held); if (next.has(page.noteId)) next.delete(page.noteId); else next.add(page.noteId); return next })}>{expanded ? <ThemeNavigationDownIcon size={11} /> : <ThemeNavigationDisclosureIcon size={11} />}</button> : <span className="notebook-tree-spacer" />}
          {term && !match ? <span className="survey-notebook-page recall-find-parent" title={label}>
            <ThemeObjectNoteIcon size={12} aria-hidden="true" /><span>{page.title}{hint && <small className="recall-find-path">{hint}</small>}</span>
          </span> : <button id={id} data-note-id={page.noteId} className="survey-notebook-page" title={label}
            data-find-active={find.activeChoice?.id === id} aria-current={selectedNoteId === page.noteId ? 'page' : undefined}
            data-selected={selectedNoteId === page.noteId} onClick={() => onOpen(page)}>
            <ThemeObjectNoteIcon size={12} aria-hidden="true" />
            <span className="recall-find-page-label"><NotebookFindHighlight text={page.title} match={match?.kind === 'title' ? match : undefined} />
              {hint && <small className="recall-find-path">{hint}</small>}
              {match?.kind === 'source' ? <small className="recall-find-source"><NotebookFindHighlight text={match.value} match={match} /></small> : null}
            </span>
          </button>}
          {!term || match ? <button className="notebook-add-child" aria-label={`Add subpage to ${label}`} title="Add subpage" onClick={() => onCreateChild(page)}><ThemeActionCreateSubnoteIcon size={12} /></button> : null}
        </div>
      })}
      {!rows.length && !term && (hasPages || !directoryOpen || directoryUnconfirmed) ? <p className="notebook-no-results">{directoryUnconfirmed ? 'Directory coverage is unconfirmed.' : archived ? 'No archived pages' : 'No pages yet'}</p> : null}
    </div></NotebookDirectoryContextMenu>
  </div>
}

function NotebookDirectoryViews({ archived, onChange }: { archived: boolean; onChange(archived: boolean): void }) {
  return <div className="notebook-directory-views" role="group" aria-label="Page scope">
    <button type="button" aria-label="Active pages" aria-pressed={!archived} onClick={() => onChange(false)}>Active</button>
    <button type="button" aria-label="Archived pages" aria-pressed={archived} onClick={() => onChange(true)}><ThemeActionArchiveIcon size={12} aria-hidden="true" /><span>Archived</span></button>
  </div>
}

function NotebookName({ notebook }: { notebook: Notebook }) {
  const operation = useNotebookOperation(), [draft, setDraft] = useState(notebook.name), [editing, setEditing] = useState(false), cancelled = useRef(false)
  useEffect(() => { if (!editing && !operation.busy && !operation.issue) setDraft(notebook.name) }, [notebook.name, editing, operation.busy, operation.issue])
  async function save() { const name = draft.trim(); if (!name) { setDraft(notebook.name); return } if (name !== notebook.name) await operation.run({ kind: 'rename', notebookId: notebook.notebookId, name }) }
  return <><h1>{notebook.notebookId === DEFAULT_NOTEBOOK_ID ? notebook.name : <TextInput className="notebook-name-input" aria-label="Notebook name" title="Rename notebook" value={draft} disabled={operation.busy || Boolean(operation.issue)}
    onFocus={() => setEditing(true)} onChange={event => setDraft(event.target.value)} onBlur={() => { setEditing(false); if (cancelled.current) { cancelled.current = false; return } void save() }}
    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { cancelled.current = true; setDraft(notebook.name); event.currentTarget.blur() } }} />}</h1><NotebookOperationIssue operation={operation} /></>
}
type HomeProps = {
  notebook: Notebook; pages: NotebookPage[]; pending: boolean; onCreate(): void; onOpen(page: NotebookPage, blockId?: string): void; query: string; onQuery?: ((query: string) => void) | undefined
  onOpenFile?: import('./NoteCanvas').NoteCanvasProps['onOpenFile']
  active?: boolean; view?: NotebookDirectoryView; onViewChange?(view: NotebookDirectoryView): void
  navigationVisible?: boolean; archived?: boolean; onArchivedChange?: ((archived: boolean) => void) | undefined
  onTalk?: NoteTalkHandler | undefined; returnToNote?: ReactNode; directoryUnconfirmed?: boolean
  find?: NotebookFind
  position?: RefObject<DirectoryPosition | null>
}

export function NotebookHome(props: HomeProps) {
  return props.find ? <NotebookDirectory {...props} find={props.find} /> : <StandaloneDirectory {...props} />
}

function StandaloneDirectory(props: HomeProps) {
  const { notebook, archived = false } = props
  const find = useNotebookFind({ ...props, notebookId: notebook.notebookId, notebookName: notebook.name, archived })
  return <NotebookDirectory {...props} find={find} />
}

export type DirectoryPosition = { notebookId: string; term: string; archived: boolean; view: NotebookDirectoryView; noteId: string; hit?: string | undefined; top: number; keyboard: boolean }

function NotebookDirectory({ notebook, pages, pending, onCreate, onOpen, onOpenFile, onTalk, onQuery, navigationVisible = false, archived = false, onArchivedChange, view = 'tree', onViewChange, active = true, returnToNote, directoryUnconfirmed, find, position }: HomeProps & { find: NotebookFind }) {
  const { rows, term } = find
  const viewport = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const scroller = viewport.current, held = position?.current
    if (!active || !scroller || !held || !position) return
    position.current = null
    if (held.notebookId !== notebook.notebookId || held.term !== term || held.archived !== archived || held.view !== view) return
    const row = Array.from(scroller.querySelectorAll<HTMLButtonElement>('button[data-note-id]')).find(item =>
      item.dataset.noteId === held.noteId && item.dataset.hitIndex === held.hit)
    if (!row) return
    scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - held.top
    if (held.keyboard) row.focus({ preventScroll: true })
  }, [active, position, notebook.notebookId, term, archived, view])
  const visiblePages = useMemo(() => rows.filter(row => !term || row.match).map(row => row.page), [rows, term])
  const graphView = view === 'graph'
  const pageDetails = useMemo(() => notebookDirectoryPageDetails(graphView ? [] : visiblePages, graphView ? [] : pages), [graphView, pages, visiblePages])
  const firstPage = pages.length === 0
  const showCreate = !navigationVisible || firstPage
  const createLabel = firstPage ? 'Write first page' : 'New page'
  const showFind = Boolean(onQuery && pages.length)
  const showScope = Boolean(!navigationVisible && onArchivedChange)
  return <section className="survey-notebook-home" aria-label={`${notebook.name} Notebook`}>
    <header className="recall-directory-header">
      <div className="recall-directory-identity">
        <span className="notebook-cover-mark"><NotebookIcon size={21} strokeWidth={1.5} aria-hidden="true" /></span>
        <div className="recall-directory-heading">
          <NotebookName key={notebook.notebookId} notebook={notebook} />
          <p>{archived ? 'Archived' : 'Active'}{pages.length && !term && !directoryUnconfirmed ? ` · ${find.pageCount} ${find.pageCount === 1 ? 'page' : 'pages'}` : ' pages'}</p>
        </div>
      </div>
      {onViewChange ? <NotebookViewPicker value={view} onChange={onViewChange} active={active} /> : null}
      {showScope || showFind || showCreate || returnToNote ? <div className="recall-directory-toolbar">
        {returnToNote}
        {showScope && onArchivedChange ? <NotebookDirectoryViews archived={archived} onChange={onArchivedChange} /> : null}
        {showFind ? <NotebookFindField find={find} notebookName={notebook.name} variant="directory" /> : null}
        {showCreate ? <Button type="button" className="notebook-create-page" aria-label={`${firstPage ? createLabel : "New top-level page"} in ${notebook.name}`} disabled={pending} onClick={onCreate}><ThemeActionCreateNoteIcon size={15} aria-hidden="true" /><span>{createLabel}</span></Button> : null}
      </div> : null}
    </header>
    <div className="recall-directory-content" ref={viewport} onClickCapture={event => {
      const row = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-note-id]')
      if (!position || !row?.dataset.noteId || !event.currentTarget.contains(row)) return
      position.current = { notebookId: notebook.notebookId, term, archived, view, noteId: row.dataset.noteId, hit: row.dataset.hitIndex,
        top: row.getBoundingClientRect().top - event.currentTarget.getBoundingClientRect().top, keyboard: event.detail === 0 }
    }} onKeyDown={event => {
      if ((showFind || find.content) && event.key === 'Escape' && term && !isImeCompositionKeyDown(event)) {
        event.preventDefault()
        event.stopPropagation()
        find.clear()
      }
    }}>
      {showFind ? <NotebookFindFeedback find={find} /> : null}
      {navigationVisible && find.content ? <NotebookSavedResults find={find} /> : null}
      {navigationVisible && term && !find.content && !rows.length ? <p className="notebook-no-results">
        {directoryUnconfirmed ? 'Title and web source coverage is still unconfirmed.' : 'No matching pages by title or web source.'}
        {find.pageCount ? ' Use “Search saved contents” to check page text.' : ''}
      </p> : null}
      {pages.length && (!term || rows.length) ? view === 'cards' ? <NotebookCards pages={visiblePages} details={pageDetails} onOpen={onOpen} onTalk={onTalk} /> : view === 'graph' ? <NotebookGraph notebookId={notebook.notebookId} pages={visiblePages} expandOnFirstView={!term && !archived} onOpen={onOpen} onOpenFile={onOpenFile} onTalk={onTalk} active={active} /> : <NotebookDirectoryContextMenu pages={rows.map(row => row.page)} onTalk={onTalk}>
        <div className="notebook-page-directory" aria-label={archived ? 'Archived pages' : 'Saved pages'}>
          {rows.map(({ page, depth, match }) => {
            const details = pageDetails.get(page.noteId)
            const id = `${find.id}-${navigationVisible ? 'directory-' : ''}page-${page.noteId}`
            if (term && !match) return <div key={page.noteId} className="recall-find-context recall-find-parent"
              style={{ paddingInlineStart: Math.min(depth, 6) * 12 + 8 }}>
              <ThemeObjectNoteIcon size={17} strokeWidth={1.5} aria-hidden="true" /><span title={page.title}>{page.title}</span>
            </div>
            return <button type="button" key={page.noteId} id={id} data-note-id={page.noteId}
              data-find-active={find.activeChoice?.id === id}
              style={{ paddingInlineStart: Math.min(depth, 6) * 12 + 8 }} onClick={() => onOpen(page)}>
              <ThemeObjectNoteIcon size={17} strokeWidth={1.5} aria-hidden="true" />
              <span className="recall-directory-row-title"><strong title={page.title}><NotebookFindHighlight text={page.title} match={match?.kind === 'title' ? match : undefined} /></strong>
                {match?.kind === 'source' ? <small><NotebookFindHighlight text={match.value} match={match} /></small> :
                  details?.source ? <small>{details.source}</small> : null}
              </span>
              {details && (details.pathHint || !term && details.date) ? <span className="recall-directory-row-details">
                {details.pathHint ? <small className="recall-directory-path" title={details.pathHint}>{details.pathHint}</small> : null}
                {!term && details.date ? <time dateTime={details.date.dateTime} title={details.date.label} aria-label={details.date.label}>{details.date.compactLabel}</time> : null}
              </span> : null}
            </button>
          })}
        </div>
      </NotebookDirectoryContextMenu> : null}
      {!find.pageCount && !term ? <p className="notebook-no-results">{directoryUnconfirmed ? 'Directory coverage is unconfirmed.' : archived ? 'No archived pages.' : firstPage ? 'Notes captured from webpages also appear here.' : 'No active pages.'}</p> : null}
    </div>
  </section>
}

/** Creating a container is deliberate; the original metadata operation owns uncertain receipts. */
export function NotebookCreateDialog({ open, active, onClose, onCreated, onCreateIntent, restoreFocus }: { open: boolean; active: boolean; onClose(): void; onCreated(notebookId: string): void; onCreateIntent?(): void; restoreFocus?(): void }) {
  const ownerDocument = useWorkbenchDocument()
  const [name, setName] = useState('')
  const operation = useNotebookOperation()
  const input = useRef<HTMLInputElement>(null)
  function close() { if (operation.busy) return; if (!operation.pending) setName(''); onClose() }
  async function create() {
    if (operation.busy || !name.trim()) return
    if (operation.pending) { await operation.retry(); return }
    onCreateIntent?.()
    const notebookId = mintObjectId()
    await operation.run({ kind: 'create', notebookId, name: name.trim() }, () => { setName(''); onCreated(notebookId) })
  }
  return <Dialog.Root recoveryCloseDisabled={operation.busy} open={open} onOpenChange={value => { if (!value) close() }}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="dialog-scrim" />
      <Dialog.Content className="notebook-create-dialog dialog-surface" onOpenAutoFocus={event => { if (!operation.pending) { event.preventDefault(); input.current?.focus() } }} onCloseAutoFocus={event => {
        if (!active || restoreFocus) event.preventDefault()
        const stillInDialog = (event.target as Node | null)?.nodeType === 1 && (event.target as HTMLElement).contains(ownerDocument.activeElement)
        if (active && (stillInDialog || ownerDocument.activeElement === ownerDocument.body)) restoreFocus?.()
      }} onEscapeKeyDown={event => { if (operation.busy) event.preventDefault() }} onInteractOutside={event => { if (operation.busy) event.preventDefault() }}>
        <header><Dialog.Title>New notebook</Dialog.Title><IconButton type="button" aria-label="Close notebook creation" disabled={operation.busy} onClick={close}><ThemeActionCloseIcon size={15} /></IconButton></header>
        <Dialog.Description className="notebook-create-description">A home for related notes.</Dialog.Description>
        <form aria-label="Create notebook" onSubmit={event => { event.preventDefault(); void create() }}>
          <label>Name<TextInput ref={input} aria-label="New notebook name" placeholder="e.g. Reading notes" value={name} maxLength={160} disabled={operation.busy || Boolean(operation.pending)} onChange={event => setName(event.target.value)} /></label>
          {operation.issue ? <p role="status" className="notebook-create-issue">{operation.issue}</p> : null}
          <footer><Button type="button" disabled={operation.busy} onClick={close}>Cancel</Button><Button type="submit" variant="primary" disabled={operation.busy || !name.trim()}>{operation.busy ? 'Creating…' : operation.pending ? 'Retry creation' : 'Create notebook'}</Button></footer>
        </form>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
