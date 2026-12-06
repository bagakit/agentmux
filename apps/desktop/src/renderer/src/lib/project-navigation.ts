import type { GitWorktreesResult } from '@agentmux/git/types'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'

export type ProjectNavigationView = 'directories' | 'topics'
export type ProjectLocationChoice = Pick<AgentMuxSpaceCatalog['locations'][number],
  'displayWorkspaceId' | 'groupId' | 'tabId' | 'regionId'>

export function projectWorkfaceLocations(
  catalog: AgentMuxSpaceCatalog,
  target: { spaceId: string; zoneId: string }
): ProjectLocationChoice[] {
  const seen = new Set<string>()
  return catalog.locations
    .filter(location => location.spaceId === target.spaceId && location.zoneId === target.zoneId)
    .map(location => ({
      displayWorkspaceId: location.displayWorkspaceId,
      groupId: location.groupId,
      tabId: location.tabId,
      regionId: location.regionId
    }))
    .filter(location => {
      const key = JSON.stringify([location.displayWorkspaceId, location.groupId, location.tabId, location.regionId])
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

/**
 * A saved preference is presentation state. Without one, Git projects start from
 * their observed worktrees and ordinary directories start from their Topics.
 * Unknown Git facts keep the directory view because a failed probe cannot prove
 * that the project is a non-Git directory.
 */
export function defaultProjectNavigationView(snapshot: Exclude<GitWorktreesResult, { kind: 'unavailable' }> | null | undefined): ProjectNavigationView {
  return snapshot?.kind === 'not-a-git-repository' ? 'topics' : 'directories'
}

export function projectNavigationView(
  preference: boolean | undefined,
  snapshot: Exclude<GitWorktreesResult, { kind: 'unavailable' }> | null | undefined
): ProjectNavigationView {
  return preference === undefined
    ? defaultProjectNavigationView(snapshot)
    : preference ? 'topics' : 'directories'
}

export function projectNavigationLabel(
  view: ProjectNavigationView,
  snapshot: Exclude<GitWorktreesResult, { kind: 'unavailable' }> | null | undefined
): string {
  if (view === 'topics') return 'Topics'
  return snapshot?.kind === 'ready' ? 'Worktrees' : 'Directories'
}
