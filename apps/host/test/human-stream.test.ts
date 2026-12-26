import { execFileSync } from 'node:child_process'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import type { UserContextChannel } from '@agentmux/core'
import { fixture, person, source } from './helpers/context-heartbeat.js'

const policy = { source, enabled: true, continuous: true, retention: 'full' } as const
const hint = { scope: 'account-space', channelId: source.channelId }
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const empty = (cursor: string) => ({ events: [], cursor, more: false })
afterEach(() => vi.useRealTimers())

async function start() {
  vi.useFakeTimers()
  const collect = vi.fn<UserContextChannel['collect']>(async (_source, cursor, current) => {
    await current()
    return empty(String(Number(cursor) + 1))
  })
  const host = fixture(false, undefined, undefined, [{
    adapterId: source.adapterId, account: async () => source.accountId, collect,
    capabilities: ['history', 'scheduled-history', 'on-demand'], openLiveWindow: () => '0',
    activityScope: id => id === source.accountId ? hint.scope : 'other'
  }])
  const configure = (continuous: boolean) => host.host.owner.call('context.source', { ...policy, continuous }, person)
  const status = async () => (await host.host.owner.call('context.sources', { source, includeCheckStatus: true }, person)).sources[0]!.checkStatus
  const notify = (activity = hint) => host.host.owner.conversationActivity(activity)
  await configure(true)
  await tick(1000)
  expect(collect).toHaveBeenCalledOnce()
  return { host, notify, status, configure, collect }
}

it('coalesces native hints and rereads only the enabled original through its personal cursor', async () => {
  const { notify, status, collect, configure, host } = await start()
  const other = { ...source, accountId: 'another' }
  await host.host.owner.call('context.source', { ...policy, source: other }, person)
  await tick(1000)
  collect.mockClear()
  notify({ ...hint, scope: 'another' })
  notify({ ...hint, channelId: 'wrong' })
  await tick(3000)
  expect(collect).not.toHaveBeenCalled()
  const at = Date.now()
  collect.mockResolvedValueOnce({ ...empty('2'), events: [{ id: 'verified', kind: 'text', at, senderId: 'peer', text: 'authoritative' }] })
  for (let i = 0; i < 1000; ++i) notify()
  await tick(2000)
  expect(collect).toHaveBeenCalledOnce()
  expect(collect.mock.calls[0]!.slice(0, 2)).toEqual([source, '1'])
  expect(collect.mock.calls[0]![4]).toEqual({ automation: false, preferLatest: true })
  expect(await status()).toMatchObject({ written: 1 })
  const page = await host.host.owner.call('context.history', { source }, person)
  expect(page.events.map(e => e.text)).toEqual(['authoritative'])
  notify()
  await configure(false)
  await tick(9000)
  expect(collect).toHaveBeenCalledOnce()
})

it('keeps a trailing hint during an active read and recovers missed events by polling after reopening', async () => {
  const { notify, collect, host } = await start()
  let finish!: () => void
  collect.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { finish = resolve })
    return empty('2')
  })
  await tick(4000)
  notify()
  await tick(2200)
  expect(collect).toHaveBeenCalledTimes(2)
  for (let i = 0; i < 100; ++i) notify()
  await tick(1000)
  expect(collect).toHaveBeenCalledTimes(2)
  finish()
  await tick(3000)
  expect(collect).toHaveBeenCalledTimes(3)
  expect(collect.mock.calls[2]![1]).toBe('2')
  const previous = host.host.owner
  host.reopen()
  previous.conversationActivity(hint)
  await tick(3000)
  expect(collect).toHaveBeenCalledTimes(3)
  await tick(60_000)
  expect(collect).toHaveBeenCalledTimes(4)
  expect(collect.mock.calls[3]![1]).toBe('3')
})

it('retains a server retry deadline through push, missed notifications and restart', async () => {
  const { notify, collect, host, status } = await start()
  const retryAt = Date.now() + 135_000
  collect.mockRejectedValueOnce(Object.assign(new Error('busy'), { retryAt }))
  await tick(60_000)
  expect((await status())!.nextAt).toBe(retryAt)
  host.reopen()
  for (let i = 0; i < 6; ++i) { notify(); await tick(12_000) }
  expect(collect).toHaveBeenCalledTimes(2)
  expect((await status())!.nextAt).toBe(retryAt)
  await tick(3000)
  expect(collect).toHaveBeenCalledTimes(3)
  expect(collect.mock.calls[2]![1]).toBe('1')
})

it('uses a single indexed target lookup per burst regardless of unrelated schedules', async () => {
  const { host, notify, collect } = await start()
  const db = new DatabaseSync(host.path)
  const reads: string[] = []
  const all = StatementSync.prototype.all
  const trace = vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function(this: StatementSync, ...args: unknown[]) {
    const value = Reflect.apply(all, this, args)
    if (this.sourceSQL.includes('personal_checks')) reads.push(this.expandedSQL)
    return value
  })
  try {
    const measure = async (first: number, last: number) => {
      // Foreign sources are dormant and their owners aren't consulted by this lookup.
      db.exec('PRAGMA foreign_keys=OFF')
      db.prepare(`WITH RECURSIVE noise(n) AS (VALUES(?) UNION ALL SELECT n+1 FROM noise WHERE n<?)
        INSERT INTO personal_checks(source,due)
        SELECT json_object('adapterId','fixture','accountId','person','channelId','other-'||n),?
        FROM noise`).run(first, last, Date.now() + 90_000)
      reads.length = 0
      for (let i = 0; i < 1000; i++) notify()
      await tick(1)
      expect(reads).toHaveLength(1)
      const report = execFileSync('sqlite3', ['-batch', '-bail', '-readonly', host.path], {
        input: '.mode off\n.stats vmstep\n' + reads[0] + ';\n', encoding: 'utf8'
      })
      return Number(report.match(/VM-steps:\s+(\d+)/)?.[1])
    }
    const small = await measure(1, 50)
    const large = await measure(51, 5000)
    console.log(JSON.stringify({ probe: 'conversation-activity', small, large }))
    expect(large).toBeLessThan(100)
    expect(large).toBeLessThanOrEqual(small + 5)
    expect(collect).toHaveBeenCalledOnce()
  } finally {
    trace.mockRestore()
    db.close()
  }
})

it('runs overdue work on the next turn when the wall clock jumps before the old timer fires', async () => {
  const { notify, collect } = await start()
  vi.setSystemTime(Date.now() + 90_000)
  notify()
  await tick(10)
  expect(collect).toHaveBeenCalledTimes(2)
  expect(collect.mock.calls[1]![1]).toBe('1')
})
