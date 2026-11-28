import { afterEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import type { AgentMuxRuntimeOwnerIdentity } from '../src/hosted-client-contract.js'
import type { AgentMuxRpcResult } from '../src/public-rpc.js'
import type { AgentMuxRpcCoreClient } from '../src/public-rpc-service.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const qualification = process.env.AGENTMUX_TEST_COLLABORATION_SCOPE === 'discovery-hosted'
const entry = qualification ? process.env.AGENTMUX_TEST_COLLABORATION_CORE : undefined
const cliEntry = qualification ? process.env.AGENTMUX_TEST_COLLABORATION_CLI : undefined
if (qualification && (!entry || !cliEntry)) throw new Error('Hosted discovery qualification requires the fresh compiled Core and CLI.')
const core = entry
  ? await import(/* @vite-ignore */ entry) as typeof import('../src/index.js')
  : await import('../src/index.js')
const { AgentMuxHostedRuntimeService } = entry
  ? await import(/* @vite-ignore */ new URL('hosted-runtime-service.js', entry).href) as typeof import('../src/hosted-runtime-service.js')
  : await import('../src/hosted-runtime-service.js')
const { AgentMuxClient, AgentMuxControlServer, AgentMuxError, AgentMuxMemoryAgentSessionStore, connectAgentMuxRpc, connectHostedAgentMux } = core

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); vi.restoreAllMocks() })
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }

async function fixture(ids = ['caller', 'peer-a', 'peer-b']) {
  const h = await rpcOwnerFixture(ids); cleanup.push(h.close)
  const entered = deferred(), release = deferred(), read = h.client.readAgentSessions.bind(h.client)
  // Hold only the original event opening; independent metadata reads still use the real Store.
  const reads = vi.spyOn(h.client, 'readAgentSessions').mockImplementationOnce(async () => {
    entered.resolve(); await release.promise; return await read()
  })
  const connect = vi.spyOn(h.client, 'connect'), connectRuntime = vi.spyOn(h.client, 'connectRuntime')
  // Run status uses the existing named Native port in rpcOwnerFixture. This is a
  // Hosted/Store/public-RPC proof, not an installed Native or App performance claim.
  vi.spyOn(h.client, 'runtimeProjection').mockResolvedValue({ hostId: 'local', subjects: [] })
  const owner: AgentMuxRuntimeOwnerIdentity = { protocolVersion: 2, runtimeId: 'discovery-runtime', ownerInstanceId: 'discovery-owner',
    processId: process.pid, availability: 'connected', ctxmux: null }
  const service = new AgentMuxHostedRuntimeService(h.client, null, () => owner); cleanup.push(() => service.dispose())
  const source = new AgentMuxControlServer({ socketPath: join(h.root, 'hosted.sock'), coreClients: h.coreClients, hostedRuntime: () => service })
  await source.start(); cleanup.push(() => source.stop())
  const sourceRpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: source.path } }); cleanup.push(() => sourceRpc.dispose())
  const hosted = await connectHostedAgentMux({ rpc: sourceRpc, waitForReady: false }); cleanup.push(() => hosted.dispose())
  cleanup.push(async () => { release.resolve() })
  await entered.promise
  const scopes: AgentMuxRpcCoreClient[] = [{ hostId: 'local', client: hosted }]
  const server = new AgentMuxControlServer({ socketPath: join(h.root, 'aggregate.sock'), coreClients: () => scopes })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); cleanup.push(() => rpc.dispose())
  return { ...h, reads, connect, connectRuntime, service, sourceRpc, source, hosted, scopes, rpc, owner, aggregatePath: server.path }
}

it.each([{ ids: [] }, { ids: ['caller', 'peer-a', 'peer-b'] }])('reads the original namespace and discovers $ids before the Hosted bootstrap opens', async ({ ids }) => {
  const h = await fixture(ids)
  const incompleteCatalog = expect.objectContaining({ code: 'HOSTED_SESSION_OBSERVATION_UNCONFIRMED' })
  expect(() => h.hosted.agentMessageQueuePath()).toThrow(incompleteCatalog)
  await expect(h.hosted.readAgentMessageQueuePath()).resolves.toBe(h.client.agentMessageQueuePath())
  expect(h.reads).toHaveBeenCalledTimes(1)
  expect(h.connect).not.toHaveBeenCalled(); expect(h.connectRuntime).not.toHaveBeenCalled()
  h.inner.kernel.status = vi.fn(async (id: string) => id === 'run-peer-b'
    ? { ...h.run(id), state: { type: 'exited' as const, code: 0, signal: null } }
    : h.run(id))
  const args = ['agent', 'ls', '--provider', 'codex', '--status', 'running']
  const listing = (async (): Promise<AgentMuxRpcResult<'agent.ls'>> => {
    if (cliEntry) {
      const result = await runCompiledObjectCli(args, objectCliEnvironment(h.root, {
        AGENTMUX_TEST_OBJECT_CLI: cliEntry, AGENTMUX_RPC_ENDPOINT: 'unix://' + h.aggregatePath
      }))
      expect(result.code, result.stdout + result.stderr).toBe(0)
      const receipt = JSON.parse(result.stdout)
      expect(receipt).toMatchObject({ ok: true, operation: 'agent.ls' })
      return receipt.result
    }
    const { parseAgentMuxCliInvocation } = await import('../src/agentmux-cli-commands.js')
    const parsed = await parseAgentMuxCliInvocation(args)
    return await h.rpc.call('agent.ls', parsed.params)
  })()
  await expect(listing).resolves.toMatchObject({ errors: [], nextCursor: null })
  expect((await listing).sessions.map(entry => entry.session.agentSessionId)).toEqual(ids.filter(id => id !== 'peer-b'))
  const exited = await h.rpc.call('agent.ls', { agentSessionId: 'peer-b', status: 'exited' })
  expect(exited.errors).toEqual([])
  expect(exited.sessions.map(entry => ({ id: entry.session.agentSessionId, run: entry.session.run.runId, process: entry.observation.process })))
    .toEqual(ids.includes('peer-b') ? [{ id: 'peer-b', run: 'run-peer-b', process: 'exited' }] : [])
  expect(() => h.hosted.agentMessageQueuePath()).toThrow(incompleteCatalog)
  expect(h.inner.kernel.input).not.toHaveBeenCalled(); expect(h.inner.kernel.stop).not.toHaveBeenCalled()
})

