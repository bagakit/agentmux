import { withInteractionOperation } from './fixtures/interaction-client.js'
import { fixtureEpoch as reshapeFixtureEpoch } from './helpers/fixture-values.js'
import { fixturePath } from './helpers/fixture-values.js'
import { BUILT_IN_AGENT_PROVIDERS } from '../src/agent-provider.js'
import { normalizeNativeHook, type AgentNativeHookSpecification } from '../src/hook-normalizer.js'
import { agentPromptCondition } from '../src/agent-prompt-condition.js'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore, AgentMuxMemoryAgentSessionStore, loadAgentSessions, normalizeStoredAgentSession, type AgentMuxAgentSessionStore } from '../src/agent-session-store.js'
import type { AgentMuxAgentSessionRegistry } from '../src/agent-session-registry.js'
import type { AgentMuxAcpBridge } from '../src/acp-adapter.js'
import type { CtxmuxAdapterEvent, CtxmuxAdapterRun } from '../src/ctxmux-run-adapter.js'
import type { AgentScreenEvidenceStore } from '../src/screen-evidence.js'
import type { AgentMuxAcpEvent, AgentMuxClientEvent, AgentMuxRunInputData, AgentMuxStoredAgentSession, AgentStatus, NativeHookEnvelope } from '../src/types.js'

const clients: AgentMuxClient[] = []
const directories: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(clients.splice(0).map((client) => client.dispose()))
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
  vi.unstubAllEnvs()
})

function session(status?: AgentStatus): AgentMuxStoredAgentSession {
  return {
    kind: 'agent', agentSessionId: 'entry-agent', providerId: 'codex', executorId: 'codex',
    hostId: 'local', workspacePath: fixturePath("repo"), run: { runId: 'entry-run' }, retiredRuns: [],
    hookBindingId: 'entry-binding', hookToken: 'entry-token',
    createdAt: reshapeFixtureEpoch(0, 0, 1), updatedAt: Math.max(1, status?.observedAt ?? 0), ...(status ? { semanticStatus: status } : {})
  }
}

function done(stateEnteredAt?: number): AgentStatus {
  return { state: 'done', source: 'native-hook', observedAt: reshapeFixtureEpoch(0, 0, 100),
    ...(stateEnteredAt === undefined ? {} : { stateEnteredAt }), detail: 'Stop' }
}

type Input = { operationId: string; expectedByte: number; data: AgentMuxRunInputData }
type Ack = { run: CtxmuxAdapterRun; appliedByteRange: { startByte: number; endByte: number } }
type Internals = {
  connected: boolean
  registry: AgentMuxAgentSessionRegistry
  kernel: {
    isConnected(): boolean
    identity(): { daemonInstanceId: string }
    status(runId: string): Promise<CtxmuxAdapterRun>
    input(runId: string, input: Input): Promise<Ack>
    openInput(runId: string): Promise<import('../src/ctxmux-run-adapter.js').CtxmuxAdapterInputChannel>
  }
  acp: AgentMuxAcpBridge
  screenEvidence: AgentScreenEvidenceStore
  acceptHookEvent(envelope: NativeHookEnvelope, signal: AbortSignal): Promise<void>
  acceptKernelEvent(event: CtxmuxAdapterEvent): void
  persistActivityBoundary(session: AgentMuxStoredAgentSession, boundary: 'lost' | 'restored', at: number): Promise<void>
}

