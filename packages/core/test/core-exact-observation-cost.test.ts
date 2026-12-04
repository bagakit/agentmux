import { fixtureEpoch as reshapeFixtureEpoch } from './helpers/fixture-values.js'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentMuxAgentSessionRegistry } from '../src/agent-session-registry.js'
import type { AgentMuxRpcCorePort } from '../src/public-rpc-service.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
const core = await import(/* @vite-ignore */ new URL('../dist/index.js', import.meta.url).href) as typeof import('../src/index.js')
const { AgentMuxRpcService } = await import(/* @vite-ignore */ new URL('../dist/public-rpc-service.js', import.meta.url).href) as typeof import('../src/public-rpc-service.js')
const { AgentMuxControlServer } = await import(/* @vite-ignore */ new URL('../dist/public-rpc-server.js', import.meta.url).href) as typeof import('../src/public-rpc-server.js')
const { connectAgentMuxRpc } = await import(/* @vite-ignore */ new URL('../dist/public-rpc-client.js', import.meta.url).href) as typeof import('../src/public-rpc-client.js')
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs() })
function forwarded(client: InstanceType<typeof core.AgentMuxClient>, forward: () => unknown): AgentMuxRpcCorePort {
  return new Proxy(client, { get(target, property) {
    if (property === 'forwardRpc') return forward
    const value = Reflect.get(target, property); return typeof value === 'function' ? value.bind(target) : value
  } }) as unknown as AgentMuxRpcCorePort
}
async function fixture() {
  const h = await rpcOwnerFixture(['caller', 'recipient'], core)
  h.inner.kernel.identity = () => ({ daemonInstanceId: 'exact-observation-runtime', protocolVersion: 1, buildIdentity: 'private' })
  const metadata = vi.spyOn(h.store, 'readMetadata'), catalog = vi.spyOn(h.store, 'loadMetadata')
  const inventories = vi.spyOn(h.client, 'readAgentSessions')
  const queue = new core.DurableAgentMuxMessageQueue(h.client.agentMessageQueuePath())
  await queue.append({ messageId: 'source', operationId: 'source-operation', createdAt: reshapeFixtureEpoch(0, 0, 1),
    sender: { kind: 'agent-session', agentSessionId: 'caller' }, recipient: { kind: 'agent-session', agentSessionId: 'recipient' },
    senderSessionId: 'caller', senderRunId: 'run-caller', recipientSessionId: 'recipient', recipientRunId: 'run-recipient',
    replyTo: null, threadId: 'thread', correlationId: 'source', workspaceId: null, body: 'Original source' })
  const path = join(h.root, 'exact.sock'), server = new AgentMuxControlServer({ socketPath: path, coreClients: h.coreClients })
  await server.start(); const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path }, credentials: h.credentials })
  const clear = () => { metadata.mockClear(); catalog.mockClear(); inventories.mockClear() }
  const counts = () => ({ metadata: metadata.mock.calls.map(([id]) => id), catalogs: catalog.mock.calls.length, inventories: inventories.mock.calls.length })
  return { ...h, metadata, catalog, inventories, rpc, queue, server, path, clear, counts,
    close: async () => { await rpc.dispose(); await server.stop(); await h.close() } }
}
describe('exact Core status and caller authentication across Hosts', () => {
  it('keeps actual FileStore status and managed CLI reads bounded when one hundred unrelated Sessions are added', async () => {
    const h = await fixture()
    const lookup = vi.spyOn(h.client, 'readAgentSession')
    const env = objectCliEnvironment(h.root, { AGENTMUX_AGENT_SESSION_ID: 'caller', AGENTMUX_AGENT_CAPABILITY: h.capability })
    const observe = async () => {
      h.clear()
      const status = await h.client.statusAgent('recipient')
      expect(status.session.agentSessionId).toBe('recipient'); expect(status.run.runId).toBe('run-recipient')
      expect(status.run.state).toBe('running')
      const statusReads = h.counts()
      expect(statusReads.catalogs).toBe(0); expect(statusReads.inventories).toBe(0)
      expect(statusReads.metadata).toEqual(['recipient'])
      h.clear()
      const cli = await runCompiledObjectCli(['--endpoint', 'unix://' + h.path, 'message', 'read', '--operation-id', 'source-operation'], env)
      expect(cli.code, cli.stderr).toBe(0)
      expect(JSON.parse(cli.stdout).result.message.envelope.body).toBe('Original source')
      const callerReads = h.counts()
      expect(callerReads.catalogs).toBe(0); expect(callerReads.inventories).toBe(0)
      // Ingress and the original message owner each verify the current capability.
      expect(callerReads.metadata).toEqual(['caller', 'caller'])
      expect(lookup).not.toHaveBeenCalled()
      return { statusReads, callerReads }
    }
    try {
      const baseline = await observe(), template = (await h.store.load()).find(session => session.agentSessionId === 'recipient')!
      for (let index = 0; index < 100; index++) await h.store.compareAndSwap(null, { ...template,
        agentSessionId: 'unrelated-' + index, run: { runId: 'unrelated-run-' + index }, hookBindingId: 'unrelated-hook-' + index })
      expect(await observe()).toEqual(baseline)
      expect(h.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await h.close() }
  }, 20_000)

  it('admits one original cold durable binding before status without requiring unrelated metadata', async () => {
    const h = await fixture(), cold = new core.AgentMuxClient({ store: h.store })
    const inner = cold as unknown as typeof h.inner
    inner.connected = true; inner.kernel.isConnected = () => true
    inner.kernel.status = vi.fn(async (id: string) => h.run(id)); inner.kernel.identity = h.inner.kernel.identity
    inner.kernel.stop = vi.fn(async () => ({ disposition: 'graceful' as const }))
    try {
      expect(() => cold.agentSession('recipient')).toThrow('Unknown Agent Session')
      h.catalog.mockRejectedValue(new core.AgentMuxError('Unrelated cold inventory is unavailable.', 'AGENT_SESSION_STORE_READ_UNCONFIRMED'))
      h.clear()
      const status = await cold.statusAgent('recipient')
      expect(status.session).toMatchObject({ agentSessionId: 'recipient', providerId: 'codex', hostId: 'local', run: { runId: 'run-recipient' } })
      expect(status.run).toMatchObject({ runId: 'run-recipient', state: 'running' })
      expect(cold.agentSession('recipient').run.runId).toBe('run-recipient')
      expect(() => cold.agentSession('caller')).toThrow('Unknown Agent Session')
      expect(h.catalog).not.toHaveBeenCalled(); expect(h.inventories).not.toHaveBeenCalled()
      // First admission and the queued status refresh each read only this binding.
      expect(h.counts().metadata).toEqual(['recipient', 'recipient'])
      expect(inner.kernel.stop).not.toHaveBeenCalled(); expect(h.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await cold.dispose(); await h.close() }
  })

  it('keeps a selected healthy status available when unrelated catalog observation fails', async () => {
    const h = await fixture()
    try {
      h.catalog.mockRejectedValue(new core.AgentMuxError('Unrelated inventory is unreadable.', 'AGENT_SESSION_STORE_READ_UNCONFIRMED'))
      const status = await h.client.statusAgent('recipient')
      expect(status.run).toMatchObject({ runId: 'run-recipient', state: 'running' })
      expect((await h.store.readMetadata('recipient'))!.capabilityHash).toBeTruthy()
      expect(status.session).not.toHaveProperty('capabilityHash')
      expect(await h.client.inspectAgentCreation('recipient')).toEqual(status.session)
      expect(h.catalog).not.toHaveBeenCalled()
      expect((await h.rpc.call('message.read', { operationId: 'source-operation' })).message!.envelope.messageId).toBe('source')
      expect(h.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await h.close() }
  })

  it('refreshes the exact durable Run and preserves Provider facts without reading neighboring metadata', async () => {
    const h = await fixture()
    try {
      const original = (await h.store.load()).find(session => session.agentSessionId === 'recipient')!
      await h.store.compareAndSwap(original, { ...original, run: { runId: 'continued-original-session-run' }, retiredRuns: [original.run],
        semanticStatus: { state: 'done', source: 'native-hook', observedAt: reshapeFixtureEpoch(0, 0, 100), stateEnteredAt: reshapeFixtureEpoch(0, 0, 100) }, updatedAt: reshapeFixtureEpoch(0, 0, 101) })
      const neighbor = h.client.agentSession('caller')
      h.clear()
      const current = await h.client.statusAgent('recipient')
      expect(current.session.run.runId).toBe('continued-original-session-run')
      expect(current.run.runId).toBe('continued-original-session-run')
      expect(current.capabilities).toEqual(h.client.catalog().find(provider => provider.id === 'codex')!.capabilities)
      expect(current.observation.semantic).toBe('idle')
      expect(h.client.agentSession('caller')).toEqual(neighbor)
      expect(h.counts().metadata).toEqual(['recipient'])
      expect(h.catalog).not.toHaveBeenCalled(); expect(h.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await h.close() }
  })

  it.each([1, 48])('publishes one isolated status per read with %i retained recovery records', async count => {
    const h = await fixture()
    try {
      const original = (await h.store.readMetadata('recipient'))!
      const continuityOperations: NonNullable<typeof original.continuityOperations> = {}
      for (let index = 0; index < count; index++) {
        const operationId = 'original-attempt-' + index
        continuityOperations[operationId] = { operationId, agentSessionId: original.agentSessionId, trigger: 'standing-maintenance',
          policy: { ...core.DEFAULT_AGENT_CONTINUITY_POLICY, continuationPrompt: 'Unrelated recovery body '.repeat(128) },
          previousRun: original.run, kind: 'unavailable', reason: 'prior-attempt', admittedAt: original.createdAt,
          observedAt: original.updatedAt, rechecks: 0, evidence: { kind: 'agent-session-store' } }
      }
      await h.store.compareAndSwap(original, { ...original, continuityOperations })
      h.clear()
      const resolve = vi.spyOn(h.inner.registry as AgentMuxAgentSessionRegistry, 'resolve')
      let copies = 0
      const clone = globalThis.structuredClone
      const track = vi.spyOn(globalThis, 'structuredClone').mockImplementation((value, options) => {
        if (value && typeof value === 'object' && 'continuityOperations' in value && value.continuityOperations &&
          Object.hasOwn(value.continuityOperations, 'original-attempt-0')) copies++
        return clone(value, options)
      })
      const first = await h.client.statusAgent('recipient')
      first.session.continuityOperations!['original-attempt-0']!.policy.continuationPrompt = 'caller edit'
      first.session.run.runId = 'caller-run'
      const second = await h.client.statusAgent('recipient')
      track.mockRestore()
      expect(second.session.continuityOperations).toEqual(continuityOperations)
      expect(second.session.run).toEqual(original.run)
      second.session.continuityOperations!['original-attempt-0']!.previousRun.runId = 'edited'
      expect(h.client.agentSession('recipient').continuityOperations).toEqual(continuityOperations)
      expect(h.counts()).toEqual({ metadata: ['recipient', 'recipient'], catalogs: 0, inventories: 0 })
      // One registry copy and one public projection per read, regardless of retained recovery history.
      expect(copies).toBe(4)
      expect(resolve.mock.calls.map(([lookup]) => lookup)).toEqual([
        { kind: 'run', run: original.run }, { kind: 'run', run: original.run }
      ])
    } finally { await h.close() }
  })

  it('isolates nested Provider and Runtime observations from status readers', async () => {
    const h = await fixture()
    try {
      const source = h.client.providers.get('codex')
      const catalog = structuredClone(source.catalog)
      catalog.capabilities.promptExecution = { immediate: 'terminal-submit' }
      h.client.providers.replace({ ...source, catalog })
      const nativeService = { revision: 1, owner: { type: 'serving' }, output: { type: 'serving' }, terminalFault: null,
        input: { phase: { type: 'open' }, unsettledCommands: 0, unsettledRequestBytes: 0, writeBlocked: false,
          completedInputBytes: 0, currentSize: { cols: 80, rows: 24 }, activeConfirmedBytes: 0 } }
      h.inner.kernel.status = vi.fn(async (id: string) => ({ ...h.run(id), nativeService }))
      const first = await h.client.statusAgent('recipient')
      first.capabilities.promptExecution!.immediate = 'interrupt-before-input'
      first.run.nativeService!.input.currentSize!.cols = 1
      const second = await h.client.statusAgent('recipient')
      expect([catalog.capabilities.promptExecution.immediate, second.capabilities.promptExecution?.immediate,
        nativeService.input.currentSize.cols, second.run.nativeService?.input.currentSize?.cols]).toEqual(['terminal-submit', 'terminal-submit', 80, 80])
    } finally { await h.close() }
  })

  it.each([
    ['before', 'statusAgent'], ['alongside', 'statusAgent'],
    ['before', 'observeAgentRun'], ['alongside', 'observeAgentRun']
  ] as const)('rejects a Run replacement published %s its pending status reply via %s', async (timing, method) => {
    const h = await fixture()
    try {
      const original = (await h.store.readMetadata('recipient'))!
      const replacement = { runId: 'replacement-run' }
      const entered = Promise.withResolvers<void>(), reply = Promise.withResolvers<ReturnType<typeof h.run>>()
      h.inner.kernel.status = vi.fn(() => { entered.resolve(); return reply.promise })
      const pending = h.client[method]('recipient')
      const rejected = expect(pending).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION_BINDING' })
      await entered.promise
      await h.store.compareAndSwap(original, { ...original, run: replacement, retiredRuns: [...original.retiredRuns, original.run],
        updatedAt: original.updatedAt + 1 })
      const registry = h.inner.registry as AgentMuxAgentSessionRegistry
      const release = () => reply.resolve(h.run(original.run.runId))
      if (timing === 'alongside') {
        // Settle the old Runtime response and the replacement metadata together. The real refresh
        // can publish its new binding between the original Run check and the public projection.
        const read = registry.readStartedResume.bind(registry)
        vi.spyOn(registry, 'readStartedResume').mockImplementationOnce(row => {
          const current = read(row)
          void current.then(release, reply.reject)
          return current
        })
      }
      await registry.refresh('recipient')
      if (timing === 'before') release()
      await rejected
      h.inner.kernel.status = vi.fn(async (id: string) => h.run(id))
      expect(await h.client.observeAgentRun('recipient')).toEqual({ agentSessionId: 'recipient', run: replacement, state: 'running' })
      expect(await h.client.statusAgent('recipient')).toMatchObject({ run: replacement, session: { run: replacement } })
      expect(h.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await h.close() }
  })

  it('keeps the latest same-Run facts across an in-flight status read and preserves the ended Run', async () => {
    const h = await fixture()
    try {
      const original = (await h.store.readMetadata('recipient'))!
      h.inner.kernel.status = vi.fn(async (id: string) => {
        await h.store.compareAndSwap(original, { ...original, updatedAt: original.updatedAt + 1,
          semanticStatus: { state: 'waiting', source: 'native-hook', observedAt: original.updatedAt + 1 } })
        await h.inner.registry.refresh('recipient')
        return h.run(id)
      })
      const observed = await h.client.statusAgent('recipient')
      expect(observed.session.semanticStatus?.state).toBe('waiting')
      expect(observed.observation.semantic).toBe('awaiting-input')
      h.inner.kernel.status = vi.fn(async (id: string) => ({ ...h.run(id), state: { type: 'exited', code: 0, signal: null } }))
      const ended = await h.client.statusAgent('recipient')
      expect(ended.run).toMatchObject({ ...original.run, state: 'exited', exitCode: 0 })
      expect(ended.observation).toMatchObject({ process: 'exited', semantic: 'unknown' })
      expect(ended.session.semanticStatus?.state).toBe('waiting')
      expect(h.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await h.close() }
  })

  it('keeps the original native observer while idle status refreshes only the current binding', async () => {
    const h = await fixture()
    try {
      const original = (await h.store.readMetadata('recipient'))!
      const nativeHandle = { kind: 'provider' as const, providerId: original.providerId, sessionId: 'original-native' }
      await h.store.compareAndSwap(original, { ...original, nativeHandle })
      const observe = vi.fn(async () => ({ dispose() {} }))
      h.client.providers.replace({ ...h.client.providers.get(original.providerId), observeSessionStatus: observe })
      h.clear()
      await h.client.statusAgent('recipient')
      await vi.waitFor(() => expect(observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ nativeHandle })))
      // Starting the native observer independently verifies its original initialization source.
      expect(h.counts().metadata).toEqual(['recipient', 'recipient'])
      h.clear()
      const status = await h.client.statusAgent('recipient')
      expect(status.session).toMatchObject({ run: original.run, nativeHandle })
      expect(h.counts()).toEqual({ metadata: ['recipient'], catalogs: 0, inventories: 0 })
      expect(observe).toHaveBeenCalledOnce()
    } finally { await h.close() }
  })

  it('does not use a cached Run when the durable status target is missing or belongs to another Host', async () => {
    const h = await fixture()
    try {
      const original = (await h.store.readMetadata('recipient'))!
      const before = h.client.agentSession('recipient')
      h.metadata.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...original, hostId: 'other' })
      for (let index = 0; index < 2; index++) {
        await expect(h.client.statusAgent('recipient')).rejects.toMatchObject({ code: 'UNKNOWN_AGENT_SESSION' })
        expect(h.client.agentSession('recipient')).toEqual(before)
      }
      expect(h.inner.kernel.status).not.toHaveBeenCalled()
      expect((await h.client.statusAgent('recipient')).run.runId).toBe(original.run.runId)
      expect(h.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await h.close() }
  })

  it('rejects a different Session stored at the requested key before cold admission or a warm status refresh', async () => {
    const h = await fixture(), cold = new core.AgentMuxClient({ store: h.store })
    const inner = cold as unknown as typeof h.inner
    inner.connected = true; inner.kernel.isConnected = () => true
    inner.kernel.status = vi.fn(async (id: string) => h.run(id)); inner.kernel.identity = h.inner.kernel.identity
    try {
      const { DatabaseSync } = await import('node:sqlite')
      const db = new DatabaseSync(h.store.path)
      const original = h.client.agentSession('recipient'), neighbor = h.client.agentSession('caller')
      try {
        const row = db.prepare("SELECT json FROM sessions WHERE id='recipient'").get()!
        db.exec("UPDATE sessions SET json=(SELECT json FROM sessions WHERE id='caller') WHERE id='recipient'")
        h.clear()
        for (const client of [h.client, cold]) {
          await expect(client.statusAgent('recipient')).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_READ_UNCONFIRMED' })
        }
        await expect(h.client.observeAgentRun('recipient')).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_READ_UNCONFIRMED' })
        db.prepare("UPDATE sessions SET json=json_set(?, '$.hostId', 'other') WHERE id='recipient'").run(row.json!)
        await expect(h.client.observeAgentRun('recipient')).rejects.toMatchObject({ code: 'UNKNOWN_AGENT_SESSION' })
        db.exec("UPDATE sessions SET id='other-id' WHERE id='recipient'")
        await expect(h.client.observeAgentRun('recipient')).rejects.toMatchObject({ code: 'UNKNOWN_AGENT_SESSION' })
        db.exec("UPDATE sessions SET id='recipient' WHERE id='other-id'")
        expect(h.counts()).toEqual({ metadata: ['recipient', 'recipient'], catalogs: 0, inventories: 0 })
        expect(h.inner.kernel.status).not.toHaveBeenCalled()
        expect(inner.kernel.status).not.toHaveBeenCalled()
        expect(cold.agentSessions()).toEqual([])
        for (const session of [original, neighbor]) {
          expect(h.client.resolveAgentSession({ kind: 'run', run: session.run })).toEqual(session)
        }
        db.prepare("UPDATE sessions SET json=? WHERE id='recipient'").run(row.json!)
      } finally { db.close() }
      for (const client of [h.client, cold]) expect((await client.statusAgent('recipient')).run.runId).toBe(original.run.runId)
      expect(h.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await cold.dispose(); await h.close() }
  })

  it('rejects another Run workspace or shared binding while retaining the original healthy identities', async () => {
    const h = await fixture()
    try {
      const before = h.client.agentSession('recipient')
      h.inner.kernel.status = vi.fn(async (id: string) => ({ ...h.run(id), workspacePath: join(h.root, 'wrong-workspace') }))
      await expect(h.client.statusAgent('recipient')).rejects.toMatchObject({ code: 'AGENT_SESSION_RUN_MISMATCH' })
      h.inner.kernel.status = vi.fn(async (id: string) => h.run(id))
      const read = (id: string) => core.AgentMuxFileAgentSessionStore.prototype.readMetadata.call(h.store, id)
      h.metadata.mockImplementation(async id => { const record = await read(id); return id === 'recipient' && record ? { ...record, run: { runId: 'run-caller' } } : record })
      await expect(h.client.statusAgent('recipient')).rejects.toMatchObject({ code: 'AGENT_SESSION_IDENTITY_CONFLICT' })
      expect(h.client.agentSession('recipient')).toEqual(before)
      h.metadata.mockImplementation(read)
      expect((await h.client.statusAgent('recipient')).run.runId).toBe('run-recipient')
      expect((await h.client.statusAgent('caller')).run.state).toBe('running')
      expect(h.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await h.close() }
  })

  it('reauthorizes the exact durable capability and never substitutes a stale cache after a read failure', async () => {
    const h = await fixture()
    try {
      const execute = vi.fn(async () => ({ operation: 'space.ls' as const, catalog: { spaces: [], zones: [], tabs: [], regions: [], bindings: [], locations: [] } }))
      const service = new AgentMuxRpcService({ coreClients: h.coreClients, execute })
      await service.call('space.ls', { target: {} }, { caller: h.credentials })
      await h.rpc.call('message.read', { operationId: 'source-operation' })
      const previous = (await h.store.load()).find(session => session.agentSessionId === 'caller')!
      const nextCapability = core.issueAgentCapability()
      await h.store.compareAndSwap(previous, { ...previous, capabilityHash: core.hashAgentCapability(nextCapability), updatedAt: previous.updatedAt + 1 })
      h.clear()
      await expect(h.rpc.call('message.read', { operationId: 'source-operation' })).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
      await expect(service.call('space.ls', { target: {} }, { caller: h.credentials })).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
      expect(execute).toHaveBeenCalledOnce()
      expect(h.inventories).not.toHaveBeenCalled()
      const current = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path }, credentials: { ...h.credentials, capability: nextCapability } })
      try {
        expect((await current.call('message.read', { operationId: 'source-operation' })).message!.envelope.messageId).toBe('source')
        h.metadata.mockRejectedValueOnce(new core.AgentMuxError('Exact authority read is unconfirmed.', 'AGENT_SESSION_STORE_READ_UNCONFIRMED'))
        await expect(current.call('message.read', { operationId: 'source-operation' })).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_READ_UNCONFIRMED' })
        expect((await current.call('message.read', { operationId: 'source-operation' })).message!.envelope.messageId).toBe('source')
      } finally { await current.dispose() }
      expect(h.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await h.close() }
  })

  it.each(['identity', 'host'] as const)('rejects a mismatched exact authenticated %s returned by a single Host port', async mismatch => {
    const h = await fixture()
    try {
      const original = h.client.agentSession('caller')
      vi.spyOn(h.client, 'authorizeRetainedAgentCaller').mockResolvedValue({ ...original,
        ...(mismatch === 'identity' ? { agentSessionId: 'another-session' } : { hostId: 'another-host' }) })
      await expect(h.rpc.call('message.read', { operationId: 'source-operation' })).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
      expect(h.inventories).not.toHaveBeenCalled(); expect(h.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await h.close() }
  })

  it('keeps exact-only requests out of prefix discovery and rejects a discovered caller alias', async () => {
    const h = await fixture()
    try {
      const alias = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.path }, credentials: { ...h.credentials, agentSessionId: 'call' } })
      try {
        await expect(alias.call('device.link', {})).rejects.toMatchObject({ code: 'UNKNOWN_AGENT_SESSION' })
        expect(h.inventories).not.toHaveBeenCalled()
        await expect(alias.call('message.read', { operationId: 'source-operation' })).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
      } finally { await alias.dispose() }
      expect(h.inventories).toHaveBeenCalled()
    } finally { await h.close() }
  })

  it('authenticates the original local caller without trying its credentials on a namesake remote', async () => {
    const h = await fixture(), other = await rpcOwnerFixture(['caller'], core)
    const forward = vi.fn(), authorize = vi.spyOn(other.client, 'authorizeRetainedAgentCaller')
    const lookup = vi.spyOn(other.client, 'readAgentSession')
    const remote = forwarded(other.client, forward)
    const service = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'remote', client: remote }, ...h.coreClients()] })
    try {
      const read = (caller = h.credentials) => service.call('message.read', { operationId: 'source-operation' }, { caller })
      expect((await read()).message?.envelope.messageId).toBe('source')
      await expect(read(other.credentials)).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
      const original = h.client.agentSession('caller')
      vi.spyOn(h.client, 'authorizeRetainedAgentCaller').mockResolvedValueOnce({ ...original, hostId: 'remote' })
      await expect(read()).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
      expect(lookup).not.toHaveBeenCalled()
      expect(authorize).not.toHaveBeenCalled()
      expect(forward).not.toHaveBeenCalled()
      expect(h.inventories).not.toHaveBeenCalled()
    } finally { await service.dispose(); await other.close(); await h.close() }
  })

  it('rejects duplicate remote caller identities before sending a credential to either Host', async () => {
    const h = await fixture(), other = await rpcOwnerFixture(['caller'], core)
    const forward = vi.fn(), first = vi.spyOn(h.client, 'authorizeRetainedAgentCaller'), second = vi.spyOn(other.client, 'authorizeRetainedAgentCaller')
    const secondInventory = vi.spyOn(other.client, 'readAgentSessions')
    const routes = [h, other].map((owner, index) => ({ hostId: 'remote-' + index, client: forwarded(owner.client, forward) }))
    const service = new AgentMuxRpcService({ coreClients: () => routes })
    try {
      await expect(service.call('message.read', { operationId: 'source-operation' }, { caller: h.credentials })).rejects.toMatchObject({ code: 'AMBIGUOUS_AGENT_SESSION' })
      expect(h.inventories).not.toHaveBeenCalled(); expect(secondInventory).not.toHaveBeenCalled()
      expect(first).not.toHaveBeenCalled(); expect(second).not.toHaveBeenCalled()
      expect(forward).not.toHaveBeenCalled()
      expect(h.inner.kernel.stop).not.toHaveBeenCalled(); expect(other.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await service.dispose(); await other.close(); await h.close() }
  })

  it.each(['local', 'remote-1'])('checks a discovered remote caller once per route alongside %s', async otherHost => {
    const h = await rpcOwnerFixture(['caller'], core), other = await rpcOwnerFixture(['other'], core)
    const forward = vi.fn(), authorize = vi.spyOn(h.client, 'authorizeRetainedAgentCaller')
    const unrelated = vi.spyOn(other.client, 'authorizeRetainedAgentCaller')
    const callerLookup = vi.spyOn(h.client, 'readAgentSession'), otherLookup = vi.spyOn(other.client, 'readAgentSession')
    const routes = [{ hostId: 'remote-0', client: forwarded(h.client, forward) },
      { hostId: otherHost, client: otherHost === 'local' ? other.client : forwarded(other.client, forward) }]
    const coreClients = vi.fn(() => routes)
    const service = new AgentMuxRpcService({ coreClients })
    try {
      const read = () => service.call('device.link', {}, { caller: h.credentials })
      // An authenticated remote cannot administer this ingress device.
      await expect(read()).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
      expect(authorize).toHaveBeenCalledOnce()
      expect(otherLookup.mock.calls).toEqual([['caller']])
      expect(callerLookup.mock.calls).toEqual([['caller']])
      expect(coreClients).toHaveBeenCalledOnce()
      // An exact miss does not remove this route's retained names from prefix discovery.
      await expect(service.call('message.read', { operationId: 'source-operation' },
        { caller: { ...other.credentials, agentSessionId: 'oth' } })).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
      expect(authorize).toHaveBeenCalledOnce()
      authorize.mockResolvedValueOnce({ ...h.client.agentSession('caller'), hostId: routes[0]!.hostId })
      await expect(read()).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
      expect(unrelated).not.toHaveBeenCalled(); expect(forward).not.toHaveBeenCalled()
    } finally { await service.dispose(); await other.close(); await h.close() }
  })

  it.each([true, false])('keeps local credentials away from a namesake remote while ingress is unverified (remote initially present: %s)', async present => {
    const h = await fixture(), other = await rpcOwnerFixture(['caller'], core)
    const forward = vi.fn(), remote = forwarded(other.client, forward)
    const authorize = vi.spyOn(other.client, 'authorizeRetainedAgentCaller')
    const execute = vi.fn(async () => ({ operation: 'space.ls' as const, catalog: { spaces: [], zones: [], tabs: [], regions: [], bindings: [], locations: [] } }))
    let connected = false
    const local = new Proxy(h.client, { get(target, property) {
      if (property === 'runtimeOwnerIdentity') return () => ({ availability: connected ? 'connected' : 'unverified' })
      const value = Reflect.get(target, property); return typeof value === 'function' ? value.bind(target) : value
    } }) as unknown as AgentMuxRpcCorePort
    const routes = [{ hostId: 'remote', client: remote }, { hostId: 'local', client: local }]
    const coreClients = vi.fn(() => routes)
    if (!present) coreClients.mockReturnValueOnce(routes.slice(1))
    const service = new AgentMuxRpcService({ coreClients, execute })
    try {
      const read = () => service.call('message.read', { operationId: 'source-operation' }, { caller: h.credentials })
      const failure = await read().catch(error => error)
      expect(authorize.mock.calls.length).toBe(0)
      expect(failure).toMatchObject({ code: 'RUNTIME_UNAVAILABLE' })
      expect(coreClients).toHaveBeenCalledOnce()
      await service.call('space.ls', { target: {} })
      expect(execute).toHaveBeenCalledOnce()
      connected = true
      expect((await read()).message?.envelope.messageId).toBe('source')
      expect(authorize).not.toHaveBeenCalled(); expect(forward).not.toHaveBeenCalled()
      expect(h.inner.kernel.stop).not.toHaveBeenCalled(); expect(other.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await service.dispose(); await other.close(); await h.close() }
  })

  it('keeps an unverified endpoint unknown instead of authenticating through its cached inventory', async () => {
    const h = await fixture()
    try {
      const authorize = vi.spyOn(h.client, 'authorizeRetainedAgentCaller')
      const unverified = new Proxy(h.client, { get(target, property) {
        if (property === 'runtimeOwnerIdentity') return () => ({ availability: 'unverified' })
        const value = Reflect.get(target, property); return typeof value === 'function' ? value.bind(target) : value
      } }) as unknown as AgentMuxRpcCorePort
      const service = new AgentMuxRpcService({ coreClients: () => [{ hostId: 'local', client: unverified }] })
      await expect(service.call('message.read', { operationId: 'source-operation' }, { caller: h.credentials })).rejects.toMatchObject({ code: 'RUNTIME_UNAVAILABLE' })
      expect(authorize).not.toHaveBeenCalled(); expect(h.inner.kernel.stop).not.toHaveBeenCalled()
    } finally { await h.close() }
  })
})
