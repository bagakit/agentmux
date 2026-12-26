import { lstat, mkdir, mkdtemp, rename, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AgentMuxStorageRecovery, recoveryDirectorySource, recoveryDigest } from '../src/storage-recovery.js'
import { BackupScheduler } from '../src/storage-backup-scheduler.js'
import * as snapshot from '../src/storage-snapshot.js'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'amx-compaction-lifecycle-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const input = join(root, 'input'), target = join(input, 'history')
  await mkdir(input)
  await writeFile(target, 'saved', { mode: 0o600 })
  const { id, capture } = recoveryDirectorySource('provider.native', input)
  const source = { id, capture }
  const owner = new AgentMuxStorageRecovery(join(root, 'recovery'), 'original-runtime', [source], 2)
  onTestFinished(async () => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    await owner.dispose()
  })
  return { owner, source, target, root }
}

it.each([
  { change: 'identical bytes', replacements: ['saved'], error: undefined },
  { change: 'stable same-length corruption', replacements: ['wrong'], error: 'STORAGE_RECOVERY_INVALID' },
  { change: 'a second inode swap', replacements: ['saved', 'saved'], error: 'STORAGE_RECOVERY_BUSY' }
])('rechecks the replacement inode once during inspect with $change', async ({ replacements, error }) => {
  const { owner, root } = await fixture()
  const point = await owner.capture()
  expect(point.gaps).toEqual([])
  const object = owner.blobPath(recoveryDigest('saved')), candidate = join(root, 'candidate')
  const hash = snapshot.hashRecoveryFile, reads: bigint[] = []
  vi.spyOn(snapshot, 'hashRecoveryFile').mockImplementation(async path => {
    const digest = await hash(path)
    if (path === object) {
      const replacement = replacements[reads.length]
      reads.push((await lstat(path, { bigint: true })).ino)
      if (replacement !== undefined) {
        await writeFile(candidate, replacement, { mode: 0o600 })
        await rename(candidate, path)
      }
    }
    return digest
  })
  const inspected = owner.inspect(point.generationId)
  if (error) await expect(inspected).rejects.toMatchObject({ code: error })
  else await expect(inspected).resolves.toMatchObject(point)
  expect(reads).toHaveLength(2)
  expect(reads[1]).not.toBe(reads[0])
  if (error === 'STORAGE_RECOVERY_BUSY') await expect(owner.inspect(point.generationId)).resolves.toMatchObject(point)
})

it.each([true, false])('runs a queued full capture only while the owner remains open (dispose = %s)', async dispose => {
  const { owner, source, target } = await fixture()
  let markEntered!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { markEntered = resolve })
  const paused = new Promise<void>(resolve => { release = resolve })
  onTestFinished(() => release())
  const capture = source.capture
  const cuts = vi.spyOn(source, 'capture').mockImplementationOnce(async (...args) => {
    const cut = await capture(...args)
    markEntered()
    await paused
    return cut
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  owner.start({ automatic: true })
  owner.changed(source.id)
  vi.advanceTimersByTime(30_000)
  expect(owner.status().state).toBe('capturing')
  await entered
  await writeFile(target, 'later')
  const queued = owner.capture()
  const stopping = dispose ? owner.dispose() : undefined
  release()
  if (dispose) {
    await expect(queued).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_BUSY' })
    await stopping
  } else await expect(queued).resolves.toMatchObject({ gaps: [], verification: 'members' })
  expect(cuts.mock.calls.map(([, automatic]) => automatic === true)).toEqual(dispose ? [true] : [true, false])
  const points = await owner.list()
  expect(points).toHaveLength(dispose ? 1 : 2)
  const latest = owner.status().lastGeneration!
  const { manifest, hash } = await owner.readManifest(latest.generationId, true)
  expect(hash).toBe(latest.manifestHash)
  expect(manifest.sources[0]!.members[0]!.sha256).toBe(recoveryDigest(dispose ? 'saved' : 'later'))
})

it('keeps an expired maintenance deadline across a busy capture and charges the next batch independently', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const scheduler = new BackupScheduler(new Map(), () => {})
  onTestFinished(() => { scheduler.dispose(); vi.useRealTimers() })
  const work = vi.fn()
  scheduler.scheduleMaintenance(work, 40 * 1024 * 1024)
  vi.advanceTimersByTime(30_000)
  scheduler.begin(false, true)
  vi.advanceTimersByTime(15_000)
  expect(work).not.toHaveBeenCalled()
  scheduler.finish()
  scheduler.scheduleMaintenance(work, 0)
  vi.advanceTimersByTime(1)
  expect(work).toHaveBeenCalledTimes(1)
  scheduler.scheduleMaintenance(work, 20 * 1024 * 1024)
  vi.advanceTimersByTime(19_999)
  expect(work).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(1)
  expect(work).toHaveBeenCalledTimes(2)
})

