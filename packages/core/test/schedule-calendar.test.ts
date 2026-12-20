import { fixtureEpoch, fixtureClock } from './helpers/fixture-values.js'
import { fixtureEpoch as _batchFixtureEpoch } from "../../../test/fixture-values.mjs"
import { describe, expect, it, vi } from 'vitest'
import * as schedules from '../src/agent-schedule.js'
import { liveScheduleIntents, scheduleIntentPrompt, scheduleDefinitionPrompt } from '../src/continuous-progress-definition.js'
import { latestScheduleOccurrence, nextScheduleOccurrence, scheduleIntervalChange, pinSchedulePromptTarget, schedulePromptSelection, editedScheduleOccurrence, latestCalendarOccurrence, nextCalendarOccurrence, projectScheduleOccurrences, scheduleForecastCount, sliceScheduleOccurrences, type ScheduleOccurrenceWindow } from '../src/schedule-calendar.js'
import type { ContinuousProgressLoop } from '../src/continuous-progress-scheduler.js'
import type { AgentScheduleCalendar } from '../src/agent-schedule.js'

const at = (text: string) => Date.parse(text)
const calendar = (fields: Partial<AgentScheduleCalendar> = {}): AgentScheduleCalendar => ({ kind: 'daily', timezone: 'UTC', time: (new Date(_batchFixtureEpoch(0, 34200)).toISOString().slice(11, 16)), policies: { gap: 'skip', fold: 'earlier', monthEnd: 'clamp', overdue: 'latest' }, ...fields })
const saved = (fields: Partial<ContinuousProgressLoop> = {}): ContinuousProgressLoop => ({ loopId: 'original', hostId: 'private-host', agentSessionId: 'original-session', providerId: 'generic', workspacePath: new URL('private/original', new URL('/', import.meta.url)).pathname,
  revision: 3, creationOperationId: 'original-create', futureIntentId: 'original-intent', prompt: 'original work', status: 'active', intervalMs: 1000, calendar: calendar(), nextCheckAt: at(((new Date(_batchFixtureEpoch(21915, 0, 34200000)).toISOString().slice(0, 19) + 'Z'))), ...fields })

