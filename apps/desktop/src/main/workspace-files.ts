import { assertPrimaryMoteRetained } from '../../../host/src/workspace-retention.js'
import { OrdinaryWorkspaceFiles, WorkspaceFileWriteScope, localPathWithin, localFileScope, localExistingPathWithin, localReadablePath, localMutablePathWithin,
  assertRealPathWithin, assertMutableRelativePath, fileBytesAreBinary, revisionFor, resultError,
  runWorkspaceFileWorker, type WorkspaceFileWorkerRequest as LocalWorkerRequest } from '@agentmux/host/ordinary-files'
import { gitIgnoredNames } from './workspace-git-ignore.js'
import { observeLocalFileWrites } from './local-file-write-observation.js'
import { LOCAL_FILE_LIST_SOURCE } from '@agentmux/host/ordinary-files'
import type { FileNameListing } from '@agentmux/core'
import { SCRATCH_WORKSPACE_ID, scratchTopicStorageRoots } from '@agentmux/host/mote-model'
import { BOOKMARK_FILE_MAX_BYTES, isBinaryContent } from '../shared/bookmark-file.js'
import { workspaceFilePreviewFormat } from '@agentmux/editor-extensions/catalog'
import type { WorkspaceFilePreviewReadOptions, WorkspaceFilePreviewResult } from '../shared/workspace-file-preview.js'
import { spawn } from 'node:child_process'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, realpath, stat, type FileHandle } from 'node:fs/promises'
import { basename, dirname, relative, resolve, sep } from 'node:path'
import { posix } from 'node:path'
import { ORIGINAL_FILE_HOST_CHANGED } from '../shared/contracts.js'
import type { Readable, Writable } from 'node:stream'
import type { CommandResult, ExecutionHost } from '@agentmux/core'
import type { NoteFileWitness } from '@agentmux/core/note-history'
import {
  WORKSPACE_FILE_MAX_BYTES, WORKSPACE_FILE_MAX_READ_BYTES,
  type WorkspaceFileByteRead, type WorkspaceFileByteReadOptions, type WorkspaceFileReadBudget
} from '@agentmux/host/workspace-file-bytes'
import type {
  CreateWorkspacePathInput,
  MoveWorkspacePathInput,
  WorkspaceDirectoryEntry,
  WorkspaceFileReadResult,
  WorkspaceFileWriteInput,
  WorkspaceFileWriteResult,
  WorkspacePathMoveResult,
  WorkspaceRecord
} from '../shared/contracts.js'

const LOCAL_WORKER_READY = 'AGENTMUX_WORKSPACE_READY'
const LOCAL_WORKER_OBSERVING = 'AGENTMUX_WORKSPACE_OBSERVING'
const LOCAL_WORKER_INVALIDATED = 'AGENTMUX_WORKSPACE_INVALIDATED'
const LOCAL_WORKER_ERROR = 'AGENTMUX_WORKSPACE_ERROR:'
const WORKSPACE_MOVE_HELPER = resolve(
  import.meta.dirname,
  '../../resources/bin/agentmux-workspace-move'
)

import type { WorkspaceFileDeleteExactResult } from '@agentmux/host/ordinary-files'
export type { WorkspaceFileDeleteExactResult } from '@agentmux/host/ordinary-files'

type LocalExistingPath = {
  root: string
  target: string
}

type LocalMutablePath = {
  root: string
  parent: string
  name: string
}

type LocalObserverEntry = {
  listeners: Set<() => void>
  disposeWorker: () => Promise<void>
}

export type WorkspaceFilesOptions = {
  /** Read the existing config owner; no parallel protected-directory registry. */
  primaryMoteWorkspace?: () => Promise<WorkspaceRecord | undefined>
  beforeWrite?: (input: WorkspaceFileWriteInput) => Promise<void>
  localWriteFault?: 'temporary-write' | 'replace' | 'receipt' | 'occupy' | (() => 'temporary-write' | 'replace' | 'receipt' | 'occupy' | undefined)
  localMoveHelperPath?: string
  beforeLocalMoveCommit?: () => Promise<void>
  afterLocalMoveCommit?: () => Promise<void>
  beforeLocalDeleteClaim?: () => Promise<void>
  afterLocalDeleteClaim?: () => Promise<void>
  localDeleteFault?: 'sync' | 'receipt'
  onReadDirectoryStart?: (workspace: WorkspaceRecord, requestedPath: string) => void
}

let activeLocalFileObservers = 0

/** Byte evidence, never a decoded replacement character or an extension guess. ESC logs stay text. */
export function workspaceFileObserverCount(): number {
  return activeLocalFileObservers
}

// Each local process inherits a kernel-pinned cwd and validates its physical
// location before acting. Read/save use the existing native helper; discovery
// and observation retain their dedicated Node implementation. Replacing the
// parent pathname cannot redirect a basename operation after that point.
export const LOCAL_WORKER_SOURCE = String.raw`
import { watch } from 'node:fs'
import { lstat, realpath, stat } from 'node:fs/promises'
import { execFileSync, spawn } from 'node:child_process'
import { sep } from 'node:path'

${LOCAL_FILE_LIST_SOURCE}

const request = JSON.parse(process.argv[1] ?? '')
const expectedRoot = process.argv[2]

async function currentDirectory() {
  const cwd = await realpath('.')
  if (cwd !== expectedRoot && !cwd.startsWith(expectedRoot.endsWith(sep) ? expectedRoot : expectedRoot + sep)) {
    throw Object.assign(new Error('Path escapes the workspace root'), { code: 'WORKSPACE_PATH_ESCAPE' })
  }
  return cwd
}

async function inputBytes() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

try {
  await currentDirectory()
  process.stderr.write('${LOCAL_WORKER_READY}\n')
  await inputBytes()
  await currentDirectory()

  if (request.action === 'list-files') {
    process.stdout.write(JSON.stringify(await listFileNames(request.limit)))
  } else if (request.action === 'observe') {
    const watcher = watch('.', { persistent: true }, (_eventType, filename) => {
      if (filename === request.name) process.stdout.write('${LOCAL_WORKER_INVALIDATED}\n')
    })
    watcher.on('error', (error) => {
      process.stderr.write('${LOCAL_WORKER_ERROR}' + JSON.stringify({
        message: error instanceof Error ? error.message : String(error),
        code: error && typeof error === 'object' && 'code' in error ? error.code : null
      }) + '\n')
      process.exitCode = 1
      watcher.close()
    })
    process.once('SIGTERM', () => {
      watcher.close()
      process.exit(0)
    })
    // The observer is owned by the Electron host. An IPC channel gives the
    // worker an OS-level lifetime signal when that host disappears, including
    // a crash where no explicit dispose path can run.
    process.once('disconnect', () => {
      watcher.close()
      process.exit(0)
    })
    process.stdout.write('${LOCAL_WORKER_OBSERVING}\n')
  } else {
    throw new Error('Unknown local Workspace operation')
  }
} catch (error) {
  process.stderr.write('${LOCAL_WORKER_ERROR}' + JSON.stringify({
    message: error instanceof Error ? error.message : String(error),
    code: error && typeof error === 'object' && 'code' in error ? error.code : null,
    readCost: error && typeof error === 'object' && 'readCost' in error ? error.readCost : undefined
  }) + '\n')
  process.exitCode = 1
}
`

function remotePathWithin(root: string, requested: string): string {
  const normalizedRoot = posix.resolve(root)
  const target = posix.resolve(normalizedRoot, requested)
  assertRealPathWithin(normalizedRoot, target, '/')
  return target
}

function assertCanonicalWorkspacePath(requested: string): void {
  assertMutableRelativePath(requested)
  if (requested.startsWith('/') || posix.normalize(requested) !== requested || requested.split('/').some(part => part === '.' || part === '..')) {
    throw Object.assign(new Error(`Workspace path must be a canonical relative path: ${requested}`), {
      code: 'WORKSPACE_MOVE_INVALID_PATH'
    })
  }
}

