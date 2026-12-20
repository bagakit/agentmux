import { afterAll, expect, it, vi, type TestContext } from 'vitest'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore, AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import type { AgentSessionTierInput, AgentSessionTierResult } from '../src/agent-session-record.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { AgentMuxRpcService, type AgentMuxRpcCoreClient } from '../src/public-rpc-service.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import { parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { forwardAgentMuxRpcStdio } from '../src/agentmux-rpc-stdio.js'
import { AgentMuxRpcLines, rpcEncode } from '../src/public-rpc-wire.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import { issueAgentCapability, hashAgentCapability } from '../src/agent-capability.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'
import { capturedStorageRecords, capturedStorageSession, mixedToolOutput } from './helpers/captured-history-fixture.js'

const home = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs'), { tmpdir } = await import('node:os'), { join } = await import('node:path')
  const root = mkdtempSync(join(tmpdir(), 'amx-tier-home-'))
  for (const key of Object.keys(process.env)) if (/^(AGENTMUX_|CTXMUX_)/u.test(key)) vi.stubEnv(key, undefined)
  vi.stubEnv('HOME', root)
  vi.stubEnv('AGENTMUX_RUNTIME_DIRECTORY', root)
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'state'))
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(root, 'messages.ndjson'))
  return root
})
afterAll(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }) })

const method = 'agent.history.record.tier'
const target = { hostId: 'local', agentSessionId: 'tier-original' }
const local = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } } as const
const denied = { code: 'CONTROL_PERMISSION_DENIED' }
const argv = (input: AgentSessionTierInput) => ['agent', 'history', 'record', 'tier', '--host', input.hostId, '--session', input.agentSessionId,
  '--retired-at', String(input.expectedRetiredAt), '--retirement-revision', input.expectedRetirementRevision, '--tier', input.tier,
  ...(input.afterSequence === undefined ? [] : ['--after-sequence', String(input.afterSequence)])]

