import { AgentMuxError } from '@agentmux/core'
import { inboxProjectTitle, inboxCandidateZoneIds, planInboxBindings, projectDescription, registerProjectDescription,
  type AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { TopicCategory } from '@agentmux/core/control'
import type { WorkspaceRecord } from './content-types.js'
import { needsInboxTitleUpgrade, type TopicKnowledgeOwner } from './topic-knowledge.js'

export type InboxUpgrade = {
  status: 'planned' | 'updated'
  spaceId: string
  zoneIds: string[]
  create: boolean
  rename: boolean
}

/** Plan from the original graph and directory. Opening a fresh installation creates nothing. */
export async function prepareInbox(graph: AgentMuxSpatialGraph, workspace: WorkspaceRecord,
  expected: TopicCategory, topics: TopicKnowledgeOwner) {
  const scope = { workspaceId: workspace.id, workspacePath: workspace.path, hostId: workspace.hostId }
  const { spaceId, categoryId } = expected
  const existing = graph.spaces.find(s => s.spaceId === spaceId)
  const candidates = inboxCandidateZoneIds(graph, scope)
  if (!existing && !candidates.length) return
  const description = existing && projectDescription(graph, existing)
  if (!description && !candidates.length) return
  if (description ? description.categoryId !== categoryId : Object.hasOwn(graph.resources, 'space:' + spaceId))
    throw new AgentMuxError('A different project already uses the Inbox directory.', 'SPACE_RESOURCE_CHANGED')
  function validate(current: TopicCategory | undefined) {
    if (!current || current.readError || current.categoryId !== categoryId || current.spaceId !== spaceId ||
        current.hostId !== scope.hostId || current.directoryPath !== expected.directoryPath)
      throw new AgentMuxError('Restore the original Inbox description and retry. Existing work remains available.', 'TOPIC_CATEGORY_UNAVAILABLE')
    return current
  }
  const original = await topics.readInbox()
  const category = original || description ? validate(original) : expected
  if (description && existing && (inboxProjectTitle(categoryId, existing.name) !== category.title ||
      description.title !== category.title))
    throw new AgentMuxError('The Inbox title differs from its original Project. Confirm the name before upgrading.', 'SPACE_RESOURCE_CHANGED')
  const rename = !!original && needsInboxTitleUpgrade(original)
  if (!candidates.length && !rename && description?.revision === category.revision && existing?.name === category.title) return
  // Validate the destination before any file creation or title change.
  const draft = { ...graph, spaces: [...graph.spaces], resources: { ...graph.resources } }
  registerProjectDescription(draft, category)
  const plan = planInboxBindings(draft, { ...scope, spaceId })
  const receipt: InboxUpgrade = { status: 'planned', spaceId, zoneIds: plan.zoneIds, create: !original, rename }
  return { receipt, async apply(confirm: () => Promise<void>) {
    await confirm()
    const saved = validate(!original ? await topics.ensureDefaultCategoryContent()
      : rename ? await topics.upgradeInboxTitle(original, confirm) : await topics.readInbox())
    if (original && !rename && saved.revision !== original.revision)
      throw new AgentMuxError('The Inbox description changed. Inspect its original contents and retry.', 'TOPIC_CONTENT_CONFLICT')
    registerProjectDescription(plan.graph, saved)
    return plan.graph
  } }
}
