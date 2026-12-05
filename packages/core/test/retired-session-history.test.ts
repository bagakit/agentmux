import { fixtureClock, fixtureDay } from './helpers/fixture-values.js'
import { afterEach, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore, loadAgentSessions, sessionHistoryMetadata, type AgentMuxAgentSessionStore } from '../src/agent-session-store.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'
import type { CtxmuxRunAdapter } from '../src/ctxmux-run-adapter.js'
import { nativeHistoryFixture, jsonl } from './fixtures/native-history-session.js'

const fixtures: Awaited<ReturnType<typeof nativeHistoryFixture>>[] = []
const clients: AgentMuxClient[] = []
afterEach(async () => {
  await Promise.all(clients.splice(0).map(client => client.dispose()))
  await Promise.all(fixtures.splice(0).map(fixture => fixture.close()))
})
async function retire(store: AgentMuxAgentSessionStore, session: AgentMuxStoredAgentSession) {
  const reservation = { kind: 'stop' as const, reservationId: 'retained-stop', ownerId: 'retained-owner', ownerPid: process.pid,
    agentSessionId: session.agentSessionId, expectedRun: session.run, operationId: 'retained-stop-operation', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'private-unconnected', operationKey: 'private-stop', runId: session.run.runId } }
  await store.reserveLifecycle(reservation)
  await store.commitLifecycle(reservation, null)
}
async function captured(store: AgentMuxAgentSessionStore, id: string) {
  await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: {
    id: 'captured-input', agentSessionId: id, kind: 'user_message', status: 'complete', source: 'user',
    createdAt: 100, updatedAt: 100, title: 'Input', content: 'Retained captured body' } })
}
async function fixture(provider: 'claude' | 'pi') {
  const value = await nativeHistoryFixture(provider, root => jsonl(provider === 'claude'
    ? [{ sessionId: 'native-main', uuid: 'native-input', type: 'user', timestamp: fixtureDay(1) + "T" + fixtureClock(0, 0, 0) + "Z", message: { role: 'user', content: 'Retained native body' } }]
    : [{ type: 'session', version: 3, id: 'native-main', cwd: root, timestamp: fixtureDay(1) + "T" + fixtureClock(0, 0, 0) + "Z" },
      { type: 'message', id: 'native-input', parentId: null, timestamp: fixtureDay(1) + "T" + fixtureClock(0, 1, 0) + "Z", message: { role: 'user', content: 'Retained native body' } }]))
  fixtures.push(value)
  return value
}

function freshHistoryReader(storePath: string) {
  const store = new AgentMuxFileAgentSessionStore(storePath)
  const client = new AgentMuxClient({ store }); clients.push(client)
  const connect = vi.spyOn(client, 'connect').mockRejectedValue(new Error('Private Runtime unavailable'))
  const kernel = (client as unknown as { kernel: CtxmuxRunAdapter }).kernel
  const controls = ['start', 'input', 'resize', 'stop', 'attach', 'status'].map(name => vi.spyOn(kernel, name as 'start'))
  return { store, client, assertNoRunControls: () => {
    expect(connect).not.toHaveBeenCalled()
    for (const control of controls) expect(control).not.toHaveBeenCalled()
  } }
}
async function expectOriginalHistory(reader: ReturnType<typeof freshHistoryReader>, f: Awaited<ReturnType<typeof fixture>>) {
  const sources = await reader.client.sessionHistorySources()
  expect(sources.find(source => source.agentSessionId === f.session.agentSessionId)).toEqual({
    agentSessionId: f.session.agentSessionId, hostId: 'local', state: 'retired', retiredAt: expect.any(Number),
    history: sessionHistoryMetadata(f.session)
  })
  expect((await reader.client.sessionHistoryPage(f.session.agentSessionId)).items.map(item => [item.id, item.contentParts])).toEqual([
    ['native-input', [{ kind: 'text', text: 'Retained native body', contentEligibility: 'unconfirmed' }]]
  ])
  expect((await reader.client.sessionTimeline(f.session.agentSessionId)).items.map(item => [item.id, item.content])).toEqual([
    ['captured-input', 'Retained captured body']
  ])
  expect(await readFile(f.path)).toEqual(f.before.native)
  reader.assertNoRunControls()
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
}

