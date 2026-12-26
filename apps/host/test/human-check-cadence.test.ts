import { execFileSync } from 'node:child_process'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import type { ContextSignal, UserContextChannel } from '@agentmux/core'
import { fixture, person, source } from './helpers/context-heartbeat.js'

const policy = { source, enabled: true, continuous: true, retention: 'full' } as const
const message = (id: string, at: number): ContextSignal => ({ id, at, kind: 'text', text: id, senderId: 'peer' })
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const start = (onDemand = false) => {
  vi.useFakeTimers()
  const collect = vi.fn<UserContextChannel['collect']>()
  const openLiveWindow = vi.fn((_source: typeof source, from: number) => from ? 'recent' : 'all')
  const host = fixture(false, undefined, undefined, [{
    adapterId: source.adapterId, account: async () => source.accountId, collect, openLiveWindow,
    capabilities: onDemand ? ['history', 'scheduled-history', 'on-demand'] : ['history']
  }])
  const status = async () => (await host.host.owner.call('context.sources', { source, includeCheckStatus: true }, person)).sources[0]!.checkStatus
  const configure = (continuous = true) => host.host.owner.call('context.source', { ...policy, continuous }, person)
  return { host, collect, openLiveWindow, status, configure }
}
afterEach(() => { vi.useRealTimers() })

it.each([true, false])('observes active conversations early, cools on overlap and stops on opt-out (on-demand %s)', async onDemand => {
  const { host, collect, status, configure } = start(onDemand)
  const first = message('first', Date.now())
  const transient = message('transient', Date.now() + 4000)
  const taps: number[] = []
  collect.mockImplementation(async (_source, _cursor, check) => {
    await check()
    taps.push(Date.now())
    const events = taps.length === 1 ? [first] : taps.length === 2 ? [transient] : [{ ...transient, deleted: true as const, text: '' }]
    return { cursor: 'page-' + taps.length, more: false, events }
  })
  await configure()
  await advance(1000)
  expect(await status()).toMatchObject({ written: 1, nextAt: Date.now() + 5000 })
  host.reopen()
  await advance(4999)
  expect(collect).toHaveBeenCalledOnce()
  await advance(1)
  const history = () => host.host.owner.call('context.history', { source }, person)
  expect((await history()).events.map(item => item.text)).toEqual(['first', 'transient'])
  expect(collect.mock.calls[1]![1]).toBe('page-1')
  await advance(5000)
  expect((await history()).events.at(-1)).toMatchObject({ deleted: true, text: '' })
  await advance(5000)
  expect(await status()).toMatchObject({ received: 1, written: 0, nextAt: Date.now() + 15_000 })
  await advance(30_000)
  expect(await status()).toMatchObject({ written: 0, nextAt: Date.now() + 30_000 })
  await advance(30_000)
  expect(await status()).toMatchObject({ written: 0, nextAt: Date.now() + 60_000 })
  expect(taps.map(at => at - taps[0]!)).toEqual([0, 5000, 10000, 15000, 30000, 45000, 75000])
  await configure(false)
  await advance(120_000)
  expect(collect).toHaveBeenCalledTimes(7)
})

it('interleaves a new recent window promptly with old pages and retains both cursors across sleep', async () => {
  const { host, collect, openLiveWindow, configure } = start()
  const calls: (string | null)[] = []
  collect.mockImplementation(async (_source, cursor) => {
    calls.push(cursor)
    if (cursor?.startsWith('recent')) return {
      cursor: 'recent-next', more: false, events: [message('now', Date.now() - 1000)]
    }
    return { cursor: 'history-' + calls.length, more: true, events: [message('old-' + calls.length, Date.now() - 86400_000)] }
  })
  await configure()
  await advance(1000)
  const boundary = Date.now()
  await advance(2000)
  expect(calls).toEqual([null, 'history-1', 'recent'])
  expect(openLiveWindow).toHaveBeenLastCalledWith(source, boundary)
  expect((await host.host.owner.call('context.history', { source }, person)).events.some(item => item.id === 'now')).toBe(true)
  await advance(1000)
  expect(calls.at(-1)).toBe('history-2')
  host.reopen()
  vi.setSystemTime(Date.now() + 3600_000)
  await advance(2000)
  expect(calls.slice(-2)).toEqual(['history-4', 'recent-next'])
  expect(openLiveWindow).toHaveBeenCalledOnce()
})

it('ignores old backfill writes, future timestamps and expiry of a hot period during sleep', async () => {
  const { host, collect, status, configure } = start()
  collect.mockResolvedValueOnce({ cursor: 'old', more: false, events: [message('old', Date.now() - 86400_000), message('future', Date.now() + 86400_000)] })
    .mockImplementationOnce(async () => ({ cursor: 'hot', more: false, events: [message('hot', Date.now() - 100)] }))
    .mockResolvedValue({ cursor: 'empty', more: false, events: [] })
  await configure()
  await advance(1000)
  expect(await status()).toMatchObject({ written: 2, nextAt: Date.now() + 60_000 })
  await advance(60_000)
  expect(await status()).toMatchObject({ written: 1, nextAt: Date.now() + 5000 })
  host.reopen()
  vi.setSystemTime(Date.now() + 3600_000)
  await advance(1000)
  expect(await status()).toMatchObject({ written: 0, nextAt: Date.now() + 60_000 })
  expect(collect.mock.calls.map(call => call[1])).toEqual([null, 'old', 'hot'])
})

