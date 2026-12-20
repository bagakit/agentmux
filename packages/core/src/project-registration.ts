import { AgentMuxError } from './errors.js'
import { categoryResource, mergeProjectSpace, projectDescription, projectDescriptionSpace, projectTopicClaims, type ProjectGraph } from './project-model.js'
import type { TopicCategory } from './public-rpc-topics.js'
import { folderSpaceFacts, isFolderWorkspaceZone, type FolderSpaceResource } from './space-folder.js'
import type { folderWorkspaceBindings } from './space-folder-resources.js'
import { homeZoneId } from './space-identity.js'

function protectFirstClaim(graph: ProjectGraph, spaceId: string, current: ProjectGraph['spaces'][number] | undefined) {
  const zoneId = homeZoneId(spaceId)
  const saved = graph.resources['zone:' + zoneId]
  if (!saved || typeof saved !== 'object' || Array.isArray(saved) || saved.ownerSpaceId !== spaceId) return
  const home = graph.zones.find(zone => zone.zoneId === zoneId)
  if (!home) return
  // An explicit first-claim marker depends only on the original Home and its content Space.
  // Display bindings cannot turn it into an owner, including bindings added after registration.
  const { unclaimed } = projectTopicClaims({ spaces: current ? [current] : [], zones: [home], bindings: [], resources: graph.resources })
  if (unclaimed.get(zoneId) === spaceId)
    throw new AgentMuxError(`Registering this Project would change the first claim for Home ${zoneId}. Read project ls and assign the original Home with topic move before retrying registration. Files and displays are kept.`,
      'PROJECT_TOPIC_AUTHORITY_CONFLICT')
}

/** Each observation contributes one capability at the original address. Layout and
 * registration share the same identity check and precedence for the description. */
function registerProjectSpace(graph: ProjectGraph, observation: TopicCategory | ProjectGraph['spaces'][number], retained = false): boolean {
  const index = graph.spaces.findIndex(space => space.spaceId === observation.spaceId)
  const current = graph.spaces[index]
  const previous = current && projectDescription(graph, current)
  const description = 'categoryId' in observation
  const next = description ? projectDescriptionSpace(current, observation) : mergeProjectSpace(current, observation)
  if (!next || (description ? previous && previous.categoryId !== observation.categoryId
    : current?.kind === 'container' && !previous && !retained))
    throw new AgentMuxError('The Project observations identify different resources. Inspect the original Space before registering this change.', 'SPACE_RESOURCE_CHANGED')
  if (!previous && !current?.projectId) protectFirstClaim(graph, observation.spaceId, current)
  if (description) {
    // The same observation may have come through a client with a different field order.
    if (previous && previous.title === observation.title && previous.revision === observation.revision &&
        previous.readError === observation.readError && current?.name === next.name && current.issue === next.issue) return false
    graph.resources['space:' + observation.spaceId] = categoryResource(observation)
  } else if (current) {
    // Repeated discovery, including discovery under a new config label, is not a rename.
    if (current.kind === 'folder' && current.projectId) return false
    next.name = current.name
  }
  if (current) graph.spaces[index] = next
  else graph.spaces.push(next)
  return true
}

export function registerProjectDescription(graph: ProjectGraph, category: TopicCategory): boolean {
  return registerProjectSpace(graph, category)
}

type WorkspaceBinding = ReturnType<typeof folderWorkspaceBindings>['workspaces'][number]

export function originalFolderWorkspace(bindings: readonly WorkspaceBinding[], root: string, workspaceId?: string) {
  const originals = bindings.filter(({ space, zone }) => space.directoryPath === root &&
    (workspaceId === undefined || zone.workspaceId === workspaceId))
  if (originals.length > 1)
    throw new AgentMuxError('Several original Folder bindings match this directory. Inspect the original Space and Workspace before registering.', 'SPACE_REGISTRATION_AMBIGUOUS')
  return originals[0]
}

/** Both configured and physically witnessed resources use one Space, Zone and binding update.
 * Only an original admission can supply an older address instead of the canonical pair. */
export function registerFolderWorkspace(graph: ProjectGraph, resource: FolderSpaceResource, original?: WorkspaceBinding) {
  const { space, zone } = folderSpaceFacts(resource)
  if (original?.admission) {
    space.spaceId = original.space.spaceId
    space.projectId = original.space.projectId ?? original.space.spaceId
    zone.zoneId = original.zone.zoneId
  }
  const { spaceId } = space, { zoneId } = zone
  const existing = graph.zones.find(item => item.zoneId === zoneId)
  if (original && (original.space.spaceId !== spaceId || original.zone.zoneId !== zoneId) ||
      existing && (!isFolderWorkspaceZone(space, existing, original?.admission) || existing.kind !== zone.kind ||
        existing.workspaceId !== zone.workspaceId || existing.directoryPath !== zone.directoryPath))
    throw new AgentMuxError('The registered Folder identity contradicts its original Space or Zone. Existing members, names and Runs are retained.', 'SPACE_RESOURCE_CHANGED')
  const bound = graph.bindings.some(item => item.spaceId === spaceId && item.zoneId === zoneId)
  const acquired = registerProjectSpace(graph, space, !!original)
  if (!existing) graph.zones.push(zone)
  if (!bound) graph.bindings.push({ spaceId, zoneId })
  return { spaceId, zoneId, created: acquired || !existing || !bound }
}
