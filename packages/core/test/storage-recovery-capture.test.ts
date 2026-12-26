import { afterEach, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { closeSync, existsSync, openSync, writeSync } from 'node:fs'
import { appendFile, chmod, lstat, mkdtemp, mkdir, open, readFile, readdir, realpath, rename, rm, symlink, truncate, unlink, utimes, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentMuxError } from '../src/errors.js'
import { cloneNativeFile } from '../src/native-file-clone.js'
import { terminalPromptPhaseOperationIdentity } from '../src/prompt-submission-record.js'
import { DatabaseSync } from 'node:sqlite'

type BackupIo = (operation: 'clone' | 'copy' | 'link' | 'sync' | 'lstat' | 'open' | 'read' | 'write', path: string, bytes?: number) => void
const control = vi.hoisted(() => ({ directoryFailure: '', afterTarget: '', availableBytes: undefined as bigint | (() => bigint) | undefined,
  rejectClone: false,
  splitWrite: undefined as (() => Promise<void>) | undefined,
  onCut: undefined as ((method: 'clone' | 'online', phase: 'before' | 'after', source?: import('node:fs/promises').FileHandle) => Promise<void>) | undefined,
  backupIo: undefined as BackupIo | undefined,
  beforeWatch: undefined as ((path: string) => void) | undefined,
  hashed: undefined as ((bytes: number) => void) | undefined,
  afterLink: undefined as ((target: string) => Promise<void>) | undefined,
  beforeRecord: undefined as ((path: string) => Promise<void>) | undefined,
  backupRate: undefined as number | undefined,
  backupProgress: undefined as ((info: import('node:sqlite').BackupProgressInfo) => void) | undefined,
  afterBackup: undefined as ((file: string) => void) | undefined,
  checks: [] as { kind: 'sqlite' | 'digest'; automatic: boolean }[],
  holdCheck: undefined as ((worker: import('node:worker_threads').Worker) => void) | undefined,
  beforeBackup: undefined as undefined | (() => Promise<void>) }))
// Hold the real worker at startup. Its original entry, candidate and result stay unchanged.
vi.mock('node:worker_threads', async original => {
  const threads = await original<typeof import('node:worker_threads')>()
  return { ...threads, Worker: class extends threads.Worker {
    constructor(entry: URL, options: import('node:worker_threads').WorkerOptions) {
      const { input, automatic } = options.workerData
      const hold = typeof input === 'number' || basename(input) === 'mutex.sqlite' ? undefined : control.holdCheck
      const pause = "import { parentPort } from 'node:worker_threads'; await new Promise(resolve => parentPort.once('message', resolve))"
      super(entry, hold ? { ...options, execArgv: ['--import', 'data:text/javascript,' + encodeURIComponent(pause)] } : options)
      control.checks.push({ kind: typeof input === 'number' ? 'digest' : 'sqlite', automatic })
      if (typeof input === 'number') this.on('message', message => control.hashed?.(message.bytes))
      if (hold) this.once('online', () => hold(this))
    }
  } }
})
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, watch(...args: Parameters<typeof fs.watch>) {
    control.beforeWatch?.(String(args[0]))
    return fs.watch(...args)
  }, statfsSync: (path: string, options: { bigint: true }) => control.availableBytes === undefined ? fs.statfsSync(path, options)
    : { bavail: typeof control.availableBytes === 'function' ? control.availableBytes() : control.availableBytes, bsize: 1n } }
})
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, statfs: (...args: Parameters<typeof fs.statfs>) => control.availableBytes === undefined ? fs.statfs(...args)
    : Promise.resolve({ bavail: typeof control.availableBytes === 'function' ? control.availableBytes() : control.availableBytes, bsize: 1n }), open: async (path: any, ...args: any[]) => {
    if (args[0] === 'wx' && String(path).includes('/operation.json.')) await control.beforeRecord?.(String(path))
    const file = await (fs.open as any)(path, ...args)
    if ((control.splitWrite || control.backupIo) && basename(String(path)) === 'database.sqlite') {
      const write = file.write.bind(file)
      file.write = async (...args: unknown[]) => {
        await control.splitWrite?.()
        const result = await write(...args)
        control.backupIo?.('write', String(path), result.bytesWritten)
        return result
      }
    }
    if (control.backupIo) {
      control.backupIo('open', String(path))
      const read = file.read.bind(file)
      file.read = async (...args: unknown[]) => {
        const result = await read(...args)
        control.backupIo?.('read', String(path), result.bytesRead)
        return result
      }
    }
    if (control.backupIo || String(path) === control.directoryFailure) {
      const sync = file.sync.bind(file)
      file.sync = async () => {
        control.backupIo?.('sync', String(path))
        if (String(path) === control.directoryFailure && (await file.stat()).isDirectory() && (!control.afterTarget || existsSync(control.afterTarget)))
          throw Object.assign(Error('controlled directory EIO'), { code: 'EIO' })
        return await sync()
      }
    }
    return file
  }, async readFile(path: string, encoding?: BufferEncoding) {
    const bytes = await fs.readFile(path, encoding)
    control.backupIo?.('read', String(path), Buffer.byteLength(bytes))
    return bytes
  }, async link(...args: Parameters<typeof fs.link>) {
    control.backupIo?.('link', String(args[1]))
    await fs.link(...args)
    await control.afterLink?.(String(args[1]))
  }, async copyFile(...args: Parameters<typeof fs.copyFile>) {
    await fs.copyFile(...args)
    if (control.backupIo) control.backupIo('copy', String(args[1]), (await fs.stat(args[1])).size)
  }, lstat(...args: Parameters<typeof fs.lstat>) {
    control.backupIo?.('lstat', String(args[0]))
    return fs.lstat(...args)
  } }
})
vi.mock('../src/native-file-clone.js', async original => {
  const native = await original<typeof import('../src/native-file-clone.js')>()
  return { ...native, async cloneNativeFile(...args: Parameters<typeof native.cloneNativeFile>) {
    if (control.rejectClone) throw new AgentMuxError('No native clone support', 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE')
    await control.onCut?.('clone', 'before')
    const cloned = await native.cloneNativeFile(...args)
    control.afterBackup?.(join(args[1], args[2]))
    control.backupIo?.('clone', join(args[1], args[2]), Number(cloned.origin.size))
    await control.onCut?.('clone', 'after', args[0])
    return cloned
  } }
})
vi.mock('node:sqlite', async original => {
  const sqlite = await original<typeof import('node:sqlite')>()
  return { ...sqlite, async backup(db: import('node:sqlite').DatabaseSync, path: string, options?: import('node:sqlite').BackupOptions) {
    await control.beforeBackup?.()
    await control.onCut?.('online', 'before')
    const pages = await sqlite.backup(db, path, {
      ...options, ...(control.backupRate === undefined ? {} : { rate: control.backupRate }),
      progress(info) { control.backupProgress?.(info); options?.progress?.(info) }
    })
    control.afterBackup?.(path)
    await control.onCut?.('online', 'after')
    return pages
  } }
})

import { BackupScheduler } from '../src/storage-backup-scheduler.js'
import { AgentMuxStorageRecovery, backupRecoverySqlite, snapshotRecoveryFile, snapshotRecoverySqlite, restoreMissingRecoveryFile, type RecoverySource } from '../src/storage-recovery.js'
import { recoveryFileSource, sessionRecoverySource } from '../src/storage-recovery-sources.js'
import { AgentMuxFileAgentSessionStore, normalizeStoredAgentSession } from '../src/agent-session-store.js'
import { claudeRecoveryFiles } from '../src/providers/claude-native-sources.js'
import { AgentProviderRegistry } from '../src/agent-provider.js'
import { grokRecoveryFiles } from '../src/providers/grok-history.js'
import { recoveryDirectorySource, recoveryDigest, hashRecoveryFile } from '../src/storage-recovery.js'
import { coreJournalRecoverySource, semanticRecoverySource } from '../src/storage-recovery-sources.js'
import { mintObjectId } from '../src/object-id.js'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { hostedTestClient } from './helpers/hosted-runtime-port.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const roots: string[] = [], owners: AgentMuxStorageRecovery[] = []
async function root() { const path = await realpath(await mkdtemp(join(tmpdir(), 'amx-backup-'))); roots.push(path); return path }
function owner(path: string, sources: RecoverySource[], generations = 3) { const value = new AgentMuxStorageRecovery(join(path, 'recovery'), 'original-namespace', sources, generations); owners.push(value); return value }
function fileSource(id: string, path: string) {
  const capture = vi.fn(async (output: string) => {
    const file = join(output, 'original'), revision = await snapshotRecoveryFile(path, file)
    return { revision, members: [{ id: 'original', target: path, file, kind: 'file' as const, capturedAt: Date.now(), revision }], gaps: [] }
  })
  return { id, capture }
}
afterEach(async () => {
  control.checks.length = 0
  control.rejectClone = false; control.onCut = undefined; control.splitWrite = undefined
  control.beforeWatch = undefined
  control.hashed = undefined; control.afterLink = undefined
  control.directoryFailure = ''; control.afterTarget = ''; control.availableBytes = undefined; control.beforeBackup = undefined; control.beforeRecord = undefined
  control.backupRate = undefined; control.backupProgress = undefined; control.afterBackup = undefined; control.holdCheck = undefined; control.backupIo = undefined
  for (const value of owners.splice(0)) await value.dispose()
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true })
})

const reserve = 64n * 1024n * 1024n
const backgroundReserve = 512n * 1024n * 1024n
function walOriginal(path: string) {
  const writer = new DatabaseSync(path)
  writer.exec('PRAGMA journal_mode = WAL; CREATE TABLE original (id INTEGER PRIMARY KEY, value INTEGER, payload BLOB)')
  for (let id = 0; id < 64; id++) writer.prepare('INSERT INTO original VALUES (?,0,zeroblob(20000))').run(id)
  return writer
}

it('rejects a lookalike connection before reading or creating a recovery destination', async () => {
  const candidate = join(await root(), 'candidate.sqlite')
  const prepare = vi.fn(() => ({ get: () => ({ page_size: 4096, page_count: 1 }) }))
  await expect(backupRecoverySqlite({ isOpen: true, prepare }, candidate))
    .rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  expect(prepare).not.toHaveBeenCalled()
  expect(existsSync(candidate)).toBe(false)
})

it('bounds synchronous volume checks on large SQLite copies while retaining every page', async () => {
  const path = await root(), original = join(path, 'original.sqlite'), candidate = join(path, 'candidate.sqlite')
  const writer = walOriginal(original)
  try {
    const mib = 1024 * 1024
    writer.prepare('INSERT INTO original VALUES (64,1,zeroblob(?))').run(12 * mib)
    const progress: number[] = []
    const page = Number(writer.prepare('PRAGMA page_size').get()?.page_size)
    control.backupProgress = ({ totalPages, remainingPages }) => { progress.push((totalPages - remainingPages) * page) }
    await snapshotRecoverySqlite(original, candidate)
    const size = (await lstat(candidate)).size
    expect(progress.length).toBeGreaterThan(0)
    expect(progress.length).toBeLessThanOrEqual(Math.ceil(size / mib))
    for (const [i, bytes] of [...progress, size].entries()) expect(bytes - (progress[i - 1] ?? 0)).toBeLessThanOrEqual(mib)
    const copy = new DatabaseSync(candidate, { readOnly: true })
    try {
      expect(copy.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
      expect(copy.prepare('SELECT length(payload) AS size FROM original WHERE id=64').get()?.size).toBe(12 * mib)
    } finally { copy.close() }
  } finally { writer.close() }
})

it('rechecks actual backup progress against the target volume as the WAL original grows', async () => {
  const path = await root(), original = join(path, 'original.sqlite'), candidate = join(path, 'candidate.sqlite')
  const writer = walOriginal(original), neighbor = join(path, 'keep-original')
  await writeFile(neighbor, 'untouched sibling')
  try {
    const originalPages = Number(writer.prepare('PRAGMA page_count').get()?.page_count)
    const pageSize = Number(writer.prepare('PRAGMA page_size').get()?.page_size)
    control.availableBytes = reserve + BigInt(originalPages * pageSize)
    control.beforeBackup = async () => { writer.exec('INSERT INTO original VALUES (64,1,zeroblob(16000))') }
    const steps: number[] = []
    control.backupProgress = ({ totalPages }) => { steps.push(totalPages) }
    await expect(snapshotRecoverySqlite(original, candidate)).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
    expect(steps).toHaveLength(1)
    expect(steps[0]).toBeGreaterThan(originalPages)
    expect(await readFile(neighbor, 'utf8')).toBe('untouched sibling')
    expect((await readdir(path)).filter(name => name.startsWith('candidate'))).toEqual([])
    expect(writer.prepare('SELECT value FROM original WHERE id=64').get()?.value).toBe(1)
  } finally { writer.close() }
})

it('checks the reserve after the unreported final step without debiting the allocated copy twice', async () => {
  const path = await root(), original = join(path, 'original.sqlite'), candidate = join(path, 'candidate.sqlite')
  const writer = walOriginal(original)
  try {
    let finished = false
    control.afterBackup = () => { finished = true; control.availableBytes = reserve - 1n }
    await expect(snapshotRecoverySqlite(original, candidate)).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
    expect(finished).toBe(true)
    expect((await readdir(path)).filter(name => name.startsWith('candidate'))).toEqual([])
    control.availableBytes = reserve + BigInt(Number(writer.prepare('PRAGMA page_count').get()?.page_count) *
      Number(writer.prepare('PRAGMA page_size').get()?.page_size))
    control.afterBackup = () => { control.availableBytes = reserve }
    await snapshotRecoverySqlite(original, candidate)
    const copy = new DatabaseSync(candidate, { readOnly: true })
    try { expect(copy.prepare('SELECT count(*) AS n FROM original').get()?.n).toBe(64) }
    finally { copy.close() }
  } finally { writer.close() }
})

it('yields SQLite staging to observed foreground disk use before reaching the fixed reserve', async () => {
  const path = await root(), original = join(path, 'original.sqlite'), candidate = join(path, 'candidate.sqlite')
  const writer = walOriginal(original)
  try {
    // The copy fits, but the same volume just consumed more than the remaining margin.
    control.availableBytes = 512n * 1024n * 1024n
    control.beforeBackup = async () => { control.availableBytes = 128n * 1024n * 1024n }
    await expect(snapshotRecoverySqlite(original, candidate)).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
    expect(existsSync(candidate)).toBe(false)
    writer.exec('UPDATE original SET value = 7 WHERE id = 0')
    expect(writer.prepare('SELECT value FROM original WHERE id = 0').get()?.value).toBe(7)
    control.beforeBackup = undefined
    await snapshotRecoverySqlite(original, candidate)
    expect(existsSync(candidate)).toBe(true)
  } finally { writer.close() }
})

it('ends a time-expired SQLite copy at its next real native progress callback', async () => {
  const path = await root(), original = join(path, 'original.sqlite'), candidate = join(path, 'candidate.sqlite')
  const writer = walOriginal(original), clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  try {
    let steps = 0
    control.backupProgress = () => { steps++; clock.mockReturnValue(120_000) }
    await expect(snapshotRecoverySqlite(original, candidate)).rejects.toMatchObject({ code: 'RECOVERY_SQLITE_TIMEOUT' })
    expect(steps).toBe(1)
    expect((await readdir(path)).filter(name => name.startsWith('candidate'))).toEqual([])
    expect(writer.prepare('SELECT count(*) AS n FROM original').get()?.n).toBe(64)
  } finally { clock.mockRestore(); writer.close() }
})

it('lets a live SQLite writer intermittently restart backup when copied pages reach new highs', async () => {
  const path = await root(), original = join(path, 'original.sqlite'), candidate = join(path, 'candidate.sqlite')
  const writer = walOriginal(original)
  try {
    const update = writer.prepare('UPDATE original SET value = value + 1 WHERE id=0')
    control.backupRate = 1
    let last = 0, rewinds = 0, milestone = 4
    control.backupProgress = ({ totalPages, remainingPages }) => {
      const copied = totalPages - remainingPages
      if (copied < last) rewinds++
      last = copied
      if (copied === milestone && milestone < 13) { milestone++; update.run() }
    }
    await snapshotRecoverySqlite(original, candidate)
    expect(rewinds).toBe(9)
    const copy = new DatabaseSync(candidate, { readOnly: true })
    try { expect(copy.prepare('SELECT value FROM original WHERE id=0').get()?.value).toBe(9) }
    finally { copy.close() }
  } finally { writer.close() }
})

it('backs off repeatedly stalled SQLite while a newly dirty owner still captures and both restore references survive', async () => {
  const path = await root(), original = join(path, 'original.sqlite'), independentPath = join(path, 'independent')
  await mkdir(independentPath, { mode: 0o700 })
  const pinned = join(independentPath, 'pin'), independent = join(independentPath, 'live')
  await writeFile(pinned, 'previous original')
  await writeFile(independent, 'first draft')
  const writer = walOriginal(original), sqlite = recoveryFileSource('sqlite', original, 'sqlite')
  const capture = vi.fn(sqlite.capture), sibling = recoveryDirectorySource('independent', independentPath, { restoreInertFiles: true })
  // Drive changes explicitly so the restored sibling cannot shorten the SQLite retry.
  delete sqlite.subscribe
  delete sibling.subscribe
  const recovery = owner(path, [{ ...sqlite, capture }, sibling], 2)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  try {
    recovery.start({ automatic: true })
    const first = await recovery.capture()
    const pin = { operationId: 'original-restore-pin', generationId: first.generationId, manifestHash: first.manifestHash,
      selectors: [{ sourceId: 'independent', memberId: 'pin' }] }
    await unlink(pinned)
    await expect(recovery.restorePreflight(pin)).resolves.toMatchObject({ state: 'prepared' })
    const update = writer.prepare('UPDATE original SET value = value + 1 WHERE id = 0')
    let writes = 0, totalWrites = 0
    control.beforeBackup = async () => { writes = 0 }
    control.backupProgress = () => { if (writes++ < 12) { update.run(); totalWrites++ } }
    const next = async (delay: number) => {
      vi.advanceTimersByTime(delay - 1)
      expect(recovery.status().state).not.toBe('capturing')
      vi.advanceTimersByTime(1)
      expect(recovery.status().state).toBe('capturing')
      return await recovery.capture({ changedOnly: true })
    }
    const stalled = async (delay: number) => {
      const result = await next(delay)
      expect(result.gaps).toContainEqual({ sourceId: 'sqlite', code: 'RECOVERY_SQLITE_STALLED' })
      expect(writes).toBe(9)
      expect(await readdir(join(recovery.directory, 'pending'))).toEqual([])
    }
    recovery.changed('sqlite')
    await stalled(30_000)
    await stalled(30_000)
    const stalledCount = capture.mock.calls.length
    await writeFile(independent, 'draft saved during SQLite backoff')
    recovery.changed('independent')
    recovery.changed('sqlite')
    const healthy = await next(30_000)
    const healthyManifest = (await recovery.readManifest(healthy.generationId)).manifest
    const draft = healthyManifest.sources.find(source => source.id === 'independent')!.members.find(member => member.id === 'live')!
    expect(await readFile(recovery.blobPath(draft.sha256), 'utf8')).toBe('draft saved during SQLite backoff')
    expect(healthy.gaps).toContainEqual({ sourceId: 'sqlite', code: 'RECOVERY_SQLITE_STALLED' })
    expect(capture).toHaveBeenCalledTimes(stalledCount)
    await stalled(30_000)
    await stalled(120_000)
    await stalled(240_000)
    await stalled(480_000)
    await stalled(960_000)
    await stalled(1_800_000)
    expect(writer.prepare('SELECT value FROM original WHERE id = 0').get()?.value).toBe(totalWrites)
    await expect(recovery.inspect(first.generationId)).resolves.toMatchObject({ manifestHash: first.manifestHash, verification: 'members' })
    await expect(recovery.restoreInspect(pin.operationId)).resolves.toMatchObject({ state: 'prepared' })
    await expect(recovery.restoreApply(pin.operationId)).resolves.toMatchObject({ state: 'complete' })
    expect(await readFile(pinned, 'utf8')).toBe('previous original')
    // The latest failed captures reuse the independently verified owner cut.
    const latest = recovery.status().lastGeneration!
    const restore = { operationId: 'independent-saved-draft', generationId: latest.generationId, manifestHash: latest.manifestHash,
      selectors: [{ sourceId: 'independent', memberId: 'live' }] }
    await unlink(independent)
    await expect(recovery.restorePreflight(restore)).resolves.toMatchObject({ state: 'prepared' })
    await expect(recovery.restoreApply(restore.operationId)).resolves.toMatchObject({ state: 'complete' })
    expect(await readFile(independent, 'utf8')).toBe('draft saved during SQLite backoff')
    control.backupProgress = undefined
    const converged = await next(1_800_000)
    expect(converged.gaps).toEqual([])
    expect(recovery.status()).toMatchObject({ state: 'idle', pending: false })
    const manifest = (await recovery.readManifest(converged.generationId)).manifest
    const copy = new DatabaseSync(recovery.blobPath(manifest.sources.find(source => source.id === 'sqlite')!.members[0]!.sha256), { readOnly: true })
    try {
      expect(copy.prepare('PRAGMA quick_check').get()?.quick_check).toBe('ok')
      expect(copy.prepare('SELECT value FROM original WHERE id = 0').get()?.value).toBe(totalWrites)
    } finally { copy.close() }
  } finally { vi.useRealTimers(); writer.close() }
})

it.each(['sessions', 'messages'])('admits original input while %s backup integrity verification is held', async source => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  const queue = new DurableAgentMuxMessageQueue(join(path, 'messages.ndjson'))
  const expectedRun = { runId: 'original-run' }
  const save = (submissionId: string) => queue.savePromptInput({
    key: { kind: 'prompt', agentSessionId: 'recipient', expectedRun, submissionId },
    admissionIntent: { kind: 'manual-actor', expectedRun }, execution: 'immediate',
    environment: { providerId: 'codex', executorId: 'codex' }, source: { kind: 'prompt', authorHuman: true, prompt: 'Original' }
  })
  await store.loadMetadata()
  await save('prior')
  const live = source === 'sessions' ? store.path : queue.path
  const db = new DatabaseSync(live)
  try { db.exec('CREATE TABLE unrelated (payload BLOB); INSERT INTO unrelated VALUES (zeroblob(4194304))') }
  finally { db.close() }
  const recovery = owner(path, [source === 'sessions' ? sessionRecoverySource(store) : queue.storageRecoverySource()])
  const checks: string[] = []
  const prepare = DatabaseSync.prototype.prepare
  const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql) {
    if (/quick_check/i.test(sql)) checks.push(sql)
    return prepare.call(this, sql)
  })
  let signal!: (worker: import('node:worker_threads').Worker) => void
  const checking = new Promise<import('node:worker_threads').Worker>(resolve => { signal = resolve })
  control.holdCheck = signal
  const capture = recovery.capture()
  const worker = await Promise.race([checking, capture.then(() => null)])
  try {
    expect(worker, 'the Host may not scan the whole database on its input thread').toBeTruthy()
    expect(control.checks).toContainEqual({ kind: 'sqlite', automatic: false })
    expect(control.checks.every(check => check.automatic === false)).toBe(true)
    expect(recovery.status().state).toBe('capturing')
    const saved = await save('during-check')
    expect(saved?.intent.key).toMatchObject({ submissionId: 'during-check', expectedRun })
    const reopened = new DurableAgentMuxMessageQueue(queue.path)
    expect(await reopened.inspectInput({ key: saved!.intent.key })).toEqual(saved)
    expect(recovery.status().state).toBe('capturing')
  } finally {
    control.holdCheck = undefined
    worker?.postMessage('continue')
    spy.mockRestore()
  }
  expect((await capture).gaps).toEqual([])
  expect(checks).toEqual([])
})