async function harness(initial = session(), store: AgentMuxAgentSessionStore = new AgentMuxMemoryAgentSessionStore(), seed = true) {
  const runtimeRoot = await mkdtemp(join(tmpdir(), 'amux-state-entry-'))
  directories.push(runtimeRoot)
  for (const key of Object.keys(process.env)) if (/^(AGENTMUX_|CTXMUX_)/u.test(key)) vi.stubEnv(key, undefined)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', runtimeRoot)
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(runtimeRoot, 'state'))
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(runtimeRoot, 'messages.ndjson'))
  if (seed) await store.compareAndSwap(null, initial)
  // A state-entry fixture declares its own completed/start protocol. Codex Stop
  // is pre-veto; its real task_complete authority is tested separately.
  const hook: AgentNativeHookSpecification = { nativeHandle: { sessionIdKeys: ['session_id'] }, nativeTurnIdKeys: ['turn_id'], rules: [
    { events: ['Stop'], state: 'done', lifecycleEvent: 'turn-end' },
    { events: ['SessionStart'], state: 'working', lifecycleEvent: 'session-start' },
    { events: ['UserPromptSubmit'], state: 'working', lifecycleEvent: 'user-prompt-submit' },
    { events: ['TurnStart'], state: 'working', lifecycleEvent: 'turn-start' },
    { events: ['PreToolUse'], state: 'working', lifecycleEvent: 'tool-use-start' },
    { events: ['PostToolUse'], state: 'working', lifecycleEvent: 'tool-use-end' }
  ] }
  const client = new AgentMuxClient({ store, providers: BUILT_IN_AGENT_PROVIDERS.map(provider => {
    if (provider.id !== 'codex') return provider
    const { observeSessionStatus: _nativeObserver, ...contribution } = provider
    return { ...contribution,
    hook, normalizeHook: (envelope, context) => normalizeNativeHook(hook, envelope, context),
    planInteractionResponse: () => ({ data: '1' }),
    // The fake Runtime PID has no OS record. This unit seam supplies the Provider's
    // exact discovery witness; session-status-authority separately exercises real OS discovery.
    discoverNativeSession: async () => ({ handle: { kind: 'provider' as const, providerId: 'codex', sessionId: 'native-entry' }, assertCurrent: async () => {} })
  } }) })
  clients.push(client)
  const inner = client as unknown as Internals
  await inner.registry.load('local')
  inner.connected = true
  let cursor = 0
  const writes: Array<{ runId: string; operationId: string; expectedByte: number; data: AgentMuxRunInputData }> = []
  const accepted = new Map<string, Ack>()
  let beforeAck: (() => Promise<void>) | undefined
  const run = (): CtxmuxAdapterRun => ({
    nativeService: null,
    runId: 'entry-run', lifecycleOperationId: null, program: 'codex', args: [], workspacePath: fixturePath("repo"),
    pid: 123, state: { type: 'running' }, cols: 80, rows: 24,
    latestOutputBytes: 0, firstAvailableByte: 0, acceptedInputBytes: cursor
  })
  inner.kernel.isConnected = () => true
  inner.kernel.identity = () => ({ daemonInstanceId: 'entry-daemon' })
  inner.kernel.status = async () => run()
  inner.kernel.input = async (runId, input) => {
    const prior = accepted.get(input.operationId)
    if (prior) return prior
    writes.push({ runId, ...input })
    cursor = input.expectedByte + (typeof input.data === 'string' ? Buffer.byteLength(input.data) : input.data.byteLength)
    const receipt = { run: run(), appliedByteRange: { startByte: input.expectedByte, endByte: cursor } }
    accepted.set(input.operationId, receipt)
    await beforeAck?.()
    return receipt
  }
  let rawId = 0
  inner.kernel.openInput = async runId => ({ run: run(), waitWritable: async () => {},
    input: data => inner.kernel.input(runId, { operationId: `ordinary-${++rawId}`, expectedByte: cursor, data }) })
  vi.spyOn(inner.screenEvidence, 'wait').mockResolvedValue(0)
  const events: AgentMuxClientEvent[] = []
  client.onEvent((event) => { events.push(event) })
  const feed = async (eventName: string, receiptId = `receipt-${events.length}`, nativeTurnId?: string) => inner.acceptHookEvent({
    receiptId, agentSessionId: 'entry-agent', runId: 'entry-run', providerId: 'codex',
    eventName, payload: { hook_event_name: eventName, session_id: 'native-entry', ...(nativeTurnId ? { turn_id: nativeTurnId } : {}) }
  }, AbortSignal.timeout(5_000))
  const stored = async () => (await loadAgentSessions(store))[0]!
  return { client, inner, store, writes, events, feed, stored,
    beforeAck: (callback?: () => Promise<void>) => { beforeAck = callback },
    submit: (operationId: string) => client.submitAgentPrompt({ ...agentPromptCondition(client.agentSession('entry-agent')), agentSessionId: 'entry-agent', operationId, prompt: 'hello' })
  }
}

it('public Hook state keeps its first entry time across repeated native receipts and metadata reads', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(0, 0, 1_000))
  const h = await harness()
  await h.feed('Stop', 'stop-one')
  expect(h.client.agentSession('entry-agent').semanticStatus).toMatchObject({
    state: 'done', source: 'native-hook', observedAt: reshapeFixtureEpoch(0, 0, 1_000), stateEnteredAt: reshapeFixtureEpoch(0, 0, 1_000)
  })
  clock.mockReturnValue(reshapeFixtureEpoch(0, 0, 2_000))
  await h.feed('Stop', 'stop-two')
  expect((await h.client.statusAgent('entry-agent')).session.semanticStatus).toMatchObject({
    state: 'done', observedAt: reshapeFixtureEpoch(0, 0, 2_000), stateEnteredAt: reshapeFixtureEpoch(0, 0, 1_000)
  })
  h.inner.acceptKernelEvent({ type: 'data', runId: 'entry-run', startByte: 0, endByte: 3, dataBytes: Buffer.from('out'), data: 'out' })
  await expect(h.client.sessionHistoryPage('entry-agent', { limit: 10 }))
    .rejects.toThrow('The configured native read helper could not start.')
  expect((await h.stored()).semanticStatus?.stateEnteredAt).toBe(reshapeFixtureEpoch(0, 0, 1_000))
  expect(h.events.filter((event) => event.type === 'terminal-output').map((event) => event.data)).toEqual(['out'])
  expect(h.writes).toEqual([])
})

it('same-state native receipts never backfill a missing entry time in an old record', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(0, 0, 2_000))
  const h = await harness(session(done()))
  await h.feed('Stop')
  expect(h.client.agentSession('entry-agent').semanticStatus).toEqual({
    state: 'done', source: 'native-hook', observedAt: reshapeFixtureEpoch(0, 0, 2_000), detail: 'Stop', currentActivityRevision: 1, evidenceRevision: 1
  })
  expect((await h.stored()).semanticStatus?.stateEnteredAt).toBeUndefined()
})

