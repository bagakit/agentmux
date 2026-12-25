import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { constants, lstatSync, statSync, statfsSync, watch, type BigIntStats, type FSWatcher } from 'node:fs'
import { chmod, copyFile, link, lstat, mkdir, open, readdir, rm, statfs } from 'node:fs/promises'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path'
import { AgentMuxError } from './errors.js'
import { backgroundWriteReserveBytes } from './background-resource-pressure.js'
import { mintObjectId } from './object-id.js'
import { cloneNativeFile, nativeDataGeneration } from './native-file-clone.js'

export const sessionSource = 'core.sessions'
export const providerSource = 'provider.native'
export const pendingCapture = 'RECOVERY_CAPTURE_PENDING'

export type RecoveryGap = { sourceId: string; memberId?: string; code: string }
/** Re-arm missing watches in place. Only a fulfilled retry confirms the entire subscription. */
export type RecoverySubscription = (() => void) & { retry?: () => Promise<void> }
export type RecoverySourceMember = { id: string; file: string; target: string; kind: 'file' | 'session-database'; capturedAt: number; revision?: string }
export type RecoveryRestoreMember = RecoverySourceMember & { sha256: string; operationId: string; originalSHA256?: string }
export type RecoveryCaptureIdentity = Pick<RecoverySourceMember, 'id' | 'target' | 'kind'>
type RecoveryFileReuse = (member: RecoveryCaptureIdentity, revision: string) => Promise<Pick<RecoveryMember, 'sha256' | 'bytes' | 'capturedAt'> | undefined>
export type RecoveryCaptureMember = RecoverySourceMember | RecoveryMember
export type ProviderBindingEvidence<T = string> = { database?: T; bindingDigests?: Record<string, string> }
type RecoverySourceCapture<Member = RecoverySourceMember> = {
  revision: string; members: Member[]; gaps: RecoveryGap[]; bindingDigests?: Record<string, string>
  /** The cut is valid. Recheck later changes even if the subscription missed them. */
  recapture?: boolean
}
/** Private composition port. Neither source paths nor bytes are accepted as an RPC snapshot. */
export type RecoverySource = {
  id: string
  /** All members of this source form one independently restorable cut. Opt in at the owner only. */
  readonly independentCoverage?: true
  /** Exact owner roots for composition; never a public registration or restore grant. */
  readonly ownedPaths?: readonly string[]
  capture(directory: string, automatic?: boolean): Promise<RecoverySourceCapture>
  captureIncremental?(directory: string, reuseFile: RecoveryFileReuse, automatic?: boolean): Promise<RecoverySourceCapture<RecoveryCaptureMember>>
  /** Missing files prepare together by default. Each owner can identify independent
   * groups, in application order. A group cannot reject a different group. */
  restoreGroup?(memberId: string): number
  prepareRestore?(members: RecoveryRestoreMember[], directory: string, context?: RecoveryRestoreContext): Promise<RecoveryPreparation>
  /** Restoring this owner's controls invalidates pre-cut business eligibility, never healthy Runs. */
  readonly requiresInputCut?: boolean
  restoreMissing?(member: RecoveryRestoreMember): Promise<'restored' | 'same' | 'conflict'>
  previewInput?(file: string, selector: RecoveryInputSelector): Promise<{ baselineHash: string; resultHash: string }>
  restoreInput?(file: string, selector: RecoveryInputSelector, baselineHash: string, resultHash: string): Promise<void>
  /** The original Session Store confirms Provider reading identity across committed cuts. */
  confirmProviderCoverage?(original: ProviderBindingEvidence, retainedDatabase: string, sessionIds: readonly string[]): Promise<boolean>
  subscribe?(changed: () => void, unavailable?: (issue: RecoveryGap) => void): RecoverySubscription
}
export type RecoveryRestoreContext = { original(memberId: string): Promise<RecoveryRestoreMember | null>; inputCutSourceSHA256: string }
export type RecoveryInputCuts = { admit(input: { operationId: string; sourceSHA256: string }): Promise<
  { state: 'admitted'; inputEpoch: string } | { state: 'unavailable'; selectors: Array<{ agentSessionId?: string; reason: string }> }> }
export type RecoveryInputSelector = { agentSessionId: string; runId: string; submissionId: string }
export type RecoveryPreparation = { state: 'prepared'; members: RecoveryRestoreMember[]; metadata?: Record<string, string | number | boolean> } |
  { state: 'unavailable'; selectors: Array<{ memberId?: string; agentSessionId?: string; reason: string }> }
export type RecoveryMember = Omit<RecoverySourceMember, 'file'> & { sha256: string; bytes: number }

