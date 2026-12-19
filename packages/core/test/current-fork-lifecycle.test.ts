import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
import { fixturePath } from './helpers/fixture-values.js'
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js';
import type { AgentMuxAgentCreateInput } from "../src/client-contract.js";
import { AgentProviderRegistry } from '../src/agent-provider.js'
import { issueAgentCapability, hashAgentCapability } from '../src/agent-capability.js'
import { agentLifecycleOperationIdentity } from '../src/agent-session-identity.js'
import { initialHumanMessageId } from '../src/agent-message-identity.js'
import { renderHumanMessage } from '../src/agent-message-render.js'
import { composeAgentLaunchPrompt } from '../src/agent-outbound-message.js'
import { captureExecutorInvocation } from '../src/agent-executor-invocation.js'
import { agentForkIdentityReminder } from '../src/agent-fork.js'
import { AgentMuxFileAgentSessionStore, loadAgentSessions } from '../src/agent-session-store.js'
import type { CtxmuxAdapterRun, CtxmuxRunAdapter } from '../src/ctxmux-run-adapter.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'
import { hostedTestClient } from './helpers/hosted-runtime-port.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  const results = []
  for (const cleanup of cleanups.splice(0).reverse()) results.push(...await Promise.allSettled([cleanup()]))
  vi.restoreAllMocks(); vi.unstubAllEnvs()
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Private fixture cleanup failed')
})
async function fixture(providerId: 'codex' | 'claude' = 'claude', cold = false, profiled: boolean | 'legacy-host' | 'legacy-sdk' = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-fork-lifecycle-'))), originalProvider = new AgentProviderRegistry().get(providerId)
  const holders: ReturnType<typeof spawn>[] = []
  cleanups.push(async () => {
    for (const process of holders) if (process.exitCode === null && process.signalCode === null) {
      const exited = once(process, 'exit')
      process.kill(); await exited
    }
    await rm(root, { recursive: true, force: true })
  })
  for (const key of Object.keys(process.env)) if (/^(AGENTMUX_|CTXMUX_)/u.test(key)) vi.stubEnv(key, undefined)
  const runtimeDirectory = join(root, 'runtime'), stateDirectory = join(root, 'state')
  await mkdir(runtimeDirectory); await mkdir(stateDirectory)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', runtimeDirectory)
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', stateDirectory)
  // This cold-source test uses a real writable transcript witness. Managed actor
  // preparation is a separate Provider collaborator, as Hook/probe/Adapter below.
  const { prepareManagedLaunch: _managed, ...transcriptProvider } = originalProvider
  const provider = cold ? transcriptProvider : originalProvider
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.jsonl'))
  const file = join(root, providerId === 'codex' ? 'rollout-original.jsonl' : 'original.jsonl')
  await writeFile(file, JSON.stringify(providerId === 'codex' ? { type: 'session_meta', payload: { id: 'original', source: 'cli' } }
    : { type: 'user', sessionId: 'original', isSidechain: false, uuid: 'original', message: { role: 'user', content: 'private original' } }) + '\n')
  const holder = async (path: string, args: readonly string[] = []) => {
    const process = spawn(globalThis.process.execPath, ['-e', `const fs=require('fs');fs.openSync(process.argv[1],'a+');console.log(JSON.stringify(process.argv.slice(2)));process.stdin.on('data',d=>console.log('raw:'+d.toString()));setInterval(()=>{},1000)`, '--', path, ...args],
      { detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: {} })
    holders.push(process)
    const lines = createInterface({ input: process.stdout! })
    try {
      const [argv] = await Promise.race([once(lines, 'line'), once(process, 'exit').then(([code]) => { throw new Error('Private holder exited with ' + code) })])
      return { process, argv: JSON.parse(String(argv)) as string[] }
    } finally { lines.close(); process.stdout!.resume() }
  }
  const { process: original } = await holder(file), capability = issueAgentCapability()
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.json'))
  const source: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: 'original-session', providerId, executorId: 'private', hostId: 'local', workspacePath: root,
    run: { runId: 'original-run' }, retiredRuns: [], createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1), capabilityHash: hashAgentCapability(capability), hookBindingId: 's'.repeat(43), hookToken: 'o'.repeat(43),
    nativeHandle: { kind: 'provider', providerId, sessionId: 'original', transcriptPath: file }, nativeBinding: { source: 'process-witness', run: { runId: 'original-run' }, observedAt: _tailFixtureEpoch(0, 0, 1) } }
  if (profiled === 'legacy-host') {
    source.creation = { initialPrompt: 'confirmed', createOperationId: 'original-create', intentDigest: 'a'.repeat(64),
      executorRevision: 'b'.repeat(64) }
  } else if (profiled) {
    const intentDigest = 'a'.repeat(64), createOperationId = 'original-create'
    const original = captureExecutorInvocation(providerId, source.executorId, createOperationId, intentDigest,
      { args: ['--private'], env: { PRIVATE_SECRET: 'original', OTHER_PRIVATE: 'second' } })!
    source.creation = { initialPrompt: 'confirmed', createOperationId, intentDigest, executorInvocationDigest: original.digest,
      ...(profiled === 'legacy-sdk' ? {} : { executorProfile: { id: 'parent', label: 'Parent', strategy: 'priority', attempted: ['parent'] } }) }
    source.executorInvocation = original.value
  }
  await store.compareAndSwap(null, source)
  const client = new AgentMuxClient({ store, providers: [provider] }), inner = client as any
  if (!cold) await inner.registry.load('local')
  inner.connected = true
  const kernel = inner.kernel as CtxmuxRunAdapter, runs: CtxmuxAdapterRun[] = [{ runId: 'original-run', lifecycleOperationId: null, program: process.execPath, args: [], workspacePath: root,
    pid: original.pid!, state: { type: 'running' }, cols: null, rows: null, latestOutputBytes: 0, firstAvailableByte: 0, acceptedInputBytes: 0, nativeService: null }]
  vi.spyOn(kernel, 'isConnected').mockReturnValue(true)
  // Simulate Native transport receipts. Core, the Provider's witness of the
  // original writer, and the child process's observation of argv are real.
  const runtime = { runtimeId: 'fixture-runtime', instanceId: 'fixture-instance', protocolVersion: 18, buildIdentity: 'fixture-build' }
  vi.spyOn(kernel, 'identity').mockReturnValue({ daemonInstanceId: runtime.instanceId, protocolVersion: runtime.protocolVersion, buildIdentity: runtime.buildIdentity })
  vi.spyOn(kernel, 'creationRuntimeIdentity').mockReturnValue(runtime)
  vi.spyOn(kernel, 'status').mockImplementation(async id => runs.find(run => run.runId === id)!)
  vi.spyOn(kernel, 'list').mockImplementation(async () => runs)
  type PreparedRequest = Parameters<CtxmuxRunAdapter['startPrepared']>[0]
  const retained = new Map<string, { launch: PreparedRequest; run: CtxmuxAdapterRun; argv: string[] }>()
  vi.spyOn(kernel, 'start').mockRejectedValue(new Error('The fixture only accepts a prepared Start'))
  const start = vi.spyOn(kernel, 'startPrepared').mockImplementation(async (launch, operationId, expected) => {
    expect(expected).toEqual(runtime)
    expect(launch.env.AGENTMUX_LIFECYCLE_OPERATION_ID).toBe(operationId)
    const { process, argv } = await holder(join(root, 'child-' + runs.length + '.jsonl'), launch.args)
    const run: CtxmuxAdapterRun = { ...runs[0]!, runId: runs.length === 1 ? 'fork-run' : 'fork-run-' + runs.length, lifecycleOperationId: operationId,
      pid: process.pid!, args: [...launch.args], program: launch.program }
    retained.set(operationId, { launch: structuredClone(launch), run, argv })
    runs.push(run); return run
  })
  vi.spyOn(kernel, 'inspectPreparedStart').mockImplementation(async (launch, operationId, runId, expected) => {
    expect(expected).toEqual(runtime)
    const dispatch = retained.get(operationId)
    if (!dispatch) return null
    expect(launch).toEqual(dispatch.launch)
    if (runId) expect(dispatch.run.runId).toBe(runId)
    return dispatch.run
  })
  const stop = vi.spyOn(kernel, 'stop').mockImplementation(async () => { throw new Error('A healthy fixture Run must not be stopped') })
  const input = vi.fn(async (id: string, data: string | Uint8Array) => {
    const run = runs.find(run => run.runId === id)!, target = holders.find(holder => holder.pid === run.pid)!
    const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8')
    const echo = once(target.stdout!, 'data'); target.stdin!.write(text); expect(String((await echo)[0])).toContain('raw:' + text)
    const startByte = run.acceptedInputBytes!; run.acceptedInputBytes = startByte + Buffer.byteLength(text)
    return { appliedByteRange: { startByte, endByte: run.acceptedInputBytes } }
  })
  vi.spyOn(kernel, 'openInput').mockImplementation(async id => ({
    run: { ...runs.find(run => run.runId === id)! }, waitWritable: async () => {}, input: async data => await input(id, data)
  }))
  vi.spyOn(kernel, 'input').mockRejectedValue(new Error('Expected the ordered fixture input channel'))
  inner.hookServer.isRunning = () => true
  const close = vi.fn(async () => {}), bind = vi.fn(async () => {})
  inner.hookServer.createBinding = (_session: string, _provider: string, bindingId: string) =>
    ({ bindingId, endpoint: { url: 'http://127.0.0.1:0', token: 't'.repeat(43) }, bindRun: bind, close })
  vi.spyOn(client as unknown as { probePreparedAgent: typeof client.probeAgent }, 'probePreparedAgent').mockResolvedValue({ providerId, executable: provider.executable, installed: true, capabilities: provider.catalog.capabilities })
  inner.ensureManagedHooks = async () => {}
  const handshake = vi.fn(async (session: AgentMuxStoredAgentSession) => session); inner.ensureTerminalHandshakeOrDegrade = handshake
  cleanups.push(async () => { await client.dispose(); expect(stop).not.toHaveBeenCalled() })
  const create = { agentSessionId: 'fork-session', createOperationId: 'fork-operation', executorId: 'private', providerId, workspacePath: root,
    forkSource: { agentSessionId: source.agentSessionId, expectedRun: source.run, expectedNativeHandle: source.nativeHandle as NonNullable<AgentMuxAgentCreateInput['forkSource']>['expectedNativeHandle'] },
    injectAgentMuxGuide: true, prompt: 'Private side question\n保持原文。', env: { PRIVATE_SECRET: 'private-executor-value', OTHER_PRIVATE: 'second' }, args: ['--private'], cols: 80, rows: 24 } satisfies AgentMuxAgentCreateInput
  return { root, client, inner, store, source, capability, kernel, runs, retained, runtime, create, start, stop, input, bind, close, handshake }
}

