import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, assert, expect, it, vi } from 'vitest'
import * as Source from '../src/index.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { agentLifecycleOperationIdentity } from "../src/agent-session-identity.js";
import { parseRecoveryActivitySnapshot, RecoveryActivity } from '../src/agent-session-recovery/activity.js'
import { createContinuityInputDelivery } from '../src/agent-session-recovery/input.js'
import type { CtxmuxRunAdapter } from '../src/ctxmux-run-adapter.js'
import type { AgentMuxContinuityOperation, AgentMuxContinuityPolicy } from '../src/agent-session-recovery/continuity-contract.js'
import type { AgentMuxAgentResumeInput } from '../src/agent-session-recovery.js'
import type { AgentMuxAgentSession, AgentMuxClientEvent, AgentMuxStoredAgentSession } from '../src/types.js'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'

const core: typeof Source & Record<string, any> = process.env.AGENTMUX_TEST_CONTINUITY_SUPERVISION_ENTRY
  ? await import(/* @vite-ignore */ process.env.AGENTMUX_TEST_CONTINUITY_SUPERVISION_ENTRY)
  : { ...Source, ...await import('../src/public-rpc-server.js'), ...await import('../src/hosted-runtime-service.js') }
if (process.env.AGENTMUX_TEST_CONTINUITY_SUPERVISION_MUTANT) expect(Reflect.get(core, 'AGENTMUX_CONTINUITY_SUPERVISION_MUTANT')).toBe(process.env.AGENTMUX_TEST_CONTINUITY_SUPERVISION_MUTANT)
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  const errors: unknown[] = []
  try {
    for (const cleanup of cleanups.splice(0).reverse()) {
      try { await cleanup() } catch (error) { errors.push(error) }
    }
  } finally {
    try { vi.restoreAllMocks() } catch (error) { errors.push(error) }
    try { vi.unstubAllEnvs() } catch (error) { errors.push(error) }
  }
  if (errors.length) throw new AggregateError(errors, `Continuity fixture cleanup failed: ${errors.map(String).join(' | ')}`)
})
it('validates exact supervision subjects and signal facts without narrowing real Runtime signal forms', () => {
  const operation = { operationId: 'root', agentSessionId: 'original-session', trigger: 'startup', policy: core.DEFAULT_AGENT_CONTINUITY_POLICY,
    previousRun: { runId: 'old-run' }, kind: 'resumed', reason: 'original', admittedAt: _historyFixtureEpoch(0, 0, 1), observedAt: _historyFixtureEpoch(0, 0, 1), rechecks: 0,
    evidence: { kind: 'run-ended', observedAt: _historyFixtureEpoch(0, 0, 1) }, nativeTarget: { kind: 'provider', providerId: 'resume-process', sessionId: 'native-session' },
    supervision: { phase: 'observing', activeAttemptOperationId: 'root', attemptCount: 1, attemptLimit: 4, reason: 'original', observedAt: _historyFixtureEpoch(0, 0, 1),
      process: { run: { runId: 'new-run' }, state: 'exited', observedAt: _historyFixtureEpoch(0, 0, 1) } } }
  for (const signal of [null, 15, 'SIGTERM']) expect(core.normalizeAgentContinuityOperation({ ...operation,
    supervision: { ...operation.supervision, process: { ...operation.supervision.process, exitSignal: signal } } }).supervision?.process?.exitSignal).toBe(signal)
  for (const signal of [{}, [], 1.5]) expect(() => core.normalizeAgentContinuityOperation({ ...operation,
    supervision: { ...operation.supervision, process: { ...operation.supervision.process, exitSignal: signal } } })).toThrow(TypeError)
  expect(() => core.normalizeAgentContinuityOperation({ ...operation, nativeTarget: { ...operation.nativeTarget, sessionId: '' } })).toThrow(TypeError)
  expect(() => core.normalizeAgentContinuityOperation({ ...operation, supervision: { ...operation.supervision,
    process: { ...operation.supervision.process, run: { runId: '' } } } })).toThrow(TypeError)
})
async function fixture(exitMode: 'immediate' | 'deferred' = 'immediate', options: { code?: number; signal?: 'SIGTERM' | 'SIGKILL'; alwaysFail?: boolean; delayMs?: number; handshake?: boolean; unconfirmedFrontend?: boolean } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'adr-')))
  for (const key of Object.keys(process.env)) if (/^(AGENTMUX_|CTXMUX_)/u.test(key) && !key.startsWith('AGENTMUX_TEST_')) vi.stubEnv(key, undefined)
  const runtime = join(root, 'r'), state = join(root, 's')
  await mkdir(runtime); await mkdir(state)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', runtime); vi.stubEnv('AGENTMUX_STATE_DIRECTORY', state)
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.ndjson'))
  const spawnDaemon = () => spawn(resolve(import.meta.dirname, '../vendor/ctxmux', `${process.platform}-${process.arch}`, 'bin/ctxmuxd'),
    ['--socket', join(runtime, 'ctxmux.sock'), '--state-dir', join(state, 'ctxmux'), '--readiness-fd', '3'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] })
  let daemon = spawnDaemon()
  const stopDaemon = async () => {
    if (daemon.exitCode === null && daemon.signalCode === null) { const exited = once(daemon, 'exit'); daemon.kill('SIGTERM'); await exited }
  }
  const ready = async () => {
    let daemonError = ''; daemon.stderr!.on('data', bytes => { daemonError += String(bytes) })
    await Promise.race([once(daemon.stdio[3]!, 'data'), once(daemon, 'exit').then(() => { throw new Error(daemonError) })])
  }
  cleanups.push(async () => { await stopDaemon(); await rm(root, { recursive: true, force: true }) })
  await ready()
  const restartDaemon = async () => { await stopDaemon(); daemon = spawnDaemon(); await ready() }
  const terminate = options.signal ? `process.kill(process.pid,'${options.signal}')` : exitMode === 'immediate'
    ? 'process.exit(' + (options.code ?? 7) + ')' : 'setImmediate(()=>{process.exitCode=' + (options.code ?? 23) + '})'
  const fail = options.delayMs ? 'setTimeout(()=>{' + terminate + '},' + options.delayMs + ')' : terminate
  const program = "const fs=require('node:fs');console.log('LAUNCH:'+JSON.stringify(process.argv.slice(1)));if(" +
    (options.alwaysFail ? 'true' : "!fs.existsSync('attempted')") + "){fs.writeFileSync('attempted','yes');" + fail +
    "}else{process.stdin.setRawMode(true);process.stdin.on('data',d=>process.stdout.write('INPUT:'+d.toString()));setInterval(()=>{},1000)}"
  const provider = core.defineAgentProvider({ catalog: { id: 'resume-process', label: 'Controlled resume process', executable: process.execPath,
    expectedProcess: 'node', promptDelivery: 'positional-argv', readySignal: { kind: 'foreground-process', expectedProcess: 'node' },
    hookStrategy: { kind: 'none' }, resumeStrategy: { kind: 'provider-native', locator: 'session-id' }, acpStrategy: { kind: 'none' },
    capabilities: { terminal: true, timeline: 'unavailable', permission: 'none', providerResume: true, replyCorrelation: 'none' } },
    ...(options.handshake ? { terminalHandshake: { query: '\x1b[?u', response: '\x1b[?0u' } } : {}),
    ...(options.unconfirmedFrontend ? {
      prepareManagedLaunch: async (plan: any, lifecycleOperationId: string) => ({ plan, nativeActor: {
        protocolId: 'controlled-native', actorId: lifecycleOperationId, lifecycleOperationId, token: 'a'.repeat(64), frontendControl: true as const,
        launch: { command: plan.command, args: plan.args }
      } }),
      observeTerminalFrontend: async ({ onFrontend }: any) => {
        onFrontend({ frontendId: 'unconfirmed-native', state: 'starting', backendState: 'running', source: 'managed-process', observedAt: Date.now() })
        return { dispose() {} }
      }
    } : {}),
    buildArgs: (_prompt, args) => [...args], buildResumeArgs: (id, _path, prompt, _args) => ['-e', program, id, ...(prompt ? [prompt] : [])], hook: { rules: [] } })
  const storePath = join(root, 'sessions.sqlite'), clients: Array<any> = []
  async function reader() {
    const store = new core.AgentMuxFileAgentSessionStore(storePath), client = new core.AgentMuxClient({ store, providers: [provider] }), inner = client as any
    Object.defineProperty(inner.hookServer, 'port', { value: 0 }); await client.connect()
    const events: any[] = []; client.onEvent((event: any) => { if (event.type === 'agent-error') events.push(event) })
    const kernel: CtxmuxRunAdapter = inner.kernel
    const value = { store, client, inner, kernel, events, nativeStart: kernel.startPrepared.bind(kernel), nativeList: kernel.list.bind(kernel),
      start: vi.spyOn(kernel, 'startPrepared'), stop: vi.spyOn(kernel, 'stop'), input: vi.spyOn(kernel, 'input') }
    clients.push(value); return value
  }
  const original = await reader()
  cleanups.push(async () => {
    for (const value of clients.slice().reverse()) {
      if (value.inner.kernel.isConnected()) for (const run of await value.nativeList()) if (run.state.type === 'running') {
        try { await value.inner.kernel.stop(await value.inner.kernel.prepareStop(run.runId)) }
        catch (error) {
          await vi.waitFor(async () => {
            if ((await value.inner.kernel.status(run.runId)).state.type === 'running') throw error
          }, { timeout: 5000, interval: 100 })
        }
      }
      await value.client.dispose()
    }
  })
  const ended = await original.nativeStart(original.inner.kernel.prepareStart({ operationKey: 'original-seed', program: process.execPath,
    args: ['-e', 'process.exit(0)'], cwd: root, env: {} }), 'original-seed')
  await vi.waitFor(async () => expect((await original.inner.kernel.status(ended.runId)).state.type).toBe('exited'), { timeout: 5000 })
  const activityAt = Date.now()
  const previous: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: 'original-session', providerId: provider.id, executorId: 'configured-resume',
    hostId: 'local', workspacePath: root, run: { runId: ended.runId }, retiredRuns: [], createdAt: activityAt, updatedAt: activityAt,
    hookBindingId: 'original-binding', hookToken: 'original-token', semanticStatus: { state: 'working', source: 'native-hook', observedAt: activityAt }, nativeHandle: { kind: 'provider', providerId: provider.id, sessionId: 'original-native' } }
  await original.store.compareAndSwap(null, previous); await original.inner.registry.load('local')
  const request: AgentMuxAgentResumeInput = { agentSessionId: previous.agentSessionId, operationId: 'original-resume', prompt: 'the frozen original task' }
  const resume = (changes: Partial<AgentMuxAgentResumeInput> = {}, owner = original) => owner.client.resumeAgent({ ...request, ...changes })
  const replay = async (session: Pick<AgentMuxAgentSession, 'run'>, owner = original) => (await owner.client.readRunReplay(session.run)).replay.map(chunk => chunk.data).join('')
  const write = async (session: AgentMuxAgentSession, owner = original) => {
    await vi.waitFor(async () => expect(await replay(session, owner)).toContain('LAUNCH:'), { timeout: 7000, interval: 100 })
    await owner.client.writeAgent({ agentSessionId: session.agentSessionId, expectedRun: session.run, source: 'user', data: 'still-working' })
    await vi.waitFor(async () => expect(await replay(session, owner)).toContain('INPUT:still-working'), { timeout: 7000, interval: 100 })
  }
  const noReplacement = (inputs = 0) => {
    expect(clients.reduce((n, value) => n + value.start.mock.calls.length, 0)).toBe(1)
    expect(clients.reduce((n, value) => n + value.input.mock.calls.length, 0)).toBe(inputs)
    for (const value of clients) expect(value.stop).not.toHaveBeenCalled()
  }
  const correlation = async () => (await original.store.loadResumeCorrelation(previous.agentSessionId, agentLifecycleOperationIdentity('resume', previous.agentSessionId, request.operationId))) ?? undefined
  const recover = (policy: Partial<AgentMuxContinuityPolicy> = {}, owner: { client: Pick<Source.AgentMuxClient, 'ensureAgentContinuity'> } = original) =>
    owner.client.ensureAgentContinuity({ agentSessionId: previous.agentSessionId, expectedRun: previous.run,
      operationId: 'automatic-root', trigger: 'startup', policy: { retryInitialDelayMs: 40, retryMaxDelayMs: 100, retryMaxAttempts: 3, ...policy } })
  const hostedReader = async () => {
    const hosted = new core.AgentMuxHostedRuntimeService(original.client, original.store.path, () => ({ runtimeId: 'supervision-runtime', ownerInstanceId: 'supervision-owner', protocolVersion: 2,
      processId: process.pid, ctxmux: original.client.runtimeIdentity(), availability: 'connected' }))
    cleanups.push(() => hosted.dispose())
    const socketPath = join(root, 'control.sock')
    const server = new core.AgentMuxControlServer({ socketPath, coreClients: () => [{ hostId: 'local', client: original.client }], hostedRuntime: () => hosted })
    await server.start(); cleanups.push(() => server.stop())
    const rpc = await core.connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socketPath } }); cleanups.push(() => rpc.dispose())
    const client = await core.connectHostedAgentMux({ rpc }); cleanups.push(() => client.dispose())
    return { client, rpc }
  }
  return { ...original, root, previous, request, provider, reader, restartDaemon, resume, replay, write, noReplacement, correlation, recover, hostedReader, program, storePath, clients }
}