describe('read-only schedule occurrences', () => {
  it('projects only the finite future window and keeps the original due, revision and records', () => {
    const record = saved(), before = structuredClone(record)
    Object.freeze(record.calendar!.policies); Object.freeze(record.calendar); Object.freeze(record)
    const records = Object.freeze([record]), window = Object.freeze({ from: at(((new Date(_batchFixtureEpoch(21915, 0, 0)).toISOString().slice(0, 19) + 'Z'))), to: at(((new Date(_batchFixtureEpoch(21918, 0, 34200000)).toISOString().slice(0, 19) + 'Z'))) })
    const result = projectScheduleOccurrences(records, window, at(((new Date(_batchFixtureEpoch(21915, 0, 0)).toISOString().slice(0, 19) + 'Z'))))
    expect(result).toEqual([
      { scheduleId: 'original', revision: 3, at: at(((new Date(_batchFixtureEpoch(21915, 0, 34200000)).toISOString().slice(0, 19) + 'Z'))), kind: 'next-due' },
      { scheduleId: 'original', revision: 3, at: at(((new Date(_batchFixtureEpoch(21916, 0, 34200000)).toISOString().slice(0, 19) + 'Z'))), kind: 'projected' },
      { scheduleId: 'original', revision: 3, at: at(((new Date(_batchFixtureEpoch(21917, 0, 34200000)).toISOString().slice(0, 19) + 'Z'))), kind: 'projected' }
    ])
    expect(record).toEqual(before)
    expect(projectScheduleOccurrences(records, { from: at(((new Date(_batchFixtureEpoch(21916, 0, 34200000)).toISOString().slice(0, 19) + 'Z'))), to: window.to }, at(((new Date(_batchFixtureEpoch(21915, 0, 0)).toISOString().slice(0, 19) + 'Z'))))).toEqual(result.slice(1))
  })

  it.each(['paused', 'stopped', 'unknown', 'pending'] as const)('does not predict future occurrences for %s', state => {
    const record = saved({ ...(state === 'paused' || state === 'stopped' ? { status: state } : state === 'unknown' ? { lastOutcome: 'unknown' } : { pendingCompletion: { id: 'original-tick', operationId: 'original-input' } }) })
    const result = projectScheduleOccurrences([record], { from: at(((new Date(_batchFixtureEpoch(21915, 0, 0)).toISOString().slice(0, 19) + 'Z'))), to: at(((new Date(_batchFixtureEpoch(21946, 0, 0)).toISOString().slice(0, 19) + 'Z'))) }, at(((new Date(_batchFixtureEpoch(21915, 0, 0)).toISOString().slice(0, 19) + 'Z'))))
    expect(result).toEqual([{ scheduleId: 'original', revision: 3, at: record.nextCheckAt, kind: 'next-due' }])
  })

  it('shows countdown and once deadlines once, and never projects ordinary interval loops', () => {
    const { calendar: _timerRule, ...timerBase } = saved({ loopId: 'timer' })
    const timer = { ...timerBase, afterMs: 90000 }
    const once = saved({ loopId: 'once', calendar: calendar({ kind: 'once', date: ((new Date(_batchFixtureEpoch(21915, 0, 0)).toISOString().slice(0, 10))) }) })
    const { calendar: _intervalRule, ...interval } = saved({ loopId: 'interval' })
    const result = projectScheduleOccurrences([timer, once, interval], { from: at(((new Date(_batchFixtureEpoch(21915, 0, 0)).toISOString().slice(0, 19) + 'Z'))), to: at(((new Date(_batchFixtureEpoch(21946, 0, 0)).toISOString().slice(0, 19) + 'Z'))) }, at(((new Date(_batchFixtureEpoch(21915, 0, 0)).toISOString().slice(0, 19) + 'Z'))))
    expect(result.map(item => [item.scheduleId, item.kind])).toEqual([['once', 'next-due'], ['timer', 'next-due']])
  })

  it('keeps only the last Host-accepted plan time and does not fabricate historical deliveries', () => {
    const record = saved({ nextCheckAt: at(((new Date(_batchFixtureEpoch(21915, 0, 34200000)).toISOString().slice(0, 19) + 'Z'))), lastOccurrenceAt: at(((new Date(_batchFixtureEpoch(21914, 0, 34200000)).toISOString().slice(0, 19) + 'Z'))) })
    const window = { from: at(((new Date(_batchFixtureEpoch(21884, 0, 0)).toISOString().slice(0, 19) + 'Z'))), to: at(((new Date(_batchFixtureEpoch(21919, 0, 0)).toISOString().slice(0, 19) + 'Z'))) }
    const result = projectScheduleOccurrences([record], window, at(((new Date(_batchFixtureEpoch(21917, 0, 43200000)).toISOString().slice(0, 19) + 'Z'))))
    expect(result.map(item => [new Date(item.at).toISOString(), item.kind])).toEqual([
      [((new Date(_batchFixtureEpoch(21914, 0, 34200000)).toISOString())), 'last-accepted'], [((new Date(_batchFixtureEpoch(21915, 0, 34200000)).toISOString())), 'next-due'], [((new Date(_batchFixtureEpoch(21918, 0, 34200000)).toISOString())), 'projected']
    ])
    const ended = saved({ status: 'stopped', lastOutcome: 'sent', lastOccurrenceAt: record.nextCheckAt })
    expect(projectScheduleOccurrences([ended], window, at(((new Date(_batchFixtureEpoch(21917, 0, 43200000)).toISOString().slice(0, 19) + 'Z'))))).toEqual([{ scheduleId: 'original', revision: 3, at: ended.nextCheckAt, kind: 'last-accepted' }])
  })

  it('reuses civil DST gap/fold and short-month rules for projected occurrences', () => {
    const gap = saved({ calendar: calendar({ timezone: 'America/New_York', time: (new Date(_batchFixtureEpoch(0, 9000)).toISOString().slice(11, 16)) }), nextCheckAt: at(((new Date(_batchFixtureEpoch(21982, 0, 27000000)).toISOString().slice(0, 19) + 'Z'))) })
    expect(projectScheduleOccurrences([gap], { from: at(((new Date(_batchFixtureEpoch(21982, 0, 0)).toISOString().slice(0, 19) + 'Z'))), to: at(((new Date(_batchFixtureEpoch(21985, 0, 0)).toISOString().slice(0, 19) + 'Z'))) }, at(((new Date(_batchFixtureEpoch(21982, 0, 0)).toISOString().slice(0, 19) + 'Z')))).map(item => item.at)).toEqual([at(((new Date(_batchFixtureEpoch(21982, 0, 27000000)).toISOString().slice(0, 19) + 'Z'))), at(((new Date(_batchFixtureEpoch(21984, 0, 23400000)).toISOString().slice(0, 19) + 'Z')))])
    for (const fold of ['earlier', 'later'] as const) {
      const rule = calendar({ timezone: 'America/New_York', time: (new Date(_batchFixtureEpoch(0, 5400)).toISOString().slice(11, 16)), policies: { gap: 'skip', fold, monthEnd: 'clamp', overdue: 'latest' } })
      const record = saved({ calendar: rule, nextCheckAt: at(((new Date(_batchFixtureEpoch(22220, 0, 19800000)).toISOString().slice(0, 19) + 'Z'))) })
      expect(projectScheduleOccurrences([record], { from: at(((new Date(_batchFixtureEpoch(22221, 0, 0)).toISOString().slice(0, 19) + 'Z'))), to: at(((new Date(_batchFixtureEpoch(22222, 0, 0)).toISOString().slice(0, 19) + 'Z'))) }, at(((new Date(_batchFixtureEpoch(22220, 0, 0)).toISOString().slice(0, 19) + 'Z'))))[0]?.at).toBe(at(fold === 'earlier' ? ((new Date(_batchFixtureEpoch(22221, 0, 19800000)).toISOString().slice(0, 19) + 'Z')) : ((new Date(_batchFixtureEpoch(22221, 0, 23400000)).toISOString().slice(0, 19) + 'Z'))))
    }
    const month = saved({ calendar: calendar({ kind: 'monthly', day: 31 }), nextCheckAt: at(((new Date(_batchFixtureEpoch(21945, 0, 34200000)).toISOString().slice(0, 19) + 'Z'))) })
    expect(projectScheduleOccurrences([month], { from: at(((new Date(_batchFixtureEpoch(21946, 0, 0)).toISOString().slice(0, 19) + 'Z'))), to: at(((new Date(_batchFixtureEpoch(21974, 0, 0)).toISOString().slice(0, 19) + 'Z'))) }, at(((new Date(_batchFixtureEpoch(21946, 0, 0)).toISOString().slice(0, 19) + 'Z'))))[0]?.at).toBe(at(((new Date(_batchFixtureEpoch(21973, 0, 34200000)).toISOString().slice(0, 19) + 'Z'))))
  })

  it('parses a daily rule once per window and agrees with single steps through DST, moves and skips', () => {
    const rule = calendar({ time: fixtureClock(9, 0), timezone: 'America/New_York' })
    // New York advanced one hour on March 10. The same local hour changed UTC time.
    const slots = Array.from({ length: 51 }, (_, day) => fixtureEpoch(19791 + day, (day ? 13 : 14) * 3600))
    for (let i = 0; i < 50; i++) expect(nextCalendarOccurrence(rule, slots[i]!)).toBe(slots[i + 1])
    const from = slots[0]!, moved = slots[2]! + 300_000, skipped = slots[3]!
    const record = saved({ calendar: rule, nextCheckAt: from, occurrenceOverrides: { anchorAt: from,
      entries: [{ originalAt: slots[2]!, at: moved }, { originalAt: skipped, at: null }] } })
    const parse = vi.spyOn(schedules, 'parseAgentScheduleCalendar')
    try {
      const result = projectScheduleOccurrences([record], { from, to: slots[50]! }, from)
      expect(result.map(item => item.at)).toEqual(slots.slice(0, 50).map((at, i) => i === 2 ? moved : at))
      expect(result[2]).toMatchObject({ kind: 'projected', originalAt: slots[2] })
      expect(result[3]).toMatchObject({ kind: 'skipped', at: skipped })
      expect(parse).toHaveBeenCalledTimes(1)
    } finally { parse.mockRestore() }
    const accepted = { ...record, lastOccurrenceAt: moved, nextCheckAt: slots[4]! }
    expect(projectScheduleOccurrences([accepted], { from: moved, to: moved + 1 }, moved + 1))
      .toMatchObject([{ kind: 'last-accepted', at: moved, originalAt: slots[2] }])
  })

  it('allows an empty window and rejects only invalid projection bounds without changing source records', () => {
    const records = [saved()], original = structuredClone(records)
    expect(projectScheduleOccurrences(records, { from: 0, to: 0 }, 0)).toEqual([])
    for (const window of [{ from: 1, to: 0 }, { from: NaN, to: 1 }, { from: 0, to: Infinity }, { from: 0, to: Number.MAX_SAFE_INTEGER }] as ScheduleOccurrenceWindow[]) {
      expect(() => projectScheduleOccurrences(records, window, 0)).toThrow(RangeError)
    }
    expect(() => projectScheduleOccurrences(records, { from: 0, to: 1 }, NaN)).toThrow(RangeError)
    expect(records).toEqual(original)
  })
})

