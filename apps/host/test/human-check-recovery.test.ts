import { execFileSync } from 'node:child_process'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import type { UserContextChannel } from '@agentmux/core'
import { fixture, person, source } from './helpers/context-heartbeat.js'

const policy = { source, enabled: true, continuous: true, retention: 'full' } as const
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const page = (cursor: string, more = false) => ({ cursor, more, events: [] })
function pending() {
  type Page = Awaited<ReturnType<UserContextChannel['collect']>>
  let resolve!: (page: Page) => void
  let reject!: (error: Error) => void
  const promise = new Promise<Page>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}
const begin = async () => {
  vi.useFakeTimers()
  const collect = vi.fn<UserContextChannel['collect']>(async () => page('finished'))
  const sample = fixture(false, undefined, undefined, [{
    adapterId: source.adapterId, account: async () => source.accountId, collect,
    openWindow: (_s, _c, range) => range ? 'dated' : 'initial',
    openLiveWindow: () => 'fresh', activityScope: () => 'scope',
    capabilities: ['history', 'range', 'on-demand', 'scheduled-history']
  }])
  const status = async () => (await sample.host.owner.call('context.sources', { source, includeCheckStatus: true }, person)).sources[0]!.checkStatus
  const hint = () => sample.host.owner.conversationActivity({ scope: 'scope', channelId: source.channelId })
  await sample.host.owner.call('context.source', policy, person)
  return { sample, collect, status, hint }
}
afterEach(() => { vi.useRealTimers() })

it('reopens the interrupted scheduled page immediately without a live timer polling its own slot', async () => {
  const { sample, collect, status } = await begin()
  const wait = pending()
  collect.mockImplementationOnce(() => wait.promise)
  await advance(1000)
  const startedAt = Date.now()
  expect(await status()).toEqual({ startedAt })
  const dbReads = vi.spyOn(DatabaseSync.prototype, 'prepare')
  await advance(9000)
  expect(dbReads).not.toHaveBeenCalled()
  dbReads.mockRestore()
  sample.reopen()
  expect(collect.mock.calls[0]![3]!.aborted).toBe(true)
  await advance(1000)
  expect(collect.mock.calls.map(c => c[1])).toEqual(['initial', 'initial'])
  const saved = await status()
  expect(saved).toMatchObject({ lastSuccessAt: Date.now(), nextAt: Date.now() + 60_000 })
  wait.resolve(page('late'))
  await advance(60_000)
  expect(collect.mock.calls[2]![1]).toBe('finished')
})

it('keeps a concurrent manual retry boundary through a recent success, hints and reopening', async () => {
  const { sample, collect, status, hint } = await begin()
  const owner = sample.host.owner
  const manual = pending(), recent = pending()
  collect.mockResolvedValueOnce(page('dated-2', true))
    .mockImplementationOnce(() => manual.promise).mockImplementationOnce(() => recent.promise)
  const first = await owner.call('context.collect', { source, range: { from: 1, to: 10 } }, person)
  const later = owner.call('context.collect', { source, expectedRevision: first.revision }, person)
  await advance(1000)
  expect(collect.mock.calls.map(c => c[1])).toEqual(['dated', 'dated-2', 'initial'])
  const retryAt = Date.now() + 140_000
  manual.reject(Object.assign(new Error('provider busy'), { retryAt }))
  expect((await later).issue).toBeTruthy()
  recent.resolve(page('recent-2'))
  await advance(0)
  expect(await status()).toMatchObject({ lastSuccessAt: Date.now(), nextAt: retryAt })
  // A later manual success may clear its own issue but cannot cancel the
  // provider's deadline for an automatic request on this source.
  await owner.call('context.collect', { source }, person)
  sample.reopen()
  hint()
  await advance(139_999)
  expect(collect).toHaveBeenCalledTimes(4)
  await advance(1)
  expect(collect).toHaveBeenCalledTimes(5)
})

