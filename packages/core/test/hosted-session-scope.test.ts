import type { AgentMuxRuntimeSubject } from '../src/runtime.js'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import { parseHostedBootstrap } from '../src/hosted-value.js'
import type { AgentMuxStoredAgentSession, AgentMuxAgentSession, AgentMuxClientEvent, AgentMuxRun } from '../src/types.js'
import type { AgentMuxAgentSessionRegistry } from '../src/agent-session-registry.js'
import type { AgentMuxHostedRpcPort } from '../src/hosted-client-contract.js'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); vi.restoreAllMocks() })
const session = (id: string): AgentMuxStoredAgentSession => ({ kind: 'agent', agentSessionId: id, providerId: 'codex', executorId: 'codex',
  hostId: 'local', workspacePath: '/original/' + id, hookBindingId: 'binding-' + id, hookToken: 'token-' + id, run: { runId: 'run-' + id }, retiredRuns: [], createdAt: 1, updatedAt: 1 })
const run = (s: AgentMuxAgentSession): AgentMuxRun => ({ ...s.run, kind: 'agent', nativeService: null, providerId: s.providerId,
  executorId: s.executorId, agentSessionId: s.agentSessionId, workspacePath: s.workspacePath, pid: 123, state: 'running',
  cols: 80, rows: 24, observedAt: 1, latestOutputBytes: 0, acceptedInputBytes: 0 })
