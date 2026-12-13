import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RoundIndex } from '../dist/round-index.js'

test('round selection agrees with a linear reference after removals and rank changes', () => {
  let state = 42
  const sample = size => (state = Math.imul(state, 1664525) + 1013904223 >>> 0) % size
  const compare = (a, b) => a.sequence - b.sequence || a.ordinal - b.ordinal
  const index = new RoundIndex(), live = new Map()
  for (let step = 0; step < 10000; step++) {
    const ordinal = sample(257), old = live.get(ordinal)
    if (old) { index.remove(old); live.delete(ordinal) }
    if (!old || sample(3)) {
      const entry = { sequence: sample(43), ordinal, round: sample(17) }
      live.set(ordinal, entry)
      index.add(entry)
    }
    const fence = { sequence: sample(45), ordinal: sample(257) }, limit = sample(19)
    let first, best
    for (const candidate of live.values()) {
      if (!first || compare(candidate, first) < 0) first = candidate
      if (compare(candidate, fence) >= 0 || candidate.round > limit) continue
      if (!best || candidate.round < best.round || candidate.round === best.round && compare(candidate, best) < 0) best = candidate
    }
    assert.equal(index.first, first)
    assert.equal(index.before(fence, limit), best)
  }
})

test('prefix queries and changes touch logarithmic ranks even with a large older tail', t => {
  for (const size of [128, 2048, 16384]) {
    const index = new RoundIndex()
    let reads = 0
    const entries = Array.from({ length: size }, (_, i) => ({
      ordinal: i, get sequence() { reads++; return i }, get round() { reads++; return size - i }
    }))
    for (const entry of entries) index.add(entry)
    reads = 0
    const at = size / 2
    assert.equal(index.before(entries[at]), entries[at - 1])
    index.remove(entries[at - 1])
    assert.equal(index.before(entries[at]), entries[at - 2])
    index.add(entries[at - 1])
    assert.equal(index.before(entries[at]), entries[at - 1])
    t.diagnostic(JSON.stringify({ size, reads }))
    assert.ok(reads <= 64 * Math.ceil(Math.log2(size + 1)))
  }
})
