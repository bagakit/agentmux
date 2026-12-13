import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { canClaim, DeliveryJournal, matchesClaim, TransportAttempt } from '@agentmux/message-engine'

export const keys = {
  parts: k => ({ scope: 'shop', producer: 'orders', id: k.order, target: k.destination, attemptId: k.attemptId }),
  withAttempt: (k, attemptId) => ({ ...k, attemptId })
}
export const key = { order: '42', destination: 'warehouse' }, ref = { key, waitGeneration: 1 }
export const slot = k => JSON.stringify(keys.parts(k))
const owner = ref => JSON.stringify([slot(ref.key), ref.waitGeneration])

export function transaction(db) {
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
    occupied: (k, pending) => !!db.prepare(`SELECT 1 FROM controls WHERE physical = ?
      UNION ALL SELECT 1 FROM reservations WHERE physical = ? AND owner IS NOT ?`)
      .get(slot(k), slot(k), pending ? owner(pending) : null),
    appendControl(c) {
      if (c.retry) {
        const physical = slot(keys.withAttempt(c.ref.key, c.retry.attemptId))
        db.prepare('DELETE FROM reservations WHERE original = ?').run(slot(c.ref.key))
        if (c.state !== 'dispatch-authorized') db.prepare('INSERT INTO reservations VALUES (?, ?, ?)')
          .run(physical, slot(c.ref.key), owner(c.ref))
      }
      db.prepare('INSERT INTO controls VALUES (?, ?, ?)')
        .run(slot(c.ref.key), c.deliveryKey ? slot(c.deliveryKey) : null, JSON.stringify(c))
    },
    readStop: (r, id) => read('SELECT body FROM stops WHERE original = ? AND operation = ?', slot(r.key), id),
    appendStop: s => db.prepare('INSERT INTO stops VALUES (?, ?, ?)').run(slot(s.ref.key), s.cancelOperationId, JSON.stringify(s)),
    write: row => db.prepare('INSERT INTO deliveries VALUES (?, ?)').run(slot(row.inputKey), JSON.stringify(row)),
    deliveries: () => db.prepare('SELECT body FROM deliveries').all().map(row => JSON.parse(row.body))
  }
}

export function seedOrders(t) {
  const directory = mkdtempSync(join(tmpdir(), 'external-orders-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'orders.sqlite')
  const seed = new DatabaseSync(file)
  try {
    // The append-only sink deliberately has no uniqueness constraint to hide a duplicate write.
    seed.exec(`CREATE TABLE controls (original TEXT, physical TEXT UNIQUE, body TEXT);
      CREATE TABLE reservations (physical TEXT PRIMARY KEY, original TEXT UNIQUE, owner TEXT);
      CREATE TABLE stops (original TEXT, operation TEXT, body TEXT, PRIMARY KEY(original, operation));
      CREATE TABLE deliveries (physical TEXT, body TEXT)`)
    seed.prepare('INSERT INTO controls VALUES (?, ?, ?)').run(slot(key), slot(key), JSON.stringify({ ref, state: 'enabled', at: 1 }))
  } finally { seed.close() }

  return file
}

export function orders(file, { beforeBegin, beforeCommit, afterCommit } = {}) {
  // Serialize async callbacks before taking SQLite's synchronous write lock.
  let tail = Promise.resolve()
  const open = stage => ({
    newId: randomUUID, now: Date.now,
    transaction(body) {
      const next = tail.then(async () => {
        const db = new DatabaseSync(file)
        try {
          beforeBegin?.(db, stage)
          db.exec('BEGIN IMMEDIATE')
          const result = await body(transaction(db))
          beforeCommit?.(db, stage)
          db.exec('COMMIT')
          afterCommit?.(db, stage)
          return result
        } catch (error) {
          // SQLITE_FULL can roll back automatically. Preserve the original failure.
          if (db.isTransaction) db.exec('ROLLBACK')
          throw error
        } finally { db.close() }
      })
      tail = next.catch(() => {})
      return next
    }
  })

  const snapshot = () => open().transaction(tx => ({ control: tx.read(key).control, deliveries: tx.deliveries() }))
  function send(payload, gateId) {
    const journal = new DeliveryJournal(keys, open('gate'))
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
        return open('writer').transaction(async tx => {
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

  return { open, snapshot, send }
}
