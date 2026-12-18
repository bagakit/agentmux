import { mintObjectId } from '@agentmux/core/object-id'
import { posix } from 'node:path'
import type { ExecutionHost } from '@agentmux/core'
import { gitFailureError, GIT_NONINTERACTIVE_ENV, resolveGitWorktreeRoot, isNotAWorkingTreeStderr } from '@agentmux/git'
import type {
  AppConfig,
  CreateWorktreeForBranchInput,
  FanOutTeardownResult,
  WorkspaceBranchRecord,
  WorkspaceBranchTarget,
  WorkspaceBranchesSnapshot,
  WorkspaceRecord,
  WorkspaceSelectionResult,
  WorktreeRetention
} from '../shared/contracts.js'
import { isWorktreeWorkspace } from '../shared/contracts.js'
import {
  FALLBACK_BASE_REF,
  orphanCountableRef,
  parseRemoteHead,
  remoteHeadArgs,
  type BaseRef
} from '../shared/base-ref.js'
import {
  branchRetentionNote,
  orphanCommitCountArgs,
  parseOrphanCommitCount
} from '../shared/lane-orphan-commits.js'
import { findWorkspaceByLocation, workspaceLocationKey } from './workspace-location.js'
import type { GitDirectoryObservation, GitWorktreeEntry, GitWorktreesResult } from '@agentmux/git/types'

type ConfigWriter = {
  save(value: AppConfig, expected: AppConfig): Promise<AppConfig>
}

/**
 * A removal that stopped, carrying which of the three world-states it stopped in.
 *
 * Why the classification is thrown rather than inferred by the catch: only the code that was standing at
 * the failure knows whether git had already deleted the directory. A `catch` sees one `Error` and cannot
 * tell "git refused" from "git succeeded and then the record write failed" — those differ by whether the
 * directory still exists, and guessing wrong tells the user to go review work that is already gone. The
 * previous shape had exactly one catch assigning one hardcoded meaning to all of them.
 */
export class WorktreeRetainedError extends Error {
  constructor(readonly retention: WorktreeRetention, message: string) {
    super(message)
    this.name = 'WorktreeRetainedError'
  }
}

/**
 * Classify a caught teardown failure.
 *
 * Anything that is not an explicit {@link WorktreeRetainedError} is `git-failed`: an unforeseen throw
 * leaves the directory in place (the record write is the only step that runs after git, and it raises the
 * explicit error), so `git-failed` is the conservative answer — it promises the user nothing was
 * discarded and offers no discard button, which is safe to say about an unknown failure.
 */
export function classifyRetention(error: unknown): { retention: WorktreeRetention; reason: string } {
  if (error instanceof WorktreeRetainedError) {
    return { retention: error.retention, reason: error.message }
  }
  return { retention: 'git-failed', reason: error instanceof Error ? error.message : String(error) }
}

/** One loser's fate in a keep-the-winner teardown. Shares the renderer's vocabulary, never a second one. */
export type FanOutTeardownOutcome = FanOutTeardownResult

export type KeepOneOfFanOutResult = {
  config: AppConfig
  keptWorkspaceId: string
  outcomes: FanOutTeardownOutcome[]
}

type GitWorktree = GitWorktreeEntry
type GitBranchesSnapshot = Extract<WorkspaceBranchesSnapshot, { kind: 'git-repository' }>
type ConfirmedWorkspaceBranch = WorkspaceBranchRecord & { worktreePath: string }

function isConfirmedWorkspaceBranch(
  branch: WorkspaceBranchRecord | undefined
): branch is ConfirmedWorkspaceBranch {
  return Boolean(branch?.worktreePath)
}

// Every git invocation in this service shares the main process's non-interactive environment (see
// `GIT_NONINTERACTIVE_ENV`): an unattended `worktree add` against a repository whose remote wants a
// password must fail fast, not sit forever on a credential prompt no one can answer. Only the clocks
// and output ceilings differ, by verb.
//
// Discovery: `rev-parse`/`status --porcelain` answer with a path or a short list.
const GIT_DISCOVERY_OPTIONS = {
  env: GIT_NONINTERACTIVE_ENV,
  timeoutMs: 20_000,
  maxOutputBytes: 256 * 1024
} as const
// Enumeration: a repository with thousands of branches or worktrees legitimately produces far more.
const GIT_ENUMERATION_OPTIONS = {
  env: GIT_NONINTERACTIVE_ENV,
  timeoutMs: 20_000,
  maxOutputBytes: 2 * 1024 * 1024
} as const
// Mutation: `worktree add` checks out a tree and `worktree remove` deletes one, both of which touch the
// filesystem proportionally to the repository's size, so they get the longer clock.
const GIT_MUTATION_OPTIONS = {
  env: GIT_NONINTERACTIVE_ENV,
  timeoutMs: 60_000,
  maxOutputBytes: 2 * 1024 * 1024
} as const
// Not a git invocation: this runs `test -e`, so it deliberately carries no git environment.
const METADATA_PROBE_OPTIONS = { timeoutMs: 20_000, maxOutputBytes: 256 * 1024 } as const

