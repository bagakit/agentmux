import { verifyPersistence, verifyScheduler, verifyTransport } from '@agentmux/message-engine/conformance'
import { keys } from './keys.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sameWait, matchesClaim, canClaim, DeliveryJournal, deliveryKey, RecipientScheduler, TransportAttempt } from '../dist/index.js'

const key = { kind: 'message', messageId: 'body', agentSessionId: 'recipient', expectedRun: { runId: 'run' } }
const ref = { key, waitGeneration: 1 }
const initial = { ref, at: 0, state: 'enabled' }
const facts = { settled: false, claimed: false }
const plan = { prepare: async () => ({ handoff: 'original plan' }) }

// Transactional test adapter. Reopen discards all live state except committed records.
function storage() {
  let state = { controls: [initial], stops: [] }, tail = Promise.resolve(), seq = 0
  const db = {
    fault: null,
    snapshot: () => structuredClone(state),
    reopen: () => new DeliveryJournal(keys, db.open()),
    open: () => ({
      now: () => 10, newId: () => 'id-' + ++seq,
      transaction(fn) {
        const next = tail.then(async () => {
          const draft = structuredClone(state)
          const result = await fn({
            read: () => ({ control: structuredClone(draft.controls.at(-1)) }),
            occupied: (k, pending) => {
              const last = draft.controls.at(-1)
              return k.attemptId === undefined || draft.controls.some(row => row.deliveryKey?.attemptId === k.attemptId) ||
                last.retry?.attemptId === k.attemptId && last.state !== 'dispatch-authorized' &&
                (!pending || !sameWait(keys, pending, last.ref))
            },
            readStop: (_, id) => draft.stops.find(x => x.cancelOperationId === id),
            appendControl: async value => { draft.controls.push(value) },
            appendStop: async value => {
              if (db.fault === 'full') throw new Error('disk full')
              draft.stops.push(value)
            }
          })
          state = structuredClone(draft)
          if (db.fault === 'ack') throw new Error('lost ack')
          return result
        })
        tail = next.catch(() => {})
        return next
      }
    })
  }
  return db
}

test('a failed stop rolls back both records, a lost commit ACK reopens to exactly one receipt', async () => {
  const db = storage()
  db.fault = 'full'
  await assert.rejects(db.reopen().stop(ref, 'cancel', facts), /disk full/)
  assert.deepEqual(db.snapshot(), { controls: [initial], stops: [] })
  db.fault = 'ack'
  await assert.rejects(db.reopen().stop(ref, 'cancel', facts), /lost ack/)
  db.fault = null
  const stop = await db.reopen().stop(ref, 'cancel', { settled: true, claimed: true })
  assert.equal(stop.receipt.outcome, 'stopped-before-dispatch')
  assert.deepEqual(db.snapshot().stops, [stop.receipt])
  assert.equal(db.snapshot().controls.length, 2)
  assert.equal((await db.reopen().stop({ ...ref, waitGeneration: 2 }, 'cancel', facts)).kind, 'conflict')
  assert.equal((await db.reopen().resume(ref, 'recipient-continue')).reason, 'stopped')
  const next = await db.reopen().resume(ref, 'author-reenable')
  assert.equal(next.ref.waitGeneration, 2)
  assert.deepEqual(await db.reopen().stop(ref, 'cancel', facts), stop)
  assert.equal((await db.reopen().dispatch(ref, plan)).reason, 'stale')
})

