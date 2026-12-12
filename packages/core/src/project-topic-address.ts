import { AgentMuxError } from './errors.js'
import { deriveObjectId, isObjectId } from './object-id.js'

function directoryTopicPath(topicId: string): string | null {
  return isObjectId(topicId) ? `.amux/topics/${topicId}` : null
}

/** Relative to the original directory Zone. Titles and display projects never participate. */
export function projectTopicMaterialsPath(topicId: string): string {
  const path = directoryTopicPath(topicId)
  if (!path) throw new AgentMuxError('Choose an existing directory Topic.', 'INVALID_CONTROL_REQUEST')
  return path
}

export function projectTopicZoneId(topicId: string): string {
  return deriveObjectId('project-topic-zone', topicId)
}

export type ProjectTopicMaterials = { path: string; overview: string; template: boolean }

export function knowledgeOverviewPath(folder: string): string {
  return folder === '.' ? 'README.md' : folder + '/README.md'
}

/** A relative address, independent of ownership, file existence and permission to write. */
export function projectTopicMaterials(source: 'managed' | 'directory', topicId: string): ProjectTopicMaterials | null {
  // A managed Home is already the Topic folder. Its historical ID is never interpolated.
  if (source === 'managed') return { path: '.', overview: 'topic.md', template: false }
  const path = directoryTopicPath(topicId)
  if (!path) return null
  return { path, overview: knowledgeOverviewPath(path), template: true }
}
