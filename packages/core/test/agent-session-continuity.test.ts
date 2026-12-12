import { fixtureEpoch as _lateFixtureEpoch } from "../../../test/fixture-values.mjs"
import { fixturePath } from './helpers/fixture-values.js'
import { agentPromptCondition } from '../src/agent-prompt-condition.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentProviderRegistry } from '../src/agent-provider.js'
import { DEFAULT_AGENT_CONTINUITY_POLICY } from '../src/agent-session-recovery/continuity-contract.js'
import { decideAgentSessionContinuity, agentContinuityAdmission } from '../src/agent-session-recovery/continuity-policy.js'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxError } from '../src/errors.js'
import { classifyExecutable } from '../src/executable-probe.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import type {
  CtxmuxAdapterObservationEvent,
  CtxmuxAdapterOutputObservation,
  CtxmuxAdapterRun
} from '../src/ctxmux-run-adapter.js'
import type {
  AgentMuxAgentSession,
  AgentMuxClientEvent,
  AgentMuxRun,
  AgentMuxStoredAgentSession,
  AgentTerminalPromptDeliveryState
} from '../src/types.js'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'


const providers = new AgentProviderRegistry()

function session(providerId = 'codex'): AgentMuxAgentSession {
  return {
    kind: 'agent',
    agentSessionId: 'agent-1',
    providerId,
    executorId: providerId,
    hostId: 'local',
    workspacePath: fixturePath("repo"),
    run: { runId: 'run-1' },
    retiredRuns: [],

    createdAt: _lateFixtureEpoch(0, 0, 1),
    updatedAt: _lateFixtureEpoch(0, 0, 1),
    nativeHandle: { kind: 'provider', providerId, sessionId: 'native-1' }
  }
}

function run(state: AgentMuxRun['state'] = 'running'): AgentMuxRun {
  return {
    nativeService: null,
    runId: 'run-1',
    kind: 'agent',
    providerId: 'codex',
    executorId: 'codex',
    agentSessionId: 'agent-1',
    workspacePath: fixturePath("repo"),
    pid: state === 'running' ? 42 : null,
    state,
    cols: 80,
    rows: 24,
    observedAt: _lateFixtureEpoch(0, 0, 10),
    latestOutputBytes: 12,
    acceptedInputBytes: 0,
    ...(state === 'exited' ? { exitCode: 0 } : {}),
    ...(state === 'interrupted' ? { interruptionReason: 'daemon_restart' } : {})
  }
}

function facts(overrides: Partial<Parameters<typeof decideAgentSessionContinuity>[0]> = {}) {
  const current = session()
  const catalog = providers.get('codex').catalog
  return {
    agentSessionId: current.agentSessionId,
    hostId: current.hostId,
    expectedRun: current.run,
    observedAt: _lateFixtureEpoch(0, 0, 10),
    session: current,
    retirement: null,
    run: run(),
    catalog,
    capability: {
      providerId: current.providerId,
      executable: 'codex',
      installed: true,
      capabilities: { ...catalog.capabilities }
    },
    ...overrides
  }
}

describe('Agent Session continuity decision', () => {
  it('keeps a matching live Run attach-only even when Provider resume is available', () => {
    expect(decideAgentSessionContinuity(facts())).toMatchObject({
      kind: 'reattachable',
      previousRun: { runId: 'run-1' },
      run: { runId: 'run-1', state: 'running' },
      evidence: { kind: 'run-running', observedAt: _lateFixtureEpoch(0, 0, 10) }
    })
  })

  it.each(['exited', 'interrupted', null] as const)(
    'selects Provider-native resume for a trusted handle when the Run is %s',
    (state) => {
      const currentRun = state === null ? null : run(state)
      expect(decideAgentSessionContinuity(facts({ run: currentRun }))).toMatchObject({
        kind: 'resume',
        previousRun: { runId: 'run-1' },
        nativeHandle: { providerId: 'codex', sessionId: 'native-1' },
        evidence: state === null
          ? { kind: 'run-missing' }
          : { kind: 'run-ended', state }
      })
    }
  )

  it('returns explicit unavailability without a verified Provider handle', () => {
    const current = session()
    delete current.nativeHandle
    expect(decideAgentSessionContinuity(facts({ session: current, run: null }))).toMatchObject({
      kind: 'unavailable',
      reason: 'native-handle-unavailable',
      evidence: { kind: 'run-missing' }
    })
  })

  it('returns retired only from persisted retired Run truth', () => {
    expect(decideAgentSessionContinuity(facts({
      session: null,
      retirement: {
        agentSessionId: 'agent-1',
        hostId: 'local',
        run: { runId: 'run-1' },
        source: 'user',
        observedAt: _lateFixtureEpoch(0, 0, 20)
      },
      run: null,
      catalog: null,
      capability: null
    }))).toEqual({
      kind: 'retired',
      agentSessionId: 'agent-1',
      previousRun: { runId: 'run-1' },
      evidence: { kind: 'user-retired', observedAt: _lateFixtureEpoch(0, 0, 20) }
    })
    expect(decideAgentSessionContinuity(facts({
      session: null,
      retirement: null,
      run: null,
      catalog: null,
      capability: null
    }))).toMatchObject({ kind: 'unavailable', reason: 'unknown-session' })
    for (const retirement of [
      {
        agentSessionId: 'another-agent',
        hostId: 'local',
        run: { runId: 'run-1' },
        source: 'user' as const,
        observedAt: _lateFixtureEpoch(0, 0, 20)
      },
      {
        agentSessionId: 'agent-1',
        hostId: 'another-host',
        run: { runId: 'run-1' },
        source: 'user' as const,
        observedAt: _lateFixtureEpoch(0, 0, 20)
      },
      {
        agentSessionId: 'agent-1',
        hostId: 'local',
        run: { runId: 'another-run' },
        source: 'user' as const,
        observedAt: _lateFixtureEpoch(0, 0, 20)
      }
    ]) {
      expect(decideAgentSessionContinuity(facts({
        session: null,
        retirement,
        run: null,
        catalog: null,
        capability: null
      }))).toMatchObject({ kind: 'unavailable', reason: 'unknown-session' })
    }
  })

  it('fails a stale exact Run fence as a typed conflict', () => {
    expect(decideAgentSessionContinuity(facts({ expectedRun: { runId: 'stale-run' } }))).toEqual({
      kind: 'conflict',
      agentSessionId: 'agent-1',
      previousRun: { runId: 'stale-run' },
      currentRun: { runId: 'run-1' },
      reason: 'session-run-changed',
      evidence: { kind: 'agent-session-store' }
    })
  })

  it('requires the Provider locator and a positive host capability', () => {
    const pi = session('pi')
    expect(decideAgentSessionContinuity(facts({
      session: pi,
      run: null,
      catalog: providers.get('pi').catalog,
      capability: null
    }))).toMatchObject({ kind: 'unavailable', reason: 'native-handle-unavailable' })
    expect(decideAgentSessionContinuity(facts({
      run: null,
      capability: {
        providerId: 'codex',
        executable: 'codex',
        installed: false,
        capabilities: { ...providers.get('codex').catalog.capabilities }
      }
    }))).toMatchObject({ kind: 'unavailable', reason: 'provider-unavailable' })
  })

  it('rejects Run and Provider facts that belong to another owner', () => {
    expect(decideAgentSessionContinuity(facts({
      run: { ...run(), runId: 'run-2' }
    }))).toMatchObject({ kind: 'conflict', reason: 'session-run-changed' })
    expect(decideAgentSessionContinuity(facts({
      run: { ...run(), agentSessionId: 'agent-2' }
    }))).toMatchObject({ kind: 'conflict', reason: 'session-run-changed' })
    expect(decideAgentSessionContinuity(facts({
      run: null,
      catalog: providers.get('pi').catalog
    }))).toMatchObject({ kind: 'unavailable', reason: 'provider-resume-unsupported' })
    expect(decideAgentSessionContinuity(facts({
      run: null,
      capability: {
        providerId: 'pi',
        executable: 'pi',
        installed: true,
        capabilities: { ...providers.get('pi').catalog.capabilities }
      }
    }))).toMatchObject({ kind: 'unavailable', reason: 'provider-unavailable' })
  })

  it('keeps a remote user-retirement visible after the Session record is removed', async () => {
    const store = new AgentMuxMemoryAgentSessionStore()
    const current = {
      ...session(),
      hostId: 'ssh-production',
      hookBindingId: 'binding-remote',
      hookToken: 'token-remote'
    }
    await store.compareAndSwap(null, current)

    const client = new AgentMuxClient({ store })
    const registry = (client as unknown as {
      registry: {
        load(hostId: string): Promise<void>
        reserveExisting(
          kind: 'stop',
          agentSessionId: string,
          expectedRun: { runId: string },
          operationId: string,
          stopOperation: { daemonInstance: string; operationKey: string; runId: string }
        ): Promise<unknown>
        commitLifecycle(reservation: unknown, next: null): Promise<void>
      }
    }).registry
    await registry.load('ssh-production')
    const reservation = await registry.reserveExisting(
      'stop',
      current.agentSessionId,
      current.run,
      'retire-remote-agent',
      {
        daemonInstance: 'daemon-remote',
        operationKey: 'retire-remote-agent',
        runId: current.run.runId
      }
    )
    await registry.commitLifecycle(reservation, null)

    const kernel = (client as unknown as {
      kernel: { isConnected(): boolean }
      connected: boolean
    })
    kernel.kernel.isConnected = () => true
    kernel.connected = true

    await expect(client.ensureAgentContinuity({
      agentSessionId: current.agentSessionId,
      expectedRun: current.run,
      operationId: 'recover-remote-agent'
    })).resolves.toMatchObject({
      kind: 'retired',
      agentSessionId: current.agentSessionId,
      previousRun: current.run,
      evidence: { kind: 'user-retired' }
    })
    await client.dispose()
  })
})

