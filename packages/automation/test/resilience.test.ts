import { setImmediate } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BatchPlan } from '../src/index.js'
import { AutomationPlans, AutomationRuntime } from '../src/runtime.js'

describe('shared wake-up', () => {
  afterEach(() => { vi.useRealTimers() })

  it('honors cancellation and replacement before a peer starts, even at the same deadline', () => {
    vi.useFakeTimers({ now: 0 })
    const runtime = new AutomationRuntime(Date.now)
    const stopped = vi.fn(), deferred = vi.fn(), replaced = vi.fn()
    const healthy = vi.fn(() => runtime.cancel(replaced))
    const first = vi.fn().mockImplementationOnce(() => {
      runtime.cancel(stopped)
      runtime.cancel(deferred)
      runtime.wake(deferred, 30)
      // The new request has the same deadline, but the old turn lost its place.
      runtime.cancel(replaced)
      runtime.wake(replaced, 0)
      runtime.wake(first, 20)
      runtime.wake(first, 50)
    })
    for (const turn of [first, stopped, deferred, replaced, healthy]) runtime.wake(turn, 10)
    vi.advanceTimersByTime(10)
    expect(first).toHaveBeenCalledOnce()
    expect(healthy).toHaveBeenCalledOnce()
    expect(stopped).not.toHaveBeenCalled()
    expect(replaced).not.toHaveBeenCalled()
    expect(deferred).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(20)
    expect(first).toHaveBeenCalledTimes(2)
    expect(deferred).not.toHaveBeenCalled()
    vi.advanceTimersByTime(10)
    expect(deferred).toHaveBeenCalledOnce()
    expect(stopped).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('drains overdue sources once on a late timer and preserves the future deadline', () => {
    vi.useFakeTimers()
    let now = 0
    const runtime = new AutomationRuntime(() => now)
    const early = vi.fn(), delayed = vi.fn(), future = vi.fn()
    runtime.wake(early, 100)
    runtime.wake(delayed, 15)
    runtime.wake(future, 40)
    runtime.wake(early, 5)
    now = 30
    vi.advanceTimersByTime(5)
    expect(early).toHaveBeenCalledOnce()
    expect(delayed).toHaveBeenCalledOnce()
    expect(future).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    now = 40
    vi.advanceTimersByTime(10)
    expect(future).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('lets a short wait preempt a 30-day deadline without repeatedly polling on timer overflow', () => {
    vi.useFakeTimers({ now: 0 })
    const runtime = new AutomationRuntime(Date.now)
    const month = 30 * 24 * 60 * 60 * 1000
    const calls: [string, number][] = []
    runtime.wake(() => { calls.push(['monthly', Date.now()]) }, month)
    runtime.wake(() => { calls.push(['urgent', Date.now()]) }, 25)
    vi.advanceTimersByTime(25)
    expect(calls).toEqual([['urgent', 25]])
    expect(vi.getTimerCount()).toBe(1)
    // Move one timer at a time. An overflowing Node delay becomes a 1 ms loop.
    for (let i = 0; i < 100 && vi.getTimerCount() > 0; i++) vi.advanceTimersToNextTimer()
    expect(calls).toEqual([['urgent', 25], ['monthly', month]])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports sync and async failures without waiting for them or dropping healthy turns', async () => {
    vi.useFakeTimers({ now: 0 })
    const report = vi.fn(), healthy = vi.fn()
    const runtime = new AutomationRuntime(Date.now, report)
    const delayed = Promise.withResolvers<void>()
    const syncError = new Error('failed before dispatch'), asyncError = new Error('failed after dispatch')
    runtime.wake(() => delayed.promise, 5)
    runtime.wake(() => { throw syncError }, 5)
    runtime.wake(healthy, 5)
    await vi.advanceTimersByTimeAsync(5)
    expect(healthy).toHaveBeenCalledOnce()
    expect(report.mock.calls).toEqual([[syncError]])
    runtime.wake(healthy, 1)
    await vi.advanceTimersByTimeAsync(1)
    expect(healthy).toHaveBeenCalledTimes(2)
    delayed.reject(asyncError)
    await vi.advanceTimersByTimeAsync(0)
    expect(report.mock.calls).toEqual([[syncError], [asyncError]])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('destination queues', () => {
  it.each(['sync', 'async'])('releases the exact target after failure (%s) and preserves its successor', async mode => {
    const runtime = new AutomationRuntime()
    const target = ['thread', 'local', 'shared'] as const
    const signal = new AbortController().signal
    const failure = new Error(mode)
    const calls: string[] = []
    const failed = runtime.dispatch(target, () => {
      calls.push('started')
      if (mode === 'sync') throw failure
      return Promise.resolve().then(() => { calls.push('rejected'); throw failure })
    }, signal)
    const next = runtime.dispatch([...target], async () => {
      calls.push('next')
      return 'accepted'
    }, signal)
    await expect(failed).rejects.toBe(failure)
    await expect(next).resolves.toBe('accepted')
    expect(calls).toEqual(mode === 'sync' ? ['started', 'next'] : ['started', 'rejected', 'next'])
    expect(runtime.busy(target)).toBe(false)
  })

  it('releases an aborted delivery and skips already cancelled requests on the same target', async () => {
    const runtime = new AutomationRuntime()
    const target = ['thread', 'shared'] as const
    const active = new AbortController()
    const started = Promise.withResolvers<void>()
    const sent = runtime.dispatch(target, () => new Promise<void>((_, reject) => {
      active.signal.addEventListener('abort', () => reject(active.signal.reason), { once: true })
      started.resolve()
    }), active.signal)
    await started.promise
    expect(runtime.busy(target)).toBe(true)
    active.abort(new Error('stopped by owner'))
    await expect(sent).rejects.toBe(active.signal.reason)
    expect(runtime.busy(target)).toBe(false)
    const stale = vi.fn()
    await expect(runtime.dispatch(target, stale, active.signal)).resolves.toBeUndefined()
    expect(stale).not.toHaveBeenCalled()
    expect(runtime.busy(target)).toBe(false)
    await expect(runtime.dispatch(target, async () => 'accepted', new AbortController().signal)).resolves.toBe('accepted')
  })

  it('cancels a waiting item without unlocking its predecessor or delaying a distinct target', async () => {
    const runtime = new AutomationRuntime()
    const target = ['thread', 'a:b', 'c'] as const
    const signal = new AbortController().signal, waiting = new AbortController()
    const release = Promise.withResolvers<string>()
    const cancelled = vi.fn(), successor = vi.fn(async () => 'after')
    const running = runtime.dispatch(target, () => release.promise, signal)
    const skipped = runtime.dispatch(target, cancelled, waiting.signal)
    await setImmediate()
    waiting.abort()
    await expect(skipped).resolves.toBeUndefined()
    expect(runtime.busy(target)).toBe(true)
    const next = runtime.dispatch(target, successor, signal)
    const other = vi.fn(async () => 'independent')
    const independent = runtime.dispatch(['thread', 'a', 'b:c'], other, signal)
    await setImmediate()
    expect(other).toHaveBeenCalledOnce()
    await expect(independent).resolves.toBe('independent')
    expect(cancelled).not.toHaveBeenCalled()
    expect(successor).not.toHaveBeenCalled()
    release.resolve('original')
    await expect(Promise.all([running, next])).resolves.toEqual(['original', 'after'])
    expect(successor).toHaveBeenCalledOnce()
    expect(runtime.busy(target)).toBe(false)
  })
})

const rule = (itemId: string) => ({
  itemId, ref: { kind: 'schedule' as const, hostId: 'local', scheduleId: 'schedule-' + itemId }, basis: 'rev-' + itemId
})
const selection = ({ planId, batchId }: BatchPlan, ...ids: string[]) => ({
  planId, batchId, items: ids.map(itemId => ({ itemId, operationId: 'op-' + itemId }))
})

describe('preview ownership', () => {
  it('keeps the selected identity and basis independent of input and previous selection mutations', () => {
    const plans = new AutomationPlans('local', () => 'plan')
    const original = rule('one')
    const plan = plans.preview('owner', { action: 'pause', batchId: 'batch', items: [original] }, () => ({ eligibility: 'ready' }))
    const request = selection(plan, 'one')
    original.ref.scheduleId = 'replaced'
    original.basis = 'replaced'
    const first = plans.select('owner', request)!
    expect(first.items).toEqual([{ ...rule('one'), operationId: 'op-one' }])
    Reflect.set(first.items[0]!.ref, 'hostId', 'different-host')
    Reflect.set(first.items[0]!, 'basis', 'different-revision')
    expect(plans.select('owner', request)).toEqual({
      action: 'pause', items: [{ ...rule('one'), operationId: 'op-one' }]
    })
  })

  it('rejects an entire mixed request and preserves the original ready subset until exact expiry', () => {
    let now = 500
    const plans = new AutomationPlans('local', () => 'plan', () => now)
    const blocked = ['unchanged', 'managed', 'denied', 'unknown', 'conflict'] as const
    const items = ['first', ...blocked, 'last'].map(rule)
    const plan = plans.preview('owner', { action: 'resume-schedule', batchId: 'batch', items }, item => ({
      eligibility: blocked.find(status => status === item.itemId) ?? 'ready'
    }))
    const request = selection(plan, 'last', 'first')
    expect(plans.select('other', request)).toBeUndefined()
    expect(plans.select('owner', { ...request, batchId: 'another' })).toBeUndefined()
    expect(plans.select('owner', { ...request, planId: 'another' })).toBeUndefined()
    for (const itemId of [...blocked, 'unlisted']) {
      expect(plans.select('owner', selection(plan, 'first', itemId)), itemId).toBeUndefined()
    }
    expect(plans.select('owner', selection(plan, 'last'))?.items).toEqual([{ ...rule('last'), operationId: 'op-last' }])
    now += 119_999
    expect(plans.select('owner', request)).toEqual({
      action: 'resume-schedule', items: ['last', 'first'].map(id => ({ ...rule(id), operationId: 'op-' + id }))
    })
    now++
    expect(plans.select('owner', request)).toBeUndefined()
  })

  it('keeps 32 actionable previews despite ineligible traffic and only evicts the oldest on overflow', () => {
    let id = 0
    const plans = new AutomationPlans('local', () => 'token-' + ++id, () => 100)
    const preview = (eligibility: 'ready' | 'denied') => plans.preview('owner', {
      action: 'pause', batchId: 'batch-' + id, items: [rule('one')]
    }, () => ({ eligibility }))
    const select = (plan: BatchPlan) => plans.select('owner', selection(plan, 'one'))
    const live = Array.from({ length: 32 }, () => preview('ready'))
    for (let i = 0; i < 40; i++) expect(select(preview('denied'))).toBeUndefined()
    for (const plan of live) expect(select(plan)).toBeDefined()
    const newest = preview('ready')
    expect(select(live[0]!)).toBeUndefined()
    for (const plan of [...live.slice(1), newest]) expect(select(plan)).toBeDefined()
  })
})