async function publish(cold: AgentMuxStorageRecovery, id: string, trigger: 'manual' | 'scheduled') {
  if (trigger === 'manual') return cold.capture()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    cold.start({ automatic: true })
    cold.changed(id)
    vi.advanceTimersByTime(30_001)
    expect(cold.status().state).toBe('capturing')
    return await cold.capture({ changedOnly: true })
  } finally { vi.useRealTimers() }
}

async function coldHistory(bytes: number) {
  const { owner, source, target } = await fixture()
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => ++now)
  const first = await owner.capture()
  const history = Buffer.alloc(bytes, 7), blob = owner.blobPath(recoveryDigest(history))
  await writeFile(target, history)
  const second = await owner.capture()
  await owner.dispose()
  await writeFile(target, 'third')
  const cold = new AgentMuxStorageRecovery(owner.directory, owner.namespace, [source], 2)
  onTestFinished(() => cold.dispose())
  return { cold, first, second, blob }
}

it.for([16, 1024 * 1024])('limits cold automatic retirement after manual capture with %i unrelated bytes', async (bytes, { task }) => {
  const { cold, first, second, blob } = await coldHistory(bytes)
  const hash = snapshot.hashRecoveryFile
  let readBytes = 0
  vi.spyOn(snapshot, 'hashRecoveryFile').mockImplementation(async path => {
    const result = await hash(path)
    if (path === blob) readBytes += result.bytes
    return result
  })
  const latest = await cold.capture()
  const publicationBytes = readBytes
  expect(latest).toMatchObject({ verification: 'members', gaps: [], memberCount: 1 })
  expect((await cold.list()).map(point => point.generationId)).toEqual([latest.generationId, second.generationId])
  await expect(cold.inspect(first.generationId)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(cold.blobPath(recoveryDigest('saved')))).rejects.toMatchObject({ code: 'ENOENT' })
  const plan = await cold.retentionPreview({ ordinaryGenerations: 1 })
  Object.assign(task.meta, { cold: { historyBytes: bytes, publicationBytes, throughPreviewBytes: readBytes } })
  expect(publicationBytes).toBe(0)
  expect(readBytes).toBe(bytes)
  expect(plan.removeGenerations.map(point => point.generationId)).toEqual([second.generationId])
  await writeFile(blob, Buffer.alloc(bytes, 8))
  await expect(cold.retentionApply(plan)).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  await expect(cold.inspect(second.generationId)).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  await expect(cold.restorePreflight({ operationId: 'damaged', generationId: second.generationId, manifestHash: second.manifestHash }))
    .rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  await expect(cold.inspect(latest.generationId)).resolves.toMatchObject({ manifestHash: latest.manifestHash })
})

it('stops cold automatic retirement after manual capture if an unrelated retained object was truncated', async () => {
  const { cold, first, second, blob } = await coldHistory(16)
  await truncate(blob, 15)
  const latest = await cold.capture()
  expect((await cold.list()).map(point => point.generationId)).toEqual([latest.generationId, second.generationId, first.generationId])
  expect(cold.status()).toMatchObject({ state: 'unavailable', issue: 'STORAGE_RECOVERY_INVALID' })
  await expect(cold.inspect(first.generationId)).resolves.toMatchObject({ manifestHash: first.manifestHash })
  await expect(cold.inspect(latest.generationId)).resolves.toMatchObject({ manifestHash: latest.manifestHash })
})

