import { fixtureEpoch as reshapeFixtureEpoch } from './helpers/fixture-values.js'
import { fixtureIso as _tail_fixtureIso } from '../../../test/fixture-values.mjs'
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { appendFile, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js';
import type { AgentMuxAgentCreateInput } from "../src/client-contract.js";
import { AgentProviderRegistry } from '../src/agent-provider.js'
import { AgentMuxFileAgentSessionStore, loadAgentSessions } from '../src/agent-session-store.js'
import { AgentMuxError } from '../src/errors.js'
import { NativeJsonlHistoryReader } from '../src/native-jsonl-history-reader.js'
import { claudeManagedPlugin } from '../src/providers/claude.js'
import { withCodexLaunchHooks } from '../src/providers/codex-hook-services.js'
import type { AgentMuxStoredAgentSession, AgentNativeResumeSource } from '../src/types.js'
import type { CtxmuxAdapterRun, CtxmuxRunAdapter } from '../src/ctxmux-run-adapter.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

async function fixture(providerId: 'codex' | 'claude' = 'codex') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-native-catalog-'))), workspace = join(root, 'workspace')
  for (const key of Object.keys(process.env)) if (/^(AGENTMUX_|CTXMUX_)/u.test(key)) vi.stubEnv(key, undefined)
  const runtimeDirectory = join(root, 'runtime'), stateDirectory = join(root, 'state')
  await mkdir(runtimeDirectory); await mkdir(stateDirectory)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', runtimeDirectory)
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', stateDirectory)
  const registered = new AgentProviderRegistry().get(providerId), home = join(root, 'native-home')
  if (!registered.listNativeSessions) throw new Error('The native catalog fixture needs a Provider with persisted sessions')
  const provider = { ...registered, listNativeSessions: registered.listNativeSessions }
  const env = providerId === 'codex' ? { CODEX_HOME: home } : { CLAUDE_CONFIG_DIR: home }
  const file = providerId === 'codex' ? join(home, 'sessions', ..._tail_fixtureIso(0).slice(0, 10).split('-'), 'rollout-private-native.jsonl')
    : join(home, 'projects', '-private-workspace', 'private-native.jsonl')
  await mkdir(dirname(file), { recursive: true }); await mkdir(workspace)
  const record = providerId === 'codex' ? { type: 'session_meta', timestamp: _tail_fixtureIso(3_600_000), payload: {
    id: 'private-native', cwd: workspace, source: 'cli', timestamp: _tail_fixtureIso(3_600_000) } }
    : { type: 'user', sessionId: 'private-native', cwd: workspace, isSidechain: false, timestamp: _tail_fixtureIso(3_600_000), uuid: 'original-user', message: { role: 'user', content: 'original-private-history-marker' } }
  await writeFile(file, JSON.stringify(record) + '\n')
  if (providerId === 'codex') await writeFile(join(home, 'session_index.jsonl'), JSON.stringify({ id: 'private-native', thread_name: 'Actual original title' }) + '\n')
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.jsonl'))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.json')), client = new AgentMuxClient({ store, providers: [provider] }), inner = client as any
  await inner.registry.load('local'); inner.connected = true
  const kernel = inner.kernel as CtxmuxRunAdapter, runs: CtxmuxAdapterRun[] = []
  vi.spyOn(kernel, 'isConnected').mockReturnValue(true)
  const runtime = { runtimeId: 'catalog-runtime', instanceId: 'private', protocolVersion: 18, buildIdentity: 'private' }
  vi.spyOn(kernel, 'identity').mockReturnValue({ daemonInstanceId: runtime.instanceId, protocolVersion: runtime.protocolVersion, buildIdentity: runtime.buildIdentity })
  vi.spyOn(kernel, 'creationRuntimeIdentity').mockReturnValue(runtime)
  vi.spyOn(kernel, 'list').mockImplementation(async () => runs)
  vi.spyOn(kernel, 'status').mockImplementation(async id => runs.find(run => run.runId === id)!)
  // The simulated Runtime retains the exact frozen request independently of the Core Store.
  const retained = new Map<string, { digest: string; run: CtxmuxAdapterRun }>()
  const digest = (request: Parameters<CtxmuxRunAdapter['startPrepared']>[0]) => createHash('sha256').update(JSON.stringify(request)).digest('hex')
  vi.spyOn(kernel, 'start').mockRejectedValue(new Error('Native resume requires a prepared Start'))
  const start = vi.spyOn(kernel, 'startPrepared').mockImplementation(async (launch, operationId, expected) => {
    expect(expected).toEqual(runtime)
    expect(launch.env.AGENTMUX_LIFECYCLE_OPERATION_ID).toBe(operationId)
    const run: CtxmuxAdapterRun = { runId: `private-run-${runs.length}`, lifecycleOperationId: operationId, program: launch.program,
      args: [...launch.args], workspacePath: launch.cwd, pid: process.pid, state: { type: 'running' }, cols: 80, rows: 24,
      latestOutputBytes: 0, firstAvailableByte: 0, acceptedInputBytes: 0, nativeService: null }
    retained.set(operationId, { digest: digest(launch), run })
    runs.push(run); return run
  })
  vi.spyOn(kernel, 'inspectPreparedStart').mockImplementation(async (launch, operationId, runId, expected) => {
    expect(expected).toEqual(runtime)
    const dispatch = retained.get(operationId)
    if (!dispatch) return null
    expect(digest(launch)).toBe(dispatch.digest)
    if (runId) expect(dispatch.run.runId).toBe(runId)
    return dispatch.run
  })
  const stop = vi.spyOn(kernel, 'stop').mockImplementation(async () => { throw new Error('Healthy native resume must not be stopped') })
  const input = vi.spyOn(kernel, 'input').mockImplementation(async () => { throw new Error('A no-prompt native resume must not receive input') })
  inner.hookServer.isRunning = () => true
  const close = vi.fn(async () => {}), bind = vi.fn(async () => {})
  inner.hookServer.createBinding = (_session: string, _provider: string, bindingId: string) => ({ bindingId, endpoint: { url: 'http://127.0.0.1:0', token: 't'.repeat(43) }, bindRun: bind, close })
  vi.spyOn(client as unknown as { probePreparedAgent: typeof client.probeAgent }, 'probePreparedAgent').mockResolvedValue({ providerId, executable: provider.executable, installed: true, capabilities: provider.catalog.capabilities })
  inner.ensureManagedHooks = async () => {}; inner.ensureTerminalHandshakeOrDegrade = async (session: AgentMuxStoredAgentSession) => session
  cleanups.push(async () => { await client.dispose(); expect(stop).not.toHaveBeenCalled(); await rm(root, { recursive: true, force: true }) })
  const catalog = await client.listNativeAgentSessions({ providerId, env }), source = catalog.sessions[0]!.source
  const create: AgentMuxAgentCreateInput = { createOperationId: 'original-native-resume-operation', providerId, executorId: 'private', workspacePath: workspace,
    nativeResumeSource: source, injectAgentMuxGuide: true, agentMuxNote: 'A generated note is not a request.', env, args: ['--private'] }
  return { root, home, workspace, provider, file, record, client, inner, store, kernel, runs, catalog, source, create, env, start, stop, input, close, bind, runtime, retained }
}