/**
 * The line written into the repository's private exclude file so fan-out worktrees stop showing up
 * as untracked junk. Anchored (`/`) and directory-only (trailing `/`) so it matches the fan-out root
 * at the top level and nothing else — an unanchored `.worktrees` would also hide a file with that
 * name nested anywhere in the user's tree.
 */
const WORKTREE_EXCLUDE_LINE = '/.worktrees/'

/**
 * Keep the fan-out root out of the user's `git status`.
 *
 * Worktrees live at `<repo>/.worktrees/<branch>` — inside the repository, deliberately (see
 * workspace-projects.ts: a sibling directory falls outside the project's ignore rules, moves, and
 * file tree). The cost of being inside is that every fan-out leaves `?? .worktrees/` sitting in the
 * user's `git status`, in their repository, mixed in with their own changes. Reproduced in a scratch
 * repo: one `git worktree add` is enough. This repository's own `.gitignore` carries a hand-added
 * `.worktrees` on line 1 — someone already hit this and patched it by hand.
 *
 * Written to `.git/info/exclude`, NOT to `.gitignore`. `.gitignore` is the user's tracked file: it
 * would show up in the diff they are about to commit, travel to their teammates, and conflict with
 * whatever they have. `info/exclude` is per-clone, untracked, and is precisely git's answer to "my
 * tooling makes this directory, my repository should not care" — the same mechanism this repository
 * already uses to keep local scratch out of version control.
 *
 * Best-effort by design: the return value is ignored and nothing here can fail the creation. The
 * user asked for a worktree, and they got one — refusing it because a convenience write failed would
 * take away the thing they actually wanted (principle 11 class 2: our step degraded, the capability
 * is fine). A read-only `.git`, or a host where the write bounces, simply leaves the old noise.
 *
 * `--git-common-dir` rather than `--git-dir`: creating a worktree from inside another worktree must
 * still write to the ONE shared exclude file, not to the linked worktree's private git directory
 * where nothing would read it. `--path-format=absolute` so the answer does not depend on cwd.
 *
 * The path and the line are passed as `sh` ARGUMENTS, never interpolated into the script text, so a
 * repository path containing a quote or a space cannot become shell syntax. `grep -qxF` makes it
 * idempotent — verified by running it twice against a scratch repo and confirming one line.
 *
 * The `[ -s "$1" ] && [ -n "$(tail -c 1 "$1")" ]` guard is load-bearing, not defensive: a plain
 * `>>` onto a file whose last line has no newline GLUES the two together. An `info/exclude` ending
 * in `notes.txt` becomes `notes.txt/.worktrees/` — one nonsense pattern where there were two rules,
 * so the user's own ignore silently stops working too. Git reports no error; the directories simply
 * reappear in `git status`. Hand-written files without a trailing newline are common, and this file
 * is hand-written by definition.
 */