export const recoveryDigest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
export const issueCode = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException)?.code
  return typeof code === 'string' && /^[A-Z_0-9-]{1,100}$/u.test(code) ? code : 'RECOVERY_SOURCE_UNAVAILABLE'
}
export function invalid(message: string): never { throw new AgentMuxError(message, 'STORAGE_RECOVERY_INVALID') }
export type RecoveryDigest = { sha256: string; bytes: number }
// Scope scheduling to the capture, including its nested source and retention checks.
// Concurrent inspections and restores must never inherit another request's priority.
export const automaticCapture: {
  run<T>(automatic: boolean, work: () => T): T
  getStore(): boolean | undefined
} = new AsyncLocalStorage<boolean>()
async function recoveryCheck(input: string | number): Promise<true | RecoveryDigest> {
  const entry = new URL('./storage-recovery-check-worker' + extname(import.meta.filename), import.meta.url)
  const worker = new Worker(entry, { workerData: { input, automatic: automaticCapture.getStore() === true }, execArgv: [] })
  let result: true | RecoveryDigest | undefined
  worker.once('message', value => { result = value })
  const [code] = await once(worker, 'exit')
  if (code !== 0 || !result) invalid('The recovery check ended without confirmation.')
  return result
}

// Keep the public declaration graph independent of Node's ambient types.
type RecoveryFileReader = {
  readonly fd: number
  stat(): Promise<{ size: number }>
  createReadStream(options: { autoClose: false }): AsyncIterable<Uint8Array>
}
export async function hashOpenFile(file: RecoveryFileReader): Promise<RecoveryDigest> {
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

export function dataGeneration(file: Pick<RecoveryFileReader, 'fd'>): number | undefined {
  try { return nativeDataGeneration(file) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE') throw error
  }
}
type RecoveryFileAttributes = { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }
export const stamp = (value: RecoveryFileAttributes) =>
  [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs].join(':')
export const revisionWithGeneration = (version: string, generation: number | undefined): string | undefined =>
  generation ? `${version}:${generation}` : undefined
export async function syncPath(path: string): Promise<void> {
  const handle = await open(path, 'r')
  try { await handle.sync() } finally { await handle.close() }
}
export async function syncFile(path: string): Promise<void> {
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
    return revisionWithGeneration(original, cloned?.dataGeneration) ?? original
  } catch (error) {
    await rm(destination, { force: true })
    throw error
  }
}

export function recoveryReserve(): bigint {
  return automaticCapture.getStore() ? backgroundWriteReserveBytes : 64n * 1024n * 1024n
}

function requireRecoveryHeadroom(volume: { bavail: bigint; bsize: bigint }, bytes: bigint, reserve = recoveryReserve()): void {
  // Maintenance yields its own capture before consuming ordinary write headroom.
  // It never gates the original Store, input or healthy Runtime.
  if (volume.bavail * volume.bsize - bytes < reserve) throw new AgentMuxError('Recovery capture has insufficient write headroom. Original work remains available.', 'RECOVERY_SPACE_UNAVAILABLE')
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
  // quick_check may take minutes on a large clone. Yield this candidate
  // before hashing or publishing it if foreground work used the reserve.
  await requireRecoverySpace(dirname(file), 0n)
}

/** The original live SQLite connection, never a file name or a reopened snapshot. */
type RecoverySqliteSource = {
  readonly isOpen: boolean
  prepare(sql: string): { get(): Record<string, unknown> | undefined }
}

/** Only a DELETE-mode main file proven to match a committed read may be cloned.
 * The owner serializes raw close(2) with its writers to preserve POSIX record locks. */