it.each(['codex', 'claude'] as const)('keeps %s catalog identity and notices while bounding original metadata scan IO', async providerId => {
  const f = await fixture(providerId), count = 400
  const records = Array.from({ length: count }, (_, index) => providerId === 'codex'
    ? { id: 'private-native', thread_name: `Recorded title ${index}` }
    : { type: 'progress', sessionId: 'private-native', uuid: `progress-${index}`, data: { type: 'hook_progress', elapsed: index } })
  const metadata = records.map(record => JSON.stringify(record)).join('\n') + '\n'
  const scanned = providerId === 'codex' ? join(f.home, 'session_index.jsonl') : f.file
  await writeFile(scanned, metadata + (providerId === 'claude' ? JSON.stringify(f.record) + '\n' : ''))
  const invalid = join(dirname(f.file), providerId === 'codex' ? 'rollout-invalid.jsonl' : 'invalid.jsonl')
  await writeFile(invalid, '{"type":"unknown"}\n')
  const open = NativeJsonlHistoryReader.open.bind(NativeJsonlHistoryReader), budgets: Array<{ bytesRead: number; startedAt: number }> = []
  vi.spyOn(NativeJsonlHistoryReader, 'open').mockImplementation(async (context, supplied) => {
    const budget = supplied ?? { bytesRead: 0, startedAt: Date.now() }
    if (context.transcriptPath === scanned) budgets.push(budget)
    return await open(context, budget)
  })
  const catalog = await f.client.listNativeAgentSessions({ providerId, env: f.env, workspacePath: f.workspace })
  expect(catalog.sessions.map(entry => entry.source)).toEqual([f.source])
  expect(catalog.sessions[0]!.title).toBe(providerId === 'codex' ? `Recorded title ${count - 1}` : undefined)
  expect(catalog.issues.map(issue => issue.code)).toEqual(['AGENT_NATIVE_SESSION_METADATA_INVALID'])
  expect(budgets).toHaveLength(1)
  const sourceBytes = Buffer.byteLength(metadata) + (providerId === 'claude' ? Buffer.byteLength(JSON.stringify(f.record) + '\n') : 0)
  expect(budgets[0]!.bytesRead).toBeLessThanOrEqual(sourceBytes * 2 + (count + 2) * 256)
  expect(f.start).not.toHaveBeenCalled(); expect(f.stop).not.toHaveBeenCalled(); expect(f.input).not.toHaveBeenCalled()
})

