import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, defineAgentProvider } from '../src/index.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { hostedTestClient } from './helpers/hosted-runtime-port.js'
import { ObjectCliProbe } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  const errors: unknown[] = []
  for (const close of cleanup.splice(0).reverse()) try { await close() } catch (error) { errors.push(error) }
  vi.unstubAllEnvs()
  if (errors.length) throw new AggregateError(errors, 'Private startup activity cleanup failed: ' + errors.map(String).join(', '))
})
const until = async <T>(read: () => Promise<T>, accept: (value: T) => boolean): Promise<T> => {
  const deadline = Date.now() + 10_000
  for (;;) {
    const value = await read()
    if (accept(value)) return value
    if (Date.now() > deadline) throw new Error('Private native activity did not settle')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}
async function fixture(state: 'working' | 'done' | 'native-active' | 'native-idle', expired = false) {
  const root = await mkdtemp(join(tmpdir(), 'amux-native-activity-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  for (const key of Object.keys(process.env)) if (/^(AGENTMUX_|CTXMUX_)/u.test(key) && !key.startsWith('AGENTMUX_TEST_')) vi.stubEnv(key, undefined)
  const runtime = join(root, 'r'), durable = join(root, 's'), storePath = join(durable, 'sessions.sqlite')
  await mkdir(runtime); await mkdir(durable)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', runtime); vi.stubEnv('AGENTMUX_STATE_DIRECTORY', durable)
  vi.stubEnv('AGENTMUX_AGENT_SESSION_STORE', storePath); vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(durable, 'messages.ndjson'))
  let daemon: ChildProcess | undefined
  const stopDaemon = async () => {
    if (daemon && daemon.exitCode === null && daemon.signalCode === null) {
      const ended = once(daemon, 'exit'); daemon.kill('SIGTERM'); await ended
    }
  }
  cleanup.push(stopDaemon)
  const startDaemon = async () => {
    daemon = spawn(resolve(import.meta.dirname, '../vendor/ctxmux', `${process.platform}-${process.arch}`, 'bin/ctxmuxd'),
      ['--socket', join(runtime, 'ctxmux.sock'), '--state-dir', join(durable, 'ctxmux'), '--readiness-fd', '3'],
      { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] })
    let error = ''; daemon.stderr!.on('data', data => { error += data })
    await Promise.race([once(daemon.stdio[3]!, 'data'), once(daemon, 'exit').then(() => { throw new Error(error) })])
  }
  await startDaemon()
  let originalActivityAt = 0, evidenceSource = 'original-native-source'
  const launches = join(root, 'launches.ndjson')
  const hookActivity = state === 'native-active' || state === 'native-idle' ? state.slice(7) : undefined
  const program = `
    const fs = require('node:fs')
    fs.appendFileSync(${JSON.stringify(launches)}, JSON.stringify(process.argv.slice(1)) + '\\n')
    process.stdin.setRawMode(true)
    process.stdout.write('READY:original-native')
    process.stdin.on('data', async data => {
      if (data.toString() !== 'emit-native-activity') return process.stdout.write('LIVE:' + data)
      for (const activity of ${JSON.stringify(hookActivity === 'idle' ? ['active', 'idle'] : ['active'])}) {
        const response = await fetch(process.env.AGENTMUX_HOOK_URL, {
          method: 'POST', headers: { authorization: 'Bearer ' + process.env.AGENTMUX_HOOK_TOKEN, 'content-type': 'application/json' },
          body: JSON.stringify({ eventName: 'native-activity', receiptId: 'original-' + activity,
            payload: { session_id: process.argv[1], activity } })
        })
        if (!response.ok) throw new Error('Native activity ingress: ' + response.status)
      }
    })
    setInterval(() => {}, 1000)
  `
  const provider = defineAgentProvider({ catalog: { id: 'native-activity', label: 'Private native activity protocol', executable: process.execPath,
    expectedProcess: 'node', promptDelivery: 'positional-argv', readySignal: { kind: 'foreground-process', expectedProcess: 'node' },
    hookStrategy: hookActivity ? { kind: 'native', installation: 'unmanaged' } : { kind: 'none' },
    resumeStrategy: { kind: 'provider-native', locator: 'session-id' }, acpStrategy: { kind: 'none' },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'none', providerResume: true, replyCorrelation: 'none', nativeInterruption: true } },
    buildArgs: (prompt) => ['-e', program, 'original-native', ...(prompt ? [prompt] : [])],
    buildResumeArgs: (id, _path, prompt) => ['-e', program, id, ...(prompt ? [prompt] : [])],
    discoverNativeSession: async () => ({ handle: { kind: 'provider', providerId: 'native-activity', sessionId: 'original-native' }, assertCurrent: async () => {} }),
    ...(state === 'working' || state === 'done' ? {
      observeSessionStatus: async ({ onStatus }) => {
        if (originalActivityAt) return { dispose() {} }
        originalActivityAt = Date.now()
        onStatus({ recordId: 'original-native-record', nativeTurnId: 'original-native-turn', state,
          nativeObservedAt: originalActivityAt, ...(state === 'done' ? { endReason: 'completed' } : {}) })
        return { dispose() {} }
      }
    } : {}),
    // A recent working fact permits restoring context; it cannot declare an interrupted turn.
    readPromptExecutionEvidence: async () => ({ sourceId: evidenceSource, id: 'original-native-record',
      nativeTurnId: 'original-native-turn', observedAt: originalActivityAt,
      ...(state === 'done' ? { state: 'ended' as const, endReason: 'completed' as const } : { state: 'working' as const }) }),
    hook: { rules: [], nativeHandle: { sessionIdKeys: ['session_id'] },
      currentActivity: (event, payload) => {
        if (event !== 'native-activity' || typeof payload.session_id !== 'string' ||
            (payload.activity !== 'active' && payload.activity !== 'idle')) return undefined
        return { state: payload.activity, mainState: payload.activity, nativeSessionId: payload.session_id,
          nativeTurnId: 'original-native-turn', sourceId: 'original-native-source', sequence: payload.activity === 'active' ? 1 : 2 }
      }
    } })
  const clients: AgentMuxClient[] = []
  cleanup.push(async () => {
    const errors: unknown[] = []
    const reader = clients.at(-1)
    if (reader) {
      try {
        const current = await reader.statusAgent('original-session')
        if (current.run.state === 'running') await reader.stopAgent('original-session', current.session.run)
      } catch (error) { errors.push(error) }
    }
    for (const client of clients.slice().reverse()) try { await client.dispose() } catch (error) { errors.push(error) }
    if (errors.length) throw new AggregateError(errors, 'Private native activity clients failed to close')
  })
  const reader = async () => {
    const client = new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(storePath), providers: [provider] })
    clients.push(client)
    Object.defineProperty((client as any).hookServer, 'port', { value: 0 })
    await client.connect(); return client
  }
  const client = await reader()
  const original = await client.createAgent({ agentSessionId: 'original-session', providerId: provider.id, executorId: provider.id,
    createOperationId: 'original-create', workspacePath: root, prompt: 'ORIGINAL_PROMPT_DO_NOT_REPLAY', injectAgentMuxGuide: false })
  await client.statusAgent(original.agentSessionId)
  const store = new AgentMuxFileAgentSessionStore(storePath)
  await until(() => client.readRunReplay(original.run), value => value.replay.some(chunk => chunk.data.includes('READY:original-native')))
  if (hookActivity) {
    await client.writeAgent({ agentSessionId: original.agentSessionId, expectedRun: original.run, source: 'user', data: 'emit-native-activity' })
  }
  const readActivity = () => store.readMetadata(original.agentSessionId)
  const retained = await until(readActivity, value => hookActivity ? value?.recoveryActivity?.state === hookActivity : value?.semanticStatus?.state === state)
  if (hookActivity) {
    expect(retained?.recoveryActivity).toMatchObject({ state: hookActivity, run: original.run, nativeSessionId: 'original-native' })
    expect(retained?.semanticStatus).toBeUndefined()
  } else {
    expect(retained?.semanticStatus).toMatchObject({ state, source: 'native-transcript', nativeTurnId: 'original-native-turn' })
  }
  // Real owner and Native process restart; reuse the original durable Session and native identity.
  await client.dispose(); await stopDaemon(); await startDaemon()
  const restarted = await reader()
  const before = await restarted.statusAgent(original.agentSessionId)
  expect(before.run).toMatchObject({ runId: original.run.runId, state: 'interrupted', interruptionReason: 'daemon_restart' })
  if (hookActivity) {
    expect(before.session.semanticStatus).toBeUndefined()
    expect((await readActivity())?.recoveryActivity).toEqual(retained?.recoveryActivity)
  } else {
    expect(before.session.semanticStatus?.state).toBe('running')
    expect((await readActivity())?.semanticStatus?.state).toBe(state)
  }
  const result = await restarted.ensureAgentContinuity({ agentSessionId: original.agentSessionId, expectedRun: original.run,
    operationId: 'original-startup', trigger: 'startup', policy: { retryMaxAttempts: 0, ...(expired ? { confirmedIdleWindowMs: 0 } : {}) } })
  const rebootAgain = async (replaceEvidence = false) => {
    await restarted.dispose(); await stopDaemon(); await startDaemon()
    if (replaceEvidence) evidenceSource = 'foreign-native-source'
    const client = await reader(), hosted = await hostedTestClient(client)
    cleanup.push(hosted.dispose)
    return { client, sdk: hosted.sdk }
  }
  return { root, store, original, restarted, result, launches, rebootAgain }
}

