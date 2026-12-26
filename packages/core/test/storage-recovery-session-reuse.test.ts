import { afterEach, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { chmod, copyFile, lstat, mkdtemp, open, readdir, readFile, realpath, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AgentMuxFileAgentSessionStore, normalizeStoredAgentSession } from '../src/agent-session-store.js'
import { readCurrentSessionDatabase, sessionDatabaseFile } from '../src/agent-session-database.js'
import { AgentMuxStorageRecovery, type RecoveryGeneration } from '../src/storage-recovery.js'
import { sessionRecoverySource } from '../src/storage-recovery-sources.js'
import { BackupScheduler } from '../src/storage-backup-scheduler.js'
import * as snapshot from '../src/storage-snapshot.js'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function fixture(unrelatedBytes = 0, retention = 5, extra: snapshot.RecoverySource[] = []) {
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
    const owner = new AgentMuxStorageRecovery(join(root, 'recovery'), 'original-namespace', [source, ...extra], retention)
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
  // Drive notifications explicitly to isolate changes detected by the snapshot itself.
  const startWithoutWatcher = () => {
    delete source.subscribe
    owner.start({ automatic: true })
  }
  return { source, store, original, owner, makeOwner, startWithoutWatcher, captures, stagedBytes, sessionCut, database, retainedReceipt, mutate }
}

function enableAutomaticCapture() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
}

async function nextAutomatic(owner: AgentMuxStorageRecovery) {
  vi.advanceTimersByTime(30_001)
  expect(owner.status().state).toBe('capturing')
  return await owner.capture({ changedOnly: true })
}

it.each(['carry', 'publication', 'failed publication'] as const)(
  'charges actual Session object reads during %s without recapturing the original', async phase => {
    let revision = 0
    let replace: (() => Promise<void>) | undefined
    const draft: snapshot.RecoverySource = { id: 'draft', async capture(directory) {
      if (phase !== 'carry') await replace?.()
      const file = join(directory, 'draft')
      await writeFile(file, String(++revision), { mode: 0o600 })
      return { revision: String(revision), gaps: [], members: [
        { id: 'draft', target: f.store.path + '.draft', kind: 'file', file, capturedAt: Date.now() }
      ] }
    } }
    const f = await fixture(0, 5, [draft])
    f.startWithoutWatcher()
    const first = await f.owner.capture()
    const member = await f.database(first), path = f.owner.blobPath(member.sha256)
    replace = async () => {
      const bytes = await readFile(path)
      if (phase === 'failed publication') bytes[0] = 0
      await writeFile(path + '.new', bytes, { mode: 0o600 })
      await rename(path + '.new', path)
    }
    const reads = vi.spyOn(snapshot, 'hashRecoveryFile')
    const finish = vi.spyOn(BackupScheduler.prototype, 'finish')
    enableAutomaticCapture()
    if (phase === 'carry') await replace()
    f.owner.changed(draft.id)
    const pending = nextAutomatic(f.owner)
    if (phase === 'failed publication') {
      await expect(pending).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
      expect(f.owner.status().lastGeneration?.generationId).toBe(first.generationId)
    } else expect((await pending).gaps).toEqual([])
    expect(reads.mock.calls.filter(([file]) => file === path)).toHaveLength(1)
    const paid = finish.mock.calls.at(-1)![0]!
    expect(paid?.selected).toEqual(new Set([draft.id]))
    expect(paid.costs.get(f.source.id)?.hashedBytes).toBe(member.bytes)
    expect(f.captures).toHaveBeenCalledTimes(1)
    if (phase === 'failed publication') return
    replace = undefined
    reads.mockClear()
    f.owner.changed(draft.id)
    const warm = await nextAutomatic(f.owner)
    expect(reads).not.toHaveBeenCalledWith(path)
    expect(finish.mock.calls.at(-1)![0]!.costs.get(f.source.id)?.hashedBytes).toBe(0)
    expect(await f.retainedReceipt(warm)).toBe('original-ack')
    expect(f.owner.status().pending).toBe(false)
    expect((await f.owner.capture()).gaps).toEqual([])
    expect(finish.mock.calls.at(-1)![0]).toBeUndefined()
  })

