import { statfs } from 'node:fs/promises'
import { createRequire } from 'node:module'

// Leave space for live Run output, journals and ordinary saves when background
// copies and idle process launches compete on the same volume.
export const backgroundWriteReserveBytes = 512n * 1024n * 1024n

type Sysctl = (name: string, value: Buffer, length: Buffer, input: null, inputLength: number) => number
let sysctl: Sysctl | undefined

// Darwin's own pressure level accounts for reclaimable pages. Free RAM alone
// can't distinguish a healthy file cache from a machine about to start killing jobs.
export function darwinMemoryPressure(): number | undefined {
  if (process.platform !== 'darwin') return
  if (!sysctl) {
    const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi')
    sysctl = koffi.load('/usr/lib/libSystem.B.dylib')
      .func('int sysctlbyname(const char *name, void *value, size_t *length, const void *input, size_t inputLength)') as Sysctl
  }
  const value = Buffer.alloc(4), length = Buffer.alloc(8)
  length.writeBigUInt64LE(4n)
  if (sysctl('kern.memorystatus_vm_pressure_level', value, length, null, 0) === 0 && length.readBigUInt64LE() === 4n) return value.readInt32LE()
}

/** One sample per local owner and dispatch interval. A slow or unavailable
 * advisory probe cannot hold the queue, or accumulate more filesystem reads. */
export function idleStartupPressure(directory: string, intervalMs: number, memory = darwinMemoryPressure,
  volume: (path: string, options: { bigint: true }) => Promise<{ bavail: bigint; bsize: bigint }> = statfs) {
  let next = 0, pending: Promise<boolean> | undefined, reading = false
  return () => {
    const now = performance.now()
    if (pending && now < next) return pending
    next = now + intervalMs
    pending = (async () => {
      try {
        const level = memory()
        if (level === 2 || level === 4) return true
      } catch { /* An unavailable memory counter says nothing about disk space. */ }
      if (reading || !directory) return false
      reading = true
      return await new Promise<boolean>(resolve => {
        const timer = setTimeout(() => resolve(false), intervalMs)
        timer.unref()
        void Promise.resolve().then(() => volume(directory, { bigint: true })).then(facts => {
          resolve(facts.bavail * facts.bsize < backgroundWriteReserveBytes)
        }).catch(() => resolve(false)).finally(() => { reading = false; clearTimeout(timer) })
      })
    })()
    return pending
  }
}
