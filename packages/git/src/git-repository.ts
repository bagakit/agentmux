import { readFile, stat } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import type {
  GitLinesInput, GitLinesResult, GitAheadBehind, GitBranchChange, GitBranchCompareInput, GitBranchComparisonResult,
  GitBranchComparisonSnapshot, GitBranchDiffDescriptor, GitDiffSide, GitDiscardReview, GitDiscardTarget, GitFileChange, GitFileDiff,
  GitPullStrategy, GitPushOptions, GitProjectIdentityResult, GitRemoteOptions, GitRemoteResult,
  GitStatusResult, GitHistoryCommit, GitHistoryInput, GitHistoryRef, GitHistoryResult, GitHistorySnapshot,
  GitCommitDetailsInput, GitCommitDetails, GitCommitDetailsResult, GitCommitDiffDescriptor
} from './types.js'
import { reviewTarget } from './review-target.js'
import { readGitHubReview } from './github-review.js'
import { readGitLabReview } from './gitlab-review.js'
import { normalizeGitProjectRemote } from './project-identity.js'

/** Structural port: no Core, process registry or UI dependency. */
export type GitCommandOptions = {
  cwd?: string
  env?: Readonly<Record<string, string | undefined>>
  input?: string | Uint8Array
  timeoutMs?: number
  signal?: AbortSignal
  maxOutputBytes?: number
}
export type GitCommandResult = { exitCode: number; stdout: string; stderr: string }
export type GitCommandRunner = {
  run(command: string, args: readonly string[], options?: GitCommandOptions): Promise<GitCommandResult>
}
export type GitLocation = { hostId: string; path: string }

/**
 * The one place git's own error text is trusted enough to show a person. Git can echo a remote URL
 * with credentials embedded in it; the secret must never reach a log line or the UI.
 *
 * Both userinfo shapes are redacted, because both carry a secret: the pair form
 * (`https://alice:ghp_secret@github.com/…`) and the bare-token form
 * (`https://ghp_secret@github.com/…`), which is how CI and `git remote set-url origin
 * https://$TOKEN@github.com/…` embed a PAT — there the entire userinfo IS the token, so a rule that
 * only fired on a colon would leak the very case that appears most often.
 *
 * The scheme prefix is what keeps this safe to widen: an ssh remote is written `git@github.com:o/r`
 * with no `://`, so it never matches and a bare `git@…` username survives intact — it is an identity,
 * not a secret, and redacting it would destroy the only useful detail in the message.
 * Pure so the redaction itself is unit-testable without running git.
 */
export function scrubGitCredentials(text: string): string {
  return text.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^@/\s]+@/g, '$1***@')
}

/**
 * The message a failed shell-out becomes: git's own words, with any credential scrubbed.
 *
 * Every caller wants the same three-step fallback (stderr, then stdout, then a written-out fallback),
 * and every caller's text can reach a UI or a log. Keeping the chain here means the scrub cannot be
 * forgotten by whoever adds the fourth caller — the alternative, three hand-written copies each
 * remembering to wrap themselves, is the exact shape that produced the leak described on
 * `gitFailureError`.
 */
export function gitFailureMessage(
  result: { stdout: string; stderr: string },
  fallback: string
): string {
  return scrubGitCredentials(result.stderr.trim() || result.stdout.trim() || fallback)
}

/**
 * The single way a failed `git` invocation becomes an `Error`.
 *
 * Why this is one function and not a method on each service: the two services that shell out to git
 * had byte-identical private `assertGit` bodies **except** that only one of them ran the message
 * through `scrubGitCredentials`. Same concept, two implementations, and the divergence was exactly
 * on the safety half — the worktree side threw raw stderr, and that string is carried verbatim into
 * `retained.reason`, then into the removal dialog's description and the logs. A remote written
 * `https://$TOKEN@host/o/r` puts the token in stderr on any failure that echoes the URL, so the leak
 * needed no unusual configuration, only a failure.
 *
 * Adding a third hand-written copy with the scrub bolted on would have left the same shape in place,
 * so the message construction itself is the thing that got centralized: there is now nowhere to put
 * a git failure into an Error that does not scrub. The guard on this is an import relation
 * (who is allowed to build a git-failure message), not a search for the word "scrub" — a name check
 * cannot tell a real call from a fresh inline copy.
 */
export function gitFailureError(
  result: { exitCode: number; stdout: string; stderr: string },
  fallback: string
): Error {
  return new Error(gitFailureMessage(result, fallback))
}

/**
 * Parse NUL-delimited `git status --porcelain=v1 --branch` output.
 *
 * `-z` is the whole point: entries are separated by NUL, which disables git's C-quoting, so a path
 * with a space, a quote, a newline, or CJK bytes arrives verbatim between two NULs — no unescaping,
 * no locale. The parser therefore never sees a filename it has to decode, only bytes to slice.
 *
 * Layout: an optional `## <branch-info>` header token, then one `XY<space><path>` token per change.
 * A rename or copy (`R`/`C` in either column) spends a second token on the original path, which this
 * consumes in lockstep. Pure — it takes a string and returns data, so every shape below is testable
 * against a fixed string with no git process in the loop.
 */
export function parseGitStatusPorcelain(
  output: string
): { branch: string | null; changes: GitFileChange[] } {
  const tokens = output.split('\0')
  let branch: string | null = null
  const changes: GitFileChange[] = []
  let cursor = 0
  while (cursor < tokens.length) {
    const token = tokens[cursor]
    cursor += 1
    if (!token) continue
    if (token.startsWith('## ')) {
      branch = parseBranchHeader(token.slice(3))
      continue
    }
    // `XY<space><path>`: two status columns, a separator, then the path. Anything shorter is not a
    // status entry and is skipped rather than mis-sliced.
    if (token.length < 4) continue
    const index = token[0]!
    const worktree = token[1]!
    const path = token.slice(3)
    const renameOrCopy = index === 'R' || index === 'C' || worktree === 'R' || worktree === 'C'
    let origPath: string | null = null
    if (renameOrCopy && cursor < tokens.length) {
      origPath = tokens[cursor]!
      cursor += 1
    }
    changes.push({
      path,
      origPath,
      index,
      worktree,
      // X is the index-vs-HEAD column: any non-blank, non-`?` mark means something is staged.
      staged: index !== ' ' && index !== '?',
      // Y is the worktree-vs-index column.
      unstaged: worktree !== ' ' && worktree !== '?',
      untracked: index === '?' && worktree === '?'
    })
  }
  return { branch, changes }
}

/**
 * The current branch out of the `--branch` header. `## main`, `## main...origin/main [ahead 1]`, and
 * `## No commits yet on main` all resolve to `main`; a detached `## HEAD (no branch)` resolves to
 * null. Branch names cannot contain spaces or `...`, so splitting on those recovers the local name.
 */
function parseBranchHeader(header: string): string | null {
  if (header.startsWith('HEAD (no branch)')) return null
  const noCommits = header.match(/^No commits yet on (.+)$/)
  const text = noCommits ? noCommits[1]! : header
  const local = text.split('...')[0]!.split(' ')[0]!.trim()
  return local || null
}

// The fatal git prints when the path it was asked to remove is not one of its registered worktrees.
// Anchored for the same reason as the sentence above: an unanchored match would also accept a stderr
// that merely mentions the phrase beside a real error.
//
// This one sentence covers two very different situations, and git gives no way to tell them apart from
// the message alone (verified against real git 2.50.1, one fresh repository per case):
//
//   - the entry was already deregistered — which is what our own successful `worktree remove` leaves
//     behind, so a retry after a half-finished removal lands here;
//   - the path was never a worktree at all — a caller passing a directory git does not know.
//
// The discriminator is not in the message, it is on disk: the first case has no directory left, the
// second is a path someone still has. So the caller must consult presence before reading this as
// "already gone" — this predicate deliberately answers only the narrower question of which sentence
// git printed. A locked worktree ("cannot remove a locked working tree") and an unreachable repository
// ("cannot change to") print different sentences and are therefore excluded here, which is the point:
// each of those is a real failure with a real remedy, and neither means the worktree is gone.
const NOT_A_WORKING_TREE = /^fatal: '.+' is not a working tree\n?$/

/**
 * Is this stderr git's "that path is not one of my worktrees" sentence, and nothing else?
 *
 * A predicate rather than the pattern, for the same reason as its sibling above: the anchoring is the
 * load-bearing part and a caller holding the RegExp could re-litigate it.
 *
 * **This answers half a question.** It says which sentence git printed, not what the caller should do.
 * Two situations produce this exact sentence and only the filesystem separates them — an entry we
 * already removed, versus a path that was never a worktree — so a caller that treats this alone as
 * "already gone" would also swallow a genuinely wrong path. The presence check belongs to the caller.
 */
export function isNotAWorkingTreeStderr(stderr: string): boolean {
  return NOT_A_WORKING_TREE.test(stderr)
}