it.each(['RECOVERY_SPACE_UNAVAILABLE', 'EIO'])(
  'recovers after an unselected Session falls back to its original and encounters %s', async code => {
    let revision = 0
    const draft: snapshot.RecoverySource = { id: 'draft', async capture() {
      return { revision: String(++revision), members: [], gaps: [] }
    } }
    const f = await fixture(31 * 1024 ** 2, 5, [draft])
    f.startWithoutWatcher()
    const first = await f.owner.capture(), cut = await f.sessionCut(first)
    const database = cut.members.find(member => member.id === 'database')!
    const object = f.owner.blobPath(database.sha256)
    // Rechecking the replaced database costs more than a normal batch.
    // A missing sibling then forces a fresh snapshot from the Session Store.
    await copyFile(object, object + '.new')
    await rename(object + '.new', object)
    await unlink(f.owner.blobPath(cut.members.find(member => member.id === 'incarnation')!.sha256))
    f.captures.mockRejectedValueOnce(Object.assign(Error('temporary snapshot failure'), { code }))
    const published = vi.spyOn(BackupScheduler.prototype, 'published')
    enableAutomaticCapture()
    f.owner.changed(draft.id)
    const gap = await nextAutomatic(f.owner)
    expect(gap.gaps).toEqual([{ sourceId: f.source.id, code }])
    expect(f.captures).toHaveBeenCalledTimes(2)
    expect(published.mock.calls[0]![2].get(f.source.id)?.hashedBytes).toBe(database.bytes)
    const retry = code === 'RECOVERY_SPACE_UNAVAILABLE'
    expect(f.owner.status().pending).toBe(retry)
    const deadline = Math.ceil(database.bytes * 1000 / 1024 ** 2)
    vi.advanceTimersByTime(deadline - 1)
    expect(f.owner.status().state).not.toBe('capturing')
    vi.advanceTimersByTime(1)
    if (!retry) {
      expect(f.owner.status().pending).toBe(false)
      f.owner.changed(draft.id)
      vi.advanceTimersByTime(30_000)
    }
    expect(f.owner.status().state).toBe('capturing')
    const recovered = await f.owner.capture({ changedOnly: true })
    expect(recovered.gaps).toEqual([])
    expect(f.captures).toHaveBeenCalledTimes(3)
    expect(f.owner.status().pending).toBe(false)
    expect(await f.retainedReceipt(first)).toBe('original-ack')
    expect(await f.retainedReceipt(recovered)).toBe('original-ack')
  })

it('keeps the pending Session retry deadline when a draft batch also has to fall back', async () => {
  const draft: snapshot.RecoverySource = { id: 'draft', async capture() {
    return { revision: 'draft', members: [], gaps: [] }
  } }
  const f = await fixture(0, 5, [draft])
  f.startWithoutWatcher()
  const first = await f.owner.capture(), cut = await f.sessionCut(first)
  const issue = { sourceId: f.source.id, code: 'RECOVERY_SPACE_UNAVAILABLE' }
  const read = f.source.captureIncremental!.bind(f.source)
  f.source.captureIncremental = async (...args) => ({ ...await read(...args), gaps: [issue] })
  enableAutomaticCapture()
  f.owner.changed(f.source.id)
  // Two consecutive resource gaps leave a retry due in 60 seconds.
  expect((await nextAutomatic(f.owner)).gaps).toEqual([issue])
  expect((await nextAutomatic(f.owner)).gaps).toEqual([issue])
  f.source.captureIncremental = read
  await unlink(f.owner.blobPath(cut.members.find(member => member.id === 'incarnation')!.sha256))
  f.captures.mockRejectedValueOnce(Object.assign(Error('temporary snapshot failure'), { code: issue.code }))
  f.owner.changed(draft.id)
  vi.advanceTimersByTime(30_000)
  expect(f.owner.status().state).toBe('capturing')
  const interim = await f.owner.capture({ changedOnly: true })
  expect(interim.gaps).toEqual([issue, { sourceId: f.source.id, code: snapshot.pendingCapture }])
  vi.advanceTimersByTime(29_999)
  expect(f.owner.status().state).not.toBe('capturing')
  vi.advanceTimersByTime(1)
  expect(f.owner.status().state).toBe('capturing')
  const recovered = await f.owner.capture({ changedOnly: true })
  expect(recovered.gaps).toEqual([])
  expect(await f.retainedReceipt(recovered)).toBe('original-ack')
  expect(f.owner.status().pending).toBe(false)
})

