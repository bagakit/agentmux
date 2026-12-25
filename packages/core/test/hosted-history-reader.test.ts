import { appendFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { generateKeyPair } from '@agentmux/relay/e2ee'
import { AgentMuxError } from '../src/errors.js'
import { connectHostedHistoryReader } from '../src/hosted.js'
import { jsonl, nativeHistoryFixture, seedUnrelatedHistory } from './fixtures/native-history-session.js'
import { hostedTestFence } from './helpers/hosted-runtime-port.js'
import { historyRelay } from './helpers/hosted-history-relay.js'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  const failures = []
  for (const close of cleanup.splice(0).reverse()) try { await close() } catch (error) { failures.push(error) }
  vi.restoreAllMocks()
  if (failures.length) throw new AggregateError(failures, 'Private history readers failed to close')
})
function record(uuid: string) {
  return { type: 'user', uuid, sessionId: 'native-main', message: { role: 'user', content: uuid } }
}

async function fixture() {
  const f = await nativeHistoryFixture('claude', jsonl([record('first'), record('second')]))
  cleanup.push(f.close)
  const other = await seedUnrelatedHistory(f)
  const { connect, authority, identity } = await historyRelay(f, cleanup)
  const rpc = await connect()
  const { owner } = await rpc.call('runtime.owner.identity', { expectedRuntimeId: hostedTestFence.runtimeId })
  const fence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
  const call = vi.spyOn(rpc, 'call'), subscribe = vi.spyOn(rpc, 'subscribe')
  const reader = await connectHostedHistoryReader({ rpc, fence })
  cleanup.push(reader.dispose)
  return { ...f, rpc, connect, call, subscribe, reader, fence, other, sid: f.session.agentSessionId, authority, identity }
}

it('borrows the admitted device for exact and ordered sources, timeline, native pages, explicit refresh and a single scoped watch', async () => {
  const f = await fixture()
  const { sid, reader, fence } = f
  const current = vi.spyOn(f.authority, 'assertCurrentKey')
  const exact = await reader.sessionHistorySources({ agentSessionId: sid, checkOriginalSession: true })
  expect(exact).toMatchObject([{ agentSessionId: sid, hostId: 'local', history: { providerId: 'claude' } }])
  expect((await reader.sessionHistorySources({ limit: 1 })).map(row => row.agentSessionId)).toEqual([sid])
  expect((await reader.sessionHistorySources({ limit: 1, afterAgentSessionId: sid })).map(row => row.agentSessionId)).toEqual([f.other])
  expect(await reader.sessionTimeline(sid)).toMatchObject({ agentSessionId: sid, sourceHostId: 'local', items: [] })
  const first = await reader.sessionHistoryPage(sid, { limit: 1 })
  expect(first.items.map(item => item.id)).toEqual(['second'])
  expect(first.nextCursor).toBeTruthy()
  expect((await reader.sessionHistoryPage(sid, { limit: 1, cursor: first.nextCursor! })).items.map(item => item.id)).toEqual(['first'])
  expect((await reader.sessionHistoryPage(sid, { refreshNativeSource: true })).items.map(item => item.id)).toEqual(['first', 'second'])
  expect(f.call.mock.calls.map(([method, input, options]) => [method, input, options?.runtimeFence])).toEqual(
    ['sessionHistorySources', 'sessionHistorySources', 'sessionHistorySources', 'sessionTimeline', 'sessionHistoryPage', 'sessionHistoryPage', 'sessionHistoryPage']
      .map(method => ['runtime.invoke', expect.objectContaining({ fence, invocation: expect.objectContaining({ method }) }), fence]))
  expect(f.call.mock.calls.at(-1)![1]).toMatchObject({ invocation: { args: [sid, { refreshNativeSource: true }] } })
  expect(current).toHaveBeenCalledTimes(7)
  expect(f.subscribe).not.toHaveBeenCalled()
  const controller = new AbortController(), notify = vi.fn()
  const watch = await reader.observeSessionHistory(sid, notify, { signal: controller.signal })
  expect(current).toHaveBeenCalledTimes(8)
  expect(watch.source).toEqual({ providerId: 'claude', nativeSessionId: 'native-main' })
  await appendFile(f.path, jsonl([record('third')]))
  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith({ kind: 'invalidated', source: watch.source, agentSessionId: sid }), { timeout: 5000 })
  controller.abort()
  expect(watch.closed.aborted).toBe(true)
  expect(f.subscribe).toHaveBeenCalledExactlyOnceWith('runtime.history-watch', expect.objectContaining({ agentSessionId: sid, fence }), expect.objectContaining({ runtimeFence: fence }))
  expect(f.call).toHaveBeenCalledTimes(7)
  expect(f.controls.every(control => !control.mock.calls.length)).toBe(true)
})

