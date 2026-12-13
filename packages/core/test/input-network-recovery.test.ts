import { afterEach, expect, it, vi } from 'vitest'
import type { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import type { AgentMuxClientEventPublisher } from '../src/client-event-publisher.js'
import { InputRechecks } from '../src/agent-input-recheck.js'
import { AgentMuxError } from '../src/errors.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.useRealTimers()
  try { for (const close of cleanup.splice(0).reverse()) await close() }
  finally { vi.restoreAllMocks(); vi.unstubAllEnvs() }
})

async function fixture() {
  const h = await rpcOwnerFixture(['recipient'])
  cleanup.push(h.close)
  const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const key = (id: string) => ({ kind: 'prompt' as const, agentSessionId: 'recipient',
    expectedRun: { runId: 'run-recipient' }, submissionId: id })
  const status = vi.mocked(h.inner.kernel.status as (id: string) => Promise<ReturnType<typeof h.run>>)
  const read = async (id: string) => (await h.client.inspectAgentInput({ key: key(id) }))!
  const settled = async () => {
    while (Reflect.get(h.client, 'inputWaitingRestore')) await Reflect.get(h.client, 'inputWaitingRestore')
    await Reflect.get(h.client, 'inputWaitingRecipients').waitForIdle()
  }
  const submit = async (id: string) => {
    await h.client.submitAgentPrompt({ agentSessionId: 'recipient', expectedRun: key(id).expectedRun, operationId: id,
      prompt: id, execution: 'immediate', authorHuman: true, admissionIntent: { kind: 'manual-actor' } })
    await settled()
    return read(id)
  }
  const advance = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await settled() }
  const reconnect = () => (Reflect.get(h.client, 'publisher') as AgentMuxClientEventPublisher).publish({
    type: 'connection-state', state: 'restored', observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' },
    evidence: { source: 'run-process', observedAt: Date.now() } })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  return { ...h, status, submit, read, queue, advance, reconnect, settled }
}

const burst = [500, 1_000, 2_000, 4_000, 8_000]

it.each(['ECONNRESET', 'ETIMEDOUT', 'CTXMUX_UNAVAILABLE'])(
  'keeps one committed wait through a silent %s outage without growing the journal', async code => {
    const h = await fixture()
    const failure = () => code === 'CTXMUX_UNAVAILABLE' ? new AgentMuxError('Temporarily offline', code)
      : Object.assign(new Error('Temporarily offline'), { code })
    h.status.mockImplementation(async () => { throw failure() })
    const saved = await h.submit('transient')
    const initial = await h.queue.readJournal()
    expect(saved).toMatchObject({ status: 'waiting', observation: 'owned', admission: null })
    for (const delay of burst) await h.advance(delay)
    expect(h.status).toHaveBeenCalledTimes(6)
    expect(h.inner.kernel.input).not.toHaveBeenCalled()
    expect((await h.queue.readJournal()).length).toBe(initial.length)
    h.status.mockImplementation(async id => h.run(id))
    await h.advance(90_000)
    expect(await h.read('transient')).toMatchObject({ ref: saved.ref, status: 'terminal-confirmed' })
    expect(h.inner.kernel.input).toHaveBeenCalledTimes(2)
    await h.advance(180_000)
    expect(h.inner.kernel.input).toHaveBeenCalledTimes(2)
  })

it('shares one slow probe per recipient and wakes its siblings when the transport accepts input', async () => {
  const h = await fixture()
  h.status.mockRejectedValue(new AgentMuxError('Offline', 'CTXMUX_UNAVAILABLE'))
  const saved = []
  for (const id of ['first', 'second', 'third']) saved.push(await h.submit(id))
  for (const delay of burst) await h.advance(delay)
  const before = h.status.mock.calls.length
  await h.advance(90_000)
  expect(h.status.mock.calls.length - before).toBe(1)
  h.status.mockImplementation(async id => h.run(id))
  await h.advance(90_000)
  expect(h.inner.kernel.input).toHaveBeenCalledTimes(6)
  for (const item of saved) expect(await h.client.inspectAgentInput({ key: item.key })).toMatchObject({
    ref: item.ref, status: 'terminal-confirmed'
  })
  const done = h.status.mock.calls.length
  await h.advance(180_000)
  expect(h.status).toHaveBeenCalledTimes(done)
})

it('stopping a parked original revokes its wake even after a connection event and a late timer', async () => {
  const h = await fixture()
  h.status.mockRejectedValue(new AgentMuxError('Offline', 'CTXMUX_UNAVAILABLE'))
  const saved = await h.submit('cancel')
  for (const delay of burst) await h.advance(delay)
  expect((await h.read('cancel')).observation).toBe('owned')
  await h.client.stopAgentInputWaiting({ ref: saved.ref, cancelOperationId: 'stop-original' })
  h.status.mockImplementation(async id => h.run(id))
  h.reconnect()
  await h.settled()
  await h.advance(180_000)
  expect(h.status).toHaveBeenCalledTimes(6)
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
  expect(await h.read('cancel')).toMatchObject({ ref: saved.ref, status: 'stopped' })
})

it('shares one timer across transports and alternates them even when a failing probe immediately parks again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  type Job = { transportRetries: number; name: string; channel: 'native' | 'transport' }
  const visited: string[] = []
  const rechecks = new InputRechecks<Job>(job => {
    visited.push(job.name)
    rechecks.schedule(job, job.channel)
  })
  const jobs = Array.from({ length: 101 }, (_, i): Job => ({
    transportRetries: burst.length, name: String(i), channel: i < 100 ? 'transport' : 'native'
  }))
  for (const job of jobs) rechecks.schedule(job, job.channel)
  for (let i = 0; i < 4; i++) {
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersToNextTimerAsync()
  }
  expect(visited).toEqual(['0', '100', '1', '100'])
  for (const job of jobs) rechecks.cancel(job)
  expect(vi.getTimerCount()).toBe(0)
})
