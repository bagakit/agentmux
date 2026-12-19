import { spawn } from 'node:child_process'
import { constants, lstatSync, type BigIntStats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { directoryRenameAt, directoryUnlinkAt, openDirectoryWriteParent, syncDirectoryWriteParent, type DirectoryWriteParent } from './directory-write.js'
import { AgentMuxError } from './errors.js'
import { canCloneDarwinData, cloneNativeFile, nativeFileAllocation, openDarwinFileAt, sharesFirstDarwinBlock, statDarwinFileAt } from './native-file-clone.js'
import { mintObjectId } from './object-id.js'
import type { CaptureCost } from './storage-backup-scheduler.js'
import { absent, dataGeneration, hashOpenFile, invalid, issueCode, requireRecoverySpace, revisionWithGeneration, stamp, type RecoveryDigest } from './storage-snapshot.js'

export type NativeOriginal = { target: string; revision: string }
type LongerArchive = { path: string; bytes: number }
type CloneSource = NativeOriginal & { handle: FileHandle; ino: bigint; size: bigint }
const readOnly = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
const odcSizeDigits = 11
export const archiveSizeLimit = 8 ** odcSizeDigits
const octal = (value: number, width = 6) => value.toString(8).padStart(width, '0')

function odcHeader(name: string, bytes: number): Buffer {
  const fields = [0, 1, 0o100600, 0, 0, 1, 0].map(value => octal(value)).join('')
  return Buffer.from(`070707${fields}${octal(0, 11)}${octal(name.length + 1)}${octal(bytes, odcSizeDigits)}${name}\0`)
}

async function* singleFileArchive(file: FileHandle, name: string, bytes: number, stage: string, cost: CaptureCost) {
  yield odcHeader(name, bytes)
  let remaining = bytes
  for await (const chunk of file.createReadStream({ start: 0, end: bytes - 1, autoClose: false, highWaterMark: 1024 * 1024 })) {
    remaining -= chunk.length
    cost.archiveReadBytes = (cost.archiveReadBytes ?? 0) + chunk.length
    yield chunk
    await requireRecoverySpace(stage, BigInt(remaining))
  }
  if (remaining) invalid('The retained object changed while being compressed.')
  yield odcHeader('TRAILER!!!', 0)
}

async function compress(file: FileHandle, stage: DirectoryWriteParent, name: string, bytes: number, cost: CaptureCost, signal: AbortSignal): Promise<void> {
  await requireRecoverySpace(stage.realpath, BigInt(bytes))
  signal.throwIfAborted()
  const current = lstatSync(stage.realpath, { bigint: true })
  if (String(current.dev) !== stage.identity.dev || String(current.ino) !== stage.identity.ino)
    invalid('The private compression directory changed before launch.')
  const timeout = 60_000 + Math.ceil(bytes / (4 * 1024 * 1024)) * 1000
  const child = spawn('/usr/bin/nice', ['-n', '10', '/usr/bin/ditto', '-x', '--hfsCompression', '--norsrc', '--noacl',
    '--noextattr', '--noqtn', '-', '.'], { cwd: stage.realpath, stdio: ['pipe', 'ignore', 'ignore'], signal, timeout,
    killSignal: 'SIGKILL', env: { PATH: '/usr/bin:/bin', TMPDIR: '.' } })
  let failure: unknown
  let code: number | null
  const closed = new Promise<number | null>(resolve => {
    child.on('error', error => { failure ??= error })
    child.once('close', resolve)
  })
  try {
    await pipeline(singleFileArchive(file, name, bytes, stage.realpath, cost), child.stdin, { signal })
  } catch (error) {
    failure ??= error
    if (!child.killed) child.kill('SIGKILL')
  } finally { code = await closed }
  signal.throwIfAborted()
  if (failure) throw failure
  if (code !== 0) invalid('The system could not create a compressed recovery candidate.')
}

function protectedObject(info: BigIntStats): boolean {
  return info.isFile() && info.nlink === 1n && (info.mode & 0o7777n) === 0o600n && Number(info.uid) === process.getuid?.()
}

export async function isPrivateRecoveryArchive(path: string, bytes: number, prefix: boolean): Promise<boolean> {
  const file = await open(path, readOnly)
  try {
    const info = await file.stat({ bigint: true })
    return protectedObject(info) && info.size === BigInt(bytes) && info.blocks > 0n &&
      (!prefix || info.blocks * 512n >= info.size) && nativeFileAllocation(file)?.kind === 'private'
  } finally { await file.close() }
}

async function privateDirectory(path: string, device: bigint): Promise<DirectoryWriteParent> {
  const info = await lstat(path, { bigint: true })
  if (!info.isDirectory() || info.dev !== device || (info.mode & 0o7777n) !== 0o700n || Number(info.uid) !== process.getuid?.())
    invalid('The recovery directory is not private and on the original volume.')
  return openDirectoryWriteParent(path, { dev: String(info.dev), ino: String(info.ino), realpath: await realpath(path) })
}

function sharesAllBlocks(file: FileHandle, source: FileHandle): boolean {
  const copy = nativeFileAllocation(file), live = nativeFileAllocation(source)
  return copy?.kind === 'shared' && live?.kind === 'shared' && copy.cloneId === live.cloneId
}

async function cloneOriginal(original: NativeOriginal | LongerArchive, info: BigIntStats, stage: DirectoryWriteParent, name: string,
  signal: AbortSignal, resources: AsyncDisposableStack): Promise<CloneSource | 'retry' | undefined> {
  const target = 'path' in original ? original.path : original.target
  const handle = resources.use(await open(target, readOnly).catch(error => {
    if (!absent(error) && issueCode(error) !== 'ELOOP') throw error
    return undefined
  }))
  if (!handle) return 'retry'
  const before = await handle.stat({ bigint: true })
  if (!before.isFile()) return 'retry'
  const revision = revisionWithGeneration(stamp(before), dataGeneration(handle))
  if (!revision) return 'retry'
  if ('path' in original) {
    if (!protectedObject(before) || before.size !== BigInt(original.bytes) || before.size <= info.size) return 'retry'
  } else if (before.size !== info.size || revision !== original.revision) return 'retry'
  if (before.dev !== info.dev) return
  if (before.ino === info.ino) return 'retry'
  if (!canCloneDarwinData(handle)) return
  await requireRecoverySpace(stage.realpath, 0n)
  const cut = await cloneNativeFile(handle, stage.realpath, name, signal, { dataOnly: true, parent: stage }).catch(error => {
    if (issueCode(error) !== 'AGENT_SESSION_HISTORY_BUSY' &&
        !('path' in original && issueCode(error) === 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')) throw error
  })
  if (!cut || revisionWithGeneration(stamp(cut.origin), cut.dataGeneration) !== revision) return 'retry'
  return { target, revision, handle, ino: before.ino, size: before.size }
}

export async function compactRecoveryObject(path: string, stage: string, expected: RecoveryDigest & { stamp: string },
  original: NativeOriginal | undefined, cost: CaptureCost, signal: AbortSignal, longer?: LongerArchive,
  noCompressionGain = false): Promise<'skip' | 'retry' | 'prefix-miss' | 'no-gain' | 'compressed' | { stamp: string; compressed: boolean }> {
  signal.throwIfAborted()
  if (process.platform !== 'darwin') return 'skip'
  let replaced = false
  try {
    await using resources = new AsyncDisposableStack()
    const info = await lstat(path, { bigint: true })
    if (!protectedObject(info) || stamp(info) !== expected.stamp || info.size !== BigInt(expected.bytes)) return 'retry'
    const archive = resources.use(await open(path, readOnly))
    if (stamp(await archive.stat({ bigint: true })) !== expected.stamp) return 'retry'
    const allocation = nativeFileAllocation(archive)
    if (!allocation) return 'retry'
    if (allocation.kind === 'compressed') return 'compressed'
    if (allocation.kind !== 'private' || !info.blocks) return 'skip'
    if (longer && info.blocks * 512n < info.size) return 'skip'
    const staging = resources.adopt(await privateDirectory(stage, info.dev), parent => parent.handle.close())
    const name = mintObjectId()
    resources.defer(() => {
      if (replaced) return
      try { directoryUnlinkAt(staging, name) } catch (error) { if (!absent(error)) throw error }
    })
    const source = original ?? longer
    const live = source && await cloneOriginal(source, info, staging, name, signal, resources)
    if (live === 'retry') return 'retry'
    if (!live) {
      if (noCompressionGain) return 'no-gain'
      if (!expected.bytes || expected.bytes >= archiveSizeLimit) return 'skip'
      await compress(archive, staging, name, expected.bytes, cost, signal)
    }
    signal.throwIfAborted()
    const prefix = !!live && live.size > info.size
    const file = resources.use(await openDarwinFileAt(staging, name, prefix))
    let copy = await file.stat({ bigint: true })
    if (!copy.isFile() || copy.nlink !== 1n || copy.dev !== info.dev || copy.ino === info.ino ||
        copy.ino === live?.ino || copy.size !== (live?.size ?? info.size) || copy.uid !== info.uid)
      invalid('The recovery candidate is not an independent copy of the expected length.')
    if (live) {
      if (!sharesAllBlocks(file, live.handle)) return 'retry'
      // Truncate only a private, independent clone. APFS can split the tail
      // block and change the clone ID here. The complete digest below, not
      // size or a sample of extents, decides whether this really was an append.
      if (prefix) {
        if (!protectedObject(copy)) return 'retry'
        await file.truncate(expected.bytes)
      } else await file.chmod(0o600)
      copy = await file.stat({ bigint: true })
    }
    if (!protectedObject(copy)) invalid('The recovery candidate is not protected.')
    if (!live) {
      const storage = nativeFileAllocation(file)
      if (!storage) return 'retry'
      if (storage.kind !== 'compressed' || copy.blocks >= info.blocks) return 'no-gain'
    }
    const generation = dataGeneration(file)
    if (!generation) return 'retry'
    signal.throwIfAborted()
    const digest = await hashOpenFile(file)
    cost.hashedBytes += digest.bytes
    if (digest.bytes !== expected.bytes || digest.sha256 !== expected.sha256) {
      if (prefix) return 'prefix-miss'
      invalid('The recovery candidate does not match the verified object.')
    }
    signal.throwIfAborted()
    await file.sync()
    const objects = resources.adopt(await privateDirectory(dirname(path), info.dev), parent => parent.handle.close())
    await requireRecoverySpace(staging.realpath, 0n)
    if (live) {
      const current = await lstat(live.target, { bigint: true }).catch(error => { if (!absent(error)) throw error })
      if (!current || revisionWithGeneration(stamp(current), dataGeneration(live.handle)) !== live.revision ||
          (!prefix && !sharesAllBlocks(file, live.handle))) return 'retry'
    } else if (nativeFileAllocation(file)?.kind !== 'compressed') return 'retry'
    if (nativeFileAllocation(archive)?.kind !== 'private' || dataGeneration(file) !== generation) return 'retry'
    signal.throwIfAborted()
    const current = statDarwinFileAt(objects, basename(path)), staged = statDarwinFileAt(staging, name)
    if (!protectedObject(current) || !protectedObject(staged) || stamp(current) !== expected.stamp ||
        stamp(staged) !== stamp(copy) || (!live && staged.blocks >= current.blocks))
      invalid('A recovery object changed during optimization.')
    // No more allocated bytes than the private old object, with at least
    // one full data block still shared after truncating and syncing the tail.
    if (prefix && live && (staged.blocks > current.blocks || !sharesFirstDarwinBlock(file, live.handle))) return 'skip'
    directoryRenameAt(staging, name, basename(path), objects)
    replaced = true
    await syncDirectoryWriteParent(objects)
    await syncDirectoryWriteParent(staging)
    const published = await lstat(path, { bigint: true })
    if (!protectedObject(published) || stamp(await file.stat({ bigint: true })) !== stamp(published) || dataGeneration(file) !== generation)
      invalid('The published recovery object changed during confirmation.')
    return { stamp: stamp(published), compressed: !live }
  } catch (cause) {
    if (!replaced) throw cause
    throw Object.assign(new AgentMuxError('The replacement is visible but its durable version needs verification.', 'RECOVERY_COMPACTION_UNCONFIRMED'), { cause })
  }
}
