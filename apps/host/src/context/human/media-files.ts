import { createHash, randomUUID } from 'node:crypto'
import { constants, lstatSync } from 'node:fs'
import { mkdir, open, statfs, unlink, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, CONTEXT_RESOURCE_CHUNK_LIMIT, CONTEXT_RESOURCE_LIMIT, type ContextSource,
  type UserContextParamsMap } from '@agentmux/core'
import { sourceKey } from './sources.js'

type Request = UserContextParamsMap['context.resource']
type Saved = { file: string; bytes: number; digest: string }

// Only committed rows name readable files. A private staging file becomes
// visible in the same short transaction that rechecks the exact message.
const schema = `
  CREATE TABLE IF NOT EXISTS personal_media_files (
    source TEXT NOT NULL REFERENCES personal_sources(source) ON DELETE CASCADE,
    seq INTEGER NOT NULL, resource TEXT NOT NULL, file TEXT UNIQUE NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes>0), digest TEXT NOT NULL,
    PRIMARY KEY(source,seq,resource)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS personal_media_usage (
    source TEXT PRIMARY KEY REFERENCES personal_sources(source) ON DELETE CASCADE,
    usedBytes INTEGER NOT NULL, count INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS add_media_usage AFTER INSERT ON personal_media_files BEGIN
    INSERT INTO personal_media_usage VALUES (NEW.source,NEW.bytes,1)
      ON CONFLICT(source) DO UPDATE SET usedBytes=usedBytes+NEW.bytes,count=count+1;
  END;
  CREATE TRIGGER IF NOT EXISTS subtract_media_usage AFTER DELETE ON personal_media_files BEGIN
    UPDATE personal_media_usage SET usedBytes=usedBytes-OLD.bytes,count=count-1 WHERE source=OLD.source;
  END;
  CREATE TABLE IF NOT EXISTS personal_media_gc (file TEXT PRIMARY KEY, lease INTEGER NOT NULL) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS personal_media_expiry ON personal_media_gc(lease);
  CREATE TRIGGER IF NOT EXISTS discard_media AFTER DELETE ON personal_media_files BEGIN
    INSERT OR IGNORE INTO personal_media_gc VALUES (OLD.file,0);
  END;
  -- Restore suspends access until the person confirms collection. Only a
  -- confirmed retention policy can discard previously authorized originals.
  CREATE TRIGGER IF NOT EXISTS expire_source_media AFTER UPDATE OF retention ON personal_sources
    WHEN NEW.retention<>'full' AND NEW.requires_confirmation=0 BEGIN
    DELETE FROM personal_media_files WHERE source=OLD.source;
  END;
  ${['signals','personal_signals'].map(table => `
    CREATE TRIGGER IF NOT EXISTS withdraw_${table}_media AFTER DELETE ON ${table} BEGIN
      DELETE FROM personal_media_files WHERE source=OLD.source AND seq=OLD.seq;
    END;
    CREATE TRIGGER IF NOT EXISTS revise_${table}_media AFTER UPDATE OF data ON ${table} BEGIN
      DELETE FROM personal_media_files WHERE source=OLD.source AND seq=OLD.seq AND (
        json_extract(OLD.data,'$.text') IS NOT json_extract(NEW.data,'$.text')
        OR resource NOT IN (SELECT value FROM json_each(NEW.data,'$.resources')));
    END;`).join('')}
`

export class MediaQuotaError extends AgentMuxError {
  constructor() {
    super('The media archive reached its storage allowance. Check the source quota and available disk space.',
      'CONTEXT_STORAGE_QUOTA_EXCEEDED')
  }
}

export class MediaStorageError extends AgentMuxError {
  constructor() {
    super('Could not write the local media archive. Check disk space and access to the original Host.', 'CONTROL_UNAVAILABLE')
  }
}

function storage(error: unknown): never {
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'ENOSPC' || code === 'EDQUOT') throw new MediaQuotaError()
  throw new MediaStorageError()
}

const validName = (file: string) => /^[a-f0-9]{32}$/u.test(file)
const stagingLifetime = 24 * 60 * 60 * 1000

async function headroom(folder: string, bytes: number) {
  const volume = await statfs(folder, { bigint: true }).catch(storage)
  // Preserve the same 512 MiB working reserve as Core's background writes.
  if (volume.bavail * volume.bsize - BigInt(bytes) < 512n * 1024n * 1024n) throw new MediaQuotaError()
}

async function* blocks(file: FileHandle, length: number, signal: AbortSignal) {
  for (let offset = 0; offset < length;) {
    signal.throwIfAborted()
    const buffer = Buffer.allocUnsafe(Math.min(CONTEXT_RESOURCE_CHUNK_LIMIT, length - offset))
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
    if (!bytesRead) throw new MediaStorageError()
    signal.throwIfAborted()
    offset += bytesRead
    yield buffer.subarray(0, bytesRead)
  }
}

