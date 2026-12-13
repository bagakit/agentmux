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

it('subtracts overlapping waits once and keeps wall throughput independent of active estimates', () => {
  const report = read(start, call(5000, 'a'), count(5100, 200), call(7000, 'b'), result(11000, 'a'),
    result(15000, 'b'), count(20000, 400), end)
  expect(report.turn).toMatchObject({ measuredMs: 10000, measuredTokens: 400, waiting: false,
    samples: [{ rate: 40 }, { rate: 40 }] })
  expect(report.completed).toMatchObject({ durationMs: 20000, outputTokens: 400 })
  expect(read(start, count(2000, 120), call(3000, 'a')).turn?.waiting).toBe(true)
  expect(() => validateModelUsage(report, 8)).not.toThrow()
  expect(() => validateModelUsage({ ...report, responses: [{ outputTokens: -1 }] }, 8)).toThrow()
})
it('weights only the last three measured windows by time, retaining short deltas and ignoring repeated totals', () => {
  const turn = read(start, count(500, 60), count(1000, 100), count(1100, 100), count(2000, 110),
    count(5000, 200), count(6000, 220)).turn!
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
