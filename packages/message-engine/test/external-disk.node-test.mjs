import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { key, orders, ref, seedOrders } from './external-orders.mjs'

// Per-connection limits on a private file. Never consume free space on the
// host volume to emulate a full disk, or change permissions on a user's DB.
const faults = {
  SQLITE_FULL: { code: 13, inject(db) {
    const { page_count: pages } = db.prepare('PRAGMA page_count').get()
    const cap = db.prepare('PRAGMA max_page_count = ' + pages).get()
    assert.equal(cap.max_page_count, pages)
  } },
  SQLITE_READONLY: { code: 8, inject(db) { db.exec('PRAGMA query_only = ON') } },
  SQLITE_BUSY: { code: 5, inject(db, file) {
    db.exec('PRAGMA busy_timeout = 0')
    const owner = new DatabaseSync(file)
    try { owner.exec('BEGIN IMMEDIATE') }
    catch (error) { owner.close(); throw error }
    return () => owner.close()
  } }
}

for (const [name, fault] of Object.entries(faults)) {
  for (const stage of ['gate', 'writer']) {
    test(name + ' at ' + stage + ' preserves the original request across reopen', async t => {
      const file = seedOrders(t)
      // In both transactions this payload requires more pages than the DB owns.
      const payload = 'invoice-42/'.repeat(16384)
      let release, attempts = 0, committed = 0
      const faulty = orders(file, {
        beforeBegin(db, operation) {
          if (operation !== stage) return
          attempts++
          release = fault.inject(db, file)
        },
        afterCommit() { committed++ }
      })
      try {
        await assert.rejects(faulty.send(payload), error =>
          error.code === 'ERR_SQLITE_ERROR' && (error.errcode & 255) === fault.code)
      } finally { release?.() }
      assert.equal(attempts, 1)
      assert.equal(committed, stage === 'gate' ? 0 : 1)
      const reopened = orders(file)
      const original = await reopened.snapshot()
      assert.deepEqual(original.deliveries, [])
      assert.deepEqual(original.control.ref, ref)
      const { gateId } = original.control
      if (stage === 'gate') {
        assert.equal(original.control.state, 'enabled')
        assert.equal(gateId, undefined)
      } else {
        assert.equal(original.control.state, 'dispatch-authorized')
        assert.ok(gateId)
        assert.equal(original.control.handoff, payload)
        assert.equal(await reopened.send('different', gateId), 'declined')
      }
      await reopened.send(payload, gateId)
      const { control, deliveries } = await orders(file).snapshot()
      if (gateId) assert.equal(control.gateId, gateId)
      assert.ok(control.gateId)
      assert.deepEqual(deliveries, [{ inputKey: key, inputDispatch: { ref, gateId: control.gateId }, payload }])
      assert.equal(await reopened.send(payload, control.gateId), 'declined')
      assert.equal((await reopened.snapshot()).deliveries.length, 1)
      t.diagnostic(JSON.stringify({ fault: name, stage, committed, fileBytesAfterRecovery: statSync(file).size }))
    })
  }
}