// ---------------------------------------------------------------------------
// f-23j8f43ck / T-002：统一恢复候选、去重与失败分类。
//
// outcome 逐字：「同一 Session 的并发恢复最多产生一个新 Run」。用真 AgentMuxClient + 真内存
// store + 真 registry 并发发两次 ensureAgentContinuity（同一 agentSessionId、同一 expectedRun），
// 只 stub 内核/Hook 服务这些进程外接缝，其中 kernel.start 是**唯一**的 Run 创建点（resumeAgentRun
// 里 spawn 一次），故对它计数就是对「产生了几个新 Run」计数。
//
// 关键（实测得来，防假绿）：「新 Run 计数 == 1」这条**不由** client.ts:1241-1255 的 tail 串行化
// 保证——删掉 tail 计数仍是 1，因为内存 store 的 reserveLifecycle 是原子 check-and-set 互斥，后来者
// 在 reserveExisting 处就撞 AGENT_SESSION_BUSY，永不走到 kernel.start。tail 真正保护的是**输家的
// 去重分类**：有 tail 时输家串行在赢家之后，performAgentContinuity 的 expectedRun fence 看到 Run 已
// 换，回一个确定的 session-run-changed（currentRun 指向真正的新 Run）；删掉 tail 后输家与赢家并发、
// fence 用旧 Run 过关，之后撞 reservation 抛出裸 lifecycle-busy。所以 load-bearing 的断言落在
// **输家是 session-run-changed 而非 lifecycle-busy**——这条对「删 tail」变红；计数 == 1 只作 outcome 存档。
// ---------------------------------------------------------------------------

const continuityDirectories: string[] = []

function continuityStoredSession(workspacePath: string): AgentMuxStoredAgentSession {
  return {
    kind: 'agent',
    agentSessionId: 'agent-1',
    providerId: 'codex',
    executorId: 'codex',
    hostId: 'local',
    workspacePath,
    run: { runId: 'run-1' },
    retiredRuns: [],
    hookBindingId: 'binding-continuity'.padEnd(43, 'A'),
    hookToken: 'token-continuity'.padEnd(43, 'B'),

    createdAt: _lateFixtureEpoch(0, 0, 1),
    updatedAt: _lateFixtureEpoch(0, 0, 1),
    nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'native-1' }
  }
}

function continuityRun(
  runId: string,
  state: CtxmuxAdapterRun['state'],
  workspacePath: string
): CtxmuxAdapterRun {
  return {
    nativeService: null,
    runId,
    lifecycleOperationId: null,
    program: 'codex',
    args: [],
    workspacePath,
    pid: state.type === 'running' ? 999 : null,
    state,
    cols: 80,
    rows: 24,
    latestOutputBytes: 0,
    firstAvailableByte: 0,
    acceptedInputBytes: 0
  }
}

const CODEX_RESUME_CAPABILITY = {
  providerId: 'codex' as const,
  executable: 'codex',
  installed: true,
  capabilities: {
    terminal: true,
    timeline: 'complete-events' as const,
    permission: 'respond' as const,
    providerResume: true,
    replyCorrelation: 'none' as const,
    usage: { kind: 'native-transcript' as const, transcriptFormat: 'codex-rollout' as const }
  }
}

type ContinuityHarness = {
  client: AgentMuxClient
  store: AgentMuxMemoryAgentSessionStore
  spawnCount: () => number
  spawnedRunIds: () => string[]
}

async function continuityHarness(options: {
  hookIngress?: 'ok' | 'busy'
  runId1State?: CtxmuxAdapterRun['state']
} = {}): Promise<ContinuityHarness> {
  const workspacePath = await mkdtemp(join(tmpdir(), 'amx-continuity-workspace-'))
  continuityDirectories.push(workspacePath)
  const runtime = join(workspacePath, 'runtime')
  await mkdir(runtime)
  for (const key of Object.keys(process.env).filter(key => key.startsWith('AGENTMUX_'))) vi.stubEnv(key, undefined)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', runtime)
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(workspacePath, 'durable'))
  vi.stubEnv('AGENTMUX_AGENT_SESSION_STORE', join(workspacePath, 'sessions.json'))
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(workspacePath, 'messages.ndjson'))
  for (const key of ['AGENTMUX_RUNTIME_DIRECTORY', 'AGENTMUX_STATE_DIRECTORY', 'AGENTMUX_AGENT_SESSION_STORE', 'AGENTMUX_MESSAGE_QUEUE_PATH']) {
    expect(process.env[key]?.startsWith(workspacePath + '/')).toBe(true)
  }
  const store = new AgentMuxMemoryAgentSessionStore()
  await store.compareAndSwap(null, continuityStoredSession(workspacePath))
  const client = new AgentMuxClient({ store })
  const internals = client as unknown as {
    registry: { load(hostId: string): Promise<void> }
    kernel: Record<string, unknown>
    hookServer: Record<string, unknown>
    connected: boolean
    probePreparedAgent: unknown
    ensureTerminalHandshakeOrDegrade: unknown
  }
  await internals.registry.load('local')
  internals.connected = true

  let spawns = 0
  const runIds: string[] = []
  internals.kernel.isConnected = () => true
  internals.kernel.identity = () => ({
    daemonInstanceId: 'daemon',
    protocolVersion: 1,
    buildIdentity: 'ctxmux@test'
  })
  internals.kernel.creationRuntimeIdentity = () => ({
    runtimeId: 'continuity-fixture-runtime', instanceId: 'daemon', protocolVersion: 1, buildIdentity: 'ctxmux@test'
  })
  // run-1 已退出 → decision=resume；任何 spawn 出来的新 Run 报 running。
  internals.kernel.status = async (runId: string) =>
    runId === 'run-1'
      ? continuityRun('run-1', options.runId1State ?? { type: 'exited', code: 0, signal: null }, workspacePath)
      : continuityRun(runId, { type: 'running' }, workspacePath)
  // resumeAgentRun 里 kernel.start 是唯一的 Run 创建点：对它计数即对 spawn 次数计数。
  internals.kernel.start = async (input: { program: string; args: string[]; operationKey: string }) => {
    spawns += 1
    const runId = `spawned-run-${spawns}`
    runIds.push(runId)
    return { ...continuityRun(runId, { type: 'running' }, workspacePath),
      program: input.program, args: input.args, lifecycleOperationId: input.operationKey }
  }
  // The frozen Start owner delegates to the same instrumented Runtime port.
  internals.kernel.startPrepared = async (request: { program: string; args: string[] }, operationKey: string) =>
    (internals.kernel.start as Function)({ ...request, operationKey })
  internals.kernel.inspectPreparedStart = async (request: { program: string; args: string[] }, operationKey: string) => {
    const run = await (internals.kernel.inspectCreation as Function)(operationKey)
    if (run && (run.program !== request.program || JSON.stringify(run.args) !== JSON.stringify(request.args))) throw new Error('Fixture observed a different frozen Start')
    return run
  }

  if (options.hookIngress === 'busy') {
    internals.hookServer.isRunning = () => false
    internals.hookServer.start = async () => {
      const error = new Error('address already in use') as NodeJS.ErrnoException
      error.code = 'EADDRINUSE'
      throw error
    }
  } else {
    internals.hookServer.isRunning = () => true
    internals.hookServer.start = async () => ({
      url: 'http://127.0.0.1:0',
      token: 'endpoint'.padEnd(43, 'C')
    })
    internals.hookServer.createBinding = (_session: string, _provider: string, bindingId: string) => ({
      bindingId,
      endpoint: { url: 'http://127.0.0.1:0', token: 'endpoint'.padEnd(43, 'C') },
      bindRun: async () => {},
      close: async () => {}
    })
  }

  internals.probePreparedAgent = async () => structuredClone(CODEX_RESUME_CAPABILITY)
  // 握手在 kernel.start（spawn 观测点）之后，且不改变 Run 计数：passthrough 让恢复干净收束成 resumed。
  internals.ensureTerminalHandshakeOrDegrade = async (session: unknown) => session

  return {
    client,
    store,
    spawnCount: () => spawns,
    spawnedRunIds: () => [...runIds]
  }
}

