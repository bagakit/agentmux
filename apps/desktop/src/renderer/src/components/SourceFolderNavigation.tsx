import type { OriginalFolderSpace } from '../../../shared/space-mount'
import { useMemo } from 'react'
import { filterProjectRail, projectRailTree } from '../lib/workspace-projects'
import { ProjectRailGroups } from './ProjectRailGroups'
import { ProjectRailRow } from './ProjectRailRow'
import { folderDirectoryFacts, type FolderDirectoryFact } from '@agentmux/core/space-folder-resources'
import type { SpaceIconTarget } from '../lib/space-object-appearance'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { spaceMountKey } from '../../../shared/space-mount'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { mountedSpaceInput, mountedSpaceInputs, mountedSpaceTarget } from '../lib/space-mount-view'
import { originalSourceWorkspaceId } from '../lib/original-space-navigation'
import { originalGroupId, projectGroupsFor, type GroupProject } from '../lib/cross-device-project-groups'
import { matchesProjectQuery } from '../lib/space-tree-navigation'

type SourceFolderFact = Omit<FolderDirectoryFact, 'directory'> & { directory?: FolderDirectoryFact['directory'] | undefined; carrierHostId?: string | undefined }

type SourceProject = { key: string; folders: SourceFolderFact[] }

function matchesSourceProject(query: string, context: string, project: SourceProject) {
  const first = project.folders[0]!.resource
  return matchesProjectQuery(query, context, { name: first.name, repoPath: first.repoPath ?? first.path },
    project.folders.map(fact => fact.resource))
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
  useAppStore(state => state.spaceZoneBindings)
  const config=useAppStore(state=>state.config),inputs=useAppStore(state=>state.mountedSpaceInputs),graph=currentCoreSpatialGraph()
  const owned=useMemo(()=>graph?folderDirectoryFacts(graph):{folders:[],issues:[]},[graph])
  const sourceFacts=useMemo(()=>{
    const originals = new Map<string, GroupProject>()
    const folders: SourceFolderFact[]=[...owned.folders],known=new Set(folders.map(fact=>JSON.stringify([fact.runtimeId,fact.spaceId,fact.zoneId,fact.resource.id])))
    try { for(const key of Object.keys(mountedSpaceInputs(inputs))) {
      try {
        const target = mountedSpaceTarget(inputs, key), input = target && mountedSpaceInput(inputs, key), resource = input?.resource
        if(!target||!resource||target.workspaceId!==resource.id)continue
        const identity=JSON.stringify([target.reference.runtimeId,target.reference.spaceId,target.zoneId,resource.id])
        if(known.has(identity))continue
        const hostId = target.hostId === 'local' ? resource.hostId : JSON.stringify([target.reference.runtimeId, resource.hostId])
        originals.set(key, { id: originalGroupId(target.reference), name: resource.name, hostId,
          repoPath: resource.repoPath ?? resource.path, original: { target, resource },
          preferredWorkspaceId: originalSourceWorkspaceId(target), workspaces: [] })
        if (input.hiddenFromProjectRail) continue
        known.add(identity);folders.push({runtimeId:target.reference.runtimeId,spaceId:target.reference.spaceId,zoneId:target.zoneId,resource,carrierHostId:target.hostId})
      } catch { /* This opaque entry stays untouched; other original Folder facts remain navigable. */ }
    } } catch { /* Unreadable private fragments stay opaque and never become project ownership guesses. */ }
    return {folders,issues:owned.issues,originals}
  },[owned,inputs])
  const locals=config?.hosts.filter(host=>host.kind==='local')??[],carrier=locals.length===1?locals[0]:undefined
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
    return projects.filter(project => matchesSourceProject(query, context, project))
  }
  return { byHost, forHost, byWorkspace, actions, originals: sourceFacts.originals, issues: sourceFacts.issues, carrier, query }
}
/** Unconfigured Core-owned Folders join the same ordinary project partition and WorkspaceWorkbench. */
export function SourceFolderNavigation({ navigation, onOpen, onChangeIcon, hostId = 'local', parentId = 'space:folders', context = '' }: {
  navigation: ReturnType<typeof useSourceFolderNavigation>
  onChangeIcon?(target: SpaceIconTarget): void
  onOpen?(folder: OriginalFolderSpace): void
  hostId?: string | readonly string[]
  parentId?: string
  context?: string
}) {
  const projectGroups = useAppStore(state => state.projectGroups)
  const icons = useAppStore(state => state.spaceObjectIcons)
  const activeWorkspaceId = useAppStore(state => state.activeWorkspaceId)
  const selection = useAppStore(state => state.workbenchSpaceSelection)
  const reportError = useAppStore(state => state.reportError)
  // A device can be reached by multiple signed routes. Compare only directories
  // owned by the same Runtime and resource Host, retaining each original route.
  const tree = useMemo(() => {
    const routes = typeof hostId === 'string' ? [hostId] : hostId
    return projectRailTree(routes.flatMap(route => Array.from(navigation.byHost.get(route)?.values() ?? [], project => {
      const first = project.folders[0]!
      return { ...project, id: JSON.stringify([project.key, first.zoneId]),
        hostId: JSON.stringify([first.runtimeId, first.resource.hostId]),
        repoPath: first.resource.repoPath ?? first.resource.path }
    })))
  }, [navigation.byHost, hostId])
  const filtering = Boolean(navigation.query.trim())
  const groups = filtering ? filterProjectRail(tree, project => matchesSourceProject(navigation.query, context, project)) : tree
  function open(fact: SourceFolderFact) {
    const carrierHostId = fact.carrierHostId ?? navigation.carrier?.id
    if (!carrierHostId) return
    const folder = { target: targetFor(fact,carrierHostId), resource: fact.resource }
    try {
      if (onOpen) onOpen(folder)
      else useAppStore.getState().openOriginalSpaceLocation(folder)
    } catch (cause) { reportError(cause) }
  }
  return <div className="source-folder-projects" aria-label="Source Folder projects">
    <ProjectRailGroups groups={groups} parentKey={parentId} filtering={filtering} visible={false}
      row={({ project, depth }, parent, disclosure) => {
        return project.folders.map((fact, index) => {
          const active = (activeWorkspaceId === fact.resource.id || activeWorkspaceId === originalSourceWorkspaceId(targetFor(fact))) &&
            selection?.spaceId === fact.spaceId && selection.zoneId === fact.zoneId && selection.sourceRuntimeId === fact.runtimeId
          const { resource } = fact
          const original = navigation.originals.get(project.key)
          const actions = navigation.actions
          const memberships = original ? projectGroupsFor(projectGroups, original.id) : []
          const folder = original ?? { hostId: resource.hostId, name: resource.name, repoPath: resource.repoPath ?? resource.path }
          return <ProjectRailRow key={fact.zoneId} folder={folder} path={resource.path} branch={resource.branch ?? null} icons={icons}
            navigationId={JSON.stringify([project.key, fact.zoneId])} parentId={parent} depth={depth}
            active={active} disabled={!(fact.carrierHostId ?? navigation.carrier?.id)}
            disclosure={index === 0 ? disclosure : undefined} workspaceId={originalSourceWorkspaceId(targetFor(fact))}
            onChangeIcon={onChangeIcon}
            data-project-group-reference={memberships.length ? memberships.map(group => group.groupId).join(' ') : undefined}
            {...(original && actions ? { onRemove: () => actions.remove(original), onGroupProjects: () => actions.group(original.id) } : {})}
            title={`${memberships.length ? 'In ' + memberships.map(group => group.name).join(', ') + '\n' : ''}${resource.path} · Source ${fact.runtimeId}`} onClick={() => open(fact)} />
        })
      }} />
    {hostId==='local'&&!navigation.carrier&&navigation.byHost.has(hostId)?<p role="status">The original local Source carrier is unconfirmed. Its folders and existing work are retained.</p>:null}
    {hostId==='local'&&navigation.issues.map(issue=><p key={issue.key} role="status">{issue.message}</p>)}
  </div>
}
