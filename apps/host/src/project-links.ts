import {
  AgentMuxError, legacyProjectLinksResourceKey, parseProjectLinks, projectLinkKeyForSpace,
  projectLinksResourceEquivalent, projectLinksResourceKey, projectMarkdownSections,
  type AgentMuxRpcCallContext, type AgentMuxSpatialStateStore, type ProjectLinkChange, type ProjectLinks,
  type ProjectLinksLegacyOrigin, type ProjectLinksQuery, type ProjectSessionLink, type ProjectSectionLink } from '@agentmux/core'
import { isProjectSpace, projectZoneTopic, type AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { FileReadOwner } from './file-read-owner.js'
import type { WorkspaceRecord } from './content-types.js'
import { confirmsProjectFile, projectFileResource } from './project-resource.js'
import { DOCUMENT_MAX_BYTES } from './knowledge-budget.js'

type Graph = Readonly<AgentMuxSpatialGraph>
type LinkState = { listing: ProjectLinks; storageSpaceId: string; legacyOrigin?: ProjectLinksLegacyOrigin }
type Content = { files: FileReadOwner; workspace(id: string): WorkspaceRecord | undefined }

function changed(): never {
  throw new AgentMuxError('Check the original project Topic, link revision and target. Existing links and workfaces are kept.', 'PROJECT_LINK_CHANGED')
}

// A transfer moves the Topic's own Zone binding. Other targets retain their original Space.
function transferredLinks(graph: Graph, zone: Graph['zones'][number], saved: ProjectLinks, spaceId: string,
  content: Content, knownOrigin: boolean) {
  const source = graph.spaces.find(space => space.spaceId === saved.spaceId)
  const confirmed = knownOrigin && isProjectSpace(graph, source) && source.hostId === zone.hostId && zone.kind !== 'unknown'
  const workspace = content.workspace(zone.workspaceId)
  const existing = new Set(saved.links.map(link => projectLinkKeyForSpace(link, saved.spaceId)))
  let storageSpaceId = spaceId
  const links = saved.links.map(link => {
    const original = link.targetSpaceId === undefined ? { ...link, targetSpaceId: saved.spaceId } : link
    if (!confirmed || link.kind !== 'section' || original.targetSpaceId !== saved.spaceId ||
        link.target.hostId !== zone.hostId || link.target.zoneId !== zone.zoneId ||
        link.target.workspaceId !== zone.workspaceId || link.target.zonePath !== zone.directoryPath) return original
    const moved = { ...link, targetSpaceId: spaceId }
    // Retain both references for individual removal if an explicit destination already exists.
    if (existing.has(projectLinkKeyForSpace(moved, spaceId))) return original
    // An unrelated edit must not erase the origin while the Workspace is unavailable.
    if (!workspace) storageSpaceId = saved.spaceId
    return workspace?.hostId === zone.hostId && workspace.path === link.target.workspacePath ? moved : original
  })
  return { links, storageSpaceId }
}

function current(graph: Graph, { spaceId, topicZoneId }: ProjectLinksQuery, content: Content): LinkState {
  const zone = graph.zones.find(value => value.zoneId === topicZoneId)
  if (!zone || projectZoneTopic(graph, zone)?.ownerSpaceId !== spaceId) changed()
  const stableKey = projectLinksResourceKey(topicZoneId)
  let saved = graph.resources[stableKey]
  const legacyStored = saved === undefined
  let singleLegacyKey: string | undefined
  if (legacyStored) {
    const legacy = Object.entries(graph.resources).filter(([key]) => {
      if (!key.startsWith('owned:project-links:')) return false
      try {
        const value = JSON.parse(key.slice('owned:project-links:'.length)) as unknown
        return Array.isArray(value) && value.length === 2 && value[1] === topicZoneId
      } catch {
        return false
      }
    })
    if (legacy.length > 1 && legacy.slice(1).some(([, value]) => !projectLinksResourceEquivalent(legacy[0]![1], value))) changed()
    saved = legacy[0]?.[1]
    if (legacy.length === 1) singleLegacyKey = legacy[0]![0]
  }
  if (saved === undefined) return { listing: { spaceId, topicZoneId, revision: 0, links: [] }, storageSpaceId: spaceId }
  const storedSpaceId = saved && typeof saved === 'object' && !Array.isArray(saved) &&
    typeof saved.spaceId === 'string' ? saved.spaceId : spaceId
  const parsed = parseProjectLinks(saved, { spaceId: storedSpaceId, topicZoneId })
  const legacyOrigin = parsed.legacyOrigin ?? (legacyStored ? {
    sourceSpaceId: storedSpaceId, sourceRevision: parsed.revision
  } : undefined)
  const knownOrigin = !legacyStored || singleLegacyKey === legacyProjectLinksResourceKey(parsed)
  const { links, storageSpaceId } = spaceId === storedSpaceId ? { links: parsed.links, storageSpaceId: spaceId }
    : transferredLinks(graph, zone, parsed, spaceId, content, knownOrigin)
  return { listing: { spaceId, topicZoneId, revision: parsed.revision, links }, storageSpaceId, ...(legacyOrigin ? { legacyOrigin } : {}) }
}

// Check the original Zone, even for two worktrees with identical names or branches.
function targetSpaceId(graph: Graph, sourceSpaceId: string, targetSpaceId?: string): string {
  const source = graph.spaces.find(value => value.spaceId === sourceSpaceId)
  const target = graph.spaces.find(value => value.spaceId === (targetSpaceId ?? sourceSpaceId))
  if (!source || !isProjectSpace(graph, target) || target.hostId !== source.hostId) changed()
  return target.spaceId
}

function targetResource(graph: Graph, { spaceId, link }: ProjectLinkChange) {
  if (link.kind === 'session') changed()
  const linkedSpaceId = targetSpaceId(graph, spaceId, link.targetSpaceId)
  return projectFileResource(graph, linkedSpaceId, link.target, link.kind === 'section' ? link.path : '.', changed)
}

async function confirmSection(spaceId: string, link: ProjectSectionLink, expected: ReturnType<typeof targetResource>,
  files: FileReadOwner, signal?: AbortSignal) {
  const { zoneId, hostId, workspaceId, workspacePath } = link.target
  const read = await files.read({ spaceId: targetSpaceIdForSection(spaceId, link), zoneId, path: link.path, expectedResource: { hostId, workspaceId, workspacePath },
    maxBytes: DOCUMENT_MAX_BYTES }, { ...(signal ? { signal } : {}), maxFileBytes: DOCUMENT_MAX_BYTES })
  if (!confirmsProjectFile(read.resource, expected)) changed()
  if (read.result.status !== 'read') throw new AgentMuxError('message' in read.result ? read.result.message :
    'Read the original Markdown document before linking it.', 'PROJECT_SECTION_UNAVAILABLE')
  const sections = projectMarkdownSections(read.result.document.content)
  if (sections.filter(section => section.heading === link.heading).length !== 1)
    throw new AgentMuxError('Choose a unique heading in the original file. The selection is missing or ambiguous.', 'PROJECT_SECTION_UNCONFIRMED')
}

function targetSpaceIdForSection(sourceSpaceId: string, link: ProjectSectionLink): string {
  return link.targetSpaceId ?? sourceSpaceId
}

function confirmSession(graph: Graph, sourceSpaceId: string, link: ProjectSessionLink): void {
  const linkedSpaceId = targetSpaceId(graph, sourceSpaceId, link.targetSpaceId)
  const region = graph.regions.find(value => value.regionId === link.target.regionId && value.tabId === link.target.tabId)
  const tab = graph.tabs.find(value => value.tabId === link.target.tabId)
  const layout = graph.layouts[link.target.displayWorkspaceId]
  const group = layout?.groups.find(value => value.id === link.target.groupId)
  const exactOccurrence = Boolean(group?.tabOrder.includes(link.target.tabId))
  if (!region || !tab || !layout || !group || !exactOccurrence ||
      region.kind !== 'agent' || region.agentSessionId !== link.target.agentSessionId ||
      region.runId !== link.target.runId || region.execution?.hostId !== link.target.hostId || tab.zoneId === null ||
      tab.zoneId !== link.target.zoneId ||
      !graph.bindings.some(value => value.spaceId === linkedSpaceId && value.zoneId === tab.zoneId)) changed()
}

/** A Topic owns only references. Lists and removals remain usable when a target is offline. */
export async function projectLinks(input: ProjectLinksQuery | ProjectLinkChange,
  content: Content,
  spatial: AgentMuxSpatialStateStore, context?: AgentMuxRpcCallContext) {
  const state = await spatial.read()
  if (!state) changed()
  const { listing: previous, storageSpaceId, legacyOrigin } = current(state.graph, input, content)
  if (!('action' in input)) return previous
  const { spaceId, topicZoneId, link, action, expectedRevision } = input
  const identity = projectLinkKeyForSpace(link, spaceId)
  const remaining = previous.links.filter(item => projectLinkKeyForSpace(item, spaceId) !== identity)
  if (previous.revision !== expectedRevision || (action === 'add') !== (remaining.length === previous.links.length)) changed()
  if (action === 'add') {
    if (link.kind === 'session') confirmSession(state.graph, spaceId, link)
    else {
      const expected = targetResource(state.graph, input)
      if (link.kind === 'section') await confirmSection(spaceId, link, expected, content.files, context?.signal)
      else {
        // A saved workface can still show drafts while its backing disk is unavailable.
        const workspace = content.workspace(link.target.workspaceId)
        if (!workspace || workspace.hostId !== link.target.hostId || workspace.path !== link.target.workspacePath) changed()
      }
    }
  }
  // New implicit links still refer to the caller's current Space when the stored origin is older.
  const added = storageSpaceId !== spaceId && link.targetSpaceId === undefined ? { ...link, targetSpaceId: spaceId } : link
  const next = { spaceId: storageSpaceId, topicZoneId, revision: expectedRevision + 1,
    links: action === 'add' ? [...remaining, added] : remaining, ...(legacyOrigin ? { legacyOrigin } : {}) }
  const { diskDurability } = await spatial.commitOwnedResource({ key: projectLinksResourceKey(topicZoneId), value: next, assertCurrent: async graph => {
    context?.signal?.throwIfAborted()
    await context?.assertCurrent?.()
    if (current(graph, input, content).listing.revision !== expectedRevision) changed()
    if (action === 'add' && input.link.kind !== 'session') targetResource(graph, input)
    if (action === 'add' && input.link.kind === 'session') confirmSession(graph, input.spaceId, input.link)
  } })
  const { legacyOrigin: _legacyOrigin, ...publicNext } = next
  return { ...publicNext, spaceId, diskDurability }
}
