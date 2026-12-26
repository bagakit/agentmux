import { once } from 'node:events'
import { createRequire } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { basename, dirname } from 'node:path'
import { readlinkSync } from 'node:fs'
import { sessionWitnessPath } from './session-continuity.js'
import { canonicalSessionFile } from './agent-session-database.js'

export const currentRunBinding = Symbol('currentRunBinding')
export const terminalInputRevision = Symbol('terminalInputRevision')

// Read one vnode's identity and data generation together. A separate open/close
// of the SQLite file can release another connection's POSIX record locks.
type GetAttributes = (path: string, attrs: Buffer, result: Buffer, size: number, options: number) => number
const attributes = Buffer.alloc(24)
// sys/attr.h, in packed order: RETURNED_ATTRS, DEVID, OBJTYPE, CHGTIME,
// GEN_COUNT and FILEID. ctime also invalidates a permission change.
const common = 0x80000000 + 0x2 + 0x8 + 0x800 + 0x80000 + 0x2000000
attributes.writeUInt16LE(5)
attributes.writeUInt32LE(common, 4)
let get: GetAttributes | undefined
let errno: (() => number) | undefined
let loading: Promise<void> | undefined

// Optional acceleration only. No attachment or input waits for the native
// reader. Until ready, the Store must use its actual indexed ownership read.
export function prepareTerminalInputRevision(): Promise<void> | undefined {
  if (process.platform !== 'darwin') return
  return loading ??= loadReader().catch(() => { /* The indexed ownership check stays available. */ })
}

async function loadReader(): Promise<void> {
  await setImmediate()
  const require = createRequire(import.meta.url)
  const entry = require.resolve('koffi')
  // Even dynamic import performs synchronous filesystem and native loading.
  // Warm the installed package's own entry off-thread, once per process.
  // The worker owns no Run or Store. Its module cache is separate from ours.
  if (!require.cache[entry]?.loaded) {
    const worker = new Worker(entry, { execArgv: [] })
    worker.unref()
    const [code] = await once(worker, 'exit')
    if (code !== 0) return
  }
  const native = require('koffi') as typeof import('koffi')
  errno = native.errno
  get = native.load('/usr/lib/libSystem.B.dylib').func(
    'int getattrlist(const char *path, const void *attributes, void *result, size_t size, unsigned long options)') as GetAttributes
}

function revision(path: string, type = 1): string | undefined {
  if (!get) return
  const result = Buffer.alloc(60)
  // FSOPT_ATTR_CMN_EXTENDED, FSOPT_NOFOLLOW. Only ENOENT proves absence.
  if (get(path, attributes, result, result.length, 0x21) !== 0)
    return errno!() === 2 ? '' : undefined
  if (result.readUInt32LE(0) !== 60 || result.readUInt32LE(4) !== common ||
      result.readUInt32LE(28) !== type || !result.readUInt32LE(48)) return
  return result.toString('hex', 24)
}

// Only a stable observation around a real ownership read can qualify a
// channel. Never retain a SQLite connection, use timestamps as a generation,
// or treat a missing/damaged acknowledged Store as an empty namespace.
export function terminalStoreRevision(path: string, previous?: string): string | undefined {
  if (process.platform !== 'darwin') return
  try {
    const canonical = canonicalSessionFile(path)
    const witness = sessionWitnessPath(path)
    const lifecycle = witness ? revision(witness) : ''
    if (lifecycle === undefined) return
    let database = revision(path)
    let alias = ''
    if (database === undefined && canonical) {
      const link = revision(path, 5)
      if (!link) return
      alias = 'link:' + link + ':'
      // Verify the managed link once per link incarnation. The target
      // itself must also remain the original regular SQLite file.
      if (!previous?.startsWith(alias) && readlinkSync(path) !== basename(canonical)) return
      database = revision(canonical)
      if (!database) return
    }
    if (database === undefined) return
    if (!database) {
      if (lifecycle || revision(path + '.sqlite-identity') !== '' || revision(path + '.sqlite-identity.original') !== '' ||
          (canonical && revision(canonical) !== '')) return
      const directory = revision(dirname(path), 2)
      return directory ? 'empty:' + directory : undefined
    }
    const current = revision(path + '.sqlite-identity')
    const original = revision(path + '.sqlite-identity.original')
    if (!current || !original) return
    // Session databases use DELETE journals. During recovery or a change
    // of journal mode the main file alone is not sufficient evidence.
    for (const name of canonical ? [path, canonical] : [path]) {
      if (revision(name + '-journal') !== '' || revision(name + '-wal') !== '') return
    }
    return alias + database + current + original + lifecycle
  } catch { return undefined }
}
