import * as Dialog from '@agentmux/client-ui/components/Modal'
import { workspaceFileFormat } from '@agentmux/editor-extensions/catalog'
import { Button } from '@agentmux/client-ui/components/Button'
import { NoteRecoveryDrawer, NoteRecoverySummary, type NoteRecoverySection } from './NoteRecoveryDrawer'
import { WorkbenchPresentationContext, useWorkbenchBrowserPresentation } from '../lib/workbench-presentation'
import { RetainedDocumentDraftNotice, UnassignedFileDrafts, useNoteConversionObservation } from './RetainedDocumentDraftNotice'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { NoteViewToolbarContext } from '../lib/note-view-toolbar'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { createWorkspaceResourceSelector } from '../hooks/useWorkspaceResource'
import { fileViewActionLocation, fileViewHost, fileViewReadSource, revealFileInFileManager } from '../lib/file-view-path'
import { effectiveFileRegionMode } from '../lib/file-region-presentation'
import { FullPageLoadingSurface } from './FullPageLoadingSurface'
import { revealInFileManagerLabel } from '../lib/host-platform'
import { detectLanguage } from '../lib/language-detect'
import { FilePathLabel } from './FilePathLabel'
import { useNoteFileName } from '../lib/note-source-name'
import { useMonacoTheme } from '../hooks/useMonacoTheme'
import { documentKey, type FileWorkbenchSurface, fileDocumentKey, fileDocumentWorkspace } from '../lib/workbench-tabs'
import { originalSshFileProblem, useAppStore } from '../store'
import * as DropdownMenu from './HoverDropdownMenu'
import { EditorReleasedState } from './EditorReleasedState'
import { loadFileSourceEditor } from '../lib/file-surface-loading'
import type { FileEditorViewState } from './FileSourceEditor'
import { canFormatFile } from '@agentmux/editor-extensions/engines/format-support'
import { cancelFileRegionFormat, formatFileRegion, type FileFormatResult } from '../lib/file-formats/format-file-region'

const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeObjectFolderOpenIcon = semanticIconComponent('object.folder-open')
const ThemeObjectSourceCodeIcon = semanticIconComponent('object.source-code')
const ThemeActionPreviewIcon = semanticIconComponent('action.preview')
const ThemeActionSaveIcon = semanticIconComponent('action.save')
const ThemeActionMoreIcon = semanticIconComponent('action.more')
const ThemeActionWrapTextIcon = semanticIconComponent('action.wrap-text')
const ThemeStatusSelectedIcon = semanticIconComponent('status.selected')
const ThemeObjectMapIcon = semanticIconComponent('object.map')
const ThemeGitCompareIcon = semanticIconComponent('git.compare')
const ThemeStatusWarningIcon = semanticIconComponent('status.warning')
const ThemeStatusUnknownIcon = semanticIconComponent('status.unknown')


const FileSourceEditor = lazy(loadFileSourceEditor)
const GitDiffCanvas = lazy(async () => ({ default: (await import('../features/git/diff/GitDiffCanvas')).GitDiffCanvas }))

// The failure state of a file surface. It stays hookless so it can be exercised without a Monaco
// render context: the reveal action is the one output an unopenable file must still offer, and the
// only escape hatch that answers "is it actually still there?". Absent — not disabled — when reveal
// cannot work, because a button that is guaranteed to error is not an offer.
export function EditorUnavailableState({
  canReveal,
  onReveal,
  message,
  onRetry,
  onPreview,
  title,
  retryLabel = 'Retry'
}: {
  canReveal: boolean
  onReveal: () => void
  message?: string
  onRetry?: () => void
  onPreview?: () => void
  title?: string
  retryLabel?: string
}) {
  return (
    <section className="pane-state pane-state--error">
      <strong>{title ?? (message ? 'File could not be read' : 'File is no longer available')}</strong>
      <span>{message ?? 'Refresh the explorer and open it again.'}</span>
      {onRetry ? <button className="small-button" onClick={onRetry}><ThemeActionRefreshIcon size={13} /> {retryLabel}</button> : null}
      {onPreview ? <button className="small-button" onClick={onPreview}>Preview saved file</button> : null}
      {canReveal ? (
        <button className="small-button" onClick={onReveal}>
          <ThemeObjectFolderOpenIcon size={13} /> {revealInFileManagerLabel()}
        </button>
      ) : null}
    </section>
  )
}