test('persistence serializes independent callers and never republishes a stale wait or unproven successor', async () => {
  const db = storage(), a = db.reopen(), b = db.reopen()
  assert.equal(await a.wait(ref, 'offline', Object.is), true)
  assert.equal(await b.wait(ref, 'offline', Object.is), true)
  assert.equal(await b.wait(ref, 'late', Object.is, row => row.control.waiting === 'old'), false)
  assert.equal(db.snapshot().controls.length, 2)
  assert.equal((await a.dispatch(ref, { gateId: 'stale', key, confirm: async () => true })).reason, 'stale')
  assert.equal((await a.stop({ ...ref, key: { ...key, messageId: 'wrong' } }, 'cancel', facts)).kind, 'conflict')
  const [winner, loser] = await Promise.all([a.dispatch(ref, plan), b.dispatch(ref, plan)])
  assert.equal(winner.kind, 'authorized')
  assert.equal(loser.reason, 'dispatched')
  assert.equal((await a.retry(ref, async () => false)).kind, 'unconfirmed')
  let checks = 0
  const proof = async (actual, gateId) => {
    checks++
    assert.deepEqual(actual, key)
    assert.equal(gateId, winner.link.gateId)
    return true
  }
  const [first, second] = await Promise.all([a.retry(ref, proof), b.retry(ref, proof)])
  assert.equal(first.ref.waitGeneration, 2)
  assert.equal(second.reason, 'stale')
  assert.equal(checks, 1)
  assert.equal(db.snapshot().controls.length, 4)
  const attempt = deliveryKey(keys, db.snapshot().controls.at(-1))
  const dispatch = await b.dispatch(first.ref, plan)
  assert.ok(attempt.attemptId)
  assert.deepEqual(dispatch.link.deliveryKey, attempt)
})

test('only an explicit refusal can advance the original retry generation', async () => {
  const db = storage()
  const { link } = await db.reopen().dispatch(ref, plan)
  const saved = db.snapshot()
  for (const reply of ['false', 1, undefined]) {
    assert.deepEqual(await db.reopen().retry(ref, async () => reply), { kind: 'unconfirmed' })
    assert.deepEqual(db.snapshot(), saved)
  }
  const next = await db.reopen().retry(ref, async () => true)
  assert.equal(next.ref.waitGeneration, ref.waitGeneration + 1)
  assert.equal(db.snapshot().controls.at(-1).retry.previousGateId, link.gateId)
})

test('commit uncertainty cannot reach the writer and recovery rechecks the exact persisted handoff', async () => {
  const db = storage(), writes = []
  const submit = async authorize => {
    const link = await authorize('original plan')
    if (link) writes.push(link.gateId)
  }
  db.fault = 'ack'
  const attempt = new TransportAttempt(keys, ref, key)
  await assert.rejects(attempt.run({ submit, authorize: async () => (await db.reopen().dispatch(ref, plan)).link }), /lost ack/)
  assert.equal(attempt.authorized, false)
  assert.deepEqual(writes, [])
  db.fault = null
  const gate = db.snapshot().controls.at(-1).gateId
  const recovered = new TransportAttempt(keys, ref, key, gate)
  for (const patch of [{ gateId: 'foreign' }, { key: { ...key, messageId: 'other' } }, { confirm: async () => false }]) {
    const result = await db.reopen().dispatch(ref, { gateId: gate, key, confirm: async () => true, ...patch })
    assert.equal(result.kind, 'rejected')
  }
  let checks = 0
  await recovered.run({ submit, authorize: async handoff => (await db.reopen().dispatch(ref, {
    gateId: gate, key,
    confirm: async entry => {
      checks++
      assert.equal(entry.control.handoff, handoff)
      return true
    }
  })).link })
  assert.deepEqual(writes, [gate])
  assert.equal(recovered.authorized, true)
  assert.equal(checks, 1)
  assert.equal(db.snapshot().controls.length, 2)
  await assert.rejects(recovered.run({ submit }), /already started/)
})

test('transport rejects mixed generations, targets, wrong gates, duplicate and escaped authorizations', async () => {
  const link = { ref, gateId: 'gate' }
  const submit = async authorize => { await authorize('plan'); assert.fail('write escaped') }
  for (const wrong of [{ ...link, ref: { ...ref, waitGeneration: 2 } }, { ...link, deliveryKey: { ...key, messageId: 'other' } },
    { ...link, gateId: 'changed' }]) {
    await assert.rejects(new TransportAttempt(keys, ref, key, 'gate').run({ submit, authorize: async () => wrong }), /does not match/)
  }
  const attempt = new TransportAttempt(keys, ref, key)
  let leaked, calls = 0
  await attempt.run({
    authorize: async () => { calls++; return null },
    submit: async authorize => {
      leaked = authorize
      const first = authorize('first')
      await assert.rejects(authorize('second'), /no longer available/)
      assert.equal(await first, null)
    }
  })
  assert.equal(attempt.declined, true)
  assert.equal(calls, 1)
  await new TransportAttempt(keys, ref, key).run({ authorize: async () => link, submit: async fn => { leaked = fn } })
  await assert.rejects(leaked('late'), /no longer available/)
})

