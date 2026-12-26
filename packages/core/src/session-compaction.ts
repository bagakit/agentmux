import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { type BigIntStats, constants, lstatSync, statfsSync } from 'node:fs'
import { link, lstat, open, readFile, readdir, realpath, unlink, type FileHandle } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readCurrentSessionDatabase, sessionDatabaseFile } from './agent-session-database.js'
import { type DirectoryWriteParent, directoryRenameAt, directoryUnlinkAt, openDirectoryWriteParent, syncDirectoryWriteParent } from './directory-write.js'
import { AgentMuxError } from './errors.js'
import { darwinPrivateBytes, nativeFileAllocation } from './native-file-clone.js'
import { verifyCompactedSession } from './session-compaction-check.js'
import { dataGeneration, recoveryReserve, requireRecoverySpace, stamp } from './storage-snapshot.js'
import { reclaimSessionPages, sessionReclamationPages } from './session-page-reclamation.js'
import { syncDatabasePath } from './sqlite-commit-confirmation.js'

const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK
const native = createRequire(import.meta.url)('fs-native-extensions') as { tryLock(fd: number): boolean }
function unavailable(): never {
  throw new AgentMuxError('Cannot confirm the original private Session database and its owner. Keep the original files.',
    'AGENT_SESSION_STORE_UNAVAILABLE')
}
function busy(): never {
  throw new AgentMuxError('The original owner, a Session reader or a write is still active. Retry after they have exited.',
    'RUNTIME_OWNER_BUSY')
}

function privateFile(path: string) {
  const info = lstatSync(path, { bigint: true })
  if (!info.isFile() || info.uid !== BigInt(process.getuid!()) || info.mode & 0o077n || info.nlink !== 1n) unavailable()
  return info
}

function assertIdle(path: string) {
  // Offline on Darwin only, with our own file descriptor open.
  // A SQLite EXCLUSIVE transaction alone cannot detect an idle reader.
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi')
  const list = koffi.load('/usr/lib/libSystem.B.dylib').func(
    'int proc_listpidspath(uint32_t type, uint32_t typeinfo, const char *path, uint32_t pathflags, void *buffer, int size)')
  const buffer = Buffer.alloc(32 * 1024)
  const count = list(1, 0, path, 0, buffer, buffer.length)
  if (count <= 0 || count >= buffer.length || count % 4) busy()
  for (let i = 0; i < count; i += 4) if (buffer.readInt32LE(i) !== process.pid) busy()
}

// Inspect before opening SQLite. Rewriting shared pages would charge the
// active store a second time while a recovery clone still owns the originals.
export async function assertPrivateMaintenanceFile(file: string) {
  const source = privateFile(file)
  const held = await open(file, constants.O_RDONLY | flags)
  try {
    assertIdle(file)
    noJournals(file)
    if (stamp(await held.stat({ bigint: true })) !== stamp(source)) busy()
    // st_blocks can include preallocation. Prefer Darwin's explicit negative
    // sharing flags. Only use an extent count when sharing remains possible.
    const allocation = nativeFileAllocation(held)
    if (allocation?.kind === 'shared' ||
        (allocation?.kind !== 'private' && darwinPrivateBytes(held) !== source.blocks * 512n))
      throw new Error('Session maintenance requires a confirmed unshared database.')
    if (stamp(privateFile(file)) !== stamp(source)) busy()
  } finally { await held.close() }
}

function hasJournal(path: string) {
  return ['-journal', '-wal', '-shm'].some(suffix => lstatSync(path + suffix, { throwIfNoEntry: false }))
}

function noJournals(...paths: string[]) {
  if (paths.some(hasJournal)) busy()
}

function available(directory: string) {
  const fs = statfsSync(directory, { bigint: true })
  return Number(fs.bavail * fs.bsize)
}

function inventory(db: DatabaseSync, file: string) {
  const info = privateFile(file)
  const pages = db.prepare(`SELECT page_size, page_count, freelist_count, auto_vacuum
    FROM pragma_page_size,pragma_page_count,pragma_freelist_count,pragma_auto_vacuum`).get()!
  return { allocatedBytes: Number(info.blocks * 512n), fileBytes: Number(info.size),
    freePageBytes: Number(pages.freelist_count) * Number(pages.page_size),
    pageSize: Number(pages.page_size), incremental: pages.auto_vacuum === 2 }
}

type Inventory = ReturnType<typeof inventory>

