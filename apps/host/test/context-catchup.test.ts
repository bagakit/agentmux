import { StatementSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { fixture, other, person, ref } from './helpers/context-heartbeat.js'

const privateMain = { ...person, agent: { hostId: 'local', agentSessionId: 'private' } }
function page(id: string, more = false) {
  return { cursor: id, more, events: [{ id, at: 10, kind: 'text' as const, senderId: 'user', text: 'private' }] }
}

it('streams across grant pages while one channel is slow and publishes only committed unread arrivals', async () => {
  const f = fixture()
  for (let i = 10; i <= 60; i++) await f.grant('s-' + i, 'room-' + i)
  await f.set(true, 's-10')
  await f.set(true, 's-60')
  const slow = Promise.withResolvers<void>()
  let busy = 0, peak = 0
  f.collect.mockImplementation(async ({ channelId }, _cursor, check) => {
    await check()
    peak = Math.max(peak, ++busy)
    try {
      if (channelId === 'room-10') await slow.promise
      else await new Promise<void>(resolve => setImmediate(resolve))
      return page(channelId)
    } finally { busy-- }
  })
  const delivered = f.tick('arrival')
  const read = () => f.host.owner.call('context.events', { subscriptionId: 's-10' }, privateMain)
  try {
    await vi.waitFor(async () => expect((await f.history()).events.map(e => e.subscriptionId)).toEqual(['s-60']))
    expect(await read()).toMatchObject({ events: [], subscription: { pending: false, reviewed: 0 } })
    expect(peak).toBe(4)
  } finally { slow.resolve(); await delivered }
  const { events, subscription } = await read()
  expect(subscription).toMatchObject({ pending: true, reviewed: 0 })
  expect(events).toMatchObject([{ id: 'room-10' }])
  expect((await f.history()).events).toMatchObject([
    { subscriptionId: 's-10', submissionId: 'arrival', through: events[0]!.sequence },
    { subscriptionId: 's-60', submissionId: 'arrival' }
  ])
  expect(f.collect).toHaveBeenCalledTimes(51)
  expect(f.send).not.toHaveBeenCalled()
})

it('coalesces a later confirmed heartbeat behind the in-flight check without losing new arrivals', async () => {
  const f = fixture()
  await f.grant()
  await f.set(true)
  const slow = Promise.withResolvers<void>()
  f.collect.mockImplementationOnce(async (_source, _cursor, check) => {
    await check()
    await slow.promise
    return page('early')
  })
  f.collect.mockImplementationOnce(async (_source, _cursor, check) => { await check(); return page('late') })
  const first = f.tick('original')
  await vi.waitFor(() => expect(f.collect).toHaveBeenCalledTimes(1))
  const later = Array.from({ length: 25 }, (_, i) => f.tick('new-' + i))
  const repeated = [f.tick('original'), f.tick('new-24')]
  slow.resolve()
  await Promise.all([first, ...later, ...repeated])
  expect(f.collect.mock.calls.map(([, cursor]) => cursor)).toEqual([null, 'early'])
  await f.tick('new-24')
  expect(f.collect).toHaveBeenCalledTimes(2)
  expect((await f.history()).events).toMatchObject([
    { submissionId: 'new-24', through: 2 }, { submissionId: 'original', through: 1 }
  ])
  expect((await f.host.owner.call('context.events', ref, privateMain)).events.map(e => e.id)).toEqual(['early', 'late'])
})

it('limits catch-up per channel, coalesces each burst, resumes the cursor after reopen and stops on an issue', async () => {
  const f = fixture()
  await f.grant()
  await f.set(true)
  let fail = true
  f.collect.mockImplementation(async (_source, cursor, check) => {
    await check()
    if (fail && cursor === '5') { fail = false; throw new Error('Missing continuation') }
    const number = Number(cursor) + 1
    return page(String(number), number < 7)
  })
  const read = () => f.host.owner.call('context.events', ref, privateMain)
  await f.tick('first')
  expect(f.collect).toHaveBeenCalledTimes(4)
  expect((await f.history()).events).toMatchObject([{ through: 4 }])
  expect((await read()).subscription).toMatchObject({ more: true, pending: true, reviewed: 0 })
  f.reopen()
  await f.tick('interrupted')
  expect(f.collect).toHaveBeenCalledTimes(6)
  expect((await f.history()).events).toMatchObject([{ through: 5 }, { through: 4 }])
  expect((await read()).subscription).toMatchObject({ more: true, issue: expect.any(String) })
  await f.tick('resume')
  expect(f.collect.mock.calls.map(([, cursor]) => cursor)).toEqual([null,'1','2','3','4','5','5','6'])
  expect((await f.history()).events.map(e => e.through)).toEqual([7,5,4])
  expect((await read()).subscription).toMatchObject({ more: false, issue: null, pending: true, reviewed: 0 })
  expect((await read()).events.map(e => e.id)).toEqual(['1','2','3','4','5','6','7'])
})

it('recovers an unread commit without a notification even if the next channel read fails', async () => {
  const f = fixture()
  await f.grant()
  await f.set(true)
  f.batch('missed')
  await f.sync()
  f.reopen()
  expect((await f.history()).events).toEqual([])
  f.collect.mockRejectedValueOnce(new Error('Service unavailable'))
  await f.tick('later')
  await f.tick('again')
  expect((await f.history()).events).toMatchObject([{ submissionId: 'later', through: 1 }])
  expect((await f.host.owner.call('context.events', ref, privateMain)).subscription).toMatchObject({ pending: true, reviewed: 0 })
})

it('checks the committed position rather than a stale pending flag when the user syncs the same grant concurrently', async () => {
  const f = fixture()
  await f.grant()
  await f.set(true)
  const call = f.host.owner.call.bind(f.host.owner)
  f.host.owner.call = async (method, input, caller) => {
    const result = await call(method, input, caller)
    if (method === 'context.sync' && caller.agent) {
      // Deliver the earlier response only after a separately authorized sync has committed.
      f.batch('between')
      await f.sync()
    }
    return result
  }
  await f.tick('race')
  expect((await f.history()).events).toMatchObject([{ submissionId: 'race', through: 1 }])
  expect((await f.host.owner.call('context.events',ref,privateMain)).events.map(e => e.id)).toEqual(['between'])
})

it('rechecks the grant on a continuation and keeps another source available after revocation', async () => {
  const f = fixture()
  await f.grant()
  await f.grant('second','room-2')
  await f.set(true)
  await f.set(true,'second')
  f.collect.mockImplementation(async (source, cursor, check) => {
    if (source.channelId === 'room' && cursor) await f.host.owner.call('context.revoke', ref, person)
    await check()
    return page(source.channelId, source.channelId === 'room')
  })
  await expect(f.tick('revoked')).resolves.toBe(true)
  expect(f.collect).toHaveBeenCalledTimes(3)
  expect((await f.history()).events).toMatchObject([{ subscriptionId: 'second' }])
  await expect(f.host.owner.call('context.events',ref,privateMain)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
})

it('keeps an unconfirmed source retryable and checks independent grants on the same heartbeat', async () => {
  const f = fixture()
  await f.grant()
  await f.grant('second','room-2')
  await f.set(true)
  await f.set(true,'second')
  f.batch('signal')
  const failure = new Error('Membership unconfirmed')
  f.assertOwnAgent.mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure)
  await expect(f.tick('retry')).rejects.toBe(failure)
  expect(f.collect.mock.calls.map(([s]) => s.channelId)).toEqual(['room-2'])
  expect((await f.history()).events).toMatchObject([{ subscriptionId: 'second' }])
  await f.tick('retry')
  expect((await f.history()).events.map(e => e.subscriptionId)).toEqual(['first', 'second'])
})

it('stops on close without publishing an uncommitted page, draining queued I/O or losing the original cursor', async () => {
  const f = fixture()
  await f.grant()
  await f.set(true)
  for (let i = 0; i < 6; i++) await f.grant('other-' + i, 'other-' + i)
  const interrupted = Promise.withResolvers<void>()
  const blocked = Promise.withResolvers<void>()
  f.collect.mockImplementation(async ({channelId}, cursor, check, signal) => {
    await check()
    if (channelId === 'room' && !cursor) return page('saved', true)
    if (channelId === 'room') interrupted.resolve()
    signal?.addEventListener('abort', () => blocked.resolve(), { once: true })
    await blocked.promise
    return page('uncommitted')
  })
  const initial = f.tick('closing')
  await interrupted.promise
  const later = f.tick('later')
  const results = Promise.allSettled([initial, later])
  f.reopen()
  expect((await results).map(r => r.status)).toEqual(['rejected','rejected'])
  expect(f.collect).toHaveBeenCalledTimes(5)
  expect((await f.history()).events).toEqual([])
  expect((await f.host.owner.call('context.events',ref,privateMain)).events.map(e => e.id)).toEqual(['saved'])
  f.collect.mockImplementation(async (_source, _cursor, check) => { await check(); return page('resumed') })
  await f.tick('reopened')
  expect(f.collect.mock.calls.filter(([s]) => s.channelId === 'room').map(([,cursor]) => cursor)).toEqual([null,'saved','saved'])
  const { events } = await f.host.owner.call('context.events',ref,privateMain)
  expect(events.map(e => e.id)).toEqual(['saved','resumed'])
  expect((await f.history()).events).toMatchObject([{ through: events[1]!.sequence, submissionId: 'reopened' }])
})

it('keeps heartbeat reads, writes and new receipts independent of unrelated grants and history', async () => {
  async function measure(unrelated: number) {
    const f = fixture()
    await f.grant()
    await f.set(true)
    for (let i = 0; i < unrelated; i++) {
      const subscriptionId = 'elsewhere-' + i
      await f.grant(subscriptionId, subscriptionId, other)
      f.batch(...Array.from({length: 50}, (_, j) => 'other-' + j))
      await f.host.owner.call('context.sync', { subscriptionId }, person)
    }
    f.reopen()
    f.collect.mockClear()
    f.batch('one')
    const rows = vi.spyOn(StatementSync.prototype, 'all')
    const reads = vi.spyOn(StatementSync.prototype, 'get')
    const writes = vi.spyOn(StatementSync.prototype, 'run')
    await f.tick('delivery')
    const cost = { all: rows.mock.results.map(r => r.value.length), reads: reads.mock.calls.length,
      writes: writes.mock.results.map(r => r.value.changes) }
    await f.tick('delivery')
    expect(writes.mock.calls).toHaveLength(cost.writes.length)
    rows.mockRestore(); reads.mockRestore(); writes.mockRestore()
    expect(f.collect.mock.calls.map(([s]) => s.channelId)).toEqual(['room'])
    expect((await f.history()).events).toMatchObject([{ submissionId: 'delivery' }])
    expect((await f.host.owner.call('context.events', ref, privateMain)).events.map(e => e.id)).toEqual(['one'])
    return cost
  }
  const base = await measure(0)
  expect(base.reads).toBeGreaterThan(0)
  expect(base.writes.length).toBeGreaterThan(0)
  expect(await measure(100)).toEqual(base)
})