test('only a whole refusal with the same producer, attempt, logical owner and gate qualifies a retry', async () => {
  const previousKey = { ...key, attemptId: 'old', expectedRun: { runId: 'resumed' } }
  const control = { ...initial, ref: { ...ref, waitGeneration: 3 }, retry: {
    previousKey, previousGateId: 'gate', previousWaitGeneration: 2, attemptId: 'fresh' } }
  const next = deliveryKey(keys, control)
  const link = { ref: { ...ref, waitGeneration: 2 }, gateId: 'gate', deliveryKey: previousKey }
  const valid = { inputKey: previousKey, inputDispatch: link, outcome: 'refused' }
  const check = (record, physical = next, whollyRefused = value => value.outcome === 'refused') => canClaim(keys, control, physical, {
    inspect: async k => k === physical ? null : record, claim: value => value, whollyRefused
  })
  for (const reply of ['false', undefined, Promise.resolve(true)]) {
    await assert.rejects(check(valid, next, () => reply), { name: 'TypeError', message: /refusal.*unknown/i })
  }
  assert.equal(await check(valid), true)
  assert.equal(await check(valid, { ...next, attemptId: 'other' }), false)
  for (const wrong of [null, { ...valid, outcome: 'partial' }, { ...valid, inputKey: next },
    { ...valid, inputDispatch: { ...link, deliveryKey: key } },
    { ...valid, inputDispatch: { ...link, gateId: 'unknown' } },
    { ...valid, inputDispatch: { ...link, ref: { ...link.ref, key: { ...key, messageId: 'other' } } } }]) {
    assert.equal(await check(wrong), false)
  }
  const target = { ...key, expectedRun: { runId: 'new' } }
  assert.equal(await canClaim(keys, initial, target, { inspect: async k => k === target ? null : valid }), false)
  await assert.rejects(canClaim(keys, initial, key, { inspect: async () => { throw new Error('unreadable') } }), /unreadable/)
})

function job(sequence, backgroundOrder = 'ordinary', extra) {
  return { sequence, backgroundOrder, active: false, requested: true, ...extra }
}
function scheduler(queues, advance) {
  return new RecipientScheduler({
    jobs: id => queues[id], cancelled: x => x.cancelled, blocked: x => x.parked, advance,
    failed: async (x, error) => { if (error.message !== 'busy') throw error; x.parked = true },
    report: (_, error) => { throw error }
  })
}

test('priority respects protected jobs, frozen gates, cancellation and storage backpressure', async () => {
  const parked = job(7, 'protected'), seen = []
  const queue = [job(1), job(2, 'priority'), job(3, 'protected'), job(4), job(5, 'ordinary', { continueGate: true }),
    job(6, 'priority'), parked, job(8, 'priority'), job(9, 'ordinary', { cancelled: true })]
  const engine = scheduler({ a: queue.reverse() }, async x => {
    seen.push(x.sequence)
    if (x === parked && !x.tried) { x.tried = true; throw new Error('busy') }
  })
  await engine.schedule('a')
  await engine.schedule('a')
  assert.deepEqual(seen, [2, 1, 3, 4, 5, 6, 7])
  parked.parked = false
  parked.requested = true
  await engine.schedule('a')
  assert.deepEqual(seen, [2, 1, 3, 4, 5, 6, 7, 7, 8])
})