it('Hosted cold fork adopts only its exact source and keeps an old receipt after the source changes', async () => {
  const f = await fixture('claude', true)
  expect(f.client.agentSessions()).toEqual([])
  const load = vi.spyOn(f.inner.registry, 'load')
  const global = vi.spyOn(f.client, 'connect').mockRejectedValue(new Error('Unrelated private recovery is unavailable'))
  const h = await hostedTestClient(f.client)
  expect(f.client.agentSessions()).toEqual([]) // SDK metadata projection did not adopt the source.
  try {
    const created = await h.sdk.createAgentWithDelivery(f.create)
    expect(created.session.forkedFrom).toEqual(f.create.forkSource)
    expect(f.start).toHaveBeenCalledOnce(); expect(f.input).not.toHaveBeenCalled()
    expect(f.client.agentSession(f.source.agentSessionId).run).toEqual(f.source.run)
    const { nativeHandle: _handle, nativeBinding: _binding, ...changedSource } = f.source
    await f.store.compareAndSwapMetadata(f.source, { ...changedSource, run: { runId: 'replacement-source-run' }, retiredRuns: [f.source.run], updatedAt: _tailFixtureEpoch(0, 0, 2) })
    expect((await h.sdk.createAgentWithDelivery(f.create)).session.run).toEqual(created.session.run)
    await expect(h.sdk.createAgentWithDelivery({ ...f.create, agentSessionId: 'changed-source-fork', createOperationId: 'changed-source-operation' }))
      .rejects.toMatchObject({ code: 'AGENT_FORK_SOURCE_CHANGED' })
    expect(f.start).toHaveBeenCalledOnce(); expect(f.input).not.toHaveBeenCalled(); expect(f.stop).not.toHaveBeenCalled()
    expect(global).not.toHaveBeenCalled(); expect(load).not.toHaveBeenCalled()
  } finally { await h.dispose() }
})

