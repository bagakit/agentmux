import type { DatabaseSync } from 'node:sqlite'

// The archive is append-only, but an edit retires its original sequence,
// which can be anywhere below the cursor. Record just that position. A
// rolled-back write is harmless as the reader only indexes committed rows.
const cursors = new WeakMap<DatabaseSync, { epoch: number; through: number; pending: number[] }>()
const batch = 128
export function noteArchivedVersion(db: DatabaseSync, sequence: number) {
  const cursor = cursors.get(db)
  if (!cursor || sequence <= cursor.through) return
  if (cursor.pending.length >= 2048) cursors.delete(db)
  else cursor.pending.push(sequence)
}

const storeKeys = `INSERT OR IGNORE INTO edit_lookup
  SELECT source, CASE WHEN json_valid(data) THEN json_extract(data,'$.id') END, seq FROM past_signals`

// This connection's optional index contains no message bodies. Its failure
// cannot block a collection transaction or consume the archive's quota.
export function indexVersions(db: DatabaseSync) {
  const epoch = Number(db.prepare('PRAGMA data_version').get()!.data_version)
  let cursor = cursors.get(db)
  if (!cursor || cursor.epoch !== epoch) {
    // Another connection may have retired an older sequence without notice.
    // Revisit the immutable facts in slices, keeping already indexed keys.
    db.exec(`CREATE TEMP TABLE IF NOT EXISTS edit_lookup (
      source TEXT, native TEXT, seq INTEGER, PRIMARY KEY(source,native,seq)) WITHOUT ROWID`)
    cursor = { epoch, through:Number(db.prepare('SELECT max(seq) AS seq FROM past_signals').get()!.seq), pending:[] }
  }
  const state = cursor
  const { through, pending } = state
  const count = Math.min(pending.length,batch)
  let next = through
  if (count) {
    db.prepare(storeKeys+' WHERE seq IN (SELECT value FROM json_each(?))').run(JSON.stringify(pending.slice(0,count)))
  } else if (through) {
    next = Number(db.prepare('SELECT seq FROM past_signals WHERE seq<=? ORDER BY seq DESC LIMIT 1 OFFSET ?')
      .get(through,batch)?.seq ?? 0)
    db.prepare(storeKeys+' WHERE seq>? AND seq<=?').run(next,through)
  }
  // Advance only after the read transaction and its TEMP writes commit.
  return { through:next, ready:pending.length === count, commit() {
    pending.splice(0,count)
    state.through = next
    cursors.set(db,state)
  } }
}
