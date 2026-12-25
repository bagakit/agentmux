import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { navigationProjectId } from '../lib/inbox-navigation'
import type { SpaceProject } from '../lib/space-projects'
import { projectPathHints, projectPathMatch, type ProjectPathMatch } from '../lib/project-path-hints'
import type { OriginalFolderIndexEntry, OriginalFolderSpace } from '../../../shared/space-mount'
import { useMemo, type ReactNode } from 'react'
import { RailDirectoryEditor } from './RailDirectoryEditor'
import { directorySearchContext, railDirectoryPreferences } from '../lib/rail-directories'
import { filterProjectRail, railDirectoryKey, projectRailTree, type ProjectRailNode } from '@agentmux/client-ui/project-rail-tree'
import { ProjectRailGroups, type ProjectDisclosure } from './ProjectRailGroups'
import { ProjectRailRow } from './ProjectRailRow'
import { folderDirectoryFacts, type FolderDirectoryFact } from '@agentmux/core/space-folder-resources'
import type { SpaceIconTarget } from '../lib/space-object-appearance'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { spaceMountKey } from '../../../shared/space-mount'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { mountedFolder, mountedSpaceInputs, hiddenFromProjectRail } from '../lib/space-mount-view'
import { originalSourceWorkspaceId } from '../lib/original-space-navigation'
import { originalGroupId, projectMemberships, type GroupProject } from '../lib/cross-device-project-groups'
import { originalPathHost, usePathDisplay } from '../hooks/usePathDisplay'
import { matchesProjectQuery } from '../lib/space-tree-navigation'

type SourceFolderFact = Omit<FolderDirectoryFact, 'directory'> & { directory?: FolderDirectoryFact['directory'] | undefined; carrierHostId?: string | undefined }

type SourceProject = { key: string; folders: SourceFolderFact[] }
export type DirectoryEntry = OriginalFolderSpace | OriginalFolderIndexEntry
export type DirectoryCatalog = {
  entries: DirectoryEntry[]
  selected: DirectoryEntry | undefined
  choose(entry: DirectoryEntry, group?: boolean): void
}
export const isBound = (entry: DirectoryEntry): entry is OriginalFolderSpace => 'zoneId' in entry.target
type OriginalProject = SpaceProject & { source?: SourceProject; entry?: DirectoryEntry }
type DirectoryProject = OriginalProject & { mesh?: OriginalProject }
const empty: SpaceProject[] = []

function pathHost(fact: SourceFolderFact) {
  return !fact.carrierHostId || fact.carrierHostId === 'local' ? fact.resource.hostId : originalPathHost(fact.runtimeId, fact.resource.hostId)
}

// Match the displayed tree only for a confirmed single Host. Original targets
// continue to supply icon ownership, filesystem operations and execution.
function sourceHost(fact: SourceFolderFact, hostId: string | undefined, runtimeId: string | undefined) {
  return fact.carrierHostId && fact.carrierHostId !== 'local' && hostId && runtimeId === fact.runtimeId && fact.resource.hostId === 'local'
    ? hostId : pathHost(fact)
}

export function entryDirectory({ target, resource }: DirectoryEntry, hostId: string | undefined, runtimeId: string | undefined) {
  const host = hostId && runtimeId === target.reference.runtimeId && resource.hostId === 'local'
    ? hostId : originalPathHost(target.reference.runtimeId, resource.hostId)
  return { hostId: host, repoPath: resource.path }
}

export function originalGroupProject({ target, resource }: OriginalFolderSpace, hostId = originalPathHost(target.reference.runtimeId, resource.hostId)): GroupProject {
  return { id: originalGroupId(target.reference), name: resource.name, hostId,
    repoPath: resource.repoPath ?? resource.path, original: { target, resource },
    preferredWorkspaceId: originalSourceWorkspaceId(target), workspaces: [] }
}

function matchesSourceProject(displayPath: ReturnType<typeof usePathDisplay>, query: string, context: string, project: SourceProject, group?: { label: string | null; groupPath: string | null }) {
  const first = project.folders[0]!.resource
  return matchesProjectQuery(query, context, { name: first.name, repoPath: first.repoPath ?? first.path },
    project.folders.map(fact => fact.resource), group, path => displayPath(path, pathHost(project.folders[0]!)))
}

