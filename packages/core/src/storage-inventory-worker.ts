import { createRequire } from 'node:module'
import { parentPort, workerData } from 'node:worker_threads'
import { scanStorage, type StorageScope } from './storage-scan.js'

// Match the recovery verifier's utility QoS. Background priority can stall
// explicit measurements for minutes. Never promote an inherited lower QoS.
if (process.platform === 'darwin') {
  try {
    const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi')
    const lib = koffi.load('/usr/lib/libSystem.B.dylib')
    const current = lib.func('unsigned int qos_class_self(void)')()
    if (current !== 0x09 && current !== 0x11) lib.func('int pthread_set_qos_class_self_np(unsigned int, int)')(0x11, 0)
  } catch { /* Measurement remains available without native extensions. */ }
}
const port = parentPort!
port.postMessage(scanStorage(workerData as StorageScope, files => port.postMessage(files)))
