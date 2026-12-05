import { AgentMuxError, parseProjectLinks, projectLinkKey, projectMarkdownSections, sameTopicKnowledgeResource,
  type AgentMuxRpcCallContext, type AgentMuxSpatialStateStore, type ProjectLinkChange, type ProjectLinks,
  type ProjectLinksQuery, type ProjectSectionLink } from '@agentmux/core'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { FileReadOwner } from './file-read-owner.js'
import type { WorkspaceRecord } from './content-types.js'
import { zoneFileResource } from './file-resource-model.js'
import { DOCUMENT_MAX_BYTES } from './knowledge-budget.js'

type Graph = Readonly<AgentMuxSpatialGraph>
const storageKey = ({ spaceId, topicZoneId }: ProjectLinksQuery) =>
  'owned:project-links:' + JSON.stringify([spaceId, topicZoneId])

function changed(): never {
  throw new AgentMuxError('Check the original project Topic, link revision and target. Existing links and workfaces are kept.', 'PROJECT_LINK_CHANGED')
}

function current(graph: Graph, { spaceId, topicZoneId }: ProjectLinksQuery): ProjectLinks {
  if (!graph.spaces.some(s => s.spaceId === spaceId && s.kind === 'folder') ||
      !graph.bindings.some(b => b.spaceId === spaceId && b.zoneId === topicZoneId) ||
      !graph.zones.some(z => z.zoneId === topicZoneId && z.projectTopic)) changed()
  const saved = graph.resources[storageKey({ spaceId, topicZoneId })]
  if (saved === undefined) return { spaceId, topicZoneId, revision: 0, links: [] }
  return parseProjectLinks(saved, { spaceId, topicZoneId })
}

// Check the original Zone, even for two worktrees with identical names or branches.
function targetPath(graph: Graph, { spaceId, link }: ProjectLinkChange) {
  const { workspaceId, workspacePath, hostId, zoneId, zonePath } = link.target
  const zone = graph.zones.find(z => z.zoneId === zoneId)
  if (!zone || zone.kind !== 'directory' && zone.kind !== 'worktree' ||
      !graph.bindings.some(b => b.zoneId === zoneId && b.spaceId === spaceId)) changed()
  const mapped = zoneFileResource({ id: workspaceId, path: workspacePath, hostId }, zone, link.kind === 'section' ? link.path : '.')
  if (mapped.directoryPath !== zonePath) changed()
  return mapped.path
}

async function confirmSection(spaceId: string, link: ProjectSectionLink, path: string, files: FileReadOwner, signal?: AbortSignal) {
  const { zoneId, hostId, workspaceId, workspacePath } = link.target
  const read = await files.read({ spaceId, zoneId, path: link.path, expectedResource: { hostId, workspaceId, workspacePath },
    maxBytes: DOCUMENT_MAX_BYTES }, { ...(signal ? { signal } : {}), maxFileBytes: DOCUMENT_MAX_BYTES })
  if (!read.resource || !sameTopicKnowledgeResource(read.resource, link.target) || read.resource.path !== path) changed()
  if (read.result.status !== 'read') throw new AgentMuxError('message' in read.result ? read.result.message :
    'Read the original Markdown document before linking it.', 'PROJECT_SECTION_UNAVAILABLE')
  const sections = projectMarkdownSections(read.result.document.content)
  if (sections.filter(section => section.heading === link.heading).length !== 1)
    throw new AgentMuxError('Choose a unique heading in the original file. The selection is missing or ambiguous.', 'PROJECT_SECTION_UNCONFIRMED')
}

/** A Topic owns only references. Lists and removals remain usable when a target is offline. */
export async function projectLinks(input: ProjectLinksQuery | ProjectLinkChange,
  content: { files: FileReadOwner; workspace(id: string): WorkspaceRecord | undefined },
  spatial: AgentMuxSpatialStateStore, context?: AgentMuxRpcCallContext) {
  const state = await spatial.read()
  if (!state) changed()
  const previous = current(state.graph, input)
  if (!('action' in input)) return previous
  const { spaceId, topicZoneId, link, action, expectedRevision } = input
  const identity = projectLinkKey(link)
  const remaining = previous.links.filter(item => projectLinkKey(item) !== identity)
  if (previous.revision !== expectedRevision || (action === 'add') !== (remaining.length === previous.links.length)) changed()
  if (action === 'add') {
    const path = targetPath(state.graph, input)
    if (link.kind === 'section') await confirmSection(spaceId, link, path, content.files, context?.signal)
    else {
      // A saved workface can still show drafts while its backing disk is unavailable.
      const workspace = content.workspace(link.target.workspaceId)
      if (!workspace || workspace.hostId !== link.target.hostId || workspace.path !== link.target.workspacePath) changed()
    }
  }
  const next = { spaceId, topicZoneId, revision: expectedRevision + 1, links: action === 'add' ? [...remaining, link] : remaining }
  const { diskDurability } = await spatial.commitOwnedResource({ key: storageKey(input), value: next, assertCurrent: async graph => {
    context?.signal?.throwIfAborted()
    await context?.assertCurrent?.()
    if (current(graph, input).revision !== expectedRevision) changed()
    if (action === 'add') targetPath(graph, input)
  } })
  return { ...next, diskDurability }
}
