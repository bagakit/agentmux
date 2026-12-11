import type { ProjectOverview } from './project-topic-navigation'
import type { AppConfig, WorkspaceRecord } from '../../../shared/contracts'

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
