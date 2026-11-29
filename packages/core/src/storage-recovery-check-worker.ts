import { createHash } from 'node:crypto'
import { readSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'

if (typeof workerData === 'number') {
  // The parent holds the original descriptor through worker exit. A single
  // buffer bounds allocation even when the captured history spans gigabytes.
  const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024)
  let bytes = 0
  for (;;) {
    const count = readSync(workerData, buffer, 0, buffer.length, bytes)
    if (!count) break
    hash.update(buffer.subarray(0, count))
    bytes += count
  }
  parentPort!.postMessage({ bytes, sha256: hash.digest('hex') })
} else {
  const db = new DatabaseSync(workerData, { readOnly: true })
  try {
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
      throw new Error('The SQLite recovery copy failed its integrity check.')
  } finally { db.close() }
  parentPort!.postMessage(true)
}