it.each(['claude', 'pi'] as const)('retains public %s and captured history across actual retirement and fresh durable instances', async provider => {
  const f = await fixture(provider)
  await captured(f.store, f.session.agentSessionId)
  const before = await f.client.sessionHistoryPage(f.session.agentSessionId)
  expect(before.items.map(item => [item.id, item.kind, item.contentParts])).toEqual([
    ['native-input', 'user-message', [{ kind: 'text', text: 'Retained native body', contentEligibility: 'unconfirmed' }]]
  ])
  await retire(f.store, f.session)
  const store = new AgentMuxFileAgentSessionStore(f.storePath)
  const client = new AgentMuxClient({ store }); clients.push(client)
  const connect = vi.spyOn(client, 'connect').mockRejectedValue(new Error('Private Runtime unavailable'))
  expect(await loadAgentSessions(store)).toEqual([])
  const sources = await client.sessionHistorySources()
  expect(sources).toEqual([{ agentSessionId: f.session.agentSessionId, hostId: 'local', state: 'retired',
    retiredAt: expect.any(Number), history: { providerId: provider, executorId: provider, workspacePath: f.root,
      createdAt: 1, nativeHandle: f.session.nativeHandle } }])
  expect(sources[0]).not.toHaveProperty('run')
  expect(sources[0]!.history).not.toHaveProperty('hookToken')
  expect(await client.sessionHistoryPage(f.session.agentSessionId)).toEqual(before)
  expect((await client.sessionTimeline(f.session.agentSessionId)).items.map(item => [item.id, item.content])).toEqual([['captured-input', 'Retained captured body']])
  expect(await readFile(f.path)).toEqual(f.before.native)
  expect(connect).not.toHaveBeenCalled()
  expect(f.controls).toHaveLength(6)
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})

it('missing native identity leaves retained captured content independently readable', async () => {
  const f = await fixture('claude')
  const current = (await loadAgentSessions(f.store))[0]!
  expect(current.agentSessionId).toBe('private-agent')
  const { nativeHandle: _locator, ...unlocated } = current
  await f.store.compareAndSwap(current, unlocated)
  await captured(f.store, f.session.agentSessionId)
  await retire(f.store, unlocated)
  expect((await f.client.sessionHistorySources()).map(entry => [entry.agentSessionId, entry.history?.nativeHandle])).toEqual([['private-agent', undefined]])
  await expect(f.client.sessionHistoryPage('private-agent')).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE' })
  expect((await f.client.sessionTimeline('private-agent')).items.map(item => item.content)).toEqual(['Retained captured body'])
})

it('retireRuns preserves the earliest source, metadata and captured body after 257 retired Runs', async () => {
  const f = await fixture('claude')
  await captured(f.store, f.session.agentSessionId)
  await retire(f.store, f.session)
  const addedRuns = Array.from({ length: 256 }, (_, index) => ({ runId: `unbound-retained-${index}` }))
  await f.store.retireRuns(addedRuns)
  // Neither writer maintenance nor a fresh reader may erase the oldest readable identity.
  const reader = freshHistoryReader(f.storePath)
  await expectOriginalHistory(reader, f)
  expect(await reader.store.loadRetiredRuns()).toEqual([f.session.run, ...addedRuns])
  expect(await reader.store.loadRetiredAgentSessions()).toEqual([expect.objectContaining({
    agentSessionId: f.session.agentSessionId, run: f.session.run, history: sessionHistoryMetadata(f.session)
  })])
  expect(await loadAgentSessions(reader.store)).toEqual([])
})

