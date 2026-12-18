import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, mkdtemp, open, rename, rm, type FileHandle } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'
import { cloneNativeFile } from './native-file-clone.js'
import type { CaptureCost } from './storage-backup-scheduler.js'
import { dataGeneration, hashOpenFile, invalid, issueCode, requireRecoverySpace, stamp, syncPath, type RecoveryDigest } from './storage-snapshot.js'

type Original = { target: string; revision: string }
type Archive = { path: string; handle: FileHandle; info: BigIntStats; expected: RecoveryDigest; cost: CaptureCost }
type CloneSource = Original & { handle: FileHandle; ino: bigint }
const ATTR_CMN_RETURNED_ATTRS = 0x80000000, ATTR_CMN_FLAGS = 0x40000, FSOPT_ATTR_CMN_EXTENDED = 0x20
const ATTR_CMNEXT_CLONEID = 0x100, ATTR_CMNEXT_EXT_FLAGS = 0x200
const EF_MAY_SHARE_BLOCKS = 1n, EF_SHARES_ALL_BLOCKS = 0x40n, UF_COMPRESSED = 0x20
const readOnly = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
let fgetattrlist: ((fd: number, attributes: Buffer, result: Buffer, size: number, options: number) => number) | undefined

function allocation(file: FileHandle): { kind: 'private' | 'compressed' } | { kind: 'shared'; cloneId: bigint } | undefined {
  if (!fgetattrlist) {
    const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi')
    fgetattrlist = koffi.load('/usr/lib/libSystem.B.dylib').func('int fgetattrlist(int fd, const void *attrs, void *result, size_t size, unsigned long options)')
  }
  const attributes = Buffer.alloc(24), result = Buffer.alloc(44)
  const common = ATTR_CMN_RETURNED_ATTRS + ATTR_CMN_FLAGS, extended = ATTR_CMNEXT_CLONEID | ATTR_CMNEXT_EXT_FLAGS
  attributes.writeUInt16LE(5)
  attributes.writeUInt32LE(common, 4)
  attributes.writeUInt32LE(extended, 20)
  if (fgetattrlist(file.fd, attributes, result, result.length, FSOPT_ATTR_CMN_EXTENDED) !== 0 || result.readUInt32LE(4) !== common) return
  const returned = result.readUInt32LE(20), hasCloneId = returned === extended
  if (!hasCloneId && returned !== ATTR_CMNEXT_EXT_FLAGS) return
  if (result.readUInt32LE(0) !== (hasCloneId ? 44 : 36)) return
  const flags = result.readUInt32LE(24), storage = result.readBigUInt64LE(hasCloneId ? 36 : 28)
  const sharing = storage & (EF_MAY_SHARE_BLOCKS | EF_SHARES_ALL_BLOCKS)
  if (sharing === 0n) {
    if (flags === 0) return { kind: 'private' }
    if (flags === UF_COMPRESSED) return { kind: 'compressed' }
  } else if (hasCloneId && flags === 0 && sharing === (EF_MAY_SHARE_BLOCKS | EF_SHARES_ALL_BLOCKS)) {
    const cloneId = result.readBigUInt64LE(28)
    if (cloneId) return { kind: 'shared', cloneId }
  }
}

function privateFile(info: BigIntStats): boolean {
  return info.isFile() && info.nlink === 1n && (info.mode & 0o7777n) === 0o600n && Number(info.uid) === process.getuid?.()
}

function sharesAllBlocks(file: FileHandle, source: FileHandle): boolean {
  const copy = allocation(file), live = allocation(source)
  return copy?.kind === 'shared' && live?.kind === 'shared' && copy.cloneId === live.cloneId
}

