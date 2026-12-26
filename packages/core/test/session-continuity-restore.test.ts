import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { copyFile, lstat, mkdir, mkdtemp, realpath, rename, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { inspectSessionRuntimeAddress } from '../src/agent-session-database.js'
import * as continuity from '../src/session-continuity.js'
import { AgentMuxStorageRecovery, hashRecoveryFile } from '../src/storage-recovery.js'
import { openAgentMuxStorageRecovery, startAgentMuxStorageRecovery } from '../src/storage-recovery-maintenance.js'
import { sessionRecoverySource } from '../src/storage-recovery-sources.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'

let root: string
const cleanup: Array<() => Promise<unknown>> = []
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'amx-handoff-')))
})
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) await close()
  await rm(root, { recursive: true, force: true })
})

function session(id: string) {
  return { kind: 'agent' as const, agentSessionId: id, providerId: 'codex', executorId: 'codex', hostId: 'local',
    workspacePath: root, run: { runId: id + '-run' }, retiredRuns: [], hookBindingId: id + '-hook', hookToken: 'test-only',
    createdAt: 1, updatedAt: 1 }
}

async function fixture(name = 'profile') {
  const stateDirectory = join(root, name), storePath = join(stateDirectory, 'agent-sessions.json')
  await mkdir(stateDirectory)
  expect(continuity.sessionWitnessPath(storePath)?.startsWith(root + '/')).toBe(true)
  const store = new AgentMuxFileAgentSessionStore(storePath)
  const { runtimeId } = await store.initializeRuntimeAddress(async freshId => ({ runtimeId: freshId, signerPublicKey: null }))
  const first = session('first')
  await store.compareAndSwap(null, first)
  const snapshot = await store.captureRecovery(join(root, name + '-copy'))
  const sourcePath = snapshot.members.find(member => member.id === 'database')!.file
  const backup = { sourcePath, sha256: (await hashRecoveryFile(sourcePath)).sha256 }
  return { stateDirectory, storePath, database: join(stateDirectory, 'agent-sessions.sqlite'), runtimeId, first, store, backup }
}

it('restores an absent profile from an exact offline copy through the original Unix maintenance owner', async () => {
  const f = await fixture(), other = await fixture('other')
  await rename(f.stateDirectory, join(root, 'lost'))
  const socketPath = join(root, 'maint.sock')
  const owner = await startAgentMuxStorageRecovery({ stateDirectory: f.stateDirectory, storePath: f.storePath, socketPath })
  cleanup.push(() => owner.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } })
  cleanup.push(() => rpc.dispose())
  const prepare = async (backup: typeof f.backup, operationId: string) => {
    const { generation: { generationId, manifestHash } } = await rpc.call('storage.backup.import', backup)
    return (await rpc.call('storage.restore.preflight', { generationId, manifestHash, operationId })).operation
  }
  await expect(prepare(other.backup, 'foreign')).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  const operationId = 'restore-original'
  const before = await continuity.readSessionWitness(f.storePath)
  expect(before?.runtimeId).toBe(f.runtimeId)
  expect((await prepare(f.backup, operationId)).state).toBe('prepared')
  await expect(lstat(f.storePath)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await continuity.readSessionWitness(f.storePath)).toEqual(before)
  expect((await rpc.call('storage.restore.apply', { operationId })).operation.state).toBe('complete')
  const after = await continuity.readSessionWitness(f.storePath)
  expect(after).toMatchObject({ runtimeId: f.runtimeId, incarnation: before!.incarnation, revision: 0 })
  expect(after!.branch).not.toBe(before!.branch)
  expect((await inspectSessionRuntimeAddress(f.storePath))?.runtimeId).toBe(f.runtimeId)
  expect(await new AgentMuxFileAgentSessionStore(f.storePath).readMetadata('first')).toMatchObject({
    run: f.first.run, inputRestoration: { operationId, sourceSHA256: f.backup.sha256 }
  })
})