export class PersonalMediaFiles {
  private readonly folder: string
  private readonly stop = new AbortController()
  private installed = false
  private cleaning = false
  private again = false
  private readonly reserved = new Map<string, number>()

  constructor(private readonly db: DatabaseSync, path: string) { this.folder = path + '.media' }

  private exists() {
    return this.installed ||= !!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='personal_media_files'").get()
  }

  private privateFolder() {
    const folder = lstatSync(this.folder, { throwIfNoEntry: false })
    return folder?.isDirectory() && (process.platform === 'win32' ||
      !(folder.mode & 0o077) && folder.uid === process.getuid?.())
  }

  usage(source: ContextSource) {
    if (!this.exists()) return { usedBytes: 0, count: 0 }
    const key = sourceKey(source)
    const read = this.db.prepare('SELECT usedBytes,count FROM personal_media_usage WHERE source=?')
    let row = read.get(key)
    if (!row) {
      // Repair a missing counter from committed originals once, never on each poll.
      if (!this.db.prepare('SELECT 1 FROM personal_media_files WHERE source=? LIMIT 1').get(key))
        return { usedBytes: 0, count: 0 }
      this.db.prepare(`INSERT OR IGNORE INTO personal_media_usage
        SELECT source,sum(bytes),count(*) FROM personal_media_files WHERE source=? GROUP BY source`).run(key)
      row = read.get(key)
    }
    return { usedBytes: Number(row?.usedBytes ?? 0), count: Number(row?.count ?? 0) }
  }

  private discard(file: string) {
    try {
      this.db.prepare('DELETE FROM personal_media_files WHERE file=?').run(file)
      this.cleanup()
    } catch { /* An unavailable archive must not interfere with provider reads. */ }
  }

  private lookup({ source, sequence, resourceId }: Request): Saved | undefined {
    if (!this.exists()) return
    const row = this.db.prepare('SELECT file,bytes,digest FROM personal_media_files WHERE source=? AND seq=? AND resource=?')
      .get(sourceKey(source), sequence, resourceId) as Saved | undefined
    if (!row || !validName(row.file)) return
    if (!this.privateFolder()) {
      if (!lstatSync(this.folder, { throwIfNoEntry: false })) this.discard(row.file)
      return
    }
    const stat = lstatSync(join(this.folder, row.file), { throwIfNoEntry: false })
    if (stat?.isFile() && stat.nlink === 1 && stat.size === row.bytes) return row
    this.discard(row.file)
  }

  has(input: Request) {
    return !!this.lookup(input)
  }