it.each([
  ['scheduled', 'healthy'], ['scheduled', 'damaged witness'], ['scheduled', 'damaged complete cut'],
  ['manual', 'damaged witness'], ['manual', 'damaged complete cut']
] as const)(
  'limits cold automatic retirement to the sources replacing expired history (%s, %s)', async (trigger, mode) => {
    const { owner, target, root } = await fixture()
    let firstCut = true
    const source: snapshot.RecoverySource = {
      id: 'notes', async capture(directory) {
        const file = join(directory, 'note')
        await snapshot.snapshotRecoveryFile(target, file)
        const gaps = firstCut && mode === 'damaged witness' ? [{ sourceId: 'notes', code: 'EIO' }] : []
        return { revision: 'saved', members: [{ id: 'note', file, target, kind: 'file', capturedAt: Date.now() }], gaps }
      }
    }
    const coupled = mode === 'damaged complete cut'
    const ledger: snapshot.RecoverySource = { id: 'ledger', async capture(directory) {
      const file = join(directory, 'ledger')
      await writeFile(file, 'ledger', { mode: 0o600 })
      return { revision: 'ledger', gaps: [], members: [{ id: 'ledger', file, target: join(root, 'ledger'), kind: 'file', capturedAt: Date.now() }] }
    } }
    const writer = new AgentMuxStorageRecovery(owner.directory, owner.namespace, coupled ? [source, ledger] : [source], 2)
    const first = await writer.capture()
    firstCut = false
    await writeFile(target, 'second')
    const witness = await writer.capture()
    await writer.dispose()
    const old = owner.blobPath(recoveryDigest('saved')), recent = owner.blobPath(recoveryDigest('second'))
    const damaged = mode !== 'healthy'
    if (damaged) await writeFile(recent, 'broken')
    await writeFile(target, 'third')
    const unavailable = coupled ? ledger : source
    const current = damaged ? { ...unavailable, async capture() {
      return { revision: 'unavailable', members: [], gaps: [{ sourceId: unavailable.id, code: 'EIO' }] }
    } } : source
    const cold = new AgentMuxStorageRecovery(join(root, 'recovery'), owner.namespace, coupled ? [source, current] : [current], 2)
    onTestFinished(() => cold.dispose())
    const hash = snapshot.hashRecoveryFile, reads: string[] = []
    vi.spyOn(snapshot, 'hashRecoveryFile').mockImplementation(async path => {
      if (path === old || path === recent) reads.push(path)
      return hash(path)
    })
    const latest = await publish(cold, source.id, trigger)
    const points = (await cold.list()).map(point => point.generationId)
    expect(points).toContain(latest.generationId)
    expect(points).toContain(witness.generationId)
    if (damaged) {
      expect(points).toContain(first.generationId)
      expect(reads).toEqual([recent])
      await expect(cold.inspect(first.generationId)).resolves.toMatchObject({ manifestHash: first.manifestHash })
      await expect(cold.retentionPreview({ ordinaryGenerations: 2 })).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
    } else {
      expect(reads).toEqual([])
      expect(points).not.toContain(first.generationId)
      await expect(lstat(old)).rejects.toMatchObject({ code: 'ENOENT' })
      await cold.inspect(witness.generationId)
      expect(reads).toEqual([recent])
    }
  })

it.each([
  ['provider.native', false, 'scheduled'], ['provider.native', true, 'scheduled'], ['ledger', false, 'scheduled'], ['ledger', true, 'scheduled'],
  ['provider.native', false, 'manual'], ['provider.native', true, 'manual']
] as const)('checks only the replacing cohort during a cold sweep (%s, corrupt peer = %s, %s)', async (id, corrupt, trigger) => {
  const { owner, root } = await fixture()
  let revision = -1
  const source: snapshot.RecoverySource = { id, async capture(directory) {
    const version = ++revision
    const session = version === 1 || version === 5 ? 'x' : 'unrelated-' + version
    const members: snapshot.RecoverySourceMember[] = []
    for (const name of version === 1 ? ['history'] : ['history', 'summary']) {
      const file = join(directory, name)
      await writeFile(file, name + version, { mode: 0o600 })
      members.push({ id: JSON.stringify([session, name]), file, target: join(root, session + '-' + name),
        kind: 'file', capturedAt: Date.now() })
    }
    return { revision: String(version), members, gaps: version === 0 ? [] : [{ sourceId: id, code: 'EIO' }] }
  } }
  const writer = new AgentMuxStorageRecovery(owner.directory, owner.namespace, [source], 5)
  const unrelatedComplete = await writer.capture()
  const first = await writer.capture()
  for (let i = 0; i < 4; i++) await writer.capture()
  await writer.dispose()
  const expected = ['history5', 'summary5'].map(body => owner.blobPath(recoveryDigest(body)))
  if (corrupt) await writeFile(expected[1]!, 'summary!')
  const cold = new AgentMuxStorageRecovery(owner.directory, owner.namespace, [source], 5)
  onTestFinished(() => cold.dispose())
  const hash = snapshot.hashRecoveryFile, reads: string[] = []
  vi.spyOn(snapshot, 'hashRecoveryFile').mockImplementation(async path => {
    if (path.startsWith(join(owner.directory, 'objects') + '/')) reads.push(path)
    return hash(path)
  })
  await publish(cold, source.id, trigger)
  const ids = (await cold.list()).map(point => point.generationId)
  expect(ids).toContain(unrelatedComplete.generationId)
  expect(ids.includes(first.generationId)).toBe(corrupt)
  expect(reads.filter(path => !['history6', 'summary6'].some(name => path === owner.blobPath(recoveryDigest(name))))).toEqual(expected)
})