it.each(['codex', 'claude'] as const)('shares only simultaneous %s native scans and returns independent catalogs', async providerId => {
  const f = await fixture(providerId), read = vi.spyOn(NativeJsonlHistoryReader, 'open')
  const scan = vi.spyOn(f.provider, 'listNativeSessions')
  const results = await Promise.all(Array.from({ length: 4 }, (_, index) => f.client.listNativeAgentSessions({ providerId,
    workspacePath: f.workspace, env: index % 2 ? { PRIVATE_SOURCE: 'original', ...f.env } : { ...f.env, PRIVATE_SOURCE: 'original' } })))
  expect(results).toHaveLength(4)
  expect(scan).toHaveBeenCalledTimes(1)
  expect(read.mock.calls.filter(([context]) => context.transcriptPath === f.file)).toHaveLength(1)
  for (const result of results) expect(result.sessions.map(entry => entry.source)).toEqual([f.source])
  results[0]!.issues.push({ code: 'CALLER_LOCAL', message: 'A caller observation is not shared Provider state.' })
  results[0]!.sessions[0]!.title = 'Caller local title'
  results[0]!.capabilities.providerResume = false
  expect(results[1]!.issues).toEqual([])
  expect(results[1]!.sessions[0]!.title).toBe(f.catalog.sessions[0]!.title)
  expect(results[1]!.capabilities.providerResume).toBe(true)
  const next = await f.client.listNativeAgentSessions({ providerId, workspacePath: f.workspace, env: { ...f.env, PRIVATE_SOURCE: 'original' } })
  expect(scan).toHaveBeenCalledTimes(2)
  expect(read.mock.calls.filter(([context]) => context.transcriptPath === f.file)).toHaveLength(2)
  expect(next.sessions.map(entry => entry.source)).toEqual([f.source])
  expect(f.start).not.toHaveBeenCalled(); expect(f.input).not.toHaveBeenCalled()
})

it.each(['codex', 'claude'] as const)('keeps different %s source environments and directories separate', async providerId => {
  const f = await fixture(providerId), otherHome = join(f.root, 'other-native-home')
  const otherFile = f.file.replace(f.home, otherHome)
  await mkdir(dirname(otherFile), { recursive: true }); await writeFile(otherFile, JSON.stringify(f.record) + '\n')
  const otherEnv = providerId === 'codex' ? { CODEX_HOME: otherHome } : { CLAUDE_CONFIG_DIR: otherHome }
  const scan = vi.spyOn(f.provider, 'listNativeSessions')
  const [original, other, differentDirectory] = await Promise.all([
    f.client.listNativeAgentSessions({ providerId, env: f.env, workspacePath: f.workspace }),
    f.client.listNativeAgentSessions({ providerId, env: otherEnv, workspacePath: f.workspace }),
    f.client.listNativeAgentSessions({ providerId, env: f.env, workspacePath: join(f.workspace, 'another') })
  ])
  expect(scan).toHaveBeenCalledTimes(3)
  expect(original.sessions.map(entry => entry.source.nativeHandle.transcriptPath)).toEqual([f.file])
  expect(other.sessions.map(entry => entry.source.nativeHandle.transcriptPath)).toEqual([otherFile])
  expect(differentDirectory.sessions).toEqual([])
})

it('captures explicit source inputs without turning inherited environment into Provider overrides', async () => {
  const f = await fixture(), env = { ...f.env, PRIVATE_SOURCE: 'original' }, request = { providerId: 'codex', workspacePath: f.workspace, env }
  vi.stubEnv('PRIVATE_INHERITED_NATIVE_SOURCE', 'first')
  const scan = vi.spyOn(f.provider, 'listNativeSessions')
  const original = f.client.listNativeAgentSessions(request)
  env.PRIVATE_SOURCE = 'changed'; request.workspacePath = join(f.workspace, 'changed')
  vi.stubEnv('PRIVATE_INHERITED_NATIVE_SOURCE', 'second')
  const next = f.client.listNativeAgentSessions({ providerId: 'codex', workspacePath: f.workspace, env: { ...f.env, PRIVATE_SOURCE: 'original' } })
  const results = await Promise.all([original, next])
  expect(scan).toHaveBeenCalledTimes(2)
  expect(scan.mock.calls.map(([context]) => ({ env: context.env, workspacePath: context.workspacePath }))).toEqual([
    { env: { ...f.env, PRIVATE_SOURCE: 'original' }, workspacePath: f.workspace },
    { env: { ...f.env, PRIVATE_SOURCE: 'original' }, workspacePath: f.workspace }
  ])
  expect(results.map(result => result.sessions.map(entry => entry.source))).toEqual([[f.source], [f.source]])
})

