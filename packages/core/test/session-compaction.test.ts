import { expect, it, vi, type TestContext } from 'vitest'
import { statfsSync } from 'node:fs'
import { mkdtemp, readFile, readlink, readdir, realpath, rm, stat, writeFile, open, unlink, symlink, rename, link } from 'node:fs/promises'
import * as session from '../src/agent-session-database.js'
import * as directoryWrite from '../src/directory-write.js'
import * as snapshots from '../src/storage-snapshot.js'
import * as nativeFiles from '../src/native-file-clone.js'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { compactSessionDatabase } from '../src/session-compaction.js'
import { capturedStorageRecords, capturedStorageSession } from './helpers/captured-history-fixture.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'

vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, statfsSync: vi.fn(fs.statfsSync) }
})

const test = it.runIf(process.platform === 'darwin')
async function fixture(t: TestContext, padding = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'session-compact-')))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const logical = join(root, 'agent-sessions.json'), physical = join(root, 'agent-sessions.sqlite')
  const owner = join(root, 'semantic-owner.lock')
  await writeFile(owner, '', { mode: 0o600 })
  const store = new AgentMuxFileAgentSessionStore(logical)
  const session = capturedStorageSession(root)
  await store.compareAndSwap(null, session)
  const id = session.agentSessionId
  for (const item of capturedStorageRecords(3, 4096))
    await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
  // Only the fixture recreates the old layout. Give the historical writer
  // non-contiguous rowids plus a real, persistent cursor over those rows.
  const db = new DatabaseSync(physical)
  try {
    db.exec('PRAGMA auto_vacuum=NONE; VACUUM')
    db.exec(`CREATE TABLE cursor_source(id TEXT PRIMARY KEY, value BLOB);
      INSERT INTO cursor_source(rowid,id,value) VALUES (29,'first',x'ff00'),(307,'second',x'65');
      CREATE TABLE cursor_cut(after_id INTEGER); INSERT INTO cursor_cut VALUES (29)`)
    if (padding) db.exec('CREATE TABLE previous_load(x); INSERT INTO previous_load VALUES(zeroblob(4194304)); DROP TABLE previous_load')
  } finally { db.close() }
  const history = () => new AgentMuxFileAgentSessionStore(logical).readCapturedHistory(id, { limit: 20 })
  const args = ['storage', 'session', 'compact', '--state-directory', root, '--apply-offline']
  const cli = (extra: NodeJS.ProcessEnv = {}, prefix: string[] = []) =>
    runSourceObjectCli([...prefix, ...args], objectCliEnvironment(root, { HOME: root, ...extra }), '', 30000)
  return { root, logical, physical, owner, history, cli, before: await readFile(physical) }
}

test('the real offline CLI releases old allocation and preserves the original history and cursor', async t => {
  const f = await fixture(t)
  const old = await f.history(), before = await stat(f.physical)
  const result = await f.cli()
  expect(result.code, result.stderr + result.stdout).toBe(0)
  const receipt = JSON.parse(result.stdout).result
  expect(receipt).toMatchObject({ status: 'compacted', before: { incremental: false }, after: { incremental: true } })
  const after = await stat(f.physical)
  expect(after.blocks * 512).toBeLessThan(before.blocks * 512 - 3 * 1024 * 1024)
  expect(receipt.allocationReductionBytes).toBeGreaterThan(3 * 1024 * 1024)
  Object.assign(t.task.meta, receipt)
  expect(await readlink(f.logical)).toBe('agent-sessions.sqlite')
  expect(await f.history()).toEqual(old)
  const reader = new DatabaseSync(f.physical, { readOnly: true })
  try {
    expect(reader.prepare('SELECT id FROM cursor_source WHERE rowid>(SELECT after_id FROM cursor_cut)').all()).toEqual([{ id: 'second' }])
  } finally { reader.close() }
  expect((await compactSessionDatabase(f.root, true)).status).toBe('already-incremental')
  expect((await readdir(f.root)).filter(n => n.includes('.compact-'))).toEqual([])
})

