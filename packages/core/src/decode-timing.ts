import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { defaultAgentMuxRuntimeDirectory } from './runtime-paths.js'
import { OUTPUT_WINDOW_MS } from './output-throughput.js'

// The managed backend, history owner and Desktop sampler can be different
// processes. Only a response digest and two numbers cross that boundary.
// This disposable cache never carries a transcript, a Run ID or a credential.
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
const validMs = (ms: unknown): ms is number => typeof ms === 'number' && Number.isFinite(ms) && ms > 0

/** Best effort only. No retries, waiting for locks or dependence on a healthy observer. */
export function reportDecodeTiming(key: string, generationMs: number): void {
  if (!validKey(key) || !validMs(generationMs)) return
  try {
    using db = open(false)
    if (!db) return
    // Bound the whole cache, including indices. A conflicting clock makes the
    // response ambiguous until expiry. Identical deliveries are idempotent.
    db.exec(`
      PRAGMA page_size=4096;
      PRAGMA max_page_count=512;
      PRAGMA synchronous=OFF;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS timing (key BLOB PRIMARY KEY, seen INTEGER NOT NULL, ms REAL) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS expiry ON timing(seen);
    `)
    const now = Date.now()
    db.prepare('DELETE FROM timing WHERE seen <= ? OR seen > ?').run(now - OUTPUT_WINDOW_MS, now)
    db.prepare(`INSERT INTO timing VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET ms = NULL WHERE timing.ms != excluded.ms`)
      .run(Buffer.from(key, 'hex'), now, generationMs)
    db.exec('COMMIT')
  } catch { /* Missing coverage is exposed by the matched report count. */ }
}

/** One lazy, indexed reader per projection. Never create a cache on read. */
export function decodeTimings() {
  let database: DatabaseSync | undefined
  let lookup: StatementSync | undefined
  let unavailable = false
  const now = Date.now()
  return {
    get(key: string): number | undefined {
      if (unavailable || !validKey(key)) return
      try {
        if (!lookup) {
          database = open(true)
          if (!database) { unavailable = true; return }
          lookup = database.prepare('SELECT ms FROM timing WHERE key = ? AND seen > ? AND seen <= ?')
        }
        const ms = lookup.get(Buffer.from(key, 'hex'), now - OUTPUT_WINDOW_MS, now)?.ms
        return validMs(ms) ? ms : undefined
      } catch { unavailable = true; return }
    },
    [Symbol.dispose]() { database?.close() }
  }
}