it('projects each caller from its current managed identity after the shared Provider scan', async () => {
  const f = await fixture()
  await f.client.createAgentWithDelivery(f.create)
  const created = (await loadAgentSessions(f.store))[0]!
  const first = { ...created, agentSessionId: 'first-owned', executorId: 'first-executor', run: { runId: 'first-run' } }
  const second = { ...created, agentSessionId: 'second-owned', executorId: 'second-executor', run: { runId: 'second-run' } }
  vi.spyOn(f.store, 'loadMetadata').mockResolvedValueOnce([first]).mockResolvedValueOnce([second])
  const scan = vi.spyOn(f.provider, 'listNativeSessions')
  const results = await Promise.all([f.client.listNativeAgentSessions({ providerId: 'codex', env: f.env }),
    f.client.listNativeAgentSessions({ providerId: 'codex', env: f.env })])
  expect(scan).toHaveBeenCalledTimes(1)
  expect(results.map(result => result.sessions.map(entry => entry.managed))).toEqual([
    [{ agentSessionId: 'first-owned', executorId: 'first-executor', run: { runId: 'first-run' }, state: 'active' }],
    [{ agentSessionId: 'second-owned', executorId: 'second-executor', run: { runId: 'second-run' }, state: 'active' }]
  ])
})

it('does not merge another Core client or a replacement Provider into an original in-flight read', async () => {
  const f = await fixture(), originalScan = f.provider.listNativeSessions!
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const scan = vi.spyOn(f.provider, 'listNativeSessions').mockImplementation(async context => { await gate; return await originalScan(context) })
  const otherClient = new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(join(f.root, 'other-sessions.json')), providers: [f.provider] })
  cleanups.push(() => otherClient.dispose())
  const original = f.client.listNativeAgentSessions({ providerId: 'codex', env: f.env })
  const other = otherClient.listNativeAgentSessions({ providerId: 'codex', env: f.env })
  const replacementScan = vi.fn(async (context: Parameters<typeof originalScan>[0]) => ({ ...await originalScan(context),
    issues: [{ code: 'REPLACED_PROVIDER', message: 'This is the new Provider contribution.' }] }))
  f.client.providers.replace({ ...f.provider, listNativeSessions: replacementScan })
  const replacement = f.client.listNativeAgentSessions({ providerId: 'codex', env: f.env })
  release()
  const results = await Promise.all([original, other, replacement])
  expect(scan).toHaveBeenCalledTimes(2); expect(replacementScan).toHaveBeenCalledTimes(1)
  expect(results.map(result => result.sessions.map(entry => entry.source))).toEqual([[f.source], [f.source], [f.source]])
  expect(results.map(result => result.issues.map(issue => issue.code))).toEqual([[], [], ['REPLACED_PROVIDER']])
})

it.each(['reject', 'throw'] as const)('releases a failed shared scan (%s) so the next original-source read can recover', async failureKind => {
  const f = await fixture(), originalScan = f.provider.listNativeSessions!, failure = new Error('PRIVATE_NATIVE_READ_FAILED')
  const scan = vi.spyOn(f.provider, 'listNativeSessions').mockImplementationOnce(() => {
    if (failureKind === 'throw') throw failure
    return Promise.reject(failure)
  }).mockImplementation(originalScan)
  const results = await Promise.allSettled([f.client.listNativeAgentSessions({ providerId: 'codex', env: f.env }),
    f.client.listNativeAgentSessions({ providerId: 'codex', env: f.env })])
  expect(results).toEqual([{ status: 'rejected', reason: failure }, { status: 'rejected', reason: failure }])
  expect(scan).toHaveBeenCalledTimes(1)
  const recovered = await f.client.listNativeAgentSessions({ providerId: 'codex', env: f.env })
  expect(scan).toHaveBeenCalledTimes(2)
  expect(recovered.sessions.map(entry => entry.source)).toEqual([f.source])
  expect(f.start).not.toHaveBeenCalled(); expect(f.input).not.toHaveBeenCalled()
})

