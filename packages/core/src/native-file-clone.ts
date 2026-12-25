import { closeSync, constants, fstatSync, type BigIntStats } from 'node:fs'
import { copyFile, open, rm, type FileHandle } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join } from 'node:path'
import { directoryOpenAt, directoryUnlinkAt, type DirectoryWriteParent } from './directory-write.js'
import { AgentMuxError } from './errors.js'

type CloneCall = { async(sourceFd: number, directoryFd: number, name: string, flags: number, done: (error: Error | null, result: number) => void): void }
let darwinClone: CloneCall | undefined
type AttributeCall = (fd: number, attributes: Buffer, result: Buffer, size: number, options: number) => number
let darwinAttribute: AttributeCall | undefined
const ATTR_CMN_RETURNED_ATTRS = 0x80000000, ATTR_CMN_FLAGS = 0x40000, ATTR_CMN_GEN_COUNT = 0x80000
const FSOPT_ATTR_CMN_EXTENDED = 0x20, ATTR_CMNEXT_CLONEID = 0x100, ATTR_CMNEXT_EXT_FLAGS = 0x200
const EF_MAY_SHARE_BLOCKS = 1n, EF_SHARES_ALL_BLOCKS = 0x40n, UF_COMPRESSED = 0x20
type SetFlagsCall = (fd: number, flags: number) => number
let darwinSetFlags: SetFlagsCall | undefined
type ListXattrsCall = (fd: number, names: Buffer, size: number, options: number) => number | bigint
let darwinListXattrs: ListXattrsCall | undefined
type RemoveXattrCall = (fd: number, name: string, options: number) => number
let darwinRemoveXattr: RemoveXattrCall | undefined
const provenanceXattr = 'com.apple.provenance'
const provenanceName = Buffer.from(provenanceXattr + '\0')
// Darwin sys/stat.h. Cloning these flags can prevent chmod, unlink, or GC.
const unsafeCloneFlags = 0x00000002 | 0x00000004 | 0x00000080  // UF_IMMUTABLE, UF_APPEND, UF_DATAVAULT
  | 0x00020000 | 0x00040000 | 0x00080000 | 0x00100000         // SF_IMMUTABLE, SF_APPEND, SF_RESTRICTED, SF_NOUNLINK
function darwinLibrary() {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi')
  return koffi.load('/usr/lib/libSystem.B.dylib')
}
function darwinAttributes(file: { readonly fd: number }, attribute: number, options: number, extended = 0): Buffer | undefined {
  darwinAttribute ??= darwinLibrary().func('int fgetattrlist(int fd, const void *attributes, void *result, size_t size, unsigned long options)') as AttributeCall
  const attributes = Buffer.alloc(24), result = Buffer.alloc(44)
  const common = ATTR_CMN_RETURNED_ATTRS + attribute
  attributes.writeUInt16LE(5)
  attributes.writeUInt32LE(common, 4)
  attributes.writeUInt32LE(extended, 20)
  const status = darwinAttribute(file.fd, attributes, result, result.length, options)
  if (status === 0 && result.readUInt32LE(4) === common) return result
}
// ATTR_CMNEXT_PRIVATESIZE is distinct from the
// file's total allocation. A clone may release only a fraction of st_blocks.
export function darwinPrivateBytes(file: Pick<FileHandle, 'fd'>): bigint | undefined {
  if (process.platform !== 'darwin') return
  const privateSize = 0x8
  const result = darwinAttributes(file, 0, FSOPT_ATTR_CMN_EXTENDED, privateSize)
  if (result?.readUInt32LE(0) !== 32 || result.readUInt32LE(20) !== privateSize) return
  const value = result.readBigInt64LE(24)
  if (value >= 0n) return value
}

function readDarwinAttribute(file: { readonly fd: number }, attribute: number, options: number): number | undefined {
  const result = darwinAttributes(file, attribute, options)
  if (result?.readUInt32LE(0) === 28) return result.readUInt32LE(24)
}

export function nativeFileAllocation(file: FileHandle): { kind: 'private' | 'compressed' | 'ineligible' } | { kind: 'shared'; cloneId: bigint } | undefined {
  if (process.platform !== 'darwin') return
  const extended = ATTR_CMNEXT_CLONEID | ATTR_CMNEXT_EXT_FLAGS
  const result = darwinAttributes(file, ATTR_CMN_FLAGS, FSOPT_ATTR_CMN_EXTENDED, extended)
  if (!result) return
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
  return { kind: 'ineligible' }
}
const F_LOG2PHYS_EXT = 65
let darwinFcntl: ((fd: number, command: number, type: string, data: Buffer) => number) | undefined
// Darwin log2phys is packed. Callers own the scratch space and never
// expose device addresses outside the local allocation observer.
export function readDarwinExtent(fd: number, extent: Buffer, start: number, length: number): boolean {
  if (process.platform !== 'darwin') return false
  darwinFcntl ??= darwinLibrary().func('int fcntl(int fd, int command, ...)')
  extent.writeUInt32LE(0)
  extent.writeBigInt64LE(BigInt(length), 4)
  extent.writeBigInt64LE(BigInt(start), 12)
  return darwinFcntl(fd, F_LOG2PHYS_EXT, 'void *', extent) === 0
}
// A common first block is a lower bound on sharing, never proof of identity.
export function sharesFirstDarwinBlock(file: FileHandle, source: FileHandle): boolean {
  if (process.platform !== 'darwin') return false
  const firstBlock = (fd: number) => {
    const extent = Buffer.alloc(20)
    if (!readDarwinExtent(fd, extent, 0, 4096) || extent.readBigInt64LE(4) < 4096n) return
    const offset = extent.readBigInt64LE(12)
    if (offset > 0n && offset % 4096n === 0n) return offset
  }
  const block = firstBlock(file.fd)
  return block !== undefined && block === firstBlock(source.fd)
}

