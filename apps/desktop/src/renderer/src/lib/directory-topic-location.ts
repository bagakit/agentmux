import type { SpaceZoneBinding } from '../../../shared/space-addresses'

/** An existing directory Topic can only launch at its exact registered resource.
 * A separately chosen Agent executor does not change this file Workspace. */
export function confirmsDirectoryTopic(binding: SpaceZoneBinding | undefined, resource: {
  id: string; hostId: string; path: string
}, topicId: string) {
  const zone = binding?.resource
  return binding?.workspaceId === resource.id && zone?.projectTopic?.topicId === topicId &&
    (zone.kind === 'directory' || zone.kind === 'worktree') && !zone.issue &&
    zone.hostId === resource.hostId && zone.directoryPath === resource.path &&
    (binding.directoryPath === undefined || binding.directoryPath === resource.path)
}