it.each(['codex', 'claude'] as const)('discovers persisted %s without Run control, filters exact cwd, and keeps valid candidates beside failed metadata', async providerId => {
  const f = await fixture(providerId)
  expect(f.catalog.sessions).toHaveLength(1); expect(f.catalog.sessions[0]!.source.nativeHandle).toEqual({ kind: 'provider', providerId, sessionId: 'private-native', transcriptPath: f.file })
  expect(f.catalog.sessions[0]!.source.workspacePath).toBe(f.workspace); expect(f.catalog.sessions[0]!.source.revision).toMatch(/^[a-f0-9]{64}$/u)
  expect(f.catalog.capabilities).toEqual(f.provider.catalog.capabilities); expect(f.catalog.sessions[0]!.createdAt).toBe(Date.parse(_tail_fixtureIso(3_600_000)))
  if (providerId === 'codex') expect(f.catalog.sessions[0]!.title).toBe('Actual original title')
  const bad = join(dirname(f.file), providerId === 'codex' ? 'rollout-bad.jsonl' : 'bad.jsonl')
  await writeFile(bad, '{bad}\n')
  const child = join(dirname(f.file), providerId === 'codex' ? 'rollout-child.jsonl' : 'child.jsonl')
  await writeFile(child, JSON.stringify(providerId === 'codex' ? { type: 'session_meta', payload: { id: 'child', cwd: f.workspace,
    source: { subagent: { thread_spawn: { parent_thread_id: 'private-native' } } } } }
    : { ...f.record, sessionId: 'child', isSidechain: true }) + '\n')
  const observed = await f.client.listNativeAgentSessions({ providerId, env: f.env })
  expect(observed.sessions.map(entry => entry.source.nativeHandle.sessionId)).toEqual(['private-native'])
  expect(observed.issues.length).toBeGreaterThan(0)
  expect((await f.client.listNativeAgentSessions({ providerId, env: f.env, workspacePath: join(f.workspace, 'different') })).sessions).toEqual([])
  expect(f.start).not.toHaveBeenCalled(); expect(f.input).not.toHaveBeenCalled()
})

it.each(['codex', 'claude'] as const)('uses exact %s native resume argv with no generated Prompt, preserves native identity and replays one durable creation', async providerId => {
  const f = await fixture(providerId), receipt = await f.client.createAgentWithDelivery(f.create)
  const { program, args } = f.kernel.originalInvocation(f.runs[0]!)
  expect(program).toBe(f.provider.executable)
  expect(args).toEqual(providerId === 'codex' ? [...withCodexLaunchHooks(['--private']).args, '--dangerously-bypass-hook-trust', 'resume', 'private-native']
    : ['--resume', 'private-native', '--private', '--plugin-dir', claudeManagedPlugin().directory])
  expect(receipt.session.nativeHandle).toEqual(f.source.nativeHandle); expect(receipt.creation.initialPrompt).toBe('not-requested')
  expect(receipt.creation.intentDigest).toMatch(/^[a-f0-9]{64}$/u)
  expect(await f.client.resolveAgentCreationSessionId(f.create.createOperationId!)).toBe(receipt.session.agentSessionId)
  const again = await f.client.createAgentWithDelivery(f.create)
  expect(again.session.agentSessionId).toBe(receipt.session.agentSessionId); expect(again.session.run).toEqual(receipt.session.run)
  expect(f.start).toHaveBeenCalledOnce(); expect(f.input).not.toHaveBeenCalled()
  expect((await loadAgentSessions(f.store))[0]!.nativeHandle).toEqual(f.source.nativeHandle)
  const managed = (await f.client.listNativeAgentSessions({ providerId, env: f.env })).sessions[0]!.managed
  expect(managed).toEqual({ agentSessionId: receipt.session.agentSessionId, executorId: 'private', run: receipt.session.run, state: 'active' })
  await expect(f.client.createAgent({ ...f.create, createOperationId: 'another-operation' })).rejects.toMatchObject({ code: 'AGENT_NATIVE_SESSION_ALREADY_MANAGED' })
  expect(f.start).toHaveBeenCalledOnce()
})

it.each(['codex', 'claude'] as const)('refuses forged/replaced %s native source while append retains the original lifetime', async providerId => {
  const f = await fixture(providerId)
  const assert = (source: AgentNativeResumeSource) => f.provider.assertNativeResumeSource!({ source, env: f.create.env!, workspacePath: f.workspace, signal: new AbortController().signal })
  await appendFile(f.file, JSON.stringify({ type: 'private-unrelated-record' }) + '\n'); await expect(assert(f.source)).resolves.toBeUndefined()
  for (const changed of [{ ...f.source, workspacePath: join(f.workspace, 'other') }, { ...f.source, nativeHandle: { ...f.source.nativeHandle, sessionId: 'wrong' } }]) {
    await expect(assert(changed)).rejects.toMatchObject({ code: 'AGENT_NATIVE_RESUME_SOURCE_CHANGED' })
  }
  const outside = join(f.root, providerId === 'codex' ? 'rollout-outside.jsonl' : 'private-native.jsonl'); await writeFile(outside, JSON.stringify(f.record) + '\n')
  await expect(assert({ ...f.source, nativeHandle: { ...f.source.nativeHandle, transcriptPath: outside } })).rejects.toMatchObject({ code: 'INVALID_AGENT_NATIVE_RESUME_SOURCE' })
  const replacement = f.file + '.replace'; await writeFile(replacement, JSON.stringify(f.record) + '\n'); await rename(replacement, f.file)
  await expect(f.client.createAgentWithDelivery(f.create)).rejects.toMatchObject({ code: 'AGENT_NATIVE_RESUME_SOURCE_CHANGED' })
  expect(f.start).not.toHaveBeenCalled(); expect(f.input).not.toHaveBeenCalled()
})

