import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TIMELINE_SCALES, layoutTimelineMarkers, timeAtPosition, timePosition, timelineRowBounds } from '@agentmux/timeline'
import { TimelineGrid, TimelineRuler } from '@agentmux/timeline/react'

test('time and pointer position round-trip in linear, fully compressed and anchored windows', () => {
  for (const compression of TIMELINE_SCALES) {
    const past = { start: 0, end: 3000, compression }
    const live = { start: 0, anchor: 3000 * compression, end: 3000 * compression + 1000, compression }
    assert.equal(timePosition(live.anchor, live), 75)
    assert.equal(timePosition(live.anchor + 500, live), 87.5)
    for (const range of [past, live]) {
      assert.equal(timePosition(range.start, range), 0)
      assert.equal(timePosition(range.end, range), 100)
      for (let step = 0; step <= 100; step++) {
        const time = timeAtPosition(step, range)
        assert.ok(Math.abs(timePosition(time, range) - step) < 1e-8)
      }
    }
    if (compression > 1) assert.ok(timePosition(1500, past) < 50)
  }
})

test('crowded markers preserve original identity, order and anchor after layout', () => {
  const records = Array.from({ length: 1024 }, (_, id) => ({ id }))
  const markers = records.map(member => Object.freeze({ fraction: 0.125, member }))
  const [group] = layoutTimelineMarkers(Object.freeze(markers), 60)
  assert.equal(group.anchorFraction, 0.125)
  assert.equal(group.fraction, 10 / 60)
  assert.equal(group.members.length, records.length)
  group.members.forEach((member, index) => assert.equal(member, records[index]))
  assert.equal(layoutTimelineMarkers(markers, 0).length, markers.length)
})

test('the React ruler and grid share the same projected coordinates', () => {
  const window = { start: 0, end: 1000, compression: 4 }
  const ticks = [{ instant: 0, edge: 'start', tier: 'major' }, { instant: 660, tier: 'short' }]
  const props = { window, ticks }
  const label = tick => 'Time ' + tick.instant
  const ruler = renderToStaticMarkup(createElement(TimelineRuler, {
    ...props, viewport: { current: null }, label, describe: label, readTime: String
  }))
  const grid = renderToStaticMarkup(createElement(TimelineGrid, props))
  const x = timePosition(660, window)
  assert.ok(ruler.includes('left:' + x + '%') && ruler.includes('Time 660'))
  assert.ok(grid.includes('M' + x + ' 0V1'))
  assert.ok(!grid.includes('M0 0V1'))
})

test('linear clips share one moving origin and preserve clipped endpoints', () => {
  const clips = [{ start: 0, end: 500 }, { start: 205, end: 329 }, { start: 380, end: 380 }]
  const full = timelineRowBounds(clips, { start: -20, end: 500 })
  const moved = timelineRowBounds(clips, { start: 120, end: 650 })
  assert.notDeepEqual(moved.style, full.style)
  assert.deepEqual(moved.place(205, 329), full.place(205, 329))
  for (const range of [{ start: 80, end: 380 }, { start: 130, end: 400 }, { start: 200, end: 390 }]) {
    const row = timelineRowBounds(clips, range)
    const origin = parseFloat(row.style.left), scale = parseFloat(row.style.width) / 100
    assert.ok(origin >= -100 && scale <= 2)
    for (const { start, end } of clips) {
      const style = row.place(start, end)
      const actual = origin + scale * parseFloat(style.left)
      assert.ok(Math.abs(actual - timePosition(Math.max(start, range.start), range)) < 1e-8)
      assert.ok(Math.abs(actual + scale * parseFloat(style.width) - timePosition(Math.min(end, range.end), range)) < 1e-8)
    }
  }
})

test('single pass over custom records, bounded overscan and no grouping without a join on a curved axis', () => {
  const clips = [{ a: -9000, b: 10 }, { a: 20, b: 50 }, { a: 70, b: 120 }]
  const window = { start: 0, end: 100 }
  let starts = 0, ends = 0
  const left = item => { starts++; return item.a }
  const right = item => { ends++; return item.b }
  const row = timelineRowBounds(clips, window, left, right)
  assert.deepEqual(row.style, { left: '-100%', width: '200%' })
  assert.deepEqual(row.place(70, 120), { left: '85%', width: '15%' })
  assert.equal(timelineRowBounds(clips, { ...window, compression: 2 }, left, right), undefined)
  assert.equal(timelineRowBounds(clips.slice(0, 2), window, left, right), undefined)
  assert.equal(timelineRowBounds(clips, { start: 0, end: 0 }, left, right), undefined)
  assert.deepEqual([starts, ends], [3, 3])
  for (const point of [{ start: 15, end: 15 }, { start: 9, end: 3 }, { start: 1, end: NaN }]) {
    assert.equal(timelineRowBounds([point, point, point], window), undefined)
  }
})

