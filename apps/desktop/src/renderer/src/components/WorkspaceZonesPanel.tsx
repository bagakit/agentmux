import { mintObjectId } from '@agentmux/core/object-id'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { memo, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { usePathDisplay } from '../hooks/usePathDisplay'
import { useWorkspaceZoneContext } from '../lib/workspace-zone-context'
import { useAppStore } from '../store'
import { summarizeRelatedPath } from '../lib/copy-path-display'
import { workspaceProjectId } from '../lib/workspace-projects'
import { SelectorListHeader, SelectorRow } from './SelectorList'
import { ProjectViewLinks } from './ProjectViewLinks'
import { useZoneWorktrees } from '../hooks/useZoneWorktrees'
import { directoryStatus, folderInventoryWorkspace, unrepresentedWorktrees, worktreeKind } from '../lib/zone-worktree-observation'
import { projectNavigationLabel, projectNavigationView } from '../lib/project-navigation'
import { ProjectTopicLifecycleDialog, type ProjectTopicLifecycleTarget } from './ProjectTopicLifecycleDialog'
import { ProjectTopicLifecycleMenu, type ProjectTopicLifecycleAction } from './ProjectTopicLifecycleMenu'

const FolderIcon = semanticIconComponent('object.folder')
const TopicIcon = semanticIconComponent('object.topic')
const WorktreeIcon = semanticIconComponent('object.repository')
const BranchIcon = semanticIconComponent('object.branch')
const UnknownIcon = semanticIconComponent('status.unknown')
const NextIcon = semanticIconComponent('navigation.forward')
const SelectedIcon = semanticIconComponent('status.selected')
const RefreshIcon = semanticIconComponent('action.refresh')
const KIND_LABELS = { directory: 'Folder', worktree: 'Worktree', home: 'Home', unknown: 'Unknown' } as const

export const WorkspaceZonesPanel = memo(function WorkspaceZonesPanel({ workspace, onManageWorktrees, visible = true, footer }: {
  workspace: WorkspaceRecord
  onManageWorktrees(): void
  visible?: boolean
  footer?: ReactNode
}) {
  const context = useWorkspaceZoneContext(workspace)
  const displayPath = usePathDisplay()
  const workspaces = useAppStore(state => state.config?.workspaces)
  const resources = useMemo(() => new Map(workspaces?.map(value => [value.id, value])), [workspaces])
  const inventoryWorkspace = useMemo(() => folderInventoryWorkspace(context.spaceId, workspaces), [context.spaceId, workspaces])
  const git = useZoneWorktrees(context.spaceId, inventoryWorkspace, visible)
  const worktrees = useMemo(() => new Map(git.snapshot?.kind === 'ready' ? git.snapshot.worktrees.flatMap(value => [value.path, ...value.aliases].map(path => [path, value] as const)) : []), [git.snapshot])
  const ready = git.snapshot?.kind === 'ready' ? git.snapshot : null
  const notHere = ready && !git.stale ? unrepresentedWorktrees(ready, context.zones, git.directories) : null
  const directories = useMemo(() => new Map(git.directories.map(value => [value.path, value])), [git.directories])
  const view = useAppStore(state => state.projectTopicViews[context.spaceId])
  const [editing, setEditing] = useState<{ spaceId: string; topicId: string; submitted?: boolean; source: typeof context.zones[number] } | null>(null)
  const [titleDraft, setTitleDraft] = useState('')
  const [pending, setPending] = useState(false)
  const [lifecycle, setLifecycle] = useState<{ target: ProjectTopicLifecycleTarget; action: ProjectTopicLifecycleAction } | null>(null)
  const source = context.zones.find(zone => zone.zoneId === context.selectedZoneId)
  // A newly registered Folder has no repoPath. Only the actual checkout (or its
  // confirmed alias) can supply a trial root, never a subdirectory of a repository.
  const checkout = ready && worktrees.get(ready.workspacePath)
  const observedRepoPath = ready && !git.stale && checkout && checkout.kind !== 'bare' &&
    worktrees.get(ready.repoPath) === checkout && context.resource?.id === inventoryWorkspace?.id &&
    source?.workspaceId === inventoryWorkspace?.id && source?.hostId === ready.hostId && source.directoryPath === ready.workspacePath
    ? ready.repoPath : null
  const navigationView = projectNavigationView(view, git.snapshot)
  const topics = navigationView === 'topics'
  const navigationLabel = projectNavigationLabel(navigationView, git.snapshot)
  // Keep the original directory usable as the starting point before the first Topic.
  const topicZones = useMemo(() => context.zones.filter(zone => zone.projectTopic), [context.zones])
  const duplicates = useMemo(() => {
    const numbers = new Map<string, number>(), repeated = new Map<string, number>()
    for (const zone of topicZones) {
      const name = zone.projectTopic!.title
      const index = (numbers.get(name) ?? 0) + 1
      numbers.set(name, index)
      if (index > 1) repeated.set(zone.zoneId, index)
    }
    return repeated
  }, [topicZones])
  const showingTopics = topics && topicZones.length > 0
  const rows = showingTopics ? topicZones : context.zones
  const editingHere = editing?.spaceId === context.spaceId && editing.source.zoneId === context.selectedZoneId
  const panel = useRef<HTMLElement>(null)
  const navigation = useRef(0)
  function chooseView(topics: boolean) {
    navigation.current++
    useAppStore.getState().setProjectTopicView(context.spaceId, topics)
  }
  useLayoutEffect(() => { navigation.current++ }, [visible, context.spaceId, context.selectedZoneId, view])
  const list = useRef<HTMLDivElement>(null)
  const selectedItem = useRef<HTMLDivElement>(null)
  const manualReading = useRef(false)
  const automaticScroll = useRef<number | null>(null)

  useLayoutEffect(() => { manualReading.current = false }, [context.selectedZoneId, visible])
  useLayoutEffect(() => {
    const container = list.current, item = selectedItem.current
    if (!visible || !container || !item) return
    const button = item.querySelector('button'), summary = item.querySelector('summary')
    const ensureVisible = () => {
      if (manualReading.current || !button) return
      const viewport = container.getBoundingClientRect(), top = button.getBoundingClientRect().top
      const bottom = (summary ?? button).getBoundingClientRect().bottom
      const delta = top < viewport.top ? top - viewport.top : bottom > viewport.bottom ? bottom - viewport.bottom : 0
      if (delta) {
        container.scrollTop += delta
        automaticScroll.current = container.scrollTop
      }
    }
    ensureVisible()
    const observer = new ResizeObserver(ensureVisible)
    observer.observe(container)
    observer.observe(item)
    return () => observer.disconnect()
  }, [visible, topics, context.selectedZoneId, context.zones, git.directoryObservation, git.directoryStale, git.snapshot, git.stale, git.issue, context.issue])

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return
    const rows = [...event.currentTarget.closest('.workspace-zones-list')!.querySelectorAll<HTMLButtonElement>('[data-zone-id]')]
    const index = rows.indexOf(event.currentTarget)
    const next = event.key === 'ArrowDown' ? Math.min(index + 1, rows.length - 1)
      : event.key === 'ArrowUp' ? Math.max(index - 1, 0)
        : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : null
    if (next === null) return
    event.preventDefault()
    rows[next]?.focus({ preventScroll: true })
    rows[next]?.scrollIntoView({ block: 'nearest' })
  }

  async function selectZone(zoneId: string): Promise<void> {
    try {
      const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: mintObjectId(),
        operation: 'focus', target: { kind: 'space', spaceId: context.spaceId, zoneId }, inputPolicy: 'preserve' })
      if (result.operation !== 'focus' || result.navigation.state === 'rejected' || result.navigation.state === 'unconfirmed') {
        const detail = result.operation === 'focus' ? result.issues.map(issue => `${issue.message} ${issue.recovery}`).join('\n') : ''
        useAppStore.getState().reportError(new Error(detail || 'Zone navigation is unconfirmed. The original workface is kept; inspect this Space and retry the exact Zone.'))
      }
    } catch (error) { useAppStore.getState().reportError(error) }
  }

  async function saveTopic() {
    if (pending || !editing || editing.submitted || !titleDraft.trim() || context.selectedZoneId !== editing.source.zoneId) return
    const original = useAppStore.getState()
    const intent = navigation.current
    setPending(true)
    try {
      const zoneId = await original.createProjectTopic(editing.spaceId, editing.source, titleDraft.trim(), editing.topicId)
      const current = useAppStore.getState()
      setEditing(null)
      setTitleDraft('')
      if (panel.current && navigation.current === intent && current.mainSurface === original.mainSurface && current.activeWorkspaceId === original.activeWorkspaceId &&
          current.workbenchSpaceSelection === original.workbenchSpaceSelection && list.current?.isConnected) {
        await selectZone(zoneId)
      }
    } catch (error) {
      setEditing({ ...editing, submitted: true })
      useAppStore.getState().reportError(error)
    }
    finally { setPending(false) }
  }

  if (!visible) return null
  return <section ref={panel} className="workspace-zones-panel" aria-label="Zones">
    <div className="project-zone-views" role="group" aria-label="Project views">
      <button type="button" aria-pressed={!topics} onClick={() => chooseView(false)}>{navigationView === 'directories' ? navigationLabel : 'Directories'}</button>
      <button type="button" aria-pressed={topics} onClick={() => chooseView(true)}>{navigationView === 'topics' ? navigationLabel : 'Topics'}</button>
      <button type="button" aria-label="New project Topic" disabled={pending} title="New project Topic" onClick={() => {
        if (!source?.directoryPath || !source.hostId || source.kind === 'home' || source.kind === 'unknown' || source.projectTopic) {
          useAppStore.getState().reportError(new Error('Select a saved project directory to start a Topic. Your current work is kept.'))
          return
        }
        if (editing && editing.source.zoneId !== source.zoneId) setTitleDraft('')
        setEditing({ spaceId: context.spaceId, source, topicId: mintObjectId() })
      }}>＋</button>
    </div>
    {source && !editingHere && <ProjectViewLinks key={JSON.stringify([context.spaceId, source.zoneId])}
      workspace={workspace} context={context} source={source} observedRepoPath={observedRepoPath} />}
    {editingHere && <form className="project-topic-create" aria-label="Create project Topic"
      onSubmit={event => { event.preventDefault(); void saveTopic() }}>
      <input autoFocus aria-label="Topic title" placeholder="Topic title" value={titleDraft} readOnly={pending || editing.submitted}
        onChange={event => setTitleDraft(event.target.value)} />
      <span>New tabs and drafts. File edits are shared in {editing.source.hostId} · {editing.source.directoryPath}</span>
      {editing.submitted && <span>Check Topics for {editing.topicId}. Use + only to start a new request.</span>}
      <div><button type="button" disabled={pending} onClick={() => { setEditing(null); setTitleDraft('') }}>{editing.submitted ? 'Close' : 'Cancel'}</button>
        <button type="submit" disabled={pending || editing.submitted || !titleDraft.trim()}>{pending ? 'Saving…' : 'Create'}</button></div>
    </form>}
    <SelectorListHeader title={showingTopics ? 'Project topics' : topicZones.length ? 'Saved views' : 'Working directories'} count={rows.length} actions={<button type="button" className="icon-button" aria-label="Refresh Zone Git metadata" title="Refresh directories and worktrees" aria-busy={git.loading} onClick={() => { void git.refresh() }}><RefreshIcon size={12} /></button>} />
    {!topics && <div className="workspace-zones-scope"><span>Saved in this Space</span><button type="button" className="workspace-zones-manage" aria-label="Manage worktrees"
      title="View all Git worktrees; viewing does not add working directories to this Space" onClick={() => onManageWorktrees()}>All worktrees{ready ? ` ${ready.worktrees.length}` : ''}<NextIcon size={12} aria-hidden="true" /></button>
      {ready && !git.stale && notHere !== null ? <span>{notHere} not in this Space</span> : null}
      {ready && git.stale ? <span>Last observed</span> : null}</div>}
    {context.issue ? context.files && !context.resource
      ? <details className="workspace-zones-notice">
        <summary>Files available. Use a repository working directory for Git.</summary>
        <p>{context.issue}</p>
      </details>
      : <details className="workspace-zones-notice workspace-zones-notice--issue"><summary>Selected directory is unconfirmed.</summary><p role="status">{context.issue}</p></details> : null}
    {git.issue || ready?.warnings.length ? <details className="workspace-zones-notice workspace-zones-notice--issue">
      <summary role="status">{git.issue ? `Git update unavailable.${ready ? ' Last observation is shown.' : ''}` : 'Some directory relationships are unconfirmed.'} Refresh to retry.</summary>
      <p>{[git.issue, ...ready?.warnings ?? []].filter(Boolean).join('\n')}</p>
    </details> : null}
    {topics && !editingHere && !topicZones.length && rows.length > 0 && <p className="workspace-zones-empty">Choose a directory, then use + to start a Topic.</p>}
    <div className="workspace-zones-list" role="group" aria-label="Zone working directories" ref={list}
      onWheel={() => { manualReading.current = true }} onTouchStart={() => { manualReading.current = true }}
      onKeyDownCapture={event => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) manualReading.current = true }}
      onScroll={() => { if (list.current?.scrollTop !== automaticScroll.current) manualReading.current = true; automaticScroll.current = null }}>
      {rows.map(zone => {
        const original = resources.get(zone.workspaceId)
        const resource = original?.hostId === zone.hostId && original.path === zone.directoryPath ? original : null
        const title = zone.projectTopic?.title ?? resource?.name ?? zone.directoryPath?.split(/[\\/]/).filter(Boolean).at(-1) ?? zone.workspaceId
        const path = zone.directoryPath && zone.hostId ? displayPath(zone.directoryPath, zone.hostId) : null
        const related = resource && resource.hostId === workspace.hostId && workspaceProjectId(resource) === workspaceProjectId(workspace)
        const projectTopic = zone.projectTopic
        const relative = path && related ? summarizeRelatedPath(zone.directoryPath!, workspace.repoPath ?? workspace.path, path) : path
        const pathLabel = zone.projectTopic && relative === '.' && resource ? resource.name : relative
        const selected = zone.zoneId === context.selectedZoneId
        const detail = path ? `${path} · ${zone.hostId}` : `Resource unknown · ${zone.workspaceId}`
        const observed = zone.kind !== 'unknown' && zone.hostId === git.snapshot?.hostId && zone.directoryPath ? worktrees.get(zone.directoryPath) : undefined
        const nonGit = zone.kind !== 'unknown' && git.snapshot?.kind === 'not-a-git-repository' && zone.hostId === git.snapshot.hostId && zone.directoryPath === git.snapshot.workspacePath
        const directory = zone.kind !== 'unknown' && zone.hostId === git.directoryObservation?.hostId && zone.directoryPath ? directories.get(zone.directoryPath) : undefined
        const presentUnlisted = directory?.kind === 'directory' && !git.directoryStale && ready && !git.stale && !ready.warnings.length && !observed
        const kind = zone.kind === 'home' || zone.kind === 'unknown' ? zone.kind : observed ? observed.kind === 'linked' ? 'worktree' : 'directory' : nonGit || presentUnlisted ? 'directory' : zone.kind
        const branch = observed ? observed.detached ? 'Detached HEAD' : observed.branch : null
        const gitState = observed || nonGit ? git.stale ? 'stale' : 'current' : 'unknown'
        const pathIssue = directoryStatus(directory)
        const kindLabel = zone.projectTopic ? zone.projectTopic.archived ? 'Archived Topic' : 'Topic' : kind === 'home' ? 'Home' : observed ? worktreeKind(observed) : zone.kind === 'directory' && selected && context.files?.rootPath && context.files.directoryPath === zone.directoryPath ? 'Subdirectory' : kind === 'worktree' ? 'Saved worktree' : KIND_LABELS[kind]
        const observation = gitState === 'stale' ? 'Last observed' : null
        const relationship = !observed && !nonGit && kind !== 'home' && kind !== 'unknown' && !pathIssue ? presentUnlisted ? 'Not listed as a worktree here' : 'Git relationship unconfirmed' : null
        const rowIssue = pathIssue ?? relationship ?? (zone.kind === 'unknown' ? 'Resource unconfirmed' : null)
        const KindIcon = kind === 'unknown' ? UnknownIcon : zone.projectTopic ? TopicIcon : kind === 'worktree' ? WorktreeIcon : FolderIcon
        return <div className="workspace-zone-item" key={zone.zoneId} ref={selected ? selectedItem : undefined}><div className="workspace-zone-entry-row"><button type="button" className="workspace-zone-entry" data-zone-id={zone.zoneId} data-zone-kind={kind} data-zone-git-state={gitState}
          aria-pressed={selected} title={[title, branch, detail, zone.zoneId, zone.issue, observation,
            observed || nonGit ? `Git observed: ${new Date(git.snapshot!.checkedAt).toLocaleString()}` : 'Current Git relationship is unconfirmed.',
            zone.kind === 'unknown' ? 'Restore the original Workspace or choose another Zone.' : 'Open the existing Zone workface.'].filter(Boolean).join('\n')}
          onKeyDown={moveFocus}
          onClick={() => { void selectZone(zone.zoneId) }}>
          <SelectorRow leading={<KindIcon size={14} aria-hidden="true" />} title={<><span className="workspace-zone-entry__name">{title}</span>
            {duplicates.has(zone.zoneId) ? <span>({duplicates.get(zone.zoneId)})</span> : null}
            {branch && branch !== title ? <span className="workspace-zone-entry__branch"><BranchIcon size={10} aria-hidden="true" />{branch}</span> : null}</>}
            subtitle={<><span className="workspace-zone-entry__kind">{kindLabel}</span>
              {pathLabel ? <><span aria-hidden="true">·</span><span className="workspace-zone-entry__path">{pathLabel}</span></> : null}
              {observation ? <span className="workspace-zone-entry__observation">{observation}</span> : null}
              {zone.hostId && zone.hostId !== 'local' ? <span className="workspace-zone-entry__host">{zone.hostId}</span> : null}</>}
            titleTooltip={[title, branch, zone.zoneId].filter(Boolean).join('\n')} subtitleTooltip={detail}
            trailing={selected ? <SelectedIcon size={12} aria-label="Selected Zone" /> : null} />
        </button>
          {projectTopic ? <ProjectTopicLifecycleMenu title={projectTopic.title}
            {...(projectTopic.archived === undefined ? {} : { archived: projectTopic.archived })}
            onAction={action => setLifecycle({ action, target: {
              spaceId: context.spaceId, zoneId: zone.zoneId, topicId: projectTopic.topicId, title: projectTopic.title,
              ...(projectTopic.archived === undefined ? {} : { archived: projectTopic.archived })
            } })} /> : null}
          </div>
          {rowIssue ? <details className="workspace-zone-details"><summary>{rowIssue}{pathIssue && git.directoryStale ? ' · Last checked' : ''}</summary><p>{zone.issue ?? (directory?.kind === 'unavailable' ? directory.reason : pathIssue ? `${zone.directoryPath} — ${pathIssue}. The saved workface is kept.` : presentUnlisted ? 'This directory is present but is not listed as a worktree in this repository. Its Git relationship elsewhere has not been checked.' : 'The current Git relationship of this saved directory has not been confirmed. Files and the original workface remain available when their resource is confirmed.')}
            {zone.directoryPath ? `\n${zone.hostId} · ${zone.directoryPath}` : ''}
            {git.directoryObservation ? `\n${git.directoryStale ? 'Last checked' : 'Checked'} ${new Date(git.directoryObservation.checkedAt).toLocaleString()}.` : ''} Refresh to retry.</p></details> : null}
        </div>
      })}
      {!rows.length ? <p className="workspace-zones-empty">{topics ? 'Use + to start a Topic in the selected directory.' : 'No working directories are saved in this Space.'}</p> : null}
    </div>
    {footer ? <div className="workspace-zones-footer">{footer}</div> : null}
    <ProjectTopicLifecycleDialog target={lifecycle?.target ?? null} action={lifecycle?.action ?? null}
      onClose={() => setLifecycle(null)} />
  </section>
})