it('keeps long interval projections compact and intersects exact half-open windows', () => {
  const start = _batchFixtureEpoch(1)
  const loop = { loopId: 'minute', hostId: 'local', agentSessionId: 'original', providerId: 'generic', workspacePath: '/private', intervalMs: 1000, everyMs: 60_000, prompt: 'check', nextCheckAt: start, status: 'active' as const }
  const result = projectScheduleOccurrences([loop], { from: start, to: start + 31 * 86_400_000 }, start)
  expect(result).toEqual([{ scheduleId: 'minute', at: start, kind: 'next-due' },
    { scheduleId: 'minute', at: start + 60_000, kind: 'projected', repeat: { everyMs: 60_000, count: 31 * 1440 - 1 } }])
  expect(sliceScheduleOccurrences(result, { from: start + 60_001, to: start + 240_000 })).toEqual([
    { scheduleId: 'minute', at: start + 120_000, kind: 'projected', repeat: { everyMs: 60_000, count: 2 } }
  ])
  const twin = { ...loop, loopId: 'two-minutes', everyMs: 120_000 }
  const window = { from: start + 86_400_000, to: start + 2 * 86_400_000 }
  const dense = projectScheduleOccurrences([loop, twin], window, start)
  expect(dense).toHaveLength(2)
  expect(dense.map(item => item.repeat?.count)).toEqual([1440, 720])
  for (const original of [loop, { ...loop, status: 'paused' as const }, { ...loop, lastOutcome: 'unknown' as const }]) {
    const due = result[0]!
    expect(scheduleForecastCount(due, original, start)).toBe(original === loop ? 1 : 0)
    expect(scheduleForecastCount(due, original, start + 1)).toBe(0)
  }
})