it.each(['sessions', 'messages'])('rejects a %s candidate whose identity is intact but integrity is broken', async source => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  const queue = new DurableAgentMuxMessageQueue(join(path, 'messages.ndjson'))
  await store.loadMetadata()
  await queue.readConversationInputCut('recipient')
  const recovery = owner(path, [source === 'sessions' ? sessionRecoverySource(store) : queue.storageRecoverySource()])
  const original = await recovery.capture()
  expect(original.gaps).toEqual([])
  const target = source === 'sessions' ? 'database' : 'journal'
  control.afterBackup = file => {
    if (basename(file) !== target + '.sqlite') return
    // Break a private B-tree page, keeping the application ID, schema and identity readable.
    const db = new DatabaseSync(file)
    let offset: number
    try {
      db.exec('CREATE TABLE probe (n INTEGER)')
      const rootPage = db.prepare("SELECT rootpage FROM sqlite_schema WHERE name='probe'").get()!.rootpage
      offset = (Number(rootPage) - 1) * Number(db.prepare('PRAGMA page_size').get()!.page_size)
    } finally { db.close() }
    const fd = openSync(file, 'r+')
    try { writeSync(fd, Buffer.from([0]), 0, 1, offset) } finally { closeSync(fd) }
  }
  const broken = await recovery.capture()
  expect(broken.gaps).toEqual([expect.objectContaining({ sourceId: source === 'sessions' ? 'core.sessions' : 'core.message-intents' })])
  expect((await recovery.readManifest(broken.generationId)).manifest.sources.flatMap(item => item.members.map(m => m.id))).not.toContain(target)
  expect((await recovery.inspect(original.generationId)).manifestHash).toBe(original.manifestHash)
})

it('captures the full original physical database including private future tables, incarnation and historical rows', async () => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  await store.loadMetadata()
  const db = new DatabaseSync(store.path)
  db.exec('CREATE TABLE preservation_probe (id TEXT PRIMARY KEY, private_json TEXT NOT NULL)')
  db.prepare('INSERT INTO preservation_probe VALUES (?, ?)').run('original-proof', JSON.stringify({ privateSeed: 'synthetic-secret', receipt: 'original-ack' }))
  const incarnation = String(db.prepare('SELECT incarnation FROM identity').get()!.incarnation); db.close()
  const recovery = owner(path, [sessionRecoverySource(store)]), receipt = await recovery.capture()
  expect(receipt.gaps).toEqual([]); expect(receipt.memberCount).toBe(3)
  const { manifest } = await recovery.readManifest(receipt.generationId), member = manifest.sources[0]!.members.find(member => member.id === 'database')!
  const snapshot = new DatabaseSync(recovery.blobPath(member.sha256), { readOnly: true })
  try {
    expect(snapshot.prepare("SELECT 1 FROM sqlite_schema WHERE name='preservation_probe'").get()).toBeTruthy()
    expect(snapshot.prepare('SELECT private_json FROM preservation_probe WHERE id=?').get('original-proof')?.private_json).toContain('original-ack')
    expect(snapshot.prepare('SELECT incarnation FROM identity').get()?.incarnation).toBe(incarnation)
  } finally { snapshot.close() }
  const marker = manifest.sources[0]!.members.find(member => member.id === 'incarnation')!
  expect(await readFile(recovery.blobPath(marker.sha256), 'utf8')).toBe(incarnation)
  expect((await recovery.inspect(receipt.generationId)).manifestHash).toBe(receipt.manifestHash)
})

// Probe the actual file and volume. Only a clone with a stable data
// generation can qualify the single-file Session cut.
async function qualifiedSessionClone(file: string): Promise<boolean> {
  const source = await open(file, 'r')
  try {
    return (await cloneNativeFile(source, dirname(file), 'probe', undefined, { dataOnly: true })).dataGeneration !== undefined
  } catch (error) {
    expect(error).toMatchObject({ code: 'AGENT_SESSION_HISTORY_SNAPSHOT_UNAVAILABLE' })
    return false
  } finally { await source.close() }
}

it.each(['before', 'after'] as const)('admits a second Store write %s taking an automatic Session snapshot', async phase => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  const original = normalizeStoredAgentSession({ kind: 'agent', agentSessionId: 'original-session', providerId: 'codex', executorId: 'codex',
    hostId: 'local', workspacePath: path, run: { runId: 'original-run' }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'binding', hookToken: 'token' })
  await store.compareAndSwap(null, original)
  const qualified = await qualifiedSessionClone(store.path)
  const { subscribe: _watch, ...sessions } = sessionRecoverySource(store)
  const recovery = owner(path, [sessions])
  const baseline = await recovery.capture()
  expect(baseline.gaps).toEqual([])
  const writer = new AgentMuxFileAgentSessionStore(store.path)
  const freezing = { ...original, updatedAt: 2 }
  await writer.compareAndSwap(original, freezing)
  let committed: number | undefined, failure: unknown, lockedAtClose: boolean | undefined
  const native = createRequire(import.meta.url)('fs-native-extensions') as {
    tryLock(fd: number): boolean; waitForLock(fd: number): Promise<void>
  }
  const rejoin = vi.spyOn(native, 'waitForLock')
  // Hold the native call open until the independent Store commits and the
  // original Store reads that commit. Neither side may rely on a watch event.
  control.onCut = async (method, point, source) => {
    if (phase !== point || method !== (qualified ? 'clone' : 'online')) return
    control.onCut = undefined
    try {
      await writer.compareAndSwap(freezing, { ...freezing, updatedAt: 3 }, AbortSignal.timeout(3000))
      committed = (await store.readMetadata(original.agentSessionId))?.updatedAt
      if (source) {
        rejoin.mockRejectedValueOnce(Object.assign(Error('Interrupted lock wait'), { code: 'EINTR' }))
        // A different open file description must be denied at the instant
        // the raw database descriptor closes, even after the interrupted wait.
        const close = source.close.bind(source)
        source.close = async () => {
          const contender = openSync(store.path + '.lock', 'r+')
          try { lockedAtClose = !native.tryLock(contender) }
          finally { closeSync(contender); await close() }
        }
      }
    } catch (error) { failure = error }
  }
  const snapshot = async (generationId: string) => {
    const { manifest } = await recovery.readManifest(generationId)
    const database = manifest.sources.flatMap(source => source.members).find(member => member.id === 'database')
    if (!database) return null
    return new AgentMuxFileAgentSessionStore(recovery.blobPath(database.sha256)).readMetadata(original.agentSessionId)
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  try {
    const next = () => {
      vi.advanceTimersByTime(30_000)
      expect(recovery.status().state).toBe('capturing')
      return recovery.capture({ changedOnly: true })
    }
    recovery.start({ automatic: true })
    recovery.changed('core.sessions')
    const raced = await next()
    expect(failure).toBeUndefined()
    expect(committed).toBe(3)
    if (qualified && phase === 'after') {
      expect(rejoin.mock.calls.length).toBeGreaterThanOrEqual(2)
      expect(lockedAtClose).toBe(true)
    }
    if (qualified && phase === 'before') {
      expect(raced.gaps).toContainEqual({ sourceId: 'core.sessions', code: 'RECOVERY_SOURCE_CHANGED' })
    } else {
      expect(raced.gaps).toEqual([])
      expect(recovery.status().issue).toBeNull()
    }
    expect(recovery.status().pending).toBe(true)
    const frozen = await snapshot(raced.generationId)
    if (phase === 'after') expect(frozen).toMatchObject({ run: original.run, updatedAt: 2 })
    else if (qualified) expect(frozen).toBeNull()
    else expect(frozen).toMatchObject({ run: original.run, updatedAt: 3 })
    expect(await snapshot(baseline.generationId)).toMatchObject({ run: original.run, updatedAt: 1 })
    const retried = await next()
    expect(retried.gaps).toEqual([])
    expect(await snapshot(retried.generationId)).toMatchObject({ run: original.run, updatedAt: 3 })
  } finally { rejoin.mockRestore(); vi.useRealTimers() }
})

// Observe the kernel's actual extent-map identity on the volume under test.
// Elapsed time alone cannot distinguish a detached snapshot from a warm cache.
async function extentAttribute(path: string, attribute: number) {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi')
  const get = koffi.load('/usr/lib/libSystem.B.dylib').func('int fgetattrlist(int fd, const void *attributes, void *result, size_t size, unsigned long options)')
  const attributes = Buffer.alloc(24), result = Buffer.alloc(64)
  attributes.writeUInt16LE(5)
  attributes.writeUInt32LE(0x80000000, 4) // ATTR_CMN_RETURNED_ATTRS
  attributes.writeUInt32LE(attribute, 20)
  const file = await open(path, 'r')
  try {
    expect(get(file.fd, attributes, result, result.length, 0x20)).toBe(0)
    expect(result.readUInt32LE(20)).toBe(attribute)
    return result.readBigUInt64LE(24)
  } finally { await file.close() }
}
const cloneId = (path: string) => extentAttribute(path, 0x100) // ATTR_CMNEXT_CLONEID
const privateBytes = async (path: string) => Number(await extentAttribute(path, 0x8)) // ATTR_CMNEXT_PRIVATESIZE

it('keeps the original automatic Session snapshot and retries a racing write without a full online copy when cloning is qualified', async ({ task }) => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  const run = { runId: 'original-run' }, agentSessionId = 'original-session', submissionId = 'old-input'
  const text = 'retained input', plan = { kind: 'render-then-submit' as const, payload: text, renderedText: text, submit: '\r' }
  const original = normalizeStoredAgentSession({ kind: 'agent', agentSessionId, providerId: 'codex', executorId: 'codex',
    hostId: 'local', workspacePath: path, run, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'binding', hookToken: 'token' })
  const admission = { operationId: terminalPromptPhaseOperationIdentity(original, submissionId, 'payload', text),
    submissionId, startByte: 0, endByte: Buffer.byteLength(text), acknowledged: true,
    inputKey: { kind: 'prompt' as const, agentSessionId, expectedRun: run, submissionId },
    intent: { run, ownerInstanceId: 'synthetic-runtime', prompt: text, plan, message: { userContent: text }, execution: 'immediate' as const } }
  const session = { ...original, promptCompletionAdmission: admission }
  await store.compareAndSwap(null, session)
  const incarnation = await readFile(store.path + '.sqlite-identity', 'utf8')
  const db = new DatabaseSync(store.path)
  try {
    expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('delete')
    db.exec('CREATE TABLE unrelated_history(body BLOB)')
    db.prepare('INSERT INTO unrelated_history VALUES (zeroblob(?))').run(16 * 1024 * 1024)
  } finally { db.close() }

  const qualified = await qualifiedSessionClone(store.path)
  const { subscribe: _watch, ...sessions } = sessionRecoverySource(store)
  const recovery = owner(path, [sessions])
  const online = vi.fn(async () => {})
  control.beforeBackup = online
  let clones = 0, automaticCuts = 0, writesDuringVerification = 0
  let candidate: string | undefined
  control.afterBackup = file => { candidate = file }
  const liveBytes = await readFile(store.path)
  if (qualified) {
    expect(await cloneId(join(path, 'probe'))).toBe(await cloneId(store.path))
    await unlink(join(dirname(store.path), 'probe'))
  }
  let splitBytes = 0
  control.backupIo = (op, _file, bytes) => {
    if (op === 'clone') clones++
    if (op === 'write') splitBytes += bytes!
  }
  const readCut = async (generationId: string, updatedAt: number) => {
    const { manifest } = await recovery.readManifest(generationId)
    const members = manifest.sources[0]!.members
    const file = (id: string) => recovery.blobPath(members.find(member => member.id === id)!.sha256)
    expect(await readFile(file('incarnation'), 'utf8')).toBe(incarnation)
    const snapshot = new AgentMuxFileAgentSessionStore(file('database'))
    expect(await snapshot.readMetadata(agentSessionId)).toMatchObject({ agentSessionId, run, updatedAt })
    expect((await snapshot.readPromptAdmission(agentSessionId, run, submissionId))?.admission).toMatchObject(admission)
    return file('database')
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  try {
    const automatic = () => {
      vi.advanceTimersByTime(30_000)
      expect(recovery.status().state).toBe('capturing')
      automaticCuts++
      return recovery.capture({ changedOnly: true })
    }
    const checking = new Promise<import('node:worker_threads').Worker>(resolve => { control.holdCheck = resolve })
    recovery.start({ automatic: true })
    recovery.changed('core.sessions')
    const capturing = automatic()
    const worker = await Promise.race([checking, capturing.then(() => null)])
    try {
      expect(worker).toBeTruthy()
      if (qualified) {
        expect(await cloneId(candidate!)).not.toBe(await cloneId(store.path))
        expect((await readFile(candidate!)).equals(liveBytes)).toBe(true)
        expect((await readFile(store.path)).equals(liveBytes)).toBe(true)
      }
      const writer = new AgentMuxFileAgentSessionStore(store.path)
      await writer.compareAndSwap(session, { ...session, updatedAt: 2 })
      expect((await store.readMetadata(agentSessionId))?.updatedAt).toBe(2)
      expect(recovery.status().state).toBe('capturing')
      writesDuringVerification++
    } finally {
      control.holdCheck = undefined
      worker?.postMessage('continue')
    }
    const raced = await capturing
    expect(raced.gaps).toEqual([])
    expect(recovery.status()).toMatchObject({ pending: true, issue: null })
    const racedDatabase = await readCut(raced.generationId, 1)
    const racedWriteBytes = splitBytes
    expect(control.checks).toContainEqual({ kind: 'digest', automatic: true })
    expect(control.checks.every(check => check.automatic === true)).toBe(true)
    control.checks.length = 0
    const rechecking = new Promise<import('node:worker_threads').Worker>(resolve => { control.holdCheck = resolve })
    const settling = automatic()
    const held = await Promise.race([rechecking, settling.then(() => null)])
    try {
      expect(held).toBeTruthy()
      expect(control.checks.splice(0)).toEqual([{ kind: 'sqlite', automatic: true }])
      // Inspect the previous point on the same owner while the automatic check
      // is still waiting. Its forced digest has its own scheduling context.
      expect(await recovery.inspect(raced.generationId)).toMatchObject({ manifestHash: raced.manifestHash, verification: 'members' })
      expect(recovery.status().state).toBe('capturing')
      expect(control.checks.splice(0)).toEqual([{ kind: 'digest', automatic: false }])
    } finally {
      control.holdCheck = undefined
      held?.postMessage('continue')
    }
    const settled = await settling
    expect(control.checks).toContainEqual({ kind: 'digest', automatic: true })
    expect(control.checks.every(check => check.automatic === true)).toBe(true)
    expect(settled.gaps).toEqual([])
    expect(recovery.status()).toMatchObject({ pending: false, issue: null })
    const settledDatabase = await readCut(settled.generationId, 2)
    const database = await lstat(store.path)
    let cloneCost
    if (qualified) {
      // Count only private Session database writes. The retry contains a real
      // commit, so replay the notification once more at its stable revision.
      const writeBytes = splitBytes
      recovery.changed('core.sessions')
      const replay = await automatic()
      expect(replay.generationId).toBe(settled.generationId)
      expect(recovery.status().pending).toBe(false)
      const replayWriteBytes = splitBytes - writeBytes
      // Sample distinct published database objects together, after the owner settles.
      expect(racedDatabase).not.toBe(settledDatabase)
      const racedPrivateBytes = await privateBytes(racedDatabase)
      const settledPrivateBytes = await privateBytes(settledDatabase)
      const retainedBytes = racedPrivateBytes + settledPrivateBytes
      cloneCost = { writeBytes, replayWriteBytes, retainedBytes, racedPrivateBytes, settledPrivateBytes }
      expect(retainedBytes, 'Published Session cuts must share untouched history').toBeLessThanOrEqual(512 * 1024)
      expect(racedWriteBytes).toBe(database.blksize)
      expect(writeBytes - racedWriteBytes).toBe(database.blksize)
      expect(replayWriteBytes).toBe(0)
    }
    Object.assign(task.meta, { benchmark: { sessionSnapshot: {
      databaseBytes: database.size, qualified: Number(qualified), clones, onlineCopies: online.mock.calls.length, ...cloneCost,
      automaticCuts, writesDuringVerification, raceGaps: raced.gaps.length, retryGaps: settled.gaps.length
    } } })
    expect(online).toHaveBeenCalledTimes(qualified ? 0 : 2)
    expect(clones).toBe(qualified ? 2 : 0)
  } finally { vi.useRealTimers() }
})