test('10,000 wakes coalesce, an active rejoin gets one fresh pass, other recipients progress', async () => {
  const a = job(1), b = job(2), entered = Promise.withResolvers(), held = Promise.withResolvers()
  const seen = []
  const engine = scheduler({ a: [a], b: [b] }, async x => {
    assert.equal(x.active, true)
    seen.push(x.sequence)
    if (seen.length === 1) { entered.resolve(); await held.promise }
  })
  const pending = engine.schedule('a')
  await entered.promise
  for (let i = 0; i < 10000; i++) { engine.requestRejoin(a); assert.equal(engine.schedule('a'), pending) }
  await engine.schedule('b')
  assert.deepEqual(seen, [1, 2])
  let idle = false
  const finished = engine.waitForIdle().then(() => { idle = true })
  await Promise.resolve()
  assert.equal(idle, false)
  held.resolve()
  await finished
  assert.equal(idle, true)
  await pending
  assert.deepEqual(seen, [1, 2, 1])
  assert.equal(a.active, false)
  assert.deepEqual([...engine.values()], [])
  a.requested = true
  await engine.schedule('a')
  assert.deepEqual(seen, [1, 2, 1, 1])
})

test('a matching adapter reply still has to belong to the original producer', async () => {
  for (const other of [{ ...key, messageId: 'other' }, { ...key, agentSessionId: 'other' },
    { kind: 'prompt', submissionId: key.messageId, agentSessionId: key.agentSessionId, expectedRun: key.expectedRun }]) {
    const link = { ref, gateId: 'gate', deliveryKey: other }
    assert.equal(matchesClaim(keys, ref, 'gate', other, { inputDispatch: link, inputKey: other }), false)
    let calls = 0
    await assert.rejects(new TransportAttempt(keys, ref, other).run({
      authorize: async () => { calls++; return link }, submit: authorize => authorize('payload')
    }), /does not match/)
    assert.equal(calls, 0)
  }
})

test('failure reporting cannot swallow a joined wake or pass a storage barrier', async () => {
  for (const park of [false, true]) {
    const first = job(1), second = job(2), queue = [first], seen = [], reports = []
    let joined
    const engine = new RecipientScheduler({
      jobs: () => queue, cancelled: j => j.cancelled, blocked: j => j.parked,
      advance: async j => {
        seen.push(j.sequence)
        if (j === first) throw new Error('observation failed')
      },
      failed: async j => {
        if (park) j.parked = true
        else j.cancelled = true
        queue.push(second)
        joined = engine.schedule('a')
        throw new Error('report failed')
      },
      report: (_, e) => reports.push(e.message)
    })
    const pending = engine.schedule('a')
    await pending
    await engine.waitForIdle()
    assert.equal(joined, pending)
    assert.deepEqual(reports, ['report failed'])
    if (park) {
      assert.deepEqual(seen, [1])
      first.cancelled = true
      await engine.schedule('a')
    }
    assert.deepEqual(seen, [1, 2])
    assert.equal(second.requested, false)
  }
})

test('public conformance suite exercises the same journal through independent adapters', async () => {
  const fixture = { keys, ref, waiting: 'offline', sameWaiting: Object.is }
  await verifyPersistence({ ...fixture, open: storage().open })
  const db = storage()
  await assert.rejects(verifyPersistence({ ...fixture, open: () => ({
    ...db.open(), transaction: callback => db.open().transaction(tx => callback({ ...tx, occupied: () => false }))
  }) }), /reserve the physical slot/)
})

for (const slot of ['original', 'pending', 'attempt']) {
  test('persistence conformance rejects a truthy non-boolean for a reserved ' + slot, async () => {
    const db = storage()
    const open = () => ({
      ...db.open(), transaction: callback => db.open().transaction(tx => callback({
        ...tx, occupied: async (key, pending) => {
          const reserved = tx.occupied(key, pending)
          const kind = key.attemptId === undefined ? 'original' :
            db.snapshot().controls.at(-1).state === 'enabled' ? 'pending' : 'attempt'
          return reserved && kind === slot ? 'true' : reserved
        }
      }))
    })
    await assert.rejects(verifyPersistence({ keys, ref, waiting: 'offline', sameWaiting: Object.is, open }),
      slot === 'original' ? /reserve the physical slot/ : slot === 'pending' ? /pending retry reservation/ : /binding after reopen/)
  })
}