async function fixture() {
  const store = new AgentMuxMemoryAgentSessionStore(), core = new AgentMuxClient({ store, providers: [] })
  cleanup.push(() => core.dispose())
  const inner = core as unknown as { registry: AgentMuxAgentSessionRegistry; publishSession(session: AgentMuxStoredAgentSession): void }
  const selected = session('selected-original'), unrelated = session('unrelated-original')
  await inner.registry.put(selected); await inner.registry.put(unrelated)
  vi.spyOn(core, 'connectRuntime').mockResolvedValue()
  const inventory = vi.spyOn(core, 'readAgentSessions').mockRejectedValue(new Error('Full Session inventory is not a scoped bootstrap.'))
  const listRuns = vi.spyOn(core, 'listRuns').mockRejectedValue(new Error('All Run enumeration is not a scoped process observation.'))
  const projection = vi.spyOn(core, 'runtimeProjection').mockRejectedValue(new Error('Full Runtime projection is not scoped.'))
  const exact = vi.spyOn(core, 'readAgentSession'), cuts = vi.spyOn(core.metadata, 'pendingIds')
  const subject = vi.spyOn(core, 'runtimeSubject').mockImplementation(async target => {
    expect(target.kind).toBe('agent-session')
    const s = target.kind === 'agent-session' ? await core.readAgentSession(target.agentSessionId) : null
    if (!s) throw Error('Exact selected Session not found')
    return { kind: 'agent', subjectId: s.agentSessionId, hostId: 'local', workspacePath: s.workspacePath,
      providerId: s.providerId, executorId: s.executorId, agentSession: s, run: run(s) } as AgentMuxRuntimeSubject
  })
  const owner = { runtimeId: 'original-runtime', ownerInstanceId: 'original-instance', protocolVersion: 2 as const,
    processId: 123, availability: 'connected' as const, ctxmux: null }
  const service = new AgentMuxHostedRuntimeService(core, null, () => owner)
  cleanup.push(() => service.dispose())
  const seen: AgentMuxClientEvent[] = []
  const port: AgentMuxHostedRpcPort = {
    call: async (method, params, context) => await service.call(method, params, context) as never,
    subscribe: async (method: string, params: unknown, handlers: { onInitial(value: unknown): void; onEvent(value: unknown): void; signal?: AbortSignal }) => {
      const reader = await service.subscribe(method, params, event => handlers.onEvent(event), handlers.signal ? { signal: handlers.signal } : {})
      handlers.onInitial(reader.initial); await reader.start?.()
      return { dispose: () => reader.dispose() }
    }
  }
  return { core, inner, store, selected, unrelated, service, port, owner, seen, inventory, listRuns, projection, exact, cuts, subject }
}
it('reads exact requested metadata and one original Run without inventory, global cuts, messages or history', async () => {
  const f = await fixture(), client = await connectHostedAgentMux({ rpc: f.port, sessions: 'summary', agentSessionIds: [f.selected.agentSessionId, 'missing-original'] })
  cleanup.push(() => client.dispose()); client.onEvent(event => f.seen.push(event), { observeMessages: false })
  expect(client.agentSessions().map(s => s.agentSessionId)).toEqual([f.selected.agentSessionId])
  expect(client.sessionObservationScope()).toEqual({ agentSessionIds: [f.selected.agentSessionId, 'missing-original'], missing: ['missing-original'], unavailable: [] })
  // The explicit public bootstrap and events opening share the same exact scope.
  const bootstrap = await f.port.call('runtime.bootstrap', { consumerId: 'selected-reader', fence: { runtimeId: f.owner.runtimeId, ownerInstanceId: f.owner.ownerInstanceId },
    sessions: 'summary', agentSessionIds: [f.selected.agentSessionId, 'missing-original'] })
  expect(bootstrap.sessions.map(session => session.agentSessionId)).toEqual([f.selected.agentSessionId])
  expect(bootstrap.sessionScope?.missing).toEqual(['missing-original'])
  await vi.waitFor(() => expect(f.subject).toHaveBeenCalledTimes(1))
  expect(f.exact.mock.calls.map(([id]) => id).sort()).toEqual(['missing-original', f.selected.agentSessionId, f.selected.agentSessionId])
  expect(f.inventory).not.toHaveBeenCalled(); expect(f.listRuns).not.toHaveBeenCalled(); expect(f.projection).not.toHaveBeenCalled(); expect(f.cuts).not.toHaveBeenCalled()
  const changed = { ...f.selected, updatedAt: 2 }
  await f.inner.registry.put(changed, f.selected.run); f.inner.publishSession(changed)
  await vi.waitFor(() => expect(client.agentSession(f.selected.agentSessionId).updatedAt).toBe(2))
  await f.inner.registry.put({ ...f.unrelated, updatedAt: 3 }, f.unrelated.run); f.inner.publishSession({ ...f.unrelated, updatedAt: 3 })
  await new Promise(resolve => setImmediate(resolve))
  expect(client.agentSessions().map(s => s.agentSessionId)).toEqual([f.selected.agentSessionId])
  expect(f.seen.some(e => e.type === 'agent-session' && e.session.agentSessionId === f.unrelated.agentSessionId)).toBe(false)
  const born = session('missing-original'); await f.inner.registry.put(born); f.inner.publishSession(born)
  await vi.waitFor(() => expect(client.agentSessions().map(s => s.agentSessionId)).toContain(born.agentSessionId))
  expect(client.sessionObservationScope()?.missing).toEqual([])
})
it('opens each exact Session once inside its publication queue, independent of unrelated metadata', async () => {
  const f = await fixture(), id = f.selected.agentSessionId
  const read = vi.spyOn(f.store, 'readMetadata')
  const deletion = vi.spyOn(f.store, 'readRecordDeletion')
  const resumed = vi.spyOn(f.inner.registry, 'readStartedResume')
  const subscribe = async () => {
    const stream = await f.service.subscribe('runtime.events', { consumerId: 'cut-reader',
      fence: { runtimeId: f.owner.runtimeId, ownerInstanceId: f.owner.ownerInstanceId },
      sessions: 'summary', agentSessionIds: [id, 'missing-original'] }, () => {})
    try { await stream.start?.() } finally { await stream.dispose() }
    expect(read.mock.calls.map(([key]) => key)).toEqual([id, 'missing-original'])
    expect(deletion.mock.calls.map(([key]) => key)).toEqual([id, id, 'missing-original', 'missing-original'])
    expect(resumed).toHaveBeenCalledTimes(1)
    expect(resumed.mock.calls[0]![0].agentSessionId).toBe(id)
  }
  await subscribe()
  for (let i = 0; i < 64; i++) await f.inner.registry.put(session('other-' + i))
  read.mockClear(); deletion.mockClear(); resumed.mockClear()
  await subscribe()
  expect(f.inventory).not.toHaveBeenCalled()
})

