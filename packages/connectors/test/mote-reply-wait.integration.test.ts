import { createConnection, createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { connectAgentMuxRpc } from '@agentmux/core'
import { getEventListeners } from 'node:events'
import { expect, it, vi } from 'vitest'
import { moteChatJourneyFixture } from './fixtures/mote-chat-journey.js'

it('waits on the admitted reply only, releasing timed out, cancelled and no longer authorized readers without resending', async ({ task }) => {
  const f = await moteChatJourneyFixture(4, 60_000, 'headless', false, 'grok', undefined, 'bound', 'signed-room')
  expect(await f.wire.post(f.message('slow-ack'))).toBe(202)
  const source = await f.claimed('slow-ack')
  await vi.waitFor(async () => {
    const { inputReceipt } = await f.services.ingress!.inspect({ ingressId: source.ingressId })
    expect(inputReceipt?.status).toBe('terminal-confirmed')
  })
  const adapter = f.wire.adapter.publication!, dispatch = adapter.dispatch.bind(adapter)
  let release!: () => void
  const held = new Promise<void>(done => { release = done })
  const effects = vi.spyOn(adapter, 'dispatch').mockImplementation(async (...args) => { await held; return dispatch(...args) })
  const credentials = f.credentials(0), input = { operationId: 'wait-original', body: 'Exact reply', sourceMessageId: source.input!.messageId }
  const send = (waitMs?: number) => f.sdk.call('connection.reply', { ...input, ...(waitMs !== undefined && { waitMs }) }, { credentials })
  try {
    for (const invalid of [0, -1, 1.2, 30001]) await expect(send(invalid)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
    expect(effects).not.toHaveBeenCalled()
    const saved = await send()
    expect(saved.deliveries).toMatchObject([{ state: 'pending' }])
    await vi.waitFor(() => expect(effects).toHaveBeenCalledOnce())
    const store = f.services.publication!.store
    const reads = vi.spyOn(store, 'inspect'), subscriptions = vi.spyOn(store, 'waitForReply')
    const benchmark: Record<string, object> = {}
    try {
      for (const waitMs of [20, 200]) {
        reads.mockClear(); subscriptions.mockClear()
        const pending = await send(waitMs)
        expect(pending.deliveryOperationIds).toEqual(saved.deliveryOperationIds)
        expect(pending.deliveries).toMatchObject([{ state: 'dispatching' }])
        expect(pending.deliveries[0]?.receipt).toBeUndefined()
        const sample = { waitMs, dispatchAttempts: effects.mock.calls.length,
          deliveryReads: reads.mock.calls.filter(([id]) => id === saved.deliveryOperationIds[0]).length,
          subscriptions: subscriptions.mock.calls.length }
        expect(sample).toEqual({ waitMs, dispatchAttempts: 1, deliveryReads: 2, subscriptions: 1 })
        benchmark['held-reply-' + waitMs] = sample
      }
      Object.assign(task.meta, { benchmark })
    } finally { reads.mockRestore(); subscriptions.mockRestore() }
    const owner = f.services.moteChat!, context = { actor: { kind: 'agent' as const, id: credentials.agentSessionId }, agentHostId: source.input!.hostId }
    const same = { operationId: input.operationId, ingressId: source.ingressId, body: input.body, waitMs: 30000 }
    const cancel = new AbortController(), revoke = new AbortController(), late = new AbortController()
    let current = true
    const denied = new Error('original owner changed')
    const cancelled = owner.reply(same, { ...context, signal: cancel.signal })
    const interrupted = owner.reply(same, { ...context, signal: late.signal, assertCurrent: async () => {
      if (!current) { await Promise.resolve(); late.abort(denied) }
    } })
    const fenced = owner.reply(same, { ...context, signal: revoke.signal, assertCurrent: () => { if (!current) throw denied } })
    await vi.waitFor(() => {
      expect(getEventListeners(cancel.signal, 'abort')).toHaveLength(1)
      expect(getEventListeners(revoke.signal, 'abort')).toHaveLength(1)
      expect(getEventListeners(late.signal, 'abort')).toHaveLength(1)
    })
    cancel.abort(denied)
    await expect(cancelled).rejects.toBe(denied)
    expect(getEventListeners(cancel.signal, 'abort')).toHaveLength(0)
    current = false
    const observed = send(3000)
    release()
    await Promise.all([expect(fenced).rejects.toBe(denied), expect(interrupted).rejects.toBe(denied)])
    expect(getEventListeners(revoke.signal, 'abort')).toHaveLength(0)
    await expect(observed).resolves.toMatchObject({ deliveryOperationIds: saved.deliveryOperationIds, deliveries: [{ receipt: { state: 'confirmed' } }] })
    expect(effects).toHaveBeenCalledOnce()
  } finally { release(); effects.mockRestore() }
}, 15000)

// Break only the CLI's local byte stream. The real owner, authorization,
// publication store and platform adapter must decide the single effect.
it.each(['before', 'after', 'twice', 'refusal'] as const)('rejoins only the original private reply on a lost Unix channel (%s)', async fault => {
  const f = await moteChatJourneyFixture(4, 60_000, 'headless', false, 'grok', undefined, 'bound', fault === 'after' ? 'feishu' : 'signed-room')
  expect(await f.wire.post(f.message('local-cut'))).toBe(202)
  const source = await f.claimed('local-cut')
  await vi.waitFor(async () => expect((await f.services.ingress!.inspect({ ingressId: source.ingressId })).inputReceipt?.status).toBe('terminal-confirmed'))
  const credentials = { ...f.credentials(0) }
  const input = { operationId: 'single-reply', body: 'only this text', sourceMessageId: source.input!.messageId, waitMs: 3000 }
  const frozen = { ...input }
  const clientPath = join(f.root, 'cut.sock')
  const effects = vi.spyOn(f.adapter.publication!, 'dispatch')
  const sockets = new Set<Socket>()
  const requests: unknown[] = []
  const proxy = createServer(socket => {
    sockets.add(socket)
    socket.on('error', () => {})
    let line = ''
    socket.on('data', chunk => {
      line += chunk.toString()
      if (!line.includes('\n')) return
      if (fault !== 'refusal') socket.removeAllListeners('data')
      const frame = JSON.parse(line)
      requests.push(frame.params)
      if (fault === 'twice' || fault === 'before' && requests.length === 1) {
        input.body = 'changed after dispatch'
        credentials.capability = 'changed'
        socket.end()
        return
      }
      if (fault === 'refusal') {
        // Keep the channel open so an erroneous retry on the same carrier
        // is counted just like one opening a second connection.
        line = ''
        socket.write(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: { code: -32000, message: 'owner refused',
          data: { code: 'CONTROL_CONNECTION_FAILED', controlFailure: { disposition: 'unknown', confirmedInputBytes: null } } } }) + '\n')
        return
      }
      const owner = createConnection(f.endpoint.path)
      sockets.add(owner)
      owner.on('error', () => socket.destroy())
      socket.once('close', () => owner.destroy())
      owner.write(line)
      if (fault === 'after' && requests.length === 1) owner.once('data', () => socket.end())
      else owner.pipe(socket)
    })
  })
  await new Promise<void>((resolve, reject) => proxy.once('error', reject).listen(clientPath, resolve))
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: clientPath }, credentials })
  try {
    const result = client.call('connection.reply', input)
    if (fault === 'refusal' || fault === 'twice') {
      await expect(result).rejects.toMatchObject({ code: 'CONTROL_CONNECTION_FAILED' })
      if (fault === 'refusal') await expect(result).rejects.toThrow('owner refused')
      expect(requests).toHaveLength(fault === 'twice' ? 2 : 1)
      expect(effects).not.toHaveBeenCalled()
      return
    }
    const admitted = await result
    expect(requests).toHaveLength(2)
    expect(requests[1]).toEqual(requests[0])
    expect(admitted).toMatchObject({ operationId: frozen.operationId, sourceMessageId: frozen.sourceMessageId,
      deliveries: [{ state: 'confirmed', receipt: { state: 'confirmed' } }] })
    const saved = await f.sdk.call('connection.reply.inspect', { sourceMessageId: frozen.sourceMessageId, operationId: frozen.operationId }, { credentials: f.credentials(0) })
    expect(saved.deliveryOperationIds).toEqual(admitted.deliveryOperationIds)
    if (f.feishu) expect(f.feishu.messageCalls().filter(call => !/\/reactions(?:\/|$)/u.test(call.path))).toHaveLength(1)
    else expect(effects).toHaveBeenCalledOnce()
  } finally {
    await client.dispose()
    for (const socket of sockets) socket.destroy()
    await new Promise<void>(resolve => proxy.close(() => resolve()))
    effects.mockRestore()
  }
}, 20000)
