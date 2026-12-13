import { afterEach, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { chmod, lstat, mkdtemp, open, readdir, readFile, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AgentMuxFileAgentSessionStore, normalizeStoredAgentSession } from '../src/agent-session-store.js'
import { readCurrentSessionDatabase, sessionDatabaseFile } from '../src/agent-session-database.js'
import { AgentMuxStorageRecovery, type RecoveryGeneration } from '../src/storage-recovery.js'
import { sessionRecoverySource } from '../src/storage-recovery-sources.js'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function fixture(unrelatedBytes = 0) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-session-reuse-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'agent-sessions.json'))
  const original = normalizeStoredAgentSession({ kind: 'agent', agentSessionId: 'original-session', providerId: 'claude', executorId: 'proof',
    hostId: 'local', workspacePath: root, run: { runId: 'original-run' }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'binding', hookToken: 'token' })
  await store.compareAndSwap(null, original)
  const mutate = (operation: (db: DatabaseSync) => void) => {
    const db = new DatabaseSync(store.path)
    try { operation(db) } finally { db.close() }
  }
  mutate(db => {
    db.exec("CREATE TABLE original_history (receipt TEXT); INSERT INTO original_history VALUES ('original-ack'); CREATE TABLE unrelated_history (body BLOB)")
    db.prepare('INSERT INTO unrelated_history VALUES (zeroblob(?))').run(unrelatedBytes)
  })
  const source = sessionRecoverySource(store)
  const makeOwner = () => {
    const owner = new AgentMuxStorageRecovery(join(root, 'recovery'), 'original-namespace', [source], 5)
    cleanups.push(() => owner.dispose())
    return owner
  }
  const owner = makeOwner()
  const stagedBytes: number[] = []
  const full = store.captureRecovery.bind(store)
  const captures = vi.spyOn(store, 'captureRecovery').mockImplementation(async output => {
    const cut = await full(output)
    stagedBytes.push((await stat(cut.members.find(member => member.id === 'database')!.file)).size)
    return cut
  })
  const sessionCut = async (generation: RecoveryGeneration) => {
    const { manifest } = await owner.readManifest(generation.generationId)
    return manifest.sources.find(cut => cut.id === source.id)!
  }
  const database = async (generation: RecoveryGeneration) => (await sessionCut(generation)).members.find(member => member.id === 'database')!
  const retainedReceipt = async (generation: RecoveryGeneration) => {
    const db = new DatabaseSync(owner.blobPath((await database(generation)).sha256), { readOnly: true })
    try { return db.prepare('SELECT receipt FROM original_history').get()?.receipt }
    finally { db.close() }
  }
  return { source, store, original, owner, makeOwner, captures, stagedBytes, sessionCut, database, retainedReceipt, mutate }
}

function enableAutomaticCapture() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
}

async function nextAutomatic(owner: AgentMuxStorageRecovery) {
  vi.advanceTimersByTime(30_001)
  expect(owner.status().state).toBe('capturing')
  return await owner.capture({ changedOnly: true })
}