it('keeps the automatic Session snapshot when another process commits during private extent separation', async () => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  const original = normalizeStoredAgentSession({ kind: 'agent', agentSessionId: 'existing', providerId: 'codex', executorId: 'codex',
    hostId: 'local', workspacePath: path, run: { runId: 'original' }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'binding', hookToken: 'token' })
  await store.compareAndSwap(null, original)
  if (!await qualifiedSessionClone(store.path)) return
  await unlink(join(path, 'probe'))
  const { subscribe: _watch, ...sessions } = sessionRecoverySource(store)
  const recovery = owner(path, [sessions])
  const online = control.beforeBackup = vi.fn(async () => {})
  // A different process shares the Store lock but not the local split wait.
  control.splitWrite = async () => {
    control.splitWrite = undefined
    const child = spawn(process.execPath, ['--no-warnings', '--experimental-loader',
      fileURLToPath(new URL('./helpers/prompt-receipt-source-loader.mjs', import.meta.url)),
      fileURLToPath(new URL('./fixtures/session-durability/writer.mjs', import.meta.url)), 'insert', store.path, 'later'],
    { env: { ...process.env, AGENTMUX_TEST_DURABILITY_STORE_MODULE: new URL('../src/agent-session-store.ts', import.meta.url).href },
      stdio: ['pipe', 'ignore', 'inherit'] })
    child.stdin.end('commit')
    const [code] = await once(child, 'exit')
    if (code !== 0) throw Error('The independent Session writer failed')
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  try {
    recovery.start({ automatic: true })
    recovery.changed('core.sessions')
    for (const pending of [true, false]) {
      vi.advanceTimersByTime(30_000)
      expect(recovery.status().state).toBe('capturing')
      const cut = await recovery.capture({ changedOnly: true })
      expect((await store.readMetadata('later'))?.run.runId).toBe('run-later')
      expect(cut.gaps).toEqual([])
      expect(recovery.status().pending).toBe(pending)
      const { manifest } = await recovery.readManifest(cut.generationId)
      const database = manifest.sources[0]!.members.find(member => member.id === 'database')!
      const snapshot = new AgentMuxFileAgentSessionStore(recovery.blobPath(database.sha256))
      expect((await snapshot.readMetadata('existing'))?.run).toEqual(original.run)
      expect((await snapshot.readMetadata('later'))?.run.runId).toBe(pending ? undefined : 'run-later')
    }
    expect(online).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it('isolates a pending extent split from unrelated writers, cancellation and a failed backup', async () => {
  const path = await root(), h = await rpcOwnerFixture(['recipient', 'other'])
  const hosted = await hostedTestClient(h.client)
  const store = h.store
  const original = (await store.readMetadata('recipient'))!
  try {
    if (!await qualifiedSessionClone(store.path)) return
    await unlink(join(dirname(store.path), 'probe'))
    const recovery = owner(path, [sessionRecoverySource(store)])
    const previous = await recovery.capture()
    let entered!: () => void, resume!: () => void
    const pending = new Promise<void>(resolve => { entered = resolve })
    const release = new Promise<void>(resolve => { resume = resolve })
    control.splitWrite = async () => {
      entered()
      await release
      throw Object.assign(new Error('failed candidate write'), { code: 'EIO' })
    }
    const capture = recovery.capture()
    try {
      expect(await Promise.race([pending.then(() => true), capture.then(() => false)])).toBe(true)
      const controller = new AbortController()
      const cancelled = store.compareAndSwap(original, { ...original, updatedAt: original.updatedAt + 1 }, controller.signal)
      const writer = new AgentMuxFileAgentSessionStore(store.path)
      const current = { ...original, updatedAt: original.updatedAt + 2 }
      const other = new AgentMuxFileAgentSessionStore(join(path, 'other.sqlite'))
      await other.compareAndSwap(null, original)
      expect((await other.readMetadata('recipient'))?.updatedAt).toBe(original.updatedAt)
      for (const agentSessionId of ['recipient', 'other']) {
        await hosted.sdk.writeAgent({ agentSessionId, expectedRun: { runId: 'run-' + agentSessionId }, data: '\x1b[B', source: 'user' })
      }
      expect(h.rawInput.mock.calls.map(([id]) => id)).toEqual(['run-recipient', 'run-other'])
      controller.abort()
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
      const changed = writer.compareAndSwap(original, current)
      expect((await new AgentMuxFileAgentSessionStore(store.path).readMetadata('recipient'))?.updatedAt).toBe(original.updatedAt)
      resume()
      await changed
      expect((await writer.readMetadata('recipient'))?.updatedAt).toBe(current.updatedAt)
      expect((await capture).gaps).toContainEqual(expect.objectContaining({ sourceId: 'core.sessions' }))
      expect((await recovery.inspect(previous.generationId)).manifestHash).toBe(previous.manifestHash)
      control.splitWrite = undefined
      expect((await recovery.capture()).gaps).toEqual([])
    } finally { resume(); await capture }
  } finally { await hosted.dispose(); await h.close() }
})

it.each(['WAL', 'PERSIST'])('uses online backup for a %s Session snapshot with a live journal', async mode => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  await store.loadMetadata()
  const writer = new DatabaseSync(store.path)
  try {
    writer.exec(`PRAGMA journal_mode=${mode}; PRAGMA wal_autocheckpoint=0; CREATE TABLE journal_probe(value INTEGER); INSERT INTO journal_probe VALUES(42)`)
    expect((await lstat(store.path + (mode === 'WAL' ? '-wal' : '-journal'))).size).toBeGreaterThan(0)
    const online = vi.fn(async () => {})
    control.beforeBackup = online
    const recovery = owner(path, [sessionRecoverySource(store)])
    const cut = await recovery.capture()
    expect(cut.gaps).toEqual([])
    expect(online).toHaveBeenCalledOnce()
    const { manifest } = await recovery.readManifest(cut.generationId)
    const snapshot = new DatabaseSync(recovery.blobPath(manifest.sources[0]!.members.find(m => m.id === 'database')!.sha256), { readOnly: true })
    try { expect(snapshot.prepare('SELECT value FROM journal_probe').get()?.value).toBe(42) }
    finally { snapshot.close() }
  } finally { writer.close() }
})

it('slow online backup keeps a consistent original incarnation while ordinary saving continues', async () => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  const original = normalizeStoredAgentSession({ kind: 'agent', agentSessionId: 'original-session', providerId: 'claude', executorId: 'proof',
    hostId: 'local', workspacePath: path, run: { runId: 'original-run' }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'binding', hookToken: 'token' })
  await store.compareAndSwap(null, original)
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve }), held = new Promise<void>(resolve => { release = resolve })
  control.rejectClone = true
  control.beforeBackup = async () => { enter(); await held }
  const recovery = owner(path, [sessionRecoverySource(store)]), capturing = recovery.capture()
  await entered
  const writer = new AgentMuxFileAgentSessionStore(store.path)
  let committed = false
  const changing = writer.compareAndSwap(original, { ...original, updatedAt: 2 }).then(() => { committed = true })
  try { await changing.catch(() => {}); expect(committed).toBe(true) } finally { release() }
  const captured = await capturing
  const snapshotMember = (await recovery.readManifest(captured.generationId)).manifest.sources[0]!.members[0]!
  const snapshotStore = new AgentMuxFileAgentSessionStore(recovery.blobPath(snapshotMember.sha256))
  expect((await snapshotStore.readMetadata(original.agentSessionId))?.updatedAt).toBe(2)
  expect((await store.readMetadata(original.agentSessionId))?.updatedAt).toBe(2)
})

it('confirms an empty generation directory before releasing its last object', async () => {
  const path = await root(), recovery = owner(path, [])
  const directory = join(recovery.directory, 'generations'), orphan = recovery.blobPath(recoveryDigest('original'))
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await mkdir(dirname(orphan), { mode: 0o700 })
  await writeFile(orphan, 'original', { mode: 0o600 })
  control.availableBytes = 0n
  control.directoryFailure = directory
  await expect(recovery.capture()).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
  expect(existsSync(orphan)).toBe(true)
  control.directoryFailure = ''
  await expect(recovery.capture()).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
  expect(existsSync(orphan)).toBe(false)
})

it('reclaims new links across repeated source failures without rotating history or sweeping collisions', async () => {
  const path = await root(), data = join(path, 'files'), live = join(data, 'a'), missing = join(data, 'b')
  await mkdir(data)
  await writeFile(live, 'protected')
  await writeFile(missing, 'restore me')
  const source = recoveryDirectorySource('files', data, { restoreInertFiles: true })
  const recovery = owner(path, [source], 1), original = await recovery.capture()
  await unlink(missing)
  const pin = { generationId: original.generationId, manifestHash: original.manifestHash,
    selectors: [{ sourceId: source.id, memberId: 'b' }], operationId: 'recover-missing' }
  await expect(recovery.restorePreflight(pin)).resolves.toMatchObject({ state: 'prepared' })
  await writeFile(join(data, 'z'), 'blocked')
  const blob = (body: string) => recovery.blobPath(recoveryDigest(body))
  const history = join(recovery.directory, 'generations', original.generationId + '.json')
  const links: string[] = [], historyReads: string[] = []
  control.afterLink = async target => { links.push(target) }
  control.backupIo = (op, target) => {
    if (op === 'link' && target === blob('blocked')) throw Object.assign(Error('link failed'), { code: 'EIO' })
    if ((op === 'read' && target === history) || (op === 'open' && [blob('protected'), blob('restore me')].includes(target))) historyReads.push(target)
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    recovery.start({ automatic: true })
    const retry = async (body: string) => {
      await writeFile(live, body)
      links.length = 0; historyReads.length = 0
      recovery.changed(source.id)
      vi.advanceTimersByTime(30_000)
      expect(recovery.status().state).toBe('capturing')
      return await recovery.capture({ changedOnly: true })
    }
    const first = await retry('orphan-0')
    expect(first.gaps).toEqual([{ sourceId: source.id, code: 'EIO' }])
    expect(existsSync(blob('orphan-0'))).toBe(false)
    for (const version of ['orphan-1', 'orphan-2']) {
      expect((await retry(version)).generationId).toBe(first.generationId)
      expect(links).toEqual([blob(version)])
      expect(existsSync(blob(version))).toBe(false)
      expect(historyReads).toEqual([history])
    }
    // A link collision cannot leave new bytes behind. A real link can also
    // repair a missing object referenced by an older immutable manifest.
    expect((await retry('protected')).generationId).toBe(first.generationId)
    expect(links).toEqual([])
    expect(historyReads).toEqual([])
    await unlink(blob('protected'))
    expect((await retry('protected')).generationId).toBe(first.generationId)
    expect(links).toEqual([blob('protected')])
    expect((await recovery.inspect(original.generationId)).manifestHash).toBe(original.manifestHash)

    const record = join(recovery.directory, 'restore-operations', pin.operationId, 'operation.json')
    const receipt = await readFile(record, 'utf8')
    await writeFile(record, receipt.replace(pin.manifestHash, '0'.repeat(64)))
    expect((await retry('unconfirmed')).generationId).toBe(first.generationId)
    expect(existsSync(blob('unconfirmed'))).toBe(true)
    expect(recovery.status().issue).toBe('STORAGE_RECOVERY_INVALID')
    await writeFile(record, receipt)
    control.backupIo = undefined
    const next = await retry('current')
    expect(existsSync(blob('unconfirmed'))).toBe(false)
    expect(recovery.status().issue).toBeNull()
    expect(next.gaps).toEqual([])
    expect(await readFile(blob('current'), 'utf8')).toBe('current')
    await expect(recovery.restoreApply(pin.operationId)).resolves.toMatchObject({ state: 'complete' })
    expect(await readFile(missing, 'utf8')).toBe('restore me')
    expect(await readFile(live, 'utf8')).toBe('current')
  } finally { vi.useRealTimers() }
})

it('runs cold automatic maintenance once even without new content and keeps uncertain references', async () => {
  const path = await root(), file = join(path, 'original')
  await writeFile(file, 'retained')
  const source = fileSource('owner', file), initial = owner(path, [source])
  const kept = await initial.capture()
  await initial.dispose()
  const abandoned = await abandonedPreparation(initial, source.id)
  const orphan = initial.blobPath(recoveryDigest('unpublished'))
  await writeFile(orphan, 'unpublished', { mode: 0o600 })
  const generations = join(initial.directory, 'generations'), unknown = join(generations, 'other.json')
  await writeFile(unknown, '{}', { mode: 0o600 })

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    const run = async (recovery: AgentMuxStorageRecovery) => {
      vi.advanceTimersByTime(30_000)
      expect(recovery.status().state).toBe('capturing')
      expect((await recovery.capture({ changedOnly: true })).generationId).toBe(kept.generationId)
    }
    const cold = owner(path, [source])
    cold.start({ automatic: false })
    await vi.waitFor(() => expect(cold.status().lastGeneration?.generationId).toBe(kept.generationId))
    expect(existsSync(abandoned)).toBe(true)
    cold.start({ automatic: true })
    await run(cold)
    expect(existsSync(abandoned)).toBe(false)
    expect(existsSync(orphan)).toBe(true)
    expect(cold.status().issue).toBe('RECOVERY_RETAINED_GENERATION_UNAVAILABLE')
    await cold.dispose()

    await unlink(unknown)
    const next = owner(path, [source])
    const deferred = await abandonedPreparation(next, source.id)
    next.start({ automatic: true })
    await vi.waitFor(() => expect(next.status().lastGeneration?.generationId).toBe(kept.generationId))
    control.backupIo = (op, target) => {
      if (op === 'lstat' && target === deferred) throw Object.assign(Error('busy'), { code: 'EIO' })
    }
    await run(next)
    expect(next.status().issue).toBe('EIO')
    expect(existsSync(orphan)).toBe(false)
    expect((await next.inspect(kept.generationId)).manifestHash).toBe(kept.manifestHash)

    // A later notification alone must not rescan old objects or preparations.
    await writeFile(orphan, 'unpublished', { mode: 0o600 })
    const scanned: string[] = []
    control.backupIo = (op, target) => {
      if (op === 'lstat' && (target === orphan || target === deferred)) scanned.push(target)
    }
    next.changed(source.id)
    await run(next)
    expect(scanned).toEqual([])
    expect(next.status().issue).toBe('EIO')
    expect(existsSync(orphan)).toBe(true)
    expect(existsSync(deferred)).toBe(true)
    expect(await readdir(generations)).toEqual([kept.generationId + '.json'])

    // Retry the failed cleanup on a real publication, without a polling timer.
    await next.capture()
    expect(scanned).toContain(orphan)
    expect(scanned).toContain(deferred)
    expect(existsSync(deferred)).toBe(false)
    expect(next.status().issue).toBeNull()
  } finally { vi.useRealTimers() }
})

it('keeps the previous cut on a notification alone, but publishes changed coverage and explicit requests', async () => {
  const path = await root(), data = join(path, 'journal')
  await mkdir(data)
  await writeFile(join(data, 'draft'), 'retained')
  const source = recoveryDirectorySource('journal', data), recovery = owner(path, [source])
  const initial = await recovery.capture()
  const writes: string[] = []
  control.backupIo = (op, target) => { if (op === 'sync' || op === 'copy' || op === 'clone') writes.push(target) }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  try {
    recovery.start({ automatic: true })
    const automatic = async () => {
      recovery.changed('journal')
      vi.advanceTimersByTime(30_000)
      expect(recovery.status().state).toBe('capturing')
      return await recovery.capture({ changedOnly: true })
    }
    const unchanged = await automatic()
    expect(unchanged.generationId).toBe(initial.generationId)
    expect(recovery.status().pending).toBe(false)
    expect(writes).toEqual([])
    expect(await readdir(join(recovery.directory, 'generations'))).toEqual([initial.generationId + '.json'])
    await symlink('draft', join(data, 'unsupported'))
    const partial = await automatic()
    expect(partial.gaps).toContainEqual({ sourceId: source.id, memberId: 'unsupported', code: 'RECOVERY_NON_FILE_UNSUPPORTED' })
    await unlink(join(data, 'unsupported'))
    const complete = await automatic()
    expect(complete.gaps).toEqual([])
    expect(complete.generationId).not.toBe(initial.generationId)
    expect((await recovery.capture()).generationId).not.toBe(complete.generationId)
  } finally { vi.useRealTimers() }
})

it('paces expensive successful sources without delaying a changed draft or forgetting an in-flight write', async () => {
  const path = await root(), large = join(path, 'database'), small = join(path, 'draft')
  await writeFile(large, 'before'); await writeFile(small, 'before')
  const database = fileSource('large', large), draft = fileSource('small', small)
  const recovery = owner(path, [database, draft])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  try {
    database.capture.mockImplementationOnce(async output => {
      const cut = await fileSource('large', large).capture(output)
      vi.advanceTimersByTime(120_000)
      await writeFile(large, 'latest database')
      recovery.changed('large')
      return cut
    })
    recovery.start({ automatic: true })
    vi.advanceTimersByTime(30_000)
    await recovery.capture({ changedOnly: true })
    await writeFile(small, 'latest draft')
    recovery.changed('small')
    vi.advanceTimersByTime(30_000)
    const interim = await recovery.capture({ changedOnly: true })
    expect(database.capture).toHaveBeenCalledTimes(1)
    expect(draft.capture).toHaveBeenCalledTimes(2)
    expect(recovery.status().pending).toBe(true)
    const contents = async (id: string, sourceId: string) => {
      const { manifest } = await recovery.readManifest(id)
      const member = manifest.sources.find(s => s.id === sourceId)!.members[0]!
      return await readFile(recovery.blobPath(member.sha256), 'utf8')
    }
    expect(await contents(interim.generationId, 'small')).toBe('latest draft')
    expect(await contents(interim.generationId, 'large')).toBe('before')
    vi.advanceTimersByTime(90_000)
    expect(recovery.status().state).toBe('capturing')
    const last = await recovery.capture({ changedOnly: true })
    expect(await contents(last.generationId, 'large')).toBe('latest database')
    expect(recovery.status().pending).toBe(false)
  } finally { vi.useRealTimers() }
})

async function nativeHistoryFixture() {
  const h = await rpcOwnerFixture(['historical'], undefined, root => ({
    providerId: 'grok', executorId: 'grok',
    nativeHandle: { kind: 'provider', providerId: 'grok', sessionId: 'native-original', transcriptPath: join(root, 'native-original', 'updates.jsonl') }
  }))
  const directory = join(h.root, 'native-original'), history = join(directory, 'updates.jsonl')
  await mkdir(directory)
  await writeFile(join(directory, 'summary.json'), JSON.stringify({ info: { id: 'native-original', cwd: h.root } }))
  await writeFile(history, 'original')
  const source = h.client.storageRecoverySources().find(source => source.id === 'provider.native')!
  return { history, source, close: h.close }
}

it('keeps the published receipt through a clock rollback without permanently pinning a cut', async () => {
  const path = await root(), draft = join(path, 'draft')
  const recovery = owner(path, [fileSource('draft', draft)], 1)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    await writeFile(draft, 'before')
    const first = await recovery.capture()
    vi.setSystemTime(first.createdAt - 1)
    await writeFile(draft, 'current')
    const current = await recovery.capture()
    expect((await recovery.list()).map(point => point.generationId)).toContain(current.generationId)
    expect((await recovery.inspect(current.generationId)).manifestHash).toBe(current.manifestHash)
    vi.setSystemTime(first.createdAt + 1)
    await writeFile(draft, 'next')
    const next = await recovery.capture()
    expect((await recovery.list()).map(point => point.generationId)).toEqual([next.generationId])
  } finally { vi.useRealTimers() }
})

// Some filesystems require a second digest after publication. Allow the
// observed large reads at one MiB/s, plus one second for small siblings.
function digestWindowMs(bytes: number) {
  return (Math.ceil(bytes / (1024 * 1024)) + 1) * 1000
}

it('coalesces large Session cuts while drafts, manual captures and the original receipt stay available', async ({ task }) => {
  const path = await root(), draft = join(path, 'draft')
  await writeFile(draft, 'before')
  const store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  const original = normalizeStoredAgentSession({ kind: 'agent', agentSessionId: 'original', providerId: 'codex', executorId: 'codex',
    hostId: 'local', workspacePath: path, run: { runId: 'original-run' }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'binding', hookToken: 'token' })
  await store.compareAndSwap(null, original)
  const db = new DatabaseSync(store.path)
  try { db.exec('CREATE TABLE history AS SELECT zeroblob(64 * 1024 * 1024) AS body') } finally { db.close() }
  const { subscribe: _watch, ...sessions } = sessionRecoverySource(store), captures = vi.spyOn(store, 'captureRecovery')
  const recovery = owner(path, [sessions, fileSource('draft', draft)], 1)
  let hashed = 0
  control.hashed = bytes => { hashed += bytes }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  const automatic = (ms: number) => {
    vi.advanceTimersByTime(ms)
    expect(recovery.status().state).toBe('capturing')
    return recovery.capture({ changedOnly: true })
  }
  const read = async (id: string) => {
    const { manifest } = await recovery.readManifest(id)
    const database = manifest.sources.find(s => s.id === sessions.id)!.members.find(m => m.id === 'database')!
    return new AgentMuxFileAgentSessionStore(recovery.blobPath(database.sha256)).readMetadata(original.agentSessionId)
  }
  try {
    recovery.start({ automatic: true })
    const first = await automatic(30_000)
    const initialBytes = hashed
    expect(initialBytes).toBeGreaterThanOrEqual(64 * 1024 * 1024)
    const second = { ...original, updatedAt: 2 }
    await store.compareAndSwap(original, second)
    await writeFile(draft, 'after')
    recovery.changed()
    const interim = await automatic(30_000)
    const interimBytes = hashed - initialBytes
    expect(captures).toHaveBeenCalledTimes(1)
    expect(interimBytes).toBe(0)
    expect(interim.gaps).toEqual([{ sourceId: sessions.id, code: 'RECOVERY_CAPTURE_PENDING' }])
    expect(recovery.status()).toMatchObject({ pending: true, issue: null })
    const { manifest } = await recovery.readManifest(interim.generationId)
    expect(manifest.sources.find(s => s.id === 'draft')!.members[0]!.sha256).toBe(recoveryDigest('after'))
    expect(await read(first.generationId)).toMatchObject({ run: original.run, updatedAt: 1 })
    recovery.changed(sessions.id)
    const next = await automatic(digestWindowMs(initialBytes) - 30_000)
    expect(next.gaps).toEqual([])
    expect(await read(next.generationId)).toMatchObject({ run: original.run, updatedAt: 2 })
    expect(recovery.status().pending).toBe(false)
    expect(captures).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    await store.compareAndSwap(second, { ...second, updatedAt: 3 })
    recovery.changed(sessions.id)
    const manual = await recovery.capture()
    expect(await read(manual.generationId)).toMatchObject({ run: original.run, updatedAt: 3 })
    Object.assign(task.meta, { benchmark: { sessionCoalescing: { initialBytes, interimBytes, captures: captures.mock.calls.length } } })
  } finally { vi.useRealTimers() }
})

it('coalesces message journal digests while preserving saved inputs, pending coverage and explicit captures', async ({ task }) => {
  const path = await root(), draft = join(path, 'draft')
  const queue = new DurableAgentMuxMessageQueue(join(path, 'messages.ndjson')), expectedRun = { runId: 'original-run' }
  const save = (submissionId: string) => queue.savePromptInput({
    key: { kind: 'prompt', agentSessionId: 'recipient', expectedRun, submissionId },
    admissionIntent: { kind: 'manual-actor', expectedRun }, execution: 'immediate',
    environment: { providerId: 'codex', executorId: 'codex' }, source: { kind: 'prompt', authorHuman: true, prompt: submissionId }
  })
  await writeFile(draft, 'before')
  await save('first')
  const db = new DatabaseSync(queue.path)
  try { db.exec('CREATE TABLE history (body BLOB); INSERT INTO history VALUES(zeroblob(31 * 1024 * 1024))') }
  finally { db.close() }
  const { subscribe: _watch, ...journal } = queue.storageRecoverySource(), captures = vi.spyOn(journal, 'capture')
  const recovery = owner(path, [journal, fileSource('draft', draft)], 1)
  const inputs = async (generationId: string) => {
    const { manifest } = await recovery.readManifest(generationId)
    const members = manifest.sources.find(source => source.id === journal.id)!.members
    const open = (id: string) => new DatabaseSync(recovery.blobPath(members.find(member => member.id === id)!.sha256), { readOnly: true })
    const saved = open('journal'), mutex = open('mutex')
    try {
      expect(saved.prepare('SELECT incarnation FROM metadata').get()).toEqual(mutex.prepare('SELECT incarnation FROM journal_format').get())
      return saved.prepare("SELECT json_extract(json,'$.intent.key.submissionId') AS id FROM records WHERE json_extract(json,'$.kind')='input-intent' ORDER BY sequence").all().map(row => row.id)
    } finally { saved.close(); mutex.close() }
  }
  let hashed = 0
  control.hashed = bytes => { hashed += bytes }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  const automatic = (ms: number) => {
    vi.advanceTimersByTime(ms)
    expect(recovery.status().state).toBe('capturing')
    return recovery.capture({ changedOnly: true })
  }
  try {
    recovery.start({ automatic: true })
    const first = await automatic(30_000), initialBytes = hashed
    expect(first.gaps).toEqual([])
    expect(initialBytes).toBeGreaterThanOrEqual(31 * 1024 * 1024)
    const current = await save('second')
    await writeFile(draft, 'after')
    recovery.changed()
    const interim = await automatic(30_000), interimBytes = hashed - initialBytes
    expect(captures).toHaveBeenCalledTimes(1)
    expect(interimBytes).toBe(0)
    expect(interim.gaps).toEqual([{ sourceId: journal.id, code: 'RECOVERY_CAPTURE_PENDING' }])
    expect(recovery.status()).toMatchObject({ pending: true, issue: null })
    expect(await queue.inspectInput({ key: current!.intent.key })).toEqual(current)
    expect(await inputs(first.generationId)).toEqual(['first'])
    expect(await inputs(interim.generationId)).toEqual(['first'])
    recovery.changed(journal.id)
    const next = await automatic(Math.max(30_000, digestWindowMs(initialBytes) - 30_000))
    expect(next.gaps).toEqual([])
    expect(await inputs(next.generationId)).toEqual(['first', 'second'])
    expect((await recovery.list()).map(item => item.generationId)).toEqual([next.generationId])
    expect(recovery.status().pending).toBe(false)
    await save('third')
    recovery.changed(journal.id)
    expect(await inputs((await recovery.capture()).generationId)).toEqual(['first', 'second', 'third'])
    Object.assign(task.meta, { benchmark: { messageCoalescing: { initialBytes, interimBytes, captures: captures.mock.calls.length } } })
  } finally { vi.useRealTimers() }
})

