import { afterEach, expect, it, vi } from 'vitest'
import { appendFile, copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AgentMuxFileAgentSessionStore, normalizeStoredAgentSession } from '../src/agent-session-store.js'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxStorageRecovery, restoreMissingRecoveryFile, snapshotRecoveryFile, type RecoveryManifest, type RecoverySource } from '../src/storage-recovery.js'
import { planRecoveryCoverage } from '../src/storage-recovery-coverage.js'
import { recoveryDigest, type RecoveryGap, type RecoveryMember } from '../src/storage-snapshot.js'
import { sessionRecoverySource } from '../src/storage-recovery-sources.js'
import { grokChunk, grokDone, grokUser } from './fixtures/grok-updates.js'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllEnvs()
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

async function connectRecovery(f: { root: string; owner: AgentMuxStorageRecovery }) {
  const path = join(f.root, 'recovery.sock')
  const server = new AgentMuxControlServer({ socketPath: path, storageRecovery: f.owner })
  await server.start(); cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path } })
  cleanups.push(() => rpc.dispose())
  return rpc
}

it.each(['match', 'default', 'missing-proof', 'original', 'witness', 'live', 'between-sources', 'newer-native',
  'late-peer', 'covered-live', 'covered-between-sources'] as const)(
  'checks the original native bindings through Unix retention with a missing or mismatched Session database (%s)', async mode => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-cut-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'state'))
    vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.ndjson'))
    const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
    const client = new AgentMuxClient({ store, controlSocketPath: join(root, 'client.sock') })
    cleanups.push(() => client.dispose())
    const native = client.storageRecoverySources().find(source => source.id === 'provider.native')!
    const withoutProof: RecoverySource = { id: native.id, async capture(output) {
      const { revision, members, gaps } = await native.capture(output)
      return { revision, members, gaps }
    } }
    const open = (provider = native) => {
      const owner = new AgentMuxStorageRecovery(join(root, 'recovery'), 'original-runtime', [sessionRecoverySource(store), provider], mode === 'default' ? undefined : 2)
      cleanups.push(() => owner.dispose())
      return owner
    }
    const add = async (id: string) => {
      const directory = join(root, id), sessionId = 'native-' + id, transcriptPath = join(directory, 'updates.jsonl')
      const nativeHandle = { kind: 'provider' as const, providerId: 'grok' as const, sessionId, transcriptPath }
      const session = normalizeStoredAgentSession({ kind: 'agent', agentSessionId: id, providerId: 'grok', executorId: 'grok',
        hostId: 'local', workspacePath: root, run: { runId: 'run-' + id }, retiredRuns: [], createdAt: 1, updatedAt: 1,
        hookBindingId: 'binding-' + id, hookToken: 'token-' + id, nativeHandle })
      if (id !== 'peer' || mode !== 'late-peer') await store.compareAndSwap(null, session)
      if (id !== 'absent') {
        await mkdir(directory, { mode: 0o700 })
        const rows = [grokUser(sessionId, id + ' question'), grokChunk(sessionId, id + ' answer'), grokDone(sessionId)]
        await writeFile(transcriptPath, rows.map(row => JSON.stringify(row)).join('\n') + '\n', { mode: 0o600 })
        await writeFile(join(directory, 'summary.json'), JSON.stringify({ info: { id: sessionId, cwd: root } }), { mode: 0o600 })
      }
      return { directory, session, nativeHandle }
    }
    await add('absent') // An independent permanent gap makes this a member-only cut.
    const wanted = await add('wanted'), peer = await add('peer')
    // Change only the previous binding. All file IDs and targets stay identical.
    const target = ['original', 'witness', 'live', 'between-sources'].includes(mode) ? wanted : peer
    let current = target.session
    const changeBinding = async (rebound: boolean) => {
      const updatedAt = current.updatedAt + 1
      const next = { ...target.session, updatedAt, ...(rebound && { nativeConfirmation: {
        operationId: 'confirmed-' + updatedAt, run: target.session.run, nativeHandle: target.nativeHandle,
        previousNativeHandle: { ...target.nativeHandle, sessionId: 'previous-native' },
        observedAt: updatedAt, candidateObservedAt: updatedAt - 1 } }) }
      await store.compareAndSwap(current, next)
      current = next
    }
    const betweenSources: RecoverySource = { id: native.id, async capture(output) {
      // The database cuts and the live binding agree, but the native capture saw another binding.
      await changeBinding(true)
      try { return await native.capture(output) }
      finally { await changeBinding(false) }
    } }
    // A new Session can commit between the database snapshot and Provider capture.
    const latePeer: RecoverySource = { id: native.id, async capture(output) {
      await store.compareAndSwap(null, peer.session)
      return native.capture(output)
    } }
    const racing = mode === 'between-sources' || mode === 'covered-between-sources'
    const first = open(racing ? betweenSources : mode === 'late-peer' ? latePeer : mode === 'missing-proof' ? withoutProof : native)
    const code = mode === 'default' ? 'RECOVERY_SQLITE_STALLED' : 'RECOVERY_SPACE_UNAVAILABLE'
    if (!racing && mode !== 'late-peer')
      vi.spyOn(store, 'captureRecovery').mockRejectedValueOnce(Object.assign(new Error('fixture low headroom'), { code }))
    const old = await first.capture()
    expect(old.gaps).toContainEqual(expect.objectContaining({ sourceId: native.id, memberId: 'absent' }))
    const sources = (await first.readManifest(old.generationId)).manifest.sources
    const oldDatabase = sources.find(source => source.id === 'core.sessions')?.members.find(member => member.id === 'database')
    if (racing || mode === 'late-peer') {
      expect(old.gaps.some(gap => gap.sourceId === 'core.sessions')).toBe(false)
      expect(oldDatabase).toBeDefined()
      if (mode === 'late-peer') {
        const db = new DatabaseSync(first.blobPath(oldDatabase!.sha256), { readOnly: true })
        try { expect(db.prepare('SELECT id FROM sessions WHERE id=?').get('peer')).toBeUndefined() }
        finally { db.close() }
      }
    } else {
      expect(old.gaps).toContainEqual({ sourceId: 'core.sessions', code })
      expect(sources.map(source => source.id)).toEqual([native.id])
    }
    const original = sources.find(source => source.id === native.id)!
    expect(original.members).toHaveLength(4)
    const remaining = original.members.filter(member => member.target.startsWith(wanted.directory + '/'))
    expect(remaining).toHaveLength(2)
    const replaced = original.members.find(member => member.target === peer.nativeHandle.transcriptPath)!
    await first.dispose()
    await rename(wanted.directory, wanted.directory + '-absent')
    await appendFile(replaced.target, JSON.stringify(grokUser(peer.nativeHandle.sessionId, 'later', 'prompt-2')) + '\n')

    if (mode === 'original' || mode === 'witness') await changeBinding(true)
    const owner = open(racing || mode === 'newer-native' ? betweenSources : native)
    const witness = await owner.capture()
    const newer = (await owner.readManifest(witness.generationId)).manifest
    expect(newer.sources.find(source => source.id === 'core.sessions')?.members).toContainEqual(expect.objectContaining({ id: 'database' }))
    const newerNative = newer.sources.find(source => source.id === native.id)!
    expect(newerNative.members.map(member => member.target))
      .toEqual(original.members.filter(member => member.target.startsWith(peer.directory + '/')).map(member => member.target))
    if (mode === 'newer-native') expect(newerNative.bindingDigests?.peer).not.toBe(original.bindingDigests?.peer)
    expect(witness.gaps.some(gap => gap.sourceId === 'core.sessions')).toBe(false)
    expect(witness.gaps).toContainEqual(expect.objectContaining({ sourceId: native.id, memberId: 'wanted' }))
    if (mode === 'default') {
      // The first newer cut already releases the covered peer, keeping only the missing cohort.
      await expect(owner.retentionInspect()).resolves.toMatchObject({ ordinaryGenerations: 1, configuration: 'default' })
      await expect(owner.inspect(old.generationId)).rejects.toMatchObject({ code: 'ENOENT' })
      const points = await owner.list()
      expect(points).toHaveLength(2)
      const extra = points.find(point => point.generationId !== witness.generationId)!
      const { manifest } = await owner.readManifest(extra.generationId, true)
      expect(manifest.sources).toHaveLength(1)
      expect(manifest.sources[0]!.members).toEqual(remaining)
      expect(manifest.gaps).toEqual(expect.arrayContaining(old.gaps))
      await expect(lstat(owner.blobPath(replaced.sha256))).rejects.toMatchObject({ code: 'ENOENT' })
      return
    }
    if (mode === 'witness') await changeBinding(false)
    const rpc = await connectRecovery({ root, owner }), policy = { ordinaryGenerations: 1 }
    let { plan } = await rpc.call('storage.retention.preview', policy)
    if (mode === 'covered-live') await changeBinding(true)
    if (mode === 'live') {
      expect(plan.removeGenerations.map(point => point.generationId)).toEqual([old.generationId])
      await changeBinding(true)
      await expect(rpc.call('storage.retention.apply', { ...policy, planHash: plan.planHash }))
        .rejects.toMatchObject({ code: 'RECOVERY_RETENTION_PLAN_STALE' })
      plan = (await rpc.call('storage.retention.preview', policy)).plan
    }
    await expect(owner.inspect(old.generationId)).resolves.toMatchObject({ manifestHash: old.manifestHash })
    const { receipt } = await rpc.call('storage.retention.apply', { ...policy, planHash: plan.planHash })
    await expect(owner.inspect(witness.generationId)).resolves.toMatchObject({ manifestHash: witness.manifestHash })
    if (!['match', 'late-peer', 'covered-live', 'covered-between-sources'].includes(mode)) {
      expect(receipt.removedGenerationIds).toEqual([])
      const retained = plan.extraRetainedGenerations.find(point => point.generationId === old.generationId)
      expect(retained).toBeDefined()
      if (mode === 'newer-native') expect(retained!.sources).toEqual([{ sourceId: native.id, latestComplete: false, memberCount: 4 }])
      await expect(owner.inspect(old.generationId)).resolves.toMatchObject({ memberCount: old.memberCount, manifestHash: old.manifestHash })
      const selected = { ...policy, compactUnboundGenerations: [old.generationId] }
      const preview = (await rpc.call('storage.retention.preview', selected)).plan
      if (mode !== 'missing-proof') {
        expect(preview.removeGenerations).toEqual([])
        return
      }
      expect(preview.removeGenerations.map(cut => cut.generationId)).toEqual([old.generationId])
      expect(preview.reclaimableBytes).toBe(replaced.bytes)
      await expect(rpc.call('storage.retention.apply', { ...policy, planHash: preview.planHash }))
        .rejects.toMatchObject({ code: 'RECOVERY_RETENTION_PLAN_STALE' })
      const scoped = (await rpc.call('storage.retention.apply', { ...selected, planHash: preview.planHash })).receipt
      expect(scoped.removedGenerationIds).toEqual([old.generationId])
      await expect(lstat(owner.blobPath(replaced.sha256))).rejects.toMatchObject({ code: 'ENOENT' })
      const extra = preview.extraRetainedGenerations.find(value => value.proposed)!
      const saved = (await owner.readManifest(extra.generationId, true)).manifest
      expect(saved.sources).toEqual([{ ...original, members: remaining }])
      expect(saved.gaps).toEqual(expect.arrayContaining(old.gaps))
      return
    }
    expect(receipt.removedGenerationIds).toEqual([old.generationId])
    if (oldDatabase) {
      await expect(lstat(owner.blobPath(oldDatabase.sha256))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(receipt.reclaimedBytes).toBeGreaterThanOrEqual(oldDatabase.bytes + replaced.bytes)
    } else expect(receipt.reclaimedBytes).toBe(replaced.bytes)
    const digest = expect.stringMatching(/^[a-f0-9]{64}$/u)
    expect(original.bindingDigests).toEqual({ wanted: digest, peer: digest })
    expect(newerNative.bindingDigests).toEqual({ peer: original.bindingDigests!.peer })
    await expect(lstat(owner.blobPath(replaced.sha256))).rejects.toMatchObject({ code: 'ENOENT' })
    const supplement = (await rpc.call('storage.backup.list', {})).generations.find(point => point.generationId !== witness.generationId)!
    const { manifest } = await owner.readManifest(supplement.generationId, true)
    expect(manifest.gaps).toEqual(expect.arrayContaining(old.gaps))
    expect(manifest.sources).toEqual([{ id: native.id, revision: original.revision, capturedAt: original.capturedAt, members: remaining,
      bindingDigests: { wanted: original.bindingDigests!.wanted } }])
    if (mode === 'late-peer') {
      // Only the newer database can restore both original Sessions.
      await rename(store.path, join(root, 'offline.sqlite'))
      const operationId = 'restore-newer-database'
      const request = { operationId, generationId: witness.generationId, manifestHash: witness.manifestHash,
        selectors: [{ sourceId: 'core.sessions', memberId: 'database' }] }
      expect((await rpc.call('storage.restore.preflight', request)).operation.state).toBe('prepared')
      expect((await rpc.call('storage.restore.apply', { operationId })).operation.state).toBe('complete')
      for (const { session } of [wanted, peer]) {
        const { agentSessionId, run, nativeHandle } = session
        expect(await store.readMetadata(agentSessionId)).toMatchObject({ agentSessionId, run, nativeHandle })
      }
      const current = await client.sessionHistoryPage('peer')
      expect(current.source.nativeSessionId).toBe(peer.nativeHandle.sessionId)
      expect(JSON.stringify(current.items)).toContain('later')
    }
    await mkdir(wanted.directory, { mode: 0o700 })
    for (const member of remaining) await copyFile(owner.blobPath(member.sha256), member.target)
    const page = await client.sessionHistoryPage('wanted')
    expect(page.source.nativeSessionId).toBe(wanted.nativeHandle.sessionId)
    expect(JSON.stringify(page.items)).toContain('wanted answer')
  })