function stagingBytes(before: Inventory) {
  return before.incremental
    ? sessionReclamationPages(before.pageSize, before.freePageBytes) * before.pageSize
    : before.fileBytes
}

// Inspection never builds a candidate, walks dbstat or assumes the owner
// has exited. A changing file cannot supply a stable private allocation.
function inspectSpace(directory: string, held: FileHandle, file: string, source: BigIntStats, before: Inventory) {
  if (before.incremental && !before.freePageBytes) return { status: 'no-free-pages' as const }
  let availableBytes: number, requiredAvailableBytes: number
  try {
    availableBytes = available(directory)
    requiredAvailableBytes = stagingBytes(before) + Number(recoveryReserve())
  } catch { return { status: 'unconfirmed' as const } }
  const space = { availableBytes, requiredAvailableBytes, shortfallBytes: Math.max(0, requiredAvailableBytes - availableBytes) }
  if (space.shortfallBytes) return { ...space, status: 'insufficient-space' as const }
  try {
    const generation = dataGeneration(held)
    const exclusive = darwinPrivateBytes(held)
    if (generation !== undefined && dataGeneration(held) === generation && stamp(privateFile(file)) === stamp(source) &&
        exclusive !== undefined && exclusive <= source.blocks * 512n) {
      const privateBytes = Number(exclusive)
      const shared = !privateBytes || before.incremental && privateBytes !== before.allocatedBytes
      return { ...space, status: shared ? 'shared' as const : 'offline-check-required' as const,
        privateBytes, sharedBytes: before.allocatedBytes - privateBytes }
    }
  } catch { /* Losing the optional allocation probe does not invalidate the earlier SQLite observation. */ }
  return { ...space, status: 'unconfirmed' as const }
}

// dbstat aggregates visit a whole B-tree before yielding their first row.
// One page beyond the limit is sufficient to rule out a smaller allocation.
function retainedPayload(db: DatabaseSync, limit: number): number {
  if (!limit) return 0
  let bytes = 0
  for (const row of db.prepare("SELECT payload FROM dbstat WHERE name <> 'sqlite_schema'").iterate()) {
    bytes += Number(row.payload)
    if (bytes >= limit) break
  }
  return bytes
}

async function lock(resources: AsyncDisposableStack, path: string) {
  const lease = resources.use(await open(path, constants.O_RDWR | flags))
  if (!native.tryLock(lease.fd)) busy()
  const held = stamp(await lease.stat({ bigint: true }))
  return () => { if (stamp(privateFile(path)) !== held) busy() }
}

async function original(directory: string, logical: string) {
  const physical = await sessionDatabaseFile(logical)
  const alias = await lstat(logical, { bigint: true })
  if (physical === logical && lstatSync(join(directory, 'agent-sessions.sqlite'), { throwIfNoEntry: false })) unavailable()
  const primary = logical + '.sqlite-identity', custody = primary + '.original'
  const source = privateFile(physical)
  const marker = privateFile(primary), originalMarker = privateFile(custody)
  if (marker.size > 256n || marker.size !== originalMarker.size) unavailable()
  const version = [stamp(alias), stamp(source), stamp(marker), stamp(originalMarker)]
  const id = await readFile(primary, 'utf8')
  if (!/^[a-zA-Z0-9_-]{1,256}$/.test(id) || await readFile(custody, 'utf8') !== id) unavailable()
  return { physical, source, id, version: version.join('/') }
}

// Reserve a name bound to the original incarnation and the actual scratch
// inode before writing any contents. An unrelated file at an old name is
// never cleanup authority. The caller holds both original leases.
function scratchName(id: string, info: BigIntStats) {
  return `.agent-sessions.compact-${id}.${info.dev}.${info.ino}.${info.birthtimeNs}`
}

function discardScratch(parent: DirectoryWriteParent, id: string, name: string) {
  const path = join(parent.realpath, name)
  if (hasJournal(path)) return
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!info?.isFile() || info.nlink !== 1n || info.uid !== BigInt(process.getuid!()) || info.mode & 0o077n) return
  if (name === scratchName(id, info)) directoryUnlinkAt(parent, name)
}

async function reapScratch(parent: DirectoryWriteParent, id: string) {
  for (const name of await readdir(parent.realpath))
    if (name.startsWith('.agent-sessions.compact-' + id + '.')) discardScratch(parent, id, name)
}