it('actual new semantic transitions establish distinct entry times through native Hook input', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(0, 0, 2_000))
  const h = await harness(session(done(100)))
  await h.feed('UserPromptSubmit')
  expect(h.client.agentSession('entry-agent').semanticStatus).toMatchObject({ state: 'working', stateEnteredAt: reshapeFixtureEpoch(0, 0, 2_000) })
  clock.mockReturnValue(reshapeFixtureEpoch(0, 0, 3_000))
  await h.feed('Stop')
  expect((await h.stored()).semanticStatus).toMatchObject({ state: 'done', stateEnteredAt: reshapeFixtureEpoch(0, 0, 3_000) })
})

it('ACP binding events use the same semantic entry owner and preserve same-state unknown', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(0, 0, 1_000))
  const h = await harness(session({ state: 'done', source: 'acp', observedAt: reshapeFixtureEpoch(0, 0, 100) }))
  let emit!: (event: AgentMuxAcpEvent) => void
  await h.inner.acp.bind('entry-agent', {
    adapterId: 'entry-adapter', sessionId: 'native-entry',
    onEvent: (listener) => { emit = listener; return () => {} },
    respondPermission: async () => {}, close: async () => {}
  }, h.client.agentSession('entry-agent').run)
  const feed = async (state: 'done' | 'working') => {
    emit({ type: 'status', state })
    const bound = (h.inner.acp as unknown as { bindings: Map<string, { eventTail: Promise<void> }> }).bindings.get('entry-agent')!
    await bound.eventTail
  }
  await feed('done')
  expect(h.client.agentSession('entry-agent').semanticStatus).toEqual({ state: 'done', source: 'acp', observedAt: reshapeFixtureEpoch(0, 0, 1_000), currentActivityRevision: 1, evidenceRevision: 1 })
  clock.mockReturnValue(reshapeFixtureEpoch(0, 0, 2_000))
  await feed('working')
  clock.mockReturnValue(reshapeFixtureEpoch(0, 0, 3_000))
  await feed('working')
  expect((await h.stored()).semanticStatus).toEqual({ state: 'working', source: 'acp', observedAt: reshapeFixtureEpoch(0, 0, 3_000), stateEnteredAt: reshapeFixtureEpoch(0, 0, 2_000), currentActivityRevision: 3, evidenceRevision: 3 })
  clock.mockReturnValue(reshapeFixtureEpoch(0, 0, 4_000))
  await feed('done')
  expect(h.client.agentSession('entry-agent').semanticStatus?.stateEnteredAt).toBe(reshapeFixtureEpoch(0, 0, 4_000))
})

it('the file owner and a fresh public client preserve known and unknown entry facts', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(0, 0, 2_000))
  const directory = await mkdtemp(join(tmpdir(), 'agent-state-entry-'))
  directories.push(directory)
  const path = join(directory, 'sessions.json')
  const first = await harness(session(done(100)), new AgentMuxFileAgentSessionStore(path))
  await first.feed('Stop')
  const second = await harness(session(), new AgentMuxFileAgentSessionStore(path), false)
  expect(second.client.agentSessions().map((entry) => entry.semanticStatus?.stateEnteredAt)).toEqual([reshapeFixtureEpoch(0, 0, 100)])
  await second.client.writeAgent({ agentSessionId: 'entry-agent', expectedRun: second.client.agentSession('entry-agent').run, data: '\u001b[0n', source: 'user' })
  const third = await harness(session(), new AgentMuxFileAgentSessionStore(path), false)
  expect(third.client.agentSession('entry-agent').semanticStatus).toEqual({
    state: 'done', source: 'native-hook', observedAt: reshapeFixtureEpoch(0, 0, 2_000), detail: 'Stop', stateEnteredAt: reshapeFixtureEpoch(0, 0, 100), currentActivityRevision: 1, evidenceRevision: 1
  })
  expect(second.writes.map((input) => input.data)).toEqual(['\u001b[0n'])
})

it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '100'])('rejects invalid persisted entry time %s without inventing one', (value) => {
  expect(() => normalizeStoredAgentSession({ ...session(done()), semanticStatus: { ...done(), stateEnteredAt: value } }))
    .toThrow('semanticStatus.stateEnteredAt is invalid')
})

it('first typed claim invalidates idle evidence before payload and retry does not consume a later done epoch', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(0, 0, 1_000))
  const h = await harness(session(done(100)))
  const entryTimesAtInput: Array<number | undefined> = []
  h.beforeAck(async () => { entryTimesAtInput.push(h.client.agentSession('entry-agent').semanticStatus?.stateEnteredAt) })
  await h.submit('first-execution')
  expect(entryTimesAtInput).toEqual([undefined, undefined])
  expect(h.writes.map((input) => input.data)).toEqual(['\u001b[200~hello\u001b[201~', '\r'])
  expect((await h.stored()).promptCompletionAdmission).toMatchObject({ submissionId: 'first-execution', completionId: JSON.stringify(['entry-run', 100]) })
  clock.mockReturnValue(reshapeFixtureEpoch(0, 0, 2_000))
  await h.feed('UserPromptSubmit')
  clock.mockReturnValue(reshapeFixtureEpoch(0, 0, 3_000))
  await h.feed('Stop')
  await h.submit('first-execution')
  expect(h.client.agentSession('entry-agent').semanticStatus?.stateEnteredAt).toBe(reshapeFixtureEpoch(0, 0, 3_000))
  expect(h.writes.map((input) => input.data)).toEqual(['\u001b[200~hello\u001b[201~', '\r'])
})

