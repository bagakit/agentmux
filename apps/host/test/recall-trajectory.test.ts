import { fixtureDay } from '../../../test/fixture-values.mjs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { parseScheduleRpcParams, validateScheduleRpcResult, type ScheduleResultRecord, type TimelineObservation } from '@agentmux/core'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'recall-ledger-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'history')
  return { root, path, results: path + '.results.sqlite', store: new ContinuousProgressLoopStore(path) }
}
const today = fixtureDay(20817), older = fixtureDay(20765), earliest = fixtureDay(19782)
const current = async () => {}
const item = (day: string, kind: TimelineObservation['kind'] = 'observation'): TimelineObservation =>
  ({ day, kind, text: 'They reviewed the schedule.', sources: ['archive/31'] })
function report(at: number, observations = [item(today)], scheduleId = 'daily'): ScheduleResultRecord {
  return { reference: { scheduleId, occurrenceAt: at, inputOperationId: 'input-' + at },
    author: { hostId: 'local', agentSessionId: 'main', runId: 'original' },
    definition: { pluginId: 'agentmux.builtins', scheduleId: 'personal-trajectory', version: '1.1.0', digest: 'a'.repeat(64) },
    result: { kind: 'summary', summary: 'Reviewed.', sources: ['archive/31'], observations }, publishedAt: at + 300 }
}

it('opens without creating files, preserves old undated summaries and never fabricates a day from delivery time', async () => {
  const { root, store } = await workspace()
  expect(await store.timeline({})).toEqual({ entries: [] })
  expect(await readdir(root)).toEqual([])
  const old = report(1)
  old.result = { kind: 'summary', summary: `${today} revised`, sources: ['archive/31'] }
  await store.publishResult(old, current)
  expect(await store.timeline({})).toEqual({ entries: [] })
  expect(await store.readResult(old.reference)).toEqual(old)
})

it('groups late observations on their original Recall days and keeps both sides of an appended revision across reopen', async () => {
  const { path, store } = await workspace()
  const original = report(1, [item(older), item(today), item(earliest, 'inference')])
  await store.publishResult(original, current)
  const first = await store.timeline({ limit: 1 })
  expect(first.entries.map(row => row.day)).toEqual([today])
  expect(first.nextCursor).toBeTruthy()
  await store.publishResult(report(2, [item(older, 'correction')]), current)
  await store.publishResult(report(3, [item(older, 'withdrawal')], 'second'), current)
  const reopened = new ContinuousProgressLoopStore(path)
  const rest = await reopened.timeline({ cursor: first.nextCursor! })
  expect(rest.entries.map(row => row.day)).toEqual([older, earliest])
  expect(rest.nextCursor).toBeUndefined()
  const sameDay = await reopened.timeline({ from: older, to: older })
  expect(sameDay.entries.map(row => row.kind)).toEqual(['withdrawal', 'correction', 'observation'])
  expect(sameDay.entries[2]).toMatchObject({ reference: original.reference, publishedAt: 301, index: 0 })
  expect((await reopened.timeline({ scheduleId: 'daily', to: older })).entries.map(row => row.kind))
    .toEqual(['correction', 'observation', 'inference'])
  for (const filter of [{ from: earliest }, { scheduleId: 'second' }])
    await expect(reopened.timeline({ ...filter, cursor: first.nextCursor! })).rejects.toMatchObject({ code: 'SCHEDULE_LIST_SCOPE_CHANGED' })
  expect(await reopened.readResult(original.reference)).toEqual(original)
})