/** Darwin getattrlist(2): a nonzero ATTR_CMN_GEN_COUNT is a monotonic data
 * generation, unchanged iff data is unchanged. Zero (including mmap writers)
 * means unknown. mtime/ctime and matching samples cannot substitute for it. */
export function nativeDataGeneration(source: { readonly fd: number }): number | undefined {
  if (process.platform !== 'darwin') return undefined
  const generation = readDarwinAttribute(source, ATTR_CMN_GEN_COUNT, FSOPT_ATTR_CMN_EXTENDED)
  if (!generation)
    throw new AgentMuxError('The filesystem cannot confirm the original data generation. Ordinary reading and input remain available.', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')
  return generation
}
function darwinFileFlags(file: FileHandle): number {
  const flags = readDarwinAttribute(file, ATTR_CMN_FLAGS, 0)
  if (flags === undefined) throw new AgentMuxError('The filesystem cannot confirm the file flags for this snapshot.', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')
  return flags
}
function onlyProvenanceXattr(file: FileHandle): boolean | undefined {
  darwinListXattrs ??= darwinLibrary().func('int64_t flistxattr(int fd, void *names, size_t size, int options)') as ListXattrsCall
  const names = Buffer.alloc(provenanceName.length)
  const length = Number(darwinListXattrs(file.fd, names, names.length, 0x20)) // XATTR_SHOWCOMPRESSION
  if (length === 0) return false
  if (length === names.length && names.equals(provenanceName)) return true
}
export function canCloneDarwinData(file: FileHandle, flags = darwinFileFlags(file)): boolean {
  return flags === 0 && onlyProvenanceXattr(file) !== undefined
}

const darwinReadOnly = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW | 0x1000000

export async function openDarwinFileAt(parent: DirectoryWriteParent, name: string, writable = false): Promise<FileHandle> {
  const fd = directoryOpenAt(parent, name, writable ? darwinReadOnly | constants.O_RDWR : darwinReadOnly, 0)
  try { return await open(`/dev/fd/${fd}`, writable ? 'r+' : 'r') } finally { closeSync(fd) }
}

export function statDarwinFileAt(parent: DirectoryWriteParent, name: string): BigIntStats {
  const fd = directoryOpenAt(parent, name, darwinReadOnly, 0)
  try { return fstatSync(fd, { bigint: true }) } finally { closeSync(fd) }
}

async function validateDarwinClone(destination: string, dataOnly: boolean, isolate?: BigIntStats, parent?: DirectoryWriteParent): Promise<void> {
  const file = parent ? await openDarwinFileAt(parent, basename(destination))
    : await open(destination, (isolate ? constants.O_RDWR : constants.O_RDONLY) | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const flags = darwinFileFlags(file)
    if ((flags & unsafeCloneFlags) !== 0) {
      // A flag may have changed while the clone was in flight. Make the exact
      // private clone removable before rejecting it. The source stays untouched.
      darwinSetFlags ??= darwinLibrary().func('int fchflags(int fd, uint32_t flags)') as SetFlagsCall
      if (darwinSetFlags(file.fd, (flags & ~unsafeCloneFlags) >>> 0) !== 0)
        throw new AgentMuxError('The private snapshot flags could not be cleared for cleanup.', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')
      throw new AgentMuxError('File flags changed while the original snapshot was acquired.', 'AGENT_SESSION_HISTORY_BUSY')
    }
    if (!dataOnly) return
    const hasProvenance = onlyProvenanceXattr(file)
    if (flags !== 0 || hasProvenance === undefined)
      throw new AgentMuxError('File metadata changed while the original snapshot was acquired.', 'AGENT_SESSION_HISTORY_BUSY')
    if (hasProvenance) {
      // Fresh copies may receive a system provenance tag. An archive object
      // keyed by its data fork cannot hold the provenance of one source.
      darwinRemoveXattr ??= darwinLibrary().func('int fremovexattr(int fd, const char *name, int options)') as RemoveXattrCall
      if (darwinRemoveXattr(file.fd, provenanceXattr, 0) !== 0)
        throw new AgentMuxError('The private snapshot inherited source provenance.', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')
    }
    if (isolate) await separateCloneWrites(file, isolate)
  } finally { await file.close() }
}

// A new APFS clone shares an extent map. The first write to either sibling
// may walk the whole map inside pwrite. Split it on the private descriptor
// using asynchronous I/O, before a synchronous writer inherits that work.
async function separateCloneWrites(copy: FileHandle, origin: BigIntStats) {
  const current = await copy.stat({ bigint: true })
  if (!current.isFile() || current.nlink !== 1n || current.dev !== origin.dev ||
      current.ino === origin.ino || current.size !== origin.size)
    throw new AgentMuxError('The private clone changed before separation.', 'AGENT_SESSION_HISTORY_BUSY')
  if (!current.size) return
  const block = Buffer.alloc(Number(current.blksize))
  const { bytesRead } = await copy.read(block, 0, block.length, 0)
  if (!bytesRead || (await copy.write(block, 0, bytesRead, 0)).bytesWritten !== bytesRead)
    throw new AgentMuxError('The private clone could not be separated.', 'AGENT_SESSION_HISTORY_BUSY')
}

/** The file owner supplies the already-open source FD. No source pathname race,
 * generic-copy fallback, compiler, subprocess or UI dependency is admitted here.
 * The private destination is not published until its caller commits a manifest. */
export async function cloneNativeFile(source: FileHandle, directory: string, name: string, signal?: AbortSignal,
  { dataOnly = false, isolateSourceWrites, parent }: { dataOnly?: boolean; isolateSourceWrites?: (settlement: Promise<void>) => void; parent?: DirectoryWriteParent } = {}): Promise<{ origin: BigIntStats; dataGeneration?: number }> {
  signal?.throwIfAborted()
  if (!name || basename(name) !== name || name === '.' || name === '..' || name.includes('\0'))
    throw new AgentMuxError('Invalid private snapshot basename.', 'INVALID_CONTROL_REQUEST')
  const destination = join(directory, name)
  let created = false
  try {
    const generation = nativeDataGeneration(source)
    const origin = await source.stat({ bigint: true })
    if (!origin.isFile() || origin.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new AgentMuxError('The original source is not a readable bounded-offset file.', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')
    if (process.platform === 'darwin') {
      const flags = darwinFileFlags(source)
      if ((flags & unsafeCloneFlags) !== 0 || (dataOnly && !canCloneDarwinData(source, flags)))
        throw new AgentMuxError('The original has file metadata that cannot be inherited by a private snapshot.', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')
      if (!darwinClone) {
        // Lazy loading keeps ordinary readers usable when optional native evidence
        // is unavailable. Koffi ships maintained Node-API platform prebuilds.
        darwinClone = darwinLibrary().func('int fclonefileat(int srcfd, int dst_dirfd, const char *dst, int flags)') as CloneCall
      }
      const target = parent?.handle ?? await open(directory, constants.O_RDONLY | constants.O_NONBLOCK)
      try {
        await new Promise<void>((resolve, reject) => darwinClone!.async(source.fd, target.fd, name, 0, (error, result) => {
          if (error) reject(error)
          else if (result !== 0) reject(new AgentMuxError('The filesystem did not confirm an FD-bound copy-on-write clone.', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE'))
          else { created = true; resolve() }
        }))
        // Only writes overlapping the clone can invalidate its image. Later
        // commits belong to the next cut, even while we split private extents.
        try {
          if (nativeDataGeneration(source) !== generation) throw new AgentMuxError('The original source changed while its snapshot was acquired.', 'AGENT_SESSION_HISTORY_BUSY')
        } finally {
          // Even a rejected clone may have inherited non-removable flags.
          const prepared = validateDarwinClone(destination, dataOnly || !!isolateSourceWrites, isolateSourceWrites ? origin : undefined, parent)
          isolateSourceWrites?.(prepared.then(() => {}, () => {}))
          await prepared
        }
      } finally { if (!parent) await target.close() }
    } else if (process.platform === 'linux') {
      // /proc/self/fd resolves this held descriptor, not a mutable source locator.
      // FORCE forbids libuv falling back from FICLONE to a copying loop.
      await copyFile(`/proc/self/fd/${source.fd}`, destination, constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL)
      created = true
    } else throw new AgentMuxError('This platform has no qualified FD-bound native snapshot primitive.', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')
    signal?.throwIfAborted()
    return { origin, ...(generation === undefined ? {} : { dataGeneration: generation }) }
  } catch (error) {
    // Native calls settle physically before their FDs or owned candidate are closed.
    if (created && parent) directoryUnlinkAt(parent, name)
    else if (created) await rm(destination, { force: true })
    signal?.throwIfAborted()
    if (error instanceof AgentMuxError || (created && isolateSourceWrites)) throw error
    throw new AgentMuxError('The filesystem could not confirm the original native snapshot. Ordinary reads and input remain available.', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')
  }
}

// This bit is independent of the other file flags and of clone eligibility.
export function darwinCompressed(fd: number): boolean | undefined {
  const flags = readDarwinAttribute({ fd }, ATTR_CMN_FLAGS, 0)
  return flags === undefined ? undefined : Boolean(flags & UF_COMPRESSED)
}