it('releaseLifecycle preserves the earliest source and captured material after 257 retired Runs', async () => {
  const f = await fixture('claude')
  await captured(f.store, f.session.agentSessionId)
  await retire(f.store, f.session)
  const reservation = { kind: 'create' as const, reservationId: 'cleanup-release', ownerId: 'retained-owner',
    ownerPid: process.pid, agentSessionId: 'unused-reservation', operationId: 'cleanup-release', expiresAt: Date.now() + 60_000 }
  await f.store.reserveLifecycle(reservation)
  const addedRuns = Array.from({ length: 256 }, (_, index) => ({ runId: `released-${index}` }))
  await f.store.releaseLifecycle(reservation, addedRuns)
  const reader = freshHistoryReader(f.storePath)
  await expectOriginalHistory(reader, f)
  expect(await reader.store.loadRetiredRuns()).toEqual([f.session.run, ...addedRuns])
  expect(await reader.store.loadRetiredAgentSessions()).toEqual([expect.objectContaining({
    agentSessionId: f.session.agentSessionId, run: f.session.run, history: sessionHistoryMetadata(f.session)
  })])
  expect(await reader.store.readLifecycleReservation(reservation.agentSessionId)).toBeNull()
})

it.each(['resume', 'stop'] as const)('a failed lock release cannot revoke a durable %s and can be retried', async kind => {
  const f = await fixture('claude')
  await captured(f.store, f.session.agentSessionId)
  const reservation = { kind, reservationId: 'settlement', ownerId: 'retained-owner', ownerPid: process.pid,
    agentSessionId: f.session.agentSessionId, expectedRun: f.session.run, operationId: 'settlement', expiresAt: Date.now() + 60_000,
    ...(kind === 'stop' ? { stopOperation: { daemonInstance: 'private-unconnected', operationKey: 'private-stop', runId: f.session.run.runId } } : {}) }
  if (kind === 'resume') await f.store.reserveLifecycle({ ...reservation, kind })
  else await f.store.reserveLifecycle({ ...reservation, kind, stopOperation: reservation.stopOperation! })
  const lock = f.store as unknown as { acquireLock(...args: unknown[]): Promise<() => Promise<void>> }
  const acquire = lock.acquireLock.bind(lock)
  const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
  const fault = vi.spyOn(lock, 'acquireLock').mockImplementationOnce(async (...args) => {
    const release = await acquire(...args)
    let failed = false
    return async () => {
      if (!failed) { failed = true; throw Error('Controlled release acknowledgement loss') }
      await release()
    }
  })
  try {
    if (kind === 'resume') await f.store.commitLifecycle({ ...reservation, kind }, { ...f.session,
      run: { runId: 'resumed' }, retiredRuns: [f.session.run] })
    else await f.store.commitLifecycle({ ...reservation, kind, stopOperation: reservation.stopOperation! }, null)
    expect(warning).toHaveBeenCalledWith(expect.any(String), { code: 'AGENT_SESSION_STORE_LOCK_RELEASE_FAILED' })
    const reader = freshHistoryReader(f.storePath)
    expect(await reader.store.readLifecycleReservation(f.session.agentSessionId)).toBeNull()
    expect((await loadAgentSessions(reader.store)).map(session => session.run.runId)).toEqual(kind === 'resume' ? ['resumed'] : [])
    expect((await reader.client.sessionHistorySources()).map(source => source.state)).toEqual([kind === 'resume' ? 'active' : 'retired'])
    expect((await reader.client.sessionTimeline(f.session.agentSessionId)).items.map(item => item.content)).toEqual(['Retained captured body'])
    reader.assertNoRunControls()
  } finally {
    // The original writer retries its real release before the next independent commit.
    fault.mockRestore(); warning.mockRestore()
    await f.store.retireRuns([{ runId: 'next-write' }])
  }
  expect(await freshHistoryReader(f.storePath).store.loadRetiredRuns()).toContainEqual({ runId: 'next-write' })
})

