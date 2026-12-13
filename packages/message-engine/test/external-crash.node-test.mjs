import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { writeSync } from 'node:fs'
import { test } from 'node:test'
import { key, orders, ref, seedOrders, transaction } from './external-orders.mjs'

if (process.argv[2] === '--crash-order') {
  const [, , , file, point] = process.argv
  const stop = position => (db, stage) => {
    if (point !== stage + '-' + position) return
    const tx = transaction(db)
    const state = { control: tx.read(key).control, deliveries: tx.deliveries() }
    // Report the transaction's own view synchronously, then skip all JS cleanup.
    writeSync(1, JSON.stringify({ pid: process.pid, point, inTransaction: db.isTransaction, state }))
    process.kill(process.pid, 'SIGKILL')
  }
  const worker = orders(file, { beforeCommit: stop('before'), afterCommit: stop('after') })
  const { control } = await worker.snapshot()
  await worker.send(control.handoff ?? 'invoice-42', control.gateId)
  throw Error('Did not reach ' + point)
} else {
  test('process death on either side of SQLite gate and writer commits preserves one delivery', async t => {
    const file = seedOrders(t)
    function crash(point) {
      // Wait for this child to exit and reap it before reopening the same file.
      const child = spawnSync(process.execPath, [import.meta.filename, '--crash-order', file, point],
        { encoding: 'utf8', timeout: 15000, env: {} })
      assert.ifError(child.error)
      assert.equal(child.signal, 'SIGKILL', child.stderr)
      assert.equal(child.status, null)
      const marker = JSON.parse(child.stdout)
      assert.equal(marker.pid, child.pid)
      assert.equal(marker.point, point)
      assert.equal(marker.inTransaction, point.endsWith('-before'))
      t.diagnostic(JSON.stringify({ point, pid: child.pid, signal: child.signal, inTransaction: marker.inTransaction }))
      return marker.state
    }

    const initial = await orders(file).snapshot()
    const pending = crash('gate-before')
    assert.equal(pending.control.state, 'dispatch-authorized')
    assert.ok(pending.control.gateId)
    assert.deepEqual(pending.deliveries, [])
    assert.deepEqual(await orders(file).snapshot(), initial)

    const committed = crash('gate-after')
    const { gateId, handoff } = committed.control
    assert.ok(gateId && gateId !== pending.control.gateId)
    assert.equal(handoff, 'invoice-42')
    assert.deepEqual(committed.deliveries, [])
    assert.deepEqual(await orders(file).snapshot(), committed)

    const delivered = {
      control: committed.control,
      deliveries: [{ inputKey: key, inputDispatch: { ref, gateId }, payload: handoff }]
    }
    assert.deepEqual(crash('writer-before'), delivered)
    assert.deepEqual(await orders(file).snapshot(), committed)
    assert.deepEqual(crash('writer-after'), delivered)
    assert.deepEqual(await orders(file).snapshot(), delivered)
    assert.equal(await orders(file).send(handoff, gateId), 'declined')
    assert.deepEqual(await orders(file).snapshot(), delivered)
  })
}
