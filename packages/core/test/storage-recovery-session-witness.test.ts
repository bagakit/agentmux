import { afterEach, expect, it, vi } from 'vitest'
import { lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxFileAgentSessionStore, normalizeStoredAgentSession } from '../src/agent-session-store.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxStorageRecovery, restoreMissingRecoveryFile, snapshotRecoveryFile, type RecoveryManifest, type RecoverySource } from '../src/storage-recovery.js'
import { planRecoveryCoverage } from '../src/storage-recovery-coverage.js'
import { recoveryDigest, type RecoveryGap, type RecoveryMember } from '../src/storage-snapshot.js'
import { sessionRecoverySource } from '../src/storage-recovery-sources.js'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const changed = { sourceId: 'core.sessions', code: 'RECOVERY_SOURCE_CHANGED' }

async function fixture(mode: 'match' | 'tie' | 'older' | 'rebound' | 'previousNativeHandle' | 'unavailable' | 'missing-covered',
  oldGaps: RecoveryGap[] = [], witnessGaps: RecoveryGap[] = []) {
  const root = await mkdtemp(join(tmpdir(), 'amx-session-witness-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
  const sessionOwner = sessionRecoverySource(store)
  const transcript = (id: string) => join(root, id + '.jsonl')
  const summary = join(root, 'wanted-summary.json')
  let phase: 'complete' | 'old-provider-cut' | 'session-witness' | 'busy' = 'complete'
  const confirm = vi.fn(sessionOwner.confirmProviderCoverage!)
  const sessions: RecoverySource = { ...sessionOwner, confirmProviderCoverage: confirm, async capture(directory) {
    if (phase === 'busy' || phase === 'session-witness' && mode === 'older') {
      return { revision: 'unavailable', members: [], gaps: [{ sourceId: 'core.sessions', code: 'RECOVERY_SQLITE_STALLED' }] }
    }
    const cut = await sessionOwner.capture(directory)
    if (phase === 'old-provider-cut') cut.gaps.push(...oldGaps)
    if (phase === 'session-witness') cut.gaps.push(...witnessGaps)
    return cut
  } }
  const native: RecoverySource = {
    id: 'provider.native',
    restoreMissing: member => restoreMissingRecoveryFile(member.file, member.target, member.sha256),
    async capture(output) {
      const snapshot = async (id: string, name = 'updates.jsonl', target = transcript(id)) => {
        const file = join(output, id + '-' + name)
        await snapshotRecoveryFile(target, file)
        return { id: JSON.stringify([id, name]), target, file, kind: 'file' as const, capturedAt: Date.now() }
      }
      if (phase === 'complete') return { revision: phase, members: [await snapshot('original')], gaps: [] }
      if (phase === 'busy') return { revision: phase,
        members: mode === 'match' ? [await snapshot('wanted', 'summary.json', summary)] : [],
        gaps: [{ sourceId: 'provider.native', code: 'RECOVERY_NATIVE_LOCATOR_UNAVAILABLE' }] }
      const members = [await snapshot('wanted'), await snapshot('covered')]
      if (phase === 'old-provider-cut') members.push(await snapshot('wanted', 'summary.json', summary))
      return { revision: phase, members, gaps: [{ sourceId: 'provider.native', memberId: 'original', code: 'RECOVERY_NATIVE_LOCATOR_UNAVAILABLE' }] }
    }
  }
  const owner = new AgentMuxStorageRecovery(join(root, 'recovery'), 'original-runtime', [sessions, native], 5)
  cleanups.push(() => owner.dispose())

  for (const id of ['original', 'wanted', 'covered']) {
    if (id === 'covered' && mode === 'missing-covered') continue
    await store.compareAndSwap(null, normalizeStoredAgentSession({ kind: 'agent', agentSessionId: id, providerId: 'grok', executorId: 'grok',
      hostId: 'local', workspacePath: root, run: { runId: 'run-' + id }, retiredRuns: [], createdAt: 1, updatedAt: 1,
      hookBindingId: 'binding-' + id, hookToken: 'token-' + id,
      nativeHandle: { kind: 'provider', providerId: 'grok', sessionId: 'native-' + id, transcriptPath: transcript(id) } }))
  }
  const capture = async (createdAt: number) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(createdAt)
    try { return await owner.capture() }
    finally { clock.mockRestore() }
  }
  const start = Date.now()
  await writeFile(transcript('original'), 'Complete native cohort\n', { mode: 0o600 })
  const complete = await capture(start)
  phase = 'old-provider-cut'
  const first = (await store.readMetadata('wanted'))!
  const confirmation = (previous: string, observedAt: number) => {
    const nativeHandle = first.nativeHandle
    if (mode !== 'previousNativeHandle' || nativeHandle?.kind !== 'provider') return {}
    return { nativeConfirmation: { operationId: 'confirmed-' + previous, run: first.run, nativeHandle,
      previousNativeHandle: { ...nativeHandle, sessionId: previous, transcriptPath: transcript(previous) },
      observedAt, candidateObservedAt: observedAt - 1 } }
  }
  const original = { ...first, updatedAt: 2, ...confirmation('previous-original', 2) }
  await store.compareAndSwap(first, original)
  await writeFile(transcript('wanted'), 'Wanted native cohort\n', { mode: 0o600 })
  await writeFile(summary, 'Original summary\n', { mode: 0o600 })
  await writeFile(transcript('covered'), 'Superseded transcript\n', { mode: 0o600 })
  const old = await capture(start + 1)
  const oldManifest = (await owner.readManifest(old.generationId)).manifest
  const oldDatabase = oldManifest.sources.find(source => source.id === 'core.sessions')!.members.find(member => member.id === 'database')!
  phase = 'session-witness'
  const next = { ...original, updatedAt: 3, ...confirmation('previous-witness', 3),
    ...(mode === 'rebound' && original.nativeHandle?.kind === 'provider' ? { nativeHandle: { ...original.nativeHandle, sessionId: 'another-native' } } : {}) }
  await store.compareAndSwap(original, next)
  await rm(summary)
  await writeFile(transcript('wanted'), 'Updated transcript without summary\n')
  await writeFile(transcript('covered'), 'Current transcript\n')
  const witness = await capture(start + (mode === 'tie' ? 1 : 2))
  // With a different witness, even matching live and original bindings are insufficient.
  if (mode === 'rebound' || mode === 'previousNativeHandle') await store.compareAndSwap(next, { ...original, updatedAt: 4 })
  phase = 'busy'
  // Separate newer cuts contain each filename, but neither has the original Session's pair.
  if (mode === 'match') {
    await rm(transcript('wanted'))
    await writeFile(summary, 'Updated summary without transcript\n', { mode: 0o600 })
  }
  await capture(start + 3)
  const latest = await capture(start + 4)
  expect(latest.gaps).toContainEqual({ sourceId: 'core.sessions', code: 'RECOVERY_SQLITE_STALLED' })
  if (mode === 'unavailable') await rename(store.path, store.path + '.unavailable')
  confirm.mockClear()
  const provider = oldManifest.sources.find(source => source.id === 'provider.native')!
  const covered = provider.members.find(member => member.target === transcript('covered'))!
  return { root, owner, confirm, complete, old, oldDatabase, provider, covered, witness }
}

async function connectRecovery(f: Awaited<ReturnType<typeof fixture>>) {
  const path = join(f.root, 'recovery.sock')
  const server = new AgentMuxControlServer({ socketPath: path, storageRecovery: f.owner })
  await server.start(); cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path } })
  cleanups.push(() => rpc.dispose())
  return rpc
}