test('panning through the right edge keeps interior clips fixed and clips the tail', () => {
  const clips = [{ start: 12, end: 24 }, { start: 32, end: 46 }, { start: 64, end: 104 }]
  const full = timelineRowBounds(clips, { start: 8, end: 108 })
  for (let end = 103; end >= 70; end--) {
    const row = timelineRowBounds(clips, { start: end - 100, end })
    assert.deepEqual(row.place(32, 46), full.place(32, 46))
    const tail = row.place(64, 104)
    const x = parseFloat(row.style.left) + (parseFloat(tail.left) + parseFloat(tail.width)) * parseFloat(row.style.width) / 100
    assert.ok(Math.abs(x - 100) < 1e-8)
  }
  assert.equal(timelineRowBounds(clips, { start: -100, end: 11 }), undefined)
})

test('anchored pans keep historical CSS stable and project clipped and linear endpoints to their true times', () => {
  for (const compression of [2, 3, 4, 5]) {
    for (const [join, tail] of [[0, 16], [2 ** 40 + 0.25, 450_000], [-100_000_000, 43_200_000]]) {
      const history = 3 * compression * tail
      const clips = [
        [join - history - tail / 4, join - history + tail / 2],
        [join - history / 2, join - history / 3],
        [join - tail, join + tail / 2],
        [join, join],
        [join + tail / 2, join + tail * 1.25]
      ]
      let fixed
      for (let step = -8; step <= 8; step++) {
        const anchor = join + step * tail / 64
        const view = { start: anchor - history, anchor, end: anchor + tail, compression }
        const row = timelineRowBounds(clips, view, clip => clip[0], clip => clip[1])
        const origin = parseFloat(row.style.left), scale = parseFloat(row.style.width) / 100
        assert.ok(origin < 0 && scale > 1 && scale <= 2)
        const interior = row.place(...clips[1])
        const crossing = row.place(...clips[2])
        fixed ??= { parent: row.style, interior, left: crossing.left }
        if (step > -8) assert.notDeepEqual(row.style, fixed.parent)
        assert.deepEqual(interior, fixed.interior)
        assert.equal(crossing.left, fixed.left)
        for (const [from, to] of clips) {
          const style = row.place(from, to)
          const x = origin + scale * parseFloat(style.left)
          const y = x + scale * parseFloat(style.width)
          for (const [position, time] of [[x, Math.max(from, view.start)], [y, Math.min(to, view.end)]]) {
            assert.ok(Math.abs(position - timePosition(time, view)) < 1e-10)
            assert.ok(Math.abs(timeAtPosition(position, view) - time) < 0.001)
          }
        }
      }
    }
  }
})

test('compressed rows decline unsupported joins and unsafe boxes', () => {
  const view = { start: 0, anchor: 600, end: 700, compression: 2 }
  const clips = [{ start: 60, end: 90 }, { start: 120, end: 250 }, { start: 420, end: 480 }]
  assert.ok(timelineRowBounds(clips, view))
  for (const anchor of [undefined, 0, 601, 700, NaN]) {
    assert.equal(timelineRowBounds(clips, { ...view, anchor }), undefined)
  }
  for (const [start, end] of [[0, 1e-10], [601, 620], [-1000, 400], [40, 1300], [40, Infinity], [NaN, 600]]) {
    const clip = { start, end }
    assert.equal(timelineRowBounds([clip, clip, clip], view), undefined)
  }
})

test('a short grid preserves every visible edge including clipped, adjacent, zero and crossing intervals', () => {
  for (const compression of [2, 3, 4, 5]) {
    const view = { start: 100 - 300 * compression, end: 200, anchor: 100, compression }
    const cuts = [[view.start - 10, -430], [-430, -430], [-210, 140], [165, 240]]
    const start = cut => cut[0], end = cut => cut[1]
    const row = timelineRowBounds(cuts, view, start, end)
    const widths = row.gridColumns(cuts, start, end).split(' ').map(parseFloat)
    assert.equal(widths.length, cuts.length * 2)
    let edge = parseFloat(row.style.left)
    cuts.flat().forEach((at, i) => {
      edge += widths[i] * parseFloat(row.style.width) / 100
      assert.ok(widths[i] >= 0)
      assert.ok(Math.abs(edge - timePosition(Math.max(view.start, Math.min(view.end, at)), view)) < 1e-8)
    })
    for (const invalid of [cuts.slice(0, 2), cuts.slice().reverse(), [[0, 15], [10, 20], [22, 24]],
      [[0, 1], [10, NaN], [12, 14]], Array.from({ length: 17 }, (_, i) => [i, i + 1])]) {
      assert.equal(row.gridColumns(invalid, start, end), undefined)
    }
  }
})