export async function cloneRecoverySqlite(db: RecoverySqliteSource & { exec(sql: string): void }, path: string,
  original: { dev: bigint; ino: bigint }, destination: string, betweenWrites: (action: () => Promise<void>) => Promise<void>): Promise<boolean> {
  if (process.platform !== 'darwin') return false
  await requireRecoverySpace(dirname(destination), 0n)
  const source = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const held = await source.stat({ bigint: true })
    const sameSource = () => {
      const current = lstatSync(path, { bigint: true })
      if (!current.isFile() || current.dev !== original.dev || current.ino !== original.ino ||
          held.dev !== original.dev || held.ino !== original.ino)
        throw new AgentMuxError('The original SQLite file was replaced during capture.', 'RECOVERY_SOURCE_CHANGED')
    }
    sameSource()
    // fclonefileat preserves mode. A read-only cut cannot split its extents
    // on the private O_RDWR descriptor, but online backup still works.
    if (held.nlink !== 1n || (held.mode & 0o200n) === 0n || dataGeneration(source) === undefined) return false
    let generation: number | undefined
    // Establish and release the read synchronously. Never hold it across the
    // asynchronous clone, extent separation, verification or publication.
    db.exec('BEGIN')
    try {
      db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()
      if (db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete' ||
          ['-journal', '-wal', '-shm'].some(suffix => lstatSync(path + suffix, { throwIfNoEntry: false }))) return false
      generation = dataGeneration(source)
    } catch (error) {
      if (issueCode(error) === 'ERR_SQLITE_ERROR') return false
      throw error
    } finally { db.exec('ROLLBACK') }
    if (generation === undefined) return false
    try {
      const cut = await cloneNativeFile(source, dirname(destination), basename(destination), undefined, {
        dataOnly: true, isolateSourceWrites: settled => { void betweenWrites(() => settled) }
      })
      if (cut.dataGeneration !== generation) {
        await rm(destination)
        return false
      }
    } catch (error) {
      if (['AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE', 'AGENT_SESSION_HISTORY_BUSY'].includes(issueCode(error))) return false
      throw error
    }
    sameSource()
  } finally { await betweenWrites(() => source.close()) }
  await chmod(destination, 0o600)
  await requireRecoverySpace(dirname(destination), 0n)
  await syncFile(destination)
  return true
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
    // Bind the same reserve to native progress callbacks and the final check.
    const reserve = recoveryReserve()
    requireRecoveryHeadroom(initial, bytes, reserve)
    // Reserve room for another interval of concurrent writes on this
    // volume. Subtract our allocated blocks, not the logical SQLite length.
    const initialFree = initial.bavail * initial.bsize
    const checkVolume = (total: bigint) => {
      const allocated = statSync(destination, { bigint: true }).blocks * 512n
      const volume = statfsSync(directory, { bigint: true })
      const consumed = initialFree - volume.bavail * volume.bsize - allocated
      const remaining = total > allocated ? total - allocated : 0n
      requireRecoveryHeadroom(volume, remaining + (consumed > 0n ? consumed : 0n), reserve)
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
    // Each callback performs two synchronous volume probes. Bound the
    // unchecked interval in bytes regardless of the database page size.
    const rate = Math.floor(1024 * 1024 / Number(pageSize))
    await backup(db, destination, { rate, progress({ totalPages, remainingPages }) {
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

export function recoveryFileRevision(path: string): Promise<string | undefined> {
  return observeRecoveryFileRevision(path)
}

/** Match the file that was parsed, even if its name was temporarily rebound. */
export async function observeRecoveryFileRevision(path: string, held?: { attributes: RecoveryFileAttributes; generation: number | undefined }): Promise<string | undefined> {
  const attributes = await lstat(path, { bigint: true })
  if (!attributes.isFile()) invalid('The original recovery member is not a regular file.')
  const original = stamp(attributes)
  if (held && original !== stamp(held.attributes)) return
  if (process.platform !== 'darwin') return original
  if (held) return revisionWithGeneration(original, held.generation)
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const generation = dataGeneration(file)
    if (stamp(await file.stat({ bigint: true })) !== original || stamp(await lstat(path, { bigint: true })) !== original) return undefined
    return revisionWithGeneration(original, generation)
  } finally { await file.close() }
}

// Only a standalone database can be identified by the physical main file.
// Keep this namespace disjoint from raw file revisions and Provider protocols.
async function standaloneDatabaseRevision(path: string): Promise<string | undefined> {
  try {
    const revision = await recoveryFileRevision(path)
    for (const suffix of ['-wal', '-journal']) {
      try { await lstat(path + suffix); return undefined }
      catch (error) { if (!absent(error)) return undefined }
    }
    return revision && 'sqlite:' + revision
  } catch { return undefined }
}

// A capture time is not a content revision. For an online cut without a
// reusable version, the publisher still compares the full member digest.
export function directoryRevision(members: readonly RecoveryCaptureMember[]): string {
  return recoveryDigest(JSON.stringify(members.map(member => [member.id, member.revision])))
}

/** Capture the original file through its owner, reusing confirmed regular-file versions only. */
export function captureRecoveryFile(member: RecoveryCaptureIdentity, file: string, format: 'file' | 'sqlite' | 'detect',
  reuse?: RecoveryFileReuse, automatic = false): Promise<RecoveryCaptureMember> {
  return captureObservedRecoveryFile(member, file, format, reuse, automatic)
}

export async function captureObservedRecoveryFile(member: RecoveryCaptureIdentity, file: string, format: 'file' | 'sqlite' | 'detect',
  reuse?: RecoveryFileReuse, automatic = false, observedVersion?: string): Promise<RecoveryCaptureMember> {
  if (reuse && format !== 'sqlite') {
    // The metadata reader can supply the first probe. Still check the original after object verification.
    const revision = observedVersion ?? await recoveryFileRevision(member.target)
    const retained = revision === undefined ? undefined : await reuse(member, revision)
    if (retained && revision !== undefined) {
      if (await recoveryFileRevision(member.target) !== revision)
        throw new AgentMuxError('This original source changed during capture. Retry its exact owner.', 'RECOVERY_SOURCE_CHANGED')
      return { ...member, ...retained, revision }
    }
  }
  if (format === 'sqlite' || format === 'detect' && await isSqliteFile(member.target)) {
    const before = format === 'detect' ? await standaloneDatabaseRevision(member.target) : undefined
    if (automatic && before && reuse) {
      const retained = await reuse(member, before)
      if (retained && await standaloneDatabaseRevision(member.target) === before)
        return { ...member, ...retained, revision: before }
    }
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await snapshotRecoverySqlite(member.target, file)
    const stable = before && await standaloneDatabaseRevision(member.target) === before
    return { ...member, file, capturedAt: Date.now(), ...(stable ? { revision: before } : {}) }
  }
  const revision = await snapshotRecoveryFile(member.target, file)
  return { ...member, file, revision, capturedAt: Date.now() }
}

/** A regular export owns staged files. The local backup owner can also reuse its confirmed objects. */
export function recoverySourceCapture(capture: (output: string, reuseFile?: RecoveryFileReuse, automatic?: boolean) => Promise<RecoverySourceCapture<RecoveryCaptureMember>>):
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
    ...recoverySourceCapture(async (output, reuseFile, automatic) => {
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
            members.push(await captureRecoveryFile({ id: memberId, target: path, kind: 'file' }, file, 'detect', reuseFile, automatic))
          }
          catch (error) { gaps.push({ sourceId: id, memberId, code: issueCode(error) }) }
        } else gaps.push({ sourceId: id, memberId: relative(directory, path), code: 'RECOVERY_NON_FILE_UNSUPPORTED' })
      }
      try { await visit(directory) } catch (error) { gaps.push({ sourceId: id, code: issueCode(error) }) }
      return { revision: directoryRevision(members), members, gaps }
    }),
    ...(options.restoreInertFiles ? { async restoreMissing(member: RecoveryRestoreMember) {
      if (!isAbsolute(member.target) || relative(directory, member.target).startsWith('..') || options.exclude?.(member.target)) invalid('The recovery target is outside its original owner.')
      // A validated retained manifest is the original enrollment. No arbitrary RPC path enters here.
      return await restoreMissingRecoveryFile(member.file, member.target, member.sha256)
    } } : {}),
    subscribe(changed, unavailable) {
      return watchRecoveryPaths(id, options.watchPaths ?? [directory], changed, unavailable, options)
    }
  }
}

