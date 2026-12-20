import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, connectAgentMuxRpc } from '../src/control-host.js'
import { AGENT_OBSERVATION_TOOL_ID as toolId, outputThroughput, type OutputEvent } from '../src/output-throughput.js'
import type { ToolkitOutputSnapshot } from '../src/toolkit.js'
import { ObjectCliProbe, objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

function snapshot(at: number, events: OutputEvent[] = [
  { at, source: 'private', outputTokens: 70, inputTokens: 12, cachedInputTokens: 7, generationMs: 50 },
  { at: at - 10000, source: 'private', outputTokens: 0, inputTokens: 0 }
]): ToolkitOutputSnapshot {
  const observation = outputThroughput(events, at, 1, ['fixture'], false)
  return { schema: 'agentmux.toolkit.v1', kind: 'throughput', toolId, observation }
}
function original({ observation, ...tool }: ToolkitOutputSnapshot) {
  return { ...tool, observation: { ...observation, samples: observation.samples.map(({ at, outputTokens }) => ({ at, outputTokens })) } }
}
async function client(path: string) {
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path } })
  cleanup.push(() => rpc.dispose())
  return rpc
}
async function serve(value: ToolkitOutputSnapshot) {
  const root = await mkdtemp(join(tmpdir(), 'amx-bins-')), path = join(root, 'control.sock')
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const listeners = new Set<(frame: ToolkitOutputSnapshot) => void>()
  const owner = new AgentMuxControlServer({ socketPath: path, coreClients: () => [], execute: vi.fn(),
    toolkit: {
      execute: async () => ({ operation: 'toolkit.get', snapshot: value }),
      subscribe: async (_id, push) => {
        listeners.add(push)
        push(value)
        return { dispose() { listeners.delete(push) } }
      }
    } })
  await owner.start()
  cleanup.push(() => owner.stop())
  return { root, path, listeners }
}

/** An original v1 reader does not send a bucket offer or tolerate any extra sample keys. */
function raw(path: string, method: string, params: object) {
  const socket = createConnection(path)
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]()
  cleanup.push(() => { socket.destroy() })
  socket.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n')
  return { close: () => socket.destroy(), next: async () => JSON.parse((await lines.next()).value!) }
}

it('isolates simultaneous v1 readers, keeps full CLI results and releases each Unix watch', async () => {
  const first = snapshot(600000), second = snapshot(610000)
  const { root, path, listeners } = await serve(first)
  const rpc = await client(path)
  const get = raw(path, 'toolkit.inspect', { toolId })
  expect((await get.next()).result).toStrictEqual({ snapshot: original(first) })
  get.close()
  const old = raw(path, 'toolkit.watch', { toolId })
  const { result: opening } = await old.next()
  expect(opening.initial).toEqual({ toolId })
  const events: unknown[] = []
  const lease = await rpc.subscribe('toolkit.watch', { toolId }, { onInitial: vi.fn(), onEvent: event => events.push(event) })
  await vi.waitFor(() => expect(events).toHaveLength(1))
  expect(listeners.size).toBe(2)
  for (const push of listeners) push(second)
  for (const [index, value] of [first, second].entries()) {
    expect((await old.next()).params).toStrictEqual({ method: 'toolkit.watch', subscriptionId: opening.subscriptionId,
      sequence: index + 1, event: { type: 'snapshot', data: original(value) } })
  }
  old.close()
  await vi.waitFor(() => expect(listeners.size).toBe(1))
  for (const push of listeners) push(first)
  await vi.waitFor(() => expect(events).toStrictEqual([first, second, first].map(data => ({ type: 'snapshot', data }))))
  expect(first.observation.samples.at(-1)?.reports).toBe(1)
  expect(await rpc.call('toolkit.inspect', { toolId })).toStrictEqual({ snapshot: first })
  await lease.dispose()
  await vi.waitFor(() => expect(listeners.size).toBe(0))
  const cli = await runCompiledObjectCli(['toolkit', 'inspect', toolId], objectCliEnvironment(root, { HOME: root }))
  expect(cli.code, cli.stderr).toBe(0)
  expect(JSON.parse(cli.stdout).result.snapshot).toStrictEqual(first)
}, 20000)

it('keeps the original wire shape when an unadvertised watch gains input receipts', async () => {
  // Strict input and report readers send the same request as the original reader.
  // A successful opening with no input cannot establish support for either field.
  const frames = [undefined, 0, 12].map((inputTokens, index) => {
    const at = 600000 + index * 10000
    return snapshot(at, [{ at, source: 'private', outputTokens: 1, ...(inputTokens !== undefined && { inputTokens }) }])
  })
  const { path, listeners } = await serve(frames[0]!)
  const reader = raw(path, 'toolkit.watch', { toolId })
  expect((await reader.next()).result.initial).toEqual({ toolId })
  for (const [index, frame] of frames.entries()) {
    if (index) for (const push of listeners) push(frame)
    const { params } = await reader.next()
    expect(params.sequence).toBe(index + 1)
    expect(params.event.data).toStrictEqual(original(frame))
  }
  reader.close()
  await vi.waitFor(() => expect(listeners.size).toBe(0))
})