it.each(['immediate', 'deferred'] as const)('supervises the original automatic intent with %s exit after a confirmed nonzero recovery exit without replaying its input', async mode => {
  const f = await fixture(mode)
  const observed = vi.spyOn(f.inner.recovery.continuitySupervisor.startupObservations, 'offer')
  const first = await f.recover()
  expect(first.kind).toBe('resumed')
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(2), { timeout: 5000 })
  await vi.waitFor(async () => {
    const status = await f.client.statusAgent(f.previous.agentSessionId)
    expect(status.session.run).not.toEqual(first.kind === 'resumed' ? first.session.run : f.previous.run)
    expect(status.run.state).toBe('running')
  })
  const current = f.client.agentSession(f.previous.agentSessionId), root = current.continuityOperations!['automatic-root']!
  expect(current.agentSessionId).toBe(f.previous.agentSessionId); expect(current.nativeHandle).toEqual(f.previous.nativeHandle)
  expect(root.supervision).toMatchObject({ attemptCount: 2, attemptLimit: 4, phase: 'observing' })
  expect(observed.mock.calls.map(([candidate]: any[]) => candidate.dependency))
    .toEqual(expect.arrayContaining([JSON.stringify(['runtime', 'local']), 'start:' + JSON.stringify(['runtime', 'local'])]))
  for (const [spec] of f.start.mock.calls) expect(f.inner.kernel.originalInvocation(spec).args).toEqual(['-e', f.program, 'original-native'])
  expect(f.input).not.toHaveBeenCalled(); expect(f.stop).not.toHaveBeenCalled()
  await f.write(current)
})

const rootOf = (session: AgentMuxAgentSession) => session.continuityOperations!['automatic-root']!

it('retries a pre-spawn Runtime refusal using a new attempt of the original recovery', async () => {
  const f = await fixture()
  await writeFile(join(f.root, 'attempted'), 'yes')
  const reader = await f.hostedReader()
  const start = f.start
  const observed = vi.spyOn(f.inner.recovery.continuitySupervisor.startupObservations, 'offer')
  start.mockImplementationOnce((_request: unknown, operationId: string) => {
    throw new core.AgentMuxError('The native metadata replacement is occupied.', 'CTXMUX_backend_unavailable', undefined, undefined, undefined,
      { operationId, disposition: 'not_applied' })
  })

  const first = await f.recover({}, reader)
  expect(first).toMatchObject({ kind: 'unavailable', reason: 'start-not-applied', continuity: { errorCode: 'CTXMUX_backend_unavailable' } })
  expect(await f.recover({}, reader)).toMatchObject({ kind: 'unavailable', reason: 'start-not-applied' })
  await vi.waitFor(async () => {
    const saved = (await f.store.readMetadata(f.previous.agentSessionId))!
    expect(saved.run, JSON.stringify({ supervision: rootOf(saved).supervision,
      starts: start.mock.calls.length, receipt: saved.continuity?.reason })).not.toEqual(f.previous.run)
  }, { timeout: 8000, interval: 100 })
  expect((await f.client.statusAgent(f.previous.agentSessionId)).run.state).toBe('running')
  const recovered = await f.store.readMetadata(f.previous.agentSessionId)
  const root = rootOf(recovered!)
  expect(recovered).toMatchObject({ agentSessionId: f.previous.agentSessionId, nativeHandle: f.previous.nativeHandle })
  expect(root).toMatchObject({ kind: 'unavailable', reason: 'start-not-applied', supervision: { attemptCount: 2 } })
  expect(observed.mock.calls.map(([candidate]: any[]) => candidate.dependency))
    .toEqual(expect.arrayContaining([JSON.stringify(['store', 'local']), 'start:' + JSON.stringify(['runtime', 'local'])]))
  expect(recovered!.run).not.toEqual(f.previous.run)
  expect(start).toHaveBeenCalledTimes(2)
  expect(start.mock.calls[1]![1]).not.toBe(start.mock.calls[0]![1])
  expect(f.stop).not.toHaveBeenCalled()
  expect(f.input).not.toHaveBeenCalled()
  await f.write(recovered!)
})

it.each([undefined, 'wrong-key'])('observes the original Start without dispatching again when its exact refusal is missing (%s)', async invalidKey => {
  const f = await fixture()
  const start = f.start
  start.mockImplementationOnce(() => {
    throw new core.AgentMuxError('A Start response was lost.', 'CTXMUX_backend_unavailable', undefined, undefined, undefined,
      invalidKey ? { operationId: invalidKey, disposition: 'not_applied' } : undefined)
  })

  expect(await f.recover({ recheckIntervalMs: 20 })).toMatchObject({ kind: 'pending', reason: 'operation-unconfirmed' })
  await phase(f, 'paused')
  expect(start).toHaveBeenCalledOnce()
  expect((await f.store.readLifecycleReservation(f.previous.agentSessionId))?.kind).toBe('resume')
  expect((await f.store.readMetadata(f.previous.agentSessionId))?.run).toEqual(f.previous.run)
})