it('keeps lost start ACK and prepared nativeHandle, rejects changed intent, and reconciles one original Run', async () => {
  const f = await fixture(), start = f.start.getMockImplementation()!
  f.start.mockImplementationOnce(async (...args) => { await start(...args); throw new AgentMuxError('ACK lost', 'PRIVATE_START_ACK_UNKNOWN') })
  await expect(f.client.createAgentWithDelivery(f.create)).rejects.toMatchObject({
    code: 'AGENT_CREATION_UNCONFIRMED', creationFailure: { disposition: 'unknown', operationId: expect.any(String) }
  })
  const seed = (await f.store.loadCreationCorrelation(await f.client.resolveAgentCreationSessionId(f.create.createOperationId!)))!.preparedCreation!
  expect(seed.nativeHandle).toEqual(f.source.nativeHandle); expect(seed).not.toHaveProperty('run'); expect(f.close).not.toHaveBeenCalled()
  await expect(f.client.createAgentWithDelivery({ ...f.create, args: ['--changed'] })).rejects.toMatchObject({ code: 'AGENT_FORK_OPERATION_CONFLICT' })
  await expect(f.client.createAgentWithDelivery({ ...f.create, createOperationId: 'different-operation' })).rejects.toMatchObject({ code: 'AGENT_NATIVE_SESSION_ALREADY_MANAGED' })
  const recovered = await f.client.createAgentWithDelivery(f.create)
  expect(recovered.session.agentSessionId).toBe(seed.agentSessionId); expect(recovered.session.run).toEqual({ runId: 'private-run-0' })
  expect(recovered.session.nativeHandle).toEqual(f.source.nativeHandle); expect(f.start).toHaveBeenCalledOnce(); expect(f.input).not.toHaveBeenCalled()
})

