import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyPersistence } from '@agentmux/message-engine/conformance'
import { key, keys, orders, ref, seedOrders } from './external-orders.mjs'

test('SQLite rolls back and reopens every transaction in the public persistence suite', async t => {
  const { open } = orders(seedOrders(t))
  await verifyPersistence({ keys, ref, waiting: 'offline', sameWaiting: Object.is, open })
})

test('reopen after lost gate and writer ACKs continues the exact handoff and claims it once', async t => {
  const file = seedOrders(t)
  const loseAck = target => orders(file, {
    afterCommit(_, stage) { if (stage === target) throw Error('lost ' + stage + ' ACK') }
  })
  await assert.rejects(loseAck('gate').send('invoice-42'), /lost gate ACK/)
  const { snapshot, send } = loseAck('writer')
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
