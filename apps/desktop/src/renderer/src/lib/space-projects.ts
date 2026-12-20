import type { ProjectTopicFact } from '@agentmux/core/spatial-graph'
import { topicSessionPaths } from './topic-session-subscriptions'
import { useMemo } from 'react'
import type { RailProject } from '@agentmux/client-ui/project-rail-tree'
import { SCRATCH_WORKSPACE_ID, scratchTopicPhysicalPath, type ScratchTopicSnapshot } from '@agentmux/host/mote-model'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { useTopicDirectorySnapshot } from '../hooks/useScratchTopics'
import { useAppStore } from '../store'
import { matchesDirectoryTopic, useDesktopProjectCatalog, type ProjectOverview } from './project-topic-navigation'
import { topicSpaceIconTarget, type SpaceIconTarget } from './space-object-appearance'
import { matchesSpaceQuery } from './space-tree-navigation'
import type { WorkspaceProject } from './workspace-projects'

type PinnedTopic = { topic: ScratchTopicSnapshot; target: SpaceIconTarget | null }
export type ProjectOverviewEntry = { category: ProjectOverview; count: number | null; matches: boolean; pinnedTopics: PinnedTopic[]; paths?: string[]; members?: ProjectTopicFact[] }
export type SpaceProject = RailProject & {
  name: string
  workspaces: WorkspaceRecord[]
  builtIn?: boolean
  folder?: WorkspaceProject
  overview?: ProjectOverviewEntry
}

/** Keep the original workspace order, then append remaining Projects in catalog order.
 * A Host descriptor can name a Project without registering an execution directory. */
export function spaceProjects(projects: readonly WorkspaceProject[], overviews: readonly ProjectOverviewEntry[]) {
  const byId = new Map<string, SpaceProject>()
  for (const folder of projects) {
    const { id, name, hostId, repoPath, workspaces } = folder
    byId.set(id, { id, name, hostId, repoPath, workspaces, folder })
  }
  for (const overview of overviews) {
    const { spaceId: id, title: name, hostId, directoryPath: repoPath } = overview.category
    const project = byId.get(id)
    if (!project) {
      byId.set(id, { id, name, hostId, repoPath, workspaces: [], overview, groupByPath: 'siblings' })
    } else if (project.hostId === hostId && project.repoPath === repoPath) {
      project.name = name
      project.overview = overview
    }
  }
  const byHost = new Map<string, SpaceProject[]>()
  for (const project of byId.values()) {
    const entries = byHost.get(project.hostId)
    if (entries) entries.push(project)
    else byHost.set(project.hostId, [project])
  }
  return { byHost }
}

const NO_PINNED_TOPIC_IDS: readonly string[] = []

export function useSpaceProjects(projects: readonly WorkspaceProject[], workspace: WorkspaceRecord | null | undefined, query: string) {
  const catalog = useDesktopProjectCatalog()
  const { complete: countKnown, topics } = useTopicDirectorySnapshot(workspace)
  const aliases = useMemo(() => workspace && topics ? topicSessionPaths(workspace, topics) : null, [workspace, topics])
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const pinnedIds = useAppStore(state => state.pinnedItems[SCRATCH_WORKSPACE_ID] ?? NO_PINNED_TOPIC_IDS)
  return useMemo(() => {
    if (!workspace) return spaceProjects(projects, [])
    const pinned = new Set(pinnedIds)
    const overviews: ProjectOverviewEntry[] = []
    for (const category of catalog.overviewById.values()) {
      const { spaceId } = category
      let matches = !query.trim() || matchesSpaceQuery(query, 'Projects', 'Topics', category.title, category.hostId, category.directoryPath) ||
        catalog.bySpace.get(spaceId)?.some(topic => topic.source === 'directory' && matchesDirectoryTopic(query, catalog, topic)) === true
      const pinnedTopics: PinnedTopic[] = []
      if (!matches || pinned.size) for (const topic of catalog.members(spaceId).values()) {
        const pin = pinned.has(topic.id)
        if (matches && !pin) continue
        if (!matchesSpaceQuery(query, 'Topics', category.title, topic.title, topic.summary,
          scratchTopicPhysicalPath(workspace, topic), workspace.hostId)) continue
        matches = true
        if (pin) pinnedTopics.push({ topic, target: topicSpaceIconTarget(workspace, topic, bindings) })
      }
      const managed = catalog.members(spaceId)
      const paths = workspace.hostId === category.hostId ? [...managed.keys()].flatMap(id => aliases?.get(id) ?? []) : []
      const members = catalog.bySpace.get(spaceId)?.filter(item =>
        !item.archived && item.hostId === category.hostId && (item.source === 'directory' || managed.has(item.topicId))) ?? []
      overviews.push({ category, count: countKnown ? catalog.topicCount(spaceId) : null, matches, pinnedTopics, paths, members })
    }
    return spaceProjects(projects, overviews)
  }, [projects, workspace, countKnown, bindings, pinnedIds, query, catalog, aliases])
}