  /** Validate the original before yielding any bytes so a broken local copy
   * can fall back to the connector without splicing two different files. */
  private async verified(input: Request, signal: AbortSignal, inline: boolean) {
    let file: FileHandle | undefined
    let saved: Saved | undefined
    try {
      saved = this.lookup(input)
      if (!saved) return
      if (inline && saved.bytes > CONTEXT_RESOURCE_LIMIT)
        throw new AgentMuxError('Preview limited to 8 MiB. Use Save to download the entire attachment.', 'CONTROL_UNAVAILABLE')
      file = await open(join(this.folder, saved.file), constants.O_RDONLY | constants.O_NOFOLLOW)
      const stat = await file.stat()
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== saved.bytes) throw new MediaStorageError()
      const hash = createHash('sha256')
      const parts: Buffer[] = []
      for await (const block of blocks(file, saved.bytes, signal)) {
        hash.update(block)
        if (inline) parts.push(block)
      }
      if (hash.digest('hex') !== saved.digest) {
        this.discard(saved.file)
        throw new MediaStorageError()
      }
      return { file, saved, parts }
    } catch (error) {
      await file?.close().catch(() => {})
      signal.throwIfAborted()
      if (error instanceof AgentMuxError && !(error instanceof MediaStorageError)) throw error
      return undefined
    }
  }

  async inline(input: Request, signal: AbortSignal) {
    const local = await this.verified(input, signal, true)
    if (!local) return
    await local.file.close().catch(() => {})
    return Buffer.concat(local.parts, local.saved.bytes)
  }

  async open(input: Request, signal: AbortSignal) {
    const local = await this.verified(input, signal, false)
    if (!local) return
    const { file, saved } = local
    return (async function* () {
      const hash = createHash('sha256')
      try {
        for await (const part of blocks(file, saved.bytes, signal)) {
          hash.update(part)
          yield part
        }
        if (hash.digest('hex') !== saved.digest) throw new MediaStorageError()
      } finally { await file.close().catch(() => {}) }
    })()
  }

  async save(input: Request, bytes: AsyncIterable<Uint8Array>, check: () => number, signal: AbortSignal) {
    signal = AbortSignal.any([signal, this.stop.signal])
    signal.throwIfAborted()
    const key = sourceKey(input.source)
    const available = check()
    if (this.has(input)) return
    const used = this.usage(input.source).usedBytes
    if (used >= available) throw new MediaQuotaError()
    await mkdir(this.folder, { mode: 0o700 }).catch(error => {
      if (error.code !== 'EEXIST') storage(error)
    })
    if (!this.privateFolder()) throw new MediaStorageError()
    await headroom(this.folder, 1)
    signal.throwIfAborted()
    if (!this.exists()) {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.db.exec(schema)
        this.db.exec('COMMIT')
        this.installed = true
      } catch (error) {
        if (this.db.isTransaction) this.db.exec('ROLLBACK')
        storage(error)
      }
    }
    const name = randomUUID().replaceAll('-', '')
    const path = join(this.folder, name)
    let file: FileHandle | undefined
    let size = 0, published = false
    let lease = Date.now() + stagingLifetime
    const hash = createHash('sha256')
    this.db.prepare('INSERT INTO personal_media_gc VALUES (?,?)').run(name, lease)
    try {
      file = await open(path, 'wx', 0o600).catch(storage)
      signal.throwIfAborted()
      check()
      for await (const part of bytes) {
        signal.throwIfAborted()
        if (!(part instanceof Uint8Array) || !part.length || part.length > CONTEXT_RESOURCE_CHUNK_LIMIT)
          throw new MediaStorageError()
        await headroom(this.folder, part.length)
        signal.throwIfAborted()
        const quota = check()
        const pending = (this.reserved.get(key) ?? 0) + part.length
        if (used + pending > quota) throw new MediaQuotaError()
        this.reserved.set(key, pending)
        size += part.length
        if (lease < Date.now() + stagingLifetime / 2) {
          lease = Date.now() + stagingLifetime
          if (!this.db.prepare('UPDATE personal_media_gc SET lease=? WHERE file=? AND lease>0').run(lease, name).changes)
            throw new MediaStorageError()
        }
        for (let offset = 0; offset < part.length;) {
          const { bytesWritten } = await file.write(part, offset, part.length - offset).catch(storage)
          if (!bytesWritten) throw new MediaStorageError()
          offset += bytesWritten
        }
        hash.update(part)
      }
      if (!size) throw new MediaStorageError()
      await file.sync().catch(storage)
      await file.close().catch(storage)
      if (process.platform !== 'win32') {
        const directory = await open(this.folder, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY).catch(storage)
        try { await directory.sync().catch(storage) }
        finally { await directory.close().catch(() => {}) }
      }
      signal.throwIfAborted()
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const quota = check()
        if (this.usage(input.source).usedBytes + size > quota) throw new MediaQuotaError()
        published = !!this.db.prepare(`INSERT INTO personal_media_files VALUES (?,?,?,?,?,?)
          ON CONFLICT(source,seq,resource) DO NOTHING`)
          .run(key, input.sequence, input.resourceId, name, size, hash.digest('hex')).changes
        if (published && !this.db.prepare('DELETE FROM personal_media_gc WHERE file=? AND lease>0').run(name).changes)
          throw new MediaStorageError()
        this.db.exec('COMMIT')
      } catch (error) {
        published = false
        if (this.db.isTransaction) this.db.exec('ROLLBACK')
        throw error
      }
    } finally {
      const remaining = (this.reserved.get(key) ?? 0) - size
      if (remaining) this.reserved.set(key, remaining)
      else this.reserved.delete(key)
      if (!published) {
        await file?.close().catch(() => {})
        try {
          if (file && this.privateFolder()) await unlink(path)
          this.db.prepare('DELETE FROM personal_media_gc WHERE file=?').run(name)
        } catch { /* Recovery can retire a stranded staging file. */ }
      }
    }
  }

  // Invalidation commits with the original message. Only then may an
  // independent reader unlink files, including interrupted staging writes.
  cleanup(reopening = false) {
    if (this.stop.signal.aborted || !this.installed && !reopening) return
    if (this.cleaning) { this.again = true; return }
    this.cleaning = true
    setImmediate(() => {
      this.again = false
      void this.removeExpired().catch(() => {}).finally(() => {
        this.cleaning = false
        if (this.again) this.cleanup()
      })
    })
  }

  private async removeExpired() {
    if (this.stop.signal.aborted || !this.exists()) return
    const now = Date.now()
    if (!this.db.prepare('SELECT 1 FROM personal_media_gc WHERE lease<=? LIMIT 1').get(now)) return
    this.db.prepare('UPDATE personal_media_gc SET lease=0 WHERE lease>0 AND lease<=?').run(now)
    let after = ''
    while (!this.stop.signal.aborted) {
      const rows = this.db.prepare('SELECT file FROM personal_media_gc WHERE lease=0 AND file>? ORDER BY file LIMIT 32').all(after)
      if (!rows.length || !this.privateFolder()) return
      for (const row of rows) {
        if (this.stop.signal.aborted) return
        after = String(row.file)
        if (!validName(after)) continue
        try { await unlink(join(this.folder, after)) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') continue }
        this.db.prepare('DELETE FROM personal_media_gc WHERE file=? AND lease=0').run(after)
      }
    }
  }

  close() { this.stop.abort() }
}