it('retries only a refused offer and keeps negotiation out of the CLI watch frames', async () => {
  const data = original(snapshot(600000))
  const target: { toolId: string } = { toolId }
  const probe = new ObjectCliProbe(({ id, method, params }, socket) => {
    if (params.acceptThroughputBuckets) {
      // A reused options object cannot redirect the second request.
      target.toolId = 'performance'
      socket.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params', data: { code: 'INVALID_CONTROL_REQUEST' } } }) + '\n')
      return
    }
    if (method === 'toolkit.inspect') return { snapshot: data }
    if (method === 'system.subscription.cancel') return
    const subscriptionId = 'reader'
    socket.write([
      { jsonrpc: '2.0', id, result: { method, subscriptionId, initial: { toolId } } },
      ...[{ type: 'snapshot', data }, { type: 'end', data: {} }].map((event, i) => ({
        jsonrpc: '2.0', method: 'system.subscription.event', params: { method, subscriptionId, sequence: i + 1, event }
      }))
    ].map(frame => JSON.stringify(frame) + '\n').join(''))
  })
  await probe.start()
  cleanup.push(() => probe.stop())
  const rpc = await client(probe.socketPath)
  expect(await rpc.call('toolkit.inspect', target)).toStrictEqual({ snapshot: data })
  const cli = await probe.run(['toolkit', 'watch', toolId], '', { HOME: probe.root })
  expect(cli.code, cli.stderr).toBe(0)
  const frames = cli.stdout.trim().split('\n').map(line => JSON.parse(line))
  expect(frames).toHaveLength(3)
  expect(frames[0].result.initial).toEqual({ toolId })
  expect(frames[1].params.event).toStrictEqual({ type: 'snapshot', data })
  expect(frames[2].params.event.type).toBe('end')
  expect(probe.requests.map(({ method, params }) => [method, params])).toEqual(
    [...['toolkit.inspect', 'toolkit.watch'].flatMap(method => [[method, { toolId, acceptThroughputBuckets: true }], [method, { toolId }]]),
      ['system.subscription.cancel', { subscriptionId: 'reader' }]])
}, 20000)

it('does not strip invalid data into a valid response or let a transport option select another tool', async () => {
  const broken = snapshot(600000)
  broken.observation.samples.at(-1)!.reports = 0
  const { path, listeners } = await serve(broken)
  for (const method of ['toolkit.inspect', 'toolkit.watch']) {
    const request = raw(path, method, { toolId })
    expect((await request.next()).error.data.code).toBe('CONTROL_PROTOCOL_ERROR')
    for (const params of [{ toolId, acceptThroughputBuckets: false }, { toolId: 'performance', acceptThroughputBuckets: true }]) {
      expect((await raw(path, method, params).next()).error.data.code).toBe('INVALID_CONTROL_REQUEST')
    }
  }
  expect(listeners.size).toBe(0)
  const rpc = await client(path)
  await expect(rpc.call('toolkit.inspect', { toolId, ...{ acceptThroughputBuckets: true } })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  await expect(rpc.subscribe('toolkit.watch', { toolId, evaluateOnDisplay: true }, { onInitial: vi.fn(), onEvent: vi.fn() }))
    .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(listeners.size).toBe(0)
})

it('never downgrades a denial, mismatched target or invalid event after opening', async () => {
  const data = snapshot(600000)
  const probe = new ObjectCliProbe(({ id, method, params }, socket) => {
    if (method === 'system.subscription.cancel') return
    if (params.operationId === 'denied') throw Object.assign(new Error('Denied'), { code: 'CONTROL_PERMISSION_DENIED' })
    if (method === 'toolkit.inspect') return { snapshot: { ...data, toolId: 'performance' } }
    const subscriptionId = 'watch'
    const event = { type: 'snapshot', data: { ...data, observation: { ...data.observation, reports: 3 } } }
    socket.write(JSON.stringify({ jsonrpc: '2.0', id, result: { subscriptionId, method, initial: { toolId } } }) + '\n' +
      JSON.stringify({ jsonrpc: '2.0', method: 'system.subscription.event', params: { subscriptionId, method, sequence: 1, event } }) + '\n')
  })
  await probe.start()
  cleanup.push(() => probe.stop())
  const rpc = await client(probe.socketPath)
  await expect(rpc.call('toolkit.inspect', { toolId, operationId: 'denied' })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(rpc.call('toolkit.inspect', { toolId })).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  const onEvent = vi.fn(), onEnd = vi.fn()
  await rpc.subscribe('toolkit.watch', { toolId }, { onInitial: vi.fn(), onEvent, onEnd })
  await vi.waitFor(() => expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' })))
  expect(onEvent).not.toHaveBeenCalled()
  expect(probe.requests.filter(request => request.method.startsWith('toolkit.'))).toHaveLength(3)
})
