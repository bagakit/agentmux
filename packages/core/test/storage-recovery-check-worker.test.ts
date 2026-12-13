import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { getPriority, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'

const darwin = process.platform === 'darwin'
const hostQoS = darwin ? (createRequire(import.meta.url)('koffi') as typeof import('koffi'))
  .load('/usr/lib/libSystem.B.dylib').func('unsigned int qos_class_self(void)') : () => null

// Sample the real worker inside its first read or SQLite statement. Neither the
// worker's own status nor a call to the priority setter proves the active QoS.
const probe = `
  import { createRequire, syncBuiltinESMExports } from 'node:module'
  import fs from 'node:fs'
  import { getPriority } from 'node:os'
  import { DatabaseSync } from 'node:sqlite'
  import { parentPort, workerData } from 'node:worker_threads'
  const require = createRequire(${JSON.stringify(import.meta.url)})
  const koffi = process.platform === 'darwin' && require('koffi')
  const lib = koffi && koffi.load('/usr/lib/libSystem.B.dylib')
  const qos = lib ? lib.func('unsigned int qos_class_self(void)') : () => null
  if (workerData.scenario === 'background') lib.func('int pthread_set_qos_class_self_np(unsigned int, int)')(9, 0)
  const before = qos()
  if (workerData.scenario === 'unavailable') koffi.load = () => { throw Error('unavailable') }
  if (workerData.scenario === 'refused') koffi.load = () => ({ func: () => () => 1 })
  process.on('warning', warning => {
    if (warning.code === 'RECOVERY_CHECK_PRIORITY_UNAVAILABLE') parentPort.postMessage(warning.code)
  })
  let sampled = false
  function sample() {
    if (!sampled) parentPort.postMessage({ before, during: qos(), nice: getPriority() })
    sampled = true
  }
  const read = fs.readSync, prepare = DatabaseSync.prototype.prepare
  fs.readSync = function (...args) { if (args[0] === workerData.input) sample(); return read(...args) }
  DatabaseSync.prototype.prepare = function (...args) { sample(); return prepare.apply(this, args) }
  syncBuiltinESMExports()
`

type Scenario = 'automatic' | 'explicit' | 'background' | 'unavailable' | 'refused'
async function check(input: number | string, scenario: Scenario) {
  const nice = getPriority(), qos = hostQoS()
  const worker = new Worker(new URL('../src/storage-recovery-check-worker.ts', import.meta.url), {
    workerData: { input, automatic: scenario !== 'explicit', scenario }, stderr: true,
    execArgv: ['--import', 'data:text/javascript,' + encodeURIComponent(probe)]
  })
  worker.stderr.resume()
  const messages: unknown[] = []
  worker.on('message', value => messages.push(value))
  expect(await once(worker, 'exit')).toEqual([0])
  expect([hostQoS(), getPriority()]).toEqual([qos, nice])
  const [sample, result, ...warnings] = messages
  const before = (sample as { before: number | null }).before
  if (scenario === 'background') expect(before).toBe(9)
  const during = darwin && scenario === 'automatic' && before !== 9 ? 17 : before
  expect(sample).toEqual({ before, during, nice })
  expect(warnings).toEqual(['unavailable', 'refused'].includes(scenario) ? ['RECOVERY_CHECK_PRIORITY_UNAVAILABLE'] : [])
  return result
}

it.each<Scenario>(['automatic', 'explicit', ...(darwin ? ['background', 'unavailable', 'refused'] as const : [])])(
  'checks the real SQLite and held descriptor at the expected thread priority (%s)', async scenario => {
    const root = await mkdtemp(join(tmpdir(), 'amx-check-priority-')), path = join(root, 'cut.sqlite')
    try {
      const db = new DatabaseSync(path)
      try { db.exec('CREATE TABLE record(value BLOB); INSERT INTO record VALUES(zeroblob(1048576))') }
      finally { db.close() }
      expect(await check(path, scenario)).toBe(true)
      const file = await open(path, 'r')
      try {
        const bytes = await file.readFile()
        expect(await check(file.fd, scenario)).toEqual({ bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
      } finally { await file.close() }
    } finally { await rm(root, { recursive: true, force: true }) }
  })

it('still refuses an inconsistent SQLite snapshot when the priority request fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-check-invalid-')), path = join(root, 'cut.sqlite')
  try {
    const db = new DatabaseSync(path)
    let offset: number
    try {
      db.exec('CREATE TABLE item(n INTEGER); INSERT INTO item VALUES(1)')
      const page = db.prepare("SELECT rootpage FROM sqlite_schema WHERE name='item'").get()!
      offset = (Number(page.rootpage) - 1) * Number(db.prepare('PRAGMA page_size').get()!.page_size)
    } finally { db.close() }
    // Corrupt the table's b-tree page type while leaving SQLite's database header readable.
    const file = await open(path, 'r+')
    try { await file.write(Buffer.of(0), 0, 1, offset) } finally { await file.close() }
    await expect(check(path, darwin ? 'refused' : 'automatic')).rejects.toThrow('failed its integrity check')
  } finally { await rm(root, { recursive: true, force: true }) }
})
