import assert from 'node:assert/strict'
import test from 'node:test'
import { layoutTimelineMarkers } from '@agentmux/timeline'

const markers = fractions => Object.freeze(fractions.map((fraction, member) => Object.freeze({ fraction, member })))

test('a narrow lane uses the first leftmost clamped anchor and keeps all members in input order', () => {
  const input = markers([0.85, 0.2, -1, 0.1])
  assert.deepEqual(layoutTimelineMarkers(input, 39), [
    { fraction: 10 / 39, anchorFraction: 0.2, members: [0, 1, 2, 3] }
  ])
  assert.deepEqual(layoutTimelineMarkers(input, 12), [
    { fraction: 0.5, anchorFraction: 0.85, members: [0, 1, 2, 3] }
  ])
  assert.deepEqual(layoutTimelineMarkers([], 12), [])
})

test('two simultaneous targets fit at exactly 40px and ties merge the newest pair', () => {
  const input = markers([0.5, 0.5, 0.5])
  assert.deepEqual(layoutTimelineMarkers(input, 40), [
    { fraction: 0.25, anchorFraction: 0.5, members: [0] },
    { fraction: 0.75, anchorFraction: 0.5, members: [1, 2] }
  ])
  assert.deepEqual(layoutTimelineMarkers(input, 39.99), [
    { fraction: 0.5, anchorFraction: 0.5, members: [0, 1, 2] }
  ])
})

test('unordered collisions preserve source order within each group and screen order across groups', () => {
  const input = markers([0.61, 0.5, 0.51, 0.6, 0.62, 0.5, 0.9, -0.1])
  assert.deepEqual(layoutTimelineMarkers(input, 200), [
    { fraction: 0.05, anchorFraction: -0.1, members: [7] },
    { fraction: 0.47, anchorFraction: 0.5, members: [1, 2, 5] },
    { fraction: 0.57, anchorFraction: 0.6, members: [0, 3] },
    { fraction: 0.67, anchorFraction: 0.62, members: [4] },
    { fraction: 0.9, anchorFraction: 0.9, members: [6] }
  ])
})

test('invalid geometry leaves the complete input ungrouped', () => {
  for (const width of [0, NaN, Infinity, 12, 100]) {
    const input = markers([0.6, 0.6, Number.isFinite(width) && width > 0 ? NaN : 0.1])
    assert.deepEqual(layoutTimelineMarkers(input, width),
      input.map(({ fraction, member }) => ({ fraction, anchorFraction: fraction, members: [member] })))
  }
})

test('dense layouts read each marker once without enumerating unrelated application data', () => {
  for (const width of [24, 1024]) {
    let fractions = 0, members = 0, unrelated = 0
    const input = Array.from({ length: 4096 }, (_, i) => ({
      get fraction() { fractions++; return ((i * 37) % 100) / 100 },
      get member() { members++; return i },
      get metadata() { unrelated++; return {} }
    }))
    const groups = layoutTimelineMarkers(input, width)
    assert.equal(groups.reduce((n, group) => n + group.members.length, 0), input.length)
    assert.deepEqual([fractions, members, unrelated], [input.length, input.length, 0])
  }
})

test('local merges preserve the maximum number of independent targets', () => {
  // Earliest feasible placement gives an independent count for ordered anchors.
  // A later anchor cannot finish earlier or have an earlier deadline.
  const check = (xs, next, count) => {
    if (xs.length === 5) {
      const groups = layoutTimelineMarkers(markers(xs.map(x => x / 128)), 128)
      assert.equal(groups.length, count, xs.join(','))
      assert.deepEqual(groups.flatMap(group => group.members), [0, 1, 2, 3, 4])
      let edge = 0
      for (const { fraction, anchorFraction } of groups) {
        assert.ok(fraction * 128 - 10 >= edge)
        assert.ok(Math.abs(fraction - anchorFraction) * 128 <= 10)
        edge = fraction * 128 + 10
      }
      return
    }
    for (let x = xs.at(-1) ?? 0; x <= 128; x += 8) {
      const center = Math.max(next, x - 10)
      const fits = center <= Math.min(118, x + 10)
      check([...xs, x], fits ? center + 20 : next, count + Number(fits))
    }
  }
  check([], 10, 0)
})
