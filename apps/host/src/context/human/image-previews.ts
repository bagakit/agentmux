import type { DatabaseSync } from 'node:sqlite'
import type { ContextSignal, ContextSource, UserContextParamsMap } from '@agentmux/core'
import { revision, visibility } from './signals.js'
import { sourceKey } from './sources.js'

type Request = UserContextParamsMap['context.resource']
const capacity = 96

// A small FIFO of derived pixels, never originals or permissions. The sequence
// is the exact stored version. Edits, withdrawals and policy changes retire it
// in the same transaction, including writes from a different Host process.
const schema = `
  CREATE TABLE IF NOT EXISTS personal_image_previews (
    source TEXT NOT NULL REFERENCES personal_sources(source) ON DELETE CASCADE,
    seq INTEGER NOT NULL, resource TEXT NOT NULL, generation INTEGER NOT NULL,
    image BLOB NOT NULL CHECK(length(image) <= 262144), UNIQUE(source,seq,resource));
  CREATE TRIGGER IF NOT EXISTS limit_personal_images AFTER INSERT ON personal_image_previews BEGIN
    DELETE FROM personal_image_previews WHERE rowid <=
      (SELECT rowid FROM personal_image_previews ORDER BY rowid DESC LIMIT 1 OFFSET ${capacity});
  END;
  CREATE TRIGGER IF NOT EXISTS expire_source_images AFTER UPDATE OF generation ON personal_sources
    WHEN NEW.generation <> OLD.generation BEGIN
    DELETE FROM personal_image_previews WHERE source=OLD.source;
  END;
  ${['signals','personal_signals'].flatMap(table =>
    ['DELETE','UPDATE OF data'].map((action,index) => `
      CREATE TRIGGER IF NOT EXISTS expire_${table}_images_${index} AFTER ${action} ON ${table} BEGIN
        DELETE FROM personal_image_previews WHERE source=OLD.source AND seq=OLD.seq;
      END;`)).join('')}
`

export class PersonalImagePreviews {
  private ready = false
  constructor(private readonly db: DatabaseSync) {}

  // Keep only exact references, never page bodies. Queued work cannot outgrow
  // the preview cache and never holds a collection slot or a write transaction.
  private readonly pending = new Map<string, () => Promise<void>>()
  private running: string | undefined

  enqueue(source: ContextSource, events: ContextSignal[], generation: number, stopped: AbortSignal,
    request: (entry: Request) => Promise<void>) {
    const selected = new Map(events.filter(event => !event.deleted && !event.retained && event.resources?.length)
      .map(event => [event.id, event]))
    if (!selected.size || stopped.aborted) return
    const key = sourceKey(source)
    const rows = this.db.prepare(`SELECT seq,data FROM ${visibility(undefined, true).table}
      WHERE source=? AND native IN (${Array(selected.size).fill('?').join(',')}) ORDER BY seq`)
      .all(key, ...selected.keys())
    for (const row of rows) {
      const current = JSON.parse(String(row.data)) as ContextSignal
      const event = selected.get(current.id)
      if (!event || current.deleted || current.retained || revision(current) !== revision(event)) continue
      for (const resourceId of event.resources!) {
        if (!current.resources?.includes(resourceId)) continue
        const entry = { source, sequence: Number(row.seq), resourceId, purpose: 'preview' as const }
        const identity = JSON.stringify([key, generation, entry.sequence, resourceId])
        if (this.running === identity || this.pending.has(identity)) continue
        if (this.pending.size >= capacity) this.pending.delete(this.pending.keys().next().value!)
        this.pending.set(identity, () => request(entry))
      }
    }
    if (!this.running) void this.drain(stopped)
  }

  private async drain(stopped: AbortSignal) {
    for (const [key, run] of this.pending) {
      this.pending.delete(key)
      if (stopped.aborted) { this.pending.clear(); break }
      this.running = key
      try { await run() }
      catch { /* A reader can still request the same preview or the original. */ }
      finally { this.running = undefined }
    }
  }

  read({source,sequence,resourceId}: Request, generation: number) {
    try {
      if (!this.ready) {
        this.db.exec(schema)
        this.ready = true
      }
      const row = this.db.prepare(`SELECT image FROM personal_image_previews WHERE source=? AND seq=? AND resource=? AND generation=?`)
        .get(sourceKey(source), sequence, resourceId, generation)
      if (row?.image instanceof Uint8Array) return Buffer.from(row.image)
    } catch { /* A cache miss never disables a healthy connector. */ }
    return undefined
  }

  save({source,sequence,resourceId}: Request, generation: number, bytes: Buffer) {
    if (!this.ready) return
    try {
      // Another writer can invalidate the page after the reader's final check.
      this.db.prepare(`INSERT OR REPLACE INTO personal_image_previews(source,seq,resource,generation,image)
        SELECT source,?,?,generation,? FROM personal_sources p WHERE source=? AND generation=? AND (
          EXISTS(SELECT 1 FROM personal_signals WHERE source=p.source AND seq=?) OR
          EXISTS(SELECT 1 FROM signals WHERE source=p.source AND seq=?))`)
        .run(sequence, resourceId, bytes, sourceKey(source), generation, sequence, sequence)
    } catch { /* Reusable only. The authorized in-memory preview remains valid. */ }
  }
}