it.each(['row', 'resume'])('releases the original Session queue when an opening is cancelled during %s observation', async stage => {
  const f = await fixture(), id = f.selected.agentSessionId
  let started!: () => void, proceed!: () => void
  const entered = new Promise<void>(resolve => { started = resolve })
  const release = new Promise<void>(resolve => { proceed = resolve })
  const hold = async () => { started(); await release; return f.selected }
  if (stage === 'row') vi.spyOn(f.store, 'readMetadata').mockImplementationOnce(hold)
  else vi.spyOn(f.inner.registry, 'readStartedResume').mockImplementationOnce(hold)
  const controller = new AbortController(), emitted = vi.fn()
  const opening = f.service.subscribe('runtime.events', { consumerId: 'cancelled-reader',
    fence: { runtimeId: f.owner.runtimeId, ownerInstanceId: f.owner.ownerInstanceId },
    sessions: 'summary', agentSessionIds: [id] }, emitted, { signal: controller.signal })
  try {
    await entered
    controller.abort()
    await expect(opening).rejects.toBe(controller.signal.reason)
    const changed = { ...f.selected, updatedAt: 3 }
    const update = f.inner.registry.put(changed, f.selected.run)
    await vi.waitFor(() => expect(f.core.agentSession(id).updatedAt).toBe(changed.updatedAt))
    await update
  } finally { proceed() }
  expect((await f.core.readAgentSession(id))?.updatedAt).toBe(3)
  expect(emitted).not.toHaveBeenCalled()
})

it('keeps the actual started recovery and routes subsequent Run-only events to it', async () => {
  const f = await fixture(), id = f.selected.agentSessionId
  const currentRun = 'started-original-run'
  const resume = f.inner.registry.readStartedResume.bind(f.inner.registry)
  vi.spyOn(f.inner.registry, 'readStartedResume').mockImplementation(row =>
    row.agentSessionId === id ? Promise.resolve({ ...row, run: { runId: currentRun } }) : resume(row))
  const client = await connectHostedAgentMux({ rpc: f.port, sessions: 'summary', agentSessionIds: [id] })
  cleanup.push(() => client.dispose())
  expect(client.agentSession(id).run.runId).toBe(currentRun)
  const delivered: string[] = []
  client.onEvent(event => { if (event.type === 'agent-error') delivered.push(event.message) }, { observeMessages: false })
  const publishRun = (runId: string, message: string) => {
    const { publisher } = f.core as unknown as { publisher: { publish(event: AgentMuxClientEvent): void } }
    publisher.publish({ type: 'agent-error', code: 'RUNTIME_UNAVAILABLE', message,
      evidence: { source: 'agentmux', observedAt: 1, run: { runId } } })
  }
  publishRun(f.selected.run.runId, 'previous')
  publishRun(currentRun, 'current')
  await vi.waitFor(() => expect(delivered).toEqual(['current']))
})