export function EditorPane({
  tabId,
  surface,
  released = false,
  visible = true,
  preview,
  onTogglePreview,
  comparison,
  previewReadsSavedFile = false,
  extraActions
}: {
  tabId: string
  surface: FileWorkbenchSurface
  released?: boolean
  visible?: boolean
  preview?: ReactNode
  onTogglePreview?: () => void
  comparison?: { split: boolean; controls: ReactNode }
  previewReadsSavedFile?: boolean
  extraActions?: ReactNode
}) {
  const key = fileDocumentKey(surface)
  const previewLabel = previewReadsSavedFile ? 'Preview saved file' : 'Preview current content'
  const noteName = useNoteFileName(surface.workspaceId, surface.path)
  const note = workspaceFileFormat(surface.path).sourcePreview === 'note'
  const presentation = useWorkbenchBrowserPresentation()
  const frame = useRef<HTMLElement | null>(null)
  const [noteToolbar, setNoteToolbar] = useState<{ element: HTMLElement; documentKey: string } | null>(null)
  const noteToolbarRef = useCallback((element: HTMLDivElement | null) => setNoteToolbar(element ? { element, documentKey: key } : null), [key])
  const observation = useNoteConversionObservation(surface, note && visible && !released && presentation.active)
  const [drawer, setDrawer] = useState<{ key: string; section: NoteRecoverySection } | null>(null)
  const [expanded, setExpanded] = useState(false)
  const opener = useRef<{ element: HTMLElement; key: string } | null>(null)
  // Radix returns focus after unmount; that callback must see the current workface.
  const focusReturnKey = useRef<string | null>(null)
  focusReturnKey.current = visible && presentation.active && !released ? key : null
  const drawerOpen = note && visible && !released && drawer?.key === key
  function openActivity(section: NoteRecoverySection, element: HTMLElement) {
    opener.current = { element, key }
    setExpanded(false); setDrawer({ key, section })
  }
  useEffect(() => { setDrawer(null); setExpanded(false) }, [key])

  const document = useAppStore((state) => {
    return state.documents[key] ?? null
  })
  const keptCount = useAppStore(state => state.retainedDocumentDrafts[key]?.length ?? 0)
  const dirty = useAppStore((state) => {
    return Boolean(state.documents[key] && state.dirtyDocuments[key])
  })
  const issue = useAppStore((state) => {
    return state.documentIssues[key]
  })
  const sshProblem = useAppStore(state => originalSshFileProblem(state, fileDocumentWorkspace(surface), surface.path, { tabId, surface }))
  const hasSavedSshTarget = useAppStore(state => Boolean(state.sshFileTargets[key]))
  const saving = useAppStore((state) => {
    return Boolean(state.savingDocuments[key])
  })
  const save = useAppStore((state) => state.saveDocument)
  const reload = useAppStore((state) => state.reloadDocument)
  const refresh = useAppStore((state) => state.refreshDocument)
  const sourceFilesLocator = useAppStore(state => state.sourceFilesInputs.selections[surface.workspaceId]?.locator)
  const overwrite = useAppStore((state) => state.overwriteDocument)
  const source = useAppStore(state => fileViewReadSource(state, tabId, surface))
  const workspaceSelector = useMemo(() => createWorkspaceResourceSelector(surface.workspaceId), [surface.workspaceId])
  const workspace = useAppStore(workspaceSelector)
  const location = fileViewActionLocation(surface, source)
  const canReveal = !sshProblem && fileViewHost(location, workspace?.hostId) === 'local'
  const reportError = useAppStore((state) => state.reportError)
  const attachPersistedDocument = useAppStore((state) => state.attachPersistedFileDocument)
  // Word wrap is one global viewing preference (like a theme), not a document property: it is read
  // here and mapped to Monaco's enum through the single wordWrapOption seam, so the option is
  // controlled/reactive rather than a mount-time constant.
  const wordWrap = useAppStore((state) => state.editorWordWrap)
  const toggleWordWrap = useAppStore((state) => state.toggleEditorWordWrap)
  const minimap = useAppStore((state) => state.editorMinimap)
  const toggleMinimap = useAppStore((state) => state.toggleEditorMinimap)
  // Diff is a display MODE of this same file Region, not a separate surface kind: it carries no
  // identity beyond the file it compares, so it lives as per-Region ephemeral state keyed by regionId
  // (never persisted — a diff depends on git HEAD and is transient; reopening returns to edit).
  const regionMode = useAppStore((state) => effectiveFileRegionMode(state.editorRegionModes, surface.regionId, surface.path, issue?.kind === 'binary', Boolean(state.documents[key] && state.dirtyDocuments[key])))
  const previewing = regionMode === 'preview'
  const regionDiff = useAppStore((state) => Object.hasOwn(state.editorRegionDiffs, surface.regionId) ? state.editorRegionDiffs[surface.regionId] : undefined)
  const setRegionMode = useAppStore((state) => state.setEditorRegionMode)
  const reloadDiff = useAppStore((state) => state.reloadRegionDiff)
  const monacoTheme = useMonacoTheme()
  const conflict = issue?.kind === 'changed' || issue?.kind === 'deleted'
  const sourceViewState = useRef<FileEditorViewState | null>(null)
  const [sourceShown, setSourceShown] = useState<string | null>(null)
  const retainsSource = note || Boolean(comparison)
  useEffect(() => { if (retainsSource && visible && regionMode === 'edit') setSourceShown(key) }, [retainsSource, visible, regionMode, key])

  const [formatResult, setFormatResult] = useState<FileFormatResult | { status: 'formatting'; message: string } | null>(null)
  const formatRequest = useRef(0)
  useEffect(() => {
    setFormatResult(null)
    return () => { ++formatRequest.current; cancelFileRegionFormat(surface.regionId) }
  }, [surface.regionId, key, visible, regionMode])
  function formatDraft(): void {
    if (formatResult?.status === 'formatting') { cancelFileRegionFormat(surface.regionId); return }
    const request = ++formatRequest.current
    setFormatResult({ status: 'formatting', message: 'Formatting current draft…' })
    void formatFileRegion(surface.regionId).then(result => { if (formatRequest.current === request) setFormatResult(result) })
  }

  // A file Region restored from persistence arrives with no document behind it: the surface is only
  // {regionId,kind,workspaceId,path}, and every other way a file Region appears loads its document as
  // part of opening it. Without this the Tab is present and reports "unavailable" — which reads as a
  // broken file rather than an unloaded one. Asking for it here, from the very pane that would render
  // that state, is what makes a Region in a Workspace the user has not switched back to yet work too.
  //
  // Retained hidden tabs do not read content. The original surface stays durable and loads when shown.
  //
  // Guarded on `issue`, not just on `document`: a read that failed (the file was deleted while the app
  // was closed, or the read errored) records the reason and leaves `document` null, so without that
  // guard this would re-read a known-unreadable path on every dependency change. The user's route out
  // of that state is the Reveal action below, not a silent retry.
  useEffect(() => {
    if (document || issue || released || !visible) return
    void attachPersistedDocument(surface.workspaceId, surface.path, { tabId, surface })
  }, [document, issue, released, visible, attachPersistedDocument, tabId, surface])
  useEffect(() => {
    if (!visible || released || !sourceFilesLocator) return
    void refresh(fileDocumentWorkspace(surface), surface.path)
  }, [visible, released, sourceFilesLocator, refresh, surface.workspaceId, surface.path])

  if (released) return <EditorReleasedState />

  if (!document) {
    const available = !issue && !sshProblem ? <FullPageLoadingSurface scope="region" phase="loading" visible={visible} title="Loading file" detail={visible ? 'Reading file content' : 'File content loads when shown'}
      actions={previewReadsSavedFile && onTogglePreview ? <button className="small-button" onClick={onTogglePreview}>Preview saved file</button> : undefined} />
      : null
    const message = sshProblem?.message ?? (issue?.kind === 'read-error' ? issue.message : undefined)
    const body = available ?? (
      <EditorUnavailableState
        {...(!sshProblem && previewReadsSavedFile && onTogglePreview ? { onPreview: onTogglePreview } : {})}
        {...(message ? { message, onRetry: () => { void reload(tabId, surface.regionId) } } : {})}
        {...(sshProblem ? { title: 'SSH connection unconfirmed' } : {})}
        retryLabel={sshProblem?.code === 'WORKSPACE_FILE_HOST_UNCONFIRMED' ? 'Read current connection' : 'Retry'}
        canReveal={canReveal}
        onReveal={() => { if (location) void revealFileInFileManager(location, reportError) }}
      />
    )
    return surface.documentScope ? <section className="editor-pane"><header className="editor-header"><FilePathLabel path={surface.path} source={source} /></header>
      <UnassignedFileDrafts surface={surface} />{body}
    </section> : body
  }

  const pendingNote = document.noteEditing?.attempt, noteReceipt = document.noteEditing?.receipt
  const historyIssue = noteReceipt?.noteHistory?.status === 'unconfirmed' ? noteReceipt.noteHistory : null
  const titleIssue = noteReceipt?.noteTitleProjection?.status === 'unconfirmed' ? noteReceipt.noteTitleProjection : null
  const metadataIssues = [historyIssue && 'History unconfirmed', titleIssue && 'Page-list title unconfirmed',
    (document.noteProvenance?.status === 'unconfirmed' || document.noteWriteAttribution?.status === 'unconfirmed') && 'Authorship unconfirmed'].filter(Boolean)
  const recoveryNotices = <>
        {!previewing && document.noteEditing?.shareCleanupIssue ? <div className="editor-file-notice" role="status">{document.noteEditing.shareCleanupIssue.message}</div> : null}
        {document.noteProvenance?.status === 'unconfirmed' && document.noteWriteAttribution?.status !== 'unconfirmed' ? <div className="editor-file-notice" role="status">Block authorship is unconfirmed: {document.noteProvenance.reason} Your Note remains readable and editable. <button className="small-button" onClick={() => void refresh(fileDocumentWorkspace(surface), surface.path)}>Check original file</button></div> : null}
        {document.noteWriteAttribution?.status === 'unconfirmed' ? <div className="editor-file-notice" role="status">Block authorship from the last confirmed save is unconfirmed: {document.noteWriteAttribution.reason} Your Note remains editable; a later save with a confirmed author records its changed blocks.</div> : null}
        {pendingNote ? <div className="editor-file-notice" role="status"><span>{pendingNote.phase === 'written'
          ? pendingNote.canonical !== undefined && document.noteEditing?.input?.phase === 'conflict' ? 'The saved result is confirmed. Resolve the retained input before applying it to this draft.' : 'The Note was saved. Its canonical content still needs confirmation; your draft and original request are retained.'
          : pendingNote.phase === 'sending' ? 'Saving the original Note. Your later input stays in this draft.'
          : issue?.kind === 'write-unknown' ? issue.message : 'The original Note request is unconfirmed. Its operation and draft are retained; it will not be repeated automatically.'}</span>
          <button className="small-button" disabled={saving} onClick={() => void refresh(fileDocumentWorkspace(surface), surface.path)}>Check original request</button>
          {pendingNote.phase !== 'sending' ? <button className="small-button" disabled={saving} onClick={() => void useAppStore.getState().adoptNoteCurrentDocument(tabId, surface.regionId).catch(reportError)}>Use current file; keep draft</button> : null}
        </div> : null}
        {!pendingNote && historyIssue ? <div className="editor-file-notice" role="status">History from the last confirmed save is unconfirmed: {'reason' in historyIssue ? historyIssue.reason : 'The original event is not committed.'} Check its version history before another history action.</div> : null}
        {titleIssue ? <div className="editor-file-notice" role="status">Page-list title from the last confirmed save is unconfirmed: {titleIssue.message}</div> : null}
        {issue && !(issue.kind === 'write-unknown' && pendingNote) ? (
          <div className={`editor-file-notice editor-file-notice--${issue.kind}`} role="alert">
            <ThemeStatusWarningIcon size={13} />
            <span>
              {issue.kind === 'changed'
                ? issue.noteMerge?.observedIsDraft ? 'Newer changes overlap this input. Both drafts are preserved.' : 'File changed on disk. Your draft is preserved.'
                : issue.kind === 'deleted'
                  ? 'File was deleted on disk. Reload accepts the deletion; Overwrite recreates it.'
                  : issue.kind === 'read-error'
                    ? `Could not refresh the file (${issue.message}). The last buffer is preserved.`
                    : issue.kind === 'write-unknown' ? `Save outcome is not confirmed. Your draft is preserved. Check the saved file before saving again.${issue.checkMessage ? ' Check unavailable: ' + issue.checkMessage : ''}`
                      : issue.kind === 'write-error' ? `Save failed (${issue.message}). Your draft is still unsaved.`
                      : 'The file is binary. The existing text buffer is preserved.'}
              {issue.kind === 'changed' && issue.operationIssue ? ` ${issue.operationIssue.message}` : ''}
            </span>
          </div>
        ) : null}

  </>
  return (
    <NoteViewToolbarContext.Provider value={note && previewing && visible && !released && presentation.active && noteToolbar?.documentKey === key ? noteToolbar : null}>
    <Dialog.Root modal={false} open={drawerOpen} onOpenChange={open => { if (!open) { setDrawer(null); setExpanded(false) } }}>
    <section ref={frame}
      className={`editor-pane ${note ? 'note-document-frame' : ''} ${onTogglePreview || extraActions || comparison ? 'editor-pane--format' : ''}`}
      data-file-state={issue?.kind ?? (saving ? 'saving' : dirty ? 'dirty' : 'clean')}
    >
      <header className="editor-header">
        <FilePathLabel path={document.path} label={previewing ? noteName : undefined} source={surface.documentScope ? source : undefined} />
        <div className="editor-header__actions">
          {note ? <div className="note-view-controls" ref={noteToolbarRef} /> : null}
          {note ? <Button type="button" aria-label="Open versions and recovery" aria-description={metadataIssues.length ? metadataIssues.join(' · ') : undefined} aria-expanded={drawerOpen} title={metadataIssues.length ? metadataIssues.join(' · ') : undefined} onClick={event => drawerOpen ? setDrawer(null) : openActivity(metadataIssues.length ? 'drafts' : 'versions', event.currentTarget)}>History{keptCount ? ` · ${keptCount} kept` : ''}{metadataIssues.length ? <ThemeStatusUnknownIcon className="note-recovery-metadata" size={12} /> : null}</Button> : null}
          {onTogglePreview ? <button className="small-button" aria-pressed={previewing} aria-label={previewing ? 'Show source' : previewLabel} onClick={onTogglePreview} title={previewing ? 'Show source' : previewLabel}>{previewing ? <ThemeObjectSourceCodeIcon size={13} /> : <ThemeActionPreviewIcon size={13} />}<span className="editor-header__label">{previewing ? 'Source' : 'Preview'}</span></button> : null}
          {sshProblem ? <span className="editor-header__status">{dirty ? 'Unsaved changes' : 'Connection unconfirmed'}</span>
            : regionMode === 'diff' ? <button className="small-button" disabled={Boolean(regionDiff?.loading)} title="Reload diff" aria-label="Reload diff" onClick={() => void reloadDiff(surface.regionId, surface.workspaceId, surface.path)}><ThemeActionRefreshIcon size={13} /><span className="editor-header__label">{regionDiff?.loading ? 'Loading…' : 'Refresh'}</span></button>
            : conflict ? note ? <Button type="button" onClick={event => openActivity('drafts', event.currentTarget)}>Review changes</Button> : <button className="small-button small-button--warning" disabled={saving} title="Overwrite file with this draft" aria-label="Overwrite file with this draft" onClick={() => void overwrite(tabId, surface.regionId)}><ThemeActionSaveIcon size={13} /><span className="editor-header__label">{saving ? 'Overwriting…' : 'Overwrite'}</span></button>
              : issue?.kind === 'write-unknown' ? <button className="small-button" disabled={saving} title="Check saved file before retrying" aria-label="Check saved file" onClick={() => void reload(tabId, surface.regionId)}><ThemeActionRefreshIcon size={13} /><span className="editor-header__label">{saving ? 'Checking…' : 'Check saved file'}</span></button>
                : issue?.kind === 'read-error' ? <button className="small-button" disabled={saving} title="Retry reading file" aria-label="Retry reading file" onClick={() => void reload(tabId, surface.regionId)}><ThemeActionRefreshIcon size={13} /><span className="editor-header__label">Retry</span></button>
                : saving ? <span className="editor-header__status" role="status" aria-label="Saving file">Saving…</span>
                  : dirty ? <button className="small-button" title="Save file" aria-label="Save file" onClick={() => void save(tabId, surface.regionId)}><ThemeActionSaveIcon size={13} /><span className="editor-header__label">Save</span></button>
                    : <span className="editor-header__status" role="status" aria-label="File saved">Saved</span>}
          <DropdownMenu.Root><DropdownMenu.Trigger asChild><Button type="button" className="editor-header__more" aria-label="File options" title="File options"><ThemeActionMoreIcon size={14} /></Button></DropdownMenu.Trigger>
            <DropdownMenu.Portal><DropdownMenu.Content className="tab-context-menu file-options-menu" align="end" sideOffset={6} collisionPadding={8}>
              {regionMode === 'edit' && canFormatFile(document.path) ? <DropdownMenu.Item className="tab-context-menu__item" onSelect={formatDraft}><ThemeObjectSourceCodeIcon size={13} /><span>{formatResult?.status === 'formatting' ? 'Cancel formatting' : 'Format document'}</span></DropdownMenu.Item> : null}
              <DropdownMenu.CheckboxItem className="tab-context-menu__item" checked={wordWrap} onSelect={event => event.preventDefault()} onCheckedChange={() => toggleWordWrap()}><ThemeActionWrapTextIcon size={13} /><span>Word wrap</span><kbd>Alt+Z</kbd><DropdownMenu.ItemIndicator className="file-menu-check"><ThemeStatusSelectedIcon size={12} /></DropdownMenu.ItemIndicator></DropdownMenu.CheckboxItem>
              {regionMode === 'edit' ? <DropdownMenu.CheckboxItem className="tab-context-menu__item" checked={minimap} onSelect={event => event.preventDefault()} onCheckedChange={() => toggleMinimap()}><ThemeObjectMapIcon size={13} /><span>Minimap</span><DropdownMenu.ItemIndicator className="file-menu-check"><ThemeStatusSelectedIcon size={12} /></DropdownMenu.ItemIndicator></DropdownMenu.CheckboxItem> : null}
              <DropdownMenu.CheckboxItem className="tab-context-menu__item" checked={regionMode === 'diff'} onSelect={event => event.preventDefault()} onCheckedChange={value => void setRegionMode(surface.regionId, surface.workspaceId, surface.path, value === true ? 'diff' : 'edit')}><ThemeGitCompareIcon size={13} /><span>Diff against HEAD</span><DropdownMenu.ItemIndicator className="file-menu-check"><ThemeStatusSelectedIcon size={12} /></DropdownMenu.ItemIndicator></DropdownMenu.CheckboxItem>
              {conflict ? <DropdownMenu.Item className="tab-context-menu__item" disabled={saving} onSelect={() => void reload(tabId, surface.regionId)}><ThemeActionRefreshIcon size={13} />Reload from disk</DropdownMenu.Item> : null}
              {extraActions ? <><DropdownMenu.Separator className="tab-context-menu__separator" />{extraActions}</> : null}
            </DropdownMenu.Content></DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </header>
      <div className="editor-file-notices">
        {surface.documentScope ? <UnassignedFileDrafts surface={surface} /> : null}
        {comparison?.controls}
        {hasSavedSshTarget || sshProblem || workspace && document.manualObservation?.hostId === workspace.hostId && document.manualObservation.workspacePath === workspace.path
          ? <div className="editor-file-notice editor-file-notice--connection" role="status">
              <span>{sshProblem?.message ?? 'External file changes are not watched on this Host.'}</span>
              {sshProblem?.code !== 'WORKSPACE_FILE_HOST_UNCONFIRMED'
                ? <button className="small-button" onClick={() => void refresh(fileDocumentWorkspace(surface), surface.path)}>Check original file</button>
                : null}
            </div>
          : null}
        {formatResult?.message ? <div className="editor-file-notice" role={formatResult.status === 'failed' ? 'alert' : 'status'}>{formatResult.message}</div> : null}
        {note ? <NoteRecoverySummary surface={surface} observation={observation} onView={element => openActivity('drafts', element)} /> : <>{recoveryNotices}<RetainedDocumentDraftNotice tabId={tabId} surface={surface} /></>}
      </div>
      <div className="editor-workspace">
      <div className={comparison ? 'editor-canvas editor-canvas--markdown-comparison' : 'editor-canvas'} inert={drawerOpen && expanded}>
        <Suspense fallback={<FullPageLoadingSurface scope="region" phase="loading" visible={visible} title="Loading editor" detail="Preparing the editor" />}>
        {comparison ? <>
          <div className="file-markdown-comparison" data-split={comparison.split} hidden={regionMode === 'diff'} inert={regionMode === 'diff'}>
            <div className="file-markdown-comparison__pane" role="region" aria-label="Markdown source" hidden={regionMode !== 'edit'} inert={regionMode !== 'edit'}>
              {regionMode === 'edit' || sourceShown === key ? <FileSourceEditor key={key} tabId={tabId} surface={surface} visible={visible && regionMode === 'edit'} viewState={sourceViewState} /> : null}
            </div>
            <div className="file-markdown-comparison__pane" role="region" aria-label="Markdown preview" hidden={!previewing && !comparison.split} inert={!previewing && !comparison.split}>
              {preview}
            </div>
          </div>
          {regionMode === 'diff' ? <GitDiffCanvas diff={regionDiff} wordWrap={wordWrap} language={detectLanguage(document.path)} theme={monacoTheme} /> : null}
        </> : note ? <>
          <div className="note-document-projection" hidden={!previewing} inert={!previewing}>
            <WorkbenchPresentationContext.Provider value={{ ...presentation, active: presentation.active && visible && previewing }}>{preview}</WorkbenchPresentationContext.Provider>
          </div>
          <div className="note-document-projection" hidden={regionMode !== 'edit'} inert={regionMode !== 'edit'}>
            {regionMode === 'edit' || sourceShown === key ? <FileSourceEditor key={key} tabId={tabId} surface={surface} visible={visible && regionMode === 'edit'} viewState={sourceViewState} /> : null}
          </div>
          {regionMode === 'diff' ? <GitDiffCanvas diff={regionDiff} wordWrap={wordWrap} language={detectLanguage(document.path)} theme={monacoTheme} /> : null}
        </> : previewing ? preview : regionMode === 'diff' ? (
          <GitDiffCanvas diff={regionDiff} wordWrap={wordWrap} language={detectLanguage(document.path)} theme={monacoTheme} />
        ) : (
          <FileSourceEditor tabId={tabId} surface={surface} visible={visible} viewState={sourceViewState} />
        )}
        </Suspense>
      </div>
      {note ? <NoteRecoveryDrawer tabId={tabId} surface={surface} active={drawerOpen && presentation.active} section={drawer?.section ?? 'versions'}
        onSection={section => setDrawer({ key, section })} expanded={expanded} onExpand={() => setExpanded(value => !value)} observation={observation}
        onCloseAutoFocus={event => { event.preventDefault(); if (opener.current?.key === focusReturnKey.current && opener.current.element.isConnected && frame.current?.contains(opener.current.element)) opener.current.element.focus() }}>
        {recoveryNotices}
      </NoteRecoveryDrawer> : null}
      </div>
    </section>
    </Dialog.Root>
    </NoteViewToolbarContext.Provider>
  )
}