test('a live owner, writer or even an idle independent reader prevents replacement', async t => {
  const f = await fixture(t)
  const native = createRequire(import.meta.url)('fs-native-extensions')
  for (const path of [f.owner, f.logical + '.lock']) {
    const held = await open(path, 'r+')
    try {
      expect(native.tryLock(held.fd)).toBe(true)
      await expect(compactSessionDatabase(f.root, true)).rejects.toMatchObject({ code: 'RUNTIME_OWNER_BUSY' })
    } finally { await held.close() }
  }
  const db = new DatabaseSync(f.physical, { readOnly: true })
  try {
    const result = await f.cli()
    expect(result.code).not.toBe(0)
    expect(result.stderr + result.stdout).toContain('RUNTIME_OWNER_BUSY')
  } finally { db.close() }
  expect((await readFile(f.physical)).equals(f.before)).toBe(true)
})

test('read-only inspection, no gain and a foreign marker leave the original file untouched', async t => {
  const f = await fixture(t, false)
  expect((await compactSessionDatabase(f.root, false)).status).toBe('inspected')
  expect((await compactSessionDatabase(f.root, true)).status).toBe('no-gain')
  await writeFile(f.logical + '.sqlite-identity.original', 'other')
  await expect(compactSessionDatabase(f.root, true)).rejects.toBeDefined()
  expect((await readFile(f.physical)).equals(f.before)).toBe(true)
})

test('managed callers and explicit endpoints cannot start offline maintenance', async t => {
  const f = await fixture(t)
  for (const result of [await f.cli({ AGENTMUX_AGENT_SESSION_ID: 'agent', AGENTMUX_AGENT_CAPABILITY: 'untrusted' }),
    await f.cli({ AGENTMUX_RPC_ENDPOINT: 'unix:' + join(f.root, 'inherited.sock') }),
    await f.cli({}, ['--endpoint', 'unix:' + join(f.root, 'empty.sock')])]) {
    expect(result.code).not.toBe(0)
    expect(result.stderr + result.stdout).toContain('CONTROL_PERMISSION_DENIED')
  }
  expect((await readFile(f.physical)).equals(f.before)).toBe(true)
})

test('after interruption only the original registered scratch file is reclaimed', async t => {
  const f = await fixture(t)
  const id = await readFile(f.logical + '.sqlite-identity', 'utf8')
  const prefix = join(f.root, '.agent-sessions.compact-' + id)
  const old = prefix + '.123.456.789'
  await writeFile(old, 'foreign', { mode: 0o600 })
  // A kill between link and unlink leaves two names for a zero-byte
  // reservation. Neither name authorizes discarding a second reference.
  const empty = join(f.root, 'empty-reserve')
  await writeFile(empty, '', { mode: 0o600 })
  const pending = await stat(empty, { bigint: true })
  const twin = prefix + '.' + [pending.dev, pending.ino, pending.birthtimeNs].join('.')
  await link(empty, twin)
  const start = join(f.root, 'interrupted')
  await writeFile(start, 'partial', { mode: 0o600 })
  const st = await stat(start, { bigint: true })
  const owned = prefix + '.' + [st.dev, st.ino, st.birthtimeNs].join('.')
  await rename(start, owned)
  expect((await compactSessionDatabase(f.root, true)).status).toBe('compacted')
  expect(await readFile(old, 'utf8')).toBe('foreign')
  expect((await stat(twin)).nlink).toBe(2)
  await expect(stat(owned)).rejects.toMatchObject({ code: 'ENOENT' })
})