// Non-interactive, non-localized environment for every git invocation.
// - LC_ALL/LANG=C: porcelain output is parsed by structure and known phrases, so a translated git
//   would break the parser. The locale lock keeps the bytes predictable.
// - GIT_TERMINAL_PROMPT=0: this runs in an unattended main process, so git must fail fast rather than
//   block forever reading a credential prompt from a terminal that is not there.
// - GIT_SSH_COMMAND BatchMode: the same no-hang guarantee for any transport that reaches ssh. Local
//   status/stage/commit never touch ssh; the baseline is set here so remote verbs added later inherit
//   it instead of each rediscovering the hang.
//
// The `undefined` entries UNSET an inherited variable rather than setting one: `runProcess` starts from
// `{ ...process.env }` and, per its contract, deletes any key whose value is `undefined`. This closes a
// silent wrong-repository leak (#765): `git -C <dir>` positions git's CWD but does NOT override an
// exported repo-location variable — measured against real git 2.50.1. So a user who exports any of these
// in their shell (a common dotfile shape, and anyone who has scripted a bare repo) had every AgentMux
// git operation — status, stage, commit, discard, diff, worktree add/remove — silently pointed at
// another repository, succeeding against the wrong tree. Which five, and why exactly these:
//   - GIT_DIR: git reads refs/objects from there; `-C <workspace>` then reports the OTHER repo's branch
//     and its files as deletions — SILENT, exit 0, the worst case (measured: branch flips target→decoy).
//   - GIT_WORK_TREE: relocates the working tree; the other repo's files appear as changes — also silent.
//   - GIT_INDEX_FILE / GIT_OBJECT_DIRECTORY / GIT_COMMON_DIR: point staging/object lookup elsewhere;
//     these fail loud (`fatal: bad object HEAD`, `unable to read <oid>`) rather than silently, but a
//     loud failure against the wrong store is still a failure we caused and must not inherit.
// Deliberately NOT unset, because each was measured to have NO observable effect on our commands and
// unsetting a variable git ignores would be a vacuous guard arm: GIT_NAMESPACE, GIT_CEILING_DIRECTORIES,
// GIT_ALTERNATE_OBJECT_DIRECTORIES (all left the branch and change list identical to baseline). If a
// future verb makes one of them bite, add it here WITH a test that observes the difference — the list is
// a decision backed by measurement, not a fixed catalogue.
//
// Exported because the no-hang guarantee is a property of *every* git invocation in the main process,
// not of this file. The worktree service used to carry its own two-key `{LC_ALL, LANG}` copy on two of
// its five calls: the locale half was duplicated, the anti-hang half was simply absent, and its
// mutating verbs (`worktree add`/`remove`) — the ones that can block longest — had no env at all. What
// is shared is the environment, not the clock: timeouts legitimately differ per verb (a network fetch
// is not a `rev-parse`), so each site still chooses its own `timeoutMs`/`maxOutputBytes` and spreads
// this in.
export const GIT_NONINTERACTIVE_ENV = {
  LC_ALL: 'C',
  LANG: 'C',
  GIT_TERMINAL_PROMPT: '0',
  GIT_SSH_COMMAND: 'ssh -o BatchMode=yes',
  // Unset (value `undefined` → runProcess deletes the key). See the header comment for why these five.
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  GIT_COMMON_DIR: undefined
} as const

const GIT_RUN_OPTIONS = {
  env: GIT_NONINTERACTIVE_ENV,
  timeoutMs: 20_000,
  maxOutputBytes: 2 * 1024 * 1024
} as const

// Same runner as the worktree reader, including SSH. Inspect just this path and return
// a small witness, never file bytes. A missing tracked file may also lack a parent.
// BSD and GNU stat use different formats. Both lstat the final link itself.
const DISCARD_REVISION = `set -eu
cd -P "$1"
file="./$2"
if stat -c '%d:%i' . >/dev/null 2>&1; then
  stat -c '%d:%i' .
  entry() { stat -c '%d:%i:%f:%s:%y:%z' "$file"; }
else
  stat -f '%d:%i' .
  entry() { stat -f '%d:%i:%p:%z:%Fm:%Fc' "$file"; }
fi
parent=\${file%/*}
while [ "$parent" != . ]; do
  [ ! -L "$parent" ] || exit 1
  parent=\${parent%/*}
done
if [ -L "$file" ]; then
  entry
elif [ -f "$file" ]; then
  before=$(entry)
  git hash-object --stdin < "$file"
  [ "$before" = "$(entry)" ] || exit 1
  echo "$before"
elif [ ! -e "$file" ] && [ "$3" = deleted ]; then
  echo missing
else
  exit 1
fi`

const DISCARD_CHANGED = 'The selected change no longer matches. Refresh Changes and select the file again.'

// Same-host filesystem facts are independent of Git's display text. A .git
// entry or bare repository structure preserves the diagnostic after Git fails.
const METADATA_OBSERVATION = `
const fs = require('node:fs'), path = require('node:path');
const requestedPath = process.argv[1];
try {
  let directory = fs.realpathSync(requestedPath);
  if (!fs.statSync(directory).isDirectory()) throw new Error();
  const entry = name => { try { return fs.lstatSync(name) } catch (error) { if (error.code === 'ENOENT') return undefined; throw error } };
  let hasMetadata = false;
  while (true) {
    if (entry(path.join(directory, '.git')) ||
        (entry(path.join(directory, 'objects'))?.isDirectory() &&
         (entry(path.join(directory, 'refs'))?.isDirectory() || entry(path.join(directory, 'HEAD'))))) {
      hasMetadata = true; break;
    }
    const parent = path.dirname(directory); if (parent === directory) break; directory = parent;
  }
  process.stdout.write(JSON.stringify({ requestedPath, hasMetadata }));
} catch { process.stdout.write(JSON.stringify({ requestedPath, unavailable: true })); process.exitCode = 1 }
`

/** Shared SDK/host discovery. A failed metadata observation remains unknown. */
export async function resolveGitWorktreeRoot(host: GitCommandRunner, path: string): Promise<string | null> {
  const result = await host.run('git', ['-C', path, 'rev-parse', '--show-toplevel'], GIT_RUN_OPTIONS)
  if (result.exitCode === 0) {
    const root = result.stdout.trim()
    if (!root) throw new Error('Git returned an empty repository path')
    return root
  }
  if (result.exitCode === 128) {
    const observation = await host.run('node', ['-e', METADATA_OBSERVATION, path], {
      ...GIT_RUN_OPTIONS, env: { ...GIT_NONINTERACTIVE_ENV, NODE_OPTIONS: undefined, NODE_PATH: undefined }
    })
    if (observation.exitCode !== 0) throw gitFailureError(result, 'Repository observation is unavailable')
    let value: unknown
    try { value = JSON.parse(observation.stdout) } catch { throw new Error('Invalid repository metadata observation') }
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (value as { requestedPath?: unknown }).requestedPath !== path ||
      typeof (value as { hasMetadata?: unknown }).hasMetadata !== 'boolean') throw new Error('Invalid repository metadata observation')
    if ((value as { hasMetadata: boolean }).hasMetadata === false) return null
  }
  throw gitFailureError(result, 'Workspace repository observation failed')
}

// Network verbs (push/pull/fetch) get a longer clock and a larger output ceiling than local plumbing:
// a real transfer can legitimately take longer than a `rev-parse`, and the no-hang guarantee comes from
// the non-interactive env (BatchMode ssh + GIT_TERMINAL_PROMPT=0), not from a short timeout. Local
// plumbing this task adds (rev-parse/rev-list for ahead-behind) keeps the short `GIT_RUN_OPTIONS` bound.
const GIT_REMOTE_RUN_OPTIONS = {
  env: GIT_NONINTERACTIVE_ENV,
  timeoutMs: 120_000,
  maxOutputBytes: 4 * 1024 * 1024
} as const

/**
 * The one place a remote git failure is turned into something a person can act on. Pure: it takes the
 * captured stdout/stderr and returns a classification, so every branch below is unit-testable with a
 * fixed string and no git process in the loop.
 *
 * Two rules make this safe rather than merely convenient:
 *   1. Every returned message is scrubbed of credentials first — git echoes the remote URL, which can
 *      carry `user:token@`, into both the rejection line and the "failed to push" line. The token must
 *      never reach the UI or a log, so redaction happens before any text leaves this function.
 *   2. Only a `fatal:`-prefixed line matching a known "no upstream" phrase is swallowed as no-upstream.
 *      A hook or progress line can echo the words "no upstream" without being a benign missing-upstream;
 *      requiring the fatal: prefix keeps an auth/corruption error from masquerading as no-upstream and
 *      being silently hidden.
 */
export function classifyGitRemoteError(result: { stdout: string; stderr: string }): GitRemoteResult {
  const raw = `${result.stderr}\n${result.stdout}`
  const message = scrubGitCredentials((result.stderr.trim() || result.stdout.trim()))
  if (NO_UPSTREAM_FATAL.test(raw)) return { kind: 'no-upstream', message }
  if (NON_FAST_FORWARD.test(raw)) return { kind: 'non-fast-forward', message }
  if (DIVERGED.test(raw)) return { kind: 'diverged', message }
  return { kind: 'error', message }
}

// A push git itself refused because the local tip is behind its remote counterpart — the actionable
// "remote has updates, sync first" case, distinct from a transport or auth failure.
const NON_FAST_FORWARD = /\(non-fast-forward\)|\bUpdates were rejected because\b/

// A pull that cannot be reconciled without a merge/rebase decision. The first phrase is `--ff-only`
// refusing; the second is a bare pull on a host with no pull.rebase/pull.ff policy, which is exactly
// a diagnostic refusal; it never authorizes a second mutation.
const DIVERGED = /fatal: Not possible to fast-forward|fatal: Need to specify how to reconcile divergent branches/

// The two shapes git prints when the current branch has no upstream to push to or compare against.
// Anchored to the `fatal:` prefix so only git's own fatal — never an echoed hook/progress line — is
// treated as benign missing-upstream.
const NO_UPSTREAM_FATAL =
  /fatal: (no upstream configured for branch|The current branch .+ has no upstream branch|You are not currently on a branch)/

// The pull strategy the caller pins, mapped to the git flag. `auto` (the default) pins nothing and
// lets Git's own config decide. Failure never selects a different strategy.
const STRATEGY_FLAG: Record<GitPullStrategy | 'auto', string | null> = {
  auto: null,
  'ff-only': '--ff-only',
  merge: '--no-rebase',
  rebase: '--rebase'
}

/**
 * Reject a ref-like input (remote name, branch, refspec) that could be read as an option. Refs have no
 * pathspec escape hatch the way file paths do (`:(literal)`), so the only safe rule is an outright ban
 * on a leading `-` plus the control/space/`~^:?*[` bytes git forbids in a ref anyway. A path uses
 * `toLiteralPathspec` instead; a ref uses this.
 */
