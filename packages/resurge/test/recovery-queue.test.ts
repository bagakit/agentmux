import { expect, it, vi } from 'vitest'
import { RecoveryQueue, type RecoveryCandidate } from '../src/index.js'

it('keeps the new entry when a removed candidate is offered again during its old check', async () => {
  vi.useFakeTimers()
  let finish!: (result: 'finished') => void
  const first = new Promise<'finished'>(resolve => { finish = resolve })
  const check = vi.fn((candidate) => check.mock.calls.length === 1 ? first : Promise.resolve('finished' as const))
  const queue = new RecoveryQueue({
    concurrency: 2, dispatchIntervalMs: 10, quietIntervalMs: 100, progressIntervalMs: 10
  }, check, (_candidate, error) => { throw error })
  try {
    const candidate = { key: 'session', operation: 'original', dependency: 'runtime', notBefore: Date.now() }
    queue.offer(candidate)
    await vi.advanceTimersByTimeAsync(1)
    const selected = check.mock.calls[0]![0]
    queue.remove(candidate.key)
    queue.offer(candidate)
    const replacement = queue.pending(candidate.key)!
    expect(replacement).not.toBe(selected)
    expect(queue.current(selected)).toBe(false)
    candidate.dependency = 'mutated by caller'
    finish('finished')
    await vi.advanceTimersByTimeAsync(1)
    expect(queue.pending(candidate.key)).toBe(replacement)
    expect(replacement.dependency).toBe('runtime')
    await vi.advanceTimersByTimeAsync(100)
    expect(check).toHaveBeenLastCalledWith(replacement)
  } finally {
    queue.close()
    vi.useRealTimers()
  }
})

it.each([2, 2048])('bounds the wait for work and ordinary checks with %i older peers', async count => {
  vi.useFakeTimers()
  const started: [string, number][] = [], now = Date.now()
  const queue = new RecoveryQueue({
    concurrency: 1, dispatchIntervalMs: 10, quietIntervalMs: 10, progressIntervalMs: 10
  }, async candidate => {
    started.push([candidate.key, Date.now() - now])
    return 'finished'
  }, (_candidate, error) => { throw error })
  try {
    const slot = { dependency: 'runtime', notBefore: now }
    for (let i = 0; i < count; i++) queue.offer({ ...slot, key: 'idle-' + i, operation: 'idle-' + i })
    for (let i = 0; i < 4; i++) queue.offer({ ...slot, key: 'work-' + i, operation: 'work-' + i, expedite: true })
    await vi.advanceTimersByTimeAsync(50)
    expect(started).toEqual([['work-0', 0], ['work-1', 10], ['idle-0', 20], ['work-2', 30], ['work-3', 40], ['idle-1', 50]])
    expect(queue.snapshot()).toMatchObject({ waiting: count - 2, inFlight: 0 })
  } finally {
    queue.close()
    vi.useRealTimers()
  }
})

it('updates queued urgency without losing due times, cancellation or dependency turns', async () => {
  vi.useFakeTimers()
  const started: string[] = [], now = Date.now()
  const queue = new RecoveryQueue({
    concurrency: 2, dispatchIntervalMs: 10, quietIntervalMs: 10, progressIntervalMs: 10
  }, async candidate => { started.push(candidate.key); return 'finished' }, (_candidate, error) => { throw error })
  try {
    const slot = { dependency: 'runtime', notBefore: now, operation: 'original' }
    queue.offer({ ...slot, key: 'idle' })
    queue.offer({ ...slot, key: 'later', expedite: true, notBefore: now + 50 })
    queue.offer({ ...slot, key: 'cancelled', expedite: true })
    queue.remove('cancelled')
    queue.offer({ ...slot, key: 'work' })
    queue.offer({ ...slot, key: 'work', expedite: true })
    queue.offer({ ...slot, key: 'peer', dependency: 'other' })
    await vi.advanceTimersByTimeAsync(49)
    expect(started).toEqual(['work', 'peer', 'idle'])
    await vi.advanceTimersByTimeAsync(1)
    expect(started).toEqual(['work', 'peer', 'idle', 'later'])
    expect(queue.snapshot()).toMatchObject({ waiting: 0, inFlight: 0 })
  } finally {
    queue.close()
    vi.useRealTimers()
  }
})

it('preserves a vacated dependency cooldown without slowing another dependency', async () => {
  vi.useFakeTimers()
  const check = vi.fn(async () => 'finished' as const)
  const queue = new RecoveryQueue({
    concurrency: 2, dispatchIntervalMs: 10, quietIntervalMs: 100, progressIntervalMs: 10
  }, check, (_candidate, error) => { throw error })
  try {
    queue.tryAcquire('a')!('stalled')
    await vi.advanceTimersByTimeAsync(10)
    expect(queue.tryAcquire('a')).toBeUndefined()
    queue.tryAcquire('b')!('progress')
    queue.offer({ key: 'session', operation: 'original', dependency: 'a', notBefore: Date.now() })
    await vi.advanceTimersByTimeAsync(89)
    expect(check).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(check).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(vi.getTimerCount()).toBe(0)
    expect(queue.tryAcquire('a')).toBeTypeOf('function')
  } finally {
    queue.close()
    vi.useRealTimers()
  }
})

