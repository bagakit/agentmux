import assert from 'node:assert/strict'
import test from 'node:test'
import { createTimelineIntervalIndex, timeAtPosition, timePosition, timelineRowBounds } from '@agentmux/timeline'

test('submillisecond windows and out-of-range anchors preserve inverse coordinates', () => {
  for (const anchor of [undefined, 0, 0.4, 0.75, NaN]) {
    const view = { start: 0, end: 0.5, anchor, compression: 4 }
    assert.equal(timePosition(0.5, view), 100)
    for (const point of [-0.1, 0, 0.35, 0.5, 0.6]) {
      const x = timePosition(point, view)
      assert.ok(Math.abs(timeAtPosition(x, view) - point) < 1e-10)
    }
  }
  const span = { start: 0, end: 0.1 }
  assert.equal(timelineRowBounds([span, span, span], { start: 0, end: 0.5 }).style.width, '20%')
})

test('inclusive point queries preserve duplicates, gaps, open ends and unordered records', () => {
  const rows = [[14, 14], [3, 17], [2, 4], [32, Infinity], [3, 17], [20, 20], [0, 1]]
  const index = createTimelineIntervalIndex(rows, row => row[0], row => row[1])
  const original = rows.slice()
  rows.reverse()
  for (let start = -2; start < 45; start++) {
    for (const width of [0, 1, 4, 30]) {
      const end = start + width
      const matches = original.filter(([a, b]) => a <= end && b >= start)
      const hits = index.query({ start, end })
      assert.equal(index.intersects({ start, end }), !!matches.length)
      assert.equal(hits.length, matches.length)
      hits.forEach((hit, i) => assert.equal(hit, matches[i]))
    }
  }
  for (const view of [{ start: 20, end: 13 }, { start: NaN, end: 1 }]) {
    assert.equal(index.intersects(view), false)
    assert.deepEqual(index.query(view), [])
  }
  const empty = createTimelineIntervalIndex([], Number, Number)
  assert.deepEqual(empty.query({ start: 0, end: 1 }), [])
  for (const pair of [[Infinity, Infinity], [123, NaN], [2, 1]]) {
    assert.throws(() => createTimelineIntervalIndex([pair], row => row[0], row => row[1]), RangeError)
  }
})

test('a long history does not re-read source timestamps when only the viewport moves', () => {
  let reads = 0
  const rows = Array.from({ length: 65536 }, (_, id) => ({ id }))
  const index = createTimelineIntervalIndex(rows, row => { reads++; return row.id * 2 }, row => { reads++; return row.id * 2 + 1 })
  for (let i = 0; i < 500; i++) {
    const start = 123000 + 4 * i
    const view = { start, end: start + 5 }
    assert.ok(index.intersects(view))
    assert.deepEqual(index.query(view), rows.slice(start / 2, start / 2 + 3))
  }
  assert.equal(reads, rows.length * 2)
})
