import { expect, it } from 'vitest'
import type { AgentSessionHistoryItem as Item } from '../src/types.js'
import { observeModelUsage, validateModelUsage } from '../src/model-usage.js'

const row = (at: number, fields: Partial<Item>): Item =>
  ({ id: String(at), startedAt: at, kind: 'activity', contentParts: [], ...fields })
const start = row(0, { turnId: 'one', metrics: { scope: 'turn', turnStart: true } })
const count = (at: number, outputTokens: number, turnId = 'one') =>
  row(at, { turnId, metrics: { scope: 'turn', usage: { outputTokens } } })
const call = (at: number, callId: string) => row(at, { contentParts: [{ kind: 'tool-call', name: 'tool', input: '', callId }] })
const result = (at: number, callId: string) => row(at, { contentParts: [{ kind: 'tool-result', output: '', callId }] })
const end = row(20000, { turnId: 'one', turnOutcome: { status: 'completed' }, metrics: { scope: 'turn', durationMs: 20000 } })
const read = (...items: Item[]) => observeModelUsage(items, true, 21000)

it('uses the first positive report as a baseline regardless of startup delay or a clipped turn start', () => {
  const reports = [count(300000, 200), count(302000, 280)]
  const paired = read(...reports).turn
  expect(paired).toMatchObject({ outputTokens: 280, measuredTokens: 80, measuredMs: 2000,
    samples: [{ at: 302000, rate: 40 }] })
  expect(read(start, ...reports).turn).toEqual(paired)
  expect(read(start, count(1000, 0), ...reports).turn).toEqual(paired)
  const single = read(start, count(9000, 100), end)
  expect(single.turn).toMatchObject({ outputTokens: 100, samples: [], measuredMs: 0, measuredTokens: 0 })
  expect(single.completed).toEqual({ id: 'one', outputTokens: 100, durationMs: 20000, at: 20000 })
})

it('retains genuine slow intervals and rejects timing longer than the completed turn', () => {
  const reports = [count(1000, 10), count(19000, 28)]
  expect(read(start, ...reports, end).turn?.samples).toEqual([{ at: 19000, rate: 1 }])
  const conflict = read(start, ...reports, { ...end, metrics: { scope: 'turn', durationMs: 3000 } })
  expect(conflict.turn).toMatchObject({ outputTokens: 28, ended: true, measuredMs: 0, samples: [] })
  expect(conflict.completed).toMatchObject({ durationMs: 3000, outputTokens: 28 })
})

it('counts a mirrored tool receipt once without treating unrelated results as duplicates', () => {
  const first = [start, count(1000, 50), call(2000, 'x'), result(7000, 'x')]
  const last = count(8000, 150)
  const turn = read(...first, last).turn
  expect(turn?.samples).toEqual([{ at: 8000, rate: 50 }])
  expect(read(...first, result(7100, 'x'), last).turn).toEqual(turn)
  expect(read(...first, result(7100, 'other'), last).turn?.samples).toEqual([])
})

it('keeps verified output when an unconfirmed tool breaks timing only', () => {
  const diagnostic = { code: 'NATIVE_HISTORY_METRICS_SOURCE_UNCONFIRMED', message: 'Unknown boundary' }
  const reports = [start, count(1000, 10), count(3000, 110)]
  const unknown = { ...result(4000, 'foreign'), turnId: 'one', metricsDiagnostic: diagnostic }
  const report = read(...reports, unknown, end)
  expect(report.turn).toMatchObject({ outputTokens: 110, samples: [] })
  expect(report.completed?.outputTokens).toBe(110)
  expect(read(...reports, row(4000, { turnId: 'one', metricsDiagnostic: diagnostic }), end).completed).toBeUndefined()
})

it('subtracts overlapping waits once and keeps wall throughput independent of active estimates', () => {
  const report = read(start, count(1000, 40), call(5000, 'a'), count(5100, 200), call(7000, 'b'), result(11000, 'a'),
    result(15000, 'b'), count(20000, 400), end)
  expect(report.turn).toMatchObject({ measuredMs: 9000, measuredTokens: 360, waiting: false,
    samples: [{ rate: 40 }, { rate: 40 }] })
  expect(report.completed).toMatchObject({ durationMs: 20000, outputTokens: 400 })
  expect(read(start, count(2000, 120), call(3000, 'a')).turn?.waiting).toBe(true)
  expect(() => validateModelUsage(report, 9)).not.toThrow()
  expect(() => validateModelUsage({ ...report, responses: [{ outputTokens: -1 }] }, 8)).toThrow()
})
it('weights only the last three measured windows by time, retaining short deltas and ignoring repeated totals', () => {
  const turn = read(start, count(0, 10), count(500, 70), count(1000, 110), count(1100, 110), count(2000, 120),
    count(5000, 210), count(6000, 230)).turn!
  expect(turn.samples.map(s => s.rate)).toEqual([100, 55, 40, 24])
  expect(turn.measuredMs).toBe(6000)
})
it('never borrows missing time, crosses turns, or labels a clipped prefix or a broken pair as a speed', () => {
  for (const items of [[count(9000, 800)], [start, count(2000, 30), result(3000, 'orphan'), count(4000, 70)],
    [start, count(2000, 30), count(2000, 200)], [start, count(2000, 30), count(3000, 3)],
    [start, count(2000, 30), count(1000, 60)], [start, count(2000, 30), call(3000, 'a'), end],
    [start, count(3000, 50), count(5000, 300, 'two')]]) expect(read(...items).turn?.samples).toEqual([])
  expect(read(count(1000, 10), count(3000, 110)).turn?.samples).toEqual([{ at: 3000, rate: 50 }])
  expect(read(count(1000, 10, 'two'), end).completed).toBeUndefined()
  expect(read(count(1000, 42), count(1200, 100, 'foreign'), end).completed?.outputTokens).toBe(42)
  expect(read(start, count(2000, 0)).turn?.samples).toEqual([])
  expect(read(start, count(2000, 10), { ...end, turnOutcome: { status: 'interrupted' } }).turn?.samples).toEqual([])
  expect(read(count(1000, 10), end, { ...end, turnId: 'two' }).completed).toBeUndefined()
})
it('counts a response once across blocks, keeps a missing model unknown and omits text', () => {
  const response = (at: number, id: string, outputTokens: number) => row(at, {
    metrics: { scope: 'response', response: { id, outputTokens } }, contentParts: [{ kind: 'text', text: 'private' }] })
  const report = read(response(1, 'a', 1), response(2, 'a', 10), response(3, 'b', 0))
  expect(report.responses).toEqual([{ at: 2, outputTokens: 10 }, { at: 3, outputTokens: 0 }])
  expect(JSON.stringify(report)).not.toContain('private')
  expect(report.turn).toBeUndefined()
})
