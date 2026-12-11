import type { TopicCategory } from '@agentmux/core/control'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import { mintObjectId } from '@agentmux/core/object-id'
import { projectCatalog, type ProjectGraph, type ProjectTopicFact } from '@agentmux/core/spatial-graph'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { categoryResource, isTopicVisibleInBinding } from '@agentmux/host/topic-categories'
import type { ScratchTopicSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { originalTopicAddress } from '../../../shared/space-addresses'
import { matchesSpaceQuery } from './space-tree-navigation'
import { useAppStore } from '../store'
import type { NavigationState } from './desktop-focus-navigation'
import { scratchTopicsForConfig } from './scratch-topic-snapshots'
import { workbenchNavigationSources } from './workbench-navigation-catalog'

/** Project membership can be unknown even when the original Topic is readable. */
export function visibleManagedTopics(workspace: WorkspaceRecord, topics: readonly ScratchTopicSnapshot[] | null | undefined,
  bindings: NavigationState['spaceZoneBindings'], spaceId?: string) {
  if (!topics) return null
  const visible = new Map<string, ScratchTopicSnapshot>()
  for (const topic of topics) {
    const address = originalTopicAddress(workspace, topic, bindings)
    const binding = address ? bindings[address.zoneId] : undefined
    if (isTopicVisibleInBinding(topic, binding, bindings, spaceId)) visible.set(topic.id, topic)
  }
  return visible
}

export type ProjectOverview = TopicCategory | (
  Pick<TopicCategory, 'spaceId' | 'title' | 'hostId' | 'directoryPath' | 'readError'> & { categoryId?: never }
)

type Sources = ReturnType<typeof workbenchNavigationSources>
const projections = new WeakMap<Sources, ReturnType<typeof projectNavigation>>()

function projectNavigation(state: NavigationState, sources: Sources, snapshots: ReturnType<typeof scratchTopicsForConfig>) {
  const resources: ProjectGraph['resources'] = {}
  const bindings = state.spaceZoneBindings
  for (const category of state.topicCategories ?? []) resources['space:' + category.spaceId] = categoryResource(category)
  for (const [zoneId, binding] of Object.entries(bindings)) {
    const { spaceId, workspaceId, contentKind, topicId, directoryPath, ownerSpaceId } = binding
    resources['zone:' + zoneId] = { spaceId, workspaceId, ...(directoryPath !== undefined ? { directoryPath } : {}),
      ...(ownerSpaceId !== undefined ? { ownerSpaceId } : {}), ...(contentKind ? { contentKind } : {}), ...(topicId ? { topicId } : {}) }
  }
  const metadata = new Map<string, { topicId: string; title: string }>()
  const scratch = state.config?.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID)
  if (scratch && snapshots) for (const topic of snapshots) {
    const address = originalTopicAddress(scratch, topic, bindings)
    if (address) metadata.set(address.zoneId, { topicId: topic.id, title: topic.title })
  }
  // Navigation can suggest a default category for a legacy home. Only explicit
  // links confirm which projects may present it as one of their Topics.
  const catalog = projectCatalog({ ...sources, resources, bindings: sources.bindings.filter(({ zoneId, spaceId }) =>
    bindings[zoneId]?.contentKind !== 'topic' || bindings[zoneId]?.relations?.[spaceId] === true) }, metadata)
  const byZone = new Map<string, ProjectTopicFact>()
  const bySpace = new Map<string, ProjectTopicFact[]>()
  const directories: ProjectTopicFact[] = []
  for (const topic of catalog.topics) {
    byZone.set(topic.zoneId, topic)
    if (topic.source === 'directory') directories.push(topic)
    for (const id of topic.spaceIds) {
      const members = bySpace.get(id)
      if (members) members.push(topic)
      else bySpace.set(id, [topic])
    }
  }
  // A directory has a Topics view even before the first managed Topic. Only a
  // real Host description can supply category actions or a category avatar.
  const descriptions = new Map(state.topicCategories?.map(item => [item.spaceId, item]))
  const overviewById = new Map<string, ProjectOverview>()
  const names = new Map<string, number>()
  const notes = state.config?.workspaces.find(workspace => workspace.id === NOTES_WORKSPACE_ID)
  for (const project of catalog.projects) {
    const { hostId, spaceId, name: title, directoryPath } = project
    const description = descriptions.get(spaceId)
    if (description && description.categoryId !== project.categoryId) continue
    if (!description && (hostId !== scratch?.hostId || notes?.hostId === hostId && notes.path === directoryPath)) continue
    overviewById.set(spaceId, description ?? { hostId, spaceId, title, directoryPath })
    names.set(title, (names.get(title) ?? 0) + 1)
  }
  const projectLabel = (project: ProjectOverview) => (names.get(project.title) ?? 0) > 1
    ? `${project.title} — ${project.hostId} · ${project.directoryPath}` : project.title
  return { ...catalog, bySpace, byZone, directories, overviewById, projectLabel, projectsById: new Map(catalog.projects.map(item => [item.spaceId, item])) }
}