test('a retry confirms a previously unconfirmed publication without replacing the file twice', async t => {
  const f = await fixture(t)
  const sync = vi.spyOn(directoryWrite, 'syncDirectoryWriteParent').mockRejectedValueOnce(new Error('sync failed'))
  try {
    await expect(compactSessionDatabase(f.root, true)).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_DURABILITY_UNCONFIRMED' })
    const published = await stat(f.physical)
    expect((await compactSessionDatabase(f.root, true)).status).toBe('already-incremental')
    expect(sync).toHaveBeenCalledTimes(2)
    expect((await stat(f.physical)).ino).toBe(published.ino)
  } finally { sync.mockRestore() }
})

test('an APFS recovery clone prevents a losing rewrite until its final reference is released', async t => {
  const f = await fixture(t)
  const clone = join(f.root, 'held-recovery')
  const db = new DatabaseSync(f.physical)
  try { db.exec('CREATE TABLE kept(b); INSERT INTO kept VALUES (zeroblob(1048576))') }
  finally { db.close() }
  const original = await readFile(f.physical)
  const source = await open(f.physical, 'r')
  try { await nativeFiles.cloneNativeFile(source, f.root, 'held-recovery') }
  finally { await source.close() }
  const writer = new DatabaseSync(f.physical)
  try { writer.exec('CREATE TABLE later(a)') } finally { writer.close() }
  const current = await readFile(f.physical)
  const shared = await compactSessionDatabase(f.root, true)
  expect(shared.status).toBe('shared')
  if (!('payloadLowerBoundBytes' in shared)) throw new Error('Expected a measured APFS bound')
  // A table total would process the entire MiB even after the first few
  // pages prove that the candidate cannot fit in this file's private bytes.
  expect(shared.privateBytes).toBeGreaterThan(0)
  expect(shared.payloadLowerBoundBytes).toBeGreaterThanOrEqual(shared.privateBytes!)
  expect(shared.payloadLowerBoundBytes! - shared.privateBytes!).toBeLessThan(4096)
  expect((await readFile(f.physical)).equals(current)).toBe(true)
  expect((await readFile(clone)).equals(original)).toBe(true)
  await unlink(clone)
  const recovered = await compactSessionDatabase(f.root, true)
  expect(recovered.status).toBe('compacted')
  Object.assign(t.task.meta, { shared, recovered })
})

test('inspection rejects an indirect marker and a WAL database without creating sidecars', async t => {
  const f = await fixture(t)
  const marker = f.logical + '.sqlite-identity'
  await rename(marker, marker + '.moved')
  await symlink(marker + '.moved', marker)
  await expect(compactSessionDatabase(f.root, false)).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_UNAVAILABLE' })
  await unlink(marker)
  await rename(marker + '.moved', marker)
  const db = new DatabaseSync(f.physical)
  try { db.exec('PRAGMA journal_mode=WAL') } finally { db.close() }
  const names = await readdir(f.root)
  expect(names).not.toContain('agent-sessions.sqlite-shm')
  for (const apply of [false, true]) {
    await expect(compactSessionDatabase(f.root, apply)).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_UNAVAILABLE' })
    expect((await readdir(f.root)).sort()).toEqual(names.sort())
  }
})

test('a full disk and concurrent SQLite access report distinct retry causes and preserve the original', async t => {
  const f = await fixture(t)
  const space = vi.spyOn(snapshots, 'requireRecoverySpace')
  const extents = vi.spyOn(nativeFiles, 'darwinPrivateBytes')
  try {
    space.mockRejectedValueOnce({ code: 'ENOSPC' }).mockRejectedValueOnce({ code: 'ERR_SQLITE_ERROR', errcode: 5 })
    await expect(compactSessionDatabase(f.root, true)).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
    await expect(compactSessionDatabase(f.root, true)).rejects.toMatchObject({ code: 'RUNTIME_OWNER_BUSY' })
    expect((await readFile(f.physical)).equals(f.before)).toBe(true)
    expect(extents).not.toHaveBeenCalled()
  } finally { space.mockRestore(); extents.mockRestore() }
})