function assertSafeRef(value: string, label: string): string {
  if (value === '') throw new Error(`A ${label} is required`)
  if (value.startsWith('-')) throw new Error(`A ${label} cannot begin with "-"`)
  if (/[\0\n\r\t ~^:?*[\\]/.test(value)) throw new Error(`Invalid ${label}: ${value}`)
  return value
}

/**
 * Turn a user-supplied path into a pathspec that git cannot misread as a flag or a pattern.
 *
 * `:(literal)` disables git's pathspec magic so `*`, `:`, and friends are matched byte-for-byte, and
 * combined with a `--` terminator in the argv, a file literally named `-x` is still a path and never
 * an option. This is the correct defense for paths — an outright ban on `-`-prefixed names would break
 * real files — whereas refs (added in later tasks) have no pathspec and must reject `-` instead.
 */
function toLiteralPathspec(path: string): string {
  if (path === '') throw new Error('A file path is required')
  if (path.includes('\0')) throw new Error('Invalid file path')
  return `:(literal)${path}`
}

/**
 * The two fatals `git show HEAD:<path>` prints when the path is not in HEAD: it was never committed
 * (`does not exist in`), or it is on disk but untracked (`exists on disk, but not in`). Both mean the
 * old side is absent — which is exactly how an added file is drawn.
 *
 * The REF span is the literal `HEAD`, not a wildcard, and that is what stops a longer line from
 * matching: `readHeadBlob` only ever asks for `HEAD:<path>`, git echoes the rev it was given verbatim
 * (measured, including under a detached HEAD), so the message must end in `'HEAD'` and nothing may
 * follow it. A line like `… but not in 'HEAD:sub' at 'refs/heads/x'` fails on the ref, not on a fence.
 *
 * The PATH span stays `.+`. Fencing it as `[^']*` looks tighter and is a real defect: git does NOT
 * escape a single quote inside the path it echoes, so a legitimately-added file named `bob's.txt`
 * prints `fatal: path 'bob's.txt' exists on disk, but not in 'HEAD'` — measured byte-for-byte against
 * real git. A fenced span stops at the embedded quote, the match fails, and the whole diff throws
 * instead of drawing the file as added. Fencing the path buys nothing here (the ref literal already
 * pins the tail) and costs every path containing a quote.
 *
 * One deliberate limit: a path containing a NEWLINE splits this into two lines, so the one-line
 * requirement below rejects it and the failure surfaces as an error. That is the safe direction — the
 * alternative is a pattern that spans newlines, which would let a genuine multi-line stderr match.
 *
 * The "nothing else on stderr" requirement in {@link isPathAbsentInHead} is the second half of the
 * decision and the load-bearing one. Absence is not provable from the fatal alone: git prints the SAME
 * `exists on disk, but not in 'HEAD'` fatal when it could not READ the tree it has to walk to answer
 * the question — measured against real git, an unreadable tree object yields
 *
 *     error: unable to open loose object <tree oid>: Permission denied
 *     error: unable to open loose object <tree oid>: Permission denied
 *     fatal: path 'tracked.txt' exists on disk, but not in 'HEAD'
 *
 * A predicate that only tests the fatal reads that as "not in HEAD" and draws a committed file as
 * newly added — the entire HEAD side silently disappears from the diff, which is the corrupt-object
 * case this comment used to claim was excluded. So absence additionally requires that stderr carry
 * NOTHING but that one fatal: any other diagnostic line means git was telling us something else as
 * well, and the failure must surface as the real error it is.
 *
 * The collision is on path resolution, not content: an unreadable BLOB says `fatal: bad object
 * HEAD:<path>` instead, which never resembled absence. Measured — and the reason the guard's real-git
 * case makes the *tree* unreadable (git-service.test.ts).
 */
const PATH_ABSENT_IN_HEAD = /^fatal: path .+ (?:does not exist in|exists on disk, but not in) 'HEAD'$/m

function isPathAbsentInHead(stderr: string): boolean {
  const lines = stderr.split('\n').filter((line) => line.trim() !== '')
  return lines.length === 1 && PATH_ABSENT_IN_HEAD.test(lines[0]!)
}

/**
 * The fatal `git show HEAD:<path>` prints in a repository that has no commits yet — a brand-new
 * project (`git init`, nothing committed). HEAD is *unborn*: it names a branch ref that does not exist,
 * so there is no tree to read and no path can be "in HEAD". Every file on disk is therefore genuinely
 * new — exactly the added-file shape {@link isPathAbsentInHead} already draws, and a normal state, not
 * an error. Before this, that fatal reached `assertGit` and surfaced raw in the diff pane; a fresh
 * project could not have its files diffed at all.
 *
 * This is a DIFFERENT sentence from the path fatals above — git names neither the path nor a tree, only
 * the rev it could not resolve — so it is its own predicate rather than a widened path pattern. The
 * message is git's, captured byte-for-byte from real git (git 2.50.1, one fresh `git init` with no
 * commit): `fatal: invalid object name 'HEAD'.`, exit 128. The trailing `\.` is git's own period.
 *
 * The REF span is the literal `HEAD`, not a wildcard: `readHeadBlob` only ever asks for `HEAD:<path>`,
 * so a fatal naming any other rev (`invalid object name '@'.`, `'HEAD~1'.` — both measured) did not come
 * from the read we made and is not evidence about HEAD.
 *
 * The sole-line requirement is the load-bearing half — the same discipline the sibling carries, and not
 * decoration. An unborn HEAD is the ONLY state that prints this exact sentence: a HEAD that resolves to
 * a missing or unreadable commit prints the PATH fatal instead (with `error:` companion lines when the
 * object is unreadable), and `git rev-parse --verify --quiet HEAD` exits 0 for those but 1 for a
 * genuinely unborn HEAD (all measured). So this sentence, standing alone, cannot be a corruption in
 * disguise — but if git ever pairs it with other diagnostics, that extra text means git is telling us
 * something more, and the failure must surface rather than be flattened into "added".
 */
const HEAD_UNBORN = /^fatal: invalid object name 'HEAD'\.$/

function isHeadUnborn(stderr: string): boolean {
  const lines = stderr.split('\n').filter((line) => line.trim() !== '')
  return lines.length === 1 && HEAD_UNBORN.test(lines[0]!)
}

/** The largest blob or worktree file held as diffable text; anything larger is reported as binary. */
const MAX_DIFF_BYTES = 2 * 1024 * 1024
/** Git's inexact rename search (`-l`) is quadratic in changed files; past this many it skips that search and
 * warns, and the full file list is still returned. It never limits how many changed files are read. */
const RENAME_DETECTION_LIMIT = 1_000
const FULL_COMMIT_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u

const MAX_HISTORY_PAGE = 100

// Reuse only immutable first-page bytes. Each read still observes this runner's
// exact repository and current refs; decorations and checkedAt are never cached.
// Weak ownership lets released Hosts take their cache with them. Oversized pages
// simply use the normal Git path, so this metadata budget cannot limit history.
const HISTORY_CACHE_BYTES = 1024 * 1024
const HISTORY_CACHE_ENTRIES = 16
const historyPages = new WeakMap<GitCommandRunner, { pages: Map<string, string>; bytes: number }>()

function cachedHistoryPage(host: GitCommandRunner, key: string): string | undefined {
  const cache = historyPages.get(host), output = cache?.pages.get(key)
  if (output !== undefined) { cache!.pages.delete(key); cache!.pages.set(key, output) }
  return output
}

function rememberHistoryPage(host: GitCommandRunner, key: string, output: string): void {
  const bytes = Buffer.byteLength(key) + Buffer.byteLength(output)
  if (bytes > HISTORY_CACHE_BYTES) return
  let cache = historyPages.get(host)
  if (!cache) { cache = { pages: new Map(), bytes: 0 }; historyPages.set(host, cache) }
  const previous = cache.pages.get(key)
  if (previous !== undefined) { cache.bytes -= Buffer.byteLength(key) + Buffer.byteLength(previous); cache.pages.delete(key) }
  cache.pages.set(key, output); cache.bytes += bytes
  while (cache.bytes > HISTORY_CACHE_BYTES || cache.pages.size > HISTORY_CACHE_ENTRIES) {
    const oldest = cache.pages.keys().next().value!
    cache.bytes -= Buffer.byteLength(oldest) + Buffer.byteLength(cache.pages.get(oldest)!)
    cache.pages.delete(oldest)
  }
}

/** Raw pretty format preserves original parents, including a shallow boundary; %P can rewrite them. */
export function parseGitHistory(output: string): Omit<GitHistoryCommit, 'refs'>[] {
  if (output === '') return []
  const blocks = output.split(/(?=^commit [0-9a-f]+\n)/mu).filter(Boolean)
  return blocks.map(block => {
    const end = block.indexOf('\n\n')
    const header = block.slice(0, end).split('\n')
    const oid = header[0]?.slice('commit '.length) ?? ''
    if (end < 0 || !header[0]?.startsWith('commit ') || !FULL_COMMIT_OID.test(oid) ||
      !header.some(line => /^tree [0-9a-f]+$/u.test(line))) throw new Error('Git returned invalid history metadata')
    const parents = header.filter(line => line.startsWith('parent ')).map(line => line.slice(7))
    if (parents.some(parent => !FULL_COMMIT_OID.test(parent))) throw new Error('Git returned invalid history parents')
    const author = /^author (.*) <[^>]*> (-?\d+) [+-]\d{4}$/u.exec(header.find(line => line.startsWith('author ')) ?? '')
    if (!author) throw new Error('Git returned invalid history author metadata')
    const seconds = Number(author[2])
    const authoredAt = Number.isSafeInteger(seconds) && Math.abs(seconds * 1000) <= 8.64e15 ? seconds * 1000 : null
    const message = block.slice(end + 2).split('\n').map(line => line.startsWith('    ') ? line.slice(4) : line).join('\n').trim()
    return { oid, parents, author: author[1]!, authoredAt, subject: message.split(/\n\s*\n/u)[0]!.replace(/\n/gu, ' ').trim() }
  })
}

function assertComparisonPath(path: string): void {
  if (typeof path !== 'string' || path === '' || path.includes('\0') ||
    path.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error('Comparison file paths must be repository-relative')
  }
}

/** name-status -z has separate status/path tokens; rename consumes old then new path. */
function parseBranchChanges(output: string): GitBranchChange[] {
  if (output === '') return []
  if (!output.endsWith('\0')) throw new Error('Git returned an incomplete comparison file list')
  const tokens = output.slice(0, -1).split('\0')
  const entries: GitBranchChange[] = []
  for (let cursor = 0; cursor < tokens.length;) {
    const status = tokens[cursor++]!
    const firstPath = tokens[cursor++]
    if (firstPath === undefined) throw new Error('Git returned an incomplete comparison file entry')
    assertComparisonPath(firstPath)
    let path = firstPath
    let origPath: string | null = null
    let change: GitBranchChange['change']
    if (/^R\d{1,3}$/u.test(status)) {
      origPath = firstPath
      const renamedPath = tokens[cursor++]
      if (renamedPath === undefined) throw new Error('Git returned an incomplete rename entry')
      assertComparisonPath(renamedPath)
      path = renamedPath
      change = 'renamed'
    } else {
      switch (status) {
        case 'A': change = 'added'; break
        case 'D': change = 'deleted'; break
        case 'M': change = 'modified'; break
        case 'T': change = 'type-changed'; break
        default: throw new Error(`Git returned an unsupported comparison status: ${status}`)
      }
    }
    entries.push({ path, origPath, change })
  }
  return entries
}

/**
 * One side of a diff as read from the working tree: absent (the file is not on disk), present but too
 * large to hold as text, or present with its raw bytes. Kept separate from {@link GitDiffSide} so the
 * binary/text decision — a NUL scan on the bytes — lives in one pure place.
 */
export type WorktreeFileRead =
  | { present: false }
  | { present: true; oversized: true }
  | { present: true; oversized: false; bytes: Buffer }

/** Reads a worktree file by absolute path. Injectable so the diff logic is testable without a disk. */
export type WorktreeReader = (absolutePath: string) => Promise<WorktreeFileRead>

/**
 * The default worktree reader: node fs, with the same size ceiling git blobs get. A missing file is
 * `present: false` (that is how a deleted file is drawn), a non-file (a directory) likewise, and a file
 * past the ceiling is `oversized` rather than read into memory.
 */
export const readLocalWorktreeFile: WorktreeReader = async (absolutePath) => {
  let info
  try {
    info = await stat(absolutePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { present: false }
    throw error
  }
  if (!info.isFile()) return { present: false }
  if (info.size > MAX_DIFF_BYTES) return { present: true, oversized: true }
  return { present: true, oversized: false, bytes: await readFile(absolutePath) }
}

/** Same-host bytes for text command transports. The script is constant; the path is a positional arg. */
export function createRunnerWorktreeReader(runner: GitCommandRunner): WorktreeReader {
  return async absolutePath => {
    let result: GitCommandResult
    try {
      result = await runner.run('sh', ['-c',
        'if [ -f "$1" ]; then base64 < "$1"; elif [ -d "$1" ]; then exit 44; elif [ ! -x "$(dirname "$1")" ]; then exit 46; elif [ ! -e "$1" ] && [ ! -L "$1" ]; then exit 45; else exit 46; fi',
        'agentmux-git-read', absolutePath], { timeoutMs: 20_000, maxOutputBytes: 3 * 1024 * 1024 })
    } catch (error) {
      if (isOutputLimitError(error)) return { present: true, oversized: true }
      throw error
    }
    if (result.exitCode === 44 || result.exitCode === 45) return { present: false }
    if (result.exitCode !== 0) throw new Error('Could not read the file on its execution host')
    const encoded = result.stdout.replace(/\s/gu, '')
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)) {
      throw new Error('The execution host returned invalid file bytes')
    }
    const bytes = Buffer.from(encoded, 'base64')
    return bytes.byteLength > MAX_DIFF_BYTES
      ? { present: true, oversized: true }
      : { present: true, oversized: false, bytes }
  }
}

