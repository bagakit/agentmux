import { createHash } from 'node:crypto'
import { readSync } from 'node:fs'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'

// An explicit request may join a running capture. Use Darwin's utility class
// for this worker's synchronous reads without raising an already lower QoS.
function lowerCheckPriority() {
  const utility = 0x11, background = 0x09 // sys/qos.h
  let reason: string
  try {
    const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi')
    const library = koffi.load('/usr/lib/libSystem.B.dylib')
    const current = library.func('unsigned int qos_class_self(void)')()
    if (current === background || current === utility) return
    const status = library.func('int pthread_set_qos_class_self_np(unsigned int qos, int priority)')(utility, 0)
    if (status === 0) return
    reason = `pthread_set_qos_class_self_np returned ${status}`
  } catch { reason = 'Darwin thread QoS functions are unavailable' }
  process.emitWarning(`${reason}. Continuing the automatic recovery check at the current priority.`,
    { code: 'RECOVERY_CHECK_PRIORITY_UNAVAILABLE' })
}

const { input, automatic }: { input: number | string; automatic: boolean } = workerData
if (!isMainThread && automatic && process.platform === 'darwin') lowerCheckPriority()

if (typeof input === 'number') {
  // The parent holds the original descriptor through worker exit. A single
  // buffer bounds allocation even when the captured history spans gigabytes.
  const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024)
  let bytes = 0
  for (;;) {
    const count = readSync(input, buffer, 0, buffer.length, bytes)
    if (!count) break
    hash.update(buffer.subarray(0, count))
    bytes += count
  }
  parentPort!.postMessage({ bytes, sha256: hash.digest('hex') })
} else {
  const db = new DatabaseSync(input, { readOnly: true })
  try {
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
      throw new Error('The SQLite recovery copy failed its integrity check.')
  } finally { db.close() }
  parentPort!.postMessage(true)
}