test('a change in free space during accounting prevents even the first candidate write', async t => {
  const f = await fixture(t)
  const names = await readdir(f.root)
  let beforeWrite: string[] | undefined
  const extents = vi.spyOn(nativeFiles, 'darwinPrivateBytes')
  const space = vi.spyOn(snapshots, 'requireRecoverySpace')
    .mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
      if (extents.mock.calls.length) beforeWrite = await readdir(f.root)
      throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    })
  try {
    await expect(compactSessionDatabase(f.root, true)).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
    expect(beforeWrite?.sort()).toEqual(names.sort())
    expect((await readFile(f.physical)).equals(f.before)).toBe(true)
  } finally { space.mockRestore(); extents.mockRestore() }
})

test('the shared-file decision stops consuming SQLite pages once retained payload exceeds the private allocation', async t => {
  const f = await fixture(t)
  const read = session.readCurrentSessionDatabase
  let visits = 0
  // Count SQLite's actual evaluations. Materializing every row before the
  // threshold loop must fail even if the reported bound stays the same.
  const openDb = vi.spyOn(session, 'readCurrentSessionDatabase').mockImplementation(async (...args) => {
    const db = await read(...args)
    if (!db) throw new Error('Missing fixture database')
    db.function('visit', value => { visits++; return value })
    db.exec(`CREATE VIRTUAL TABLE temp.pages USING dbstat(main);
      CREATE TEMP VIEW dbstat AS SELECT name, aggregate, visit(payload) AS payload FROM pages`)
    return db
  })
  const allocation = vi.spyOn(nativeFiles, 'darwinPrivateBytes').mockReturnValue(48n * 1024n)
  const observed = []
  try {
    for (const count of [64, 1024]) {
      const writer = new DatabaseSync(f.physical)
      try {
        writer.exec(`CREATE TABLE IF NOT EXISTS payloads(data);
          WITH RECURSIVE items(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM items WHERE i<${count})
          INSERT INTO payloads SELECT zeroblob(3000) FROM items`)
      } finally { writer.close() }
      visits = 0
      const result = await compactSessionDatabase(f.root, true)
      expect(result.status).toBe('shared')
      expect(visits).toBeGreaterThan(0)
      observed.push(visits)
    }
    expect(observed[1]).toBeLessThanOrEqual(observed[0]! + 4)
    Object.assign(t.task.meta, { payloadEvaluations: observed })
    allocation.mockReturnValue(0n)
    visits = 0
    expect((await compactSessionDatabase(f.root, true)).status).toBe('shared')
    expect(visits).toBe(0)
  } finally { openDb.mockRestore(); allocation.mockRestore() }
})

test('inspection explains the same-volume shortfall without probing extents or staging a file', async t => {
  const f = await fixture(t)
  const reserve = vi.spyOn(snapshots, 'recoveryReserve').mockReturnValue(1n << 50n)
  const extents = vi.spyOn(nativeFiles, 'darwinPrivateBytes')
  const names = await readdir(f.root)
  try {
    const receipt = await compactSessionDatabase(f.root, false)
    if (!('preflight' in receipt) || receipt.preflight?.status !== 'insufficient-space') throw new Error('Missing space decision')
    const { requiredAvailableBytes, availableBytes, shortfallBytes } = receipt.preflight
    expect(requiredAvailableBytes).toBe(f.before.length + 2 ** 50)
    expect(shortfallBytes).toBe(requiredAvailableBytes - availableBytes)
    expect(extents).not.toHaveBeenCalled()
    expect((await readdir(f.root)).sort()).toEqual(names.sort())
    expect((await readFile(f.physical)).equals(f.before)).toBe(true)
  } finally { reserve.mockRestore(); extents.mockRestore() }
})