/** True when a caught error is the executor's output-byte-limit rejection — treat that blob as binary. */
function isOutputLimitError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'COMMAND_OUTPUT_LIMIT'
  )
}

/** Fold a worktree read into a diff side, deciding binary from a NUL scan of the actual bytes. */
function worktreeReadToDiffSide(read: WorktreeFileRead): GitDiffSide {
  if (!read.present) return { present: false }
  if (read.oversized) return { present: true, binary: true }
  if (read.bytes.includes(0)) return { present: true, binary: true }
  return { present: true, binary: false, text: read.bytes.toString('utf8') }
}

/** Decide binary from a NUL scan of blob text git printed for the HEAD side. */
function blobTextToDiffSide(text: string): GitDiffSide {
  if (text.includes('\0')) return { present: true, binary: true }
  return { present: true, binary: false, text }
}

/**
 * Build a structured single-file diff from its two sides. Pure: `change` is derived from which sides
 * are present and, when both are present text, whether the text differs. A binary side forces a
 * present/present pair to `modified` (there is no text to compare), and never carries raw bytes.
 */
export function buildFileDiff(path: string, oldSide: GitDiffSide, newSide: GitDiffSide): GitFileDiff {
  const binary = (oldSide.present && oldSide.binary) || (newSide.present && newSide.binary)
  return { path, old: oldSide, new: newSide, binary, change: classifyDiffChange(oldSide, newSide) }
}

function classifyDiffChange(oldSide: GitDiffSide, newSide: GitDiffSide): GitFileDiff['change'] {
  if (!oldSide.present && !newSide.present) return 'unchanged'
  if (!oldSide.present) return 'added'
  if (!newSide.present) return 'deleted'
  if (oldSide.binary || newSide.binary) return 'modified'
  return oldSide.text === newSide.text ? 'unchanged' : 'modified'
}

/**
 * Resolve a relative path to an absolute one that is provably inside `root`, or throw.
 *
 * Two callers, and they pass DIFFERENT roots on purpose — each fences the path against the directory
 * that path is actually relative to:
 *   - `discard` passes the repository root, because its path is repo-root-relative (porcelain's own
 *     coordinate). This is the guard standing in front of `git clean`, the one verb that deletes files
 *     from disk: a `../` traversal or an absolute path must never let a discard reach outside the repo.
 *   - `diff` passes the WORKSPACE directory, because its path is workspace-relative — and the absolute
 *     path returned here is what the worktree side of the diff actually reads.
 *
 * For `diff` the anchor is load-bearing for **where the accepted path lands**, not for what it rejects.
 * Rejection cannot tell the two anchors apart: `../sibling/x.ts` escapes the workspace *and* the repo
 * root, so both anchors throw on it (measured). What the wrong anchor buys is worse than a rejection —
 * `resolve(repoRoot, 'src/a.ts')` names the repo-root file while the HEAD side, resolved by git from the
 * workspace, names the subfolder's. The two halves of one diff would then be two different files, and it
 * would look like a plain modification. That mismatch is what the subfolder test kills.
 *
 * Hence `root`, not `repoRoot`: the parameter is "whatever this path is relative to". Pure (path
 * arithmetic only, no fs), so the traversal rejection is unit-testable on its own.
 */
export function assertInWorktree(root: string, relativePath: string): string {
  if (relativePath === '') throw new Error('A file path is required')
  if (relativePath.includes('\0')) throw new Error('Invalid file path')
  const base = resolve(root)
  const absolute = resolve(base, relativePath)
  if (absolute !== base && !absolute.startsWith(base + sep)) {
    throw new Error(`Path is outside the worktree: ${relativePath}`)
  }
  return absolute
}


/**
 * Local git source control: read what changed on the current branch, stage one file, commit.
 *
 * Runs through an injected structural command runner and explicit location.
 * Host authorization and workspace configuration remain the caller's responsibility. All parsing lives in the pure functions above; this
 * class only assembles hardened argv and normalizes errors.
 */
export class GitRepository {
  constructor(
    private readonly location: GitLocation,
    private readonly runner: GitCommandRunner,
    private readonly readWorktreeFile: WorktreeReader
  ) {}

  async projectIdentity(): Promise<GitProjectIdentityResult> {
    const workspace = this.location
    const unavailable = (reason: string): GitProjectIdentityResult => ({ kind: 'unavailable',
      hostId: workspace.hostId, workspacePath: workspace.path, reason })
    try {
      const host = this.runner
      const repoPath = await this.resolveRepoPath(host, workspace.path)
      if (repoPath === null) return { kind: 'not-a-git-repository', hostId: workspace.hostId, workspacePath: workspace.path }
      const remotes = await host.run('git', ['-C', repoPath, 'remote'], GIT_RUN_OPTIONS)
      this.assertGit(remotes, 'Could not read repository sources')
      const names = remotes.stdout.trim() ? remotes.stdout.trim().split('\n') : []
      if (names.length === 0) return { kind: 'no-remote', hostId: workspace.hostId, repoPath }
      const source = names.includes('origin') ? 'origin' : names.length === 1 ? names[0]! : null
      if (source === null) return unavailable('Repository source is ambiguous; choose projects manually.')
      // get-url reads configuration and expands insteadOf without contacting the
      // remote. Push URLs and a fork's unrelated upstream do not establish identity.
      const urls = await host.run('git', ['-C', repoPath, 'remote', 'get-url', '--all', '--', source], GIT_RUN_OPTIONS)
      this.assertGit(urls, 'Could not read the configured repository source')
      const values = urls.stdout.replace(/\n$/u, '').split('\n')
      const normalized: string[] = []
      for (const value of values) {
        const identity = normalizeGitProjectRemote(value)
        if (identity === null) return unavailable('Repository source is not a supported network repository address; choose projects manually.')
        normalized.push(identity)
      }
      const identities = [...new Set(normalized)].sort()
      return { kind: 'known', hostId: workspace.hostId, repoPath, identities }
    } catch (error) {
      return unavailable(scrubGitCredentials(error instanceof Error ? error.message : 'Repository source observation failed.'))
    }
  }

  async review(url: string) {
    return this.withReviewSource(url, async (target, original) => {
      const read = target.route === 'pull' ? readGitHubReview : readGitLabReview
      const result = await read(this.runner, target)
      return { ...result, hostId: this.location.hostId, workspacePath: this.location.path, repoPath: original }
    })
  }

