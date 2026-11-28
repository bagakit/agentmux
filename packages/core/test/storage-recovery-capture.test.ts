import { afterEach, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, openSync, writeSync } from 'node:fs'
import { chmod, lstat, mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'

const control = vi.hoisted(() => ({ directoryFailure: '', afterTarget: '', availableBytes: undefined as bigint | (() => bigint) | undefined,
  beforeRecord: undefined as ((path: string) => Promise<void>) | undefined,
  backupRate: undefined as number | undefined,
  backupProgress: undefined as ((info: import('node:sqlite').BackupProgressInfo) => void) | undefined,
  afterBackup: undefined as ((file: string) => void) | undefined,
  holdCheck: undefined as ((worker: import('node:worker_threads').Worker) => void) | undefined,
  beforeBackup: undefined as undefined | (() => Promise<void>) }))
// Hold the real worker at startup. Its original entry, candidate and result stay unchanged.
vi.mock('node:worker_threads', async original => {
  const threads = await original<typeof import('node:worker_threads')>()
  return { ...threads, Worker: class extends threads.Worker {
    constructor(entry: URL, options: import('node:worker_threads').WorkerOptions) {
      const hold = basename(options.workerData) === 'mutex.sqlite' ? undefined : control.holdCheck
      const pause = "import { parentPort } from 'node:worker_threads'; await new Promise(resolve => parentPort.once('message', resolve))"
      super(entry, hold ? { ...options, execArgv: ['--import', 'data:text/javascript,' + encodeURIComponent(pause)] } : options)
      if (hold) this.once('online', () => hold(this))
    }
  } }
})
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, statfsSync: (path: string, options: { bigint: true }) => control.availableBytes === undefined ? fs.statfsSync(path, options)
    : { bavail: typeof control.availableBytes === 'function' ? control.availableBytes() : control.availableBytes, bsize: 1n } }
})
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, statfs: (...args: Parameters<typeof fs.statfs>) => control.availableBytes === undefined ? fs.statfs(...args)
    : Promise.resolve({ bavail: typeof control.availableBytes === 'function' ? control.availableBytes() : control.availableBytes, bsize: 1n }), open: async (path: any, ...args: any[]) => {
    if (args[0] === 'wx' && String(path).includes('/operation.json.')) await control.beforeRecord?.(String(path))
    const file = await (fs.open as any)(path, ...args)
    if (String(path) === control.directoryFailure && (await file.stat()).isDirectory()) file.sync = async () => {
      if (!control.afterTarget || existsSync(control.afterTarget)) throw Object.assign(Error('controlled directory EIO'), { code: 'EIO' })
    }
    return file
  } }
})
vi.mock('node:sqlite', async original => {
  const sqlite = await original<typeof import('node:sqlite')>()
  return { ...sqlite, async backup(db: import('node:sqlite').DatabaseSync, path: string, options?: import('node:sqlite').BackupOptions) {
    await control.beforeBackup?.()
    const pages = await sqlite.backup(db, path, {
      ...options, ...(control.backupRate === undefined ? {} : { rate: control.backupRate }),
      progress(info) { control.backupProgress?.(info); options?.progress?.(info) }
    })
    control.afterBackup?.(path)
    return pages
  } }
})

import { AgentMuxStorageRecovery, snapshotRecoveryFile, snapshotRecoverySqlite, restoreMissingRecoveryFile, type RecoverySource } from '../src/storage-recovery.js'
import { recoveryFileSource, sessionRecoverySource } from '../src/storage-recovery-sources.js'
import { AgentMuxFileAgentSessionStore, normalizeStoredAgentSession } from '../src/agent-session-store.js'
import { claudeRecoveryFiles } from '../src/providers/claude-native-sources.js'
import { AgentProviderRegistry } from '../src/agent-provider.js'
import { grokRecoveryFiles } from '../src/providers/grok-history.js'
import { recoveryDirectorySource, recoveryDigest, hashRecoveryFile } from '../src/storage-recovery.js'
import { semanticRecoverySource } from '../src/storage-recovery-sources.js'
import { mintObjectId } from '../src/object-id.js'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'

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
  control.directoryFailure = ''; control.afterTarget = ''; control.availableBytes = undefined; control.beforeBackup = undefined; control.beforeRecord = undefined
  control.backupRate = undefined; control.backupProgress = undefined; control.afterBackup = undefined; control.holdCheck = undefined
  for (const value of owners.splice(0)) await value.dispose()
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true })
})