test('a failed volume probe leaves SQLite inspection available and cannot authorize offline compaction', async t => {
  const f = await fixture(t)
  const fail = () => { throw new Error('volume unavailable') }
  vi.mocked(statfsSync).mockImplementationOnce(fail)
  const receipt = await compactSessionDatabase(f.root, false)
  expect(receipt).toMatchObject({ status: 'inspected', fileBytes: f.before.length, incremental: false })
  expect(receipt).toHaveProperty('preflight', { status: 'unconfirmed' })
  vi.mocked(statfsSync).mockImplementationOnce(fail)
  await expect(compactSessionDatabase(f.root, true)).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_UNAVAILABLE' })
  expect((await readFile(f.physical)).equals(f.before)).toBe(true)
})

test('losing an optional private allocation probe preserves the read-only SQLite observation', async t => {
  const f = await fixture(t)
  const extents = vi.spyOn(nativeFiles, 'darwinPrivateBytes').mockImplementation(() => { throw new Error('probe failed') })
  try {
    expect(await compactSessionDatabase(f.root, false)).toMatchObject({
      status: 'inspected', fileBytes: f.before.length, incremental: false, preflight: { status: 'unconfirmed' }
    })
    expect((await readFile(f.physical)).equals(f.before)).toBe(true)
  } finally { extents.mockRestore() }
})

test('the source CLI reports private allocation separately and never promises an online gain', async t => {
  const f = await fixture(t)
  const args = ['storage', 'session', 'compact', '--state-directory', f.root]
  const result = await runSourceObjectCli(args, objectCliEnvironment(f.root, { HOME: f.root }), '', 30000)
  expect(result.code, result.stderr + result.stdout).toBe(0)
  const receipt = JSON.parse(result.stdout).result
  expect(receipt).toMatchObject({ status: 'inspected', incremental: false, preflight: {
    status: 'offline-check-required', requiredAvailableBytes: f.before.length + 64 * 1024 * 1024, shortfallBytes: 0
  } })
  expect(receipt.preflight.privateBytes + receipt.preflight.sharedBytes).toBe(receipt.allocatedBytes)
  expect(receipt.allocationReductionBytes).toBeUndefined()
  Object.assign(t.task.meta, receipt)
  expect((await readFile(f.physical)).equals(f.before)).toBe(true)
})

test('reclaims a bounded existing incremental freelist offline without copying or splitting a retained clone', async t => {
  const f = await fixture(t)
  expect((await compactSessionDatabase(f.root, true)).status).toBe('compacted')
  const db = new DatabaseSync(f.physical)
  try { db.exec('CREATE TABLE old_load(x); INSERT INTO old_load VALUES(zeroblob(4194304)); DROP TABLE old_load') }
  finally { db.close() }
  const old = await f.history(), before = await stat(f.physical)
  const original = await readFile(f.physical)
  const clone = join(f.root, 'retained')
  const held = await open(f.physical, 'r')
  try { await nativeFiles.cloneNativeFile(held, f.root, 'retained') } finally { await held.close() }
  const shared = await compactSessionDatabase(f.root, false)
  expect(shared).toMatchObject({ status: 'inspected', incremental: true, preflight: { status: 'shared' } })
  expect((await compactSessionDatabase(f.root, true)).status).toBe('shared')
  expect((await readFile(clone)).equals(original)).toBe(true)
  expect((await readFile(f.physical)).equals(original)).toBe(true)
  await unlink(clone)
  const receipt = await compactSessionDatabase(f.root, true)
  expect(receipt.status).toBe('reclaimed')
  if (!('after' in receipt) || !receipt.after) throw new Error('Missing reclamation receipt')
  const after = await stat(f.physical)
  expect(after.ino).toBe(before.ino)
  expect(receipt.before.freePageBytes - receipt.after.freePageBytes).toBe(256 * receipt.before.pageSize)
  expect(after.size).toBeLessThan(before.size)
  expect(receipt.allocationReductionBytes).toBe((before.blocks - after.blocks) * 512)
  expect(receipt.allocationReductionBytes).toBeGreaterThan(0)
  expect(await f.history()).toEqual(old)
  Object.assign(t.task.meta, { shared, receipt })
})