it('paces a dirty message journal independently of the Session and native binding deadline', () => {
  const journal = 'core.message-intents', session = 'core.sessions', history = 'provider.native'
  const ids = [journal, session, history]
  const cuts: string[][] = []
  const scheduler = new BackupScheduler(new Map(ids.map(id => [id, fileSource(id, id)])), () => {
    const selected = scheduler.begin(true, true)!
    cuts.push([...selected])
    scheduler.published(selected, [], new Map())
    scheduler.finish()
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    scheduler.published(undefined, [], new Map(ids.map((id, index) =>
      [id, { elapsedMs: 1, hashedBytes: [190, 270, 300][index]! * 1024 * 1024 }])))
    scheduler.changed()
    vi.advanceTimersByTime(190_000)
    expect(cuts.splice(0)).toEqual([[journal]])
    vi.advanceTimersByTime(110_000)
    expect(cuts).toEqual([[session, history]])
  } finally { scheduler.dispose(); vi.useRealTimers() }
})

it('joins staggered dirty cuts without repeating large reads or pulling retries forward', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const session = 'core.sessions', history = 'provider.native'
  const sources = new Map([session, history].map(id => [id, fileSource(id, id)]))
  const cuts: string[][] = []
  const costs = new Map([[session, { elapsedMs: 1, hashedBytes: 270 * 1024 * 1024 }],
    [history, { elapsedMs: 1, hashedBytes: 300 * 1024 * 1024 }]])
  let racing = false
  const scheduler = new BackupScheduler(sources, () => {
    const selected = scheduler.begin(true, true)!
    cuts.push([...selected].sort())
    scheduler.published(selected, racing ? [{ sourceId: history, code: 'RECOVERY_SOURCE_CHANGED' }] : [], costs)
    scheduler.finish()
  })
  try {
    scheduler.published(new Set([session]), [], costs)
    scheduler.changed()
    vi.advanceTimersByTime(30_000)
    expect(cuts.splice(0)).toEqual([[history]])
    for (let round = 0; round < 3; round++) {
      scheduler.changed(session)
      // Joining just before the first timer fires must not restart the batch.
      if (round) vi.advanceTimersByTime(269_000)
      scheduler.changed(history)
      vi.advanceTimersByTime(round ? 31_000 : 270_000)
      expect(cuts.splice(0)).toEqual([[session, history]])
    }
    racing = true
    scheduler.changed(history)
    vi.advanceTimersByTime(300_000)
    expect(cuts.splice(0)).toEqual([[history]])
    racing = false
    scheduler.changed(session)
    vi.advanceTimersByTime(30_000)
    expect(cuts.splice(0)).toEqual([[session]])
    vi.advanceTimersByTime(270_000)
    expect(cuts.splice(0)).toEqual([[history]])
    // A cheaper source can finish several cuts without waking its larger peer.
    costs.set(session, { elapsedMs: 1, hashedBytes: 64 * 1024 * 1024 })
    scheduler.published(undefined, [], costs)
    for (let i = 0; i < 3; i++) {
      scheduler.changed()
      vi.advanceTimersByTime(64_000)
      expect(cuts.splice(0)).toEqual([[session]])
    }
    scheduler.changed()
    vi.advanceTimersByTime(108_000)
    expect(cuts.splice(0)).toEqual([[session, history]])
    // A 300 s peer's second interval would overlap a 570 s digest deadline.
    // Align at the latter, never at 300 s merely because both are dirty.
    costs.set(session, { elapsedMs: 1, hashedBytes: 300 * 1024 ** 2 })
    costs.set(history, { elapsedMs: 1, hashedBytes: 2280 * 1024 ** 2 })
    scheduler.published(undefined, [], costs)
    for (let i = 0; i < 2; i++) {
      scheduler.changed()
      vi.advanceTimersByTime(569_999)
      expect(cuts).toEqual([])
      vi.advanceTimersByTime(1)
      expect(cuts.splice(0)).toEqual([[session, history]])
    }
    expect(vi.getTimerCount()).toBe(0)
  } finally { scheduler.dispose(); vi.useRealTimers() }
})

it('keeps the last racing Session receipt while a pending draft cut reuses its bytes', async () => {
  const path = await root(), data = join(path, 'session'), draft = join(path, 'draft')
  const session = fileSource('core.sessions', data), gap = { sourceId: session.id, code: 'RECOVERY_SOURCE_CHANGED' }
  let racing = true
  const recovery = owner(path, [{ id: session.id, async capture(output) {
    return { ...await session.capture(output), gaps: racing ? [gap] : [] }
  } }, fileSource('draft', draft)], 1)
  await writeFile(data, 'original')
  await writeFile(draft, 'before')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  const next = () => {
    vi.advanceTimersByTime(30_000)
    expect(recovery.status().state).toBe('capturing')
    return recovery.capture({ changedOnly: true })
  }
  try {
    recovery.start({ automatic: true })
    await next()
    await writeFile(data, 'racing')
    const original = await next()
    expect(original.gaps).toEqual([gap])
    await writeFile(draft, 'after')
    recovery.changed('draft')
    const interim = await next()
    expect(interim.gaps).toEqual([gap, { sourceId: session.id, code: 'RECOVERY_CAPTURE_PENDING' }])
    expect((await recovery.list()).map(point => point.generationId)).toContain(original.generationId)
    expect((await recovery.inspect(original.generationId)).manifestHash).toBe(original.manifestHash)
    racing = false
    const stable = await next()
    expect(stable.gaps).toEqual([])
    expect((await recovery.list()).map(point => point.generationId)).toEqual([stable.generationId])
  } finally { vi.useRealTimers() }
})

it('limits native digest deferral without pacing unrelated sources or scheduling idle work', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const trigger = vi.fn(), native = 'provider.native', sessions = 'core.sessions'
  const sources = new Map([native, sessions, 'other'].map(id => [id, fileSource(id, id)]))
  const scheduler = new BackupScheduler(sources, trigger)
  try {
    const work = { elapsedMs: 1, hashedBytes: 760 * 1024 * 1024 }
    scheduler.published(undefined, [], new Map([[native, work], [sessions, work], ['other', work]]))
    expect(vi.getTimerCount()).toBe(0)
    scheduler.changed()
    vi.advanceTimersByTime(30_000)
    expect(trigger).toHaveBeenCalledTimes(1)
    expect(scheduler.begin(true, true)).toEqual(new Set(['other']))
    scheduler.finish()
    vi.advanceTimersByTime(269_999)
    expect(trigger).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(trigger).toHaveBeenCalledTimes(2)
    expect(scheduler.begin(true, true)).toEqual(new Set([native, sessions]))
    // A changing sibling leaves the source retryable but does not undo a completed digest.
    const retry = { elapsedMs: 1, hashedBytes: 64 * 1024 * 1024 }
    const ids = [native, sessions]
    scheduler.published(new Set(ids), ids.map(sourceId => ({ sourceId, code: 'RECOVERY_SOURCE_CHANGED' })),
      new Map(ids.map(id => [id, retry])))
    scheduler.finish()
    vi.advanceTimersByTime(63_999)
    expect(trigger).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    expect(trigger).toHaveBeenCalledTimes(3)
    expect(scheduler.begin(true, true)).toEqual(new Set([native, sessions]))
  } finally { scheduler.dispose(); vi.useRealTimers() }
})

it('paces multi-GiB cuts across sustained writes and converges without deferring drafts or a retry', ({ task }) => {
  const session = 'core.sessions', native = 'provider.native', journal = 'core.message-intents'
  const ids = [session, native, journal, 'draft']
  const work = new Map(ids.map((id, i) => [id, { elapsedMs: 1, hashedBytes: [8, 6, 2, 8][i]! * 1024 ** 3 }]))
  const cuts: string[][] = []
  let failed = true
  const scheduler = new BackupScheduler(new Map(ids.map(id => [id, fileSource(id, id)])), () => {
    const selected = scheduler.begin(true, true)!
    cuts.push([...selected].sort())
    scheduler.published(selected, failed ? [{ sourceId: journal, code: 'RECOVERY_SPACE_UNAVAILABLE' }] : [], work)
    failed = false
    scheduler.finish()
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    scheduler.published(undefined, [], work)
    scheduler.changed(session)
    scheduler.changed(native)
    scheduler.changed(journal)
    vi.advanceTimersByTime(511_999)
    expect(cuts).toEqual([])
    vi.advanceTimersByTime(1)
    expect(cuts.splice(0)).toEqual([[journal]])
    vi.advanceTimersByTime(511_999)
    expect(cuts).toEqual([])
    vi.advanceTimersByTime(1)
    expect(cuts.splice(0)).toEqual([[journal]])
    scheduler.changed('draft')
    vi.advanceTimersByTime(30_000)
    expect(cuts.splice(0)).toEqual([['draft']])
    // An hour of changes, including writes immediately before each deadline.
    for (let second = 1055; second <= 3600; second++) {
      scheduler.changed(session)
      scheduler.changed(native)
      vi.advanceTimersByTime(1000)
      if (second === 1799 || second === 3599) expect(scheduler.pending).toBe(true)
    }
    expect(cuts).toEqual([[session, native], [session, native]])
    expect(scheduler.pending).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    Object.assign(task.meta, { benchmark: { largeBackupSchedule: {
      sessionBytesPerCut: work.get(session)!.hashedBytes, nativeBytesPerCut: work.get(native)!.hashedBytes,
      jointCuts: cuts.length, elapsedMs: performance.now()
    } } })
  } finally { scheduler.dispose(); vi.useRealTimers() }
})

it('keeps paid multi-GiB reads out of cheap publication retries', () => {
  const session = 'core.sessions', ids = [session, 'draft']
  const cuts: string[][] = []
  const work = new Map([[session, { elapsedMs: 1, hashedBytes: 8 * 1024 ** 3 }]])
  const scheduler = new BackupScheduler(new Map(ids.map(id => [id, fileSource(id, id)])), () => {
    const selected = scheduler.begin(true, true)!
    cuts.push([...selected])
    scheduler.published(selected, [], new Map())
    scheduler.finish()
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    scheduler.failed(undefined, work, true)
    scheduler.finish()
    vi.advanceTimersByTime(30_000)
    expect(cuts.splice(0)).toEqual([['draft']])
    vi.advanceTimersByTime(1_769_999)
    expect(cuts).toEqual([])
    vi.advanceTimersByTime(1)
    expect(cuts.splice(0)).toEqual([[session]])
    // A failure before the first digest keeps the ordinary retry interval.
    scheduler.failed(new Set([session]), new Map(), true)
    scheduler.finish()
    vi.advanceTimersByTime(30_000)
    expect(cuts).toEqual([[session]])
  } finally { scheduler.dispose(); vi.useRealTimers() }
})

it('charges completed reads when generation publication loses its directory receipt', async () => {
  const path = await root(), file = join(path, 'history'), source = fileSource('provider.native', file)
  const recovery = owner(path, [source])
  await writeFile(file, 'history')
  await truncate(file, 32 * 1024 * 1024)
  let hashed = 0
  control.hashed = bytes => { hashed += bytes }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    control.directoryFailure = join(recovery.directory, 'generations')
    recovery.start({ automatic: true })
    vi.advanceTimersByTime(30_000)
    await expect(recovery.capture({ changedOnly: true })).rejects.toBeDefined()
    expect(hashed).toBeGreaterThanOrEqual(32 * 1024 * 1024)
    expect(recovery.status()).toMatchObject({ state: 'unavailable', pending: true })
    control.directoryFailure = ''
    vi.advanceTimersByTime(hashed * 1000 / 1024 ** 2 - 1)
    expect(recovery.status().state).toBe('unavailable')
    vi.advanceTimersByTime(1)
    expect(recovery.status().state).toBe('capturing')
    expect((await recovery.capture({ changedOnly: true })).gaps).toEqual([])
    expect(recovery.status().pending).toBe(false)
  } finally { vi.useRealTimers() }
})

it('keeps the same native revision when only capture time changes', async () => {
  const { source, history, close } = await nativeHistoryFixture()
  try {
    vi.useFakeTimers({ toFake: ['Date'] })
    const first = await source.capture(await root())
    expect(first.gaps).toEqual([])
    expect(first.members).toHaveLength(2)
    vi.setSystemTime(Date.now() + 1_000)
    const next = await source.capture(await root())
    expect(next.members[0]!.capturedAt).not.toBe(first.members[0]!.capturedAt)
    expect(next.revision).toBe(first.revision)
    await appendFile(history, 'changed')
    expect((await source.capture(await root())).revision).not.toBe(first.revision)
  } finally { vi.useRealTimers(); await close() }
})

it.for([false, true])('coalesces repeated native reads and preserves the original cut with an unrelated gap = %s', { timeout: 30_000 }, async (partial, { task }) => {
  const path = await root(), draft = join(path, 'draft')
  const { history, source: native, close } = await nativeHistoryFixture()
  if (partial) await mkdir(join(dirname(history), 'unsupported'))
  const gaps = partial ? [{ sourceId: native.id, memberId: 'historical', code: 'RECOVERY_NATIVE_NON_FILE_UNSUPPORTED' }] : []
  const issue = partial ? 'RECOVERY_COVERAGE_INCOMPLETE' : null
  const sources = [native, fileSource('draft', draft)]
  const recovery = owner(path, sources, 1)
  const size = 64 * 1024 * 1024
  await truncate(history, size)
  await writeFile(draft, 'before')
  let hashed = 0
  control.hashed = bytes => { hashed += bytes }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const automatic = async (ms: number) => {
    vi.advanceTimersByTime(ms)
    expect(recovery.status().state).toBe('capturing')
    return recovery.capture({ changedOnly: true })
  }
  try {
    recovery.start({ automatic: true })
    const first = await automatic(30_000)
    const initialBytes = hashed
    expect(first.gaps).toEqual(gaps)
    expect(initialBytes).toBeGreaterThanOrEqual(size)
    expect(initialBytes).toBeLessThanOrEqual(2 * size)
    await appendFile(history, 'a')
    await writeFile(draft, 'after')
    recovery.changed()
    const interim = await automatic(30_000)
    const interimWorkerBytes = hashed - initialBytes
    expect(interimWorkerBytes).toBe(0)
    expect(recovery.status()).toMatchObject({ pending: true, issue })
    expect(interim.gaps).toEqual([...gaps, { sourceId: native.id, code: 'RECOVERY_CAPTURE_PENDING' }])
    // The only ordinary slot is now occupied. Keep the last actual capture and its binding.
    expect((await recovery.list()).map(cut => cut.generationId)).toContain(first.generationId)
    expect((await recovery.readManifest(first.generationId)).manifest.gaps).toEqual(gaps)
    const { manifest } = await recovery.readManifest(interim.generationId)
    expect(manifest.sources.find(s => s.id === 'draft')!.members[0]!.sha256).toBe(recoveryDigest('after'))
    expect(manifest.sources.flatMap(s => s.members).find(m => m.target === history)!.bytes).toBe(size)

    // A new notification must not move the pending cut. Growth alone cannot attest the prefix.
    vi.advanceTimersByTime(29_000)
    const fd = openSync(history, 'r+')
    try { writeSync(fd, Buffer.from('changed'), 0, 7, size / 2) } finally { closeSync(fd) }
    await appendFile(history, 'b')
    recovery.changed(native.id)
    const capturing = automatic(digestWindowMs(initialBytes) - 59_000)
    expect(recovery.status().issue).toBe(issue)
    const latest = await capturing
    const refreshWorkerBytes = hashed - initialBytes - interimWorkerBytes
    expect(refreshWorkerBytes).toBeGreaterThanOrEqual(size + 2)
    expect(refreshWorkerBytes).toBeLessThanOrEqual(2 * (size + 2))
    expect(latest.gaps).toEqual(gaps)
    expect(recovery.status().pending).toBe(false)
    const expected = await hashRecoveryFile(history)
    const cold = owner(path, sources)
    const member = async (id: string) => (await cold.readManifest(id)).manifest.sources.flatMap(s => s.members).find(m => m.target === history)!
    expect(await member(latest.generationId)).toMatchObject(expected)
    await appendFile(history, 'c')
    recovery.changed(native.id)
    const beforeManual = hashed
    const manual = await recovery.capture()
    const manualBytes = hashed - beforeManual
    expect(recovery.status().pending).toBe(false)
    expect(await member(manual.generationId)).toMatchObject(await hashRecoveryFile(history))

    // Reusing the large file must not extend the delay for a small sibling.
    const sibling = join(dirname(history), 'note')
    hashed = 0
    for (const [delay, text] of [[digestWindowMs(manualBytes), 'small'], [30_000, 'next']] as const) {
      await writeFile(sibling, text)
      recovery.changed(native.id)
      const cut = await automatic(delay)
      const files = (await recovery.readManifest(cut.generationId)).manifest.sources.flatMap(s => s.members)
      expect(files.find(m => m.target === sibling)?.sha256).toBe(recoveryDigest(text))
      expect(hashed).toBe(0)
    }
    Object.assign(task.meta, { benchmark: { [partial ? 'partial' : 'complete']: {
      historyBytes: size, initialWorkerBytes: initialBytes, interimWorkerBytes, refreshWorkerBytes, siblingWorkerBytes: hashed
    } } })
  } finally { vi.useRealTimers(); await recovery.dispose(); await close() }
})

it('verifies a shared recovery object once per inspection and rechecks selected references', async () => {
  const path = await root(), directory = join(path, 'originals'), data = Buffer.alloc(64 * 1024, 7)
  await mkdir(directory, { mode: 0o700 })
  for (const name of ['a', 'b', 'c', 'd']) await writeFile(join(directory, name), data)
  const recovery = owner(path, [recoveryDirectorySource('owner', directory)])
  const { generationId, manifestHash } = await recovery.capture()
  const blob = recovery.blobPath(recoveryDigest(data))
  let bytes = 0, opens = 0, probes = 0
  control.backupIo = (operation, target, size) => {
    if (target !== blob) return
    if (operation === 'read') bytes += size!
    if (operation === 'open') opens++
    if (operation === 'lstat') probes++
  }
  // The first selected reference still needs fresh evidence even when earlier ones were skipped.
  await recovery.readManifest(generationId, true, new Set([JSON.stringify(['owner', 'd'])]))
  expect({ bytes, opens }).toEqual({ bytes: data.length, opens: 1 })
  const singleProbes = probes
  for (let round = 0; round < 2; round++) {
    bytes = opens = 0
    expect(await recovery.inspect(generationId)).toMatchObject({ manifestHash, memberCount: 4, verification: 'members' })
    expect({ bytes, opens }).toEqual({ bytes: data.length, opens: 1 })
  }
  // Replace the object after one complete check, before a later reference observes it.
  const replacement = join(path, 'replacement'), { renameSync } = await import('node:fs')
  await writeFile(replacement, Buffer.alloc(data.length, 8), { mode: 0o600 })
  const record = control.backupIo
  probes = bytes = opens = 0
  control.backupIo = (operation, target, size) => {
    record(operation, target, size)
    if (target === blob && operation === 'lstat' && probes === singleProbes + 1) renameSync(replacement, blob)
  }
  await expect(recovery.inspect(generationId)).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  expect(bytes).toBe(2 * data.length)
  control.backupIo = record
  await truncate(blob, data.length - 1)
  bytes = opens = 0
  await expect(recovery.inspect(generationId)).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  expect({ bytes, opens }).toEqual({ bytes: 0, opens: 0 })
})

it('charges retention object checks to distinct objects even across many identical historical cuts', async () => {
  const path = await root(), file = join(path, 'history')
  await writeFile(file, 'original')
  const recovery = owner(path, [fileSource('file', file)], 16)
  const first = await recovery.capture()
  const blob = recovery.blobPath(recoveryDigest('original'))
  const checks = async () => {
    let probes = 0
    const directory = join(recovery.directory, 'generations')
    const manifests = (await readdir(directory)).filter(name => name.endsWith('.json'))
    const reads: string[] = []
    control.backupIo = (op, target) => {
      if (op === 'lstat' && target === blob) probes++
      if (op === 'read' && dirname(target) === directory) reads.push(basename(target))
    }
    try { await recovery.retentionPreview({ ordinaryGenerations: 1 }) } finally { control.backupIo = undefined }
    expect(reads.sort()).toEqual(manifests.sort())
    return probes
  }
  const baseline = await checks()
  expect(baseline).toBeGreaterThan(0)
  for (let i = 0; i < 8; i++) await recovery.capture()
  expect((await recovery.list()).length).toBe(9)
  expect(await checks()).toBe(baseline)
  expect((await recovery.inspect(first.generationId)).manifestHash).toBe(first.manifestHash)
  await writeFile(blob, 'tampered')
  await expect(recovery.retentionPreview({ ordinaryGenerations: 1 })).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  expect((await recovery.list()).length).toBe(9)
})

it('retries a changed native cohort without a second notification or a new draft capture', async () => {
  const path = await root(), file = join(path, 'native'), draft = join(path, 'draft')
  await writeFile(file, 'original')
  await writeFile(draft, 'saved')
  const history = fileSource('provider.native', file), editor = fileSource('draft', draft)
  const recovery = owner(path, [history, editor])
  const code = 'RECOVERY_NATIVE_COHORT_CHANGED'
  history.capture.mockRejectedValueOnce(Object.assign(Error('capture raced a write'), { code }))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    recovery.start({ automatic: true })
    const first = await recovery.capture()
    expect(first.gaps).toEqual([{ sourceId: history.id, code }])
    expect(recovery.status().pending).toBe(true)
    vi.advanceTimersByTime(30_000)
    expect(recovery.status().state).toBe('capturing')
    const next = await recovery.capture({ changedOnly: true })
    expect(next.gaps).toEqual([])
    expect(next.memberCount).toBe(2)
    expect(history.capture).toHaveBeenCalledTimes(2)
    expect(editor.capture).toHaveBeenCalledTimes(1)
    expect(recovery.status().pending).toBe(false)
  } finally { vi.useRealTimers() }
})