it('skips the original civil date removed by the zone even for a one-time arrangement', () => {
  // Samoa lost one entire civil day when it moved across the date line.
  const before = fixtureEpoch(15337)
  const missing = new Date(fixtureEpoch(15338)).toISOString().slice(0, 10)
  const rule = calendar({ kind: 'once', date: missing, time: fixtureClock(9, 0), timezone: 'Pacific/Apia' })
  expect(nextCalendarOccurrence(rule, before)).toBeNull()
  const { date: _, ...recurring } = rule
  expect(nextCalendarOccurrence(calendar({ ...recurring, kind: 'daily' }), fixtureEpoch(15337, 72000)))
    .toBe(fixtureEpoch(15338, 68400))
})

it('finds yearly dates after several consecutive daylight-saving gaps', () => {
  const rule = calendar({ kind: 'yearly', month: 3, day: 22, time: fixtureClock(0, 30), timezone: 'Asia/Tehran' })
  const start = fixtureEpoch(14610)
  const next = nextCalendarOccurrence(rule, start)
  expect(next).toBe(fixtureEpoch(15420, 72000))
  expect(latestCalendarOccurrence(rule, start, fixtureEpoch(15492))).toBe(next)
})


it('shares the sparse edits between interval selection and compact calendar preview', () => {
  const { calendar: _calendar, ...base } = saved()
  const anchorAt = base.nextCheckAt
  const minute = 60_000
  const shifted = anchorAt - 30_000
  const omitted = anchorAt + 2 * minute
  const loop: ContinuousProgressLoop = { ...base, nextCheckAt: shifted, everyMs: minute, occurrenceOverrides: {
    anchorAt,
    entries: [{ originalAt: anchorAt + minute, at: shifted }, { originalAt: omitted, at: null }]
  } }
  const to = anchorAt + 4 * minute
  const projection = projectScheduleOccurrences([loop], { from: shifted, to }, shifted - 1)
  expect(projection.map(row => [row.at, row.kind, row.originalAt, row.repeat?.count])).toEqual([
    [shifted, 'next-due', anchorAt + minute, undefined],
    [anchorAt, 'projected', undefined, 1],
    [omitted, 'skipped', undefined, undefined],
    [anchorAt + 3 * minute, 'projected', undefined, 1]
  ])
  expect(editedScheduleOccurrence(loop, shifted + 1, 1)).toBe(anchorAt)
  expect(editedScheduleOccurrence(loop, omitted, -1)).toBe(anchorAt)
  expect(editedScheduleOccurrence(loop, omitted, 1)).toBe(anchorAt + 3 * minute)
  expect(projection.reduce((sum, row) => sum + scheduleForecastCount(row, loop, shifted), 0)).toBe(3)
})