it.each(['before', 'after'])('recovers an approved older cut after losing confirmation %s the new witness write', async when => {
  const f = await fixture()
  const recovery = new AgentMuxStorageRecovery(join(f.stateDirectory, 'recovery'), f.runtimeId, [sessionRecoverySource(f.store)])
  cleanup.push(() => recovery.dispose())
  const { generationId, manifestHash } = await recovery.capture()
  await f.store.compareAndSwap(null, session('second'))
  const baseline = await continuity.readSessionWitness(f.storePath)
  await unlink(f.database)
  const operationId = 'chosen', other = 'older-plan'
  for (const id of [operationId, other]) expect((await recovery.restorePreflight({ generationId, manifestHash, operationId: id })).state).toBe('prepared')
  const write = continuity.writeSessionWitness
  vi.spyOn(continuity, 'writeSessionWitness').mockImplementationOnce(async (...args) => {
    if (when === 'after') await write(...args)
    throw Object.assign(Error('controlled original ACK loss'), { code: 'EIO' })
  })
  expect((await recovery.restoreApply(operationId)).state).toBe('unknown')
  const published = await lstat(f.database)
  if (when === 'before') {
    expect(await continuity.readSessionWitness(f.storePath)).toEqual(baseline)
    await expect(inspectSessionRuntimeAddress(f.storePath)).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_UNAVAILABLE' })
  }
  expect((await recovery.restoreApply(operationId)).state).toBe('complete')
  expect((await lstat(f.database)).ino).toBe(published.ino)
  const current = await continuity.readSessionWitness(f.storePath)
  expect(current!.branch).not.toBe(baseline!.branch)
  expect(await f.store.readMetadata('first')).toMatchObject({ run: f.first.run, inputRestoration: { operationId } })
  expect(await f.store.readMetadata('second')).toBeNull()
  await unlink(f.database)
  expect((await recovery.restoreApply(other)).items).toContainEqual(expect.objectContaining({
    memberId: 'database', state: 'unknown', code: 'RECOVERY_TARGET_CHANGED'
  }))
  await expect(lstat(f.database)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await continuity.readSessionWitness(f.storePath)).toEqual(current)
  await copyFile(f.backup.sourcePath, f.database)
  await expect(inspectSessionRuntimeAddress(f.storePath)).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_UNAVAILABLE' })
})

it('refuses an older raw snapshot and requires the prepared operation and original hash to change branches', async () => {
  const f = await fixture()
  await f.store.compareAndSwap(null, session('second'))
  const incumbent = await continuity.readSessionWitness(f.storePath)
  await unlink(f.database)
  const member = {
    id: 'database', kind: 'session-database' as const, target: f.storePath, capturedAt: Date.now(),
    operationId: 'next-owner', file: f.backup.sourcePath, sha256: f.backup.sha256
  }
  await expect(f.store.restoreRecoveryMember(member)).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  const candidate = await f.store.prepareRecoveryRestore({
    sourcePath: member.file, operationId: member.operationId, stagingPath: join(root, 'stage'), expectedIncarnation: incumbent!.incarnation
  })
  if (candidate.state !== 'prepared') throw Error('Missing input-held fixture')
  const prepared = { ...member, file: candidate.file, sha256: (await hashRecoveryFile(candidate.file)).sha256, originalSHA256: member.sha256 }
  for (const invalid of [{ ...prepared, operationId: 'other' }, { ...prepared, originalSHA256: '0'.repeat(64) }])
    await expect(f.store.restoreRecoveryMember(invalid)).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  await expect(lstat(f.database)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await continuity.readSessionWitness(f.storePath)).toEqual(incumbent)
  expect(await f.store.restoreRecoveryMember(prepared)).toBe('restored')
  expect(await f.store.readMetadata('first')).toMatchObject({ inputRestoration: { operationId: member.operationId } })
})

it('does not infer a missing original Runtime from the database incarnation', async () => {
  const f = await fixture()
  const incumbent = await continuity.readSessionWitness(f.storePath)
  const { DatabaseSync } = await import('node:sqlite')
  const copy = new DatabaseSync(f.backup.sourcePath)
  try { copy.exec('DROP TABLE runtime_address') } finally { copy.close() }
  await unlink(f.database)
  await expect(f.store.prepareRecoveryRestore({
    sourcePath: f.backup.sourcePath, operationId: 'unverified-runtime', stagingPath: join(root, 'candidate'),
    expectedIncarnation: incumbent!.incarnation
  })).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  await expect(lstat(f.database)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await continuity.readSessionWitness(f.storePath)).toEqual(incumbent)
})