it('launches a native fork with the explicitly narrowed Codex policy before the original prompt delimiter', async () => {
  const f = await fixture('codex')
  const args = ['-sdanger-full-access', '--ask-for-approval=never', '--yolo', '--no-alt-screen', '--']
  const launchOptions = { sandbox: 'workspace-write', approval: 'on-request' }
  const { session } = await f.client.createAgentWithDelivery({ ...f.create, args, launchOptions })
  expect(session).toMatchObject({ launchOptions, forkedFrom: f.create.forkSource })
  const child = [...f.retained.values()][0]!
  const options = child.argv.indexOf('--no-alt-screen')
  expect(options).toBeGreaterThanOrEqual(0)
  expect(child.argv.slice(options, options + 5)).toEqual(['--no-alt-screen', '--sandbox', 'workspace-write', '--ask-for-approval', 'on-request'])
  expect(child.argv.slice(-4, -1)).toEqual(['fork', 'original', '--'])
  expect(child.argv.at(-1)).toContain(f.create.prompt)
  expect(child.argv.slice(options).filter(arg => arg === '--')).toHaveLength(1)
  for (const originalDefault of args.slice(0, 3)) expect(child.argv).not.toContain(originalDefault)
  expect((await f.client.readAgentSession(f.source.agentSessionId))?.run).toEqual(f.source.run)
})

