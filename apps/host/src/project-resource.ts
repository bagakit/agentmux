import { sameTopicKnowledgeResource, type TopicKnowledgeResource } from '@agentmux/core/control'
import type { FileReadResource } from '@agentmux/core/files'
import { isProjectSpace, projectZoneTopic, type ProjectGraph } from '@agentmux/core/spatial-graph'
import { zoneFileResource, zoneFilePath } from './file-resource-model.js'
import { SCRATCH_WORKSPACE_ID, scratchTopicLogicalPath } from './mote-topic-model.js'

/** Predict the Files receipt from the original binding. Only Files can confirm a physical directory. */
export function projectFileResource(graph: ProjectGraph, spaceId: string, resource: TopicKnowledgeResource,
  path: string, changed: () => never): FileReadResource {
  const { hostId, workspaceId, workspacePath, zoneId, zonePath } = resource
  const space = graph.spaces.find(value => value.spaceId === spaceId)
  const zone = graph.zones.find(value => value.zoneId === zoneId)
  if (!isProjectSpace(graph, space) || space.hostId !== hostId ||
      !zone || zone.hostId !== hostId || zone.workspaceId !== workspaceId || zone.directoryPath !== zonePath ||
      !graph.bindings.some(value => value.spaceId === spaceId && value.zoneId === zoneId)) changed()

  if (zone.kind === 'home') {
    const topic = projectZoneTopic(graph, zone)
    if (topic?.source !== 'managed' || workspaceId !== SCRATCH_WORKSPACE_ID) changed()
    const name = scratchTopicLogicalPath({ path: workspacePath }, { id: topic.topicId, directoryPath: zonePath })
    if (!name) changed()
    // Relocated homes retain their logical Files address. Never pass the physical path as a workspace.
    if (zonePath !== workspacePath.replace(/\/+$/u, '') + '/' + name)
      return { ...resource, path: zoneFilePath(name, path), logicalDirectory: name }
  } else if (zone.kind !== 'directory' && zone.kind !== 'worktree') changed()
  const mapped = zoneFileResource({ id: workspaceId, hostId, path: workspacePath }, zone, path)
  if (mapped.directoryPath !== zonePath) changed()
  return { ...resource, path: mapped.path }
}

export function confirmsProjectFile(actual: FileReadResource | null, expected: FileReadResource): boolean {
  return !!actual && sameTopicKnowledgeResource(actual, expected) &&
    actual.path === expected.path && actual.logicalDirectory === expected.logicalDirectory
}
