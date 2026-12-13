import { fixturePath } from './helpers/fixture-values.js'
import { describe, expect, it, vi } from 'vitest'
import { AutomationClock } from '@agentmux/cadence'
import { ContinuousProgressScheduler, isAgentSchedule } from '../src/continuous-progress-scheduler.js'
import { parseScheduleRecord, parseScheduleRpcParams, scheduleMatchesCreation, validateScheduleRpcResult } from '../src/public-rpc-schedules.js'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'


describe('ContinuousProgressScheduler', () => {
  it('preserves a public schedule title independently of the private prompt and rejects a mismatched creation receipt', () => {
    const scheduler = new ContinuousProgressScheduler()
    const target = { hostId: 'local', agentSessionId: 'agent', providerId: 'generic', workspacePath: fixturePath('w') }
    const request = { target, prompt: 'Private first line\nPrivate instructions', operationId: 'named', afterMs: 60_000 }
    const title = '🛰'.repeat(80)
    const named = parseScheduleRpcParams('schedule.create', { ...request, displayTitle: '  ' + title + ' ' })
    expect(named.displayTitle).toBe(title)
    const schedule = scheduler.createSchedule({ ...target, ...request, nextDue: 61_000, displayTitle: ' ' + title })
    expect(parseScheduleRecord(schedule)).toMatchObject({ displayTitle: title, prompt: request.prompt })
    const receipt = { schedule, diskDurability: 'confirmed', executionScope: 'connected-host' }
    expect(validateScheduleRpcResult('schedule.create', receipt, named)).toEqual(receipt)
    expect(() => validateScheduleRpcResult('schedule.create', receipt, request)).toThrow()
    const legacy = scheduler.createSchedule({ ...target, ...request, operationId: 'old', nextDue: 61_000 })
    expect(legacy).not.toHaveProperty('displayTitle')
    expect(scheduleMatchesCreation(legacy, { ...request, operationId: 'old', displayTitle: title })).toBe(false)
    for (const displayTitle of ['', '  ', 'line\nbreak', '\rtitle', 'title\u2028', 'a\u0000b', '\uD800', title + '化']) {
      expect(() => parseScheduleRpcParams('schedule.create', { ...request, displayTitle })).toThrow()
      expect(() => scheduler.createSchedule({ ...target, ...request, nextDue: 61_000, displayTitle })).toThrow()
      expect(() => parseScheduleRecord({ ...schedule, displayTitle })).toThrow()
    }
    expect(() => parseScheduleRecord({ ...schedule, displayTitle: ' padded ' })).toThrow()
    expect(scheduler.list()).toHaveLength(2)
  })

  it('copies only matching execution-directory or exact-target records for scoped readers', () => {
    const scheduler = new ContinuousProgressScheduler()
    const base = { hostId: 'original-host', agentSessionId: 'first', providerId: 'generic', workspacePath: new URL("private/home", new URL('/', import.meta.url)).pathname, loopId: 'first', prompt: 'original', nextCheckAt: 1000, intervalMs: 1000, status: 'active' as const }
    scheduler.restore([base, { ...base, loopId: 'second', agentSessionId: 'second', providerId: 'another-provider' },
      ...Array.from({ length: 100 }, (_, index) => ({ ...base, loopId: 'neighbor-' + index, workspacePath: new URL("private/home-other", new URL('/', import.meta.url)).pathname, prompt: 'Unrelated large body '.repeat(1024) })),
      { ...base, loopId: 'other-host', hostId: 'other-host' }])
    const clone = vi.spyOn(globalThis, 'structuredClone')
    try {
      expect(scheduler.list({ hostId: base.hostId, workspacePath: base.workspacePath }).map(record => record.loopId)).toEqual(['first', 'second'])
      expect(clone).toHaveBeenCalledTimes(2)
      clone.mockClear()
      expect(scheduler.list({ hostId: base.hostId, workspacePath: base.workspacePath, agentSessionId: base.agentSessionId, providerId: base.providerId }).map(record => record.loopId)).toEqual(['first'])
      expect(clone).toHaveBeenCalledTimes(1)
    } finally { clone.mockRestore() }
  })

  it('does not visit stopped history when evaluating its next due arrivals', () => {
    const scheduler = new ContinuousProgressScheduler()
    const active = { hostId: 'local', agentSessionId: 'original', providerId: 'generic', workspacePath: fixturePath('w'),
      intervalMs: 100, prompt: 'Continue', loopId: 'live', nextCheckAt: 100, status: 'active' as const }
    const paused = { ...active, loopId: 'inspectable', status: 'paused' as const }
    scheduler.restore([active, paused, ...Array.from({ length: 512 }, (_, i) => ({ ...active, loopId: 'history-' + i, status: 'stopped' as const }))])
    const due = AutomationClock.prototype.due
    const observations: string[][] = []
    const inspect = vi.spyOn(AutomationClock.prototype, 'due').mockImplementation(function (this: AutomationClock, values, ...args) {
      const records = Array.from(values)
      observations.push(records.map(loop => loop.status))
      return due.call(this, records, ...args)
    })
    try {
      expect(scheduler.due(100, undefined, () => true, () => true).map(loop => loop.loopId)).toEqual(['live', 'inspectable'])
      scheduler.stop('live')
      expect(scheduler.due(100, undefined, () => true, () => true).map(loop => loop.loopId)).toEqual(['inspectable'])
      expect(observations).toEqual([['active', 'paused'], ['paused']])
      expect(scheduler.get('history-511')?.status).toBe('stopped')
    } finally { inspect.mockRestore() }
  })

  it('creates, claims once per interval, and advances the next check', () => {
    let now = 1000
    const s = new ContinuousProgressScheduler({ now: () => now, id: (() => { let n = 0; return () => `id-${++n}` })() })
    const loop = s.create({ hostId: 'local', agentSessionId: 'a', providerId: 'codex', workspacePath: fixturePath("w"), intervalMs: 100, prompt: 'Continue' })
    expect(s.due()).toEqual([])
    now = 1100
    const claim = s.claimTick(loop.loopId)
    expect(claim?.tickId).toBe('id-2')
    expect(s.claimTick(loop.loopId)).toBeNull()
    s.replace(loop.loopId, { ...claim!.loop, lastOutcome: 'sent' })
    now = 1200
    expect(s.claimTick(loop.loopId)?.tickId).toBe('id-3')
    expect(s.get(loop.loopId)?.lastOutcome).toBeUndefined()
    const restored = new ContinuousProgressScheduler()
    restored.restore(s.list())
    expect(restored.get(loop.loopId)?.lastTickAt).toBe(now)
    expect(restored.get(loop.loopId)?.lastOutcome).toBeUndefined()
  })
  it('persists lifecycle through restore and pause/resume/stop', () => {
    let now = 0
    const a = new ContinuousProgressScheduler({ now: () => now, id: () => 'loop' })
    const loop = a.create({ hostId: 'local', agentSessionId: 'a', providerId: 'codex', workspacePath: fixturePath("w"), intervalMs: 10, prompt: 'x' })
    const b = new ContinuousProgressScheduler({ now: () => now, id: () => 'tick' }); b.restore(a.list())
    expect(b.pause(loop.loopId).status).toBe('paused')
    now = 100
    expect(b.due()).toEqual([])
    expect(b.resume(loop.loopId).nextCheckAt).toBe(110)
    expect(b.stop(loop.loopId).status).toBe('stopped')
  })
  it('recovers one overdue tick without replaying missed periods', () => {
    let now = 0
    const s = new ContinuousProgressScheduler({ now: () => now, id: (() => { let n = 0; return () => `id-${++n}` })() })
    s.create({ hostId: 'local', agentSessionId: 'a', providerId: 'codex', workspacePath: fixturePath("w"), intervalMs: 10, prompt: 'x' })
    now = 1000
    expect(s.recover()).toHaveLength(1)
    expect(s.recover()).toHaveLength(0)
    now = 1010
    expect(s.recover()).toHaveLength(1)
  })

  it('keeps the absolute relative deadline on claim, restore and resume while interval time advances', () => {
    let now = 1000
    const a = new ContinuousProgressScheduler({ now: () => now, id: () => 'timer' })
    const timer = a.createSchedule({ hostId: 'local', agentSessionId: 'a', providerId: 'codex', workspacePath: fixturePath('w'), afterMs: 90000, nextDue: 91000, prompt: 'once', operationId: 'create' })
    expect(isAgentSchedule(timer)).toBe(true); a.pause(timer.loopId); now = 300000
    const b = new ContinuousProgressScheduler({ now: () => now, id: () => 'tick' }); b.restore(a.list())
    expect(b.resume(timer.loopId).nextCheckAt).toBe(91000)
    expect(b.claimTick(timer.loopId)?.loop.nextCheckAt).toBe(91000)
    const interval = b.create({ ...timer, intervalMs: 10 })
    expect(isAgentSchedule(interval)).toBe(false)
    expect(interval.nextCheckAt).toBe(now + 10)
  })

  it('refuses invalid direct Core timing without creating a schedule or disturbing the original loop', () => {
    const s = new ContinuousProgressScheduler({ now: () => 1000, id: () => 'original' })
    const input = { hostId: 'local', agentSessionId: 'a', providerId: 'codex', workspacePath: fixturePath('w'), prompt: 'once', operationId: 'create', nextDue: 91000 }
    const original = s.createSchedule({ ...input, afterMs: 90000 })
    for (const timing of [{}, { afterMs: 0 }, { afterMs: -1 }, { afterMs: 1.5 }, { afterMs: Infinity }, { afterMs: Number.MAX_SAFE_INTEGER + 1 }, { afterMs: 90000, calendar: {} }, { afterMs: 90000, checkIn: {} }]) {
      expect(() => s.createSchedule({ ...input, ...timing } as Parameters<typeof s.createSchedule>[0])).toThrow()
      expect(s.list()).toEqual([original])
    }
    expect(() => s.createSchedule({ ...input, afterMs: 90000, nextDue: Number.MAX_SAFE_INTEGER + 1 })).toThrow()
    expect(s.list()).toEqual([original])
  })

  it.each(['calendar', 'relative'] as const)('keeps a stopped %s schedule terminal in the standalone Core owner', kind => {
    const s = new ContinuousProgressScheduler({ now: () => 1000, id: () => 'original' })
    const timing = kind === 'relative' ? { afterMs: 90000 } : { calendar: { kind: 'daily' as const, timezone: 'UTC', time: (new Date(_historyFixtureEpoch(0, 34200)).toISOString().slice(11, 16)), policies: { gap: 'skip' as const, fold: 'earlier' as const, monthEnd: 'clamp' as const, overdue: 'latest' as const } } }
    const original = s.createSchedule({ hostId: 'local', agentSessionId: 'a', providerId: 'generic', workspacePath: fixturePath('w'), prompt: 'original', operationId: 'create', nextDue: 91000, ...timing })
    const stopped = s.stop(original.loopId)
    for (const action of ['pause', 'resume'] as const) {
      expect(() => s[action](original.loopId)).toThrow(expect.objectContaining({ code: 'SCHEDULE_CANCELLED' }))
      expect(s.list()).toEqual([stopped]); expect(s.recover(100000)).toEqual([])
    }
    const restored = new ContinuousProgressScheduler(); restored.restore(s.list())
    expect(() => restored.pause(original.loopId)).toThrow(expect.objectContaining({ code: 'SCHEDULE_CANCELLED' }))
    expect(restored.list()).toEqual([stopped])
  })

  it.each([1, 100, 1000])('does not copy %i unrelated loop bodies while checking the clock', (count) => {
    const s = new ContinuousProgressScheduler({ id: () => 'tick' })
    const base = { hostId: 'local', agentSessionId: 'a', providerId: 'codex', workspacePath: fixturePath('w'), intervalMs: 10,
      prompt: 'Retained prompt '.repeat(128), nextCheckAt: _historyFixtureEpoch(0, 1, 0) }
    s.restore(Array.from({ length: count }, (_, n) => ({ ...base, loopId: `history-${n}`,
      status: (['paused', 'stopped', 'active'] as const)[n % 3]! })))
    const clone = vi.spyOn(globalThis, 'structuredClone')
    try {
      expect(s.due(100)).toEqual([])
      expect(s.recover(100)).toEqual([])
      expect(clone).not.toHaveBeenCalled()
      // A real due body still leaves the owner as an isolated snapshot.
      s.restore([...s.list(), { ...base, loopId: 'due', status: 'active', nextCheckAt: _historyFixtureEpoch(0, 0, 100),
        taskSource: { kind: 'goal', goalId: 'original-goal', alignmentRevision: 1 } }])
      clone.mockClear()
      const due = s.due(100)
      expect(clone).toHaveBeenCalledTimes(1)
      expect(due.map(loop => loop.loopId)).toEqual(['due'])
      if (due[0]!.taskSource?.kind === 'goal') due[0]!.taskSource.goalId = 'changed-consumer-copy'
      expect(s.due(100)[0]!.taskSource).toMatchObject({ goalId: 'original-goal' })
      clone.mockClear()
      expect(s.recover(100)).toMatchObject([{ loop: { loopId: 'due' }, tickId: 'tick' }])
      expect(s.recover(100)).toEqual([])
      expect(clone).not.toHaveBeenCalled()
    } finally { clone.mockRestore() }
  })
})