describe('Core-owned continuity policy and original-operation receipts', () => {
  it.each(['native-hook', 'native-transcript', 'acp'] as const)('uses the exact configured confirmed-idle boundary from %s', source => {
    const now = _historyFixtureEpoch(2, 27200, 0), current = session()
    const decide = (age: number, window = 86_400_000) => agentContinuityAdmission({
      session: { ...current, semanticStatus: { state: 'done', source, observedAt: now, stateEnteredAt: now - age } },
      trigger: 'startup', policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY, confirmedIdleWindowMs: window }, admittedAt: now, now })
    expect(decide(_historyFixtureEpoch(1, 0, 0))).toMatchObject({ kind: 'resume', reason: 'confirmed-idle', interruptedWorking: false })
    expect(decide(_historyFixtureEpoch(1, 0, 1))).toEqual({ kind: 'pending', reason: 'idle-window-expired' })
    expect(decide(_historyFixtureEpoch(0, 1800, 0), 1_800_000)).toMatchObject({ kind: 'resume', reason: 'confirmed-idle' })
    expect(decide(_historyFixtureEpoch(0, 1800, 1), 1_800_000)).toEqual({ kind: 'pending', reason: 'idle-window-expired' })
  })
  it.each([undefined, NaN, Infinity, -1, 200_000_001])('keeps invalid or absent idle entry time unknown (%s)', stateEnteredAt => {
    expect(agentContinuityAdmission({ session: { ...session(), semanticStatus: {
      state: 'done', source: 'native-hook', observedAt: _historyFixtureEpoch(2, 27200, 0), ...(stateEnteredAt === undefined ? {} : { stateEnteredAt }) } },
      trigger: 'startup', policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY }, admittedAt: _historyFixtureEpoch(2, 27200, 0), now: _historyFixtureEpoch(2, 27200, 0)
    })).toEqual({ kind: 'pending', reason: 'idle-unknown' })
  })
  it('does not grant automatic recovery from display or process status sources', () => {
    for (const source of ['user', 'agentmux', 'run-process', 'terminal-output'] as const) {
      expect(agentContinuityAdmission({ session: { ...session(), semanticStatus: { state: 'done', source, observedAt: _historyFixtureEpoch(0, 0, 10), stateEnteredAt: _historyFixtureEpoch(0, 0, 10) } },
        trigger: 'startup', policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY }, admittedAt: _historyFixtureEpoch(0, 0, 20), now: _historyFixtureEpoch(0, 0, 20)
      })).toEqual({ kind: 'pending', reason: 'idle-unknown' })
    }
  })
  async function working(harness: ContinuityHarness) {
    const registry = (harness.client as any).registry
    await registry.update('agent-1', { runId: 'run-1' }, (value: AgentMuxStoredAgentSession) => {
      const observedAt = Math.max(value.updatedAt + 1, Date.now())
      return { ...value, updatedAt: observedAt, semanticStatus: { state: 'working', source: 'native-hook', observedAt } }
    })
  }
  const original = { agentSessionId: 'agent-1', expectedRun: { runId: 'run-1' }, operationId: 'continuity-original', trigger: 'startup' as const }
  it('retains confirmed disk capacity on the original pending recovery and clears it after success', async () => {
    const harness = await continuityHarness()
    const diskFull = Object.assign(new Error('Saving the original Provider preparation failed.'), { code: 'ENOSPC' })
    const probe = vi.spyOn(harness.client as unknown as { probePreparedAgent: AgentMuxClient['probeAgent'] }, 'probePreparedAgent')
      .mockRejectedValueOnce(diskFull)
    const request = { ...original, trigger: 'manual' as const, policy: { recheckMaxAttempts: 0 } }
    try {
      const pending = await harness.client.ensureAgentContinuity(request)
      expect(pending).toMatchObject({ kind: 'pending', continuity: { operationId: request.operationId,
        previousRun: request.expectedRun, storageCapacity: 'disk-full', error: diskFull.message } })
      expect((await harness.store.readMetadata('agent-1'))?.continuity?.storageCapacity).toBe('disk-full')
      expect(harness.spawnCount()).toBe(0)
      probe.mockResolvedValue(CODEX_RESUME_CAPABILITY)
      const restored = await harness.client.ensureAgentContinuity(request)
      expect(restored).toMatchObject({ kind: 'resumed', continuity: { operationId: request.operationId } })
      expect(restored.continuity?.storageCapacity).toBeUndefined()
      expect((await harness.store.readMetadata('agent-1'))?.continuity?.storageCapacity).toBeUndefined()
      expect(harness.spawnCount()).toBe(1)
    } finally { await harness.client.dispose() }
  })
  it('retains the exact missing executable cause and clears only the recovered operation failure', async () => {
    const harness = await continuityHarness()
    const missingCommand = join((await harness.store.readMetadata('agent-1'))!.workspacePath, 'missing wrapper')
    const observation = await classifyExecutable(missingCommand)
    const probe = vi.spyOn(harness.client as unknown as { probePreparedAgent: AgentMuxClient['probeAgent'] }, 'probePreparedAgent').mockResolvedValue({ ...CODEX_RESUME_CAPABILITY,
      executable: missingCommand, installed: false, executableObservation: observation })
    const request = { ...original, trigger: 'manual' as const, commandOverride: missingCommand, policy: { recheckMaxAttempts: 0 } }
    try {
      const historical = await harness.client.ensureAgentContinuity({ ...request, operationId: 'historical-failure' })
      const failed = await harness.client.ensureAgentContinuity(request)
      expect(failed).toMatchObject({ kind: 'unavailable', reason: 'provider-unavailable', continuity: {
        operationId: request.operationId, errorCode: 'AGENT_NOT_FOUND', error: expect.stringContaining(missingCommand) } })
      expect(failed.continuity?.error).toContain(observation.availability === 'missing' ? observation.cause!.message : 'not missing')
      expect(harness.spawnCount()).toBe(0)
      probe.mockRejectedValueOnce(new Error('Current executable observation is unconfirmed.'))
      const unconfirmed = await harness.client.ensureAgentContinuity(request)
      expect(unconfirmed).toMatchObject({ kind: 'pending', reason: 'provider-unverified', continuity: {
        error: 'Current executable observation is unconfirmed.' } })
      expect(unconfirmed.continuity?.errorCode).toBeUndefined()
      probe.mockResolvedValue({ ...CODEX_RESUME_CAPABILITY, executable: missingCommand })
      const recovered = await harness.client.ensureAgentContinuity(request)
      expect(recovered).toMatchObject({ kind: 'resumed', session: { agentSessionId: 'agent-1', nativeHandle: { sessionId: 'native-1' } } })
      expect(recovered.continuity?.error).toBeUndefined(); expect(recovered.continuity?.errorCode).toBeUndefined()
      const stored = (await harness.store.readMetadata('agent-1'))!
      expect(stored.continuity?.error).toBeUndefined()
      expect(stored.continuityOperations?.['historical-failure']).toEqual(historical.continuity)
      expect(harness.spawnCount()).toBe(1)
    } finally { await harness.client.dispose() }
  })
  it('keeps an explicitly requested native resume available when the same executable check is unconfirmed', async () => {
    const harness = await continuityHarness()
    vi.spyOn(harness.client as unknown as { probePreparedAgent: AgentMuxClient['probeAgent'] }, 'probePreparedAgent').mockResolvedValue({
      ...CODEX_RESUME_CAPABILITY, installed: false,
      executableObservation: { executable: 'codex', availability: 'check-failed', cause: { code: 'EIO', message: 'private lookup unavailable' } } })
    try {
      const result = await harness.client.ensureAgentContinuity({ ...original, trigger: 'manual' })
      expect(result.kind).toBe('resumed'); expect(harness.spawnCount()).toBe(1)
      expect(result.continuity?.errorCode).not.toBe('AGENT_NOT_FOUND')
    } finally { await harness.client.dispose() }
  })
  it('does not label an available executable as missing when its Provider cannot resume', async () => {
    const harness = await continuityHarness()
    vi.spyOn(harness.client as unknown as { probePreparedAgent: AgentMuxClient['probeAgent'] }, 'probePreparedAgent').mockResolvedValue({
      ...CODEX_RESUME_CAPABILITY, capabilities: { ...CODEX_RESUME_CAPABILITY.capabilities, providerResume: false },
      executableObservation: { executable: 'codex', availability: 'available' } })
    try {
      const result = await harness.client.ensureAgentContinuity({ ...original, trigger: 'manual' })
      expect(result).toMatchObject({ kind: 'unavailable', reason: 'provider-unavailable' })
      expect(result.continuity?.error).toBeUndefined(); expect(result.continuity?.errorCode).toBeUndefined()
      expect(harness.spawnCount()).toBe(0)
    } finally { await harness.client.dispose() }
  })
  it('automatically restores recent working without inventing native interruption', async () => {
    const harness = await continuityHarness(); await working(harness)
    const probe = vi.spyOn(harness.client as unknown as { probePreparedAgent: AgentMuxClient['probeAgent'] }, 'probePreparedAgent')
    const result = await harness.client.ensureAgentContinuity(original)
    expect(result).toMatchObject({ kind: 'resumed', session: { agentSessionId: 'agent-1', nativeHandle: { sessionId: 'native-1' } },
      continuity: { reason: 'recent-activity', policy: DEFAULT_AGENT_CONTINUITY_POLICY, previousRun: { runId: 'run-1' }, newRun: { runId: 'spawned-run-1' } } })
    expect(result.continuity?.recoveryInputs).toEqual({ reminder: '', continuation: '' })
    expect(result.continuity?.interruption).toMatchObject({ support: 'provider', state: 'unknown' })
    expect(result.continuity?.launchInput).toBeUndefined(); expect(result.continuity?.recoveryDelivery).toBeUndefined()
    expect(probe).toHaveBeenCalledTimes(1); expect(harness.spawnCount()).toBe(1)
    const stored = await harness.store.readMetadata('agent-1')
    expect(stored?.continuityOperations?.[original.operationId]?.newRun).toEqual({ runId: 'spawned-run-1' })
    const again = await harness.client.ensureAgentContinuity({ ...original, policy: { activeRecovery: 'manual', continuationEnabled: false } })
    expect(again.kind).toBe('resumed'); expect(again.continuity?.policy.continuationEnabled).toBe(true)
    expect(harness.spawnCount()).toBe(1)
    await harness.client.dispose()
  })
  it('keeps a healthy Run attach-only before policy or Provider probes', async () => {
    const harness = await continuityHarness({ runId1State: { type: 'running' } }); await working(harness)
    const probe = vi.spyOn(harness.client as unknown as { probePreparedAgent: AgentMuxClient['probeAgent'] }, 'probePreparedAgent')
    const result = await harness.client.ensureAgentContinuity({ ...original, policy: { activeRecovery: 'manual', resumeAfterExit: false } })
    expect(result).toMatchObject({ kind: 'reattachable', run: { runId: 'run-1' } })
    expect(result.continuity?.recoveryInputs).toBeUndefined()
    expect(probe).not.toHaveBeenCalled(); expect(harness.spawnCount()).toBe(0)
    await harness.client.dispose()
  })
  it('rechecks a changed execution environment instead of reusing another probe context', async () => {
    const harness = await continuityHarness(); await working(harness)
    const originalPath = process.env.PATH ?? ''
    let observedProbes = 0
    const probe = vi.spyOn(harness.client as unknown as { probePreparedAgent: AgentMuxClient['probeAgent'] }, 'probePreparedAgent').mockImplementation(async () => {
      if (++observedProbes === 1) vi.stubEnv('PATH', `${originalPath}:/amx-probe-context-changed`)
      return structuredClone(CODEX_RESUME_CAPABILITY)
    })
    expect(await harness.client.ensureAgentContinuity(original)).toMatchObject({ kind: 'resumed' })
    expect(probe).toHaveBeenCalledTimes(2)
    expect(probe.mock.calls[0]![2]?.env?.PATH).not.toBe(probe.mock.calls[1]![2]?.env?.PATH)
    expect(harness.spawnCount()).toBe(1)
    await harness.client.dispose()
  })
  it('delays interrupted work without taking a lifecycle lease and keeps explicit recovery usable', async () => {
    const harness = await continuityHarness(); await working(harness)
    const probe = vi.spyOn(harness.client as unknown as { probePreparedAgent: AgentMuxClient['probeAgent'] }, 'probePreparedAgent'), reserve = vi.spyOn(harness.store, 'reserveLifecycle')
    const result = await harness.client.ensureAgentContinuity({ ...original, policy: { activeRecoveryDelayMs: 60000 } })
    expect(result).toMatchObject({ kind: 'pending', reason: 'active-delay' })
    expect(result.continuity?.nextActionAt).toBe(result.continuity!.admittedAt + 60000)
    expect(reserve).not.toHaveBeenCalled(); expect(probe).not.toHaveBeenCalled()
    expect((await harness.client.ensureAgentContinuity({ ...original, operationId: 'manual-original', trigger: 'manual' })).kind).toBe('resumed')
    expect(harness.spawnCount()).toBe(1); await harness.client.dispose()
  })
  it('preserves unknown observation as unknown without probing or starting a Run', async () => {
    const harness = await continuityHarness(); await working(harness)
    const kernel = (harness.client as any).kernel
    kernel.status = async () => { throw new Error('observation unavailable') }
    const probe = vi.spyOn(harness.client as unknown as { probePreparedAgent: AgentMuxClient['probeAgent'] }, 'probePreparedAgent')
    const result = await harness.client.ensureAgentContinuity({ ...original, policy: { recheckMaxAttempts: 0 } })
    expect(result).toMatchObject({ kind: 'pending', reason: 'runtime-unverified', evidence: { kind: 'run-unknown' } })
    expect(probe).not.toHaveBeenCalled(); expect(harness.spawnCount()).toBe(0)
    expect(harness.client.agentSession('agent-1').run).toEqual({ runId: 'run-1' })
    await harness.client.dispose()
  })
  it('fences the exact expected Run before a Provider probe or new start', async () => {
    const harness = await continuityHarness(); await working(harness)
    const probe = vi.spyOn(harness.client as unknown as { probePreparedAgent: AgentMuxClient['probeAgent'] }, 'probePreparedAgent')
    expect(await harness.client.ensureAgentContinuity({ ...original, expectedRun: { runId: 'wrong-original' } })).toMatchObject({ kind: 'conflict', reason: 'session-run-changed' })
    expect(probe).not.toHaveBeenCalled(); expect(harness.spawnCount()).toBe(0)
    await harness.client.dispose()
  })
  it('reconciles a lost start reply by the exact original lifecycle operation without starting again', async () => {
    const harness = await continuityHarness(); await working(harness)
    const kernel = (harness.client as any).kernel, start = kernel.start
    let started: CtxmuxAdapterRun | undefined
    kernel.start = async (input: { operationKey: string; program: string; args: string[] }) => {
      started = { ...await start(input), program: input.program, args: input.args, lifecycleOperationId: input.operationKey }
      throw new Error('start ACK lost')
    }
    kernel.inspectCreation = async (operationId: string) => started?.lifecycleOperationId === operationId ? started : null
    const first = await harness.client.ensureAgentContinuity({ ...original, policy: { recheckMaxAttempts: 0 } })
    expect(first).toMatchObject({ kind: 'pending', reason: 'operation-unconfirmed' })
    const second = await harness.client.ensureAgentContinuity(original)
    expect(second).toMatchObject({ kind: 'resumed', run: { runId: 'spawned-run-1' } })
    expect(harness.spawnCount()).toBe(1)
    expect((await harness.store.readMetadata('agent-1'))?.continuity?.newRun).toEqual({ runId: 'spawned-run-1' })
    await harness.client.dispose()
  })
  it('keeps the legally committed new Run usable after Hook observation fails', async () => {
    const harness = await continuityHarness(); await working(harness)
    const internals = harness.client as any, stop = vi.fn(async () => ({ disposition: 'graceful' as const }))
    internals.kernel.stop = stop
    internals.ensureTerminalHandshakeOrDegrade = async () => { throw new Error('observation failed after commit') }
    expect(await harness.client.ensureAgentContinuity(original)).toMatchObject({ kind: 'resumed', run: { runId: 'spawned-run-1' } })
    expect(stop).not.toHaveBeenCalled()
    expect(harness.client.agentSession('agent-1').run).toEqual({ runId: 'spawned-run-1' })
    const inputRuns: string[] = []
    internals.kernel.openInput = async (runId: string) => ({
      run: continuityRun(runId, { type: 'running' }, harness.client.agentSession('agent-1').workspacePath),
      waitWritable: async () => {},
      input: async (data: string) => { inputRuns.push(runId)
        return { appliedByteRange: { startByte: 0, endByte: Buffer.byteLength(data) } } }
    })
    await harness.client.writeAgent({ agentSessionId: 'agent-1', expectedRun: { runId: 'spawned-run-1' }, data: 'still-usable', source: 'user' })
    expect(inputRuns).toEqual(['spawned-run-1'])
    await harness.client.dispose()
  })
  it('lets a genuinely new startup policy act after an earlier manual-policy parking decision', async () => {
    const harness = await continuityHarness(); await working(harness)
    expect(await harness.client.ensureAgentContinuity({ ...original, policy: { activeRecovery: 'manual' } })).toMatchObject({ kind: 'pending', reason: 'active-manual' })
    const result = await harness.client.ensureAgentContinuity({ ...original, operationId: 'new-startup', policy: { activeRecovery: 'automatic' } })
    expect(result).toMatchObject({ kind: 'resumed', continuity: { operationId: 'new-startup' } })
    expect(harness.client.agentSession('agent-1').continuityOperations?.[original.operationId]?.policy.activeRecovery).toBe('manual')
    expect(harness.spawnCount()).toBe(1); await harness.client.dispose()
  })
  it('commits the original operation and new Run atomically even when a later receipt update fails', async () => {
    const harness = await continuityHarness(); await working(harness)
    const swap = harness.store.compareAndSwapMetadata.bind(harness.store)
    vi.spyOn(harness.store, 'compareAndSwapMetadata').mockImplementation(async (expected, next, ...rest) => {
      if (next?.continuity?.kind === 'resumed') throw new Error('later receipt ACK failed')
      return await swap(expected, next, ...rest)
    })
    expect(await harness.client.ensureAgentContinuity(original)).toMatchObject({ kind: 'resumed', run: { runId: 'spawned-run-1' } })
    expect((await harness.store.readMetadata('agent-1'))?.continuity).toMatchObject({ operationId: original.operationId, kind: 'resumed', newRun: { runId: 'spawned-run-1' } })
    expect(harness.spawnCount()).toBe(1); await harness.client.dispose()
  })
  it('records first-new-input restoration independently without automatic recovery inputs', async () => {
    const harness = await continuityHarness(); await working(harness)
    const result = await harness.client.ensureAgentContinuity({ ...original, trigger: 'input' })
    expect(result).toMatchObject({ kind: 'resumed', continuity: { trigger: 'input', recoveryInputs: { reminder: '', continuation: '' } } })
    await harness.client.dispose()
  })
})