it('isolates an unavailable namespace and binds paging to the original sources and their availability', async () => {
  const h = await fixture(), remote = new AgentMuxClient({ store: new AgentMuxMemoryAgentSessionStore(), providers: [] })
  cleanup.push(() => remote.dispose())
  const namespace = vi.spyOn(remote, 'readAgentMessageQueuePath').mockRejectedValue(new AgentMuxError('Remote owner unavailable.', 'CONTROL_UNAVAILABLE'))
  const remoteReads = vi.spyOn(remote, 'readAgentSessions'), remoteHistory = vi.spyOn(remote, 'sessionHistorySources')
  h.scopes.push({ hostId: 'remote', client: remote })
  const first = await h.rpc.call('agent.ls', { limit: 1 })
  expect(first.sessions.map(entry => entry.session.agentSessionId)).toEqual(['caller'])
  expect(first.errors).toEqual([{ hostId: 'remote', agentSessionId: null, code: 'CONTROL_UNAVAILABLE', message: 'Remote owner unavailable.' }])
  expect(first.nextCursor).not.toBeNull()
  expect(remoteReads).not.toHaveBeenCalled(); expect(remoteHistory).not.toHaveBeenCalled()
  const cursor = first.nextCursor!
  const next = await h.rpc.call('agent.ls', { limit: 1, cursor })
  expect(next.sessions.map(entry => entry.session.agentSessionId)).toEqual(['peer-a'])
  // Error wording is not a namespace fact. It must not invalidate this original cut.
  namespace.mockRejectedValue(new AgentMuxError('Still unavailable.', 'CONTROL_UNAVAILABLE'))
  await expect(h.rpc.call('agent.ls', { limit: 1, cursor })).resolves.toMatchObject({ sessions: [{ session: { agentSessionId: 'peer-a' } }] })
  namespace.mockRestore()
  await expect(h.rpc.call('agent.ls', { limit: 1, cursor })).rejects.toMatchObject({ code: 'AGENT_DISCOVERY_CURSOR_INVALID' })
  const available = await h.rpc.call('agent.ls', { limit: 1 })
  expect(available.errors).toEqual([])
  const original = h.client.agentMessageQueuePath()
  const localNamespace = vi.spyOn(h.client, 'readAgentMessageQueuePath').mockResolvedValue(original + '.replacement')
  await expect(h.rpc.call('agent.ls', { limit: 1, cursor: available.nextCursor! })).rejects.toMatchObject({ code: 'AGENT_DISCOVERY_CURSOR_INVALID' })
  localNamespace.mockRestore()
  h.scopes.splice(1)
  await expect(h.rpc.call('agent.ls', { limit: 1, cursor })).rejects.toMatchObject({ code: 'AGENT_DISCOVERY_CURSOR_INVALID' })
})

it('reports every unavailable source without inventing an empty healthy inventory', async () => {
  const h = await fixture()
  vi.spyOn(h.client, 'readAgentMessageQueuePath').mockRejectedValue(new AgentMuxError('Owner namespace read failed.', 'CONTROL_UNAVAILABLE'))
  const page = await h.rpc.call('agent.ls', { agentSessionId: 'caller' })
  expect(page).toEqual({ sessions: [], unavailableSessions: [], retired: [], nextCursor: null,
    errors: [{ hostId: 'local', agentSessionId: 'caller', code: 'CONTROL_UNAVAILABLE', message: 'Owner namespace read failed.' }] })
  expect(h.reads).toHaveBeenCalledTimes(1)
  expect(h.connectRuntime).not.toHaveBeenCalled()
})

it('keeps the owner fence, argument contract, response codec and managed-caller boundary on the namespace read', async () => {
  const h = await fixture(), request = { consumerId: 'namespace-reader', fence: { runtimeId: h.owner.runtimeId, ownerInstanceId: h.owner.ownerInstanceId },
    invocation: { method: 'readAgentMessageQueuePath' as const, args: [] as [] } }
  await expect(h.sourceRpc.call('runtime.invoke', { ...request, fence: { ...request.fence, ownerInstanceId: 'foreign-owner' } }))
    .rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })
  await expect(h.sourceRpc.call('runtime.invoke', { ...request, invocation: { ...request.invocation, args: ['foreign'] } } as never))
    .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  const managed = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: h.source.path }, credentials: h.credentials }); cleanup.push(() => managed.dispose())
  await expect(managed.call('runtime.invoke', request)).rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
  vi.spyOn(h.client, 'readAgentMessageQueuePath').mockResolvedValue('')
  await expect(h.hosted.readAgentMessageQueuePath()).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  expect(h.connectRuntime).not.toHaveBeenCalled()
})