it('charges every completed digest once even when publication fails or a cold owner finds the same bytes', async () => {
  const path = await root(), file = join(path, 'native'), size = 8 * 1024 * 1024
  const source = fileSource('provider.native', file)
  await writeFile(file, Buffer.alloc(size, 7))
  const published = vi.spyOn(BackupScheduler.prototype, 'published')
  let hashed = 0
  control.hashed = bytes => { hashed += bytes }
  try {
    for (const step of ['link-failure', 'first-publication', 'cold-duplicate']) {
      const fail = step === 'link-failure'
      const recovery = owner(path, [source])
      control.backupIo = operation => {
        if (fail && operation === 'link') throw Object.assign(Error('link refused'), { code: 'ENOSPC' })
      }
      recovery.start({ automatic: true })
      hashed = 0
      const result = await recovery.capture()
      expect(result.gaps).toEqual(fail ? [{ sourceId: source.id, code: 'ENOSPC' }] : [])
      expect(hashed).toBeGreaterThanOrEqual(size)
      expect(published.mock.calls.at(-1)![2].get(source.id)?.hashedBytes).toBe(hashed)
      await recovery.dispose()
    }
  } finally { published.mockRestore() }
})

it('hashes a large cut outside the Host and rechecks the published bytes if the link changes', async () => {
  const path = await root(), file = join(path, 'large'), data = Buffer.alloc(8 * 1024 * 1024, 7)
  const source = fileSource('native', file), recovery = owner(path, [source])
  await writeFile(file, data)
  const reads: number[] = []
  control.hashed = bytes => reads.push(bytes)
  const first = await recovery.capture()
  expect(first.gaps).toEqual([])
  expect(reads.length).toBeGreaterThan(0)
  expect(reads.every(bytes => bytes === data.length)).toBe(true)
  expect(reads.length).toBeLessThanOrEqual(2)
  const { manifest } = await recovery.readManifest(first.generationId)
  const retained = manifest.sources[0]!.members[0]!
  expect((await readFile(recovery.blobPath(retained.sha256))).equals(data)).toBe(true)
  data[0] = 8
  await writeFile(file, data)
  control.afterLink = async target => {
    const fd = openSync(target, 'r+')
    try { writeSync(fd, Buffer.from([9]), 0, 1, 0) } finally { closeSync(fd) }
  }
  const changed = await recovery.capture()
  expect(changed.gaps).toContainEqual({ sourceId: source.id, code: 'STORAGE_RECOVERY_INVALID' })
  expect(changed.memberCount).toBe(0)
  expect(await recovery.inspect(first.generationId)).toMatchObject({ manifestHash: first.manifestHash })
}, 30_000)

it('automatic capture updates only changed owners and retains original cuts for unrelated sources', async () => {
  const path = await root(), first = join(path, 'draft.json'), second = join(path, 'native.jsonl')
  await writeFile(first, 'draft-1'); await writeFile(second, 'native-original')
  const draft = fileSource('draft', first), native = fileSource('native', second), recovery = owner(path, [draft, native])
  recovery.start({ automatic: true })
  const before = await recovery.capture(), initial = (await recovery.readManifest(before.generationId)).manifest
  await writeFile(first, 'draft-2-with-edits'); recovery.changed('draft')
  const after = await recovery.capture({ changedOnly: true }), result = (await recovery.readManifest(after.generationId)).manifest
  expect(draft.capture).toHaveBeenCalledTimes(2); expect(native.capture).toHaveBeenCalledTimes(1)
  expect(result.sources.find(source => source.id === 'native')).toEqual(initial.sources.find(source => source.id === 'native'))
  expect(result.sources.find(source => source.id === 'draft')!.members[0]!.sha256).not.toBe(initial.sources.find(source => source.id === 'draft')!.members[0]!.sha256)
})

it('keeps fixed Unix RPC input responsive while automatic Core and Provider captures scale unrelated originals', async () => {
  const samples = 3
  for (const unrelated of [2, 24]) {
    const h = await rpcOwnerFixture(['recipient'], undefined, undefined, path => ({ controlSocketPath: join(path, 'owner.sock') }))
    const journalPaths = ['agent-execution', 'execution-helpers', 'terminal-recoveries', 'run-control-operations',
      'delivery-attempts', 'native-source-snapshots', 'agent-timelines']
    const timeline = join(h.root, 'agent-timelines'), journal = join(timeline, 'changed-journal')
    const native = join(h.root, 'native-original'), transcript = join(native, 'updates.jsonl'), summary = join(native, 'summary.json')
    const recoveryDirectory = join(h.root, 'recovery'), objectDirectory = join(recoveryDirectory, 'objects')
    const sources = h.client.storageRecoverySources().filter(source => source.id === 'core.journals' || source.id === 'provider.native')
    const recovery = new AgentMuxStorageRecovery(recoveryDirectory, 'original-namespace', sources, 10)
    const server = new AgentMuxControlServer({ socketPath: join(h.root, 'backup.sock'), coreClients: h.coreClients, storageRecovery: recovery })
    let rpc: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
    try {
      for (const path of journalPaths) await mkdir(join(h.root, path), { mode: 0o700, recursive: true })
      await mkdir(native, { mode: 0o700 })
      await writeFile(journal, 'first journal revision')
      await writeFile(transcript, '{"text":"original native history"}\n')
      await writeFile(summary, JSON.stringify({ info: { id: 'native-original', cwd: h.root } }))
      for (let index = 0; index < unrelated; index++) {
        await writeFile(join(timeline, 'unrelated-' + index), String(index) + '\n' + 'x'.repeat(32 * 1024))
      }
      await h.store.compareAndSwap(null, normalizeStoredAgentSession({ kind: 'agent', agentSessionId: 'historical', providerId: 'grok', executorId: 'grok',
        hostId: 'local', workspacePath: h.root, run: { runId: 'historical-run' }, retiredRuns: [], createdAt: 1, updatedAt: 1,
        hookBindingId: 'historical-binding', hookToken: 'historical-token', nativeHandle: { kind: 'provider', providerId: 'grok', sessionId: 'native-original', transcriptPath: transcript } }))
      expect(sources.map(source => source.id)).toEqual(['core.journals', 'provider.native'])
      await server.start()
      rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
      const initial = (await rpc.call('storage.backup.create', {})).generation
      expect((await rpc.call('storage.backup.inspect', { generationId: initial.generationId })).generation.coverage)
        .toContainEqual({ sourceId: 'provider.native', memberId: '["historical","updates.jsonl"]', kind: 'file' })
      const before = (await recovery.readManifest(initial.generationId)).manifest
      const input = async (operationId: string) => {
        const started = performance.now()
        const receipt = await rpc!.call('agent.input.submit', { agentSessionId: 'recipient', expectedRun: { runId: 'run-recipient' }, operationId,
          prompt: 'Original frontstage input', admissionIntent: { kind: 'manual-actor' }, execution: 'immediate' })
        const admitted = performance.now()
        expect(receipt.input).toMatchObject({ persistence: 'confirmed' })
        await Reflect.get(h.client, 'inputWaitingRecipients').get('recipient')?.pending
        expect((await rpc!.call('agent.input.inspect', { key: receipt.key })).input).toMatchObject({ status: 'terminal-confirmed', persistence: 'confirmed' })
        return { started, admitted, completed: performance.now() }
      }
      for (let cut = 0; cut < samples; cut++) {
        expect(recovery.status().state).not.toBe('capturing')
        const idle = await input(`idle-${cut}`)
        await writeFile(journal, 'changed-journal-' + cut)
        await writeFile(transcript, JSON.stringify({ cut }) + '\n')
        const cost = { copies: 0, clones: 0, stagedBytes: 0, links: 0, stageSyncs: 0, objectSyncs: 0, directorySyncs: 0,
          originalProbes: 0, originalOpens: 0, originalReadBytes: 0, verificationReadBytes: 0 }
        control.backupIo = (operation, path, bytes) => {
          if (path.startsWith(timeline + '/') || path.startsWith(native + '/')) {
            if (operation === 'lstat') cost.originalProbes++
            if (operation === 'open') cost.originalOpens++
            if (operation === 'read') cost.originalReadBytes += bytes!
          }
          if (path.startsWith(join(recoveryDirectory, 'pending') + '/')) {
            if (operation === 'copy') { cost.copies++; cost.stagedBytes += bytes! }
            if (operation === 'clone') { cost.clones++; cost.stagedBytes += bytes! }
            if (operation === 'sync') cost.stageSyncs++
            if (operation === 'read') cost.verificationReadBytes += bytes!
          }
          if (path.startsWith(objectDirectory + '/')) {
            if (operation === 'link') cost.links++
            if (operation === 'sync') cost.objectSyncs++
            if (operation === 'read') cost.verificationReadBytes += bytes!
          }
          if (operation === 'sync' && path === objectDirectory) cost.directorySyncs++
        }
        // Run the production automatic timer, keeping real I/O and the independent Unix request live.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
        try { recovery.start({ automatic: true }); vi.advanceTimersByTime(30_001) }
        finally { vi.useRealTimers() }
        expect(recovery.status().state).toBe('capturing')
        const capturedAt = performance.now()
        const capture = recovery.capture({ changedOnly: true }).then(generation => ({ generation, completed: performance.now() }))
        const [busy, background] = await Promise.all([input(`busy-${cut}`), capture])
        control.backupIo = undefined
        expect(background.generation.generationId).not.toBe(initial.generationId)
        expect(background.generation.memberCount).toBe(unrelated + 3)
        expect(background.generation.gaps.filter(gap => gap.sourceId !== 'provider.native' || gap.memberId !== 'recipient')).toEqual([])
        const overlapMs = Math.min(busy.admitted, background.completed) - busy.started
        expect(overlapMs).toBeGreaterThan(0)
        if (process.env.AGENTMUX_TEST_BACKUP_COST_REPORT) console.info(JSON.stringify({ unrelated, cut, idleAcknowledgedMs: idle.admitted - idle.started,
          busyAcknowledgedMs: busy.admitted - busy.started, idleCompletedMs: idle.completed - idle.started, busyCompletedMs: busy.completed - busy.started,
          backupMs: background.completed - capturedAt, overlapMs, foregroundCompleted: 2, foregroundFailed: 0, backupCompleted: 1,
          backupMembers: background.generation.memberCount, ...cost }))
        expect.soft(cost.copies + cost.clones).toBe(2)
        expect.soft(cost).toMatchObject({ stagedBytes: Buffer.byteLength('changed-journal-' + cut) + Buffer.byteLength(JSON.stringify({ cut }) + '\n'),
          links: 2, stageSyncs: 4, objectSyncs: 2, directorySyncs: 2 })
        expect.soft(cost.verificationReadBytes).toBeGreaterThanOrEqual(cost.stagedBytes)
        expect.soft(cost.verificationReadBytes).toBeLessThanOrEqual(2 * cost.stagedBytes)
      }
      const cold = new AgentMuxStorageRecovery(recoveryDirectory, 'original-namespace', sources)
      const historical = (await cold.readManifest(initial.generationId, true)).manifest
      expect(historical).toEqual(before)
      for (const [target, content] of [[journal, 'first journal revision'], [transcript, '{"text":"original native history"}\n']]) {
        const original = historical.sources.flatMap(source => source.members).find(member => member.target === target)!
        expect(await readFile(cold.blobPath(original.sha256), 'utf8')).toBe(content)
      }
    } finally {
      control.backupIo = undefined
      await recovery.dispose()
      await rpc?.dispose()
      await server.stop()
      await h.close()
    }
  }
}, 45_000)

it('recreates a collected object, retries unconfirmed object publication and rejects replacement or corruption', async () => {
  const path = await root(), original = join(path, 'original'), a = join(original, 'a'), b = join(original, 'b')
  await mkdir(original, { mode: 0o700 })
  await writeFile(a, 'original-A'); await writeFile(b, 'original-B')
  const source = recoveryDirectorySource('original-owner', original), recovery = owner(path, [source], 8)
  const objectDirectory = join(recovery.directory, 'objects'), syncs: string[] = []
  control.backupIo = (operation, path) => { if (operation === 'sync' && (path === objectDirectory || path.startsWith(objectDirectory + '/'))) syncs.push(path) }
  const first = await recovery.capture(), { manifest } = await recovery.readManifest(first.generationId)
  const aBlob = recovery.blobPath(manifest.sources[0]!.members.find(member => member.target === a)!.sha256)
  const bBlob = recovery.blobPath(manifest.sources[0]!.members.find(member => member.target === b)!.sha256)
  expect(syncs).toEqual([aBlob, bBlob, objectDirectory])
  await unlink(aBlob)
  control.directoryFailure = objectDirectory
  for (let attempt = 0; attempt < 2; attempt++) {
    syncs.length = 0
    const failed = await recovery.capture()
    expect(failed.gaps).toContainEqual({ sourceId: source.id, code: 'EIO' })
    expect(syncs).toEqual([aBlob, objectDirectory])
    expect(await readFile(aBlob, 'utf8')).toBe('original-A')
  }
  control.directoryFailure = ''
  const retry = await recovery.capture()
  expect(retry).toMatchObject({ memberCount: 2, gaps: [] })
  const reopened = owner(path, [source], 8), coldLinks: string[] = []
  let staged = 0, verifiedBytes = 0
  const record = control.backupIo
  control.backupIo = (operation, path, bytes) => {
    record?.(operation, path)
    if (operation === 'link') coldLinks.push(path)
    if ((operation === 'copy' || operation === 'clone') && path.startsWith(join(recovery.directory, 'pending') + '/')) staged++
    if (operation === 'read' && path.startsWith(objectDirectory + '/')) verifiedBytes += bytes!
  }
  try {
    reopened.start({ automatic: true })
    await vi.waitFor(() => expect(reopened.status().lastGeneration?.generationId).toBe(retry.generationId))
    syncs.length = 0
    expect(await reopened.capture({ changedOnly: true })).toMatchObject({ memberCount: 2, gaps: [] })
    expect(coldLinks).toEqual([])
    expect(syncs).toEqual([aBlob, bBlob, objectDirectory])
    expect(staged).toBe(0)
    expect(verifiedBytes).toBe(20)
    if (process.env.AGENTMUX_TEST_BACKUP_COST_REPORT) console.info(JSON.stringify({ reopened: 'cold', members: 2,
      staged, verifiedBytes, links: coldLinks.length, fileSyncs: syncs.length - 1, directorySyncs: 1 }))
    syncs.length = 0; verifiedBytes = 0
    expect(await reopened.capture()).toMatchObject({ memberCount: 2, gaps: [] })
    expect(coldLinks).toEqual([])
    expect(syncs).toEqual([])
    expect(staged).toBe(0)
    expect(verifiedBytes).toBe(0)
    if (process.env.AGENTMUX_TEST_BACKUP_COST_REPORT) console.info(JSON.stringify({ reopened: 'warm', members: 2,
      staged, verifiedBytes, links: coldLinks.length, fileSyncs: 0, directorySyncs: 0 }))
  } finally {
    control.backupIo = record
    await reopened.dispose()
  }
  const retryManifest = await recovery.readManifest(retry.generationId)
  retryManifest.manifest.sources[0]!.members.find(member => member.target === a)!.sha256 = recoveryDigest('original-B')
  await writeFile(join(recovery.directory, 'generations', retry.generationId + '.json'), JSON.stringify(retryManifest.manifest))
  const confirmed = await recovery.capture()
  expect((await recovery.readManifest(confirmed.generationId)).manifest.sources[0]!.members.map(member => member.sha256))
    .toEqual([recoveryDigest('original-A'), recoveryDigest('original-B')])
  syncs.length = 0
  const attributes = await lstat(a), replacement = join(path, 'replacement')
  await writeFile(replacement, 'changed-AA'); await utimes(replacement, attributes.atime, attributes.mtime)
  await rename(replacement, a)
  const changed = await recovery.capture()
  const changedBlob = recovery.blobPath(recoveryDigest('changed-AA'))
  expect(changed).toMatchObject({ memberCount: 2, gaps: [] })
  expect(syncs).toEqual([changedBlob, objectDirectory])
  expect(await readFile(changedBlob, 'utf8')).toBe('changed-AA')
  expect(await readFile(aBlob, 'utf8')).toBe('original-A')
  await writeFile(bBlob, 'corrupted!')
  const bad = await recovery.capture()
  expect(bad).toMatchObject({ memberCount: 1, gaps: [{ sourceId: source.id, memberId: 'b', code: 'STORAGE_RECOVERY_INVALID' }] })
  await expect(recovery.inspect(first.generationId)).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  expect(await readFile(b, 'utf8')).toBe('original-B')
})

it('a source gap preserves its newest usable original across incomplete generations and bounded reclamation', async () => {
  const path = await root(), sourcePath = join(path, 'original'), source = fileSource('original-owner', sourcePath)
  await writeFile(sourcePath, 'recoverable-original')
  const recovery = owner(path, [source], 2), original = await recovery.capture()
  const originalMember = (await recovery.readManifest(original.generationId)).manifest.sources[0]!.members[0]!
  await unlink(sourcePath)
  for (let index = 0; index < 4; index++) { await new Promise(resolve => setTimeout(resolve, 2)); const receipt = await recovery.capture(); expect(receipt.gaps.length).toBeGreaterThan(0) }
  expect((await recovery.list()).some(value => value.generationId === original.generationId)).toBe(true)
  expect(await readFile(recovery.blobPath(originalMember.sha256), 'utf8')).toBe('recoverable-original')
  expect((await readdir(join(recovery.directory, 'generations'))).length).toBeLessThanOrEqual(3)
})

it('an unrelated permanent gap never expires the only valid member in the same native owner', async () => {
  const path = await root(), sourcePath = join(path, 'original'), source = fileSource('native', sourcePath), capture = source.capture
  source.capture = vi.fn(async output => { const result = await capture(output); return { ...result, gaps: [{ sourceId: 'native', memberId: 'unrelated-B', code: 'RECOVERY_REMOTE_SOURCE_UNAVAILABLE' }] } })
  await writeFile(sourcePath, 'only-original-A')
  const recovery = owner(path, [source], 2), original = await recovery.capture()
  expect(original.gaps).toHaveLength(1)
  await unlink(sourcePath)
  for (let index = 0; index < 4; index++) { await new Promise(resolve => setTimeout(resolve, 2)); await recovery.capture() }
  expect((await recovery.list()).some(value => value.generationId === original.generationId)).toBe(true)
})

it('strict manifest directory ACK failure stays unknown and leaves the previous verified generation usable', async () => {
  const path = await root(), file = join(path, 'original'); await writeFile(file, 'old')
  const recovery = owner(path, [fileSource('owner', file)]), original = await recovery.capture()
  await writeFile(file, 'new'); control.directoryFailure = join(recovery.directory, 'generations')
  await expect(recovery.capture()).rejects.toThrow()
  expect(recovery.status().state).toBe('unavailable')
  control.directoryFailure = ''
  expect((await recovery.inspect(original.generationId)).generationId).toBe(original.generationId)
  expect((await recovery.capture()).gaps).toEqual([])
})

it('a corrupt preexisting content object never becomes a verified member of a new generation', async () => {
  const path = await root(), file = join(path, 'original'); await writeFile(file, 'exact-original')
  const recovery = owner(path, [fileSource('owner', file)]), original = await recovery.capture()
  const member = (await recovery.readManifest(original.generationId)).manifest.sources[0]!.members[0]!
  await writeFile(recovery.blobPath(member.sha256), 'false-original')
  const result = await recovery.capture()
  expect(result.memberCount).toBe(0); expect(result.gaps.length).toBeGreaterThan(0)
  await expect(recovery.inspect(original.generationId)).rejects.toThrow()
})

