import { afterEach, expect, it, vi } from 'vitest'
import { chmod, mkdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { AgentMuxHostExecutorOwner } from '../src/executor-owner.js'
import { captureExecutorInvocation } from '../src/agent-executor-invocation.js'
import { SESSION_HISTORY_TIMEOUT_MS } from '../src/session-history.js'
import { parseAgentSessionRecordInput, parseAgentSessionRecordInspection, type AgentSessionRecordInput } from '../src/agent-session-record.js'
import { createHistoryQueryFixture, createHostedHistoryFixture } from './helpers/session-history-query.js'
type CheckingProvider = Required<Pick<import('../src/agent-provider.js').AgentProvider, 'checkOriginalSession'>>
const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function retained(f: Awaited<ReturnType<typeof createHistoryQueryFixture>>, providerId: 'codex' | 'claude') {
  const home = join(await realpath(f.root), 'original-home')
  vi.stubEnv(providerId === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR', home)
  const transcriptPath = providerId === 'codex' ? join(home, 'sessions', 'saved', 'rollout-original-native.jsonl')
    : join(home, 'projects', 'saved', 'original-native.jsonl')
  await mkdir(dirname(transcriptPath), { recursive: true })
  const nativeHandle = { kind: 'provider' as const, providerId, sessionId: 'original-native', transcriptPath }
  const session = { ...f.session, providerId, executorId: providerId, nativeHandle, updatedAt: f.session.updatedAt + 1 }
  await f.store.compareAndSwap(f.session, session)
  const scope = { agentSessionId: session.agentSessionId, checkOriginalSession: true } as const
  return { home, transcriptPath, session, scope, check: async () => (await f.client.sessionHistorySources(scope))[0]!.originalSession }
}

async function retire(store: Awaited<ReturnType<typeof createHistoryQueryFixture>>['store'],
  session: Awaited<ReturnType<typeof retained>>['session']) {
  const reservation = { kind: 'stop' as const, reservationId: 'original-stop', ownerId: 'fixture', ownerPid: process.pid,
    agentSessionId: session.agentSessionId, expectedRun: session.run, operationId: 'original-stop-operation', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'private-unconnected', operationKey: 'private-stop', runId: session.run.runId } }
  await store.reserveLifecycle(reservation)
  await store.commitLifecycle(reservation, null)
}

it.each(['codex', 'claude'] as const)('checks only the retained %s leaf while preserving the original record, identity and captured messages', async provider => {
  const f = await createHistoryQueryFixture(cleanups)
  const { session, check, transcriptPath, home } = await retained(f, provider)
  const before = await f.client.sessionHistorySources()
  await symlink(home, home + '-alias')
  vi.stubEnv(provider === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR', home + '-alias')
  const captured = await f.client.readAgentSessionHistory({ ...f.reference, source: 'captured' })
  expect(await check()).toBe('not-found')
  // Irrelevant bytes cannot qualify a resume, but the regular path now exists.
  await writeFile(transcriptPath, 'not a transcript')
  expect(await check()).toBe('path-present')
  await rm(transcriptPath)
  expect(await check()).toBe('not-found')
  await symlink(join(home, 'nowhere'), transcriptPath)
  expect(await check()).toBe('unconfirmed')
  await rm(transcriptPath)
  const parent = dirname(transcriptPath)
  await chmod(parent, 0o100)
  try { expect(await check()).toBe('unconfirmed') } finally { await chmod(parent, 0o700) }
  await rename(parent, parent + '-moved')
  expect(await check()).toBe('unconfirmed')
  await symlink(parent + '-moved', parent)
  expect(await check()).toBe('unconfirmed')
  await rm(parent)
  await rename(parent + '-moved', parent)
  vi.stubEnv(provider === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR', home + '-other')
  expect(await check()).toBe('unconfirmed')
  expect(await f.client.sessionHistorySources()).toEqual(before)
  expect((await f.store.readMetadata(session.agentSessionId))?.nativeHandle).toEqual(session.nativeHandle)
  expect((await f.client.readAgentSessionHistory({ ...f.reference, source: 'captured' })).items).toEqual(captured.items)
  await f.noControls()
})

it.each(['claude', 'codex'] as const)('reports only an exact regular .gz sibling for the missing %s original, without adopting its contents', async provider => {
  const f = await createHistoryQueryFixture(cleanups)
  const { transcriptPath, session, scope } = await retained(f, provider)
  const sibling = transcriptPath + '.gz'
  const inspect = () => f.client.inspectAgentSessionRecord({ ...f.reference, checkOriginalSession: true })
  await writeFile(sibling + '.old', 'irrelevant')
  await symlink(sibling + '.old', sibling)
  expect(await inspect()).not.toHaveProperty('originalSessionGzip')
  await rm(sibling)
  // The probe cannot claim gzip validity or discover identity from the bytes.
  await writeFile(sibling, 'invalid gzip bytes')
  const observation = { originalSession: 'not-found', originalSessionGzip: 'path-present' }
  expect(await inspect()).toMatchObject(observation)
  expect((await f.client.sessionHistorySources(scope))[0]).toMatchObject(observation)
  expect(await f.client.inspectAgentSessionRecord(f.reference)).not.toHaveProperty('originalSessionGzip')
  await writeFile(transcriptPath, 'original')
  const present = await inspect()
  expect(present).toMatchObject({ originalSession: 'path-present' })
  expect(present).not.toHaveProperty('originalSessionGzip')
  await rm(transcriptPath)
  await rm(sibling)
  const missing = await inspect()
  expect(missing).toMatchObject({ originalSession: 'not-found' })
  expect(missing).not.toHaveProperty('originalSessionGzip')
  expect((await f.store.readMetadata(session.agentSessionId))?.nativeHandle).toEqual(session.nativeHandle)
  await f.noControls()
})

it('keeps default discovery free of probes and bounds explicit page work independently of unrelated identities', async () => {
  const f = await createHistoryQueryFixture(cleanups)
  const { session } = await retained(f, 'claude')
  const provider = f.client.providers.get('claude')
  const check = vi.spyOn(provider as CheckingProvider, 'checkOriginalSession')
  const catalogue = vi.spyOn(provider, 'listNativeSessions')
  const history = vi.spyOn(provider, 'readSessionHistoryPage')
  expect(await f.client.sessionHistorySources()).toHaveLength(1)
  expect(await f.client.sessionHistorySources({ limit: 1 })).toHaveLength(1)
  expect(await f.client.inspectAgentSessionRecord(f.reference)).not.toHaveProperty('originalSession')
  for (const bad of [{ checkOriginalSession: true }, { limit: 101, checkOriginalSession: true }, { limit: 1, checkOriginalSession: 'yes' }]) {
    await expect(f.client.sessionHistorySources(bad as never)).rejects.toMatchObject({ code: 'INVALID_AGENT_SESSION_HISTORY_OPTIONS' })
  }
  expect(check).not.toHaveBeenCalled()
  const page = vi.spyOn(f.store, 'readHistorySourcesPage'), exact = vi.spyOn(f.store, 'readHistorySource')
  const all = [vi.spyOn(f.store, 'loadMetadata'), vi.spyOn(f.store, 'loadRetiredAgentSessions'), vi.spyOn(f.store, 'loadReopenCorrelations')]
  for (const extra of [0, 12]) {
    for (let index = 0; index < extra; index++) {
      const sessionId = 'z-extra-' + index
      await f.store.compareAndSwap(null, { ...session, agentSessionId: sessionId, run: { runId: 'run-' + index },
        nativeHandle: { ...session.nativeHandle, sessionId, transcriptPath: join(dirname(session.nativeHandle.transcriptPath), sessionId + '.jsonl') } })
    }
    check.mockClear(); page.mockClear()
    const result = await f.client.sessionHistorySources({ limit: 1, checkOriginalSession: true })
    expect(result.map(row => [row.agentSessionId, row.originalSession])).toEqual([[session.agentSessionId, 'not-found']])
    expect(check.mock.calls.map(([context]) => context.transcriptPath)).toEqual([session.nativeHandle.transcriptPath])
    expect(page.mock.calls.map(([after, limit]) => [after, limit])).toEqual([['', 1], ['', 1]])
  }
  const next = await f.client.sessionHistorySources({ limit: 5, afterAgentSessionId: session.agentSessionId, checkOriginalSession: true })
  expect(next.map(row => row.originalSession)).toEqual(Array(5).fill('not-found'))
  expect(page).toHaveBeenCalledTimes(4)
  for (const read of [catalogue, history, exact, ...all]) expect(read).not.toHaveBeenCalled()
  await f.noControls()
})

it('uses one private invocation read for the selected page and ignores a changed ambient root', async () => {
  const f = await createHistoryQueryFixture(cleanups)
  const { session, home } = await retained(f, 'claude')
  vi.stubEnv('CLAUDE_CONFIG_DIR', home + '-other')
  for (const index of [1, 2, 3]) {
    const id = 'original-' + index, createOperationId = 'create-' + index, intentDigest = String(index).repeat(64)
    const original = captureExecutorInvocation('claude', 'claude', createOperationId, intentDigest,
      { env: { CLAUDE_CONFIG_DIR: home, PRIVATE_SOURCE: 'private-env-' + index } })!
    await f.store.compareAndSwap(null, { ...session, agentSessionId: id, run: { runId: 'run-' + index },
      nativeHandle: { ...session.nativeHandle, sessionId: id, transcriptPath: join(dirname(session.nativeHandle.transcriptPath), id + '.jsonl') },
      creation: { createOperationId, intentDigest, initialPrompt: 'not-requested', executorInvocationDigest: original.digest },
      executorInvocation: original.value })
  }
  const one = vi.spyOn(f.store, 'readExecutorInvocation')
  const batch = vi.spyOn(f.store, 'readExecutorInvocations')
  const page = await f.client.sessionHistorySources({ limit: 2, checkOriginalSession: true })
  expect(page.map(row => [row.agentSessionId, row.originalSession])).toEqual([['original-1', 'not-found'], ['original-2', 'not-found']])
  expect(JSON.stringify(page)).not.toContain('private-env-')
  expect(one).not.toHaveBeenCalled()
  expect(batch.mock.calls.map(([ids]) => ids)).toEqual([['original-1', 'original-2']])
  await f.noControls()
})

it('loads a shared Host Executor only once in each check, without sharing across refreshes', async () => {
  const f = await createHistoryQueryFixture(cleanups)
  const { session, home } = await retained(f, 'claude')
  const owner = new AgentMuxHostExecutorOwner({ path: join(f.root, 'executors.json'), runtimeId: 'fixture-host', catalog: () => f.client.catalog() })
  Object.assign(f.client, { hostExecutorOwner: owner })
  const executorId = 'private-location'
  await owner.configure({ executorId, config: { providerId: 'claude', command: process.execPath, args: [], label: 'Fixture',
    env: { CLAUDE_CONFIG_DIR: home }, injectAgentMuxGuide: true } })
  const { descriptor } = await owner.readConfiguration(executorId)
  for (const id of ['first', 'next']) await f.store.compareAndSwap(null, { ...session, executorId, agentSessionId: id, run: { runId: id },
    nativeHandle: { ...session.nativeHandle, sessionId: id, transcriptPath: join(dirname(session.nativeHandle.transcriptPath), id + '.jsonl') },
    creation: { createOperationId: 'create-' + id, initialPrompt: 'not-requested', intentDigest: '1'.repeat(64), executorRevision: descriptor.configRevision } })
  const read = vi.spyOn(owner, 'readConfiguration')
  const page = async () => (await f.client.sessionHistorySources({ limit: 2, checkOriginalSession: true })).map(row => row.originalSession)
  expect(await page()).toEqual(['not-found', 'not-found'])
  expect(read).toHaveBeenCalledTimes(1)
  read.mockRejectedValue(new Error('Host configuration unavailable'))
  expect(await page()).toEqual(['unconfirmed', 'unconfirmed'])
  expect(read).toHaveBeenCalledTimes(2)
  await f.noControls()
})

it('reports a failed metadata recheck and inspects the current retirement after a concurrent transition', async () => {
  const f = await createHistoryQueryFixture(cleanups)
  const { session, scope } = await retained(f, 'claude')
  const probe = vi.spyOn(f.client.providers.get('claude') as CheckingProvider, 'checkOriginalSession')
  const failure = new Error('Retained source changed while Store was unreachable')
  probe.mockImplementationOnce(async () => {
    vi.spyOn(f.store, 'readHistorySource').mockRejectedValueOnce(failure)
    return 'not-found' as const
  })
  await expect(f.client.sessionHistorySources(scope)).rejects.toBe(failure)
  probe.mockImplementationOnce(async () => { await retire(f.store, session); return 'not-found' as const })
  const checked = await f.client.inspectAgentSessionRecord({ ...f.reference, checkOriginalSession: true })
  const current = await f.client.inspectAgentSessionRecord(f.reference)
  expect(current.state).toBe('retired')
  expect(checked).toMatchObject({ ...current, observedAt: expect.any(Number) })
  expect(checked).not.toMatchObject({ originalSession: 'not-found' })
  await f.noControls()
})

it('rejects evidence sampled before an Executor change even when the native locator stays the same', async () => {
  const f = await createHistoryQueryFixture(cleanups)
  const { session } = await retained(f, 'claude')
  const original = f.client.sessionHistorySources.bind(f.client)
  vi.spyOn(f.client, 'sessionHistorySources').mockImplementationOnce(async scope => {
    const before = await original(scope)
    expect(before[0]?.originalSession).toBe('not-found')
    await f.store.compareAndSwap(session, { ...session, updatedAt: session.updatedAt + 1, executorId: 'different-owner' })
    return before
  })
  const current = await f.client.inspectAgentSessionRecord({ ...f.reference, checkOriginalSession: true })
  expect(current.state).toBe('active')
  expect(current).not.toHaveProperty('originalSession')
  expect((await f.store.readMetadata(session.agentSessionId))?.executorId).toBe('different-owner')
  await f.noControls()
})

it('resets the idle timer per source and retains completed checks when a later lookup stalls', async () => {
  const f = await createHistoryQueryFixture(cleanups)
  const { session } = await retained(f, 'claude')
  for (const id of ['second', 'third']) await f.store.compareAndSwap(null, { ...session, agentSessionId: id,
    run: { runId: id }, nativeHandle: { ...session.nativeHandle, sessionId: id, transcriptPath: join(dirname(session.nativeHandle.transcriptPath), id + '.jsonl') } })
  const probe = vi.spyOn(f.client.providers.get('claude') as CheckingProvider, 'checkOriginalSession')
  const progress = Math.ceil(SESSION_HISTORY_TIMEOUT_MS * 0.7)
  let release!: () => void
  const blocked = new Promise<'path-present'>(resolve => { release = () => resolve('path-present') })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    probe.mockImplementationOnce(async () => { vi.advanceTimersByTime(progress); return 'not-found' as const })
      .mockImplementationOnce(async () => { vi.advanceTimersByTime(progress); return 'path-present' as const })
      .mockImplementationOnce(async () => { vi.advanceTimersByTime(SESSION_HISTORY_TIMEOUT_MS + 1); return blocked })
    const result = await f.client.sessionHistorySources({ limit: 3, checkOriginalSession: true })
    expect(result.map(row => row.originalSession)).toEqual(['not-found', 'path-present', 'unconfirmed'])
    expect(probe).toHaveBeenCalledTimes(3)
  } finally {
    release()
    vi.useRealTimers()
  }
  await f.noControls()
})

it('discards a late observation after the retained source changes and cancels only this consumer', async () => {
  const f = await createHistoryQueryFixture(cleanups)
  const { session, scope, transcriptPath } = await retained(f, 'claude')
  const provider = f.client.providers.get('claude')
  const changed = { ...session, updatedAt: session.updatedAt + 1,
    nativeHandle: { ...session.nativeHandle, sessionId: 'changed', transcriptPath: join(dirname(transcriptPath), 'changed.jsonl') } }
  const probe = vi.spyOn(provider as CheckingProvider, 'checkOriginalSession').mockImplementationOnce(async () => {
    await f.store.compareAndSwap(session, changed)
    return 'not-found-with-gzip-sibling' as const
  })
  const rebound = (await f.client.sessionHistorySources(scope))[0]
  expect(rebound).toMatchObject({ history: { nativeHandle: changed.nativeHandle }, originalSession: 'unconfirmed' })
  expect(rebound).not.toHaveProperty('originalSessionGzip')
  probe.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'EIO' }))
  expect((await f.client.sessionHistorySources(scope))[0]?.originalSession).toBe('unconfirmed')
  const controller = new AbortController(), reason = new Error('closed history')
  probe.mockImplementationOnce(async ({ signal }) => {
    controller.abort(reason)
    signal.throwIfAborted()
    return 'not-found' as const
  })
  await expect(f.client.sessionHistorySources({ ...scope, signal: controller.signal })).rejects.toBe(reason)
  expect((await f.client.sessionHistorySources(scope))[0]?.originalSession).toBe('not-found')
  await f.noControls()
})