describe('并发恢复的去重（f-23j8f43ck / T-002）', () => {
  it('同一 Session 的两次真并发恢复最多产生一个新 Run，输家得到确定的 session-run-changed', async () => {
    const harness = await continuityHarness()

    // 真并发：两个 Promise 同时在途，不 await 第一个再发第二个。
    const [a, b] = await Promise.all([
      harness.client.ensureAgentContinuity({
        agentSessionId: 'agent-1',
        expectedRun: { runId: 'run-1' },
        operationId: 'op-A'
      }),
      harness.client.ensureAgentContinuity({
        agentSessionId: 'agent-1',
        expectedRun: { runId: 'run-1' },
        operationId: 'op-B'
      })
    ])

    // outcome 存档：可数事实——只有一个新 Run 被 spawn 出来。
    expect(harness.spawnCount()).toBe(1)
    expect(harness.spawnedRunIds()).toEqual(['spawned-run-1'])

    const results = [a, b]
    const resumed = results.filter((r) => r.kind === 'resumed')
    const conflicts = results.filter((r) => r.kind === 'conflict')
    expect(resumed).toHaveLength(1)
    expect(conflicts).toHaveLength(1)
    expect(resumed[0]).toMatchObject({
      kind: 'resumed',
      run: { runId: 'spawned-run-1' }
    })

    // load-bearing：删掉 client.ts:1241-1255 的 tail 串行化后，输家与赢家并发跑，会退化成裸
    // lifecycle-busy（内存 store 的 reservation 互斥抛 AGENT_SESSION_BUSY），这条断言随之变红。
    // 有 tail 时输家串行在后，看到 Run 已换，得到确定的 session-run-changed。
    expect(conflicts[0]).toMatchObject({
      kind: 'conflict',
      reason: 'session-run-changed',
      currentRun: { runId: 'spawned-run-1' },
      evidence: { kind: 'agent-session-store' }
    })
    expect(conflicts[0]).not.toMatchObject({ reason: 'lifecycle-busy' })

    await harness.client.dispose()
  })
})