it.each(['agent-sessions.json', 'agent-sessions.sqlite'])('reconfirms the first witness after losing the publication acknowledgement for %s', async filename => {
  const f = await fixture()
  const stateDirectory = f.stateDirectory, storePath = join(stateDirectory, filename)
  const owner = new AgentMuxStorageRecovery(join(stateDirectory, 'recovery'), f.runtimeId, [sessionRecoverySource(f.store)])
  const { generationId, manifestHash } = await owner.capture()
  await owner.dispose()
  await unlink(f.database)
  await unlink(continuity.sessionWitnessPath(storePath)!)
  const operationId = 'first-handoff'
  const open = () => startAgentMuxStorageRecovery({ stateDirectory, storePath, socketPath: join(root, 'offline.sock') })
  const first = await open()
  try {
    expect((await first.recovery.restorePreflight({ generationId, manifestHash, operationId })).state).toBe('prepared')
    vi.spyOn(continuity, 'writeSessionWitness').mockRejectedValueOnce(Error('controlled first ACK loss'))
    expect((await first.recovery.restoreApply(operationId)).state).toBe('unknown')
    expect(await continuity.readSessionWitness(storePath)).toBeNull()
    await expect(inspectSessionRuntimeAddress(storePath)).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_UNAVAILABLE' })
  } finally { await first.stop() }
  const next = await open()
  cleanup.push(() => next.stop())
  expect((await next.recovery.restoreApply(operationId)).state).toBe('complete')
  expect(await continuity.readSessionWitness(storePath)).toMatchObject({ runtimeId: f.runtimeId })
  expect(await f.store.readMetadata('first')).toMatchObject({ run: f.first.run, inputRestoration: { operationId } })
})

it('does not let another profile and its matching manifests select the offline recovery owner', async () => {
  const f = await fixture(), other = await fixture('other')
  const owner = new AgentMuxStorageRecovery(join(other.stateDirectory, 'recovery'), other.runtimeId, [sessionRecoverySource(other.store)])
  try { await owner.capture() } finally { await owner.dispose() }
  await rename(f.stateDirectory, join(root, 'lost'))
  await rename(other.stateDirectory, f.stateDirectory)
  const open = async () => {
    const recovered = await openAgentMuxStorageRecovery({ stateDirectory: f.stateDirectory, storePath: f.storePath })
    await recovered.close()
  }
  await expect(open()).rejects.toMatchObject({ code: 'IDENTITY_SOURCE_UNCONFIRMED' })
  expect((await continuity.readSessionWitness(f.storePath))?.runtimeId).toBe(f.runtimeId)
})

it('keeps original manifest inspection available when only the independent witness cannot be read', async () => {
  const f = await fixture()
  const owner = new AgentMuxStorageRecovery(join(f.stateDirectory, 'recovery'), f.runtimeId, [sessionRecoverySource(f.store)])
  const { generationId, manifestHash } = await owner.capture()
  await owner.dispose()
  vi.spyOn(continuity, 'readSessionWitness').mockRejectedValue(Error('controlled independent witness I/O failure'))
  const recovered = await openAgentMuxStorageRecovery({ stateDirectory: f.stateDirectory, storePath: f.storePath })
  cleanup.push(() => recovered.close())
  expect((await recovered.recovery.readManifest(generationId)).hash).toBe(manifestHash)
})

it('uses the surviving offline manifest to reject an imported database from another Runtime before first enrollment', async () => {
  const f = await fixture(), other = await fixture('other')
  const owner = new AgentMuxStorageRecovery(join(f.stateDirectory, 'recovery'), f.runtimeId, [sessionRecoverySource(f.store)])
  try { await owner.capture() } finally { await owner.dispose() }
  const lost = join(root, 'lost')
  await rename(f.stateDirectory, lost)
  await mkdir(f.stateDirectory)
  await rename(join(lost, 'recovery'), join(f.stateDirectory, 'recovery'))
  await unlink(continuity.sessionWitnessPath(f.storePath)!)
  const { recovery, close } = await openAgentMuxStorageRecovery({ stateDirectory: f.stateDirectory, storePath: f.storePath })
  cleanup.push(() => close())
  const restore = async (backup: typeof f.backup, operationId: string) => {
    const { generationId, manifestHash } = await recovery.importSessionBackup(backup)
    await recovery.restorePreflight({ generationId, manifestHash, operationId })
    const { state } = await recovery.restoreApply(operationId)
    return { state, runtimeId: (await inspectSessionRuntimeAddress(f.storePath))?.runtimeId }
  }
  await expect(restore(other.backup, 'foreign')).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  await expect(lstat(f.database)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await continuity.readSessionWitness(f.storePath)).toBeNull()
  await expect(restore(f.backup, 'original')).resolves.toMatchObject({ state: 'complete', runtimeId: f.runtimeId })
})
