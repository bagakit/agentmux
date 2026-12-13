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
      let tail = size - 1
      const engine = scheduler(queue, async current => {
        seen.push(current.sequence)
        queue.delete(current)
        if (wake === 'joined') assert.equal(engine.schedule('r'), pending)
        else if (seen.length < size && (seen.length === 1 || current.backgroundOrder === 'priority')) {
          // Change the last ordinary job while its predecessors are still pending.
          const next = entries[tail--]
          next.backgroundOrder = 'priority'
          assert.equal(engine.schedule('r', next), pending)
        }
      }, cost)
      const pending = engine.schedule('r')
      await pending
      const expected = []
      for (let first = 0, last = size - 1; first <= last;) {
        expected.push(first++)
        if (wake === 'promote') {
          for (let i = 0; i < 8 && first <= last; i++) expected.push(last--)
        }
      }
      assert.deepEqual(seen, expected)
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

for (const tracked of [false, true]) {
  test('continuous priority arrivals leave a turn for each ordinary head, tracked=' + tracked, async t => {
    for (const size of [128, 512, 2048]) {
      const queue = new Set([job(0), job(1), job(2, 'priority')])
      const turns = []
      let advances = 0, snapshots = 0, lookups = 0, issued = 1
      const engine = new RecipientScheduler({
        jobs() { snapshots++; return queue },
        ...(tracked ? { incremental: { has: (_, j) => { lookups++; return queue.has(j) } } } : {}),
        cancelled: () => false, blocked: () => false,
        advance: async j => {
          advances++
          assert.ok(queue.delete(j))
          if (j.backgroundOrder === 'ordinary') turns.push([j.sequence, advances])
          else if (issued < size) {
            const next = job(++issued + 1, 'priority')
            queue.add(next)
            void engine.schedule('r', next)
          }
        },
        failed: async (_, error) => { throw error }, report: (_, error) => { throw error }
      })
      await engine.schedule('r')
      t.diagnostic(JSON.stringify({ tracked, size, turns, advances, snapshots, lookups }))
      assert.deepEqual(turns, [[0, 9], [1, 18]])
      assert.equal(advances, size + 2)
      assert.equal(queue.size, 0)
      if (tracked) {
        assert.equal(snapshots, 1)
        assert.ok(lookups <= 4 * advances)
      }
    }
  })
}

for (const kind of ['protected', 'continueGate', 'blocked']) {
  test('an exhausted priority burst cannot draw from behind a ' + kind + ' fence', async () => {
    const waiting = job(0), high = Array.from({ length: 10 }, () => job(1, 'priority')), later = job(3)
    const fence = job(2, kind === 'protected' ? 'protected' : 'ordinary')
    if (kind === 'continueGate') fence.continueGate = true
    if (kind === 'blocked') fence.blocked = true
    const queue = [waiting, ...high, fence, later, job(4, 'priority')]
    const seen = []
    const engine = scheduler(queue, async current => {
      seen.push(current.sequence)
      if (seen.length === 8) {
        waiting.cancelled = true
        void engine.schedule('r', waiting)
      }
    })
    await engine.schedule('r')
    if (kind === 'blocked') {
      assert.deepEqual(seen, Array(10).fill(1))
      fence.blocked = false
      await engine.schedule('r', fence)
    }
    // Once storage recovers the old fence is an ordinary job again.
    const after = kind === 'blocked' ? [4, 2, 3] : [2, 4, 3]
    assert.deepEqual(seen, [...Array(10).fill(1), ...after])
  })
}

