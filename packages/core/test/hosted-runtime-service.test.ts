import { fixtureEpoch as reshapeFixtureEpoch } from './helpers/fixture-values.js'
import { fixturePath } from './helpers/fixture-values.js'
import { describe, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxError } from '../src/errors.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { RECONNECT_MAX_ATTEMPTS } from '../src/ctxmux-reconnect.js'
import type { AgentMuxAgentSession, AgentMuxClientEvent, AgentMuxRunAttachment, AgentSessionHistoryObservation } from '../src/types.js'
import { AgentMuxHostedRuntimeService as SourceHostedService } from '../src/hosted-runtime-service.js'
import { connectHostedAgentMux as SourceConnectHosted } from '../src/hosted-client.js'
import type { AgentMuxHostedClient, AgentMuxHostedRpcPort } from '../src/hosted-client-contract.js'
import { hostedTestOwner, hostedTestFence as fence, logicalHostedEvents } from './helpers/hosted-runtime-port.js'
import { hostedTransfer, encodeHostedValue, decodeHostedValue } from '../src/hosted-value.js'
const connectHostedAgentMux: typeof SourceConnectHosted = process.env.AGENTMUX_TEST_CLIENT_ENTRY
  ? (await import(/* @vite-ignore */ process.env.AGENTMUX_TEST_CLIENT_ENTRY)).connectHostedAgentMux : SourceConnectHosted
const AgentMuxHostedRuntimeService: typeof SourceHostedService = process.env.AGENTMUX_TEST_SERVICE_ENTRY
  ? (await import(/* @vite-ignore */ process.env.AGENTMUX_TEST_SERVICE_ENTRY)).AgentMuxHostedRuntimeService : SourceHostedService
type AgentMuxHostedRuntimeService = SourceHostedService