function targetFor(fact: SourceFolderFact, hostId = fact.carrierHostId ?? 'local') {
  return { hostId, reference: { runtimeId: fact.runtimeId, spaceId: fact.spaceId }, zoneId: fact.zoneId, workspaceId: fact.resource.id }
}
export function sourceFolderMatchesWorkspace(fact: SourceFolderFact, workspace: Pick<WorkspaceRecord, 'id' | 'hostId' | 'path' | 'repoPath'>): boolean {
  return fact.resource.id === workspace.id && fact.resource.path === workspace.path && (fact.resource.repoPath ?? fact.resource.path) === (workspace.repoPath ?? workspace.path) &&
    (fact.carrierHostId ?? fact.resource.hostId) === workspace.hostId
}
/** Original Core Folder facts are the only ownership source; mounts and paths never create a second project catalogue. */
export function useSourceFolderNavigation(query: string, actions?: {
  remove(project: GroupProject): void
  group(id: string, pending?: GroupProject): void
}) {
  const displayPath = usePathDisplay()
  const groups = useAppStore(state => state.projectGroups)
  const memberships = useMemo(() => projectMemberships(groups), [groups])
  useAppStore(state => state.spaceZoneBindings)
  const config=useAppStore(state=>state.config),inputs=useAppStore(state=>state.mountedSpaceInputs),graph=currentCoreSpatialGraph()
  const owned=useMemo(()=>graph?folderDirectoryFacts(graph):{folders:[],issues:[]},[graph])
  const locals = config?.hosts.filter(host => host.kind === 'local') ?? []
  const carrier = locals.length === 1 ? locals[0] : undefined
  const sourceFacts = useMemo(() => {
    const originals = new Map<string, GroupProject>()
    const folders: SourceFolderFact[] = []
    const ownedKeys = new Map<string, number>()
    const entries = inputs && typeof inputs === 'object' && !Array.isArray(inputs) ? mountedSpaceInputs(inputs) : {}
    const configured = new Map(config?.workspaces.map(w => [w.id, w]))
    function add(fact: SourceFolderFact, key: string, target?: OriginalFolderSpace['target']) {
      const { resource } = fact
      const workspace = configured.get(resource.id)
      const matched = workspace && sourceFolderMatchesWorkspace(fact, workspace)
      if (target && !matched) originals.set(key, originalGroupProject({ target, resource }, pathHost(fact)))
      if (!matched && hiddenFromProjectRail(entries, key)) return
      folders.push(fact)
    }
    for (const fact of owned.folders) {
      const key = spaceMountKey(fact)
      ownedKeys.set(key, (ownedKeys.get(key) ?? 0) + 1)
    }
    for (const fact of owned.folders) {
      const key = spaceMountKey(fact)
      add(fact, key, carrier && ownedKeys.get(key) === 1 ? targetFor(fact, carrier.id) : undefined)
    }
    for (const key of Object.keys(entries)) {
      if (ownedKeys.has(key)) continue
      let folder: OriginalFolderSpace | undefined
      try { folder = mountedFolder(entries, key) }
      catch { continue } // Other persisted operations have their own readers.
      if (!folder) continue
      const { target, resource } = folder
      add({ ...target.reference, zoneId: target.zoneId, resource, carrierHostId: target.hostId }, key, target)
    }
    return { folders, issues: owned.issues, originals }
  }, [owned, inputs, carrier, config?.workspaces])
  const byWorkspace=useMemo(()=>{
    const result=new Map<string,SourceFolderFact[]>()
    for(const fact of sourceFacts.folders){const facts=result.get(fact.resource.id)??[];facts.push(fact);result.set(fact.resource.id,facts)}
    return result
  },[sourceFacts])
  const byHost = useMemo(() => {
    const result = new Map<string, Map<string, SourceProject>>()
    const workspaces = new Map(config?.workspaces.map(workspace => [workspace.id, workspace]))
    for (const fact of sourceFacts.folders) {
      const workspace = workspaces.get(fact.resource.id)
      if (workspace && sourceFolderMatchesWorkspace(fact, workspace)) continue
      const hostId = fact.carrierHostId ?? fact.resource.hostId
      const projects = result.get(hostId) ?? new Map<string, SourceProject>()
      const key = spaceMountKey({ runtimeId: fact.runtimeId, spaceId: fact.spaceId })
      const project: SourceProject = projects.get(key) ?? { key, folders: [] }
      project.folders.push(fact)
      projects.set(key, project)
      result.set(hostId, projects)
    }
    return result
  }, [sourceFacts, config?.workspaces])
  function forHost(hostId: string, context = '', singleHost?: string, runtimeId?: string) {
    const projects = Array.from(byHost.get(hostId)?.values() ?? [])
    if (!query.trim()) return projects
    return projects.filter(project => {
      const fact = project.folders[0]!
      const address = { hostId: sourceHost(fact, singleHost, runtimeId), repoPath: fact.resource.repoPath ?? fact.resource.path }
      return matchesSourceProject(displayPath, query, directorySearchContext(context, address, config?.appearance?.projectDirectories), project)
    })
  }
  const icons = useAppStore(state => state.spaceObjectIcons)
  const settings = config?.appearance?.projectDirectories
  const preferences = useMemo(() => railDirectoryPreferences(config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID),
    settings, icons), [config?.workspaces, settings, icons])
  return { settings, preferences, icons, byHost, forHost, byWorkspace, actions, memberships, originals: sourceFacts.originals, issues: sourceFacts.issues, carrier, query }
}
// A single display row is not a new project or binding. Each route keeps its own
// menu, authorization, workspace identity and open action, even after a failure.
export function deviceProjects(byHost: ReturnType<typeof useSourceFolderNavigation>['byHost'], hostId: string | readonly string[],
  configured: SpaceProject[], catalog?: DirectoryCatalog, meshRoutes?: readonly string[], runtimeId?: string): DirectoryProject[] {
  // Most devices have no loaded Mesh directory. Reuse their existing array so
  // ordinary Sidebar updates do not invalidate the memoized project tree.
  if (typeof hostId === 'string' && !byHost.has(hostId) && !meshRoutes?.length && !catalog?.entries.length) return configured
  const projects: DirectoryProject[] = [...configured]
  const routes = typeof hostId === 'string' ? [hostId, ...meshRoutes ?? []] : hostId
  const seen = new Set<string>()
  for (const route of routes) {
    for (const source of byHost.get(route)?.values() ?? []) {
      if (seen.has(source.key)) continue
      seen.add(source.key)
      const first = source.folders[0]!
      const { resource } = first
      const host = sourceHost(first, typeof hostId === 'string' ? hostId : undefined, runtimeId)
      projects.push({ source, id: JSON.stringify([source.key, first.zoneId]), name: resource.name,
        hostId: host, repoPath: resource.repoPath ?? resource.path, workspaces: [] })
    }
  }
  for (const entry of catalog?.entries ?? []) {
    const { resource, target } = entry
    const id = JSON.stringify([spaceMountKey(target.reference), 'zoneId' in target ? target.zoneId : null])
    const address = entryDirectory(entry, typeof hostId === 'string' ? hostId : undefined, runtimeId)
    projects.push({ entry, id, name: resource.name, ...address, workspaces: [] })
  }
  if (!configured.length || !runtimeId || typeof hostId !== 'string' || hostId === 'local' || projects.length === configured.length) return projects
  const local = new Map<string, DirectoryProject | null>(), remote = new Map<string, DirectoryProject | null>()
  for (const project of projects) {
    if (project.hostId !== hostId) continue
    const map = project.folder ? local : remote
    const path = project.repoPath
    map.set(path, map.has(path) ? null : project)
  }
  const paired = new Map<DirectoryProject, DirectoryProject>()
  for (const [path, ssh] of local) {
    const mesh = remote.get(path)
    if (!ssh || !mesh || ssh.workspaces.length !== 1 || ssh.workspaces[0]?.path !== path) continue
    if (mesh.source) {
      const [first] = mesh.source.folders
      if (mesh.source.folders.length !== 1 || first?.runtimeId !== runtimeId || first.resource.hostId !== 'local' ||
          !first.carrierHostId || !meshRoutes?.includes(first.carrierHostId) || first.resource.path !== path) continue
    } else if (!mesh.entry || !isBound(mesh.entry) || (mesh.entry.resource.repoPath ?? path) !== path) continue
    paired.set(ssh, mesh)
  }
  if (!paired.size) return projects
  const joined = new Set(paired.values())
  return projects.filter(project => !joined.has(project)).map(project => {
    const mesh = paired.get(project)
    return mesh ? { ...project, mesh } : project
  })
}

