import type { DatabaseSync } from 'node:sqlite'
import type { UserContextParamsMap } from '@agentmux/core'
import { sourceKey } from './sources.js'

type Request = UserContextParamsMap['context.resource']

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
      (SELECT rowid FROM personal_image_previews ORDER BY rowid DESC LIMIT 1 OFFSET 96);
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
