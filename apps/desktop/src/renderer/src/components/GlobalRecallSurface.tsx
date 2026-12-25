import { useWorkbenchDocument } from '../lib/workbench-document'
import { KnowledgeSurfaceTitlebar, useKnowledgeWindowChrome } from './KnowledgeSurfaceWindow'
import { DEFAULT_NOTEBOOK_ID, DEFAULT_NOTEBOOK_NAME, notebookJournalCandidates, notebookPageArchiveRoot, type Notebook, type NotebookPage } from '@agentmux/core/notebook-catalog'
import { mintObjectId } from '@agentmux/core/object-id'
import { NoteFileLinkContext, type NoteFileLinkOpener } from '@agentmux/client-ui/components/NoteFileContext'
import { Button } from '@agentmux/client-ui/components/Button'
import { parseHttpLinkUrl } from '@agentmux/client-ui/link-url'
import { openDesktopNoteLink, resolveDesktopNoteFileLink } from '../lib/note-file-link'
import { openNoteAgentLauncher } from '../lib/note-agent-context'
import { RecallLocationReview } from './RecallLocationReview'
import type { AgentMuxSpaceCatalog, TopicKnowledgeSource } from '@agentmux/core/control'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { useNotebookFind } from './NotebookDirectoryFind'
import { NotebookHome, NotebookNavigation, NotebookCreateDialog, type DirectoryPosition } from './NotebookNavigation'
import type { NotebookDirectoryView } from './NotebookViews'
import { NotebookSelector } from './NotebookSelector'
import { ConfirmationDialog } from './ConfirmationDialog'
import { useNotebookOperation } from './NotebookOperation'
import { changeNotebook, refreshNotebookLibrary, recordNotebookChanges, retryNotebookRecoveries, useNotebookLibrary, type NoteNotebookContext } from '../lib/notebook-library'
import { openNotebookAttachment, openNotebookFile, openNotebookPage, prepareNotebookWorkface, resolveNotebookPageWorkface } from '../lib/recall-notebooks'
import { receiveRecallView, selectRecallDirectoryNotebook } from '../lib/recall-view-navigation'
import { createRecallDaily, DAILY_JOURNAL_CONFLICT, recallDailyPages, useRecallDailyAddress } from '../lib/recall-daily'
import { RecallTrajectory, type TrajectoryView } from './RecallTrajectory'
import { DailyRecallStream } from './DailyRecallStream'
import type { CanvasFileTarget } from './NoteCanvas'
import { spatialCatalog } from '../lib/space-agent-control'
import { useLauncherState } from '../lib/launcher-state'
import { scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { surveyInitialZoneSelection, surveySelectReference, type ResolvedSurveyZoneSelection } from '../lib/survey-workface'
import type { WorkbenchProjection, WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { useAppStore } from '../store'
import { WorkspaceWorkbench } from './WorkspaceWorkbench'
import { TopicKnowledgeCapture } from './TopicKnowledgeEditor'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import { SURVEY_SIDEBAR_DEFAULT_WIDTH, SURVEY_SIDEBAR_MIN_WIDTH, surveySidebarBounds } from '../lib/survey-sidebar-width'
import { clampSidebarResizeWidth, useSidebarResize } from '../hooks/useSidebarResize'
import { SidebarResizeHandle } from './SidebarResizeHandle'
import { isMacPlatform } from '../lib/host-platform'
import { api } from '../lib/api'
import { directoryIdentity } from '../../../shared/space-addresses'



const ThemeStatusUnknownIcon = semanticIconComponent('status.unknown')
const ThemeActionCreateIcon = semanticIconComponent('action.create')
const ThemeObjectNoteIcon = semanticIconComponent('object.note')
const NotebookIcon = semanticIconComponent('object.notebook')
const TimelineIcon = semanticIconComponent('object.history')
const DailyIcon = semanticIconComponent('control.date-open')
const RelationshipsIcon = semanticIconComponent('object.relationships')


/** Recall only presents the existing Notebook directory and original file owners. */
export const GlobalRecallSurface = memo(function GlobalRecallSurface({ windowAction, visible = true, observeWork = visible, catalog, projection, selection, viewTargets, onSelectReference }: {
  observeWork?: boolean
  windowAction?: import('react').ReactNode
  visible?: boolean; catalog: AgentMuxSpaceCatalog | null; projection: WorkbenchProjection | null; selection: ResolvedSurveyZoneSelection | null
  onSelectReference?: (reference: WorkbenchProjectionSelection) => void
  viewTargets?: Parameters<typeof WorkspaceWorkbench>[0]['viewTargets']
}) {
  const ownerDocument = useWorkbenchDocument()
  const windowChrome = useKnowledgeWindowChrome('recall')
  const nativeWindowControls = windowChrome?.nativeControls ?? (isMacPlatform() && ownerDocument === document)
  const library = useNotebookLibrary(state => state.state), libraryIssue = useNotebookLibrary(state => state.issue)
  const notebookId = useAppStore(state => state.recallNotebookId), noteId = useAppStore(state => state.recallNoteId)
  const restoring = useAppStore(state => state.loading)
  const config = useAppStore(state => state.config), recoveries = useAppStore(state => state.notebookRecoveries)
  const sidebarCollapsed = useAppStore(state => state.recallSidebarCollapsed), sidebarWidth = useAppStore(state => state.recallSidebarWidth)
  const setSidebarCollapsed = useAppStore(state => state.setRecallSidebarCollapsed), setSidebarWidth = useAppStore(state => state.setRecallSidebarWidth)
  const activeNotebook = notebookId ? library?.notebooks[notebookId] : undefined
  const notebooks = useMemo(() => Object.values(library?.notebooks ?? {}), [library]), pages = useMemo(() => Object.values(library?.pages ?? {}), [library])
  const notebookPages = useMemo(() => pages.filter(page => page.notebookId === notebookId), [pages, notebookId])
  const pageOpen = useRef(0)
  const [view, setView] = useState<'note' | 'directory' | 'daily' | 'trajectory'>('note')
  const [trajectory, setTrajectory] = useState<{ route: TrajectoryView; key: number }>({ route: {}, key: 0 })
  const [dailyJump, setDailyJump] = useState<{ noteId: string }>()
  const [directoryView, setDirectoryView] = useState<NotebookDirectoryView>('tree')
  const talkPending = useRef<{ noteId: string; notebookId: string; request: number } | null>(null), talkIntent = useRef(0)
  const [talkOpening, setTalkOpening] = useState<string | null>(null)
  const beginTalk = useCallback((page: NotebookPage) => {
    if (!active.current) return
    const notebook = useNotebookLibrary.getState().state?.notebooks[page.notebookId]
    if (!notebook) { setError('This Note’s original Notebook is unconfirmed. Its content is kept; refresh the directory and retry.'); return }
    const selectedReference = useAppStore.getState().recallZoneSelection?.active
    const request = ++talkIntent.current
    talkPending.current = { noteId: page.noteId, notebookId: page.notebookId, request }; setTalkOpening(page.noteId)
    setView('note'); intent.current += 1; pageOpen.current += 1
    useAppStore.getState().setRecallNotebook(page.notebookId, page.noteId); setError(null)
    const authorize = () => active.current && request === talkIntent.current &&
      useAppStore.getState().recallNoteId === page.noteId &&
      useAppStore.getState().recallNotebookId === page.notebookId
    void openNoteAgentLauncher({ page, notebook, selectedReference, authorize, onSelectReference })
      .catch(cause => { if (authorize()) setError(presentError(cause)) })
      .finally(() => { if (talkPending.current?.request === request) { talkPending.current = null; setTalkOpening(null) } })
  }, [onSelectReference])
  const [query, setQuery] = useState(''), [archived, setArchived] = useState(false)
  const today = useRecallDailyAddress(visible, ownerDocument)
  const todayCandidates = useMemo(() => library ? notebookJournalCandidates(library, today.day) : [], [library, today.day])
  const daily = todayCandidates.length === 1 ? todayCandidates[0] : undefined
  const dailyConflict = todayCandidates.length > 1
  const dailyPages = useMemo(() => recallDailyPages(library, today.day), [library, today.day])
  const dailyOpen = view === 'daily' && dailyPages.length > 0
  const trajectoryOpen = view === 'trajectory'
  const directoryOpen = !trajectoryOpen && !dailyOpen && (view !== 'note' || !selection)
  const browsing = directoryOpen || dailyOpen || trajectoryOpen
  const defaultEntry = useRef(false)
  const archiveRoot = noteId && library ? notebookPageArchiveRoot(library.pages, noteId)?.noteId : undefined
  useEffect(() => { setQuery(''); setArchived(false) }, [notebookId])
  useEffect(() => { if (noteId && library) setArchived(Boolean(archiveRoot)) }, [notebookId, noteId, archiveRoot])
  const [opening, setOpening] = useState(false), [error, setError] = useState<string | null>(null), [creationNotice, setCreationNotice] = useState<string | null>(null)
  const [dailyAttempt, setDailyAttempt] = useState<{ date: Date; noteId: string; phase: 'creating' | 'checking' | 'unconfirmed' | 'absent'; issue?: string } | null>(null)
  const [createOpen, setCreateOpen] = useState(false), [deleteOpen, setDeleteOpen] = useState(false)
  const notebookTrigger = useRef<HTMLButtonElement>(null)
  const [deleteTarget, setDeleteTarget] = useState<(Notebook & { pageCount: number }) | null>(null)
  const deletion = useNotebookOperation(), intent = useRef(0), createIntent = useRef(0), active = useRef(visible)
  active.current = visible
  useLayoutEffect(() => {
    intent.current += 1
    const pending = talkPending.current
    if (pending && (!visible || pending.noteId !== noteId || pending.notebookId !== notebookId)) {
      talkIntent.current += 1; talkPending.current = null; setTalkOpening(null)
    }
  }, [visible, notebookId, noteId, selection?.zoneId, selection?.active])
  const [recovering, setRecovering] = useState(false), [noteRecovery, setNoteRecovery] = useState(false)
  const pendingNote = useRef<{ zoneId: string; workspaceId: string; displayWorkspaceId: string; groupId: string; reference: WorkbenchProjectionSelection | null; notebook: NoteNotebookContext & { notebookId: string } } | null>(null)
  const [capture, setCapture] = useState<{ title: string; sources: TopicKnowledgeSource[]; noteIds: string[] } | null>(null)
  const sidebarId = useId()
  const surfaceRef = useRef<HTMLElement>(null), resizeHandle = useRef<HTMLDivElement>(null)
  const graphKeyboardOrigin = useRef<HTMLButtonElement | null>(null)
  useLayoutEffect(() => {
    const origin = graphKeyboardOrigin.current
    graphKeyboardOrigin.current = null
    if (!origin || !directoryOpen || directoryView !== 'graph') return
    const focused = origin.ownerDocument.activeElement
    if (focused === origin || focused === origin.ownerDocument.body) surfaceRef.current?.querySelector<HTMLButtonElement>('[data-surface-mode="graph"]')?.focus({ preventScroll: true })
  }, [directoryOpen, directoryView])
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const surface = surfaceRef.current; if (!observeWork || !surface) return
    const measure = () => { const next = surface.getBoundingClientRect().width; if (next) setWidth(next) }
    measure(); const observer = new ResizeObserver(measure); observer.observe(surface); return () => observer.disconnect()
  }, [observeWork])
  const normalBounds = surveySidebarBounds(width)
  const navigationStacked = !sidebarCollapsed && width > 0 && normalBounds.maxWidth < SURVEY_SIDEBAR_MIN_WIDTH
  const { minWidth, maxWidth } = navigationStacked ? { minWidth: width, maxWidth: width } : normalBounds
  const effectiveWidth = clampSidebarResizeWidth(sidebarWidth, minWidth, maxWidth)
  const draftWidth = useCallback((value: number) => {
    resizeHandle.current?.setAttribute('aria-valuenow', String(clampSidebarResizeWidth(value, minWidth, maxWidth)))
    surfaceRef.current?.style.setProperty('--survey-navigation-width', `${sidebarCollapsed ? 40 : clampSidebarResizeWidth(value, minWidth, maxWidth)}px`)
  }, [minWidth, maxWidth, sidebarCollapsed])
  const { containerRef, isResizing, onResizeStart, onResizeReset } = useSidebarResize<HTMLElement>({ isOpen: !sidebarCollapsed, resizable: visible && !sidebarCollapsed, defaultWidth: SURVEY_SIDEBAR_DEFAULT_WIDTH, width: sidebarWidth, setWidth: setSidebarWidth, deltaSign: 1, minWidth, maxWidth, onDraftWidthChange: draftWidth })
  const openDirectory = useCallback((notebook?: string | null, presentation?: NotebookDirectoryView) => {
    intent.current += 1; pageOpen.current += 1
    defaultEntry.current = true
    if (notebook !== undefined && notebook !== useAppStore.getState().recallNotebookId) {
      selectRecallDirectoryNotebook(notebook)
      setError(null)
    }
    if (presentation !== undefined) setDirectoryView(presentation)
    setView('directory')
  }, [])
  const openTrajectory = useCallback((route: TrajectoryView) => {
    intent.current += 1; pageOpen.current += 1
    defaultEntry.current = true
    setTrajectory({ route, key: intent.current }); setView('trajectory'); setError(null)
  }, [])
  useLayoutEffect(() => receiveRecallView(request => {
    if (request.kind === 'trajectory') openTrajectory({ settings: request.target })
    else if (request.kind === 'directory') openDirectory(request.notebookId)
    else { intent.current += 1; pageOpen.current += 1; setView('note'); setError(null) }
  }), [openDirectory, openTrajectory])
  function openGraph(event?: MouseEvent<HTMLButtonElement>) {
    const origin = event?.currentTarget
    graphKeyboardOrigin.current = event?.detail === 0 && origin?.ownerDocument.activeElement === origin ? origin ?? null : null
    openDirectory(undefined, 'graph')
  }
  function openDaily(noteId?: string) {
    intent.current += 1; pageOpen.current += 1; defaultEntry.current = true
    setDailyJump(noteId ? { noteId } : undefined); setView('daily'); setError(null)
  }
  const openAttachmentFromNotebook = useCallback(async (notebook: Notebook | undefined, resource: Parameters<NoteFileLinkOpener>[0], href: string) => {
    if (href.startsWith('amux://recall/')) return openDesktopNoteLink(resource, href)
    const url = parseHttpLinkUrl(href)
    if (url) { await api.ui.openExternal(url); return true }
    const target = resolveDesktopNoteFileLink(resource, href)
    if (!notebook) throw new Error('The original Notebook work surface is unconfirmed. Its attachment address is retained.')
    const request = ++intent.current, heldBook = useAppStore.getState().recallNotebookId
    const workface = await prepareNotebookWorkface(notebook, target.resource.workspaceId)
    const current = () => active.current && intent.current === request && useAppStore.getState().recallNotebookId === heldBook
    if (!current()) return false
    return openNotebookAttachment(target.resource, workface, reference => {
      if (!current()) return
      setView('note'); onSelectReference?.(reference)
    }, selection?.active, target.location)
  }, [onSelectReference, selection?.active])
  const dailyNotebook = library?.notebooks[DEFAULT_NOTEBOOK_ID]
  const dailySearchScope = useMemo(() => dailyOpen && dailyNotebook ? { name: dailyNotebook.name, pages: dailyPages.map(entry => entry.page) } : undefined, [dailyOpen, dailyNotebook, dailyPages])
  const openAttachment = useCallback<NoteFileLinkOpener>((resource, href) => openAttachmentFromNotebook(activeNotebook, resource, href), [activeNotebook, openAttachmentFromNotebook])
  const openDailyAttachment = useCallback<NoteFileLinkOpener>((resource, href) => openAttachmentFromNotebook(dailyNotebook, resource, href), [dailyNotebook, openAttachmentFromNotebook])
  const showPage = useCallback(async (page: NotebookPage, blockId?: string) => {
    setView('note')
    intent.current += 1
    // Selecting this Note changes the rendered projection. Only a new navigation
    // request supersedes the page read that made that selection.
    const request = ++pageOpen.current
    const current = () => active.current && pageOpen.current === request && useAppStore.getState().recallNoteId === page.noteId
    useAppStore.getState().setRecallNotebook(page.notebookId, page.noteId); setError(null)
    try {
      const original = resolveNotebookPageWorkface(page)
      await openNotebookPage(original, onSelectReference, selection?.active, blockId ? { noteId: page.noteId, blockId } : undefined, { isCurrent: current })
    } catch (cause) {
      if (current()) setError(presentError(cause))
    }
  }, [onSelectReference, selection?.active])
  useEffect(() => {
    // The first catalog read can complete during explicit Notebook creation.
    if (!visible || restoring || createOpen || !library || libraryIssue || defaultEntry.current) return
    const state = useAppStore.getState()
    if (state.recallNoteId || state.recallZoneSelection || selection || view !== 'note' ||
      (state.recallNotebookId && state.recallNotebookId !== DEFAULT_NOTEBOOK_ID)) {
      defaultEntry.current = true
      return
    }
    if (dailyPages.length) {
      defaultEntry.current = true
      setView('daily')
    }
    if (!state.recallNotebookId && library.notebooks[DEFAULT_NOTEBOOK_ID]) state.setRecallNotebook(DEFAULT_NOTEBOOK_ID)
  }, [visible, restoring, createOpen, library, libraryIssue, selection, view, dailyPages])
  async function createToday() {
    const request = ++intent.current
    const checking = dailyAttempt?.phase === 'unconfirmed'
    const target = checking ? { date: dailyAttempt.date, noteId: dailyAttempt.noteId } : { date: new Date(), noteId: mintObjectId() }
    setDailyAttempt({ ...target, phase: checking ? 'checking' : 'creating', ...(checking && dailyAttempt.issue ? { issue: dailyAttempt.issue } : {}) })
    try {
      const page = await createRecallDaily(target.date, checking ? 'check' : 'create', target.noteId)
      setDailyAttempt(page ? null : { ...target, phase: 'absent' })
      if (page && !dailyOpen && active.current && request === intent.current) await showPage(page)
    } catch (cause) {
      setDailyAttempt({ ...target, phase: 'unconfirmed', issue: presentError(cause) })
    }
  }
  async function showFile(file: CanvasFileTarget, blockId: string | undefined, signal: AbortSignal) {
    if (signal.aborted || !activeNotebook) return false
    const request = ++intent.current, notebook = activeNotebook
    const workface = await prepareNotebookWorkface(notebook, file.resource.workspaceId)
    if (signal.aborted || !active.current || request !== intent.current || useAppStore.getState().recallNotebookId !== notebook.notebookId) return false
    setError(null)
    const opened = await openNotebookFile({ ...file, workface }, onSelectReference, selection?.active, blockId ? { noteId: file.noteId, blockId } : undefined, undefined, signal)
    if (opened && active.current && useAppStore.getState().recallNotebookId === notebook.notebookId) setView('note')
    return opened
  }
  async function removeNotebook() {
    if (!deleteTarget) return
    const id = deleteTarget.notebookId
    await deletion.run({ kind: 'delete', notebookId: id }, () => {
      setDeleteOpen(false); setDeleteTarget(null); const state = useAppStore.getState()
      if (state.recallNotebookId === id) state.setRecallNotebook(DEFAULT_NOTEBOOK_ID, state.recallNoteId)
    })
  }
  async function createPage(parentNoteId: string | null = null, recover = false) {
    if (opening || (!activeNotebook && !recover)) return
    setView('note')
    const before = useAppStore.getState(); let held = before.recallZoneSelection
    setOpening(true); setError(null)
    try {
      let prepared = recover ? pendingNote.current : null
      if (!prepared) {
        const notebook = activeNotebook!
        const workspaceId = NOTES_WORKSPACE_ID
        const workspace = config?.workspaces.find(candidate => candidate.id === workspaceId)
        if (!workspace) throw new Error('The original Notes folder is unavailable. Its Notebook and existing pages are kept; reconnect it and retry.')
        const groupId = before.prepareWorkbenchLayout(workspace.id).activeGroupId
        const context = { notebookId: notebook.notebookId, parentNoteId }
        const face = notebook.workface && notebook.workface.workspaceId !== workspace.id
          ? { zoneId: (await before.createWorkbenchZone({ workspaceId: workspace.id, spaceIds: [] })).zone.zoneId, workspaceId: workspace.id }
          : await prepareNotebookWorkface(notebook, workspace.id, workface => { pendingNote.current = { ...workface, displayWorkspaceId: workspace.id, groupId, reference: null, notebook: context } })
        prepared = { ...face, displayWorkspaceId: workspace.id, groupId, reference: null, notebook: context }; pendingNote.current = prepared
      }
      if (recover && (!library?.notebooks[prepared.notebook.notebookId]?.workface || library.notebooks[prepared.notebook.notebookId]!.workface!.zoneId === prepared.zoneId)) await changeNotebook({ kind: 'bind', notebookId: prepared.notebook.notebookId, workface: { zoneId: prepared.zoneId, workspaceId: prepared.workspaceId } }, 'notebook-workface:' + prepared.notebook.notebookId + ':' + prepared.zoneId)
      if (!prepared.reference) {
        const id = before.openLauncher({ workspaceId: prepared.workspaceId, displayWorkspaceId: prepared.displayWorkspaceId, tabGroupId: prepared.groupId, zoneId: prepared.zoneId, reveal: false })
        const tab = id ? useAppStore.getState().tabs[id] : undefined
        if (!tab) throw new Error('The original page location is restoring. Recover this same page here.')
        prepared.reference = { displayWorkspaceId: prepared.displayWorkspaceId, groupId: prepared.groupId, tabId: tab.id, regionId: tab.layout.activeRegionId }
      }
      const { reference, zoneId } = prepared, current = useAppStore.getState()
      const topics = scratchTopicsForWorkspace(current.scratchTopicSnapshots, current.config?.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID)) ?? []
      let displayed = false
      const scope: WorkbenchProjection = { entity: { kind: 'zone', zoneId }, presentationId: 'recall-workbench', displayWorkspaceId: reference.displayWorkspaceId,
        catalog: spatialCatalog(current, topics), selection: [reference], onSelect(next) {
          const latest = useAppStore.getState()
          if (!active.current || latest.recallZoneSelection !== held || latest.recallNotebookId !== prepared!.notebook.notebookId) return
          const facts = spatialCatalog(latest, scratchTopicsForWorkspace(latest.scratchTopicSnapshots, latest.config?.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID)) ?? [])
          const original = held?.zoneId === zoneId ? held : surveyInitialZoneSelection(facts, zoneId, latest.layouts, latest.tabs, next.displayWorkspaceId)
          displayed = true; latest.setRecallZoneSelection(surveySelectReference(original, next)); onSelectReference?.(next)
        } }
      const launcherId = `region:${reference.regionId}`, retained = useLauncherState.getState().drafts[launcherId]?.noteCreation
      const receipt = recover && retained ? await (retained.status === 'error' ? current.retryCreatedNote(launcherId, scope) : current.revealCreatedNote(launcherId, scope))
        : await current.createNote(reference.groupId, { tabId: reference.tabId, regionId: reference.regionId }, '', scope, undefined, prepared.notebook)
      if (!receipt || receipt.status !== 'written' || !receipt.revealed || !displayed) {
        setNoteRecovery(true)
        throw new Error(receipt?.issue ?? (receipt?.status === 'written' ? 'The page is saved. Open this same page when ready; later navigation was kept.' : 'This page creation is unconfirmed. Recover this same page here.'))
      }
      useAppStore.getState().setRecallNotebook(prepared.notebook.notebookId, receipt.noteId)
      pendingNote.current = receipt.notebookIssue ? prepared : null; setNoteRecovery(Boolean(receipt.notebookIssue)); setCreationNotice(receipt.notebookIssue ?? null)
    } catch (cause) { if (pendingNote.current) setNoteRecovery(true); setError(`Page could not open: ${presentError(cause)}`) }
    finally { setOpening(false) }
  }
  const position = useRef<DirectoryPosition | null>(null)
  const find = useNotebookFind({ pages: notebookPages, notebookId, notebookName: activeNotebook?.name, archived, query, onQuery: setQuery,
    onOpen: showPage, savedScope: dailySearchScope, directoryUnconfirmed: Boolean(libraryIssue), inDirectory: directoryOpen,
    active: observeWork && (directoryOpen || !sidebarCollapsed) })
  const openDeletion = deletion.pending && deleteTarget ? () => setDeleteOpen(true)
    : activeNotebook && activeNotebook.notebookId !== DEFAULT_NOTEBOOK_ID ? () => {
      setDeleteTarget({ ...activeNotebook, pageCount: notebookPages.length })
      setDeleteOpen(true)
    } : undefined
  const dailyPhase = dailyAttempt?.phase
  const dailyBusy = dailyPhase === 'creating' || dailyPhase === 'checking'
  const dailyButton = dailyPhase === 'creating' ? 'Creating today’s Daily…' : dailyPhase === 'checking'
    ? 'Checking this Daily…' : dailyPhase === 'unconfirmed' ? 'Check this Daily' : 'Create today’s Daily'
  const createDailyAction = !dailyConflict && ((!daily && !libraryIssue) || dailyAttempt && dailyPhase !== 'absent') ? (
    <div className={dailyAttempt?.issue ? 'survey-error' : 'recall-daily-action'}>
      {dailyAttempt?.issue ? <span role="status">{dailyAttempt.issue}</span> : null}
      {dailyPhase === 'absent' ? <p role="status">The original Daily is absent. You can create today’s Daily.</p> : null}
      <Button disabled={dailyBusy} onClick={() => void createToday()}>{dailyButton}</Button>
    </div>
  ) : null
  const returnToNote = browsing && selection && noteId ? <button type="button" className="recall-return-note" onClick={() => setView('note')}><ThemeObjectNoteIcon size={14} /><span>Return to note</span><small title={library?.pages[noteId]?.title}>{library?.pages[noteId]?.title}</small></button> : null
  return <section ref={surfaceRef} data-knowledge-surface="recall" data-recall-view={trajectoryOpen ? 'trajectory' : dailyOpen ? 'daily' : directoryOpen ? 'directory' : 'note'} className="global-recall-surface" aria-label="Recall" hidden={!visible} inert={!visible} aria-hidden={!visible} data-sidebar-collapsed={sidebarCollapsed} data-navigation-stacked={navigationStacked} data-native-window-controls={nativeWindowControls} data-windowed={windowChrome ? '' : undefined} style={{ '--survey-navigation-width': `${sidebarCollapsed ? 40 : effectiveWidth}px` } as CSSProperties}>
    <NotebookCreateDialog active={visible} open={visible && createOpen} onClose={() => setCreateOpen(false)} restoreFocus={() => notebookTrigger.current?.focus()} onCreateIntent={() => { createIntent.current = intent.current }} onCreated={id => { setCreateOpen(false); if (active.current && intent.current === createIntent.current) openDirectory(id) }} />
    <ConfirmationDialog open={visible && deleteOpen} title="Delete notebook?" subject={deleteTarget?.name ?? ''} description={deleteTarget?.pageCount ? `${deleteTarget.pageCount} ${deleteTarget.pageCount === 1 ? 'page will' : 'pages will'} move to 随手记. Contents, page hierarchy and archived status stay intact.` : 'This empty notebook will be removed.'} confirmLabel={deletion.pending ? 'Retry deletion' : 'Delete notebook'} busy={deletion.busy} onCancel={() => setDeleteOpen(false)} onConfirm={() => void removeNotebook()} feedback={deletion.issue ? <p className="notebook-create-issue" role="status">{deletion.issue}</p> : null} />
    <nav id={sidebarId} ref={containerRef} className={`survey-navigation${isResizing ? ' survey-tabs--resizing' : ''}`} aria-label="Recall navigation" data-collapsed={sidebarCollapsed}>
      <KnowledgeSurfaceTitlebar surface="recall" chrome={windowChrome} collapsed={sidebarCollapsed} windowAction={windowAction}
        onToggle={() => setSidebarCollapsed(!sidebarCollapsed)} />
      {deletion.issue && !deleteOpen ? <div className="notebook-change-issue" role="status">{!sidebarCollapsed ? <span>Deletion of “{deleteTarget?.name}” is unconfirmed. {deletion.issue}</span> : null}<button className="note-text-button" aria-label="Check notebook deletion" onClick={() => setDeleteOpen(true)}>{sidebarCollapsed ? <ThemeStatusUnknownIcon size={15} /> : 'Check deletion'}</button></div> : null}
      <aside className="survey-tabs" aria-label="Recall items" hidden={sidebarCollapsed} inert={sidebarCollapsed}>
        <NotebookSelector active={visible && !sidebarCollapsed} triggerRef={notebookTrigger} notebooks={notebooks} selectedId={notebookId}
          onSelect={openDirectory} pending={opening} onCreate={() => setCreateOpen(true)}
          onCollect={book => setCapture({ title: book.name, sources: [{ kind: 'notebook', notebookId: book.notebookId }], noteIds: notebookPages.map(page => page.noteId) })}
          onOpenDeletion={openDeletion}
          pendingDeletion={deletion.pending ? deleteTarget?.name : undefined} />
        <div className="survey-page-list" data-notebook-view={Boolean(activeNotebook)}>
          <NotebookNavigation find={find} notebooks={notebooks} pages={notebookPages} selectedId={notebookId} selectedNoteId={browsing ? null : noteId}
            onSelect={openDirectory} directoryOpen={directoryOpen} directoryActive={directoryOpen} directoryUnconfirmed={Boolean(libraryIssue)}
            savedScope={dailySearchScope} active={observeWork && !sidebarCollapsed} onOpenGraph={directoryOpen ? undefined : openGraph}
            onOpen={(page, blockId) => void showPage(page, blockId)} onTalk={beginTalk} query={query} onQuery={setQuery}
            onCreateChild={page => { setQuery(''); void createPage(page.noteId) }} onCreate={() => void createPage()} pending={opening}
            actions={<>{dailyPages.length ? <button type="button" className="recall-daily-tab recall-directory-home" title={`Daily in ${dailyNotebook?.name ?? DEFAULT_NOTEBOOK_NAME}`}
              aria-current={dailyOpen ? 'page' : undefined} onClick={() => openDaily()}><DailyIcon size={15} /> Daily</button> : null}
              <button type="button" className="recall-trajectory-tab recall-directory-home" title="Personal timeline" aria-label="Personal timeline"
                aria-current={trajectoryOpen ? 'page' : undefined} onClick={() => openTrajectory({})}><TimelineIcon size={15} /> Timeline</button></>}
            archived={archived} onArchivedChange={value => { setArchived(value); setQuery('') }} />
        </div>
      </aside>
      {sidebarCollapsed ? <div className="survey-item-actions">
        {dailyPages.length > 0 ? <button type="button" className="survey-icon-button recall-daily-tab" aria-label="Daily" title="Daily" aria-current={dailyOpen ? 'page' : undefined} onClick={() => openDaily()}><DailyIcon size={15} /></button> : null}
        <button type="button" className="survey-icon-button recall-trajectory-tab" aria-label="Personal timeline" title="Personal timeline"
          aria-current={trajectoryOpen ? 'page' : undefined} onClick={() => openTrajectory({})}><TimelineIcon size={15} /></button>
        {activeNotebook ? <><button type="button" className="survey-icon-button" aria-label="Show notebook directory" title={activeNotebook.name} aria-current={directoryOpen ? 'page' : undefined} onClick={() => openDirectory()}><NotebookIcon size={14} /></button>
          {!directoryOpen ? <button type="button" className="survey-icon-button recall-collapsed-graph" aria-label="Notebook graph" title="Notebook graph" onClick={openGraph}><RelationshipsIcon size={15} /></button> : null}</> : null}
      </div> : null}
      <SidebarResizeHandle ref={resizeHandle} className="survey-width-handle" aria-controls={sidebarId}
        aria-label="Resize Recall items" title="Drag to resize Recall items · Double-click or Enter to reset"
        hidden={sidebarCollapsed || navigationStacked} minWidth={minWidth} maxWidth={maxWidth} width={effectiveWidth} resizing={isResizing}
        onWidthChange={setSidebarWidth} onResizeStart={onResizeStart} onResizeReset={onResizeReset} />
    </nav>
    <div className="survey-content"><div className="survey-page-content">
      {error ? <p className="survey-error" role="alert">{error}</p> : null}
      {noteRecovery ? <p className="survey-relation-notice" role="status">The original page and target are kept. <button className="note-text-button" disabled={opening} onClick={() => void createPage(null, true)}>Recover same note</button></p> : null}
      {creationNotice ? <p className="survey-relation-notice" role="status">{creationNotice}</p> : null}
      {recoveries.length ? <p className="survey-history-recovery" role="status"><span>History update pending. Your notes are saved.</span><button disabled={recovering} onClick={() => { setRecovering(true); void retryNotebookRecoveries().catch(cause => setError(presentError(cause))).finally(() => setRecovering(false)) }}>Retry history</button></p> : null}
      {libraryIssue ? <p className="survey-relation-notice" role="status">Notebook directory is unconfirmed. Original pages are kept. <button onClick={() => void refreshNotebookLibrary().catch(() => {})}>Refresh</button><details><summary>Details</summary>{libraryIssue}</details></p> : null}
      {talkOpening !== null && talkOpening === noteId ? <p className="survey-relation-notice" role="status">Opening this Note’s discussion Launcher…</p> : null}
      {!trajectoryOpen && dailyConflict && (dailyOpen || notebookId === DEFAULT_NOTEBOOK_ID && !noteId) ? <p className="survey-relation-notice" role="status">{DAILY_JOURNAL_CONFLICT}</p> : null}
      {!trajectoryOpen && (dailyOpen ? (dailyPages[0]?.date === today.day && dailyAttempt ? createDailyAction : null)
        : (notebookId === DEFAULT_NOTEBOOK_ID && !noteId && !selection && !archived ? createDailyAction : null))}
      <div className="recall-preserved-workbench" hidden={browsing || !selection} inert={browsing || !selection}>
      {selection ? projection ? <WorkspaceWorkbench workspaceId={projection.displayWorkspaceId} projection={projection} viewOwnership="projection" viewTargets={viewTargets} onCreateTab={() => void createPage()} leadingChrome={nativeWindowControls ? <span className="survey-window-controls-inset" aria-hidden="true" /> : undefined} visible={visible && !browsing} /> : <div className="workbench-zone-state" role="status"><h2>The original page is kept</h2><p>Its work surface is still restoring. Reopen this same page from its Notebook.</p><button className="note-text-button" onClick={() => noteId && library?.pages[noteId] ? void showPage(library.pages[noteId]!) : openDirectory(notebookId)}>Reopen page</button></div>
        : null}</div>
      {visible && trajectoryOpen && <RecallTrajectory key={trajectory.key} route={trajectory.route} pages={dailyPages} openDaily={openDaily} returnToNote={returnToNote} />}
      <NoteFileLinkContext.Provider value={openDailyAttachment}><DailyRecallStream active={visible && dailyOpen} today={today.day} pages={dailyPages}
        jump={dailyJump} onTimeline={day => openTrajectory({ day })}
        notebookName={dailyNotebook?.name ?? DEFAULT_NOTEBOOK_NAME} onOpenNotebook={() => openDirectory(DEFAULT_NOTEBOOK_ID)} returnToNote={dailyOpen ? returnToNote : null}
        todayAction={createDailyAction ?? (daily ? <p className="recall-daily-status">Today’s Daily is outside this journal. It remains in its Notebook.</p> : null)}
        onOpenPage={showPage} /></NoteFileLinkContext.Provider>
      {directoryOpen ? activeNotebook ? <NoteFileLinkContext.Provider value={openAttachment}><NotebookHome find={find} position={position} active={visible} view={directoryView} onViewChange={presentation => openDirectory(notebookId, presentation)} returnToNote={returnToNote} directoryUnconfirmed={Boolean(libraryIssue)} query={query} onQuery={sidebarCollapsed ? setQuery : undefined} navigationVisible={!sidebarCollapsed} archived={archived} onArchivedChange={sidebarCollapsed ? value => { setArchived(value); setQuery('') } : undefined} notebook={activeNotebook} pages={notebookPages} pending={opening} onCreate={() => void createPage()} onOpen={(page, blockId) => void showPage(page, blockId)} onOpenFile={showFile} onTalk={beginTalk} /></NoteFileLinkContext.Provider>
          : <div className="recall-directory-state" role="status"><NotebookIcon size={24} strokeWidth={1.4} /><h2>{notebookId ? 'Your Notebook selection is kept' : 'Loading your Notebook'}</h2><p>{notebookId ? 'This Notebook is not confirmed in the current directory. Refresh or choose another Notebook above; original pages and work remain available.' : 'Your pages will appear when the directory is confirmed.'}</p><button className="note-text-button" onClick={() => void refreshNotebookLibrary().catch(() => {})}>Refresh notebooks</button>{returnToNote}</div> : null}
      {visible && directoryOpen && library ? <footer className="recall-directory-footer"><RecallLocationReview /></footer> : null}
    </div></div>
    <TopicKnowledgeCapture target={capture} onClose={() => setCapture(null)} onSaved={(entry, noteIds = []) => {
      if (!noteIds.length) return
      void (async () => { const result = await api.topics.call('topic.inspect', { topicId: entry.topicId }); if (!result.topic || result.topic.readError) throw new Error('Knowledge was saved. Its Topic identity is unconfirmed; Note history is kept.'); const topic = result.topic; await recordNotebookChanges(noteIds.map(noteId => ({ kind: 'organize' as const, noteId, topic: { topicId: topic.topicId, spaceId: directoryIdentity(topic.hostId, topic.directoryPath) } })), `topic-knowledge:${entry.entryId}`) })().catch(cause => setError(presentError(cause)))
    }} />
  </section>
})