it('does not replay a queued Session over definitive deletion at the closing check', async () => {
  const f = await fixture(), id = f.selected.agentSessionId, other = f.unrelated.agentSessionId
  let checks = 0
  vi.spyOn(f.store, 'readRecordDeletion').mockImplementation(async key => {
    if (key !== id || ++checks === 1) return null
    if (checks === 2) f.inner.publishSession(f.selected)
    return { operationId: 'original-deletion', retirementRevision: 'original', deletedAt: 3, phase: 'complete' }
  })
  const client = await connectHostedAgentMux({ rpc: f.port, sessions: 'summary', agentSessionIds: [id, other] })
  cleanup.push(() => client.dispose())
  const changed = { ...f.unrelated, updatedAt: 4 }
  await f.inner.registry.put(changed, f.unrelated.run); f.inner.publishSession(changed)
  await vi.waitFor(() => expect(client.agentSession(other).updatedAt).toBe(changed.updatedAt))
  expect(client.agentSessions().map(s => s.agentSessionId)).toEqual([other])
  expect(client.sessionObservationScope()).toMatchObject({ missing: [], unavailable: [{ agentSessionId: id, code: 'AGENT_SESSION_RECORD_DELETED' }] })
})

it('isolates a mismatched durable row while the selected peer and the original Run remain usable', async () => {
  const f = await fixture(), id = f.selected.agentSessionId, other = f.unrelated.agentSessionId
  const original = f.store.readMetadata.bind(f.store)
  const read = vi.spyOn(f.store, 'readMetadata').mockImplementation(key => original(key === id ? other : key))
  const client = await connectHostedAgentMux({ rpc: f.port, sessions: 'summary', agentSessionIds: [id, other] })
  cleanup.push(() => client.dispose())
  expect(client.agentSessions().map(s => s.agentSessionId)).toEqual([other])
  expect(client.sessionObservationScope()).toMatchObject({ missing: [], unavailable: [{ agentSessionId: id, code: 'AGENT_SESSION_STORE_READ_UNCONFIRMED' }] })
  expect(f.core.agentSession(id).run).toEqual(f.selected.run)
  read.mockRestore()
  const confirmed = { ...f.selected, updatedAt: 2 }
  await f.inner.registry.put(confirmed, f.selected.run); f.inner.publishSession(confirmed)
  await vi.waitFor(() => expect(client.agentSession(id).updatedAt).toBe(2))
  expect(client.sessionObservationScope()?.unavailable).toEqual([])
})

it('rejects another durable identity before resolving caller authority or inspecting its operation', async () => {
  const f = await fixture(), agentSessionId = f.selected.agentSessionId
  vi.spyOn(f.store, 'readMetadata').mockResolvedValue(f.unrelated)
  const error = { code: 'AGENT_SESSION_STORE_READ_UNCONFIRMED' }
  await expect(f.core.authorizeRetainedAgentCaller('unrelated', agentSessionId)).rejects.toMatchObject(error)
  await expect(f.core.inspectAgentInteractionOperation({ agentSessionId, operationId: 'original' })).rejects.toMatchObject(error)
})