test('conformance detects a lost joined wake and a writer bypassing authorization', async () => {
  const first = job(1), second = job(2)
  await verifyScheduler({
    jobs: () => [first, second], blocked: () => false, cancelled: j => j.cancelled,
    advance: async j => { if (j === first) throw new Error('offline') },
    failed: async j => { j.cancelled = true }, report: () => {}
  }, 'recipient')
  const open = broken => () => {
    let writes = 0
    return {
      writes: () => writes,
      adapter: {
        authorize: async () => ({ ref, gateId: 'gate' }),
        submit: async authorize => { if (broken || await authorize('plan')) writes++ }
      }
    }
  }
  await verifyTransport({ keys, ref, key, open: open(false) })
  await assert.rejects(verifyTransport({ keys, ref, key, open: open(true) }), /writer under declined/)
})

test('scheduler conformance detects the wrong failed job even when both jobs ran', async () => {
  const first = job(1), second = job(2)
  await assert.rejects(verifyScheduler({
    jobs: () => [first, second], blocked: () => false, cancelled: j => j.cancelled,
    advance: async j => { if (j === second) throw new Error('second failed') },
    failed: async j => { j.cancelled = true }, report: () => {}
  }, 'recipient'), /first job/)
})

test('even a rejected diagnostic sink is surfaced only after the joined work runs', async () => {
  const a = job(1), b = job(2), jobs = [a], seen = []
  const engine = new RecipientScheduler({
    jobs: () => jobs, cancelled: j => j.cancelled, blocked: () => false,
    advance: async j => { seen.push(j.sequence); if (j === a) throw new Error('unavailable') },
    failed: async j => {
      j.cancelled = true
      jobs.push(b)
      void engine.schedule('one')
      throw new Error('observation failed')
    },
    report: async () => { throw new Error('sink offline') }
  })
  await assert.rejects(engine.schedule('one'), AggregateError)
  await engine.waitForIdle()
  assert.deepEqual(seen, [1, 2])
})

test('unknown physical occupancy neither authorizes a writer nor reports a collision', async () => {
  const db = storage(), live = db.open(), writes = []
  const target = { ...key, expectedRun: { runId: 'resumed' } }
  const send = occupied => {
    const journal = new DeliveryJournal(keys, {
      ...live, transaction: fn => live.transaction(tx => fn({ ...tx, occupied: async () => occupied }))
    })
    return new TransportAttempt(keys, ref, target).run({
      authorize: async () => {
        const result = await journal.dispatch(ref, { prepare: async () => ({ deliveryKey: target }) })
        return result.kind === 'authorized' ? result.link : null
      },
      submit: async authorize => {
        const link = await authorize()
        if (link) writes.push(link.deliveryKey)
      }
    })
  }
  for (const reply of [undefined, 'false', 0]) {
    await assert.rejects(send(reply), { name: 'TypeError', message: /occupancy.*unknown/i })
    assert.deepEqual(db.snapshot().controls, [initial])
    assert.deepEqual(writes, [])
  }
  await send(false)
  assert.deepEqual(writes, [target])
  assert.equal(db.snapshot().controls.length, 2)
})

test('a reserved physical slot blocks dispatch before append without losing the original wait', async () => {
  const db = storage(), live = db.open()
  const target = { ...key, expectedRun: { runId: 'other' } }
  const journal = new DeliveryJournal(keys, {
    ...live, transaction: fn => live.transaction(tx => fn({ ...tx, occupied: physical => {
      assert.deepEqual(physical, target)
      return true
    } }))
  })
  const result = await journal.dispatch(ref, { prepare: async () => ({ deliveryKey: target }) })
  assert.equal(result.kind, 'occupied')
  assert.deepEqual(db.snapshot().controls, [initial])
  assert.equal((await db.reopen().dispatch(ref, plan)).kind, 'authorized')
})