it.each(['same Core', 'reopened Core'] as const)('rechecks a transient lifecycle read failure during a scheduled recovery retry on %s', async owner => {
  const f = await fixture()
  await writeFile(join(f.root, 'attempted'), 'yes')
  f.start.mockImplementationOnce((_request: unknown, operationId: string) => {
    throw new core.AgentMuxError('The native metadata replacement is occupied.', 'CTXMUX_backend_unavailable', undefined, undefined, undefined,
      { operationId, disposition: 'not_applied' })
  })
  await f.recover({ retryInitialDelayMs: 500, retryMaxDelayMs: 500, recheckIntervalMs: 1000 })
  const scheduled = await phase(f, 'retry-wait')
  const observation = vi.spyOn(f.store, 'readLifecycleReservation').mockRejectedValueOnce(new Error('Controlled lifecycle read gap'))
  await vi.waitFor(async () => {
    expect(observation).toHaveBeenCalled()
    expect(rootOf((await f.store.readMetadata(f.previous.agentSessionId))!).supervision).toMatchObject({
      phase: 'retry-wait', reason: 'lifecycle-unverified', nextAttemptAt: scheduled.supervision!.nextAttemptAt,
      attemptCount: 1, observationError: { message: 'Controlled lifecycle read gap' }
    })
    expect(f.start).toHaveBeenCalledOnce()
  }, { timeout: 2000 })
  if (owner === 'reopened Core') await f.client.dispose()
  const current = owner === 'reopened Core' ? await f.reader() : f
  await vi.waitFor(async () => expect((await current.client.statusAgent(f.previous.agentSessionId)).run.state).toBe('running'), { timeout: 5000 })
  const recovered = (await current.store.readMetadata(f.previous.agentSessionId))!
  expect(recovered).toMatchObject({ agentSessionId: f.previous.agentSessionId, nativeHandle: f.previous.nativeHandle })
  expect(rootOf(recovered).supervision).toMatchObject({ attemptCount: 2 })
  expect(rootOf(recovered).supervision?.observationError).toBeUndefined()
  expect(f.clients.reduce((total, client) => total + client.start.mock.calls.length, 0)).toBe(2)
  for (const client of f.clients) {
    expect(client.input).not.toHaveBeenCalled()
    expect(client.stop).not.toHaveBeenCalled()
  }
})

async function runningRetry(f: Awaited<ReturnType<typeof fixture>>) {
  return await vi.waitFor(async () => {
    const current = (await f.store.readMetadata(f.previous.agentSessionId))!
    expect(rootOf(current).supervision).toMatchObject({ attemptCount: 2, process: { run: current.run, state: 'running' } })
    return current
  }, { timeout: 8000, interval: 100 })
}

async function phase(f: Awaited<ReturnType<typeof fixture>>, expected: string, timeout = 7000) {
  await vi.waitFor(async () => {
    const saved = await f.store.readMetadata(f.previous.agentSessionId)
    expect(saved?.continuityOperations?.['automatic-root']?.supervision?.phase,
      JSON.stringify({ supervision: saved?.continuityOperations?.['automatic-root']?.supervision, errors: f.events.map(event => event.code) })).toBe(expected)
  }, { timeout, interval: 100 })
  return rootOf((await f.store.readMetadata(f.previous.agentSessionId))!)
}
async function rootUpdate(f: Awaited<ReturnType<typeof fixture>>, change: (root: any, session: any) => any) {
  const old = (await f.store.readMetadata(f.previous.agentSessionId))!
  return await f.inner.registry.update(old.agentSessionId, old.run, (session: any) => {
    const root = session.continuityOperations['automatic-root'], updated = change(root, session)
    return { ...session, continuityOperations: { ...session.continuityOperations, 'automatic-root': updated },
      ...(session.continuity?.operationId === 'automatic-root' ? { continuity: updated } : {}) }
  }).then((updated: any) => { f.inner.publishSession(updated); return updated })
}

it('settles normal zero exit without another native Start', async () => {
  const f = await fixture('immediate', { code: 0 }); await f.recover()
  expect((await phase(f, 'settled')).supervision!.reason).toBe('normal-exit')
  expect(f.start).toHaveBeenCalledTimes(1); expect(f.input).not.toHaveBeenCalled(); expect(f.stop).not.toHaveBeenCalled()
})
it('keeps an ended worker bound across a durable backend retry until its exact cancellation', async () => {
  const f = await fixture(), { agentSessionId, hostId } = f.previous
  await f.recover({ retryInitialDelayMs: 60_000, retryMaxDelayMs: 60_000 })
  const root = await phase(f, 'retry-wait')
  expect(root.supervision).toMatchObject({ reason: 'confirmed-nonzero-exit', attemptCount: 1 })
  expect(await f.store.readLifecycleReservation(agentSessionId)).toBeNull()
  await f.client.dispose()
  const { client, start, stop, input } = await f.reader()
  const binding = { agentSessionId, hostId, runId: root.newRun!.runId, originalRunId: f.previous.run.runId }
  const status = await client.statusAgent(agentSessionId)
  expect.soft(status).toMatchObject({ run: { runId: binding.runId, state: 'exited' }, runReplacement: 'pending' })
  expect.soft(await client.confirmGoalWorkerBinding(binding)).toBe(false)
  const cancel = await client.controlAgentContinuity({ action: 'cancel', agentSessionId, expectedRun: status.session.run,
    intentOperationId: root.operationId, operationId: 'cancel-worker-retry' })
  expect(cancel.receipt.outcome).toBe('cancelled')
  expect((await client.statusAgent(agentSessionId)).runReplacement).toBe('none')
  expect(await client.confirmGoalWorkerBinding(binding)).toBe(true)
  expect(start).not.toHaveBeenCalled()
  expect(stop).not.toHaveBeenCalled()
  expect(input).not.toHaveBeenCalled()
})
it('observes a later exact Native exit even when no terminal consumer is attached', async () => {
  const f = await fixture('immediate', { delayMs: 150 }); await f.recover()
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(2))
  expect(rootOf((await f.store.readMetadata(f.previous.agentSessionId))!).supervision!.attemptCount).toBe(2)
  expect(f.input).not.toHaveBeenCalled(); expect(f.stop).not.toHaveBeenCalled()
})
it('automatically retries a late recovery exit after its frontend remains unconfirmed on the real Runtime', async () => {
  const f = await fixture('immediate', { delayMs: 800, unconfirmedFrontend: true }), first = await f.recover()
  assert(first.kind === 'resumed', JSON.stringify(first))
  await vi.waitFor(async () => expect(rootOf((await f.store.readMetadata(f.previous.agentSessionId))!).supervision)
    .toMatchObject({ phase: 'observing', reason: 'provider-unverified', attemptCount: 1, process: { state: 'running' } }))
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(2), { timeout: 5000 })
  await vi.waitFor(async () => expect((await f.store.readMetadata(f.previous.agentSessionId))!.run).not.toEqual(first.session.run))
  const current = (await f.store.readMetadata(f.previous.agentSessionId))!
  expect(current.agentSessionId).toBe(f.previous.agentSessionId)
  expect(current.nativeHandle).toEqual(f.previous.nativeHandle)
  expect(rootOf(current).supervision!.attemptCount).toBe(2)
  expect(current.continuity!.intentOperationId).toBe('automatic-root')
  expect(current.run).not.toEqual(first.session.run)
  expect(current.continuity!.recoveryInputs).toEqual({ reminder: '', continuation: '' })
  expect(f.input).not.toHaveBeenCalled(); expect(f.stop).not.toHaveBeenCalled()
})
it.each(['unavailable Runtime', 'foreign Run'] as const)('explicit refresh reobserves %s without changing its frozen budget', async cause => {
  const f = await fixture(); await f.recover({ recheckIntervalMs: 10, recheckMaxAttempts: 2 })
  await runningRetry(f)
  const current = (await f.store.readMetadata(f.previous.agentSessionId))!, actualStatus = f.kernel.status.bind(f.kernel)
  const status = vi.spyOn(f.kernel, 'status').mockImplementation(async id => {
    if (id === current.run.runId) {
      if (cause === 'foreign Run') return await actualStatus(f.previous.run.runId)
      throw new core.AgentMuxError('Original runtime observation cause', 'CONTROL_UNAVAILABLE')
    }
    return await actualStatus(id)
  })
  await f.client.refreshAgentSession(current.agentSessionId)
  const uncertain = await phase(f, 'paused')
  expect(uncertain.supervision, JSON.stringify(uncertain.supervision)).toMatchObject({ reason: 'runtime-unverified', attemptCount: 2, attemptLimit: 4,
    observationError: { code: cause === 'foreign Run' ? 'AGENT_SESSION_RUN_MISMATCH' : 'CONTROL_UNAVAILABLE' } })
  if (cause === 'unavailable Runtime') expect(uncertain.supervision!.observationError!.message).toBe('Original runtime observation cause')
  status.mockRestore()
  await f.client.refreshAgentSession(current.agentSessionId)
  await phase(f, 'observing')
  expect(f.start).toHaveBeenCalledTimes(2); await f.write(f.client.agentSession(current.agentSessionId))
})
it('keeps the exact observer failure cause and healthy Native capability after its bounded observation budget', async () => {
  const f = await fixture(), actualWatch = f.inner.kernel.observeLifecycle.bind(f.inner.kernel)
  let fail: ((error: any) => void) | undefined
  vi.spyOn(f.inner.kernel, 'observeLifecycle').mockImplementation(async (run: any, changed: any) => {
    fail = changed; return await actualWatch(run, changed)
  })
  await f.recover({ recheckMaxAttempts: 1 })
  await runningRetry(f)
  const current = (await f.store.readMetadata(f.previous.agentSessionId))!
  fail!(new core.AgentMuxError('Original exact observer cause', 'CONTROL_UNAVAILABLE'))
  const root = await phase(f, 'paused')
  expect(root.supervision).toMatchObject({ reason: 'runtime-unverified', observationError: { code: 'CONTROL_UNAVAILABLE', message: 'Original exact observer cause' } })
  expect(f.events.some(event => event.evidence?.run?.runId === current.run.runId && event.message.includes('Original exact observer cause'))).toBe(true)
  expect((await f.inner.kernel.status(current.run.runId)).state.type).toBe('running')
  await f.write(f.client.agentSession(current.agentSessionId)); expect(f.start).toHaveBeenCalledTimes(2); expect(f.stop).not.toHaveBeenCalled()
})
it('dispose cancels a never-replying status observation and ignores its late result without changing the original Run', async () => {
  const f = await fixture(); await f.recover()
  await runningRetry(f)
  const current = (await f.store.readMetadata(f.previous.agentSessionId))!, actual = await f.inner.kernel.status(current.run.runId)
  let entered!: () => void, release!: (run: any) => void
  const waiting = new Promise<void>(resolve => { entered = resolve }), status = new Promise(resolve => { release = resolve })
  vi.spyOn(f.inner.kernel, 'status').mockImplementation(() => { entered(); return status })
  await f.client.refreshAgentSession(current.agentSessionId); await waiting
  const before = await f.store.readMetadata(current.agentSessionId), writes = vi.spyOn(f.store, 'compareAndSwapMetadata')
  let disposed = false
  void f.client.dispose().then(() => { disposed = true })
  let completedWrites = 0
  try { await vi.waitFor(() => expect(disposed).toBe(true)); completedWrites = writes.mock.calls.length }
  finally { release(actual) }
  await Promise.resolve(); await Promise.resolve()
  expect(await f.store.readMetadata(current.agentSessionId)).toEqual(before)
  expect(writes).toHaveBeenCalledTimes(completedWrites); expect(f.start).toHaveBeenCalledTimes(2); expect(f.stop).not.toHaveBeenCalled()
  const reader = await f.reader(); await f.write(current, reader)
})
it('keeps signal-only termination unknown rather than inferring a nonzero crash', async () => {
  const f = await fixture('immediate', { signal: 'SIGTERM', delayMs: 50 }), first = await f.recover()
  expect(first.kind).toBe('resumed')
  const root = await phase(f, 'paused')
  expect(root.supervision!.reason).toBe('exit-outcome-unverified'); expect(f.start).toHaveBeenCalledTimes(1)
  const run = await f.inner.kernel.status(f.client.agentSession(f.previous.agentSessionId).run.runId)
  expect(run.state.type).toBe('exited'); expect(run.state.signal).not.toBeNull()
})
async function pausedExit(cause: 'signal' | 'interrupted', { standing = true, retryMaxAttempts = 3 } = {}) {
  const interrupted = cause === 'interrupted'
  const f = await fixture('immediate', { signal: 'SIGTERM', delayMs: 50, alwaysFail: retryMaxAttempts === 0 })
  if (interrupted) await writeFile(join(f.root, 'attempted'), 'yes')
  const { agentSessionId } = f.previous
  const continuitySource = { sourceId: 'original-arrangement', revision: 'original-binding' }
  const definition = { agentSessionId, intentId: 'original-intent', operationId: 'original-source',
    prompt: 'The pending work stays with its original owner.', continuitySource }
  if (standing) await f.client.saveAgentFuturePromptIntent({ ...definition, active: true })
  const request = { agentSessionId, trigger: 'standing-maintenance', policy: { continuationEnabled: false, recheckMaxAttempts: 1, retryMaxAttempts },
    ...(standing ? { standingIntent: { ...continuitySource, intentId: definition.intentId, operationId: definition.operationId } } : {}) }
  const first = await f.client.ensureAgentContinuity({ ...request, expectedRun: f.previous.run, operationId: 'automatic-root' })
  assert(first.kind === 'resumed')
  let owner = f
  if (interrupted) {
    await f.client.dispose()
    await f.restartDaemon()
    owner = { ...f, ...await f.reader() }
    expect((await owner.kernel.status(first.run.runId)).state).toMatchObject({ type: 'interrupted', reason: 'daemon_restart' })
  }
  const root = await phase(owner, 'paused')
  expect(root.supervision).toMatchObject({ reason: 'exit-outcome-unverified', attemptCount: 1,
    process: { state: interrupted ? 'interrupted' : 'exited', run: first.run } })
  const check = { ...request, expectedRun: first.run, operationId: 'next-observation' }
  const drain = () => owner.inner.recovery.continuitySupervisor.serialize(agentSessionId, async () => {})
  await drain()
  return { ...owner, check, drain }
}

