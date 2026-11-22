import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createServer, type Socket } from 'node:net'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { CtxmuxClient, PROTOCOL_VERSION } from '@ctxmux/sdk'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, defineAgentProvider } from '../src/index.js'
import { AgentMuxError } from '../src/errors.js'
import type { AgentMuxAgentSession, AgentMuxStoredAgentSession } from '../src/types.js'
import { hostedTestClient } from './helpers/hosted-runtime-port.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  const errors: unknown[] = []
  for (const close of cleanup.splice(0).reverse()) try { await close() } catch (error) { errors.push(error) }
  vi.unstubAllEnvs()
  if (errors.length) throw new AggregateError(errors, 'Private recovery cohort cleanup failed: ' + errors.map(String).join(', '))
})

it('cancels only the stalled ctxmux status connection', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'amx-status-'))
  const path = join(directory, 'r.sock'), sockets = new Set<Socket>()
  const runtime = {
    daemonInstanceId: '11111111-1111-4111-8111-111111111111', runtimeId: '22222222-2222-4222-8222-222222222222',
    runtimeIdPersistence: 'state_dir', buildId: 'ctxmuxd/status-test', protocolGeneration: PROTOCOL_VERSION,
    platform: 'macos', arch: 'aarch64', capabilities: {}
  }
  let statusSocket: Socket | undefined
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))
    createInterface({ input: socket }).on('line', line => {
      const message = JSON.parse(line)
      if (message.type === 'hello') socket.write(JSON.stringify({ type: 'hello', runtime }) + '\n')
      if (message.type === 'request' && message.request.type === 'status') statusSocket = socket
    })
  })
  cleanup.push(async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>(done => server.close(() => done()))
    await rm(directory, { recursive: true, force: true })
  })
  await new Promise<void>(done => server.listen(path, done))
  const sdk = new CtxmuxClient({ socketPath: path })
  const controller = new AbortController()
  const status = sdk.status('33333333-3333-4333-8333-333333333333', { signal: controller.signal })
  void status.catch(() => {})
  await vi.waitFor(() => expect(statusSocket).toBeDefined())
  const closed = once(statusSocket!, 'close')
  controller.abort()
  await expect(status).rejects.toThrow()
  await closed
  await expect(sdk.runtimeInfo()).resolves.toMatchObject({ runtimeId: runtime.runtimeId })
}, 4000)

it('allows another dependency group to reattach while a startup status observation is pending', async () => {
  const f = await rpcOwnerFixture(['blocked', 'available'])
  cleanup.push(f.close)
  const core = f.client as any, blocked = 'run-blocked', available = 'run-available'
  await core.registry.update('available', { runId: available }, (session: AgentMuxStoredAgentSession) => ({
    ...session, updatedAt: Date.now(),
    nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'native-available' },
    semanticStatus: { state: 'working', source: 'native-hook', observedAt: Date.now() }
  }))
  let blockedReads = 0, lifecycleReads = 0, sampled: AbortSignal | undefined
  core.kernel.status = vi.fn(async (runId: string, signal?: AbortSignal) => {
    if (runId === available && lifecycleReads <= 2) return { ...f.run(runId), state: { type: 'interrupted', reason: 'daemon_restart' } }
    if (runId !== blocked) return f.run(runId)
    if (++blockedReads <= 2) throw new AgentMuxError('Original Runtime status temporarily unavailable', 'CTXMUX_DISCONNECTED')
    sampled = signal
    return await new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  })
  const readReservation = f.store.readLifecycleReservation.bind(f.store)
  vi.spyOn(f.store, 'readLifecycleReservation').mockImplementation(async id => {
    if (id === 'available' && ++lifecycleReads <= 2) throw new AgentMuxError('Original lifecycle observation temporarily unavailable', 'CONTROL_UNAVAILABLE')
    return await readReservation(id)
  })
  const host = await hostedTestClient(f.client)
  cleanup.push(host.dispose)
  const request = (id: string, runId: string) => host.sdk.ensureAgentContinuity({ agentSessionId: id,
    expectedRun: { runId }, operationId: id + '-startup', trigger: 'startup',
    policy: { recheckMaxAttempts: 1, recheckIntervalMs: 20 } })
  await expect(request('blocked', blocked)).resolves.toMatchObject({ kind: 'pending', reason: 'runtime-unverified' })
  await expect(request('available', available)).resolves.toMatchObject({ kind: 'pending', reason: 'lifecycle-unverified' })
  await vi.waitFor(async () => {
    expect(sampled).toBeDefined()
    expect((await f.store.readMetadata('available'))?.continuity).toMatchObject({ kind: 'reattachable',
      operationId: 'available-startup', supervision: { attemptCount: 0 } })
  }, { timeout: 7500 })
  expect(sampled?.aborted).toBe(false)
  expect((await f.store.readMetadata('blocked'))?.continuity).toMatchObject({ kind: 'pending', reason: 'runtime-unverified',
    supervision: { attemptCount: 0 } })
})