test('priority rejoins spend turns only on their own recipient', async () => {
  const ordinary = job(1), repeat = job(2, 'priority')
  const other = [job(3), job(4, 'priority')]
  const seen = []
  let attempts = 0
  const engine = new RecipientScheduler({
    jobs: id => id === 'r' ? [ordinary, repeat] : other,
    cancelled: () => false, blocked: () => false,
    advance: async j => {
      seen.push(j.sequence)
      if (j === repeat && ++attempts <= 9) {
        engine.requestRejoin(j)
        if (attempts === 8) await engine.schedule('other')
      }
    },
    failed: async (_, error) => { throw error }, report: (_, error) => { throw error }
  })
  await engine.schedule('r')
  assert.deepEqual(seen, [...Array(8).fill(2), 4, 3, 1, 2, 2])
})

for (const tracked of [false, true]) {
  test('ordinary reentries share turns across snapshots and continued arrivals, tracked=' + tracked, async t => {
    for (const size of [128, 512, 2048]) {
      const first = job(0), second = job(1), third = job(2)
      const queue = new Set([first, second, third])
      const seen = []
      let visits = 0, probes = 0, arrivals = 0
      const engine = new RecipientScheduler({
        *jobs() { for (const entry of queue) { visits++; yield entry } },
        ...(tracked ? { incremental: { has: (_, j) => { probes++; return queue.has(j) } } } : {}),
        blocked: () => false, cancelled: () => false,
        advance: async j => {
          seen.push(j.sequence)
          if (j === first || j === second) {
            if (arrivals < size) {
              const added = job(3 + arrivals++)
              queue.add(added)
              void engine.schedule('r', added)
              if (j === first) engine.requestRejoin(j)
              else { j.requested = true; void engine.schedule('r', j) }
              return
            }
          }
          queue.delete(j)
        },
        failed: async (_, error) => { throw error }, report: (_, error) => { throw error }
      })
      await engine.schedule('r')
      assert.deepEqual(seen.slice(0, 8), [0, 1, 2, 0, 1, 3, 4, 0])
      assert.deepEqual(seen.filter(n => n >= 2), Array.from({ length: size + 1 }, (_, i) => i + 2))
      assert.equal(queue.size, 0)
      assert.equal(seen.length, size * 2 + 3)
      assert.ok(visits <= (tracked ? 3 : 7 * size))
      assert.ok(probes <= 4 * seen.length)
      t.diagnostic(JSON.stringify({ tracked, size, visits, probes, advances: seen.length }))
    }
  })

  test('a rejoin only yields to ordinary peers before the earliest fence, tracked=' + tracked, async () => {
    const first = job(0), behind = job(4), before = job(1), fence = { ...job(2), requested: false, blocked: true }
    const queue = new Set([first, behind]), seen = []
    const engine = new RecipientScheduler({
      jobs: () => queue, ...(tracked ? { incremental: { has: (_, j) => queue.has(j) } } : {}),
      blocked: j => !!j.blocked, cancelled: () => false,
      advance: async j => {
        seen.push(j.sequence)
        if (seen.length === 1) {
          for (const added of [before, fence]) { queue.add(added); void engine.schedule('r', added) }
        }
        if (j === first && seen.length < 3) engine.requestRejoin(first)
      },
      failed: async (_, error) => { throw error }, report: (_, error) => { throw error }
    })
    await engine.schedule('r')
    assert.deepEqual(seen, [0, 0, 1, 0])
    queue.delete(fence)
    await engine.schedule('r', fence)
    assert.deepEqual(seen, [0, 0, 1, 0, 4])
  })
}

test('a membership refresh preserves equal-sequence registration before a storage fence', async () => {
  const first = job(0), fence = { ...job(1), blocked: true, requested: false }, behind = job(1), added = job(2)
  const queue = [first, fence, behind], seen = []
  const engine = scheduler(queue, async j => {
    seen.push(j)
    if (j === first) {
      queue.reverse()
      queue.push(added)
      void engine.schedule('r', added)
    }
  })
  await engine.schedule('r')
  assert.deepEqual(seen, [first])
})