  /** Local immutable coordinates supplied by a reader. Only the service can attest a review note. */
  async lines(input: GitLinesInput): Promise<GitLinesResult> {
    const { commitOid, path, line } = input
    assertComparisonPath(path)
    if (this.commitOid(commitOid) !== commitOid || !Number.isSafeInteger(line) || line < 1) throw new Error('Use an exact commit and a positive line number.')
    return this.withReviewSource(input.url, async (_target, repoPath) => {
      if (input.repoPath !== repoPath) throw new Error('Return to the original review repository and retry.')
      const local: GitCommandRunner = { run: (command, args, options) => this.runner.run(command, args, {
        ...options, env: { ...options?.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' }
      }) }
      const kind = await this.comparisonGit(local, repoPath, ['cat-file', '-t', commitOid], 'This revision is unavailable locally')
      if (kind.stdout.trim() !== 'commit') throw new Error('The requested revision is not a commit.')
      const blob = await this.readComparisonBlob(local, repoPath, commitOid, path)
      if (!blob.present) throw new Error('The file is missing at this revision.')
      if (blob.binary) throw new Error('The file is binary or too large to preview.')
      // Scan once, retaining just the requested line and up to three neighbors on each side.
      const firstLine = Math.max(1, line - 3)
      const lines: string[] = []
      for (let at = 0, n = 1; at < blob.text.length && n <= line + 3; n++) {
        const end = blob.text.indexOf('\n', at)
        if (n >= firstLine) lines.push(blob.text.slice(at, end < 0 ? undefined : end).replace(/\r$/u, ''))
        if (end < 0) break
        at = end + 1
      }
      if (lines.length <= line - firstLine) throw new Error('This line is missing at the requested revision.')
      return { hostId: this.location.hostId, workspacePath: this.location.path, input, firstLine, lines }
    })
  }

  private async withReviewSource<T>(url: string, read: (target: ReturnType<typeof reviewTarget>, repoPath: string) => Promise<T>): Promise<T> {
    const original = await this.projectIdentity()
    if (original.kind !== 'known' || original.identities.length !== 1) {
      throw new Error('Could not confirm a single project for this repository. Check its origin or sole remote and retry.')
    }
    const target = reviewTarget(original.identities[0]!, url)
    const result = await read(target, original.repoPath)
    const current = await this.projectIdentity()
    if (current.kind !== 'known' || current.repoPath !== original.repoPath || current.identities.length !== 1 ||
        current.identities[0] !== original.identities[0]) throw new Error('The repository source changed. Check the original remote and retry.')
    return result
  }

  async history(input: GitHistoryInput = {}): Promise<GitHistoryResult> {
    const limit = input.limit ?? 50
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_HISTORY_PAGE) throw new Error('History page size must be between 1 and 100')
    const workspace = this.location
    const host = this.runner
    const repoPath = await this.resolveRepoPath(host, workspace.path)
    if (repoPath === null) return { kind: 'not-a-git-repository', hostId: workspace.hostId, workspacePath: workspace.path }
    let snapshot: GitHistorySnapshot
    let cacheable = false
    const offset = input.cursor?.offset ?? 0
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid history cursor offset')
    if (input.cursor) {
      snapshot = input.cursor.snapshot
      if (!snapshot || snapshot.hostId !== workspace.hostId || snapshot.repoPath !== repoPath ||
        !Array.isArray(snapshot.refs) || !Array.isArray(snapshot.roots) ||
        !Number.isFinite(snapshot.checkedAt) || (input.ref !== undefined && input.ref !== snapshot.selectedRef)) {
        throw new Error('History cursor does not belong to this repository and reference')
      }
      for (const ref of snapshot.refs) {
        this.commitOid(ref.oid)
        if (!(ref.kind === 'head' && ref.name === 'HEAD') &&
          !(ref.kind === 'local' && ref.name.startsWith('refs/heads/')) &&
          !(ref.kind === 'remote' && ref.name.startsWith('refs/remotes/')) &&
          !(ref.kind === 'tag' && ref.name.startsWith('refs/tags/'))) throw new Error('Invalid history reference')
      }
      for (const root of snapshot.roots) this.commitOid(root)
      const expected = this.historyRoots(snapshot.refs, snapshot.selectedRef)
      if (JSON.stringify(expected) !== JSON.stringify(snapshot.roots)) throw new Error('History cursor roots changed')
    } else {
      const observation = await this.observedRefs(host, repoPath), refs = observation.refs
      if (observation.cacheable && observation.graftPath) {
        // Legacy grafts, like shallow boundaries, can alter traversal without
        // changing roots. Missing cache eligibility never prevents a Git read.
        try {
          const grafts = await this.readWorktreeFile(observation.graftPath)
          cacheable = !grafts.present || !grafts.oversized && grafts.bytes.length === 0
        } catch { /* This optional metadata observation only disables reuse. */ }
      }
      const selectedRef = input.ref ?? null
      snapshot = { hostId: workspace.hostId, repoPath, selectedRef, refs,
        roots: this.historyRoots(refs, selectedRef), checkedAt: Date.now() }
    }
    if (snapshot.roots.length === 0) return { kind: 'ready', snapshot, commits: [], nextCursor: null }
    // Cursor reads continue through Git, including its missing-object checks.
    // Fresh first-page roots have just been read by observedRefs. Raw bytes are
    // reparsed on every hit, so callers cannot mutate a later result's parents.
    const pageKey = JSON.stringify([workspace.hostId, repoPath, snapshot.roots, limit])
    const cached = cacheable ? cachedHistoryPage(host, pageKey) : undefined
    const output = cached ?? (await this.comparisonGit(host, repoPath,
      ['log', '--no-color', '--no-decorate', '--no-show-signature', '--topo-order', '--format=raw', '--no-abbrev',
        `--max-count=${limit + 1}`, `--skip=${offset}`, '--stdin', '--'], 'Could not read the fixed history commits',
      snapshot.roots.join('\n') + '\n')).stdout
    // Roots are immutable complete OIDs, never revision expressions supplied through stdin.
    const parsed = parseGitHistory(output)
    if (parsed.length > limit + 1 || new Set(parsed.map(commit => commit.oid)).size !== parsed.length) throw new Error('Git returned an invalid history page')
    if (cacheable && cached === undefined) rememberHistoryPage(host, pageKey, output)
    const commits = parsed.slice(0, limit).map(commit => ({ ...commit, refs: snapshot.refs.filter(ref => ref.oid === commit.oid) }))
    return { kind: 'ready', snapshot, commits, nextCursor: parsed.length > limit ? { snapshot, offset: offset + commits.length } : null }
  }

  private async observedRefs(host: GitCommandRunner, repoPath: string, commitOid?: string): Promise<{ refs: GitHistoryRef[]; cacheable: boolean; graftPath: string }> {
      const [enumerated, head] = await Promise.all([this.comparisonGit(host, repoPath,
        ['for-each-ref', ...(commitOid ? [`--points-at=${commitOid}`] : []), '--format=%(refname)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00%(*objectname)',
          'refs/heads', 'refs/remotes', 'refs/tags'], 'Could not read history references'),
        host.run('git', ['-C', repoPath, 'rev-parse', '--path-format=absolute', '--git-path', 'info/grafts',
          '--is-shallow-repository', '--verify', '--quiet', 'HEAD^{commit}'], GIT_RUN_OPTIONS)])
      const records = enumerated.stdout.split('\n').filter(Boolean)
      const refs: GitHistoryRef[] = records.flatMap(record => {
        const [name, type, object, peeledType, peeled] = record.split('\0')
        if (!name || !type || !object || record.split('\0').length !== 5) throw new Error('Git returned invalid history references')
        const kind: GitHistoryRef['kind'] = name.startsWith('refs/heads/') ? 'local' : name.startsWith('refs/remotes/') ? 'remote' : 'tag'
        const oid = type === 'commit' ? object : peeledType === 'commit' ? peeled : null
        if (!oid) {
          if (kind !== 'tag') throw new Error('History branch does not point to a readable commit')
          return []
        }
        return [{ name, kind, oid: this.commitOid(oid) }]
      })
      const headFields = head.stdout.replace(/\n$/u, '').split('\n'), headOid = headFields.pop(), shallow = headFields.pop()
      if (head.exitCode === 0) refs.push({ name: 'HEAD', kind: 'head', oid: this.commitOid(headOid ?? '') })
      else {
        const symbolic = await this.comparisonGit(host, repoPath, ['symbolic-ref', '--quiet', 'HEAD'], 'Could not read history HEAD')
        const name = symbolic.stdout.trim()
        if (!name.startsWith('refs/heads/')) throw new Error('History HEAD does not identify a local branch')
        const exists = await host.run('git', ['-C', repoPath, 'show-ref', '--verify', '--quiet', name], GIT_RUN_OPTIONS)
        if (exists.exitCode !== 1 || exists.stderr.trim()) throw gitFailureError(head, 'History HEAD is unreadable')
      }
    // A shallow boundary is mutable independently of root OIDs (for example
    // after deepen). Keep such reads on Git instead of retaining their pages.
    return { refs: commitOid ? refs.filter(ref => ref.oid === commitOid) : refs, cacheable: shallow === 'false', graftPath: headFields.join('\n') }
  }

  private historyRoots(refs: GitHistoryRef[], selectedRef: string | null): string[] {
    if (selectedRef !== null) {
      const ref = refs.find(ref => ref.name === selectedRef && ref.kind !== 'tag')
      if (!ref) throw new Error('Selected history reference has no observed commit')
      return [ref.oid]
    }
    return [...new Set(refs.filter(ref => ref.kind !== 'tag').map(ref => ref.oid))].sort()
  }

  async compareBranches(
    input: GitBranchCompareInput
  ): Promise<GitBranchComparisonResult> {
    if (!input || (input.mode !== 'merge-base' && input.mode !== 'two-point')) {
      throw new Error('Choose an explicit branch comparison mode')
    }
    const workspace = this.location
    const host = this.runner
    const repoPath = await this.resolveRepoPath(host, workspace.path)
    if (repoPath === null) {
      return { kind: 'not-a-git-repository', hostId: workspace.hostId, workspacePath: workspace.path }
    }
    const [baseOid, targetOid] = await Promise.all([
      this.resolveBranchCommit(host, repoPath, input.baseBranch),
      this.resolveBranchCommit(host, repoPath, input.targetBranch)
    ])
    let comparisonBaseOid = baseOid
    if (input.mode === 'merge-base') {
      const result = await this.comparisonGit(host, repoPath, ['merge-base', baseOid, targetOid],
        'These branches have no readable common ancestor; choose two-commit comparison explicitly')
      comparisonBaseOid = this.commitOid(result.stdout)
    }
    const snapshot: GitBranchComparisonSnapshot = {
      hostId: workspace.hostId, repoPath, mode: input.mode,
      baseBranch: input.baseBranch, targetBranch: input.targetBranch,
      baseOid, targetOid, comparisonBaseOid
    }
    const result = await this.comparisonGit(host, repoPath,
      ['diff', '--no-ext-diff', '--no-textconv', '--name-status', '-z', '-M',
        `-l${RENAME_DETECTION_LIMIT}`, comparisonBaseOid, targetOid, '--'], 'Could not compare the selected commits')
    return {
      kind: 'ready', snapshot, entries: parseBranchChanges(result.stdout),
      warnings: result.stderr.trim() ? [scrubGitCredentials(result.stderr.trim())] : []
    }
  }

