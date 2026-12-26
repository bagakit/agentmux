import { chmod, mkdtemp, readdir, readFile, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxStorageRecovery, hashRecoveryFile, recoveryDigest, recoveryDirectorySource, type RecoverySource } from '../src/storage-recovery.js'
import { openAgentMuxStorageRecovery } from '../src/storage-recovery-maintenance.js'
import { sessionRecoverySource } from '../src/storage-recovery-sources.js'

const faults = vi.hoisted(() => ({ policyDirectory: '', afterValue: 0, observedManifest: '', manifestReads: 0, unreadableDirectory: '' }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, readFile: async (...args: Parameters<typeof fs.readFile>) => {
    if (args[0] === faults.observedManifest) faults.manifestReads++
    return await fs.readFile(...args)
  }, readdir: async (...args: Parameters<typeof fs.readdir>) => {
    if (args[0] === faults.unreadableDirectory) throw Object.assign(new Error('The generation directory could not be read'), { code: 'EIO' })
    return await fs.readdir(...args)
  }, open: async (...args: Parameters<typeof fs.open>) => {
    const file = await fs.open(...args)
    if (args[0] === faults.policyDirectory && args[1] === 'r') {
      const sync = file.sync.bind(file)
      file.sync = async () => {
        const bytes = await fs.readFile(join(faults.policyDirectory, 'retention.json'), 'utf8')
        if (JSON.parse(bytes).ordinaryGenerations === faults.afterValue)
          throw Object.assign(new Error('The policy directory ACK was lost'), { code: 'EIO' })
        await sync()
      }
    }
    return file
  } }
})