it.each(['Hook', 'ACP'] as const)('%s retains a distinct direct done after typed input without counting repeated deliveries', async protocol => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000)
  const h = await harness()
  const sid = 'entry-agent'
  let emit!: (event: AgentMuxAcpEvent) => void
  if (protocol === 'ACP') {
    await h.inner.acp.bind(sid, { adapterId: 'entry-adapter', sessionId: 'native-entry',
      onEvent: listener => { emit = listener; return () => {} }, respondPermission: async () => {}, close: async () => {}
    }, h.client.agentSession(sid).run)
  }
  const finish = async (at: number, receipt: string) => {
    clock.mockReturnValue(at)
    if (protocol === 'Hook') return h.feed('Stop', receipt)
    emit({ type: 'status', state: 'done' })
    await (h.inner.acp as unknown as { bindings: Map<string, { eventTail: Promise<void> }> }).bindings.get(sid)!.eventTail
  }
  const deliveries = async () => (await h.client.sessionTimeline(sid)).items.flatMap(({ activityState }) =>
    activityState && 'state' in activityState && activityState.state === 'done' ? [activityState.stateEnteredAt] : [])
  await finish(1_000, 'first')
  await finish(1_500, 'first-repeat')
  expect(await deliveries()).toEqual([1_000])
  clock.mockReturnValue(2_000)
  await h.submit('second-turn')
  expect((await h.stored()).semanticStatus?.idleEvidenceConsumed).toBe(true)
  await finish(3_000, 'second')
  await finish(3_500, 'second-repeat')
  expect((await h.stored()).semanticStatus).toMatchObject({ state: 'done', stateEnteredAt: 3_000, observedAt: 3_500 })
  expect(await deliveries()).toEqual([1_000, 3_000])
  if (protocol === 'Hook') {
    clock.mockReturnValue(3_600)
    await h.submit('third-turn')
    await finish(3_700, 'first')
    expect((await h.stored()).semanticStatus?.idleEvidenceConsumed).toBe(true)
    expect(await deliveries()).toEqual([1_000, 3_000])
  }
  await h.inner.persistActivityBoundary(await h.stored(), 'lost', 4_000)
  await h.inner.persistActivityBoundary(await h.stored(), 'restored', 4_100)
  expect((await h.stored()).activityCommit?.priorTasks?.map(item => item.createdAt)).toEqual([3_000])
  expect(await h.store.readSessionDirectory('local')).toMatchObject([{ retainedTaskActivityAt: 3_000, retainedTaskCompletedAt: 3_000 }])
})

it('a failed typed input leaves unknown idle evidence without claiming working or acceptance', async () => {
  const h = await harness(session(done(100)))
  h.inner.kernel.input = async () => { throw new Error('input unavailable') }
  await expect(h.submit('failed-execution')).rejects.toThrow('input unavailable')
  expect(h.client.agentSession('entry-agent').semanticStatus).toEqual({ ...done(), idleEvidenceConsumed: true, currentActivityRevision: 1 })
  expect((await h.stored()).promptCompletionAdmission?.submissionId).toBe('failed-execution')
  expect(h.writes).toEqual([])
})

it.each(['claim', 'new turn', 'native start'] as const)('rechecks an earlier Hook against a concurrent %s at commit', async later => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(1))
  const fixture = await harness()
  await fixture.feed('Stop', 'original')
  const original = await fixture.stored()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const update = fixture.inner.registry.updateWithTimeline.bind(fixture.inner.registry)
  const commit = vi.spyOn(fixture.inner.registry, 'updateWithTimeline').mockImplementationOnce(async (...args) => {
    await gate
    return update(...args)
  })
  clock.mockReturnValue(reshapeFixtureEpoch(1, 1))
  const old = fixture.feed('Stop', 'delayed-original')
  try {
    await expect.poll(() => commit.mock.calls.length).toBe(1)
    clock.mockReturnValue(reshapeFixtureEpoch(1, 2))
    if (later !== 'native start') await fixture.submit('next-input')
    if (later !== 'claim') {
      clock.mockReturnValue(reshapeFixtureEpoch(1, 3))
      await fixture.feed('UserPromptSubmit', 'next-start', later === 'new turn' ? 'next' : undefined)
    }
    const claimed = await fixture.stored()
    if (later !== 'native start') expect(claimed.promptCompletionAdmission).toMatchObject({ submissionId: 'next-input', acknowledged: true })
    if (later === 'claim') expect(claimed.semanticStatus?.idleEvidenceConsumed).toBe(true)
    const count = fixture.events.filter(event => event.type === 'agent-status').length
    release()
    await old
    const after = await fixture.stored()
    expect(after.semanticStatus).toEqual(claimed.semanticStatus)
    expect(after.hookReceipt).toEqual(claimed.hookReceipt)
    expect(after.terminalPromptReadiness).toEqual(claimed.terminalPromptReadiness)
    expect(after.promptCompletionAdmission).toEqual(claimed.promptCompletionAdmission)
    expect(after.activityCommit).toEqual(claimed.activityCommit)
    expect(fixture.events.filter(event => event.type === 'agent-status')).toHaveLength(count)
    expect(fixture.client.agentSession('entry-agent')).not.toHaveProperty('retainedTaskIdle')
    expect((await fixture.client.statusAgent('entry-agent')).observation.semantic).toBe(later === 'claim' ? 'unknown' : 'active')
    const completed = original.semanticStatus!.stateEnteredAt
    expect(await fixture.client.sessionDirectory('local')).toMatchObject([{ retainedTaskCompletedAt: completed }])
    const records = (await fixture.client.sessionTimeline('entry-agent')).items
    expect(records.filter(item => item.activityState && 'state' in item.activityState && item.activityState.state === 'done')).toHaveLength(1)
    clock.mockReturnValue(reshapeFixtureEpoch(1, 4))
    await fixture.feed('Stop', 'next-end', 'next')
    expect(fixture.client.agentSession('entry-agent')).toMatchObject({ retainedTaskIdle: true,
      semanticStatus: { state: 'done', nativeTurnId: 'next', stateEnteredAt: Date.now() } })
    expect(fixture.writes.map(input => input.data)).toEqual(later === 'native start' ? [] : ['\u001b[200~hello\u001b[201~', '\r'])
  } finally {
    release()
    await old
  }
})

