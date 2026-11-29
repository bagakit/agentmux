import { createHash } from 'node:crypto'
import { constants, statSync, statfsSync, watch, type BigIntStats, type FSWatcher } from 'node:fs'
import { type FileHandle, chmod, copyFile, link, lstat, mkdir, open, readFile, readdir, realpath, rm, statfs, unlink } from 'node:fs/promises'
import { once } from 'node:events'
import { isDeepStrictEqual } from 'node:util'
import { Worker } from 'node:worker_threads'
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path'
import { AgentMuxError } from './errors.js'
import { durableWriteFile } from './durable-write.js'
import { readProtectedIdentityFile } from './immutable-identity-file.js'
import { isObjectId, mintObjectId } from './object-id.js'
import { cloneNativeFile, nativeDataGeneration } from './native-file-clone.js'
import { createRequire } from 'node:module'
import { StorageRestoreOperations, type RestorePreflight, type RestoreObservation } from './storage-restore.js'
import { planRecoveryCoverage, retainedProviderCoverageGap, validRetainedProviderCoverage, type RetainedProviderCoverageOrigin } from './storage-recovery-coverage.js'

export type RecoveryGap = { sourceId: string; memberId?: string; code: string }
export type RecoverySourceMember = { id: string; file: string; target: string; kind: 'file' | 'session-database'; capturedAt: number; revision?: string }
export type RecoveryRestoreMember = RecoverySourceMember & { sha256: string; operationId: string; originalSHA256?: string }
type RecoveryCaptureIdentity = Pick<RecoverySourceMember, 'id' | 'target' | 'kind'>
type RecoveryFileReuse = (member: RecoveryCaptureIdentity, revision: string) => Promise<Pick<RecoveryMember, 'sha256' | 'bytes' | 'capturedAt'> | undefined>
export type RecoveryCaptureMember = RecoverySourceMember | RecoveryMember
type RecoverySourceCapture<Member = RecoverySourceMember> = { revision: string; members: Member[]; gaps: RecoveryGap[] }
/** Private composition port. Neither source paths nor bytes are accepted as an RPC snapshot. */
export type RecoverySource = {
  id: string
  /** Exact owner roots for composition; never a public registration or restore grant. */
  readonly ownedPaths?: readonly string[]
  capture(directory: string, automatic?: boolean): Promise<RecoverySourceCapture>
  captureIncremental?(directory: string, reuseFile: RecoveryFileReuse, automatic?: boolean): Promise<RecoverySourceCapture<RecoveryCaptureMember>>
  prepareRestore?(members: RecoveryRestoreMember[], directory: string, context?: RecoveryRestoreContext): Promise<RecoveryPreparation>
  /** Restoring this owner's controls invalidates pre-cut business eligibility, never healthy Runs. */
  readonly requiresInputCut?: boolean
  restoreMissing?(member: RecoveryRestoreMember): Promise<'restored' | 'same' | 'conflict'>
  previewInput?(file: string, selector: RecoveryInputSelector): Promise<{ baselineHash: string; resultHash: string }>
  restoreInput?(file: string, selector: RecoveryInputSelector, baselineHash: string, resultHash: string): Promise<void>
  /** The original Session Store confirms Provider reading identity across committed cuts. */
  confirmProviderCoverage?(originalDatabase: string, retainedDatabase: string, sessionIds: readonly string[]): Promise<boolean>
  subscribe?(changed: () => void, unavailable?: (issue: RecoveryGap) => void): () => void
}
export type RecoveryRestoreContext = { original(memberId: string): Promise<RecoveryRestoreMember | null>; inputCutSourceSHA256: string }
export type RecoveryInputCuts = { admit(input: { operationId: string; sourceSHA256: string }): Promise<
  { state: 'admitted'; inputEpoch: string } | { state: 'unavailable'; selectors: Array<{ agentSessionId?: string; reason: string }> }> }
export type RecoveryInputSelector = { agentSessionId: string; runId: string; submissionId: string }
export type RecoveryPreparation = { state: 'prepared'; members: RecoveryRestoreMember[]; metadata?: Record<string, string | number | boolean> } |
  { state: 'unavailable'; selectors: Array<{ memberId?: string; agentSessionId?: string; reason: string }> }
export type RecoveryMember = Omit<RecoverySourceMember, 'file'> & { sha256: string; bytes: number }
type RecoveryObjectCheck = { stamp: string; bytes: number; published?: true }
export type RecoveryManifest = {
  schema: 'agentmux.recovery-generation.v1'; generationId: string; namespace: string; createdAt: number
  sources: { id: string; revision: string; capturedAt: number; members: RecoveryMember[] }[]
  gaps: RecoveryGap[]
  retainedProviderCoverage?: RetainedProviderCoverageOrigin
}
export type RecoveryGeneration = { generationId: string; namespace: string; createdAt: number; memberCount: number; gaps: RecoveryGap[]; manifestHash: string;
  verification?: 'members' | 'manifest-only'; coverage?: Array<{ sourceId: string; memberId: string; kind: RecoverySourceMember['kind'] }> }
export type RecoveryStatus = { state: 'idle' | 'capturing' | 'unavailable'; lastGeneration: RecoveryGeneration | null; pending: boolean; issue: string | null }
const defaultOrdinaryGenerations = 2
const previousOrdinaryGenerations = 5
export type RecoveryRetentionPolicy = {
  ordinaryGenerations: number
  defaultOrdinaryGenerations: number
  configuration: 'default' | 'confirmed' | 'existing'
}
type RecoveryRetentionPoint = Pick<RecoveryGeneration, 'generationId' | 'createdAt'>
export type RecoveryRetentionReason = 'restore-operation' | 'latest-complete' | 'source-coverage' | 'member-coverage'
export type RecoveryRetentionSource = { sourceId: string; latestComplete: boolean; memberCount: number }
type RetainedRecoveryPoint = RecoveryRetentionPoint & { reasons: RecoveryRetentionReason[]; sources?: RecoveryRetentionSource[]; proposed?: true }
export type RecoveryRetentionPlan = {
  ordinaryGenerations: number
  policy: RecoveryRetentionPolicy
  planHash: string
  removeGenerations: RecoveryRetentionPoint[]
  extraRetainedGenerations: RetainedRecoveryPoint[]
  reclaimableObjectCount: number
  /** Logical size of the selected object files. */
  reclaimableBytes: number
}
export type RecoveryRetentionResult = {
  policy: RecoveryRetentionPolicy
  removedGenerationIds: string[]
  reclaimedObjectCount: number
  /** Logical size of object files whose unlink was durably acknowledged. */
  reclaimedBytes: number
}
type RetentionObject = { sha256: string; bytes: number }
type RetentionSelection = {
  removed: RecoveryRetentionPoint[]
  extraRetained: RetainedRecoveryPoint[]
  referenced: Set<string>
  publications: RecoveryManifest[]
  evidence: {
    manifests: Array<{ generationId: string; manifestHash: string }>
    restoreReferences: Array<{ generationId: string; manifestHash: string }>
    publications: Array<{ generationId: string; manifestHash: string }>
  }
}
const retentionPoint = ({ generationId, createdAt }: RecoveryRetentionPoint): RecoveryRetentionPoint => ({ generationId, createdAt })
function isOrdinaryGenerationCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}
function retentionUnconfirmed(cause: unknown): AgentMuxError {
  return Object.assign(new AgentMuxError('The recovery owner could not confirm the retention result. Inspect its current policy and retained generations, then preview again.', 'RECOVERY_RETENTION_UNCONFIRMED'), { cause })
}
export const recoveryDigest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const native = createRequire(import.meta.url)('fs-native-extensions') as { tryLock(fd: number): boolean }
const issueCode = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException)?.code
  return typeof code === 'string' && /^[A-Z_0-9-]{1,100}$/u.test(code) ? code : 'RECOVERY_SOURCE_UNAVAILABLE'
}
function invalid(message: string): never { throw new AgentMuxError(message, 'STORAGE_RECOVERY_INVALID') }
type RecoveryDigest = { sha256: string; bytes: number }
async function recoveryCheck(input: string | number): Promise<true | RecoveryDigest> {
  const entry = new URL('./storage-recovery-check-worker' + extname(import.meta.filename), import.meta.url)
  const worker = new Worker(entry, { workerData: input, execArgv: [] })
  let result: true | RecoveryDigest | undefined
  worker.once('message', value => { result = value })
  const [code] = await once(worker, 'exit')
  if (code !== 0 || !result) invalid('The recovery check ended without confirmation.')
  return result
}

