import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import type { AgentMuxRpcStreamEvent } from '../src/public-rpc.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); vi.restoreAllMocks() })

async function fixture() {
  const h = await rpcOwnerFixture(['recipient'])
  cleanups.push(h.close)
  const session = await h.store.readMetadata('recipient')
  if (!session) throw new Error('Missing original Session')
  const { agentSessionId, run } = session
  await h.store.compareAndSwap(session, { ...session, updatedAt: session.updatedAt + 1,
    managedLaunchRelease: { state: 'unconfirmed', reason: 'probe-failed' } })
  const probe = vi.fn(async () => ({ state: 'supported', release: '1.0.0' } as const))
  h.client.providers.replace({ ...h.client.providers.get(session.providerId), readManagedLaunchRelease: probe,
    planPromptInput: text => ({ kind: 'single-phase', data: text + '\r' }) })
  const server = new AgentMuxControlServer({ socketPath: join(h.root, 'rpc.sock'), coreClients: h.coreClients })
  await server.start(); cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanups.push(() => rpc.dispose())
  const message = { operationId: 'original-send', target: { kind: 'agent-session' as const, agentSessionId },
    text: 'Original message', expectedRun: run }
  return { client: h.client, store: h.store, inner: h.inner, rpc, probe, agentSessionId, run, message }
}

it('checks the launch executable only on explicit refresh while messages and output stay on the original Run', async () => {
  const { client, rpc, probe, agentSessionId, run, message, inner, store } = await fixture()
  const current = { state: 'supported', release: '1.0.0' }
  expect((await rpc.call('agent.refresh', { agentSessionId })).session.managedLaunchRelease).toEqual(current)
  expect(probe).toHaveBeenCalledOnce()
  probe.mockClear()

  const sent = await rpc.call('agent.send', message)
  expect(sent).toMatchObject({ delivery: { state: 'delivered' }, envelope: { body: message.text, recipientRunId: run.runId } })
  expect(inner.kernel.input).toHaveBeenCalledOnce()
  expect.soft(probe).not.toHaveBeenCalled()
  probe.mockClear()

  const events: AgentMuxRpcStreamEvent<'agent.output'>[] = [], opened = vi.fn()
  const reader = await rpc.subscribe('agent.output', { agentSessionId, follow: false }, {
    onInitial: opened, onEvent: event => events.push(event) })
  await vi.waitFor(() => expect(events.at(-1)?.type).toBe('end'))
  await reader.dispose()
  expect(opened).toHaveBeenCalledWith(expect.objectContaining({ run: expect.objectContaining(run),
    session: expect.objectContaining({ agentSessionId, run, managedLaunchRelease: current }) }))
  expect(events.filter(event => event.type === 'output').flatMap(event => [...Buffer.from(event.data.dataBase64, 'base64')])).toEqual([0xe4, 0xb8])
  expect(probe).not.toHaveBeenCalled()
  expect((await store.readMetadata(agentSessionId))?.managedLaunchRelease).toEqual(current)
  await client.refreshAgentSession(agentSessionId, run)
  expect(probe).toHaveBeenCalledOnce()
})

it.each(['agent.send', 'agent.output'] as const)('rejects %s when the selected Run changes before opening', async method => {
  const { client, rpc, probe, message, agentSessionId, run, inner, store } = await fixture()
  const selected = await client.readAgentSession(agentSessionId)
  const original = await store.readMetadata(agentSessionId)
  if (!selected || !original) throw new Error('Missing original Session')
  // The route lookup has already read this Session when another owner advances it.
  vi.spyOn(client, 'readAgentSession').mockResolvedValue(selected)
  await store.compareAndSwap(original, { ...original, run: { runId: 'replacement' }, retiredRuns: [run], updatedAt: original.updatedAt + 1 })
  const request = method === 'agent.send' ? rpc.call(method, message)
    : rpc.subscribe(method, { agentSessionId, follow: false }, { onInitial: vi.fn(), onEvent: vi.fn() })
  await expect(request).rejects.toMatchObject({ code: 'STALE_AGENT_SESSION' })
  if (method === 'agent.send') expect(await client.readMessage({ operationId: message.operationId })).toBeNull()
  expect(inner.kernel.input).not.toHaveBeenCalled()
  expect(inner.kernel.observeOutput).not.toHaveBeenCalled()
  expect(probe).not.toHaveBeenCalled()
})
