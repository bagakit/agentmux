import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, isDocumentOnlyChannel, parseContextSource, type ContextSource, type UserContextChannel,
  type UserContextParamsMap, type UserContextResultMap } from '@agentmux/core'
import { denied, type ContextStore } from '../store.js'
import { sourceKey } from './sources.js'
import { backfillMedia } from './media-backfill.js'
import { MediaQuotaError } from './media-files.js'

type Request = UserContextParamsMap['context.media-archive']
type Status = UserContextResultMap['context.media-archive']
type Policy = { enabled:number; quota:number; revision:number; through:number; problem:string|null }
const defaults: Policy = { enabled:0, quota:512 * 1024 * 1024, revision:0, through:0, problem:null }
function installed(db: DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='media_policies'").get()
}
const schema = `
  CREATE TABLE IF NOT EXISTS media_policies (
    source TEXT PRIMARY KEY REFERENCES personal_sources(source) ON DELETE CASCADE,
    enabled INTEGER NOT NULL, quota INTEGER NOT NULL, revision INTEGER NOT NULL,
    through INTEGER NOT NULL DEFAULT 0, problem TEXT);
  CREATE TRIGGER IF NOT EXISTS stop_media_archive AFTER UPDATE OF enabled,retention ON personal_sources
    WHEN NEW.enabled=0 OR NEW.retention!='full' BEGIN
      UPDATE media_policies SET enabled=0,revision=revision+1,through=0,problem=NULL
        WHERE source=NEW.source AND enabled=1;
    END;
  ${['signals','personal_signals'].map(table => `
    CREATE TRIGGER IF NOT EXISTS refresh_${table}_archive AFTER UPDATE OF data ON ${table}
      WHEN json_extract(NEW.data,'$.resources') IS NOT NULL AND
        json_extract(NEW.data,'$.resources') IS NOT json_extract(OLD.data,'$.resources') BEGIN
      UPDATE media_policies SET through=NEW.seq-1 WHERE source=NEW.source AND enabled=1 AND through>=NEW.seq;
    END;`).join('')}
`
const unavailable = () => new AgentMuxError('Media archiving is unavailable on this Host. Check storage and the original source.', 'CONTROL_UNAVAILABLE')
const changed = () => new AgentMuxError('Media settings changed. Reload this source before saving.', 'INVALID_CONTROL_REQUEST')

// Only source ids and watermarks are queued. SQLite never waits for a download.
// A fresh archive pass starts at the beginning, independent of the two collection cursors.
export class MediaArchives {
  private readonly enabled = new Set<string>()
  private readonly ready = new Map<string,ContextSource>()
  private readonly active = new Map<string,AbortController>()
  private readonly failures = new Map<string,number>()
  private readonly unexpected = new Set<string>()
  private watching = false
  private timer?: NodeJS.Timeout
  private restored = false

  constructor(private readonly store:ContextStore, private readonly channel:(id:string)=>UserContextChannel) {
    if (!store.supportsMediaArchive) return
    store.signal.addEventListener('abort', () => {
      clearTimeout(this.timer)
      this.ready.clear()
      for (const task of this.active.values()) task.abort()
    }, {once:true})
    this.wake()
  }

  preparing(source:ContextSource) {
    const key = sourceKey(source)
    if (!this.enabled.has(key) || this.unexpected.has(key)) return false
    try {
      const row = this.policy(this.store.mediaDatabase!,key)
      return !!row.enabled && !row.problem && this.store.mediaFiles!.usage(source).usedBytes < row.quota
    } catch { return false } // Preserve normal preview prefetch if the archive is unavailable.
  }

  private watch() {
    if (this.watching) return
    this.watching = true
    this.store.changes.watch(change => {
      if (change.kind !== 'collection' && change.kind !== 'source') return
      const key = sourceKey(change.source)
      if (!this.enabled.has(key)) return
      if (change.kind === 'source') this.active.get(key)?.abort()
      this.queue(key, change.source)
    }, () => {
      this.watching = false
      // A failed change hint can close all readers. Reopen from durable
      // positions and cover any pages committed while no reader was attached.
      this.restored = false
      this.wake()
    }, this.store.signal)
  }

  private queue(key:string, source:ContextSource) {
    this.ready.set(key,source)
    this.wake()
  }

  private wake(delay = 20) {
    if (this.timer || this.store.signal.aborted) return
    this.timer = setTimeout(() => {
      delete this.timer
      try { this.tick() }
      catch { this.wake(30_000) } // An unavailable database leaves the persisted policy in place.
    },delay).unref()
  }