it.each(['signal', 'interrupted'] as const)('observes the same paused exit (%s) without rewriting the Session or renewing the original budget', async cause => {
  const f = await pausedExit(cause, { standing: cause === 'interrupted' })
  const { agentSessionId, expectedRun } = f.check
  const status = vi.spyOn(f.kernel, 'status'), writes = vi.spyOn(f.store, 'compareAndSwapMetadata')
  const lifecycle = vi.spyOn(f.store, 'readLifecycleReservation')
  const phases: string[] = []
  f.client.onEvent((event: AgentMuxClientEvent) => {
    if (event.type === 'agent-session' && event.session.agentSessionId === agentSessionId) phases.push(rootOf(event.session).supervision!.phase)
  })
  const before = await f.store.readMetadata(agentSessionId)
  for (let n = 0; n < 4; n++) {
    expect(await f.client.ensureAgentContinuity(f.check)).toMatchObject({ kind: 'pending', reason: 'recovery-supervised',
      evidence: { kind: 'run-ended', state: cause === 'interrupted' ? 'interrupted' : 'exited' }, continuity: { operationId: 'automatic-root' } })
    await f.drain()
  }
  expect({ writes: writes.mock.calls.length, phases }).toEqual({ writes: 0, phases: [] })
  expect(status.mock.calls.map(([id]) => id)).toEqual(Array(4).fill(expectedRun.runId))
  expect(lifecycle).toHaveBeenCalledTimes(4)
  expect(await f.store.readMetadata(agentSessionId)).toEqual(before)
  // A different verified outcome must still reach the same durable owner and its subscribers.
  const ended = await f.kernel.status(expectedRun.runId)
  status.mockResolvedValue({ ...ended, state: { type: 'exited', code: 0, signal: null } })
  await f.client.ensureAgentContinuity(f.check)
  await f.drain()
  expect(rootOf((await f.store.readMetadata(agentSessionId))!).supervision).toMatchObject({
    phase: 'settled', reason: 'normal-exit', attemptCount: 1, process: { run: expectedRun, exitCode: 0 } })
  expect(phases).toContain('settled')
  f.noReplacement()
})

it('the original standing intent cannot renew a zero retry budget on successive signals', async () => {
  const f = await pausedExit('signal', { retryMaxAttempts: 0 })
  const { agentSessionId } = f.check
  const writes = vi.spyOn(f.store, 'compareAndSwapMetadata')
  const old = rootOf((await f.store.readMetadata(agentSessionId))!)
  expect(old.supervision).toMatchObject({ attemptCount: 1, attemptLimit: 1 })
  for (let n = 0; n < 3; n++) {
    const { run } = await f.client.observeAgentRun(agentSessionId)
    await f.client.ensureAgentContinuity({ ...f.check, expectedRun: run, operationId: 'check-' + run.runId })
    await f.drain()
    await phase(f, 'paused')
  }
  f.noReplacement()
  expect(writes.mock.calls.length).toBe(0)
  expect(rootOf((await f.store.readMetadata(agentSessionId))!)).toEqual(old)
})

it.each(['cancel', 'stop'])('a fresh standing request respects %s on the original attempt', async cause => {
  const f = await pausedExit('interrupted')
  const { agentSessionId, expectedRun } = f.check
  if (cause === 'cancel') await f.client.controlAgentContinuity({ agentSessionId, expectedRun, action: 'cancel',
    intentOperationId: 'automatic-root', operationId: 'cancel-original' })
  if (cause === 'stop') vi.spyOn(f.store, 'readLifecycleReservation').mockResolvedValue({
    kind: 'stop', expectedRun, agentSessionId, operationId: 'original-stop' } as any)
  const result = await f.client.ensureAgentContinuity(f.check)
  expect(result).toMatchObject({ kind: 'pending', reason: cause === 'cancel' ? 'intent-cancelled' : 'recovery-supervised' })
  await f.drain()
  const saved = (await f.store.readMetadata(agentSessionId))!
  expect(saved.continuityOperations![f.check.operationId]).toBeUndefined()
  expect(rootOf(saved).supervision).toMatchObject({ attemptCount: 1, attemptLimit: 4,
    phase: 'cancelled', reason: cause === 'stop' ? 'user-stop' : 'explicit-control' })
  f.noReplacement()
})

it.each(['lifecycle', 'runtime'])('a verified exit clears the resolved %s error and repeated observations stay read-only', async source => {
  const f = await pausedExit('signal')
  const { agentSessionId } = f.check
  const failure = source === 'lifecycle' ? vi.spyOn(f.store, 'readLifecycleReservation') : vi.spyOn(f.kernel, 'status')
  failure.mockRejectedValue(new Error('read gap'))
  await f.client.ensureAgentContinuity(f.check)
  await f.drain()
  expect((await phase(f, 'paused')).supervision?.observationError?.message).toBe('read gap')
  failure.mockRestore()
  await f.client.ensureAgentContinuity(f.check)
  await f.drain()
  const recovered = await phase(f, 'paused')
  expect(recovered.supervision).toMatchObject({ reason: 'exit-outcome-unverified', attemptCount: 1 })
  expect(recovered.supervision?.observationError).toBeUndefined()
  expect(recovered.rechecks).toBe(0)
  const writes = vi.spyOn(f.store, 'compareAndSwapMetadata')
  for (let n = 0; n < 3; n++) await f.client.ensureAgentContinuity(f.check)
  await f.drain()
  expect(writes.mock.calls.length).toBe(0)
  expect(rootOf((await f.store.readMetadata(agentSessionId))!)).toEqual(recovered)
  f.noReplacement()
})