it.each(['codex', 'claude'] as const)('keeps a healthy %s fork through commit failure, preserves no-Run seed and reconciles the same operation without replay', async provider => {
  const f = await fixture(provider), commit = vi.spyOn(f.store, 'commitLifecycle').mockRejectedValue(new Error('private disk unavailable'))
  const creating = f.client.createAgentWithDelivery(f.create)
  await expect(creating).resolves.toBeDefined()
  const partial = await creating
  expect(partial.creation).toMatchObject({ persistence: 'unconfirmed', agentMuxContext: 'unknown', initialPrompt: 'unknown', failure: { step: 'session-commit' } })
  expect(partial.session).toMatchObject({ agentSessionId: f.create.agentSessionId, run: { runId: 'fork-run' }, forkedFrom: f.create.forkSource })
  expect(f.close).not.toHaveBeenCalled()
  const child = [...f.retained.values()][0]!
  expect(child.argv).toEqual(child.launch.args)
  const command = provider === 'codex' ? ['fork', 'original'] : ['--resume', 'original', '--fork-session']
  const commandStart = child.argv.indexOf(command[0]!)
  expect(commandStart).toBeGreaterThanOrEqual(0)
  expect(child.argv.slice(commandStart, commandStart + command.length)).toEqual(command)
  const guide = agentForkIdentityReminder(f.create.agentSessionId, f.create.forkSource)
  const followUps = f.client.providers.get(provider).catalog.capabilities.followUpPrompts === 'assistant-reply'
  const operation = agentLifecycleOperationIdentity('create', f.create.agentSessionId, f.create.createOperationId)
  const human = renderHumanMessage(initialHumanMessageId(f.create.agentSessionId, operation), f.create.prompt)
  const exactPrompt = composeAgentLaunchPrompt(human, true, guide, [], undefined, followUps).text
  expect(child.argv.filter(arg => arg.includes(f.create.prompt))).toEqual([exactPrompt])
  expect(exactPrompt.split('whoami')).toHaveLength(2)
  expect(exactPrompt).toContain('Source Session ' + f.source.agentSessionId)
  expect(child.run.pid).not.toBe(f.runs[0]!.pid)
  expect(await f.client.readAgentSession(f.source.agentSessionId)).toMatchObject({ run: f.source.run, nativeHandle: f.source.nativeHandle })
  expect(f.runs[0]!.acceptedInputBytes).toBe(0)
  expect((await f.client.readAgentSessions()).find(session => session.agentSessionId === 'fork-session')?.creation?.persistence).toBe('unconfirmed')
  const seed = (await f.store.loadCreationCorrelation('fork-session'))?.preparedCreation
  expect(seed).toMatchObject({ creation: { intentDigest: expect.stringMatching(/^[a-f0-9]{64}$/u) }, initialInput: { input: { prompt: f.create.prompt } } })
  expect(seed).not.toHaveProperty('run')
  expect(partial.session).not.toHaveProperty('initialInput')
  expect(JSON.stringify(partial)).not.toContain('private-executor-value')
  await f.client.writeAgent({ agentSessionId: 'fork-session', expectedRun: partial.session.run, source: 'user', data: 'x' })
  expect(f.input).toHaveBeenCalledOnce(); expect(f.input.mock.calls[0]?.[0]).toBe(partial.session.run.runId)
  expect(f.start).toHaveBeenCalledOnce()
  const repeatedUnknown = await f.client.createAgentWithDelivery(f.create)
  expect(repeatedUnknown.session.run).toEqual(partial.session.run); expect(repeatedUnknown.creation.persistence).toBe('unconfirmed')
  expect(f.start).toHaveBeenCalledOnce(); expect(f.input).toHaveBeenCalledOnce()
  await expect(f.inner.recoverStaleLifecycles()).resolves.toBeUndefined()
  expect(f.stop).not.toHaveBeenCalled(); expect(f.client.agentSession('fork-session').run).toEqual(partial.session.run)
  commit.mockRestore()
  const reconciled = await f.client.createAgentWithDelivery(f.create)
  expect(reconciled.creation.persistence).toBeUndefined(); expect(reconciled.creation.agentMuxContext).toBe('unknown')
  expect(reconciled.session.run).toEqual(partial.session.run); expect(f.start).toHaveBeenCalledOnce(); expect(f.input).toHaveBeenCalledOnce()
  expect((await loadAgentSessions(f.store)).find(session => session.agentSessionId === 'fork-session')?.run).toEqual(partial.session.run)
})

