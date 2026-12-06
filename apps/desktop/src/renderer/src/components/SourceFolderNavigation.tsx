import type { TopicProject } from './TopicProjectEntry'
import { projectPathHints, projectPathHint } from '../lib/project-path-hints'
import type { OriginalFolderIndexEntry, OriginalFolderSpace } from '../../../shared/space-mount'
import { useMemo, type ReactNode } from 'react'
import { filterProjectRail, projectRailTree, type WorkspaceProject, type ProjectRailNode } from '../lib/workspace-projects'
import { ProjectRailGroups, type ProjectDisclosure } from './ProjectRailGroups'
import { ProjectRailRow } from './ProjectRailRow'
import { folderDirectoryFacts, type FolderDirectoryFact } from '@agentmux/core/space-folder-resources'
import type { SpaceIconTarget } from '../lib/space-object-appearance'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { spaceMountKey } from '../../../shared/space-mount'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { mountedFolder, mountedSpaceInputs, hiddenFromProjectRail } from '../lib/space-mount-view'
import { originalSourceWorkspaceId } from '../lib/original-space-navigation'
import { originalGroupId, projectGroupsFor, type GroupProject } from '../lib/cross-device-project-groups'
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
type DirectoryProject = WorkspaceProject & { source?: SourceProject; entry?: DirectoryEntry }

function rowName(project: DirectoryProject, topics?: ReadonlyMap<string, TopicProject>) {
  return project.entry || project.source ? project.name : topics?.get(project.id)?.category.title ?? project.name
}
const empty: WorkspaceProject[] = []

function pathHost(fact: SourceFolderFact) {
  return !fact.carrierHostId || fact.carrierHostId === 'local' ? fact.resource.hostId : originalPathHost(fact.runtimeId, fact.resource.hostId)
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
  group(id: string): void
}) {
  const displayPath = usePathDisplay()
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
      if (target && !matched) {
        const hostId = pathHost(fact)
        originals.set(key, { id: originalGroupId(target.reference), name: resource.name, hostId,
          repoPath: resource.repoPath ?? resource.path, original: { target, resource },
          preferredWorkspaceId: originalSourceWorkspaceId(target), workspaces: [] })
      }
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
  function forHost(hostId: string, context = '') {
    const projects = Array.from(byHost.get(hostId)?.values() ?? [])
    if (!query.trim()) return projects
    return projects.filter(project => matchesSourceProject(displayPath, query, context, project))
  }
  return { byHost, forHost, byWorkspace, actions, originals: sourceFacts.originals, issues: sourceFacts.issues, carrier, query }
}
/** One tree for a confirmed device. The tree key is a resource Host, never the
 * connection path. Only a matching runtime can join its configured SSH host. */
