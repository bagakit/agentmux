import { copyRecallLink } from '../lib/recall-object-links'
import { presentKnowledgeSurface, sameKnowledgeSelections } from '../lib/knowledge-surface-navigation'
import { requestRecallView } from '../lib/recall-view-navigation'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { TextInput } from '@agentmux/client-ui/input'
import * as Menu from './DropdownMenu'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { notebookFingerprint, notebookPageArchiveRoot, type NotebookActor, type NotebookPage } from '@agentmux/core/notebook-catalog'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { useNotebookLibrary } from '../lib/notebook-library'
import { notebookDescendants, notebookPageRows } from '../lib/notebook-page-tree'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useAppStore } from '../store'
import type { SurveyBrowserPreparation } from '../lib/survey-browser-creation'
import { spatialSources } from '../../../shared/space-addresses'
import { NotebookOperationIssue, useNotebookOperation } from './NotebookOperation'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { api } from '../lib/api'
import { NoteParticipantList, NoteParticipantStack, type NoteSavedEditors } from './NoteParticipants'

const ThemeNavigationDisclosureIcon = semanticIconComponent('navigation.disclosure')
const ThemeActionMoveToFolderIcon = semanticIconComponent('action.move-to-folder')
const ThemeObjectLinkIcon = semanticIconComponent('object.link')
const ThemeObjectHistoryIcon = semanticIconComponent('object.history')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeObjectTeamIcon = semanticIconComponent('object.team')
const ThemeActionRestoreIcon = semanticIconComponent('action.restore')
const ThemeActionArchiveIcon = semanticIconComponent('action.archive')
const ThemeActionSaveIcon = semanticIconComponent('action.save')
const ThemeActionOpenExternalIcon = semanticIconComponent('action.open-external')
const ThemeObjectBookmarkIcon = semanticIconComponent('object.bookmark')


function FollowerSince({ at }: { at: number }) {
  const date = new Date(at)
  return Number.isFinite(date.getTime()) ? <time dateTime={date.toISOString()} title={date.toLocaleString()}>Following since {date.toLocaleDateString()}</time> : <span>Time unavailable</span>
}

