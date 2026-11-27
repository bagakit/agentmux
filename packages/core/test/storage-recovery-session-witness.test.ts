import { afterEach, expect, it, vi } from 'vitest'
import { lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxFileAgentSessionStore, normalizeStoredAgentSession } from '../src/agent-session-store.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxStorageRecovery, snapshotRecoveryFile, type RecoverySource } from '../src/storage-recovery.js'
import { sessionRecoverySource } from '../src/storage-recovery-sources.js'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function fixture(mode: 'match' | 'tie' | 'older' | 'rebound' | 'unavailable') {
  const root = await mkdtemp(join(tmpdir(), 'amx-session-witness-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
  const sessionOwner = sessionRecoverySource(store)
  const nativeFile = join(root, 'native-transcript.jsonl')
  let phase: 'complete' | 'old-provider-cut' | 'session-witness' | 'busy' = 'complete'
  const sessions: RecoverySource = { ...sessionOwner, async capture(directory) {
    if (phase === 'busy' || phase === 'session-witness' && mode === 'older') {
      return { revision: 'unavailable', members: [], gaps: [{ sourceId: 'core.sessions', code: 'RECOVERY_SQLITE_STALLED' }] }
    }
    return await sessionOwner.capture(directory)
  } }
  const confirm = vi.spyOn(sessions, 'confirmProviderCoverage')
  const native: RecoverySource = { id: 'provider.native', async capture(output) {
    if (phase === 'session-witness' || phase === 'busy') {
      return { revision: phase, members: [], gaps: [{ sourceId: 'provider.native', code: 'RECOVERY_NATIVE_LOCATOR_UNAVAILABLE' }] }
    }
    const id = phase === 'complete' ? 'original' : 'wanted', file = join(output, 'native')
    await snapshotRecoveryFile(nativeFile, file)
    return { revision: phase, members: [{ id: JSON.stringify([id, 'native-transcript.jsonl']), target: nativeFile, file, kind: 'file', capturedAt: Date.now() }],
      gaps: phase === 'complete' ? [] : [{ sourceId: 'provider.native', memberId: 'original', code: 'RECOVERY_NATIVE_LOCATOR_UNAVAILABLE' }] }
  } }
  const owner = new AgentMuxStorageRecovery(join(root, 'recovery'), 'original-runtime', [sessions, native], 5)
  cleanups.push(() => owner.dispose())

  for (const id of ['original', 'wanted']) {
    await store.compareAndSwap(null, normalizeStoredAgentSession({ kind: 'agent', agentSessionId: id, providerId: 'grok', executorId: 'grok',
      hostId: 'local', workspacePath: root, run: { runId: 'run-' + id }, retiredRuns: [], createdAt: 1, updatedAt: 1,
      hookBindingId: 'binding-' + id, hookToken: 'token-' + id,
      nativeHandle: { kind: 'provider', providerId: 'grok', sessionId: 'native-' + id, transcriptPath: nativeFile } }))
  }
  const capture = async (createdAt: number) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(createdAt)
    try { return await owner.capture() }
    finally { clock.mockRestore() }
  }
  const start = Date.now()
  await writeFile(nativeFile, 'Complete native cohort\n', { mode: 0o600 })
  const complete = await capture(start)
  phase = 'old-provider-cut'
  const first = (await store.readMetadata('wanted'))!
  const original = { ...first, updatedAt: 2 }
  await store.compareAndSwap(first, original)
  await writeFile(nativeFile, 'Wanted native cohort\n', { mode: 0o600 })
  const old = await capture(start + 1)
  const oldManifest = (await owner.readManifest(old.generationId)).manifest
  const oldDatabase = oldManifest.sources.find(source => source.id === 'core.sessions')!.members.find(member => member.id === 'database')!
  phase = 'session-witness'
  const next = { ...original, updatedAt: 3,
    ...(mode === 'rebound' && original.nativeHandle?.kind === 'provider' ? { nativeHandle: { ...original.nativeHandle, sessionId: 'another-native' } } : {}) }
  await store.compareAndSwap(original, next)
  const witness = await capture(start + (mode === 'tie' ? 1 : 2))
  // With a different witness, even matching live and original bindings are insufficient.
  if (mode === 'rebound') await store.compareAndSwap(next, { ...original, updatedAt: 4 })
  phase = 'busy'
  await capture(start + 3)
  const latest = await capture(start + 4)
  expect(latest.gaps).toContainEqual({ sourceId: 'core.sessions', code: 'RECOVERY_SQLITE_STALLED' })
  if (mode === 'unavailable') await rename(store.path, store.path + '.unavailable')
  confirm.mockClear()
  return { root, owner, confirm, complete, old, oldDatabase, oldManifest, witness }
}

it('uses the independently retained newer Session coverage witness through Unix retention preview and apply', async () => {
  const f = await fixture('match'), path = join(f.root, 'recovery.sock')
  const server = new AgentMuxControlServer({ socketPath: path, storageRecovery: f.owner })
  await server.start(); cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path } })
  cleanups.push(() => rpc.dispose())

  const { plan } = await rpc.call('storage.retention.preview', { ordinaryGenerations: 2 })
  const witness = (await f.owner.readManifest(f.witness.generationId)).manifest.sources.find(s => s.id === 'core.sessions')!.members.find(m => m.id === 'database')!
  expect(f.confirm).toHaveBeenCalledExactlyOnceWith(f.owner.blobPath(f.oldDatabase.sha256), f.owner.blobPath(witness.sha256), ['wanted'])
  expect(plan.extraRetainedGenerations).toContainEqual(expect.objectContaining({ generationId: f.witness.generationId, reasons: expect.arrayContaining(['source-coverage']) }))
  expect(plan.removeGenerations).toContainEqual(expect.objectContaining({ generationId: f.old.generationId }))
  expect(plan.reclaimableBytes).toBeGreaterThanOrEqual(f.oldDatabase.bytes)
  await expect(lstat(f.owner.blobPath(f.oldDatabase.sha256))).resolves.toMatchObject({ size: f.oldDatabase.bytes })

  const { receipt } = await rpc.call('storage.retention.apply', { ordinaryGenerations: 2, planHash: plan.planHash })
  expect(receipt.removedGenerationIds).toContain(f.old.generationId)
  await expect(lstat(f.owner.blobPath(f.oldDatabase.sha256))).rejects.toMatchObject({ code: 'ENOENT' })
  const listed = (await rpc.call('storage.backup.list', {})).generations
  const supplement = listed.find(cut => cut.gaps.some(gap => gap.code === 'RECOVERY_RETAINED_PARTIAL_COVERAGE'))!
  expect(supplement).toBeDefined()
  const { manifest } = await f.owner.readManifest(supplement.generationId, true)
  expect(manifest.retainedProviderCoverage).toEqual({ generationId: f.old.generationId, manifestHash: f.old.manifestHash })
  expect(manifest.sources).toEqual(f.oldManifest.sources.filter(source => source.id === 'provider.native'))
  expect(await readFile(f.owner.blobPath(manifest.sources[0]!.members[0]!.sha256), 'utf8')).toBe('Wanted native cohort\n')
  await expect(f.owner.inspect(f.witness.generationId)).resolves.toMatchObject({ manifestHash: f.witness.manifestHash })
  await expect(f.owner.inspect(f.complete.generationId)).resolves.toMatchObject({ manifestHash: f.complete.manifestHash })
})

it.each(['tie', 'older', 'rebound', 'unavailable'] as const)('retains the original when the Session coverage witness is %s', async mode => {
  const f = await fixture(mode)
  const plan = await f.owner.retentionPreview({ ordinaryGenerations: 2 })
  expect(plan.extraRetainedGenerations).toContainEqual(expect.objectContaining({ generationId: f.old.generationId }))
  expect(plan.removeGenerations.find(cut => cut.generationId === f.old.generationId)).toBeUndefined()
  expect(f.confirm).toHaveBeenCalledTimes(mode === 'rebound' || mode === 'unavailable' ? 1 : 0)
  await expect(lstat(f.owner.blobPath(f.oldDatabase.sha256))).resolves.toMatchObject({ size: f.oldDatabase.bytes })
})