for (const phase of ['snapshot', 'selection']) {
  test('a storage barrier announced synchronously during ' + phase + ' applies before advance', async () => {
    const first = job(2), fence = { ...job(1), requested: false, blocked: true }
    const live = new Set([first]), seen = []
    let checks = 0
    const engine = new RecipientScheduler({
      jobs: () => [...live],
      incremental: { has: (_, j) => {
        if (j === first && ++checks === (phase === 'snapshot' ? 1 : 2)) {
          live.add(fence)
          void engine.schedule('r', fence)
        }
        return live.has(j)
      } },
      blocked: j => !!j.blocked, cancelled: () => false,
      advance: async j => { seen.push(j) },
      failed: async (_, error) => { throw error }, report: (_, error) => { throw error }
    })
    await engine.schedule('r')
    assert.deepEqual(seen, [])
    live.delete(fence)
    await engine.schedule('r', fence)
    assert.deepEqual(seen, [first])
  })
}

test('an unknown membership cannot be mistaken for removal of a storage barrier', async () => {
  const fence = { ...job(1), blocked: true, requested: false }, next = job(2), seen = []
  let unknown = true, reads = 0
  const engine = new RecipientScheduler({
    jobs: () => { reads++; return [fence, next] },
    incremental: { has: (_, j) => j === fence && unknown ? undefined : true },
    cancelled: () => false, blocked: j => !!j.blocked, advance: async j => { seen.push(j) },
    failed: async (_, error) => { throw error }, report: () => {}
  })
  await assert.rejects(engine.schedule('r'), /membership/i)
  assert.deepEqual(seen, [])
  unknown = false
  await engine.schedule('r', next)
  assert.equal(reads, 2)
  assert.deepEqual(seen, [])
  fence.blocked = false
  await engine.schedule('r', fence)
  assert.deepEqual(seen, [next])
})

test('an index recovery wake from report owns a fresh drain that survives the failed one', async () => {
  const entry = job(1), held = Promise.withResolvers(), seen = []
  let recovery, offline = true, reads = 0
  const engine = new RecipientScheduler({
    jobs: () => { reads++; return [entry] },
    incremental: { has() { if (offline) throw Error('unreadable'); return true } },
    cancelled: () => false, blocked: () => false,
    advance: async j => { seen.push(j); await held.promise },
    failed: async (_, error) => { throw error },
    report() { offline = false; recovery = engine.schedule('r', entry) }
  })
  const failed = engine.schedule('r', entry)
  let idle = false
  const waiting = engine.waitForIdle().finally(() => { idle = true }).catch(error => error)
  await assert.rejects(failed, /unreadable/)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(idle, false)
  assert.notEqual(recovery, failed)
  assert.equal(engine.get('r')?.pending, recovery)
  assert.equal(reads, 1)
  held.resolve()
  await recovery
  assert.match((await waiting).message, /unreadable/)
  assert.equal(engine.get('r'), undefined)
  assert.deepEqual(seen, [entry])
})

for (const tracked of [false, true]) {
  test('a recovered storage retry keeps its position ahead of untouched peers, tracked=' + tracked, async () => {
    const first = job(0), peer = job(1), seen = []
    const engine = new RecipientScheduler({
      jobs: () => [first, peer], ...(tracked ? { incremental: { has: () => true } } : {}),
      cancelled: () => false, blocked: j => !!j.blocked,
      advance: async j => {
        seen.push(j)
        if (seen.length === 1) throw new Error('storage offline')
      },
      failed: async j => { j.blocked = true }, report: (_, error) => { throw error }
    })
    await engine.schedule('r')
    assert.deepEqual(seen, [first])
    first.blocked = false
    first.requested = true
    await engine.schedule('r', first)
    assert.deepEqual(seen, [first, first, peer])
  })

  test('a failed read and reordered recovery snapshot retain equal-sequence barriers, tracked=' + tracked, async () => {
    const fence = { ...job(1), blocked: true, requested: false }, peer = job(1), seen = []
    let offline = false, reversed = false
    const engine = new RecipientScheduler({
      jobs() {
        if (offline) throw Error('snapshot offline')
        return reversed ? [peer, fence] : [fence, peer]
      },
      ...(tracked ? { incremental: { has() { if (offline) throw Error('index offline'); return true } } } : {}),
      cancelled: () => false, blocked: j => !!j.blocked, advance: async j => { seen.push(j) },
      failed: async (_, error) => { throw error }, report: () => {}
    })
    await engine.schedule('r')
    offline = true
    await assert.rejects(engine.schedule('r', peer), /offline/)
    offline = false
    reversed = true
    await engine.schedule('r', peer)
    assert.deepEqual(seen, [])
    fence.blocked = false
    await engine.schedule('r', fence)
    assert.deepEqual(seen, [peer])
  })
}

