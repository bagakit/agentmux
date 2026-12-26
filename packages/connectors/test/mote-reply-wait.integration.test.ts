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