// A second SQLite connection in this process would share SQLite's lock table.
// Ask the kernel from another process whether the writer still owns RESERVED.
function exclusiveProbe(path: string) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite'
    const db = new DatabaseSync(process.argv[1])
    try {
      db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
      db.exec('ROLLBACK')
      console.log('acquired')
    } catch (error) {
      if (error.errcode !== 5) throw error
      console.log('busy')
    } finally { db.close() }
  `, path], { encoding: 'utf8', timeout: 3000 })
  expect(child.status, child.stderr).toBe(0)
  return child.stdout.trim()
}

it('keeps the original SQLite writer lock across committed history and read-only identity reads', async () => {
  const { store, original } = await fixture()
  const writer = new DatabaseSync(store.path)
  try {
    writer.exec('BEGIN IMMEDIATE')
    expect(exclusiveProbe(store.path)).toBe('busy')
    expect((await store.readHistorySourcesPage('', 1))[0]?.agentSessionId).toBe(original.agentSessionId)
    expect(exclusiveProbe(store.path)).toBe('busy')
    const reader = await readCurrentSessionDatabase(store.path, { readOnly: true })
    reader!.close()
    expect(exclusiveProbe(store.path)).toBe('busy')
    writer.exec('ROLLBACK')
    expect(exclusiveProbe(store.path)).toBe('acquired')
  } finally { writer.close() }
})

it.runIf(process.platform === 'darwin')('does not reopen the database for version reuse while the original writer holds its lease', async () => {
  const f = await fixture()
  const baseline = await f.owner.capture()
  const lease = await open(f.store.path + '.lock', 'a+')
  const writer = new DatabaseSync(f.store.path)
  const probes: string[] = []
  const full = f.captures.getMockImplementation()!
  try {
    const native = createRequire(import.meta.url)('fs-native-extensions')
    expect(native.tryLock(lease.fd)).toBe(true)
    writer.exec('BEGIN IMMEDIATE')
    expect(exclusiveProbe(f.store.path)).toBe('busy')
    const incremental = f.source.captureIncremental!.bind(f.source)
    f.source.captureIncremental = (output, reuse, automatic) => incremental(output, async (member, revision) => {
      if (member.id === 'database') probes.push(exclusiveProbe(f.store.path))
      return reuse(member, revision)
    }, automatic)
    f.captures.mockImplementationOnce(async output => {
      probes.push(exclusiveProbe(f.store.path))
      writer.exec("UPDATE original_history SET receipt = 'committed-before-cut'; COMMIT")
      await lease.close()
      return full(output)
    })
    enableAutomaticCapture()
    f.owner.changed(f.source.id)
    const captured = await nextAutomatic(f.owner)
    expect(probes).toEqual(['busy'])
    expect(captured.gaps).toEqual([])
    expect(await f.retainedReceipt(baseline)).toBe('original-ack')
    expect(await f.retainedReceipt(captured)).toBe('committed-before-cut')
  } finally { writer.close(); await lease.close() }
})

it.each([true, false])('never creates a missing acknowledged original on read (readOnly=%s)', async readOnly => {
  const { store } = await fixture()
  const physical = await sessionDatabaseFile(store.path)
  await unlink(physical)
  await expect(readCurrentSessionDatabase(store.path, { readOnly })).rejects.toThrow('acknowledged Session database was removed or replaced')
  await expect(lstat(physical)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each([0, 8 * 1024 * 1024])('reuses one verified Session cut after restart and redundant events with %i bytes of unrelated history', async bytes => {
  const f = await fixture(bytes)
  const initial = await f.owner.capture(), original = await f.database(initial)
  expect(initial.gaps).toEqual([])
  expect(original.bytes).toBeGreaterThan(bytes)
  expect(original.revision).toEqual(expect.any(String))
  expect(f.stagedBytes).toEqual([original.bytes])
  await f.owner.dispose()

  enableAutomaticCapture()
  const reopened = f.makeOwner()
  reopened.start()
  await vi.waitFor(() => expect(reopened.status().lastGeneration?.generationId).toBe(initial.generationId))
  expect((await nextAutomatic(reopened)).generationId).toBe(initial.generationId)
  const current = (await f.store.readMetadata(f.original.agentSessionId))!
  await f.store.confirmDurability(current.agentSessionId, current.run, current)
  await vi.waitFor(() => expect(reopened.status().pending).toBe(true))
  expect((await nextAutomatic(reopened)).generationId).toBe(initial.generationId)
  expect(f.stagedBytes).toEqual([original.bytes])
  expect(f.captures).toHaveBeenCalledTimes(1)
  expect(await readdir(join(reopened.directory, 'generations'))).toEqual([initial.generationId + '.json'])
  expect(await f.retainedReceipt(initial)).toBe('original-ack')
  const originalStore = new AgentMuxFileAgentSessionStore(reopened.blobPath(original.sha256))
  expect(await originalStore.readMetadata(current.agentSessionId)).toEqual(current)

  const requested = await reopened.capture()
  expect(requested.generationId).not.toBe(initial.generationId)
  expect(requested.gaps).toEqual([])
  expect(f.stagedBytes).toEqual([original.bytes, original.bytes])
})

it('corrects physical permissions through the original alias and preserves a confirmed version on repeat', async () => {
  const { store, original } = await fixture()
  const physical = await sessionDatabaseFile(store.path)
  expect(physical).not.toBe(store.path)
  await chmod(physical, 0o644)
  const session = (await store.readMetadata(original.agentSessionId))!
  await store.confirmDurability(session.agentSessionId, session.run, session)
  const protectedFile = await stat(physical, { bigint: true })
  expect(protectedFile.mode & 0o777n).toBe(0o600n)
  await store.confirmDurability(session.agentSessionId, session.run, session)
  expect((await stat(physical, { bigint: true })).ctimeNs).toBe(protectedFile.ctimeNs)
  expect((await lstat(store.path)).isSymbolicLink()).toBe(true)
})

it('takes a fresh cut when a real commit races retained-object verification', async () => {
  const f = await fixture()
  const original = await f.owner.capture(), before = await f.database(original)
  const incremental = f.source.captureIncremental!.bind(f.source)
  let committed = false
  f.source.captureIncremental = (output, reuse, automatic) => incremental(output, async (member, revision) => {
    const retained = await reuse(member, revision)
    if (retained && member.id === 'database' && !committed) {
      // Verification of the retained object may be slow. A real writer must
      // still get its original lease and commit before the reuse callback ends.
      await f.store.compareAndSwap(f.original, { ...f.original, updatedAt: 2 })
      f.mutate(db => db.exec("UPDATE original_history SET receipt = 'committed-during-check'"))
      committed = true
    }
    return retained
  }, automatic)

  enableAutomaticCapture()
  f.owner.changed(f.source.id)
  const captured = await nextAutomatic(f.owner)
  expect(committed).toBe(true)
  expect(captured.gaps).toEqual([])
  expect((await f.database(captured)).revision).not.toBe(before.revision)
  expect(await f.retainedReceipt(captured)).toBe('committed-during-check')
  expect(await f.retainedReceipt(original)).toBe('original-ack')
  expect(f.captures).toHaveBeenCalledTimes(2)
})

it.each(['DELETE', 'WAL'] as const)('keeps a concurrent %s cut unmarked and retries even without a notification', async journal => {
  const f = await fixture()
  const full = f.captures.getMockImplementation()!
  let writer: DatabaseSync | undefined
  try {
    f.captures.mockImplementationOnce(async output => {
      const captured = await full(output)
      writer = new DatabaseSync(f.store.path)
      writer.exec(`PRAGMA journal_mode=${journal}; UPDATE original_history SET receipt = 'committed-after-cut'`)
      return captured
    })
    enableAutomaticCapture()
    f.owner.changed(f.source.id)
    const original = await nextAutomatic(f.owner)
    expect(original.gaps).toContainEqual({ sourceId: f.source.id, code: 'RECOVERY_SOURCE_CHANGED' })
    expect((await f.database(original)).revision).toBeUndefined()
    expect(await f.retainedReceipt(original)).toBe('original-ack')

    expect(f.owner.status().pending).toBe(true)
    const converged = await nextAutomatic(f.owner)
    expect(converged.gaps).toEqual([])
    expect(await f.retainedReceipt(converged)).toBe('committed-after-cut')
    expect(f.captures).toHaveBeenCalledTimes(2)
    expect(f.owner.status().pending).toBe(false)
  } finally { writer?.close() }
})

it('observes a WAL-only commit and captures its original SQLite contents', async () => {
  const f = await fixture()
  const physical = await sessionDatabaseFile(f.store.path)
  const writer = new DatabaseSync(f.store.path)
  try {
    writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; UPDATE original_history SET receipt = 'wal-before'")
    enableAutomaticCapture()
    f.owner.start()
    const baseline = await nextAutomatic(f.owner)
    expect((await f.database(baseline)).revision).toBeUndefined()
    expect(await f.retainedReceipt(baseline)).toBe('wal-before')
    // macOS can deliver journal creation events from setup after the first
    // cut. A live WAL has no reusable main-file version. Allow one recheck
    // of that setup batch, then require quiescence before the measured write.
    if (f.owner.status().pending) {
      const settled = await nextAutomatic(f.owner)
      expect(await f.retainedReceipt(settled)).toBe('wal-before')
      expect(settled.generationId).toBe(baseline.generationId)
    }
    const main = await stat(physical, { bigint: true })
    const wal = await stat(physical + '-wal', { bigint: true })
    const initialCuts = f.captures.mock.calls.length
    expect(initialCuts).toBeLessThanOrEqual(2)
    expect(f.owner.status().pending).toBe(false)
    writer.exec("UPDATE original_history SET receipt = 'wal-after'")
    expect((await stat(physical, { bigint: true })).mtimeNs).toBe(main.mtimeNs)
    expect((await stat(physical + '-wal', { bigint: true })).size).toBeGreaterThan(wal.size)
    await vi.waitFor(() => expect(f.owner.status().pending).toBe(true))
    expect(await f.retainedReceipt(await nextAutomatic(f.owner))).toBe('wal-after')
    expect(f.captures).toHaveBeenCalledTimes(initialCuts + 1)
  } finally { writer.close() }
})

it('checks replacement aliases, changed incarnation materials and loss of the original database', async () => {
  const f = await fixture()
  const baseline = await f.owner.capture(), before = await f.database(baseline)
  const logical = f.store.path, physical = await sessionDatabaseFile(logical)
  await unlink(logical)
  await symlink(basename(physical), logical)
  enableAutomaticCapture()
  f.owner.changed(f.source.id)
  const recaptured = await nextAutomatic(f.owner)
  expect((await f.database(recaptured)).revision).not.toBe(before.revision)
  expect(await f.retainedReceipt(recaptured)).toBe('original-ack')
  expect(f.captures).toHaveBeenCalledTimes(2)

  const marker = logical + '.sqlite-identity.original'
  const incarnation = await readFile(marker, 'utf8')
  await writeFile(marker, 'another-incarnation')
  f.owner.changed(f.source.id)
  expect((await nextAutomatic(f.owner)).gaps).toContainEqual(expect.objectContaining({ sourceId: f.source.id }))
  expect(f.captures).toHaveBeenCalledTimes(3)
  await writeFile(marker, incarnation)
  await unlink(physical)
  f.owner.changed(f.source.id)
  expect((await nextAutomatic(f.owner)).gaps).toContainEqual(expect.objectContaining({ sourceId: f.source.id }))
  expect(f.captures).toHaveBeenCalledTimes(4)
  expect(await f.retainedReceipt(baseline)).toBe('original-ack')
})

it.each(['missing', 'corrupt'] as const)('rechecks the original when the retained database object is %s', async fault => {
  const f = await fixture()
  const baseline = await f.owner.capture(), member = await f.database(baseline)
  const object = f.owner.blobPath(member.sha256)
  if (fault === 'missing') await unlink(object)
  else {
    const handle = await open(object, 'r+')
    try { await handle.write('BAD!', 0) } finally { await handle.close() }
  }
  enableAutomaticCapture()
  f.owner.changed(f.source.id)
  const result = await nextAutomatic(f.owner)
  expect(f.captures).toHaveBeenCalledTimes(2)
  if (fault === 'missing') {
    expect(result.gaps).toEqual([])
    expect(await f.retainedReceipt(result)).toBe('original-ack')
  } else {
    expect(result.gaps).toContainEqual({ sourceId: f.source.id, code: 'STORAGE_RECOVERY_INVALID' })
    await expect(f.owner.inspect(baseline.generationId)).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  }
  expect((await f.store.readMetadata(f.original.agentSessionId))?.run).toEqual(f.original.run)
})
