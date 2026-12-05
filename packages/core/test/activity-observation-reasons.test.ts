import { fixtureEpoch as _tailRefreshFixtureEpoch } from "./helpers/fixture-values.js"
import { afterEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { appendFile, writeFile } from 'node:fs/promises'
import { observeAgent, currentAgentSemanticStatus } from '../src/agent-status-freshness.js'
import type { AgentProviderSessionStatusObservationContext } from '../src/agent-provider.js'
import type { AgentStatus } from '../src/types.js'
import { activityCertaintyClient } from './fixtures/activity-certainty-client.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

const NOW = _tailRefreshFixtureEpoch(1), OLD = NOW - 25 * 60_000
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks() })
function observe(retainedStatus?: AgentStatus, display?: AgentStatus) {
  return observeAgent({ process: 'running', status: display ?? currentAgentSemanticStatus(retainedStatus) ?? { state: 'running', source: 'run-process', observedAt: NOW },
    retainedStatus, timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, NOW)
}
it.each(['native-hook', 'native-transcript', 'acp'] as const)('expired %s working retains its original observation and never becomes a task timeout', source => {
  const fact: AgentStatus = { state: 'working', source, observedAt: OLD }
  expect(observe(fact)).toMatchObject({ semantic: 'unknown', readiness: 'ready', reason: 'activity-stale', lastKnownActivity: fact })
  expect(observe(fact, { ...fact, state: 'running' })).toEqual(observe(fact))
})
it('bare process and consumed completion are unconfirmed, including when their observations are old', () => {
  expect(observe()).toMatchObject({ semantic: 'unknown', reason: 'activity-unconfirmed' })
  expect(observe().lastKnownActivity).toBeUndefined()
  const consumed: AgentStatus = { state: 'done', source: 'native-hook', observedAt: OLD, idleEvidenceConsumed: true }
  expect(observe(consumed)).toMatchObject({ semantic: 'unknown', reason: 'activity-unconfirmed', lastKnownActivity: { state: 'done', observedAt: OLD } })
  expect(observe({ state: 'running', source: 'native-hook', observedAt: OLD }).lastKnownActivity).toBeUndefined()
})
it.each(['waiting', 'blocked', 'done', 'error'] as const)('old confirmed %s is not relabeled as an activity observation problem', state => {
  const observation = observe({ state, source: 'acp', observedAt: OLD })
  expect(observation.semantic).toBe(state === 'waiting' || state === 'blocked' ? 'awaiting-input' : 'idle')
  expect(observation.reason).toBeUndefined(); expect(observation.lastKnownActivity).toBeUndefined()
})
it('expired child aggregate retains the current activity observation rather than an older main completion', () => {
  expect(observeAgent({ process: 'running', status: { state: 'done', source: 'native-hook', observedAt: OLD - 1000 },
    subagentSessions: { run: { runId: 'original-run' }, providerId: 'claude', nativeSessionId: 'main', unconfirmed: false,
      sessions: [{ nativeAgentId: 'child', phase: 'running', state: 'working', observedAt: OLD, hookReceiptId: 'child-work' }] },
    timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, NOW)).toMatchObject({
    reason: 'activity-stale', lastKnownActivity: { state: 'working', observedAt: OLD } })
})
it('observes original member work through the live reader and CLI without adopting a foreground or granting idle', async () => {
  const id = 'member-work'
  const h = await activityCertaintyClient(id, 'codex', { ambiguousMain: true, transcript: true })
  cleanup.push(h.close)
  const file = join(h.directory, 'history.jsonl')
  const record = (type: string, at: number, thread = 'original') => JSON.stringify({ type: 'event_msg',
    timestamp: new Date(at).toISOString(), payload: { type, thread_id: thread, turn_id: 'member-turn' } }) + '\n'
  const at = Date.now()
  await writeFile(file, JSON.stringify({ type: 'session_meta', payload: { id: 'original' } }) + '\n' + record('task_started', at))
  const before = await h.sessions()
  const status = () => h.client.statusAgent(id)
  await vi.waitFor(async () => expect((await status()).observation).toMatchObject({
    semantic: 'active', source: 'native-transcript', observedAt: at, mainSession: { semantic: 'unknown' }, readiness: 'ready'
  }), { timeout: 5000 })
  const server = new AgentMuxControlServer({ socketPath: join(h.directory, 'member.sock'), coreClients: () => [{ hostId: 'local', client: h.client }] })
  await server.start(); cleanup.push(() => server.stop())
  const result = await runCompiledObjectCli(['--endpoint', `unix:${server.path}`, 'agent', 'inspect', '--session', id], objectCliEnvironment(h.directory))
  expect(result.code, result.stderr).toBe(0)
  const value = JSON.parse(result.stdout).result
  const inspected = value.status
  expect(inspected.observation).toMatchObject({ semantic: 'active', source: 'native-transcript', observedAt: at,
    mainSession: { semantic: 'unknown', source: 'run-process' } })
  const params = { target: { kind: 'agent-session', agentSessionId: id } }
  expect(parseRpcNativeResult('agent.inspect', value, params)).toEqual(value)
  const wrong = structuredClone(value)
  wrong.status.session.nativeMemberActivity.nativeSessionId = 'other'
  expect(() => parseRpcNativeResult('agent.inspect', wrong, params)).toThrow()
  expect(inspected.session.nativeMemberActivity).toEqual({ nativeSessionId: 'original', nativeTurnId: 'member-turn', observedAt: at })
  expect(inspected.session.semanticStatus).toBeUndefined()
  expect(inspected.session.currentActivity).toBeUndefined()
  expect(inspected.session.nativeSourceObservation.state).toBe('ambiguous')
  expect(await h.sessions()).toEqual(before)
  await appendFile(file, record('task_complete', at + 1, 'other') + record('item_completed', at + 2))
  await vi.waitFor(async () => expect((await status()).observation).toMatchObject({ semantic: 'active', observedAt: at + 2 }))
  await appendFile(file, record('task_complete', at + 3))
  await vi.waitFor(async () => expect((await status()).observation.semantic).toBe('unknown'))
  const after = (await status()).session
  expect(after.nativeMemberActivity).toBeUndefined()
  expect(after.retainedTaskIdle).toBeUndefined()
  expect(after.nativeBinding).toEqual(inspected.session.nativeBinding)
  expect(after.nativeHandle).toEqual(inspected.session.nativeHandle)
})

it('keeps original member work on one observer and withdraws it on gaps without an idle transition', async () => {
  const id = 'member-gap'
  const h = await activityCertaintyClient(id, 'grok', { ambiguousMain: true })
  cleanup.push(h.close)
  let source!: AgentProviderSessionStatusObservationContext
  const observeSessionStatus = vi.fn(async (context: AgentProviderSessionStatusObservationContext) => {
    source = context
    return { dispose() {} }
  })
  h.client.providers.replace({ ...h.client.providers.get('grok'), observeSessionStatus })
  const status = () => h.client.statusAgent(id)
  await status()
  await vi.waitFor(() => expect(source).toBeDefined())
  const report = (sequence: number, observedAt: number) => source.onStatus({
    recordId: String(sequence), nativeTurnId: 'turn', state: 'working', nativeObservedAt: observedAt, sequence
  })
  report(1, 1)
  expect((await status()).observation.semantic).toBe('unknown')
  report(2, Date.now())
  await vi.waitFor(async () => expect((await status()).observation.semantic).toBe('active'))
  const requests = h.requests.length
  for (let i = 0; i < 50; i++) expect(h.client.agentSession(id).nativeMemberActivity?.nativeSessionId).toBe('original')
  expect(h.requests).toHaveLength(requests)
  expect(observeSessionStatus).toHaveBeenCalledOnce()
  source.onUnavailable('AGENT_NATIVE_STATUS_GAP', 'Missing observations')
  expect((await status()).observation.semantic).toBe('unknown')
  report(1, Date.now())
  expect((await status()).session.nativeMemberActivity).toBeUndefined()
  report(3, Date.now())
  await vi.waitFor(async () => expect((await status()).observation.semantic).toBe('active'))
  expect(observeSessionStatus).toHaveBeenCalledOnce()
})

it('a conflicting native target keeps expired work historical without blaming signal age', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  const fact: AgentStatus = { state: 'working', source: 'native-hook', observedAt: OLD }
  const h = await activityCertaintyClient('reason-conflict', 'codex', { semanticStatus: fact, ambiguousMain: true })
  cleanup.push(h.close)
  const before = await h.sessions()
  const status = await h.client.statusAgent('reason-conflict')
  expect(status.observation).toMatchObject({ process: 'running', semantic: 'unknown', readiness: 'ready',
    reason: 'activity-unconfirmed', lastKnownActivity: fact })
  expect(status.session.nativeSourceObservation?.state).toBe('ambiguous')
  expect(status.session.nativeHandle?.sessionId).toBe('original')
  const server = new AgentMuxControlServer({ socketPath: join(h.directory, 'target.sock'), coreClients: () => [{ hostId: 'local', client: h.client }] })
  await server.start(); cleanup.push(() => server.stop())
  const result = await runCompiledObjectCli(['--endpoint', `unix:${server.path}`, 'agent', 'inspect', '--session', 'reason-conflict'], objectCliEnvironment(h.directory))
  expect(result.code, result.stderr).toBe(0)
  const inspected = JSON.parse(result.stdout).result.status
  expect(inspected.observation).toEqual(status.observation)
  expect(inspected.session.nativeSourceObservation).toEqual(status.session.nativeSourceObservation)
  expect(await h.sessions()).toEqual(before)
})
it('actual FileStore/Core/service and compiled inspect preserve explanations and reject malformed public facts', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  const h = await activityCertaintyClient('reason-public', 'grok', { semanticStatus: { state: 'working', source: 'native-hook', observedAt: OLD } })
  cleanup.push(h.close)
  const before = await h.sessions(), status = await h.client.statusAgent('reason-public')
  expect(status.observation).toMatchObject({ semantic: 'unknown', readiness: 'ready', reason: 'activity-stale', lastKnownActivity: { state: 'working', observedAt: OLD } })
  const server = new AgentMuxControlServer({ socketPath: join(h.directory, 'reason.sock'), coreClients: () => [{ hostId: 'local', client: h.client }] })
  await server.start(); cleanup.push(() => server.stop())
  const result = await runCompiledObjectCli(['--endpoint', `unix:${server.path}`, 'agent', 'inspect', '--session', 'reason-public'], objectCliEnvironment(h.directory))
  expect(result.code, result.stderr).toBe(0)
  const value = JSON.parse(result.stdout).result
  expect(value.status.observation).toEqual(status.observation)
  const params = { target: { kind: 'agent-session', agentSessionId: 'reason-public' } }
  expect(parseRpcNativeResult('agent.inspect', value, params)).toEqual(value)
  const invalid = structuredClone(value); invalid.status.observation.reason = 'task-timeout'
  expect(() => parseRpcNativeResult('agent.inspect', invalid, params)).toThrow()
  const untrusted = structuredClone(value); untrusted.status.observation.lastKnownActivity.source = 'terminal-output'
  expect(() => parseRpcNativeResult('agent.inspect', untrusted, params)).toThrow()
  expect(await h.sessions()).toEqual(before)
})
it('provides a private visual scene from actual public Core observations of four distinct durable states', async () => {
  const now = Date.now()
  const bare = await activityCertaintyClient('scene-bare', 'grok'); cleanup.push(bare.close)
  const rows = [await bare.client.statusAgent('scene-bare')]
  for (const [id, state, observedAt] of [
    ['scene-stale', 'working', now - 25 * 60_000], ['scene-working', 'working', now], ['scene-idle', 'done', now]
  ] as const) {
    const h = await activityCertaintyClient(id, 'grok', { workspacePath: bare.directory, semanticStatus: { state, source: 'native-hook', observedAt } })
    cleanup.push(h.close); rows.push(await h.client.statusAgent(id))
  }
  expect(rows.map(row => row.observation.semantic)).toEqual(['unknown', 'unknown', 'active', 'idle'])
  if (process.env.AGENTMUX_OBSERVATION_SCENE_SEED) await writeFile(process.env.AGENTMUX_OBSERVATION_SCENE_SEED,
    JSON.stringify({ schema: 'agentmux.activity-certainty-public-scene-seed.v1', rows, observerNow: now,
      boundary: 'Actual public Core and private FileStore; fixed Run transport and retained native facts, no real vendor or user Run operated.' }, null, 2))
})