function indexedFixture(mode, sleepers = 0) {
  const first = job(1), second = job(2), foreign = job(0), replaced = job(2)
  const fence = job(3, 'ordinary', { requested: false, blocked: true })
  const live = new Map()
  for (let i = 0; i < sleepers; i++) live.set(i + 4, job(i + 4, 'ordinary', { requested: false }))
  for (const entry of [first, second, fence]) live.set(entry.sequence, entry)
  const other = new Map([[foreign.sequence, foreign]])
  const owner = recipient => recipient === 'r' ? live : other
  const seen = []
  let visits = 0
  const host = {
    jobs: id => owner(id).values(),
    incremental: { has(id, j) {
      if (mode === 'scan' || mode === 'scan-miss' && j === replaced || mode === 'scan-sleepers' && !j.requested) {
        for (const entry of owner(id).values()) {
          visits++
          if (entry === j) return true
        }
        return false
      }
      if (mode !== 'uncounted') visits++
      if (mode === 'requested-only' && !j.requested) return false
      if (mode === 'always') return true
      if (mode === 'any-recipient') return live.get(j.sequence) === j || other.get(j.sequence) === j
      if (mode === 'key-only') return owner(id).has(j.sequence)
      return owner(id).get(j.sequence) === j
    } },
    blocked: j => !!j.blocked, cancelled: j => !!j.cancelled,
    advance: async j => { seen.push(j); if (j === first) throw new Error('offline') },
    failed: async j => { j.cancelled = true }, report: () => {}
  }
  return { host, seen, first, second, fence, probe: { otherRecipient: 'other', foreign, replaced, visits: () => visits } }
}

test('tracked conformance requires real foreign and replaced members and rejects false positives', async () => {
  await assert.rejects(verifyScheduler(indexedFixture('always').host, 'r'), /index probe/)
  for (const [mode, reason] of [['always', /foreign/], ['any-recipient', /foreign/], ['key-only', /replaced/]]) {
    const { host, probe, seen } = indexedFixture(mode)
    await assert.rejects(verifyScheduler(host, 'r', probe), reason)
    assert.deepEqual(seen, [])
  }
})

test('tracked conformance recognizes an unrequested storage barrier even with no other sleepers', async () => {
  const { host, probe, seen } = indexedFixture('requested-only')
  await assert.rejects(verifyScheduler(host, 'r', probe), /live member/)
  assert.deepEqual(seen, [])
})

test('tracked conformance measures member visits inside has, including the missing-object path', async t => {
  const counts = []
  for (const sleepers of [0, 128, 512, 2048]) {
    const { host, probe, seen, first, second, fence } = indexedFixture('indexed', sleepers)
    await verifyScheduler(host, 'r', probe)
    assert.deepEqual(seen, [first, second])
    assert.ok(probe.foreign.requested && probe.replaced.requested)
    const scheduler = new RecipientScheduler({ ...host, jobs: () => assert.fail('unexpected snapshot') })
    await scheduler.schedule('r', fence)
    const before = probe.visits()
    second.requested = true
    await scheduler.schedule('r', second)
    await scheduler.schedule('r', probe.replaced)
    assert.deepEqual(seen, [first, second, second])
    counts.push(probe.visits() - before)
    t.diagnostic(JSON.stringify({ sleepers, targetedVisits: counts.at(-1) }))
  }
  assert.ok(counts[0] > 0 && counts.every(n => n === counts[0]))
  for (const mode of ['scan', 'scan-miss', 'scan-sleepers', 'uncounted']) {
    const { host, probe } = indexedFixture(mode, 2048)
    await assert.rejects(verifyScheduler(host, 'r', probe), /member visits/)
  }
})

test('transport conformance catches writes inside authorization and deferred writes after refusal', async () => {
  for (const fault of ['during', 'late']) {
    await assert.rejects(verifyTransport({ keys, ref, key, open() {
      let writes = 0
      const pending = []
      return { writes: () => writes, settle: async () => { await Promise.all(pending) }, adapter: {
        authorize: async () => {
          if (fault === 'during') writes++
          return { ref, gateId: 'g' }
        },
        submit: async authorize => {
          const link = await authorize('plan')
          if (link && fault !== 'during') writes++
          if (!link && fault === 'late') pending.push(new Promise(resolve => setImmediate(() => { writes++; resolve() })))
        }
      } }
    } }), fault === 'during' ? /writer under authorized/ : /writer under declined/)
  }
})