it('rolls back the report if day indexing fails, and retries without double counting or rewriting', async () => {
  const { store, results } = await workspace()
  const good = report(1), next = report(2, [item(older), item(today)])
  await store.publishResult(good, current)
  const db = new DatabaseSync(results)
  try {
    db.exec("CREATE TRIGGER failed_day BEFORE INSERT ON timeline_entries WHEN NEW.ordinal=1 BEGIN SELECT RAISE(ABORT, 'index failed'); END")
    await expect(store.publishResult(next, current)).rejects.toThrow('index failed')
    expect(await store.readResult(next.reference)).toBeNull()
    expect((await store.timeline({})).entries).toHaveLength(1)
    db.exec('DROP TRIGGER failed_day')
    await Promise.all([store.publishResult(next, current), store.publishResult(next, current)])
    await expect(store.publishResult(report(2, [item(today)]), current)).rejects.toMatchObject({ code: 'SCHEDULE_RESULT_CONFLICT' })
    expect(db.prepare('SELECT COUNT(*) AS n FROM timeline_entries').get()?.n).toBe(3)
    expect(db.prepare('SELECT COUNT(*) AS n FROM occurrence_results').get()?.n).toBe(2)
    db.exec(`UPDATE timeline_entries SET day='${fixtureDay(11688)}' WHERE ordinal=1`)
    await expect(store.timeline({})).rejects.toMatchObject({ code: 'SCHEDULE_RESULT_STORAGE_INVALID' })
    expect(await store.readResult(next.reference)).toEqual(next)
  } finally { db.close() }
})

it('limits each query to the indexed dates, reading each relevant original exactly once regardless of other schedules', async () => {
  const { store, results } = await workspace()
  await store.publishResult(report(1, Array.from({ length: 32 }, () => item(today))), current)
  const db = new DatabaseSync(results)
  try {
    db.exec(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n < 10000)
      INSERT INTO timeline_entries(day, schedule, report, ordinal) SELECT '${today}', 'unrelated', 'absent-'||n, 0 FROM numbers`)
    const originalPrepare = DatabaseSync.prototype.prepare
    const reads: Array<() => number> = []
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql) {
      const statement = originalPrepare.call(this, sql)
      if (sql.includes('FROM occurrence_results')) {
        const get = vi.spyOn(statement, 'get')
        reads.push(() => get.mock.calls.length)
      }
      return statement
    })
    try {
      const first = await store.timeline({ scheduleId: 'daily', limit: 7 })
      const second = await store.timeline({ scheduleId: 'daily', limit: 7, cursor: first.nextCursor! })
      expect([...first.entries, ...second.entries].map(row => row.index)).toEqual(Array.from({ length: 14 }, (_, i) => 31 - i))
      const plans = prepare.mock.calls.map(([sql]) => sql).filter(sql => sql.includes('ORDER BY day'))
      expect(plans).toHaveLength(2)
      expect(reads.map(count => count())).toEqual([1, 1])
      const details = db.prepare('EXPLAIN QUERY PLAN ' + plans[1]).all('daily', earliest, today, 10032, today, 25, 8)
      expect(details.map(row => row.detail).join(' ')).toMatch(/SEARCH timeline_entries USING INDEX timeline_schedule/)
      expect(details.map(row => row.detail).join(' ')).not.toContain('TEMP B-TREE')
    } finally { prepare.mockRestore() }
  } finally { db.close() }
})

it('rejects invalid journal dates, unsupported evidence, foreign pages and repeated rows at the public boundary', () => {
  for (const query of [{ from: fixtureDay(20512).slice(0, 8) + '29' }, { to: fixtureDay(20787).slice(0, 8) + '31' }, { limit: 51 }, { from: today, to: older }, { cursor: 'wrong' }, { caller: 'user' }])
    expect(() => parseScheduleRpcParams('schedule.timeline', query)).toThrow()
  const { reference, publishedAt } = report(1)
  for (const obs of [{ ...item(today), sources: ['other/3'] }, item(fixtureDay(20512).slice(0, 8) + '29'), { ...item(today), text: '' }, { ...item(today), kind: 'truth' }])
    expect(() => parseScheduleRpcParams('schedule.result.publish', { reference,
      result: { kind: 'summary', summary: 'A', sources: ['archive/31'], observations: [obs] } })).toThrow()
  const entry = { ...item(today), reference, publishedAt, index: 0 }
  const parse = (entries: unknown[]) => validateScheduleRpcResult('schedule.timeline', { entries }, { scheduleId: 'daily', from: older })
  expect(parse([entry])).toEqual({ entries: [entry] })
  for (const bad of [[entry, entry], [{ ...entry, day: earliest }], [{ ...entry, day: older }, entry],
    [{ ...entry, index: 32 }], [{ ...entry, reference: { ...reference, scheduleId: 'another' } }]])
    expect(() => parse(bad)).toThrow()
})
