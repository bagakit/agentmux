import { hostIndex } from '../lib/observation-index'
import { directorySearchContext } from '../lib/rail-directories'
import { navigationProjectId } from '../lib/inbox-navigation'
import { type ProjectDisclosure } from './ProjectRailGroups'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { SourceFolderNavigation, useSourceFolderNavigation, sourceFolderMatchesWorkspace } from './SourceFolderNavigation'
import { TextInput } from '@agentmux/client-ui/input'
import { HostBadge, HostIcon } from './HostBadge'
import { useHostConnectionHint } from './HostConnectionTooltip'
import { hostIdentityProjection } from '../lib/region-execution-host'
import type { AgentMuxProjectGroupFact, TopicCategory } from '@agentmux/core/control'
import { spaceMountKey } from '../../../shared/space-mount'
import { originalGroupFolder, type GroupProject } from '../lib/cross-device-project-groups'
import { useGitProjectAssociations } from '../hooks/useGitProjectAssociations'
import { ProjectGroupDialog } from './ProjectGroupDialog'
import { ProjectGroupsTree } from './ProjectGroupsTree'
import { HostFolderDialog } from './HostFolderDialog'
import { SpaceIconPicker } from './SpaceIconPicker'
import type { SpaceIconTarget } from '../lib/space-object-appearance'
import { ProjectActivity } from './ProjectActivity'
import { useRailProjectSessions } from '../lib/rail-project-presence'
import { useDirectorySessions } from '../lib/workbench-session-subscriptions'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useContext, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { PROJECT_RAIL_DENSITY_DEFAULT, type ProjectRailDensity, type SessionSnapshot } from '../../../shared/contracts'
import { api } from '../lib/api'
import {
  projectRailNavigation, projectRailNodes,
  removeProjectWorkspaces,
  workspaceProjectId
} from '../lib/workspace-projects'
import { rowAttention, rowAttentionLabel } from '../lib/row-attention'
import { agentActivityCounts } from '../lib/project-board'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { originalSpaceWorkspace } from '../lib/original-space-navigation'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { TopicCategoryDialog } from './TopicCategoryDialog'
import { openTopicDirectory } from '../lib/topic-directory-navigation'
import { type ProjectRailNode } from '@agentmux/client-ui/project-rail-tree'
import { type SpaceProject, useSpaceProjects } from '../lib/space-projects'
import { projectOverviewIconTarget } from '../lib/space-object-appearance'
import { PinnedProjectTopics } from './PinnedProjectTopics'
import { currentTopicOverviewId, SpaceTopicsTree } from './SpaceTopicsTree'
import { SpaceCreateMenu } from './SpaceCreateMenu'
import { DeviceSectionHeader } from './DeviceSectionHeader'
import { SpaceDeviceSection, DeviceDirectoryHeader, useSpaceMesh } from './MeshSpaceNavigation'
import { spaceDeviceDirectory } from './space-device-directory'
import { SpaceFolderImages } from './SpaceFolderIcon'
import { ProjectRailRow } from './ProjectRailRow'
import { ConfirmationDialog } from './ConfirmationDialog'
import { SidebarToggleChrome, WindowSidebarLayoutContext } from './TopRowChrome'
import { PinnedBranchRows } from './ProjectPinnedBranches'
import { matchesProjectQuery, matchesSpaceQuery, navigateSpaceTree } from '../lib/space-tree-navigation'
import type { ProjectPathMatch } from '../lib/project-path-hints'
import { folderLastActivityAt } from '../lib/space-folder-icon-recency'
import { usePathDisplay } from '../hooks/usePathDisplay'

const TopicIcon = semanticIconComponent('object.topic')
const ThemeObjectLinkIcon = semanticIconComponent('object.link')
const ThemeActionSearchIcon = semanticIconComponent('action.search')
const ThemeActionClearIcon = semanticIconComponent('action.clear')
const ThemeLayoutRows2Icon = semanticIconComponent('layout.rows-2')
const ThemeLayoutRows3Icon = semanticIconComponent('layout.rows-3')
const ThemeLayoutRows4Icon = semanticIconComponent('layout.rows-4')