it('checks the original backend exit through the active front-end attempt without rewriting unrelated receipts', async () => {
  const f = await pausedExit('interrupted')
  const { agentSessionId, expectedRun } = f.check
  const before = (await f.store.readMetadata(agentSessionId))!, root = rootOf(before)
  const child: AgentMuxContinuityOperation = { operationId: 'reconnect', agentSessionId, intentOperationId: root.operationId,
    kind: 'reattachable', reason: 'frontend-reconnected', previousRun: expectedRun, nativeTarget: root.nativeTarget!,
    trigger: root.trigger, policy: root.policy, standingIntent: root.standingIntent!, rechecks: 0,
    admittedAt: root.observedAt, observedAt: root.observedAt, evidence: { kind: 'run-running', observedAt: root.observedAt },
    frontendReconnect: { previousFrontendId: 'previous', frontendId: 'current', outputAfterByte: 0 } }
  const operations = { ...before.continuityOperations, [child.operationId]: child,
    [root.operationId]: { ...root, supervision: { ...root.supervision!, activeAttemptOperationId: child.operationId, attemptCount: 2 } } }
  for (let i = 0; i < 128; i++) {
    const operationId = 'past-' + i
    operations[operationId] = { operationId, agentSessionId, previousRun: root.previousRun, trigger: 'automatic', policy: root.policy,
      kind: 'unavailable', reason: 'provider-unavailable', evidence: root.evidence, admittedAt: root.admittedAt, observedAt: root.observedAt, rechecks: 0 }
  }
  await f.store.compareAndSwapMetadata(before, { ...before, continuity: child, continuityOperations: operations, updatedAt: before.updatedAt + 1 })
  const writes = vi.spyOn(f.store, 'compareAndSwapMetadata')
  expect(await f.client.ensureAgentContinuity(f.check)).toMatchObject({ kind: 'pending', continuity: { operationId: child.operationId } })
  await f.drain()
  expect(writes.mock.calls.length).toBe(0)
  expect((await f.store.readMetadata(agentSessionId))!.continuityOperations).toEqual(operations)
  f.noReplacement()
})

it('a passive exit check preserves an exact refresh queued on the same Session', async () => {
  const f = await pausedExit('signal')
  const { agentSessionId, expectedRun } = f.check
  const original = await f.kernel.status(expectedRun.runId)
  const read = f.store.readLifecycleReservation.bind(f.store)
  vi.spyOn(f.store, 'readLifecycleReservation').mockImplementationOnce(async id => {
    await f.client.refreshAgentSession(agentSessionId)
    return await read(id)
  })
  const status = vi.spyOn(f.kernel, 'status').mockResolvedValueOnce(original)
    .mockResolvedValue({ ...original, state: { type: 'exited', code: 0, signal: null } })
  await f.client.ensureAgentContinuity(f.check)
  await f.drain()
  expect(status).toHaveBeenCalledTimes(2)
  expect(rootOf((await f.store.readMetadata(agentSessionId))!).supervision).toMatchObject({ phase: 'settled', reason: 'normal-exit' })
  f.noReplacement()
})

it('a failed passive exit check preserves a new root queued by a concurrent refresh', async () => {
  const f = await pausedExit('signal'), writer = await f.reader()
  const { agentSessionId, expectedRun } = f.check
  await writer.inner.recovery.continuitySupervisor.serialize(agentSessionId, async () => {})
  const original = rootOf((await f.store.readMetadata(agentSessionId))!), operationId = 'later-root'
  const run = await f.kernel.status(expectedRun.runId)
  vi.spyOn(f.kernel, 'status').mockImplementationOnce(async () => {
    await writer.client.controlAgentContinuity({ agentSessionId, expectedRun, action: 'cancel',
      intentOperationId: original.operationId, operationId: 'cancel-during-check' })
    const current = (await writer.store.readMetadata(agentSessionId))!
    const next = { ...original, operationId, supervision: { ...original.supervision!, activeAttemptOperationId: operationId } }
    await writer.store.compareAndSwapMetadata(current, { ...current, continuity: next,
      continuityOperations: { ...current.continuityOperations, [operationId]: next }, updatedAt: current.updatedAt + 1 })
    await f.client.refreshAgentSession(agentSessionId)
    throw new Error('stale observation')
  }).mockResolvedValue({ ...run, state: { type: 'exited', code: 0, signal: null } })
  await expect(f.client.ensureAgentContinuity(f.check)).resolves.toMatchObject({ kind: 'pending',
    evidence: { kind: 'run-unknown', message: 'stale observation' } })
  await f.drain()
  const saved = (await f.store.readMetadata(agentSessionId))!
  expect(rootOf(saved).supervision?.phase).toBe('cancelled')
  expect(saved.continuityOperations![operationId]!.supervision).toMatchObject({ phase: 'settled', reason: 'normal-exit' })
  f.noReplacement()
})

