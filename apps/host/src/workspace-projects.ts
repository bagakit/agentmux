import { directoryIdentity } from './mote-model.js'
import { NOTES_WORKSPACE_ID } from './notes-library.js'
import type { AgentMuxZoneFact } from '@agentmux/core/control'

export type ProjectWorkspace = { id: string; name: string; hostId: string; path: string; repoPath?: string; kind?: string; closeout?: unknown }
export type WorkspaceProject<T extends ProjectWorkspace = ProjectWorkspace> = {
  id: string; name: string; hostId: string; repoPath: string; workspaces: T[]; preferredWorkspaceId: string
}
export function workspaceProjectId(workspace: ProjectWorkspace): string { return directoryIdentity(workspace.hostId, workspace.repoPath ?? workspace.path) }

/** Original registered resource grouping, shared by Host observation and Desktop presentation. */
export function projectWorkspaces<T extends ProjectWorkspace>(workspaces: readonly T[]): WorkspaceProject<T>[] {
  const projects = new Map<string, WorkspaceProject<T>>()
  for (const workspace of workspaces) {
    if (workspace.closeout || workspace.id === NOTES_WORKSPACE_ID) continue
    const id = workspaceProjectId(workspace), existing = projects.get(id)
    if (existing) {
      existing.workspaces.push(workspace)
      if (workspace.kind === 'folder' && workspace.path === existing.repoPath) { existing.preferredWorkspaceId = workspace.id; existing.name = workspace.name }
      continue
    }
    const repoPath = workspace.repoPath ?? workspace.path
    projects.set(id, { id, name: workspace.kind === 'folder' ? workspace.name : repoPath.split(/[\\/]/u).filter(Boolean).at(-1) ?? repoPath,
      hostId: workspace.hostId, repoPath, workspaces: [workspace], preferredWorkspaceId: workspace.id })
  }
  return [...projects.values()]
}

export type WorkspaceTopicReference = {
  topicId: string
  title: string
  zoneId: string
  spaceId: string
  workspaceId: string
  path: string | null
  branch: string | null
}

/** Reverse lookup owned by the spatial graph. A worktree name or branch never identifies a Topic. */
export function workspaceTopicReferences(
  zones: readonly AgentMuxZoneFact[],
  bindings: readonly { spaceId: string; zoneId: string }[]
): WorkspaceTopicReference[] {
  const spaces = new Map<string, string[]>()
  for (const binding of bindings) {
    const values = spaces.get(binding.zoneId)
    if (values) values.push(binding.spaceId)
    else spaces.set(binding.zoneId, [binding.spaceId])
  }
  return zones.flatMap(zone => zone.projectTopic ? (spaces.get(zone.zoneId) ?? []).map(spaceId => ({
    topicId: zone.projectTopic!.topicId,
    title: zone.projectTopic!.title,
    zoneId: zone.zoneId,
    spaceId,
    workspaceId: zone.workspaceId,
    path: zone.directoryPath,
    branch: zone.branch
  })) : [])
}
