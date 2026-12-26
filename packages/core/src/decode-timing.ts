import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { defaultAgentMuxRuntimeDirectory } from './runtime-paths.js'
import { OUTPUT_WINDOW_MS } from './output-throughput.js'

// The managed backend, history owner and Desktop sampler can be different
// processes. Only a response digest and its clocks cross that boundary.
// This disposable cache never carries a transcript, a Run ID or a credential.
const RESPONSE_WINDOW_MS = 24 * 60 * 60 * 1000
type ResponseTiming = { generationMs: number; engineMs?: number }

function open(readOnly: boolean) {
  const directory = defaultAgentMuxRuntimeDirectory()
  const root = lstatSync(directory)
  if (!root.isDirectory() || root.uid !== process.getuid?.() || (root.mode & 0o077)) return
  const path = join(directory, 'decode.sqlite')
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (file ? !file.isFile() || file.nlink !== 1 || file.uid !== root.uid : readOnly) return
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
  return new DatabaseSync(path, { readOnly })
}

const validKey = (key: string) => /^[a-f0-9]{64}$/.test(key)
const validMs = (ms: unknown): ms is number => typeof ms === 'number' && ms > 0 && ms <= Number.MAX_SAFE_INTEGER

/** Best effort only. No retries, waiting for locks or dependence on a healthy observer. */
export function reportDecodeTiming(key: string, generationMs: number, engineMs?: number): void {
  if (!validKey(key) || !validMs(generationMs)) return
  try {
    using db = open(false)
    if (!db) return
    // Older writers use a positional three-column INSERT and expire the hot
    // table after five minutes. A reinsert by either writer must keep the
    // original clock and propagate any contradiction via generation_conflict.
    db.exec(`
      PRAGMA page_size=4096;
      PRAGMA max_page_count=512;
      PRAGMA synchronous=OFF;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS timing (key BLOB PRIMARY KEY, seen INTEGER NOT NULL, ms REAL) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS expiry ON timing(seen);
      CREATE TABLE IF NOT EXISTS response (key BLOB PRIMARY KEY, seen INTEGER NOT NULL, ms REAL, engine REAL) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS response_expiry ON response(seen);
      CREATE TRIGGER IF NOT EXISTS generation_conflict AFTER UPDATE OF ms ON timing WHEN NEW.ms IS NULL
        BEGIN UPDATE response SET ms=NULL WHERE key=NEW.key; END;
      CREATE TRIGGER IF NOT EXISTS generation_reinsert AFTER INSERT ON timing
        WHEN EXISTS (SELECT 1 FROM response WHERE key=NEW.key AND seen>NEW.seen-${RESPONSE_WINDOW_MS} AND seen<=NEW.seen)
        BEGIN
          UPDATE timing SET (seen,ms)=(SELECT seen, CASE WHEN ms=NEW.ms THEN ms END FROM response WHERE key=NEW.key)
          WHERE key=NEW.key;
        END;
    `)
    const now = Date.now(), digest = Buffer.from(key, 'hex')
    // Reserve page split headroom. Never count or sort the full cache per report.
    const pressure = db.prepare('SELECT page_count - freelist_count >= 480 AS high FROM pragma_page_count, pragma_freelist_count').get()!.high
    for (const [table, window] of [['timing', OUTPUT_WINDOW_MS], ['response', RESPONSE_WINDOW_MS]] as const) {
      // Two bounded range seeks. Combining both cutoffs with OR scans the entire index.
      db.prepare(`DELETE FROM ${table} WHERE key IN (SELECT key FROM ${table} WHERE seen > ? LIMIT 256)`).run(now)
      if (pressure && (table === 'response' || !db.prepare('SELECT 1 FROM response WHERE seen <= ? LIMIT 1').get(now - OUTPUT_WINDOW_MS))) {
        db.prepare(`DELETE FROM ${table} WHERE key IN (SELECT key FROM ${table} WHERE key != ? ORDER BY seen LIMIT 256)`).run(digest)
      } else db.prepare(`DELETE FROM ${table} WHERE key IN (SELECT key FROM ${table} WHERE seen <= ? LIMIT 256)`).run(now - window)
      db.prepare(`DELETE FROM ${table} WHERE key = ? AND (seen <= ? OR seen > ?)`).run(digest, now - window, now)
    }
    // Healthy backends can outlive an upgrade. While both writers are active,
    // carry their generation-only observations forward in this transaction.
    // Include ties on the newest timestamp. Never refresh or replace evidence.
    if (!pressure) db.prepare(`INSERT INTO response (key, seen, ms)
      SELECT key, seen, ms FROM timing
      WHERE seen >= COALESCE((SELECT max(seen) FROM response WHERE seen <= ?), 0)
        AND seen > ? AND seen <= ? AND key != ?
      ORDER BY seen DESC LIMIT 64
      ON CONFLICT(key) DO NOTHING`).run(now, now - OUTPUT_WINDOW_MS, now, digest)
    db.prepare(`INSERT INTO timing VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET ms = NULL WHERE timing.ms != excluded.ms`)
      .run(digest, now, generationMs)
    // NULL engine means absent; zero marks a contradiction until expiry. A
    // generation-only report cannot clear or contradict an independent clock.
    db.prepare(`INSERT INTO response SELECT key, seen, ms, ? FROM timing WHERE key=?
      ON CONFLICT(key) DO UPDATE SET ms = CASE WHEN response.ms = excluded.ms THEN response.ms END,
        engine = CASE WHEN response.engine != excluded.engine THEN 0 ELSE COALESCE(response.engine, excluded.engine) END
      WHERE response.ms IS NOT excluded.ms OR (excluded.engine IS NOT NULL AND response.engine IS NOT excluded.engine)`)
      .run(validMs(engineMs) && engineMs >= generationMs ? engineMs : null, digest)
    db.exec('COMMIT')
  } catch { /* Missing coverage is exposed by the matched report count. */ }
}

/** One lazy, indexed reader per projection. Never create a cache on read. */
export function decodeTimings() {
  let database: DatabaseSync | undefined
  let lookup: StatementSync | undefined
  let responseLookup: StatementSync | null | undefined
  let unavailable = false
  const now = Date.now()
  function get(key: string): number | undefined {
    if (unavailable || !validKey(key)) return
    try {
      if (!lookup) {
        database ??= open(true)
        if (!database) { unavailable = true; return }
        lookup = database.prepare('SELECT ms FROM timing WHERE key = ? AND seen > ? AND seen <= ?')
      }
      const ms = lookup.get(Buffer.from(key, 'hex'), now - OUTPUT_WINDOW_MS, now)?.ms
      return validMs(ms) ? ms : undefined
    } catch { unavailable = true; return }
  }
  return {
    get,
    response(key: string): ResponseTiming | undefined {
      if (unavailable || !validKey(key)) return
      try {
        database ??= open(true)
        if (!database) { unavailable = true; return }
        if (responseLookup === undefined) responseLookup = database.prepare("SELECT 1 FROM sqlite_schema WHERE name='response'").get()
          ? database.prepare('SELECT ms, engine FROM response WHERE key = ? AND seen > ? AND seen <= ?') : null
        const row = responseLookup?.get(Buffer.from(key, 'hex'), now - RESPONSE_WINDOW_MS, now)
        if (row) {
          if (!validMs(row.ms)) return
          return { generationMs: row.ms, ...(validMs(row.engine) && row.engine >= row.ms ? { engineMs: row.engine } : {}) }
        }
      } catch { unavailable = true; return }
      const generationMs = get(key)
      return generationMs === undefined ? undefined : { generationMs }
    },
    [Symbol.dispose]() { database?.close() }
  }
}