it.each([0, 16])('charges cold retirement to the replacing Provider group with %i unrelated groups', async unrelated => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-retained-cost-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  let round = 0
  const source: snapshot.RecoverySource = { id: snapshot.providerSource, async capture(directory) {
    const step = ++round
    const members: snapshot.RecoverySourceMember[] = []
    const add = async (session: string, name: string) => {
      const file = join(directory, session + '-' + name)
      await writeFile(file, session + name + step, { mode: 0o600 })
      members.push({ id: JSON.stringify([session, name]), target: join(root, session + '-' + name),
        file, kind: 'file', capturedAt: Date.now() })
    }
    if (step <= 2) await add('original', 'history')
    if (step === 2) {
      await add('original', 'summary')
      for (let i = 0; i < unrelated; i++) await add('other-' + i, 'history')
    }
    return { revision: String(step), gaps: [{ sourceId: this.id, code: 'EIO' }], members }
  } }
  const openOwner = () => {
    const owner = new AgentMuxStorageRecovery(join(root, 'store'), 'original-namespace', [source], 2)
    cleanups.push(() => owner.dispose())
    return owner
  }
  const writer = openOwner(), first = await writer.capture(), second = await writer.capture()
  await writer.dispose()
  const owner = openOwner()
  const reads = vi.spyOn(snapshot, 'hashRecoveryFile')
  const published = vi.spyOn(BackupScheduler.prototype, 'published')
  enableAutomaticCapture()
  owner.start({ automatic: true })
  await nextAutomatic(owner)
  const expected = ['originalhistory2', 'originalsummary2']
  expect(reads.mock.calls.map(([path]) => path)).toEqual(expected.map(value => owner.blobPath(snapshot.recoveryDigest(value))))
  expect(published.mock.calls[0]![2].get(source.id)?.hashedBytes).toBe(Buffer.byteLength(expected.join('')))
  const ids = (await owner.list()).map(item => item.generationId)
  expect(ids).toContain(second.generationId)
  expect(ids).not.toContain(first.generationId)
})

it('paces a rechecked source without waking it or sliding a pending capture or retry', () => {
  enableAutomaticCapture()
  const session = snapshot.sessionSource, draft = 'draft', cuts: string[][] = []
  const sources = new Map([session, draft].map(id => [id, { id, async capture() { throw Error('unexpected I/O') } }]))
  const scheduler = new BackupScheduler(sources, () => {
    const selected = scheduler.begin(true, true)!
    cuts.push([...selected])
    scheduler.published(selected, [], new Map())
    scheduler.finish({ selected, costs })
  })
  const costs = new Map([[session, { hashedBytes: 64 * 1024 ** 2, elapsedMs: 0 }]])
  try {
    scheduler.finish({ selected: new Set([draft]), costs })
    expect(scheduler.pending).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    scheduler.changed(session)
    scheduler.changed(draft)
    vi.advanceTimersByTime(63_999)
    expect(cuts).toEqual([[draft]])
    vi.advanceTimersByTime(1)
    expect(cuts).toEqual([[draft], [session]])
    scheduler.published(new Set([session]), [{ sourceId: session, code: 'RECOVERY_SPACE_UNAVAILABLE' }], new Map())
    scheduler.finish({ selected: new Set([draft]), costs })
    vi.advanceTimersByTime(30_000)
    expect(cuts).toEqual([[draft], [session], [session]])
    expect(scheduler.pending).toBe(false)
  } finally { scheduler.dispose() }
})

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
    f.startWithoutWatcher()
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
  reopened.start({ automatic: true })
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
  f.startWithoutWatcher()
  const captured = await nextAutomatic(f.owner)
  expect(committed).toBe(true)
  expect(captured.gaps).toEqual([])
  expect((await f.database(captured)).revision).not.toBe(before.revision)
  expect(await f.retainedReceipt(captured)).toBe('committed-during-check')
  expect(await f.retainedReceipt(original)).toBe('original-ack')
  expect(f.captures).toHaveBeenCalledTimes(2)
})

it.each(['DELETE', 'WAL', 'WAL-only', 'explicit', 'manual-only'] as const)('keeps a concurrent %s cut unmarked and retries even without a notification', async mode => {
  const f = await fixture()
  const full = f.captures.getMockImplementation()!
  const writer = new DatabaseSync(f.store.path)
  try {
    if (mode === 'WAL-only') writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; UPDATE original_history SET receipt = 'wal-ack'")
    f.captures.mockImplementationOnce(async output => {
      const captured = await full(output)
      if (mode === 'WAL') writer.exec('PRAGMA journal_mode=WAL')
      writer.exec("UPDATE original_history SET receipt = 'committed-after-cut'")
      return captured
    })
    enableAutomaticCapture()
    // A dirty source without a subscription cannot notify on our second writer.
    const manualOnly = mode === 'manual-only'
    if (manualOnly) f.owner.start({ automatic: false })
    else f.startWithoutWatcher()
    const original = manualOnly || mode === 'explicit' ? await f.owner.capture() : await nextAutomatic(f.owner)
    expect(original.gaps).toEqual([])
    expect((await f.database(original)).revision).toBeUndefined()
    expect(await f.retainedReceipt(original)).toBe(mode === 'WAL-only' ? 'wal-ack' : 'original-ack')

    expect(f.owner.status()).toMatchObject({ pending: !manualOnly, issue: null })
    if (manualOnly) {
      vi.advanceTimersByTime(300_000)
      expect(f.captures).toHaveBeenCalledTimes(1)
    }
    const converged = manualOnly ? await f.owner.capture() : await nextAutomatic(f.owner)
    expect(converged.gaps).toEqual([])
    expect(await f.retainedReceipt(converged)).toBe('committed-after-cut')
    vi.advanceTimersByTime(300_000)
    expect(f.captures).toHaveBeenCalledTimes(2)
    expect(f.owner.status()).toMatchObject({ state: 'idle', pending: false, issue: null })
  } finally { writer.close() }
})

