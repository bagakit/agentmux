import { expect, it, vi } from 'vitest'
import { AutomationPlans, AutomationRuntime } from '../src/runtime.js'

it('coalesces source wakeups on one timer and cancels only the original source', async () => {
  vi.useFakeTimers()
  try {
    const runtime = new AutomationRuntime(() => Date.now())
    const clock = vi.fn(), events = vi.fn()
    runtime.wake(clock, 1000)
    runtime.wake(events, 2000)
    for (let i = 0; i < 1000; i++) runtime.wake(events, 2000)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(clock).toHaveBeenCalledOnce()
    expect(events).not.toHaveBeenCalled()
    runtime.wake(clock, 1)
    runtime.cancel(clock)
    await vi.advanceTimersByTimeAsync(1000)
    expect(events).toHaveBeenCalledOnce()
    expect(clock).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toEqual(0)
  } finally { vi.useRealTimers() }
})

it('serializes one exact destination across independent sources without blocking another target', async () => {
  const runtime = new AutomationRuntime()
  const pending = Promise.withResolvers<void>()
  const shared = ['thread','original'] as const
  const abort = new AbortController()
  const cancelled = new AbortController()
  const call = vi.fn()
  const first = runtime.dispatch(shared, () => pending.promise, abort.signal)
  expect(runtime.busy(shared)).toBe(true)
  expect(runtime.busy(['thread','independent'])).toBe(false)
  const second = runtime.dispatch(shared, async () => call('cancelled'), cancelled.signal)
  const third = runtime.dispatch(shared, async () => call('third'), abort.signal)
  cancelled.abort()
  await runtime.dispatch(['thread','other'], async () => call('other'), abort.signal)
  expect(call.mock.calls).toEqual([['other']])
  pending.resolve()
  await Promise.all([first, second, third])
  expect(call.mock.calls).toEqual([['other'], ['third']])
  expect(runtime.busy(shared)).toBe(false)
})

it('pins the selected keys, actor and expiry even when original preview arguments change', () => {
  let now = 0
  const plans = new AutomationPlans('local', () => 'token', () => now)
  const item = { itemId: 'i', ref: { hostId: 'local', kind: 'schedule' as const, scheduleId: 'original' }, basis: 'v1' }
  const plan = plans.preview('owner', { batchId: 'batch', action: 'pause', items: [item] }, () => ({ eligibility: 'ready' }))
  const request = { planId: plan.planId, batchId: 'batch', items: [{ itemId: 'i', operationId: 'op' }] }
  item.ref.scheduleId = 'another'
  expect(plans.select('owner', request)?.items[0]?.ref).toMatchObject({ scheduleId: 'original' })
  expect(plans.select('other', request)).toBeUndefined()
  now = plan.expiresAt
  expect(plans.select('owner', request)).toBeUndefined()
})
