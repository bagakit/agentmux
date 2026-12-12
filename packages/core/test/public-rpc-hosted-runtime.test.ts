import { fixtureEpoch as reshapeFixtureEpoch } from './helpers/fixture-values.js'
import { fixturePath } from './helpers/fixture-values.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { Socket } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxError } from '../src/errors.js'
import { loadAgentSessions } from '../src/agent-session-store.js'
import { AgentMuxControlServer as SourceServer, type AgentMuxControlServerOptions } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { encodeHostedValue, decodeHostedValue, AgentMuxHostedTransferReader } from '../src/hosted-value.js'
import type { AgentMuxHostedInvocation, AgentMuxRuntimeOwnerIdentity, AgentMuxHostedStreamValue } from '../src/hosted-client-contract.js'
import type { AgentMuxClientEvent, AgentProviderSessionHistoryObservationContext } from '../src/types.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { AgentMuxRpcDispatcher, AgentMuxRpcError, type AgentMuxRpcConnection, type AgentMuxRpcFrame } from '../src/public-rpc-wire.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import type { AgentInputSubmissionReceipt } from '../src/index.js'
import { DeviceAuthority } from '../src/device-access.js'

const AgentMuxControlServer: typeof SourceServer = process.env.AGENTMUX_TEST_RPC_SERVER_ENTRY
  ? (await import(/* @vite-ignore */ pathToFileURL(process.env.AGENTMUX_TEST_RPC_SERVER_ENTRY).href)).AgentMuxControlServer : SourceServer