it('keeps the existing provider deadline across restart even for an active original', async () => {
  const { host, collect, status, configure } = start()
  const retryAt = Date.now() + 120_000
  collect.mockResolvedValueOnce({ cursor: 'original', more: false, events: [message('hot', Date.now())] })
    .mockRejectedValueOnce(Object.assign(new Error('limited'), { retryAt }))
    .mockResolvedValue({ cursor: 'next', more: false, events: [] })
  await configure()
  await advance(6000)
  expect(await status()).toMatchObject({ issue: expect.any(String), nextAt: retryAt })
  host.reopen()
  await advance(retryAt - Date.now() - 1)
  expect(collect).toHaveBeenCalledTimes(2)
  await advance(1)
  await advance(1000)
  expect(collect.mock.calls.map(c => c[1])).toEqual([null, 'original', 'recent', 'original'])
  expect(await status()).not.toHaveProperty('issue')
})

it('keeps activity when a shared observation moves the original, without reheating for old writes', async () => {
  const { host, collect, status, configure } = start()
  const current = message('shared', Date.now())
  collect.mockResolvedValueOnce({ cursor: 'private', more: false, events: [current] })
    .mockResolvedValueOnce({ cursor: 'shared', more: false, events: [current] })
    .mockResolvedValueOnce({ cursor: 'late', more: false, events: [current, message('older', Date.now() - 86400_000)] })
    .mockResolvedValue({ cursor: 'empty', more: false, events: [] })
  await configure()
  await advance(1000)
  await host.grant()
  await host.sync()
  host.reopen()
  await advance(5000)
  expect(await status()).toMatchObject({ written: 1, nextAt: Date.now() + 15_000 })
  await advance(15_000)
  expect(await status()).toMatchObject({ written: 0, nextAt: Date.now() + 15_000 })
  expect(collect.mock.calls.map(c => c[1])).toEqual([null, null, 'private', 'late'])
})

it('bounds concurrent work and does not let a busy account starve a queued source', async () => {
  const { host, collect } = start()
  const rooms = Array.from({ length: 12 }, (_, i) => ({ ...source, channelId: 'room-' + i }))
  let active = 0, peak = 0
  collect.mockImplementation(async (room, _cursor, check) => {
    await check()
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setTimeout(resolve, 2000))
    active--
    const id = room.channelId + '-' + Date.now()
    return { cursor: id, more: false, events: [message(id, Date.now())] }
  })
  for (const room of rooms) await host.host.owner.call('context.source', { ...policy, source: room }, person)
  await advance(3000)
  expect(collect).toHaveBeenCalledTimes(4)
  await advance(4000)
  expect(new Set(collect.mock.calls.map(([room]) => room.channelId)).size).toBe(rooms.length)
  await advance(3000)
  expect(peak).toBe(4)
  expect(collect).toHaveBeenCalledTimes(16)
  const [room, cursor] = collect.mock.calls[12]!
  expect(cursor).toMatch(new RegExp('^' + room.channelId + '-'))
})

it('bounds sustained activity to twelve completed single-page reads per minute', async () => {
  const { collect, configure } = start(true)
  collect.mockImplementation(async () => {
    const cursor = String(Date.now())
    return { cursor, more: false, events: [message(cursor, Date.now())] }
  })
  await configure()
  await advance(60_000)
  expect(collect).toHaveBeenCalledTimes(12)
  await advance(60_000)
  expect(collect).toHaveBeenCalledTimes(24)
})

it('keeps idle checks bounded as unrelated originals grow in both archives', async () => {
  const { host, collect, status, configure } = start()
  collect.mockResolvedValue({ cursor: 'idle', events: [], more: false })
  await configure()
  const db = new DatabaseSync(host.path)
  const get = StatementSync.prototype.get
  const reads: string[] = []
  const trace = vi.spyOn(StatementSync.prototype, 'get').mockImplementation(function(this: StatementSync, ...args: unknown[]) {
    const result = Reflect.apply(get, this, args)
    if (/\b(?:personal_)?signals\b/.test(this.sourceSQL)) reads.push(this.expandedSQL)
    return result
  })
  const measure = async (first: number, last: number) => {
    for (const [offset, table] of ['signals', 'personal_signals'].entries()) {
      db.prepare(`WITH RECURSIVE noise(n) AS (VALUES(?) UNION ALL SELECT n+2 FROM noise WHERE n+2<=?)
        INSERT INTO ${table}(seq,source,native,data)
        SELECT n,?,'old-'||n,json_object('id','old-'||n,'at',1,'kind','text','text','old','senderId','peer') FROM noise`)
        .run(first + offset, last, JSON.stringify(source))
    }
    reads.length = 0
    collect.mockClear()
    await advance(60_000)
    const report = execFileSync('sqlite3', ['-batch', '-bail', '-readonly', host.path], {
      input: '.mode off\n.stats vmstep\n' + reads.join(';\n') + ';\n', encoding: 'utf8'
    })
    const steps = Array.from(report.matchAll(/^VM-steps:\s+(\d+)/gm), m => Number(m[1]))
    expect(steps).toHaveLength(reads.length)
    expect(steps.length).toBeGreaterThan(0)
    expect(collect).toHaveBeenCalledOnce()
    expect(await status()).toMatchObject({ received: 0, written: 0 })
    return steps
  }
  try {
    const small = await measure(1, 50)
    const large = await measure(51, 5000)
    console.log(JSON.stringify({ probe: 'human-check-cadence', small, large }))
    expect(large).toEqual(small)
  } finally { trace.mockRestore(); db.close() }
})