describe('lifecycle-busy 的两个产生点 evidence 可区分（f-23j8f43ck / T-002）', () => {
  it('Hook ingress 被别的客户端占用 → conflict/lifecycle-busy，evidence 是 hook-ingress-owner', async () => {
    const harness = await continuityHarness({ hookIngress: 'busy' })
    const result = await harness.client.ensureAgentContinuity({
      agentSessionId: 'agent-1',
      expectedRun: { runId: 'run-1' },
      operationId: 'op-hook'
    })
    // 改 client.ts:1536 的 reason（或让它不转 conflict 直接抛）时，这条变红。
    expect(result).toMatchObject({
      kind: 'conflict',
      reason: 'lifecycle-busy',
      evidence: { kind: 'hook-ingress-owner' }
    })
    // 从 hook-ingress 一侧来的 busy 不带 currentRun——Run 没换，是 ingress 抢占。
    expect((result as { currentRun?: unknown }).currentRun).toBeUndefined()
    // spawn 从未发生：ingress 抢占挡在 resumeAgentRun 之前。
    expect(harness.spawnCount()).toBe(0)
    await harness.client.dispose()
  })

  it('已有他人 lifecycle reservation → conflict/lifecycle-busy，evidence 是 agent-session-store', async () => {
    const harness = await continuityHarness()
    // 预置一个属于别的 owner、同一 agentSessionId 的 reservation：让 resumeAgentRun 的 reserveExisting
    // 撞 AGENT_SESSION_BUSY，走到 client.ts:1596 的分类。
    await harness.store.reserveLifecycle({
      reservationId: 'foreign-reservation',
      kind: 'resume',
      ownerId: 'another-client',
      ownerPid: process.pid,
      agentSessionId: 'agent-1',
      operationId: 'foreign-op',
      expectedRun: { runId: 'run-1' },
      expiresAt: Date.now() + 60_000
    })
    const result = await harness.client.ensureAgentContinuity({
      agentSessionId: 'agent-1',
      expectedRun: { runId: 'run-1' },
      operationId: 'op-store'
    })
    // 改 client.ts:1596 的 reason（或 evidence）时，这条变红。
    expect(result).toMatchObject({
      kind: 'conflict',
      reason: 'lifecycle-busy',
      evidence: { kind: 'agent-session-store' }
    })
    // 两个产生点 evidence.kind 必须不同——这是「同类失败可区分底层成因」的凭证。
    expect((result as { evidence: { kind: string } }).evidence.kind).toBe('agent-session-store')
    expect((result as { evidence: { kind: string } }).evidence.kind).not.toBe('hook-ingress-owner')
    expect(harness.spawnCount()).toBe(0)
    await harness.client.dispose()
  })
})

