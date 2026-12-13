import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canClaim, DeliveryJournal, deliveryKey, RecipientScheduler, TransportAttempt } from '../dist/index.js'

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
    reopen: () => new DeliveryJournal({
      now: () => 10, newId: () => 'id-' + ++seq,
      transaction(fn) {
        const next = tail.then(async () => {
          const draft = structuredClone(state)
          const result = await fn({
            read: () => ({ control: draft.controls.at(-1) }),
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
  assert.equal((await a.dispatch(ref, { ...plan, continueGate: true })).reason, 'stale')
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
  const attempt = deliveryKey(db.snapshot().controls.at(-1))
  const dispatch = await b.dispatch(first.ref, plan)
  assert.ok(attempt.attemptId)
  assert.deepEqual(dispatch.link.deliveryKey, attempt)
})

test('commit uncertainty cannot reach the writer and recovery rechecks the exact persisted handoff', async () => {
  const db = storage(), writes = []
  const submit = async authorize => {
    const link = await authorize('original plan')
    if (link) writes.push(link.gateId)
  }
  db.fault = 'ack'
  const attempt = new TransportAttempt(ref, key)
  await assert.rejects(attempt.run({ submit, authorize: async () => (await db.reopen().dispatch(ref, plan)).link }), /lost ack/)
  assert.equal(attempt.authorized, false)
  assert.deepEqual(writes, [])
  db.fault = null
  const gate = db.snapshot().controls.at(-1).gateId
  const recovered = new TransportAttempt(ref, key, gate)
  let checks = 0
  await recovered.run({ submit, authorize: async handoff => (await db.reopen().dispatch(ref, {
    continueGate: true,
    prepare: async (entry, continuing) => {
      checks++
      assert.equal(continuing, true)
      assert.equal(entry.control.handoff, handoff)
      return {}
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
    await assert.rejects(new TransportAttempt(ref, key, 'gate').run({ submit, authorize: async () => wrong }), /does not match/)
  }
  const attempt = new TransportAttempt(ref, key)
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
  await new TransportAttempt(ref, key).run({ authorize: async () => link, submit: async fn => { leaked = fn } })
  await assert.rejects(leaked('late'), /no longer available/)
})

test('only a whole refusal with the same producer, attempt, logical owner and gate qualifies a retry', async () => {
  const previousKey = { ...key, attemptId: 'old', expectedRun: { runId: 'resumed' } }
  const control = { ...initial, ref: { ...ref, waitGeneration: 3 }, retry: {
    previousKey, previousGateId: 'gate', previousWaitGeneration: 2, attemptId: 'fresh' } }
  const next = deliveryKey(control)
  const link = { ref: { ...ref, waitGeneration: 2 }, gateId: 'gate', deliveryKey: previousKey }
  const valid = { inputKey: previousKey, inputDispatch: link, outcome: 'refused' }
  const check = (record, physical = next) => canClaim(control, physical, {
    inspect: async k => k === physical ? null : record, claim: value => value, whollyRefused: value => value.outcome === 'refused'
  })
  assert.equal(await check(valid), true)
  assert.equal(await check(valid, { ...next, attemptId: 'other' }), false)
  for (const wrong of [null, { ...valid, outcome: 'partial' }, { ...valid, inputKey: next },
    { ...valid, inputDispatch: { ...link, deliveryKey: key } },
    { ...valid, inputDispatch: { ...link, gateId: 'unknown' } },
    { ...valid, inputDispatch: { ...link, ref: { ...link.ref, key: { ...key, messageId: 'other' } } } }]) {
    assert.equal(await check(wrong), false)
  }
  const target = { ...key, expectedRun: { runId: 'new' } }
  assert.equal(await canClaim(initial, target, { inspect: async k => k === target ? null : valid }), false)
  await assert.rejects(canClaim(initial, key, { inspect: async () => { throw new Error('unreadable') } }), /unreadable/)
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
  for (let i = 0; i < 10000; i++) { a.rejoinRequested = true; assert.equal(engine.schedule('a'), pending) }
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
