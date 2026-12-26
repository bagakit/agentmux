import { closeSync, constants, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, readdirSync, readSync,
  realpathSync, rmSync, statfsSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { copyPublicationStorage, verifyPublicationStorage } from './publication-storage-copy.js'

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Cannot verify the private offline publication copy.')
}

function stamp(path: string, directory = false) {
  const s = lstatSync(path, { bigint: true })
  check(realpathSync(path) === path && process.getuid && s.uid === BigInt(process.getuid()) &&
    (directory ? s.isDirectory() && (s.mode & 0o7777n) === 0o700n :
      s.isFile() && s.nlink === 1n && (s.mode & 0o7777n) === 0o600n))
  return { dev: s.dev, ino: s.ino, size: s.size, ctime: s.ctimeNs, mtime: s.mtimeNs, bytes: Number(s.blocks) * 512 }
}

// An immutable read has no side effects, but SQLite reports "delete" even
// for a checkpointed WAL database. Preserve the original file header.
function journal(path: string) {
  const fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY)
  try {
    const mode = Buffer.alloc(2)
    check(readSync(fd, mode, 0, 2, 18) === 2 && mode[0] === mode[1] && (mode[0] === 1 || mode[0] === 2))
    return mode[0] === 2 ? 'wal' : 'delete'
  } finally { closeSync(fd) }
}

function sync(path: string) {
  const fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function allowance(root: string) {
  const vol = statfsSync(root)
  const bytes = vol.bsize * vol.bavail - 256 * 1024 ** 2
  if (bytes <= 0) throw new Error('Insufficient publication scratch space.')
  return bytes
}

function openPair(path: string, uri: string) {
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA cache_size=-4096; PRAGMA mmap_size=0')
    db.prepare('ATTACH DATABASE ? AS original').run(uri)
    return db
  } catch (error) { db.close(); throw error }
}

/**
 * Maintenance-only builder. Takes a private, checkpointed, offline scratch
 * copy. It never receives the live store path or replaces an owner's file.
 */
export function preparePublicationCompaction(root: string, format: 'shared-v1' | 'inline',
  options: { maxCandidateBytes?: number; onStage?: (stage: { name: string; dev: string; ino: string }) => void } = {}) {
  check((format === 'shared-v1' || format === 'inline') && /^amux-media-[A-Za-z0-9_-]+$/.test(basename(root)))
  const directory = stamp(root, true)
  check(isDeepStrictEqual(readdirSync(root), ['source.sqlite']))
  const input = join(root, 'source.sqlite'), output = join(root, 'verified.sqlite')
  const initial = stamp(input), mode = journal(input)
  const budget = Math.min(allowance(root), options.maxCandidateBytes ?? Number.MAX_SAFE_INTEGER)
  check(Number.isSafeInteger(budget) && budget > 0)
  const uri = pathToFileURL(input).href + '?mode=ro&immutable=1'
  const source = new DatabaseSync(uri, { readOnly: true })
  let temporary: { path: string; ino: bigint; dev: bigint } | undefined
  try {
    source.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA cache_size=-4096; PRAGMA mmap_size=0')
    const settings = ['page_size', 'user_version', 'application_id']
    const read = (db: DatabaseSync, key: string) => db.prepare('PRAGMA main.' + key).get()![key]
    check(read(source, 'encoding') === 'UTF-8')
    // Only a new candidate can acquire SQLite's pointer map. Never try to
    // retrofit the active file, or change the policy of an inline rollback.
    const oldMode = read(source, 'auto_vacuum')
    const upgrade = format === 'shared-v1' && oldMode === 0
    const vacuum = upgrade ? 2 : oldMode
    const limit = Math.floor(budget / Number(read(source, 'page_size')))
    check(limit > 0)
    const stage = mkdtempSync(join(root, 'build-'))
    const { dev, ino } = stamp(stage, true)
    temporary = { path: stage, dev, ino }
    options.onStage?.({ name: basename(stage), dev: String(dev), ino: String(ino) })
    const candidate = join(stage, 'copy.sqlite')
    closeSync(openSync(candidate, 'wx', 0o600))
    const reserved = stamp(candidate)
    const db = openPair(candidate, uri)
    let changed: number
    try {
      // The only writable file is disposable until closed, reopened, fully
      // compared, synced and linked. Never turn off journalling on the source.
      db.exec('PRAGMA main.journal_mode=OFF; PRAGMA foreign_keys=OFF')
      db.exec(`PRAGMA main.page_size=${read(source, 'page_size')}; PRAGMA main.max_page_count=${limit}`)
      db.exec(`PRAGMA main.auto_vacuum=${vacuum}`)
      for (const k of settings.slice(1)) db.exec(`PRAGMA main.${k}=${read(source, k)}`)
      db.exec('BEGIN')
      changed = copyPublicationStorage(source, db, format, () => allowance(root))
      // The live owner may have already converted the last duplicate. In a
      // legacy file those pages are reusable but cannot be returned in place.
      if (!changed && !(upgrade && Number(read(source, 'freelist_count')) > 0))
        throw new Error('No eligible cancelled image changes.')
      db.exec('COMMIT')
      db.exec('PRAGMA main.journal_mode=' + mode)
    } finally { db.close() }
    const written = stamp(candidate)
    check(written.dev === reserved.dev && written.ino === reserved.ino)
    const checkDB = openPair(candidate, uri)
    let result
    try {
      checkDB.exec('PRAGMA query_only=ON')
      check(read(checkDB, 'auto_vacuum') === vacuum && settings.every(k => read(source, k) === read(checkDB, k)))
      result = verifyPublicationStorage(source, checkDB, format, changed)
      check(changed || result.shared > 0)
    } finally { checkDB.close() }
    check(journal(candidate) === mode && isDeepStrictEqual(readdirSync(stage), ['copy.sqlite']))
    const built = stamp(candidate)
    check(isDeepStrictEqual(written, built))
    check(built.size <= BigInt(budget) && (format === 'inline' || built.bytes < initial.bytes))
    allowance(root)
    sync(candidate)
    const remaining = [basename(stage), 'source.sqlite']
    const confirm = () => {
      const current = stamp(root, true)
      check(current.dev === directory.dev && current.ino === directory.ino && isDeepStrictEqual(stamp(input), initial))
      check(isDeepStrictEqual(readdirSync(root).sort(), remaining))
    }
    confirm()
    linkSync(candidate, output)
    try {
      remaining.push('verified.sqlite')
      sync(root)
      const linked = lstatSync(output, { bigint: true })
      check(linked.ino === built.ino && linked.dev === built.dev && linked.mtimeNs === built.mtime && linked.size === built.size)
      confirm()
    } catch (error) {
      if (lstatSync(output, { bigint: true }).ino === built.ino) unlinkSync(output)
      throw error
    }
    return { ...result, changed, inputAllocation: initial.bytes, outputAllocation: built.bytes }
  } finally {
    try { source.close() } finally {
      if (temporary) {
        const current = stamp(temporary.path, true)
        check(current.dev === temporary.dev && current.ino === temporary.ino)
        rmSync(temporary.path, { recursive: true, force: true })
      }
    }
  }
}