function folderSectionKey(hostId: string): string { return hostId === 'local' ? 'space:folders' : `space:folders:${hostId}` }
export function WorkspaceSidebar({ visible = true }: { visible?: boolean }) {
  const displayPath = usePathDisplay()
  const config = useAppStore((state) => state.config)
  const activeWorkspaceId = useAppStore((state) => state.activeWorkspaceId)
  const workbenchSpaceSelection = useAppStore(state => state.workbenchSpaceSelection)
  const navigationProject = useAppStore(navigationProjectId)
  const overviewId = useAppStore(currentTopicOverviewId)
  const sourceInputs = useAppStore(state => state.mountedSpaceInputs)
  const mainSurface = useAppStore((state) => state.mainSurface)
  const selectWorkspace = useAppStore((state) => state.selectWorkspace)
  const openHostHome = useAppStore(state => state.openHostHome)
  const setMainSurface = useAppStore((state) => state.setMainSurface)
  const collapsedProjectGroups = useAppStore((state) => state.collapsedProjectGroups)
  const toggleProjectGroup = useAppStore((state) => state.toggleProjectGroup)
  const pinnedItems = useAppStore((state) => state.pinnedItems)
  const icons = useAppStore((state) => state.spaceObjectIcons)
  const dissolveProjectGroup = useAppStore(state => state.dissolveProjectGroup)
  const [folderHost, setFolderHost] = useState<{ hostId: string; label: string } | null>(null)
  const [groupDialog, setGroupDialog] = useState<{ seed?: string; pending?: GroupProject; editing?: AgentMuxProjectGroupFact } | null>(null)
  const [dissolveRequest, setDissolveRequest] = useState<AgentMuxProjectGroupFact | null>(null)
  const [dissolving, setDissolving] = useState(false)
  const [dissolveIssue, setDissolveIssue] = useState<string | null>(null)
  const reportError = useAppStore((state) => state.reportError)
  const sidebars = useContext(WindowSidebarLayoutContext)
  const [removeRequest, setRemoveRequest] = useState<GroupProject | null>(null)
  const [removing, setRemoving] = useState(false)
  const [query, setQuery] = useState('')
  const [iconTarget, setIconTarget] = useState<SpaceIconTarget | null>(null)
  const iconInvoker = useRef<HTMLElement | null>(null)
  function changeIcon(target: SpaceIconTarget): void {
    iconInvoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setIconTarget(target)
  }
  const mesh = useSpaceMesh(visible)
  function startGroupAction(action: NonNullable<typeof groupDialog> | { dissolve: AgentMuxProjectGroupFact }) {
    // An earlier Mesh lookup cannot take the editor back, even after this dialog closes.
    mesh.cancelGrouping()
    if ('dissolve' in action) {
      setDissolveIssue(null)
      setDissolveRequest(action.dissolve)
    } else setGroupDialog(action)
  }
  const sourceFolders = useSourceFolderNavigation(query, {
    remove: setRemoveRequest,
    group: (seed, pending) => pending ? setGroupDialog({ seed, pending }) : startGroupAction({ seed })
  })
  const filtering = Boolean(query.trim())
  const treeRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const savedScroll = useRef(0)
  const restoreScroll = useRef(false)
  function changeQuery(value: string): void {
    if (!filtering && value.trim()) savedScroll.current = treeRef.current?.scrollTop ?? 0
    if (filtering && !value.trim()) restoreScroll.current = true
    setQuery(value)
  }
  useLayoutEffect(() => {
    if (!filtering && restoreScroll.current && treeRef.current) {
      treeRef.current.scrollTop = savedScroll.current
      restoreScroll.current = false
    }
  }, [filtering])
  const navigation = useMemo(
    () => projectRailNavigation(config?.workspaces ?? []),
    [config?.workspaces]
  )
  const { scratch, projects } = navigation
  const { byHost: projectsByHost } = useSpaceProjects(projects, scratch, query)
  const ownerDocument = useWorkbenchDocument()
  const [projectEditor, setProjectEditor] = useState<TopicCategory | 'create' | null>(null)
  const projectInvoker = useRef<HTMLElement | null>(null)
  function editTopicProject(target: TopicCategory | 'create', invoker?: HTMLElement) {
    const original = ownerDocument.activeElement
    const HTMLElement = ownerDocument.defaultView?.HTMLElement
    projectInvoker.current = invoker ?? (HTMLElement && original instanceof HTMLElement ? original : null)
    setProjectEditor(target)
  }
  const associations = useGitProjectAssociations(projects, config?.hosts, visible)
  const devices = useMemo(() => spaceDeviceDirectory(config?.hosts ?? [],
    [...new Set(['local', ...projectsByHost.keys()])], mesh.devices ?? [], sourceFolders),
    [config?.hosts, mesh.devices, sourceFolders.byHost, sourceFolders.originals, sourceFolders.memberships, projectsByHost])
  const hosts = config && hostIndex(config.hosts)
  const groupProjects = useMemo<GroupProject[]>(() => {
    const labels = new Map(devices.map(device => [device.runtimeId, device.label]))
    return [...projects, ...Array.from(sourceFolders.originals.values(), project => {
      const runtime = project.original!.target.reference.runtimeId
      const carrier = project.original!.target.hostId
      const deviceLabel = labels.get(runtime) ?? hosts?.get(carrier)?.label
      return { ...project, deviceLabel: deviceLabel ?? 'Device · ' + runtime.slice(0, 8) }
    })]
  }, [devices, projects, sourceFolders.originals, hosts])
  const folderSections = useMemo(() => {
    const contexts = new Map(devices.flatMap(device => device.hostIds.map(id => [id, device.context] as const)))
    return new Map(Array.from(contexts, ([hostId, context]) => {
      const entries = projectsByHost.get(hostId) ?? []
      return [hostId, {
        hostId, context, key: folderSectionKey(hostId),
        label: hostIdentityProjection(hostId, hosts?.get(hostId)).label,
        projects: entries
      }] as const
    }))
  }, [hosts, devices, projectsByHost])

  const removeDevice = removeRequest && (groupProjects.find(project => project.id === removeRequest.id)?.deviceLabel
    ?? hosts?.get(removeRequest.hostId)?.label)
  const activeWorkspace = useMemo(() => originalSpaceWorkspace(useAppStore.getState(), activeWorkspaceId, currentCoreSpatialGraph()),
    [config, activeWorkspaceId, workbenchSpaceSelection, sourceInputs])
  // 密度是看法不是数据：缺席即默认档，读处一律 `?? 'default'`，不改树结构/归属/选中/滚动位置。
  const railDensity: ProjectRailDensity = config?.projectRailDensity ?? PROJECT_RAIL_DENSITY_DEFAULT
  const nextDensity: ProjectRailDensity = railDensity === 'default'
    ? 'compact'
    : railDensity === 'compact'
      ? 'dense'
      : 'default'
  const densityControlLabel = nextDensity === 'compact'
    ? 'Use compact project spacing'
    : nextDensity === 'dense'
      ? 'Use extra compact project spacing'
      : 'Use default project spacing'
  const densityTitle = nextDensity === 'compact'
    ? 'Compact spacing'
    : nextDensity === 'dense'
      ? 'Extra compact spacing'
      : 'Default spacing'
  async function toggleDensity(): Promise<void> {
    if (!config) return
    // 走 api.config.save 而非只改内存：这一档 durable，重启后仍是用户选的那一档。
    try {
      await api.config.save({ ...config, projectRailDensity: nextDensity }, config)
    } catch (error) {
      reportError(error)
    }
  }
  const activeProjectId = activeWorkspace && activeWorkspace.id !== scratch?.id
    ? workspaceProjectId(activeWorkspace)
    : null

  const selectedProjectId = workbenchSpaceSelection?.sourceRuntimeId && workbenchSpaceSelection.spaceId
    ? sourceFolders.originals.get(spaceMountKey({ runtimeId: workbenchSpaceSelection.sourceRuntimeId, spaceId: workbenchSpaceSelection.spaceId }))?.id ?? activeProjectId
    : activeProjectId
  function projectTarget(project: GroupProject, matchedWorkspaceId?: string) {
    const preferred = matchedWorkspaceId ?? project.workspaces.find(workspace => workspace.id === activeWorkspaceId)?.id ?? project.preferredWorkspaceId
    const preferredWorkspace = project.workspaces.find(workspace => workspace.id === preferred)
    const sourceFacts = preferredWorkspace ? (sourceFolders.byWorkspace.get(preferred) ?? [])
      .filter(fact => sourceFolderMatchesWorkspace(fact, preferredWorkspace)) : []
    return { preferred, branch: preferredWorkspace?.branch ?? null, sourceFacts,
      originalSource: sourceFacts.length === 1 ? sourceFacts[0] : undefined }
  }

  async function openProject(project: GroupProject, matchedWorkspaceId?: string) {
    try {
      if (project.original) {
        const folder = originalGroupFolder(useAppStore.getState().mountedSpaceInputs, project.id, currentCoreSpatialGraph())
        if (!folder) throw new Error('The original directory is unavailable. Reopen it from its device to restore this member.')
        mesh.openRetained(folder)
        return
      }
      const { preferred, originalSource } = projectTarget(project, matchedWorkspaceId)
      const carrier = originalSource?.carrierHostId ?? sourceFolders.carrier?.id
      const keepBoardOpen = mainSurface === 'board'
      if (originalSource && carrier) {
        mesh.openRetained({ target: { hostId: carrier,
          reference: { runtimeId: originalSource.runtimeId, spaceId: originalSource.spaceId },
          zoneId: originalSource.zoneId, workspaceId: originalSource.resource.id }, resource: originalSource.resource })
      } else await selectWorkspace(preferred)
      if (keepBoardOpen) setMainSurface('board')
    } catch (error) { reportError(error) }
  }

  const chooseFolder = useAppStore((state) => state.openProjectFolder)

  async function confirmRemoveProject(): Promise<void> {
    if (!removeRequest || !config || removing) return
    setRemoving(true)
    try {
      if (removeRequest.original) {
        await useAppStore.getState().hideOriginalProject(removeRequest.original)
        setRemoveRequest(null)
        return
      }
      const saved = await api.config.save({
        ...config,
        workspaces: removeProjectWorkspaces(config.workspaces, removeRequest)
      }, config)

      if (activeProjectId === removeRequest.id) {
        const fallback = saved.workspaces.find((workspace) => workspace.id === scratch?.id) ?? saved.workspaces[0]
        if (fallback) await selectWorkspace(fallback.id)
      }
      setRemoveRequest(null)
    } catch (error) {
      reportError(error)
    } finally {
      setRemoving(false)
    }
  }

  function projectRow({ project, depth, children }: ProjectRailNode<SpaceProject>, parentKey: string, disclosure: ProjectDisclosure | undefined, deviceLabel: string, match: ProjectPathMatch) {
    const collapsed = disclosure?.expanded === false
    return <ProjectPresence key={project.id} project={project} hidden={collapsed ? children : undefined} visible={visible}>{(projectSessions, lastActivityAt) => {
      const sessionCount = projectSessions.length
      // Rolled up from the same Session projection the window bar and the tab dots read, so a
      // collapsed project can no longer hide an Agent that is waiting on you.
      const attention = rowAttention(projectSessions)
      const activity = agentActivityCounts(projectSessions)
      const attentionLabel = rowAttentionLabel(attention.category === 'needs-you' ? { ...attention, count: activity.needsYou } : attention)
      const producingCount = activity.working
      const workingLabel = producingCount > 0
        ? `${producingCount} ${producingCount === 1 ? 'Agent is' : 'Agents are'} working`
        : null
      const idleCount = activity.idle
      const idleLabel = idleCount > 0 ? `${idleCount} idle` : null
      const unknownLabel = activity.unknown > 0 ? `${activity.unknown} activity unknown` : null
      const requestLabel = activity.needsYou > 0 && attention.category !== 'needs-you' ? rowAttentionLabel({ ...attention, category: 'needs-you', count: activity.needsYou }) : null
      const rowStateLabel = [workingLabel, idleLabel, unknownLabel, requestLabel, attentionLabel].filter(Boolean).join(' · ')
      const hasWorktrees = project.workspaces.some(workspace => workspace.kind === 'worktree' || workspace.branch)
      const countTitle = [
        hasWorktrees && `${project.workspaces.length} ${project.workspaces.length === 1 ? 'worktree' : 'worktrees'}`,
        sessionCount > 0 && `${sessionCount} ${sessionCount === 1 ? 'session' : 'sessions'}`,
        rowStateLabel
      ].filter(Boolean).join(' · ')
      const memberships = sourceFolders.memberships.get(project.id) ?? []
      const groupNames = memberships.map(group => group.name).join(', ')
      const related = associations.related.get(project.id) ?? []
      const active = project.id === activeProjectId && (!match.workspaceId || match.workspaceId === activeWorkspace?.id)
      const path = match.workspaceId && match.hint ? match.hint : displayPath(project.repoPath, project.hostId)
      const { folder, overview } = project
      const { preferred, branch, sourceFacts, originalSource } = folder
        ? projectTarget(folder, match.workspaceId) : { preferred: undefined, branch: null, sourceFacts: [], originalSource: undefined }
      const category = overview?.category
      const managed = category?.categoryId !== undefined ? category : undefined
      const canEdit = managed && managed.hostId === 'local' && hosts?.get(managed.hostId)?.kind === 'local'
      const overviewActive = !!overview && overviewId === project.id
      const launcherDestination = !!scratch && activeWorkspaceId === scratch.id && navigationProject === project.id &&
        navigationProject !== workbenchSpaceSelection?.spaceId
      const openOverview = () => {
        if (scratch && overview) void openTopicDirectory(scratch, 'topics', project.id, sidebars?.revealTools).catch(reportError)
      }
      const pinnedBranches = folder && !filtering ? pinnedItems[project.id] : undefined
      const showPinnedGroup = !filtering && (pinnedBranches?.length || overview?.pinnedTopics.length)
      const count = overview?.count
      const label = project.name + ' overview · ' + (count == null ? 'Topic count unavailable' : count + (count === 1 ? ' Topic' : ' Topics'))
      const topicCount = <><TopicIcon size={13} aria-hidden="true" />{count === 0 ? null : count ?? '—'}</>
      const topics = !overview ? null : folder
        ? <button type="button" className="project-topic-overview" data-project-entry-space={project.id}
            data-empty={count === 0 || undefined} title={count === 0 ? 'Open Topics and Knowledge in ' + project.name : `Open ${label}`}
            aria-label={label} aria-current={overviewActive ? 'page' : undefined} onClick={openOverview}>{topicCount}</button>
        : count === 0 ? null : <span className="project-topic-overview" aria-hidden="true">{topicCount}</span>
      return <div data-space-folder={project.id}
        className={`project-rail-folder-block${showPinnedGroup ? ' project-rail-folder-block--pinned' : ''}`}>
        <ProjectRailRow folder={project} builtIn={project.builtIn} projectIcon={managed && { ...projectOverviewIconTarget(managed), name: project.name }}
          path={path} deviceLabel={deviceLabel} pathHint={match.hint} branch={branch} icons={icons}
          workspaceId={preferred} registeredWorkspaceId={folder?.preferredWorkspaceId}
          lastActivityAt={lastActivityAt} visible={visible} disclosure={disclosure}
          depth={depth} active={active || overviewActive || launcherDestination} current={active || (!folder && overviewActive)}
          navigationId={project.id} parentId={parentKey}
          projectId={project.id} onChangeIcon={!managed || canEdit ? changeIcon : undefined}
          {...(canEdit ? { onRename: () => editTopicProject(managed) } : {})}
          {...(folder ? { onRemove: () => setRemoveRequest(folder), onGroupProjects: () => startGroupAction({ seed: project.id }) } : {})}
          data-project-group-reference={memberships.length ? memberships.map(group => group.groupId).join(' ') : undefined}
          detail={(memberships.length ? 'In ' + groupNames + '\n' : '') + countTitle}
          data-project-entry-space={!folder ? project.id : undefined}
          aria-label={[folder ? project.name : label, memberships.length ? `In ${groupNames}` : null, rowStateLabel].filter(Boolean).join(' · ')}
          data-workspace-id={preferred ?? undefined}
          data-original-source-space={originalSource?.spaceId}
          {...(active ? { 'data-active-workspace-id': activeWorkspaceId } : {})}
          {...(activity.working > 0 ? { 'data-running': 'true' } : {})}
          onClick={folder ? () => void openProject(folder, match.workspaceId) : openOverview}
          badge={folder ? null : topics}
          accessory={<>{folder && topics}{related.length > 0 ? <IconButton type="button" className="project-association"
            aria-label={`Related projects for ${project.name}`} title={`Related Git projects\n${related.map(id => {
              const candidate = projects.find(candidate => candidate.id === id)!
              return `${candidate.name} · ${hosts?.get(candidate.hostId)?.label ?? candidate.hostId} · ${displayPath(candidate.repoPath, candidate.hostId)}`
            }).join('\n')}\nSame Git origin; grouping is optional`}
            onClick={() => startGroupAction({ seed: project.id })}><ThemeObjectLinkIcon size={13} /></IconButton> : null}</>}
        >
          {sourceFacts.length > 1 ? <div aria-label={`Original Source occurrences for ${project.name}`}>
            {sourceFacts.map(fact => {
              const carrierHostId = fact.carrierHostId ?? sourceFolders.carrier?.id
              return <button type="button" className="project-rail-row" key={JSON.stringify([fact.runtimeId, fact.spaceId, fact.zoneId])}
                data-original-source-space={fact.spaceId} data-source-runtime={fact.runtimeId} disabled={!carrierHostId}
                onClick={() => {
                  if (!carrierHostId) return
                  const keepBoardOpen = mainSurface === 'board'
                  useAppStore.getState().openOriginalSpaceLocation({ target: { hostId: carrierHostId,
                    reference: { runtimeId: fact.runtimeId, spaceId: fact.spaceId }, zoneId: fact.zoneId, workspaceId: fact.resource.id }, resource: fact.resource })
                  if (keepBoardOpen) setMainSurface('board')
                }}><span className="project-rail-row__identity"><strong>{fact.resource.name}</strong><small>Source {fact.runtimeId} · Zone {fact.zoneId}</small></span></button>
            })}
          </div> : null}
          {projectSessions.some((session) => session.kind === 'agent') ? <ProjectActivity compact visible={visible} sessions={projectSessions} /> : null}
        </ProjectRailRow>
        {overview?.pinnedTopics.length ? <PinnedProjectTopics entry={overview} depth={depth} onChangeIcon={changeIcon} /> : null}
        {category?.readError ? <div className="surface-inline-error" role="status">{category.readError}</div> : null}
        {folder && pinnedBranches?.length
          ? <PinnedBranchRows surface="sidebar" project={folder} branches={pinnedBranches} depth={depth + 1} visible={visible} />
          : null}
      </div>
    }}</ProjectPresence>
  }

  const renderHost: ComponentProps<typeof SpaceDeviceSection>['renderHost'] = (hostId, paths, meshAction, linked) => {
    const section = folderSections.get(hostId)!
    const foldersCollapsed = !filtering && collapsedProjectGroups[section.key] === true
    const sourceProjectCount = [hostId, ...linked?.opened ?? []].reduce((count, route) => count + (sourceFolders.byHost.get(route)?.size ?? 0), 0)
    return <nav className="project-list host-folders" aria-label={`${section.label} Projects · ${section.hostId}`} key={section.hostId} data-folder-host={section.hostId}>
      <ConfiguredDeviceHeader actions={meshAction} hostId={section.hostId} label={section.label} navigationId={section.key} count={section.projects.length + sourceProjectCount + (linked?.catalog?.entries.length ?? 0)} icon={section.hostId !== 'local' ? <HostBadge context="Host" compact suppressTooltip host={hostIdentityProjection(section.hostId, hosts?.get(section.hostId))} /> : <HostIcon kind="local" size={14} />}
        expanded={!foldersCollapsed} filtering={filtering} onToggle={() => toggleProjectGroup(section.key)}
        openHome={() => openHostHome(section.hostId)}
        createLabel={section.hostId === 'local' ? 'Open Folder' : `Open Folder on ${section.label}`} onCreate={async () => { if (section.hostId === 'local') await chooseFolder(); else setFolderHost({ hostId: section.hostId, label: section.label }) }}
        activity={foldersCollapsed ? <DirectoryActivity projects={section.projects} visible={visible} /> : undefined} />
      {paths}
      {!foldersCollapsed ? <SourceFolderNavigation navigation={sourceFolders} onChangeIcon={changeIcon}
        hostId={section.hostId} parentId={section.key} context={section.context} configured={section.projects}
        deviceLabel={section.label} catalog={linked?.catalog} configuredRow={projectRow} visible={visible} meshRoutes={linked?.opened} runtimeId={linked?.runtimeId}
        {...(linked ? { onOpen: linked.open } : {})} /> : null}
      {section.hostId === 'local' && section.projects.length === 0 && sourceProjectCount === 0 && !filtering && !foldersCollapsed ? (
        <div className="workspace-list__empty"><span>Open a folder or create a project to get started.</span></div>
      ) : null}
    </nav>
  }

  return (
    <aside className="sidebar project-rail" {...(railDensity !== 'default' ? { 'data-rail-density': railDensity } : {})}>
      <header className="project-rail-titlebar">
        <SidebarToggleChrome />
        <SpaceCreateMenu onOpenFolder={chooseFolder} onCreateTopicProject={scratch ? () => editTopicProject('create') : undefined} onCreateProjectGroup={() => startGroupAction({})} />
      </header>
      <div className="space-tree-search">
        <ThemeActionSearchIcon size={13} aria-hidden="true" />
        <TextInput
          ref={searchRef}
          type="search"
          aria-label="Find Spaces"
          placeholder="Find a Space…"
          value={query}
          onChange={(event) => changeQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) { event.preventDefault(); changeQuery('') }
          }}
        />
        {query ? (
          <IconButton type="button" aria-label="Clear Space search" title="Clear · Esc"
            onClick={() => { changeQuery(''); searchRef.current?.focus() }}>
            <ThemeActionClearIcon size={12} />
          </IconButton>
        ) : null}
        <button
          className="icon-button"
          onClick={() => void toggleDensity()}
          aria-label={densityControlLabel}
          aria-pressed={railDensity !== 'default'}
          title={densityTitle}
        >{railDensity === 'default' ? <ThemeLayoutRows2Icon size={15} /> : railDensity === 'compact' ? <ThemeLayoutRows3Icon size={15} /> : <ThemeLayoutRows4Icon size={15} />}</button>
      </div>
      <div className="space-tree" ref={treeRef} onKeyDown={navigateSpaceTree}>
        {scratch ? <SpaceTopicsTree workspace={scratch} query={query} icons={icons} onChangeIcon={changeIcon} visible={visible} /> : null}
        <SpaceFolderImages mesh={mesh} filtering={filtering}>
          <ProjectGroupsTree projects={groupProjects} onOpen={openProject} query={query} activeProjectId={selectedProjectId}
            visible={visible}
            onCreate={() => startGroupAction({})} onEdit={editing => startGroupAction({ editing })}
            onDissolve={dissolve => startGroupAction({ dissolve })} />
          {devices.length > 1 || mesh.hasDomains || mesh.issue ? <DeviceDirectoryHeader count={devices.length} observation={mesh} /> : null}
          <div className="space-devices">
            {devices.map(device => <SpaceDeviceSection key={device.key} device={device} observation={mesh}
              configured={device.hostIds.some(id => !!folderSections.get(id)?.projects.length || sourceFolders.byHost.has(id))}
              retained={sourceFolders} onChangeIcon={changeIcon} query={query} renderHost={renderHost}
              matches={!filtering || matchesSpaceQuery(query, device.context) ||
                device.hostIds.some(id => folderSections.get(id)!.projects.some(p => p.overview?.matches || matchesProjectQuery(query, directorySearchContext(device.context, p, config?.appearance?.projectDirectories), p, p.workspaces, undefined, path => displayPath(path, p.hostId)))) ||
                [...device.hostIds, ...device.opened].some(id => sourceFolders.forHost(id, device.context, device.hostIds.length === 1 ? device.hostIds[0] : undefined, device.runtimeId).length > 0)} />)}
          </div>
        </SpaceFolderImages>
        {filtering ? <p className="space-tree-empty space-devices-empty" role="status">No matches in loaded Spaces</p> : null}
      </div>
      <TopicCategoryDialog target={projectEditor} onClose={() => setProjectEditor(null)} returnFocus={() => projectInvoker.current}
        onCreated={category => {
          const current = useAppStore.getState()
          if (!scratch || !current.topicCategories.some(item => item.spaceId === category.spaceId && item.categoryId === category.categoryId && item.hostId === category.hostId)) {
            reportError(new Error('Project saved. Refresh projects to open the original entry.'))
            return
          }
          if (current.activeWorkspaceId !== activeWorkspaceId || current.mainSurface !== mainSurface ||
              current.workbenchSpaceSelection?.spaceId !== workbenchSpaceSelection?.spaceId ||
              current.workbenchSpaceSelection?.regionId !== workbenchSpaceSelection?.regionId) return
          changeQuery('')
          const parent = folderSectionKey(category.hostId)
          if (useAppStore.getState().collapsedProjectGroups[parent]) toggleProjectGroup(parent)
          void openTopicDirectory(scratch, 'topics', category.spaceId, sidebars?.revealTools).catch(reportError)
        }} />
      {folderHost ? <HostFolderDialog {...folderHost} onClose={() => setFolderHost(null)} /> : null}
      {groupDialog ? <ProjectGroupDialog projects={groupProjects} {...groupDialog} related={associations.related}
        observations={associations.observations} onClose={() => setGroupDialog(null)} /> : null}
      <ConfirmationDialog open={dissolveRequest !== null} title="Dissolve project group?" intent="neutral"
        description={dissolveIssue ?? 'Only this group is dissolved. Folders remain in their other groups and original directory entries. Files and sessions stay on their devices.'}
        {...(dissolveRequest ? { subject: dissolveRequest.name } : {})} confirmLabel={dissolveIssue ? 'Retry saving dissolution' : 'Dissolve group'} busy={dissolving}
        onCancel={() => { if (!dissolving) setDissolveRequest(null) }} onConfirm={() => {
          if (!dissolveRequest) return
          setDissolving(true)
          void dissolveProjectGroup(dissolveRequest.groupId).then(result => {
            if (result.diskDurability === 'confirmed') setDissolveRequest(null)
            else setDissolveIssue(`Dissolution is applied here. Saving is unconfirmed: ${result.reason ?? 'The Core save acknowledgement is unavailable.'} Retry saving to confirm it.`)
          }, error => { reportError(error); setDissolveIssue('The group could not be dissolved. Retry saving; original work is retained.') }).finally(() => setDissolving(false))
        }} />
      <SpaceIconPicker target={iconTarget} onClose={() => setIconTarget(null)} returnFocus={() => iconInvoker.current?.isConnected ? iconInvoker.current : null} />
      <ConfirmationDialog
        open={removeRequest !== null}
        title="Remove project view?"
        intent="neutral"
        description={
          removeRequest?.original
            ? `Hide ${removeRequest.name} from this device’s sidebar. The original folder, files, project groups, drafts and running sessions stay in place. Open the folder again to show it here.`
            : removeRequest
            ? `This removes ${removeRequest.name} from the Project Rail only. Its files, layouts, Sessions and running Agents stay untouched.`
            : ''
        }
        {...(removeRequest ? { subject: [removeDevice, displayPath(removeRequest.repoPath, removeRequest.hostId)].filter(Boolean).join(' · ') } : {})}
        confirmLabel="Remove view"
        busy={removing}
        onCancel={() => {
          if (!removing) setRemoveRequest(null)
        }}
        onConfirm={() => void confirmRemoveProject()}
      />
    </aside>
  )
}