it.each([
  ['Stop', 'UserPromptSubmit'],
  ['Stop', 'TurnStart'],
  ['UserPromptSubmit', 'UserPromptSubmit']
])('preserves a new turn from %s through %s when a tool replaces the start receipt', async (initial, start) => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(1))
  const owner = await harness()
  await owner.feed(initial, 'first')
  const delayed = await harness(session(), owner.store, false)
  const before = await delayed.stored()
  const history = vi.spyOn(delayed.store, 'loadTimeline')
  const update = delayed.inner.registry.updateWithTimeline.bind(delayed.inner.registry)
  let active!: AgentMuxStoredAgentSession
  vi.spyOn(delayed.inner.registry, 'updateWithTimeline').mockImplementationOnce(async (...args) => {
    await owner.feed(start, 'next-start')
    await owner.feed('PreToolUse', 'next-tool')
    active = await owner.stored()
    return update(...args)
  })
  clock.mockReturnValue(reshapeFixtureEpoch(1, 1))
  await delayed.feed('Stop', 'delayed-end')
  expect(active.hookReceipt).toMatchObject({ id: 'next-tool', lifecycleEvent: 'tool-use-start' })
  expect(active.semanticStatus).toMatchObject({ state: 'working', observedAt: Date.now() })
  if (initial === 'UserPromptSubmit') expect(active.activityCommit).toEqual(before.activityCommit)
  const saved = await delayed.stored()
  expect(saved.semanticStatus).toEqual(active.semanticStatus)
  expect(saved.hookReceipt).toEqual(active.hookReceipt)
  expect(saved.activityCommit).toEqual(active.activityCommit)
  expect(saved.terminalPromptReadiness).toBeUndefined()
  expect(delayed.events.filter(event => event.type === 'agent-status')).toEqual([])
  expect(delayed.client.agentSession('entry-agent').semanticStatus).toEqual(active.semanticStatus)
  expect(history).not.toHaveBeenCalled()
  clock.mockReturnValue(reshapeFixtureEpoch(1, 2))
  await delayed.feed('Stop', 'next-end')
  expect(delayed.client.agentSession('entry-agent')).toMatchObject({ retainedTaskIdle: true,
    semanticStatus: { state: 'done', stateEnteredAt: Date.now() }, hookReceipt: { id: 'next-end' } })
})

it.each([
  { initial: 'UserPromptSubmit', event: 'PreToolUse', turn: undefined },
  { initial: 'Stop', event: 'PreToolUse', turn: 'current' },
  { initial: 'Stop', event: 'SessionStart', turn: undefined }
])('allows the current Stop after another owner records $event following $initial', async ({ initial, event, turn }) => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(1))
  const owner = await harness()
  await owner.feed(initial, 'first')
  const delayed = await harness(session(), owner.store, false)
  clock.mockReturnValue(reshapeFixtureEpoch(1, 1))
  if (turn) await owner.feed('UserPromptSubmit', 'current-start', turn)
  await owner.feed(event, 'current-activity', turn)
  expect((await owner.stored()).hookReceipt?.id).toBe('current-activity')
  clock.mockReturnValue(reshapeFixtureEpoch(1, 2))
  await delayed.feed('Stop', 'current-end', turn)
  expect(await delayed.stored()).toMatchObject({ hookReceipt: { id: 'current-end' },
    terminalPromptReadiness: { source: 'native-stop', id: 'current-end' }, semanticStatus: { state: 'done', stateEnteredAt: Date.now() } })
  expect(delayed.client.agentSession('entry-agent').retainedTaskIdle).toBe(true)
})