export function SourceFolderNavigation({ navigation, onOpen, onChangeIcon, hostId = 'local', parentId = 'space:folders', context = '',
  configured = empty, deviceLabel = context, catalog, configuredRow, topicProjects, visible = false, meshRoutes, runtimeId }: {
  deviceLabel?: string
  catalog?: DirectoryCatalog | undefined
  configured?: WorkspaceProject[]
  topicProjects?: ReadonlyMap<string, TopicProject>
  configuredRow?(node: ProjectRailNode, parent: string, disclosure: ProjectDisclosure | undefined, deviceLabel: string, pathHint: string | undefined): ReactNode
  visible?: boolean
  meshRoutes?: readonly string[] | undefined
  runtimeId?: string | undefined
  navigation: ReturnType<typeof useSourceFolderNavigation>
  onChangeIcon?(target: SpaceIconTarget): void
  onOpen?(folder: OriginalFolderSpace): void
  hostId?: string | readonly string[]
  parentId?: string
  context?: string
}) {
  const displayPath = usePathDisplay()
  const projectGroups = useAppStore(state => state.projectGroups)
  const icons = useAppStore(state => state.spaceObjectIcons)
  const activeWorkspaceId = useAppStore(state => state.activeWorkspaceId)
  const selection = useAppStore(state => state.workbenchSpaceSelection)
  const reportError = useAppStore(state => state.reportError)
  const { tree, projects } = useMemo(() => {
    const projects: DirectoryProject[] = [...configured]
    const routes = typeof hostId === 'string' ? [hostId, ...meshRoutes ?? []] : hostId
    const seen = new Set<string>()
    for (const route of routes) {
      for (const source of navigation.byHost.get(route)?.values() ?? []) {
        if (seen.has(source.key)) continue
        seen.add(source.key)
        const first = source.folders[0]!
        const { resource, carrierHostId } = first
        const local = !carrierHostId || carrierHostId === 'local'
        const host = local ? resource.hostId
          : typeof hostId === 'string' && runtimeId === first.runtimeId && resource.hostId === 'local'
            ? hostId : pathHost(first)
        projects.push({ source, id: JSON.stringify([source.key, first.zoneId]), name: resource.name,
          hostId: host, repoPath: resource.repoPath ?? resource.path, workspaces: [], preferredWorkspaceId: resource.id })
      }
    }
    for (const entry of catalog?.entries ?? []) {
      const { resource, target } = entry
      const id = JSON.stringify([spaceMountKey(target.reference), 'zoneId' in target ? target.zoneId : null])
      const host = typeof hostId === 'string' && runtimeId === target.reference.runtimeId && resource.hostId === 'local'
        ? hostId : originalPathHost(target.reference.runtimeId, resource.hostId)
      projects.push({ entry, id, name: resource.name, hostId: host, repoPath: resource.path, workspaces: [],
        preferredWorkspaceId: isBound(entry) ? originalSourceWorkspaceId(entry.target) : id })
    }
    return { tree: projectRailTree(projects), projects }
  }, [navigation.byHost, configured, hostId, meshRoutes, runtimeId, catalog?.entries])
  const hints = useMemo(() => projectPathHints(projects.flatMap(project => project.source
    ? project.source.folders.map(fact => ({ name: fact.resource.name, path: displayPath(fact.resource.path, pathHost(fact)) }))
    : [{ name: rowName(project, topicProjects), path: displayPath(project.repoPath, project.hostId) }])), [projects, displayPath, topicProjects])
  const filtering = Boolean(navigation.query.trim())
  const groups = filtering ? filterProjectRail(tree, (project, group) => project.source
    ? matchesSourceProject(displayPath, navigation.query, context, project.source, group)
    : (!project.entry && topicProjects?.get(project.id)?.matches === true) || matchesProjectQuery(navigation.query, context, project, project.entry ? [project.entry.resource] : project.workspaces, group, path => displayPath(path, project.hostId))) : tree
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
    <ProjectRailGroups groups={groups} parentKey={parentId} filtering={filtering} visible={visible}
      row={(node, parent, disclosure) => {
        const { project, depth } = node
        const source = project.source
        if (!source) {
          const display = (path: string) => displayPath(path, project.hostId)
          const path = display(project.repoPath)
          const hint = projectPathHint(navigation.query, context, { name: rowName(project, topicProjects), path: project.repoPath },
            path, hints, project.workspaces, display)
          const { entry } = project
          if (!entry || !catalog) return configuredRow?.(node, parent, disclosure, deviceLabel, hint)
          const { target, resource } = entry
          const choose = !isBound(entry) && navigation.byHost.get(target.hostId)?.has(spaceMountKey(target.reference))
          const folder = { name: choose ? 'Choose workspace…' : resource.name,
            hostId: originalPathHost(target.reference.runtimeId, resource.hostId),
            repoPath: isBound(entry) ? entry.resource.repoPath ?? resource.path : resource.path }
          return <ProjectRailRow folder={folder} original={entry} path={path} pathHint={hint} deviceLabel={deviceLabel}
            icons={icons} onChangeIcon={onChangeIcon} branch={isBound(entry) ? entry.resource.branch ?? null : null}
            navigationId={project.id} parentId={parent} depth={depth} active={false} disclosure={disclosure}
            workspaceId={project.preferredWorkspaceId} aria-busy={catalog.selected === entry || undefined}
            onClick={() => catalog.choose(entry)}
            {...(navigation.actions ? { onGroupProjects: () => catalog.choose(entry, true) } : {})} />
        }
        return <div className="source-folder-projects" aria-label="Source Folder projects">{source.folders.map((fact, index) => {
          const active = (activeWorkspaceId === fact.resource.id || activeWorkspaceId === originalSourceWorkspaceId(targetFor(fact))) &&
            selection?.spaceId === fact.spaceId && selection.zoneId === fact.zoneId && selection.sourceRuntimeId === fact.runtimeId
          const { resource } = fact
          const original = navigation.originals.get(source.key)
          const actions = navigation.actions
          const memberships = original ? projectGroupsFor(projectGroups, original.id) : []
          const folder = original ?? { hostId: pathHost(fact), name: resource.name, repoPath: resource.repoPath ?? resource.path }
          const path = displayPath(resource.path, pathHost(fact))
          const carrier = fact.carrierHostId ?? navigation.carrier?.id
          return <ProjectRailRow key={fact.zoneId} folder={folder} path={path} deviceLabel={deviceLabel}
            {...(carrier ? { original: { target: targetFor(fact, carrier), resource } } : {})}
            pathHint={projectPathHint(navigation.query, context, resource, path, hints)} branch={resource.branch ?? null} icons={icons}
            navigationId={JSON.stringify([source.key, fact.zoneId])} parentId={parent} depth={depth}
            active={active} disabled={!carrier}
            disclosure={index === 0 ? disclosure : undefined} workspaceId={originalSourceWorkspaceId(targetFor(fact))}
            onChangeIcon={onChangeIcon}
            data-project-group-reference={memberships.length ? memberships.map(group => group.groupId).join(' ') : undefined}
            {...(original && actions ? { onRemove: () => actions.remove(original), onGroupProjects: () => actions.group(original.id) } : {})}
            detail={memberships.length ? 'In ' + memberships.map(group => group.name).join(', ') : ''} onClick={() => open(fact)} />
        })}</div>
      }} />
    {hostId==='local'&&!navigation.carrier&&navigation.byHost.has(hostId)?<p role="status">The original local Source carrier is unconfirmed. Its folders and existing work are retained.</p>:null}
    {hostId==='local'&&navigation.issues.map(issue=><p key={issue.key} role="status">{issue.message}</p>)}
  </>
}