const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); vi.restoreAllMocks() })
const catalog = { spaces: [], zones: [], tabs: [], regions: [], bindings: [], locations: [] }
function invocation<T extends AgentMuxHostedInvocation>(value: T): T {
  return encodeHostedValue(value) as T
}
async function hostedFixture(ids = ['source-agent', 'recipient-agent']) {
  const core = await rpcOwnerFixture(ids)
  cleanups.push(() => core.close())
  core.inner.kernel.identity = () => ({ buildIdentity: 'private-sdk-fixture', protocolVersion: 1, daemonInstanceId: 'original-sdk-owner' })
  const inputs: Array<{ runId: string; data: number[] }> = []
  core.inner.kernel.input = vi.fn(async (runId: string, input: { data: string | Uint8Array; expectedByte: number }) => {
    const data = typeof input.data === 'string' ? new TextEncoder().encode(input.data) : input.data
    inputs.push({ runId, data: [...data] })
    return { run: { ...core.run(runId), acceptedInputBytes: input.expectedByte + data.byteLength },
      appliedByteRange: { startByte: input.expectedByte, endByte: input.expectedByte + data.byteLength } }
  })
  core.inner.kernel.attach = vi.fn(async (runId: string) => ({ run: core.run(runId), gap: null, replay: [] }))
  core.inner.kernel.replay = vi.fn(async (runId: string) => ({ run: core.run(runId), gap: null, replay: [] }))
  const owner: AgentMuxRuntimeOwnerIdentity = { runtimeId: 'private-hosted-runtime', ownerInstanceId: 'private-hosted-epoch',
    protocolVersion: 2, processId: process.pid, ctxmux: core.client.runtimeIdentity(), availability: 'connected' }
  const fence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
  const hosted = new AgentMuxHostedRuntimeService(core.client, join(core.root, 'sessions.json'), () => owner)
  cleanups.push(() => hosted.dispose())
  const publisher = core.client as unknown as { publisher: { publish(event: AgentMuxClientEvent): void } }
  return { ...core, hosted, owner, fence, inputs, publish: (event: AgentMuxClientEvent) => publisher.publisher.publish(event) }
}
// The original authority disappears only after this exact prompt has made it into the real journal.
function deviceAuthorityLostAfterSave(submissionId: string, assertCurrent: () => Promise<void>) {
  let available = true
  const queue = DurableAgentMuxMessageQueue.prototype, save = queue.savePromptInput
  vi.spyOn(queue, 'savePromptInput').mockImplementation(async function (this: DurableAgentMuxMessageQueue, ...args) {
    const saved = await save.apply(this, args)
    const key = saved?.intent.key
    if (key?.kind === 'prompt' && key.submissionId === submissionId) available = false
    return saved
  })
  return async () => {
    if (!available) throw new AgentMuxError('Original device authority unavailable.', 'CONTROL_UNAVAILABLE')
    await assertCurrent()
  }
}
async function endpoint(options: AgentMuxControlServerOptions = {}) {
  const root = await mkdtemp(fixturePath("tmp/amx-host-join-")), path = join(root, 'owner.sock')
  const owner = new AgentMuxControlServer({ coreClients: () => [], execute: async () => ({ operation: 'space.ls', catalog }), ...options, socketPath: path })
  cleanups.push(async () => { await owner.stop(); await rm(root, { recursive: true, force: true }) })
  await owner.start()
  return { owner, path, url: () => `http://127.0.0.1:${owner.httpAddress!.port}/` }
}
it('an explicit wire fence binds an early Hosted identity call while an unfenced bootstrap can observe the new instance', async () => {
  const f = await hostedFixture(), h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted })
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path } }); cleanups.push(() => rpc.dispose())
  const initial = await rpc.call('runtime.owner.identity', {}, { runtimeFence: f.fence })
  expect(initial.owner.ownerInstanceId).toBe(f.fence.ownerInstanceId)
  f.owner.ownerInstanceId = 'replacement-hosted-instance'
  await expect(rpc.call('runtime.owner.identity', {}, { runtimeFence: f.fence })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })
  await expect(rpc.call('runtime.owner.identity', {}, { runtimeFence: { ...f.fence, runtimeId: 'another-runtime' } })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  const current = await rpc.call('runtime.owner.identity', { expectedRuntimeId: f.owner.runtimeId })
  expect(current.owner.ownerInstanceId).toBe(f.owner.ownerInstanceId)
  await expect(rpc.call('runtime.owner.identity', {}, { runtimeFence: { runtimeId: current.owner.runtimeId, ownerInstanceId: current.owner.ownerInstanceId } })).resolves.toEqual(current)
  await expect(rpc.call('runtime.owner.identity', {}, { credentials: f.credentials, runtimeFence: f.fence })).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
  expect(f.inner.kernel.stop).not.toHaveBeenCalled(); expect(f.inner.kernel.input).not.toHaveBeenCalled()
})
it('an explicit wire fence is checked before an early Hosted subscription even when its inner business fence is current', async () => {
  const f = await hostedFixture(), h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted })
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path } }); cleanups.push(() => rpc.dispose())
  const subscribe = vi.spyOn(f.hosted, 'subscribe'), handlers = { onInitial: vi.fn(), onEvent: vi.fn() }
  await expect(rpc.subscribe('runtime.events', { consumerId: 'original-consumer', fence: f.fence },
    { ...handlers, runtimeFence: { ...f.fence, ownerInstanceId: 'another-instance' } })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })
  expect(subscribe).not.toHaveBeenCalled()
  const reader = await rpc.subscribe('runtime.events', { consumerId: 'original-consumer', fence: f.fence }, { ...handlers, runtimeFence: f.fence })
  expect(subscribe).toHaveBeenCalledTimes(1); expect(handlers.onInitial).toHaveBeenCalledTimes(1)
  await reader.dispose()
  expect(f.inner.kernel.stop).not.toHaveBeenCalled(); expect(f.inner.kernel.input).not.toHaveBeenCalled()
})
describe('one public service borrowed by a long-lived Runtime Host', () => {
  it.each(['request', 'reply'] as const)('preserves direct submission and its receipt under local observation %s backpressure', async direction => {
    const f = await hostedFixture(['source-agent', 'recipient-agent', 'typing-agent'])
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted })
    const connections = vi.spyOn(Socket.prototype, 'connect')
    const sockets = () => connections.mock.contexts.filter((_, index) =>
      (connections.mock.calls[index]![0] as { path?: string })?.path === h.path) as Socket[]
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path } })
    cleanups.push(() => rpc.dispose())
    const client = await connectHostedAgentMux({ rpc })
    cleanups.push(() => client.dispose())
    expect(sockets()).toHaveLength(1)
    const observation = sockets()[0]!
    const hostRequests = vi.spyOn(f.hosted, 'call')
    if (direction === 'request') {
      // Legal JSON whitespace fills the real Unix writer. The observation
      // frame then leaves subsequent requests waiting for drain.
      observation.cork()
      observation.write(' '.repeat(observation.writableHighWaterMark))
    } else observation.pause()
    let held = true
    const peer = rpc.call('runtime.owner.identity', {}).then(() => { held = false })
    const pending: Promise<unknown>[] = [peer]
    const submit = vi.spyOn(f.client, 'submitAgentPrompt')
    const queue = new DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath())
    const send = (agentSessionId: string, prompt: string) => {
      const key = { kind: 'prompt' as const, agentSessionId, expectedRun: { runId: 'run-' + agentSessionId }, submissionId: 'operation-' + agentSessionId }
      const receipt = client.submitAgentPrompt({ agentSessionId, expectedRun: key.expectedRun, operationId: key.submissionId,
        prompt, execution: 'immediate', admissionIntent: { kind: 'manual-actor' }, authorHuman: true })
      const settled = vi.fn()
      void receipt.then(settled, settled)
      pending.push(receipt)
      return async () => {
        await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1))
        await expect(receipt).resolves.toMatchObject({ key, ref: { key }, persistence: 'confirmed' })
        expect(await queue.inspectInput({ key })).toMatchObject({ intent: { key, source: { kind: 'prompt', prompt } } })
      }
    }
    try {
      if (direction === 'request') await vi.waitFor(() => expect(observation.writableLength).toBeGreaterThan(observation.writableHighWaterMark))
      else await vi.waitFor(() => expect(hostRequests.mock.calls.some(([method]) => method === 'runtime.owner.identity')).toBe(true))
      const first = send('source-agent', 'First original')
      await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
      await first()
      expect(sockets()).toHaveLength(2)
      const prompts = sockets()[1]!
      prompts.cork()
      const second = send('recipient-agent', 'x'.repeat(prompts.writableHighWaterMark))
      try {
        await vi.waitFor(() => expect(prompts.writableNeedDrain).toBe(true))
        const keyboard = client.writeAgent({ agentSessionId: 'typing-agent', expectedRun: { runId: 'run-typing-agent' }, source: 'user', data: 'a' })
        pending.push(keyboard)
        await vi.waitFor(() => expect(f.rawInput).toHaveBeenCalledWith('run-typing-agent', 'a'))
        await expect(keyboard).resolves.toMatchObject({ runId: 'run-typing-agent' })
        expect(submit).toHaveBeenCalledTimes(1)
      } finally { prompts.uncork() }
      await second()
      expect(submit).toHaveBeenCalledTimes(2)
      expect(sockets()).toHaveLength(3)
      expect(held).toBe(true)
    } finally {
      if (direction === 'request') observation.uncork()
      else observation.resume()
      await Promise.allSettled(pending)
    }
    await peer
    expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  })
  it('confirms input to two original Runs while the local observation socket is held', async () => {
    const f = await hostedFixture(), h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted })
    const connections = vi.spyOn(Socket.prototype, 'connect')
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path } })
    cleanups.push(() => rpc.dispose())
    const client = await connectHostedAgentMux({ rpc })
    cleanups.push(() => client.dispose())
    const index = connections.mock.calls.findIndex(args => (args[0] as { path?: string })?.path === h.path)
    expect(index).toBeGreaterThanOrEqual(0)
    const observation = connections.mock.contexts[index] as Socket
    const hostRequests = vi.spyOn(f.hosted, 'call')
    observation.pause()
    let held = true
    const peer = client.connectRuntime().then(() => { held = false })
    const pending: Promise<unknown>[] = [peer]
    try {
      await vi.waitFor(() => expect(hostRequests.mock.calls.some(([method]) => method === 'runtime.owner.identity')).toBe(true))
      const keyboard = client.writeAgent({ agentSessionId: 'source-agent', expectedRun: { runId: 'run-source-agent' }, source: 'user', data: 'a' })
      const paste = client.pasteAgent({ agentSessionId: 'recipient-agent', expectedRun: { runId: 'run-recipient-agent' }, text: 'b', terminalData: 'b' })
      pending.push(keyboard, paste)
      const confirmations: string[] = []
      void Promise.all([keyboard, paste]).then(values => confirmations.push(...values.map(value => value.runId)), () => {})
      await vi.waitFor(() => expect(confirmations).toEqual(['run-source-agent', 'run-recipient-agent']))
      expect(held).toBe(true)
      expect(f.rawInput.mock.calls).toEqual(expect.arrayContaining([['run-source-agent', 'a'], ['run-recipient-agent', '\u001b[200~b\u001b[201~']]))
      expect(connections.mock.calls.filter(args => (args[0] as { path?: string })?.path === h.path)).toHaveLength(2)
    } finally {
      observation.resume()
      await Promise.allSettled(pending)
    }
    await peer
    expect(client.runtimeOwnerIdentity()).toEqual(f.owner)
    expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  })
  it('carries durable Dispatch notifications and exact source reads through the original Hosted consumer', async () => {
    const f = await hostedFixture()
    const queue = new DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath())
    const source = { messageId: 'dispatch-source', operationId: 'dispatch-source-operation', createdAt: reshapeFixtureEpoch(0, 0, 100),
      sender: { kind: 'agent-session' as const, agentSessionId: 'source-agent' },
      recipient: { kind: 'agent-session' as const, agentSessionId: 'recipient-agent' },
      senderSessionId: 'source-agent', senderRunId: 'run-source-agent', recipientSessionId: 'recipient-agent', recipientRunId: 'run-recipient-agent',
      threadId: 'original-thread', correlationId: 'original-correlation', replyTo: null, workspaceId: null, body: 'Original task' }
    await queue.append(source)
    await queue.append({ ...source, messageId: 'dispatch-result', operationId: 'dispatch-result-operation',
      sender: source.recipient, recipient: source.sender, senderSessionId: 'recipient-agent', senderRunId: 'run-recipient-agent',
      recipientSessionId: 'source-agent', recipientRunId: 'run-source-agent', replyTo: source.messageId, body: 'Original report' })
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted })
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path } }); cleanups.push(() => rpc.dispose())
    const reader = await connectHostedAgentMux({ rpc }); cleanups.push(() => reader.dispose())
    const received: AgentMuxClientEvent[] = []
    reader.onEvent(event => { if (event.type === 'dispatch-changed') received.push(event) })
    await f.client.openDispatch({ callerAgentSessionId: 'source-agent', capability: f.capability, sourceMessageId: source.messageId })
    await f.client.recordDispatchEvent({ callerAgentSessionId: 'recipient-agent', capability: f.capability,
      sourceMessageId: source.messageId, replyMessageId: 'dispatch-result', kind: 'worker_done' })
    await vi.waitFor(() => expect(received).toHaveLength(2))
    expect(received[1]).toMatchObject({ type: 'dispatch-changed', sourceMessageId: source.messageId,
      ownerAgentSessionId: 'source-agent', workerAgentSessionId: 'recipient-agent', event: { replyMessageId: 'dispatch-result', kind: 'worker_done' } })
    const observed = await reader.readDispatch({ sourceMessageId: source.messageId })
    expect(observed.source.envelope.body).toBe('Original task')
    expect(observed.replies[0]!.envelope.body).toBe('Original report')
    const publicRead = await rpc.call('message.dispatch.read', { hostId: 'local', sourceMessageId: source.messageId })
    expect(publicRead).toEqual({ ...observed, hostId: 'local' })
    const catalogue = await rpc.call('message.dispatch.ls', { hostId: 'local', participantSessionId: 'source-agent' })
    expect(catalogue.dispatches).toEqual([observed.dispatch])
    expect(f.inputs).toEqual([])
    expect(f.inner.kernel.stop).not.toHaveBeenCalled()
    // Rejoin through a fresh consumer and exact original refs; no event replay or input retry.
    await reader.dispose()
    const rejoined = await connectHostedAgentMux({ rpc }); cleanups.push(() => rejoined.dispose())
    expect(await rejoined.readDispatch({ sourceMessageId: source.messageId })).toEqual(observed)
  })
  it('preserves a large retained Session bootstrap through the real Hosted consumer', async () => {
    const ids = Array.from({ length: 127 }, (_, index) => `session-${String(index).padStart(3, '0')}`)
    const f = await hostedFixture(ids)
    for (const previous of await loadAgentSessions(f.store)) {
      await f.store.compareAndSwap(previous, { ...previous,
        retiredRuns: Array.from({ length: 16 }, (_, index) => ({ runId: `${previous.agentSessionId}-original-run-${index}-${'a'.repeat(96)}` })) })
      await f.client.refreshAgentSession(previous.agentSessionId, previous.run)
    }
    const original = f.client.agentSessions()
    expect(Buffer.byteLength(JSON.stringify(await f.hosted.bootstrap()))).toBeGreaterThan(256 * 1024)
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted })
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path } })
    cleanups.push(() => rpc.dispose())
    const reader = await connectHostedAgentMux({ rpc })
    cleanups.push(() => reader.dispose())
    expect(reader.agentSessions()).toEqual(original)
    expect(reader.agentSessions()).toHaveLength(127)
    expect(f.inputs).toEqual([])
    expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  }, 15_000)
  it.for(['unix', 'http'] as const)('reads only the fixed original byte interval through %s Hosted RPC', async (transport, { task }) => {
    const f = await hostedFixture(), runId = 'run-recipient-agent'
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted,
      http: { host: '127.0.0.1', port: 0, token: 'original-byte-range' } })
    const rpc = await connectAgentMuxRpc({ endpoint: transport === 'unix'
      ? { transport, path: h.path } : { transport, url: h.url(), token: 'original-byte-range' } })
    cleanups.push(() => rpc.dispose())
    const reader = await connectHostedAgentMux({ rpc, connectOnDemand: true })
    cleanups.push(() => reader.dispose())
    const source = new TextEncoder().encode('先中🙂')
    let head = source.length
    f.inner.kernel.replay = vi.fn(async (id: string, after: number) => {
      const dataBytes = new Uint8Array(head - after)
      dataBytes.set(source.subarray(after))
      return { run: { ...f.run(id), latestOutputBytes: head }, gap: null, terminal: { type: 'not-requested' }, resizeRevision: 0,
        replay: [{ type: 'data', runId: id, startByte: after, endByte: head, dataBytes, data: new TextDecoder().decode(dataBytes) }] }
    })
    const readOutputRange = vi.fn(async (id: string, after: number, through: number) => {
      // Simulate a short durable prefix and more live output before the in-memory page.
      const end = after === 3 ? 4 : through
      const data = source.slice(after, end)
      const latest = head
      head += 1024 * 1024
      return { id, after_byte: after, through_byte: through, latest_output_bytes: latest,
        first_available_byte: 0, truncated: false, terminal: null, chunk: { start_byte: after, end_byte: end, data } }
    })
    Object.assign(f.inner.kernel, { client: { readOutputRange }, runtime: { capabilities: { 'output.page': 1 } } })
    const call = f.hosted.call.bind(f.hosted), subscribe = f.hosted.subscribe.bind(f.hosted)
    const calls = vi.spyOn(f.hosted, 'call').mockImplementation(async (method, params, context) => {
      if (method !== 'runtime.owner.identity') throw new AgentMuxError('Only replay-watch is granted.', 'CONTROL_PERMISSION_DENIED')
      return await call(method, params, context)
    })
    let wireBytes = 0
    const watches = vi.spyOn(f.hosted, 'subscribe').mockImplementation(async (method, params, emit, context) => {
      if (method !== 'runtime.replay-watch') throw new AgentMuxError('Only replay-watch is granted.', 'CONTROL_PERMISSION_DENIED')
      return await subscribe(method, params, event => {
        if (event.type === 'snapshot') wireBytes += Buffer.byteLength(JSON.stringify(event))
        return emit(event)
      }, context)
    })
    const samples = []
    for (const suffix of [1024 * 1024, 8 * 1024 * 1024]) {
      head = source.length + suffix
      const first = await reader.readRunReplay({ runId }, 3, 'raw', 6)
      const second = await reader.readRunReplay({ runId }, first.replay[0]!.endByte, 'raw', 6)
      expect([first.gap, second.gap]).toEqual([null, null])
      expect([first.source, second.source]).toEqual(['output-page', 'output-page'])
      const body = Buffer.concat([...first.replay, ...second.replay].map(item => item.dataBytes))
      expect(body).toEqual(Buffer.from('中'))
      expect(watches.mock.calls.map(([method]) => method)).toEqual(['runtime.replay-watch', 'runtime.replay-watch'])
      samples.push({ suffixBytes: suffix, pages: watches.mock.calls.length, deliveredBytes: body.length, snapshotBytes: wireBytes })
      expect(f.inner.kernel.replay).not.toHaveBeenCalled()
      watches.mockClear()
      wireBytes = 0
    }
    const [small, large] = samples
    expect(small!.snapshotBytes).toBeGreaterThan(0)
    expect(small!.snapshotBytes).toBeLessThan(1024)
    expect(large!.snapshotBytes).toBe(small!.snapshotBytes)
    Object.assign(task.meta, { benchmark: { [transport + '-small']: small, [transport + '-large']: large } })
    expect(readOutputRange.mock.calls).toEqual([[runId, 3, 6], [runId, 4, 6], [runId, 3, 6], [runId, 4, 6]])
    readOutputRange.mockRejectedValueOnce(new Error('range unavailable'))
    await expect(reader.readRunReplay({ runId }, 3, 'raw', 6)).rejects.toThrow('range unavailable')
    watches.mockRejectedValueOnce(new AgentMuxError('Replay permission denied.', 'CONTROL_PERMISSION_DENIED'))
    await expect(reader.readRunReplay({ runId }, 3, 'raw', 6)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    expect(watches).toHaveBeenCalledTimes(2)
    expect(calls.mock.calls.map(([method]) => method)).toEqual(['runtime.owner.identity'])
    expect(f.inner.kernel.replay).not.toHaveBeenCalled()
    expect(f.inner.kernel.attach).not.toHaveBeenCalled()
  })
  it.each(['unix', 'http'] as const)('preserves a large ordered Run replay over the real %s Hosted consumer', async transport => {
    const f = await hostedFixture(), runId = 'run-recipient-agent'
    const bytes = new TextEncoder().encode('Original ordered output.\n'.repeat(32_768))
    f.inner.kernel.replay = vi.fn(async () => ({ run: { ...f.run(runId), latestOutputBytes: bytes.byteLength }, gap: null,
      terminal: { type: 'not-requested' }, resizeRevision: 7,
      replay: [{ type: 'data', runId, startByte: 0, endByte: bytes.byteLength, data: new TextDecoder().decode(bytes), dataBytes: bytes }] }))
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted,
      http: { host: '127.0.0.1', port: 0, token: 'large-original-replay' } })
    const rpc = await connectAgentMuxRpc({ endpoint: transport === 'unix'
      ? { transport, path: h.path } : { transport, url: h.url(), token: 'large-original-replay' } })
    cleanups.push(() => rpc.dispose())
    const reader = await connectHostedAgentMux({ rpc })
    cleanups.push(() => reader.dispose())
    const replay = await reader.readRunReplay({ runId }, 0, 'raw')
    expect(Buffer.byteLength(JSON.stringify(encodeHostedValue(replay)))).toBeGreaterThan(256 * 1024)
    expect(replay.replay).toEqual([{ type: 'data', runId, startByte: 0, endByte: bytes.byteLength,
      data: new TextDecoder().decode(bytes), dataBytes: bytes }])
    expect(f.inner.kernel.replay).toHaveBeenCalledExactlyOnceWith(runId, 0, 'raw')
    expect(f.client.agentSession('recipient-agent').run).toEqual({ runId })
    expect(f.inputs).toEqual([])
    expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  })
  it.each(['not_applied', 'unknown', 'prompt readiness is unconfirmed'])('preserves original Core detail %s over actual Unix and HTTP wire', async detail => {
    const error = Object.assign(new AgentMuxError('Original owner decision.', 'AGENT_PROMPT_STATE_UNCONFIRMED', detail), {
      details: { actualOwner: 'original' }, candidates: [{ identity: 'unchanged' }]
    })
    const h = await endpoint({ http: { host: '127.0.0.1', port: 0, token: 'private-detail' }, execute: async () => { throw error } })
    for (const carrier of [{ transport: 'unix' as const, path: h.path }, { transport: 'http' as const, url: h.url(), token: 'private-detail' }]) {
      const client = await connectAgentMuxRpc({ endpoint: carrier }); cleanups.push(() => client.dispose())
      await expect(client.call('space.ls', { target: {} })).rejects.toMatchObject({ code: error.code, message: error.message,
        detail, details: error.details, candidates: error.candidates })
    }
  })
  it.each(['not_applied', 'unknown'] as const)('preserves exact creation and storage %s facts through Hosted creation', async disposition => {
    const f = await hostedFixture()
    const failure = new AgentMuxError('Original storage owner decision.', 'CTXMUX_storage', 'original detail',
      { disposition, confirmedInputBytes: null }, undefined,
      { operationId: 'original-lifecycle-operation', disposition },
      { stage: 'start', sqlitePrimaryCode: 13, sqliteExtendedCode: 13, systemErrno: 28, transactionOutcome: 'not_started' })
    vi.spyOn(f.client, 'createAgentWithDelivery').mockRejectedValue(failure)
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted,
      http: { host: '127.0.0.1', port: 0, token: 'private-creation' } })
    const request = { agentSessionId: 'original-session', createOperationId: 'original-operation', providerId: 'claude', workspacePath: f.root }
    for (const carrier of [{ transport: 'unix' as const, path: h.path },
      { transport: 'http' as const, url: h.url(), token: 'private-creation' }]) {
      const rpc = await connectAgentMuxRpc({ endpoint: carrier }); cleanups.push(() => rpc.dispose())
      const reader = await connectHostedAgentMux({ rpc }); cleanups.push(() => reader.dispose())
      await expect(reader.createAgentWithDelivery(request)).rejects.toMatchObject({ code: failure.code,
        message: failure.message, detail: failure.detail, controlFailure: failure.controlFailure,
        creationFailure: failure.creationFailure, storageFailure: failure.storageFailure })
    }
    expect(f.client.createAgentWithDelivery).toHaveBeenCalledTimes(2)
    expect(f.client.createAgentWithDelivery).toHaveBeenCalledWith(request)
  })
  it('passes a real Web request to the original route/authority and keeps unmatched RPC on the same endpoint', async () => {
    const routes: Array<{ method: string; path: string }> = [], dispose = vi.fn(), authorized: Array<{ cookie: string | null; body: unknown; connected: boolean }> = []
    const h = await endpoint({ http: { host: '127.0.0.1', port: 0,
      route: request => { routes.push({ method: request.method, path: new URL(request.url).pathname })
        if (new URL(request.url).pathname !== '/claim') return null
        return new Response('Original private route.', { status: 201, headers: { 'X-Original-Route': 'true', 'Set-Cookie': 'private=accepted; HttpOnly' } }) },
      authorize: async request => { authorized.push({ cookie: request.headers.get('cookie'), body: await request.json(), connected: !request.signal.aborted })
        return { principal: { kind: 'device', id: 'approved-private-device' }, dispose } }
    } })
    const route = await fetch(new URL('claim', h.url()))
    expect(route.status).toBe(201); expect(route.headers.get('x-original-route')).toBe('true')
    expect(route.headers.get('set-cookie')).toContain('private=accepted'); expect(await route.text()).toBe('Original private route.')
    expect(authorized).toEqual([])
    const request = { jsonrpc: '2.0', id: 'owned-correlation', method: 'space.ls', params: { target: {} } }
    const response = await fetch(h.url(), { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'private=accepted' }, body: JSON.stringify(request) })
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: request.id, result: { catalog } })
    expect(authorized).toEqual([{ cookie: 'private=accepted', body: request, connected: true }])
    expect(routes).toEqual([{ method: 'GET', path: '/claim' }, { method: 'POST', path: '/' }])
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1))
  })
  it('keeps the established Unix service alive when explicit optional TLS cannot be constructed', async () => {
    const h = await endpoint({ http: { host: '127.0.0.1', port: 0, token: 'private-tls', tls: { key: 'invalid-private-key', cert: 'invalid-private-certificate' } } })
    expect(h.owner.httpAddress).toBeNull(); expect(h.owner.httpUnavailable).toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    expect(h.owner.httpUnavailable!.detail).toEqual(expect.any(String))
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path } }); cleanups.push(() => client.dispose())
    expect((await client.call('space.ls', { target: {} })).catalog).toEqual(catalog)
    expect((await client.call('system.endpoint', {})).endpoint).toEqual({ transport: 'unix', path: h.path })
  })
  it('uses the same approved device over different POSTs while isolating foreign consumers and preserving original Core input fences', async () => {
    const f = await hostedFixture(), consumerId = 'same-original-consumer'
    const approvedDevices = new Set(['device-A', 'device-B'])
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted,
      http: { host: '127.0.0.1', port: 0, authorize: request => {
        const id = request.headers.get('cookie')
        if (!id || !approvedDevices.has(id)) return null
        return { principal: { kind: 'device', id }, assertCurrent: async () => {
          if (!approvedDevices.has(id)) throw new AgentMuxError('Device approval was revoked.', 'CONTROL_PERMISSION_DENIED')
        } }
      } } })
    const controller = new AbortController()
    cleanups.push(() => controller.abort())
    const stream = await fetch(h.url(), { method: 'POST', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Cookie: 'device-A' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'runtime.events', params: { fence: f.fence, consumerId } }) })
    expect(stream.headers.get('content-type')).toContain('text/event-stream')
    const reader = stream.body!.getReader(); cleanups.push(() => reader.cancel())
    const first = new TextDecoder().decode((await reader.read()).value)
    const transfer = new AgentMuxHostedTransferReader(), decoder = new TextDecoder()
    let buffer = first, initial: AgentMuxHostedStreamValue | undefined
    while (!initial) {
      let separator: number
      while ((separator = buffer.indexOf('\n\n')) >= 0) {
        const frame = JSON.parse(buffer.slice(0, separator).split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n'))
        buffer = buffer.slice(separator + 2)
        if (frame.result) expect(frame.result.initial.owner).toEqual(f.owner)
        if (frame.params?.event?.type === 'snapshot') initial = transfer.accept(frame.params.event.data) as AgentMuxHostedStreamValue | undefined
      }
      if (!initial) { const next = await reader.read(); expect(next.done).toBe(false); buffer += decoder.decode(next.value, { stream: true }) }
    }
    expect(initial).toMatchObject({ kind: 'initial', value: { sessions: [
      { agentSessionId: 'source-agent' }, { agentSessionId: 'recipient-agent' }
    ] } })
    let requestId = 2
    const request = (id: string, method: string, params: unknown) => fetch(h.url(), { method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: id },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId++, method, params }) })
    const post = async (id: string, method: string, params: unknown) => {
      const response = await request(id, method, params)
      expect(response.status).toBe(200)
      return await response.json() as Record<string, any>
    }
    expect(await post('device-B', 'runtime.release-consumer', { fence: f.fence, consumerId })).toMatchObject({ result: { released: false } })
    const data = Uint8Array.from([0xe4, 0xb8, 0xad, 0, 0xff])
    const input = invocation({ method: 'writeAgent', args: [{ agentSessionId: 'recipient-agent',
      expectedRun: { runId: 'run-recipient-agent' }, data, source: 'user' }] })
    // Each approved device owns its input authority; A's observation is no prerequisite for B.
    const independent = await post('device-B', 'runtime.invoke', { fence: f.fence, consumerId, invocation: input })
    expect(decodeHostedValue(independent.result.value)).toEqual({ runId: 'run-recipient-agent',
      appliedByteRange: { startByte: 0, endByte: data.length }, acceptedThroughByte: data.length })
    const ack = await post('device-A', 'runtime.invoke', { fence: f.fence, consumerId, invocation: input })
    expect(decodeHostedValue(ack.result.value)).toEqual({ runId: 'run-recipient-agent',
      appliedByteRange: { startByte: data.length, endByte: 2 * data.length }, acceptedThroughByte: 2 * data.length })
    expect(f.rawInput.mock.calls).toEqual([['run-recipient-agent', data], ['run-recipient-agent', data]])
    const stale = invocation({ method: 'writeAgent', args: [{ agentSessionId: 'recipient-agent',
      expectedRun: { runId: 'foreign-run' }, data, source: 'user' }] })
    expect(await post('device-A', 'runtime.invoke', { fence: f.fence, consumerId, invocation: stale })).toMatchObject({ error: { data: { code: 'STALE_AGENT_SESSION' } } })
    expect(f.rawInput).toHaveBeenCalledTimes(2)
    expect(await post('device-A', 'runtime.release-consumer', { fence: f.fence, consumerId })).toMatchObject({ result: { released: true } })
    const afterRelease = await post('device-A', 'runtime.invoke', { fence: f.fence, consumerId, invocation: input })
    expect(decodeHostedValue(afterRelease.result.value)).toEqual({ runId: 'run-recipient-agent',
      appliedByteRange: { startByte: 2 * data.length, endByte: 3 * data.length }, acceptedThroughByte: 3 * data.length })
    expect(f.rawInput).toHaveBeenNthCalledWith(3, 'run-recipient-agent', data)
    approvedDevices.delete('device-A')
    const denied = await request('device-A', 'runtime.invoke', { fence: f.fence, consumerId, invocation: input })
    expect(denied.status).toBe(401)
    expect(f.rawInput).toHaveBeenCalledTimes(3)
    expect(f.inputs).toEqual([])
    expect(f.inner.kernel.stop).not.toHaveBeenCalled()
    expect(f.client.agentSession('recipient-agent').run).toEqual({ runId: 'run-recipient-agent' })
  })
  it('rejects all runtime methods for a managed Agent before any borrowed SDK input or forged principal can be admitted', async () => {
    const f = await hostedFixture(), borrowed = vi.fn(() => f.hosted), authorize = vi.spyOn(f.client, 'authorizeRetainedAgentCaller')
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: borrowed })
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path }, credentials: f.credentials })
    cleanups.push(() => client.dispose())
    const consumerId = 'managed-consumer'
    await expect(client.call('runtime.bootstrap', { fence: f.fence, consumerId })).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
    await expect(client.call('runtime.invoke', { fence: f.fence, consumerId, invocation: invocation({ method: 'writeAgent', args: [{
      agentSessionId: 'recipient-agent', expectedRun: { runId: 'run-recipient-agent' }, data: 'forbidden', source: 'user' }] }) })).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
    await expect(client.call('runtime.release-consumer', { fence: f.fence, consumerId })).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
    await expect(client.call('runtime.owner.identity', {})).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
    await expect(client.call('runtime.owner.shutdown', { fence: f.fence })).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
    const callbacks = { onInitial: vi.fn(), onEvent: vi.fn() }
    await expect(client.subscribe('runtime.events', { fence: f.fence, consumerId }, callbacks)).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
    await expect(client.subscribe('runtime.history-watch', { fence: f.fence, consumerId, agentSessionId: 'recipient-agent' }, callbacks)).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
    for (const method of ['runtime.attachment-watch', 'runtime.replay-watch'] as const) await expect(client.subscribe(method, { consumerId, fence: f.fence,
      target: { kind: 'terminal-run', runId: 'run-recipient-agent' }, afterByte: 0, view: 'raw' }, callbacks)).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
    expect(borrowed).not.toHaveBeenCalled(); expect(authorize).not.toHaveBeenCalled(); expect(f.inputs).toEqual([])
    expect(callbacks.onInitial).not.toHaveBeenCalled(); expect(callbacks.onEvent).not.toHaveBeenCalled()
    const raw = new AgentMuxRpcService({ coreClients: f.coreClients, hostedRuntime: borrowed })
    await expect(raw.call('runtime.bootstrap', { fence: f.fence, consumerId })).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
    const user = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path } }); cleanups.push(() => user.dispose())
    await expect(user.call('runtime.bootstrap', { fence: f.fence, consumerId, principal: { kind: 'user', id: 'forged' } } as never)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
    expect(borrowed).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  })
  it('keeps incremental output, resize and semantic events in exact order while the first notification is held', async () => {
    const f = await hostedFixture(), service = new AgentMuxRpcService({ coreClients: f.coreClients, hostedRuntime: () => f.hosted })
    const dispatcher = new AgentMuxRpcDispatcher(service), frames: AgentMuxRpcFrame[] = [], controller = new AbortController()
    let unblock!: () => void, held!: () => void
    const blocked = new Promise<void>(yes => { unblock = yes }), arrived = new Promise<void>(yes => { held = yes })
    cleanups.push(() => { unblock(); controller.abort() })
    const disposers = new Map<string, () => void | Promise<void>>()
    const principal = { kind: 'user' as const, id: 'original-private-user' }
    const channel: AgentMuxRpcConnection = { principal,
      signal: controller.signal, stream: true, afterResponse: [],
      send: async frame => { frames.push(frame); if (frames.length === 1) { held(); await blocked } },
      activate: (id, _method, dispose) => { disposers.set(id, dispose) },
      cancel: async id => { const dispose = disposers.get(id); if (!dispose) return false; disposers.delete(id); await dispose(); return true }
    }
    const result = await dispatcher.receive({ jsonrpc: '2.0', id: 'original-request', method: 'runtime.events',
      params: { fence: f.fence, consumerId: 'ordered-consumer' } }, channel)
    expect(result).toMatchObject({ result: { initial: { owner: f.owner, transferId: expect.any(String) } } })
    await service.call('runtime.invoke', { fence: f.fence, consumerId: 'ordered-consumer', invocation: { method: 'reattachAgent', args: ['recipient-agent'] } },
      { principal })
    // Ignore the original attach's process observation, then admit the explicit
    // mixed event batch before opening so snapshot-label coalescing is exposed.
    const opening = channel.afterResponse[0]!()
    await arrived
    const evidence = { source: 'terminal-output' as const, observedAt: reshapeFixtureEpoch(0, 0, 1), run: { runId: 'run-recipient-agent' } }
    f.publish({ type: 'terminal-output', agentSessionId: 'recipient-agent', run: evidence.run,
      data: 'a', dataBytes: Uint8Array.from([97]), evidence: { ...evidence, outputByteRange: { startByte: 0, endByte: 1 } } })
    f.publish({ type: 'terminal-resized', run: evidence.run, cols: 90, rows: 30, throughByte: 1, resizeRevision: 7 })
    f.publish({ type: 'agent-session', session: f.client.agentSession('recipient-agent') })
    unblock(); await opening
    await vi.waitFor(() => expect(frames).toHaveLength(5))
    const events = frames.map(frame => (frame as any).params)
    expect(events.map(p => p.sequence)).toEqual([1, 2, 3, 4, 5])
    const transfer = new AgentMuxHostedTransferReader(), values = events.map(p => transfer.accept(p.event.data) as AgentMuxHostedStreamValue)
    expect(values[0]).toMatchObject({ kind: 'initial', value: { sessions: [expect.anything(), expect.anything()] } })
    expect(values.slice(1).map(value => value.kind === 'event' ? value.event.type : value.kind)).toEqual(['process-state', 'terminal-output', 'terminal-resized', 'agent-session'])
    expect(values[2]).toMatchObject({ kind: 'event', event: { dataBytes: Uint8Array.from([97]) } })
    expect(values[3]).toMatchObject({ kind: 'event', event: { throughByte: 1, resizeRevision: 7 } })
    for (const id of [...disposers.keys()]) await channel.cancel(id)
    expect(f.inner.kernel.detach).toHaveBeenCalledTimes(1); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  })
  it('borrows the original exact native history observer and closes only this consumer on release', async () => {
    const f = await hostedFixture(), previous = (await loadAgentSessions(f.store)).find(session => session.agentSessionId === 'recipient-agent')!
    await f.store.compareAndSwap(previous, { ...previous,
      nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'original-native-history' } })
    await f.client.refreshAgentSession('recipient-agent', previous.run)
    let context!: AgentProviderSessionHistoryObservationContext
    const disposed = vi.fn()
    const provider = f.client.providers.get('codex'), originalObserver = provider.observeSessionHistory
    if (!originalObserver) throw new Error('The original Provider must expose native history observation.')
    cleanups.push(() => { provider.observeSessionHistory = originalObserver })
    provider.observeSessionHistory = vi.fn(async (value: AgentProviderSessionHistoryObservationContext) => {
      context = value; return { source: value.source, dispose: disposed }
    })
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted })
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path } }); cleanups.push(() => client.dispose())
    const consumerId = 'original-history-consumer', events = await client.subscribe('runtime.events', { fence: f.fence, consumerId }, { onInitial: vi.fn(), onEvent: vi.fn() })
    const observed: unknown[] = [], openings: unknown[] = [], transfer = new AgentMuxHostedTransferReader()
    const history = await client.subscribe('runtime.history-watch', { fence: f.fence, consumerId, agentSessionId: 'recipient-agent',
      options: { env: { signal: 'ordinary-environment-data' } } }, {
      onInitial: value => openings.push(value), onEvent: value => { if (value.type === 'snapshot') { const observation = transfer.accept(value.data) as AgentMuxHostedStreamValue | undefined; if (observation?.kind === 'history') observed.push(observation.observation) } }
    })
    expect(openings).toEqual([{ owner: f.owner, source: { providerId: 'codex', nativeSessionId: 'original-native-history' } }])
    expect(context.env.signal).toBe('ordinary-environment-data'); expect(context.signal).toBeInstanceOf(AbortSignal)
    context.onChange({ kind: 'invalidated', source: context.source })
    await vi.waitFor(() => expect(observed).toEqual([{ kind: 'invalidated', source: context.source, agentSessionId: 'recipient-agent' }]))
    expect(await client.call('runtime.release-consumer', { fence: f.fence, consumerId })).toEqual({ released: true })
    await vi.waitFor(() => expect(disposed).toHaveBeenCalledTimes(1))
    await history.dispose(); await events.dispose()
    expect(f.inner.kernel.stop).not.toHaveBeenCalled(); expect(f.client.agentSession('recipient-agent').run).toEqual(previous.run)
  })
  it('keeps a finite prompt on the shared Unix connection until that connection closes', async () => {
    const f = await hostedFixture()
    let started!: () => void, observedSignal: AbortSignal | undefined
    const entered = new Promise<void>(yes => { started = yes })
    vi.spyOn(f.client, 'submitAgentPrompt').mockImplementation(async input => {
      observedSignal = input.signal; started()
      await new Promise<void>((_resolve, reject) => {
        input.signal!.addEventListener('abort', () => reject(new AgentMuxError('Original prompt reader cancelled.', 'CONTROL_CANCELLED')), { once: true })
      })
    })
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted })
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path } }); cleanups.push(() => client.dispose())
    const consumerId = 'signal-consumer'
    const events = await client.subscribe('runtime.events', { fence: f.fence, consumerId }, { onInitial: vi.fn(), onEvent: vi.fn() })
    cleanups.push(() => events.dispose())
    const controller = new AbortController(), pending = client.call('runtime.invoke', { fence: f.fence, consumerId,
      invocation: { method: 'submitAgentPrompt', args: [{ agentSessionId: 'recipient-agent', expectedRun: { runId: 'run-recipient-agent' },
        operationId: 'original-prompt', afterSubmissionId: null, prompt: 'Original prompt', signal: 'forged-json-signal' as never }] }
    }, { signal: controller.signal })
    const rejection = expect(pending).rejects.toMatchObject({ code: 'CONTROL_CANCELLED' })
    await entered; expect(observedSignal).toBeInstanceOf(AbortSignal); expect(observedSignal!.aborted).toBe(false)
    controller.abort(); await rejection
    // A second finite call still uses the shared physical connection.
    await expect(client.call('runtime.owner.identity', {})).resolves.toMatchObject({ owner: f.owner })
    expect(observedSignal!.aborted).toBe(false)
    await client.dispose()
    await vi.waitFor(() => expect(observedSignal!.aborted).toBe(true))
    expect(f.inputs).toEqual([]); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  })
  it('forwards managed caller and signal once to the GUI spatial owner and preserves its actual business errors', async () => {
    const f = await hostedFixture(), requests: unknown[] = []
    const region = { kind: 'agent' as const, tabId: 'desktop-tab', regionId: 'desktop-region', workspaceId: 'desktop-workspace',
      agentSessionId: 'source-agent', providerId: 'codex', executorId: 'codex', bounds: { x: 0, y: 0, width: 1, height: 1 },
      neighbors: { left: { kind: 'none' as const }, right: { kind: 'none' as const }, up: { kind: 'none' as const }, down: { kind: 'none' as const } } }
    const tab = { tabId: region.tabId, workspaceId: region.workspaceId, regions: [region] }
    const gui = await endpoint({ coreClients: f.coreClients, execute: async request => {
      requests.push(request)
      if (request.operation === 'inspect.region') return { operation: request.operation, region }
      if (request.operation === 'inspect.tab') return { operation: request.operation, tab }
      if (request.operation === 'space.inspect') return { operation: request.operation, catalog }
      if (request.operation === 'space.ls') throw Object.assign(new AgentMuxError('Original GUI target refused.', 'SPACE_TARGET_INVALID', 'not_applied'), {
        details: { refusedBy: 'original-gui' }, candidates: [{ zoneId: 'actual-candidate' }] })
      throw new AgentMuxError('The GUI business owner is temporarily unavailable.', 'CONTROL_UNAVAILABLE', 'unknown')
    } })
    const contexts: unknown[] = []
    const host = await endpoint({ coreClients: f.coreClients, execute: undefined, forwardControl: async (method, params, context) => {
      contexts.push({ caller: context.caller, signal: context.signal instanceof AbortSignal })
      const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: gui.path },
        ...(context.caller ? { credentials: context.caller } : {}) })
      try { return await client.call(method, params, { ...(context.signal ? { signal: context.signal } : {}) }) }
      finally { await client.dispose() }
    } })
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: host.path }, credentials: f.credentials }); cleanups.push(() => client.dispose())
    const observedSpace = client.call('space.inspect', { target: { regionId: 'self' } })
    await expect(observedSpace).resolves.toMatchObject({ catalog, presentation: { region } })
    const result = await observedSpace
    expect(result.catalog).toEqual(catalog); expect(result.presentation!.region).toEqual(region)
    expect(requests).toEqual([
      expect.objectContaining({ operation: 'inspect.region', caller: f.credentials, target: { kind: 'self' } }),
      expect.objectContaining({ operation: 'space.inspect', target: { regionId: region.regionId } })
    ])
    expect(contexts).toEqual([{ caller: f.credentials, signal: true }])
    await expect(client.call('space.inspect', { target: { tabId: 'self' } })).resolves.toMatchObject({ catalog, presentation: { tab } })
    expect(requests.slice(2)).toEqual([
      expect.objectContaining({ operation: 'inspect.tab', caller: f.credentials, target: { kind: 'self' } }),
      expect.objectContaining({ operation: 'space.inspect', target: { tabId: tab.tabId } })
    ])
    expect(contexts).toHaveLength(2)
    await expect(client.call('space.ls', { target: {} })).rejects.toMatchObject({ code: 'SPACE_TARGET_INVALID', detail: 'not_applied',
      details: { refusedBy: 'original-gui' }, candidates: [{ zoneId: 'actual-candidate' }] })
    await expect(client.call('goal.activity', {})).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE', detail: 'unknown' })
    const observed = f.client.agentSession('source-agent')
    const bad = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: host.path }, credentials: { ...f.credentials, capability: 'invalid-capability' } })
    cleanups.push(() => bad.dispose())
    const before = contexts.length
    await expect(bad.call('space.ls', { target: {} })).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
    expect(contexts).toHaveLength(before); expect(f.client.agentSession('source-agent')).toEqual(observed); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
    expect(f.inputs).toEqual([])
  })
  it("keeps a remote caller's original Core facts and the actual Desktop-owned self view", async () => {
    const f = await hostedFixture()
    const forwardRpc = vi.fn(async () => { throw new Error('The remote semantic owner must not claim the Desktop projection') })
    const client = Object.assign(f.client, { forwardRpc })
    const region = { kind: 'agent' as const, tabId: 'desktop-tab', regionId: 'desktop-region', workspaceId: 'desktop-workspace',
      agentSessionId: 'source-agent', providerId: 'codex', executorId: 'codex', bounds: { x: 0, y: 0, width: 1, height: 1 },
      neighbors: { left: { kind: 'none' as const }, right: { kind: 'none' as const }, up: { kind: 'none' as const }, down: { kind: 'none' as const } } }
    const execute = vi.fn(async (request: import('../src/control.js').AgentMuxControlRequest) => {
      if (request.operation !== 'inspect.region') throw new Error('Only the original Desktop view is observed')
      expect(request.caller).toEqual(f.credentials)
      return { operation: 'inspect.region' as const, region }
    })
    const service = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'remote', client }], execute })
    const self = await service.call('whoami', {}, { caller: f.credentials })
    expect(self.session.agentSessionId).toBe('source-agent'); expect(self.status!.run.state).toBe('running')
    expect(self.view).toEqual({ attached: true, region })
    expect(self.unavailable).toEqual([]); expect(execute).toHaveBeenCalledOnce(); expect(forwardRpc).not.toHaveBeenCalled()
    expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  })
  it('keeps known Host Core facts only when forwarding reports a real local transport absence', async () => {
    const f = await hostedFixture(), absent = new AgentMuxError('The private GUI socket is absent.', 'CONTROL_UNAVAILABLE')
    const service = new AgentMuxRpcService({ coreClients: f.coreClients, forwardControl: async () => { throw absent } })
    const self = await service.call('whoami', {}, { caller: f.credentials })
    expect(self.session.agentSessionId).toBe('source-agent'); expect(self.status!.run.state).toBe('running')
    expect(self.view).toMatchObject({ attached: false, reason: 'view-unavailable', error: { code: 'CONTROL_UNAVAILABLE' } })
    const snapshot = await service.call('app.snapshot', { include: ['sessions', 'projects'] })
    expect(snapshot.sessions.map(value => value.session.agentSessionId).sort()).toEqual(['recipient-agent', 'source-agent'])
    expect(snapshot.projects).toEqual([]); expect(snapshot.unavailable).toEqual([expect.objectContaining({ source: 'projects', code: 'CONTROL_UNAVAILABLE' })])
    const refused = new AgentMuxRpcError('GUI denied this caller.', 'CONTROL_UNAVAILABLE', -32000, { originalOwner: true }, undefined, 'not_applied')
    const business = new AgentMuxRpcService({ coreClients: f.coreClients, forwardControl: async () => { throw refused } })
    await expect(business.call('whoami', {}, { caller: f.credentials })).rejects.toBe(refused)
    expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  })
  it('reports an absent borrowed runtime owner without activating another SDK or inventing a bootstrap', async () => {
    const coreClients = vi.fn(() => { throw new Error('Runtime lookup must not activate a fallback SDK') })
    const service = new AgentMuxRpcService({ coreClients })
    await expect(service.call('runtime.bootstrap', { consumerId: 'known-user-consumer', fence: { runtimeId: 'absent-owner', ownerInstanceId: 'absent-epoch' } }, {
      principal: { kind: 'user', id: 'transport-approved-user' }
    })).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    expect(coreClients).not.toHaveBeenCalled()
    await service.dispose()
  })
  it('forwards a managed GUI subscription with its real signal and disposes its original reader without changing any Run', async () => {
    const f = await hostedFixture(), disposed = vi.fn()
    let progress!: Parameters<NonNullable<AgentMuxControlServerOptions['subscribeBrowserOperation']>>[1]
    const gui = await endpoint({ coreClients: f.coreClients, subscribeBrowserOperation: async (_request, onEvent) => {
      progress = onEvent; return { runOperation: null, gap: null, dispose: disposed }
    } })
    const contexts: unknown[] = []
    const host = await endpoint({ coreClients: f.coreClients, forwardSubscription: async (method, params, handlers, context) => {
      contexts.push({ caller: context.caller, signal: context.signal instanceof AbortSignal, sameSignal: handlers.signal === context.signal })
      const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: gui.path },
        ...(context.caller ? { credentials: context.caller } : {}) })
      const subscription = await client.subscribe(method, params, handlers)
      return { subscriptionId: subscription.subscriptionId, dispose: async () => { await subscription.dispose(); await client.dispose() } }
    } })
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: host.path }, credentials: f.credentials }); cleanups.push(() => client.dispose())
    const initial: unknown[] = [], events: unknown[] = []
    const controller = new AbortController(), sub = await client.subscribe('browser.follow', { operationId: 'original-browser-operation', afterSequence: 0 }, {
      signal: controller.signal, onInitial: value => initial.push(value), onEvent: value => events.push(value)
    })
    expect(contexts).toEqual([{ caller: f.credentials, signal: true, sameSignal: true }])
    expect(initial).toEqual([{ runOperation: null, gap: null }])
    const event = { sequence: 1, event: { type: 'status', status: 'running' } }
    progress(event)
    await vi.waitFor(() => expect(events).toEqual([{ type: 'progress', data: event }]))
    controller.abort(); await sub.dispose()
    await vi.waitFor(() => expect(disposed).toHaveBeenCalledTimes(1))
    expect(f.inputs).toEqual([]); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  })

  it.each(['submitAgentPrompt', 'submitAgentMessage', 'rejoinAgentInputWaiting'] as const)('rejects a wire-supplied trusted context for %s before calling Core', async method => {
    const f = await hostedFixture(), operation = vi.spyOn(f.client, method)
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted })
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path } }); cleanups.push(() => client.dispose())
    const forged = { fence: f.fence, consumerId: 'forged-input-context', invocation: { method,
      args: [{}, { assertCurrent: {}, requestSignal: {} }] } } as unknown as import('../src/public-rpc.js').AgentMuxRpcParams<'runtime.invoke'>
    await expect(client.call('runtime.invoke', forged)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
    expect(operation).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  })

  it.each(['runtime-read', 'claimed-store-write'] as const)('rechecks the actual device authority after %s before terminal input', async stage => {
    const f = await hostedFixture(), authority = await DeviceAuthority.open(join(f.root, 'input-devices.json'))
    cleanups.push(() => authority.flush())
    const publicKey = Buffer.alloc(32, 21).toString('base64'), device = await authority.authorizeKey(publicKey)
    const author = { deviceId: device.deviceId, createdAt: device.createdAt }
    const key = { kind: 'prompt' as const, agentSessionId: 'recipient-agent', expectedRun: { runId: 'run-recipient-agent' }, submissionId: 'device-revoke-' + stage }
    let entered!: () => void, proceed!: () => void, reached = false
    const paused = new Promise<void>(yes => { entered = yes }), continuation = new Promise<void>(yes => { proceed = yes })
    const originalStatus = f.inner.kernel.status as (runId: string) => Promise<ReturnType<typeof f.run>>
    f.inner.kernel.status = vi.fn(async (runId: string) => {
      if (stage === 'runtime-read' && !reached) { reached = true; entered(); await continuation }
      return await originalStatus(runId)
    })
    const originalWrite = f.store.compareAndSwapMetadata.bind(f.store)
    const write = vi.spyOn(f.store, 'compareAndSwapMetadata').mockImplementation(async (...args) => {
      const result = await originalWrite(...args)
      if (stage === 'claimed-store-write' && args[1]?.promptCompletionAdmission?.submissionId === key.submissionId && !reached) {
        reached = true; entered(); await continuation
      }
      return result
    })
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted,
      http: { host: '127.0.0.1', port: 0, authorize: async () => ({ principal: { kind: 'device', id: authority.hostId + ':' + device.deviceId },
        assertCurrent: () => authority.assertCurrentKey(author, publicKey) }) } })
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'http', url: h.url(), token: 'controlled-device-request' } }); cleanups.push(() => client.dispose())
    try {
      const firstsave = await client.call('runtime.invoke', { fence: f.fence, consumerId: 'original-device-consumer', invocation: invocation({ method: 'submitAgentPrompt', args: [{
        agentSessionId: key.agentSessionId, expectedRun: key.expectedRun, operationId: key.submissionId, prompt: 'Original device input',
        admissionIntent: { kind: 'manual-actor' }, execution: 'immediate', authorHuman: true }] }) })
      const receipt = decodeHostedValue(firstsave.value) as AgentInputSubmissionReceipt
      expect(receipt).toMatchObject({ key, status: 'waiting', persistence: 'confirmed' })
      await paused
      const pending = Reflect.get(f.client, 'inputWaitingRecipients').get(key.agentSessionId).pending as Promise<void>
      await authority.revoke(device.deviceId)
      proceed(); await pending
      const current = (await f.client.inspectAgentInput({ key }))!
      expect(current.ref).toEqual(receipt.ref); expect(f.inner.kernel.input).not.toHaveBeenCalled()
      if (stage === 'runtime-read') expect(current).toMatchObject({ status: 'waiting', admission: null,
        control: { state: 'enabled', waiting: { phase: 'authorization', reason: 'author-authorization-needed' } } })
      else expect(current).toMatchObject({ status: 'not-applied', control: { state: 'dispatch-authorized' },
        admission: { admission: { notApplied: true } } })
      expect(f.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { proceed(); write.mockRestore(); f.inner.kernel.status = originalStatus }
  })

  it('preserves a saved device input when its original current-author source is unavailable', async () => {
    const f = await hostedFixture(), authority = await DeviceAuthority.open(join(f.root, 'input-devices.json'))
    cleanups.push(() => authority.flush())
    const publicKey = Buffer.alloc(32, 22).toString('base64'), device = await authority.authorizeKey(publicKey)
    const principal = { kind: 'device' as const, id: authority.hostId + ':' + device.deviceId }
    let assertCurrent: (() => Promise<void>) | undefined
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted,
      http: { host: '127.0.0.1', port: 0, authorize: async () => ({ principal, ...(assertCurrent ? { assertCurrent } : {}) }) } })
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'http', url: h.url(), token: 'controlled-device-request' } }); cleanups.push(() => client.dispose())
    const key = { kind: 'prompt' as const, agentSessionId: 'recipient-agent', expectedRun: { runId: 'run-recipient-agent' }, submissionId: 'missing-device-authority' }
    const submit = () => client.call('runtime.invoke', { fence: f.fence, consumerId: 'unconfirmed-device-consumer', invocation: invocation({ method: 'submitAgentPrompt', args: [{
      agentSessionId: key.agentSessionId, expectedRun: key.expectedRun, operationId: key.submissionId, prompt: 'Retained original input',
      admissionIntent: { kind: 'manual-actor' }, execution: 'immediate', authorHuman: true }] }) })
    await expect(submit()).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE',
      message: 'The original Host device authorization is unconfirmed. Check the device on its original Host.' })
    expect(await f.client.inspectAgentInput({ key })).toBeNull()
    assertCurrent = deviceAuthorityLostAfterSave(key.submissionId, () => authority.assertCurrentKey(device, publicKey))
    const firstsave = await submit()
    expect(decodeHostedValue(firstsave.value)).toMatchObject({ key, persistence: 'confirmed', status: 'waiting' })
    await vi.waitFor(async () => expect(await f.client.inspectAgentInput({ key })).toMatchObject({ admission: null,
      control: { state: 'enabled', waiting: { phase: 'authorization', reason: 'author-authorization-needed',
        failure: { code: 'CONTROL_UNAVAILABLE' } } } }))
    expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  })

  it.each(['agent.send', 'agent.input.rejoin', 'runtime.invoke'] as const)('rebuilds the original device restriction for %s instead of retaining a request grant', async method => {
    const f = await hostedFixture(), authority = await DeviceAuthority.open(join(f.root, 'rejoin-devices.json'))
    cleanups.push(() => authority.flush())
    const publicKey = Buffer.alloc(32, 23).toString('base64'), device = await authority.authorizeKey(publicKey)
    const author = { deviceId: device.deviceId, createdAt: device.createdAt }
    let prior: AgentInputSubmissionReceipt | undefined
    if (method !== 'agent.send') {
      prior = await f.client.submitAgentPrompt({ agentSessionId: 'recipient-agent', expectedRun: { runId: 'run-recipient-agent' },
        operationId: 'original-rejoin-input', prompt: 'Original retained body', admissionIntent: { kind: 'manual-actor' }, execution: 'immediate', authorHuman: true },
      { assertCurrent: deviceAuthorityLostAfterSave('original-rejoin-input', () => authority.assertCurrentKey(author, publicKey)) }) as AgentInputSubmissionReceipt
      await Reflect.get(f.client, 'inputWaitingRecipients').get('recipient-agent').pending
      expect(await f.client.inspectAgentInput({ key: prior.key })).toMatchObject({ admission: null,
        control: { waiting: { phase: 'authorization', reason: 'author-authorization-needed' } } })
      expect(await f.client.stopAgentInputWaiting({ ref: prior.ref, cancelOperationId: 'original-device-stop' }))
        .toMatchObject({ outcome: 'stopped-before-dispatch' })
    }
    let entered!: () => void, proceed!: () => void
    const paused = new Promise<void>(yes => { entered = yes }), continuation = new Promise<void>(yes => { proceed = yes })
    const originalStatus = f.inner.kernel.status as (runId: string) => Promise<ReturnType<typeof f.run>>
    let reached = false
    f.inner.kernel.status = vi.fn(async (runId: string) => {
      if (!reached) { reached = true; entered(); await continuation }
      return await originalStatus(runId)
    })
    const h = await endpoint({ coreClients: f.coreClients, hostedRuntime: () => f.hosted,
      http: { host: '127.0.0.1', port: 0, authorize: async () => ({ principal: { kind: 'device', id: authority.hostId + ':' + device.deviceId },
        assertCurrent: () => authority.assertCurrentKey(author, publicKey) }) } })
    const client = await connectAgentMuxRpc({ endpoint: { transport: 'http', url: h.url(), token: 'original-device' } }); cleanups.push(() => client.dispose())
    try {
      const receipt = method === 'agent.send' ? (await client.call(method, { target: { kind: 'agent-session', agentSessionId: 'recipient-agent' },
        text: 'Original retained body', execution: 'immediate', operationId: 'original-device-send', messageId: 'original-device-message' })).inputReceipt!
        : method === 'agent.input.rejoin' ? await client.call(method, { ref: prior!.ref })
        : decodeHostedValue((await client.call('runtime.invoke', { fence: f.fence, consumerId: 'original-rejoin-consumer',
          invocation: invocation({ method: 'rejoinAgentInputWaiting', args: [{ ref: prior!.ref }] }) })).value) as AgentInputSubmissionReceipt
      expect(receipt).toMatchObject({ persistence: 'confirmed', status: 'waiting', ref: { waitGeneration: prior ? 2 : 1 } })
      if (prior) expect(receipt.key).toEqual(prior.key)
      await paused
      const pending = Reflect.get(f.client, 'inputWaitingRecipients').get('recipient-agent').pending as Promise<void>
      await authority.revoke(device.deviceId); proceed(); await pending
      expect(await f.client.inspectAgentInput({ key: receipt.key })).toMatchObject({ ref: receipt.ref, status: 'waiting', admission: null,
        control: { state: 'enabled', waiting: { phase: 'authorization', reason: 'author-authorization-needed' } } })
      expect(f.inner.kernel.input).not.toHaveBeenCalled(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { proceed(); f.inner.kernel.status = originalStatus }
  })

  it.each(['agent.send', 'agent.input.rejoin'] as const)('checks the source author and removes its nonJSON callback before virtual %s forwarding', async method => {
    const f = await hostedFixture(), received = new AgentMuxError('Original receiving Host reached.', 'CONTROL_UNAVAILABLE')
    const forwardRpc = vi.fn(async () => { throw received }), assertCurrent = vi.fn(async () => {})
    const client = Object.assign(f.client, { forwardRpc })
    const service = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client }] }); cleanups.push(() => service.dispose())
    const ref = { key: { kind: 'prompt' as const, agentSessionId: 'recipient-agent', expectedRun: { runId: 'run-recipient-agent' }, submissionId: 'original-input' }, waitGeneration: 1 }
    const context = { principal: { kind: 'device' as const, id: 'source-host:original-device' }, assertCurrent }
    const call = () => method === 'agent.send' ? service.call(method, { target: { kind: 'agent-session', agentSessionId: 'recipient-agent' },
      text: 'Original forwarded body', operationId: 'original-control', messageId: 'original-message', execution: 'immediate' }, context)
      : service.call(method, { ref }, context)
    await expect(call()).rejects.toBe(received)
    expect(assertCurrent).toHaveBeenCalledOnce(); expect(forwardRpc).toHaveBeenCalledOnce()
    const forwarded = forwardRpc.mock.calls[0] as unknown as [string, unknown, Record<string, unknown>]
    expect(forwarded[0]).toBe(method); expect(forwarded[2]).not.toHaveProperty('assertCurrent')
    expect(JSON.stringify(forwarded[1])).not.toContain('assertCurrent')
    assertCurrent.mockRejectedValueOnce(new AgentMuxError('The original source device was revoked.', 'CONTROL_PERMISSION_DENIED'))
    await expect(call()).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    expect(forwardRpc).toHaveBeenCalledOnce(); expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  })
})