for (const tracked of [false, true]) {
  for (const kind of ['protected', 'continueGate']) {
    test(`reentries yield to a runnable ${kind} fence and its tail, tracked=${tracked}`, async t => {
      for (const order of ['ordinary', 'priority']) for (const tailOrder of ['ordinary', 'priority']) {
        const first = job(0, order), tail = job(2, tailOrder)
        const fence = kind === 'protected' ? job(1, 'protected') : { ...job(1), continueGate: true }
        const queue = new Set([first, fence, tail])
        let reads = 0, probes = 0, attempts = 0, advances = 0
        const turns = []
        const engine = new RecipientScheduler({
          jobs() { reads++; return queue },
          ...(tracked ? { incremental: { has: (_, j) => { probes++; return queue.has(j) } } } : {}),
          blocked: () => false, cancelled: () => false,
          advance: async j => {
            advances++
            if (j !== first) { turns.push([j.sequence, advances]); return }
            if (++attempts === 1) {
              // Force a membership refresh in basic mode, including the reentry.
              const added = { ...job(3), requested: false }
              queue.add(added)
              void engine.schedule('r', added)
            }
            if (attempts >= 2048) return
            if (attempts % 2) engine.requestRejoin(j)
            else { j.requested = true; void engine.schedule('r', j) }
          },
          failed: async (_, error) => { throw error }, report: (_, error) => { throw error }
        })
        await engine.schedule('r')
        t.diagnostic(JSON.stringify({ order, tailOrder, turns, attempts, reads, probes }))
        assert.deepEqual(turns, [[1, 2], [2, order === 'priority' && tailOrder === 'ordinary' ? 11 : 3]])
        assert.equal(attempts, 2048)
        assert.equal(reads, tracked ? 1 : 2)
        assert.ok(probes <= 3 * advances)
      }
    })
  }

  test('a failed fence still parks the tail after earlier reentries, tracked=' + tracked, async () => {
    const first = job(0), peer = job(1), high = job(2, 'priority')
    const fence = job(3, 'protected'), tail = job(4, 'priority')
    const queue = new Set([first, peer, high, fence, tail]), seen = []
    const engine = new RecipientScheduler({
      jobs: () => queue, ...(tracked ? { incremental: { has: (_, j) => queue.has(j) } } : {}),
      blocked: j => !!j.blocked, cancelled: () => false,
      advance: async j => {
        seen.push(j.sequence)
        if ((j === first || j === high) && seen.length <= 3) engine.requestRejoin(j)
        if (j === fence && !j.recovered) throw Error('write failed')
      },
      failed: async j => { j.blocked = true }, report: (_, error) => { throw error }
    })
    await engine.schedule('r')
    assert.deepEqual(seen, [2, 0, 1, 3, 2, 0])
    Object.assign(fence, { blocked: false, recovered: true, requested: true })
    await engine.schedule('r', fence)
    assert.deepEqual(seen, [2, 0, 1, 3, 2, 0, 3, 4])
  })
}