export function watchRecoveryPaths(id: string, roots: readonly string[], changed: () => void,
  unavailable?: (issue: RecoveryGap) => void, options: { exclude?: (path: string) => boolean; recursive?: boolean } = {}): RecoverySubscription {
  const watchers = new Map<string, FSWatcher>(); let active = true
  const failed = (error: unknown) => {
    if (active) {
      if (unavailable) unavailable({ sourceId: id, code: issueCode(error) })
      else changed()
    }
  }
  const observe = async (selected: string): Promise<boolean> => {
    let attributes; try { attributes = await lstat(selected) } catch (error) { if (!absent(error)) throw error }
    const parent = dirname(selected), watched = attributes?.isDirectory() ? selected : parent, recursive = options.recursive ?? attributes?.isDirectory() ?? false
    const key = watched + ':' + recursive
    if (!active || watchers.has(key)) return false
    const watcher = watch(watched, { recursive }, (_event, name) => {
      if (!active || !name) return
      const path = join(watched, String(name))
      // A missing owner borrows its parent watcher. Sibling activity
      // (including recovery's own lock) cannot dirty that owner.
      if (roots.some(root => path === root || path.startsWith(root + sep)) && !options.exclude?.(path)) {
        changed()
        for (const root of roots) if (path === root) void observe(root).catch(failed)
      }
    })
    watchers.set(key, watcher)
    watcher.on('error', error => {
      if (watchers.get(key) === watcher) {
        watchers.delete(key)
        watcher.close()
        failed(error)
      }
    })
    return true
  }
  for (const root of roots) void observe(root).catch(failed)
  const retry = async () => {
    // Settle the entire watch set in root order, independent of I/O completion order.
    const results = await Promise.allSettled(roots.map(observe))
    const failure = results.find(result => result.status === 'rejected')
    if (failure) {
      // One root can recover while another still reports the same failure.
      if (active && results.some(result => result.status === 'fulfilled' && result.value)) changed()
      throw failure.reason
    }
  }
  return Object.assign(() => { active = false; for (const watcher of watchers.values()) watcher.close(); watchers.clear() }, { retry })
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