it.each([true, false])('keeps an old deadline during schema upgrade (previous success %s)', async prior => {
  const { sample, collect, status, hint } = await begin()
  await advance(1000)
  const retryAt = Date.now() + 130_000
  const db = new DatabaseSync(sample.path)
  try {
    db.prepare('UPDATE personal_checks SET due=?').run(retryAt)
    db.exec('DROP TABLE personal_check_backoff')
    if (prior) db.exec("UPDATE personal_check_progress SET issue='unconfirmed'; UPDATE personal_sources SET issue='unconfirmed'")
    else db.exec('DELETE FROM personal_check_progress')
  } finally { db.close() }
  sample.reopen()
  hint()
  await advance(129_999)
  expect(collect).toHaveBeenCalledOnce()
  expect((await status())!.nextAt).toBe(retryAt)
  await advance(1)
  expect(collect.mock.calls[1]![1]).toBe('finished')
})

it.each([true, false])('preserves an unlabelled legacy manual delay between both old clocks (toggle %s)', async toggle => {
  const { sample, collect, status, hint } = await begin()
  await advance(1000)
  const now = Date.now()
  const db = new DatabaseSync(sample.path)
  try {
    db.exec('DROP TABLE personal_check_backoff')
    db.prepare('UPDATE personal_checks SET due=?').run(now + 20_000)
    db.prepare('UPDATE personal_check_progress SET regular_due=?,recent_due=?').run(now + 1000, now + 60_000)
  } finally { db.close() }
  sample.reopen()
  if (toggle) {
    await sample.host.owner.call('context.source', { ...policy, continuous: false }, person)
    await sample.host.owner.call('context.source', policy, person)
  }
  hint()
  await advance(19_999)
  expect(collect).toHaveBeenCalledOnce()
  expect((await status())!.nextAt).toBe(now + 20_000)
  await advance(1)
  expect(collect.mock.calls[1]![1]).toBe('finished')
  // Migration is a one-time operation. An ordinary healthy check can still accelerate.
  sample.reopen()
  hint()
  await advance(2000)
  expect(collect).toHaveBeenCalledTimes(3)
})

it('keeps pending manual work separate without aggressively retrying an occupied cursor', async () => {
  const { sample, collect, status } = await begin()
  const manual = pending()
  collect.mockImplementationOnce(() => manual.promise)
  const read = sample.host.owner.call('context.collect', { source }, person)
  await advance(1000)
  expect(await status()).toMatchObject({ nextAt: Date.now() + 5000 })
  await advance(4000)
  expect(collect).toHaveBeenCalledOnce()
  manual.resolve(page('after-manual'))
  await read
  await advance(1000)
  expect(collect.mock.calls[1]![1]).toBe('after-manual')
})

it('keeps a normal wake after a clock jump and releases a timed-out offline page', async () => {
  const { collect, hint, status } = await begin()
  await advance(1000)
  const offline = pending()
  collect.mockImplementationOnce(() => offline.promise)
  vi.setSystemTime(Date.now() + 3600_000)
  hint()
  await advance(2000)
  expect(collect).toHaveBeenCalledTimes(2)
  await advance(30_000)
  expect(await status()).toHaveProperty('issue')
  expect(collect.mock.calls[1]![3]!.aborted).toBe(true)
  await advance(31_000)
  expect(collect.mock.calls.some((c, i) => i > 1 && c[1] === 'finished')).toBe(true)
  offline.resolve(page('lost'))
  await advance(60_000)
  expect(collect.mock.calls.some(c => c[1] === 'lost')).toBe(false)
})

it('recovers the original page after repeated offline failures, restart and missed pushes', async () => {
  const { sample, collect, status } = await begin()
  collect.mockRejectedValueOnce(Error('offline')).mockRejectedValueOnce(Error('offline again'))
  await advance(1000)
  expect(await status()).toMatchObject({ issue: expect.any(String), nextAt: Date.now() + 60_000 })
  sample.reopen()
  await advance(59_999)
  expect(collect).toHaveBeenCalledOnce()
  await advance(1)
  expect(collect).toHaveBeenCalledTimes(2)
  sample.reopen()
  vi.setSystemTime(Date.now() + 3600_000)
  await advance(1000)
  expect(collect.mock.calls.map(c => c[1])).toEqual(['initial', 'initial', 'initial'])
  expect(await status()).toEqual({ lastSuccessAt: Date.now(), nextAt: Date.now() + 60_000, written: 0, received: 0, more: false })
  await advance(60_000)
  expect(collect.mock.calls[3]![1]).toBe('finished')
})

