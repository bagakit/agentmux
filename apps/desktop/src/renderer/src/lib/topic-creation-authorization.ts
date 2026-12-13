import { INBOX_CATEGORY_ID, INBOX_TITLE, inboxProjectTitle } from '@agentmux/core/spatial-graph'
import type { TopicCategory } from '@agentmux/core/control'
import type { ProjectOverview } from './project-topic-navigation'
import type { AppConfig, WorkspaceRecord } from '../../../shared/contracts'

const defaults = new WeakMap<readonly TopicCategory[], { project: TopicCategory | undefined; label: string }>()

function defaultProjectInfo(categories: readonly TopicCategory[]) {
  const cached = defaults.get(categories)
  if (cached) return cached
  const project = categories.find(category =>
    category.hostId === 'local' && category.categoryId === INBOX_CATEGORY_ID)
  const title = project?.title && !project.readError ? inboxProjectTitle(project.categoryId, project.title) : INBOX_TITLE
  const label = categories.some(other => other.spaceId !== project?.spaceId && other.title === title)
    ? `${title} (default)` : title
  const info = { project, label }
  defaults.set(categories, info)
  return info
}

export function defaultTopicProject(categories: readonly TopicCategory[]) {
  return defaultProjectInfo(categories).project
}

export function defaultTopicProjectName(state: { topicCategories: readonly TopicCategory[] }): string {
  return defaultProjectInfo(state.topicCategories).label
}

export function topicCreationIssue(
  category: ProjectOverview | undefined,
  workspace: WorkspaceRecord,
  config: AppConfig | null | undefined,
  categorySelected: boolean,
  directoryError?: string | null
): string | null {
  if (!categorySelected) return null
  if (!category) return 'The selected project description is unavailable. Refresh it before creating a Topic.'
  if (category.hostId !== workspace.hostId || category.hostId !== 'local' ||
    !config?.hosts.some(host => host.id === category.hostId && host.kind === 'local')) {
    return 'Open this project on its original device to create a Topic. Existing discussions remain available.'
  }
  if (category.readError) {
    return 'The selected project description is not confirmed. Refresh Topics before creating a Topic.'
  }
  if (directoryError) {
    return 'Topics are not confirmed yet. Refresh Topics before creating a Topic.'
  }
  return null
}
