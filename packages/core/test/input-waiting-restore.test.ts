/// <reference lib="es2024.promise" />
import { afterEach, expect, it, vi } from 'vitest'
import type { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import type { AgentInputJournalEntry, AgentInputWaitRef } from '../src/agent-input-wait.js'
import type { AgentMuxClientEventPublisher } from '../src/client-event-publisher.js'
import { AgentMuxError } from '../src/errors.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.useRealTimers()
  try { for (const close of cleanup.splice(0).reverse()) await close() }
  finally { vi.restoreAllMocks(); vi.unstubAllEnvs() }
})

function unavailable(): never {
  throw new AgentMuxError('The saved input page could not be read.', 'MESSAGE_QUEUE_UNAVAILABLE')
}

async function fixture() {
  const h = await rpcOwnerFixture(['recipient'])
  cleanup.push(h.close)
  const queue = Reflect.get(h.client, 'messageQueue') as DurableAgentMuxMessageQueue
  const publisher = Reflect.get(h.client, 'publisher') as AgentMuxClientEventPublisher
  const wake = () => publisher.publish({ type: 'connection-state', state: 'restored',
    observationOrigin: { kind: 'runtime-connection', boundary: 'core-ctxmux' }, evidence: { source: 'run-process', observedAt: 1 } })
  const settled = async () => {
    while (Reflect.get(h.client, 'inputWaitingRestore')) await Reflect.get(h.client, 'inputWaitingRestore')
    await Reflect.get(h.client, 'inputWaitingRecipients').waitForIdle()
  }
  const advance = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await settled() }
  const save = async () => {
    const { run, providerId, executorId } = h.client.agentSession('recipient')
    return (await queue.savePromptInput({
      key: { kind: 'prompt', agentSessionId: 'recipient', expectedRun: run, submissionId: 'retained-input' },
      execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun: run },
      environment: { providerId, executorId },
      source: { kind: 'prompt', prompt: 'Retained input', authorHuman: true, recoveryAuthorization: 'local-human' }
    }))!
  }
  return { ...h, queue, wake, settled, advance, save }
}

it('coalesces reconnects during the last failed page read and delivers the original wait once', async () => {
  const h = await fixture(), saved = await h.save()
  const read = h.queue.readRestorablePromptInputs.bind(h.queue)
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  cleanup.push(async () => release.resolve())
  let attempts = 0
  const pages = vi.spyOn(h.queue, 'readRestorablePromptInputs').mockImplementation(async (cut, ...args) => {
    if (++attempts === 5) { entered.resolve(); await release.promise }
    if (attempts <= 5) unavailable()
    return read(cut, ...args)
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  h.wake(); await h.settled()
  for (const delay of [150, 600, 2_400]) await h.advance(delay)
  await vi.advanceTimersByTimeAsync(9_600)
  await entered.promise
  for (let i = 0; i < 32; i++) h.wake()
  await Promise.resolve()
  expect(pages).toHaveBeenCalledTimes(5)
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
  vi.useRealTimers()
  release.resolve()
  await h.settled()
  expect(pages.mock.calls.filter(([cut]) => cut === 0)).toHaveLength(6)
  expect(h.inner.kernel.input).toHaveBeenCalledTimes(2)
  expect(await h.client.inspectAgentInput({ key: saved.intent.key })).toMatchObject({ ref: saved.control.ref, status: 'terminal-confirmed' })
})

it('starts the next storage backoff at the advanced cut after a full page of progress', async () => {
  const h = await fixture(), first = await h.save()
  // Use controlled pages so 101 real dispatches do not obscure the cursor and timer costs.
  const page = (sequence: number): AgentInputJournalEntry => {
    const key = { ...first.intent.key, submissionId: 'saved-' + sequence }
    return { ...first, sequence, intent: { ...first.intent, key },
      control: { ...first.control, ref: { ...first.control.ref, key } } }
  }
  const entries = Array.from({ length: 101 }, (_, index) => page(index + 1))
  const seen: AgentInputWaitRef[] = [], cuts: number[] = []
  vi.spyOn(h.client as unknown as { retainOriginalInputWait(ref: AgentInputWaitRef): Promise<void> },
    'retainOriginalInputWait').mockImplementation(async ref => { seen.push(ref) })
  vi.spyOn(h.queue, 'readRestorablePromptInputs').mockImplementation(async (cut = 0) => {
    cuts.push(cut)
    if (cuts.length <= 4 || cuts.length === 6) unavailable()
    return entries.slice(cut, cut + 100)
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  h.wake(); await h.settled()
  for (const delay of [150, 600, 2_400, 9_600, 149]) await h.advance(delay)
  expect(cuts).toEqual([0, 0, 0, 0, 0, 100])
  expect(seen).toHaveLength(100)
  await h.advance(1)
  expect(cuts[6]).toBe(100)
  expect(seen).toEqual(entries.map(entry => entry.control.ref))
  const done = cuts.length
  h.wake(); await h.advance(60_000)
  expect(cuts).toHaveLength(done)
})

it.each([[0, 5], [1, 5], [5, 6]])('bounds failed reads when reconnects arrive on attempt %i', async (burst, total) => {
  const h = await fixture()
  let attempts = 0
  vi.spyOn(h.queue, 'readRestorablePromptInputs').mockImplementation(async () => {
    if (++attempts === burst) for (let i = 0; i < 32; i++) h.wake()
    return unavailable()
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  h.wake(); await h.settled()
  for (const [index, delay] of [150, 600, 2_400, 9_600].entries()) {
    await h.advance(delay - 1)
    expect(attempts).toBe(index + 1)
    await h.advance(1)
  }
  expect(attempts).toBe(total)
  await h.advance(60_000)
  expect(attempts).toBe(total)
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
})

it('drops a coalesced reconnect on disposal while the last cold read is pending', async () => {
  const h = await fixture(), release = Promise.withResolvers<void>()
  cleanup.push(async () => release.resolve())
  let attempts = 0
  vi.spyOn(h.queue, 'readRestorablePromptInputs').mockImplementation(async () => {
    if (++attempts === 5) await release.promise
    return unavailable()
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  h.wake(); await h.settled()
  for (const delay of [150, 600, 2_400]) await h.advance(delay)
  await vi.advanceTimersByTimeAsync(9_600)
  expect(attempts).toBe(5)
  h.wake()
  const closing = h.client.dispose()
  try { await vi.waitFor(() => expect(Reflect.get(h.client, 'inputWaitingDisposed')).toBe(true)) }
  finally { release.resolve(); await closing }
  h.wake(); await h.advance(60_000)
  expect(attempts).toBe(5)
  expect(h.inner.kernel.input).not.toHaveBeenCalled()
})
