import type {
  GitBranchComparisonSnapshot, GitBranchCompareInput, GitBranchComparisonResult, GitCommitDetailsInput, GitCommitDetailsResult, GitCommitSnapshot,
  GitDiffDescriptor, GitDiffSide, GitFileDiff, GitHistoryInput, GitHistoryResult, GitHistorySnapshot, GitReviewResult, GitLinesTarget, GitLinesResult, GitWorktreesResult
} from '@agentmux/git/types'
import { isDeepStrictEqual } from 'node:util'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'
import type { AgentMuxRpcCallContext } from './public-rpc-service.js'

/** The original configured resource, discovered from app.snapshot; never a display or cwd guess. */
export type GitExpectedResource = { hostId: string; workspacePath: string }
export type GitTarget = { workspaceId: string; expectedResource: GitExpectedResource }
export type WorktreeCloseoutParams = GitTarget & { operationId: string; discardChanges?: boolean }
export type WorktreeCloseoutReceipt = {
  workspaceId: string
  targetWorkspaceId: string
  movedTabIds: string[]
  workface: 'moved' | 'pending'
  cleanup: 'pending' | 'removed' | 'kept'
  reason: string | null
}
export type GitParameterMap = {
  'git.worktrees': GitTarget
  'git.worktree.close': WorktreeCloseoutParams
  'git.lines': GitLinesTarget
  'git.review': GitTarget & { url: string }
  'git.history': GitTarget & GitHistoryInput
  'git.commit': GitTarget & GitCommitDetailsInput
  'git.compare': GitTarget & { input: GitBranchCompareInput }
  'git.diff': GitTarget & { input: GitDiffDescriptor }
}
export type GitResultMap = {
  'git.worktrees': GitWorktreesResult
  'git.worktree.close': WorktreeCloseoutReceipt
  'git.lines': GitLinesResult
  'git.review': GitReviewResult
  'git.history': GitHistoryResult
  'git.commit': GitCommitDetailsResult
  'git.compare': GitBranchComparisonResult
  'git.diff': GitFileDiff
}
export type GitMethod = keyof GitParameterMap
export type GitOpenParams = GitTarget & { oid?: string; parentOid?: string }
export type GitOpenResult = {
  workspaceId: string
  read: { kind: 'ready'; snapshot: GitCommitSnapshot | Pick<GitHistorySnapshot, 'hostId' | 'repoPath'> }
  presentation: { tabId: string; regionId: string }
}
export interface AgentMuxRpcGitOwner {
  call<M extends GitMethod>(method: M, params: GitParameterMap[M], context?: AgentMuxRpcCallContext): Promise<GitResultMap[M]>
}
export const AGENTMUX_RPC_GIT_METHODS = {
  'git.worktrees': 'long', 'git.review': 'long', 'git.lines': 'long',
  'git.compare': 'long', 'git.history': 'long', 'git.commit': 'long', 'git.diff': 'long', 'git.worktree.close': 'long'
} as const satisfies Record<GitMethod, 'short' | 'long'>
export function isGitMethod(value: unknown): value is GitMethod {
  return typeof value === 'string' && Object.hasOwn(AGENTMUX_RPC_GIT_METHODS, value)
}
function invalid(message: string, code: string): never { throw new AgentMuxError(message, code) }
function identity(value: unknown, code: string): asserts value is string {
  if (typeof value !== 'string' || !value || value === 'self' || /[\0\r\n]/u.test(value)) invalid('An exact original Git identity is required.', code)
}
function text(value: unknown, code: string): asserts value is string {
  if (typeof value !== 'string' || value.includes('\0')) invalid('Git text must be complete text data.', code)
}
function absolutePath(value: unknown, code: string): asserts value is string {
  text(value, code)
  if (!(value.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith('\\\\'))) invalid('The original absolute Git resource path is required.', code)
}
function filePath(value: unknown, code: string): asserts value is string {
  text(value, code)
  if (!value || value.startsWith('/') || value.split('/').some(part => !part || part === '.' || part === '..')) invalid('A repository-relative Git file path is required.', code)
}
function reviewUrl(value: unknown, code: string): void {
  identity(value, code)
  if (!/^https:\/\/[^/\s@?#]+\/[^?#\s]+$/u.test(value)) invalid('Use the original full HTTPS review URL without credentials, query or fragment.', code)
}
function oid(value: unknown, code: string): asserts value is string {
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value)) invalid('A complete immutable Git commit OID is required.', code)
}
function count(value: unknown, code: string): asserts value is number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) invalid('Git count or cursor is invalid.', code)
}
function array(value: unknown, code: string, consume: (item: unknown) => void): asserts value is unknown[] {
  if (!Array.isArray(value)) invalid('Git collection is invalid.', code)
  for (const item of value) consume(item)
}
function parseTarget(value: Record<string, unknown>, code: string): void {
  identity(value.workspaceId, code)
  const resource = rpcRecord(value.expectedResource, ['hostId', 'workspacePath'], code)
  identity(resource.hostId, code); absolutePath(resource.workspacePath, code)
}
export function parseGitCommitSnapshot(value: unknown, code = 'CONTROL_PROTOCOL_ERROR'): GitCommitSnapshot {
  const p = rpcRecord(value, ['hostId', 'repoPath', 'commitOid', 'parentOid'], code)
  identity(p.hostId, code); absolutePath(p.repoPath, code); oid(p.commitOid, code)
  if (p.parentOid !== null) oid(p.parentOid, code)
  return p as GitCommitSnapshot
}
function historySnapshot(value: unknown, code: string): GitHistorySnapshot {
  const p = rpcRecord(value, ['hostId', 'repoPath', 'selectedRef', 'roots', 'refs', 'checkedAt'], code)
  identity(p.hostId, code); absolutePath(p.repoPath, code)
  if (p.selectedRef !== null) identity(p.selectedRef, code)
  array(p.roots, code, item => oid(item, code))
  array(p.refs, code, item => {
    const ref = rpcRecord(item, ['name', 'kind', 'oid'], code)
    identity(ref.name, code); oid(ref.oid, code)
    if (!['head', 'local', 'remote', 'tag'].includes(String(ref.kind))) invalid('Git reference kind is invalid.', code)
  })
  if (typeof p.checkedAt !== 'number' || !Number.isFinite(p.checkedAt)) invalid('Git observation time is invalid.', code)
  return p as GitHistorySnapshot
}
function historyCursor(value: unknown, code: string) {
  const p = rpcRecord(value, ['snapshot', 'offset'], code)
  historySnapshot(p.snapshot, code); count(p.offset, code)
  return p as unknown as NonNullable<GitHistoryInput['cursor']>
}
function branchName(value: unknown, code: string): void {
  text(value, code)
  if (typeof value !== 'string' || !value || /[\r\n]/u.test(value)) invalid('An exact local branch name is required.', code)
  // Git's original check-ref-format/refs/heads owner validates native grammar.
}
function branchSnapshot(value: unknown, code: string): GitBranchComparisonSnapshot {
  const p = rpcRecord(value, ['hostId', 'repoPath', 'mode', 'baseBranch', 'targetBranch', 'baseOid', 'targetOid', 'comparisonBaseOid'], code)
  identity(p.hostId, code); absolutePath(p.repoPath, code)
  branchName(p.baseBranch, code); branchName(p.targetBranch, code)
  if (p.mode !== 'merge-base' && p.mode !== 'two-point') invalid('Git comparison mode is invalid.', code)
  for (const key of ['baseOid', 'targetOid', 'comparisonBaseOid']) oid(p[key], code)
  return p as GitBranchComparisonSnapshot
}
function diffDescriptor(value: unknown, code: string): GitDiffDescriptor {
  const p = rpcRecord(value, ['kind', 'snapshot', 'file'], code)
  if (p.kind === 'commit') parseGitCommitSnapshot(p.snapshot, code)
  else if (p.kind === undefined) branchSnapshot(p.snapshot, code)
  else invalid('Git diff must use the original bound descriptor.', code)
  const file = rpcRecord(p.file, ['path', 'origPath'], code)
  filePath(file.path, code)
  if (file.origPath !== null) filePath(file.origPath, code)
  return p as GitDiffDescriptor
}
export function parseGitParams<M extends GitMethod>(method: M, value: unknown, code = 'INVALID_CONTROL_REQUEST'): GitParameterMap[M] {
  const p = rpcRecord(value, ['workspaceId', 'expectedResource',
    ...(method === 'git.worktrees' ? [] : method === 'git.review' ? ['url'] : method === 'git.worktree.close' ? ['operationId', 'discardChanges'] : method === 'git.history' ? ['ref', 'limit', 'cursor'] : method === 'git.commit' ? ['oid', 'parentOid'] : ['input'])], code)
  parseTarget(p, code)
  if (method === 'git.review') {
    reviewUrl(p.url, code)
  } else if (method === 'git.lines') {
    const input = rpcRecord(p.input, ['repoPath', 'url', 'commitOid', 'path', 'line'], code)
    absolutePath(input.repoPath, code); reviewUrl(input.url, code)
    oid(input.commitOid, code); filePath(input.path, code); count(input.line, code)
    if (!input.line) invalid('Use a positive file line number.', code)
  } else if (method === 'git.worktree.close') {
    identity(p.operationId, code)
    if (p.discardChanges !== undefined && typeof p.discardChanges !== 'boolean') invalid('Discard changes must be an explicit boolean.', code)
  } else if (method === 'git.commit') {
    oid(p.oid, code); if (p.parentOid !== undefined) oid(p.parentOid, code)
  } else if (method === 'git.history') {
    if (p.ref !== undefined && p.ref !== null) identity(p.ref, code)
    if (p.limit !== undefined) { count(p.limit, code); if (p.limit === 0) invalid('Git page size must be positive.', code) }
    if (p.cursor !== undefined) {
      const cursor = historyCursor(p.cursor, code)
      if (cursor.snapshot.hostId !== (p.expectedResource as GitExpectedResource).hostId ||
          p.ref !== undefined && p.ref !== cursor.snapshot.selectedRef) invalid('Git cursor belongs to another Host or reference.', code)
    }
  } else if (method === 'git.compare') {
    const input = rpcRecord(p.input, ['baseBranch', 'targetBranch', 'mode'], code)
    branchName(input.baseBranch, code); branchName(input.targetBranch, code)
    if (input.mode !== 'merge-base' && input.mode !== 'two-point') invalid('Choose merge-base or two-point comparison explicitly.', code)
  } else if (method === 'git.diff') {
    const input = diffDescriptor(p.input, code)
    if (input.snapshot.hostId !== (p.expectedResource as GitExpectedResource).hostId) invalid('Git diff belongs to another Host.', code)
  }
  return p as GitParameterMap[M]
}
export function parseGitOpenParams(value: unknown, code = 'INVALID_CONTROL_REQUEST'): GitOpenParams {
  const p = rpcRecord(value, ['workspaceId', 'expectedResource', 'oid', 'parentOid'], code)
  parseTarget(p, code)
  if (p.oid !== undefined) oid(p.oid, code)
  if (p.parentOid !== undefined) {
    if (p.oid === undefined) invalid('A comparison parent requires an exact commit OID.', code)
    oid(p.parentOid, code)
  }
  return p as GitOpenParams
}
function commit(value: unknown, code: string, details = false): Record<string, unknown> {
  const p = rpcRecord(value, ['oid', 'parents', 'subject', 'author', 'authoredAt', 'refs',
    ...(details ? ['message', 'committer', 'committedAt', 'authorEmail'] : [])], code)
  oid(p.oid, code); array(p.parents, code, item => oid(item, code))
  for (const key of ['subject', 'author', ...(details ? ['message', 'committer', 'authorEmail'] : [])]) text(p[key], code)
  for (const key of ['authoredAt', ...(details ? ['committedAt'] : [])]) {
    if (p[key] !== null && (typeof p[key] !== 'number' || !Number.isFinite(p[key]))) invalid('Git commit time is invalid.', code)
  }
  array(p.refs, code, item => {
    const ref = rpcRecord(item, ['name', 'kind', 'oid'], code)
    identity(ref.name, code); oid(ref.oid, code)
    if (!['head', 'local', 'remote', 'tag'].includes(String(ref.kind))) invalid('Git reference kind is invalid.', code)
  })
  return p
}
function side(value: unknown, code: string): GitDiffSide {
  const p = rpcRecord(value, undefined, code)
  if (p.present === false) rpcRecord(p, ['present'], code)
  else if (p.present === true && p.binary === true) rpcRecord(p, ['present', 'binary'], code)
  else if (p.present === true && p.binary === false) { rpcRecord(p, ['present', 'binary', 'text'], code); text(p.text, code) }
  else invalid('Git diff side is invalid.', code)
  return p as GitDiffSide
}
export function parseGitResult<M extends GitMethod>(method: M, value: unknown, params: GitParameterMap[M]): GitResultMap[M] {
  const code = 'CONTROL_PROTOCOL_ERROR', p = rpcRecord(value, undefined, code)
  if (method === 'git.review') {
    rpcRecord(p, ['hostId', 'workspacePath', 'repoPath', 'url', 'title', 'state', 'author', 'description', 'sourceBranch', 'targetBranch', 'headOid', 'feedback'], code)
    if (p.hostId !== params.expectedResource.hostId || p.workspacePath !== params.expectedResource.workspacePath ||
        p.url !== (params as GitParameterMap['git.review']).url) invalid('Remote review belongs to another resource or URL.', code)
    absolutePath(p.repoPath, code); oid(p.headOid, code)
    branchName(p.sourceBranch, code); branchName(p.targetBranch, code)
    for (const key of ['title', 'author', 'description', 'state']) text(p[key], code)
    if (p.feedback !== null) {
      const page = rpcRecord(p.feedback, ['notes', 'clipped', 'partial'], code)
      if (typeof page.clipped !== 'boolean' || page.partial !== undefined && page.partial !== true) invalid('Missing review page boundary.', code)
      array(page.notes, code, item => {
        const note = rpcRecord(item, ['author', 'body', 'position', 'resolved', 'review', 'outdated'], code)
        text(note.author, code); text(note.body, code)
        if (note.review !== undefined && (typeof note.review !== 'string' || !['approved', 'changes-requested', 'commented', 'dismissed'].includes(note.review))) invalid('Invalid review state.', code)
        if (note.outdated !== undefined && note.outdated !== true) invalid('Invalid review revision status.', code)
        if (note.resolved !== null && typeof note.resolved !== 'boolean') invalid('Invalid review resolution state.', code)
        if (note.position === null) return
        const pos = rpcRecord(note.position, ['path', 'line', 'side', 'headOid', 'commitOid'], code)
        filePath(pos.path, code); count(pos.line, code)
        if (!pos.line || pos.side !== 'old' && pos.side !== 'new') invalid('Invalid review position.', code)
        if (pos.headOid !== null) oid(pos.headOid, code)
        if (pos.commitOid !== null) {
          oid(pos.commitOid, code)
          if (pos.side === 'new' && pos.commitOid !== pos.headOid) invalid('Invalid new-side revision.', code)
        }
      })
    }
  } else if (method === 'git.lines') {
    rpcRecord(p, ['hostId', 'workspacePath', 'input', 'firstLine', 'lines'], code)
    const { input } = params as GitLinesTarget
    if (p.hostId !== params.expectedResource.hostId || p.workspacePath !== params.expectedResource.workspacePath ||
        !isDeepStrictEqual(p.input, input)) invalid('File lines belong to another target.', code)
    count(p.firstLine, code)
    array(p.lines, code, line => {
      text(line, code)
      if (line.includes('\n')) invalid('Unexpected line break in a file line.', code)
    })
    if (p.firstLine !== Math.max(1, input.line - 3) || p.lines.length <= input.line - p.firstLine ||
        p.firstLine + p.lines.length > input.line + 4) invalid('The file preview does not cover the requested line.', code)
  } else if (method === 'git.worktrees') {
    rpcRecord(p, ['kind', 'hostId', 'workspacePath', 'checkedAt', 'directories', ...(p.kind === 'ready' ? ['repoPath', 'worktrees', 'warnings'] : p.kind === 'unavailable' ? ['reason'] : [])], code)
    identity(p.hostId, code); absolutePath(p.workspacePath, code)
    if (p.hostId !== params.expectedResource.hostId || p.workspacePath !== params.expectedResource.workspacePath ||
      typeof p.checkedAt !== 'number' || !Number.isFinite(p.checkedAt)) invalid('Git worktrees belong to another resource or invalid observation.', code)
    array(p.directories, code, item => {
      const directory = rpcRecord(item, undefined, code)
      rpcRecord(directory, ['path', 'kind', ...(directory.kind === 'directory' ? ['canonicalPath'] : directory.kind === 'unavailable' ? ['reason'] : [])], code)
      absolutePath(directory.path, code)
      if (directory.kind === 'directory') absolutePath(directory.canonicalPath, code)
      else if (directory.kind === 'unavailable') {
        text(directory.reason, code)
        if (!directory.reason) invalid('Directory observation needs an unavailable reason.', code)
      } else if (directory.kind !== 'missing' && directory.kind !== 'not-directory') invalid('Directory observation kind is invalid.', code)
    })
    const directories = p.directories as GitWorktreesResult['directories']
    const directoryPaths = new Set(directories.map(value => value.path))
    if (directoryPaths.size !== directories.length || !directoryPaths.has(params.expectedResource.workspacePath)) invalid('Directory observations are duplicated or omit the original target.', code)
    if (p.kind === 'ready') {
      absolutePath(p.repoPath, code)
      array(p.worktrees, code, item => {
        const entry = rpcRecord(item, ['path', 'branch', 'kind', 'detached', 'aliases'], code)
        absolutePath(entry.path, code)
        array(entry.aliases, code, value => absolutePath(value, code))
        if (entry.branch !== null) {
          text(entry.branch, code)
          if (!entry.branch || /[\r\n]/u.test(entry.branch)) invalid('Git worktree branch is invalid.', code)
        }
        if (!['main', 'linked', 'bare'].includes(String(entry.kind)) || typeof entry.detached !== 'boolean' ||
          (entry.kind === 'bare' ? entry.branch !== null || entry.detached : entry.detached ? entry.branch !== null : entry.branch === null)) invalid('Git worktree metadata is inconsistent.', code)
      })
      const paths = (p.worktrees as { path: string; aliases: string[] }[]).flatMap(item => [item.path, ...item.aliases])
      if (!paths.length || new Set(paths).size !== paths.length) invalid('Git worktree collection is incomplete or duplicated.', code)
      const byPath = new Map(directories.map(value => [value.path, value]))
      for (const entry of p.worktrees as { path: string; aliases: string[] }[]) {
        if (!byPath.has(entry.path)) invalid('Directory observations omit a registered worktree.', code)
        const original = byPath.get(entry.path)
        for (const alias of entry.aliases) {
          const directory = byPath.get(alias)
          if (original?.kind !== 'directory' || directory?.kind !== 'directory' || original.canonicalPath !== directory.canonicalPath) invalid('Worktree alias has no confirmed directory relationship.', code)
        }
      }
      array(p.warnings, code, item => text(item, code))
    } else if (p.kind === 'unavailable') text(p.reason, code)
    else if (p.kind !== 'not-a-git-repository') invalid('Git worktree observation is invalid.', code)
  } else if (method === 'git.worktree.close') {
    rpcRecord(p, ['workspaceId', 'targetWorkspaceId', 'movedTabIds', 'workface', 'cleanup', 'reason'], code)
    identity(p.workspaceId, code); identity(p.targetWorkspaceId, code)
    array(p.movedTabIds, code, item => identity(item, code))
    if (p.workspaceId !== params.workspaceId || p.workspaceId === p.targetWorkspaceId ||
        new Set(p.movedTabIds as string[]).size !== (p.movedTabIds as string[]).length ||
        !['moved', 'pending'].includes(String(p.workface)) || !['pending', 'removed', 'kept'].includes(String(p.cleanup)) ||
        p.workface === 'pending' && p.cleanup !== 'pending' || p.cleanup === 'kept' && p.reason === null)
      invalid('Worktree closeout does not match the original resource, workface or cleanup state.', code)
    if (p.reason !== null) text(p.reason, code)
  } else if (method === 'git.diff') {
    rpcRecord(p, ['path', 'old', 'new', 'binary', 'change'], code)
    filePath(p.path, code); const old = side(p.old, code), current = side(p.new, code)
    if (p.path !== (params as GitParameterMap['git.diff']).input.file.path ||
        p.binary !== (old.present && old.binary || current.present && current.binary) ||
        !['added', 'deleted', 'modified', 'unchanged'].includes(String(p.change))) invalid('Git diff belongs to another file or has invalid sides.', code)
  } else if (p.kind === 'not-a-git-repository') {
    rpcRecord(p, ['kind', 'hostId', 'workspacePath'], code)
    if (p.hostId !== params.expectedResource.hostId || p.workspacePath !== params.expectedResource.workspacePath) invalid('Git result belongs to another original resource.', code)
  } else if (p.kind === 'ready' && method === 'git.compare') {
    rpcRecord(p, ['kind', 'snapshot', 'entries', 'warnings'], code)
    const snapshot = branchSnapshot(p.snapshot, code), input = (params as GitParameterMap['git.compare']).input
    if (snapshot.hostId !== params.expectedResource.hostId || snapshot.baseBranch !== input.baseBranch ||
      snapshot.targetBranch !== input.targetBranch || snapshot.mode !== input.mode ||
      snapshot.mode === 'two-point' && snapshot.comparisonBaseOid !== snapshot.baseOid) invalid('Git comparison returned another original source or branch pair.', code)
    const paths = new Set<string>()
    array(p.entries, code, value => {
      const entry = rpcRecord(value, ['path', 'origPath', 'change'], code)
      filePath(entry.path, code); if (entry.origPath !== null) filePath(entry.origPath, code)
      if (paths.has(entry.path as string) || !['added', 'deleted', 'modified', 'renamed', 'type-changed'].includes(String(entry.change))) invalid('Git comparison files are duplicated or invalid.', code)
      paths.add(entry.path as string)
    })
    array(p.warnings, code, value => text(value, code))
  } else if (p.kind === 'ready' && method === 'git.history') {
    rpcRecord(p, ['kind', 'snapshot', 'commits', 'nextCursor'], code)
    const snapshot = historySnapshot(p.snapshot, code), input = params as GitParameterMap['git.history']
    if (snapshot.hostId !== input.expectedResource.hostId ||
        input.ref !== undefined && snapshot.selectedRef !== input.ref ||
        input.cursor && !isDeepStrictEqual(snapshot, input.cursor.snapshot)) invalid('Git history belongs to another fixed scope.', code)
    array(p.commits, code, item => commit(item, code))
    const commits = p.commits as Array<{ oid: string }>
    if (new Set(commits.map(item => item.oid)).size !== commits.length ||
        input.limit !== undefined && commits.length > input.limit) invalid('Git history page is inconsistent.', code)
    if (p.nextCursor !== null) {
      const next = historyCursor(p.nextCursor, code)
      if (!isDeepStrictEqual(next.snapshot, snapshot) || next.offset !== (input.cursor?.offset ?? 0) + commits.length || !commits.length) invalid('Git history continuation changed its fixed scope.', code)
    }
  } else if (p.kind === 'ready' && method === 'git.commit') {
    rpcRecord(p, ['kind', 'snapshot', 'commit', 'entries', 'warnings'], code)
    const snapshot = parseGitCommitSnapshot(p.snapshot), input = params as GitParameterMap['git.commit'], data = commit(p.commit, code, true)
    const parents = data.parents as string[]
    if (snapshot.hostId !== input.expectedResource.hostId || snapshot.commitOid !== input.oid || data.oid !== input.oid ||
        snapshot.parentOid !== (input.parentOid ?? parents[0] ?? null) ||
        snapshot.parentOid !== null && !parents.includes(snapshot.parentOid)) invalid('Git commit belongs to another comparison.', code)
    array(p.entries, code, item => {
      const entry = rpcRecord(item, ['path', 'origPath', 'change'], code)
      filePath(entry.path, code); if (entry.origPath !== null) filePath(entry.origPath, code)
      if (!['added', 'deleted', 'modified', 'renamed', 'type-changed'].includes(String(entry.change))) invalid('Git file change is invalid.', code)
    })
    array(p.warnings, code, item => text(item, code))
  } else invalid('Git result is invalid.', code)
  return p as GitResultMap[M]
}
export function parseGitOpenResult(value: unknown, params?: GitOpenParams): GitOpenResult {
  const code = 'CONTROL_PROTOCOL_ERROR', p = rpcRecord(value, ['workspaceId', 'read', 'presentation'], code)
  identity(p.workspaceId, code)
  const read = rpcRecord(p.read, ['kind', 'snapshot'], code)
  if (read.kind !== 'ready') invalid('The original Git read was not confirmed.', code)
  const rawSnapshot = rpcRecord(read.snapshot, undefined, code)
  const fixed = Object.hasOwn(rawSnapshot, 'commitOid')
  const snapshot = fixed ? parseGitCommitSnapshot(rawSnapshot) : rpcRecord(rawSnapshot, ['hostId', 'repoPath'], code)
  if (!fixed) { identity(snapshot.hostId, code); absolutePath(snapshot.repoPath, code) }
  const presentation = rpcRecord(p.presentation, ['tabId', 'regionId'], code)
  identity(presentation.tabId, code); identity(presentation.regionId, code)
  if (params && (p.workspaceId !== params.workspaceId || snapshot.hostId !== params.expectedResource.hostId ||
      (params.oid === undefined ? fixed : !fixed || snapshot.commitOid !== params.oid || params.parentOid !== undefined && snapshot.parentOid !== params.parentOid))) invalid('Git presentation belongs to another requested reading target.', code)
  return p as GitOpenResult
}