  private tick() {
    if (!this.restored) {
      if (this.store.exists) {
        const db = this.store.mediaDatabase
        if (db && installed(db)) {
          for (const { source } of db.prepare('SELECT source FROM media_policies WHERE enabled=1').iterate()) {
            const key = String(source)
            this.enabled.add(key)
            this.ready.set(key,parseContextSource(JSON.parse(key)))
          }
          if (this.enabled.size) this.watch()
        }
      }
      this.restored = true
    }
    for (const [key, source] of this.ready) {
      // Two independent writers keep one stalled account from holding up all sources.
      if (this.active.size >= 2) break
      if (this.active.has(key)) continue
      this.ready.delete(key)
      const stop = new AbortController()
      this.active.set(key,stop)
      void this.step(key, source, stop.signal).catch(() => {
        if (!stop.signal.aborted) this.unexpected.add(key)
      }).finally(() => {
        this.active.delete(key)
        if (this.ready.size) this.wake()
      })
    }
  }

  private policy(db:DatabaseSync,key:string) {
    return (db.prepare('SELECT enabled,quota,revision,through,problem FROM media_policies WHERE source=?')
      .get(key) as Policy|undefined) ?? defaults
  }

  private async step(key:string, source:ContextSource, signal:AbortSignal) {
    const db = this.store.mediaDatabase
    if (!db) return
    const row = this.policy(db,key)
    if (!row.enabled) { this.enabled.delete(key); return }
    if (row.problem === 'full' || row.problem === 'error') return
    const { generation } = this.store.sources.access(source)
    const check = () => {
      signal.throwIfAborted()
      this.store.signal.throwIfAborted()
      if (this.store.sources.access(source,generation).retention !== 'full') denied()
      const current = this.policy(db,key)
      if (!current.enabled || current.revision !== row.revision) throw changed()
      return current.quota
    }
    let next = row.through
    let problem = row.problem
    let more = false
    try {
      check()
      let failed = false
      const through = await backfillMedia(this.store,db,this.channel(source.adapterId),source,row.through,
        check,signal,() => { failed = true })
      check()
      this.unexpected.delete(key)
      if (through === null) return
      next = through
      if (failed) {
        const failures = (this.failures.get(key) ?? 0) + 1
        this.failures.set(key,failures)
        problem = failures >= 3 ? 'error' : 'partial'
      } else this.failures.delete(key)
      more = problem !== 'error'
    } catch (error) {
      if (signal.aborted) return
      problem = error instanceof MediaQuotaError ? 'full' : 'error'
    }
    const result = db.prepare('UPDATE media_policies SET through=?,problem=? WHERE source=? AND enabled=1 AND revision=? AND through=?')
      .run(next,problem,key,row.revision,row.through)
    if (more && result.changes) this.queue(key,source)
  }

  call({source,update,rescan}:Request):Status {
    const db = this.store.mediaDatabase
    if (!db) throw unavailable()
    const key = sourceKey(source)
    this.store.sources.info(source)
    if (update && !installed(db)) db.exec(schema)
    let row = installed(db) ? this.policy(db,key) : defaults
    if (update || rescan) {
      const enabled = update?.enabled ?? !!row.enabled
      if (rescan && !enabled) throw changed()
      if (enabled) {
        if (this.store.sources.access(source).retention !== 'full') denied()
        const adapter = this.channel(source.adapterId)
        if (!adapter.messageParts || !adapter.streamResource || isDocumentOnlyChannel(adapter.capabilities)) throw unavailable()
      }
      const expected = update?.expectedRevision ?? row.revision
      if (row.revision !== expected) throw changed()
      // Recheck policy and revision together, without keeping a transaction open for any file I/O.
      const result = db.prepare(`INSERT INTO media_policies(source,enabled,quota,revision)
        SELECT source,?,?,1 FROM personal_sources WHERE source=? AND (?=0 OR
          (enabled=1 AND retention='full' AND requires_confirmation=0))
        ON CONFLICT(source) DO UPDATE SET enabled=excluded.enabled,quota=excluded.quota,
          revision=revision+1,through=0,problem=NULL WHERE revision=?`)
        .run(Number(enabled),update?.quotaBytes ?? row.quota,key,Number(enabled),expected)
      if (!result.changes) throw changed()
      this.active.get(key)?.abort()
      this.unexpected.delete(key)
      this.failures.delete(key)
      if (enabled) {
        this.enabled.add(key)
        this.watch()
        this.queue(key,source)
      } else {
        this.enabled.delete(key)
        this.ready.delete(key)
      }
      row = this.policy(db,key)
    }
    const { count, usedBytes } = this.store.mediaFiles!.usage(source)
    const enabled = !!row.enabled
    const running = !this.restored || this.ready.has(key) || this.active.has(key)
    const problem = this.unexpected.has(key) ? 'error' : row.problem
    const state = !enabled ? 'off' : problem === 'full' || usedBytes >= row.quota ? 'full'
      : problem === 'error' ? 'error' : running ? 'running' : problem ? 'error' : 'idle'
    return { source,enabled,quotaBytes:row.quota,revision:row.revision,count,usedBytes,state,
      ...(enabled && state === 'full' && {issue:'The next original may exceed the remaining space. Check the limit and free disk space.'}),
      ...(enabled && problem && state !== 'full' && { issue:'Some originals could not be archived. Check the account, connection and free space, then scan again.' }) }
  }
}
