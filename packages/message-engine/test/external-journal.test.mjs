import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { canClaim, DeliveryJournal, matchesClaim, TransportAttempt } from '@agentmux/message-engine'
import { verifyPersistence } from '@agentmux/message-engine/conformance'

const keys = {
  parts: k => ({ scope: 'shop', producer: 'orders', id: k.order, target: k.destination, attemptId: k.attemptId }),
  withAttempt: (k, attemptId) => ({ ...k, attemptId })
}
const key = { order: '42', destination: 'warehouse' }, ref = { key, waitGeneration: 1 }
const slot = k => JSON.stringify(keys.parts(k))

function transaction(db) {
  const read = (sql, ...args) => {
    const row = db.prepare(sql).get(...args)
    if (row) return JSON.parse(row.body)
  }
  const claims = {
    inspect: async k => read('SELECT body FROM deliveries WHERE physical = ?', slot(k)) ?? null,
    claim: row => row,
    whollyRefused: () => false
  }
  return {
    read(k) {
      const control = read('SELECT body FROM controls WHERE original = ? ORDER BY rowid DESC LIMIT 1', slot(k))
      if (control) return { control, claims }
    },
    occupied: k => !!db.prepare('SELECT 1 FROM controls WHERE physical = ?').get(slot(k)),
    appendControl: c => db.prepare('INSERT INTO controls VALUES (?, ?, ?)')
      .run(slot(c.ref.key), c.deliveryKey ? slot(c.deliveryKey) : null, JSON.stringify(c)),
    readStop: (r, id) => read('SELECT body FROM stops WHERE original = ? AND operation = ?', slot(r.key), id),
    appendStop: s => db.prepare('INSERT INTO stops VALUES (?, ?, ?)').run(slot(s.ref.key), s.cancelOperationId, JSON.stringify(s)),
    write: row => db.prepare('INSERT INTO deliveries VALUES (?, ?)').run(slot(row.inputKey), JSON.stringify(row)),
    deliveries: () => db.prepare('SELECT body FROM deliveries').all().map(row => JSON.parse(row.body))
  }
}

function store(t) {
  const directory = mkdtempSync(join(tmpdir(), 'external-orders-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'orders.sqlite')
  const seed = new DatabaseSync(file)
  try {
    // The append-only sink deliberately has no uniqueness constraint to hide a duplicate write.
    seed.exec(`CREATE TABLE controls (original TEXT, physical TEXT UNIQUE, body TEXT);
      CREATE TABLE stops (original TEXT, operation TEXT, body TEXT, PRIMARY KEY(original, operation));
      CREATE TABLE deliveries (physical TEXT, body TEXT)`)
    seed.prepare('INSERT INTO controls VALUES (?, ?, ?)').run(slot(key), slot(key), JSON.stringify({ ref, state: 'enabled', at: 1 }))
  } finally { seed.close() }

  // Serialize async callbacks before taking SQLite's synchronous write lock.
  let tail = Promise.resolve()
  return lostAck => ({
    newId: randomUUID, now: Date.now,
    transaction(body) {
      const next = tail.then(async () => {
        const db = new DatabaseSync(file)
        try {
          db.exec('BEGIN IMMEDIATE')
          let result
          try { result = await body(transaction(db)) }
          catch (error) { db.exec('ROLLBACK'); throw error }
          db.exec('COMMIT')
          if (lostAck) throw Error(lostAck)
          return result
        } finally { db.close() }
      })
      tail = next.catch(() => {})
      return next
    }
  })
}

test('SQLite rolls back and reopens every transaction in the public persistence suite', async t => {
  await verifyPersistence({ keys, ref, waiting: 'offline', sameWaiting: Object.is, open: store(t) })
})

test('reopen after lost gate and writer ACKs continues the exact handoff and claims it once', async t => {
  const open = store(t)
  const snapshot = () => open().transaction(tx => ({ control: tx.read(key).control, deliveries: tx.deliveries() }))
  function send(payload, gateId) {
    const journal = new DeliveryJournal(keys, open(gateId ? undefined : 'lost gate ACK'))
    return new TransportAttempt(keys, ref, key, gateId).run({
      authorize: async plan => {
        const result = await journal.dispatch(ref, gateId ? {
          gateId, key, confirm: async ({ control, claims }) =>
            control.handoff === plan && await canClaim(keys, control, key, claims)
        } : { prepare: async () => ({ handoff: plan }) })
        return result.kind === 'authorized' ? result.link : null
      },
      submit: async authorize => {
        const link = await authorize(payload)
        if (!link) return 'declined'
        return open('lost writer ACK').transaction(async tx => {
          const { control, claims } = tx.read(key)
          const delivery = { inputKey: key, inputDispatch: link, payload }
          assert.ok(matchesClaim(keys, control.ref, control.gateId, key, delivery))
          assert.equal(control.handoff, payload)
          assert.equal(await canClaim(keys, control, key, claims), true)
          tx.write(delivery)
        })
      }
    })
  }

  await assert.rejects(send('invoice-42'), /lost gate ACK/)
  const { control, deliveries } = await snapshot()
  assert.deepEqual(deliveries, [])
  assert.equal(control.state, 'dispatch-authorized')
  assert.equal(control.handoff, 'invoice-42')
  const { gateId, handoff } = control
  assert.ok(gateId)
  assert.equal(await send('different', gateId), 'declined')
  assert.equal(await send(handoff, 'wrong-gate'), 'declined')
  await assert.rejects(send(handoff, gateId), /lost writer ACK/)
  assert.equal(await send(handoff, gateId), 'declined')
  assert.deepEqual(await snapshot(), {
    control, deliveries: [{ inputKey: key, inputDispatch: { ref, gateId }, payload: handoff }]
  })
})
