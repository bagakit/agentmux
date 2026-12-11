import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import { projectDescription } from './project-model.js'
import { directoryIdentity } from './space-identity.js'
import { folderResourceIdentity, isFolderWorkspaceZone, parseFolderDirectoryResource, type FolderDirectoryResource, type FolderResourceIdentity, type FolderSpaceResource } from './space-folder.js'
import type { AgentMuxSpatialGraph } from './spatial-graph.js'

const prefix = 'owned:folder-directory:'
export const folderDirectoryResourceKey = (workspaceId: string): string => prefix + workspaceId
/** Resource identity and the directory observed at admission, not an execution grant. */
export type FolderDirectoryFact = {
  runtimeId: string; resource: FolderSpaceResource; directory: FolderDirectoryResource; spaceId: string; zoneId: string
}
const text = (v: unknown): v is string => typeof v === 'string' && !!v && !v.includes('\0')
type FolderTopology = {
  spaces: Map<string, AgentMuxSpatialGraph['spaces'][number]>
  zones: Map<string, AgentMuxSpatialGraph['zones'][number]>
  bindings: Set<string>
}
export function folderDirectoryFacts(graph: AgentMuxSpatialGraph, topology?: FolderTopology): { folders: FolderDirectoryFact[]; issues: Array<{ key: string; code: string; message: string }> } {
  const folders: FolderDirectoryFact[] = [], issues: Array<{ key: string; code: string; message: string }> = []
  const { spaces, zones, bindings } = topology ?? {
    spaces: new Map(graph.spaces.map(s => [s.spaceId,s])), zones: new Map(graph.zones.map(z => [z.zoneId,z])),
    bindings: new Set(graph.bindings.map(b => JSON.stringify([b.spaceId,b.zoneId])))
  }
  for (const key of Object.keys(graph.resources)) {
    if (!key.startsWith(prefix)) continue
    const value = graph.resources[key]
    try {
      const p = rpcRecord(value, ['runtimeId', 'resource', 'directory', 'spaceId', 'zoneId'], 'SPACE_RESOURCE_UNAVAILABLE')
      const r = rpcRecord(p.resource, ['id', 'hostId', 'path', 'name', 'kind', 'repoPath', 'branch'], 'SPACE_RESOURCE_UNAVAILABLE')
      if (![p.runtimeId, p.spaceId, p.zoneId, r.id, r.hostId, r.path, r.name].every(text) ||
        r.kind !== undefined && typeof r.kind !== 'string' || r.repoPath !== undefined && typeof r.repoPath !== 'string' || r.branch !== undefined && typeof r.branch !== 'string') throw Error('The original Folder resource record is unreadable.')
      const resource = r as FolderSpaceResource, directory = parseFolderDirectoryResource(p.directory, 'SPACE_RESOURCE_UNAVAILABLE'), identity = folderResourceIdentity(resource)
      const space = spaces.get(String(p.spaceId)), zone = zones.get(String(p.zoneId))
      if (key !== folderDirectoryResourceKey(resource.id) || identity.hostId !== directory.hostId || identity.workspacePath !== directory.workspacePath || identity.projectRootPath !== directory.projectRootPath ||
        space?.kind !== 'folder' || space.hostId !== directory.hostId || space.directoryPath !== directory.projectRootPath ||
        zone?.workspaceId !== resource.id || zone.hostId !== directory.hostId || zone.directoryPath !== directory.workspacePath ||
        !bindings.has(JSON.stringify([p.spaceId,p.zoneId]))) throw Error('The original Folder resource no longer matches its Space and Zone. Keep its identities and inspect this resource.')
      folders.push({ runtimeId: p.runtimeId as string, resource: { ...resource, name: space.name }, directory, spaceId: p.spaceId as string, zoneId: p.zoneId as string })
    } catch (cause) { issues.push({ key, code: cause instanceof AgentMuxError ? cause.code : 'SPACE_RESOURCE_UNAVAILABLE', message: cause instanceof Error ? cause.message : String(cause) }) }
  }
  return { folders, issues }
}

