import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RecipientScheduler } from '../dist/index.js'

function job(sequence, backgroundOrder = 'ordinary') {
  return { sequence, backgroundOrder, active: false, requested: true }
}

function scheduler(queue, advance, cost = { visits: 0, probes: 0 }) {
  return new RecipientScheduler({
    *jobs() { for (const entry of queue) { cost.visits++; yield entry } },
    cancelled(entry) { cost.probes++; return !!entry.cancelled },
    blocked(entry) { cost.probes++; return !!entry.blocked },
    advance,
    failed: async (_, error) => { throw error },
    report: (_, error) => { throw error }
  })
}

for (const wake of ['joined', 'promote']) {
  test(`interleaved ${wake} wakes do not rescan the remaining recipient queue`, async t => {
    for (const [size, idle] of [[128, 0], [512, 0], [2048, 0], [128, 2048]]) {
      const cost = { visits: 0, probes: 0 }
      const entries = Array.from({ length: size + idle }, (_, index) => ({
        ...job(index), requested: index < size,
        get sequence() { cost.probes++; return index }
      }))
      const queue = new Set(entries)
      const seen = []
      const engine = scheduler(queue, async current => {
        seen.push(current.sequence)
        queue.delete(current)
        if (wake === 'joined') assert.equal(engine.schedule('r'), pending)
        else if (seen.length < size) {
          // Change the last ordinary job while its predecessors are still pending.
          const next = entries[size - seen.length]
          next.backgroundOrder = 'priority'
          assert.equal(engine.schedule('r', next), pending)
        }
      }, cost)
      const pending = engine.schedule('r')
      await pending
      assert.deepEqual(seen, Array.from({ length: size }, (_, i) => wake === 'joined' || i === 0 ? i : size - i))
      assert.equal(queue.size, idle)
      assert.equal(engine.get('r'), undefined)
      t.diagnostic(JSON.stringify({ size, idle, ...cost }))
      // Allow initial indexing plus one reconciliation. Also count host checks
      // and rank reads so repeatedly sorting a cached array cannot pass.
      assert.ok(cost.visits <= 2 * (size + idle), `visited ${cost.visits} entries`)
      assert.ok(cost.probes <= 16 * size * Math.ceil(Math.log2(size + 1)) + 8 * idle, `made ${cost.probes} probes`)
    }
  })
}

for (const fence of ['protected', 'continueGate', 'blocked']) {
  test(`a joined ${fence} fence splits priorities before the next advance`, async () => {
    const start = job(1, 'protected'), left = job(2), stale = job(7, 'protected')
    const replacement = job(7), high = job(5, 'priority'), later = job(6, 'priority')
    const barrier = job(3, fence === 'protected' ? 'protected' : 'ordinary')
    if (fence === 'continueGate') barrier.continueGate = true
    if (fence === 'blocked') {
      barrier.backgroundOrder = 'priority'
      barrier.requested = false
      barrier.blocked = true
    }
    const queue = new Set([start, left, stale, high])
    const seen = []
    const engine = scheduler(queue, async current => {
      seen.push(current)
      if (current !== start) return
      queue.delete(stale)
      stale.cancelled = true
      for (const added of [barrier, replacement, later]) queue.add(added)
      for (const changed of [stale, later, replacement, barrier, later]) {
        assert.equal(engine.schedule('r', changed), pending)
      }
    })
    const pending = engine.schedule('r')
    await pending
    if (fence === 'blocked') {
      assert.deepEqual(seen, [start, left])
      barrier.blocked = false
      barrier.requested = true
      await engine.schedule('r', barrier)
    }
    assert.deepEqual(seen, [start, left, barrier, high, later, replacement])
  })
}

test('a dormant member keeps its original tie position when it becomes a storage fence', async () => {
  const start = job(0), fence = { ...job(1), requested: false }, later = job(1)
  const seen = []
  const engine = scheduler([start, fence, later], async current => {
    seen.push(current)
    if (current === start) {
      fence.blocked = true
      void engine.schedule('r', fence)
    }
  })
  await engine.schedule('r')
  assert.deepEqual(seen, [start])
  fence.cancelled = true
  await engine.schedule('r', fence)
  assert.deepEqual(seen, [start, later])
})

for (const tracked of [false, true]) {
  test('a targeted wake cannot admit another recipient’s job, tracked=' + tracked, async () => {
    const start = job(0), foreign = job(1)
    const seen = []
    const engine = new RecipientScheduler({
      jobs: id => id === 'r' ? [start] : [foreign],
      ...(tracked ? { incremental: { has: (id, j) => id === 'r' ? j === start : j === foreign } } : {}),
      cancelled: () => false, blocked: () => false,
      advance: async current => {
        seen.push(current)
        if (current === start) void engine.schedule('r', foreign)
      },
      failed: async (_, error) => { throw error }, report: (_, error) => { throw error }
    })
    await engine.schedule('r')
    assert.deepEqual(seen, [start])
    assert.equal(foreign.requested, true)
    await engine.schedule('other', foreign)
    assert.deepEqual(seen, [start, foreign])
  })
}

test('targeted admissions across idle drains leave unrelated sleepers untouched and retain a parked barrier', async () => {
  const queue = new Set(), seen = []
  let visits = 0
  const engine = new RecipientScheduler({
    *jobs() { for (const j of queue) { visits++; yield j } },
    incremental: { has: (_, j) => queue.has(j) },
    cancelled: j => j.cancelled, blocked: j => j.blocked,
    advance: async j => { seen.push(j.sequence) },
    failed: async (_, error) => { throw error }, report: (_, error) => { throw error }
  })
  for (let i = 0; i < 512; i++) {
    const next = job(i)
    queue.add(next)
    await engine.schedule('r', next)
  }
  const barrier = { ...job(512), requested: false, blocked: true }
  queue.add(barrier)
  await engine.schedule('r', barrier)
  for (let i = 513; i < 1024; i++) {
    const next = job(i, 'priority')
    queue.add(next)
    await engine.schedule('r', next)
  }
  await engine.waitForIdle()
  assert.equal(seen.length, 512)
  queue.delete(barrier)
  await engine.schedule('r', barrier)
  assert.deepEqual(seen, Array.from({ length: 1024 }, (_, i) => i).filter(i => i !== 512))
  assert.equal(visits, 0)
})

test('an unreadable membership index forces a fresh snapshot before resuming behind a barrier', async () => {
  const fence = { ...job(0), requested: false, blocked: true }, later = job(1), seen = []
  let offline = false
  const engine = new RecipientScheduler({
    jobs: () => [fence, later],
    incremental: { has() { if (offline) throw Error('index unavailable'); return true } },
    cancelled: () => false, blocked: j => j.blocked,
    advance: async j => { seen.push(j) },
    failed: async (_, error) => { throw error }, report: () => {}
  })
  await engine.schedule('r', fence)
  offline = true
  await assert.rejects(engine.schedule('r', later), /index unavailable/)
  offline = false
  await engine.schedule('r', later)
  assert.deepEqual(seen, [])
  fence.blocked = false
  await engine.schedule('r', fence)
  assert.deepEqual(seen, [later])
})

test('drain inspection exposes progress without handing out live job references', async () => {
  const first = job(1), next = job(2)
  const engine = scheduler([first, next], async j => {
    if (j !== first) return
    void engine.schedule('r', next)
    const state = engine.get('r')
    assert.deepEqual([...engine.values()], [state])
    assert.equal(state.pending, pending)
    assert.deepEqual(Object.keys(state).sort(), ['again', 'pending'])
  })
  const pending = engine.schedule('r')
  await pending
})