async function reserveScratch(directory: string, id: string) {
  const empty = join(directory, '.session-reserve-' + randomUUID())
  const target = await open(empty, 'wx+', 0o600)
  try {
    const info = await target.stat({ bigint: true })
    const pending = join(directory, scratchName(id, info))
    await link(empty, pending)
    await unlink(empty)
    await syncDatabasePath(directory)
    return { target, pending }
  } catch (error) {
    try {
      const remaining = lstatSync(empty, { bigint: true, throwIfNoEntry: false })
      if (remaining && remaining.ino === (await target.stat({ bigint: true })).ino) await unlink(empty)
    } finally { await target.close() }
    throw error
  }
}

function unchanged(file: FileHandle, path: string, version: string, generation: number) {
  if (dataGeneration(file) !== generation || stamp(privateFile(path)) !== version) busy()
}

async function openOriginal(resources: AsyncDisposableStack, directory: string, logical: string) {
  const selected = await original(directory, logical)
  const { physical, source } = selected
  noJournals(physical, logical)
  const held = resources.use(await open(physical, constants.O_RDONLY | flags))
  if (stamp(await held.stat({ bigint: true })) !== stamp(source)) busy()
  // Even a read-only SQLite connection can create sidecars in WAL mode.
  // Require the rollback format before opening either CLI path in SQLite.
  const format = Buffer.alloc(2)
  if ((await held.read(format, 0, 2, 18)).bytesRead !== 2 || format.readUInt16BE() !== 0x0101) unavailable()
  return { selected, held }
}

/** Offline local maintenance only. Never connect to an owner, initialize an
 * empty Store, change retention or materialize external cold segments. */