it('accelerates only the dependency that made progress', async () => {
  vi.useFakeTimers()
  const observed: string[] = []
  const queue = new RecoveryQueue({
    concurrency: 2, dispatchIntervalMs: 10, quietIntervalMs: 100, progressIntervalMs: 10
  }, async candidate => {
    observed.push(candidate.key)
    return candidate.key === 'progress' ? 'progress' : 'finished'
  }, (_candidate, error) => { throw error })
  try {
    const notBefore = Date.now()
    queue.offer({ key: 'progress', operation: 'first-a', dependency: 'a', notBefore })
    queue.offer({ key: 'first-b', operation: 'first-b', dependency: 'b', notBefore })
    queue.offer({ key: 'second-a', operation: 'second-a', dependency: 'a', notBefore })
    queue.offer({ key: 'second-b', operation: 'second-b', dependency: 'b', notBefore })
    await vi.advanceTimersByTimeAsync(55)
    expect(observed).toEqual(['progress', 'first-b', 'second-a'])
    await vi.advanceTimersByTimeAsync(60)
    expect(observed).toEqual(['progress', 'first-b', 'second-a', 'second-b'])
  } finally {
    queue.close()
    vi.useRealTimers()
  }
})

it('does not let a later due time postpone another recovery in the same dependency', async () => {
  vi.useFakeTimers()
  const check = vi.fn(async () => 'finished' as const)
  const queue = new RecoveryQueue({
    concurrency: 2, dispatchIntervalMs: 250, quietIntervalMs: 5000, progressIntervalMs: 250
  }, check, (_candidate, error) => { throw error })
  try {
    const now = Date.now()
    const later = { key: 'later', operation: 'later', dependency: 'runtime', notBefore: now + 60_000 }
    const earlier = { key: 'earlier', operation: 'earlier', dependency: 'runtime', notBefore: now + 100 }
    queue.offer(later)
    queue.offer(earlier)
    await vi.advanceTimersByTimeAsync(100)
    expect(check).toHaveBeenCalledExactlyOnceWith(earlier)
  } finally {
    queue.close()
    vi.useRealTimers()
  }
})

it('keeps ready peers moving when a candidate is locally busy', async () => {
  vi.useFakeTimers()
  let first = true
  const check = vi.fn(async ({ key }: RecoveryCandidate) => {
    if (key === 'busy' && first) {
      first = false
      return 'deferred' as const
    }
    return 'progress' as const
  })
  const queue = new RecoveryQueue({ concurrency: 2, dispatchIntervalMs: 10, quietIntervalMs: 100, progressIntervalMs: 10 },
    check, (_candidate, error) => { throw error })
  try {
    for (const [key, dependency] of [['busy', 'original'], ['peer', 'original'], ['other', 'independent']] as const) {
      queue.offer({ key, operation: key, dependency, notBefore: Date.now() })
    }
    await vi.advanceTimersByTimeAsync(25)
    expect(check.mock.calls.map(([candidate]) => candidate.key)).toEqual(['busy', 'other', 'peer'])
    expect(queue.pending('busy')).toBeDefined()
    await vi.advanceTimersByTimeAsync(74)
    expect(check.mock.calls.map(([candidate]) => candidate.key)).toEqual(['busy', 'other', 'peer'])
    await vi.advanceTimersByTimeAsync(2)
    expect(check.mock.calls.map(([candidate]) => candidate.key)).toEqual(['busy', 'other', 'peer', 'busy'])
  } finally {
    queue.close()
    vi.useRealTimers()
  }
})

it('does not poll a single deferred candidate at the global dispatch rate', async () => {
  vi.useFakeTimers()
  const check = vi.fn(async () => 'deferred' as const)
  const queue = new RecoveryQueue({ concurrency: 2, dispatchIntervalMs: 10, quietIntervalMs: 100, progressIntervalMs: 10 },
    check, (_candidate, error) => { throw error })
  try {
    queue.offer({ key: 'busy', operation: 'original', dependency: 'original', notBefore: Date.now() })
    await vi.advanceTimersByTimeAsync(99)
    expect(check).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(check).toHaveBeenCalledTimes(3)
    queue.remove('busy')
    await vi.advanceTimersByTimeAsync(100)
    expect(check).toHaveBeenCalledTimes(3)
  } finally {
    queue.close()
    vi.useRealTimers()
  }
})


it('reports an observer failure once and keeps admitting and releasing recovery slots', async () => {
  vi.useFakeTimers()
  const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
  const check = vi.fn(async () => 'finished' as const)
  const queue = new RecoveryQueue({
    concurrency: 1, dispatchIntervalMs: 10, quietIntervalMs: 100, progressIntervalMs: 10
  }, check, (_candidate, error) => { throw error }, () => { throw Error('The observation sink failed') })
  try {
    const release = queue.tryAcquire('first')
    expect(release).toBeTypeOf('function')
    expect(queue.snapshot().inFlight).toBe(1)
    release!('finished')
    expect(queue.snapshot().inFlight).toBe(0)
    const queued = { key: 'session', operation: 'operation', dependency: 'second', notBefore: Date.now() }
    queue.offer(queued)
    await vi.advanceTimersByTimeAsync(11)
    expect(check).toHaveBeenCalledWith(queued)
    expect(queue.snapshot()).toMatchObject({ waiting: 0, inFlight: 0 })
    expect(warning).toHaveBeenCalledOnce()
  } finally {
    queue.close()
    warning.mockRestore()
    vi.useRealTimers()
  }
})