it.each([false, true])('uses the independently retained newer Session coverage witness through Unix retention preview and apply (old source changed = %s)', async racing => {
  const f = await fixture('match', racing ? [changed] : [])
  const rpc = await connectRecovery(f)
  if (racing) expect(f.old.gaps).toContainEqual(changed)
  const { plan } = await rpc.call('storage.retention.preview', { ordinaryGenerations: 2 })
  const witness = (await f.owner.readManifest(f.witness.generationId)).manifest.sources.find(s => s.id === 'core.sessions')!.members.find(m => m.id === 'database')!
  expect(f.confirm).toHaveBeenCalledExactlyOnceWith({ database: f.owner.blobPath(f.oldDatabase.sha256) }, f.owner.blobPath(witness.sha256), ['wanted', 'covered'])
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

it.each(['match', 'missing-old', 'missing-new', 'malformed', 'rebound', 'moved', 'split', 'pending', 'tied', 'older', 'complete'])(
  'excludes a peer from database verification only with a later, bound, whole native group (%s)', async mode => {
    const { file, cut, entry } = coverageCuts()
    const wanted = file('wanted'), peer = file('peer')
    const sidecar = { ...peer, id: JSON.stringify(['peer', 'summary']), target: 'summary' }
    const original = cut(2, [wanted, peer, sidecar]).manifest
    const newer = cut(3, mode === 'split' ? [peer] : [peer, mode === 'moved' ? { ...sidecar, target: 'elsewhere' } : sidecar]).manifest
    const digest = mode === 'malformed' ? 'unknown' : recoveryDigest('peer-binding')
    original.sources[1]!.bindingDigests = { wanted: recoveryDigest('wanted'), ...(mode !== 'missing-old' && { peer: digest }) }
    if (mode !== 'missing-new') newer.sources[1]!.bindingDigests = { peer: mode === 'rebound' ? recoveryDigest('different') : digest }
    if (mode === 'pending') newer.gaps = [{ sourceId: 'provider.native', code: 'RECOVERY_CAPTURE_PENDING' }]
    if (mode === 'tied' || mode === 'older') newer.createdAt = mode === 'tied' ? 2 : 1
    if (mode === 'complete') original.gaps = []
    const later = cut(4, mode === 'split' ? [sidecar] : []).manifest
    later.sources[1]!.bindingDigests = { peer: digest }
    const retained = new Set([later.generationId, newer.generationId])
    const history = [entry(later), entry(newer), entry(original)].sort((a, b) => b.manifest.createdAt - a.manifest.createdAt)
    // Only the missing Session existed in the original database.
    const plan = await planRecoveryCoverage(history, retained, async (_, _database, ids) => ids.length === 1 && ids[0] === 'wanted')
    if (mode === 'match') {
      expect(retained).not.toContain(original.generationId)
      expect(plan.publications.map(cut => cut.sources[0]!.members)).toEqual([[wanted]])
      expect([...plan.replacementGroups.keys()]).toContainEqual([peer, sidecar])
    } else {
      expect(retained).toContain(original.generationId)
      expect(plan.publications).toEqual([])
    }
  })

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

it.for([16, 1024])('bounds native retention after a failed Session backup with %i covered peers', async (peers, { task }) => {
  const root = await mkdtemp(join(tmpdir(), 'amx-bindings-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
  const ids = Array.from({ length: peers + 1 }, (_, index) => 'session-' + index)
  const session = (id: string) => normalizeStoredAgentSession({ kind: 'agent', agentSessionId: id, providerId: 'grok', executorId: 'grok',
    hostId: 'local', workspacePath: root, run: { runId: 'run-' + id }, retiredRuns: [], createdAt: 1, updatedAt: 1,
    hookBindingId: 'binding-' + id, hookToken: 'token-' + id, nativeHandle: { kind: 'provider', providerId: 'grok', sessionId: 'native-' + id } })
  await store.compareAndSwap(null, session(ids[0]!))
  // Populate the isolated catalog in one transaction. One unrelated row has a mismatched identity.
  const db = new DatabaseSync(store.path)
  try {
    db.exec('BEGIN')
    const insert = db.prepare('INSERT INTO sessions(id, json, future_present) VALUES (?, ?, 0)')
    for (const id of ids.slice(1)) insert.run(id, JSON.stringify(session(id)))
    insert.run('bad', JSON.stringify(session('other')))
    db.exec('COMMIT')
  } finally { db.close() }
  const { bindings, gaps } = await store.readProviderRecoverySources()
  expect(gaps).toEqual([expect.objectContaining({ sourceId: 'provider.native', memberId: 'bad' })])
  expect(bindings.size).toBe(ids.length)
  const snapshot = await store.captureRecovery(join(root, 'snapshot'))
  const database = snapshot.members.find(member => member.id === 'database')!.file
  const { file, cut, entry } = coverageCuts()
  const [wanted, ...covered] = ids.map(file)
  const old = cut(1, [wanted!, ...covered]).manifest
  old.sources.shift()
  old.sources[0]!.bindingDigests = Object.fromEntries(bindings)
  const current = cut(2, covered.map(member => ({ ...member, sha256: recoveryDigest('new-' + member.id) }))).manifest
  current.sources[1]!.bindingDigests = Object.fromEntries(ids.slice(1).map(id => [id, bindings.get(id)!]))
  for (const code of ['RECOVERY_SPACE_UNAVAILABLE', 'RECOVERY_SQLITE_STALLED']) {
    const failed = entry({ ...old, gaps: [...old.gaps, { sourceId: 'core.sessions', code }] })
    const confirmed: string[] = []
    const { publications } = await planRecoveryCoverage([entry(current), failed], new Set([current.generationId]),
      (evidence, _, sessions) => {
        confirmed.push(...sessions)
        return store.confirmProviderRecoveryBindings({ bindingDigests: evidence.bindingDigests! }, database, sessions)
      })
    expect(confirmed).toEqual([ids[0]])
    expect(publications).toHaveLength(1)
    const [group] = publications[0]!.sources
    expect(group!.members).toEqual([wanted])
    expect(group!.bindingDigests).toEqual({ [ids[0]!]: bindings.get(ids[0]!) })
    Object.assign(task.meta, { benchmark: { ['gap-' + peers]: {
      coveredSessions: peers, checkedSessions: confirmed.length, retainedFiles: group!.members.length, proofBytes: Buffer.byteLength(JSON.stringify(group!.bindingDigests))
    } } })
  }
})


it.each(['failed', 'pending'] as const)('keeps a %s observation tied with a complete source in either ID order', async reason => {
  const { cut, file, entry } = coverageCuts()
  const old = cut(1, [file('wanted')])
  const complete = { ...cut(2, [file('other')]).manifest, gaps: [] }
  const gap = { ...cut(2, []).manifest, generationId: 'gap', gaps: [
    { sourceId: 'provider.native', code: reason === 'failed' ? 'EIO' : 'RECOVERY_CAPTURE_PENDING' }
  ] }
  for (const pair of [[entry(complete), entry(gap)], [entry(gap), entry(complete)]]) {
    let history = [...pair, old]
    for (let pass = 0; pass < 2; pass++) {
      const retained = new Set([complete.generationId])
      const result = await planRecoveryCoverage(history, retained)
      expect(retained).toContain(old.manifest.generationId)
      expect(retained).toContain(gap.generationId)
    expect(result.reasonsByGeneration.get(gap.generationId)).toContain('source-coverage')
      history = history.filter(item => retained.has(item.manifest.generationId))
    }
    const newer = { ...complete, generationId: 'later', createdAt: 3 }
    const retained = new Set([newer.generationId])
    await planRecoveryCoverage([entry(newer), ...history], retained)
    expect([...retained]).toEqual([newer.generationId])
  }
})

it('requires an explicit legacy selection and a single newer cut with every original target', async () => {
  const { file, cut, entry } = coverageCuts()
  const missing = file('missing'), other = file('other')
  const summary = { ...missing, id: JSON.stringify(['missing', 'summary']), target: 'summary' }
  const original = cut(1, [other, missing, summary]).manifest
  original.sources.shift()
  original.gaps.push({ sourceId: 'core.sessions', code: 'RECOVERY_SQLITE_STALLED' })
  const second = cut(2, [missing, other]), third = cut(3, [{ ...missing, target: 'changed' }, summary])
  const selection = new Set([original.generationId])
  const plan = (manifest: RecoveryManifest, selected = selection, pinned = false) => planRecoveryCoverage(
    [third, second, entry(manifest)], new Set([third.manifest.generationId, second.manifest.generationId,
      ...(pinned ? [manifest.generationId] : [])]), undefined, undefined, selected)
  expect((await plan(original, new Set(['unrelated']))).publications).toEqual([])
  expect((await plan(original, selection, true)).publications).toEqual([])
  const pending = { ...original, gaps: [...original.gaps.slice(0, 1), { sourceId: 'core.sessions', code: 'RECOVERY_CAPTURE_PENDING' }] }
  expect((await plan(pending)).publications).toEqual([])
  const { publications } = await plan(original)
  expect(publications).toHaveLength(1)
  expect(publications[0]!.sources[0]!.members).toEqual([missing, summary])
})

it.each(['RECOVERY_SQLITE_STALLED', 'RECOVERY_SPACE_UNAVAILABLE'])(
  'does not renew one-off consent when the remaining %s groups lose a peer later', async code => {
    const { file, cut, entry } = coverageCuts()
    const x = file('x'), y = file('y'), z = file('z')
    const original = cut(1, [x, y, z]).manifest
    original.sources.shift()
    original.gaps.push({ sourceId: 'core.sessions', code })
    const next = cut(2, [x])
    const scoped = await planRecoveryCoverage([next, entry(original)], new Set([next.manifest.generationId]),
      undefined, undefined, new Set([original.generationId]))
    const [supplement] = scoped.publications
    expect(supplement!.sources[0]!.members).toEqual([y, z])
    const later = cut(3, [x, { ...y, sha256: recoveryDigest('rewritten') }])
    const retained = new Set([later.manifest.generationId])
    const automatic = await planRecoveryCoverage([later, next, entry(supplement!)], retained, async () => false)
    expect(automatic.publications).toEqual([])
    expect(retained).toContain(supplement!.generationId)
    // Whole-point expiry follows the same rule with or without a past
    // selection. No group remains to protect, even with an unrelated gap.
    const covered = cut(4, [x, y, z])
    for (const history of [original, supplement!]) {
      const kept = new Set([covered.manifest.generationId])
      await planRecoveryCoverage([covered, later, entry(history)], kept, async () => false)
      expect([...kept]).toEqual([covered.manifest.generationId])
    }
    const complete = { ...later.manifest, generationId: 'complete', createdAt: 4, gaps: [] }
    const final = new Set([complete.generationId])
    await planRecoveryCoverage([entry(complete), later, entry(supplement!)], final, async () => false)
    expect([...final]).toEqual([complete.generationId])
  })

it('does not pin a superseded database just to repeat a surviving Provider gap', async () => {
  const { file, cut, entry } = coverageCuts()
  const wanted = cut(1, [file('wanted')]).manifest
  wanted.sources.shift()
  const repeated = cut(2, []).manifest
  repeated.sources.pop()
  const imported = cut(3, []).manifest
  imported.sources.pop()
  imported.gaps = []
  let history = [entry(imported), entry(repeated), entry(wanted)]
  for (let pass = 0; pass < 2; pass++) {
    const retained = new Set([imported.generationId])
    await planRecoveryCoverage(history, retained)
    expect([...retained]).toEqual([imported.generationId, wanted.generationId])
    history = history.filter(item => retained.has(item.manifest.generationId))
  }
})