// ---------------------------------------------------------------------------
// f-25k8f8m9k / T-005：身份绑定与重启恢复的 durable 边界（Core owner 侧）。
//
// outcome 逐字：「新进程按原 Session 身份恢复而不误投递」。这一侧证两件事，都在真 AgentMuxClient
// + 真内存 store + 真 registry 上跑，只 stub 进程外接缝（kernel/hookServer/probe/handshake）：
//
//   1. 一次 provider-native resume 之后，恢复出来的 Session **仍是原 agentSessionId**，且 registry
//      把 native handle 与新 Run 都改绑到这个原身份上——不铸新身份。承重断言落在 agentSessionId 与
//      registry.resolve(provider-native/run) 都指回原 id；把 client.ts:2017 的 `...current` 换成新
//      身份，这条立刻红（也过不了 store 的 assertLifecycleCommit）。
//   2. resume 之后往这个原身份发一次 writeAgent，字节落到**新 Run**（spawned-run-1）而不是退役的
//      旧 Run（run-1）。这是「不误投递」的可数判据：writeAgentInput 走 session.run.runId，新 Run 才
//      是当前绑定。若身份/绑定在 resume 时漂移，输入会打到错误的 Run 上。
// ---------------------------------------------------------------------------

describe('重启恢复保持原 Session 身份且输入不误投递（f-25k8f8m9k / T-005）', () => {
  it('provider-native resume 后 Session 仍是原身份，registry 把 native handle 与新 Run 改绑到它', async () => {
    const harness = await continuityHarness()

    const result = await harness.client.ensureAgentContinuity({
      agentSessionId: 'agent-1',
      expectedRun: { runId: 'run-1' },
      operationId: 'op-restart'
    })

    // 恢复成功且换了 Run——但身份是原来的 agent-1，不是新铸的。
    expect(result.kind).toBe('resumed')
    expect(result).toMatchObject({
      kind: 'resumed',
      session: { agentSessionId: 'agent-1' },
      previousRun: { runId: 'run-1' },
      run: { runId: 'spawned-run-1' }
    })

    // registry 是身份绑定的权威：按稳定的 native locator 反查，回到原 agentSessionId；
    // 而新 Run 也绑到了原身份。改 client.ts:2017 的 `...current`（铸新 id）会同时打红这两条。
    const internals = harness.client as unknown as {
      registry: {
        resolve(lookup:
          | { kind: 'provider-native'; providerId: string; sessionId: string }
          | { kind: 'run'; run: { runId: string } }
        ): AgentMuxStoredAgentSession
        isRetiredRun(ref: { runId: string }): boolean
      }
    }
    const byNative = internals.registry.resolve({
      kind: 'provider-native',
      providerId: 'codex',
      sessionId: 'native-1'
    })
    expect(byNative.agentSessionId).toBe('agent-1')
    expect(byNative.run.runId).toBe('spawned-run-1')
    const byRun = internals.registry.resolve({ kind: 'run', run: { runId: 'spawned-run-1' } })
    expect(byRun.agentSessionId).toBe('agent-1')
    // 旧 Run 已退役，不再是可投递绑定。
    expect(internals.registry.isRetiredRun({ runId: 'run-1' })).toBe(true)

    await harness.client.dispose()
  })

  it('resume 后对原身份发的输入落到新 Run，而非退役的旧 Run', async () => {
    const harness = await continuityHarness()
    const inputs: string[] = []
    const inputRuns: string[] = []
    const internals = harness.client as unknown as {
      kernel: {
        status(runId: string): Promise<CtxmuxAdapterRun>
        input(runId: string, op: { data: string }): Promise<{
          run: CtxmuxAdapterRun
          appliedByteRange: { startByte: number; endByte: number }
        }>
      }
    }
    // 恢复前 run-1 已退出；恢复后 spawned-run-1 running（continuityHarness 的 status 已如此约定）。
    // 记录每一次 input 打到了哪个 Run。
    internals.kernel.openInput = async (runId: string) => ({
      run: continuityRun(runId, { type: 'running' }, harness.client.agentSession('agent-1').workspacePath),
      waitWritable: async () => {},
      input: async (data: string) => { inputs.push(data); inputRuns.push(runId)
        return { appliedByteRange: { startByte: 0, endByte: Buffer.byteLength(data) } } }
    })

    const resumed = await harness.client.ensureAgentContinuity({
      agentSessionId: 'agent-1',
      expectedRun: { runId: 'run-1' },
      operationId: 'op-restart-input'
    })
    expect(resumed.kind).toBe('resumed')

    // 按原稳定身份发输入——调用方只知道 agentSessionId，不知道 Run 换过。
    await harness.client.writeAgent({ agentSessionId: 'agent-1', expectedRun: harness.client.agentSession('agent-1').run, data: 'after-restart', source: 'user' })

    // 承重：这次输入落到**新** Run，不落到退役的旧 Run。若 resume 让身份/绑定漂移，
    // 这里会看到 run-1（或抛 STALE_AGENT_SESSION_BINDING）。
    expect(inputs).toContain('after-restart')
    expect(inputRuns.at(-1)).toBe('spawned-run-1')
    expect(inputRuns).not.toContain('run-1')

    await harness.client.dispose()
  })
})

// ---------------------------------------------------------------------------
// f-23q8faabh / T-001：屏幕验证失败时服务窗降级，不挡健康 Agent 的提交。
//
// 走到渲染验证这一步时 payload 的 CtxMux 受据已经确认、Run 的输入通道是好的；replay 被截断
// （OUTPUT_GAP）或渲染确认超时只说明**我们的证据链**没走通——原则 11 的第 2 类。这一类绝不
// 阻断 `\r`，但也绝不静默：降级事实要持久、要广播。Run 真没了或 payload 根本没被接受仍然
// fail-closed——那是第 1 类，阻断是诚实的。
// ---------------------------------------------------------------------------

function promptStoredSession(): AgentMuxStoredAgentSession {
  return {
    kind: 'agent',
    agentSessionId: 'prompt-agent',
    providerId: 'codex',
    executorId: 'codex',
    hostId: 'local',
    workspacePath: fixturePath("tmp/prompt-agent"),
    run: { runId: 'prompt-run' },
    retiredRuns: [],
    hookBindingId: 'binding-prompt',
    hookToken: 'token-prompt',

    createdAt: _lateFixtureEpoch(0, 0, 100),
    updatedAt: _lateFixtureEpoch(0, 0, 100),
    terminalPromptReadiness: {
      source: 'native-stop',
      id: 'readiness-1',
      run: { runId: 'prompt-run' },
      outputCursorBytes: 0,
      readyThroughByte: 0
    }
  }
}

function promptRun(
  state: CtxmuxAdapterRun['state'] = { type: 'running' }
): CtxmuxAdapterRun {
  return {
    nativeService: null,
    runId: 'prompt-run',
    lifecycleOperationId: null,
    program: 'codex',
    args: [],
    workspacePath: fixturePath("tmp/prompt-agent"),
    pid: 321,
    state,
    cols: 80,
    rows: 24,
    latestOutputBytes: 0,
    firstAvailableByte: 0,
    acceptedInputBytes: 0
  }
}

type PromptObservation = CtxmuxAdapterOutputObservation

/** replay 被 CtxMux 截断：观察一开始就带 gap。 */
function truncatedReplayObservation(): PromptObservation {
  return {
    run: { ...promptRun(), latestOutputBytes: 4096, firstAvailableByte: 4096 },
    replay: [],
    gap: { requestedAfterByte: 0, firstAvailableByte: 4096 },
    // The original prefix is gone and no owner checkpoint exists. A byte cursor is not authority.
    terminal: { type: 'unknown', reason: 'origin_unknown' },
    resizeRevision: 0,
    close: async () => {}
  }
}