test('only an explicit null denotes declined authorization', async () => {
  for (const invalid of [undefined, false, { ref, gateId: 123 }]) {
    const attempt = new TransportAttempt(keys, ref, key)
    let written = false
    await assert.rejects(attempt.run({
      authorize: async () => invalid,
      submit: async authorize => { if (await authorize('plan')) written = true }
    }), /authorization/)
    assert.ok(!attempt.declined && !attempt.authorized && !written)
  }
})

for (const result of ['gate', 'declined', 'unknown']) {
  test('a detached authorization cannot settle or mutate a completed transport attempt, result=' + result, async () => {
    const pending = Promise.withResolvers()
    const attempt = new TransportAttempt(keys, ref, key)
    let authorization, writes = 0
    const run = attempt.run({
      authorize: () => pending.promise,
      submit: async authorize => {
        // A broken adapter leaves authorization running while releasing its lease.
        authorization = authorize('invoice').then(link => { if (link) writes++ })
        return 'reported success'
      }
    })
    const settled = await Promise.allSettled([run])
    if (result === 'unknown') pending.reject(new Error('storage unavailable'))
    else pending.resolve(result === 'gate' ? { ref, gateId: 'g' } : null)
    const [late] = await Promise.allSettled([authorization])
    assert.equal(settled[0].status, 'rejected')
    assert.match(settled[0].reason.message, /authorization/i)
    assert.equal(late.status, 'rejected')
    assert.equal(writes, 0)
    assert.equal(attempt.authorized, false)
    assert.equal(attempt.declined, false)
  })
}

test('a failed submission preserves its own failure even if a late authorization declines', async () => {
  const pending = Promise.withResolvers(), failure = new Error('lost writer lease')
  const attempt = new TransportAttempt(keys, ref, key)
  let authorization
  await assert.rejects(attempt.run({
    authorize: () => pending.promise,
    submit: async authorize => { authorization = authorize('invoice'); throw failure }
  }), error => error === failure)
  pending.resolve(null)
  await assert.rejects(authorization, /authorization/i)
  assert.equal(attempt.declined, false)
  assert.equal(attempt.authorized, false)
})

test('retry keeps the predecessor on an occupied or unknown slot and can recover with a fresh id', async () => {
  const db = storage(), live = db.open()
  await db.reopen().dispatch(ref, plan)
  const predecessor = db.snapshot()
  for (const answer of [true, undefined, 'false']) {
    const journal = new DeliveryJournal(keys, {
      ...live, newId: () => 'reserved',
      transaction: fn => live.transaction(tx => fn({ ...tx, occupied: (key, pending) => {
        assert.equal(key.attemptId, 'reserved')
        assert.equal(pending, undefined)
        return answer
      } }))
    })
    const retry = journal.retry(ref, async () => true)
    if (answer === true) assert.equal((await retry).kind, 'rejected')
    else await assert.rejects(retry, /occupancy is unknown/)
    assert.deepEqual(db.snapshot(), predecessor)
  }
  const next = await db.reopen().retry(ref, async () => true)
  assert.equal(next.kind, 'updated')
  assert.equal(next.ref.waitGeneration, 2)
  assert.equal((await db.reopen().dispatch(next.ref, plan)).kind, 'authorized')
})

test('a rebound dispatch cannot use its reservation on a different target', async () => {
  const db = storage(), live = db.open()
  await db.reopen().dispatch(ref, plan)
  const next = await db.reopen().retry(ref, async () => true)
  const saved = db.snapshot()
  const target = { ...deliveryKey(keys, saved.controls.at(-1)), expectedRun: { runId: 'another-run' } }
  const journal = new DeliveryJournal(keys, {
    ...live, transaction: fn => live.transaction(tx => fn({ ...tx, occupied: (physical, pending) => {
      assert.deepEqual(physical, target)
      assert.equal(pending, undefined)
      return true
    } }))
  })
  const result = await journal.dispatch(next.ref, { prepare: async () => ({ deliveryKey: target }) })
  assert.equal(result.kind, 'occupied')
  assert.deepEqual(db.snapshot(), saved)
})