it('retains original Store namespaces and refuses other devices, stale instances and unapproved selectors before Provider access', async () => {
  const f = await fixture()
  const { sid, reader, rpc, fence } = f
  const hostId = 'retained-origin'
  await f.store.compareAndSwap(f.session, { ...f.session, hostId })
  expect(await reader.sessionHistorySources({ agentSessionId: sid })).toMatchObject([{ hostId, agentSessionId: sid }])
  expect(await reader.sessionHistoryPage(sid)).toMatchObject({ sourceHostId: hostId, agentSessionId: sid })
  expect(await reader.sessionTimeline(sid)).toMatchObject({ sourceHostId: hostId, agentSessionId: sid })
  const page = vi.spyOn(f.client, 'sessionHistoryPage')
  const observe = vi.spyOn(f.client, 'observeSessionHistory')
  const stale = await connectHostedHistoryReader({ rpc, fence: { ...fence, ownerInstanceId: 'other-instance' } })
  cleanup.push(stale.dispose)
  await expect(stale.sessionHistoryPage(sid, { refreshNativeSource: true })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })
  await expect(stale.observeSessionHistory(sid, vi.fn())).rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })
  const stranger = await connectHostedHistoryReader({ rpc: await f.connect(generateKeyPair()), fence })
  cleanup.push(stranger.dispose)
  await expect(stranger.sessionHistoryPage(sid)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(stranger.observeSessionHistory(sid, vi.fn())).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  f.call.mockClear(); f.subscribe.mockClear()
  const local = { commandOverride: 'local', env: { SECRET: 'never transferred' }, args: ['local'] }
  await expect(reader.sessionHistoryPage(sid, { limit: 1, ...local })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  await expect(reader.observeSessionHistory(sid, vi.fn(), { nativeSource: 'previous', ...local })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  await expect(reader.sessionHistorySources({ agentSessionId: sid, ...local })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  await expect(reader.sessionHistoryPage(sid, { refreshNativeSource: true, cursor: 'earlier' })).rejects.toMatchObject({ code: 'INVALID_AGENT_SESSION_HISTORY_OPTIONS' })
  await expect(reader.sessionHistoryPage(sid, { refreshNativeSource: true, nativeSource: 'previous' })).rejects.toMatchObject({ code: 'INVALID_AGENT_SESSION_HISTORY_OPTIONS' })
  expect(f.call).not.toHaveBeenCalled(); expect(f.subscribe).not.toHaveBeenCalled()
  expect(page).not.toHaveBeenCalled(); expect(observe).not.toHaveBeenCalled()
})

it('revocation closes the scoped observer and a pending refresh, then denies the same device without another dispatch', async () => {
  const f = await fixture()
  const { sid, reader } = f
  const notify = vi.fn()
  const watch = await reader.observeSessionHistory(sid, notify)
  const started = Promise.withResolvers<void>(), held = Promise.withResolvers<void>()
  const original = f.client.sessionHistoryPage.bind(f.client)
  const page = vi.spyOn(f.client, 'sessionHistoryPage').mockImplementationOnce(async (...args) => {
    started.resolve()
    await held.promise
    return original(...args)
  })
  const pending = reader.sessionHistoryPage(sid, { refreshNativeSource: true }).then(() => 'delivered', () => 'interrupted')
  try {
    await started.promise
    await f.authority.revoke(f.authority.devices()[0]!.deviceId)
    await vi.waitFor(() => expect(watch.closed.aborted).toBe(true), { timeout: 5_000 })
    expect(await pending).toBe('interrupted')
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'unavailable', source: watch.source, agentSessionId: sid }))
    await expect(reader.sessionHistoryPage(sid)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    expect(page).toHaveBeenCalledTimes(1)
    expect(f.subscribe).toHaveBeenCalledTimes(1)
  } finally { held.resolve() }
})

