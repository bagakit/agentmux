import { afterEach, expect, it, vi } from 'vitest'
import { AGENTMUX_CONTROL_LONG_REQUEST_TIMEOUT_MS, agentMuxControlTimeoutMs } from '../src/control.js'
import { AGENTMUX_RPC_CONTROL_METHODS } from '../src/public-rpc.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { AgentMuxRpcDispatcher } from '../src/public-rpc-wire.js'
import type { AgentMuxRpcRemoteTransport } from '../src/rpc-remote-transport.js'
import { AGENTMUX_RPC_SSH_TRANSPORT_BUDGET_MS } from '../src/rpc-ssh-transport.js'

// Hold the transport exactly after dispatch. No actual credentials or network.
const transportOpen = vi.hoisted(() => vi.fn<AgentMuxRpcRemoteTransport['open']>())
vi.mock('../src/rpc-remote-transport.js', async original => ({
  ...await original<typeof import('../src/rpc-remote-transport.js')>(),
  AgentMuxRpcRemoteTransport: class {
    open = transportOpen
    dispose() {}
  }
}))

afterEach(() => {
  transportOpen.mockReset()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const followBudget = agentMuxControlTimeoutMs(AGENTMUX_RPC_CONTROL_METHODS['browser.follow'])

it.each(['ssh', 'tailcat'] as const)('starts the %s reader deadline at dispatch and preserves each method budget', async transport => {
  vi.useFakeTimers()
  const endpoint = transport === 'ssh' ? { transport, host: 'approved-host' } : { transport, address: 'peer', keyFile: 'key' }
  const client = await connectAgentMuxRpc({ endpoint })
  const handlers = { onInitial() {}, onEvent() {} }
  const follow = vi.fn(), events = vi.fn()
  const dispatches: (() => void)[] = []
  transportOpen.mockImplementation(async (_request, _receive, _end, _signal, dispatch) => {
    dispatches.push(dispatch)
    return { async dispose() {} }
  })
  try {
    const short = client.subscribe('browser.follow', { operationId: 'observe' }, handlers).catch(follow)
    const long = client.subscribe('runtime.events', {
      consumerId: 'reader', fence: { runtimeId: 'original', ownerInstanceId: 'owner' }
    }, handlers).catch(events)
    await vi.advanceTimersByTimeAsync(AGENTMUX_RPC_SSH_TRANSPORT_BUDGET_MS)
    expect(dispatches).toHaveLength(2)
    for (const dispatch of dispatches) dispatch()
    await vi.advanceTimersByTimeAsync(AGENTMUX_RPC_SSH_TRANSPORT_BUDGET_MS + followBudget - 1)
    expect(follow).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(follow).toHaveBeenCalledWith(expect.objectContaining({ code: 'CONTROL_TIMEOUT' }))
    await vi.advanceTimersByTimeAsync(AGENTMUX_CONTROL_LONG_REQUEST_TIMEOUT_MS - followBudget - 1)
    expect(events).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(events).toHaveBeenCalledWith(expect.objectContaining({ code: 'CONTROL_TIMEOUT' }))
    await Promise.all([short, long])
  } finally { await client.dispose() }
})

it('ends only the pending reader when the dispatcher reaches the mapped deadline', async () => {
  vi.useFakeTimers()
  const service = new AgentMuxRpcService()
  const opening = vi.spyOn(service, 'subscribe').mockImplementation(() => new Promise(() => {}))
  const channel = new AbortController()
  const response = new AgentMuxRpcDispatcher(service).receive({
    jsonrpc: '2.0', id: 1, method: 'browser.follow', params: { operationId: 'observe' }
  }, {
    signal: channel.signal, stream: true, send() {}, activate() {}, async cancel() { return false }, afterResponse: []
  })
  await vi.advanceTimersByTimeAsync(followBudget - 1)
  expect(opening).toHaveBeenCalledOnce()
  const reader = opening.mock.calls[0]?.[3]?.signal
  expect(reader?.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(reader?.aborted).toBe(true)
  expect(await response).toMatchObject({ error: { data: { code: 'CONTROL_TIMEOUT' } } })
  expect(channel.signal.aborted).toBe(false)
})