it.each(['working', 'done', 'native-active', 'native-idle'] as const)('restores the original %s native context after a real Runtime restart while its live observation is absent', async state => {
  const f = await fixture(state)
  expect(f.result.kind, JSON.stringify(f.result)).toBe('resumed')
  const current = await f.restarted.statusAgent(f.original.agentSessionId)
  expect(current.session.agentSessionId).toBe(f.original.agentSessionId)
  expect(current.session.nativeHandle).toEqual(f.original.nativeHandle)
  expect(current.run.runId).not.toBe(f.original.run.runId)
  expect(current.run.state).toBe('running')
  const operation = (await f.store.readMetadata(f.original.agentSessionId))!.continuityOperations!['original-startup']!
  expect(operation.recoveryInputs).toEqual({ reminder: '', continuation: '' })
  const rows = await until(async () => (await readFile(f.launches, 'utf8')).trim().split('\n').map(line => JSON.parse(line)), rows => rows.length === 2)
  expect(rows[0]).toEqual(['original-native', expect.stringMatching(/ORIGINAL_PROMPT_DO_NOT_REPLAY$/u)])
  expect(rows[1]).toEqual(['original-native'])
  await f.restarted.writeAgent({ agentSessionId: f.original.agentSessionId, expectedRun: current.session.run, source: 'user', data: 'original-live-input' })
  const replay = await until(() => f.restarted.readRunReplay(current.session.run), value => value.replay.some(chunk => chunk.data.includes('LIVE:original-live-input')))
  expect(replay.replay.map(chunk => chunk.data).join('')).toContain('LIVE:original-live-input')
})
it('keeps an expired native activity on demand after the same real restart', async () => {
  const f = await fixture('working', true)
  expect(f.result).toMatchObject({ kind: 'pending', reason: 'idle-window-expired' })
  expect((await f.store.readMetadata(f.original.agentSessionId))!.run).toEqual(f.original.run)
  expect((await readFile(f.launches, 'utf8')).trim().split('\n').map(line => JSON.parse(line)))
    .toEqual([['original-native', expect.stringMatching(/ORIGINAL_PROMPT_DO_NOT_REPLAY$/u)]])
})