/** Share the structural navigation publication. Session updates and focus changes do not rebuild the index. */
export function desktopProjectCatalog(state: NavigationState) {
  const snapshots = scratchTopicsForConfig(state.config, state.scratchTopicSnapshots)
  const sources = workbenchNavigationSources(state, snapshots)
  let catalog = projections.get(sources)
  if (!catalog) {
    catalog = projectNavigation(state, sources, snapshots)
    projections.set(sources, catalog)
  }
  return catalog
}

export function useDesktopProjectCatalog() {
  return useAppStore(desktopProjectCatalog)
}

export async function focusProjectZone(spaceId: string, zoneId: string): Promise<void> {
  try {
    const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: mintObjectId(),
      operation: 'focus', target: { kind: 'space', spaceId, zoneId }, inputPolicy: 'preserve' })
    if (result.operation !== 'focus' || result.navigation.state === 'rejected' || result.navigation.state === 'unconfirmed') {
      const detail = result.operation === 'focus' ? result.issues.map(issue => `${issue.message} ${issue.recovery}`).join('\n') : ''
      throw new Error(detail || 'Zone navigation is unconfirmed. The original workface is kept. Inspect this Space and retry the exact Zone.')
    }
  } catch (error) { useAppStore.getState().reportError(error) }
}

export function directoryTopicLabel(catalog: ReturnType<typeof desktopProjectCatalog>, topic: ProjectTopicFact) {
  const id = topic.ownerSpaceId ?? (topic.spaceIds.length === 1 ? topic.spaceIds[0] : null)
  return id ? catalog.projectsById.get(id)?.name ?? 'Project unavailable' : 'Project unconfirmed'
}

export function matchesDirectoryTopic(query: string, catalog: ReturnType<typeof desktopProjectCatalog>, topic: ProjectTopicFact) {
  return matchesSpaceQuery(query, 'Topics', topic.title ?? undefined, topic.directoryPath ?? undefined, topic.hostId ?? undefined,
    ...topic.spaceIds.map(id => catalog.projectsById.get(id)?.name))
}

export async function openDirectoryTopic(topic: ProjectTopicFact, scope?: string) {
  const state = useAppStore.getState()
  const current = desktopProjectCatalog(state).byZone.get(topic.zoneId)
  const selected = state.workbenchSpaceSelection
  const retained = selected?.zoneId === topic.zoneId && selected.spaceId && topic.spaceIds.includes(selected.spaceId)
    ? selected.spaceId : null
  const spaceId = scope ?? retained ?? topic.ownerSpaceId ?? (topic.spaceIds.length === 1 ? topic.spaceIds[0] : null)
  if (!spaceId || current?.source !== 'directory' || current.topicId !== topic.topicId ||
      current.workspaceId !== topic.workspaceId || current.hostId !== topic.hostId ||
      current.directoryPath !== topic.directoryPath || !current.spaceIds.includes(spaceId)) {
    state.reportError(new Error('The original Topic location is unconfirmed. Open the Topic from its Project to retry. Your workface is kept.'))
    return
  }
  await focusProjectZone(spaceId, topic.zoneId)
}