  async branchDiff(
    descriptor: GitBranchDiffDescriptor
  ): Promise<GitFileDiff> {
    const snapshot = descriptor?.snapshot
    const file = descriptor?.file
    if (!snapshot || !file || (snapshot.mode !== 'merge-base' && snapshot.mode !== 'two-point') ||
      typeof snapshot.hostId !== 'string' || typeof snapshot.repoPath !== 'string') {
      throw new Error('A fixed branch comparison descriptor is required')
    }
    for (const oid of [snapshot.baseOid, snapshot.targetOid, snapshot.comparisonBaseOid]) this.commitOid(oid)
    if (snapshot.mode === 'two-point' && snapshot.comparisonBaseOid !== snapshot.baseOid) {
      throw new Error('Two-commit comparison must read its selected base commit')
    }
    assertComparisonPath(file.path)
    if (file.origPath !== null) assertComparisonPath(file.origPath)
    const workspace = this.location
    const host = this.runner
    const repoPath = await this.requireRepoPath()
    if (workspace.hostId !== snapshot.hostId || repoPath !== snapshot.repoPath) {
      throw new Error('The Workspace no longer refers to this comparison repository')
    }
    const [oldSide, newSide] = await Promise.all([
      this.readComparisonBlob(host, repoPath, snapshot.comparisonBaseOid, file.origPath ?? file.path),
      this.readComparisonBlob(host, repoPath, snapshot.targetOid, file.path)
    ])
    return buildFileDiff(file.path, oldSide, newSide)
  }

  /** Full message and changed files from one immutable commit and an explicit direct parent. */
  async commitDetails(input: GitCommitDetailsInput): Promise<GitCommitDetailsResult> {
    const oid = this.commitOid(input?.oid)
    const workspace = this.location
    const host = this.runner
    const repoPath = await this.resolveRepoPath(host, workspace.path)
    if (repoPath === null) return { kind: 'not-a-git-repository', hostId: workspace.hostId, workspacePath: workspace.path }
    const metadata = await this.readCommitMetadata(host, repoPath, oid)
    const parentOid = input.parentOid === undefined ? metadata.parents[0] ?? null : this.commitOid(input.parentOid)
    this.assertCommitParent(metadata.parents, parentOid)
    const args = parentOid === null
      ? ['diff-tree', '--root', '--no-commit-id', '-r', '--no-ext-diff', '--no-textconv', '--name-status', '-z', '-M', `-l${RENAME_DETECTION_LIMIT}`, oid, '--']
      : ['diff', '--no-ext-diff', '--no-textconv', '--name-status', '-z', '-M', `-l${RENAME_DETECTION_LIMIT}`, parentOid, oid, '--']
    const changes = await this.comparisonGit(host, repoPath, args, 'Could not read the commit files')
    const warnings = changes.stderr.trim() ? [scrubGitCredentials(changes.stderr.trim())] : []
    let refs: GitHistoryRef[] = []
    try { refs = (await this.observedRefs(host, repoPath, oid)).refs }
    catch (error) {
      // Decorations are observations, not prerequisites for the fixed commit's readable content.
      // Keep their unknown state explicit rather than reporting an authoritative empty reference set.
      warnings.push('Commit references unavailable. Reload this fixed commit to retry: ' +
        scrubGitCredentials(error instanceof Error ? error.message : String(error)))
    }
    return { kind: 'ready', snapshot: { hostId: workspace.hostId, repoPath, commitOid: oid, parentOid },
      commit: { ...metadata, refs }, entries: parseBranchChanges(changes.stdout),
      warnings }
  }

  /** Read only the selected commit and parent blobs; never re-resolve a branch or read the worktree. */
  async commitDiff(descriptor: GitCommitDiffDescriptor): Promise<GitFileDiff> {
    const snapshot = descriptor?.snapshot
    const file = descriptor?.file
    if (descriptor?.kind !== 'commit' || !snapshot || !file ||
      typeof snapshot.hostId !== 'string' || typeof snapshot.repoPath !== 'string') {
      throw new Error('A fixed commit comparison descriptor is required')
    }
    const oid = this.commitOid(snapshot.commitOid)
    const parentOid = snapshot.parentOid === null ? null : this.commitOid(snapshot.parentOid)
    assertComparisonPath(file.path)
    if (file.origPath !== null) assertComparisonPath(file.origPath)
    const repoPath = await this.requireRepoPath()
    if (this.location.hostId !== snapshot.hostId || repoPath !== snapshot.repoPath) {
      throw new Error('The Workspace no longer refers to this comparison repository')
    }
    const metadata = await this.readCommitMetadata(this.runner, repoPath, oid)
    this.assertCommitParent(metadata.parents, parentOid)
    const [oldSide, newSide] = await Promise.all([
      parentOid === null ? Promise.resolve<GitDiffSide>({ present: false })
        : this.readComparisonBlob(this.runner, repoPath, parentOid, file.origPath ?? file.path),
      this.readComparisonBlob(this.runner, repoPath, oid, file.path)
    ])
    return buildFileDiff(file.path, oldSide, newSide)
  }

  private assertCommitParent(parents: string[], parentOid: string | null): void {
    if (parentOid === null ? parents.length !== 0 : !parents.includes(parentOid)) {
      throw new Error('The comparison parent is not a direct parent of this commit')
    }
  }

  private async readCommitMetadata(host: GitCommandRunner, repoPath: string, oid: string): Promise<Omit<GitCommitDetails, 'refs'>> {
    const type = await this.comparisonGit(host, repoPath, ['cat-file', '-t', oid], 'Could not read the selected commit object')
    if (type.stdout.trim() !== 'commit') throw new Error('The selected object is not a commit')
    const result = await this.comparisonGit(host, repoPath,
      ['show', '--no-patch', '--no-notes', '--no-show-signature', '--encoding=UTF-8',
        '--format=format:%H%x00%P%x00%an%x00%at%x00%cn%x00%ct%x00%s%x00%ae%x00%B', '--end-of-options', oid, '--'],
      'Could not read the full commit message')
    const fields = result.stdout.split('\0')
    if (fields.length !== 9 || fields[0] !== oid) throw new Error('Git returned invalid commit details')
    // Pretty-format %P rewrites parents at shallow boundaries. The commit object retains the truth.
    const object = await this.comparisonGit(host, repoPath, ['cat-file', 'commit', oid], 'Could not read the commit parents')
    const end = object.stdout.indexOf('\n\n')
    if (end < 0) throw new Error('Git returned invalid commit headers')
    const parents = object.stdout.slice(0, end).split('\n').filter(line => line.startsWith('parent ')).map(line => this.commitOid(line.slice(7)))
    const timestamp = (value: string): number | null => {
      if (!/^-?\d+$/u.test(value)) throw new Error('Git returned invalid commit time')
      const seconds = Number(value)
      return Number.isSafeInteger(seconds) && Math.abs(seconds * 1000) <= 8.64e15 ? seconds * 1000 : null
    }
    return { oid, parents, author: fields[2]!, authoredAt: timestamp(fields[3]!),
      committer: fields[4]!, committedAt: timestamp(fields[5]!), subject: fields[6]!, authorEmail: fields[7]!, message: fields[8]! }
  }

  private commitOid(value: string): string {
    if (typeof value !== 'string' || !FULL_COMMIT_OID.test(value.trim())) {
      throw new Error('Git comparison requires a complete commit object ID')
    }
    return value.trim()
  }