it('restores the original managed Session on explicit Resume after a signal, across an owner reopen and concurrent requests', async () => {
  const f = await fixture('immediate', { signal: 'SIGKILL', delayMs: 100, unconfirmedFrontend: true })
  expect((await f.recover()).kind).toBe('resumed')
  const original = await phase(f, 'paused')
  expect(original.supervision).toMatchObject({ reason: 'exit-outcome-unverified', attemptCount: 1 })
  const expectedRun = original.newRun!, agentSessionId = f.previous.agentSessionId
  await f.client.dispose()
  const reader = await f.reader()
  const resume = () => reader.client.ensureAgentContinuity({ agentSessionId, expectedRun, trigger: 'manual', operationId: 'explicit-after-kill' })
  const [first, duplicate] = await Promise.all([resume(), resume()])
  const restored = reader.client.agentSession(agentSessionId)
  for (const result of [first, duplicate]) expect(result).toMatchObject({ kind: 'resumed', session: { run: restored.run } })
  expect(restored.run).not.toEqual(expectedRun)
  expect(restored.nativeHandle).toEqual(f.previous.nativeHandle)
  expect(reader.start).toHaveBeenCalledOnce()
  expect(reader.inner.kernel.originalInvocation(reader.start.mock.calls[0]![0]).args).toEqual(['-e', f.program, 'original-native'])
  expect(reader.input).not.toHaveBeenCalled()
  expect(reader.stop).not.toHaveBeenCalled()
  await f.write(restored, reader)
  const saved = await reader.store.readMetadata(agentSessionId)
  expect(saved?.continuityOperations?.['automatic-root']?.supervision).toMatchObject({ attemptCount: 1, attemptLimit: 4 })
  expect(saved?.continuityOperations?.['explicit-after-kill']?.newRun).toEqual(restored.run)
})
it('pauses at the frozen total attempt limit without resetting input or policy', async () => {
  const f = await fixture('immediate', { alwaysFail: true }); await f.recover({ retryInitialDelayMs: 10, retryMaxDelayMs: 40, retryMaxAttempts: 2 })
  const root = await phase(f, 'paused', 12000)
  expect(root.supervision).toMatchObject({ attemptCount: 3, attemptLimit: 3, reason: 'retry-budget-exhausted' })
  expect(root.policy.retryMaxAttempts).toBe(2); expect(f.start).toHaveBeenCalledTimes(3)
  expect(root.launchInput).toBeUndefined(); expect(root.recoveryInputs).toEqual({ reminder: '', continuation: '' })
  for (const [spec] of f.start.mock.calls.slice(1)) expect(f.inner.kernel.originalInvocation(spec).args).toEqual(['-e', f.program, 'original-native'])
  expect(f.input).not.toHaveBeenCalled(); expect(f.stop).not.toHaveBeenCalled()
})
it('freezes deterministic backoff before dispatch and keeps its original schedule on read-only refresh', async () => {
  const f = await fixture(); await f.recover({ retryInitialDelayMs: 1200, retryMaxDelayMs: 1200 })
  const root = await phase(f, 'retry-wait'), next = root.supervision!.nextAttemptAt!
  expect(root.supervision!.attemptCount).toBe(1); expect(next - root.supervision!.observedAt).toBeGreaterThanOrEqual(1200)
  expect(next - root.supervision!.observedAt).toBeLessThanOrEqual(1500)
  await f.client.refreshAgentSession(f.previous.agentSessionId)
  expect(rootOf((await f.store.readMetadata(f.previous.agentSessionId))!).supervision!.nextAttemptAt).toBe(next)
  expect(f.start).toHaveBeenCalledTimes(1)
})
it('reconciles the unknown original Start before allocating any later attempt', async () => {
  const f = await fixture()
  f.start.mockRejectedValueOnce(new core.AgentMuxError('Original Start unknown', 'CONTROL_UNAVAILABLE', undefined, { disposition: 'unknown', confirmedInputBytes: null }))
  const first = await f.recover({ recheckIntervalMs: 10, recheckMaxAttempts: 2 })
  expect(first.kind).toBe('pending')
  const root = await phase(f, 'paused')
  expect(root.supervision).toMatchObject({ attemptCount: 1, reason: 'original-operation-unconfirmed' })
  expect(f.start).toHaveBeenCalledTimes(1); expect(await f.correlation()).toBeUndefined()
  expect(await f.store.readLifecycleReservation(f.previous.agentSessionId)).toMatchObject({ kind: 'resume', preparedSession: { continuity: { operationId: 'automatic-root' } } })
  expect(f.input).not.toHaveBeenCalled(); expect(f.stop).not.toHaveBeenCalled()
})
it('two Core observers and timers converge on one deterministic later attempt', async () => {
  const f = await fixture()
  await f.recover({ retryInitialDelayMs: 300, retryMaxDelayMs: 300 })
  await phase(f, 'retry-wait')
  const second = await f.reader()
  await vi.waitFor(async () => {
    const canonical = (await f.store.readMetadata(f.previous.agentSessionId))!
    expect(rootOf(canonical).supervision!.attemptCount, JSON.stringify({ canonical, events: f.clients.map(client => client.events) })).toBe(2)
    expect((await f.inner.kernel.status(canonical.run.runId)).state.type).toBe('running')
  })
  expect(f.clients.reduce((count: number, client: any) => count + client.start.mock.calls.length, 0)).toBe(2)
  expect(f.clients.reduce((count: number, client: any) => count + client.input.mock.calls.length, 0)).toBe(0)
})
it('a canonical Store binding protects a healthy Native Run from an earlier Core observer cache', async () => {
  const f = await fixture(), stale = await f.reader()
  await f.recover()
  await runningRetry(f)
  const canonical = (await f.store.readMetadata(f.previous.agentSessionId))!
  expect(stale.client.agentSession(canonical.agentSessionId).run).toEqual(f.previous.run)
  stale.inner.recovery.continuitySupervisor.observe(canonical)
  await stale.inner.recovery.continuitySupervisor.tails.get(canonical.agentSessionId)
  const observed = rootOf((await f.store.readMetadata(canonical.agentSessionId))!).supervision!
  expect(observed.process?.state).toBe('running')
  expect(observed).toMatchObject({ phase: 'observing', process: { run: canonical.run } })
  expect((await stale.inner.kernel.status(canonical.run.runId)).state.type).toBe('running')
  expect(stale.start).not.toHaveBeenCalled(); expect(stale.stop).not.toHaveBeenCalled(); expect(stale.input).not.toHaveBeenCalled()
})
it('verified exact cancellation wins before the same recovery Run later exits nonzero', async () => {
  const f = await fixture('immediate', { delayMs: 200 }); await f.recover()
  await rootUpdate(f, (root, session) => ({ ...root, supervision: { ...root.supervision,
    cancellation: { source: 'native-hook', operationId: 'verified-cancellation', run: session.run, nativeTarget: session.nativeHandle, observedAt: Date.now() } } }))
  expect((await phase(f, 'cancelled')).supervision!.reason).toBe('explicit-cancellation')
  await vi.waitFor(async () => expect((await f.inner.kernel.status(f.client.agentSession(f.previous.agentSessionId).run.runId)).state).toMatchObject({ type: 'exited', code: 7 }))
  expect(f.start).toHaveBeenCalledTimes(1); expect(f.stop).not.toHaveBeenCalled(); expect(f.input).not.toHaveBeenCalled()
})
it('a stale cancellation does not authorize cancelling the current recovery intent', async () => {
  const f = await fixture('immediate', { delayMs: 150 }); await f.recover()
  await rootUpdate(f, root => ({ ...root, supervision: { ...root.supervision,
    cancellation: { source: 'native-hook', operationId: 'old-cancellation', run: f.previous.run, nativeTarget: f.previous.nativeHandle, observedAt: Date.now() } } }))
  await vi.waitFor(async () => expect(f.start).toHaveBeenCalledTimes(2))
  expect(rootOf((await f.store.readMetadata(f.previous.agentSessionId))!).supervision!.phase).not.toBe('cancelled')
})
it('pending durable Stop prevents retry after a later nonzero exit', async () => {
  const f = await fixture('immediate', { delayMs: 250 }); await f.recover()
  const session = f.client.agentSession(f.previous.agentSessionId)
  f.stop.mockRejectedValueOnce(new core.AgentMuxError('Original Stop unavailable', 'CONTROL_UNAVAILABLE'))
  await expect(f.client.stopAgent(session.agentSessionId, session.run)).rejects.toThrow()
  expect(await f.store.readLifecycleReservation(session.agentSessionId)).toMatchObject({ kind: 'stop' })
  expect((await phase(f, 'cancelled')).supervision!.reason).toBe('user-stop')
  expect(f.start).toHaveBeenCalledTimes(1)
})
it('a Stop for another Run does not cancel the current recovery intent', async () => {
  const f = await fixture('immediate', { delayMs: 150 })
  vi.spyOn(f.store, 'readLifecycleReservation').mockResolvedValue({ kind: 'stop', expectedRun: f.previous.run,
    reservationId: 'old-stop', ownerId: 'old-owner', ownerPid: process.pid, agentSessionId: f.previous.agentSessionId,
    operationId: 'old-stop', expiresAt: Number.MAX_SAFE_INTEGER, stopOperation: { daemonInstance: 'old-runtime', operationKey: 'old-stop', runId: f.previous.run.runId } } as any)
  await f.recover()
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(2), { timeout: 5000 })
  expect(rootOf((await f.store.readMetadata(f.previous.agentSessionId))!).supervision!.phase).not.toBe('cancelled')
})
it.each(['Host', 'native target', 'Run'] as const)('reports a superseded %s when the durable retry becomes due without authorizing another Start', async changed => {
  const f = await fixture('immediate', { alwaysFail: changed === 'Host' })
  const otherRun = changed === 'Run' ? await f.nativeStart(f.inner.kernel.prepareStart({ operationKey: 'other-run',
    program: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: f.root, env: {} }), 'other-run') : undefined
  await f.recover({ retryInitialDelayMs: 1200, retryMaxDelayMs: 1200 })
  await vi.waitFor(async () => expect(rootOf((await f.store.readMetadata(f.previous.agentSessionId))!).supervision)
    .toMatchObject({ phase: 'retry-wait', attemptCount: changed === 'Host' ? 2 : 1 }), { timeout: 7000 })
  const session = (await f.store.readMetadata(f.previous.agentSessionId))!
  const changedBinding = changed === 'Host' ? { hostId: 'another-host' }
    : otherRun ? { run: { runId: otherRun.runId } } : { nativeHandle: { ...session.nativeHandle!, sessionId: 'another-native' } }
  const foreign: AgentMuxStoredAgentSession = { ...session, ...changedBinding, updatedAt: session.updatedAt + 1 }
  let changedRunReads = 0
  if (otherRun) {
    foreign.retiredRuns = [...session.retiredRuns, session.run]
    delete foreign.nativeBinding
    delete foreign.nativePromptPredecessor
    delete foreign.nativeConfirmation
    delete foreign.nativeSourceObservation
    const deps = f.inner.recovery.continuitySupervisor.deps
    const read = deps.readStartup.bind(deps)
    vi.spyOn(deps, 'readStartup').mockImplementation(async id => {
      const saved = await read(id)
      if (saved?.run.runId === otherRun.runId && ++changedRunReads === 2) throw new Error('The scoped Store read is temporarily unavailable.')
      return saved
    })
  }
  const before = f.events.length
  await f.store.compareAndSwapMetadata(session, foreign)
  if (changed === 'Host') {
    expect(rootOf(session).newRun).not.toEqual(session.run)
    await vi.waitFor(() => expect(f.events.slice(before)).toContainEqual(expect.objectContaining({
      agentSessionId: session.agentSessionId, code: 'AGENT_CONTINUITY_OBSERVATION_UNCONFIRMED',
      message: expect.stringContaining('The original recovery Host changed'),
      evidence: expect.objectContaining({ run: session.run }),
    })), { timeout: 5000 })
  } else {
    expect((await phase(f, 'paused')).supervision!.reason).toBe(otherRun ? 'current-run-changed' : 'original-target-changed')
  }
  expect(await f.store.readMetadata(session.agentSessionId)).toMatchObject(changedBinding)
  if (otherRun) {
    expect(changedRunReads).toBeGreaterThan(2)
    expect((await f.inner.kernel.status(otherRun.runId)).state.type).toBe('running')
  }
  expect(f.start).toHaveBeenCalledTimes(changed === 'Host' ? 2 : 1)
  expect(f.stop).not.toHaveBeenCalled(); expect(f.input).not.toHaveBeenCalled()
})