it.each(['receipt', 'turn'])('keeps consumed idle sealed against a duplicate identified by %s', async identity => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(1))
  const fixture = await harness()
  const turn = identity === 'turn' ? 'previous' : undefined
  await fixture.feed('Stop', 'first', turn)
  clock.mockReturnValue(reshapeFixtureEpoch(1, 1))
  await fixture.feed('Stop', 'duplicate', turn)
  clock.mockReturnValue(reshapeFixtureEpoch(1, 2))
  await fixture.submit('next-input')
  const consumed = await fixture.stored()
  expect(consumed.semanticStatus?.idleEvidenceConsumed).toBe(true)
  clock.mockReturnValue(reshapeFixtureEpoch(1, 3))
  await fixture.feed('Stop', identity === 'receipt' ? 'duplicate' : 'different-receipt', turn)
  const after = await fixture.stored()
  expect(after.semanticStatus).toEqual(consumed.semanticStatus)
  expect(after.terminalPromptReadiness).toEqual(consumed.terminalPromptReadiness)
  expect(after.activityCommit).toEqual(consumed.activityCommit)
  clock.mockReturnValue(reshapeFixtureEpoch(1, 4))
  await fixture.feed('Stop', 'new-end', 'next')
  expect((await fixture.stored()).semanticStatus).toMatchObject({ nativeTurnId: 'next', stateEnteredAt: Date.now() })
  clock.mockReturnValue(reshapeFixtureEpoch(1, 5))
  await fixture.feed('Stop', 'third-end', 'third')
  expect((await fixture.stored()).semanticStatus).toMatchObject({ nativeTurnId: 'third', stateEnteredAt: Date.now() })
})

it('keeps a genuine direct completion that arrives before its own input ACK', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(1))
  const fixture = await harness()
  await fixture.feed('Stop', 'first', 'previous')
  clock.mockReturnValue(reshapeFixtureEpoch(1, 1))
  fixture.beforeAck(async () => {
    if (fixture.writes.length !== 2) return
    clock.mockReturnValue(reshapeFixtureEpoch(1, 2))
    await fixture.feed('Stop', 'second', 'next')
  })
  await fixture.submit('next-input')
  const saved = await fixture.stored()
  expect(saved.promptCompletionAdmission).toMatchObject({ acknowledged: true, submissionId: 'next-input' })
  expect(saved.semanticStatus).toMatchObject({ state: 'done', nativeTurnId: 'next', stateEnteredAt: reshapeFixtureEpoch(1, 2) })
  expect(saved.semanticStatus?.idleEvidenceConsumed).toBeUndefined()
  expect(fixture.client.agentSession('entry-agent').retainedTaskIdle).toBe(true)
  expect(fixture.writes).toHaveLength(2)
})

it('checks the exact captured receipt before accepting a same-state end outside the retained window', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(1))
  const fixture = await harness()
  for (const [index, turn] of ['first', 'second', 'third'].entries()) {
    clock.mockReturnValue(reshapeFixtureEpoch(1, index * 2))
    await fixture.feed('UserPromptSubmit', `start-${turn}`)
    clock.mockReturnValue(reshapeFixtureEpoch(1, index * 2 + 1))
    await fixture.feed('Stop', turn)
  }
  const current = await fixture.stored()
  const lookup = vi.spyOn(fixture.store, 'hasCapturedActivity')
  const scan = vi.spyOn(fixture.store, 'loadTimeline')
  clock.mockReturnValue(reshapeFixtureEpoch(1, 6))
  await fixture.feed('Stop', 'first')
  expect((await fixture.stored()).semanticStatus).toEqual(current.semanticStatus)
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(scan).not.toHaveBeenCalled()
})

it('rechecks the same Run after another owner commits a new input claim', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(1))
  const sender = await harness()
  await sender.feed('Stop', 'first')
  const delayed = await harness(session(), sender.store, false)
  const scan = vi.spyOn(delayed.inner.registry, 'load')
  clock.mockReturnValue(reshapeFixtureEpoch(1, 1))
  await sender.submit('next-input')
  const consumed = await sender.stored()
  expect(consumed.semanticStatus?.idleEvidenceConsumed).toBe(true)
  expect(delayed.client.agentSession('entry-agent').retainedTaskIdle).toBe(true)
  clock.mockReturnValue(reshapeFixtureEpoch(1, 2))
  await delayed.feed('Stop', 'late-original')
  const after = await delayed.stored()
  expect(after.semanticStatus).toEqual(consumed.semanticStatus)
  expect(after.promptCompletionAdmission).toEqual(consumed.promptCompletionAdmission)
  expect(after.terminalPromptReadiness).toEqual(consumed.terminalPromptReadiness)
  expect(delayed.client.agentSession('entry-agent')).not.toHaveProperty('retainedTaskIdle')
  expect(scan).not.toHaveBeenCalled()
  expect(delayed.writes).toEqual([])
})