it('keeps an explicitly empty scope empty and distinguishes missing from unavailable instead of using an all-Session fallback', async () => {
  const f = await fixture(), client = await connectHostedAgentMux({ rpc: f.port, sessions: 'summary', agentSessionIds: [] })
  cleanup.push(() => client.dispose())
  expect(client.agentSessions()).toEqual([]); expect(client.sessionObservationScope()).toEqual({ agentSessionIds: [], missing: [], unavailable: [] })
  expect(f.exact).not.toHaveBeenCalled(); expect(f.inventory).not.toHaveBeenCalled(); expect(f.subject).not.toHaveBeenCalled()
  f.exact.mockImplementation(async id => { if (id === 'unreadable-original') throw Error('Exact original metadata IO unavailable'); return null })
  const value = await f.service.bootstrap('summary', ['missing-original', 'unreadable-original'])
  expect(value.sessionScope).toMatchObject({ missing: ['missing-original'], unavailable: [{ agentSessionId: 'unreadable-original', message: 'Exact original metadata IO unavailable' }] })
  expect(() => parseHostedBootstrap(value, 'summary', ['missing-original', 'unreadable-original'])).not.toThrow()
  expect(() => parseHostedBootstrap(value, 'summary', ['some-other-original'])).toThrow()
})
it('delivers original input receipts only to the selected Session reader', async () => {
  const f = await fixture(), client = await connectHostedAgentMux({ rpc: f.port, sessions: 'summary', agentSessionIds: [f.selected.agentSessionId] })
  cleanup.push(() => client.dispose())
  client.onEvent(event => f.seen.push(event), { observeMessages: false })
  await vi.waitFor(() => expect(f.subject).toHaveBeenCalled())
  const receipt = (original: AgentMuxStoredAgentSession) => {
    const key = { kind: 'prompt' as const, agentSessionId: original.agentSessionId, expectedRun: original.run, submissionId: 'original-input' }
    const ref = { key, waitGeneration: 1 }
    return { key, ref, persistence: 'confirmed' as const, control: { ref, state: 'enabled' as const, at: 1 },
      admission: null, status: 'waiting' as const, observation: 'owned' as const }
  }
  const publish = (f.core as unknown as { publisher: { publish(event: AgentMuxClientEvent): void } }).publisher
  publish.publish({ type: 'agent-input', receipt: receipt(f.unrelated) })
  const original = receipt(f.selected)
  publish.publish({ type: 'agent-input', receipt: original })
  await vi.waitFor(() => expect(f.seen.filter(event => event.type === 'agent-input')).toEqual([{ type: 'agent-input', receipt: original }]))
  expect(f.inventory).not.toHaveBeenCalled(); expect(f.listRuns).not.toHaveBeenCalled()
})
it('the actual producer visits only SID-indexed scoped readers for unrelated and related metadata updates', async () => {
  const f = await fixture(), frames = Array.from({ length: 64 }, () => 0), subscriptions = []
  for (let i = 0; i < frames.length; i++) {
    const original = session('member-' + i); await f.inner.registry.put(original)
    const read = await f.service.subscribe('runtime.events', { consumerId: 'scope-reader-' + i,
      fence: { runtimeId: f.owner.runtimeId, ownerInstanceId: f.owner.ownerInstanceId }, sessions: 'summary', agentSessionIds: [original.agentSessionId] }, () => { frames[i] = frames[i]! + 1 })
    subscriptions.push(read); cleanup.push(() => read.dispose()); await read.start?.()
  }
  const consumers = (f.service as unknown as { consumers: Map<string, {events: {closed:boolean}}> }).consumers
  const visits = [...consumers.values()].map(consumer => vi.spyOn(consumer.events, 'closed', 'get'))
  frames.fill(0); for (const spy of visits) spy.mockClear()
  const published = vi.fn()
  const release = f.core.onEvent(event => { if (event.type === 'agent-session' && event.session.agentSessionId === f.unrelated.agentSessionId) published() }, { observeMessages: false })
  cleanup.push(release)
  await f.inner.registry.put({ ...f.unrelated, updatedAt: 3 }, f.unrelated.run); f.inner.publishSession({ ...f.unrelated, updatedAt: 3 })
  await vi.waitFor(() => expect(published).toHaveBeenCalled())
  expect(frames.reduce((sum, value) => sum + value, 0)).toBe(0)
  expect(visits.reduce((sum, spy) => sum + spy.mock.calls.length, 0), 'unrelated metadata must not walk every scoped reader and filter afterward').toBe(0)
  const target = session('member-32'), changed = { ...target, updatedAt: 4 }
  await f.inner.registry.put(changed, target.run); f.inner.publishSession(changed)
  await vi.waitFor(() => expect(frames[32]).toBeGreaterThan(0))
  expect(visits[32]!.mock.calls.length, 'positive guard: the original selected reader was actually visited').toBeGreaterThan(0)
  expect(visits.filter((_, i) => i !== 32).reduce((sum, spy) => sum + spy.mock.calls.length, 0)).toBe(0)
  expect(f.inventory).not.toHaveBeenCalled()
})