it('rechecks the original retry when its native target changes again before the Store write', async () => {
  const f = await fixture()
  await f.recover({ retryInitialDelayMs: 1200, retryMaxDelayMs: 1200 })
  await phase(f, 'retry-wait')
  const session = (await f.store.readMetadata(f.previous.agentSessionId))!
  const displaced = { ...session, nativeHandle: { ...session.nativeHandle!, sessionId: 'displaced-native' }, updatedAt: session.updatedAt + 1 }
  const deps = f.inner.recovery.continuitySupervisor.deps
  const update = deps.update.bind(deps)
  const returnOriginalBinding = vi.spyOn(deps, 'update').mockImplementation(async (expected: any, edit: any) => {
    if (expected.nativeHandle?.sessionId === 'displaced-native') {
      await f.store.compareAndSwapMetadata(displaced, { ...session, updatedAt: displaced.updatedAt + 1 })
    }
    return await update(expected, edit)
  })
  await f.store.compareAndSwapMetadata(session, displaced)
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(2), { timeout: 9000 })
  expect(returnOriginalBinding.mock.calls.some(([expected]: any[]) => expected.nativeHandle?.sessionId === 'displaced-native')).toBe(true)
  const recovered = (await f.store.readMetadata(session.agentSessionId))!
  expect(recovered.nativeHandle).toEqual(session.nativeHandle)
  expect(rootOf(recovered).supervision).toMatchObject({ attemptCount: 2, attemptLimit: 4, phase: 'observing' })
})
it('verified context completion releases its exact observer and timers while preserving the healthy Run', async () => {
  const f = await fixture(); await f.recover()
  await runningRetry(f)
  await rootUpdate(f, (root, session) => ({ ...root, supervision: { ...root.supervision, contextEvidence: {
    source: 'native-hook', hookReceiptId: 'context-complete', run: session.run, nativeTarget: session.nativeHandle, observedAt: Date.now() } } }))
  expect((await phase(f, 'settled')).supervision!.reason).toBe('context-observed')
  await vi.waitFor(() => {
    expect(f.inner.recovery.continuitySupervisor.watches.size).toBe(0); expect(f.inner.recovery.continuitySupervisor.timers.size).toBe(0)
    expect(f.inner.recovery.continuitySupervisor.facts.size).toBe(0)
  })
  await f.write(f.client.agentSession(f.previous.agentSessionId)); expect(f.start).toHaveBeenCalledTimes(2); expect(f.stop).not.toHaveBeenCalled()
})
it('confirmed retirement preserves its original identity history and releases recovery scheduling', async () => {
  const f = await fixture(); await f.recover()
  await runningRetry(f)
  const current = f.client.agentSession(f.previous.agentSessionId)
  await f.client.stopAgent(current.agentSessionId, current.run)
  expect(await f.store.readMetadata(current.agentSessionId)).toBeNull()
  expect(await f.store.loadRetiredAgentSessions()).toContainEqual(expect.objectContaining({ agentSessionId: current.agentSessionId, run: current.run }))
  await vi.waitFor(() => { expect(f.inner.recovery.continuitySupervisor.roots.size).toBe(0); expect(f.inner.recovery.continuitySupervisor.watches.size).toBe(0) })
  expect(f.start).toHaveBeenCalledTimes(2); expect(f.stop).toHaveBeenCalledTimes(1)
})
it('cancellation before the atomic prepare claim prevents Start even after controller admission', async () => {
  const f = await fixture(), prepare = f.store.prepareResume.bind(f.store)
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve }), held = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(f.store, 'prepareResume').mockImplementation(async (reservation, session, dispatch) => {
    if (session.continuity?.intentOperationId) { enter(); await held }
    return await prepare(reservation, session, dispatch)
  })
  await f.recover(); await entered
  await rootUpdate(f, root => ({ ...root, supervision: { ...root.supervision, phase: 'cancelled', reason: 'explicit-control', observedAt: Date.now() } }))
  release(); await phase(f, 'cancelled')
  await vi.waitFor(() => expect(f.inner.pendingLifecycleBindings.size).toBe(0))
  expect(f.start).toHaveBeenCalledTimes(1); expect(f.stop).not.toHaveBeenCalled()
})
it('cancellation after the atomic claim preserves the admitted Start and forbids another one', async () => {
  const f = await fixture(), prepare = f.store.prepareResume.bind(f.store)
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve }), held = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(f.store, 'prepareResume').mockImplementation(async (reservation, session, dispatch) => {
    const result = await prepare(reservation, session, dispatch)
    if (session.continuity?.intentOperationId) { enter(); await held }
    return result
  })
  await f.recover(); await entered
  await rootUpdate(f, root => ({ ...root, supervision: { ...root.supervision, phase: 'cancelled', reason: 'explicit-control', observedAt: Date.now() } }))
  release()
  await vi.waitFor(async () => expect((await f.store.readLifecycleReservation(f.previous.agentSessionId))).toBeNull())
  await phase(f, 'cancelled'); expect(f.start).toHaveBeenCalledTimes(2)
  const current = (await f.store.readMetadata(f.previous.agentSessionId))!
  expect((await f.inner.kernel.status(current.run.runId)).state.type).toBe('running'); expect(f.stop).not.toHaveBeenCalled()
})
it('a supervised fast fatal keeps its exact failed new Run while direct resume retains its rollback contract', async () => {
  const f = await fixture('immediate', { handshake: true, alwaysFail: true }), result = await f.recover({ retryMaxAttempts: 0 })
  expect(result.kind).toBe('resumed')
  const root = await phase(f, 'paused'), session = (await f.store.readMetadata(f.previous.agentSessionId))!
  expect(session.run).not.toEqual(f.previous.run); expect(root.newRun).toEqual(session.run)
  expect(root.errorCode).toBe('AGENT_TERMINAL_HANDSHAKE_FAILED'); expect(f.stop).not.toHaveBeenCalled(); expect(f.start).toHaveBeenCalledTimes(1)
})

it('a new Core process resumes the durable original schedule and counter with context-only input', async () => {
  if (!process.env.AGENTMUX_TEST_CONTINUITY_SUPERVISION_ENTRY) throw new Error('This process proof requires the source-bound compiled Core gate entry.')
  const f = await fixture(); await f.recover({ retryInitialDelayMs: 1200, retryMaxDelayMs: 1200 })
  const saved = await phase(f, 'retry-wait'), nextAttemptAt = saved.supervision!.nextAttemptAt
  await f.client.dispose()
  const config = join(f.root, 'reader-config.json')
  await writeFile(config, JSON.stringify({ program: f.program, storePath: f.storePath, agentSessionId: f.previous.agentSessionId }))
  const child = spawn(process.execPath, [resolve(import.meta.dirname, 'helpers/continuity-supervision-process.mjs'), config],
    { env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  let errors = ''; child.stderr!.on('data', data => { errors += String(data) })
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) { const closed = once(child, 'exit'); child.kill('SIGTERM'); await closed }
  })
  const records: any[] = []; child.on('message', message => { records.push(message) })
  await vi.waitFor(() => { expect(child.exitCode, errors).toBeNull(); expect(records.find(row => row.kind === 'connected')).toBeDefined() },
    { timeout: 5000 })
  expect(rootOf(records.find(row => row.kind === 'connected').initial).supervision).toMatchObject({ attemptCount: 1, nextAttemptAt })
  await vi.waitFor(() => { expect(child.exitCode, errors).toBeNull(); expect(records.find(row => row.kind === 'restored')).toBeDefined() }, { timeout: 6000 })
  const restored = records.find(row => row.kind === 'restored')
  expect(restored).toMatchObject({ starts: 1, inputs: 0, session: { agentSessionId: f.previous.agentSessionId, nativeHandle: f.previous.nativeHandle } })
  const reader = await f.reader(); await f.write(restored.session, reader)
  const closed = once(child, 'exit'); child.send({ kind: 'dispose' }); await closed
  expect(child.exitCode, errors).toBe(0)
})
it('reports recovery activity from the exact original operation over read-only public RPC', async () => {
  const f = await fixture(), reader = await f.hostedReader()
  const request = { hostId: 'local' }
  const before = await reader.rpc.call('agent.recovery.activity', request)
  expect(before).toMatchObject({ hostId: 'local', events: [] })
  await expect(reader.rpc.call('agent.recovery.activity', { hostId: 'unrecognized-host' }))
    .rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })

  await f.recover({}, reader)
  const running = await runningRetry(f)
  await vi.waitFor(async () => {
    const activity = await reader.rpc.call('agent.recovery.activity', request)
    const subject = { agentSessionId: f.previous.agentSessionId, operationId: 'automatic-root' }
    expect(activity.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ ...subject, kind: 'queue', lane: 'observation', stage: 'began' }),
      expect.objectContaining({ ...subject, kind: 'queue', lane: 'start', stage: 'began' }),
      expect.objectContaining({ ...subject, kind: 'receipt', status: 'resumed', contextConfirmed: false,
        previousRunId: f.previous.run.runId, newRunId: running.run.runId, attemptCount: 2 })
    ]))
    expect(activity.events.map((event: { sequence: number }) => event.sequence)).toEqual(
      [...new Set(activity.events.map((event: { sequence: number }) => event.sequence))].sort((a, b) => Number(a) - Number(b)))
  })
  const localSample = f.client.readRecoveryActivity()
  const admitted = localSample.events.find(event => event.kind === 'receipt' && event.status === 'resumed')
  const transition = localSample.events.find(event => event.kind === 'queue')
  expect(admitted).toBeDefined()
  expect(transition).toBeDefined()
  expect(Reflect.set(admitted!, 'contextConfirmed', true)).toBe(false)
  expect(Reflect.set(transition!.sample, 'waiting', 99)).toBe(false)
  const independentRead = await reader.rpc.call('agent.recovery.activity', request)
  expect(independentRead.events).toContainEqual(admitted)
  expect(independentRead.events).toContainEqual(transition)
  // Publish the newer pointer and the exact Hook evidence in the same Store update.
  const pointerId = 'later-manual-operation'
  await vi.waitFor(async () => {
    const updated = await f.inner.recovery.ports.sessions.updateExactAgentSession(running.agentSessionId, running.run, (session: AgentMuxAgentSession) => {
      const { intentOperationId: _parent, ...pointed } = session.continuity!
      const pointer = { ...pointed, operationId: pointerId, trigger: 'manual' as const }
      const root = rootOf(session)
      const observedAt = Date.now()
      const observedRoot = { ...root, supervision: { ...root.supervision!, contextEvidence: {
        source: 'native-hook' as const, hookReceiptId: 'context-complete', run: session.run, nativeTarget: root.nativeTarget!, observedAt
      } } }
      return { ...session, continuity: pointer,
        continuityOperations: { ...session.continuityOperations, [pointerId]: pointer, [root.operationId]: observedRoot },
        updatedAt: Math.max(session.updatedAt + 1, observedAt) }
    })
    f.inner.publishSession(updated)
  })
  expect((await phase(f, 'settled')).supervision!.reason).toBe('context-observed')
  expect((await f.store.readMetadata(running.agentSessionId))?.continuity?.operationId).toBe(pointerId)
  const compiled = await runCompiledObjectCli(['agent', 'recovery', 'activity', '--host', 'local'], objectCliEnvironment(f.root))
  expect(compiled.code, compiled.stderr).toBe(0)
  expect(JSON.parse(compiled.stdout).result.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ operationId: 'automatic-root', status: 'resumed', newRunId: running.run.runId, contextConfirmed: true })
  ]))
  const starts = f.start.mock.calls.length
  const future = await reader.rpc.call('agent.recovery.activity', { ...request, since: Date.now() + 60_000 })
  expect(future.events).toEqual([])
  expect(f.start).toHaveBeenCalledTimes(starts)
  expect(f.input).not.toHaveBeenCalled()
  expect(f.stop).not.toHaveBeenCalled()
})