/** 完整的屏幕证据：replay 里 composer 已经渲染出提交的内容。 */
function renderedComposerObservation(content: string): PromptObservation {
  const data = `› ${content}`
  const dataBytes = Uint8Array.from(Buffer.from(data))
  return {
    run: { ...promptRun(), latestOutputBytes: dataBytes.byteLength },
    replay: [{
      type: 'data',
      runId: 'prompt-run',
      startByte: 0,
      endByte: dataBytes.byteLength,
      data,
      dataBytes
    }],
    gap: null,
    // The Runtime fixture owns a fresh blank screen at original byte zero plus the exact replay tail.
    // Restore bytes are synthetic and do not advance that original byte cursor.
    terminal: { type: 'basic-vt', checkpoint: { restoreSize: { cols: 80, rows: 24 }, historyPolicy: { status: 'observed' as const, scrollbackRows: 10_000 }, restoreScrollbackRows: null, resizeAfterRestoreBytes: 0, runId: 'prompt-run', throughByte: 0,
      resizeRevision: 0, size: { cols: 80, rows: 24 } },
      restoreBytes: new TextEncoder().encode('\x1bc'), resizes: [] },
    resizeRevision: 0,
    close: async () => {}
  }
}

/** 无 gap、但 composer 永远不出现——用来触发渲染确认超时。 */
function silentObservation(): PromptObservation {
  return {
    run: promptRun(),
    replay: [],
    gap: null,
    // This Run has emitted no output or resize; its owner-confirmed empty checkpoint is still valid.
    terminal: { type: 'basic-vt', checkpoint: { restoreSize: { cols: 80, rows: 24 }, historyPolicy: { status: 'observed' as const, scrollbackRows: 10_000 }, restoreScrollbackRows: null, resizeAfterRestoreBytes: 0, runId: 'prompt-run', throughByte: 0,
      resizeRevision: 0, size: { cols: 80, rows: 24 } },
      restoreBytes: new TextEncoder().encode('\x1bc'), resizes: [] },
    resizeRevision: 0,
    close: async () => {}
  }
}

class CountingMemoryAgentSessionStore extends AgentMuxMemoryAgentSessionStore {
  casWrites = 0

  override async compareAndSwapMetadata(...args: Parameters<AgentMuxMemoryAgentSessionStore['compareAndSwapMetadata']>): Promise<void> {
    this.casWrites += 1
    await super.compareAndSwapMetadata(...args)
  }

  override async compareAndSwap(
    expected: AgentMuxStoredAgentSession | null,
    next: AgentMuxStoredAgentSession | null,
    signal?: AbortSignal
  ): Promise<void> {
    this.casWrites += 1
    await super.compareAndSwap(expected, next, signal)
  }
}

async function promptClient(options: {
  stored?: AgentMuxStoredAgentSession
  observeOutput?: (
    listener: (event: CtxmuxAdapterObservationEvent) => void
  ) => PromptObservation
  status?: () => CtxmuxAdapterRun
  input?: 'accept' | 'reject'
}): Promise<{
  client: AgentMuxClient
  store: CountingMemoryAgentSessionStore
  inputs: string[]
  events: AgentMuxClientEvent[]
  observeCalls: () => number
  casWrites: () => number
}> {
  // Each prompt receipt belongs to this private journal, including fake-clock retries.
  const directory = await mkdtemp(join(tmpdir(), 'amx-continuity-prompt-'))
  continuityDirectories.push(directory)
  for (const key of Object.keys(process.env).filter(key => key.startsWith('AGENTMUX_'))) vi.stubEnv(key, undefined)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', directory)
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(directory, 'state'))
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(directory, 'messages.ndjson'))
  const store = new CountingMemoryAgentSessionStore()
  await store.compareAndSwap(null, options.stored ?? promptStoredSession())
  const client = new AgentMuxClient({ store })
  const internals = client as unknown as {
    registry: { load(hostId: string): Promise<void> }
    kernel: Record<string, unknown>
    connected: boolean
  }
  await internals.registry.load('local')
  internals.connected = true
  const inputs: string[] = []
  let observeCalls = 0
  let lastObservation: PromptObservation | undefined
  let acceptedInputBytes = 0
  // ctxmux Input 按 operationId 幂等：重放同一操作拿回原始回执，不重复写字节。
  const inputReceipts = new Map<string, { startByte: number; endByte: number }>()
  const kernel = internals.kernel
  kernel.isConnected = () => true
  kernel.identity = () => ({
    daemonInstanceId: 'daemon',
    protocolVersion: 1,
    buildIdentity: 'ctxmux@test'
  })
  kernel.status = async () => options.status?.() ?? promptRun()
  kernel.input = async (
    _runId: string,
    operation: { operationId: string; expectedByte: number; data: string }
  ) => {
    if (options.input === 'reject') {
      throw new Error('fixture daemon rejected the Input write')
    }
    let receipt = inputReceipts.get(operation.operationId)
    if (!receipt) {
      inputs.push(operation.data)
      receipt = {
        startByte: operation.expectedByte,
        endByte: operation.expectedByte + Buffer.byteLength(operation.data)
      }
      inputReceipts.set(operation.operationId, receipt)
      acceptedInputBytes = Math.max(acceptedInputBytes, receipt.endByte)
    }
    return {
      run: { ...promptRun(), acceptedInputBytes },
      appliedByteRange: { ...receipt }
    }
  }
  kernel.observeOutput = async (
    _runId: string,
    _afterByte: number,
    listener: (event: CtxmuxAdapterObservationEvent) => void
  ): Promise<CtxmuxAdapterOutputObservation> => {
    observeCalls += 1
    if (!options.observeOutput) throw new Error('fixture did not expect a screen observation')
    lastObservation = options.observeOutput(listener)
    return lastObservation
  }
  // Frame seeding reads the same ordered bytes already owned by the fixture observation.
  // A basic-vt checkpoint now requires the Runtime replay seam as well as live output.
  kernel.replay = async () => {
    if (!lastObservation) throw new Error('Replay requires the original output observation')
    return lastObservation
  }
  const events: AgentMuxClientEvent[] = []
  client.onEvent((event) => events.push(event))
  return {
    client,
    store,
    inputs,
    events,
    observeCalls: () => observeCalls,
    casWrites: () => store.casWrites
  }
}