for (const tracked of [false, true]) for (const order of ['ordinary', 'priority']) {
  test(`turns before an interrupted ${order} job preserve its original round, tracked=${tracked}`, async () => {
    const first = job(0, order), retry = job(1, order), waiting = job(2, order), added = job(3, order)
    const queue = new Set([first, retry, waiting]), seen = []
    const engine = new RecipientScheduler({
      jobs: () => queue, ...(tracked ? { incremental: { has: (_, j) => queue.has(j) } } : {}),
      blocked: j => !!j.blocked, cancelled: () => false,
      advance: async j => {
        seen.push(j.sequence)
        if (seen.length === 1) {
          engine.requestRejoin(first)
          queue.add(added)
          void engine.schedule('r', added)
        }
        if (j === retry && !j.recovered) throw Error('cannot inspect handoff')
      },
      failed: async j => { j.blocked = true }, report: (_, error) => { throw error }
    })
    await engine.schedule('r')
    assert.deepEqual(seen, [0, 1, 0])
    Object.assign(retry, { blocked: false, recovered: true, requested: true })
    await engine.schedule('r', retry)
    assert.deepEqual(seen, [0, 1, 0, 1, 2, 3])
  })
}

test('inserting a fence during an advance cannot promote new arrivals over the older tail', async () => {
  const first = job(0), waiting = job(2), queue = [first, waiting], seen = []
  const engine = scheduler(queue, async j => {
    seen.push(j.sequence)
    if (j === first && seen.length < 16) engine.requestRejoin(j)
    if (seen.length === 1) for (const added of [job(1, 'protected'), job(3)]) {
      queue.push(added)
      void engine.schedule('r', added)
    }
  })
  await engine.schedule('r')
  assert.deepEqual(seen.slice(0, 5), [0, 0, 1, 2, 3])
})

for (const tracked of [false, true]) {
  test('a storage failure reserves the recheck ahead of a new priority job, tracked=' + tracked, async () => {
    const retry = job(1), later = job(2, 'priority')
    const queue = new Set([retry]), seen = []
    const engine = new RecipientScheduler({
      jobs: () => queue, ...(tracked ? { incremental: { has: (_, j) => queue.has(j) } } : {}),
      blocked: j => !!j.blocked, cancelled: () => false,
      advance: async j => {
        seen.push(j.sequence)
        if (seen.length === 1) {
          queue.add(later)
          void engine.schedule('r', later)
          throw Error('commit status unavailable')
        }
      },
      failed: async j => { j.blocked = true }, report: (_, error) => { throw error }
    })
    await engine.schedule('r')
    assert.deepEqual(seen, [1])
    retry.blocked = false
    retry.requested = true
    await engine.schedule('r', retry)
    assert.deepEqual(seen, [1, 1, 2])
  })
}

test('a stale targeted wake on another recipient cannot clear a parked recheck', async () => {
  const retry = job(1), later = job(2, 'priority'), live = new Set([retry]), seen = []
  const engine = new RecipientScheduler({
    jobs: id => id === 'owner' ? live : [],
    incremental: { has: (id, j) => id === 'owner' && live.has(j) },
    cancelled: () => false, blocked: j => !!j.blocked,
    advance: async j => {
      seen.push(j.sequence)
      if (seen.length === 1) throw Error('storage unavailable')
    },
    failed: async j => { j.blocked = true }, report: (_, error) => { throw error }
  })
  await engine.schedule('owner', retry)
  live.add(later)
  await engine.schedule('owner', later)
  await engine.schedule('other', retry)
  assert.deepEqual(seen, [1])
  Object.assign(retry, { blocked: false, requested: true })
  await engine.schedule('owner', retry)
  assert.deepEqual(seen, [1, 1, 2])
})