it('accelerates a healthy source only after its separate manual retry deadline', async () => {
  const { sample, collect, status, hint } = await begin()
  await advance(1000)
  const retryAt = Date.now() + 25_000
  collect.mockRejectedValueOnce(Object.assign(Error('busy'), { retryAt }))
  await sample.host.owner.call('context.collect', { source }, person)
  await sample.host.owner.call('context.collect', { source }, person)
  sample.reopen()
  hint()
  await advance(24_999)
  expect(collect).toHaveBeenCalledTimes(3)
  expect((await status())!.nextAt).toBe(retryAt)
  await advance(1)
  expect(collect).toHaveBeenCalledTimes(4)
})

it('isolates a missing source record so the rest of an overdue batch still runs', async () => {
  const { sample, collect } = await begin()
  const db = new DatabaseSync(sample.path)
  try {
    db.exec('PRAGMA foreign_keys=OFF')
    db.prepare('INSERT INTO personal_checks VALUES (?,-1)').run(JSON.stringify({ ...source, channelId: 'missing' }))
    await advance(1000)
    expect(collect.mock.calls.map(([s]) => s)).toEqual([source])
    expect(db.prepare('SELECT min(due) AS due FROM personal_checks').get()!.due).toBeGreaterThan(Date.now())
  } finally { db.close() }
})

it('binds the server deadline to the source through opt-out, restart and opt-in, then retires it', async () => {
  const { sample, collect, status, hint } = await begin()
  const retryAt = Date.now() + 145_000
  collect.mockRejectedValueOnce(Object.assign(new Error('slow down'), { retryAt }))
  await advance(1000)
  await sample.host.owner.call('context.source', { ...policy, continuous: false }, person)
  sample.reopen()
  hint()
  await advance(75_000)
  expect(collect).toHaveBeenCalledOnce()
  expect(await status()).toBeUndefined()
  await sample.host.owner.call('context.source', policy, person)
  hint()
  await advance(retryAt - Date.now() - 1)
  expect(collect).toHaveBeenCalledOnce()
  expect((await status())!.nextAt).toBe(retryAt)
  await advance(1)
  expect(collect.mock.calls[1]![1]).toBe('initial')
  const db = new DatabaseSync(sample.path)
  try {
    expect(db.prepare('SELECT count(*) AS n FROM personal_check_backoff').get()!.n).toBe(0)
  } finally { db.close() }
})

it('finds the next wake beyond a running slot without walking dormant sources', async () => {
  const { sample, collect } = await begin()
  const wait = pending()
  collect.mockImplementationOnce(() => wait.promise)
  const db = new DatabaseSync(sample.path)
  const seed = (from: number, through: number) => {
    const keys = Array.from({ length: through - from }, (_, i) =>
      JSON.stringify({ ...source, channelId: 'later-' + (i + from) }))
    const rows = JSON.stringify(keys)
    db.exec('BEGIN')
    db.prepare('INSERT INTO channels(source) SELECT value FROM json_each(?)').run(rows)
    db.prepare("INSERT INTO personal_sources(source,enabled,retention) SELECT value,1,'full' FROM json_each(?)").run(rows)
    db.prepare('INSERT INTO personal_checks SELECT value,? FROM json_each(?)').run(Date.now() + 100_000, rows)
    db.exec('COMMIT')
  }
  let sql = ''
  const get = StatementSync.prototype.get
  const capture = vi.spyOn(StatementSync.prototype, 'get').mockImplementation(function(this: StatementSync, ...args: unknown[]) {
    const result = Reflect.apply(get, this, args)
    if (/^SELECT due FROM personal_checks/.test(this.sourceSQL)) sql = this.expandedSQL
    return result
  })
  const measure = () => {
    const report = execFileSync('sqlite3', ['-batch', '-bail', '-readonly', sample.path], {
      input: '.mode off\n.stats vmstep\n' + sql + ';\n', encoding: 'utf8'
    })
    return Number(report.match(/VM-steps:\s+(\d+)/)?.[1])
  }
  try {
    seed(0, 50)
    await advance(1000)
    expect(collect).toHaveBeenCalledOnce()
    expect(db.prepare(sql).get()!.due).toBeGreaterThan(Date.now())
    const small = measure()
    seed(50, 5000)
    const large = measure()
    console.log(JSON.stringify({ probe: 'scheduled-next-wake', small, large }))
    expect(small).toBeGreaterThan(0)
    expect(large).toBe(small)
  } finally {
    capture.mockRestore()
    db.close()
    wait.resolve(page('next'))
    await advance(0)
  }
})