it('reconciles commit-after-write unknown outcome, and keeps Hook/handshake failures without closing or recreating a healthy Run', async () => {
  const f = await fixture(), commit = f.store.commitLifecycle.bind(f.store)
  vi.spyOn(f.store, 'commitLifecycle').mockImplementation(async (...args) => { await commit(...args); throw new Error('private lost write acknowledgment') })
  const committed = await f.client.createAgentWithDelivery(f.create)
  expect(committed.creation).toMatchObject({ agentMuxContext: 'confirmed', initialPrompt: 'confirmed' })
  expect(committed.creation.persistence).toBeUndefined(); expect(f.close).not.toHaveBeenCalled()
  const replay = await f.client.createAgentWithDelivery(f.create)
  expect(replay.session.run).toEqual(committed.session.run); expect(f.start).toHaveBeenCalledOnce(); expect(f.input).not.toHaveBeenCalled()
  for (const step of ['hook-bind', 'handshake'] as const) {
    const separate = await fixture()
    ;(step === 'hook-bind' ? separate.bind : separate.handshake).mockRejectedValue(new Error('private ' + step + ' failed'))
    const result = await separate.client.createAgentWithDelivery(separate.create)
    expect(result.creation.failure?.step).toBe(step); expect(result.creation.persistence).toBeUndefined()
    expect(separate.close).not.toHaveBeenCalled(); expect(separate.stop).not.toHaveBeenCalled()
    expect((await separate.client.createAgentWithDelivery(separate.create)).session.run).toEqual(result.session.run)
    expect(separate.start).toHaveBeenCalledOnce(); expect(separate.input).not.toHaveBeenCalled()
    await separate.client.writeAgent({ agentSessionId: result.session.agentSessionId, expectedRun: result.session.run, source: 'user', data: 'x' })
    expect(separate.input).toHaveBeenCalledOnce()
  }
})