export async function compactSessionDatabase(directory: string, apply: boolean) {
  if (process.platform !== 'darwin' || !isAbsolute(directory) || await realpath(directory) !== directory)
    throw new AgentMuxError('Choose an absolute original state directory on this Mac.', 'INVALID_CLI_ARGUMENT')
  const logical = join(directory, 'agent-sessions.json')
  let published = false
  try {
    await using resources = new AsyncDisposableStack()
    const info = await lstat(directory, { bigint: true })
    if (!info.isDirectory() || info.uid !== BigInt(process.getuid!()) || (info.mode & 0o077n)) unavailable()
    if (!apply) {
      const { selected, held } = await openOriginal(resources, directory, logical)
      const db = await readCurrentSessionDatabase(logical, { readOnly: true })
      if (!db) unavailable()
      let before: Inventory
      try { before = inventory(db, selected.physical) } finally { db.close() }
      return { status: 'inspected', ...before,
        preflight: inspectSpace(directory, held, selected.physical, selected.source, before) }
    }
    const parent = resources.adopt(await openDirectoryWriteParent(directory, {
      dev: String(info.dev), ino: String(info.ino), realpath: directory
    }), parent => parent.handle.close())
    const owner = await lock(resources, join(directory, 'semantic-owner.lock'))
    const writer = await lock(resources, logical + '.lock')
    owner(); writer()
    const { selected, held } = await openOriginal(resources, directory, logical)
    const { physical, source, id } = selected
    const generation = dataGeneration(held)
    if (generation === undefined) unavailable()
    assertIdle(physical)
    const current = await readCurrentSessionDatabase(logical, { readOnly: true })
    if (!current) unavailable()
    const db = resources.adopt(current, connection => { if (connection.isOpen) connection.close() })
    const before = inventory(db, physical)
    await reapScratch(parent, id)
    if (before.incremental) {
      // The preceding attempt may have renamed successfully but failed to
      // confirm the directory sync. Finish that boundary on an explicit retry.
      await held.sync()
      await syncDirectoryWriteParent(parent)
      if ((await original(directory, logical)).version !== selected.version) busy()
      owner(); writer()
      unchanged(held, physical, stamp(source), generation)
      if (!before.freePageBytes) return { status: 'already-incremental', before }
    }
    if (db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete') busy()
    // Extent accounting alone can take tens of seconds on a fragmented
    // APFS volume. Check space before that work and again before writing.
    await requireRecoverySpace(directory, BigInt(stagingBytes(before)))
    const exclusive = darwinPrivateBytes(held)
    if (exclusive === undefined || exclusive > source.blocks * 512n) unavailable()
    const privateBytes = Number(exclusive)
    // Both offline paths fence the original incarnation after all slow
    // accounting. No raw descriptor may close while SQLite holds this lock.
    const fenceOriginal = async () => {
      const fence = await readCurrentSessionDatabase(logical)
      if (!fence) unavailable()
      resources.adopt(fence, connection => { if (connection.isOpen) connection.close() })
      fence.exec('PRAGMA synchronous=EXTRA; BEGIN EXCLUSIVE')
      if ((await original(directory, logical)).version !== selected.version) busy()
      owner(); writer()
      noJournals(logical, physical)
      assertIdle(physical)
      unchanged(held, physical, stamp(source), generation)
      if (darwinPrivateBytes(held) !== exclusive) busy()
      return fence
    }
    if (before.incremental) {
      // Relocating live pages can split a clone, even if the file shrinks.
      if (privateBytes !== before.allocatedBytes) return { status: 'shared', before, privateBytes }
      db.close()
      const initial = available(directory)
      const fence = await fenceOriginal()
      await requireRecoverySpace(directory, BigInt(stagingBytes(before)))
      reclaimSessionPages(fence, before.freePageBytes)
      try { fence.exec('COMMIT') } catch (error) {
        if (!fence.isTransaction) published = true
        throw error
      }
      published = true
      await held.sync()
      await syncDirectoryWriteParent(parent)
      const after = inventory(fence, physical)
      return { status: 'reclaimed', before, after, privateBytes,
        allocationReductionBytes: privateBytes - after.allocatedBytes,
        initialAvailableBytes: initial, volumeAvailableDeltaBytes: available(directory) - initial }
    }
    if (exclusive < source.size - BigInt(before.freePageBytes)) {
      const payloadLowerBoundBytes = retainedPayload(db, privateBytes)
      if (payloadLowerBoundBytes >= privateBytes) return { status: 'shared', before, privateBytes, payloadLowerBoundBytes }
    }
    const initial = available(directory)
    await requireRecoverySpace(directory, BigInt(stagingBytes(before)))
    const { target, pending } = await reserveScratch(directory, id)
    resources.use(target)
    resources.defer(() => { if (!published) discardScratch(parent, id, basename(pending)) })
    db.exec('PRAGMA auto_vacuum=INCREMENTAL; PRAGMA temp_store=FILE')
    db.prepare('VACUUM INTO ?').run(pending)
    await target.sync()
    const finished = await target.stat({ bigint: true })
    const copyGeneration = dataGeneration(target)
    if (copyGeneration === undefined) unavailable()
    unchanged(target, pending, stamp(finished), copyGeneration)
    const candidate = resources.adopt(new DatabaseSync(pending, { readOnly: true }), connection => { if (connection.isOpen) connection.close() })
    const after = inventory(candidate, pending)
    const stagedAvailableBytes = available(directory)
    if (finished.blocks * 512n >= exclusive || finished.size >= source.size)
      return { status: 'no-gain', before, candidate: after, privateBytes }

    db.exec('BEGIN')
    candidate.exec('BEGIN')
    try { verifyCompactedSession(db, candidate) }
    catch {
      throw new AgentMuxError('The compacted database failed its schema, record or integrity check. The original was retained.',
        'AGENT_SESSION_STORE_UNAVAILABLE')
    }
    candidate.close()
    db.close()
    const fence = await fenceOriginal()
    noJournals(pending)
    assertIdle(pending)
    unchanged(target, pending, stamp(finished), copyGeneration)
    directoryRenameAt(parent, basename(pending), basename(physical))
    published = true
    await syncDirectoryWriteParent(parent)
    fence.close()
    await held.close()
    return { status: 'compacted', before, after, privateBytes,
      allocationReductionBytes: Number(exclusive - finished.blocks * 512n),
      initialAvailableBytes: initial, stagedAvailableBytes, volumeAvailableDeltaBytes: available(directory) - initial }
  } catch (error) {
    if (published) throw new AgentMuxError('Session compaction may have completed. Keep the owner offline and inspect the original path before retrying.',
      'AGENT_SESSION_STORE_DURABILITY_UNCONFIRMED')
    if (error instanceof AgentMuxError) throw error
    const { code, errcode } = (error ?? {}) as { code?: string; errcode?: number }
    const sqlite = code === 'ERR_SQLITE_ERROR' && errcode !== undefined ? errcode & 255 : 0
    if (sqlite === 5 || sqlite === 6) busy()
    if (sqlite === 13 || code === 'ENOSPC' || code === 'EDQUOT')
      throw new AgentMuxError('Insufficient space during Session compaction. The original was retained.', 'RECOVERY_SPACE_UNAVAILABLE')
    unavailable()
  }
}