it('keeps compact regular slots around a move that a later interval change aligns with', () => {
  const { calendar: _calendar, ...base } = saved()
  const first = base.nextCheckAt, minute = 60_000, moved = first + 2 * minute
  const loop: ContinuousProgressLoop = { ...base, everyMs: minute, occurrenceOverrides: {
    anchorAt: first, entries: [{ originalAt: first + 5 * minute, at: moved }]
  } }
  expect(projectScheduleOccurrences([loop], { from: first, to: first + 5 * minute }, first - 1).map(item => [item.at, item.repeat?.count ?? 1])).toEqual([
    [first, 1], [first + minute, 1], [moved, 1], [first + 3 * minute, 2]
  ])
  expect(editedScheduleOccurrence(loop, moved + 1, 1)).toBe(first + 3 * minute)
})

it('reads sparse direct edits once across a lifecycle change and stops at a matching single', () => {
  const { calendar: _, ...base } = saved()
  const entries = Array.from({ length: 512 }, (_, i) => ({
    operationId: 'edit-' + i, actor: { kind: 'user' as const, id: 'author' }, requestDigest: 'a'.repeat(64),
    expectedRevision: i + 1, state: 'adopted' as const, issue: null, preparedAt: i, publishedAt: i,
    oldDefinition: { intentId: i ? 'intent-' + (i - 1) : base.futureIntentId!, operationId: 'op-' + (i - 1) },
    newDefinition: { intentId: 'intent-' + i, operationId: 'op-' + i, baseIntentId: base.futureIntentId!, guidanceRevision: String(i) },
    selection: { scope: 'single' as const, originalAt: base.nextCheckAt + i * 60000 }, prompt: 'work ' + i
  }))
  let reads = 0
  const currentDefinition = entries.at(-1)!.newDefinition
  const record = { ...base, everyMs: 60000, currentDefinition, futureIntentId: currentDefinition.intentId,
    guidanceAdoptions: new Proxy(entries, { get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++
      return Reflect.get(target, key, receiver)
    } }) }
  expect(scheduleDefinitionPrompt(record, entries.at(-1)!.selection.originalAt)).toBe('work 511')
  expect(reads).toBe(1)
  const bodies = Array.from(liveScheduleIntents(record, base.nextCheckAt - 1), scheduleIntentPrompt)
  expect(bodies).toEqual([...entries.map(entry => entry.prompt).reverse(), base.prompt])
  expect(reads).toBeLessThanOrEqual(entries.length + 1)
})

it('pins a moved default before a concurrent tick without redirecting a late edit', () => {
  const { calendar: _, ...base } = saved()
  const originalAt = base.nextCheckAt, nextCheckAt = originalAt + 5000
  const record = { ...base, everyMs: 60000, nextCheckAt,
    occurrenceOverrides: { anchorAt: originalAt, entries: [{ originalAt, at: nextCheckAt }] } }
  const request = Object.freeze({})
  const target = pinSchedulePromptTarget(record, request)
  expect(request).toEqual({})
  expect(schedulePromptSelection(record, target, nextCheckAt - 1)).toEqual({ scope: 'single', originalAt })
  const advanced = { ...record, nextCheckAt: originalAt + 60000, lastOccurrenceAt: nextCheckAt }
  expect(() => schedulePromptSelection(advanced, target, nextCheckAt)).toThrowError(/read-only/)
  expect(schedulePromptSelection(advanced, pinSchedulePromptTarget(advanced, { scope: 'all' }), nextCheckAt)).toEqual({ scope: 'all' })
})

it('uses the original latest overdue slot across an interval change without projecting the backlog', () => {
  const { calendar: _, ...base } = saved()
  const due = base.nextCheckAt, minute = 60000
  const last = due + 1_000_000 * minute, now = last + minute
  const record = { ...base, everyMs: 2 * minute, occurrenceOverrides: {
    anchorAt: due, entries: [{ originalAt: last, at: last + 5000 }, { originalAt: last + 2 * minute, at: null }]
  } }
  const original = structuredClone(record)
  const edited = { ...record, ...scheduleIntervalChange(record, minute, now) }
  expect(record).toEqual(original)
  expect(edited.occurrenceOverrides.entries).toHaveLength(3)
  expect(latestScheduleOccurrence(edited, now)).toBe(last + 5000)
  expect(nextScheduleOccurrence(edited, last + 5000, now)).toBe(last + 3 * minute)
  expect({ ...edited, ...scheduleIntervalChange(edited, minute, now) }).toEqual(edited)
})