async function publishCandidate(archive: Archive, candidate: string, live?: CloneSource): Promise<boolean> {
  const { path, handle, info, expected } = archive
  const file = await open(candidate, readOnly)
  try {
    let copy = await file.stat({ bigint: true })
    if (!copy.isFile() || copy.nlink !== 1n || copy.dev !== info.dev || copy.ino === info.ino ||
        copy.ino === live?.ino || copy.size !== info.size || copy.uid !== info.uid)
      invalid('The recovery candidate is not an independent copy of the expected length.')
    if (live) {
      if (!sharesAllBlocks(file, live.handle)) return false
      await file.chmod(0o600)
      copy = await file.stat({ bigint: true })
    }
    if (!privateFile(copy)) invalid('The recovery candidate is not protected.')
    if (!live && (allocation(file)?.kind !== 'compressed' || copy.blocks >= info.blocks)) return true
    const digest = await hashOpenFile(file)
    archive.cost.hashedBytes += digest.bytes
    if (digest.bytes !== expected.bytes || digest.sha256 !== expected.sha256)
      invalid('The recovery candidate does not match the verified object.')
    await file.sync()
    await requireRecoverySpace(dirname(candidate), 0n)
    const [current, staged, original] = await Promise.all([
      lstat(path, { bigint: true }), lstat(candidate, { bigint: true }), live && lstat(live.target, { bigint: true })
    ])
    if (!privateFile(current) || !privateFile(staged) || stamp(current) !== stamp(info) || stamp(staged) !== stamp(copy))
      invalid('A recovery object changed during optimization.')
    if (allocation(handle)?.kind !== 'private') return true
    if (live) {
      if (!original || `${stamp(original)}:${dataGeneration(live.handle)}` !== live.revision || !sharesAllBlocks(file, live.handle)) return true
    } else if (allocation(file)?.kind !== 'compressed' || staged.blocks >= current.blocks) return true
    await rename(candidate, path)
    await syncPath(dirname(path))
    await syncPath(dirname(candidate))
    return true
  } finally { await file.close() }
}

async function shareOriginal(archive: Archive, directory: string, original: Original): Promise<boolean | 'unsupported'> {
  if (!isAbsolute(original.target)) return false
  const handle = await open(original.target, readOnly)
  try {
    const before = await handle.stat({ bigint: true })
    if (!before.isFile() || before.size !== archive.info.size) return false
    if (before.dev !== archive.info.dev) return 'unsupported'
    const generation = dataGeneration(handle)
    if (before.ino === archive.info.ino || !generation || `${stamp(before)}:${generation}` !== original.revision) return false
    const cut = await cloneNativeFile(handle, directory, 'object', undefined, { dataOnly: true }).catch(error => {
      if (issueCode(error) === 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE') return 'unsupported' as const
      if (issueCode(error) === 'AGENT_SESSION_HISTORY_BUSY') return false as const
      throw error
    })
    if (cut === 'unsupported' || !cut) return cut
    if (`${stamp(cut.origin)}:${cut.dataGeneration}` !== original.revision) return false
    return await publishCandidate(archive, join(directory, 'object'), { ...original, handle, ino: cut.origin.ino })
  } finally { await handle.close() }
}

export async function compressRecoveryObject(path: string, stage: string,
  expected: RecoveryDigest & { stamp: string }, original: Original | undefined, cost: CaptureCost): Promise<boolean> {
  if (process.platform !== 'darwin' || !isAbsolute(path) || !isAbsolute(stage)) return false
  const info = await lstat(path, { bigint: true })
  if (!privateFile(info) || stamp(info) !== expected.stamp || info.size !== BigInt(expected.bytes)) return false
  const handle = await open(path, readOnly)
  try {
    if (stamp(await handle.stat({ bigint: true })) !== expected.stamp || allocation(handle)?.kind !== 'private') return false
    const parent = await lstat(stage, { bigint: true })
    if (!parent.isDirectory() || parent.dev !== info.dev || (parent.mode & 0o7777n) !== 0o700n ||
        Number(parent.uid) !== process.getuid?.()) return false
    await requireRecoverySpace(stage, original ? 0n : info.size)
    const directory = await mkdtemp(join(stage, 'compression-'))
    try {
      const archive = { path, handle, info, expected, cost }
      if (original) {
        const shared = await shareOriginal(archive, directory, original)
        if (shared !== 'unsupported') return shared
        await requireRecoverySpace(directory, info.size)
      }
      const candidate = join(directory, 'object')
      const timeout = 60_000 + Math.ceil(expected.bytes / (4 * 1024 * 1024)) * 1000
      const child = spawn('/usr/bin/nice', ['-n', '10', '/usr/bin/ditto', '--hfsCompression', '--norsrc', '--noacl',
        '--noextattr', '--noqtn', path, candidate], { cwd: directory, stdio: 'ignore', timeout, killSignal: 'SIGKILL',
        env: { PATH: '/usr/bin:/bin', TMPDIR: directory } })
      const [code] = await once(child, 'close')
      if (code !== 0) invalid('The system could not create a compressed recovery candidate.')
      return await publishCandidate(archive, candidate)
    } finally { await rm(directory, { recursive: true, force: true }) }
  } finally { await handle.close() }
}