it('preserves a real Run and original native source through a second Core process after commit ACK failure', async () => {
  const f = await fixture(), holder = spawn(process.execPath, ['-e', "console.log('ready'); setInterval(()=>{},1000)"], { stdio: ['ignore', 'pipe', 'pipe'] })
  await once(holder.stdout!, 'data')
  cleanups.push(async () => { if (holder.exitCode === null && holder.signalCode === null) { const exited = once(holder, 'exit'); holder.kill(); await exited } })
  const originalStart = f.start.getMockImplementation()!
  f.start.mockImplementation(async (...args) => { const run = await originalStart(...args); run.pid = holder.pid!; return run })
  vi.spyOn(f.store, 'commitLifecycle').mockRejectedValue(new Error('First Core persistence ACK unavailable'))
  const partial = await f.client.createAgentWithDelivery(f.create)
  expect(partial.creation.persistence).toBe('unconfirmed'); await f.client.dispose()
  const modulePath = join(f.root, 'recover.mjs'), core = resolve('packages/core/src')
  await build({ stdin: { contents: `import {AgentMuxClient} from ${JSON.stringify(join(core, 'client.ts'))}; import {AgentMuxFileAgentSessionStore} from ${JSON.stringify(join(core, 'agent-session-store.ts'))};
const client=new AgentMuxClient({store:new AgentMuxFileAgentSessionStore(${JSON.stringify(join(f.root, 'sessions.json'))})});
import {createHash} from 'node:crypto'; import {isDeepStrictEqual} from 'node:util';
const runtime=${JSON.stringify(f.runtime)}, retained=new Map(${JSON.stringify([...f.retained])}), runs=${JSON.stringify(f.runs)};
client.kernel.isConnected=()=>true;client.connected=true;
client.kernel.list=async()=>runs;client.kernel.status=async id=>runs.find(run=>run.runId===id);
client.kernel.identity=()=>({daemonInstanceId:runtime.instanceId,protocolVersion:runtime.protocolVersion,buildIdentity:runtime.buildIdentity});
client.kernel.creationRuntimeIdentity=()=>runtime;
let verified=false;
client.kernel.inspectPreparedStart=async(launch,operationId,runId,expected)=>{
  const dispatch=retained.get(operationId);
  if(!dispatch || !isDeepStrictEqual(expected,runtime) || (runId && runId!==dispatch.run.runId) ||
    createHash('sha256').update(JSON.stringify(launch)).digest('hex')!==dispatch.digest) throw Error('Unexpected prepared Start');
  verified=true;return dispatch.run;
};
for(const name of ['start','startPrepared','stop','input'])client.kernel[name]=async()=>{throw Error('Forbidden replay '+name)};
client.hookServer.isRunning=()=>true;client.hookServer.createBinding=(_session,_provider,bindingId)=>({bindingId,endpoint:{url:'http://127.0.0.1:0',token:'t'.repeat(43)},bindRun:async()=>{},close:async()=>{}});
await client.registry.load('local');const receipt=await client.createAgentWithDelivery(${JSON.stringify(f.create)});
if(!verified)throw Error('Recovery did not inspect the retained launch');
process.kill(${holder.pid},0);console.log(JSON.stringify(receipt));await client.dispose();`,
    resolveDir: core, sourcefile: 'native-resume-recovery.ts' },
    bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: modulePath })
  // External packages keep their own Node resolution, including native and CommonJS dependencies.
  await symlink(resolve('packages/core/node_modules'), join(f.root, 'node_modules'))
  const entry = join(f.root, 'run-recovery.mjs')
  await writeFile(entry, "import './recover.mjs'\n")
  const child = spawn(process.execPath, [entry], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''; child.stdout!.on('data', data => { stdout += data }); child.stderr!.on('data', data => { stderr += data })
  const [code] = await once(child, 'close'); expect({ code, stderr: stderr.replace(/\(node:\d+\) ExperimentalWarning.*\n|\(Use `node --trace-warnings.*\n/gu, '') }).toEqual({ code: 0, stderr: '' })
  const recovered = JSON.parse(stdout.trim())
  expect(recovered.session.agentSessionId).toBe(partial.session.agentSessionId); expect(recovered.session.run).toEqual(partial.session.run)
  expect(recovered.session.nativeHandle).toEqual(f.source.nativeHandle); expect(f.start).toHaveBeenCalledOnce(); expect(f.input).not.toHaveBeenCalled()
})

it.each(['codex', 'claude'] as const)('durably commits a no-args no-Prompt %s resume with its new Run composer readiness', async providerId => {
  const f = await fixture(providerId), receipt = await f.client.createAgentWithDelivery({ ...f.create, args: [] })
  expect(receipt.creation.persistence).toBeUndefined(); expect(receipt.creation.failure).toBeUndefined()
  expect(receipt.creation.initialPrompt).toBe('not-requested')
  if (f.provider.terminalHandshake) expect(receipt.session.terminalPromptReadiness).toMatchObject({ source: 'initial-composer', run: receipt.session.run, outputCursorBytes: 0 })
  else expect(receipt.session.terminalPromptReadiness).toBeUndefined()
  const persisted = (await loadAgentSessions(f.store))[0]!
  expect(persisted.nativeHandle).toEqual(f.source.nativeHandle)
  expect(persisted.terminalPromptReadiness).toEqual(receipt.session.terminalPromptReadiness)
  expect((await f.store.loadCreationCorrelation(receipt.session.agentSessionId))).toBeNull()
  expect(f.start).toHaveBeenCalledOnce(); expect(f.input).not.toHaveBeenCalled()
})

it.each(['changed', 'ambiguous'] as const)('keeps a witnessed active native source under its original Core owner (%s selection)', async state => {
  const f = await fixture()
  const original: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: 'original-core-owner', providerId: 'codex', executorId: 'private', hostId: 'local',
    workspacePath: f.workspace, run: { runId: 'original-core-run' }, retiredRuns: [], createdAt: reshapeFixtureEpoch(0, 0, 1), updatedAt: reshapeFixtureEpoch(0, 0, 2),
    hookBindingId: 'o'.repeat(43), hookToken: 't'.repeat(43),
    nativeHandle: { ...f.source.nativeHandle, sessionId: 'previous-native' },
    ...(state === 'changed' ? { observedNativeHandle: f.source.nativeHandle } : {}),
    nativeSourceObservation: { state, run: { runId: 'original-core-run' }, observedAt: reshapeFixtureEpoch(0, 0, 2),
      ...(state === 'changed' ? { reason: 'current-main-differs' } : { reason: 'frontend-selection-unconfirmed', candidates: [f.source.nativeHandle] }) } }
  await f.store.compareAndSwap(null, original)
  const catalog = await f.client.listNativeAgentSessions({ providerId: 'codex', env: f.env })
  expect(catalog.sessions).toHaveLength(1)
  expect(catalog.sessions[0]!.managed).toEqual({ agentSessionId: original.agentSessionId, executorId: 'private', run: original.run, state: 'active' })
  await expect(f.client.createAgentWithDelivery(f.create)).rejects.toMatchObject({ code: 'AGENT_NATIVE_SESSION_ALREADY_MANAGED' })
  expect(f.start).not.toHaveBeenCalled(); expect(f.stop).not.toHaveBeenCalled(); expect(f.input).not.toHaveBeenCalled()
  expect((await f.store.readMetadata(original.agentSessionId))!.nativeSourceObservation).toEqual(original.nativeSourceObservation)
})

it.each(['codex', 'claude'] as const)('does not assign %s native ownership based on a cross-profile ID match', async providerId => {
  const f = await fixture(providerId), otherHome = join(f.root, 'other-native-home')
  const otherPath = f.file.replace(f.home, otherHome)
  const otherEnv = providerId === 'codex' ? { CODEX_HOME: otherHome } : { CLAUDE_CONFIG_DIR: otherHome }
  await mkdir(dirname(otherPath), { recursive: true }); await writeFile(otherPath, JSON.stringify(f.record) + '\n')
  const original: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: 'original-core-owner', providerId, executorId: 'private', hostId: 'local',
    workspacePath: f.workspace, run: { runId: 'original-core-run' }, retiredRuns: [], createdAt: reshapeFixtureEpoch(0, 0, 1), updatedAt: reshapeFixtureEpoch(0, 0, 2),
    hookBindingId: 'o'.repeat(43), hookToken: 't'.repeat(43), nativeHandle: f.source.nativeHandle }
  await f.store.compareAndSwap(null, original)
  const existing = await f.client.listNativeAgentSessions({ providerId, env: f.env })
  const other = await f.client.listNativeAgentSessions({ providerId, env: otherEnv })
  expect(existing.sessions[0]!.managed?.agentSessionId).toBe(original.agentSessionId)
  expect(other.sessions[0]!.source.nativeHandle.transcriptPath).toBe(otherPath)
  expect(other.sessions[0]!.managed).toBeUndefined()
  expect(other.issues.map(issue => issue.code)).toContain('AGENT_NATIVE_SESSION_AMBIGUOUS')
  await expect(f.client.createAgentWithDelivery({ ...f.create, env: otherEnv, nativeResumeSource: other.sessions[0]!.source }))
    .rejects.toMatchObject({ code: 'AGENT_NATIVE_SESSION_AMBIGUOUS', controlFailure: { disposition: 'not_applied' } })
  expect(f.start).not.toHaveBeenCalled(); expect(f.stop).not.toHaveBeenCalled(); expect(f.input).not.toHaveBeenCalled()
})

it.each(['codex', 'claude'] as const)('discovers, previews and imports %s only from the verified enabled profile', async providerId => {
  const f = await fixture(providerId)
  const rootKey = providerId === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'
  const bad = { id: 'broken', label: 'Broken', env: { [rootKey]: f.file } }
  const other = { id: 'other', label: 'Other', env: { [rootKey]: join(f.root, 'another-home') } }
  const original = { id: 'original', label: 'Original', env: { [rootKey]: f.home } }
  const executorRotation = { strategy: 'priority' as const, fallback: true, profiles: [
    bad, other, original, { ...original, id: 'copy', env: { ...original.env, OTHER: '1' } }
  ] }
  const options = { env: other.env, executorRotation }
  const scan = vi.spyOn(f.provider, 'listNativeSessions')
  const catalog = await f.client.listNativeAgentSessions({ providerId, ...options })
  expect(scan.mock.calls.map(([context]) => context.env[rootKey])).toEqual([f.file, other.env[rootKey], f.home])
  expect(catalog.sessions.map(entry => entry.source)).toEqual([f.source])
  const page = await f.client.readNativeAgentHistory({ source: f.source, ...options })
  expect(page.source.nativeSessionId).toBe(f.source.nativeHandle.sessionId)
  await expect(f.client.readNativeAgentHistory({ source: f.source, env: other.env, executorRotation: {
    ...executorRotation, profiles: [other, { ...original, disabled: true }] } })).rejects.toMatchObject({ code: 'INVALID_AGENT_NATIVE_RESUME_SOURCE' })
  expect(f.start).not.toHaveBeenCalled()
  const result = await f.client.createAgentWithDelivery({ ...f.create, ...options })
  expect(result.creation.executorProfile).toMatchObject({ id: 'original', attempted: ['original'] })
  expect(f.start).toHaveBeenCalledOnce()
  expect(f.start.mock.calls[0]![0].env[rootKey]).toBe(f.home)
}, 60_000)