it.each(['recent', 'expired', 'changed source'] as const)('rechecks a completed predecessor across a second real Runtime restart with %s evidence', async state => {
  const f = await fixture('done')
  expect(f.result.kind).toBe('resumed')
  const previous = await f.restarted.statusAgent(f.original.agentSessionId)
  expect(previous.session.nativePromptPredecessor).toMatchObject({ run: previous.session.run, previousRun: f.original.run,
    sourceId: 'original-native-source', evidenceId: 'original-native-record' })
  expect((await f.store.readMetadata(f.original.agentSessionId))?.semanticStatus).toBeUndefined()
  await until(() => f.restarted.readRunReplay(previous.session.run), value => value.replay.some(chunk => chunk.data.includes('READY:original-native')))
  const { client, sdk } = await f.rebootAgain(state === 'changed source')
  const ended = await sdk.statusAgent(f.original.agentSessionId)
  expect(ended.run).toMatchObject({ runId: previous.run.runId, state: 'interrupted', interruptionReason: 'daemon_restart' })
  const result = await sdk.ensureAgentContinuity({ agentSessionId: f.original.agentSessionId, expectedRun: previous.session.run,
    operationId: 'second-startup', trigger: 'startup', policy: { retryMaxAttempts: 0, ...(state === 'expired' ? { confirmedIdleWindowMs: 0 } : {}) } })
  if (state === 'recent') {
    expect(result, 'reason' in result ? result.reason : undefined).toMatchObject({ kind: 'resumed', previousRun: previous.session.run,
      session: { agentSessionId: f.original.agentSessionId, nativeHandle: f.original.nativeHandle },
      continuity: { reason: 'confirmed-idle', recoveryInputs: { reminder: '', continuation: '' } } })
    const current = await sdk.statusAgent(f.original.agentSessionId)
    expect(current.run.state).toBe('running')
    expect(current.run.runId).not.toBe(previous.run.runId)
    expect((await f.store.readMetadata(f.original.agentSessionId))?.semanticStatus).toBeUndefined()
    const service = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client }] })
    const probe = new ObjectCliProbe(request => service.call(request.method as never, request.params as never))
    cleanup.push(() => service.dispose(), () => probe.stop())
    await probe.start()
    const cli = await runSourceObjectCli(['--endpoint', 'unix:' + probe.socketPath, 'agent', 'inspect', '--session', f.original.agentSessionId], probe.environment())
    expect(cli.code, cli.stderr).toBe(0)
    expect(JSON.parse(cli.stdout).result.status).toMatchObject({ run: { runId: current.run.runId, state: 'running' },
      session: { agentSessionId: f.original.agentSessionId, nativeHandle: f.original.nativeHandle } })
    const rows = await until(async () => (await readFile(f.launches, 'utf8')).trim().split('\n').map(line => JSON.parse(line)), rows => rows.length === 3)
    expect(rows.slice(1)).toEqual([['original-native'], ['original-native']])
    await sdk.writeAgent({ agentSessionId: f.original.agentSessionId, expectedRun: current.session.run, source: 'user', data: 'second-resume-live-input' })
    await until(() => client.readRunReplay(current.session.run), value => value.replay.some(chunk => chunk.data.includes('LIVE:second-resume-live-input')))
  } else {
    expect(result).toMatchObject({ kind: 'pending', reason: state === 'expired' ? 'idle-window-expired' : 'idle-unknown' })
    expect((await f.store.readMetadata(f.original.agentSessionId))?.run).toEqual(previous.session.run)
    const rows = (await readFile(f.launches, 'utf8')).trim().split('\n')
    expect(rows).toHaveLength(2)
  }
})