it('binds the full creation intent and authenticates initialMessage before any replay', async () => {
  const f = await fixture(), result = await f.client.createAgentWithDelivery(f.create)
  for (const changed of [{ prompt: 'different prompt' }, { agentMuxNote: 'different context' }, { args: ['--changed'] }, { env: { PRIVATE_SECRET: 'changed' } },
    { commandOverride: fixturePath("private/other") }, { injectAgentMuxGuide: false }, { cols: 120 }, { rows: 60 }, { launchOptions: { approval: 'changed' } }]) {
    await expect(f.client.createAgentWithDelivery({ ...f.create, ...changed })).rejects.toMatchObject({ code: 'AGENT_FORK_OPERATION_CONFLICT' })
  }
  expect((await f.client.createAgentWithDelivery({ ...f.create, env: Object.fromEntries(Object.entries(f.create.env!).reverse()) })).session.run).toEqual(result.session.run)
  const authored = { ...f.create, agentSessionId: 'authored-fork', createOperationId: 'authored-operation', initialMessage: { callerAgentSessionId: f.source.agentSessionId, capability: f.capability, threadId: 'private-thread' } }
  await f.client.createAgentWithDelivery(authored)
  await expect(f.client.createAgentWithDelivery({ ...authored, initialMessage: { ...authored.initialMessage, capability: 'invalid' } })).rejects.toBeDefined()
  await expect(f.client.createAgentWithDelivery({ ...authored, initialMessage: { ...authored.initialMessage, threadId: 'different-thread' } })).rejects.toMatchObject({ code: 'AGENT_FORK_OPERATION_CONFLICT' })
  expect(f.start).toHaveBeenCalledTimes(2); expect(f.input).not.toHaveBeenCalled()
})

it('retains a lost start ACK for exact reconciliation and refuses a changed intent without another start', async () => {
  const f = await fixture(), start = f.start.getMockImplementation()!
  f.start.mockImplementationOnce(async (...args) => { await start(...args); throw new Error('private start ACK lost') })
  await expect(f.client.createAgentWithDelivery(f.create)).rejects.toMatchObject({ code: 'AGENT_CREATION_UNCONFIRMED', creationFailure: { disposition: 'unknown' } })
  expect(f.close).not.toHaveBeenCalled(); expect(f.start).toHaveBeenCalledOnce()
  await expect(f.client.createAgentWithDelivery({ ...f.create, prompt: 'changed' })).rejects.toMatchObject({ code: 'AGENT_FORK_OPERATION_CONFLICT' })
  const recovered = await f.client.createAgentWithDelivery(f.create)
  expect(recovered.session.run).toEqual({ runId: 'fork-run' }); expect(recovered.creation.agentMuxContext).toBe('unknown')
  expect(f.start).toHaveBeenCalledOnce(); expect(f.input).not.toHaveBeenCalled()
})

