import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { createTimelineIntervalIndex, layoutTimelineMarkers } from '@agentmux/timeline'

function measure(name, count, run) {
  const samples = []
  let checksum = 0
  for (let round = 0; round < 13; round++) {
    const t = performance.now()
    for (let i = 0; i < count; i++) checksum += run(i)
    if (round >= 4) samples.push((performance.now() - t) * 1000 / count)
  }
  assert.ok(checksum > 0)
  console.log(name, samples.sort((a, b) => a - b)[4].toFixed(2), 'µs/op (median)')
}

console.log(process.version, process.platform, process.arch)
const items = Array.from({ length: 100_000 }, (_, i) => ({ start: i * 10, end: i * 10 + 5 }))
const view = i => ({ start: i * 10, end: i * 10 + 159 })
const build = () => createTimelineIntervalIndex(items, item => item.start, item => item.end)
const index = build()
const scan = ({ start, end }) => items.filter(item => item.end >= start && item.start <= end)
assert.deepEqual(index.query(view(60000)), scan(view(60000)))
measure('100k intervals, build', 2, () => build().query(view(0)).length)
measure('100k intervals, scan', 50, i => scan(view(i)).length)
measure('100k intervals, indexed', 10000, i => index.query(view(i)).length)
for (const [label, width, fraction] of [
  ['dense', 1024, i => i / 10000],
  ['unordered', 1024, i => ((i * 7919) % 10000) / 10000],
  ['narrow', 39, i => i / 10000]
]) {
  const markers = Array.from({ length: 10000 }, (_, member) => ({ member, fraction: fraction(member) }))
  const groups = layoutTimelineMarkers(markers, width)
  assert.equal(groups.reduce((sum, g) => sum + g.members.length, 0), markers.length)
  measure('10k markers, ' + label, 10, () => layoutTimelineMarkers(markers, width).length)
}