const reserve = 64n * 1024n * 1024n
function walOriginal(path: string) {
  const writer = new DatabaseSync(path)
  writer.exec('PRAGMA journal_mode = WAL; CREATE TABLE original (id INTEGER PRIMARY KEY, value INTEGER, payload BLOB)')
  for (let id = 0; id < 64; id++) writer.prepare('INSERT INTO original VALUES (?,0,zeroblob(8000))').run(id)
  return writer
}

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
    control.availableBytes = undefined
    control.afterBackup = () => { control.availableBytes = reserve }
    await snapshotRecoverySqlite(original, candidate)
    const copy = new DatabaseSync(candidate, { readOnly: true })
    try { expect(copy.prepare('SELECT count(*) AS n FROM original').get()?.n).toBe(64) }
    finally { copy.close() }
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
  const recovery = owner(path, [{ ...sqlite, capture }, sibling], 2)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  try {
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
    await stalled(300_000)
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
    const converged = await next(300_000)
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

it('slow online backup keeps a consistent original incarnation while ordinary saving continues', async () => {
  const path = await root(), store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  const original = normalizeStoredAgentSession({ kind: 'agent', agentSessionId: 'original-session', providerId: 'claude', executorId: 'proof',
    hostId: 'local', workspacePath: path, run: { runId: 'original-run' }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'binding', hookToken: 'token' })
  await store.compareAndSwap(null, original)
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve }), held = new Promise<void>(resolve => { release = resolve })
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

it('automatic capture updates only changed owners and retains original cuts for unrelated sources', async () => {
  const path = await root(), first = join(path, 'draft.json'), second = join(path, 'native.jsonl')
  await writeFile(first, 'draft-1'); await writeFile(second, 'native-original')
  const draft = fileSource('draft', first), native = fileSource('native', second), recovery = owner(path, [draft, native])
  const before = await recovery.capture(), initial = (await recovery.readManifest(before.generationId)).manifest
  await writeFile(first, 'draft-2-with-edits'); recovery.changed('draft')
  const after = await recovery.capture({ changedOnly: true }), result = (await recovery.readManifest(after.generationId)).manifest
  expect(draft.capture).toHaveBeenCalledTimes(2); expect(native.capture).toHaveBeenCalledTimes(1)
  expect(result.sources.find(source => source.id === 'native')).toEqual(initial.sources.find(source => source.id === 'native'))
  expect(result.sources.find(source => source.id === 'draft')!.members[0]!.sha256).not.toBe(initial.sources.find(source => source.id === 'draft')!.members[0]!.sha256)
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
  await writeFile(recovery.blobPath(member.sha256), 'corrupt')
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
  const cohort = await grokRecoveryFiles(context)
  expect(cohort.files.map(file => file.id)).toEqual(['chat_history.jsonl.gz', 'summary.json', 'updates.jsonl'])
  await cohort.assertCurrent(); await writeFile(join(directory, 'late-original'), 'late')
  await expect(cohort.assertCurrent()).rejects.toMatchObject({ code: 'RECOVERY_NATIVE_COHORT_CHANGED' })
  await unlink(join(directory, 'late-original'))
  await writeFile(join(directory, 'summary.json'), JSON.stringify({ info: { id: 'foreign-native', cwd: path } }))
  await expect(grokRecoveryFiles(context)).rejects.toThrow()
})

it('semantic sources scan only the composing owner roots, preserving unrelated application data', async () => {
  const path = await root(), output = join(path, 'output'), identity = join(path, 'host-executors.json')
  await mkdir(output); await writeFile(identity, 'original-identity'); await mkdir(join(path, 'browser-profile')); await writeFile(join(path, 'browser-profile/large-private-file'), 'unrelated')
  const source = semanticRecoverySource(path, join(path, 'recovery'), [identity], 'original-runtime')
  const result = await source.capture(output)
  expect(result.members.map(member => member.target)).toEqual([identity]); expect(result.gaps).toEqual([])
  expect(await readFile(join(path, 'browser-profile/large-private-file'), 'utf8')).toBe('unrelated')
})

it('a failed source watch stays visible until that subscription actually recovers, without blocking other owners', async () => {
  const path = await root(), file = join(path, 'original'); await writeFile(file, 'original')
  const healthyFile = join(path, 'healthy'); await writeFile(healthyFile, 'healthy')
  let broken = true
  const failing = { ...fileSource('watch-failure', file), subscribe: vi.fn(() => { if (broken) throw Object.assign(Error('watch unavailable'), { code: 'EACCES' }); return () => {} }) }
  const healthy = { ...fileSource('healthy', healthyFile), subscribe: vi.fn(() => () => {}) }
  const recovery = owner(path, [failing, healthy]); recovery.start()
  expect(healthy.subscribe).toHaveBeenCalledTimes(1)
  expect(recovery.status().state).toBe('unavailable')
  const captured = await recovery.capture()
  expect(captured.gaps).toContainEqual({ sourceId: 'watch-failure', code: 'EACCES' })
  expect(recovery.status().state).toBe('unavailable')
  broken = false
  await recovery.capture()
  expect(recovery.status().state).toBe('idle'); expect(healthy.subscribe).toHaveBeenCalledTimes(1)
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
  const source = { ...fileSource('owner', original), async prepareRestore(members, output) {
    await mkdir(output, { mode: 0o700 })
    const file = join(output, 'prepared')
    await snapshotRecoveryFile(members[0]!.file, file)
    return { state: 'prepared' as const, members: [{ ...members[0]!, file }] }
  }, restoreMissing: member => restoreMissingRecoveryFile(member.file, member.target, member.sha256) } satisfies RecoverySource
  await writeFile(original, 'original-bytes')
  const recovery = owner(path, [source]), published = await recovery.capture()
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
    await client.call('storage.backup.create', {})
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
    recovery.start()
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

    const abandoned = join(operations, 'abandoned-operation', 'prepared', staleName)
    await mkdir(abandoned, { recursive: true, mode: 0o700 })
    await writeFile(join(abandoned, 'orphan'), 'unadmitted')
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