it('reports recovery activity for an unknown Start without granting another Start', async () => {
  const f = await fixture(), { client, rpc } = await f.hostedReader()
  f.start.mockRejectedValueOnce(new core.AgentMuxError('Start response was lost.', 'CTXMUX_backend_unavailable'))
  expect(await f.recover({ recheckIntervalMs: 20 }, { client })).toMatchObject({ kind: 'pending', reason: 'operation-unconfirmed' })
  await phase(f, 'paused')
  const activity = await rpc.call('agent.recovery.activity', { hostId: 'local' })
  expect(activity.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ agentSessionId: f.previous.agentSessionId, operationId: 'automatic-root',
      previousRunId: f.previous.run.runId, status: 'pending', action: 'start', reason: 'operation-unconfirmed', supervisionReason: 'original-operation-unconfirmed',
      phase: 'paused', contextConfirmed: false })
  ]))
  expect(activity.events.some(event => 'contextConfirmed' in event && event.contextConfirmed)).toBe(false)
  const cancelled = await f.client.controlAgentContinuity({ action: 'cancel', agentSessionId: f.previous.agentSessionId,
    expectedRun: f.previous.run, intentOperationId: 'automatic-root', operationId: 'cancel-original-check' })
  expect(cancelled.receipt.outcome).toBe('cancelled')
  const after = await rpc.call('agent.recovery.activity', { hostId: 'local' })
  expect(after.events.at(-1)).toMatchObject({ action: 'start', phase: 'cancelled',
    reason: 'operation-unconfirmed', supervisionReason: 'explicit-control', contextConfirmed: false })
  expect(f.start).toHaveBeenCalledOnce()
  expect(f.stop).not.toHaveBeenCalled()
  expect(f.input).not.toHaveBeenCalled()
})

it('reports recovery activity for the exact reconnect action and late child continuation', async () => {
  const activity = new RecoveryActivity()
  const f = await fixture()
  const at = Date.now()
  const previousRun = f.previous.run, newRun = { runId: 'new-run' }
  const queue = { waiting: 0, inFlight: 0, capacity: 2, nextCheckAt: null }
  const original: AgentMuxContinuityOperation = {
    operationId: 'original-recovery', agentSessionId: f.previous.agentSessionId, trigger: 'startup',
    kind: 'pending', reason: 'operation-unconfirmed', previousRun, admittedAt: at, observedAt: at, rechecks: 0,
    policy: core.DEFAULT_AGENT_CONTINUITY_POLICY, evidence: { kind: 'run-running', observedAt: at },
    initializationRecovery: { actorId: 'actor', lifecycleOperationId: 'initialization', run: previousRun,
      previousFrontendId: 'old', outputAfterByte: 0,
      observation: { frontendId: 'old', state: 'detached', backendState: 'running', source: 'managed-process', observedAt: at } },
    frontendReconnect: { previousFrontendId: 'old', outputAfterByte: 0 }
  }
  const newer: AgentMuxContinuityOperation = { ...original, operationId: 'current-manual-operation', trigger: 'manual' }
  activity.receipt({ ...f.previous, continuity: newer, continuityOperations: { [original.operationId]: original } }, original.operationId)
  const snapshot = () => activity.snapshot(undefined, { observation: queue, start: queue })
  expect(snapshot().events.at(-1)).toMatchObject({ action: 'frontend', reason: 'operation-unconfirmed' })

  const resumed: AgentMuxContinuityOperation = { ...original, kind: 'resumed', newRun, reason: 'supervised-retry',
    interruptedWorking: true, recoveryInputs: { reminder: '', continuation: 'Continue the original work.' },
    nativeTarget: { kind: 'provider', providerId: f.provider.id, sessionId: 'original-native' } }
  const packet = createContinuityInputDelivery(resumed)!
  const child: AgentMuxContinuityOperation = { ...resumed, operationId: 'active-attempt', intentOperationId: original.operationId,
    recoveryDelivery: packet }
  const root: AgentMuxContinuityOperation = { ...original, supervision: {
    phase: 'observing', reason: 'original-operation', observedAt: at, activeAttemptOperationId: child.operationId, attemptCount: 2, attemptLimit: 4
  } }
  activity.receipt({ ...f.previous, continuity: newer, continuityOperations: { [root.operationId]: root, [child.operationId]: child } }, child.operationId)
  expect(snapshot().events.at(-1)).toMatchObject({ operationId: root.operationId, attemptOperationId: child.operationId,
    continuation: 'waiting', newRunId: newRun.runId })

  const next: AgentMuxContinuityOperation = { ...resumed, operationId: 'next-attempt', intentOperationId: root.operationId,
    newRun: { runId: 'next-run' } }
  const operations = { [root.operationId]: { ...root, supervision: { ...root.supervision!, activeAttemptOperationId: next.operationId } },
    [next.operationId]: next, [child.operationId]: child }
  const projected = { ...f.previous, continuity: newer, continuityOperations: operations }
  activity.receipt(projected, root.operationId)
  const current = snapshot().events.at(-1)
  expect(current).toMatchObject({ kind: 'receipt', attemptOperationId: next.operationId, newRunId: next.newRun!.runId })
  operations[child.operationId] = { ...child, recoveryDelivery: { ...packet, phase: 'accepted', observedAt: Date.now() } }
  activity.receipt(projected, child.operationId)
  const after = parseRecoveryActivitySnapshot(snapshot(), 'local')
  expect(after.events.at(-1)).toMatchObject({ kind: 'continuation', phase: 'accepted', operationId: root.operationId,
    attemptOperationId: child.operationId, runId: newRun.runId })
  expect(after.events.filter(event => event.kind === 'receipt').at(-1)).toEqual(current)

  operations[root.operationId] = { ...operations[root.operationId]!, newRun: previousRun,
    recoveryDelivery: { ...packet, phase: 'accepted', observedAt: Date.now(),
      context: { ...packet.context, newRun: previousRun },
      key: { ...packet.key, expectedRun: previousRun } } }
  activity.receipt(projected, root.operationId)
  const withFirstAttempt = parseRecoveryActivitySnapshot(snapshot(), 'local')
  expect(withFirstAttempt.events.at(-1)).toMatchObject({ kind: 'continuation', phase: 'accepted',
    operationId: root.operationId, attemptOperationId: root.operationId, runId: previousRun.runId })
  expect(withFirstAttempt.events.filter(event => event.kind === 'receipt').at(-1)).toEqual(current)
})

it('existing Hosted ensure and actual inspect/refresh CLI expose original process and attempt facts', async () => {
  if (!process.env.AGENTMUX_TEST_OBJECT_CLI) throw new Error('This public proof requires the source-bound compiled CLI gate entry.')
  const f = await fixture(), reader = await f.hostedReader()
  const first = await f.recover({}, reader)
  expect(first.kind).toBe('resumed')
  const running = await runningRetry(f)
  expect((await f.inner.kernel.status(running.run.runId)).state.type).toBe('running')
  const inspected = await runCompiledObjectCli(['agent', 'inspect', '--session', f.previous.agentSessionId], objectCliEnvironment(f.root))
  expect(inspected.code, inspected.stderr).toBe(0)
  const facts = JSON.parse(inspected.stdout).result.session, root = rootOf(facts)
  expect(root.supervision, JSON.stringify(root.supervision)).toMatchObject({ attemptCount: 2, attemptLimit: 4, phase: 'observing', process: { state: 'running' } })
  expect(root.supervision!.contextEvidence).toBeUndefined(); expect(root.launchInput).toBeUndefined(); expect(root.recoveryInputs).toEqual({ reminder: '', continuation: '' })
  expect(facts.continuity.intentOperationId).toBe('automatic-root'); expect(facts.continuity.launchInput).toBeUndefined()
  const refreshed = await runCompiledObjectCli(['agent', 'refresh', '--session', f.previous.agentSessionId], objectCliEnvironment(f.root))
  expect(refreshed.code, refreshed.stderr).toBe(0); expect(rootOf(JSON.parse(refreshed.stdout).result.session).supervision!.attemptCount).toBe(2)
  expect(f.start).toHaveBeenCalledTimes(2); expect(f.input).not.toHaveBeenCalled(); expect(f.stop).not.toHaveBeenCalled()
})