it.each([false, true])('uses the independently retained newer Session coverage witness through Unix retention preview and apply (old source changed = %s)', async racing => {
  const f = await fixture('match', racing ? [changed] : [])
  const rpc = await connectRecovery(f)
  if (racing) expect(f.old.gaps).toContainEqual(changed)
  const { plan } = await rpc.call('storage.retention.preview', { ordinaryGenerations: 2 })
  const witness = (await f.owner.readManifest(f.witness.generationId)).manifest.sources.find(s => s.id === 'core.sessions')!.members.find(m => m.id === 'database')!
  expect(f.confirm).toHaveBeenCalledExactlyOnceWith(f.owner.blobPath(f.oldDatabase.sha256), f.owner.blobPath(witness.sha256), ['wanted', 'covered'])
  expect(plan.extraRetainedGenerations).toContainEqual(expect.objectContaining({ generationId: f.witness.generationId, reasons: expect.arrayContaining(['source-coverage']) }))
  expect(plan.removeGenerations).toContainEqual(expect.objectContaining({ generationId: f.old.generationId }))
  expect(plan.reclaimableBytes).toBeGreaterThanOrEqual(f.oldDatabase.bytes + f.covered.bytes)
  await expect(lstat(f.owner.blobPath(f.oldDatabase.sha256))).resolves.toMatchObject({ size: f.oldDatabase.bytes })

  const { receipt } = await rpc.call('storage.retention.apply', { ordinaryGenerations: 2, planHash: plan.planHash })
  expect(receipt.removedGenerationIds).toContain(f.old.generationId)
  await expect(lstat(f.owner.blobPath(f.oldDatabase.sha256))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(receipt.reclaimedBytes).toBe(plan.reclaimableBytes)
  await expect(lstat(f.owner.blobPath(f.covered.sha256))).rejects.toMatchObject({ code: 'ENOENT' })
  const listed = (await rpc.call('storage.backup.list', {})).generations
  const supplement = listed.find(cut => cut.gaps.some(gap => gap.code === 'RECOVERY_RETAINED_PARTIAL_COVERAGE'))!
  expect(supplement).toBeDefined()
  const { manifest } = await f.owner.readManifest(supplement.generationId, true)
  expect(manifest.gaps).toEqual(expect.arrayContaining(f.old.gaps))
  expect(manifest.retainedProviderCoverage).toEqual({ generationId: f.old.generationId, manifestHash: f.old.manifestHash })
  const wanted = f.provider.members.filter(member => member !== f.covered)
  expect(manifest.sources).toEqual([{ ...f.provider, members: wanted }])
  const operationId = 'restore-wanted'
  for (const member of wanted) await rm(member.target, { force: true })
  await rpc.call('storage.restore.preflight', { operationId, generationId: supplement.generationId, manifestHash: supplement.manifestHash,
    selectors: wanted.map(member => ({ sourceId: f.provider.id, memberId: member.id })) })
  const { operation } = await rpc.call('storage.restore.apply', { operationId })
  expect(operation.state).toBe('complete')
  expect(await Promise.all(wanted.map(member => readFile(member.target, 'utf8')))).toEqual(['Wanted native cohort\n', 'Original summary\n'])
  expect(await readFile(f.covered.target, 'utf8')).toBe('Current transcript\n')
  await expect(f.owner.inspect(f.witness.generationId)).resolves.toMatchObject({ manifestHash: f.witness.manifestHash })
  await expect(f.owner.inspect(f.complete.generationId)).resolves.toMatchObject({ manifestHash: f.complete.manifestHash })
})

it.each([
  { reason: 'changed witness', old: [changed], witness: [changed] },
  { reason: 'pending cut', old: [changed, { ...changed, code: 'RECOVERY_CAPTURE_PENDING' }] },
  { reason: 'another failure', old: [changed, { ...changed, code: 'RECOVERY_SQLITE_STALLED' }] },
  { reason: 'member failure', old: [{ ...changed, memberId: 'database' }] },
  { reason: 'rebound', old: [changed] },
  { reason: 'previousNativeHandle', old: [changed] }
])('keeps the racing Session cut through Unix retention for $reason', async ({ reason, old, witness }) => {
  const mode = reason === 'rebound' || reason === 'previousNativeHandle' ? reason : 'match'
  const f = await fixture(mode, old, witness)
  const rpc = await connectRecovery(f)
  // Retain the witness independently, even when its own Session source is incomplete.
  const { plan } = await rpc.call('storage.retention.preview', { ordinaryGenerations: 3 })
  expect(plan.extraRetainedGenerations).toContainEqual(expect.objectContaining({ generationId: f.old.generationId }))
  expect(f.confirm).toHaveBeenCalledTimes(mode === 'match' ? 0 : 1)
  await rpc.call('storage.retention.apply', { ordinaryGenerations: 3, planHash: plan.planHash })
  await expect(f.owner.inspect(f.old.generationId)).resolves.toMatchObject({ manifestHash: f.old.manifestHash })
})

it.each(['tie', 'older', 'rebound', 'unavailable', 'missing-covered'] as const)('retains the original when the Session coverage witness is %s', async mode => {
  const f = await fixture(mode)
  const plan = await f.owner.retentionPreview({ ordinaryGenerations: 2 })
  expect(plan.extraRetainedGenerations).toContainEqual(expect.objectContaining({ generationId: f.old.generationId }))
  expect(plan.removeGenerations.find(cut => cut.generationId === f.old.generationId)).toBeUndefined()
  expect(f.confirm).toHaveBeenCalledTimes(mode === 'tie' || mode === 'older' ? 0 : 1)
  await expect(lstat(f.owner.blobPath(f.oldDatabase.sha256))).resolves.toMatchObject({ size: f.oldDatabase.bytes })
})

it('keeps the entire original point when a restore pins the superseded Session file', async () => {
  const f = await fixture('match'), operationId = 'restore-pinned-transcript'
  await rm(f.covered.target)
  await expect(f.owner.restorePreflight({ operationId, generationId: f.old.generationId, manifestHash: f.old.manifestHash,
    selectors: [{ sourceId: f.provider.id, memberId: f.covered.id }] })).resolves.toMatchObject({ state: 'prepared' })
  const plan = await f.owner.retentionPreview({ ordinaryGenerations: 2 })
  expect(plan.extraRetainedGenerations).toContainEqual(expect.objectContaining({ generationId: f.old.generationId,
    reasons: expect.arrayContaining(['restore-operation']) }))
  await f.owner.retentionApply(plan)
  await expect(f.owner.inspect(f.old.generationId)).resolves.toMatchObject({ manifestHash: f.old.manifestHash })
  await expect(f.owner.restoreApply(operationId)).resolves.toMatchObject({ state: 'complete' })
  expect(await readFile(f.covered.target, 'utf8')).toBe('Superseded transcript\n')
})

function coverageCuts() {
  const file = (session: string): RecoveryMember => ({
    id: JSON.stringify([session, 'transcript']), target: session, kind: 'file', capturedAt: 1, sha256: recoveryDigest(session), bytes: 32
  })
  const entry = (manifest: RecoveryManifest) => ({ manifest, hash: recoveryDigest(JSON.stringify(manifest) + '\n') })
  const cut = (at: number, members: RecoveryMember[]) => entry({
    generationId: 'generation-' + at, createdAt: at, schema: 'agentmux.recovery-generation.v1', namespace: 'original',
    sources: [
      { id: 'core.sessions', revision: 'sessions', capturedAt: at, members: [{ ...file('sessions'), kind: 'session-database', id: 'database' }] },
      { id: 'provider.native', revision: 'native', capturedAt: at, members }
    ],
    gaps: [{ sourceId: 'provider.native', code: 'RECOVERY_NATIVE_LOCATOR_UNAVAILABLE' }]
  })
  return { file, entry, cut }
}

it('preserves the whole Provider group when the same file ID moves from A to B and back to A', async () => {
  const { file, cut } = coverageCuts()
  const group = (target: string, version: string) => [
    { ...file('wanted'), target, sha256: recoveryDigest(version) },
    { ...file('wanted'), id: JSON.stringify(['wanted', 'summary']), target: '/summary', sha256: recoveryDigest('summary-' + version) }
  ]
  const first = cut(1, group('/A', 'old'))
  const moved = group('/B', 'moved')
  const middle = cut(2, moved)
  const current = cut(3, group('/A', 'new'))
  const retained = new Set([current.manifest.generationId])
  const { publications } = await planRecoveryCoverage([current, middle, first], retained, async () => true)
  expect([...retained]).toEqual([current.manifest.generationId])
  expect(publications.map(point => point.sources[0]!.members)).toEqual([moved])
})

it.for([16, 1024])('retains only two needed cohorts among %i covered peers and retries the original publication', async (peers, { task }) => {
  const { file, entry, cut } = coverageCuts()
  const others = Array.from({ length: peers }, (_, i) => file('covered-' + i))
  const wanted = [file('first'), file('second')]
  const original = cut(1, [...wanted, ...others])
  const current = cut(2, others.map(member => ({ ...member, sha256: recoveryDigest('new-' + member.id) })))
  const plan = async (entries: ReturnType<typeof entry>[]) => {
    const retained = new Set([current.manifest.generationId])
    const result = await planRecoveryCoverage(entries, retained, async () => true)
    expect(retained.has(original.manifest.generationId)).toBe(false)
    return result
  }
  const { publications } = await plan([current, original])
  expect(publications).toHaveLength(1)
  const [published] = publications
  const retained = published!.sources[0]!.members
  expect(retained).toEqual(wanted)
  // Publication reached disk, but its acknowledgement was lost. The second Session now has a newer copy.
  const retry = await plan([cut(3, [wanted[1]!]), current, original, entry(published!)])
  expect(retry.publications).toEqual(publications)
  const objects = new Map(retained.map(file => [file.sha256, file.bytes]))
  const retainedBytes = [...objects.values()].reduce((total, bytes) => total + bytes, 0)
  expect(retainedBytes).toBe(wanted.reduce((total, file) => total + file.bytes, 0))
  Object.assign(task.meta, { benchmark: { ['covered-' + peers]: {
    coveredSessions: peers, retainedFiles: retained.length, retainedBytes
  } } })
})
