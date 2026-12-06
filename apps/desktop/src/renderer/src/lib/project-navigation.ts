import type { GitWorktreesResult } from '@agentmux/git/types'

export type ProjectNavigationView = 'directories' | 'topics'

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
