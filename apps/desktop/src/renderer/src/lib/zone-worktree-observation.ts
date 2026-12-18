import type { AgentMuxZoneFact } from '@agentmux/core/control'
import type { GitDirectoryObservation, GitWorktreeEntry, GitWorktreesResult } from '@agentmux/git/types'
import { isFolderWorkspace, type WorkspaceBranchesSnapshot, type WorkspaceRecord } from '../../../shared/contracts'
import { directoryIdentity } from '../../../shared/space-addresses'
import { workspaceProjectId, type WorkspaceProject } from './workspace-projects'

type Ready = Extract<GitWorktreesResult, { kind: 'ready' }>

/** The saved Space's Folder owns inventory reads; selected workfaces keep their own resource. */
export function folderInventoryWorkspace(spaceId: string, workspaces: readonly WorkspaceRecord[] | undefined): WorkspaceRecord | null {
  const matches = workspaces?.filter(value => !value.closeout && isFolderWorkspace(value) &&
    directoryIdentity(value.hostId, value.path) === spaceId && workspaceProjectId(value) === spaceId) ?? []
  return matches.length === 1 ? matches[0]! : null
}
export function worktreeAtPath(entry: GitWorktreeEntry, path: string): boolean {
  return entry.path === path || entry.aliases.includes(path)
}

export function projectBranchCheckouts(project: WorkspaceProject, inventory: Exclude<GitWorktreesResult, { kind: 'unavailable' }> | null,
  branches?: WorkspaceBranchesSnapshot | null) {
  const byPath = new Map<string, string | null>()
  const observed = inventory ?? branches
  if (inventory?.kind === 'ready' && inventory.hostId === project.hostId &&
      (inventory.repoPath === project.repoPath || inventory.worktrees.some(entry => entry.kind === 'main' && worktreeAtPath(entry, project.repoPath)))) {
    for (const entry of inventory.worktrees) {
      for (const path of [entry.path, ...entry.aliases]) {
        byPath.set(path, byPath.has(path) || entry.detached || entry.kind === 'bare' ? null : entry.branch)
      }
    }
  } else if (observed?.kind === 'git-repository' && observed.hostId === project.hostId && observed.repoPath === project.repoPath) {
    for (const branch of observed.branches) {
      if (branch.worktreePath) byPath.set(branch.worktreePath, branch.name)
    }
  }
  const checkouts = new Map<string, WorkspaceRecord[]>()
  for (const workspace of project.workspaces) {
    const branch = observed ? byPath.get(workspace.path) : workspace.branch
    if (!branch) continue
    const list = checkouts.get(branch)
    if (list) list.push(workspace)
    else checkouts.set(branch, [workspace])
  }
  return checkouts
}
export function worktreeZones(entry: GitWorktreeEntry, hostId: string, zones: readonly AgentMuxZoneFact[]) {
  return zones.filter(zone => zone.kind !== 'unknown' && zone.hostId === hostId && zone.directoryPath !== null && worktreeAtPath(entry, zone.directoryPath))
}
export function unrepresentedWorktrees(snapshot: Ready, zones: readonly AgentMuxZoneFact[], directories: readonly GitDirectoryObservation[]): number | null {
  if (snapshot.warnings.length) return null
  // An unresolved saved resource may be an alias of a native directory. Do not invent an exact difference.
  if (zones.some(zone => zone.kind === 'unknown' || zone.hostId === null || zone.directoryPath === null ||
    (zone.hostId === snapshot.hostId && !snapshot.worktrees.some(entry => worktreeAtPath(entry, zone.directoryPath!)) &&
      !directories.some(value => value.path === zone.directoryPath && value.kind !== 'unavailable')))) return null
  return snapshot.worktrees.filter(entry => worktreeZones(entry, snapshot.hostId, zones).length === 0).length
}
export function directoryStatus(directory: GitDirectoryObservation | undefined): string | null {
  return directory?.kind === 'missing' ? 'Directory not found' : directory?.kind === 'not-directory' ? 'Not a directory'
    : directory?.kind === 'unavailable' ? 'Directory check unavailable' : null
}
export function worktreeKind(entry: GitWorktreeEntry): string {
  return entry.kind === 'main' ? 'Main worktree' : entry.kind === 'bare' ? 'Bare repository' : 'Worktree'
}