async function hashOpenFile(file: FileHandle): Promise<RecoveryDigest> {
  // Amortize worker startup on large files. Only the held descriptor crosses
  // the boundary, never a reopenable name or a stream of buffers on the Host.
  if ((await file.stat()).size >= 8 * 1024 * 1024) {
    const result = await recoveryCheck(file.fd)
    if (result === true) invalid('The recovery file digest was not confirmed.')
    return result
  }
  const hash = createHash('sha256'); let bytes = 0
  for await (const chunk of file.createReadStream({ autoClose: false })) { bytes += chunk.length; hash.update(chunk) }
  return { sha256: hash.digest('hex'), bytes }
}
export async function hashRecoveryFile(path: string): Promise<RecoveryDigest> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try { return await hashOpenFile(file) } finally { await file.close() }
}

function dataGeneration(file: FileHandle): number | undefined {
  try { return nativeDataGeneration(file) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE') throw error
  }
}
const stamp = (value: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }) =>
  [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs].join(':')
async function syncPath(path: string): Promise<void> {
  const handle = await open(path, 'r')
  try { await handle.sync() } finally { await handle.close() }
}
async function syncFile(path: string): Promise<void> {
  for (const target of [path, dirname(path)]) await syncPath(target)
}
export async function confirmRecoveryDirectory(directory: string): Promise<void> {
  // A previous mkdir may be visible after a lost directory ACK. Confirm the
  // entire publication ancestry again, without interpreting existence as ACK.
  for (let path = directory; ; path = dirname(path)) {
    await syncPath(path)
    if (path === dirname(path)) break
  }
}
const confirmDirectoryAncestry = confirmRecoveryDirectory
async function cloneRecoveryFile(source: string, destination: string): Promise<{ origin?: BigIntStats; dataGeneration?: number } | undefined> {
  if (process.platform !== 'darwin') {
    try { await copyFile(source, destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE); return {} }
    catch (error) {
      if (!['ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      return undefined
    }
  }
  // Node's COPYFILE_FICLONE_FORCE may be unavailable even on a clone-capable
  // APFS volume. Reuse the held-FD primitive that also checks for live writes.
  const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    return await cloneNativeFile(file, dirname(destination), basename(destination), undefined, { dataOnly: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE') return undefined
    if ((error as NodeJS.ErrnoException).code === 'AGENT_SESSION_HISTORY_BUSY')
      throw new AgentMuxError('This original source changed during capture. Retry its exact owner.', 'RECOVERY_SOURCE_CHANGED')
    throw error
  } finally { await file.close() }
}
/** Snapshot one exact atomic-file owner member; an in-place or path replacement is an explicit gap. */
export async function snapshotRecoveryFile(source: string, destination: string): Promise<string> {
  const before = await lstat(source, { bigint: true })
  if (!before.isFile()) invalid('The original recovery member is not a regular file.')
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
  const cloned = await cloneRecoveryFile(source, destination)
  const copying = cloned ? undefined : await recoveryFileRevision(source)
  if (!cloned) {
    await requireRecoverySpace(dirname(destination), before.size)
    await copyFile(source, destination, constants.COPYFILE_EXCL)
  }
  try {
    await chmod(destination, 0o600)
    const after = await lstat(source, { bigint: true })
    if ((cloned?.origin && stamp(cloned.origin) !== stamp(before)) || stamp(before) !== stamp(after))
      throw new AgentMuxError('This original source changed during capture. Retry its exact owner.', 'RECOVERY_SOURCE_CHANGED')
    await syncFile(destination)
    if (copying !== undefined) {
      if (await recoveryFileRevision(source) !== copying)
        throw new AgentMuxError('This original source changed during capture. Retry its exact owner.', 'RECOVERY_SOURCE_CHANGED')
      return copying
    }
    const original = stamp(before)
    return cloned?.dataGeneration === undefined ? original : `${original}:${cloned.dataGeneration}`
  } catch (error) {
    await rm(destination, { force: true })
    throw error
  }
}

function requireRecoveryHeadroom(volume: { bavail: bigint; bsize: bigint }, bytes: bigint): void {
  // Maintenance yields its own capture before consuming ordinary write headroom.
  // It never gates the original Store, input or healthy Runtime.
  if (volume.bavail * volume.bsize - bytes < 64n * 1024n * 1024n) throw new AgentMuxError('Recovery capture has insufficient write headroom. Original work remains available.', 'RECOVERY_SPACE_UNAVAILABLE')
}

export async function requireRecoverySpace(directory: string, bytes: bigint): Promise<void> {
  requireRecoveryHeadroom(await statfs(directory, { bigint: true }), bytes)
}

function sqliteCaptureFailure(error: unknown): unknown {
  const { code, errcode } = (error ?? {}) as { code?: string; errcode?: number }
  if (code !== 'ERR_SQLITE_ERROR' || errcode === undefined) return error
  switch (errcode & 255) {
    case 13: // SQLITE_FULL
      return Object.assign(new AgentMuxError('SQLite could not allocate the recovery copy.', 'RECOVERY_SPACE_UNAVAILABLE'), { cause: error })
    case 0: // Node can return its destination's SQLITE_OK when the first source step was blocked.
    case 5: // SQLITE_BUSY
    case 6: // SQLITE_LOCKED
      return Object.assign(new AgentMuxError('The original SQLite backup step could not be confirmed. Retry the same source.', 'RECOVERY_SQLITE_UNCONFIRMED'), { cause: error })
    default:
      return error
  }
}

/** SQLite cannot yield during quick_check. Check one staged copy at a time outside the
 * input event loop, binding the original owner's identity check to the same file. */
export async function verifyRecoverySqlite(file: string, verifyOwner: () => Promise<void>): Promise<void> {
  const before = await lstat(file, { bigint: true })
  if (!before.isFile()) invalid('The SQLite recovery copy is not a regular file.')
  if (await recoveryCheck(file) !== true) invalid('The SQLite recovery check ended without confirmation.')
  await verifyOwner()
  if (stamp(before) !== stamp(await lstat(file, { bigint: true })))
    throw new AgentMuxError('The SQLite recovery copy changed during verification.', 'RECOVERY_SOURCE_CHANGED')
}

/** The original live SQLite connection, never a file name or a reopened snapshot. */
type RecoverySqliteSource = {
  readonly isOpen: boolean
  prepare(sql: string): { get(): Record<string, unknown> | undefined }
}

/** Copy a live original into a private recovery candidate. The caller owns the source and verifies its identity. */
export async function backupRecoverySqlite(db: RecoverySqliteSource, destination: string): Promise<void> {
  const { backup, DatabaseSync } = await import('node:sqlite')
  if (!(db instanceof DatabaseSync)) invalid('SQLite backup requires the original DatabaseSync connection.')
  const directory = dirname(destination)
  let created = false
  try {
    const pageSize = BigInt(Number(db.prepare('PRAGMA page_size').get()!.page_size))
    const bytes = pageSize * BigInt(Number(db.prepare('PRAGMA page_count').get()!.page_count))
    const initial = await statfs(directory, { bigint: true })
    requireRecoveryHeadroom(initial, bytes)
    // Reserve room for another interval of concurrent writes on this
    // volume. Subtract our allocated blocks, not the logical SQLite length.
    const initialFree = initial.bavail * initial.bsize
    const checkVolume = (total: bigint) => {
      const allocated = statSync(destination, { bigint: true }).blocks * 512n
      const volume = statfsSync(directory, { bigint: true })
      const consumed = initialFree - volume.bavail * volume.bsize - allocated
      const remaining = total > allocated ? total - allocated : 0n
      requireRecoveryHeadroom(volume, remaining + (consumed > 0n ? consumed : 0n))
    }
    const target = await open(destination, 'wx', 0o600)
    created = true
    await target.close()
    // A larger original gets more time. The budget stays fixed during this
    // attempt even if a writer subsequently grows the source.
    const deadline = performance.now() + 60_000 + Number(bytes) / (4 * 1024 * 1024) * 1000
    const checkDeadline = () => {
      if (performance.now() >= deadline)
        throw new AgentMuxError('The SQLite recovery copy exhausted this attempt’s time budget.', 'RECOVERY_SQLITE_TIMEOUT')
    }
    let previousCopiedPages = -1, highWater = -1, stalledBatches = 0
    await backup(db, destination, { progress({ totalPages, remainingPages }) {
      // Throwing here finalizes the native backup before its promise rejects.
      // Node does not report progress during an individual native step.
      checkDeadline()
      checkVolume(pageSize * BigInt(totalPages))
      const copiedPages = totalPages - remainingPages
      if (copiedPages > highWater) {
        highWater = copiedPages
        stalledBatches = 0
      } else if (copiedPages <= previousCopiedPages && ++stalledBatches >= 8)
        throw new AgentMuxError('The SQLite recovery copy repeatedly restarted or stalled.', 'RECOVERY_SQLITE_STALLED')
      previousCopiedPages = copiedPages
    } })
    // SQLite has allocated the finished database already. Node skips the last
    // progress callback, so check the remaining volume reserve once more.
    checkDeadline()
    checkVolume(0n)
    await syncFile(destination)
  } catch (error) {
    if (created) await rm(destination, { force: true })
    throw sqliteCaptureFailure(error)
  }
}

export async function snapshotRecoverySqlite(source: string, destination: string): Promise<void> {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(source, { readOnly: true })
  try { await backupRecoverySqlite(db, destination) }
  finally { db.close() }
}
async function isSqliteFile(path: string): Promise<boolean> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try { const bytes = Buffer.alloc(16); const read = await file.read(bytes, 0, bytes.length, 0)
    return read.bytesRead === 16 && bytes.equals(Buffer.from('SQLite format 3\0')) }
  finally { await file.close() }
}

export async function recoveryFileRevision(path: string): Promise<string | undefined> {
  const attributes = await lstat(path, { bigint: true })
  if (!attributes.isFile()) invalid('The original recovery member is not a regular file.')
  const original = stamp(attributes)
  if (process.platform !== 'darwin') return original
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const generation = dataGeneration(file)
    if (stamp(await file.stat({ bigint: true })) !== original || stamp(await lstat(path, { bigint: true })) !== original) return undefined
    return generation === undefined ? undefined : `${original}:${generation}`
  } finally { await file.close() }
}

/** Capture the original file through its owner, reusing confirmed regular-file versions only. */
export async function captureRecoveryFile(member: RecoveryCaptureIdentity, file: string, format: 'file' | 'sqlite' | 'detect',
  reuse?: RecoveryFileReuse): Promise<RecoveryCaptureMember> {
  if (reuse && format !== 'sqlite') {
    const revision = await recoveryFileRevision(member.target)
    const retained = revision === undefined ? undefined : await reuse(member, revision)
    if (retained && revision !== undefined) {
      if (await recoveryFileRevision(member.target) !== revision)
        throw new AgentMuxError('This original source changed during capture. Retry its exact owner.', 'RECOVERY_SOURCE_CHANGED')
      return { ...member, ...retained, revision }
    }
  }
  if (format === 'sqlite' || format === 'detect' && await isSqliteFile(member.target)) {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await snapshotRecoverySqlite(member.target, file)
    return { ...member, file, capturedAt: Date.now() }
  }
  const revision = await snapshotRecoveryFile(member.target, file)
  return { ...member, file, revision, capturedAt: Date.now() }
}

/** A regular export owns staged files. The local backup owner can also reuse its confirmed objects. */
export function recoverySourceCapture(capture: (output: string, reuseFile?: RecoveryFileReuse) => Promise<RecoverySourceCapture<RecoveryCaptureMember>>):
  Pick<RecoverySource, 'capture' | 'captureIncremental'> {
  return { captureIncremental: capture, async capture(output) {
    const cut = await capture(output)
    const members = cut.members.map(member => {
      if (!('file' in member)) invalid('An original source export did not stage its member.')
      return member
    })
    return { ...cut, members }
  } }
}

/** An original namespace owner may contribute its own files without interpreting their business fields. */
export function recoveryDirectorySource(id: string, directory: string, options: { exclude?: (path: string) => boolean; watchPaths?: readonly string[]; recursive?: boolean; restoreInertFiles?: boolean } = {}): RecoverySource {
  return { id, ownedPaths: [directory],
    ...recoverySourceCapture(async (output, reuseFile) => {
      const members: RecoveryCaptureMember[] = [], gaps: RecoveryGap[] = []
      const visit = async (path: string): Promise<void> => {
        if (options.exclude?.(path)) return
        let attributes
        try { attributes = await lstat(path) } catch (error) { gaps.push({ sourceId: id, code: issueCode(error) }); return }
        if (attributes.isDirectory()) {
          const before = (await readdir(path)).sort()
          for (const name of before) await visit(join(path, name))
          if (JSON.stringify(before) !== JSON.stringify((await readdir(path)).sort())) gaps.push({ sourceId: id, code: 'RECOVERY_DIRECTORY_CHANGED' })
        } else if (attributes.isFile()) {
          const memberId = relative(directory, path), file = join(output, recoveryDigest(memberId))
          try {
            const sidecar = path.match(/^(.*)-(?:wal|shm|journal)$/u)
            if (sidecar && await isSqliteFile(sidecar[1]!).catch(() => false)) return
            members.push(await captureRecoveryFile({ id: memberId, target: path, kind: 'file' }, file, 'detect', reuseFile))
          }
          catch (error) { gaps.push({ sourceId: id, memberId, code: issueCode(error) }) }
        } else gaps.push({ sourceId: id, memberId: relative(directory, path), code: 'RECOVERY_NON_FILE_UNSUPPORTED' })
      }
      try { await visit(directory) } catch (error) { gaps.push({ sourceId: id, code: issueCode(error) }) }
      return { revision: recoveryDigest(JSON.stringify(members.map(value => [value.id, value.revision ?? value.capturedAt]))), members, gaps }
    }),
    ...(options.restoreInertFiles ? { async restoreMissing(member: RecoveryRestoreMember) {
      if (!isAbsolute(member.target) || relative(directory, member.target).startsWith('..') || options.exclude?.(member.target)) invalid('The recovery target is outside its original owner.')
      // A validated retained manifest is the original enrollment. No arbitrary RPC path enters here.
      return await restoreMissingRecoveryFile(member.file, member.target, member.sha256)
    } } : {}),
    subscribe(changed, unavailable) {
      const watchers = new Map<string, FSWatcher>(); let active = true
      const roots = options.watchPaths ?? [directory]
      const observe = async (selected: string): Promise<void> => {
        let attributes; try { attributes = await lstat(selected) } catch (error) { if (!absent(error)) { if (active) { unavailable?.({ sourceId: id, code: issueCode(error) }); changed() }; return } }
        const parent = dirname(selected), watched = attributes?.isDirectory() ? selected : parent, recursive = options.recursive ?? attributes?.isDirectory() ?? false
        const key = watched + ':' + recursive
        if (!active || watchers.has(key)) return
        try {
          const watcher = watch(watched, { recursive }, (_event, name) => {
            if (!active || !name) return
            const path = join(watched, String(name))
            // A missing owner borrows its parent watcher. Sibling activity
            // (including recovery's own lock) cannot dirty that owner.
            if (roots.some(root => path === root || path.startsWith(root + sep)) && !options.exclude?.(path)) {
              changed()
              for (const root of roots) if (path === root) void observe(root)
            }
          }); watchers.set(key, watcher); watcher.on('error', error => { if (active) { unavailable?.({ sourceId: id, code: issueCode(error) }); changed() } })
        } catch (error) { if (active) { unavailable?.({ sourceId: id, code: issueCode(error) }); changed() } }
      }
      for (const path of roots) void observe(path)
      return () => { active = false; for (const watcher of watchers.values()) watcher.close(); watchers.clear() }
    }
  }
}

/** No replacement: an existing different object remains a conflict, including after a lost publication ACK. */
export async function restoreMissingRecoveryFile(source: string, target: string, sha256: string): Promise<'restored' | 'same' | 'conflict'> {
  try {
    if ((await hashRecoveryFile(target)).sha256 !== sha256) return 'conflict'
    await syncFile(target); await confirmDirectoryAncestry(dirname(target))
    return 'same'
  }
  catch (error) { if (!absent(error)) throw error }
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const candidate = target + '.' + mintObjectId() + '.recovery-candidate'
  try {
    await snapshotRecoveryFile(source, candidate)
    if ((await hashRecoveryFile(candidate)).sha256 !== sha256) invalid('The retained recovery member changed.')
    try { await link(candidate, target) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    await syncFile(target)
    await confirmDirectoryAncestry(dirname(target))
    return (await hashRecoveryFile(target)).sha256 === sha256 ? 'restored' : 'conflict'
  } finally { await rm(candidate, { force: true }) }
}

const captureDelay = 30_000
const maximumRetryDelay = 300_000
const retryableCaptureIssues = new Set([
  'RECOVERY_SPACE_UNAVAILABLE', 'ENOSPC', 'EDQUOT',
  'RECOVERY_SQLITE_UNCONFIRMED', 'RECOVERY_SQLITE_TIMEOUT', 'RECOVERY_SQLITE_STALLED', 'RECOVERY_SOURCE_CHANGED'
])
type CaptureRetry = { delay: number; due: number }
function deferCaptureRetry(previous?: CaptureRetry): CaptureRetry {
  const delay = previous?.delay ? Math.min(previous.delay * 2, maximumRetryDelay) : captureDelay
  return { delay, due: performance.now() + delay }
}

// Observation time alone never advances coverage. Source revisions include
// owner-specific dependencies that content hashes by themselves cannot prove.
function sameSource(previous: RecoveryManifest['sources'][number], revision: string, members: RecoveryMember[]): boolean {
  return previous.revision === revision && previous.members.length === members.length && members.every((member, index) => {
    const before = previous.members[index]!
    return before.id === member.id && before.target === member.target && before.kind === member.kind &&
      before.revision === member.revision && before.sha256 === member.sha256 && before.bytes === member.bytes
  })
}

export class AgentMuxStorageRecovery {
  private readonly restoreOperations = new StorageRestoreOperations(this, id => this.sources.get(id))
  private readonly sources = new Map<string, RecoverySource>()
  private readonly subscriptions = new Map<string, { stop(): void; token: object }>()
  private readonly failedSubscriptions = new Map<string, string>()
  private pending = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerDue = 0
  private ownerRetry: CaptureRetry | undefined
  private readonly sourceSchedule = new Map<string, CaptureRetry>()
  private capturing: Promise<RecoveryGeneration> | undefined
  private latest: RecoveryGeneration | null = null
  private failure: string | null = null
  private maintenanceIssue: string | null = null
  private stagingIssue: string | null = null
  private disposed = false
  private readonly dirtySources = new Set<string>()
  private activeAllSources = false
  private readonly objectChecks = new Map<string, RecoveryObjectCheck>()
  constructor(readonly directory: string, readonly namespace: string, sources: readonly RecoverySource[], private readonly defaultRetention = defaultOrdinaryGenerations,
    readonly inputCuts?: RecoveryInputCuts) {
    if (!isAbsolute(directory) || !namespace || !isOrdinaryGenerationCount(defaultRetention)) invalid('Recovery requires its original namespace and a positive ordinary generation count.')
    for (const source of sources) { if (!source.id || this.sources.has(source.id)) invalid('Recovery source identities must be unique.'); this.sources.set(source.id, source) }
  }
  start(): void {
    void this.list().then(values => { this.latest ??= values.find(value => !value.gaps.some(retainedProviderCoverageGap)) ?? null }).catch(error => { this.failure = issueCode(error) })
    for (const source of this.sources.values()) this.attachSource(source)
    this.changed()
  }
  private attachSource(source: RecoverySource): void {
    if (!source.subscribe || this.disposed) return
    const old = this.subscriptions.get(source.id)
    try { old?.stop() } catch (error) { this.failedSubscriptions.set(source.id, issueCode(error)); return }
    const token = {}, subscription = { token, stop: () => {} }
    this.subscriptions.set(source.id, subscription); this.failedSubscriptions.delete(source.id)
    try { subscription.stop = source.subscribe(() => { if (this.subscriptions.get(source.id)?.token === token) this.changed(source.id) }, issue => {
      if (this.subscriptions.get(source.id)?.token !== token) return
      this.failedSubscriptions.set(source.id, issue.code); this.changed(source.id)
    }) }
    catch (error) { this.failedSubscriptions.set(source.id, issueCode(error)) }
  }
  changed(sourceId?: string): void {
    for (const id of sourceId ? [sourceId] : this.sources.keys()) this.dirtySources.add(id)
    this.pending = true
    this.scheduleCapture()
  }
  private scheduleCapture(): void {
    if (this.disposed || this.capturing || !this.pending) return
    const now = performance.now()
    let firstSourceDue = Infinity
    for (const id of this.dirtySources) firstSourceDue = Math.min(firstSourceDue, this.sourceSchedule.get(id)?.due ?? now)
    const due = Math.max(now + captureDelay, this.ownerRetry?.due ?? now, firstSourceDue === Infinity ? now : firstSourceDue)
    if (this.timer && this.timerDue <= due) return
    if (this.timer) clearTimeout(this.timer)
    this.timerDue = due
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.runCapture(true, true).catch(() => {})
    }, Math.ceil(due - now))
    this.timer.unref()
  }
  status(): RecoveryStatus { const issue = this.failedSubscriptions.values().next().value ?? this.failure ?? this.maintenanceIssue ?? this.stagingIssue
    return { state: this.capturing ? 'capturing' : issue ? 'unavailable' : 'idle', lastGeneration: this.latest, pending: this.pending, issue } }
  async dispose(): Promise<void> { this.disposed = true; if (this.timer) clearTimeout(this.timer)
    for (const subscription of this.subscriptions.values()) try { subscription.stop() } catch (error) { this.failure = issueCode(error) }
    this.subscriptions.clear(); await this.capturing?.catch(() => {}) }
  capture(options?: { changedOnly: true }): Promise<RecoveryGeneration> {
    return this.runCapture(!!options, false)
  }
  private async runCapture(changedOnly: boolean, automatic: boolean): Promise<RecoveryGeneration> {
    if (this.capturing) { const all = this.activeAllSources, result = await this.capturing; return !changedOnly && !all ? await this.capture() : result }
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined }
    for (const id of [...this.failedSubscriptions.keys()]) this.attachSource(this.sources.get(id)!)
    const now = performance.now()
    const selected = changedOnly && this.latest
      ? new Set([...this.dirtySources].filter(id => !automatic || (this.sourceSchedule.get(id)?.due ?? now) <= now))
      : undefined
    if (selected) for (const id of selected) this.dirtySources.delete(id)
    else this.dirtySources.clear()
    this.pending = this.dirtySources.size > 0
    this.activeAllSources = selected === undefined
    const costs = new Map<string, number>()
    const operation = this.withOwnerLock('write', () => this.captureGeneration(selected, automatic, costs))
    this.capturing = operation
    try {
      const result = await operation
      this.latest = result
      this.failure = result.gaps.length ? 'RECOVERY_COVERAGE_INCOMPLETE' : this.maintenanceIssue
      this.ownerRetry = undefined
      const resourceGaps = new Set(result.gaps.filter(gap => retryableCaptureIssues.has(gap.code)).map(gap => gap.sourceId))
      for (const id of selected ?? this.sources.keys()) {
        if (resourceGaps.has(id)) {
          this.sourceSchedule.set(id, deferCaptureRetry(this.sourceSchedule.get(id)))
          this.changed(id)
        } else {
          // Allow an expensive owner to rest for up to one retry window.
          // Never schedule work solely because a cooldown has elapsed.
          const cost = costs.get(id) ?? 0
          if (cost > captureDelay) this.sourceSchedule.set(id, { delay: 0, due: performance.now() + Math.min(cost, maximumRetryDelay) })
          else this.sourceSchedule.delete(id)
        }
      }
      return result
    }
    catch (error) {
      this.failure = issueCode(error)
      this.ownerRetry = retryableCaptureIssues.has(this.failure) ? deferCaptureRetry(this.ownerRetry) : undefined
      for (const id of selected ?? this.sources.keys()) this.dirtySources.add(id)
      this.pending = true
      throw error
    } finally {
      this.capturing = undefined
      this.scheduleCapture()
    }
  }
  private async withOwnerLock<T>(access: 'read' | 'write' | 'retention' | 'signing', action: () => Promise<T>, importSource?: string): Promise<T> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const handle = await open(this.directory + '.owner.lock', 'a+', 0o600)
    try {
      if (!native.tryLock(handle.fd)) throw new AgentMuxError('The original recovery owner is completing maintenance. Inspect or retry the same operation.', 'STORAGE_RECOVERY_BUSY')
      if (access === 'write') {
        this.stagingIssue = null
        try { await this.reclaimAbandonedCaptures(importSource) }
        catch (error) { this.stagingIssue = issueCode(error) }
      }
      return await action()
    } finally { await handle.close() }
  }

  withSigningRecovery<T>(action: () => Promise<T>): Promise<T> {
    return this.withOwnerLock('signing', action)
  }

  async retentionInspect(): Promise<RecoveryRetentionPolicy> {
    return await this.withOwnerLock('read', async () => {
      const saved = await this.readRetentionPolicy()
      // Any retained candidate keeps the earlier window until an explicit preview verifies the archive.
      return saved ?? this.unsavedRetentionPolicy((await this.generationInventoryNames()).names.some(name => name.endsWith('.json')))
    })
  }

  async retentionPreview(input: { ordinaryGenerations: number }): Promise<RecoveryRetentionPlan> {
    return await this.withOwnerLock('read', async () => (await this.previewRetention(input.ordinaryGenerations)).plan)
  }

  async retentionApply(input: { ordinaryGenerations: number; planHash: string }): Promise<RecoveryRetentionResult> {
    return await this.withOwnerLock('retention', async () => {
      const { plan, selection, objects } = await this.previewRetention(input.ordinaryGenerations)
      if (input.planHash !== plan.planHash) throw new AgentMuxError('The original retained generations or references changed. Preview the current retention plan.', 'RECOVERY_RETENTION_PLAN_STALE')
      const policy: RecoveryRetentionPolicy = { ...plan.policy, ordinaryGenerations: input.ordinaryGenerations, configuration: 'confirmed' }
      try {
        if (plan.policy.configuration !== 'confirmed' || plan.policy.ordinaryGenerations !== input.ordinaryGenerations)
          await this.saveRetentionPolicy(policy.ordinaryGenerations, 'confirmed')
        const reclaimed = await this.applyRetentionSelection(selection, objects)
        this.maintenanceIssue = null
        if (this.failure === 'RECOVERY_RETENTION_UNCONFIRMED') this.failure = null
        return { policy, removedGenerationIds: plan.removeGenerations.map(value => value.generationId),
          reclaimedObjectCount: reclaimed.length, reclaimedBytes: reclaimed.reduce((sum, object) => sum + object.bytes, 0) }
      } catch (cause) {
        this.maintenanceIssue = 'RECOVERY_RETENTION_UNCONFIRMED'
        throw retentionUnconfirmed(cause)
      }
    })
  }

  private async previewRetention(ordinaryGenerations: number) {
    if (!isOrdinaryGenerationCount(ordinaryGenerations)) invalid('Enter a positive whole number of ordinary recovery generations.')
    const generations = await this.listGenerations(true)
    const policy = await this.readRetentionPolicy() ?? this.unsavedRetentionPolicy(generations.length > 0)
    const selection = await this.planRetention(generations, ordinaryGenerations, true)
    const objects = await this.unreferencedObjects(selection.referenced)
    const plan: RecoveryRetentionPlan = {
      ordinaryGenerations, policy, removeGenerations: selection.removed, extraRetainedGenerations: selection.extraRetained,
      reclaimableObjectCount: objects.length, reclaimableBytes: objects.reduce((sum, object) => sum + object.bytes, 0),
      planHash: recoveryDigest(JSON.stringify({ namespace: this.namespace, policy, ordinaryGenerations, ...selection.evidence,
        removed: selection.removed, extraRetained: selection.extraRetained, objects }))
    }
    return { plan, selection, objects }
  }

  private unsavedRetentionPolicy(hasHistory: boolean): RecoveryRetentionPolicy {
    return { ordinaryGenerations: hasHistory ? previousOrdinaryGenerations : this.defaultRetention,
      defaultOrdinaryGenerations: this.defaultRetention, configuration: hasHistory ? 'existing' : 'default' }
  }

  private async readRetentionPolicy(): Promise<RecoveryRetentionPolicy | null> {
    const path = join(this.directory, 'retention.json')
    try {
      const bytes = await readProtectedIdentityFile(path, 4096)
      if (bytes === null) return null
      const { schema, namespace, ordinaryGenerations, configuration } = JSON.parse(bytes) as Record<string, unknown>
      if (schema !== 'agentmux.recovery-retention.v1' || namespace !== this.namespace ||
        !isOrdinaryGenerationCount(ordinaryGenerations) || configuration !== 'default' && configuration !== 'confirmed')
        invalid('The original backup retention policy is unreadable.')
      // A previous replacement may be visible after its writer lost the directory ACK.
      await syncFile(path)
      return { ordinaryGenerations, defaultOrdinaryGenerations: this.defaultRetention, configuration }
    } catch (cause) { throw retentionUnconfirmed(cause) }
  }

  private async saveRetentionPolicy(ordinaryGenerations: number, configuration: 'default' | 'confirmed'): Promise<void> {
    await confirmDirectoryAncestry(this.directory)
    await durableWriteFile(join(this.directory, 'retention.json'), JSON.stringify({
      schema: 'agentmux.recovery-retention.v1', namespace: this.namespace, ordinaryGenerations, configuration
    }) + '\n', { mode: 0o600, requireDirectorySync: true })
  }

  private async retentionPolicyAfterPublication(generationId: string, generations?: readonly RecoveryGeneration[]): Promise<RecoveryRetentionPolicy> {
    const saved = await this.readRetentionPolicy()
    if (saved) return saved
    const observed = generations ?? await this.listGenerations(true)
    const policy = this.unsavedRetentionPolicy(observed.some(value => value.generationId !== generationId))
    if (policy.configuration === 'default') {
      try { await this.saveRetentionPolicy(policy.ordinaryGenerations, 'default') }
      catch (cause) { throw retentionUnconfirmed(cause) }
    }
    return policy
  }

  private async captureStagingDirectory(): Promise<string> {
    const directory = join(this.directory, 'pending')
    const root = await lstat(directory).catch(error => { if (absent(error)) return null; throw error })
    if (root && (!root.isDirectory() || (root.mode & 0o077) !== 0))
      throw new AgentMuxError('The recovery staging directory could not be confirmed.', 'RECOVERY_STAGING_UNCONFIRMED')
    return directory
  }

  private async reclaimAbandonedCaptures(importSource?: string): Promise<void> {
    // Capture and import hold this same kernel lock throughout staging.
    // Published recovery and admitted restores read objects or their own prepared paths.
    const staging = await this.captureStagingDirectory()
    const entries = await readdir(staging, { withFileTypes: true }).catch(error => { if (absent(error)) return []; throw error })
    const selected = new Set<string>()
    if (importSource && entries.length) {
      selected.add(relative(staging, importSource).split(sep)[0]!)
      const original = await realpath(importSource).catch(error => { if (absent(error)) return null; throw error })
      if (original) selected.add(relative(await realpath(staging), original).split(sep)[0]!)
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !isObjectId(entry.name) || selected.has(entry.name)) continue
      const path = join(staging, entry.name)
      const attributes = await lstat(path).catch(error => { if (absent(error)) return null; throw error })
      if (attributes?.isDirectory() && (attributes.mode & 0o077) === 0) await this.releaseCaptureStage(path)
    }
  }

  private async releaseCaptureStage(path: string): Promise<void> {
    try { await rm(path, { recursive: true, force: true }) }
    catch (error) { this.stagingIssue ??= issueCode(error) }
  }
  private async requireCaptureSpace(importSource?: string): Promise<void> {
    try { await requireRecoverySpace(this.directory, 0n) }
    catch (error) {
      if (issueCode(error) !== 'RECOVERY_SPACE_UNAVAILABLE') throw error
      try { await this.reclaimUnpublishedObjects(importSource) }
      catch (cleanupError) { this.stagingIssue ??= issueCode(cleanupError) }
      if (!importSource) {
        try { await this.restoreOperations.reclaimAbandonedPreparations() }
        catch (cleanupError) { this.stagingIssue ??= issueCode(cleanupError) }
      }
      await requireRecoverySpace(this.directory, 0n)
    }
  }
  private manifestPath(id: string): string { if (!/^[A-Za-z0-9_-]{1,100}$/u.test(id)) invalid('An exact recovery generation is required.'); return join(this.directory, 'generations', id + '.json') }
  blobPath(hash: string): string { if (!/^[a-f0-9]{64}$/u.test(hash)) invalid('Invalid recovery digest.'); return join(this.directory, 'objects', hash) }
  private async publishObject(path: string): Promise<RecoveryDigest> {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const generation = dataGeneration(file)
      const hashed = await hashOpenFile(file)
      const blob = this.blobPath(hashed.sha256)
      // A collision must be verified independently, even on a clone-capable volume.
      try { await link(path, blob) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        return hashed
      }
      if (generation !== undefined) {
        // The link and unlink change ctime. Only the same held inode with
        // unchanged native data generation can carry its digest across them.
        await unlink(path)
        const linked = await lstat(blob, { bigint: true })
        if (linked.isFile() && linked.size === BigInt(hashed.bytes) &&
            stamp(linked) === stamp(await file.stat({ bigint: true })) && dataGeneration(file) === generation)
          this.objectChecks.set(hashed.sha256, { bytes: hashed.bytes, stamp: stamp(linked) })
      }
      return hashed
    } finally { await file.close() }
  }
  private async verifyObject(member: Pick<RecoveryMember, 'sha256' | 'bytes'>, force = false): Promise<RecoveryObjectCheck> {
    const path = this.blobPath(member.sha256), before = await lstat(path, { bigint: true }), checked = this.objectChecks.get(member.sha256)
    if (!before.isFile() || (before.mode & 0o077n) !== 0n) invalid('A recovery object is not a protected regular file.')
    const observed = stamp(before), unchanged = checked?.stamp === observed && checked.bytes === member.bytes
    if (!force && unchanged) return checked
    const actual = await hashRecoveryFile(path), after = await lstat(path, { bigint: true })
    if (observed !== stamp(after) || actual.sha256 !== member.sha256 || actual.bytes !== member.bytes) invalid('A retained recovery member is corrupt or incomplete.')
    if (unchanged) return checked
    const verified = { stamp: observed, bytes: actual.bytes }
    this.objectChecks.set(member.sha256, verified)
    return verified
  }
  private async captureGeneration(selected: ReadonlySet<string> | undefined, automatic: boolean, costs: Map<string, number>): Promise<RecoveryGeneration> {
    await this.requireCaptureSpace()
    const generationId = mintObjectId(), output = join(await this.captureStagingDirectory(), generationId)
    await mkdir(output, { recursive: true, mode: 0o700 })
    const manifest: RecoveryManifest = { schema: 'agentmux.recovery-generation.v1', generationId, namespace: this.namespace, createdAt: Date.now(), sources: [], gaps: [] }
    for (const [sourceId, code] of this.failedSubscriptions) manifest.gaps.push({ sourceId, code })
    const targets = new Set<string>()
    const acknowledged = new Map<string, RecoveryObjectCheck>()
    const objectDirectory = join(this.directory, 'objects')
    try {
      let previous: RecoveryManifest | undefined
      if (this.latest) {
        try {
          const retained = await this.readManifest(this.latest.generationId, false, new Set())
          if (retained.hash !== this.latest.manifestHash) invalid('The original recovery manifest changed after publication.')
          previous = retained.manifest
        }
        catch (error) { this.maintenanceIssue = issueCode(error) /* The current live owners can still produce a new cut. */ }
      }
      await mkdir(objectDirectory, { recursive: true, mode: 0o700 })
      for (const source of this.sources.values()) {
        const retainedSource = previous?.sources.find(value => value.id === source.id)
        if (selected && !selected.has(source.id) && previous && (retainedSource || this.sourceSchedule.has(source.id))) {
          try {
            if (retainedSource) {
              for (const member of retainedSource.members) await this.verifyObject(member)
              manifest.sources.push(retainedSource)
              for (const member of retainedSource.members) targets.add(member.target)
            }
            manifest.gaps.push(...previous.gaps.filter(gap => gap.sourceId === source.id))
            continue
          } catch (error) { this.maintenanceIssue = issueCode(error) }
        }
        const started = performance.now()
        const sourceOutput = join(output, recoveryDigest(source.id))
        try {
          await requireRecoverySpace(output, 0n)
          await mkdir(sourceOutput, { mode: 0o700 })
          let revision: string
          const members: RecoveryMember[] = []
          const priorMembers = new Map(retainedSource?.members.map(member => [member.id, member]))
          const priorVersion = (member: RecoveryCaptureIdentity, revision: string | undefined) => {
            const prior = priorMembers.get(member.id)
            return revision && prior?.revision === revision && prior.target === member.target && prior.kind === member.kind ? prior : undefined
          }
          try {
            const capture = priorMembers.size && source.captureIncremental ? await source.captureIncremental(sourceOutput, async (member, revision) => {
              const prior = priorVersion(member, revision)
              if (!prior) return
              try {
                await this.verifyObject(prior)
                return { sha256: prior.sha256, bytes: prior.bytes, capturedAt: prior.capturedAt }
              } catch (error) { if (!absent(error)) throw error }
            }, automatic) : await source.capture(sourceOutput, automatic)
            revision = capture.revision
            manifest.gaps.push(...capture.gaps)
            // A single staged image can cover several recovery targets, e.g.
            // the last readable topology when the primary file is absent.
            const staged = new Map<string, RecoveryDigest>()
            for (const member of capture.members) {
              if (!isAbsolute(member.target)) invalid('A recovery source target is not absolute.')
              if (targets.has(member.target)) { manifest.gaps.push({ sourceId: source.id, memberId: member.id, code: 'RECOVERY_OWNER_OVERLAP' }); continue }
              targets.add(member.target)
              const prior = priorVersion(member, member.revision)
              if (!('file' in member)) {
                if (prior?.sha256 !== member.sha256 || prior.bytes !== member.bytes) invalid('A source did not capture or reuse its original member.')
                members.push(member)
                continue
              }
              if (relative(sourceOutput, member.file).startsWith('..') || !isAbsolute(member.file)) invalid('A source export escaped its private snapshot.')
              let hashed = staged.get(member.file)
              if (!hashed) {
                hashed = await this.publishObject(member.file)
                staged.set(member.file, hashed)
              }
              const { file: _file, ...retained } = member
              members.push({ ...retained, ...hashed })
            }
          } finally {
            // The content objects own these bytes now. Release this cut before
            // opening the next source, and verify objects after the link count changes.
            await this.releaseCaptureStage(sourceOutput)
          }
          const sourceObjects = new Map<string, RecoveryObjectCheck>()
          for (const member of members) {
            const checked = await this.verifyObject(member)
            // Valid bytes alone cannot prove that this object version was durably published.
            if (checked.published || acknowledged.get(member.sha256) === checked || sourceObjects.get(member.sha256) === checked) continue
            await syncPath(this.blobPath(member.sha256))
            if (await this.verifyObject(member) !== checked) invalid('A recovery object changed during publication.')
            sourceObjects.set(member.sha256, checked)
          }
          if (sourceObjects.size) {
            await syncPath(objectDirectory)
            for (const [digest, checked] of sourceObjects) acknowledged.set(digest, checked)
          }
          manifest.sources.push(automatic && retainedSource && sameSource(retainedSource, revision, members)
            ? retainedSource : { id: source.id, revision, capturedAt: Date.now(), members })
          costs.set(source.id, performance.now() - started)
        } catch (error) { manifest.gaps.push({ sourceId: source.id, code: issueCode(error) }) }
      }
      // Do not advance time or prune history on a notification alone.
      // A cold inventory entry still needs its original durability receipt.
      const same = automatic && previous && this.latest && !this.maintenanceIssue &&
        previous.sources.length === manifest.sources.length && previous.sources.every((source, i) => source === manifest.sources[i]) &&
        isDeepStrictEqual(previous.gaps, manifest.gaps)
      let verified: RecoveryGeneration
      if (same && this.latest) {
        verified = this.latest
        if (verified.verification !== 'members') {
          const path = this.manifestPath(verified.generationId)
          await syncPath(path)
          await confirmDirectoryAncestry(dirname(path))
          verified = await this.describe(verified.generationId)
          if (verified.manifestHash !== this.latest.manifestHash) invalid('The original recovery manifest changed during confirmation.')
        }
      } else {
        // Every member is durable before this immutable generation becomes discoverable.
        await mkdir(dirname(this.manifestPath(generationId)), { recursive: true, mode: 0o700 })
        await confirmDirectoryAncestry(this.directory)
        await durableWriteFile(this.manifestPath(generationId), JSON.stringify(manifest) + '\n', { mode: 0o600, requireDirectorySync: true })
        verified = await this.describe(generationId)
      }
      for (const [digest, checked] of acknowledged) if (this.objectChecks.get(digest) === checked) checked.published = true
      if (same) return verified
      this.maintenanceIssue = null
      await this.prune(generationId).catch(error => { this.maintenanceIssue = issueCode(error) })
      return verified
    } finally { await this.releaseCaptureStage(output) }
  }
  async readManifest(generationId: string, force = false, selected?: ReadonlySet<string>): Promise<{ manifest: RecoveryManifest; hash: string }> {
    const path = this.manifestPath(generationId), before = await lstat(path, { bigint: true })
    if (!before.isFile() || (before.mode & 0o077n) !== 0n) invalid('The original recovery manifest is not protected.')
    const bytes = await readFile(path, 'utf8'), manifest = JSON.parse(bytes) as RecoveryManifest
    if (stamp(before) !== stamp(await lstat(path, { bigint: true }))) invalid('The original recovery manifest changed during inspection.')
    if (manifest.schema !== 'agentmux.recovery-generation.v1' || manifest.namespace !== this.namespace || manifest.generationId !== generationId || !Array.isArray(manifest.sources) || !Array.isArray(manifest.gaps)) invalid('The recovery generation belongs to another namespace or is unreadable.')
    if (!validRetainedProviderCoverage(manifest)) invalid('The retained Provider coverage does not identify its original cut.')
    const keys = new Set<string>()
    for (const source of manifest.sources) for (const member of source.members) {
      const key = JSON.stringify([source.id, member.id]); if (keys.has(key)) invalid('An original recovery source is ambiguous.'); keys.add(key)
      if (!isAbsolute(member.target) || !['file', 'session-database'].includes(member.kind)) invalid('Invalid recovery member.')
      if (selected === undefined || selected.has(key)) await this.verifyObject(member, force)
    }
    return { manifest, hash: recoveryDigest(bytes) }
  }
  async inspect(generationId: string): Promise<RecoveryGeneration> {
    return await this.describe(generationId, true)
  }
  async restorePreflight(request: RestorePreflight): Promise<RestoreObservation> { return await this.withOwnerLock('write', () => this.restoreOperations.preflight(request)) }
  async restoreApply(operationId: string): Promise<RestoreObservation> { return await this.withOwnerLock('write', () => this.restoreOperations.apply(operationId)) }
  async restoreInspect(operationId: string): Promise<RestoreObservation> { return await this.withOwnerLock('read', () => this.restoreOperations.inspect(operationId)) }
  /** Explicit local-user enrollment of an offline original; never caller-authored record JSON. */
  async importSessionBackup(request: { sourcePath: string; sha256: string }): Promise<RecoveryGeneration> {
    return await this.withOwnerLock('write', async () => {
      const actor = this.sources.get('core.sessions'), target = actor?.ownedPaths?.[0]
      if (!target || !isAbsolute(request.sourcePath) || request.sourcePath === target || !/^[a-f0-9]{64}$/u.test(request.sha256)) invalid('Select an exact offline original Session backup and digest.')
      const attrs = await lstat(request.sourcePath)
      if (!attrs.isFile() || (attrs.mode & 0o077) !== 0) invalid('The imported original must be a protected regular file.')
      for (const suffix of ['-wal', '-journal']) {
        try { if ((await lstat(request.sourcePath + suffix)).size > 0) invalid('The original has a live SQLite companion. Capture through its original owner instead.') } catch (error) { if (!absent(error)) throw error }
      }
      await this.requireCaptureSpace(request.sourcePath)
      const generationId = mintObjectId(), output = join(await this.captureStagingDirectory(), generationId)
      await mkdir(output, { recursive: true, mode: 0o700 })
      try {
        const file = join(output, 'original.sqlite'); await snapshotRecoveryFile(request.sourcePath, file)
        const hashed = await hashRecoveryFile(file)
        if (hashed.sha256 !== request.sha256) invalid('The original source digest changed before admission.')
        const { DatabaseSync } = await import('node:sqlite'), db = new DatabaseSync(file, { readOnly: true })
        let incarnation: string
        try {
          if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') invalid('The original SQLite source is incomplete.')
          incarnation = String(db.prepare('SELECT incarnation FROM identity').get()?.incarnation ?? '')
          if (!incarnation) invalid('The original SQLite source has no retained incarnation.')
        } finally { db.close() }
        const blob = this.blobPath(hashed.sha256); await mkdir(dirname(blob), { recursive: true, mode: 0o700 })
        try { await link(file, blob) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
        await this.verifyObject(hashed, true); await syncFile(blob)
        const manifest: RecoveryManifest = { schema: 'agentmux.recovery-generation.v1', generationId, namespace: this.namespace, createdAt: Date.now(),
          sources: [{ id: 'core.sessions', revision: incarnation, capturedAt: Date.now(), members: [{ id: 'database', target, kind: 'session-database', capturedAt: Date.now(), ...hashed }] }],
          gaps: [{ sourceId: 'core.sessions', code: 'RECOVERY_IMPORTED_ORIGINAL_PARTIAL_COVERAGE' }] }
        await mkdir(dirname(this.manifestPath(generationId)), { recursive: true, mode: 0o700 }); await confirmDirectoryAncestry(this.directory)
        await durableWriteFile(this.manifestPath(generationId), JSON.stringify(manifest) + '\n', { mode: 0o600, requireDirectorySync: true })
        const verified = await this.describe(generationId, true)
        await this.retentionPolicyAfterPublication(generationId).catch(error => { this.maintenanceIssue = issueCode(error) })
        return verified
      } finally { await this.releaseCaptureStage(output) }
    }, request.sourcePath)
  }
  private async describe(generationId: string, force = false, verification: 'members' | 'manifest-only' = 'members'): Promise<RecoveryGeneration> {
    const { manifest, hash } = await this.readManifest(generationId, force, verification === 'manifest-only' ? new Set() : undefined)
    return { generationId, namespace: manifest.namespace, createdAt: manifest.createdAt, memberCount: manifest.sources.reduce((sum, source) => sum + source.members.length, 0), gaps: manifest.gaps, manifestHash: hash,
      verification, ...(force || verification === 'manifest-only' ? { coverage: manifest.sources.flatMap(source => source.members.map(member => ({ sourceId: source.id, memberId: member.id, kind: member.kind }))) } : {}) }
  }
  async list(): Promise<RecoveryGeneration[]> { return (await this.inventory()).generations }
  async inventory(options?: { requireIdle?: true }): Promise<{ generations: RecoveryGeneration[]; complete: boolean }> {
    const read = () => this.scanGenerations(false)
    return await (options?.requireIdle ? this.withOwnerLock('read', read) : read())
  }
  private async generationDirectoryStamp(path: string): Promise<string | null> {
    const directory = await lstat(path, { bigint: true }).catch(error => { if (absent(error)) return null; throw error })
    if (!directory) return null
    if (!directory.isDirectory() || (directory.mode & 0o077n) !== 0n) invalid('The recovery generation directory is not protected.')
    return stamp(directory)
  }
  private async generationInventoryNames() {
    const path = join(this.directory, 'generations')
    const revision = await this.generationDirectoryStamp(path)
    return { path, revision, names: revision === null ? [] : await readdir(path) }
  }
  private async listGenerations(strict: boolean): Promise<RecoveryGeneration[]> {
    return (await this.scanGenerations(strict)).generations
  }
  private async scanGenerations(strict: boolean): Promise<{ generations: RecoveryGeneration[]; complete: boolean }> {
    const { path, revision, names } = await this.generationInventoryNames()
    const generations: RecoveryGeneration[] = []
    let complete = true
    for (const name of names.filter(name => name.endsWith('.json'))) {
      try { generations.push(await this.describe(basename(name, '.json'), false, 'manifest-only')) }
      catch (cause) {
        complete = false
        this.maintenanceIssue = 'RECOVERY_RETAINED_GENERATION_UNAVAILABLE'; this.failure = this.maintenanceIssue
        if (strict) throw Object.assign(new AgentMuxError('A retained generation is unconfirmed. Verified generations remain readable; original evidence was retained.', this.maintenanceIssue), { cause })
      }
    }
    if (revision !== await this.generationDirectoryStamp(path)) {
      if (strict) throw new AgentMuxError('The retained recovery inventory changed during inspection.', 'RECOVERY_INVENTORY_CHANGED')
      complete = false
    }
    return { generations: generations.sort((a, b) => b.createdAt - a.createdAt || b.generationId.localeCompare(a.generationId)), complete }
  }
  private async reclaimUnpublishedObjects(importSource?: string): Promise<void> {
    const generations = join(this.directory, 'generations')
    const directory = await lstat(generations).catch(error => { if (absent(error)) return null; throw error })
    if (directory && (!directory.isDirectory() || (directory.mode & 0o077) !== 0)) invalid('The recovery generation directory is not protected.')
    const names = directory ? await readdir(generations) : []
    const manifests = new Map<string, string>(), referenced = new Set<string>()
    for (const name of names) if (name.endsWith('.json')) {
      const { manifest, hash } = await this.readManifest(basename(name, '.json'), false, new Set())
      manifests.set(manifest.generationId, hash)
      for (const source of manifest.sources) for (const member of source.members) {
        this.blobPath(member.sha256)
        referenced.add(member.sha256)
      }
    }
    for (const { generationId, manifestHash } of await this.restoreOperations.generationReferences()) {
      if (manifests.get(generationId) !== manifestHash) invalid('A retained restore reference could not be confirmed.')
    }
    if (importSource) {
      const original = await realpath(importSource)
      const objects = await realpath(join(this.directory, 'objects')).catch(error => { if (absent(error)) return null; throw error })
      if (dirname(original) === objects) referenced.add(basename(original))
    }
    await this.pruneUnreferencedObjects(await this.unreferencedObjects(referenced), directory ? generations : this.directory)
  }
  private async unreferencedObjects(referenced: ReadonlySet<string>): Promise<RetentionObject[]> {
    const objects = join(this.directory, 'objects')
    const directory = await lstat(objects).catch(error => { if (absent(error)) return null; throw error })
    if (!directory) return []
    if (!directory.isDirectory() || (directory.mode & 0o077) !== 0) invalid('The recovery object directory is not protected.')
    const candidates: RetentionObject[] = []
    for (const sha256 of (await readdir(objects)).sort()) {
      if (!/^[a-f0-9]{64}$/u.test(sha256) || referenced.has(sha256)) continue
      const attributes = await lstat(this.blobPath(sha256))
      if (!attributes.isFile() || (attributes.mode & 0o077) !== 0) continue
      candidates.push({ sha256, bytes: attributes.size })
    }
    return candidates
  }
  private async pruneUnreferencedObjects(reclaim: readonly RetentionObject[], manifestDirectory: string): Promise<void> {
    let removed = false
    for (const { sha256 } of reclaim) {
      // Confirm earlier manifest removals before their objects can disappear.
      if (!removed) await syncPath(manifestDirectory)
      await unlink(this.blobPath(sha256))
      this.objectChecks.delete(sha256)
      removed = true
    }
    if (removed) await syncPath(join(this.directory, 'objects'))
  }
  private async planRetention(generations: readonly RecoveryGeneration[], ordinaryGenerations: number, compactProviderCoverage: boolean): Promise<RetentionSelection> {
    const entries: Array<{ generation: RecoveryGeneration; manifest: RecoveryManifest; hash: string }> = []
    // Repeated references share content, not authority. Validate each
    // manifest and each declared size, but probe a digest only once per plan.
    const checked = new Map<string, number>()
    for (const generation of generations) {
      const entry = await this.readManifest(generation.generationId, false, new Set())
      for (const source of entry.manifest.sources) for (const member of source.members) {
        if (!checked.has(member.sha256)) checked.set(member.sha256, (await this.verifyObject(member)).bytes)
        if (checked.get(member.sha256) !== member.bytes) invalid('Retained references disagree on the original object size.')
      }
      if (entry.hash !== generation.manifestHash) invalid('The original recovery manifest changed during retention planning.')
      entries.push({ generation, ...entry })
    }
    // Coverage gaps cannot evict the last fully covered generation.
    const fullCuts = entries.filter(entry => !entry.manifest.retainedProviderCoverage)
    const ordinary = new Set(fullCuts.slice(0, ordinaryGenerations).map(entry => entry.generation.generationId))
    const retained = new Set(ordinary)
    // An admitted recovery operation pins its immutable evidence across captures
    // and owner restarts, including an operation with an unknown apply reply.
    const manifests = generations.map(({ generationId, manifestHash }) => ({ generationId, manifestHash }))
    const manifestHashes = new Map(manifests.map(value => [value.generationId, value.manifestHash]))
    const restoreReferences = (await this.restoreOperations.generationReferences()).sort((a, b) =>
      a.generationId.localeCompare(b.generationId) || a.manifestHash.localeCompare(b.manifestHash))
    for (const { generationId, manifestHash } of restoreReferences) {
      if (manifestHashes.get(generationId) !== manifestHash) invalid('A retained restore reference could not be confirmed.')
      retained.add(generationId)
    }
    const complete = fullCuts.find(entry => entry.manifest.gaps.length === 0)
    if (complete) retained.add(complete.generation.generationId)
    const session = this.sources.get('core.sessions'), confirm = session?.confirmProviderCoverage
    const { publications, reasonsByGeneration, sourcesByGeneration } = await planRecoveryCoverage(entries, retained, compactProviderCoverage && confirm ? (original, newer, sessionIds) =>
      original.target === session.ownedPaths?.[0] ? confirm(this.blobPath(original.sha256), this.blobPath(newer.sha256), sessionIds) : Promise.resolve(false) : undefined)
    for (const { generationId } of restoreReferences) {
      const reasons = reasonsByGeneration.get(generationId) ?? new Set<RecoveryRetentionReason>()
      reasons.add('restore-operation'); reasonsByGeneration.set(generationId, reasons)
    }
    if (complete) {
      const generationId = complete.generation.generationId
      const reasons = reasonsByGeneration.get(generationId) ?? new Set<RecoveryRetentionReason>()
      reasons.add('latest-complete'); reasonsByGeneration.set(generationId, reasons)
    }
    const referenced = new Set<string>()
    for (const { generation, manifest } of entries) if (retained.has(generation.generationId))
      for (const source of manifest.sources) for (const member of source.members) referenced.add(member.sha256)
    for (const manifest of publications) for (const source of manifest.sources) for (const member of source.members) referenced.add(member.sha256)
    const extraRetained = [...generations.filter(value => retained.has(value.generationId) && !ordinary.has(value.generationId)),
      ...publications.filter(manifest => !manifestHashes.has(manifest.generationId))].map(point => ({ ...retentionPoint(point),
      reasons: [...reasonsByGeneration.get(point.generationId)!].sort(),
      ...(sourcesByGeneration.has(point.generationId) ? { sources: sourcesByGeneration.get(point.generationId)! } : {}),
      ...(!manifestHashes.has(point.generationId) ? { proposed: true as const } : {}) }))
    return { removed: generations.filter(value => !retained.has(value.generationId)).map(retentionPoint), extraRetained,
      referenced, publications, evidence: { manifests, restoreReferences, publications: publications.map(manifest => ({
        generationId: manifest.generationId, manifestHash: recoveryDigest(JSON.stringify(manifest) + '\n') })) } }
  }
  private async applyRetentionSelection(selection: RetentionSelection, objects?: RetentionObject[]): Promise<RetentionObject[]> {
    const manifestDirectory = join(this.directory, 'generations')
    const candidates = objects ?? await this.unreferencedObjects(selection.referenced)
    for (const manifest of selection.publications) {
      const path = this.manifestPath(manifest.generationId), bytes = JSON.stringify(manifest) + '\n', expectedHash = recoveryDigest(bytes)
      const existing = await this.readManifest(manifest.generationId).catch(error => { if (absent(error)) return null; throw error })
      if (!existing) await durableWriteFile(path, bytes, { mode: 0o600, requireDirectorySync: true })
      if ((existing ?? await this.readManifest(manifest.generationId)).hash !== expectedHash) invalid('The retained Provider coverage changed before publication.')
      await syncFile(path)
    }
    for (const point of selection.removed) await unlink(this.manifestPath(point.generationId))
    await this.pruneUnreferencedObjects(candidates, selection.evidence.manifests.length ? manifestDirectory : this.directory)
    if (selection.removed.length && !candidates.length) await syncPath(manifestDirectory)
    return candidates
  }
  private async prune(generationId: string): Promise<void> {
    const generations = await this.listGenerations(true)
    const policy = await this.retentionPolicyAfterPublication(generationId, generations)
    const selection = await this.planRetention(generations, policy.ordinaryGenerations, policy.configuration !== 'existing')
    await this.applyRetentionSelection(selection)
  }
}