/** One tree for a confirmed device. The tree key is a resource Host, never the
 * connection path. Only a matching runtime can join its configured SSH host. */
export function SourceFolderNavigation({ navigation, onOpen, onOpenSsh, onChangeIcon, hostId = 'local', parentId = 'space:folders', context: deviceContext = '',
  directory, deviceLabel = deviceContext, catalog, configuredRow, visible = false }: {
  deviceLabel?: string
  catalog?: DirectoryCatalog | undefined
  directory?: DirectoryProject[]
  configuredRow?(node: ProjectRailNode<SpaceProject>, parent: string, disclosure: ProjectDisclosure | undefined, deviceLabel: string, match: ProjectPathMatch, access?: ReactNode): ReactNode
  onOpenSsh?(project: SpaceProject): void
  visible?: boolean
  navigation: ReturnType<typeof useSourceFolderNavigation>
  onChangeIcon?(target: SpaceIconTarget): void
  onOpen?(folder: OriginalFolderSpace): void
  hostId?: string | readonly string[]
  parentId?: string
  context?: string
}) {
  const displayPath = usePathDisplay()
  const { preferences, icons } = navigation
  const currentProject = useAppStore(navigationProjectId)
  const activeWorkspaceId = useAppStore(state => state.activeWorkspaceId)
  const selection = useAppStore(state => state.workbenchSpaceSelection)
  const reportError = useAppStore(state => state.reportError)
  const { tree, projects } = useMemo(() => {
    const projects = directory ?? deviceProjects(navigation.byHost, hostId, empty, catalog)
    const rows = projects.map(project => {
      const hint = preferences.get(railDirectoryKey(project.hostId, project.repoPath))
      return hint?.label || hint?.automatic ? { ...project, name: hint.label || project.name, builtIn: !!hint.automatic } : project
    })
    return { tree: projectRailTree(rows, preferences), projects: rows }
  }, [directory, navigation.byHost, hostId, catalog?.entries, preferences])
  const hints = useMemo(() => projectPathHints(projects.flatMap(project => project.source
    ? project.source.folders.map(fact => ({ name: fact.resource.name, path: displayPath(fact.resource.path, pathHost(fact)) }))
    : [{ name: project.name, path: displayPath(project.repoPath, project.hostId) }])), [projects, displayPath])
  const filtering = Boolean(navigation.query.trim())
  const matching = (context: string) => filterProjectRail(tree, (project, group) => project.source
    ? matchesSourceProject(displayPath, navigation.query, context + ' ' + project.name, project.source, group)
    : project.mesh && matchesProjectQuery(navigation.query, context, project.mesh, [], group, path => displayPath(path, project.hostId)) ||
      project.overview?.matches === true || matchesProjectQuery(navigation.query, context, project, project.entry ? [project.entry.resource] : project.workspaces, group, path => displayPath(path, project.hostId)))
  // A Host ID can contain a project name. Prefer direct results on this device,
  // falling back to the device context for Host-only and mixed queries.
  const direct = filtering ? matching('') : tree
  const context = filtering && !direct.length ? deviceContext : ''
  const groups = context ? matching(context) : direct
  function isCurrentSource(fact: SourceFolderFact) {
    return (activeWorkspaceId === fact.resource.id || activeWorkspaceId === originalSourceWorkspaceId(targetFor(fact))) &&
            selection?.spaceId === fact.spaceId && selection.zoneId === fact.zoneId && selection.sourceRuntimeId === fact.runtimeId
  }
  function open(fact: SourceFolderFact) {
    const carrierHostId = fact.carrierHostId ?? navigation.carrier?.id
    if (!carrierHostId) return
    const folder = { target: targetFor(fact,carrierHostId), resource: fact.resource }
    try {
      if (onOpen) onOpen(folder)
      else useAppStore.getState().openOriginalSpaceLocation(folder)
    } catch (cause) { reportError(cause) }
  }
  return <>
    <RailDirectoryEditor>
    <ProjectRailGroups groups={groups} preferences={preferences}
      current={project => project.source ? project.source.folders.some(isCurrentSource)
        : !!project.mesh?.source?.folders.some(isCurrentSource) || project.workspaces.some(item => item.id === activeWorkspaceId) || !selection?.sourceRuntimeId && project.id === currentProject}
      icons={icons} onChangeIcon={onChangeIcon} parentKey={parentId} filtering={filtering} visible={visible}
      row={(node, parent, disclosure) => {
        const { project, depth } = node
        const alternate = project.mesh
        const retained = alternate?.source?.folders[0]
        const meshActive = retained && isCurrentSource(retained)
        const access = alternate && <span className="project-access" role="group" aria-label={project.name + ' connection'}>
          <button type="button" aria-pressed={!meshActive && project.workspaces[0]?.id === activeWorkspaceId}
            aria-label={'Open ' + project.name + ' via SSH'} onClick={() => onOpenSsh?.(project)}>SSH</button>
          <button type="button" aria-pressed={!!meshActive} aria-busy={!!alternate.entry && catalog?.selected === alternate.entry}
            aria-label={'Open ' + project.name + ' via Mesh'} onClick={() => {
              if (retained) open(retained)
              else if (alternate.entry) catalog?.choose(alternate.entry)
            }}>Mesh</button>
        </span>
        const source = meshActive ? alternate?.source : project.source
        if (!source) {
          const display = (path: string) => displayPath(path, project.hostId)
          const path = display(project.repoPath)
          const match = projectPathMatch(navigation.query, context, { name: project.name, path: project.repoPath },
            path, hints, project.workspaces, display)
          const { entry } = project
          if (!entry || !catalog) return configuredRow?.(node, parent, disclosure, deviceLabel, match, access)
          const { target, resource } = entry
          const choose = !isBound(entry) && navigation.byHost.get(target.hostId)?.has(spaceMountKey(target.reference))
          const folder = { name: choose ? 'Choose workspace…' : project.name,
            hostId: originalPathHost(target.reference.runtimeId, resource.hostId),
            repoPath: isBound(entry) ? entry.resource.repoPath ?? resource.path : resource.path }
          return <ProjectRailRow folder={folder} directory={project} builtIn={project.builtIn} original={entry} path={path} pathHint={match.hint} deviceLabel={deviceLabel}
            icons={icons} onChangeIcon={onChangeIcon} branch={isBound(entry) ? entry.resource.branch ?? null : null}
            navigationId={project.id} parentId={parent} depth={depth} active={false} disclosure={disclosure}
            workspaceId={isBound(entry) ? originalSourceWorkspaceId(entry.target) : project.id} aria-busy={catalog.selected === entry || undefined}
            onClick={() => catalog.choose(entry)}
            {...(navigation.actions ? { onGroupProjects: () => catalog.choose(entry, true) } : {})} />
        }
        return <div className="source-folder-projects" aria-label="Source Folder projects">{source.folders.map((fact, index) => {
          const active = isCurrentSource(fact)
          const { resource } = fact
          const original = navigation.originals.get(source.key)
          const actions = navigation.actions
          const memberships = original ? navigation.memberships.get(original.id) ?? [] : []
          const folder = original ?? { hostId: pathHost(fact), name: resource.name, repoPath: resource.repoPath ?? resource.path }
          const label = alternate ? project.name : preferences.get(railDirectoryKey(project.hostId, project.repoPath))?.label
          const path = displayPath(resource.path, pathHost(fact))
          const carrier = fact.carrierHostId ?? navigation.carrier?.id
          return <ProjectRailRow key={fact.zoneId} directory={project} folder={label ? { ...folder, name: label } : folder} builtIn={project.builtIn} path={path} deviceLabel={deviceLabel}
            {...(carrier ? { original: { target: targetFor(fact, carrier), resource } } : {})}
            pathHint={projectPathMatch(navigation.query, context, resource, path, hints).hint} branch={resource.branch ?? null} icons={icons}
            aria-label={label ?? folder.name} accessory={access} navigationId={alternate ? project.id : JSON.stringify([source.key, fact.zoneId])} parentId={parent} depth={depth}
            active={active} disabled={!carrier}
            disclosure={index === 0 ? disclosure : undefined} workspaceId={originalSourceWorkspaceId(targetFor(fact))}
            onChangeIcon={onChangeIcon}
            data-project-group-reference={memberships.length ? memberships.map(group => group.groupId).join(' ') : undefined}
            {...(original && actions ? { onRemove: () => actions.remove(original), onGroupProjects: () => actions.group(original.id) } : {})}
            detail={memberships.length ? 'In ' + memberships.map(group => group.name).join(', ') : ''} onClick={() => open(fact)} />
        })}</div>
      }} />
    </RailDirectoryEditor>
    {hostId==='local'&&!navigation.carrier&&navigation.byHost.has(hostId)?<p role="status">The original local Source carrier is unconfirmed. Its folders and existing work are retained.</p>:null}
    {hostId==='local'&&navigation.issues.map(issue=><p key={issue.key} role="status">{issue.message}</p>)}
  </>
}