it('a corrupt old generation cannot block a healthy new full capture or leak its pending directory', async () => {
  const path = await root(), file = join(path, 'original'); await writeFile(file, 'old-A')
  const recovery = owner(path, [fileSource('owner', file)]), original = await recovery.capture()
  const member = (await recovery.readManifest(original.generationId)).manifest.sources[0]!.members[0]!
  await writeFile(recovery.blobPath(member.sha256), 'corrupt-old-A'); await writeFile(file, 'live-new-B')
  const result = await recovery.capture()
  expect(result.memberCount).toBe(1); expect(result.gaps).toEqual([])
  expect((await recovery.inspect(result.generationId)).generationId).toBe(result.generationId)
  expect(await readdir(join(recovery.directory, 'pending'))).toEqual([])
  expect((await readdir(join(recovery.directory, 'generations'))).includes(original.generationId + '.json')).toBe(true)
})

it('background maintenance failure never rejects an accepted original Session commit', async () => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  let called = 0
  const off = store.observeDurableChanges(() => { called++; throw Error('maintenance failed') })
  const session = normalizeStoredAgentSession({ kind: 'agent', agentSessionId: 'commit-with-broken-maintenance', providerId: 'claude', executorId: 'proof',
    hostId: 'local', workspacePath: path, run: { runId: 'retained-run' }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'binding', hookToken: 'token' })
  try { await expect(store.compareAndSwap(null, session)).resolves.toBeUndefined(); expect(called).toBe(1); expect((await store.readMetadata(session.agentSessionId))?.run.runId).toBe('retained-run') } finally { off() }
})

it('a database member cannot select file-format validation to bypass its original incarnation', async () => {
  const path = await root(), original = new AgentMuxFileAgentSessionStore(join(path, 'original.sqlite')), foreign = new AgentMuxFileAgentSessionStore(join(path, 'foreign.sqlite'))
  await original.loadMetadata(); await foreign.loadMetadata(); await unlink(original.path)
  const file = foreign.path, hashed = await hashRecoveryFile(file)
  await expect(original.restoreRecoveryMember({ id: 'database', target: original.path, file, kind: 'file', capturedAt: Date.now(), sha256: hashed.sha256, operationId: 'same-original-operation' }))
    .rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
})

it.for([2, 8])('reuses native transcript identities only for the same qualified version (%i originals)', { timeout: 30_000 }, async (count, { task }) => {
  const h = await rpcOwnerFixture([]), path = await root()
  const sources = h.client.storageRecoverySources().filter(source => source.id === 'provider.native')
  const recovery = owner(path, sources, 2)
  const files: string[] = [], sizes: number[] = []
  const sample = async (phase: string) => {
    const cost = { phase, reads: 0, readBytes: 0, firstBytes: 0, opened: 0, probes: 0, stagedBytes: 0, linked: 0 }
    control.backupIo = (operation, file, bytes) => {
      if (files.includes(file)) {
        if (operation === 'read') {
          cost.reads++; cost.readBytes += bytes!
          if (file === files[0]) cost.firstBytes += bytes!
        }
        if (operation === 'open') cost.opened++
        if (operation === 'lstat') cost.probes++
      }
      if (operation === 'clone' || operation === 'copy') cost.stagedBytes += bytes!
      if (operation === 'link') cost.linked++
    }
    try {
      const receipt = await recovery.capture()
      const meta = task.meta as { nativeIdentity?: Array<typeof cost> }
      ;(meta.nativeIdentity ??= []).push(cost)
      return { receipt, cost }
    } finally { control.backupIo = undefined }
  }
  try {
    vi.stubEnv('CODEX_HOME', join(path, 'codex'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(path, 'claude'))
    const row = (i: number, cwd = path) => JSON.stringify(i % 2
      ? { type: 'user', isSidechain: false, sessionId: 'native-' + i, cwd, message: 'private input' }
      : { type: 'session_meta', payload: { id: 'native-' + i, cwd, source: 'cli' } }) + '\n'
    for (let i = 0; i < count; i++) {
      const providerId = i % 2 ? 'claude' : 'codex'
      const transcriptPath = i % 2 ? join(path, 'claude/projects/project/native-' + i + '.jsonl') : join(path, 'codex/sessions/rollout-' + i + '.jsonl')
      const data = row(i) + JSON.stringify({ old: 'a'.repeat(80 * 1024) }) + '\n'
      await mkdir(dirname(transcriptPath), { recursive: true })
      await writeFile(transcriptPath, data)
      files.push(transcriptPath); sizes.push(Buffer.byteLength(data))
      await h.store.compareAndSwap(null, normalizeStoredAgentSession({ kind: 'agent', agentSessionId: 's-' + i,
        providerId, executorId: providerId, hostId: 'local', workspacePath: path, run: { runId: 'run-' + i }, retiredRuns: [],
        createdAt: 1, updatedAt: 1, hookBindingId: 'binding-' + i, hookToken: 'token-' + i,
        nativeHandle: { kind: 'provider', providerId, sessionId: 'native-' + i, transcriptPath } }))
    }
    const qualified = await (await import('../src/storage-snapshot.js')).recoveryFileRevision(files[0]!) !== undefined
    const cold = await sample('cold')
    expect(cold.receipt).toMatchObject({ memberCount: count, gaps: [] })
    expect(cold.cost.readBytes).toBeGreaterThan(0)
    const warm = await sample('unchanged')
    expect(warm.receipt).toMatchObject({ memberCount: count, gaps: [] })
    if (qualified) expect.soft(warm.cost).toMatchObject({ readBytes: 0, stagedBytes: 0, linked: 0 })
    else expect(warm.cost.readBytes).toBeGreaterThan(0)
    if (qualified && process.platform === 'darwin') {
      expect.soft(warm.cost.opened).toBeLessThanOrEqual(count * 3)
      expect.soft(warm.cost.probes).toBeLessThanOrEqual(count * 6)
    }
    if (count === 2) {
      // The same originals still go through fresh catalog, title and Resume reads.
      const provider = new AgentProviderRegistry().get('codex')
      const context = { env: { CODEX_HOME: join(path, 'codex') }, signal: new AbortController().signal }
      const index = join(path, 'codex/session_index.jsonl')
      await writeFile(index, '{"id":"native-0","thread_name":"Original title"}\n')
      const reads = new Set<string>()
      control.backupIo = (operation, file) => { if (operation === 'read') reads.add(file) }
      try {
        const catalog = await provider.listNativeSessions!(context)
        expect(catalog.sessions).toMatchObject([{ title: 'Original title', source: { nativeHandle: { transcriptPath: files[0] } } }])
        expect(reads.has(index) && reads.has(files[0]!)).toBe(true)
        reads.clear()
        await provider.assertNativeResumeSource!({ ...context, source: catalog.sessions[0]!.source })
        expect(reads.has(files[0]!)).toBe(true)
      } finally { control.backupIo = undefined }
    }
    await appendFile(files[0]!, '{"new":true}\n')
    const updated = await sample('one append')
    Object.assign(task.meta, { benchmark: { ['nativeIdentity-' + count]: {
      qualified: Number(qualified), originals: count, coldReadBytes: cold.cost.readBytes, warmReadBytes: warm.cost.readBytes, warmOpens: warm.cost.opened,
      warmProbes: warm.cost.probes, warmStagedBytes: warm.cost.stagedBytes, appendReadBytes: updated.cost.readBytes,
      appendStagedBytes: updated.cost.stagedBytes, appendLinks: updated.cost.linked
    } } })
    expect(updated.receipt).toMatchObject({ memberCount: count, gaps: [] })
    expect(updated.cost.readBytes).toBeGreaterThan(0)
    if (qualified) {
      expect(updated.cost.firstBytes).toBe(updated.cost.readBytes)
      expect(updated.cost.readBytes).toBeLessThanOrEqual(cold.cost.readBytes / count + 512)
      expect(updated.cost.linked).toBe(1)
      expect(updated.cost.stagedBytes).toBe(sizes[0]! + Buffer.byteLength('{"new":true}\n'))
    }
    const current = (await recovery.readManifest(updated.receipt.generationId)).manifest.sources[0]!.members.find(member => member.target === files[0])!
    expect(current.bytes).toBeGreaterThan(sizes[0]!)
    expect(await readFile(recovery.blobPath(current.sha256))).toEqual(await readFile(files[0]!))
    // A same-size rewrite with a restored mtime must not inherit the earlier cwd.
    const wrong = path.slice(0, -1) + (path.endsWith('a') ? 'b' : 'a')
    const before = await lstat(files[1]!)
    const rewritten = row(1, wrong) + JSON.stringify({ old: 'a'.repeat(80 * 1024) }) + '\n'
    await writeFile(files[1]!, rewritten)
    await utimes(files[1]!, before.atime, before.mtime)
    expect((await lstat(files[1]!)).size).toBe(before.size)
    const changed = await sample('cwd changed')
    expect(changed.receipt.memberCount).toBe(count - 1)
    expect(changed.receipt.gaps).toContainEqual({ sourceId: 'provider.native', memberId: 's-1', code: 'RECOVERY_NATIVE_SOURCE_CHANGED' })
    // A qualification failure must evict the unused projection from this owner.
    vi.stubEnv('CODEX_HOME', join(path, 'empty'))
    expect((await sample('root changed')).receipt.memberCount).toBe(count / 2 - 1)
    vi.stubEnv('CODEX_HOME', join(path, 'codex'))
    expect((await sample('root returned')).cost.firstBytes).toBeGreaterThan(0)
    const replacement = files[0]! + '.new'
    await writeFile(replacement, row(2))
    await rename(replacement, files[0]!)
    const replaced = await sample('replaced')
    expect(replaced.receipt.gaps).toContainEqual({ sourceId: 'provider.native', memberId: 's-0', code: 'RECOVERY_NATIVE_SOURCE_CHANGED' })
  } finally {
    await recovery.dispose()
    await h.close()
  }
})

it.for([false, true])('rejects a foreign native snapshot and keeps concurrent appends (version probe unavailable %s)', async (unavailable, { task }) => {
  const path = await root(), transcript = join(path, 'sessions/rollout-original.jsonl')
  const h = await rpcOwnerFixture(['native'], undefined, () => ({ nativeHandle: {
    kind: 'provider', providerId: 'codex', sessionId: 'native-original', transcriptPath: transcript }, providerId: 'codex', executorId: 'codex'
  }))
  vi.stubEnv('CODEX_HOME', path)
  const snapshots = await import('../src/storage-snapshot.js'), capture = snapshots.captureObservedRecoveryFile
  const { NativeJsonlHistoryReader } = await import('../src/native-jsonl-history-reader.js')
  const probe = unavailable ? vi.spyOn(NativeJsonlHistoryReader.prototype, 'observedFileVersion').mockResolvedValue(undefined) : undefined
  const row = (id: string) => JSON.stringify({ type: 'session_meta', payload: { id, source: 'cli', cwd: h.root } }) + '\n'
  const first = row('native-original'), second = first + '{"sequence":2}\n', third = second + '{"sequence":3}\n'
  let phase: 'initial' | 'foreign' | 'invalid' | 'before' | 'after' | 'both' = 'initial'
  let stagedPath: string | undefined
  const staging = vi.spyOn(snapshots, 'captureObservedRecoveryFile').mockImplementation(async (member, file, format) => {
    stagedPath = file
    if (phase === 'foreign') await writeFile(transcript, row('foreign-session'))
    if (phase === 'invalid') await writeFile(transcript, '{"type":"missing-metadata"}\n')
    if (phase === 'before') await appendFile(transcript, second.slice(first.length))
    if (phase === 'both') await appendFile(transcript, '{"sequence":4}\n')
    // Force a fresh, real cut, even when a previous receipt is available.
    const result = await capture(member, file, format)
    if (phase === 'foreign' || phase === 'invalid') await writeFile(transcript, first)
    if (phase === 'after') await appendFile(transcript, third.slice(second.length))
    if (phase === 'both') await appendFile(transcript, '{"sequence":5}\n')
    return result
  })
  try {
    await mkdir(dirname(transcript))
    await writeFile(transcript, first)
    const source = h.client.storageRecoverySources().find(source => source.id === 'provider.native')!
    let stagedReadBytes = 0
    control.backupIo = (operation, file, bytes) => {
      if (operation === 'read' && file === stagedPath) stagedReadBytes += bytes!
    }
    const recovery = owner(path, [source], 1)
    const initial = await recovery.capture()
    expect(initial).toMatchObject({ memberCount: 1, gaps: [] })
    stagedReadBytes = 0
    for (const variant of ['foreign', 'invalid'] as const) {
      phase = variant
      const foreign = await recovery.capture()
      expect(foreign).toMatchObject({ memberCount: 0, gaps: [
        { sourceId: 'provider.native', memberId: 'native', code: 'RECOVERY_NATIVE_COHORT_CHANGED' }
      ] })
      expect((await recovery.inspect(initial.generationId)).manifestHash).toBe(initial.manifestHash)
    }
    expect(stagedReadBytes).toBeGreaterThan(0)
    const foreignReadBytes = stagedReadBytes
    for (const side of ['before', 'after'] as const) {
      phase = side
      const receipt = await recovery.capture()
      expect(receipt).toMatchObject({ memberCount: 1, gaps: [] })
      const member = (await recovery.readManifest(receipt.generationId)).manifest.sources[0]!.members[0]!
      expect(await readFile(recovery.blobPath(member.sha256), 'utf8')).toBe(second)
    }
    expect(await readFile(transcript, 'utf8')).toBe(third)
    phase = 'both'
    stagedReadBytes = 0
    const advanced = await recovery.capture()
    expect(advanced).toMatchObject({ memberCount: 1, gaps: [] })
    const member = (await recovery.readManifest(advanced.generationId)).manifest.sources[0]!.members[0]!
    const fourth = third + '{"sequence":4}\n'
    expect(await readFile(recovery.blobPath(member.sha256), 'utf8')).toBe(fourth)
    expect(await readFile(transcript, 'utf8')).toBe(fourth + '{"sequence":5}\n')
    expect(stagedReadBytes).toBeGreaterThan(0)
    Object.assign(task.meta, { foreignReadBytes, advancingReadBytes: stagedReadBytes, stagedBytes: member.bytes })
  } finally { staging.mockRestore(); probe?.mockRestore(); await h.close() }
})

it('native backup qualification binds exact Provider identity and cwd before and after staging', async () => {
  const path = await root(), signal = new AbortController().signal
  const claudePath = join(path, 'claude/projects/project/claude-original.jsonl'), codexPath = join(path, 'codex/sessions/rollout-original.jsonl')
  await mkdir(join(path, 'claude/projects/project'), { recursive: true }); await mkdir(join(path, 'codex/sessions'), { recursive: true })
  await writeFile(claudePath, JSON.stringify({ type: 'user', isSidechain: false, sessionId: 'claude-original', cwd: path, timestamp: new Date().toISOString() }) + '\n')
  await writeFile(codexPath, JSON.stringify({ type: 'session_meta', payload: { id: 'codex-original', cwd: path, source: 'cli' } }) + '\n')
  for (const [providerId, transcriptPath, qualify, env] of [
    ['claude', claudePath, claudeRecoveryFiles, { CLAUDE_CONFIG_DIR: join(path, 'claude') }],
    ['codex', codexPath, new AgentProviderRegistry().get('codex').recoveryFiles!, { CODEX_HOME: join(path, 'codex') }]
  ] as const) {
    const context = { source: { providerId, nativeSessionId: providerId + '-original' }, transcriptPath, workspacePath: path, env, signal, command: '', args: [], limit: 1 }
    const cohort = await qualify(context); expect(cohort.gaps).toEqual([]); expect(cohort.files).toHaveLength(1)
    await expect(qualify({ ...context, source: { ...context.source, nativeSessionId: 'another-native-session' } })).rejects.toThrow()
    await expect(qualify({ ...context, workspacePath: join(path, 'foreign-cwd') })).rejects.toThrow()
    await writeFile(transcriptPath, JSON.stringify(providerId === 'claude'
      ? { type: 'user', isSidechain: false, sessionId: 'foreign-native', cwd: path }
      : { type: 'session_meta', payload: { id: 'foreign-native', cwd: path, source: 'cli' } }) + '\n')
    await expect(cohort.assertCurrent!()).rejects.toThrow()
  }
})

it('Grok retains the whole summary-qualified cohort and detects late members or subject changes', async () => {
  const path = await root(), directory = join(path, 'native-original'), signal = new AbortController().signal
  await mkdir(directory)
  const context = { source: { providerId: 'grok', nativeSessionId: 'native-original' }, workspacePath: path, env: {}, signal, command: '', args: [], limit: 1, transcriptPath: join(directory, 'updates.jsonl') }
  await writeFile(context.transcriptPath, '{}\n'); await writeFile(join(directory, 'summary.json'), JSON.stringify({ info: { id: 'native-original', cwd: path } }))
  await writeFile(join(directory, 'chat_history.jsonl.gz'), 'synthetic-compressed-original')
  const scan = vi.spyOn(await import('node:fs/promises'), 'readdir')
  const cohort = await grokRecoveryFiles(context)
  expect(cohort.files.map(file => file.id)).toEqual(['chat_history.jsonl.gz', 'summary.json', 'updates.jsonl'])
  if (!cohort.assertCurrent) throw Error('Missing cohort verification')
  try {
    await cohort.assertCurrent()
    expect(scan.mock.calls.filter(([path]) => path === directory)).toHaveLength(2)
  } finally { scan.mockRestore() }
  await writeFile(join(directory, 'late-original'), 'late')
  await expect(cohort.assertCurrent()).rejects.toMatchObject({ code: 'RECOVERY_NATIVE_COHORT_CHANGED' })
  await unlink(join(directory, 'late-original'))
  await writeFile(join(directory, 'summary.json'), JSON.stringify({ info: { id: 'foreign-native', cwd: path } }))
  await expect(grokRecoveryFiles(context)).rejects.toThrow()
})

it('Grok resolves the original ID-only stream in the launch environment and preserves its peers before first write', async () => {
  const path = await root(), home = join(path, 'private'), other = join(path, 'ambient')
  const source = { providerId: 'grok', nativeSessionId: 'native-original' }
  const context = { source, workspacePath: path, signal: new AbortController().signal, command: '', args: [], limit: 1 }
  const directory = (root: string) => join(root, 'sessions', encodeURIComponent(path), source.nativeSessionId)
  const own = join(home, '.grok'), relative = join(path, 'relative'), inherited = join(other, '.grok')
  for (const profile of [own, relative, inherited]) {
    await mkdir(directory(profile), { recursive: true })
    await writeFile(join(directory(profile), 'summary.json'), JSON.stringify({ info: { id: source.nativeSessionId, cwd: path } }))
  }
  await writeFile(join(directory(inherited), 'updates.jsonl'), 'other profile')
  vi.stubEnv('HOME', other)
  vi.stubEnv('GROK_HOME', inherited)
  const reads: string[] = []
  control.backupIo = (operation, target) => { if (operation === 'open') reads.push(target) }
  try {
    const qualify = new AgentProviderRegistry().get('grok').recoveryFiles!
    for (const [override, profile] of [[undefined, own], ['relative', relative]] as const) {
      const env = { HOME: home, GROK_HOME: override }
      const cohort = await qualify({ ...context, env })
      const stream = join(directory(profile), 'updates.jsonl')
      expect(cohort.files.map(file => file.path)).toEqual([join(directory(profile), 'summary.json'), stream])
      await cohort.assertCurrent!()
      await writeFile(stream, 'first write')
      await expect(cohort.assertCurrent!()).rejects.toMatchObject({ code: 'RECOVERY_NATIVE_COHORT_CHANGED' })
      await (await qualify({ ...context, env })).assertCurrent!()
    }
    expect(reads.some(path => path.startsWith(other))).toBe(false)
  } finally { vi.unstubAllEnvs() }
})

it('semantic sources scan only the composing owner roots, preserving unrelated application data', async () => {
  const path = await root(), output = join(path, 'output'), identity = join(path, 'host-executors.json')
  await mkdir(output); await writeFile(identity, 'original-identity'); await mkdir(join(path, 'browser-profile')); await writeFile(join(path, 'browser-profile/large-private-file'), 'unrelated')
  const source = semanticRecoverySource(path, join(path, 'recovery'), [identity], 'original-runtime')
  const result = await source.capture(output)
  expect(result.members.map(member => member.target)).toEqual([identity]); expect(result.gaps).toEqual([])
  expect(await readFile(join(path, 'browser-profile/large-private-file'), 'utf8')).toBe('unrelated')
})

async function abandonedPreparation(recovery: AgentMuxStorageRecovery, sourceId: string) {
  const cut = recoveryDigest(sourceId) + '-' + mintObjectId()
  const path = join(recovery.directory, 'restore-operations', 'abandoned-operation', 'prepared', cut)
  await mkdir(path, { recursive: true, mode: 0o700 })
  await writeFile(join(path, 'orphan'), 'unadmitted')
  return path
}

it('a failed source watch stays visible until that subscription actually recovers, without blocking other owners', async () => {
  const path = await root(), file = join(path, 'original'); await writeFile(file, 'original')
  const healthyFile = join(path, 'healthy'); await writeFile(healthyFile, 'healthy')
  let broken = true
  const failing = { ...fileSource('watch-failure', file), subscribe: vi.fn(() => { if (broken) throw Object.assign(Error('watch unavailable'), { code: 'ENOSPC' }); return () => {} }) }
  const healthy = { ...fileSource('healthy', healthyFile), subscribe: vi.fn(() => () => {}) }
  const recovery = owner(path, [failing, healthy]); recovery.start({ automatic: true })
  expect(healthy.subscribe).toHaveBeenCalledTimes(1)
  expect(recovery.status().state).toBe('unavailable')
  const captured = await recovery.capture()
  expect(captured.gaps).toContainEqual({ sourceId: 'watch-failure', code: 'ENOSPC' })
  expect(recovery.status().state).toBe('unavailable')
  // An exhausted watch quota says nothing about the backup volume.
  const abandoned = await abandonedPreparation(recovery, failing.id)
  broken = false
  await recovery.capture()
  expect(existsSync(abandoned)).toBe(true)
  expect(recovery.status().state).toBe('idle'); expect(healthy.subscribe).toHaveBeenCalledTimes(1)
})

it('bounds subscription gaps across unrelated cuts and rechecks missed writes on reattachment', async ({ task }) => {
  const path = await root(), original = join(path, 'original'), draft = join(path, 'draft')
  await writeFile(original, 'before')
  await writeFile(draft, 'initial')
  const file = fileSource('watched', original)
  const watchGap = { sourceId: file.id, code: 'EIO' }
  const memberGap = { ...watchGap, memberId: 'missing-member' }
  let broken = true, missing = true, notify!: () => void
  const subscribe = vi.fn((changed: () => void) => {
    if (broken) throw Object.assign(Error('subscription unavailable'), { code: watchGap.code })
    notify = changed
    return () => {}
  })
  const watched: RecoverySource = { id: file.id, subscribe, async capture(output) {
    return { ...await file.capture(output), gaps: missing ? [memberGap] : [] }
  } }
  const other = fileSource('draft', draft), recovery = owner(path, [watched, other])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const automatic = () => {
    vi.advanceTimersByTime(30_000)
    expect(recovery.status().state).toBe('capturing')
    return recovery.capture({ changedOnly: true })
  }
  try {
    recovery.start({ automatic: true })
    const first = await automatic()
    expect(first.gaps).toEqual([watchGap, memberGap])
    const initialGapBytes = Buffer.byteLength(JSON.stringify(first.gaps))
    let maxGapBytes = initialGapBytes
    await writeFile(original, 'missed while offline')
    for (let index = 0; index < 12; index++) {
      await writeFile(draft, 'revision-' + index)
      recovery.changed(other.id)
      const cut = await automatic()
      expect(cut.gaps).toEqual(first.gaps)
      maxGapBytes = Math.max(maxGapBytes, Buffer.byteLength(JSON.stringify(cut.gaps)))
      expect(recovery.status().issue).toBe('EIO')
    }
    const unrelatedCuts = other.capture.mock.calls.length - 1
    const sourceCapturesBeforeRecovery = file.capture.mock.calls.length
    expect(unrelatedCuts).toBe(12)
    expect(sourceCapturesBeforeRecovery).toBe(1)
    expect(maxGapBytes).toBe(initialGapBytes)
    broken = false
    recovery.changed(other.id)
    const recovered = await automatic()
    const sourceCapturesAfterRecovery = file.capture.mock.calls.length
    const watchAttempts = subscribe.mock.calls.length
    expect(sourceCapturesAfterRecovery).toBe(2)
    expect(recovered.gaps).toEqual([memberGap])
    expect(recovery.status().issue).toBe('RECOVERY_COVERAGE_INCOMPLETE')
    const cold = owner(path, [watched, other])
    const { manifest } = await cold.readManifest(recovered.generationId, true)
    const member = manifest.sources.find(source => source.id === file.id)!.members[0]!
    expect(await readFile(cold.blobPath(member.sha256), 'utf8')).toBe('missed while offline')
    missing = false
    notify()
    expect((await automatic()).gaps).toEqual([])
    expect(recovery.status()).toMatchObject({ state: 'idle', issue: null, pending: false })
    expect(subscribe).toHaveBeenCalledTimes(watchAttempts)
    Object.assign(task.meta, { benchmark: { subscription: { unrelatedCuts, watchAttempts, sourceCapturesBeforeRecovery,
      sourceCapturesAfterRecovery, initialGapBytes, maxGapBytes, remainingGaps: recovered.gaps.length } } })
  } finally { await recovery.dispose(); vi.useRealTimers() }
})

it('keeps asynchronous journal watch failures idle and retains the healthy sibling subscription', async ({ task }) => {
  const path = await root(), offline = join(path, 'offline'), live = join(path, 'live'), draft = join(path, 'draft')
  await mkdir(offline); await mkdir(live); await writeFile(draft, 'initial')
  let broken = true, failedWatchAttempts = 0, activeWatcherStarts = 0
  control.beforeWatch = target => {
    if (target === live) activeWatcherStarts++
    if (target === offline && broken) {
      failedWatchAttempts++
      throw Object.assign(Error('directory watch unavailable after lstat'), { code: 'EIO' })
    }
  }
  const journals = coreJournalRecoverySource('core.journals', [offline, live]), other = fileSource('draft', draft)
  const source = { ...journals, capture: vi.fn(journals.capture), captureIncremental: vi.fn(journals.captureIncremental) }
  const captures = () => source.capture.mock.calls.length + source.captureIncremental.mock.calls.length
  const recovery = owner(path, [source, other])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const automatic = () => {
    vi.advanceTimersByTime(30_000)
    expect(recovery.status().state).toBe('capturing')
    return recovery.capture({ changedOnly: true })
  }
  try {
    recovery.start({ automatic: true })
    await vi.waitFor(() => {
      expect(activeWatcherStarts).toBe(1)
      expect(recovery.status().issue).toBe('EIO')
    })
    const first = await automatic()
    expect(first.gaps).toEqual([{ sourceId: source.id, code: 'EIO' }])
    for (let index = 0; index < 12; index++) {
      await writeFile(draft, 'revision-' + index)
      recovery.changed(other.id)
      const cut = automatic()
      expect(recovery.status().issue).toBe('EIO')
      expect((await cut).gaps).toEqual(first.gaps)
    }
    const unrelatedCuts = other.capture.mock.calls.length - 1
    const capturesDuringFailure = captures(), pendingAfterFailure = Number(recovery.status().pending)
    expect(unrelatedCuts).toBe(12)
    expect(failedWatchAttempts).toBeGreaterThan(1)
    expect(capturesDuringFailure).toBe(1)
    expect(pendingAfterFailure).toBe(0)
    vi.advanceTimersByTime(300_000)
    expect(recovery.status().state).toBe('unavailable')
    await writeFile(join(live, 'receipt'), 'still observed')
    await vi.waitFor(() => expect(recovery.status().pending).toBe(true))
    const during = await automatic()
    expect(during.gaps).toEqual(first.gaps)
    await writeFile(join(offline, 'missed'), 'offline write')
    // A real watcher may deliver another live notification during the copy.
    const livePending = Number(recovery.status().pending)
    broken = false
    recovery.changed(other.id)
    await automatic()
    await vi.waitFor(() => expect(recovery.status().pending).toBe(true))
    const recovered = await automatic()
    expect(recovered.gaps).toEqual([])
    const capturesAfterRecovery = captures()
    expect(capturesAfterRecovery).toBe(3 + livePending)
    expect(activeWatcherStarts).toBe(1)
    const cold = owner(path, [source, other])
    for (const [point, target, content] of [[during, join(live, 'receipt'), 'still observed'],
      [recovered, join(offline, 'missed'), 'offline write']] as const) {
      const { manifest } = await cold.readManifest(point.generationId, true)
      const member = manifest.sources.flatMap(s => s.members).find(m => m.target === target)!
      expect(await readFile(cold.blobPath(member.sha256), 'utf8')).toBe(content)
    }
    Object.assign(task.meta, { benchmark: { asyncSubscription: { unrelatedCuts, failedWatchAttempts,
      capturesDuringFailure, pendingAfterFailure, activeWatcherStarts, capturesAfterRecovery } } })
  } finally { await recovery.dispose(); vi.useRealTimers() }
})

it('rechecks a recovered journal root while another is unavailable and shares a missing parent watch', async () => {
  const path = await root(), first = join(path, 'first'), second = join(path, 'second'), shared = await root()
  await mkdir(first); await mkdir(second)
  let broken = true, parentStarts = 0
  control.beforeWatch = target => {
    if (target === shared) parentStarts++
    if (target === first || target === second && broken) throw Object.assign(Error('watch failed'), { code: 'EIO' })
  }
  const source = coreJournalRecoverySource('journals', [first, second, join(shared, 'missing-a'), join(shared, 'missing-b')])
  const changed = vi.fn(), unavailable = vi.fn()
  const stop = source.subscribe!(changed, unavailable)
  try {
    await vi.waitFor(() => {
      expect(unavailable).toHaveBeenCalledTimes(2)
      expect(parentStarts).toBe(1)
    })
    await writeFile(join(second, 'receipt'), 'missed')
    expect(changed).not.toHaveBeenCalled()
    broken = false
    await expect(stop.retry!()).rejects.toMatchObject({ code: 'EIO' })
    expect(changed).toHaveBeenCalledOnce()
    await expect(stop.retry!()).rejects.toMatchObject({ code: 'EIO' })
    expect(changed).toHaveBeenCalledOnce()
    expect(parentStarts).toBe(1)
  } finally { stop() }
})

it('the Session source observes another valid Store writer rather than only its own object callbacks', async () => {
  const path = await root(), first = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite')), second = new AgentMuxFileAgentSessionStore(first.path)
  await first.loadMetadata()
  let changed!: () => void
  const observed = new Promise<void>(resolve => { changed = resolve }), source = sessionRecoverySource(first), stop = source.subscribe!(changed)
  try {
    const session = normalizeStoredAgentSession({ kind: 'agent', agentSessionId: 'independent-writer', providerId: 'claude', executorId: 'proof',
      hostId: 'local', workspacePath: path, run: { runId: 'original-run' }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'binding', hookToken: 'token' })
    await second.compareAndSwap(null, session)
    await Promise.race([observed, new Promise((_resolve, reject) => { const timer = setTimeout(() => reject(Error('Original Session source did not observe the independent writer.')), 2000); timer.unref() })])
    expect((await first.readMetadata(session.agentSessionId))?.run.runId).toBe('original-run')
  } finally { stop() }
})


it('reclaims a killed capture through the real Unix backup owner while retaining published and prepared bytes', async () => {
  const path = await root(), original = join(path, 'original')
  const base = fileSource('owner', original)
  let orphanAtAllocation: boolean | undefined
  const source = { ...base, async capture(output) {
    orphanAtAllocation = existsSync(orphan)
    return base.capture(output)
  }, async prepareRestore(members, output) {
    await mkdir(output, { mode: 0o700 })
    const file = join(output, 'prepared')
    await snapshotRecoveryFile(members[0]!.file, file)
    return { state: 'prepared' as const, members: [{ ...members[0]!, file }] }
  }, restoreMissing: member => restoreMissingRecoveryFile(member.file, member.target, member.sha256) } satisfies RecoverySource
  await writeFile(original, 'original-bytes')
  const recovery = owner(path, [source]), orphan = recovery.blobPath(recoveryDigest('interrupted'))
  const published = await recovery.capture()
  orphanAtAllocation = undefined
  await unlink(original)
  const restore = { generationId: published.generationId, manifestHash: published.manifestHash, operationId: 'prepared-original' }
  await expect(recovery.restorePreflight(restore)).resolves.toMatchObject({ state: 'prepared' })
  const child = spawn(process.execPath, ['--no-warnings', '--experimental-loader',
    fileURLToPath(new URL('./helpers/prompt-receipt-source-loader.mjs', import.meta.url)),
    fileURLToPath(new URL('./helpers/storage-recovery-staging-writer.mjs', import.meta.url)), recovery.directory],
  { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exited = once(child, 'exit')
  const socket = join(path, 'control.sock')
  const server = new AgentMuxControlServer({ socketPath: socket, storageRecovery: recovery })
  let client: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    const stage = await Promise.race([
      once(child, 'message').then(([name]) => String(name)),
      exited.then(([code]) => { throw new Error('Capture exited before staging: ' + code) })
    ])
    // A previous source in the same capture already published its content,
    // but the writer has not yet published a generation.
    await writeFile(orphan, 'interrupted', { mode: 0o600 })
    const pending = join(recovery.directory, 'pending')
    const unrelated = join(pending, 'operator-notes')
    const alias = join(pending, mintObjectId())
    await mkdir(unrelated, { mode: 0o700 })
    await writeFile(join(unrelated, 'notes'), 'retained')
    await symlink(unrelated, alias)
    const unconfirmed = join(pending, mintObjectId())
    await mkdir(unconfirmed); await chmod(unconfirmed, 0o755)
    await server.start()
    client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socket } })
    await expect(client.call('storage.backup.create', {})).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_BUSY' })
    expect(await readFile(join(stage, 'unfinished'), 'utf8')).toBe('unpublished-snapshot')
    expect(child.kill('SIGKILL')).toBe(true)
    expect(await exited).toEqual([null, 'SIGKILL'])
    const inspected = await client.call('storage.backup.inspect', { generationId: published.generationId })
    expect(inspected.generation.manifestHash).toBe(published.manifestHash)
    expect(await readdir(pending)).toContain(basename(dirname(stage)))
    expect(existsSync(orphan)).toBe(true)
    // Offline recovery may observe the interrupted writer before the scheduled owner.
    const maintenance = owner(path, [source])
    await expect(maintenance.restorePreflight(restore)).resolves.toMatchObject({ state: 'prepared' })
    await maintenance.dispose()
    expect(existsSync(orphan)).toBe(false)
    await client.call('storage.backup.create', {})
    expect(orphanAtAllocation).toBe(false)
    expect((await readdir(pending)).sort()).toEqual([unrelated, alias, unconfirmed].map(file => basename(file)).sort())
    expect(await readFile(join(alias, 'notes'), 'utf8')).toBe('retained')
    await expect(client.call('storage.restore.apply', { operationId: restore.operationId })).resolves.toMatchObject({ operation: { state: 'complete' } })
    expect(await readFile(original, 'utf8')).toBe('original-bytes')
    const staleBeforeRestore = mintObjectId()
    await mkdir(join(pending, staleBeforeRestore), { mode: 0o700 })
    control.availableBytes = 512n
    await expect(client.call('storage.restore.inspect', { operationId: restore.operationId })).resolves.toMatchObject({ operation: { state: 'complete' } })
    expect(await readdir(pending)).toContain(staleBeforeRestore)
    await expect(client.call('storage.restore.preflight', { ...restore, operationId: 'recheck-original' }))
      .resolves.toMatchObject({ operation: { state: 'prepared', items: [{ state: 'same' }] } })
    expect(await readdir(pending)).not.toContain(staleBeforeRestore)
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited.catch(() => {})
    await client?.dispose()
    await server.stop()
  }
})