it.each([true, false])('deduplicates a displaced completion during a history write failure with typed input %s', async typed => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(1))
  const root = await mkdtemp(join(tmpdir(), 'agent-activity-'))
  directories.push(root)
  const file = join(root, 'sessions.sqlite')
  const fixture = await harness(session(), new AgentMuxFileAgentSessionStore(file))
  const database = new DatabaseSync(file)
  try {
    database.exec(`CREATE TRIGGER fail_activity BEFORE INSERT ON captured_record_versions
      WHEN instr(NEW.record_id, 'activity-state') > 0 BEGIN SELECT RAISE(ABORT, 'failed activity append'); END`)
    await fixture.feed('UserPromptSubmit', 'first-working')
    clock.mockReturnValue(reshapeFixtureEpoch(1, 1))
    await fixture.feed('Stop', 'missing-end')
    const first = (await fixture.stored()).activityCommit!.latest
    clock.mockReturnValue(reshapeFixtureEpoch(1, 2))
    if (typed) await fixture.submit('next-input')
    clock.mockReturnValue(reshapeFixtureEpoch(1, 3))
    await fixture.feed('UserPromptSubmit', 'next-working')
    if (!typed) await fixture.inner.persistActivityBoundary(await fixture.stored(), 'lost', Date.now())
    const latest = await fixture.stored()
    expect(latest.activityCommit?.pending).toBeDefined()
    expect(latest.activityCommit?.pending?.id).not.toBe(first.id)
    expect(latest.activityCommit?.latestCommitted).toBe(false)
    expect(latest.activityCommit?.priorTasks?.map(item => item.id)).toContain(first.id)
    expect(fixture.events).toContainEqual(expect.objectContaining({ type: 'agent-error', code: 'AGENT_WORK_HISTORY_PERSIST_FAILED' }))
    database.exec('DROP TRIGGER fail_activity')
    expect(await fixture.store.hasCapturedActivity('entry-agent', first.id)).toBe(false)
    clock.mockReturnValue(reshapeFixtureEpoch(1, 4))
    await fixture.feed('Stop', 'missing-end')
    const recovered = await fixture.stored()
    expect(recovered.semanticStatus).toEqual(latest.semanticStatus)
    expect(recovered.hookReceipt).toEqual(latest.hookReceipt)
    expect(recovered.activityCommit?.latestCommitted).toBe(true)
    expect(await fixture.store.hasCapturedActivity('entry-agent', first.id)).toBe(false)
    expect(await fixture.client.sessionDirectory('local')).toMatchObject([{ retainedTaskCompletedAt: first.createdAt }])
    expect((await fixture.client.sessionTimeline('entry-agent')).items.filter(item => item.activityState).map(item => item.id))
      .toEqual([latest.activityCommit!.pending!.id, latest.activityCommit!.latest.id])
    clock.mockReturnValue(reshapeFixtureEpoch(1, 5))
    await fixture.feed('Stop', 'genuine-end')
    expect((await fixture.stored()).semanticStatus?.stateEnteredAt).toBe(Date.now())
  } finally { database.close() }
})

it.each([
  ['draft editing', 'next'],
  ['return key', '\r'],
  ['SGR wheel reports', '\u001b[<64;20;10M\u001b[<65;20;10M'],
  ['legacy wheel report', Uint8Array.from([27, 91, 77, 96, 52, 42])],
  ['arrow navigation', '\u001b[A'],
  ['terminal response bytes', '\u001b[0n']
] as const)('raw %s preserves idle evidence and the acknowledged input cursor', async (_description, data) => {
  const h = await harness(session(done(100)))
  const save = vi.spyOn(h.store, 'compareAndSwap')
  const metadataSave = vi.spyOn(h.store, 'compareAndSwapMetadata')
  await h.client.writeAgent({ agentSessionId: 'entry-agent', expectedRun: h.client.agentSession('entry-agent').run, data: '', source: 'user' })
  await h.client.writeAgent({ agentSessionId: 'entry-agent', expectedRun: h.client.agentSession('entry-agent').run, data: new Uint8Array(), source: 'user' })
  expect(h.client.agentSession('entry-agent').semanticStatus?.stateEnteredAt).toBe(reshapeFixtureEpoch(0, 0, 100))
  expect(save).not.toHaveBeenCalled()
  expect(metadataSave).not.toHaveBeenCalled()
  expect(h.writes).toEqual([])
  const ack = await h.client.writeAgent({ agentSessionId: 'entry-agent', expectedRun: h.client.agentSession('entry-agent').run, data, source: 'user' })
  expect(h.client.agentSession('entry-agent').semanticStatus).toEqual(done(100))
  expect(save).not.toHaveBeenCalled()
  expect(metadataSave).not.toHaveBeenCalled()
  expect(h.writes.map((input) => input.data)).toEqual([data])
  const bytes = typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength
  expect(ack.appliedByteRange).toEqual({ startByte: 0, endByte: bytes })
  expect(ack.acceptedThroughByte).toBe(bytes)
})

it('a failed raw input does not consume durable idle evidence', async () => {
  const h = await harness(session(done(100)))
  h.inner.kernel.input = async () => { throw new Error('input unavailable') }
  await expect(h.client.writeAgent({ agentSessionId: 'entry-agent', expectedRun: h.client.agentSession('entry-agent').run, data: 'x', source: 'user' })).rejects.toThrow('input unavailable')
  expect((await h.stored()).semanticStatus?.stateEnteredAt).toBe(reshapeFixtureEpoch(0, 0, 100))
})

it('a newer done epoch arriving before raw ACK is not erased by the old input', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reshapeFixtureEpoch(0, 0, 2_000))
  const h = await harness(session(done(100)))
  h.beforeAck(async () => {
    await h.feed('UserPromptSubmit')
    clock.mockReturnValue(reshapeFixtureEpoch(0, 0, 3_000))
    await h.feed('Stop')
  })
  await h.client.writeAgent({ agentSessionId: 'entry-agent', expectedRun: h.client.agentSession('entry-agent').run, data: 'x', source: 'user' })
  expect(h.client.agentSession('entry-agent').semanticStatus).toMatchObject({ state: 'done', stateEnteredAt: reshapeFixtureEpoch(0, 0, 3_000) })
  expect((await h.stored()).semanticStatus?.stateEnteredAt).toBe(reshapeFixtureEpoch(0, 0, 3_000))
  expect(h.writes.map((input) => input.data)).toEqual(['x'])
})

