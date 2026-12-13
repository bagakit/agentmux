import type { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { projectCatalog, type ProjectCatalog } from '@agentmux/core/spatial-graph'
import type { TopicCategory, TopicMethod, TopicResult } from '@agentmux/core/control'
import type { WorkspaceRecord } from './content-types.js'
import { ScratchTopics } from './mote-resources.js'
import { SCRATCH_WORKSPACE_ID, scratchTopicPhysicalPath } from './mote-topic-model.js'
import { OrdinaryWorkspaceFiles } from './ordinary-files.js'
import { isKnowledgeTopic, topicContentZoneId } from './topic-categories.js'
import { TopicKnowledgeOwner } from './topic-knowledge.js'
import { TopicSpatialOwner } from './topic-spatial-owner.js'
import { maintainTopicIndex } from './topic-storage-index.js'

type Options = {
  state: AgentMuxSpatialStateStore
  workspace: WorkspaceRecord
  execute: boolean
  expectedRevision?: number
  surveyZoneIds?: ReadonlySet<string>
  files?: OrdinaryWorkspaceFiles
}
type IndexResult = { categoryId: string; status: Awaited<ReturnType<typeof maintainTopicIndex>> }

function managedMembers(catalog: ProjectCatalog, category: TopicCategory, workspace: WorkspaceRecord) {
  const project = catalog.projects.find(p => p.spaceId === category.spaceId)
  if (!project || project.categoryId !== category.categoryId || project.hostId !== workspace.hostId ||
    project.directoryPath !== category.directoryPath) throw new Error('The original Project directory is unconfirmed.')
  const bound = catalog.topics.filter(t => t.source === 'managed' && t.spaceIds.includes(category.spaceId))
  if (bound.some(t => t.ownerSpaceId === null || t.workspaceId !== workspace.id || t.hostId !== workspace.hostId))
    throw new Error('The original Topic ownership or Host is unconfirmed. The existing Project index is retained.')
  return bound.filter(t => t.ownerSpaceId === category.spaceId)
    .map(({ topicId, zoneId, directoryPath }) => ({ topicId, zoneId, directoryPath }))
    .sort((a, b) => a.zoneId.localeCompare(b.zoneId))
}

/** Upgrade only established Homes. The optional directory is derived from the committed owner. */
export async function upgradeTopicStorage({ state, workspace, execute, expectedRevision, surveyZoneIds, files = new OrdinaryWorkspaceFiles() }: Options,
  affected?: ReadonlySet<string>) {
  if (workspace.id !== SCRATCH_WORKSPACE_ID || workspace.hostId !== 'local')
    throw new Error('Choose the original local Topics workspace.')
  const scratch = new ScratchTopics({ files })
  const topics = new TopicKnowledgeOwner(scratch, files, () => workspace)
  const spatial = new TopicSpatialOwner({ state, workspace: () => workspace, inbox: topics,
    topics: () => topics.listTopicSnapshots(), categories: () => topics.listCategories(),
    ensureDefaultCategory: () => topics.ensureDefaultCategoryContent() })
  // Keep the plan, index membership and revision on one observation, including an absent graph.
  const preview = execute ? undefined : await state.read()
  // A completed creation or move already wrote the owner. Refresh only affected projects.
  const owners: Awaited<ReturnType<typeof spatial.upgradeImplicitOwners>> = affected
    ? { upgraded: [], pending: [], issues: [] }
    : await spatial.upgradeImplicitOwners(execute, expectedRevision, surveyZoneIds && { read: async () => surveyZoneIds }, preview)
  const current = preview === undefined ? await state.read() : preview
  const indexes: IndexResult[] = []
  const result = { ...owners, revision: current?.revision ?? 0, indexes }
  if (!current) return result

  const catalog = projectCatalog(current.graph)
  const unresolved = new Set(owners.issues.map(issue => issue.topicId))
  const categories = new Map((await topics.listCategories()).map(c => [c.spaceId, c]))
  for (const project of catalog.projects) {
    if (!project.categoryId || project.hostId !== workspace.hostId || (affected && !affected.has(project.spaceId))) continue
    if (unresolved.has(project.categoryId) || catalog.topics.some(t => unresolved.has(t.topicId) && t.spaceIds.includes(project.spaceId))) continue
    const category = categories.get(project.spaceId)
    try {
      if (!category || category.readError) throw new Error('Restore the original Project description and retry.')
      const members = managedMembers(catalog, category, workspace)
      const entries = []
      for (const member of members) {
        const home = await scratch.read(workspace, member.topicId)
        if (!home || home.readError || !isKnowledgeTopic(home) || !member.directoryPath ||
            topicContentZoneId(workspace, home) !== member.zoneId ||
            (scratchTopicPhysicalPath(workspace, home) !== member.directoryPath &&
              !home.confirmedDirectoryPaths?.includes(member.directoryPath))) {
          result.issues.push({ topicId: member.topicId, message: 'The original Topic folder is unconfirmed. Check its files before retrying.' })
          continue
        }
        entries.push({ topicId: home.id, title: home.title, directoryPath: scratchTopicPhysicalPath(workspace, home) })
      }
      // An incomplete observation must not erase a previously published link.
      if (entries.length !== members.length) continue
      const confirm = async () => {
        const live = await state.read()
        if (!live || (live.revision !== current.revision &&
          JSON.stringify(managedMembers(projectCatalog(live.graph), category, workspace)) !== JSON.stringify(members)))
          throw new Error('Project membership changed. Refresh the original Project before updating its index.')
      }
      const status = await maintainTopicIndex({ workspace, category, entries, execute, files, confirm })
      indexes.push({ categoryId: category.categoryId, status })
    } catch (cause) {
      result.issues.push({ topicId: project.categoryId, message: cause instanceof Error ? cause.message : String(cause) })
    }
  }
  return result
}

/** Background maintenance coalesces mutations. Navigation, discovery and the original write never wait for it. */
export function topicStorageMaintenance(options: {
  state: AgentMuxSpatialStateStore
  workspace: () => Promise<WorkspaceRecord | undefined>
  files: OrdinaryWorkspaceFiles
}) {
  let active = false
  let pending: 'all' | Set<string> | undefined
  let running: Promise<void> | undefined
  const warn = (message: string) => process.emitWarning(
    'Topic storage upgrade incomplete. Original work is retained. Check the affected Project and retry the upgrade. ' + message,
    { code: 'TOPIC_STORAGE_UNCONFIRMED' })
  async function drain() {
    try {
      while (pending) {
        const affected = pending
        pending = undefined
        try {
          const workspace = await options.workspace()
          if (!workspace) continue
          const report = await upgradeTopicStorage({ ...options, workspace, execute: true }, affected === 'all' ? undefined : affected)
          if (report.issues.length) warn(report.issues.map(row => row.topicId + ': ' + row.message).join(' · '))
        } catch (cause) { warn(cause instanceof Error ? cause.message : String(cause)) }
      }
    } finally { running = undefined }
  }
  function schedule(ids?: string[]) {
    if (!active || pending === 'all') return
    if (!ids) pending = 'all'
    else {
      if (!ids.length) return
      pending ??= new Set()
      for (const id of ids) pending.add(id)
    }
    running ??= drain()
  }
  return {
    start() { active = true; schedule() },
    changed(method: TopicMethod, result: unknown) {
      if (method === 'topic.create' || method === 'topic.move') {
        const receipt = result as TopicResult<'topic.move'> | TopicResult<'topic.create'>
        const previous = 'previousCategorySpaceIds' in receipt ? receipt.previousCategorySpaceIds : []
        schedule([...receipt.topic.categorySpaceIds, ...previous])
      } else if (method === 'topic.promote.apply' || method === 'topic.migrate.apply') schedule()
    },
    async idle() { await running },
    async close() { active = false; await running }
  }
}