it('reclaims stale staging before backup yields to low headroom and resumes on its own timer', async () => {
  const path = await root(), file = join(path, 'original')
  await writeFile(file, 'original')
  const first = fileSource('owner', file), recovery = owner(path, [first])
  const previous = await recovery.capture()
  const stage = join(recovery.directory, 'pending', mintObjectId())
  await mkdir(stage, { mode: 0o700 })
  control.availableBytes = 512n
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    recovery.start({ automatic: true })
    await expect(recovery.capture()).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
    expect(await readdir(join(recovery.directory, 'pending'))).toEqual([])
    expect(first.capture).toHaveBeenCalledTimes(1)
    expect(recovery.status()).toMatchObject({ state: 'unavailable', pending: true, issue: 'RECOVERY_SPACE_UNAVAILABLE' })
    await expect(recovery.inspect(previous.generationId)).resolves.toMatchObject({ manifestHash: previous.manifestHash })
    control.availableBytes = undefined
    vi.advanceTimersByTime(30_000)
    expect(recovery.status().state).toBe('capturing')
    await expect(recovery.capture({ changedOnly: true })).resolves.toMatchObject({ memberCount: 1, gaps: [] })
    expect(first.capture).toHaveBeenCalledTimes(2)
  } finally { vi.useRealTimers() }
})

it('rechecks space after SQLite verification before digesting the Session copy', async () => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  await store.loadMetadata()
  const session = sessionRecoverySource(store), recovery = owner(path, [session])
  const first = await recovery.capture()
  const db = new DatabaseSync(store.path)
  try { db.exec('CREATE TABLE cost_probe AS SELECT zeroblob(8388608) AS data') } finally { db.close() }
  let hashed = 0
  control.hashed = bytes => { hashed += bytes }
  control.holdCheck = worker => {
    control.availableBytes = 167n * 1024n * 1024n
    worker.postMessage('continue')
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    recovery.start({ automatic: true })
    recovery.changed(session.id)
    vi.advanceTimersByTime(30_000)
    const receipt = await recovery.capture({ changedOnly: true })
    expect(receipt.gaps).toContainEqual({ sourceId: session.id, code: 'RECOVERY_SPACE_UNAVAILABLE' })
    expect(hashed).toBe(0)
    expect(await readdir(join(recovery.directory, 'pending'))).toEqual([])
    await expect(recovery.inspect(first.generationId)).resolves.toMatchObject({ manifestHash: first.manifestHash })
    // The automatic retry must yield before another snapshot. Explicit
    // capture and original data inspection remain available at the same size.
    control.holdCheck = undefined
    const checks = control.checks.length
    vi.advanceTimersByTime(30_000)
    const automatic = recovery.capture({ changedOnly: true }), manual = recovery.capture()
    await expect(automatic).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
    expect(await manual.catch(error => ({ issue: error.code }))).toMatchObject({ gaps: [] })
    expect(control.checks.slice(checks).filter(check => check.automatic)).toEqual([])
    expect(hashed).toBeGreaterThanOrEqual(8388608)
  } finally { vi.useRealTimers() }
})

it('releases one source staging cut before starting the next and verifies the published object', async () => {
  const path = await root(), file = join(path, 'first')
  await writeFile(file, 'first-original')
  const first = fileSource('first', file)
  let firstStage: string | undefined, remainedAtNextSource: boolean | undefined
  const recovery = owner(path, [{ ...first, async capture(output) {
    firstStage = output
    return await first.capture(output)
  } }, { id: 'second', async capture() {
    remainedAtNextSource = await readdir(firstStage!).then(() => true, error => {
      if (error.code === 'ENOENT') return false
      throw error
    })
    return { revision: 'no-members', members: [], gaps: [] }
  } }])
  const generation = await recovery.capture()
  expect(remainedAtNextSource).toBe(false)
  expect(generation.gaps).toEqual([])
  const firstCopy = (await recovery.readManifest(generation.generationId)).manifest.sources[0]!.members[0]!
  expect(await readFile(recovery.blobPath(firstCopy.sha256), 'utf8')).toBe('first-original')
})

it('keeps an offline original selected through an alias until its import is confirmed', async () => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'current.sqlite'))
  const recovery = owner(path, [sessionRecoverySource(store)])
  const stage = join(recovery.directory, 'pending', mintObjectId())
  await mkdir(stage, { recursive: true, mode: 0o700 })
  const original = join(stage, 'original.sqlite'), database = new DatabaseSync(original)
  try { database.exec("CREATE TABLE identity (incarnation TEXT); INSERT INTO identity VALUES ('selected-original')") }
  finally { database.close() }
  await chmod(original, 0o600)
  const alias = join(path, 'selected-original')
  await symlink(stage, alias)
  const { sha256 } = await hashRecoveryFile(original)
  const imported = recovery.importSessionBackup({ sourcePath: join(alias, 'original.sqlite'), sha256 })
  await imported.catch(() => {})
  const retained = await hashRecoveryFile(original).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  expect(retained).toMatchObject({ sha256 })
  await expect(imported).resolves.toMatchObject({ memberCount: 1 })
  expect(await hashRecoveryFile(recovery.blobPath(sha256))).toMatchObject({ sha256 })
})

it('keeps a substituted staging root outside the recovery write and cleanup paths', async () => {
  const path = await root(), original = join(path, 'original')
  await writeFile(original, 'original')
  const recovery = owner(path, [fileSource('owner', original)])
  const previous = await recovery.capture()
  const pending = join(recovery.directory, 'pending')
  const external = join(path, 'external'), existing = mintObjectId()
  await mkdir(join(external, existing), { recursive: true, mode: 0o700 })
  await rm(pending, { recursive: true })
  await symlink(external, pending)
  await expect(recovery.capture()).rejects.toMatchObject({ code: 'RECOVERY_STAGING_UNCONFIRMED' })
  expect(await readdir(external)).toEqual([existing])
  await expect(recovery.inspect(previous.generationId)).resolves.toMatchObject({ manifestHash: previous.manifestHash })
})


it('resumes a capacity-gapped original source while reusing its completed neighbor', async () => {
  const path = await root(), firstFile = join(path, 'first'), secondFile = join(path, 'second')
  await writeFile(firstFile, 'first-original')
  await writeFile(secondFile, 'second-original')
  const first = fileSource('first', firstFile), second = fileSource('second', secondFile)
  first.capture.mockImplementationOnce(async output => {
    // Model another writer consuming the headroom while the first cut is staged.
    const file = join(output, 'original'), revision = await snapshotRecoveryFile(firstFile, file)
    control.availableBytes = 512n
    return { revision, members: [{ id: 'original', file, target: firstFile, kind: 'file', capturedAt: Date.now(), revision }], gaps: [] }
  })
  const recovery = owner(path, [first, second])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    recovery.start({ automatic: true })
    const partial = await recovery.capture()
    expect(partial).toMatchObject({ memberCount: 1, gaps: [{ sourceId: 'second', code: 'RECOVERY_SPACE_UNAVAILABLE' }] })
    expect(second.capture).not.toHaveBeenCalled()
    expect(recovery.status()).toMatchObject({ state: 'unavailable', pending: true })
    const before = (await recovery.readManifest(partial.generationId)).manifest.sources[0]
    control.availableBytes = undefined
    vi.advanceTimersByTime(30_000)
    expect(recovery.status().state).toBe('capturing')
    const resumed = await recovery.capture({ changedOnly: true })
    expect(resumed).toMatchObject({ memberCount: 2, gaps: [] })
    expect((await recovery.readManifest(resumed.generationId)).manifest.sources[0]).toEqual(before)
    expect(first.capture).toHaveBeenCalledTimes(1)
    expect(second.capture).toHaveBeenCalledTimes(1)
    expect(recovery.status()).toMatchObject({ state: 'idle', pending: false })
  } finally { vi.useRealTimers() }
})

