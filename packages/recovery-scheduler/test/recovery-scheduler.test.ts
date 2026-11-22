import { expect, it, vi } from 'vitest'
import { RecoveryScheduler } from '../src/index.js'

it('does not let a later due time postpone another recovery in the same dependency', async () => {
  vi.useFakeTimers()
  const check = vi.fn(async () => 'finished' as const)
  const scheduler = new RecoveryScheduler({
    concurrency: 2, dispatchIntervalMs: 250, quietIntervalMs: 5000, progressIntervalMs: 250
  }, check, (_candidate, error) => { throw error })
  try {
    const now = Date.now()
    const later = { key: 'later', operation: 'later', dependency: 'runtime', notBefore: now + 60_000 }
    const earlier = { key: 'earlier', operation: 'earlier', dependency: 'runtime', notBefore: now + 100 }
    scheduler.offer(later)
    scheduler.offer(earlier)
    await vi.advanceTimersByTimeAsync(100)
    expect(check).toHaveBeenCalledExactlyOnceWith(earlier)
  } finally {
    scheduler.close()
    vi.useRealTimers()
  }
})