it('does not start when preparation fails, and retains the original reservation when no unique started Run can be confirmed', async () => {
  const f = await fixture()
  const prepare = vi.spyOn(f.store, 'prepareCreate').mockRejectedValue(new Error('private preparation disk failed'))
  await expect(f.client.createAgentWithDelivery(f.create)).rejects.toThrow('private preparation disk failed')
  expect(prepare).toHaveBeenCalledOnce()
  expect(f.start).not.toHaveBeenCalled()
  const unknown = await fixture()
  unknown.start.mockRejectedValue(new Error('private start outcome unknown'))
  await expect(unknown.client.createAgentWithDelivery(unknown.create)).rejects.toMatchObject({ code: 'AGENT_CREATION_UNCONFIRMED' })
  await expect(unknown.client.createAgentWithDelivery(unknown.create)).rejects.toMatchObject({ code: 'AGENT_CREATION_UNCONFIRMED' })
  expect(unknown.start).toHaveBeenCalledOnce(); expect(unknown.stop).not.toHaveBeenCalled()
  const seed = (await unknown.store.loadCreationCorrelation('fork-session'))?.preparedCreation
  expect(seed).toBeDefined()
  expect(seed).not.toHaveProperty('run')
})

it('recovers the prepared creation in an independent Core process without starting, stopping or inputting to the retained real Run', async () => {
  const f = await fixture()
  vi.spyOn(f.store, 'commitLifecycle').mockRejectedValue(new Error('private first owner cannot save Session'))
  const partial = await f.client.createAgentWithDelivery(f.create)
  await f.client.dispose()
  const modulePath = join(f.root, 'recover.mjs'), entryPath = join(f.root, 'run-recovery.mjs'), core = resolve('packages/core/src')
  await build({ stdin: { contents: `import assert from 'node:assert/strict';import {AgentMuxClient} from ${JSON.stringify(join(core, 'client.ts'))};import {AgentMuxFileAgentSessionStore} from ${JSON.stringify(join(core, 'agent-session-store.ts'))};
const client=new AgentMuxClient({store:new AgentMuxFileAgentSessionStore(process.argv[2])});
const {runs,runtime,retained}=JSON.parse(process.argv[3]);
await client.registry.load('local');client.connected=true;
client.kernel.list=async()=>runs;client.kernel.status=async id=>runs.find(r=>r.runId===id);client.kernel.isConnected=()=>true;
client.kernel.creationRuntimeIdentity=()=>runtime;
client.kernel.inspectPreparedStart=async (launch,operationId,runId,expected)=>{
  assert.deepEqual(expected,runtime);
  const dispatch=new Map(retained).get(operationId);
  if(!dispatch)return null;
  assert.deepEqual(launch,dispatch.launch);
  if(runId)assert.equal(dispatch.run.runId,runId);
  return dispatch.run;
};
client.kernel.start=client.kernel.startPrepared=async()=>{throw Error('restart must not start')};client.kernel.stop=async()=>{throw Error('restart must not stop')};client.kernel.input=async()=>{throw Error('restart must not input')};
client.hookServer.isRunning=()=>true;client.hookServer.createBinding=(sid,provider,bindingId,token)=>({bindingId,endpoint:{url:'http://127.0.0.1:0',token},bindRun:async()=>{},close:async()=>{}});
await client.recoverStaleLifecycles();console.log(JSON.stringify({pid:process.pid,sessions:await client.readAgentSessions()}));await client.dispose();`, resolveDir: core, loader: 'ts' },
    outfile: modulePath, bundle: true, platform: 'node', format: 'esm', packages: 'external' })
  // Resolve the repository's existing dependencies without installing or writing shared dist.
  const { symlink } = await import('node:fs/promises'); await symlink(resolve('packages/core/node_modules'), join(f.root, 'node_modules'))
  await writeFile(entryPath, "import './recover.mjs'\n")
  const observation = { runs: f.runs, runtime: f.runtime, retained: [...f.retained] }
  const child = spawn(process.execPath, [entryPath, join(f.root, 'sessions.json'), JSON.stringify(observation)], { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = '', error = ''; child.stdout!.on('data', bytes => output += bytes); child.stderr!.on('data', bytes => error += bytes)
  expect((await once(child, 'exit'))[0], error).toBe(0)
  const restored = JSON.parse(output), session = restored.sessions.find((session: AgentMuxStoredAgentSession) => session.agentSessionId === 'fork-session')
  expect(restored.pid).not.toBe(process.pid); expect(session.run).toEqual(partial.session.run)
  expect(session.creation).toMatchObject({ intentDigest: partial.creation.intentDigest, agentMuxContext: 'unknown' })
  expect(session.creation.persistence).toBeUndefined(); expect(session.forkedFrom).toEqual(f.create.forkSource)
  expect(f.start).toHaveBeenCalledOnce(); expect(f.stop).not.toHaveBeenCalled(); expect(f.input).not.toHaveBeenCalled()
})

it.each(['claude', 'codex'] as const)('pins %s native fork to the original enabled account and refuses changed overrides', async providerId => {
  const f = await fixture(providerId, true, true)
  const other = { id: 'other', label: 'Other', env: { PRIVATE_SECRET: 'wrong' } }
  const parent = { id: 'parent', label: 'Parent', env: { PRIVATE_SECRET: 'original' } }
  const executorRotation = { strategy: 'priority' as const, fallback: true, profiles: [other, parent] }
  for (const profile of [{ ...parent, disabled: true as const }, { ...parent, env: other.env }]) {
    await expect(f.client.createAgentWithDelivery({ ...f.create, executorRotation: { ...executorRotation, profiles: [other, profile] } }))
      .rejects.toMatchObject({ code: 'EXECUTOR_REVISION_CONFLICT' })
  }
  expect(f.start).not.toHaveBeenCalled()
  const result = await f.client.createAgentWithDelivery({ ...f.create, executorRotation })
  expect(f.start).toHaveBeenCalledOnce()
  expect(f.start.mock.calls[0]![0].env.PRIVATE_SECRET).toBe('original')
  expect(result.creation.executorProfile).toMatchObject({ id: 'parent', attempted: ['parent'] })
  expect(JSON.stringify(result)).not.toContain('PRIVATE_SECRET')
}, 60_000)

it('does not use the replacement Host registry as a private source for a pre-rotation native fork', async () => {
  const f = await fixture('claude', true, 'legacy-host')
  let revision = 'c'.repeat(64)
  const readConfiguration = vi.fn(async () => ({ descriptor: { configRevision: revision },
    config: { providerId: 'claude', command: 'replacement', args: [], env: {} } }))
  f.inner.hostExecutorOwner = { readConfiguration }
  await expect(f.client.createAgentWithDelivery({ ...f.create, args: [], env: {}, commandOverride: 'replacement' }))
    .rejects.toMatchObject({ code: 'EXECUTOR_REVISION_CONFLICT' })
  await expect(f.client.createAgentWithDelivery({ ...f.create, args: [], env: {}, commandOverride: 'replacement',
    executorRotation: { strategy: 'priority', fallback: true, profiles: [{ id: 'new', label: 'New' }] } }))
    .rejects.toMatchObject({ code: 'EXECUTOR_REVISION_CONFLICT' })
  expect(f.start).not.toHaveBeenCalled()
  revision = 'b'.repeat(64)
  await expect(f.client.createAgentWithDelivery(f.create)).rejects.toMatchObject({ code: 'EXECUTOR_REVISION_CONFLICT' })
  await f.client.createAgentWithDelivery({ ...f.create, args: [], env: {}, commandOverride: 'replacement' })
  expect(f.start).toHaveBeenCalledOnce()
}, 60_000)

it('checks private legacy SDK options before a single-configuration fork', async () => {
  const f = await fixture('claude', true, 'legacy-sdk')
  await expect(f.client.createAgentWithDelivery(f.create)).rejects.toMatchObject({ code: 'EXECUTOR_REVISION_CONFLICT' })
  expect(f.start).not.toHaveBeenCalled()
  await f.client.createAgentWithDelivery({ ...f.create, env: { ...f.create.env, PRIVATE_SECRET: 'original' } })
  expect(f.start).toHaveBeenCalledOnce()
}, 60_000)