it('reclaims an unpublished object under pressure after a killed writer, preserving restore references', async () => {
  const path = await root(), original = join(path, 'original'), other = join(path, 'other')
  await writeFile(original, 'retained-original')
  await writeFile(other, 'other-original')
  const source = { ...fileSource('owner', original), async prepareRestore(members, output) {
    const file = join(output, 'prepared')
    await snapshotRecoveryFile(members[0]!.file, file)
    return { state: 'prepared' as const, members: [{ ...members[0]!, file }] }
  }, restoreMissing: member => restoreMissingRecoveryFile(member.file, member.target, member.sha256) } satisfies RecoverySource
  const recovery = owner(path, [source, fileSource('other', other)])
  const published = await recovery.capture()
  await unlink(original)
  const restore = { generationId: published.generationId, manifestHash: published.manifestHash, operationId: 'protected-restore',
    selectors: [{ sourceId: 'owner', memberId: 'original' }] }
  await expect(recovery.restorePreflight(restore)).resolves.toMatchObject({ state: 'prepared' })
  const record = join(recovery.directory, 'restore-operations', restore.operationId, 'operation.json')
  const archivedReceipt = await readFile(record, 'utf8')
  const orphan = recovery.blobPath(recoveryDigest('unpublished-snapshot'))
  const child = spawn(process.execPath, ['--no-warnings', '--experimental-loader',
    fileURLToPath(new URL('./helpers/prompt-receipt-source-loader.mjs', import.meta.url)),
    fileURLToPath(new URL('./helpers/storage-recovery-staging-writer.mjs', import.meta.url)), recovery.directory, original],
  { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exited = once(child, 'exit'), socket = join(path, 'control.sock')
  const server = new AgentMuxControlServer({ socketPath: socket, storageRecovery: recovery })
  let client: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    const [stage] = await Promise.race([
      once(child, 'message'), exited.then(([exit]) => { throw Error('Capture exited before manifest: ' + exit) })
    ])
    expect(stage).toBe('before-manifest')
    expect((await lstat(orphan)).nlink).toBe(1)
    expect(child.kill('SIGKILL')).toBe(true)
    expect(await exited).toEqual([null, 'SIGKILL'])
    await server.start()
    client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socket } })
    control.availableBytes = () => existsSync(orphan) ? 512n : 128n * 1024n * 1024n
    await writeFile(record, archivedReceipt.replace(restore.manifestHash, '0'.repeat(64)))
    await expect(client.call('storage.backup.create', {})).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
    expect(await readFile(orphan, 'utf8')).toBe('unpublished-snapshot')
    await writeFile(record, archivedReceipt)

    control.directoryFailure = join(recovery.directory, 'generations')
    await expect(client.call('storage.backup.create', {})).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
    expect(await readFile(orphan, 'utf8')).toBe('unpublished-snapshot')
    control.directoryFailure = ''

    const captured = await client.call('storage.backup.create', {}).catch((error: NodeJS.ErrnoException) => ({ code: error.code }))
    expect(captured).toMatchObject({ generation: { memberCount: 1 } })
    expect(await readdir(join(recovery.directory, 'pending'))).toEqual([])
    await expect(lstat(orphan)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(client.call('storage.backup.inspect', { generationId: published.generationId }))
      .resolves.toMatchObject({ generation: { manifestHash: published.manifestHash } })
    await expect(client.call('storage.restore.apply', { operationId: restore.operationId })).resolves.toMatchObject({ operation: { state: 'complete' } })
    expect(await readFile(original, 'utf8')).toBe('retained-original')
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited.catch(() => {})
    await client?.dispose()
    await server.stop()
  }
})

it('reclaims only unadmitted restore preparations after a failure or a cold retry', async () => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  const original = normalizeStoredAgentSession({ kind: 'agent', agentSessionId: 'original-session', providerId: 'codex', executorId: 'proof',
    hostId: 'local', workspacePath: path, run: { runId: 'original-run' }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'binding', hookToken: 'token' })
  await store.compareAndSwap(null, original)
  const recovery = owner(path, [sessionRecoverySource(store)])
  const published = await recovery.capture()
  const operations = join(recovery.directory, 'restore-operations')
  const restore = { generationId: published.generationId, manifestHash: published.manifestHash, operationId: 'retained-operation' }
  const record = join(operations, restore.operationId, 'operation.json'), prepared = join(dirname(record), 'prepared')
  const staleName = recoveryDigest('core.sessions') + '-' + mintObjectId()
  const stale = join(prepared, staleName), unrelated = join(prepared, 'operator-notes')
  await mkdir(stale, { recursive: true, mode: 0o700 })
  await writeFile(join(stale, 'orphan'), 'interrupted')
  await mkdir(unrelated, { mode: 0o700 })
  await rename(store.path, join(path, 'offline-original.sqlite'))
  const socket = join(path, 'control.sock'), server = new AgentMuxControlServer({ socketPath: socket, storageRecovery: recovery })
  let client: Awaited<ReturnType<typeof connectAgentMuxRpc>> | undefined
  try {
    await server.start()
    client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socket } })
    control.beforeRecord = async () => {
      const cut = (await readdir(prepared)).filter(name => name !== 'operator-notes')
      expect(cut).toHaveLength(1)
      expect(cut[0]).not.toBe(staleName)
      expect((await lstat(join(prepared, cut[0]!, 'session', 'database.sqlite'))).size).toBeGreaterThan(0)
      throw Object.assign(Error('controlled record ENOSPC'), { code: 'ENOSPC' })
    }
    await expect(client.call('storage.restore.preflight', restore)).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(await readdir(prepared)).toEqual(['operator-notes'])
    control.beforeRecord = undefined

    control.directoryFailure = dirname(record)
    control.afterTarget = record
    await expect(client.call('storage.restore.preflight', restore)).rejects.toMatchObject({ code: 'EIO' })
    const admittedCut = (await readdir(prepared)).find(name => name !== 'operator-notes')!
    expect(admittedCut).toBeTruthy()
    expect(await readFile(join(prepared, admittedCut, 'session', 'database.sqlite'))).not.toHaveLength(0)
    control.directoryFailure = ''
    control.afterTarget = ''

    const abandoned = await abandonedPreparation(recovery, 'core.sessions')
    control.availableBytes = () => existsSync(abandoned) ? 512n : 128n * 1024n * 1024n
    const captured = await client.call('storage.backup.create', {}).catch((error: NodeJS.ErrnoException) => ({ code: error.code }))
    expect(captured).toHaveProperty('generation')
    await expect(lstat(abandoned)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readdir(prepared)).sort()).toEqual([admittedCut, 'operator-notes'].sort())
    await expect(client.call('storage.restore.preflight', restore)).resolves.toMatchObject({ operation: { state: 'prepared' } })
    await expect(client.call('storage.restore.apply', { operationId: restore.operationId })).resolves.toMatchObject({ operation: { state: 'complete' } })
    expect((await store.readMetadata(original.agentSessionId))?.run).toEqual(original.run)
  } finally {
    await client?.dispose()
    await server.stop()
  }
})

it('releases subscriptions that switch back to manual mode during registration', async () => {
  const path = await root(), source = fileSource('first', join(path, 'original'))
  const stopped = vi.fn(), later = vi.fn(() => () => {})
  const service = owner(path, [
    { ...source, subscribe(changed) {
      changed()
      service.start({ automatic: false })
      return stopped
    } },
    { ...fileSource('later', join(path, 'original')), subscribe: later }
  ])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    service.start({ automatic: true })
    expect(stopped).toHaveBeenCalledOnce()
    expect(later).not.toHaveBeenCalled()
    vi.advanceTimersByTime(30_001)
    expect(service.status()).toMatchObject({ state: 'idle', pending: false })
    expect(source.capture).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

it('clears the automatic timer and invalidates late subscriptions when returning to manual backups', async () => {
  const path = await root(), target = join(path, 'draft')
  await writeFile(target, 'original')
  const source = fileSource('original', target), stopped = vi.fn()
  let notify!: () => void
  const service = owner(path, [{ ...source, subscribe(changed) { notify = changed; return stopped } }])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    service.start({ automatic: true })
    expect(service.status().pending).toBe(true)
    service.start()
    expect(stopped).toHaveBeenCalledOnce()
    notify()
    service.changed(source.id)
    vi.advanceTimersByTime(900_000)
    expect(service.status()).toMatchObject({ state: 'idle', pending: false })
    expect(source.capture).not.toHaveBeenCalled()
    const manual = await service.capture()
    expect(manual.gaps).toEqual([])
    expect(source.capture).toHaveBeenCalledOnce()
    service.start({ automatic: true })
    vi.advanceTimersByTime(30_001)
    expect(service.status().state).toBe('capturing')
    await service.capture({ changedOnly: true })
    expect(source.capture).toHaveBeenCalledTimes(2)
    expect(service.status()).toMatchObject({ state: 'idle', pending: false })
  } finally { vi.useRealTimers() }
})

it.each(['manual', 'offline', 'default'] as const)('keeps explicit backups and restores independent of timers in %s mode', async mode => {
  const path = await root(), target = join(path, 'draft')
  await writeFile(target, 'durable')
  const source = fileSource('original', target), subscribe = vi.fn(() => () => {})
  const producer = owner(path, [source])
  const previous = await producer.capture()
  await producer.dispose()
  const service = owner(path, [{ ...source, subscribe, restoreMissing: m => restoreMissingRecoveryFile(m.file, m.target, m.sha256) }])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    if (mode !== 'offline') {
      if (mode === 'manual') service.start({ automatic: false })
      else service.start()
      await vi.waitFor(() => expect(service.status().lastGeneration?.generationId).toBe(previous.generationId))
    }
    service.changed()
    expect(service.status().pending).toBe(false)
    expect(subscribe).not.toHaveBeenCalled()
    source.capture.mockRejectedValueOnce(Object.assign(new Error('stalled'), { code: 'RECOVERY_SQLITE_STALLED' }))
    const failed = await service.capture()
    expect(failed.gaps).toEqual([{ sourceId: 'original', code: 'RECOVERY_SQLITE_STALLED' }])
    expect(service.status()).toMatchObject({ state: 'unavailable', pending: false })
    control.availableBytes = 0n
    await expect(service.capture()).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
    control.availableBytes = undefined
    await vi.advanceTimersByTimeAsync(900_000)
    expect(service.status()).toMatchObject({ state: 'unavailable', pending: false, issue: 'RECOVERY_SPACE_UNAVAILABLE' })
    expect(source.capture).toHaveBeenCalledTimes(2)
    expect(await service.list()).toHaveLength(2)
    await unlink(target)
    const request = { operationId: 'manual-restore', generationId: previous.generationId, manifestHash: previous.manifestHash,
      selectors: [{ sourceId: 'original', memberId: 'original' }] }
    expect((await service.restorePreflight(request)).state).toBe('prepared')
    expect((await service.restoreApply(request.operationId)).state).toBe('complete')
    expect(await readFile(target, 'utf8')).toBe('durable')
    expect((await service.capture()).gaps).toEqual([])
    expect(service.status()).toMatchObject({ state: 'idle', pending: false })
  } finally { vi.useRealTimers() }
})

it('does not republish a healthy cut because maintenance on an older object failed', async () => {
  const path = await root(), file = join(path, 'original')
  await writeFile(file, 'old')
  const source = fileSource('draft', file), recovery = owner(path, [source])
  const first = await recovery.capture()
  const member = (await recovery.readManifest(first.generationId)).manifest.sources[0]!.members[0]!
  await writeFile(recovery.blobPath(member.sha256), 'corrupt')
  await writeFile(file, 'healthy')
  const healthy = await recovery.capture()
  expect(recovery.status().state).toBe('unavailable')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    recovery.start({ automatic: true })
    recovery.changed('draft')
    vi.advanceTimersByTime(30_001)
    expect(recovery.status().state).toBe('capturing')
    const renewed = await recovery.capture({ changedOnly: true })
    expect(renewed.generationId).toBe(healthy.generationId)
    expect(recovery.status()).toMatchObject({ state: 'unavailable', pending: false })
    expect(await recovery.list()).toHaveLength(2)
    await expect(recovery.inspect(first.generationId)).rejects.toThrow()
    expect((await recovery.inspect(renewed.generationId)).manifestHash).toBe(healthy.manifestHash)
  } finally { vi.useRealTimers() }
})

it('captures a first dirty notification even when its deadline falls inside a manual copy', async () => {
  const path = await root(), file = join(path, 'draft')
  await writeFile(file, 'manual cut')
  const source = fileSource('draft', file), recovery = owner(path, [source])
  let copied!: () => void, resume!: () => void
  const ready = new Promise<void>(resolve => { copied = resolve })
  const held = new Promise<void>(resolve => { resume = resolve })
  const capture = source.capture.getMockImplementation()!
  source.capture.mockImplementationOnce(async output => {
    const original = await capture(output)
    copied()
    await held
    return original
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  try {
    const manual = recovery.capture()
    await ready
    await writeFile(file, 'draft during backup')
    recovery.start({ automatic: true })
    recovery.changed('draft')
    vi.advanceTimersByTime(30_000)
    resume()
    const first = await manual
    expect(recovery.status().pending).toBe(true)
    vi.advanceTimersByTime(30_000)
    expect(recovery.status().state).toBe('capturing')
    const last = await recovery.capture({ changedOnly: true })
    const bytes = async (id: string) => {
      const { manifest } = await recovery.readManifest(id)
      return await readFile(recovery.blobPath(manifest.sources[0]!.members[0]!.sha256), 'utf8')
    }
    expect(await bytes(first.generationId)).toBe('manual cut')
    expect(await bytes(last.generationId)).toBe('draft during backup')
    expect(recovery.status().pending).toBe(false)
  } finally { resume(); vi.useRealTimers() }
})

it('reclaims abandoned preparations on the affected SQLite retry while unrelated drafts keep advancing', async () => {
  const path = await root(), original = join(path, 'original.sqlite'), draft = join(path, 'draft')
  await writeFile(draft, 'first')
  const writer = walOriginal(original)
  const recovery = owner(path, [recoveryFileSource('sqlite', original, 'sqlite'), fileSource('draft', draft)])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  try {
    const next = () => {
      vi.advanceTimersByTime(30_000)
      expect(recovery.status().state).toBe('capturing')
      return recovery.capture({ changedOnly: true })
    }
    recovery.start({ automatic: true })
    // The reserve probe passes, but the committed WAL snapshot cannot fit.
    control.availableBytes = reserve + 4096n
    recovery.changed('sqlite')
    const first = await recovery.capture()
    expect(first.gaps).toEqual([{ sourceId: 'sqlite', code: 'RECOVERY_SPACE_UNAVAILABLE' }])
    // In the automatic retry the copy initially fits, then foreground
    // activity consumes the background reserve while SQLite is copying.
    let batches = 0
    control.availableBytes = backgroundReserve + 8n * 1024n * 1024n
    control.backupProgress = () => { batches++; control.availableBytes = backgroundReserve - 1n }
    expect((await next()).gaps).toEqual(first.gaps)
    expect(batches).toBe(1)
    control.backupProgress = undefined

    const abandoned = await abandonedPreparation(recovery, 'sqlite')
    control.availableBytes = () => existsSync(abandoned) ? backgroundReserve + 4096n : backgroundReserve + reserve
    await writeFile(draft, 'second')
    recovery.changed('draft')
    const interim = await next()
    expect(interim.gaps).toEqual(first.gaps)
    expect(interim.generationId).not.toBe(first.generationId)
    expect(existsSync(abandoned)).toBe(true)

    const recovered = await next()
    expect(recovered.gaps).toEqual([])
    expect(existsSync(abandoned)).toBe(false)
    const { manifest } = await recovery.readManifest(recovered.generationId)
    const member = (id: string) => recovery.blobPath(manifest.sources.find(source => source.id === id)!.members[0]!.sha256)
    expect(await readFile(member('draft'), 'utf8')).toBe('second')
    const copy = new DatabaseSync(member('sqlite'), { readOnly: true })
    try { expect(copy.prepare('SELECT count(*) AS rows FROM original').get()?.rows).toBe(64) }
    finally { copy.close() }
    expect((await recovery.inspect(first.generationId)).manifestHash).toBe(first.manifestHash)
  } finally { vi.useRealTimers(); writer.close() }
})

it('releases only the completed restore preparation after its durable receipt, including a cold cleanup retry', async () => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  const original = normalizeStoredAgentSession({ kind: 'agent', agentSessionId: 'original-session', providerId: 'codex', executorId: 'proof',
    hostId: 'local', workspacePath: path, run: { runId: 'original-run' }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'binding', hookToken: 'token' })
  await store.compareAndSwap(null, original)
  const recovery = owner(path, [sessionRecoverySource(store)], 1)
  const { generationId, manifestHash } = await recovery.capture()
  await rename(store.path, join(path, 'offline.sqlite'))
  const prepare = async (operationId: string) => {
    const request = { operationId, generationId, manifestHash }
    expect((await recovery.restorePreflight(request)).state).toBe('prepared')
    const directory = join(recovery.directory, 'restore-operations', operationId), prepared = join(directory, 'prepared')
    const cut = join(prepared, (await readdir(prepared))[0]!), file = join(cut, 'session', 'database.sqlite')
    expect((await lstat(file)).size).toBeGreaterThan(0)
    return { request, directory, cut, file }
  }
  const first = await prepare('first'), deferred = await prepare('deferred'), pending = await prepare('pending')
  expect((await recovery.restoreApply('first')).state).toBe('complete')
  expect(existsSync(first.cut)).toBe(false)
  expect((await store.readMetadata(original.agentSessionId))?.run).toEqual(original.run)
  await rename(store.path, join(path, 'first.sqlite'))

  // The final receipt is visible after rename, but its directory ACK can still fail.
  const lost = await prepare('lost-ack'), receipt = join(lost.directory, 'operation.json')
  const { readFileSync } = await import('node:fs')
  control.backupIo = (op, file) => {
    if (op === 'sync' && file === lost.directory && JSON.parse(readFileSync(receipt, 'utf8')).state === 'complete')
      throw Object.assign(Error('final receipt directory ACK lost'), { code: 'EIO' })
  }
  await expect(recovery.restoreApply(lost.request.operationId)).rejects.toMatchObject({ code: 'EIO', phase: 'after-replace', path: receipt })
  control.backupIo = undefined
  expect(existsSync(lost.file)).toBe(true)
  const restored = normalizeStoredAgentSession((await store.load())[0])
  expect(restored).toMatchObject({ agentSessionId: original.agentSessionId, run: original.run })
  const updatedAt = restored.updatedAt + 1
  await store.compareAndSwap(restored, { ...restored, updatedAt })
  const retry = await recovery.restoreApply(lost.request.operationId)
  expect(retry).toMatchObject({ ...lost.request, state: 'complete' })
  expect(retry.items).toContainEqual({ sourceId: 'core.sessions', memberId: 'database', state: 'restored' })
  expect(existsSync(lost.cut)).toBe(false)
  expect(await store.readMetadata(original.agentSessionId)).toMatchObject({ run: original.run, updatedAt })
  await rename(store.path, join(path, 'lost-ack.sqlite'))

  // Failure to remove an already released cut must not invalidate the successful restore.
  const other = join(dirname(deferred.cut), recoveryDigest('core.sessions') + '-' + mintObjectId())
  await mkdir(other, { mode: 0o700 })
  control.backupIo = (op, file) => {
    if (op === 'lstat' && file === deferred.cut) throw Object.assign(Error('cleanup unavailable'), { code: 'EIO' })
  }
  const result = await recovery.restoreApply('deferred')
  control.backupIo = undefined
  expect(result.state).toBe('complete')
  expect(recovery.status().issue).toBe('EIO')
  expect(existsSync(deferred.file)).toBe(true)
  await recovery.dispose()

  const cold = owner(path, [sessionRecoverySource(store)], 1)
  control.availableBytes = 0n
  control.directoryFailure = deferred.directory
  await expect(cold.capture()).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
  expect(existsSync(deferred.file)).toBe(true)
  control.directoryFailure = ''
  const synced: string[] = []
  control.backupIo = (op, file) => { if (op === 'sync') synced.push(file) }
  await expect(cold.capture()).rejects.toMatchObject({ code: 'RECOVERY_SPACE_UNAVAILABLE' })
  control.backupIo = undefined
  control.availableBytes = undefined
  expect(synced).toContain(join(deferred.directory, 'operation.json'))
  expect(synced).not.toContain(join(pending.directory, 'operation.json'))
  expect(existsSync(deferred.cut)).toBe(false)
  expect(existsSync(other)).toBe(true)
  expect(existsSync(pending.file)).toBe(true)
  await rename(store.path, join(path, 'deferred.sqlite'))
  expect(await cold.restoreInspect('deferred')).toEqual(result)
  expect(await cold.restorePreflight(deferred.request)).toEqual(result)
  expect(await cold.restoreApply('deferred')).toEqual(result)
  expect(existsSync(store.path)).toBe(false)
  expect((await cold.restoreApply('pending')).state).toBe('complete')
  expect((await store.readMetadata(original.agentSessionId))?.run).toEqual(original.run)
  // The one ordinary slot now belongs to a newer cut. Only completed receipts pin the original.
  expect((await cold.capture()).generationId).not.toBe(generationId)
  expect((await cold.inspect(generationId)).manifestHash).toBe(manifestHash)
})