it('an exact Run change before raw ACK cannot consume another Runs idle epoch', async () => {
  const h = await harness(session(done(100)))
  h.beforeAck(async () => {
    const current = h.inner.registry.get('entry-agent')
    await h.inner.registry.put({ ...current, run: { runId: 'replacement-run' }, retiredRuns: [{ runId: 'entry-run' }], semanticStatus: done(100) }, current.run)
  })
  await expect(h.client.writeAgent({ agentSessionId: 'entry-agent', expectedRun: h.client.agentSession('entry-agent').run, data: 'x', source: 'user' })).resolves.toEqual({
    runId: 'entry-run', appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1
  })
  expect(h.client.agentSession('entry-agent').run.runId).toBe('replacement-run')
  expect(h.client.agentSession('entry-agent').semanticStatus?.stateEnteredAt).toBe(reshapeFixtureEpoch(0, 0, 100))
  expect(h.events.filter((event) => event.type === 'agent-error')).toEqual([])
})

it.each([100, 99])('a non-advancing clock %i keeps a new semantic epoch honestly unknown before raw ACK', async (now) => {
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const h = await harness(session(done(100)))
  h.beforeAck(async () => {
    await h.feed('UserPromptSubmit')
    await h.feed('Stop')
    expect(h.client.agentSession('entry-agent').semanticStatus).toMatchObject({ state: 'done' })
    expect(h.client.agentSession('entry-agent').semanticStatus?.stateEnteredAt).toBeUndefined()
  })
  await h.client.writeAgent({ agentSessionId: 'entry-agent', expectedRun: h.client.agentSession('entry-agent').run, data: 'x', source: 'user' })
  expect((await h.stored()).semanticStatus).toMatchObject({ state: 'done' })
  expect((await h.stored()).semanticStatus?.stateEnteredAt).toBeUndefined()
  expect(h.writes.map((input) => input.data)).toEqual(['x'])
})

it('raw ACK requires no semantic Store write and preserves state when that Store is unavailable', async () => {
  const h = await harness(session(done(100)))
  const save = vi.spyOn(h.store, 'compareAndSwap').mockRejectedValue(new Error('private storage denied'))
  const metadataSave = vi.spyOn(h.store, 'compareAndSwapMetadata').mockRejectedValue(new Error('private metadata storage denied'))
  await expect(h.client.writeAgent({ agentSessionId: 'entry-agent', expectedRun: h.client.agentSession('entry-agent').run, data: 'x', source: 'user' })).resolves.toEqual({
    runId: 'entry-run', appliedByteRange: { startByte: 0, endByte: 1 }, acceptedThroughByte: 1
  })
  expect(save).not.toHaveBeenCalled()
  expect(metadataSave).not.toHaveBeenCalled()
  expect(h.events.filter((event) => event.type === 'agent-error')).toEqual([])
  expect((await h.stored()).semanticStatus?.stateEnteredAt).toBe(reshapeFixtureEpoch(0, 0, 100))
  await h.client.writeAgent({ agentSessionId: 'entry-agent', expectedRun: h.client.agentSession('entry-agent').run, data: 'y', source: 'user' })
  expect(h.writes.map((input) => [input.expectedByte, input.data])).toEqual([[0, 'x'], [1, 'y']])
  expect((await h.stored()).semanticStatus?.stateEnteredAt).toBe(reshapeFixtureEpoch(0, 0, 100))
  expect(save).not.toHaveBeenCalled()
  expect(metadataSave).not.toHaveBeenCalled()
})

it('a terminal-only typed answer preserves idle evidence and the original request', async () => {
  const h = await harness({ ...session(done(reshapeFixtureEpoch(0, 0, 100))), pendingInteraction: { request: {
    kind: 'permission', id: 'permission-one', nativeToolCallId: 'entry-tool-call', agentSessionId: 'entry-agent', title: 'Allow action?',
    options: [{ id: 'allow-once', label: 'Allow once', kind: 'allow-once' }],
    evidence: { source: 'native-hook', observedAt: reshapeFixtureEpoch(0, 0, 100), run: { runId: 'entry-run' }, hookReceiptId: 'permission-one' }
  } } })
  const before = h.client.agentSession('entry-agent')
  await expect(h.client.respondAgentInteraction(withInteractionOperation(h.client, {
    agentSessionId: 'entry-agent', expectedRun: { runId: 'entry-run' },
    response: { kind: 'permission', requestId: 'permission-one', decision: { outcome: 'selected', optionId: 'allow-once' } }
  }))).rejects.toMatchObject({ code: 'AGENT_INTERACTION_UNCONFIRMED' })
  expect(h.client.agentSession('entry-agent').semanticStatus).toEqual(before.semanticStatus)
  expect(h.client.agentSession('entry-agent').pendingInteraction).toEqual(before.pendingInteraction)
  expect(h.writes).toEqual([])
})