it('omits missing provenance and unsupported checks, without falling back to another Provider or Host', async () => {
  const f = await createHistoryQueryFixture(cleanups, 'pi')
  const { nativeHandle: _native, ...unbound } = f.session
  await f.store.compareAndSwap(null, { ...unbound, providerId: 'claude', agentSessionId: 'unbound', run: { runId: 'unbound' } })
  await f.store.compareAndSwap(null, { ...unbound, providerId: 'claude', agentSessionId: 'elsewhere', run: { runId: 'elsewhere' },
    nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'native', transcriptPath: f.transcript }, hostId: 'external-host' })
  const probe = vi.spyOn(f.client.providers.get('claude') as CheckingProvider, 'checkOriginalSession')
  const before = await f.client.sessionHistorySources({ limit: 3 })
  expect(await f.client.sessionHistorySources({ limit: 3, checkOriginalSession: true })).toEqual(before)
  expect(probe).not.toHaveBeenCalled()
  await f.noControls()
})

it('passes the explicit check through the Unix Hosted SDK and public CLI/RPC for active and retired records', async () => {
  const f = await createHostedHistoryFixture()
  cleanups.push(() => f.dispose())
  const { session, scope, transcriptPath } = await retained({ ...f, client: f.ownerClient }, 'claude')
  const args = ['agent', 'history', 'record', 'inspect', '--session', session.agentSessionId, '--host', 'local']
  const parsed = await parseAgentMuxCliInvocation([...args, '--check-original-session'])
  expect(parsed.command.method).toBe('agent.history.record.inspect')
  expect(parsed.params).toEqual({ ...f.reference, checkOriginalSession: true })
  const inspect = () => f.rpc.call('agent.history.record.inspect', parsed.params as AgentSessionRecordInput)
  const plain = () => f.rpc.call('agent.history.record.inspect', f.reference)
  expect(await plain()).not.toHaveProperty('originalSession')
  expect(await inspect()).toMatchObject({ state: 'active', originalSession: 'not-found' })
  expect((await f.client.sessionHistorySources({ limit: 1, checkOriginalSession: true }))[0]?.originalSession).toBe('not-found')
  await retire(f.store, session)
  const closed = await plain()
  expect(closed.state).toBe('retired')
  await writeFile(transcriptPath + '.gz', 'archive candidate')
  const archived = { state: 'retired', originalSession: 'not-found', originalSessionGzip: 'path-present' }
  expect(await inspect()).toMatchObject(archived)
  expect((await f.client.sessionHistorySources(scope))[0]).toMatchObject(archived)
  await writeFile(transcriptPath, 'restored path')
  expect(await inspect()).toMatchObject({ state: 'retired', originalSession: 'path-present' })
  expect(await plain()).toEqual({ ...closed, observedAt: expect.any(Number) })
  expect(await f.store.readRecordDeletion(session.agentSessionId)).toBeNull()
  await f.noControls()
})

