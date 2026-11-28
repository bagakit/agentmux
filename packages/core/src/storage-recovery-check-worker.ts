import { DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'

// Only the recovery owner's private copy crosses this boundary, by path.
const db = new DatabaseSync(workerData, { readOnly: true })
try {
  if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
    throw new Error('The SQLite recovery copy failed its integrity check.')
} finally { db.close() }
parentPort!.postMessage(true)