/** The same exact workspace bindings feed directory inspection and admission. A retained
 * container can supply an original ID for explicit recovery, never a registration receipt. */
export function folderWorkspaceBindings(graph: AgentMuxSpatialGraph, target: Pick<FolderResourceIdentity, 'hostId' | 'workspacePath'>) {
  const spaces = new Map(graph.spaces.map(space => [space.spaceId, space]))
  const zones = new Map(graph.zones.map(zone => [zone.zoneId, zone]))
  const bindings = new Set<string>(), homes = new Set<string>()
  for (const { spaceId, zoneId } of graph.bindings) {
    bindings.add(JSON.stringify([spaceId, zoneId]))
    if (zones.get(zoneId)?.kind === 'home') homes.add(spaceId)
  }
  const { folders, issues } = folderDirectoryFacts(graph, { spaces, zones, bindings })
  const admissions = new Map(folders.map(fact => [fact.resource.id, fact]))
  const workspaces = graph.bindings.flatMap(({ spaceId, zoneId }) => {
    const space = spaces.get(spaceId), zone = zones.get(zoneId)
    if (!space || !zone || space.topicId !== undefined || zone.hostId !== target.hostId || zone.directoryPath !== target.workspacePath) return []
    const admission = admissions.get(zone.workspaceId)
    if (!isFolderWorkspaceZone(space, zone, admission)) return []
    const retained = space.kind === 'container' && space.projectId === null &&
      (projectDescription(graph, space) || !homes.has(spaceId) && zone.kind === 'directory' && space.directoryPath === zone.directoryPath) &&
      spaceId === directoryIdentity(space.hostId, space.directoryPath)
    return retained || space.kind === 'folder' ? [{ space, zone, admission }] : []
  })
  return { workspaces, issues }
}

/** Preserve only confirmed Source identity on a same-resource layout projection.
 * The caller owns this graph copy; missing, changed and unconfirmed entities stay untouched. */
export function retainFolderDirectoryIdentity(graph: AgentMuxSpatialGraph, previous: AgentMuxSpatialGraph): void {
  const originalSpaces = new Map(previous.spaces.map(space => [space.spaceId,space]))
  const spaces = new Map(graph.spaces.map(space => [space.spaceId,space])), zones = new Map(graph.zones.map(zone => [zone.zoneId,zone]))
  const bindings = new Set(graph.bindings.map(binding => JSON.stringify([binding.spaceId,binding.zoneId])))
  // Older projections may only know the folder or the managed description. Restore the
  // other capability only at the exact same address, without reviving a removed Space.
  for (const space of graph.spaces) {
    const original = originalSpaces.get(space.spaceId)
    if (!original || original.hostId !== space.hostId || original.directoryPath !== space.directoryPath ||
        space.topicId !== undefined || space.kind !== 'folder' && space.kind !== 'container') continue
    const description = projectDescription(previous, original)
    const incoming = projectDescription(graph, space)
    if (description && !incoming && !Object.hasOwn(graph.resources, 'space:' + space.spaceId)) {
      const key = 'space:' + space.spaceId
      graph.resources[key] = previous.resources[key]!
      space.name = original.name
    }
    if ((description || incoming) && original.kind === 'folder' && original.projectId && space.projectId === null) {
      space.kind = original.kind
      space.projectId = original.projectId
    }
  }
  for (const fact of folderDirectoryFacts(previous).folders) {
    const space = spaces.get(fact.spaceId), zone = zones.get(fact.zoneId), original = originalSpaces.get(fact.spaceId)!
    if (space?.hostId !== fact.directory.hostId || space.directoryPath !== fact.directory.projectRootPath ||
        zone?.workspaceId !== fact.resource.id || zone.hostId !== fact.directory.hostId || zone.directoryPath !== fact.directory.workspacePath ||
        !bindings.has(JSON.stringify([fact.spaceId,fact.zoneId]))) continue
    space.kind = original.kind
    space.projectId = original.projectId
  }
}