function ProjectPresence({ project, hidden, visible, children }: {
  project: SpaceProject
  hidden: ProjectRailNode<SpaceProject>['children'] | undefined
  visible: boolean
  children(sessions: SessionSnapshot[], lastActivityAt: number | null): ReactNode
}) {
  const scope = useMemo(() => hidden ? [project, ...projectRailNodes(hidden).map(node => node.project)] : [project], [hidden, project])
  const sessions = useRailProjectSessions(scope, visible)
  const aggregate = !!hidden || !!project.overview
  const folder = useDirectorySessions(project.workspaces, visible && aggregate)
  const own = aggregate ? folder : sessions
  const lastActivityAt = useMemo(() => folderLastActivityAt(own, Date.now()), [own])
  return children(sessions, lastActivityAt)
}

function DirectoryActivity({ projects, visible }: { projects: readonly SpaceProject[]; visible: boolean }) {
  const sessions = useRailProjectSessions(projects, visible)
  return sessions.some(session => session.kind === 'agent') ? <ProjectActivity compact visible={visible} sessions={sessions} /> : null
}

function ConfiguredDeviceHeader({ hostId, ...props }: ComponentProps<typeof DeviceSectionHeader> & { hostId: string }) {
  const hint = useHostConnectionHint(hostId, props.label, true)
  return <DeviceSectionHeader {...props} labelHint={hint} />
}
