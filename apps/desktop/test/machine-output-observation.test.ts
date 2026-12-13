import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_OBSERVATION_TOOL_ID, OUTPUT_BUCKET_MS, outputThroughput } from '@agentmux/core/output-throughput'
import { parseToolkitSnapshot } from '@agentmux/core/toolkit'
import { MachineOutputObservation } from '../src/main/machine-output-observation'

afterEach(() => { vi.useRealTimers() })

it('shares a pending read, survives one cancelled lease and releases the final native reader', async () => {
  vi.useFakeTimers()
  const snapshot = outputThroughput([], 400000, 1, ['codex'], false)
  const read = vi.fn(async (_signal: AbortSignal) => snapshot)
  const owner = new MachineOutputObservation(read)
  const first = new AbortController(), second = new AbortController()
  const delivery = vi.fn()
  const handle = owner.subscribe(delivery, vi.fn(), second.signal)
  const cancelled = owner.inspect(first.signal)
  first.abort()
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
  expect(delivery).toHaveBeenCalledOnce()
  const latest = await owner.inspect(second.signal)
  expect(parseToolkitSnapshot(latest)).toEqual({ schema: 'agentmux.toolkit.v1', kind: 'throughput',
    toolId: AGENT_OBSERVATION_TOOL_ID, observation: snapshot })
  expect(read).toHaveBeenCalledOnce()
  expect(read.mock.calls[0]![0].aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(OUTPUT_BUCKET_MS)
  expect(delivery).toHaveBeenCalledTimes(2)
  handle.dispose()
  expect(read.mock.calls[0]![0].aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(OUTPUT_BUCKET_MS * 2)
  expect(read).toHaveBeenCalledTimes(2)
  owner.dispose()
  await expect(owner.inspect(second.signal)).rejects.toThrow('closed')
})

it('drops late frames and allows a fresh lease after failure', async () => {
  const sample = outputThroughput([], 400000, 0, [], true)
  const pending = Promise.withResolvers<typeof sample>()
  const read = vi.fn(async (_signal: AbortSignal) => sample)
    .mockImplementationOnce(() => pending.promise).mockRejectedValueOnce(new Error('failed'))
  const owner = new MachineOutputObservation(read)
  const controller = new AbortController()
  const stale = vi.fn()
  owner.subscribe(stale, vi.fn(), controller.signal).dispose()
  pending.resolve(sample)
  await expect(owner.inspect(controller.signal)).rejects.toThrow('failed')
  await expect(owner.inspect(controller.signal)).resolves.toMatchObject({ observation: sample })
  expect(stale).not.toHaveBeenCalled()
  expect(read.mock.calls.every(([signal]) => signal.aborted)).toBe(true)
  owner.dispose()
})