function fixture() {
  const listeners = new Set<(event: AgentMuxClientEvent) => void>()
  const emit = (event: AgentMuxClientEvent) => { for (const listener of listeners) listener(event) }
  const attachment: AgentMuxRunAttachment = { run: {
    nativeService: null,
    runId: 'original-run', kind: 'terminal', providerId: null, executorId: null, agentSessionId: null,
    workspacePath: fixturePath("private-workspace"), pid: 421, state: 'running', cols: 100, rows: 30,
    observedAt: reshapeFixtureEpoch(0, 0, 1), latestOutputBytes: 0, acceptedInputBytes: 0
  }, replay: [], gap: null, terminal: { type: 'not-requested' }, resizeRevision: 0 }
  const readRun = async (ref = { runId: attachment.run.runId }) => ({
    ...attachment, run: { ...attachment.run, runId: ref.runId },
  })
  const core = {
    connect: vi.fn(async () => {}),
    connectRuntime: vi.fn(async () => {}),
    onEvent: vi.fn((listener: (event: AgentMuxClientEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }),
    runtimeIdentity: () => ({ hostId: 'local', instanceId: 'original-daemon', buildIdentity: 'private-fixture', protocolVersion: 1, processId: 123, ownership: 'owned' as const }),
    catalog: () => [], agentSessions: () => [], agentMessageQueuePath: () => fixturePath("original-store/messages.ndjson"),
    async readAgentSessions() { return this.agentSessions() },
    metadata: { pendingIds: () => [], read: async () => {}, retainObservation: () => null, assertRawTerminal: vi.fn(async () => {}),
      resolveRaw: async (id: string): Promise<import('../src/types.js').AgentMuxAgentSession> => (core as unknown as AgentMuxClient).agentSession(id) },
    refreshRunAttachment: vi.fn(readRun), readRunReplay: vi.fn(readRun),
    runtimeProjection: vi.fn(async () => ({ hostId: 'local', subjects: [{ kind: 'terminal', run: attachment.run }] })),
    observeSessionHistory: vi.fn(async (_id: string, _listener: (value: AgentSessionHistoryObservation) => void) => ({ source: { providerId: 'codex', nativeSessionId: 'original-native' }, dispose: vi.fn() })),
    submitAgentPrompt: vi.fn(async (..._args: unknown[]) => {}),
    sessionHistorySources: vi.fn(async () => [{ agentSessionId: 'a123456789012345', providerId: 'codex' }]),
    inspectManagedHooks: vi.fn(async () => ({ status: 'installed' })),
    authorizeAgentCaller: vi.fn(async () => {}), handOff: vi.fn(async () => ({ accepted: true })),
    releaseRunAttachment: vi.fn(async () => {}), stopTerminal: vi.fn(async () => {})
  }
  const service = new AgentMuxHostedRuntimeService(core as unknown as AgentMuxClient, fixturePath("original-store/sessions.json"), () => hostedTestOwner(core as unknown as AgentMuxClient))
  const eventsA: unknown[] = [], eventsB: unknown[] = []
  const subscribe = async (consumerId: string, events: unknown[]) => {
    const subscription = await service.subscribe('runtime.events', { fence, consumerId }, logicalHostedEvents(value => { if ((value as { type?: string }).type === 'snapshot') events.push(value) }))
    await subscription.start?.(); return subscription
  }
  const invoke = (consumerId: string, method: string, args: unknown[]) => service.call('runtime.invoke', { fence, consumerId, invocation: { method, args } })
  const output = (runId: string) => emit({ type: 'terminal-output', run: { runId }, data: 'x', dataBytes: Uint8Array.of(120),
    evidence: { source: 'terminal-output', observedAt: reshapeFixtureEpoch(0, 0, 2), run: { runId }, outputByteRange: { startByte: 0, endByte: 1 } } })
  return { core, service, eventsA, eventsB, subscribe, invoke, output, emit }
}

function rpcPort(service: AgentMuxHostedRuntimeService) {
  const connections: Array<{ method: string; close(error?: Error): Promise<void> }> = []
  const calls: Array<{ method: string; params: unknown; signal: AbortSignal | undefined }> = []
  const port = {
    call: async (method: string, params: unknown, options?: { signal?: AbortSignal }) => {
      const transmitted = JSON.parse(JSON.stringify(params))
      calls.push({ method, params: transmitted, signal: options?.signal })
      return JSON.parse(JSON.stringify(await service.call(method, transmitted, options)))
    },
    subscribe: async (method: string, params: unknown, handlers: {
      onInitial(value: unknown): void; onEvent(value: unknown): void; onEnd?(error?: Error): void; signal?: AbortSignal
    }) => {
      let closed = false
      const server = await service.subscribe(method, params, value => {
        handlers.onEvent(value)
        if (value.type === 'end' && !closed) { closed = true; handlers.onEnd?.() }
      }, handlers.signal ? { signal: handlers.signal } : {})
      const close = async (error = new Error('Private test transport disconnected')) => {
        if (closed) return; closed = true
        await server.dispose(); handlers.onEnd?.(error)
      }
      try { handlers.onInitial(server.initial); await server.start?.() }
      catch (error) { await close(); throw error }
      connections.push({ method, close })
      return { dispose: close }
    }
  } as unknown as AgentMuxHostedRpcPort
  return { port, connections, calls }
}

function watchedEventPort(service: AgentMuxHostedRuntimeService) {
  const bridge = rpcPort(service), subscribe = bridge.port.subscribe
  const leases: Array<{ handlers: Parameters<AgentMuxHostedRpcPort['subscribe']>[2]; dispose: ReturnType<typeof vi.fn> }> = []
  bridge.port.subscribe = (async (method: Parameters<AgentMuxHostedRpcPort['subscribe']>[0], params: Parameters<AgentMuxHostedRpcPort['subscribe']>[1], handlers: Parameters<AgentMuxHostedRpcPort['subscribe']>[2]) => {
    const watch = await subscribe(method, params, handlers)
    const dispose = vi.fn(async () => { await watch.dispose() })
    if (method === 'runtime.events') leases.push({ handlers, dispose })
    return { dispose }
  }) as unknown as AgentMuxHostedRpcPort['subscribe']
  return { ...bridge, leases }
}

describe('Hosted invocation Session observations', () => {
  it('constructs an on-demand reader without a general observation and isolates exact same-Run leases', async () => {
    const f = fixture(), a = rpcPort(f.service), b = rpcPort(f.service)
    const first = await connectHostedAgentMux({ rpc: a.port, connectOnDemand: true })
    const second = await connectHostedAgentMux({ rpc: b.port, connectOnDemand: true })
    const events: AgentMuxClientEvent[] = []
    try {
      first.onRunEvent('original-run', () => {}, { observeMessages: false })
      second.onRunEvent('original-run', event => { events.push(event) }, { observeMessages: false })
      expect(a.calls.concat(b.calls)).toEqual([])
      expect(a.connections.concat(b.connections)).toEqual([])
      await first.attachTerminal('original-run', 0, 'raw')
      await second.attachTerminal('original-run', 0, 'raw')
      await first.releaseRunAttachment({ runId: 'original-run' })
      await first.releaseRunAttachment({ runId: 'never-acquired-run' })
      expect(f.core.releaseRunAttachment).not.toHaveBeenCalled()
      f.output('original-run')
      await vi.waitFor(() => expect(events.some(event => event.type === 'terminal-output')).toBe(true))
      expect(a.connections.concat(b.connections).map(value => value.method)).toEqual(['runtime.attachment-watch', 'runtime.attachment-watch'])
      expect(a.calls.concat(b.calls).every(value => value.method === 'runtime.owner.identity')).toBe(true)
      expect(f.core.refreshRunAttachment).toHaveBeenCalledTimes(1)
      expect(f.core.stopTerminal).not.toHaveBeenCalled()
      await second.releaseRunAttachment({ runId: 'original-run' })
      expect(f.core.releaseRunAttachment).toHaveBeenCalledExactlyOnceWith({ runId: 'original-run' })
    } finally { await first.dispose(); await second.dispose(); await f.service.dispose() }
  })
  it('keeps the existing eager whole-Host connection when on-demand construction is omitted', async () => {
    const f = fixture(), bridge = rpcPort(f.service)
    const client = await connectHostedAgentMux({ rpc: bridge.port })
    try { expect(bridge.connections.map(value => value.method)).toEqual(['runtime.events']) }
    finally { await client.dispose(); await f.service.dispose() }
  })
  async function observationFixture(shape: 'direct' | 'nested') {
    const f = fixture()
    const original: AgentMuxAgentSession = { kind: 'agent', agentSessionId: 'a123456789012345', providerId: 'codex', executorId: 'fixture',
      hostId: 'local', workspacePath: fixturePath('private-workspace'), run: { runId: 'original-run' }, retiredRuns: [], createdAt: reshapeFixtureEpoch(0, 0, 1), updatedAt: reshapeFixtureEpoch(0, 0, 1) }
    const sibling = { ...original, agentSessionId: 'b123456789012345', run: { runId: 'unrelated-run' } }
    let current = original
    const read = vi.fn(async () => {
      // Property order is not a changed Session fact. Each wire receipt is a new object.
      const session = Object.fromEntries(Object.entries(structuredClone(current)).reverse())
      return shape === 'direct' ? session : { session }
    })
    f.core.agentSessions = () => [original, sibling] as never
    Object.assign(f.core, shape === 'direct' ? { inspectAgentCreation: read } : { statusAgent: read })
    const client = await connectHostedAgentMux({ rpc: rpcPort(f.service).port })
    const inspect = () => shape === 'direct' ? client.inspectAgentCreation(original.agentSessionId) : client.statusAgent(original.agentSessionId)
    const events: AgentMuxClientEvent[] = []
    client.onEvent(event => { if (event.type === 'agent-session') events.push(event) })
    return { ...f, client, original, sibling, events, read, inspect,
      replace: (session: AgentMuxAgentSession) => { current = session },
      dispose: async () => { await client.dispose(); await f.service.dispose() } }
  }

  it.each(['direct', 'nested'] as const)('keeps repeated unchanged %s Session receipts quiet while preserving the exact cached identity', async shape => {
    const f = await observationFixture(shape)
    try {
      await f.inspect(); await f.inspect()
      expect(f.read).toHaveBeenCalledTimes(2)
      expect(f.events).toEqual([])
      expect(f.client.agentSessions()).toEqual([f.original, f.sibling])
      expect(f.core.stopTerminal).not.toHaveBeenCalled()
      expect(f.core.submitAgentPrompt).not.toHaveBeenCalled()
    } finally { await f.dispose() }
  })

  it.each(['direct', 'nested'] as const)('publishes changed nested facts from %s receipts without relying on updatedAt and preserves real Host events', async shape => {
    const f = await observationFixture(shape)
    try {
      const changed: AgentMuxAgentSession = { ...f.original,
        nativeHandle: { kind: 'provider', providerId: f.original.providerId, sessionId: 'same-original-native', transcriptPath: fixturePath('private-workspace/native.jsonl') } }
      expect(changed.updatedAt).toBe(f.original.updatedAt)
      f.replace(changed)
      await f.inspect()
      expect(f.events).toEqual([{ type: 'agent-session', session: changed }])
      expect(f.client.agentSession(f.original.agentSessionId)).toEqual(changed)
      expect(f.client.agentSession(f.sibling.agentSessionId)).toEqual(f.sibling)
      await f.inspect()
      expect(f.events).toHaveLength(1)
      // A real owner publication remains an event even when a read already observed its value.
      f.emit({ type: 'agent-session', session: changed })
      await vi.waitFor(() => expect(f.events).toHaveLength(2))
      expect(f.events[1]).toEqual({ type: 'agent-session', session: changed })
    } finally { await f.dispose() }
  })

  it('settles a Goal-like status-read observer instead of feeding an unchanged receipt back into its next read', async () => {
    const f = await observationFixture('nested')
    const rereads: Promise<unknown>[] = []
    // The private bound makes an actual broken implementation fail finitely.
    const release = f.client.onEvent(event => {
      if (event.type === 'agent-session' && event.session.agentSessionId === f.original.agentSessionId && rereads.length < 8) rereads.push(f.inspect())
    })
    try {
      await f.inspect()
      await Promise.all(rereads)
      expect(f.read).toHaveBeenCalledTimes(1)
      expect(rereads).toEqual([])
      const changed = { ...f.original, updatedAt: reshapeFixtureEpoch(0, 0, 2) }
      f.replace(changed); f.emit({ type: 'agent-session', session: changed })
      await vi.waitFor(() => expect(rereads).toHaveLength(1))
      await Promise.all(rereads)
      expect(f.read).toHaveBeenCalledTimes(2)
      expect(f.events).toEqual([{ type: 'agent-session', session: changed }])
      expect(f.client.agentSession(f.original.agentSessionId).run).toEqual(f.original.run)
      expect(f.core.stopTerminal).not.toHaveBeenCalled()
      expect(f.core.submitAgentPrompt).not.toHaveBeenCalled()
    } finally { release(); await Promise.allSettled(rereads); await f.dispose() }
  })
})

describe('failed Hosted event lease release', () => {
  const original = { kind: 'agent', agentSessionId: 'a123456789012345', providerId: 'codex', executorId: 'codex',
    hostId: 'local', workspacePath: fixturePath("private-workspace"), run: { runId: 'original-run' }, retiredRuns: [], createdAt: reshapeFixtureEpoch(0, 0, 1), updatedAt: reshapeFixtureEpoch(0, 0, 1) }
  const corrupt = (handlers: Parameters<AgentMuxHostedRpcPort['subscribe']>[2], shape: string) => {
    if (shape === 'repeated-initial') {
      for (const data of hostedTransfer({ kind: 'initial', value: {} }, 'repeated-initial')) handlers.onEvent({ type: 'snapshot', data })
    } else handlers.onEvent({ type: 'snapshot', data: { transferId: 'invalid-order', index: 1, dataBase64: 'e30=', final: true } })
  }

  it('does not admit a late identity into a disposed consumer when its borrowed port finishes after cancellation', async () => {
    const f = fixture(), bridge = rpcPort(f.service)
    const call = bridge.port.call
    let finish!: () => void
    bridge.port.call = (async (...args: Parameters<AgentMuxHostedRpcPort['call']>) => {
      if (args[0] === 'runtime.owner.identity') await new Promise<void>(resolve => { finish = resolve })
      return await call(...args)
    }) as AgentMuxHostedRpcPort['call']
    const client = await connectHostedAgentMux({ rpc: bridge.port, waitForReady: false })
    const events = vi.fn(); client.onEvent(events)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    await client.dispose()
    finish()
    await vi.waitFor(() => expect(bridge.calls).toHaveLength(1))
    await Promise.resolve(); await Promise.resolve()
    expect(client.runtimeOwnerIdentity()).toBeNull()
    expect(bridge.connections).toEqual([]); expect(events).not.toHaveBeenCalled()
    expect(f.core.stopTerminal).not.toHaveBeenCalled()
    await f.service.dispose()
  })

  it.each(['repeated-initial', 'invalid-transfer-order'])('releases %s once and restores observation without replaying input or disturbing another consumer', async shape => {
    const f = fixture(), bridge = watchedEventPort(f.service)
    f.core.agentSessions = () => [original] as never
    const client = await connectHostedAgentMux({ rpc: bridge.port, consumerId: 'consumer-a' })
    const sibling = await connectHostedAgentMux({ rpc: bridge.port, consumerId: 'consumer-b' })
    const events: AgentMuxClientEvent[] = []
    client.onEvent(event => events.push(event))
    try {
      await client.submitAgentPrompt({ agentSessionId: original.agentSessionId, expectedRun: original.run,
        prompt: 'one explicit task', operationId: 'original-input', afterSubmissionId: null })
      const old = bridge.leases[0]!
      corrupt(old.handlers, shape)
      expect(client.agentSessions()).toEqual([original])
      expect(client.runtimeOwnerIdentity()?.availability, 'failed observation does not revoke the authenticated control owner').toBe('connected')
      await vi.waitFor(() => expect(old.dispose).toHaveBeenCalledTimes(1))
      await vi.waitFor(() => expect(client.runtimeOwnerIdentity()?.availability).toBe('connected'))
      await vi.waitFor(() => expect(bridge.leases).toHaveLength(3))
      expect(events.filter(event => event.type === 'session-observation-state').map(event => event.observation.state)).toEqual(['unavailable', 'ready'])
      expect(events.filter(event => event.type === 'connection-state')).toEqual([])
      expect(bridge.leases[1]!.dispose).not.toHaveBeenCalled()
      await expect(sibling.runtimeProjection()).resolves.toMatchObject({ hostId: 'local' })
      expect(f.core.submitAgentPrompt).toHaveBeenCalledTimes(1)
      expect(f.core.stopTerminal).not.toHaveBeenCalled()
      for (const data of hostedTransfer({ kind: 'event', event: { type: 'run-removed', agentSessionId: original.agentSessionId,
        run: original.run, evidence: { source: 'user', observedAt: reshapeFixtureEpoch(0, 0, 3) } } }, 'stale-removal')) old.handlers.onEvent({ type: 'snapshot', data })
      old.handlers.onEnd?.(new Error('Late old lease callback'))
      expect(client.agentSessions()).toEqual([original])
      expect(client.runtimeOwnerIdentity()?.availability).toBe('connected')
      expect(old.dispose).toHaveBeenCalledTimes(1)
      await client.submitAgentPrompt({ agentSessionId: original.agentSessionId, expectedRun: original.run,
        prompt: 'second explicit task', operationId: 'next-input', afterSubmissionId: 'original-input' })
      expect(f.core.submitAgentPrompt).toHaveBeenCalledTimes(2)
      expect(bridge.calls.filter(call => call.method === 'runtime.invoke' && (call.params as { invocation: { method: string } }).invocation.method === 'submitAgentPrompt')).toHaveLength(2)
    } finally { await client.dispose(); await sibling.dispose(); await f.service.dispose() }
  })

  it('releases a failed late-acquired handle once when its callbacks failed before subscribe returned', async () => {
    const f = fixture(), bridge = watchedEventPort(f.service), subscribe = bridge.port.subscribe
    let finish!: () => void, first = true
    bridge.port.subscribe = (async (...args: Parameters<AgentMuxHostedRpcPort['subscribe']>) => {
      const watch = await subscribe(...args)
      if (first) { first = false; await new Promise<void>(resolve => { finish = resolve }) }
      return watch
    }) as AgentMuxHostedRpcPort['subscribe']
    const client = await connectHostedAgentMux({ rpc: bridge.port, consumerId: 'consumer-a', waitForReady: false })
    try {
      await vi.waitFor(() => expect(bridge.leases).toHaveLength(1))
      const old = bridge.leases[0]!
      corrupt(old.handlers, 'repeated-initial')
      expect(old.dispose).not.toHaveBeenCalled()
      const admission = client.connect()
      finish()
      await expect(admission).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
      expect(old.dispose).toHaveBeenCalledTimes(1)
      await client.connect()
      old.handlers.onEnd?.(new Error('Late old end'))
      expect(client.runtimeOwnerIdentity()?.availability).toBe('connected')
      expect(old.dispose).toHaveBeenCalledTimes(1)
      expect(f.core.stopTerminal).not.toHaveBeenCalled(); expect(f.core.submitAgentPrompt).not.toHaveBeenCalled()
    } finally { await client.dispose(); await f.service.dispose() }
  })

  it('shares one release between a failure callback and the final admission check', async () => {
    const f = fixture(), bridge = watchedEventPort(f.service), subscribe = bridge.port.subscribe
    let first = true
    bridge.port.subscribe = ((...args: Parameters<AgentMuxHostedRpcPort['subscribe']>) => subscribe(...args).then(watch => {
      if (first) {
        first = false
        queueMicrotask(() => queueMicrotask(() => corrupt(bridge.leases[0]!.handlers, 'repeated-initial')))
      }
      return watch
    })) as AgentMuxHostedRpcPort['subscribe']
    const client = await connectHostedAgentMux({ rpc: bridge.port, consumerId: 'consumer-a', waitForReady: false })
    try {
      await expect(client.connect()).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
      expect(bridge.leases[0]!.dispose).toHaveBeenCalledTimes(1)
      await client.connect()
      expect(client.runtimeOwnerIdentity()?.availability).toBe('connected')
      expect(bridge.leases[0]!.dispose).toHaveBeenCalledTimes(1)
    } finally { await client.dispose(); await f.service.dispose() }
  })

  it('does not reopen or release twice when disconnect and disposal follow the failed callback', async () => {
    const f = fixture(), bridge = watchedEventPort(f.service)
    const client = await connectHostedAgentMux({ rpc: bridge.port, consumerId: 'consumer-a' })
    try {
      corrupt(bridge.leases[0]!.handlers, 'invalid-transfer-order')
      client.disconnect()
      await client.dispose()
      await vi.waitFor(() => expect(bridge.leases[0]!.dispose).toHaveBeenCalledTimes(1))
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(bridge.leases).toHaveLength(1)
      expect(f.core.stopTerminal).not.toHaveBeenCalled(); expect(f.core.submitAgentPrompt).not.toHaveBeenCalled()
    } finally { await client.dispose(); await f.service.dispose() }
  })
})

describe('semantic Host observation consumers', () => {
  it('delivers the current publication failure to a late Hosted listener and clears only that fact on recovery', async () => {
    const f = fixture(), state = { state: 'unavailable' as const, diagnostic: { code: 'ENOSPC', message: 'The original publication is under pressure.' } }
    f.service.publishControlEndpointState(state)
    const bridge = rpcPort(f.service), client = await connectHostedAgentMux({ rpc: bridge.port })
    try {
      const first: AgentMuxClientEvent[] = [], late: AgentMuxClientEvent[] = []
      client.onEvent(event => { if (event.type === 'control-endpoint-state') first.push(event) })
      await vi.waitFor(() => expect(first).toMatchObject([{ ...state, type: 'control-endpoint-state' }]))
      client.onEvent(event => { if (event.type === 'control-endpoint-state') late.push(event) })
      expect(first).toHaveLength(1)
      await vi.waitFor(() => expect(late).toMatchObject([{ ...state, type: 'control-endpoint-state' }]))
      f.service.publishControlEndpointState({ state: 'available' })
      await vi.waitFor(() => expect(late).toHaveLength(2))
      expect(late[1]).toMatchObject({ type: 'control-endpoint-state', state: 'available' })
      expect(client.runtimeOwnerIdentity()?.availability).toBe('connected')
      expect(f.core.stopTerminal).not.toHaveBeenCalled()
    } finally { await client.dispose(); await f.service.dispose() }
  })
  it('contains invalid publication evidence within the observation while retaining the healthy Hosted lease', async () => {
    const f = fixture(), bridge = rpcPort(f.service), client = await connectHostedAgentMux({ rpc: bridge.port }), events: AgentMuxClientEvent[] = []
    try {
      client.onEvent(event => events.push(event))
      f.emit({ type: 'control-endpoint-state', state: 'unavailable', diagnostic: { code: 'ENOSPC', message: 'Untrusted fact' }, evidence: { source: 'run-process', observedAt: reshapeFixtureEpoch(0, 0, 1) } } as AgentMuxClientEvent)
      await vi.waitFor(() => expect(events).toMatchObject([{ type: 'agent-error', code: 'CONTROL_PROTOCOL_ERROR' }]))
      expect(client.runtimeOwnerIdentity()?.availability).toBe('connected')
      await expect(client.runtimeProjection()).resolves.toMatchObject({ hostId: 'local' })
      expect(f.core.stopTerminal).not.toHaveBeenCalled()
    } finally { await client.dispose(); await f.service.dispose() }
  })
  it('reports an invalid JS callback on the actual Hosted observation path while healthy consumers continue', async () => {
    const f = fixture(), bridge = rpcPort(f.service)
    const client = await connectHostedAgentMux({ rpc: bridge.port, consumerId: 'consumer-a' })
    const diagnostic = vi.fn(), invalid = vi.fn(() => Promise.resolve()), events: AgentMuxClientEvent[] = []
    client.onEvent(invalid as unknown as (event: AgentMuxClientEvent) => void, { onError: diagnostic })
    client.onEvent(event => { events.push(event) })
    try {
      const observation: AgentMuxClientEvent = { type: 'process-state', run: { runId: 'original-run' }, state: 'running', pid: 421, evidence: { source: 'run-process', observedAt: reshapeFixtureEpoch(0, 0, 2) } }
      f.emit(observation)
      await vi.waitFor(() => expect(events.filter(event => event.type === 'process-state' && event.evidence.observedAt >= 2)).toHaveLength(1))
      f.emit({ ...observation, evidence: { ...observation.evidence, observedAt: reshapeFixtureEpoch(0, 0, 3) } })
      await vi.waitFor(() => expect(events.filter(event => event.type === 'process-state' && event.evidence.observedAt >= 2)).toHaveLength(2))
      expect(invalid).toHaveBeenCalledOnce()
      expect(diagnostic).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'CLIENT_EVENT_LISTENER_ASYNC' }))
      expect(events.filter(event => event.type === 'process-state' && event.evidence.observedAt >= 2)).toHaveLength(2)
      expect(events.filter(event => event.type === 'agent-error' && event.code === 'CLIENT_EVENT_LISTENER_ASYNC')).toHaveLength(1)
      expect(client.runtimeOwnerIdentity()?.availability).toBe('connected')
      expect(f.core.stopTerminal).not.toHaveBeenCalled()
    } finally { await client.dispose(); await f.service.dispose() }
  })

  it('recovers the original Core after its actual bounded reconnect has exhausted, on the next explicit Hosted business retry', async () => {
    const core = new AgentMuxClient({ store: new AgentMuxMemoryAgentSessionStore() })
    let connected = false, unavailable = false, connectionLost!: () => void
    const run = { nativeService: null, runId: 'original-run', lifecycleOperationId: null, program: fixturePath("private-agent"), args: [],
      workspacePath: fixturePath("private-workspace"), pid: 421, state: { type: 'running' as const },
      cols: 100, rows: 30, latestOutputBytes: 12, firstAvailableByte: 0, acceptedInputBytes: 0 }
    const kernel = {
      isConnected: () => connected,
      connect: vi.fn(async () => { if (unavailable) throw new Error('Private ctxmux connection unavailable'); connected = true }),
      resetConnection: vi.fn(() => { connected = false }), disconnect: vi.fn(() => { connected = false }),
      identity: () => ({ buildIdentity: 'private-ctxmux', protocolVersion: 1, daemonInstanceId: 'original-daemon' }),
      list: vi.fn(async () => [run]), onEvent: () => () => {}, onError: () => () => {},
      onConnectionLost: (listener: () => void) => { connectionLost = listener; return () => {} },
      onConnectionAvailable: () => () => {},
      stop: vi.fn(async () => {})
    }
    // The Core connect/open/reconnect/requireConnected code stays real; only its Runtime collaborator is controlled.
    Object.assign(core, { kernel, reconnectSleep: async () => {} })
    const service = new AgentMuxHostedRuntimeService(core, null, () => hostedTestOwner(core))
    const facts: unknown[] = []
    const consumer = await service.subscribe('runtime.events', { fence, consumerId: 'consumer-a' }, logicalHostedEvents(value => { facts.push(value) })); await consumer.start?.()
    try {
      await core.connect()
      unavailable = true; connected = false; connectionLost()
      await vi.waitFor(() => expect(facts).toContainEqual(expect.objectContaining({ data: { event: expect.objectContaining({ type: 'connection-state', state: 'retrying' }) } })))
      await vi.waitFor(() => expect(kernel.connect).toHaveBeenCalledTimes(1 + RECONNECT_MAX_ATTEMPTS))
      await expect(core.listRuns()).rejects.toMatchObject({ code: 'CTXMUX_DISCONNECTED' })
      unavailable = false
      const result = await service.call('runtime.invoke', { fence, consumerId: 'consumer-a', invocation: { method: 'listRuns', args: [] } })
      expect(decodeHostedValue(result)).toEqual({ value: [expect.objectContaining({ runId: 'original-run', pid: 421, state: 'running' })] })
      expect(kernel.connect).toHaveBeenCalledTimes(2 + RECONNECT_MAX_ATTEMPTS)
      expect(kernel.list).toHaveBeenCalledTimes(2) // Exact list reads no longer repeat whole Session recovery.
      expect(kernel.stop.mock.calls).toEqual([])
    } finally { await consumer.dispose(); await service.dispose(); await core.dispose() }
  })
  it('preserves original offline history, Hook and authority methods without demanding a Runtime connection', async () => {
    const f = fixture(), events = await f.subscribe('consumer-a', f.eventsA)
    f.core.connect.mockRejectedValue(new Error('Private ctxmux unavailable'))
    expect(await f.invoke('consumer-a', 'sessionHistorySources', [])).toEqual({ value: [{ agentSessionId: 'a123456789012345', providerId: 'codex' }] })
    expect(await f.invoke('consumer-a', 'inspectManagedHooks', ['codex', {}])).toEqual({ value: { status: 'installed' } })
    await f.invoke('consumer-a', 'authorizeAgentCaller', [{ agentSessionId: 'a123456789012345', capability: 'original' }])
    expect(await f.invoke('consumer-a', 'handOff', [{}])).toEqual({ value: { accepted: true } })
    expect(f.core.connect.mock.calls).toEqual([])
    expect(f.core.sessionHistorySources).toHaveBeenCalledTimes(1)
    expect(f.core.inspectManagedHooks).toHaveBeenCalledTimes(1)
    expect(f.core.authorizeAgentCaller).toHaveBeenCalledTimes(1)
    expect(f.core.handOff).toHaveBeenCalledTimes(1)
    await events.dispose(); await f.service.dispose()
  })
  it('cancels the exact request but retains invocation authority when only its event reader closes', async () => {
    for (const interruption of ['cancelled', 'closed'] as const) {
      const f = fixture(), events = await f.subscribe('consumer-a', f.eventsA), controller = new AbortController()
      let finish!: () => void
      f.core.connect.mockImplementationOnce(async () => await new Promise<void>(resolve => { finish = resolve }))
      const pending = f.service.call('runtime.invoke', { fence, consumerId: 'consumer-a', invocation: { method: 'submitAgentPrompt', args: [{}] } }, { signal: controller.signal })
      await vi.waitFor(() => expect(f.core.connect).toHaveBeenCalledTimes(1))
      if (interruption === 'cancelled') controller.abort(new Error('Original private request cancelled'))
      else await events.dispose()
      finish()
      if (interruption === 'cancelled') await expect(pending).rejects.toThrow('Original private request cancelled')
      else {
        const outcome = await pending.then(value => ({ value }), error => ({ error }))
        expect(outcome, 'closing observation does not cancel an independently authorized request').toHaveProperty('value')
      }
      expect(f.core.submitAgentPrompt).toHaveBeenCalledTimes(interruption === 'cancelled' ? 0 : 1)
      expect(f.core.stopTerminal.mock.calls).toEqual([])
      await events.dispose(); await f.service.dispose()
    }
  })
  it('acquires an exact Agent attachment while general Session observation is unavailable', async () => {
    const f = fixture(), bridge = rpcPort(f.service), subscribe = bridge.port.subscribe
    const original = { kind: 'agent', agentSessionId: 'a123456789012345', providerId: 'codex', executorId: 'codex', hostId: 'local', workspacePath: fixturePath("private-workspace"), run: { runId: 'original-run' }, retiredRuns: [], createdAt: reshapeFixtureEpoch(0, 0, 1), updatedAt: reshapeFixtureEpoch(0, 0, 1) }
    Object.assign(f.core, { agentSession: (id: string) => { expect(id).toBe(original.agentSessionId); return original } })
    const attachment = await f.core.readRunReplay(original.run)
    f.core.refreshRunAttachment.mockResolvedValue({ ...attachment, run: { ...attachment.run, kind: 'agent', agentSessionId: original.agentSessionId } })
    bridge.port.subscribe = (async (...args: Parameters<AgentMuxHostedRpcPort['subscribe']>) => {
      if (args[0] === 'runtime.events') throw new Error('Private general observation unavailable')
      return await subscribe(...args)
    }) as AgentMuxHostedRpcPort['subscribe']
    const client = await connectHostedAgentMux({ rpc: bridge.port, waitForReady: false })
    try {
      expect((await client.reattachAgent(original.agentSessionId)).attachment.run).toMatchObject({ runId: 'original-run', state: 'running' })
      await client.releaseRunAttachment(original.run)
      expect(f.core.releaseRunAttachment).toHaveBeenCalledExactlyOnceWith(original.run)
      expect(f.core.stopTerminal).not.toHaveBeenCalled()
    } finally { await client.dispose(); await f.service.dispose() }
  })
  it('rejects a replay whose observed Session no longer matches the exact reader', async () => {
    const f = fixture(), run = { runId: 'original-run' }, agentSessionId = 'original-agent'
    Object.assign(f.core, { agentSession: () => ({ run, agentSessionId }) })
    const attachment = await f.core.readRunReplay(run)
    f.core.readRunReplay.mockResolvedValue({ ...attachment, run: { ...attachment.run, kind: 'agent', agentSessionId: 'different-agent' } })
    const emit = vi.fn()
    try {
      await expect(f.service.subscribe('runtime.replay-watch', { fence, consumerId: 'original-reader',
        target: { kind: 'agent-session', agentSessionId, ...run }, afterByte: 0, view: 'raw' }, emit))
        .rejects.toMatchObject({ code: 'RUN_KIND_MISMATCH' })
      expect(emit).not.toHaveBeenCalled()
      expect(f.core.releaseRunAttachment).not.toHaveBeenCalled()
    } finally { await f.service.dispose() }
  })
  it('shares one Core attachment and releasing one viewer retains the other and the healthy Run', async () => {
    const f = fixture()
    const first = await f.subscribe('consumer-a', f.eventsA), second = await f.subscribe('consumer-b', f.eventsB)
    await f.invoke('consumer-a', 'attachTerminal', ['original-run', 0, 'terminal'])
    await f.invoke('consumer-b', 'attachTerminal', ['original-run', 0, 'raw'])
    expect(f.core.refreshRunAttachment).toHaveBeenCalledTimes(1)
    expect(f.core.readRunReplay).toHaveBeenCalledTimes(1)
    const state: AgentMuxClientEvent = { type: 'process-state', run: { runId: 'original-run' }, state: 'running', pid: 421,
      evidence: { source: 'run-process', observedAt: reshapeFixtureEpoch(0, 0, 2), run: { runId: 'original-run' } } }
    f.emit(state)
    await new Promise(resolve => setImmediate(resolve))
    const fact = encodeHostedValue({ type: 'snapshot', data: { event: state } })
    expect(f.eventsA, 'one consumer receives each related semantic state once').toEqual([fact])
    expect(f.eventsB, 'one consumer receives each related semantic state once').toEqual([fact])
    f.eventsA.length = 0; f.eventsB.length = 0
    f.output('unrelated-run')
    expect(f.eventsA).toEqual([]); expect(f.eventsB).toEqual([])
    await first.dispose()
    expect(f.core.releaseRunAttachment).not.toHaveBeenCalled()
    f.output('original-run')
    expect(f.eventsA).toEqual([])
    expect(f.eventsB).toHaveLength(1)
    expect(decodeHostedValue(f.eventsB[0])).toMatchObject({ type: 'snapshot', data: { event: { dataBytes: Uint8Array.of(120) } } })
    await second.dispose()
    expect(f.core.releaseRunAttachment).toHaveBeenCalledExactlyOnceWith({ runId: 'original-run' })
    expect(f.core.stopTerminal).not.toHaveBeenCalled()
    await f.service.dispose()
  })
  it('retains existing consumer ownership when an explicit refresh fails', async () => {
    const f = fixture(), first = await f.subscribe('consumer-a', f.eventsA)
    await f.invoke('consumer-a', 'attachTerminal', ['original-run'])
    f.core.refreshRunAttachment.mockRejectedValueOnce(new Error('Refresh handshake timeout'))
    await expect(f.invoke('consumer-a', 'refreshRunAttachment', [{ runId: 'original-run' }])).rejects.toThrow('timeout')
    f.output('original-run')
    expect(f.eventsA).toHaveLength(1)
    expect(f.core.stopTerminal).not.toHaveBeenCalled()
    await first.dispose(); expect(f.core.releaseRunAttachment).toHaveBeenCalledOnce()
    await f.service.dispose()
  })
  it('removes the closed destination while retaining control during its observation release', async () => {
    const f = fixture(), first = await f.subscribe('consumer-a', f.eventsA)
    await f.invoke('consumer-a', 'attachTerminal', ['original-run'])
    let finish!: () => void
    f.core.releaseRunAttachment.mockImplementationOnce(async () => await new Promise<void>(resolve => { finish = resolve }))
    const draining = first.dispose()
    await vi.waitFor(() => expect(f.core.releaseRunAttachment).toHaveBeenCalledTimes(1))
    try {
      await expect(f.invoke('consumer-a', 'submitAgentPrompt', [{}])).resolves.toBeDefined()
      expect(f.core.submitAgentPrompt).toHaveBeenCalledTimes(1)
      f.output('original-run'); expect(f.eventsA).toEqual([])
      expect(f.core.stopTerminal).not.toHaveBeenCalled()
    } finally { finish(); await draining; await f.service.dispose() }
  })
  it('refuses an unattached consumer, another event owner and functions outside the public finite methods', async () => {
    const f = fixture()
    await expect(f.invoke('consumer-a', 'attachTerminal', ['original-run'])).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    expect(await f.service.releaseConsumer('consumer-a')).toBe(false)
    const first = await f.subscribe('consumer-a', f.eventsA)
    await expect(f.subscribe('consumer-a', f.eventsB)).rejects.toMatchObject({ code: 'CONTROL_OWNER_BUSY' })
    await expect(f.invoke('consumer-a', 'dispose', [])).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
    expect(f.core.refreshRunAttachment).not.toHaveBeenCalled()
    expect(f.eventsA).toEqual([])
    await first.dispose(); await f.service.dispose()
  })
  it.each([false, true])('prunes a cancelled pending history observer and releases its late handle once (throwing=%s)', async throwing => {
    const f = fixture(), controller = new AbortController()
    let finish!: (observer: Awaited<ReturnType<typeof f.core.observeSessionHistory>>) => void
    f.core.observeSessionHistory.mockImplementationOnce(async () => await new Promise(resolve => { finish = resolve }))
    // The source Core event publisher is the real service's diagnostic destination.
    const diagnostics: unknown[] = []
    const healthy = await f.subscribe('consumer-healthy', diagnostics)
    const bridge = rpcPort(f.service)
    const pending = bridge.port.subscribe('runtime.history-watch', { fence, consumerId: 'consumer-opening',
      agentSessionId: 'a123456789012345', options: {} }, { signal: controller.signal,
      onInitial: () => {}, onEvent: () => {}, onEnd: () => {} }).catch(error => error)
    await vi.waitFor(() => expect(f.core.observeSessionHistory).toHaveBeenCalledOnce())
    controller.abort(new AgentMuxError('Original history reader cancelled.', 'CONTROL_CANCELLED'))
    expect(await pending).toMatchObject({ code: 'CONTROL_CANCELLED' })
    expect(await f.service.releaseConsumer('consumer-opening')).toBe(false)
    const dispose = vi.fn(() => { if (throwing) throw new Error('Original late history release failed') })
    finish({ source: { providerId: 'codex', nativeSessionId: 'original-native' }, dispose })
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
    if (throwing) await vi.waitFor(() => expect(diagnostics).toMatchObject([{ type: 'snapshot', data: { event: {
      type: 'agent-error', code: 'HOST_OBSERVATION_RELEASE_UNCONFIRMED', message: expect.stringContaining('Original late history release failed')
    } } }]))
    else expect(diagnostics).toEqual([])
    expect(f.core.stopTerminal).not.toHaveBeenCalled()
    await healthy.dispose(); await f.service.dispose()
    expect(dispose).toHaveBeenCalledOnce()
  })
  it('releases a history handle once when cancellation races its fulfilled admission', async () => {
    const f = fixture(), controller = new AbortController(), dispose = vi.fn()
    let finish!: () => void
    const acquired = new Promise<Awaited<ReturnType<typeof f.core.observeSessionHistory>>>(resolve => {
      finish = () => resolve({ source: { providerId: 'codex', nativeSessionId: 'original-native' }, dispose })
    })
    // Queue cancellation directly after the original promise becomes fulfilled,
    // before the outer awaited admission can publish its handle.
    void acquired.then(() => controller.abort(new AgentMuxError('Original observer cancelled.', 'CONTROL_CANCELLED')))
    f.core.observeSessionHistory.mockImplementationOnce(() => acquired)
    const pending = f.service.subscribe('runtime.history-watch', { fence, consumerId: 'consumer-racing',
      agentSessionId: 'a123456789012345', options: {} }, () => {}, { signal: controller.signal }).catch(error => error)
    await vi.waitFor(() => expect(f.core.observeSessionHistory).toHaveBeenCalledOnce())
    finish()
    expect(await pending).toMatchObject({ code: 'CONTROL_CANCELLED' })
    expect(dispose).toHaveBeenCalledOnce()
    expect(await f.service.releaseConsumer('consumer-racing')).toBe(false)
    await f.service.dispose()
    expect(dispose).toHaveBeenCalledOnce()
  })
  it('prunes a cancelled replay-only opening without acquiring or detaching a live attachment', async () => {
    const f = fixture(), controller = new AbortController()
    const attachment = await f.core.readRunReplay(); f.core.readRunReplay.mockClear()
    let finish!: (value: Awaited<ReturnType<typeof f.core.readRunReplay>>) => void
    f.core.readRunReplay.mockImplementationOnce(async () => await new Promise(resolve => { finish = resolve }))
    const pending = f.service.subscribe('runtime.replay-watch', { fence, consumerId: 'consumer-replay',
      target: { kind: 'terminal-run', runId: 'original-run' }, afterByte: 0, view: 'raw' }, () => {}, { signal: controller.signal }).catch(error => error)
    await vi.waitFor(() => expect(f.core.readRunReplay).toHaveBeenCalledOnce())
    controller.abort(new AgentMuxError('Original replay reader cancelled.', 'CONTROL_CANCELLED'))
    expect(await pending).toMatchObject({ code: 'CONTROL_CANCELLED' })
    expect(await f.service.releaseConsumer('consumer-replay')).toBe(false)
    finish(attachment)
    await Promise.resolve(); await Promise.resolve()
    expect(f.core.refreshRunAttachment).not.toHaveBeenCalled(); expect(f.core.releaseRunAttachment).not.toHaveBeenCalled(); expect(f.core.stopTerminal).not.toHaveBeenCalled()
    await f.service.dispose()
  })
  it('releases a cancelled direct attachment invocation while preserving its independent event consumer', async () => {
    const f = fixture(), controller = new AbortController(), events = await f.subscribe('consumer-direct', f.eventsA)
    const attachment = await f.core.refreshRunAttachment()
    let finish!: () => void
    f.core.refreshRunAttachment.mockClear()
    f.core.refreshRunAttachment.mockImplementationOnce(async () => await new Promise(resolve => { finish = () => resolve(attachment) }))
    const pending = f.service.call('runtime.invoke', { fence, consumerId: 'consumer-direct',
      invocation: { method: 'attachTerminal', args: ['original-run'] } }, { signal: controller.signal }).catch(error => error)
    await vi.waitFor(() => expect(f.core.refreshRunAttachment).toHaveBeenCalledOnce())
    controller.abort(new AgentMuxError('Original direct attachment reader cancelled.', 'CONTROL_CANCELLED'))
    expect(await pending).toMatchObject({ code: 'CONTROL_CANCELLED' })
    await expect(f.invoke('consumer-direct', 'submitAgentPrompt', [{}])).resolves.toBeDefined()
    expect(f.core.submitAgentPrompt).toHaveBeenCalledOnce()
    await events.dispose()
    expect(await f.service.releaseConsumer('consumer-direct')).toBe(false)
    finish()
    await vi.waitFor(() => expect(f.core.releaseRunAttachment).toHaveBeenCalledExactlyOnceWith({ runId: 'original-run' }))
    expect(f.core.stopTerminal).not.toHaveBeenCalled()
    await f.service.dispose()
  })
  it('validates durable Store identity before exposing a confirmed Hosted client', async () => {
    const f = fixture()
    const port = rpcPort(f.service).port
    await expect(connectHostedAgentMux({ rpc: port, expectedStorePath: fixturePath("foreign-store/sessions.json") })).rejects.toMatchObject({ code: 'CONTROL_OWNER_BUSY' })
    expect(f.core.refreshRunAttachment).not.toHaveBeenCalled()
    expect(f.core.stopTerminal).not.toHaveBeenCalled()
    await f.service.dispose()
  })
  it('keeps original byte arrays and optional tuple values across JSON', () => {
    const value = { args: [undefined, Uint8Array.of(0, 127, 128, 255)], replay: [{ startByte: 10, endByte: 14, dataBytes: Uint8Array.of(0, 127, 128, 255) }] }
    expect(decodeHostedValue(JSON.parse(JSON.stringify(encodeHostedValue(value))))).toEqual(value)
  })
  it('uses terminal retirement facts to remove the exact Session cache while retaining unrelated Sessions', async () => {
    const f = fixture(), bridge = rpcPort(f.service)
    const original = { kind: 'agent', agentSessionId: 'a123456789012345', providerId: 'codex', executorId: 'codex',
      hostId: 'local', workspacePath: fixturePath("private-workspace"), run: { runId: 'original-run' }, retiredRuns: [], createdAt: reshapeFixtureEpoch(0, 0, 1), updatedAt: reshapeFixtureEpoch(0, 0, 1) }
    f.core.agentSessions = () => [original, { ...original, agentSessionId: 'b123456789012345', run: { runId: 'unrelated-run' } }] as never
    const client = await connectHostedAgentMux({ rpc: bridge.port })
    expect(client.agentSessions().map(value => value.agentSessionId)).toEqual(['a123456789012345', 'b123456789012345'])
    f.emit({ type: 'connection-state', state: 'lost', observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' }, evidence: { source: 'agentmux', observedAt: reshapeFixtureEpoch(0, 0, 2) } })
    expect(client.agentSessions().map(value => value.agentSessionId)).toEqual(['a123456789012345', 'b123456789012345'])
    f.emit({ type: 'run-removed', agentSessionId: 'a123456789012345', run: { runId: 'original-run' }, evidence: { source: 'user', observedAt: reshapeFixtureEpoch(0, 0, 3) } })
    await vi.waitFor(() => expect(client.agentSessions().map(value => value.agentSessionId)).toEqual(['b123456789012345']))
    await client.dispose(); await f.service.dispose()
  })
  it('reconfirms process facts for a conversation-only consumer when Host observation reconnects', async () => {
    const f = fixture(), bridge = rpcPort(f.service)
    const client = await connectHostedAgentMux({ rpc: bridge.port })
    const events: AgentMuxClientEvent[] = []
    client.onEvent(value => events.push(value))
    await bridge.connections[0]!.close()
    await client.connect()
    expect(events.filter(value => value.type === 'process-state')).toEqual([expect.objectContaining({ type: 'process-state', run: { runId: 'original-run' }, state: 'running', pid: 421 })])
    expect(f.core.refreshRunAttachment).not.toHaveBeenCalled()
    await client.dispose(); await f.service.dispose()
  })
  it('scopes a failed endpoint retry to its connection and preserves a real Agent error with the same code and message', async () => {
    const f = fixture(), bridge = rpcPort(f.service), client = await connectHostedAgentMux({ rpc: bridge.port })
    const events: AgentMuxClientEvent[] = [], message = 'An actual transport and Agent can share this diagnostic text'
    client.onEvent(event => events.push(event))
    f.emit({ type: 'agent-error', agentSessionId: 'a123456789012345', code: 'RUNTIME_UNAVAILABLE', message,
      evidence: { source: 'agentmux', observedAt: reshapeFixtureEpoch(0, 0, 2), run: { runId: 'original-run' } } })
    await vi.waitFor(() => expect(events.filter(event => event.type === 'agent-error')).toHaveLength(1))
    await bridge.connections[0]!.close(new AgentMuxError(message, 'RUNTIME_UNAVAILABLE'))
    const retryCall = vi.spyOn(bridge.port, 'subscribe').mockRejectedValueOnce(new AgentMuxError(message, 'RUNTIME_UNAVAILABLE'))
    await vi.waitFor(() => expect(retryCall).toHaveBeenCalledOnce())
    expect(events).toContainEqual(expect.objectContaining({ type: 'session-observation-state', observation: {
      state: 'unavailable', hasSnapshot: true, diagnostic: { code: 'RUNTIME_UNAVAILABLE', message: expect.stringContaining(message) } } }))
    expect(events.filter(event => event.type === 'connection-state')).toEqual([])
    await client.connect()
    expect(events, 'endpoint failure cannot append or overwrite a real Agent error').toContainEqual(expect.objectContaining({ type: 'agent-error',
      agentSessionId: 'a123456789012345', code: 'RUNTIME_UNAVAILABLE', message }))
    expect(events.filter(event => event.type === 'agent-error')).toHaveLength(1)
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'session-observation-state', observation: { state: 'ready', hasSnapshot: true } })))
    expect(f.core.stopTerminal).not.toHaveBeenCalled()
    await client.dispose(); await f.service.dispose()
  })
  it('settles an initial unconfirmed endpoint on its first successful observation without inventing Agent facts', async () => {
    const f = fixture(), bridge = rpcPort(f.service), events: AgentMuxClientEvent[] = []
    let reject!: (error: Error) => void
    vi.spyOn(bridge.port, 'call').mockImplementationOnce(async () => await new Promise((_, no) => { reject = no }))
    const client = await connectHostedAgentMux({ rpc: bridge.port, waitForReady: false })
    client.onEvent(event => events.push(event)); reject(new AgentMuxError('Original initial endpoint is unconfirmed', 'RUNTIME_UNAVAILABLE'))
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'session-observation-state', observation: { state: 'unavailable', hasSnapshot: false, diagnostic: expect.objectContaining({ code: 'RUNTIME_UNAVAILABLE' }) } })))
    await client.connect()
    await vi.waitFor(() => expect(events.filter(event => event.type === 'session-observation-state').map(event => event.observation.state), 'the initial directory read recovers').toEqual(['unavailable', 'ready']))
    expect(events.filter(event => event.type === 'agent-error')).toEqual([])
    expect(f.core.stopTerminal).not.toHaveBeenCalled(); expect(f.core.submitAgentPrompt).not.toHaveBeenCalled()
    await client.dispose(); await f.service.dispose()
  })
  it('releases a late ended event lease and reconnects without letting its old callbacks overwrite the new observation', async () => {
    const f = fixture(), bridge = rpcPort(f.service)
    const original = { kind: 'agent', agentSessionId: 'a123456789012345', providerId: 'codex', executorId: 'codex',
      hostId: 'local', workspacePath: fixturePath("private-workspace"), run: { runId: 'original-run' }, retiredRuns: [], createdAt: reshapeFixtureEpoch(0, 0, 1), updatedAt: reshapeFixtureEpoch(0, 0, 1) }
    f.core.agentSessions = () => [original] as never
    const nativeSubscribe = bridge.port.subscribe
    let finish!: () => void, first = true
    let oldHandlers!: Parameters<AgentMuxHostedRpcPort['subscribe']>[2]
    bridge.port.subscribe = (async (method: Parameters<AgentMuxHostedRpcPort['subscribe']>[0], params: Parameters<AgentMuxHostedRpcPort['subscribe']>[1], handlers: Parameters<AgentMuxHostedRpcPort['subscribe']>[2]) => {
      const watch = await nativeSubscribe(method, params, handlers)
      if (method === 'runtime.events' && first) {
        first = false; oldHandlers = handlers
        await new Promise<void>(resolve => { finish = resolve })
      }
      return watch
    }) as AgentMuxHostedRpcPort['subscribe']
    const client = await connectHostedAgentMux({ rpc: bridge.port, consumerId: 'consumer-a', waitForReady: false })
    await vi.waitFor(() => expect(bridge.connections.map(value => value.method)).toEqual(['runtime.events']))
    await bridge.connections[0]!.close()
    finish()
    await expect(client.connect()).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    expect(client.agentSessions()).toEqual([original])
    await client.connect()
    expect(bridge.connections.map(value => value.method)).toEqual(['runtime.events', 'runtime.events'])
    for (const data of hostedTransfer({ kind: 'event', event: { type: 'run-removed', agentSessionId: original.agentSessionId,
      run: original.run, evidence: { source: 'user', observedAt: reshapeFixtureEpoch(0, 0, 3) } } }, 'late-old-epoch')) oldHandlers.onEvent({ type: 'snapshot', data })
    oldHandlers.onEnd?.(new Error('Old private stream repeated its late end callback'))
    expect(client.agentSessions()).toEqual([original])
    await client.connect()
    expect(bridge.connections.map(value => value.method)).toEqual(['runtime.events', 'runtime.events'])
    expect(f.core.stopTerminal.mock.calls).toEqual([])
    await client.dispose()
    expect(await f.service.call('runtime.release-consumer', { fence, consumerId: 'consumer-a' })).toEqual({ released: false })
    await f.service.dispose()
  })
  it('retains a releasable confirmed Host lease and exact Core input while a process-projection read is unconfirmed', async () => {
    const f = fixture(), bridge = rpcPort(f.service)
    const original = { kind: 'agent', agentSessionId: 'a123456789012345', providerId: 'codex', executorId: 'codex',
      hostId: 'local', workspacePath: fixturePath("private-workspace"), run: { runId: 'original-run' }, retiredRuns: [], createdAt: reshapeFixtureEpoch(0, 0, 1), updatedAt: reshapeFixtureEpoch(0, 0, 1) }
    f.core.agentSessions = () => [original] as never
    f.core.runtimeProjection.mockRejectedValueOnce(new Error('Private process-projection handshake timeout'))
    const client = await connectHostedAgentMux({ rpc: bridge.port, consumerId: 'consumer-a' })
    expect(client.agentSessions()).toEqual([original])
    expect(bridge.connections.map(value => value.method)).toEqual(['runtime.events'])
    await client.submitAgentPrompt({ agentSessionId: original.agentSessionId, expectedRun: original.run, prompt: 'exact original request',
      operationId: 'submission-original', afterSubmissionId: null })
    const requestSignal = bridge.calls.at(-1)!.signal
    expect(requestSignal).toBeInstanceOf(AbortSignal)
    expect(f.core.submitAgentPrompt.mock.calls).toEqual([[{ agentSessionId: original.agentSessionId,
      expectedRun: original.run, prompt: 'exact original request', operationId: 'submission-original', afterSubmissionId: null,
      signal: requestSignal }, { requestSignal }]])
    const events: AgentMuxClientEvent[] = []
    client.onEvent(value => events.push(value))
    await bridge.connections[0]!.close()
    f.core.runtimeProjection.mockRejectedValueOnce(new Error('Private process-projection handshake timeout'))
    await client.connect()
    expect(events.filter(value => value.type === 'process-state')).toEqual([])
    await vi.waitFor(() => expect(events.filter(value => value.type === 'agent-error')).toContainEqual(expect.objectContaining({ code: 'CONTROL_UNAVAILABLE',
      message: expect.stringContaining('current process projection is unconfirmed') })))
    expect(f.core.submitAgentPrompt).toHaveBeenCalledTimes(1)
    await client.dispose()
    expect(await f.service.call('runtime.release-consumer', { fence, consumerId: 'consumer-a' })).toEqual({ released: false })
    expect(f.core.stopTerminal).not.toHaveBeenCalled()
    await f.service.dispose()
  })
  it('restores an admitted history watch on its original native identity without repeating any write', async () => {
    const f = fixture(), bridge = rpcPort(f.service)
    const client = await connectHostedAgentMux({ rpc: bridge.port })
    const observations: unknown[] = []
    const observer = await client.observeSessionHistory('a123456789012345', value => observations.push(value), {})
    expect(observer.source).toEqual({ providerId: 'codex', nativeSessionId: 'original-native' })
    expect(f.core.observeSessionHistory).toHaveBeenCalledTimes(1)
    await bridge.connections.find(value => value.method === 'runtime.history-watch')!.close()
    await vi.waitFor(() => expect(f.core.observeSessionHistory).toHaveBeenCalledTimes(2))
    expect(observations).toContainEqual({ kind: 'invalidated', agentSessionId: 'a123456789012345', source: observer.source })
    expect(f.core.submitAgentPrompt).not.toHaveBeenCalled()
    observer.dispose(); await client.dispose(); await f.service.dispose()
  })
  it('ends only a confirmed changed history source and never resumes it on general reconnect', async () => {
    const f = fixture(), bridge = rpcPort(f.service), release = vi.fn()
    f.core.observeSessionHistory.mockResolvedValue({ source: { providerId: 'codex', nativeSessionId: 'original-native' }, dispose: release })
    const client = await connectHostedAgentMux({ rpc: bridge.port }), observations: AgentSessionHistoryObservation[] = []
    const observer = await client.observeSessionHistory('a123456789012345', value => observations.push(value), {})
    const notify = f.core.observeSessionHistory.mock.calls[0]![1]
    notify({ kind: 'unavailable', agentSessionId: 'a123456789012345', source: observer.source,
      code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED', message: 'Private original source was replaced.' })
    await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1))
    await bridge.connections.find(value => value.method === 'runtime.events')!.close()
    await client.connect()
    expect(f.core.observeSessionHistory).toHaveBeenCalledTimes(1)
    notify({ kind: 'invalidated', agentSessionId: 'a123456789012345', source: observer.source! })
    expect(observations.map(value => value.kind)).toEqual(['unavailable'])
    expect(f.core.submitAgentPrompt).not.toHaveBeenCalled()
    observer.dispose(); await client.dispose(); await f.service.dispose()
  })
  it('retains the original history identity and window when a reconnect offers a different native source', async () => {
    const f = fixture(), bridge = rpcPort(f.service), released = [vi.fn(), vi.fn()]
    let opened = 0
    f.core.observeSessionHistory.mockImplementation(async () => {
      const index = opened++
      return { source: { providerId: 'codex', nativeSessionId: index ? 'foreign-native' : 'original-native' }, dispose: released[index]! }
    })
    const client = await connectHostedAgentMux({ rpc: bridge.port }), observations: unknown[] = []
    const observer = await client.observeSessionHistory('a123456789012345', value => observations.push(value), {})
    await bridge.connections.find(value => value.method === 'runtime.history-watch')!.close()
    await vi.waitFor(() => expect(f.core.observeSessionHistory).toHaveBeenCalledTimes(2))
    expect(observer.source).toEqual({ providerId: 'codex', nativeSessionId: 'original-native' })
    expect(observations, 'a foreign native source cannot replace the original history window').toContainEqual(expect.objectContaining({ kind: 'unavailable',
      source: observer.source, code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' }))
    expect(observations.filter(value => (value as { kind: string }).kind === 'invalidated')).toEqual([])
    expect(released.map(release => release.mock.calls.length)).toEqual([1, 1])
    expect(f.core.submitAgentPrompt).not.toHaveBeenCalled(); expect(f.core.stopTerminal).not.toHaveBeenCalled()
    observer.dispose(); await client.dispose(); await f.service.dispose()
  })
  it('retains independent history admission when only the general reader closes', async () => {
    const f = fixture(), events = await f.subscribe('consumer-a', f.eventsA)
    let resolve!: (value: { source: { providerId: string; nativeSessionId: string }; dispose: ReturnType<typeof vi.fn> }) => void
    const source = { providerId: 'codex', nativeSessionId: 'original-native' }, release = vi.fn()
    f.core.observeSessionHistory.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    const historyEvents: unknown[] = []
    const admitting = f.service.subscribe('runtime.history-watch', { fence, consumerId: 'consumer-a', agentSessionId: 'a123456789012345' }, value => { historyEvents.push(value) })
    await events.dispose()
    expect(f.core.observeSessionHistory.mock.calls[0]![0]).toBe('a123456789012345')
    f.core.observeSessionHistory.mock.calls[0]![1]({ kind: 'invalidated', agentSessionId: 'a123456789012345', source })
    resolve({ source, dispose: release })
    const admitted = await admitting
    expect(f.core.observeSessionHistory).toHaveBeenCalledTimes(1)
    expect(release).not.toHaveBeenCalled()
    await admitted.dispose(); expect(release).toHaveBeenCalledTimes(1)
    expect(historyEvents).toEqual([{ type: 'end', data: { reason: 'consumer-released' } }])
    await f.service.dispose()
  })
  it('passes request cancellation into the existing Prompt contract without inventing read option fields', async () => {
    const f = fixture(), events = await f.subscribe('consumer-a', f.eventsA), controller = new AbortController()
    await f.service.call('runtime.invoke', { fence, consumerId: 'consumer-a', invocation: { method: 'submitAgentPrompt', args: [{
      agentSessionId: 'a123456789012345', expectedRun: { runId: 'original-run' }, prompt: 'original prompt',
      operationId: 'submission-original', afterSubmissionId: null
    }] } }, { signal: controller.signal })
    expect(f.core.submitAgentPrompt.mock.calls).toEqual([[{ agentSessionId: 'a123456789012345', expectedRun: { runId: 'original-run' },
      prompt: 'original prompt', operationId: 'submission-original', afterSubmissionId: null, signal: controller.signal },
    { requestSignal: controller.signal }]])
    await events.dispose(); await f.service.dispose()
  })

  it('preserves legitimate signal data in the actual typed createAgent call and ordered bytes across a JSON boundary', async () => {
    const f = fixture(), bridge = rpcPort(f.service)
    const create = vi.fn(async (input: Parameters<AgentMuxHostedClient['createAgent']>[0]) => ({
      kind: 'agent' as const, agentSessionId: 'a123456789012345', providerId: input.providerId, executorId: input.executorId,
      hostId: 'local', workspacePath: input.workspacePath, run: { runId: 'original-run' }, retiredRuns: [], createdAt: reshapeFixtureEpoch(0, 0, 1), updatedAt: reshapeFixtureEpoch(0, 0, 1)
    }))
    Object.assign(f.core, { createAgent: create })
    const client = await connectHostedAgentMux({ rpc: bridge.port })
    const input: Parameters<AgentMuxHostedClient['createAgent']>[0] = {
      providerId: 'codex', executorId: 'codex', workspacePath: fixturePath("private-workspace"), injectAgentMuxGuide: false,
      env: { signal: 'ordinary environment value', ABORT_SIGNAL: 'also ordinary' }, args: ['--literal', 'signal']
    }
    await client.createAgent(input)
    expect(create.mock.calls).toEqual([[input]])
    const data = { signal: 'ordinary data', nested: { signal: ['ordinary', undefined] },
      args: [undefined, Uint8Array.of(0, 128, 255), undefined, 'operation-original'],
      replay: [{ startByte: 17, endByte: 20, dataBytes: Uint8Array.of(0, 128, 255) }] }
    expect(decodeHostedValue(JSON.parse(JSON.stringify(encodeHostedValue(data))))).toEqual(data)
    await client.dispose(); await f.service.dispose()
  })

  it('takes Prompt and history cancellation only from their existing exact SDK fields and preserves the complete intent tuple', async () => {
    const f = fixture(), bridge = rpcPort(f.service), controller = new AbortController()
    const client = await connectHostedAgentMux({ rpc: bridge.port })
    const prompt: Parameters<AgentMuxHostedClient['submitAgentPrompt']>[0] = {
      agentSessionId: 'a123456789012345', operationId: 'prompt-operation-original', expectedRun: { runId: 'original-run' },
      afterSubmissionId: 'predecessor-original', prompt: 'original whole intent', signal: controller.signal
    }
    await client.submitAgentPrompt(prompt)
    expect(bridge.calls).toEqual([
      { method: 'runtime.owner.identity', params: {}, signal: expect.any(AbortSignal) },
      { method: 'runtime.invoke', params: { fence, consumerId: expect.any(String), invocation: { method: 'runtimeProjection', args: [{ retainedTerminalRunIds: [] }] } }, signal: expect.any(AbortSignal) },
      { method: 'runtime.invoke', params: { fence, consumerId: expect.any(String), invocation: { method: 'submitAgentPrompt', args: [{ agentSessionId: prompt.agentSessionId,
        operationId: prompt.operationId, expectedRun: prompt.expectedRun, afterSubmissionId: prompt.afterSubmissionId, prompt: prompt.prompt }] } }, signal: expect.any(AbortSignal) }
    ])
    const requestSignal = bridge.calls.at(-1)!.signal
    expect(requestSignal).toBeInstanceOf(AbortSignal)
    expect(f.core.submitAgentPrompt.mock.calls).toEqual([[{ ...prompt, signal: requestSignal }, { requestSignal }]])
    const watches: Array<{ options: unknown; signal: AbortSignal | undefined }> = []
    const subscribe = bridge.port.subscribe
    bridge.port.subscribe = ((method: Parameters<AgentMuxHostedRpcPort['subscribe']>[0], params: Parameters<AgentMuxHostedRpcPort['subscribe']>[1], handlers: Parameters<AgentMuxHostedRpcPort['subscribe']>[2]) => {
      if (method === 'runtime.history-watch') watches.push({ options: 'options' in params ? params.options : undefined, signal: handlers.signal })
      return subscribe(method, params, handlers)
    }) as AgentMuxHostedRpcPort['subscribe']
    const observer = await client.observeSessionHistory(prompt.agentSessionId, () => {}, { signal: controller.signal })
    expect(watches).toEqual([{ options: {}, signal: expect.any(AbortSignal) }])
    expect(f.core.observeSessionHistory.mock.calls[0]).toEqual([prompt.agentSessionId, expect.any(Function), { signal: expect.any(AbortSignal) }])
    controller.abort()
    expect(bridge.calls[2]!.signal!.aborted).toBe(true)
    expect(watches[0]!.signal!.aborted).toBe(true)
    observer.dispose(); await client.dispose(); await f.service.dispose()
  })

  it('forwards the original typed refresh operation identity without adding one to an attach or reattach', async () => {
    const f = fixture(), bridge = rpcPort(f.service), client = await connectHostedAgentMux({ rpc: bridge.port })
    await client.attachTerminal('original-run', 11, 'raw')
    await client.refreshRunAttachment({ runId: 'original-run' }, 22, 'terminal', 'refresh-operation-original')
    expect(f.core.refreshRunAttachment.mock.calls).toEqual([
      [{ runId: 'original-run' }, 11, 'raw'],
      [{ runId: 'original-run' }, 22, 'terminal', 'refresh-operation-original']
    ])
    await client.releaseRunAttachment({ runId: 'original-run' })
    await client.refreshRunAttachment({ runId: 'original-run' }, 33, 'terminal', 'refresh-first-lease-original')
    expect(f.core.refreshRunAttachment, 'a first refresh lease preserves its original operation identity').toHaveBeenLastCalledWith(
      { runId: 'original-run' }, 33, 'terminal', 'refresh-first-lease-original')
    await client.dispose(); await f.service.dispose()
  })

  it('isolates a failing synchronous or asynchronous reader while delivering both Runs output, resize and semantic facts to the healthy reader', async () => {
    for (const failure of ['synchronous', 'asynchronous'] as const) {
      const f = fixture()
      const broken = vi.fn((_value: unknown): void | Promise<void> => {
        if (failure === 'synchronous') throw new Error('Reader A send failed')
        return Promise.reject(new Error('Reader A asynchronous send failed'))
      })
      const first = await f.service.subscribe('runtime.events', { fence, consumerId: 'consumer-a' }, logicalHostedEvents(broken))
      const second = await f.subscribe('consumer-b', f.eventsB)
      const releaseConsumer = vi.spyOn(f.service, 'releaseConsumer')
      for (const id of ['consumer-a', 'consumer-b']) for (const runId of ['original-run', 'second-run']) {
        await f.invoke(id, 'attachTerminal', [runId])
      }
      await first.start?.()
      expect(() => {
        f.output('original-run'); f.output('second-run')
        f.emit({ type: 'terminal-resized', run: { runId: 'second-run' }, cols: 81, rows: 25, throughByte: 1, resizeRevision: 1 })
        f.emit({ type: 'connection-state', state: 'lost', observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' }, evidence: { source: 'agentmux', observedAt: reshapeFixtureEpoch(0, 0, 4) } })
      }).not.toThrow()
      await vi.waitFor(() => expect(f.eventsB.map(value => decodeHostedValue(value))).toEqual([
        expect.objectContaining({ data: { event: expect.objectContaining({ type: 'terminal-output', run: { runId: 'original-run' }, dataBytes: Uint8Array.of(120) }) } }),
        expect.objectContaining({ data: { event: expect.objectContaining({ type: 'terminal-output', run: { runId: 'second-run' }, dataBytes: Uint8Array.of(120) }) } }),
        expect.objectContaining({ data: { event: expect.objectContaining({ type: 'terminal-resized', run: { runId: 'second-run' }, cols: 81, rows: 25 }) } }),
        expect.objectContaining({ data: { event: expect.objectContaining({ type: 'connection-state', state: 'lost' }) } })
      ]))
      await vi.waitFor(() => expect((f.service as unknown as { consumers: Map<string, unknown> }).consumers.has('consumer-a')).toBe(false))
      expect(releaseConsumer).not.toHaveBeenCalled()
      expect(await f.service.call('runtime.release-consumer', { fence, consumerId: 'consumer-a' })).toEqual({ released: false })
      expect(f.core.releaseRunAttachment.mock.calls).toEqual([])
      f.output('original-run')
      expect(f.eventsB).toHaveLength(5)
      expect(f.core.stopTerminal.mock.calls).toEqual([])
      await first.dispose(); await second.dispose(); await f.service.dispose()
    }
  })

  it('isolates a failed history observation and end callback while retaining the same consumer event reader and other history leases', async () => {
    const f = fixture(), first = await f.subscribe('consumer-a', f.eventsA)
    const callbacks: Array<(value: AgentSessionHistoryObservation) => void> = []
    const releases = [vi.fn(), vi.fn()]
    f.core.observeSessionHistory.mockImplementation(async (_id, listener) => {
      const index = callbacks.length; callbacks.push(listener)
      return { source: { providerId: 'codex', nativeSessionId: 'original-native' }, dispose: releases[index]! }
    })
    const broken = await f.service.subscribe('runtime.history-watch', { fence, consumerId: 'consumer-a', agentSessionId: 'a123456789012345' }, logicalHostedEvents(() => { throw new Error('History A send failed') }))
    const healthy: unknown[] = []
    const second = await f.service.subscribe('runtime.history-watch', { fence, consumerId: 'consumer-a', agentSessionId: 'b123456789012345' }, logicalHostedEvents(value => { healthy.push(value) }))
    await broken.start?.(); await second.start?.()
    expect(() => callbacks[0]!({ kind: 'invalidated', agentSessionId: 'a123456789012345', source: { providerId: 'codex', nativeSessionId: 'original-native' } })).not.toThrow()
    callbacks[1]!({ kind: 'invalidated', agentSessionId: 'b123456789012345', source: { providerId: 'codex', nativeSessionId: 'original-native' } })
    await vi.waitFor(() => expect(releases.map(release => release.mock.calls.length)).toEqual([1, 0]))
    expect(healthy).toEqual([{ type: 'snapshot', data: { observation: { kind: 'invalidated', agentSessionId: 'b123456789012345', source: { providerId: 'codex', nativeSessionId: 'original-native' } } } }])
    f.emit({ type: 'connection-state', state: 'lost', observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' }, evidence: { source: 'agentmux', observedAt: reshapeFixtureEpoch(0, 0, 4) } })
    expect(f.eventsA).toEqual([{ type: 'snapshot', data: { event: { type: 'connection-state', state: 'lost', observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' }, evidence: { source: 'agentmux', observedAt: reshapeFixtureEpoch(0, 0, 4) } } } }])
    await broken.dispose(); await first.dispose()
    expect(releases.map(release => release.mock.calls.length)).toEqual([1, 0])
    callbacks[1]!({ kind: 'invalidated', agentSessionId: 'b123456789012345', source: { providerId: 'codex', nativeSessionId: 'original-native' } })
    await vi.waitFor(() => expect(healthy).toHaveLength(2))
    await second.dispose(); expect(releases.map(release => release.mock.calls.length)).toEqual([1, 1]); await f.service.dispose()
  })
})

describe('transport-authenticated device origin', () => {
  it('binds phone prompt attribution from context and refuses a wire-supplied device', async () => {
    const f = fixture(), subscription = await f.subscribe('consumer-device', f.eventsA)
    const sourceDevice = { hostId: 'original-host', deviceId: 'phone-1', name: 'iPhone' }
    const recordDeviceOperation = vi.fn(async (..._args: unknown[]) => {})
    const args = [{ agentSessionId: 'a123456789012345', expectedRun: { runId: 'original-run' }, operationId: 'phone-prompt', prompt: 'hello', authorHuman: true }]
    try {
      await f.service.call('runtime.invoke', { fence, consumerId: 'consumer-device', invocation: { method: 'submitAgentPrompt', args } }, { sourceDevice, recordDeviceOperation })
      expect(f.core.submitAgentPrompt).toHaveBeenCalledWith({ ...args[0], sourceDevice }, {})
      expect(recordDeviceOperation.mock.calls.map(call => call[3])).toEqual(['unknown', 'confirmed'])
      expect(recordDeviceOperation.mock.calls[0]![4]).toBe('phone-prompt')
      await expect(f.service.call('runtime.invoke', { fence, consumerId: 'consumer-device', invocation: {
        method: 'submitAgentPrompt', args: [{ ...args[0], sourceDevice: { ...sourceDevice, name: 'forged' } }]
      } }, { sourceDevice })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
      expect(f.core.submitAgentPrompt).toHaveBeenCalledTimes(1)
    } finally { await subscription.dispose(); await f.service.dispose() }
  })
})

describe('transport-authenticated human answers', () => {
  // A phone answering a member's permission request is the same human act as answering its
  // question. Only the transport principal can say so; the wire cannot.
  const answer = { agentSessionId: 'a123456789012345', expectedRun: { runId: 'original-run' }, operationId: 'phone-permission',
    response: { kind: 'permission' as const, requestId: 'permission-original', decision: { outcome: 'selected' as const, optionId: 'allow-once' } } }
  it('marks a device permission answer as human, as it does a question reply', async () => {
    const f = fixture(), subscription = await f.subscribe('consumer-answer', f.eventsA)
    const respond = vi.fn(async (..._args: unknown[]) => ({ authorHuman: true }))
    Object.assign(f.core, { respondAgentInteraction: respond })
    try {
      await f.service.call('runtime.invoke', { fence, consumerId: 'consumer-answer', invocation: { method: 'respondAgentInteraction', args: [answer] } },
        { principal: { kind: 'device', id: 'approved-phone' } })
      expect(respond.mock.calls[0]![0]).toMatchObject({ ...answer, authorHuman: true })
    } finally { await subscription.dispose(); await f.service.dispose() }
  })
  it('does not mark an answer without a person or device principal, and refuses one naming an Agent author', async () => {
    const f = fixture(), subscription = await f.subscribe('consumer-answer', f.eventsA)
    const respond = vi.fn(async (..._args: unknown[]) => ({}))
    Object.assign(f.core, { respondAgentInteraction: respond })
    try {
      await f.service.call('runtime.invoke', { fence, consumerId: 'consumer-answer', invocation: { method: 'respondAgentInteraction', args: [answer] } }, {})
      expect(respond.mock.calls[0]![0]).not.toHaveProperty('authorHuman')
      await expect(f.service.call('runtime.invoke', { fence, consumerId: 'consumer-answer', invocation: { method: 'respondAgentInteraction',
        args: [{ ...answer, authorAgentSessionId: 'b123456789012345' }] } }, { principal: { kind: 'device', id: 'approved-phone' } }))
        .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
      expect(respond).toHaveBeenCalledTimes(1)
    } finally { await subscription.dispose(); await f.service.dispose() }
  })
})