it('rejects forged check inputs, unrequested observations and invalid or terminal receipt claims', () => {
  const ref = { hostId: 'local', agentSessionId: 'original' }
  const checked = { ...ref, checkOriginalSession: true } as const
  for (const bad of [{ ...checked, transcriptPath: '/arbitrary' }, { ...ref, checkOriginalSession: false }]) {
    expect(() => parseAgentSessionRecordInput(bad)).toThrow()
  }
  expect(() => parseAgentSessionRecordInput({ ...checked, expectedRetiredAt: 10, expectedRetirementRevision: '2'.repeat(64), operationId: 'x' }, true)).toThrow()
  const receipt = { ...ref, state: 'active', originalSession: 'not-found', observedAt: 10 }
  expect(() => parseAgentSessionRecordInspection(receipt, ref)).toThrow()
  const gzip = { ...receipt, originalSessionGzip: 'path-present' }
  expect(() => parseAgentSessionRecordInspection(gzip, ref)).toThrow()
  for (const invalid of [{ originalSession: undefined }, { originalSession: 'path-present' }, { originalSession: 'unconfirmed' }, { originalSessionGzip: 'valid' }]) {
    expect(() => parseAgentSessionRecordInspection({ ...gzip, ...invalid }, checked)).toThrow()
  }
  for (const invalid of [{ state: 'absent' }, { originalSession: ['not-found'] }, { originalSession: 'deleted' }]) {
    expect(() => parseAgentSessionRecordInspection({ ...receipt, ...invalid }, checked)).toThrow()
  }
})