const namespace = 'original-runtime'
const roots: string[] = []
const owners: AgentMuxStorageRecovery[] = []
function open(directory: string, sources: RecoverySource[], initialCount?: number) {
  const owner = new AgentMuxStorageRecovery(directory, namespace, sources, initialCount)
  owners.push(owner)
  return owner
}
async function expectLastPoint(owner: AgentMuxStorageRecovery, generationId: string) {
  const point = owner.status().lastGeneration
  expect(point?.generationId).toBe(generationId)
  const inspected = await owner.inspect(generationId)
  expect(point).toMatchObject({ manifestHash: inspected.manifestHash, memberCount: inspected.memberCount, gaps: inspected.gaps })
  expect(point).not.toHaveProperty('coverage')
}
async function fixture(initialCount?: number) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-retention-')))
  roots.push(root)
  const original = join(root, 'original'), directory = join(root, 'recovery')
  const source = recoveryDirectorySource('original-owner', root, { restoreInertFiles: true, exclude: path => path !== root && path !== original })
  const owner = open(directory, [source], initialCount)
  const capture = async (value: string, recovery = owner) => {
    await writeFile(original, value, { mode: 0o600 })
    return await recovery.capture()
  }
  const policyPath = join(directory, 'retention.json')
  return { root, directory, original, source, owner, capture, policyPath }
}
beforeEach(() => {
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => ++now)
})
afterEach(async () => {
  faults.policyDirectory = ''
  faults.observedManifest = ''
  faults.manifestReads = 0
  faults.unreadableDirectory = ''
  for (const owner of owners.splice(0).reverse()) await owner.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('keeps only the newest ordinary point by default and reads that policy in a cold maintenance owner', async () => {
  const f = await fixture()
  expect(await f.owner.retentionInspect()).toEqual({ ordinaryGenerations: 1, defaultOrdinaryGenerations: 1, configuration: 'default' })
  const first = await f.capture('first copy')
  await f.capture('second copy')
  const third = await f.capture('third copy')
  // On rollback the v1 RPC codec requires the old product default
  // to match its own advertised value. No user confirmation was granted.
  expect(JSON.parse(await readFile(f.policyPath, 'utf8'))).toMatchObject({ configuration: 'default', ordinaryGenerations: 2 })
  expect((await f.owner.list()).map(point => point.generationId)).toEqual([third.generationId])
  await expect(f.owner.inspect(first.generationId)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readdir(join(f.directory, 'objects'))).toEqual([recoveryDigest('third copy')])
  await writeFile(join(f.root, 'semantic-runtime.json'), JSON.stringify({ schema: 'agentmux.semantic-runtime.v1', runtimeId: namespace }), { mode: 0o600 })
  const maintenance = await openAgentMuxStorageRecovery({ stateDirectory: f.root, storePath: join(f.root, 'agent-sessions.json') })
  try {
    expect(await maintenance.recovery.retentionInspect()).toEqual({ ordinaryGenerations: 1, defaultOrdinaryGenerations: 1, configuration: 'default' })
    expect((await maintenance.recovery.list()).map(point => point.generationId)).toEqual([third.generationId])
    expect((await maintenance.recovery.inspect(third.generationId)).manifestHash).toBe(third.manifestHash)
  } finally { await maintenance.close() }
})

it('retires the former default only on a new automatic publication, leaving confirmed windows intact', async () => {
  const f = await fixture(2)
  const first = await f.capture('first'), second = await f.capture('second')
  await f.owner.dispose()
  const cold = open(f.directory, [f.source])
  const saved = () => readFile(f.policyPath, 'utf8')
  const prior = await saved()
  const before = await stat(f.policyPath, { bigint: true })
  expect(JSON.parse(prior)).toMatchObject({ configuration: 'default', ordinaryGenerations: 2 })
  const policy = { ordinaryGenerations: 1, defaultOrdinaryGenerations: 1, configuration: 'default' }
  expect(await cold.retentionInspect()).toEqual(policy)
  expect((await cold.retentionPreview(policy)).policy).toEqual(policy)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  cold.start({ automatic: false })
  await vi.waitFor(() => expect(cold.status().lastGeneration?.generationId).toBe(second.generationId))
  cold.start({ automatic: true })
  const automatic = async () => {
    vi.advanceTimersByTime(30_000)
    expect(cold.status().state).toBe('capturing')
    return await cold.capture({ changedOnly: true })
  }
  expect((await automatic()).generationId).toBe(second.generationId)
  expect(await saved()).toBe(prior)
  expect((await cold.list()).map(point => point.generationId)).toEqual([second.generationId, first.generationId])

  await writeFile(f.original, 'third')
  cold.changed(f.source.id)
  const third = await automatic()
  expect(third.gaps).toEqual([])
  expect(await saved()).toBe(prior)
  expect(await stat(f.policyPath, { bigint: true })).toMatchObject({ ino: before.ino, mtimeNs: before.mtimeNs })
  expect((await cold.list()).map(point => point.generationId)).toEqual([third.generationId])
  expect(await readdir(join(f.directory, 'objects'))).toEqual([recoveryDigest('third')])
  await cold.retentionApply(await cold.retentionPreview({ ordinaryGenerations: 2 }))
  await cold.dispose()
  const next = open(f.directory, [f.source])
  const fourth = await f.capture('fourth', next)
  expect((await next.list()).map(point => point.generationId)).toEqual([fourth.generationId, third.generationId])
  expect(await next.retentionInspect()).toEqual({ ordinaryGenerations: 2, defaultOrdinaryGenerations: 1, configuration: 'confirmed' })
})

it('reads an inherited window without opening its retained manifests', async () => {
  const f = await fixture(), generation = await f.capture('existing original')
  await unlink(f.policyPath)
  const cold = open(f.directory, [f.source])
  faults.observedManifest = join(f.directory, 'generations', generation.generationId + '.json')
  const inherited = { ordinaryGenerations: 5, defaultOrdinaryGenerations: 1, configuration: 'existing' }
  expect(await cold.retentionInspect()).toEqual(inherited)
  expect(await cold.retentionInspect()).toEqual(inherited)
  expect(faults.manifestReads).toBe(0)
  await cold.retentionPreview({ ordinaryGenerations: 2 })
  expect(faults.manifestReads).toBeGreaterThan(0)
})

it('keeps retention policy unknown on unprotected or unreadable directories while exact verified points remain readable', async () => {
  const f = await fixture(), generation = await f.capture('existing original')
  await unlink(f.policyPath)
  const generations = join(f.directory, 'generations')
  await chmod(generations, 0o755)
  const cold = open(f.directory, [f.source])
  await expect(cold.retentionInspect()).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  await chmod(generations, 0o700)
  faults.unreadableDirectory = generations
  await expect(cold.retentionInspect()).rejects.toMatchObject({ code: 'EIO' })
  expect((await cold.inspect(generation.generationId)).manifestHash).toBe(generation.manifestHash)
})

it('preserves existing history and durably applies a confirmed cleanup while retaining an admitted restore', async () => {
  const f = await fixture(5), first = await f.capture('pinned original')
  const pin = { operationId: 'original-pin', generationId: first.generationId, manifestHash: first.manifestHash }
  await unlink(f.original)
  expect((await f.owner.restorePreflight(pin)).state).toBe('prepared')
  // A pre-upgrade owner had this original manifest but no retention record.
  await unlink(f.policyPath)
  const current = open(f.directory, [f.source])
  expect(await current.retentionInspect()).toEqual({ ordinaryGenerations: 5, defaultOrdinaryGenerations: 1, configuration: 'existing' })
  const second = await f.capture('remove second', current)
  const third = await f.capture('remove third', current)
  const fourth = await f.capture('retain fourth', current)
  const fifth = await f.capture('retain fifth', current)
  const all = [fifth, fourth, third, second, first].map(point => point.generationId)
  expect((await current.list()).map(point => point.generationId)).toEqual(all)

  const plan = await current.retentionPreview({ ordinaryGenerations: 2 })
  expect(plan.removeGenerations).toEqual([
    { generationId: third.generationId, createdAt: third.createdAt },
    { generationId: second.generationId, createdAt: second.createdAt }
  ])
  expect(plan.extraRetainedGenerations).toEqual([{ generationId: first.generationId, createdAt: first.createdAt, reasons: ['restore-operation'] }])
  expect(plan.reclaimableObjectCount).toBe(2)
  expect(plan.reclaimableBytes).toBe(Buffer.byteLength('remove secondremove third'))
  expect((await current.list()).map(point => point.generationId)).toEqual(all)
  await expect(readFile(f.policyPath)).rejects.toMatchObject({ code: 'ENOENT' })

  expect(await current.retentionApply(plan)).toEqual({
    policy: { ordinaryGenerations: 2, defaultOrdinaryGenerations: 1, configuration: 'confirmed' },
    removedGenerationIds: [third.generationId, second.generationId],
    reclaimedObjectCount: 2,
    reclaimedBytes: plan.reclaimableBytes
  })
  await expect(readFile(current.blobPath(recoveryDigest('remove second')))).rejects.toMatchObject({ code: 'ENOENT' })
  const cold = open(f.directory, [f.source])
  expect(await cold.retentionInspect()).toEqual({ ordinaryGenerations: 2, defaultOrdinaryGenerations: 1, configuration: 'confirmed' })
  expect((await cold.inspect(first.generationId)).manifestHash).toBe(first.manifestHash)
  await unlink(f.original)
  expect((await cold.restoreApply(pin.operationId)).state).toBe('complete')
  expect(await readFile(f.original, 'utf8')).toBe('pinned original')
})

it('preserves the most recent complete point when the requested ordinary point has a coverage gap', async () => {
  const f = await fixture()
  let available = true
  const owner = open(f.directory, [f.source, { id: 'second-owner', async capture() {
    return { revision: 'second-owner-cursor', members: [], gaps: available ? [] : [{ sourceId: 'second-owner', code: 'UNAVAILABLE' }] }
  } }])
  const complete = await f.capture('last complete', owner)
  available = false
  const partial = await f.capture('new partial', owner)
  expect(partial.gaps).toEqual([{ sourceId: 'second-owner', code: 'UNAVAILABLE' }])
  const plan = await owner.retentionPreview({ ordinaryGenerations: 1 })
  expect(plan.removeGenerations).toEqual([])
  expect(plan.extraRetainedGenerations).toEqual([{ generationId: complete.generationId, createdAt: complete.createdAt, reasons: ['latest-complete'] }])
  expect((await owner.retentionApply(plan)).policy.ordinaryGenerations).toBe(1)
  expect((await owner.inspect(complete.generationId)).manifestHash).toBe(complete.manifestHash)

  // A clock rollback protects the new receipt for its publication sweep only.
  vi.mocked(Date.now).mockReturnValue(complete.createdAt - 60_000)
  const backdated = await f.capture('backdated partial', owner)
  await expectLastPoint(owner, backdated.generationId)
  const keep = await owner.retentionPreview({ ordinaryGenerations: 1 })
  faults.observedManifest = join(f.directory, 'generations', partial.generationId + '.json')
  const cleanup = await owner.retentionApply(keep)
  expect(faults.manifestReads).toBe(1)
  expect(cleanup.removedGenerationIds).toEqual([backdated.generationId])
  await expectLastPoint(owner, partial.generationId)
})

it.each([false, true])('preserves missing native history across an offline Session import and a cold retention sweep (supplement = %s)', async supplement => {
  const f = await fixture()
  const offline = new AgentMuxFileAgentSessionStore(join(f.root, 'offline.sqlite'))
  await offline.initializeRuntimeAddress(async () => ({ runtimeId: namespace, signerPublicKey: null }))
  const live = new AgentMuxFileAgentSessionStore(join(f.root, 'live.sqlite'))
  const sessions = sessionRecoverySource(live)
  if (supplement) await live.compareAndSwap(null, {
    kind: 'agent', agentSessionId: 'wanted', run: { runId: 'run' }, providerId: 'codex', executorId: 'codex',
    hostId: 'local', workspacePath: f.root, retiredRuns: [], hookBindingId: 'hook', hookToken: 'fixture',
    nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'native', transcriptPath: f.original }, createdAt: 1, updatedAt: 1
  })
  const native: RecoverySource = { restoreMissing: f.source.restoreMissing!, id: 'provider.native', async capture(directory) {
    const cut = await f.source.capture(directory)
    return { ...cut, members: cut.members.map(member => ({ ...member, id: JSON.stringify(['wanted', member.id]) })),
      gaps: [{ sourceId: this.id, memberId: 'unavailable', code: 'RECOVERY_NATIVE_LOCATOR_UNAVAILABLE' }] }
  } }
  const writer = open(f.directory, supplement ? [native, sessions] : [native], 5)
  const original = await f.capture('only retained transcript', writer)
  await unlink(f.original)
  const partial = open(f.directory, [native])
  await partial.capture()
  const policy = { ordinaryGenerations: 1 }
  expect((await writer.retentionPreview(policy)).removeGenerations).toEqual([])
  await writer.dispose(); await partial.dispose()

  const importer = open(f.directory, [sessions])
  // A newer Session-only cut lets Core verify the original native binding.
  if (supplement) await importer.capture()
  const imported = await importer.importSessionBackup({ sourcePath: offline.path, sha256: (await hashRecoveryFile(offline.path)).sha256 })
  expect(imported.gaps).toEqual([{ sourceId: sessions.id, code: 'RECOVERY_IMPORTED_ORIGINAL_PARTIAL_COVERAGE' }])
  await expectLastPoint(importer, imported.generationId)
  const plan = await importer.retentionPreview(policy)
  const retained = plan.extraRetainedGenerations.find(point => point.sources?.some(source => source.sourceId === native.id))
  expect(retained).toMatchObject({ ...(supplement ? { proposed: true } : { generationId: original.generationId }),
    sources: [{ sourceId: native.id, latestComplete: false, memberCount: 1 }] })
  expect((await importer.retentionApply(plan)).reclaimedBytes).toBe(0)
  await expectLastPoint(importer, imported.generationId)
  const generation = await importer.inspect(retained!.generationId)
  await importer.dispose()

  const cold = open(f.directory, [native, sessions])
  cold.start({ automatic: false })
  await vi.waitFor(() => expect(cold.status().lastGeneration?.generationId).toBe(imported.generationId))
  await cold.retentionApply(await cold.retentionPreview(policy))
  expect((await cold.inspect(imported.generationId)).manifestHash).toBe(imported.manifestHash)
  const request = { operationId: 'restore-native', generationId: generation.generationId, manifestHash: generation.manifestHash }
  expect((await cold.restorePreflight(request)).state).toBe('prepared')
  expect((await cold.restoreApply(request.operationId)).state).toBe('complete')
  expect(await readFile(f.original, 'utf8')).toBe('only retained transcript')
})

it('keeps an offline import visible without using it as the live Session baseline', async () => {
  const f = await fixture()
  const live = new AgentMuxFileAgentSessionStore(join(f.root, 'live.sqlite'))
  const offline = new AgentMuxFileAgentSessionStore(join(f.root, 'offline.sqlite'))
  for (const store of [live, offline]) await store.initializeRuntimeAddress(async () => ({ runtimeId: namespace, signerPublicKey: null }))
  const sessions = sessionRecoverySource(live)
  const owner = open(f.directory, [sessions, f.source], 5)
  const database = async (id: string) => (await owner.readManifest(id)).manifest.sources
    .find(source => source.id === sessions.id)?.members.find(member => member.kind === 'session-database')?.sha256
  owner.start({ automatic: true })
  const before = await f.capture('unchanged', owner)
  const original = await database(before.generationId)
  const imported = await owner.importSessionBackup({ sourcePath: offline.path, sha256: (await hashRecoveryFile(offline.path)).sha256 })
  expect(original).toBeDefined()
  expect(await database(imported.generationId)).not.toBe(original)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  owner.changed(f.source.id)
  vi.advanceTimersByTime(30_000)
  expect(owner.status().state).toBe('capturing')
  expect((await owner.capture({ changedOnly: true })).generationId).toBe(before.generationId)
  await expectLastPoint(owner, imported.generationId)

  await writeFile(f.original, 'updated')
  owner.changed(f.source.id)
  const next = await owner.capture({ changedOnly: true })
  expect(next.gaps).toEqual([])
  expect(await database(next.generationId)).toBe(original)
  await expectLastPoint(owner, next.generationId)
})

it.each(['failed', 'pending'] as const)('keeps a %s source gap through omissions until a complete observation', async failure => {
  const f = await fixture()
  let phase: 'partial' | 'complete' | 'failed' | 'pending' = 'partial'
  const source: RecoverySource = { id: f.source.id, async capture(directory) {
    if (phase === 'failed') throw Object.assign(new Error('No files could be read'), { code: 'EIO' })
    const cut = await f.source.capture(directory)
    const gaps = phase === 'complete' ? [] : [{ sourceId: this.id, code: phase === 'pending' ? 'RECOVERY_CAPTURE_PENDING' : 'EIO' }]
    return { ...cut, gaps }
  } }
  const owner = open(f.directory, [source], 5)
  const old = await f.capture('only historical file', owner)
  await unlink(f.original)
  phase = 'complete'
  await owner.capture()
  phase = failure
  const latest = await owner.capture()
  expect(latest.gaps).toEqual([{ sourceId: source.id, code: failure === 'pending' ? 'RECOVERY_CAPTURE_PENDING' : 'EIO' }])
  const other = open(f.directory, [])
  await other.capture()
  const policy = { ordinaryGenerations: 2 }
  const plan = await other.retentionPreview(policy)
  expect(plan.extraRetainedGenerations.map(point => point.generationId)).toContain(old.generationId)
  await other.retentionApply(plan)
  expect((await other.inspect(old.generationId)).manifestHash).toBe(old.manifestHash)

  phase = 'complete'
  await owner.capture()
  await other.capture()
  await expect(other.inspect(old.generationId)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(other.blobPath(recoveryDigest('only historical file')))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('adopts an increased ordinary window for later captures without removing the currently available point', async () => {
  const f = await fixture(), first = await f.capture('retained first')
  const plan = await f.owner.retentionPreview({ ordinaryGenerations: 3 })
  expect(plan.removeGenerations).toEqual([])
  expect(await f.owner.retentionApply(plan)).toMatchObject({ policy: { ordinaryGenerations: 3 }, removedGenerationIds: [] })
  const cold = open(f.directory, [f.source])
  await f.capture('retained second', cold)
  await f.capture('retained third', cold)
  expect(await cold.list()).toHaveLength(3)
  expect((await cold.inspect(first.generationId)).manifestHash).toBe(first.manifestHash)
})

it('refuses an outdated confirmation when a new restore pins a previously removable point', async () => {
  const f = await fixture(5), first = await f.capture('becomes a pinned original')
  await f.capture('second')
  await f.capture('latest')
  const preview = await f.owner.retentionPreview({ ordinaryGenerations: 2 })
  expect(preview.removeGenerations.map(point => point.generationId)).toEqual([first.generationId])
  await unlink(f.original)
  const request = { operationId: 'new-original-pin', generationId: first.generationId, manifestHash: first.manifestHash }
  expect((await f.owner.restorePreflight(request)).state).toBe('prepared')
  await expect(f.owner.retentionApply(preview)).rejects.toMatchObject({ code: 'RECOVERY_RETENTION_PLAN_STALE' })
  expect(await f.owner.retentionInspect()).toMatchObject({ ordinaryGenerations: 5, configuration: 'default' })
  expect((await f.owner.retentionPreview({ ordinaryGenerations: 2 })).extraRetainedGenerations).toContainEqual({
    generationId: first.generationId, createdAt: first.createdAt, reasons: ['restore-operation']
  })
  expect((await f.owner.inspect(first.generationId)).manifestHash).toBe(first.manifestHash)
})

it('serializes applying a retention plan with a live capture by another owner of the same directory', async () => {
  const f = await fixture(5)
  await f.capture('first')
  const plan = await f.owner.retentionPreview({ ordinaryGenerations: 2 })
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const other = open(f.directory, [{ ...f.source, async capture(output) {
    entered.resolve()
    await release.promise
    return await f.source.capture(output)
  } }])
  const capture = f.capture('new capture', other)
  try {
    await entered.promise
    await expect(f.owner.retentionApply(plan)).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_BUSY' })
  } finally { release.resolve(); await capture }
  await expect(f.owner.retentionApply(plan)).rejects.toMatchObject({ code: 'RECOVERY_RETENTION_PLAN_STALE' })
  expect(await f.owner.retentionInspect()).toMatchObject({ ordinaryGenerations: 5, configuration: 'default' })
  expect(await other.retentionInspect()).toEqual({ ordinaryGenerations: 5, defaultOrdinaryGenerations: 5, configuration: 'default' })
  const receipt = await other.retentionApply(await other.retentionPreview({ ordinaryGenerations: 2 }))
  expect(receipt.policy).toEqual(await other.retentionInspect())
})

it('preserves the selected history when the new retention policy loses its directory acknowledgment', async () => {
  const f = await fixture(5), first = await f.capture('original until policy durability')
  await f.capture('second')
  await f.capture('latest')
  const plan = await f.owner.retentionPreview({ ordinaryGenerations: 2 })
  expect(plan.removeGenerations.map(point => point.generationId)).toEqual([first.generationId])
  faults.policyDirectory = f.directory
  faults.afterValue = 2
  await expect(f.owner.retentionApply(plan)).rejects.toMatchObject({ code: 'RECOVERY_RETENTION_UNCONFIRMED' })
  expect(f.owner.status().issue).toBe('RECOVERY_RETENTION_UNCONFIRMED')
  expect((await f.owner.inspect(first.generationId)).manifestHash).toBe(first.manifestHash)
  await expect(f.owner.retentionInspect()).rejects.toMatchObject({ code: 'RECOVERY_RETENTION_UNCONFIRMED' })
  faults.policyDirectory = ''
  const cold = open(f.directory, [f.source])
  expect(await cold.retentionInspect()).toMatchObject({ ordinaryGenerations: 2, configuration: 'confirmed' })
  const current = await cold.retentionPreview({ ordinaryGenerations: 2 })
  expect((await cold.retentionApply(current)).removedGenerationIds).toEqual([first.generationId])
})

it('keeps capture and restore inspection available while an unreadable retention setting blocks cleanup', async () => {
  const f = await fixture(), original = await f.capture('protected historical data')
  const corrupt = 'invalid original setting'
  await writeFile(f.policyPath, corrupt)
  const current = await f.capture('live owner still capturing')
  expect(current.gaps).toEqual([])
  expect(f.owner.status().issue).toBe('RECOVERY_RETENTION_UNCONFIRMED')
  await expect(f.owner.retentionPreview({ ordinaryGenerations: 2 })).rejects.toMatchObject({ code: 'RECOVERY_RETENTION_UNCONFIRMED' })
  expect(await readFile(f.policyPath, 'utf8')).toBe(corrupt)
  expect((await f.owner.inspect(original.generationId)).manifestHash).toBe(original.manifestHash)
})

it.each(['independent', 'coupled', 'pinned', 'complete'] as const)(
  'keeps a whole independent source without its unrelated database across a cold sweep (%s)', async mode => {
    const f = await fixture(), document = f.original, ledger = join(f.root, 'ledger'), target = join(f.root, 'database')
    const files = recoveryDirectorySource('files', f.root, {
      restoreInertFiles: true, exclude: path => path !== f.root && path !== document && path !== ledger
    })
    const independent: RecoverySource = { id: files.id, restoreMissing: files.restoreMissing!, ...(mode !== 'coupled' && { independentCoverage: true as const }),
      async capture(output) {
        const cut = await files.capture(output)
        if (mode !== 'complete' || cut.members.length === 1) cut.gaps.push({ sourceId: files.id, code: 'ENOENT' })
        return cut
      } }
    const database: RecoverySource = { id: 'core.sessions', async capture(output) {
      const file = join(output, 'database')
      await writeFile(file, await readFile(target), { mode: 0o600 })
      return { revision: 'snapshot', gaps: [], members: [{ id: 'database', file, target, kind: 'session-database', capturedAt: Date.now() }] }
    } }
    const sources = [database, independent]
    const owner = open(f.directory, sources, 5)
    await writeFile(target, 'old database', { mode: 0o600 })
    await writeFile(ledger, 'matching ledger', { mode: 0o600 })
    const old = await f.capture('saved document', owner)
    const { manifest } = await owner.readManifest(old.generationId)
    const group = manifest.sources.find(source => source.id === files.id)!
    expect(group.members).toHaveLength(2)
    await unlink(document)
    if (mode === 'pinned') await owner.restorePreflight({ operationId: 'pin', generationId: old.generationId,
      manifestHash: old.manifestHash, selectors: [{ sourceId: files.id, memberId: group.members.find(m => m.target === document)!.id }] })
    await writeFile(target, 'new database')
    await writeFile(ledger, 'newer ledger')
    const current = await owner.capture()
    const plan = await owner.retentionPreview({ ordinaryGenerations: 1 })
    const blob = owner.blobPath(recoveryDigest('old database'))
    expect(await readFile(blob, 'utf8')).toBe('old database')
    if (mode !== 'independent') {
      expect(plan.removeGenerations).toEqual([])
      await owner.retentionApply(plan)
      expect((await owner.inspect(old.generationId)).manifestHash).toBe(old.manifestHash)
      return
    }
    const [extra] = plan.extraRetainedGenerations
    expect(extra).toMatchObject({ proposed: true, createdAt: old.createdAt,
      sources: [{ sourceId: files.id, latestComplete: false, memberCount: 1 }] })
    expect((await owner.retentionApply(plan)).reclaimedBytes).toBe(Buffer.byteLength('old database'))
    await expect(readFile(blob)).rejects.toMatchObject({ code: 'ENOENT' })
    await owner.dispose()
    const cold = open(f.directory, sources)
    const preview = await cold.retentionPreview({ ordinaryGenerations: 1 })
    expect(preview.removeGenerations).toEqual([])
    expect(preview.extraRetainedGenerations.map(point => point.generationId)).toEqual([extra!.generationId])
    expect((await cold.inspect(current.generationId)).manifestHash).toBe(current.manifestHash)
    const saved = await cold.readManifest(extra!.generationId, true)
    expect(saved.manifest.sources).toEqual([group])
    expect(saved.manifest.gaps).toEqual(old.gaps)
    expect(saved.manifest.retainedSourceCoverage).toEqual({ generationId: old.generationId, manifestHash: old.manifestHash })
    await unlink(ledger)
    const request = { operationId: 'restore-independent', generationId: extra!.generationId, manifestHash: saved.hash }
    expect((await cold.restorePreflight(request)).state).toBe('prepared')
    expect((await cold.restoreApply(request.operationId)).state).toBe('complete')
    expect(await readFile(document, 'utf8')).toBe('saved document')
    expect(await readFile(ledger, 'utf8')).toBe('matching ledger')
    expect(await readFile(target, 'utf8')).toBe('new database')
  })