export function NotebookPageDetails({ page, sourceTitle, sourceDirty = false, savedEditors, onCheckOriginal, authorToggle }: {
  page: NotebookPage
  sourceTitle?: string
  sourceDirty?: boolean
  authorToggle?: ReactNode
  savedEditors?: NoteSavedEditors
  onCheckOriginal?: () => void
}) {
  const sourceDocument = useWorkbenchDocument()
  const visible = useWorkbenchPresentationActive()
  const [menuOpen, setMenuOpen] = useState(false)
  useEffect(() => { if (!visible) setMenuOpen(false) }, [visible])
  useEffect(() => setMenuOpen(false), [page.noteId])
  const library = useNotebookLibrary(state => state.state), book = library?.notebooks[page.notebookId]
  const config = useAppStore(state => state.config), snapshots = useAppStore(state => state.scratchTopicSnapshots)
  const originalTitle = sourceTitle ?? page.title
  const operation = useNotebookOperation(), [title, setTitle] = useState(originalTitle), [editing, setEditing] = useState(false)
  const [panel, setPanel] = useState<'move' | 'sources' | 'history' | 'followers' | 'editors' | null>(null)
  const optionsTrigger = useRef<HTMLButtonElement>(null), participantTrigger = useRef<HTMLButtonElement | null>(null)
  const participantPanel = useRef<HTMLElement>(null)
  useEffect(() => { if (visible && (panel === 'editors' || panel === 'followers')) participantPanel.current?.focus({ preventScroll: true }) }, [panel, visible])
  const followOperation = useNotebookOperation()
  const [self, setSelf] = useState<NotebookActor | null>(null), [actorIssue, setActorIssue] = useState<string | null>(null)
  const followers = page.followers ?? []
  const editors = savedEditors?.editors ?? []
  const unknownEditors = savedEditors ? savedEditors.unknown : 'Saved block authors are not confirmed for this file and revision.'
  const following = self !== null && followers.some(f => f.actor.kind === self.kind && f.actor.id === self.id)
  async function refreshActor() {
    try { setSelf(await api.notebooks.actor()); setActorIssue(null) }
    catch (error) { setSelf(null); setActorIssue(presentError(error)) }
  }
  useEffect(() => {
    if (!visible) return
    let active = true
    void api.notebooks.actor().then(actor => { if (active) { setSelf(actor); setActorIssue(null) } }, error => { if (active) { setSelf(null); setActorIssue(presentError(error)) } })
    return () => { active = false }
  }, [visible])
  const [destination, setDestination] = useState(page.notebookId), [parentId, setParentId] = useState(page.parentNoteId ?? '')
  const [sourceIssue, setSourceIssue] = useState<string | null>(null)
  const cancelTitle = useRef(false)
  const sourceCreation = useRef<{ sourceId: string; prepared: SurveyBrowserPreparation | null } | null>(null)
  useEffect(() => { if (!editing && !operation.busy && !operation.issue) setTitle(originalTitle) }, [originalTitle, editing, operation.busy, operation.issue])
  const moveRows = useMemo(() => {
    if (!visible || panel !== 'move') return []
    const pages = Object.values(library?.pages ?? {}), excluded = notebookDescendants(pages, page.noteId)
    return notebookPageRows(pages, destination).filter(row => !excluded.has(row.page.noteId))
  }, [visible, panel, library?.pages, page.noteId, destination])
  async function rename() {
    const value = title.trim(); if (!value) { setTitle(originalTitle); return }
    if (value === originalTitle) return
    await operation.run({ kind: 'rename-page', noteId: page.noteId, title: value })
  }
  async function move() {
    await operation.run({ kind: 'move', noteId: page.noteId, notebookId: destination, parentNoteId: parentId || null }, () => {
      const state = useAppStore.getState()
      if (state.recallNoteId === page.noteId) state.setRecallNotebook(destination, page.noteId)
      setPanel(null)
    })
  }
  async function openSource(source: NotebookPage['sources'][number]) {
    const before = useAppStore.getState()
    if (sourceCreation.current && sourceCreation.current.sourceId !== source.sourceId) { setSourceIssue('The previous source page is still opening. Retry that same source; your Note and links are kept.'); return }
    sourceCreation.current ??= { sourceId: source.sourceId, prepared: null }; setSourceIssue(null)
    try {
      const created = await before.createSurveyBrowser({ workspaceId: page.resource.workspaceId, url: source.url, preparation: sourceCreation.current.prepared,
        onPrepared(prepared) { sourceCreation.current = { sourceId: source.sourceId, prepared } } })
      sourceCreation.current = null
      const now = useAppStore.getState()
      if (now.mainSurface !== before.mainSurface || !sameKnowledgeSelections(before, now)) return
      now.setSurveyZoneSelection({ zoneId: created.zone.zoneId, selection: [created.reference], active: created.reference })
      void presentKnowledgeSurface('survey', now.setMainSurface, { inputPolicy: 'target', sourceDocument })
    } catch (error) { setSourceIssue(presentError(error)) }
  }
  const archiveRoot = library ? notebookPageArchiveRoot(library.pages, page.noteId) : undefined
  const restoreLabel = archiveRoot && archiveRoot.noteId !== page.noteId ? 'Restore parent page' : 'Restore page'
  const events = useMemo(() => {
    if (!visible || panel !== 'history') return []
    return library?.trail.filter(event => event.noteId === page.noteId).slice().reverse() ?? []
  }, [visible, panel, library?.trail, page.noteId])
  const topicNames = useMemo(() => {
    if (!visible || panel !== 'history') return new Map<string, string>()
    return new Map(spatialSources(config, scratchTopicsForWorkspace(snapshots,
      config?.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID)) ?? []).spaces.map(space => [space.spaceId, space.name]))
  }, [visible, panel, config, snapshots])
  const labels = { created: 'Created', moved: 'Moved', renamed: 'Renamed', 'source-added': 'Source added', organized: 'Added to Topic', relocated: 'File moved', archived: 'Archived', restored: 'Restored', followed: 'Followed', unfollowed: 'Unfollowed' }
  function openPanel(kind: 'move' | 'sources' | 'history') {
    if (kind === 'move') { setDestination(page.notebookId); setParentId(page.parentNoteId ?? '') }
    setPanel(kind)
  }
  function closePanel() {
    setPanel(null)
    const trigger = panel === 'followers' || panel === 'editors' ? participantTrigger.current : null
    if (visible) (trigger?.isConnected ? trigger : optionsTrigger.current)?.focus({ preventScroll: true })
  }
  function toggleRoster(kind: 'editors' | 'followers', trigger: HTMLButtonElement | null) {
    participantTrigger.current = trigger
    setPanel(panel === kind ? null : kind)
  }
  const editorSummary = <NoteParticipantStack group="Editors" participants={editors} unknown={unknownEditors} self={self}
    expanded={panel === 'editors'} onOpen={trigger => toggleRoster('editors', trigger)} />
  const panelHeading = (title: string) => <div className="notebook-page-panel-heading"><h3>{title}</h3><button type="button" className="note-text-button" aria-label={`Close ${title.toLowerCase()}`} onClick={closePanel}>Close</button></div>
  return <header className="notebook-page-heading" aria-label="Page details">
    <div className="notebook-page-topline"><button className="notebook-breadcrumb" title={book?.name ?? page.notebookId} onClick={() => {
      requestRecallView({ kind: 'directory', notebookId: page.notebookId })
      void presentKnowledgeSurface('recall', useAppStore.getState().setMainSurface, { inputPolicy: 'target', sourceDocument })
    }}><span>{book?.name ?? page.notebookId}</span><ThemeNavigationDisclosureIcon size={12} /></button>
    <div className="notebook-page-actions">
      {!editors.length ? editorSummary : null}
      {authorToggle}
      <button type="button" className="note-text-button notebook-follow-action" aria-label={following ? 'Unfollow page' : 'Follow page'} title={following ? 'Unfollow page' : 'Follow page'} aria-pressed={self === null ? undefined : following}
        disabled={followOperation.busy || Boolean(followOperation.issue)} onClick={() => void followOperation.run({ kind: following ? 'unfollow' : 'follow', noteId: page.noteId })}>
        <ThemeObjectBookmarkIcon size={13} /><span>{following ? 'Following' : 'Follow'}</span>
      </button>
      <Menu.Root modal={false} open={visible && menuOpen} onOpenChange={setMenuOpen}><Menu.Trigger asChild><button ref={optionsTrigger} type="button" className="note-text-button" aria-label="Page options" title="Page options">Page<ThemeNavigationDownIcon size={13} /></button></Menu.Trigger>
        <Menu.Portal><Menu.Content className="tab-context-menu" align="end" sideOffset={4} collisionPadding={8} onCloseAutoFocus={event => { if (!visible || participantPanel.current === sourceDocument.activeElement) event.preventDefault() }}>
          <Menu.Group aria-label="Page organization"><Menu.Item className="tab-context-menu__item" aria-label="Move page" onSelect={() => openPanel('move')}><ThemeActionMoveToFolderIcon size={14} /><span>Move page</span></Menu.Item></Menu.Group>
          <Menu.Separator className="tab-context-menu__separator" />
          <Menu.Group aria-label="Page information">
            <Menu.Item className="tab-context-menu__item" onSelect={() => void copyRecallLink(page.noteId, undefined, page.resource)}><ThemeObjectLinkIcon size={14} /><span>Copy Note link</span></Menu.Item>
            <Menu.Item className="tab-context-menu__item" aria-label="Page sources" onSelect={() => openPanel('sources')}><ThemeObjectLinkIcon size={14} /><span>Sources{page.sources.length ? ` · ${page.sources.length}` : ''}</span></Menu.Item>
            <Menu.Item className="tab-context-menu__item" aria-label="Page activity" onSelect={() => openPanel('history')}><ThemeObjectHistoryIcon size={14} /><span>Page activity</span></Menu.Item>
            {!followers.length ? <Menu.Item className="tab-context-menu__item" aria-label="Page followers" onSelect={() => toggleRoster('followers', optionsTrigger.current)}><ThemeObjectTeamIcon size={14} /><span>Followers</span></Menu.Item> : null}
          </Menu.Group>
          <Menu.Separator className="tab-context-menu__separator" />
          <Menu.Group aria-label="Page lifecycle">
          <Menu.Item className="tab-context-menu__item" disabled={operation.busy || Boolean(operation.issue)} title={archiveRoot?.title}
            onSelect={() => void operation.run({ kind: archiveRoot ? 'restore' : 'archive', noteId: archiveRoot?.noteId ?? page.noteId })}>
            {archiveRoot ? <ThemeActionRestoreIcon size={14} /> : <ThemeActionArchiveIcon size={14} />}<span>{archiveRoot ? restoreLabel : 'Archive page'}</span>
          </Menu.Item>
          </Menu.Group>
        </Menu.Content></Menu.Portal>
      </Menu.Root>
    </div></div>
    <TextInput className="notebook-page-title" aria-label="Page title" title={title} value={title} placeholder="Untitled note" disabled={operation.busy || Boolean(operation.issue)}
      onFocus={() => setEditing(true)} onChange={event => setTitle(event.target.value)} onBlur={() => { setEditing(false); if (cancelTitle.current) { cancelTitle.current = false; return } void rename() }}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } if (event.key === 'Escape') { cancelTitle.current = true; setTitle(originalTitle); event.currentTarget.blur() } }} />
    {editors.length || followers.length ? <div className="note-participants" aria-label="Note participants">
      {editors.length ? editorSummary : null}
      {followers.length ? <NoteParticipantStack group="Followers" participants={followers} self={self} expanded={panel === 'followers'} onOpen={trigger => toggleRoster('followers', trigger)} /> : null}
    </div> : null}
    {sourceTitle !== undefined && sourceTitle !== page.title ? <div className="notebook-change-issue" role="status">
      {sourceDirty ? <>Draft title differs from the page list. Page list title: {page.title}. This draft is not saved yet.</>
        : <>Saved file title differs from the page list. Page list title: {page.title}.</>}
      {onCheckOriginal ? <button type="button" className="note-text-button" onClick={onCheckOriginal}>Check original</button> : null}
    </div> : null}
    {archiveRoot ? <div className="notebook-archive-status" role="status"><ThemeActionArchiveIcon size={13} /><span>{archiveRoot.noteId === page.noteId ? 'Archived' : `Archived with ${archiveRoot.title}`}</span>
      <button type="button" className="note-text-button" title={archiveRoot.title} disabled={operation.busy || Boolean(operation.issue)} onClick={() => void operation.run({ kind: 'restore', noteId: archiveRoot.noteId })}><ThemeActionRestoreIcon size={13} />{restoreLabel}</button>
    </div> : null}
    <NotebookOperationIssue operation={operation} />
    <NotebookOperationIssue operation={followOperation} />
    {panel === 'editors' ? <section className="notebook-page-panel note-participants__panel" ref={participantPanel} aria-label="Note editors" tabIndex={-1} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePanel() } }}>
      {panelHeading('Editors')}
      <p>Creators and most recent editors of the saved blocks. This is not a complete edit history or a list of people currently viewing this page.</p>
      {sourceDirty ? <p>This draft is not saved yet. Editors shown here belong to the saved version.</p> : null}
      {unknownEditors ? <p role="status">{unknownEditors}</p> : null}
      <NoteParticipantList participants={editors.map(editor => ({ actor: editor.actor, detail: `Created ${editor.createdBlocks} · Last edited ${editor.lastEditedBlocks}` }))} self={self} />
      {onCheckOriginal ? <button type="button" className="note-text-button" onClick={onCheckOriginal}>Check saved authors</button> : null}
    </section> : null}
    {panel === 'followers' ? <section className="notebook-page-panel notebook-followers note-participants__panel" ref={participantPanel} aria-label="Note followers" tabIndex={-1} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePanel() } }}>
      {panelHeading('Followers')}
      {followers.length ? <NoteParticipantList participants={followers.map(follower => ({ actor: follower.actor, detail: <FollowerSince at={follower.followedAt} /> }))} self={self} /> : <p>No one is following this page yet.</p>}
      <p>Following is saved until you unfollow. It does not indicate who is viewing this page.</p>
      {self === null ? <div className="notebook-change-issue" role="status">Your follow state is unknown. {actorIssue ?? 'Confirming your identity.'}
        <div className="notebook-follow-recovery"><button type="button" className="note-text-button" onClick={() => void refreshActor()}>Refresh identity</button>
          <button type="button" className="note-text-button" disabled={followOperation.busy || Boolean(followOperation.issue)} onClick={() => void followOperation.run({ kind: 'unfollow', noteId: page.noteId })}>Unfollow myself</button></div>
      </div> : null}
    </section> : null}
    {panel === 'move' ? <form className="notebook-page-panel notebook-move" aria-label="Move Note page" onSubmit={event => { event.preventDefault(); void move() }}>
      {panelHeading('Move page')}
      <label>Notebook<select aria-label="Destination notebook" value={destination} disabled={operation.busy || Boolean(operation.issue)} onChange={event => { setDestination(event.target.value); setParentId('') }}>
        {Object.values(library?.notebooks ?? {}).map(book => <option key={book.notebookId} value={book.notebookId}>{book.name}</option>)}</select></label>
      <label>Under page<select aria-label="Parent page" value={parentId} disabled={operation.busy || Boolean(operation.issue)} onChange={event => setParentId(event.target.value)}><option value="">Notebook root</option>
        {moveRows.map(row => <option key={row.page.noteId} value={row.page.noteId}>{'　'.repeat(row.depth)}{row.page.title}</option>)}</select></label>
      <div><button className="note-text-button" type="submit" disabled={operation.busy || Boolean(operation.issue)}><ThemeActionSaveIcon size={13} />Move page</button><button className="note-text-button" type="button" onClick={() => setPanel(null)}>Cancel</button></div>
    </form> : null}
    {panel === 'sources' ? <section className="notebook-page-panel" aria-label="Saved web sources">
      {panelHeading('Page sources')}
      {page.sources.length ? page.sources.map(source => <button className="notebook-source" key={source.sourceId} onClick={() => void openSource(source)} aria-label={`Open source ${source.title || source.url}`}>
        <ThemeObjectLinkIcon size={14} /><span><strong>{source.title || source.url}</strong><small>{source.url}</small><small>{new Date(source.recordedAt).toLocaleString()}{source.operator ? ` · ${source.operator.kind} · ${source.operator.id}` : ''}</small></span><ThemeActionOpenExternalIcon size={13} /></button>) : <p>No webpage was attached to this note.</p>}
      {sourceIssue ? <p role="status">{sourceIssue} Retry the same source above.</p> : null}
    </section> : null}
    {panel === 'history' ? <section className="notebook-page-panel notebook-history" aria-label="Page activity">{panelHeading('Page activity')}{events.map(event => <div className="notebook-history-event" key={event.eventId}>
      <span className="notebook-history-dot" /><div><strong>{labels[event.action]}</strong><small>{new Date(event.at).toLocaleString()} · {event.actor.kind} · {event.actor.id}</small>
        {event.before && (event.before.notebookId !== event.after.notebookId || event.before.parentNoteId !== event.after.parentNoteId) ? <p>{event.before.notebookName ?? library?.notebooks[event.before.notebookId]?.name ?? event.before.notebookId} / {event.before.parentNoteId ? library?.pages[event.before.parentNoteId]?.title ?? event.before.parentNoteId : 'Root'} → {event.after.notebookName ?? library?.notebooks[event.after.notebookId]?.name ?? event.after.notebookId} / {event.after.parentNoteId ? library?.pages[event.after.parentNoteId]?.title ?? event.after.parentNoteId : 'Root'}</p> : null}
        {event.before && event.before.title !== event.after.title ? <p>{event.before.title} → {event.after.title}</p> : null}
        {event.before && notebookFingerprint(event.before.resource) !== notebookFingerprint(event.after.resource) ? <p>{event.before.resource.hostId} · {event.before.resource.path} → {event.after.resource.hostId} · {event.after.resource.path}</p> : null}
        {event.source ? <p>{event.source.url}</p> : null}{event.topic ? <p title={event.topic.spaceId}>{topicNames.get(event.topic.spaceId) ?? 'Recorded Topic'}</p> : null}
      </div></div>)}</section> : null}
  </header>
}