it('rechecks a failed pre-Start lifecycle read on the original Hosted recovery operation', async () => {
  const f = await rpcOwnerFixture(['original'], undefined, root => ({
    nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'original-native', transcriptPath: join(root, 'original.jsonl') }
  }))
  cleanup.push(f.close)
  const core = f.client as any, run = { runId: 'run-original' }
  const now = Date.now()
  await core.registry.update('original', run, (session: AgentMuxStoredAgentSession) => ({ ...session, updatedAt: now,
    semanticStatus: { state: 'working', source: 'native-hook', observedAt: now } }))
  const provider = f.client.providers.get('codex')
  core.hookServer.isRunning = () => true
  core.probePreparedAgent = vi.fn(async () => ({ providerId: 'codex', executable: provider.executable, installed: true, capabilities: provider.catalog.capabilities }))
  let runState: 'interrupted' | 'running' = 'interrupted'
  core.kernel.status = vi.fn(async () => runState === 'interrupted'
    ? { ...f.run(run.runId), state: { type: 'interrupted', reason: 'daemon_restart' } }
    : f.run(run.runId))
  const start = vi.spyOn(core.kernel, 'startPrepared')
  const host = await hostedTestClient(f.client)
  cleanup.push(host.dispose)
  vi.spyOn(f.store, 'readLifecycleReservation').mockRejectedValueOnce(new AgentMuxError('Private lifecycle read temporarily unavailable.', 'CONTROL_UNAVAILABLE'))
  const startup = await host.sdk.ensureAgentContinuity({ agentSessionId: 'original', expectedRun: run, operationId: 'original-startup',
    trigger: 'startup', policy: { recheckMaxAttempts: 1, recheckIntervalMs: 150 } })
  expect(startup).toMatchObject({ kind: 'pending', reason: 'lifecycle-unverified', nextActionAt: expect.any(Number),
    continuity: { errorCode: 'CONTROL_UNAVAILABLE', supervision: { attemptCount: 0 } } })
  runState = 'running'
  await vi.waitFor(async () => expect((await f.store.readMetadata('original'))?.continuityOperations?.['original-startup']).toMatchObject({
    kind: 'reattachable', previousRun: run, supervision: { phase: 'settled', attemptCount: 0, reason: 'original-run-reattached' }
  }))
  expect((await f.store.readMetadata('original'))?.continuityOperations?.['original-startup']?.errorCode).toBeUndefined()
  expect(start).not.toHaveBeenCalled()
})

it('checks the sampled native binding again at Start admission', async () => {
  const f = await rpcOwnerFixture(['original'], undefined, root => ({
    nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'original-native', transcriptPath: join(root, 'original.jsonl') }
  }))
  cleanup.push(f.close)
  const core = f.client as any, run = { runId: 'run-original' }
  const host = await hostedTestClient(f.client)
  cleanup.push(host.dispose)
  const now = Date.now()
  await core.registry.update('original', run, (session: AgentMuxStoredAgentSession) => ({ ...session, updatedAt: now,
    semanticStatus: { state: 'working', source: 'native-hook', observedAt: now } }))
  core.kernel.status = vi.fn(async () => ({ ...f.run(run.runId), state: { type: 'interrupted', reason: 'daemon_restart' } }))
  core.hookServer.isRunning = () => true
  const provider = f.client.providers.get('codex')
  let releaseSample!: () => void
  const held = new Promise<void>(resolve => { releaseSample = resolve })
  cleanup.push(async () => { releaseSample() })
  let checks = 0
  core.probePreparedAgent = vi.fn(async () => {
    if (++checks <= 2) throw new AgentMuxError('Private Provider temporarily unavailable.', 'CONTROL_UNAVAILABLE')
    await held
    return { providerId: 'codex', executable: provider.executable, installed: true, capabilities: provider.catalog.capabilities }
  })
  const ensure = host.sdk.ensureAgentContinuity({ agentSessionId: 'original', expectedRun: run, operationId: 'original-startup',
    trigger: 'startup', policy: { recheckMaxAttempts: 1, recheckIntervalMs: 40, retryMaxAttempts: 0 } })
  await expect(ensure).resolves.toMatchObject({ kind: 'pending', reason: 'provider-unverified' })
  await vi.waitFor(() => expect(checks).toBe(3), { timeout: 8000 })
  const original = (await f.store.readMetadata('original'))!.continuity!
  expect(original).toMatchObject({ kind: 'pending', supervision: { phase: 'paused', attemptCount: 0 } })
  await core.registry.update('original', run, (session: AgentMuxStoredAgentSession) => ({ ...session, updatedAt: Date.now(),
    nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'different-native', transcriptPath: join(f.root, 'different.jsonl') } }))
  releaseSample()
  await core.recovery.continuitySupervisor.serialize('original', async () => {})
  const current = (await f.store.readMetadata('original'))!
  expect(current.continuityOperations?.['original-startup']).toEqual(original)
  expect(current.run).toEqual(run)
  expect(current.nativeHandle?.sessionId).toBe('different-native')
})