async function excludeWorktreeRootFromStatus(host: ExecutionHost, repoPath: string): Promise<void> {
  try {
    const gitDir = await host.run(
      'git',
      ['-C', repoPath, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
      GIT_DISCOVERY_OPTIONS
    )
    const common = gitDir.stdout.trim()
    if (gitDir.exitCode !== 0 || !common) return
    await host.run(
      'sh',
      [
        '-c',
        'mkdir -p "$(dirname "$1")" && { grep -qxF "$2" "$1" 2>/dev/null || { ' +
          '[ -s "$1" ] && [ -n "$(tail -c 1 "$1")" ] && printf "\\n" >> "$1"; ' +
          'printf "%s\\n" "$2" >> "$1"; }; }',
        'sh',
        `${common}/info/exclude`,
        WORKTREE_EXCLUDE_LINE
      ],
      METADATA_PROBE_OPTIONS
    )
  } catch {
    // Deliberately silent: see the best-effort note above.
  }
}

export function parseGitWorktreePorcelain(output: string): GitWorktree[] {
  const worktrees: GitWorktree[] = []
  let current: GitWorktree | null = null
  for (const rawToken of output.split('\0')) {
    const token = rawToken.replace(/^\n+/, '')
    if (token.startsWith('worktree ')) {
      if (current) worktrees.push(current)
      current = { path: token.slice('worktree '.length), branch: null, kind: worktrees.length === 0 ? 'main' : 'linked', detached: false, aliases: [] }
    } else if (current && token.startsWith('branch refs/heads/')) {
      current.branch = token.slice('branch refs/heads/'.length)
    } else if (current && token === 'detached') {
      current.detached = true
    } else if (current && token === 'bare') {
      current.kind = 'bare'
    }
  }
  if (current) worktrees.push(current)
  return worktrees
}

export function parseGitBranches(output: string): string[] {
  return [...new Set(output.split(/\r?\n/).map((branch) => branch.trim()).filter(Boolean))]
}

export class WorktreeService {
  constructor(
    private readonly hostFor: (id: string) => ExecutionHost,
    private readonly configWriter: ConfigWriter
  ) {}

  async observe(workspaceId: string, config: AppConfig): Promise<GitWorktreesResult> {
    const workspace = this.workspace(config, workspaceId)
    const target = { hostId: workspace.hostId, workspacePath: workspace.path }
    let host: ExecutionHost | undefined
    let observation: GitWorktreesResult
    try {
      host = this.hostFor(workspace.hostId)
      // Resolve the actual directory each time; saved repoPath/branch are registration history.
      const repoPath = await this.resolveRepoPath(host, workspace.path)
      if (repoPath === null) observation = { kind: 'not-a-git-repository', ...target, checkedAt: Date.now(), directories: [] }
      else {
        const result = await host.run('git', ['-C', repoPath, 'worktree', 'list', '--porcelain', '-z'], GIT_ENUMERATION_OPTIONS)
        this.assertGit(result, 'Could not observe Git worktrees')
        const worktrees = parseGitWorktreePorcelain(result.stdout)
        if (!worktrees.length || new Set(worktrees.map(item => item.path)).size !== worktrees.length ||
          worktrees.some(item => !(item.path.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(item.path) || item.path.startsWith('\\\\')) ||
            (item.kind === 'bare' ? item.branch !== null || item.detached : item.detached ? item.branch !== null : !item.branch))) {
          throw new Error('Git returned invalid worktree records')
        }
        observation = { kind: 'ready', ...target, repoPath, checkedAt: Date.now(), worktrees, warnings: [], directories: [] }
      }
    } catch (error) {
      const reason = gitFailureError({ exitCode: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }, 'Git worktree observation is unavailable').message
      observation = { kind: 'unavailable', ...target, checkedAt: Date.now(), reason, directories: [] }
    }
    // Directory state is independent of Git availability. Registration selects candidates only;
    // native paths are retained even if their directories have disappeared.
    const project = workspace.repoPath ?? workspace.path
    const candidates = config.workspaces.filter(value => value.hostId === workspace.hostId &&
      (value.id === workspace.id || (value.repoPath ?? value.path) === project)).map(value => value.path)
    const worktrees = observation.kind === 'ready' ? observation.worktrees : []
    const paths = [...new Set([...worktrees.map(value => value.path), ...candidates])]
    try {
      if (!host) throw new Error(observation.kind === 'unavailable' ? observation.reason : 'The original Host is unavailable')
      const result = await host.run('node', ['-e',
        'const fs=require("node:fs");process.stdout.write(JSON.stringify(JSON.parse(process.argv[1]).map(path=>{try{if(!fs.statSync(path).isDirectory())return {path,kind:"not-directory"};return {path,kind:"directory",canonicalPath:fs.realpathSync(path)}}catch(error){return error?.code==="ENOENT"||error?.code==="ENOTDIR"?{path,kind:"missing"}:{path,kind:"unavailable",reason:typeof error?.code==="string"?error.code+": "+error.message:String(error)}}})))',
        JSON.stringify(paths)], { ...GIT_DISCOVERY_OPTIONS, env: { ...GIT_NONINTERACTIVE_ENV, NODE_OPTIONS: undefined, NODE_PATH: undefined } })
      this.assertGit(result, 'Directory observation is unavailable')
      const values: unknown = JSON.parse(result.stdout)
      if (!Array.isArray(values) || values.length !== paths.length || values.some((value, index) => !value || value.path !== paths[index] ||
        !['directory', 'missing', 'not-directory', 'unavailable'].includes(value.kind) ||
        Object.keys(value).sort().join(',') !== (value.kind === 'directory' ? 'canonicalPath,kind,path' : value.kind === 'unavailable' ? 'kind,path,reason' : 'kind,path') ||
        (value.kind === 'directory' ? typeof value.canonicalPath !== 'string' || value.canonicalPath.includes('\0') ||
          !(value.canonicalPath.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(value.canonicalPath) || value.canonicalPath.startsWith('\\\\')) : Object.hasOwn(value, 'canonicalPath')) ||
        (value.kind === 'unavailable' ? typeof value.reason !== 'string' || !value.reason || value.reason.includes('\0') : Object.hasOwn(value, 'reason')))) {
        throw new Error('Invalid directory observation')
      }
      observation.directories = values as GitDirectoryObservation[]
      const directories = new Map(observation.directories.map(value => [value.path, value]))
      const byCanonical = new Map<string, GitWorktree>(), ambiguous = new Set<string>()
      for (const entry of worktrees) {
        const directory = directories.get(entry.path)
        if (directory?.kind !== 'directory') continue
        if (byCanonical.has(directory.canonicalPath)) ambiguous.add(directory.canonicalPath)
        byCanonical.set(directory.canonicalPath, entry)
      }
      if (observation.kind === 'ready' && ambiguous.size) {
        observation.warnings.push('Directory alias relationships are ambiguous. Native worktree paths remain readable; refresh to confirm their relationships.')
      }
      for (const directory of observation.directories) {
        if (directory.kind !== 'directory' || ambiguous.has(directory.canonicalPath)) continue
        const match = byCanonical.get(directory.canonicalPath)
        if (match && directory.path !== match.path) match.aliases.push(directory.path)
      }
    } catch (error) {
      const reason = gitFailureError({ exitCode: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }, 'Directory observation failed').message.replaceAll('\0', '�')
      observation.directories = paths.map(path => ({ path, kind: 'unavailable', reason }))
      if (observation.kind === 'ready') observation.warnings.push(`Directory observations unavailable. Canonical Git worktrees remain readable. Refresh to retry: ${reason}`)
    }
    return { ...observation, checkedAt: Date.now() }
  }

  async isRegistered(workspace: WorkspaceRecord): Promise<boolean> {
    if (!workspace.repoPath) throw new Error('The original repository path is unavailable.')
    const result = await this.hostFor(workspace.hostId).run('git',
      ['-C', workspace.repoPath, 'worktree', 'list', '--porcelain', '-z'], GIT_ENUMERATION_OPTIONS)
    this.assertGit(result, 'Could not inspect the original Git worktree registration')
    const registered = parseGitWorktreePorcelain(result.stdout)
    if (registered.some(item => item.path === workspace.path)) return true
    if (!await this.directoryPresent(workspace)) return false
    const canonical = await this.hostFor(workspace.hostId).run('node', ['-e',
      'process.stdout.write(require("node:fs").realpathSync(process.argv[1]))', workspace.path], METADATA_PROBE_OPTIONS)
    if (canonical.exitCode !== 0) throw new Error('The original directory identity is unconfirmed; its contents are retained.')
    return registered.some(item => item.path === canonical.stdout)
  }

  async directoryPresent(workspace: WorkspaceRecord): Promise<boolean> {
    return await this.pathPresent(this.hostFor(workspace.hostId), workspace.path)
  }

  async list(workspaceId: string, config: AppConfig): Promise<WorkspaceBranchesSnapshot> {
    const workspace = this.workspace(config, workspaceId)
    const host = this.hostFor(workspace.hostId)
    const repoPath = workspace.repoPath ?? await this.resolveRepoPath(host, workspace.path)
    if (repoPath === null) {
      return { kind: 'not-a-git-repository', hostId: workspace.hostId, workspacePath: workspace.path }
    }
    const [branchesResult, worktreesResult] = await Promise.all([
      host.run('git', ['-C', repoPath, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'],
        GIT_ENUMERATION_OPTIONS),
      host.run('git', ['-C', repoPath, 'worktree', 'list', '--porcelain', '-z'],
        GIT_ENUMERATION_OPTIONS)
    ])
    this.assertGit(branchesResult, 'Could not list Git branches')
    this.assertGit(worktreesResult, 'Could not list Git worktrees')
    const worktrees = parseGitWorktreePorcelain(worktreesResult.stdout)
    const worktreeByBranch = new Map(
      worktrees.flatMap((item) => item.branch ? [[item.branch, item] as const] : [])
    )
    const branchNames = new Set(parseGitBranches(branchesResult.stdout))
    for (const item of worktrees) if (item.branch) branchNames.add(item.branch)
    const branches = [...branchNames].map((name) => {
      const worktreePath = worktreeByBranch.get(name)?.path ?? null
      // Same location rule the schema enforces, so "which record is this worktree?" and "is this path
      // already taken?" (openBranch/createForBranch below) can never disagree about a trailing-slash or
      // '.'-suffixed spelling — a disagreement that would let a caller create a real git worktree the
      // save() then rejects, orphaning the directory.
      const registered = worktreePath
        ? findWorkspaceByLocation(config.workspaces, workspace.hostId, worktreePath)
        : undefined
      return {
        name,
        worktreePath,
        workspaceId: registered?.id ?? null,
        isCurrent: worktreePath === workspace.path
      }
    }).sort((left, right) =>
      Number(right.isCurrent) - Number(left.isCurrent) ||
      Number(right.worktreePath !== null) - Number(left.worktreePath !== null) ||
      left.name.localeCompare(right.name)
    )
    return { kind: 'git-repository', hostId: workspace.hostId, repoPath, branches }
  }

  async openBranch(
    workspaceId: string,
    branchName: string,
    config: AppConfig,
    expected: WorkspaceBranchTarget
  ): Promise<WorkspaceSelectionResult> {
    const source = this.workspace(config, workspaceId)
    if (source.closeout || source.hostId !== expected?.hostId || source.path !== expected.workspacePath) {
      throw new Error('The original workspace changed. Refresh branches and choose the worktree again.')
    }
    const { snapshot, branch } = await this.confirmExistingBranch(workspaceId, branchName, config)
    const existing = findWorkspaceByLocation(config.workspaces, snapshot.hostId, branch.worktreePath)
    if (snapshot.repoPath !== expected.repoPath || branch.worktreePath !== expected.worktreePath ||
        existing?.closeout || (existing?.id ?? null) !== expected.targetWorkspaceId) {
      throw new Error('The branch worktree changed. Refresh branches and choose the worktree again.')
    }
    if (existing) return { config, workspace: existing }
    return await this.register(config, {
      id: mintObjectId(),
      name: branch.name,
      hostId: snapshot.hostId,
      path: branch.worktreePath,
      kind: 'worktree',
      repoPath: snapshot.repoPath,
      branch: branch.name
    })
  }

  async createForBranch(
    input: CreateWorktreeForBranchInput,
    config: AppConfig
  ): Promise<WorkspaceSelectionResult> {
    const branchName = input.branch.trim()
    const path = input.path.trim()
    if (!branchName || !path) throw new Error('Branch and worktree path are required')
    const snapshot = await this.list(input.workspaceId, config)
    this.assertRepository(snapshot)
    const branch = snapshot.branches.find((item) => item.name === branchName)
    // Retained registration is a separate intent. `createBranch: false` remains the ordinary
    // existing-branch checkout used by CLI, JSON-RPC, and the Branches panel.
    if (input.registerExisting === true) {
      if (input.createBranch === true) throw new Error('registerExisting cannot be combined with createBranch')
      if (!branch) throw new Error(`Unknown branch: ${branchName}`)
      if (!isConfirmedWorkspaceBranch(branch)) {
        throw new Error(`Branch has no worktree: ${branchName}`)
      }
      const confirmed = await this.confirmExistingBranch(input.workspaceId, branchName, config, snapshot)
      if (!await this.pathsMatch(confirmed.snapshot.hostId, confirmed.branch.worktreePath, path, confirmed.snapshot.repoPath)) {
        throw new Error(`Branch worktree path changed: ${branchName}`)
      }
      return await this.register(config, {
        id: mintObjectId(),
        name: branchName,
        hostId: confirmed.snapshot.hostId,
        path,
        kind: 'worktree',
        repoPath: confirmed.snapshot.repoPath,
        branch: branchName
      })
    }
    if (input.createBranch === true) {
      if (branch) throw new Error(`Branch already exists: ${branchName}`)
    } else if (!branch) {
      throw new Error(`Unknown branch: ${branchName}`)
    }
    if (findWorkspaceByLocation(config.workspaces, snapshot.hostId, path)) {
      throw new Error(`Workspace already registered: ${path}`)
    }
    const host = this.hostFor(snapshot.hostId)
    const result = await host.run(
      'git',
      input.createBranch === true
        // `-b <branch> <path> HEAD`: the new branch starts at the repository's current HEAD, which is
        // what "run these N agents from where I am now" means. Git itself refuses if the name is taken,
        // so the check above is the readable error rather than the only guard.
        ? ['-C', snapshot.repoPath, 'worktree', 'add', '-b', branchName, '--', path, 'HEAD']
        : ['-C', snapshot.repoPath, 'worktree', 'add', '--', path, branchName],
      GIT_MUTATION_OPTIONS
    )
    // Registration only happens after git succeeded, so a failed create never leaves a workspace record
    // pointing at a directory that does not exist.
    this.assertGit(result, 'Git worktree creation failed')
    // After git succeeded, and never before: writing the exclude line for a worktree that failed to
    // materialise would edit the user's repository on behalf of an operation that did not happen.
    await excludeWorktreeRootFromStatus(host, snapshot.repoPath)
    const confirmed = await this.confirmExistingBranch(input.workspaceId, branchName, config)
    if (confirmed.snapshot.hostId !== snapshot.hostId || confirmed.snapshot.repoPath !== snapshot.repoPath ||
        !await this.pathsMatch(confirmed.snapshot.hostId, confirmed.branch.worktreePath, path, snapshot.repoPath)) {
      throw new WorktreeRetainedError(
        'git-failed',
        `The Worktree branch ${branchName} was created at an unconfirmed path, so it was not registered.`
      )
    }
    return await this.register(config, {
      id: mintObjectId(),
      name: branchName,
      hostId: confirmed.snapshot.hostId,
      path,
      kind: 'worktree',
      repoPath: confirmed.snapshot.repoPath,
      branch: branchName
    })
  }

  /**
   * Remove one worktree and withdraw its workspace record.
   *
   * A fan-out that cannot clean up is a fan-out that leaks: N directories and N workspace rows every
   * time someone compares approaches. This is the symmetric half of createForBranch, and it is a general
   * capability rather than fan-out scaffolding.
   *
   * Uncommitted work is refused by default. Losing an agent's output because it happened to be the lane
   * you did not pick is the one outcome this must never produce silently, so discarding is opt-in and
   * says what it is.
   */
  async removeWorktree(
    input: { workspaceId: string; discardChanges?: boolean },
    config: AppConfig
  ): Promise<{ config: AppConfig; removedPath: string }> {
    const workspace = this.workspace(config, input.workspaceId)
    if (!isWorktreeWorkspace(workspace) || !workspace.repoPath) {
      throw new Error(`Workspace is not a worktree: ${workspace.name}`)
    }
    const host = this.hostFor(workspace.hostId)

    // The dirty check needs a directory to inspect. When the record outlives the directory — which is
    // exactly what `record-not-withdrawn` leaves behind — `status --porcelain` cannot run at all: git
    // exits 128 with "cannot change to", which `assertGit` turns into a `git-failed`. That is the first
    // of two places a half-finished removal used to die on retry.
    //
    // So the probe is skipped when there is provably no directory. This does not weaken the protection —
    // its subject is uncommitted work, and an absent directory holds none.
    const directoryPresent = await this.pathPresent(host, workspace.path)
    if (!input.discardChanges && directoryPresent) {
      // `status --porcelain` is empty exactly when there is nothing to lose: no modifications, no staged
      // changes, no untracked files. Anything at all means stop and say so.
      const status = await host.run(
        'git',
        ['-C', workspace.path, 'status', '--porcelain'],
        GIT_DISCOVERY_OPTIONS
      )
      this.assertGit(status, 'Could not inspect the worktree for uncommitted changes')
      if (status.stdout.trim() !== '') {
        throw new WorktreeRetainedError(
          'uncommitted-changes',
          `Worktree has uncommitted changes: ${workspace.name}. Review them, or remove it explicitly discarding the changes.`
        )
      }
    }

    const removal = await host.run(
      'git',
      input.discardChanges
        ? ['-C', workspace.repoPath, 'worktree', 'remove', '--force', '--', workspace.path]
        : ['-C', workspace.repoPath, 'worktree', 'remove', '--', workspace.path],
      GIT_MUTATION_OPTIONS
    )
    // The second place a retry used to die, and the one that actually made `record-not-withdrawn`
    // permanent. Our own successful `worktree remove` deregisters the entry, so on the next attempt git
    // has nothing left to remove and says so — verified against real git, one fresh repository per case:
    // a retry after a completed removal exits 128 with "is not a working tree", for plain and `--force`
    // alike. Reading that as a failure meant the record could never be withdrawn, no matter how many
    // times the user tried.
    //
    // Both halves of this condition are required, because that one sentence covers two situations git
    // does not distinguish (see `isNotAWorkingTreeStderr`): the entry we already removed, and a path
    // that was never a worktree. The directory is what separates them, and it was already measured
    // above — a caller who hands us a live directory git does not know still gets a loud failure, which
    // is right, because nothing has been removed and the path is wrong.
    //
    // Deliberately NOT keyed on the exit code or on "any failure with a missing directory": a locked
    // worktree prints a different sentence ("cannot remove a locked working tree") and an unreachable
    // repository prints another ("cannot change to"), both of which are real failures with real
    // remedies. Each was probed; each must still be raised, and a locked worktree whose directory is
    // gone — the one case where a coarser rule would silently deregister something a person locked on
    // purpose — is the reason this reads the sentence rather than the situation.
    const alreadyGone =
      removal.exitCode !== 0 && !directoryPresent && isNotAWorkingTreeStderr(removal.stderr)
    if (!alreadyGone) this.assertGit(removal, 'Git worktree removal failed')

    // Deliberately NO `git worktree prune` here. It looked like hygiene, but it is both redundant and
    // dangerous: `worktree remove` already deletes the admin entry, so the path is immediately
    // re-addable (verified against real git), while `prune` deregisters EVERY worktree whose directory
    // happens to be missing right now — an unmounted volume or a directory someone moved by hand. This
    // method is a general capability, so that would silently drop an unrelated worktree's registration
    // for callers that never asked to touch it.

    // Withdrawn only after git confirmed: a record removed ahead of a failed removal would strand a
    // real directory with nothing pointing at it.
    //
    // Past this line the directory is GONE, so a failure here is not the same event as a failure above it.
    // The record still names a path that no longer exists, which is why this is its own classification
    // rather than being folded into the caller's catch — a consumer told "retained" without it will offer
    // to discard work that is already deleted.
    //
    // Retrying does reach this line again: both places that used to turn a retry into a `git-failed` are
    // now gated on the directory being provably absent, so the second attempt skips straight to the save
    // that failed. That is deliberate — this classification names a record that still needs withdrawing,
    // so it has to be reachable a second time or it is a dead end wearing a recoverable name.
    let nextConfig: AppConfig
    try {
      nextConfig = await this.configWriter.save({
        ...config,
        workspaces: config.workspaces.filter((item) => item.id !== workspace.id)
      }, config)
    } catch (error) {
      throw new WorktreeRetainedError(
        'record-not-withdrawn',
        `Removed the worktree at ${workspace.path}, but could not update the workspace list: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
    return { config: nextConfig, removedPath: workspace.path }
  }

  /**
   * Keep one lane of a fan-out, tear down the rest.
   *
   * The closing move of a bake-off: the user picked a winner, so that lane's worktree and its Session
   * stay exactly as they are, and the losing lanes are removed. This does not re-implement teardown — it
   * calls `removeWorktree` once per loser, which is why the dirty-tree protection is still in force:
   * a losing lane that still holds uncommitted work (an agent's output the user never chose to discard)
   * is refused, left on disk, kept in the record set, and reported as retained. Silently discarding the
   * lane a person did not pick is the one outcome this must never produce.
   *
   * One loser that cannot be cleaned up never strands the others that can — the clean lanes are removed
   * and the retained ones are reported with which of the three retention states they are in, mirroring how
   * a fan-out's launch failures never stop its successes. Whether to throw a retained lane away is a
   * per-lane, explicit choice made through `removeWorktree({ discardChanges: true })`; this batch has no
   * blanket "discard every dirty loser" switch, because that is exactly the data-loss lever the protection
   * exists to remove.
   */
  async keepOneOfFanOut(
    input: { keepWorkspaceId: string; removeWorkspaceIds: readonly string[] },
    config: AppConfig
  ): Promise<KeepOneOfFanOutResult> {
    // The winner must exist. Reporting a lane as kept when there is no such workspace would be a lie, and
    // failing here is better than quietly keeping nothing while tearing the others down.
    const kept = this.workspace(config, input.keepWorkspaceId)

    const outcomes: FanOutTeardownOutcome[] = []
    let current = config
    for (const workspaceId of input.removeWorkspaceIds) {
      // Never tear down the lane we were told to keep, even if a caller mistakenly lists it among the
      // losers. Removing the winner is precisely the mistake this guard exists to refuse.
      if (workspaceId === kept.id) continue
      try {
        const removal = await this.removeWorktree({ workspaceId }, current)
        current = removal.config
        outcomes.push({ status: 'removed', workspaceId, removedPath: removal.removedPath })
      } catch (error) {
        // `retained` says the removal did not complete; `retention` says how far it got, because only the
        // failing step knows. Two of the three leave the lane's directory intact (the protection refused,
        // or git failed) and are safe to describe as "still there to review". The third — git removed it
        // and the record write failed — does not, so it must not be reported as if it did: this used to
        // be one hardcoded sentence for all of them, and the batch banner told the user the lane still
        // held changes while its directory was already gone.
        outcomes.push({ status: 'retained', workspaceId, ...classifyRetention(error) })
      }
    }
    return { config: current, keptWorkspaceId: kept.id, outcomes }
  }

  /**
   * Before removing this worktree: does its branch hold commits that exist nowhere else?
   *
   * Why this runs in the service rather than in the panel: only main can spawn git (the renderer is
   * sandboxed — `main/window-security.ts:44`), and only *before* the dialog opens is the answer worth
   * anything. A notice that arrives after the confirm button is reachable protects nobody.
   *
   * Every failure lands on the same answer: "could not be checked". That is the honest degradation and
   * the one the note already models — `branchRetentionNote(branch, null)` says so in words. What it must
   * never do is fall through to a count, because a count of 0 reads as "checked, safe to remove", and
   * the whole reason `orphanCountableRef` exists is that a guessed base produces exactly that 0 about
   * commits that live only in local refs (see the measured table in `base-ref.ts`).
   *
   * It also never throws. A removal must not be blocked because we could not answer a question about it;
   * the protection here is informational, and the dirty-tree refusal is the one that stops things.
   */
  async orphanCommitNote(workspaceId: string, config: AppConfig): Promise<string> {
    const workspace = this.workspace(config, workspaceId)
    const branch = isWorktreeWorkspace(workspace) ? workspace.branch : null
    // No branch means there is no branch-shaped promise to make. Fall back to the unchecked wording with
    // the workspace name so the sentence still names something the user recognizes.
    if (!branch) return branchRetentionNote(workspace.name, null)
    const repoPath = workspace.repoPath
    if (!repoPath) return branchRetentionNote(branch, null)

    const host = this.hostFor(workspace.hostId)
    const base = await this.baseRef(host, repoPath)
    // The gate, and the only place in the app that mints a countable ref. A guessed base is not
    // downgraded to a worse count — it is downgraded to no count at all.
    const countable = orphanCountableRef(base)
    if (countable === null) return branchRetentionNote(branch, null)

    let count: number | null
    try {
      const result = await host.run(
        'git',
        orphanCommitCountArgs({ repoPath, branch, baseRef: countable }),
        GIT_DISCOVERY_OPTIONS
      )
      count = parseOrphanCommitCount(result.stdout, result.exitCode)
    } catch {
      count = null
    }
    return branchRetentionNote(branch, count)
  }

  /** Ask the remote for the branch it declares as default. A throw is the same answer as a refusal. */
  private async baseRef(host: ExecutionHost, repoPath: string): Promise<BaseRef> {
    try {
      const result = await host.run('git', remoteHeadArgs(repoPath), GIT_DISCOVERY_OPTIONS)
      return parseRemoteHead(result.stdout, result.exitCode)
    } catch {
      return { ref: FALLBACK_BASE_REF, remoteRef: null, source: 'fallback' }
    }
  }

  private workspace(config: AppConfig, id: string): WorkspaceRecord {
    const workspace = config.workspaces.find((item) => item.id === id)
    if (!workspace) throw new Error(`Unknown workspace: ${id}`)
    return workspace
  }

  private async resolveRepoPath(host: ExecutionHost, path: string): Promise<string | null> {
    return resolveGitWorktreeRoot(host, path)
  }

  private async confirmExistingBranch(
    workspaceId: string,
    branchName: string,
    config: AppConfig,
    first?: GitBranchesSnapshot
  ): Promise<{
    snapshot: GitBranchesSnapshot
    branch: ConfirmedWorkspaceBranch
  }> {
    const initial = first ?? await this.list(workspaceId, config)
    this.assertRepository(initial)
    const firstBranch = initial.branches.find((item) => item.name === branchName)
    if (!isConfirmedWorkspaceBranch(firstBranch)) throw new Error(`Branch has no worktree: ${branchName}`)
    const second = await this.list(workspaceId, config)
    this.assertRepository(second)
    const secondBranch = second.branches.find((item) => item.name === branchName)
    if (!isConfirmedWorkspaceBranch(secondBranch) ||
        second.hostId !== initial.hostId ||
        second.repoPath !== initial.repoPath ||
        !await this.pathsMatch(second.hostId, secondBranch.worktreePath, firstBranch.worktreePath)) {
      throw new Error(`Branch worktree path changed: ${branchName}`)
    }
    return {
      snapshot: second,
      branch: secondBranch
    }
  }

  private async pathsMatch(hostId: string, left: string, right: string, basePath?: string): Promise<boolean> {
    const resolvedRight = hostId === 'local' && basePath && !right.startsWith('/')
      ? posix.resolve(basePath, right)
      : right
    if (workspaceLocationKey(hostId, left) === workspaceLocationKey(hostId, resolvedRight)) return true
    if (hostId !== 'local') return false
    const result = await this.hostFor(hostId).run(
      'node',
      [
        '-e',
        'const fs=require("node:fs");process.stdout.write(JSON.stringify(process.argv.slice(1).map(value=>{try{return fs.realpathSync(value)}catch{return null}})))',
        left,
        resolvedRight
      ],
      METADATA_PROBE_OPTIONS
    )
    if (result.exitCode !== 0) return false
    try {
      const values = JSON.parse(result.stdout) as unknown
      return Array.isArray(values) && values.length === 2 && typeof values[0] === 'string' && values[0] === values[1]
    } catch {
      return false
    }
  }

  /**
   * Whether something exists at `path` on that host — a symlink counts, even a broken one.
   *
   * `-e` alone answers "no" for a dangling symlink, and a dangling symlink is still something a caller
   * must not treat as absent. Two callers ask this question (git-metadata discovery, and the dirty probe's
   * precondition) and they must answer it identically: a probe that disagrees with discovery about whether
   * a path is there would make removal's behavior depend on which one ran.
   *
   * Exit 1 is the shell's honest "no". Anything else is a broken host rather than an answer, and is raised
   * — reading a failure to ask as "absent" would silently skip the dirty protection.
   */
  private async pathPresent(host: ExecutionHost, path: string): Promise<boolean> {
    const result = await host.run(
      'test',
      ['-e', path, '-o', '-L', path],
      METADATA_PROBE_OPTIONS
    )
    if (result.exitCode === 0) return true
    if (result.exitCode === 1) return false
    this.assertGit(result, 'Could not inspect the path')
    return false
  }

  private assertRepository(snapshot: WorkspaceBranchesSnapshot): asserts snapshot is GitBranchesSnapshot {
    if (snapshot.kind !== 'git-repository') throw new Error('Workspace is not a Git repository')
  }

  private assertGit(
    result: { exitCode: number; stdout: string; stderr: string },
    fallback: string
  ): void {
    // Shared with the branches service on purpose: this message reaches the user (it becomes
    // `retained.reason`, then the removal dialog's description) and it is built from git's stderr,
    // which can contain the remote URL's userinfo. See `gitFailureError`.
    if (result.exitCode !== 0) throw gitFailureError(result, fallback)
  }

  /**
   * Write the workspace record for a worktree git has **already created**.
   *
   * The failure here is not "the create failed". Git has run; the directory and the branch are on disk.
   * Only the record write is left, and if it throws, what the user has is a real worktree nothing knows
   * about — the exact mirror of `record-not-withdrawn` on the removal path, where git deleted and the
   * record write failed. That case has a name, a notice, and a place in the three-state enum. This one
   * had nothing, so it surfaced through `runFanOut`'s create-side catch as `worktree-failed`, whose
   * comment reads "Nothing was created, so nothing is stranded" — false in precisely this case. The lane
   * is reported as never started, so nobody cleans up the directory, and the next fan-out with the same
   * base name collides with it.
   *
   * Throwing the classified error instead of a bare one costs nothing and reuses the vocabulary that
   * already exists rather than inventing a second one.
   *
   * The member is `git-failed`, NOT `record-not-withdrawn`, and the near-miss is worth spelling out
   * because the names read backwards here. `record-not-withdrawn` is defined by **the directory is
   * gone** and the record survives — that is the removal path's shape, where git deletes first. Our
   * shape is its mirror in world-state, not in wording: the directory EXISTS and the record does not.
   * Reusing that member would print a notice telling the user to stop looking for work that is deleted,
   * about a checkout sitting on their disk. `git-failed` promises exactly what is true here — nothing
   * was discarded, the directory stands, and there is no discard button because there is nothing of
   * git's to undo.
   */
  private async register(config: AppConfig, workspace: WorkspaceRecord): Promise<WorkspaceSelectionResult> {
    let nextConfig: AppConfig
    try {
      nextConfig = await this.configWriter.save({
        ...config,
        workspaces: [...config.workspaces, workspace]
      }, config)
    } catch (error) {
      throw new WorktreeRetainedError(
        'git-failed',
        `The worktree at ${workspace.path} was created, but recording it failed, so it is not registered: ` +
          (error instanceof Error ? error.message : String(error))
      )
    }
    return { config: nextConfig, workspace }
  }
}
