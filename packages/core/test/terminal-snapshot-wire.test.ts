import { expect, it, vi } from 'vitest'
import { AgentMuxError } from '../src/errors.js'
import { AgentMuxRpcDispatcher, rpcFailure } from '../src/public-rpc-wire.js'
import { gzipSync } from 'node:zlib'
import { actualRelayOwner } from './helpers/relay-carrier-owner.js'
import { AGENTMUX_HOSTED_TRANSFER_CHUNK_BYTES, AgentMuxHostedTransferReader, hostedTransfer } from '../src/hosted-value.js'
import { packTerminalSnapshot, unpackTerminalSnapshot } from '../src/attachment-snapshot-wire.js'

it('delivers ordered original terminal bytes through a bounded encrypted Relay reader', async () => {
  const f = await actualRelayOwner()
  const output = f.inner.kernel.attach as ReturnType<typeof vi.fn>
  const data = '\x1b[32m确认操作？\x1b[0m\r\n'.repeat(4096)
  const dataBytes = new TextEncoder().encode(data)
  output.mockImplementation(async (id: string) => ({ run: f.run(id), gap: null, terminal: { type: 'not-requested' }, resizeRevision: 7, replay: [
    { type: 'data', runId: 'run-caller', startByte: 0, endByte: dataBytes.length, data, dataBytes }
  ] }))
  await f.rpc.call('device.hello', { name: 'private terminal reader' })
  const { runtimeId, ownerInstanceId } = (await f.rpc.call('runtime.owner.identity', {})).owner
  const decoded = new AgentMuxHostedTransferReader()
  let first: unknown
  const stream = await f.rpc.subscribe('runtime.attachment-watch', {
    consumerId: 'terminal-reader', fence: { runtimeId, ownerInstanceId },
    target: { kind: 'agent-session', agentSessionId: 'caller' }, view: 'raw', afterByte: 0
  }, { onInitial: () => {}, onEvent(event) {
    if (event.type === 'snapshot') first ??= decoded.accept(event.data)
  } })
  try {
    await vi.waitFor(() => expect(first).toBeDefined())
    const block = (first as { value: { attachment: { replay: { data: string; dataBytes: Uint8Array }[] } } }).value.attachment.replay[0]!
    expect(block.data === data && Buffer.from(block.dataBytes).equals(dataBytes)).toBe(true)
    const wire = f.replies.filter(row => row.frame.method === 'system.subscription.event')
    expect(f.requests.find(row => row.frame.method === 'runtime.attachment-watch')?.frame.params?.acceptSnapshotEncoding).toBe('gzip')
    expect(wire.length).toBeGreaterThan(1)
    expect(Buffer.byteLength(JSON.stringify(wire))).toBeLessThan(dataBytes.length)
  } finally { await stream.dispose() }
})

it('bounds each expansion, preserves small frames and rejects an invalid encoding before admitting bytes', () => {
  const event = { type: 'snapshot', data: hostedTransfer('ok', 'original')[0]! }
  expect(packTerminalSnapshot(event)).toBe(event)
  expect(unpackTerminalSnapshot(event)).toBe(event)
  const oversize = gzipSync(Buffer.alloc(AGENTMUX_HOSTED_TRANSFER_CHUNK_BYTES + 1)).toString('base64')
  for (const dataBase64 of [oversize, event.data.dataBase64]) {
    expect(() => unpackTerminalSnapshot({ ...event, encoding: 'gzip', data: { ...event.data, dataBase64 } }))
      .toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  }
})

it('can read from a strict older dispatcher but never retries permission refusals', async () => {
  const f = await actualRelayOwner()
  await f.rpc.call('device.hello', { name: 'mixed terminal readers' })
  const { runtimeId, ownerInstanceId } = (await f.rpc.call('runtime.owner.identity', {})).owner
  const params = { consumerId: 'legacy-reader', fence: { runtimeId, ownerInstanceId },
    target: { kind: 'agent-session', agentSessionId: 'caller' }, view: 'raw', afterByte: 0 } as const
  const attach = f.inner.kernel.attach as ReturnType<typeof vi.fn>
  attach.mockImplementation(async (id: string) => ({ run: f.run(id), gap: null, terminal: { type: 'not-requested' }, resizeRevision: 0, replay: [] }))
  const receive = AgentMuxRpcDispatcher.prototype.receive
  let denied = false
  const offers: unknown[] = []
  vi.spyOn(AgentMuxRpcDispatcher.prototype, 'receive').mockImplementation(async function (this: AgentMuxRpcDispatcher, frame, channel) {
    const request = frame as { method: string; id: string; params: Record<string, unknown> }
    if (request.method === 'runtime.attachment-watch') {
      offers.push(request.params.acceptSnapshotEncoding)
      if (denied) return rpcFailure(request.id, new AgentMuxError('Access denied', 'CONTROL_PERMISSION_DENIED'))
      if (request.params.acceptSnapshotEncoding) return rpcFailure(request.id, new AgentMuxError('Unknown field', 'INVALID_CONTROL_REQUEST'))
    }
    return receive.call(this, frame, channel)
  })
  const frames: unknown[] = []
  const open = () => f.rpc.subscribe('runtime.attachment-watch', params, { onInitial: () => {}, onFrame: frame => frames.push(frame), onEvent: () => {} })
  const reader = await open()
  expect(frames[0]).toHaveProperty('result.subscriptionId')
  await reader.dispose()
  denied = true
  await expect(open()).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(offers).toEqual(['gzip', undefined, 'gzip'])
  expect(attach).toHaveBeenCalledOnce()
})