it('samples an unavailable Runtime and accelerates the original startup cohort after it recovers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-startup-cohort-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  for (const key of Object.keys(process.env)) if (/^(AGENTMUX_|CTXMUX_)/u.test(key)) vi.stubEnv(key, undefined)
  const runtime = join(root, 'r'), durable = join(root, 's')
  await mkdir(runtime); await mkdir(durable)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', runtime)
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', durable)
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(durable, 'messages.ndjson'))
  const store = new AgentMuxFileAgentSessionStore(join(durable, 'sessions.sqlite'))
  let daemon: ChildProcess | undefined
  const stopDaemon = async () => {
    if (!daemon || daemon.exitCode !== null || daemon.signalCode !== null) return
    const stopped = once(daemon, 'exit'); daemon.kill('SIGTERM'); await stopped
  }
  const startDaemon = async () => {
    daemon = spawn(resolve(import.meta.dirname, '../vendor/ctxmux', `${process.platform}-${process.arch}`, 'bin/ctxmuxd'),
      ['--socket', join(runtime, 'ctxmux.sock'), '--state-dir', join(durable, 'ctxmux'), '--readiness-fd', '3'],
      { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] })
    let stderr = ''; daemon.stderr!.on('data', data => { stderr += data })
    await Promise.race([once(daemon.stdio[3]!, 'data'), once(daemon, 'exit').then(() => { throw Error(stderr) })])
  }
  cleanup.push(stopDaemon); await startDaemon()
  const launches = join(root, 'launches.ndjson')
  const program = `require('node:fs').appendFileSync(${JSON.stringify(launches)}, JSON.stringify(process.argv.slice(1)) + '\\n');
    process.stdin.setRawMode(true); process.stdout.write('NATIVE:' + process.argv[1]);
    process.stdin.on('data', d => process.stdout.write('LIVE:' + d)); setInterval(() => {}, 1000)`
  const provider = defineAgentProvider({ catalog: { id: 'cohort-native', label: 'Private Native', executable: process.execPath,
    expectedProcess: 'node', promptDelivery: 'positional-argv', readySignal: { kind: 'foreground-process', expectedProcess: 'node' },
    hookStrategy: { kind: 'none' }, resumeStrategy: { kind: 'provider-native', locator: 'session-id' }, acpStrategy: { kind: 'none' },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'none', providerResume: true, replyCorrelation: 'none' } },
    buildArgs: (prompt, args) => ['-e', program, ...args, ...(prompt ? [prompt] : [])],
    buildResumeArgs: id => ['-e', program, id],
    discoverNativeSession: async ({ args }) => ({ handle: { kind: 'provider', providerId: 'cohort-native', sessionId: args[0]! }, assertCurrent: async () => {} }),
    observeSessionStatus: async ({ onStatus, nativeHandle }) => {
      if (nativeHandle) onStatus({ recordId: 'original-' + nativeHandle.sessionId, nativeTurnId: 'original-turn', state: 'working', nativeObservedAt: Date.now() })
      return { dispose() {} }
    }, hook: { rules: [] } })
  const openCore = async () => {
    const client = new AgentMuxClient({ store, providers: [provider] })
    const internals = client as unknown as { hookServer: object; kernel: Pick<import('../src/ctxmux-run-adapter.js').CtxmuxRunAdapter, 'status'> }
    Object.defineProperty(internals.hookServer, 'port', { value: 0 })
    cleanup.push(() => client.dispose()); await client.connect()
    return { client, kernel: internals.kernel }
  }
  const first = await openCore()
  const ids = ['pilot', 'peer', 'manual', 'cancelled'] as const
  const originals = new Map<string, AgentMuxAgentSession>()
  const originalRun = (id: string) => originals.get(id)!.run
  for (const id of ids) {
    const original = await first.client.createAgent({ agentSessionId: id, providerId: provider.id, executorId: provider.id,
      createOperationId: id + '-creation', workspacePath: root, args: ['native-' + id], prompt: 'NEVER_REPLAY_' + id, injectAgentMuxGuide: false })
    originals.set(id, original)
    await first.client.statusAgent(id)
    await vi.waitFor(async () => expect(await store.readMetadata(id)).toMatchObject({ nativeHandle: { sessionId: 'native-' + id }, semanticStatus: { state: 'working' } }))
  }
  await first.client.dispose(); await stopDaemon(); await startDaemon()
  const restarted = await openCore(), hosted = await hostedTestClient(restarted.client)
  cleanup.push(hosted.dispose)
  for (const id of ids) expect((await restarted.client.statusAgent(id)).run).toMatchObject({ state: 'interrupted', interruptionReason: 'daemon_restart' })

  const originalRuns = new Set(ids.map(id => originalRun(id).runId))
  const status = restarted.kernel.status.bind(restarted.kernel), outageProbes: string[] = []
  let unavailable = true
  vi.spyOn(restarted.kernel, 'status').mockImplementation(async (id, ...options) => {
    if (unavailable && originalRuns.has(id)) { outageProbes.push(id); throw new AgentMuxError('Private Runtime temporarily unavailable.', 'CTXMUX_DISCONNECTED') }
    return await status(id, ...options)
  })
  const saved = async (id: string) => (await store.readMetadata(id))!.continuityOperations?.[id + '-startup']
  for (const id of ids) await expect(hosted.sdk.ensureAgentContinuity({ agentSessionId: id, expectedRun: originalRun(id),
    operationId: id + '-startup', trigger: 'startup', policy: { recheckMaxAttempts: 1, recheckIntervalMs: 40, retryMaxAttempts: 0 } }))
    .resolves.toMatchObject({ kind: 'pending', reason: 'runtime-unverified' })
  await vi.waitFor(async () => {
    for (const id of ids) expect(await saved(id)).toMatchObject({ kind: 'pending', rechecks: 1, supervision: { phase: 'paused', attemptCount: 0 } })
  })
  const afterShortChecks = outageProbes.length
  const receiptBeforeProbe = await saved('pilot')
  await vi.waitFor(() => expect(outageProbes.length).toBeGreaterThan(afterShortChecks), { timeout: 7000 })
  await delay(300)
  expect(outageProbes.slice(afterShortChecks)).toEqual([originalRun('pilot').runId])
  expect(await saved('pilot')).toEqual(receiptBeforeProbe)

  await expect(hosted.sdk.controlAgentContinuity({ agentSessionId: 'cancelled', expectedRun: originalRun('cancelled'),
    operationId: 'cancel-original', intentOperationId: 'cancelled-startup', action: 'cancel' })).resolves.toMatchObject({ receipt: { outcome: 'cancelled' } })
  unavailable = false
  await expect(hosted.sdk.ensureAgentContinuity({ agentSessionId: 'manual', expectedRun: originalRun('manual'),
    operationId: 'manual-original', trigger: 'manual' })).resolves.toMatchObject({ kind: 'resumed' })
  await vi.waitFor(async () => expect(await saved('peer')).toMatchObject({ kind: 'resumed', supervision: { attemptCount: 1 } }), { timeout: 7000 })
  await vi.waitFor(async () => expect(await saved('pilot')).toMatchObject({ kind: 'resumed', supervision: { attemptCount: 1 } }), { timeout: 3500 })

  for (const id of ['pilot', 'peer', 'manual']) {
    const current = await restarted.client.statusAgent(id)
    expect(current.session).toMatchObject({ agentSessionId: id, nativeHandle: { sessionId: 'native-' + id } })
    expect(current.session.run).not.toEqual(originalRun(id))
  }
  expect(await saved('cancelled')).toMatchObject({ supervision: { phase: 'cancelled', attemptCount: 0 } })
  expect(await saved('manual')).toMatchObject({ supervision: { attemptCount: 0 } })
  const rows = (await readFile(launches, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  expect(rows.slice(4)).toHaveLength(3)
  expect(rows.slice(4).sort()).toEqual([['native-manual'], ['native-peer'], ['native-pilot']])
  const current = await restarted.client.statusAgent('peer')
  await hosted.sdk.writeAgent({ agentSessionId: 'peer', expectedRun: current.session.run, source: 'user', data: 'terminal-input-after-restart' })
  await vi.waitFor(async () => expect((await restarted.client.readRunReplay(current.session.run)).replay.map(chunk => chunk.data).join('')).toContain('LIVE:terminal-input-after-restart'))
})