for (const tracked of [false, true]) {
  for (const storage of [false, true]) {
    test(`recovery during reporting only protects a confirmed storage interruption, storage=${storage}, tracked=${tracked}`, async () => {
      const retry = job(1), later = job(2, 'priority'), live = new Set([retry]), seen = []
      const engine = new RecipientScheduler({
        jobs: () => live, ...(tracked ? { incremental: { has: (_, j) => live.has(j) } } : {}),
        cancelled: () => false, blocked: j => !!j.blocked,
        advance: async j => {
          seen.push(j.sequence)
          if (seen.length === 1) throw Error('advance failed')
        },
        failed: async j => { j.blocked = storage; throw Error('diagnostic failed') },
        report: async () => {
          live.add(later)
          void engine.schedule('r', later)
          retry.blocked = false
          retry.requested = true
          void engine.schedule('r', retry)
        }
      })
      await engine.schedule('r')
      assert.deepEqual(seen, storage ? [1, 1, 2] : [1, 2, 1])
    })
  }

  test('a click during reporting waits for storage and stays on the original job, tracked=' + tracked, async () => {
    const retry = job(1), later = job(2), live = [retry, later], seen = []
    const engine = new RecipientScheduler({
      jobs: () => live, ...(tracked ? { incremental: { has: (_, j) => j === retry || j === later } } : {}),
      cancelled: () => false, blocked: j => !!j.blocked,
      advance: async j => {
        seen.push(j.sequence)
        if (seen.length === 1) throw Error('storage unavailable')
      },
      failed: async j => { j.blocked = true; throw Error('diagnostic failed') },
      report: () => { engine.requestRejoin(retry); engine.requestRejoin(retry) }
    })
    await engine.schedule('r')
    assert.deepEqual(seen, [1])
    retry.blocked = false
    await engine.schedule('r', retry)
    assert.deepEqual(seen, [1, 1, 2])
    assert.equal(engine.hasRejoin(retry), false)
  })
}

for (const read of ['cancelled', 'blocked']) {
  test('a read error in ' + read + ' after an accepted click leaves one retry for recovery', async () => {
    const original = job(1), seen = []
    let offline = false
    const engine = new RecipientScheduler({
      jobs: () => [original], incremental: { has: (_, j) => j === original },
      cancelled: () => false, blocked: () => false,
      [read]() { if (offline) throw Error('read failed'); return false },
      advance: async j => {
        seen.push(j)
        if (seen.length === 1) {
          engine.requestRejoin(j)
          engine.requestRejoin(j)
          offline = true
        }
      },
      failed: async (_, error) => { throw error }, report: () => {}
    })
    await assert.rejects(engine.schedule('r'), /read failed/)
    assert.equal(original.active, false)
    offline = false
    await engine.schedule('r')
    await engine.schedule('r')
    assert.deepEqual(seen, [original, original])
  })
}

for (const stop of ['cancel', 'clear']) {
  test(`a pending rejoin cannot survive an explicit ${stop} or transfer to a replacement`, async () => {
    const original = job(1), replacement = job(1), live = new Set([original]), seen = []
    const engine = new RecipientScheduler({
      jobs: () => live, incremental: { has: (_, j) => live.has(j) },
      cancelled: j => !!j.cancelled, blocked: j => !!j.blocked,
      advance: async j => {
        seen.push(j)
        if (seen.length === 1) throw Error('storage unavailable')
      },
      failed: async j => { j.blocked = true; throw Error('diagnostic failed') },
      report: () => engine.requestRejoin(original)
    })
    await engine.schedule('r')
    assert.equal(engine.hasRejoin(original), true)
    if (stop === 'cancel') {
      original.cancelled = true
      live.delete(original)
    } else engine.clearRejoin(original)
    original.blocked = false
    replacement.requested = false
    live.add(replacement)
    await Promise.all([engine.schedule('r', original), engine.schedule('r', replacement)])
    assert.deepEqual(seen, [original])
    assert.equal(engine.hasRejoin(original), false)
    replacement.requested = true
    await engine.schedule('r', replacement)
    assert.deepEqual(seen, [original, replacement])
  })
}
