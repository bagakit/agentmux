import { INBOX_CATEGORY_ID, INBOX_TITLE, inboxProjectTitle } from '@agentmux/core/spatial-graph'
import type { TopicCategory } from '@agentmux/core/control'
import type { ProjectOverview } from './project-topic-navigation'
import type { AppConfig, WorkspaceRecord } from '../../../shared/contracts'

export function defaultTopicProject(categories: readonly TopicCategory[]) {
  return categories.find(category =>
    category.hostId === 'local' && category.categoryId === INBOX_CATEGORY_ID)
}

const projectLabels = new WeakMap<readonly TopicCategory[], string>()

export function defaultTopicProjectName(state: { topicCategories: readonly TopicCategory[] }): string {
  const cached = projectLabels.get(state.topicCategories)
  if (cached !== undefined) return cached
  const project = defaultTopicProject(state.topicCategories)
  const title = project?.title && !project.readError ? inboxProjectTitle(project.categoryId, project.title) : INBOX_TITLE
  const label = state.topicCategories.some(other => other.spaceId !== project?.spaceId && other.title === title)
    ? `${title} (default)` : title
  projectLabels.set(state.topicCategories, label)
  return label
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