function deliveryMarkers(events: AgentMuxClientEvent[]): AgentTerminalPromptDeliveryState[] {
  return events.flatMap((event) => (
    event.type === 'agent-session' && event.session.terminalPromptDelivery
      ? [event.session.terminalPromptDelivery]
      : []
  ))
}

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await Promise.all(continuityDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('prompt 屏幕验证失败的服务窗降级（payload 已受据、Run 存活）', () => {
  it('replay 截断（OUTPUT_GAP）：提交键照发，降级事实持久且被广播', async () => {
    const { client, store, inputs, events } = await promptClient({
      observeOutput: truncatedReplayObservation
    })

    // 恢复成「验证失败即抛错」的旧行为时，这里第一个变红：提交被我们自己的证据链挡住了。
    await expect(client.submitAgentPrompt({ ...agentPromptCondition(client.agentSession('prompt-agent')),
      agentSessionId: 'prompt-agent',
      operationId: 'op-gap',
      prompt: 'hello'
    })).resolves.toBeUndefined()
    expect(inputs).toHaveLength(2)
    expect(inputs.at(-1)).toBe('\r')

    // 降级绝不静默：删掉降级告示（持久化或广播任意一半）时，下面这些断言变红。
    const expected = {
      state: 'unverified',
      mode: 'degraded',
      reason: 'screen-evidence-gap',
      submissionId: expect.any(String),
      run: { runId: 'prompt-run' },
      observedAt: expect.any(Number)
    }
    expect(client.agentSession('prompt-agent').terminalPromptDelivery).toEqual(expected)
    const persisted = (await store.load()).find(
      (value) => (value as AgentMuxStoredAgentSession).agentSessionId === 'prompt-agent'
    ) as AgentMuxStoredAgentSession
    expect(persisted.terminalPromptDelivery).toEqual(expected)
    expect(deliveryMarkers(events)).toEqual([expected])
    await client.dispose()
  })

  it('渲染确认超时：提交键照发，降级原因是 prompt-render-timeout', async () => {
    vi.useFakeTimers()
    const { client, inputs, events, observeCalls } = await promptClient({
      observeOutput: silentObservation
    })
    const submitting = client.submitAgentPrompt({ ...agentPromptCondition(client.agentSession('prompt-agent')),
      agentSessionId: 'prompt-agent',
      operationId: 'op-timeout',
      prompt: 'hello'
    })
    // Advance the bounded render deadline only after the actual observer has been installed.
    await vi.waitFor(() => expect(observeCalls()).toBe(1))
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(submitting).resolves.toBeUndefined()
    expect(inputs.at(-1)).toBe('\r')
    expect(client.agentSession('prompt-agent').terminalPromptDelivery).toMatchObject({
      state: 'unverified',
      mode: 'degraded',
      reason: 'prompt-render-timeout'
    })
    expect(deliveryMarkers(events)).toHaveLength(1)
    await client.dispose()
  })

  it('Run 已退出：仍 fail-closed，不发提交键也不立降级告示', async () => {
    let acceptedPayload: string[] = []
    const { client, inputs, events } = await promptClient({
      observeOutput: truncatedReplayObservation,
      // Exit is a physical event after payload ACK, not an assumption about status-call count.
      status: () => acceptedPayload.length === 0
        ? promptRun()
        : promptRun({ type: 'exited', code: 1, signal: null })
    })
    acceptedPayload = inputs
    await expect(client.submitAgentPrompt({ ...agentPromptCondition(client.agentSession('prompt-agent')),
      agentSessionId: 'prompt-agent',
      operationId: 'op-exited',
      prompt: 'hello'
    })).rejects.toMatchObject({ code: 'OUTPUT_GAP' })
    // payload 已受据（第一笔 Input），但提交键绝不能对一个已退出的 Run 伪装成交付。
    expect(inputs).toHaveLength(1)
    expect(inputs.at(-1)).not.toBe('\r')
    expect(client.agentSession('prompt-agent').terminalPromptDelivery).toBeUndefined()
    expect(deliveryMarkers(events)).toEqual([])
    await client.dispose()
  })

  it('Input ACK 未确认：不重发 payload，保留具体服务窗', async () => {
    const { client, inputs, events, observeCalls } = await promptClient({
      input: 'reject'
    })
    await expect(client.submitAgentPrompt({ ...agentPromptCondition(client.agentSession('prompt-agent')),
      agentSessionId: 'prompt-agent',
      operationId: 'op-rejected',
      prompt: 'hello'
    })).rejects.toThrow('fixture daemon rejected the Input write')
    expect(inputs).toEqual([])
    expect(observeCalls()).toBe(0)
    // fixture rejection contains no not_applied receipt. A local failure is not proof of zero native input.
    expect(client.agentSession('prompt-agent').terminalPromptDelivery).toMatchObject({
      state: 'unverified', mode: 'degraded', reason: 'input-unconfirmed', submissionId: 'op-rejected'
    })
    expect(deliveryMarkers(events)).toHaveLength(1)
    await client.dispose()
  })

  it('恢复路径：下一次完整验证成功的交付撤下服务窗告示', async () => {
    const degraded: AgentTerminalPromptDeliveryState = {
      state: 'unverified',
      mode: 'degraded',
      reason: 'screen-evidence-gap',
      submissionId: 'earlier-submission',
      run: { runId: 'prompt-run' },
      observedAt: _lateFixtureEpoch(0, 0, 90)
    }
    const { client, store, inputs } = await promptClient({
      stored: { ...promptStoredSession(), terminalPromptDelivery: degraded },
      observeOutput: () => renderedComposerObservation('hello')
    })
    // 告示必须先在 store 往返里活下来——normalizer 把它丢掉的话，这里就红了。
    expect(client.agentSession('prompt-agent').terminalPromptDelivery).toEqual(degraded)

    await expect(client.submitAgentPrompt({ ...agentPromptCondition(client.agentSession('prompt-agent')),
      agentSessionId: 'prompt-agent',
      operationId: 'op-verified',
      prompt: 'hello'
    })).resolves.toBeUndefined()
    expect(inputs.at(-1)).toBe('\r')
    expect(client.agentSession('prompt-agent').terminalPromptDelivery).toBeUndefined()
    const persisted = (await store.load()).find(
      (value) => (value as AgentMuxStoredAgentSession).agentSessionId === 'prompt-agent'
    ) as AgentMuxStoredAgentSession
    expect(persisted.terminalPromptDelivery).toBeUndefined()
    await client.dispose()
  })
})

// ---------------------------------------------------------------------------
// f-23q8faabh / T-003：高频受据合并。payload 受据不再单独整写一次 CAS JSON，随 submit 受据
// 一次落盘；崩溃窗口内丢失的受据从 ctxmux 的幂等 Input 回执重推。
// ---------------------------------------------------------------------------

describe('prompt 受据合并与崩溃恢复', () => {
  it('一次验证成功的提交只整写两次 CAS：claim 一次、payload+submit 受据合并一次', async () => {
    const { client, store, inputs, casWrites } = await promptClient({
      observeOutput: () => renderedComposerObservation('hello')
    })
    const baseline = casWrites()
    await expect(client.submitAgentPrompt({ ...agentPromptCondition(client.agentSession('prompt-agent')),
      agentSessionId: 'prompt-agent',
      operationId: 'op-coalesced',
      prompt: 'hello'
    })).resolves.toBeUndefined()
    expect(inputs.at(-1)).toBe('\r')
    // 改前基线是 3 次（claim、payload 受据、submit 受据各一次整写）；恢复逐相持久化时这里变红。
    expect(casWrites() - baseline).toBe(2)
    const persisted = (await store.load()).find(
      (value) => (value as AgentMuxStoredAgentSession).agentSessionId === 'prompt-agent'
    ) as AgentMuxStoredAgentSession
    expect(persisted.terminalPromptSubmission?.payload.acknowledged).toBe(true)
    expect(persisted.terminalPromptSubmission?.submit.acknowledged).toBe(true)
    await client.dispose()
  })

  it('崩溃窗口：payload 受据未落盘也能从 ctxmux 幂等回执重推，重试不重复写字节', async () => {
    let attempt = 0
    const { client, store, inputs } = await promptClient({
      observeOutput: (listener) => {
        attempt += 1
        if (attempt === 1) {
          // 第一次交付在渲染确认前被打断（观察通道崩溃）：payload 已被 ctxmux 接受，
          // 但合并后的受据还没落盘——这就是允许丢失的高频字段。
          queueMicrotask(() => listener({
            type: 'error',
            runId: 'prompt-run',
            error: new AgentMuxError('observation collapsed', 'OBSERVATION_FAILED')
          }))
          return silentObservation()
        }
        return renderedComposerObservation('hello')
      }
    })
    await expect(client.submitAgentPrompt({ ...agentPromptCondition(client.agentSession('prompt-agent')),
      agentSessionId: 'prompt-agent',
      operationId: 'op-recover',
      prompt: 'hello'
    })).rejects.toThrow('observation collapsed')
    expect(inputs).toHaveLength(1)
    expect(inputs.at(-1)).not.toBe('\r')
    const midway = (await store.load()).find(
      (value) => (value as AgentMuxStoredAgentSession).agentSessionId === 'prompt-agent'
    ) as AgentMuxStoredAgentSession
    expect(midway.terminalPromptSubmission?.payload.acknowledged).toBe(false)

    // 同一 operationId 重试：payload 重放拿到幂等回执（字节不重复写），交付走完并一次性落盘受据。
    await expect(client.submitAgentPrompt({ ...agentPromptCondition(client.agentSession('prompt-agent')),
      agentSessionId: 'prompt-agent',
      operationId: 'op-recover',
      prompt: 'hello'
    })).resolves.toBeUndefined()
    expect(inputs).toHaveLength(2)
    expect(inputs.at(-1)).toBe('\r')
    const persisted = (await store.load()).find(
      (value) => (value as AgentMuxStoredAgentSession).agentSessionId === 'prompt-agent'
    ) as AgentMuxStoredAgentSession
    expect(persisted.terminalPromptSubmission?.payload.acknowledged).toBe(true)
    expect(persisted.terminalPromptSubmission?.submit.acknowledged).toBe(true)
    await client.dispose()
  })
})