function isRelativePathWithin(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`)
}

// Reveal must survive a deleted target: the file being gone is the most common reason it "won't
// open", and a second error would answer nothing. Walk up to the nearest ancestor that still exists
// inside the workspace so the caller can reveal the folder the file used to live in. Every candidate
// is realpath-confined, so an intermediate symlink escaping the root still throws rather than reveals.
export async function localExistingAncestorWithin(owner: Parameters<typeof localFileScope>[0], requestedPath: string): Promise<LocalExistingPath> {
  const { root, requested } = await localFileScope(owner, requestedPath)
  const realRoot = await realpath(root)
  let lexicalTarget = localPathWithin(root, requested)
  for (;;) {
    try {
      const realTarget = await realpath(lexicalTarget)
      assertRealPathWithin(realRoot, realTarget, sep)
      return { root: realRoot, target: realTarget }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
      const parent = dirname(lexicalTarget)
      if (parent === lexicalTarget) throw error
      lexicalTarget = parent
    }
  }
}

function runLocalWorker(cwd: string, root: string, request: LocalWorkerRequest, input?: string | Uint8Array,
  signal?: AbortSignal, deleteBarriers?: { before?: () => Promise<void>; after?: () => Promise<void> }): Promise<Buffer> {
  return runWorkspaceFileWorker(cwd, root, request, { helperPath: WORKSPACE_MOVE_HELPER, workerSource: LOCAL_WORKER_SOURCE }, input, signal, deleteBarriers)
}

type AtomicMoveError = Error & {
  code: string
  definitelyUnchanged: boolean
}

function atomicMoveErrorCode(errno: number): string {
  if (errno === 2) return 'WORKSPACE_MOVE_PATH_NOT_FOUND'
  if (errno === 17) return 'WORKSPACE_MOVE_DESTINATION_EXISTS'
  if (errno === 18) return 'WORKSPACE_MOVE_CROSS_DEVICE'
  if (errno === 22) return 'WORKSPACE_MOVE_INVALID_PATH'
  if (errno === 62) return 'WORKSPACE_PATH_ESCAPE'
  return `WORKSPACE_MOVE_ERRNO_${errno}`
}

async function runAtomicLocalMove(
  helperPath: string,
  root: string,
  rootDevice: bigint,
  rootInode: bigint,
  sourcePath: string,
  destinationPath: string,
  beforeCommit?: () => Promise<void>,
  afterCommit?: () => Promise<void>
): Promise<void> {
  const child = spawn(helperPath, [
    root,
    rootDevice.toString(),
    rootInode.toString(),
    sourcePath,
    destinationPath,
    ...(beforeCommit ? ['--before-commit-barrier'] : []),
    ...(afterCommit ? ['--after-commit-barrier'] : [])
  ], {
    stdio: [
      'ignore',
      'ignore',
      'pipe',
      beforeCommit ? 'pipe' : 'ignore',
      beforeCommit ? 'pipe' : 'ignore',
      afterCommit ? 'pipe' : 'ignore',
      afterCommit ? 'pipe' : 'ignore'
    ]
  })
  const errorOutput = child.stdio[2] as Readable
  let stderr = ''
  errorOutput.setEncoding('utf8')
  errorOutput.on('data', (chunk: string) => { stderr += chunk })
  let beforeBarrierError: unknown
  if (beforeCommit) {
    const ready = child.stdio[3] as Readable
    const release = child.stdio[4] as Writable
    release.on('error', () => {})
    ready.once('data', () => {
      void beforeCommit().then(
        () => release.end('G'),
        (error) => {
          beforeBarrierError = error
          child.kill('SIGTERM')
        }
      )
    })
  }
  let afterBarrierError: unknown
  if (afterCommit) {
    const committed = child.stdio.at(5) as Readable
    const release = child.stdio.at(6) as Writable
    release.on('error', () => {})
    committed.once('data', () => {
      void afterCommit().then(
        () => release.end('G'),
        (error) => {
          afterBarrierError = error
          child.kill('SIGTERM')
        }
      )
    })
  }

  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveResult, reject) => {
    child.once('error', (error) => reject(Object.assign(error, {
      code: 'WORKSPACE_MOVE_HELPER_UNAVAILABLE',
      definitelyUnchanged: true
    } satisfies Pick<AtomicMoveError, 'code' | 'definitelyUnchanged'>)))
    child.once('close', (code, signal) => resolveResult({ code, signal }))
  })
  if (beforeBarrierError) {
    throw Object.assign(
      beforeBarrierError instanceof Error ? beforeBarrierError : new Error(String(beforeBarrierError)),
      { code: 'WORKSPACE_MOVE_COMMIT_HOOK_FAILED', definitelyUnchanged: true }
    ) satisfies AtomicMoveError
  }
  if (afterBarrierError) {
    throw Object.assign(
      afterBarrierError instanceof Error ? afterBarrierError : new Error(String(afterBarrierError)),
      { code: 'WORKSPACE_MOVE_RESULT_UNKNOWN', definitelyUnchanged: false }
    ) satisfies AtomicMoveError
  }
  if (result.code === 0) return
  const errno = Number(stderr.match(/errno=(\d+)/)?.[1])
  if (Number.isInteger(errno)) {
    const operation = stderr.match(/operation=([^\s]+)/)?.[1]
    throw Object.assign(
      new Error(stderr.match(/message=([^\n]+)/)?.[1] ?? `Atomic Workspace move failed with errno ${errno}`),
      {
        code: operation?.startsWith('after-commit-')
          ? 'WORKSPACE_MOVE_RESULT_UNKNOWN'
          : atomicMoveErrorCode(errno),
        definitelyUnchanged: !operation?.startsWith('after-commit-')
      }
    ) satisfies AtomicMoveError
  }
  throw Object.assign(
    new Error(`Atomic Workspace move helper failed${result.signal ? ` with ${result.signal}` : ` with exit ${result.code}`}`),
    { code: 'WORKSPACE_MOVE_RESULT_UNKNOWN', definitelyUnchanged: false }
  ) satisfies AtomicMoveError
}

async function spawnLocalObserver(
  cwd: string,
  root: string,
  name: string,
  invalidated: () => void,
  died: () => void
): Promise<() => Promise<void>> {
  const environment: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  delete environment.NODE_OPTIONS
  const child = spawn(process.execPath, [
    '--input-type=module',
    '--eval',
    LOCAL_WORKER_SOURCE,
    JSON.stringify({ action: 'observe', name } satisfies LocalWorkerRequest),
    root
  ], {
    cwd,
    env: environment,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc']
  })
  child.stdout!.setEncoding('utf8')
  child.stderr!.setEncoding('utf8')
  let stdout = ''
  let stderr = ''
  let inputSent = false
  let observing = false
  let settled = false
  let disposed = false
  const closed = new Promise<void>((resolveClosed) => {
    child.once('close', () => resolveClosed())
  })

  const ready = new Promise<void>((resolveReady, rejectReady) => {
    const fail = (error: unknown): void => {
      if (settled) return
      settled = true
      rejectReady(error instanceof Error ? error : new Error(String(error)))
    }
    child.once('error', fail)
    child.stderr!.on('data', (chunk: string) => {
      stderr += chunk
      if (!inputSent && stderr.split('\n').includes(LOCAL_WORKER_READY)) {
        inputSent = true
        child.stdin!.end()
      }
      const record = stderr.split('\n').find((line) => line.startsWith(LOCAL_WORKER_ERROR))
      if (record) {
        const detail = JSON.parse(record.slice(LOCAL_WORKER_ERROR.length)) as {
          message: string
          code: string | null
        }
        fail(Object.assign(new Error(detail.message), detail.code ? { code: detail.code } : {}))
      }
    })
    child.stdout!.on('data', (chunk: string) => {
      stdout += chunk
      const lines = stdout.split('\n')
      stdout = lines.pop() ?? ''
      for (const line of lines) {
        if (line === LOCAL_WORKER_OBSERVING && !settled) {
          observing = true
          settled = true
          activeLocalFileObservers += 1
          resolveReady()
        } else if (line === LOCAL_WORKER_INVALIDATED && observing && !disposed) {
          invalidated()
        }
      }
    })
    child.once('close', (code, signal) => {
      if (observing) {
        observing = false
        activeLocalFileObservers -= 1
      }
      if (!disposed) {
        // Two different failures share this handler, and `fail` only speaks for one of them.
        //
        // Before the worker says OBSERVING, a close means the observation never started, and `fail`
        // rejects the `ready` promise — the caller learns about it by exception.
        //
        // After OBSERVING, `ready` has already resolved, so `fail` is a no-op (`settled` is true) and
        // there is nothing left to reject. That is the case that used to vanish entirely: this worker
        // watches the PARENT DIRECTORY, so it dies when that directory is deleted or renamed, and when
        // the OS runs out of watch descriptors. The editor then sat on the last content it read and
        // never heard about another disk change — indistinguishable, to the person reading it, from a
        // file nobody else is touching.
        //
        // So route that case out separately. `died` is `runLocalObserver`'s seam for replacing this
        // dead child, which is the only layer that can: everything above caches the observation by key
        // and would just hand out this dead subscription again.
        if (settled) died()
        else fail(new Error(
          `Local Workspace observer failed${signal ? ` with ${signal}` : ` with exit ${code}`}`
        ))
      }
    })
  })

  try {
    await ready
  } catch (error) {
    disposed = true
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    await closed
    throw error
  }
  return async () => {
    if (!disposed) {
      disposed = true
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    }
    await closed
  }
}

/**
 * A directory observation that keeps its own promise: the caller hears about every change to `name`
 * until it disposes.
 *
 * The worker underneath cannot promise that. It watches the PARENT DIRECTORY, so it dies when that
 * directory is renamed or deleted, and when the OS runs out of watch descriptors — and a death AFTER
 * it says OBSERVING used to vanish entirely: `ready` had already resolved, so the rejection path had
 * nothing left to reject, and the editor kept showing the content it last read. To the person reading
 * it that is indistinguishable from a file nobody is touching.
 *
 * Keeping the promise belongs here rather than above, for two reasons. Every layer above caches the
 * observation by key — `WorkspaceFiles.observers` and the IPC `FileObservationRegistry` both — so a
 * death merely reported upward leaves each of them holding a subscription only this function can
 * rebuild, and their re-`observe` hits their own cache and changes nothing. And a death before the
 * entry is even published upward has no upward path at all. Respawning here covers both, with no
 * ordering premise.
 *
 * Two rules keep the respawn from becoming a hot loop:
 *   - Every respawn first tells the listeners the file may have changed, because it did go unwatched.
 *     A caller answering that by re-reading is what makes the gap recoverable — and it is also what
 *     surfaces a directory that is gone for good, since that read reports the deletion.
 *   - A respawn that cannot even start is the end of this observation: it calls `lost` and stops,
 *     rather than retrying a directory that will never come back. `lost` takes no error on purpose.
 *     The re-read the listeners were just asked for is what reports the reason, from the file itself;
 *     a spawn error handed up from here has no channel to a person and would only invite a caller to
 *     pass it off as one.
 */
async function runLocalObserver(
  cwd: string,
  root: string,
  name: string,
  invalidated: () => void,
  lost: () => void
): Promise<() => Promise<void>> {
  let disposed = false
  let current = await spawnLocalObserver(cwd, root, name, invalidated, respawn)
  function respawn(): void {
    if (disposed) return
    invalidated()
    void spawnLocalObserver(cwd, root, name, invalidated, respawn).then(
      async (next) => {
        current = next
        if (disposed) await next()
      },
      () => {
        if (!disposed) lost()
      }
    )
  }
  return async () => {
    disposed = true
    await current()
  }
}

class RemotePathUnresolved extends Error {}

async function remoteRealPath(host: ExecutionHost, path: string, signal?: AbortSignal): Promise<string> {
  const result = await host.run('realpath', ['--', path], { timeoutMs: 15_000, captureStdoutBytes: true, ...(signal ? { signal } : {}) })
  if (result.exitCode !== 0) {
    const message = result.stderr.trim() || `Could not resolve ${basename(path)}`
    throw result.exitCode === 1 ? new RemotePathUnresolved(message) : new Error(message)
  }
  // Like the directory probe, remove only realpath's one record LF. The path
  // itself may end with whitespace, CR, or one or more literal newlines.
  const output = result.stdoutBytes && new TextDecoder('utf-8', { fatal: true }).decode(result.stdoutBytes)
  if (!output || !output.startsWith('/') || !output.endsWith('\n') || output.includes('\0')) {
    throw Object.assign(new Error('The original remote canonical path could not be confirmed.'), { code: 'REMOTE_WORKSPACE_FILE_PATH_UNCONFIRMED' })
  }
  return output.slice(0, -1)
}

// One connection plus a bounded directory observation, rather than one connection per ancestor.
const REMOTE_DIRECTORY_READ_TIMEOUT_MS = 30_000
const REMOTE_DIRECTORY_ENTRY_SCRIPT = [
  'for path do',
  'name=${path##*/}',
  'if [ -L "$path" ]; then if [ -d "$path" ]; then kind=ld; elif [ -f "$path" ]; then kind=lf; else kind=lb; fi',
  'elif [ -d "$path" ]; then kind=d',
  'elif [ -f "$path" ]; then kind=f',
  'else continue',
  'fi',
  'mtime=',
  'if [ "$kind" = f ]; then',
  'mtime=$(stat -c %Y -- "$path" 2>/dev/null) || mtime=$(stat -f %m "$path" 2>/dev/null) || mtime=',
  'fi',
  "printf '%s\\0%s\\0%s\\0' \"$name\" \"$kind\" \"$mtime\"",
  'done'
].join('\n')
const REMOTE_DIRECTORY_READ_SCRIPT = [
  'list_script=$1; shift',
  'first=yes',
  // The outer loop captures the original argv; positional args then hold only resolved ancestors.
  'for cursor do',
  'if [ "$first" = yes ]; then set --; first=no; fi',
  // Keep a realpath containing trailing newlines: remove only our sentinel and its one record LF.
  "canonical=$(realpath -- \"$cursor\" && printf '.') || exit $?",
  'canonical=${canonical%.}; canonical=${canonical%?}',
  'for ancestor do',
  'if [ "$canonical" = "$ancestor" ]; then printf "%s\\n" "Directory link cycle: this folder is already an ancestor" >&2; exit 1; fi',
  'done',
  'set -- "$@" "$canonical"',
  'done',
  "printf '%s\\0' \"$canonical\"",
  'exec find "$canonical/." ! -name . -prune -exec sh -c "$list_script" agentmux-list {} +'
].join('\n')

const REMOTE_FILE_READ_MAX_BYTES = 4 * 1024 * 1024

// A bounded read pins the parent and then the file. Path validation alone cannot
// protect a later pathname open against a symlink/rename between SSH calls.
const REMOTE_BOUNDED_READ_SCRIPT = [
  'root=$1; parent=$2; name=$3; limit=$4; count=$5',
  'escape() { printf "%s\\n" "Path changed or escapes the workspace root" >&2; exit 6; }',
  'cd -P -- "$parent" || exit $?',
  "cwd=$(pwd -P && printf '.') || exit $?; cwd=${cwd%.}; cwd=${cwd%?}",
  'case "$root" in /) ;; *) case "$cwd" in "$root"|"$root"/*) ;; *) escape ;; esac ;; esac',
  '[ ! -L "$name" ] || escape',
  'if [ -d "$name" ]; then exit 3; fi',
  '[ -f "$name" ] || exit 5',
  'exec 3< "$name" || exit $?',
  // Darwin /dev/fd has synthetic device metadata. Its stat with no pathname
  // fstats stdin; GNU stat follows /dev/fd/3 to the underlying open file.
  'if metadata=$(LC_ALL=C stat -L -c "%d:%i:%s:%F" /dev/fd/3 2>/dev/null); then style=gnu',
  'else metadata=$(LC_ALL=C stat -f "%d:%i:%z:%HT" <&3) || exit $?; style=bsd; fi',
  'case "${metadata##*:}" in "regular file"|"regular empty file"|"Regular File") ;; *) exit 5 ;; esac',
  'identity=${metadata%:*}; size=${identity##*:}; identity=${identity%:*}',
  'if [ "$style" = gnu ]; then path_identity=$(stat -c "%d:%i" -- "$name") || exit $?',
  'else path_identity=$(stat -f "%d:%i" "./$name") || exit $?; fi',
  '[ "$identity" = "$path_identity" ] && [ ! -L "$name" ] || escape',
  'if [ "$size" -gt "$limit" ]; then exit 4; fi',
  // Never reopen the pathname after the identity check. Growth remains bounded.
  'exec head -c "$count" <&3'
].join('\n')

async function remoteExistingPathWithin(
  host: ExecutionHost,
  root: string,
  requested: string,
  signal?: AbortSignal
): Promise<{ root: string; target: string }> {
  const lexicalTarget = remotePathWithin(root, requested)
  const [realRoot, realTarget] = await Promise.all([
    remoteRealPath(host, root, signal),
    remoteRealPath(host, lexicalTarget, signal)
  ])
  assertRealPathWithin(realRoot, realTarget, '/')
  return { root: realRoot, target: realTarget }
}

async function remoteReadablePath(host: ExecutionHost, root: string, requested: string): Promise<string> {
  const lexical = remotePathWithin(root, requested)
  let cursor = root.replace(/\/+$/, '')
  let target = await remoteRealPath(host, cursor)
  const seen = new Set([target])
  for (const part of lexical.slice(cursor.length).split('/').filter(Boolean)) {
    cursor = posix.join(cursor, part)
    target = await remoteRealPath(host, cursor)
    if (seen.has(target)) throw new Error('Directory link cycle: this folder is already an ancestor')
    seen.add(target)
  }
  return target
}

async function remoteMutablePathWithin(
  host: ExecutionHost,
  root: string,
  requested: string
): Promise<string> {
  assertMutableRelativePath(requested)
  const lexicalTarget = remotePathWithin(root, requested)
  const [realRoot, realParent] = await Promise.all([
    remoteRealPath(host, root),
    remoteRealPath(host, posix.dirname(lexicalTarget))
  ])
  assertRealPathWithin(realRoot, realParent, '/')
  return posix.join(realParent, posix.basename(lexicalTarget))
}

function relativeEntryPath(parent: string, name: string): string {
  return parent ? posix.join(parent, name) : name
}

function sortDirectoryEntries(entries: WorkspaceDirectoryEntry[]): WorkspaceDirectoryEntry[] {
  return entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  })
}

function moveError(
  error: unknown,
  finalLocation: 'source' | 'unknown'
): Extract<WorkspacePathMoveResult, { status: 'error' }> {
  const result = resultError(error)
  return { ...result, finalLocation }
}

/** File-object identity, with the same fields the native helper compares for one exact file. */
export type WorkspaceMediaWitness = { device: string; inode: string; size: bigint; mtimeNs: bigint; ctimeNs: bigint }
export type WorkspaceMediaHandleState = 'same' | 'changed' | 'deleted' | 'outside-workspace'
export type WorkspaceMediaHandle = {
  handle: FileHandle
  byteLength: number
  close(): Promise<void>
  /** Compare the pinned object with the path visible inside the Workspace now. */
  current(): Promise<WorkspaceMediaHandleState>
  /**
   * Whether the pinned object itself is still as pinned: file evidence only, no path walk. A rename leaves the
   * pinned bytes intact; only an in-place write to this object changes what a response is reading.
   */
  unmodified(): Promise<boolean>
}

/** A replace-by-rename writer can land between open and read; retry on the new object a few times. */
const MEDIA_PLAYLIST_READ_ATTEMPTS = 3

function mediaWitness(info: BigIntStats): WorkspaceMediaWitness {
  return { device: info.dev.toString(), inode: info.ino.toString(), size: info.size, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs }
}

/** The pinned object is unmodified since it was pinned: same size and content times. */
function sameMediaContent(pinned: WorkspaceMediaWitness, opened: WorkspaceMediaWitness): boolean {
  return opened.size === pinned.size && opened.mtimeNs === pinned.mtimeNs && opened.ctimeNs === pinned.ctimeNs
}

/** The path must still name the pinned object, and that object must be unmodified since it was pinned. */
export function compareMediaWitness(pinned: WorkspaceMediaWitness, opened: WorkspaceMediaWitness, visible: WorkspaceMediaWitness): 'same' | 'changed' {
  if (visible.device !== pinned.device || visible.inode !== pinned.inode) return 'changed'
  return sameMediaContent(pinned, opened) ? 'same' : 'changed'
}

/** The real target inside the real Workspace root, or the typed fact that it escapes it. */
async function confinedMediaTarget(workspace: WorkspaceRecord, requestedPath: string): Promise<string | 'outside-workspace'> {
  const { root, requested } = await localFileScope(workspace, requestedPath)
  const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(localPathWithin(root, requested))])
  // assertRealPathWithin has exactly one failure: the target is outside the root.
  try { assertRealPathWithin(realRoot, realTarget, sep) } catch { return 'outside-workspace' }
  return realTarget
}

export class WorkspaceFiles {
  private readonly writeScope = new WorkspaceFileWriteScope()
  private readonly ordinary: OrdinaryWorkspaceFiles
  private readonly observers = new Map<string, LocalObserverEntry>()
  private readonly observerStarts = new Map<string, Promise<LocalObserverEntry>>()
  private readonly observerDisposals = new Map<LocalObserverEntry, Promise<void>>()
  private disposed = false
  private disposal: Promise<void> | undefined
  private readonly remoteDirectoryReads = new WeakMap<ExecutionHost, Map<string, Promise<WorkspaceDirectoryEntry[]>>>()

  constructor(
    private readonly hostFor: (id: string) => ExecutionHost,
    private readonly options: WorkspaceFilesOptions = {}
  ) { this.ordinary = new OrdinaryWorkspaceFiles({ helperPath: WORKSPACE_MOVE_HELPER, hostFor, ...options }, this.writeScope) }

  private async assertPrimaryMoteRetained(workspace: WorkspaceRecord, target: string): Promise<void> {
    return assertPrimaryMoteRetained(workspace, target, this.options.primaryMoteWorkspace)
  }

  private disposeObserver(entry: LocalObserverEntry): Promise<void> {
    let disposal = this.observerDisposals.get(entry)
    if (!disposal) {
      disposal = entry.disposeWorker()
      this.observerDisposals.set(entry, disposal)
      void disposal.finally(() => this.observerDisposals.delete(entry)).catch(() => {})
    }
    return disposal
  }


  async observe(
    workspace: WorkspaceRecord,
    requestedPath: string,
    invalidated: () => void
  ): Promise<() => Promise<void>> {
    if (this.disposed) throw new Error('WorkspaceFiles is disposed')
    const host = this.hostFor(workspace.hostId)
    if (host.kind !== 'local') {
      throw Object.assign(
        new Error('File observation is not available for remote workspaces.'),
        { code: 'REMOTE_WORKSPACE_FILE_OBSERVATION_UNSUPPORTED' }
      )
    }
    const resolved = await localReadablePath(workspace, requestedPath)
    if (this.disposed) throw new Error('WorkspaceFiles is disposed')
    const parent = dirname(resolved.target)
    const name = basename(resolved.target)
    const key = `${resolved.root}\0${parent}\0${name}`
    let entry = this.observers.get(key)
    if (!entry) {
      let start = this.observerStarts.get(key)
      if (!start) {
        const listeners = new Set<() => void>()
        const notify = (): void => {
          for (const listener of listeners) listener()
        }
        // `runLocalObserver` keeps the observation alive across a worker death on its own. It calls
        // back here only when it has given up — the watched directory is gone for good — and then the
        // cached entry has to go too, or the next editor opening this file would be handed a
        // subscription nobody is serving. The listeners were already told to re-read before the last
        // respawn attempt, and that read is what reports the deletion.
        const lost = (): void => {
          const entry = this.observers.get(key)
          if (entry?.listeners === listeners) this.observers.delete(key)
        }
        start = runLocalObserver(parent, resolved.root, name, notify, lost).then(async (disposeWorker) => {
          const startedEntry = { listeners, disposeWorker }
          if (this.disposed) {
            await this.disposeObserver(startedEntry)
            throw new Error('WorkspaceFiles is disposed')
          }
          return startedEntry
        })
        this.observerStarts.set(key, start)
      }
      try {
        entry = await start
        if (this.disposed) {
          await this.disposeObserver(entry)
          throw new Error('WorkspaceFiles is disposed')
        }
        this.observers.set(key, entry)
      } finally {
        if (this.observerStarts.get(key) === start) this.observerStarts.delete(key)
      }
    }
    entry.listeners.add(invalidated)
    let disposed = false
    return async () => {
      if (disposed) return
      disposed = true
      entry!.listeners.delete(invalidated)
      if (entry!.listeners.size !== 0 || this.observers.get(key) !== entry) return
      this.observers.delete(key)
      await this.disposeObserver(entry!)
    }
  }

  dispose(): Promise<void> {
    if (!this.disposal) {
      this.disposed = true
      const observers = [...this.observers.values()]
      const starts = [...this.observerStarts.values()]
      this.observers.clear()
      this.observerStarts.clear()
      this.disposal = Promise.allSettled([
        ...this.observerDisposals.values(),
        ...observers.map((entry) => this.disposeObserver(entry)),
        ...starts.map(async (start) => {
          try {
            await this.disposeObserver(await start)
          } catch {
            // Failed starts already close their worker before rejecting.
          }
        })
      ]).then(() => {})
    }
    return this.disposal
  }

  async localPathForReveal(workspace: Pick<WorkspaceRecord, 'hostId' | 'id' | 'path'>, requestedPath: string): Promise<string> {
    const host = this.hostFor(workspace.hostId)
    if (host.kind !== 'local') throw new Error('Reveal in file manager is available only for local paths')
    const resolved = await localExistingAncestorWithin(workspace, requestedPath || '.')
    if (resolved.target === resolved.root) {
      return (await runLocalWorker(resolved.root, resolved.root, { action: 'reveal', name: null })).toString('utf8')
    }
    return (await runLocalWorker(dirname(resolved.target), resolved.root, {
      action: 'reveal',
      name: basename(resolved.target)
    })).toString('utf8')
  }

  /**
   * Resolve a path for a host-application open. Unlike reveal, the target must exist: opening a
   * missing artifact in the OS would otherwise produce a platform-specific no-op. System opens
   * retain real-root confinement (unlike the Explorer's explicitly followed read-only links).
   */
  async localPathForSystemOpen(workspace: Pick<WorkspaceRecord, 'hostId' | 'id' | 'path'>, requestedPath: string): Promise<string> {
    const host = this.hostFor(workspace.hostId)
    if (host.kind !== 'local') throw new Error('Open with the system is available only for local paths')
    const resolved = await localExistingPathWithin(workspace, requestedPath)
    return (await runLocalWorker(dirname(resolved.target), resolved.root, {
      action: 'reveal',
      name: basename(resolved.target)
    })).toString('utf8')
  }

  async listFiles(workspace: WorkspaceRecord, requestedPath = '.', limit = 20000, options?: { signal?: AbortSignal }): Promise<FileNameListing> {
    options?.signal?.throwIfAborted()
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20000) throw new Error('File discovery limit must be between 1 and 20000')
    const resource = { ...workspace }, host = this.hostFor(resource.hostId)
    if (host.kind === 'local') return await this.ordinary.listFiles(resource, requestedPath, limit, options)
    // Remote directory facts already enforce its Host/root and symlink boundaries. No second SSH codec.
    const pending = [requestedPath], files: string[] = []
    const base = requestedPath.split('/').filter(part => part && part !== '.').join('/')
    const deadline = Date.now() + 10000
    let visited = 0, partialReason: FileNameListing['partialReason'] = null
    while (pending.length && !partialReason) {
      options?.signal?.throwIfAborted()
      if (Date.now() >= deadline || visited >= 128) { partialReason = 'budget'; break }
      const directories = pending.splice(0, Math.min(4, 128 - visited)); visited += directories.length
      const results = await Promise.allSettled(directories.map(path => this.readDirectory(resource, path)))
      if (this.hostFor(resource.hostId) !== host) throw new Error('The original file discovery Host changed. Retry the original resource.')
      for (let i = 0; i < results.length; i++) {
        const result = results[i]!
        if (result.status === 'rejected') { partialReason = 'unreadable'; continue }
        for (const entry of result.value) {
          if (entry.ignored || entry.name === '.git') continue
          if (entry.isDirectory) {
            if (!entry.isSymlink) {
              if (pending.length < 128 - visited) pending.push(entry.path)
              else partialReason = partialReason || 'budget'
            }
            continue
          }
          if (entry.linkIssue) continue
          if (files.length === limit) { partialReason = 'limit'; break }
          files.push(base ? entry.path.slice(base.length + 1) : entry.path)
        }
      }
    }
    return { status: 'listed', files, complete: partialReason === null, omitted: 'git-ignored', partialReason }
  }

  async readDirectory(
    workspace: WorkspaceRecord,
    requestedPath: string
  ): Promise<WorkspaceDirectoryEntry[]> {
    this.options.onReadDirectoryStart?.(workspace, requestedPath)
    const host = this.hostFor(workspace.hostId)
    if (host.kind === 'local') return this.ordinary.readDirectory(workspace, requestedPath)

    // Key the original execution object as well as the complete resource. A replaced Host cannot
    // borrow an old observation, and settled work is never a directory cache or a retry policy.
    const resource = { ...workspace }
    const key = JSON.stringify([resource.id, resource.path, requestedPath])
    let reads = this.remoteDirectoryReads.get(host)
    if (!reads) { reads = new Map(); this.remoteDirectoryReads.set(host, reads) }
    const pending = reads.get(key)
    if (pending) return await pending
    const reading = this.readRemoteDirectory(host, resource, requestedPath)
    reads.set(key, reading)
    try { return await reading }
    finally { if (reads.get(key) === reading) reads.delete(key) }
  }

  private async readRemoteDirectory(host: ExecutionHost, workspace: WorkspaceRecord, requestedPath: string, signal?: AbortSignal): Promise<WorkspaceDirectoryEntry[]> {
    const lexical = remotePathWithin(workspace.path, requestedPath || '.')
    let cursor = posix.resolve(workspace.path)
    const ancestors = [cursor]
    for (const part of posix.relative(cursor, lexical).split('/').filter(Boolean)) {
      cursor = posix.join(cursor, part)
      ancestors.push(cursor)
    }
    let result
    try {
      result = await host.run('sh', ['-c', REMOTE_DIRECTORY_READ_SCRIPT, 'agentmux-directory',
        REMOTE_DIRECTORY_ENTRY_SCRIPT, ...ancestors], {
        timeoutMs: REMOTE_DIRECTORY_READ_TIMEOUT_MS, maxOutputBytes: 2 * 1024 * 1024, ...(signal ? { signal } : {})
      })
      if (result.exitCode !== 0) throw new Error(result.stderr.trim() || 'Remote directory listing failed')
    } catch (error) {
      const code = (error as { code?: unknown })?.code
      const reason = error instanceof Error ? error.message : String(error)
      throw Object.assign(new Error(`Could not read ${lexical} on ${host.label}: ${reason} Retry this directory; its current contents remain unconfirmed.`),
        typeof code === 'string' ? { code } : {})
    }
    const fields = result.stdout.split('\0')
    const directory = fields.shift()!
    if (!directory.startsWith('/') || !result.stdout.endsWith('\0') || fields.length % 3 !== 1) {
      throw new Error(`Could not confirm the directory response for ${lexical} on ${host.label}. Retry this directory.`)
    }
    const entries: WorkspaceDirectoryEntry[] = []
    for (let index = 0; index + 2 < fields.length; index += 3) {
      const name = fields[index]
      const kind = fields[index + 1]
      if (!name || !kind) continue
      const timestamp = fields[index + 2] ?? ''
      const mtimeMs = /^-?\d+(?:\.\d+)?$/.test(timestamp) ? Number(timestamp) * 1000 : NaN
      entries.push({
        name,
        path: relativeEntryPath(requestedPath, name),
        isDirectory: kind === 'd' || kind === 'ld',
        isSymlink: kind.startsWith('l'),
        ...(kind === 'f' && Number.isFinite(mtimeMs) ? { mtimeMs } : {}),
        ...(kind === 'lb' ? { linkIssue: 'unavailable' as const } : {})
      })
    }
    const ignoredNames = await gitIgnoredNames(host, directory, entries.map((entry) => entry.name))
    for (const entry of entries) if (ignoredNames.has(entry.name)) entry.ignored = true
    return sortDirectoryEntries(entries)
  }

  /** Only a completed listing from the same original Host can establish absence. */
  private async remoteFileMissing(host: ExecutionHost, workspace: WorkspaceRecord, requestedPath: string, signal?: AbortSignal): Promise<boolean> {
    let leaf = posix.relative(posix.resolve(workspace.path), remotePathWithin(workspace.path, requestedPath))
    while (leaf) {
      signal?.throwIfAborted()
      if (this.hostFor(workspace.hostId) !== host) return false
      const parent = posix.dirname(leaf), name = posix.basename(leaf).normalize('NFC').toLowerCase()
      try {
        const entries = await this.readRemoteDirectory(host, workspace, parent, signal)
        signal?.throwIfAborted()
        return this.hostFor(workspace.hostId) === host && !entries.some(entry => entry.name.normalize('NFC').toLowerCase() === name)
      } catch {
        signal?.throwIfAborted()
        if (parent === '.') return false
        leaf = parent
      }
    }
    return false
  }

  async read(workspace: WorkspaceRecord, requestedPath: string, budget?: WorkspaceFileReadBudget): Promise<WorkspaceFileReadResult> {
    budget?.signal?.throwIfAborted()
    if (budget && (!Number.isSafeInteger(budget.maxFileBytes) || budget.maxFileBytes < 1 || budget.maxFileBytes > WORKSPACE_FILE_MAX_BYTES)) {
      throw new Error('A bounded original file read requires a byte cap inside the existing transfer budget.')
    }
    let host: ExecutionHost | undefined
    try {
      host = this.hostFor(workspace.hostId)
      if (host.kind === 'local') return await this.ordinary.read(workspace, requestedPath, budget)
      const assertOriginalHost = () => {
        if (this.hostFor(workspace.hostId) !== host) throw Object.assign(new Error(ORIGINAL_FILE_HOST_CHANGED.message), { code: ORIGINAL_FILE_HOST_CHANGED.code })
      }
      const limit = Math.min(budget?.maxFileBytes ?? REMOTE_FILE_READ_MAX_BYTES, REMOTE_FILE_READ_MAX_BYTES)
      const count = String(limit + 1)
      const options = { timeoutMs: 15_000, maxOutputBytes: limit + 1, captureStdoutBytes: true, ...(budget?.signal ? { signal: budget.signal } : {}) }
      let result: CommandResult
      if (budget) {
        const resolved = await remoteExistingPathWithin(host, workspace.path, requestedPath, budget.signal)
        assertOriginalHost()
        result = await host.run('sh', ['-c', REMOTE_BOUNDED_READ_SCRIPT,
          'agentmux-bounded-read', resolved.root, posix.dirname(resolved.target), posix.basename(resolved.target), String(limit), count], options)
      } else {
        // Explorer reads can follow links along the original route. Limit the producer
        // and keep directory classification on the same command as the read.
        const path = await remoteReadablePath(host, workspace.path, requestedPath)
        assertOriginalHost()
        result = await host.run('sh', ['-c', 'if [ -d "$1" ]; then exit 3; fi; exec head -c "$2" < "$1"', 'agentmux-read', path, count], options)
      }
      budget?.signal?.throwIfAborted()
      assertOriginalHost()
      if (result.exitCode === 3) return { status: 'directory' }
      const bytes = result.stdoutBytes
      if ((budget && result.exitCode === 4) || (result.exitCode === 0 && bytes && bytes.byteLength > limit)) {
        throw Object.assign(new Error(`File content exceeds the ${limit}-byte remote read budget. The original file was kept.`), { code: 'WORKSPACE_FILE_BYTE_LIMIT' })
      }
      if (result.exitCode !== 0) {
        const message = result.stderr.trim() || 'The original remote file could not be read.'
        throw result.exitCode === 1 ? new RemotePathUnresolved(message) : new Error(message)
      }
      if (!bytes) throw Object.assign(new Error('The original remote file bytes could not be confirmed.'), { code: 'REMOTE_WORKSPACE_FILE_BYTES_UNCONFIRMED' })
      budget?.onReadCost?.({ payloadBytes: bytes.byteLength })
      const revision = revisionFor(bytes)
      if (fileBytesAreBinary(bytes)) return { status: 'binary', path: requestedPath, revision, byteLength: bytes.byteLength }
      return { status: 'read', document: { path: requestedPath, content: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8'), revision } }
    } catch (error) {
      if (budget) {
        const readCost = (error as { readCost?: WorkspaceFileByteRead['readCost'] }).readCost
        if (readCost) budget.onReadCost?.(readCost)
        budget.signal?.throwIfAborted()
      }
      // A local ENOENT may mean SSH never ran. A failed remote path probe
      // can be reconciled only by a complete directory read on the same Host.
      if (host && error instanceof RemotePathUnresolved) {
        try { if (await this.remoteFileMissing(host, workspace, requestedPath, budget?.signal)) return { status: 'deleted' } }
        catch { budget?.signal?.throwIfAborted() }
      }
      return resultError(error)
    }
  }

  /**
   * 读一份文件的原始字节，供 `main/bookmark-file.ts` 交给 `plutil` 解析书签。
   * 普通 `read()` 承载文本正文或二进制修订元数据，书签需要原始 `.webloc` 内容。
   *
   * **刻意不扩 `WorkspaceFileReadResult`**：那是全仓共用的读路径，为书签一个用例给它加一档字节返回会让
   * 每个消费者多分一次叉。这条只被 `files:readBookmark` 一个 handler 调，是一条窄路径。realpath
   * 根内约束仍走 `read()` 用的同一对 `localReadablePath`/`remoteReadablePath`——安全边界不复制，只复用。
   *
   * 目录、读失败、文件已删一律返回 `null`：调用方（`openFile` 书签分支）取不到 URL 就退回把文件当文本
   * 打开，不该因为一次读失败就崩。远端 host 的 `run` 只给 utf8 解码后的字符串 stdout（与 `read()` 今天
   * 一致），二进制经它往返必坏，所以**远端只支持文本形态的书签**（`.url` 恒是、`.webloc` 的 XML 形态）；
   * 远端读到含 NUL 的字节显式返回 `null`（诚实地说「取不回」），不交出一份已损坏的 `Uint8Array`。
   * 本地路径（常态）走 worker 拿真 Buffer，二进制保真。
   */
  async readBookmarkBytes(workspace: WorkspaceRecord, requestedPath: string): Promise<Uint8Array | null> {
    try {
      const host = this.hostFor(workspace.hostId)
      if (host.kind === 'local') {
        const resolved = await localReadablePath(workspace, requestedPath)
        if ((await stat(resolved.target)).isDirectory()) return null
        const payload = await runLocalWorker(dirname(resolved.target), resolved.root, {
          action: 'read-bytes',
          name: basename(resolved.target),
          offset: 0,
          maxBytes: BOOKMARK_FILE_MAX_BYTES,
          maxFileBytes: BOOKMARK_FILE_MAX_BYTES
        })
        return Buffer.from((JSON.parse(payload.toString('utf8')) as { data: string }).data, 'base64')
      }
      const path = await remoteReadablePath(host, workspace.path, requestedPath)
      const result = await host.run(
        'sh',
        ['-c', 'if [ -d "$1" ]; then exit 3; fi; exec cat -- "$1"', 'agentmux-read', path],
        { timeoutMs: 15_000, maxOutputBytes: BOOKMARK_FILE_MAX_BYTES }
      )
      if (result.exitCode !== 0) return null
      // 远端 host 的 `run` 只给 utf8 解码后的 string（`process-runner.ts:16/78`），二进制 plist 经它
      // 往返必坏（实测 74→76 字节、`plutil` 报 `Unexpected character b`）。这里宁可诚实地说「取不回」，
      // 也不要交出一份类型合法、内容已坏的 `Uint8Array`——那会让下游白跑一次 `plutil`，并把通路缺陷
      // 伪装成坏文件。文本书签（`.url` 恒是、`.webloc` 的 XML 形态）不含 NUL，远端照常可用。
      if (isBinaryContent(result.stdout)) return null
      return Buffer.from(result.stdout, 'utf8')
    } catch (error) {
      // A known budget rejection must not fall through to the unbounded text reader.
      if ((error as { code?: string } | null)?.code === 'WORKSPACE_FILE_BYTE_LIMIT') {
        throw Object.assign(new Error('This bookmark exceeds the 4 MiB preview limit.'), { code: 'WORKSPACE_FILE_BYTE_LIMIT' })
      }
      return null
    }
  }

  async write(
    workspace: WorkspaceRecord,
    input: WorkspaceFileWriteInput
  ): Promise<WorkspaceFileWriteResult> {
    return await this.writeContent(workspace, { ...input, ...(input.expectedRevision === null ? { exclusive: true } : {}) }, () => this.options.beforeWrite?.(input))
  }

  /** Publish a new binary file through the same atomic, root-confined owner as editor saves. */
  async writeBytes(workspace: WorkspaceRecord, input: { path: string; bytes: Uint8Array; createMode?: 0o600 }): Promise<WorkspaceFileWriteResult> {
    if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength > WORKSPACE_FILE_MAX_BYTES) {
      return { status: 'error', code: 'WORKSPACE_FILE_BYTE_LIMIT', message: 'Workspace file exceeds the byte transfer budget.' }
    }
    return await this.writeContent(workspace, { path: input.path, content: Buffer.from(input.bytes), expectedRevision: null, exclusive: true, ...(input.createMode === undefined ? {} : { createMode: input.createMode }) })
  }

  /** Strict root confinement; unlike Explorer reads, a byte transfer cannot follow an outside link. */
  async readBytes(workspace: WorkspaceRecord, requestedPath: string, options: WorkspaceFileByteReadOptions = {}): Promise<WorkspaceFileByteRead> {
    const offset = options.offset ?? 0, maxBytes = options.maxBytes ?? WORKSPACE_FILE_MAX_READ_BYTES
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > WORKSPACE_FILE_MAX_READ_BYTES) {
      throw new Error(`Byte reads require an integer offset and maxBytes from 1 to ${WORKSPACE_FILE_MAX_READ_BYTES}.`)
    }
    return await this.readByteRange(workspace, requestedPath, { ...options, offset, maxBytes })
  }

  /** Main-only bounded snapshot for operation-owned upload staging; one worker scan verifies the bytes. */
  async snapshotBytes(workspace: WorkspaceRecord, requestedPath: string, options: Pick<WorkspaceFileByteReadOptions, 'expectedRevision'> & { signal?: AbortSignal } = {}): Promise<WorkspaceFileByteRead> {
    return await this.readByteRange(workspace, requestedPath, { ...options, offset: 0, maxBytes: WORKSPACE_FILE_MAX_BYTES })
  }

  /**
   * A local, read-only handle pinned to the exact file object for ranged playback.
   * The path is confined to the real Workspace root before and after open, so a link
   * swapped in between cannot hand out bytes from outside it. Remote Hosts stay unavailable.
   */
  async openMediaHandle(workspace: WorkspaceRecord, requestedPath: string): Promise<WorkspaceMediaHandle> {
    if (this.hostFor(workspace.hostId).kind !== 'local') {
      throw Object.assign(new Error('Media playback is unavailable for this remote workspace.'), { code: 'REMOTE_WORKSPACE_PREVIEW_UNAVAILABLE' })
    }
    const located = await confinedMediaTarget(workspace, requestedPath)
    if (located === 'outside-workspace') throw Object.assign(new Error('Path escapes the workspace root'), { code: 'WORKSPACE_PATH_ESCAPE' })
    const handle = await open(located, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    let writes: ReturnType<typeof observeLocalFileWrites>
    const close = async () => {
      writes?.close()
      await handle.close()
    }
    try {
      const pinned = await handle.stat({ bigint: true })
      if (pinned.isDirectory()) throw Object.assign(new Error('This path is a directory, not a file.'), { code: 'EISDIR' })
      if (!pinned.isFile()) throw Object.assign(new Error('Media playback requires a regular file.'), { code: 'WORKSPACE_MEDIA_NOT_REGULAR' })
      writes = observeLocalFileWrites(handle.fd)
      const witness = mediaWitness(pinned)
      const wholeSecondTimes = process.platform === 'darwin' && witness.mtimeNs % 1_000_000_000n === 0n && witness.ctimeNs % 1_000_000_000n === 0n
      const written = () => {
        const observed = writes?.written()
        if (observed === undefined && wholeSecondTimes) {
          // These times alone cannot distinguish a same-tick write. Keep the original file
          // and a retryable read issue without pretending that the file changed.
          throw Object.assign(new Error('This preview cannot check for writes to the original file. Reload to retry, or open the file externally.'),
            { code: 'WORKSPACE_FILE_WRITE_OBSERVATION_UNAVAILABLE' })
        }
        return observed === true
      }
      const current = async (): Promise<WorkspaceMediaHandleState> => {
        let visible
        try {
          const target = await confinedMediaTarget(workspace, requestedPath)
          if (target === 'outside-workspace') return target
          visible = await lstat(target, { bigint: true })
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'ENOENT' || code === 'ENOTDIR') return 'deleted'
          throw error
        }
        const state = compareMediaWitness(witness, mediaWitness(await handle.stat({ bigint: true })), mediaWitness(visible))
        return state === 'same' && written() ? 'changed' : state
      }
      const state = await current()
      if (state === 'outside-workspace') throw Object.assign(new Error('Path escapes the workspace root'), { code: 'WORKSPACE_PATH_ESCAPE' })
      if (state !== 'same') throw Object.assign(new Error('The file changed while it was opened. Reload to play the current file.'), { code: 'WORKSPACE_FILE_CHANGED_WHILE_READING' })
      const unmodified = async () => sameMediaContent(witness, mediaWitness(await handle.stat({ bigint: true }))) && !written()
      return { handle, byteLength: Number(pinned.size), current, unmodified, close }
    } catch (error) {
      await close().catch(() => {})
      throw error
    }
  }

  /**
   * One complete, bounded read of a playlist through the same confinement as playback.
   * Encoders replace playlists by rename, so nothing is pinned across reads; a read that
   * observes a replacement retries on the new object, and only this request reports changed.
   */
  /**
   * A cheap change stamp for a playlist path: which object it names and that object's size and times.
   * A held live reload compares this before paying for a full confined read. Null when it is gone.
   */
  async mediaPlaylistStamp(workspace: WorkspaceRecord, requestedPath: string): Promise<string | null> {
    if (this.hostFor(workspace.hostId).kind !== 'local') return null
    const { root, requested } = await localFileScope(workspace, requestedPath)
    try {
      // The object a read would return: a link to a playlist changes when its target does.
      const info = await stat(localPathWithin(root, requested), { bigint: true })
      return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return null
      throw error
    }
  }

  async readMediaPlaylist(workspace: WorkspaceRecord, requestedPath: string): Promise<Buffer> {
    for (let attempt = 1; ; attempt++) {
      let media: WorkspaceMediaHandle
      try { media = await this.openMediaHandle(workspace, requestedPath) }
      catch (error) {
        if (attempt < MEDIA_PLAYLIST_READ_ATTEMPTS && (error as { code?: unknown } | null)?.code === 'WORKSPACE_FILE_CHANGED_WHILE_READING') continue
        throw error
      }
      try {
        // The same whole-read budget as every other bounded snapshot this owner hands to Main.
        if (media.byteLength > WORKSPACE_FILE_MAX_BYTES) {
          throw Object.assign(new Error(`This playlist exceeds the ${WORKSPACE_FILE_MAX_BYTES / 1024 / 1024} MiB read budget.`), { code: 'WORKSPACE_FILE_BYTE_LIMIT' })
        }
        const bytes = Buffer.alloc(media.byteLength)
        let filled = 0
        while (filled < bytes.length) {
          const { bytesRead } = await media.handle.read(bytes, filled, bytes.length - filled, filled)
          if (bytesRead === 0) break
          filled += bytesRead
        }
        // A short read or a newer object at the path means an in-place rewrite raced this read.
        if (filled === bytes.length && await media.current() === 'same') return bytes
        if (attempt >= MEDIA_PLAYLIST_READ_ATTEMPTS) {
          throw Object.assign(new Error('The playlist changed while it was read. The next request reads it again.'), { code: 'WORKSPACE_FILE_CHANGED_WHILE_READING' })
        }
      } finally { await media.close().catch(() => {}) }
    }
  }

  /** One visible file consumer, one complete bounded snapshot through the existing byte owner. */
  async readPreview(workspace: WorkspaceRecord, requestedPath: string, options: WorkspaceFilePreviewReadOptions & { signal?: AbortSignal } = {}): Promise<WorkspaceFilePreviewResult> {
    const thumbnail = options.purpose === 'thumbnail'
    const limit = thumbnail ? 2 * 1024 * 1024 : WORKSPACE_FILE_MAX_BYTES
    try {
      options.signal?.throwIfAborted()
      if (options.expectedResource && (options.expectedResource.hostId !== workspace.hostId || options.expectedResource.workspacePath !== workspace.path))
        return { status: 'unavailable', code: 'FILE_RESOURCE_MISMATCH', message: 'The original image Workspace changed. Its source reference is retained.' }
      if (this.hostFor(workspace.hostId).kind !== 'local') {
        return { status: 'unavailable', code: 'REMOTE_WORKSPACE_PREVIEW_UNAVAILABLE', message: 'Binary preview is unavailable for this remote workspace.' }
      }
      const format = workspaceFilePreviewFormat(requestedPath)
      if (!format) return { status: 'unsupported', message: 'This file format has no built-in bytes preview.' }
      if (thumbnail && (!options.expectedResource || format.kind !== 'image' || format.sourceEditable)) {
        return { status: 'unsupported', message: 'Thumbnails require a bitmap in the original Workspace.' }
      }
      // Audio and video stream by range through their playback lease; a whole-file snapshot is never their path.
      if (format.kind === 'book') return { status: 'unsupported', message: 'Books are read by section from the original file source, not a whole-file snapshot.' }
      if (format.kind === 'audio' || format.kind === 'video') return { status: 'unsupported', message: 'Media plays through its playback stream, not a bytes snapshot.' }
      const resolved = await localExistingPathWithin(workspace, requestedPath)
      if ((await stat(resolved.target)).isDirectory()) return { status: 'directory' }
      const snapshot = thumbnail
        ? await this.readByteRange(workspace, requestedPath, { ...options, offset: 0, maxBytes: limit, maxFileBytes: limit })
        : await this.snapshotBytes(workspace, requestedPath, options)
      if (format.kind === 'pdf' && Buffer.from(snapshot.bytes.subarray(0, 5)).toString('ascii') !== '%PDF-') {
        return { status: 'unsupported', message: 'These bytes do not have a PDF header. The original file was kept.' }
      }
      return { status: 'ready', kind: format.kind, mimeType: format.mimeType, bytes: snapshot.bytes,
        revision: snapshot.revision, byteLength: snapshot.totalBytes, readCost: snapshot.readCost }
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'WORKSPACE_FILE_PREVIEW_UNAVAILABLE'
      const message = error instanceof Error ? error.message : String(error)
      if (code === 'ENOENT') return { status: 'deleted', message: 'This file no longer exists.' }
      if (code === 'WORKSPACE_FILE_BYTE_LIMIT') return { status: 'too-large', maxBytes: limit,
        message: thumbnail ? 'This image exceeds the 2 MiB thumbnail budget.' : 'This file exceeds the 16 MiB preview budget. Open it in a system application to view the original.' }
      if (code === 'WORKSPACE_FILE_REVISION_MISMATCH' || code === 'WORKSPACE_FILE_CHANGED_WHILE_READING') return { status: 'changed', message }
      return { status: 'unavailable', code, message }
    }
  }

  private async readByteRange(workspace: WorkspaceRecord, requestedPath: string, options: WorkspaceFileByteReadOptions & { offset: number; maxBytes: number; maxFileBytes?: number; signal?: AbortSignal }): Promise<WorkspaceFileByteRead> {
    if (this.hostFor(workspace.hostId).kind !== 'local') throw new Error('Binary file transfer is unavailable for remote workspaces.')
    return await this.ordinary.readByteRange(workspace, requestedPath, options)
  }

  private async writeContent(
    workspace: WorkspaceRecord,
    input: { path: string; content: string | Uint8Array; expectedRevision: string | null; exclusive?: true },
    beforeWrite?: () => void | Promise<void>
  ): Promise<WorkspaceFileWriteResult> {
    return await this.ordinary.writeContent(workspace, input, beforeWrite)
  }

  async create(workspace: WorkspaceRecord, input: CreateWorkspacePathInput): Promise<void> {
    const host = this.hostFor(workspace.hostId)
    if (host.kind === 'local') {
      const resolved = await localMutablePathWithin(workspace, input.path)
      await runLocalWorker(resolved.parent, resolved.root, {
        action: 'create',
        name: resolved.name,
        kind: input.kind
      })
      return
    }
    const path = await remoteMutablePathWithin(host, workspace.path, input.path)
    const result =
      input.kind === 'directory'
        ? await host.run('mkdir', ['--', path], { timeoutMs: 15_000 })
        : await host.run(
            'sh',
            ['-c', 'umask 077; set -C; : > "$1"', 'agentmux-create', path],
            { timeoutMs: 15_000 }
          )
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `Could not create ${basename(path)}`)
    }
  }

  async move(
    sourceWorkspace: WorkspaceRecord,
    destinationWorkspace: WorkspaceRecord,
    input: MoveWorkspacePathInput
  ): Promise<WorkspacePathMoveResult> {
    try {
      if (input.source.workspaceId !== sourceWorkspace.id ||
          input.destination.workspaceId !== destinationWorkspace.id) {
        throw Object.assign(new Error('Workspace move references do not match their resolved owners'), {
          code: 'WORKSPACE_MOVE_OWNER_MISMATCH'
        })
      }
      if (sourceWorkspace.hostId !== destinationWorkspace.hostId) {
        throw Object.assign(new Error('Moving paths between hosts is not supported'), {
          code: 'WORKSPACE_MOVE_CROSS_HOST'
        })
      }
      if (sourceWorkspace.id !== destinationWorkspace.id) {
        throw Object.assign(new Error('Moving paths between workspaces is not supported'), {
          code: 'WORKSPACE_MOVE_CROSS_WORKSPACE'
        })
      }
      assertCanonicalWorkspacePath(input.source.path)
      assertCanonicalWorkspacePath(input.destination.path)
      if (input.source.path === input.destination.path) {
        throw Object.assign(new Error('Move source and destination must be different'), {
          code: 'WORKSPACE_MOVE_SAME_PATH'
        })
      }
      if (isRelativePathWithin(input.destination.path, input.source.path)) {
        throw Object.assign(new Error('A Workspace path cannot be moved into itself'), {
          code: 'WORKSPACE_MOVE_INTO_SELF'
        })
      }

      const host = this.hostFor(sourceWorkspace.hostId)
      if (host.kind === 'local') {
        const source = await localFileScope(sourceWorkspace, input.source.path)
        const destination = await localFileScope(destinationWorkspace, input.destination.path)
        const sourceAddress = localPathWithin(source.root, source.requested)
        const destinationAddress = localPathWithin(destination.root, destination.requested)
        await this.assertPrimaryMoteRetained(sourceWorkspace, sourceAddress)
        await this.assertPrimaryMoteRetained(destinationWorkspace, destinationAddress)
        const sourceParent = await localMutablePathWithin(source.root, source.requested)
        const destinationParent = await localMutablePathWithin(destination.root, destination.requested)
        const canonicalSource = resolve(sourceParent.parent, sourceParent.name)
        const canonicalDestination = resolve(destinationParent.parent, destinationParent.name)
        if (process.platform !== 'darwin') {
          return moveError(
            Object.assign(new Error('Atomic confined Workspace move is not available on this platform'), {
              code: 'LOCAL_WORKSPACE_FILE_MOVE_UNSUPPORTED'
            }),
            'source'
          )
        }
        let root = await realpath(source.root)
        const destinationRoot = await realpath(destination.root)
        if (root !== destinationRoot) {
          const allowed = await Promise.all(Object.values(scratchTopicStorageRoots(sourceWorkspace.path)).map(path => realpath(path).catch(error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return resolve(path)
            throw error
          })))
          if (sourceWorkspace.id !== SCRATCH_WORKSPACE_ID || !allowed.includes(root) || !allowed.includes(destinationRoot) || dirname(root) !== dirname(destinationRoot))
            throw new Error('Move locations do not share their original Topic storage owner.')
          root = dirname(root)
        }
        const rootInfo = await stat(root, { bigint: true })
        try {
          await runAtomicLocalMove(
            this.options.localMoveHelperPath ?? WORKSPACE_MOVE_HELPER,
            root,
            rootInfo.dev,
            rootInfo.ino,
            relative(root, canonicalSource),
            relative(root, canonicalDestination),
            this.options.beforeLocalMoveCommit,
            this.options.afterLocalMoveCommit
          )
          return { status: 'moved' }
        } catch (error) {
          if (typeof error === 'object' && error !== null &&
              'definitelyUnchanged' in error && error.definitelyUnchanged === true) {
            return moveError(error, 'source')
          }
          // Path occupancy cannot identify the moved object or bind a probe to
          // the helper's pinned root. The Renderer will refresh both parents
          // through this owner, but the move result remains unknown.
          return moveError(error, 'unknown')
        }
      }

      return moveError(
        Object.assign(new Error('Workspace move is not available for remote workspaces'), {
          code: 'REMOTE_WORKSPACE_FILE_MOVE_UNSUPPORTED'
        }),
        'source'
      )
    } catch (error) {
      return moveError(error, 'source')
    }
  }

  /** Main-only, exact original regular-file collection; never recursive or a missing-file replay. */
  async deleteExact(workspace: WorkspaceRecord, input: { path: string; expectedRevision: string; witness: NoteFileWitness; operationId: string }): Promise<WorkspaceFileDeleteExactResult> {
    return this.ordinary.deleteExact(workspace, input)
  }

  async delete(workspace: WorkspaceRecord, requestedPath: string): Promise<void> {
    const host = this.hostFor(workspace.hostId)
    if (host.kind === 'local') {
      const resolved = await localMutablePathWithin(workspace, requestedPath)
      await this.assertPrimaryMoteRetained(workspace, resolve(resolved.parent, resolved.name))
      await runLocalWorker(resolved.parent, resolved.root, {
        action: 'delete',
        name: resolved.name
      })
      return
    }
    const path = await remoteMutablePathWithin(host, workspace.path, requestedPath)
    const result = await host.run('rm', ['-rf', '--', path], { timeoutMs: 15_000 })
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `Could not delete ${basename(path)}`)
    }
  }
}
