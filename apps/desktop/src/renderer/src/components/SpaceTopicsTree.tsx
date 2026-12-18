import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { usePathDisplay } from '../hooks/usePathDisplay'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { MoteIcon } from '@agentmux/client-ui/components/MoteIcon'
import { ProjectActivity } from './ProjectActivity'
import { SpaceSectionHeader } from './SpaceSectionHeader'
import { MOTE_DIRECTORY_VIEW_DEFAULT, MOTE_DIRECTORY_AVATAR_SIZE_DEFAULT, type SessionSnapshot, type ScratchTopicSnapshot, type WorkspaceRecord } from '../../../shared/contracts'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, MOTE_SOUL_PATH, moteArchiveIssue, moteDirectoryTopics, scratchTopicLogicalPath, scratchTopicPhysicalPath } from '@agentmux/host/mote-model'
import { useScratchTopics } from '../hooks/useScratchTopics'
import { useTopicSessions, useTopicSessionPaths } from '../lib/topic-session-subscriptions'
import { scratchMoteTopics, scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { activeTopicIdFromLayout } from '../lib/scratch-topic-layout'
import { directoryIdentity, originalTopicAddress } from '../../../shared/space-addresses'
import { orderTopics, partitionPinned } from '../lib/topic-order'
import { rowAttention, rowAttentionLabel } from '../lib/row-attention'
import { useAppStore } from '../store'
import { openTopicDirectory } from '../lib/topic-directory-navigation'
import { directoryTopicLabel, matchesDirectoryTopic, openDirectoryTopic, useDesktopProjectCatalog } from '../lib/project-topic-navigation'
import { matchesSpaceQuery } from '../lib/space-tree-navigation'
import { topicSpaceIconTarget, type SpaceIconOverrides, type SpaceIconTarget } from '../lib/space-object-appearance'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { SpaceObjectContextMenu } from './SpaceObjectContextMenu'
import { MoteArchiveNotice, useMoteArchiveAction } from './MoteArchiveNotice'
import { MoteRenameDialog } from './MoteRenameDialog'
import { openMoteMaterial } from '../lib/mote-materials-actions'
import { useSpaceContentPresentation } from '../lib/space-content-presentation'
import { WindowSidebarLayoutContext } from './TopRowChrome'
import '../styles/mote-directory.css'

const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeActionArchiveIcon = semanticIconComponent('action.archive')
const ThemeStatusSelectedIcon = semanticIconComponent('status.selected')
const ThemeActionMoreIcon = semanticIconComponent('action.more')
const ThemeActionPinIcon = semanticIconComponent('action.pin')
const ThemeActionEditNoteIcon = semanticIconComponent('action.edit-note')
const ThemeActionRestoreIcon = semanticIconComponent('action.restore')
const ThemeObjectTopicIcon = semanticIconComponent('object.topic')

export function currentTopicOverviewId(state: ReturnType<typeof useAppStore.getState>) {
  const selection = state.workbenchSpaceSelection
  return state.mainSurface === 'workbench' && state.activeWorkspaceId === SCRATCH_WORKSPACE_ID &&
    selection?.workspaceId === SCRATCH_WORKSPACE_ID && !selection.sourceRuntimeId &&
    selection.zoneId === null && selection.topicId === null && selection.tabId === null &&
    selection.groupId === null && selection.regionId === null ? selection.spaceId : null
}

/** Filesystem objects and existing Session facts; no separate Space or heat registry. */
export function SpaceTopicsTree({ workspace, query = '', icons, onChangeIcon, visible = true }: {
  workspace: WorkspaceRecord; query?: string; visible?: boolean; icons: SpaceIconOverrides; onChangeIcon(target: SpaceIconTarget): void
}) {
  const displayPath = usePathDisplay()
  const contentPresentation = useSpaceContentPresentation()
  const sidebars = useContext(WindowSidebarLayoutContext)
  const { topics, discoveryError, reading, status } = useScratchTopics(workspace.id, visible)
  const directoryStatus = { incomplete: 'Incomplete', loading: 'Checking…', unknown: 'Unconfirmed', ready: null }[status]
  const layout = useAppStore((state) => state.layouts[workspace.id])
  const tabs = useAppStore((state) => state.tabs)
  const activeWorkspaceId = useAppStore((state) => state.activeWorkspaceId)
  const directoryView = useAppStore(state => state.config?.moteDirectoryView ?? MOTE_DIRECTORY_VIEW_DEFAULT)
  const avatarSize = useAppStore(state => state.config?.moteDirectoryAvatarSize ?? MOTE_DIRECTORY_AVATAR_SIZE_DEFAULT)
  const order = useAppStore((state) => state.scratchTopicOrder)
  const pinned = useAppStore((state) => state.pinnedItems[SCRATCH_WORKSPACE_ID])
  const collapsedGroups = useAppStore((state) => state.collapsedProjectGroups)
  const toggleGroup = useAppStore((state) => state.toggleProjectGroup)
  const togglePinned = useAppStore((state) => state.togglePinnedItem)
  const openTopic = useAppStore((state) => state.openScratchTopic)
  const createTopic = useAppStore((state) => state.createScratchTopic)
  const reportError = useAppStore((state) => state.reportError)
  const setWorkspaceTool = useAppStore((state) => state.setWorkspaceTool)
  const selection = useAppStore(state => state.workbenchSpaceSelection)
  const overviewId = useAppStore(currentTopicOverviewId)
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const current = selection?.workspaceId === workspace.id ? selection.topicId : layout ? activeTopicIdFromLayout(layout, tabs) : undefined
  const filtering = Boolean(query.trim())
  // One pass through Sessions, using the same host/path owner predicate as the Board.
  const catalog = useDesktopProjectCatalog()
  const entries = useMemo(() => Array.from(catalog.members().values()), [catalog])
  const motes = useMemo(() => scratchMoteTopics(topics), [topics])
  const sessionPaths = useTopicSessionPaths(workspace, motes)
  const topicPaths = useMemo(() => motes.flatMap(topic => sessionPaths.get(topic.id) ?? []), [motes, sessionPaths])
  const sessions = useTopicSessions(workspace.hostId, topicPaths, [], visible)
  const byTopic = useMemo(() => {
    const topicByPath = new Map(motes.flatMap(topic => (sessionPaths.get(topic.id) ?? []).map(path => [path, topic.id] as const)))
    const index = new Map<string, SessionSnapshot[]>()
    for (const session of sessions) {
      const id = topicByPath.get(session.workspacePath)
      if (!id) continue
      const bucket = index.get(id) ?? []
      bucket.push(session); index.set(id, bucket)
    }
    return index
  }, [sessions, motes, sessionPaths])
  const archive = useMoteArchiveAction(workspace)
  const [showArchived, setShowArchived] = useState(false)
  const tree = useRef<HTMLDivElement>(null)
  const [renameTarget, setRenameTarget] = useState<ScratchTopicSnapshot | null>(null)
  const renameId = useRef<string | null>(null)
  const archivedCount = motes.filter(topic => topic.moteArchive?.state === 'archived').length
  const archiveLabel = `${showArchived ? 'Hide' : 'Show'} archived Motes`

  const openOverview = () => void openTopicDirectory(workspace, 'topics', undefined, sidebars?.revealTools).catch(reportError)
  const pendingOpen = useRef<AbortController | null>(null)
  useEffect(() => () => pendingOpen.current?.abort(), [])
  async function openMote(id: string, action: 'persona' | 'materials' | 'discussion' = 'discussion'): Promise<boolean> {
    pendingOpen.current?.abort()
    const controller = new AbortController(); pendingOpen.current = controller
    try {
      // Existing directory navigation does not create or repair files. The Topic
      // owner reveals its original selection before refreshing metadata.
      const opened = await openTopic(id, workspace.id, { signal: controller.signal,
        onRevealed: () => contentPresentation?.collapse() })
      if (!opened || controller.signal.aborted) return false
      if (action === 'persona') {
        const topic = scratchTopicsForWorkspace(useAppStore.getState().scratchTopicSnapshots, workspace)?.find(item => item.id === id)
        const rootPath = topic ? scratchTopicLogicalPath(workspace, topic) : null
        if (!topic || rootPath === null) {
          reportError(new Error('The original Mote directory is unconfirmed. Its files and workface are kept; refresh its directory and retry Edit persona.'))
          return false
        }
        return Boolean(await openMoteMaterial({ workspace, topic, rootPath }, `${rootPath}/${MOTE_SOUL_PATH}`, { signal: controller.signal }))
      }

      return true
    } catch (cause) { reportError(cause); return false }
    finally { if (pendingOpen.current === controller) pendingOpen.current = null }
  }

  const uncategorized = useMemo(() => {
    const known = catalog.overviewById
    return new Set(entries.filter(topic => {
      const original = originalTopicAddress(workspace, topic, bindings)
      return !original || !Object.entries(bindings[original.zoneId]?.relations ?? {}).some(([id, bound]) => bound === true && known.has(id))
    }))
  }, [catalog, entries, workspace, bindings])

  const moteLabel = 'Motes'
  const directoryMotes = showArchived ? motes : moteDirectoryTopics(motes, 'new-targets')
  const matchedMotes = filtering ? directoryMotes.filter(topic =>
    matchesSpaceQuery(query, moteLabel, topic.title, topic.summary, scratchTopicPhysicalPath(workspace, topic), workspace.hostId)) : directoryMotes
  function moteSection() {
    const key = 'space:motes'
    const expanded = filtering || collapsedGroups[key] !== true
    const byId = new Map(matchedMotes.map(topic => [topic.id, topic]))
    const ids = partitionPinned(orderTopics(matchedMotes.map(topic => topic.id), order), pinned ?? [])
    const sectionSessions = directoryMotes.flatMap(topic => byTopic.get(topic.id) ?? [])
    return <nav className="space-section space-motes-section" aria-label={moteLabel}>
      <div className="space-category-heading"><SpaceSectionHeader label={moteLabel} count={directoryMotes.length} icon={<MoteIcon size={14} />}
        countLabel={directoryStatus || !ids.length ? null : String(ids.length)}
        expanded={expanded} filtering={filtering} onToggle={() => toggleGroup(key)}
        navigationId={key} createLabel="Create Mote" onCreate={() => createTopic('mote')}
        actions={<button type="button" className="icon-button mote-directory-archive" aria-label="Show archived Motes in Space"
          aria-pressed={showArchived} title={directoryStatus || !archivedCount ? archiveLabel : `${archiveLabel} · ${archivedCount}`}
          onClick={() => setShowArchived(value => !value)}><ThemeActionArchiveIcon size={13} />
          {!directoryStatus && archivedCount > 0 ? <span>{archivedCount}</span> : null}</button>}
        activity={!expanded && sectionSessions.some((session) => session.kind === 'agent') ? <ProjectActivity compact visible={visible} sessions={sectionSessions} /> : undefined} /></div>
      <div className="mote-directory" data-mote-directory-view={directoryView} style={{ '--mote-directory-avatar-size': `${avatarSize}px` } as CSSProperties}>
      {expanded ? ids.map((id) => {
        const topic = byId.get(id)!
        const name = topic.title
        const target = topicSpaceIconTarget(workspace, { ...topic, title: name }, bindings)
        const selected = activeWorkspaceId === workspace.id && current === id
        const bucket = byTopic.get(id) ?? []
        const attentionLabel = rowAttentionLabel(rowAttention(bucket))
        const isPinned = pinned?.includes(id) === true
        const archived = topic.moteArchive?.state === 'archived'
        const togglePin = () => togglePinned(SCRATCH_WORKSPACE_ID, id), editMote = () => void openMote(id, 'persona')
        return <SpaceObjectContextMenu key={id} target={target} onChangeIcon={onChangeIcon}
          moteActions={{ pinned: isPinned, onTogglePin: togglePin, onEdit: editMote,
            onRename: () => { renameId.current = topic.id; setRenameTarget(topic) },
            onNewDiscussion: () => { void openMote(id, 'discussion').then(opened => { if (!opened) return; const state = useAppStore.getState(); const layout = state.layouts[workspace.id]
              if (layout) state.openLauncher({ workspaceId: workspace.id, tabGroupId: layout.activeGroupId, topicId: id, reveal: true }) }) },
            onMaterials: () => { void openMote(id, 'materials').then(opened => {
              if (!opened) return
              setWorkspaceTool('files-branches')
              useAppStore.getState().setExplorerCollapsed(workspace.id, false)
              sidebars?.revealTools?.()
            }) }
          }} moteArchive={{
          archived, name, confirm: true,
          disabled: archive.pending === id || id === PMO_TEAMS_TOPIC_ID || !topic.moteArchive || topic.moteArchive.state === 'unknown',
          ...(id === PMO_TEAMS_TOPIC_ID ? { reason: 'Primary Mote cannot be archived' } : {}),
          onChange: () => archive.change(topic, !archived),
          returnFocus: () => {
            const state = useAppStore.getState(), resource = state.config?.workspaces.find(item => item.id === workspace.id)
            if (resource?.hostId !== workspace.hostId || resource.path !== workspace.path || state.activeWorkspaceId !== activeWorkspaceId) return null
            return tree.current?.querySelector<HTMLButtonElement>('[aria-label="Show archived Motes in Space"]') ?? null
          }
        }}>
        <div className={`space-tree-entry space-mote-entry${topic.readError ? ' space-mote-entry--issue' : ''}`} data-space-entry data-mote-archive-state={topic.moteArchive?.state}>
          <div className="project-rail-entry">
            <button type="button" data-space-nav={`topic:${id}`} data-space-parent={key}
              data-space-icon-target={target?.key} style={{ '--rail-depth': 1 } as CSSProperties}
              className={`project-rail-row space-mote-row${selected ? ' project-rail-row--active' : ''}`}
              aria-label={[`Open ${id !== PMO_TEAMS_TOPIC_ID ? `Mote · ${name}` : name}`, archived ? 'Archived' : '', attentionLabel].filter(Boolean).join(' · ')}
              aria-current={selected ? 'page' : undefined}
              title={[name, topic.readError ?? topic.summary, displayPath(scratchTopicPhysicalPath(workspace, topic), workspace.hostId)].filter(Boolean).join('\n')}
              onClick={() => void openMote(id)}>
              <SpaceObjectIcon kind="mote" name={name} manualIcon={target ? icons[target.key] ?? null : null} imageTarget={target?.imageTarget} avatarObjectKey={target?.key} avatarWorkspaceId={target?.avatarTarget?.workspaceId} avatarTopicId={target?.avatarTarget?.topicId} visible={visible} />
              <span className="project-rail-row__identity"><strong>{name}</strong>{archived ? <small>Archived</small> : null}</span>
              {selected ? <ThemeStatusSelectedIcon className="mote-directory-current" size={11} aria-hidden="true" /> : null}
            </button>
            <IconButton type="button" className="space-row-action mote-directory-more" aria-label={`More actions for ${name}`} title={`More actions for ${name}`}
              onClick={event => {
                const rect = event.currentTarget.getBoundingClientRect()
                event.currentTarget.closest('[data-space-entry]')?.dispatchEvent(new MouseEvent('contextmenu', {
                  bubbles: true, cancelable: true, button: 2, clientX: rect.left, clientY: rect.bottom
                }))
              }}><ThemeActionMoreIcon size={14} /></IconButton>
            <button type="button" className={`icon-button space-row-action space-pin${isPinned ? ' space-pin--pinned' : ''}`}
              aria-label={`${isPinned ? 'Unpin' : 'Pin'} ${name}`} aria-pressed={isPinned} title={`${isPinned ? 'Unpin' : 'Pin'} ${name}`}
              onClick={togglePin}><ThemeActionPinIcon size={11} /></button>
            <IconButton type="button" className="space-row-action space-mote-edit" aria-label={`Edit ${name} SOUL.md`}
              title="Edit SOUL.md · New sessions use saved changes" onClick={editMote}><ThemeActionEditNoteIcon size={12} /></IconButton>
            {archived ? <IconButton type="button" className="space-row-action" aria-label={`Restore Mote ${name}`} title="Restore Mote"
              disabled={archive.pending === id} onClick={() => void archive.change(topic, false)}><ThemeActionRestoreIcon size={12} /></IconButton> : null}
            {bucket.some((session) => session.kind === 'agent') ? <ProjectActivity compact avatarMarker={directoryView === 'collaborators'} visible={visible} sessions={bucket} /> : null}
          </div>
          {topic.readError ? <div className="surface-inline-error" role="alert">{name}: {topic.readError}. Its work surface is retained.</div> : null}
          <MoteArchiveNotice workspaceId={workspace.id} issue={moteArchiveIssue(topic)} />
        </div></SpaceObjectContextMenu>
      }) : null}
      </div>
    </nav>
  }
  const results = useMemo(() => {
    if (!filtering) return []
    const managed = entries.flatMap(topic => {
      // The project row already surfaces metadata matches for its own Topics.
      const path = scratchTopicPhysicalPath(workspace, topic)
      const matches = uncategorized.has(topic)
        ? matchesSpaceQuery(query, topic.title, topic.summary, path, workspace.hostId)
        : matchesSpaceQuery(query, topic.title)
      if (!matches) return []
      const address = originalTopicAddress(workspace, topic, bindings)
      const project = address && catalog.byZone.get(address.zoneId)
      const names = project?.spaceIds.flatMap(id => catalog.projectsById.get(id)?.name ?? []) ?? []
      return [{ id: `managed:${topic.id}`, name: topic.title, subtitle: names.join(' · ') || topic.summary || displayPath(path, workspace.hostId),
        selected: activeWorkspaceId === workspace.id && current === topic.id,
        open: () => { void openTopic(topic.id, workspace.id).catch(reportError) } }]
    })
    return [...managed, ...catalog.directories.filter(topic => matchesDirectoryTopic(query, catalog, topic)).map(topic => ({
      id: `directory:${topic.zoneId}`, name: topic.title ?? topic.topicId,
      subtitle: [topic.archived ? 'Archived' : '', directoryTopicLabel(catalog, topic)].filter(Boolean).join(' · '),
      selected: selection?.zoneId === topic.zoneId, open: () => { void openDirectoryTopic(topic) }
    }))]
  }, [filtering, entries, uncategorized, workspace, bindings, catalog, query, displayPath, activeWorkspaceId, current, openTopic, reportError, selection?.zoneId])

  function topicSection() {
    const label = 'All Topics', key = 'space:topics', heading = label
    const expanded = filtering || collapsedGroups[key] !== true
    const count = entries.length + catalog.directories.length
    // Project rows can match Topic metadata without adding a second row here.
    const shownCount = filtering ? results.length : count
    const countLabel = directoryStatus ?? (shownCount > 0 ? `${shownCount}${filtering ? ' shown' : ''}` : null)
    return <nav className="space-section space-topics-section" aria-label={heading}>
      <div className="space-category-heading"><SpaceSectionHeader label={heading} count={count} countLabel={countLabel} icon={<ThemeObjectTopicIcon size={14} />}
        actions={discoveryError ? <IconButton type="button" aria-label="Retry Topic discovery" title={`Retry Topic discovery\n${discoveryError}`}
          aria-busy={reading || undefined} onClick={() => void useAppStore.getState().refreshScratchTopics(workspace.id, true)}>
          <ThemeActionRefreshIcon size={13} animation={reading ? 'spin' : 'none'} />
        </IconButton> : null}
        expanded={expanded} filtering={filtering} onToggle={() => toggleGroup(key)}
        selected={overviewId === directoryIdentity(workspace.hostId, workspace.path)}
        onOpen={openOverview} navigationId={key} collapsible={false} /></div>
      {results.map(result => <div key={result.id} className="project-rail-entry" data-space-entry>
        <button type="button" className={`project-rail-row space-topic-row${result.selected ? ' project-rail-row--active' : ''}`}
          data-space-nav={`topic-match:${result.id}`} data-space-parent={key} style={{ '--rail-depth': 1 } as CSSProperties}
          aria-current={result.selected ? 'page' : undefined} title={[result.name, result.subtitle].join('\n')} onClick={result.open}>
          <SpaceObjectIcon kind="topic" name={result.name} manualIcon={null} visible={visible} />
          <span className="project-rail-row__identity"><strong>{result.name}</strong><small>{result.subtitle}</small></span>
        </button>
      </div>)}
      {uncategorized.size && !filtering ? <p className="space-tree-empty" role="status">Project not confirmed for {uncategorized.size} Topic{uncategorized.size === 1 ? '' : 's'}. Open All Topics to access them.</p> : null}
    </nav>
  }
  const searchEmpty = status === 'ready' && !matchedMotes.length && !results.length
  return <div ref={tree} className="space-topics-tree" data-search-empty={filtering ? searchEmpty : undefined}>
    {moteSection()}
    {topicSection()}
    <MoteArchiveNotice workspaceId={workspace.id} issue={archive.issue} failure={archive.failure} />
    <MoteRenameDialog target={renameTarget ? { topic: renameTarget, workspace } : null} onClose={() => setRenameTarget(null)}
      returnFocus={() => tree.current?.querySelector<HTMLButtonElement>('[data-space-nav="topic:' + renameId.current + '"]') ?? null} />
  </div>
}