it('cancels a timeline awaiting a late transport reply on reader or device disposal', async () => {
  for (const cause of ['device', 'reader']) {
    const device = new AbortController()
    const result = Promise.withResolvers<never>()
    const call = vi.fn(() => result.promise)
    const reader = await connectHostedHistoryReader({ rpc: { call, subscribe: vi.fn() }, fence: hostedTestFence, closed: device.signal })
    const pending = reader.sessionTimeline('retained').then(() => 'delivered', () => 'interrupted')
    if (cause === 'device') device.abort()
    else await reader.dispose()
    expect(await pending).toBe('interrupted')
    await expect(reader.sessionTimeline('retained')).rejects.toBeTruthy()
    expect(call).toHaveBeenCalledTimes(1)
    await reader.dispose()
    result.reject(Error('late reply'))
  }
})

it('refuses a different Session, repeated directory position or replaced owner even when the reply fits the transport', async () => {
  const f = await fixture()
  const { reader, sid, other } = f
  const foreign = await f.client.sessionHistorySources({ agentSessionId: other })
  const sources = vi.spyOn(f.client, 'sessionHistorySources').mockResolvedValueOnce(foreign).mockResolvedValueOnce(foreign)
  await expect(reader.sessionHistorySources({ agentSessionId: sid })).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  await expect(reader.sessionHistorySources({ limit: 1, afterAgentSessionId: other })).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  expect(sources).toHaveBeenCalledTimes(2)
  const original = f.client.sessionHistoryPage.bind(f.client)
  vi.spyOn(f.client, 'sessionHistoryPage').mockResolvedValueOnce(await original(other)).mockImplementationOnce(async (...args) => {
    const page = await original(...args)
    f.identity.ownerInstanceId = 'new-owner'
    return page
  })
  await expect(reader.sessionHistoryPage(sid)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  const timeline = await f.client.sessionTimeline(other)
  vi.spyOn(f.client, 'sessionTimeline').mockResolvedValueOnce(timeline)
  await expect(reader.sessionTimeline(sid)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  await expect(reader.sessionHistoryPage(sid)).rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })
})

it('discards a foreign watch event and releases a late subscription exactly once', async () => {
  const f = await fixture()
  const { reader, sid, other } = f
  const observer = vi.spyOn(f.client, 'observeSessionHistory')
  const notify = vi.fn()
  const watch = await reader.observeSessionHistory(sid, notify)
  const send = observer.mock.calls[0]![1]
  send({ kind: 'invalidated', agentSessionId: other, source: watch.source })
  await vi.waitFor(() => expect(watch.closed.aborted).toBe(true), { timeout: 5_000 })
  expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'unavailable', code: 'CONTROL_PROTOCOL_ERROR', agentSessionId: sid }))
  const lease = { subscriptionId: 'late', dispose: vi.fn(async () => {}) }
  const pending = Promise.withResolvers<typeof lease>()
  const narrow = await connectHostedHistoryReader({ rpc: { call: vi.fn(), subscribe: () => pending.promise }, fence: f.fence })
  const listener = vi.fn()
  const opening = narrow.observeSessionHistory(sid, listener)
  const interrupted = expect(opening).rejects.toMatchObject({ name: 'AbortError' })
  await narrow.dispose()
  await interrupted
  pending.resolve(lease)
  await vi.waitFor(() => expect(lease.dispose).toHaveBeenCalledTimes(1))
  expect(listener).not.toHaveBeenCalled()
})

it('stops a refused device before reading and releases an observation acquired across an owner change', async () => {
  const f = await fixture()
  const page = vi.spyOn(f.client, 'sessionHistoryPage')
  const watch = vi.spyOn(f.client, 'observeSessionHistory')
  const denied = new AgentMuxError('The device authorization changed.', 'CONTROL_PERMISSION_DENIED')
  vi.spyOn(f.authority, 'assertCurrentKey').mockRejectedValueOnce(denied).mockRejectedValueOnce(denied)
  await expect(f.reader.sessionHistoryPage(f.sid, { refreshNativeSource: true })).rejects.toMatchObject({ code: denied.code })
  await expect(f.reader.observeSessionHistory(f.sid, vi.fn())).rejects.toMatchObject({ code: denied.code })
  expect(page).not.toHaveBeenCalled()
  expect(watch).not.toHaveBeenCalled()
  const release = vi.fn()
  watch.mockImplementationOnce(async () => {
    f.identity.ownerInstanceId = 'replaced-during-admission'
    return { source: { providerId: 'claude', nativeSessionId: 'native-main' }, dispose: release }
  })
  await expect(f.reader.observeSessionHistory(f.sid, vi.fn())).rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })
  expect(watch).toHaveBeenCalledTimes(1)
  expect(release).toHaveBeenCalledTimes(1)
})