it('discovers tier, preserves the exact continuation and rejects invalid or cross-retirement replies', async () => {
  const input: AgentSessionTierInput = { ...target, expectedRetiredAt: 17, expectedRetirementRevision: 'b'.repeat(64), tier: 'cold', afterSequence: 7 }
  expect(agentMuxCommandHelp('agent.history.record')).toContain('amux agent history record tier')
  expect(agentMuxCommandHelp(method)).toContain('--tier cold|inline [--after-sequence N]')
  expect(await parseAgentMuxCliInvocation(argv(input))).toMatchObject({ command: { method }, params: input })
  for (const bad of [{ hostId: 'remote' }, { agentSessionId: 'self' }, { expectedRetiredAt: -1 }, { expectedRetirementRevision: 'old' },
    { tier: 'inline' as const }, { afterSequence: 2.5 }, { afterSequence: Number.MAX_SAFE_INTEGER + 1 }])
    await expect(parseAgentMuxCliInvocation(argv({ ...input, ...bad }))).rejects.toThrow()
  const valid: AgentSessionTierResult = { ...target, retiredAt: 17, retirementRevision: input.expectedRetirementRevision, tier: 'cold',
    frames: 0, nextSequence: 12, frameBytes: 0, locatorBytes: 0, segmentBytes: 0, reusableBytes: 0, allocatedBytes: 0 }
  expect(parseRpcNativeResult(method, valid, input)).toEqual(valid)
  for (const bad of [{ hostId: 'other' }, { agentSessionId: 'other' }, { retiredAt: 18 }, { retirementRevision: 'f'.repeat(64) },
    { tier: 'inline' }, { nextSequence: 7 }, { nextSequence: undefined }, { frames: -1 }, { segmentBytes: 4.5 }, { path: 'private' }])
    expect(() => parseRpcNativeResult(method, { ...valid, ...bad }, input)).toThrowError(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  expect(() => parseRpcNativeResult(method, { ...valid, tier: 'inline' }, { ...target, expectedRetiredAt: 17,
    expectedRetirementRevision: valid.retirementRevision, tier: 'inline' })).toThrow()
})

async function fixture({ onTestFinished }: TestContext, toolCount = 0) {
  const root = await mkdtemp(join(tmpdir(), 'amx-tier-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
  const session = capturedStorageSession(root, target.agentSessionId)
  await store.compareAndSwap(null, session)
  const output = mixedToolOutput('shared tool text', 205)
  for (const item of capturedStorageRecords(toolCount, 0, session.agentSessionId)) if (item.kind === 'tool_call')
    await store.applyTimelineMutation({ type: 'append', agentSessionId: session.agentSessionId, item: { ...item, status: 'complete', toolOutput: output } })
  const stop = { kind: 'stop' as const, reservationId: 'closed', ownerId: 'tier-test', ownerPid: process.pid,
    agentSessionId: session.agentSessionId, expectedRun: session.run, operationId: 'closed', expiresAt: Date.now() + 60000,
    stopOperation: { daemonInstance: 'private', operationKey: 'closed', runId: session.run.runId } }
  await store.reserveLifecycle(stop)
  await store.commitLifecycle(stop, null)
  const client = new AgentMuxClient({ store })
  onTestFinished(() => client.dispose())
  const connect = vi.spyOn(client, 'connectRuntime').mockRejectedValue(new Error('Storage must not operate the Runtime'))
  const fence = { runtimeId: 'tier-owner', ownerInstanceId: 'tier-instance' }
  const owner = new AgentMuxHostedRuntimeService(client, store.path,
    () => ({ ...fence, protocolVersion: 2, processId: process.pid, ctxmux: null, availability: 'connected' }))
  onTestFinished(() => owner.dispose())
  const server = new AgentMuxControlServer({ coreClients: () => [{ hostId: 'local', client }], hostedRuntime: () => owner,
    http: { host: '127.0.0.1', port: 0, token: 'private-tier-control' } }, join(root, 'tier.sock'))
  onTestFinished(() => server.stop())
  await server.start()
  const endpoint = { transport: 'unix' as const, path: server.path }
  const rpc = await connectAgentMuxRpc({ endpoint })
  onTestFinished(() => rpc.dispose())
  const observed = await rpc.call('agent.history.record.inspect', target)
  if (observed.state !== 'retired' || observed.pendingLifecycle) throw new Error('Expected an exact closed fixture')
  const input: AgentSessionTierInput = { ...target, expectedRetiredAt: observed.retiredAt, expectedRetirementRevision: observed.retirementRevision, tier: 'cold' }
  return { root, store, client, owner, server, connect, endpoint, rpc, input, fence }
}

it('source CLI moves the requested suffix and the Unix Hosted SDK returns it inline while preserving the original history', async t => {
  const f = await fixture(t, 16)
  const history = () => f.rpc.call('agent.history', { ...target, source: 'captured', limit: 1 })
  const last = await history()
  expect(last.items).toHaveLength(1)
  const posted = await runSourceObjectCli(['--endpoint', 'unix:' + f.server.path, ...argv({ ...f.input, afterSequence: 2 })],
    objectCliEnvironment(f.root, { HOME: f.root }))
  expect(posted.code, posted.stderr).toBe(0)
  const reply = JSON.parse(posted.stdout)
  expect(reply).toMatchObject({ ok: true, operation: method, result: { ...target, tier: 'cold', retiredAt: f.input.expectedRetiredAt,
    retirementRevision: f.input.expectedRetirementRevision, frames: 14, nextSequence: null } })
  expect(reply.result.reusableBytes).toBeGreaterThan(reply.result.allocatedBytes)
  expect(await readdir(f.store.path + '.cold')).toHaveLength(1)
  expect((await history()).items).toEqual(last.items)
  const sdk = await connectHostedAgentMux({ rpc: f.rpc, connectOnDemand: true })
  t.onTestFinished(() => sdk.dispose())
  const original = { ...f.input, tier: 'inline' as const }
  const pending = sdk.tierAgentSessionRecord(original, { signal: new AbortController().signal })
  original.agentSessionId = 'other'
  expect(await pending).toMatchObject({ ...target, tier: 'inline', frames: 14, nextSequence: null })
  expect(await readdir(f.store.path + '.cold')).toEqual([])
  expect((await history()).items).toEqual(last.items)
  expect((await f.rpc.call(method, { ...f.input, tier: 'inline' })).frames).toBe(0)
  expect(f.connect).not.toHaveBeenCalled()
})

it('requires current local user, single owner and exact retirement across public, Hosted and forwarded requests', async t => {
  const f = await fixture(t)
  const write = vi.spyOn(f.store, 'tierRecord')
  const capability = issueAgentCapability()
  const managed = { ...capturedStorageSession(f.root, 'managed'), capabilityHash: hashAgentCapability(capability) }
  await f.store.compareAndSwap(null, managed)
  const credentials = { agentSessionId: managed.agentSessionId, capability }
  await expect(f.rpc.call(method, f.input, { credentials })).rejects.toMatchObject(denied)
  const http = await connectAgentMuxRpc({ endpoint: { transport: 'http', url: 'http://127.0.0.1:' + f.server.httpAddress!.port, token: 'private-tier-control' } })
  t.onTestFinished(() => http.dispose())
  const invoke = { consumerId: 'tier-consumer', fence: f.fence, invocation: { method: 'tierAgentSessionRecord' as const, args: [f.input] as [AgentSessionTierInput] } }
  await expect(http.call(method, f.input)).rejects.toMatchObject(denied)
  await expect(http.call('runtime.invoke', invoke)).rejects.toMatchObject(denied)
  await expect(f.rpc.call('runtime.invoke', invoke, { credentials })).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
  const route = { hostId: 'local', client: f.client }
  let routes: AgentMuxRpcCoreClient[] = [route]
  const service = new AgentMuxRpcService({ coreClients: () => routes })
  t.onTestFinished(() => service.dispose())
  const revoked = { ...local, assertCurrent: () => { throw new Error('revoked') } }
  await expect(service.call(method, f.input, revoked)).rejects.toThrow('revoked')
  await expect(f.owner.call('runtime.invoke', invoke, revoked)).rejects.toThrow('revoked')
  for (const context of [{}, { ...local, principal: { kind: 'device' as const, id: 'test' } }, { ...local, principal: { kind: 'user' as const, id: 'foreign' } }]) {
    await expect(service.call(method, f.input, context)).rejects.toMatchObject(denied)
    await expect(f.owner.call('runtime.invoke', invoke, context)).rejects.toMatchObject(denied)
  }
  for (const invalid of [{ operationId: 'other' }, { afterSequence: -1 }, { tier: 'inline', afterSequence: 0 }, { hostId: 'remote' }])
    await expect(service.call(method, { ...f.input, ...invalid } as AgentSessionTierInput, local)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  routes = [route, route]
  await expect(service.call(method, f.input, local)).rejects.toMatchObject({ code: 'RUNTIME_UNAVAILABLE' })
  const forwardRpc = vi.fn(async () => { throw new Error('must not forward') })
  routes = [{ ...route, client: Object.assign(Object.create(f.client) as AgentMuxClient, { forwardRpc }) }]
  await expect(service.call(method, f.input, local)).rejects.toMatchObject({ code: 'RUNTIME_UNAVAILABLE' })
  expect(forwardRpc).not.toHaveBeenCalled()
  const input = new PassThrough(), output = new PassThrough(), abort = new AbortController()
  const frames = new AgentMuxRpcLines(), responses: unknown[] = []
  output.on('data', chunk => frames.accept(chunk, value => { responses.push(value) }))
  const bridge = forwardAgentMuxRpcStdio({ endpoint: f.endpoint, input, output, signal: abort.signal })
  try {
    const send = (id: string, method: string, params: unknown) => input.write(rpcEncode({ jsonrpc: '2.0', id, method, params }))
    send('public', method, f.input)
    send('sdk', 'runtime.invoke', invoke)
    send('encoded', 'runtime.invoke', { ...invoke, invocation: { $agentmuxValue: 'record', entries: Object.entries(invoke.invocation) } })
    send('inspect', 'agent.history.record.inspect', target)
    await vi.waitFor(() => expect(responses).toHaveLength(4))
    expect(responses).toMatchObject([{ id: 'public', error: { data: denied } }, { id: 'sdk', error: { data: denied } },
      { id: 'encoded', error: { data: denied } }, { id: 'inspect', result: { ...target, state: 'retired' } }])
  } finally { abort.abort(); await bridge; input.destroy(); output.destroy() }
  expect(write).not.toHaveBeenCalled()
  for (const wrong of [{ expectedRetiredAt: f.input.expectedRetiredAt + 1 }, { expectedRetirementRevision: 'a'.repeat(64) }, { agentSessionId: managed.agentSessionId }])
    await expect(f.rpc.call(method, { ...f.input, ...wrong })).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  expect(await f.store.readMetadata(managed.agentSessionId)).toMatchObject(managed)
  expect(await readdir(f.root)).not.toContain('sessions.sqlite.cold')
  expect(f.connect).not.toHaveBeenCalled()
  const memory = new AgentMuxClient({ store: new AgentMuxMemoryAgentSessionStore() })
  t.onTestFinished(() => memory.dispose())
  await expect(memory.tierAgentSessionRecord(f.input)).rejects.toMatchObject({ code: 'HOST_CAPABILITY_UNAVAILABLE' })
})