  private async resolveBranchCommit(host: GitCommandRunner, repoPath: string, branch: string): Promise<string> {
    if (typeof branch !== 'string' || !branch || branch.startsWith('-') || branch.includes('\0')) {
      throw new Error('Choose a valid local branch name')
    }
    const ref = `refs/heads/${branch}`
    await this.comparisonGit(host, repoPath, ['check-ref-format', ref], 'Invalid local branch name')
    const result = await this.comparisonGit(host, repoPath,
      ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], 'Selected local branch has no readable commit')
    return this.commitOid(result.stdout)
  }

  private async comparisonGit(host: GitCommandRunner, repoPath: string, args: string[], failure: string, input?: string) {
    let result
    try {
      result = await host.run('git', ['--no-replace-objects', '-C', repoPath, ...args], input === undefined ? GIT_RUN_OPTIONS : { ...GIT_RUN_OPTIONS, input })
    } catch (error) {
      if (isOutputLimitError(error)) throw error
      throw gitFailureError({ exitCode: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }, failure)
    }
    this.assertGit(result, failure)
    return result
  }

  private async readComparisonBlob(host: GitCommandRunner, repoPath: string, oid: string, path: string): Promise<GitDiffSide> {
    // Absence comes from a successful exact tree lookup, never a stderr pattern or failed show.
    const tree = await this.comparisonGit(host, repoPath,
      ['ls-tree', '--full-tree', '-z', oid, '--', toLiteralPathspec(path)], 'Could not read the comparison tree')
    if (tree.stdout === '') return { present: false }
    const records = tree.stdout.split('\0')
    const entry = /^(\d{6}) (blob|tree|commit) ([0-9a-f]+)\t([\s\S]+)$/u.exec(records[0] ?? '')
    if (records.length !== 2 || records[1] !== '' || !entry || entry[4] !== path) {
      throw new Error('Git returned an invalid comparison tree entry')
    }
    if (entry[2] !== 'blob') throw new Error('This comparison entry is not a readable file blob')
    const blobOid = this.commitOid(entry[3]!)
    try {
      const blob = await this.comparisonGit(host, repoPath, ['cat-file', 'blob', blobOid], 'Could not read the comparison file')
      return blobTextToDiffSide(blob.stdout)
    } catch (error) {
      if (isOutputLimitError(error)) return { present: true, binary: true }
      throw error
    }
  }

  async status(): Promise<GitStatusResult> {
    const workspace = this.location
    const host = this.runner
    const repoPath = await this.resolveRepoPath(host, workspace.path)
    if (repoPath === null) {
      return { kind: 'not-a-git-repository', hostId: workspace.hostId, workspacePath: workspace.path }
    }
    // Run at the working-tree root so porcelain's root-relative paths and the root-relative pathspec
    // used by `stage` describe the same file. `--untracked-files=all` lists new files individually
    // rather than collapsing a new directory into one entry the user cannot stage piecemeal.
    // Changes only needs the branch name. `aheadBehind` measures the effective upstream separately.
    const result = await host.run(
      'git',
      ['-C', repoPath, 'status', '--porcelain=v1', '-z', '--branch', '--no-ahead-behind', '--untracked-files=all'],
      GIT_RUN_OPTIONS
    )
    this.assertGit(result, 'Could not read Git status')
    const { branch, changes } = parseGitStatusPorcelain(result.stdout)
    const repoRelativePrefix = await this.resolveRepoRelativePrefix(host, workspace.path)
    return { kind: 'git-repository', hostId: workspace.hostId, repoPath, branch, changes, repoRelativePrefix }
  }

  async stage(path: string): Promise<void> {
    const workspace = this.location
    const host = this.runner
    // Build the pathspec before resolving the repo, so an empty or NUL-bearing path fails loudly
    // without a git round-trip.
    const pathspec = toLiteralPathspec(path)
    const repoPath = await this.resolveRepoPath(host, workspace.path)
    if (repoPath === null) throw new Error('Workspace is not a Git repository')
    const result = await host.run(
      'git',
      // `--` terminates options; `:(literal)<path>` makes the argument an exact path. Together they
      // close both shell injection (argv is an array, never a string) and flag injection.
      ['-C', repoPath, 'add', '--', pathspec],
      GIT_RUN_OPTIONS
    )
    this.assertGit(result, 'Could not stage the file')
  }

  async commit(message: string): Promise<void> {
    const workspace = this.location
    const text = message.trim()
    if (!text) throw new Error('A commit message is required')
    const host = this.runner
    const repoPath = await this.resolveRepoPath(host, workspace.path)
    if (repoPath === null) throw new Error('Workspace is not a Git repository')
    const result = await host.run(
      'git',
      // The message goes in over stdin (`--file=-`), never in argv: that removes any length limit and
      // any chance of a message that starts with `-` being read as an option. `--cleanup=whitespace`
      // pins behavior regardless of the host's `commit.cleanup` config, so a line the user typed
      // starting with `#` is kept rather than silently dropped.
      ['-C', repoPath, 'commit', '--file=-', '--cleanup=whitespace'],
      { ...GIT_RUN_OPTIONS, input: text }
    )
    this.assertGit(result, 'Could not create the commit')
  }

  /**
   * A structured single-file diff: the HEAD blob (old side) paired with the worktree file (new side),
   * built by reading blobs — never by parsing unified-diff text.
   *
   * **`workspacePath` is WORKSPACE-relative**, unlike the `path` taken by `stage` / `unstage` /
   * `discard`, which is repo-root-relative. The two coordinates differ whenever a workspace is a
   * subfolder of its repository, and the split is deliberate rather than an accident of history: this
   * value lives in editor space on both sides of the call. Its callers hold the editor surface's
   * `path`, the same string as the document key and the tab identity, and `buildFileDiff` echoes it
   * back into the payload the editor renders. Making it repo-relative would mean the store held two
   * different strings for one open file (记忆 two-resolutions-that-happen-to-agree). The git panel's
   * write verbs sit on the other side of that line: they consume porcelain's own output and hand the
   * same coordinate straight back to a pathspec, so they stay repo-relative.
   *
   * The conversion is done by **git itself**, via the `HEAD:./<path>` rev syntax evaluated with `-C`
   * at the workspace directory: `./` makes git resolve the path against its own idea of the current
   * prefix. This is the reason not to resolve `rev-parse --show-prefix` here and join by hand — that
   * would be a second derivation of a fact `status()` already derives, and two derivations of one fact
   * agree until the day they don't. There is exactly one resolution, and it is git's.
   *
   * The old side comes from `git show --end-of-options HEAD:./<path>`. Two things make this correct:
   *   - `--end-of-options` guarantees a path beginning with `-` is still read as the rev, never as a
   *     flag; the rev is a single argument, so there is no pathspec to escape here. Measured: the
   *     `./` prefix does not disturb this — `HEAD:./-weird.ts` reads the file.
   *   - A failure is NOT swallowed into an empty diff. Only git's precise "path … does not exist in
   *     HEAD" / "exists on disk, but not in HEAD" fatal is read as "old side absent" (an added file).
   *     Any other failure — an unreadable tree, a corrupt object — is re-thrown. "Can't read it" is the
   *     signal that renders an added/deleted file, so it must never be a silent fallback to HEAD.
   *     Note git reports that fatal with the path it RESOLVED (repo-relative), not the `./` form we
   *     asked with; the predicate's path span is a wildcard, so it matches either way.
   * A blob too large for the executor's byte ceiling is reported as binary rather than raised as an
   * output-limit error. The new side is read straight from disk through the injected reader; a NUL byte
   * on either side (or an oversized side) marks the file binary, and binary sides carry no text.
   */
  async diff(workspacePath: string): Promise<GitFileDiff> {
    const workspace = this.location
    // Assert repo membership for the same reason the other verbs do — a plain folder has no diff — but
    // discard the root: every path below is resolved against the WORKSPACE, not the repo root.
    await this.requireRepoPath()
    // Guard the worktree read first: an escaping path must be rejected before any git or fs work. The
    // fence is the workspace directory because that is what this path is relative to, and the absolute
    // path it returns is the one the worktree side reads. Anchoring on the repo root would not *accept*
    // anything extra (`../x` escapes both), it would silently resolve to a DIFFERENT file than the HEAD
    // side git resolves from the workspace — one diff spanning two files. See `assertInWorktree`.
    const absolute = assertInWorktree(workspace.path, workspacePath)
    const host = this.runner
    const oldSide = await this.readHeadBlob(host, workspace.path, workspacePath)
    const newSide = worktreeReadToDiffSide(await this.readWorktreeFile(absolute))
    return buildFileDiff(workspacePath, oldSide, newSide)
  }

  /**
   * Read the HEAD blob for a workspace-relative path into a diff side, or mark it absent / binary.
   *
   * `cwd` is the WORKSPACE directory and the rev is `HEAD:./<path>`, so git resolves the path against
   * the workspace's own prefix. See {@link GitRepository.diff} for why the resolution belongs to git.
   */
  private async readHeadBlob(host: GitCommandRunner, cwd: string, path: string): Promise<GitDiffSide> {
    let result
    try {
      result = await host.run(
        'git',
        // `--end-of-options` fences the rev so a `-`-prefixed path cannot be read as a flag. The rev is
        // `HEAD:./<path>`, a single argument — there is no pathspec here, hence no `:(literal)`.
        ['-C', cwd, 'show', '--end-of-options', `HEAD:./${path}`],
        GIT_RUN_OPTIONS
      )
    } catch (error) {
      // A blob past the output ceiling is binary-for-our-purposes, not a hard error.
      if (isOutputLimitError(error)) return { present: true, binary: true }
      throw error
    }
    if (result.exitCode === 0) return blobTextToDiffSide(result.stdout)
    // Two benign failures, both meaning "there is no old side" — an added file. Every other failure is
    // real and must surface rather than be flattened into an empty (or HEAD-fallback) diff.
    //   - the path is not in HEAD (committed history exists, this file is not in it); or
    //   - HEAD is unborn: the repository has no commits yet, so nothing is in HEAD and every file is new.
    if (isPathAbsentInHead(result.stderr) || isHeadUnborn(result.stderr)) return { present: false }
    this.assertGit(result, 'Could not read the file from HEAD')
    return { present: false }
  }

  /**
   * Move a file out of the index back to its HEAD state, leaving the worktree copy untouched. Uses
   * `restore --staged` with the same `--`/`:(literal)` hardening as `stage`, so a `-`-prefixed name is
   * a path and never a flag.
   */
  async unstage(path: string): Promise<void> {
    const pathspec = toLiteralPathspec(path)
    const repoPath = await this.requireRepoPath()
    const result = await this.runner.run(
      'git',
      ['-C', repoPath, 'restore', '--staged', '--', pathspec],
      GIT_RUN_OPTIONS
    )
    this.assertGit(result, 'Could not unstage the file')
  }

  /** Read the selected row on demand, never as part of listing Changes. */
  async prepareDiscard(target: GitDiscardTarget): Promise<GitDiscardReview> {
    if (this.location.hostId !== target.hostId) throw new Error(DISCARD_CHANGED)
    const repoPath = await this.requireRepoPath()
    if (repoPath !== target.repoPath) throw new Error(DISCARD_CHANGED)
    const { change } = target
    assertInWorktree(repoPath, change.path)
    assertComparisonPath(change.path)
    const paths = [toLiteralPathspec(change.path)]
    if (change.origPath !== null) {
      assertComparisonPath(change.origPath)
      paths.push(toLiteralPathspec(change.origPath))
    }
    const status = await this.runner.run('git', ['-C', repoPath, 'status', '--porcelain=v1', '-z',
      '--untracked-files=all', '--', ...paths], GIT_RUN_OPTIONS)
    this.assertGit(status, 'Could not verify the selected Git change')
    const current = parseGitStatusPorcelain(status.stdout).changes.find(row => row.path === change.path)
    if (!current || current.staged || current.origPath !== change.origPath || current.index !== change.index ||
        current.worktree !== change.worktree || current.untracked !== change.untracked) throw new Error(DISCARD_CHANGED)
    let source: string | null = null
    if (!current.untracked) {
      const head = await this.runner.run('git', ['-C', repoPath, 'rev-parse', '--verify', 'HEAD^{commit}'], GIT_RUN_OPTIONS)
      this.assertGit(head, 'Could not verify the restore source')
      source = this.commitOid(head.stdout)
    }
    const entry = await this.runner.run('sh', ['-c', DISCARD_REVISION, 'agentmux-discard', repoPath,
      current.path, current.worktree === 'D' ? 'deleted' : 'present'], GIT_RUN_OPTIONS)
    if (entry.exitCode !== 0 || !entry.stdout.trim()) {
      throw new Error('Could not verify this worktree entry. Refresh Changes and review the file again.')
    }
    return { hostId: this.location.hostId, repoPath, change: current, source, revision: entry.stdout }
  }

  /** Recheck the reviewed generation even when the panel has not refreshed. */
  async discard(review: GitDiscardReview): Promise<void> {
    const current = await this.prepareDiscard(review)
    if (current.revision !== review.revision || current.source !== review.source) throw new Error(DISCARD_CHANGED)
    const pathspec = toLiteralPathspec(current.change.path)
    const args = current.source === null
      ? ['clean', '--force', '--', pathspec]
      : ['restore', '--worktree', `--source=${current.source}`, '--', pathspec]
    const result = await this.runner.run('git', ['-C', current.repoPath, ...args], GIT_RUN_OPTIONS)
    this.assertGit(result, 'Could not discard the selected change')
  }

  /**
   * Push the current branch. Defaults to `origin HEAD` with `--set-upstream`, so a first push both
   * publishes the branch and records its upstream in one call. `--force-with-lease` (never a bare
   * `--force`) is opt-in and placed before `--set-upstream` so the lease still applies to the push.
   *
   * A rejection is not thrown — it is classified into an actionable, credential-scrubbed result so the
   * UI can say "the remote has updates, sync first" rather than surface a raw stderr or, worse, a URL
   * with an embedded token.
   */
  async push(options: GitPushOptions = {}): Promise<GitRemoteResult> {
    const remote = assertSafeRef(options.remote ?? 'origin', 'remote name')
    const refspec = assertSafeRef(options.refspec ?? 'HEAD', 'refspec')
    const repoPath = await this.requireRepoPath()
    const argv = ['-C', repoPath, 'push']
    if (options.forceWithLease) argv.push('--force-with-lease')
    argv.push('--set-upstream', remote, refspec)
    return this.remote(await this.runner.run('git', argv, GIT_REMOTE_RUN_OPTIONS))
  }

  /**
   * Pull the current branch from its configured upstream — the same integration a bare `git pull`
   * performs, and the same ref ahead/behind measures against. The strategy is either pinned by the
   * caller (`ff-only` / `merge` / `rebase`) or left to Git. A failure is surfaced
   * without another integration attempt. No positional remote/refspec is passed:
   * `origin HEAD` is a push idiom (Git would
   * read `HEAD` as a remote ref to fetch), so pull relies on the upstream tracking push established.
   */
  async pull(
    options: { strategy?: GitPullStrategy } = {}
  ): Promise<GitRemoteResult> {
    const repoPath = await this.requireRepoPath()
    const host = this.runner
    const run = async (strategyFlag: string | null): Promise<GitRemoteResult> => {
      const argv = ['-C', repoPath, 'pull']
      if (strategyFlag) argv.push(strategyFlag)
      return this.remote(await host.run('git', argv, GIT_REMOTE_RUN_OPTIONS))
    }
    return run(STRATEGY_FLAG[options.strategy ?? 'auto'])
  }

  /** Fetch from a remote (default `origin`) with `--prune`, so deleted remote branches stop lingering. */
  async fetch(options: GitRemoteOptions = {}): Promise<GitRemoteResult> {
    const remote = assertSafeRef(options.remote ?? 'origin', 'remote name')
    const repoPath = await this.requireRepoPath()
    return this.remote(
      await this.runner.run('git', ['-C', repoPath, 'fetch', '--prune', remote], GIT_REMOTE_RUN_OPTIONS)
    )
  }

  /**
   * How far the current branch is ahead of / behind its effective upstream. "Effective" is the key
   * word: a branch can track `origin/main` for reads yet push to `origin/<branch>`, so the target that
   * matters is `@{push}` — the true push destination — and only if that does not resolve do we fall
   * back to the configured `@{upstream}` (which also covers a local-branch upstream like
   * `refs/heads/main`). When neither resolves, there is simply no upstream: ahead/behind are both zero.
   */
  async aheadBehind(): Promise<GitAheadBehind> {
    const repoPath = await this.resolveRepoPath(this.runner, this.location.path)
    if (repoPath === null) return { upstream: null, ahead: 0, behind: 0 }
    const host = this.runner
    const upstream = await this.effectiveUpstream(host, repoPath)
    if (upstream === null) return { upstream: null, ahead: 0, behind: 0 }
    const result = await host.run(
      'git',
      ['-C', repoPath, 'rev-list', '--left-right', '--count', `HEAD...${upstream}`],
      GIT_RUN_OPTIONS
    )
    this.assertGit(result, 'Could not count commits against the upstream')
    // `--left-right --count HEAD...<upstream>` prints "<ahead>\t<behind>": left of the symmetric-diff
    // is HEAD's own commits (ahead), right is the upstream's (behind).
    const counts = /^(\d+)\s+(\d+)\s*$/u.exec(result.stdout)
    if (!counts) throw new Error('Git returned invalid upstream counts')
    const ahead = Number(counts[1]), behind = Number(counts[2])
    if (!Number.isSafeInteger(ahead) || !Number.isSafeInteger(behind)) throw new Error('Git upstream counts exceed their range')
    return { upstream, ahead, behind }
  }

  /** Native ref-format fields: empty means unconfigured, errors remain errors. */
  private async effectiveUpstream(host: GitCommandRunner, repoPath: string): Promise<string | null> {
    const branch = await host.run('git', ['-C', repoPath, 'symbolic-ref', '--quiet', 'HEAD'], GIT_RUN_OPTIONS)
    if (branch.exitCode === 1) return null // Native symbolic-ref contract: detached HEAD.
    this.assertGit(branch, 'Could not observe the current branch')
    const ref = branch.stdout.trim()
    if (!ref.startsWith('refs/heads/')) throw new Error('Git returned an invalid branch ref')
    const observation = await host.run('git', ['-C', repoPath, 'for-each-ref', '--format=%(refname)%00%(push)%00%(upstream)', '--', ref], GIT_RUN_OPTIONS)
    this.assertGit(observation, 'Could not observe branch destinations')
    if (!observation.stdout) return null // Unborn branch: no ref object exists.
    const row = observation.stdout.replace(/\n$/u, '').split('\0')
    if (row.length !== 3 || row[0] !== ref) throw new Error('Git returned invalid branch destinations')
    for (const destination of [row[1]!, row[2]!]) {
      if (!destination) continue
      if (!destination.startsWith('refs/')) throw new Error('Git returned an invalid destination ref')
      const current = await host.run('git', ['-C', repoPath, 'for-each-ref', '--format=%(refname)', '--', destination], GIT_RUN_OPTIONS)
      this.assertGit(current, 'Could not observe the destination ref')
      if (current.stdout.trim() === destination) return destination
      if (current.stdout) throw new Error('Git returned an unexpected destination ref')
    }
    return null
  }

  /** Fold a captured remote-verb result into the discriminated result the renderer consumes. */
  private remote(result: { exitCode: number; stdout: string; stderr: string }): GitRemoteResult {
    if (result.exitCode === 0) return { kind: 'ok' }
    return classifyGitRemoteError(result)
  }

  private async requireRepoPath(): Promise<string> {
    const repoPath = await this.resolveRepoPath(this.runner, this.location.path)
    if (repoPath === null) throw new Error('Workspace is not a Git repository')
    return repoPath
  }

  /** Native root or independently observed metadata absence; never stderr. */
  private async resolveRepoPath(host: GitCommandRunner, path: string): Promise<string | null> {
    return resolveGitWorktreeRoot(host, path)
  }

  /**
   * How deep the workspace sits inside its repository, as git itself reports it.
   *
   * This must NOT be recomputed by comparing `repoPath` against `workspace.path`: the two strings come
   * from different worlds. `--show-toplevel` canonicalizes (it resolves symlinked ancestors, and on a
   * case-insensitive filesystem it echoes the on-disk casing), while `workspace.path` is the
   * uncanonicalized string the user's config stored. Any divergence in an ancestor segment makes a
   * `startsWith` comparison fail, and a failed comparison is indistinguishable from "the workspace is
   * not inside the repo" — which yields an empty prefix. macOS makes this the common case, not a
   * corner one: `/tmp` is itself a symlink to `/private/tmp`.
   *
   * An empty prefix is not a safe default here. `buildFileTreeGitStatusIndex` skips its filtering
   * entirely when the prefix is empty, so repo-relative change paths get consumed verbatim as
   * workspace-relative keys and a *clean* file inherits another file's marker.
   *
   * Deliberately its own invocation rather than a second line of the `--show-toplevel` call: a
   * directory name may contain a newline, which would make the two-value output ambiguous to split.
   * The prefix comes back raw (never `core.quotePath`-escaped) and slash-terminated, matching the
   * byte encoding of the `-z` porcelain paths it will be stripped from.
   */
  private async resolveRepoRelativePrefix(host: GitCommandRunner, path: string): Promise<string> {
    const result = await host.run('git', ['-C', path, 'rev-parse', '--show-prefix'], GIT_RUN_OPTIONS)
    this.assertGit(result, 'Could not locate the workspace inside its repository')
    // Only the trailing newline git adds is stripped — a leading or interior newline is part of a
    // legitimate directory name. The trailing `/` goes too, so the value is a bare relative path.
    return result.stdout.replace(/\n$/u, '').replace(/\/+$/u, '')
  }

  private assertGit(
    result: { exitCode: number; stdout: string; stderr: string },
    fallback: string
  ): void {
    if (result.exitCode !== 0) throw gitFailureError(result, fallback)
  }
}