it('keeps every original source and body across a large retirement set and bounded discovery', async () => {
  const f = await fixture('claude')
  await captured(f.store, f.session.agentSessionId)
  await retire(f.store, f.session)
  const originals = [f.session]
  for (let index = 0; index < 66; index++) {
    const session = { ...f.session, agentSessionId: 'archive-' + index, run: { runId: 'retired-' + index },
      hookBindingId: 'binding-' + index, hookToken: 'token-' + index, workspacePath: '/'.padEnd(16 * 1024, 'a') }
    await f.store.compareAndSwap(null, session)
    await retire(f.store, session)
    originals.push(session)
  }
  const reader = freshHistoryReader(f.storePath)
  expect(await loadAgentSessions(reader.store)).toEqual([])
  expect(await reader.store.loadRetiredRuns()).toEqual(originals.map(session => session.run))
  const retired = await reader.store.loadRetiredAgentSessions()
  expect(Buffer.byteLength(JSON.stringify(retired))).toBeGreaterThan(1024 * 1024)
  const expected = originals.map(session => ({ agentSessionId: session.agentSessionId, history: sessionHistoryMetadata(session) }))
  expect(retired.map(({ agentSessionId, history }) => ({ agentSessionId, history }))).toEqual(expected)
  await expectOriginalHistory(reader, f)
  expect((await reader.client.sessionHistoryPage('archive-65')).items.map(item => item.id)).toEqual(['native-input'])
  reader.assertNoRunControls()
}, 30_000)

it.each([2, 24])('reads one catalogue row per page with %i unrelated sources and no full Store scan', async count => {
  const f = await fixture('claude')
  await retire(f.store, f.session)
  for (let index = 0; index < count; index++) {
    const session = { ...f.session, agentSessionId: 'active-' + index, nativeHandle: undefined, run: { runId: 'running-' + index },
      hookBindingId: 'binding-' + index, hookToken: 'token-' + index }
    await f.store.compareAndSwap(null, session)
  }
  const reader = freshHistoryReader(f.storePath)
  const scans = [vi.spyOn(reader.store, 'loadMetadata'), vi.spyOn(reader.store, 'loadRetiredAgentSessions'), vi.spyOn(reader.store, 'loadReopenCorrelations')]
  const parse = vi.spyOn(JSON, 'parse')
  const first = await reader.client.sessionHistorySources({ limit: 1 })
  const decoded = parse.mock.calls.filter(([value]) => typeof value === 'string' && value.includes('"agentSessionId"')).length
  parse.mockRestore()
  expect(decoded).toBe(1)
  expect(first.map(source => source.agentSessionId)).toEqual(['active-0'])
  const second = await reader.client.sessionHistorySources({ afterAgentSessionId: first[0]!.agentSessionId, limit: count })
  expect(second).toHaveLength(count)
  expect(second.at(-1)).toMatchObject({ agentSessionId: f.session.agentSessionId, state: 'retired' })
  expect(new Set([...first, ...second].map(item => item.agentSessionId)).size).toBe(count + 1)
  expect(await reader.client.sessionHistorySources({ afterAgentSessionId: f.session.agentSessionId, limit: 1 })).toEqual([])
  for (const scan of scans) expect(scan).not.toHaveBeenCalled()
  reader.assertNoRunControls()
})

it('rejects ambiguous selectors and invalid windows without changing the original Session', async () => {
  const f = await fixture('claude')
  for (const invalid of [{ limit: 0 }, { limit: 1.5 }, { afterAgentSessionId: 'missing-limit' },
    { limit: 1, afterAgentSessionId: '' }, { limit: 1, agentSessionId: f.session.agentSessionId }]) {
    await expect(f.client.sessionHistorySources(invalid)).rejects.toMatchObject({ code: 'INVALID_AGENT_SESSION_HISTORY_OPTIONS' })
  }
  expect((await f.client.sessionHistorySources({ agentSessionId: f.session.agentSessionId }))[0]?.state).toBe('active')
})