it('advances the last complete Session cut under continuous writes and releases superseded objects', async () => {
  const f = await fixture(0, 1)
  enableAutomaticCapture()
  let previous = await f.owner.capture()
  const full = f.captures.getMockImplementation()!
  const write = (value: number) => f.mutate(db => db.prepare('UPDATE original_history SET receipt = ?').run(String(value)))
  write(1)
  f.startWithoutWatcher()
  for (let n = 1; n <= 3; n++) {
    const old = await f.database(previous)
    f.captures.mockImplementationOnce(async output => {
      const cut = await full(output)
      write(n + 1)
      return cut
    })
    const next = await nextAutomatic(f.owner)
    expect(next.gaps).toEqual([])
    expect(await f.retainedReceipt(next)).toBe(String(n))
    expect(f.owner.status()).toMatchObject({ pending: true, issue: null })
    expect((await f.owner.list()).map(item => item.generationId)).toEqual([next.generationId])
    await expect(lstat(f.owner.blobPath(old.sha256))).rejects.toMatchObject({ code: 'ENOENT' })
    previous = next
  }
  expect(await f.retainedReceipt(await nextAutomatic(f.owner))).toBe('4')
  expect(f.owner.status()).toMatchObject({ pending: false, issue: null })
})

it.each(['database', 'alias', 'missing', 'conflict', 'incarnation', 'unconfirmed'] as const)(
  'keeps the previous complete point when the Session owner changes or becomes unknown during capture (%s)', async fault => {
    const f = await fixture(0, 1)
    const original = await f.owner.capture()
    f.mutate(db => db.exec("UPDATE original_history SET receipt = 'before-race'"))
    const full = f.captures.getMockImplementation()!
    const path = f.store.path, database = await sessionDatabaseFile(path), marker = path + '.sqlite-identity.original'
    f.captures.mockImplementationOnce(async output => {
      const cut = await full(output)
      if (fault === 'database') {
        await copyFile(database, database + '.new')
        await rename(database + '.new', database)
      } else if (fault === 'alias') {
        await symlink(basename(database), path + '.new')
        await rename(path + '.new', path)
      } else if (fault === 'missing') await unlink(marker)
      else if (fault === 'conflict') await writeFile(marker, 'another-incarnation')
      else if (fault === 'incarnation') f.mutate(db => db.exec("UPDATE identity SET incarnation = 'another-incarnation'"))
      else vi.spyOn(f.store, 'recoveryDatabaseRevision').mockRejectedValueOnce(Object.assign(Error('unreadable'), { code: 'EIO' }))
      return cut
    })
    enableAutomaticCapture()
    f.startWithoutWatcher()
    const raced = await nextAutomatic(f.owner)
    expect(raced.gaps).toContainEqual({ sourceId: f.source.id, code: 'RECOVERY_SOURCE_CHANGED' })
    expect(f.owner.status()).toMatchObject({ pending: true, issue: 'RECOVERY_COVERAGE_INCOMPLETE' })
    expect((await f.database(raced)).revision).toBeUndefined()
    expect(await f.retainedReceipt(raced)).toBe('before-race')
    expect(await f.retainedReceipt(original)).toBe('original-ack')
  })

it('observes a WAL-only commit and captures its original SQLite contents', async () => {
  const f = await fixture()
  const physical = await sessionDatabaseFile(f.store.path)
  const writer = new DatabaseSync(f.store.path)
  try {
    writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; UPDATE original_history SET receipt = 'wal-before'")
    enableAutomaticCapture()
    f.owner.start({ automatic: true })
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
  f.startWithoutWatcher()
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
  f.startWithoutWatcher()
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
